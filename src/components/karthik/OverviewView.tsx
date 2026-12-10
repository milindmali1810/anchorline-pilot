// /karthik overview body (DESIGN.md §6 priority order). Server component; data from queries/overview.
import Link from "next/link";
import { IMMUTABLE } from "@/contracts/policy";
import type { KarthikOverview } from "@/queries/overview";
import { D } from "@/lib/money";
import { ValuePanel } from "../charts/panels";
import { firstSentence, fmtBoth, fmtIst, fmtPct, fmtUsd } from "../format";
import { StatusIcon } from "../ui/icons";
import { Kpi, KpiStrip } from "../ui/kpi";
import { Badge, Delta, EmptyState, Mono, Panel, Section, Skeleton, Status } from "../ui/primitives";

export function OverviewView({ d }: { d: KarthikOverview }) {
  const capBreached = d.largest && d.capPct !== null && D(d.largest.pct).gt(d.capPct);
  const cashLow = d.cashPct !== null && d.cashReservePct !== null && D(d.cashPct).lt(d.cashReservePct);
  const asOf = d.snapshotAt ? `As of ${fmtIst(d.snapshotAt)}` : "No snapshot yet";
  return (
    <>
      <KpiStrip label="Key figures" cols="md:grid-cols-4 xl:grid-cols-8">
        <Kpi
          label="Portfolio value"
          value={fmtUsd(d.equity)}
          context={asOf}
          title="Latest broker equity, from portfolio_snapshots"
        />
        <Kpi
          label="Total return"
          value={d.totalReturn ? fmtUsd(d.totalReturn.abs) : "Unknown"}
          delta={d.totalReturn ? <Delta pct={d.totalReturn.pct} /> : null}
          context={`vs ${fmtUsd(IMMUTABLE.initialCapitalUsd, 0)} start`}
          title="(equity − 100,000) / 100,000"
        />
        <Kpi
          label="Today"
          value={d.today ? fmtUsd(d.today.abs) : "Unknown"}
          delta={d.today ? <Delta pct={d.today.pct} /> : null}
          context="vs prior close"
          title="equity − broker last_equity (prior close)"
        />
        <Kpi label="Cash" value={fmtUsd(d.cash)} context={d.cashPct ? `${fmtPct(d.cashPct, 1)} of portfolio` : undefined}
          status={d.cashPct === null ? null : cashLow ? { level: "warning", word: `Below ${d.cashReservePct}% reserve` } : { level: "ok", word: "Above reserve" }}
          title="Broker cash / equity" />
        <Kpi label="Invested" value={fmtUsd(d.invested)} context={`${d.openCount} open position${d.openCount === 1 ? "" : "s"}`} title="Broker long market value" />
        <Kpi
          label="Completed trades"
          value={
            <>
              {d.completed}
              <span className="text-ink-2"> / {d.target}</span>
            </>
          }
          context="buy-and-sell round trips"
          title="Positions closed with entry quantity > 0"
        />
        <Kpi
          label="Largest position"
          value={d.largest ? fmtPct(d.largest.pct, 1) : "None"}
          context={d.largest ? `${d.largest.symbol}${d.largest.basis === "cost" ? " (at cost)" : ""} · cap ${d.capPct ?? "?"}%` : `cap ${d.capPct ?? "?"}%`}
          status={d.largest ? (capBreached ? { level: "critical", word: "Above cap" } : { level: "ok", word: "Within cap" }) : null}
          title="Largest open position value / equity vs policy max_position_pct"
        />
        <Kpi
          label="Running cost today"
          value={fmtUsd(d.todayCost.total)}
          context={
            d.todayCost.nonAiRecorded
              ? `LLM ${fmtUsd(d.todayCost.llm, 4)} (${d.todayCost.aiCalls} calls) + other ${fmtUsd(d.todayCost.other)}${d.todayCost.hasUnknown ? " · some UNKNOWN" : ""}`
              : `LLM ${fmtUsd(d.todayCost.llm, 4)} measured (${d.todayCost.aiCalls} calls); other costs not yet recorded`
          }
          title="sum(ai_usage.cost_usd) + sum(cost_entries.amount_usd), IST day"
        />
      </KpiStrip>

      <Section id="today" title="Today's decisions" description="Trades placed or exited today and opportunities rejected, each with its recorded reason.">
        {d.quietReason && d.decisions.length > 0 ? (
          <p className="mb-3 flex gap-2 rounded-md border border-line bg-surface px-4 py-3">
            <StatusIcon level="unknown" className="mt-0.5" />
            <span>{d.quietReason}</span>
          </p>
        ) : null}
        {d.decisions.length === 0 ? (
          <EmptyState title="No decisions recorded today">
            {d.quietReason ?? "No trade today."} The pilot trades from Monday 14 December 2026 (20:00 IST); every scored
            opportunity appears here with its reason, traded or not.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {d.decisions.slice(0, 12).map((x) => (
              <li key={`${x.kind}-${x.id}`}>
                <Link
                  href={x.href ?? "#"}
                  className="flex min-h-11 flex-col gap-1 px-4 py-3 text-ink no-underline transition-colors duration-120 ease-out hover:bg-surface-2 hover:no-underline sm:flex-row sm:items-baseline sm:gap-4"
                >
                  <span className="tnum w-28 shrink-0 text-[12px] text-ink-2" title={fmtBoth(x.at)}>
                    {fmtIst(x.at, false)}
                  </span>
                  <span className="flex w-36 shrink-0 items-baseline gap-2">
                    <Mono>{x.symbol}</Mono>
                    <Badge tone={x.kind === "entry" ? "brand" : x.kind === "exit" ? "neutral" : "warning"}>
                      {x.kind === "entry" ? "Bought" : x.kind === "exit" ? "Sold" : "No trade"}
                    </Badge>
                  </span>
                  <span className="min-w-0 flex-1">{firstSentence(x.line, 220)}</span>
                  {x.score ? (
                    <span className="tnum shrink-0 text-[12px] text-ink-2">
                      score {D(x.score).toFixed(2)} / {D(x.threshold ?? 0).toFixed(2)}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="portfolio" title="Portfolio" description="Value against the $100,000 start, and what is held now with its sell-by time.">
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="lg:col-span-8">
            <ValuePanel
              title="Portfolio value, 14–18 Dec 2026"
              series={d.series}
              baseline={String(IMMUTABLE.initialCapitalUsd)}
              baselineLabel="$100,000 start"
              valueLabel="Portfolio value"
              emptyText="No portfolio snapshots yet. The pilot starts Mon 14 Dec, 20:00 IST; the curve begins with the first snapshot."
            />
          </div>
          <div className="lg:col-span-4">
            <Panel title="Open positions" meta={d.open.length ? `${d.open.length} held` : undefined} bodyClassName="p-0">
              {d.open.length === 0 ? (
                <p className="px-4 py-6 text-ink-2">No open positions. Each position must be sold within 3 trading days; the countdown shows here.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {d.open.map((o) => (
                    <li key={o.id}>
                      <Link href={`/karthik/trades/${o.id}`} className="block min-h-11 px-4 py-3 text-ink no-underline hover:bg-surface-2 hover:no-underline">
                        <div className="flex items-baseline justify-between gap-2">
                          <Mono>{o.symbol}</Mono>
                          <span className="tnum text-[13px]">
                            {o.pctOfEquity ? `${fmtPct(o.pctOfEquity, 1)}${o.pctBasis === "cost" ? " at cost" : ""}` : "Unknown %"}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[12px] leading-4">
                          <span className="text-ink-2">
                            {o.holdingDay ? `Day ${o.holdingDay} of 3` : "Entry pending"}
                            {o.unrealizedPl ? <> · <Delta abs={o.unrealizedPl} showWord={false} /></> : null}
                          </span>
                          {o.countdown ? (
                            <Status level={o.countdown.level === "ok" ? "ok" : o.countdown.level === "warning" ? "warning" : "critical"}>
                              <span title={o.deadlineAt ? `Sell by ${fmtBoth(o.deadlineAt)}` : undefined}>{o.countdown.label}</span>
                            </Status>
                          ) : (
                            <span className="text-ink-2">No sell-by recorded</span>
                          )}
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
      </Section>

      <Section id="exceptions" title="Exceptions" description="Rule breaches, failed jobs, unprocessed emails and open incidents.">
        {d.exceptions.length === 0 ? (
          <p className="flex items-center gap-2 rounded-md border border-line bg-surface px-4 py-3">
            <StatusIcon level="ok" /> No exceptions.
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {d.exceptions.map((e, i) => (
              <li key={i} className="flex gap-2 px-4 py-3">
                <StatusIcon level={e.level} className="mt-0.5" />
                <div className="min-w-0">
                  <p className="font-medium">{e.title}</p>
                  <p className="text-ink-2">{e.detail}</p>
                  {e.at ? <p className="tnum text-[12px] text-ink-2">{fmtBoth(e.at)}</p> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[12px] text-ink-2">
          Policy in force: <Mono>v{d.policyVersion ?? "?"}</Mono> · <Link href="/karthik/governance">Governance</Link> ·{" "}
          <Link href="/karthik/operations">Job health</Link>
        </p>
      </Section>
    </>
  );
}

export function OverviewSkeleton() {
  return (
    <div aria-busy="true" className="space-y-6">
      <span className="sr-only">Loading overview…</span>
      <Skeleton className="h-[188px] w-full md:h-[104px]" />
      <Skeleton className="h-40 w-full" />
      <div className="grid gap-4 lg:grid-cols-12">
        <Skeleton className="h-[300px] lg:col-span-8" />
        <Skeleton className="h-[300px] lg:col-span-4" />
      </div>
    </div>
  );
}
