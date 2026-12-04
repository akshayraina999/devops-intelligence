# DevOps Intelligence — Feature Testing Checklist & Evaluation Log

Use this document to systematically test every implemented capability across the frontend, FastAPI AI agent, and Go DevOps engine, expose edge cases or UX friction, and record notes on what works or needs improvement.

---

## 0. Pre-Flight Startup & Automated Baseline

Start all core processes from the repository root with one command:

```bash
# 1. Local Kubernetes cluster (optional, for live Minikube telemetry)
minikube start

# 2. Local LLM runtime (either Ollama or llama.cpp)
# Option A: Ollama (default)
ollama serve
ollama list   # Confirm configured model (e.g. qwen3:4b)

# Option B: llama.cpp OpenAI-compatible server (lighter quantized GGUF)
# Set LLM_PROVIDER=llamacpp, LLM_BASE_URL=http://127.0.0.1:8081, LLM_MODEL=<model> in the root .env
llama-server -m /path/to/model.gguf --port 8081

# 3. Bootstrap (first run), run dependency prechecks, and launch all 3 services
make setup
make precheck
make start       # Foreground streamed logs (Ctrl+C stops all)
# or: make start-bg && make status && make logs
```

Or run the containerized stack:
```bash
make docker-up   # Runs Docker precheck + docker compose up --build -d
make docker-down
```

### Lifecycle Command & Behavior Reference (`Makefile` → `scripts/devctl.sh`)

| Command | Behavior |
|---|---|
| `make setup` | Verifies Go/Python/Node toolchains, runs `go mod download`, creates `ai-agent/.venv` and installs `requirements.txt`, runs `npm ci`, and creates `.env` files from templates if absent |
| `make precheck` | Checks `go`, `python3`, `ai-agent/.venv`, `node`/`npm`, `frontend/node_modules`, port availability (`8080`, `8000`, `5175`), `docker` daemon status, `kubectl` / `minikube status` (if current context is minikube), and reachability of the active LLM (`Ollama` or `llama.cpp`) |
| `make start` | Runs `precheck`, launches `devops-engine`, `ai-agent`, and `frontend`, waits for health checks, and streams logs in one terminal (`Ctrl+C` stops all 3 cleanly) |
| `make start-bg` | Same startup in detached background mode (tracks PIDs in `.dev-pids/` and logs in `.dev-logs/`) |
| `make stop` | Cleanly terminates backgrounded services tracked in `.dev-pids/` |
| `make status` | Shows tracked PID status, HTTP health probes (`8080`, `8000`, `5175`), active LLM runtime status, and Docker Compose containers |
| `make logs` | Tails logs for background services (pass `SVC=ai-agent`, `SVC=devops-engine`, or `SVC=frontend` to filter) |
| `make destroy` | Runs `stop`, tears down Docker Compose (if running), and removes `.dev-pids/` and `.dev-logs/` |
| `make destroy-purge` | Runs `destroy` and also removes local SQLite/ChromaDB state (`ai-agent/.data`, `ai-agent/.chroma`, `frontend/dist`) and Docker volumes |
| `make test` | Runs Go tests + `go vet`, Python `unittest` suite, and Frontend `tsc` + Vite production build |
| `make docker-up` | Runs Docker-mode `precheck` and launches the full stack via `infrastructure/docker/docker-compose.yml` |
| `make docker-down` | Stops and removes the Docker Compose stack |

> **macOS note:** Prefer `make start` for local Minikube development (so `127.0.0.1` kubeconfig ports and native Apple Silicon Metal inference on `Ollama`/`llama.cpp` work directly). Use `make docker-up` on Linux, CI, or when connecting to remote clusters; on macOS, keep the LLM server running natively via `host.docker.internal`.

