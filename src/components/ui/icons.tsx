// Inline stroke icons (1.5px, Lucide geometry) — no icon dependency. Always decorative: aria-hidden,
// the adjacent word carries the meaning (DESIGN.md: never colour or icon alone).
import type { SVGProps } from "react";

export type StatusLevel = "ok" | "warning" | "serious" | "critical" | "unknown";

function Svg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    />
  );
}

export function StatusIcon({ level, className }: { level: StatusLevel; className?: string }) {
  const color =
    level === "ok"
      ? "text-ok"
      : level === "warning"
        ? "text-warning"
        : level === "serious"
          ? "text-serious"
          : level === "critical"
            ? "text-critical"
            : "text-ink-2";
  const cls = `${color} shrink-0 ${className ?? ""}`;
  if (level === "ok")
    return (
      <Svg className={cls}>
        <circle cx="12" cy="12" r="10" />
        <path d="m9 12 2 2 4-4" />
      </Svg>
    );
  if (level === "warning")
    return (
      <Svg className={cls}>
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </Svg>
    );
  if (level === "serious" || level === "critical")
    return (
      <Svg className={cls}>
        <path d="M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z" />
        <path d="M12 8v4" />
        <path d="M12 16h.01" />
      </Svg>
    );
  return (
    <Svg className={cls}>
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </Svg>
  );
}

export function ExternalIcon({ className }: { className?: string }) {
  return (
    <Svg width={14} height={14} className={className}>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </Svg>
  );
}

export function CloseIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Svg>
  );
}
