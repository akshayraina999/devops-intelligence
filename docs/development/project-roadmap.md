# DevOps Intelligence — Project Roadmap

**Document Type:** Development Roadmap  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Phases 1–3, 5–8, 10 Implemented & Unit/Build Verified · Phases 4, 9, 11 Partial  
**Approach:** Incremental implementation with milestone-based validation

---

## 1. Project Development Strategy

DevOps Intelligence will be developed incrementally.

Each phase must produce a working, testable capability before the next major integration is introduced.

The development strategy prioritizes:

- A stable application foundation.
- Reliable infrastructure data collection.
- Evidence-based AI investigations.
- Modular integrations.
- Security and operational safety.
- Local Kubernetes deployment before cloud deployment.

## 2. Development Phases

### Phase 1 — Project Foundation ✅

**Goal:** Establish the project structure and development environment.

Tasks:
- ✅ Create the project directory structure.
- ✅ Initialize the React frontend.
- ✅ Initialize the Python backend.
- ✅ Initialize the Go DevOps Engine.
- ✅ Configure the local development environment (`Makefile`, `scripts/devctl.sh`, root `.env.example`).
- ✅ Install and test Ollama (plus `llama.cpp` provider support).
- ✅ Configure local model support (`qwen3:4b` default, live `.env` model switching for `qwen3:8b` and local models).
- ✅ Establish initial Git repository, `.gitignore`, and CI workflow (`.github/workflows/ci.yml`).
- ✅ Complete project documentation (`README.md`, `docs/`, `implementation-status.md`, `feature-testing-checklist.md`).

Completion criteria:
- All application components have a defined structure.
- Development services can run independently.
- Project requirements and architecture are documented.

### Phase 2 — AI Backend and Local LLM ✅

**Goal:** Build the initial AI communication layer.

Tasks:
- ✅ Implement FastAPI application (`Python 3.12` `.venv`).
- ✅ Implement health endpoint (`/api/v1/ai/health`).
- ✅ Implement Ollama connectivity (and OpenAI-compatible `llama.cpp` provider).
- ✅ Implement model discovery (`/api/v1/ai/models` + `/api/v1/ai/model`).
- ✅ Implement AI chat endpoint (`/api/v1/ai/chat` + SSE `/api/v1/ai/chat/stream`).
- ✅ Configure frontend CORS.
- ✅ Validate real model responses.
- ✅ Improve structured AI response schemas.
- ✅ Add request and response validation tests (`test_ai_api.py`, `test_langgraph_workflow.py`, `test_security.py`).
- ✅ Add controlled timeout and error handling.
- ✅ Introduce LangGraph orchestration (`app/agent/graph.py`, `app/advanced/engine.py`).

Completion criteria:
- Frontend can communicate with FastAPI.
- FastAPI can communicate with Ollama.
- AI responses are returned successfully.
- Backend failures are handled predictably.

### Phase 3 — Frontend Application ✅

**Goal:** Build the primary application experience.

Tasks:
- ✅ Initialize React and TypeScript.
- ✅ Configure Vite.
- ✅ Implement initial Overview interface (2-column runtime/cluster panels + capability table).
- ✅ Implement AI Assistant interface (engineering copilot, 4-layer signal separation, live metadata/thinking/streaming, syntax-highlighted blocks, Light/Dark matte graphite themes).
- ✅ Implement chat history in the current interface (`localStorage` sessions with search, delete, and clear controls).
- ✅ Implement Markdown response rendering (`react-markdown` + `remark-gfm` + terminal/warning/evidence blocks, plus inline eye-level `InlineAiAnalysis`).
- ✅ Build global cluster selector.
- ✅ Connect Overview to real backend data.
- ✅ Implement Cluster Explorer (`ClusterExplorer.tsx` + `PodInspectorPanel.tsx`).
- ✅ Implement Repository Explorer (`RepositoryExplorer.tsx`).
- ✅ Implement CI/CD interface (`CicdPipelines.tsx`).
- ✅ Implement Observability interface (`ObservabilityHub.tsx`).
- ✅ Implement Incident Center (`IncidentCenter.tsx`).
- ✅ Add loading, empty, and error states consistently (`StateNotice`, `StatusBadge`, `Modal`).

