# DevOps Intelligence — Project Workflow

**Document Type:** Application Workflow Specification  
**Version:** 1.0  
**Status:** Initial specification

---

## 1. Overview

DevOps Intelligence follows an evidence-driven investigation workflow.

When a user reports an infrastructure or application issue, the platform identifies the investigation scope, retrieves relevant operational data, analyzes the evidence, and presents findings with recommended next steps.

The platform must distinguish between:

- Observed facts.
- AI-generated interpretations.
- Potential root causes.
- Recommended actions.
- Actions that have actually been executed.

The initial implementation is read-only.

## 2. Primary Investigation Workflow

```mermaid
flowchart TD
    A["User submits a question"] --> B["Frontend sends API request"]
    B --> C["Backend validates request"]
    C --> D["Identify investigation intent"]
    D --> E["Resolve target cluster and scope"]
    E --> F["Determine required evidence"]
    F --> G["Collect operational data"]
    G --> H["Validate and organize evidence"]
    H --> I["AI analyzes evidence"]
    I --> J["Generate findings and recommendations"]
    J --> K["Return structured response"]
    K --> L["Frontend displays investigation"]
```

This is the intended workflow. LangGraph orchestration and several evidence integrations will be implemented incrementally.

## 3. User Request Processing

The investigation begins when a user submits a natural-language question.

Example:

> Why is my payment-service pod in CrashLoopBackOff?

The frontend sends the request to the Python backend.

The backend validates:

- User question.
- Selected Kubernetes context.
- Namespace, if provided.
- Investigation scope.
- Available integrations.

Invalid or incomplete requests should receive clear error responses.

## 4. Intent Identification

The AI backend determines the type of investigation required.

Examples:

| User Question | Investigation Type |
|---|---|
| Why is my pod restarting? | Kubernetes troubleshooting |
| Why is my deployment unavailable? | Deployment health |
| Why did my pipeline fail? | CI/CD investigation |
| Why is API latency increasing? | Observability investigation |
| What changed in this repository? | Repository analysis |
| What caused this incident? | Incident investigation |

The system should identify the relevant tools before collecting evidence.

## 5. Target and Context Resolution

Infrastructure investigations require an explicit target.

For Kubernetes, the target includes:

- Cluster context.
- Namespace.
- Resource type.
- Resource name, when known.

The application must use the selected context rather than assuming the current kubectl context.

If a target cannot be determined, the platform should request clarification rather than silently inspecting an unintended cluster.

## 6. Evidence Collection

The Go DevOps Engine provides infrastructure information to the AI backend.

### Kubernetes evidence

Initial supported inspection capabilities:

- Cluster connectivity.
- Kubernetes version.
- Nodes.
- Namespaces.
- Pods.
- Events.

Future evidence sources:

- Deployments.
- ReplicaSets.
- StatefulSets.
- DaemonSets.
- Services.
- Endpoints.
- Container logs.
- Resource utilization.
- Pod conditions and scheduling information.

### CI/CD evidence

Planned sources:

- Pipeline status.
- Job status.
- Job logs.
- Failed stages.
- Recent commits.
- Pipeline configuration.

### Observability evidence

Planned sources:

- Prometheus metrics.
- Loki logs.
- OpenTelemetry traces.
- Service health indicators.
- Error rates and latency.

### Repository evidence

Planned sources:

- Source code.
- Dockerfiles.
- Kubernetes manifests.
- Helm charts.
- Terraform configuration.
- CI/CD configuration.
- Project documentation.

## 7. Evidence Validation

Before AI analysis, collected data should be checked for:

- Successful API retrieval.
- Missing or incomplete information.
- Resource timestamps.
- Target context and namespace.
- Data freshness.
- Source identification.

The platform must not treat missing data as proof that a resource or issue does not exist.

If an integration is unavailable, the response must identify that limitation.

## 8. AI Analysis

The AI backend receives the validated evidence and the user's question.

The model should:

1. Summarize the observed state.
2. Identify relevant symptoms.
3. Correlate available evidence.
4. Identify likely root causes.
5. Explain the reasoning.
6. Highlight missing evidence.
7. Recommend diagnostic or corrective next steps.

