
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bot,
  Boxes,
  ChartNoAxesCombined,
  GitBranch,
  GitFork,
  LayoutDashboard,
  Menu,
  Moon,
  Settings,
  ShieldAlert,
  Sun,
  Workflow,
} from "lucide-react";

import {
  getClusterStatuses,
  type ClusterPod,
  type ClusterStatus,
  type ClusterStatusesResponse,
} from "./services/devopsApi";
import {
  getAiModels,
  streamAiChat,
  switchAiModel,
  type AiModelInfo,
  type AiSourceReference,
} from "./services/aiApi";
import {
  AiAssistant,
  type CopilotMessage,
  type CopilotSession,
} from "./components/AiAssistant";
import { ClusterExplorer } from "./components/ClusterExplorer";
import { RepositoryExplorer } from "./components/RepositoryExplorer";
import { CicdPipelines } from "./components/CicdPipelines";
import { ObservabilityHub } from "./components/ObservabilityHub";
import { IncidentCenter } from "./components/IncidentCenter";
import { AgentStudio } from "./components/AgentStudio";
import { SettingsView } from "./components/SettingsView";
import { MetricCard, StateNotice, StatusBadge, StatusDot } from "./components/ui";

type NavItem = {
  id: string;
  label: string;
  hash: string;
  group: string;
  icon: typeof LayoutDashboard;
  status: "operational" | "planned";
};

const navigationGroups: Array<{ label: string; items: NavItem[] }> = [
  {
    label: "Workspace",
    items: [
      { id: "Overview", label: "Overview", hash: "overview", group: "Workspace", icon: LayoutDashboard, status: "operational" },
      { id: "AI Assistant", label: "AI Assistant", hash: "ai-assistant", group: "Workspace", icon: Bot, status: "operational" },
    ],
  },
  {
    label: "Infrastructure & Delivery",
    items: [
      { id: "Cluster Explorer", label: "Kubernetes", hash: "kubernetes", group: "Infrastructure & Delivery", icon: Boxes, status: "operational" },
      { id: "CI/CD Pipelines", label: "Deployments", hash: "deployments", group: "Infrastructure & Delivery", icon: Workflow, status: "operational" },
      { id: "Repository Explorer", label: "Infrastructure", hash: "infrastructure", group: "Infrastructure & Delivery", icon: GitBranch, status: "operational" },
    ],
  },
  {
    label: "Reliability & Operations",
    items: [
      { id: "Observability", label: "Monitoring", hash: "monitoring", group: "Reliability & Operations", icon: ChartNoAxesCombined, status: "operational" },
      { id: "Incident Center", label: "Incidents", hash: "incidents", group: "Reliability & Operations", icon: ShieldAlert, status: "operational" },
      { id: "Agent Studio", label: "Automation", hash: "automation", group: "Reliability & Operations", icon: GitFork, status: "operational" },
    ],
  },
];

const settingsNavItem: NavItem = {
  id: "Settings",
  label: "Settings",
  hash: "settings",
  group: "System",
  icon: Settings,
  status: "operational",
};

const allNavItems: NavItem[] = [
  ...navigationGroups.flatMap((g) => g.items),
  settingsNavItem,
];

const legacyHashAliases: Record<string, string> = {
  "cluster-explorer": "Cluster Explorer",
  "ci-cd-pipelines": "CI/CD Pipelines",
  "repository-explorer": "Repository Explorer",
  observability: "Observability",
  "incident-center": "Incident Center",
  "agent-studio": "Agent Studio",
};

function resolvePageFromHash(): string {
  if (typeof window === "undefined") return "Overview";
  const raw = window.location.hash.replace(/^#\/?/, "").trim().toLowerCase();
  if (!raw) return "Overview";
  const direct = allNavItems.find((item) => item.hash === raw);
  if (direct) return direct.id;
  return legacyHashAliases[raw] ?? "Overview";
}

type ApiStatus = "checking" | "connected" | "disconnected";
type ThemeMode = "dark" | "light";

const THEME_STORAGE_KEY = "devops_intelligence_theme";
const COPILOT_SESSIONS_KEY = "devops_intelligence_copilot_sessions_v1";

function resolveInitialTheme(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  try {
    const attr = document.documentElement.getAttribute("data-theme");
    if (attr === "light" || attr === "dark") return attr;
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
    if (
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: light)").matches
    ) {
      return "light";
    }
  } catch {
    // Fallback to dark theme when storage access is blocked.
  }
  return "dark";
}

