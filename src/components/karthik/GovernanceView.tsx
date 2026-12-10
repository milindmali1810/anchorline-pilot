// Governance: active policy, version timeline, inbound instruction emails, rule compliance per trade.
import Link from "next/link";
import type { GovernanceVM } from "@/queries/governance";
import { fmtBoth, fmtIst } from "../format";
import { StatusIcon } from "../ui/icons";
import { Badge, EmptyState, Mono, Panel, Section, TableWrap, td, tdNum, th, thNum, trRow } from "../ui/primitives";

const KEY_RULES = [
  ["max_position_pct", "Largest position", "%"],
  ["target_position_pct", "Target size", "%"],
  ["cash_reserve_pct", "Cash reserve", "%"],
  ["max_hold_trading_days", "Hold limit", " trading days"],
  ["entry_threshold", "Entry score threshold", ""],
  ["stop_loss_pct", "Stop loss", "%"],
  ["take_profit_pct", "Take profit", "%"],
  ["daily_loss_limit_pct", "Daily loss limit", "%"],
  ["entry_window_et", "Entry window (ET)", ""],
  ["trading_halted", "Trading halted", ""],
  ["blocked_symbols", "Blocked tickers", ""],
  ["report_time_ist", "Daily report (IST)", ""],
] as const;

function show(v: unknown, unit: string): string {
  if (v === undefined) return "—";
  if (Array.isArray(v)) return v.length === 0 ? "none" : v.join(unit === "%" ? "–" : ", ") + (unit === "%" ? "%" : "");
  if (typeof v === "boolean") return v ? "yes" : "no";
  return `${String(v)}${unit}`;
}

const STATUS_TEXT: Record<string, string> = {
  applied: "Applied",
  ignored: "Received, not a policy change",
  rejected: "Rejected",
  quarantined: "Quarantined (failed authentication)",
  clarification_requested: "Clarification requested",
  error: "Processing error",
};

