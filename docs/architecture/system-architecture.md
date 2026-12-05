# DevOps Intelligence — System Architecture

**Document Type:** Technical Architecture Document  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Updated to Reflect Implemented Architecture (Phases 1–3, 5–8, 10 Complete; Phases 4, 9, 11 Partial)

---

## 1. Overview

DevOps Intelligence uses a three-layer architecture separating user interaction, AI reasoning, and infrastructure access:

1. **Frontend (`frontend/`)** — React + TypeScript SRE workbench (`Overview`, `AI Assistant`, `Kubernetes`, `Deployments`, `Infrastructure`, `Monitoring`, `Incidents`, `Automation`, `Settings`) with Light/Dark matte graphite themes and eye-level `InlineAiAnalysis`.
2. **AI Backend (`ai-agent/`)** — Python FastAPI service with LangGraph orchestration (`app/agent/graph.py`, `app/advanced/engine.py`), ChromaDB Repository RAG, SQLite incident correlation (`incidents.db`), and human-approved remediation & audit persistence (`governance.db`).
3. **DevOps Engine (`devops-engine/`)** — Go REST API (`net/http`) integrating Kubernetes `client-go v0.35.1`, GitLab & GitHub Actions CI/CD clients, and Prometheus, Loki, Grafana, and OpenTelemetry observability integrations.

This separation keeps kubeconfig credentials, external API tokens, and Secret redaction cleanly outside the LLM context while enabling evidence-grounded investigations.

---

## 2. High-Level Architecture

```text
                       DEVOPS / SRE ENGINEER
                                 |
                                 v
               +-----------------------------------+
               |     React + TypeScript Frontend   |
               |         (Vite · port 5175)        |
               |                                   |
               | Overview · AI Assistant (Copilot) |
               | Kubernetes · CI/CD · Repo RAG     |
               | Monitoring · Incidents · Studio   |
               +-----------------+-----------------+
                                 |
                    HTTP / REST & SSE (`/ai-api`, `/devops-api`)
                                 |
             +-------------------+-------------------+
             |                                       |
             v                                       v
+---------------------------+         +---------------------------+
|   Python Backend (:8000)  |         |  Go DevOps Engine (:8080) |
|                           |  HTTP   |                           |
| - FastAPI & Pydantic      |-------->| - K8s client-go v0.35.1   |
| - LangGraph Workflows     |         | - Contexts, Pods, Logs,   |
| - SSE Streaming + <think> |         |   Workloads, Metrics,     |
| - ChromaDB Repository RAG |         |   Topology                |
| - Incident Correlator     |         | - GitLab & GitHub Actions |
| - Governance & RBAC       |         | - Prom / Loki / Graf/OTel |
+-------------+-------------+         +---------------------------+
              |
      +-------+-------+
      |               |
      v               v
+-----------+   +----------------------------+
| Ollama /  |   | Embedded Local Stores      |
| llama.cpp |   | - ai-agent/.chroma/        |
| qwen3:4b  |   | - ai-agent/.data/incidents |
+-----------+   | - ai-agent/.data/governance|
                +----------------------------+

Planned Production Extensions: PostgreSQL (multi-replica scale) · OIDC/SSO · TLS · Live EKS
```

---

## 3. Frontend Layer (`frontend/`)

**Technology:** React 19 + TypeScript + Vite 8

### Implemented Workspace Views

