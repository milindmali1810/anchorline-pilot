// Karthik's trading desk: the trade log and the live holdings.
import { connection } from "next/server";
import { D } from "@/lib/money";
import { activePolicy } from "@/queries/common";
import { getKarthikOverview } from "@/queries/overview";
import { getLedger } from "@/queries/trades";
import { tradeStats } from "@/queries/dashboard";
import { fmtIst, fmtNum, fmtPct, fmtSignedPct, fmtUsd } from "../../format";
import { PnlBars } from "../charts";
import { IconBriefcase, IconChart, IconClock, IconCoins, IconTarget, IconTrophy } from "../icons";
import { load, num } from "../load";
import { TradesTable } from "../TradesTable";
import { Bar, Card, CardHead, Delta, Empty, ErrorCard, InfoTip, Pill, Stat, Ticker, cx } from "../ui";
import Link from "next/link";

export async function TradesPage() {
  await connection();
  const r = await load(getLedger);
  if (!r.ok) return <ErrorCard what="the trade log" />;
  const rows = r.data;
  const s = tradeStats(rows);
  const closed = rows.filter((x) => x.status === "closed" && x.pnl !== null).sort((a, b) => (a.at < b.at ? -1 : 1));
  return (
    <div className="space-y-6">
      <section aria-label="Trade summary" className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat icon={<IconTarget size={16} />} label="Trades taken" tip="Stocks bought so far, whether still held or already sold." value={s.total} sub={`${s.open} held now · ${s.closed} sold`} />
        <Stat
          icon={<IconTrophy size={16} />}
          label="Win rate"
          tip="Share of sold trades that made money."
          value={s.winRatePct === null ? "—" : `${s.winRatePct}%`}
          sub={s.closed ? `${s.wins} winners · ${s.losses} losers` : "No sold trades yet"}
        />
        <Stat
          icon={<IconCoins size={16} />}
          label="Realised profit"
          tip="Profit or loss locked in by selling. Open positions are shown separately as 'paper' profit."
          value={<Delta abs={s.realized} size="lg" className="text-[26px] leading-8" />}
          sub={s.unrealized !== null ? <>Still held: <Delta abs={s.unrealized} size="sm" /> on paper</> : s.open ? "Still-held stocks count once sold" : "Nothing held right now"}
        />
        <Stat
          icon={<IconChart size={16} />}
          label="Average per trade"
          tip="Average percentage gained or lost per sold trade."
          value={s.avgReturnPct ? <Delta pct={s.avgReturnPct} size="lg" className="text-[26px] leading-8" /> : "—"}
          sub={`${s.skipped} opportunities skipped by the rules`}
        />
      </section>

      {closed.length ? (
        <Card>
          <CardHead icon={<IconCoins size={18} />} title="Profit or loss of each sold trade" sub="Green made money, red lost money. Hover a bar for details." />
          <div className="px-3 pb-4 sm:px-5">
            <PnlBars bars={closed.map((x) => ({ label: x.symbol, value: num(x.pnl), sub: `${fmtSignedPct(x.pnlPct)} · bought ${fmtIst(x.at)}` }))} />
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHead
          icon={<IconTarget size={18} />}
          title="Trade log"
          sub="Every buy, every sale and every opportunity the rules turned down. Click a row for the full story: the news, the AI’s reading, the rule checks and the result."
        />
        <TradesTable rows={rows} />
      </Card>
    </div>
  );
}

export async function HoldingsPage() {
  await connection();
  const [k, l, p] = await Promise.all([load(getKarthikOverview), load(getLedger), load(activePolicy)]);
  if (!k.ok) return <ErrorCard what="the holdings" />;
  const ov = k.data;
  const params = p.ok && p.data ? p.data.params : null;
  const stopPct = typeof params?.stop_loss_pct === "number" ? params.stop_loss_pct : null;
  const tpPct = typeof params?.take_profit_pct === "number" ? params.take_profit_pct : null;
  const cap = ov.capPct;
  const current = new Map((l.ok ? l.data : []).filter((x) => x.status === "open").map((x) => [x.id, x.exitOrCurrent]));

  return (
    <div className="space-y-6">
      <section aria-label="Holdings summary" className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat icon={<IconBriefcase size={16} />} label="Stocks held" value={ov.openCount} sub={`Up to ${typeof params?.max_open_positions === "number" ? params.max_open_positions : "?"} allowed at once`} />
        <Stat icon={<IconCoins size={16} />} label="Invested" tip="Market value of all stocks held, as reported by the broker." value={fmtUsd(ov.invested, 0)} sub={ov.cashPct ? `${fmtPct(D(100).minus(D(ov.cashPct)).toFixed(2), 1)} of the portfolio` : undefined} />
        <Stat icon={<IconCoins size={16} />} label="Cash" value={fmtUsd(ov.cash, 0)} sub={ov.cashPct ? `${fmtPct(ov.cashPct, 1)} of the portfolio` : undefined} />
        <Stat
          icon={<IconTarget size={16} />}
          label="Largest position"
          tip="No single stock may be more than the cap (10% by default) of the whole portfolio."
          value={ov.largest ? fmtPct(ov.largest.pct, 1) : "—"}
          sub={ov.largest ? `${ov.largest.symbol} · cap ${cap ?? "?"}%` : "Nothing held"}
        />
      </section>

      {ov.open.length === 0 ? (
        <Card>
          <Empty icon={<IconBriefcase />} title="No stocks held right now">
            When the system buys, each stock appears here with its price, its safety levels and the time left before it must be sold.
          </Empty>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {ov.open.map((h) => {
            const entry = h.entryAvgPrice ? num(h.entryAvgPrice) : null;
            const now = current.get(h.id) ? num(current.get(h.id)) : null;
            const stop = entry && stopPct !== null ? entry * (1 - stopPct / 100) : null;
            const target = entry && tpPct !== null ? entry * (1 + tpPct / 100) : null;
            const lvl = h.countdown?.level;
            return (
              <Card key={h.id} as="article" className="p-5">
                <div className="flex items-start gap-3">
                  <Ticker symbol={h.symbol} size="lg" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[18px] font-semibold">{h.symbol}</h3>
                      <Pill tone={lvl === "critical" ? "loss" : lvl === "warning" ? "warn" : "brand"}>
                        <IconClock size={12} /> {h.countdown?.label ?? "no deadline recorded"}
                      </Pill>
                    </div>
                    <p className="text-[13px] text-ink-2">
                      {fmtNum(h.qty, 0)} shares · bought at {fmtUsd(h.entryAvgPrice)} {h.holdingDay ? `· day ${h.holdingDay} of 3` : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="tnum text-[18px] font-semibold">{fmtUsd(h.marketValue ?? h.costBasis, 0)}</p>
                    <Delta abs={h.unrealizedPl} size="sm" />
                  </div>
                </div>

                {entry && stop && target ? <Ladder stop={stop} entry={entry} now={now} target={target} stopPct={stopPct!} tpPct={tpPct!} /> : null}

                <div className="mt-4">
                  <p className="mb-1.5 flex items-center justify-between text-[13px] text-ink-2">
                    <span>
                      Share of portfolio <InfoTip text="This stock's value as a share of the whole portfolio. The black tick is the cap." />
                    </span>
                    <span className="tnum font-semibold text-ink">
                      {fmtPct(h.pctOfEquity, 1)} <span className="font-normal text-ink-2">of {cap ?? "?"}% cap</span>
                    </span>
                  </p>
                  {h.pctOfEquity && cap ? <Bar value={num(h.pctOfEquity)} max={cap * 1.2} marker={cap} tone={D(h.pctOfEquity).gt(cap) ? "loss" : "brand"} label={`${h.symbol} share of portfolio against the cap`} /> : null}
                </div>

                <div className="mt-4 rounded-[12px] bg-surface-2 p-3">
                  <p className="text-[12px] font-semibold tracking-wide text-ink-2 uppercase">Why it was bought</p>
                  <p className="mt-1 line-clamp-3 text-[14px] leading-5">{h.headline ?? h.rationale}</p>
                </div>
                <Link href={`/karthik/trades/${h.id}`} className="mt-3 inline-block text-[14px] font-semibold">
                  Full story of this trade →
                </Link>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Price ladder: stop-loss — bought — now — take-profit, on one line a non-trader can read. */
function Ladder({ stop, entry, now, target, stopPct, tpPct }: { stop: number; entry: number; now: number | null; target: number; stopPct: number; tpPct: number }) {
  const lo = Math.min(stop, now ?? stop) * 0.998;
  const hi = Math.max(target, now ?? target) * 1.002;
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const up = now !== null && now >= entry;
  return (
    <div className="mt-5" aria-label={`Price ${now ? `now ${fmtUsd(String(now))}` : "not recorded"}; automatic sell at ${fmtUsd(String(stop))} or ${fmtUsd(String(target))}`}>
      <div className="relative h-2 rounded-full bg-[linear-gradient(90deg,var(--loss-soft),var(--surface-2)_45%,var(--gain-soft))]">
        <span className="absolute top-1/2 h-4 w-0.5 -translate-y-1/2 bg-loss" style={{ left: pos(stop) }} />
        <span className="absolute top-1/2 h-4 w-0.5 -translate-y-1/2 bg-ink-3" style={{ left: pos(entry) }} />
        <span className="absolute top-1/2 h-4 w-0.5 -translate-y-1/2 bg-gain" style={{ left: pos(target) }} />
        {now !== null ? (
          <span
            className={cx("absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface shadow", up ? "bg-gain" : "bg-loss")}
            style={{ left: pos(now) }}
          />
        ) : null}
      </div>
      <div className="mt-2 grid grid-cols-4 gap-2 text-[12px] leading-4">
        <div>
          <p className="font-semibold text-loss-ink">Auto-sell (loss)</p>
          <p className="tnum text-ink-2">{fmtUsd(String(stop))} · −{stopPct}%</p>
        </div>
        <div>
          <p className="font-semibold">Bought</p>
          <p className="tnum text-ink-2">{fmtUsd(String(entry))}</p>
        </div>
        <div>
          <p className="font-semibold">Now</p>
          <p className="tnum text-ink-2">{now !== null ? fmtUsd(String(now)) : "not recorded"}</p>
        </div>
        <div className="text-right">
          <p className="font-semibold text-gain-ink">Take profit</p>
          <p className="tnum text-ink-2">{fmtUsd(String(target))} · +{tpPct}%</p>
        </div>
      </div>
    </div>
  );
}
