import type { ReactNode } from "react";
import { AlertCircle, Info, LoaderCircle } from "lucide-react";

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

interface StateNoticeProps {
  variant: "loading" | "empty" | "error" | "warn" | "info";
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

  if (variant === "error" || variant === "warn" || variant === "info") {
    const tone =
      variant === "error"
        ? "state-alert-bad"
        : variant === "warn"
          ? "state-alert-warn"
          : "state-alert-info";
    const defaultIcon =
      variant === "info" ? <Info {...iconProps} /> : <AlertCircle {...iconProps} />;
    return (
      <div
        className={`state-alert ${tone} ${className}`.trim()}
        role={variant === "error" ? "alert" : "status"}
      >
        {icon ?? defaultIcon}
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
