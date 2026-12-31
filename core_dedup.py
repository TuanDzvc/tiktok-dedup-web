# -*- coding: utf-8 -*-
"""
Core Logic - Tích hợp phân tích trùng lặp, án phạt & FYP từ TikTok Tool & Studio API.
Tích hợp đồng bộ ConfigStore, TikTok Studio Cookie, Passport API & giải mã UID Snowflake.
"""

import os
import sys
import re
import time
import json
import random
import string
import urllib.parse
import datetime
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Dict, Any, List, Optional, Tuple, Union

import requests
from account_country_evidence import country_evidence, public_profile_country, borrowed_profile_country, valid_country
from euler_country import client as euler_country_client
from pathlib import Path

# Cố gắng import các hàm trích xuất chuyên sâu & bảo mật từ tool (khi chạy local)
ConfigStore = None
unprotect_secret = None
api_get_post_list = None
sync_items_penalty_data = None
get_profile_crp_status = None

try:
    tool_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    if tool_dir not in sys.path:
        sys.path.insert(0, tool_dir)
    desktop_dir = os.path.join(tool_dir, "tiktok_uploader_desktop")
    if os.path.exists(desktop_dir) and desktop_dir not in sys.path:
        sys.path.insert(0, desktop_dir)

    try:
        from tiktok_uploader_desktop.main import ConfigStore, unprotect_secret
    except Exception:
        try:
            from main import ConfigStore, unprotect_secret
        except Exception:
            pass

    try:
        from tiktok_info_checker_gui import (
            api_get_post_list,
            sync_items_penalty_data,
            get_profile_crp_status
        )
    except Exception:
        pass
except Exception:
    pass

def _parse_cookie_dict(cookie_str: str) -> dict:
    """Parse cookie string thành dict - hỗ trợ cả format text và JSON array."""
    d = {}
    if not cookie_str:
        return d
    cookie_str = str(cookie_str).strip()
    if cookie_str.startswith("["):
        try:
            arr = json.loads(cookie_str)
            for item in arr:
                if isinstance(item, dict) and "name" in item:
                    d[item["name"]] = item.get("value", "")
            return d
        except Exception:
            pass
    for part in cookie_str.split(";"):
        part = part.strip()
        if "=" in part:
            k, v = part.split("=", 1)
            d[k.strip()] = v.strip()
    return d

def _cookie_to_header_str(cookie_str: str) -> str:
    """Chuyển cookie thành chuỗi header Cookie: key=value; ..."""
    if not cookie_str:
        return ""
    s = str(cookie_str).strip()
    if s.startswith("["):
        try:
            arr = json.loads(s)
            parts = []
            for item in arr:
                if isinstance(item, dict) and "name" in item:
                    parts.append(f"{item['name']}={item.get('value', '')}")
            return "; ".join(parts)
        except Exception:
            pass
    return s

def _normalize_penalty_id(raw_id) -> str:
    if raw_id is None:
        return ""
    s = str(raw_id).strip()
    return "" if s in ("", "0", "None", "null") else s

def _build_requests_proxies(proxy: str = "") -> Optional[Dict[str, str]]:
    """Chuẩn hóa chuỗi proxy sang socks5h/http cho thư viện requests và bỏ qua proxy đã chết."""
    if not proxy:
        return None
    p_c = proxy.strip()
    if not p_c or p_c in _DEAD_PROXIES:
        return None
    if p_c.startswith("socks5://"):
        p_c = "socks5h://" + p_c[len("socks5://"):]
    elif not p_c.startswith(("http://", "https://", "socks5h://")):
        p_c = f"http://{p_c}"
    return {"http": p_c, "https": p_c}


_EN_PENALTY_TITLE_VI_NATIVE = {
    "community guidelines": "Nguyên tắc Cộng đồng",
    "unoriginal content and intellectual property rights": "Nội dung không phải nguyên tác và quyền sở hữu trí tuệ",
    "unoriginal, low-quality, and qr code content": "Nội dung không nguyên bản, chất lượng thấp hoặc chứa mã QR",
    "low-quality content": "Nội dung chất lượng thấp",
    "fake engagement": "Hành vi lừa dối và tương tác giả",
    "deceptive behavior": "Hành vi lừa dối và tương tác giả",
    "spam and deceptive behavior": "Hành vi lừa dối và tương tác giả",
    "sensitive and mature themes": "Chủ đề nhạy cảm và người lớn",
    "dangerous activities and challenges": "Hoạt động và thử thách nguy hiểm",
    "shocking and graphic content": "Nội dung gây sốc và phản cảm",
    "misinformation": "Thông tin sai lệch",
    "regulated goods and commercial activities": "Hàng hóa bị quản lý và hoạt động thương mại",
    "harassment and bullying": "Quấy rối và bắt nạt",
    "hateful behavior": "Hành vi gây thù ghét",
    "violent and hateful organizations and individuals": "Tổ chức và cá nhân bạo lực, thù ghét",
    "suicide and self-harm": "Tự tử và tự làm hại bản thân",
    "mental and behavioral health": "Sức khỏe tâm thần và hành vi",
    "youth safety and well-being": "An toàn và phúc lợi thanh thiếu niên",
    "privacy and security": "Quyền riêng tư và bảo mật",
    "civic and election integrity": "Tính toàn vẹn dân sự và bầu cử",
}

_EXACT_REASON_CODE_MAP_NATIVE = {
    "121": "Nội dung không phải nguyên tác và quyền sở hữu trí tuệ (Mã 121 · Không đủ điều kiện FYP)",
    "999": "Nguyên tắc Cộng đồng (Mã 999 · Không đủ điều kiện FYP)",
    "9": "Không đủ điều kiện xuất hiện trên bảng tin Cho bạn (Mã 09 · Hạn chế FYP)",
    "10": "Nội dung phản cảm / Giật gân (Mã 10 · Không đủ điều kiện FYP)",
    "11": "Hành vi lừa dối và tương tác giả (Mã 11 · Không đủ điều kiện FYP)",
    "12": "Spam và thao túng hệ thống (Mã 12 · Không đủ điều kiện FYP)",
    "13": "Nội dung không nguyên bản / Trùng lặp (Mã 13 · Không đủ điều kiện FYP)",
}


def _format_penalty_reason_details_native(penalties: list, reason_codes: list = None, appeal_status: int = 0) -> Tuple[str, List[Dict[str, str]]]:
    """Trích xuất & chuẩn hóa lý do án phạt tiếng Việt khớp app TikTok trên điện thoại."""
    reason_info_list: List[Dict[str, str]] = []
    seen_info = set()
    collected_codes: List[str] = []
    seen_codes = set()

    for raw_c in (reason_codes or []):
        c_str = str(raw_c or "").strip()
        if c_str and c_str not in seen_codes:
            seen_codes.add(c_str)
            collected_codes.append(c_str)

    for pen in (penalties or []):
        if not isinstance(pen, dict):
            continue
        for raw_c in (pen.get("reason_codes") or pen.get("reasonCodes") or []):
            c_str = str(raw_c or "").strip()
            if c_str and c_str not in seen_codes:
                seen_codes.add(c_str)
                collected_codes.append(c_str)
        for pr in (pen.get("penalty_reason_info_list") or []):
            if not isinstance(pr, dict):
                continue
            code = str(pr.get("code") or "").strip()
            title = str(pr.get("title") or "").strip()
            content = str(pr.get("content") or "").strip()
            if title:
                title = _EN_PENALTY_TITLE_VI_NATIVE.get(title.lower(), title)
            key = (code, title, content)
            if (code or title or content) and key not in seen_info:
                seen_info.add(key)
                reason_info_list.append({
                    "code": code,
                    "title": title,
                    "content": content,
                })

    formatted_parts: List[str] = []
    seen_parts = set()
    for info in reason_info_list:
        code = info.get("code", "")
        title = info.get("title", "")
        if not title:
            continue
        part = f"{title} (Mã {code} · Không đủ điều kiện FYP)" if code else f"{title} (Không đủ điều kiện FYP)"
        if part not in seen_parts:
            seen_parts.add(part)
            formatted_parts.append(part)

    if not formatted_parts and collected_codes:
        for c_str in collected_codes:
            part = _EXACT_REASON_CODE_MAP_NATIVE.get(c_str) or f"Vi phạm chính sách kiểm duyệt (Mã {c_str} · Không đủ điều kiện FYP)"
            if part not in seen_parts:
                seen_parts.add(part)
                formatted_parts.append(part)

    result = " | ".join(formatted_parts)
    if not result:
        for info in reason_info_list:
            content = info.get("content", "")
            if content:
                result = content[:160]
                break

    if result and appeal_status == 4 and "(kháng xịt)" not in result.lower():
        result += " (Kháng xịt)"

    return result, reason_info_list


def api_get_penalty_details_native(cookie_str: str, ua: str = "", proxy: str = "", vid: str = "", create_time: int = 0, region: str = "") -> dict:
    """Lấy chi tiết biên bản xử phạt kiểm duyệt video (getPenaltyDetails) từ TikTok Moderation API."""
    if not vid:
        return {"success": False}
    session = requests.Session()
    proxies = _build_requests_proxies(proxy)

    hosts = [
        "https://www.tiktok.com",
        "https://api16-normal-useast8.tiktokv.us",
        "https://api16-normal-no1a.tiktokv.eu"
    ]
    headers = {
        "User-Agent": ua or DEFAULT_UA,
        "Cookie": _cookie_to_header_str(cookie_str),
        "Referer": "https://www.tiktok.com/tiktokstudio/content",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
        "Origin": "https://www.tiktok.com"
    }

    vid_clean = str(vid).strip()
    ct_val = int(create_time or 0)
    if ct_val <= 0:
        if vid_clean.isdigit():
            try:
                ct_val = int(vid_clean) >> 32
            except Exception:
                ct_val = 0
    if ct_val <= 0:
        ct_val = int(time.time())

    params = {"vid": vid_clean, "createTime": ct_val, "app_language": "vi"}
    for host in hosts:
        url = f"{host}/mod/v1/getPenaltyDetails/"
        try:
            try:
                res = session.get(url, headers=headers, params=params, proxies=proxies, timeout=6 if proxies else 8)
            except Exception:
                if proxies:
                    res = session.get(url, headers=headers, params=params, proxies=None, timeout=8)
                else:
                    raise
            if res.status_code == 200 and res.content:
                d = res.json()
                sc = d.get("status_code", d.get("statusCode", 0))
                if sc == 8:
                    continue
                if sc not in (0, None):
                    continue
                penalties = d.get("penalties") or []
                first_pen = penalties[0] if penalties and isinstance(penalties[0], dict) else {}
                app_st = None
                for cand in (
                    d.get("appeal_status"),
                    d.get("appealStatus"),
                    first_pen.get("appeal_status"),
                    first_pen.get("appealStatus"),
                ):
                    if cand is not None:
                        app_st = cand
                        break
                try:
                    app_st_int = int(app_st) if app_st is not None else 0
                except Exception:
                    app_st_int = 0
                active_pen = bool(penalties or d.get("hasPenalty") or d.get("has_penalty"))
                is_restored = (not active_pen) and ((app_st_int == 1) or bool(d.get("isRestored") or d.get("is_restored")))
                has_pen = active_pen and not is_restored

                rc_list: List[str] = []
                seen_rc = set()
                for raw_rc in (d.get("reasonCodes") or d.get("reason_codes") or []):
                    s_rc = str(raw_rc or "").strip()
                    if s_rc and s_rc not in seen_rc:
                        seen_rc.add(s_rc)
                        rc_list.append(s_rc)
                for pen in penalties:
                    if not isinstance(pen, dict):
                        continue
                    for raw_rc in (pen.get("reason_codes") or pen.get("reasonCodes") or []):
                        s_rc = str(raw_rc or "").strip()
                        if s_rc and s_rc not in seen_rc:
                            seen_rc.add(s_rc)
                            rc_list.append(s_rc)

                top_det = ""
                reason_info_list: List[Dict[str, str]] = []
                if has_pen:
                    top_det, reason_info_list = _format_penalty_reason_details_native(penalties, rc_list, app_st_int)
                    if not top_det:
                        raw_detail = d.get("penalty_detail") or first_pen.get("penalty_detail") or first_pen.get("description") or ""
                        if isinstance(raw_detail, str) and raw_detail.strip():
                            top_det = raw_detail.strip()
                        if app_st_int == 4 and top_det and "(kháng xịt)" not in top_det.lower():
                            top_det += " (Kháng xịt)"
                elif is_restored:
                    top_det = "Đã gỡ án phạt (Kháng về thành công)"

                return {
                    "success": True,
                    "hasPenalty": has_pen,
                    "isRestored": is_restored,
                    "appealStatus": (app_st_int if active_pen else (1 if is_restored else 0)),
                    "reasonCodes": rc_list,
                    "penalty_reason_info_list": reason_info_list,
                    "penalties": penalties,
                    "top_penalty_details": top_det or ("Có án phạt vi phạm kiểm duyệt (Hạn chế FYP)" if has_pen else "")
                }
        except Exception:
            pass
    return {"success": False}

def sync_items_penalty_data_native(pen_items: list, cookie_str: str, ua: str = "", proxy: str = "", region: str = "US"):
    """Quét đồng bộ nhanh án phạt & hạn chế FYP cho danh sách video."""
    if not cookie_str or not pen_items:
        return
    def _sync_one(p):
        vid = str(p.get("aweme_id") or p.get("item_id") or p.get("vid") or p.get("id") or "").strip()
        if not vid:
            return
        try:
            c_time = int(p.get("create_time", 0) or p.get("post_time", 0) or p.get("video_posted_date", 0) or 0)
            p_res = api_get_penalty_details_native(cookie_str, ua, proxy, vid, c_time, region)
            if p_res.get("success"):
                app_st = int(p_res.get("appealStatus") or 0)
                p["appeal_status"] = app_st
                if p_res.get("isRestored"):
                    p["is_restored"] = True
                    p["appeal_status"] = 1
                    p["penalty_details"] = "Đã gỡ án phạt (Kháng về thành công)"
                has_pen = bool(p_res.get("hasPenalty"))
                if has_pen:
                    p["has_penalty"] = True
                    p["penalty_flag"] = True
                    p["is_fyp_restricted"] = True
                    p["shadow"] = True
                    p["shadowban"] = True
                    rc_list = [str(x).strip() for x in (p_res.get("reasonCodes") or []) if str(x).strip()]
                    rc_set = set(rc_list)
                    p["reason_codes"] = rc_list
                    p["penalty_reason_info_list"] = p_res.get("penalty_reason_info_list") or []
                    top_d = str(p_res.get("top_penalty_details") or "").strip() or "Hạn chế xuất hiện trên bảng tin Cho bạn"
                    p["penalty_details"] = top_d
                    p["shadowReason"] = top_d
                    if "13" in rc_set:
                        p["is_dup"] = True
        except Exception:
            pass

    from requests.adapters import HTTPAdapter
    sess_pen = requests.Session()
    sess_pen.mount("https://", HTTPAdapter(pool_connections=25, pool_maxsize=25))
    sess_pen.mount("http://", HTTPAdapter(pool_connections=25, pool_maxsize=25))
    with ThreadPoolExecutor(max_workers=min(24, len(pen_items))) as executor:
        list(executor.map(_sync_one, pen_items))

def _classify_crp_notice(it: dict) -> Tuple[List[str], int, int]:
    """Phân loại thông báo CRP từ /api/notice/multi/ (group=62) sang (video_ids, appeal_status, create_time)."""
    if not isinstance(it, dict):
        return [], 0, 0
    tid = str(it.get("template_id") or "").strip()
    tn = it.get("template_notice") if isinstance(it.get("template_notice"), dict) else {}
    notice = tn.get("notice") if isinstance(tn.get("notice"), dict) else {}
    tcm = it.get("tcm_notice") if isinstance(it.get("tcm_notice"), dict) else {}
    txt = it.get("text") if isinstance(it.get("text"), dict) else {}
    schema = str(
        tn.get("schema_url")
        or notice.get("schema_url")
        or tcm.get("schema_url")
        or txt.get("schema_url")
        or ""
    )
    raw_title = notice.get("title") or tcm.get("title") or txt.get("title") or ""
    if isinstance(raw_title, dict):
        title = str(raw_title.get("title") or "")
    else:
        title = str(raw_title or "")
    content = str(notice.get("content") or tcm.get("content") or txt.get("content") or "")

    is_crp_item_notice = (
        tid in ("Tpl_TikTok_7331", "Tpl_TikTok_7335", "Tpl_TikTok_7348", "Tpl_TikTok_8598", "Tpl_TikTok_8599")
        or "tiktok_creator_crp_item_moderation" in schema
        or "tiktok_crp_video_detail_lynx" in schema
        or "/creator-incentive/video-revenue/" in schema
    )
    if not is_crp_item_notice:
        return [], 0, 0

    vids: List[str] = []
    for cand_v in re.findall(r"(?:item_id|vid|video_id)=(\d{10,})", schema) + re.findall(r"/video-revenue/(\d{10,})", schema):
        if cand_v not in vids:
            vids.append(cand_v)
    if not vids:
        return [], 0, 0

    ct = int(it.get("create_time") or 0)
    t_low = title.lower()
    c_low = content.lower()
    # 4 = Kháng xịt, 1 = Kháng về, 0 = Chưa kháng (bị loại)
    if tid in ("Tpl_TikTok_7335", "Tpl_TikTok_8599") or "not approved" in t_low or "không được phê duyệt" in t_low:
        st = 4
    elif tid == "Tpl_TikTok_7331" or (
        ("approved" in t_low or "phê duyệt" in t_low)
        and ("reward" in c_low or "phần thưởng" in c_low or "payout" in c_low or "thanh toán" in c_low)
    ):
        st = 1
    elif tid in ("Tpl_TikTok_7348", "Tpl_TikTok_8598"):
        st = 0
    else:
        return [], 0, 0
    return vids, st, ct


def _fetch_crp_notice_appeals(
    sess: requests.Session,
    ck_header: str,
    ua_val: str,
    proxies: Optional[Dict[str, str]],
    start_max_time: int = 0,
    start_min_time: int = 0,
    max_pages: int = 1,
    target_vids: Optional[set] = None,
    stop_below_ts: int = 0,
) -> Dict[str, Any]:
    """Đọc lịch sử thông báo CRP (group=62, is_mark_read=0) để lấy trạng thái Kháng xịt / Kháng về theo video."""
    notice_map: Dict[str, Tuple[int, int]] = {}
    has_more = False
    next_max_time = int(start_max_time or 0)
    next_min_time = int(start_min_time or 0)
    oldest_ct = 0

    hdrs = {
        "User-Agent": ua_val,
        "Cookie": ck_header,
        "Referer": "https://www.tiktok.com/",
        "Accept": "application/json, text/plain, */*",
    }
    pending_vids = set(target_vids or ())

    for _pg in range(max_pages):
        g_obj: Dict[str, Any] = {"count": 50, "is_mark_read": 0, "group": 62}
        if next_max_time > 0:
            g_obj["max_time"] = next_max_time
            g_obj["min_time"] = next_min_time
        req_params = {
            "aid": "1988",
            "app_language": "en",
            "group_list": json.dumps([g_obj]),
        }
        try:
            try:
                resp = sess.get(
                    "https://www.tiktok.com/api/notice/multi/",
                    params=req_params,
                    headers=hdrs,
                    proxies=proxies,
                    timeout=6 if proxies else 8,
                )
            except Exception:
                if proxies:
                    resp = sess.get(
                        "https://www.tiktok.com/api/notice/multi/",
                        params=req_params,
                        headers=hdrs,
                        proxies=None,
                        timeout=8,
                    )
                else:
                    raise
            if resp.status_code != 200 or not resp.content:
                break
            j = resp.json()
            ng = (j.get("notice_lists") or [{}])[0]
            nl = ng.get("notice_list") or []
            has_more = bool(ng.get("has_more"))
            for item in nl:
                item_ct = int(item.get("create_time") or 0)
                if item_ct > 0 and (oldest_ct == 0 or item_ct < oldest_ct):
                    oldest_ct = item_ct
                vids, st, ct = _classify_crp_notice(item)
                for v in vids:
                    prev = notice_map.get(v)
                    if prev is None or ct > prev[1] or (ct == prev[1] and st > prev[0]):
                        notice_map[v] = (st, ct)
                        if st in (1, 4) and v in pending_vids:
                            pending_vids.discard(v)

            if not nl or not has_more:
                break
            next_max_time = int(ng.get("max_time") or oldest_ct or 0)
            next_min_time = int(ng.get("min_time") or next_min_time or 0)
            if next_max_time <= 0:
                break
            if pending_vids is not None and len(pending_vids) == 0 and target_vids:
                break
            if stop_below_ts > 0 and oldest_ct > 0 and oldest_ct < stop_below_ts:
                break
        except Exception:
            break

    return {
        "map": notice_map,
        "has_more": has_more,
        "next_max_time": next_max_time,
        "next_min_time": next_min_time,
        "oldest_ct": oldest_ct,
    }


def _format_crp_penalty_message(appeal_status: int) -> str:
    if appeal_status == 4:
        return "Bị đánh gậy Không nguyên tác · Loại khỏi Quỹ BKT (Creator Rewards · Kháng xịt)"
    if appeal_status in (2, 3):
        return "Bị đánh gậy Không nguyên tác · Loại khỏi Quỹ BKT (Creator Rewards · Đang xét)"
    return "Bị đánh gậy Không nguyên tác · Loại khỏi Quỹ BKT (Creator Rewards)"


def resolve_item_appeal_status(it: dict) -> Tuple[int, str, bool]:
    """Chuẩn hóa (appeal_status, appeal_label, is_restored) kết hợp cả FYP/Moderation lẫn CRP."""
    if not isinstance(it, dict):
        return 0, "", False
    is_crp = bool(it.get("is_crp_punished", False))
    is_fyp = bool(it.get("is_fyp_restricted") or it.get("shadow") or it.get("shadowban"))
    is_takedown = bool(it.get("is_takedown", False))
    has_mod_pen = bool(it.get("has_penalty") and not is_crp) or is_fyp or is_takedown
    crp_st = int(it.get("crp_appeal_status") or 0)
    mod_st = int(it.get("appeal_status") or 0)
    in_rev = bool(it.get("in_review"))

    if is_crp:
        eff_st = crp_st if crp_st in (2, 3, 4) else (mod_st if (has_mod_pen and mod_st in (2, 3, 4)) else 0)
        restored = False
    elif has_mod_pen:
        eff_st = mod_st if mod_st in (1, 2, 3, 4) else (3 if in_rev else 0)
        restored = bool(it.get("is_restored") or eff_st == 1)
    elif bool(it.get("is_restored")) or crp_st == 1 or mod_st == 1:
        eff_st = 1
        restored = True
    elif in_rev:
        eff_st = 3
        restored = False
    else:
        eff_st = 0
        restored = False

    if restored or eff_st == 1:
        return 1, "Kháng về", True
    if eff_st == 4:
        return 4, "Kháng xịt", False
    if eff_st in (2, 3):
        return eff_st, "Đang xét", False
    return 0, "", False


