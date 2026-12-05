# DevOps Intelligence — Project Workflow

**Document Type:** Application Workflow Specification  
**Version:** 2.0  
**Last Updated:** 2026-12-05  
**Status:** Updated for Implemented LangGraph, Inline Copilot & Governance Workflows

---

## 1. Overview

DevOps Intelligence executes an evidence-first workflow across both its full-page **AI Assistant** and contextual **Inline AI Analysis** panels (`ClusterExplorer`, `CicdPipelines`, `RepositoryExplorer`, `ObservabilityHub`, and `IncidentCenter`).

Every investigation distinguishes strictly between four layers in the UI:

1. **Executed read-only checks** — live backend checks and sources retrieved before inference (`Executed (read-only)`).
2. **Explanations & structured diagnosis** — model reasoning and synthesis grounded in the collected context.
3. **Suggested commands** — syntax-highlighted terminal blocks explicitly badged `Suggested · Not executed` (never auto-run), plus `Mutating · Verify impact` risk badges when mutating flags are present.
4. **Warnings & potential risks** — highlighted warning callouts for missing logs, unverified hypotheses, or operational impact.

---

## 2. Primary LangGraph Investigation Flow (`app/agent/graph.py`)

```mermaid
flowchart TD
    A["User submits question or clicks inline Investigate"] --> B["Frontend streams POST /api/v1/ai/chat/stream"]
    B --> C["classify_intent node (deterministic routing + explicit target lock)"]
    C --> D["gather_context node (Go Engine K8s/CI-CD/Obs + ChromaDB RAG + SQLite Incidents)"]
    D --> E["Backend emits SSE metadata (actual execution steps & sources)"]
    E --> F["build_prompt node injects sanitized evidence & constraints"]
    F --> G["generate_response streams Ollama / llama.cpp (<think> + chunks)"]
    G --> H["Frontend separates executed checks, prose, suggested commands & warnings"]
```

---

## 3. Intent & Target Resolution

- **Explicit Target Scoping:** Selecting a Kubernetes context in the topbar, opening a Pod/Service/Incident/Pipeline/Repository item, or triggering inline analysis passes structured targets (`kubernetes_context`, `namespace`, `pod_name`, `cicd_provider`, `cicd_project`, `pipeline_id`, `cicd_job_id`, `repo_id`, `observability_service`, `trace_id`, `incident_id`).
- **CI/CD Scoping Guardrail:** When a CI/CD target (`cicd_project`, `pipeline_id`, `cicd_job_id`) is active without Kubernetes pod targets, intent locks to `iac_or_cicd` and repository RAG filters matching project names so unrelated cluster pods are never blamed for pipeline failures.
- **Context Isolation:** The Go DevOps Engine builds isolated clients per requested context without mutating `~/.kube/config`.

---

## 4. Implemented Evidence Sources

| Domain | Implemented Read-Only Data Collected | Remaining Future Scope |
|---|---|---|
| Kubernetes (`devops-engine`) | Cluster connectivity, nodes, namespaces, pods, pod details, container logs (current & previous), events, Deployments, ReplicaSets, StatefulSets, CPU/memory requests & limits, service topology | `DaemonSets`, standalone `Endpoints` |
| CI/CD (`internal/cicd`) | GitLab & GitHub Actions pipelines, stages, recurring failure patterns, failed job logs (redacted) | Unauthenticated GitHub Actions job logs (blocked by GitHub API auth rules) |
| Repository RAG (`app/rag`) | Chunked Terraform, Helm, K8s YAML, Dockerfiles, and code with file/line citations & Secret redaction | Live remote Git webhook auto-sync |
| Observability (`internal/observability`) | Prometheus PromQL series & alerts, Loki LogQL entries, Grafana dashboard links, OpenTelemetry/Tempo traces & spans | Automated alert webhook ingestion |
| Incidents (`incidents.db`) | Multi-signal failure correlation, auto-reopen on repeat symptoms, user notes, hypotheses | External PagerDuty/Opsgenie sync |

---

## 5. Multi-Step Investigation & Human-Approved Remediation (`AgentStudio`)

For deeper workflows in **Automation (`AgentStudio.tsx`)**:

```mermaid
flowchart TD
    A["Trigger Multi-Step Investigation (app/advanced/engine.py)"] --> B["Scope Resolution & Service Dependency Map"]
    B --> C["Historical Incident Comparison & Blast Radius"]
    C --> D["Generate Dry-Run Remediation Proposal (allowlisted kubectl only)"]
    D --> E["Risk Classification & Impact Preview"]
    E --> F{"Explicit Human Approval"}
    F -->|Reject| G["Recorded in governance.db Audit Log"]
    F -->|Approve| H{"REMEDIATION_EXECUTION_ENABLED?"}
    H -->|false default| I["Dry-Run Preview Verified & Audited"]
    H -->|true| J["Execute Allowlisted Action + Verify & Audit Result"]
```

- All remediation actions remain dry-run when `REMEDIATION_EXECUTION_ENABLED=false` (the default).
- Every proposal, approval/rejection, dry-run preview, or gated execution is logged permanently in `ai-agent/.data/governance.db`.

---

## 6. Error & Unavailable Integration Handling

- If Kubernetes, Prometheus, Loki, Grafana, OpenTelemetry, CI/CD tokens, or local LLMs are unreachable or misconfigured, backend handlers and frontend notices report degraded/unavailable states without fabricating metrics, logs, or cluster statuses.
- When SSE streaming errors occur or a user cancels mid-stream (`Stop` / `Esc`), partial checks and stopped state (`Stopped` badge) are preserved cleanly with single-turn retry support (`handleRetryLast`).

---

## 7. Planned Private Repository & CI/CD Authentication Flow (`feature/git-provider-auth`)

```text
User enters Git URL or project slug
   │
   ▼
Parse provider & repository -> Check server-side credential profile
   ├── Connected ──► Authenticated Go API / shallow git clone (`GIT_ASKPASS`)
   └── Not connected ──► Attempt public read-only access
                           ├── 200 OK ──► Retrieve runs/jobs/logs or index files
                           └── 401/403/404 ──► Distinguish error (`401` reconnect, `403` scope/SSO/rate-limit,
                                                 `404` maybe private + prompt "Connect in Settings → Integrations",
                                                 `429` throttle backoff)
```

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update when graph stages, evidence collectors, or remediation gates change.
