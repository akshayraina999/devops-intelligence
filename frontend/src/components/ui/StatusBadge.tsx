import type { ReactNode } from "react";

export type SemanticTone = "ok" | "warn" | "bad" | "info" | "neutral";

interface StatusDotProps {
  tone?: SemanticTone;
  label?: string;
}

export function StatusDot({ tone = "neutral", label }: StatusDotProps) {
  return (
    <span
      className={`status-dot ${tone}`}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}

interface StatusBadgeProps {
  tone?: SemanticTone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

export function StatusBadge({
  tone = "neutral",
  dot = false,
  children,
  className = "",
}: StatusBadgeProps) {
  return (
    <span className={`badge badge-${tone} ${className}`.trim()}>
      {dot && <StatusDot tone={tone} />}
      <span>{children}</span>
    </span>
  );
}
