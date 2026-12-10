"use client";
// Chart container with a "Show as table" toggle (every chart has a table view; dataviz + DESIGN.md §9).
import { useId, useState, type ReactNode } from "react";

export function ChartFrame({
  title,
  meta,
  summary,
  chart,
  table,
  height,
}: {
  title: string; // states what is shown, not a conclusion
  meta?: ReactNode;
  summary: string; // one-sentence aria summary of the chart
  chart: ReactNode;
  table: ReactNode;
  height: number; // reserved chart height in px (no layout shift)
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const id = useId();
  return (
    <section aria-labelledby={`${id}-t`} className="rounded-md border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
        <div className="py-1">
          <h3 id={`${id}-t`} className="text-[15px] leading-5 font-semibold">
            {title}
          </h3>
          {meta ? <div className="text-[12px] leading-4 text-ink-2">{meta}</div> : null}
        </div>
        <button
          type="button"
          onClick={() => setView(view === "chart" ? "table" : "chart")}
          aria-pressed={view === "table"}
          className="no-print min-h-11 rounded-md border border-line px-3 text-[13px] text-brand transition-colors duration-120 ease-out hover:bg-surface-2 active:bg-grid"
        >
          {view === "chart" ? "Show as table" : "Show as chart"}
        </button>
      </div>
      {view === "chart" ? (
        <figure className="m-0 p-2 sm:p-4" role="img" aria-label={summary} style={{ minHeight: height }}>
          {chart}
        </figure>
      ) : (
        <div className="max-h-[420px] overflow-auto p-0">{table}</div>
      )}
      <p className="sr-only">{summary}</p>
    </section>
  );
}
