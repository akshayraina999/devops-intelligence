
const API_BASE_URL = "/devops-api";

export interface ClusterStatus {
    context: string;
    cluster: string;
    namespace: string;
    server: string;
    current: boolean;
    connected: boolean;
    status: "healthy" | "degraded" | "unreachable" | string;
    kubernetes_version?: string;
    platform?: string;

    node_count: number;
    ready_nodes: number;
    namespace_count: number;

    pod_count: number;
    running_pods: number;
    pending_pods: number;
    failed_pods: number;
    unhealthy_pods: number;
    restart_count: number;

    error?: string;
}

export interface ClusterStatusesResponse {
    current_context: string;
    clusters: ClusterStatus[];
}

export interface ClusterNode {
    name: string;
    status: string;
    roles: string[];
    version: string;
    internal_ip: string;
    os_image: string;
    architecture: string;
}

export interface ClusterNamespace {
    name: string;
    status: string;
}

export interface ClusterPod {
    name: string;
    namespace: string;
    phase: string;
    ready_containers: number;
    total_containers: number;
    restarts: number;
    node_name: string;
    reason?: string;
    issues?: string[];
}

export interface ClusterEvent {
    namespace: string;
    type: string;
    reason: string;
    message: string;
    object_kind: string;
    object_name: string;
    count: number;
    first_seen?: string;
    last_seen?: string;
}

export interface PodConditionInfo {
    type: string;
    status: string;
    reason?: string;
    message?: string;
    last_transition_time?: string;
}

export interface ContainerDetail {
    name: string;
    image: string;
    ready: boolean;
    restart_count: number;
    state: "running" | "waiting" | "terminated" | "unknown" | string;
    state_reason?: string;
    state_message?: string;
    started_at?: string;
    exit_code?: number;
    last_termination_reason?: string;
    last_termination_message?: string;
    last_termination_exit_code?: number;
    last_termination_finished_at?: string;
    cpu_request?: string;
    cpu_limit?: string;
    memory_request?: string;
    memory_limit?: string;
}

export interface PodDetail {
    name: string;
    namespace: string;
    phase: string;
    reason?: string;
    message?: string;
    node_name?: string;
    pod_ip?: string;
    host_ip?: string;
    qos_class?: string;
    service_account?: string;
    created_at?: string;
    labels?: Record<string, string>;
    ready_containers: number;
    total_containers: number;
    restarts: number;
    issues?: string[];
    conditions?: PodConditionInfo[];
    containers: ContainerDetail[];
    init_containers?: ContainerDetail[];
    events?: ClusterEvent[];
}

export interface PodLogOptions {
    container?: string;
    tail_lines?: number;
    previous?: boolean;
    timestamps?: boolean;
}

export interface PodLogsResponse {
    namespace: string;
    pod: string;
    container: string;
    previous: boolean;
    tail_lines: number;
    logs: string;
    line_count: number;
}

export interface WorkloadInfo {
    kind: "Deployment" | "ReplicaSet" | "StatefulSet" | string;
    name: string;
    namespace: string;
    desired_replicas: number;
    ready_replicas: number;
    available_replicas: number;
    updated_replicas: number;
    status: "Healthy" | "Degraded" | "ScaledToZero" | string;
    images?: string[];
    selector?: Record<string, string>;
    issues?: string[];
    created_at?: string;
}

export interface PaginatedResponse<T> {
    items: T[];
    total: number;
    limit: number;
    offset: number;
    has_more: boolean;
}

export interface NodeResourceUsage {
    name: string;
    cpu_capacity_millis: number;
    cpu_allocatable_millis: number;
    cpu_requests_millis: number;
    cpu_limits_millis: number;
    cpu_usage_millis?: number;
    memory_capacity_bytes: number;
    memory_allocatable_bytes: number;
    memory_requests_bytes: number;
    memory_limits_bytes: number;
    memory_usage_bytes?: number;
}

export interface PodResourceUsage {
    name: string;
    namespace: string;
    node_name?: string;
    cpu_requests_millis: number;
    cpu_limits_millis: number;
    cpu_usage_millis?: number;
    memory_requests_bytes: number;
    memory_limits_bytes: number;
    memory_usage_bytes?: number;
}

export interface ClusterResourcesSummary {
    metrics_available: boolean;
    metrics_note?: string;
    nodes: NodeResourceUsage[];
    pods: PodResourceUsage[];
}

export interface CicdConfigStatus {
    gitlab_configured: boolean;
    gitlab_base_url: string;
    gitlab_default_project?: string;
    github_configured: boolean;
    github_base_url?: string;
    github_default_repo?: string;
}