Completion criteria:
- Core pages are accessible through application navigation.
- Dashboard data comes from real integrations.
- AI Assistant displays backend responses.
- Cluster selection is consistently applied.

### Phase 4 — Go DevOps Engine and Kubernetes Integration

**Goal:** Establish reliable infrastructure inspection.

Tasks:
- ✅ Initialize Go module (`Go 1.26.4`).
- ✅ Integrate Kubernetes client-go (`v0.35.1`).
- ✅ Discover kubeconfig contexts.
- ✅ Implement cluster connectivity checks.
- ✅ Implement node inspection.
- ✅ Implement namespace inspection.
- ✅ Implement pod inspection.
- ✅ Implement event inspection.
- ✅ Expose REST endpoints.
- ✅ Add deployment inspection (`workloads.go`).
- ✅ Add ReplicaSet inspection (`workloads.go`).
- ✅ Add StatefulSet inspection (`workloads.go`).
- [ ] Add DaemonSet inspection (not yet aggregated in `workloads.go`).
- [ ] Add dedicated endpoint inspection (`Services` are mapped via `topology.go`; standalone Endpoint details pending).
- ✅ Add container log retrieval (`inspector.go`).
- ✅ Add Kubernetes integration/unit tests (`inspector_test.go`, `workloads_test.go`, `metrics_test.go`, `topology_test.go`).
- ✅ Add consistent API error responses.
- ✅ Implement dedicated read-only RBAC configuration (`infrastructure/helm/devops-intelligence/templates/serviceaccount-rbac.yaml`).

Completion criteria:
- Multiple Kubernetes contexts can be discovered.
- Selected contexts can be queried independently.
- Resource information is returned through documented APIs.
- Inspection operations do not modify cluster resources.

### Phase 5 — AI-Powered Kubernetes Investigation ✅

**Goal:** Enable evidence-based Kubernetes troubleshooting.

Tasks:
- ✅ Connect FastAPI to the Go DevOps Engine (`app/services/devops_engine.py`).
- ✅ Add cluster and namespace selection to investigations.
- ✅ Implement investigation intent identification (`app/agent/intent.py`).
- ✅ Implement evidence collection workflows (`app/agent/tools.py`).
- ✅ Integrate pod, event, and workload information.
- ✅ Implement CrashLoopBackOff investigation.
- ✅ Implement OOMKilled investigation.
- ✅ Implement ImagePullBackOff investigation.
- ✅ Implement Pending pod investigation.
- ✅ Generate structured investigation reports.
- ✅ Display evidence and source references.
- ✅ Add investigation history.

Completion criteria:
- The AI can investigate actual Kubernetes resources.
- Root-cause explanations reference retrieved evidence.
- Missing information is clearly identified.
- Recommendations remain separate from executed actions.

### Phase 6 — Repository Intelligence and RAG ✅

**Goal:** Enable AI analysis of infrastructure repositories and documentation.

Tasks:
- ✅ Implement repository integration (`app/api/routes/repos.py`).
- ✅ Support Git/local repository ingestion.
- ✅ Index source code and documentation (`app/rag/parser.py`).
- ✅ Parse Kubernetes manifests.
- ✅ Parse Helm charts.
- ✅ Parse Terraform configuration.
- ✅ Integrate ChromaDB (`PersistentClient` in `app/rag/store.py`).
- ✅ Implement semantic retrieval (`app/rag/embeddings.py`).
- ✅ Return source-file references and relevant sections.
- ✅ Support repository-based troubleshooting (`RepositoryExplorer.tsx` + inline AI).
- ✅ Add managed shallow remote Git cloning (`git clone --depth 1`) for HTTPS/SSH repository URLs via server-side `GIT_ASKPASS` (`app/rag/git_remote.py`) without persisting credentials in `.git/config` or `repositories.json`.

