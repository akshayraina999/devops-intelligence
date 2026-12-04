# DevOps Intelligence

**A local-first engineering copilot and SRE workbench for Kubernetes, CI/CD pipelines, Infrastructure-as-Code RAG, observability correlation, and human-approved remediation.**

DevOps Intelligence connects local LLM reasoning (Ollama or `llama.cpp`) with live infrastructure evidence from a Go REST engine (`client-go`), GitLab and GitHub Actions APIs, ChromaDB repository embeddings, Prometheus/Loki/Grafana/OpenTelemetry telemetry, and SQLite incident and governance stores.

Rather than acting as a generic chatbot, the platform separates executed read-only checks, AI explanations, unexecuted suggested commands, and operational warnings at every layer.

---

## Key Capabilities

| Capability | Description | Status |
|---|---|---|
| AI Assistant Copilot | SSE streaming (`<think>` separation), syntax-highlighted terminal blocks (`Suggested · Not executed`), 4-layer signal distinction, context-aware follow-ups, local session history, and live local model switching | Implemented |
| Eye-Level Inline AI Analysis | Dedicated scrollable analysis frames inside Kubernetes Pod Inspector, Deployments, Infrastructure, Monitoring, and Incidents (with optional `Open in Copilot` handoff) | Implemented |
| Light & Dark Matte Graphite UI | Dual Light and Dark themes (`tokens.css`) with topbar & Settings toggles and flash-free initialization | Implemented |
| Kubernetes Explorer & Inspector | Multi-context kubeconfig discovery, nodes, namespaces, pods, Deployments, ReplicaSets, StatefulSets, cluster resource allocation, events, container logs, and service topology | Implemented |
| Root Cause & Multi-Step Workflows | Deterministic intent routing (`app/agent/graph.py`) and multi-step blast-radius workflows (`app/advanced/engine.py`) | Implemented |
| Repository Intelligence (RAG) | ChromaDB `PersistentClient` indexing and semantic retrieval over Terraform, Helm charts, Kubernetes manifests, Dockerfiles, and source files with Secret redaction | Implemented |
| CI/CD Intelligence | GitLab CI & GitHub Actions URL parsing, pipeline/job status inspection, recurring failure detection, redacted job logs, and inline per-job AI diagnosis | Implemented |
| Observability Hub | Service health matrix, PromQL metrics & sparklines, Loki LogQL querying, OpenTelemetry trace span waterfall drawer, and Grafana dashboard links | Implemented |
| Incident Center | Multi-signal correlation, automatic reopen on recurring failures, SQLite timeline/notes persistence (`incidents.db`), and evidence-backed hypotheses | Implemented |
| Controlled Remediation & Governance | Allowlisted `kubectl` dry-run previews, risk tagging, explicit human approval queue (`governance.db`), audit log, Bearer RBAC, and rate limiting (`REMEDIATION_EXECUTION_ENABLED=false` default) | Implemented |
| Packaging & Automation | Unified `Makefile` + `scripts/devctl.sh`, root `.env` config, Docker Compose, Helm chart, and GitHub Actions CI | Implemented |
| Multi-Cloud Live Accounts / OIDC / PostgreSQL | Direct AWS/Azure/GCP live account discovery, external OIDC SSO, live Minikube Helm deployment validation, and PostgreSQL scale backend | Planned |

---

## Architecture

```text
                       DevOps / SRE Engineer
                                 |
                                 v
               React 19 + TypeScript Frontend (Vite)
       Overview · Copilot · K8s · CI/CD · Repo RAG · Obs · Incidents · Studio
                                 |
            +--------------------+--------------------+
            |                                         |
            v                                         v
   Python AI Backend (FastAPI)               Go DevOps Engine (net/http)
   - LangGraph Orchestration                 - Kubernetes client-go v0.35.1
   - Repository RAG (ChromaDB)               - GitLab & GitHub Actions APIs
   - Incident Correlator (SQLite)            - Prometheus / Loki / Grafana / OTel
   - Remediation Gate & Audit (SQLite)       - Bearer RBAC & Rate Limiting
            |                                         |
            +--------------------+--------------------+
                                 |
                                 v
               Local LLM Runtime (Ollama / llama.cpp)
```

