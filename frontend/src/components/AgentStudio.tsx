import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  Check,
  GitFork,
  History,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Workflow,
  X,
} from "lucide-react";

import {
  decideRemediation,
  executeRemediation,
  getDependencyTopology,
  getHistoricalComparison,
  getSecurityStatus,
  listAuditLogs,
  listRemediations,
  listWorkflowRuns,
  proposeRemediation,
  triggerMultistepInvestigation,
  type AuditLogEntry,
  type DependencyMapResponse,
  type HistoricalComparisonResponse,
  type RemediationActionType,
  type RemediationListResponse,
  type SecurityStatus,
  type WorkflowRunRecord,
} from "../services/advancedApi";
import { StateNotice, StatusBadge } from "./ui";
import { buildCopilotMarkdownComponents } from "./MarkdownCodeBlock";

interface AgentStudioProps {
  selectedContext: string;
}

type StudioTab = "workflows" | "topology" | "history" | "approvals";

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

function formatTime(iso?: string): string {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function remediationBadgeClass(status: string): string {
  if (status === "executed" || status === "approved") return "badge-ok";
  if (status === "pending_approval") return "badge-warn";
  if (status === "rejected" || status === "failed") return "badge-bad";
  return "badge-neutral";
}

export function AgentStudio({ selectedContext }: AgentStudioProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>("workflows");
  const [error, setError] = useState("");

  // Workflows state
  const [goal, setGoal] = useState(
    "Investigate degraded workloads, blast radius dependencies, and historical regressions",
  );
  const [wfNamespace, setWfNamespace] = useState("");
  const [wfService, setWfService] = useState("");
  const [createProposals, setCreateProposals] = useState(true);
  const [runningWorkflow, setRunningWorkflow] = useState(false);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunRecord[]>([]);
  const [selectedRun, setSelectedRun] = useState<WorkflowRunRecord | null>(
    null,
  );

  // Topology state
  const [topology, setTopology] = useState<DependencyMapResponse | null>(null);
  const [topoLoading, setTopoLoading] = useState(false);

  // History state
  const [historyData, setHistoryData] =
    useState<HistoricalComparisonResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Remediations & Audit state
  const [remediations, setRemediations] =
    useState<RemediationListResponse | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [securityStatus, setSecurityStatus] = useState<SecurityStatus | null>(
    null,
  );
  const [remActionType, setRemActionType] = useState<RemediationActionType>(
    "rollout_restart_deployment",
  );
  const [remTarget, setRemTarget] = useState("");
  const [remNamespace, setRemNamespace] = useState("default");
  const [remReplicas, setRemReplicas] = useState(2);
  const [remReason, setRemReason] = useState("");
  const [proposing, setProposing] = useState(false);
  const [busyRemId, setBusyRemId] = useState<string | null>(null);
  const markdownComponents = useMemo(() => buildCopilotMarkdownComponents(), []);

  const loadWorkflowRuns = useCallback(async () => {
    try {
      const res = await listWorkflowRuns(20);
      setWorkflowRuns(res.items);
      setSelectedRun((prev) => prev ?? res.items[0] ?? null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load workflow runs",
      );
    }
  }, []);

  const loadTopology = useCallback(async () => {
    setTopoLoading(true);
    setError("");
    try {
      const res = await getDependencyTopology({
        kubernetes_context: selectedContext || undefined,
        namespace: wfNamespace.trim() || undefined,
      });
      setTopology(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load dependency topology",
      );
    } finally {
      setTopoLoading(false);
    }
  }, [selectedContext, wfNamespace]);

  const loadHistoryComparison = useCallback(async () => {
    setHistoryLoading(true);
    setError("");
    try {
      const res = await getHistoricalComparison({
        kubernetes_context: selectedContext || undefined,
        namespace: wfNamespace.trim() || undefined,
        service: wfService.trim() || undefined,
      });
      setHistoryData(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load historical comparison",
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [selectedContext, wfNamespace, wfService]);

  const loadGovernance = useCallback(async () => {
    try {
      const [remRes, audRes, secRes] = await Promise.all([
        listRemediations(),
        listAuditLogs(80),
        getSecurityStatus(),
      ]);
      setRemediations(remRes);
      setAuditLogs(audRes.items);
      setSecurityStatus(secRes);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load governance data",
      );
    }
  }, []);

  useEffect(() => {
    loadWorkflowRuns();
    loadGovernance();
  }, [loadWorkflowRuns, loadGovernance]);

  useEffect(() => {
    if (activeTab === "topology") {
      loadTopology();
    } else if (activeTab === "history") {
      loadHistoryComparison();
    } else if (activeTab === "approvals") {
      loadGovernance();
    }
  }, [activeTab, loadTopology, loadHistoryComparison, loadGovernance]);

  async function handleRunWorkflow(event: FormEvent) {
    event.preventDefault();
    if (!goal.trim()) return;
    setRunningWorkflow(true);
    setError("");
    try {
      const run = await triggerMultistepInvestigation({
        goal: goal.trim(),
        kubernetes_context: selectedContext || undefined,
        namespace: wfNamespace.trim() || undefined,
        service: wfService.trim() || undefined,
        create_remediation_proposals: createProposals,
      });
      setSelectedRun(run);
      await Promise.all([loadWorkflowRuns(), loadGovernance()]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Multi-step investigation workflow failed",
      );
    } finally {
      setRunningWorkflow(false);
    }
  }

  async function handleProposeRemediation(event: FormEvent) {
    event.preventDefault();
    if (!remTarget.trim() || !remReason.trim() || !selectedContext) return;
    setProposing(true);
    setError("");
    try {
      await proposeRemediation({
        action_type: remActionType,
        target_name: remTarget.trim(),
        namespace: remNamespace.trim() || "default",
        kubernetes_context: selectedContext,
        reason: remReason.trim(),
        replicas: remActionType === "scale_deployment" ? remReplicas : undefined,
        proposed_by: "operator",
      });
      setRemTarget("");
      setRemReason("");
      await loadGovernance();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to create proposal",
      );
    } finally {
      setProposing(false);
    }
  }

  async function handleDecision(id: string, decision: "approve" | "reject") {
    setBusyRemId(id);
    setError("");
    try {
      await decideRemediation(id, {
        decision,
        reviewer: "operator",
        comment:
          decision === "approve"
            ? "Human-approved via Agent Studio"
            : "Rejected via Agent Studio",
      });
      await loadGovernance();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to record decision",
      );
    } finally {
      setBusyRemId(null);
    }
  }

  async function handleExecute(id: string, dryRun: boolean) {
    setBusyRemId(id);
    setError("");
    try {
      await executeRemediation(id, { dry_run: dryRun, executor: "operator" });
      await loadGovernance();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Remediation execution failed",
      );
      await loadGovernance();
    } finally {
      setBusyRemId(null);
    }
  }

  return (
    <div className="adv-page">
      <div className="page-head">
        <div>
          <h1>Agent Studio &amp; Governance</h1>
          <p>
            Multi-step LangGraph investigations, live Kubernetes &amp; OTel
            dependency maps, historical regression comparisons, immutable audit
            logs, and human-approved remediations.
          </p>
        </div>

        <div className="page-head-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              loadWorkflowRuns();
              loadGovernance();
              if (activeTab === "topology") loadTopology();
              if (activeTab === "history") loadHistoryComparison();
            }}
          >
            <RefreshCw {...iconProps} />
            Refresh
          </button>
        </div>
      </div>

      {error && <StateNotice variant="error">{error}</StateNotice>}

      <div className="explorer-tabs" role="tablist" aria-label="Agent Studio tabs">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "workflows"}
          className={`explorer-tab ${activeTab === "workflows" ? "active" : ""}`}
          onClick={() => setActiveTab("workflows")}
        >
          <Workflow {...iconProps} />
          Multi-Step Workflows
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "topology"}
          className={`explorer-tab ${activeTab === "topology" ? "active" : ""}`}
          onClick={() => setActiveTab("topology")}
        >
          <GitFork {...iconProps} />
          Dependency Map
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "history"}
          className={`explorer-tab ${activeTab === "history" ? "active" : ""}`}
          onClick={() => setActiveTab("history")}
        >
          <History {...iconProps} />
          Historical Comparison
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "approvals"}
          className={`explorer-tab ${activeTab === "approvals" ? "active" : ""}`}
          onClick={() => setActiveTab("approvals")}
        >
          <ShieldCheck {...iconProps} />
          Approvals &amp; Audit ({remediations?.pending_count ?? 0})
        </button>
      </div>

      {activeTab === "workflows" && (
        <div className="adv-section-stack">
          <section className="panel adv-form-panel">
            <h2>Launch Multi-Step Investigation</h2>
            <form className="adv-workflow-form" onSubmit={handleRunWorkflow}>
              <input
                type="text"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Investigation goal..."
                required
              />
              <div className="adv-workflow-filters">
                <input
                  type="text"
                  value={wfNamespace}
                  onChange={(e) => setWfNamespace(e.target.value)}
                  placeholder="Namespace (optional)"
                />
                <input
                  type="text"
                  value={wfService}
                  onChange={(e) => setWfService(e.target.value)}
                  placeholder="Service filter (optional)"
                />
                <label className="obs-checkbox">
                  <input
                    type="checkbox"
                    checked={createProposals}
                    onChange={(e) => setCreateProposals(e.target.checked)}
                  />
                  Propose gated remediations
                </label>
                <button
                  type="submit"
                  className="primary"
                  disabled={runningWorkflow || !goal.trim()}
                >
                  {runningWorkflow ? (
                    <LoaderCircle {...iconProps} className="spin" />
                  ) : (
                    <Play {...iconProps} />
                  )}
                  {runningWorkflow ? "Running Workflow..." : "Run Investigation"}
                </button>
              </div>
            </form>
          </section>

          <div
            className={`explorer-split ${selectedRun ? "has-detail" : ""}`}
          >
            <section className="panel table-panel">
              {workflowRuns.length === 0 ? (
                <div className="table-empty">
                  <p>
                    No multi-step investigation runs yet. Launch one above to
                    run scope discovery, dependency mapping, historical
                    comparison, and synthesis.
                  </p>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Workflow Goal</th>
                        <th>Scope</th>
                        <th>Status</th>
                        <th>Proposals</th>
                        <th>Ran At</th>
                      </tr>
                    </thead>
                    <tbody>
                      {workflowRuns.map((run) => (
                        <tr
                          key={run.id}
                          className={`clickable-row ${
                            selectedRun?.id === run.id ? "selected" : ""
                          }`}
                          onClick={() => setSelectedRun(run)}
                        >
                          <td>{run.goal}</td>
                          <td className="mono">
                            {run.kubernetes_context || "--"}/
                            {run.namespace || "all"}
                          </td>
                          <td>
                            <span
                              className={`badge ${
                                run.status === "completed"
                                  ? "badge-ok"
                                  : "badge-warn"
                              }`}
                            >
                              {run.status}
                            </span>
                          </td>
                          <td>{run.proposed_remediation_ids.length}</td>
                          <td className="meta">{formatTime(run.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {selectedRun && (
              <aside className="panel pod-drawer">
                <div className="pod-drawer-head">
                  <div>
                    <strong className="mono">{selectedRun.id}</strong>
                    <span className="meta">
                      {selectedRun.used_llm
                        ? "LLM synthesized"
                        : "Deterministic synthesis"}{" "}
                      · {formatTime(selectedRun.created_at)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => setSelectedRun(null)}
                    aria-label="Close run detail"
                  >
                    <X {...iconProps} />
                  </button>
                </div>

                <div className="pod-drawer-body inc-drawer-body">
                  <div>
                    <h4 className="drawer-section-title">
                      Executed Graph Steps ({selectedRun.steps.length})
                    </h4>
                    <div className="inc-evidence-list">
                      {selectedRun.steps.map((st, idx) => (
                        <div key={idx} className="inc-evidence-item">
                          <div className="inc-hyp-head">
                            <strong className="mono">{st.step}</strong>
                            <span className="meta">{st.duration_ms} ms</span>
                          </div>
                          <span className="meta">{st.summary}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {selectedRun.blast_radius.length > 0 && (
                    <div>
                      <h4 className="drawer-section-title">
                        Dependency Blast Radius
                      </h4>
                      <ul className="inc-sublist">
                        {selectedRun.blast_radius.map((b, i) => (
                          <li key={i} className="mono">
                            {b}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div>
                    <h4 className="drawer-section-title">Synthesis</h4>
                    <div className="markdown-content adv-markdown">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={markdownComponents}
                      >
                        {selectedRun.synthesis}
                      </ReactMarkdown>
                    </div>
                  </div>
                </div>
              </aside>
            )}
          </div>
        </div>
      )}

      {activeTab === "topology" && (
        <div className="adv-section-stack">
          {topoLoading ? (
            <StateNotice variant="loading">
              Building Kubernetes and OpenTelemetry dependency map...
            </StateNotice>
          ) : (
            <>
              {topology?.warnings && topology.warnings.length > 0 && (
                <div className="panel obs-warnings">
                  {topology.warnings.map((w, i) => (
                    <div key={i} className="obs-warning-item">
                      <AlertCircle {...iconProps} />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              <section className="panel adv-form-panel">
                <h2>
                  Service Dependency Graph (
                  {topology?.nodes.length ?? 0} nodes,{" "}
                  {topology?.edges.length ?? 0} edges)
                </h2>
                {!topology || topology.nodes.length === 0 ? (
                  <p className="meta">
                    No topology nodes found. Verify a Kubernetes context is
                    selected and running.
                  </p>
                ) : (
                  <div className="adv-topo-nodes-grid">
                    {topology.nodes.map((node) => (
                      <div key={node.id} className="adv-topo-node-card">
                        <div className="inc-hyp-head">
                          <span className="badge badge-neutral">
                            {node.kind}
                          </span>
                          <span className="meta">{node.source}</span>
                        </div>
                        <strong className="mono">{node.name}</strong>
                        <span className="meta">
                          {node.namespace || "cluster"} ·{" "}
                          {node.status || "--"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel table-panel">
                <div className="panel-subhead">
                  <GitFork {...iconProps} />
                  <h2>Directed Dependency Edges</h2>
                </div>
                {!topology || topology.edges.length === 0 ? (
                  <div className="table-empty">
                    <p>No directed service/workload/config edges detected.</p>
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Source</th>
                          <th>Relation</th>
                          <th>Target</th>
                          <th>Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {topology.edges.map((edge, idx) => (
                          <tr key={idx}>
                            <td className="mono">{edge.source}</td>
                            <td>
                              <span className="badge badge-neutral">
                                {edge.relation}
                              </span>
                            </td>
                            <td className="mono">{edge.target}</td>
                            <td className="meta">{edge.detail || "--"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {activeTab === "history" && (
        <div className="adv-section-stack">
          {historyLoading ? (
            <StateNotice variant="loading">
              Comparing current state against historical baseline...
            </StateNotice>
          ) : (
            <>
              <section className="panel adv-form-panel">
                <h2>Baseline Summary</h2>
                <p className="meta">{historyData?.summary}</p>
                {historyData?.recurring_groups &&
                  historyData.recurring_groups.length > 0 && (
                    <div className="inc-source-badges">
                      {historyData.recurring_groups.map((grp) => (
                        <span key={grp} className="badge badge-warn">
                          Recurring: {grp}
                        </span>
                      ))}
                    </div>
                  )}
              </section>

              <section className="panel table-panel">
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Category</th>
                        <th>Comparison</th>
                        <th>Historical Baseline</th>
                        <th>Current State</th>
                        <th>Trend</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(historyData?.deltas ?? []).map((d, idx) => (
                        <tr key={idx}>
                          <td>{d.category}</td>
                          <td>
                            <div className="inc-title-cell">
                              <strong>{d.title}</strong>
                              {d.detail && (
                                <span className="meta">{d.detail}</span>
                              )}
                            </div>
                          </td>
                          <td>{d.baseline}</td>
                          <td>{d.current}</td>
                          <td>
                            <span
                              className={`badge ${
                                d.trend === "regression"
                                  ? "badge-bad"
                                  : d.trend === "improved"
                                    ? "badge-ok"
                                    : "badge-neutral"
                              }`}
                            >
                              {d.trend}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {activeTab === "approvals" && (
        <div className="adv-section-stack">
          {securityStatus && (
            <section className="panel adv-form-panel">
              <h2>Security &amp; Production Guardrails</h2>
              <div className="obs-integrations-strip">
                <div className="obs-integration-chip">
                  <div>
                    <strong>Auth / RBAC</strong>
                    <span className="meta">
                      {securityStatus.auth_enabled
                        ? `Enforced (${securityStatus.configured_token_count} token(s))`
                        : "Local dev mode (optional)"}
                    </span>
                  </div>
                </div>
                <div className="obs-integration-chip">
                  <div>
                    <strong>Rate Limit</strong>
                    <span className="meta">
                      {securityStatus.rate_limit_rpm} req/min per IP
                    </span>
                  </div>
                </div>
                <div className="obs-integration-chip">
                  <div>
                    <strong>Payload Limit</strong>
                    <span className="meta">
                      {Math.round(securityStatus.max_request_bytes / 1024)} KiB max
                    </span>
                  </div>
                </div>
                <div className="obs-integration-chip">
                  <div>
                    <strong>Secret Redaction</strong>
                    <span className="meta">
                      {securityStatus.secret_redaction_active
                        ? "Active on logs & alerts"
                        : "Disabled"}
                    </span>
                  </div>
                </div>
              </div>
            </section>
          )}

          <section className="panel adv-form-panel">
            <div className="inc-hyp-head">
              <h2>Propose Allowlisted Remediation Action</h2>
              <span className="meta">
                Live execution flag:{" "}
                <code>
                  REMEDIATION_EXECUTION_ENABLED=
                  {remediations?.live_execution_enabled ? "true" : "false"}
                </code>
              </span>
            </div>

            <form
              className="adv-rem-form"
              onSubmit={handleProposeRemediation}
            >
              <select
                value={remActionType}
                onChange={(e) =>
                  setRemActionType(e.target.value as RemediationActionType)
                }
                aria-label="Action type"
              >
                <option value="rollout_restart_deployment">
                  Rollout Restart Deployment
                </option>
                <option value="scale_deployment">Scale Deployment</option>
                <option value="capture_pod_diagnostics">
                  Capture Pod Diagnostics (Read-Only)
                </option>
                <option value="cordon_node">Cordon Node</option>
                <option value="uncordon_node">Uncordon Node</option>
              </select>

              <input
                type="text"
                value={remTarget}
                onChange={(e) => setRemTarget(e.target.value)}
                placeholder="Target Deployment / Pod / Node"
                required
              />
              <input
                type="text"
                value={remNamespace}
                onChange={(e) => setRemNamespace(e.target.value)}
                placeholder="Namespace"
              />
              {remActionType === "scale_deployment" && (
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={remReplicas}
                  onChange={(e) => setRemReplicas(Number(e.target.value))}
                  aria-label="Replicas"
                />
              )}
              <input
                type="text"
                value={remReason}
                onChange={(e) => setRemReason(e.target.value)}
                placeholder="Justification / incident reference"
                required
              />
              <button
                type="submit"
                className="primary"
                disabled={proposing || !selectedContext || !remTarget.trim()}
              >
                <Plus {...iconProps} />
                {proposing ? "Submitting..." : "Propose Action"}
              </button>
            </form>
          </section>

          <section className="panel table-panel">
            <div className="panel-subhead">
              <ShieldCheck {...iconProps} />
              <h2>
                Human-Approved Remediation Queue (
                {remediations?.items.length ?? 0})
              </h2>
            </div>

            {!remediations || remediations.items.length === 0 ? (
              <div className="table-empty">
                <p>No remediation proposals queued yet.</p>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Action / Command</th>
                      <th>Risk</th>
                      <th>Status</th>
                      <th>Reason</th>
                      <th>Controls</th>
                    </tr>
                  </thead>
                  <tbody>
                    {remediations.items.map((rem) => {
                      const busy = busyRemId === rem.id;
                      return (
                        <tr key={rem.id}>
                          <td>
                            <div className="inc-title-cell">
                              <strong>
                                {rem.action_type} · {rem.namespace}/
                                {rem.target_name}
                              </strong>
                              <code className="adv-cmd-preview">
                                {rem.command_preview}
                              </code>
                              {rem.execution_output && (
                                <span className="meta mono">
                                  [{rem.execution_mode}] {rem.execution_output}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <StatusBadge
                              tone={
                                rem.risk_level === "high"
                                  ? "bad"
                                  : rem.risk_level === "medium"
                                    ? "warn"
                                    : "ok"
                              }
                            >
                              {rem.risk_level}
                            </StatusBadge>
                          </td>
                          <td>
                            <StatusBadge
                              tone={
                                rem.status === "executed" ||
                                rem.status === "approved"
                                  ? "ok"
                                  : rem.status === "pending_approval"
                                    ? "warn"
                                    : rem.status === "rejected" ||
                                        rem.status === "failed"
                                      ? "bad"
                                      : "neutral"
                              }
                              dot
                            >
                              {rem.status}
                            </StatusBadge>
                          </td>
                          <td className="meta">{rem.reason}</td>
                          <td>
                            <div className="adv-rem-actions">
                              {rem.status === "pending_approval" && (
                                <>
                                  <button
                                    type="button"
                                    className="table-action"
                                    disabled={busy}
                                    onClick={() =>
                                      handleDecision(rem.id, "approve")
                                    }
                                  >
                                    <Check size={14} /> Approve
                                  </button>
                                  <button
                                    type="button"
                                    className="table-action"
                                    disabled={busy}
                                    onClick={() =>
                                      handleDecision(rem.id, "reject")
                                    }
                                  >
                                    <X size={14} /> Reject
                                  </button>
                                </>
                              )}
                              {rem.status === "approved" && (
                                <>
                                  <button
                                    type="button"
                                    className="table-action"
                                    disabled={busy}
                                    onClick={() => handleExecute(rem.id, true)}
                                  >
                                    Dry-Run
                                  </button>
                                  {remediations.live_execution_enabled && (
                                    <button
                                      type="button"
                                      className="table-action"
                                      disabled={busy}
                                      onClick={() =>
                                        handleExecute(rem.id, false)
                                      }
                                    >
                                      Execute Live
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel table-panel">
            <div className="panel-subhead">
              <ScrollText {...iconProps} />
              <h2>Audit Trail ({auditLogs.length})</h2>
            </div>

            {auditLogs.length === 0 ? (
              <div className="table-empty">
                <p>No audit events recorded yet.</p>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Actor</th>
                      <th>Action</th>
                      <th>Resource</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.map((entry) => (
                      <tr key={entry.id}>
                        <td className="meta">{formatTime(entry.timestamp)}</td>
                        <td className="mono">{entry.actor}</td>
                        <td className="mono">{entry.action}</td>
                        <td className="mono">{entry.resource}</td>
                        <td>
                          <span
                            className={`badge ${
                              entry.outcome === "success" ||
                              entry.outcome === "simulated"
                                ? "badge-ok"
                                : "badge-bad"
                            }`}
                          >
                            {entry.outcome}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
