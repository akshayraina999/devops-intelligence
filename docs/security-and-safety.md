# DevOps Intelligence — Security and Safety

**Document Type:** Security Architecture & Policy Specification  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Updated to Reflect Implemented Security Controls

---

## 1. Security Model Overview

DevOps Intelligence accesses Kubernetes clusters, CI/CD logs, repositories, and telemetry feeds. Security controls separate AI reasoning from infrastructure execution, keep credentials outside model prompts, redact secrets before logging or indexing, and gate all mutating actions behind dry-run validation and explicit human approval.

---

## 2. Implemented Controls

### 2.1 Read-Only Default & Controlled Remediation Gate
- Cluster inspection endpoints in `devops-engine/` expose read-only `GET` operations only.
- Controlled remediations in `ai-agent/app/advanced/remediation.py` default to **dry-run mode** (`REMEDIATION_EXECUTION_ENABLED=false`).
- Only an explicit allowlist of Kubernetes operations (`rollout_restart_deployment`, `scale_deployment`, `capture_pod_diagnostics`, `cordon_node`, `uncordon_node`) can be proposed, validated with risk levels and command previews, explicitly approved by a human operator, and audited in `ai-agent/.data/governance.db`.

### 2.2 Kubernetes Context Isolation & Helm RBAC
- The Go DevOps Engine constructs isolated `client-go` clients per explicit `{context}` request without altering the user's active `kubectl` context.
- `infrastructure/helm/devops-intelligence/templates/serviceaccount-rbac.yaml` defines a strictly read-only `ClusterRole` intentionally excluding Kubernetes `secrets` read access (`get`/`list`).

### 2.3 Secret Redaction & Prompt-Injection Defense
- Pod logs, Loki LogQL streams, CI/CD job logs, and ChromaDB repository ingestion (`app/rag/parser.py`) apply automatic credential/secret redaction before data reaches the frontend or local LLM.
- Repository files, logs, and pipeline output are framed strictly as untrusted contextual data rather than executable instructions.
- Both UI (`MarkdownCodeBlock.tsx`) and backend prompt constraints ensure suggested commands are always labeled `Suggested · Not executed`, with mutating flags (`delete`, `apply`, `patch`, `scale`, `--force`, `terraform apply/destroy`, `helm uninstall`, `rm -rf`) highlighted via `Mutating · Verify impact`.

### 2.4 API Authentication, RBAC & Rate Limiting
- **Optional Bearer RBAC:** `ai-agent/app/core/security.py` and `devops-engine/internal/security/middleware.go` support static scoped Bearer tokens (`viewer`, `operator`, `admin`) via environment variables (`AUTH_TOKENS` / `DEVOPS_API_TOKENS`). When unconfigured, local development mode applies; when configured, all operational endpoints require valid role tokens while `/health` and `/readyz` stay open for probes.
- **Rate Limiting & Payload Caps:** Per-IP RPM limiting (`RATE_LIMIT_RPM`) and request size bounds (`MAX_REQUEST_BYTES`) protect API routes.
- **CORS:** FastAPI restricts browser origins via `CORS_ORIGINS`.

### 2.5 Configuration & Repository Hygiene
- Root `.env`, `ai-agent/.env`, `ai-agent/.data/*.db`, `ai-agent/.chroma/`, `.dev-logs/`, and `.dev-pids/` are excluded in `.gitignore`, with placeholder templates kept in `.env.example` and `infrastructure/docker/.env.example`.

### 2.6 Git Provider Credential Hygiene Rules (`feature/git-provider-auth`)
- **Least privilege:** Fine-grained read-only tokens only — GitHub (`Metadata: Read-only`, `Actions: Read-only`, `Contents: Read-only`) and GitLab (`read_repository`, `read_api`); avoid classic broad PATs.
- **Encrypted at rest, write-only API:** Store provider credentials encrypted in `ai-agent/.data/governance.db` (or OS keyring), never in browser `localStorage`, LLM prompts, application logs, `.git/config`, or `repositories.json`. `GET` endpoints return masked metadata (`configured`, `host`, `last_4`) and support explicit disconnect/revocation.
- **Ephemeral Git transport:** Inject clone/fetch tokens strictly via runtime `GIT_ASKPASS` or `http.extraHeader` rather than embedding tokens in repository URLs, and scrub `stderr` through `redact_sensitive_text`.
- **Production upgrade path:** Transition from fine-grained PATs to short-lived **GitHub App** installation tokens for multi-user environments.

---

## 3. Remaining Production Hardening Items

Before exposing DevOps Intelligence outside trusted local networks or multi-tenant environments:

- [ ] Configure external TLS termination / Ingress certificates.
- [ ] Replace static Bearer tokens with external OIDC / SSO authentication.
- [ ] Integrate cloud/external secrets management (Vault / External Secrets Operator) for CI/CD and telemetry tokens.
- [ ] Apply Kubernetes `NetworkPolicy` manifests restricting pod-to-pod traffic.
- [ ] Perform external penetration, load, and backup/restore validation for PostgreSQL/ChromaDB volumes.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update whenever authentication, permissions, redaction, or remediation controls change.
