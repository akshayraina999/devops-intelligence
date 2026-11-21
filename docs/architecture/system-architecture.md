# DevOps Intelligence — System Architecture

**Document Type:** Technical Architecture Document  
**Version:** 1.0  
**Status:** Initial architecture specification

---

## 1. Overview

DevOps Intelligence follows a modular architecture consisting of three primary application layers:

1. Frontend — user interface and interaction.
2. AI Backend — intelligence, reasoning, and workflow orchestration.
3. DevOps Engine — infrastructure data collection and external integrations.

Supporting services provide model inference, persistence, semantic retrieval, metrics, logging, and tracing.

The architecture separates AI reasoning from infrastructure access. This makes the system easier to maintain, test, secure, and extend.

## 2. High-Level Architecture

```text
                     DEVOPS ENGINEER
                            |
                            v
                 +----------------------+
                 |    React Frontend    |
                 |                      |
                 |  Overview Dashboard  |
                 |  AI Assistant        |
                 |  Cluster Explorer    |
                 |  Repository Explorer |
                 |  CI/CD Pipelines     |
                 |  Observability       |
                 |  Incident Center     |
                 +----------+-----------+
                            |
                       HTTP / REST
                            |
              +-------------+-------------+
              |                           |
              v                           v
    +---------------------+     +---------------------+
    |    Python Backend   |     |   Go DevOps Engine  |
    |                     |     |                     |
    |      FastAPI        |     |      Go REST API    |
    |      LangGraph      |---->|      client-go      |
    |      AI Workflows   |     |                     |
    |      RAG            |     | Kubernetes          |
    +----------+----------+     | GitLab (planned)     |
               |                | Prometheus (planned) |
               |                +---------------------+
               |
       +-------+--------+
       |                |
       v                v
 +-----------+    +-------------+
 |  Ollama   |    |  ChromaDB   |
 |           |    |             |
 | qwen3:8b  |    | Vector RAG  |
 +-----------+    +-------------+

       PostgreSQL — Application Persistence (planned)

       Observability:
       Prometheus | Grafana | Loki | OpenTelemetry
```

This represents the intended architecture. Components marked planned will be integrated in later development phases.

## 3. Frontend Layer

**Technology:** React + TypeScript + Vite

The frontend is responsible for user interaction and displaying operational information.

### Main modules

| Module | Responsibility |
|---|---|
| Overview | Overall platform and integration status |
| AI Assistant | Natural-language investigation interface |
| Cluster Explorer | Kubernetes resource inspection |
| Repository Explorer | Repository and configuration analysis |
| CI/CD Pipelines | Pipeline and job investigation |
| Observability | Metrics, logs, and traces |
| Incident Center | Incident investigation and history |
| Settings | Application and integration configuration |

### Global cluster selection

A global cluster selector will be available in the application header.

It will:

- List all configured Kubernetes contexts.
- Display connectivity status.
- Allow users to select a target context.
- Keep unavailable contexts visible.
- Persist the application selection independently of kubeconfig.
- Ensure every Kubernetes request targets the explicitly selected context.

The frontend must never communicate directly with Kubernetes using credentials.

## 4. Python AI Backend

**Technology:** Python + FastAPI + LangGraph

The Python backend is responsible for AI-related operations and investigation orchestration.

### Responsibilities

- Handle AI Assistant requests.
- Validate user questions and investigation scope.
- Determine which operational data is required.
- Orchestrate investigation steps.
- Call approved DevOps tools.
- Communicate with Ollama.
- Retrieve relevant repository/documentation information.
- Analyze evidence and generate findings.
- Return structured investigation results.

### LangGraph

LangGraph will coordinate multi-step workflows.

For example, a Kubernetes investigation may follow this sequence:

```text
User Question
     |
     v
Understand Intent
     |
     v
Identify Target Cluster
     |
     v
Determine Required Evidence
     |
     v
Retrieve Kubernetes Resources
     |
     v
Retrieve Events and Logs
     |
     v
Analyze Evidence
     |
     v
Generate Findings
     |
     v
Recommend Next Steps
```

The actual workflow will depend on the user's question and available integrations.

## 5. Go DevOps Engine

**Technology:** Go + Kubernetes client-go

