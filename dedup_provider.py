"""Prefer the local independent reader; keep the existing engine as explicit fallback.

This module never imports the reader's session, signer, native modules or Manager.
"""
from concurrent.futures import ThreadPoolExecutor
import copy
import datetime
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

import requests
import core_dedup
from account_country_evidence import country_evidence

ROOT=Path(__file__).resolve().parent
READER_DIR=Path(os.getenv('INDEPENDENT_READER_DIR',str(ROOT/'independent_reader')))


def _first_url(*objects):
    """Prefer browser-readable images, keeping TikTok's signed URLs unchanged."""
    candidates=[]
    for obj in objects:
        values=[obj] if isinstance(obj,str) else (obj.get('url_list') or obj.get('urlList') or []) if isinstance(obj,dict) else []
        candidates.extend(value for value in values if isinstance(value,str) and value.startswith(('https://','http://')))
    def rank(value):
        path=urlsplit(value).path.lower()
        if path.endswith(('.jpeg','.jpg','.png')):return 0
        if path.endswith(('.webp','.awebp','.avif','.gif')):return 1
        if path.endswith(('.heic','.heif')):return 3
        return 2
    return min(candidates,key=rank) if candidates else ''


def _native_moderation(post):
    """Preserve the legacy reason wording and exact reason-code formatter."""
    status = post.get('status') or {}
    context = (((post.get('content_model') or {}).get('standard_biz') or {}).get('penalty_context')
               or post.get('penaltyContext') or {})
    code = int(post.get('status_code') or context.get('video_status') or 0)
    takedown = bool(post.get('is_takedown') or code in (141, 142, 144))
    prohibited = bool(status.get('is_prohibited') or post.get('isProhibited'))
    ec = int(context.get('ec_global_verdict') or 0)
    tns_ban = ec not in (0, 1) or any(
        int(context.get(k) or 0) not in (0, 102, 140, 143)
        for k in ('tns_status', 'arb_content_safety_status', 'status'))
    codes = post.get('reason_codes') or context.get('reason_codes') or []
    info = post.get('penalty_reason_info_list') or context.get('penalty_reason_info_list') or []
    detail, _ = core_dedup._format_penalty_reason_details_native(
        [{'reason_codes': codes, 'penalty_reason_info_list': info}], codes,
        int(post.get('appeal_status') or context.get('appeal_status') or 0))
    detail = detail or str(post.get('penalty_details') or post.get('shadowReason')
                           or context.get('penalty_detail') or '').strip()
    if detail in ('Không lên FYP', 'Án phạt'):
        detail = ''
    copyright = bool(post.get('is_copyright') or any(
        k in detail.lower() for k in ('bản quyền', 'copyright', 'tắt âm', 'âm thanh vi phạm')))
    fyp = bool(post.get('is_nff_or_nr') is True or post.get('is_fyp_restricted')
               or tns_ban or copyright or takedown or prohibited)
    if codes or info or detail:
        fyp = True
    reasons = []
    if detail:
        reasons.append(detail)
    elif copyright:
        reasons.append('Vi phạm bản quyền âm thanh / hình ảnh (TikTok tự khóa Riêng tư & ngừng đề xuất Xu hướng)')
    elif takedown:
        reasons.append('Video bị TikTok gỡ bỏ do vi phạm Tiêu chuẩn Cộng đồng')
    elif prohibited:
        reasons.append('Vi phạm Tiêu chuẩn Cộng đồng TikTok (Bị cấm phân phối)')
    elif fyp:
        reasons.append('Không đủ điều kiện xuất hiện trên bảng tin Cho bạn (Hạn chế FYP · Cần cookie chính chủ để xem chi tiết lý do)')
    elif context.get('display_penalty_type'):
        reasons.append('Mất đề xuất Xu hướng (FYP): Đang dính án phạt kiểm duyệt nội dung của TikTok')
        fyp = True
    for key, text in [('in_reviewing', 'Đang xét duyệt'), ('self_see', 'Chỉ mình tôi')]:
        if status.get(key):
            reasons.append(text)
    return {'is_fyp_restricted': fyp, 'is_copyright': copyright, 'is_takedown': takedown,
            'status_code': code, 'reason_codes': codes, 'penalty_reason_info_list': info,
            'penalty_details': ', '.join(reasons), 'shadowReason': ', '.join(reasons),
            'shadow': bool(reasons), 'has_penalty': bool(reasons)}


