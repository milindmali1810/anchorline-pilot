// Daily and final reports (owner: Security). DETERMINISTIC: built only from DB records, no LLM.
// Loaders (SQL) are separate from renderers (pure functions of ReportData) so formatting is testable.
import { IMMUTABLE } from "@/contracts/policy";
import { D, usd } from "@/lib/money";
import { dateIn, ET, fmtEt, fmtIst, IST, zonedToUtc } from "@/lib/time";
import { q } from "@/lib/db";

export interface Snapshot {
  taken_at: string;
  equity: string;
  cash: string;
  long_market_value: string;
  last_equity: string | null;
}
export interface TradeRow {
  side: "buy" | "sell";
  symbol: string;
  qty: string;
  avg_price: string;
  at: string;
  rationale: string | null;
  exit_reason: string | null;
  news_url: string | null;
  /** Rationale of the order intent behind this fill (for a sell: the plain-English exit explanation). */
  order_rationale?: string | null;
}
export interface ClosedTrade {
  symbol: string;
  entry_qty: string;
  entry_avg_price: string | null;
  exit_avg_price: string | null;
  realized_pnl: string | null;
  exit_reason: string | null;
  closed_at: string;
}
export interface OpenPosition {
  symbol: string;
  qty: string;
  entry_avg_price: string | null;
  deadline_at: string | null;
}
export interface PolicyChange {
  version: number;
  effective_at: string;
  reason: string;
}
export interface IncidentRow {
  at: string;
  severity: string;
  kind: string;
  message: string;
}
export interface ActivitySummary {
  newsEvents: number;
  assessments: number;
  candidates: number;
  traded: number;
  topRejects: { reason: string; count: number }[];
  bestScore: string | null;
  bestThreshold: string | null;
}
export interface CostLine {
  category: string;
  amount_usd: string | null;
  basis: string;
  note: string;
}
export interface CostSummary {
  label: string; // e.g. "2026-12-14 (UTC day)" or "whole pilot"
  aiUsd: string;
  aiCalls: number;
  entries: CostLine[];
}
export interface DailyReportData {
  asOf: Date;
  periodStart: Date | null; // null = no previous report
  policyVersion: number | null;
  snapshot: Snapshot | null;
  trades: TradeRow[];
  closed: ClosedTrade[];
  completedTotal: number;
  open: OpenPosition[];
  policyChanges: PolicyChange[];
  emails: { status: string; count: number }[];
  incidents: IncidentRow[];
  incidentTotal: number;
  activity: ActivitySummary;
  costs: CostSummary;
}

export const COST_CATEGORIES = ["hosting", "database", "email", "market_data", "news"];
const INITIAL = IMMUTABLE.initialCapitalUsd;
export const pilotStartUtc = () => zonedToUtc(IMMUTABLE.pilotStartSession, "09:30", ET);

const signed = (v: string) => {
  const d = D(v);
  return `${d.isNegative() ? "-" : "+"}$${usd(d.abs())}`;
};
const signedPct = (num: string, den: string | number) => {
  if (D(den).isZero()) return "n/a";
  const p = D(num).div(den).mul(100);
  return `${p.isNegative() ? "-" : "+"}${p.abs().toFixed(2)}%`;
};
const money = (v: string | null) => (v === null ? "UNKNOWN" : `$${usd(v)}`);
const qty = (v: string) => D(v).toFixed();
const one = (s: string | null, n = 110) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
/** Buy reason without the "(source, url)" aside (the link is shown on its own), so the quoted evidence and score fit. */
const buyReason = (r: string | null) => {
  const s = one((r ?? "").replace(/\s*\([^()]*https?:\/\/[^()]*\)/g, ""), 2000);
  const m = /^([^:]+): "(.*)"\. (.*)$/.exec(s);
  if (!m) return one(s, 260);
  const quote = m[2].length > 160 ? `${m[2].slice(0, 157).trimEnd()}…` : m[2];
  return `${m[1]}: "${quote}". ${one(m[3], 160)}`;
};
/** Plain-English meaning of each exit reason code (STRATEGY exits), used when no specific explanation was stored. */
const EXIT_PLAIN: Record<string, string> = {
  take_profit: "price reached the take-profit level",
  stop_loss: "price hit the stop-loss",
  trailing_stop: "price fell back to the trailing stop after a gain",
  thesis_invalidated: "the news case failed: the price fell back below its pre-news level within 30 minutes of buying, or the story was contradicted or retracted",
  time_stop: "the trade did not move within its time limit",
  holding_deadline: "reached the 3-trading-day sell-by time",
  pilot_end: "the pilot is ending: everything is sold",
  policy_change: "a verified rule change required selling",
  concentration_trim: "the position grew above the per-stock limit and was trimmed",
  drawdown_flatten: "the portfolio loss limit was hit: everything is sold",
  manual_flatten: "sold on the owner's instruction",
};
const sellReason = (t: TradeRow) => {
  const code = t.exit_reason ?? "UNKNOWN";
  const stored = /\(position [^)]+\):\s*(.+)$/.exec(t.order_rationale ?? "")?.[1];
  const why = stored ? one(stored, 200) : EXIT_PLAIN[code];
  return `exit: ${code}${why ? ` — ${why}` : ""}`;
};
/** On a day with trades, still say why the other scored ideas were not traded. */
function notTradedLines(d: DailyReportData): string[] {
  const a = d.activity;
  const L = [`Other ideas: ${Math.max(0, a.candidates - a.traded)} of ${a.candidates} scored candidates not traded (news items ${a.newsEvents}, assessed by the model ${a.assessments}).`];
  if (a.topRejects.length) L.push(`Top rejection reasons: ${a.topRejects.map((r) => `${one(r.reason, 60)} (${r.count})`).join("; ")}.`);
  return L;
}
const when = (iso: string) => `${fmtEt(new Date(iso))} / ${fmtIst(new Date(iso))}`;

