import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bot,
  Check,
  Copy,
  FileText,
  RefreshCw,
  X,
} from "lucide-react";

import {
  getPodDetail,
  getPodLogs,
  type ClusterEvent,
  type ClusterPod,
  type ContainerDetail,
  type PodDetail,
  type PodLogsResponse,
} from "../services/devopsApi";
import { StateNotice, StatusBadge, type SemanticTone } from "./ui";
import {
  InlineAiAnalysis,
  type InlineAnalysisTarget,
} from "./InlineAiAnalysis";

type InspectorTab = "details" | "logs";

interface PodInspectorPanelProps {
  context: string;
  pod: ClusterPod;
  fallbackEvents: ClusterEvent[];
  onClose: () => void;
  onInvestigatePod?: (pod: ClusterPod) => void;
}

const iconProps = { size: 16, strokeWidth: 1.5 } as const;
const actionIconProps = { size: 14, strokeWidth: 1.5 } as const;

function formatTimestamp(iso?: string): string {
  if (!iso) return "--";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function containerStateTone(container: ContainerDetail): SemanticTone {
  if (container.state === "running" && container.ready) {
    return "ok";
  }
  if (container.state === "waiting") {
    return "bad";
  }
  if (container.state === "terminated") {
    return container.exit_code === 0 ? "neutral" : "bad";
  }
  return "warn";
}

function podPhaseTone(phase: string): SemanticTone {
  if (phase === "Running") return "ok";
  if (phase === "Pending") return "warn";
  if (phase === "Failed") return "bad";
  return "neutral";
}

export function PodInspectorPanel({
  context,
  pod,
  fallbackEvents,
  onClose,
  onInvestigatePod,
}: PodInspectorPanelProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>("details");

  const [detail, setDetail] = useState<PodDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState("");

  const [selectedContainer, setSelectedContainer] = useState("");
  const [tailLines, setTailLines] = useState<number>(200);
  const [previousLogs, setPreviousLogs] = useState(false);
  const [showTimestamps, setShowTimestamps] = useState(false);

  const [logsResult, setLogsResult] = useState<PodLogsResponse | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState("");
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [inlineTarget, setInlineTarget] = useState<InlineAnalysisTarget | null>(
    null,
  );

  const loadDetail = useCallback(async () => {
    setDetailLoading(true);
    setDetailError("");

    try {
      const data = await getPodDetail(context, pod.namespace, pod.name);
      setDetail(data);
      setSelectedContainer((current) => {
        const allNames = [
          ...data.containers.map((c) => c.name),
          ...(data.init_containers ?? []).map((c) => c.name),
        ];
        if (current && allNames.includes(current)) {
          return current;
        }
        return data.containers[0]?.name ?? data.init_containers?.[0]?.name ?? "";
      });
    } catch (err) {
      setDetailError(
        err instanceof Error ? err.message : "Unable to load pod details",
      );
    } finally {
      setDetailLoading(false);
    }
  }, [context, pod.namespace, pod.name]);

  // Reset inspector state when the inspected pod or context changes.
  useEffect(() => {
    setDetail(null);
    setLogsResult(null);
    setLogsError("");
    setSelectedContainer("");
    setPreviousLogs(false);
    setInlineTarget(null);
    setActiveTab("details");
    loadDetail();
  }, [loadDetail]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    setLogsError("");

    try {
      const data = await getPodLogs(context, pod.namespace, pod.name, {
        container: selectedContainer || undefined,
        tail_lines: tailLines,
        previous: previousLogs,
        timestamps: showTimestamps,
      });
      setLogsResult(data);
    } catch (err) {
      setLogsResult(null);
      setLogsError(
        err instanceof Error ? err.message : "Unable to retrieve pod logs",
      );
    } finally {
      setLogsLoading(false);
    }
  }, [
    context,
    pod.namespace,
    pod.name,
    selectedContainer,
    tailLines,
    previousLogs,
    showTimestamps,
  ]);

  useEffect(() => {
    if (activeTab === "logs") {
      loadLogs();
    }
  }, [activeTab, loadLogs]);

  const allContainers = useMemo(() => {
    if (!detail) return [];
    return [
      ...detail.containers.map((c) => ({ ...c, isInit: false })),
      ...(detail.init_containers ?? []).map((c) => ({ ...c, isInit: true })),
    ];
  }, [detail]);

  const podEvents = detail?.events ?? fallbackEvents;

  const labelEntries = useMemo(
    () => Object.entries(detail?.labels ?? {}),
    [detail?.labels],
  );

  async function handleCopyLogs() {
    if (!logsResult?.logs) return;
    try {
      await navigator.clipboard.writeText(logsResult.logs);
      setCopiedLogs(true);
      window.setTimeout(() => setCopiedLogs(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  }

  function openContainerLogs(containerName: string) {
    setSelectedContainer(containerName);
    setActiveTab("logs");
  }

  const effectivePhase = detail?.phase ?? pod.phase;
  const effectiveRestarts = detail?.restarts ?? pod.restarts;

  return (
    <aside className="panel pod-detail" aria-label="Pod details">
      <div className="pod-detail-head">
        <div>
          <span className="cell-sub mono">{pod.namespace}</span>
          <h3>{pod.name}</h3>
        </div>
        <div className="pod-detail-head-actions">
          <button
            type="button"
            className="table-action pod-investigate-btn"
            onClick={() =>
              setInlineTarget({
                key: `${context}:${pod.namespace}/${pod.name}`,
                title: `AI Analysis · ${pod.name}`,
                subtitle: `${context} · ${pod.namespace}`,
                prompt: `Investigate pod ${pod.namespace}/${pod.name} in ${context}. Summarize container states, events, logs, likely root cause, and read-only verification commands.`,
                options: {
                  kubernetesContext: context,
                  namespace: pod.namespace,
                  podName: pod.name,
                },
              })
            }
            title="Analyze this pod inline with AI"
          >
            <Bot {...actionIconProps} />
            Investigate
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Close pod details"
          >
            <X {...iconProps} />
          </button>
        </div>
      </div>

      {inlineTarget && (
        <InlineAiAnalysis
          target={inlineTarget}
          onClose={() => setInlineTarget(null)}
          onOpenInCopilot={
            onInvestigatePod ? () => onInvestigatePod(pod) : undefined
          }
        />
      )}

      <div className="pod-detail-tabs" role="tablist" aria-label="Pod views">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "details"}
          className={`filter-pill ${activeTab === "details" ? "active" : ""}`}
          onClick={() => setActiveTab("details")}
        >
          Overview &amp; Containers
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "logs"}
          className={`filter-pill ${activeTab === "logs" ? "active" : ""}`}
          onClick={() => setActiveTab("logs")}
        >
          Logs
        </button>
      </div>

      {activeTab === "details" ? (
        <div className="pod-detail-body">
          {detailLoading && !detail ? (
            <StateNotice variant="loading">Loading pod details</StateNotice>
          ) : (
            <>
              {detailError && (
                <StateNotice
                  variant="error"
                  action={
                    <button
                      type="button"
                      className="table-action"
                      onClick={loadDetail}
                    >
                      Retry
                    </button>
                  }
                >
                  {detailError}
                </StateNotice>
              )}

              <dl className="detail-grid">
                <div>
                  <dt>Phase</dt>
                  <dd>
                    <StatusBadge tone={podPhaseTone(effectivePhase)} dot>
                      {effectivePhase}
                    </StatusBadge>
                  </dd>
                </div>
                <div>
                  <dt>Ready containers</dt>
                  <dd className="mono tabular">
                    {detail?.ready_containers ?? pod.ready_containers}/
                    {detail?.total_containers ?? pod.total_containers}
                  </dd>
                </div>
                <div>
                  <dt>Restarts</dt>
                  <dd
                    className={`mono tabular ${effectiveRestarts > 0 ? "text-warn" : ""}`}
                  >
                    {effectiveRestarts}
                  </dd>
                </div>
                <div>
                  <dt>Node</dt>
                  <dd className="mono">
                    {detail?.node_name || pod.node_name || "--"}
                  </dd>
                </div>
                <div>
                  <dt>Pod IP</dt>
                  <dd className="mono">{detail?.pod_ip || "--"}</dd>
                </div>
                <div>
                  <dt>Host IP</dt>
                  <dd className="mono">{detail?.host_ip || "--"}</dd>
                </div>
                <div>
                  <dt>QoS class</dt>
                  <dd className="mono">{detail?.qos_class || "--"}</dd>
                </div>
                <div>
                  <dt>Service account</dt>
                  <dd className="mono">{detail?.service_account || "--"}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd className="mono">{formatTimestamp(detail?.created_at)}</dd>
                </div>
              </dl>

              {(detail?.reason || detail?.message || pod.reason) && (
                <div className="detail-section">
                  <h4>Status message</h4>
                  <p className="detail-note">
                    {detail?.reason || pod.reason}
                    {detail?.message ? ` — ${detail.message}` : ""}
                  </p>
                </div>
              )}

              {detail && detail.containers.length > 0 && (
                <div className="detail-section">
                  <h4>Containers ({detail.containers.length})</h4>
                  <div className="container-list">
                    {detail.containers.map((container) => (
                      <ContainerCard
                        key={container.name}
                        container={container}
                        onViewLogs={() => openContainerLogs(container.name)}
                      />
                    ))}
                  </div>
                </div>
              )}

              {detail?.init_containers && detail.init_containers.length > 0 && (
                <div className="detail-section">
                  <h4>Init containers ({detail.init_containers.length})</h4>
                  <div className="container-list">
                    {detail.init_containers.map((container) => (
                      <ContainerCard
                        key={container.name}
                        container={container}
                        onViewLogs={() => openContainerLogs(container.name)}
                      />
                    ))}
                  </div>
                </div>
              )}

              {detail?.conditions && detail.conditions.length > 0 && (
                <div className="detail-section">
                  <h4>Conditions</h4>
                  <div className="condition-list">
                    {detail.conditions.map((cond) => (
                      <div key={cond.type} className="condition-row">
                        <span className="mono">{cond.type}</span>
                        <StatusBadge
                          tone={cond.status === "True" ? "ok" : "warn"}
                          dot
                        >
                          {cond.status}
                        </StatusBadge>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {labelEntries.length > 0 && (
                <div className="detail-section">
                  <h4>Labels</h4>
                  <div className="label-list">
                    {labelEntries.map(([key, value]) => (
                      <span key={key} className="label-chip mono">
                        {key}={value}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="detail-section">
                <h4>Recent pod events ({podEvents.length})</h4>
                {podEvents.length === 0 ? (
                  <p className="detail-empty">
                    No events recorded for this pod in the current window
                  </p>
                ) : (
                  <div className="detail-events">
                    {podEvents.map((event, idx) => (
                      <div
                        key={`${event.reason}-${event.last_seen ?? idx}`}
                        className="detail-event-card"
                      >
                        <div className="detail-event-top">
                          <StatusBadge
                            tone={
                              event.type.toLowerCase() === "warning"
                                ? "warn"
                                : "neutral"
                            }
                            dot
                          >
                            {event.type}
                          </StatusBadge>
                          <strong className="mono">{event.reason}</strong>
                          <span className="meta mono tabular">
                            ×{event.count || 1}
                          </span>
                        </div>
                        <p>{event.message}</p>
                        <span className="meta mono">
                          {formatTimestamp(event.last_seen)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="pod-logs-view">
          <div className="logs-controls">
            {allContainers.length > 0 && (
              <div className="logs-select-group">
                <label htmlFor="log-container-select">Container</label>
                <select
                  id="log-container-select"
                  value={selectedContainer}
                  onChange={(event) => setSelectedContainer(event.target.value)}
                >
                  {allContainers.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                      {c.isInit ? " (init)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="logs-select-group">
              <label htmlFor="log-tail-select">Tail</label>
              <select
                id="log-tail-select"
                value={tailLines}
                onChange={(event) => setTailLines(Number(event.target.value))}
              >
                <option value={100}>100 lines</option>
                <option value={200}>200 lines</option>
                <option value={500}>500 lines</option>
                <option value={1000}>1000 lines</option>
              </select>
            </div>
          </div>

          <div className="logs-toggles">
            <label className="logs-checkbox">
              <input
                type="checkbox"
                checked={previousLogs}
                onChange={(event) => setPreviousLogs(event.target.checked)}
              />
              <span>Previous container</span>
            </label>

            <label className="logs-checkbox">
              <input
                type="checkbox"
                checked={showTimestamps}
                onChange={(event) => setShowTimestamps(event.target.checked)}
              />
              <span>Timestamps</span>
            </label>

            <div className="logs-actions">
              <button
                type="button"
                className="table-action"
                onClick={handleCopyLogs}
                disabled={!logsResult?.logs}
                title="Copy logs"
              >
                {copiedLogs ? (
                  <Check {...actionIconProps} />
                ) : (
                  <Copy {...actionIconProps} />
                )}
                {copiedLogs ? "Copied" : "Copy"}
              </button>

              <button
                type="button"
                className="table-action"
                onClick={loadLogs}
                disabled={logsLoading}
                title="Refresh logs"
              >
                <RefreshCw
                  {...actionIconProps}
                  className={logsLoading ? "spin" : undefined}
                />
                Refresh
              </button>
            </div>
          </div>

          {logsError ? (
            <StateNotice
              variant="error"
              action={
                <button
                  type="button"
                  className="table-action"
                  onClick={loadLogs}
                >
                  Retry
                </button>
              }
            >
              {logsError}
            </StateNotice>
          ) : logsLoading && !logsResult ? (
            <StateNotice variant="loading">Fetching container logs</StateNotice>
          ) : (
            <>
              {logsResult && (
                <div className="logs-meta mono">
                  <span>
                    {logsResult.container}
                    {logsResult.previous ? " (previous)" : ""}
                  </span>
                  <span className="tabular">{logsResult.line_count} lines</span>
                </div>
              )}

              <pre className="logs-output mono">
                {logsResult?.logs
                  ? logsResult.logs
                  : "No log output returned for this container"}
              </pre>
            </>
          )}
        </div>
      )}
    </aside>
  );
}

function ContainerCard({
  container,
  onViewLogs,
}: {
  container: ContainerDetail;
  onViewLogs: () => void;
}) {
  const hasResources =
    container.cpu_request ||
    container.cpu_limit ||
    container.memory_request ||
    container.memory_limit;

  return (
    <div className="container-card">
      <div className="container-card-head">
        <div>
          <strong className="mono">{container.name}</strong>
          <span className="container-image mono">{container.image}</span>
        </div>
        <button
          type="button"
          className="table-action"
          onClick={onViewLogs}
          title={`View logs for ${container.name}`}
        >
          <FileText {...actionIconProps} />
          Logs
        </button>
      </div>

      <div className="container-card-meta">
        <StatusBadge tone={containerStateTone(container)} dot>
          {container.state}
          {container.state_reason ? ` · ${container.state_reason}` : ""}
        </StatusBadge>
        <span className="meta tabular">
          {container.ready ? "Ready" : "Not ready"} · {container.restart_count}{" "}
          restarts
        </span>
      </div>

      {container.state_message && (
        <p className="container-message">{container.state_message}</p>
      )}

      {container.last_termination_reason && (
        <div className="container-last-term">
          <span className="text-bad mono">
            Last termination: {container.last_termination_reason}
            {container.last_termination_exit_code !== undefined
              ? ` (exit ${container.last_termination_exit_code})`
              : ""}
          </span>
          {container.last_termination_finished_at && (
            <span className="meta mono">
              {formatTimestamp(container.last_termination_finished_at)}
            </span>
          )}
        </div>
      )}

      {hasResources && (
        <div className="container-resources mono tabular">
          <span>
            CPU: {container.cpu_request || "--"} /{" "}
            {container.cpu_limit || "--"}
          </span>
          <span>
            Mem: {container.memory_request || "--"} /{" "}
            {container.memory_limit || "--"}
          </span>
        </div>
      )}
    </div>
  );
}
