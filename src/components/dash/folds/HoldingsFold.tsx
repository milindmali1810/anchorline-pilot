// Fold 3: what the portfolio owns right now, and when each stock will be sold.
import Link from "next/link";
import { connection } from "next/server";
import { D } from "@/lib/money";
import { activePolicy } from "@/queries/common";
import { getKarthikOverview } from "@/queries/overview";
import { getLedger } from "@/queries/trades";
import { fmtNum, fmtPct, fmtUsd } from "../../format";
import { Donut } from "../charts";
import { IconBriefcase, IconClock, IconPie } from "../icons";
import { load, num } from "../load";
import { InView, Reveal } from "../motion";
import { CornerIcon, Delta, Empty, ErrorCard, PanelTitle, Pill, Ticker, cx } from "../ui";
import { Fold } from "./Fold";

const PALETTE = ["var(--cat-1)", "var(--cat-2)", "var(--cat-3)", "var(--cat-4)", "var(--cat-5)", "var(--cat-6)"];

export async function HoldingsFold() {
  await connection();
  const [k, l, p] = await Promise.all([load(getKarthikOverview), load(getLedger), load(activePolicy)]);
  if (!k.ok) return <ErrorCard what="the holdings" />;
  const ov = k.data;
  const params = p.ok && p.data ? p.data.params : null;
  const stopPct = typeof params?.stop_loss_pct === "number" ? params.stop_loss_pct : null;
  const tpPct = typeof params?.take_profit_pct === "number" ? params.take_profit_pct : null;
  const current = new Map((l.ok ? l.data : []).filter((x) => x.status === "open").map((x) => [x.id, x.exitOrCurrent]));

  // Broker figures only (cash + each position's market value), so the slices add up to the account.
  const slices = [
    { name: "Cash", value: num(ov.cash), color: "var(--baseline)" },
    ...ov.open.filter((h) => h.marketValue !== null).map((h, i) => ({ name: h.symbol, value: num(h.marketValue), color: PALETTE[i % PALETTE.length] })),
  ].filter((s) => s.value > 0);
  const total = slices.reduce((s, x) => s + x.value, 0);
  const unpriced = ov.open.filter((h) => h.marketValue === null).length;

  return (
    <Fold id="holdings" who="For Karthik and Mr Anand" title="What we own right now" sub="Each stock has an automatic sell for losses and for profits, and must be sold within 3 trading days.">
      <div className="grid gap-5 lg:grid-cols-12">
        <Reveal className="card p-5 pt-6 pb-16 lg:col-span-4">
          <PanelTitle>Where the money is</PanelTitle>
          <p className="mt-1 text-center text-[12px] text-ink-3">Cash versus stocks, from the broker</p>
          {slices.length ? (
            <>
              <InView height={200}>
                <Donut slices={slices} center={fmtUsd(String(total), 0)} centerSub="total" size={180} />
              </InView>
              <ul className="mt-3 space-y-1.5">
                {slices.map((s) => (
                  <li key={s.name} className="flex items-center gap-2 text-[14px]">
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden="true" />
                    <span className="font-medium">{s.name}</span>
                    <span className="tnum ml-auto font-semibold">{total ? `${((s.value / total) * 100).toFixed(1)}%` : "—"}</span>
                  </li>
                ))}
              </ul>
              {unpriced ? (
                <p className="mt-3 text-[12px] leading-4 text-ink-2">
                  {unpriced} holding{unpriced === 1 ? " has" : "s have"} no broker value yet, so {unpriced === 1 ? "it is" : "they are"} not in this chart.
                </p>
              ) : null}
            </>
          ) : (
            <p className="py-10 text-center text-ink-2">No values recorded yet.</p>
          )}
          <CornerIcon>
            <IconPie size={18} />
          </CornerIcon>
        </Reveal>

        <div className="lg:col-span-8">
          {ov.open.length === 0 ? (
            <Reveal className="card h-full">
              <Empty icon={<IconBriefcase />} title="Nothing held right now">
                All money is in cash. When the system buys, each stock appears here with its safety levels and its sell-by time.
              </Empty>
            </Reveal>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2">
              {ov.open.map((h, i) => {
                const entry = h.entryAvgPrice ? num(h.entryAvgPrice) : null;
                const now = current.get(h.id) ? num(current.get(h.id)) : null;
                const stop = entry && stopPct !== null ? entry * (1 - stopPct / 100) : null;
                const target = entry && tpPct !== null ? entry * (1 + tpPct / 100) : null;
                const lvl = h.countdown?.level;
                return (
                  <Reveal as="li" key={h.id} delay={i * 90}>
                    <Link href={`/karthik/trades/${h.id}`} className="card lift block p-4 pt-5 text-ink no-underline hover:no-underline">
                      <span aria-hidden="true" className="panel-dot" />
                      <div className="flex items-start gap-3">
                        <Ticker symbol={h.symbol} />
                        <div className="min-w-0 flex-1">
                          <p className="text-[17px] font-semibold">{h.symbol}</p>
                          <p className="text-[12px] text-ink-2">
                            {fmtNum(h.qty, 0)} shares at {fmtUsd(h.entryAvgPrice)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="tnum font-semibold">{fmtUsd(h.marketValue ?? h.costBasis, 0)}</p>
                          <Delta abs={h.unrealizedPl} size="sm" />
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Pill tone={lvl === "critical" ? "loss" : lvl === "warning" ? "warn" : "brand"}>
                          <IconClock size={12} /> {h.countdown?.label ?? "no deadline recorded"}
                        </Pill>
                        {h.pctOfEquity ? (
                          <Pill tone={ov.capPct !== null && D(h.pctOfEquity).gt(ov.capPct) ? "loss" : "neutral"}>
                            {fmtPct(h.pctOfEquity, 1)} of portfolio (cap {ov.capPct ?? "?"}%)
                          </Pill>
                        ) : null}
                      </div>
                      {entry && stop && target ? <Ladder stop={stop} entry={entry} now={now} target={target} /> : null}
                    </Link>
                  </Reveal>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Fold>
  );
}

/** Auto-sell (loss) — bought — now — take profit, on one line. */
function Ladder({ stop, entry, now, target }: { stop: number; entry: number; now: number | null; target: number }) {
  const lo = Math.min(stop, now ?? stop) * 0.998;
  const hi = Math.max(target, now ?? target) * 1.002;
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const up = now !== null && now >= entry;
  return (
    <div className="mt-4" aria-label={`Automatic sell at ${fmtUsd(String(stop))} if it falls, or ${fmtUsd(String(target))} if it rises. Price now ${now !== null ? fmtUsd(String(now)) : "not recorded"}.`}>
      <div className="relative h-1.5 rounded-full bg-[linear-gradient(90deg,rgba(248,113,113,0.35),rgba(255,255,255,0.08)_45%,rgba(74,222,128,0.35))]">
        <span className="absolute top-1/2 h-3.5 w-0.5 -translate-y-1/2 bg-loss" style={{ left: pos(stop) }} />
        <span className="absolute top-1/2 h-3.5 w-0.5 -translate-y-1/2 bg-ink-3" style={{ left: pos(entry) }} />
        <span className="absolute top-1/2 h-3.5 w-0.5 -translate-y-1/2 bg-gain" style={{ left: pos(target) }} />
        {now !== null ? (
          <span className={cx("absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-page shadow-[0_0_10px_currentColor]", up ? "bg-gain text-gain" : "bg-loss text-loss")} style={{ left: pos(now) }} />
        ) : null}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] leading-4">
        <span className="text-loss-ink">Sell if {fmtUsd(String(stop))}</span>
        <span className="text-ink-2">Bought {fmtUsd(String(entry))}</span>
        <span className="text-gain-ink">Sell if {fmtUsd(String(target))}</span>
      </div>
    </div>
  );
}
