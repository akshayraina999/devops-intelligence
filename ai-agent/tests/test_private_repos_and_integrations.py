from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.api.routes import integrations as integrations_route
from app.api.routes import repos as repos_route
from app.core.credentials import GitCredentialStore, normalize_base_url
from app.core.security import rate_limiter
from app.main import app
from app.rag.git_remote import (
    _format_git_failure,
    clone_or_refresh_remote_repo,
    infer_provider_and_base_url,
    is_remote_git_url,
    sanitize_git_url,
)
from app.rag.store import RepositoryVectorStore


class GitCredentialStoreTests(unittest.TestCase):
    def test_encrypt_decrypt_roundtrip_and_tamper_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "creds.db"
            store = GitCredentialStore(db_path=str(db_path), master_key="unit-test-master-key")
            raw_token = "github_pat_11ABCDEF_secret_9876"

            status = store.save_credential(
                provider="github",
                token=raw_token,
                base_url="https://github.com",
                label="work-org",
                account_login="octocat",
                scopes="actions:read",
            )
            self.assertTrue(status.configured)
            self.assertEqual(status.auth_source, "stored")
            self.assertEqual(status.token_last4, "9876")
            self.assertEqual(status.account_login, "octocat")

            # Plaintext token must never be stored directly in SQLite.
            raw_bytes = db_path.read_bytes()
            self.assertNotIn(raw_token.encode("utf-8"), raw_bytes)

            resolved, resolved_url = store.resolve_token("github", "https://github.com")
            self.assertEqual(resolved, raw_token)
            self.assertEqual(resolved_url, "https://github.com")

            # Tampering ciphertext fails HMAC verification.
            conn = sqlite3.connect(str(db_path))
            row = conn.execute("SELECT token_ciphertext FROM git_provider_credentials").fetchone()
            tampered = row[0][:-4] + "AAAA"
            conn.execute("UPDATE git_provider_credentials SET token_ciphertext = ?", (tampered,))
            conn.commit()
            conn.close()

            with self.assertRaises(ValueError):
                store._decrypt(tampered)

            with patch("app.core.credentials.settings.github_token", ""):
                tok_after, _ = store.resolve_token("github", "https://github.com")
                self.assertIsNone(tok_after)

            self.assertTrue(store.delete_credential("github", "https://github.com"))

    def test_env_fallback_when_no_stored_token(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = GitCredentialStore(db_path=str(Path(tmp) / "creds.db"), master_key="k")
            with (
                patch("app.core.credentials.settings.gitlab_token", "glpat-env-5678"),
                patch("app.core.credentials.settings.gitlab_base_url", "https://gitlab.example.com"),
            ):
                tok, resolved_url = store.resolve_token("gitlab")
                self.assertEqual(tok, "glpat-env-5678")
                self.assertEqual(resolved_url, "https://gitlab.example.com")
                statuses = {s.provider: s for s in store.list_statuses()}
                self.assertTrue(statuses["gitlab"].configured)
                self.assertEqual(statuses["gitlab"].auth_source, "env")
                self.assertEqual(statuses["gitlab"].base_url, "https://gitlab.example.com")


class GitIntegrationsApiTests(unittest.TestCase):
    def setUp(self):
        rate_limiter.reset()
        self.tmpdir = tempfile.TemporaryDirectory()
        self.orig_store = integrations_route.git_credential_store
        self.test_store = GitCredentialStore(
            db_path=str(Path(self.tmpdir.name) / "integrations.db"),
            master_key="api-test-key",
        )
        integrations_route.git_credential_store = self.test_store
        self.client = TestClient(app)

    def tearDown(self):
        integrations_route.git_credential_store = self.orig_store
        self.tmpdir.cleanup()
        rate_limiter.reset()

    def test_connect_list_and_disconnect_flow(self):
        secret_tok = "github_pat_secret_token_4321"
        with (
            patch(
                "app.api.routes.integrations.validate_provider_token",
                new=AsyncMock(return_value=("akshayraina", "metadata:read, actions:read")),
            ),
            patch(
                "app.api.routes.integrations.sync_credential_to_devops_engine",
                new=AsyncMock(),
            ) as mock_sync,
            patch(
                "app.api.routes.integrations.clear_credential_in_devops_engine",
                new=AsyncMock(),
            ) as mock_clear,
            patch(
                "app.api.routes.integrations.sync_all_stored_credentials",
                new=AsyncMock(),
            ),
        ):
            connect_res = self.client.post(
                "/api/v1/integrations/git",
                json={
                    "provider": "github",
                    "token": secret_tok,
                    "base_url": "https://github.com",
                    "label": "Personal Org",
                },
            )
            self.assertEqual(connect_res.status_code, 200)
            payload = connect_res.json()
            self.assertTrue(payload["configured"])
            self.assertEqual(payload["token_last4"], "4321")
            self.assertEqual(payload["account_login"], "akshayraina")
            self.assertNotIn(secret_tok, connect_res.text)
            mock_sync.assert_awaited_once_with("github", "https://github.com", secret_tok)

            list_res = self.client.get("/api/v1/integrations/git")
            self.assertEqual(list_res.status_code, 200)
            items = {i["provider"]: i for i in list_res.json()["items"]}
            self.assertTrue(items["github"]["configured"])
            self.assertEqual(items["github"]["token_last4"], "4321")
            self.assertNotIn(secret_tok, list_res.text)

            del_res = self.client.delete("/api/v1/integrations/git/github")
            self.assertEqual(del_res.status_code, 200)
            self.assertTrue(del_res.json()["disconnected"])
            mock_clear.assert_awaited_once()

    def test_validation_failure_and_rbac(self):
        with (
            patch(
                "app.api.routes.integrations.validate_provider_token",
                new=AsyncMock(side_effect=ValueError("GitHub rejected token (401 Unauthorized).")),
            ),
            patch("app.api.routes.integrations.sync_all_stored_credentials", new=AsyncMock()),
        ):
            res = self.client.post(
                "/api/v1/integrations/git",
                json={"provider": "github", "token": "bad_token_1234"},
            )
            self.assertEqual(res.status_code, 400)
            self.assertIn("401", res.json()["detail"])

        with (
            patch("app.core.security.settings.auth_enabled", True),
            patch("app.core.security.settings.auth_tokens", "view-tok:viewer,adm-tok:admin"),
            patch("app.api.routes.integrations.sync_all_stored_credentials", new=AsyncMock()),
        ):
            r_view = self.client.get(
                "/api/v1/integrations/git",
                headers={"Authorization": "Bearer view-tok"},
            )
            self.assertEqual(r_view.status_code, 200)

            r_forbidden = self.client.post(
                "/api/v1/integrations/git",
                headers={"Authorization": "Bearer view-tok"},
                json={"provider": "github", "token": "github_pat_1234", "validate_token": False},
            )
            self.assertEqual(r_forbidden.status_code, 403)


class RemoteGitCloneAndRepoStoreTests(unittest.TestCase):
    def test_url_helpers_and_failure_redaction(self):
        self.assertTrue(is_remote_git_url("https://github.com/org/private-repo.git"))
        self.assertTrue(is_remote_git_url("git@gitlab.com:group/app.git"))
        self.assertFalse(is_remote_git_url("/Users/dev/workspace/project"))

        sanitized = sanitize_git_url("https://x-access-token:ghp_secret999@github.com/org/repo.git")
        self.assertEqual(sanitized, "https://github.com/org/repo.git")
        self.assertNotIn("ghp_secret999", sanitized)

        provider, base_url, name = infer_provider_and_base_url("git@github.com:acme/payments.git")
        self.assertEqual((provider, normalize_base_url("github", base_url), name), ("github", "https://github.com", "payments"))

        msg_unauth = _format_git_failure("fatal: Authentication failed for 'https://github.com/acme/private.git/'", "github", False)
        self.assertIn("Settings → Integrations", msg_unauth)

    def test_clone_uses_askpass_without_leaking_token_and_ingests_repo(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cred_store = GitCredentialStore(db_path=str(tmp_path / "creds.db"), master_key="k")
            secret_tok = "github_pat_clone_secret_7788"
            cred_store.save_credential(provider="github", token=secret_tok, base_url="https://github.com")

            captured_env = {}
            captured_cmd = []

            def fake_subprocess_run(cmd, env=None, capture_output=True, text=True, timeout=90, check=False):
                captured_cmd.append(cmd)
                captured_env.update(env or {})
                target_dir = Path(cmd[-1])
                target_dir.mkdir(parents=True, exist_ok=True)
                (target_dir / "Dockerfile").write_text("FROM python:3.12-slim\n", encoding="utf-8")

                class Result:
                    returncode = 0
                    stderr = ""
                    stdout = ""

                return Result()

            with patch("app.rag.git_remote.subprocess.run", side_effect=fake_subprocess_run):
                clone_dir = clone_or_refresh_remote_repo(
                    "https://user:leaked@github.com/acme/private-app.git",
                    tmp_path / "repos" / "private-app",
                    branch="main",
                    credential_store=cred_store,
                )

            self.assertTrue((clone_dir / "Dockerfile").exists())
            self.assertEqual(captured_env.get("GIT_TERMINAL_PROMPT"), "0")
            self.assertEqual(captured_env.get("DEVOPS_GIT_USERNAME"), "x-access-token")
            self.assertEqual(captured_env.get("DEVOPS_GIT_TOKEN"), secret_tok)
            self.assertTrue(captured_env.get("GIT_ASKPASS", "").endswith("git_askpass.sh"))
            # Secret token must never appear in CLI arguments.
            joined_cmd = " ".join(captured_cmd[0])
            self.assertNotIn(secret_tok, joined_cmd)
            self.assertNotIn("leaked", joined_cmd)
            self.assertIn("--branch", captured_cmd[0])
            self.assertIn("main", captured_cmd[0])

            # Full RepositoryVectorStore ingest + metadata hygiene + cleanup verification.
            store = RepositoryVectorStore(
                persist_dir=tmp_path / "chroma",
                repos_dir=tmp_path / "managed-repos",
                credential_store=cred_store,
            )
            with patch("app.rag.git_remote.subprocess.run", side_effect=fake_subprocess_run):
                record = store.ingest_repository(
                    "https://user:leaked@github.com/acme/private-app.git",
                    name="private-app",
                    branch="main",
                )

            self.assertTrue(record.is_remote)
            self.assertEqual(record.source_url, "https://github.com/acme/private-app.git")
            self.assertNotIn("leaked", record.source_url or "")
            self.assertEqual(record.file_count, 1)
            local_clone = Path(record.local_clone_path or "")
            self.assertTrue(local_clone.exists())

            client = TestClient(app)
            with patch("app.api.routes.repos.repository_store", store):
                list_res = client.get("/api/v1/repos")
                self.assertEqual(list_res.status_code, 200)
                self.assertTrue(list_res.json()[0]["is_remote"])
                self.assertEqual(
                    list_res.json()[0]["source_url"],
                    "https://github.com/acme/private-app.git",
                )

                del_res = client.delete(f"/api/v1/repos/{record.repo_id}")
                self.assertEqual(del_res.status_code, 200)
                self.assertFalse(local_clone.exists())


if __name__ == "__main__":
    unittest.main()