def sync_items_crp_punishment_data(pen_items: list, cookie_str: str, ua: str = "", proxy: str = "", region: str = "US"):
    """
    Quét đồng bộ gậy Không nguyên tác / Loại khỏi Quỹ BKT (Creator Rewards Program) cho các video >= 60s
    qua video_reward_analytics kết hợp trạng thái kháng nghị CRP thực từ /api/notice/multi/ (group=62).
    """
    if not cookie_str or not pen_items:
        return

    targets = []
    for p in pen_items:
        dur_raw = p.get("duration_sec") or p.get("duration") or ((p.get("video") or {}).get("duration") if isinstance(p.get("video"), dict) else 0) or 0
        try:
            d_val = float(dur_raw)
            d_sec = d_val / 1000.0 if d_val > 1000 else d_val
        except Exception:
            d_sec = 0
        if d_sec >= 58 or d_sec == 0:
            targets.append(p)

    if not targets:
        return

    ck_header = _cookie_to_header_str(cookie_str)
    ua_val = ua or DEFAULT_UA
    reg_val = (region or "US").replace("_TTP", "").strip() or "US"
    if reg_val.upper() == "UK":
        reg_val = "GB"
    now_ts = int(time.time())
    start_ts = str(now_ts - 86400 * 365)
    end_ts = str(now_ts)

    proxies = _build_requests_proxies(proxy)

    import threading
    _tls = threading.local()

    def _get_crp_sess() -> requests.Session:
        s = getattr(_tls, "sess", None)
        if s is None:
            s = requests.Session()
            _tls.sess = s
        return s

    punished_vids: Dict[str, dict] = {}
    punished_lock = threading.Lock()

    def _check_crp_one(p):
        vid = str(p.get("aweme_id") or p.get("item_id") or p.get("vid") or p.get("id") or "").strip()
        if not vid:
            return
        req_params = {
            "aid": "1988",
            "app_name": "tiktok_creator_center",
            "device_platform": "web_pc",
            "channel": "tiktok_web",
            "scene": "156",
            "locale": "en",
            "region": reg_val,
            "start_date": start_ts,
            "end_date": end_ts,
            "video_id": vid,
        }
        req_hdrs = {
            "User-Agent": ua_val,
            "Cookie": ck_header,
            "Referer": f"https://www.tiktok.com/tiktokstudio/monetization/item/{vid}/",
            "Accept": "application/json, text/plain, */*",
        }
        try:
            try:
                r = _get_crp_sess().get(
                    "https://www.tiktok.com/tiktok/v1/creator/m10n_center/video_reward_analytics",
                    params=req_params,
                    headers=req_hdrs,
                    proxies=proxies,
                    timeout=5,
                )
            except Exception:
                if proxies:
                    r = _get_crp_sess().get(
                        "https://www.tiktok.com/tiktok/v1/creator/m10n_center/video_reward_analytics",
                        params=req_params,
                        headers=req_hdrs,
                        proxies=None,
                        timeout=6,
                    )
                else:
                    raise
            if r.status_code == 200 and r.content:
                j = r.json()
                crp_d = j.get("crp_analytics_data") or {}
                vid_info = j.get("video_analytics_video_info") or {}
                progs = vid_info.get("video_analytics_programs") or []
                has_explicit_reason = bool(
                    crp_d.get("disqualify_reason")
                    or crp_d.get("punish_reason")
                    or crp_d.get("ineligible_reason")
                    or any(
                        isinstance(pr, dict) and (
                            pr.get("disqualify_reason")
                            or pr.get("punish_reason")
                            or pr.get("ineligible_reason")
                        )
                        for pr in progs
                    )
                )
                is_pun = (
                    (crp_d.get("is_punished") is True)
                    or any(isinstance(pr, dict) and pr.get("is_punished") is True for pr in progs)
                    or has_explicit_reason
                )
                if is_pun:
                    p["is_crp_punished"] = True
                    p["is_dup"] = True
                    p["is_restored"] = False
                    p["isRestored"] = False
                    r_title = ""
                    r_desc = ""
                    try:
                        ir_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "independent_reader")
                        if ir_dir not in sys.path and os.path.isdir(ir_dir):
                            sys.path.insert(0, ir_dir)
                        import reader as _ir_reader  # type: ignore
                        st = _ir_reader.load_state()
                        if st and st.get("device"):
                            st_ck = dict(st, cookie=ck_header)
                            ua_mob = _ir_reader.user_agent(st_ck)
                            base_q = _ir_reader.base_params(st_ck)
                            eu_first = reg_val.upper() in ("DE", "FR", "GB", "UK", "IT", "ES", "NL", "PL", "SE", "RO")
                            hosts_order = (
                                [("https://api16-normal-no1a.tiktokv.eu", "GBP" if reg_val.upper() in ("GB", "UK") else "EUR"),
                                 ("https://api16-normal-useast8.tiktokv.us", "USD")]
                                if eu_first else
                                [("https://api16-normal-useast8.tiktokv.us", "USD"),
                                 ("https://api16-normal-no1a.tiktokv.eu", "EUR")]
                            )
                            for h_url, curr_c in hosts_order:
                                q_str = urllib.parse.urlencode({**base_q, "vid": vid, "item_id": vid, "currency_type": curr_c})
                                sig_h = _ir_reader.sign(st_ck, q_str)
                                resp_m = _ir_reader.mobile_get(
                                    f"{h_url}/tiktok/v1/creator/incentives/analytics/video_dashboard_summary?{q_str}",
                                    {"User-Agent": ua_mob, "Cookie": ck_header, **sig_h},
                                )
                                if resp_m.status_code == 200 and resp_m.content:
                                    jm = resp_m.json()
                                    reasons = jm.get("ineligible_reasons") if isinstance(jm, dict) else None
                                    r_list = [x for x in (reasons or []) if isinstance(x, dict) and str(x.get("title") or "").strip()]
                                    if r_list:
                                        r_title = " · ".join(dict.fromkeys(str(x.get("title") or "").strip() for x in r_list))
                                        r_desc = str(r_list[0].get("description") or "").strip()
                                        break
                                    if isinstance(jm, dict) and jm.get("status_code") == 8:
                                        continue
                    except Exception:
                        pass
                    if r_title:
                        p["crp_reason_title"] = r_title
                        crp_msg = f"{r_title} · Loại khỏi Quỹ BKT" + (f" ({r_desc[:140]})" if r_desc else "")
                    else:
                        p["crp_reason_title"] = "Bị loại BKT"
                        crp_msg = "Video bị loại khỏi Quỹ BKT (Creator Rewards) — chưa đọc được lý do chi tiết"
                    p["crp_penalty_details"] = crp_msg
                    if not p.get("has_penalty"):
                        p["penalty_details"] = crp_msg
                    with punished_lock:
                        punished_vids[vid] = p
        except Exception:
            pass

    def _fetch_notice_page0():
        return _fetch_crp_notice_appeals(
            _get_crp_sess(),
            ck_header,
            ua_val,
            proxies,
            max_pages=1,
        )

    with ThreadPoolExecutor(max_workers=min(13, len(targets) + 1)) as executor:
        notice_future = executor.submit(_fetch_notice_page0)
        list(executor.map(_check_crp_one, targets))
        notice_res = notice_future.result()

    notice_map: Dict[str, Tuple[int, int]] = dict(notice_res.get("map") or {})

    # Nếu có video bị gậy CRP nhưng chưa tìm thấy quyết định trong 50 thông báo đầu và video cũ hơn page 0 -> quét thêm tối đa 4 trang
    if punished_vids and notice_res.get("has_more") and notice_res.get("next_max_time"):
        missing_vids = {
            vid for vid in punished_vids
            if vid not in notice_map or notice_map[vid][0] == 0
        }
        if missing_vids:
            oldest_pun_ct = min(
                (int(punished_vids[v].get("post_time") or punished_vids[v].get("create_time") or 0) for v in missing_vids),
                default=0,
            )
            p0_oldest = int(notice_res.get("oldest_ct") or 0)
            if oldest_pun_ct == 0 or p0_oldest == 0 or p0_oldest >= (oldest_pun_ct - 86400 * 3):
                more_res = _fetch_crp_notice_appeals(
                    _get_crp_sess(),
                    ck_header,
                    ua_val,
                    proxies,
                    start_max_time=int(notice_res.get("next_max_time") or 0),
                    start_min_time=int(notice_res.get("next_min_time") or 0),
                    max_pages=4,
                    target_vids=missing_vids,
                    stop_below_ts=(oldest_pun_ct - 86400 * 7) if oldest_pun_ct > 0 else 0,
                )
                for k_v, val_pair in (more_res.get("map") or {}).items():
                    prev_pair = notice_map.get(k_v)
                    if prev_pair is None or val_pair[1] > prev_pair[1] or (val_pair[1] == prev_pair[1] and val_pair[0] > prev_pair[0]):
                        notice_map[k_v] = val_pair

    # Đồng bộ trạng thái kháng CRP từ thông báo hệ thống + cache kháng cục bộ (nếu có)
    appeal_cache_local: Dict[str, Any] = {}
    try:
        cache_p = Path(__file__).resolve().parent.parent / "vpcs_submitted_appeals.json"
        if cache_p.exists():
            appeal_cache_local = json.loads(cache_p.read_text(encoding="utf-8") or "{}")
    except Exception:
        appeal_cache_local = {}

    for vid, p in punished_vids.items():
        n_info = notice_map.get(vid)
        crp_app_st = 0
        if n_info is not None:
            crp_app_st = int(n_info[0])
            notice_ct = int(n_info[1] or 0)
            c_entry = appeal_cache_local.get(vid) if isinstance(appeal_cache_local, dict) else None
            if isinstance(c_entry, dict) and crp_app_st == 0:
                sub_at = int(c_entry.get("submitted_at") or 0)
                c_st = int(c_entry.get("appeal_status") or 0)
                if sub_at > notice_ct and c_st in (2, 3):
                    crp_app_st = 3
                elif c_st == 4:
                    crp_app_st = 4
        else:
            c_entry = appeal_cache_local.get(vid) if isinstance(appeal_cache_local, dict) else None
            if isinstance(c_entry, dict):
                c_st = int(c_entry.get("appeal_status") or 0)
                if c_st in (2, 3, 4):
                    crp_app_st = c_st

        # Nếu đã bị phạt CRP (is_punished=True) thì không để notice cũ đánh dấu Kháng về
        if crp_app_st == 1:
            crp_app_st = 0

        p["crp_appeal_status"] = crp_app_st
        exact_title = str(p.get("crp_reason_title") or "").strip()
        suffix = " (Kháng xịt)" if crp_app_st == 4 else (" (Đang xét)" if crp_app_st in (2, 3) else "")
        if exact_title and exact_title != "Bị loại BKT":
            crp_msg = f"{exact_title} · Loại khỏi Quỹ BKT{suffix}"
        else:
            crp_msg = f"Video bị loại khỏi Quỹ BKT (Creator Rewards){suffix}"
        p["crp_penalty_details"] = crp_msg
        if not p.get("has_penalty"):
            p["penalty_details"] = crp_msg

    # Nếu video KHÔNG bị phạt nhưng lịch sử gần đây có Tpl_TikTok_7331 (được duyệt kháng CRP) -> ghi nhận Kháng về
    for p in targets:
        vid = str(p.get("aweme_id") or p.get("item_id") or p.get("vid") or p.get("id") or "").strip()
        if not vid or vid in punished_vids:
            continue
        n_info = notice_map.get(vid)
        if n_info and int(n_info[0]) == 1 and not p.get("has_penalty"):
            p["crp_appeal_status"] = 1
            p["is_restored"] = True
            p["isRestored"] = True
            if not p.get("penalty_details"):
                p["penalty_details"] = "Đã gỡ án phạt Quỹ BKT (Kháng về thành công)"

def api_get_post_list_native(cookie_str: str, ua: str, proxy: str = "", sec_uid: str = "", max_cursor: int = 0, count: int = 50) -> dict:
    """Lấy danh sách video đã đăng từ TikTok Studio API (hoạt động độc lập 100% không cần GUI)."""
    session = requests.Session()
    proxies = _build_requests_proxies(proxy)

    cookie_dict = _parse_cookie_dict(cookie_str)
    csrf_token = cookie_dict.get("tt_csrf_token", "")
    cookie_header = _cookie_to_header_str(cookie_str)

    url_studio = (
        "https://www.tiktok.com/tiktok/creator/manage/item_list/v1/?"
        "locale=en&aid=1988&priority_region=GB&region=US&"
        "app_name=tiktok_creator_center&channel=tiktok_web&device_platform=web_pc"
    )
    headers = {
        "User-Agent": ua or DEFAULT_UA,
        "Cookie": cookie_header,
        "Referer": "https://www.tiktok.com/tiktokstudio/content",
        "Content-Type": "application/json",
        "Accept": "application/json, text/plain, */*",
        "Origin": "https://www.tiktok.com",
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty",
    }
    if csrf_token:
        headers["X-Secsdk-Csrf-Token"] = csrf_token
        headers["csrf-token"] = csrf_token
        headers["X-Csrf-Token"] = csrf_token

    payload = {
        "cursor": max_cursor,
        "size": count if count >= 20 else 50,
        "query": {
            "sort_orders": [{"field_name": "post_time", "order": 2}],
            "conditions": [],
            "is_recent_posts": False
        }
    }

    raw_items = []
    has_more = False
    next_cursor = max_cursor

    studio_urls = [
        url_studio,
        "https://www.tiktok.com/tiktok/creator/manage/item_list/v1/?locale=en&aid=1988&region=US&app_name=tiktok_creator_center&channel=tiktok_web&device_platform=web_pc",
        url_studio + f"&_t={int(time.time() * 1000)}"
    ]

    for attempt in range(3):
        cur_url = studio_urls[attempt % len(studio_urls)]
        try:
            try:
                res = session.post(cur_url, headers=headers, json=payload, proxies=proxies, timeout=10)
            except Exception:
                if proxies:
                    res = session.post(cur_url, headers=headers, json=payload, proxies=None, timeout=10)
                else:
                    raise
            if res.status_code == 200 and res.content:
                data = res.json()
                sc = data.get("status_code", data.get("statusCode", -1))
                sm = data.get("status_msg", data.get("statusMsg", ""))
                if sc in (0, None) or not sm:
                    inner = data.get("data") or data
                    items_found = (
                        inner.get("item_list")
                        or inner.get("items")
                        or inner.get("aweme_list")
                        or []
                    )
                    if items_found:
                        raw_items = items_found
                        has_more = bool(inner.get("has_more") or inner.get("hasMore", False))
                        next_cursor = (
                            inner.get("cursor")
                            or inner.get("max_cursor")
                            or (max_cursor + len(raw_items))
                        )
                        break
        except Exception:
            pass
        if not raw_items and attempt < 2:
            time.sleep(0.4)

    return {
        "success": bool(raw_items),
        "items": raw_items,
        "has_more": has_more,
        "cursor": next_cursor
    }

if not api_get_post_list:
    api_get_post_list = api_get_post_list_native
if not sync_items_penalty_data:
    sync_items_penalty_data = sync_items_penalty_data_native

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/122.0.0.0 Safari/537.36"
)

COUNTRY_NAMES = {
    "US": ("Mỹ", "🇺🇸"),
    "UK": ("Anh", "🇬🇧"),
    "GB": ("Anh", "🇬🇧"),
    "VN": ("Việt Nam", "🇻🇳"),
    "BD": ("Bangladesh", "🇧🇩"),
    "IN": ("Ấn Độ", "🇮🇳"),
    "PK": ("Pakistan", "🇵🇰"),
    "LK": ("Sri Lanka", "🇱🇰"),
    "NP": ("Nepal", "🇳🇵"),
    "BT": ("Bhutan", "🇧🇹"),
    "MV": ("Maldives", "🇲🇻"),
    "AF": ("Afghanistan", "🇦🇫"),
    "CN": ("Trung Quốc", "🇨🇳"),
    "TW": ("Đài Loan", "🇹🇼"),
    "HK": ("Hồng Kông", "🇭🇰"),
    "MO": ("Ma Cao", "🇲🇴"),
    "JP": ("Nhật Bản", "🇯🇵"),
    "KR": ("Hàn Quốc", "🇰🇷"),
    "KP": ("Triều Tiên", "🇰🇵"),
    "MN": ("Mông Cổ", "🇲🇳"),
    "TH": ("Thái Lan", "🇹🇭"),
    "ID": ("Indonesia", "🇮🇩"),
    "PH": ("Philippines", "🇵🇭"),
    "MY": ("Malaysia", "🇲🇾"),
    "SG": ("Singapore", "🇸🇬"),
    "KH": ("Campuchia", "🇰🇭"),
    "LA": ("Lào", "🇱🇦"),
    "MM": ("Myanmar", "🇲🇲"),
    "BN": ("Brunei", "🇧🇳"),
    "TL": ("Đông Timor", "🇹🇱"),
    "DE": ("Đức", "🇩🇪"),
    "FR": ("Pháp", "🇫🇷"),
    "IT": ("Ý", "🇮🇹"),
    "ES": ("Tây Ban Nha", "🇪🇸"),
    "NL": ("Hà Lan", "🇳🇱"),
    "PL": ("Ba Lan", "🇵🇱"),
    "SE": ("Thụy Điển", "🇸🇪"),
    "NO": ("Na Uy", "🇳🇴"),
    "DK": ("Đan Mạch", "🇩🇰"),
    "FI": ("Phần Lan", "🇫🇮"),
    "CH": ("Thụy Sĩ", "🇨🇭"),
    "AT": ("Áo", "🇦🇹"),
    "BE": ("Bỉ", "🇧🇪"),
    "PT": ("Bồ Đào Nha", "🇵🇹"),
    "IE": ("Ireland", "🇮🇪"),
    "IS": ("Iceland", "🇮🇸"),
    "LU": ("Luxembourg", "🇱🇺"),
    "MC": ("Monaco", "🇲🇨"),
    "MT": ("Malta", "🇲🇹"),
    "CY": ("Síp", "🇨🇾"),
    "GR": ("Hy Lạp", "🇬🇷"),
    "CZ": ("Séc", "🇨🇿"),
    "SK": ("Slovakia", "🇸🇰"),
    "HU": ("Hungary", "🇭🇺"),
    "RO": ("Romania", "🇷🇴"),
    "BG": ("Bulgaria", "🇧🇬"),
    "HR": ("Croatia", "🇭🇷"),
    "RS": ("Serbia", "🇷🇸"),
    "SI": ("Slovenia", "🇸🇮"),
    "BA": ("Bosnia & Herzegovina", "🇧🇦"),
    "ME": ("Montenegro", "🇲🇪"),
    "MK": ("Bắc Macedonia", "🇲🇰"),
    "AL": ("Albania", "🇦🇱"),
    "MD": ("Moldova", "🇲🇩"),
    "EE": ("Estonia", "🇪🇪"),
    "LV": ("Latvia", "🇱🇻"),
    "LT": ("Litva", "🇱🇹"),
    "UA": ("Ukraine", "🇺🇦"),
    "BY": ("Belarus", "🇧🇾"),
    "RU": ("Nga", "🇷🇺"),
    "TR": ("Thổ Nhĩ Kỳ", "🇹🇷"),
    "GE": ("Gruzia", "🇬🇪"),
    "AM": ("Armenia", "🇦🇲"),
    "AZ": ("Azerbaijan", "🇦🇿"),
    "KZ": ("Kazakhstan", "🇰🇿"),
    "UZ": ("Uzbekistan", "🇺🇿"),
    "TM": ("Turkmenistan", "🇹🇲"),
    "KG": ("Kyrgyzstan", "🇰🇬"),
    "TJ": ("Tajikistan", "🇹🇯"),
    "AE": ("UAE", "🇦🇪"),
    "SA": ("Ả Rập Xê Út", "🇸🇦"),
    "QA": ("Qatar", "🇶🇦"),
    "KW": ("Kuwait", "🇰🇼"),
    "BH": ("Bahrain", "🇧🇭"),
    "OM": ("Oman", "🇴🇲"),
    "YE": ("Yemen", "🇾🇪"),
    "JO": ("Jordan", "🇯🇴"),
    "LB": ("Lebanon", "🇱🇧"),
    "SY": ("Syria", "🇸🇾"),
    "IQ": ("Iraq", "🇮🇶"),
    "IR": ("Iran", "🇮🇷"),
    "IL": ("Israel", "🇮🇱"),
    "PS": ("Palestine", "🇵🇸"),
    "EG": ("Ai Cập", "🇪🇬"),
    "MA": ("Ma-rốc", "🇲🇦"),
    "DZ": ("Algeria", "🇩🇿"),
    "TN": ("Tunisia", "🇹🇳"),
    "LY": ("Libya", "🇱🇾"),
    "SD": ("Sudan", "🇸🇩"),
    "ET": ("Ethiopia", "🇪🇹"),
    "KE": ("Kenya", "🇰🇪"),
    "TZ": ("Tanzania", "🇹🇿"),
    "UG": ("Uganda", "🇺🇬"),
    "RW": ("Rwanda", "🇷🇼"),
    "NG": ("Nigeria", "🇳🇬"),
    "GH": ("Ghana", "🇬🇭"),
    "CI": ("Bờ Biển Ngà", "🇨🇮"),
    "SN": ("Senegal", "🇸🇳"),
    "CM": ("Cameroon", "🇨🇲"),
    "CD": ("CHDC Congo", "🇨🇩"),
    "CG": ("Congo", "🇨🇬"),
    "AO": ("Angola", "🇦🇴"),
    "MZ": ("Mozambique", "🇲🇿"),
    "ZM": ("Zambia", "🇿🇲"),
    "ZW": ("Zimbabwe", "🇿🇼"),
    "NA": ("Namibia", "🇳🇦"),
    "BW": ("Botswana", "🇧🇼"),
    "MG": ("Madagascar", "🇲🇬"),
    "MU": ("Mauritius", "🇲🇺"),
    "ZA": ("Nam Phi", "🇿🇦"),
    "CA": ("Canada", "🇨🇦"),
    "MX": ("Mexico", "🇲🇽"),
    "BR": ("Brazil", "🇧🇷"),
    "AR": ("Argentina", "🇦🇷"),
    "CL": ("Chile", "🇨🇱"),
    "CO": ("Colombia", "🇨🇴"),
    "PE": ("Peru", "🇵🇪"),
    "VE": ("Venezuela", "🇻🇪"),
    "EC": ("Ecuador", "🇪🇨"),
    "BO": ("Bolivia", "🇧🇴"),
    "PY": ("Paraguay", "🇵🇾"),
    "UY": ("Uruguay", "🇺🇾"),
    "GY": ("Guyana", "🇬🇾"),
    "SR": ("Suriname", "🇸🇷"),
    "PA": ("Panama", "🇵🇦"),
    "CR": ("Costa Rica", "🇨🇷"),
    "NI": ("Nicaragua", "🇳🇮"),
    "HN": ("Honduras", "🇭🇳"),
    "SV": ("El Salvador", "🇸🇻"),
    "GT": ("Guatemala", "🇬🇹"),
    "BZ": ("Belize", "🇧🇿"),
    "CU": ("Cuba", "🇨🇺"),
    "DO": ("Cộng hòa Dominica", "🇩🇴"),
    "HT": ("Haiti", "🇭🇹"),
    "JM": ("Jamaica", "🇯🇲"),
    "PR": ("Puerto Rico", "🇵🇷"),
    "TT": ("Trinidad & Tobago", "🇹🇹"),
    "BS": ("Bahamas", "🇧🇸"),
    "BB": ("Barbados", "🇧🇧"),
    "AU": ("Úc", "🇦🇺"),
    "NZ": ("New Zealand", "🇳🇿"),
    "PG": ("Papua New Guinea", "🇵🇬"),
    "FJ": ("Fiji", "🇫🇯"),
    "WS": ("Samoa", "🇼🇸"),
    "TO": ("Tonga", "🇹🇴"),
    "EU": ("Châu Âu", "🇪🇺"),
}

def normalize_country_code(code: Any) -> str:
    c = str(code or "").strip().upper().replace("_TTP", "").replace("-TTP", "")
    return "UK" if c == "GB" else c


def format_full_country_display(code: str, loc_detail: str = "") -> str:
    raw = (code or "").strip()
    if not raw:
        return "Quốc tế"
    c = normalize_country_code(raw)
    base_c = normalize_country_code(c.split("-")[0].strip()) if "-" in c else c
    if base_c in COUNTRY_NAMES:
        name_vn, _ = COUNTRY_NAMES[base_c]
        return f"{name_vn} ({base_c})"
    if base_c == "EU":
        return "Châu Âu (EU)"
    if base_c == "US":
        return "Mỹ (US)"
    return f"{c}"

def format_count_compact(num: Any) -> str:
    try:
        n = int(num or 0)
        if n >= 1_000_000_000:
            return f"{n / 1_000_000_000:.1f}B".replace(".0B", "B")
        elif n >= 1_000_000:
            return f"{n / 1_000_000:.1f}M".replace(".0M", "M")
        elif n >= 10_000:
            return f"{n / 1_000:.1f}K".replace(".0K", "K")
        return f"{n:,}"
    except Exception:
        return "0"

def clean_desc_text(text: str) -> str:
    raw = (text or "").strip()
    if not raw:
        return "(không mô tả)"
    clean = re.sub(r"#[^\s#]+", "", raw).strip()
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean if clean else raw

def decode_snowflake_timestamp(uid: Union[str, int]) -> Optional[str]:
    """Giải mã UID 64-bit TikTok để lấy ngày tạo chính xác (32 bit cao là timestamp)."""
    try:
        u = int(uid)
        if u > (1 << 32):
            ts = u >> 32
            if 1420070400 <= ts <= int(time.time()) + 86400:
                return datetime.datetime.fromtimestamp(ts).strftime("%d/%m/%Y")
    except Exception:
        pass
    return None

def _load_tiktokmanager_cache() -> dict:
    """Tự động đồng bộ cache quét trùng (groupId, region, isDup) từ TikTok Manager"""
    info_map = {}
    try:
        db_path = os.path.expandvars(r"%APPDATA%\tiktokmanager\profiles.db")
        if os.path.exists(db_path):
            import sqlite3
            conn = sqlite3.connect(db_path)
            c = conn.cursor()
            c.execute("SELECT aweme_id, group_id FROM dedup_log WHERE group_id IS NOT NULL AND group_id != aweme_id")
            for r in c.fetchall():
                if r[0] and r[1]:
                    info_map[str(r[0])] = {"group_id": str(r[1]), "is_dup": True}
            conn.close()
    except Exception:
        pass

    try:
        app_log = os.path.expandvars(r"%APPDATA%\tiktokmanager\logs\app.log")
        if os.path.exists(app_log):
            with open(app_log, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()
            for m in re.finditer(r'"awemeId":\s*"(\d+)"[\s\S]*?"region":\s*"([A-Z]{2})"[\s\S]*?"groupId":\s*"(\d+)"', content):
                aid, reg, gid = m.group(1), m.group(2), m.group(3)
                info_map[str(aid)] = {
                    "group_id": str(gid),
                    "region": str(reg),
                    "is_dup": (str(aid) != str(gid))
                }
    except Exception:
        pass
    return info_map


_TIKHUB_ENV_CACHE: Dict[str, Any] = {"mtime": 0.0, "key": ""}
_GROUPID_CACHE_LOCK = threading.Lock()
_GROUPID_CACHE_LOADED = False
_GROUPID_CACHE: Dict[str, Dict[str, Any]] = {}
_GROUPID_CACHE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "groupid_cache.json")


