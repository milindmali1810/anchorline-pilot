"use client";
// Lazy chart entry points: Recharts loads only in the browser, behind a placeholder of the final size.
import dynamic from "next/dynamic";
import type { CostDay, PnlBar, Pt, Slice } from "./chartsImpl";

const Ph = ({ h }: { h: number }) => (
  <div aria-busy="true" className="skeleton w-full" style={{ height: h }}>
    <span className="sr-only">Loading chart…</span>
  </div>
);

const ValueChartImpl = dynamic(() => import("./chartsImpl").then((m) => m.ValueChartImpl), { ssr: false, loading: () => <Ph h={320} /> });
const DonutImpl = dynamic(() => import("./chartsImpl").then((m) => m.DonutImpl), { ssr: false, loading: () => <Ph h={200} /> });
const PnlBarsImpl = dynamic(() => import("./chartsImpl").then((m) => m.PnlBarsImpl), { ssr: false, loading: () => <Ph h={220} /> });
const CostBarsImpl = dynamic(() => import("./chartsImpl").then((m) => m.CostBarsImpl), { ssr: false, loading: () => <Ph h={220} /> });
const SparkImpl = dynamic(() => import("./chartsImpl").then((m) => m.SparkImpl), { ssr: false, loading: () => <Ph h={28} /> });

export const ValueChart = (p: { points: Pt[]; baseline: number; height?: number; pilotStart?: number }) => <ValueChartImpl {...p} />;
export const Donut = (p: { slices: Slice[]; center: string; centerSub: string; size?: number }) => <DonutImpl {...p} />;
export const PnlBars = (p: { bars: PnlBar[]; height?: number }) => <PnlBarsImpl {...p} />;
export const CostBars = (p: { days: CostDay[]; height?: number }) => <CostBarsImpl {...p} />;
export const Spark = (p: { values: number[]; color?: string; width?: number; height?: number }) => <SparkImpl {...p} />;

export type { CostDay, PnlBar, Pt, Slice };