function loadStoredSessions(): CopilotSession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(COPILOT_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 20) : [];
  } catch {
    return [];
  }
}

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

function App() {
  const [theme, setTheme] = useState<ThemeMode>(resolveInitialTheme);
  const [activePage, setActivePage] = useState<string>(resolvePageFromHash);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window === "undefined" ? false : window.innerWidth <= 768,
  );
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth > 768,
  );

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage permission failures.
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth <= 768;
      setIsMobile(mobile);
    };
    const handleHashChange = () => {
      setActivePage(resolvePageFromHash());
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, []);

  function navigateTo(pageId: string) {
    setActivePage(pageId);
    const target = allNavItems.find((item) => item.id === pageId);
    if (target && typeof window !== "undefined") {
      const nextHash = `#${target.hash}`;
      if (window.location.hash !== nextHash) {
        window.history.pushState(null, "", nextHash);
      }
    }
    if (isMobile) {
      setSidebarOpen(false);
    }
  }

  const [sessions, setSessions] = useState<CopilotSession[]>(loadStoredSessions);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(
    null,
  );
  const [error, setError] = useState("");
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");
  const [modelName, setModelName] = useState("Checking");
  const [availableModels, setAvailableModels] = useState<AiModelInfo[]>([]);
  const [llmProvider, setLlmProvider] = useState("ollama");
  const [modelSwitching, setModelSwitching] = useState(false);

  const [clusterData, setClusterData] =
    useState<ClusterStatusesResponse | null>(null);
  const [selectedContext, setSelectedContext] = useState("");
  const [clusterLoading, setClusterLoading] = useState(true);
  const [clusterError, setClusterError] = useState("");

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  activeSessionRef.current = activeSessionId;

  const refreshAiModels = useCallback(async () => {
    try {
      const data = await getAiModels();
      const modelReady = data.configured_model_available !== false;
      setApiStatus(modelReady ? "connected" : "disconnected");
      setAvailableModels(data.models ?? []);
      setLlmProvider(data.provider || "ollama");
      setModelName(data.configured_model || "Configured model");
    } catch {
      setApiStatus("disconnected");
      setAvailableModels([]);
      setModelName("Unavailable");
    }
  }, []);

  // Check the AI backend independently from the Kubernetes engine.
  useEffect(() => {
    refreshAiModels();
  }, [refreshAiModels]);

  async function handleModelSelect(nextModel: string) {
    if (!nextModel || nextModel === modelName || modelSwitching) return;
    setModelSwitching(true);
    setError("");
    try {
      await switchAiModel(nextModel, true);
      await refreshAiModels();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to switch AI model.",
      );
    } finally {
      setModelSwitching(false);
    }
  }

  // Fetch Kubernetes context and cluster summaries from the Go engine.
  // Refresh every 30 seconds.
  const loadClusters = useCallback(async () => {
    try {
      const data = await getClusterStatuses();

      setClusterData(data);
      setClusterError("");

      setSelectedContext((current) => {
        const stillExists = data.clusters.some(
          (cluster) => cluster.context === current,
        );

        if (stillExists) return current;

        return (
          data.current_context ||
          data.clusters[0]?.context ||
          ""
        );
      });
    } catch (err) {
      setClusterError(
        err instanceof Error
          ? err.message
          : "Unable to retrieve Kubernetes cluster data",
      );
    } finally {
      setClusterLoading(false);
    }
  }, []);

  useEffect(() => {
    loadClusters();

    const interval = window.setInterval(loadClusters, 30000);

    return () => {
      window.clearInterval(interval);
    };
  }, [loadClusters]);

  // Persist copilot session history locally in browser storage.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        COPILOT_SESSIONS_KEY,
        JSON.stringify(sessions.slice(0, 20)),
      );
    } catch {
      // Ignore storage quota issues.
    }
  }, [sessions]);

  useEffect(() => {
    if (!activeSessionId || messages.length === 0) return;
    const firstUserMsg = messages.find((m) => m.role === "user");
    const rawTitle = firstUserMsg?.content.trim() || "Untitled investigation";
    const title =
      rawTitle.length > 64 ? `${rawTitle.slice(0, 61)}...` : rawTitle;
    const nowIso = new Date().toISOString();

    setSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === activeSessionId);
      const nextSession: CopilotSession = {
        id: activeSessionId,
        title,
        updatedAt: nowIso,
        context: selectedContext || undefined,
        messages,
      };
      if (idx === -1) {
        return [nextSession, ...prev].slice(0, 20);
      }
      const next = [...prev];
      next[idx] = nextSession;
      return next;
    });
  }, [activeSessionId, messages, selectedContext]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  async function sendMessage(
    messageText?: string,
    target?: {
      namespace?: string;
      podName?: string;
      repoId?: string;
      cicdProvider?: string;
      cicdProject?: string;
      pipelineId?: number;
      observabilityService?: string;
      traceId?: string;
      incidentId?: string;
      force?: boolean;
      retryLast?: boolean;
    },
  ) {
    const content = (messageText ?? input).trim();

    if (!content || (isLoading && !target?.force)) {
      return;
    }

    if (target?.force) {
      streamAbortRef.current?.abort();
    }

    let updatedMessages: CopilotMessage[];
    let sessionId = target?.force ? null : activeSessionRef.current;

    if (target?.retryLast && !target?.force) {
      const lastUserIdx = [...messages]
        .reverse()
        .findIndex((m) => m.role === "user");
      const resolvedIdx =
        lastUserIdx === -1 ? -1 : messages.length - 1 - lastUserIdx;
      updatedMessages =
        resolvedIdx !== -1
          ? messages.slice(0, resolvedIdx + 1)
          : [
              ...messages,
              { id: crypto.randomUUID(), role: "user", content },
            ];
    } else {
      const baseMessages = target?.force ? [] : messages;
      const userMessage: CopilotMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content,
      };
      updatedMessages = [...baseMessages, userMessage];
    }

    if (!sessionId) {
      sessionId = crypto.randomUUID();
      setActiveSessionId(sessionId);
    }

    const assistantId = crypto.randomUUID();
    const controller = new AbortController();
    streamAbortRef.current = controller;

    setMessages(updatedMessages);
    if (!target?.retryLast) {
      setInput("");
    }
    setError("");
    setIsLoading(true);
    setStreamingMessageId(assistantId);

    let streamIntent: string | null = null;
    let streamSources: AiSourceReference[] = [];
    let streamSteps: string[] = [];

    const upsertAssistantMessage = (
      updater: (existing: CopilotMessage | undefined) => CopilotMessage,
    ) => {
      setMessages((current) => {
        const existingIndex = current.findIndex(
          (msg) => msg.id === assistantId,
        );
        if (existingIndex === -1) {
          return [...current, updater(undefined)];
        }
        return current.map((msg) =>
          msg.id === assistantId ? updater(msg) : msg,
        );
      });
    };

    try {
      await streamAiChat(
        updatedMessages.map(({ role, content }) => ({
          role,
          content,
        })),
        {
          signal: controller.signal,
          kubernetesContext: selectedContext || undefined,
          namespace: target?.namespace,
          podName: target?.podName,
          repoId: target?.repoId,
          cicdProvider: target?.cicdProvider,
          cicdProject: target?.cicdProject,
          pipelineId: target?.pipelineId,
          observabilityService: target?.observabilityService,
          traceId: target?.traceId,
          incidentId: target?.incidentId,
          onMetadata: (metadata) => {
            streamIntent = metadata.intent ?? null;
            streamSources = metadata.sources ?? [];
            streamSteps = metadata.investigation_steps ?? [];

            upsertAssistantMessage((existing) => ({
              id: assistantId,
              role: "assistant",
              content: existing?.content ?? "",
              thinking: existing?.thinking,
              intent: streamIntent ?? existing?.intent,
              sources: streamSources.length ? streamSources : existing?.sources,
              investigationSteps: streamSteps.length
                ? streamSteps
                : existing?.investigationSteps,
              model: existing?.model,
            }));
          },
          onThinking: (chunk) => {
            if (chunk.model) {
              setModelName(chunk.model);
            }
            if (!chunk.delta) return;

            upsertAssistantMessage((existing) => ({
              id: assistantId,
              role: "assistant",
              content: existing?.content ?? "",
              thinking: (existing?.thinking ?? "") + chunk.delta,
              intent: existing?.intent ?? streamIntent,
              sources: existing?.sources ?? streamSources,
              investigationSteps:
                existing?.investigationSteps ?? streamSteps,
              model: existing?.model ?? (chunk.model || undefined),
            }));
          },
          onChunk: (chunk) => {
            if (chunk.model) {
              setModelName(chunk.model);
            }
            if (!chunk.delta) return;

            upsertAssistantMessage((existing) => ({
              id: assistantId,
              role: "assistant",
              content: (existing?.content ?? "") + chunk.delta,
              thinking: existing?.thinking,
              intent: existing?.intent ?? streamIntent,
              sources: existing?.sources ?? streamSources,
              investigationSteps:
                existing?.investigationSteps ?? streamSteps,
              model: existing?.model ?? (chunk.model || undefined),
            }));
          },
          onDone: (payload) => {
            setApiStatus("connected");
            if (payload.model) {
              setModelName(payload.model);
            }
            setMessages((current) =>
              current.map((msg) =>
                msg.id === assistantId
                  ? {
                      ...msg,
                      intent: payload.intent ?? msg.intent,
                      sources: payload.sources ?? msg.sources,
                      investigationSteps:
                        payload.investigation_steps ?? msg.investigationSteps,
                      model: payload.model || msg.model,
                      stopped: false,
                    }
                  : msg,
              ),
            );
          },
        },
      );

      setApiStatus("connected");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setMessages((current) =>
          current.map((msg) =>
            msg.id === assistantId && (msg.content || msg.thinking)
              ? { ...msg, stopped: true }
              : msg,
          ),
        );
        return;
      }

      const message =
        err instanceof Error ? err.message : "Something went wrong.";

      setError(message);
      setApiStatus("disconnected");
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
        setStreamingMessageId((current) =>
          current === assistantId ? null : current,
        );
        setIsLoading(false);
        textareaRef.current?.focus();
      }
    }
  }

  function handleInvestigatePod(pod: ClusterPod) {
    navigateTo("AI Assistant");
    const contextLabel = selectedContext || "the active cluster";
    sendMessage(
      `Investigate pod ${pod.namespace}/${pod.name} in ${contextLabel}.`,
      {
        namespace: pod.namespace,
        podName: pod.name,
        force: true,
      },
    );
  }

  function handleAskRepoQuestion({
    repoId,
    question,
  }: {
    repoId?: string;
    question: string;
  }) {
    navigateTo("AI Assistant");
    sendMessage(question, {
      repoId,
      force: true,
    });
  }

  function handleAnalyzePipeline({
    provider,
    project,
    pipelineId,
    question,
  }: {
    provider: string;
    project: string;
    pipelineId: number;
    question: string;
  }) {
    navigateTo("AI Assistant");
    sendMessage(question, {
      cicdProvider: provider,
      cicdProject: project,
      pipelineId,
      force: true,
    });
  }

  function handleInvestigateObservability({
    namespace,
    service,
    traceId,
    question,
  }: {
    namespace?: string;
    service?: string;
    traceId?: string;
    question: string;
  }) {
    navigateTo("AI Assistant");
    sendMessage(question, {
      namespace,
      observabilityService: service,
      traceId,
      force: true,
    });
  }

  function handleInvestigateIncident({
    incidentId,
    namespace,
    service,
    question,
  }: {
    incidentId: string;
    namespace?: string;
    service?: string;
    question: string;
  }) {
    navigateTo("AI Assistant");
    sendMessage(question, {
      incidentId,
      namespace,
      observabilityService: service,
      force: true,
    });
  }

  function stopStreaming() {
    streamAbortRef.current?.abort();
    setIsLoading(false);
    setStreamingMessageId(null);
  }

  function startNewChat() {
    stopStreaming();
    setActiveSessionId(null);
    setMessages([]);
    setInput("");
    setError("");
    textareaRef.current?.focus();
  }

  function handleRetryLast() {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    sendMessage(lastUser.content, { retryLast: true });
  }

  function handleSelectSession(sessionId: string) {
    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return;
    stopStreaming();
    setActiveSessionId(target.id);
    setMessages(target.messages);
    setInput("");
    setError("");
  }

  function handleDeleteSession(sessionId: string) {
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    if (activeSessionId === sessionId) {
      setActiveSessionId(null);
      setMessages([]);
      setError("");
    }
  }

  function handleClearSessions() {
    stopStreaming();
    setSessions([]);
    setActiveSessionId(null);
    setMessages([]);
    setError("");
  }

  const backendStatus =
    apiStatus === "connected"
      ? "Ready"
      : apiStatus === "checking"
        ? "Checking"
        : "Unreachable";

  const selectedCluster = clusterData?.clusters.find(
    (cluster) => cluster.context === selectedContext,
  );

  const clusterStatusLabel = selectedCluster
    ? getClusterStatusLabel(selectedCluster)
    : clusterLoading
      ? "Loading"
      : "Unavailable";

  const clusterComponentStatus = selectedCluster
    ? selectedCluster.connected
      ? "Ready"
      : "Unreachable"
    : clusterLoading
      ? "Checking"
      : "Unreachable";

  const currentNav =
    allNavItems.find((item) => item.id === activePage) ?? allNavItems[0];

  return (
    <div className="app">
      {isMobile && sidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={`sidebar ${sidebarOpen ? "is-open" : "is-collapsed"}`}
        aria-label="Primary navigation"
      >
        <div className="brand">
          <span className="mark" aria-hidden="true" />
          {(sidebarOpen || isMobile) && (
            <div className="brand-name">
              <h2>DevOps Intelligence</h2>
            </div>
          )}
        </div>

        <nav className="sidebar-nav">
          {navigationGroups.map((group, groupIndex) => (
            <div key={group.label} className="nav-group">
              {(sidebarOpen || isMobile) ? (
                <div
                  className={`nav-label ${groupIndex === 0 ? "is-first" : ""}`}
                >
                  {group.label}
                </div>
              ) : (
                groupIndex > 0 && <div className="nav-divider" aria-hidden="true" />
              )}

              <div className="nav-group-items">
                {group.items.map(({ id, label, icon: Icon }) => {
                  const isActive = activePage === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`nav-item ${isActive ? "active" : ""}`}
                      onClick={() => navigateTo(id)}
                      title={label}
                      aria-current={isActive ? "page" : undefined}
                    >
                      <Icon {...iconProps} />
                      {(sidebarOpen || isMobile) && <span>{label}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <button
            type="button"
            className={`nav-item ${activePage === "Settings" ? "active" : ""}`}
            onClick={() => navigateTo("Settings")}
            title="Settings"
            aria-current={activePage === "Settings" ? "page" : undefined}
          >
            <Settings {...iconProps} />
            {(sidebarOpen || isMobile) && <span>Settings</span>}
          </button>

          <div className="profile">
            <div className="avatar">DI</div>
            {(sidebarOpen || isMobile) && (
              <div className="profile-text">
                <strong>DevOps Engineer</strong>
                <span>Local workspace</span>
              </div>
            )}
          </div>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="top-left">
            <button
              type="button"
              className="icon-button"
              onClick={() => setSidebarOpen(!sidebarOpen)}
              aria-label="Toggle navigation sidebar"
              aria-expanded={sidebarOpen}
            >
              <Menu {...iconProps} />
            </button>

            <div className="topbar-breadcrumb" aria-label="Breadcrumb">
              <span className="breadcrumb-group">{currentNav.group}</span>
              <span className="breadcrumb-sep" aria-hidden="true">/</span>
              <span className="breadcrumb-page">{currentNav.label}</span>
            </div>
          </div>

          <div className="connection">
            {clusterData && clusterData.clusters.length > 0 && (
              <div className="cluster-selector">
                <label htmlFor="cluster-context">Kubernetes</label>
                <select
                  id="cluster-context"
                  value={selectedContext}
                  onChange={(event) => setSelectedContext(event.target.value)}
                  aria-label="Select Kubernetes context"
                >
                  {clusterData.clusters.map((cluster) => (
                    <option key={cluster.context} value={cluster.context}>
                      {cluster.context}
                    </option>
                  ))}
                </select>
                <StatusDot
                  tone={selectedCluster?.connected ? "ok" : "bad"}
                  label={clusterStatusLabel}
                />
              </div>
            )}

            <button
              type="button"
              className="topbar-status-pill theme-toggle-btn"
              onClick={toggleTheme}
              aria-label={
                theme === "dark"
                  ? "Switch to light theme"
                  : "Switch to dark theme"
              }
              title={
                theme === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode"
              }
            >
              {theme === "dark" ? <Sun {...iconProps} /> : <Moon {...iconProps} />}
              <span className="theme-toggle-label">
                {theme === "dark" ? "Light" : "Dark"}
              </span>
            </button>

            <button
              type="button"
              className="topbar-status-pill"
              onClick={() => navigateTo("Settings")}
              title="Open runtime settings"
            >
              <StatusDot
                tone={
                  apiStatus === "connected"
                    ? "ok"
                    : apiStatus === "checking"
                      ? "warn"
                      : "bad"
                }
              />
              <span>
                {apiStatus === "connected"
                  ? "AI ready"
                  : apiStatus === "checking"
                    ? "Checking AI"
                    : "AI offline"}
              </span>
              {apiStatus === "connected" && modelName !== "Checking" && (
                <span className="meta topbar-model-tag">{modelName}</span>
              )}
            </button>
          </div>
        </header>

        <div
          className={`page ${activePage === "AI Assistant" ? "page-chat" : ""}`}
        >
          {activePage === "Overview" ? (
            <>
              <div className="page-head">
                <div>
                  <h1>Overview</h1>
                  <p>
                    {selectedCluster
                      ? selectedCluster.connected
                        ? `Live infrastructure summary for ${selectedCluster.context}`
                        : `Context ${selectedCluster.context} is unreachable`
                      : clusterLoading
                        ? "Discovering Kubernetes contexts"
                        : "No Kubernetes context configured"}
                  </p>
                </div>

                <div className="page-head-actions">
                  <StatusBadge
                    tone={
                      selectedCluster?.connected
                        ? selectedCluster.status === "healthy"
                          ? "ok"
                          : "warn"
                        : selectedCluster
                          ? "bad"
                          : "neutral"
                    }
                    dot
                  >
                    {selectedCluster
                      ? getClusterStatusLabel(selectedCluster)
                      : "Not connected"}
                  </StatusBadge>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => navigateTo("Cluster Explorer")}
                  >
                    Kubernetes Explorer
                  </button>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => navigateTo("AI Assistant")}
                  >
                    Open AI Assistant
                  </button>
                </div>
              </div>

              {clusterError && (
                <StateNotice
                  variant="error"
                  action={
                    <button
                      type="button"
                      className="table-action"
                      onClick={loadClusters}
                    >
                      Retry
                    </button>
                  }
                >
                  Kubernetes API: {clusterError}
                </StateNotice>
              )}

              {selectedCluster && !selectedCluster.connected && !clusterError && (
                <StateNotice
                  variant="warn"
                  action={
                    <button
                      type="button"
                      className="table-action"
                      onClick={loadClusters}
                    >
                      Retry connection
                    </button>
                  }
                >
                  Cluster {selectedCluster.context} ({selectedCluster.server}) is
                  not reachable
                  {selectedCluster.error ? ` — ${selectedCluster.error}` : ""}
                </StateNotice>
              )}

              <section className="stats">
                <MetricCard
                  label="Kubernetes clusters"
                  value={clusterData ? clusterData.clusters.length : "--"}
                  meta={
                    clusterLoading
                      ? "Loading contexts"
                      : `${clusterData?.clusters.filter((c) => c.connected).length ?? 0} connected`
                  }
                />

                <MetricCard
                  label="Running pods"
                  value={
                    selectedCluster?.connected
                      ? selectedCluster.running_pods.toLocaleString()
                      : "--"
                  }
                  meta={
                    selectedCluster?.connected
                      ? `${selectedCluster.pod_count.toLocaleString()} total pods`
                      : selectedCluster
                        ? "Connection required"
                        : "No cluster selected"
                  }
                />

                <MetricCard
                  label="Unhealthy pods"
                  value={
                    selectedCluster?.connected
                      ? selectedCluster.unhealthy_pods.toLocaleString()
                      : "--"
                  }
                  meta={
                    selectedCluster?.connected
                      ? `${selectedCluster.pending_pods.toLocaleString()} pending · ${selectedCluster.failed_pods.toLocaleString()} failed`
                      : selectedCluster
                        ? "Connection required"
                        : "Cluster data unavailable"
                  }
                  tone={
                    selectedCluster?.connected
                      ? selectedCluster.unhealthy_pods > 0
                        ? "bad"
                        : "neutral"
                      : selectedCluster
                        ? "warn"
                        : "neutral"
                  }
                />

                <MetricCard
                  label="Container restarts"
                  value={
                    selectedCluster?.connected
                      ? selectedCluster.restart_count.toLocaleString()
                      : "--"
                  }
                  meta={
                    selectedCluster?.connected
                      ? "Across selected cluster"
                      : "Connection required"
                  }
                  tone={
                    selectedCluster?.connected &&
                    selectedCluster.restart_count > 5
                      ? "warn"
                      : "neutral"
                  }
                />
              </section>

              <div className="overview-panels-grid">
                {selectedCluster && (
                  <section className="panel">
                    <h2>Selected cluster</h2>

                    <Service
                      name={selectedCluster.context}
                      technology={
                        selectedCluster.connected
                          ? `Kubernetes ${selectedCluster.kubernetes_version || "Version unavailable"} · ${selectedCluster.platform || "Platform unavailable"}`
                          : `${selectedCluster.server || "Endpoint unavailable"} · Connection required`
                      }
                      status={clusterStatusLabel}
                    />

                    <Service
                      name="Nodes"
                      technology={
                        selectedCluster.connected
                          ? `${selectedCluster.ready_nodes} of ${selectedCluster.node_count} nodes ready`
                          : "Cluster connection required"
                      }
                      status={
                        !selectedCluster.connected
                          ? "Unreachable"
                          : selectedCluster.ready_nodes ===
                              selectedCluster.node_count
                            ? "Ready"
                            : "Degraded"
                      }
                    />

                    <Service
                      name="Namespaces"
                      technology={
                        selectedCluster.connected
                          ? `${selectedCluster.namespace_count} namespaces discovered`
                          : "Cluster connection required"
                      }
                      status={selectedCluster.connected ? "Ready" : "Unreachable"}
                    />
                  </section>
                )}

                <section className="panel">
                  <h2>Platform runtime</h2>
                  <Service
                    name="Frontend Workspace"
                    technology="React + TypeScript (Vite)"
                    status="Ready"
                  />
                  <Service
                    name="AI Orchestration Backend"
                    technology="Python + FastAPI + LangGraph + ChromaDB"
                    status={backendStatus}
                  />
                  <Service
                    name="DevOps Engine"
                    technology="Go REST API (Kubernetes, CI/CD, Telemetry)"
                    status={
                      clusterData
                        ? "Ready"
                        : clusterLoading
                          ? "Checking"
                          : "Unreachable"
                    }
                  />
                  <Service
                    name="LLM Runtime"
                    technology={`${llmProvider === "llamacpp" ? "llama.cpp" : "Ollama"} (${modelName})`}
                    status={backendStatus}
                  />
                  <Service
                    name="Kubernetes Target"
                    technology={selectedContext || "No context selected"}
                    status={clusterComponentStatus}
                  />
                </section>
              </div>

              <section className="panel table-panel overview-modules-panel">
                <div className="panel-subhead">
                  <h2>Workspace capabilities</h2>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Section</th>
                        <th>Implemented Scope</th>
                        <th>State</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        {
                          id: "Cluster Explorer",
                          title: "Kubernetes",
                          scope: "Nodes, namespaces, pods, workloads, events, logs, resources, and service topology",
                          operational: true,
                        },
                        {
                          id: "CI/CD Pipelines",
                          title: "Deployments",
                          scope: "GitLab & GitHub Actions pipelines, failed jobs, log inspection, K8s correlation",
                          operational: true,
                        },
                        {
                          id: "Repository Explorer",
                          title: "Infrastructure (IaC & Repos)",
                          scope: "Terraform, Helm, K8s manifests, Dockerfile ChromaDB RAG & source citations",
                          operational: true,
                        },
                        {
                          id: "Observability",
                          title: "Monitoring",
                          scope: "Prometheus PromQL, Loki LogQL, Grafana dashboards, OpenTelemetry traces, service health",
                          operational: true,
                        },
                        {
                          id: "Incident Center",
                          title: "Incidents",
                          scope: "Multi-signal failure grouping, SQLite timelines, hypotheses, status workflow",
                          operational: true,
                        },
                        {
                          id: "Agent Studio",
                          title: "Automation & Governance",
                          scope: "Multi-step LangGraph workflows, dependency map, history compare, gated remediations, audit",
                          operational: true,
                        },
                        {
                          id: "Settings",
                          title: "Multi-Cloud Live Accounts & SSO",
                          scope: "Direct AWS/Azure SDK discovery and OIDC login",
                          operational: false,
                        },
                      ].map((row) => (
                        <tr key={row.title}>
                          <td>{row.title}</td>
                          <td className="meta">{row.scope}</td>
                          <td>
                            <StatusBadge
                              tone={row.operational ? "ok" : "neutral"}
                              dot={row.operational}
                            >
                              {row.operational ? "Operational" : "Planned"}
                            </StatusBadge>
                          </td>
                          <td>
                            {row.operational && (
                              <button
                                type="button"
                                className="table-action"
                                onClick={() => navigateTo(row.id)}
                              >
                                Open
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          ) : activePage === "AI Assistant" ? (
            <AiAssistant
              messages={messages}
              input={input}
              onInputChange={setInput}
              isLoading={isLoading}
              streamingMessageId={streamingMessageId}
              error={error}
              onClearError={() => setError("")}
              onRetryLast={handleRetryLast}
              onSendMessage={(text) => sendMessage(text)}
              onStopStreaming={stopStreaming}
              onStartNewChat={startNewChat}
              apiStatus={apiStatus}
              llmProvider={llmProvider}
              modelName={modelName}
              availableModels={availableModels}
              modelSwitching={modelSwitching}
              onModelSelect={handleModelSelect}
              onRefreshModels={refreshAiModels}
              selectedContext={selectedContext}
              sessions={sessions}
              activeSessionId={activeSessionId}
              onSelectSession={handleSelectSession}
              onDeleteSession={handleDeleteSession}
              onClearSessions={handleClearSessions}
              textareaRef={textareaRef}
            />
          ) : activePage === "Cluster Explorer" ? (
            <ClusterExplorer
              selectedContext={selectedContext}
              selectedCluster={selectedCluster}
              clusterLoading={clusterLoading}
              onRefreshClusters={loadClusters}
              onInvestigatePod={handleInvestigatePod}
            />
          ) : activePage === "Repository Explorer" ? (
            <RepositoryExplorer
              onAskRepoQuestion={handleAskRepoQuestion}
              onOpenSettings={() => navigateTo("Settings")}
            />
          ) : activePage === "CI/CD Pipelines" ? (
            <CicdPipelines
              selectedContext={selectedContext}
              onAnalyzePipeline={handleAnalyzePipeline}
              onOpenSettings={() => navigateTo("Settings")}
            />
          ) : activePage === "Observability" ? (
            <ObservabilityHub
              selectedContext={selectedContext}
              onInvestigateObservability={handleInvestigateObservability}
            />
          ) : activePage === "Incident Center" ? (
            <IncidentCenter
              selectedContext={selectedContext}
              onInvestigateIncident={handleInvestigateIncident}
            />
          ) : activePage === "Agent Studio" ? (
            <AgentStudio selectedContext={selectedContext} />
          ) : (
            <SettingsView
              clusterData={clusterData}
              selectedContext={selectedContext}
              onModelChanged={refreshAiModels}
              theme={theme}
              onToggleTheme={toggleTheme}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function getClusterStatusLabel(cluster: ClusterStatus): string {
  if (!cluster.connected) return "Unreachable";
  if (cluster.status === "degraded") return "Degraded";
  if (cluster.status === "healthy") return "Healthy";
  return cluster.status;
}

function Service({
  name,
  technology,
  status,
}: {
  name: string;
  technology: string;
  status: string;
}) {
  return (
    <div className="service-row">
      <div>
        <strong>{name}</strong>
        <span>{technology}</span>
      </div>
      <span className={`status-text ${statusClass(status)}`}>{status}</span>
    </div>
  );
}

function statusClass(status: string) {
  if (
    status === "In progress" ||
    status === "Checking" ||
    status === "Loading"
  ) {
    return "status-progress";
  }

  if (
    status === "Unreachable" ||
    status === "Degraded"
  ) {
    return "status-bad";
  }

  if (status === "Pending") {
    return "status-pending";
  }

  return "";
}

export default App;
