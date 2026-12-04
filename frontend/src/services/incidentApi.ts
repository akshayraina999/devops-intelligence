import { aiRequest } from "./aiApi";

export type IncidentSeverity = "critical" | "high" | "medium" | "low";
export type IncidentStatus = "open" | "investigating" | "mitigated" | "resolved";

export interface IncidentEvidenceItem {
    source: string;
    title: string;
    detail: string;
    severity: IncidentSeverity;
    timestamp?: string;
}

export interface IncidentTimelineEvent {
    id: string;
    incident_id: string;
    timestamp: string;
    event_type:
        | "detected"
        | "correlated"
        | "reopened"
        | "status_change"
        | "hypothesis_generated"
        | "note"
        | "created";
    actor: string;
    summary: string;
    detail?: string;
}

export interface IncidentHypothesis {
    id: string;
    incident_id: string;
    title: string;
    confidence: "high" | "medium" | "low";
    reasoning: string;
    supporting_evidence: string[];
    recommended_checks: string[];
    generated_by: "rule_engine" | "ai_agent";
    created_at: string;
}

export interface IncidentRecord {
    id: string;
    fingerprint: string;
    group_key: string;
    title: string;
    summary: string;
    severity: IncidentSeverity;
    status: IncidentStatus;
    service: string;
    namespace: string;
    kubernetes_context?: string;
    source_types: string[];
    occurrence_count: number;
    first_seen: string;
    last_seen: string;
    resolved_at?: string;
    evidence: IncidentEvidenceItem[];
    timeline: IncidentTimelineEvent[];
    hypotheses: IncidentHypothesis[];
}

export interface IncidentSummaryStats {
    total: number;
    open_count: number;
    investigating_count: number;
    mitigated_count: number;
    resolved_count: number;
    critical_active_count: number;
    high_active_count: number;
    grouped_services_count: number;
}

export interface IncidentListResponse {
    stats: IncidentSummaryStats;
    items: IncidentRecord[];
}

export interface IncidentSyncResponse {
    kubernetes_context?: string;
    created_count: number;
    updated_count: number;
    reopened_count: number;
    warnings: string[];
    stats: IncidentSummaryStats;
    items: IncidentRecord[];
}

export function listIncidents(options?: {
    status?: IncidentStatus;
    severity?: IncidentSeverity;
    search?: string;
    limit?: number;
}): Promise<IncidentListResponse> {
    const params = new URLSearchParams();
    if (options?.status) params.set("status", options.status);
    if (options?.severity) params.set("severity", options.severity);
    if (options?.search) params.set("search", options.search);
    if (options?.limit) params.set("limit", String(options.limit));
    const qs = params.toString();
    return aiRequest<IncidentListResponse>(
        `/api/v1/incidents${qs ? `?${qs}` : ""}`,
    );
}

export function syncIncidents(payload?: {
    kubernetes_context?: string;
    namespace?: string;
    cicd_provider?: string;
    cicd_project?: string;
}): Promise<IncidentSyncResponse> {
    return aiRequest<IncidentSyncResponse>("/api/v1/incidents/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload ?? {}),
    });
}

export function createManualIncident(payload: {
    title: string;
    summary: string;
    severity: IncidentSeverity;
    service: string;
    namespace: string;
    kubernetes_context?: string;
}): Promise<IncidentRecord> {
    return aiRequest<IncidentRecord>("/api/v1/incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
}

export function updateIncidentStatus(
    incidentId: string,
    payload: { status: IncidentStatus; note?: string },
): Promise<IncidentRecord> {
    return aiRequest<IncidentRecord>(
        `/api/v1/incidents/${encodeURIComponent(incidentId)}/status`,
        {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        },
    );
}

export function addIncidentNote(
    incidentId: string,
    note: string,
): Promise<IncidentRecord> {
    return aiRequest<IncidentRecord>(
        `/api/v1/incidents/${encodeURIComponent(incidentId)}/notes`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ note }),
        },
    );
}

export function hypothesizeIncident(
    incidentId: string,
): Promise<{ incident: IncidentRecord; generated_hypothesis: IncidentHypothesis }> {
    return aiRequest<{
        incident: IncidentRecord;
        generated_hypothesis: IncidentHypothesis;
    }>(`/api/v1/incidents/${encodeURIComponent(incidentId)}/hypothesize`, {
        method: "POST",
    });
}
