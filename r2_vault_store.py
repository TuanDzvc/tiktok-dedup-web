"""Encrypted Cloudflare R2 object store (AWS SigV4 + AES-256-GCM + gzip).

Zero extra dependencies beyond requests and pycryptodome (already in requirements.txt).
Provides free, durable, zero-egress cloud persistence for sync snapshots and mail vaults
so data survives Render Free sleep/redeploy and stays accessible when the PC is offline.
"""
from __future__ import annotations

import datetime as _dt
import gzip
import hashlib
import hmac
import json
import os
import secrets
from typing import Any, Dict, Optional, Tuple
from urllib.parse import quote, urlparse

import requests
from Crypto.Cipher import AES

_MAGIC = b"TFR2V1"
_NONCE_LEN = 12
_TAG_LEN = 16


class R2VaultError(RuntimeError):
    pass


def _derive_key(secret: str) -> bytes:
    return hmac.new(secret.encode("utf-8"), b"tikflow-r2-vault-aes256-v1", hashlib.sha256).digest()


def _derive_prefix(secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), b"tikflow-r2-vault-prefix-v1", hashlib.sha256).hexdigest()[:24]


def encrypt_vault_json(payload: Any, secret: str) -> bytes:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    compressed = gzip.compress(raw, compresslevel=6)
    nonce = secrets.token_bytes(_NONCE_LEN)
    cipher = AES.new(_derive_key(secret), AES.MODE_GCM, nonce=nonce)
    ciphertext, tag = cipher.encrypt_and_digest(compressed)
    return _MAGIC + nonce + tag + ciphertext


def decrypt_vault_json(blob: bytes, secret: str) -> Any:
    if not isinstance(blob, (bytes, bytearray)) or len(blob) < len(_MAGIC) + _NONCE_LEN + _TAG_LEN + 1:
        raise R2VaultError("R2 vault payload too short or corrupt")
    if bytes(blob[: len(_MAGIC)]) != _MAGIC:
        raise R2VaultError("R2 vault payload header mismatch")
    off = len(_MAGIC)
    nonce = bytes(blob[off : off + _NONCE_LEN])
    off += _NONCE_LEN
    tag = bytes(blob[off : off + _TAG_LEN])
    off += _TAG_LEN
    ciphertext = bytes(blob[off:])
    try:
        cipher = AES.new(_derive_key(secret), AES.MODE_GCM, nonce=nonce)
        compressed = cipher.decrypt_and_verify(ciphertext, tag)
        raw = gzip.decompress(compressed)
        return json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise R2VaultError(f"R2 vault decrypt failed: {type(exc).__name__}") from exc


def resolve_r2_vault_config(env_map: Optional[Dict[str, str]] = None, fallback_secret: str = "") -> Dict[str, Any]:
    em = env_map or {}

    def _pick(*names: str) -> str:
        for name in names:
            v = str(os.environ.get(name) or em.get(name) or "").strip()
            if v:
                return v
        return ""

    disabled = _pick("R2_VAULT_DISABLED").lower()
    if disabled in ("1", "true", "yes", "on"):
        return {"configured": False}

    endpoint = _pick("R2_VAULT_ENDPOINT", "R2_ENDPOINT").rstrip("/")
    access_key = _pick("R2_VAULT_ACCESS_KEY_ID", "R2_ACCESS_KEY_ID")
    secret_key = _pick("R2_VAULT_SECRET_ACCESS_KEY", "R2_SECRET_ACCESS_KEY")
    bucket = _pick("R2_VAULT_BUCKET", "R2_BUCKET")
    vault_secret = _pick("R2_VAULT_SECRET", "SYNC_TOKEN") or str(fallback_secret or "").strip()

    configured = bool(
        endpoint.startswith("https://")
        and len(access_key) >= 16
        and len(secret_key) >= 32
        and bucket
        and len(vault_secret) >= 8
    )
    return {
        "configured": configured,
        "endpoint": endpoint,
        "access_key": access_key,
        "secret_key": secret_key,
        "bucket": bucket,
        "vault_secret": vault_secret,
    }


