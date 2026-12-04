import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent.tools import (
    _correlate_pod_signals,
    gather_kubernetes_evidence,
    redact_sensitive_text,
)
from app.services.devops_engine import DevOpsEngineService, _encode_segment


class DevOpsEngineClientTests(unittest.IsolatedAsyncioTestCase):
    def test_encode_segment_rejects_traversal(self):
        with self.assertRaises(ValueError):
            _encode_segment("../kube-system", "namespace")
        with self.assertRaises(ValueError):
            _encode_segment("", "context")
        self.assertEqual(_encode_segment("my ctx", "context"), "my%20ctx")

    async def test_client_calls_expected_read_only_paths(self):
        service = DevOpsEngineService()
        with patch.object(service, "_get", new_callable=AsyncMock) as mock_get:
            mock_get.return_value = {"status": "healthy"}
            await service.check_health()
            mock_get.assert_awaited_with("/health")

            mock_get.return_value = []
            await service.list_pods("minikube", namespace="payments")
            mock_get.assert_awaited_with(
                "/api/v1/clusters/minikube/pods",
                params={"namespace": "payments"},
            )

            await service.get_pod_detail("minikube", "payments", "api-1")
            mock_get.assert_awaited_with(
                "/api/v1/clusters/minikube/namespaces/payments/pods/api-1"
            )

            await service.get_pod_logs(
                "minikube",
                "payments",
                "api-1",
                container="api",
                tail_lines=50,
                previous=True,
            )
            mock_get.assert_awaited_with(
                "/api/v1/clusters/minikube/namespaces/payments/pods/api-1/logs",
                params={
                    "tail_lines": 50,
                    "previous": True,
                    "timestamps": False,
                    "container": "api",
                },
            )

            mock_get.return_value = {"nodes": [], "edges": []}
            await service.get_topology("minikube", namespace="kubemind")
            mock_get.assert_awaited_with(
                "/api/v1/clusters/minikube/topology",
                params={"namespace": "kubemind"},
            )

            mock_get.return_value = {"items": [{"trace_id": "t-1"}]}
            traces = await service.search_observability_traces(
                service="payments", limit=5, since_minutes=30
            )
            self.assertEqual(traces, [{"trace_id": "t-1"}])
            mock_get.assert_awaited_with(
                "/api/v1/observability/traces",
                params={"limit": 5, "since_minutes": 30, "service": "payments"},
            )


class TroubleshootingCorrelationTests(unittest.TestCase):
    def test_redact_sensitive_text_masks_tokens_and_passwords(self):
        raw = (
            "Authorization: Bearer super-secret-jwt\n"
            "DB_PASSWORD=mysecretpass\n"
            "api_token: tok_12345"
        )
        redacted = redact_sensitive_text(raw)
        self.assertNotIn("super-secret-jwt", redacted)
        self.assertNotIn("mysecretpass", redacted)
        self.assertNotIn("tok_12345", redacted)
        self.assertIn("[REDACTED]", redacted)

    def test_correlate_pod_signals_detects_oom_and_probe_events(self):
        detail = {
            "containers": [
                {
                    "name": "api",
                    "state": "waiting",
                    "restart_count": 5,
                    "state_reason": "CrashLoopBackOff",
                    "last_termination_reason": "OOMKilled",
                    "last_termination_exit_code": 137,
                    "memory_limit": "256Mi",
                }
            ],
            "conditions": [
                {
                    "type": "ContainersReady",
                    "status": "False",
                    "reason": "ContainersNotReady",
                    "message": "containers with unready status: [api]",
                }
            ],
            "events": [
                {
                    "type": "Warning",
                    "reason": "Unhealthy",
                    "message": "Readiness probe failed: HTTP 500",
                }
            ],
        }

        correlations = _correlate_pod_signals(detail)
        joined = "\n".join(correlations)
        self.assertIn("OOMKilled / exit code 137", joined)
        self.assertIn("memory_limit=256Mi", joined)
        self.assertIn("ContainersReady=False", joined)
        self.assertIn("Readiness probe failed", joined)


