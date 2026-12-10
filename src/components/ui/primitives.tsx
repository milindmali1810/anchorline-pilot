// Shared, server-safe UI primitives (DESIGN.md §5). One panel style, one radius scale, one link look.
import type { ReactNode } from "react";
import { direction, fmtSignedPct, fmtSignedUsd, UNKNOWN } from "../format";
import { StatusIcon, type StatusLevel } from "./icons";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

/** Page section: h2 + optional one-line description, separated from the previous by a hairline. */
export function Section({
  id,
  title,
  description,
  action,
  children,
  className,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const hid = id ? `${id}-h` : undefined;
  return (
    <section id={id} aria-labelledby={hid} className={cx("border-t border-line pt-6 pb-2", className)}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id={hid} className="text-[18px] leading-6 font-semibold">
            {title}
          </h2>
          {description ? <p className="mt-1 max-w-3xl text-ink-2">{description}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A bordered object (chart, table, drawer). Never nested more than two deep. */
export function Panel({
  title,
  meta,
  children,
  className,
  bodyClassName,
  as: As = "div",
}: {
  title?: string;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  as?: "div" | "section" | "article";
}) {
  return (
    <As className={cx("rounded-md border border-line bg-surface", className)}>
      {title ? (
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
          <h3 className="text-[15px] leading-5 font-semibold">{title}</h3>
          {meta ? <div className="text-[12px] leading-4 text-ink-2">{meta}</div> : null}
        </div>
      ) : null}
      <div className={cx("p-4", bodyClassName)}>{children}</div>
    </As>
  );
}

export function PaperTag() {
  return (
    <span className="inline-flex items-center rounded-full border border-brand px-2.5 py-0.5 text-[12px] leading-4 font-semibold tracking-wide text-brand">
      PAPER PORTFOLIO<span className="hidden sm:inline">&nbsp;· simulated money, real prices</span>
    </span>
  );
}

const levelWord: Record<StatusLevel, string> = {
  ok: "OK",
  warning: "Warning",
  serious: "Serious",
  critical: "Critical",
  unknown: "Unknown",
};

/** Status: icon + word, never colour alone. */
export function Status({ level, children, className }: { level: StatusLevel; children?: ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5", className)}>
      <StatusIcon level={level} />
      <span>{children ?? levelWord[level]}</span>
    </span>
  );
}

/** Gain / loss: sign + glyph + word. Text in gain/loss ink; glyph aria-hidden, the word is read out. */
export function Delta({
  abs,
  pct,
  size = "sm",
  showWord = true,
}: {
  abs?: string | null;
  pct?: string | null;
  size?: "sm" | "md";
  showWord?: boolean;
}) {
  const basis = abs ?? pct;
  const dir = direction(basis);
  if (dir === "unknown") return <span className="text-ink-2">{UNKNOWN}</span>;
  const color = dir === "gain" ? "text-gain-ink" : dir === "loss" ? "text-loss-ink" : "text-ink-2";
  const glyph = dir === "gain" ? "▲" : dir === "loss" ? "▼" : "■";
  const word = dir === "gain" ? "Up" : dir === "loss" ? "Down" : "Flat";
  const parts = [abs !== undefined && abs !== null ? fmtSignedUsd(abs) : null, pct !== undefined && pct !== null ? fmtSignedPct(pct) : null].filter(Boolean);
  return (
    <span className={cx("tnum inline-flex items-baseline gap-1 whitespace-nowrap", color, size === "md" ? "text-[14px]" : "text-[12px] leading-4")}>
      <span aria-hidden="true">{glyph}</span>
      {showWord ? <span>{word}</span> : <span className="sr-only">{word}</span>}
      <span>{parts.length === 2 ? `${parts[0]} (${parts[1]})` : parts[0]}</span>
    </span>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-md border border-dashed border-line bg-surface px-4 py-6">
      <p className="font-medium">{title}</p>
      {children ? <div className="mt-1 max-w-2xl text-ink-2">{children}</div> : null}
    </div>
  );
}

export function ErrorNote({ what, children }: { what: string; children?: ReactNode }) {
  return (
    <div role="alert" className="flex gap-2 rounded-md border border-line border-l-4 border-l-critical bg-surface px-4 py-3">
      <StatusIcon level="critical" className="mt-0.5" />
      <div>
        <p className="font-medium">Could not load {what}.</p>
        <p className="text-ink-2">{children ?? "The database did not answer. Nothing below is estimated; reload to try again."}</p>
      </div>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("skeleton", className)} />;
}

/** Busy region at final size (CLS < 0.1). */
export function Busy({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div aria-busy="true" aria-live="polite" className={className}>
      <span className="sr-only">Loading {label}…</span>
      {children}
    </div>
  );
}

export const th = "sticky top-0 bg-surface-2 px-3 py-2 text-left text-[12px] leading-4 font-medium text-ink-2 whitespace-nowrap";
export const thNum = cx(th, "text-right");
export const td = "px-3 py-2 align-top text-[13px] leading-[18px]";
export const tdNum = cx(td, "text-right tnum whitespace-nowrap");
export const trRow = "border-t border-line";

/** Wide table wrapper: horizontal scroll inside, never the page. */
export function TableWrap({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className={cx("overflow-x-auto rounded-md border border-line bg-surface", className)}>
      {children}
    </div>
  );
}

export function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[12px] leading-4">{children}</span>;
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "brand" | "warning" | "critical"; children: ReactNode }) {
  const t =
    tone === "brand"
      ? "border-brand text-brand"
      : tone === "warning"
        ? "border-warning text-ink"
        : tone === "critical"
          ? "border-critical text-ink"
          : "border-line text-ink-2";
  return <span className={cx("inline-flex items-center rounded-sm border px-1.5 py-px text-[12px] leading-4 whitespace-nowrap", t)}>{children}</span>;
}
