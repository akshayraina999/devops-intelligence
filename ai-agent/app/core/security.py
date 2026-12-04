from collections import defaultdict, deque
from dataclasses import dataclass
import hmac
import threading
import time
from typing import Literal

from fastapi import Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.core.config import settings

Role = Literal["viewer", "operator", "admin"]

_ROLE_RANK: dict[Role, int] = {
    "viewer": 0,
    "operator": 1,
    "admin": 2,
}


@dataclass(frozen=True)
class Principal:
    actor: str
    role: Role


def parse_auth_tokens(raw_tokens: str) -> list[tuple[str, Role]]:
    """Parse configured 'token:role,token2:role2' entries safely."""
    entries: list[tuple[str, Role]] = []
    for item in (raw_tokens or "").split(","):
        cleaned = item.strip()
        if not cleaned:
            continue
        if ":" in cleaned:
            token, raw_role = cleaned.rsplit(":", 1)
            role_lower = raw_role.strip().lower()
            role: Role = (
                role_lower  # type: ignore[assignment]
                if role_lower in _ROLE_RANK
                else "viewer"
            )
        else:
            token = cleaned
            role = "operator"
        if token.strip():
            entries.append((token.strip(), role))
    return entries


def get_current_principal(request: Request) -> Principal:
    if not settings.auth_enabled:
        return Principal(actor="local-operator", role="admin")

    auth_header = (request.headers.get("Authorization") or "").strip()
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Bearer token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    provided = auth_header[7:].strip()
    for configured_token, role in parse_auth_tokens(settings.auth_tokens):
        if hmac.compare_digest(provided, configured_token):
            return Principal(actor=f"token:{role}", role=role)

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid Bearer token.",
        headers={"WWW-Authenticate": "Bearer"},
    )


def require_role(min_role: Role):
    def _dependency(principal: Principal = Depends(get_current_principal)) -> Principal:
        if _ROLE_RANK[principal.role] < _ROLE_RANK[min_role]:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{principal.role}' lacks required '{min_role}' permission.",
            )
        return principal

    return _dependency


class SlidingWindowRateLimiter:
    def __init__(self):
        self._lock = threading.Lock()
        self._clients: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, client_key: str, limit_rpm: int) -> bool:
        if limit_rpm <= 0:
            return True
        now = time.monotonic()
        cutoff = now - 60.0
        with self._lock:
            q = self._clients[client_key]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= limit_rpm:
                return False
            q.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._clients.clear()


rate_limiter = SlidingWindowRateLimiter()


class SecurityAndRateLimitMiddleware(BaseHTTPMiddleware):
    """Enforce payload limits, per-IP rate limiting, and defensive HTTP headers."""

    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        is_probe = path in ("/health", "/readyz")

        if not is_probe:
            content_length = request.headers.get("content-length")
            if content_length:
                try:
                    if int(content_length) > settings.max_request_bytes:
                        return JSONResponse(
                            status_code=413,
                            content={
                                "detail": f"Request payload exceeds limit of {settings.max_request_bytes} bytes."
                            },
                        )
                except ValueError:
                    pass

            client_ip = request.client.host if request.client else "unknown"
            if not rate_limiter.allow(client_ip, settings.rate_limit_rpm):
                return JSONResponse(
                    status_code=429,
                    headers={"Retry-After": "60"},
                    content={"detail": "Rate limit exceeded; retry shortly."},
                )

        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("Cache-Control", "no-store")
        return response
