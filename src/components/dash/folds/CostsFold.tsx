// Fold 6 (Karthik): what the system costs to run each day, and whether it is running.
import { connection } from "next/server";
import { getOperations } from "@/queries/operations";
import { maskEmails } from "@/queries/dashboard";
import { firstSentence, fmtDay, fmtIst, fmtNum, fmtUsd } from "../../format";
import { CostBars } from "../charts";
import { IconAlert, IconMail, IconServer } from "../icons";
import { load, num } from "../load";
import { CountUp, InView, Reveal } from "../motion";
import { CornerIcon, ErrorCard, HotWave, InfoTip, PanelTitle, StatusBadge } from "../ui";
import { Fold } from "./Fold";

const JOB_NAMES: Record<string, string> = {
  tick: "Main loop (every minute)",
  report: "Daily report email",
  reconcile: "Broker check",
  eod: "End-of-day close-out",
};
const pretty = (s: string) => s.replace(/_/g, " ");
/** Sub-dollar AI costs keep 4 decimals so they never round to $0.00. */
const cost = (v: number) => fmtUsd(String(v), Math.abs(v) < 1 && v !== 0 ? 4 : 2);

export async function CostsFold() {
  await connection();
  const r = await load(getOperations);
  if (!r.ok) return <ErrorCard what="the costs" />;
  const o = r.data;
  const ai = o.byModel.reduce((s, m) => s + num(m.costUsd), 0);
  const calls = o.byModel.reduce((s, m) => s + m.calls, 0);
  // Exact total: AI cost from every recorded call, plus known non-AI amounts.
  const total = ai + o.daily.reduce((s, d) => s + num(d.other), 0);
  const report = o.reports[0] ?? null;
  const open = o.incidents.filter((i) => !i.resolvedAt);

  return (
    <Fold id="costs" who="For Karthik · investment head" title="What it costs to run" sub="Every AI call is metered. Hosting, database and email run on free tiers and are recorded as $0 with a note.">
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <Reveal className="card-hot p-5 pt-6">
            <HotWave />
            <PanelTitle className="relative">
              Total cost so far <InfoTip text="AI usage measured from each call, plus recorded non-AI costs. Items not yet known are flagged, never guessed." />
            </PanelTitle>
            <p className="relative mt-3 text-center text-[44px] leading-[48px] font-semibold tracking-tight">
              <CountUp to={total} final={cost(total)} decimals={Math.abs(total) < 1 ? 4 : 2} prefix="$" />
            </p>
            <div className="relative mt-4 grid grid-cols-3 gap-3 border-t border-white/10 pt-4 text-center text-[13px]">
              <div>
                <p className="text-ink-2">AI calls</p>
                <p className="tnum text-[17px] font-semibold">{fmtNum(calls, 0)}</p>
              </div>
              <div>
                <p className="text-ink-2">Per finished trade</p>
                <p className="tnum text-[17px] font-semibold">{o.completed ? cost(total / o.completed) : "—"}</p>
              </div>
              <div>
                <p className="text-ink-2">Per AI call</p>
                <p className="tnum text-[17px] font-semibold">{calls ? cost(ai / calls) : "—"}</p>
              </div>
            </div>
            {o.anyUnknown ? <p className="relative mt-3 text-center text-[12px] text-warn-ink">Some cost items are not yet known and are left out of the total.</p> : null}
          </Reveal>

          <Reveal delay={120} className="card p-5 pt-6 pb-16">
            <PanelTitle>Is it running?</PanelTitle>
            <CornerIcon>
              <IconServer size={18} />
            </CornerIcon>
            <ul className="mt-3 space-y-2">
              {o.jobs.map((j) => (
                <li key={j.job} className="flex items-center gap-3 text-[14px]">
                  <StatusBadge tone={j.status === "error" ? "critical" : j.status === "running" ? "unknown" : "ok"}>
                    {j.status === "error" ? "Failed" : j.status === "running" ? "Running" : "OK"}
                  </StatusBadge>
                  <span className="min-w-0 flex-1 truncate">{JOB_NAMES[j.job] ?? pretty(j.job)}</span>
                  <span className="text-[12px] whitespace-nowrap text-ink-2">{fmtIst(j.startedAt)}</span>
                </li>
              ))}
            </ul>
            {open.length ? (
              <details className="mt-3 border-t border-white/[0.06] pt-3">
                <summary className="flex cursor-pointer items-center gap-2 text-[14px] font-semibold text-warn-ink">
                  <IconAlert size={15} /> {open.length} thing{open.length === 1 ? "" : "s"} flagged
                </summary>
                <ul className="mt-2 max-h-48 space-y-2 overflow-auto">
                  {open.map((i) => (
                    <li key={i.id} className="text-[13px] leading-5">
                      <span className="text-ink">{firstSentence(maskEmails(i.message), 160)}</span>
                      <span className="block text-[12px] text-ink-2">{fmtIst(i.at)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </Reveal>
        </div>

        <div className="space-y-4 lg:col-span-7">
          <Reveal delay={80} className="card p-5 pt-6">
            <PanelTitle>Cost per day</PanelTitle>
            <p className="mt-1 text-center text-[12px] text-ink-3">India dates, rounded to the cent</p>
            {o.daily.length && o.daily.every((d) => num(d.llm) + num(d.other) === 0) ? (
              <p className="py-20 text-center text-[15px] text-ink-2">
                Every day so far cost less than one cent. <span className="text-ink">Exact AI total: {cost(ai)}.</span>
              </p>
            ) : o.daily.length ? (
              <InView height={240}>
                <CostBars height={240} days={o.daily.map((d) => ({ day: fmtDay(d.day), ai: num(d.llm), other: num(d.other), unknown: d.hasUnknown }))} />
              </InView>
            ) : (
              <p className="py-20 text-center text-ink-2">No costs recorded yet.</p>
            )}
          </Reveal>
          <Reveal delay={180} className="card p-5 pt-6 pb-16">
            <PanelTitle>Daily report email</PanelTitle>
            <CornerIcon>
              <IconMail size={18} />
            </CornerIcon>
            {report ? (
              <>
                <p className="mt-2 flex flex-wrap items-center gap-2 text-[14px]">
                  <StatusBadge tone={report.status === "sent" ? "ok" : report.status === "failed" ? "critical" : "unknown"}>{pretty(report.status)}</StatusBadge>
                  <span className="font-medium">{report.subject}</span>
                  <span className="text-[12px] text-ink-2">{fmtIst(report.sentAt ?? report.createdAt)}</span>
                </p>
                <details className="mt-2">
                  <summary className="cursor-pointer text-[14px] font-semibold text-brand">Read it</summary>
                  <pre className="mt-2 max-h-56 overflow-auto rounded-[10px] border border-white/[0.06] bg-black/30 p-3 font-sans text-[13px] leading-5 whitespace-pre-wrap">{maskEmails(report.bodyText)}</pre>
                </details>
              </>
            ) : (
              <p className="mt-2 text-[14px] text-ink-2">Sent to the committee every evening at 7 pm New York time. None sent yet.</p>
            )}
          </Reveal>
        </div>
      </div>
    </Fold>
  );
}
