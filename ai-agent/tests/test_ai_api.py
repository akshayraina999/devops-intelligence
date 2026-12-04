import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi.testclient import TestClient

from app.main import app


class AiBackendApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_health_endpoint(self):
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["status"], "healthy")
        self.assertEqual(body["application"], "DevOps Intelligence AI Agent")

    @patch("app.api.routes.ai.ollama_service.list_models", new_callable=AsyncMock)
    def test_ai_health_ready_when_configured_model_present(self, mock_list_models):
        mock_list_models.return_value = {
            "models": [{"name": "qwen3:4b", "size": 1234}]
        }

        response = self.client.get("/api/v1/ai/health")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["status"], "ready")
        self.assertTrue(body["ollama_reachable"])
        self.assertTrue(body["configured_model_available"])
        self.assertIsNone(body["error"])

    @patch("app.api.routes.ai.ollama_service.list_models", new_callable=AsyncMock)
    def test_ai_health_degraded_when_model_missing(self, mock_list_models):
        mock_list_models.return_value = {"models": [{"name": "llama3:8b"}]}

        response = self.client.get("/api/v1/ai/health")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["status"], "degraded")
        self.assertTrue(body["ollama_reachable"])
        self.assertFalse(body["configured_model_available"])
        self.assertIn("qwen3:4b", body["error"])

    @patch("app.api.routes.ai.ollama_service.list_models", new_callable=AsyncMock)
    def test_ai_health_degraded_when_ollama_unreachable(self, mock_list_models):
        mock_list_models.side_effect = httpx.ConnectError("Connection refused")

        response = self.client.get("/api/v1/ai/health")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["status"], "degraded")
        self.assertFalse(body["ollama_reachable"])
        self.assertFalse(body["configured_model_available"])

    @patch("app.api.routes.ai.ollama_service.list_models", new_callable=AsyncMock)
    def test_models_endpoint_returns_models_and_availability(self, mock_list_models):
        mock_list_models.return_value = {
            "models": [
                {
                    "name": "qwen3:4b",
                    "size": 2600000000,
                    "details": {
                        "parameter_size": "4.0B",
                        "quantization_level": "Q4_K_M",
                    },
                }
            ]
        }

        response = self.client.get("/api/v1/ai/models")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["configured_model"], "qwen3:4b")
        self.assertTrue(body["configured_model_available"])
        self.assertEqual(len(body["models"]), 1)
        self.assertEqual(body["models"][0]["parameter_size"], "4.0B")

    @patch("app.api.routes.ai.ollama_service.list_models", new_callable=AsyncMock)
    def test_models_endpoint_maps_ollama_errors(self, mock_list_models):
        mock_list_models.side_effect = httpx.ConnectError("Connection refused")
        response = self.client.get("/api/v1/ai/models")
        self.assertEqual(response.status_code, 503)

        mock_list_models.side_effect = httpx.TimeoutException("Timed out")
        response = self.client.get("/api/v1/ai/models")
        self.assertEqual(response.status_code, 504)

    @patch("app.api.routes.ai.ollama_service.chat", new_callable=AsyncMock)
    def test_chat_endpoint_success_and_validation(self, mock_chat):
        mock_chat.return_value = {
            "model": "qwen3:8b",
            "message": {"content": "Check pod events with kubectl describe pod."},
            "done": True,
        }

        response = self.client.post(
            "/api/v1/ai/chat",
            json={"messages": [{"role": "user", "content": "Why is my pod crashing?"}]},
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["model"], "qwen3:8b")
        self.assertTrue(body["done"])
        self.assertIn("kubectl describe pod", body["response"])

        invalid_response = self.client.post(
            "/api/v1/ai/chat",
            json={"messages": []},
        )
        self.assertEqual(invalid_response.status_code, 422)

    @patch(
        "app.api.routes.ai.ollama_service.open_chat_stream",
        new_callable=AsyncMock,
    )
    def test_chat_stream_emits_sse_chunks_and_done(self, mock_open_stream):
        async def fake_stream():
            yield {
                "model": "qwen3:8b",
                "message": {"content": "", "thinking": "Inspecting issue."},
                "done": False,
            }
            yield {
                "model": "qwen3:8b",
                "message": {"content": "Check "},
                "done": False,
            }
            yield {
                "model": "qwen3:8b",
                "message": {"content": "pod events."},
                "done": True,
            }

        mock_open_stream.return_value = fake_stream()

        response = self.client.post(
            "/api/v1/ai/chat/stream",
            json={"messages": [{"role": "user", "content": "Help"}]},
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(
            response.headers["content-type"].startswith("text/event-stream")
        )
        body = response.text
        self.assertIn("event: thinking", body)
        self.assertIn('"delta": "Inspecting issue."', body)
        self.assertIn("event: chunk", body)
        self.assertIn('"delta": "Check "', body)
        self.assertIn('"delta": "pod events."', body)
        self.assertIn("event: done", body)

    @patch(
        "app.api.routes.ai.ollama_service.open_chat_stream",
        new_callable=AsyncMock,
    )
    def test_chat_stream_returns_503_when_ollama_unreachable(
        self, mock_open_stream
    ):
        mock_open_stream.side_effect = httpx.ConnectError("Connection refused")

        response = self.client.post(
            "/api/v1/ai/chat/stream",
            json={"messages": [{"role": "user", "content": "Help"}]},
        )
        self.assertEqual(response.status_code, 503)


class LlamaCppProviderTests(unittest.IsolatedAsyncioTestCase):
    async def test_llamacpp_list_models_chat_and_sse_streaming(self):
        import json as _json
        from app.schemas.ai import ChatMessage
        from app.services.ollama import ollama_service

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/v1/models":
                return httpx.Response(
                    200,
                    json={"data": [{"id": "qwen2.5-3b-instruct-q4_k_m.gguf"}]},
                )
            if request.url.path == "/v1/chat/completions":
                body = _json.loads(request.content.decode("utf-8"))
                if body.get("stream"):
                    sse = (
                        'data: {"model":"qwen2.5-3b","choices":[{"delta":{"content":"<think>check logs</think>Use "},"finish_reason":null}]}\n\n'
                        'data: {"model":"qwen2.5-3b","choices":[{"delta":{"content":"kubectl logs."},"finish_reason":"stop"}]}\n\n'
                        "data: [DONE]\n\n"
                    )
                    return httpx.Response(200, text=sse)
                return httpx.Response(
                    200,
                    json={
                        "model": "qwen2.5-3b",
                        "choices": [
                            {
                                "message": {
                                    "role": "assistant",
                                    "content": "<think>trace error</think>Restart pod.",
                                }
                            }
                        ],
                    },
                )
            return httpx.Response(404)

        transport = httpx.MockTransport(handler)
        orig_async_client = httpx.AsyncClient

        def fake_client(*args, **kwargs):
            kwargs["transport"] = transport
            return orig_async_client(*args, **kwargs)

        with (
            patch("app.core.config.settings.llm_provider", "llamacpp"),
            patch("app.core.config.settings.llm_base_url", "http://mock-llama.local:8081"),
            patch("app.core.config.settings.llm_model", "qwen2.5-3b-instruct-q4_k_m.gguf"),
            patch("app.services.ollama.httpx.AsyncClient", side_effect=fake_client),
        ):
            models = await ollama_service.list_models()
            self.assertEqual(
                models["models"][0]["name"],
                "qwen2.5-3b-instruct-q4_k_m.gguf",
            )

            chat_res = await ollama_service.chat([ChatMessage(role="user", content="Help")])
            self.assertEqual(chat_res["message"]["thinking"], "trace error")
            self.assertEqual(chat_res["message"]["content"], "Restart pod.")

            stream = await ollama_service.open_chat_stream(
                [ChatMessage(role="user", content="Help")]
            )
            collected_content = []
            collected_thinking = []
            async for chunk in stream:
                msg = chunk.get("message", {})
                if msg.get("thinking"):
                    collected_thinking.append(msg["thinking"])
                if msg.get("content"):
                    collected_content.append(msg["content"])

            self.assertEqual("".join(collected_thinking), "check logs")
            self.assertEqual("".join(collected_content), "Use kubectl logs.")


class ModelSwitchingAndRootEnvTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    @patch("app.api.routes.ai.ollama_service.list_models", new_callable=AsyncMock)
    def test_switch_model_validates_local_availability_and_updates_active_model(
        self, mock_list_models
    ):
        from app.core.config import settings

        mock_list_models.return_value = {
            "models": [
                {"name": "qwen3:4b"},
                {"name": "llama3.2:3b"},
            ]
        }

        orig_ollama = settings.ollama_model
        orig_llm = settings.llm_model
        try:
            bad = self.client.post(
                "/api/v1/ai/model",
                json={"model": "missing:7b", "persist": False},
            )
            self.assertEqual(bad.status_code, 400)
            self.assertIn("not available locally", bad.json()["detail"])

            ok = self.client.post(
                "/api/v1/ai/model",
                json={"model": "llama3.2:3b", "persist": False},
            )
            self.assertEqual(ok.status_code, 200)
            body = ok.json()
            self.assertEqual(body["model"], "llama3.2:3b")
            self.assertEqual(settings.effective_llm_model, "llama3.2:3b")
            self.assertIn("qwen3:4b", body["available_models"])
        finally:
            settings.ollama_model = orig_ollama
            settings.llm_model = orig_llm

    def test_persist_active_model_updates_single_env_file(self):
        import tempfile
        from pathlib import Path
        from app.core.config import persist_active_model

        with tempfile.TemporaryDirectory() as tmp:
            env_path = Path(tmp) / ".env"
            env_path.write_text(
                "LLM_PROVIDER=ollama\nLLM_MODEL=\nOLLAMA_MODEL=qwen3:4b\n",
                encoding="utf-8",
            )
            persist_active_model("llama3.2:3b", provider="ollama", env_path=env_path)
            content = env_path.read_text(encoding="utf-8")
            self.assertIn("OLLAMA_MODEL=llama3.2:3b", content)
            self.assertIn("LLM_MODEL=", content)

            persist_active_model("qwen2.5-3b.gguf", provider="llamacpp", env_path=env_path)
            content_llama = env_path.read_text(encoding="utf-8")
            self.assertIn("LLM_MODEL=qwen2.5-3b.gguf", content_llama)


if __name__ == "__main__":
    unittest.main()
