# DevOps Intelligence — Setup and Installation Guide

**Document Type:** Installation Guide  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Updated for Unified Root `.env`, Lifecycle CLI, and Docker Packaging

---

## 1. Overview

This guide explains how to set up and run **DevOps Intelligence** locally on macOS (or Linux), either natively with the unified `Makefile` / `scripts/devctl.sh` CLI or with Docker Compose.

The platform runs three application services backed by a local LLM runtime:

- **Frontend (`frontend/`):** React 19 + TypeScript + Vite (`http://localhost:5175`)
- **AI Agent Backend (`ai-agent/`):** Python 3.12 + FastAPI + LangGraph + ChromaDB + SQLite (`http://127.0.0.1:8000`)
- **DevOps Engine (`devops-engine/`):** Go `1.26.4` + Kubernetes `client-go v0.35.1` + CI/CD & Telemetry clients (`http://127.0.0.1:8080`)
- **Local LLM Runtime:** Ollama (`http://localhost:11434`) or OpenAI-compatible `llama.cpp` server (`http://127.0.0.1:8081`)

---

## 2. Prerequisites

| Software | Requirement / Purpose |
|---|---|
| Git | Source control |
| Node.js & npm | Frontend build & Vite dev server |
| Python 3.12 | AI Agent virtual environment (`.venv`) |
| Go `1.26+` | Go DevOps Engine |
| Ollama or `llama.cpp` | Local LLM inference (`qwen3:4b` default) |
| `kubectl` & Minikube | Optional — required only for live cluster inspection |
| Docker & Helm | Optional — required for containerized/Helm workflows |

---

## 3. Recommended Setup (`make` Lifecycle CLI)

### 3.1 Clone & Initialize Root Configuration

```bash
git clone https://github.com/akshayraina999/devops-intelligence.git
cd devops-intelligence
cp .env.example .env
```

Review `.env` at the repository root. Both `ai-agent` and `scripts/devctl.sh` read this single root `.env` file (`ai-agent/app/core/config.py` loads root `.env` with fallback to `ai-agent/.env`). Key settings:

| Variable | Default | Purpose |
|---|---|---|
| `LLM_PROVIDER` | `ollama` | `ollama` or `llamacpp` |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | Ollama API base URL |
| `OLLAMA_MODEL` | `qwen3:4b` | Active Ollama model (can be switched live from UI) |
| `LLAMACPP_BASE_URL` | `http://127.0.0.1:8081` | OpenAI-compatible `llama.cpp` server base URL |
| `DEVOPS_ENGINE_URL` | `http://127.0.0.1:8080` | Go engine URL |
| `GITLAB_TOKEN` / `GITHUB_TOKEN` | unset | Optional CI/CD tokens for private repos or GitHub job logs |
| `PROMETHEUS_URL` / `LOKI_URL` / `GRAFANA_URL` / `OTEL_URL` | unset | Optional observability endpoints |
| `REMEDIATION_EXECUTION_ENABLED` | `false` | Keeps all approved remediations dry-run unless explicitly enabled |

### 3.2 Install Dependencies (`make setup`)

```bash
make setup
```

This creates `ai-agent/.venv` (Python 3.12), installs `requirements.txt`, installs `frontend/node_modules`, and verifies/downloads Go dependencies.

### 3.3 Configure Local LLM

**Option A — Ollama (default):**

```bash
ollama serve
ollama pull qwen3:4b
ollama list
```

**Option B — `llama.cpp` server:**

Start `llama-server` on port `8081` (e.g., `llama-server -m <model.gguf> --port 8081`) and set `LLM_PROVIDER=llamacpp` in `.env`. Live model discovery and switching work in both the `AI Assistant` model bar and `Settings`.

### 3.4 Run Precheck & Start Services

```bash
make precheck     # Checks Go, Python, Node, ports (8080/8000/5175), Docker/kubectl, and LLM
make start        # Runs precheck and starts all 3 services in foreground
# OR:
make start-bg     # Starts detached in background (.dev-pids/ and .dev-logs/)
make status       # Inspects running PIDs, health endpoints, and model runtime
make logs         # Tails service logs (or: make logs SVC=ai-agent)
make stop         # Stops background services
```

Open `http://localhost:5175` in your browser.

---

## 4. Docker Compose Quick Start

```bash
cp infrastructure/docker/.env.example infrastructure/docker/.env
make docker-up
```

See [infrastructure/docker/README.md](../../infrastructure/docker/README.md) and [infrastructure/helm/devops-intelligence/values.yaml](../../infrastructure/helm/devops-intelligence/values.yaml) for container and Helm deployment configuration.

---

## 5. Manual Component Setup (Alternative)

If you prefer running each service in separate terminals:

```bash
# Terminal 1 — Go DevOps Engine
cd devops-engine
go mod download
go run ./cmd/server

# Terminal 2 — Python AI Backend
cd ai-agent
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload

# Terminal 3 — React Frontend
cd frontend
npm install
npm run dev
```

---

## 6. Verification & Tests

Run the full automated suite from the repository root:

```bash
make test
```

Or run per-component checks:

```bash
# Go DevOps Engine
cd devops-engine && go test -count=1 ./... && go vet ./... && go build ./...

# Python AI Agent
cd ai-agent && .venv/bin/python -m unittest discover -s tests -v

# Frontend TypeScript & Vite build
cd frontend && ./node_modules/.bin/tsc --noEmit && npm run build
```

Quick API health checks:

```bash
curl -fsS http://127.0.0.1:8080/health
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:8000/api/v1/ai/health
curl -fsS http://127.0.0.1:8080/api/v1/clusters/contexts
```

---

## 7. Security & Troubleshooting Notes

- Never commit `.env`, `ai-agent/.data/`, `ai-agent/.chroma/`, or `.dev-logs/` (already excluded in `.gitignore`).
- Keep `REMEDIATION_EXECUTION_ENABLED=false` unless testing gated allowlisted cluster execution intentionally.
- If `lsof -i :8000`, `:8080`, or `:5175` reports ports already in use, stop existing background processes with `make stop` (or `make destroy` to clean `.dev-pids/` and `.dev-logs/`).

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update when startup tooling, configuration variables, or prerequisites change.
