// Operations & Cost: daily + cumulative cost, cost basis, AI usage by model, job heartbeat, incidents, reports.
import type { OperationsVM } from "@/queries/operations";
import { CostPanel } from "../charts/panels";
import { fmtBoth, fmtDay, fmtDuration, fmtIst, fmtNum, fmtUsd } from "../format";
import { StatusIcon } from "../ui/icons";
import { Kpi, KpiStrip } from "../ui/kpi";
import { Badge, EmptyState, Mono, Section, TableWrap, td, tdNum, th, thNum, trRow } from "../ui/primitives";

const BASIS: Record<string, string> = {
  billed: "Billed",
  measured: "Measured",
  estimate: "Estimate",
  free_tier_confirmed: "Free tier (confirmed)",
  unknown: "UNKNOWN",
};

export function OperationsView({ d }: { d: OperationsVM }) {
  const failing = d.jobs.filter((j) => j.status === "error").length;
  const lastReport = d.reports.find((r) => r.kind === "daily_report" && r.status === "sent") ?? null;
  return (
    <>
      <KpiStrip label="Cost totals" cols="md:grid-cols-4">
        <Kpi label="Running cost to date" value={fmtUsd(d.totalToDate)} context={d.anyUnknown ? "Known amounts only; some costs UNKNOWN" : "All recorded amounts"} title="Cumulative sum of daily known costs" />
        <Kpi label="Cost per completed trade" value={d.costPerTrade ? fmtUsd(d.costPerTrade) : "—"} context={`${d.completed} completed`} title="Cost to date / completed trades" />
        <Kpi
          label="Job health"
          value={d.jobs.length === 0 ? "No runs" : failing ? `${failing} failing` : "All OK"}
          status={d.jobs.length === 0 ? null : failing ? { level: "critical", word: "Attention needed" } : { level: "ok", word: "Running" }}
          title="Latest job_runs status per job"
        />
        <Kpi label="Last daily report" value={lastReport?.sentAt ? fmtIst(lastReport.sentAt) : "Not sent yet"} context={lastReport ? lastReport.subject : "First report after the 14 Dec session"} />
      </KpiStrip>

      <Section id="cost" title="Daily running cost" description="AI calls are metered per call from the API’s token counts; other costs are entered per day with their basis. Unknown is never shown as zero.">
        <CostPanel daily={d.daily} />
      </Section>

      <Section id="basis" title="Cost entries and basis" description="Non-AI costs, each with how the amount is known.">
        {d.entries.length === 0 ? (
          <EmptyState title="No non-AI cost entries yet">Hosting, database, email and data-feed costs are recorded per day with a basis: billed, measured, estimate, free tier (confirmed) or UNKNOWN.</EmptyState>
        ) : (
          <TableWrap label="Cost entries">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className={`${th} sticky-col`}>Day (IST)</th>
                  <th scope="col" className={th}>Category</th>
                  <th scope="col" className={thNum}>Amount</th>
                  <th scope="col" className={th}>Basis</th>
                  <th scope="col" className={th}>Note</th>
                </tr>
              </thead>
              <tbody>
                {d.entries.map((e) => (
                  <tr key={`${e.day}-${e.category}`} className={`${trRow} bg-surface`}>
                    <td className={`${td} sticky-col whitespace-nowrap`}>{fmtDay(e.day)}</td>
                    <td className={td}>{e.category}</td>
                    <td className={tdNum}>{e.amount === null ? <strong className="font-semibold">UNKNOWN</strong> : fmtUsd(e.amount)}</td>
                    <td className={td}>
                      <Badge tone={e.basis === "unknown" ? "warning" : "neutral"}>{BASIS[e.basis] ?? e.basis}</Badge>
                    </td>
                    <td className={td}>{e.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="ai" title="AI usage by model" description="Token counts and cost per model, with the price reference used.">
        {d.byModel.length === 0 ? (
          <EmptyState title="No AI calls recorded yet">Each model call is stored with its input and output tokens and its cost.</EmptyState>
        ) : (
          <TableWrap label="AI usage by model">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className={`${th} sticky-col`}>Model</th>
                  <th scope="col" className={thNum}>Calls</th>
                  <th scope="col" className={thNum}>Input tokens</th>
                  <th scope="col" className={thNum}>Output tokens</th>
                  <th scope="col" className={thNum}>Cache reads</th>
                  <th scope="col" className={thNum}>Cost</th>
                  <th scope="col" className={th}>Price basis</th>
                </tr>
              </thead>
              <tbody>
                {d.byModel.map((m) => (
                  <tr key={m.model} className={`${trRow} bg-surface`}>
                    <td className={`${td} sticky-col`}><Mono>{m.model}</Mono></td>
                    <td className={tdNum}>{m.calls}</td>
                    <td className={tdNum}>{fmtNum(m.inputTokens, 0)}</td>
                    <td className={tdNum}>{fmtNum(m.outputTokens, 0)}</td>
                    <td className={tdNum}>{fmtNum(m.cacheReadTokens, 0)}</td>
                    <td className={tdNum}>{fmtUsd(m.costUsd, 4)}</td>
                    <td className={`${td} text-[12px] text-ink-2`}>{m.pricingRefs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {d.byPurpose.length ? (
          <p className="mt-2 text-[12px] text-ink-2">
            By purpose: {d.byPurpose.map((p) => `${p.purpose} ${fmtUsd(p.costUsd, 4)} (${p.calls})`).join(" · ")}
          </p>
        ) : null}
      </Section>

      <Section id="jobs" title="Scheduled jobs" description="Heartbeat of every job: last run, how long it took, and whether it succeeded. Failures are listed first.">
        {d.jobs.length === 0 ? (
          <EmptyState title="No job runs recorded yet">Once the scheduler starts, each job (news scan, decision run, exit sweep, inbox check, daily report) reports every run here.</EmptyState>
        ) : (
          <TableWrap label="Scheduled jobs">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className={`${th} sticky-col`}>Job</th>
                  <th scope="col" className={th}>Status</th>
                  <th scope="col" className={th}>Last run</th>
                  <th scope="col" className={thNum}>Duration</th>
                  <th scope="col" className={th}>Last success</th>
                  <th scope="col" className={thNum}>Errors 24 h</th>
                  <th scope="col" className={th}>Next run</th>
                </tr>
              </thead>
              <tbody>
                {d.jobs.map((j) => (
                  <tr key={j.job} className={`${trRow} bg-surface`}>
                    <td className={`${td} sticky-col`}><Mono>{j.job}</Mono></td>
                    <td className={td}>
                      <span className="inline-flex items-center gap-1">
                        <StatusIcon level={j.status === "error" ? "critical" : j.status === "ok" ? "ok" : j.status === "running" ? "unknown" : "warning"} />
                        {j.status === "ok" ? "OK" : j.status === "error" ? "Failed" : j.status === "running" ? "Running" : "Skipped"}
                      </span>
                      {j.error ? <span className="block max-w-[320px] text-[12px] text-ink-2">{j.error}</span> : null}
                    </td>
                    <td className={`${td} tnum whitespace-nowrap`} title={fmtBoth(j.startedAt)}>{fmtIst(j.startedAt)} <span className="text-ink-2">({j.trigger})</span></td>
                    <td className={tdNum}>{fmtDuration(j.durationMs)}</td>
                    <td className={`${td} tnum whitespace-nowrap`}>{j.lastOkAt ? fmtIst(j.lastOkAt) : "Never"}</td>
                    <td className={tdNum}>{j.errors24h}</td>
                    <td className={`${td} whitespace-nowrap`}>{j.nextRunAt ? fmtIst(j.nextRunAt) : <span className="text-ink-2">Not recorded</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="incidents" title="Incidents" description="Problems the system recorded, unresolved first.">
        {d.incidents.length === 0 ? (
          <p className="flex items-center gap-2 rounded-md border border-line bg-surface px-4 py-3">
            <StatusIcon level="ok" /> No incidents recorded.
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {d.incidents.map((i) => (
              <li key={i.id} className="flex gap-2 px-4 py-3">
                <StatusIcon level={i.resolvedAt ? "ok" : i.severity === "critical" || i.severity === "high" ? "critical" : i.severity === "medium" ? "serious" : "warning"} className="mt-0.5" />
                <div>
                  <p>
                    <span className="font-medium">{i.kind.replace(/_/g, " ")}</span> <span className="text-ink-2">· {i.severity}{i.resolvedAt ? ` · resolved ${fmtIst(i.resolvedAt)}` : " · open"}</span>
                  </p>
                  <p className="text-ink-2">{i.message}</p>
                  <p className="tnum text-[12px] text-ink-2">{fmtBoth(i.at)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="reports" title="Email reports archive" description="Reports and acknowledgements the system sent, with their full text.">
        {d.reports.length === 0 ? (
          <EmptyState title="No reports sent yet">The first daily report is sent after the first pilot session.</EmptyState>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {d.reports.map((r) => (
              <li key={r.id} className="px-4 py-3">
                <details>
                  <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
                    <Badge>{r.kind.replace(/_/g, " ")}</Badge>
                    <span className="font-medium">{r.subject}</span>
                    <span className="inline-flex items-center gap-1 text-[12px] text-ink-2">
                      <StatusIcon level={r.status === "sent" ? "ok" : r.status === "failed" ? "critical" : "unknown"} />
                      {r.status}
                      {r.sentAt ? ` ${fmtIst(r.sentAt)}` : ` (created ${fmtIst(r.createdAt)})`}
                    </span>
                  </summary>
                  {r.lastError ? <p className="mt-2 text-loss-ink">Last error: {r.lastError}</p> : null}
                  <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-surface-2 p-3 font-mono text-[12px] leading-4 whitespace-pre-wrap">{r.bodyText}</pre>
                </details>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
