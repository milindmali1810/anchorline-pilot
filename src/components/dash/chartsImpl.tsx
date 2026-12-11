"use client";
// Recharts implementations (loaded lazily, browser only). Inputs are display numbers derived from
// decimal strings on the server; nothing here is used for calculation.
import { useId, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fmtSignedPct, fmtSignedUsd, fmtUsd } from "../format";

export interface Pt {
  t: number;
  v: number;
}

const istTime = (t: number) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t));
const istDay = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" }).format(new Date(t));
const istHour = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t));

const Tip = ({ children }: { children: React.ReactNode }) => (
  <div className="rounded-[10px] border border-line bg-surface px-3 py-2 text-[13px] leading-5 shadow-[var(--shadow-overlay)]">{children}</div>
);

type Range = "all" | "1d" | "pilot";

export function ValueChartImpl({ points, baseline, height = 280, pilotStart }: { points: Pt[]; baseline: number; height?: number; pilotStart?: number }) {
  const [range, setRange] = useState<Range>("all");
  const fillId = `valueFill-${useId().replace(/:/g, "")}`;
  const shown = useMemo(() => {
    if (!points.length) return points;
    const last = points[points.length - 1].t;
    if (range === "1d") return points.filter((p) => p.t >= last - 86_400_000);
    if (range === "pilot" && pilotStart) return points.filter((p) => p.t >= pilotStart);
    return points;
  }, [points, range, pilotStart]);
  const data = shown.length ? shown : points;
  const last = data[data.length - 1];
  const up = last ? last.v >= baseline : true;
  const color = up ? "var(--gain)" : "var(--loss)";
  const vals = data.map((p) => p.v).concat(baseline);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const pad = Math.max((max - min) * 0.2, baseline * 0.001);
  const spanDays = data.length > 1 ? (data[data.length - 1].t - data[0].t) / 86_400_000 : 0;
  // One tick per IST calendar day (midday) when the range spans days; automatic hourly ticks otherwise.
  const dayTicks = useMemo(() => {
    if (spanDays < 1.5 || !data.length) return undefined;
    const out: number[] = [];
    const IST_MS = 330 * 60_000;
    let d = Math.floor((data[0].t + IST_MS) / 86_400_000) * 86_400_000 - IST_MS + 12 * 3_600_000;
    while (d <= data[data.length - 1].t) {
      if (d >= data[0].t) out.push(d);
      d += 86_400_000;
    }
    return out;
  }, [data, spanDays]);
  const ranges: { id: Range; label: string }[] = [
    { id: "1d", label: "24 h" },
    ...(pilotStart && points.some((p) => p.t >= pilotStart) ? [{ id: "pilot" as Range, label: "Pilot week" }] : []),
    { id: "all", label: "All" },
  ];
  return (
    <div>
      <div className="mb-2 flex justify-end gap-1" role="group" aria-label="Chart time range">
        {ranges.map((r) => (
          <button
            key={r.id}
            type="button"
            aria-pressed={range === r.id}
            onClick={() => setRange(r.id)}
            className={
              "min-h-8 cursor-pointer rounded-full px-3 text-[13px] font-semibold " +
              (range === r.id ? "chip-on" : "text-ink-2 hover:bg-surface-2 hover:text-ink")
            }
          >
            {r.label}
          </button>
        ))}
      </div>
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.32} />
                <stop offset="100%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="2 4" vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              tickFormatter={spanDays < 1.5 ? istHour : istDay}
              ticks={dayTicks}
              tick={{ fill: "var(--ink-3)", fontSize: 11 }}
              stroke="var(--border)"
              tickCount={6}
              minTickGap={28}
            />
            <YAxis
              domain={[Math.floor(min - pad), Math.ceil(max + pad)]}
              tickFormatter={(v: number) => fmtUsd(v, 0)}
              tick={{ fill: "var(--ink-3)", fontSize: 11 }}
              stroke="transparent"
              width={78}
            />
            <ReferenceLine
              y={baseline}
              stroke="var(--baseline)"
              strokeDasharray="5 5"
              label={{ value: `Start ${fmtUsd(baseline, 0)}`, position: "insideBottomLeft", fill: "var(--ink-2)", fontSize: 12 }}
            />
            <Tooltip
              cursor={{ stroke: "var(--ink-3)", strokeWidth: 1, strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0].payload as Pt;
                const diff = p.v - baseline;
                return (
                  <Tip>
                    <div className="text-ink-2">{istTime(p.t)} IST</div>
                    <div className="tnum text-[15px] font-semibold">{fmtUsd(p.v)}</div>
                    <div className={"tnum font-semibold " + (diff > 0 ? "text-gain-ink" : diff < 0 ? "text-loss-ink" : "text-ink-2")}>
                      {fmtSignedUsd(diff)} ({fmtSignedPct((diff / baseline) * 100)}) vs start
                    </div>
                  </Tip>
                );
              }}
            />
            <Area
              type="linear"
              dataKey="v"
              stroke={color}
              strokeWidth={2}
              fill={`url(#${fillId})`}
              // Hollow markers on each reading when there are few enough to read.
              dot={data.length <= 48 ? { r: 3.5, stroke: color, strokeWidth: 1.5, fill: "var(--page)" } : false}
              activeDot={{ r: 5, stroke: color, strokeWidth: 2, fill: "var(--page)" }}
              isAnimationActive animationDuration={1100}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export interface Slice {
  name: string;
  value: number;
  color: string;
  sub?: string;
}

