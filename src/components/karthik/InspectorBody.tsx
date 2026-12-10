// Decision inspector content (DESIGN.md §5 order): verdict → reason (verbatim) → news → rule checks →
// broker record → outcome → learning update → cost of this decision. Server component.
import type { ReactNode } from "react";
import type { DecisionDetail } from "@/queries/trades";
import { D } from "@/lib/money";
import { fmtBoth, fmtDay, fmtNum, fmtPct, fmtUsd } from "../format";
import { ExternalIcon, StatusIcon } from "../ui/icons";
import { Delta, Mono } from "../ui/primitives";

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-4 py-4">
      <h3 className="mb-2 text-[15px] leading-5 font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[136px_1fr] gap-2 py-1 text-[13px] leading-[18px]">
      <dt className="text-ink-2">{k}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </div>
  );
}

const nf = (v: number | null, dp = 2) => (v === null ? "—" : v.toFixed(dp));

export function InspectorBody({ d }: { d: DecisionDetail }) {
  const entry = d.intents.find((i) => i.purpose === "entry") ?? d.intents[0];
  return (
    <div>
      <div className="border-b border-line px-4 py-4">
        <p className="font-mono text-[15px] font-medium">{d.verdict}</p>
        <p className="mt-1 text-[12px] text-ink-2">
          {d.pctOfEquityAtEntry ? `${fmtPct(d.pctOfEquityAtEntry, 1)} of the portfolio at entry · ` : ""}
          Status: {d.status}
          {d.policyVersion ? (
            <>
              {" "}· policy <Mono>v{d.policyVersion}</Mono>
            </>
          ) : null}
        </p>
        {d.brokerMismatch ? (
          <p role="alert" className="mt-2 flex gap-2 text-[13px]">
            <StatusIcon level="warning" className="mt-0.5" /> Broker mismatch: {d.brokerMismatch}
          </p>
        ) : null}
      </div>

      <Block title={d.kind === "position" ? "Reason (as recorded)" : "Why there was no trade"}>
        <blockquote className="m-0 border-l-2 border-brand pl-3 whitespace-pre-wrap">{d.reason || "No reason recorded."}</blockquote>
      </Block>

      <Block title="News event">
        {d.news ? (
          <>
            <p className="font-medium">{d.news.headline}</p>
            <dl className="mt-2">
              <Row k="Source">
                {d.news.source ?? "Unknown"}
                {d.news.sourceKind ? <span className="text-ink-2"> ({d.news.sourceKind})</span> : null}
              </Row>
              <Row k="Published">{fmtBoth(d.news.publishedAt)}</Row>
              <Row k="Retrieved">{fmtBoth(d.news.retrievedAt)}</Row>
              <Row k="Credibility at entry">
                {d.credibilityAtEntry ? (
                  <>
                    <span className="tnum">{D(d.credibilityAtEntry.value).toFixed(3)}</span>{" "}
                    <span className="text-ink-2">({d.credibilityAtEntry.basis})</span>
                  </>
                ) : (
                  "Unknown"
                )}
              </Row>
            </dl>
            <a href={d.news.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center gap-1">
              Open the original <ExternalIcon />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </>
        ) : (
          <p className="text-ink-2">No news event is linked to this record.</p>
        )}
        {d.assessment?.evidenceQuote ? (
          <figure className="m-0 mt-3">
            <figcaption className="text-[12px] text-ink-2">
              Evidence quote {d.assessment.evidenceVerified ? "(verified verbatim in the source)" : "(NOT verified in the source)"}
            </figcaption>
            <blockquote className="m-0 mt-1 border-l-2 border-line pl-3 text-[13px] whitespace-pre-wrap">{d.assessment.evidenceQuote}</blockquote>
          </figure>
        ) : null}
        {d.assessment ? (
          <dl className="mt-3">
            <Row k="Assessment">
              {[d.assessment.category, d.assessment.direction].filter(Boolean).join(" · ") || "—"}
              {d.assessment.injectionSuspected ? <span className="ml-1 text-loss-ink">· instructions detected in text</span> : null}
            </Row>
            {d.assessment.mechanism ? <Row k="Mechanism">{d.assessment.mechanism}</Row> : null}
            <Row k="Model">
              <Mono>{d.assessment.model ?? "—"}</Mono> · <Mono>{d.assessment.promptVersion}</Mono>
            </Row>
          </dl>
        ) : null}
      </Block>

      {d.candidate ? (
        <Block title="Score">
          <p className="tnum">
            {D(d.candidate.score).toFixed(3)} against a threshold of {D(d.candidate.threshold).toFixed(3)} →{" "}
            <strong className="font-semibold">{d.candidate.decision === "trade" ? "trade" : "reject"}</strong>
            <span className="text-ink-2"> · scored {fmtBoth(d.candidate.scoredAt)}</span>
          </p>
          {d.candidate.factors.length ? (
            <table className="mt-2 w-full border-collapse text-[13px]">
              <caption className="sr-only">Score factors</caption>
              <thead>
                <tr className="text-[12px] text-ink-2">
                  <th scope="col" className="py-1 text-left font-medium">Factor</th>
                  <th scope="col" className="py-1 text-right font-medium">Value</th>
                  <th scope="col" className="py-1 text-right font-medium">Weight</th>
                </tr>
              </thead>
              <tbody>
                {d.candidate.factors.map((f) => (
                  <tr key={f.name} className="border-t border-line">
                    <td className="py-1">{f.name.replace(/_/g, " ")}</td>
                    <td className="tnum py-1 text-right">{nf(f.value)}</td>
                    <td className="tnum py-1 text-right">{nf(f.weight)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </Block>
      ) : null}

      <Block title="Rule checks">
        {entry && entry.checks.length ? (
          <ul className="space-y-1.5">
            {entry.checks.map((c, i) => (
              <li key={`${c.check}-${i}`} className="flex gap-2 text-[13px]">
                <StatusIcon level={c.passed ? "ok" : "critical"} className="mt-0.5" />
                <span>
                  <span className="font-medium">{c.passed ? "Pass" : "Fail"}: {c.check.replace(/_/g, " ")}</span>
                  {c.detail ? <span className="block text-ink-2">{c.detail}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-2">{d.kind === "rejected" ? "Rejected at scoring; no order was proposed, so no risk checks ran." : "No risk-check record found for this trade."}</p>
        )}
        <dl className="mt-3">
          <Row k="Policy in force">{d.policyVersion ? <Mono>v{d.policyVersion}</Mono> : "Unknown"}</Row>
          {d.entrySession ? <Row k="Entry session">{fmtDay(d.entrySession)} (US/Eastern, day 1)</Row> : null}
          {d.deadlineAt ? <Row k="Sell by">{fmtBoth(d.deadlineAt)}</Row> : null}
        </dl>
      </Block>

      {d.kind === "position" ? (
        <Block title="Broker record">
          {d.orders.length === 0 && d.fills.length === 0 ? (
            <p className="text-ink-2">No broker orders recorded for this position.</p>
          ) : (
            <div className="space-y-3">
              {d.orders.map((o) => (
                <dl key={o.id} className="rounded-md border border-line px-3 py-2">
                  <Row k="Order">
                    <Mono>{o.id}</Mono>
                  </Row>
                  <Row k="Client order id">
                    <Mono>{o.clientOrderId}</Mono>
                  </Row>
                  <Row k="Order">
                    {o.side} {o.type} {o.qty ?? "?"}
                    {o.limitPrice ? ` @ ${fmtUsd(o.limitPrice)}` : ""} · {o.status}
                  </Row>
                  <Row k="Filled">
                    <span className="tnum">
                      {fmtNum(o.filledQty, 0)}
                      {o.filledAvgPrice ? ` @ ${fmtUsd(o.filledAvgPrice)}` : ""}
                    </span>
                  </Row>
                  {o.submittedAt ? <Row k="Submitted">{fmtBoth(o.submittedAt)}</Row> : null}
                </dl>
              ))}
              {d.fills.length ? (
                <table className="w-full border-collapse text-[13px]">
                  <caption className="mb-1 text-left text-[12px] text-ink-2">Fills (from the broker activity feed)</caption>
                  <tbody>
                    {d.fills.map((f) => (
                      <tr key={f.id} className="border-t border-line">
                        <td className="py-1">{f.side}</td>
                        <td className="tnum py-1 text-right">{fmtNum(f.qty, 0)}</td>
                        <td className="tnum py-1 text-right">{fmtUsd(f.price)}</td>
                        <td className="tnum py-1 pl-2 text-right text-[12px] text-ink-2">{fmtBoth(f.at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </div>
          )}
        </Block>
      ) : null}

      {d.outcome ? (
        <Block title="Outcome">
          <dl>
            <Row k="Entry">{d.outcome.entryAvgPrice ? fmtUsd(d.outcome.entryAvgPrice) : "Not filled"}</Row>
            <Row k="Exit">{d.outcome.exitAvgPrice ? fmtUsd(d.outcome.exitAvgPrice) : d.status === "closed" ? "Unknown" : "Still held"}</Row>
            <Row k="Result">
              {d.outcome.realizedPnl !== null ? <Delta abs={d.outcome.realizedPnl} pct={d.outcome.returnPct} /> : <span className="text-ink-2">Not realised yet</span>}
            </Row>
            <Row k="Exit reason">{d.outcome.exitReason ? d.outcome.exitReason.replace(/_/g, " ") : "—"}</Row>
            {d.outcome.openedAt ? <Row k="Opened">{fmtBoth(d.outcome.openedAt)}</Row> : null}
            {d.outcome.closedAt ? <Row k="Closed">{fmtBoth(d.outcome.closedAt)}</Row> : null}
          </dl>
        </Block>
      ) : null}

      {d.learning ? (
        <Block title="Learning update">
          <p className="tnum">
            Source weight {D(d.learning.prev).toFixed(3)} → {D(d.learning.next).toFixed(3)}{" "}
            <span className="text-ink-2">(outcome score {D(d.learning.outcome).toFixed(2)})</span>
          </p>
          <p className="mt-1 text-ink-2">{d.learning.reason}</p>
        </Block>
      ) : null}

      <Block title="Cost of this decision">
        {d.cost ? (
          <p className="tnum">
            {fmtUsd(d.cost.costUsd, 4)} · {d.cost.inputTokens.toLocaleString("en-US")} input / {d.cost.outputTokens.toLocaleString("en-US")} output tokens ·{" "}
            <Mono>{d.cost.model}</Mono>
            <span className="block text-[12px] text-ink-2">Price basis: {d.cost.pricingRef}</span>
          </p>
        ) : (
          <p className="text-ink-2">No AI usage record is linked to this decision.</p>
        )}
      </Block>
    </div>
  );
}
