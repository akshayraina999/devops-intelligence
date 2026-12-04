from typing import Any, Literal

from pydantic import BaseModel, Field

RemediationActionType = Literal[
    "rollout_restart_deployment",
    "scale_deployment",
    "cordon_node",
    "uncordon_node",
    "capture_pod_diagnostics",
]

RemediationStatus = Literal[
    "pending_approval",
    "approved",
    "rejected",
    "executed",
    "failed",
]

RiskLevel = Literal["low", "medium", "high"]


class DependencyNode(BaseModel):
    id: str
    kind: str
    name: str
    namespace: str | None = None
    status: str | None = None
    detail: str | None = None
    source: str = "kubernetes"


class DependencyEdge(BaseModel):
    source: str
    target: str
    relation: str
    detail: str | None = None


class DependencyMapResponse(BaseModel):
    kubernetes_context: str | None = None
    namespace: str | None = None
    nodes: list[DependencyNode] = Field(default_factory=list)
    edges: list[DependencyEdge] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class HistoricalDeltaItem(BaseModel):
    category: str
    title: str
    baseline: str
    current: str
    trend: Literal["regression", "improved", "stable", "new"]
    detail: str | None = None


class HistoricalComparisonResponse(BaseModel):
    kubernetes_context: str | None = None
    namespace: str | None = None
    service: str | None = None
    prior_incidents_count: int = 0
    recurring_groups: list[str] = Field(default_factory=list)
    recent_workflows_count: int = 0
    deltas: list[HistoricalDeltaItem] = Field(default_factory=list)
    summary: str


class AuditLogEntry(BaseModel):
    id: str
    timestamp: str
    actor: str
    action: str
    resource: str
    outcome: Literal["success", "denied", "failed", "simulated"]
    risk_level: RiskLevel = "low"
    details: dict[str, Any] = Field(default_factory=dict)


class AuditLogListResponse(BaseModel):
    total: int
    items: list[AuditLogEntry]


class RemediationProposalRequest(BaseModel):
    action_type: RemediationActionType
    target_name: str = Field(min_length=1, max_length=253)
    namespace: str = Field(default="default", max_length=128)
    kubernetes_context: str = Field(min_length=1, max_length=128)
    reason: str = Field(min_length=3, max_length=1000)
    replicas: int | None = Field(default=None, ge=0, le=20)
    incident_id: str | None = Field(default=None, max_length=64)
    workflow_run_id: str | None = Field(default=None, max_length=64)
    proposed_by: str = Field(default="operator", max_length=80)


class RemediationDecisionRequest(BaseModel):
    decision: Literal["approve", "reject"]
    reviewer: str = Field(default="operator", max_length=80)
    comment: str | None = Field(default=None, max_length=1000)


class RemediationExecuteRequest(BaseModel):
    dry_run: bool = True
    executor: str = Field(default="operator", max_length=80)


class RemediationRecord(BaseModel):
    id: str
    action_type: RemediationActionType
    target_name: str
    namespace: str
    kubernetes_context: str
    command_preview: str
    rollback_hint: str
    risk_level: RiskLevel
    reason: str
    status: RemediationStatus
    replicas: int | None = None
    incident_id: str | None = None
    workflow_run_id: str | None = None
    proposed_by: str
    reviewed_by: str | None = None
    review_comment: str | None = None
    reviewed_at: str | None = None
    executed_at: str | None = None
    execution_mode: Literal["dry_run", "live"] | None = None
    execution_output: str | None = None
    created_at: str


class RemediationListResponse(BaseModel):
    pending_count: int
    approved_count: int
    executed_count: int
    rejected_count: int
    live_execution_enabled: bool
    items: list[RemediationRecord]


class WorkflowStepResult(BaseModel):
    step: str
    status: Literal["completed", "skipped", "warning"]
    summary: str
    findings: list[str] = Field(default_factory=list)
    duration_ms: float = 0.0


class WorkflowRunRequest(BaseModel):
    goal: str = Field(min_length=3, max_length=1000)
    kubernetes_context: str | None = Field(default=None, max_length=128)
    namespace: str | None = Field(default=None, max_length=128)
    service: str | None = Field(default=None, max_length=128)
    incident_id: str | None = Field(default=None, max_length=64)
    create_remediation_proposals: bool = True


class WorkflowRunRecord(BaseModel):
    id: str
    goal: str
    kubernetes_context: str | None = None
    namespace: str | None = None
    service: str | None = None
    incident_id: str | None = None
    status: Literal["completed", "completed_with_warnings"]
    steps: list[WorkflowStepResult] = Field(default_factory=list)
    blast_radius: list[str] = Field(default_factory=list)
    historical_notes: list[str] = Field(default_factory=list)
    synthesis: str
    proposed_remediation_ids: list[str] = Field(default_factory=list)
    used_llm: bool = False
    created_at: str


class WorkflowRunListResponse(BaseModel):
    items: list[WorkflowRunRecord]
