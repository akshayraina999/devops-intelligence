# DevOps Intelligence — Development Guide

**Document Type:** Developer Guide  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Updated for Unified `Makefile` CLI, Automated Suites, and Implemented Architecture

---

## 1. Overview

This guide covers repository layout, environment setup, coding conventions, test commands, and Git workflow for **DevOps Intelligence**.

Services:
1. **React Frontend (`frontend/`):** React 19 + TypeScript + Vite (`http://localhost:5175`)
2. **Python AI Backend (`ai-agent/`):** FastAPI + LangGraph + ChromaDB + SQLite (`http://127.0.0.1:8000`)
3. **Go DevOps Engine (`devops-engine/`):** Go REST API + `client-go v0.35.1` (`http://127.0.0.1:8080`)

---

## 2. Project Structure

```text
devops-intelligence/
├── .env.example                    # Unified root environment template
├── .github/workflows/ci.yml        # Automated Go, Python, and Frontend CI
├── Makefile                        # Unified lifecycle & test commands
├── README.md
├── ai-agent/
│   ├── app/
│   │   ├── advanced/               # Multi-step workflows, dry-run remediations, governance.db
│   │   ├── agent/                  # LangGraph single-turn graph, intent router, tools
│   │   ├── api/routes/             # /ai, /repos, /incidents, /advanced
│   │   ├── core/                   # Root .env config, RBAC security & rate limiting
│   │   ├── incidents/              # Multi-signal correlator & incidents.db
│   │   ├── rag/                    # ChromaDB PersistentClient, parser, embeddings
│   │   └── services/               # DevOps Engine client & Ollama/llama.cpp provider
│   ├── tests/                      # Python unittest suites (test_*.py)
│   ├── Dockerfile
│   └── requirements.txt
├── devops-engine/
│   ├── cmd/server/                 # HTTP server & tests
│   ├── internal/
│   │   ├── cicd/                   # GitLab & GitHub Actions client
│   │   ├── kubernetes/             # Kubeconfig discovery, pods, workloads, metrics, topology
│   │   ├── observability/          # Prometheus, Loki, Grafana, OpenTelemetry clients
│   │   └── security/               # Bearer RBAC & rate limiting middleware
│   ├── Dockerfile
│   └── go.mod
├── docs/                           # Architecture, API, Setup, Roadmap, Status, Checklists
├── frontend/
│   ├── public/favicon.svg
│   ├── src/
│   │   ├── components/             # Explorer, Copilot, InlineAiAnalysis, CI/CD, Obs, Studio, Settings, ui/
│   │   ├── services/               # REST & SSE API clients
│   │   └── styles/                 # tokens.css (Light/Dark) & system.css
│   ├── Dockerfile
│   └── package.json
├── infrastructure/
│   ├── docker/                     # docker-compose.yml & .env.example
│   └── helm/devops-intelligence/   # Helm chart, RBAC & deployment templates
└── scripts/devctl.sh               # Service lifecycle automation
```

---

## 3. Common Commands (`Makefile`)

```bash
cp .env.example .env    # Configure root environment (qwen3:4b default)
make setup              # Initialize .venv, npm install, go mod download
make precheck           # Validate Go, Python, Node, ports, kubectl, and LLM availability
make start              # Start all 3 services in foreground
make start-bg           # Start detached (.dev-pids/ and .dev-logs/)
make status             # Inspect service PIDs, health checks, and model status
make logs               # Tail service logs (pass SVC=ai-agent to filter)
make stop               # Stop background services
make test               # Run Go, Python, and Frontend checks together
```

---

## 4. Testing Guidelines

### All Components

```bash
make test
```

### Individual Suites

```bash
# Go DevOps Engine
cd devops-engine
go test -count=1 ./... && go vet ./... && go build ./...

# Python AI Agent (9 unittest test modules)
cd ai-agent
.venv/bin/python -m unittest discover -s tests -v

# Frontend TypeScript & Vite Production Build
cd frontend
./node_modules/.bin/tsc --noEmit && npm run build
```

---

## 5. Coding & Git Conventions

- **Frontend:** Functional React components, TypeScript interfaces in `src/services/`, theme colors exclusively via CSS custom properties in [tokens.css](../../frontend/src/styles/tokens.css), shared notices/badges/modals from `src/components/ui/`.
- **Python:** Type hints, Pydantic schemas, async HTTPX calls, strict redaction before LLM prompts, and `REMEDIATION_EXECUTION_ENABLED=false` safety defaults.
- **Go:** Standard `gofmt`, explicit error wrapping, context timeouts, and isolated `client-go` client creation per target cluster context.
- **Do not commit:** `.env`, `.data/`, `.chroma/`, `.dev-pids/`, `.dev-logs/`, `.venv/`, `node_modules/`, or `frontend/dist/`.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update when repository structure, tooling, or test commands change.
