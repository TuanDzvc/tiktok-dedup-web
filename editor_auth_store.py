"""Self-hosted auth store for Tik Editer Auto Pro & Tik Downloader Pro.

Replaces the quota-restricted shared Supabase auth project with zero external
cost. Accounts live in `editor_auth_users.json` (gitignored) and are synced
between PC and Railway inside the lightweight peer sync snapshot.
"""

from __future__ import annotations

import copy
import csv
import datetime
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
from typing import Any, Dict, List, Tuple

BASE_DIR = Path(__file__).resolve().parent
EDITOR_AUTH_FILE = BASE_DIR / "editor_auth_users.json"

_LOCK = threading.RLock()
_PBKDF2_ITERS = 120_000
_BANNED_STATUSES = {"banned", "locked", "disabled", "inactive", "suspended", "blocked"}
_USERNAME_RE = re.compile(r"^[a-zA-Z0-9._-]{3,64}$")
_LIFETIME_TOKENS = ("vĩnh", "vinh", "lifetime", "2099-12-31", "31/12/2099")


def _vn_today() -> datetime.date:
    return (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=7)).date()


def _now_ts() -> int:
    return int(time.time())


def hash_password(plain: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", plain.encode("utf-8"), bytes.fromhex(salt), _PBKDF2_ITERS)
    return f"pbkdf2_sha256${_PBKDF2_ITERS}${salt}${dk.hex()}"


def verify_password(plain: str, stored: str) -> Tuple[bool, bool]:
    """Return (matched, needs_upgrade_to_pbkdf2)."""
    if not isinstance(plain, str) or not isinstance(stored, str) or not stored:
        return False, False
    if stored.startswith("pbkdf2_sha256$"):
        parts = stored.split("$")
        if len(parts) != 4:
            return False, False
        try:
            iters = int(parts[1])
            salt = bytes.fromhex(parts[2])
            expected_hex = parts[3]
            dk = hashlib.pbkdf2_hmac("sha256", plain.encode("utf-8"), salt, iters)
            return hmac.compare_digest(dk.hex(), expected_hex), False
        except (ValueError, TypeError):
            return False, False
    if stored.startswith(("$2a$", "$2b$", "$2y$")):
        try:
            import bcrypt  # type: ignore
            ok = bool(bcrypt.checkpw(plain.encode("utf-8"), stored.encode("utf-8")))
            return ok, False
        except Exception:
            return False, False
    # Legacy plaintext imported from Supabase users table: upgrade on first login.
    ok = hmac.compare_digest(plain, stored)
    return ok, ok


def _normalize_username(username: Any) -> str:
    return str(username or "").strip().lower()


def _load_unlocked() -> Dict[str, Dict[str, Any]]:
    if not EDITOR_AUTH_FILE.is_file():
        return {}
    try:
        data = json.loads(EDITOR_AUTH_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {
                _normalize_username(k): v
                for k, v in data.items()
                if _normalize_username(k) and isinstance(v, dict)
            }
    except Exception:
        pass
    return {}


def _save_unlocked(users: Dict[str, Dict[str, Any]]) -> None:
    tmp = EDITOR_AUTH_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(users, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, EDITOR_AUTH_FILE)


def _is_banned(rec: Dict[str, Any]) -> bool:
    st = str(rec.get("status") or "active").strip().lower()
    return st in _BANNED_STATUSES


def _parse_date_any(value: str) -> datetime.date | None:
    s = str(value or "").strip()
    if not s:
        return None
    m_dmy = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})", s)
    if m_dmy:
        try:
            return datetime.date(int(m_dmy.group(3)), int(m_dmy.group(2)), int(m_dmy.group(1)))
        except ValueError:
            return None
    m_ymd = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m_ymd:
        try:
            return datetime.date(int(m_ymd.group(1)), int(m_ymd.group(2)), int(m_ymd.group(3)))
        except ValueError:
            return None
    return None


def _is_expired(rec: Dict[str, Any]) -> bool:
    exp = str(rec.get("expiry") or "").strip()
    plan = str(rec.get("expiry_plan") or "").strip()
    joined = f"{exp} {plan}".lower()
    if not joined.strip():
        return False
    if any(tok in joined for tok in _LIFETIME_TOKENS):
        return False
    dt = _parse_date_any(exp) or _parse_date_any(plan)
    if dt is None:
        return False
    return _vn_today() > dt


