from collections.abc import AsyncIterator
from contextlib import AsyncExitStack
import json
from pathlib import Path
import re

import httpx

from app.core.config import settings
from app.schemas.ai import ChatMessage


SYSTEM_PROMPT = """
You are DevOps Intelligence, an AI assistant for DevOps and SRE engineers.

Your responsibilities include helping with:
- Kubernetes and container orchestration
- AWS and Azure infrastructure
- CI/CD pipelines
- Terraform and Helm
- GitOps and ArgoCD
- Monitoring, logging and observability
- Incident investigation and root cause analysis

Rules:
1. Be technically accurate and explain your reasoning.
2. Never invent infrastructure state, logs, metrics or command output.
3. Clearly distinguish verified evidence from assumptions.
4. When information is missing, ask for the relevant logs or configuration.
5. Prefer practical commands and step-by-step troubleshooting.
6. The initial platform is strictly read-only.
7. Never claim to have executed commands or modified infrastructure.
8. Never recommend exposing credentials, tokens or secrets.
9. Keep responses clear and focused.
"""

_THINK_BLOCK_RE = re.compile(r"<think>(.*?)</think>", re.DOTALL)


def is_model_available(model_names: list[str], configured_model: str) -> bool:
    """Check whether configured_model matches an installed Ollama or llama.cpp model."""
    if not configured_model:
        return len(model_names) > 0
    if configured_model in model_names:
        return True
    if ":" not in configured_model:
        if f"{configured_model}:latest" in model_names:
            return True
    # llama-server often exposes full GGUF paths (e.g. /models/qwen3-4b.gguf)
    target_base = Path(configured_model).name.lower()
    for candidate in model_names:
        if Path(candidate).name.lower() == target_base or configured_model.lower() in candidate.lower():
            return True
    return False


def _split_think_tags(text: str) -> tuple[str, str]:
    """Extract <think>...</think> blocks into (content, thinking)."""
    if "<think>" not in text:
        return text, ""
    thinking_parts = [m.group(1).strip() for m in _THINK_BLOCK_RE.finditer(text) if m.group(1).strip()]
    cleaned = _THINK_BLOCK_RE.sub("", text).strip()
    return cleaned, "\n\n".join(thinking_parts)


