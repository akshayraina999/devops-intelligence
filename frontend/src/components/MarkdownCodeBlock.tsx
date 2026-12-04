import { isValidElement, useState, type ReactNode } from "react";
import type { Components } from "react-markdown";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  FileText,
  Info,
  ShieldAlert,
  Terminal,
} from "lucide-react";

const iconProps = { size: 14, strokeWidth: 1.5 } as const;

const TERMINAL_LANGS = new Set([
  "bash",
  "sh",
  "zsh",
  "shell",
  "console",
  "cli",
  "cmd",
  "powershell",
]);

const OUTPUT_LANGS = new Set([
  "log",
  "logs",
  "output",
  "stdout",
  "stderr",
  "text",
  "txt",
  "plaintext",
]);

const DIFF_LANGS = new Set(["diff", "patch"]);

const MUTATING_COMMAND_RE =
  /\b(kubectl\s+(delete|apply|patch|replace|scale|rollout\s+(?:restart|undo)|drain|cordon|uncordon|taint|edit|exec|create|label|annotate)|helm\s+(install|upgrade|uninstall|rollback|delete)|terraform\s+(apply|destroy|import|taint|untaint)|docker\s+(rm|rmi|stop|kill|system\s+prune|restart)|systemctl\s+(restart|stop|start|disable|enable)|rm\s+-rf|--force|--no-preserve-root)\b/i;

const READONLY_COMMAND_RE =
  /^\s*(?:\$\s*)?(?:kubectl\s+(?:get|describe|logs|top|events|cluster-info|version|api-resources|explain|config\s+(?:view|get-contexts|current-context))|helm\s+(?:list|status|get|history|show|lint)|terraform\s+(?:plan|show|validate|state\s+list|output|providers)|git\s+(?:status|log|diff|show|branch)|docker\s+(?:ps|logs|inspect|images|stats)|curl\s+(?:-I|--head|-sS)|journalctl|uptime|df|free|ss|lsof|nslookup|dig)\b/;

const TERMINAL_FIRST_WORD_RE =
  /^\s*(?:\$\s*)?(kubectl|helm|terraform|docker|make|curl|git|gh|glab|ollama|llama-server|systemctl|journalctl|minikube|k9s|stern|crictl|etcdctl|python3?|uvicorn|go|npm|ls|cat|grep|dig|nslookup|ss|lsof|df|free|export)\b/;

interface SyntaxToken {
  text: string;
  kind: "plain" | "keyword" | "flag" | "string" | "comment" | "number" | "key";
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback.
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function flattenReactText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(flattenReactText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return flattenReactText(node.props.children);
  }
  return "";
}

function tokenizeLine(
  line: string,
  lang: string,
  isTerminal: boolean,
): SyntaxToken[] {
  const trimmed = line.trim();
  if (!trimmed) return [{ text: line, kind: "plain" }];

  if (trimmed.startsWith("#") || trimmed.startsWith("//")) {
    return [{ text: line, kind: "comment" }];
  }

  let codePart = line;
  let commentPart = "";
  const hashCommentIdx = line.search(/\s+#\s/);
  if (
    hashCommentIdx !== -1 &&
    (isTerminal ||
      ["yaml", "yml", "py", "python", "hcl", "tf", "toml"].includes(lang))
  ) {
    codePart = line.slice(0, hashCommentIdx);
    commentPart = line.slice(hashCommentIdx);
  }

  const tokens: SyntaxToken[] = [];

  if (["yaml", "yml"].includes(lang) && !isTerminal) {
    const keyMatch = codePart.match(
      /^(\s*-?\s*)([A-Za-z0-9_.-]+)(:)(\s*)(.*)$/,
    );
    if (keyMatch) {
      const [, indent, key, colon, space, rest] = keyMatch;
      if (indent) tokens.push({ text: indent, kind: "plain" });
      tokens.push({ text: key, kind: "key" });
      tokens.push({ text: colon + space, kind: "plain" });
      if (rest) {
        tokens.push({
          text: rest,
          kind: /^(true|false|null|~)$/i.test(rest.trim())
            ? "keyword"
            : /^\d+(\.\d+)?$/.test(rest.trim())
              ? "number"
              : "string",
        });
      }
      if (commentPart) tokens.push({ text: commentPart, kind: "comment" });
      return tokens;
    }
  }

  const tokenRegex = isTerminal
    ? /("[^"]*"|'[^']*'|`[^`]*`|--?[A-Za-z0-9_-]+(?:=[^\s]+)?|\b(?:kubectl|helm|terraform|docker|minikube|ollama|llama-server|curl|git|gh|glab|make|grep|awk|sed|cat|echo|export|sudo|stern|crictl|systemctl|journalctl)\b|\b\d+\b)/g
    : /("[^"]*"|'[^']*'|`[^`]*`|\b(?:true|false|null|None|True|False|def|class|async|await|return|import|from|export|const|let|var|func|package|if|else|for|in|SELECT|FROM|WHERE|AND|OR|resource|module|variable|provider|output|data|locals)\b|\b\d+(?:\.\d+)?\b)/g;

  let lastIndex = 0;
  for (const match of codePart.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      tokens.push({ text: codePart.slice(lastIndex, idx), kind: "plain" });
    }
    const text = match[0];
    let kind: SyntaxToken["kind"] = "keyword";
    if (text.startsWith('"') || text.startsWith("'") || text.startsWith("`")) {
      kind = "string";
    } else if (text.startsWith("-")) {
      kind = "flag";
    } else if (/^\d/.test(text)) {
      kind = "number";
    }
    tokens.push({ text, kind });
    lastIndex = idx + text.length;
  }

  if (lastIndex < codePart.length) {
    tokens.push({ text: codePart.slice(lastIndex), kind: "plain" });
  }
  if (commentPart) {
    tokens.push({ text: commentPart, kind: "comment" });
  }
  return tokens;
}

