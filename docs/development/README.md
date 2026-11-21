# DevOps Intelligence — Development Guide

**Document Type:** Developer Guide  
**Version:** 1.0  
**Status:** Active Development

---

## 1. Overview

This document describes the local development environment, application startup procedures, coding standards, testing practices, and development workflow for DevOps Intelligence.

The project consists of three primary application components:

1. React frontend.
2. Python AI backend.
3. Go DevOps Engine.

Ollama provides local AI inference, while Minikube provides the local Kubernetes environment.

## 2. Project Structure

```text
devops-intelligence/
├── ai-agent/
│   ├── app/
│   ├── tests/
│   ├── .env.example
│   ├── requirements.txt
│   └── ...
│
├── database/
│
├── devops-engine/
│   ├── cmd/
│   │   └── server/
│   ├── internal/
│   │   └── kubernetes/
│   ├── go.mod
│   └── ...
│
├── docs/
│   ├── api/
│   ├── architecture/
│   ├── development/
│   └── setup/
│
├── frontend/
│   ├── src/
│   ├── public/
│   ├── package.json
│   └── ...
│
├── infrastructure/
├── scripts/
├── .gitignore
└── README.md
```

The structure may evolve as new modules are introduced.

## 3. Prerequisites

### Hardware

- Apple Silicon Mac.
- Minimum 16 GB unified memory recommended for the initial local model setup.
- Sufficient free disk space for models, dependencies, and container images.

### Software

| Software | Purpose |
|---|---|
| macOS | Development operating system |
| Git | Source control |
| Node.js and npm | Frontend development |
| Python 3.12 | AI backend |
| Go | DevOps Engine |
| Ollama | Local LLM runtime |
| Minikube | Local Kubernetes |
| Docker | Container workflows |
| kubectl | Kubernetes administration |
| Helm | Kubernetes packaging |

Use the versions documented in the project configuration and technology-stack document.

## 4. Local Environment Configuration

### Frontend

Navigate to the frontend directory:

```bash
cd ~/Workspace/devops-intelligence/frontend
```

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Current development URL:

`http://localhost:5175`

Vite may select another port if the configured port is already occupied.

Build the frontend:

```bash
npm run build
```

### Python AI Backend

Navigate to:

```bash
cd ~/Workspace/devops-intelligence/ai-agent
```

Activate the existing virtual environment:

```bash
source .venv/bin/activate
```

Install dependencies when required:

```bash
pip install -r requirements.txt
```

Start FastAPI:

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Backend URL:

`http://127.0.0.1:8000`

Health check:

```bash
curl http://127.0.0.1:8000/health
```

### Go DevOps Engine

Navigate to:

```bash
cd ~/Workspace/devops-intelligence/devops-engine
```

Format source code:

```bash
gofmt -w .
```

Run tests:

```bash
go test ./...
```

Start the API server:

```bash
go run ./cmd/server
```

Go API URL:

`http://127.0.0.1:8080`

Health check:

```bash
curl http://127.0.0.1:8080/health
```

### Ollama

Check whether Ollama is running:

```bash
curl http://localhost:11434/api/tags
```

Check the available model:

```bash
ollama list
```

The initial model is:

`qwen3:8b`

### Minikube

Check cluster status:

```bash
minikube status
```

Check the current Kubernetes context:

```bash
kubectl config current-context
```

Check node status:

```bash
kubectl get nodes
```

The current local development cluster uses the `minikube` context.

## 5. Running the Complete Application

The initial development environment uses separate terminal sessions.

| Terminal | Component | Command |
|---|---|---|
| Terminal 1 | Ollama | Ensure the Ollama service is running |
| Terminal 2 | FastAPI | `uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload` |
| Terminal 3 | Go Engine | `go run ./cmd/server` |
| Terminal 4 | React | `npm run dev` |

Run each command from its respective component directory.

Once all services are running, open:

`http://localhost:5175`

## 6. Environment Variables

Environment-specific configuration must be kept outside source control.

Use `.env.example` to document required variables without including real credentials.

Typical backend configuration includes:

- Application name.
- Application version.
- Ollama base URL.
- Ollama model name.
- Frontend allowed origin.

