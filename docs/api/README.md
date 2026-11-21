# DevOps Intelligence — API Documentation

**Document Type:** API Reference  
**Version:** 1.0  
**Status:** Initial API specification

---

## 1. Overview

DevOps Intelligence uses REST APIs to connect the frontend, AI backend, and Go DevOps Engine.

There are two application API services:

| Service | Technology | Base URL | Responsibility |
|---|---|---|---|
| AI Backend | FastAPI | `http://127.0.0.1:8000` | AI chat and model operations |
| DevOps Engine | Go | `http://127.0.0.1:8080` | Kubernetes inspection |

Ollama provides the local model runtime at:

`http://localhost:11434`

The browser communicates with the application backends. Infrastructure access is handled by the Go DevOps Engine.

## 2. API Conventions

### HTTP methods

| Method | Purpose |
|---|---|
| GET | Retrieve information |
| POST | Submit a request or initiate processing |

The initial application APIs are read-only with respect to infrastructure.

### Response format

Application APIs use JSON for request and response bodies.

### Error handling

APIs should return appropriate HTTP status codes and controlled error messages.

Common status codes:

| Status | Meaning |
|---|---|
| 200 | Request successful |
| 400 | Invalid request |
| 404 | Requested resource not found |
| 500 | Internal application error |
| 502 | Upstream service or infrastructure request failed |
| 503 | Required service unavailable |
| 504 | Upstream request timed out |

The exact status code depends on the endpoint implementation.

---

## 3. Go DevOps Engine API

**Base URL:** `http://127.0.0.1:8080`

### 3.1 Health Check

Checks whether the Go API server is responding.

**Endpoint**

```http
GET /health
```

**Example**

```bash
curl http://127.0.0.1:8080/health
```

### 3.2 Discover Kubernetes Contexts

Retrieves available Kubernetes contexts from the configured kubeconfig files.

**Endpoint**

```http
GET /api/v1/clusters/contexts
```

**Example**

```bash
curl http://127.0.0.1:8080/api/v1/clusters/contexts
```

**Response structure**

```json
{
  "current_context": "minikube",
  "contexts": [
    {
      "name": "minikube",
      "cluster": "minikube",
      "namespace": "default",
      "server": "https://127.0.0.1:51306",
      "current": true
    }
  ]
}
```

The example values represent the local development environment. Actual contexts and server addresses depend on kubeconfig.

### 3.3 Check Cluster Connectivity

Checks whether the selected Kubernetes context can communicate with its API server.

**Endpoint**

```http
GET /api/v1/clusters/{context}/connection
```

**Example**

```bash
curl http://127.0.0.1:8080/api/v1/clusters/minikube/connection
```

**Example response**

```json
{
  "context": "minikube",
  "cluster": "minikube",
  "connected": true,
  "kubernetes_version": "v1.35.1",
  "platform": "linux/arm64"
}
```

### 3.4 List Nodes

Retrieves nodes from the selected Kubernetes context.

**Endpoint**

```http
GET /api/v1/clusters/{context}/nodes
```

**Example**

```bash
curl http://127.0.0.1:8080/api/v1/clusters/minikube/nodes
```

**Response structure**

```json
[
  {
    "name": "minikube",
    "status": "Ready",
    "roles": [
      "control-plane"
    ],
    "version": "v1.35.1",
    "internal_ip": "192.168.49.2",
    "os_image": "Debian GNU/Linux 12 (bookworm)",
    "architecture": "arm64"
  }
]
```

### 3.5 List Namespaces

Retrieves namespaces from the selected Kubernetes context.

**Endpoint**

```http
GET /api/v1/clusters/{context}/namespaces
```

**Example**

```bash
curl http://127.0.0.1:8080/api/v1/clusters/minikube/namespaces
```

Each namespace includes its name and status.

### 3.6 List Pods

Retrieves pods from the selected Kubernetes context.

**Endpoint**

```http
GET /api/v1/clusters/{context}/pods
```

**Example — All namespaces**

```bash
curl http://127.0.0.1:8080/api/v1/clusters/minikube/pods
```

**Example — Specific namespace**

```bash
curl "http://127.0.0.1:8080/api/v1/clusters/minikube/pods?namespace=default"
```

Pod information includes:

- Pod name.
- Namespace.
- Phase.
- Ready container count.
- Total container count.
- Restart count.
- Assigned node.
- Reason.
- Issues.

