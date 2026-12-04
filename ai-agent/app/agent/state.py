from typing import Literal, TypedDict

IntentType = Literal[
    "kubernetes_troubleshooting",
    "kubernetes_status",
    "iac_or_cicd",
    "observability",
    "general_devops",
]


class SourceReference(TypedDict, total=False):
    kind: str
    title: str
    detail: str


class AgentState(TypedDict, total=False):
    messages: list[dict[str, str]]
    latest_query: str
    kubernetes_context: str | None
    namespace: str | None
    pod_name: str | None
    repo_id: str | None
    cicd_provider: str | None
    cicd_project: str | None
    pipeline_id: int | None
    cicd_job_id: int | None
    cicd_job_name: str | None
    observability_service: str | None
    trace_id: str | None
    incident_id: str | None
    intent: IntentType
    intent_reason: str
    investigation_steps: list[str]
    evidence_notes: list[str]
    sources: list[SourceReference]
    system_instruction: str
    response: str
    model: str
    done: bool