function accountLines(s: Snapshot | null, completed: number): string[] {
  if (!s) return ["No portfolio snapshot recorded yet — equity, cash and P&L are UNKNOWN.", `Completed trades: ${completed} of ${IMMUTABLE.completedTradeTarget} target`];
  const cum = D(s.equity).minus(INITIAL).toString();
  const daily = s.last_equity === null ? null : D(s.equity).minus(s.last_equity).toString();
  return [
    `Equity: $${usd(s.equity)} (start $${usd(INITIAL)}) · Cash: $${usd(s.cash)} · Invested: $${usd(s.long_market_value)}`,
    `Daily P&L: ${daily === null ? "UNKNOWN" : `${signed(daily)} (${signedPct(daily, s.last_equity!)})¹`} · Cumulative P&L: ${signed(cum)} (${signedPct(cum, INITIAL)})²`,
    `Completed trades: ${completed} of ${IMMUTABLE.completedTradeTarget} target`,
  ];
}

function costLines(c: CostSummary): string[] {
  const L = [`AI (model API, ${c.aiCalls} call${c.aiCalls === 1 ? "" : "s"}): $${D(c.aiUsd).toFixed(4)} (measured per call)`];
  let total = D(c.aiUsd);
  let unknown = 0;
  const byCat = new Map(c.entries.map((e) => [e.category, e]));
  const cats = [...COST_CATEGORIES, ...c.entries.map((e) => e.category).filter((k) => !COST_CATEGORIES.includes(k))];
  for (const cat of cats) {
    const e = byCat.get(cat);
    if (!e || e.amount_usd === null) {
      unknown++;
      L.push(`${cat}: UNKNOWN${e ? ` (${one(e.note, 60)})` : " (not recorded)"}`);
    } else {
      total = total.plus(e.amount_usd);
      L.push(`${cat}: $${D(e.amount_usd).toFixed(2)} (${e.basis}${e.note ? `; ${one(e.note, 50)}` : ""})`);
    }
  }
  L.push(`Total: ${unknown ? "≥ " : ""}$${total.toFixed(4)}${unknown ? ` (${unknown} component${unknown === 1 ? "" : "s"} unknown)` : ""}`);
  return L;
}

function noTradesWhy(d: DailyReportData, pilotStarted: boolean): string[] {
  if (!pilotStarted)
    return [`The pilot has not started: the first US session is ${IMMUTABLE.pilotStartSession} (opens 09:30 ET / 20:00 IST). No orders have been placed.`];
  const a = d.activity;
  const L = [`News items ingested: ${a.newsEvents} · assessed by the model: ${a.assessments} · scored candidates: ${a.candidates} · approved to trade: ${a.traded}.`];
  if (a.candidates === 0) L.push(a.newsEvents === 0 ? "No qualifying news arrived in the period (quiet market or no source updates)." : "No news item passed the evidence/relevance stage, so nothing reached scoring.");
  if (a.bestScore !== null) L.push(`Best candidate score ${D(a.bestScore).toFixed(3)} vs threshold ${a.bestThreshold === null ? "UNKNOWN" : D(a.bestThreshold).toFixed(3)}.`);
  if (a.topRejects.length) L.push(`Top rejection reasons: ${a.topRejects.map((r) => `${one(r.reason, 60)} (${r.count})`).join("; ")}.`);
  L.push("The system does not force trades to meet the 20-trade target.");
  return L;
}