def _get_tikhub_api_key() -> str:
    """Đọc TIKHUB_API_KEY từ biến môi trường hoặc file .env (tự cập nhật khi file .env thay đổi)."""
    env_val = os.environ.get("TIKHUB_API_KEY", "").strip()
    if env_val:
        return env_val
    env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    try:
        if os.path.exists(env_path):
            mt = os.path.getmtime(env_path)
            if mt != _TIKHUB_ENV_CACHE.get("mtime"):
                found_key = ""
                with open(env_path, "r", encoding="utf-8", errors="ignore") as f:
                    for line in f:
                        s = line.strip()
                        if not s or s.startswith("#") or "=" not in s:
                            continue
                        k, v = s.split("=", 1)
                        if k.strip() == "TIKHUB_API_KEY":
                            found_key = v.strip().strip('"').strip("'")
                            break
                _TIKHUB_ENV_CACHE["mtime"] = mt
                _TIKHUB_ENV_CACHE["key"] = found_key
            return str(_TIKHUB_ENV_CACHE.get("key") or "")
    except Exception:
        pass
    return ""


def _load_persistent_groupid_cache() -> Dict[str, Dict[str, Any]]:
    """Tải bộ nhớ đệm group_id vĩnh viễn trên ổ cứng để không tốn lượt gọi API lặp lại."""
    global _GROUPID_CACHE_LOADED
    with _GROUPID_CACHE_LOCK:
        if not _GROUPID_CACHE_LOADED:
            _GROUPID_CACHE_LOADED = True
            try:
                if os.path.exists(_GROUPID_CACHE_PATH):
                    with open(_GROUPID_CACHE_PATH, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    if isinstance(data, dict):
                        _GROUPID_CACHE.update(data)
            except Exception:
                pass
        return _GROUPID_CACHE


def _save_persistent_groupid_cache() -> None:
    """Lưu nguyên tử bộ nhớ đệm group_id xuống groupid_cache.json."""
    with _GROUPID_CACHE_LOCK:
        try:
            tmp_path = _GROUPID_CACHE_PATH + ".tmp"
            with open(tmp_path, "w", encoding="utf-8") as f:
                json.dump(_GROUPID_CACHE, f, ensure_ascii=False)
            os.replace(tmp_path, _GROUPID_CACHE_PATH)
        except Exception:
            pass


_ORIGIN_META_CACHE_LOCK = threading.Lock()
_ORIGIN_META_CACHE_LOADED = False
_ORIGIN_META_CACHE: Dict[str, Dict[str, Any]] = {}
_ORIGIN_META_CACHE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "origin_meta_cache.json")


def _load_origin_meta_cache() -> Dict[str, Dict[str, Any]]:
    """Tải bộ nhớ đệm metadata video gốc (tách biệt với groupid_cache.json)."""
    global _ORIGIN_META_CACHE_LOADED
    with _ORIGIN_META_CACHE_LOCK:
        if not _ORIGIN_META_CACHE_LOADED:
            _ORIGIN_META_CACHE_LOADED = True
            try:
                if os.path.exists(_ORIGIN_META_CACHE_PATH):
                    with open(_ORIGIN_META_CACHE_PATH, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    if isinstance(data, dict):
                        _ORIGIN_META_CACHE.update(data)
            except Exception:
                pass
        return _ORIGIN_META_CACHE


def _save_origin_meta_cache() -> None:
    """Lưu nguyên tử metadata video gốc xuống origin_meta_cache.json."""
    with _ORIGIN_META_CACHE_LOCK:
        try:
            tmp_path = _ORIGIN_META_CACHE_PATH + ".tmp"
            with open(tmp_path, "w", encoding="utf-8") as f:
                json.dump(_ORIGIN_META_CACHE, f, ensure_ascii=False)
            os.replace(tmp_path, _ORIGIN_META_CACHE_PATH)
        except Exception:
            pass


def _fetch_origin_videos_meta_free(
    origin_ids: List[str],
    preferred_cookie: str = "",
    preferred_ua: str = "",
    exclude_username: str = "",
) -> Dict[str, Dict[str, Any]]:
    """
    Tra cứu miễn phí (0đ) author_uid, author_unique_id, duration & data_size của video gốc qua TikTok SSR
    bằng cookie mượn để nhận diện chính xác trùng cùng kênh ngay cả khi video gốc nằm ngoài danh sách vừa quét.
    """
    cache_ref = _load_origin_meta_cache()
    now_ts = int(time.time())
    result_map: Dict[str, Dict[str, Any]] = {}
    to_fetch: List[str] = []
    seen_ids = set()

    for raw_oid in (origin_ids or []):
        oid = str(raw_oid or "").strip()
        if not oid or oid in seen_ids or not oid.isdigit():
            continue
        seen_ids.add(oid)
        with _ORIGIN_META_CACHE_LOCK:
            entry = cache_ref.get(oid)
            entry_copy = dict(entry) if isinstance(entry, dict) else None
        if entry_copy:
            age_s = max(0, now_ts - int(entry_copy.get("ts") or 0))
            if entry_copy.get("unavailable") is True:
                if age_s < 21600:
                    result_map[oid] = entry_copy
                    continue
            elif (entry_copy.get("author_uid") or entry_copy.get("author_unique_id")) and age_s < 604800:
                result_map[oid] = entry_copy
                continue
        if len(to_fetch) < 18:
            to_fetch.append(oid)

    if not to_fetch:
        return result_map

    cookie_cands: List[Tuple[str, str]] = []
    seen_cks = set()
    if preferred_cookie:
        p_hdr = _cookie_to_header_str(preferred_cookie)
        if p_hdr:
            seen_cks.add(p_hdr)
            cookie_cands.append((p_hdr, preferred_ua or DEFAULT_UA))
    for p_ck, p_ua, _ in get_borrowed_cookies_pool(exclude_username=exclude_username):
        hdr_ck = _cookie_to_header_str(p_ck)
        if hdr_ck and hdr_ck not in seen_cks:
            seen_cks.add(hdr_ck)
            cookie_cands.append((hdr_ck, p_ua or preferred_ua or DEFAULT_UA))
        if len(cookie_cands) >= 3:
            break

    if not cookie_cands:
        return result_map

    def _probe_one(oid: str) -> Tuple[str, Optional[Dict[str, Any]]]:
        for ck_hdr, ck_ua in cookie_cands[:3]:
            try:
                res = requests.get(
                    f"https://www.tiktok.com/@tiktok/video/{oid}",
                    headers={
                        "User-Agent": ck_ua or DEFAULT_UA,
                        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                        "Accept-Language": "en-US,en;q=0.9",
                        "Cookie": ck_hdr,
                    },
                    timeout=5,
                )
                if res.status_code != 200 or not res.text:
                    continue
                m = re.search(
                    r'<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>(.*?)</script>',
                    res.text,
                    re.S,
                )
                if not m:
                    # SlardarWAF / chưa có SSR JSON -> thử cookie tiếp theo, không ghi negative cache
                    continue
                d = json.loads(m.group(1))
                vd = (d.get("__DEFAULT_SCOPE__", {}) or {}).get("webapp.video-detail", {}) or {}
                item = (vd.get("itemInfo") or {}).get("itemStruct") or {}
                if isinstance(item, dict) and isinstance(item.get("author"), dict):
                    au = item["author"]
                    v_obj = item.get("video") if isinstance(item.get("video"), dict) else {}
                    au_uid = str(au.get("id") or au.get("uid") or "").strip()
                    au_un = str(au.get("uniqueId") or "").strip()
                    raw_dur = float(v_obj.get("duration") or 0)
                    dur_s = (raw_dur / 1000.0) if raw_dur > 3600 else raw_dur
                    data_size = int(v_obj.get("size") or 0)
                    if data_size <= 0 and isinstance(v_obj.get("bitrateInfo"), list) and v_obj["bitrateInfo"]:
                        b0 = v_obj["bitrateInfo"][0] if isinstance(v_obj["bitrateInfo"][0], dict) else {}
                        pa = b0.get("PlayAddr") if isinstance(b0.get("PlayAddr"), dict) else {}
                        data_size = int(pa.get("DataSize") or 0)
                    return oid, {
                        "author_uid": au_uid,
                        "author_unique_id": au_un,
                        "create_time": item.get("createTime") or 0,
                        "desc": str(item.get("desc") or "")[:600],
                        "cover_url": str(v_obj.get("cover") or ""),
                        "dur_s": dur_s,
                        "data_size": data_size,
                        "unavailable": False,
                        "ts": int(time.time()),
                    }
                return oid, {
                    "author_uid": "",
                    "author_unique_id": "",
                    "dur_s": 0.0,
                    "data_size": 0,
                    "unavailable": True,
                    "ts": int(time.time()),
                }
            except Exception:
                continue
        return oid, None

    fetched_entries: Dict[str, Dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=min(6, len(to_fetch))) as ex:
        for oid, meta in ex.map(_probe_one, to_fetch):
            if meta is not None:
                fetched_entries[oid] = meta
                result_map[oid] = meta

    if fetched_entries:
        with _ORIGIN_META_CACHE_LOCK:
            cache_ref.update(fetched_entries)
        _save_origin_meta_cache()

    return result_map


_TIKHUB_PAID_ROUTE_COOLDOWN_UNTIL: float = 0.0
_TIKHUB_SECUID_NEXT_CURSOR: Dict[str, int] = {}
_SCAN_COST_TLS = threading.local()


def _reset_scan_cost_ctx() -> Dict[str, Any]:
    ctx = {"cost_usd": 0.0, "api_calls": 0, "cached_hits": 0}
    _SCAN_COST_TLS.ctx = ctx
    return ctx


def _get_scan_cost_ctx() -> Optional[Dict[str, Any]]:
    return getattr(_SCAN_COST_TLS, "ctx", None)


def _extract_aweme_quality_label(vid_obj: Any) -> str:
    """Trích xuất nhãn độ phân giải thực (1080p/720p/540p/480p...) từ metadata video Mobile & Web."""
    if not isinstance(vid_obj, dict):
        return ""
    best_short = 0

    def _consider_wh(w_val: Any, h_val: Any) -> None:
        nonlocal best_short
        try:
            w = int(w_val or 0)
            h = int(h_val or 0)
            if w > 0 and h > 0:
                short_side = min(w, h)
            elif w > 0 or h > 0:
                short_side = max(w, h)
            else:
                return
            if short_side > best_short:
                best_short = short_side
        except Exception:
            pass

    _consider_wh(vid_obj.get("width"), vid_obj.get("height"))

    p_addr = vid_obj.get("play_addr") or vid_obj.get("playAddr")
    if isinstance(p_addr, dict):
        _consider_wh(p_addr.get("width") or p_addr.get("Width"), p_addr.get("height") or p_addr.get("Height"))

    for br_key in ("bit_rate", "bitrateInfo"):
        br_list = vid_obj.get(br_key)
        if not isinstance(br_list, list):
            continue
        for br in br_list:
            if not isinstance(br, dict):
                continue
            pa = br.get("play_addr") or br.get("PlayAddr")
            if isinstance(pa, dict):
                _consider_wh(pa.get("width") or pa.get("Width"), pa.get("height") or pa.get("Height"))
            gear = str(br.get("gear_name") or br.get("GearName") or "").lower()
            m_g = re.search(r"(?:^|[_-])(2160|1440|1080|720|540|480|360)(?:p|[_-]|$)", gear)
            if m_g and best_short == 0:
                best_short = int(m_g.group(1))

    if best_short >= 2160:
        return "4K"
    if best_short >= 1440:
        return "2K"
    if best_short >= 1000:
        return "1080p"
    if best_short >= 700:
        return "720p"
    if best_short >= 520:
        return "540p"
    if best_short >= 460:
        return "480p"
    if best_short > 0:
        return f"{best_short}p"

    ratio = str(vid_obj.get("definition") or vid_obj.get("ratio") or "").strip().lower()
    m_r = re.search(r"(2160|1440|1080|720|540|480|360)", ratio)
    if m_r:
        r_num = int(m_r.group(1))
        if r_num >= 2160:
            return "4K"
        if r_num >= 1440:
            return "2K"
        return f"{r_num}p"
    return ""


def _cache_and_collect_awemes(raw_awemes: List[Dict[str, Any]], results: Dict[str, Dict[str, Any]]) -> None:
    now_ts = int(time.time())
    cache_ref = _load_persistent_groupid_cache()
    changed = False
    for aw in raw_awemes:
        if not isinstance(aw, dict):
            continue
        aid = str(aw.get("aweme_id") or aw.get("id") or "").strip()
        if not aid:
            continue
        gid = str(aw.get("group_id") or aw.get("groupId") or "").strip()
        reg = normalize_country_code(aw.get("region"))
        nff = bool(aw.get("is_nff_or_nr"))
        au_obj = aw.get("author") if isinstance(aw.get("author"), dict) else {}
        vid_obj = aw.get("video") if isinstance(aw.get("video"), dict) else {}
        au_uid = str(au_obj.get("uid") or "").strip()
        au_reg = normalize_country_code(au_obj.get("region") or au_obj.get("account_region") or "")
        if au_reg in ("NONE", "AUTO", "EU") or len(au_reg) != 2:
            au_reg = ""
        dur_ms = int(vid_obj.get("duration") or 0)
        d_size = int(((vid_obj.get("play_addr") or {}).get("data_size")) or 0)
        qual_lbl = _extract_aweme_quality_label(vid_obj)
        results[aid] = aw
        if gid:
            with _GROUPID_CACHE_LOCK:
                cache_ref[aid] = {
                    "group_id": gid,
                    "region": reg,
                    "is_nff_or_nr": nff,
                    "author_uid": au_uid,
                    "dur_ms": dur_ms,
                    "data_size": d_size,
                    "quality": qual_lbl,
                    "ts": now_ts,
                }
                changed = True
    if changed:
        _save_persistent_groupid_cache()


_TIKHUB_CHANNEL_MOBILE_CACHE: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}
_TIKHUB_CHANNEL_MOBILE_CACHE_LOCK = threading.Lock()


def _extract_aweme_desc(aw: Dict[str, Any]) -> str:
    desc = str(aw.get("desc") or "").strip()
    if desc:
        return desc
    oct_obj = aw.get("original_client_text")
    if isinstance(oct_obj, dict) and oct_obj.get("markup_text"):
        txt = re.sub(r"<[^>]+>", "", str(oct_obj["markup_text"])).strip()
        txt = re.sub(r"[ \t]+", " ", txt)
        if txt:
            return txt
    cdesc = str(aw.get("content_desc") or "").strip()
    if cdesc:
        return cdesc
    cha = aw.get("cha_list")
    if isinstance(cha, list) and cha:
        tags = [f"#{str(c.get('cha_name')).strip()}" for c in cha if isinstance(c, dict) and str(c.get("cha_name") or "").strip()]
        if tags:
            return " ".join(tags)
    return ""


def _normalize_tikhub_aweme_to_raw_item(aw: Dict[str, Any], default_username: str = "") -> Dict[str, Any]:
    """Chuẩn hóa item aweme từ TikHub Mobile v3 sang định dạng raw_item của bộ phân tích."""
    aid = str(aw.get("aweme_id") or aw.get("id") or "").strip()
    aw_au = aw.get("author") if isinstance(aw.get("author"), dict) else {}
    aw_stat = aw.get("statistics") if isinstance(aw.get("statistics"), dict) else {}
    aw_vid = aw.get("video") if isinstance(aw.get("video"), dict) else {}
    aw_status = aw.get("status") if isinstance(aw.get("status"), dict) else {}
    aw_music = aw.get("music") if isinstance(aw.get("music"), dict) else {}

    cover_urls: List[str] = []
    for cov_key in ("origin_cover", "cover"):
        cov_obj = aw_vid.get(cov_key)
        if isinstance(cov_obj, dict):
            for u in (cov_obj.get("url_list") or []):
                if isinstance(u, str) and u.startswith("http") and u not in cover_urls:
                    cover_urls.append(u)
    cover_url = cover_urls[0] if cover_urls else ""

    play_addr = aw_vid.get("play_addr") if isinstance(aw_vid.get("play_addr"), dict) else {}
    vid_uri = str(aw_vid.get("vid") or play_addr.get("uri") or "").strip()

    au_avatar = ""
    for av_key in ("avatar_larger", "avatar_medium", "avatar_thumb"):
        av_obj = aw_au.get(av_key)
        if isinstance(av_obj, dict):
            for u in (av_obj.get("url_list") or []):
                if isinstance(u, str) and u.startswith("http"):
                    au_avatar = u
                    break
        if au_avatar:
            break

    au_reg = normalize_country_code(aw_au.get("region") or aw_au.get("account_region") or "")
    if au_reg in ("NONE", "AUTO", "EU") or len(au_reg) != 2:
        au_reg = ""

    uname = str(aw_au.get("unique_id") or default_username or "").lstrip("@").strip()
    ct = int(aw.get("create_time") or 0)
    is_top_val = int(aw.get("is_top") or 0)
    priv_status = aw_status.get("private_status")

    return {
        "id": aid,
        "aweme_id": aid,
        "group_id": str(aw.get("group_id") or aw.get("groupId") or "").strip(),
        "desc": _extract_aweme_desc(aw),
        "createTime": ct,
        "create_time": ct,
        "is_top": is_top_val,
        "isPinnedItem": bool(is_top_val > 0),
        "duration": int(aw_vid.get("duration") or 0),
        "quality": _extract_aweme_quality_label(aw_vid),
        "region": normalize_country_code(aw.get("region")),
        "author_region": au_reg,
        "author_country_source": "author_profile" if au_reg else "",
        "is_nff_or_nr": bool(aw.get("is_nff_or_nr")),
        "video": aw_vid,
        "video_id": vid_uri,
        "music": aw_music,
        "status": aw_status,
        "isProhibited": bool(aw_status.get("is_prohibited")),
        "privateItem": bool((priv_status not in (None, 0)) or aw_status.get("is_private")),
        "cover_url": cover_url,
        "cover_urls": cover_urls,
        "statistics": aw_stat,
        "play_count": int(aw_stat.get("play_count") or 0),
        "digg_count": int(aw_stat.get("digg_count") or 0),
        "comment_count": int(aw_stat.get("comment_count") or 0),
        "share_count": int(aw_stat.get("share_count") or 0),
        "collect_count": int(aw_stat.get("collect_count") or 0),
        "author": {
            "id": str(aw_au.get("uid") or ""),
            "uid": str(aw_au.get("uid") or ""),
            "uniqueId": uname,
            "nickname": str(aw_au.get("nickname") or uname),
            "avatarLarger": au_avatar,
        },
    }


def _fetch_tikhub_multi_awemes(
    video_ids: List[str],
    sec_uid: str = "",
    unique_id: str = "",
    start_cursor_ms: int = 0,
    force_channel_fetch: bool = False,
) -> Dict[str, Dict[str, Any]]:
    """
    Lấy group_id, region & NFF chuẩn Mobile với khóa trần chi phí cứng (~26đ = $0.001 / lượt quét kênh 18 video):
    - Dùng fetch_user_post_videos_v3 (count=20): trả đủ cả 20 video (hỗ trợ cả kênh US Oracle lẫn Global/VN/UK) chỉ trong ĐÚNG 1 request ($0.001 ~ 26đ).
    - Tuyệt đối KHÔNG gọi fetch_multi_video ($0.01) hay bắn hàng loạt fetch_one_video gây tốn tiền oan.
    """
    api_key = _get_tikhub_api_key()
    clean_ids = [str(v).strip() for v in video_ids if str(v).strip().isdigit()]
    clean_uname = str(unique_id or "").lstrip("@").strip()
    is_channel_scan = bool(sec_uid or clean_uname)
    if not api_key or (not clean_ids and not (force_channel_fetch and is_channel_scan)):
        return {}

    results: Dict[str, Dict[str, Any]] = {}
    cost_ctx = _get_scan_cost_ctx()
    cost_lock = threading.Lock()

    def _add_api_cost(usd_val: float) -> None:
        if cost_ctx is not None:
            with cost_lock:
                cost_ctx["cost_usd"] = round(float(cost_ctx.get("cost_usd") or 0.0) + usd_val, 6)
                cost_ctx["api_calls"] = int(cost_ctx.get("api_calls") or 0) + 1

    # 1. Quét kênh (>= 1 video): gọi fetch_user_post_videos_v3 ($0.001 / 20 video ~ 26 VNĐ cho cả kênh 18 video!)
    if is_channel_scan:
        clean_id_set = set(clean_ids)
        cur_val = int(start_cursor_ms or 0)
        # Lượt đầu cố định 1 trang (20 video = $0.001 ~ 26đ); chỉ cho tối đa 2 trang nếu lật trang sâu
        max_pages = 1 if cur_val == 0 else 2
        for _page_idx in range(max_pages):
            if clean_ids and all(vid in results for vid in clean_ids):
                break
            req_params: Dict[str, Any] = {"count": 20, "max_cursor": cur_val, "sort_type": 0}
            if sec_uid:
                req_params["sec_user_id"] = sec_uid
            else:
                req_params["unique_id"] = clean_uname
            try:
                r_post = requests.get(
                    "https://api.tikhub.io/api/v1/tiktok/app/v3/fetch_user_post_videos_v3",
                    params=req_params,
                    headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
                    timeout=14,
                )
                if r_post.status_code == 200:
                    _add_api_cost(0.001)
                    p_data = (r_post.json() or {}).get("data") or {}
                    aw_list = p_data.get("aweme_list") if isinstance(p_data, dict) else (p_data if isinstance(p_data, list) else [])
                    before_hits = sum(1 for vid in clean_id_set if vid in results)
                    if aw_list:
                        _cache_and_collect_awemes(aw_list, results)
                        if cur_val == 0:
                            c_key = sec_uid or clean_uname.lower()
                            with _TIKHUB_CHANNEL_MOBILE_CACHE_LOCK:
                                if len(_TIKHUB_CHANNEL_MOBILE_CACHE) >= 150:
                                    oldest_k = min(_TIKHUB_CHANNEL_MOBILE_CACHE.items(), key=lambda kv: kv[1][0])[0]
                                    _TIKHUB_CHANNEL_MOBILE_CACHE.pop(oldest_k, None)
                                _TIKHUB_CHANNEL_MOBILE_CACHE[c_key] = (time.time(), list(aw_list))
                    after_hits = sum(1 for vid in clean_id_set if vid in results)
                    has_more_p = bool(p_data.get("has_more")) if isinstance(p_data, dict) else False
                    next_cur_p = int(p_data.get("max_cursor") or 0) if isinstance(p_data, dict) else 0
                    if sec_uid and next_cur_p > 0:
                        _TIKHUB_SECUID_NEXT_CURSOR[sec_uid] = next_cur_p
                    if not aw_list or (after_hits == before_hits) or not has_more_p or next_cur_p <= 0 or next_cur_p == cur_val:
                        break
                    cur_val = next_cur_p
                else:
                    break
            except Exception:
                break
        # Khóa cứng chi phí: Khi quét kênh chỉ dùng đúng cổng v3 ($0.001 ~ 26đ), KHÔNG fallback bắn lẻ 18 video!
        return results

    # 2. Trường hợp khách dán lẻ đúng 1 link / ID video duy nhất (không phải quét kênh): 1 request = $0.001 (~26đ)
    vid_single = clean_ids[0]
    try:
        resp = requests.get(
            "https://api.tikhub.io/api/v1/tiktok/app/v3/fetch_one_video_v3",
            params={"aweme_id": vid_single, "region": "US"},
            headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
            timeout=8,
        )
        if resp.status_code == 200:
            _add_api_cost(0.001)
            d = (resp.json() or {}).get("data") or {}
            if isinstance(d, dict):
                aw = d.get("aweme_detail") if isinstance(d.get("aweme_detail"), dict) else d
                if aw.get("aweme_id") or aw.get("id"):
                    _cache_and_collect_awemes([aw], results)
    except Exception:
        pass
    return results