export interface CicdPipelineInfo {
    id: number;
    iid?: number;
    provider: "gitlab" | "github" | string;
    project: string;
    status: string;
    ref: string;
    sha: string;
    source?: string;
    web_url?: string;
    created_at?: string;
    updated_at?: string;
    duration_seconds?: number;
}

export interface CicdJobInfo {
    id: number;
    name: string;
    stage?: string;
    status: string;
    failure_reason?: string;
    ref?: string;
    duration_seconds?: number;
    web_url?: string;
    started_at?: string;
    finished_at?: string;
    allow_failure?: boolean;
}

export interface CicdPipelineDetail {
    pipeline: CicdPipelineInfo;
    jobs: CicdJobInfo[];
    failed_jobs: CicdJobInfo[];
}

export interface CicdJobLogResult {
    provider: string;
    project: string;
    job_id: number;
    tail_lines: number;
    line_count: number;
    logs: string;
}

export interface CicdRecurringFailure {
    job_name: string;
    stage?: string;
    failure_count: number;
    recent_pipeline_ids: number[];
    sample_reason?: string;
}

export interface CicdPipelineInsights {
    provider: string;
    project: string;
    total_pipelines: number;
    failed_pipelines: number;
    success_rate: number;
    recurring_failures: CicdRecurringFailure[];
    recent_pipelines: CicdPipelineInfo[];
}

export interface ObservabilityConfigStatus {
    prometheus_configured: boolean;
    prometheus_url?: string;
    loki_configured: boolean;
    loki_url?: string;
    grafana_configured: boolean;
    grafana_url?: string;
    otel_configured: boolean;
    otel_url?: string;
}

export interface ObservabilityIntegrationStatus {
    name: string;
    configured: boolean;
    reachable: boolean;
    url?: string;
    message?: string;
    error?: string;
}

export interface MetricSample {
    timestamp: number;
    value: string;
}

export interface MetricSeries {
    metric: Record<string, string>;
    value?: MetricSample;
    values?: MetricSample[];
}

export interface PrometheusQueryResult {
    query: string;
    range: boolean;
    result_type: string;
    series: MetricSeries[];
}

export interface ObservabilityAlert {
    name: string;
    state: string;
    severity?: string;
    namespace?: string;
    service?: string;
    summary?: string;
    description?: string;
    active_at?: string;
    labels?: Record<string, string>;
}

export interface ObservabilityLogEntry {
    timestamp: string;
    level?: string;
    namespace?: string;
    service?: string;
    pod?: string;
    container?: string;
    line: string;
    labels?: Record<string, string>;
}

export interface ObservabilityLogQueryResult {
    query: string;
    entries: ObservabilityLogEntry[];
}

export interface GrafanaDashboardInfo {
    uid: string;
    title: string;
    folder_title?: string;
    url?: string;
    tags?: string[];
    is_starred?: boolean;
}

export interface TraceSpanSummary {
    trace_id: string;
    span_id: string;
    parent_span_id?: string;
    operation_name: string;
    service_name: string;
    duration_ms: number;
    status_code?: string;
    start_time_unix_nano?: string;
}

export interface ObservabilityTraceSummary {
    trace_id: string;
    root_service: string;
    root_operation: string;
    duration_ms: number;
    has_error: boolean;
    start_time?: string;
    span_count: number;
    spans?: TraceSpanSummary[];
}

export interface ServiceHealthRow {
    service: string;
    namespace: string;
    workload_kind?: string;
    status: string;
    ready_replicas: number;
    desired_replicas: number;
    pod_restarts: number;
    cpu_millis?: number;
    memory_bytes?: number;
    active_alerts: number;
    log_errors: number;
    error_traces: number;
    avg_latency_ms?: number;
    signals?: string[];
}

export interface ObservabilityOverview {
    kubernetes_context?: string;
    namespace?: string;
    service_filter?: string;
    window_minutes: number;
    integrations: ObservabilityIntegrationStatus[];
    services: ServiceHealthRow[];
    alerts: ObservabilityAlert[];
    recent_error_logs: ObservabilityLogEntry[];
    recent_traces: ObservabilityTraceSummary[];
    dashboards: GrafanaDashboardInfo[];
    warnings?: string[];
}

export interface ApiError {
    error: string;
    code?: string;
    auth_required?: boolean;
    provider?: string;
}

export class DevopsApiError extends Error {
    status: number;
    code?: string;
    authRequired: boolean;
    provider?: string;

