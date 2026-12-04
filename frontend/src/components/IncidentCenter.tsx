import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Clock,
  Lightbulb,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";

import {
  addIncidentNote,
  createManualIncident,
  hypothesizeIncident,
  listIncidents,
  syncIncidents,
  updateIncidentStatus,
  type IncidentRecord,
  type IncidentSeverity,
  type IncidentStatus,
  type IncidentSummaryStats,
} from "../services/incidentApi";
import {
  MetricCard,
  Modal,
  StateNotice,
  StatusBadge,
  type SemanticTone,
} from "./ui";
import {
  InlineAiAnalysis,
  type InlineAnalysisTarget,
} from "./InlineAiAnalysis";

interface IncidentCenterProps {
  selectedContext: string;
  onInvestigateIncident?: (params: {
    incidentId: string;
    namespace?: string;
    service?: string;
    question: string;
  }) => void;
}

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

function severityTone(sev: IncidentSeverity): SemanticTone {
  if (sev === "critical") return "bad";
  if (sev === "high") return "warn";
  if (sev === "medium") return "neutral";
  return "ok";
}

function statusTone(status: IncidentStatus): SemanticTone {
  if (status === "open") return "bad";
  if (status === "investigating") return "warn";
  if (status === "mitigated") return "info";
  return "ok";
}