def sync_items_tikhub_groupid(
    raw_items: List[Dict[str, Any]],
    tkm_cache: Optional[Dict[str, Any]] = None,
    sec_uid: str = "",
    unique_id: str = "",
    is_load_more: bool = False,
    *,
    merge_missing_from_mobile: bool = False,
    max_merged_items: int = 0,
    expected_total_videos: int = 0,
    web_total_fetched: int = 0,
    web_reached_end: bool = False,
    author_uid: str = "",
) -> None:
    """Đồng bộ trực tiếp group_id, region và cờ is_nff_or_nr cho danh sách video (ưu tiên cache 0đ trước)."""
    if not raw_items:
        return
    p_cache = _load_persistent_groupid_cache()
    tkm_map = tkm_cache or {}
    missing_ids: List[str] = []
    seen_missing = set()

    for it in raw_items:
        aid = str(it.get("id") or it.get("aweme_id") or it.get("item_id") or "").strip()
        if not aid:
            continue

        # Bắt Duet / Stitch gốc từ Web nếu có
        duet_info = it.get("duetInfo") if isinstance(it.get("duetInfo"), dict) else {}
        duet_from = str(duet_info.get("duetFromId") or "").strip()
        if duet_from and duet_from != "0" and duet_from != aid and len(duet_from) >= 15:
            if not it.get("group_id"):
                it["group_id"] = duet_from

        # Kiểm tra cache groupid_cache.json trước
        c_entry = p_cache.get(aid)
        if isinstance(c_entry, dict) and c_entry.get("group_id"):
            it["group_id"] = str(c_entry["group_id"])
            c_ctx = _get_scan_cost_ctx()
            if c_ctx is not None:
                c_ctx["cached_hits"] = int(c_ctx.get("cached_hits") or 0) + 1
            c_reg = normalize_country_code(c_entry.get("region"))
            if len(c_reg) == 2 and c_reg not in ("EU", "XO"):
                it["region"] = c_reg
            if c_entry.get("is_nff_or_nr") is True:
                it["is_nff_or_nr"] = True
            if c_entry.get("quality") and not it.get("quality"):
                it["quality"] = str(c_entry["quality"])
            if not it.get("duration") and int(c_entry.get("dur_ms") or 0) > 0:
                it["duration"] = int(c_entry["dur_ms"])
            continue

        existing_gid = str(it.get("group_id") or it.get("groupId") or (tkm_map.get(aid) or {}).get("group_id") or "").strip()
        if existing_gid and existing_gid not in ("0", "None", "null"):
            continue

        if aid not in seen_missing:
            seen_missing.add(aid)
            missing_ids.append(aid)

    start_cur_ms = 0
    if is_load_more and sec_uid:
        saved_cur = int(_TIKHUB_SECUID_NEXT_CURSOR.get(sec_uid) or 0)
        if saved_cur > 0:
            start_cur_ms = saved_cur
        else:
            newest_ct = max(
                (int(x.get("createTime") or x.get("create_time") or x.get("post_time") or 0) for x in raw_items),
                default=0,
            )
            if newest_ct > 1_000_000_000:
                start_cur_ms = (newest_ct + 1) * 1000

    fetched_awemes: Dict[str, Dict[str, Any]] = {}
    has_tikhub_key = bool(_get_tikhub_api_key())
    cached_mobile_map: Dict[str, Dict[str, Any]] = {}
    cached_min_id = 0
    if not is_load_more and (sec_uid or unique_id):
        c_key = sec_uid or str(unique_id or "").lstrip("@").strip().lower()
        with _TIKHUB_CHANNEL_MOBILE_CACHE_LOCK:
            cached_pair = _TIKHUB_CHANNEL_MOBILE_CACHE.get(c_key)
        if cached_pair and (time.time() - float(cached_pair[0])) < 600:
            for aw in cached_pair[1]:
                if isinstance(aw, dict):
                    aw_id = str(aw.get("aweme_id") or aw.get("id") or "").strip()
                    if aw_id:
                        cached_mobile_map[aw_id] = aw
            nums = [int(k) for k in cached_mobile_map if k.isdigit()]
            if nums:
                cached_min_id = min(nums)

    need_live_for_missing = bool(missing_ids) and (
        not cached_mobile_map
        or any(
            m_id not in cached_mobile_map
            and (not m_id.isdigit() or cached_min_id == 0 or int(m_id) >= cached_min_id)
            for m_id in missing_ids
        )
    )
    if need_live_for_missing and has_tikhub_key:
        fetched_awemes = _fetch_tikhub_multi_awemes(missing_ids, sec_uid=sec_uid, unique_id=unique_id, start_cursor_ms=start_cur_ms)
    elif cached_mobile_map:
        fetched_awemes = cached_mobile_map
    elif merge_missing_from_mobile and not is_load_more and (sec_uid or unique_id) and has_tikhub_key:
        web_incomplete = bool(
            expected_total_videos > 0
            and (
                (web_reached_end and web_total_fetched < expected_total_videos)
                or len(raw_items) < min(max_merged_items or 18, expected_total_videos)
            )
        )
        cached_missing_for_uid = False
        clean_au_uid = str(author_uid or "").strip()
        if clean_au_uid and clean_au_uid != "---":
            existing_id_set = {
                str(x.get("id") or x.get("aweme_id") or x.get("item_id") or "").strip()
                for x in raw_items
                if isinstance(x, dict)
            }
            min_existing_id = min((int(x) for x in existing_id_set if x.isdigit()), default=0)
            if min_existing_id > 0:
                for k_cache, v_cache in p_cache.items():
                    if (
                        isinstance(v_cache, dict)
                        and str(v_cache.get("author_uid") or "") == clean_au_uid
                        and k_cache not in existing_id_set
                        and k_cache.isdigit()
                        and int(k_cache) >= min_existing_id
                    ):
                        cached_missing_for_uid = True
                        break
        if web_incomplete or cached_missing_for_uid:
            fetched_awemes = _fetch_tikhub_multi_awemes(
                [],
                sec_uid=sec_uid,
                unique_id=unique_id,
                start_cursor_ms=0,
                force_channel_fetch=True,
            )

    if not fetched_awemes:
        return

    for it in raw_items:
        aid = str(it.get("id") or it.get("aweme_id") or it.get("item_id") or "").strip()
        aw = fetched_awemes.get(aid)
        if not isinstance(aw, dict):
            continue
        gid = str(aw.get("group_id") or aw.get("groupId") or "").strip()
        if gid and gid not in ("0", "None", "null"):
            it["group_id"] = gid
        reg = normalize_country_code(aw.get("region"))
        if len(reg) == 2:
            it["region"] = reg
        aw_au = aw.get("author") if isinstance(aw.get("author"), dict) else {}
        au_reg = normalize_country_code(aw_au.get("region") or aw_au.get("account_region") or "")
        if len(au_reg) == 2 and au_reg not in ("NONE", "AUTO", "EU", "XO"):
            it["author_region"] = au_reg
            it["author_country_source"] = "author_profile"
        if aw.get("is_nff_or_nr") is True:
            it["is_nff_or_nr"] = True
        aw_vid = aw.get("video") if isinstance(aw.get("video"), dict) else {}
        q_lbl = _extract_aweme_quality_label(aw_vid)
        if q_lbl:
            it["quality"] = q_lbl
        if not it.get("duration") and int(aw_vid.get("duration") or 0) > 0:
            it["duration"] = int(aw_vid["duration"])

    if merge_missing_from_mobile and fetched_awemes:
        existing_ids = {
            str(x.get("id") or x.get("aweme_id") or x.get("item_id") or "").strip()
            for x in raw_items
            if isinstance(x, dict)
        }
        newest_existing_ct = max(
            (int(x.get("createTime") or x.get("create_time") or x.get("post_time") or 0) for x in raw_items if isinstance(x, dict)),
            default=0,
        )
        added_count = 0
        for aid, aw in fetched_awemes.items():
            if not aid or aid in existing_ids or not isinstance(aw, dict):
                continue
            aw_ct = int(aw.get("create_time") or 0)
            if is_load_more and newest_existing_ct > 0 and aw_ct > newest_existing_ct:
                continue
            raw_items.append(_normalize_tikhub_aweme_to_raw_item(aw, default_username=unique_id))
            existing_ids.add(aid)
            added_count += 1
        if added_count > 0:
            def _sort_key_raw(x: Dict[str, Any]) -> Tuple[int, int, int]:
                pinned = 0 if (x.get("isPinnedItem") or int(x.get("is_top") or 0) > 0) else 1
                ct_v = int(x.get("createTime") or x.get("create_time") or x.get("post_time") or 0)
                id_s = str(x.get("id") or x.get("aweme_id") or x.get("item_id") or "").strip()
                id_n = int(id_s) if id_s.isdigit() else 0
                return (pinned, -ct_v, -id_n)

            raw_items.sort(key=_sort_key_raw)
            if max_merged_items > 0 and len(raw_items) > max_merged_items:
                del raw_items[max_merged_items:]

