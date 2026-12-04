import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.api.routes import incidents as incidents_route
from app.core.security import parse_auth_tokens, rate_limiter
from app.incidents.store import IncidentStore
from app.main import app


class SecurityAndRbacTests(unittest.TestCase):
    def setUp(self):
        rate_limiter.reset()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.orig_incident_store = incidents_route.incident_store
        incidents_route.incident_store = IncidentStore(
            str(Path(self.tmpdir.name) / "security-incidents.db")
        )
        self.client = TestClient(app)

    def tearDown(self):
        incidents_route.incident_store = self.orig_incident_store
        self.tmpdir.cleanup()
        rate_limiter.reset()

    def test_parse_auth_tokens(self):
        parsed = parse_auth_tokens("tok-a:admin, tok-b:operator, tok-c:viewer")
        self.assertEqual(
            parsed,
            [("tok-a", "admin"), ("tok-b", "operator"), ("tok-c", "viewer")],
        )

    def test_security_headers_and_readyz_and_status(self):
        resp = self.client.get("/readyz")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(resp.headers.get("X-Frame-Options"), "DENY")

        status_resp = self.client.get("/api/v1/security/status")
        self.assertEqual(status_resp.status_code, 200)
        self.assertTrue(status_resp.json()["secret_redaction_active"])

    def test_rbac_enforcement_when_auth_enabled(self):
        with (
            patch("app.core.security.settings.auth_enabled", True),
            patch(
                "app.core.security.settings.auth_tokens",
                "view-tok:viewer,op-tok:operator,adm-tok:admin",
            ),
        ):
            # Missing bearer token -> 401
            r = self.client.get("/api/v1/incidents")
            self.assertEqual(r.status_code, 401)

            # Viewer can read incidents, cannot view admin audit log or propose remediation
            r_view = self.client.get(
                "/api/v1/incidents",
                headers={"Authorization": "Bearer view-tok"},
            )
            self.assertEqual(r_view.status_code, 200)

            r_audit_denied = self.client.get(
                "/api/v1/audit",
                headers={"Authorization": "Bearer view-tok"},
            )
            self.assertEqual(r_audit_denied.status_code, 403)

            # Operator can create incident, cannot access admin /audit
            r_op_inc = self.client.post(
                "/api/v1/incidents",
                headers={"Authorization": "Bearer op-tok"},
                json={
                    "title": "Latency alert",
                    "summary": "High latency observed",
                    "severity": "medium",
                    "service": "gateway",
                    "namespace": "prod",
                },
            )
            self.assertEqual(r_op_inc.status_code, 201)

            r_op_audit = self.client.get(
                "/api/v1/audit",
                headers={"Authorization": "Bearer op-tok"},
            )
            self.assertEqual(r_op_audit.status_code, 403)

            # Admin can read /audit
            r_adm = self.client.get(
                "/api/v1/audit",
                headers={"Authorization": "Bearer adm-tok"},
            )
            self.assertEqual(r_adm.status_code, 200)

    def test_rate_limiting_returns_429_when_exceeded(self):
        with patch("app.core.security.settings.rate_limit_rpm", 2):
            self.assertEqual(self.client.get("/api/v1/security/status").status_code, 200)
            self.assertEqual(self.client.get("/api/v1/security/status").status_code, 200)
            limited = self.client.get("/api/v1/security/status")
            self.assertEqual(limited.status_code, 429)
            self.assertEqual(limited.headers.get("Retry-After"), "60")


if __name__ == "__main__":
    unittest.main()