def _sign_s3_headers(
    method: str,
    host: str,
    canonical_uri: str,
    payload: bytes,
    access_key: str,
    secret_key: str,
    content_type: str = "",
) -> Dict[str, str]:
    amz_date = _dt.datetime.now(_dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    date_stamp = amz_date[:8]
    payload_hash = hashlib.sha256(payload).hexdigest()
    hdrs: Dict[str, str] = {
        "host": host,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if content_type:
        hdrs["content-type"] = content_type

    sorted_items = sorted((k.lower().strip(), " ".join(v.strip().split())) for k, v in hdrs.items())
    canonical_headers = "".join(f"{k}:{v}\n" for k, v in sorted_items)
    signed_headers = ";".join(k for k, _ in sorted_items)
    canonical_request = "\n".join([method, canonical_uri, "", canonical_headers, signed_headers, payload_hash])
    credential_scope = f"{date_stamp}/auto/s3/aws4_request"
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )

    def _s(key: bytes, msg: str) -> bytes:
        return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()

    signing_key = _s(_s(_s(_s(("AWS4" + secret_key).encode("utf-8"), date_stamp), "auto"), "s3"), "aws4_request")
    signature = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    hdrs["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return hdrs


class R2VaultClient:
    """Thread-safe encrypted JSON client over Cloudflare R2 S3 API."""

    def __init__(self, cfg: Dict[str, Any], session: Optional[requests.Session] = None, timeout: int = 20):
        self.cfg = dict(cfg or {})
        self.configured = bool(self.cfg.get("configured"))
        self.endpoint = str(self.cfg.get("endpoint") or "").rstrip("/")
        self.bucket = str(self.cfg.get("bucket") or "")
        self.access_key = str(self.cfg.get("access_key") or "")
        self.secret_key = str(self.cfg.get("secret_key") or "")
        self.vault_secret = str(self.cfg.get("vault_secret") or "")
        self.host = urlparse(self.endpoint).netloc if self.endpoint else ""
        self.prefix = f"_vault/{_derive_prefix(self.vault_secret)}" if self.configured else ""
        self.http = session or requests
        self.timeout = int(timeout)

    def _object_uri(self, object_name: str) -> Tuple[str, str]:
        clean_name = str(object_name or "").strip().lstrip("/")
        key = f"{self.prefix}/{clean_name}"
        encoded_key = quote(key, safe="/-_.~")
        uri = f"/{self.bucket}/{encoded_key}"
        return uri, f"{self.endpoint}{uri}"

    def get_json(self, object_name: str) -> Optional[Any]:
        if not self.configured:
            return None
        uri, url = self._object_uri(object_name)
        hdrs = _sign_s3_headers("GET", self.host, uri, b"", self.access_key, self.secret_key)
        try:
            resp = self.http.get(url, headers=hdrs, timeout=self.timeout)
        except requests.RequestException as exc:
            raise R2VaultError(f"R2 GET network error: {type(exc).__name__}") from exc
        if resp.status_code == 404:
            return None
        if resp.status_code != 200:
            raise R2VaultError(f"R2 GET HTTP {resp.status_code}")
        return decrypt_vault_json(resp.content, self.vault_secret)

    def put_json(self, object_name: str, payload: Any) -> int:
        if not self.configured:
            return 0
        blob = encrypt_vault_json(payload, self.vault_secret)
        uri, url = self._object_uri(object_name)
        hdrs = _sign_s3_headers(
            "PUT",
            self.host,
            uri,
            blob,
            self.access_key,
            self.secret_key,
            content_type="application/octet-stream",
        )
        try:
            resp = self.http.put(url, headers=hdrs, data=blob, timeout=self.timeout)
        except requests.RequestException as exc:
            raise R2VaultError(f"R2 PUT network error: {type(exc).__name__}") from exc
        if resp.status_code not in (200, 201, 204):
            raise R2VaultError(f"R2 PUT HTTP {resp.status_code}")
        return len(blob)
