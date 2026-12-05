import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertCircle,
  Bot,
  FileText,
  LoaderCircle,
  RefreshCw,
  Workflow,
  X,
} from "lucide-react";

import {
  DevopsApiError,
  getCicdConfig,
  getCicdInsights,
  getCicdJobLogs,
  getCicdPipelineDetail,
  type CicdConfigStatus,
  type CicdJobInfo,
  type CicdJobLogResult,
  type CicdPipelineDetail,
  type CicdPipelineInsights,
} from "../services/devopsApi";
import { MetricCard, StateNotice } from "./ui";
import {
  InlineAiAnalysis,
  type InlineAnalysisTarget,
} from "./InlineAiAnalysis";

interface CicdPipelinesProps {
  selectedContext: string;
  onAnalyzePipeline?: (params: {
    provider: string;
    project: string;
    pipelineId: number;
    question: string;
  }) => void;
  onOpenSettings?: () => void;
}

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

function statusBadgeClass(status: string): string {
  const s = status.toLowerCase();
  if (s === "success" || s === "completed") {
    return "badge badge-good";
  }
  if (s === "failed" || s === "failure" || s === "timed_out") {
    return "badge badge-bad";
  }
  if (s === "running" || s === "in_progress" || s === "pending") {
    return "badge badge-warn";
  }
  return "badge badge-neutral";
}

function formatDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return "--";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}m ${secs}s`;
}

export function CicdPipelines({
  selectedContext,
  onAnalyzePipeline,
  onOpenSettings,
}: CicdPipelinesProps) {
  const [config, setConfig] = useState<CicdConfigStatus | null>(null);
  const [provider, setProvider] = useState<"gitlab" | "github">("gitlab");
  const [projectInput, setProjectInput] = useState("");
  const [activeProject, setActiveProject] = useState("");

  const [insights, setInsights] = useState<CicdPipelineInsights | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [errorAuthRequired, setErrorAuthRequired] = useState(false);

  const [selectedPipelineId, setSelectedPipelineId] = useState<number | null>(
    null,
  );
  const [detail, setDetail] = useState<CicdPipelineDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [selectedJob, setSelectedJob] = useState<CicdJobInfo | null>(null);
  const [jobLogs, setJobLogs] = useState<CicdJobLogResult | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState("");
  const [inlineTarget, setInlineTarget] = useState<InlineAnalysisTarget | null>(
    null,
  );

  const loadInsights = useCallback(
    async (targetProvider: "gitlab" | "github", targetProject: string) => {
      const cleaned = targetProject.trim();
      if (!cleaned) return;

      setLoading(true);
      setError("");
      setErrorAuthRequired(false);
      setSelectedPipelineId(null);
      setDetail(null);
      setSelectedJob(null);
      setJobLogs(null);
      setInlineTarget(null);

      try {
        const data = await getCicdInsights({
          provider: targetProvider,
          project: cleaned,
          limit: 15,
        });
        setInsights(data);
        setActiveProject(cleaned);
      } catch (err) {
        setInsights(null);
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to load CI/CD pipeline insights";
        setError(msg);
        setErrorAuthRequired(
          err instanceof DevopsApiError
            ? err.authRequired
            : msg.toLowerCase().includes("settings") ||
                msg.toLowerCase().includes("authentication"),
        );
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        const cfg = await getCicdConfig();
        if (cancelled) return;
        setConfig(cfg);

        if (cfg.gitlab_default_project) {
          setProvider("gitlab");
          setProjectInput(cfg.gitlab_default_project);
          loadInsights("gitlab", cfg.gitlab_default_project);
        } else if (cfg.github_default_repo) {
          setProvider("github");
          setProjectInput(cfg.github_default_repo);
          loadInsights("github", cfg.github_default_repo);
        }
      } catch {
        // Ignore initial config failure; user can still query manually.
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, [loadInsights]);

  async function openPipelineDetail(pipelineId: number) {
    if (selectedPipelineId === pipelineId) {
      setSelectedPipelineId(null);
      setDetail(null);
      setSelectedJob(null);
      setJobLogs(null);
      setInlineTarget(null);
      return;
    }

    setSelectedPipelineId(pipelineId);
    setDetail(null);
    setDetailError("");
    setSelectedJob(null);
    setJobLogs(null);
    setInlineTarget(null);
    setDetailLoading(true);

    try {
      const data = await getCicdPipelineDetail(pipelineId, {
        provider,
        project: activeProject || projectInput.trim(),
      });
      setDetail(data);
    } catch (err) {
      setDetailError(
        err instanceof Error ? err.message : "Failed to load pipeline jobs",
      );
    } finally {
      setDetailLoading(false);
    }
  }

  async function inspectJobLogs(job: CicdJobInfo) {
    setSelectedJob(job);
    setJobLogs(null);
    setLogsError("");
    setLogsLoading(true);

    try {
      const data = await getCicdJobLogs(job.id, {
        provider,
        project: activeProject || projectInput.trim(),
        tail_lines: 150,
      });
      setJobLogs(data);
    } catch (err) {
      setLogsError(
        err instanceof Error ? err.message : "Unable to load job logs",
      );
    } finally {
      setLogsLoading(false);
    }
  }

  function triggerPipelineAnalysis(pipelineId: number, job?: CicdJobInfo) {
    if (!insights) return;
    const prompt = job
      ? `Analyze failed/selected ${insights.provider} job "${job.name}" (#${job.id}, stage=${job.stage || "--"}, status=${job.status}) in pipeline #${pipelineId} for ${insights.project}. Summarize what failed from available job logs and only correlate with Kubernetes if matching workloads exist.`
      : `Analyze ${insights.provider} pipeline #${pipelineId} for ${insights.project}, summarize failing jobs from retrieved logs, and note any matching Kubernetes workloads.`;

    setInlineTarget({
      key: `${insights.provider}:${insights.project}:${pipelineId}:${job?.id ?? "pipeline"}`,
      title: job
        ? `AI Analysis · Job: ${job.name}`
        : `AI Analysis · Pipeline #${pipelineId}`,
      subtitle: `${insights.provider} · ${insights.project}`,
      prompt,
      options: {
        kubernetesContext: selectedContext || undefined,
        cicdProvider: insights.provider,
        cicdProject: insights.project,
        pipelineId,
        cicdJobId: job?.id,
        cicdJobName: job?.name,
      },
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    loadInsights(provider, projectInput);
  }

  return (
    <div className="explorer">
      <div className="page-head">
        <div>
          <h1>CI/CD Pipelines</h1>
          <p>
            Inspect GitLab and GitHub Actions pipelines, analyze failed jobs
            and logs, detect recurring failures, and correlate deployments with
            Kubernetes.
          </p>
        </div>

        <div className="page-head-actions">
          {config && (
            <span className="meta">
              {provider === "gitlab"
                ? config.gitlab_configured
                  ? `GitLab token configured (${config.gitlab_base_url})`
                  : `Public / unauthenticated (${config.gitlab_base_url})`
                : config.github_configured
                  ? `GitHub token configured (${config.github_base_url || "api.github.com"})`
                  : `Public GitHub API (${config.github_base_url || "api.github.com"})`}
            </span>
          )}
          <button
            type="button"
            className="secondary"
            onClick={async () => {
              try {
                const cfg = await getCicdConfig();
                setConfig(cfg);
              } catch {
                // Keep existing config snapshot on transient failure.
              }
              loadInsights(provider, activeProject || projectInput);
            }}
            disabled={loading || !(activeProject || projectInput.trim())}
          >
            <RefreshCw {...iconProps} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <StateNotice
          variant="error"
          action={
            errorAuthRequired && onOpenSettings ? (
              <button
                type="button"
                className="table-action"
                onClick={onOpenSettings}
              >
                Open Settings
              </button>
            ) : undefined
          }
        >
          {error}
        </StateNotice>
      )}

      <section className="panel repo-ingest-panel">
        <h2>Select CI/CD provider &amp; project</h2>
        <form className="cicd-query-form" onSubmit={handleSubmit}>
          <div className="filter-pills" role="group" aria-label="CI/CD provider">
            <button
              type="button"
              className={`filter-pill ${provider === "gitlab" ? "active" : ""}`}
              onClick={() => {
                setProvider("gitlab");
                if (!projectInput && config?.gitlab_default_project) {
                  setProjectInput(config.gitlab_default_project);
                }
              }}
            >
              GitLab
            </button>
            <button
              type="button"
              className={`filter-pill ${provider === "github" ? "active" : ""}`}
              onClick={() => {
                setProvider("github");
                if (!projectInput && config?.github_default_repo) {
                  setProjectInput(config.github_default_repo);
                }
              }}
            >
              GitHub Actions
            </button>
          </div>

          <input
            type="text"
            value={projectInput}
            onChange={(event) => setProjectInput(event.target.value)}
            placeholder={
              provider === "gitlab"
                ? "group/project, numeric ID, or GitLab URL"
                : "owner/repo or https://github.com/owner/repo"
            }
            aria-label="CI/CD project or repository"
            disabled={loading}
          />

          <button
            type="submit"
            className="primary"
            disabled={!projectInput.trim() || loading}
          >
            {loading ? (
              <LoaderCircle {...iconProps} className="spin" />
            ) : (
              <Workflow {...iconProps} />
            )}
            {loading ? "Loading..." : "Inspect pipelines"}
          </button>
        </form>
      </section>

      {loading ? (
        <StateNotice variant="loading">
          Fetching CI/CD pipelines and failure insights...
        </StateNotice>
      ) : !insights ? (
        <StateNotice variant="empty" icon={<Workflow {...iconProps} />}>
          <p>
            Enter a GitLab project path (or numeric ID) or GitHub repository
            above to inspect recent pipeline runs, failing jobs, and recurring
            failure patterns. Configure <code>GITLAB_TOKEN</code> or{" "}
            <code>GITHUB_TOKEN</code> in the Go DevOps Engine environment for
            private repositories.
          </p>
        </StateNotice>
      ) : (
        <>
          <section className="stats explorer-stats">
            <MetricCard
              label="Pipelines inspected"
              value={insights.total_pipelines}
              meta={insights.project}
              monoMeta
            />
            <MetricCard
              label="Failed runs"
              value={insights.failed_pipelines}
              meta="In recent history"
              tone={insights.failed_pipelines > 0 ? "bad" : "neutral"}
            />
            <MetricCard
              label="Success rate"
              value={`${Math.round(insights.success_rate)}%`}
              meta="Completed runs"
            />
            <MetricCard
              label="Recurring failures"
              value={insights.recurring_failures.length}
              meta="Distinct failing jobs"
              tone={insights.recurring_failures.length > 0 ? "warn" : "neutral"}
            />
          </section>

          {insights.recurring_failures.length > 0 && (
            <section className="panel cicd-recurring-panel">
              <h2>Recurring failing jobs</h2>
              <div className="cicd-recurring-grid">
                {insights.recurring_failures.map((pattern) => (
                  <div key={pattern.job_name} className="cicd-recurring-card">
                    <div className="cicd-recurring-top">
                      <strong className="mono">{pattern.job_name}</strong>
                      <span className="badge badge-bad">
                        {pattern.failure_count} failures
                      </span>
                    </div>
                    <span className="meta">
                      Stage: {pattern.stage || "--"} · Reason:{" "}
                      {pattern.sample_reason || "script_failure"}
                    </span>
                    <span className="meta">
                      Pipelines:{" "}
                      {pattern.recent_pipeline_ids
                        .map((id) => `#${id}`)
                        .join(", ")}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div
            className={`explorer-split ${selectedPipelineId ? "has-detail" : ""}`}
          >
            <section className="panel table-panel">
              {insights.recent_pipelines.length === 0 ? (
                <div className="table-empty">
                  <p>No pipelines found for {insights.project}.</p>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Pipeline</th>
                        <th>Status</th>
                        <th>Branch / Ref</th>
                        <th>Commit SHA</th>
                        <th>Trigger</th>
                        <th>Duration</th>
                      </tr>
                    </thead>
                    <tbody>
                      {insights.recent_pipelines.map((pl) => {
                        const isSelected = selectedPipelineId === pl.id;
                        return (
                          <tr
                            key={pl.id}
                            className={`clickable-row ${isSelected ? "selected" : ""}`}
                            onClick={() => openPipelineDetail(pl.id)}
                          >
                            <td>
                              <strong className="cell-primary mono">
                                #{pl.iid || pl.id}
                              </strong>
                              <span className="cell-sub mono">id: {pl.id}</span>
                            </td>
                            <td>
                              <span className={statusBadgeClass(pl.status)}>
                                {pl.status}
                              </span>
                            </td>
                            <td className="mono">{pl.ref || "--"}</td>
                            <td className="mono cell-muted">
                              {pl.sha ? pl.sha.slice(0, 8) : "--"}
                            </td>
                            <td className="cell-muted">{pl.source || "--"}</td>
                            <td className="mono cell-muted">
                              {formatDuration(pl.duration_seconds)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {selectedPipelineId && (
              <aside className="panel pod-detail" aria-label="Pipeline details">
                <div className="pod-detail-head">
                  <div>
                    <span className="cell-sub mono">
                      {insights.provider} · {insights.project}
                    </span>
                    <h3>Pipeline #{selectedPipelineId}</h3>
                  </div>
                  <div className="pod-detail-head-actions">
                    <button
                      type="button"
                      className="table-action pod-investigate-btn"
                      onClick={() => triggerPipelineAnalysis(selectedPipelineId)}
                    >
                      <Bot size={14} strokeWidth={1.5} />
                      Analyze with AI
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => {
                        setSelectedPipelineId(null);
                        setDetail(null);
                        setInlineTarget(null);
                      }}
                      aria-label="Close pipeline details"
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
                      onAnalyzePipeline
                        ? () =>
                            onAnalyzePipeline({
                              provider: insights.provider,
                              project: insights.project,
                              pipelineId: selectedPipelineId,
                              question: inlineTarget.prompt,
                            })
                        : undefined
                    }
                  />
                )}

                {detailLoading ? (
                  <div className="detail-loading">
                    <LoaderCircle {...iconProps} className="spin" />
                    <span>Loading pipeline jobs...</span>
                  </div>
                ) : detailError ? (
                  <div className="detail-error-banner" role="alert">
                    <AlertCircle {...iconProps} />
                    <span>{detailError}</span>
                  </div>
                ) : detail ? (
                  <div className="pod-detail-body">
                    <div className="detail-section">
                      <h4>Jobs ({detail.jobs.length})</h4>
                      {detail.jobs.length === 0 ? (
                        <p className="detail-empty">No jobs recorded.</p>
                      ) : (
                        <div className="container-list">
                          {detail.jobs.map((job) => (
                            <div key={job.id} className="container-card">
                              <div className="container-card-head">
                                <div>
                                  <strong className="mono">{job.name}</strong>
                                  <span className="container-image mono">
                                    Stage: {job.stage || "--"} ·{" "}
                                    {formatDuration(job.duration_seconds)}
                                  </span>
                                </div>
                                <div className="job-card-actions">
                                  <button
                                    type="button"
                                    className="table-action"
                                    onClick={() =>
                                      triggerPipelineAnalysis(
                                        selectedPipelineId,
                                        job,
                                      )
                                    }
                                    title={`Analyze job ${job.name} inline`}
                                  >
                                    <Bot size={14} strokeWidth={1.5} />
                                    Analyze
                                  </button>
                                  <button
                                    type="button"
                                    className="table-action"
                                    onClick={() => inspectJobLogs(job)}
                                  >
                                    <FileText size={14} strokeWidth={1.5} />
                                    Logs
                                  </button>
                                </div>
                              </div>

                              <div className="container-card-meta">
                                <span className={statusBadgeClass(job.status)}>
                                  {job.status}
                                </span>
                                {job.failure_reason && (
                                  <span className="meta">
                                    Reason: {job.failure_reason}
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {selectedJob && (
                      <div className="detail-section">
                        <h4>Job logs: {selectedJob.name}</h4>
                        {logsLoading ? (
                          <div className="detail-loading">
                            <LoaderCircle {...iconProps} className="spin" />
                            <span>Fetching job logs...</span>
                          </div>
                        ) : logsError ? (
                          <div className="detail-error-banner" role="alert">
                            <AlertCircle {...iconProps} />
                            <span>{logsError}</span>
                          </div>
                        ) : (
                          <>
                            {jobLogs && (
                              <div className="logs-meta mono">
                                <span>Job #{jobLogs.job_id}</span>
                                <span>{jobLogs.line_count} lines</span>
                              </div>
                            )}
                            <pre className="logs-output mono">
                              {jobLogs?.logs || "No job log output returned."}
                            </pre>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ) : null}
              </aside>
            )}
          </div>
        </>
      )}
    </div>
  );
}
