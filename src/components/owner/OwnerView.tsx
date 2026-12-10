// /owner (Mr Anand): one-sentence verdict, four KPIs, daily-close chart, rule status, best/worst trade.
import Link from "next/link";
import { IMMUTABLE } from "@/contracts/policy";
import type { ClosedTradeVM, OwnerVM } from "@/queries/owner";
import { ValuePanel } from "../charts/panels";
import { firstSentence, fmtDay, fmtIst, fmtUsd } from "../format";
import { Kpi, KpiStrip } from "../ui/kpi";
import { Delta, EmptyState, Mono, Section, Skeleton, Status } from "../ui/primitives";

function TradeLine({ label, t }: { label: string; t: ClosedTradeVM | null }) {
  return (
    <div className="rounded-md border border-line bg-surface px-4 py-3">
      <h3 className="text-[15px] leading-5 font-semibold">{label}</h3>
      {t ? (
        <>
          <p className="mt-1 flex flex-wrap items-baseline gap-2">
            <Mono>{t.symbol}</Mono>
            <Delta abs={t.pnl} pct={t.returnPct} />
            {t.closedAt ? <span className="text-[12px] text-ink-2">sold {fmtIst(t.closedAt)}</span> : null}
          </p>
          <p className="mt-1 text-ink-2">{firstSentence(t.reason, 240)}</p>
        </>
      ) : (
        <p className="mt-1 text-ink-2">No completed trade yet.</p>
      )}
    </div>
  );
}

export function OwnerView({ d }: { d: OwnerVM }) {
  return (
    <>
      <p className="max-w-4xl pt-6 pb-4 font-serif text-[24px] leading-[30px] font-semibold sm:text-[28px] sm:leading-[34px]">{d.verdict}</p>
      <p className="mb-4 text-[12px] text-ink-2">{d.snapshotAt ? `Figures as of ${fmtIst(d.snapshotAt)}.` : "No portfolio figures recorded yet."}</p>

      <KpiStrip label="Key figures" cols="md:grid-cols-4">
        <Kpi label="Portfolio value" value={fmtUsd(d.equity)} context={`vs ${fmtUsd(IMMUTABLE.initialCapitalUsd, 0)} at start`} />
        <Kpi label="Total return" value={d.totalReturn ? <Delta pct={d.totalReturn.pct} size="md" /> : "Unknown"} context={d.totalReturn ? fmtUsd(d.totalReturn.abs) : undefined} />
        <Kpi
          label="Trades completed"
          value={
            <>
              {d.completed}
              <span className="text-ink-2"> / {d.target}</span>
            </>
          }
          context="required during the pilot"
        />
        <Kpi label="Running cost to date" value={fmtUsd(d.costToDate)} context={d.costHasUnknown ? "Known amounts; some costs not yet known" : "AI calls and recorded costs"} />
      </KpiStrip>

      <Section id="value" title="Portfolio value" className="mt-6">
        <ValuePanel
          title="Portfolio value at each day's close"
          series={d.series}
          baseline={String(IMMUTABLE.initialCapitalUsd)}
          baselineLabel="$100,000 start"
          valueLabel="Value at close"
          emptyText="Nothing to plot yet. The pilot runs Monday 14 to Friday 18 December 2026; one point is added after each trading day."
        />
      </Section>

      <Section id="rules" title="Is it following the rules?">
        <ul className="divide-y divide-line rounded-md border border-line bg-surface">
          {d.rules.map((r) => (
            <li key={r.rule} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-4">
              <span className="w-56 shrink-0 font-medium">{r.rule}</span>
              <Status level={r.state === "ok" ? "ok" : r.state === "warning" ? "warning" : r.state === "critical" ? "critical" : "unknown"}>
                {r.state === "ok" ? "Yes" : r.state === "unknown" ? "Not known yet" : "No"}
              </Status>
              <span className="text-ink-2">{r.text}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3">
          {d.policyChange
            ? `Conditions changed on ${fmtDay(d.policyChange.at.slice(0, 10))} by Karthik's email (policy version ${d.policyChange.version}); the system follows the new rule.`
            : "The rules have not been changed since the pilot was set up."}
        </p>
      </Section>

      <Section id="trades" title="Best and worst completed trade">
        {d.best ? (
          <div className="grid gap-4 md:grid-cols-2">
            <TradeLine label="Best" t={d.best} />
            <TradeLine label="Worst" t={d.worst} />
          </div>
        ) : (
          <EmptyState title="No trades yet — the pilot starts 14 Dec 2026">The best and the worst completed trade will appear here, each with the reason it was made.</EmptyState>
        )}
      </Section>

      <p className="mt-6">
        <Link href="/karthik">Full detail</Link> <span className="text-ink-2">(investment head’s view: every trade, its reason and the running cost)</span>
      </p>
    </>
  );
}

export function OwnerSkeleton() {
  return (
    <div aria-busy="true" className="space-y-4 pt-6">
      <span className="sr-only">Loading summary…</span>
      <Skeleton className="h-[68px] w-full max-w-4xl" />
      <Skeleton className="h-[188px] w-full md:h-[104px]" />
      <Skeleton className="h-[300px] w-full" />
    </div>
  );
}
