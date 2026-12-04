from typing import Literal

from pydantic import BaseModel, Field


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=12000)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(
        min_length=1,
        max_length=30,
    )
    kubernetes_context: str | None = Field(default=None, max_length=128)
    namespace: str | None = Field(default=None, max_length=128)
    pod_name: str | None = Field(default=None, max_length=253)
    repo_id: str | None = Field(default=None, max_length=128)
    cicd_provider: str | None = Field(default=None, max_length=32)
    cicd_project: str | None = Field(default=None, max_length=256)
    pipeline_id: int | None = Field(default=None, ge=1)
    cicd_job_id: int | None = Field(default=None, ge=1)
    cicd_job_name: str | None = Field(default=None, max_length=256)
    observability_service: str | None = Field(default=None, max_length=128)
    trace_id: str | None = Field(default=None, max_length=128)
    incident_id: str | None = Field(default=None, max_length=64)
    model: str | None = Field(default=None, max_length=128)


class SourceReference(BaseModel):
    kind: str
    title: str
    detail: str | None = None


class ChatResponse(BaseModel):
    model: str
    response: str
    done: bool
    intent: str | None = None
    sources: list[SourceReference] = Field(default_factory=list)
    investigation_steps: list[str] = Field(default_factory=list)


class ModelInfo(BaseModel):
    name: str
    size: int | None = None
    parameter_size: str | None = None
    quantization_level: str | None = None


class ModelsResponse(BaseModel):
    models: list[ModelInfo]
    configured_model: str
    configured_model_available: bool = False
    provider: str = "ollama"


class ModelSwitchRequest(BaseModel):
    model: str = Field(min_length=1, max_length=128)
    persist: bool = True


class ModelSwitchResponse(BaseModel):
    model: str
    provider: str
    persisted: bool = False
    persisted_to: str | None = None
    available_models: list[str] = Field(default_factory=list)


class AiHealthResponse(BaseModel):
    status: Literal["ready", "degraded"]
    provider: str = "ollama"
    ollama_reachable: bool
    ollama_base_url: str
    configured_model: str
    configured_model_available: bool
    available_models: list[str] = Field(default_factory=list)
    devops_engine_reachable: bool = False
    devops_engine_url: str = ""
    error: str | None = None