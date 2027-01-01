"""Bound client workers; only explicitly selected mail rows are sent to a worker.

Render is the single queue/state owner. Worker keys are stored as hashes and can
be revoked; account passwords and OAuth tokens never appear in worker logs.
"""
import base64
import copy
from mail_worker_messages import localize_mail_message
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from pathlib import Path

_RECOVERY_SUFFIX_RE = re.compile(r'^[a-z0-9._-]{1,40}$')
_RECOVERY_DOMAIN = 'fviainboxes.com'
_SECURITY_MODES = ('change_recovery', 'change_password', 'change_both')


def _build_recovery_address(email: str, suffix: str) -> str:
    clean_suffix = str(suffix or '').strip().lower()
    if not _RECOVERY_SUFFIX_RE.fullmatch(clean_suffix):
        return ''
    match = re.match(r'^([a-z0-9._-]+)@[^@\s]+$', str(email or '').strip(), re.I)
    if not match:
        return ''
    local = (match.group(1) + clean_suffix).lower()
    if len(local) > 64 or local.startswith('.') or local.endswith('.') or '..' in local:
        return ''
    return f'{local}@{_RECOVERY_DOMAIN}'


def _validate_new_password(raw_pwd: str) -> str:
    pwd = str(raw_pwd or '').strip()
    if not pwd:
        return ''
    if len(pwd) < 8 or len(pwd) > 128 or any(ord(c) < 32 for c in pwd):
        raise ValueError('Mật khẩu mới cần dài 8-128 ký tự và không chứa ký tự xuống dòng.')
    return pwd


def _prepare_security_targets(mode: str, payload: dict, targets: list[dict]) -> tuple[list[dict], dict[str, dict[str, str]]]:
    want_recovery = mode in ('change_recovery', 'change_both')
    want_password = mode in ('change_password', 'change_both')
    suffix = str(payload.get('recovery_suffix') or '').strip().lower() if want_recovery else ''
    if want_recovery and not _RECOVERY_SUFFIX_RE.fullmatch(suffix):
        raise ValueError('Điền hậu tố hợp lệ trong Cài đặt trước khi chạy Đổi mail khôi phục.')
    new_pwd = _validate_new_password(payload.get('new_password') or '') if want_password else ''
    if want_password and not new_pwd:
        raise ValueError('Điền mật khẩu mới trong Cài đặt trước khi chạy Đổi mật khẩu.')
    filtered = []
    plan: dict[str, dict[str, str]] = {}
    for row in targets:
        new_rec = _build_recovery_address(row.get('email', ''), suffix) if want_recovery else ''
        if want_recovery and not new_rec:
            raise ValueError(f"Email {row.get('email', '')} kết hợp hậu tố tạo thành địa chỉ không hợp lệ.")
        cur_rec = str(row.get('recovery_email') or '').strip().lower()
        cur_pwd = str(row.get('password') or '')
        need_rec = want_recovery and (new_rec != cur_rec)
        need_pwd = want_password and (new_pwd != cur_pwd)
        if not need_rec and not need_pwd:
            continue
        plan[str(row['row_id'])] = {
            'new_recovery_email': new_rec if need_rec else '',
            'new_password': new_pwd if need_pwd else '',
        }
        filtered.append(row)
    if not filtered:
        raise ValueError('Các tài khoản đã chọn đều đã dùng sẵn thông tin mới này rồi.')
    return filtered, plan

from youtube_monitor import CloudStore, MonitorError
from outlook_web_engine import CLIENT_ID, FP_BROWSER_URL, FP_BROWSER_SHA256, FP_BROWSER_VERSION, verify_saved_refresh_token


class MailCloudStore(CloudStore):
    def __init__(self, cfg, bucket, vault_id=None):
        super().__init__(cfg, bucket)
        filename = f'outlook_client_worker_{vault_id}_v1.json' if vault_id else 'outlook_client_worker_v1.json'
        self.url = self.url.rsplit('/', 1)[0] + '/' + filename

    def load(self):
        import requests
        try:
            response = requests.get(self.url, params={'t':time.time_ns()}, headers={**self.headers,'Cache-Control':'no-cache'}, timeout=20)
            if response.status_code in (400,404) and str(response.json().get('statusCode')) == '404':
                return None
            response.raise_for_status()
            data = response.json()
            if not isinstance(data.get('folders'),dict):
                raise ValueError()
            return data
        except (requests.RequestException, ValueError):
            raise MonitorError('Không đọc được kho Mail trên cloud; chưa cho ghi đè dữ liệu.') from None


_MAIL_VAULT_FILE_RE = re.compile(r'^outlook_client_worker_(?:([a-f0-9]{32})_)?v1\.json$')


def mail_vault_filename(vault_id=None) -> str:
    if vault_id in (None, '', 'owner'):
        return 'outlook_client_worker_v1.json'
    return f'outlook_client_worker_{vault_id}_v1.json'