function formatTime(iso?: string): string {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function IncidentCenter({
  selectedContext,
  onInvestigateIncident,
}: IncidentCenterProps) {
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [stats, setStats] = useState<IncidentSummaryStats | null>(null);
  const [selectedIncident, setSelectedIncident] =
    useState<IncidentRecord | null>(null);

  const [statusFilter, setStatusFilter] = useState<IncidentStatus | "all">(
    "all",
  );
  const [severityFilter, setSeverityFilter] = useState<
    IncidentSeverity | "all"
  >("all");
  const [searchInput, setSearchInput] = useState("");

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [hypothesizing, setHypothesizing] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [error, setError] = useState("");
  const [syncBanner, setSyncBanner] = useState("");
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const [inlineTarget, setInlineTarget] = useState<InlineAnalysisTarget | null>(
    null,
  );

  // Manual creation form
  const [showCreate, setShowCreate] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createService, setCreateService] = useState("");
  const [createNamespace, setCreateNamespace] = useState("default");
  const [createSeverity, setCreateSeverity] =
    useState<IncidentSeverity>("high");
  const [createSummary, setCreateSummary] = useState("");
  const [creating, setCreating] = useState(false);

  // Timeline note form
  const [noteInput, setNoteInput] = useState("");
  const [addingNote, setAddingNote] = useState(false);

  const loadIncidents = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await listIncidents({
        status: statusFilter === "all" ? undefined : statusFilter,
        severity: severityFilter === "all" ? undefined : severityFilter,
        search: searchInput.trim() || undefined,
      });
      setStats(res.stats);
      setIncidents(res.items);
      setSelectedIncident((prev) => {
        if (!prev) return null;
        return res.items.find((i) => i.id === prev.id) ?? null;
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load Incident Center",
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter, severityFilter, searchInput]);

  useEffect(() => {
    loadIncidents();
  }, [loadIncidents]);

  async function handleSyncIncidents() {
    setSyncing(true);
    setError("");
    setSyncBanner("");
    setSyncWarnings([]);
    try {
      const res = await syncIncidents({
        kubernetes_context: selectedContext || undefined,
      });
      setStats(res.stats);
      await loadIncidents();
      setSyncBanner(
        `Scan complete${
          res.kubernetes_context ? ` (${res.kubernetes_context})` : ""
        }: ${res.created_count} created, ${res.updated_count} updated, ${res.reopened_count} reopened.`,
      );
      setSyncWarnings(res.warnings ?? []);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to scan and correlate incidents",
      );
    } finally {
      setSyncing(false);
    }
  }

  async function handleCreateIncident(event: FormEvent) {
    event.preventDefault();
    if (!createTitle.trim() || !createService.trim() || !createSummary.trim()) {
      return;
    }
    setCreating(true);
    setError("");
    try {
      const created = await createManualIncident({
        title: createTitle.trim(),
        service: createService.trim(),
        namespace: createNamespace.trim() || "default",
        severity: createSeverity,
        summary: createSummary.trim(),
        kubernetes_context: selectedContext || undefined,
      });
      setCreateTitle("");
      setCreateService("");
      setCreateSummary("");
      setShowCreate(false);
      await loadIncidents();
      setSelectedIncident(created);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to log manual incident",
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleStatusTransition(nextStatus: IncidentStatus) {
    if (!selectedIncident) return;
    setUpdatingStatus(true);
    setError("");
    try {
      const updated = await updateIncidentStatus(selectedIncident.id, {
        status: nextStatus,
      });
      setSelectedIncident(updated);
      await loadIncidents();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to update incident status",
      );
    } finally {
      setUpdatingStatus(false);
    }
  }

  async function handleAddNote(event: FormEvent) {
    event.preventDefault();
    if (!selectedIncident || !noteInput.trim()) return;
    setAddingNote(true);
    setError("");
    try {
      const updated = await addIncidentNote(
        selectedIncident.id,
        noteInput.trim(),
      );
      setNoteInput("");
      setSelectedIncident(updated);
      await loadIncidents();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to add timeline note",
      );
    } finally {
      setAddingNote(false);
    }
  }

  async function handleGenerateHypothesis() {
    if (!selectedIncident) return;
    setHypothesizing(true);
    setError("");
    try {
      const res = await hypothesizeIncident(selectedIncident.id);
      setSelectedIncident(res.incident);
      await loadIncidents();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to generate AI root-cause hypothesis",
      );
    } finally {
      setHypothesizing(false);
    }
  }

  return (
    <div className="inc-page">
      <div className="page-head">
        <div>
          <h1>Incident Center</h1>
          <p>
            Automatically group related Kubernetes, Observability, and CI/CD
            failures into evidence-backed incidents with timelines and root-cause
            history.
          </p>
        </div>

        <div className="page-head-actions">
          <button
            type="button"
            className="primary"
            onClick={handleSyncIncidents}
            disabled={syncing}
          >
            {syncing ? (
              <LoaderCircle {...iconProps} className="spin" />
            ) : (
              <ShieldAlert {...iconProps} />
            )}
            {syncing ? "Correlating..." : "Scan & Correlate Failures"}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => setShowCreate((v) => !v)}
          >
            <Plus {...iconProps} />
            Log Incident
          </button>
          <button
            type="button"
            className="secondary"
            onClick={loadIncidents}
            disabled={loading}
          >
            <RefreshCw {...iconProps} />
            Refresh
          </button>
        </div>
      </div>

      {error && <StateNotice variant="error">{error}</StateNotice>}

      {syncBanner && (
        <div className="panel inc-sync-banner">
          <div className="inc-sync-head">
            <CheckCircle2 {...iconProps} />
            <span>{syncBanner}</span>
          </div>
          {syncWarnings.length > 0 && (
            <div className="meta">{syncWarnings.join(" · ")}</div>
          )}
        </div>
      )}

      <Modal
        open={showCreate}
        title="Log Manual Incident"
        onClose={() => setShowCreate(false)}
      >
        <form className="inc-create-form" onSubmit={handleCreateIncident}>
          <input
            type="text"
            className="field-input"
            value={createTitle}
            onChange={(e) => setCreateTitle(e.target.value)}
            placeholder="Incident title (e.g. Elevated 502 errors on checkout-api)"
            required
          />
          <div className="inc-create-row">
            <input
              type="text"
              className="field-input"
              value={createService}
              onChange={(e) => setCreateService(e.target.value)}
              placeholder="Service / workload"
              required
            />
            <input
              type="text"
              className="field-input"
              value={createNamespace}
              onChange={(e) => setCreateNamespace(e.target.value)}
              placeholder="Namespace"
            />
            <select
              className="field-select"
              value={createSeverity}
              onChange={(e) =>
                setCreateSeverity(e.target.value as IncidentSeverity)
              }
              aria-label="Severity"
            >
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>
          <textarea
            className="field-textarea"
            rows={3}
            value={createSummary}
            onChange={(e) => setCreateSummary(e.target.value)}
            placeholder="Observed symptoms and impact"
            required
          />
          <div className="modal-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => setShowCreate(false)}
            >
              Cancel
            </button>
            <button type="submit" className="primary" disabled={creating}>
              {creating ? "Saving..." : "Save Incident"}
            </button>
          </div>
        </form>
      </Modal>

      <section className="stats explorer-stats">
        <MetricCard
          label="Open"
          value={stats?.open_count ?? 0}
          meta="Needs triage"
          tone={(stats?.open_count ?? 0) > 0 ? "bad" : "neutral"}
        />
        <MetricCard
          label="Investigating"
          value={stats?.investigating_count ?? 0}
          meta="Active RCA in progress"
          tone={(stats?.investigating_count ?? 0) > 0 ? "warn" : "neutral"}
        />
        <MetricCard
          label="Critical / High Active"
          value={
            (stats?.critical_active_count ?? 0) +
            (stats?.high_active_count ?? 0)
          }
          meta={`Across ${stats?.grouped_services_count ?? 0} service group(s)`}
          tone={(stats?.critical_active_count ?? 0) > 0 ? "bad" : "neutral"}
        />
        <MetricCard
          label="Resolved History"
          value={stats?.resolved_count ?? 0}
          meta={`${stats?.total ?? 0} total recorded`}
        />
      </section>

      <section className="panel inc-filter-bar">
        <div className="filter-pills" role="group" aria-label="Status filter">
          {(["all", "open", "investigating", "mitigated", "resolved"] as const).map(
            (st) => (
              <button
                key={st}
                type="button"
                className={`filter-pill ${statusFilter === st ? "active" : ""}`}
                onClick={() => setStatusFilter(st)}
              >
                {st === "all" ? "All statuses" : st}
              </button>
            ),
          )}
        </div>

        <div className="filter-pills" role="group" aria-label="Severity filter">
          {(["all", "critical", "high", "medium"] as const).map((sev) => (
            <button
              key={sev}
              type="button"
              className={`filter-pill ${severityFilter === sev ? "active" : ""}`}
              onClick={() => setSeverityFilter(sev)}
            >
              {sev === "all" ? "All severities" : sev}
            </button>
          ))}
        </div>

        <div className="inc-search-box">
          <Search {...iconProps} />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search service, namespace, or evidence..."
            aria-label="Search incidents"
          />
        </div>
      </section>

      {loading ? (
        <StateNotice variant="loading">Loading incident history...</StateNotice>
      ) : (
        <div
          className={`explorer-split ${selectedIncident ? "has-detail" : ""}`}
        >
          <section className="panel table-panel">
            {incidents.length === 0 ? (
              <div className="table-empty">
                <p>
                  No incidents recorded matching your current filters. Click{" "}
                  <strong>Scan &amp; Correlate Failures</strong> to detect and
                  group live failures across Kubernetes, Observability, and CI/CD.
                </p>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Severity</th>
                      <th>Incident Group</th>
                      <th>Status</th>
                      <th>Sources</th>
                      <th>Seen</th>
                      <th>Last Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {incidents.map((inc) => {
                      const isSelected = selectedIncident?.id === inc.id;
                      return (
                        <tr
                          key={inc.id}
                          className={`clickable-row ${isSelected ? "selected" : ""}`}
                          onClick={() => {
                            setSelectedIncident(inc);
                            setInlineTarget(null);
                          }}
                        >
                          <td>
                            <StatusBadge tone={severityTone(inc.severity)} dot>
                              {inc.severity}
                            </StatusBadge>
                          </td>
                          <td>
                            <div className="inc-title-cell">
                              <strong>{inc.title}</strong>
                              <span className="meta mono">{inc.group_key}</span>
                            </div>
                          </td>
                          <td>
                            <StatusBadge tone={statusTone(inc.status)}>
                              {inc.status}
                            </StatusBadge>
                          </td>
                          <td>
                            <div className="inc-source-badges">
                              {inc.source_types.map((src) => (
                                <span key={src} className="badge badge-neutral">
                                  {src}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="mono">{inc.occurrence_count}x</td>
                          <td className="meta">{formatTime(inc.last_seen)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {selectedIncident && (
            <aside className="panel pod-drawer inc-detail-drawer">
              <div className="pod-drawer-head">
                <div>
                  <strong className="mono">{selectedIncident.group_key}</strong>
                  <span className="meta">
                    {selectedIncident.id} · Seen{" "}
                    {selectedIncident.occurrence_count}x · First:{" "}
                    {formatTime(selectedIncident.first_seen)}
                  </span>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setSelectedIncident(null)}
                  aria-label="Close incident details"
                >
                  <X {...iconProps} />
                </button>
              </div>

              <div className="pod-drawer-body inc-drawer-body">
                <div>
                  <h3 className="inc-drawer-title">{selectedIncident.title}</h3>
                  <p className="meta">{selectedIncident.summary}</p>
                </div>

                <div className="inc-status-actions">
                  {(
                    ["investigating", "mitigated", "resolved", "open"] as const
                  ).map((st) => (
                    <button
                      key={st}
                      type="button"
                      className={`filter-pill ${
                        selectedIncident.status === st ? "active" : ""
                      }`}
                      disabled={
                        updatingStatus || selectedIncident.status === st
                      }
                      onClick={() => handleStatusTransition(st)}
                    >
                      {st === "open" ? "Reopen" : st}
                    </button>
                  ))}
                </div>

                <div className="inc-ai-cta-row">
                  <button
                    type="button"
                    className="primary"
                    onClick={handleGenerateHypothesis}
                    disabled={hypothesizing}
                  >
                    {hypothesizing ? (
                      <LoaderCircle {...iconProps} className="spin" />
                    ) : (
                      <Lightbulb {...iconProps} />
                    )}
                    {hypothesizing
                      ? "Generating Hypothesis"
                      : "Generate AI Hypothesis"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() =>
                      setInlineTarget({
                        key: `incident:${selectedIncident.id}`,
                        title: `AI Investigation · ${selectedIncident.group_key}`,
                        subtitle: selectedIncident.id,
                        prompt: `Investigate incident '${selectedIncident.id}' (${selectedIncident.title}) affecting '${selectedIncident.group_key}'. Review all grouped evidence, timeline events, and hypotheses, and provide verified root causes, potential risks, and read-only diagnostic commands.`,
                        options: {
                          kubernetesContext: selectedContext || undefined,
                          incidentId: selectedIncident.id,
                          namespace: selectedIncident.namespace,
                          observabilityService: selectedIncident.service,
                        },
                      })
                    }
                  >
                    <Bot {...iconProps} />
                    Investigate with AI
                  </button>
                </div>

                {inlineTarget && (
                  <InlineAiAnalysis
                    target={inlineTarget}
                    onClose={() => setInlineTarget(null)}
                    onOpenInCopilot={
                      onInvestigateIncident
                        ? () =>
                            onInvestigateIncident({
                              incidentId: selectedIncident.id,
                              namespace: selectedIncident.namespace,
                              service: selectedIncident.service,
                              question: inlineTarget.prompt,
                            })
                        : undefined
                    }
                  />
                )}

                <div>
                  <h4 className="drawer-section-title">
                    <Lightbulb size={14} strokeWidth={1.5} /> Evidence-Backed
                    Hypotheses ({selectedIncident.hypotheses.length})
                  </h4>
                  {selectedIncident.hypotheses.length === 0 ? (
                    <p className="meta">
                      No hypotheses stored yet. Click Generate AI Hypothesis to
                      run LangGraph + Ollama analysis.
                    </p>
                  ) : (
                    <div className="inc-hypotheses-list">
                      {selectedIncident.hypotheses.map((hyp) => (
                        <div key={hyp.id} className="inc-hypothesis-card">
                          <div className="inc-hyp-head">
                            <strong>{hyp.title}</strong>
                            <span
                              className={`badge ${
                                hyp.confidence === "high"
                                  ? "badge-good"
                                  : "badge-warn"
                              }`}
                            >
                              {hyp.confidence} ({hyp.generated_by})
                            </span>
                          </div>
                          <p className="meta">{hyp.reasoning}</p>
                          {hyp.supporting_evidence.length > 0 && (
                            <ul className="inc-sublist">
                              {hyp.supporting_evidence.map((ev, idx) => (
                                <li key={idx}>{ev}</li>
                              ))}
                            </ul>
                          )}
                          {hyp.recommended_checks.length > 0 && (
                            <div className="inc-checks">
                              {hyp.recommended_checks.map((cmd, idx) => (
                                <code key={idx}>{cmd}</code>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h4 className="drawer-section-title">
                    Correlated Signals ({selectedIncident.evidence.length})
                  </h4>
                  <div className="inc-evidence-list">
                    {selectedIncident.evidence.map((ev, idx) => (
                      <div key={idx} className="inc-evidence-item">
                        <div className="inc-ev-head">
                          <span className="badge badge-neutral">
                            {ev.source}
                          </span>
                          <strong>{ev.title}</strong>
                        </div>
                        <span className="meta mono">{ev.detail}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h4 className="drawer-section-title">
                    <Clock size={14} strokeWidth={1.5} /> Incident Timeline (
                    {selectedIncident.timeline.length})
                  </h4>
                  <div className="inc-timeline-list">
                    {selectedIncident.timeline.map((ev) => (
                      <div key={ev.id} className="inc-timeline-item">
                        <div className="inc-tl-meta">
                          <span className="badge badge-neutral">
                            {ev.event_type}
                          </span>
                          <span className="meta">
                            {formatTime(ev.timestamp)} · {ev.actor}
                          </span>
                        </div>
                        <div>{ev.summary}</div>
                        {ev.detail && <div className="meta">{ev.detail}</div>}
                      </div>
                    ))}
                  </div>

                  <form className="inc-note-form" onSubmit={handleAddNote}>
                    <input
                      type="text"
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      placeholder="Add timeline note"
                      aria-label="Timeline note"
                      disabled={addingNote}
                    />
                    <button
                      type="submit"
                      className="secondary"
                      disabled={!noteInput.trim() || addingNote}
                    >
                      {addingNote ? "Adding..." : "Add Note"}
                    </button>
                  </form>
                </div>
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
