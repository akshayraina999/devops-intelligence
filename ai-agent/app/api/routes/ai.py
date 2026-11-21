import httpx

from fastapi import APIRouter, HTTPException, status

from app.core.config import settings
from app.schemas.ai import (
    ChatRequest,
    ChatResponse,
    ModelInfo,
    ModelsResponse,
)
from app.services.ollama import ollama_service


router = APIRouter(
    prefix="/ai",
    tags=["AI Assistant"],
)


@router.get("/models", response_model=ModelsResponse)
async def get_models():
    try:
        data = await ollama_service.list_models()

        models = [
            ModelInfo(
                name=model.get("name", "unknown"),
                size=model.get("size"),
                parameter_size=model.get("details", {}).get(
                    "parameter_size"
                ),
                quantization_level=model.get("details", {}).get(
                    "quantization_level"
                ),
            )
            for model in data.get("models", [])
        ]

        return ModelsResponse(
            models=models,
            configured_model=settings.ollama_model,
        )

    except httpx.ConnectError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Cannot connect to Ollama. Check whether Ollama is running.",
        )

    except httpx.TimeoutException:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="Ollama did not respond in time.",
        )

    except httpx.HTTPStatusError:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Ollama returned an unsuccessful response.",
        )


@router.post("/chat", response_model=ChatResponse)
async def chat(request: ChatRequest):
    try:
        result = await ollama_service.chat(request.messages)

        message = result.get("message", {})

        return ChatResponse(
            model=result.get("model", settings.ollama_model),
            response=message.get("content", ""),
            done=result.get("done", False),
        )

    except httpx.ConnectError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Cannot connect to Ollama. Check whether Ollama is running.",
        )

    except httpx.TimeoutException:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="The AI model took too long to respond.",
        )

    except httpx.HTTPStatusError:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Ollama returned an unsuccessful response. Check the configured model.",
        )