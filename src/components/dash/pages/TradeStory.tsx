// One trade, told as a story: news → AI reading → score → safety checks → orders → result → learning.
import Link from "next/link";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { D } from "@/lib/money";
import { getDecision, type DecisionDetail } from "@/queries/trades";
import { fmtIst, fmtEt, fmtNum, fmtPct, fmtUsd } from "../../format";
import {
  IconAlert,
  IconBrain,
  IconCheck,
  IconChevronLeft,
  IconCoins,
  IconExternal,
  IconNews,
  IconScale,
  IconShield,
  IconTrendUp,
  IconX,
  IconZap,
} from "../icons";
import { load } from "../load";
import { Card, Delta, ErrorCard, Pill, StatusBadge, Ticker, cx } from "../ui";

const pretty = (s: string | null | undefined) => (s ? s.replace(/_/g, " ") : "—");

export async function TradeStory({ id }: { id: string }) {
  await connection();
  const r = await load(() => getDecision(id));
  if (!r.ok) return <ErrorCard what="this trade" />;
  const d = r.data;
  if (!d)
    return (
      <Card className="p-8 text-center">
        <p className="font-semibold">This trade was not found.</p>
        <Link href="/#trades" className="mt-2 inline-block font-semibold">
          Back to the trade log
        </Link>
      </Card>
    );

  const o = d.outcome;
  const rejected = d.kind === "rejected";
  const statusPill = rejected ? (
    <Pill tone="warn">Skipped by the rules</Pill>
  ) : d.status === "closed" ? (
    <Pill tone="neutral">Bought and sold</Pill>
  ) : d.status === "cancelled" ? (
    <Pill tone="neutral">Order not filled</Pill>
  ) : (
    <Pill tone="brand">Holding now</Pill>
  );
  const entryIntent = d.intents.find((i) => i.purpose === "entry") ?? d.intents[0] ?? null;
  const stopIntent = d.intents.find((i) => i.stopPrice !== null) ?? null;

  return (
    <div className="space-y-6 py-8">
      <Link href="/#trades" className="inline-flex items-center gap-1 text-[14px] font-semibold">
        <IconChevronLeft size={16} /> Back to the dashboard
      </Link>

      <Card className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start gap-4">
          <Ticker symbol={d.symbol} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[26px] leading-8 font-semibold">{d.symbol}</h1>
              {statusPill}
            </div>
            <p className="mt-1 text-[15px] text-ink-2">{d.verdict}</p>
          </div>
          {o && !rejected ? (
            <div className="text-right">
              <p className="text-[13px] text-ink-2">{d.status === "closed" ? "Result" : "So far"}</p>
              {o.realizedPnl !== null ? <Delta abs={o.realizedPnl} pct={o.returnPct} size="lg" /> : <span className="text-ink-2">Shown when sold</span>}
            </div>
          ) : null}
        </div>
        <div className="mt-4 rounded-[12px] bg-surface-2 p-4">
          <p className="text-[12px] font-semibold tracking-wide text-ink-2 uppercase">{rejected ? "Why it was skipped" : "The written reason"}</p>
          <p className="mt-1 text-[15px] leading-6">{d.reason}</p>
        </div>
      </Card>

      <ol className="relative space-y-4 before:absolute before:top-4 before:bottom-4 before:left-[19px] before:w-0.5 before:bg-line" aria-label="Story of this trade">
        <Step n={1} icon={<IconNews size={18} />} title="The news arrived">
          {d.news ? (
            <>
              <a href={d.news.url} target="_blank" rel="noopener noreferrer" className="group inline-flex items-start gap-1 text-[16px] leading-6 font-semibold">
                {d.news.headline}
                <IconExternal size={15} className="mt-1 shrink-0" />
              </a>
              <p className="mt-1 text-[13px] text-ink-2">
                {d.news.source ?? "Unknown source"}
                {d.news.sourceKind ? ` (${pretty(d.news.sourceKind)})` : ""} · published {fmtIst(d.news.publishedAt)} / {fmtEt(d.news.publishedAt, false)} · read by the system{" "}
                {fmtIst(d.news.retrievedAt, false)}
              </p>
              {d.credibilityAtEntry ? (
                <p className="mt-2 text-[14px]">
                  Trust in this source at the time: <strong className="tnum">{fmtNum(d.credibilityAtEntry.value, 2)}</strong> of 1{" "}
                  <span className="text-ink-2">({d.credibilityAtEntry.basis})</span>
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-ink-2">No news record is linked to this decision.</p>
          )}
        </Step>

        <Step n={2} icon={<IconBrain size={18} />} title="The AI read it">
          {d.assessment ? (
            <>
              <div className="flex flex-wrap gap-2">
                <Pill tone="brand">{pretty(d.assessment.category)}</Pill>
                <Pill tone={d.assessment.direction === "bullish" ? "gain" : d.assessment.direction === "bearish" ? "loss" : "neutral"}>
                  {d.assessment.direction === "bullish" ? "Good for the stock" : d.assessment.direction === "bearish" ? "Bad for the stock" : pretty(d.assessment.direction)}
                </Pill>
                {d.assessment.evidenceVerified ? (
                  <StatusBadge tone="ok">Quote checked against the article</StatusBadge>
                ) : (
                  <StatusBadge tone="warning">Quote not verified</StatusBadge>
                )}
                {d.assessment.injectionSuspected ? <StatusBadge tone="critical">Suspicious text ignored</StatusBadge> : null}
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Gauge label="How important" value={d.assessment.materiality} />
                <Gauge label="How confident" value={d.assessment.confidence} />
              </div>
              {d.assessment.mechanism ? <p className="mt-3 text-[14px] leading-6">{d.assessment.mechanism}</p> : null}
              {d.assessment.evidenceQuote ? (
                <blockquote className="mt-3 border-l-4 border-brand bg-brand-soft/60 px-4 py-2 text-[14px] leading-6 italic">“{d.assessment.evidenceQuote}”</blockquote>
              ) : null}
              <p className="mt-2 text-[12px] text-ink-2">
                Model {d.assessment.model ?? "unknown"}
                {d.cost ? ` · this reading cost $${fmtNum(d.cost.costUsd, 4)} (${fmtNum(d.cost.inputTokens, 0)} in / ${fmtNum(d.cost.outputTokens, 0)} out tokens)` : ""}
              </p>
              {d.assessment.rejectedReason ? <p className="mt-2 text-[14px] text-warn-ink">{d.assessment.rejectedReason}</p> : null}
            </>
          ) : (
            <p className="text-ink-2">No AI reading recorded for this decision.</p>
          )}
        </Step>

        <Step n={3} icon={<IconScale size={18} />} title="The score was worked out by fixed rules">
          {d.candidate ? <Score c={d.candidate} /> : <p className="text-ink-2">No score recorded.</p>}
        </Step>

        <Step n={4} icon={<IconShield size={18} />} title="Safety checks before any order">
          {entryIntent ? (
            <>
              <p className="mb-2 text-[14px] text-ink-2">
                Rule set version {entryIntent.policyVersion} ·{" "}
                {entryIntent.riskPassed ? "every check passed" : "at least one check failed, so nothing was sent"}
              </p>
              <ul className="grid gap-2 sm:grid-cols-2">
                {entryIntent.checks.map((c) => (
                  <li key={c.check} className={cx("flex items-start gap-2 rounded-[10px] border p-2.5", c.passed ? "border-line" : "border-loss/40 bg-loss-soft/50")}>
                    <span className={cx("mt-0.5 grid size-5 shrink-0 place-items-center rounded-full", c.passed ? "bg-gain-soft text-gain-ink" : "bg-loss-soft text-loss-ink")}>
                      {c.passed ? <IconCheck size={13} /> : <IconX size={13} />}
                    </span>
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold">{pretty(c.check)}</p>
                      <p className="text-[13px] leading-5 text-ink-2">{c.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-ink-2">{rejected ? "Not reached: the score was too low or a filter stopped it first." : "No order checks recorded."}</p>
          )}
        </Step>

        <Step n={5} icon={<IconZap size={18} />} title="Orders sent to the broker">
          {d.orders.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[14px]">
                <thead>
                  <tr className="text-[12px] font-semibold tracking-wide text-ink-2 uppercase">
                    <th className="py-1.5 pr-3">Order</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5 pr-3 text-right">Shares</th>
                    <th className="py-1.5 pr-3 text-right">Filled at</th>
                    <th className="py-1.5">Sent</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {d.orders.map((ord) => (
                    <tr key={ord.id}>
                      <td className="py-2 pr-3 font-semibold capitalize">
                        {ord.side} · {pretty(ord.type)}
                      </td>
                      <td className="py-2 pr-3">
                        <Pill tone={ord.status === "filled" ? "gain" : ord.status === "canceled" || ord.status === "cancelled" ? "neutral" : "brand"}>{pretty(ord.status)}</Pill>
                      </td>
                      <td className="tnum py-2 pr-3 text-right">{fmtNum(ord.filledQty, 0)} / {fmtNum(ord.qty, 0)}</td>
                      <td className="tnum py-2 pr-3 text-right">{ord.filledAvgPrice ? fmtUsd(ord.filledAvgPrice) : "—"}</td>
                      <td className="py-2 text-ink-2">{fmtIst(ord.submittedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {stopIntent?.stopPrice ? (
                <p className="mt-2 text-[14px]">
                  Protective stop placed at <strong className="tnum">{fmtUsd(stopIntent.stopPrice)}</strong>: if the price falls there, the broker sells automatically.
                </p>
              ) : null}
              {d.brokerMismatch ? (
                <p className="mt-2 flex items-center gap-2 text-[14px] text-warn-ink">
                  <IconAlert size={15} /> {d.brokerMismatch}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-ink-2">{rejected ? "No order: the opportunity was skipped." : "No orders recorded."}</p>
          )}
        </Step>

        <Step n={6} icon={<IconTrendUp size={18} />} title="The result">
          {o && !rejected ? (
            <div className="grid gap-3 sm:grid-cols-4">
              <Fact label="Bought at" value={fmtUsd(o.entryAvgPrice)} sub={fmtIst(o.openedAt)} />
              <Fact label="Sold at" value={o.exitAvgPrice ? fmtUsd(o.exitAvgPrice) : "Still held"} sub={o.closedAt ? fmtIst(o.closedAt) : d.deadlineAt ? `Must sell by ${fmtIst(d.deadlineAt)}` : undefined} />
              <Fact label="Profit / loss" value={o.realizedPnl !== null ? <Delta abs={o.realizedPnl} size="md" /> : "—"} sub={o.returnPct !== null ? `${fmtPct(o.returnPct)} return` : undefined} />
              <Fact label="Why it was sold" value={o.exitReason ? pretty(o.exitReason) : "—"} sub={d.pctOfEquityAtEntry ? `${fmtPct(d.pctOfEquityAtEntry, 1)} of portfolio at entry` : undefined} />
            </div>
          ) : (
            <p className="text-ink-2">{rejected ? "Nothing was bought, so there is no profit or loss." : "No result yet."}</p>
          )}
        </Step>

        <Step n={7} icon={<IconCoins size={18} />} title="What the system learned" last>
          {d.learning ? (
            <p className="text-[15px] leading-6">
              Trust in this news source moved from <strong className="tnum">{fmtNum(d.learning.prev, 3)}</strong> to{" "}
              <strong className={cx("tnum", D(d.learning.next).gte(d.learning.prev) ? "text-gain-ink" : "text-loss-ink")}>{fmtNum(d.learning.next, 3)}</strong>. {d.learning.reason}
            </p>
          ) : (
            <p className="text-ink-2">{d.status === "closed" ? "No learning update recorded for this trade." : "The source’s trust score is updated once the trade is sold."}</p>
          )}
        </Step>
      </ol>
    </div>
  );
}

function Step({ n, icon, title, children, last }: { n: number; icon: ReactNode; title: string; children: ReactNode; last?: boolean }) {
  return (
    <li className="relative flex gap-4">
      <span className="relative z-10 grid size-10 shrink-0 place-items-center rounded-full border-2 border-page bg-brand text-page shadow-[var(--shadow-card)]" aria-hidden="true">
        {icon}
      </span>
      <div className={cx("card min-w-0 flex-1 p-4 sm:p-5", last ? "" : "")}>
        <p className="text-[12px] font-semibold tracking-wide text-brand uppercase">Step {n}</p>
        <h2 className="mb-2 text-[17px] font-semibold">{title}</h2>
        {children}
      </div>
    </li>
  );
}

function Gauge({ label, value }: { label: string; value: string | null }) {
  const v = value === null ? null : Number(value);
  return (
    <div className="rounded-[10px] border border-line p-3">
      <p className="flex justify-between text-[13px] text-ink-2">
        <span>{label}</span>
        <span className="tnum font-semibold text-ink">{v === null ? "—" : v.toFixed(2)}</span>
      </p>
      <div className="mt-2 h-2 rounded-full bg-surface-2">
        <div className="h-2 rounded-full bg-brand" style={{ width: `${v === null ? 0 : Math.max(0, Math.min(1, v)) * 100}%` }} />
      </div>
    </div>
  );
}

function Score({ c }: { c: NonNullable<DecisionDetail["candidate"]> }) {
  const score = Number(c.score);
  const thr = Number(c.threshold);
  const pass = score >= thr;
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-3">
        <span className={cx("tnum text-[30px] leading-9 font-semibold", pass ? "text-gain-ink" : "text-warn-ink")}>{score.toFixed(2)}</span>
        <span className="text-[14px] text-ink-2">
          score · needed {thr.toFixed(2)} to buy · {pass ? "cleared the bar" : "below the bar"}
        </span>
      </div>
      <div className="relative mt-3 h-3 rounded-full bg-surface-2" role="meter" aria-label="Score against the buying threshold" aria-valuemin={0} aria-valuemax={1} aria-valuenow={score}>
        <div className={cx("h-3 rounded-full", pass ? "bg-gain" : "bg-warning")} style={{ width: `${Math.max(0, Math.min(1, score)) * 100}%` }} />
        <span className="absolute -top-1 h-5 w-0.5 bg-ink-2" style={{ left: `${thr * 100}%` }} aria-hidden="true" />
      </div>
      {c.factors.length ? (
        <ul className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {c.factors.map((f) => (
            <li key={f.name} className="flex items-center gap-3 text-[14px]">
              <span className="w-40 shrink-0 capitalize">{pretty(f.name)}</span>
              <div className="h-1.5 flex-1 rounded-full bg-surface-2">
                <div className="h-1.5 rounded-full bg-brand" style={{ width: `${f.value === null ? 0 : Math.max(0, Math.min(1, f.value)) * 100}%` }} />
              </div>
              <span className="tnum w-10 text-right text-ink-2">{f.value === null ? "—" : f.value.toFixed(2)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {c.rejectReason ? <p className="mt-3 text-[14px] text-warn-ink">{c.rejectReason}</p> : null}
      <p className="mt-2 text-[12px] text-ink-2">Scored {fmtIst(c.scoredAt)} under rule set version {c.policyVersion}.</p>
    </div>
  );
}

function Fact({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="rounded-[10px] border border-line p-3">
      <p className="text-[12px] font-semibold tracking-wide text-ink-2 uppercase">{label}</p>
      <div className="tnum mt-1 text-[17px] font-semibold capitalize">{value}</div>
      {sub ? <p className="text-[12px] text-ink-2">{sub}</p> : null}
    </div>
  );
}