def _check_and_bind_hwid(rec: Dict[str, Any], hwid: str) -> Tuple[bool, bool, str]:
    """Return (allowed, modified, error_msg)."""
    clean_hwid = str(hwid or "").strip()
    if not clean_hwid:
        return True, False, ""
    hwids = [str(x).strip() for x in (rec.get("hwids") or []) if str(x).strip()]
    max_devs = int(rec.get("max_devices") or 0)
    if any(x.casefold() == clean_hwid.casefold() for x in hwids):
        return True, False, ""
    if max_devs > 0 and len(hwids) >= max_devs:
        return False, False, "Tài khoản đã vượt giới hạn thiết bị"
    hwids.append(clean_hwid)
    rec["hwids"] = hwids
    return True, True, ""


def _editor_success_payload(rec: Dict[str, Any], session_token: str, session_scope: str) -> Dict[str, Any]:
    return {
        "status": "success",
        "id": rec.get("id", ""),
        "user_id": rec.get("id", ""),
        "username": rec.get("username", ""),
        "name": rec.get("name") or rec.get("username", ""),
        "expiry": rec.get("expiry") or "Vĩnh Viễn ♾",
        "expiry_plan": rec.get("expiry_plan") or "",
        "vip": rec.get("vip") or "VIP 2",
        "session_token": session_token,
        "session_scope": session_scope,
    }


def _downloader_success_payload(rec: Dict[str, Any], session_token: str, session_scope: str) -> Dict[str, Any]:
    return {
        "status": "success",
        "id": rec.get("id", ""),
        "user_id": rec.get("id", ""),
        "username": rec.get("username", ""),
        "name": rec.get("name") or rec.get("username", ""),
        "expiry": "Vĩnh viễn",
        "expiry_plan": "Miễn phí",
        "vip": "Miễn phí",
        "session_token": session_token,
        "session_scope": session_scope,
    }