def _resolve_tool_account_auth(username: str, cookie_str: str = '', proxy_str: str = '', allow_tool_self_cookies: bool = False):
    """Resolve (is_self, cookie, ua, proxy) from explicit cookie or local tool stores."""
    eff_proxy = str(proxy_str or '').strip()
    eff_ua = core_dedup.DEFAULT_UA
    if cookie_str:
        return True, cookie_str, eff_ua, eff_proxy
    if not allow_tool_self_cookies:
        return False, '', eff_ua, eff_proxy
    u_clean = str(username or '').lstrip('@').strip().lower()
    if not u_clean:
        return False, '', eff_ua, eff_proxy

    is_self = False
    eff_cookie = ''

    def _decrypt_ck(raw_ck: str) -> str:
        ck = str(raw_ck or '').strip()
        if ck.startswith('dpapi:') and getattr(core_dedup, 'unprotect_secret', None):
            try:
                ck = core_dedup.unprotect_secret(ck) or ''
            except Exception:
                ck = ''
        return ck

    try:
        if getattr(core_dedup, 'ConfigStore', None):
            _, accs = core_dedup.ConfigStore().load()
            for a in accs:
                un = str(getattr(a, 'username', '') or getattr(a, 'name', '')).lstrip('@').strip().lower()
                if un == u_clean:
                    is_self = True
                    eff_cookie = _decrypt_ck(getattr(a, 'tiktok_cookie', ''))
                    if getattr(a, 'user_agent', ''):
                        eff_ua = str(getattr(a, 'user_agent', ''))
                    break
    except Exception:
        pass

    if not eff_cookie:
        try:
            pool_file = ROOT / 'cookie_pool.json'
            if pool_file.exists():
                accs_map = (json.loads(pool_file.read_text('utf-8')) or {}).get('accounts') or {}
                for k, a_info in accs_map.items():
                    if str(k).lstrip('@').strip().lower() == u_clean and isinstance(a_info, dict):
                        is_self = True
                        eff_cookie = _decrypt_ck(a_info.get('cookie', ''))
                        if a_info.get('user_agent'):
                            eff_ua = str(a_info['user_agent'])
                        if not eff_proxy and a_info.get('proxy'):
                            eff_proxy = str(a_info['proxy'])
                        break
        except Exception:
            pass

    if not eff_cookie:
        try:
            import studio_engine
            for s_info in list(getattr(studio_engine, 'ACTIVE_STUDIO_ACCOUNTS', {}).values()):
                if not isinstance(s_info, dict):
                    continue
                acc_obj = s_info.get('account') or {}
                a_un = str(acc_obj.get('uniqueId') or acc_obj.get('username') or '').lstrip('@').strip().lower()
                if a_un == u_clean:
                    is_self = True
                    eff_cookie = _decrypt_ck(s_info.get('cookie', ''))
                    if s_info.get('user_agent'):
                        eff_ua = str(s_info['user_agent'])
                    if not eff_proxy and s_info.get('proxy'):
                        eff_proxy = str(s_info['proxy'])
                    break
        except Exception:
            pass

    if not is_self:
        try:
            cg_file = ROOT / 'channel_groups.json'
            if cg_file.exists():
                cg_raw = json.loads(cg_file.read_text('utf-8')) or {}
                tuan_obj = (cg_raw.get('users') or cg_raw).get('tuandzvcc') if isinstance(cg_raw, dict) else None
                if isinstance(tuan_obj, dict):
                    for grp in (tuan_obj.get('groups') or []):
                        for ch in (grp.get('channels') or []):
                            ch_un = str(ch.get('username') or '').lstrip('@').strip().lower()
                            if ch_un == u_clean:
                                is_self = True
                                break
                        if is_self:
                            break
        except Exception:
            pass

    return is_self, eff_cookie, eff_ua, eff_proxy


def _is_in_tool_accounts(username: str, cookie_str: str = '', allow_tool_self_cookies: bool = False) -> bool:
    is_self, _, _, _ = _resolve_tool_account_auth(
        username, cookie_str=cookie_str, allow_tool_self_cookies=allow_tool_self_cookies
    )
    return is_self


def _extract_post_desc_local(post):
    desc = str(post.get('desc') or '').strip()
    if desc:
        return desc
    oct_obj = post.get('original_client_text')
    if isinstance(oct_obj, dict) and oct_obj.get('markup_text'):
        txt = re.sub(r'<[^>]+>', '', str(oct_obj['markup_text'])).strip()
        txt = re.sub(r'[ \t]+', ' ', txt)
        if txt:
            return txt
    return str(post.get('content_desc') or '').strip()


def _enrich_missing_descriptions(payload, cookie_str='', proxy_str='', cursor=0):
    profile = payload.get('profile') or {}
    data_obj = payload.get('data') or {}
    posts = data_obj.get('aweme_list') or []
    if not posts:
        return
    missing = []
    for p in posts:
        if not isinstance(p, dict):
            continue
        loc = _extract_post_desc_local(p)
        if loc:
            p['desc'] = loc
        else:
            missing.append(p)

    sec_uid = str(profile.get('secUid') or '')
    if missing and sec_uid.startswith('MS4wLj'):
        cookies_try = []
        seen_ck = set()
        if cookie_str:
            cookies_try.append((cookie_str, core_dedup.DEFAULT_UA, proxy_str))
            seen_ck.add(cookie_str)
        try:
            for p_c, p_ua, p_px in core_dedup.get_borrowed_cookies_pool():
                if p_c and p_c not in seen_ck:
                    cookies_try.append((p_c, p_ua or core_dedup.DEFAULT_UA, p_px or ''))
                    seen_ck.add(p_c)
                if len(cookies_try) >= 2:
                    break
        except Exception:
            pass

        api_cursor = 0
        if int(cursor or 0) > 0:
            max_ct = max((int(p.get('create_time') or 0) for p in missing), default=0)
            if max_ct > 0:
                api_cursor = (max_ct + 15) * 1000

        desc_map = {}
        fetch_lim = max(len(posts), 18)
        for ck, ua, px in cookies_try:
            try:
                web_items = core_dedup.fetch_external_channel_videos_creator_api(
                    sec_uid=sec_uid,
                    cookie_str=ck,
                    ua_str=ua,
                    proxy_str=px,
                    max_videos=fetch_lim,
                    max_cursor=api_cursor,
                )
                if web_items:
                    for wit in web_items:
                        if not isinstance(wit, dict):
                            continue
                        wid = str(wit.get('id') or '').strip()
                        wdesc = str(wit.get('desc') or '').strip()
                        if not wdesc and isinstance(wit.get('contents'), list) and wit['contents']:
                            wdesc = str((wit['contents'][0] or {}).get('desc') or '').strip()
                        if wid and wdesc:
                            desc_map[wid] = wdesc
                    if desc_map:
                        break
            except Exception:
                pass

        for p in missing:
            aid = str(p.get('aweme_id') or '').strip()
            if aid in desc_map:
                p['desc'] = desc_map[aid]

    for p in missing:
        if not str(p.get('desc') or '').strip():
            cha = p.get('cha_list')
            if isinstance(cha, list) and cha:
                tags = [f"#{str(c.get('cha_name')).strip()}" for c in cha if isinstance(c, dict) and str(c.get('cha_name') or '').strip()]
                if tags:
                    p['desc'] = ' '.join(tags)


