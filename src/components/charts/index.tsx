"use client";
// Lazy chart entry points: Recharts loads only in the browser, behind a skeleton of the final size.
import dynamic from "next/dynamic";
import type { CostBar } from "./CostChartImpl";
import type { LinePoint } from "./LineChartImpl";

const Placeholder = ({ height }: { height: number }) => (
  <div aria-busy="true" className="skeleton w-full" style={{ height }}>
    <span className="sr-only">Loading chart…</span>
  </div>
);

const LineChartImpl = dynamic(() => import("./LineChartImpl"), { ssr: false, loading: () => <Placeholder height={240} /> });
const CostChartImpl = dynamic(() => import("./CostChartImpl"), { ssr: false, loading: () => <Placeholder height={240} /> });

export function ValueLineChart(props: { points: LinePoint[]; baseline: number; baselineLabel: string; valueLabel: string }) {
  return <LineChartImpl {...props} />;
}

export function CostBarChart(props: { bars: CostBar[]; height: number }) {
  return <CostChartImpl {...props} />;
}

export type { CostBar, LinePoint };