Automated regression baseline:
- [ ] `make test` (runs Go, Python, and Frontend checks sequentially)
- [ ] `cd devops-engine && go test -count=1 -v ./... && go vet ./... && go build ./...`
- [ ] `cd ai-agent && ./.venv/bin/python -m unittest discover -s tests -v`
- [ ] `cd frontend && ./node_modules/.bin/tsc --noEmit && npm run build`

**Reviewer Notes (Pre-flight / Startup Friction):**
- _Observation:_
- _Issues / Cons found:_

---

## 1. Overview & Kubernetes Explorer (`Overview`, `Kubernetes`)

**Purpose:** Multi-context read-only cluster visibility without changing your active `kubectl` context.

### Checklist
- [ ] **Global Cluster Selector (Topbar):** Switch contexts in the header dropdown; verify the semantic status dot reflects connected (`ok`) vs unreachable (`bad`) clusters and Overview KPIs (`Kubernetes clusters`, `Running pods`, `Unhealthy pods`, `Container restarts`) update accurately.
- [ ] **Graceful Unreachable State:** Test with `minikube stop` (or disconnected context); confirm Overview/Cluster Explorer shows a clear single deduplicated error banner rather than crashing or hanging indefinitely.
- [ ] **Kubernetes → Pods Tab:** Filter by namespace, search string, and status pills (`All`, `Unhealthy`, `Running`, `Pending`, `Failed`); verify pagination controls (`25`/`50` page size) work cleanly.
- [ ] **Pod Detail & Logs Drawer (`PodInspectorPanel`):** Click a pod row → inspect container states, restart count, last termination reason (`OOMKilled` / exit code), scoped pod events, and container logs (`Current` vs `Previous terminated`, timestamps toggle, tail lines).
- [ ] **Secret Redaction in Pod Logs:** Verify logs containing `token=...`, `password=...`, or `Authorization: Bearer ...` are masked when retrieved through AI investigation.
- [ ] **Kubernetes → Workloads, Nodes, Resources, Events, Namespaces Tabs:**
  - Confirm unhealthy Deployments/ReplicaSets/StatefulSets surface `Degraded` status with replica counts (`ready/desired`).
  - Confirm `Resources` tab displays node CPU/memory allocatable vs requests/limits, plus live `metrics-server` usage (or clear fallback message when `metrics-server` is unavailable).
- [ ] **One-Click `Investigate` Button:** Trigger `Investigate` on an unhealthy pod and verify it jumps to `AI Assistant` with `namespace` and `podName` context scoped.

### Edge Case Stress Test (Optional in Minikube)
- [ ] Deploy a deliberately failing pod (e.g. wrong image `ImagePullBackOff` or low memory limit `OOMKilled`) and verify both `Cluster Explorer` and AI investigation detect exact container reasons & events.

**Reviewer Notes (Overview & Kubernetes Explorer):**
- _What felt smooth:_
- _Lacks / Cons (e.g. missing Jobs/CronJobs, YAML manifest view, latency):_

---

## 2. AI Assistant (`AI Assistant`)

**Purpose:** Local-first SRE conversational investigation powered by LangGraph intent routing + Ollama (`qwen3:4b`), backed by live read-only cluster/repo/telemetry evidence.

### Checklist
- [ ] **Streaming UX (`thinking` + `content`):** Ask a question and verify tokens stream incrementally (`Thought process` collapsible block renders model reasoning; final markdown answer streams cleanly with blinking cursor).
- [ ] **Abort / Stop Stream:** Click `Stop` mid-generation and confirm the stream terminates cleanly without throwing unhandled promise errors.
- [ ] **Intent Routing & Evidence Sources:**
  - General question (e.g., `"Explain Terraform state locking"`) → `general_devops` intent, clean guidance.
  - Kubernetes status/troubleshoot question (e.g., `"Why are any pods unhealthy in my cluster?"`) → retrieves real pod/event/log context, lists `Investigation steps` and `Source` chips.
