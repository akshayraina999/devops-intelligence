import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import hmac
import os
from pathlib import Path
import secrets
import sqlite3
import threading
from urllib.parse import urlparse

import httpx

from app.core.config import settings

SupportedGitProvider = str  # "github" | "gitlab"


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def normalize_provider(provider: str) -> str:
    cleaned = (provider or "").strip().lower()
    if cleaned not in ("github", "gitlab"):
        raise ValueError(f"Unsupported Git provider '{provider}'. Expected 'github' or 'gitlab'.")
    return cleaned


def normalize_base_url(provider: str, base_url: str | None = None) -> str:
    p = normalize_provider(provider)
    raw = (base_url or "").strip().rstrip("/")
    if not raw:
        return "https://gitlab.com" if p == "gitlab" else "https://github.com"
    if not raw.startswith(("http://", "https://")):
        raw = f"https://{raw}"
    parsed = urlparse(raw)
    if not parsed.netloc:
        raise ValueError(f"Invalid provider base URL: {base_url}")
    host = parsed.netloc.lower()
    if p == "github" and host in ("api.github.com", "www.github.com"):
        return "https://github.com"
    if p == "gitlab" and host == "www.gitlab.com":
        return "https://gitlab.com"
    return f"{parsed.scheme.lower()}://{host}"


def github_api_base(base_url: str) -> str:
    normalized = normalize_base_url("github", base_url)
    if normalized == "https://github.com":
        return "https://api.github.com"
    return f"{normalized}/api/v3"


def gitlab_api_base(base_url: str) -> str:
    normalized = normalize_base_url("gitlab", base_url)
    return f"{normalized}/api/v4"


def _derive_subkeys(master_key: bytes, nonce: bytes) -> tuple[bytes, bytes]:
    enc_key = hashlib.sha256(b"devops-intel:enc:v1:" + master_key + nonce).digest()
    mac_key = hashlib.sha256(b"devops-intel:mac:v1:" + master_key + nonce).digest()
    return enc_key, mac_key


def _ctr_xor(enc_key: bytes, nonce: bytes, data: bytes) -> bytes:
    out = bytearray(len(data))
    offset = 0
    counter = 0
    while offset < len(data):
        block = hashlib.sha256(
            enc_key + nonce + counter.to_bytes(4, "big")
        ).digest()
        take = min(len(block), len(data) - offset)
        for i in range(take):
            out[offset + i] = data[offset + i] ^ block[i]
        offset += take
        counter += 1
    return bytes(out)


@dataclass
class GitIntegrationStatus:
    provider: str
    base_url: str
    configured: bool
    auth_source: str  # "stored" | "env" | "none"
    auth_type: str  # "pat" | "env" | "none"
    label: str = ""
    token_last4: str = ""
    account_login: str = ""
    scopes: str = ""
    validated_at: str = ""
    updated_at: str = ""


