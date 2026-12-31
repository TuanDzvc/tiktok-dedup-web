"""Start a managed Windows Mail worker on the development PC without a BAT.

Render remains the queue owner. Credentials live only in the worker's DPAPI
config; metadata contains the worker id and server URL. Never execute downloaded scripts.
"""
import hmac
import json
import os
import re
import secrets
import subprocess
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path

import psutil
import requests

from mail_worker_messages import localize_mail_message
from outlook_client_worker import _RECOVERY_DOMAIN, _SECURITY_MODES, _prepare_security_targets
from outlook_web_engine import CLIENT_ID, FP_BROWSER_SHA256, FP_BROWSER_URL, FP_BROWSER_VERSION, verify_saved_refresh_token

_LOCK = threading.Lock()
_DPAPI_PROTECT_SCRIPT = """$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;
$data=[Console]::In.ReadToEnd()|ConvertFrom-Json;
$bytes=[Text.Encoding]::UTF8.GetBytes(($data.config|ConvertTo-Json -Depth 30 -Compress));
$sealed=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);
[IO.File]::WriteAllBytes($data.path,$sealed)"""


def _protect_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        ['powershell.exe', '-NoLogo', '-NoProfile', '-Command', _DPAPI_PROTECT_SCRIPT],
        input=json.dumps({'path': str(path), 'config': payload}),
        text=True,
        capture_output=True,
        timeout=15,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise ValueError('Không lưu được cấu hình mã hóa của PC dev.')


