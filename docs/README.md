# DevOps Intelligence — Documentation

Welcome to the official documentation for **DevOps Intelligence**, an AI-powered platform for DevOps and SRE investigation, infrastructure visibility, and incident analysis.

This documentation describes the project's requirements, architecture, implementation, security model, setup procedures, and development roadmap.

## Documentation Structure

### 1. Project Overview

| Document | Description |
|---|---|
| [Project Requirements](project-requirements.md) | Product vision, objectives, functional requirements, and expected capabilities |
| [Security and Safety](security-and-safety.md) | Security architecture, read-only access, credential protection, and human-approved remediation |

### 2. Architecture

| Document | Description |
|---|---|
| [System Architecture](architecture/system-architecture.md) | System components, architecture diagrams, integrations, and communication flow |
| [Technology Stack](architecture/technology-stack.md) | Technologies, frameworks, tools, and their responsibilities |
| [Project Workflow](architecture/project-workflow.md) | How the platform investigates infrastructure and DevOps problems |

### 3. API Documentation

| Document | Description |
|---|---|
| [API Reference](api/README.md) | Available API endpoints, request parameters, and response formats |

### 4. Development

| Document | Description |
|---|---|
| [Development Guide](development/README.md) | Development environment, coding standards, testing, and contribution workflow |
| [Project Roadmap](development/project-roadmap.md) | Planned implementation phases and development milestones |
| [Implementation Status](development/implementation-status.md) | Current implementation status and completed capabilities |

### 5. Setup and Installation

| Document | Description |
|---|---|
| [Setup Guide](setup/README.md) | Local environment setup, dependencies, configuration, and application startup |

## Project Components

| Component | Technology | Responsibility |
|---|---|---|
| Frontend | React, TypeScript, Vite | User interface and investigation workflows |
| AI Backend | Python, FastAPI, LangGraph | AI orchestration and investigation reasoning |
| DevOps Engine | Go, Kubernetes client-go | Infrastructure discovery and inspection |
| LLM Runtime | Ollama | Local language model inference |
| Vector Database | ChromaDB | Planned knowledge retrieval |
| Relational Database | PostgreSQL | Planned application data storage |
| Kubernetes | Minikube / Kubernetes | Local development and future deployment |

## Current Development Scope

The initial implementation focuses on:

- Local AI inference using Ollama.
- AI backend APIs using FastAPI.
- Kubernetes context discovery.
- Kubernetes node, namespace, pod, and event inspection.
- React-based application interface.
- Read-only infrastructure investigation.

Repository intelligence, CI/CD integrations, observability correlation, persistent storage, and automated deployment are planned for subsequent phases.

Refer to the [Implementation Status](development/implementation-status.md) and [Project Roadmap](development/project-roadmap.md) for details.

## Security Principles

DevOps Intelligence follows these principles:

1. Read-only infrastructure access by default.
2. No destructive operations without explicit human approval.
3. No exposure of credentials or secrets to AI models.
4. Evidence-based investigation and recommendations.
5. Auditable execution of any future approved remediation.

See [Security and Safety](security-and-safety.md) for the complete policy.

## Documentation Maintenance

Documentation should be updated whenever:

- A major architectural decision changes.
- An API endpoint is added, modified, or removed.
- A development milestone is completed.
- Security controls or permissions change.
- Installation or configuration requirements change.

Documentation must accurately distinguish implemented capabilities from planned functionality.

---

**Project:** DevOps Intelligence  
**Documentation Status:** Initial Development  
**Maintained by:** DevOps Intelligence Project