def mail_vault_has_content(state) -> bool:
    if not isinstance(state, dict):
        return False
    folders = state.get('folders')
    if isinstance(folders, dict):
        if len(folders) > 1:
            return True
        for name, rows in folders.items():
            if name != 'Default':
                return True
            if isinstance(rows, list) and len(rows) > 0:
                return True
    if state.get('client_workers'):
        return True
    settings = state.get('settings')
    if isinstance(settings, dict) and str(settings.get('proxies_text') or '').strip():
        return True
    return False


def mail_vault_updated_at(state, fallback_mtime: float = 0.0) -> float:
    if isinstance(state, dict):
        try:
            explicit = float(state.get('_vault_updated_at') or 0)
        except (TypeError, ValueError):
            explicit = 0.0
        if explicit > 0:
            return explicit
    if mail_vault_has_content(state) and fallback_mtime > 0:
        return float(fallback_mtime)
    return 0.0


def _write_json_atomic(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
    os.replace(tmp, path)


class MailLocalVaultStore:
    """Self-hosted per-vault JSON store backed by optional Cloudflare R2 encrypted cloud + peer sync."""

    def __init__(self, vault_dir: Path, vault_id=None, on_saved=None, cloud_client=None):
        self.vault_dir = Path(vault_dir)
        self.vault_id = None if vault_id in (None, '', 'owner') else str(vault_id)
        self.filename = mail_vault_filename(self.vault_id)
        self.r2_object_name = f"mail_vault_{self.vault_id or 'owner'}.bin"
        self.path = self.vault_dir / self.filename
        self.on_saved = on_saved
        self.cloud_client = cloud_client

    def load(self):
        local_data = None
        local_ts = 0.0
        if self.path.is_file():
            try:
                data = json.loads(self.path.read_text(encoding='utf-8'))
                if not isinstance(data, dict) or not isinstance(data.get('folders'), dict):
                    raise ValueError('invalid folders')
            except (OSError, ValueError):
                raise MonitorError('File kho Mail cục bộ bị hỏng định dạng; chặn ghi đè để bảo toàn dữ liệu.') from None
            if not data.get('_vault_updated_at') and mail_vault_has_content(data):
                try:
                    data['_vault_updated_at'] = float(self.path.stat().st_mtime)
                except OSError:
                    pass
            local_data = data
            local_ts = mail_vault_updated_at(data, self.path.stat().st_mtime if self.path.is_file() else 0.0)

        if self.cloud_client is not None and getattr(self.cloud_client, 'configured', False):
            try:
                remote = self.cloud_client.get_json(self.r2_object_name)
            except Exception:
                remote = None
            if isinstance(remote, dict) and isinstance(remote.get('folders'), dict):
                remote_ts = mail_vault_updated_at(remote, 0.0)
                block_empty_wipe = (
                    local_data is not None
                    and mail_vault_has_content(local_data)
                    and not mail_vault_has_content(remote)
                    and not (remote.get('_vault_explicit_empty') is True and remote_ts > local_ts)
                )
                if not block_empty_wipe and (local_data is None or remote_ts > local_ts):
                    merged = {**remote, '_vault_updated_at': remote_ts if remote_ts > 0 else time.time()}
                    try:
                        _write_json_atomic(self.path, merged)
                    except OSError:
                        pass
                    return merged

        return local_data

    def save(self, data):
        payload = dict(data or {})
        had_content = False
        if self.path.is_file():
            try:
                existing = json.loads(self.path.read_text(encoding='utf-8'))
                had_content = mail_vault_has_content(existing)
            except (OSError, ValueError):
                had_content = False
        if mail_vault_has_content(payload):
            payload.pop('_vault_explicit_empty', None)
        elif had_content:
            payload['_vault_explicit_empty'] = True
        else:
            payload.pop('_vault_explicit_empty', None)
        payload['_vault_updated_at'] = time.time()
        try:
            _write_json_atomic(self.path, payload)
        except OSError:
            raise MonitorError('Chưa lưu được kho Mail cục bộ; hệ thống sẽ thử lại.') from None
        if self.cloud_client is not None and getattr(self.cloud_client, 'configured', False):
            try:
                self.cloud_client.put_json(self.r2_object_name, payload)
            except Exception:
                # Local disk write succeeded; periodic/debounced sync will retry R2.
                pass
        if callable(self.on_saved):
            self.on_saved(self.vault_id or 'owner', payload)


def export_local_mail_vaults(vault_dir: Path) -> dict[str, dict]:
    root = Path(vault_dir)
    if not root.is_dir():
        return {}
    result: dict[str, dict] = {}
    for entry in sorted(root.iterdir()):
        if not entry.is_file():
            continue
        match = _MAIL_VAULT_FILE_RE.fullmatch(entry.name)
        if match is None:
            continue
        try:
            data = json.loads(entry.read_text(encoding='utf-8'))
            if not isinstance(data, dict) or not isinstance(data.get('folders'), dict):
                continue
            ts = mail_vault_updated_at(data, entry.stat().st_mtime)
        except (OSError, ValueError):
            continue
        if ts <= 0 and not mail_vault_has_content(data):
            continue
        vault_key = match.group(1) or 'owner'
        result[vault_key] = {**data, '_vault_updated_at': ts}
    return result


def merge_remote_mail_vaults(vault_dir: Path, remote_vaults: dict) -> list[tuple[str, dict]]:
    root = Path(vault_dir)
    updated: list[tuple[str, dict]] = []
    if not isinstance(remote_vaults, dict):
        return updated
    for raw_key, remote_state in remote_vaults.items():
        key = str(raw_key or '').strip()
        if key != 'owner' and not re.fullmatch(r'[a-f0-9]{32}', key):
            continue
        if not isinstance(remote_state, dict) or not isinstance(remote_state.get('folders'), dict):
            continue
        target = root / mail_vault_filename(None if key == 'owner' else key)
        local_data = None
        local_ts = 0.0
        if target.is_file():
            try:
                parsed = json.loads(target.read_text(encoding='utf-8'))
                if isinstance(parsed, dict) and isinstance(parsed.get('folders'), dict):
                    local_data = parsed
                    local_ts = mail_vault_updated_at(parsed, target.stat().st_mtime)
            except (OSError, ValueError):
                local_data = None
                local_ts = 0.0
        remote_ts = mail_vault_updated_at(remote_state, 0.0)
        if (
            local_data is not None
            and mail_vault_has_content(local_data)
            and not mail_vault_has_content(remote_state)
            and not (remote_state.get('_vault_explicit_empty') is True and remote_ts > local_ts)
        ):
            continue
        if local_data is None and not mail_vault_has_content(remote_state) and remote_ts <= 0:
            continue
        if local_data is None or remote_ts > local_ts:
            merged = {**remote_state, '_vault_updated_at': remote_ts if remote_ts > 0 else time.time()}
            _write_json_atomic(target, merged)
            updated.append((key, merged))
    return updated


class MailWorkerOffline(ValueError):
    pass


class ClientMailWorker:
    def __init__(self, service, clock=time.time, verify_token=verify_saved_refresh_token):
        self.service = service
        self.clock = clock
        self.verify_token = verify_token
        service._client_worker = self

    @property
    def state(self):
        return self.service._state

    def public_workers(self):
        busy = {job.get('worker_id') for job in self.state.get('client_jobs', {}).values()
                if job.get('status') in ('queued', 'running')}
        return [{'id':key,'name':row.get('name') or key[:8],
                 'online':not row.get('revoked') and self.clock()-row.get('last_seen',0)<30,
                 'busy':key in busy,
                 'tray':bool(row.get('tray_device')),
                 'revoked':bool(row.get('revoked')), 'last_seen':row.get('last_seen',0),
                 'manual_oauth': row.get('manual_oauth') is True,
                 'manual_recovery_code': row.get('manual_recovery_code') is True,
                 'progressive_oauth': row.get('progressive_oauth') is True,
                 'created_at':row.get('created_at',0)}
                for key,row in self.state.get('client_workers',{}).items()]

    def pair(self, vault_id=None):
        with self.service._lock:
            wid,token = secrets.token_hex(12),secrets.token_urlsafe(40)
            if vault_id:
                token = f'{vault_id}.{token}'
            self.state.setdefault('client_workers',{})[wid] = {'hash':hashlib.sha256(token.encode()).hexdigest(),
                'created_at':self.clock(),'last_seen':0,'name':'Máy khách '+wid[:6],'revoked':False}
            self.service._save_unlocked()
            return wid,token

    def authenticate(self, wid, token):
        row = self.state.get('client_workers',{}).get(wid)
        if not row or row.get('revoked') or not hmac.compare_digest(row.get('hash',''),hashlib.sha256(token.encode()).hexdigest()):
            raise PermissionError('Worker không hợp lệ hoặc đã thu hồi.')
        return row

    def _cancel_job_row_unlocked(self, job, status_text='Đã dừng'):
        row=self.service._find_row_unlocked(job.get('folder',''),job.get('row_id',''))
        if row is not None:
            row['active_running']=False
            if status_text == 'Đã dừng' and str(row.get('oauth2_token') or '').strip():
                prev = str(job.get('prev_status') or '').strip()
                row['status'] = prev if prev in ('OK', 'Đã đổi KP', 'Đã đổi Pass', 'Đã đổi KP+Pass') else 'OK'
            else:
                row['status'] = status_text

    def revoke(self, wid):
        with self.service._lock:
            row=self.state.get('client_workers',{}).get(wid)
            if not row:raise ValueError('Không tìm thấy worker.')
            self._revoke_workers_unlocked({wid})
        return self.service.get_snapshot()

    def revoke_offline(self):
        with self.service._lock:
            offline = {worker['id'] for worker in self.public_workers()
                       if not worker['online'] and not worker['revoked']}
            if offline:
                self._revoke_workers_unlocked(offline)
        return {**self.service.get_snapshot(), 'revoked_count': len(offline)}

    def _revoke_workers_unlocked(self, worker_ids):
        for worker_id in worker_ids:
            self.state['client_workers'][worker_id]['revoked'] = True
        for job in self.state.get('client_jobs', {}).values():
            if job['worker_id'] in worker_ids and job['status'] in ('queued', 'running'):
                job['status'] = 'cancelled'
                self._cancel_job_row_unlocked(job)
        self.refresh_status()
        self.service._save_unlocked()

    def refresh_status(self):
        batch = self.state.get('client_batch') or {}
        jobs=[j for j in self.state.get('client_jobs',{}).values() if j.get('batch_id')==batch.get('id')]
        for job in jobs:
            if job['status']=='running' and self.clock()-job.get('last_seen',0)>90:
                job['status']='lost'
                self._cancel_job_row_unlocked(job,'Mất kết nối worker')
                continue
            row=self.service._find_row_unlocked(job['folder'],job['row_id'])
            if row is not None:
                row['active_running']=job['status']=='running'
        self.service._total_count=len(jobs)
        self.service._done_count=sum(j['status'] not in ('queued','running') for j in jobs)
        self.service._ok_count=sum(j['status']=='done' for j in jobs)
        self.service._err_count=sum(j['status'] in ('error','lost') for j in jobs)
        self.service._running=any(j['status'] in ('queued','running') for j in jobs)

    def start(self, payload):
        with self.service._lock:
            self.refresh_status()
            if self.service._running:raise ValueError('Đang có lượt chạy; dừng lượt hiện tại trước.')
            online=[w for w in self.public_workers() if w['online']]
            wid=str(payload.get('worker_id') or '')
            if not wid and len(online)==1:wid=online[0]['id']
            if not any(w['id']==wid for w in online):
                records = self.state.get('client_workers', {})
                requested_worker = records.get(wid) or {}
                device = requested_worker.get('tray_device')
                name = str(requested_worker.get('name') or '').casefold()
                replacements = [
                    w for w in online if w['created_at'] > requested_worker.get('created_at', 0)
                    and (records[w['id']].get('tray_device') == device if device else (
                        requested_worker.get('last_seen') and w['name'].casefold() == name
                    ))
                ]
                if not replacements:
                    raise MailWorkerOffline('Phiên máy đã chọn không còn Online. Đang cập nhật danh sách máy.')
                wid = max(replacements, key=lambda w: w['created_at'])['id']
            folder=self.state.get('current_folder','Default')
            rows=self.state['folders'].get(folder,[])
            requested=set(payload.get('row_ids') or [])
            targets=[r for r in rows if (r['row_id'] in requested if requested else r.get('checked'))]
            mode=str(payload.get('mode') or 'ids').strip()
            interactive = mode in ('manual_oauth', 'manual_recovery_code', 'progressive_oauth')
            if interactive:
                if len(requested) != 1 or len(targets) != 1:
                    raise ValueError('Chọn đúng một mail để đăng nhập tay.')
                if not any(w['id'] == wid and w[mode] for w in online):
                    raise ValueError('Worker chưa hỗ trợ chế độ này. Tải BAT mới hoặc mở lại worker PC dev.')
                if mode == 'manual_recovery_code' and not all(str(targets[0].get(field) or '').strip() for field in ('password', 'recovery_email')):
                    raise ValueError('Dòng mail cần đủ mật khẩu và mail khôi phục.')
            if mode=='retry_failed':
                targets=[r for r in rows if r.get('status') not in ('OK','Đã đổi KP','Chờ chạy')]
            if not targets:raise ValueError('Tích chọn ít nhất một mail để chạy.')
            security_plan={}
            if mode in _SECURITY_MODES:
                targets,security_plan=_prepare_security_targets(mode,payload,targets)

            before=copy.deepcopy(self.state)
            if isinstance(payload.get('settings'), dict):
                self.state['settings'] = self.service._updated_settings(payload['settings'])
            settings=self.state.get('settings') or {}
            proxies=self.service._parsed_proxies(settings.get('proxies_text',''))
            batch=secrets.token_hex(12)
            self.state['client_batch']={'id':batch,'created_at':self.clock()}
            jobs=self.state.setdefault('client_jobs',{})
            # Old job records carry no credentials, but bound retained history.
            jobs={k:v for k,v in jobs.items() if v.get('status') in ('queued','running') or self.clock()-v.get('created_at',0)<86400}
            self.state['client_jobs']=jobs
            status_labels={'change_recovery':'Chờ đổi KP','change_password':'Chờ đổi Pass','change_both':'Chờ đổi KP+Pass'}
            action_labels={'change_recovery':'đổi mail khôi phục','change_password':'đổi mật khẩu','change_both':'đổi mail KP & mật khẩu'}
            for index,row in enumerate(targets):
                for previous in jobs.values():
                    if previous.get('folder')==folder and previous.get('row_id')==row['row_id'] and previous['status']=='lost':
                        previous['status']='cancelled'
                if proxies and not row.get('proxy'):row['proxy']=proxies[index%len(proxies)]
                jid=secrets.token_hex(16)
                job_entry={'id':jid,'batch_id':batch,'worker_id':wid,'folder':folder,'row_id':row['row_id'],
                    'mode':mode if mode in _SECURITY_MODES or interactive else 'oauth',
                    'status':'queued','prev_status':str(row.get('status') or ''),'created_at':self.clock(),'last_seen':self.clock(),'lease':secrets.token_urlsafe(24),
                    'timeout':max(60,min(600,int(settings.get('timeout') or 240))),
                    'show_browser':interactive or bool(settings.get('show_browser',True))}
                if mode in _SECURITY_MODES:
                    plan=security_plan[str(row['row_id'])]
                    if plan['new_recovery_email']:job_entry['new_recovery_email']=plan['new_recovery_email']
                    if plan['new_password']:job_entry['new_password']=plan['new_password']
                else:
                    auto_suffix=str(payload.get('recovery_suffix') or settings.get('recovery_suffix') or '').strip().lower()
                    if auto_suffix and _RECOVERY_SUFFIX_RE.fullmatch(auto_suffix):
                        settings['recovery_suffix']=auto_suffix
                        auto_addr=_build_recovery_address(row.get('email') or '', auto_suffix)
                        if auto_addr:
                            job_entry['auto_add_recovery_email']=auto_addr
                jobs[jid]=job_entry
                row['status']=status_labels.get(mode,'Chờ worker')
                row['active_running']=False
            try:self.service._save_unlocked()
            except Exception:
                self.service._state=before
                raise
            action_label=action_labels.get(mode,'chạy')
            self.service._add_log('Đã gửi '+str(len(targets))+' mail ('+action_label+') đến worker máy khách. Server không mở trình duyệt.','summary')
        return self.service.get_snapshot()

    def stop(self):
        with self.service._lock:
            for job in self.state.get('client_jobs',{}).values():
                if job['status'] in ('queued','running'):
                    job['status']='cancelled'
                    self._cancel_job_row_unlocked(job)
            self.refresh_status();self.service._save_unlocked()
            self.service._add_log('Đã gửi lệnh dừng tới worker máy khách.','summary')
        return self.service.get_snapshot()

    def poll(self, wid, token, body):
        with self.service._lock:
            worker=self.authenticate(wid,token)
            worker['last_seen']=self.clock()
            worker['name']=str(body.get('name') or worker['name'])[:80]
            capabilities = {mode: body.get(mode) is True for mode in ('manual_oauth', 'manual_recovery_code', 'progressive_oauth')}
            capability_changed = any(worker.get(mode) is not enabled for mode, enabled in capabilities.items())
            worker.update(capabilities)
            jobs=self.state.get('client_jobs',{})
            active=set(body.get('active') or [])
            for jid in active:
                job=jobs.get(jid)
                if job and job['worker_id']==wid and job['status']=='running':job['last_seen']=self.clock()
            device = str(body.get('tray_device') or '')
            if re.fullmatch(r'[0-9a-f]{64}', device):
                if worker.get('tray_device') != device:
                    worker['tray_device'] = device
                    capability_changed = True
                pending = {job.get('worker_id') for job in jobs.values()
                           if job.get('status') in ('queued', 'running')}
                older = {
                    key for key, other in self.state.get('client_workers', {}).items()
                    if key != wid and not other.get('revoked') and key not in pending
                    and other.get('created_at', 0) < worker.get('created_at', 0)
                    and (other.get('tray_device') == device or (
                        not other.get('tray_device') and other.get('last_seen')
                        and str(other.get('name') or '').casefold() == worker['name'].casefold()
                    ) or (not other.get('last_seen') and self.clock() - other.get('created_at', 0) >= 300))
                }
                if older:
                    self._revoke_workers_unlocked(older)
            limit=max(1,min(12,int((self.state.get('settings') or {}).get('threads') or 3)))
            claimed=[]
            running=sum(j['status']=='running' and j['worker_id']==wid for j in jobs.values())
            for job in jobs.values():
                if len(claimed)+running>=limit:break
                if job['worker_id']!=wid or job['status']!='queued':continue
                if job.get('mode') in capabilities and not capabilities[job['mode']]:
                    continue
                row=self.service._find_row_unlocked(job['folder'],job['row_id'])
                if row is None:job['status']='cancelled';continue
                job['status']='running';job['last_seen']=self.clock()
                job['account_fingerprint']=hashlib.sha256((str(row.get('email'))+'\0'+str(row.get('password'))).encode()).hexdigest()
                row['status']='Đang chạy trên máy khách';row['active_running']=True
                fields = ('email', 'proxy') if job.get('mode') == 'manual_oauth' else ('email','password','recovery_email','proxy')
                claimed.append({**job,'account':{k:row.get(k,'') for k in fields},'client_id':CLIENT_ID})
            if claimed or capability_changed or self.clock()-worker.get('persisted_at',0)>15:
                worker['persisted_at']=self.clock();self.service._save_unlocked()
            cancelled=[jid for jid in active if jid not in jobs or jobs[jid]['status']=='cancelled']
            return {'success':True,'jobs':claimed,'cancel':cancelled,'runtime':{
                'url':FP_BROWSER_URL,'sha256':FP_BROWSER_SHA256,'version':FP_BROWSER_VERSION}}

    def event(self, wid, token, body):
        with self.service._lock:
            self.authenticate(wid,token)
            job=self.state.get('client_jobs',{}).get(str(body.get('job_id') or ''))
            if not job or job['worker_id']!=wid or not hmac.compare_digest(job['lease'],str(body.get('lease') or '')):
                raise PermissionError('Lượt chạy không thuộc worker này.')
            if job['status']=='done':return {'success':True,'cancel':False,'already_done':True}
            if job['status'] not in ('running','lost'):return {'success':True,'cancel':True}
            job['last_seen']=self.clock()
            row=self.service._find_row_unlocked(job['folder'],job['row_id'])
            if row is None:return {'success':True,'cancel':True}
            kind=body.get('kind')
            if kind=='log':
                text=localize_mail_message(str(body.get('text') or ''))[:500]
                for secret in (row.get('password'),row.get('oauth2_token'),job.get('new_password')):
                    if secret:text=text.replace(str(secret),'[ẩn]')
                self.service._add_log(text,'info')
                row['status']=text[:100]
            elif kind=='result':
                fingerprint=hashlib.sha256((str(row.get('email'))+'\0'+str(row.get('password'))).encode()).hexdigest()
                if job.get('account_fingerprint')!=fingerprint:raise ValueError('Mail đã bị sửa trong lúc chạy; không lưu token nhầm tài khoản.')
                before=copy.deepcopy(self.state)
                token_value=str(body.get('refresh_token') or '')
                job_mode=str(job.get('mode') or 'oauth')
                reasons={
                    'runtime':'Không chuẩn bị được Chromium trên máy khách',
                    'browser_start':'Windows không khởi động được Chromium',
                    'browser_policy_blocked':'Windows chặn Chromium; không có Microsoft Edge đã xác thực để dự phòng',
                    'browser_exited':'Chromium tự thoát trước khi mở cổng điều khiển',
                    'browser_start_timeout':'Chromium chưa mở cổng điều khiển sau 20 giây',
                    'cdp_connect':'Không kết nối được cổng điều khiển Chromium',
                    'oauth_setup':'Lỗi khởi tạo OAuth trước khi đăng nhập',
                    'microsoft_login':'Lỗi trong luồng đăng nhập Microsoft',
                    'oauth_account_mismatch':'Microsoft trả về tài khoản khác hoặc không xác nhận được email đã chọn',
                    'browser_closed':'Đã đóng cửa sổ đăng nhập Microsoft trước khi cấp quyền',
                    'recovery_change_failed':'Chưa hoàn tất đổi mail khôi phục trên Microsoft',
                    'password_change_failed':'Chưa hoàn tất đổi mật khẩu trên Microsoft',
                    'verification_timeout':'Hết thời gian chờ đăng nhập/xác minh',
                    'recovery_code_rejected':'Microsoft từ chối mã xác minh; cần yêu cầu mã mới đúng phiên đăng nhập',
                }
                def format_failure(default_msg):
                    msg=reasons.get(body.get('failure_code'),default_msg)
                    details=[]
                    if str(body.get('failure_line') or '').isdigit():details.append('dòng '+str(body['failure_line']))
                    if isinstance(body.get('browser_exit'),int):details.append('exit '+str(body['browser_exit']))
                    if isinstance(body.get('native_error'),int):details.append('Windows '+str(body['native_error']))
                    return msg+(' ('+', '.join(details)+')' if details else '')
                if job_mode in _SECURITY_MODES:
                    expected_rec=str(job.get('new_recovery_email') or '').strip().lower()
                    expected_pwd=str(job.get('new_password') or '')
                    actual_rec=str(body.get('recovery_email') or '').strip().lower()
                    rec_changed=(not expected_rec) or (actual_rec==expected_rec and expected_rec.endswith('@'+_RECOVERY_DOMAIN) and (body.get('recovery_changed', True)))
                    pw_changed=bool(body.get('password_changed')) if expected_pwd else False
                    if expected_rec and rec_changed and (body.get('ok') or body.get('recovery_changed')):
                        row['recovery_email']=expected_rec
                    if expected_pwd and pw_changed:
                        row['password']=expected_pwd
                    oauth_ok=True
                    if expected_pwd:
                        oauth_ok=bool(20<=len(token_value)<=16000 and self.verify_token(token_value,CLIENT_ID,row.get('proxy') or '')[0])
                        if oauth_ok:
                            row.update(oauth2_token=token_value,client_id=CLIENT_ID)
                    elif 20<=len(token_value)<=16000:
                        verified,_=self.verify_token(token_value,CLIENT_ID,row.get('proxy') or '')
                        if verified:row.update(oauth2_token=token_value,client_id=CLIENT_ID)
                    all_done=bool(body.get('ok')) and rec_changed and (not expected_pwd or (pw_changed and oauth_ok))
                    if all_done:
                        row.update(status='OK' if row.get('oauth2_token') else 'Đã đổi KP',checked=False,active_running=False)
                        job['status']='done'
                    else:
                        if expected_pwd and pw_changed and not oauth_ok:
                            reason='Đã đổi pass; chưa lấy lại được OAuth2 mới'
                        else:
                            default_err='Đổi mật khẩu thất bại' if (expected_pwd and not expected_rec) else 'Đổi bảo mật thất bại'
                            reason=format_failure(default_err)
                        row.update(status=reason,active_running=False)
                        job['status']='error'
                elif body.get('ok') and 20<=len(token_value)<=16000:
                    interactive = job_mode in ('manual_oauth', 'manual_recovery_code', 'progressive_oauth')
                    if interactive and str(body.get('authorized_email') or '').strip().casefold() != str(row.get('email') or '').strip().casefold():
                        raise ValueError('Tài khoản Microsoft không khớp với mail đã chọn.')
                    verified,_ = self.verify_token(token_value,CLIENT_ID,row.get('proxy') or '')
                    if not verified:raise ValueError('Token chưa vượt qua kiểm tra đọc Mail.Read trên web.')
                    row.update(oauth2_token=token_value,client_id=CLIENT_ID,status='OK',checked=False,active_running=False)
                    if not interactive and body.get('recovery_email'):
                        row['recovery_email'] = str(body['recovery_email'])[:254]
                    if interactive and not row.get('recovery_email'):
                        discovered = str(body.get('discovered_recovery_email') or '').strip()
                        if (len(discovered) <= 254 and discovered.casefold() != str(row.get('email') or '').casefold()
                                and re.fullmatch(r"[A-Za-z0-9.!#$%&'+=?^{}|~_-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", discovered)):
                            row['recovery_email'] = discovered
                    job['status']='done'
                else:
                    reason=format_failure('Worker lỗi; chưa nhận được chi tiết từ bản cũ')
                    row.update(status=reason,active_running=False)
                    job['status']='error'
                try:self.service._save_unlocked()
                except Exception:
                    self.service._state=before
                    raise
                if job_mode in _SECURITY_MODES:
                    summary_parts=[]
                    if job.get('new_recovery_email'):summary_parts.append('KP → '+str(row.get('recovery_email') or ''))
                    if job.get('new_password'):summary_parts.append('Pass + OAuth2')
                    label='Đổi '+(' & '.join(summary_parts) or 'bảo mật')+' '+str(row.get('email') or '')
                    self.service._add_log(label+(': OK' if job['status']=='done' else ': '+reason),'ok' if job['status']=='done' else 'err')
                else:
                    self.service._add_log('Worker hoàn tất một mail: '+('OK' if job['status']=='done' else reason),'summary')
                self.refresh_status()
            return {'success':True,'cancel':False}


def launcher(origin, wid, token, root):
    """A scoped pairing key, never a web JWT or mailbox password, goes in the BAT."""
    assets = {name: (root/'static'/name).read_bytes() for name in ('mail_worker.ps1', 'mail_cdp_worker.cs', 'mail_worker_tray.ps1')}
    hashes = {name: hashlib.sha256(data).hexdigest() for name, data in assets.items()}
    script = r'''$ErrorActionPreference='Stop';[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;Add-Type -AssemblyName System.Security;$r=Join-Path $env:LOCALAPPDATA ('TikFlow\MailWorker\'+$env:TF_MAIL_ID);New-Item -ItemType Directory -Force -Path $r|Out-Null;$j=@{origin=$env:TF_MAIL_ORIGIN;id=$env:TF_MAIL_ID;token=$env:TF_MAIL_TOKEN}|ConvertTo-Json -Compress;$b=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($j),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[IO.File]::WriteAllBytes((Join-Path $r 'config.bin'),$b);$files=@{'mail_worker.ps1'='PSHASH';'mail_cdp_worker.cs'='CSHASH';'mail_worker_tray.ps1'='TRAYHASH'};foreach($n in $files.Keys){$p=Join-Path $r $n;$prefix='REM TF_ASSET '+$n+' ';$parts=foreach($line in [IO.File]::ReadLines($env:TF_MAIL_BAT)){if($line.StartsWith($prefix,[StringComparison]::Ordinal)){$line.Substring($prefix.Length)}};[IO.File]::WriteAllBytes(($p+'.tmp'),[Convert]::FromBase64String(($parts -join '')));if((Get-FileHash -LiteralPath ($p+'.tmp') -Algorithm SHA256).Hash.ToLower() -ne $files[$n]){throw 'Worker hash mismatch'};Move-Item -LiteralPath ($p+'.tmp') -Destination $p -Force};$tray=Start-Process powershell.exe -PassThru -RedirectStandardError (Join-Path $r 'tray-error.log') -WindowStyle Hidden -ArgumentList @('-NoLogo','-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',('"'+(Join-Path $r 'mail_worker_tray.ps1')+'"'),'-ConfigPath',('"'+(Join-Path $r 'config.bin')+'"'),'-Install');$end=(Get-Date).AddSeconds(12);$ready=Join-Path $r 'tray-ready.txt';while(!(Test-Path $ready) -and !$tray.HasExited -and (Get-Date) -lt $end){Start-Sleep -Milliseconds 200};if(!(Test-Path $ready)){Add-Type -AssemblyName System.Windows.Forms;$null=[Windows.Forms.MessageBox]::Show(('Mail Worker tray did not start. Check tray-error.log in '+$r),'TikFlow Mail Worker')}'''
    script=script.replace('PSHASH',hashes['mail_worker.ps1']).replace('CSHASH',hashes['mail_cdp_worker.cs']).replace('TRAYHASH',hashes['mail_worker_tray.ps1'])
    script=script.replace("$env:TF_MAIL_ORIGIN+'/static/'", "$env:TF_MAIL_ASSETS+'/static/'")
    script=script.replace("+'/static/'+$n)", "+'/static/'+$n+'?v='+$files[$n])")
    # Detach setup as well as the long-running worker. A BAT can briefly flash
    # when Explorer opens cmd.exe, but it must not hold that window open.
    script = script.replace('Add-Type -AssemblyName System.Security', "$stage='protect config';Add-Type -AssemblyName System.Security")
    script = script.replace('foreach($n in $files.Keys){', 'foreach($n in $files.Keys){$stage="extract $n";')
    script = script.replace('if((Get-FileHash', '$stage="verify $n";if((Get-FileHash')
    script = script.replace('$tray=Start-Process powershell.exe', "$stage='start worker';$tray=Start-Process powershell.exe")
    script = "$stage='initialize';try{" + script + "}catch{$r=Join-Path $env:LOCALAPPDATA ('TikFlow\\MailWorker\\'+$env:TF_MAIL_ID);New-Item -ItemType Directory -Force -Path $r|Out-Null;$detail=$_.Exception.GetType().Name;if($_.Exception.Response){$detail+=' HTTP '+[int]$_.Exception.Response.StatusCode};[IO.File]::WriteAllText((Join-Path $r 'setup-error.log'),('Worker setup failed at '+$stage+' ('+$detail+').'));exit 1}"
    encoded = base64.b64encode(script.encode('utf-16le')).decode('ascii')
    payload = []
    for name, data in assets.items():
        encoded_asset = base64.b64encode(data).decode('ascii')
        payload.extend(f'REM TF_ASSET {name} {encoded_asset[i:i+120]}\r\n'
                       for i in range(0, len(encoded_asset), 120))
    return ('@echo off\r\nsetlocal\r\nset "TF_MAIL_ORIGIN='+origin+'"\r\nset "TF_MAIL_BAT=%~f0"\r\nset "TF_MAIL_ID='+wid+'"\r\nset "TF_MAIL_TOKEN='+token+'"\r\n'
            'set "TF_MAIL_ROOT=%LOCALAPPDATA%\\TikFlow\\MailWorker\\%TF_MAIL_ID%"\r\n'
            'if not exist "%TF_MAIL_ROOT%" mkdir "%TF_MAIL_ROOT%"\r\n'
            '> "%TF_MAIL_ROOT%\\setup-started.log" echo BAT launched\r\n'
            'start "" powershell.exe -WindowStyle Hidden -NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand '+encoded+'\r\n'
            'exit /b 0\r\n' + ''.join(payload))
