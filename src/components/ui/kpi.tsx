// KPI strip: tiles separated by hairlines (not boxed cards). DESIGN.md §5.
import type { ReactNode } from "react";
import { StatusIcon, type StatusLevel } from "./icons";
import { cx, Skeleton } from "./primitives";

export interface KpiProps {
  label: string;
  value: ReactNode; // already formatted; "Unknown" when missing, never a placeholder 0
  delta?: ReactNode; // <Delta/>
  context?: ReactNode; // "of 20 required", "cap 10%"
  status?: { level: StatusLevel; word: string } | null; // thresholded KPIs
  title?: string; // calculation + source, shown as a tooltip AND in the sr text
}

export function KpiStrip({ children, cols = "lg:grid-cols-4", label }: { children: ReactNode; cols?: string; label: string }) {
  return (
    <section aria-label={label} className="rounded-md border border-line bg-surface">
      <dl className={cx("grid grid-cols-2", cols)}>{children}</dl>
    </section>
  );
}

export function Kpi({ label, value, delta, context, status, title }: KpiProps) {
  return (
    <div className="border-b border-r border-line px-4 py-3" title={title}>
      <dt className="text-[12px] leading-4 font-medium text-ink-2">{label}</dt>
      <dd className="m-0">
        <div className="tnum mt-1 text-[20px] leading-6 font-medium md:text-[24px] md:leading-7">{value}</div>
        {delta ? <div className="mt-1">{delta}</div> : null}
        {status ? (
          <div className="mt-1 inline-flex items-center gap-1 text-[12px] leading-4">
            <StatusIcon level={status.level} />
            <span>{status.word}</span>
          </div>
        ) : null}
        {context ? <div className="mt-1 text-[12px] leading-4 text-ink-2">{context}</div> : null}
        {title ? <span className="sr-only"> ({title})</span> : null}
      </dd>
    </div>
  );
}

export function KpiSkeleton({ count, cols = "lg:grid-cols-4" }: { count: number; cols?: string }) {
  return (
    <div aria-busy="true" className="rounded-md border border-line bg-surface">
      <span className="sr-only">Loading figures…</span>
      <div className={cx("grid grid-cols-2", cols)}>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="border-b border-r border-line px-4 py-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-2 h-7 w-32" />
            <Skeleton className="mt-2 h-4 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}
