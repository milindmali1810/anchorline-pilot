// Karthik's desk, second half: News & AI, Rules & emails, Costs & system health.
import { connection } from "next/server";
import { activePolicy } from "@/queries/common";
import { getGovernance } from "@/queries/governance";
import { getIntelligence } from "@/queries/intelligence";
import { getOperations } from "@/queries/operations";
import { maskEmails, ruleSentences } from "@/queries/dashboard";
import { firstSentence, fmtDay, fmtDuration, fmtIst, fmtNum, fmtUsd } from "../../format";
import { CostBars, Spark } from "../charts";
import {
  IconAlert,
  IconBrain,
  IconCheck,
  IconCoins,
  IconMail,
  IconNews,
  IconScale,
  IconServer,
  IconShield,
  IconTarget,
} from "../icons";
import { load, num } from "../load";
import { NewsFeed } from "../NewsFeed";
import { Card, CardHead, Empty, ErrorCard, InfoTip, Pill, Stat, StatusBadge, cx } from "../ui";

const pretty = (s: string | null | undefined) => (s ? s.replace(/_/g, " ") : "—");
/** Small AI costs are fractions of a cent: show 4 decimals below $1 so they never round to $0.00. */
const cost = (v: string | number | null | undefined) => (v === null || v === undefined ? "—" : fmtUsd(String(v), Math.abs(Number(v)) < 1 && Number(v) !== 0 ? 4 : 2));

// ---------------- News & AI ----------------

