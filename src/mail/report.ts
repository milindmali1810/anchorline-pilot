// Daily and final reports (owner: Security). DETERMINISTIC: built only from DB records, no LLM.
// Loaders (SQL) are separate from renderers (pure functions of ReportData) so formatting is testable.
import { IMMUTABLE } from "@/contracts/policy";
import { D, usd } from "@/lib/money";
import { dateIn, ET, fmtEt, fmtIst, hhmmIn, IST, zonedToUtc } from "@/lib/time";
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

// ---------- daily report: one view model, rendered as text and as HTML ----------
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "16 Dec 09:47 ET": short enough to read at a glance inside a one-day report. */
const short = (d: Date, tz: string, label: string) => {
  const [, m, day] = dateIn(d, tz).split("-");
  return `${Number(day)} ${MON[Number(m) - 1]} ${hhmmIn(d, tz)} ${label}`;
};
const etShort = (iso: string) => short(new Date(iso), ET, "ET");
const count = (n: number) => n.toLocaleString("en-US");
const dollars = (v: string) => `$${commas(usd(v))}`;
const signedDollars = (v: string) => `${D(v).isNegative() ? "-" : "+"}$${commas(usd(D(v).abs()))}`;
const cents = (v: string) => (D(v).gt(0) && D(v).lt(0.01) ? "under $0.01" : `$${D(v).toFixed(2)}`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Plain words for each check a candidate can fail (src/strategy/score.ts gate names). */
const CHECK_PLAIN: Record<string, string> = {
  event_type_allowed: "a type of news the rules don't trade",
  source_allowed: "news source not on the allowed list",
  bullish: "news not good for the stock",
  p_bullish_min: "AI not sure enough the news is good",
  magnitude_min: "news too small to move the price",
  primary_subject: "the company was not the main subject",
  novelty_new: "old or repeated news",
  evidence_verified: "quote not found in the source",
  no_injection_signal: "text tried to give instructions (ignored)",
  no_contradicting_bearish: "bad news about the company in the last 24 hours",
  confirmation_r_ex: "share price did not confirm the news",
  freshness: "news too old",
  liquidity_price: "share price below the minimum",
  liquidity_adv: "stock trades too little",
  liquidity_spread: "gap between buy and sell price too wide",
};
/** Turns recorded reject reasons into plain words, merges them, and keeps the top 3. A candidate can fail several checks. */
function plainReasons(raw: { reason: string; count: number }[]): { reasons: { reason: string; count: number }[]; multi: boolean } {
  const m = new Map<string, number>();
  const add = (k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  let multi = false;
  for (const { reason: s, count: n } of raw) {
    if (s.startsWith("gates:")) {
      const gs = s.slice(6).split(",").map((g) => g.trim()).filter(Boolean);
      if (gs.length > 1) multi = true;
      for (const g of gs) add(CHECK_PLAIN[g] ?? g.replace(/_/g, " "), n);
    } else if (s.startsWith("score")) add("overall score below the bar", n);
    else if (s.startsWith("assessment:not_relevant")) add("not a specific company event", n);
    else if (s.startsWith("assessment")) add("failed the AI news check", n);
    else if (s.startsWith("risk:")) add("blocked by a risk limit", n);
    else if (s.startsWith("size")) add("trade size not possible within the limits", n);
    else if (s.startsWith("market_data_unavailable")) add("no market price available", n);
    else add(one(s, 60), n);
  }
  const reasons = [...m].map(([reason, n]) => ({ reason, count: n })).sort((a, b) => b.count - a.count).slice(0, 3);
  return { reasons, multi };
}

interface BuyView { t: TradeRow; what: string; facts: string | null }
interface SellView { symbol: string; qty: string; price: string | null; at: string; entry: string | null; pnl: string | null | undefined; why: string; detail: string | null }

/** Buy reason in plain words: the news and its quote, then the numbers that made it pass. */
function buyView(t: TradeRow): BuyView {
  const s = one((t.rationale ?? "").replace(/\s*\([^()]*https?:\/\/[^()]*\)/g, ""), 4000);
  const m = /^([^:]+): "(.*)"\.(?:\s|$)/.exec(s);
  const quote = m && (m[2].length > 180 ? `${m[2].slice(0, 177).trimEnd()}…` : m[2]);
  const what = m ? `${m[1].replace(/_/g, " ")} — "${quote}"` : s ? one(s, 220) : "reason UNKNOWN";
  const get = (re: RegExp) => re.exec(s)?.[1];
  const [score, th, rex, rvol, pct] = [/Score (-?[\d.]+)/, /threshold (-?[\d.]+)/, /r_ex (-?[\d.]+)%/, /RVOL ([\d.]+)/, /\(([\d.]+)% of equity/].map(get);
  const facts = [
    score && `score ${D(score).toFixed(2)}${th ? ` (needed ${D(th).toFixed(2)})` : ""}`,
    rex && `${D(rex).isNegative() ? "trailed" : "beat"} the market by ${D(rex).abs().toFixed(2)}% since the news`,
    rvol && `volume ${D(rvol).toFixed(1)}× normal`,
    pct && `${D(pct).toFixed(1)}% of the portfolio`,
  ].filter(Boolean);
  return { t, what, facts: facts.length ? facts.join(" · ") : null };
}

const exitWhy = (code: string | null) => (code ? (EXIT_PLAIN[code] ?? code.replace(/_/g, " ")) : "reason UNKNOWN");

/** Each sell, joined to the trade it closed (entry price and result). Closed trades with no sell in the period are listed too. */
function sellViews(d: DailyReportData): SellView[] {
  const used = new Set<ClosedTrade>();
  const rows: SellView[] = d.trades
    .filter((t) => t.side === "sell")
    .map((t) => {
      const c = d.closed.find((x) => !used.has(x) && x.symbol === t.symbol && Math.abs(Date.parse(x.closed_at) - Date.parse(t.at)) < 6 * 3_600_000);
      if (c) used.add(c);
      const stored = /\(position [^)]+\):\s*(.+)$/.exec(t.order_rationale ?? "")?.[1];
      return { symbol: t.symbol, qty: t.qty, price: t.avg_price, at: t.at, entry: c?.entry_avg_price ?? null, pnl: c ? c.realized_pnl : undefined, why: exitWhy(t.exit_reason), detail: stored ? one(stored, 160) : null };
    });
  for (const c of d.closed)
    if (!used.has(c)) rows.push({ symbol: c.symbol, qty: c.entry_qty, price: c.exit_avg_price, at: c.closed_at, entry: c.entry_avg_price, pnl: c.realized_pnl, why: exitWhy(c.exit_reason), detail: null });
  return rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

interface DailyView {
  istDate: string;
  covers: string;
  money: string;
  summary: string[];
  buys: BuyView[];
  sells: SellView[];
  skippedTitle: string;
  skipped: string[];
  reasons: { reason: string; count: number }[];
  multi: boolean;
  cost: string;
  notes: string[];
}

function costLine(c: CostSummary): string {
  let total = D(c.aiUsd);
  const paid: string[] = [];
  const free: string[] = [];
  const unknown: string[] = [];
  const byCat = new Map(c.entries.map((e) => [e.category, e]));
  const cats = [...COST_CATEGORIES, ...c.entries.map((e) => e.category).filter((k) => !COST_CATEGORIES.includes(k))];
  for (const cat of cats) {
    const e = byCat.get(cat);
    const label = cat.replace(/_/g, " ");
    if (!e || e.amount_usd === null) unknown.push(label);
    else if (D(e.amount_usd).isZero()) free.push(`${label}${e.basis === "free_tier_confirmed" ? "" : " (est.)"}`);
    else {
      total = total.plus(e.amount_usd);
      paid.push(`${label} $${D(e.amount_usd).toFixed(2)}`);
    }
  }
  const parts = [`AI ${cents(c.aiUsd)} (${plural(c.aiCalls, "call")})`, ...paid];
  if (free.length) parts.push(`free: ${free.join(", ")}`);
  if (unknown.length) parts.push(`not known yet: ${unknown.join(", ")}`);
  return `${unknown.length ? "at least " : ""}${cents(total.toString())} — ${parts.join(" · ")}`;
}

function dailyView(d: DailyReportData): DailyView {
  const pilotStarted = d.asOf >= pilotStartUtc();
  const s = d.snapshot;
  const a = d.activity;
  const target = IMMUTABLE.completedTradeTarget;
  const buys = d.trades.filter((t) => t.side === "buy").map(buyView);
  const sells = sellViews(d);
  const closedPnl = d.closed.filter((c) => c.realized_pnl !== null);
  const realized = closedPnl.reduce((x, c) => x.plus(c.realized_pnl!), D(0)).toString();
  const won = closedPnl.filter((c) => D(c.realized_pnl!).gt(0)).length;

  const daily = s && s.last_equity !== null ? D(s.equity).minus(s.last_equity).toString() : null;
  const cum = s ? D(s.equity).minus(INITIAL).toString() : null;
  const moneyLine = s
    ? `Portfolio ${dollars(s.equity)} · today ${daily === null ? "UNKNOWN" : `${signedDollars(daily)} (${signedPct(daily, s.last_equity!)})`} · since start ${signedDollars(cum!)} (${signedPct(cum!, INITIAL)})`
    : "Portfolio value UNKNOWN: no broker snapshot recorded yet.";

  const summary: string[] = [];
  if (!pilotStarted) summary.push(`No trades: the pilot starts ${IMMUTABLE.pilotStartSession} at 09:30 ET / 20:00 IST.`);
  else if (d.trades.length) {
    const bits = [buys.length && `bought ${plural(buys.length, "stock")}`, sells.length && `sold ${sells.length}`].filter(Boolean).join(", ");
    summary.push(`Since the last report: ${bits}.${d.closed.length ? ` Closed trades made ${signedDollars(realized)} (${won} won, ${closedPnl.length - won} lost${closedPnl.length < d.closed.length ? `, ${d.closed.length - closedPnl.length} UNKNOWN` : ""}).` : ""}`);
  } else summary.push(`No trades since the last report.${a.bestScore !== null ? ` The best idea scored ${D(a.bestScore).toFixed(2)}; it needed ${a.bestThreshold === null ? "UNKNOWN" : D(a.bestThreshold).toFixed(2)}.` : ""}`);
  summary.push(`Completed so far: ${d.completedTotal} of ${target}. Holding now: ${d.open.length ? d.open.map((o) => o.symbol).join(", ") : "nothing (all cash)"}.`);
  const started = (p: PolicyChange) => new Date(p.effective_at) <= d.asOf;
  const lastPolicy = d.policyChanges.filter(started).at(-1);
  const waiting = d.policyChanges.filter((p) => !started(p)).map((p) => `; v${p.version} starts ${etShort(p.effective_at)} (see below)`).join("");
  summary.push(
    `Rules: ${lastPolicy ? `changed to v${lastPolicy.version} (see below)` : `unchanged${d.policyVersion === null ? "" : ` (v${d.policyVersion})`}`}${waiting}. ${d.incidents.length ? `${plural(d.incidents.length, "issue")} to look at (see below).` : "No issues."}`,
  );

  const { reasons, multi } = plainReasons(a.topRejects);
  let skippedTitle: string;
  const skipped: string[] = [];
  if (!pilotStarted) {
    skippedTitle = "Why no trades";
    skipped.push(`The pilot has not started: trading runs ${IMMUTABLE.pilotStartSession} to ${IMMUTABLE.pilotEndSession}, flat by ${IMMUTABLE.pilotEndFlatEt} ET on the last day.`);
  } else if (d.trades.length) {
    skippedTitle = "Why other ideas were skipped";
    skipped.push(`${count(Math.max(0, a.candidates - a.traded))} of ${count(a.candidates)} scored ideas were not bought.`);
  } else {
    skippedTitle = "Why no trades";
    skipped.push(`${count(a.newsEvents)} news items read → ${count(a.assessments)} checked by the AI → ${count(a.candidates)} scored → ${count(a.traded)} good enough to buy.`);
    if (a.candidates === 0) skipped.push(a.newsEvents === 0 ? "No new news arrived in the period." : "No news item passed the AI check, so nothing reached scoring.");
  }

  return {
    istDate: dateIn(d.asOf, IST),
    covers: `${d.periodStart ? `Covers ${short(d.periodStart, IST, "IST")} → ${short(d.asOf, IST, "IST")}` : `Covers everything up to ${short(d.asOf, IST, "IST")} (first report)`} · paper money only`,
    money: moneyLine,
    summary,
    buys,
    sells,
    skippedTitle,
    skipped,
    reasons: pilotStarted ? reasons : [],
    multi,
    cost: costLine(d.costs),
    notes: [
      `"Today" is the change since the broker's previous close${s ? `; figures from the broker at ${short(new Date(s.taken_at), IST, "IST")}` : ""}.`,
      "UNKNOWN means not recorded; nothing is estimated. Trades are never forced to reach the 20-trade target.",
    ],
  };
}

/** Pure renderer. Summary first, then only the sections that have something in them; lists are capped with "+N more". */
export function renderDailyReport(d: DailyReportData): { subject: string; text: string; html: string } {
  const v = dailyView(d);
  const L: string[] = [];
  const cap = <T,>(xs: T[], n: number, f: (x: T) => string[]) => {
    for (const x of xs.slice(0, n)) L.push(...f(x));
    if (xs.length > n) L.push(`  … +${xs.length - n} more (see dashboard)`);
  };

  L.push(`ANCHORLINE PILOT — DAILY REPORT ${v.istDate}`, v.covers);
  L.push("", "IN SHORT", v.money, ...v.summary);

  if (v.buys.length) {
    L.push("", `BOUGHT (${v.buys.length})`);
    cap(v.buys, 8, (b) => [
      `• ${b.t.symbol} — ${qty(b.t.qty)} shares at ${dollars(b.t.avg_price)} (${etShort(b.t.at)})`,
      `  Why: ${b.what}`,
      ...(b.facts ? [`  ${b.facts}`] : []),
      `  Source: ${b.t.news_url ?? "UNKNOWN"}`,
    ]);
  }
  if (v.sells.length) {
    L.push("", `SOLD (${v.sells.length})`);
    cap(v.sells, 8, (x) => [
      `• ${x.symbol} — ${qty(x.qty)} shares at ${x.price === null ? "UNKNOWN" : dollars(x.price)} (${etShort(x.at)})${
        x.pnl === undefined ? " — part of the holding" : `, bought at ${x.entry === null ? "UNKNOWN" : dollars(x.entry)} → ${x.pnl === null ? "result UNKNOWN" : signedDollars(x.pnl)}`
      }`,
      `  Why: ${x.why}.`,
      ...(x.detail ? [`  Detail: ${x.detail}`] : []),
    ]);
  }

  L.push("", v.skippedTitle.toUpperCase(), ...v.skipped);
  if (v.reasons.length) {
    L.push(`Main reasons${v.multi ? " (one idea can fail several checks)" : ""}:`);
    for (const r of v.reasons) L.push(`  • ${r.reason} (${count(r.count)})`);
  }

  L.push("", "HOLDING NOW");
  if (!d.open.length) L.push("Nothing — all cash.");
  cap(d.open, 10, (o) => [`• ${o.symbol} — ${qty(o.qty)} shares bought at ${money(o.entry_avg_price)} · must sell by ${o.deadline_at ? etShort(o.deadline_at) : "UNKNOWN"}`]);

  if (d.policyChanges.length || d.emails.length) {
    L.push("", "RULE CHANGES AND EMAILS");
    cap(d.policyChanges, 5, (p) => [`• v${p.version} from ${etShort(p.effective_at)}: ${one(p.reason, 140)}`]);
    if (d.emails.length) L.push(`Emails received: ${d.emails.map((e) => `${e.count} ${e.status}`).join(", ")} (mail from unverified senders is never acted on).`);
  }
  if (d.incidents.length) {
    L.push("", `ISSUES TO LOOK AT (${d.incidents.length})`);
    cap(d.incidents, 5, (i) => [`• [${i.severity}] ${etShort(i.at)} ${i.kind.replace(/_/g, " ")}: ${one(i.message, 120)}`]);
  }

  L.push("", `COST — ${d.costs.label}`, v.cost);
  L.push("", ...v.notes);

  return { subject: `Anchorline pilot — daily report ${v.istDate}`, text: L.join("\n"), html: renderDailyHtml(d, v) };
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
    "select version, effective_at, reason from policy_versions where source <> 'default' and ((created_at > $1 and created_at <= $2) or (effective_at > $1 and effective_at <= $2)) order by version",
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
    `select case when reject_reason like 'score %' then 'score_below_threshold'
                 when reject_reason like 'gates:%' or reject_reason like 'risk:%' then reject_reason
                 when reject_reason like 'assessment:%' then 'assessment:' || split_part(reject_reason, ':', 2)
                 else coalesce(split_part(reject_reason, ':', 1), 'unspecified') end as reason, count(*) as n
       from candidates where scored_at > $1 and scored_at <= $2 and decision = 'reject' group by 1 order by 2 desc limit 40`,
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
  return `<span style="white-space:nowrap;color:${col};font-weight:600">${esc(`${d.isNegative() ? "−" : "+"}$${commas(usd(d.abs()))}`)}${pct}</span>`;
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
    kpiTile("Today", pnlHtml(daily, s?.last_equity ?? undefined), "vs previous close"),
    kpiTile("Since start", pnlHtml(cum, INITIAL), `Started with ${esc(`$${commas(usd(INITIAL))}`)}`),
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
  "Today = equity − broker's prior-close equity (last_equity), as % of last_equity.",
  `Since start = equity − $${commas(usd(INITIAL))} initial capital, as % of that capital.`,
  "Unknown values are shown as UNKNOWN, never estimated. Built only from recorded data; no AI writes this report.",
];

export function renderDailyHtml(d: DailyReportData, v: DailyView = dailyView(d)): string {
  const rows: string[] = [kpisHtml(d.snapshot, d.completedTotal)];
  const small = (s: string) => `<div style="font-size:12px;color:${C.muted};margin-top:3px">${s}</div>`;

  rows.push(sectionHtml("In short", null, `<ul style="margin:0;padding-left:18px;font-size:14px;color:${C.ink};line-height:1.6">${v.summary.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`));

  if (v.buys.length)
    rows.push(
      sectionHtml(
        "Bought",
        v.buys.length,
        tableHtml(
          ["Stock", "Shares", "Price", "Why"],
          v.buys.slice(0, 8).map((b) => [
            `<b>${esc(b.t.symbol)}</b>${small(esc(etShort(b.t.at)))}`,
            esc(qty(b.t.qty)),
            $(b.t.avg_price),
            `${esc(b.what)}${b.facts ? small(esc(b.facts)) : ""}${small(link(b.t.news_url, "Source news"))}`,
          ]),
          [1, 2],
        ) + more(v.buys.length, 8),
      ),
    );

  if (v.sells.length)
    rows.push(
      sectionHtml(
        "Sold",
        v.sells.length,
        tableHtml(
          ["Stock", "Shares", "Bought → sold", "Result", "Why"],
          v.sells.slice(0, 8).map((x) => [
            `<b>${esc(x.symbol)}</b>${small(esc(etShort(x.at)))}`,
            esc(qty(x.qty)),
            x.pnl === undefined ? `${$(x.price)}${small("part of the holding")}` : `<span style="white-space:nowrap">${$(x.entry)} → ${$(x.price)}</span>`,
            x.pnl === undefined ? `<span style="color:${C.muted}">—</span>` : pnlHtml(x.pnl),
            `${esc(x.why)}${x.detail ? small(esc(x.detail)) : ""}`,
          ]),
          [1, 3],
        ) + more(v.sells.length, 8),
      ),
    );

  const reasons = v.reasons.length
    ? `<div style="font-size:13px;margin-top:8px">Main reasons${esc(v.multi ? " (one idea can fail several checks)" : "")}:</div><ul style="margin:4px 0 0;padding-left:18px;font-size:13px;color:${C.ink};line-height:1.6">${v.reasons.map((r) => `<li>${esc(r.reason)} <span style="color:${C.muted}">(${esc(count(r.count))})</span></li>`).join("")}</ul>`
    : "";
  rows.push(sectionHtml(v.skippedTitle, null, `<div style="font-size:13px;color:${C.ink};line-height:1.6">${v.skipped.map(esc).join("<br>")}</div>${reasons}`));

  rows.push(
    sectionHtml(
      "Holding now",
      d.open.length,
      d.open.length
        ? tableHtml(["Stock", "Shares", "Bought at", "Must sell by"], d.open.slice(0, 10).map((o) => [`<b>${esc(o.symbol)}</b>`, esc(qty(o.qty)), $(o.entry_avg_price), esc(o.deadline_at ? etShort(o.deadline_at) : "UNKNOWN")]), [1, 2]) + more(d.open.length, 10)
        : emptyNote("Nothing — all cash."),
    ),
  );

  if (d.policyChanges.length || d.emails.length) {
    const emails = d.emails.length ? `<p style="margin:8px 0 0;font-size:12px;color:${C.muted}">Emails received: ${esc(d.emails.map((e) => `${e.count} ${e.status}`).join(", "))}. Mail from unverified senders is never acted on.</p>` : "";
    rows.push(
      sectionHtml(
        "Rule changes and emails",
        null,
        (d.policyChanges.length ? tableHtml(["Version", "From", "Change"], d.policyChanges.slice(0, 5).map((p) => [badge(`v${p.version}`, C.accent, "#CFFAFE"), esc(etShort(p.effective_at)), esc(one(p.reason, 140))])) + more(d.policyChanges.length, 5) : "") + emails,
      ),
    );
  }

  if (d.incidents.length)
    rows.push(sectionHtml("Issues to look at", d.incidents.length, tableHtml(["Level", "Time", "What happened"], d.incidents.slice(0, 5).map((i) => [sevBadge(i.severity), esc(etShort(i.at)), `<b>${esc(i.kind.replace(/_/g, " "))}</b><br>${esc(one(i.message, 120))}`]))));

  rows.push(sectionHtml(`Cost · ${d.costs.label}`, null, `<p style="margin:0;font-size:13px;color:${C.ink}">${esc(v.cost)}</p>`));

  return shellHtml({
    title: `Anchorline pilot — daily report ${v.istDate}`,
    heading: "Daily report",
    dateLine: v.istDate,
    meta: esc(v.covers),
    status: pilotStatus(d.asOf),
    preheader: `${v.money} · ${v.summary[0]}`,
    rows: rows.join("\n"),
    notes: v.notes,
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