    constructor(
        message: string,
        options: {
            status: number;
            code?: string;
            authRequired?: boolean;
            provider?: string;
        },
    ) {
        super(message);
        this.name = "DevopsApiError";
        this.status = options.status;
        this.code = options.code;
        this.authRequired = Boolean(options.authRequired);
        this.provider = options.provider;
    }
}

async function request<T>(endpoint: string): Promise<T> {
    const response = await fetch(`${API_BASE_URL}${endpoint}`);

    if (!response.ok) {
        let message = `API request failed (${response.status})`;
        let code: string | undefined;
        let authRequired = response.status === 401 || response.status === 403;
        let provider: string | undefined;

        try {
            const body = (await response.json()) as ApiError;
            if (body.error) {
                message = body.error;
            }
            if (body.code) {
                code = body.code;
            }
            if (typeof body.auth_required === "boolean") {
                authRequired = body.auth_required;
            }
            if (body.provider) {
                provider = body.provider;
            }
        } catch {
            // Keep the HTTP status message if the response isn't JSON.
        }

        throw new DevopsApiError(message, {
            status: response.status,
            code,
            authRequired,
            provider,
        });
    }

    return response.json() as Promise<T>;
}

export function getClusterStatuses(): Promise<ClusterStatusesResponse> {
    return request<ClusterStatusesResponse>("/api/v1/clusters/status");
}

export function getClusterConnection(context: string) {
    return request<{
        context: string;
        cluster: string;
        connected: boolean;
        kubernetes_version?: string;
        platform?: string;
    }>(`/api/v1/clusters/${encodeURIComponent(context)}/connection`);
}

function buildNamespaceQuery(namespace?: string): string {
    if (!namespace) {
        return "";
    }
    return `?namespace=${encodeURIComponent(namespace)}`;
}

export function getClusterNodes(context: string): Promise<ClusterNode[]> {
    return request<ClusterNode[]>(
        `/api/v1/clusters/${encodeURIComponent(context)}/nodes`,
    );
}

export function getClusterNamespaces(
    context: string,
): Promise<ClusterNamespace[]> {
    return request<ClusterNamespace[]>(
        `/api/v1/clusters/${encodeURIComponent(context)}/namespaces`,
    );
}

export function getClusterPods(
    context: string,
    namespace?: string,
): Promise<ClusterPod[]> {
    return request<ClusterPod[]>(
        `/api/v1/clusters/${encodeURIComponent(context)}/pods${buildNamespaceQuery(namespace)}`,
    );
}

export function getClusterEvents(
    context: string,
    namespace?: string,
): Promise<ClusterEvent[]> {
    return request<ClusterEvent[]>(
        `/api/v1/clusters/${encodeURIComponent(context)}/events${buildNamespaceQuery(namespace)}`,
    );
}

export function getPodDetail(
    context: string,
    namespace: string,
    pod: string,
): Promise<PodDetail> {
    return request<PodDetail>(
        `/api/v1/clusters/${encodeURIComponent(context)}/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(pod)}`,
    );
}

export function getPodLogs(
    context: string,
    namespace: string,
    pod: string,
    options: PodLogOptions = {},
): Promise<PodLogsResponse> {
    const params = new URLSearchParams();
    if (options.container) {
        params.set("container", options.container);
    }
    if (options.tail_lines !== undefined) {
        params.set("tail_lines", String(options.tail_lines));
    }
    if (options.previous !== undefined) {
        params.set("previous", String(options.previous));
    }
    if (options.timestamps !== undefined) {
        params.set("timestamps", String(options.timestamps));
    }

    const queryString = params.toString();
    const suffix = queryString ? `?${queryString}` : "";

    return request<PodLogsResponse>(
        `/api/v1/clusters/${encodeURIComponent(context)}/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(pod)}/logs${suffix}`,
    );
}

export function getClusterWorkloads(
    context: string,
    namespace?: string,
): Promise<WorkloadInfo[]> {
    return request<WorkloadInfo[]>(
        `/api/v1/clusters/${encodeURIComponent(context)}/workloads${buildNamespaceQuery(namespace)}`,
    );
}

export function getClusterDeployments(
    context: string,
    namespace?: string,
): Promise<WorkloadInfo[]> {
    return request<WorkloadInfo[]>(
        `/api/v1/clusters/${encodeURIComponent(context)}/deployments${buildNamespaceQuery(namespace)}`,
    );
}

export function getClusterReplicaSets(
    context: string,
    namespace?: string,
): Promise<WorkloadInfo[]> {
    return request<WorkloadInfo[]>(
        `/api/v1/clusters/${encodeURIComponent(context)}/replicasets${buildNamespaceQuery(namespace)}`,
    );
}

