"""Only a browser on this computer may request a visible desktop login."""
import ipaddress
import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit


def _local_host(host):
    if str(host).lower() == 'localhost':
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def allow_desktop_login(request):
    peer = request.client.host if request.client else ''
    if not _local_host(peer) or not _local_host(request.url.hostname or ''):
        return False
    if any(request.headers.get(key) for key in ('cf-connecting-ip','cf-ray','forwarded','x-forwarded-for','x-forwarded-host')):
        return False
    origin = request.headers.get('origin')
    return not origin or _local_host(urlsplit(origin).hostname or '')


def audit_desktop_login(request, allowed):
    event = {'time':datetime.now(timezone.utc).isoformat(),'allowed':bool(allowed),
             'peer':request.client.host if request.client else '',
             'host':request.url.hostname,
             'origin_host':urlsplit(request.headers.get('origin','')).hostname,
             'via_cloudflare':bool(request.headers.get('cf-ray'))}
    try:
        with Path(__file__).with_name('desktop_login_requests.log').open('a',encoding='utf-8') as stream:
            stream.write(json.dumps(event,ensure_ascii=True)+'\n')
    except OSError:
        pass
