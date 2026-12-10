// Server-side chart panels: build plot points and the equivalent table, hand both to ChartFrame.
import type { EquityPoint } from "@/queries/common";
import type { DailyCost } from "@/queries/calc";
import { fmtBoth, fmtDay, fmtSignedUsd, fmtUsd } from "../format";
import { EmptyState, td, tdNum, th, thNum, trRow } from "../ui/primitives";
import { ChartFrame } from "./ChartFrame";
import { CostBarChart, ValueLineChart } from "./index";

export function ValuePanel({
  title,
  series,
  baseline,
  baselineLabel,
  valueLabel,
  emptyText,
}: {
  title: string;
  series: EquityPoint[];
  baseline: string;
  baselineLabel: string;
  valueLabel: string;
  emptyText: string;
}) {
  if (series.length === 0) {
    return (
      <section aria-label={title} className="rounded-md border border-line bg-surface">
        <div className="border-b border-line px-4 py-3">
          <h3 className="text-[15px] leading-5 font-semibold">{title}</h3>
        </div>
        <div className="flex min-h-[200px] flex-col justify-center gap-3 px-4 py-6 md:min-h-[260px]">
          <div className="relative h-px w-full border-t border-dashed border-baseline">
            <span className="absolute -top-5 left-0 text-[12px] leading-4 text-ink-2">{baselineLabel}</span>
          </div>
          <p className="max-w-xl text-ink-2">{emptyText}</p>
        </div>
      </section>
    );
  }
  const base = Number(baseline);
  const points = series.map((p) => ({ t: new Date(p.t).getTime(), v: Number(p.equity) }));
  const last = series[series.length - 1];
  const diff = Number(last.equity) - base;
  const summary = `${title}: ${series.length} recorded values from ${fmtBoth(series[0].t)} to ${fmtBoth(last.t)}. Latest ${fmtUsd(last.equity)}, ${fmtSignedUsd(diff)} against the ${fmtUsd(baseline)} start.`;
  const table = (
    <table className="w-full border-collapse">
      <caption className="sr-only">{title}</caption>
      <thead>
        <tr>
          <th scope="col" className={th}>Time (IST / ET)</th>
          <th scope="col" className={thNum}>{valueLabel}</th>
          <th scope="col" className={thNum}>vs start</th>
        </tr>
      </thead>
      <tbody>
        {[...series].reverse().map((p) => (
          <tr key={p.t} className={trRow}>
            <td className={td}>{fmtBoth(p.t)}</td>
            <td className={tdNum}>{fmtUsd(p.equity)}</td>
            <td className={tdNum}>{fmtSignedUsd(Number(p.equity) - base)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <ChartFrame
      title={title}
      meta={`Dashed line: ${baselineLabel}`}
      summary={summary}
      height={200}
      chart={<ValueLineChart points={points} baseline={base} baselineLabel={baselineLabel} valueLabel={valueLabel} />}
      table={table}
    />
  );
}

export function CostPanel({ daily }: { daily: (DailyCost & { cumulative: string })[] }) {
  if (daily.length === 0) {
    return (
      <EmptyState title="No running costs recorded yet">
        Each AI call is metered as it happens and non-AI costs are entered per day. The first bars appear once the system runs.
      </EmptyState>
    );
  }
  const bars = daily.map((d) => ({ day: d.day, llm: Number(d.llm), other: Number(d.other), total: Number(d.total), unknown: d.hasUnknown }));
  const last = daily[daily.length - 1];
  const summary = `Daily running cost over ${daily.length} day(s); cumulative known cost ${fmtUsd(last.cumulative)}.`;
  const table = (
    <table className="w-full border-collapse">
      <caption className="sr-only">Daily running cost</caption>
      <thead>
        <tr>
          <th scope="col" className={th}>Day (IST)</th>
          <th scope="col" className={thNum}>LLM (measured)</th>
          <th scope="col" className={thNum}>Other recorded</th>
          <th scope="col" className={thNum}>Day total</th>
          <th scope="col" className={thNum}>Cumulative</th>
          <th scope="col" className={th}>Note</th>
        </tr>
      </thead>
      <tbody>
        {daily.map((d) => (
          <tr key={d.day} className={trRow}>
            <td className={td}>{fmtDay(d.day)}</td>
            <td className={tdNum}>{fmtUsd(d.llm)}</td>
            <td className={tdNum}>{fmtUsd(d.other)}</td>
            <td className={tdNum}>{fmtUsd(d.total)}</td>
            <td className={tdNum}>{fmtUsd(d.cumulative)}</td>
            <td className={td}>{d.hasUnknown ? "Includes an UNKNOWN amount (not counted)" : ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <ChartFrame
      title="Running cost per day, IST"
      meta="Blue: LLM calls (measured). Orange: other recorded costs. Label: day total of known amounts."
      summary={summary}
      height={240}
      chart={<CostBarChart bars={bars} height={240} />}
      table={table}
    />
  );
}