export function getClusterStatefulSets(
    context: string,
    namespace?: string,
): Promise<WorkloadInfo[]> {
    return request<WorkloadInfo[]>(
        `/api/v1/clusters/${encodeURIComponent(context)}/statefulsets${buildNamespaceQuery(namespace)}`,
    );
}

export function getClusterResources(
    context: string,
    namespace?: string,
): Promise<ClusterResourcesSummary> {
    return request<ClusterResourcesSummary>(
        `/api/v1/clusters/${encodeURIComponent(context)}/resources${buildNamespaceQuery(namespace)}`,
    );
}

function buildCicdQuery(params: Record<string, string | number | undefined>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== "") {
            search.set(key, String(value));
        }
    }
    const qs = search.toString();
    return qs ? `?${qs}` : "";
}

export function getCicdConfig(): Promise<CicdConfigStatus> {
    return request<CicdConfigStatus>("/api/v1/cicd/config");
}

export function getCicdInsights(options: {
    provider?: string;
    project?: string;
    limit?: number;
}): Promise<CicdPipelineInsights> {
    return request<CicdPipelineInsights>(
        `/api/v1/cicd/insights${buildCicdQuery({
            provider: options.provider,
            project: options.project,
            limit: options.limit,
        })}`,
    );
}

export function getCicdPipelineDetail(
    pipelineId: number,
    options: { provider?: string; project?: string },
): Promise<CicdPipelineDetail> {
    return request<CicdPipelineDetail>(
        `/api/v1/cicd/pipelines/${pipelineId}${buildCicdQuery({
            provider: options.provider,
            project: options.project,
        })}`,
    );
}

export function getCicdJobLogs(
    jobId: number,
    options: { provider?: string; project?: string; tail_lines?: number },
): Promise<CicdJobLogResult> {
    return request<CicdJobLogResult>(
        `/api/v1/cicd/jobs/${jobId}/logs${buildCicdQuery({
            provider: options.provider,
            project: options.project,
            tail_lines: options.tail_lines,
        })}`,
    );
}

async function requestSlice<T>(endpoint: string): Promise<T[]> {
    const data = await request<T[] | { items?: T[] }>(endpoint);
    if (Array.isArray(data)) {
        return data;
    }
    return data.items ?? [];
}

export function getObservabilityConfig(): Promise<ObservabilityConfigStatus> {
    return request<ObservabilityConfigStatus>("/api/v1/observability/config");
}

export function getObservabilityOverview(options: {
    context?: string;
    namespace?: string;
    service?: string;
    window_minutes?: number;
}): Promise<ObservabilityOverview> {
    return request<ObservabilityOverview>(
        `/api/v1/observability/overview${buildCicdQuery({
            context: options.context,
            namespace: options.namespace,
            service: options.service,
            window_minutes: options.window_minutes,
        })}`,
    );
}

export function queryObservabilityMetrics(options: {
    query: string;
    range?: boolean;
    window_minutes?: number;
    step_seconds?: number;
}): Promise<PrometheusQueryResult> {
    return request<PrometheusQueryResult>(
        `/api/v1/observability/metrics/query${buildCicdQuery({
            query: options.query,
            range: options.range ? "true" : "false",
            window_minutes: options.window_minutes,
            step_seconds: options.step_seconds,
        })}`,
    );
}

export function getObservabilityAlerts(): Promise<ObservabilityAlert[]> {
    return requestSlice<ObservabilityAlert>("/api/v1/observability/alerts");
}

export function queryObservabilityLogs(options: {
    query?: string;
    namespace?: string;
    service?: string;
    limit?: number;
    since_minutes?: number;
}): Promise<ObservabilityLogQueryResult> {
    return request<ObservabilityLogQueryResult>(
        `/api/v1/observability/logs${buildCicdQuery({
            query: options.query,
            namespace: options.namespace,
            service: options.service,
            limit: options.limit,
            since_minutes: options.since_minutes,
        })}`,
    );
}

export function listObservabilityDashboards(
    query?: string,
): Promise<GrafanaDashboardInfo[]> {
    return requestSlice<GrafanaDashboardInfo>(
        `/api/v1/observability/dashboards${buildCicdQuery({ query })}`,
    );
}

export function searchObservabilityTraces(options: {
    service?: string;
    trace_id?: string;
    limit?: number;
    since_minutes?: number;
}): Promise<ObservabilityTraceSummary[]> {
    return requestSlice<ObservabilityTraceSummary>(
        `/api/v1/observability/traces${buildCicdQuery({
            service: options.service,
            trace_id: options.trace_id,
            limit: options.limit,
            since_minutes: options.since_minutes,
        })}`,
    );
}
