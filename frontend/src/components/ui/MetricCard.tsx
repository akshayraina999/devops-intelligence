import type { SemanticTone } from "./StatusBadge";

interface MetricCardProps {
  label: string;
  value: string | number;
  meta: string;
  tone?: Extract<SemanticTone, "ok" | "warn" | "bad" | "neutral">;
  monoMeta?: boolean;
}

export function MetricCard({
  label,
  value,
  meta,
  tone = "neutral",
  monoMeta = false,
}: MetricCardProps) {
  const toneClass =
    tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : tone === "ok" ? "text-ok" : "";

  return (
    <div className="stat">
      <span>{label}</span>
      <strong className={toneClass}>{value}</strong>
      <p className={monoMeta ? "mono" : undefined}>{meta}</p>
    </div>
  );
}
