import type { ReactNode } from "react";
import { AlertCircle, LoaderCircle } from "lucide-react";

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

interface StateNoticeProps {
  variant: "loading" | "empty" | "error" | "warn";
  icon?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function StateNotice({
  variant,
  icon,
  children,
  action,
  className = "",
}: StateNoticeProps) {
  if (variant === "loading") {
    return (
      <div className={`state-loading ${className}`.trim()} role="status">
        <LoaderCircle {...iconProps} className="spin" />
        <span>{children}</span>
      </div>
    );
  }

  if (variant === "error" || variant === "warn") {
    const tone = variant === "error" ? "state-alert-bad" : "state-alert-warn";
    return (
      <div
        className={`state-alert ${tone} ${className}`.trim()}
        role={variant === "error" ? "alert" : "status"}
      >
        {icon ?? <AlertCircle {...iconProps} />}
        <span>{children}</span>
        {action}
      </div>
    );
  }

  return (
    <div className={`state-empty ${className}`.trim()}>
      {icon}
      <div className="state-empty-body">{children}</div>
      {action}
    </div>
  );
}
