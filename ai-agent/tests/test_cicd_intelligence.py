import unittest
from unittest.mock import AsyncMock, patch

from app.agent.graph import prepare_chat_workflow
from app.agent.tools import gather_cicd_evidence
from app.schemas.ai import ChatMessage


class CicdIntelligenceTests(unittest.IsolatedAsyncioTestCase):
    @patch("app.agent.tools.devops_engine_service")
    async def test_gather_cicd_evidence_analyzes_failed_job_logs_and_k8s_correlation(
        self, mock_engine
    ):
        mock_engine.get_cicd_config = AsyncMock(
            return_value={
                "gitlab_configured": True,
                "gitlab_base_url": "https://gitlab.example.local",
                "gitlab_default_project": "acme/payments",
            }
        )
        mock_engine.get_cicd_insights = AsyncMock(
            return_value={
                "provider": "gitlab",
                "project": "acme/payments",
                "total_pipelines": 5,
                "failed_pipelines": 2,
                "success_rate": 60.0,
                "recurring_failures": [
                    {
                        "job_name": "unit-tests",
                        "stage": "test",
                        "failure_count": 2,
                        "sample_reason": "script_failure",
                    }
                ],
                "recent_pipelines": [
                    {"id": 102, "status": "failed", "ref": "main", "sha": "abc12345"},
                ],
            }
        )
        mock_engine.get_cicd_pipeline_detail = AsyncMock(
            return_value={
                "pipeline": {"id": 102, "status": "failed", "ref": "main", "sha": "abc12345"},
                "jobs": [
                    {"id": 501, "name": "build", "status": "success"},
                    {"id": 502, "name": "unit-tests", "stage": "test", "status": "failed", "failure_reason": "script_failure"},
                ],
                "failed_jobs": [
                    {"id": 502, "name": "unit-tests", "stage": "test", "status": "failed", "failure_reason": "script_failure"},
                ],
            }
        )
        mock_engine.get_cicd_job_logs = AsyncMock(
            return_value={
                "job_id": 502,
                "line_count": 2,
                "logs": "AssertionError: status 500\nGITLAB_TOKEN=secret123",
            }
        )
        mock_engine.list_workloads = AsyncMock(
            return_value=[
                {
                    "kind": "Deployment",
                    "namespace": "payments",
                    "name": "payments-api",
                    "status": "Degraded",
                    "ready_replicas": 0,
                    "desired_replicas": 2,
                    "images": ["ghcr.io/acme/payments:abc12345"],
                }
            ]
        )
        mock_engine.list_events = AsyncMock(
            return_value=[
                {
                    "namespace": "payments",
                    "type": "Warning",
                    "reason": "BackOff",
                    "object_kind": "Pod",
                    "object_name": "payments-api-1",
                    "count": 3,
                    "message": "Back-off restarting failed container",
                }
            ]
        )

        notes, sources, steps = await gather_cicd_evidence(
            provider="gitlab",
            project="acme/payments",
            pipeline_id=102,
            kubernetes_context="minikube",
        )

        combined = "\n".join(notes)
        self.assertIn("unit-tests", combined)
        self.assertIn("AssertionError: status 500", combined)
        self.assertNotIn("secret123", combined)
        self.assertIn("Deployment/payments/payments-api", combined)
        self.assertTrue(any(s["kind"] == "cicd_job_logs" for s in sources))
        self.assertTrue(any(s["kind"] == "kubernetes_workloads" for s in sources))
        self.assertTrue(any("Checked 1 Kubernetes workload" in step for step in steps))

    @patch("app.agent.tools.devops_engine_service")
    async def test_cicd_does_not_correlate_unrelated_minikube_pods_or_swallow_log_errors(
        self, mock_engine
    ):
        mock_engine.get_cicd_config = AsyncMock(return_value={})
        mock_engine.get_cicd_insights = AsyncMock(
            return_value={
                "provider": "gitlab",
                "project": "fdroid/fdroidclient",
                "total_pipelines": 1,
                "failed_pipelines": 1,
                "success_rate": 0.0,
                "recurring_failures": [],
                "recent_pipelines": [
                    {"id": 3137666921, "status": "failed", "ref": "main", "sha": "54da526a"}
                ],
            }
        )
        mock_engine.get_cicd_pipeline_detail = AsyncMock(
            return_value={
                "pipeline": {"id": 3137666921, "status": "failed", "ref": "main", "sha": "54da526a"},
                "jobs": [{"id": 999, "name": "app screenshots", "stage": "lint", "status": "failed", "failure_reason": "script_failure"}],
                "failed_jobs": [{"id": 999, "name": "app screenshots", "stage": "lint", "status": "failed", "failure_reason": "script_failure"}],
            }
        )
        import httpx
        req = httpx.Request("GET", "http://engine/logs")
        resp = httpx.Response(403, request=req)
        mock_engine.get_cicd_job_logs = AsyncMock(
            side_effect=httpx.HTTPStatusError("Forbidden", request=req, response=resp)
        )
        mock_engine.list_workloads = AsyncMock(
            return_value=[
                {
                    "kind": "StatefulSet",
                    "namespace": "devops-tools",
                    "name": "jenkins",
                    "status": "Degraded",
                    "ready_replicas": 0,
                    "desired_replicas": 1,
                    "images": ["jenkins/jenkins:lts"],
                }
            ]
        )
        mock_engine.list_events = AsyncMock(return_value=[])

        notes, sources, _ = await gather_cicd_evidence(
            provider="gitlab",
            project="fdroid/fdroidclient",
            pipeline_id=3137666921,
            job_id=999,
            job_name="app screenshots",
            kubernetes_context="minikube",
        )

        combined = "\n".join(notes)
        self.assertIn("unavailable", combined.lower())
        self.assertIn("NO workload names or container images matched", combined)
        self.assertNotIn("jenkins/jenkins:lts", combined)
        self.assertFalse(any(s["kind"] == "kubernetes_workloads" for s in sources))

    @patch("app.agent.graph.gather_cicd_evidence", new_callable=AsyncMock)
    async def test_langgraph_routes_cicd_pipeline_query_to_cicd_evidence(
        self, mock_cicd
    ):
        mock_cicd.return_value = (
            ["CI/CD overview (gitlab 'acme/payments'): 1 failed."],
            [{"kind": "cicd_pipeline", "title": "Pipeline #102", "detail": "failed"}],
            ["Inspected gitlab CI/CD pipelines for 'acme/payments'"],
        )

        state = await prepare_chat_workflow(
            [
                ChatMessage(
                    role="user",
                    content="Analyze gitlab pipeline #102 for acme/payments, explain failed job logs, and correlate with Kubernetes workloads in minikube",
                )
            ],
            kubernetes_context="minikube",
            cicd_provider="gitlab",
            cicd_project="acme/payments",
            pipeline_id=102,
        )

        self.assertEqual(state["intent"], "iac_or_cicd")
        self.assertIn(
            "CI/CD overview (gitlab 'acme/payments'): 1 failed.",
            state["system_instruction"],
        )
        self.assertTrue(
            any(s["title"] == "Pipeline #102" for s in state.get("sources", []))
        )
        mock_cicd.assert_awaited_once_with(
            provider="gitlab",
            project="acme/payments",
            pipeline_id=102,
            kubernetes_context="minikube",
        )

    @patch("app.agent.graph.repository_store.search")
    @patch("app.agent.graph.gather_cicd_evidence", new_callable=AsyncMock)
    async def test_langgraph_skips_unrelated_repo_rag_during_explicit_cicd_analysis(
        self, mock_cicd, mock_repo_search
    ):
        from dataclasses import dataclass

        @dataclass
        class FakeHit:
            repo_name: str = "devops-intelligence"
            file_path: str = "tests/chroma_test.py"
            file_type: str = "test"
            start_line: int = 1
            end_line: int = 10
            summary: str = "unrelated"
            content: str = "unrelated snippet"
            score: float = 0.85

        mock_cicd.return_value = (
            ["CI/CD overview (gitlab 'fdroid/fdroidclient'): 1 failed."],
            [{"kind": "cicd_pipeline", "title": "Pipeline #3137666921", "detail": "failed"}],
            ["Inspected gitlab CI/CD pipelines for 'fdroid/fdroidclient'"],
        )
        mock_repo_search.return_value = [FakeHit()]

        state = await prepare_chat_workflow(
            [ChatMessage(role="user", content="Analyze gitlab pipeline #3137666921 for fdroid/fdroidclient")],
            kubernetes_context="minikube",
            cicd_provider="gitlab",
            cicd_project="fdroid/fdroidclient",
            pipeline_id=3137666921,
        )

        self.assertNotIn("unrelated snippet", state["system_instruction"])
        self.assertFalse(any(s["kind"] == "repository_file" for s in state.get("sources", [])))


if __name__ == "__main__":
    unittest.main()
