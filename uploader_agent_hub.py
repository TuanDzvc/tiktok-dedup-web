"""Server-side Relay Hub for TikFlow Web Agent (per-owner multi-machine ready).

Each authorized user gets a bound
agent token. The Windows background daemon (web_agent.py) connects outbound via
long-poll to this hub, pushes live snapshots (components, groups, channels,
presets, jobs, logs, browser frames), and executes commands dispatched from the
web UI in real time.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import uuid
from pathlib import Path
from typing import Any

ONLINE_TTL_SECONDS = 35.0
MAX_PENDING_COMMANDS = 100


class UploaderAgentHub:
    def __init__(self, store_path: Path) -> None:
        self.store_path = Path(store_path)
        self._lock = threading.RLock()
        self._tokens: dict[str, dict[str, Any]] = {}  # owner -> {token, token_hash, created_at}
        self._sessions: dict[str, dict[str, dict[str, Any]]] = {}  # owner -> {agent_id -> session}
        self._events: dict[tuple[str, str], asyncio.Event] = {}
        self._futures: dict[str, tuple[str, str, asyncio.Future]] = {}
        self._load_tokens()

    # ── Token Persistence ───────────────────────────────────────────────
    def _load_tokens(self) -> None:
        if not self.store_path.is_file():
            return
        try:
            data = json.loads(self.store_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                self._tokens = data
        except Exception:
            self._tokens = {}

    def _save_tokens(self) -> None:
        self.store_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.store_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._tokens, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.store_path)

    @staticmethod
    def _hash_token(token: str) -> str:
        return hashlib.sha256(token.encode("utf-8")).hexdigest()

    def get_or_create_token(self, owner: str, rotate: bool = False) -> dict[str, Any]:
        owner_key = str(owner or "").strip().lower()
        if not owner_key:
            raise ValueError("Invalid owner")
        with self._lock:
            rec = self._tokens.get(owner_key)
            if not rec or rotate or not rec.get("token"):
                tok = "tfwa_" + secrets.token_urlsafe(28)
                rec = {
                    "owner": owner_key,
                    "token": tok,
                    "token_hash": self._hash_token(tok),
                    "created_at": time.time(),
                }
                self._tokens[owner_key] = rec
                self._save_tokens()
            return dict(rec)

    def issue_device_token(self, owner: str) -> dict[str, str]:
        owner_key = str(owner or "").strip().lower()
        if not owner_key:
            raise ValueError("Invalid owner")
        agent_id = "pc-" + uuid.uuid4().hex
        token = "tfwa_" + secrets.token_urlsafe(28)
        with self._lock:
            self._tokens[f"device:{agent_id}"] = {
                "owner": owner_key, "agent_id": agent_id,
                "token_hash": self._hash_token(token), "created_at": time.time(),
            }
            self._save_tokens()
        return {"agent_id": agent_id, "token": token}

    def resolve_owner_by_token(self, token: str, agent_id: str = "") -> str:
        clean = str(token or "").strip()
        if not clean:
            return ""
        hashed = self._hash_token(clean)
        with self._lock:
            for owner_key, rec in self._tokens.items():
                saved_hash = str(rec.get("token_hash") or "")
                if saved_hash and hmac.compare_digest(saved_hash, hashed):
                    bound_id = str(rec.get("agent_id") or "")
                    if bound_id and bound_id != agent_id:
                        return ""
                    return str(rec.get("owner") or owner_key)
        return ""

    # ── Session Management ──────────────────────────────────────────────
    def _ensure_session_unlocked(self, owner: str, agent_id: str, hostname: str = "") -> dict[str, Any]:
        owner_map = self._sessions.setdefault(owner, {})
        sess = owner_map.get(agent_id)
        if sess is None:
            sess = {
                "agent_id": agent_id,
                "hostname": hostname or agent_id,
                "last_seen": time.time(),
                "snapshot": None,
                "commands": [],
                "want_frames_until": 0.0,
            }
            owner_map[agent_id] = sess
        else:
            sess["last_seen"] = time.time()
            if hostname:
                sess["hostname"] = hostname
        return sess

    def _get_event(self, owner: str, agent_id: str) -> asyncio.Event:
        key = (owner, agent_id)
        evt = self._events.get(key)
        if evt is None:
            evt = asyncio.Event()
            self._events[key] = evt
        return evt

    def touch_and_update_snapshot(self, owner: str, agent_id: str, snapshot: dict[str, Any]) -> None:
        hostname = str((snapshot.get("machine") or {}).get("hostname") or agent_id)
        with self._lock:
            sess = self._ensure_session_unlocked(owner, agent_id, hostname)
            sess["snapshot"] = snapshot
            sess["last_seen"] = time.time()

    async def worker_poll(self, owner: str, agent_id: str, hostname: str = "", wait_sec: float = 12.0) -> dict[str, Any]:
        wait_sec = max(1.0, min(20.0, float(wait_sec or 12.0)))
        with self._lock:
            sess = self._ensure_session_unlocked(owner, agent_id, hostname)
            if sess["commands"]:
                cmds = list(sess["commands"])
                sess["commands"].clear()
                want_frames = time.time() <= float(sess.get("want_frames_until") or 0.0)
                return {"ok": True, "commands": cmds, "want_frames": want_frames}

        evt = self._get_event(owner, agent_id)
        evt.clear()
        try:
            await asyncio.wait_for(evt.wait(), timeout=wait_sec)
        except asyncio.TimeoutError:
            pass

        with self._lock:
            sess = self._ensure_session_unlocked(owner, agent_id, hostname)
            cmds = list(sess["commands"])
            sess["commands"].clear()
            want_frames = time.time() <= float(sess.get("want_frames_until") or 0.0)
        return {"ok": True, "commands": cmds, "want_frames": want_frames}

    def post_command_result(self, owner: str, agent_id: str, command_id: str, ok: bool, result: Any = None, error: str = "") -> None:
        with self._lock:
            self._ensure_session_unlocked(owner, agent_id)
            pending = self._futures.get(command_id)
            if pending is None or pending[:2] != (owner, agent_id):
                return
            self._futures.pop(command_id)
            fut = pending[2]
        if fut is not None and not fut.done():
            loop = fut.get_loop()
            payload = {"ok": bool(ok), "result": result, "error": str(error or "")}
            loop.call_soon_threadsafe(fut.set_result, payload)

    def pick_active_agent_id(self, owner: str, requested_agent_id: str = "") -> str:
        now = time.time()
        with self._lock:
            owner_map = self._sessions.get(owner) or {}
            if requested_agent_id:
                requested = owner_map.get(requested_agent_id)
                if requested is not None and now - float(requested.get("last_seen") or 0) <= ONLINE_TTL_SECONDS:
                    return requested_agent_id
                return ""
            # Most recently seen online agent
            online = [
                (aid, float(s.get("last_seen") or 0))
                for aid, s in owner_map.items()
                if (now - float(s.get("last_seen") or 0)) <= ONLINE_TTL_SECONDS
            ]
            if not online:
                return ""
            online.sort(key=lambda x: x[1], reverse=True)
            return online[0][0]

    def get_web_state(self, owner: str, agent_id: str = "", want_frames: bool = False) -> dict[str, Any]:
        now = time.time()
        tok_rec = self.get_or_create_token(owner)
        with self._lock:
            owner_map = self._sessions.get(owner) or {}
            agents_list = []
            for aid, sess in owner_map.items():
                age = now - float(sess.get("last_seen") or 0)
                online = age <= ONLINE_TTL_SECONDS
                snap = sess.get("snapshot") or {}
                mach = snap.get("machine") or {}
                agents_list.append({
                    "agent_id": aid,
                    "hostname": sess.get("hostname") or mach.get("hostname") or aid,
                    "online": online,
                    "last_seen_ago_sec": round(age, 1),
                    "gpu_name": mach.get("gpu_name") or "",
                    "version": mach.get("version") or "",
                })
            agents_list.sort(key=lambda x: (not x["online"], x["last_seen_ago_sec"]))

            selected_id = agent_id if (agent_id and agent_id in owner_map) else ""
            if not selected_id and agents_list:
                selected_id = agents_list[0]["agent_id"]

            selected_sess = owner_map.get(selected_id) if selected_id else None
            online = False
            snapshot = None
            if selected_sess is not None:
                online = (now - float(selected_sess.get("last_seen") or 0)) <= ONLINE_TTL_SECONDS
                snapshot = selected_sess.get("snapshot")
                if want_frames and online:
                    selected_sess["want_frames_until"] = now + 18.0
                    evt = self._events.get((owner, selected_id))
                    if evt is not None:
                        evt.set()

        return {
            "ok": True,
            "online": online,
            "selected_agent_id": selected_id,
            "agents": agents_list,
            "has_token": bool(tok_rec.get("token")),
            "token_preview": (tok_rec.get("token", "")[:10] + "…") if tok_rec.get("token") else "",
            "snapshot": snapshot,
        }

    async def dispatch_command(
        self,
        owner: str,
        action: str,
        payload: dict[str, Any] | None = None,
        agent_id: str = "",
        wait_sec: float = 25.0,
    ) -> dict[str, Any]:
        target_id = self.pick_active_agent_id(owner, agent_id)
        if not target_id:
            return {
                "ok": False,
                "offline": True,
                "error": "Chưa kết nối Bộ chạy nền trên máy tính. Hãy tải và chạy TikFlow Web Agent trước.",
            }
        cmd_id = uuid.uuid4().hex
        cmd = {"id": cmd_id, "action": action, "payload": payload or {}, "created_at": time.time()}
        loop = asyncio.get_running_loop()
        fut: asyncio.Future = loop.create_future()
        with self._lock:
            sess = self._ensure_session_unlocked(owner, target_id)
            if len(sess["commands"]) >= MAX_PENDING_COMMANDS:
                sess["commands"] = sess["commands"][-50:]
            sess["commands"].append(cmd)
            if wait_sec > 0:
                self._futures[cmd_id] = (owner, target_id, fut)
        evt = self._get_event(owner, target_id)
        evt.set()

        if wait_sec <= 0:
            return {"ok": True, "queued": True, "command_id": cmd_id, "agent_id": target_id}

        try:
            res = await asyncio.wait_for(fut, timeout=wait_sec)
            return res
        except asyncio.TimeoutError:
            with self._lock:
                self._futures.pop(cmd_id, None)
            return {"ok": False, "timeout": True, "error": f"Lệnh '{action}' quá thời gian phản hồi từ máy nhà."}


def build_installer_bat(server_url: str, token: str, autostart: bool = True, *,
                        agent_id: str, package_sha256: str, profile_scope: str = "host-admin") -> str:
    """Generate the Windows installer for a device-scoped Agent."""
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?", server_url):
        raise ValueError("Invalid HTTPS server origin")
    if not re.fullmatch(r"tfwa_[A-Za-z0-9_-]+", token) or not re.fullmatch(r"pc-[0-9a-f]{32}", agent_id):
        raise ValueError("Invalid device credentials")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", package_sha256):
        raise ValueError("Invalid package SHA-256")
    if not re.fullmatch(r"host-admin|[a-f0-9]{32}", profile_scope):
        raise ValueError("Invalid Windows profile scope")
    auto_flag = " --autostart" if autostart else ""
    lines = [
        "@echo off",
        "setlocal",
        "chcp 65001 >nul",
        "title TikFlow Web Agent - BAT v4",
        f'set "TFWA_SERVER={server_url}"',
        f'set "TFWA_TOKEN={token}"',
        f'set "TFWA_ID={agent_id}"',
        f'set "TFWA_SHA256={package_sha256}"',
        f'set "TFWA_SCOPE={profile_scope}"',
        r'set "TFWA_BASE=%LOCALAPPDATA%\TikFlowWebAgent"',
        r'set "TFWA_OWNER=%TFWA_BASE%\owner.txt"',
        r'set "TFWA_STAGE=%TFWA_BASE%\install-%RANDOM%-%RANDOM%"',
        r'set "TFWA_APP=%TFWA_BASE%\app"',
        r'set "TFWA_ZIP=%TFWA_STAGE%\agent.zip"',
        r'set "TFWA_PREVIOUS=%TFWA_STAGE%\previous"',
        'curl.exe --silent --fail --max-time 2 "http://127.0.0.1:19988/health" >nul 2>nul',
        'if not errorlevel 1 (echo Tat TikFlow Web Agent dang chay truoc khi cap nhat. & pause & exit /b 1)',
        'if exist "%TFWA_OWNER%" (powershell -NoProfile -Command "if ([IO.File]::ReadAllText($env:TFWA_OWNER).Trim() -cne $env:TFWA_SCOPE) { exit 1 }" || goto wrong_profile)',
        'if not exist "%TFWA_OWNER%" if not "%TFWA_SCOPE%"=="host-admin" (',
        r'    if exist "%TFWA_BASE%\agent_config.json" goto unverified_profile',
        r'    if exist "%TFWA_APP%\." goto unverified_profile',
        r'    if exist "%APPDATA%\TikFlowUploader\." goto unverified_profile',
        r'    if exist "%LOCALAPPDATA%\TikFlowPresetEditor\." goto unverified_profile',
        ')',
        'mkdir "%TFWA_STAGE%" || goto failed',
        'curl.exe --fail --location --retry 2 --output "%TFWA_ZIP%" "%TFWA_SERVER%/static/tikflow-test/TikFlow_Web_Agent.zip?sha256=%TFWA_SHA256%" || goto failed',
        'powershell -NoProfile -Command "if ((Get-FileHash -LiteralPath $env:TFWA_ZIP -Algorithm SHA256 -ErrorAction Stop).Hash -ne $env:TFWA_SHA256) { exit 1 }" || goto failed',
        'echo Dang giai nen bo cai Web Agent...',
        'tar.exe -xf "%TFWA_ZIP%" -C "%TFWA_STAGE%" || goto failed',
        r'if not exist "%TFWA_STAGE%\TikFlow Web Agent\TikFlow Web Agent.exe" goto failed',
        'powershell -NoProfile -Command "try { $owner = [IO.File]::Open($env:TFWA_OWNER, \'CreateNew\', \'Write\', \'None\'); try { $value = [Text.Encoding]::ASCII.GetBytes($env:TFWA_SCOPE); $owner.Write($value, 0, $value.Length) } finally { $owner.Dispose() } } catch { if (-not [IO.File]::Exists($env:TFWA_OWNER)) { exit 2 }; try { if ([IO.File]::ReadAllText($env:TFWA_OWNER).Trim() -cne $env:TFWA_SCOPE) { exit 1 } } catch { exit 2 } }; exit 0"',
        'if errorlevel 2 goto failed',
        'if errorlevel 1 goto wrong_profile',
        'if exist "%TFWA_APP%" (',
        '    echo Dang dong WireProxy cua bo Agent cu...',
        r'''    powershell -NoProfile -Command "$ErrorActionPreference = 'Stop'; $bundled = @((Join-Path $env:TFWA_APP 'pia_socks5\wireproxy.exe'), (Join-Path $env:TFWA_APP '_internal\pia_socks5\wireproxy.exe')); Get-Process -Name wireproxy -ErrorAction SilentlyContinue | Where-Object { $_.Path -in $bundled } | ForEach-Object { if (-not $_.HasExited) { $_.Kill(); if (-not $_.WaitForExit(5000)) { throw 'WireProxy is still running' } } }; exit 0" || goto app_locked''',
        '    echo Dang thay thu muc Web Agent...',
        '    call :move_previous || goto app_locked',
        ')',
        r'move "%TFWA_STAGE%\TikFlow Web Agent" "%TFWA_APP%" >nul || goto restore',
        fr'start "" /d "%TFWA_APP%" "%TFWA_APP%\TikFlow Web Agent.exe" --server "%TFWA_SERVER%" --token "%TFWA_TOKEN%" --agent-id "%TFWA_ID%" --tray{auto_flag}',
        'if errorlevel 1 goto failed',
        'del /q "%TFWA_ZIP%"',
        'echo Da mo Agent. Xem trang thai Online tren web.',
        'timeout /t 3 /nobreak >nul',
        "exit /b 0",
        ':move_previous',
        'for /l %%N in (1,1,5) do (',
        '    move "%TFWA_APP%" "%TFWA_PREVIOUS%" >nul 2>nul && exit /b 0',
        '    timeout /t 1 /nobreak >nul',
        ')',
        'exit /b 1',
        ':wrong_profile',
        'echo [BAT v4] Windows nay da ghep voi tai khoan TikFlow khac.',
        'pause',
        'exit /b 1',
        ':unverified_profile',
        'echo [BAT v4] Windows nay co du lieu TikFlow cu, chua xac minh duoc tai khoan so huu.',
        'pause',
        'exit /b 1',
        ':app_locked',
        'echo [LOI] Thu muc Web Agent cu dang bi giu. Dong Agent va cac cua so dang mo thu muc app, roi chay lai BAT.',
        'pause',
        'exit /b 1',
        ':restore',
        'if exist "%TFWA_PREVIOUS%" move "%TFWA_PREVIOUS%" "%TFWA_APP%" >nul',
        ':failed',
        'echo [LOI] Khong cai duoc TikFlow Web Agent.',
        'pause',
        'exit /b 1',
    ]
    return "\r\n".join(lines) + "\r\n"