def _remember_origin_metadata(posts):
    """Persist immutable video ownership/size, never cached moderation verdicts."""
    cache = core_dedup._load_origin_meta_cache()
    now = int(time.time())
    changed = False
    with core_dedup._ORIGIN_META_CACHE_LOCK:
        for post in posts:
            if not isinstance(post, dict):
                continue
            aid = str(post.get('aweme_id') or '')
            author = post.get('author') or {}
            if not isinstance(author, dict):
                continue
            uid = str(author.get('uid') or '')
            if not aid.isdigit() or not uid.isdigit():
                continue
            video = post.get('video') or {}
            if not isinstance(video, dict):
                continue
            try:
                duration = float(video.get('duration') or 0) / 1000
                if not duration:
                    raw = float(post.get('duration') or 0)
                    duration = raw / 1000 if raw >= 1000 else raw
                address = video.get('play_addr') or {}
                size = int(address.get('data_size') or 0) if isinstance(address, dict) else 0
            except (TypeError, ValueError):
                continue
            previous = cache.get(aid) if isinstance(cache.get(aid), dict) else {}
            record = {'author_uid': uid, 'author_unique_id': str(author.get('unique_id') or ''),
                      'dur_s': duration, 'data_size': size, 'unavailable': False}
            # Preserve richer reference data when the current payload omits it.
            if previous.get('author_uid') == uid:
                record['dur_s'] = duration or previous.get('dur_s') or 0
                record['data_size'] = size or previous.get('data_size') or 0
                record['author_unique_id'] = record['author_unique_id'] or previous.get('author_unique_id') or ''
            record['create_time'] = post.get('create_time') or previous.get('create_time') or 0
            record['desc'] = str(post.get('desc') or previous.get('desc') or '')[:600]
            record['cover_url'] = _first_url(video.get('cover'), video.get('origin_cover'), video.get('dynamic_cover')) or previous.get('cover_url') or ''
            try:
                previous_ts = int(previous.get('ts') or 0)
            except (TypeError, ValueError):
                previous_ts = 0
            if any(previous.get(k) != v for k, v in record.items()) or now - previous_ts > 86400:
                cache[aid] = dict(record, ts=now)
                changed = True
    if changed:
        core_dedup._save_origin_meta_cache()


def _resolve_payload_country(payload, paid_cost=None):
    profile=payload['profile'];data=payload['data'];posts=data['aweme_list']
    username=profile['username'];author=next((p.get('author') for p in posts if isinstance(p.get('author'),dict)),{}) or {}
    return core_dedup.resolve_account_country(
        username, str(author.get('uid') or profile.get('uid') or ''),
        posts=posts, profile_country=profile.get('region') or profile.get('account_region') or '',
        borrowed=True, sec_uid=profile.get('secUid') or '', paid_cost=paid_cost)


