# DevOps Intelligence — Project Requirements

**Project:** DevOps Intelligence  
**Document Type:** Product Requirements Document (PRD)  
**Status:** Initial specification  
**Version:** 1.0

---

## 1. Project Overview

DevOps Intelligence is an AI-powered DevOps and Site Reliability Engineering (SRE) platform designed to help engineers monitor, investigate, troubleshoot, and understand infrastructure and application issues through a unified interface.

The platform combines Kubernetes inspection, CI/CD analysis, infrastructure configuration analysis, repository intelligence, and observability data with AI-driven investigation workflows.

The objective is to reduce manual troubleshooting effort and help engineers identify root causes faster using actual infrastructure evidence.

This is not intended to be a generic AI chatbot. It is an engineering intelligence platform that retrieves operational data, analyzes relationships between events, and provides evidence-backed recommendations.

## 2. Problem Statement

DevOps engineers typically use multiple independent tools to investigate operational problems:

- Kubernetes CLI and dashboards
- Cloud provider consoles
- CI/CD platforms
- Git repositories
- Terraform and Helm configurations
- Prometheus and Grafana
- Centralized logging platforms
- Distributed tracing systems
- Documentation and runbooks

Investigating an incident often requires manually collecting information from these systems and correlating it.

This creates several challenges:

1. Troubleshooting takes significant time.
2. Relevant information is distributed across multiple platforms.
3. Root-cause identification depends heavily on individual experience.
4. Relationships between deployments, infrastructure changes, logs, and metrics can be difficult to identify.
5. Incident investigation and knowledge sharing are often inconsistent.

DevOps Intelligence aims to bring these capabilities into one platform and use AI to assist with investigation and analysis.

## 3. Project Objectives

The platform should achieve the following:

1. Provide a unified interface for DevOps and infrastructure operations.
2. Discover and inspect configured Kubernetes clusters.
3. Identify unhealthy workloads and infrastructure conditions.
4. Investigate Kubernetes failures using events, pod states, logs, and resource information.
5. Analyze CI/CD pipeline failures.
6. Understand Terraform, Helm, Kubernetes manifests, and application repositories.
7. Correlate metrics, logs, and traces to investigate incidents.
8. Provide AI-powered root-cause analysis.
9. Maintain investigation history and supporting evidence.
10. Recommend corrective actions with explanations and risk information.
11. Introduce controlled remediation only through explicit human approval.

## 4. Target Users

- DevOps Engineers
- Site Reliability Engineers
- Platform Engineers
- Kubernetes Administrators
- Cloud Infrastructure Engineers
- Engineering teams responsible for production reliability

## 5. Core Features

### 5.1 Overview Dashboard

A centralized dashboard showing:

- Configured integrations
- Kubernetes cluster connection status
- Cluster health information
- Node and workload status
- Active incidents and investigations
- CI/CD pipeline status
- AI service availability
- Recent operational activity

All displayed operational information must come from actual integrations. The application must not present fabricated or placeholder information as live infrastructure data.

### 5.2 Kubernetes Cluster Management

The platform must discover Kubernetes contexts from the configured kubeconfig.

Capabilities:

- Discover all configured contexts.
- Display cluster and context information.
- Check cluster API connectivity.
- Identify the currently configured kubectl context.
- Display connection status.
- Allow users to select a cluster through a global frontend dropdown.
- Keep unreachable clusters visible.
- Support multiple clusters without changing the user's kubectl current context.

Connection states should include:

- Connected
- Unreachable
- Authentication Error
- Permission Denied
- Configuration Error
- Checking

### 5.3 Kubernetes Explorer

Provide read-only access to Kubernetes resources.

Initial resources:

- Nodes
- Namespaces
- Pods
- Events

Future resources:

- Deployments
- ReplicaSets
- Services
- Ingress
- Jobs and CronJobs
- ConfigMaps metadata
- Workload relationships

Users should be able to filter resources by cluster and namespace.

### 5.4 AI Assistant

The AI Assistant is the central investigation interface.

Users should be able to ask questions such as:

- Why is my pod in CrashLoopBackOff?
- Why is my deployment unavailable?
- Which pods are restarting frequently?
- Why are containers failing readiness probes?
- What caused the latest deployment failure?
- Are there any unusual changes in the cluster?
- What is the likely root cause of this incident?

The assistant should:

1. Understand the question.
2. Identify the required information.
3. Retrieve relevant operational evidence.
4. Analyze the collected information.
5. Explain its findings.
6. Provide evidence references.
7. Recommend the next diagnostic or corrective steps.

It must distinguish confirmed facts from hypotheses and clearly identify unavailable information.

### 5.5 Repository Intelligence

The platform should connect to approved Git repositories and understand:

- Application source code
- Dockerfiles
- Kubernetes manifests
- Helm charts
- Terraform configurations
- CI/CD pipeline definitions
- Application configuration
- Documentation and runbooks

Users should be able to ask questions about their repositories and receive answers supported by file and line references where possible.

