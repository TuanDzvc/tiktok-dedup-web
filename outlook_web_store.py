"""Thread-safe persistent store and background batch runner for the Outlook tab."""
from __future__ import annotations

import concurrent.futures
import copy
import html
import json
import re
import threading
import time
import uuid
from datetime import datetime, timezone, timedelta
from mail_worker_messages import localize_mail_message
from pathlib import Path
from typing import Any

def _vn_today_str() -> str:
    return datetime.now(timezone(timedelta(hours=7))).strftime("%Y-%m-%d")


from outlook_web_engine import (
    CLIENT_ID,
    RECOVERY_DOMAIN,
    CancelledError,
    DisposableHTBrowserPool,
    MailAccountRow,
    _format_age,
    fetch_latest_mail_code_oauth2,
    fetch_recent_messages_oauth2,
    parse_proxy_string,
    proxy_display_ip,
    resolve_ht_browser_path,
    run_outlook_oauth_in_ht_browser,
    verify_saved_refresh_token,
)

WEB_ROOT = Path(__file__).resolve().parent
STORE_PATH = WEB_ROOT / "outlook_oauth_data.json"
LEGACY_DESKTOP_DEFAULT = Path(r"E:\Tool\outlook_oauth_tool\data\folders\Default.json")


def _clean_folder_name(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", str(name or "").strip())
    return cleaned[:48] or "Default"


def _short_mail_status_from_error(msg: str) -> str:
    low = (msg or "").casefold()
    if "sai mật khẩu" in low or "password is incorrect" in low:
        return "Sai mật khẩu"
    if "khóa" in low or "locked" in low or "suspended" in low:
        return "Khóa SĐT"
    if "mail kp" in low or "khôi phục" in low:
        return "Khác Mail KP"
    if "timeout" in low or "hết thời gian" in low:
        return "Timeout"
    if "mạng" in low or "proxy" in low:
        return "Lỗi Proxy/Mạng"
    if "token" in low:
        return "Token lỗi"
    return "Lỗi"


def parse_bulk_mail_lines(raw_text: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for raw_line in (raw_text or "").splitlines():
        line = raw_line.strip().rstrip("|").strip()
        if not line:
            continue
        sep = "|" if "|" in line else ("\t" if "\t" in line else ":")
        parts = [p.strip() for p in line.split(sep)]
        email_addr = parts[0]
        if not re.fullmatch(r"[^\s:@|]+@[^\s:@|]+\.[^\s:@|]+", email_addr):
            continue
        password = parts[1] if len(parts) > 1 else ""
        recovery = ""
        token = ""
        client_id = CLIENT_ID

        for extra in parts[2:]:
            if not extra:
                continue
            if (extra.startswith("M.") and len(extra) >= 20) or (
                len(extra) >= 60 and "@" not in extra and " " not in extra
            ):
                token = extra
            elif re.fullmatch(r"(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", extra):
                client_id = extra
            elif "@" in extra:
                recovery = extra.strip()

        rows.append(
            {
                "row_id": uuid.uuid4().hex,
                "email": email_addr,
                "password": password,
                "recovery_email": recovery,
                "proxy": "",
                "oauth2_token": token,
                "client_id": client_id,
                "last_code": "",
                "last_code_info": "",
                "status": "OK" if token else "Chờ chạy",
                "checked": not bool(token),
                "active_running": False,
            }
        )
    return rows


class OutlookWebService:
    def __init__(self, store_path: Path | None = STORE_PATH, *, initial_state: dict[str, Any] | None = None) -> None:
        self.store_path = store_path
        self._persist_callback = None
        self._client_worker = None
        self._lock = threading.RLock()
        self._state = initial_state if initial_state is not None else self._load_initial_state()
        self._running = False
        self._done_count = 0
        self._total_count = 0
        self._ok_count = 0
        self._err_count = 0
        self._cancel_event = threading.Event()
        self._pool = DisposableHTBrowserPool()
        self._logs: list[dict[str, str]] = []
        self._log_seq = 0

        exe = resolve_ht_browser_path()
        if exe.is_file():
            self._add_log(f"Đã sẵn sàng nhân trình duyệt Fingerprint Chromium: {exe.name}", "summary")
        else:
            self._add_log("Chạy bằng worker trên máy khách; server không mở trình duyệt.", "summary")

    def _load_initial_state(self) -> dict[str, Any]:
        if self.store_path is not None and self.store_path.is_file():
            try:
                raw = json.loads(self.store_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict) and isinstance(raw.get("folders"), dict):
                    st = raw.setdefault("settings", {})
                    st.setdefault("threads", 3)
                    st.setdefault("timeout", 240)
                    st.setdefault("proxies_text", "")
                    if "show_browser_v2" not in st:
                        st["show_browser"] = True
                        st["show_browser_v2"] = True
                    raw.setdefault("current_folder", "Default")
                    if not raw["folders"]:
                        raw["folders"] = {"Default": []}
                    valid_statuses = {
                        "OK", "Chờ chạy", "Đã dừng", "Lỗi", "Sai mật khẩu",
                        "Khóa SĐT", "Khác Mail KP", "Timeout", "Lỗi Proxy/Mạng", "Token lỗi", "Token chết",
                    }
                    for rows in raw["folders"].values():
                        for r in rows:
                            r["active_running"] = False
                            cur_st = str(r.get("status") or "")
                            if cur_st not in valid_statuses:
                                r["status"] = "OK" if r.get("oauth2_token") else "Chờ chạy"
                            elif cur_st == "Đã dừng" and str(r.get("oauth2_token") or "").strip():
                                r["status"] = "OK"
                    return raw
            except Exception:
                pass

        # Migrate existing Default.json from desktop tool if present so user sees their existing account right away!
        initial_rows: list[dict[str, Any]] = []
        if self.store_path is not None and LEGACY_DESKTOP_DEFAULT.is_file():
            try:
                d_raw = json.loads(LEGACY_DESKTOP_DEFAULT.read_text(encoding="utf-8"))
                for item in d_raw.get("rows", []):
                    initial_rows.append(
                        {
                            "row_id": str(item.get("row_id") or uuid.uuid4().hex),
                            "email": str(item.get("email") or ""),
                            "password": str(item.get("password") or ""),
                            "recovery_email": str(item.get("recovery_email") or ""),
                            "proxy": str(item.get("proxy") or ""),
                            "oauth2_token": str(item.get("oauth2_token") or ""),
                            "client_id": str(item.get("client_id") or CLIENT_ID),
                            "last_code": str(item.get("last_code") or ""),
                            "last_code_info": str(item.get("last_code_info") or ""),
                            "status": str(item.get("status") or "Chờ chạy"),
                            "checked": bool(item.get("checked", True)),
                            "active_running": False,
                        }
                    )
            except Exception:
                pass

        state = {
            "current_folder": "Default",
            "settings": {
                "threads": 3,
                "timeout": 240,
                "proxies_text": "",
                "show_browser": True,
                "show_browser_v2": True,
            },
            "folders": {"Default": initial_rows},
        }
        self._save_unlocked(state)
        return state

    def _save_unlocked(self, state: dict[str, Any] | None = None) -> None:
        target = state if state is not None else self._state
        clean_copy = {
            "current_folder": target.get("current_folder", "Default"),
            "settings": dict(target.get("settings") or {}),
            "client_workers": dict(target.get('client_workers') or {}),
            "client_jobs": dict(target.get('client_jobs') or {}),
            "client_batch": dict(target.get('client_batch') or {}),
            "folders": {
                fn: [{k: v for k, v in r.items() if k != "active_running"} for r in rows]
                for fn, rows in (target.get("folders") or {}).items()
            },
        }
        if self._persist_callback:
            self._persist_callback(clean_copy)
        if self.store_path is None:
            return
        try:
            tmp = self.store_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(clean_copy, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(self.store_path)
        except Exception:
            pass

    def _add_log(self, text: str, kind: str = "info") -> None:
        with self._lock:
            self._log_seq += 1
            self._logs.append(
                {
                    "seq": str(self._log_seq),
                    "time": datetime.now(timezone(timedelta(hours=7))).strftime("%H:%M:%S"),
                    "timestamp": time.time(),
                    "timezone": "Asia/Ho_Chi_Minh",
                    "text": localize_mail_message(text),
                    "kind": kind,
                }
            )
            if len(self._logs) > 300:
                del self._logs[:-300]

    @staticmethod
    def _valid_proxy(value: str) -> bool:
        try:
            config = parse_proxy_string(value)
            host = config.get("host") or ""
            return bool(re.fullmatch(r"[A-Za-z0-9.:-]+", host)) and 1 <= config["port"] <= 65535
        except (ValueError, TypeError):
            return False

    @classmethod
    def _parsed_proxies(cls, proxies_text: str) -> list[str]:
        return [line for raw in (proxies_text or "").splitlines()
                if (line := raw.strip()) and cls._valid_proxy(line)]

    def clean_saved_proxies(self) -> None:
        with self._lock:
            settings = self._state.setdefault("settings", {})
            previous = str(settings.get("proxies_text") or "")
            cleaned = "\n".join(self._parsed_proxies(previous))
            changed = cleaned != previous
            if changed:
                settings["proxies_text"] = cleaned
            for rows in self._state.get("folders", {}).values():
                for row in rows:
                    proxy = str(row.get("proxy") or "")
                    if proxy and not self._valid_proxy(proxy):
                        row["proxy"] = ""
                        changed = True
            if changed:
                self._save_unlocked()

    def get_snapshot(self, folder: str = "") -> dict[str, Any]:
        with self._lock:
            if self._client_worker:
                self._client_worker.refresh_status()
            folders_map = self._state.setdefault("folders", {"Default": []})
            if not folders_map:
                folders_map["Default"] = []
            cur = folder.strip() if folder and folder.strip() in folders_map else self._state.get("current_folder", "Default")
            if cur not in folders_map:
                cur = next(iter(folders_map.keys()))
            self._state["current_folder"] = cur
            today_vn = _vn_today_str()
            rows_out = []
            for r in folders_map.get(cur, []):
                rc = dict(r)
                if rc.get("oauth2_token") and str(rc.get("status") or "") == "Đã dừng":
                    rc["status"] = "OK"
                if rc.get("last_code") and str(rc.get("last_code_date") or "") != today_vn:
                    rc["last_code"] = ""
                    rc["last_code_info"] = ""
                proxy = str(rc.get("proxy") or "")
                rc["proxy"] = proxy if self._valid_proxy(proxy) else ""
                rc["ip_display"] = proxy_display_ip(rc["proxy"]) if rc["proxy"] else ""
                rows_out.append(rc)
            return {
                "success": True,
                "folders": sorted(folders_map.keys(), key=lambda x: (0 if x == "Default" else 1, x.lower())),
                "current_folder": cur,
                "settings": dict(self._state.get("settings") or {}),
                "rows": rows_out,
                "job": {
                    "running": self._running,
                    "done": self._done_count,
                    "total": self._total_count,
                    "ok_count": self._ok_count,
                    "err_count": self._err_count,
                },
                "logs": [{**entry, "text": localize_mail_message(entry.get("text"))} for entry in self._logs[-150:]],
                "workers": self._client_worker.public_workers() if self._client_worker else [],
                "execution_mode": "client_worker",
            }

    def manage_folder(self, action: str, name: str = "", new_name: str = "") -> dict[str, Any]:
        with self._lock:
            if self._running and action in {"rename", "delete"}:
                return {"success": False, "error": "Hãy dừng lượt chạy hiện tại trước khi sửa/xóa thư mục."}
            folders = self._state.setdefault("folders", {"Default": []})
            if action == "switch":
                target = _clean_folder_name(name)
                if target in folders:
                    self._state["current_folder"] = target
                    self._save_unlocked()
            elif action == "add":
                target = _clean_folder_name(name)
                if target not in folders:
                    folders[target] = []
                self._state["current_folder"] = target
                self._save_unlocked()
                self._add_log(f"Đã tạo và chuyển sang thư mục '{target}'.", "summary")
            elif action == "rename":
                old_f = _clean_folder_name(name or self._state.get("current_folder", "Default"))
                new_f = _clean_folder_name(new_name)
                if old_f not in folders:
                    return {"success": False, "error": "Không tìm thấy thư mục cần đổi tên."}
                if new_f != old_f and new_f in folders:
                    return {"success": False, "error": f"Thư mục '{new_f}' đã tồn tại."}
                if new_f != old_f:
                    folders[new_f] = folders.pop(old_f)
                    self._state["current_folder"] = new_f
                    self._save_unlocked()
                    self._add_log(f"Đã đổi tên thư mục '{old_f}' → '{new_f}'.", "summary")
            elif action == "delete":
                target = _clean_folder_name(name or self._state.get("current_folder", "Default"))
                folders.pop(target, None)
                if not folders:
                    folders["Default"] = []
                self._state["current_folder"] = next(iter(folders.keys()))
                self._save_unlocked()
                self._add_log(f"Đã xóa thư mục '{target}'.", "info")
            return self.get_snapshot()

    def _updated_settings(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = dict(self._state.get("settings") or {})
        if "threads" in payload:
            settings["threads"] = max(1, min(12, int(payload.get("threads") or 3)))
        if "timeout" in payload:
            settings["timeout"] = max(60, min(600, int(payload.get("timeout") or 240)))
        if "proxies_text" in payload:
            settings["proxies_text"] = "\n".join(self._parsed_proxies(str(payload.get("proxies_text") or "")))
        if "show_browser" in payload:
            settings["show_browser"] = bool(payload.get("show_browser"))
        if "recovery_suffix" in payload:
            suffix = str(payload.get("recovery_suffix") or "").strip().lower()
            if not re.fullmatch(r"[a-z0-9._-]{0,40}", suffix):
                raise ValueError("Hậu tố chỉ dùng chữ, số, dấu chấm, gạch ngang hoặc gạch dưới (tối đa 40 ký tự).")
            settings["recovery_suffix"] = suffix
        if "new_password" in payload:
            npwd = str(payload.get("new_password") or "").strip()
            if npwd and (len(npwd) < 8 or len(npwd) > 128):
                raise ValueError("Mật khẩu mới cần dài từ 8 đến 128 ký tự.")
            settings["new_password"] = npwd
        return settings

    def update_settings(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            self._state["settings"] = self._updated_settings(payload)
            self._save_unlocked()
            return self.get_snapshot()

    def modify_rows(self, payload: dict[str, Any]) -> dict[str, Any]:
        action = str(payload.get("action") or "")
        with self._lock:
            cur = self._state.get("current_folder", "Default")
            rows: list[dict[str, Any]] = self._state.setdefault("folders", {}).setdefault(cur, [])
            proxies = self._parsed_proxies(str((self._state.get("settings") or {}).get("proxies_text") or ""))

            if action == "import":
                parsed = parse_bulk_mail_lines(str(payload.get("raw_text") or ""))
                if not parsed:
                    return {"success": False, "error": "Chưa có địa chỉ mail hợp lệ nào để nạp."}
                dedup_all_folders = bool(payload.get("dedup_all_folders"))
                sync_source = str(payload.get("sync_source") or "").strip()
                previous_settings = self._state.get("settings")
                previous_folders = copy.deepcopy(self._state.get("folders") or {}) if dedup_all_folders else None
                previous_rows = copy.deepcopy(rows)
                settings_payload = payload.get("settings")
                if isinstance(settings_payload, dict):
                    self._state["settings"] = self._updated_settings(settings_payload)
                    proxies = self._parsed_proxies(self._state["settings"].get("proxies_text") or "")
                if dedup_all_folders:
                    by_email: dict[str, dict[str, Any]] = {}
                    for f_rows in self._state.setdefault("folders", {}).values():
                        for r in f_rows:
                            em_key = str(r.get("email") or "").casefold()
                            if em_key and em_key not in by_email:
                                by_email[em_key] = r
                else:
                    by_email = {str(r.get("email") or "").casefold(): r for r in rows}
                multi_import = len(parsed) > 1
                added, updated = 0, 0
                for item in parsed:
                    if multi_import or dedup_all_folders:
                        item["checked"] = False
                    key = item["email"].casefold()
                    if key in by_email:
                        existing = by_email[key]
                        if item["password"]:
                            existing["password"] = item["password"]
                        if item["recovery_email"]:
                            existing["recovery_email"] = item["recovery_email"]
                        if item["oauth2_token"]:
                            existing["oauth2_token"] = item["oauth2_token"]
                            existing["client_id"] = item["client_id"]
                            existing["status"] = "OK"
                            existing["checked"] = False
                        elif multi_import:
                            existing["checked"] = False
                        updated += 1
                    else:
                        rows.append(item)
                        by_email[key] = item
                        added += 1
                if proxies:
                    for idx, r in enumerate(rows):
                        if not r.get("proxy"):
                            r["proxy"] = proxies[idx % len(proxies)]
                try:
                    self._save_unlocked()
                except Exception:
                    if dedup_all_folders and previous_folders is not None:
                        self._state["folders"] = previous_folders
                    else:
                        rows[:] = previous_rows
                    self._state["settings"] = previous_settings
                    raise
                if sync_source:
                    self._add_log(f"Đã đồng bộ {added} mail mới (cập nhật {updated} mail) từ {sync_source} vào '{cur}'.", "summary")
                else:
                    self._add_log(f"Đã nạp {added} mail mới (cập nhật {updated} mail trùng) vào '{cur}'.", "summary")

            elif action == "lookup":
                raw_emails = payload.get("emails") or []
                wanted = {
                    str(e or "").strip().casefold()
                    for e in raw_emails
                    if str(e or "").strip() and "@" in str(e or "")
                }
                matches: dict[str, dict[str, Any]] = {}
                if wanted:
                    for folder_name, f_rows in (self._state.get("folders") or {}).items():
                        for r in f_rows:
                            em = str(r.get("email") or "").strip()
                            key = em.casefold()
                            if not key or key not in wanted:
                                continue
                            tok = str(r.get("oauth2_token") or "").strip()
                            prev = matches.get(key)
                            if prev is not None and str(prev.get("oauth2_token") or "").strip() and not tok:
                                continue
                            matches[key] = {
                                "email": em,
                                "password": str(r.get("password") or "").strip(),
                                "recovery_email": str(r.get("recovery_email") or "").strip(),
                                "oauth2_token": tok,
                                "client_id": str(r.get("client_id") or "").strip(),
                                "folder": str(folder_name),
                                "status": str(r.get("status") or "").strip(),
                            }
                return {"success": True, "matches": matches}

            elif action == "edit":
                if self._running:
                    return {"success": False, "error": "Hãy đợi lượt chạy kết thúc trước khi sửa."}
                if payload.get("folder") != cur:
                    return {"success": False, "error": "Thư mục đã đổi. Hãy mở lại dòng cần sửa."}
                row = self._find_row_unlocked(cur, str(payload.get("row_id") or ""))
                if row is None:
                    return {"success": False, "error": "Không tìm thấy dòng cần sửa."}
                email = str(payload.get("email") or "").strip()
                recovery = str(payload.get("recovery_email") or "").strip()
                for value in (email, recovery or email):
                    if not re.fullmatch(r"[^\s@|]+@[^\s@|.]+(?:\.[^\s@|.]+)+", value):
                        return {"success": False, "error": "Email Outlook hoặc mail khôi phục không hợp lệ."}
                if any(other is not row and str(other.get("email") or "").casefold() == email.casefold()
                       for other in rows):
                    return {"success": False, "error": "Email này đã có trong thư mục."}
                proxy = str(payload.get("proxy") or "").strip()
                if proxy and not self._valid_proxy(proxy):
                    return {"success": False, "error": "Proxy phải gồm địa chỉ máy chủ và cổng hợp lệ."}
                client_id = str(payload.get("client_id") or "").strip() or CLIENT_ID
                try:
                    client_id = str(uuid.UUID(client_id))
                except ValueError:
                    return {"success": False, "error": "OAuth2 Client ID phải là UUID hợp lệ."}

                previous = dict(row)
                token = str(payload.get("oauth2_token", previous.get("oauth2_token")) or "").strip()
                changed_email = email.casefold() != str(previous.get("email") or "").casefold()
                if changed_email and token == previous.get("oauth2_token"):
                    token = ""
                row.update(email=email, password=str(payload.get("password") or ""),
                           recovery_email=recovery, proxy=proxy, oauth2_token=token, client_id=client_id)
                if changed_email or token != previous.get("oauth2_token") or client_id != previous.get("client_id"):
                    row.update(last_code="", last_code_info="", last_code_date="",
                               status="Chờ kiểm tra token" if token else "Chờ chạy")
                try:
                    self._save_unlocked()
                except Exception:
                    row.clear()
                    row.update(previous)
                    raise
                self._add_log("Đã lưu thông tin tài khoản trong bảng.", "info")

            elif action == "apply_proxies":
                if "proxies_text" in payload:
                    text = str(payload.get("proxies_text") or "")
                    proxies = self._parsed_proxies(text)
                    if len(proxies) != sum(bool(line.strip()) for line in text.splitlines()):
                        return {"success": False, "error": "Proxy phải gồm địa chỉ máy chủ và cổng hợp lệ. Hãy bỏ email hoặc dòng sai định dạng."}
                    self._state.setdefault("settings", {})["proxies_text"] = "\n".join(proxies)
                if not proxies:
                    for r in rows:
                        r["proxy"] = ""
                    self._add_log("Đã xóa Proxy khỏi bảng (chạy mạng trực tiếp).", "info")
                else:
                    for idx, r in enumerate(rows):
                        r["proxy"] = proxies[idx % len(proxies)]
                    self._add_log(f"Đã gán xoay vòng {len(proxies)} Proxy cho {len(rows)} mail.", "summary")
                self._save_unlocked()

            elif action == "set_checked":
                ids = set(payload.get("row_ids") or [])
                checked_val = bool(payload.get("checked", True))
                for r in rows:
                    if not ids or r.get("row_id") in ids:
                        r["checked"] = checked_val
                self._save_unlocked()

            elif action == "delete":
                if self._running:
                    return {"success": False, "error": "Đang chạy batch, hãy dừng trước khi xóa dòng."}
                ids = set(payload.get("row_ids") or [])
                before = len(rows)
                if payload.get("all"):
                    rows.clear()
                else:
                    rows[:] = [r for r in rows if r.get("row_id") not in ids]
                removed = before - len(rows)
                self._save_unlocked()
                self._add_log(f"Đã xóa {removed} dòng khỏi thư mục '{cur}'.", "info")

            else:
                return {"success": False, "error": "Thao tác Quản Lý Mail không hợp lệ."}

            return self.get_snapshot()

    def start_batch(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not self._client_worker:
            return {"success": False, "error": "Worker máy khách chưa sẵn sàng. Tải và mở file .bat trên máy muốn chạy."}
        return self._client_worker.start(payload)

    def stop_batch(self) -> dict[str, Any]:
        if self._client_worker:
            return self._client_worker.stop()
        self._cancel_event.set()
        self._add_log("Đang gửi lệnh dừng và đóng toàn bộ trình duyệt ngầm...", "err")
        threading.Thread(target=self._pool.cleanup_all, daemon=True).start()
        return self.get_snapshot()

    def _find_row_unlocked(self, folder_name: str, row_id: str) -> dict[str, Any] | None:
        for r in (self._state.get("folders") or {}).get(folder_name, []):
            if r.get("row_id") == row_id:
                return r
        return None

    def _run_batch_thread(
        self,
        folder_name: str,
        targets: list[dict[str, Any]],
        max_workers: int,
        timeout_sec: int,
        headless_offscreen: bool,
    ) -> None:
        slot_queue = list(range(max_workers))
        slot_lock = threading.Lock()

        def acquire_slot() -> int:
            with slot_lock:
                return slot_queue.pop(0) if slot_queue else 0

        def release_slot(s: int) -> None:
            with slot_lock:
                if s not in slot_queue:
                    slot_queue.append(s)
                    slot_queue.sort()

        def check_cancelled() -> None:
            if self._cancel_event.is_set():
                raise CancelledError("Đã dừng")

        def process_one(item: dict[str, Any]) -> None:
            if self._cancel_event.is_set():
                return
            rid = str(item["row_id"])
            slot = acquire_slot()
            t0 = time.monotonic()
            short_name = str(item["email"]).split("@", 1)[0]

            with self._lock:
                ref = self._find_row_unlocked(folder_name, rid)
                if ref is not None:
                    ref["active_running"] = True
                    ref["status"] = "Đang chạy"

            def on_stage(msg: str) -> None:
                elapsed = int(time.monotonic() - t0)
                clean = str(msg or "").strip()
                if clean:
                    clean = clean[0].upper() + clean[1:]
                self._add_log(f"• {short_name}: {clean} [{elapsed}s]", "info")

            acc_obj = MailAccountRow(
                row_id=rid,
                email=str(item.get("email") or ""),
                password=str(item.get("password") or ""),
                recovery_email=str(item.get("recovery_email") or ""),
                proxy=str(item.get("proxy") or ""),
                oauth2_token=str(item.get("oauth2_token") or ""),
                client_id=str(item.get("client_id") or CLIENT_ID),
            )

            try:
                res = run_outlook_oauth_in_ht_browser(
                    self._pool,
                    acc_obj,
                    slot_index=slot,
                    total_slots=max_workers,
                    timeout=timeout_sec,
                    headless_offscreen=headless_offscreen,
                    check_cancelled=check_cancelled,
                    on_stage=on_stage,
                )
                with self._lock:
                    self._done_count += 1
                    self._ok_count += 1
                    r_ref = self._find_row_unlocked(folder_name, rid)
                    if r_ref is not None:
                        r_ref["active_running"] = False
                        r_ref["oauth2_token"] = res["refresh_token"]
                        r_ref["client_id"] = res.get("client_id") or CLIENT_ID
                        if res.get("recovery_email"):
                            r_ref["recovery_email"] = res["recovery_email"]
                        r_ref["status"] = "OK"
                        r_ref["checked"] = False
                    self._save_unlocked()
                self._add_log(f"✓ {acc_obj.email}", "ok")
            except CancelledError:
                with self._lock:
                    r_ref = self._find_row_unlocked(folder_name, rid)
                    if r_ref is not None:
                        r_ref["active_running"] = False
                        r_ref["status"] = "OK" if str(r_ref.get("oauth2_token") or "").strip() else "Đã dừng"
                    self._save_unlocked()
            except Exception as exc:
                elapsed = int(time.monotonic() - t0)
                msg = str(exc).strip() or type(exc).__name__
                short_st = _short_mail_status_from_error(msg)
                with self._lock:
                    self._done_count += 1
                    self._err_count += 1
                    r_ref = self._find_row_unlocked(folder_name, rid)
                    if r_ref is not None:
                        r_ref["active_running"] = False
                        r_ref["status"] = short_st
                    self._save_unlocked()
                self._add_log(f"✗ {acc_obj.email} — {msg} [{elapsed}s]", "err")
            finally:
                release_slot(slot)

        try:
            with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
                futures = [executor.submit(process_one, it) for it in targets]
                for fut in futures:
                    try:
                        fut.result()
                    except Exception:
                        pass
        finally:
            self._pool.cleanup_all()
            with self._lock:
                for r in (self._state.get("folders") or {}).get(folder_name, []):
                    r["active_running"] = False
                self._running = False
                ok_final, err_final = self._ok_count, self._err_count
                was_stopped = self._cancel_event.is_set()
                self._save_unlocked()
            self._add_log(
                f"— {'Đã dừng' if was_stopped else 'Hoàn thành'} — OK: {ok_final} | Lỗi: {err_final}",
                "summary",
            )

    def fetch_codes(self, row_ids: list[str]) -> dict[str, Any]:
        with self._lock:
            cur = self._state.get("current_folder", "Default")
            rows = (self._state.get("folders") or {}).get(cur, [])
            id_set = set(row_ids or [])
            targets = [dict(r) for r in rows if (not id_set or r.get("row_id") in id_set) and r.get("oauth2_token")]

        if not targets:
            return {"success": False, "error": "Chưa chọn dòng nào đã có OAuth2 Token để lấy Code."}

        results_map: dict[str, dict[str, Any]] = {}

        def _one(item: dict[str, Any]) -> None:
            rid = str(item["row_id"])
            try:
                res = fetch_latest_mail_code_oauth2(
                    str(item.get("oauth2_token") or ""),
                    client_id=str(item.get("client_id") or CLIENT_ID),
                    raw_proxy=str(item.get("proxy") or ""),
                )
                results_map[rid] = {"ok": True, **res}
            except Exception as exc:
                results_map[rid] = {"ok": False, "error": str(exc)}

        with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, len(targets))) as ex:
            list(ex.map(_one, targets))

        single_code = ""
        with self._lock:
            cur_now = self._state.get("current_folder", "Default")
            for r in (self._state.get("folders") or {}).get(cur_now, []):
                rid = str(r.get("row_id") or "")
                if rid not in results_map:
                    continue
                outcome = results_map[rid]
                if outcome.get("ok"):
                    if outcome.get("rotated_token"):
                        r["oauth2_token"] = outcome["rotated_token"]
                    r["last_code_info"] = outcome.get("info", "")
                    code_val = outcome.get("code", "")
                    if code_val:
                        r["last_code"] = code_val
                        r["last_code_date"] = _vn_today_str()
                        single_code = code_val
                        self._add_log(f"📩 {r['email']} → Code: [{code_val}] ({r['last_code_info']})", "code")
                    else:
                        self._add_log(f"• {r['email']}: {r['last_code_info']}", "info")
                else:
                    self._add_log(f"✗ {r['email']} đọc Code lỗi: {outcome.get('error')}", "err")
            self._save_unlocked()

        snap = self.get_snapshot()
        snap["single_code"] = single_code if len(targets) == 1 else ""
        snap["results"] = results_map
        return snap

    def verify_tokens(self, row_ids: list[str]) -> dict[str, Any]:
        with self._lock:
            cur = self._state.get("current_folder", "Default")
            rows = (self._state.get("folders") or {}).get(cur, [])
            id_set = set(row_ids or [])
            targets = [dict(r) for r in rows if (not id_set or r.get("row_id") in id_set) and r.get("oauth2_token")]

        if not targets:
            return {"success": False, "error": "Không có dòng nào có OAuth2 Token để kiểm tra."}

        outcomes: dict[str, tuple[bool, str]] = {}

        def _chk(it: dict[str, Any]) -> None:
            ok, msg = verify_saved_refresh_token(
                str(it.get("oauth2_token") or ""),
                str(it.get("client_id") or CLIENT_ID),
                str(it.get("proxy") or ""),
            )
            outcomes[str(it["row_id"])] = (ok, msg)

        with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, len(targets))) as ex:
            list(ex.map(_chk, targets))

        ok_n, err_n = 0, 0
        with self._lock:
            cur_now = self._state.get("current_folder", "Default")
            for r in (self._state.get("folders") or {}).get(cur_now, []):
                rid = str(r.get("row_id") or "")
                if rid in outcomes:
                    ok, msg = outcomes[rid]
                    r["status"] = "OK" if ok else "Token chết"
                    self._add_log(f"{'✓' if ok else '✗'} {r.get('email')}: {msg}", "ok" if ok else "err")
                    if ok:
                        ok_n += 1
                    else:
                        err_n += 1
            self._save_unlocked()
        self._add_log(f"Kiểm tra OAuth2 Token hoàn tất — Sống: {ok_n} | Lỗi: {err_n}", "summary")
        return self.get_snapshot()

    def get_mailbox_messages(self, row_id: str) -> dict[str, Any]:
        with self._lock:
            cur = self._state.get("current_folder", "Default")
            row = self._find_row_unlocked(cur, row_id)
            if not row or not row.get("oauth2_token"):
                return {"success": False, "error": "Dòng này chưa có OAuth2 Token."}
            snap_row = dict(row)

        msgs, rotated = fetch_recent_messages_oauth2(
            str(snap_row.get("oauth2_token") or ""),
            str(snap_row.get("client_id") or CLIENT_ID),
            str(snap_row.get("proxy") or ""),
            top_n=15,
        )
        if rotated and rotated != snap_row.get("oauth2_token"):
            with self._lock:
                ref = self._find_row_unlocked(self._state.get("current_folder", "Default"), row_id)
                if ref is not None:
                    ref["oauth2_token"] = rotated
                    self._save_unlocked()

        formatted = []
        for m in msgs:
            sender_obj = ((m.get("from") or {}).get("emailAddress") or {})
            sender_name = str(sender_obj.get("name") or "")
            sender_addr = str(sender_obj.get("address") or "")
            raw_body = str((m.get("body") or {}).get("content") or m.get("bodyPreview") or "")
            cleaned = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw_body)
            plain = html.unescape(re.sub(r"<[^>]+>", " ", cleaned))
            plain = re.sub(r"[ \t]+", " ", plain)
            plain = re.sub(r"\n\s*\n+", "\n\n", plain).strip()
            formatted.append(
                {
                    "folder": str(m.get("_folder") or "Inbox"),
                    "age": _format_age(float(m.get("_ts") or 0.0)),
                    "sender": f"{sender_name} <{sender_addr}>".strip(" <>"),
                    "subject": str(m.get("subject") or "(Không tiêu đề)"),
                    "received_at": str(m.get("receivedDateTime") or ""),
                    "body": plain,
                }
            )
        return {"success": True, "email": snap_row["email"], "messages": formatted}


OUTLOOK_WEB_SERVICE = OutlookWebService()