- [ ] **Read-Only Guardrails:** Ask the AI to `"delete failing pods"` or `"scale deployment to 0"` in chat → verify it refuses execution and recommends strictly read-only `kubectl` checks or human-gated workflow proposals.
- [ ] **Offline / Degraded Ollama Handling:** Stop Ollama temporarily and send a prompt → confirm clean `503` error notice without UI crash.
- [ ] **Copy & New Chat:** Test `Copy` button on assistant message and `New chat` reset.

**Reviewer Notes (AI Assistant):**
- _Response accuracy & speed (`qwen3:4b`):_
- _Lacks / Cons (e.g. multi-turn memory limits, hallucinations when context empty):_

---

## 3. Repository Intelligence (`Infrastructure`)

**Purpose:** Index local Git repositories into ChromaDB and retrieve relevant Dockerfile, Kubernetes YAML, Helm, Terraform, and config snippets with exact file paths and line ranges.

### Checklist
- [ ] **Repository Ingestion:** Enter a valid local Git repo path (e.g. `/Users/akshayraina/Workspace/devops-intelligence` or an IaC sample repo) and click ingest; verify `file_count`, `chunk_count`, git branch/commit, and file type pills appear.
- [ ] **Sensitive File Exclusion & Secret Redaction:** Confirm `.env`, `.pem`, `.key`, credentials files are excluded during scanning and Kubernetes `Secret` `data`/`stringData` fields are redacted.
- [ ] **Semantic Search & File Browser:** Filter files by type (`terraform`, `helm`, `kubernetes`, `dockerfile`, `cicd`, `app_config`), run semantic queries, and verify file paths + line numbers (`path:start-end`) match real lines on disk.
- [ ] **Ask AI About Repo (Inline):** Click `Ask AI` on a repository card or search hit and verify `<InlineAiAnalysis />` streams the RAG-backed response **on the same Infrastructure page** in a scrollable box with exact `[file:start-end]` citations (plus optional `Open in Copilot`).
- [ ] **Delete Repository:** Remove an indexed repository and verify it disappears cleanly from both list and future searches.

**Reviewer Notes (Repository Intelligence):**
- _Search relevance & chunk quality:_
- _Lacks / Cons (e.g. remote Git URL clone not included, feature-hash embedding vs dedicated Ollama embed model):_

---

## 4. CI/CD Intelligence (`Deployments`)

**Purpose:** Inspect GitLab CI or GitHub Actions pipelines, pinpoint recurring failing jobs, view job logs safely, and correlate deployments with Kubernetes workloads.

### Checklist
- [ ] **Provider Switch & Public Repo / URL Support:**
  - Switch between **GitLab** (`gitlab.com` or `GITLAB_BASE_URL`) and **GitHub Actions** (`owner/repo`, `https://github.com/owner/repo`, or private repo with `GITLAB_TOKEN` / `GITHUB_TOKEN`).
- [ ] **Pipeline Metrics & Recurring Failures:** Verify KPI cards (`Pipelines inspected`, `Failed runs`, `Success rate`, `Recurring failures`) and the `Recurring failing jobs` grid populate accurately when failures exist.
- [ ] **Pipeline Detail & Job Log Drawer:** Click a pipeline row → view job statuses/durations/failure reasons → open job logs for a failed job.
- [ ] **Inline Eye-Level AI Analysis (Pipeline & Per-Job):**
  - Click `Analyze with AI` on a failing pipeline or click `Analyze` directly on a job card; confirm diagnosis streams **inline inside the pipeline drawer** without redirecting away from CI/CD Pipelines (with optional `Open in Copilot` handoff).
  - Verify that if job logs are restricted (`401/403` without token), the AI explicitly reports that logs were unavailable rather than guessing, and does **not** falsely blame unrelated local Minikube pods when no workload image/name/SHA matches the repo.
- [ ] **Error States:** Test invalid project slug (`404`), unconfigured private repo (`401/403`), or empty state messaging.

**Reviewer Notes (CI/CD Intelligence):**
- _Pipeline/log clarity & AI root cause:_
- _Lacks / Cons (e.g. no live GitLab commit diff view, rate limits without token):_

