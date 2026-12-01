"""Bounded Euler country lookups. Credentials stay on the server."""
import os
import re
import threading
import time
from collections import deque
from pathlib import Path

import requests
from dotenv import dotenv_values
from account_country_evidence import valid_country


class EulerCountryClient:
    def __init__(self, http=requests, clock=time.time):
        self.http, self.clock = http, clock
        self.lock = threading.Lock()
        self.calls = deque()
        self.retry_at = 0
        self.misses = {}
        self.last_status = ''

    def lookup(self, username, key=None):
        username = str(username or '').lstrip('@').lower()
        if not re.fullmatch(r'[a-z0-9._-]{2,36}', username):
            return ''
        if key is None:
            key = os.getenv('EULER_API_KEY') or dotenv_values(Path(__file__).with_name('.env')).get('EULER_API_KEY')
        if not key:
            return ''  # Never silently fall back to anonymous 5/minute calls.
        with self.lock:
            now = self.clock()
            while self.calls and self.calls[0] <= now - 86400:
                self.calls.popleft()
            if now < self.retry_at or now < self.misses.get(username, 0):
                return ''
            # Reserve headroom for other traffic using the same Community key.
            if (len(self.calls) >= 1400 or sum(t > now-3600 for t in self.calls) >= 480
                    or sum(t > now-60 for t in self.calls) >= 50):
                self.last_status = 'local_limit'
                return ''
            self.calls.append(now)
            try:
                response = self.http.get(
                    'https://api.eulerstream.com/tiktok/users/' + username + '/profile/basic',
                    headers={'x-api-key': key, 'Accept': 'application/json'},
                    timeout=(3, 6), allow_redirects=False)
                self.last_status = str(response.status_code)
                if response.status_code == 429:
                    try:
                        delay = max(1, float(response.headers.get('Retry-After') or response.headers.get('ratelimit-reset') or 60))
                    except (TypeError, ValueError):
                        delay = 60
                    self.retry_at = now + min(delay, 86400)
                    return ''
                if response.status_code in (401, 403):
                    self.retry_at = now + 300
                    return ''
                if response.status_code == 200:
                    body = response.json()
                    user = body.get('user') or {}
                    if body.get('code') == 200 and str(user.get('unique_id') or '').lower() == username:
                        country = valid_country(user.get('region'))
                        if country:
                            return country
                # Unknown is retried later; it is never a permanent country cache.
                self.misses = {k: v for k, v in self.misses.items() if v > now}
                self.misses[username] = now + 60
            except (requests.RequestException, ValueError, TypeError, AttributeError):
                self.last_status = 'unavailable'
                self.retry_at = now + 15
            return ''


client = EulerCountryClient()
