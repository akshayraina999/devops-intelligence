import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  LoaderCircle,
  Maximize2,
  Minimize2,
  RefreshCw,
  Square,
  X,
} from "lucide-react";

import {
  streamAiChat,
  type AiSourceReference,
  type StreamAiChatOptions,
} from "../services/aiApi";
import {
  buildCopilotMarkdownComponents,
  copyTextWithFallback,
} from "./MarkdownCodeBlock";
import { StateNotice, StatusBadge } from "./ui";

export type InlineAnalysisRequestOptions = Omit<
  StreamAiChatOptions,
  "signal" | "onMetadata" | "onThinking" | "onChunk" | "onDone"
>;

export interface InlineAnalysisTarget {
  key: string;
  title: string;
  subtitle?: string;
  prompt: string;
  options: InlineAnalysisRequestOptions;
}

interface InlineAiAnalysisProps {
  target: InlineAnalysisTarget;
  onClose: () => void;
  onOpenInCopilot?: () => void;
}

const iconProps = { size: 15, strokeWidth: 1.5 } as const;
const smallIconProps = { size: 13, strokeWidth: 1.5 } as const;

export function InlineAiAnalysis({
  target,
  onClose,
  onOpenInCopilot,
}: InlineAiAnalysisProps) {
  const [content, setContent] = useState("");
  const [thinking, setThinking] = useState("");
  const [intent, setIntent] = useState<string | null>(null);
  const [sources, setSources] = useState<AiSourceReference[]>([]);
  const [steps, setSteps] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [loading, setLoading] = useState(true);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const runAnalysis = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setContent("");
    setThinking("");
    setIntent(null);
    setSources([]);
    setSteps([]);
    setModel("");
    setError("");
    setStopped(false);
    setLoading(true);

    try {
      await streamAiChat(
        [{ role: "user", content: target.prompt }],
        {
          ...target.options,
          signal: controller.signal,
          onMetadata: (meta) => {
            setIntent(meta.intent ?? null);
            setSources(meta.sources ?? []);
            setSteps(meta.investigation_steps ?? []);
          },
          onThinking: (chunk) => {
            if (chunk.model) setModel(chunk.model);
            if (chunk.delta) setThinking((prev) => prev + chunk.delta);
          },
          onChunk: (chunk) => {
            if (chunk.model) setModel(chunk.model);
            if (chunk.delta) setContent((prev) => prev + chunk.delta);
          },
          onDone: (payload) => {
            if (payload.model) setModel(payload.model);
            if (payload.intent) setIntent(payload.intent);
            if (payload.sources?.length) setSources(payload.sources);
            if (payload.investigation_steps?.length) {
              setSteps(payload.investigation_steps);
            }
          },
        },
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setStopped(true);
        return;
      }
      setError(
        err instanceof Error ? err.message : "AI analysis request failed",
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }, [target]);

  useEffect(() => {
    runAnalysis();
    return () => {
      abortRef.current?.abort();
    };
  }, [runAnalysis]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !loading) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 96) {
      el.scrollTop = el.scrollHeight;
    }
  }, [content, thinking, loading]);

  const markdownComponents = useMemo(() => buildCopilotMarkdownComponents(), []);

  async function handleCopy() {
    if (!content) return;
    const ok = await copyTextWithFallback(content);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }

  return (
    <section className="inline-ai-card" aria-label="Inline AI analysis">
      <div className="inline-ai-head">
        <div className="inline-ai-title">
          <Bot {...iconProps} />
          <div>
            <strong>{target.title}</strong>
            {(target.subtitle || model || intent) && (
              <span className="meta mono">
                {[target.subtitle, intent?.replace(/_/g, " "), model]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
          </div>
        </div>

        <div className="inline-ai-actions">
          {loading ? (
            <>
              <StatusBadge tone="warn" dot>
                Analyzing
              </StatusBadge>
              <button
                type="button"
                className="table-action"
                onClick={() => abortRef.current?.abort()}
                title="Stop streaming"
              >
                <Square {...smallIconProps} />
                Stop
              </button>
            </>
          ) : (
            <>
              {stopped && <StatusBadge tone="warn">Stopped</StatusBadge>}
              {content && (
                <button
                  type="button"
                  className="table-action"
                  onClick={handleCopy}
                  title="Copy analysis"
                >
                  {copied ? (
                    <Check {...smallIconProps} />
                  ) : (
                    <Copy {...smallIconProps} />
                  )}
                  {copied ? "Copied" : "Copy"}
                </button>
              )}
              <button
                type="button"
                className="table-action"
                onClick={runAnalysis}
                title="Re-run analysis"
              >
                <RefreshCw {...smallIconProps} />
                Retry
              </button>
              {onOpenInCopilot && (
                <button
                  type="button"
                  className="table-action"
                  onClick={onOpenInCopilot}
                  title="Continue in AI Assistant workspace"
                >
                  <ArrowUpRight {...smallIconProps} />
                  Open in Copilot
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="table-action"
            onClick={() => setExpanded((prev) => !prev)}
            title={expanded ? "Collapse scrollable height" : "Expand response height"}
          >
            {expanded ? (
              <Minimize2 {...smallIconProps} />
            ) : (
              <Maximize2 {...smallIconProps} />
            )}
            {expanded ? "Compact" : "Expand"}
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            aria-label="Close inline AI analysis"
          >
            <X {...iconProps} />
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className={`inline-ai-scroll ${expanded ? "is-expanded" : ""}`}
      >
        {(steps.length > 0 || sources.length > 0) && (
          <details className="copilot-evidence-box" open>
            <summary className="copilot-evidence-summary">
              <CheckCircle2 {...smallIconProps} />
              <span>
                Actual execution results · {steps.length} read-only checks ·{" "}
                {sources.length} sources
              </span>
              <span className="copilot-executed-tag mono">
                Executed (read-only)
              </span>
              <ChevronRight {...smallIconProps} className="thinking-chevron" />
            </summary>
            <div className="copilot-evidence-body">
              {steps.length > 0 && (
                <ol className="investigation-steps-list">
                  {steps.map((step, idx) => (
                    <li key={`${idx}-${step}`}>{step}</li>
                  ))}
                </ol>
              )}
              {sources.length > 0 && (
                <div className="message-sources">
                  {sources.map((src, idx) => (
                    <span
                      key={`${src.kind}-${src.title}-${idx}`}
                      className="label-chip mono"
                      title={src.detail || undefined}
                    >
                      {src.title}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </details>
        )}

        {thinking && (
          <details className="thinking-block" open={loading && !content}>
            <summary className="thinking-summary">
              {loading && !content ? (
                <LoaderCircle {...smallIconProps} className="spin" />
              ) : (
                <ChevronRight {...smallIconProps} className="thinking-chevron" />
              )}
              <span>
                {loading && !content ? "Model reasoning (streaming)" : "Model reasoning"}
              </span>
            </summary>
            <div className="thinking-body">{thinking}</div>
          </details>
        )}

        {error ? (
          <StateNotice
            variant="error"
            action={
              <button
                type="button"
                className="table-action"
                onClick={runAnalysis}
              >
                Retry
              </button>
            }
          >
            {error}
          </StateNotice>
        ) : loading && !content && !thinking ? (
          <div className="thinking-indicator">
            <LoaderCircle {...iconProps} className="spin" />
            <span>
              {steps.length > 0 || sources.length > 0
                ? "Synthesizing explanation from executed read-only checks"
                : "Running read-only backend checks and streaming diagnosis"}
            </span>
          </div>
        ) : (
          <div className="markdown-content inline-ai-body">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={markdownComponents}
            >
              {content}
            </ReactMarkdown>
            {loading && <span className="stream-cursor" aria-hidden="true" />}
          </div>
        )}
      </div>
    </section>
  );
}