Completion criteria:
- Repositories can be indexed.
- Relevant source files can be retrieved.
- AI answers reference actual repository content.
- Repository content is treated as untrusted input.

### Phase 7 — CI/CD Intelligence ✅

**Goal:** Investigate pipeline failures and deployment issues.

Tasks:
- ✅ Integrate GitLab APIs (plus GitHub Actions APIs in `internal/cicd/client.go`).
- ✅ Retrieve pipeline status.
- ✅ Retrieve job status.
- ✅ Retrieve approved job logs (with Secret/token redaction).
- ✅ Identify failed pipeline stages.
- ✅ Correlate failures with commits and Kubernetes workloads.
- ✅ Analyze deployment failures (inline per-job & pipeline AI diagnosis).
- ✅ Display pipeline investigation results (`CicdPipelines.tsx`).
- ✅ Formalize unified Go `GitProvider` abstraction (`gitHubProvider` / `gitLabProvider`) with `GITHUB_BASE_URL` support, public-first fallback, and granular `401` / `403` / `404` (private-or-inaccessible) / `429` error handling.
- ✅ Add **Settings → Integrations** UI (`SettingsView.tsx`) + encrypted server-side credential storage (`governance.db` via `app/core/credentials.py`) for read-only fine-grained PATs (GitHub `Metadata`/`Actions`/`Contents` read-only; GitLab `read_repository`/`read_api`) synced to `devops-engine`.
- [ ] Upgrade production GitHub integration from fine-grained PATs to short-lived GitHub App installation tokens (Phase 2).

Completion criteria:
- Pipeline information is retrieved from actual integrations.
- Failed jobs can be investigated.
- Findings reference pipeline and job evidence.

### Phase 8 — Observability and Incident Intelligence ✅

**Goal:** Correlate metrics, logs, traces, and infrastructure events.

Tasks:
- ✅ Integrate Prometheus (`internal/observability/client.go`).
- ✅ Integrate Grafana (dashboard links).
- ✅ Integrate Loki.
- ✅ Integrate OpenTelemetry / Tempo.
- ✅ Build service-health views (`ObservabilityHub.tsx`).
- ✅ Implement metric analysis (PromQL queries & sparklines).
- ✅ Implement log investigation (LogQL & inline analysis).
- ✅ Implement trace correlation (span waterfall drawer).
- ✅ Correlate Kubernetes events with observability data (`app/incidents/correlator.py`).
- ✅ Implement incident investigation workflows (`IncidentCenter.tsx` + inline AI).
- ✅ Add incident history and reporting (SQLite `incidents.db`).

Completion criteria:
- The platform retrieves actual metrics, logs, and traces.
- Investigations correlate available evidence.
- Incident findings identify their data sources.

### Phase 9 — Containerization and Kubernetes Deployment

**Goal:** Package and deploy the application on Kubernetes.

Tasks:
- ✅ Create Dockerfiles for frontend and backend services (`frontend/Dockerfile`, `ai-agent/Dockerfile`).
- ✅ Build/package the Go engine image (`devops-engine/Dockerfile`, `docker-compose.yml`).
- ✅ Configure service networking (`services.yaml`, `ingress.yaml`).
- ✅ Configure persistent storage where required.
- ✅ Create Helm charts (`infrastructure/helm/devops-intelligence/`).
- [ ] Deploy to Minikube (in-cluster live validation pending).
- ✅ Configure Kubernetes Secrets templates (`templates/secrets.yaml`).
- ✅ Configure readiness and liveness probes (`templates/deployments.yaml`).
- ✅ Configure resource requests and limits (`templates/deployments.yaml`, `values.yaml`).
- [ ] Validate application communication inside Kubernetes.
- ✅ Document installation and upgrade procedures (`README.md`, `infrastructure/docker/README.md`).

