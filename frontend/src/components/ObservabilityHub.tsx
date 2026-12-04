import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  Activity,
  AlertCircle,
  Bell,
  Bot,
  ChartNoAxesCombined,
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  LayoutGrid,
  LoaderCircle,
  RefreshCw,
  Search,
  X,
} from "lucide-react";

import {
  getObservabilityOverview,
  listObservabilityDashboards,
  queryObservabilityLogs,
  queryObservabilityMetrics,
  searchObservabilityTraces,
  type GrafanaDashboardInfo,
  type MetricSeries,
  type ObservabilityLogEntry,
  type ObservabilityOverview,
  type ObservabilityTraceSummary,
  type PrometheusQueryResult,
  type ServiceHealthRow,
} from "../services/devopsApi";
import {
  MetricCard,
  StateNotice,
  StatusBadge,
  StatusDot,
  type SemanticTone,
} from "./ui";
import {
  InlineAiAnalysis,
  type InlineAnalysisTarget,
} from "./InlineAiAnalysis";

interface ObservabilityHubProps {
  selectedContext: string;
  onInvestigateObservability?: (params: {
    namespace?: string;
    service?: string;
    traceId?: string;
    question: string;
  }) => void;
}

type ObsTab = "health" | "metrics" | "logs" | "traces";

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

const PROM_PRESETS = [
  { label: "Targets Up", query: "up" },
  {
    label: "Pod CPU Rate",
    query: "sum(rate(container_cpu_usage_seconds_total[5m])) by (namespace, pod)",
  },
  {
    label: "Pod Memory (MiB)",
    query:
      "sum(container_memory_working_set_bytes) by (namespace, pod) / 1024 / 1024",
  },
  {
    label: "5xx Error Rate",
    query: 'sum(rate(http_requests_total{status=~"5.."}[5m])) by (service, namespace)',
  },
];

function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || bytes <= 0) return "--";
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  }
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

function formatCpu(millis?: number): string {
  if (millis === undefined || millis === null) return "--";
  if (millis >= 1000) return `${(millis / 1000).toFixed(2)} cores`;
  return `${millis}m`;
}

function statusTone(status: string): SemanticTone {
  const s = status.toLowerCase();
  if (s === "healthy" || s === "inactive") return "ok";
  if (s === "degraded" || s === "pending" || s === "warn") return "warn";
  if (s === "unhealthy" || s === "firing" || s === "error" || s === "fatal") {
    return "bad";
  }
  return "neutral";
}

function formatMetricLabels(metric: Record<string, string>): string {
  const entries = Object.entries(metric).filter(([k]) => k !== "__name__");
  if (entries.length === 0) return metric.__name__ || "{}";
  return entries.map(([k, v]) => `${k}=${v}`).join(", ");
}

function formatChartTick(value: number): string {
  if (Math.abs(value) >= 100) return value.toFixed(0);
  if (Math.abs(value) >= 1 || value === 0) return value.toFixed(1);
  return value.toFixed(3);
}

function Sparkline({ series }: { series: MetricSeries }) {
  const points = (series.values ?? [])
    .map((v) => Number(v.value))
    .filter((n) => Number.isFinite(n));
  if (points.length < 2) return null;

  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const width = 140;
  const height = 28;

  const plotted = points.map((val, idx) => {
    const x = (idx / (points.length - 1)) * width;
    const y = height - ((val - min) / span) * (height - 6) - 3;
    return { x, y };
  });
  const coords = plotted
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const lastPoint = plotted[plotted.length - 1];

  return (
    <div className="obs-chart-wrap">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="obs-sparkline"
        aria-hidden="true"
      >
        <line x1={0} y1={4} x2={width} y2={4} className="obs-sparkline-grid" />
        <line x1={0} y1={14} x2={width} y2={14} className="obs-sparkline-grid" />
        <line x1={0} y1={24} x2={width} y2={24} className="obs-sparkline-grid" />
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={coords}
        />
        <circle
          cx={lastPoint.x.toFixed(1)}
          cy={lastPoint.y.toFixed(1)}
          r="2.2"
          fill="currentColor"
        />
      </svg>
      <span className="obs-chart-range">
        {formatChartTick(min)}–{formatChartTick(max)}
      </span>
    </div>
  );
}

