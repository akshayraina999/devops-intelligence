# DevOps Intelligence — Documentation

Welcome to the documentation for **DevOps Intelligence**, a local-first AI platform for DevOps and SRE investigation, infrastructure visibility, repository RAG, CI/CD diagnosis, observability correlation, and human-approved remediation.

## Documentation Structure

### 1. Project Overview

| Document | Description |
|---|---|
| [Project Requirements](project-requirements.md) | Product vision, functional scope, boundaries, and technology stack |
| [Security and Safety](security-and-safety.md) | Read-only guarantees, log/repo redaction, RBAC, and approval gates |

### 2. Architecture

| Document | Description |
|---|---|
| [System Architecture](architecture/system-architecture.md) | System layers, service communication, storage, and packaging |
| [Technology Stack](architecture/technology-stack.md) | Technologies, versions, responsibilities, and implementation status |
| [Project Workflow](architecture/project-workflow.md) | Evidence collection, 4-layer signal separation, and remediation flows |

### 3. API Documentation

| Document | Description |
|---|---|
| [API Reference](api/README.md) | Go DevOps Engine and FastAPI HTTP/SSE endpoints, RBAC, and examples |

### 4. Development & Verification

| Document | Description |
|---|---|
| [Development Guide](development/README.md) | Project layout, unified `make` workflows, coding standards, and tests |
| [Implementation Status](development/implementation-status.md) | Module-by-module implementation and verification status |
| [Project Roadmap](development/project-roadmap.md) | Phased milestone tracker with `✅` completion status |
| [Feature Testing Checklist](development/feature-testing-checklist.md) | Feature-by-feature validation checklist |

### 5. Setup and Installation

| Document | Description |
|---|---|
| [Setup Guide](setup/README.md) | Prerequisites, root `.env`, `make setup/start/test`, `llama.cpp`, and Docker |

## Project Components

| Component | Technology | Responsibility | Status |
|---|---|---|---|
| Frontend | React 19, TypeScript, Vite | SRE workbench UI, Copilot, Inline AI, Light/Dark themes | Implemented |
| AI Backend | Python 3.12, FastAPI, LangGraph | AI orchestration, RAG, incident correlation, approvals | Implemented |
| DevOps Engine | Go `1.26.4`, `client-go v0.35.1` | Multi-context K8s, GitLab/GitHub Actions, telemetry APIs | Implemented |
| LLM Runtime | Ollama / `llama.cpp` | Local model inference (`qwen3:4b` default + live switcher) | Implemented |
| Vector Database | ChromaDB (`PersistentClient`) | Repository embeddings and semantic search | Implemented |
| Operational Store | SQLite (`incidents.db`, `governance.db`) | Incident groups/timelines and remediation/audit ledger | Implemented |
| Packaging | Docker Compose & Helm Charts | Container images, service wiring, and K8s manifests | Implemented |
| Scale Database | PostgreSQL | Multi-replica persistence target | Planned |

## Current Implementation Scope

All core investigation modules are implemented and covered by automated Go, Python, and TypeScript verification:

- Read-only Kubernetes inspection (contexts, nodes, namespaces, pods, Deployments, ReplicaSets, StatefulSets, metrics, events, container logs, and service topology).
- Evidence-backed LangGraph diagnostics with SSE streaming (`<think>` separation) and inline eye-level AI panels.
- Local repository ChromaDB RAG (Terraform, Helm, Kubernetes YAML, Dockerfiles, and source code with Secret redaction).
- GitLab & GitHub Actions pipeline inspection, recurring failure detection, and redacted job log analysis.
- Prometheus, Grafana, Loki, and OpenTelemetry observability correlation + SQLite incident management.
- Multi-step workflows, dry-run remediation proposals, explicit human approval queue, Bearer RBAC, and rate limiting.

Refer to [Implementation Status](development/implementation-status.md) and [Project Roadmap](development/project-roadmap.md) for current details and remaining production/Kubernetes items.

## Security Principles

DevOps Intelligence follows these core principles:

1. Read-only infrastructure access by default (`REMEDIATION_EXECUTION_ENABLED=false`).
2. No destructive operations without explicit validation, dry-run preview, and human approval.
3. Automatic redaction of credentials and secrets before LLM prompts or vector indexing.
4. Clear UI separation between executed read-only checks, AI explanations, unexecuted commands, and warnings.
5. Auditable execution ledger in SQLite (`governance.db`).

See [Security and Safety](security-and-safety.md) for the full policy.

---

**Project:** DevOps Intelligence  
**Documentation Status:** Updated for Implemented Platform (Phases 1–3, 5–8, 10 Complete; Phases 4, 9, 11 Partial)  
**Maintained by:** DevOps Intelligence Project
