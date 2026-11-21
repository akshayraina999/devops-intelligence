# DevOps Intelligence — Setup and Installation Guide

**Document Type:** Installation Guide  
**Version:** 1.0  
**Status:** Initial Development Setup

---

## 1. Overview

This guide explains how to set up DevOps Intelligence on a local development machine.

The initial supported development environment is macOS on Apple Silicon.

The platform consists of:

- React frontend.
- Python FastAPI backend.
- Go DevOps Engine.
- Ollama local LLM runtime.
- Minikube Kubernetes cluster.

PostgreSQL, ChromaDB, and the observability stack will be introduced in later development phases.

## 2. Prerequisites

### Hardware

- Apple Silicon Mac recommended.
- 16 GB unified memory recommended for the initial local model.
- Sufficient disk space for dependencies, container images, and LLM models.

### Required software

| Software | Purpose |
|---|---|
| Git | Source control |
| Node.js and npm | Frontend |
| Python 3.12 | AI backend |
| Go | DevOps Engine |
| Ollama | Local AI inference |
| kubectl | Kubernetes management |
| Minikube | Local Kubernetes cluster |
| Docker | Container workflows |
| Helm | Kubernetes application packaging |

Install compatible versions using their official installation instructions.

## 3. Clone the Repository

Clone the project repository:

```bash
git clone https://github.com/akshayraina999/devops-intelligence.git
```

Navigate into the project:

```bash
cd devops-intelligence
```

Verify the project structure:

```bash
ls
```

Expected top-level directories:

```text
ai-agent/
database/
devops-engine/
docs/
frontend/
infrastructure/
scripts/
```

If the repository is not yet published, use the local project directory instead.

## 4. Frontend Setup

Navigate to the frontend:

```bash
cd frontend
```

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Open the frontend:

http://localhost:5175

Build the application:

```bash
npm run build
```

Return to the project root:

```bash
cd ..
```

## 5. Python AI Backend Setup

Navigate to the AI backend:

```bash
cd ai-agent
```

Create a Python virtual environment if one does not already exist:

```bash
python3.12 -m venv .venv
```

Activate it:

```bash
source .venv/bin/activate
```

Install dependencies:

```bash
pip install -r requirements.txt
```

Create the local environment configuration:

```bash
cp .env.example .env
```

Review `.env` and configure the required values.

The initial configuration includes:

- Application name and version.
- Ollama base URL.
- Ollama model name.
- Allowed frontend origin.

For the current local development setup, the frontend origin is:

```text
http://localhost:5175
```

The Ollama configuration uses:

```text
http://localhost:11434
```

Start FastAPI:

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Verify:

```bash
curl http://127.0.0.1:8000/health
```

Return to the project root:

```bash
cd ..
```

## 6. Ollama Setup

Install Ollama using its official macOS installation instructions:

https://ollama.com/download

Verify the installation:

```bash
ollama --version
```

Ensure the Ollama service is running.

Download the initial model:

```bash
ollama pull qwen3:8b
```

Verify the model:

```bash
ollama list
```

Test the model:

```bash
ollama run qwen3:8b
```

Ask a simple question to confirm that inference works.

Exit the interactive session when finished.

Verify the Ollama API:

```bash
curl http://localhost:11434/api/tags
```

The Python backend uses Ollama for local model inference.

## 7. Go DevOps Engine Setup

Navigate to the Go engine:

```bash
cd devops-engine
```

Verify Go:

```bash
go version
```

Download dependencies:

```bash
go mod download
```

Verify dependencies and source code:

```bash
go mod tidy
go test ./...
```

Start the API server:

```bash
go run ./cmd/server
```

Verify the API:

```bash
curl http://127.0.0.1:8080/health
```

Return to the project root:

```bash
cd ..
```

## 8. Kubernetes Setup

Install kubectl and Minikube using their official installation instructions.

Verify kubectl:

```bash
kubectl version --client
```

Verify Minikube:

```bash
minikube version
```

Start the local cluster:

```bash
minikube start
```

Check cluster status:

```bash
minikube status
```

Check the active context:

```bash
kubectl config current-context
```

Check node readiness:

```bash
kubectl get nodes
```

The local development cluster should be accessible through the `minikube` context.

The Go DevOps Engine reads Kubernetes contexts from the user's kubeconfig.

## 9. Helm Setup

Install Helm using its official installation instructions:

https://helm.sh/docs/intro/install/

Verify:

```bash
helm version
```

Helm will be used in later phases to package and deploy DevOps Intelligence.

## 10. Running the Complete Application

Start each service in a separate terminal.

### Terminal 1 — Ollama

Ensure Ollama is running and the `qwen3:8b` model is available.

### Terminal 2 — FastAPI

```bash
cd ~/Workspace/devops-intelligence/ai-agent

source .venv/bin/activate

uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

### Terminal 3 — Go DevOps Engine

```bash
cd ~/Workspace/devops-intelligence/devops-engine

go run ./cmd/server
```

### Terminal 4 — React Frontend

```bash
cd ~/Workspace/devops-intelligence/frontend

npm run dev
```

Open:

http://localhost:5175

## 11. Service Verification

Verify the following endpoints:

| Component | Verification |
|---|---|
| Frontend | http://localhost:5175 |
| FastAPI | `curl http://127.0.0.1:8000/health` |
| Go Engine | `curl http://127.0.0.1:8080/health` |
| Ollama | `curl http://localhost:11434/api/tags` |
| Kubernetes | `kubectl get nodes` |

Verify Kubernetes integration through the Go API:

```bash
curl http://127.0.0.1:8080/api/v1/clusters/contexts
```

Then verify resource inspection:

```bash
curl http://127.0.0.1:8080/api/v1/clusters/minikube/nodes
```

A successful response confirms that the Go Engine can retrieve node information from the selected context.

## 12. Environment and Security Notes

- Never commit `.env` files.
- Never commit kubeconfig files.
- Never commit credentials or access tokens.
- Keep local services bound to loopback interfaces during development.
- Do not expose local development APIs publicly.
- Do not pass Kubernetes credentials or Secret values to Ollama.
- Use read-only Kubernetes permissions for infrastructure inspection.
- Do not enable infrastructure-changing operations.

## 13. Troubleshooting

### Port already in use

Check which process is using the port:

```bash
lsof -i :8000
lsof -i :8080
lsof -i :5175
```

Resolve the port conflict or configure a different port consistently across the relevant services.

### Python dependency problems

Activate the virtual environment and reinstall dependencies:

```bash
cd ai-agent
source .venv/bin/activate
pip install -r requirements.txt
```

### Go dependency problems

```bash
cd devops-engine
go mod tidy
go test ./...
```

### Ollama unavailable

```bash
ollama list
curl http://localhost:11434/api/tags
```

Ensure the Ollama application or service is running.

### Kubernetes unavailable

```bash
minikube status
kubectl config get-contexts
kubectl get nodes
```

Ensure the selected context points to a reachable cluster.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update when installation requirements or local development procedures change.