class GatherKubernetesEvidenceTests(unittest.IsolatedAsyncioTestCase):
    @patch("app.agent.tools.devops_engine_service")
    async def test_handles_unreachable_devops_engine_gracefully(self, mock_engine):
        mock_engine.get_cluster_statuses = AsyncMock(
            side_effect=httpx.ConnectError("Connection refused")
        )

        notes, sources, steps = await gather_kubernetes_evidence(
            kubernetes_context="minikube",
            query="Why is my pod failing?",
            deep_troubleshoot=True,
        )

        self.assertEqual(sources, [])
        self.assertEqual(steps, [])
        self.assertTrue(any("could not be reached" in note for note in notes))
        self.assertTrue(any("do not fabricate" in note for note in notes))

    @patch("app.agent.tools.devops_engine_service")
    async def test_deep_troubleshoot_collects_unhealthy_pod_detail_and_redacted_logs(
        self, mock_engine
    ):
        mock_engine.get_cluster_statuses = AsyncMock(
            return_value={
                "current_context": "minikube",
                "clusters": [
                    {
                        "context": "minikube",
                        "connected": True,
                        "status": "degraded",
                        "kubernetes_version": "v1.35.1",
                        "node_count": 1,
                        "ready_nodes": 1,
                        "pod_count": 2,
                        "running_pods": 1,
                        "unhealthy_pods": 1,
                        "restart_count": 4,
                    }
                ],
            }
        )
        mock_engine.list_nodes = AsyncMock(
            return_value=[
                {
                    "name": "minikube",
                    "status": "Ready",
                    "roles": ["control-plane"],
                    "version": "v1.35.1",
                }
            ]
        )
        mock_engine.list_pods = AsyncMock(
            return_value=[
                {
                    "name": "coredns-1",
                    "namespace": "kube-system",
                    "phase": "Running",
                    "ready_containers": 1,
                    "total_containers": 1,
                    "restarts": 0,
                },
                {
                    "name": "payments-api",
                    "namespace": "default",
                    "phase": "Running",
                    "ready_containers": 0,
                    "total_containers": 1,
                    "restarts": 4,
                    "issues": ["api: CrashLoopBackOff"],
                },
            ]
        )
        mock_engine.list_events = AsyncMock(
            return_value=[
                {
                    "namespace": "default",
                    "type": "Warning",
                    "reason": "BackOff",
                    "message": "Back-off restarting failed container",
                    "object_kind": "Pod",
                    "object_name": "payments-api",
                    "count": 4,
                }
            ]
        )
        mock_engine.get_pod_detail = AsyncMock(
            return_value={
                "name": "payments-api",
                "namespace": "default",
                "phase": "Running",
                "node_name": "minikube",
                "ready_containers": 0,
                "total_containers": 1,
                "restarts": 4,
                "containers": [
                    {
                        "name": "api",
                        "state": "waiting",
                        "ready": False,
                        "restart_count": 4,
                        "state_reason": "CrashLoopBackOff",
                        "last_termination_reason": "OOMKilled",
                        "last_termination_exit_code": 137,
                    }
                ],
                "events": [
                    {
                        "namespace": "default",
                        "type": "Warning",
                        "reason": "BackOff",
                        "message": "Back-off restarting failed container",
                        "object_kind": "Pod",
                        "object_name": "payments-api",
                        "count": 4,
                    }
                ],
            }
        )
        mock_engine.get_pod_logs = AsyncMock(
            side_effect=[
                {
                    "container": "api",
                    "previous": True,
                    "line_count": 2,
                    "logs": "fatal: out of memory\nAuthorization: Bearer topsecret",
                },
                {
                    "container": "api",
                    "previous": False,
                    "line_count": 1,
                    "logs": "starting server...",
                },
            ]
        )

        notes, sources, steps = await gather_kubernetes_evidence(
            query="Why is my application pod failing?",
            deep_troubleshoot=True,
        )

        combined = "\n".join(notes)
        self.assertIn("payments-api", combined)
        self.assertIn("OOMKilled / exit code 137", combined)
        self.assertIn("fatal: out of memory", combined)
        self.assertNotIn("topsecret", combined)
        self.assertIn("[REDACTED]", combined)
        self.assertTrue(
            any(s["kind"] == "kubernetes_pod_logs" for s in sources)
        )
        self.assertTrue(
            any("Retrieved previous (2 lines)" in step for step in steps)
        )


if __name__ == "__main__":
    unittest.main()
