// Intelligence: news ingested, assessments, rejected opportunities, source credibility + learning history.
import Link from "next/link";
import type { IntelligenceVM, SourceVM } from "@/queries/intelligence";
import { D } from "@/lib/money";
import { fmtBoth, fmtIst, fmtSignedPct } from "../format";
import { ExternalIcon, StatusIcon } from "../ui/icons";
import { Kpi, KpiStrip } from "../ui/kpi";
import { Badge, EmptyState, Mono, Section, TableWrap, td, tdNum, th, thNum, trRow } from "../ui/primitives";

/** Sequential blue ramp cell (DESIGN.md §3.3) for weight in [0,1]; text stays in ink. */
function weightStyle(v: string): React.CSSProperties {
  const ramp = [1, 2, 3, 4, 5, 6].map((n) => `var(--seq-${n})`);
  const i = Math.max(0, Math.min(ramp.length - 1, Math.floor(Number(v) * ramp.length)));
  return { background: ramp[i], color: i >= 3 ? "var(--on-dark)" : "var(--ink)" };
}

/** Diverging cell for avg return: loss ← neutral → gain, symmetric ±5%. */
function returnStyle(v: string | null): React.CSSProperties {
  if (v === null) return {};
  const x = Math.max(-1, Math.min(1, Number(v) / 5));
  const pct = Math.round(Math.abs(x) * 60);
  const pole = x >= 0 ? "var(--gain)" : "var(--loss)";
  return { background: `color-mix(in oklab, ${pole} ${pct}%, var(--div-mid))`, color: pct > 35 ? "var(--on-dark)" : "var(--ink)" };
}

