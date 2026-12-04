from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes.advanced import router as advanced_router
from app.api.routes.ai import router as ai_router
from app.api.routes.incidents import router as incidents_router
from app.api.routes.repos import router as repos_router
from app.core.config import settings
from app.core.security import SecurityAndRateLimitMiddleware


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Local-first AI-powered DevOps Intelligence Platform",
)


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