export function GovernanceView({ d }: { d: GovernanceVM }) {
  const active = d.policies.find((p) => p.active) ?? null;
  return (
    <>
      <Section id="policy" title="Policy in force" description="The rules the trading engine checks before every order. Changes come only from authenticated instructions and are versioned.">
        {active ? (
          <Panel title={`Version ${active.version}`} meta={`Effective ${fmtBoth(active.effectiveAt)} · ${active.source === "default" ? "baseline" : active.source}`}>
            <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
              {KEY_RULES.map(([k, label, unit]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-line py-1">
                  <dt className="text-ink-2">{label}</dt>
                  <dd className="tnum m-0 text-right">{show(active.params[k], unit)}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-[12px] text-ink-2">{active.reason}</p>
          </Panel>
        ) : (
          <EmptyState title="No policy recorded">The baseline policy (version 1) is written by the database migration. Until then no trade can be checked.</EmptyState>
        )}
      </Section>

      <Section id="timeline" title="Policy versions" description="Newest first. Each change shows what moved and the first decision made under it.">
        {d.policies.length === 0 ? (
          <EmptyState title="Baseline only">No policy versions yet.</EmptyState>
        ) : (
          <ol className="relative ml-2 border-l border-line">
            {d.policies.map((p) => (
              <li key={p.version} className="relative pb-5 pl-5">
                <span aria-hidden="true" className={`absolute top-1.5 -left-[5px] h-2.5 w-2.5 rounded-full ${p.active ? "bg-brand" : "bg-baseline"}`} />
                <div className="flex flex-wrap items-baseline gap-2">
                  <Mono>v{p.version}</Mono>
                  {p.active ? <Badge tone="brand">In force</Badge> : null}
                  <Badge>{p.source === "default" ? "Baseline" : p.source === "email" ? "Karthik’s email" : "System"}</Badge>
                  <span className="tnum text-[12px] text-ink-2">effective {fmtBoth(p.effectiveAt)}</span>
                </div>
                <p className="mt-1">{p.reason}</p>
                {p.changes.length ? (
                  <ul className="mt-1 list-disc pl-5 text-[13px]">
                    {p.changes.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                ) : p.source === "default" ? null : (
                  <p className="text-[13px] text-ink-2">No parameter differences from the previous version.</p>
                )}
                <p className="mt-1 text-[12px] text-ink-2">
                  {p.firstDecisionAt ? `Applied from the decision scored ${fmtIst(p.firstDecisionAt)}` : "No decision made under this version yet"}
                </p>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section id="emails" title="Inbound instructions" description="Emails to the system mailbox. Only messages that pass sender authentication can change the policy; everything else is logged, never acted on.">
        {d.emails.length === 0 ? (
          <EmptyState title="No emails received yet">Instruction emails from the authorised sender appear here with their authentication result and what changed.</EmptyState>
        ) : (
          <TableWrap label="Inbound emails">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className={`${th} sticky-col`}>Received</th>
                  <th scope="col" className={th}>From · subject</th>
                  <th scope="col" className={th}>Authentication</th>
                  <th scope="col" className={th}>Status</th>
                  <th scope="col" className={th}>What changed</th>
                </tr>
              </thead>
              <tbody>
                {d.emails.map((e) => (
                  <tr key={e.id} className={`${trRow} bg-surface`}>
                    <td className={`${td} sticky-col tnum whitespace-nowrap`}>{fmtIst(e.receivedAt)}</td>
                    <td className={td}>
                      <span className="block font-mono text-[12px]">{e.from ?? "unknown sender"}</span>
                      {e.subject ?? "(no subject)"}
                    </td>
                    <td className={td}>
                      <span className="inline-flex items-center gap-1">
                        <StatusIcon level={e.authenticated ? "ok" : "critical"} />
                        {e.authenticated ? "Passed" : "Failed"}
                      </span>
                      <span className="block text-[12px] text-ink-2">{e.authVerdict}</span>
                    </td>
                    <td className={td}>{STATUS_TEXT[e.status] ?? e.status}</td>
                    <td className={td}>
                      {e.policyVersion ? (
                        <>
                          Policy <Mono>v{e.policyVersion}</Mono>.{" "}
                        </>
                      ) : null}
                      {e.decisionSummary ?? (e.processedAt ? "" : "Not processed yet")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="compliance" title="Rule compliance per trade" description="Risk checks recorded on each entry order before it was sent to the broker.">
        {d.compliance.length === 0 ? (
          <EmptyState title="No trades yet — the pilot starts 14 Dec 2026">Each entry will list how many rule checks ran and whether any failed.</EmptyState>
        ) : (
          <TableWrap label="Rule compliance per trade">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className={`${th} sticky-col`}>Ticker</th>
                  <th scope="col" className={th}>Opened</th>
                  <th scope="col" className={th}>Policy</th>
                  <th scope="col" className={thNum}>Checks</th>
                  <th scope="col" className={th}>Result</th>
                </tr>
              </thead>
              <tbody>
                {d.compliance.map((c) => (
                  <tr key={c.positionId} className={`${trRow} bg-surface`}>
                    <td className={`${td} sticky-col`}>
                      <Link href={`/karthik/trades/${c.positionId}`} className="font-mono text-[12px]">{c.symbol}</Link>
                    </td>
                    <td className={`${td} tnum whitespace-nowrap`}>{c.openedAt ? fmtIst(c.openedAt) : "—"}</td>
                    <td className={td}><Mono>v{c.policyVersion}</Mono></td>
                    <td className={tdNum}>{c.checks}</td>
                    <td className={td}>
                      <span className="inline-flex items-center gap-1">
                        <StatusIcon level={c.failed === 0 && !c.blocked ? "ok" : "critical"} />
                        {c.failed === 0 && !c.blocked ? "All passed" : `${c.failed} failed${c.blocked ? " · blocked" : ""}`}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </>
  );
}