function stripLeadingPrompts(raw: string): string {
  return raw
    .split("\n")
    .map((line) => line.replace(/^\$\s+/, ""))
    .join("\n")
    .trimEnd();
}

export function extractLanguageFromClassName(className?: string): string {
  if (!className) return "";
  const match = className.match(/language-([A-Za-z0-9_+-]+)/);
  return match ? match[1].toLowerCase() : "";
}

function areAllCommandsReadOnly(cleanCode: string): boolean {
  const nonEmptyLines = cleanCode
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (nonEmptyLines.length === 0) return false;
  return nonEmptyLines.every((line) => READONLY_COMMAND_RE.test(line));
}

export function MarkdownCodeBlock({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const [copied, setCopied] = useState(false);

  const normalizedLang = language.toLowerCase();
  const cleanCode = code.replace(/\n$/, "");
  const isOutputBlock = OUTPUT_LANGS.has(normalizedLang);
  const isDiffBlock = DIFF_LANGS.has(normalizedLang);

  const looksLikeTerminal =
    !isOutputBlock &&
    !isDiffBlock &&
    (TERMINAL_LANGS.has(normalizedLang) ||
      (!normalizedLang &&
        cleanCode
          .split("\n")
          .some((line) => TERMINAL_FIRST_WORD_RE.test(line))));

  const hasMutatingCommand =
    looksLikeTerminal && MUTATING_COMMAND_RE.test(cleanCode);
  const isPureReadOnlyCommand =
    looksLikeTerminal && !hasMutatingCommand && areAllCommandsReadOnly(cleanCode);

  const copyPayload = looksLikeTerminal
    ? stripLeadingPrompts(cleanCode)
    : cleanCode;

  async function handleCopy() {
    const ok = await copyTextWithFallback(copyPayload);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }

  const lines = cleanCode.split("\n");

  const cardClass = [
    "copilot-code-card",
    looksLikeTerminal ? "is-terminal" : "",
    hasMutatingCommand ? "is-mutating" : "",
    isOutputBlock ? "is-output" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cardClass}>
      <div className="copilot-code-head">
        <div className="copilot-code-meta">
          {looksLikeTerminal ? (
            <>
              <Terminal {...iconProps} />
              <span className="mono">{normalizedLang || "shell"}</span>
              <span className="copilot-exec-tag mono">
                Suggested · Not executed
              </span>
              {hasMutatingCommand ? (
                <span
                  className="copilot-risk-tag mono"
                  title="Contains mutating or destructive flags — verify impact before executing manually"
                >
                  <AlertTriangle {...iconProps} />
                  Mutating · Verify impact
                </span>
              ) : isPureReadOnlyCommand ? (
                <span className="copilot-safe-tag mono">
                  <CheckCircle2 {...iconProps} />
                  Read-only check
                </span>
              ) : null}
            </>
          ) : isOutputBlock ? (
            <>
              <FileText {...iconProps} />
              <span className="mono">{normalizedLang || "output"}</span>
              <span className="copilot-exec-tag mono">Log / output sample</span>
            </>
          ) : isDiffBlock ? (
            <>
              <FileCode2 {...iconProps} />
              <span className="mono">diff</span>
              <span className="copilot-exec-tag mono">
                Suggested · Not applied
              </span>
            </>
          ) : (
            <>
              <FileCode2 {...iconProps} />
              <span className="mono">{normalizedLang || "code"}</span>
            </>
          )}
        </div>

        <button
          type="button"
          className={`copilot-copy-btn ${copied ? "is-copied" : ""}`}
          onClick={handleCopy}
          aria-label={looksLikeTerminal ? "Copy command" : "Copy snippet"}
        >
          {copied ? <Check {...iconProps} /> : <Copy {...iconProps} />}
          <span>
            {copied
              ? "Copied"
              : looksLikeTerminal
                ? "Copy command"
                : isOutputBlock
                  ? "Copy output"
                  : "Copy"}
          </span>
        </button>
      </div>

      <pre className="copilot-code-pre mono">
        <code>
          {lines.map((line, lineIdx) => {
            const tokens = tokenizeLine(line, normalizedLang, looksLikeTerminal);
            const showPrompt =
              looksLikeTerminal &&
              line.trim().length > 0 &&
              !line.trimStart().startsWith("#") &&
              !line.trimStart().startsWith("$");
            return (
              <span key={lineIdx} className="code-line">
                {showPrompt && (
                  <span className="cmd-prompt" aria-hidden="true">
                    ${" "}
                  </span>
                )}
                {tokens.map((tok, tokIdx) =>
                  tok.kind === "plain" ? (
                    <span key={tokIdx}>{tok.text}</span>
                  ) : (
                    <span key={tokIdx} className={`tok-${tok.kind}`}>
                      {tok.text}
                    </span>
                  ),
                )}
                {lineIdx < lines.length - 1 ? "\n" : ""}
              </span>
            );
          })}
        </code>
      </pre>
    </div>
  );
}