Do not commit `.env` files containing local configuration or secrets.

## 7. Coding Standards

### General

- Write readable and maintainable code.
- Prefer small, focused modules.
- Avoid unnecessary dependencies.
- Use meaningful variable and function names.
- Handle errors explicitly.
- Keep configuration separate from application logic.
- Document non-obvious behavior.

### React and TypeScript

- Prefer functional React components.
- Use TypeScript types for API responses.
- Separate API communication from UI components.
- Avoid duplicating API logic.
- Handle loading, empty, and error states.
- Keep reusable components modular.

### Python

- Use type hints.
- Separate routes, schemas, services, and configuration.
- Use Pydantic for request validation.
- Use asynchronous operations for external HTTP communication where appropriate.
- Avoid exposing internal exceptions to API clients.
- Keep AI orchestration separate from infrastructure integrations.

### Go

- Follow standard Go conventions.
- Run gofmt before committing.
- Handle errors explicitly.
- Keep Kubernetes client logic separate from HTTP handlers.
- Use context timeouts for external requests.
- Avoid global mutable state.
- Keep API handlers focused.

## 8. Testing Guidelines

### Frontend

Run:

```bash
npm run build
```

Validate that:

- The application builds successfully.
- Navigation works.
- API requests reach the correct backend.
- Loading and error states are handled.
- Real backend data is displayed accurately.

### Python

Run the available automated tests:

```bash
pytest
```

Validate:

- Health endpoint.
- Model discovery.
- Ollama connectivity.
- AI chat behavior.
- Invalid request handling.
- Timeout and upstream failure behavior.

### Go

Run:

```bash
go test ./...
```

Validate:

- Context discovery.
- Context selection.
- Cluster connectivity.
- Node inspection.
- Namespace inspection.
- Pod inspection.
- Event inspection.
- Invalid context handling.
- API failure handling.

### Integration Testing

Verify the communication between:

- Frontend and FastAPI.
- Frontend and Go DevOps Engine.
- FastAPI and Ollama.
- FastAPI and Go DevOps Engine when integration is implemented.
- Go DevOps Engine and Kubernetes.

Never use mock data to claim that an actual infrastructure integration has been verified.

## 9. Git Workflow

Use focused changes and meaningful commit messages.

Suggested commit message format:

```text
feat: add Kubernetes deployment inspection
fix: handle invalid cluster contexts
docs: update API documentation
test: add pod inspection tests
refactor: simplify Kubernetes client initialization
```

Suggested branch naming:

```text
feature/kubernetes-explorer
feature/ai-investigation
feature/repository-ingestion
fix/api-error-handling
docs/project-architecture
```

Do not commit:

- `.env` files.
- Credentials.
- API tokens.
- Private keys.
- Local virtual environments.
- `node_modules`.
- Build artifacts.
- Local model files.

## 10. Development Workflow

For every new feature:

1. Identify the requirement.
2. Check the existing architecture.
3. Define the API contract if required.
4. Implement the smallest useful change.
5. Run relevant tests.
6. Verify the feature manually.
7. Update documentation.
8. Commit the changes.

Do not implement multiple unrelated features in one change.

## 11. Troubleshooting

### Frontend cannot connect to FastAPI

Check:

- FastAPI is running.
- The configured frontend API URL is correct.
- CORS allows the frontend origin.
- The backend port is available.

### Ollama connection failure

Check:

```bash
curl http://localhost:11434/api/tags
```

Verify the model is available:

```bash
ollama list
```

### Kubernetes API connection failure

Check:

```bash
kubectl config get-contexts
kubectl config current-context
kubectl get nodes
minikube status
```

Ensure the requested context is valid and accessible.

### Go dependency problems

Run:

```bash
cd ~/Workspace/devops-intelligence/devops-engine
go mod tidy
go test ./...
```

## 12. Development Principles

- Build incrementally.
- Verify every milestone.
- Prefer real integrations over simulated infrastructure data.
- Keep initial infrastructure access read-only.
- Never expose secrets to the AI model.
- Maintain clear boundaries between components.
- Update implementation status as features are completed.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update when development procedures or project tooling change.