Completion criteria:
- Application components run as Kubernetes workloads.
- Services communicate successfully.
- Configuration and secrets are managed securely.
- Application health can be monitored.

### Phase 10 — Advanced Intelligence and Controlled Remediation ✅

**Goal:** Introduce advanced operational reasoning and controlled execution.

Tasks:
- ✅ Build service dependency mapping (`internal/kubernetes/topology.go`).
- ✅ Implement multi-step investigation workflows (`app/advanced/engine.py`).
- ✅ Add investigation correlation across services (historical comparison + blast radius).
- ✅ Generate remediation proposals (`app/advanced/remediation.py`).
- ✅ Implement impact and risk validation (dry-run command preview & risk levels).
- ✅ Implement explicit human approval (`AgentStudio.tsx` approvals queue).
- ✅ Introduce restricted execution permissions (allowlisted `kubectl` actions behind `REMEDIATION_EXECUTION_ENABLED`).
- ✅ Implement audit logging (`governance.db`).
- ✅ Verify post-execution state & command output recording.
- ✅ Add failure handling and recovery procedures.

Completion criteria:
- Investigations can correlate multiple evidence sources.
- Proposed actions are validated before approval.
- No infrastructure-changing operation executes without explicit authorization.
- Every approved execution is auditable.

### Phase 11 — Production Readiness and Cloud Deployment

**Goal:** Prepare the platform for secure, reliable deployment.

Tasks:
- ✅ Implement authentication (static Bearer RBAC tokens in `core/security.py` and `internal/security/middleware.go`; external SSO/OIDC remains planned).
- ✅ Implement role-based access control (`viewer`, `operator`, `admin` roles).
- [ ] Configure TLS.
- [ ] Add production secrets management.
- ✅ Implement rate limiting (per-IP RPM enforcement & payload limits).
- [ ] Configure network policies.
- ✅ Add application monitoring (health probes & Observability Hub).
- [ ] Add backup and recovery procedures.
- ✅ Perform security testing (`test_security.py`, `middleware_test.go`).
- [ ] Perform load and reliability testing.
- [ ] Evaluate AWS EKS deployment.
- [ ] Document production operations.

Completion criteria:
- Security controls are validated.
- Deployment and recovery procedures are documented.
- Application health and operational behavior are observable.
- Production deployment requirements are satisfied.

## 3. Milestone Dependencies

The major implementation dependencies are:

```mermaid
flowchart TD
    A["Project Foundation"] --> B["AI Backend"]
    A --> C["Frontend"]
    A --> D["Go DevOps Engine"]
    B --> E["LangGraph Workflows"]
    D --> F["Kubernetes Investigation"]
    C --> G["Cluster Explorer"]
    B --> F
    F --> H["Repository Intelligence"]
    F --> I["CI/CD Intelligence"]
    F --> J["Observability"]
    H --> K["Advanced Incident Intelligence"]
    I --> K
    J --> K
    K --> L["Controlled Remediation"]
    L --> M["Production Deployment"]
```

Some frontend and backend work can progress in parallel, but evidence-backed AI investigations depend on working infrastructure integrations.

## 4. Development Milestone Tracking

Each phase should have:

- Defined implementation tasks.
- Code changes.
- Relevant automated tests.
- Manual validation steps.
- Updated documentation.
- A clear completion decision.

A phase should not be marked complete merely because its files or endpoints exist. Its acceptance criteria must also be tested.

## 5. Scope Management

The roadmap is a living document.

New features may be added when they support the project objectives.

However:

- Do not introduce unrelated technologies.
- Avoid premature microservice complexity.
- Avoid implementing every integration simultaneously.
- Prioritize reliable functionality over feature quantity.
- Keep the initial operating model read-only.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update milestone status after implementation and validation.