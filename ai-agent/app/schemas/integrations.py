from typing import Literal

from pydantic import BaseModel, Field


GitProviderType = Literal["github", "gitlab"]


class GitIntegrationStatusResponse(BaseModel):
    provider: GitProviderType
    base_url: str
    configured: bool
    auth_source: Literal["stored", "env", "none"]
    auth_type: Literal["pat", "env", "none"]
    label: str = ""
    token_last4: str = ""
    account_login: str = ""
    scopes: str = ""
    validated_at: str = ""
    updated_at: str = ""


class GitIntegrationListResponse(BaseModel):
    items: list[GitIntegrationStatusResponse] = Field(default_factory=list)


class GitIntegrationConnectRequest(BaseModel):
    provider: GitProviderType
    token: str = Field(min_length=4, max_length=512)
    base_url: str | None = Field(default=None, max_length=256)
    label: str | None = Field(default=None, max_length=64)
    validate_token: bool = True
