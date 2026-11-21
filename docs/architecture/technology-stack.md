# DevOps Intelligence — Technology Stack

**Document Type:** Technology Stack Specification  
**Version:** 1.0  
**Status:** Initial specification

---

## 1. Overview

DevOps Intelligence uses a combination of frontend, backend, infrastructure, AI, and observability technologies.

The stack is designed around:

- Local-first development.
- Open-source technologies where practical.
- Modular architecture.
- Kubernetes-native integrations.
- AI-assisted operational investigations.
- Future cloud deployment.

Technologies are introduced incrementally rather than all at once.

## 2. Frontend Technologies

| Technology | Purpose | Status |
|---|---|---|
| React | UI component framework | Implemented |
| TypeScript | Type safety | Implemented |
| Vite | Frontend development and build tooling | Implemented |
| Lucide React | UI icons | Selected |
| React Markdown | Render AI responses | Implemented |
| remark-gfm | Markdown tables and GitHub-style formatting | Implemented |

### Responsibilities

- Build the application dashboard.
- Display Kubernetes resources.
- Provide the AI Assistant interface.
- Display investigation results.
- Communicate with backend APIs.
- Support responsive layouts.

## 3. Python Backend Technologies

| Technology | Purpose | Status |
|---|---|---|
| Python 3.12 | Backend programming language | Implemented |
| FastAPI | REST API framework | Implemented |
| Uvicorn | ASGI application server | Implemented |
| Pydantic | Request and response validation | Implemented |
| HTTPX | Asynchronous HTTP communication | Implemented |
| LangGraph | AI workflow orchestration | Planned |
| python-dotenv / pydantic-settings | Environment configuration | Implemented |

### Responsibilities

- Expose AI APIs.
- Handle model communication.
- Orchestrate investigations.
- Manage AI workflow state.
- Integrate infrastructure tools.
- Process retrieved evidence.

## 4. Go DevOps Engine Technologies

| Technology | Purpose | Status |
|---|---|---|
| Go | Infrastructure integration service | Implemented |
| Kubernetes client-go | Kubernetes API integration | Implemented |
| Kubernetes API | Resource discovery and inspection | Implemented |
| net/http | REST API server | Implemented |

### Kubernetes dependencies

- `k8s.io/api`
- `k8s.io/apimachinery`
- `k8s.io/client-go`

The Kubernetes dependencies currently use version `v0.35.1`.

### Responsibilities

- Discover Kubernetes contexts.
- Verify cluster connectivity.
- Retrieve nodes and namespaces.
- Retrieve pods and events.
- Provide infrastructure information through REST APIs.

## 5. AI and Model Technologies

| Technology | Purpose | Status |
|---|---|---|
| Ollama | Local LLM runtime | Implemented |
| qwen3:8b | Initial local language model | Implemented |
| LangGraph | Multi-step AI workflows | Planned |
| Retrieval-Augmented Generation (RAG) | Evidence-based knowledge retrieval | Planned |
| ChromaDB | Vector storage and semantic retrieval | Planned |

### AI design principles

- Use local inference during initial development.
- Ground infrastructure answers in retrieved evidence.
- Distinguish observed facts from hypotheses.
- Never fabricate infrastructure state.
- Do not send credentials or secrets to the model.
- Require human approval for future remediation actions.

## 6. Database and Storage Technologies

| Technology | Purpose | Status |
|---|---|---|
| PostgreSQL | Persistent application data | Planned |
| ChromaDB | Vector embeddings and retrieval | Planned |
| Local filesystem | Initial configuration and development data | In use |

### Planned PostgreSQL data

- Investigation history.
- Application settings.
- Integration metadata.
- Audit records.
- Future user and access-control data.

### Planned ChromaDB data

- Repository documentation.
- Source-code chunks.
- Infrastructure configuration.
- Indexed technical knowledge.

## 7. Kubernetes and Infrastructure Technologies

| Technology | Purpose | Status |
|---|---|---|
| Kubernetes | Container orchestration platform | Integrated through Minikube |
| Minikube | Local Kubernetes environment | Running |
| Docker | Container runtime and image building | Available through Minikube |
| Helm | Application packaging and deployment | Selected |
| AWS EKS | Future cloud Kubernetes deployment | Planned |
| Terraform | Infrastructure provisioning integration | Planned |

### Responsibilities

- Run the platform locally.
- Validate Kubernetes integrations.
- Containerize application services.
- Deploy the platform through Helm.
- Prepare for future cloud deployment.

## 8. CI/CD and Repository Integrations

| Technology | Purpose | Status |
|---|---|---|
| Git | Source control | In use |
| GitHub | Project repository hosting | In use |
| GitLab API | Pipeline investigation | Planned |
| GitHub Actions | Future CI/CD integration | Planned |
| Terraform | Infrastructure configuration analysis | Planned |

The platform will eventually analyze pipeline failures, build logs, repository changes, and infrastructure configuration.

## 9. Observability Technologies

| Technology | Purpose | Status |
|---|---|---|
| Prometheus | Metrics collection | Planned |
| Grafana | Metrics visualization | Planned |
| Loki | Log aggregation | Planned |
| OpenTelemetry | Distributed tracing and instrumentation | Planned |

These components will provide evidence for incident investigation and service-health analysis.

## 10. Development Environment

| Component | Current Configuration |
|---|---|
| Operating System | macOS |
| Hardware | MacBook Air M5, 16 GB unified memory |
| Frontend runtime | Node.js |
| Python | 3.12 |
| Go | 1.26.4 |
| Kubernetes | Minikube |
| Local LLM runtime | Ollama |
| Initial model | qwen3:8b |

Versions may change as the project evolves. Exact dependency versions should be maintained in the relevant package and module files.

## 11. Technology Selection Principles

New technologies should be evaluated against the following criteria:

1. Compatibility with the existing architecture.
2. Security and operational reliability.
3. Local development feasibility.
4. Resource consumption.
5. Ease of integration.
6. Maintainability.
7. Open-source availability where practical.
8. Suitability for future production deployment.

Avoid introducing dependencies unless they solve a defined project requirement.

## 12. Future Technology Considerations

The following areas may be evaluated as the platform matures:

- Authentication and authorization.
- Secrets management.
- Distributed task execution.
- Event-driven investigation workflows.
- Additional LLM providers.
- Cloud infrastructure integrations.
- Policy-based remediation approval.
- Multi-cluster management.

These are potential extensions, not current implementation commitments.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update when dependencies, technology choices, or implementation status change.