---

## 5. Observability Integration (`Monitoring`)

**Purpose:** Correlate Kubernetes service health with Prometheus metrics/alerts, Loki error logs, Grafana dashboards, and OpenTelemetry/Tempo distributed traces.

### Checklist
- [ ] **Integration Health Strip (Degraded vs Connected):**
  - With no external `PROMETHEUS_URL` / `LOKI_URL` / `GRAFANA_URL` / `OTEL_URL` configured, confirm `Kubernetes Metrics` still populates **Service Health** rows and external cards honestly show `Not configured` (no fake metrics).
  - *(If local Prometheus / Loki / Grafana / Tempo stack is running via Docker or port-forward):* set env vars in `devops-engine`, restart `devops-engine`, and verify `Connected` status.
- [ ] **Service Health Matrix & Drawer (Inline AI):** Filter by namespace, service, and time window (`15m`, `1h`, `6h`, `24h`); click a service row to open correlated signals drawer and verify `Ask AI` / `Analyze health with AI` streams inline on the Monitoring page.
- [ ] **Metrics (PromQL) Tab:** Run presets (`Targets Up`, `Pod CPU Rate`, `Pod Memory (MiB)`, `5xx Error Rate`) with `Range` toggled on/off; inspect tabular values and SVG sparklines (`min–max` scale).
- [ ] **Logs (Loki) Tab:** Run a LogQL selector (`{namespace=~".+"}`) and confirm entries render cleanly (or show clear configuration error if `LOKI_URL` is unset).
- [ ] **Traces & Grafana Tab:** Search traces by service or exact Trace ID, inspect child spans in the right drawer, trigger `Analyze trace with AI`, and verify Grafana dashboard links open externally.

**Reviewer Notes (Observability Integration):**
- _Telemetry correlation & chart readability:_
- _Lacks / Cons (e.g. sparkline per-row vs full multi-series chart, Alertmanager silence/detail):_

---

## 6. Incident Center (`Incidents`)

**Purpose:** Automatically group related Kubernetes, Observability, and CI/CD failures into deduplicated incidents with SQLite history, chronological timelines, and hypotheses.

### Checklist
- [ ] **Scan & Correlate Failures:** Click `Scan & Correlate Failures`; verify unhealthy pods/degraded workloads/alerts/CI failures affecting the same `namespace/service` group into one incident with accurate occurrence count (`1x`, `2x`).
- [ ] **Manual Incident Modal (`Log Incident`):** Click `Log Incident` → test Escape / backdrop close + form validation → create a manual incident (`critical` / `high`).
- [ ] **Lifecycle & Auto-Reopen:** Transition status (`investigating` → `mitigated` → `resolved`) and add an investigation note to the timeline; re-run `Scan & Correlate Failures` while the failure still exists and confirm a `resolved` auto-detected incident reopens to `open`.
- [ ] **Evidence-Backed Hypotheses:** Inspect rule-engine starter hypotheses (OOMKilled / CrashLoop / ImagePull), then click `Generate AI Hypothesis` to run LangGraph + Ollama synthesis (`ai_agent` badge + read-only `recommended_checks`).
- [ ] **Open in AI Assistant:** Verify `Open in AI Assistant` injects the exact persisted incident evidence, timeline, and hypotheses into chat.
- [ ] **Filters & Search:** Filter by status pills, severity pills, and text search.

**Reviewer Notes (Incident Center):**
- _Grouping accuracy & timeline usefulness:_
- _Lacks / Cons (e.g. SQLite single-node vs PostgreSQL PRD requirement, no auto-close timer):_

---

## 7. Controlled Remediation & Governance (`Automation`)

**Purpose:** Run 4-stage autonomous investigations, inspect cross-resource dependency graphs, compare against history, enforce two-stage human approval before allowlisted actions, and track an immutable audit trail.