export function CopilotBlockquote({ children }: { children?: ReactNode }) {
  const plain = flattenReactText(children).trim();
  const isWarning =
    /^(warning|caution|risk|potential risk|danger|critical|important|unverified)\b[:\s-]?/i.test(
      plain,
    );
  const isNote = /^(note|tip|info|observed|verified|execution result)\b[:\s-]?/i.test(
    plain,
  );

  if (isWarning) {
    return (
      <blockquote className="copilot-callout warn">
        <div className="copilot-callout-icon">
          <AlertTriangle {...iconProps} />
        </div>
        <div className="copilot-callout-body">{children}</div>
      </blockquote>
    );
  }

  if (isNote) {
    return (
      <blockquote className="copilot-callout info">
        <div className="copilot-callout-icon">
          <Info {...iconProps} />
        </div>
        <div className="copilot-callout-body">{children}</div>
      </blockquote>
    );
  }

  return <blockquote>{children}</blockquote>;
}

function classifySectionHeading(
  text: string,
): "evidence" | "warning" | "command" | "explanation" | null {
  const normalized = text.toLowerCase().trim();
  if (
    /\b(observed evidence|execution results?|live context|telemetry|logs?)\b/.test(
      normalized,
    )
  ) {
    return "evidence";
  }
  if (/\b(warnings?|risks?|caveats?|caution|unverified)\b/.test(normalized)) {
    return "warning";
  }
  if (
    /\b(suggested commands?|recommended commands?|verification commands?|recommended actions?|next steps?)\b/.test(
      normalized,
    )
  ) {
    return "command";
  }
  if (/\b(root cause|diagnosis|explanation|summary|analysis)\b/.test(normalized)) {
    return "explanation";
  }
  return null;
}

export function buildCopilotMarkdownComponents(): Components {
  return {
    pre({ children }) {
      if (
        isValidElement<{ className?: string; children?: ReactNode }>(children)
      ) {
        const lang = extractLanguageFromClassName(children.props.className);
        const rawCode = flattenReactText(children.props.children);
        return <MarkdownCodeBlock code={rawCode} language={lang} />;
      }
      return <pre>{children}</pre>;
    },
    blockquote({ children }) {
      return <CopilotBlockquote>{children}</CopilotBlockquote>;
    },
    h2({ children }) {
      const kind = classifySectionHeading(flattenReactText(children));
      return (
        <h2 className={kind ? `copilot-section-heading is-${kind}` : undefined}>
          {kind && <span className={`section-marker is-${kind}`} aria-hidden="true" />}
          <span>{children}</span>
        </h2>
      );
    },
    h3({ children }) {
      const kind = classifySectionHeading(flattenReactText(children));
      return (
        <h3 className={kind ? `copilot-section-heading is-${kind}` : undefined}>
          {kind && <span className={`section-marker is-${kind}`} aria-hidden="true" />}
          <span>{children}</span>
        </h3>
      );
    },
    p({ children }) {
      const plain = flattenReactText(children).trim();
      if (/^(?:warning|caution|potential risks?|risks?|danger)\s*:/i.test(plain)) {
        return (
          <div className="copilot-callout warn">
            <div className="copilot-callout-icon">
              <ShieldAlert {...iconProps} />
            </div>
            <div className="copilot-callout-body">
              <p>{children}</p>
            </div>
          </div>
        );
      }
      if (/^(?:execution result|observed evidence|verified)\s*:/i.test(plain)) {
        return (
          <div className="copilot-callout info">
            <div className="copilot-callout-icon">
              <CheckCircle2 {...iconProps} />
            </div>
            <div className="copilot-callout-body">
              <p>{children}</p>
            </div>
          </div>
        );
      }
      return <p>{children}</p>;
    },
  };
}