class GitCredentialStore:
    """Encrypted SQLite store for server-side read-only Git provider credentials."""

    def __init__(self, db_path: str | None = None, master_key: str | None = None):
        resolved = Path(db_path or settings.advanced_db_path)
        resolved.parent.mkdir(parents=True, exist_ok=True)
        self._db_path = str(resolved)
        self._key_path = resolved.parent / ".credentials.key"
        self._lock = threading.RLock()
        self._master_key = self._resolve_master_key(master_key)
        self._conn = sqlite3.connect(self._db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _resolve_master_key(self, override: str | None) -> bytes:
        raw = (override if override is not None else settings.credentials_master_key).strip()
        if raw:
            return hashlib.sha256(raw.encode("utf-8")).digest()

        if self._key_path.exists():
            stored = self._key_path.read_bytes().strip()
            if len(stored) >= 32:
                return hashlib.sha256(stored).digest()

        generated = base64.urlsafe_b64encode(secrets.token_bytes(32))
        self._key_path.write_bytes(generated)
        try:
            os.chmod(self._key_path, 0o600)
        except OSError:
            pass
        return hashlib.sha256(generated).digest()

    def _init_schema(self) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS git_provider_credentials (
                    provider TEXT NOT NULL,
                    base_url TEXT NOT NULL,
                    label TEXT NOT NULL DEFAULT '',
                    auth_type TEXT NOT NULL DEFAULT 'pat',
                    token_ciphertext TEXT NOT NULL,
                    token_last4 TEXT NOT NULL DEFAULT '',
                    account_login TEXT NOT NULL DEFAULT '',
                    scopes TEXT NOT NULL DEFAULT '',
                    validated_at TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (provider, base_url)
                );
                """
            )

    def _encrypt(self, plaintext: str) -> str:
        nonce = secrets.token_bytes(16)
        enc_key, mac_key = _derive_subkeys(self._master_key, nonce)
        ciphertext = _ctr_xor(enc_key, nonce, plaintext.encode("utf-8"))
        mac = hmac.new(mac_key, b"v1:" + nonce + ciphertext, hashlib.sha256).digest()
        blob = base64.urlsafe_b64encode(nonce + ciphertext + mac).decode("ascii")
        return f"v1:{blob}"

    def _decrypt(self, encoded: str) -> str:
        if not encoded.startswith("v1:"):
            raise ValueError("Unsupported encrypted credential format.")
        raw = base64.urlsafe_b64decode(encoded[3:].encode("ascii"))
        if len(raw) < 48:
            raise ValueError("Corrupted encrypted credential payload.")
        nonce = raw[:16]
        ciphertext = raw[16:-32]
        tag = raw[-32:]
        enc_key, mac_key = _derive_subkeys(self._master_key, nonce)
        expected = hmac.new(mac_key, b"v1:" + nonce + ciphertext, hashlib.sha256).digest()
        if not hmac.compare_digest(tag, expected):
            raise ValueError("Credential integrity verification failed.")
        return _ctr_xor(enc_key, nonce, ciphertext).decode("utf-8")

    def save_credential(
        self,
        *,
        provider: str,
        token: str,
        base_url: str | None = None,
        label: str = "",
        account_login: str = "",
        scopes: str = "",
        validated_at: str = "",
    ) -> GitIntegrationStatus:
        p = normalize_provider(provider)
        norm_url = normalize_base_url(p, base_url)
        cleaned_token = token.strip()
        if not cleaned_token:
            raise ValueError("Personal access token is required.")

        ciphertext = self._encrypt(cleaned_token)
        last4 = cleaned_token[-4:] if len(cleaned_token) >= 4 else cleaned_token
        now = _utc_now()
        clean_label = label.strip() or ("GitHub" if p == "github" else "GitLab")

        with self._lock, self._conn:
            existing = self._conn.execute(
                "SELECT created_at FROM git_provider_credentials WHERE provider = ? AND base_url = ?",
                (p, norm_url),
            ).fetchone()
            created_at = existing["created_at"] if existing else now
            self._conn.execute(
                """
                INSERT INTO git_provider_credentials (
                    provider, base_url, label, auth_type, token_ciphertext,
                    token_last4, account_login, scopes, validated_at, created_at, updated_at
                )
                VALUES (?, ?, ?, 'pat', ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(provider, base_url) DO UPDATE SET
                    label = excluded.label,
                    auth_type = excluded.auth_type,
                    token_ciphertext = excluded.token_ciphertext,
                    token_last4 = excluded.token_last4,
                    account_login = excluded.account_login,
                    scopes = excluded.scopes,
                    validated_at = excluded.validated_at,
                    updated_at = excluded.updated_at
                """,
                (
                    p,
                    norm_url,
                    clean_label,
                    ciphertext,
                    last4,
                    account_login.strip(),
                    scopes.strip(),
                    validated_at or now,
                    created_at,
                    now,
                ),
            )

        return GitIntegrationStatus(
            provider=p,
            base_url=norm_url,
            configured=True,
            auth_source="stored",
            auth_type="pat",
            label=clean_label,
            token_last4=last4,
            account_login=account_login.strip(),
            scopes=scopes.strip(),
            validated_at=validated_at or now,
            updated_at=now,
        )

    def delete_credential(self, provider: str, base_url: str | None = None) -> bool:
        p = normalize_provider(provider)
        with self._lock, self._conn:
            if base_url:
                norm_url = normalize_base_url(p, base_url)
                cur = self._conn.execute(
                    "DELETE FROM git_provider_credentials WHERE provider = ? AND base_url = ?",
                    (p, norm_url),
                )
            else:
                cur = self._conn.execute(
                    "DELETE FROM git_provider_credentials WHERE provider = ?",
                    (p,),
                )
            return cur.rowcount > 0

    def resolve_token(
        self, provider: str, base_url: str | None = None
    ) -> tuple[str | None, str]:
        """Return (token, resolved_base_url) strictly for server-side callers."""
        p = normalize_provider(provider)
        norm_url = normalize_base_url(p, base_url)
        with self._lock:
            row = self._conn.execute(
                "SELECT token_ciphertext, base_url FROM git_provider_credentials WHERE provider = ? AND base_url = ?",
                (p, norm_url),
            ).fetchone()
            if not row and not base_url:
                row = self._conn.execute(
                    "SELECT token_ciphertext, base_url FROM git_provider_credentials WHERE provider = ? ORDER BY updated_at DESC LIMIT 1",
                    (p,),
                ).fetchone()

        if row:
            try:
                return self._decrypt(row["token_ciphertext"]), row["base_url"]
            except ValueError:
                pass

        if p == "github":
            env_url = normalize_base_url("github", settings.github_base_url)
            if settings.github_token.strip() and (not base_url or norm_url == env_url):
                return settings.github_token.strip(), env_url
        if p == "gitlab":
            env_url = normalize_base_url("gitlab", settings.gitlab_base_url)
            if settings.gitlab_token.strip() and (not base_url or norm_url == env_url):
                return settings.gitlab_token.strip(), env_url
        return None, norm_url

    def list_statuses(self) -> list[GitIntegrationStatus]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT provider, base_url, label, auth_type, token_last4,
                       account_login, scopes, validated_at, updated_at
                FROM git_provider_credentials
                ORDER BY provider ASC, updated_at DESC
                """
            ).fetchall()

        stored_by_provider: dict[str, list[GitIntegrationStatus]] = {
            "github": [],
            "gitlab": [],
        }
        for row in rows:
            p = row["provider"]
            stored_by_provider.setdefault(p, []).append(
                GitIntegrationStatus(
                    provider=p,
                    base_url=row["base_url"],
                    configured=True,
                    auth_source="stored",
                    auth_type=row["auth_type"],
                    label=row["label"],
                    token_last4=row["token_last4"],
                    account_login=row["account_login"],
                    scopes=row["scopes"],
                    validated_at=row["validated_at"],
                    updated_at=row["updated_at"],
                )
            )

        out: list[GitIntegrationStatus] = []
        for p in ("github", "gitlab"):
            items = stored_by_provider.get(p, [])
            if items:
                out.extend(items)
                continue
            if p == "github":
                env_token = settings.github_token.strip()
                env_url = normalize_base_url("github", settings.github_base_url)
            else:
                env_token = settings.gitlab_token.strip()
                env_url = normalize_base_url("gitlab", settings.gitlab_base_url)

            if env_token:
                last4 = env_token[-4:] if len(env_token) >= 4 else env_token
                out.append(
                    GitIntegrationStatus(
                        provider=p,
                        base_url=env_url,
                        configured=True,
                        auth_source="env",
                        auth_type="env",
                        label="GitHub" if p == "github" else "GitLab",
                        token_last4=last4,
                    )
                )
            else:
                out.append(
                    GitIntegrationStatus(
                        provider=p,
                        base_url=env_url,
                        configured=False,
                        auth_source="none",
                        auth_type="none",
                        label="GitHub" if p == "github" else "GitLab",
                    )
                )
        return out


async def validate_provider_token(
    provider: str, base_url: str | None, token: str
) -> tuple[str, str]:
    """Validate a GitHub or GitLab token via a read-only user lookup. Returns (login, scopes)."""
    p = normalize_provider(provider)
    norm_url = normalize_base_url(p, base_url)
    cleaned = token.strip()
    if not cleaned:
        raise ValueError("Token cannot be empty.")

    if p == "github":
        endpoint = f"{github_api_base(norm_url)}/user"
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {cleaned}",
            "User-Agent": "devops-intelligence/1.0",
        }
    else:
        endpoint = f"{gitlab_api_base(norm_url)}/user"
        headers = {
            "Accept": "application/json",
            "PRIVATE-TOKEN": cleaned,
        }

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(endpoint, headers=headers)
    except httpx.TimeoutException as exc:
        raise ValueError(f"Timed out verifying token with {norm_url}.") from exc
    except httpx.RequestError as exc:
        raise ValueError(f"Unable to reach {norm_url} to verify token: {exc}") from exc

    if resp.status_code == 401:
        raise ValueError("Token rejected (HTTP 401): invalid or expired personal access token.")
    if resp.status_code == 403:
        raise ValueError(
            "Token rejected (HTTP 403): insufficient permissions, SSO restriction, or rate limit."
        )
    if resp.status_code >= 500:
        raise ValueError(f"{norm_url} returned temporary HTTP {resp.status_code} during validation.")
    if resp.status_code != 200:
        raise ValueError(f"{norm_url} rejected token validation with HTTP {resp.status_code}.")

    data = resp.json() if resp.content else {}
    login = str(data.get("login") or data.get("username") or "").strip()
    scopes = str(resp.headers.get("X-OAuth-Scopes") or "").strip()
    return login, scopes


