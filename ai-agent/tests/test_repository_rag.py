from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.agent.graph import prepare_chat_workflow
from app.main import app
from app.rag.parser import classify_and_parse_file, scan_and_parse_repository
from app.rag.store import RepositoryVectorStore
from app.schemas.ai import ChatMessage


def _write_sample_repo(root: Path) -> None:
    (root / "Dockerfile").write_text(
        "FROM python:3.12-slim\nEXPOSE 8000\nENV APP_ENV=production\nCMD [\"uvicorn\", \"app.main:app\"]\n",
        encoding="utf-8",
    )
    (root / "infra").mkdir(parents=True, exist_ok=True)
    (root / "infra" / "main.tf").write_text(
        'provider "aws" {\n  region = "us-east-1"\n}\n\nresource "aws_eks_cluster" "main" {\n  name = "devops-cluster"\n}\n',
        encoding="utf-8",
    )
    (root / "k8s").mkdir(parents=True, exist_ok=True)
    (root / "k8s" / "deployment.yaml").write_text(
        "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: payments-api\nspec:\n  replicas: 3\n  template:\n    spec:\n      containers:\n        - name: api\n          image: ghcr.io/acme/payments:1.2.0\n",
        encoding="utf-8",
    )
    (root / "k8s" / "db-secret.yaml").write_text(
        "apiVersion: v1\nkind: Secret\nmetadata:\n  name: db-creds\ndata:\n  password: c3VwZXJzZWNyZXQ=\n",
        encoding="utf-8",
    )
    (root / "charts" / "api" / "templates").mkdir(parents=True, exist_ok=True)
    (root / "charts" / "api" / "Chart.yaml").write_text(
        "apiVersion: v2\nname: payments-chart\nversion: 0.4.0\nappVersion: 1.2.0\n",
        encoding="utf-8",
    )
    (root / "charts" / "api" / "values.yaml").write_text(
        "replicaCount: 2\nimage:\n  repository: ghcr.io/acme/payments\n",
        encoding="utf-8",
    )
    (root / "charts" / "api" / "templates" / "service.yaml").write_text(
        "apiVersion: v1\nkind: Service\nmetadata:\n  name: {{ include \"payments.fullname\" . }}\n",
        encoding="utf-8",
    )
    # Files that must never be indexed:
    (root / ".env").write_text("SECRET_TOKEN=must_not_be_indexed\n", encoding="utf-8")
    (root / "private.pem").write_text("PRIVATE KEY CONTENT\n", encoding="utf-8")
    (root / "terraform.tfstate").write_text('{"resources": []}\n', encoding="utf-8")


class RepositoryParserTests(unittest.TestCase):
    def test_parsers_classify_infra_and_redact_k8s_secrets(self):
        ftype, summary, _, _ = classify_and_parse_file(
            "Dockerfile",
            "FROM python:3.12-slim\nEXPOSE 8000\n",
        )
        self.assertEqual(ftype, "dockerfile")
        self.assertIn("python:3.12-slim", summary)

        ftype, summary, _, _ = classify_and_parse_file(
            "infra/main.tf",
            'resource "aws_eks_cluster" "main" {\n  name = "test"\n}\n',
        )
        self.assertEqual(ftype, "terraform")
        self.assertIn("resource:aws_eks_cluster.main", summary)

        ftype, summary, _, _ = classify_and_parse_file(
            "charts/api/Chart.yaml",
            "apiVersion: v2\nname: payments-chart\nversion: 0.4.0\n",
        )
        self.assertEqual(ftype, "helm")
        self.assertIn("payments-chart", summary)

        ftype, summary, safe_content, _ = classify_and_parse_file(
            "k8s/db-secret.yaml",
            "apiVersion: v1\nkind: Secret\nmetadata:\n  name: db-creds\ndata:\n  password: c3VwZXJzZWNyZXQ=\n",
        )
        self.assertEqual(ftype, "kubernetes")
        self.assertNotIn("c3VwZXJzZWNyZXQ=", safe_content)
        self.assertIn("[REDACTED]", safe_content)

    def test_scan_excludes_sensitive_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo_root = Path(tmp) / "sample-repo"
            repo_root.mkdir()
            _write_sample_repo(repo_root)

            parsed, type_counts = scan_and_parse_repository("sample", repo_root)
            paths = {pf.relative_path for pf in parsed}

            self.assertIn("Dockerfile", paths)
            self.assertIn("infra/main.tf", paths)
            self.assertIn("k8s/deployment.yaml", paths)
            self.assertIn("charts/api/Chart.yaml", paths)
            self.assertNotIn(".env", paths)
            self.assertNotIn("private.pem", paths)
            self.assertNotIn("terraform.tfstate", paths)
            self.assertEqual(type_counts["dockerfile"], 1)
            self.assertEqual(type_counts["terraform"], 1)
            self.assertEqual(type_counts["helm"], 3)


class RepositoryVectorStoreAndApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_chromadb_ingest_search_and_langgraph_rag(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            repo_dir = tmp_path / "infra-repo"
            repo_dir.mkdir()
            _write_sample_repo(repo_dir)

            store = RepositoryVectorStore(persist_dir=tmp_path / "chroma")
            record = store.ingest_repository(str(repo_dir), name="infra-repo")

            self.assertGreaterEqual(record.file_count, 6)
            self.assertGreaterEqual(record.chunk_count, 6)

            hits = store.search("aws_eks_cluster devops-cluster", top_k=3)
            self.assertTrue(len(hits) >= 1)
            self.assertEqual(hits[0].file_path, "infra/main.tf")
            self.assertGreaterEqual(hits[0].start_line, 1)

            k8s_hits = store.search(
                "payments-api replicas",
                repo_id=record.repo_id,
                file_type="kubernetes",
                top_k=3,
            )
            self.assertTrue(any(h.file_path == "k8s/deployment.yaml" for h in k8s_hits))

            with patch("app.agent.graph.repository_store", store):
                state = await prepare_chat_workflow(
                    [ChatMessage(role="user", content="Where is aws_eks_cluster defined in Terraform?")],
                    repo_id=record.repo_id,
                )

            self.assertEqual(state["intent"], "iac_or_cicd")
            self.assertTrue(
                any(s["kind"] == "repository_file" and "infra/main.tf" in s["title"] for s in state["sources"])
            )
            self.assertIn("Repository RAG snippets:", state["system_instruction"])
            self.assertIn("devops-cluster", state["system_instruction"])

    def test_repo_api_endpoints_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            repo_dir = tmp_path / "demo-repo"
            repo_dir.mkdir()
            _write_sample_repo(repo_dir)

            test_store = RepositoryVectorStore(persist_dir=tmp_path / "chroma")
            client = TestClient(app)

            with patch("app.api.routes.repos.repository_store", test_store):
                ingest_res = client.post(
                    "/api/v1/repos/ingest",
                    json={"path": str(repo_dir), "name": "demo-repo"},
                )
                self.assertEqual(ingest_res.status_code, 200)
                repo_id = ingest_res.json()["repo_id"]

                list_res = client.get("/api/v1/repos")
                self.assertEqual(list_res.status_code, 200)
                self.assertEqual(len(list_res.json()), 1)

                files_res = client.get(f"/api/v1/repos/{repo_id}/files?file_type=helm")
                self.assertEqual(files_res.status_code, 200)
                self.assertEqual(len(files_res.json()["files"]), 3)

                search_res = client.post(
                    "/api/v1/repos/search",
                    json={"query": "python 3.12 uvicorn", "repo_id": repo_id},
                )
                self.assertEqual(search_res.status_code, 200)
                self.assertTrue(
                    any(h["file_path"] == "Dockerfile" for h in search_res.json()["hits"])
                )

                bad_ingest = client.post(
                    "/api/v1/repos/ingest",
                    json={"path": str(tmp_path / "does-not-exist")},
                )
                self.assertEqual(bad_ingest.status_code, 400)

                del_res = client.delete(f"/api/v1/repos/{repo_id}")
                self.assertEqual(del_res.status_code, 200)
                self.assertTrue(del_res.json()["deleted"])


if __name__ == "__main__":
    unittest.main()
