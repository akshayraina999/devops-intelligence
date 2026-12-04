# DevOps Intelligence — Technology Stack

**Document Type:** Technology Stack Specification  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Updated to Reflect Implemented Stack

---

## 1. Overview

DevOps Intelligence uses an open-source, local-first stack optimized for evidence-based DevOps and SRE troubleshooting while keeping Kubernetes, CI/CD, and observability backends modular.

---

## 2. Frontend Technologies

| Technology | Version / Notes | Purpose | Status |
|---|---|---|---|
| React | `19.3.1` | Component UI & stateful workspace | Implemented |
| TypeScript | `~7.0.2` (`tsc --noEmit`) | Static type safety across API clients & views | Implemented |
| Vite | `8.3.8` | Dev proxy (`/ai-api`, `/devops-api`) & production bundler | Implemented |
| Lucide React | `1.74.0` | Unified monochrome line icons | Implemented |
| React Markdown & `remark-gfm` | `10.1.0` / `4.0.1` | Markdown, tables, terminal command cards, and warning callouts | Implemented |
| Custom CSS Tokens | `tokens.css`, `system.css` | Dual Light & Dark matte graphite themes | Implemented |

---

## 3. Python AI Backend Technologies (`ai-agent/`)

| Technology | Purpose | Status |
|---|---|---|
| Python `3.12` (`.venv`) | Backend runtime | Implemented |
| FastAPI + Uvicorn | REST & Server-Sent Events (SSE) server | Implemented |
| LangGraph (`StateGraph`) | Deterministic single-turn & multi-step investigation orchestration | Implemented |
| Pydantic v2 / `pydantic-settings` | Request/response schemas & root `.env` configuration | Implemented |
| HTTPX | Async communication with Go DevOps Engine, Ollama, and `llama.cpp` | Implemented |
| SQLite (`sqlite3`) | Incident timelines (`incidents.db`) & governance/audit ledger (`governance.db`) | Implemented |
| `unittest` (`ai-agent/tests/`) | Automated API, RAG, CI/CD, observability, workflow, and security tests | Implemented |

---

## 4. Go DevOps Engine Technologies (`devops-engine/`)

| Technology | Purpose | Status |
|---|---|---|
| Go `1.26.4` | Infrastructure integration API server | Implemented |
| `k8s.io/client-go v0.35.1` | Multi-context Kubernetes inspection (`v1.35.1` API/machinery) | Implemented |
| Standard library `net/http` | Method-routed REST server with pagination & timeouts | Implemented |
| `internal/cicd` | GitLab & GitHub Actions API integration with redacted logs | Implemented |
| `internal/observability` | Prometheus, Loki, Grafana, and OpenTelemetry clients | Implemented |
| `internal/security` | Optional Bearer RBAC and per-IP rate limiting middleware | Implemented |

---

## 5. AI Runtime & Knowledge Retrieval

| Technology | Purpose | Status |
|---|---|---|
| Ollama (`/api/chat`, `/api/tags`) | Local LLM inference (`qwen3:4b` default, switchable live) | Implemented |
| `llama.cpp` (`llama-server` `/v1/*`) | Optional OpenAI-compatible GGUF local inference runtime | Implemented |
| ChromaDB (`PersistentClient` `1.5.9`) | Vector storage and semantic code/IaC retrieval (`ai-agent/.chroma/`) | Implemented |
| Hash-384 & Ollama Embeddings | Zero-dependency offline embedding default + optional Ollama embeddings | Implemented |

---

## 6. Storage, Packaging & Deployment

| Technology | Purpose | Status |
|---|---|---|
| Embedded SQLite | `incidents.db` and `governance.db` operational persistence | Implemented |
| Docker & Docker Compose | Multi-stage container images and full local stack composition | Implemented |
| Helm (`infrastructure/helm/`) | Kubernetes Deployments, Services, Ingress, Probes, Secrets, Read-Only ClusterRole | Implemented |
| GitHub Actions (`.github/workflows/ci.yml`) | Automated Go, Python, and Frontend CI verification | Implemented |
| PostgreSQL | Optional multi-replica production relational store | Planned |
| AWS EKS / Production TLS / OIDC | Cloud Kubernetes deployment, external KMS secrets, and SSO login | Planned |

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update when dependencies, runtimes, or storage engines change.