| Module | Component | Responsibility |
|---|---|---|
| Overview | `App.tsx` | Cluster metrics, 2-column cluster/platform runtime summary, and workspace navigation matrix |
| AI Assistant | `AiAssistant.tsx`, `MarkdownCodeBlock.tsx` | SSE copilot with 4-layer separation (`Executed read-only checks`, `AI explanation`, `Suggested · Not executed`, `Warnings & risks`), `<think>` reasoning, follow-ups, live model switcher, local session history |
| Inline Eye-Level Analysis | `InlineAiAnalysis.tsx` | Scrollable embedded AI frame triggered inside Kubernetes Pods, CI/CD Pipelines/Jobs, Repo Explorer, Monitoring, and Incident Center |
| Kubernetes | `ClusterExplorer.tsx`, `PodInspectorPanel.tsx` | Contexts, namespaces, nodes, pods, Deployments/ReplicaSets/StatefulSets, resource allocation bars, events, logs, and inline pod diagnosis |
| Deployments | `CicdPipelines.tsx` | GitLab & GitHub Actions URL/project lookup, recurring failure detection, job log inspection, and inline pipeline/job AI diagnosis |
| Infrastructure | `RepositoryExplorer.tsx` | Local repository indexing, file/type filtering, ChromaDB semantic search, and inline code/IaC Q&A |
| Monitoring | `ObservabilityHub.tsx` | Service health matrix, PromQL metrics & sparklines, Loki LogQL logs, OpenTelemetry trace span waterfall drawer, Grafana links |
| Incidents | `IncidentCenter.tsx` | Cross-signal incident correlation scan, severity/status lifecycle, timeline notes, AI hypotheses, inline investigation |
| Automation & Governance | `AgentStudio.tsx` | Multi-step LangGraph investigations, dependency topology map, historical comparison, allowlisted remediation queue & audit log |
| Settings | `SettingsView.tsx` | Runtime endpoint health, live LLM switcher (`Ollama` / `llama.cpp`), Light/Dark theme toggle, security policy summary |

### Global Cluster Selection & Theme Persistence

- The header houses a global Kubernetes context selector (`App.tsx`) that persists target selection in application state and targets contexts explicitly via Go API paths without mutating `~/.kube/config`.
- Dual Light/Dark matte graphite themes (`tokens.css`) synchronize via `data-theme` and `localStorage("devops_intelligence_theme")` with pre-paint resolution in `frontend/index.html`.

---

## 4. Python AI Backend (`ai-agent/`)

**Technology:** Python 3.12 + FastAPI + LangGraph (`app/agent/graph.py`, `app/advanced/engine.py`)

### Key Responsibilities

- **Chat & SSE Streaming (`/api/v1/ai/chat`, `/api/v1/ai/chat/stream`):** Emits `metadata` (intent, `investigation_steps`, `sources`), `thinking`, `chunk`, and `done` events.
- **Deterministic Intent & Evidence Graph (`app/agent/graph.py`):** Routes queries across `classify_intent` → `gather_context` → `build_prompt` → `generate_response`. Explicit CI/CD targets (`cicd_project`, `pipeline_id`, `cicd_job_id`) lock intent to `iac_or_cicd`.
- **Multi-Step Workflow Engine (`app/advanced/engine.py`):** Coordinates scope resolution, dependency blast-radius mapping, historical comparison, synthesis, and remediation proposals.
- **Repository RAG (`app/rag/`):** Parses K8s YAML, Helm, Terraform, Dockerfiles, and source files into ChromaDB `PersistentClient` (`ai-agent/.chroma/`) with regex Secret redaction and `local:hash-384` (or optional Ollama) embeddings.
- **Incident Correlator (`app/incidents/`):** Groups Kubernetes, Observability, and CI/CD signals into SQLite (`incidents.db`), auto-reopening resolved groups on recurring failures.
- **Security & Governance (`app/core/security.py`, `app/advanced/remediation.py`):** Enforces Bearer RBAC (`viewer`, `operator`, `admin`), per-IP rate limiting, request body limits, dry-run command previews, and explicit approval before allowlisted `kubectl` actions when `REMEDIATION_EXECUTION_ENABLED=true` (`false` by default).

---

## 5. Go DevOps Engine (`devops-engine/`)

**Technology:** Go `1.26.4` + `k8s.io/client-go v0.35.1`

### Implemented Integrations