An empty namespace parameter retrieves pods across all namespaces.

### 3.7 List Kubernetes Events

Retrieves events from the selected Kubernetes context.

**Endpoint**

```http
GET /api/v1/clusters/{context}/events
```

**Example — All namespaces**

```bash
curl http://127.0.0.1:8080/api/v1/clusters/minikube/events
```

**Example — Specific namespace**

```bash
curl "http://127.0.0.1:8080/api/v1/clusters/minikube/events?namespace=default"
```

Event information includes:

- Namespace.
- Event type.
- Reason.
- Message.
- Object kind.
- Object name.
- Event count.
- First-seen timestamp.
- Last-seen timestamp.

Events are returned in descending order of their last-seen timestamps.

---

## 4. FastAPI AI Backend

**Base URL:** `http://127.0.0.1:8000`

### 4.1 Health Check

Checks whether the FastAPI application is responding.

**Endpoint**

```http
GET /health
```

**Example**

```bash
curl http://127.0.0.1:8000/health
```

### 4.2 List Available AI Models

Retrieves model information from the AI backend.

**Endpoint**

```http
GET /api/v1/ai/models
```

**Example**

```bash
curl http://127.0.0.1:8000/api/v1/ai/models
```

The backend communicates with Ollama to discover available models.

The initial configured model is `qwen3:8b`.

### 4.3 AI Chat

Submits a question to the AI backend and receives a model-generated response.

**Endpoint**

```http
POST /api/v1/ai/chat
```

**Content-Type**

```http
Content-Type: application/json
```

**Example request**

```json
{
  "message": "Explain how to investigate a Kubernetes CrashLoopBackOff pod"
}
```

The exact request schema must follow the current `ChatRequest` model in the Python backend.

**Example curl request**

```bash
curl -X POST http://127.0.0.1:8000/api/v1/ai/chat \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Explain how to investigate a Kubernetes CrashLoopBackOff pod"
  }'
```

The response is defined by the backend's `ChatResponse` schema.

At this stage, the AI chat endpoint communicates with Ollama. Evidence-backed Kubernetes investigations require the planned integration with the Go DevOps Engine.

---

## 5. Ollama Model API

Ollama runs locally and is accessed by the Python backend.

**Base URL:** `http://localhost:11434`

### 5.1 List Local Models

```http
GET /api/tags
```

Example:

```bash
curl http://localhost:11434/api/tags
```

### 5.2 Generate Chat Response

```http
POST /api/chat
```

The Python backend uses this API to communicate with the configured model.

Ollama is an internal model runtime, not a public frontend API.

---

## 6. API Security Requirements

All API implementations must follow these requirements:

- Validate incoming parameters.
- Validate requested Kubernetes contexts.
- Apply request timeouts.
- Never expose kubeconfig credentials.
- Never return Kubernetes Secret values.
- Avoid logging sensitive request data.
- Restrict CORS to configured frontend origins.
- Keep infrastructure operations read-only initially.
- Do not expose arbitrary shell execution through API endpoints.

## 7. Planned API Extensions

The following APIs are not yet implemented.

| API Area | Planned Capability |
|---|---|
| Kubernetes | Deployments, ReplicaSets, StatefulSets, Services |
| Kubernetes | Container log retrieval |
| AI Investigation | Evidence-backed investigation workflow |
| Repository | Repository ingestion and search |
| CI/CD | GitLab pipelines and job details |
| Observability | Prometheus metrics and Loki logs |
| Incidents | Investigation history and correlation |
| Authentication | User identity and role-based access |

These endpoints must be documented when their implementation is introduced.

## 8. API Testing

Use curl to verify local endpoints.

Check service health:

```bash
curl -i http://127.0.0.1:8000/health
curl -i http://127.0.0.1:8080/health
```

Check Kubernetes connectivity:

```bash
curl -i http://127.0.0.1:8080/api/v1/clusters/minikube/connection
```

Check Kubernetes resources:

```bash
curl -i http://127.0.0.1:8080/api/v1/clusters/minikube/nodes
curl -i http://127.0.0.1:8080/api/v1/clusters/minikube/namespaces
curl -i http://127.0.0.1:8080/api/v1/clusters/minikube/pods
curl -i http://127.0.0.1:8080/api/v1/clusters/minikube/events
```

Check AI model discovery:

```bash
curl -i http://127.0.0.1:8000/api/v1/ai/models
```

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update this reference whenever an API endpoint or schema changes.