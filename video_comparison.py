import re
import time
from functools import lru_cache
from urllib.parse import urlsplit

import requests

import core_dedup


VIDEO_ID = re.compile(r"[0-9]{18,20}")
HANDLE = re.compile(r"[A-Za-z0-9._]{1,32}")


@lru_cache(maxsize=256)
def _public_metadata(video_id: str, handle: str, cache_period: int) -> dict:
    url = f"https://www.tiktok.com/@{handle}/video/{video_id}"
    try:
        response = requests.get("https://www.tiktok.com/oembed", params={"url": url},
                                timeout=(2, 4), allow_redirects=False)
        response.raise_for_status()
        data = response.json()
        author_url = urlsplit(str(data.get("author_url") or ""))
        username = author_url.path.strip("/").removeprefix("@")
        if author_url.netloc not in ("www.tiktok.com", "tiktok.com") or not HANDLE.fullmatch(username):
            return {}
        return {"username": username, "desc": str(data.get("title") or "")[:600],
                "cover_url": str(data.get("thumbnail_url") or "")}
    except (requests.RequestException, ValueError, AttributeError):
        return {}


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
    if not result["username"] or not result["cover_url"]:
        public = _public_metadata(video_id, result["username"] or handle, int(time.time() // 300))
        for key, value in public.items():
            if not result.get(key):
                result[key] = value
    return result