def handle_rpc(function_name: str, payload: Dict[str, Any]) -> Tuple[Dict[str, Any], bool]:
    """Dispatch an editor/downloader auth RPC call. Returns (response_dict, state_changed)."""
    fn = str(function_name or "").strip()
    data = payload if isinstance(payload, dict) else {}
    now = _now_ts()

    with _LOCK:
        users = _load_unlocked()

        if fn in ("editor_login_session", "editor_login", "downloader_login_session", "downloader_login"):
            uname = _normalize_username(data.get("p_username") or data.get("username"))
            password = str(data.get("p_password") or data.get("password") or "")
            hwid = str(data.get("p_hwid") or data.get("hwid") or "").strip()
            tok = str(data.get("p_session_token") or data.get("session_token") or "").strip() or uuid.uuid4().hex
            is_downloader = fn.startswith("downloader_")
            is_session = fn.endswith("_session")

            if not uname or not password:
                return {"status": "error", "message": "Vui lòng nhập đầy đủ tài khoản và mật khẩu!"}, False
            rec = users.get(uname)
            if not rec:
                return {"status": "error", "message": "Sai tài khoản hoặc mật khẩu!"}, False
            matched, needs_upgrade = verify_password(password, str(rec.get("password_hash") or ""))
            if not matched:
                return {"status": "error", "message": "Sai tài khoản hoặc mật khẩu!"}, False
            if _is_banned(rec):
                return {"status": "error", "message": "Tài khoản đã bị khóa hoặc tạm ngừng."}, False
            if not is_downloader and _is_expired(rec):
                return {"status": "error", "message": "Tài khoản đã hết hạn sử dụng!"}, False

            allowed, hwid_changed, hwid_err = _check_and_bind_hwid(rec, hwid)
            if not allowed:
                return {"status": "error", "message": hwid_err}, False

            changed = False
            if needs_upgrade:
                rec["password_hash"] = hash_password(password)
                changed = True
            if hwid_changed:
                changed = True
            if is_session:
                if is_downloader:
                    rec["downloader_session_token"] = tok
                    rec["downloader_session_hwid"] = hwid
                else:
                    rec["active_session_token"] = tok
                    rec["active_session_hwid"] = hwid
                changed = True
            rec["last_seen"] = now
            if changed:
                rec["updated_at"] = now
                users[uname] = rec
                _save_unlocked(users)

            if is_downloader:
                return _downloader_success_payload(
                    rec, tok if is_session else "", "downloader" if is_session else "downloader_legacy_no_session"
                ), changed
            return _editor_success_payload(
                rec, tok if is_session else "", "editor" if is_session else "editor_companion"
            ), changed

        if fn in ("editor_session_check", "downloader_session_check"):
            uname = _normalize_username(data.get("p_username") or data.get("username"))
            tok = str(data.get("p_session_token") or data.get("session_token") or "").strip()
            is_downloader = fn.startswith("downloader_")
            rec = users.get(uname)
            if not rec:
                return {"status": "error", "message": "Tài khoản không tồn tại!"}, False
            if _is_banned(rec):
                return {"status": "error", "message": "Tài khoản đã bị khóa hoặc tạm ngừng."}, False
            if not is_downloader and _is_expired(rec):
                return {"status": "error", "message": "Tài khoản đã hết hạn sử dụng!"}, False
            active_tok = str(
                rec.get("downloader_session_token" if is_downloader else "active_session_token") or ""
            ).strip()
            if active_tok and tok and not hmac.compare_digest(active_tok, tok):
                return {"status": "error", "message": "Tài khoản đã đăng nhập trên thiết bị khác!"}, False
            # Read-only heartbeat: do not trigger peer sync storms every 10s.
            return {
                "status": "success",
                "server_time": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            }, False

        if fn in ("editor_register", "downloader_register"):
            name = str(data.get("p_name") or data.get("name") or "").strip()
            raw_user = str(data.get("p_username") or data.get("username") or "").strip()
            uname = _normalize_username(raw_user)
            password = str(data.get("p_password") or data.get("password") or "")
            hwid = str(data.get("p_hwid") or data.get("hwid") or "").strip()
            is_downloader = fn.startswith("downloader_")

            if not _USERNAME_RE.match(uname):
                return {"status": "error", "message": "Tài khoản phải từ 3–64 ký tự (chữ, số, ., _, -)."}, False
            if len(password) < 4:
                return {"status": "error", "message": "Mật khẩu phải có ít nhất 4 ký tự!"}, False
            if uname in users:
                return {"status": "error", "message": "Tài khoản đã tồn tại!"}, False

            trial_exp = (_vn_today() + datetime.timedelta(days=1)).strftime("%d/%m/%Y")
            rec = {
                "id": str(uuid.uuid4()),
                "username": uname,
                "name": name or raw_user or uname,
                "password_hash": hash_password(password),
                "vip": "Miễn phí" if is_downloader else "VIP 2",
                "expiry": "Vĩnh viễn" if is_downloader else trial_exp,
                "expiry_plan": "Miễn phí" if is_downloader else "Dùng thử 1 ngày",
                "status": "active",
                "max_devices": 1,
                "hwids": [hwid] if hwid else [],
                "active_session_token": "",
                "active_session_hwid": "",
                "downloader_session_token": "",
                "downloader_session_hwid": "",
                "email": "",
                "created_at": now,
                "updated_at": now,
                "last_seen": now,
            }
            users[uname] = rec
            _save_unlocked(users)
            if is_downloader:
                return {**_downloader_success_payload(rec, "", "downloader"), "message": "Đăng ký thành công!"}, True
            return {**_editor_success_payload(rec, "", "editor"), "message": "Đăng ký thành công!"}, True

    return {"status": "error", "message": f"RPC không được hỗ trợ: {fn}"}, False


