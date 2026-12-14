import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import dev_mail_worker as dev


class DevMailWorkerTests(unittest.TestCase):
    def test_reuses_existing_local_pair_and_process(self):
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {'LOCALAPPDATA': temporary}):
            wid = 'a' * 24
            root = Path(temporary) / 'TikFlow' / 'MailWorker' / wid
            root.mkdir(parents=True)
            (root / 'config.bin').write_bytes(b'fixture-sealed')
            metadata = dev._metadata_path()
            metadata.parent.mkdir(parents=True)
            metadata.write_text(json.dumps({'id': wid, 'origin': 'https://fixture.invalid'}))
            source = Path(temporary) / 'repo' / 'static'
            source.mkdir(parents=True)
            for name in ('mail_worker.ps1', 'mail_cdp_worker.cs'):
                (source / name).write_text('fixture')
            state = {'workers': [{'id': wid, 'online': True, 'revoked': False, 'progressive_oauth': True}]}
            with patch.object(dev, '_snapshot', return_value=state) as snapshot, patch.object(dev, '_running', return_value=True), \
                 patch.object(dev.requests, 'post') as pair, patch.object(dev.subprocess, 'Popen') as launch:
                result = dev.ensure_dev_worker(source.parent, 'https://fixture.invalid', 'Bearer fixture')
                self.assertEqual(result['worker_id'], wid)
                snapshot.assert_called_once()
                pair.assert_not_called()
                launch.assert_not_called()

    def test_bootstrap_protects_key_and_does_not_execute_bat(self):
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {'LOCALAPPDATA': temporary}):
            source = Path(temporary) / 'repo' / 'static'
            source.mkdir(parents=True)
            for name in ('mail_worker.ps1', 'mail_cdp_worker.cs'):
                (source / name).write_text('fixture')
            wid, key = 'b' * 24, 'fixture-key-' * 4
            response = SimpleNamespace(text=f'set "TF_MAIL_ID={wid}"\nset "TF_MAIL_TOKEN={key}"', raise_for_status=lambda: None)
            states = [{'workers': []}, {'workers': [{'id': wid, 'online': True}]}]
            with patch.object(dev, '_snapshot', side_effect=states), patch.object(dev, '_running', return_value=False), \
                 patch.object(dev.requests, 'post', return_value=response), \
                 patch.object(dev.subprocess, 'run', return_value=SimpleNamespace(returncode=0)) as protect, \
                 patch.object(dev.subprocess, 'Popen', return_value=SimpleNamespace(poll=lambda: None)) as launch:
                result = dev.ensure_dev_worker(source.parent, 'https://fixture.invalid', 'Bearer fixture')
                self.assertEqual(result['worker_id'], wid)
                self.assertNotIn(key, repr(protect.call_args.args))
                self.assertIn('ProtectedData', str(protect.call_args.args))
                self.assertNotIn(key, dev._metadata_path().read_text())
                self.assertNotIn('.bat', repr(launch.call_args))
                self.assertIn('mail_worker.ps1', repr(launch.call_args))

    def test_replaces_pair_when_queue_origin_changes(self):
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {'LOCALAPPDATA': temporary}):
            old_id, new_id = 'a' * 24, 'b' * 24
            old_root = Path(temporary) / 'TikFlow' / 'MailWorker' / old_id
            old_root.mkdir(parents=True)
            (old_root / 'config.bin').write_bytes(b'old-pair')
            metadata = dev._metadata_path()
            metadata.parent.mkdir(parents=True)
            metadata.write_text(json.dumps({'id': old_id, 'origin': 'https://old.invalid'}))
            source = Path(temporary) / 'repo' / 'static'
            source.mkdir(parents=True)
            for name in ('mail_worker.ps1', 'mail_cdp_worker.cs'):
                (source / name).write_text('fixture')
            key = 'fixture-key-' * 4
            response = SimpleNamespace(text=f'set "TF_MAIL_ID={new_id}"\nset "TF_MAIL_TOKEN={key}"', raise_for_status=lambda: None)
            states = [{'workers': [{'id': old_id, 'online': True}]},
                      {'workers': [{'id': new_id, 'online': True, 'progressive_oauth': True}]}]
            with patch.object(dev, '_snapshot', side_effect=states), \
                 patch.object(dev, '_running', side_effect=lambda root: root == old_root), \
                 patch.object(dev.requests, 'post', return_value=response) as pair, \
                 patch.object(dev, '_protect_json') as protect, \
                 patch.object(dev.subprocess, 'Popen', return_value=SimpleNamespace(poll=lambda: None)):
                result = dev.ensure_dev_worker(source.parent, 'https://new.invalid', 'Bearer fixture')
            self.assertEqual(result['worker_id'], new_id)
            self.assertTrue(result['progressive_oauth'])
            self.assertEqual(pair.call_args.args[0], 'https://new.invalid/api/outlook-oauth/worker/download')
            self.assertEqual(protect.call_args.args[1]['origin'], 'https://new.invalid')
            self.assertEqual(json.loads(metadata.read_text()), {'id': new_id, 'origin': 'https://new.invalid'})
            self.assertTrue((old_root / 'stop.flag').is_file())

    def test_dev_endpoint_requires_owner_and_local_windows_runtime(self):
        import server
        from fastapi.testclient import TestClient
        client = TestClient(server.app)
        with patch.object(server, '_extract_vip_user', return_value=None):
            self.assertEqual(client.post('/api/outlook-oauth/dev-worker/ensure').status_code, 403)
        with patch.object(server, '_extract_vip_user', return_value={'username': 'tuandzvcc', 'role': 'admin'}), \
             patch.object(server, '_is_cloud_runtime', return_value=True):
            self.assertEqual(client.post('/api/outlook-oauth/dev-worker/ensure').status_code, 409)

    def test_local_dev_recovery_runner_runs_and_syncs_render_on_success(self):
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {'LOCALAPPDATA': temporary}):
            source = Path(temporary) / 'repo' / 'static'
            source.mkdir(parents=True)
            for name in ('mail_worker.ps1', 'mail_cdp_worker.cs'):
                (source / name).write_text('fixture')
            runner = dev.LocalDevRecoveryRunner()
            snap = {
                'current_folder': 'Default',
                'settings': {'threads': 1, 'timeout': 240, 'show_browser': True, 'proxies_text': ''},
                'rows': [{
                    'row_id': 'r1',
                    'email': 'garrettjaden8702@hotmail.com',
                    'password': 'pw1',
                    'recovery_email': 'garrettjaden8702lpm@fviainboxes.com',
                    'oauth2_token': 'M.token',
                    'client_id': dev.CLIENT_ID,
                    'proxy': '',
                    'status': 'OK',
                    'checked': True,
                }],
                'logs': [],
                'job': {'running': False, 'done': 0, 'total': 0, 'ok_count': 0, 'err_count': 0},
            }
            fake_proc = SimpleNamespace(pid=99999, poll=lambda: None)
            with patch.object(dev.subprocess, 'run', return_value=SimpleNamespace(returncode=0)), \
                 patch.object(dev.subprocess, 'Popen', return_value=fake_proc) as popen:
                merged = runner.start(
                    snap,
                    {'mode': 'change_recovery', 'row_ids': ['r1'], 'recovery_suffix': 'tuandzvcc'},
                    'http://127.0.0.1:8000',
                    'Bearer jwt1',
                    'https://render.invalid',
                    source.parent,
                )
            self.assertTrue(merged['job']['running'])
            self.assertEqual(merged['rows'][0]['status'], 'Đang chạy trên PC dev')
            self.assertNotIn('máy khách', repr(merged['logs']))
            self.assertIn('-JobPath', repr(popen.call_args.args))
            jid = next(iter(runner._jobs))
            lease = runner._jobs[jid]['lease']
            with patch.object(dev.requests, 'post') as post_render:
                reply = runner.handle_event(
                    runner._wid,
                    runner._token,
                    {
                        'job_id': jid,
                        'lease': lease,
                        'kind': 'result',
                        'ok': True,
                        'recovery_email': 'garrettjaden8702tuandzvcc@fviainboxes.com',
                    },
                )
            self.assertFalse(reply['cancel'])
            self.assertEqual(post_render.call_count, 1)
            self.assertEqual(
                post_render.call_args.kwargs['json']['raw_text'],
                f'garrettjaden8702@hotmail.com|pw1|garrettjaden8702tuandzvcc@fviainboxes.com|M.token|{dev.CLIENT_ID}',
            )
            after = runner.merge_snapshot(snap)
            self.assertEqual(after['rows'][0]['recovery_email'], 'garrettjaden8702tuandzvcc@fviainboxes.com')
            self.assertFalse(after['rows'][0]['checked'])
            self.assertFalse(after['job']['running'])

    def test_local_dev_recovery_runner_failure_keeps_old_email(self):
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {'LOCALAPPDATA': temporary}):
            source = Path(temporary) / 'repo' / 'static'
            source.mkdir(parents=True)
            for name in ('mail_worker.ps1', 'mail_cdp_worker.cs'):
                (source / name).write_text('fixture')
            runner = dev.LocalDevRecoveryRunner()
            snap = {
                'current_folder': 'Default',
                'settings': {'threads': 1, 'timeout': 240, 'show_browser': True},
                'rows': [{
                    'row_id': 'r1',
                    'email': 'garrettjaden8702@hotmail.com',
                    'password': 'pw1',
                    'recovery_email': 'garrettjaden8702lpm@fviainboxes.com',
                    'oauth2_token': '',
                    'status': 'Chờ chạy',
                    'checked': True,
                }],
                'logs': [],
            }
            fake_proc = SimpleNamespace(pid=99999, poll=lambda: None)
            with patch.object(dev.subprocess, 'run', return_value=SimpleNamespace(returncode=0)), \
                 patch.object(dev.subprocess, 'Popen', return_value=fake_proc):
                runner.start(
                    snap,
                    {'mode': 'change_recovery', 'row_ids': ['r1'], 'recovery_suffix': 'tuandzvcc'},
                    'http://127.0.0.1:8000',
                    'Bearer jwt1',
                    'https://render.invalid',
                    source.parent,
                )
            jid = next(iter(runner._jobs))
            lease = runner._jobs[jid]['lease']
            with patch.object(dev.requests, 'post') as post_render:
                runner.handle_event(
                    runner._wid,
                    runner._token,
                    {
                        'job_id': jid,
                        'lease': lease,
                        'kind': 'result',
                        'ok': False,
                        'recovery_email': 'garrettjaden8702lpm@fviainboxes.com',
                        'failure_code': 'recovery_change_failed',
                    },
                )
            post_render.assert_not_called()
            after = runner.merge_snapshot(snap)
            self.assertEqual(after['rows'][0]['recovery_email'], 'garrettjaden8702lpm@fviainboxes.com')
            self.assertIn('Chưa hoàn tất đổi mail khôi phục', after['rows'][0]['status'])

    def test_local_dev_change_both_updates_recovery_password_and_oauth2(self):
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {'LOCALAPPDATA': temporary}):
            source = Path(temporary) / 'repo' / 'static'
            source.mkdir(parents=True)
            for name in ('mail_worker.ps1', 'mail_cdp_worker.cs'):
                (source / name).write_text('fixture')
            runner = dev.LocalDevRecoveryRunner(verify_token=lambda *a: (True, 'OK'))
            snap = {
                'current_folder': 'Default',
                'settings': {'threads': 1, 'timeout': 240, 'show_browser': True},
                'rows': [{
                    'row_id': 'r1',
                    'email': 'garrettjaden8702@hotmail.com',
                    'password': 'pw1',
                    'recovery_email': 'garrettjaden8702lpm@fviainboxes.com',
                    'oauth2_token': 'old-token',
                    'client_id': dev.CLIENT_ID,
                    'status': 'OK',
                    'checked': True,
                }],
                'logs': [],
            }
            fake_proc = SimpleNamespace(pid=99999, poll=lambda: None)
            with patch.object(dev.subprocess, 'run', return_value=SimpleNamespace(returncode=0)), \
                 patch.object(dev.subprocess, 'Popen', return_value=fake_proc):
                merged = runner.start(
                    snap,
                    {
                        'mode': 'change_both',
                        'row_ids': ['r1'],
                        'recovery_suffix': 'tuandzvcc',
                        'new_password': 'NewPass!2026',
                    },
                    'http://127.0.0.1:8000',
                    'Bearer jwt1',
                    'https://render.invalid',
                    source.parent,
                )
            self.assertTrue(merged['job']['running'])
            jid = next(iter(runner._jobs))
            lease = runner._jobs[jid]['lease']
            with patch.object(dev.requests, 'post') as post_render:
                runner.handle_event(
                    runner._wid,
                    runner._token,
                    {
                        'job_id': jid,
                        'lease': lease,
                        'kind': 'result',
                        'ok': True,
                        'recovery_email': 'garrettjaden8702tuandzvcc@fviainboxes.com',
                        'recovery_changed': True,
                        'password_changed': True,
                        'refresh_token': 'M.C500_NEW_TOKEN_VALID_12345',
                    },
                )
            self.assertEqual(
                post_render.call_args.kwargs['json']['raw_text'],
                f'garrettjaden8702@hotmail.com|NewPass!2026|garrettjaden8702tuandzvcc@fviainboxes.com|M.C500_NEW_TOKEN_VALID_12345|{dev.CLIENT_ID}',
            )
            after = runner.merge_snapshot(snap)
            self.assertEqual(after['rows'][0]['password'], 'NewPass!2026')
            self.assertEqual(after['rows'][0]['recovery_email'], 'garrettjaden8702tuandzvcc@fviainboxes.com')
            self.assertEqual(after['rows'][0]['oauth2_token'], 'M.C500_NEW_TOKEN_VALID_12345')
            self.assertFalse(after['rows'][0]['checked'])


if __name__ == '__main__':
    unittest.main()
