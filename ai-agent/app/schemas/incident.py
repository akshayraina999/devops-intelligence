from typing import Literal

from pydantic import BaseModel, Field

IncidentSeverity = Literal["critical", "high", "medium", "low"]
IncidentStatus = Literal["open", "investigating", "mitigated", "resolved"]
IncidentConfidence = Literal["high", "medium", "low"]


class IncidentEvidenceItem(BaseModel):
    source: str
    title: str
    detail: str
    severity: IncidentSeverity = "medium"
    timestamp: str | None = None


class IncidentTimelineEvent(BaseModel):
    id: str
    incident_id: str
    timestamp: str
    event_type: Literal[
        "detected",
        "correlated",
        "reopened",
        "status_change",
        "hypothesis_generated",
        "note",
        "created",
    ]
    actor: str
    summary: str
    detail: str | None = None


class IncidentHypothesis(BaseModel):
    id: str
    incident_id: str
    title: str
    confidence: IncidentConfidence
    reasoning: str
    supporting_evidence: list[str] = Field(default_factory=list)
    recommended_checks: list[str] = Field(default_factory=list)
    generated_by: Literal["rule_engine", "ai_agent"] = "rule_engine"
    created_at: str


class IncidentRecord(BaseModel):
    id: str
    fingerprint: str
    group_key: str
    title: str
    summary: str
    severity: IncidentSeverity
    status: IncidentStatus
    service: str
    namespace: str
    kubernetes_context: str | None = None
    source_types: list[str] = Field(default_factory=list)
    occurrence_count: int = 1
    first_seen: str
    last_seen: str
    resolved_at: str | None = None
    evidence: list[IncidentEvidenceItem] = Field(default_factory=list)
    timeline: list[IncidentTimelineEvent] = Field(default_factory=list)
    hypotheses: list[IncidentHypothesis] = Field(default_factory=list)


class IncidentSummaryStats(BaseModel):
    total: int
    open_count: int
    investigating_count: int
    mitigated_count: int
    resolved_count: int
    critical_active_count: int
    high_active_count: int
    grouped_services_count: int


class IncidentListResponse(BaseModel):
    stats: IncidentSummaryStats
    items: list[IncidentRecord]


class IncidentSyncRequest(BaseModel):
    kubernetes_context: str | None = Field(default=None, max_length=128)
    namespace: str | None = Field(default=None, max_length=128)
    cicd_provider: str | None = Field(default=None, max_length=32)
    cicd_project: str | None = Field(default=None, max_length=256)


class IncidentSyncResponse(BaseModel):
    kubernetes_context: str | None = None
    created_count: int
    updated_count: int
    reopened_count: int
    warnings: list[str] = Field(default_factory=list)
    stats: IncidentSummaryStats
    items: list[IncidentRecord]


class IncidentCreateRequest(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    summary: str = Field(min_length=3, max_length=2000)
    severity: IncidentSeverity = "high"
    service: str = Field(min_length=1, max_length=128)
    namespace: str = Field(default="default", max_length=128)
    kubernetes_context: str | None = Field(default=None, max_length=128)
    evidence: list[IncidentEvidenceItem] = Field(default_factory=list)


class IncidentStatusUpdateRequest(BaseModel):
    status: IncidentStatus
    note: str | None = Field(default=None, max_length=1000)
    actor: str = Field(default="operator", max_length=80)


class IncidentNoteRequest(BaseModel):
    note: str = Field(min_length=1, max_length=2000)
    actor: str = Field(default="operator", max_length=80)


class IncidentHypothesizeResponse(BaseModel):
    incident: IncidentRecord
    generated_hypothesis: IncidentHypothesis