function Spark({ s }: { s: SourceVM }) {
  const pts = [Number(s.prior), ...s.history.map((h) => Number(h.score))];
  if (pts.length < 2) return <span className="text-[12px] text-ink-2">No updates</span>;
  const w = 80;
  const h = 20;
  const min = Math.min(...pts, 0.2);
  const max = Math.max(...pts, 0.9);
  const path = pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${((i / (pts.length - 1)) * w).toFixed(1)},${(h - ((p - min) / (max - min || 1)) * h).toFixed(1)}`)
    .join(" ");
  return (
    <svg width={w} height={h} role="img" aria-label={`Weight moved from ${pts[0].toFixed(2)} to ${pts[pts.length - 1].toFixed(2)} over ${pts.length - 1} updates`}>
      <path d={path} fill="none" stroke="var(--brand)" strokeWidth={1.5} />
    </svg>
  );
}

export function IntelligenceView({ d }: { d: IntelligenceVM }) {
  return (
    <>
      <KpiStrip label="Intelligence totals" cols="md:grid-cols-4">
        <Kpi label="News events ingested" value={d.totals.events} title="count(news_events)" />
        <Kpi label="Assessed by the model" value={d.totals.assessed} title="count(event_assessments)" />
        <Kpi label="Opportunities traded" value={d.totals.traded} title="candidates with decision 'trade'" />
        <Kpi label="Opportunities rejected" value={d.totals.rejected} title="candidates with decision 'reject'" />
      </KpiStrip>

      <Section id="sources" title="Source credibility" description="How far each news source is trusted. Weights start at a documented prior and move with each closed trade’s result, bounded to 0.2–0.9.">
        {d.sources.length === 0 ? (
          <EmptyState title="No sources configured">Sources are seeded by the database migration.</EmptyState>
        ) : (
          <TableWrap label="Source credibility table">
            <table className="w-full border-collapse">
              <caption className="sr-only">Source credibility, sorted by current weight</caption>
              <thead>
                <tr>
                  <th scope="col" className={`${th} sticky-col`}>Source</th>
                  <th scope="col" className={th}>Type</th>
                  <th scope="col" className={thNum}>Trades</th>
                  <th scope="col" className={thNum}>Wins / losses</th>
                  <th scope="col" className={thNum}>Avg return</th>
                  <th scope="col" className={thNum}>Weight</th>
                  <th scope="col" className={thNum}>Prior</th>
                  <th scope="col" className={th}>Change</th>
                  <th scope="col" className={th}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {d.sources.map((s) => (
                  <tr key={s.id} className={`${trRow} bg-surface`}>
                    <td className={`${td} sticky-col`}>
                      {s.name}
                      <span className="block"><Mono>{s.id}</Mono></span>
                    </td>
                    <td className={td}>{s.kind}</td>
                    <td className={tdNum}>{s.tradesDriven}</td>
                    <td className={tdNum}>
                      {s.wins} / {s.losses}
                    </td>
                    <td className={tdNum} style={returnStyle(s.avgReturnPct)}>
                      {s.avgReturnPct === null ? "—" : fmtSignedPct(s.avgReturnPct)}
                    </td>
                    <td className={tdNum} style={weightStyle(s.credibility)}>
                      {s.credibility}
                    </td>
                    <td className={tdNum}>{s.prior}</td>
                    <td className={td}>
                      <Spark s={s} />
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{fmtIst(s.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {d.sources.every((s) => s.tradesDriven === 0) ? (
          <p className="mt-2 text-[12px] text-ink-2">No closed trades yet, so every weight is still at its prior.</p>
        ) : null}
      </Section>

      <Section id="events" title="Recent news events" description="What was read, and what happened to it: traded, rejected with a reason, or not assessed.">
        {d.events.length === 0 ? (
          <EmptyState title="No news ingested yet">News collection starts before the first pilot session on 14 Dec 2026. Each event appears here with its source and outcome.</EmptyState>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {d.events.map((e) => (
              <li key={e.id} className="px-4 py-3">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <time className="tnum text-[12px] text-ink-2" dateTime={e.publishedAt} title={fmtBoth(e.publishedAt)}>
                    {fmtIst(e.publishedAt)}
                  </time>
                  <Badge>{e.source}</Badge>
                  {e.symbols.slice(0, 4).map((s) => (
                    <Mono key={s}>{s}</Mono>
                  ))}
                  <Badge tone={e.outcome === "traded" ? "brand" : e.outcome === "rejected" ? "warning" : "neutral"}>
                    {e.outcome === "traded" ? "Traded" : e.outcome === "rejected" ? "Rejected" : e.outcome === "assessed" ? "Assessed" : "Not assessed"}
                  </Badge>
                </div>
                <a href={e.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-baseline gap-1">
                  {e.headline} <ExternalIcon className="self-center" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
                {e.outcomeDetail ? <p className="mt-1 text-[13px] text-ink-2">Reason: {e.outcomeDetail}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="rejected" title="Rejected opportunities" description="Scored but not traded, with the recorded reason.">
        {d.rejected.length === 0 ? (
          <EmptyState title="No rejected opportunities yet">Every scored opportunity that does not become a trade is listed here with its score and reason.</EmptyState>
        ) : (
          <TableWrap label="Rejected opportunities">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className={`${th} sticky-col`}>Ticker</th>
                  <th scope="col" className={th}>Scored</th>
                  <th scope="col" className={thNum}>Score / threshold</th>
                  <th scope="col" className={th}>Reason</th>
                  <th scope="col" className={th}>News</th>
                </tr>
              </thead>
              <tbody>
                {d.rejected.map((r) => (
                  <tr key={r.id} className={`${trRow} bg-surface`}>
                    <td className={`${td} sticky-col`}>
                      <Link href={`/karthik/trades/${r.id}`} className="font-mono text-[12px]">
                        {r.symbol}
                      </Link>
                    </td>
                    <td className={`${td} tnum whitespace-nowrap`}>{fmtIst(r.at)}</td>
                    <td className={tdNum}>
                      {D(r.score).toFixed(2)} / {D(r.threshold).toFixed(2)}
                    </td>
                    <td className={td}>{r.reason}</td>
                    <td className={`${td} max-w-[320px]`}>
                      <span className="line-clamp-2">{r.headline}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="assessments" title="Model assessments" description="The model’s structured reading of each event. Evidence quotes are checked verbatim against the source before use.">
        {d.assessments.length === 0 ? (
          <EmptyState title="No assessments yet">Each assessed event appears here with its category, direction and whether its evidence quote was verified.</EmptyState>
        ) : (
          <TableWrap label="Model assessments">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th scope="col" className={`${th} sticky-col`}>Ticker</th>
                  <th scope="col" className={th}>When</th>
                  <th scope="col" className={th}>Category · direction</th>
                  <th scope="col" className={thNum}>Materiality</th>
                  <th scope="col" className={thNum}>Confidence</th>
                  <th scope="col" className={th}>Evidence</th>
                  <th scope="col" className={th}>Headline</th>
                </tr>
              </thead>
              <tbody>
                {d.assessments.map((a) => (
                  <tr key={a.id} className={`${trRow} bg-surface`}>
                    <td className={`${td} sticky-col`}><Mono>{a.symbol ?? "—"}</Mono></td>
                    <td className={`${td} tnum whitespace-nowrap`}>{fmtIst(a.at)}</td>
                    <td className={td}>{[a.category, a.direction].filter(Boolean).join(" · ") || "—"}</td>
                    <td className={tdNum}>{a.materiality ? D(a.materiality).toFixed(2) : "—"}</td>
                    <td className={tdNum}>{a.confidence ? D(a.confidence).toFixed(2) : "—"}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      <span className="inline-flex items-center gap-1">
                        <StatusIcon level={a.injectionSuspected ? "critical" : a.evidenceVerified ? "ok" : "warning"} />
                        {a.injectionSuspected ? "Injection suspected" : a.evidenceVerified ? "Verified" : "Not verified"}
                      </span>
                      {a.rejectedReason ? <span className="block text-[12px] text-ink-2">{a.rejectedReason}</span> : null}
                    </td>
                    <td className={`${td} max-w-[320px]`}><span className="line-clamp-2">{a.headline}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section id="learning" title="Learning history" description="Every change to a source weight, with the trade that caused it.">
        {d.learning.length === 0 ? (
          <EmptyState title="No learning updates yet">A source’s weight changes once a trade it triggered closes. The first updates are expected during the pilot week.</EmptyState>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {d.learning.map((l) => (
              <li key={`${l.sourceId}-${l.positionId}`} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:gap-4">
                <span className="tnum w-36 shrink-0 text-[12px] text-ink-2">{fmtIst(l.at)}</span>
                <span className="w-48 shrink-0"><Mono>{l.sourceId}</Mono></span>
                <span className="tnum w-40 shrink-0">
                  {l.prev} → {l.next}
                </span>
                <span className="min-w-0 flex-1">
                  <Link href={`/karthik/trades/${l.positionId}`} className="font-mono text-[12px]">{l.symbol}</Link>{" "}
                  <span className="text-ink-2">{l.reason}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
