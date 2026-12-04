import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  History,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Send,
  Square,
  Trash2,
  User,
} from "lucide-react";

import type { AiModelInfo, AiSourceReference } from "../services/aiApi";
import {
  buildCopilotMarkdownComponents,
  copyTextWithFallback,
} from "./MarkdownCodeBlock";
import { StateNotice, StatusBadge, type SemanticTone } from "./ui";

export interface CopilotMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  intent?: string | null;
  sources?: AiSourceReference[];
  investigationSteps?: string[];
  model?: string;
  stopped?: boolean;
}

export interface CopilotSession {
  id: string;
  title: string;
  updatedAt: string;
  context?: string;
  messages: CopilotMessage[];
}

export type CopilotApiStatus = "checking" | "connected" | "disconnected";

interface AiAssistantProps {
  messages: CopilotMessage[];
  input: string;
  onInputChange: (value: string) => void;
  isLoading: boolean;
  streamingMessageId: string | null;
  error: string;
  onClearError: () => void;
  onRetryLast: () => void;
  onSendMessage: (messageText?: string) => void;
  onStopStreaming: () => void;
  onStartNewChat: () => void;
  apiStatus: CopilotApiStatus;
  llmProvider: string;
  modelName: string;
  availableModels: AiModelInfo[];
  modelSwitching: boolean;
  onModelSelect: (nextModel: string) => void;
  onRefreshModels: () => void;
  selectedContext: string;
  sessions: CopilotSession[];
  activeSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onClearSessions?: () => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

const iconProps = { size: 16, strokeWidth: 1.5 } as const;
const smallIconProps = { size: 14, strokeWidth: 1.5 } as const;

const STARTER_PROMPTS = [
  "Why are any pods unhealthy in my cluster?",
  "Give me a live health summary of my Kubernetes cluster",
  "Explain how to troubleshoot CrashLoopBackOff",
  "Explain Terraform state locking",
];

function intentLabel(intent: string): string {
  return intent.replace(/_/g, " ");
}

function intentTone(intent: string): SemanticTone {
  if (intent === "kubernetes_troubleshooting") return "warn";
  if (intent === "observability") return "info";
  if (intent === "iac_or_cicd") return "neutral";
  return "ok";
}

function formatSourceKind(kind: string): string {
  const cleaned = kind.replace(/_/g, " ").trim();
  if (!cleaned) return "Source";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function formatSessionTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "--";
  const now = new Date();
  const sameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();
  const timePart = parsed.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (sameDay) {
    return `Today · ${timePart}`;
  }
  const datePart = parsed.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
  return `${datePart} · ${timePart}`;
}

function getFollowUpSuggestions(
  lastMessage: CopilotMessage | undefined,
  context: string,
): string[] {
  const intent = lastMessage?.intent;
  const content = lastMessage?.content ?? "";
  const sources = lastMessage?.sources ?? [];
  const scope = context ? ` in ${context}` : "";

  const podSource = sources.find((s) => s.kind.includes("pod"));
  const repoSource = sources.find((s) => s.kind.includes("repository"));
  const cicdSource = sources.find(
    (s) => s.kind.includes("cicd") || s.kind.includes("pipeline"),
  );
  const hasCodeBlock = /```/.test(content);

  const dynamic: string[] = [];
  if (podSource?.title) {
    dynamic.push(
      `Inspect warning events and container restarts for ${podSource.title}`,
    );
  }
  if (cicdSource?.title) {
    dynamic.push(
      `Trace failing step and environment assumptions for ${cicdSource.title}`,
    );
  }
  if (repoSource?.title) {
    dynamic.push(
      `Check related Terraform or manifest dependencies near ${repoSource.title}`,
    );
  }
  if (/crashloopbackoff|oomkilled|exit code 137/i.test(content)) {
    dynamic.push("Check memory limits, requests, and OOMKilled termination status");
  }
  if (hasCodeBlock) {
    dynamic.push(
      "Explain potential risks and prerequisites before running suggested commands",
    );
  }

  let fallbacks: string[];
  switch (intent) {
    case "kubernetes_troubleshooting":
      fallbacks = [
        `Show warning events and recent restarts${scope}`,
        "What read-only kubectl commands verify this root cause?",
        "Check resource requests and limits for affected pods",
      ];
      break;
    case "kubernetes_status":
      fallbacks = [
        `Are any workloads degraded or restarting${scope}?`,
        "Summarize node capacity and memory pressure",
        "Check recent warning events across namespaces",
      ];
      break;
    case "iac_or_cicd":
      fallbacks = [
        "Which Kubernetes workloads or manifests match this config?",
        "List safe read-only validation commands before any change",
        "Identify risks or rollback steps for this deployment",
      ];
      break;
    case "observability":
      fallbacks = [
        "Correlate these telemetry findings with pod restarts or events",
        "What Prometheus or Loki queries isolate this further?",
        "Draft a concise incident summary from this evidence",
      ];
      break;
    default:
      fallbacks = [
        `Check live cluster health${scope}`,
        "Which read-only diagnostic commands apply here?",
        "Summarize potential operational risks to verify",
      ];
      break;
  }

  const combined: string[] = [];
  for (const item of [...dynamic, ...fallbacks]) {
    if (!combined.includes(item)) {
      combined.push(item);
    }
    if (combined.length >= 3) break;
  }
  return combined;
}

function explainChatError(rawError: string): {
  title: string;
  hint: string;
} {
  const lower = rawError.toLowerCase();
  if (
    lower.includes("503") ||
    lower.includes("cannot connect") ||
    lower.includes("connection refused")
  ) {
    return {
      title: rawError,
      hint: "Start your configured LLM server (ollama serve or llama-server) and ai-agent, or verify with make precheck",
    };
  }
  if (lower.includes("not found") || lower.includes("not installed")) {
    return {
      title: rawError,
      hint: "Pick an installed local model from the model selector above or pull the configured model",
    };
  }
  if (lower.includes("timed out") || lower.includes("504")) {
    return {
      title: rawError,
      hint: "Request exceeded timeout — narrow the target namespace/pod or select a faster quantized model",
    };
  }
  if (lower.includes("401") || lower.includes("403")) {
    return {
      title: rawError,
      hint: "RBAC authentication is active — verify operator bearer token configuration",
    };
  }
  if (lower.includes("unavailable") || lower.includes("interrupted")) {
    return {
      title: rawError,
      hint: "The SSE stream terminated mid-response — inspect ai-agent logs and retry",
    };
  }
  return {
    title: rawError,
    hint: "Verify local backend connectivity and retry your request",
  };
}

export function AiAssistant({
  messages,
  input,
  onInputChange,
  isLoading,
  streamingMessageId,
  error,
  onClearError,
  onRetryLast,
  onSendMessage,
  onStopStreaming,
  onStartNewChat,
  apiStatus,
  llmProvider,
  modelName,
  availableModels,
  modelSwitching,
  onModelSelect,
  onRefreshModels,
  selectedContext,
  sessions,
  activeSessionId,
  onSelectSession,
  onDeleteSession,
  onClearSessions,
  textareaRef,
}: AiAssistantProps) {
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = chatScrollRef.current;
    if (!container) return;

    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromBottom < 160 || !streamingMessageId) {
      messagesEndRef.current?.scrollIntoView({
        behavior: streamingMessageId ? "auto" : "smooth",
      });
    }
  }, [messages, isLoading, streamingMessageId]);

  const markdownComponents = useMemo(() => buildCopilotMarkdownComponents(), []);

  async function copyAssistantMessage(message: CopilotMessage) {
    if (!message.content) return;
    const ok = await copyTextWithFallback(message.content);
    if (!ok) return;
    setCopiedMessageId(message.id);
    window.setTimeout(() => {
      setCopiedMessageId((current) =>
        current === message.id ? null : current,
      );
    }, 1800);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSendMessage();
  }

  const lastMessage = messages[messages.length - 1];
  const canShowFollowUps =
    !isLoading &&
    messages.length > 0 &&
    lastMessage?.role === "assistant" &&
    Boolean(lastMessage.content);

  const followUps = useMemo(
    () => getFollowUpSuggestions(lastMessage, selectedContext),
    [lastMessage, selectedContext],
  );

  const filteredSessions = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.context && s.context.toLowerCase().includes(q)),
    );
  }, [sessions, historyQuery]);

  const errorDetail = error ? explainChatError(error) : null;
  const providerDisplay = llmProvider === "llamacpp" ? "llama.cpp" : "Ollama";

  return (
    <section className="chat">
      <div className="chat-header">
        <div>
          <h1>AI Assistant</h1>
          <p>
            Read-only SRE investigation copilot
            {selectedContext ? (
              <>
                {" "}
                · scoped to <span className="mono">{selectedContext}</span>
              </>
            ) : null}
          </p>
        </div>

        <div className="chat-header-actions">
          <button
            type="button"
            className={`secondary ${historyOpen ? "is-active" : ""}`}
            onClick={() => setHistoryOpen((open) => !open)}
            aria-expanded={historyOpen}
          >
            <History {...iconProps} />
            History ({sessions.length})
          </button>

          <button
            type="button"
            className="secondary"
            onClick={() => {
              setHistoryOpen(false);
              onStartNewChat();
            }}
          >
            <Plus {...iconProps} />
            New chat
          </button>
        </div>
      </div>

      <div className="model-bar">
        <StatusBadge
          tone={
            apiStatus === "connected"
              ? "ok"
              : apiStatus === "checking"
                ? "warn"
                : "bad"
          }
          dot
        >
          {providerDisplay}
        </StatusBadge>

        {availableModels.length > 0 ? (
          <select
            className="model-select mono"
            aria-label="Select local LLM model"
            value={
              availableModels.some((m) => m.name === modelName)
                ? modelName
                : "__missing__"
            }
            onChange={(e) => onModelSelect(e.target.value)}
            disabled={isLoading || modelSwitching}
          >
            {!availableModels.some((m) => m.name === modelName) && (
              <option value="__missing__" disabled>
                {modelName} (not installed)
              </option>
            )}
            {availableModels.map((item) => {
              const details = [
                item.parameter_size,
                item.quantization_level,
                item.size ? `${(item.size / 1e9).toFixed(1)} GB` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <option key={item.name} value={item.name}>
                  {details ? `${item.name} (${details})` : item.name}
                </option>
              );
            })}
          </select>
        ) : (
          <span className="mono">{modelName}</span>
        )}

        <span className="meta">
          Read-only checks only · commands are never auto-executed
        </span>

        <button
          type="button"
          className="ghost model-refresh-btn"
          onClick={onRefreshModels}
          disabled={modelSwitching}
          title="Refresh locally available models"
        >
          <RefreshCw
            {...smallIconProps}
            className={modelSwitching ? "spin" : undefined}
          />
          Refresh
        </button>
      </div>

      <div className="copilot-contract-bar" aria-label="Response signal distinction">
        <span className="copilot-contract-item">
          <span className="status-dot info" aria-hidden="true" />
          Executed read-only checks
        </span>
        <span className="copilot-contract-item">
          <span className="status-dot neutral" aria-hidden="true" />
          AI explanation
        </span>
        <span className="copilot-contract-item">
          <span className="status-dot ok" aria-hidden="true" />
          Suggested command (not executed)
        </span>
        <span className="copilot-contract-item">
          <span className="status-dot warn" aria-hidden="true" />
          Warnings and risks
        </span>
      </div>

      {historyOpen && (
        <div
          className="copilot-history-panel"
          role="region"
          aria-label="Conversation history"
        >
          <div className="copilot-history-head">
            <span>
              Saved sessions ({sessions.length}) · local browser storage
            </span>
            <div className="copilot-history-controls">
              {onClearSessions && sessions.length > 0 && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    onClearSessions();
                    setHistoryQuery("");
                  }}
                >
                  Clear all
                </button>
              )}
              <button
                type="button"
                className="ghost"
                onClick={() => setHistoryOpen(false)}
              >
                Close
              </button>
            </div>
          </div>

          {sessions.length > 3 && (
            <div className="copilot-history-search">
              <Search {...smallIconProps} />
              <input
                type="text"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="Filter sessions by title or cluster"
                aria-label="Filter saved sessions"
              />
            </div>
          )}

          {filteredSessions.length === 0 ? (
            <p className="meta">
              {sessions.length === 0
                ? "No saved conversations yet"
                : "No sessions match the current filter"}
            </p>
          ) : (
            <div className="copilot-history-list">
              {filteredSessions.map((session) => {
                const isActive = session.id === activeSessionId;
                return (
                  <div
                    key={session.id}
                    className={`copilot-history-item ${isActive ? "active" : ""}`}
                  >
                    <button
                      type="button"
                      className="copilot-history-select"
                      onClick={() => {
                        onSelectSession(session.id);
                        setHistoryOpen(false);
                      }}
                    >
                      <strong className="copilot-history-title">
                        {session.title}
                      </strong>
                      <span className="meta mono tabular">
                        {session.messages.length} msgs
                        {session.context ? ` · ${session.context}` : ""} ·{" "}
                        {formatSessionTimestamp(session.updatedAt)}
                      </span>
                    </button>

                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => onDeleteSession(session.id)}
                      aria-label={`Delete session ${session.title}`}
                      title="Delete session"
                    >
                      <Trash2 {...smallIconProps} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="chat-scroll" ref={chatScrollRef}>
        {messages.length === 0 ? (
          <div className="chat-empty">
            <h2>Investigate cluster, pipeline, or telemetry state</h2>
            <p>
              Questions execute read-only backend checks before inference and
              mark all suggested terminal commands clearly as unexecuted
            </p>

            <div className="suggestion-grid">
              {STARTER_PROMPTS.map((question) => (
                <button
                  type="button"
                  className="suggestion-card"
                  key={question}
                  onClick={() => onSendMessage(question)}
                  disabled={isLoading}
                >
                  {question}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="message-list">
            {messages.map((message) => {
              const isStreamingThis =
                isLoading && streamingMessageId === message.id;
              const isThinkingNow = isStreamingThis && !message.content;
              const hasEvidence =
                (message.investigationSteps?.length ?? 0) > 0 ||
                (message.sources?.length ?? 0) > 0;

              return (
                <div
                  className={`message-row ${message.role}`}
                  key={message.id}
                >
                  <div className="message-avatar">
                    {message.role === "assistant" ? (
                      <Bot {...iconProps} />
                    ) : (
                      <User {...iconProps} />
                    )}
                  </div>

                  <div className="message-content">
                    <div className="message-author">
                      <span>
                        {message.role === "assistant"
                          ? "DevOps Intelligence"
                          : "You"}
                      </span>

                      {message.role === "assistant" && message.intent && (
                        <StatusBadge tone={intentTone(message.intent)} dot>
                          {intentLabel(message.intent)}
                        </StatusBadge>
                      )}

                      {message.role === "assistant" &&
                        (message.model || modelName) && (
                          <span className="meta mono">
                            {message.model || modelName}
                          </span>
                        )}

                      {message.role === "assistant" && message.stopped && (
                        <StatusBadge tone="warn">Stopped</StatusBadge>
                      )}

                      {message.role === "assistant" &&
                        !isStreamingThis &&
                        message.content && (
                          <button
                            type="button"
                            className="message-copy"
                            onClick={() => copyAssistantMessage(message)}
                            aria-label="Copy full response"
                          >
                            {copiedMessageId === message.id ? (
                              <Check {...smallIconProps} />
                            ) : (
                              <Copy {...smallIconProps} />
                            )}
                            {copiedMessageId === message.id ? "Copied" : "Copy"}
                          </button>
                        )}
                    </div>

                    {message.role === "assistant" && hasEvidence && (
                      <details className="copilot-evidence-box" open>
                        <summary className="copilot-evidence-summary">
                          <CheckCircle2 {...smallIconProps} />
                          <span>
                            Actual execution results ·{" "}
                            {message.investigationSteps?.length ?? 0} read-only
                            checks · {message.sources?.length ?? 0} sources
                          </span>
                          <span className="copilot-executed-tag mono">
                            Executed (read-only)
                          </span>
                          <ChevronRight
                            {...smallIconProps}
                            className="thinking-chevron"
                          />
                        </summary>

                        <div className="copilot-evidence-body">
                          {message.investigationSteps &&
                            message.investigationSteps.length > 0 && (
                              <ol className="investigation-steps-list">
                                {message.investigationSteps.map((step, idx) => (
                                  <li key={`${idx}-${step}`}>{step}</li>
                                ))}
                              </ol>
                            )}

                          {message.sources && message.sources.length > 0 && (
                            <div className="message-sources">
                              {message.sources.map((source, idx) => (
                                <span
                                  key={`${source.kind}-${source.title}-${idx}`}
                                  className="label-chip mono"
                                  title={source.detail || undefined}
                                >
                                  <span className="source-kind">
                                    {formatSourceKind(source.kind)}
                                  </span>
                                  {source.title}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </details>
                    )}

                    {message.role === "assistant" && message.thinking && (
                      <details
                        className="thinking-block"
                        open={isThinkingNow}
                      >
                        <summary className="thinking-summary">
                          {isThinkingNow ? (
                            <LoaderCircle
                              {...smallIconProps}
                              className="spin"
                            />
                          ) : (
                            <ChevronRight
                              {...smallIconProps}
                              className="thinking-chevron"
                            />
                          )}
                          <span>
                            {isThinkingNow
                              ? "Model reasoning (streaming)"
                              : "Model reasoning"}
                          </span>
                        </summary>
                        <div className="thinking-body">{message.thinking}</div>
                      </details>
                    )}

                    {isStreamingThis && !message.content && !message.thinking && (
                      <div className="thinking-indicator">
                        <LoaderCircle {...iconProps} className="spin" />
                        <span>
                          Synthesizing explanation with {providerDisplay} (
                          {message.model || modelName})
                        </span>
                      </div>
                    )}

                    <div className="markdown-content">
                      {message.role === "assistant" ? (
                        <>
                          {message.content ? (
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={markdownComponents}
                            >
                              {message.content}
                            </ReactMarkdown>
                          ) : null}
                          {isStreamingThis && message.content && (
                            <span
                              className="stream-cursor"
                              aria-hidden="true"
                            />
                          )}
                        </>
                      ) : (
                        <p>{message.content}</p>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {isLoading &&
              messages[messages.length - 1]?.role !== "assistant" && (
                <div className="message-row assistant">
                  <div className="message-avatar">
                    <Bot {...iconProps} />
                  </div>
                  <div className="message-content">
                    <div className="message-author">
                      <span>DevOps Intelligence</span>
                      <span className="meta mono">{modelName}</span>
                    </div>
                    <div className="thinking-indicator">
                      <LoaderCircle {...iconProps} className="spin" />
                      <span>
                        Running read-only backend checks and connecting to{" "}
                        {providerDisplay} ({modelName})
                      </span>
                    </div>
                  </div>
                </div>
              )}

            {canShowFollowUps && (
              <div className="copilot-followups">
                <span className="meta">Suggested follow-ups</span>
                <div className="copilot-followup-chips">
                  {followUps.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="copilot-followup-btn"
                      onClick={() => onSendMessage(prompt)}
                    >
                      <ArrowRight {...smallIconProps} />
                      <span>{prompt}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {errorDetail && (
        <StateNotice
          variant="error"
          className="copilot-error-notice"
          action={
            <div className="copilot-error-actions">
              {messages.some((m) => m.role === "user") && (
                <button
                  type="button"
                  className="table-action"
                  onClick={onRetryLast}
                  disabled={isLoading}
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                className="ghost"
                onClick={onClearError}
              >
                Dismiss
              </button>
            </div>
          }
        >
          <div className="copilot-error-copy">
            <strong>{errorDetail.title}</strong>
            <span>{errorDetail.hint}</span>
          </div>
        </StateNotice>
      )}

      <form className="chat-composer" onSubmit={handleSubmit}>
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(event) => onInputChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (!isLoading) onSendMessage();
            } else if (event.key === "Escape" && isLoading) {
              event.preventDefault();
              onStopStreaming();
            }
          }}
          placeholder="Ask about pods, workloads, failed pipelines, metrics, or Terraform"
          rows={2}
          disabled={isLoading}
        />

        <div className="composer-footer">
          <span>
            {isLoading
              ? "Esc to stop streaming · Read-only checks active"
              : "Enter to send · Shift + Enter for newline · Read-only cluster checks"}
          </span>

          {isLoading ? (
            <button
              type="button"
              className="secondary"
              onClick={onStopStreaming}
              aria-label="Stop generating"
            >
              <Square {...smallIconProps} />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="primary"
              disabled={!input.trim()}
              aria-label="Send message"
            >
              <Send {...iconProps} />
              Send
            </button>
          )}
        </div>
      </form>

      <p className="chat-disclaimer">
        Explanations and suggested commands come from local inference; suggested
        commands are never executed automatically.
      </p>
    </section>
  );
}