### Technology Stack

| Layer | Technology | Status |
|---|---|---|
| Frontend | React 19, TypeScript, Vite 8, Lucide Icons, `react-markdown`, `remark-gfm` | Implemented |
| AI Backend | Python 3.12, FastAPI, Uvicorn, LangGraph, Pydantic, HTTPX | Implemented |
| LLM Runtime | Ollama (`/api/chat`) and `llama.cpp` (`/v1/chat/completions`), `qwen3:4b` default | Implemented |
| DevOps Engine | Go `1.26.4`, `k8s.io/client-go v0.35.1`, `net/http` | Implemented |
| Vector Store | ChromaDB (`PersistentClient` at `ai-agent/.chroma/`) | Implemented |
| Embedded Persistence | SQLite (`ai-agent/.data/incidents.db` & `governance.db`) | Implemented |
| Containerization & Packaging | Docker, Docker Compose (`infrastructure/docker/`), Helm Chart (`infrastructure/helm/`) | Implemented |
| Production Scale Persistence | PostgreSQL (optional multi-replica migration target) | Planned |

See [System Architecture](docs/architecture/system-architecture.md) and [Technology Stack](docs/architecture/technology-stack.md) for details.

---

## Local Development Addresses

| Component | Local Address |
|---|---|
| Frontend | `http://localhost:5175` |
| AI Backend (`ai-agent`) | `http://127.0.0.1:8000` |
| Go DevOps Engine (`devops-engine`) | `http://127.0.0.1:8080` |
| Local LLM Runtime (`Ollama` / `llama.cpp`) | `http://localhost:11434` / `http://127.0.0.1:8081` |

---

## Getting Started

### Prerequisites

- Git
- Node.js & npm
- Python 3.12
- Go `1.26+`
- Ollama (or `llama.cpp` server)
- Optional: `kubectl`, Minikube, Docker, Helm

### Quick Start (Unified Lifecycle CLI)

```bash
git clone https://github.com/akshayraina999/devops-intelligence.git
cd devops-intelligence

# Copy root configuration template and install frontend + Python + Go dependencies
cp .env.example .env
make setup

# Pull default local model
ollama pull qwen3:4b

# Verify dependencies, ports, Kubernetes context, and LLM availability
make precheck

# Start all 3 services (devops-engine, ai-agent, frontend)
make start
# Or run detached in background (.dev-pids/ and .dev-logs/):
# make start-bg
```

Run automated verification suites across Go, Python, and Frontend:

```bash
make test
```

### Manual Per-Service Startup

- **Go DevOps Engine:** `cd devops-engine && go run ./cmd/server`
- **Python AI Backend:** `cd ai-agent && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload`
- **Frontend:** `cd frontend && npm run dev`

For full setup instructions (including `llama.cpp`, CI/CD tokens, observability URLs, and Docker Compose), see [Setup Guide](docs/setup/README.md).

---

## Supported Investigation Workflows

- **Kubernetes:** Diagnose `CrashLoopBackOff`, `OOMKilled`, `ImagePullBackOff`, `Pending` pods, container logs, node resource pressure, and service dependency topology.
- **CI/CD:** Inspect GitLab & GitHub Actions pipeline URLs, detect recurring job failures, read redacted job logs, and correlate deployment errors with repository files.
- **Infrastructure as Code (RAG):** Index local repositories and search Terraform, Helm, Kubernetes YAML, and Dockerfiles with file and line citations.
- **Observability & Incidents:** Query Prometheus PromQL, Loki LogQL, and OpenTelemetry traces; correlate cross-signal failures into SQLite incidents with timeline notes and hypotheses.
- **Controlled Automation:** Map service blast radius, run multi-step LangGraph investigations, propose allowlisted `kubectl` actions with dry-run previews, and enforce explicit human approval.

