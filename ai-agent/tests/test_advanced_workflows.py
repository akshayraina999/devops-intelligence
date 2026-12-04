import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.advanced import engine as advanced_engine
from app.advanced.remediation import build_remediation_plan
from app.advanced.store import GovernanceStore
from app.api.routes import advanced as advanced_route
from app.incidents.store import IncidentStore
from app.main import app
from app.schemas.advanced import WorkflowRunRequest
from app.schemas.incident import IncidentCreateRequest


class RemediationAllowlistTests(unittest.TestCase):
    def test_build_remediation_plan_allows_valid_targets_and_rejects_injection(self):
        argv, preview, rollback, risk = build_remediation_plan(
            action_type="rollout_restart_deployment",
            target_name="payments-api",
            namespace="prod",
            kubernetes_context="minikube",
        )
        self.assertEqual(
            argv,
            [
                "kubectl",
                "--context",
                "minikube",
                "rollout",
                "restart",
                "deployment/payments-api",
                "-n",
                "prod",
            ],
        )
        self.assertIn("rollout undo", rollback)
        self.assertEqual(risk, "medium")

        with self.assertRaises(ValueError):
            build_remediation_plan(
                action_type="rollout_restart_deployment",
                target_name="api; rm -rf /",
                namespace="prod",
                kubernetes_context="minikube",
            )


class MultiStepWorkflowAndGovernanceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.gov_store = GovernanceStore(str(Path(self.tmpdir.name) / "gov.db"))
        self.inc_store = IncidentStore(str(Path(self.tmpdir.name) / "inc.db"))
        self.orig_eng_gov = advanced_engine.governance_store
        self.orig_eng_inc = advanced_engine.incident_store
        self.orig_route_gov = advanced_route.governance_store
        advanced_engine.governance_store = self.gov_store
        advanced_engine.incident_store = self.inc_store
        advanced_route.governance_store = self.gov_store

    async def asyncTearDown(self):
        advanced_engine.governance_store = self.orig_eng_gov
        advanced_engine.incident_store = self.orig_eng_inc
        advanced_route.governance_store = self.orig_route_gov
        self.tmpdir.cleanup()

    @patch("app.advanced.engine.ollama_service.chat", new_callable=AsyncMock)
    @patch("app.advanced.engine.devops_engine_service")
    async def test_multistep_workflow_maps_dependencies_history_and_proposes_remediation(
        self, mock_engine, mock_chat
    ):
        self.inc_store.create_manual_incident(
            IncidentCreateRequest(
                title="Prior payments OOM",
                summary="Previous memory spike",
                severity="critical",
                service="payments-api",
                namespace="payments",
            )
        )

        mock_engine.list_pods = AsyncMock(
            return_value=[
                {
                    "name": "payments-api-7b9d-xyz",
                    "namespace": "payments",
                    "phase": "Running",
                    "ready_containers": 0,
                    "total_containers": 1,
                    "restarts": 4,
                    "issues": ["CrashLoopBackOff"],
                }
            ]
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
                }
            ]
        )
        mock_engine.get_topology = AsyncMock(
            return_value={
                "nodes": [
                    {
                        "id": "Service:payments/gateway",
                        "kind": "Service",
                        "name": "gateway",
                        "namespace": "payments",
                    },
                    {
                        "id": "Deployment:payments/payments-api",
                        "kind": "Deployment",
                        "name": "payments-api",
                        "namespace": "payments",
                    },
                ],
                "edges": [
                    {
                        "source": "Service:payments/gateway",
                        "target": "Deployment:payments/payments-api",
                        "relation": "routes_to",
                    }
                ],
            }
        )
        mock_engine.search_observability_traces = AsyncMock(
            return_value=[
                {
                    "trace_id": "tr-1",
                    "has_error": True,
                    "spans": [
                        {
                            "span_id": "s1",
                            "service_name": "gateway",
                            "operation_name": "HTTP POST",
                        },
                        {
                            "span_id": "s2",
                            "parent_span_id": "s1",
                            "service_name": "payments-api",
                            "operation_name": "charge",
                        },
                    ],
                }
            ]
        )
        mock_chat.return_value = {
            "message": {"content": "Verified payments-api CrashLoop affecting gateway."}
        }

        run = await advanced_engine.run_multistep_investigation(
            WorkflowRunRequest(
                goal="Investigate payments-api outage and blast radius",
                kubernetes_context="minikube",
                namespace="payments",
                service="payments-api",
                create_remediation_proposals=True,
            )
        )

        self.assertEqual([s.step for s in run.steps], [
            "discover_scope",
            "map_dependencies",
            "compare_history",
            "synthesize_plan",
        ])
        self.assertTrue(run.used_llm)
        self.assertTrue(any("otel_trace_calls" in b for b in run.blast_radius))
        self.assertEqual(len(run.proposed_remediation_ids), 2)

        total_audit, audits = self.gov_store.list_audit_logs()
        self.assertGreaterEqual(total_audit, 3)
        self.assertEqual(audits[0].action, "workflow.investigate.completed")

    def test_remediation_requires_human_approval_before_execution_and_logs_audit(self):
        client = TestClient(app)

        prop_resp = client.post(
            "/api/v1/remediations",
            json={
                "action_type": "scale_deployment",
                "target_name": "payments-api",
                "namespace": "payments",
                "kubernetes_context": "minikube",
                "replicas": 3,
                "reason": "Handle traffic surge",
                "proposed_by": "sre-alice",
            },
        )
        self.assertEqual(prop_resp.status_code, 201)
        rem_id = prop_resp.json()["id"]
        self.assertEqual(prop_resp.json()["status"], "pending_approval")

        # Execute before approval -> 403 Forbidden
        denied_resp = client.post(
            f"/api/v1/remediations/{rem_id}/execute",
            json={"dry_run": True, "executor": "sre-alice"},
        )
        self.assertEqual(denied_resp.status_code, 403)

        # Human approves
        app_resp = client.post(
            f"/api/v1/remediations/{rem_id}/decision",
            json={"decision": "approve", "reviewer": "lead-bob", "comment": "Approved scale-out"},
        )
        self.assertEqual(app_resp.status_code, 200)
        self.assertEqual(app_resp.json()["status"], "approved")

        # Live execution still gated by server flag REMEDIATION_EXECUTION_ENABLED=false
        live_blocked = client.post(
            f"/api/v1/remediations/{rem_id}/execute",
            json={"dry_run": False, "executor": "lead-bob"},
        )
        self.assertEqual(live_blocked.status_code, 403)

        # Dry-run execution succeeds cleanly after approval
        exec_resp = client.post(
            f"/api/v1/remediations/{rem_id}/execute",
            json={"dry_run": True, "executor": "lead-bob"},
        )
        self.assertEqual(exec_resp.status_code, 200)
        self.assertEqual(exec_resp.json()["execution_mode"], "dry_run")

        audit_resp = client.get("/api/v1/audit")
        self.assertEqual(audit_resp.status_code, 200)
        actions = [a["action"] for a in audit_resp.json()["items"]]
        self.assertIn("remediation.execute.denied", actions)
        self.assertIn("remediation.approved", actions)
        self.assertIn("remediation.execute.blocked", actions)
        self.assertIn("remediation.executed.dry_run", actions)


if __name__ == "__main__":
    unittest.main()
