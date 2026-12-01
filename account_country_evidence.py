"""Only explicit account fields are country evidence, never video/CDN regions."""
import json
import re


def valid_country(value):
    value = str(value or '').strip().upper()
    return value if len(value) == 2 and value.isascii() and value.isalpha() and value not in {'UN', 'XX', 'ZZ', 'EU', 'XO'} else ''


def public_profile_country(html, username, uid=''):
    """Only the requested user's own fields are evidence, never viewer/CDN routing."""
    match = re.search(r'<script\b(?=[^>]*\bid=["\x27]__UNIVERSAL_DATA_FOR_REHYDRATION__["\x27])[^>]*>([\s\S]*?)</script>', str(html))
    if not match:
        return ''
    try:
        scope = json.loads(match.group(1)).get('__DEFAULT_SCOPE__') or {}
        detail = scope.get('webapp.user-detail') or {}
        user = (detail.get('userInfo') or {}).get('user') or {}
        if detail.get('statusCode', 0) != 0 or str(user.get('uniqueId', '')).lower() != str(username).lstrip('@').lower():
            return ''
        if uid and str(user.get('id') or user.get('uid') or '') != str(uid):
            return ''
        return next((valid_country(user.get(key)) for key in ('region', 'country', 'account_region') if valid_country(user.get(key))), '')
    except (ValueError, TypeError, AttributeError):
        return ''


def borrowed_profile_country(username, uid, pool, *, http, default_ua):
    if not re.fullmatch(r'[A-Za-z0-9._]{1,64}', str(username or '')):
        return ''
    for cookie, ua, _ in (pool or [])[:2]:
        try:
            response = http.get('https://www.tiktok.com/@' + username,
                headers={'User-Agent': ua or default_ua, 'Cookie': cookie, 'Accept-Language': 'en-US,en;q=0.9'},
                timeout=6, allow_redirects=False)
            if response.status_code == 200:
                country = public_profile_country(response.text, username, uid)
                if country:
                    return country
        except Exception:
            continue
    return ''


def honest_history_country(item, cached_country=''):
    """Refresh country only; preserve videos, verdicts and original check date."""
    channel = item.get('channel') if isinstance(item.get('channel'), dict) else {}
    country = valid_country(cached_country)
    source = 'verified_cache' if country else ''
    if not country:
        country, source = country_evidence(item.get('videos') or [])
    display = country or 'Không rõ'
    result = dict(item, region=country, region_display=display, country_source=source)
    if channel:
        result['channel'] = dict(channel, region=country, region_display=display, country_source=source)
    if isinstance(item.get('user_info'), dict):
        result['user_info'] = dict(item['user_info'], country=display)
    return result


def country_evidence(posts, profile_country=''):
    for post in posts or []:
        if not isinstance(post, dict):
            continue
        author = post.get('author') if isinstance(post.get('author'), dict) else {}
        cached_author = post.get('author_region') if post.get('author_country_source') == 'author_profile' else ''
        for raw in (author.get('region'), author.get('account_region'), cached_author):
            code = valid_country(raw)
            if code:
                return code, 'author_profile'
    if valid_country(profile_country):
        return valid_country(profile_country), 'profile'
    return '', ''