export async function NewsPage() {
  await connection();
  const r = await load(getIntelligence);
  if (!r.ok) return <ErrorCard what="the news" />;
  const v = r.data;
  const t = v.totals;
  const funnel = [
    { label: "News items read", value: t.events, icon: <IconNews size={18} />, tip: "Every filing, press release and market news item the system has collected." },
    { label: "Judged by the AI", value: t.assessed, icon: <IconBrain size={18} />, tip: "Items about a tradeable stock that the AI was asked to read. Most news is not about a stock we can trade." },
    { label: "Turned down by rules", value: t.rejected, icon: <IconScale size={18} />, tip: "The AI read it, but the fixed rules said no: score too low, quote not found, price already moved, and so on." },
    { label: "Became a trade", value: t.traded, icon: <IconTarget size={18} />, tip: "Passed every check and an order was sent." },
  ];
  const max = Math.max(1, ...funnel.map((f) => f.value));
  return (
    <div className="space-y-6">
      <Card>
        <CardHead icon={<IconNews size={18} />} title="From news to trade" sub="Most news is ignored on purpose. Only strong, verified signals become trades." />
        <ol className="grid gap-3 px-5 pb-5 sm:grid-cols-2 xl:grid-cols-4">
          {funnel.map((f, i) => (
            <li key={f.label} className="rounded-[14px] bg-surface-2 p-4">
              <p className="flex items-center gap-2 text-[13px] font-medium text-ink-2">
                <span className="text-brand">{f.icon}</span> {f.label} <InfoTip text={f.tip} />
              </p>
              <p className="tnum mt-1 text-[28px] leading-9 font-semibold">{fmtNum(f.value, 0)}</p>
              <div className="mt-2 h-1.5 rounded-full bg-surface">
                <div className={cx("h-1.5 rounded-full", i === 3 ? "bg-gain" : i === 2 ? "bg-warning" : "bg-brand")} style={{ width: `${Math.max(2, (f.value / max) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ol>
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHead icon={<IconNews size={18} />} title="Latest news the system read" sub="Click a headline to open the original article or filing." />
          <NewsFeed events={v.events} />
        </Card>

        <Card>
          <CardHead
            icon={<IconShield size={18} />}
            title="How much each source is trusted"
            sub="0 = never trust, 1 = always trust. It moves after every finished trade."
          />
          {v.sources.length ? (
            <ul className="divide-y divide-line pb-2">
              {v.sources.map((s) => (
                <li key={s.id} className="px-5 py-3">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{s.name}</p>
                      <p className="text-[12px] text-ink-2">
                        {pretty(s.kind)} · {s.tradesDriven ? `${s.wins} won, ${s.losses} lost` : "no trades yet"}
                      </p>
                    </div>
                    {s.history.length > 1 ? <Spark values={s.history.map((h) => num(h.score))} /> : null}
                    <span className="tnum w-12 text-right text-[17px] font-semibold">{fmtNum(s.credibility, 2)}</span>
                  </div>
                  <div className="mt-2 h-1.5 rounded-full bg-surface-2">
                    <div className="h-1.5 rounded-full bg-brand" style={{ width: `${Math.min(100, num(s.credibility) * 100)}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<IconShield />} title="No sources configured" />
          )}
        </Card>
      </div>

      <Card>
        <CardHead icon={<IconBrain size={18} />} title="What the AI concluded" sub="The newest readings. A reading only counts if its quote is found word for word in the article." />
        {v.assessments.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[14px]">
              <thead>
                <tr className="border-y border-line bg-surface-2 text-[12px] font-semibold tracking-wide text-ink-2 uppercase">
                  <th className="py-2.5 pl-5">When</th>
                  <th className="py-2.5">Stock</th>
                  <th className="py-2.5">News</th>
                  <th className="py-2.5">AI says</th>
                  <th className="py-2.5 text-right">Importance</th>
                  <th className="py-2.5 pr-5">Quote check</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {v.assessments.slice(0, 25).map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 pl-5 whitespace-nowrap text-ink-2">{fmtIst(a.at)}</td>
                    <td className="py-2.5 font-semibold">{a.symbol ?? "—"}</td>
                    <td className="max-w-[360px] py-2.5">
                      <p className="line-clamp-1">{a.headline}</p>
                      {a.rejectedReason ? <p className="line-clamp-1 text-[12px] text-warn-ink">{a.rejectedReason}</p> : null}
                    </td>
                    <td className="py-2.5">
                      <Pill tone={a.direction === "bullish" ? "gain" : a.direction === "bearish" ? "loss" : "neutral"}>
                        {a.direction === "bullish" ? "Good news" : a.direction === "bearish" ? "Bad news" : pretty(a.direction)}
                      </Pill>
                    </td>
                    <td className="tnum py-2.5 text-right">{a.materiality ? fmtNum(a.materiality, 2) : "—"}</td>
                    <td className="py-2.5 pr-5">
                      {a.injectionSuspected ? (
                        <StatusBadge tone="critical">Suspicious</StatusBadge>
                      ) : a.evidenceVerified ? (
                        <StatusBadge tone="ok">Found</StatusBadge>
                      ) : (
                        <StatusBadge tone="warning">Not found</StatusBadge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<IconBrain />} title="The AI has not judged any news yet">
            It reads news about tradeable stocks during and around US market hours.
          </Empty>
        )}
      </Card>
    </div>
  );
}

// ---------------- Rules & emails ----------------

export async function RulesPage() {
  await connection();
  const [g, p] = await Promise.all([load(getGovernance), load(activePolicy)]);
  if (!g.ok) return <ErrorCard what="the rules" />;
  const pol = p.ok ? p.data : null;
  const rules = ruleSentences(pol?.params);
  const { policies, emails, compliance } = g.data;
  return (
    <div className="space-y-6">
      <Card>
        <CardHead
          icon={<IconShield size={18} />}
          title="The rules in force right now"
          sub={pol ? `Rule set version ${pol.version} · in force since ${fmtIst(pol.effectiveAt)} · ${pol.reason}` : "No rule set recorded"}
        />
        <ul className="grid gap-3 px-5 pb-5 sm:grid-cols-2">
          {rules.map((r) => (
            <li key={r.key} className="flex gap-3 rounded-[14px] border border-line p-4">
              <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-gain-soft text-gain-ink">
                <IconCheck size={15} />
              </span>
              <div>
                <p className="font-semibold">{r.title}</p>
                <p className="mt-0.5 text-[14px] leading-5 text-ink-2">{r.text}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className="px-5 pb-5 text-[13px] text-ink-2">
          Only Mr Karthik Anand can change these rules, by email. Each email is checked for authenticity, and the AI only turns it into a proposed change: fixed code decides
          whether the change is allowed, and safety limits can never be loosened beyond the brief.
        </p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHead icon={<IconScale size={18} />} title="History of rule changes" sub="Newest first. Every change says who asked for it and when it applied." />
          <ol className="divide-y divide-line pb-2">
            {policies.map((v) => (
              <li key={v.version} className="px-5 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">Version {v.version}</span>
                  {v.active ? <Pill tone="gain">In force</Pill> : null}
                  <Pill tone={v.source === "email" ? "brand" : "neutral"}>{v.source === "email" ? "From an email" : v.source === "default" ? "Starting rules" : "System"}</Pill>
                  <span className="ml-auto text-[12px] text-ink-2">{fmtIst(v.effectiveAt)}</span>
                </div>
                <p className="mt-1 text-[14px] text-ink-2">{maskEmails(v.reason)}</p>
                {v.changes.length ? (
                  <ul className="mt-1 list-disc pl-5 text-[14px]">
                    {v.changes.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ol>
        </Card>

        <Card>
          <CardHead icon={<IconMail size={18} />} title="Instruction emails received" sub="Only verified emails from Mr Karthik Anand can change anything. Other senders are logged and ignored." />
          {emails.length ? (
            <ul className="divide-y divide-line pb-2">
              {emails.map((e) => (
                <li key={e.id} className="px-5 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {e.authenticated ? <StatusBadge tone="ok">Verified sender</StatusBadge> : <StatusBadge tone="warning">Not verified, ignored</StatusBadge>}
                    <Pill tone="neutral">{pretty(e.status)}</Pill>
                    <span className="ml-auto text-[12px] text-ink-2">{fmtIst(e.receivedAt)}</span>
                  </div>
                  {e.authenticated ? (
                    <>
                      <p className="mt-1 font-semibold">{e.subject ?? "(no subject)"}</p>
                      {e.decisionSummary ? <p className="text-[14px] text-ink-2">{maskEmails(e.decisionSummary)}</p> : null}
                      {e.policyVersion ? <p className="text-[13px] text-ink-2">Created rule set version {e.policyVersion}</p> : null}
                    </>
                  ) : (
                    <p className="mt-1 text-[14px] text-ink-2">From {maskEmails(e.from) || "an unknown sender"}. Content not shown.</p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<IconMail />} title="No instruction emails yet">
              When Mr Karthik Anand emails a change, it appears here with what the system did about it.
            </Empty>
          )}
        </Card>
      </div>

      {compliance.length ? (
        <Card>
          <CardHead icon={<IconCheck size={18} />} title="Safety checks on every buy" sub="Each order is checked against every rule before it goes to the broker." />
          <ul className="grid gap-2 px-5 pb-5 sm:grid-cols-2 xl:grid-cols-3">
            {compliance.map((c) => (
              <li key={c.positionId} className="flex items-center gap-3 rounded-[12px] border border-line px-3 py-2.5">
                <span className="font-semibold">{c.symbol}</span>
                <span className="text-[12px] text-ink-2">{fmtIst(c.openedAt)}</span>
                <span className="ml-auto">
                  {c.failed === 0 ? <StatusBadge tone="ok">{c.checks} of {c.checks} passed</StatusBadge> : <StatusBadge tone="critical">{c.failed} failed</StatusBadge>}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

// ---------------- Costs & system ----------------

const JOB_NAMES: Record<string, string> = {
  tick: "Main loop: news, AI, trading, inbox (every minute)",
  report: "Daily report email",
  reconcile: "Check against the broker",
  eod: "End-of-day close-out",
};

export async function CostsPage() {
  await connection();
  const r = await load(getOperations);
  if (!r.ok) return <ErrorCard what="the costs" />;
  const o = r.data;
  const aiTotal = o.byModel.reduce((s, m) => s + num(m.costUsd), 0);
  const aiCalls = o.byModel.reduce((s, m) => s + m.calls, 0);
  // Exact (unrounded) totals: AI cost straight from every recorded call, plus known non-AI amounts.
  const exactTotal = aiTotal + o.daily.reduce((s, d) => s + num(d.other), 0);
  return (
    <div className="space-y-6">
      <section aria-label="Cost summary" className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat
          icon={<IconCoins size={16} />}
          label="Total cost so far"
          tip="AI usage is measured from every call. Hosting, database and email run on free tiers and are recorded as $0 with a note."
          value={cost(exactTotal)}
          sub={o.anyUnknown ? "Some items not yet known" : "All items known"}
        />
        <Stat icon={<IconBrain size={16} />} label="AI cost" value={cost(aiTotal)} sub={`${fmtNum(aiCalls, 0)} AI calls`} />
        <Stat
          icon={<IconTarget size={16} />}
          label="Cost per finished trade"
          tip="Total cost divided by the number of trades bought and sold."
          value={o.completed ? cost(exactTotal / o.completed) : "—"}
          sub={`${o.completed} finished trades`}
        />
        <Stat
          icon={<IconCoins size={16} />}
          label="Today"
          value={o.daily.length ? fmtUsd(o.daily[o.daily.length - 1].total, 2) : "$0.00"}
          sub={o.daily.length ? `${fmtDay(o.daily[o.daily.length - 1].day)} · rounded to the cent` : undefined}
        />
      </section>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHead icon={<IconCoins size={18} />} title="Cost of running the system, day by day" sub="India dates, rounded to the cent. Blue is AI, grey is everything else." />
          <div className="px-3 pb-2 sm:px-5">
            {o.daily.length ? (
              <CostBars days={o.daily.map((d) => ({ day: fmtDay(d.day), ai: num(d.llm), other: num(d.other), unknown: d.hasUnknown }))} />
            ) : (
              <Empty icon={<IconCoins />} title="No costs recorded yet" />
            )}
          </div>
          {o.daily.length ? (
            <div className="overflow-x-auto px-5 pb-5">
              <table className="w-full text-left text-[14px]">
                <thead>
                  <tr className="border-b border-line text-[12px] font-semibold tracking-wide text-ink-2 uppercase">
                    <th className="py-2">Day</th>
                    <th className="py-2 text-right">AI</th>
                    <th className="py-2 text-right">Other</th>
                    <th className="py-2 text-right">Day total</th>
                    <th className="py-2 text-right">Running total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {[...o.daily].reverse().map((d) => (
                    <tr key={d.day}>
                      <td className="py-2">
                        {fmtDay(d.day)} {d.hasUnknown ? <span className="text-[12px] text-warn-ink">· part unknown</span> : null}
                      </td>
                      <td className="tnum py-2 text-right">{fmtUsd(d.llm, 2)}</td>
                      <td className="tnum py-2 text-right">{fmtUsd(d.other, 2)}</td>
                      <td className="tnum py-2 text-right font-semibold">{fmtUsd(d.total, 2)}</td>
                      <td className="tnum py-2 text-right text-ink-2">{fmtUsd(d.cumulative, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>

        <Card>
          <CardHead icon={<IconBrain size={18} />} title="Where the AI money goes" sub="By task" />
          {o.byPurpose.length ? (
            <ul className="space-y-3 px-5 pb-5">
              {o.byPurpose.map((p) => (
                <li key={p.purpose}>
                  <p className="flex justify-between text-[14px]">
                    <span className="capitalize">{pretty(p.purpose)}</span>
                    <span className="tnum font-semibold">{fmtUsd(p.costUsd, 4)}</span>
                  </p>
                  <div className="mt-1 h-1.5 rounded-full bg-surface-2">
                    <div className="h-1.5 rounded-full bg-brand" style={{ width: `${aiTotal ? Math.max(2, (num(p.costUsd) / aiTotal) * 100) : 0}%` }} />
                  </div>
                  <p className="text-[12px] text-ink-2">{fmtNum(p.calls, 0)} calls</p>
                </li>
              ))}
              {o.byModel.map((m) => (
                <li key={m.model} className="border-t border-line pt-3 text-[12px] text-ink-2">
                  Model <strong className="text-ink">{m.model}</strong>: {fmtNum(m.inputTokens, 0)} tokens in, {fmtNum(m.outputTokens, 0)} out
                  {m.pricingRefs ? ` · priced from ${m.pricingRefs}` : ""}
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<IconBrain />} title="No AI calls yet" />
          )}
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHead icon={<IconServer size={18} />} title="Is the system running?" sub="The last run of each background job" />
          <ul className="divide-y divide-line pb-2">
            {o.jobs.map((j) => (
              <li key={j.job} className="flex items-center gap-3 px-5 py-3">
                <StatusBadge tone={j.status === "error" ? "critical" : j.status === "running" ? "unknown" : "ok"}>
                  {j.status === "error" ? "Failed" : j.status === "running" ? "Running" : j.status === "skipped" ? "Nothing to do" : "OK"}
                </StatusBadge>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{JOB_NAMES[j.job] ?? pretty(j.job)}</p>
                  <p className="truncate text-[12px] text-ink-2">
                    Last run {fmtIst(j.startedAt)}
                    {j.durationMs !== null ? ` · took ${fmtDuration(j.durationMs)}` : ""}
                    {j.errors24h ? ` · ${j.errors24h} errors in 24 h` : ""}
                  </p>
                  {j.error ? <p className="truncate text-[12px] text-loss-ink">{maskEmails(j.error)}</p> : null}
                </div>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <CardHead icon={<IconMail size={18} />} title="Daily reports sent" sub="Emailed to the committee every evening at 7 pm New York time" />
          {o.reports.length ? (
            <ul className="divide-y divide-line pb-2">
              {o.reports.slice(0, 8).map((rep) => (
                <li key={rep.id} className="px-5 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={rep.status === "sent" ? "ok" : rep.status === "failed" ? "critical" : "unknown"}>{pretty(rep.status)}</StatusBadge>
                    <span className="ml-auto text-[12px] text-ink-2">{fmtIst(rep.sentAt ?? rep.createdAt)}</span>
                  </div>
                  <p className="mt-1 font-semibold">{rep.subject}</p>
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[13px] font-semibold text-brand">Read the email</summary>
                    <pre className="mt-2 max-h-80 overflow-auto rounded-[10px] bg-surface-2 p-3 font-sans text-[13px] leading-5 whitespace-pre-wrap">{maskEmails(rep.bodyText)}</pre>
                  </details>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<IconMail />} title="No reports sent yet" />
          )}
        </Card>
      </div>

      {o.incidents.length ? (
        <Card>
          <CardHead icon={<IconAlert size={18} />} title="Things the system flagged" sub="Problems it noticed and how they were handled" />
          <ul className="divide-y divide-line pb-2">
            {o.incidents.slice(0, 12).map((i) => (
              <li key={i.id} className="flex items-start gap-3 px-5 py-3">
                <StatusBadge tone={i.resolvedAt ? "ok" : ["critical", "high"].includes(i.severity) ? "critical" : ["warning", "medium"].includes(i.severity) ? "warning" : "unknown"}>
                  {i.resolvedAt ? "Resolved" : pretty(i.severity)}
                </StatusBadge>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px]">{firstSentence(maskEmails(i.message), 200)}</p>
                  <p className="text-[12px] text-ink-2">
                    {pretty(i.kind)} · {fmtIst(i.at)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
