import copy
import hashlib
import json
import tempfile
import threading
import unittest
import base64
from pathlib import Path
from unittest.mock import patch

from outlook_client_worker import ClientMailWorker, launcher


class FakeService:
    def __init__(self):
        self._lock = threading.RLock()
        self._state = {'folders': {'Default': [{'row_id': 'row1', 'email': 'fixture@example.com',
            'password': 'fixture-password', 'checked': True}]}, 'current_folder': 'Default', 'settings': {'threads': 1}}
        self._running = False
        self.logs = []
        self.saved = None
    def _save_unlocked(self): self.saved = copy.deepcopy(self._state)
    def _find_row_unlocked(self, folder, rid):
        return next((r for r in self._state['folders'].get(folder, []) if r['row_id'] == rid), None)
    def _parsed_proxies(self, value): return value.splitlines()
    def _add_log(self, value, kind): self.logs.append(value)
    def get_snapshot(self):
        self._client_worker.refresh_status()
        return {'workers': self._client_worker.public_workers()}


class ClientWorkerTests(unittest.TestCase):
    def setUp(self):
        self.now = 1000
        self.s = FakeService()
        self.w = ClientMailWorker(self.s, clock=lambda: self.now, verify_token=lambda *a: (True, 'OK'))
        self.wid, self.key = self.w.pair()
        self.w.poll(self.wid, self.key, {'name': 'fixture VM'})

    def claim(self):
        self.w.start({'worker_id': self.wid})
        return self.w.poll(self.wid, self.key, {})['jobs'][0]

    def test_tray_retires_older_idle_sessions_for_same_machine(self):
        job = self.claim()
        self.now += 1
        other_id, other_key = self.w.pair()
        self.w.poll(other_id, other_key, {'name': 'another machine'})
        self.now += 1
        unused_id, unused_key = self.w.pair()
        self.now += 300
        tray_id, tray_key = self.w.pair()
        tray = {'name': 'fixture VM', 'tray_device': 'a' * 64}
        self.w.poll(tray_id, tray_key, tray)
        self.assertFalse(self.w.authenticate(self.wid, self.key)['revoked'])
        with self.assertRaises(PermissionError):
            self.w.authenticate(unused_id, unused_key)
        self.result(job)
        self.w.poll(tray_id, tray_key, tray)
        with self.assertRaises(PermissionError):
            self.w.authenticate(self.wid, self.key)
        self.assertFalse(self.w.authenticate(other_id, other_key)['revoked'])

    def result(self, job, **extra):
        return self.w.event(self.wid, self.key, {'job_id': job['id'], 'lease': job['lease'],
            'kind': 'result', 'ok': True, 'refresh_token': 'fixture-refresh-token-long-enough', **extra})

    def test_start_uses_new_online_session_for_same_machine(self):
        self.now += 40
        other_id, other_key = self.w.pair()
        self.w.poll(other_id, other_key, {'name': 'another machine'})
        with self.assertRaisesRegex(ValueError, 'không còn Online'):
            self.w.start({'worker_id': self.wid})
        self.now += 1
        newer_id, newer_key = self.w.pair()
        self.w.poll(newer_id, newer_key, {'name': 'fixture VM', 'tray_device': 'a' * 64})
        self.w.start({'worker_id': self.wid})
        self.assertEqual(self.w.poll(other_id, other_key, {})['jobs'], [])
        self.assertEqual(len(self.w.poll(newer_id, newer_key, {})['jobs']), 1)

    def test_client_browser_respects_hidden_setting(self):
        self.s._state['settings']['show_browser'] = False
        job = self.claim()
        self.assertFalse(job['show_browser'])

    def test_client_browser_visible_by_default(self):
        self.assertTrue(self.claim()['show_browser'])

    def test_manual_login_requires_new_worker_and_never_sends_password(self):
        self.s._state['settings']['show_browser'] = False
        command = {'worker_id': self.wid, 'mode': 'manual_oauth', 'row_ids': ['row1']}
        with self.assertRaisesRegex(ValueError, 'chưa hỗ trợ'):
            self.w.start(command)
        self.w.poll(self.wid, self.key, {'manual_oauth': True})
        self.w.start(command)
        self.assertEqual(self.w.poll(self.wid, self.key, {})['jobs'], [])
        job = self.w.poll(self.wid, self.key, {'manual_oauth': True})['jobs'][0]
        self.assertEqual(job['mode'], 'manual_oauth')
        self.assertTrue(job['show_browser'])
        self.assertEqual(job['account'], {'email': 'fixture@example.com', 'proxy': ''})
        with self.assertRaisesRegex(ValueError, 'không khớp'):
            self.result(job, authorized_email='wrong@example.com')
        self.result(job, authorized_email='FIXTURE@example.com')
        row = self.s._find_row_unlocked('Default', 'row1')
        self.assertEqual(row['status'], 'OK')
        self.assertEqual(row['password'], 'fixture-password')

    def test_import_accepts_email_without_password(self):
        from outlook_web_store import parse_bulk_mail_lines
        rows = parse_bulk_mail_lines('only@example.com\nother@example.com|test')
        self.assertEqual([row['password'] for row in rows], ['', 'test'])

    def test_import_persists_rows_and_settings_once(self):
        from outlook_web_store import OutlookWebService
        service = OutlookWebService(store_path=None)
        saved = []
        service._persist_callback = saved.append
        payload = {'action': 'import', 'raw_text': 'new@example.com|fixture-pass',
                   'settings': {'threads': 4, 'proxies_text': '127.0.0.1:8080'}}
        snapshot = service.modify_rows(payload)
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0]['settings']['threads'], 4)
        imported = next(row for row in snapshot['rows'] if row['email'] == 'new@example.com')
        self.assertEqual(imported['proxy'], '127.0.0.1:8080')
        self.assertTrue(any('Đã nạp' in entry['text'] for entry in snapshot['logs']))

    def test_start_saves_settings_and_job_in_one_write(self):
        from outlook_web_store import OutlookWebService
        service = OutlookWebService(store_path=None)
        service.modify_rows({'action': 'import', 'raw_text': 'new@example.com|fixture-pass'})
        worker = ClientMailWorker(service, clock=lambda: self.now)
        wid, token = worker.pair()
        worker.poll(wid, token, {'progressive_oauth': True})
        saved = []
        service._persist_callback = saved.append
        row = service.get_snapshot()['rows'][0]
        worker.start({'worker_id': wid, 'mode': 'progressive_oauth',
                      'row_ids': [row['row_id']], 'settings': {'timeout': 300}})
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0]['settings']['timeout'], 300)
        job = next(iter(saved[0]['client_jobs'].values()))
        self.assertEqual(job['timeout'], 300)
        self.assertEqual(job['status'], 'queued')

    def test_manual_recovery_code_passes_credentials_only_to_compatible_worker(self):
        row = self.s._find_row_unlocked('Default', 'row1')
        row['recovery_email'] = 'recovery@example.com'
        command = {'worker_id': self.wid, 'mode': 'manual_recovery_code', 'row_ids': ['row1']}
        self.w.poll(self.wid, self.key, {'manual_oauth': True})
        with self.assertRaisesRegex(ValueError, 'chưa hỗ trợ'):
            self.w.start(command)
        self.w.poll(self.wid, self.key, {'manual_recovery_code': True})
        self.w.start(command)
        self.assertEqual(self.w.poll(self.wid, self.key, {'manual_oauth': True})['jobs'], [])
        job = self.w.poll(self.wid, self.key, {'manual_recovery_code': True})['jobs'][0]
        self.assertTrue(job['show_browser'])
        self.assertEqual(job['account']['password'], row['password'])
        self.assertEqual(job['account']['recovery_email'], row['recovery_email'])
        self.result(job, authorized_email=row['email'])
        self.assertEqual(row['status'], 'OK')

    def test_progressive_login_uses_only_the_fields_on_the_row(self):
        for password, recovery in (
            ('fixture-password', ''),
            ('', ''),
            ('fixture-password', 'recovery@example.com'),
        ):
            with self.subTest(password_supplied=bool(password), recovery_supplied=bool(recovery)):
                self.setUp()
                row = self.s._find_row_unlocked('Default', 'row1')
                row.update(password=password, recovery_email=recovery)
                self.w.poll(self.wid, self.key, {'progressive_oauth': True})
                self.w.start({'worker_id': self.wid, 'mode': 'progressive_oauth', 'row_ids': ['row1']})
                self.assertEqual(self.w.poll(self.wid, self.key, {'manual_recovery_code': True})['jobs'], [])
                job = self.w.poll(self.wid, self.key, {'progressive_oauth': True})['jobs'][0]
                self.assertTrue(job['show_browser'])
                self.assertEqual(job['account']['password'], password)
                self.assertEqual(job['account']['recovery_email'], recovery)
                self.result(job, authorized_email=row['email'])
                self.assertEqual(row['status'], 'OK')
                self.assertEqual(row['recovery_email'], recovery)

    def test_verified_progressive_login_fills_only_an_empty_recovery_address(self):
        for previous, discovered, expected in (
            ('', 'new@example.com', 'new@example.com'),
            ('', 'n***@example.com', ''),
            ('', 'fixture@example.com', ''),
            ('saved@example.com', 'new@example.com', 'saved@example.com'),
        ):
            with self.subTest(previous=previous, discovered=discovered):
                self.setUp()
                row = self.s._find_row_unlocked('Default', 'row1')
                row['recovery_email'] = previous
                self.w.poll(self.wid, self.key, {'progressive_oauth': True})
                self.w.start({'worker_id': self.wid, 'mode': 'progressive_oauth', 'row_ids': ['row1']})
                job = self.w.poll(self.wid, self.key, {'progressive_oauth': True})['jobs'][0]
                self.result(job, authorized_email=row['email'], discovered_recovery_email=discovered)
                self.assertEqual(row['recovery_email'], expected)
                self.assertEqual(row['status'], 'OK')

    def test_worker_stage_is_translated_before_display(self):
        job = self.claim()
        self.w.event(self.wid, self.key, {'job_id': job['id'], 'lease': job['lease'],
            'kind': 'log', 'text': 'Opening Microsoft sign-in on this client'})
        from mail_worker_messages import localize_mail_message
        expected = localize_mail_message('Opening Microsoft sign-in on this client')
        self.assertNotEqual(expected, 'Opening Microsoft sign-in on this client')
        self.assertEqual(self.s.logs[-1], expected)

    def test_pair_stores_only_hash(self):
        self.assertNotIn(self.key, json.dumps(self.s.saved))
        self.assertEqual(self.s.saved['client_workers'][self.wid]['hash'], hashlib.sha256(self.key.encode()).hexdigest())
        self.assertNotIn('hash', self.w.public_workers()[0])

    def test_wrong_key_rejected(self):
        with self.assertRaises(PermissionError): self.w.poll(self.wid, 'wrong', {})

    def test_jobs_pinned_to_one_worker(self):
        job = self.claim()
        other, key = self.w.pair()
        self.assertFalse(self.w.poll(other, key, {})['jobs'])
        with self.assertRaises(PermissionError):
            self.w.event(other, key, {'job_id': job['id'], 'lease': job['lease']})
        self.assertNotIn('fixture-password', json.dumps(self.s.saved['client_jobs']))

    def test_result_idempotent_and_saved(self):
        job = self.claim()
        self.result(job)
        self.assertEqual(self.s.saved['folders']['Default'][0]['status'], 'OK')
        self.assertTrue(self.result(job)['already_done'])
        self.assertEqual(self.s._done_count, 1)

    def test_changed_account_rejects_token(self):
        job = self.claim()
        self.s._state['folders']['Default'][0]['password'] = 'new-password'
        with self.assertRaises(ValueError): self.result(job)
        self.assertNotIn('oauth2_token', self.s._state['folders']['Default'][0])

    def test_revoke_cancels_and_blocks(self):
        job = self.claim()
        self.w.revoke(self.wid)
        self.assertEqual(self.s.saved['client_jobs'][job['id']]['status'], 'cancelled')
        with self.assertRaises(PermissionError): self.w.poll(self.wid, self.key, {})

    def test_stop_notifies_child(self):
        job = self.claim()
        self.w.stop()
        self.assertIn(job['id'], self.w.poll(self.wid, self.key, {'active': [job['id']]})['cancel'])
        self.assertTrue(self.result(job)['cancel'])

    def test_lost_is_not_reassigned(self):
        job = self.claim()
        self.now += 100
        self.w.refresh_status()
        self.assertEqual(self.s._state['client_jobs'][job['id']]['status'], 'lost')
        self.assertFalse(self.w.poll(self.wid, self.key, {})['jobs'])

    def test_restore_keys_and_pending_queue(self):
        self.w.start({'worker_id': self.wid})
        restored = FakeService()
        restored._state = copy.deepcopy(self.s.saved)
        controller = ClientMailWorker(restored, clock=lambda: self.now)
        self.assertEqual(len(controller.poll(self.wid, self.key, {})['jobs']), 1)

    def test_cloud_failure_rolls_back_result(self):
        job = self.claim()
        def fail(): raise OSError('fixture cloud unavailable')
        self.s._save_unlocked = fail
        with self.assertRaises(OSError): self.result(job)
        self.assertNotIn('oauth2_token', self.s._state['folders']['Default'][0])

    def test_log_redacts_password(self):
        job = self.claim()
        self.w.event(self.wid, self.key, {'job_id': job['id'], 'lease': job['lease'], 'kind': 'log', 'text': 'fixture-password'})
        self.assertNotIn('fixture-password', self.s.logs[-1])

    def test_browser_failure_is_not_misreported_as_account_verification(self):
        job=self.claim()
        self.result(job,ok=False,failure_code='cdp_connect',failure_line=203,
                    failure_message='fixture-password should never be logged')
        row=self.s._state['folders']['Default'][0]
        self.assertIn('Chromium',row['status'])
        self.assertIn('203',row['status'])
        self.assertNotIn('fixture-password',' '.join(self.s.logs))
        self.assertNotIn('xác minh',row['status'])

    def test_browser_exit_diagnostic_survives_save(self):
        job=self.claim()
        self.result(job,ok=False,failure_code='browser_exited',browser_exit=-1073741515)
        self.assertIn('-1073741515',self.s.saved['folders']['Default'][0]['status'])

    def test_launcher_contains_only_scoped_key(self):
        bat = launcher('https://checktiktok.site', self.wid, self.key, Path(__file__).parent)
        self.assertIn(self.key, bat)
        self.assertNotIn('fixture-password', bat)
        script = base64.b64decode(bat.split('-EncodedCommand ', 1)[1].splitlines()[0]).decode('utf-16le')
        self.assertIn('ProtectedData', script)
        self.assertIn('Get-FileHash', script)

    def test_package_contains_the_exact_worker_files(self):
        root = Path(__file__).parent
        bat = launcher('https://checktiktok.site', self.wid, self.key, root)
        self.assertIn('TF_MAIL_ORIGIN=https://checktiktok.site', bat)
        for name in ('mail_worker.ps1', 'mail_cdp_worker.cs', 'mail_worker_tray.ps1'):
            prefix = f'REM TF_ASSET {name} '
            payload = ''.join(line[len(prefix):] for line in bat.splitlines() if line.startswith(prefix))
            self.assertEqual(base64.b64decode(payload), (root / 'static' / name).read_bytes())

    def test_launcher_detaches_hidden_setup_without_console_pause(self):
        bat=launcher('https://checktiktok.site',self.wid,self.key,Path(__file__).parent)
        self.assertIn('start "" powershell.exe -WindowStyle Hidden',bat)
        self.assertNotIn('pause',bat.lower())
        self.assertIn('setup-started.log',bat)
        script = base64.b64decode(bat.split('-EncodedCommand ', 1)[1].splitlines()[0]).decode('utf-16le')
        self.assertIn('setup-error.log',script)
        self.assertIn("'-Install'", script)
        self.assertIn("Join-Path $r 'mail_worker_tray.ps1'", script)
        self.assertLess(max(map(len, bat.splitlines())), 8191)

    def test_api_worker_key_and_owner_boundary(self):
        import server
        from fastapi.testclient import TestClient
        with patch.object(server, '_is_cloud_runtime', return_value=True), \
             patch.object(server, '_prepare_client_mail_service', return_value=self.s), \
             patch.object(server, '_extract_vip_user', return_value=None):
            client = TestClient(server.app)
            self.assertEqual(client.get('/api/outlook-oauth/state').status_code, 403)
            self.assertEqual(client.post('/api/outlook-oauth/worker/download').status_code, 403)
            self.assertEqual(client.post('/api/outlook-oauth/worker/poll', json={}).status_code, 403)
            headers={'X-Mail-Worker-Id': self.wid, 'X-Mail-Worker-Token': self.key}
            response=client.post('/api/outlook-oauth/worker/poll',json={},headers=headers)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['jobs'], [])

    def test_api_download_is_admin_only_and_uncacheable(self):
        import server
        from fastapi.testclient import TestClient
        with patch.object(server, '_is_cloud_runtime', return_value=True), \
             patch.object(server, '_prepare_client_mail_service', return_value=self.s), \
             patch.object(server, '_extract_vip_user', return_value={'username':'tuandzvcc','role':'admin'}):
            response=TestClient(server.app).post('/api/outlook-oauth/worker/download')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
            self.assertIn('TikFlow_Mail_Worker_Setup.bat',response.headers['Content-Disposition'])
            self.assertNotIn('fixture-password',response.text)

    def test_primary_forwards_cloud_installer_bytes(self):
        import server
        from fastapi.testclient import TestClient
        from types import SimpleNamespace

        payload = b'@echo off\r\nREM Tray installer from Mail backend\r\n'
        upstream = SimpleNamespace(status_code=200, content=payload, headers={
            'content-type': 'application/octet-stream',
            'content-disposition': 'attachment; filename="TikFlow_Mail_Worker_Setup.bat"',
            'x-mail-worker-id': self.wid,
        })
        with patch.object(server, '_is_cloud_runtime', return_value=False), \
             patch.object(server, '_mail_should_forward_to_cloud', return_value=True), \
             patch.object(server.requests, 'request', return_value=upstream):
            response = TestClient(server.app).post('/api/outlook-oauth/worker/download')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, payload)
        self.assertEqual(response.headers['X-Mail-Worker-Id'], self.wid)

    def test_customer_vaults_isolate_mail_and_worker_sessions_across_reload(self):
        import server
        from fastapi.testclient import TestClient
        from outlook_client_worker import MailLocalVaultStore
        from outlook_web_store import OutlookWebService

        users = {
            'owner': {'username': 'tuandzvcc', 'role': 'admin'},
            'alice': {'username': 'alice', 'mail_access': True, 'mail_vault_id': 'a' * 32},
            'bob': {'username': 'bob', 'mail_access': True, 'mail_vault_id': 'b' * 32},
            'guest': {'username': 'guest'},
        }
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        vault_dir = Path(temp.name)
        owner_store = MailLocalVaultStore(vault_dir)
        owner_store.save({'current_folder': 'Default', 'settings': {},
                          'folders': {'Default': [{'row_id': 'legacy', 'email': 'owner@example.com'}]}})

        def authenticate(req):
            return users.get(req.headers.get('authorization', '').removeprefix('Bearer '))

        def headers(user):
            return {'Authorization': f'Bearer {user}'}

        owner_service = OutlookWebService(store_path=None)
        with patch.object(server, '_is_cloud_runtime', return_value=True), \
             patch.object(server, '_extract_vip_user', side_effect=authenticate), \
             patch.object(server, '_load_vip_users_unlocked', return_value=users), \
             patch.object(server, '_get_supabase_sync_config', return_value={
                 'configured': True, 'url': 'https://storage.example', 'key': 'fixture-key'}), \
             patch.object(server, '_MAIL_CLIENT_SERVICES', {}), \
             patch('outlook_web_store.OUTLOOK_WEB_SERVICE', owner_service), \
             patch.object(server, 'MAIL_VAULTS_DIR', vault_dir), \
             patch.object(server, '_schedule_peer_sync_push'):
            client = TestClient(server.app)
            base = '/api/outlook-oauth/'
            self.assertEqual(client.get(base + 'state', headers=headers('guest')).status_code, 403)
            self.assertEqual(client.get(base + 'state', headers=headers('alice')).json()['rows'], [])
            self.assertEqual(client.get(base + 'state', headers=headers('owner')).json()['rows'][0]['email'], 'owner@example.com')
            self.assertEqual(client.post(base + 'migrate-local', headers=headers('alice'), json={}).status_code, 403)
            self.assertEqual(client.get(base + 'state', headers={**headers('owner'), 'X-Mail-Scope': 'a' * 32}).status_code, 403)

            folder = client.post(base + 'folder', headers=headers('alice'), json={'action': 'add', 'name': 'Alice only'})
            self.assertEqual(folder.status_code, 200)
            imported = client.post(base + 'rows', headers=headers('alice'), json={
                'action': 'import', 'raw_text': 'alice@example.com|fixture-password'})
            self.assertEqual(imported.status_code, 200)
            worker = client.post(base + 'worker/download', headers=headers('alice'))
            self.assertEqual(worker.status_code, 200)
            worker_id = worker.headers['X-Mail-Worker-Id']
            key = worker.text.split('set "TF_MAIL_TOKEN=', 1)[1].split('"', 1)[0]
            worker_headers = {'X-Mail-Worker-Id': worker_id, 'X-Mail-Worker-Token': key}

            bob = client.get(base + 'state', headers=headers('bob')).json()
            self.assertEqual((bob['folders'], bob['rows'], bob['workers']), (['Default'], [], []))
            self.assertEqual(client.post(base + 'worker/revoke', headers=headers('bob'), json={'worker_id': worker_id}).status_code, 400)
            self.assertEqual(client.post(base + 'worker/poll', headers={**worker_headers,
                'X-Mail-Worker-Token': key.replace('a' * 32, 'b' * 32, 1)}, json={}).status_code, 403)

            server._MAIL_CLIENT_SERVICES.clear()
            restored = client.get(base + 'state', headers=headers('alice')).json()
            self.assertEqual(restored['current_folder'], 'Alice only')
            self.assertEqual(restored['rows'][0]['email'], 'alice@example.com')
            self.assertEqual(client.post(base + 'worker/poll', headers=worker_headers, json={}).status_code, 200)
            users['alice']['mail_access'] = False
            self.assertEqual(client.post(base + 'worker/poll', headers=worker_headers, json={}).status_code, 403)
            self.assertEqual(client.get(base + 'state', headers=headers('alice')).status_code, 403)
            self.assertEqual(owner_store.load()['folders']['Default'][0]['email'], 'owner@example.com')

    def test_admin_grant_keeps_the_same_vault_after_revoking_and_reenabling(self):
        import server
        from fastapi.testclient import TestClient

        users = {
            'owner': {'username': 'tuandzvcc', 'role': 'admin'},
            'alice': {'username': 'alice', 'role': 'member', 'created_at': 1},
        }

        def authenticate(req, body=None):
            return users.get(req.headers.get('authorization', '').removeprefix('Bearer '))

        with patch.object(server, '_extract_vip_user', side_effect=authenticate), \
             patch.object(server, '_load_vip_users_unlocked', return_value=users), \
             patch.object(server, '_load_blocked_devices_unlocked', return_value={}), \
             patch.object(server, '_load_sync_meta_unlocked', return_value={'deleted_users': {}}), \
             patch.object(server, '_save_vip_users_unlocked'):
            client = TestClient(server.app)
            endpoint = '/api/vip/admin/users'
            grant = {'username': 'alice', 'mail_access': True}
            owner = {'Authorization': 'Bearer owner'}
            self.assertEqual(client.post(endpoint, headers={'Authorization': 'Bearer alice'}, json=grant).status_code, 403)
            first = client.post(endpoint, headers=owner, json=grant)
            self.assertEqual(first.status_code, 200)
            scope = first.json()['user']['mail_scope']
            self.assertEqual(len(scope), 32)
            revoked = client.post(endpoint, headers=owner, json={**grant, 'mail_access': False})
            self.assertIsNone(revoked.json()['user']['mail_scope'])
            restored = client.post(endpoint, headers=owner, json=grant)
            self.assertEqual(restored.json()['user']['mail_scope'], scope)
            self.assertEqual(restored.json()['user']['role'], 'member')

    def test_change_recovery_keeps_old_email_until_bot_succeeds(self):
        row = self.s._state['folders']['Default'][0]
        row['recovery_email'] = 'fixtureold@fviainboxes.com'
        row['oauth2_token'] = 'fixture-existing-token-long'
        self.w.start({'worker_id': self.wid, 'mode': 'change_recovery', 'recovery_suffix': 'tuandzvcc'})
        self.assertEqual(row['recovery_email'], 'fixtureold@fviainboxes.com')
        job = self.w.poll(self.wid, self.key, {})['jobs'][0]
        self.assertEqual(job['mode'], 'change_recovery')
        self.assertEqual(job['new_recovery_email'], 'fixturetuandzvcc@fviainboxes.com')
        self.assertEqual(job['account']['recovery_email'], 'fixtureold@fviainboxes.com')
        self.w.event(self.wid, self.key, {'job_id': job['id'], 'lease': job['lease'],
            'kind': 'result', 'ok': True, 'recovery_email': 'fixturetuandzvcc@fviainboxes.com'})
        self.assertEqual(row['recovery_email'], 'fixturetuandzvcc@fviainboxes.com')
        self.assertEqual(row['status'], 'OK')

    def test_change_recovery_failure_preserves_old_recovery_email(self):
        row = self.s._state['folders']['Default'][0]
        row['recovery_email'] = 'fixtureold@fviainboxes.com'
        self.w.start({'worker_id': self.wid, 'mode': 'change_recovery', 'recovery_suffix': 'tuandzvcc'})
        job = self.w.poll(self.wid, self.key, {})['jobs'][0]
        self.w.event(self.wid, self.key, {'job_id': job['id'], 'lease': job['lease'],
            'kind': 'result', 'ok': False, 'failure_code': 'recovery_change_failed',
            'recovery_email': 'fixtureold@fviainboxes.com'})
        self.assertEqual(row['recovery_email'], 'fixtureold@fviainboxes.com')
        self.assertIn('Chưa hoàn tất đổi mail khôi phục', row['status'])

    def test_cancelled_job_does_not_overwrite_later_ok_status_on_poll(self):
        job = self.claim()
        self.w.stop()
        row = self.s._state['folders']['Default'][0]
        self.assertEqual(row['status'], 'Đã dừng')
        row['status'] = 'OK'
        self.w.refresh_status()
        self.assertEqual(row['status'], 'OK')

    def test_change_password_updates_password_and_refreshes_oauth2(self):
        row = self.s._state['folders']['Default'][0]
        row['oauth2_token'] = 'old-oauth-token-value'
        self.w.start({'worker_id': self.wid, 'mode': 'change_password', 'new_password': 'NewStrongPass!2026'})
        self.assertEqual(row['password'], 'fixture-password')
        job = self.w.poll(self.wid, self.key, {})['jobs'][0]
        self.assertEqual(job['mode'], 'change_password')
        self.assertEqual(job['new_password'], 'NewStrongPass!2026')
        self.w.event(self.wid, self.key, {'job_id': job['id'], 'lease': job['lease'],
            'kind': 'log', 'text': 'secret NewStrongPass!2026 logged'})
        self.assertNotIn('NewStrongPass!2026', self.s.logs[-1])
        self.w.event(self.wid, self.key, {'job_id': job['id'], 'lease': job['lease'],
            'kind': 'result', 'ok': True, 'password_changed': True,
            'refresh_token': 'M.C500_NEW_REFRESH_TOKEN_VALID'})
        self.assertEqual(row['password'], 'NewStrongPass!2026')
        self.assertEqual(row['oauth2_token'], 'M.C500_NEW_REFRESH_TOKEN_VALID')
        self.assertEqual(row['status'], 'OK')
        self.assertFalse(row['checked'])

    def test_change_both_updates_recovery_password_and_oauth2(self):
        row = self.s._state['folders']['Default'][0]
        row['recovery_email'] = 'fixtureold@fviainboxes.com'
        row['oauth2_token'] = 'old-oauth-token-value'
        self.w.start({
            'worker_id': self.wid,
            'mode': 'change_both',
            'recovery_suffix': 'tuandzvcc',
            'new_password': 'ComboStrongPass!99',
        })
        job = self.w.poll(self.wid, self.key, {})['jobs'][0]
        self.assertEqual(job['mode'], 'change_both')
        self.assertEqual(job['new_recovery_email'], 'fixturetuandzvcc@fviainboxes.com')
        self.assertEqual(job['new_password'], 'ComboStrongPass!99')
        self.w.event(self.wid, self.key, {'job_id': job['id'], 'lease': job['lease'],
            'kind': 'result', 'ok': True,
            'recovery_email': 'fixturetuandzvcc@fviainboxes.com',
            'recovery_changed': True, 'password_changed': True,
            'refresh_token': 'M.C500_COMBO_REFRESH_TOKEN_OK'})
        self.assertEqual(row['recovery_email'], 'fixturetuandzvcc@fviainboxes.com')
        self.assertEqual(row['password'], 'ComboStrongPass!99')
        self.assertEqual(row['oauth2_token'], 'M.C500_COMBO_REFRESH_TOKEN_OK')
        self.assertEqual(row['status'], 'OK')

    def test_local_vault_store_works_without_supabase_and_isolates_vaults(self):
        import server
        import tempfile
        from pathlib import Path
        from fastapi.testclient import TestClient
        from outlook_web_store import OutlookWebService

        users = {
            'owner': {'username': 'tuandzvcc', 'role': 'admin'},
            'alice': {'username': 'alice', 'mail_access': True, 'mail_vault_id': 'c' * 32},
            'bob': {'username': 'bob', 'mail_access': True, 'mail_vault_id': 'd' * 32},
        }

        def authenticate(req):
            return users.get(req.headers.get('authorization', '').removeprefix('Bearer '))

        def headers(user):
            return {'Authorization': f'Bearer {user}'}

        with tempfile.TemporaryDirectory() as tmpdir:
            vault_dir = Path(tmpdir)
            owner_service = OutlookWebService(store_path=None)
            with patch.object(server, '_is_cloud_runtime', return_value=True), \
                 patch.object(server, '_extract_vip_user', side_effect=authenticate), \
                 patch.object(server, '_load_vip_users_unlocked', return_value=users), \
                 patch.object(server, '_get_supabase_sync_config', return_value={'configured': False, 'url': '', 'key': ''}), \
                 patch.object(server, 'MAIL_VAULTS_DIR', vault_dir), \
                 patch.object(server, '_MAIL_CLIENT_SERVICES', {}), \
                 patch.object(server, '_schedule_peer_sync_push'), \
                 patch('outlook_web_store.OUTLOOK_WEB_SERVICE', owner_service):
                client = TestClient(server.app)
                base = '/api/outlook-oauth/'
                self.assertEqual(client.get(base + 'state', headers=headers('owner')).status_code, 200)
                self.assertEqual(client.post(base + 'rows', headers=headers('owner'), json={
                    'action': 'import', 'raw_text': 'ownerlocal@example.com|fixture-pass'}).status_code, 200)
                self.assertEqual(client.post(base + 'folder', headers=headers('alice'), json={
                    'action': 'add', 'name': 'AliceLocal'}).status_code, 200)
                self.assertEqual(client.post(base + 'rows', headers=headers('alice'), json={
                    'action': 'import', 'raw_text': 'alicelocal@example.com|fixture-pass'}).status_code, 200)
                self.assertEqual(client.post(base + 'worker/download', headers=headers('alice')).status_code, 200)
                self.assertTrue((vault_dir / 'outlook_client_worker_v1.json').is_file())
                self.assertTrue((vault_dir / f"outlook_client_worker_{'c' * 32}_v1.json").is_file())

                # Bob cannot see Alice's or Owner's data.
                bob_st = client.get(base + 'state', headers=headers('bob')).json()
                self.assertEqual((bob_st['folders'], bob_st['rows'], bob_st['workers']), (['Default'], [], []))

                # Clear in-memory cache and confirm persistence across restart.
                server._MAIL_CLIENT_SERVICES.clear()
                owner_restored = OutlookWebService(store_path=None)
                with patch('outlook_web_store.OUTLOOK_WEB_SERVICE', owner_restored):
                    o_st = client.get(base + 'state', headers=headers('owner')).json()
                    self.assertEqual(o_st['rows'][0]['email'], 'ownerlocal@example.com')
                    a_st = client.get(base + 'state', headers=headers('alice')).json()
                    self.assertEqual(a_st['current_folder'], 'AliceLocal')
                    self.assertEqual(a_st['rows'][0]['email'], 'alicelocal@example.com')

    def test_mail_vault_export_merge_cold_boot_and_dropped_backup(self):
        import os
        import server
        import tempfile
        from pathlib import Path
        from outlook_client_worker import (
            export_local_mail_vaults,
            merge_remote_mail_vaults,
        )
        from outlook_web_store import OutlookWebService

        with tempfile.TemporaryDirectory() as tmpdir:
            vdir = Path(tmpdir)
            owner_file = vdir / 'outlook_client_worker_v1.json'
            # Simulate a dropped Supabase backup without _vault_updated_at.
            dropped = {
                'current_folder': 'Default',
                'settings': {},
                'folders': {'Default': [{'row_id': 'r1', 'email': 'backup@example.com'}]},
            }
            owner_file.write_text(json.dumps(dropped), encoding='utf-8')
            old_ts = 1798700000.0
            os.utime(owner_file, (old_ts, old_ts))

            exported = export_local_mail_vaults(vdir)
            self.assertIn('owner', exported)
            self.assertEqual(exported['owner']['_vault_updated_at'], old_ts)

            # Empty cold-boot remote with ts=0 must NOT overwrite populated local vault.
            empty_remote = {
                'owner': {
                    'current_folder': 'Default',
                    'settings': {},
                    'folders': {'Default': []},
                    '_vault_updated_at': 0,
                }
            }
            self.assertEqual(merge_remote_mail_vaults(vdir, empty_remote), [])
            self.assertEqual(
                json.loads(owner_file.read_text(encoding='utf-8'))['folders']['Default'][0]['email'],
                'backup@example.com',
            )

            # Newer remote overwrites local and hot-updates in-memory service.
            svc = OutlookWebService(store_path=None, initial_state=dropped)
            newer_ts = old_ts + 500.0
            newer_remote = {
                'owner': {
                    'current_folder': 'Default',
                    'settings': {},
                    'folders': {'Default': [{'row_id': 'r2', 'email': 'newer@example.com'}]},
                    '_vault_updated_at': newer_ts,
                }
            }
            with patch.object(server, '_MAIL_CLIENT_SERVICES', {'owner': svc}):
                updated = merge_remote_mail_vaults(vdir, newer_remote)
                self.assertEqual(len(updated), 1)
                server._apply_synced_mail_vaults_to_memory(updated)
            self.assertEqual(svc._state['folders']['Default'][0]['email'], 'newer@example.com')
            saved = json.loads(owner_file.read_text(encoding='utf-8'))
            self.assertEqual(saved['_vault_updated_at'], newer_ts)

            # Re-applying the same timestamp does not trigger another write/change.
            self.assertEqual(merge_remote_mail_vaults(vdir, newer_remote), [])

            # Empty cold-boot remote with a NEWER timestamp and no _vault_explicit_empty
            # must NOT wipe a populated local vault.
            cold_empty_newer = {
                'owner': {
                    'current_folder': 'Default',
                    'settings': {},
                    'folders': {'Default': []},
                    '_vault_updated_at': newer_ts + 999.0,
                }
            }
            self.assertEqual(merge_remote_mail_vaults(vdir, cold_empty_newer), [])
            self.assertEqual(
                json.loads(owner_file.read_text(encoding='utf-8'))['folders']['Default'][0]['email'],
                'newer@example.com',
            )

            # Saving an empty state over a populated vault via MailLocalVaultStore.save()
            # marks _vault_explicit_empty=True so explicit clears still propagate via merge.
            from outlook_client_worker import MailLocalVaultStore
            with tempfile.TemporaryDirectory() as clear_dir:
                clear_store = MailLocalVaultStore(Path(clear_dir))
                clear_store.save({
                    'current_folder': 'Default',
                    'settings': {},
                    'folders': {'Default': [{'row_id': 'c1', 'email': 'to-clear@example.com'}]},
                })
                pop_ts = clear_store.load()['_vault_updated_at']
                self.assertNotIn('_vault_explicit_empty', clear_store.load())
                clear_store.save({
                    'current_folder': 'Default',
                    'settings': {},
                    'folders': {'Default': []},
                })
                cleared_state = clear_store.load()
                self.assertTrue(cleared_state.get('_vault_explicit_empty'))
                self.assertGreaterEqual(cleared_state['_vault_updated_at'], pop_ts)

                # Propagate the explicit clear to vdir (bump timestamp strictly newer).
                cleared_remote = {'owner': {**cleared_state, '_vault_updated_at': newer_ts + 2000.0}}
                applied = merge_remote_mail_vaults(vdir, cleared_remote)
                self.assertEqual(len(applied), 1)
                self.assertEqual(json.loads(owner_file.read_text(encoding='utf-8'))['folders']['Default'], [])

    def test_r2_vault_encryption_and_mail_store_restore(self):
        import tempfile
        from pathlib import Path
        from r2_vault_store import encrypt_vault_json, decrypt_vault_json, R2VaultError
        from outlook_client_worker import MailLocalVaultStore

        secret = 'test-r2-secret-key-2027'
        sample = {'current_folder': 'Default', 'folders': {'Default': [{'email': 'r2@hotmail.com', 'password': 'pw'}]}}
        blob = encrypt_vault_json(sample, secret)
        self.assertTrue(blob.startswith(b'TFR2V1'))
        self.assertNotIn(b'r2@hotmail.com', blob)
        self.assertEqual(decrypt_vault_json(blob, secret), sample)
        with self.assertRaises(R2VaultError):
            decrypt_vault_json(blob, 'wrong-secret-key')

        class _FakeR2:
            configured = True
            def __init__(self):
                self.objects = {}
            def put_json(self, name, payload):
                self.objects[name] = copy.deepcopy(payload)
                return 128
            def get_json(self, name):
                return copy.deepcopy(self.objects.get(name))

        fake_r2 = _FakeR2()
        with tempfile.TemporaryDirectory() as d1, tempfile.TemporaryDirectory() as d2:
            pc_store = MailLocalVaultStore(Path(d1), cloud_client=fake_r2)
            pc_store.save(sample)
            self.assertIn('mail_vault_owner.bin', fake_r2.objects)
            # Cold-boot Render instance with empty disk restores directly from R2.
            render_store = MailLocalVaultStore(Path(d2), cloud_client=fake_r2)
            restored = render_store.load()
            self.assertEqual(restored['folders']['Default'][0]['email'], 'r2@hotmail.com')
            self.assertTrue((Path(d2) / 'outlook_client_worker_v1.json').is_file())


if __name__ == '__main__': unittest.main()