- **Kubernetes Inspector:** Context discovery (`/clusters/contexts`, `/clusters/status`), connection checks, nodes, namespaces, pods, pod detail & container logs (`/logs`), events, Deployments/ReplicaSets/StatefulSets/Workloads (`/workloads`), node/pod CPU & memory metrics (`/resources`), and service dependency topology (`/topology`). *(Note: `DaemonSets` and standalone `Endpoints` inspection remain pending.)*
- **CI/CD Client (`internal/cicd/client.go`):** GitLab REST API and GitHub Actions REST API with URL normalization, recurring failure aggregation, and Secret-redacted job logs.
- **Observability Client (`internal/observability/client.go`):** Prometheus PromQL + alerts, Loki LogQL, Grafana dashboards, and OpenTelemetry/Tempo trace spans with graceful unconfigured/degraded fallback.
- **Security Middleware (`internal/security/middleware.go`):** Optional Bearer RBAC tokens and per-IP rate limiting.

---

## 6. Local LLM & Persistence Layers

- **LLM Runtimes (`ai-agent/app/services/ollama.py`):** Supports Ollama (`/api/chat`, `/api/tags`) and OpenAI-compatible `llama.cpp` (`/v1/chat/completions`, `/v1/models`), defaulting to `qwen3:4b` with live runtime model switching written to root `.env`.
- **Embedded Persistence:**
  - `ai-agent/.chroma/` — ChromaDB vector index and `chroma.sqlite3` metadata.
  - `ai-agent/.data/incidents.db` — SQLite incident groups, correlated signals, hypotheses, and timeline notes.
  - `ai-agent/.data/governance.db` — SQLite workflow runs, remediation queue state, and immutable audit entries.
- **Planned Scale Persistence:** PostgreSQL (`database/`) for multi-replica production deployments.

---

## 7. Packaging & Deployment Architecture

- **Native Lifecycle CLI:** `Makefile` + `scripts/devctl.sh` manage `setup`, `precheck`, `start`, `start-bg`, `stop`, `status`, `logs`, `destroy`, and `test`.
- **Containers:** Multi-stage Dockerfiles in `frontend/Dockerfile`, `ai-agent/Dockerfile`, and `devops-engine/Dockerfile` orchestrated by `infrastructure/docker/docker-compose.yml`.
- **Kubernetes / Helm:** `infrastructure/helm/devops-intelligence/` provides Deployments, Services, Ingress, Secrets template, probes, resource limits, and a read-only `ClusterRole` (`serviceaccount-rbac.yaml`). Live in-cluster Minikube verification and EKS production hardening (TLS, NetworkPolicies, external KMS/OIDC) remain planned.

---

## 8. Planned Private Repository & Git Provider Authentication Architecture (`feature/git-provider-auth`)

Both **CI/CD Pipelines (`devops-engine/internal/cicd/`)** and **Repository RAG (`ai-agent/app/rag/`)** share one server-side credential architecture:

```text
  React UI (Settings → Integrations · Deployments · Infrastructure)
     │  (write-only PAT submission; raw tokens never stored in localStorage or returned on GET)
     ▼
  ai-agent (FastAPI) — Encrypted Provider Credential Store (`governance.db` + `.env` fallback)
     ├──► Remote Repo RAG (`git clone/fetch --depth 1` via ephemeral `GIT_ASKPASS` / `http.extraHeader`)
     └──► Server-side credential lookup shared with `devops-engine`
            ▼
  devops-engine (Go `internal/cicd`) — `GitProvider` (`GitHubProvider`, `GitLabProvider`)
     └──► Public-first access + granular `401` / `403` / `404` (private-or-missing) / `429` error handling
```

- **Phase 1 (Development & Testing):** Fine-grained read-only PATs managed via `Settings → Integrations` (keyed by `(provider, base_url)` to support `github.com`, `gitlab.com`, and self-hosted GitLab/GitHub Enterprise), keeping unauthenticated public repos working seamlessly.
- **Phase 2 (Production Upgrade):** Replace long-lived GitHub PATs inside `GitHubProvider` with short-lived **GitHub App** installation tokens (`Metadata: Read-only`, `Actions: Read-only`, `Contents: Read-only`).

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update whenever architectural layers, data stores, or service boundaries change.