def format_native(payload, cookie_str='', proxy_str='', allow_tool_self_cookies=False, extra_by_id=None, resolved_country=None):
    """Map mobile data and resolve account country through the shared lookup chain."""
    profile=payload['profile'];data=payload['data'];posts=data['aweme_list']
    username=profile['username'];author=next((p.get('author') for p in posts if isinstance(p.get('author'),dict)),{}) or {}
    region, country_source = resolved_country if resolved_country is not None else _resolve_payload_country(payload)
    region_display=core_dedup.format_full_country_display(region) if region else '—'
    uid=str(author.get('uid') or profile.get('uid') or '---')
    created=core_dedup.decode_snowflake_timestamp(uid) or '—'
    rows=[];ids={str(p.get('aweme_id')) for p in posts}
    lookup_by_id={str(k):v for k,v in (extra_by_id or {}).items() if isinstance(v,dict)}
    for p in posts:
        if p.get('aweme_id'):
            lookup_by_id[str(p.get('aweme_id'))]=p
    origin_meta_cache={}
    try:
        origin_meta_cache=core_dedup._load_origin_meta_cache() if hasattr(core_dedup,'_load_origin_meta_cache') else {}
    except Exception:
        origin_meta_cache={}
    for post in posts:
        if post.get('group_id') is None:raise ValueError('Missing group_id')
        aid=str(post.get('aweme_id') or '');group=str(post.get('group_id') or '')
        stats=post.get('statistics') or {};video=post.get('video') or {};status=post.get('status') or {}
        this_ms=int(video.get('duration') or 0)
        if not this_ms and int(post.get('duration') or 0)>0:
            d_raw=int(post.get('duration') or 0)
            this_ms=d_raw if d_raw>=1000 else d_raw*1000
        this_sz=int(((video.get('play_addr') or {}) if isinstance(video.get('play_addr'),dict) else {}).get('data_size') or 0)
        dup=bool(group and group not in ('0','None','null') and group!=aid)
        same_ch=bool(dup and group in lookup_by_id)
        if dup:
            orig_ms=0;orig_sz=0
            if group in lookup_by_id:
                orig_p=lookup_by_id[group];orig_v=orig_p.get('video') or {}
                orig_ms=int(orig_v.get('duration') or 0)
                if not orig_ms and int(orig_p.get('duration') or 0)>0:
                    od_raw=int(orig_p.get('duration') or 0)
                    orig_ms=od_raw if od_raw>=1000 else od_raw*1000
                orig_sz=int(((orig_v.get('play_addr') or {}) if isinstance(orig_v.get('play_addr'),dict) else {}).get('data_size') or 0)
            elif isinstance(origin_meta_cache.get(group),dict):
                om=origin_meta_cache[group]
                om_uid=str(om.get('author_uid') or '').strip()
                om_un=str(om.get('author_unique_id') or '').lstrip('@').strip().lower()
                if (uid and uid!='---' and om_uid==uid) or (username and om_un==username.lstrip('@').strip().lower()):
                    same_ch=True
                    orig_ms=int(float(om.get('dur_s') or 0)*1000)
                    orig_sz=int(om.get('data_size') or 0)
            if same_ch and this_ms>0 and orig_ms>0:
                is_exact_repost=(abs(this_ms-orig_ms)<=400 and (this_sz==0 or orig_sz==0 or abs(this_sz-orig_sz)/max(this_sz,orig_sz)<0.03))
                if not is_exact_repost:
                    dup=False
                    same_ch=False
                    group=aid
        moderation = _native_moderation(post)
        ct=int(post.get('create_time') or 0)
        date=datetime.datetime.fromtimestamp(ct,datetime.timezone.utc) if ct else None
        duration=max(0,int(video.get('duration') or post.get('duration') or 0)//1000)
        play_addr = video.get('play_addr') or video.get('playAddr') or {}
        vid_uri = str((play_addr.get('uri') if isinstance(play_addr, dict) else '') or video.get('vid') or video.get('videoID') or '').strip().lower()
        dev_plat = str(post.get('device_platform') or '').strip().lower()
        shoot_tab = post.get('shoot_tab') or post.get('shoot_tab_name')
        c_funcs = ((post.get('creation_info') or {}).get('creation_used_functions') or []) if isinstance(post.get('creation_info'), dict) else []
        c_orig_type = post.get('content_original_type')
        has_explicit_mobile = bool(
            (shoot_tab and str(shoot_tab) not in ('0', 'None'))
            or (isinstance(c_funcs, list) and len(c_funcs) > 0)
            or (c_orig_type not in (None, '', 0, '0'))
        )
        is_explicit_web_plat = dev_plat in ('web_pc', 'pc', 'web')
        is_vod_web = bool(re.match(r'^v[0-9a-z]{2}025', vid_uri)) or 'btag=e000b0000' in str(play_addr)
        if is_explicit_web_plat:
            dev_kind, src_lbl, src_icon = 'web', 'Web (PC)', 'fa-desktop'
        elif has_explicit_mobile:
            is_cam = (shoot_tab and str(shoot_tab) not in ('0', 'None')) or c_orig_type in (2, '2')
            dev_kind, src_lbl, src_icon = 'phone', 'Mobile (Camera)' if is_cam else 'Phone (Gallery)', 'fa-camera' if is_cam else 'fa-mobile-screen'
        elif is_vod_web:
            dev_kind, src_lbl, src_icon = 'web', 'Web (PC)', 'fa-desktop'
        else:
            dev_kind, src_lbl, src_icon = 'phone', 'Phone (Gallery)', 'fa-mobile-screen'
        music_obj = post.get('music') if isinstance(post.get('music'), dict) else {}
        is_muted_val = bool(post.get('is_muted') or music_obj.get('mute_share') or music_obj.get('mute') or music_obj.get('status') == 2)
        row={'id':aid,'awemeId':aid,'aweme_id':aid,'group_id':group,'groupId':group,
            'is_dup':dup,'is_same_channel_dup':bool(dup and same_ch),
            'origin_url':f'https://www.tiktok.com/@{username if same_ch else "tiktok"}/video/{group}' if dup else '',
            'has_origin_link':dup,'dup_reason':'Trùng group_id với video khác' if dup else '',
            'desc':post.get('desc') or '','desc_clean':core_dedup.clean_desc_text(post.get('desc') or ''),
            'create_time':ct,'date_utc':date.strftime('%d/%m/%Y %H:%M') if date else '',
            'date_local':date.astimezone(datetime.timezone(datetime.timedelta(hours=7))).strftime('%d/%m/%Y %H:%M') if date else '',
            'device':dev_kind,'source':src_lbl,
            'source_icon':src_icon,
            'quality':core_dedup._extract_aweme_quality_label(video) or 'Chuẩn',
            'region':post.get('region') or region,'region_display':core_dedup.format_full_country_display(post.get('region') or region) if post.get('region') or region else '—',
            **moderation,'is_prohibited':bool(status.get('is_prohibited')),
            'is_private':bool(status.get('is_private') or status.get('self_see')),
            'is_crp_punished':False,
            'is_muted':is_muted_val,
            'duration_sec':duration,
            'duration_str':f'{duration//60}:{duration%60:02d}' if duration else '',
            'cover_url':_first_url(video.get('cover'),video.get('origin_cover'),video.get('dynamic_cover')),
            'comparison_cover_url':_first_url(video.get('origin_cover')),
            'share_url':f'https://www.tiktok.com/@{username}/video/{aid}'}
        for key in ('play','digg','comment','share','collect'):
            value=int(stats.get(key+'_count') or 0);row[key+'_count']=value
            row[key+'_count_fmt']=core_dedup.format_count_compact(value)
        rows.append(row)
    is_self_flag, eff_cookie, eff_ua, eff_proxy = _resolve_tool_account_auth(
        username, cookie_str=cookie_str, proxy_str=proxy_str, allow_tool_self_cookies=allow_tool_self_cookies
    )
    if eff_cookie:
        flagged = [r for r in rows if r['is_fyp_restricted']]
        crp_targets = [r for r in rows if int(r.get('duration_sec') or 0) >= 58]

        def _sync_fyp():
            if not flagged:
                return
            try:
                core_dedup.sync_items_penalty_data_native(flagged, eff_cookie, proxy=eff_proxy, region=region or 'US')
            except Exception:
                pass  # Missing owner detail must not turn a good read into paid fallback.

        def _sync_crp():
            if not crp_targets or not getattr(core_dedup, 'sync_items_crp_punishment_data', None):
                return
            try:
                core_dedup.sync_items_crp_punishment_data(crp_targets, eff_cookie, eff_ua, eff_proxy, region or 'US')
            except Exception:
                pass

        if flagged and crp_targets:
            with ThreadPoolExecutor(max_workers=2) as sync_pool:
                f1 = sync_pool.submit(_sync_fyp)
                f2 = sync_pool.submit(_sync_crp)
                f1.result()
                f2.result()
        else:
            _sync_fyp()
            _sync_crp()

        for r in rows:
            if r.get('is_crp_punished'):
                r['is_dup'] = True
                r['is_restored'] = False
                r['isRestored'] = False
                crp_msg = str(r.get('crp_penalty_details') or 'Bị đánh gậy Không nguyên tác · Loại khỏi Quỹ BKT (Creator Rewards)')
                if not r.get('has_penalty'):
                    r['penalty_details'] = crp_msg
                if not r.get('has_origin_link') or not r.get('dup_reason'):
                    r['dup_reason'] = crp_msg
            if getattr(core_dedup, 'resolve_item_appeal_status', None):
                app_st, app_lbl, rest_val = core_dedup.resolve_item_appeal_status(r)
                r['appeal_status'] = app_st
                r['appeal_label'] = app_lbl
                r['is_restored'] = rest_val
    bad=sum(bool(r['is_dup'] or r['is_crp_punished'] or r['shadow']) for r in rows)
    channel={'uniqueId':username,'nickname':profile.get('nickname') or author.get('nickname') or username,
        'avatar':_first_url(profile.get('avatar'),author.get('avatar_larger'),author.get('avatar_thumb')),
        'followers':int(profile.get('followers') or author.get('follower_count') or 0),
        'videoCount':int(profile.get('videoCount') or author.get('aweme_count') or 0),
        'createDate':created,'region':region,'region_display':region_display,'country_source':country_source,'location_detail':''}
    channel['followers_fmt']=core_dedup.format_count_compact(channel['followers'])
    return {'success':True,'vip_mode':True,'channel':channel,'secUid':profile['secUid'],'list':rows,
        'stats_summary':{'total_videos':len(rows),'duplicate_count':sum(bool(r['is_dup'] or r['is_crp_punished']) for r in rows),
            'penalty_count':sum(r['shadow'] for r in rows),'copyright_count':sum(r['is_copyright'] for r in rows),'clean_count':len(rows)-bad,
            'dup_percentage':round(bad/len(rows)*100,1) if rows else 0},
        'user_info':{'screen_name':username,'username':'@'+username,'create_date':created,'uid':uid,
            'mobile':'—','country':region_display,'last_nickname_change':'—','is_self':is_self_flag},
        'hasMore':bool(data.get('has_more')),'maxCursor':int(data.get('max_cursor') or 0),
        'video_notice':'' if rows else 'Chưa có video công khai trong lượt đọc này.',
        '_internal_cost':{'cost_usd':0,'api_calls':0,'cached_hits':0}}


class ReaderRouter:
    def __init__(self,settings_file=None,http=None,clock=time.time):
        self.settings_file=settings_file or ROOT/'reader_settings.json'
        self.http=http or requests;self.clock=clock;self.lock=threading.RLock()
        self.blocked_until=0;self.last_error_at=0
        self.origin_pages = {}
        self.last_source='';self.last_reason='';self.last_fallback_at=0;self.fallback_count=0;self.events=[]
        self.runtime_file=self.settings_file.with_name('reader_runtime.json')
        try:
            saved=json.loads(self.runtime_file.read_text('utf-8'))
            self.last_source=str(saved.get('last_source') or '')
            self.last_reason=str(saved.get('last_reason') or '')
            self.last_fallback_at=int(saved.get('last_fallback_at') or 0)
            self.fallback_count=int(saved.get('fallback_count') or 0)
            self.events=list(saved.get('events') or [])[-20:]
        except (OSError,ValueError,TypeError):pass

    def settings(self):
        # Fixed operating policy. Ignore legacy toggle files from the earlier UI.
        return {'enabled':True,'fallback_enabled':True}

    def save_settings(self,body):
        # Compatibility for old clients; neither preference can be turned off.
        return self.settings()

    def _bridge(self,path,body=None,*,timeout=None):
        cloud=os.getenv('IS_CLOUD','').lower() in ('1','true') or bool(os.getenv('RENDER'))
        if cloud:raise RuntimeError('Reader only runs on local PC')
        base=os.getenv('INDEPENDENT_READER_URL','http://127.0.0.1:8767').rstrip('/')
        keyfile=Path(os.getenv('INDEPENDENT_READER_KEY_FILE',str(READER_DIR/'.private/bridge-key.txt')))
        headers={'X-Reader-Key':keyfile.read_text('ascii').strip()}
        if body is None:return self.http.get(base+path,headers=headers,timeout=(2,4),allow_redirects=False)
        return self.http.post(base+path,json=body,headers=headers,timeout=timeout or ((2,85) if path.endswith(('/channel','/video','/profile')) else (2,5)),allow_redirects=False)

    def engine_status(self):
        try:
            response=self._bridge('/internal/status');response.raise_for_status()
            return response.json()
        except Exception:
            return {'state':'unavailable','message':'Không kết nối được reader trên PC. API dự phòng sẽ được dùng nếu đã bật.',
                'mumu_state':'unavailable','events':[]}

    def _origin_page(self, query, cursor):
        """Cache only historical origin metadata; never reuse scanned verdicts or counters."""
        key = (str(query).lstrip('!@').strip().lower(), int(cursor))
        with self.lock:
            cached = self.origin_pages.get(key)
            if cached and 0 <= self.clock() - cached[0] < 900:
                return copy.deepcopy(cached[1])
        response = self._bridge('/internal/channel', {'query': query.lstrip('!').strip(), 'count': 20, 'cursor': cursor})
        if response.status_code != 200:
            return {}
        payload = response.json()
        if not payload.get('success'):
            return {}
        data = payload.get('data') or {}
        _remember_origin_metadata(data.get('aweme_list') or [])
        posts = []
        for post in data.get('aweme_list') or []:
            video = post.get('video') or {}
            posts.append({'aweme_id': post.get('aweme_id'), 'group_id': post.get('group_id'), 'duration': post.get('duration'),
                'video': {'duration': video.get('duration'),
                          'play_addr': {'data_size': (video.get('play_addr') or {}).get('data_size')}}})
        metadata = {'aweme_list': posts, 'max_cursor': data.get('max_cursor'), 'has_more': data.get('has_more')}
        with self.lock:
            if len(self.origin_pages) >= 256:
                self.origin_pages.pop(next(iter(self.origin_pages)))
            self.origin_pages[key] = (self.clock(), metadata)
        return copy.deepcopy(metadata)

    def _find_older_origins(self, query, displayed_posts, combined_posts, cursor, has_more):
        _remember_origin_metadata(combined_posts)
        displayed_ids = {str(p.get('aweme_id') or '') for p in displayed_posts if isinstance(p, dict)}
        extra_by_id = {str(p['aweme_id']): p for p in combined_posts
                       if isinstance(p, dict) and p.get('aweme_id') and str(p['aweme_id']) not in displayed_ids}
        missing_gids = {str(p.get('group_id')) for p in displayed_posts if isinstance(p, dict)
                        and p.get('group_id') and str(p['group_id']) not in ('0', 'None', 'null')
                        and str(p['group_id']) != str(p.get('aweme_id') or '')
                        and str(p['group_id']) not in displayed_ids and str(p['group_id']) not in extra_by_id}
        owner_uid = next((str((post.get('author') or {}).get('uid') or '') for post in displayed_posts
                          if isinstance(post, dict) and str((post.get('author') or {}).get('uid') or '').isdigit()), '')
        references = core_dedup._load_origin_meta_cache()
        with core_dedup._ORIGIN_META_CACHE_LOCK:
            references = {gid: dict(references[gid]) for gid in missing_gids if isinstance(references.get(gid), dict)}
        for gid, meta in references.items():
            author_uid = str(meta.get('author_uid') or '')
            try:
                age = time.time() - float(meta.get('ts') or 0)
                duration = float(meta.get('dur_s') or 0)
                size = int(meta.get('data_size') or 0)
            except (TypeError, ValueError):
                continue
            if not owner_uid or not author_uid.isdigit() or meta.get('unavailable') or not 0 <= age < 604800:
                continue
            if author_uid != owner_uid:
                # Confirmed external author: searching this channel cannot add ownership evidence.
                missing_gids.discard(gid)
            elif duration > 0:
                extra_by_id[gid] = {'aweme_id': gid, 'video': {
                    'duration': round(duration * 1000),
                    'play_addr': {'data_size': size}}}
                missing_gids.discard(gid)
        min_gid = min((int(g) for g in missing_gids if g.isdigit()), default=0)
        for _ in range(3):
            if not missing_gids or not has_more or cursor <= 0:
                break
            try:
                data = self._origin_page(query, cursor)
                if not data:
                    break
                page_min = 0
                for post in data.get('aweme_list') or []:
                    if not isinstance(post, dict):
                        continue
                    aid = str(post.get('aweme_id') or '')
                    if aid:
                        extra_by_id[aid] = post
                        missing_gids.discard(aid)
                        if aid.isdigit():
                            page_min = min(page_min or int(aid), int(aid))
                next_cursor = int(data.get('max_cursor') or 0)
                has_more = bool(data.get('has_more'))
                if (min_gid and page_min and page_min < min_gid) or next_cursor <= 0 or next_cursor == cursor:
                    break
                cursor = next_cursor
            except Exception:
                break
        return extra_by_id

    def status(self):
        config=self.settings();engine=self.engine_status()
        with self.lock:
            active='independent' if config['enabled'] and engine.get('state')=='healthy' else ('api_fallback' if config['fallback_enabled'] else 'unavailable')
            return {'success':True,'settings':config,'engine':engine,'active_provider':active,
                'last_source':self.last_source,'last_reason':self.last_reason,'last_fallback_at':self.last_fallback_at,
                'fallback_count':self.fallback_count,'events':list(self.events)}

    def refresh(self,check_only=False):
        response=self._bridge('/internal/check-session' if check_only else '/internal/refresh',{})
        response.raise_for_status();return response.json()

    def _record(self,source,reason='',query='',detail='',api_ok=None):
        with self.lock:
            # Every API fallback is logged individually (it costs money); reader runs only on change.
            if source in {'api_fallback','target_unavailable'} or self.last_source!=source or self.last_reason!=reason:
                event={'at':int(self.clock()),'source':source,'reason':reason}
                if query:event['query']=str(query)[:80]
                if detail:event['detail']=str(detail)[:200]
                if api_ok is not None:event['api_ok']=bool(api_ok)
                self.events=(self.events+[event])[-30:]
            self.last_source=source;self.last_reason=reason
            if source=='api_fallback':self.last_fallback_at=int(self.clock());self.fallback_count+=1
            try:
                tmp=self.runtime_file.with_suffix('.tmp')
                saved={key:getattr(self,key) for key in ('last_source','last_reason','last_fallback_at','fallback_count','events')}
                tmp.write_text(json.dumps(saved,ensure_ascii=False),'utf-8');tmp.replace(self.runtime_file)
            except OSError:pass

    @staticmethod
    def _missing_group_ids(posts):
        return sum(
            not isinstance(post, dict)
            or not re.fullmatch(r'[1-9][0-9]*', str(post.get('group_id') or '').strip())
            for post in posts
        )

    def check(self,legacy,query,**kwargs):
        config=self.settings();reason='reader_disabled';detail=''
        shown_query=re.sub(r'\s+',' ',str(query or '').lstrip('!').strip())[:80]
        video_input=bool(re.search(r'/(?:video|photo|v)/\d+|(?:vm|vt)\.tiktok\.com/|tiktok\.com/t/',query,re.I) or re.fullmatch(r'\d{15,22}',query.lstrip('!').strip()))
        if config['enabled']:
            reason='reader_unavailable'
            skipped_for_cooldown = False
            try:
                if self.blocked_until>self.clock():
                    status=self.engine_status()
                    if status.get('state')!='healthy' or status.get('last_checked',0)<self.last_error_at:
                        remaining = max(1, int(self.blocked_until - self.clock() + 0.999))
                        detail=f'Reader vừa lỗi; còn {remaining} giây trước khi thử lại. Lượt này không gia hạn thời gian chờ.'
                        skipped_for_cooldown = True
                        raise RuntimeError('Reader circuit is open')
                try:
                    endpoint = '/internal/video' if video_input else '/internal/channel'
                    req_body = {'query': query.lstrip('!').strip()} if video_input else {
                        'query': query.lstrip('!').strip(),
                        'count': kwargs.get('max_videos', 18),
                        'cursor': kwargs.get('max_cursor', 0),
                    }
                    response=self._bridge(endpoint, req_body)
                except Exception:
                    detail='Không kết nối được reader trên PC (127.0.0.1:8767) hoặc reader phản hồi quá lâu.'
                    raise
                try:payload=response.json()
                except ValueError:
                    detail=f'Reader trả dữ liệu không đọc được (HTTP {response.status_code}).'
                    raise
                if response.status_code!=200 or not payload.get('success'):
                    reason=payload.get('code') or reason
                    detail=str(payload.get('error') or f'HTTP {response.status_code}')
                    if reason in ('profile_not_found', 'target_unavailable'):
                        self._record('target_unavailable', reason, shown_query, detail)
                        return {'success':False, 'error':detail, 'error_code':reason,
                                'target_unavailable':True,
                                'reader_provider':{'source':'independent','fallback':False,'reason':reason}}
                    raise RuntimeError('Native read failed')
                # Return exactly the page TikTok supplies; do not fetch more to fill the requested count.
                data_obj = payload.get('data') if isinstance(payload.get('data'), dict) else {}
                is_single_video = bool(payload.get('single_video') or video_input)
                combined_posts = list(data_obj.get('aweme_list') or [])
                if kwargs.get('allow_paid_groupid') and self._missing_group_ids(combined_posts):
                    reason = 'incomplete_data'
                    detail = 'Reader thiếu Group ID hợp lệ.'
                    raise ValueError(detail)
                cur_next = int(data_obj.get('max_cursor') or 0)
                has_more_flag = bool(data_obj.get('has_more'))
                payload_extra = payload.get('extra_by_id') if isinstance(payload.get('extra_by_id'), dict) else {}

                # Nếu có video báo trùng trỏ về bài cũ hơn nằm ngoài 18 bài đầu, tự tìm thêm tối đa 3 trang (0đ) để xác định bài gốc có thuộc chính kênh này không
                with ThreadPoolExecutor(max_workers=2) as enrichment_pool:
                    if is_single_video:
                        descriptions = None
                        for p_one in combined_posts:
                            if isinstance(p_one, dict) and not str(p_one.get('desc') or '').strip():
                                p_one['desc'] = _extract_post_desc_local(p_one)
                    else:
                        descriptions = enrichment_pool.submit(
                            _enrich_missing_descriptions, payload,
                            cookie_str=kwargs.get('cookie_str', ''),
                            proxy_str=kwargs.get('proxy_str', ''),
                            cursor=kwargs.get('max_cursor', 0))
                    country_cost = {}
                    country = enrichment_pool.submit(
                        _resolve_payload_country, payload,
                        country_cost if config['fallback_enabled'] and not kwargs.get('max_cursor') else None)
                    if is_single_video:
                        extra_by_id = dict(payload_extra)
                        _remember_origin_metadata(list(payload_extra.values()) + combined_posts)
                    else:
                        extra_by_id = self._find_older_origins(
                            query, data_obj.get('aweme_list') or [], combined_posts, cur_next, has_more_flag)
                    if descriptions is not None:
                        descriptions.result()
                    resolved_country = country.result()
                result=format_native(
                    payload,
                    cookie_str=kwargs.get('cookie_str', ''),
                    proxy_str=kwargs.get('proxy_str', ''),
                    allow_tool_self_cookies=bool(kwargs.get('allow_tool_self_cookies', False)),
                    extra_by_id=extra_by_id,
                    resolved_country=resolved_country,
                )
                result['_internal_cost'].update(country_cost)
                if is_single_video:
                    result['single_video_mode'] = True
                    result['target_video_id'] = str(payload.get('target_video_id') or (result['list'][0].get('aweme_id') if result.get('list') else '') or '')
                    result['hasMore'] = False
                self.blocked_until=0;self._record('independent',query=shown_query)
                result['reader_provider']={'source':'independent','fallback':False,'mode':'single_video' if is_single_video else 'channel'}
                return result
            except Exception as exc:
                if not detail:detail=f'Lỗi xử lý dữ liệu reader: {type(exc).__name__}'
                if not skipped_for_cooldown and reason not in {'target_unavailable','geo_restricted','profile_unavailable','invalid_input','incomplete_data'}:
                    self.last_error_at=self.clock();self.blocked_until=self.clock()+30
        if not config['fallback_enabled']:
            self._record('unavailable',reason,shown_query,detail)
            return {'success':False,'error':'Reader TikTok chưa dùng được và API dự phòng đang tắt.',
                'reader_provider':{'source':'unavailable','fallback':False,'reason':reason}}
        try:
            result=legacy(query,**kwargs)
        except Exception:
            self._record('api_fallback',reason,shown_query,detail,api_ok=False)
            raise
        if kwargs.get('allow_paid_groupid') and isinstance(result, dict) and result.get('success'):
            posts = result.get('list') or []
            missing = self._missing_group_ids(posts)
            if missing:
                self._record('api_fallback', reason, shown_query,
                             f'Thiếu Group ID ở {missing}/{len(posts)} video. {detail}', api_ok=False)
                return {
                    'success': False,
                    'error_code': 'dedup_incomplete',
                    'retryable': True,
                    'error': f'Lượt quét thiếu dữ liệu kiểm tra trùng cho {missing}/{len(posts)} video. Hãy bấm Quét lại.',
                    'reader_provider': {'source': 'api_fallback', 'fallback': True, 'reason': reason},
                }
        self._record('api_fallback',reason,shown_query,detail,
                     api_ok=bool(isinstance(result,dict) and result.get('success')))
        if isinstance(result,dict):result['reader_provider']={'source':'api_fallback','fallback':True,'reason':reason}
        return result


ROUTER=ReaderRouter()


def start_local_supervisor():
    if os.getenv('IS_CLOUD','').lower() in ('1','true') or os.getenv('RENDER') or not (READER_DIR/'app.py').exists():return
    if os.getenv('INDEPENDENT_READER_AUTOSTART','1')=='0':return
    def loop():
        child=None;output=None
        while True:
            try:
                response=requests.get('http://127.0.0.1:8767/health',timeout=2)
                # An HTTP listener exists; never replace/kill an unknown process.
            except requests.ConnectionError:
                if child is None or child.poll() is not None:
                    if output:output.close()
                    (READER_DIR/'output').mkdir(exist_ok=True)
                    output=(READER_DIR/'output/sidecar.log').open('a',encoding='utf-8')
                    child=subprocess.Popen([sys.executable,str(READER_DIR/'app.py')],cwd=READER_DIR,
                        stdout=output,stderr=output,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
            except Exception:pass
            time.sleep(10)
    threading.Thread(target=loop,name='Independent-reader-supervisor',daemon=True).start()
