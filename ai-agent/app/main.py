from contextlib import asynccontextmanager
import inspect

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes.advanced import router as advanced_router
from app.api.routes.ai import router as ai_router
from app.api.routes.incidents import router as incidents_router
from app.api.routes.integrations import router as integrations_router
from app.api.routes.repos import router as repos_router
from app.core.config import settings
from app.core.credentials import sync_all_stored_credentials
from app.core.security import SecurityAndRateLimitMiddleware


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    await sync_all_stored_credentials()
    yield


_fastapi_kwargs: dict[str, object] = {
    "title": settings.app_name,
    "version": settings.app_version,
    "description": "Local-first AI-powered DevOps Intelligence Platform",
    "lifespan": _lifespan,
}
if "telemetry" in inspect.signature(FastAPI.__init__).parameters:
    # ChromaDB registers an OpenTelemetry provider on import, triggering FastAPI's
    # native telemetry ASGI bridge against whichever opentelemetry-api version pip resolves.
    _fastapi_kwargs["telemetry"] = {
        "tracing": False,
        "metrics": False,
        "logs": False,
        "operation_spans": False,
        "auto_configure": False,
    }

app = FastAPI(**_fastapi_kwargs)


app.add_middleware(SecurityAndRateLimitMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.get("/health", tags=["Health"])
async def health_check():
    return {
        "status": "healthy",
        "application": settings.app_name,
        "version": settings.app_version,
    }


@app.get("/readyz", tags=["Health"])
async def readiness_check():
    return {
        "status": "ready",
        "application": settings.app_name,
        "auth_enabled": settings.auth_enabled,
    }


app.include_router(
    ai_router,
    prefix="/api/v1",
)

app.include_router(
    repos_router,
    prefix="/api/v1",
)

app.include_router(
    incidents_router,
    prefix="/api/v1",
)

app.include_router(
    advanced_router,
    prefix="/api/v1",
)

app.include_router(
    integrations_router,
    prefix="/api/v1",
)