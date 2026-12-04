from collections.abc import AsyncIterator, Awaitable, Callable
import json
from typing import TypeVar

import httpx

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse

from app.agent import prepare_chat_workflow, run_chat_workflow
from app.core.config import persist_active_model, settings
from app.core.security import require_role
from app.schemas.ai import (
    AiHealthResponse,
    ChatRequest,
    ChatResponse,
    ModelInfo,
    ModelSwitchRequest,
    ModelSwitchResponse,
    ModelsResponse,
    SourceReference,
)
from app.services.devops_engine import devops_engine_service
from app.services.ollama import is_model_available, ollama_service


router = APIRouter(
    prefix="/ai",
    tags=["AI Assistant"],
)

T = TypeVar("T")


async def _call_ollama(action: Callable[[], Awaitable[T]], timeout_detail: str) -> T:
    """Execute an Ollama call with consistent HTTP error mapping."""
    try:
        return await action()
    except httpx.ConnectError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Cannot connect to Ollama. Check whether Ollama is running.",
        )
    except httpx.TimeoutException:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=timeout_detail,
        )
    except httpx.HTTPStatusError:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Ollama returned an unsuccessful response. Check the configured model.",
        )


@router.get("/health", response_model=AiHealthResponse)
async def get_ai_health():
    devops_reachable = False
    try:
        engine_health = await devops_engine_service.check_health()
        devops_reachable = engine_health.get("status") == "healthy"
    except (httpx.ConnectError, httpx.TimeoutException, httpx.HTTPStatusError):
        devops_reachable = False

    try:
        data = await ollama_service.list_models()
        model_names = [
            model.get("name", "unknown")
            for model in data.get("models", [])
            if model.get("name")
        ]
        active_model = settings.effective_llm_model
        active_url = settings.effective_llm_base_url
        active_provider = settings.effective_llm_provider
        model_available = is_model_available(model_names, active_model)
        return AiHealthResponse(
            status="ready" if model_available else "degraded",
            provider=active_provider,
            ollama_reachable=True,
            ollama_base_url=active_url,
            configured_model=active_model,
            configured_model_available=model_available,
            available_models=model_names,
            devops_engine_reachable=devops_reachable,
            devops_engine_url=settings.devops_engine_url,
            error=(
                None
                if model_available
                else f"Configured model '{active_model}' was not found in {active_provider}."
            ),
        )
    except (httpx.ConnectError, httpx.TimeoutException, httpx.HTTPStatusError) as exc:
        return AiHealthResponse(
            status="degraded",
            provider=settings.effective_llm_provider,
            ollama_reachable=False,
            ollama_base_url=settings.effective_llm_base_url,
            configured_model=settings.effective_llm_model,
            configured_model_available=False,
            available_models=[],
            devops_engine_reachable=devops_reachable,
            devops_engine_url=settings.devops_engine_url,
            error=f"{settings.effective_llm_provider} runtime is unreachable or returned an error: {type(exc).__name__}",
        )


@router.get("/models", response_model=ModelsResponse)
async def get_models():
    data = await _call_ollama(
        ollama_service.list_models,
        timeout_detail="LLM runtime did not respond in time.",
    )

    models = [
        ModelInfo(
            name=model.get("name", "unknown"),
            size=model.get("size"),
            parameter_size=model.get("details", {}).get("parameter_size"),
            quantization_level=model.get("details", {}).get("quantization_level"),
        )
        for model in data.get("models", [])
    ]

    model_names = [model.name for model in models]
    active_model = settings.effective_llm_model

    return ModelsResponse(
        models=models,
        configured_model=active_model,
        configured_model_available=is_model_available(
            model_names, active_model
        ),
        provider=settings.effective_llm_provider,
    )


@router.post(
    "/model",
    response_model=ModelSwitchResponse,
    dependencies=[Depends(require_role("operator"))],
)
async def switch_active_model(request: ModelSwitchRequest):
    """Switch the active LLM model after verifying it is installed locally."""
    requested = request.model.strip()
    if not requested:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Model name must not be empty.",
        )

    data = await _call_ollama(
        ollama_service.list_models,
        timeout_detail="LLM runtime did not respond in time.",
    )
    model_names = [
        model.get("name", "unknown")
        for model in data.get("models", [])
        if model.get("name")
    ]
    provider = settings.effective_llm_provider

    if not is_model_available(model_names, requested):
        available_str = ", ".join(model_names) if model_names else "none"
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Model '{requested}' is not available locally in {provider}. "
                f"Available models: {available_str}."
            ),
        )

    if provider == "llamacpp":
        settings.llm_model = requested
    else:
        settings.ollama_model = requested
        settings.llm_model = ""

    persisted_path = (
        persist_active_model(requested, provider=provider)
        if request.persist
        else None
    )

    return ModelSwitchResponse(
        model=settings.effective_llm_model,
        provider=provider,
        persisted=persisted_path is not None,
        persisted_to=str(persisted_path) if persisted_path else None,
        available_models=model_names,
    )


