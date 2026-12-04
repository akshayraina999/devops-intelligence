import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.agent.graph import prepare_chat_workflow
from app.api.routes import incidents as incidents_route
from app.incidents.correlator import collect_and_group_incidents, normalize_service_name
from app.incidents.store import IncidentStore
from app.main import app
from app.schemas.ai import ChatMessage


class IncidentCorrelatorAndStoreTests(unittest.IsolatedAsyncioTestCase):
    def test_normalize_service_name_strips_pod_hashes(self):
        self.assertEqual(
            normalize_service_name("payments-api-7b9d8f4c6d-xyz12"),
            "payments-api",
        )
        self.assertEqual(normalize_service_name("postgres-0"), "postgres")

    @patch("app.incidents.correlator.devops_engine_service")
    async def test_correlates_multi_signal_failures_into_one_incident_and_persists_history(
        self, mock_engine
    ):
        mock_engine.get_cluster_statuses = AsyncMock(
            return_value={"current_context": "minikube"}
        )
        mock_engine.list_pods = AsyncMock(
            return_value=[
                {
                    "name": "payments-api-7b9d8f4c6d-xyz12",
                    "namespace": "payments",
                    "phase": "Running",
                    "ready_containers": 0,
                    "total_containers": 1,
                    "restarts": 5,
                    "reason": "CrashLoopBackOff",
                    "issues": ["Container api waiting: CrashLoopBackOff"],
                }
            ]
        )
        mock_engine.get_pod_detail = AsyncMock(
            return_value={
                "containers": [
                    {
                        "name": "api",
                        "state": "waiting",
                        "state_reason": "CrashLoopBackOff",
                        "last_termination_reason": "OOMKilled",
                        "exit_code": 137,
                        "restart_count": 5,
                    }
                ]
            }
        )
        mock_engine.list_workloads = AsyncMock(
            return_value=[
                {
                    "kind": "Deployment",
                    "name": "payments-api",
                    "namespace": "payments",
                    "status": "Degraded",
                    "ready_replicas": 0,
                    "desired_replicas": 2,
                    "issues": ["Ready replicas 0/2"],
                }
            ]
        )
        mock_engine.list_events = AsyncMock(
            return_value=[
                {
                    "namespace": "payments",
                    "type": "Warning",
                    "reason": "BackOff",
                    "message": "Back-off restarting failed container token=secret123",
                    "object_kind": "Pod",
                    "object_name": "payments-api-7b9d8f4c6d-xyz12",
                    "count": 5,
                }
            ]
        )
        mock_engine.get_observability_overview = AsyncMock(
            return_value={
                "alerts": [
                    {
                        "name": "HighErrorRate",
                        "state": "firing",
                        "severity": "critical",
                        "namespace": "payments",
                        "service": "payments-api",
                        "summary": "5xx error rate > 5%",
                    }
                ],
                "recent_error_logs": [
                    {
                        "namespace": "payments",
                        "service": "payments-api",
                        "level": "fatal",
                        "line": "Out of memory processing request Authorization: Bearer jwtsecret",
                    }
                ],
                "recent_traces": [
                    {
                        "trace_id": "tr-999",
                        "root_service": "payments-api",
                        "root_operation": "POST /charge",
                        "duration_ms": 480.0,
                        "has_error": True,
                    }
                ],
            }
        )
        mock_engine.get_cicd_config = AsyncMock(
            return_value={"gitlab_default_project": "acme/payments-api"}
        )
        mock_engine.get_cicd_insights = AsyncMock(
            return_value={
                "total_pipelines": 3,
                "failed_pipelines": 1,
                "recent_pipelines": [
                    {"id": 102, "status": "failed", "ref": "main", "sha": "abc123456"}
                ],
            }
        )

        ctx, candidates, warnings = await collect_and_group_incidents()
        self.assertEqual(ctx, "minikube")
        self.assertEqual(warnings, [])
        # Both K8s (payments/payments-api), alerts, logs, and CI/CD merge cleanly;
        # OTel trace without namespace lands in default/payments-api unless scoped.
        payments_group = next(
            (c for c in candidates if c.group_key == "payments/payments-api"), None
        )
        self.assertIsNotNone(payments_group)
        assert payments_group is not None
        self.assertEqual(payments_group.severity, "critical")
        self.assertIn("kubernetes", payments_group.source_types)
        self.assertIn("observability", payments_group.source_types)
        self.assertIn("cicd", payments_group.source_types)
        joined_ev = " ".join(e.detail for e in payments_group.evidence)
        self.assertNotIn("secret123", joined_ev)
        self.assertNotIn("jwtsecret", joined_ev)
        self.assertTrue(
            any("OOMKilled" in h["title"] for h in payments_group.hypotheses)
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "incidents.db"
            store = IncidentStore(str(db_path))

            created, updated, reopened = store.sync_detected_incidents([payments_group])
            self.assertEqual((created, updated, reopened), (1, 0, 0))

            stats, items = store.list_incidents()
            self.assertEqual(stats.open_count, 1)
            inc_id = items[0].id

            store.update_status(inc_id, status="resolved", note="Rolled back release")
            resolved = store.get_incident(inc_id)
            assert resolved is not None
            self.assertEqual(resolved.status, "resolved")
            self.assertIsNotNone(resolved.resolved_at)

            # Re-sync same failure -> automatically reopens incident
            c2, u2, r2 = store.sync_detected_incidents([payments_group])
            self.assertEqual((c2, u2, r2), (0, 0, 1))
            reopened_rec = store.get_incident(inc_id)
            assert reopened_rec is not None
            self.assertEqual(reopened_rec.status, "open")
            self.assertEqual(reopened_rec.occurrence_count, 2)
            self.assertTrue(
                any(ev.event_type == "reopened" for ev in reopened_rec.timeline)
            )


class IncidentApiRoutesTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.test_store = IncidentStore(str(Path(self.tmpdir.name) / "api.db"))
        self.orig_route_store = incidents_route.incident_store
        incidents_route.incident_store = self.test_store
        self.client = TestClient(app)

    def tearDown(self):
        incidents_route.incident_store = self.orig_route_store
        self.tmpdir.cleanup()

    @patch("app.api.routes.incidents.ollama_service.chat", new_callable=AsyncMock)
    def test_incident_lifecycle_notes_and_ai_hypothesis_endpoints(self, mock_chat):
        mock_chat.return_value = {
            "message": {
                "content": json.dumps(
                    {
                        "title": "Redis pool exhaustion causing 500s",
                        "confidence": "high",
                        "reasoning": "Observed connection timeout errors and high latency.",
                        "supporting_evidence": ["[observability] Redis timeout"],
                        "recommended_checks": ["kubectl get pods -n prod"],
                    }
                )
            }
        }

        create_resp = self.client.post(
            "/api/v1/incidents",
            json={
                "title": "Checkout 500 spike",
                "summary": "High 5xx rate in prod checkout",
                "severity": "critical",
                "service": "checkout-api",
                "namespace": "prod",
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        inc_id = create_resp.json()["id"]

        note_resp = self.client.post(
            f"/api/v1/incidents/{inc_id}/notes",
            json={"note": "Verified elevated latency in Grafana"},
        )
        self.assertEqual(note_resp.status_code, 200)
        self.assertTrue(
            any(e["event_type"] == "note" for e in note_resp.json()["timeline"])
        )

        status_resp = self.client.patch(
            f"/api/v1/incidents/{inc_id}/status",
            json={"status": "investigating", "note": "On-call reviewing"},
        )
        self.assertEqual(status_resp.status_code, 200)
        self.assertEqual(status_resp.json()["status"], "investigating")

        with patch(
            "app.api.routes.incidents.prepare_chat_workflow", new_callable=AsyncMock
        ) as mock_prep:
            mock_prep.return_value = {"system_instruction": "test-system"}
            hyp_resp = self.client.post(f"/api/v1/incidents/{inc_id}/hypothesize")
            self.assertEqual(hyp_resp.status_code, 200)
            body = hyp_resp.json()
            self.assertEqual(
                body["generated_hypothesis"]["title"],
                "Redis pool exhaustion causing 500s",
            )
            self.assertEqual(body["generated_hypothesis"]["generated_by"], "ai_agent")


class IncidentLangGraphTests(unittest.IsolatedAsyncioTestCase):
    async def test_langgraph_loads_explicit_incident_evidence(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            store = IncidentStore(str(Path(tmpdir) / "lg.db"))
            from app.schemas.incident import IncidentCreateRequest

            created = store.create_manual_incident(
                IncidentCreateRequest(
                    title="Auth DB deadlock",
                    summary="Deadlocks detected in prod/auth-service",
                    severity="high",
                    service="auth-service",
                    namespace="prod",
                )
            )
            with patch("app.incidents.store.incident_store", store):
                state = await prepare_chat_workflow(
                    [ChatMessage(role="user", content="Investigate this incident")],
                    incident_id=created.id,
                )
                self.assertIn("Auth DB deadlock", state["system_instruction"])
                self.assertTrue(
                    any(s["kind"] == "incident_record" for s in state["sources"])
                )


if __name__ == "__main__":
    unittest.main()