def _devops_engine_headers() -> dict[str, str]:
    headers: dict[str, str] = {"Content-Type": "application/json"}
    token = settings.devops_engine_api_token.strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


async def sync_credential_to_devops_engine(
    provider: str, base_url: str, token: str
) -> bool:
    """Push an active credential into the Go devops-engine runtime memory."""
    url = f"{settings.devops_engine_url.rstrip('/')}/api/v1/cicd/credentials"
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.post(
                url,
                headers=_devops_engine_headers(),
                json={"provider": provider, "base_url": base_url, "token": token},
            )
        return resp.status_code < 400
    except httpx.RequestError:
        return False


async def clear_credential_in_devops_engine(
    provider: str, base_url: str | None = None
) -> bool:
    url = f"{settings.devops_engine_url.rstrip('/')}/api/v1/cicd/credentials"
    params = {"provider": provider}
    if base_url:
        params["base_url"] = base_url
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.delete(
                url,
                headers=_devops_engine_headers(),
                params=params,
            )
        return resp.status_code < 400
    except httpx.RequestError:
        return False


async def sync_all_stored_credentials(
    store: "GitCredentialStore | None" = None,
) -> None:
    target_store = store or git_credential_store
    for p in ("github", "gitlab"):
        token, resolved_url = target_store.resolve_token(p)
        if token:
            await sync_credential_to_devops_engine(p, resolved_url, token)


git_credential_store = GitCredentialStore()
