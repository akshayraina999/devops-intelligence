import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.agent.graph import prepare_chat_workflow, run_chat_workflow
from app.agent.intent import classify_intent
from app.main import app
from app.schemas.ai import ChatMessage


class IntentClassificationTests(unittest.TestCase):
    def test_classifies_kubernetes_troubleshooting(self):
        intent, _ = classify_intent("Why is my payment pod in CrashLoopBackOff?")
        self.assertEqual(intent, "kubernetes_troubleshooting")

    def test_classifies_kubernetes_status(self):
        intent, _ = classify_intent("Show me node and namespace overview for minikube")
        self.assertEqual(intent, "kubernetes_status")

    def test_classifies_iac_or_cicd(self):
        intent, _ = classify_intent("How does Terraform state locking work?")
        self.assertEqual(intent, "iac_or_cicd")

    def test_classifies_observability(self):
        intent, _ = classify_intent("How do I correlate Prometheus metrics with Loki logs?")
        self.assertEqual(intent, "observability")

    def test_classifies_general_devops(self):
        intent, _ = classify_intent("What is the principle of least privilege?")
        self.assertEqual(intent, "general_devops")


class LangGraphWorkflowTests(unittest.IsolatedAsyncioTestCase):
    @patch(
        "app.agent.graph.gather_kubernetes_evidence",
        new_callable=AsyncMock,
    )
    async def test_prepare_chat_workflow_includes_live_evidence_and_sources(
        self, mock_gather
    ):
        mock_gather.return_value = (
            [
                "Cluster 'minikube': status=degraded, unhealthy_pods=1.",
                "Unhealthy pods (1 total):\n  - payments/api [phase=Running, ready=0/1, restarts=3] issues=api: CrashLoopBackOff",
            ],
            [
                {
                    "kind": "kubernetes_cluster",
                    "title": "Cluster: minikube",
                    "detail": "degraded · 1/1 nodes",
                },
                {
                    "kind": "kubernetes_pods",
                    "title": "Pods (1)",
                    "detail": "1 unhealthy in payments",
                },
            ],
            ["Identified target Kubernetes context 'minikube'"],
        )

        state = await prepare_chat_workflow(
            [ChatMessage(role="user", content="Why is my pod failing?")],
            kubernetes_context="minikube",
            namespace="payments",
        )

        self.assertEqual(state["intent"], "kubernetes_troubleshooting")
        self.assertEqual(len(state["sources"]), 2)
        self.assertEqual(state["sources"][0]["title"], "Cluster: minikube")
        self.assertEqual(
            state["investigation_steps"],
            ["Identified target Kubernetes context 'minikube'"],
        )
        self.assertIn("CrashLoopBackOff", state["system_instruction"])
        mock_gather.assert_awaited_once_with(
            kubernetes_context="minikube",
            namespace="payments",
            pod_name=None,
            query="Why is my pod failing?",
            deep_troubleshoot=True,
        )

    @patch(
        "app.agent.graph.gather_kubernetes_evidence",
        new_callable=AsyncMock,
    )
    @patch("app.agent.graph.ollama_service.chat", new_callable=AsyncMock)
    async def test_run_chat_workflow_passes_system_instruction_to_ollama(
        self, mock_chat, mock_gather
    ):
        mock_gather.return_value = (["Cluster 'minikube': healthy."], [], [])
        mock_chat.return_value = {
            "model": "qwen3:8b",
            "message": {"content": "Run kubectl describe pod."},
            "done": True,
        }

        state = await run_chat_workflow(
            [ChatMessage(role="user", content="Investigate OOMKilled container")],
            kubernetes_context="minikube",
        )

        self.assertEqual(state["intent"], "kubernetes_troubleshooting")
        self.assertEqual(state["response"], "Run kubectl describe pod.")
        self.assertTrue(state["done"])
        mock_chat.assert_awaited_once()
        _, kwargs = mock_chat.call_args
        self.assertIn("kubernetes_troubleshooting", kwargs["system_prompt"])


class LangGraphRouteIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    @patch("app.agent.graph.repository_store.search", return_value=[])
    @patch("app.agent.graph.ollama_service.chat", new_callable=AsyncMock)
    def test_chat_endpoint_returns_intent_and_sources(self, mock_chat, _mock_repo_search):
        mock_chat.return_value = {
            "model": "qwen3:8b",
            "message": {"content": "Check Terraform lock table."},
            "done": True,
        }

        response = self.client.post(
            "/api/v1/ai/chat",
            json={
                "messages": [{"role": "user", "content": "Explain Terraform state locking"}],
                "kubernetes_context": "minikube",
            },
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["intent"], "iac_or_cicd")
        self.assertEqual(len(body["sources"]), 1)
        self.assertEqual(body["sources"][0]["title"], "Context: minikube")

    @patch(
        "app.agent.graph.gather_kubernetes_evidence",
        new_callable=AsyncMock,
    )
    @patch("app.api.routes.ai.ollama_service.open_chat_stream", new_callable=AsyncMock)
    def test_chat_stream_emits_metadata_and_intent_in_done(
        self, mock_open_stream, mock_gather
    ):
        mock_gather.return_value = (
            ["Cluster 'minikube': healthy."],
            [{"kind": "kubernetes_cluster", "title": "Cluster: minikube", "detail": "healthy"}],
            ["Identified target Kubernetes context 'minikube'"],
        )

        async def fake_stream():
            yield {"model": "qwen3:8b", "message": {"content": "Checking."}, "done": True}

        mock_open_stream.return_value = fake_stream()

        response = self.client.post(
            "/api/v1/ai/chat/stream",
            json={
                "messages": [{"role": "user", "content": "Why is my pod failing?"}],
                "kubernetes_context": "minikube",
                "pod_name": "payments-api",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("event: metadata", response.text)
        self.assertIn('"intent": "kubernetes_troubleshooting"', response.text)
        self.assertIn("investigation_steps", response.text)
        self.assertIn("Cluster: minikube", response.text)


if __name__ == "__main__":
    unittest.main()