### Example

Question:

> Why is my payment-service pod restarting?

Collected evidence:

- Pod phase: Running.
- Container restart count: 8.
- Last termination reason: OOMKilled.
- Memory limit: 512 MiB.
- Recent memory usage: Not yet available.

Possible analysis:

The container has restarted repeatedly and its previous termination reason was OOMKilled. This indicates that the container exceeded its available memory limit.

The platform should distinguish this confirmed termination reason from any unverified explanation for why memory consumption increased.

## 9. Investigation Response

The frontend should display investigation results in a structured format.

Recommended response sections:

### Investigation Summary

A short description of the issue.

### Observed Evidence

Facts retrieved from actual integrations.

### Likely Root Cause

An explanation supported by the collected evidence.

### Impact

Known or potential impact on workloads and services.

### Recommended Actions

Diagnostic steps and potential corrective actions.

### Evidence Sources

The API, resource, log, metric, event, or repository reference supporting each finding.

### Confidence and Limitations

Explain uncertainty and missing information. Avoid presenting an unsupported confidence score.

## 10. Kubernetes Resource Exploration Workflow

The Cluster Explorer will use the Go API directly for resource inspection.

```mermaid
flowchart TD
    A["Open Cluster Explorer"] --> B["Retrieve Kubernetes contexts"]
    B --> C["Select context"]
    C --> D["Check API connectivity"]
    D --> E["Load cluster resources"]
    E --> F["Select namespace"]
    F --> G["Inspect nodes, pods or events"]
    G --> H["Display resource details"]
```

The frontend should clearly display the selected cluster and namespace.

## 11. AI Assistant Workflow

The AI Assistant will support both general DevOps questions and evidence-backed investigations.

For general questions, the backend may answer using its model and available knowledge.

For infrastructure questions, it must retrieve operational evidence before making claims about the user's actual environment.

The system should not invent:

- Pod status.
- Deployment state.
- Pipeline results.
- Metric values.
- Log entries.
- Incident details.

## 12. Error Handling

The application must handle:

| Failure | Expected Behavior |
|---|---|
| Kubernetes API unavailable | Report connection failure |
| Invalid context | Report invalid target |
| Authentication failure | Report access problem |
| Missing resource | Report resource not found |
| Ollama unavailable | Report model service unavailable |
| AI timeout | Return a controlled error |
| Incomplete evidence | Explain what could not be retrieved |
| Integration unavailable | Identify the unavailable source |

Errors should be logged with useful diagnostic information without exposing credentials or secrets.

## 13. Read-Only and Remediation Workflow

The initial platform only supports inspection and recommendations.

It must not automatically:

- Delete pods.
- Restart deployments.
- Modify Kubernetes resources.
- Apply Terraform changes.
- Change CI/CD configurations.
- Modify production infrastructure.

Future remediation capabilities must follow this process:

```mermaid
flowchart TD
    A["AI identifies a potential fix"] --> B["Generate remediation proposal"]
    B --> C["Validate proposed changes"]
    C --> D["Present impact and risks"]
    D --> E["Request explicit human approval"]
    E --> F{"Approved?"}
    F -->|No| G["Do not execute"]
    F -->|Yes| H["Execute through restricted integration"]
    H --> I["Record audit event"]
    I --> J["Verify resulting state"]
```

Human approval must be explicit and tied to the specific proposed operation.

## 14. Investigation History

Future persistence capabilities will support:

- Investigation ID.
- User question.
- Selected target.
- Investigation timestamp.
- Collected evidence references.
- Findings.
- Recommendations.
- Execution and approval records, when applicable.

Sensitive information must not be stored unnecessarily.

## 15. Workflow Design Principles

1. Evidence must precede infrastructure conclusions.
2. Every infrastructure request must have a clear target.
3. Missing evidence must be visible.
4. AI analysis must be explainable.
5. Recommendations must be separate from executed actions.
6. Infrastructure access must remain read-only initially.
7. Failures must be reported clearly.
8. Future remediation must require human approval.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update as investigation workflows and integrations are implemented.