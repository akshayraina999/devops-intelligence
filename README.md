# DevOps Intelligence

**An AI-powered platform for DevOps and SRE investigation, infrastructure visibility, and incident analysis.**

DevOps Intelligence is a local-first AI agent platform designed to help DevOps and SRE engineers investigate infrastructure problems, understand system behavior, analyze CI/CD failures, and identify potential root causes.

Instead of relying on a generic chatbot, the platform connects AI reasoning with real infrastructure data, engineering tools, repositories, and observability systems.

The goal is to build an engineering assistant that can investigate problems using evidence and provide actionable recommendations.

---

## Project Vision

Modern DevOps environments involve multiple disconnected systems:

- Kubernetes clusters
- CI/CD pipelines
- Git repositories
- Terraform and Helm configurations
- Metrics, logs, and traces
- Cloud infrastructure
- Incident management systems

Investigating a production issue often requires engineers to switch between several tools and manually correlate information.

DevOps Intelligence aims to bring these investigation workflows together through an AI-powered engineering platform.

## Key Capabilities

The following capabilities represent the overall project vision. Not all are implemented yet.

| Capability | Description | Status |
|---|---|---|
| AI Assistant | Ask engineering questions and investigate issues using an LLM | Implemented — initial |
| Kubernetes Inspection | Discover contexts, nodes, namespaces, pods, and events | Implemented |
| Root Cause Analysis | Correlate infrastructure evidence to identify likely causes | Planned |
| Repository Intelligence | Understand application code and infrastructure repositories | Planned |
| CI/CD Investigation | Analyze pipeline failures and deployment problems | Planned |
| Observability Analysis | Correlate metrics, logs, and traces | Planned |
| Incident Investigation | Build evidence-based incident timelines and reports | Planned |
| Remediation Recommendations | Recommend corrective actions with human approval | Planned |

## Architecture

The platform follows a modular architecture with three primary application layers.

```text
                 DevOps Engineer
                       |
                       v
              React + TypeScript
                  Frontend
                       |
                       v
               Python FastAPI
                  AI Backend
                       |
                 LangGraph
               (Planned)
                       |
          +------------+-------------+
          |            |             |
          v            v             v
       Ollama       Go DevOps      Knowledge
       Local LLM      Engine       Retrieval
                         |         (Planned)
                         v
                  Kubernetes API
                         |
                         v
                Infrastructure Data
```

### Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| AI Backend | Python, FastAPI |
| AI Orchestration | LangGraph — planned |
| LLM Runtime | Ollama |
| Initial Model | Qwen3 8B |
| DevOps Engine | Go |
| Kubernetes Integration | client-go |
| Relational Storage | PostgreSQL — planned |
| Vector Database | ChromaDB — planned |
| Containerization | Docker — planned |
| Deployment | Helm and Kubernetes — planned |

See [System Architecture](docs/architecture/system-architecture.md) and [Technology Stack](docs/architecture/technology-stack.md) for details.

## Current Implementation

The initial development phase has established the application foundation.

### Frontend

- React and TypeScript application.
- AI Assistant interface.
- Overview interface.
- Chat interaction with the Python backend.
- Local development server.

### AI Backend

- FastAPI application.
- Ollama integration.
- Local model availability endpoint.
- AI chat endpoint.
- DevOps-focused system instructions.

### Go DevOps Engine

- Kubernetes kubeconfig context discovery.
- Kubernetes API connectivity checks.
- Node inspection.
- Namespace inspection.
- Pod inspection.
- Event inspection.
- Local HTTP API.

### Current Development Environment

The application is being developed locally on Apple Silicon macOS.

| Component | Local Address |
|---|---|
| Frontend | http://localhost:5175 |
| AI Backend | http://127.0.0.1:8000 |
| Go DevOps Engine | http://127.0.0.1:8080 |
| Ollama | http://localhost:11434 |

These are development addresses, not production deployment endpoints.

## Getting Started

### Prerequisites

