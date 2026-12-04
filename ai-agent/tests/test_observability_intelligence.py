import unittest
from unittest.mock import AsyncMock, patch

from app.agent.graph import prepare_chat_workflow
from app.agent.tools import gather_observability_evidence
from app.schemas.ai import ChatMessage


class ObservabilityIntelligenceTests(unittest.IsolatedAsyncioTestCase):
    @patch("app.agent.tools.devops_engine_service")
    async def test_gather_observability_evidence_correlates_signals_and_redacts_secrets(
        self, mock_engine
    ):
        mock_engine.get_observability_overview = AsyncMock(
            return_value={
                "kubernetes_context": "prod-eu",
                "integrations": [
                    {"name": "Kubernetes Metrics", "configured": True, "reachable": True},
                    {"name": "Prometheus", "configured": True, "reachable": True},
                    {"name": "Loki", "configured": True, "reachable": True},
                    {"name": "Grafana", "configured": False, "reachable": False},
                    {"name": "OpenTelemetry", "configured": True, "reachable": True},
                ],
                "services": [
                    {
                        "service": "checkout-api",
                        "namespace": "checkout",
                        "status": "unhealthy",
                        "ready_replicas": 1,
                        "desired_replicas": 3,
                        "pod_restarts": 5,
                        "active_alerts": 1,
                        "log_errors": 3,
                        "error_traces": 2,
                        "avg_latency_ms": 512.4,
                        "signals": ["Ready replicas 1/3", "Alert HighErrorRate"],
                    }
                ],
                "alerts": [
                    {
                        "name": "HighErrorRate",
                        "state": "firing",
                        "severity": "critical",
                        "namespace": "checkout",
                        "service": "checkout-api",
                        "summary": "5xx elevated using token=supersecret123",
                    }
                ],
                "recent_error_logs": [
                    {
                        "timestamp": "2026-12-03T15:00:00Z",
                        "namespace": "checkout",
                        "service": "checkout-api",
                        "line": "ERROR upstream failure Authorization: Bearer topsecretjwt",
                    }
                ],
                "recent_traces": [
                    {
                        "trace_id": "trace-xyz",
                        "root_service": "checkout-api",
                        "root_operation": "POST /checkout",
                        "duration_ms": 620.0,
                        "has_error": True,
                        "span_count": 3,
                    }
                ],
                "dashboards": [],
            }
        )
        mock_engine.search_observability_traces = AsyncMock(
            return_value=[
                {
                    "trace_id": "trace-xyz",
                    "root_service": "checkout-api",
                    "root_operation": "POST /checkout",
                    "duration_ms": 620.0,
                    "has_error": True,
                    "span_count": 1,
                    "spans": [
                        {
                            "service_name": "postgres",
                            "operation_name": "SELECT orders",
                            "duration_ms": 590.0,
                            "status_code": "STATUS_CODE_ERROR",
                        }
                    ],
                }
            ]
        )

        notes, sources, steps = await gather_observability_evidence(
            kubernetes_context="prod-eu",
            namespace="checkout",
            service="checkout-api",
            trace_id="trace-xyz",
        )

        joined = "\n".join(notes)
        self.assertIn("checkout/checkout-api", joined)
        self.assertIn("HighErrorRate", joined)
        self.assertIn("SELECT orders", joined)
        self.assertNotIn("supersecret123", joined)
        self.assertNotIn("topsecretjwt", joined)
        self.assertTrue(any(s["kind"] == "prometheus_alerts" for s in sources))
        self.assertTrue(any(s["kind"] == "loki_logs" for s in sources))
        self.assertTrue(any(s["kind"] == "otel_traces" for s in sources))
        self.assertTrue(any("observability overview" in step for step in steps))

    @patch("app.agent.graph.gather_observability_evidence", new_callable=AsyncMock)
    async def test_langgraph_routes_observability_query_to_observability_evidence(
        self, mock_obs
    ):
        mock_obs.return_value = (
            ["Correlated service health summary:\n  - checkout/checkout-api status=unhealthy"],
            [{"kind": "observability_overview", "title": "Service Health", "detail": "2 active source(s)"}],
            ["Collected unified observability overview"],
        )

        state = await prepare_chat_workflow(
            [ChatMessage(role="user", content="Check Prometheus latency metrics and OTel traces for checkout-api")],
            kubernetes_context="prod-eu",
            namespace="checkout",
            observability_service="checkout-api",
        )

        self.assertEqual(state["intent"], "observability")
        self.assertIn("checkout/checkout-api status=unhealthy", state["system_instruction"])
        mock_obs.assert_awaited_once_with(
            kubernetes_context="prod-eu",
            namespace="checkout",
            service="checkout-api",
            trace_id=None,
        )


if __name__ == "__main__":
    unittest.main()