def upsert_user(entry: Dict[str, Any]) -> Dict[str, Any]:
    """Create or update an auth account safely."""
    uname = _normalize_username(entry.get("username"))
    if not uname:
        raise ValueError("Thiếu username")
    now = _now_ts()
    with _LOCK:
        users = _load_unlocked()
        cur = copy.deepcopy(users.get(uname) or {})
        pw_plain = entry.get("password")
        pw_hash = entry.get("password_hash")
        if pw_plain:
            final_hash = hash_password(str(pw_plain))
        elif pw_hash:
            final_hash = str(pw_hash)
        else:
            final_hash = str(cur.get("password_hash") or "")
        if not final_hash:
            raise ValueError(f"Thiếu mật khẩu cho tài khoản {uname}")

        hwids_in = entry.get("hwids")
        if isinstance(hwids_in, str):
            hwids_in = [x.strip() for x in re.split(r"[,;\s]+", hwids_in) if x.strip()]
        merged_hwids = list(cur.get("hwids") or [])
        if isinstance(hwids_in, list):
            for h in hwids_in:
                hs = str(h or "").strip()
                if hs and not any(x.casefold() == hs.casefold() for x in merged_hwids):
                    merged_hwids.append(hs)
        single_hwid = str(entry.get("hwid") or "").strip()
        if single_hwid and not any(x.casefold() == single_hwid.casefold() for x in merged_hwids):
            merged_hwids.append(single_hwid)

        rec = {
            "id": str(entry.get("id") or cur.get("id") or uuid.uuid4()),
            "username": uname,
            "name": str(entry.get("name") or cur.get("name") or uname),
            "password_hash": final_hash,
            "vip": str(entry.get("vip") or entry.get("vip_editor") or cur.get("vip") or "VIP 2"),
            "expiry": str(entry.get("expiry") if entry.get("expiry") is not None else (cur.get("expiry") or "")),
            "expiry_plan": str(
                entry.get("expiry_plan") or entry.get("plan_editor") or entry.get("plan")
                if (entry.get("expiry_plan") is not None or entry.get("plan_editor") is not None or entry.get("plan") is not None)
                else (cur.get("expiry_plan") or "")
            ),
            "status": str(entry.get("status") or cur.get("status") or "active").strip().lower(),
            "max_devices": int(entry.get("max_devices") if entry.get("max_devices") is not None else (cur.get("max_devices") if cur.get("max_devices") is not None else 1)),
            "hwids": merged_hwids,
            "active_session_token": str(cur.get("active_session_token") or ""),
            "active_session_hwid": str(cur.get("active_session_hwid") or ""),
            "downloader_session_token": str(cur.get("downloader_session_token") or ""),
            "downloader_session_hwid": str(cur.get("downloader_session_hwid") or ""),
            "email": str(entry.get("email") if entry.get("email") is not None else (cur.get("email") or "")),
            "created_at": int(cur.get("created_at") or entry.get("created_at") or now),
            "updated_at": now,
            "last_seen": int(cur.get("last_seen") or 0),
        }
        users[uname] = rec
        _save_unlocked(users)
        return {k: v for k, v in rec.items() if k != "password_hash"}


def list_users_public() -> List[Dict[str, Any]]:
    with _LOCK:
        users = _load_unlocked()
        out = []
        for uname in sorted(users.keys()):
            rec = users[uname]
            out.append({k: v for k, v in rec.items() if k != "password_hash"})
        return out


def export_users_for_sync() -> Dict[str, Dict[str, Any]]:
    with _LOCK:
        return copy.deepcopy(_load_unlocked())


def merge_users_from_sync(remote_users: Any) -> bool:
    if not isinstance(remote_users, dict) or not remote_users:
        return False
    with _LOCK:
        local = _load_unlocked()
        changed = False
        for raw_k, ru in remote_users.items():
            uname = _normalize_username(raw_k)
            if not uname or not isinstance(ru, dict):
                continue
            lu = local.get(uname)
            if not isinstance(lu, dict):
                local[uname] = copy.deepcopy(ru)
                changed = True
                continue
            l_ts = int(lu.get("updated_at") or lu.get("created_at") or 0)
            r_ts = int(ru.get("updated_at") or ru.get("created_at") or 0)
            if r_ts > l_ts:
                picked = copy.deepcopy(ru)
                merged_hwids = list(lu.get("hwids") or [])
                for h in (ru.get("hwids") or []):
                    hs = str(h or "").strip()
                    if hs and not any(x.casefold() == hs.casefold() for x in merged_hwids):
                        merged_hwids.append(hs)
                picked["hwids"] = merged_hwids
                local[uname] = picked
                changed = True
            else:
                merged_hwids = list(lu.get("hwids") or [])
                added_h = False
                for h in (ru.get("hwids") or []):
                    hs = str(h or "").strip()
                    if hs and not any(x.casefold() == hs.casefold() for x in merged_hwids):
                        merged_hwids.append(hs)
                        added_h = True
                if added_h:
                    lu["hwids"] = merged_hwids
                    local[uname] = lu
                    changed = True
        if changed:
            _save_unlocked(local)
        return changed