- macOS on Apple Silicon recommended.
- Git
- Node.js and npm
- Python 3.12
- Go
- Ollama
- kubectl
- Minikube

Docker and Helm are intended for later containerization and deployment phases.

### Clone the Repository

```bash
git clone <repository-url>
cd devops-intelligence
```

### Start the Frontend

```bash
cd frontend
npm install
npm run dev
```

### Start the AI Backend

```bash
cd ai-agent
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Review the `.env` configuration before starting the backend.

### Start the Go DevOps Engine

```bash
cd devops-engine
go mod download
go run ./cmd/server
```

### Start Ollama

Ensure Ollama is running and the configured model is available:

```bash
ollama pull qwen3:8b
ollama list
```

For detailed installation and startup instructions, see the [Setup Guide](docs/setup/README.md).

## Example Investigation Scenarios

The platform is being designed to support investigations such as:

**Kubernetes**
- Why is a pod in CrashLoopBackOff?
- Which containers have restarted frequently?
- Are there warning events affecting a workload?
- Which nodes are not Ready?

**CI/CD**
- Why did a pipeline fail?
- Which deployment stage introduced the failure?
- What changed between successful and unsuccessful deployments?

**Infrastructure as Code**
- What does this Terraform module provision?
- Are there configuration differences between environments?
- What could explain a failed Helm deployment?

**Observability**
- What changed before an increase in application latency?
- Can logs and metrics help identify the source of an incident?
- Which services might be affected?

These are intended investigation scenarios, not claims that every integration is already available.

## Security and Safety

Security is a core design requirement.

- Infrastructure inspection is read-only by default.
- Kubernetes credentials remain outside the LLM prompt.
- Sensitive values must not be exposed to AI models.
- Recommendations must be supported by available evidence.
- Infrastructure-changing operations require explicit human approval.
- Production-impacting operations are not part of the initial implementation.

See [Security and Safety](docs/security-and-safety.md).

## Roadmap

The development roadmap includes:

1. Project foundation and application setup.
2. AI backend and local LLM integration.
3. AI Assistant and investigation workflows.
4. Go DevOps Engine and Kubernetes integration.
5. Repository intelligence and RAG.
6. Observability integration.
7. Incident investigation and correlation.
8. Docker and Helm deployment.
9. Advanced AI agent workflows.
10. Security, authentication, and authorization.
11. Cloud deployment and production readiness.

See [Project Roadmap](docs/development/project-roadmap.md) for the detailed milestones.

## Documentation

| Document | Description |
|---|---|
| [Project Requirements](docs/project-requirements.md) | Product requirements and objectives |
| [System Architecture](docs/architecture/system-architecture.md) | Architecture and component interactions |
| [Technology Stack](docs/architecture/technology-stack.md) | Technology choices |
| [Project Workflow](docs/architecture/project-workflow.md) | Investigation workflow |
| [Security and Safety](docs/security-and-safety.md) | Security principles and controls |
| [API Reference](docs/api/README.md) | Available API endpoints |
| [Development Guide](docs/development/README.md) | Development practices |
| [Implementation Status](docs/development/implementation-status.md) | Current implementation progress |
| [Project Roadmap](docs/development/project-roadmap.md) | Planned development phases |
| [Setup Guide](docs/setup/README.md) | Installation and local setup |

For the complete documentation index, see [docs/README.md](docs/README.md).

---

## Development Philosophy

DevOps Intelligence is being developed with the following principles:

- **Evidence first:** AI conclusions must be grounded in actual infrastructure or repository data.
- **Modular architecture:** Keep AI orchestration, infrastructure integrations, and presentation separate.
- **Local first:** Support local development and inference before introducing cloud dependencies.
- **Security by design:** Protect credentials and enforce least-privilege access.
- **Human controlled:** Engineers remain responsible for approving infrastructure changes.
- **Incremental delivery:** Implement and verify capabilities in stages.

---

**Project Status:** Active Development  
**License:** To be determined