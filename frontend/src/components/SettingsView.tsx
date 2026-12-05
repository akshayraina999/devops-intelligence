import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  GitBranch,
  KeyRound,
  LoaderCircle,
  Moon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
} from "lucide-react";

import {
  getAiHealth,
  switchAiModel,
  type AiHealthResponse,
} from "../services/aiApi";
import {
  getCicdConfig,
  getObservabilityConfig,
  type CicdConfigStatus,
  type ClusterStatusesResponse,
  type ObservabilityConfigStatus,
} from "../services/devopsApi";
import { getSecurityStatus, type SecurityStatus } from "../services/advancedApi";
import {
  connectGitIntegration,
  disconnectGitIntegration,
  listGitIntegrations,
  type GitIntegrationStatus,
  type GitProviderType,
} from "../services/integrationsApi";
import { StateNotice, StatusBadge } from "./ui";

interface SettingsViewProps {
  clusterData: ClusterStatusesResponse | null;
  selectedContext: string;
  onModelChanged?: () => void;
  theme?: "dark" | "light";
  onToggleTheme?: () => void;
}

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

const PLANNED_CAPABILITIES = [
  {
    name: "Multi-Cloud Live Account Inventory (AWS, Azure, GCP)",
    detail:
      "Terraform IaC files are searchable in Infrastructure; direct read-only cloud provider APIs are planned.",
  },
  {
    name: "SSO & OIDC Identity Provider Integration",
    detail:
      "Static Bearer RBAC tokens (viewer, operator, admin) are active; external OIDC/SSO login is planned.",
  },
  {
    name: "Automated GitOps PR Remediation Generation",
    detail:
      "Allowlisted dry-run and gated kubectl actions are active; automated Git branch/PR generation is planned.",
  },
];