---

## Security and Safety

- Read-only infrastructure inspection by default (`REMEDIATION_EXECUTION_ENABLED=false`).
- Explicit cluster context selection without modifying active `kubectl` config.
- Automatic credential/token redaction across container logs, Loki logs, CI/CD logs, and repository indexing.
- Clear UI distinction between executed read-only checks, AI explanations, unexecuted suggested commands (`Suggested · Not executed`), and operational warnings.
- Optional Bearer RBAC tokens (`viewer`, `operator`, `admin`), per-IP rate limiting, and audit trails.

See [Security and Safety](docs/security-and-safety.md).

---

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| Phase 1 — Project Foundation | Monorepo, unified `Makefile`/`devctl.sh`, root `.env`, CI, docs | Implemented ✅ |
| Phase 2 — AI Backend & Local LLM | FastAPI, Ollama + `llama.cpp`, SSE streaming, LangGraph | Implemented ✅ |
| Phase 3 — Frontend Application | Full SRE workbench, Copilot UX, inline AI, Light/Dark themes | Implemented ✅ |
| Phase 4 — Go DevOps Engine & K8s | Multi-context client, pods, deployments/RS/STS, logs, metrics, topology | Partial (`DaemonSets` & standalone `Endpoints` pending) |
| Phase 5 — AI Kubernetes Investigation | Evidence-backed diagnostics for unhealthy pods and events | Implemented ✅ |
| Phase 6 — Repository Intelligence & RAG | ChromaDB indexing and retrieval with Secret redaction | Implemented ✅ |
| Phase 7 — CI/CD Intelligence | GitLab & GitHub Actions pipelines, jobs, and log analysis | Implemented ✅ |
| Phase 8 — Observability & Incidents | Prometheus, Loki, Grafana, OTel traces, incident correlation | Implemented ✅ |
| Phase 9 — Containerization & Helm | Dockerfiles, Docker Compose, Helm chart + read-only RBAC | Partial (in-cluster Minikube verification pending) |
| Phase 10 — Controlled Remediation | Multi-step workflows, dry-run gate, human approval & audit | Implemented ✅ |
| Phase 11 — Production & Cloud | Bearer RBAC, rate limits, security tests (TLS, OIDC, EKS pending) | Partial |

See [Project Roadmap](docs/development/project-roadmap.md) and [Implementation Status](docs/development/implementation-status.md).

---

## Documentation

| Document | Description |
|---|---|
| [Documentation Index](docs/README.md) | Complete documentation overview |
| [Project Requirements](docs/project-requirements.md) | Product requirements, capabilities, and boundaries |
| [System Architecture](docs/architecture/system-architecture.md) | Component architecture and service communication |
| [Technology Stack](docs/architecture/technology-stack.md) | Frameworks, runtimes, storage, and status |
| [Project Workflow](docs/architecture/project-workflow.md) | Evidence-driven investigation and approval workflows |
| [Security and Safety](docs/security-and-safety.md) | Read-only guarantees, redaction, RBAC, and audit model |
| [API Reference](docs/api/README.md) | Go DevOps Engine and FastAPI HTTP/SSE endpoints |
| [Setup Guide](docs/setup/README.md) | Prerequisites, root `.env`, `make` CLI, and Docker startup |
| [Development Guide](docs/development/README.md) | Coding conventions, test commands, and Git workflow |
| [Implementation Status](docs/development/implementation-status.md) | Verified module-by-module implementation tracker |
| [Project Roadmap](docs/development/project-roadmap.md) | Phase checklist with `✅` implemented status |
| [Feature Testing Checklist](docs/development/feature-testing-checklist.md) | Manual and automated verification scenarios |

---

**Project Status:** Active Development (Phases 1–3, 5–8, 10 Implemented & Unit/Build Verified)  
**License:** To be determined