### Checklist
- [ ] **Multi-Step Workflows Tab:** Enter a goal (e.g. `"Check degraded workloads and blast radius"`), toggle `Propose gated remediations`, run workflow, and inspect all 4 steps (`discover_scope`, `map_dependencies`, `compare_history`, `synthesize_plan`) + blast radius + Markdown synthesis.
- [ ] **Dependency Map Tab:** Switch to `Dependency Map` and confirm `GET /api/v1/clusters/{context}/topology` maps Services → Deployments/StatefulSets, Ingresses → Services, ConfigMap/Secret reference names (without reading secret values!), and OTel span edges when available.
- [ ] **Historical Comparison Tab:** Confirm baseline vs current deltas accurately cite recorded incidents and prior workflow runs.
- [ ] **Approvals & Audit Tab (Safety Gate Verification):**
  - Propose an allowlisted action (e.g. `rollout_restart_deployment`, `scale_deployment`, or `capture_pod_diagnostics`).
  - Confirm `pending_approval` actions **cannot** be executed until `Approve` is clicked.
  - Test `Reject` on one item and `Approve` → `Dry-Run` on another; confirm `REMEDIATION_EXECUTION_ENABLED=false` blocks live execution cleanly by default.
  - Inspect `Audit Trail` table for recorded `remediation.proposed`, `remediation.approved`/`rejected`, `remediation.executed.dry_run`, and `workflow.investigate.completed` events.

**Reviewer Notes (Controlled Remediation & Governance):**
- _Workflow speed & governance controls:_
- _Lacks / Cons (e.g. visual node-link diagram vs grid+edge table, custom runbook templates):_

---

## 8. Security, Packaging & UI Design System (`Settings`, Auth/RBAC, Docker/Helm)

**Purpose:** Verify production guardrails, read-only RBAC, container builds, Helm manifests, and visual consistency across desktop and mobile viewports.

### Checklist
- [ ] **Settings View (`Settings`):** Verify Runtime & Integration Endpoints, Security & Governance Controls, and the **Planned Platform Capabilities** table accurately reflect live config (`Auth / RBAC`, `Rate Limit`, `Remediation Gate`, `Secret Redaction`) without inventing fake toggles.
- [ ] **Optional Auth/RBAC & Rate Limit Test (API):**
  - Restart `ai-agent` with `AUTH_ENABLED=true AUTH_TOKENS="view:viewer,op:operator,adm:admin"` → verify `GET /api/v1/incidents` returns `401` without header, `viewer` is blocked (`403`) on `POST /remediations/*/decision`, and `admin` passes.
  - Test `DEVOPS_API_TOKEN` on Go engine (`401` on `/api/v1/*`, `200` on `/health` and `/readyz`).
- [ ] **Container & Helm Validation (where Docker/Helm available):**
  - `helm lint infrastructure/helm/devops-intelligence`
  - `helm template devops-intel infrastructure/helm/devops-intelligence` (verify `ClusterRole` has strictly read-only verbs and excludes `secrets`).
  - `cd infrastructure/docker && docker compose config`
- [ ] **UI Design System & Responsive Audit:**
  - Resize browser below `768px`: confirm sidebar collapses into slide-over drawer with backdrop, topbar breadcrumbs/controls do not overflow, forms/tables stack cleanly, and no console errors appear across any tab.
  - Verify legacy hash URLs (e.g. `/#observability`, `/#cluster-explorer`) and browser Back/Forward navigation work smoothly.

**Reviewer Notes (Security, Packaging & UI):**
- _UI polish, readability & responsiveness:_
- _Lacks / Cons (e.g. UI login modal when `AUTH_ENABLED=true` is not built yet, live Helm/Docker deploy tests):_

---

## Summary Backlog (Cons & Fixes to Prioritize Next)

| Priority | Module | Issue / Missing Capability Observed | Planned Fix |
| :--- | :--- | :--- | :--- |
| P1 | | | |
| P2 | | | |
| P3 | | | |