export function SettingsView({
  clusterData,
  selectedContext,
  onModelChanged,
  theme = "dark",
  onToggleTheme,
}: SettingsViewProps) {
  const [aiHealth, setAiHealth] = useState<AiHealthResponse | null>(null);
  const [security, setSecurity] = useState<SecurityStatus | null>(null);
  const [cicd, setCicd] = useState<CicdConfigStatus | null>(null);
  const [obs, setObs] = useState<ObservabilityConfigStatus | null>(null);
  const [gitIntegrations, setGitIntegrations] = useState<GitIntegrationStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [switchingModel, setSwitchingModel] = useState(false);
  const [switchNotice, setSwitchNotice] = useState("");

  const [editingProvider, setEditingProvider] = useState<GitProviderType | null>(
    null,
  );
  const [tokenInput, setTokenInput] = useState("");
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [savingIntegration, setSavingIntegration] = useState(false);
  const [integrationError, setIntegrationError] = useState("");
  const [integrationNotice, setIntegrationNotice] = useState("");

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError("");
    const [aiRes, secRes, cicdRes, obsRes, gitRes] = await Promise.allSettled([
      getAiHealth(),
      getSecurityStatus(),
      getCicdConfig(),
      getObservabilityConfig(),
      listGitIntegrations(),
    ]);

    if (aiRes.status === "fulfilled") setAiHealth(aiRes.value);
    if (secRes.status === "fulfilled") setSecurity(secRes.value);
    if (cicdRes.status === "fulfilled") setCicd(cicdRes.value);
    if (obsRes.status === "fulfilled") setObs(obsRes.value);
    if (gitRes.status === "fulfilled") setGitIntegrations(gitRes.value.items);

    const failures = [aiRes, secRes, cicdRes, obsRes].filter(
      (r) => r.status === "rejected",
    );
    if (failures.length === 4) {
      setError("Unable to reach AI Agent or Go DevOps Engine configuration endpoints.");
    }
    setLoading(false);
  }, []);

  const openConnectForm = (item: GitIntegrationStatus) => {
    setEditingProvider(item.provider);
    setTokenInput("");
    setBaseUrlInput(item.base_url);
    setLabelInput(item.label || "");
    setIntegrationError("");
    setIntegrationNotice("");
  };

  const handleSaveIntegration = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingProvider || !tokenInput.trim() || savingIntegration) return;

    setSavingIntegration(true);
    setIntegrationError("");
    setIntegrationNotice("");
    try {
      const saved = await connectGitIntegration({
        provider: editingProvider,
        token: tokenInput.trim(),
        base_url: baseUrlInput.trim() || undefined,
        label: labelInput.trim() || undefined,
        validate_token: true,
      });
      setTokenInput("");
      setEditingProvider(null);
      setIntegrationNotice(
        `Connected ${saved.provider === "github" ? "GitHub" : "GitLab"}${
          saved.account_login ? ` as @${saved.account_login}` : ""
        }. Credentials are encrypted server-side.`,
      );
      await loadSettings();
    } catch (err) {
      setIntegrationError(
        err instanceof Error ? err.message : "Failed to save integration token.",
      );
    } finally {
      setSavingIntegration(false);
    }
  };

  const handleDisconnectIntegration = async (item: GitIntegrationStatus) => {
    setSavingIntegration(true);
    setIntegrationError("");
    setIntegrationNotice("");
    try {
      await disconnectGitIntegration(item.provider, item.base_url);
      if (editingProvider === item.provider) {
        setEditingProvider(null);
        setTokenInput("");
      }
      setIntegrationNotice(
        `Disconnected stored ${item.provider === "github" ? "GitHub" : "GitLab"} credentials.`,
      );
      await loadSettings();
    } catch (err) {
      setIntegrationError(
        err instanceof Error ? err.message : "Failed to disconnect integration.",
      );
    } finally {
      setSavingIntegration(false);
    }
  };

  const handleModelChange = async (nextModel: string) => {
    if (!nextModel || nextModel === aiHealth?.configured_model) return;
    setSwitchingModel(true);
    setSwitchNotice("");
    setError("");
    try {
      const res = await switchAiModel(nextModel, true);
      setSwitchNotice(
        res.persisted
          ? `Switched active model to ${res.model} (saved to root .env).`
          : `Switched active model to ${res.model}.`,
      );
      await loadSettings();
      onModelChanged?.();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to switch AI model.",
      );
    } finally {
      setSwitchingModel(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  return (
    <div className="settings-page">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>
            Read-only workspace configuration, connected runtime integrations,
            active security guardrails, and planned capabilities.
          </p>
        </div>

        <div className="page-head-actions">
          <button
            type="button"
            className="secondary"
            onClick={loadSettings}
            disabled={loading}
          >
            <RefreshCw {...iconProps} />
            Refresh
          </button>
        </div>
      </div>

      {error && <StateNotice variant="error">{error}</StateNotice>}
      {switchNotice && <StateNotice variant="info">{switchNotice}</StateNotice>}

      {loading && !aiHealth && !security ? (
        <StateNotice variant="loading">
          Loading workspace runtime configuration...
        </StateNotice>
      ) : (
        <div className="settings-grid">
          <section className="panel table-panel">
            <div className="panel-subhead">
              <Settings {...iconProps} />
              <h2>Runtime &amp; Integration Endpoints</h2>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Component</th>
                    <th>Configuration</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Interface Theme</td>
                    <td className="meta">
                      {theme === "dark"
                        ? "Dark matte graphite"
                        : "Light high-contrast graphite"}
                    </td>
                    <td>
                      {onToggleTheme ? (
                        <button
                          type="button"
                          className="table-action"
                          onClick={onToggleTheme}
                        >
                          {theme === "dark" ? (
                            <Sun size={14} strokeWidth={1.5} />
                          ) : (
                            <Moon size={14} strokeWidth={1.5} />
                          )}
                          Switch to {theme === "dark" ? "Light" : "Dark"}
                        </button>
                      ) : (
                        <span className="mono">{theme}</span>
                      )}
                    </td>
                  </tr>
                  <tr>
                    <td>
                      AI Runtime ({aiHealth?.provider || "ollama"})
                    </td>
                    <td>
                      <div className="settings-model-control">
                        {aiHealth && aiHealth.available_models.length > 0 ? (
                          <select
                            className="settings-model-select mono"
                            aria-label="Active LLM model"
                            value={
                              aiHealth.available_models.includes(
                                aiHealth.configured_model,
                              )
                                ? aiHealth.configured_model
                                : "__missing__"
                            }
                            onChange={(e) => handleModelChange(e.target.value)}
                            disabled={switchingModel}
                          >
                            {!aiHealth.available_models.includes(
                              aiHealth.configured_model,
                            ) && (
                              <option value="__missing__" disabled>
                                {aiHealth.configured_model} (not installed)
                              </option>
                            )}
                            {aiHealth.available_models.map((name) => (
                              <option key={name} value={name}>
                                {name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="mono">
                            {aiHealth?.configured_model || "--"}
                          </span>
                        )}
                        <span className="meta mono">
                          {aiHealth?.ollama_base_url || "--"}
                        </span>
                      </div>
                    </td>
                    <td>
                      <StatusBadge
                        tone={
                          aiHealth?.status === "ready"
                            ? "ok"
                            : aiHealth
                              ? "warn"
                              : "neutral"
                        }
                        dot
                      >
                        {aiHealth?.status === "ready"
                          ? "Operational"
                          : aiHealth
                            ? "Degraded"
                            : "Unavailable"}
                      </StatusBadge>
                    </td>
                  </tr>
                  <tr>
                    <td>Go DevOps Engine</td>
                    <td className="mono">
                      {aiHealth?.devops_engine_url || "http://127.0.0.1:8080"}
                    </td>
                    <td>
                      <StatusBadge
                        tone={aiHealth?.devops_engine_reachable ? "ok" : "bad"}
                        dot
                      >
                        {aiHealth?.devops_engine_reachable
                          ? "Connected"
                          : "Unreachable"}
                      </StatusBadge>
                    </td>
                  </tr>
                  <tr>
                    <td>Kubernetes Contexts</td>
                    <td className="mono">
                      {selectedContext || "None"} ({clusterData?.clusters.length ?? 0}{" "}
                      discovered)
                    </td>
                    <td>
                      <StatusBadge
                        tone={
                          clusterData?.clusters.some((c) => c.connected)
                            ? "ok"
                            : "warn"
                        }
                        dot
                      >
                        {clusterData?.clusters.some((c) => c.connected)
                          ? "Operational"
                          : "Disconnected"}
                      </StatusBadge>
                    </td>
                  </tr>
                  <tr>
                    <td>GitLab CI/CD</td>
                    <td className="mono">
                      {cicd?.gitlab_base_url || "https://gitlab.com"}
                    </td>
                    <td>
                      <StatusBadge
                        tone={cicd?.gitlab_configured ? "ok" : "neutral"}
                      >
                        {cicd?.gitlab_configured
                          ? "Token configured"
                          : "Public / unconfigured"}
                      </StatusBadge>
                    </td>
                  </tr>
                  <tr>
                    <td>GitHub Actions</td>
                    <td className="mono">
                      {cicd?.github_base_url || "https://api.github.com"}
                      {cicd?.github_default_repo
                        ? ` (${cicd.github_default_repo})`
                        : ""}
                    </td>
                    <td>
                      <StatusBadge
                        tone={cicd?.github_configured ? "ok" : "neutral"}
                      >
                        {cicd?.github_configured
                          ? "Token configured"
                          : "Public / unconfigured"}
                      </StatusBadge>
                    </td>
                  </tr>
                  <tr>
                    <td>Prometheus / Loki / Grafana / OTel</td>
                    <td className="mono">
                      {[
                        obs?.prometheus_configured && "Prometheus",
                        obs?.loki_configured && "Loki",
                        obs?.grafana_configured && "Grafana",
                        obs?.otel_configured && "OpenTelemetry",
                      ]
                        .filter(Boolean)
                        .join(", ") || "No external telemetry URLs set"}
                    </td>
                    <td>
                      <StatusBadge
                        tone={
                          obs?.prometheus_configured ||
                          obs?.loki_configured ||
                          obs?.grafana_configured ||
                          obs?.otel_configured
                            ? "ok"
                            : "neutral"
                        }
                      >
                        {obs?.prometheus_configured ||
                        obs?.loki_configured ||
                        obs?.grafana_configured ||
                        obs?.otel_configured
                          ? "Configured"
                          : "Unconfigured"}
                      </StatusBadge>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel table-panel" aria-label="Git Provider Integrations">
            <div className="panel-subhead">
              <GitBranch {...iconProps} />
              <h2>Git Provider Integrations</h2>
            </div>

            {integrationError && (
              <div className="integration-notice-wrap">
                <StateNotice variant="error">{integrationError}</StateNotice>
              </div>
            )}
            {integrationNotice && (
              <div className="integration-notice-wrap">
                <StateNotice variant="info">{integrationNotice}</StateNotice>
              </div>
            )}

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Base URL</th>
                    <th>Authentication</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {gitIntegrations.map((item) => {
                    const displayName =
                      item.provider === "github" ? "GitHub" : "GitLab";
                    const providerDesc =
                      item.provider === "github"
                        ? "GitHub Actions workflows and private repository cloning"
                        : "GitLab CI/CD pipelines and private repository cloning";
                    const isEditing = editingProvider === item.provider;

                    return (
                      <tr key={`${item.provider}-${item.base_url}`}>
                        <td>
                          <div className="integration-provider-title">
                            {displayName}
                          </div>
                          <div className="integration-provider-desc">
                            {providerDesc}
                          </div>
                        </td>
                        <td className="mono">{item.base_url}</td>
                        <td className="mono">
                          {item.auth_source === "stored"
                            ? `PAT ·•••${item.token_last4}${
                                item.account_login
                                  ? ` (@${item.account_login})`
                                  : ""
                              }`
                            : item.auth_source === "env"
                              ? "Server .env token"
                              : "Public access only"}
                        </td>
                        <td>
                          <StatusBadge
                            tone={item.configured ? "ok" : "neutral"}
                            dot={item.configured}
                          >
                            {item.configured ? "Connected" : "Not connected"}
                          </StatusBadge>
                        </td>
                        <td>
                          <div className="integration-actions-cell">
                            <button
                              type="button"
                              className="table-action"
                              onClick={() => openConnectForm(item)}
                              disabled={savingIntegration}
                            >
                              <KeyRound size={12} strokeWidth={1.75} />
                              {isEditing
                                ? "Editing"
                                : item.auth_source === "stored"
                                  ? "Update PAT"
                                  : "Connect PAT"}
                            </button>
                            {item.auth_source === "stored" && (
                              <button
                                type="button"
                                className="table-action"
                                onClick={() => handleDisconnectIntegration(item)}
                                disabled={savingIntegration}
                              >
                                Disconnect
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {editingProvider && (
              <form className="integration-form" onSubmit={handleSaveIntegration}>
                <div className="integration-form-header">
                  <strong>
                    Connect {editingProvider === "github" ? "GitHub" : "GitLab"}{" "}
                    Personal Access Token
                  </strong>
                  <span className="meta">
                    {editingProvider === "github"
                      ? "Recommended fine-grained PAT permissions: Metadata (Read-only), Actions (Read-only), Contents (Read-only)."
                      : "Recommended GitLab PAT scopes: read_api and read_repository."}
                  </span>
                </div>

                <div className="integration-form-grid">
                  <input
                    type="password"
                    value={tokenInput}
                    onChange={(event) => setTokenInput(event.target.value)}
                    placeholder={
                      editingProvider === "github"
                        ? "github_pat_... or ghp_..."
                        : "glpat-..."
                    }
                    aria-label="Personal Access Token"
                    autoComplete="off"
                    disabled={savingIntegration}
                    required
                  />
                  <input
                    type="text"
                    value={baseUrlInput}
                    onChange={(event) => setBaseUrlInput(event.target.value)}
                    placeholder={
                      editingProvider === "github"
                        ? "https://github.com"
                        : "https://gitlab.com"
                    }
                    aria-label="Provider base URL"
                    disabled={savingIntegration}
                  />
                  <input
                    type="text"
                    value={labelInput}
                    onChange={(event) => setLabelInput(event.target.value)}
                    placeholder="Optional label (e.g. work-org)"
                    aria-label="Credential label"
                    disabled={savingIntegration}
                  />
                </div>

                <div className="integration-form-actions">
                  <button
                    type="submit"
                    className="primary"
                    disabled={!tokenInput.trim() || savingIntegration}
                  >
                    {savingIntegration ? (
                      <LoaderCircle {...iconProps} className="spin" />
                    ) : (
                      <KeyRound {...iconProps} />
                    )}
                    {savingIntegration ? "Validating..." : "Validate & Save"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setEditingProvider(null);
                      setTokenInput("");
                      setIntegrationError("");
                    }}
                    disabled={savingIntegration}
                  >
                    Cancel
                  </button>
                  <span className="meta">
                    Encrypted at rest in backend storage; never sent to browser storage or LLMs.
                  </span>
                </div>
              </form>
            )}
          </section>

          <section className="panel table-panel">
            <div className="panel-subhead">
              <ShieldCheck {...iconProps} />
              <h2>Security &amp; Governance Controls</h2>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Policy</th>
                    <th>Active Value</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>RBAC Bearer Authentication</td>
                    <td className="mono">
                      {security
                        ? `${security.configured_token_count} token(s)`
                        : "--"}
                    </td>
                    <td>
                      <StatusBadge
                        tone={security?.auth_enabled ? "ok" : "neutral"}
                      >
                        {security?.auth_enabled ? "Enforced" : "Local dev mode"}
                      </StatusBadge>
                    </td>
                  </tr>
                  <tr>
                    <td>API Rate Limiting</td>
                    <td className="mono">
                      {security ? `${security.rate_limit_rpm} req/min` : "--"}
                    </td>
                    <td>
                      <StatusBadge tone="ok">Active</StatusBadge>
                    </td>
                  </tr>
                  <tr>
                    <td>Human-Approved Remediation Gate</td>
                    <td className="mono">
                      {security?.remediation_execution_enabled
                        ? "Live kubectl allowed after approval"
                        : "Dry-run only"}
                    </td>
                    <td>
                      <StatusBadge
                        tone={
                          security?.remediation_execution_enabled
                            ? "warn"
                            : "ok"
                        }
                      >
                        {security?.remediation_execution_enabled
                          ? "Live Enabled"
                          : "Safe Read-Only / Dry-Run"}
                      </StatusBadge>
                    </td>
                  </tr>
                  <tr>
                    <td>Secret &amp; Token Redaction</td>
                    <td className="mono">Pod logs, Loki streams, CI/CD job logs</td>
                    <td>
                      <StatusBadge
                        tone={
                          security?.secret_redaction_active ? "ok" : "neutral"
                        }
                      >
                        {security?.secret_redaction_active
                          ? "Active"
                          : "Unknown"}
                      </StatusBadge>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel table-panel">
            <div className="panel-subhead">
              <h2>Planned Platform Capabilities</h2>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Capability</th>
                    <th>Scope &amp; Current Workaround</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {PLANNED_CAPABILITIES.map((cap) => (
                    <tr key={cap.name}>
                      <td>{cap.name}</td>
                      <td className="meta">{cap.detail}</td>
                      <td>
                        <StatusBadge tone="neutral">Planned</StatusBadge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
