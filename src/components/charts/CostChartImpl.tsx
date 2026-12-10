"use client";
// Daily running cost: stacked bars (categorical slot 1 = LLM measured, slot 2 = other recorded costs),
// total labelled above each bar, 2px surface gap between segments. Loaded lazily (ssr: false).
import { Bar, BarChart, CartesianGrid, LabelList, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fmtDay, fmtUsd } from "../format";

export interface CostBar {
  day: string;
  llm: number;
  other: number;
  total: number;
  unknown: boolean;
}

export default function CostChartImpl({ bars, height }: { bars: CostBar[]; height: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={bars} margin={{ top: 24, right: 8, bottom: 4, left: 8 }} barCategoryGap="30%">
        <CartesianGrid stroke="var(--grid)" vertical={false} />
        <XAxis dataKey="day" tickFormatter={(d: string) => fmtDay(d).replace(/ \d{4}$/, "")} tick={{ fill: "var(--ink-2)", fontSize: 12 }} stroke="var(--baseline)" />
        <YAxis tickFormatter={(v: number) => fmtUsd(v, 2)} tick={{ fill: "var(--ink-2)", fontSize: 12 }} stroke="var(--baseline)" width={64} />
        <Legend wrapperStyle={{ fontSize: 12, color: "var(--ink-2)" }} />
        <Tooltip
          cursor={{ fill: "var(--surface-2)" }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const b = payload[0].payload as CostBar;
            return (
              <div className="rounded-md border border-line bg-surface px-3 py-2 text-[12px] leading-4 shadow-[var(--shadow-overlay)]">
                <div className="font-medium">{fmtDay(b.day)} (IST)</div>
                <div className="tnum">LLM (measured): {fmtUsd(b.llm, 4)}</div>
                <div className="tnum">Other recorded: {fmtUsd(b.other, 2)}</div>
                <div className="tnum font-medium">Total known: {fmtUsd(b.total, 2)}</div>
                {b.unknown ? <div>Includes a cost marked UNKNOWN (not counted)</div> : null}
              </div>
            );
          }}
        />
        <Bar dataKey="llm" name="LLM (measured)" stackId="c" fill="var(--cat-1)" stroke="var(--surface)" strokeWidth={2} isAnimationActive={false} />
        <Bar dataKey="other" name="Other recorded costs" stackId="c" fill="var(--cat-2)" stroke="var(--surface)" strokeWidth={2} radius={[4, 4, 0, 0]} isAnimationActive={false}>
          <LabelList
            dataKey="total"
            position="top"
            formatter={(v: unknown) => fmtUsd(Number(v), 2)}
            style={{ fill: "var(--ink)", fontSize: 12 }}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