@router.post("/chat", response_model=ChatResponse, dependencies=[Depends(require_role("operator"))])
async def chat(request: ChatRequest):
    state = await _call_ollama(
        lambda: run_chat_workflow(
            request.messages,
            kubernetes_context=request.kubernetes_context,
            namespace=request.namespace,
            pod_name=request.pod_name,
            repo_id=request.repo_id,
            cicd_provider=request.cicd_provider,
            cicd_project=request.cicd_project,
            pipeline_id=request.pipeline_id,
            observability_service=request.observability_service,
            trace_id=request.trace_id,
            incident_id=request.incident_id,
            model=request.model,
            cicd_job_id=request.cicd_job_id,
            cicd_job_name=request.cicd_job_name,
        ),
        timeout_detail="The AI model took too long to respond.",
    )

    sources = [
        SourceReference(**source) for source in state.get("sources", [])
    ]

    return ChatResponse(
        model=state.get("model", settings.effective_llm_model),
        response=state.get("response", ""),
        done=bool(state.get("done", False)),
        intent=state.get("intent"),
        sources=sources,
        investigation_steps=state.get("investigation_steps", []),
    )


def _format_sse(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload)}\n\n"


@router.post("/chat/stream", dependencies=[Depends(require_role("operator"))])
async def chat_stream(request: ChatRequest):
    state = await prepare_chat_workflow(
        request.messages,
        kubernetes_context=request.kubernetes_context,
        namespace=request.namespace,
        pod_name=request.pod_name,
        repo_id=request.repo_id,
        cicd_provider=request.cicd_provider,
        cicd_project=request.cicd_project,
        pipeline_id=request.pipeline_id,
        observability_service=request.observability_service,
        trace_id=request.trace_id,
        incident_id=request.incident_id,
        cicd_job_id=request.cicd_job_id,
        cicd_job_name=request.cicd_job_name,
    )
    intent = state.get("intent")
    sources = state.get("sources", [])
    investigation_steps = state.get("investigation_steps", [])

    chunk_stream = await _call_ollama(
        (
            lambda: ollama_service.open_chat_stream(
                request.messages,
                system_prompt=state.get("system_instruction"),
                model_override=request.model,
            )
        )
        if request.model
        else (
            lambda: ollama_service.open_chat_stream(
                request.messages,
                system_prompt=state.get("system_instruction"),
            )
        ),
        timeout_detail="The AI model took too long to respond.",
    )

    async def event_generator() -> AsyncIterator[str]:
        resolved_model = (request.model or "").strip() or settings.effective_llm_model
        sent_done = False

        yield _format_sse(
            "metadata",
            {
                "intent": intent,
                "sources": sources,
                "investigation_steps": investigation_steps,
            },
        )

        try:
            async for chunk in chunk_stream:
                resolved_model = chunk.get("model", resolved_model)
                message = chunk.get("message", {})
                thinking_delta = message.get("thinking", "")
                delta = message.get("content", "")
                done = bool(chunk.get("done", False))

                if thinking_delta:
                    yield _format_sse(
                        "thinking",
                        {
                            "model": resolved_model,
                            "delta": thinking_delta,
                            "done": False,
                        },
                    )

                if delta:
                    yield _format_sse(
                        "chunk",
                        {
                            "model": resolved_model,
                            "delta": delta,
                            "done": done,
                        },
                    )

                if done:
                    sent_done = True
                    yield _format_sse(
                        "done",
                        {
                            "model": resolved_model,
                            "done": True,
                            "intent": intent,
                            "sources": sources,
                            "investigation_steps": investigation_steps,
                        },
                    )
                    break

            if not sent_done:
                yield _format_sse(
                    "done",
                    {
                        "model": resolved_model,
                        "done": True,
                        "intent": intent,
                        "sources": sources,
                        "investigation_steps": investigation_steps,
                    },
                )
        except httpx.TimeoutException:
            yield _format_sse(
                "error",
                {"detail": "The AI model response stream timed out."},
            )
        except (httpx.HTTPError, json.JSONDecodeError):
            yield _format_sse(
                "error",
                {"detail": "Streaming response from Ollama was interrupted."},
            )

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )