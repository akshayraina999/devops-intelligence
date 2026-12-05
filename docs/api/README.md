# DevOps Intelligence — API Documentation

**Document Type:** API Reference  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Updated to Reflect Implemented Go Engine & FastAPI Endpoints

---

## 1. Overview

DevOps Intelligence exposes two backend HTTP APIs proxied during local Vite development via `/devops-api` and `/ai-api`:

| Service | Technology | Base URL | Responsibility |
|---|---|---|---|
| DevOps Engine | Go `net/http` | `http://127.0.0.1:8080` | Kubernetes inspection, CI/CD (GitLab & GitHub Actions), Observability (Prometheus, Loki, Grafana, OpenTelemetry) |
| AI Backend | Python FastAPI | `http://127.0.0.1:8000` | AI chat & SSE streaming, live model switching, LangGraph workflows, ChromaDB RAG, Incidents, Remediations & Audit |

Local LLM inference connects internally to Ollama (`http://localhost:11434`) or `llama.cpp` (`http://127.0.0.1:8081`).

---

## 2. Authentication, RBAC & Pagination Conventions

- **Bearer RBAC (Optional):** When `AUTH_TOKENS` / `DEVOPS_API_TOKENS` is configured (`ai-agent/app/core/security.py` and `devops-engine/internal/security/middleware.go`), protected endpoints enforce `Authorization: Bearer <token>` with `viewer`, `operator`, or `admin` roles (`GET /health` and `/readyz` stay public for probes).
- **Rate Limiting & Body Cap:** Enabled on both APIs (`RATE_LIMIT_RPM`, `MAX_REQUEST_BYTES` in FastAPI; per-client rate limiting in Go middleware).
- **Pagination (Go slice endpoints):** Optional query parameters `limit` (1–500) and `offset` wrap list responses in `{ items, total, limit, offset, has_more }`.

---

## 3. Go DevOps Engine API (`http://127.0.0.1:8080`)

### 3.1 Health & Readiness
- `GET /health` — Service health status.
- `GET /readyz` — Readiness probe.

### 3.2 Kubernetes Inspection
- `GET /api/v1/clusters/contexts` — Discover kubeconfig contexts without modifying the active `kubectl` context.
- `GET /api/v1/clusters/status` — Aggregated health summaries across discovered clusters.
- `GET /api/v1/clusters/{context}/connection` — Connectivity, version, and platform check for `{context}`.
- `GET /api/v1/clusters/{context}/nodes` — List nodes, readiness conditions, roles, and addresses.
- `GET /api/v1/clusters/{context}/namespaces` — List namespaces.
- `GET /api/v1/clusters/{context}/pods?namespace=...` — List pods with phase, readiness, restarts, and issues.
- `GET /api/v1/clusters/{context}/events?namespace=...` — List Kubernetes events ordered by last-seen timestamp.
- `GET /api/v1/clusters/{context}/deployments?namespace=...` — List Deployments.
- `GET /api/v1/clusters/{context}/replicasets?namespace=...` — List ReplicaSets.
- `GET /api/v1/clusters/{context}/statefulsets?namespace=...` — List StatefulSets.
- `GET /api/v1/clusters/{context}/workloads?namespace=...` — Aggregated workload inspection.
- `GET /api/v1/clusters/{context}/resources?namespace=...` — Node and pod CPU/memory allocation (`metrics-server` with request/limit fallback).
- `GET /api/v1/clusters/{context}/topology?namespace=...` — Workload/Service/Ingress dependency topology.
- `GET /api/v1/clusters/{context}/namespaces/{namespace}/pods/{pod}` — Detailed pod state, containers, conditions, labels, and termination history.
- `GET /api/v1/clusters/{context}/namespaces/{namespace}/pods/{pod}/logs` — Container log retrieval (supports `container`, `tail_lines`, `previous`, with Secret redaction).

### 3.3 CI/CD Inspection (Read-Only)
- `GET /api/v1/cicd/config` — Check configured GitLab & GitHub defaults/tokens.
- `GET /api/v1/cicd/pipelines` — List recent pipelines (`provider`, `project`, optional full URL normalization).
- `GET /api/v1/cicd/pipelines/{id}` — Inspect stages and jobs for pipeline `{id}`.
- `GET /api/v1/cicd/jobs/{id}/logs` — Retrieve Secret-redacted job logs (`provider`, `project`).
- `GET /api/v1/cicd/insights` — Aggregated pipeline health and recurring failing job analysis.

### 3.4 Observability (Read-Only)
- `GET /api/v1/observability/config` — Configured telemetry integration flags (`Prometheus`, `Loki`, `Grafana`, `OpenTelemetry`).
- `GET /api/v1/observability/overview` — Service health summary and Prometheus active alerts.
- `GET /api/v1/observability/metrics/query` — Execute instant or range PromQL queries.
- `GET /api/v1/observability/alerts` — Active Prometheus alerts.
- `GET /api/v1/observability/logs` — Query Loki via LogQL (with token redaction).
- `GET /api/v1/observability/dashboards` — List Grafana dashboard links.
- `GET /api/v1/observability/traces` — Inspect OpenTelemetry/Tempo traces and spans.

---

## 4. Python AI Backend API (`http://127.0.0.1:8000`)

### 4.1 Health & Model Management
- `GET /health` & `GET /readyz` — Application health and readiness checks.
- `GET /api/v1/ai/health` — Checks active LLM runtime (`ollama` or `llamacpp`), model availability, and Go DevOps Engine reachability.
- `GET /api/v1/ai/models` — Discovers locally available models from the active runtime.
- `POST /api/v1/ai/model` — Switches active LLM model live and persists selection to root `.env` (`{ "model": "qwen3:4b", "persist": true }`).

### 4.2 Chat & Streaming (`/api/v1/ai`)
- `POST /api/v1/ai/chat` *(role: `operator`)* — Non-streaming LangGraph chat endpoint.
- `POST /api/v1/ai/chat/stream` *(role: `operator`)* — Server-Sent Events (SSE) stream emitting:
  - `event: metadata` — `{ intent, sources, investigation_steps }` (emitted immediately after read-only evidence collection).
  - `event: thinking` — `{ model, delta }` (model `<think>` tokens separated from final answer).
  - `event: chunk` — `{ model, delta, done }` (Markdown answer stream).
  - `event: done` — Completion metadata payload.
  - `event: error` — Controlled upstream error payload.

**Example request body:**

```json
{
  "messages": [
    { "role": "user", "content": "Why is my pod unhealthy?" }
  ],
  "kubernetes_context": "minikube",
  "namespace": "default",
  "pod_name": "api-pod"
}
```

Supports optional target scoping fields: `kubernetes_context`, `namespace`, `pod_name`, `repo_id`, `cicd_provider`, `cicd_project`, `pipeline_id`, `cicd_job_id`, `cicd_job_name`, `observability_service`, `trace_id`, `incident_id`.

### 4.3 Repository RAG (`/api/v1/repos`)
- `GET /api/v1/repos` *(role: `viewer`)* — List indexed repositories.
- `POST /api/v1/repos/ingest` *(role: `admin`)* — Parse local repository files (`K8s`, `Helm`, `Terraform`, `Dockerfile`, code), redact secrets, and index into ChromaDB.
- `GET /api/v1/repos/{repo_id}/files` — List parsed repository files.
- `POST /api/v1/repos/search` *(role: `viewer`)* — Semantic vector search returning file paths, line ranges, and excerpts.
- `DELETE /api/v1/repos/{repo_id}` *(role: `admin`)* — Remove an indexed repository.

### 4.4 Incident Center (`/api/v1/incidents`)
- `GET /api/v1/incidents` *(role: `viewer`)* — List grouped incidents (`incidents.db`) and summary stats.
- `POST /api/v1/incidents/sync` *(role: `operator`)* — Run cross-signal correlation across Kubernetes, Observability, and CI/CD (auto-reopening resolved groups on recurrence).
- `POST /api/v1/incidents` *(role: `operator`)* — Create manual incident record.
- `GET /api/v1/incidents/{incident_id}` — Fetch incident timeline, evidence, and hypotheses.
- `PATCH /api/v1/incidents/{incident_id}/status` *(role: `operator`)* — Transition incident status (`open`, `investigating`, `mitigated`, `resolved`).
- `POST /api/v1/incidents/{incident_id}/notes` *(role: `operator`)* — Append timeline investigation note.
- `POST /api/v1/incidents/{incident_id}/hypothesize` *(role: `operator`)* — Generate rule/LLM hypothesis backed by evidence.

### 4.5 Advanced Workflows, Remediations & Audit (`/api/v1/advanced`)
- `GET /api/v1/advanced/security/status` — Active RBAC, rate limit, payload limit, redaction, and live-execution gate flags.
- `GET /api/v1/advanced/workflows/topology` *(role: `viewer`)* — Service dependency map.
- `GET /api/v1/advanced/workflows/history-compare` *(role: `viewer`)* — Historical incident comparison.
- `POST /api/v1/advanced/workflows/investigate` *(role: `operator`)* — Execute multi-step LangGraph investigation.
- `GET /api/v1/advanced/workflows/runs` *(role: `viewer`)* — List historical multi-step workflow runs.
- `GET /api/v1/advanced/remediations` *(role: `viewer`)* — List remediation queue (`governance.db`).
- `POST /api/v1/advanced/remediations` *(role: `operator`)* — Propose allowlisted remediation with dry-run command preview and risk classification.
- `POST /api/v1/advanced/remediations/{remediation_id}/decision` — Approve or reject proposal.
- `POST /api/v1/advanced/remediations/{remediation_id}/execute` — Dry-run (default) or execute allowlisted `kubectl` action when approved and `REMEDIATION_EXECUTION_ENABLED=true`.
- `GET /api/v1/advanced/audit` *(role: `admin`)* — Read immutable governance audit trail.

---

## 5. Remaining Planned API Extensions

- Private Git provider integrations & connection status (`Settings → Integrations` on branch `feature/git-provider-auth`):
  - `GET /api/v1/integrations/git` — Masked connection status per `(provider, base_url)` (`configured`, `host`, `last_4`, `scopes`; never returns raw tokens).
  - `POST /api/v1/integrations/git` & `DELETE /api/v1/integrations/git/{provider}` — Validate, store encrypted fine-grained PATs, and disconnect providers.
  - Remote Git HTTPS/SSH URL + branch support on `POST /api/v1/repos/ingest` via ephemeral `GIT_ASKPASS` / SSH cloning.
  - Granular `401` / `403` / `404` / `429` status mapping across Go `GitProvider` (`GitHubProvider`, `GitLabProvider`) + `GITHUB_BASE_URL` enterprise support.
- Kubernetes `DaemonSet` and standalone `EndpointSlice` / `Endpoints` endpoints.
- External OIDC / SSO identity endpoints.
- Direct cloud account inventory APIs (AWS / Azure / GCP SDKs).
- Automated GitOps branch/PR generation endpoints.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update whenever API routes, schemas, or RBAC roles change.
