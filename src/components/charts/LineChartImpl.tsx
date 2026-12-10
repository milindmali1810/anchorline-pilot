"use client";
// Single-series value line vs a dashed baseline (equity curve, family share). Loaded lazily (ssr: false).
// dataviz: one y-axis, 2px line in --brand, recessive solid grid, crosshair tooltip, direct end label.
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fmtEt, fmtIst, fmtSignedUsd, fmtUsd } from "../format";

export interface LinePoint {
  t: number; // epoch ms
  v: number; // display-only number (source values are decimal strings)
}

const dayTick = (t: number) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" }).format(new Date(t));

export default function LineChartImpl({
  points,
  baseline,
  baselineLabel,
  valueLabel,
}: {
  points: LinePoint[];
  baseline: number;
  baselineLabel: string;
  valueLabel: string;
}) {
  const vals = points.map((p) => p.v).concat(baseline);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const pad = Math.max((max - min) * 0.15, baseline * 0.002);
  const last = points[points.length - 1];
  return (
    <div className="h-[200px] md:h-[260px]">
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={points} margin={{ top: 16, right: 72, bottom: 4, left: 8 }}>
        <CartesianGrid stroke="var(--grid)" vertical={false} />
        <XAxis
          dataKey="t"
          type="number"
          scale="time"
          domain={["dataMin", "dataMax"]}
          tickFormatter={dayTick}
          tick={{ fill: "var(--ink-2)", fontSize: 12 }}
          stroke="var(--baseline)"
          tickCount={5}
          minTickGap={24}
        />
        <YAxis
          domain={[Math.floor(min - pad), Math.ceil(max + pad)]}
          tickFormatter={(v: number) => fmtUsd(v, 0)}
          tick={{ fill: "var(--ink-2)", fontSize: 12 }}
          stroke="var(--baseline)"
          width={84}
        />
        <ReferenceLine
          y={baseline}
          stroke="var(--baseline)"
          strokeDasharray="4 4"
          label={{ value: baselineLabel, position: "insideTopLeft", fill: "var(--ink-2)", fontSize: 12 }}
        />
        <Tooltip
          cursor={{ stroke: "var(--ink-2)", strokeWidth: 1 }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload as LinePoint;
            const iso = new Date(p.t).toISOString();
            return (
              <div className="rounded-md border border-line bg-surface px-3 py-2 text-[12px] leading-4 shadow-[var(--shadow-overlay)]">
                <div className="tnum">{fmtIst(iso)}</div>
                <div className="tnum text-ink-2">{fmtEt(iso)}</div>
                <div className="tnum mt-1 font-medium">
                  {valueLabel}: {fmtUsd(p.v)}
                </div>
                <div className="tnum text-ink-2">vs start: {fmtSignedUsd(p.v - baseline)}</div>
              </div>
            );
          }}
        />
        <Line
          type="monotone"
          dataKey="v"
          stroke="var(--brand)"
          strokeWidth={2}
          dot={points.length <= 12 ? { r: 4, fill: "var(--brand)", stroke: "var(--surface)", strokeWidth: 2 } : false}
          activeDot={{ r: 5, stroke: "var(--surface)", strokeWidth: 2 }}
          isAnimationActive={false}
          label={(props: { index?: number; x?: number | string; y?: number | string }) =>
            props.index === points.length - 1 && last ? (
              <text key="end" x={Number(props.x) + 8} y={Number(props.y) + 4} fill="var(--ink)" fontSize={12} className="tnum">
                {fmtUsd(last.v, 0)}
              </text>
            ) : (
              <g key={`l${props.index}`} />
            )
          }
        />
      </LineChart>
    </ResponsiveContainer>
    </div>
  );
}
