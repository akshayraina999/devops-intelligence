# DevOps Intelligence — Project Requirements

**Project:** DevOps Intelligence  
**Document Type:** Product Requirements Document (PRD)  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Core Platform Implemented (Phases 1–3, 5–8, 10 Complete; Phases 4, 9, 11 Partial)

---

## 1. Project Overview

DevOps Intelligence is a local-first AI-powered DevOps and Site Reliability Engineering (SRE) workbench designed to help engineers investigate infrastructure failures, analyze CI/CD pipelines, search Infrastructure-as-Code repositories, correlate telemetry signals, and manage incidents through a unified interface.

Instead of functioning as a generic chatbot, the platform collects live read-only evidence from backend integrations before model inference and visually separates executed checks, AI explanations, unexecuted suggested commands, and operational warnings.

---

## 2. Core Objectives & Scope

| Feature Area | Scope & Implemented Reality | Remaining Scope |
|---|---|---|
| Overview & Contexts | Multi-context kubeconfig discovery (`client-go v0.35.1`) without modifying active `kubectl` context; cluster health, 2-column cluster/runtime view, capabilities table | -- |
| Kubernetes Explorer | Nodes, namespaces, pods, Deployments, ReplicaSets, StatefulSets, resource usage/allocations, events, container logs, service topology, inline pod diagnosis | DaemonSets, standalone Endpoints |
| AI Assistant Copilot | SSE streaming (`<think>` separation), Ollama & `llama.cpp` support, live model switcher (`qwen3:4b` default), Markdown + syntax-highlighted terminal blocks (`Suggested · Not executed`), follow-ups, local session history | -- |
| Eye-Level Inline AI | Embedded scrollable AI panels inside Pod Inspector, CI/CD Jobs & Pipelines, Repository Explorer, Observability Hub, and Incident Center | -- |
| Repository RAG | ChromaDB `PersistentClient` vector index for Terraform, Helm, K8s manifests, Dockerfiles, and source files with Secret redaction and file/line citations | Automated Git webhook sync |
| CI/CD Intelligence | GitLab & GitHub Actions pipelines, URL parsing, stage/job failures, recurring failure patterns, Secret-redacted job logs | Unauthenticated GitHub Actions logs (API auth limit) |
| Observability Hub | Service health matrix, Prometheus PromQL & sparklines, Loki LogQL, Grafana links, OpenTelemetry trace waterfalls | Live alert webhook ingestion |
| Incident Center | Multi-signal correlation, auto-reopen on recurring failures, SQLite timeline/notes (`incidents.db`), evidence-backed hypotheses | External PagerDuty/Opsgenie sync |
| Controlled Remediation | Multi-step blast-radius workflows, allowlisted `kubectl` proposals, dry-run previews, explicit human approval & audit log (`governance.db`) | Automated GitOps PR generation |
| Security & Production | Optional Bearer RBAC (`viewer`, `operator`, `admin`), per-IP rate limiting, payload cap, read-only Helm `ClusterRole` | TLS termination, external OIDC/SSO, live EKS/Minikube cluster validation |

---

## 3. Non-Functional Requirements

### Security & Safety
- Keep infrastructure access read-only by default (`REMEDIATION_EXECUTION_ENABLED=false`).
- Never send kubeconfig credentials, API tokens, or Kubernetes Secret data to LLMs (enforce regex redaction across logs and indexed repo chunks).
- Visually badge suggested commands as unexecuted (`Suggested · Not executed`) and highlight mutating flags (`Mutating · Verify impact`).
- Require explicit human approval and audit trail persistence before any gated remediation runs.

### Reliability & Transparency
- Handle unreachable clusters, missing LLM models, and unconfigured telemetry integrations explicitly with clear status notices rather than fabricated data.
- Isolate upstream timeouts and support SSE cancellation (`Stop` / `Esc`) and single-turn error retry without duplicating messages.

### Performance & Maintainability
- Separate Frontend (`React/TypeScript`), AI Orchestration (`Python/FastAPI/LangGraph`), and Infrastructure Access (`Go/client-go`) cleanly.
- Support pagination (`limit`/`offset`) on large Kubernetes resource lists and Light/Dark matte graphite accessibility (`tokens.css`).

---

## 4. Technology Stack Summary

| Component | Implemented Technology | Planned Extension |
|---|---|---|
| Frontend | React 19, TypeScript, Vite 8, Lucide Icons, `react-markdown`, `remark-gfm` | -- |
| AI Backend | Python 3.12, FastAPI, Uvicorn, LangGraph, HTTPX, Pydantic | -- |
| Local LLM Runtime | Ollama (`/api/chat`) & `llama.cpp` (`/v1/*`), `qwen3:4b` default | -- |
| DevOps Engine | Go `1.26.4`, `k8s.io/client-go v0.35.1` | Cloud SDK inventory (AWS/Azure/GCP) |
| Persistence | SQLite (`incidents.db`, `governance.db`), ChromaDB (`PersistentClient`) | PostgreSQL (multi-replica scale) |
| Observability | Prometheus, Grafana, Loki, OpenTelemetry | -- |
| CI/CD | GitLab REST API, GitHub Actions REST API | -- |
| Packaging | Docker, Docker Compose, Helm Chart | Live EKS deployment |

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update whenever core functional scope or architecture changes.