The Go engine is responsible for retrieving operational data from infrastructure platforms.

It provides a controlled API layer between the application and external DevOps systems.

### Kubernetes responsibilities

- Discover kubeconfig contexts.
- Check API server connectivity.
- Retrieve Kubernetes version information.
- List nodes.
- List namespaces.
- List pods.
- List events.
- Inspect deployments and other workloads in future phases.

### Future integrations

- GitLab pipeline APIs
- Prometheus queries
- Additional infrastructure providers
- Cloud platform APIs

### Context isolation

Every Kubernetes request must explicitly specify the target context.

The engine must construct a Kubernetes client for the requested context without modifying the user's active kubectl context.

### Read-only behavior

The initial engine will only perform inspection operations.

No Kubernetes resource mutation or destructive operation will be exposed.

## 6. LLM and AI Runtime

**Technology:** Ollama  
**Initial Model:** qwen3:8b

Ollama provides local model inference.

The Python backend communicates with Ollama using its HTTP API.

Responsibilities:

- Generate AI responses.
- Interpret retrieved operational evidence.
- Explain possible root causes.
- Generate investigation summaries.
- Recommend diagnostic steps.

The model must receive sanitized operational information only.

Credentials, tokens, private keys, and raw secrets must never be passed to the model.

## 7. Data and Persistence Layer

### PostgreSQL

Planned responsibilities:

- Investigation history
- Application settings
- Integration metadata
- User information when authentication is introduced
- Audit records

### ChromaDB

Planned responsibilities:

- Repository document embeddings
- Documentation indexing
- Semantic search
- Retrieval of relevant source-code and configuration sections

The original repository remains the source of truth. ChromaDB is an indexed retrieval layer.

## 8. Observability Stack

The following components will support future operational intelligence.

| Component | Responsibility |
|---|---|
| Prometheus | Metrics collection and querying |
| Grafana | Metrics dashboards |
| Loki | Centralized log storage and querying |
| OpenTelemetry | Trace instrumentation and collection |

The AI backend will eventually correlate these data sources to investigate incidents.

For example:

- Prometheus identifies increased latency.
- Loki provides related application errors.
- OpenTelemetry identifies slow service dependencies.
- Kubernetes events provide deployment or scheduling context.

The platform can combine this evidence into a single investigation.

## 9. Application Communication

### Frontend to Go Engine

Used for direct Kubernetes resource exploration.

Example:

```http
GET /api/v1/clusters/minikube/pods
```

### Frontend to Python Backend

Used for AI Assistant requests.

Example:

```http
POST /api/v1/ai/chat
```

### Python Backend to Go Engine

Used by AI investigation workflows to retrieve infrastructure evidence.

The Python backend should call documented Go APIs rather than independently implementing Kubernetes access.

### Python Backend to Ollama

Used for local model inference.

Example:

```http
POST /api/chat
```

### Backend to databases

PostgreSQL and ChromaDB will be accessed through backend services, never directly from the browser.

## 10. Local Development Architecture

Current local service endpoints:

| Service | Endpoint |
|---|---|
| React frontend | http://localhost:5175 |
| FastAPI backend | http://127.0.0.1:8000 |
| Go DevOps engine | http://127.0.0.1:8080 |
| Ollama | http://localhost:11434 |

The frontend port reflects the currently observed development setup. Actual ports should remain configurable.

## 11. Deployment Architecture

Development will initially run through local processes and services.

The planned deployment progression is:

1. Run and test services locally.
2. Containerize individual application components.
3. Create Docker images.
4. Package services using Helm.
5. Deploy to local Minikube.
6. Validate application networking, configuration, and persistence.
7. Consider deployment to AWS EKS or another Kubernetes environment.

Cloud deployment is a later milestone and is not required for the initial local development workflow.

## 12. Architecture Principles

1. Separation of concerns between frontend, AI, and infrastructure access.
2. Evidence-driven AI responses.
3. Explicit cluster and namespace context.
4. Read-only infrastructure access initially.
5. No secrets in model prompts or frontend responses.
6. Stable, versioned APIs between components.
7. Incremental integration of supporting services.
8. Independent testing of each application layer.
9. Human approval for future infrastructure-changing operations.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update when major architectural decisions change.