### 5.6 CI/CD Intelligence

Integrate with CI/CD platforms, initially targeting GitLab.

Capabilities:

- Discover pipelines.
- Inspect pipeline status.
- Retrieve job information.
- Analyze failed jobs.
- Identify meaningful errors in job logs.
- Relate failures to repository changes.
- Recommend corrective steps.

The initial integration must not trigger pipelines or modify pipeline configurations.

### 5.7 Observability Intelligence

Integrate with:

- Prometheus for metrics
- Grafana for visualization
- Loki for logs
- OpenTelemetry for distributed traces

The platform should correlate information across these sources.

Example:

A user reports that an application is responding slowly. The platform should be able to investigate latency metrics, relevant logs, traces, and recent deployment events to identify possible causes.

### 5.8 Incident Center

The Incident Center should provide:

- Incident and investigation records
- Timeline of relevant events
- Affected services and infrastructure
- Supporting metrics, logs, and traces
- AI-generated findings
- Root-cause hypotheses
- Recommended actions
- Investigation history

### 5.9 Remediation Recommendations

The AI should recommend actions such as:

- Investigating a failed container
- Correcting a configuration
- Adjusting resource requests or limits
- Reviewing deployment changes
- Checking service dependencies
- Correcting pipeline configuration

The initial platform is strictly read-only. Actual remediation execution is a future capability and must require explicit human approval.

## 6. Non-Functional Requirements

### Security
- Never expose Kubernetes credentials or application secrets.
- Use least-privilege access.
- Keep infrastructure integrations read-only initially.
- Protect investigation data.
- Require authentication before exposing the platform beyond trusted local development.

### Reliability
- Handle unavailable clusters and integrations gracefully.
- Apply request timeouts.
- Avoid unlimited retries and concurrent API requests.
- Distinguish unavailable data from empty results.

### Performance
- Retrieve independent evidence sources concurrently where safe.
- Avoid unnecessarily querying large clusters.
- Support pagination for large resource collections.
- Keep the frontend responsive during investigations.

### Maintainability
- Keep frontend, AI orchestration, and infrastructure integrations separated.
- Use stable API contracts.
- Add tests for critical workflows.
- Document implementation decisions.

### Scalability
- Support multiple Kubernetes contexts.
- Allow additional integrations without redesigning the entire application.
- Support containerized deployment and future Kubernetes hosting.

## 7. Technology Stack

| Component | Technology |
|---|---|
| Frontend | React |
| Frontend language | TypeScript |
| Frontend build tool | Vite |
| UI icons | Lucide React |
| AI backend | Python |
| API framework | FastAPI |
| AI orchestration | LangGraph |
| Local LLM runtime | Ollama |
| Initial LLM | qwen3:8b |
| DevOps engine | Go |
| Kubernetes integration | Kubernetes client-go |
| Primary database | PostgreSQL |
| Vector database | ChromaDB |
| Containerization | Docker |
| Local Kubernetes | Minikube |
| Deployment packaging | Helm |
| Metrics | Prometheus |
| Dashboards | Grafana |
| Logging | Loki |
| Tracing | OpenTelemetry |
| CI/CD integration | GitLab |

Technologies will be introduced progressively as their corresponding features are implemented.

## 8. High-Level Architecture

The application consists of three primary layers.

### Frontend Layer
React provides the user interface, global cluster selection, resource explorers, investigation history, and AI Assistant.

### AI Orchestration Layer
Python and FastAPI handle AI requests, workflow orchestration, retrieval, and communication with Ollama.

LangGraph will coordinate multi-step investigations and approved tool execution.

### DevOps Integration Layer
Go provides infrastructure APIs and integrations with Kubernetes and future operational platforms.

The Go service retrieves infrastructure data and returns normalized responses to the AI backend or frontend.

### Supporting Services
PostgreSQL, ChromaDB, Prometheus, Loki, and OpenTelemetry will be introduced as required by later features.

## 9. Security and Operational Boundaries

The initial platform will operate in read-only mode.

The AI must never independently:

- Delete Kubernetes resources.
- Restart production workloads.
- Modify deployments.
- Change cluster configuration.
- Apply or destroy Terraform resources.
- Modify Helm releases.
- Trigger CI/CD pipelines.
- Change repository contents.

Future write operations must use a separate controlled execution mechanism with validation, explicit human approval, restricted permissions, and audit logging.

## 10. Definition of Success

The platform should enable an engineer to:

1. Open the application.
2. Select a configured Kubernetes cluster.
3. View its actual operational state.
4. Ask the AI Assistant a troubleshooting question.
5. Have the platform retrieve relevant evidence.
6. Receive an explanation of the likely root cause.
7. Verify the findings through supporting evidence.
8. Receive actionable recommendations.

The ultimate goal is to reduce investigation time, improve operational visibility, and make DevOps troubleshooting more consistent and evidence-driven.

---

**Document ownership:** DevOps Intelligence Project  
**Review policy:** Update this document whenever project scope or core requirements change.