class TikTokPlaywrightWorker:
    """
    Browser Worker chạy nền duy nhất (Singleton) giữ Chromium luôn mở sẵn.
    Bỏ qua toàn bộ thời gian khởi động browser (tiết kiệm 2-3s mỗi lượt quét).
    """
    _instance = None
    _lock = threading.Lock()

    def __init__(self):
        self.playwright = None
        self.browser = None
        self._is_ready = False
        self._init_error = None
        self.executor = ThreadPoolExecutor(max_workers=1)
        self.executor.submit(self._init_browser)

    @classmethod
    def get_instance(cls):
        with cls._lock:
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance

    def _init_browser(self):
        try:
            from playwright.sync_api import sync_playwright
            if self.browser:
                try:
                    self.browser.close()
                except Exception:
                    pass
            if self.playwright:
                try:
                    self.playwright.stop()
                except Exception:
                    pass
            self.playwright = sync_playwright().start()
            self.browser = self.playwright.chromium.launch(
                headless=True,
                args=[
                    "--disable-blink-features=AutomationControlled",
                    "--no-sandbox",
                    "--disable-setuid-sandbox",
                    "--disable-dev-shm-usage",
                    "--disable-gpu",
                    "--disable-extensions",
                ]
            )
            self._is_ready = True
            self._init_error = None
            print("[PlaywrightWorker] Khởi động Chromium browser worker siêu tốc thành công.")
        except Exception as e:
            self._is_ready = False
            self._init_error = f"{type(e).__name__}: {str(e)}"
            print(f"[PlaywrightWorker] Lỗi khởi tạo browser: {e}")

    def fetch_channel(
        self,
        url: str,
        cookie_str: str = "",
        proxy_str: str = "",
        max_videos: int = 18,
        channel_info: Optional[Dict[str, Any]] = None
    ) -> List[Dict[str, Any]]:
        try:
            future = self.executor.submit(self._task_scrape, url, cookie_str, proxy_str, max_videos, channel_info)
            return future.result(timeout=25)
        except Exception as e:
            print(f"[PlaywrightWorker] Lỗi fetch_channel: {e}")
            try:
                self.executor.submit(self._init_browser)
            except Exception:
                pass
            return []

    def _task_scrape(
        self,
        url: str,
        cookie_str: str,
        proxy_str: str,
        max_videos: int,
        channel_info: Optional[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        if not self.browser or not self.browser.is_connected():
            self._init_browser()
        if not self.browser:
            return []

        captured_items = []
        captured_seen = set()
        ctx = None
        try:
            ctx_opts = {
                "user_agent": DEFAULT_UA,
                "viewport": {"width": 1280, "height": 720},
                "locale": "en-US",
                "timezone_id": "America/New_York",
            }
            if proxy_str:
                p_clean = proxy_str.strip()
                if not p_clean.startswith(("http://", "https://", "socks5://")):
                    p_clean = f"http://{p_clean}"
                ctx_opts["proxy"] = {"server": p_clean}

            ctx = self.browser.new_context(**ctx_opts)
            if cookie_str:
                cookie_list = []
                for part in cookie_str.split(";"):
                    if "=" in part:
                        k, v = part.strip().split("=", 1)
                        cookie_list.append({
                            "name": k.strip(),
                            "value": v.strip(),
                            "domain": ".tiktok.com",
                            "path": "/"
                        })
                if cookie_list:
                    try:
                        ctx.add_cookies(cookie_list)
                    except Exception:
                        pass

            page = ctx.new_page()

            try:
                page.add_init_script("""
                    Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
                    window.chrome = { runtime: {} };
                """)
            except Exception:
                pass

            def block_unneeded(route):
                try:
                    rt = route.request.resource_type
                    if rt in ["media"]:
                        route.abort()
                    else:
                        route.continue_()
                except Exception:
                    try:
                        route.continue_()
                    except Exception:
                        pass

            page.route("**/*", block_unneeded)

            def on_resp(r):
                if "/api/post/item_list/" in str(r.url):
                    try:
                        d = r.json()
                        items = d.get("itemList") or d.get("items") or []
                        for it in items:
                            iid = str(it.get("id") or it.get("aweme_id") or "")
                            if iid and iid not in captured_seen:
                                captured_seen.add(iid)
                                captured_items.append(it)
                    except Exception:
                        pass

            page.on("response", on_resp)

            try:
                page.goto(url, wait_until="domcontentloaded", timeout=15000)
            except Exception:
                pass

            # Chờ gói tin API đầu tiên (lên đến 6s)
            for _ in range(60):
                if captured_items:
                    page.wait_for_timeout(200)
                    break
                page.wait_for_timeout(100)

            # Nếu chưa có item, di chuyển chuột nhẹ để kích hoạt event scroll/lazy-load của TikTok
            if not captured_items:
                try:
                    page.mouse.move(500, 300)
                    page.mouse.wheel(0, 800)
                except Exception:
                    pass
                for _ in range(30):
                    if captured_items:
                        page.wait_for_timeout(200)
                        break
                    page.wait_for_timeout(100)

            # Cuộn thêm nếu cần thêm video và chưa đủ số lượng
            if len(captured_items) < max_videos:
                idle_rounds = 0
                last_len = len(captured_items)
                try:
                    page.mouse.move(600, 400)
                except Exception:
                    pass
                while len(captured_items) < max_videos and idle_rounds < 4:
                    try:
                        page.mouse.wheel(0, 3500)
                        page.keyboard.press("PageDown")
                        page.wait_for_timeout(650)
                        if len(captured_items) > last_len:
                            last_len = len(captured_items)
                            idle_rounds = 0
                        else:
                            idle_rounds += 1
                    except Exception:
                        break

            if channel_info is not None and (not channel_info.get("avatar") or not channel_info.get("followers")):
                try:
                    dom_data = page.evaluate("""() => {
                        const img = document.querySelector('img[class*="avatar"], [data-e2e="user-avatar"] img, img[alt*="avatar"]');
                        const followers = document.querySelector('[data-e2e="followers-count"]')?.textContent?.trim() || "";
                        const nick = document.querySelector('[data-e2e="user-subtitle"], [data-e2e="user-title"]')?.textContent?.trim() || "";
                        return {
                            avatar: img ? (img.currentSrc || img.src) : "",
                            followers: followers,
                            nickname: nick
                        };
                    }""")
                    if isinstance(dom_data, dict):
                        if dom_data.get("avatar") and not channel_info.get("avatar"):
                            channel_info["avatar"] = dom_data["avatar"]
                        if dom_data.get("nickname") and (not channel_info.get("nickname") or channel_info.get("nickname") == channel_info.get("uniqueId")):
                            channel_info["nickname"] = dom_data["nickname"]
                        if dom_data.get("followers") and not channel_info.get("followers"):
                            try:
                                f_str = dom_data["followers"].upper().replace(" ", "").replace(",", "")
                                mult = 1
                                if f_str.endswith("K"):
                                    mult = 1000
                                    f_str = f_str[:-1]
                                elif f_str.endswith("M"):
                                    mult = 1000000
                                    f_str = f_str[:-1]
                                elif f_str.endswith("B"):
                                    mult = 1000000000
                                    f_str = f_str[:-1]
                                channel_info["followers"] = int(float(f_str) * mult)
                            except Exception:
                                pass
                except Exception:
                    pass

        except Exception as e:
            print(f"[PlaywrightWorker] Lỗi scrape: {e}")
        finally:
            if ctx:
                try:
                    ctx.close()
                except Exception:
                    pass

        return captured_items

def fetch_external_channel_videos_playwright(
    channel_url: str,
    cookie_str: str = "",
    proxy_str: str = "",
    max_videos: int = 18,
    channel_info: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Mở Playwright với Browser Worker siêu tốc (quét chỉ trong 2-3s)."""
    worker = TikTokPlaywrightWorker.get_instance()
    return worker.fetch_channel(
        channel_url,
        cookie_str=cookie_str,
        proxy_str=proxy_str,
        max_videos=max_videos,
        channel_info=channel_info,
    )


def fetch_external_channel_videos_creator_api(
    sec_uid: str,
    cookie_str: str,
    ua_str: str = "",
    proxy_str: str = "",
    max_videos: int = 18,
    max_cursor: int = 0,
    result_meta: Optional[Dict[str, Any]] = None
) -> List[Dict[str, Any]]:
    """Quét video siêu tốc qua API creator/item_list (0.5s - 1.5s, không tốn RAM Playwright).
    result_meta["confirmed_empty"] = True khi TikTok trả statusCode=0 nhưng không có video công khai nào
    (kênh để toàn bộ video ở chế độ Bạn bè / Riêng tư)."""
    if not sec_uid or not cookie_str:
        return []
    
    all_items = []
    raw_mc = int(max_cursor or 0)
    cursor = str(raw_mc) if raw_mc >= 1_000_000_000 else "0"
    user_agent = ua_str or DEFAULT_UA
    
    proxies = {}
    if proxy_str:
        p_c = proxy_str.strip()
        if not p_c.startswith(("http://", "https://", "socks5://")):
            p_c = f"http://{p_c}"
        proxies = {"http": p_c, "https": p_c}

    s = requests.Session()
    if proxies:
        s.proxies.update(proxies)

    max_loops = max(1, (max_videos // 15) + 1)
    for _ in range(max_loops):
        vfp = "verify_" + "".join(random.choices(string.hexdigits, k=7))
        query_params = {
            "aid": "1988",
            "app_language": "en",
            "app_name": "tiktok_web",
            "browser_language": "en-US",
            "browser_name": "Mozilla",
            "browser_online": "true",
            "browser_platform": "Win32",
            "browser_version": "5.0 (Windows)",
            "channel": "tiktok_web",
            "cookie_enabled": "true",
            "count": "15",
            "cursor": str(cursor),
            "device_id": str(random.randint(10**18, 10**19)),
            "device_platform": "web_pc",
            "focus_state": "true",
            "from_page": "user",
            "history_len": "2",
            "is_fullscreen": "false",
            "is_page_visible": "true",
            "language": "en",
            "os": "windows",
            "priority_region": "",
            "referer": "",
            "region": "US",
            "screen_height": "1080",
            "screen_width": "1920",
            "secUid": sec_uid,
            "type": "1",
            "tz_name": "UTC",
            "verifyFp": vfp,
            "webcast_language": "en",
        }
        api_url = f"https://www.tiktok.com/api/creator/item_list/?{urllib.parse.urlencode(query_params)}"
        headers = {
            "User-Agent": user_agent,
            "Cookie": cookie_str,
            "Referer": "https://www.tiktok.com/"
        }
        try:
            r = s.get(api_url, headers=headers, timeout=8)
            if r.status_code == 200:
                data = r.json()
                items = data.get("itemList") or []
                if not items:
                    if (not all_items and str(cursor) == str(max_cursor or 0)
                            and str(data.get("statusCode", data.get("status_code", ""))) == "0"
                            and result_meta is not None):
                        result_meta["confirmed_empty"] = True
                    if result_meta is not None:
                        result_meta["reached_end"] = True
                    break
                for it in items:
                    iid = str(it.get("id") or "")
                    if iid and not any(str(x.get("id")) == iid for x in all_items):
                        all_items.append(it)
                if result_meta is not None and (not data.get("hasMore") or len(items) < 15):
                    result_meta["reached_end"] = True
                if len(all_items) >= max_videos:
                    break
                last_ts = items[-1].get("createTime")
                if last_ts:
                    cursor = str(int(last_ts) * 1000)
                else:
                    break
            else:
                break
        except Exception:
            break

    return all_items

_BORROWED_POOL_CACHE: Dict[str, Any] = {"ts": 0.0, "pool": []}
_DEAD_PROXIES: set = set()

def _filter_pool_tuples(raw_pool: List[Tuple[str, str, str, str]], exclude_username: str = "") -> List[Tuple[str, str, str]]:
    ex_u = str(exclude_username or "").lstrip("@").strip().lower()
    out = [
        (ck, ua, px)
        for (ck, ua, px, own) in raw_pool
        if not (ex_u and own and own == ex_u)
    ]
    random.shuffle(out)
    return out


def get_borrowed_cookies_pool(exclude_username: str = "") -> List[Tuple[str, str, str]]:
    """
    Thu thập danh sách các cookie hợp lệ từ Studio Web, ConfigStore và cookie_pool.json (đã xáo trộn)
    để xoay vòng khi quét kênh ngoài, tránh chết 1 cookie hoặc bị TikTok giới hạn tốc độ.
    Có cache RAM 120s để không phải giải mã DPAPI / đọc đĩa lại mỗi lần quét.
    Loại trừ cookie thuộc chính exclude_username nếu được chỉ định.
    """
    now_t = time.time()
    cached_list = _BORROWED_POOL_CACHE.get("pool") or []
    if cached_list and (now_t - float(_BORROWED_POOL_CACHE.get("ts") or 0)) < 120:
        return _filter_pool_tuples(cached_list, exclude_username=exclude_username)

    pool_out: List[Tuple[str, str, str, str]] = []
    seen_sids = set()

    def _add_cand(ck_raw: str, ua_val: str = "", px_val: str = "", owner_uname: str = ""):
        if not ck_raw or len(ck_raw) < 30:
            return
        ck_str = _cookie_to_header_str(ck_raw)
        if "sessionid=" not in ck_str and "sessionid_ss=" not in ck_str:
            return
        m_s = re.search(r"sessionid(?:_ss)?=([0-9a-zA-Z_-]{8,})", ck_str)
        sid_key = m_s.group(1) if m_s else ck_str[:48]
        if sid_key in seen_sids:
            return
        seen_sids.add(sid_key)
        clean_own = str(owner_uname or "").lstrip("@").strip().lower()
        pool_out.append((ck_str, ua_val or DEFAULT_UA, px_val or "", clean_own))

    # 1. Các nick đã đăng nhập trên Web (ACTIVE_STUDIO_ACCOUNTS)
    try:
        import studio_engine
        for k_s, s_entry in list((studio_engine.ACTIVE_STUDIO_ACCOUNTS or {}).items()):
            if isinstance(s_entry, dict) and s_entry.get("cookie"):
                acc_obj = s_entry.get("account") or {}
                own_s = acc_obj.get("uniqueId") or acc_obj.get("username") or (k_s if not str(k_s).isdigit() else "")
                _add_cand(s_entry["cookie"], DEFAULT_UA, "", owner_uname=str(own_s))
    except Exception:
        pass

    # 2. Kho ConfigStore của tool desktop (nếu có)
    try:
        if ConfigStore:
            store = ConfigStore()
            _, accs = store.load()
            for a in accs:
                c = getattr(a, "tiktok_cookie", "")
                if c:
                    if c.startswith("dpapi:") and unprotect_secret:
                        try:
                            c = unprotect_secret(c)
                        except Exception:
                            continue
                    own_a = getattr(a, "username", "") or getattr(a, "name", "") or ""
                    _add_cand(c, getattr(a, "user_agent", "") or DEFAULT_UA, "", owner_uname=str(own_a))
    except Exception as e:
        print(f"[BorrowCookie] Lỗi mượn cookie từ tool: {e}")

    # 3. Kho cookie_pool.json
    try:
        pool_file = Path(__file__).resolve().parent / "cookie_pool.json"
        if pool_file.exists():
            data = json.loads(pool_file.read_text(encoding="utf-8"))
            if data.get("cookie"):
                _add_cand(data["cookie"], data.get("user_agent", DEFAULT_UA), "", owner_uname="")
            for acc_k, a_info in (data.get("accounts") or {}).items():
                if isinstance(a_info, dict) and a_info.get("cookie"):
                    own_p = a_info.get("username") or acc_k or ""
                    _add_cand(a_info["cookie"], a_info.get("user_agent", DEFAULT_UA), "", owner_uname=str(own_p))
    except Exception as e:
        print(f"[BorrowCookie] Lỗi đọc cookie_pool.json: {e}")

    env_c = os.getenv("TIKTOK_COOKIE", "")
    if env_c:
        _add_cand(env_c, DEFAULT_UA, "", owner_uname="")

    if pool_out:
        _BORROWED_POOL_CACHE["ts"] = now_t
        _BORROWED_POOL_CACHE["pool"] = list(pool_out)
    return _filter_pool_tuples(pool_out, exclude_username=exclude_username)

def get_borrowed_cookie(exclude_username: str = "") -> Tuple[str, str, str]:
    """Chọn ngẫu nhiên 1 cookie hợp lệ từ kho xoay vòng."""
    cands = get_borrowed_cookies_pool(exclude_username=exclude_username)
    if cands:
        return cands[0]
    return "", "", ""


def _resolve_query_target(raw_query: str, ua_str: str = "") -> Tuple[str, str, Optional[Dict[str, Any]]]:
    """
    Hỗ trợ mọi định dạng đầu vào: @username, link kênh, link video đầy đủ,
    link rút gọn (vt.tiktok.com / vm.tiktok.com), hoặc ID video 17-21 chữ số.
    Trả về: (username, target_video_id, fallback_video_dict)
    """
    q = str(raw_query or "").strip()
    if not q:
        return "", "", None

    ua = ua_str or DEFAULT_UA
    target_vid = ""
    fallback_it = None

    # 1. Nếu là link rút gọn (vt.tiktok.com / vm.tiktok.com / tiktok.com/t/)
    if re.search(r"https?://(?:vt|vm)\.tiktok\.com/|tiktok\.com/t/", q, re.I):
        try:
            r_red = requests.get(q, headers={"User-Agent": ua}, allow_redirects=True, timeout=8)
            if r_red.url and "tiktok.com" in r_red.url:
                q = r_red.url
        except Exception:
            pass

    # 2. Trích xuất video ID nếu có trong URL hoặc chuỗi số thuần 17-21 chữ số
    m_url_vid = re.search(r"tiktok\.com/@([^/?#]+)/(?:video|photo)/(\d{15,22})", q)
    if m_url_vid:
        return m_url_vid.group(1).strip().lstrip("@"), m_url_vid.group(2), None

    m_any_vid = re.search(r"/(?:video|photo|v)/(\d{15,22})", q)
    if m_any_vid:
        target_vid = m_any_vid.group(1)
    elif re.fullmatch(r"\d{17,22}", q):
        target_vid = q

    # Nếu chỉ có ID video mà chưa biết username -> tra ngược tác giả siêu tốc
    if target_vid:
        uname_found = ""
        try:
            ck_b, _, _ = get_borrowed_cookie()
            h_vid = {"User-Agent": ua, "Referer": "https://www.tiktok.com/"}
            if ck_b:
                h_vid["Cookie"] = ck_b
            r_vp = requests.get(f"https://www.tiktok.com/@tiktok/video/{target_vid}", headers=h_vid, allow_redirects=True, timeout=8)
            m_u = re.search(r"tiktok\.com/@([^/?#]+)/(?:video|photo)/", r_vp.url or "")
            if m_u and m_u.group(1) != "tiktok":
                uname_found = m_u.group(1)
            m_rehyd = re.search(r'<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)</script>', r_vp.text or "")
            if m_rehyd:
                sc = json.loads(m_rehyd.group(1)).get("__DEFAULT_SCOPE__", {}).get("webapp.video-detail", {})
                ist = (sc.get("itemInfo") or {}).get("itemStruct") or {}
                if ist and ist.get("id"):
                    fallback_it = ist
                    au = (ist.get("author") or {}).get("uniqueId") or ""
                    if au:
                        uname_found = au
        except Exception:
            pass

        if not uname_found:
            try:
                r_wm = requests.get("https://www.tikwm.com/api/", params={"url": target_vid}, timeout=8).json()
                wm_d = r_wm.get("data") or {}
                au = (wm_d.get("author") or {}).get("unique_id") or ""
                if au:
                    uname_found = au
                if wm_d.get("id"):
                    fallback_it = {
                        "id": str(wm_d.get("id")),
                        "desc": wm_d.get("title") or "",
                        "createTime": wm_d.get("create_time") or 0,
                        "duration": wm_d.get("duration") or 0,
                        "region": wm_d.get("region") or "",
                        "cover_url": wm_d.get("origin_cover") or wm_d.get("cover") or "",
                        "play_count": wm_d.get("play_count") or 0,
                        "digg_count": wm_d.get("digg_count") or 0,
                        "comment_count": wm_d.get("comment_count") or 0,
                        "share_count": wm_d.get("share_count") or 0,
                        "collect_count": wm_d.get("collect_count") or 0,
                        "is_nff_or_nr": bool(wm_d.get("is_nff_or_nr")),
                        "author": {
                            "uniqueId": au,
                            "nickname": (wm_d.get("author") or {}).get("nickname") or au,
                            "avatarLarger": (wm_d.get("author") or {}).get("avatar") or "",
                        },
                    }
            except Exception:
                pass
        return uname_found.strip().lstrip("@"), target_vid, fallback_it

    # 3. Link kênh hoặc @username thông thường
    username = q
    if "tiktok.com/@" in q:
        username = q.split("tiktok.com/@")[-1].split("?")[0].split("#")[0].split("/")[0]
    elif "tiktok.com/" in q:
        p = q.split("tiktok.com/")[-1].split("?")[0].split("#")[0].split("/")[0]
        username = p.lstrip("@")
    else:
        username = q.lstrip("@")
    username = username.split("?")[0].split("#")[0].rstrip("/").strip().lstrip("@")
    return username, "", None

def fetch_channel_info_and_posts(
    channel_query: str,
    sec_uid: str = "",
    max_cursor: int = 0,
    cookie_str: str = "",
    ua_str: str = "",
    proxy_str: str = "",
    max_videos: int = 18,
    allow_paid_groupid: bool = False,
    allow_tool_self_cookies: bool = False,
) -> Dict[str, Any]:
    """
    Hàm kiểm tra trùng lặp & quét thông tin kênh TikTok.
    - Tự động nhận diện tài khoản trong ConfigStore (có cookie Studio) để quét án phạt & FYP chính xác 100% như tool.
    - Hỗ trợ lấy dữ liệu Check user (Tên, Handle, SĐT, Quốc gia, UID, Ngày tạo).
    - Hỗ trợ phân trang: mặc định quét 24 video, có thể quét thêm các đợt tiếp theo.
    """
    scan_cost_ctx = _reset_scan_cost_ctx()
    query = str(channel_query or "").strip()
    force_external = query.startswith("!")
    if force_external:
        query = query.lstrip("!").strip()
        cookie_str = ""
    username, target_vid, fallback_target_item = _resolve_query_target(query, ua_str or DEFAULT_UA)

    channel_info = {
        "uniqueId": username,
        "nickname": username,
        "avatar": "",
        "followers": 0,
        "videoCount": 0,
        "createDate": "—",
        "region": "US",
        "location_detail": "",
    }

    # Đối tượng thông tin Check User bên phải (SĐT mặc định là —)
    check_user_info = {
        "screen_name": username,
        "username": f"@{username}",
        "create_date": "—",
        "mobile": "—",
        "country": "United States",
        "uid": "---",
        "last_nickname_change": "—",
        "is_self": False,
    }

    matched_acc_cookie = cookie_str
    matched_acc_proxy = str(proxy_str or "").strip()
    matched_acc_ua = ua_str or DEFAULT_UA
    is_self_account = bool(matched_acc_cookie)

    # 1. Tìm trong ConfigStore của tool hoặc cookie_pool.json
    cookie_pool_data = {}
    try:
        pool_file = Path(__file__).resolve().parent / "cookie_pool.json"
        if pool_file.exists():
            cookie_pool_data = json.loads(pool_file.read_text(encoding="utf-8"))
    except Exception:
        pass

    if allow_tool_self_cookies and username and not matched_acc_cookie and not force_external:
        # A. Thử tìm trong ConfigStore (nếu chạy local)
        if ConfigStore:
            try:
                store = ConfigStore()
                _, accs = store.load()
                for a in accs:
                    un = str(getattr(a, "username", "") or getattr(a, "name", "")).lstrip("@").strip().lower()
                    if un and un == username.strip().lower():
                        is_self_account = True
                        matched_acc_cookie = getattr(a, "tiktok_cookie", "")
                        if getattr(a, "user_agent", ""):
                            matched_acc_ua = getattr(a, "user_agent", "")
                        break
            except Exception:
                pass

        # B. Thử tìm trong cookie_pool.json['accounts'] (chạy trên Render / Cloud)
        if not matched_acc_cookie and cookie_pool_data:
            accs_map = cookie_pool_data.get("accounts", {})
            u_clean = username.strip().lower()
            if u_clean in accs_map:
                a_info = accs_map[u_clean]
                is_self_account = True
                matched_acc_cookie = a_info.get("cookie", "")
                if a_info.get("user_agent"):
                    matched_acc_ua = a_info["user_agent"]
                if a_info.get("sec_uid") and not sec_uid:
                    sec_uid = a_info["sec_uid"]

        # C. Thử tìm trong phiên Studio Web đang hoạt động (studio_engine.ACTIVE_STUDIO_ACCOUNTS)
        if not matched_acc_cookie:
            try:
                import studio_engine
                u_clean = username.strip().lower()
                for s_info in list(getattr(studio_engine, "ACTIVE_STUDIO_ACCOUNTS", {}).values()):
                    if not isinstance(s_info, dict) or not s_info.get("cookie"):
                        continue
                    acc_obj = s_info.get("account") or {}
                    a_un = str(acc_obj.get("uniqueId") or acc_obj.get("username") or "").lstrip("@").strip().lower()
                    if a_un and a_un == u_clean:
                        is_self_account = True
                        matched_acc_cookie = s_info.get("cookie", "")
                        if acc_obj.get("sec_uid") and not sec_uid:
                            sec_uid = acc_obj["sec_uid"]
                        break
            except Exception:
                pass

    if matched_acc_cookie and isinstance(matched_acc_cookie, str) and matched_acc_cookie.startswith("dpapi:") and unprotect_secret:
        try:
            matched_acc_cookie = unprotect_secret(matched_acc_cookie)
        except Exception:
            pass

    effective_cookie = matched_acc_cookie or cookie_str or ""
    detected_account_country = ""

    # Cơ chế mượn cookie từ kho tool: Chỉ dùng để lấy passport nếu có (tuyệt đối không đụng vào cookie của chính user đang quét nếu không phải tuandzvcc)
    if not is_self_account and not effective_cookie:
        b_c, b_ua, b_px = get_borrowed_cookie(exclude_username="" if allow_tool_self_cookies else username)
        if b_c:
            effective_cookie = b_c
            matched_acc_ua = b_ua or matched_acc_ua
            if b_px and not matched_acc_proxy:
                matched_acc_proxy = b_px
            print(f"[CheckUser] Đã kích hoạt cơ chế mượn cookie từ kho tool để quét kênh ngoài @{username}")

    # 2. Nếu là nick trong tool, gọi Passport API lấy thông tin Check user chi tiết
    if is_self_account and effective_cookie:
        try:
            p_headers = {
                "User-Agent": matched_acc_ua,
                "Cookie": effective_cookie,
                "Accept": "application/json, text/plain, */*",
                "Referer": "https://www.tiktok.com/",
            }
            px_dict = {}
            if matched_acc_proxy and matched_acc_proxy.strip() in _DEAD_PROXIES:
                matched_acc_proxy = ""
            if matched_acc_proxy:
                p_c = matched_acc_proxy.strip()
                if not p_c.startswith(("http://", "https://", "socks5://")):
                    p_c = f"http://{p_c}"
                px_dict = {"http": p_c, "https": p_c}

            r_pass = None
            if px_dict:
                try:
                    r_pass = requests.get(
                        "https://www.tiktok.com/passport/web/account/info/",
                        headers=p_headers,
                        proxies=px_dict,
                        timeout=2.5
                    )
                except Exception:
                    _DEAD_PROXIES.add(matched_acc_proxy.strip())
                    matched_acc_proxy = ""
                    px_dict = {}
            if r_pass is None:
                r_pass = requests.get(
                    "https://www.tiktok.com/passport/web/account/info/",
                    headers=p_headers,
                    proxies=None,
                    timeout=6
                )
            if r_pass.status_code == 200:
                p_data = r_pass.json().get("data", {})
                if p_data:
                    check_user_info["is_self"] = True
                    p_name = p_data.get("screen_name") or p_data.get("nickname") or username
                    check_user_info["screen_name"] = p_name
                    channel_info["nickname"] = p_name

                    p_uname = str(p_data.get("username") or username).lstrip("@").strip()
                    check_user_info["username"] = f"@{p_uname}"
                    channel_info["uniqueId"] = p_uname

                    p_av = (
                        p_data.get("avatar_url")
                        or p_data.get("avatar_larger")
                        or p_data.get("avatar_medium")
                        or p_data.get("avatar_thumb")
                        or p_data.get("avatar_300x300")
                        or p_data.get("avatar_168x168")
                        or p_data.get("avatar")
                    )
                    if p_av and not channel_info.get("avatar"):
                        channel_info["avatar"] = p_av

                    if p_data.get("mobile"):
                        check_user_info["mobile"] = p_data["mobile"]
                    elif p_data.get("phone_collected"):
                        check_user_info["mobile"] = "Đã gắn"

                    p_c = (p_data.get("store_country") or p_data.get("country") or p_data.get("region") or "").strip().upper()
                    if p_c:
                        detected_account_country = p_c
                        check_user_info["country"] = format_full_country_display(p_c)

                    u_id_val = str(p_data.get("user_id") or "")
                    if u_id_val:
                        check_user_info["uid"] = u_id_val

                    c_ts = int(p_data.get("create_time") or 0)
                    if c_ts > 0:
                        c_date = datetime.datetime.fromtimestamp(c_ts).strftime("%d/%m/%Y")
                        check_user_info["create_date"] = c_date
                        channel_info["createDate"] = c_date
                    elif u_id_val:
                        sf = decode_snowflake_timestamp(u_id_val)
                        if sf:
                            check_user_info["create_date"] = sf
                            channel_info["createDate"] = sf

                    p_nm_ts = int(p_data.get("nickname_modify_time") or p_data.get("modify_time") or p_data.get("nickNameModifyTime") or 0)
                    if p_nm_ts > 0:
                        check_user_info["last_nickname_change"] = datetime.datetime.fromtimestamp(p_nm_ts).strftime("%d/%m/%Y")
        except Exception:
            pass

    # Nếu là nick trong tool mà chưa có Avatar, tự động lấy qua SSR Profile
    if is_self_account and not channel_info.get("avatar"):
        try:
            import studio_engine
            target_uname = (channel_info.get("uniqueId") or username).lstrip("@").strip()
            av_res = studio_engine.fetch_user_avatar(target_uname, cookie_str=effective_cookie, proxy=matched_acc_proxy)
            if av_res:
                channel_info["avatar"] = av_res
        except Exception:
            pass

    # 3. Kênh ngoài: Dùng requests lấy nhanh HTML trang chủ để lấy secUid & nickname
    ssr_status_code = -1
    ssr_video_count_known = False
    is_private_account = False
    if username and (not channel_info.get("avatar") or not channel_info.get("followers") or not sec_uid):
        try:
            s = requests.Session()
            s.headers.update({
                "User-Agent": matched_acc_ua,
                "Accept-Language": "en-US,en;q=0.9",
                "Referer": "https://www.tiktok.com/",
            })
            if matched_acc_proxy:
                p_c = matched_acc_proxy.strip()
                if not p_c.startswith(("http://", "https://", "socks5://")):
                    p_c = f"http://{p_c}"
                s.proxies.update({"http": p_c, "https": p_c})

            cookie_header = effective_cookie if effective_cookie else ""

            req_headers = {}
            if cookie_header:
                req_headers["Cookie"] = cookie_header

            r = s.get(f"https://www.tiktok.com/@{username}", headers=req_headers, timeout=8)
            html = r.text
            if html:
                m = re.search(r'<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)</script>', html)
                if m:
                    try:
                        u_json = json.loads(m.group(1))
                        scope = u_json.get("__DEFAULT_SCOPE__", {})
                        u_detail = scope.get("webapp.user-detail", {})
                        if u_detail.get("statusCode") is not None:
                            try:
                                ssr_status_code = int(u_detail.get("statusCode"))
                            except Exception:
                                pass
                        u_info = u_detail.get("userInfo", {})
                        u = u_info.get("user", {})
                        st = u_info.get("stats", {})

                        if u.get("privateAccount") is True or u.get("secret") is True or ssr_status_code == 10222:
                            is_private_account = True
                            check_user_info["is_private_account"] = True

                        if u.get("uniqueId"):
                            raw_u = str(u["uniqueId"]).lstrip("@").strip()
                            channel_info["uniqueId"] = raw_u
                            check_user_info["username"] = f"@{raw_u}"
                        if u.get("nickname"):
                            channel_info["nickname"] = u["nickname"]
                            check_user_info["screen_name"] = u["nickname"]
                        if u.get("avatarLarger") or u.get("avatarMedium"):
                            channel_info["avatar"] = u.get("avatarLarger") or u.get("avatarMedium") or ""
                        if st.get("followerCount") is not None:
                            channel_info["followers"] = int(st.get("followerCount") or 0)
                        if st.get("videoCount") is not None:
                            channel_info["videoCount"] = int(st.get("videoCount") or 0)
                            ssr_video_count_known = True
                        c_sec = u.get("secUid", "")
                        if c_sec:
                            sec_uid = c_sec

                        # Trích xuất UID ngay tại SSR
                        u_num = u.get("id") or u.get("uid") or ""
                        if u_num and check_user_info["uid"] in ("---", ""):
                            check_user_info["uid"] = str(u_num)

                        create_ts = int(u.get("createTime") or 0)
                        if create_ts > 0:
                            channel_info["createDate"] = datetime.datetime.fromtimestamp(create_ts).strftime("%d/%m/%Y")
                            check_user_info["create_date"] = channel_info["createDate"]
                        elif u_num:
                            sf_date = decode_snowflake_timestamp(u_num)
                            if sf_date:
                                channel_info["createDate"] = sf_date
                                check_user_info["create_date"] = sf_date

                        # Trích xuất thời điểm đổi nickname lần cuối (nếu có)
                        nick_mod = int(u.get("nickNameModifyTime") or u.get("nickNameModifyTs") or 0)
                        if nick_mod > 0:
                            check_user_info["last_nickname_change"] = datetime.datetime.fromtimestamp(nick_mod).strftime("%d/%m/%Y")
                        else:
                            check_user_info["last_nickname_change"] = "Chưa đổi lần nào"

                        # Chỉ lấy trường của đúng tài khoản đích; biz-context là vùng phục vụ, không phải quốc gia tài khoản.
                        if not detected_account_country:
                            detected_account_country = public_profile_country(html, username)
                    except Exception:
                        pass

                if not sec_uid and not m and ssr_status_code not in (10202, 10203, 10204, 10221, 10223):
                    m_sec = re.search(r'"secUid":"([^"]+)"', html)
                    if m_sec:
                        sec_uid = m_sec.group(1)
                    m_nick = re.search(r'"nickname":"([^"]+)"', html)
                    if m_nick:
                        channel_info["nickname"] = m_nick.group(1).encode("utf-8").decode("unicode_escape", errors="ignore")
                        check_user_info["screen_name"] = channel_info["nickname"]
                    m_avatar = re.search(r'"avatarLarger":"([^"]+)"', html) or re.search(r'"avatarThumb":"([^"]+)"', html)
                    if m_avatar:
                        channel_info["avatar"] = m_avatar.group(1).replace("\\u0026", "&")
                    m_fans = re.search(r'"followerCount":([0-9]+)', html)
                    if m_fans:
                        channel_info["followers"] = int(m_fans.group(1))
                    m_vids = re.search(r'"videoCount":([0-9]+)', html)
                    if m_vids:
                        channel_info["videoCount"] = int(m_vids.group(1))
                        ssr_video_count_known = True
                    if re.search(r'"privateAccount"\s*:\s*true', html):
                        is_private_account = True
                    m_uid = re.search(r'"userId":"([0-9]+)"', html) or re.search(r'"authorId":"([0-9]+)"', html)
                    if m_uid:
                        check_user_info["uid"] = m_uid.group(1)
                        if channel_info.get("createDate") in ("", "—"):
                            sf_date = decode_snowflake_timestamp(m_uid.group(1))
                            if sf_date:
                                channel_info["createDate"] = sf_date
                                check_user_info["create_date"] = sf_date
                    m_nick_mod = re.search(r'"nickNameModifyTime":([0-9]+)', html)
                    if m_nick_mod and check_user_info.get("last_nickname_change") in ("—", ""):
                        nm_ts = int(m_nick_mod.group(1))
                        if nm_ts > 0:
                            check_user_info["last_nickname_change"] = datetime.datetime.fromtimestamp(nm_ts).strftime("%d/%m/%Y")
                        else:
                            check_user_info["last_nickname_change"] = "Chưa đổi lần nào"
        except Exception:
            pass

    # TikTok can reject the cloud IP even when a channel is public. Verify the
    # profile through the paid provider before treating those SSR codes as final.
    if (not is_self_account and not sec_uid and not target_vid and allow_paid_groupid
            and username and (os.getenv('IS_CLOUD') or os.getenv('RENDER'))):
        profile = _fetch_tikhub_scan_profile(username, scan_cost_ctx)
        if profile:
            uid = str(profile['uid'])
            sec_uid = str(profile['sec_uid'])
            nickname = str(profile.get('nickname') or username)
            created = decode_snowflake_timestamp(uid) or channel_info['createDate']
            channel_info.update(nickname=nickname, avatar=_first_avatar_url(profile) or channel_info['avatar'],
                                followers=int(profile.get('follower_count') or 0), createDate=created)
            check_user_info.update(uid=uid, screen_name=nickname, create_date=created)
            if profile.get('aweme_count') is not None:
                channel_info['videoCount'] = int(profile['aweme_count'])
                ssr_video_count_known = True
            is_private_account = bool(profile.get('secret'))
            check_user_info['is_private_account'] = is_private_account
            detected_account_country = next((valid_country(profile.get(key))
                for key in ('region', 'country', 'account_region') if valid_country(profile.get(key))), '')

    # Nếu TikTok SSR đã xác nhận rõ tài khoản không tồn tại hoặc đã bị đình chỉ (10202, 10203, 10204, 10221, 10223) -> trả kết quả ngay ~0.8s, không chạy Playwright
    if not is_self_account and not sec_uid and not target_vid and ssr_status_code in (10202, 10203, 10204, 10221, 10223):
        print(f"[CheckDupWeb] @{username}: TikTok SSR trả mã {ssr_status_code} (không tồn tại / bị cấm) -> dừng ngay, bỏ qua Playwright")
        return {
            "success": False,
            "error": f"Không tìm thấy kênh hoặc tài khoản TikTok @{username} không tồn tại / đã bị đình chỉ!"
        }

    if detected_account_country and detected_account_country not in ("NONE", "AUTO", "EU") and not detected_account_country.endswith("_TTP"):
        channel_info["region"] = normalize_country_code(detected_account_country)
    else:
        channel_info["region"] = "US"

    reg_disp = format_full_country_display(channel_info["region"])
    channel_info["region_display"] = reg_disp
    check_user_info["country"] = reg_disp

    raw_items = []
    all_studio_items = []
    all_fetched_api_items = []
    has_more = False
    next_cursor = 0

    # 4. LẤY VIDEO & QUÉT ÁN PHẠT:
    # Trường hợp A: Tài khoản có trong hệ thống Tool hoặc gắn Cookie Studio (quét 100% án phạt, Quỹ BKT & FYP cả trên PC lẫn Cloud)
    did_self_penalty_sync = False

    def _run_self_penalty_and_crp_sync(target_items: list):
        nonlocal did_self_penalty_sync
        if not target_items or not allow_paid_groupid or not effective_cookie:
            return
        did_self_penalty_sync = True
        for _it in target_items:
            if isinstance(_it, dict) and not _it.get("aweme_id"):
                _cand = str(_it.get("item_id") or _it.get("id") or "").strip()
                if _cand:
                    _it["aweme_id"] = _cand

        def _run_fyp_sync():
            if sync_items_penalty_data:
                try:
                    sync_items_penalty_data(target_items, effective_cookie, matched_acc_ua, matched_acc_proxy, channel_info["region"])
                except Exception as pen_err:
                    print(f"[CheckDupWeb] Lỗi sync_items_penalty_data: {pen_err}")

        def _run_crp_sync():
            try:
                sync_items_crp_punishment_data(target_items, effective_cookie, matched_acc_ua, matched_acc_proxy, channel_info["region"])
            except Exception as crp_err:
                print(f"[CheckDupWeb] Lỗi sync_items_crp_punishment_data: {crp_err}")

        with ThreadPoolExecutor(max_workers=2) as sync_pool:
            f1 = sync_pool.submit(_run_fyp_sync)
            f2 = sync_pool.submit(_run_crp_sync)
            f1.result()
            f2.result()
        for _p in target_items:
            if _p.get("is_crp_punished"):
                _p["is_restored"] = False
                _p["isRestored"] = False
                if _p.get("crp_penalty_details") and not _p.get("has_penalty"):
                    _p["penalty_details"] = _p["crp_penalty_details"]
            _app_st, _app_lbl, _rest_val = resolve_item_appeal_status(_p)
            _p["appeal_status"] = _app_st
            _p["appeal_label"] = _app_lbl
            _p["is_restored"] = _rest_val

    if is_self_account and effective_cookie:
        try:
            posts_res = (
                api_get_post_list(
                    effective_cookie, matched_acc_ua, matched_acc_proxy,
                    sec_uid=sec_uid, max_cursor=max_cursor, count=50
                ) or {}
            ) if api_get_post_list else {}
            all_studio_items = posts_res.get("items") or []
            if not all_studio_items:
                try:
                    import studio_engine
                    st_res = studio_engine.get_studio_post_list(
                        effective_cookie, proxy=matched_acc_proxy, count=50, max_cursor=max_cursor, sec_uid=sec_uid
                    )
                    if st_res.get("items"):
                        all_studio_items = st_res["items"]
                        if st_res.get("author_avatar") and not channel_info.get("avatar"):
                            channel_info["avatar"] = st_res["author_avatar"]
                except Exception:
                    pass

            if all_studio_items:
                offset = int(max_cursor) if max_cursor > 0 else 0
                raw_items = all_studio_items[offset:offset + max_videos]
                next_cursor = offset + len(raw_items)
                total_vids = int(channel_info.get("videoCount") or 0)
                if total_vids <= 0:
                    total_vids = len(all_studio_items)
                    channel_info["videoCount"] = total_vids
                has_more = next_cursor < total_vids
                if posts_res.get("author_avatar") and not channel_info.get("avatar"):
                    channel_info["avatar"] = posts_res["author_avatar"]

                if raw_items and allow_paid_groupid:
                    _run_self_penalty_and_crp_sync(raw_items)
        except Exception as e_studio:
            print(f"[CheckDupWeb] Lỗi api_get_post_list: {e_studio}")

    # Kênh ngoài đã xác nhận chắc chắn từ SSR là chưa đăng video nào (videoCount == 0) hoặc là Tài khoản Riêng tư (privateAccount == True)
    # -> không gọi Creator API và tuyệt đối không chạy Playwright (~30s vô ích), trả kết quả tức thì (~0.8s)
    is_external_private_acc = bool(is_private_account and not is_self_account and not target_vid)
    is_zero_videos_confirmed = bool(
        ssr_video_count_known and int(channel_info.get("videoCount") or 0) == 0
        and not is_private_account and not is_self_account and not target_vid
    )
    if is_external_private_acc:
        print(f"[CheckDupWeb] @{username}: Tài khoản Riêng tư (Private Account, mã {ssr_status_code}) -> bỏ qua Creator API & Playwright")
    elif is_zero_videos_confirmed:
        print(f"[CheckDupWeb] @{username}: Kênh có 0 video trên SSR -> bỏ qua Creator API & Playwright")

    # Trường hợp B1: Thử quét siêu tốc qua Creator API (chỉ chạy khi quét cả kênh, bỏ qua khi check 1 video lẻ)
    creator_meta: Dict[str, Any] = {}
    if not raw_items and sec_uid and not target_vid and not is_external_private_acc and not is_zero_videos_confirmed:
        cookie_candidates: List[Tuple[str, str, str]] = []
        seen_ck = set()
        if effective_cookie:
            cookie_candidates.append((effective_cookie, matched_acc_ua, ""))
            seen_ck.add(effective_cookie)
        for p_c, p_ua, _ in get_borrowed_cookies_pool(exclude_username="" if allow_tool_self_cookies else username):
            if p_c and p_c not in seen_ck:
                cookie_candidates.append((p_c, p_ua or matched_acc_ua, ""))
                seen_ck.add(p_c)
            if len(cookie_candidates) >= 4:
                break

        api_items = []
        fetch_limit = max(max_videos + max_cursor, 35 if target_vid else (max_videos + max_cursor))
        for cand_ck, cand_ua, cand_px in cookie_candidates:
            creator_meta = {}
            api_items = fetch_external_channel_videos_creator_api(
                sec_uid=sec_uid,
                cookie_str=cand_ck,
                ua_str=cand_ua,
                proxy_str=cand_px,
                max_videos=fetch_limit,
                max_cursor=max_cursor,
                result_meta=creator_meta
            )
            if api_items or creator_meta.get("confirmed_empty"):
                break

        if api_items:
            all_fetched_api_items = api_items
            offset = int(max_cursor) if max_cursor > 0 else 0
            raw_items = api_items[offset:offset + max_videos]
            next_cursor = offset + len(raw_items)
            total_vids = int(channel_info.get("videoCount") or 0)
            if total_vids > 0:
                has_more = next_cursor < total_vids
            else:
                has_more = len(api_items) > next_cursor or len(raw_items) >= max_videos
            print(f"[CheckDupWeb] Quét siêu tốc qua Creator API thành công: {len(raw_items)} video cho @{username}")

    # Kênh có video nhưng TikTok xác nhận không có video công khai nào (toàn bộ để Bạn bè / Riêng tư)
    no_public_videos = bool(
        not raw_items and creator_meta.get("confirmed_empty")
        and int(channel_info.get("videoCount") or 0) > 0 and max_cursor == 0 and not target_vid
    )
    # Bỏ qua hoàn toàn Playwright (~30s) nếu check lẻ 1 video hoặc kênh đã xác nhận: 0 video, toàn bộ ẩn Bạn bè/Riêng tư, hoặc Tài khoản Riêng tư
    skip_playwright = bool(
        target_vid or (
            no_public_videos
            or creator_meta.get("confirmed_empty")
            or is_external_private_acc
            or is_zero_videos_confirmed
            or (ssr_video_count_known and int(channel_info.get("videoCount") or 0) == 0)
        )
    )
    # Trường hợp B1.5: Kênh công khai có videoCount > 0 nhưng Web Creator API bị lọc vùng/bản quyền trả 0 video -> lấy thẳng qua TikHub App v3 ($0.001 / 20 video)
    if (
        not raw_items
        and not target_vid
        and not is_external_private_acc
        and not is_zero_videos_confirmed
        and int(channel_info.get("videoCount") or 0) > 0
        and allow_paid_groupid
        and (sec_uid or username)
        and _get_tikhub_api_key()
    ):
        try:
            start_cur_ms = int(_TIKHUB_SECUID_NEXT_CURSOR.get(sec_uid, 0)) if (max_cursor > 0 and sec_uid) else 0
            mob_map = _fetch_tikhub_multi_awemes(
                [],
                sec_uid=sec_uid,
                unique_id=str(channel_info.get("uniqueId") or username or ""),
                start_cursor_ms=start_cur_ms,
                force_channel_fetch=True,
            )
            if mob_map:
                mob_items = [
                    _normalize_tikhub_aweme_to_raw_item(aw, default_username=str(channel_info.get("uniqueId") or username or ""))
                    for aw in mob_map.values()
                    if isinstance(aw, dict)
                ]
                mob_items.sort(
                    key=lambda x: (
                        0 if (x.get("isPinnedItem") or int(x.get("is_top") or 0) > 0) else 1,
                        -int(x.get("createTime") or x.get("create_time") or 0),
                        -(int(str(x.get("id") or "0")) if str(x.get("id") or "").isdigit() else 0),
                    )
                )
                raw_items = mob_items[:max_videos]
                all_fetched_api_items = mob_items
                offset = int(max_cursor) if max_cursor > 0 else 0
                next_cursor = offset + len(raw_items)
                total_vids = int(channel_info.get("videoCount") or 0)
                has_more = (next_cursor < total_vids) if total_vids > 0 else (len(mob_items) >= max_videos)
                no_public_videos = False
                skip_playwright = True
                print(f"[CheckDupWeb] @{username}: Web API bị ẩn/lọc vùng -> dự phòng TikHub App v3 lấy thành công {len(raw_items)}/{total_vids} video")
        except Exception as _mob_e:
            print(f"[CheckDupWeb] @{username}: TikHub App v3 fallback lỗi: {_mob_e}")

    if no_public_videos:
        print(f"[CheckDupWeb] @{username}: TikTok xác nhận 0 video công khai / {channel_info.get('videoCount')} video -> bỏ qua Playwright")
    elif skip_playwright and not raw_items:
        print(f"[CheckDupWeb] @{username}: Xác nhận kênh trống / riêng tư -> bỏ qua Playwright")

    # Trường hợp B2: Kênh ngoài hoặc chưa lấy được -> Quét dự phòng qua Playwright Worker siêu tốc
    if not raw_items and username and not skip_playwright:
        channel_url = f"https://www.tiktok.com/@{username}"
        pw_cookie = effective_cookie or ""
        pw_items = fetch_external_channel_videos_playwright(
            channel_url,
            cookie_str=pw_cookie,
            proxy_str="",
            max_videos=max_videos + max_cursor,
            channel_info=channel_info,
        )
        if not pw_items and username:
            print(f"[CheckDupWeb] Quét lần 1 kênh @{username} trả về 0 video, đang thử lại lần 2...")
            time.sleep(0.5)
            pw_items = fetch_external_channel_videos_playwright(
                channel_url,
                cookie_str=effective_cookie or "",
                proxy_str="",
                max_videos=max_videos + max_cursor,
                channel_info=channel_info,
            )

        if pw_items:
            offset = int(max_cursor)
            raw_items = pw_items[offset:offset + max_videos]
            next_cursor = offset + len(raw_items)
            total_vids = int(channel_info.get("videoCount") or 0)
            if total_vids > 0:
                has_more = next_cursor < total_vids
            else:
                has_more = len(pw_items) > next_cursor or len(raw_items) >= max_videos

    # Nếu người dùng dán Link Video / ID Video: CHỈ check duy nhất đúng video đó (không quét cả kênh 18 bài)
    if target_vid and max_cursor == 0:
        oembed_restricted = False
        try:
            oe_u = f"https://www.tiktok.com/@{username or 'tiktok'}/video/{target_vid}"
            r_oe = requests.get(
                "https://www.tiktok.com/oembed",
                params={"url": oe_u},
                headers={"User-Agent": matched_acc_ua},
                timeout=5,
            )
            if r_oe.status_code in (401, 403):
                oembed_restricted = True
        except Exception:
            pass

        def _vid_of(item_dict: dict) -> str:
            return str(item_dict.get("id") or item_dict.get("aweme_id") or item_dict.get("item_id") or "")

        single_item = next((x for x in raw_items if _vid_of(x) == target_vid), None)
        if single_item is None:
            extra_pool = list(all_studio_items or []) + list(all_fetched_api_items or [])
            single_item = next((x for x in extra_pool if _vid_of(x) == target_vid), None)
            if single_item is not None and is_self_account and effective_cookie:
                try:
                    if sync_items_penalty_data:
                        sync_items_penalty_data([single_item], effective_cookie, matched_acc_ua, matched_acc_proxy, channel_info["region"])
                    sync_items_crp_punishment_data([single_item], effective_cookie, matched_acc_ua, matched_acc_proxy, channel_info["region"])
                except Exception:
                    pass

        if single_item is None and allow_paid_groupid and _get_tikhub_api_key():
            try:
                th_map = _fetch_tikhub_multi_awemes([target_vid])
                th_aw = th_map.get(str(target_vid))
                if isinstance(th_aw, dict) and (th_aw.get("aweme_id") or th_aw.get("id")):
                    th_auth = th_aw.get("author") if isinstance(th_aw.get("author"), dict) else {}
                    th_stat = th_aw.get("statistics") if isinstance(th_aw.get("statistics"), dict) else {}
                    th_vid = th_aw.get("video") if isinstance(th_aw.get("video"), dict) else {}
                    th_cov = ((th_vid.get("origin_cover") or th_vid.get("cover") or {}).get("url_list") or [""])[0]
                    th_av = ((th_auth.get("avatar_larger") or th_auth.get("avatar_medium") or th_auth.get("avatar_thumb") or {}).get("url_list") or [""])[0]
                    au = str(th_auth.get("unique_id") or username or "").strip()
                    if au and not username:
                        username = au
                        channel_info["uniqueId"] = au
                    if th_auth.get("sec_uid") and not sec_uid:
                        sec_uid = str(th_auth.get("sec_uid"))
                    if th_auth.get("follower_count") and not channel_info.get("followers"):
                        channel_info["followers"] = int(th_auth.get("follower_count") or 0)
                    if th_auth.get("aweme_count") and not channel_info.get("videoCount"):
                        channel_info["videoCount"] = int(th_auth.get("aweme_count") or 0)
                    if th_auth.get("nickname") and (not channel_info.get("nickname") or channel_info.get("nickname") == username):
                        channel_info["nickname"] = str(th_auth.get("nickname"))
                        check_user_info["screen_name"] = str(th_auth.get("nickname"))
                    single_item = {
                        "id": str(th_aw.get("aweme_id") or th_aw.get("id")),
                        "group_id": str(th_aw.get("group_id") or ""),
                        "desc": _extract_aweme_desc(th_aw),
                        "createTime": th_aw.get("create_time") or 0,
                        "duration": th_vid.get("duration") or 0,
                        "quality": _extract_aweme_quality_label(th_vid),
                        "region": str(th_aw.get("region") or channel_info.get("region") or "US").upper(),
                        "video": th_vid,
                        "cover_url": th_cov,
                        "play_count": th_stat.get("play_count") or 0,
                        "digg_count": th_stat.get("digg_count") or 0,
                        "comment_count": th_stat.get("comment_count") or 0,
                        "share_count": th_stat.get("share_count") or 0,
                        "collect_count": th_stat.get("collect_count") or 0,
                        "is_nff_or_nr": bool(th_aw.get("is_nff_or_nr")),
                        "status": th_aw.get("status") if isinstance(th_aw.get("status"), dict) else {},
                        "author": {
                            "id": str(th_auth.get("uid") or ""),
                            "uniqueId": au,
                            "nickname": th_auth.get("nickname") or au,
                            "avatarLarger": th_av,
                        },
                    }
                    # Nếu là bài trùng với group_id khác mà chưa có thông tin bài gốc, đọc thêm 1 request lẻ của bài gốc
                    th_gid = str(th_aw.get("group_id") or "").strip()
                    if th_gid and th_gid not in ("0", "None", "null") and th_gid != str(single_item["id"]):
                        o_cache = _load_origin_meta_cache()
                        p_ref = _load_persistent_groupid_cache()
                        if th_gid not in o_cache and th_gid not in p_ref:
                            try:
                                orig_map = _fetch_tikhub_multi_awemes([th_gid])
                                orig_aw = orig_map.get(th_gid)
                                if isinstance(orig_aw, dict):
                                    orig_au = orig_aw.get("author") if isinstance(orig_aw.get("author"), dict) else {}
                                    orig_v = orig_aw.get("video") if isinstance(orig_aw.get("video"), dict) else {}
                                    _cache_and_collect_awemes([orig_aw], {})
                                    with _ORIGIN_META_CACHE_LOCK:
                                        o_cache[th_gid] = {
                                            "author_uid": str(orig_au.get("uid") or ""),
                                            "author_unique_id": str(orig_au.get("unique_id") or ""),
                                            "create_time": orig_aw.get("create_time") or 0,
                                            "desc": str(orig_aw.get("desc") or "")[:600],
                                            "dur_s": float(orig_v.get("duration") or 0) / 1000.0,
                                            "data_size": int(((orig_v.get("play_addr") or {}) if isinstance(orig_v.get("play_addr"), dict) else {}).get("data_size") or 0),
                                            "ts": int(time.time()),
                                        }
                                        _save_origin_meta_cache()
                            except Exception:
                                pass
            except Exception:
                pass

        if single_item is None:
            single_item = fallback_target_item
        if single_item is None:
            try:
                r_wm = requests.get("https://www.tikwm.com/api/", params={"url": target_vid}, timeout=6).json()
                wm_d = r_wm.get("data") or {}
                if wm_d.get("id"):
                    au = (wm_d.get("author") or {}).get("unique_id") or username
                    single_item = {
                        "id": str(wm_d.get("id")),
                        "desc": wm_d.get("title") or "",
                        "createTime": wm_d.get("create_time") or 0,
                        "duration": wm_d.get("duration") or 0,
                        "region": wm_d.get("region") or channel_info.get("region") or "US",
                        "cover_url": wm_d.get("origin_cover") or wm_d.get("cover") or "",
                        "play_count": wm_d.get("play_count") or 0,
                        "digg_count": wm_d.get("digg_count") or 0,
                        "comment_count": wm_d.get("comment_count") or 0,
                        "share_count": wm_d.get("share_count") or 0,
                        "collect_count": wm_d.get("collect_count") or 0,
                        "is_nff_or_nr": bool(wm_d.get("is_nff_or_nr")),
                        "author": {
                            "uniqueId": au,
                            "nickname": (wm_d.get("author") or {}).get("nickname") or au,
                            "avatarLarger": (wm_d.get("author") or {}).get("avatar") or "",
                        },
                    }
            except Exception:
                pass

        if single_item is not None:
            if oembed_restricted:
                single_item["_oembed_restricted"] = True
            raw_items = [single_item]
        else:
            raw_items = []
        has_more = False
        next_cursor = 0

    # Trích xuất Avatar & Nickname từ author nếu chưa có
    if not channel_info.get("avatar") and raw_items:
        for it in raw_items:
            auth = it.get("author") if isinstance(it.get("author"), dict) else {}
            av = auth.get("avatarLarger") or auth.get("avatarMedium") or auth.get("avatarThumb") or ""
            if av:
                channel_info["avatar"] = av
                if auth.get("nickname") and (not channel_info.get("nickname") or channel_info.get("nickname") == username):
                    channel_info["nickname"] = auth["nickname"]
                    check_user_info["screen_name"] = auth["nickname"]
                if auth.get("uniqueId") and not channel_info.get("uniqueId"):
                    raw_auth_u = str(auth["uniqueId"]).lstrip("@").strip()
                    channel_info["uniqueId"] = raw_auth_u
                    check_user_info["username"] = f"@{raw_auth_u}"
                break

    if not channel_info.get("videoCount") and raw_items:
        channel_info["videoCount"] = len(raw_items)

    # Trích xuất UID & Ngày tạo từ UID Snowflake
    if raw_items:
        for it in raw_items:
            auth = it.get("author") if isinstance(it.get("author"), dict) else {}
            u_id = auth.get("id") or auth.get("uid") or it.get("author_user_id") or it.get("authorUserId") or ""
            if u_id:
                if check_user_info["uid"] in ("---", ""):
                    check_user_info["uid"] = str(u_id)
                if channel_info.get("createDate") in ("", "—", "---"):
                    sf_date = decode_snowflake_timestamp(u_id)
                    if sf_date:
                        channel_info["createDate"] = sf_date
                        check_user_info["create_date"] = sf_date
                break

        if channel_info.get("createDate") in ("", "—"):
            earliest_ts = 0
            for it in raw_items:
                pts = int(it.get("createTime") or it.get("create_time") or it.get("post_time") or 0)
                if pts > 0 and (earliest_ts == 0 or pts < earliest_ts):
                    earliest_ts = pts
            if earliest_ts > 0:
                dt_str = datetime.datetime.fromtimestamp(earliest_ts).strftime("%d/%m/%Y")
                channel_info["createDate"] = dt_str
                check_user_info["create_date"] = dt_str

    # 5. Định dạng và kiểm tra trùng lặp cho từng video
    # Nếu là nick chính chủ nhưng Branch A rỗng (rơi xuống Creator API / TikHub) thì vẫn phải đồng bộ gậy BKT & FYP
    if is_self_account and effective_cookie and raw_items and allow_paid_groupid and not did_self_penalty_sync:
        _run_self_penalty_and_crp_sync(raw_items)

    # Chỉ tài khoản đã đăng nhập (VIP / Admin) mới kích hoạt quét trùng lặp Group ID & API trả phí
    video_list = []
    if allow_paid_groupid:
        tkm_cache = _load_tiktokmanager_cache()
        sync_items_tikhub_groupid(
            raw_items,
            tkm_cache,
            sec_uid="" if target_vid else sec_uid,
            unique_id="" if target_vid else str(channel_info.get("uniqueId") or username or ""),
            is_load_more=(max_cursor > 0),
            merge_missing_from_mobile=(not is_self_account and not target_vid),
            max_merged_items=max_videos,
            expected_total_videos=int(channel_info.get("videoCount") or 0),
            web_total_fetched=len(all_fetched_api_items or raw_items),
            web_reached_end=bool(creator_meta.get("reached_end")),
            author_uid=str(check_user_info.get("uid") or "").strip(),
        )
    else:
        tkm_cache = {}

    # Bổ sung miễn phí (0đ) độ phân giải thực (720p/1080p/540p) cho video Studio hoặc video cache cũ chưa có quality
    p_gid_cache_ref = _load_persistent_groupid_cache()
    need_qual_items = [
        it for it in (raw_items or [])
        if isinstance(it, dict)
        and not str(it.get("quality") or "").strip()
        and not _extract_aweme_quality_label(it.get("video"))
    ]
    if need_qual_items and sec_uid and not target_vid:
        qual_src_map: Dict[str, Dict[str, Any]] = {}
        for x_src in (all_fetched_api_items or []):
            if isinstance(x_src, dict):
                x_aid = str(x_src.get("id") or x_src.get("aweme_id") or "").strip()
                if x_aid:
                    qual_src_map[x_aid] = x_src
        if not all(str(it.get("id") or it.get("aweme_id") or it.get("item_id") or "") in qual_src_map for it in need_qual_items):
            q_cookies: List[Tuple[str, str, str]] = []
            if effective_cookie:
                q_cookies.append((effective_cookie, matched_acc_ua, matched_acc_proxy))
            for p_c, p_ua, _ in get_borrowed_cookies_pool(exclude_username="" if allow_tool_self_cookies else username):
                if p_c and not any(c[0] == p_c for c in q_cookies):
                    q_cookies.append((p_c, p_ua or matched_acc_ua, ""))
                if len(q_cookies) >= 2:
                    break
            q_limit = max(max_videos + max_cursor, 20)
            for q_ck, q_ua, q_px in q_cookies:
                try:
                    ext_q = fetch_external_channel_videos_creator_api(
                        sec_uid=sec_uid, cookie_str=q_ck, ua_str=q_ua, proxy_str=q_px,
                        max_videos=q_limit, max_cursor=max_cursor
                    )
                    if ext_q:
                        for x_src in ext_q:
                            if isinstance(x_src, dict):
                                x_aid = str(x_src.get("id") or x_src.get("aweme_id") or "").strip()
                                if x_aid:
                                    qual_src_map[x_aid] = x_src
                        break
                except Exception:
                    pass
        if qual_src_map:
            qual_cache_dirty = False
            for it in need_qual_items:
                aid = str(it.get("id") or it.get("aweme_id") or it.get("item_id") or "").strip()
                src_it = qual_src_map.get(aid)
                if not isinstance(src_it, dict):
                    continue
                src_vid = src_it.get("video") if isinstance(src_it.get("video"), dict) else {}
                q_lbl = _extract_aweme_quality_label(src_vid)
                if q_lbl:
                    it["quality"] = q_lbl
                    if not isinstance(it.get("video"), dict) or not it.get("video"):
                        it["video"] = src_vid
                    if isinstance(p_gid_cache_ref.get(aid), dict):
                        with _GROUPID_CACHE_LOCK:
                            p_gid_cache_ref[aid]["quality"] = q_lbl
                        qual_cache_dirty = True
            if qual_cache_dirty:
                _save_persistent_groupid_cache()

    ch_followers = int(channel_info.get("followers") or 0)

    # Bản đồ toàn bộ video thuộc chính kênh đang quét (để loại trừ báo giả khi kênh cắt nhiều phần Part 1, Part 2... từ cùng 1 tập/bối cảnh)
    def _extract_item_dur_sec(x_item: Dict[str, Any]) -> float:
        v_sub = x_item.get("video") if isinstance(x_item.get("video"), dict) else {}
        raw_d = float(x_item.get("duration") or v_sub.get("duration") or 0)
        return (raw_d / 1000.0) if raw_d > 3600 else raw_d

    own_channel_map: Dict[str, Dict[str, Any]] = {}
    for x_it in (all_fetched_api_items or []) + (all_studio_items or []) + (raw_items or []):
        if isinstance(x_it, dict):
            x_id = str(x_it.get("id") or x_it.get("aweme_id") or x_it.get("item_id") or "").strip()
            if x_id:
                v_sub = x_it.get("video") if isinstance(x_it.get("video"), dict) else {}
                own_channel_map[x_id] = {
                    "dur_s": _extract_item_dur_sec(x_it),
                    "size": int(v_sub.get("size") or ((v_sub.get("playAddr") or {}).get("DataSize") if isinstance(v_sub.get("playAddr"), dict) else 0) or 0),
                    "ct": int(x_it.get("createTime") or x_it.get("create_time") or x_it.get("post_time") or 0),
                }
    cur_ch_uid = str(check_user_info.get("uid") or "").strip()
    if (not cur_ch_uid or cur_ch_uid == "---") and raw_items:
        for x_it in raw_items:
            if not isinstance(x_it, dict):
                continue
            x_aid = str(x_it.get("id") or x_it.get("aweme_id") or x_it.get("item_id") or "").strip()
            c_x = p_gid_cache_ref.get(x_aid) if (x_aid and isinstance(p_gid_cache_ref, dict)) else None
            cand_uid = str((c_x.get("author_uid") if isinstance(c_x, dict) else "") or ((x_it.get("author") or {}).get("uid") if isinstance(x_it.get("author"), dict) else "") or ((x_it.get("author") or {}).get("id") if isinstance(x_it.get("author"), dict) else "") or "").strip()
            if cand_uid and cand_uid != "---":
                cur_ch_uid = cand_uid
                break
    cur_ch_handle = str(channel_info.get("uniqueId") or username or "").lstrip("@").strip().lower()

    origin_meta_map: Dict[str, Dict[str, Any]] = {}
    if allow_paid_groupid and raw_items:
        unresolved_gids: List[str] = []
        seen_ug = set()
        for x_it in raw_items:
            if not isinstance(x_it, dict):
                continue
            x_aid = str(x_it.get("id") or x_it.get("aweme_id") or x_it.get("item_id") or "").strip()
            if not x_aid:
                continue
            x_tkm = tkm_cache.get(x_aid, {})
            cand_gid = str(x_it.get("group_id") or x_it.get("groupId") or x_tkm.get("group_id") or "").strip()
            if (
                cand_gid
                and cand_gid != x_aid
                and cand_gid not in ("0", "None", "null")
                and cand_gid not in own_channel_map
                and not (isinstance(p_gid_cache_ref, dict) and isinstance(p_gid_cache_ref.get(cand_gid), dict) and p_gid_cache_ref[cand_gid].get("author_uid"))
                and cand_gid not in seen_ug
            ):
                seen_ug.add(cand_gid)
                unresolved_gids.append(cand_gid)
        if unresolved_gids:
            try:
                origin_meta_map = _fetch_origin_videos_meta_free(
                    unresolved_gids,
                    preferred_cookie=effective_cookie,
                    preferred_ua=matched_acc_ua,
                    exclude_username="" if allow_tool_self_cookies else username,
                )
            except Exception:
                origin_meta_map = {}

    for it in raw_items:
        aweme_id = str(it.get("id") or it.get("aweme_id") or it.get("item_id") or "")
        if not aweme_id:
            continue

        cached_meta = tkm_cache.get(aweme_id, {})
        desc = it.get("desc") or it.get("title") or ""
        stats = it.get("stats") or it.get("statistics") or {}
        play_cnt = int(it.get("play_count") or stats.get("playCount") or stats.get("play_count") or 0)
        c_time = int(it.get("createTime") or it.get("create_time") or it.get("post_time") or 0)

        device_plat = str(it.get("device_platform") or "").lower()
        source_raw = str(it.get("source") or "").lower()
        shoot_tab = it.get("shoot_tab")
        vid_sub_obj = it.get("video") if isinstance(it.get("video"), dict) else {}
        vid_hash_id = str(vid_sub_obj.get("videoID") or vid_sub_obj.get("vid") or it.get("video_id") or "").strip().lower()
        play_addr_str = str(vid_sub_obj.get("playAddr") or "")

        # Trong kiến trúc lưu trữ VOD của ByteDance/TikTok:
        # Mã không gian "025" ở ký tự [3:6] (vd: v14025..., v12025..., v1c025..., v24025...) hoặc btag=e000b0000 là upload từ Web / Studio PC (aid=1988)
        # Mã không gian "044" ở ký tự [3:6] (vd: v12044..., v15044...) là upload từ App Mobile (aid=1233/1180)
        c_funcs = ((it.get("creation_info") or {}).get("creation_used_functions") or []) if isinstance(it.get("creation_info"), dict) else []
        c_orig_type = it.get("content_original_type")
        has_explicit_mobile = bool(
            (shoot_tab and str(shoot_tab) not in ("0", "None"))
            or (isinstance(c_funcs, list) and len(c_funcs) > 0)
            or (c_orig_type not in (None, "", 0, "0"))
        )
        is_vod_web_space = bool(re.match(r"^v[0-9a-z]{2}025", vid_hash_id)) or ("btag=e000b0000" in play_addr_str)
        is_explicit_web_plat = (
            device_plat in ("web_pc", "pc", "web")
            or source_raw in ("web", "web_pc")
            or "web_upload" in str(it).lower()
        )

        # Ưu tiên cờ platform / mobile tường minh trước khi fallback sang VOD space v..025
        if is_explicit_web_plat:
            source_lbl = "Web (PC)"
            source_icon = "fa-desktop"
            device = "web"
        elif has_explicit_mobile:
            if (shoot_tab and str(shoot_tab) not in ("0", "None")) or c_orig_type in (2, "2"):
                source_lbl = "Mobile (Camera)"
                source_icon = "fa-camera"
            else:
                source_lbl = "Phone (Gallery)"
                source_icon = "fa-mobile-screen"
            device = "phone"
        elif is_vod_web_space:
            source_lbl = "Web (PC)"
            source_icon = "fa-desktop"
            device = "web"
        else:
            source_lbl = "Phone (Gallery)"
            source_icon = "fa-mobile-screen"
            device = "phone"


        music_obj = it.get("music") if isinstance(it.get("music"), dict) else {}


        is_muted = bool(it.get("is_muted") or music_obj.get("mute_share") or music_obj.get("mute") or music_obj.get("status") == 2)


        video_obj = it.get("video") if isinstance(it.get("video"), dict) else {}
        quality_str = str(it.get("quality") or "").strip() or _extract_aweme_quality_label(video_obj) or "Chuẩn"

        ch_reg = normalize_country_code(channel_info.get("region") or "US")
        cached_free_reg = ((p_gid_cache_ref.get(aweme_id) or {}).get("region") if isinstance(p_gid_cache_ref, dict) else "")
        region = normalize_country_code(it.get("region") or it.get("locationCreated") or it.get("country_code") or it.get("geo") or cached_free_reg or cached_meta.get("region") or ch_reg)

        group_id = str(it.get("group_id") or it.get("groupId") or cached_meta.get("group_id") or "") if allow_paid_groupid else ""
        is_same_channel_dup = False

        # Lọc bỏ báo trùng ảo (Same-Channel Series Cluster):
        # Khi cùng 1 kênh cắt nhiều phần khác nhau (Part 1, Part 2...) của cùng 1 show/bối cảnh & đăng cùng tiêu đề,
        # TikTok gom chung vào GroupdIdList trỏ về phần trước trên CHÍNH KÊNH ĐÓ dù 2 video dài ngắn / nội dung khác hẳn nhau.
        if group_id and group_id != aweme_id and group_id not in ("0", "None", "null"):
            this_dur_s = _extract_item_dur_sec(it)
            c_this = p_gid_cache_ref.get(aweme_id) if isinstance(p_gid_cache_ref, dict) else None
            c_orig = p_gid_cache_ref.get(group_id) if isinstance(p_gid_cache_ref, dict) else None
            o_meta_raw = origin_meta_map.get(group_id) or _load_origin_meta_cache().get(group_id)
            o_meta = o_meta_raw if (isinstance(o_meta_raw, dict) and not o_meta_raw.get("unavailable")) else {}
            orig_uid = str((c_orig.get("author_uid") if isinstance(c_orig, dict) else "") or o_meta.get("author_uid") or "").strip()
            orig_handle = str(o_meta.get("author_unique_id") or "").lstrip("@").strip().lower()
            is_same_channel_origin = (
                (group_id in own_channel_map)
                or bool(cur_ch_uid and cur_ch_uid != "---" and orig_uid and orig_uid == cur_ch_uid)
                or bool(cur_ch_handle and orig_handle and orig_handle == cur_ch_handle)
            )
            if is_same_channel_origin:
                orig_info = own_channel_map.get(group_id) or {}
                orig_dur_s = float(orig_info.get("dur_s") or 0)
                if orig_dur_s <= 0 and isinstance(c_orig, dict) and int(c_orig.get("dur_ms") or 0) > 0:
                    orig_dur_s = float(c_orig["dur_ms"]) / 1000.0
                if orig_dur_s <= 0 and o_meta:
                    orig_dur_s = float(o_meta.get("dur_s") or 0)
                this_ms = int(c_this.get("dur_ms") or 0) if isinstance(c_this, dict) else 0
                orig_ms = int(c_orig.get("dur_ms") or 0) if isinstance(c_orig, dict) else 0
                this_sz = int((c_this or {}).get("data_size") or (own_channel_map.get(aweme_id) or {}).get("size") or 0)
                orig_sz = int((c_orig or {}).get("data_size") or orig_info.get("size") or o_meta.get("data_size") or 0)
                has_comparable_dur = (this_ms > 0 and orig_ms > 0) or (this_dur_s > 0 and orig_dur_s > 0)
                is_exact_self_repost = False
                if this_ms > 0 and orig_ms > 0:
                    is_exact_self_repost = abs(this_ms - orig_ms) <= 400 and (this_sz == 0 or orig_sz == 0 or abs(this_sz - orig_sz) / max(this_sz, orig_sz) < 0.03)
                elif this_dur_s > 0 and orig_dur_s > 0:
                    is_exact_self_repost = abs(this_dur_s - orig_dur_s) <= 1.2 and (this_sz == 0 or orig_sz == 0 or abs(this_sz - orig_sz) / max(this_sz, orig_sz) < 0.03)
                else:
                    # Không đủ metadata thời lượng để loại trừ -> giữ cờ trùng chính kênh an toàn
                    is_exact_self_repost = True
                if is_exact_self_repost or not has_comparable_dur:
                    is_same_channel_dup = True
                else:
                    # Là 2 phần video khác nhau trên chính kênh này (không phải đăng đúp cùng 1 video, không phải reup kênh khác)
                    group_id = aweme_id

        # Mã trạng thái TikTok:
        # 102 = Công khai | 140 = Chủ kênh để Riêng tư | 143 = Chủ kênh để Chỉ Bạn bè (KHÔNG phải vi phạm!)
        # 141 = Khóa Bản quyền | 142, 144 = Bị TikTok gỡ bỏ do vi phạm Tiêu chuẩn Cộng đồng
        st_val = it.get("status")
        st_code = 0
        if isinstance(st_val, (int, str)) and str(st_val).isdigit():
            st_code = int(st_val)
        elif isinstance(st_val, dict):
            st_code = int(st_val.get("video_status") or 0)

        # Dọn sạch cờ báo nhầm từ module cũ nếu video chỉ đang ở chế độ Riêng tư (140) hoặc Chỉ Bạn bè (143)
        if st_code in (140, 143):
            if "mã 140" in str(it.get("penalty_details") or "").lower() or "mã 143" in str(it.get("penalty_details") or "").lower():
                it["penalty_details"] = ""
                it["is_takedown"] = False
                it["is_fyp_restricted"] = False
                it["shadow"] = False
                it["has_penalty"] = False

        # Nhận diện khiếu nại bản quyền thật sự & vi phạm tiêu chuẩn (Mã 141 có thể là Vi phạm TCCĐ hoặc Bản quyền)
        raw_pen_low = str(it.get("penalty_details") or "").lower()
        is_copyright = bool(
            it.get("is_copyright") is True
            or any(kw in raw_pen_low for kw in ("bản quyền", "copyright", "tắt âm", "âm thanh vi phạm"))
        )
        is_takedown = bool(st_code in (141, 142, 144) or (it.get("is_takedown") is True and st_code not in (140, 143)))

        # Cờ kiểm duyệt chính sách (penaltyContext - lộ cả ở kênh ngoài qua Creator API mà không cần cookie chính chủ)
        penalty_ctx = it.get("penaltyContext") if isinstance(it.get("penaltyContext"), dict) else {}
        display_penalty_type = int(penalty_ctx.get("display_penalty_type") or 0)
        display_policy = int(penalty_ctx.get("display_policy") or 0)
        ec_verdict = int(penalty_ctx.get("ec_global_verdict") or 0)
        tns_status = int(penalty_ctx.get("tns_status") or 0)
        arb_status = int(penalty_ctx.get("arb_content_safety_status") or 0)
        pc_status = int(penalty_ctx.get("status") or 0)
        pc_vid_status = int(penalty_ctx.get("video_status") or 0)

        if pc_vid_status in (141, 142, 144):
            is_takedown = True
            if not st_code:
                st_code = pc_vid_status

        is_restored = bool(it.get("is_restored", False))
        # Tín hiệu cấm đề xuất FYP từ hệ thống kiểm duyệt AI của TikTok (bỏ qua 140 Riêng tư & 143 Bạn bè)
        is_tns_fyp_ban = (not is_restored) and bool(
            (ec_verdict not in (0, 1))
            or (tns_status not in (0, 102, 140, 143))
            or (arb_status not in (0, 102, 140, 143))
            or (pc_status not in (0, 102, 140, 143))
            or (it.get("is_nff_or_nr") is True)
            or (it.get("_oembed_restricted") is True)
        )

        item_ctrl = it.get("item_control") if isinstance(it.get("item_control"), dict) else {}
        can_repost = item_ctrl.get("can_repost", True)
        can_share = item_ctrl.get("can_share", True)
        is_prohibited = bool(it.get("isProhibited", False))

        status_dict = it.get("status") if isinstance(it.get("status"), dict) else {}
        is_priv = bool(status_dict.get("is_private") or it.get("is_private") or it.get("privateItem") or is_copyright or is_takedown or (it.get("visibility") == 2))

        dur = it.get("duration") or (it.get("video", {}).get("duration") if isinstance(it.get("video"), dict) else 0) or 0
        try:
            dur_sec = int(dur) // 1000 if int(dur) > 1000 else int(dur)
            duration_str = f"{dur_sec // 60}:{dur_sec % 60:02d}" if dur_sec > 0 else ""
        except Exception:
            dur_sec = 0
            duration_str = ""

        digg_cnt = int(it.get("digg_count") or it.get("like_count") or stats.get("diggCount") or stats.get("digg_count") or 0)
        comment_cnt = int(it.get("comment_count") or stats.get("commentCount") or stats.get("comment_count") or 0)
        share_cnt = int(it.get("share_count") or stats.get("shareCount") or stats.get("share_count") or 0)
        collect_cnt = int(it.get("collect_count") or it.get("favorite_count") or stats.get("collectCount") or stats.get("collect_count") or 0)

        is_crp_punished = bool(it.get("is_crp_punished", False))
        has_fyp_pen = bool(
            is_copyright
            or is_takedown
            or it.get("has_penalty", False)
            or ((display_penalty_type != 0 or display_policy != 0) and not is_restored)
            or is_tns_fyp_ban
            or is_prohibited
            or is_muted
        )
        has_pen = bool(has_fyp_pen or is_crp_punished)

        has_real_group_dup = bool(group_id and group_id != aweme_id and group_id not in ("0", "None", "null"))
        is_dup = bool(
            has_real_group_dup
            or is_crp_punished
            or cached_meta.get("is_dup", False)
            or it.get("is_dup", False)
            or it.get("isDup", False)
            or ((display_penalty_type != 0 or display_policy != 0) and not is_restored)
        )

        dup_reason = ""
        dup_origin_vid = ""
        if is_copyright:
            dup_reason = "Khiếu nại bản quyền (Âm thanh/Hình ảnh vi phạm - Mã 141)"
        elif is_crp_punished:
            dup_reason = str(it.get("crp_penalty_details") or "Bị đánh gậy Không nguyên tác · Loại khỏi Quỹ BKT (Creator Rewards)")
            if has_real_group_dup:
                dup_origin_vid = group_id
        elif has_real_group_dup:
            dup_reason = (
                "Trùng chính kênh (Đăng đúp cùng 1 video trên chính kênh này)"
                if is_same_channel_dup
                else "Trùng lặp nội dung với video gốc trên TikTok"
            )
            dup_origin_vid = group_id
        elif cached_meta.get("is_dup"):
            dup_reason = "Trùng lặp nội dung (Khớp cache TikTok Manager)"
            c_gid = str(cached_meta.get("group_id") or "").strip()
            if c_gid and c_gid != aweme_id and c_gid not in ("0", "None", "null"):
                dup_origin_vid = c_gid
                c_cache_orig = p_gid_cache_ref.get(dup_origin_vid) if isinstance(p_gid_cache_ref, dict) else None
                o_meta_c = origin_meta_map.get(dup_origin_vid) or _load_origin_meta_cache().get(dup_origin_vid) or {}
                if not isinstance(o_meta_c, dict) or o_meta_c.get("unavailable"):
                    o_meta_c = {}
                c_orig_uid = str((c_cache_orig.get("author_uid") if isinstance(c_cache_orig, dict) else "") or o_meta_c.get("author_uid") or "").strip()
                c_orig_handle = str(o_meta_c.get("author_unique_id") or "").lstrip("@").strip().lower()
                if (
                    (dup_origin_vid in own_channel_map)
                    or (cur_ch_uid and cur_ch_uid != "---" and c_orig_uid and c_orig_uid == cur_ch_uid)
                    or (cur_ch_handle and c_orig_handle and c_orig_handle == cur_ch_handle)
                ):
                    is_same_channel_dup = True
                    dup_reason = "Trùng chính kênh (Đăng đúp cùng 1 video trên chính kênh này)"
        elif (display_penalty_type != 0 or display_policy != 0) and not is_restored:
            dup_reason = "Vi phạm chính sách trùng lặp / Bản quyền nội dung"

        age_hours = (time.time() - c_time) / 3600 if c_time > 0 else 0

        # Phân biệt rõ:
        # 1. Trùng lặp / Không nguyên tác (is_dup / is_crp_punished): trùng Group ID hoặc bị đánh gậy Không nguyên tác BKT
        # 2. Án phạt FYP (has_fyp_pen): vi phạm tiêu chuẩn cộng đồng, TNS penalty, tắt tiếng bản quyền
        # 3. Mất FYP (is_fyp): CHỈ bật khi TikTok thực sự cắm cờ hạn chế FYP (NFF/TNS/Bản quyền/Án phạt), KHÔNG tự bịa Mất FYP nếu chỉ mới Trùng!
        is_non_crp_dup = bool(is_dup and not is_crp_punished)
        is_fyp = bool(
            is_copyright
            or is_takedown
            or is_tns_fyp_ban
            or is_muted
            or (can_repost is False)
            or (can_share is False)
            or is_prohibited
            or has_fyp_pen
            or it.get("is_fyp_restricted", False)
            or cached_meta.get("is_fyp_restricted", False)
        )

        is_shadow = bool(it.get("shadow", False) or it.get("shadowban", False))
        raw_pen_str = str(it.get("penalty_details") or "").strip()
        if "kháng về thành công" in raw_pen_str.lower() and (has_pen or is_dup):
            raw_pen_str = ""
        raw_shadow_str = str(it.get("shadowReason") or "").strip()
        if "kháng về thành công" in raw_shadow_str.lower() and has_pen:
            raw_shadow_str = ""
        shadow_reason = raw_shadow_str or raw_pen_str
        # Shadowban & FYP restriction: Xác định từ tín hiệu thực của TikTok (status 141, penaltyContext TNS/EC, NFF, oEmbed 403, item_control, isProhibited, mute)
        if is_copyright:
            shadow_reason = shadow_reason or "Vi phạm bản quyền âm thanh / hình ảnh (TikTok tự khóa Riêng tư & ngừng đề xuất Xu hướng)"
            is_fyp = True
            is_shadow = True
        elif is_takedown:
            shadow_reason = shadow_reason or "Video bị TikTok khóa / gỡ bỏ do vi phạm Tiêu chuẩn Cộng đồng"
            is_fyp = True
            is_shadow = True
        elif is_prohibited:
            shadow_reason = "Vi phạm Tiêu chuẩn Cộng đồng TikTok (Bị cấm phân phối)"
            is_fyp = True
            is_shadow = True
        elif is_tns_fyp_ban:
            if (ec_verdict not in (0, 1)) or it.get("is_nff_or_nr") or it.get("_oembed_restricted"):
                shadow_reason = shadow_reason or "Không đủ điều kiện xuất hiện trên bảng tin Cho bạn (Hạn chế FYP)\nVào phân tích video đó trên phone để kiểm tra"
            else:
                shadow_reason = shadow_reason or "Không đủ điều kiện xuất hiện trên bảng tin Cho bạn (Bị bộ lọc phân phối TikTok hạn chế FYP)"
            is_fyp = True
            is_shadow = True
        elif is_muted:
            shadow_reason = shadow_reason or "Vi phạm bản quyền âm thanh (Video bị tắt tiếng · Mất đề xuất Xu hướng)"
            is_fyp = True
            is_shadow = True
        elif can_repost is False or can_share is False:
            shadow_reason = shadow_reason or "Mất đề xuất Xu hướng (FYP): Video bị TikTok khóa chia sẻ & đăng lại"
            is_fyp = True
            is_shadow = True
        elif has_fyp_pen:
            shadow_reason = shadow_reason or "Mất đề xuất Xu hướng (FYP): Đang dính án phạt kiểm duyệt nội dung của TikTok"
            is_fyp = True
            is_shadow = True

        pen_details_str = dup_reason if is_crp_punished and not has_fyp_pen else (raw_pen_str or dup_reason or shadow_reason or "")
        if is_copyright and not raw_pen_str:
            pen_details_str = "Vi phạm bản quyền âm thanh / hình ảnh (Bị khóa Riêng tư)"
        if not shadow_reason and is_shadow:
            shadow_reason = pen_details_str or "Video bị hạn chế xuất hiện trên FYP"

        cover_url = ""
        all_cover_urls = []
        if isinstance(it.get("cover_urls"), list):
            for u in it["cover_urls"]:
                if u and str(u).startswith("http") and u not in all_cover_urls:
                    all_cover_urls.append(str(u))
        cover_val = it.get("cover_url")
        if isinstance(cover_val, list) and cover_val:
            for item_c in cover_val:
                if isinstance(item_c, str) and item_c.strip().startswith("http") and item_c.strip() not in all_cover_urls:
                    all_cover_urls.append(item_c.strip())
            if all_cover_urls:
                cover_url = all_cover_urls[0]
        elif isinstance(cover_val, str) and cover_val.strip().startswith("http"):
            u_str = cover_val.strip()
            if u_str not in all_cover_urls:
                all_cover_urls.append(u_str)
            cover_url = u_str
        elif it.get("video") and isinstance(it["video"], dict):
            u_list = it["video"].get("cover", {}).get("url_list", []) if isinstance(it["video"].get("cover"), dict) else []
            for u in u_list:
                if u and str(u).startswith("http") and u not in all_cover_urls:
                    all_cover_urls.append(str(u))
            cover_url = u_list[0] if u_list else (str(it["video"].get("cover") or ""))
        elif it.get("cover") and isinstance(it["cover"], dict):
            u_list = it["cover"].get("url_list") or []
            for u in u_list:
                if u and str(u).startswith("http") and u not in all_cover_urls:
                    all_cover_urls.append(str(u))
            cover_url = u_list[0] if u_list else ""
        if not cover_url and all_cover_urls:
            cover_url = all_cover_urls[0]

        clean_u = (username or "").lstrip("@").strip()
        share_url = f"https://www.tiktok.com/@{clean_u}/video/{aweme_id}" if clean_u else f"https://www.tiktok.com/video/{aweme_id}"

        date_local = ""
        date_utc = ""
        if c_time > 0:
            try:
                date_utc = datetime.datetime.utcfromtimestamp(c_time).strftime("%d/%m/%Y %H:%M")
                date_local = datetime.datetime.fromtimestamp(c_time).strftime("%d/%m/%Y %H:%M")
            except Exception:
                pass

        origin_url = ""
        target_orig_id = dup_origin_vid or (group_id if has_real_group_dup else "")
        if target_orig_id and target_orig_id != aweme_id and target_orig_id not in ("0", "None", "null"):
            if is_same_channel_dup and clean_u:
                origin_url = f"https://www.tiktok.com/@{clean_u}/video/{target_orig_id}"
            else:
                orig_meta_u = origin_meta_map.get(target_orig_id) or _load_origin_meta_cache().get(target_orig_id) or {}
                orig_u = str(orig_meta_u.get("author_unique_id") or "").lstrip("@").strip() if isinstance(orig_meta_u, dict) and not orig_meta_u.get("unavailable") else ""
                if orig_u:
                    origin_url = f"https://www.tiktok.com/@{orig_u}/video/{target_orig_id}"
                else:
                    origin_url = f"https://www.tiktok.com/@tiktok/video/{target_orig_id}"

        eff_app_st, eff_app_lbl, eff_restored = resolve_item_appeal_status(it)
        post_data = {
            "id": aweme_id,
            "awemeId": aweme_id,
            "aweme_id": aweme_id,
            "group_id": group_id,
            "groupId": group_id,
            "origin_url": origin_url,
            "has_origin_link": bool(origin_url),
            "is_same_channel_dup": bool(is_same_channel_dup and bool(target_orig_id)),
            "desc": desc,
            "desc_clean": clean_desc_text(desc),
            "play_count": play_cnt,
            "play_count_fmt": format_count_compact(play_cnt),
            "create_time": c_time,
            "date_local": date_local,
            "date_utc": date_utc,
            "device": device,
            "source": source_lbl,
            "source_icon": source_icon,
            "is_muted": is_muted,
            "is_prohibited": is_prohibited,
            "quality": quality_str,
            "region": region,
            "region_display": format_full_country_display(region),
            "shadow": is_shadow,
            "shadowReason": shadow_reason,
            "is_dup": is_dup,
            "is_crp_punished": is_crp_punished,
            "crp_reason_title": str(it.get("crp_reason_title") or ""),
            "is_fyp_restricted": is_fyp,
            "has_penalty": has_pen,
            "appeal_status": eff_app_st,
            "crp_appeal_status": int(it.get("crp_appeal_status") or 0),
            "appeal_label": eff_app_lbl,
            "is_restored": eff_restored,
            "is_copyright": is_copyright,
            "is_takedown": is_takedown,
            "status_code": st_code,
            "penalty_details": pen_details_str,
            "cover_url": cover_url,
            "duration_str": duration_str,
            "share_url": share_url,
            "digg_count": digg_cnt,
            "digg_count_fmt": format_count_compact(digg_cnt),
            "comment_count": comment_cnt,
            "comment_count_fmt": format_count_compact(comment_cnt),
            "share_count": share_cnt,
            "share_count_fmt": format_count_compact(share_cnt),
            "collect_count": collect_cnt,
            "collect_count_fmt": format_count_compact(collect_cnt),
            "is_private": is_priv,
        }
        video_list.append(post_data)

    # Chỉ báo lỗi nếu hoàn toàn không tìm thấy thông tin kênh (không có avatar, followers, videoCount, UID)
    if not video_list and not channel_info.get("avatar") and not channel_info.get("followers") and not channel_info.get("videoCount") and not sec_uid and not is_self_account and check_user_info.get("uid") in ("---", ""):
        return {
            "success": False,
            "error": f"Không thể kết nối hoặc không tìm thấy kênh TikTok @{username}. Vui lòng kiểm tra lại đường dẫn / ID!"
        }

    total_loaded = len(video_list)
    dup_count = sum(1 for v in video_list if v.get("is_dup"))
    copyright_count = sum(1 for v in video_list if v.get("is_copyright"))
    fyp_pen_count = sum(1 for v in video_list if v.get("is_fyp_restricted") or v.get("shadow") or v.get("is_copyright"))
    bad_count = sum(1 for v in video_list if v.get("is_dup") or v.get("is_fyp_restricted") or v.get("shadow") or v.get("has_penalty") or v.get("is_copyright"))
    clean_count = max(0, total_loaded - bad_count)

    stats_summary = {
        "total_videos": total_loaded,
        "duplicate_count": dup_count,
        "penalty_count": fyp_pen_count,
        "copyright_count": copyright_count,
        "clean_count": clean_count,
        "dup_percentage": round((bad_count / total_loaded * 100), 1) if total_loaded > 0 else 0,
    }

    channel_info["followers_fmt"] = format_count_compact(channel_info.get("followers", 0))

    shared_country, country_source = resolve_account_country(
        username, str(check_user_info.get('uid') or ''),
        posts=(raw_items or []) + video_list, profile_country=detected_account_country,
        borrowed=True, sec_uid=sec_uid, paid_cost=scan_cost_ctx if not max_cursor else None)
    # Internal API routing may default to US; that is never a display country.
    channel_info['region'] = shared_country or ''
    channel_info['region_display'] = format_full_country_display(shared_country) if shared_country else 'Không rõ'
    channel_info['country_source'] = country_source if shared_country else ''
    check_user_info['country'] = channel_info['region_display']

    ch_vids = int(channel_info.get("videoCount") or 0)
    video_notice = ""
    if total_loaded == 0:
        if is_private_account and not is_self_account:
            video_notice = (f"Kênh @{username} đang để chế độ Tài khoản Riêng tư (Private Account) "
                            f"hoặc chưa có video công khai nào hiển thị với người ngoài.")
        elif ch_vids > 0 and no_public_videos:
            video_notice = (f"Kênh @{username} có {ch_vids} video nhưng chủ kênh đã ẩn toàn bộ sang chế độ "
                            f"Riêng tư / Bạn bè (0 video công khai hiển thị trên trang cá nhân).")
        elif ch_vids > 0:
            video_notice = f"Kênh @{username} có {ch_vids} video trên TikTok nhưng các video này có thể đang ở chế độ Riêng tư (Private), hoặc TikTok tạm thời giới hạn tải danh sách công khai."
        else:
            video_notice = f"Kênh @{username} hiện chưa đăng tải video nào."

    return {
        "success": True,
        "vip_mode": bool(allow_paid_groupid),
        "single_video_mode": bool(target_vid and max_cursor == 0),
        "target_video_id": str(target_vid or "") if max_cursor == 0 else "",
        "channel": channel_info,
        "secUid": sec_uid,
        "list": video_list,
        "stats_summary": stats_summary,
        "user_info": check_user_info,
        "hasMore": has_more,
        "maxCursor": next_cursor,
        "video_notice": video_notice,
        "_internal_cost": {
            "cost_usd": round(float(scan_cost_ctx.get("cost_usd") or 0.0), 4),
            "api_calls": int(scan_cost_ctx.get("api_calls") or 0),
            "cached_hits": int(scan_cost_ctx.get("cached_hits") or 0),
        },
    }


# ==============================================================================
# BULK ACCOUNT STATUS & RECOMMENDATION CHECKER (TikHub handler_user_profile)
# ==============================================================================

ACCOUNT_COUNTRY_CACHE_FILE = Path(__file__).resolve().parent / "account_country_cache.json"
_ACCOUNT_COUNTRY_CACHE_LOCK = threading.Lock()
_ACCOUNT_COUNTRY_CACHE: Dict[str, Dict[str, str]] = {"by_handle": {}, "by_uid": {}}
_ACCOUNT_COUNTRY_CACHE_LOADED = False


def _load_account_country_cache_unlocked() -> Dict[str, Any]:
    global _ACCOUNT_COUNTRY_CACHE_LOADED
    if not _ACCOUNT_COUNTRY_CACHE_LOADED:
        _ACCOUNT_COUNTRY_CACHE_LOADED = True
        try:
            raw = json.loads(ACCOUNT_COUNTRY_CACHE_FILE.read_text(encoding='utf-8'))
            if isinstance(raw, dict) and raw.get('version') == 2:
                for bucket in ('by_handle', 'by_uid'):
                    _ACCOUNT_COUNTRY_CACHE[bucket].update({str(k): v for k, v in (raw.get(bucket) or {}).items() if isinstance(v, dict)})
        except (OSError, ValueError, TypeError, AttributeError):
            pass
    return _ACCOUNT_COUNTRY_CACHE


def _save_account_country_cache_unlocked() -> None:
    """Lưu nguyên tử account_country_cache.json xuống đĩa."""
    try:
        tmp_f = ACCOUNT_COUNTRY_CACHE_FILE.with_suffix(".json.tmp")
        tmp_f.write_text(json.dumps(dict(_ACCOUNT_COUNTRY_CACHE, version=2), ensure_ascii=False), encoding="utf-8")
        os.replace(tmp_f, ACCOUNT_COUNTRY_CACHE_FILE)
    except Exception:
        pass


def _is_valid_country_code(code: Any) -> bool:
    c = normalize_country_code(code)
    return len(c) == 2 and c.isalpha() and c not in ("UN", "XX", "ZZ", "EU")


COUNTRY_SOURCES = {'author_profile', 'profile', 'euler', 'tikhub'}
COUNTRY_CACHE_TTL = 0


def _get_cached_account_country(username: str = '', uid: str = '') -> str:
    """Reuse paid country evidence only when the current scan knows the account UID."""
    uid = str(uid or '')
    if not re.fullmatch(r'[1-9][0-9]*', uid):
        return ''
    with _ACCOUNT_COUNTRY_CACHE_LOCK:
        entry = _load_account_country_cache_unlocked()['by_uid'].get(uid)
        if isinstance(entry, dict) and entry.get('source') == 'tikhub':
            return valid_country(entry.get('country'))
    return ''


def _set_cached_account_country(username: str, uid: str, country_code: str, source: str = '') -> None:
    if source == 'tikhub':
        restore_tikhub_country_cache([(uid, country_code)])


def restore_tikhub_country_cache(results) -> int:
    """Import previously verified TikHub results without replacing an existing entry."""
    added = 0
    with _ACCOUNT_COUNTRY_CACHE_LOCK:
        entries = _load_account_country_cache_unlocked()['by_uid']
        for uid, country in results:
            uid = str(uid or '')
            country = valid_country(country)
            if not country or not re.fullmatch(r'[1-9][0-9]*', uid):
                continue
            existing = entries.get(uid)
            if isinstance(existing, dict) and existing.get('source') == 'tikhub' and valid_country(existing.get('country')):
                continue
            entries[uid] = {'country': country, 'source': 'tikhub'}
            added += 1
        if added:
            _save_account_country_cache_unlocked()
    return added


# Simultaneous scans for one UID share the same paid result. Other accounts can run in parallel.
_TIKHUB_COUNTRY_LOCKS = tuple(threading.Lock() for _ in range(64))


def _fetch_tikhub_scan_profile(username, cost):
    key = _get_tikhub_api_key()
    if not key:
        return None
    try:
        response = requests.get(
            'https://api.tikhub.io/api/v1/tiktok/app/v3/handler_user_profile',
            params={'unique_id': username},
            headers={'Authorization': f'Bearer {key}', 'Accept': 'application/json'},
            timeout=(3, 10), allow_redirects=False,
        )
        if response.status_code != 200:
            return None
        cost['api_calls'] += 1
        cost['cost_usd'] = round(cost['cost_usd'] + 0.001, 6)
        body = response.json()
        user = (body.get('data') or {}).get('user') if body.get('code') == 200 else None
        if (isinstance(user, dict)
                and str(user.get('unique_id') or '').lower() == username.lower()
                and str(user.get('uid') or '').isdigit() and user.get('sec_uid')):
            return user
    except (requests.RequestException, ValueError, AttributeError):
        pass
    return None


TIKHUB_COUNTRY_COST_USD = 0.001


def _fetch_tikhub_account_country(username, uid, cost, api_key=None):
    handle = str(username or '').strip().lstrip('@').lower()
    if not re.fullmatch(r'[a-z0-9._-]{2,36}', handle):
        return ''
    key = api_key if api_key is not None else _get_tikhub_api_key()
    if not key:
        return ''
    try:
        response = requests.get(
            'https://api.tikhub.io/api/v1/tiktok/app/v3/fetch_user_country_by_username',
            params={'username': handle},
            headers={'Authorization': f'Bearer {key}', 'Accept': 'application/json'},
            timeout=(3, 8), allow_redirects=False,
        )
        if response.status_code != 200:
            return ''
        cost['api_calls'] = cost.get('api_calls', 0) + 1
        cost['cost_usd'] = round(cost.get('cost_usd', 0.0) + TIKHUB_COUNTRY_COST_USD, 6)
        body = response.json()
        data = body.get('data') if isinstance(body, dict) and body.get('code') == 200 else None
        if not isinstance(data, dict) or str(data.get('username') or '').lower() != handle:
            return ''
        returned_uid = str(data.get('user_id') or '')
        if not re.fullmatch(r'[1-9][0-9]*', returned_uid) or (str(uid).isdigit() and returned_uid != str(uid)):
            return ''
        country = valid_country(data.get('country'))
        if country:
            _set_cached_account_country(handle, returned_uid, country, 'tikhub')
        return country
    except (requests.RequestException, ValueError):
        return ''


def resolve_account_country(username, uid='', *, posts=None, profile_country='', borrowed=False,
                            sec_uid='', paid_cost=None, tikhub_api_key=None):
    """Read free account evidence first. Only foreground scans with a cost record may use TikHub."""
    country, source = country_evidence(posts, profile_country)
    if not country:
        country = _get_cached_account_country(username, uid)
        source = 'tikhub_cache' if country else ''
    if not country and borrowed:
        country = _fetch_account_country_free_borrowed(username, sec_uid, uid=uid)
        source = 'profile' if country else ''
    if not country:
        # Serialize Euler calls per process without caching the country across checks.
        with _COUNTRY_RESOLVE_LOCK:
            country = euler_country_client.lookup(username)
            source = 'euler' if country else ''
    if not country and paid_cost is not None:
        lookup_key = str(uid) if str(uid).isdigit() else str(username or '').lower()
        with _TIKHUB_COUNTRY_LOCKS[hash(lookup_key) % len(_TIKHUB_COUNTRY_LOCKS)]:
            country = _get_cached_account_country(username, uid)
            if country:
                source = 'tikhub_cache'
            else:
                country = _fetch_tikhub_account_country(username, uid, paid_cost, tikhub_api_key)
                source = 'tikhub' if country else ''
    return country, source


_COUNTRY_RESOLVE_LOCK = threading.Lock()


def _extract_handle_from_url_or_text(raw: str) -> str:
    """Trích xuất handle sạch từ link tiktok.com/@user, @user hoặc username thuần."""
    s = str(raw or "").strip()
    if not s:
        return ""
    m_at = re.search(r"tiktok\.com/@([^/?#&\s]+)", s, re.I)
    if m_at:
        cand = m_at.group(1)
    elif "tiktok.com/" in s.lower():
        after = re.split(r"tiktok\.com/", s, maxsplit=1, flags=re.I)[-1]
        cand = after.split("?")[0].split("#")[0].split("/")[0]
        if cand.lower() in ("video", "photo", "v", "t", "explore", "foryou", "following", "live", "discover", "music", "tag"):
            return ""
    else:
        cand = s.split("?")[0].split("#")[0].split("/")[0]
    cand = urllib.parse.unquote(cand).strip().lstrip("@").lower()
    return cand if re.match(r"^[a-z0-9._-]{2,36}$", cand) else ""


def _resolve_bulk_account_handle(raw_input: str) -> str:
    """Chuẩn hóa mọi dạng @user, link hồ sơ, link video hoặc link rút gọn vt/vm về username sạch."""
    s = str(raw_input or "").strip()
    if not s:
        return ""
    if re.search(r"https?://(?:vt|vm)\.tiktok\.com/|tiktok\.com/t/", s, re.I):
        m_url = re.search(r"https?://\S+", s)
        target_url = m_url.group(0) if m_url else s
        try:
            r = requests.get(target_url, headers={"User-Agent": DEFAULT_UA}, allow_redirects=True, timeout=8)
            h_redir = _extract_handle_from_url_or_text(r.url or "")
            if h_redir:
                return h_redir
            m_uid_txt = re.search(r'"uniqueId":"([^"]+)"', r.text or "")
            if m_uid_txt:
                h_html = _extract_handle_from_url_or_text(m_uid_txt.group(1))
                if h_html:
                    return h_html
        except Exception:
            return ""
    return _extract_handle_from_url_or_text(s)


ACCOUNT_LABELS_VERSION = 2


def _parse_account_labels(raw_labels: Any) -> Dict[str, Any]:
    """Chuẩn hóa trường account_labels từ TikTok Mobile API thành trạng thái đề xuất rõ ràng."""
    labels_list: List[Dict[str, Any]] = []
    if isinstance(raw_labels, str) and raw_labels.strip().startswith(("[", "{")):
        try:
            raw_labels = json.loads(raw_labels)
        except Exception:
            raw_labels = [{'content': 'Nhãn tài khoản chưa đọc được', 'label_type': None}]
    elif isinstance(raw_labels, str) and raw_labels.strip():
        raw_labels = [raw_labels]
    if isinstance(raw_labels, dict):
        raw_labels = [raw_labels]
    if isinstance(raw_labels, list):
        for item in raw_labels:
            if isinstance(item, dict):
                labels_list.append({
                    "content": str(item.get("content") or "").strip(),
                    "label_type": item.get("label_type"),
                })
            elif isinstance(item, str) and item.strip():
                labels_list.append({"content": item.strip(), "label_type": None})

    for lb in labels_list:
        c_low = lb["content"].lower()
        # label_type=2 is also used for "First warning". It is not evidence of
        # recommendation ineligibility without an explicit recommendation label.
        if any(text in c_low for text in ('not recommended', 'not being recommended',
                'ineligible for recommendation', 'not eligible for recommendation',
                'không được đề xuất', 'không đủ điều kiện đề xuất')):
            return {
                "recommend_status": "not_recommended",
                "recommend_label": "Tài khoản không được đề xuất",
                "is_not_recommended": True,
                "raw_labels": labels_list,
                "account_labels_version": ACCOUNT_LABELS_VERSION,
                "recommend_note": 'API trả nhãn trực tiếp về việc không đủ điều kiện đề xuất. Không phải kết luận khóa đăng nhập.',
            }

    first_warn = next((lb["content"] for lb in labels_list if lb.get("content")), "")
    if labels_list:
        first_warning = any(lb['content'].lower() in ('first warning', 'cảnh báo lần đầu', 'cảnh báo đầu tiên') for lb in labels_list)
        label_vn = 'Cảnh báo lần đầu' if first_warning else "Cảnh báo tài khoản"
        return {
            "recommend_status": "warning",
            "recommend_label": label_vn,
            "is_not_recommended": False,
            "raw_labels": labels_list,
            "account_labels_version": ACCOUNT_LABELS_VERSION,
            "recommend_note": 'Nhãn API: ' + (first_warn or 'Có nhãn chưa xác định') + '. Chưa đủ bằng chứng để kết luận tài khoản không được đề xuất.',
        }

    return {
        "recommend_status": "ok",
        "recommend_label": "Đề xuất bình thường",
        "is_not_recommended": False,
        "raw_labels": [],
        "account_labels_version": ACCOUNT_LABELS_VERSION,
        "recommend_note": 'API chưa trả nhãn hạn chế đề xuất. Đây không phải kiểm tra khả năng đăng nhập hay bảo đảm lượt xem.',
    }


def _first_avatar_url(usr: Dict[str, Any]) -> str:
    """Chọn URL ảnh đại diện đầu tiên khả dụng từ hồ sơ Mobile API."""
    for key in ("avatar_larger", "avatar_medium", "avatar_thumb", "avatar_300x300", "avatar_168x168"):
        av_obj = usr.get(key)
        if isinstance(av_obj, dict):
            urls = av_obj.get("url_list")
            if isinstance(urls, list):
                for u in urls:
                    if isinstance(u, str) and u.startswith("http"):
                        return u
        elif isinstance(av_obj, str) and av_obj.startswith("http"):
            return av_obj
    return ""


def _fetch_account_country_free_borrowed(
    unique_id: str,
    sec_uid: str,
    *,
    has_videos: bool = True,
    is_private: bool = False,
    uid: str = '',
) -> str:
    """Read only the requested account's own profile fields, never video location."""
    if not unique_id:
        return ''
    pool = get_borrowed_cookies_pool(exclude_username=unique_id)
    return borrowed_profile_country(unique_id, uid, pool, http=requests, default_ua=DEFAULT_UA)


def check_single_account_profile_tikhub(raw_input: str, api_key: str = "") -> Dict[str, Any]:
    """Kiểm tra trạng thái đề xuất (account_labels), ngày tạo & follow (đúng 1 request TikHub $0.001); quốc gia lấy 0đ từ cache/cookie mượn."""
    handle = _resolve_bulk_account_handle(raw_input)
    if not handle:
        return {
            "ok": False,
            "input": str(raw_input or "").strip(),
            "unique_id": "",
            "error": "Đường dẫn hoặc @username không hợp lệ.",
            "_api_calls": 0,
            "_cached_country_hit": False,
        }

    tik_key = (api_key or _get_tikhub_api_key()).strip()
    if not tik_key:
        return {
            "ok": False,
            "input": str(raw_input or "").strip(),
            "unique_id": handle,
            "error": "Chưa cấu hình TIKHUB_API_KEY trên máy chủ.",
            "_api_calls": 0,
            "_cached_country_hit": False,
        }

    hdrs = {"Authorization": f"Bearer {tik_key}", "Accept": "application/json"}
    api_calls = 0
    cached_hit = False

    try:
        r = requests.get(
            "https://api.tikhub.io/api/v1/tiktok/app/v3/handler_user_profile",
            headers=hdrs,
            params={"unique_id": handle},
            timeout=15,
        )
        body = r.json() if r.content else {}
    except Exception as exc:
        return {
            "ok": False,
            "input": str(raw_input or "").strip(),
            "unique_id": handle,
            "error": f"Lỗi kết nối API: {exc}",
            "_api_calls": 0,
            "_cached_country_hit": False,
        }

    if r.status_code != 200 or not isinstance(body, dict) or body.get("code") != 200:
        return {
            "ok": False,
            "input": str(raw_input or "").strip(),
            "unique_id": handle,
            "error": "Không tìm thấy tài khoản hoặc tài khoản đã bị khóa.",
            "_api_calls": 0,
            "_cached_country_hit": False,
        }

    api_calls += 1
    usr = (body.get("data") or {}).get("user")
    if not isinstance(usr, dict) or not str(usr.get("uid") or "").strip():
        return {
            "ok": False,
            "input": str(raw_input or "").strip(),
            "unique_id": handle,
            "error": "Không tìm thấy tài khoản hoặc tài khoản đã bị khóa.",
            "_api_calls": api_calls,
            "_cached_country_hit": False,
        }

    uid = str(usr.get("uid") or "").strip()
    sec_uid = str(usr.get("sec_uid") or "").strip()
    unique_id = str(usr.get("unique_id") or handle).lstrip("@").strip() or handle
    nickname = str(usr.get("nickname") or unique_id)
    avatar = _first_avatar_url(usr)

    followers = int(usr.get("follower_count") or 0)
    following = int(usr.get("following_count") or 0)
    videos = int(usr.get("aweme_count") or 0)
    likes = int(usr.get("total_favorited") or 0)
    is_private = bool(usr.get("secret"))

    create_date = decode_snowflake_timestamp(uid) or "—"
    if create_date == "—":
        try:
            ct = int(usr.get("create_time") or 0)
            if ct > 0:
                create_date = datetime.datetime.fromtimestamp(ct).strftime("%d/%m/%Y")
        except Exception:
            pass

    profile_country = next((valid_country(usr.get(k)) for k in ('region', 'country', 'account_region') if valid_country(usr.get(k))), '')
    country_cost = {}
    country_code, country_source = resolve_account_country(
        unique_id, uid, profile_country=profile_country, borrowed=True, sec_uid=sec_uid,
        paid_cost=country_cost, tikhub_api_key=tik_key)
    api_calls += country_cost.get('api_calls', 0)
    cached_hit = country_source == 'tikhub_cache'

    region_disp = format_full_country_display(country_code) if country_code else "Không rõ"
    label_info = _parse_account_labels(usr.get("account_labels"))

    return {
        "ok": True,
        "input": str(raw_input or "").strip(),
        "uid": uid,
        "sec_uid": sec_uid,
        "unique_id": unique_id,
        "nickname": nickname,
        "avatar": avatar,
        "create_date": create_date,
        "region": country_code,
        "country_source": country_source,
        "region_display": region_disp,
        "followers": followers,
        "followers_fmt": format_count_compact(followers),
        "following": following,
        "videos": videos,
        "likes": likes,
        "is_private": is_private,
        **label_info,
        "_api_calls": api_calls,
        "_cached_country_hit": cached_hit,
    }


def check_accounts_batch_tikhub(raw_inputs: List[str], max_workers: int = 6, on_result=None) -> Dict[str, Any]:
    """Kiểm tra song song danh sách tài khoản TikTok (lọc trùng & giữ nguyên thứ tự)."""
    cleaned_raws = [str(x or "").strip() for x in (raw_inputs or []) if str(x or "").strip()]
    if not cleaned_raws:
        return {
            "success": False,
            "error": "Vui lòng nhập ít nhất 1 @username hoặc link TikTok.",
            "results": [],
            "summary": {"total": 0, "ok_count": 0, "not_recommended_count": 0, "warning_count": 0, "error_count": 0},
            "api_calls": 0,
            "cached_country_hits": 0,
            "cost_usd": 0.0,
            "duplicate_lines_skipped": 0,
        }

    # Giải link rút gọn & chuẩn hóa handle song song trước khi lọc trùng để tránh gọi API trùng
    resolve_workers = min(8, max(1, len(cleaned_raws)))
    with ThreadPoolExecutor(max_workers=resolve_workers) as r_ex:
        resolved_handles = list(r_ex.map(_resolve_bulk_account_handle, cleaned_raws))

    seen_keys = set()
    unique_items: List[Tuple[str, str]] = []
    dup_skipped = 0
    for raw_in, h_res in zip(cleaned_raws, resolved_handles):
        dedup_k = h_res if h_res else f"raw:{raw_in.lower()}"
        if dedup_k in seen_keys:
            dup_skipped += 1
            continue
        seen_keys.add(dedup_k)
        unique_items.append((raw_in, h_res or raw_in))

    api_key = _get_tikhub_api_key()
    workers = min(max(1, int(max_workers or 6)), max(1, len(unique_items)))
    with ThreadPoolExecutor(max_workers=workers) as ex:
        pending = {ex.submit(check_single_account_profile_tikhub, pair[1], api_key=api_key): index
                   for index, pair in enumerate(unique_items)}
        raw_results = [None] * len(unique_items)
        for future in as_completed(pending):
            index = pending[future]
            item = future.result()
            raw_results[index] = item
            if on_result:
                clean = dict(item)
                calls = int(clean.pop('_api_calls', 0) or 0)
                cached = bool(clean.pop('_cached_country_hit', False))
                clean['input'] = unique_items[index][0]
                on_result({'index': index, 'total': len(unique_items), 'result': clean,
                           'api_calls': calls, 'cached_country_hits': int(cached)})

    results: List[Dict[str, Any]] = []
    total_calls = 0
    cached_hits = 0
    ok_cnt = 0
    not_rec_cnt = 0
    warn_cnt = 0
    err_cnt = 0

    for (orig_raw, _), item in zip(unique_items, raw_results):
        item_clean = dict(item)
        item_clean["input"] = orig_raw
        total_calls += int(item_clean.pop("_api_calls", 0) or 0)
        if item_clean.pop("_cached_country_hit", False):
            cached_hits += 1

        if not item_clean.get("ok"):
            err_cnt += 1
        elif item_clean.get("recommend_status") == "not_recommended":
            not_rec_cnt += 1
        elif item_clean.get("recommend_status") == "warning":
            warn_cnt += 1
        else:
            ok_cnt += 1
        results.append(item_clean)

    return {
        "success": True,
        "results": results,
        "summary": {
            "total": len(results),
            "ok_count": ok_cnt,
            "not_recommended_count": not_rec_cnt,
            "warning_count": warn_cnt,
            "error_count": err_cnt,
        },
        "api_calls": total_calls,
        "cached_country_hits": cached_hits,
        "cost_usd": round(total_calls * 0.001, 4),
        "duplicate_lines_skipped": dup_skipped,
    }