export function ObservabilityHub({
  selectedContext,
  onInvestigateObservability,
}: ObservabilityHubProps) {
  const [activeTab, setActiveTab] = useState<ObsTab>("health");
  const [namespaceFilter, setNamespaceFilter] = useState("");
  const [serviceFilter, setServiceFilter] = useState("");
  const [windowMinutes, setWindowMinutes] = useState(60);

  const [overview, setOverview] = useState<ObservabilityOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [selectedService, setSelectedService] = useState<ServiceHealthRow | null>(
    null,
  );
  const [inlineTarget, setInlineTarget] = useState<InlineAnalysisTarget | null>(
    null,
  );
  const [serviceInlineTarget, setServiceInlineTarget] =
    useState<InlineAnalysisTarget | null>(null);
  const [traceInlineTarget, setTraceInlineTarget] =
    useState<InlineAnalysisTarget | null>(null);

  // Metrics tab state
  const [promQuery, setPromQuery] = useState("up");
  const [promRange, setPromRange] = useState(true);
  const [metricsResult, setMetricsResult] =
    useState<PrometheusQueryResult | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState("");

  // Logs tab state
  const [logQuery, setLogQuery] = useState(
    '{namespace=~".+"} |~ "(?i)(error|warn|exception|panic)"',
  );
  const [logEntries, setLogEntries] = useState<ObservabilityLogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState("");

  // Traces & Dashboards tab state
  const [traceSearchService, setTraceSearchService] = useState("");
  const [traceIdInput, setTraceIdInput] = useState("");
  const [traces, setTraces] = useState<ObservabilityTraceSummary[]>([]);
  const [selectedTrace, setSelectedTrace] =
    useState<ObservabilityTraceSummary | null>(null);
  const [dashboards, setDashboards] = useState<GrafanaDashboardInfo[]>([]);
  const [tracesLoading, setTracesLoading] = useState(false);
  const [tracesError, setTracesError] = useState("");

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await getObservabilityOverview({
        context: selectedContext || undefined,
        namespace: namespaceFilter.trim() || undefined,
        service: serviceFilter.trim() || undefined,
        window_minutes: windowMinutes,
      });
      setOverview(data);
      if (data.recent_traces && data.recent_traces.length > 0 && traces.length === 0) {
        setTraces(data.recent_traces);
      }
      if (data.dashboards && data.dashboards.length > 0 && dashboards.length === 0) {
        setDashboards(data.dashboards);
      }
      if (data.recent_error_logs && data.recent_error_logs.length > 0 && logEntries.length === 0) {
        setLogEntries(data.recent_error_logs);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load observability overview",
      );
    } finally {
      setLoading(false);
    }
  }, [selectedContext, namespaceFilter, serviceFilter, windowMinutes]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const counts = useMemo(() => {
    const services = overview?.services ?? [];
    const degraded = services.filter((s) => s.status !== "healthy").length;
    const alerts = (overview?.alerts ?? []).filter(
      (a) => a.state === "firing" || a.state === "pending",
    ).length;
    const errors =
      (overview?.recent_error_logs?.length ?? 0) +
      (overview?.recent_traces?.filter((t) => t.has_error).length ?? 0);
    return {
      services: services.length,
      degraded,
      alerts,
      errors,
    };
  }, [overview]);

  async function handleRunPromQuery(event?: FormEvent, customQuery?: string) {
    event?.preventDefault();
    const targetQuery = (customQuery ?? promQuery).trim();
    if (!targetQuery) return;
    if (customQuery) setPromQuery(customQuery);

    setMetricsLoading(true);
    setMetricsError("");
    try {
      const res = await queryObservabilityMetrics({
        query: targetQuery,
        range: promRange,
        window_minutes: windowMinutes,
      });
      setMetricsResult(res);
    } catch (err) {
      setMetricsError(
        err instanceof Error ? err.message : "PromQL query failed",
      );
      setMetricsResult(null);
    } finally {
      setMetricsLoading(false);
    }
  }

  async function handleRunLogQuery(event: FormEvent) {
    event.preventDefault();
    setLogsLoading(true);
    setLogsError("");
    try {
      const res = await queryObservabilityLogs({
        query: logQuery.trim() || undefined,
        namespace: namespaceFilter.trim() || undefined,
        service: serviceFilter.trim() || undefined,
        limit: 80,
        since_minutes: windowMinutes,
      });
      setLogEntries(res.entries ?? []);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : "Loki query failed");
    } finally {
      setLogsLoading(false);
    }
  }

  async function handleSearchTracesAndDashboards(event?: FormEvent) {
    event?.preventDefault();
    setTracesLoading(true);
    setTracesError("");
    try {
      const [foundTraces, foundDash] = await Promise.allSettled([
        searchObservabilityTraces({
          service: traceSearchService.trim() || serviceFilter.trim() || undefined,
          trace_id: traceIdInput.trim() || undefined,
          limit: 20,
          since_minutes: windowMinutes,
        }),
        listObservabilityDashboards(
          traceSearchService.trim() || serviceFilter.trim() || undefined,
        ),
      ]);

      if (foundTraces.status === "fulfilled") {
        setTraces(foundTraces.value);
        if (traceIdInput.trim() && foundTraces.value.length > 0) {
          setSelectedTrace(foundTraces.value[0]);
        }
      } else {
        setTracesError(
          foundTraces.reason instanceof Error
            ? foundTraces.reason.message
            : "Trace lookup failed",
        );
      }

      if (foundDash.status === "fulfilled") {
        setDashboards(foundDash.value);
      }
    } finally {
      setTracesLoading(false);
    }
  }

  async function handleInspectTrace(trace: ObservabilityTraceSummary) {
    setSelectedTrace(trace);
    setTraceInlineTarget(null);
    try {
      const detailed = await searchObservabilityTraces({
        trace_id: trace.trace_id,
        limit: 1,
      });
      if (detailed.length > 0) {
        setSelectedTrace(detailed[0]);
      }
    } catch {
      // Keep summary view if span detail endpoint fails.
    }
  }

  return (
    <div className="obs-page">
      <div className="page-head">
        <div>
          <h1>Observability &amp; Service Health</h1>
          <p>
            Correlate Prometheus metrics and alerts, Loki logs, OpenTelemetry
            traces, Grafana dashboards, and Kubernetes workloads{" "}
            {selectedContext ? (
              <span className="mono">({selectedContext})</span>
            ) : (
              "(no cluster selected)"
            )}
            .
          </p>
        </div>

        <div className="page-head-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const ns = namespaceFilter.trim() || undefined;
              const svc = serviceFilter.trim() || undefined;
              setInlineTarget({
                key: `obs:${selectedContext || "local"}:${ns || "*"}:${svc || "*"}:${windowMinutes}`,
                title: "AI Analysis · Service Health",
                subtitle: [selectedContext || "cluster", ns, svc]
                  .filter(Boolean)
                  .join(" · "),
                prompt: `Analyze current service health, firing alerts, error logs, and traces${
                  selectedContext ? ` for cluster '${selectedContext}'` : ""
                }${ns ? ` in namespace '${ns}'` : ""}${svc ? ` for service '${svc}'` : ""}.`,
                options: {
                  kubernetesContext: selectedContext || undefined,
                  namespace: ns,
                  observabilityService: svc,
                },
              });
            }}
          >
            <Bot {...iconProps} />
            Analyze health with AI
          </button>
          <button
            type="button"
            className="secondary"
            onClick={loadOverview}
            disabled={loading}
          >
            <RefreshCw {...iconProps} />
            Refresh
          </button>
        </div>
      </div>

      {error && <StateNotice variant="error">{error}</StateNotice>}

      {inlineTarget && (
        <InlineAiAnalysis
          target={inlineTarget}
          onClose={() => setInlineTarget(null)}
          onOpenInCopilot={
            onInvestigateObservability
              ? () =>
                  onInvestigateObservability({
                    namespace: inlineTarget.options.namespace,
                    service: inlineTarget.options.observabilityService,
                    traceId: inlineTarget.options.traceId,
                    question: inlineTarget.prompt,
                  })
              : undefined
          }
        />
      )}

      {overview?.warnings && overview.warnings.length > 0 && (
        <div className="panel obs-warnings">
          {overview.warnings.map((w, idx) => (
            <div key={idx} className="obs-warning-item">
              <AlertCircle {...iconProps} />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      <section className="panel obs-filter-bar">
        <div className="obs-filter-inputs">
          <input
            type="text"
            value={namespaceFilter}
            onChange={(e) => setNamespaceFilter(e.target.value)}
            placeholder="Filter namespace (optional)"
            aria-label="Filter namespace"
          />
          <input
            type="text"
            value={serviceFilter}
            onChange={(e) => setServiceFilter(e.target.value)}
            placeholder="Filter service / app (optional)"
            aria-label="Filter service"
          />
          <div className="filter-pills" role="group" aria-label="Time window">
            {[15, 60, 360, 1440].map((min) => (
              <button
                key={min}
                type="button"
                className={`filter-pill ${windowMinutes === min ? "active" : ""}`}
                onClick={() => setWindowMinutes(min)}
              >
                {min < 60 ? `${min}m` : `${min / 60}h`}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="primary"
            onClick={loadOverview}
            disabled={loading}
          >
            <Search {...iconProps} />
            Apply
          </button>
        </div>

        <div className="obs-integrations-strip">
          {(overview?.integrations ?? []).map((item) => (
            <div key={item.name} className="obs-integration-chip">
              <StatusDot
                tone={
                  item.reachable
                    ? "ok"
                    : item.configured
                      ? "bad"
                      : "neutral"
                }
              />
              <div>
                <strong>{item.name}</strong>
                <span className="meta">
                  {item.reachable
                    ? "Connected"
                    : item.configured
                      ? "Unreachable"
                      : "Not configured"}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="stats explorer-stats">
        <MetricCard
          label="Services tracked"
          value={counts.services}
          meta="Correlated across K8s and telemetry"
        />
        <MetricCard
          label="Degraded / Unhealthy"
          value={counts.degraded}
          meta="Replicas, restarts, alerts, or errors"
          tone={counts.degraded > 0 ? "bad" : "neutral"}
        />
        <MetricCard
          label="Active alerts"
          value={counts.alerts}
          meta="Prometheus firing or pending"
          tone={counts.alerts > 0 ? "warn" : "neutral"}
        />
        <MetricCard
          label="Error telemetry"
          value={counts.errors}
          meta="Recent error logs and failing traces"
          tone={counts.errors > 0 ? "warn" : "neutral"}
        />
      </section>

      <div className="explorer-tabs" role="tablist" aria-label="Observability views">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "health"}
          className={`explorer-tab ${activeTab === "health" ? "active" : ""}`}
          onClick={() => setActiveTab("health")}
        >
          <Activity {...iconProps} />
          Service Health
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "metrics"}
          className={`explorer-tab ${activeTab === "metrics" ? "active" : ""}`}
          onClick={() => setActiveTab("metrics")}
        >
          <ChartNoAxesCombined {...iconProps} />
          Metrics (PromQL)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "logs"}
          className={`explorer-tab ${activeTab === "logs" ? "active" : ""}`}
          onClick={() => setActiveTab("logs")}
        >
          <FileText {...iconProps} />
          Logs (Loki)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "traces"}
          className={`explorer-tab ${activeTab === "traces" ? "active" : ""}`}
          onClick={() => setActiveTab("traces")}
        >
          <GitCommitHorizontal {...iconProps} />
          Traces &amp; Grafana
        </button>
      </div>

      {activeTab === "health" && (
        <>
          {loading ? (
            <StateNotice variant="loading">
              Correlating Kubernetes and observability signals...
            </StateNotice>
          ) : (
            <div
              className={`explorer-split ${selectedService ? "has-detail" : ""}`}
            >
              <section className="panel table-panel">
                {!overview || (overview.services ?? []).length === 0 ? (
                  <div className="table-empty">
                    <p>
                      No service health rows available yet. Connect a Kubernetes
                      cluster or configure Prometheus/Loki/OpenTelemetry in the
                      Go DevOps Engine.
                    </p>
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Service</th>
                          <th>Namespace</th>
                          <th>Status</th>
                          <th>Ready</th>
                          <th>Restarts</th>
                          <th>CPU / Mem</th>
                          <th>Alerts / Errs</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {overview.services.map((svc) => {
                          const isSelected =
                            selectedService?.service === svc.service &&
                            selectedService?.namespace === svc.namespace;
                          return (
                            <tr
                              key={`${svc.namespace}/${svc.service}`}
                              className={`clickable-row ${isSelected ? "selected" : ""}`}
                              onClick={() => {
                                setSelectedService(svc);
                                setServiceInlineTarget(null);
                              }}
                            >
                              <td className="mono">{svc.service}</td>
                              <td>{svc.namespace}</td>
                              <td>
                                <StatusBadge tone={statusTone(svc.status)} dot>
                                  {svc.status}
                                </StatusBadge>
                              </td>
                              <td>
                                {svc.desired_replicas > 0
                                  ? `${svc.ready_replicas}/${svc.desired_replicas}`
                                  : "--"}
                              </td>
                              <td className={svc.pod_restarts > 0 ? "text-warn" : ""}>
                                {svc.pod_restarts}
                              </td>
                              <td className="mono">
                                {formatCpu(svc.cpu_millis)} /{" "}
                                {formatBytes(svc.memory_bytes)}
                              </td>
                              <td>
                                {svc.active_alerts}a · {svc.log_errors}l ·{" "}
                                {svc.error_traces}t
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="table-action"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedService(svc);
                                    setServiceInlineTarget({
                                      key: `obs-svc:${selectedContext}:${svc.namespace}:${svc.service}`,
                                      title: `AI Analysis · ${svc.service}`,
                                      subtitle: `${svc.namespace} · ${svc.status}`,
                                      prompt: `Investigate service '${svc.service}' in namespace '${svc.namespace}' (status=${svc.status}, alerts=${svc.active_alerts}, log_errors=${svc.log_errors}, error_traces=${svc.error_traces}). Correlate Kubernetes, Prometheus, Loki, and OpenTelemetry signals.`,
                                      options: {
                                        kubernetesContext:
                                          selectedContext || undefined,
                                        namespace: svc.namespace,
                                        observabilityService: svc.service,
                                      },
                                    });
                                  }}
                                >
                                  Ask AI
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {selectedService && (
                <aside className="panel pod-drawer">
                  <div className="pod-drawer-head">
                    <div>
                      <strong className="mono">{selectedService.service}</strong>
                      <span className="meta">
                        {selectedService.namespace} ·{" "}
                        {selectedService.workload_kind || "Service"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => {
                        setSelectedService(null);
                        setServiceInlineTarget(null);
                      }}
                      aria-label="Close service details"
                    >
                      <X {...iconProps} />
                    </button>
                  </div>

                  {serviceInlineTarget && (
                    <InlineAiAnalysis
                      target={serviceInlineTarget}
                      onClose={() => setServiceInlineTarget(null)}
                      onOpenInCopilot={
                        onInvestigateObservability
                          ? () =>
                              onInvestigateObservability({
                                namespace:
                                  serviceInlineTarget.options.namespace,
                                service:
                                  serviceInlineTarget.options
                                    .observabilityService,
                                question: serviceInlineTarget.prompt,
                              })
                          : undefined
                      }
                    />
                  )}

                  <div className="pod-drawer-body">
                    <div className="drawer-meta-grid">
                      <div>
                        <span>Health Status</span>
                        <StatusBadge tone={statusTone(selectedService.status)} dot>
                          {selectedService.status}
                        </StatusBadge>
                      </div>
                      <div>
                        <span>p95 Latency</span>
                        <strong>
                          {selectedService.avg_latency_ms !== undefined
                            ? `${selectedService.avg_latency_ms.toFixed(1)} ms`
                            : "--"}
                        </strong>
                      </div>
                    </div>

                    <h3 className="drawer-section-title">Correlated Signals</h3>
                    {selectedService.signals &&
                    selectedService.signals.length > 0 ? (
                      <ul className="obs-signals-list">
                        {selectedService.signals.map((sig, i) => (
                          <li key={i}>{sig}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="meta">
                        No warning signals, firing alerts, or error anomalies
                        recorded in this window.
                      </p>
                    )}

                    <button
                      type="button"
                      className="primary"
                      onClick={() =>
                        setServiceInlineTarget({
                          key: `obs-svc:${selectedContext}:${selectedService.namespace}:${selectedService.service}`,
                          title: `AI Analysis · ${selectedService.service}`,
                          subtitle: `${selectedService.namespace} · ${selectedService.status}`,
                          prompt: `Diagnose correlated observability signals for '${selectedService.service}' in namespace '${selectedService.namespace}'.`,
                          options: {
                            kubernetesContext: selectedContext || undefined,
                            namespace: selectedService.namespace,
                            observabilityService: selectedService.service,
                          },
                        })
                      }
                    >
                      <Bot {...iconProps} />
                      Analyze with AI
                    </button>
                  </div>
                </aside>
              )}
            </div>
          )}

          {(overview?.alerts ?? []).length > 0 && (
            <section className="panel table-panel">
              <div className="panel-subhead">
                <Bell {...iconProps} />
                <h2>Prometheus Active Alerts ({(overview?.alerts ?? []).length})</h2>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Alert</th>
                      <th>State</th>
                      <th>Severity</th>
                      <th>Namespace</th>
                      <th>Service</th>
                      <th>Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview?.alerts ?? []).map((al, i) => (
                      <tr key={`${al.name}-${i}`}>
                        <td className="mono">{al.name}</td>
                        <td>
                          <StatusBadge tone={statusTone(al.state)} dot>
                            {al.state}
                          </StatusBadge>
                        </td>
                        <td>{al.severity || "warning"}</td>
                        <td>{al.namespace || "--"}</td>
                        <td className="mono">{al.service || "--"}</td>
                        <td>{al.summary || al.description || "--"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {activeTab === "metrics" && (
        <section className="panel obs-query-panel">
          <form
            className="obs-prom-form"
            onSubmit={(e) => handleRunPromQuery(e)}
          >
            <input
              type="text"
              value={promQuery}
              onChange={(e) => setPromQuery(e.target.value)}
              placeholder="Enter read-only PromQL expression (e.g. up)"
              aria-label="PromQL query"
            />
            <label className="obs-checkbox">
              <input
                type="checkbox"
                checked={promRange}
                onChange={(e) => setPromRange(e.target.checked)}
              />
              Range ({windowMinutes}m)
            </label>
            <button
              type="submit"
              className="primary"
              disabled={metricsLoading || !promQuery.trim()}
            >
              {metricsLoading ? (
                <LoaderCircle {...iconProps} className="spin" />
              ) : (
                <ChartNoAxesCombined {...iconProps} />
              )}
              Run PromQL
            </button>
          </form>

          <div className="filter-pills">
            {PROM_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="filter-pill"
                onClick={() => handleRunPromQuery(undefined, preset.query)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {metricsError && (
            <StateNotice variant="error">{metricsError}</StateNotice>
          )}

          {metricsResult && (
            <div className="table-wrap">
              {metricsResult.series.length === 0 ? (
                <div className="table-empty">
                  <p>No time series returned for query `{metricsResult.query}`.</p>
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Labels</th>
                      <th>Latest Value</th>
                      {metricsResult.range && <th>Trend</th>}
                      <th>Samples</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metricsResult.series.slice(0, 50).map((s, idx) => {
                      const latest =
                        s.value?.value ??
                        s.values?.[s.values.length - 1]?.value ??
                        "--";
                      return (
                        <tr key={idx}>
                          <td className="mono">{formatMetricLabels(s.metric)}</td>
                          <td className="mono">{latest}</td>
                          {metricsResult.range && (
                            <td>
                              <Sparkline series={s} />
                            </td>
                          )}
                          <td>{s.values?.length ?? (s.value ? 1 : 0)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </section>
      )}

      {activeTab === "logs" && (
        <section className="panel obs-query-panel">
          <form className="obs-prom-form" onSubmit={handleRunLogQuery}>
            <input
              type="text"
              value={logQuery}
              onChange={(e) => setLogQuery(e.target.value)}
              placeholder='Enter LogQL stream selector (e.g. {namespace="default"} |= "error")'
              aria-label="LogQL query"
            />
            <button
              type="submit"
              className="primary"
              disabled={logsLoading || !logQuery.trim()}
            >
              {logsLoading ? (
                <LoaderCircle {...iconProps} className="spin" />
              ) : (
                <FileText {...iconProps} />
              )}
              Query Loki
            </button>
          </form>

          {logsError && <StateNotice variant="error">{logsError}</StateNotice>}

          {logEntries.length === 0 ? (
            <div className="table-empty">
              <p>
                No Loki log entries loaded. Run a LogQL query or verify{" "}
                <code>LOKI_URL</code> is configured in the Go DevOps Engine.
              </p>
            </div>
          ) : (
            <div className="obs-logs-list">
              {logEntries.map((entry, idx) => (
                <div key={idx} className="obs-log-row">
                  <div className="obs-log-meta">
                    <StatusBadge tone={statusTone(entry.level || "info")}>
                      {entry.level || "info"}
                    </StatusBadge>
                    <span className="mono">{entry.timestamp}</span>
                    <span>
                      {entry.namespace || "--"}/{entry.service || entry.pod || "--"}
                    </span>
                  </div>
                  <pre className="obs-log-line">{entry.line}</pre>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === "traces" && (
        <div className="obs-traces-layout">
          <section className="panel obs-query-panel">
            <form
              className="obs-trace-form"
              onSubmit={handleSearchTracesAndDashboards}
            >
              <input
                type="text"
                value={traceSearchService}
                onChange={(e) => setTraceSearchService(e.target.value)}
                placeholder="Service name (e.g. payments-api)"
                aria-label="Trace service name"
              />
              <input
                type="text"
                value={traceIdInput}
                onChange={(e) => setTraceIdInput(e.target.value)}
                placeholder="Exact Trace ID (optional)"
                aria-label="Trace ID"
              />
              <button
                type="submit"
                className="primary"
                disabled={tracesLoading}
              >
                {tracesLoading ? (
                  <LoaderCircle {...iconProps} className="spin" />
                ) : (
                  <Search {...iconProps} />
                )}
                Search Traces &amp; Dashboards
              </button>
            </form>

            {tracesError && (
              <StateNotice variant="error">{tracesError}</StateNotice>
            )}

            <div
              className={`explorer-split ${selectedTrace ? "has-detail" : ""}`}
            >
              <div className="table-wrap">
                {traces.length === 0 ? (
                  <div className="table-empty">
                    <p>
                      No OpenTelemetry/Tempo traces found yet. Configure{" "}
                      <code>OTEL_URL</code> (or <code>TEMPO_URL</code>) to
                      inspect distributed traces.
                    </p>
                  </div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Trace ID</th>
                        <th>Root Service</th>
                        <th>Operation</th>
                        <th>Status</th>
                        <th>Duration</th>
                        <th>Spans</th>
                      </tr>
                    </thead>
                    <tbody>
                      {traces.map((tr) => (
                        <tr
                          key={tr.trace_id}
                          className={`clickable-row ${
                            selectedTrace?.trace_id === tr.trace_id
                              ? "selected"
                              : ""
                          }`}
                          onClick={() => handleInspectTrace(tr)}
                        >
                          <td className="mono">{tr.trace_id.slice(0, 14)}</td>
                          <td className="mono">{tr.root_service}</td>
                          <td>{tr.root_operation}</td>
                          <td>
                            <span
                              className={`badge ${
                                tr.has_error ? "badge-bad" : "badge-ok"
                              }`}
                            >
                              {tr.has_error ? "error" : "ok"}
                            </span>
                          </td>
                          <td>{tr.duration_ms.toFixed(1)} ms</td>
                          <td>{tr.span_count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {selectedTrace && (
                <aside className="panel pod-drawer">
                  <div className="pod-drawer-head">
                    <div>
                      <strong className="mono">{selectedTrace.trace_id}</strong>
                      <span className="meta">
                        {selectedTrace.root_service} ·{" "}
                        {selectedTrace.duration_ms.toFixed(1)} ms
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => {
                        setSelectedTrace(null);
                        setTraceInlineTarget(null);
                      }}
                      aria-label="Close trace detail"
                    >
                      <X {...iconProps} />
                    </button>
                  </div>
                  <div className="pod-drawer-body">
                    {selectedTrace.spans && selectedTrace.spans.length > 0 ? (
                      <div className="obs-span-list">
                        {selectedTrace.spans.map((sp) => (
                          <div key={sp.span_id} className="obs-span-row">
                            <div className="obs-span-top">
                              <strong className="mono">{sp.service_name}</strong>
                              <span>{sp.duration_ms.toFixed(1)} ms</span>
                            </div>
                            <span className="meta">{sp.operation_name}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="meta">
                        Click Search with exact Trace ID or ensure Tempo trace
                        detail API is enabled to inspect child spans.
                      </p>
                    )}

                    <button
                      type="button"
                      className="primary"
                      onClick={() =>
                        setTraceInlineTarget({
                          key: `obs-trace:${selectedContext}:${selectedTrace.trace_id}`,
                          title: `AI Analysis · Trace ${selectedTrace.trace_id.slice(0, 10)}`,
                          subtitle: `${selectedTrace.root_service} · ${selectedTrace.root_operation}`,
                          prompt: `Analyze OpenTelemetry trace '${selectedTrace.trace_id}' for service '${selectedTrace.root_service}' (${selectedTrace.root_operation}, duration=${selectedTrace.duration_ms.toFixed(1)}ms, has_error=${selectedTrace.has_error}) and correlate with logs and Kubernetes state.`,
                          options: {
                            kubernetesContext: selectedContext || undefined,
                            observabilityService: selectedTrace.root_service,
                            traceId: selectedTrace.trace_id,
                          },
                        })
                      }
                    >
                      <Bot {...iconProps} />
                      Analyze trace with AI
                    </button>

                    {traceInlineTarget && (
                      <InlineAiAnalysis
                        target={traceInlineTarget}
                        onClose={() => setTraceInlineTarget(null)}
                        onOpenInCopilot={
                          onInvestigateObservability
                            ? () =>
                                onInvestigateObservability({
                                  service:
                                    traceInlineTarget.options
                                      .observabilityService,
                                  traceId: traceInlineTarget.options.traceId,
                                  question: traceInlineTarget.prompt,
                                })
                            : undefined
                        }
                      />
                    )}
                  </div>
                </aside>
              )}
            </div>
          </section>

          <section className="panel obs-dashboards-panel">
            <div className="panel-subhead">
              <LayoutGrid {...iconProps} />
              <h2>Grafana Dashboards ({dashboards.length})</h2>
            </div>
            {dashboards.length === 0 ? (
              <p className="meta">
                No Grafana dashboards discovered. Set <code>GRAFANA_URL</code>{" "}
                (and optional <code>GRAFANA_TOKEN</code>) in the Go DevOps
                Engine.
              </p>
            ) : (
              <div className="obs-dashboards-grid">
                {dashboards.map((dash) => (
                  <div key={dash.uid} className="obs-dashboard-card">
                    <div>
                      <strong>{dash.title}</strong>
                      <span className="meta">
                        {dash.folder_title || "General"} · UID: {dash.uid}
                      </span>
                    </div>
                    {dash.url && (
                      <a
                        href={dash.url}
                        target="_blank"
                        rel="noreferrer"
                        className="table-action obs-dash-link"
                      >
                        Open
                        <ExternalLink size={14} strokeWidth={1.5} />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
