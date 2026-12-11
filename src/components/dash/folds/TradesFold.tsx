// Fold 2 (Karthik): every trade and its reason. Rows open the full trade story.
import { connection } from "next/server";
import type { ReactNode } from "react";
import { getLedger } from "@/queries/trades";
import { tradeStats } from "@/queries/dashboard";
import { IconCoins, IconScale, IconTarget, IconTrophy } from "../icons";
import { load } from "../load";
import { CountUp, Reveal } from "../motion";
import { TradesTable } from "../TradesTable";
import { CornerIcon, Delta, ErrorCard, PanelTitle } from "../ui";
import { Fold } from "./Fold";

export async function TradesFold() {
  await connection();
  const r = await load(getLedger);
  if (!r.ok) return <ErrorCard what="the trade log" />;
  const rows = r.data;
  const s = tradeStats(rows);
  const chips: { label: string; value: ReactNode; sub: string; icon: ReactNode }[] = [
    { label: "Bought", value: <CountUp to={s.total} final={String(s.total)} />, sub: `${s.open} still held`, icon: <IconTarget size={18} /> },
    { label: "Sold", value: <CountUp to={s.closed} final={String(s.closed)} />, sub: s.closed ? `${s.wins} made money` : "none yet", icon: <IconTrophy size={18} /> },
    { label: "Profit locked in", value: <Delta abs={s.realized} size="lg" />, sub: "from sales", icon: <IconCoins size={18} /> },
    { label: "Skipped", value: <CountUp to={s.skipped} final={String(s.skipped)} />, sub: "turned down by the rules", icon: <IconScale size={18} /> },
  ];
  return (
    <Fold id="trades" who="For Karthik · investment head" title="Every trade, and why it happened" sub="Click any row to see the news behind it, what the AI concluded, the safety checks and the result.">
      <div className="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {chips.map((c, i) => (
          <Reveal key={c.label} delay={i * 70} className="card px-4 pt-5 pb-4">
            <PanelTitle className="text-[11px]">{c.label}</PanelTitle>
            <p className="tnum mt-3 text-[26px] leading-8 font-semibold">{c.value}</p>
            <p className="pr-12 text-[12px] text-ink-3">{c.sub}</p>
            <CornerIcon>{c.icon}</CornerIcon>
          </Reveal>
        ))}
      </div>
      <Reveal delay={120} className="card pt-6">
        <div className="px-5 pb-3">
          <PanelTitle>Trade log</PanelTitle>
        </div>
        <TradesTable rows={rows} limit={6} />
      </Reveal>
    </Fold>
  );
}
