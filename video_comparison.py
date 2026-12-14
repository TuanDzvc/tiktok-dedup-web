import json
import re
import time
from functools import lru_cache
from urllib.parse import urljoin, urlsplit

import requests

import core_dedup
from dedup_provider import ROUTER, _first_url


VIDEO_ID = re.compile(r"[0-9]{18,20}")
HANDLE = re.compile(r"[A-Za-z0-9._]{1,32}")
TIKTOK_HOSTS = ("www.tiktok.com", "tiktok.com", "m.tiktok.com")


def _video_fields(post: dict, video_id: str) -> dict:
    if str(post.get("aweme_id") or post.get("id") or "") != video_id:
        return {}
    author = post.get("author") or {}
    video = post.get("video") or {}
    return {
        "username": str(author.get("unique_id") or author.get("uniqueId") or "").lstrip("@"),
        "create_time": post.get("create_time") or post.get("createTime") or 0,
        "desc": str(post.get("desc") or core_dedup._extract_aweme_desc(post) or "")[:600],
        "cover_url": _first_url(video.get("cover"), video.get("origin_cover"),
                                video.get("dynamic_cover"), video.get("originCover")),
    }


def _for_video(url: str, video_id: str) -> bool:
    parsed = urlsplit(url)
    return (parsed.netloc in TIKTOK_HOSTS and parsed.scheme == "https"
            and re.fullmatch(rf"/@[A-Za-z0-9._]+/video/{video_id}/?", parsed.path) is not None)


def _visit_video(url: str, video_id: str) -> dict:
    for _ in range(3):
        if not _for_video(url, video_id):
            return {}
        response = requests.get(url, headers={"User-Agent": core_dedup.DEFAULT_UA},
                                timeout=(2, 3), allow_redirects=False)
        if response.is_redirect:
            url = urljoin(url, response.headers["Location"])
            continue
        response.raise_for_status()
        match = re.search(r'<script\b[^>]*\bid=["\']__UNIVERSAL_DATA_FOR_REHYDRATION__["\'][^>]*>(.*?)</script>',
                          response.text, re.S)
        if match:
            detail = json.loads(match[1]).get("__DEFAULT_SCOPE__", {}).get("webapp.video-detail", {})
            fields = _video_fields(detail.get("itemInfo", {}).get("itemStruct") or {}, video_id)
            if fields:
                return fields
        return {}
    return {}


@lru_cache(maxsize=256)
def _public_metadata(video_id: str, handle: str, cache_period: int) -> dict:
    url = f"https://www.tiktok.com/@{handle}/video/{video_id}"
    try:
        fields = _visit_video(url, video_id)
        if fields.get("username") and fields.get("cover_url") and fields.get("desc"):
            return fields
    except (requests.RequestException, ValueError, AttributeError, TypeError):
        fields = {}
    try:
        response = ROUTER._bridge('/internal/video', {'query': video_id}, timeout=(2, 8))
        response.raise_for_status()
        payload = response.json()
        if payload.get("success"):
            for post in payload.get("data", {}).get("aweme_list") or []:
                for key, value in _video_fields(post, video_id).items():
                    if value:
                        fields[key] = value
        if fields.get("username") and fields.get("cover_url") and fields.get("desc"):
            return fields
    except (requests.RequestException, RuntimeError, OSError, ValueError, AttributeError, TypeError):
        pass
    author = str(fields.get("username") or "")
    if HANDLE.fullmatch(author):
        url = f"https://www.tiktok.com/@{author}/video/{video_id}"
    try:
        response = requests.get("https://www.tiktok.com/oembed", params={"url": url},
                                timeout=(2, 4), allow_redirects=False)
        response.raise_for_status()
        data = response.json()
        author_url = urlsplit(str(data.get("author_url") or ""))
        username = author_url.path.strip("/").removeprefix("@")
        if author_url.netloc not in ("www.tiktok.com", "tiktok.com") or not HANDLE.fullmatch(username):
            return fields
        fields.setdefault("username", username)
        fields["desc"] = fields.get("desc") or str(data.get("title") or "")[:600]
        fields["cover_url"] = fields.get("cover_url") or str(data.get("thumbnail_url") or "")
        return fields
    except (requests.RequestException, ValueError, AttributeError):
        return fields


def origin_metadata(video_id: str, handle: str = "") -> dict:
    if not VIDEO_ID.fullmatch(video_id):
        raise ValueError("ID video không hợp lệ.")
    if not HANDLE.fullmatch(handle):
        handle = "tiktok"

    cached = core_dedup._load_origin_meta_cache().get(video_id) or {}
    username = str(cached.get("author_unique_id") or "").lstrip("@")
    result = {
        "username": username if HANDLE.fullmatch(username) else "",
        "create_time": cached.get("create_time") or 0,
        "desc": str(cached.get("desc") or "")[:600],
        "cover_url": str(cached.get("cover_url") or ""),
    }
    if not all(result.values()):
        public = _public_metadata(video_id, result["username"] or handle, int(time.time() // 300))
        for key, value in public.items():
            if not result.get(key) and (key != "username" or HANDLE.fullmatch(value)):
                result[key] = value
    return result