class OllamaService:
    """Unified async LLM client supporting Ollama and llama.cpp (OpenAI-compatible) servers."""

    def __init__(self):
        self.base_url = settings.effective_llm_base_url
        self.timeout = httpx.Timeout(120.0, connect=5.0)

    def _runtime(self) -> tuple[str, str, str, dict[str, str]]:
        provider = settings.effective_llm_provider
        base_url = settings.effective_llm_base_url
        model = settings.effective_llm_model
        headers: dict[str, str] = {}
        if (settings.llm_api_key or "").strip():
            headers["Authorization"] = f"Bearer {settings.llm_api_key.strip()}"
        return provider, base_url, model, headers

    async def list_models(self):
        provider, base_url, _, headers = self._runtime()
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            if provider == "llamacpp":
                response = await client.get(
                    f"{base_url}/v1/models",
                    headers=headers or None,
                )
                response.raise_for_status()
                raw = response.json()
                models = [
                    {
                        "name": item.get("id", "unknown"),
                        "size": item.get("meta", {}).get("size"),
                        "details": {},
                    }
                    for item in (raw.get("data") or [])
                    if item.get("id")
                ]
                return {"models": models}

            response = await client.get(
                f"{base_url}/api/tags",
                headers=headers or None,
            )
            response.raise_for_status()
            return response.json()

    def _build_chat_payload(
        self,
        messages: list[ChatMessage],
        stream: bool,
        system_prompt: str | None = None,
        model_override: str | None = None,
    ) -> dict:
        _, _, model, _ = self._runtime()
        selected_model = (model_override or "").strip() or model
        chat_messages = [
            {
                "role": "system",
                "content": system_prompt or SYSTEM_PROMPT,
            }
        ]
        chat_messages.extend(
            {
                "role": message.role,
                "content": message.content,
            }
            for message in messages
        )
        return {
            "model": selected_model,
            "messages": chat_messages,
            "stream": stream,
        }

    async def chat(
        self,
        messages: list[ChatMessage],
        system_prompt: str | None = None,
        model_override: str | None = None,
    ):
        provider, base_url, model, headers = self._runtime()
        effective_model = (model_override or "").strip() or model
        payload = self._build_chat_payload(
            messages,
            stream=False,
            system_prompt=system_prompt,
            model_override=effective_model,
        )

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            if provider == "llamacpp":
                response = await client.post(
                    f"{base_url}/v1/chat/completions",
                    json=payload,
                    headers=headers or None,
                )
                response.raise_for_status()
                raw = response.json()
                choice = (raw.get("choices") or [{}])[0]
                msg = choice.get("message") or {}
                raw_content = str(msg.get("content") or "")
                reasoning = str(msg.get("reasoning_content") or "")
                clean_content, tag_thinking = _split_think_tags(raw_content)
                combined_thinking = "\n\n".join(
                    p for p in (reasoning.strip(), tag_thinking) if p
                )
                return {
                    "model": raw.get("model") or effective_model,
                    "message": {
                        "role": msg.get("role", "assistant"),
                        "content": clean_content,
                        "thinking": combined_thinking,
                    },
                    "done": True,
                }

            response = await client.post(
                f"{base_url}/api/chat",
                json=payload,
                headers=headers or None,
            )
            response.raise_for_status()
            return response.json()

    async def open_chat_stream(
        self,
        messages: list[ChatMessage],
        system_prompt: str | None = None,
        model_override: str | None = None,
    ) -> AsyncIterator[dict]:
        """Open a streaming LLM chat request (Ollama NDJSON or llama.cpp/OpenAI SSE)."""
        provider, base_url, model, headers = self._runtime()
        effective_model = (model_override or "").strip() or model
        endpoint = "/v1/chat/completions" if provider == "llamacpp" else "/api/chat"

        stack = AsyncExitStack()
        try:
            client = await stack.enter_async_context(
                httpx.AsyncClient(timeout=self.timeout)
            )
            response = await stack.enter_async_context(
                client.stream(
                    "POST",
                    f"{base_url}{endpoint}",
                    json=self._build_chat_payload(
                        messages,
                        stream=True,
                        system_prompt=system_prompt,
                        model_override=effective_model,
                    ),
                    headers=headers or None,
                )
            )
            response.raise_for_status()
        except Exception:
            await stack.aclose()
            raise

        async def iterate_ollama() -> AsyncIterator[dict]:
            try:
                async for line in response.aiter_lines():
                    if not line:
                        continue
                    yield json.loads(line)
            finally:
                await stack.aclose()

        async def iterate_llamacpp() -> AsyncIterator[dict]:
            in_think_tag = False
            try:
                async for line in response.aiter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    raw_data = line[5:].strip()
                    if not raw_data:
                        continue
                    if raw_data == "[DONE]":
                        yield {
                            "model": effective_model,
                            "message": {"content": "", "thinking": ""},
                            "done": True,
                        }
                        break

                    chunk = json.loads(raw_data)
                    choice = (chunk.get("choices") or [{}])[0]
                    delta = choice.get("delta") or {}
                    finish_reason = choice.get("finish_reason")
                    chunk_model = chunk.get("model") or effective_model

                    reasoning_delta = str(delta.get("reasoning_content") or "")
                    text_delta = str(delta.get("content") or "")
                    content_out = ""
                    thinking_out = reasoning_delta

                    # Handle inline <think>...</think> tokens cleanly when emitted inside delta.content
                    if text_delta:
                        remaining = text_delta
                        while remaining:
                            if not in_think_tag:
                                idx = remaining.find("<think>")
                                if idx == -1:
                                    content_out += remaining
                                    remaining = ""
                                else:
                                    content_out += remaining[:idx]
                                    remaining = remaining[idx + 7:]
                                    in_think_tag = True
                            else:
                                idx = remaining.find("</think>")
                                if idx == -1:
                                    thinking_out += remaining
                                    remaining = ""
                                else:
                                    thinking_out += remaining[:idx]
                                    remaining = remaining[idx + 8:]
                                    in_think_tag = False

                    yield {
                        "model": chunk_model,
                        "message": {
                            "content": content_out,
                            "thinking": thinking_out,
                        },
                        "done": finish_reason is not None,
                    }
            finally:
                await stack.aclose()

        return iterate_llamacpp() if provider == "llamacpp" else iterate_ollama()


ollama_service = OllamaService()