def _clean_csv_val(value: Any) -> str:
    s = str(value if value is not None else "").strip()
    return "" if s.upper() == "NULL" else s


def _normalize_expiry_dmy(raw_val: str) -> str:
    s = _clean_csv_val(raw_val)
    if not s:
        return ""
    if any(tok in s.lower() for tok in _LIFETIME_TOKENS):
        return s
    m_ymd = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m_ymd:
        return f"{int(m_ymd.group(3)):02d}/{int(m_ymd.group(2)):02d}/{int(m_ymd.group(1)):04d}"
    return s


def import_supabase_users_file(file_path: str | Path) -> Dict[str, Any]:
    """Import exported Supabase `users` table (CSV or JSON) into editor_auth_users.json."""
    p = Path(file_path)
    if not p.is_file():
        raise FileNotFoundError(f"Không tìm thấy file: {p}")
    rows: List[Dict[str, Any]] = []
    if p.suffix.lower() == ".json":
        parsed = json.loads(p.read_text(encoding="utf-8-sig"))
        if isinstance(parsed, list):
            rows = [r for r in parsed if isinstance(r, dict)]
        elif isinstance(parsed, dict) and isinstance(parsed.get("users"), list):
            rows = [r for r in parsed["users"] if isinstance(r, dict)]
        elif isinstance(parsed, dict):
            rows = [r for r in parsed.values() if isinstance(r, dict)]
    else:
        with p.open("r", encoding="utf-8-sig", newline="") as fh:
            reader = csv.DictReader(fh)
            rows = [dict(r) for r in reader if isinstance(r, dict)]

    imported = 0
    skipped = 0
    errors: List[str] = []
    for row in rows:
        uname = _normalize_username(_clean_csv_val(row.get("username") or row.get("user")))
        if not uname:
            skipped += 1
            continue
        pw_plain = _clean_csv_val(row.get("password"))
        pw_hash = _clean_csv_val(row.get("password_hash"))
        if not pw_plain and not pw_hash:
            skipped += 1
            continue
        try:
            st_raw = (_clean_csv_val(row.get("status_editor")) or _clean_csv_val(row.get("status")) or "active").lower()
            status_norm = "active" if any(k in st_raw for k in ("kích hoạt", "kich hoat", "active")) else "inactive"
            if uname == "tuandzvc":
                expiry_norm = "Vĩnh Viễn ♾"
                plan_norm = "Vĩnh Viễn"
                status_norm = "active"
            else:
                exp_raw = _clean_csv_val(row.get("expiry_editor")) or _clean_csv_val(row.get("expiry"))
                expiry_norm = _normalize_expiry_dmy(exp_raw)
                plan_norm = _clean_csv_val(row.get("plan_editor")) or _clean_csv_val(row.get("expiry_plan")) or _clean_csv_val(row.get("plan"))

            hwid_val = _clean_csv_val(row.get("hwid_editor")) or _clean_csv_val(row.get("hwid"))
            email_val = _clean_csv_val(row.get("verification_email")) or _clean_csv_val(row.get("email"))
            entry: Dict[str, Any] = {
                "id": _clean_csv_val(row.get("id")),
                "username": uname,
                "name": _clean_csv_val(row.get("name")) or uname,
                "vip": _clean_csv_val(row.get("vip_editor")) or _clean_csv_val(row.get("vip")) or "VIP 1",
                "expiry": expiry_norm,
                "expiry_plan": plan_norm,
                "status": status_norm,
                "hwid": hwid_val,
                "hwids": _clean_csv_val(row.get("hwids")),
                "email": email_val,
                "max_devices": 0,
            }
            if pw_plain and not pw_plain.startswith(("pbkdf2_sha256$", "$2a$", "$2b$", "$2y$")):
                entry["password"] = pw_plain
            elif pw_hash:
                entry["password_hash"] = pw_hash
            else:
                entry["password_hash"] = pw_plain
            upsert_user(entry)
            imported += 1
        except Exception as exc:
            errors.append(f"{uname}: {exc}")
    return {"imported": imported, "skipped": skipped, "errors": errors[:20]}