/** Pure renderer. Kept skimmable (< ~60 lines): lists are capped with "+N more". */
export function renderDailyReport(d: DailyReportData): { subject: string; text: string; html: string } {
  const pilotStarted = d.asOf >= pilotStartUtc();
  const istDate = dateIn(d.asOf, IST);
  const L: string[] = [];
  const cap = <T,>(xs: T[], n: number, f: (x: T) => string[]) => {
    for (const x of xs.slice(0, n)) L.push(...f(x));
    if (xs.length > n) L.push(`  … +${xs.length - n} more (see dashboard)`);
  };

  L.push(`ANCHORLINE PILOT — DAILY REPORT ${istDate} (IST)`);
  L.push(`Generated ${fmtIst(d.asOf)} / ${fmtEt(d.asOf)}. Paper trading only (Alpaca paper account).`);
  L.push(`Period: ${d.periodStart ? `since previous report at ${when(d.periodStart.toISOString())}` : "since records began (first report)"} → now. Policy in force: ${d.policyVersion === null ? "UNKNOWN" : `v${d.policyVersion}`}.`);
  if (!pilotStarted) L.push(`STATUS: pilot not started yet — trading begins ${IMMUTABLE.pilotStartSession} and must be flat by ${IMMUTABLE.pilotEndSession} ${IMMUTABLE.pilotEndFlatEt} ET.`);
  L.push("", "ACCOUNT", ...accountLines(d.snapshot, d.completedTotal));

  L.push("", `TRADES SINCE LAST REPORT (${d.trades.length})`);
  if (!d.trades.length) {
    L.push("No trades — why:", ...noTradesWhy(d, pilotStarted).map((s) => `  ${s}`));
  } else {
    cap(d.trades, 12, (t) => [
      `${t.side.toUpperCase().padEnd(4)} ${t.symbol} ${qty(t.qty)} @ $${usd(t.avg_price)} (${fmtEt(new Date(t.at))}) — ${t.side === "sell" ? sellReason(t) : buyReason(t.rationale) || "reason UNKNOWN"}`,
      ...(t.side === "buy" ? [`     news: ${t.news_url ?? "UNKNOWN"}`] : []),
    ]);
    L.push(...notTradedLines(d));
  }

  L.push("", `COMPLETED TRADES SINCE LAST REPORT (${d.closed.length})`);
  if (!d.closed.length) L.push("None.");
  cap(d.closed, 10, (c) => [
    `${c.symbol} ${qty(c.entry_qty)} sh: ${money(c.entry_avg_price)} → ${money(c.exit_avg_price)}, realized ${c.realized_pnl === null ? "UNKNOWN" : signed(c.realized_pnl)}, exit ${c.exit_reason ?? "UNKNOWN"}`,
  ]);

  L.push("", `OPEN POSITIONS (${d.open.length})`);
  if (!d.open.length) L.push("None.");
  cap(d.open, 10, (o) => [`${o.symbol} ${qty(o.qty)} sh @ ${money(o.entry_avg_price)} — sell by ${o.deadline_at ? fmtEt(new Date(o.deadline_at)) : "UNKNOWN"}`]);

  L.push("", `POLICY CHANGES SINCE LAST REPORT (${d.policyChanges.length})`);
  if (!d.policyChanges.length) L.push("None.");
  cap(d.policyChanges, 5, (p) => [`v${p.version} effective ${when(p.effective_at)}: ${one(p.reason, 140)}`]);
  if (d.emails.length) L.push(`Inbound email: ${d.emails.map((e) => `${e.count} ${e.status}`).join(", ")} (unauthenticated mail is quarantined, never actioned).`);

  L.push("", `NOTABLE INCIDENTS (${d.incidentTotal})`);
  if (!d.incidents.length) L.push("None at medium severity or above.");
  cap(d.incidents, 5, (i) => [`[${i.severity}] ${fmtEt(new Date(i.at))} ${i.kind}: ${one(i.message, 120)}`]);

  L.push("", `OPERATING COST — ${d.costs.label}`, ...costLines(d.costs));

  L.push("", "NOTES");
  L.push("¹ Daily P&L = equity − broker's prior-close equity (last_equity), as % of last_equity.");
  L.push(`² Cumulative P&L = equity − $${usd(INITIAL)} initial capital, as % of $${usd(INITIAL)}.`);
  L.push(d.snapshot ? `Account figures from the latest broker snapshot at ${when(d.snapshot.taken_at)}.` : "No broker snapshot yet.");
  L.push("Unknown values are shown as UNKNOWN, never estimated.");

  const text = L.join("\n");
  return { subject: `Anchorline pilot — daily report ${istDate}`, text, html: renderDailyHtml(d) };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------- final report ----------
export interface FinalReportData {
  asOf: Date;
  snapshot: Snapshot | null;
  closedAll: ClosedTrade[];
  open: OpenPosition[];
  policyChanges: PolicyChange[];
  incidentsBySeverity: { severity: string; count: number }[];
  costs: CostSummary;
}

export function renderFinalReport(d: FinalReportData): { subject: string; text: string; html: string } {
  const L: string[] = [];
  const realized = d.closedAll.reduce((a, c) => (c.realized_pnl === null ? a : a.plus(c.realized_pnl)), D(0));
  const unknownPnl = d.closedAll.filter((c) => c.realized_pnl === null).length;
  const wins = d.closedAll.filter((c) => c.realized_pnl !== null && D(c.realized_pnl).gt(0)).length;
  L.push(`ANCHORLINE PILOT — FINAL REPORT (${IMMUTABLE.pilotStartSession} to ${IMMUTABLE.pilotEndSession})`);
  L.push(`Generated ${fmtIst(d.asOf)} / ${fmtEt(d.asOf)}. Paper trading only (Alpaca paper account).`, "");
  L.push("RESULT", ...accountLines(d.snapshot, d.closedAll.length));
  L.push(`Realized P&L on completed trades: ${signed(realized.toString())}${unknownPnl ? ` (${unknownPnl} trade(s) with UNKNOWN P&L excluded)` : ""} · wins ${wins} / ${d.closedAll.length}`);
  L.push(d.closedAll.length >= IMMUTABLE.completedTradeTarget ? "The 20-completed-trade target was met." : `Shortfall vs the 20-trade target: ${IMMUTABLE.completedTradeTarget - d.closedAll.length}. Trades were not forced.`);
  L.push("", `ALL COMPLETED TRADES (${d.closedAll.length})`);
  if (!d.closedAll.length) L.push("None.");
  for (const c of d.closedAll)
    L.push(`${fmtEt(new Date(c.closed_at))} ${c.symbol} ${qty(c.entry_qty)} sh: ${money(c.entry_avg_price)} → ${money(c.exit_avg_price)}, ${c.realized_pnl === null ? "UNKNOWN" : signed(c.realized_pnl)}, ${c.exit_reason ?? "UNKNOWN"}`);
  L.push("", `POSITIONS STILL OPEN (${d.open.length})`, ...(d.open.length ? d.open.map((o) => `${o.symbol} ${qty(o.qty)} sh — deadline ${o.deadline_at ? fmtEt(new Date(o.deadline_at)) : "UNKNOWN"}`) : ["None (flat)."]));
  L.push("", `POLICY CHANGES (${d.policyChanges.length})`, ...(d.policyChanges.length ? d.policyChanges.map((p) => `v${p.version} ${when(p.effective_at)}: ${one(p.reason, 140)}`) : ["None."]));
  L.push("", "INCIDENTS", d.incidentsBySeverity.length ? d.incidentsBySeverity.map((i) => `${i.severity}: ${i.count}`).join(" · ") : "None.");
  L.push("", `OPERATING COST — ${d.costs.label}`, ...costLines(d.costs));
  L.push("", "NOTES", "¹ Daily P&L = equity − broker's prior-close equity (last_equity), as % of last_equity.", `² Cumulative P&L = equity − $${usd(INITIAL)} initial capital, as % of $${usd(INITIAL)}.`, "Unknown values are shown as UNKNOWN, never estimated.");
  const text = L.join("\n");
  return { subject: `Anchorline pilot — final report`, text, html: renderFinalHtml(d) };
}

// ---------- SQL loaders ----------
const isoOf = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

async function latestSnapshot(asOf: Date): Promise<Snapshot | null> {
  const r = await q<Record<string, unknown>>(
    "select taken_at, equity, cash, long_market_value, last_equity from portfolio_snapshots where taken_at <= $1 order by taken_at desc limit 1",
    [asOf.toISOString()],
  );
  if (!r[0]) return null;
  return { taken_at: isoOf(r[0].taken_at), equity: String(r[0].equity), cash: String(r[0].cash), long_market_value: String(r[0].long_market_value), last_equity: str(r[0].last_equity) };
}

async function openPositions(): Promise<OpenPosition[]> {
  const r = await q<Record<string, unknown>>(
    "select symbol, qty, entry_avg_price, deadline_at from positions where status in ('opening','open','closing') order by deadline_at nulls last",
  );
  return r.map((x) => ({ symbol: String(x.symbol), qty: String(x.qty), entry_avg_price: str(x.entry_avg_price), deadline_at: x.deadline_at ? isoOf(x.deadline_at) : null }));
}

async function closedBetween(from: Date, to: Date): Promise<ClosedTrade[]> {
  const r = await q<Record<string, unknown>>(
    `select symbol, entry_qty, entry_avg_price, exit_avg_price, realized_pnl, exit_reason, closed_at from positions
      where status = 'closed' and entry_qty > 0 and closed_at > $1 and closed_at <= $2 order by closed_at`,
    [from.toISOString(), to.toISOString()],
  );
  return r.map((x) => ({
    symbol: String(x.symbol),
    entry_qty: String(x.entry_qty),
    entry_avg_price: str(x.entry_avg_price),
    exit_avg_price: str(x.exit_avg_price),
    realized_pnl: str(x.realized_pnl),
    exit_reason: str(x.exit_reason),
    closed_at: isoOf(x.closed_at),
  }));
}

async function policyChangesBetween(from: Date, to: Date): Promise<PolicyChange[]> {
  const r = await q<Record<string, unknown>>(
    "select version, effective_at, reason from policy_versions where source <> 'default' and created_at > $1 and created_at <= $2 order by version",
    [from.toISOString(), to.toISOString()],
  );
  return r.map((x) => ({ version: Number(x.version), effective_at: isoOf(x.effective_at), reason: String(x.reason) }));
}

async function costsFor(from: Date, to: Date, label: string, day: string | null): Promise<CostSummary> {
  const ai = await q<{ usd: string | null; n: string }>("select coalesce(sum(cost_usd),0) as usd, count(*) as n from ai_usage where at >= $1 and at < $2", [from.toISOString(), to.toISOString()]);
  const entries = day
    ? await q<CostLine>("select category, amount_usd::text as amount_usd, basis, note from cost_entries where day = $1 order by category", [day])
    : await q<CostLine>(
        `select category, case when bool_or(amount_usd is null) then null else sum(amount_usd)::text end as amount_usd,
                string_agg(distinct basis, '/') as basis, count(*)::text || ' day(s)' as note
           from cost_entries where day >= $1 and day <= $2 group by category order by category`,
        [dateIn(from, IST), dateIn(to, IST)],
      );
  return { label, aiUsd: String(ai[0]?.usd ?? "0"), aiCalls: Number(ai[0]?.n ?? 0), entries };
}

export async function loadDailyReportData(asOf: Date): Promise<DailyReportData> {
  const asOfIso = asOf.toISOString();
  const prev = await q<{ sent_at: unknown }>(
    "select max(sent_at) as sent_at from outbound_emails where kind = 'daily_report' and status = 'sent' and sent_at < $1",
    [asOfIso],
  );
  const periodStart = prev[0]?.sent_at ? new Date(isoOf(prev[0].sent_at)) : null;
  const from = periodStart ?? new Date(0);
  const fromIso = from.toISOString();

  const pv = await q<{ version: number }>("select max(version) as version from policy_versions where effective_at <= $1", [asOfIso]);
  const trades = await q<Record<string, unknown>>(
    `select f.side, f.symbol, sum(f.qty) as qty, sum(f.qty * f.price) / nullif(sum(f.qty), 0) as avg_price,
            min(f.transaction_time) as at, p.rationale, p.exit_reason, n.canonical_url, ti.rationale as order_rationale
       from fills f
       left join positions p on p.id = f.position_id
       left join news_events n on n.id = p.news_event_id
       left join orders o on o.id = f.order_id
       left join trade_intents ti on ti.id = o.intent_id
      where f.transaction_time > $1 and f.transaction_time <= $2
      group by f.order_id, f.side, f.symbol, p.rationale, p.exit_reason, n.canonical_url, ti.rationale
      order by min(f.transaction_time)`,
    [fromIso, asOfIso],
  );
  const completed = await q<{ n: string }>("select count(*) as n from positions where status = 'closed' and entry_qty > 0 and closed_at <= $1", [asOfIso]);
  const emails = await q<{ status: string; n: string }>(
    "select status, count(*) as n from inbound_emails where received_at > $1 and received_at <= $2 group by status order by status",
    [fromIso, asOfIso],
  );
  const incidents = await q<Record<string, unknown>>(
    `select at, severity, kind, message from incidents where at > $1 and at <= $2 and severity in ('critical','high','medium')
      order by case severity when 'critical' then 0 when 'high' then 1 else 2 end, at desc limit 5`,
    [fromIso, asOfIso],
  );
  const incTotal = await q<{ n: string }>("select count(*) as n from incidents where at > $1 and at <= $2", [fromIso, asOfIso]);
  const counts = await q<Record<string, string>>(
    `select (select count(*) from news_events where retrieved_at > $1 and retrieved_at <= $2) as news,
            (select count(*) from event_assessments where created_at > $1 and created_at <= $2) as assessed,
            (select count(*) from candidates where scored_at > $1 and scored_at <= $2) as cands,
            (select count(*) from candidates where scored_at > $1 and scored_at <= $2 and decision = 'trade') as traded`,
    [fromIso, asOfIso],
  );
  const rejects = await q<{ reason: string; n: string }>(
    `select coalesce(reject_reason, 'unspecified') as reason, count(*) as n from candidates
      where scored_at > $1 and scored_at <= $2 and decision = 'reject' group by 1 order by 2 desc limit 3`,
    [fromIso, asOfIso],
  );
  const best = await q<{ score: string; threshold: string }>(
    "select score, threshold from candidates where scored_at > $1 and scored_at <= $2 order by score desc limit 1",
    [fromIso, asOfIso],
  );
  // Cost days are IST calendar days (same convention as src/costs). IST has no DST.
  const yEnd = zonedToUtc(dateIn(asOf, IST), "00:00", IST);
  const yStart = new Date(yEnd.getTime() - 86_400_000);
  const yDay = dateIn(yStart, IST);

  return {
    asOf,
    periodStart,
    policyVersion: pv[0]?.version === null || pv[0]?.version === undefined ? null : Number(pv[0].version),
    snapshot: await latestSnapshot(asOf),
    trades: trades.map((t) => ({
      side: String(t.side) === "sell" ? "sell" : "buy",
      symbol: String(t.symbol),
      qty: String(t.qty),
      avg_price: String(t.avg_price),
      at: isoOf(t.at),
      rationale: str(t.rationale),
      exit_reason: str(t.exit_reason),
      news_url: str(t.canonical_url),
      order_rationale: str(t.order_rationale),
    })),
    closed: await closedBetween(from, asOf),
    completedTotal: Number(completed[0]?.n ?? 0),
    open: await openPositions(),
    policyChanges: await policyChangesBetween(from, asOf),
    emails: emails.map((e) => ({ status: e.status, count: Number(e.n) })),
    incidents: incidents.map((i) => ({ at: isoOf(i.at), severity: String(i.severity), kind: String(i.kind), message: String(i.message) })),
    incidentTotal: Number(incTotal[0]?.n ?? 0),
    activity: {
      newsEvents: Number(counts[0]?.news ?? 0),
      assessments: Number(counts[0]?.assessed ?? 0),
      candidates: Number(counts[0]?.cands ?? 0),
      traded: Number(counts[0]?.traded ?? 0),
      topRejects: rejects.map((r) => ({ reason: r.reason, count: Number(r.n) })),
      bestScore: best[0] ? String(best[0].score) : null,
      bestThreshold: best[0] ? String(best[0].threshold) : null,
    },
    costs: await costsFor(yStart, yEnd, `${yDay} (IST day)`, yDay),
  };
}

/** Daily report for the period since the previous sent daily report. Deterministic from DB records. */
export async function buildDailyReport(asOf: Date): Promise<{ subject: string; text: string; html: string }> {
  return renderDailyReport(await loadDailyReportData(asOf));
}

/** Whole-pilot summary. */
export async function buildFinalReport(asOf: Date = new Date()): Promise<{ subject: string; text: string; html: string }> {
  const sev = await q<{ severity: string; n: string }>("select severity, count(*) as n from incidents where at <= $1 group by severity order by severity", [asOf.toISOString()]);
  const start = new Date(pilotStartUtc().getTime() - 7 * 86_400_000); // include pre-pilot build/test week costs
  return renderFinalReport({
    asOf,
    snapshot: await latestSnapshot(asOf),
    closedAll: await closedBetween(new Date(0), asOf),
    open: await openPositions(),
    policyChanges: await policyChangesBetween(new Date(0), asOf),
    incidentsBySeverity: sev.map((s) => ({ severity: s.severity, count: Number(s.n) })),
    costs: await costsFor(start, asOf, `${dateIn(start, IST)} to ${dateIn(asOf, IST)} (IST)`, null),
  });
}

// ---------- designed HTML (email-safe: tables + inline styles, no external assets) ----------
// Same records and rules as the text version (which stays the plain-text alternative). Every value is escaped.
const C = {
  ink: "#0F172A", muted: "#64748B", line: "#E2E8F0", page: "#F1F5F9", card: "#FFFFFF", navy: "#0B1F3A", accent: "#0E7490",
  green: "#15803D", greenBg: "#DCFCE7", red: "#B91C1C", redBg: "#FEE2E2", amber: "#92400E", amberBg: "#FEF3C7", blueBg: "#DBEAFE", blue: "#1D4ED8",
};
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const commas = (s: string) => s.replace(/^(-?)(\d+)/, (_, m: string, i: string) => m + i.replace(/\B(?=(\d{3})+(?!\d))/g, ","));
const $ = (v: string | null) => (v === null ? unknownHtml() : esc(`$${commas(usd(v))}`));
const unknownHtml = () => `<span style="color:${C.muted};font-style:italic">UNKNOWN</span>`;
const pnlHtml = (v: string | null, pctOf?: string | number) => {
  if (v === null) return unknownHtml();
  const d = D(v);
  const col = d.isZero() ? C.ink : d.isNegative() ? C.red : C.green;
  const pct = pctOf === undefined ? "" : ` (${esc(signedPct(v, pctOf))})`;
  return `<span style="color:${col};font-weight:600">${esc(`${d.isNegative() ? "−" : "+"}$${commas(usd(d.abs()))}`)}${pct}</span>`;
};
const badge = (label: string, fg: string, bg: string) =>
  `<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:${bg};color:${fg};font-size:11px;font-weight:700;letter-spacing:.3px">${esc(label)}</span>`;
const SEV: Record<string, [string, string]> = { critical: [C.red, C.redBg], high: [C.red, C.redBg], medium: [C.amber, C.amberBg], low: [C.muted, C.page] };
const sevBadge = (s: string) => badge(s.toUpperCase(), ...(SEV[s] ?? [C.muted, C.page]));
const link = (url: string | null, label: string) => (url ? `<a href="${esc(url)}" style="color:${C.accent}">${esc(label)}</a>` : unknownHtml());

function tableHtml(head: string[], rows: string[][], alignRight: number[] = []): string {
  const th = head.map((h, i) => `<th align="${alignRight.includes(i) ? "right" : "left"}" style="padding:8px 10px;font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:${C.muted};border-bottom:1px solid ${C.line};font-weight:600">${esc(h)}</th>`).join("");
  const tr = rows
    .map((r, ri) => `<tr style="background:${ri % 2 ? "#F8FAFC" : C.card}">${r.map((c, i) => `<td align="${alignRight.includes(i) ? "right" : "left"}" style="padding:8px 10px;font-size:13px;color:${C.ink};border-bottom:1px solid ${C.line};vertical-align:top">${c}</td>`).join("")}</tr>`)
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${th ? `<tr>${th}</tr>` : ""}${tr}</table>`;
}
const more = (n: number, shown: number) => (n > shown ? `<p style="margin:6px 0 0;font-size:12px;color:${C.muted}">+${n - shown} more on the dashboard</p>` : "");
const emptyNote = (s: string) => `<p style="margin:0;font-size:13px;color:${C.muted}">${esc(s)}</p>`;

function sectionHtml(title: string, count: number | null, inner: string): string {
  const n = count === null ? "" : ` <span style="color:${C.muted};font-weight:400">(${count})</span>`;
  return `<tr><td style="padding:20px 24px 4px"><h2 style="margin:0 0 10px;font-size:15px;color:${C.navy};font-family:${FONT}">${esc(title)}${n}</h2>${inner}</td></tr>`;
}

function kpiTile(label: string, value: string, sub: string): string {
  return `<td width="50%" style="padding:6px;vertical-align:top"><div style="border:1px solid ${C.line};border-radius:10px;padding:12px 14px;background:${C.card}">
<div style="font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:${C.muted}">${esc(label)}</div>
<div style="font-size:22px;font-weight:700;color:${C.ink};margin-top:4px">${value}</div>
<div style="font-size:12px;color:${C.muted};margin-top:4px">${sub}</div></div></td>`;
}

function progressBar(done: number, target: number): string {
  const pct = Math.max(0, Math.min(100, Math.round((done / target) * 100)));
  const fill = pct > 0 ? `<td width="${pct}%" style="background:${C.accent};height:6px;font-size:0;line-height:0">&nbsp;</td>` : "";
  const rest = pct < 100 ? `<td style="background:${C.line};height:6px;font-size:0;line-height:0">&nbsp;</td>` : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border-radius:3px;margin-top:6px"><tr>${fill}${rest}</tr></table>`;
}

function kpisHtml(s: Snapshot | null, completed: number, extra?: string): string {
  const target = IMMUTABLE.completedTradeTarget;
  const cum = s ? D(s.equity).minus(INITIAL).toString() : null;
  const daily = s && s.last_equity !== null ? D(s.equity).minus(s.last_equity).toString() : null;
  const tiles = [
    kpiTile("Portfolio value", s ? $(s.equity) : unknownHtml(), s ? `Cash ${$(s.cash)} · invested ${$(s.long_market_value)}` : "No broker snapshot yet"),
    kpiTile("Today", pnlHtml(daily, s?.last_equity ?? undefined), "vs previous close¹"),
    kpiTile("Since start", pnlHtml(cum, INITIAL), `Started with ${esc(`$${commas(usd(INITIAL))}`)}²`),
    kpiTile("Completed trades", `${completed} <span style="font-size:14px;color:${C.muted};font-weight:400">/ ${target}</span>`, `${extra ?? "Target for the pilot; trades are never forced"}${progressBar(completed, target)}`),
  ];
  return `<tr><td style="padding:12px 18px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${tiles[0]}${tiles[1]}</tr><tr>${tiles[2]}${tiles[3]}</tr></table></td></tr>`;
}

function costTableHtml(c: CostSummary): string {
  const rows: string[][] = [[`AI model calls <span style="color:${C.muted}">(${c.aiCalls})</span>`, esc(`$${D(c.aiUsd).toFixed(4)}`), "measured per call"]];
  let total = D(c.aiUsd);
  let unknown = 0;
  const byCat = new Map(c.entries.map((e) => [e.category, e]));
  const cats = [...COST_CATEGORIES, ...c.entries.map((e) => e.category).filter((k) => !COST_CATEGORIES.includes(k))];
  for (const cat of cats) {
    const e = byCat.get(cat);
    const label = esc(cat.replace(/_/g, " "));
    if (!e || e.amount_usd === null) {
      unknown++;
      rows.push([label, unknownHtml(), esc(e ? one(e.note, 60) : "not recorded")]);
    } else {
      total = total.plus(e.amount_usd);
      rows.push([label, esc(`$${D(e.amount_usd).toFixed(2)}`), esc(`${e.basis}${e.note ? ` · ${one(e.note, 50)}` : ""}`)]);
    }
  }
  rows.push([`<b>Total</b>`, `<b>${esc(`${unknown ? "≥ " : ""}$${total.toFixed(4)}`)}</b>`, unknown ? esc(`${unknown} cost${unknown === 1 ? "" : "s"} not yet known`) : ""]);
  return tableHtml(["Item", "Amount", "Basis"], rows, [1]);
}

function shellHtml(o: { title: string; heading: string; dateLine: string; meta: string; status: string; preheader: string; rows: string; notes: string[] }): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title></head>
<body style="margin:0;padding:0;background:${C.page}">
<div style="display:none;max-height:0;overflow:hidden">${esc(o.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page}"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:${C.card};border:1px solid ${C.line};border-radius:14px;overflow:hidden;font-family:${FONT};color:${C.ink}">
<tr><td style="background:${C.navy};padding:22px 24px">
<div style="font-size:11px;letter-spacing:1.5px;color:#93C5FD;font-weight:700">ANCHORLINE CAPITAL · PAPER TRADING PILOT</div>
<div style="font-size:22px;color:#FFFFFF;font-weight:700;margin-top:6px">${esc(o.heading)}</div>
<div style="font-size:13px;color:#CBD5E1;margin-top:4px">${esc(o.dateLine)}</div></td></tr>
<tr><td style="padding:14px 24px 0">${o.status}<div style="font-size:12px;color:${C.muted};margin-top:8px;line-height:1.5">${o.meta}</div></td></tr>
${o.rows}
<tr><td style="padding:20px 24px 22px"><div style="border-top:1px solid ${C.line};padding-top:12px;font-size:11px;color:${C.muted};line-height:1.6">${o.notes.map(esc).join("<br>")}</div></td></tr>
</table>
<div style="font-size:11px;color:${C.muted};margin-top:10px;font-family:${FONT}">Simulated money on an Alpaca paper account · real market prices</div>
</td></tr></table></body></html>`;
}

const statusBanner = (text: string, fg: string, bg: string) =>
  `<div style="background:${bg};color:${fg};border-radius:8px;padding:10px 12px;font-size:13px;font-weight:600">${esc(text)}</div>`;

function pilotStatus(asOf: Date): string {
  const end = zonedToUtc(IMMUTABLE.pilotEndSession, IMMUTABLE.pilotEndFlatEt, ET);
  if (asOf < pilotStartUtc())
    return statusBanner(`Pilot not started yet · trading begins ${IMMUTABLE.pilotStartSession} (09:30 ET / 20:00 IST) · must be flat by ${IMMUTABLE.pilotEndSession} ${IMMUTABLE.pilotEndFlatEt} ET`, C.amber, C.amberBg);
  if (asOf > end) return statusBanner("Pilot finished · positions closed by the final deadline", C.blue, C.blueBg);
  return statusBanner(`Pilot in progress · must be flat by ${IMMUTABLE.pilotEndSession} ${IMMUTABLE.pilotEndFlatEt} ET`, C.green, C.greenBg);
}

const NOTES = [
  "¹ Today = equity − broker's prior-close equity (last_equity), as % of last_equity.",
  `² Since start = equity − $${commas(usd(INITIAL))} initial capital, as % of that capital.`,
  "Unknown values are shown as UNKNOWN, never estimated. Built only from recorded data; no AI writes this report.",
];

export function renderDailyHtml(d: DailyReportData): string {
  const pilotStarted = d.asOf >= pilotStartUtc();
  const istDate = dateIn(d.asOf, IST);
  const rows: string[] = [kpisHtml(d.snapshot, d.completedTotal)];

  const trades = d.trades.length
    ? tableHtml(
        ["Side", "Stock", "Qty", "Price", "Time", "Why"],
        d.trades.slice(0, 12).map((t) => [
          t.side === "buy" ? badge("BUY", C.blue, C.blueBg) : badge("SELL", C.amber, C.amberBg),
          `<b>${esc(t.symbol)}</b>`,
          esc(qty(t.qty)),
          $(t.avg_price),
          esc(fmtEt(new Date(t.at))),
          t.side === "sell" ? esc(sellReason(t).replace(/^exit/, "Exit")) : `${esc(buyReason(t.rationale) || "reason UNKNOWN")}<br>${link(t.news_url, "Source news")}`,
        ]),
        [2, 3],
      ) +
      more(d.trades.length, 12) +
      `<div style="font-size:13px;color:${C.ink};line-height:1.5;margin-top:8px">${notTradedLines(d).map(esc).join("<br>")}</div>`
    : `<div style="background:${C.page};border-radius:8px;padding:10px 12px"><div style="font-size:13px;font-weight:600;margin-bottom:4px">No trades — why</div><ul style="margin:0;padding-left:18px;font-size:13px;color:${C.ink};line-height:1.5">${noTradesWhy(d, pilotStarted).map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>`;
  rows.push(sectionHtml("Trades since the last report", d.trades.length, trades));

  rows.push(
    sectionHtml(
      "Completed trades since the last report",
      d.closed.length,
      d.closed.length
        ? tableHtml(["Stock", "Qty", "Bought → sold", "Result", "Exit"], d.closed.slice(0, 10).map((c) => [`<b>${esc(c.symbol)}</b>`, esc(qty(c.entry_qty)), `${$(c.entry_avg_price)} → ${$(c.exit_avg_price)}`, pnlHtml(c.realized_pnl), esc(c.exit_reason ?? "UNKNOWN")]), [1, 3]) + more(d.closed.length, 10)
        : emptyNote("None."),
    ),
  );

  rows.push(
    sectionHtml(
      "Open positions",
      d.open.length,
      d.open.length
        ? tableHtml(["Stock", "Qty", "Bought at", "Sell by"], d.open.slice(0, 10).map((o) => [`<b>${esc(o.symbol)}</b>`, esc(qty(o.qty)), $(o.entry_avg_price), esc(o.deadline_at ? fmtEt(new Date(o.deadline_at)) : "UNKNOWN")]), [1, 2]) + more(d.open.length, 10)
        : emptyNote("None."),
    ),
  );

  const emails = d.emails.length ? `<p style="margin:8px 0 0;font-size:12px;color:${C.muted}">Inbound email: ${esc(d.emails.map((e) => `${e.count} ${e.status}`).join(", "))}. Unauthenticated mail is quarantined and never acted on.</p>` : "";
  rows.push(
    sectionHtml(
      "Policy changes",
      d.policyChanges.length,
      (d.policyChanges.length ? tableHtml(["Version", "Effective", "Change"], d.policyChanges.slice(0, 5).map((p) => [badge(`v${p.version}`, C.accent, "#CFFAFE"), esc(when(p.effective_at)), esc(one(p.reason, 140))])) + more(d.policyChanges.length, 5) : emptyNote("None.")) + emails,
    ),
  );

  rows.push(
    sectionHtml(
      "Notable incidents",
      d.incidentTotal,
      d.incidents.length ? tableHtml(["Level", "Time", "What happened"], d.incidents.slice(0, 5).map((i) => [sevBadge(i.severity), esc(fmtEt(new Date(i.at))), `<b>${esc(i.kind)}</b><br>${esc(one(i.message, 120))}`])) + more(d.incidents.length, 5) : emptyNote("None at medium severity or above."),
    ),
  );

  rows.push(sectionHtml(`Running cost · ${d.costs.label}`, null, costTableHtml(d.costs)));

  const period = d.periodStart ? `since the previous report at ${when(d.periodStart.toISOString())}` : "since records began (first report)";
  return shellHtml({
    title: `Anchorline pilot — daily report ${istDate}`,
    heading: "Daily report",
    dateLine: `${istDate} (IST) · generated ${fmtIst(d.asOf)} / ${fmtEt(d.asOf)}`,
    meta: esc(`Period: ${period} → now · Policy in force: ${d.policyVersion === null ? "UNKNOWN" : `v${d.policyVersion}`}`) + (d.snapshot ? `<br>${esc(`Account figures from the broker snapshot at ${when(d.snapshot.taken_at)}`)}` : ""),
    status: pilotStatus(d.asOf),
    preheader: d.snapshot ? `Portfolio $${commas(usd(d.snapshot.equity))} · ${d.trades.length} trade(s) since the last report · ${d.completedTotal}/${IMMUTABLE.completedTradeTarget} completed` : "Daily pilot report",
    rows: rows.join("\n"),
    notes: NOTES,
  });
}

export function renderFinalHtml(d: FinalReportData): string {
  const realized = d.closedAll.reduce((a, c) => (c.realized_pnl === null ? a : a.plus(c.realized_pnl)), D(0));
  const unknownPnl = d.closedAll.filter((c) => c.realized_pnl === null).length;
  const wins = d.closedAll.filter((c) => c.realized_pnl !== null && D(c.realized_pnl).gt(0)).length;
  const met = d.closedAll.length >= IMMUTABLE.completedTradeTarget;
  const rows: string[] = [kpisHtml(d.snapshot, d.closedAll.length, `${wins} won · ${met ? "target met" : `${IMMUTABLE.completedTradeTarget - d.closedAll.length} short; trades were not forced`}`)];
  rows.push(
    sectionHtml(
      "Realized result on completed trades",
      null,
      `<div style="font-size:20px">${pnlHtml(realized.toString())}</div>${unknownPnl ? `<p style="margin:4px 0 0;font-size:12px;color:${C.muted}">${unknownPnl} trade(s) with UNKNOWN result excluded</p>` : ""}`,
    ),
  );
  rows.push(
    sectionHtml(
      "All completed trades",
      d.closedAll.length,
      d.closedAll.length
        ? tableHtml(["Closed", "Stock", "Qty", "Bought → sold", "Result", "Exit"], d.closedAll.map((c) => [esc(fmtEt(new Date(c.closed_at))), `<b>${esc(c.symbol)}</b>`, esc(qty(c.entry_qty)), `${$(c.entry_avg_price)} → ${$(c.exit_avg_price)}`, pnlHtml(c.realized_pnl), esc(c.exit_reason ?? "UNKNOWN")]), [2, 4])
        : emptyNote("None."),
    ),
  );
  rows.push(sectionHtml("Positions still open", d.open.length, d.open.length ? tableHtml(["Stock", "Qty", "Deadline"], d.open.map((o) => [`<b>${esc(o.symbol)}</b>`, esc(qty(o.qty)), esc(o.deadline_at ? fmtEt(new Date(o.deadline_at)) : "UNKNOWN")]), [1]) : emptyNote("None — the portfolio is flat.")));
  rows.push(sectionHtml("Policy changes", d.policyChanges.length, d.policyChanges.length ? tableHtml(["Version", "Effective", "Change"], d.policyChanges.map((p) => [badge(`v${p.version}`, C.accent, "#CFFAFE"), esc(when(p.effective_at)), esc(one(p.reason, 140))])) : emptyNote("None.")));
  rows.push(sectionHtml("Incidents", null, d.incidentsBySeverity.length ? d.incidentsBySeverity.map((i) => `${sevBadge(i.severity)} <span style="font-size:13px;margin-right:10px">${i.count}</span>`).join(" ") : emptyNote("None.")));
  rows.push(sectionHtml(`Running cost · ${d.costs.label}`, null, costTableHtml(d.costs)));
  return shellHtml({
    title: "Anchorline pilot — final report",
    heading: "Final report",
    dateLine: `${IMMUTABLE.pilotStartSession} to ${IMMUTABLE.pilotEndSession} · generated ${fmtIst(d.asOf)} / ${fmtEt(d.asOf)}`,
    meta: d.snapshot ? esc(`Account figures from the broker snapshot at ${when(d.snapshot.taken_at)}`) : "",
    status: pilotStatus(d.asOf),
    preheader: `Final result: ${d.closedAll.length} completed trades`,
    rows: rows.join("\n"),
    notes: NOTES,
  });
}