def _sync_worker_assets(repo: Path, root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    for name in ('mail_worker.ps1', 'mail_cdp_worker.cs'):
        target = root / name
        temporary = target.with_suffix(target.suffix + '.tmp')
        temporary.write_bytes((Path(repo) / 'static' / name).read_bytes())
        temporary.replace(target)


def _metadata_path():
    return Path(os.environ['LOCALAPPDATA']) / 'TikFlow' / 'MailDevWorker' / 'state.json'


def current_dev_id():
    try:
        value = json.loads(_metadata_path().read_text(encoding='utf-8'))['id']
        return value if re.fullmatch(r'[a-f0-9]{24}', str(value)) else ''
    except (OSError, ValueError, KeyError):
        return ''


def _running(root):
    try:
        pid = int((root / 'worker.pid').read_text())
        proc = psutil.Process(pid)
        args = proc.cmdline()
        return proc.is_running() and any(str(root / 'mail_worker.ps1').lower() == a.lower() for a in args) and '-JobPath' not in args
    except (OSError, ValueError, psutil.Error):
        return False


def _cloud_headers(origin: str, authorization: str, extra: dict | None = None) -> dict:
    hdrs = dict(extra or {})
    hf_tok = (os.environ.get('HF_SPACE_TOKEN') or '').strip()
    if not hf_tok:
        try:
            env_p = Path(__file__).resolve().parent / '.env'
            if env_p.is_file():
                for raw_l in env_p.read_text(encoding='utf-8', errors='ignore').splitlines():
                    line = raw_l.strip()
                    if line.startswith('HF_SPACE_TOKEN='):
                        hf_tok = line.split('=', 1)[1].strip().strip('"').strip("'")
                        break
        except Exception:
            pass
    if hf_tok and '.hf.space' in str(origin or '').lower():
        if authorization:
            hdrs['X-TikFlow-Auth'] = authorization
        hdrs['Authorization'] = f'Bearer {hf_tok}'
    elif authorization:
        hdrs['Authorization'] = authorization
    return hdrs


def _snapshot(origin, authorization):
    response = requests.get(origin + '/api/outlook-oauth/state', headers=_cloud_headers(origin, authorization), timeout=20)
    response.raise_for_status()
    return response.json()


def ensure_dev_worker(repo, origin, authorization):
    if os.name != 'nt':
        raise ValueError('PC dev cần chạy Windows để mở trình duyệt cục bộ.')
    with _LOCK:
        origin = origin.rstrip('/')
        metadata = _metadata_path()
        saved_origin = ''
        try:
            saved = json.loads(metadata.read_text(encoding='utf-8'))
            wid = saved['id']
            saved_origin = str(saved.get('origin') or '').rstrip('/')
        except (OSError, ValueError, KeyError):
            wid = ''
        if not re.fullmatch(r'[a-f0-9]{24}', str(wid)):
            wid = ''
        state = _snapshot(origin, authorization)
        existing = next((w for w in state.get('workers', []) if w['id'] == wid and not w.get('revoked')), None)
        root = Path(os.environ['LOCALAPPDATA']) / 'TikFlow' / 'MailWorker' / (wid or 'unpaired')
        config = root / 'config.bin'
        if not existing or not config.is_file() or saved_origin != origin:
            previous_root = root if wid else None
            response = requests.post(origin + '/api/outlook-oauth/worker/download', headers=_cloud_headers(origin, authorization), json={}, timeout=25)
            response.raise_for_status()
            # Read only the scoped pairing fields; never execute the BAT.
            wid_match = re.search(r'set "TF_MAIL_ID=([a-f0-9]{24})"', response.text)
            token_match = re.search(r'set "TF_MAIL_TOKEN=([A-Za-z0-9_-]{30,100})"', response.text)
            if not wid_match or not token_match:
                raise ValueError('Không tạo được phiên tự động cho PC dev.')
            wid = wid_match.group(1)
            root = Path(os.environ['LOCALAPPDATA']) / 'TikFlow' / 'MailWorker' / wid
            root.mkdir(parents=True, exist_ok=True)
            config = root / 'config.bin'
            _protect_json(config, {'origin': origin, 'id': wid, 'token': token_match.group(1)})
            metadata.parent.mkdir(parents=True, exist_ok=True)
            temporary = metadata.with_suffix('.tmp')
            temporary.write_text(json.dumps({'id': wid, 'origin': origin}), encoding='utf-8')
            temporary.replace(metadata)
            if previous_root and _running(previous_root) and not any(previous_root.glob('job-*.bin')):
                (previous_root / 'stop.flag').touch()
            existing = None
        # Each child loads the current source; leave any running job untouched.
        _sync_worker_assets(Path(repo), root)
        if existing and existing.get('online') and existing.get('progressive_oauth') and _running(root):
            return {'success': True, 'worker_id': wid, 'name': 'PC dev (máy chủ)', 'online': True,
                    'manual_oauth': existing.get('manual_oauth') is True,
                    'manual_recovery_code': existing.get('manual_recovery_code') is True,
                    'progressive_oauth': True}
        if existing and existing.get('progressive_oauth') is False and _running(root) and not (state.get('job') or {}).get('running'):
            (root / 'stop.flag').touch()
            stop_deadline = time.monotonic() + 10
            while _running(root) and time.monotonic() < stop_deadline:
                time.sleep(0.2)
            if _running(root):
                raise ValueError('Worker PC dev đang dừng. Hãy thử lại sau.')
        process = None
        if not _running(root):
            (root / 'stop.flag').unlink(missing_ok=True)
            process = subprocess.Popen(['powershell.exe', '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
                '-File', str(root / 'mail_worker.ps1'), '-ConfigPath', str(config)],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW)
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline:
            if process is not None and process.poll() is not None and not _running(root):
                raise ValueError('Worker PC dev đã thoát trước khi kết nối máy chủ.')
            state = _snapshot(origin, authorization)
            connected = next((w for w in state.get('workers', []) if w['id'] == wid and w.get('online') and not w.get('revoked')), None)
            fresh = process is None or existing is None or connected and connected.get('last_seen', 0) > existing.get('last_seen', 0)
            if connected and fresh and (connected.get('progressive_oauth') or 'progressive_oauth' not in connected):
                return {'success': True, 'worker_id': wid, 'name': 'PC dev (máy chủ)', 'online': True,
                        'manual_oauth': connected.get('manual_oauth') is True,
                        'manual_recovery_code': connected.get('manual_recovery_code') is True,
                        'progressive_oauth': connected.get('progressive_oauth') is True}
            time.sleep(1)
        raise ValueError('PC dev chưa kết nối được hàng đợi. Bấm Bắt Đầu để thử lại; không cần mở BAT.')


_FAILURE_REASONS = {
    'runtime': 'Không chuẩn bị được Chromium trên PC dev',
    'browser_start': 'Windows không khởi động được Chromium',
    'browser_policy_blocked': 'Windows chặn Chromium; không có Microsoft Edge đã xác thực để dự phòng',
    'browser_exited': 'Chromium tự thoát trước khi mở cổng điều khiển',
    'browser_start_timeout': 'Chromium chưa mở cổng điều khiển sau 20 giây',
    'cdp_connect': 'Không kết nối được cổng điều khiển Chromium',
    'oauth_setup': 'Lỗi khởi tạo trình duyệt trước khi đăng nhập',
    'microsoft_login': 'Lỗi trong luồng đăng nhập Microsoft',
    'recovery_change_failed': 'Chưa hoàn tất đổi mail khôi phục trên Microsoft',
    'password_change_failed': 'Chưa hoàn tất đổi mật khẩu trên Microsoft',
    'verification_timeout': 'Hết thời gian chờ đăng nhập/xác minh',
    'recovery_code_rejected': 'Microsoft từ chối mã xác minh; cần yêu cầu mã mới đúng phiên đăng nhập',
}


def _dev_log_text(text: str) -> str:
    clean = localize_mail_message(str(text or ''))[:500]
    return clean.replace('trên máy khách', 'trên PC dev').replace('máy khách', 'PC dev')


def _parse_proxy_list(raw_text: str) -> list[str]:
    out = []
    for line in str(raw_text or '').splitlines():
        val = line.strip()
        if val:
            out.append(val)
    return out


def _stopped_row_status(job: dict) -> str:
    if str(job.get('oauth2_token') or '').strip():
        prev = str(job.get('prev_status') or '').strip()
        return prev if prev in ('OK', 'Đã đổi KP', 'Đã đổi Pass', 'Đã đổi KP+Pass') else 'OK'
    return 'Đã dừng'


class LocalDevRecoveryRunner:
    """Runs Đổi mail khôi phục / Đổi mật khẩu locally on Windows PC dev using mail_worker.ps1 -JobPath."""

    def __init__(self, verify_token=verify_saved_refresh_token) -> None:
        self._lock = threading.RLock()
        self._verify_token = verify_token
        self._wid = ''
        self._token = ''
        self._folder = 'Default'
        self._running = False
        self._cancelled = False
        self._finished_at = 0.0
        self._total = 0
        self._done = 0
        self._ok = 0
        self._err = 0
        self._threads = 3
        self._render_base = ''
        self._auth_header = ''
        self._config_path: Path | None = None
        self._ps1_path: Path | None = None
        self._jobs: dict[str, dict] = {}
        self._logs: list[dict[str, str]] = []

    def _add_log_unlocked(self, text: str, kind: str = 'info') -> None:
        self._logs.append({'time': datetime.now().strftime('%H:%M:%S'), 'text': text[:500], 'kind': kind})
        if len(self._logs) > 150:
            self._logs = self._logs[-150:]

    def _reap_dead_unlocked(self) -> None:
        if not self._running:
            return
        dispatched = False
        for job in self._jobs.values():
            proc = job.get('proc')
            if proc is not None and proc.poll() is not None:
                job['proc'] = None
                job_path = job.get('job_path')
                if isinstance(job_path, Path):
                    job_path.unlink(missing_ok=True)
                if job['status'] == 'running':
                    job['status'] = 'cancelled' if self._cancelled else 'error'
                    job['row_status'] = _stopped_row_status(job) if self._cancelled else 'Worker PC dev đã đóng trước khi trả kết quả'
                    if not self._cancelled:
                        self._err += 1
                    self._done += 1
                    self._add_log_unlocked(f"[PC dev] {job['email']}: {job['row_status']}", 'err')
                    dispatched = True
        self._refresh_running_unlocked()
        if dispatched and self._running:
            self._dispatch_unlocked()

    def _refresh_running_unlocked(self) -> None:
        still_active = any(j['status'] in ('queued', 'running') for j in self._jobs.values())
        if self._running and not still_active:
            self._finished_at = time.monotonic()
        self._running = still_active

    def _dispatch_unlocked(self) -> None:
        if self._cancelled or not self._ps1_path or not self._config_path:
            return
        active = sum(1 for j in self._jobs.values() if j['status'] == 'running')
        for job in self._jobs.values():
            if active >= self._threads:
                break
            if job['status'] != 'queued':
                continue
            job_spec = {
                'id': job['id'],
                'lease': job['lease'],
                'mode': job['mode'],
                'client_id': job['client_id'],
                'timeout': job['timeout'],
                'show_browser': job['show_browser'],
                'account': {
                    'email': job['email'],
                    'password': job['password'],
                    'recovery_email': job['old_recovery_email'],
                    'proxy': job['proxy'],
                },
            }
            if job.get('new_recovery_email'):
                job_spec['new_recovery_email'] = job['new_recovery_email']
            if job.get('new_password'):
                job_spec['new_password'] = job['new_password']
            payload = {
                'job': job_spec,
                'runtime': {
                    'url': FP_BROWSER_URL,
                    'sha256': FP_BROWSER_SHA256,
                    'version': FP_BROWSER_VERSION,
                },
            }
            job_path = self._config_path.parent / f"job-{job['id']}.bin"
            _protect_json(job_path, payload)
            proc = subprocess.Popen(
                [
                    'powershell.exe', '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
                    '-File', str(self._ps1_path),
                    '-ConfigPath', str(self._config_path),
                    '-JobPath', str(job_path),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            job['status'] = 'running'
            job['proc'] = proc
            job['job_path'] = job_path
            job['row_status'] = 'Đang chạy trên PC dev'
            active += 1

    def matches_worker(self, wid: str) -> bool:
        with self._lock:
            return bool(wid and self._wid and wid == self._wid)

    def is_running(self) -> bool:
        with self._lock:
            self._reap_dead_unlocked()
            return self._running

    def clear_finished(self) -> None:
        with self._lock:
            self._reap_dead_unlocked()
            if not self._running:
                self._jobs = {}
                self._logs = []
                self._finished_at = 0.0

    def start(self, snapshot: dict, payload: dict, local_origin: str, authorization: str, render_base: str, repo: Path) -> dict:
        if os.name != 'nt':
            raise ValueError('PC dev cần chạy Windows để mở trình duyệt cục bộ.')
        with self._lock:
            self._reap_dead_unlocked()
            if self._running:
                raise ValueError('Đang có lượt đổi bảo mật trên PC dev; bấm Dừng Lại trước.')
            mode = str(payload.get('mode') or 'change_recovery').strip()
            if mode not in _SECURITY_MODES:
                raise ValueError('Chế độ đổi bảo mật không hợp lệ.')
            folder = str(snapshot.get('current_folder') or 'Default')
            rows = list(snapshot.get('rows') or [])
            requested = {str(x) for x in (payload.get('row_ids') or [])}
            targets = [r for r in rows if (str(r.get('row_id')) in requested if requested else r.get('checked'))]
            if not targets:
                raise ValueError('Tích chọn ít nhất một mail để chạy.')
            filtered, security_plan = _prepare_security_targets(mode, payload, targets)

            merged_settings = dict(snapshot.get('settings') or {})
            if isinstance(payload.get('settings'), dict):
                merged_settings.update(payload['settings'])
            proxies = _parse_proxy_list(merged_settings.get('proxies_text', ''))
            threads = max(1, min(12, int(merged_settings.get('threads') or 3)))
            timeout = max(60, min(600, int(merged_settings.get('timeout') or 240)))
            show_browser = bool(merged_settings.get('show_browser', True))

            root = Path(os.environ.get('LOCALAPPDATA') or tempfile.gettempdir()) / 'TikFlow' / 'MailWorker' / '_dev_recovery'
            _sync_worker_assets(Path(repo), root)
            wid = 'devlocal_' + secrets.token_hex(8)
            token = secrets.token_urlsafe(24)
            config_path = root / 'config.bin'
            _protect_json(config_path, {'origin': local_origin.rstrip('/'), 'id': wid, 'token': token})

            self._wid = wid
            self._token = token
            self._folder = folder
            self._threads = threads
            self._render_base = render_base.rstrip('/')
            self._auth_header = authorization
            self._config_path = config_path
            self._ps1_path = root / 'mail_worker.ps1'
            self._cancelled = False
            self._running = True
            self._finished_at = 0.0
            self._total = len(filtered)
            self._done = 0
            self._ok = 0
            self._err = 0
            self._jobs = {}
            self._logs = []

            for index, row in enumerate(filtered):
                jid = secrets.token_hex(16)
                proxy = str(row.get('proxy') or '').strip()
                if proxies and not proxy:
                    proxy = proxies[index % len(proxies)]
                rid = str(row['row_id'])
                plan = security_plan[rid]
                self._jobs[jid] = {
                    'id': jid,
                    'lease': secrets.token_urlsafe(24),
                    'mode': mode,
                    'folder': folder,
                    'row_id': rid,
                    'email': str(row.get('email') or ''),
                    'password': str(row.get('password') or ''),
                    'old_recovery_email': str(row.get('recovery_email') or ''),
                    'new_recovery_email': plan['new_recovery_email'],
                    'new_password': plan['new_password'],
                    'result_recovery_email': '',
                    'result_password': '',
                    'result_oauth2_token': '',
                    'oauth2_token': str(row.get('oauth2_token') or ''),
                    'prev_status': str(row.get('status') or ''),
                    'client_id': str(row.get('client_id') or CLIENT_ID),
                    'proxy': proxy,
                    'timeout': timeout,
                    'show_browser': show_browser,
                    'status': 'queued',
                    'row_status': 'Chờ mở trình duyệt PC dev',
                    'checked': True,
                    'proc': None,
                    'job_path': None,
                }
            mode_desc = {
                'change_recovery': 'đổi mail KP',
                'change_password': 'đổi mật khẩu + OAuth2',
                'change_both': 'đổi mail KP + đổi mật khẩu + OAuth2',
            }[mode]
            self._add_log_unlocked(
                f'[PC dev] Đang mở trình duyệt trực tiếp trên máy này để {mode_desc} ({len(filtered)} mail)...',
                'summary',
            )
            self._dispatch_unlocked()
            return self.merge_snapshot(snapshot)

    def _sync_success_to_render(self, job: dict, render_base: str, auth_header: str) -> None:
        if not render_base:
            return
        headers = _cloud_headers(render_base, auth_header, {'Content-Type': 'application/json'})
        email = job['email']
        password = job.get('result_password') or job['password']
        new_rec = job.get('result_recovery_email') or job.get('old_recovery_email') or ''
        token = job.get('result_oauth2_token') or job.get('oauth2_token') or ''
        client_id = job['client_id'] or CLIENT_ID
        try:
            if '|' not in password:
                parts = [email, password]
                if new_rec:
                    parts.append(new_rec)
                if token:
                    parts.extend([token, client_id])
                requests.post(
                    render_base + '/api/outlook-oauth/rows',
                    headers=headers,
                    json={'action': 'import', 'raw_text': '|'.join(parts)},
                    timeout=15,
                )
            if not token and not job.get('checked', True):
                requests.post(
                    render_base + '/api/outlook-oauth/rows',
                    headers=headers,
                    json={'action': 'set_checked', 'row_ids': [job['row_id']], 'checked': False},
                    timeout=15,
                )
        except Exception:
            pass

    def handle_event(self, wid: str, token: str, body: dict) -> dict:
        sync_job = None
        with self._lock:
            if not wid or wid != self._wid or not hmac.compare_digest(token or '', self._token):
                raise PermissionError('Local worker không hợp lệ.')
            job = self._jobs.get(str(body.get('job_id') or ''))
            if not job or not hmac.compare_digest(job['lease'], str(body.get('lease') or '')):
                raise PermissionError('Lượt chạy không hợp lệ.')
            if job['status'] == 'done':
                return {'success': True, 'cancel': False, 'already_done': True}
            if job['status'] != 'running':
                return {'success': True, 'cancel': True}
            kind = body.get('kind')
            if kind == 'log':
                text = _dev_log_text(body.get('text') or '')
                for secret in (job.get('password'), job.get('oauth2_token'), job.get('new_password')):
                    if secret:
                        text = text.replace(str(secret), '[ẩn]')
                job['row_status'] = text[:100]
                self._add_log_unlocked(f'[PC dev] {text}', 'info')
            elif kind == 'result':
                expected_rec = str(job.get('new_recovery_email') or '').strip().lower()
                expected_pwd = str(job.get('new_password') or '')
                actual_rec = str(body.get('recovery_email') or '').strip().lower()
                token_value = str(body.get('refresh_token') or '')
                rec_changed = (not expected_rec) or (
                    actual_rec == expected_rec
                    and expected_rec.endswith('@' + _RECOVERY_DOMAIN)
                    and bool(body.get('recovery_changed', True))
                )
                pw_changed = bool(body.get('password_changed')) if expected_pwd else False
                if expected_rec and rec_changed and (body.get('ok') or body.get('recovery_changed')):
                    job['result_recovery_email'] = expected_rec
                if expected_pwd and pw_changed:
                    job['result_password'] = expected_pwd
                    job['password'] = expected_pwd

                oauth_ok = True
                if expected_pwd:
                    oauth_ok = bool(20 <= len(token_value) <= 16000 and self._verify_token(token_value, CLIENT_ID, job.get('proxy') or '')[0])
                    if oauth_ok:
                        job['result_oauth2_token'] = token_value
                        job['oauth2_token'] = token_value
                elif 20 <= len(token_value) <= 16000:
                    verified, _ = self._verify_token(token_value, CLIENT_ID, job.get('proxy') or '')
                    if verified:
                        job['result_oauth2_token'] = token_value
                        job['oauth2_token'] = token_value

                ok = bool(body.get('ok')) and rec_changed and (not expected_pwd or (pw_changed and oauth_ok))
                job_path = job.get('job_path')
                if isinstance(job_path, Path):
                    job_path.unlink(missing_ok=True)
                job['proc'] = None
                if ok:
                    job['status'] = 'done'
                    job['row_status'] = 'OK' if (job.get('oauth2_token') or job.get('result_oauth2_token')) else 'Đã đổi KP'
                    job['checked'] = False
                    self._ok += 1
                    self._done += 1
                    done_parts = []
                    if expected_rec:
                        done_parts.append(f'KP → {expected_rec}')
                    if expected_pwd:
                        done_parts.append('Pass + OAuth2')
                    self._add_log_unlocked(f"[PC dev] Đổi {' & '.join(done_parts)} ({job['email']}): OK", 'ok')
                    sync_job = dict(job)
                else:
                    if expected_pwd and pw_changed and not oauth_ok:
                        reason = 'Đã đổi pass; chưa lấy lại được OAuth2 mới'
                    else:
                        msg = _FAILURE_REASONS.get(body.get('failure_code'), 'Đổi bảo mật thất bại')
                        details = []
                        if str(body.get('failure_line') or '').isdigit():
                            details.append('dòng ' + str(body['failure_line']))
                        if isinstance(body.get('browser_exit'), int):
                            details.append('exit ' + str(body['browser_exit']))
                        if isinstance(body.get('native_error'), int):
                            details.append('Windows ' + str(body['native_error']))
                        reason = msg + (' (' + ', '.join(details) + ')' if details else '')
                    job['status'] = 'cancelled' if self._cancelled else 'error'
                    job['row_status'] = _stopped_row_status(job) if self._cancelled else reason
                    if not self._cancelled:
                        self._err += 1
                    self._done += 1
                    self._add_log_unlocked(f"[PC dev] {job['email']}: {job['row_status']}", 'err')
                    if job.get('result_recovery_email') or job.get('result_password'):
                        sync_job = dict(job)
                self._refresh_running_unlocked()
                if self._running:
                    self._dispatch_unlocked()
                else:
                    self._add_log_unlocked(f'[PC dev] Hoàn tất: {self._ok}/{self._total} thành công.', 'summary')
                render_base = self._render_base
                auth_header = self._auth_header
            return_payload = {'success': True, 'cancel': self._cancelled}
        if sync_job is not None:
            self._sync_success_to_render(sync_job, render_base, auth_header)
        return return_payload

    def stop(self) -> None:
        procs = []
        with self._lock:
            self._cancelled = True
            for job in self._jobs.values():
                if job['status'] in ('queued', 'running'):
                    job['status'] = 'cancelled'
                    job['row_status'] = _stopped_row_status(job)
                    self._done += 1
                proc = job.get('proc')
                if proc is not None and proc.poll() is None:
                    procs.append(proc)
                job['proc'] = None
                job_path = job.get('job_path')
                if isinstance(job_path, Path):
                    job_path.unlink(missing_ok=True)
            self._refresh_running_unlocked()
            self._add_log_unlocked('[PC dev] Đã gửi lệnh dừng trình duyệt đổi mail khôi phục.', 'err')
        for proc in procs:
            try:
                subprocess.run(
                    ['taskkill.exe', '/PID', str(proc.pid), '/T', '/F'],
                    capture_output=True,
                    timeout=5,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
            except Exception:
                pass

    def merge_snapshot(self, snapshot: dict) -> dict:
        if not isinstance(snapshot, dict):
            return snapshot
        with self._lock:
            self._reap_dead_unlocked()
            if not self._jobs:
                return snapshot
            out = dict(snapshot)
            cur_folder = str(out.get('current_folder') or 'Default')
            by_row = {j['row_id']: j for j in self._jobs.values() if j['folder'] == cur_folder}
            if by_row and isinstance(out.get('rows'), list):
                new_rows = []
                for r in out['rows']:
                    rid = str(r.get('row_id') or '')
                    j = by_row.get(rid)
                    if j is not None:
                        rc = dict(r)
                        rc['status'] = j['row_status']
                        rc['active_running'] = (j['status'] == 'running')
                        if j.get('result_recovery_email'):
                            rc['recovery_email'] = j['result_recovery_email']
                        if j.get('result_password'):
                            rc['password'] = j['result_password']
                        if j.get('result_oauth2_token'):
                            rc['oauth2_token'] = j['result_oauth2_token']
                        if j['status'] == 'done':
                            rc['checked'] = False
                        new_rows.append(rc)
                    else:
                        new_rows.append(r)
                out['rows'] = new_rows
            remote_running = bool((out.get('job') or {}).get('running'))
            if self._running or not remote_running:
                out['job'] = {
                    'running': self._running,
                    'done': self._done,
                    'total': self._total,
                    'ok_count': self._ok,
                    'err_count': self._err,
                }
            base_logs = list(out.get('logs') or [])
            out['logs'] = (base_logs + list(self._logs))[-150:]
            return out


LOCAL_RECOVERY_RUNNER = LocalDevRecoveryRunner()
