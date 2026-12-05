import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.core.credentials import (
    clear_credential_in_devops_engine,
    git_credential_store,
    normalize_base_url,
    normalize_provider,
    sync_all_stored_credentials,
    sync_credential_to_devops_engine,
    validate_provider_token,
)
from app.core.security import require_role
from app.schemas.integrations import (
    GitIntegrationConnectRequest,
    GitIntegrationListResponse,
    GitIntegrationStatusResponse,
)

router = APIRouter(
    prefix="/integrations",
    tags=["Git Provider Integrations"],
)


def _to_response(item) -> GitIntegrationStatusResponse:
    return GitIntegrationStatusResponse(
        provider=item.provider,
        base_url=item.base_url,
        configured=item.configured,
        auth_source=item.auth_source,
        auth_type=item.auth_type,
        label=item.label,
        token_last4=item.token_last4,
        account_login=item.account_login,
        scopes=item.scopes,
        validated_at=item.validated_at,
        updated_at=item.updated_at,
    )


@router.get(
    "/git",
    response_model=GitIntegrationListResponse,
    dependencies=[Depends(require_role("viewer"))],
)
async def list_git_integrations():
    await sync_all_stored_credentials()
    items = await asyncio.to_thread(git_credential_store.list_statuses)
    return GitIntegrationListResponse(items=[_to_response(i) for i in items])


@router.post(
    "/git",
    response_model=GitIntegrationStatusResponse,
    dependencies=[Depends(require_role("admin"))],
)
async def connect_git_integration(request: GitIntegrationConnectRequest):
    try:
        provider = normalize_provider(request.provider)
        base_url = normalize_base_url(provider, request.base_url)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )

    account_login = ""
    scopes = ""
    if request.validate_token:
        try:
            account_login, scopes = await validate_provider_token(
                provider, base_url, request.token
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            )

    saved = await asyncio.to_thread(
        git_credential_store.save_credential,
        provider=provider,
        token=request.token,
        base_url=base_url,
        label=request.label or "",
        account_login=account_login,
        scopes=scopes,
    )
    await sync_credential_to_devops_engine(provider, saved.base_url, request.token.strip())
    return _to_response(saved)


@router.delete(
    "/git/{provider}",
    dependencies=[Depends(require_role("admin"))],
)
async def disconnect_git_integration(
    provider: str,
    base_url: str | None = Query(default=None),
):
    try:
        norm_provider = normalize_provider(provider)
        norm_url = normalize_base_url(norm_provider, base_url) if base_url else None
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )

    deleted = await asyncio.to_thread(
        git_credential_store.delete_credential,
        norm_provider,
        norm_url,
    )
    await clear_credential_in_devops_engine(norm_provider, norm_url)
    # Re-sync .env fallback if one exists so Go engine falls back cleanly.
    await sync_all_stored_credentials()
    return {
        "disconnected": deleted,
        "provider": norm_provider,
    }