export function DonutImpl({ slices, center, centerSub, size = 200 }: { slices: Slice[]; center: string; centerSub: string; size?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = slices.reduce((s, x) => s + x.value, 0);
  const h = hover !== null ? slices[hover] : null;
  return (
    <div className="relative mx-auto" style={{ width: size, height: size }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={slices}
            dataKey="value"
            nameKey="name"
            innerRadius="80%"
            outerRadius="100%"
            paddingAngle={slices.length > 1 ? 1.5 : 0}
            stroke="none"
            isAnimationActive animationDuration={900}
            onMouseEnter={(_, i) => setHover(i)}
            onMouseLeave={() => setHover(null)}
          >
            {slices.map((s, i) => (
              <Cell key={s.name} fill={s.color} opacity={hover === null || hover === i ? 1 : 0.45} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
        <div>
          <div className="tnum text-[20px] leading-6 font-semibold">{h ? `${((h.value / total) * 100).toFixed(1)}%` : center}</div>
          <div className="text-[12px] leading-4 text-ink-2">{h ? h.name : centerSub}</div>
        </div>
      </div>
    </div>
  );
}

export interface PnlBar {
  label: string;
  value: number;
  sub: string;
}

export function PnlBarsImpl({ bars, height = 220 }: { bars: PnlBar[]; height?: number }) {
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={bars} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="2 4" vertical={false} />
          <XAxis dataKey="label" tick={{ fill: "var(--ink-3)", fontSize: 11 }} stroke="var(--border)" interval={0} />
          <YAxis tickFormatter={(v: number) => fmtUsd(v, 0)} tick={{ fill: "var(--ink-3)", fontSize: 11 }} stroke="transparent" width={64} />
          <ReferenceLine y={0} stroke="var(--baseline)" />
          <Tooltip
            cursor={{ fill: "var(--surface-2)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const b = payload[0].payload as PnlBar;
              return (
                <Tip>
                  <div className="font-semibold">{b.label}</div>
                  <div className={"tnum font-semibold " + (b.value >= 0 ? "text-gain-ink" : "text-loss-ink")}>{fmtSignedUsd(b.value)}</div>
                  <div className="text-ink-2">{b.sub}</div>
                </Tip>
              );
            }}
          />
          <Bar dataKey="value" radius={[6, 6, 6, 6]} isAnimationActive animationDuration={800} maxBarSize={44}>
            {bars.map((b) => (
              <Cell key={b.label + b.sub} fill={b.value >= 0 ? "var(--gain)" : "var(--loss)"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface CostDay {
  day: string;
  ai: number;
  other: number;
  unknown: boolean;
}

export function CostBarsImpl({ days, height = 220 }: { days: CostDay[]; height?: number }) {
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="2 4" vertical={false} />
          <XAxis dataKey="day" tick={{ fill: "var(--ink-3)", fontSize: 11 }} stroke="var(--border)" />
          <YAxis tickFormatter={(v: number) => `$${v.toFixed(2)}`} tick={{ fill: "var(--ink-3)", fontSize: 11 }} stroke="transparent" width={56} />
          <Tooltip
            cursor={{ fill: "var(--surface-2)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const d = payload[0].payload as CostDay;
              return (
                <Tip>
                  <div className="font-semibold">{d.day}</div>
                  <div className="tnum">AI model: ${d.ai.toFixed(4)}</div>
                  <div className="tnum">Hosting & data: ${d.other.toFixed(2)}</div>
                  <div className="tnum font-semibold">Total: ${(d.ai + d.other).toFixed(4)}</div>
                  {d.unknown ? <div className="text-warn-ink">Some costs not yet known</div> : null}
                </Tip>
              );
            }}
          />
          <Bar dataKey="other" stackId="c" fill="var(--cat-3)" isAnimationActive animationDuration={800} maxBarSize={44} name="Hosting & data" />
          <Bar dataKey="ai" stackId="c" fill="var(--cat-1)" radius={[6, 6, 0, 0]} isAnimationActive animationDuration={800} maxBarSize={44} name="AI model" />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function SparkImpl({ values, color = "var(--brand)", width = 96, height = 28 }: { values: number[]; color?: string; width?: number; height?: number }) {
  const data = values.map((v, i) => ({ i, v }));
  return (
    <div style={{ width, height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 2, right: 2, bottom: 2, left: 2 }}>
          <YAxis hide domain={["dataMin", "dataMax"]} />
          <Line type="monotone" dataKey="v" stroke={color} strokeWidth={1.75} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
