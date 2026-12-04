import { aiRequest } from "./aiApi";

export type RemediationActionType =
    | "rollout_restart_deployment"
    | "scale_deployment"
    | "cordon_node"
    | "uncordon_node"
    | "capture_pod_diagnostics";

export type RemediationStatus =
    | "pending_approval"
    | "approved"
    | "rejected"
    | "executed"
    | "failed";

export interface DependencyNode {
    id: string;
    kind: string;
    name: string;
    namespace?: string;
    status?: string;
    detail?: string;
    source: string;
}

export interface DependencyEdge {
    source: string;
    target: string;
    relation: string;
    detail?: string;
}

export interface DependencyMapResponse {
    kubernetes_context?: string;
    namespace?: string;
    nodes: DependencyNode[];
    edges: DependencyEdge[];
    warnings: string[];
}

export interface HistoricalDeltaItem {
    category: string;
    title: string;
    baseline: string;
    current: string;
    trend: "regression" | "improved" | "stable" | "new";
    detail?: string;
}

export interface HistoricalComparisonResponse {
    kubernetes_context?: string;
    namespace?: string;
    service?: string;
    prior_incidents_count: number;
    recurring_groups: string[];
    recent_workflows_count: number;
    deltas: HistoricalDeltaItem[];
    summary: string;
}

export interface WorkflowStepResult {
    step: string;
    status: "completed" | "skipped" | "warning";
    summary: string;
    findings: string[];
    duration_ms: number;
}

export interface WorkflowRunRecord {
    id: string;
    goal: string;
    kubernetes_context?: string;
    namespace?: string;
    service?: string;
    incident_id?: string;
    status: "completed" | "completed_with_warnings";
    steps: WorkflowStepResult[];
    blast_radius: string[];
    historical_notes: string[];
    synthesis: string;
    proposed_remediation_ids: string[];
    used_llm: boolean;
    created_at: string;
}

export interface RemediationRecord {
    id: string;
    action_type: RemediationActionType;
    target_name: string;
    namespace: string;
    kubernetes_context: string;
    command_preview: string;
    rollback_hint: string;
    risk_level: "low" | "medium" | "high";
    reason: string;
    status: RemediationStatus;
    replicas?: number;
    incident_id?: string;
    workflow_run_id?: string;
    proposed_by: string;
    reviewed_by?: string;
    review_comment?: string;
    reviewed_at?: string;
    executed_at?: string;
    execution_mode?: "dry_run" | "live";
    execution_output?: string;
    created_at: string;
}

export interface RemediationListResponse {
    pending_count: number;
    approved_count: number;
    executed_count: number;
    rejected_count: number;
    live_execution_enabled: boolean;
    items: RemediationRecord[];
}

export interface AuditLogEntry {
    id: string;
    timestamp: string;
    actor: string;
    action: string;
    resource: string;
    outcome: "success" | "denied" | "failed" | "simulated";
    risk_level: "low" | "medium" | "high";
    details: Record<string, unknown>;
}

export interface AuditLogListResponse {
    total: number;
    items: AuditLogEntry[];
}

export interface SecurityStatus {
    auth_enabled: boolean;
    configured_token_count: number;
    rate_limit_rpm: number;
    max_request_bytes: number;
    remediation_execution_enabled: boolean;
    devops_engine_token_configured: boolean;
    secret_redaction_active: boolean;
}

export function getSecurityStatus(): Promise<SecurityStatus> {
    return aiRequest<SecurityStatus>("/api/v1/security/status");
}

export function getDependencyTopology(options: {
    kubernetes_context?: string;
    namespace?: string;
}): Promise<DependencyMapResponse> {
    const params = new URLSearchParams();
    if (options.kubernetes_context) {
        params.set("kubernetes_context", options.kubernetes_context);
    }
    if (options.namespace) {
        params.set("namespace", options.namespace);
    }
    const qs = params.toString();
    return aiRequest<DependencyMapResponse>(
        `/api/v1/workflows/topology${qs ? `?${qs}` : ""}`,
    );
}

export function getHistoricalComparison(options: {
    kubernetes_context?: string;
    namespace?: string;
    service?: string;
}): Promise<HistoricalComparisonResponse> {
    const params = new URLSearchParams();
    if (options.kubernetes_context) {
        params.set("kubernetes_context", options.kubernetes_context);
    }
    if (options.namespace) {
        params.set("namespace", options.namespace);
    }
    if (options.service) {
        params.set("service", options.service);
    }
    const qs = params.toString();
    return aiRequest<HistoricalComparisonResponse>(
        `/api/v1/workflows/history-compare${qs ? `?${qs}` : ""}`,
    );
}

export function triggerMultistepInvestigation(payload: {
    goal: string;
    kubernetes_context?: string;
    namespace?: string;
    service?: string;
    create_remediation_proposals?: boolean;
}): Promise<WorkflowRunRecord> {
    return aiRequest<WorkflowRunRecord>("/api/v1/workflows/investigate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
}

export function listWorkflowRuns(limit = 30): Promise<{ items: WorkflowRunRecord[] }> {
    return aiRequest<{ items: WorkflowRunRecord[] }>(
        `/api/v1/workflows/runs?limit=${limit}`,
    );
}

export function listRemediations(): Promise<RemediationListResponse> {
    return aiRequest<RemediationListResponse>("/api/v1/remediations");
}

export function proposeRemediation(payload: {
    action_type: RemediationActionType;
    target_name: string;
    namespace: string;
    kubernetes_context: string;
    reason: string;
    replicas?: number;
    proposed_by?: string;
}): Promise<RemediationRecord> {
    return aiRequest<RemediationRecord>("/api/v1/remediations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
}

export function decideRemediation(
    id: string,
    payload: { decision: "approve" | "reject"; reviewer?: string; comment?: string },
): Promise<RemediationRecord> {
    return aiRequest<RemediationRecord>(
        `/api/v1/remediations/${encodeURIComponent(id)}/decision`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        },
    );
}

export function executeRemediation(
    id: string,
    payload: { dry_run: boolean; executor?: string },
): Promise<RemediationRecord> {
    return aiRequest<RemediationRecord>(
        `/api/v1/remediations/${encodeURIComponent(id)}/execute`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        },
    );
}

export function listAuditLogs(limit = 100): Promise<AuditLogListResponse> {
    return aiRequest<AuditLogListResponse>(`/api/v1/audit?limit=${limit}`);
}
