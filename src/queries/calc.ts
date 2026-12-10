// Pure calculation helpers for the dashboard query layer (no DB, no Next imports: unit-tested in tests/queries).
// Money and quantities are decimal strings in and out; arithmetic is decimal.js (src/lib/money.ts), never floats.
// Every helper returns null when an input is missing: the UI shows "Unknown", never a made-up 0.
import { D, Decimal } from "@/lib/money";
import { ET, IST, dateIn, hhmmIn } from "@/lib/time";
import { IMMUTABLE } from "@/contracts/policy";

export type Dec = string; // decimal string, e.g. "1234.50"
type Num = Decimal.Value | null | undefined;

const has = (v: Num): v is Decimal.Value => v !== null && v !== undefined && v !== "";

export const INITIAL_CAPITAL = String(IMMUTABLE.initialCapitalUsd);

/** Signed change with percentage. pct is in percent units (1.5 = 1.5%). */
export interface Change {
  abs: Dec;
  pct: Dec | null;
}

/**
 * Total return since start.
 * Calculation: abs = latest equity − 100000; pct = abs / 100000 × 100.
 * Source: portfolio_snapshots.equity (latest row by taken_at).
 */
export function totalReturn(equity: Num, initial: Num = INITIAL_CAPITAL): Change | null {
  if (!has(equity) || !has(initial)) return null;
  const abs = D(equity).minus(D(initial));
  const den = D(initial);
  return { abs: abs.toFixed(2), pct: den.isZero() ? null : abs.div(den).mul(100).toFixed(2) };
}

/**
 * Today's P&L.
 * Calculation: equity − last_equity (the broker's prior-close equity); pct relative to last_equity.
 * Source: portfolio_snapshots.equity and .last_equity (latest row).
 */
export function dayChange(equity: Num, lastEquity: Num): Change | null {
  if (!has(equity) || !has(lastEquity)) return null;
  const abs = D(equity).minus(D(lastEquity));
  const den = D(lastEquity);
  return { abs: abs.toFixed(2), pct: den.isZero() ? null : abs.div(den).mul(100).toFixed(2) };
}

/**
 * Realized P&L of one closed lifecycle.
 * Calculation: prefer positions.realized_pnl (written by execution from fills); otherwise
 * (exit_avg_price − entry_avg_price) × exit_qty. Null when prices are missing.
 */
export function realizedPnl(p: {
  realized_pnl?: Num;
  entry_avg_price?: Num;
  exit_avg_price?: Num;
  exit_qty?: Num;
}): Dec | null {
  if (has(p.realized_pnl)) return D(p.realized_pnl).toFixed(2);
  if (!has(p.entry_avg_price) || !has(p.exit_avg_price) || !has(p.exit_qty)) return null;
  return D(p.exit_avg_price).minus(D(p.entry_avg_price)).mul(D(p.exit_qty)).toFixed(2);
}

/** Return of one trade in percent: (exit − entry) / entry × 100. */
export function tradeReturnPct(entry: Num, exit: Num): Dec | null {
  if (!has(entry) || !has(exit) || D(entry).isZero()) return null;
  return D(exit).minus(D(entry)).div(D(entry)).mul(100).toFixed(2);
}

/** Share of a value in a total, in percent: part / total × 100. Null when total is missing or 0. */
export function shareOf(part: Num, total: Num): Dec | null {
  if (!has(part) || !has(total) || D(total).isZero()) return null;
  return D(part).div(D(total)).mul(100).toFixed(2);
}

/**
 * Completed trades toward the 20-trade requirement.
 * Calculation: positions with status 'closed' and entry_qty > 0 (a full open→flat round trip).
 * Source: positions.
 */
export function countCompletedTrades(rows: { status: string; entry_qty: Num }[]): number {
  return rows.filter((r) => r.status === "closed" && has(r.entry_qty) && D(r.entry_qty).gt(0)).length;
}

/**
 * Family attribution (ILLUSTRATIVE).
 * Calculation: value × families.allocation_fraction (equal 1/14 by default, D11).
 */
export function familyShare(value: Num, fraction: Num): Dec | null {
  if (!has(value) || !has(fraction)) return null;
  return D(value).mul(D(fraction)).toFixed(2);
}

/** Family share of the starting capital: 100000 × fraction (e.g. 7142.86 at 1/14). */
export function familyStart(fraction: Num, initial: Num = INITIAL_CAPITAL): Dec | null {
  return familyShare(initial, fraction);
}

/** Broker position as recorded inside a portfolio snapshot (raw.positions), when the writer included it. */
export interface SnapshotPosition {
  symbol: string;
  qty: Dec | null;
  marketValue: Dec | null;
  currentPrice: Dec | null;
  unrealizedPl: Dec | null;
}

/**
 * Reads broker positions out of portfolio_snapshots.raw. Accepts Alpaca's snake_case
 * (market_value, current_price, unrealized_pl) or the BrokerPosition contract's camelCase.
 * Anything unrecognised is skipped, never guessed.
 */
export function parseSnapshotPositions(raw: unknown): SnapshotPosition[] {
  const list = (raw as { positions?: unknown } | null)?.positions;
  if (!Array.isArray(list)) return [];
  const pick = (o: Record<string, unknown>, ...keys: string[]): Dec | null => {
    for (const k of keys) {
      const v = o[k];
      if ((typeof v === "string" || typeof v === "number") && v !== "" && !Number.isNaN(Number(v))) return String(v);
    }
    return null;
  };
  const out: SnapshotPosition[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.symbol !== "string") continue;
    out.push({
      symbol: o.symbol,
      qty: pick(o, "qty"),
      marketValue: pick(o, "market_value", "marketValue"),
      currentPrice: pick(o, "current_price", "currentPrice"),
      unrealizedPl: pick(o, "unrealized_pl", "unrealizedPl"),
    });
  }
  return out;
}

/** Largest single position as % of equity (compare with the policy cap). */
export function largestPosition(
  positions: { symbol: string; value: Num }[],
  equity: Num,
): { symbol: string; pct: Dec } | null {
  let best: { symbol: string; pct: Decimal } | null = null;
  for (const p of positions) {
    const s = shareOf(p.value, equity);
    if (s !== null && (!best || D(s).gt(best.pct))) best = { symbol: p.symbol, pct: D(s) };
  }
  return best ? { symbol: best.symbol, pct: best.pct.toFixed(2) } : null;
}

// ---------- time ----------

/** True if `d` falls inside the regular US session (Mon–Fri 09:30–16:00 ET). Holidays are not modelled
 *  (14–18 Dec 2026 is a full NYSE week, D8). */
export function isUsMarketHours(d: Date): boolean {
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: ET, weekday: "short" }).format(d);
  if (wd === "Sat" || wd === "Sun") return false;
  const t = hhmmIn(d, ET);
  return t >= "09:30" && t < "16:00";
}

export type FreshnessState = "fresh" | "stale" | "closed" | "none";

/** DESIGN.md §5 freshness rule: during market hours data older than 15 min is stale;
 *  outside market hours the last value stands (state "closed"). */
export const STALE_AFTER_MIN = 15;

export function freshness(lastAt: Date | null, now: Date): { state: FreshnessState; ageMin: number | null } {
  if (!lastAt) return { state: "none", ageMin: null };
  const ageMin = Math.max(0, Math.floor((now.getTime() - lastAt.getTime()) / 60000));
  if (!isUsMarketHours(now)) return { state: "closed", ageMin };
  return { state: ageMin > STALE_AFTER_MIN ? "stale" : "fresh", ageMin };
}

export interface Countdown {
  msLeft: number;
  overdue: boolean;
  label: string; // "1d 4h left", "3h 12m left", "Overdue by 20m"
  level: "ok" | "warning" | "critical";
}

/** Sell-by countdown to positions.deadline_at. Warning inside 6 h, critical when overdue. */
export function sellByCountdown(deadline: Date | null, now: Date): Countdown | null {
  if (!deadline) return null;
  const msLeft = deadline.getTime() - now.getTime();
  const overdue = msLeft <= 0;
  const span = Math.abs(msLeft);
  const days = Math.floor(span / 86_400_000);
  const hours = Math.floor((span % 86_400_000) / 3_600_000);
  const mins = Math.floor((span % 3_600_000) / 60_000);
  const text = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
  return {
    msLeft,
    overdue,
    label: overdue ? `Overdue by ${text}` : `${text} left`,
    level: overdue ? "critical" : msLeft < 6 * 3_600_000 ? "warning" : "ok",
  };
}

/** Trading day of a holding, counting the entry session as day 1 (D9). Weekdays only. */
export function holdingDay(entrySession: string | null, now: Date): number | null {
  if (!entrySession) return null;
  const today = dateIn(now, ET);
  if (today < entrySession) return null;
  const d = new Date(`${entrySession}T12:00:00Z`);
  const end = new Date(`${today}T12:00:00Z`);
  let n = 0;
  while (d <= end) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
}

/** IST calendar date (YYYY-MM-DD) used to bucket running costs (the firm reports in IST). */
export const istDate = (d: Date) => dateIn(d, IST);

/** Pilot phase for copy: before / day n of 5 / after. Sessions from IMMUTABLE (US/Eastern dates). */
export function pilotPhase(now: Date): { phase: "before" | "during" | "after"; day: number | null } {
  const today = dateIn(now, ET);
  if (today < IMMUTABLE.pilotStartSession) return { phase: "before", day: null };
  if (today > IMMUTABLE.pilotEndSession) return { phase: "after", day: null };
  return { phase: "during", day: holdingDay(IMMUTABLE.pilotStartSession, now) };
}

// ---------- costs ----------

export type CostBasis = "billed" | "measured" | "estimate" | "free_tier_confirmed" | "unknown";

export interface CostLine {
  day: string; // IST date
  component: string; // "LLM" | cost_entries.category
  amount: Dec | null; // null = UNKNOWN, never silently 0
  basis: CostBasis;
}

export interface DailyCost {
  day: string;
  llm: Dec; // measured from ai_usage
  other: Dec; // known non-AI amounts
  total: Dec; // llm + other (known parts only)
  hasUnknown: boolean; // at least one component amount is UNKNOWN
}

/**
 * Daily running cost.
 * Calculation: per IST date, sum(ai_usage.cost_usd) [basis: measured] + sum(cost_entries.amount_usd)
 * [basis as recorded]. Entries with a null amount are UNKNOWN: excluded from the total and flagged.
 */
export function dailyCosts(
  ai: { day: string; cost_usd: Num }[],
  entries: { day: string; amount_usd: Num }[],
): DailyCost[] {
  const map = new Map<string, { llm: Decimal; other: Decimal; unknown: boolean }>();
  const get = (day: string) => {
    let v = map.get(day);
    if (!v) map.set(day, (v = { llm: D(0), other: D(0), unknown: false }));
    return v;
  };
  for (const r of ai) if (has(r.cost_usd)) get(r.day).llm = get(r.day).llm.plus(D(r.cost_usd));
  for (const e of entries) {
    const v = get(e.day);
    if (has(e.amount_usd)) v.other = v.other.plus(D(e.amount_usd));
    else v.unknown = true;
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, v]) => ({
      day,
      llm: v.llm.toFixed(2),
      other: v.other.toFixed(2),
      total: v.llm.plus(v.other).toFixed(2),
      hasUnknown: v.unknown,
    }));
}

/** Running cumulative total of a series of decimal strings. */
export function cumulative(values: Dec[]): Dec[] {
  let acc = D(0);
  return values.map((v) => (acc = acc.plus(D(v))).toFixed(2));
}

// ---------- policy ----------

/** Plain-language list of rule changes between two policy param objects. */
export function diffPolicy(prev: Record<string, unknown> | null, next: Record<string, unknown>): string[] {
  if (!prev) return [];
  const keys = [...new Set([...Object.keys(prev), ...Object.keys(next)])].sort();
  const show = (v: unknown) => (v === undefined ? "unset" : v === null ? "none" : JSON.stringify(v));
  const out: string[] = [];
  for (const k of keys) {
    if (JSON.stringify(prev[k]) !== JSON.stringify(next[k])) {
      out.push(`${k.replace(/_/g, " ")}: ${show(prev[k])} → ${show(next[k])}`);
    }
  }
  return out;
}

// ---------- copy ----------

/** Owner verdict sentence (DESIGN.md §6), generated only from recorded values. */
export function ownerVerdict(input: {
  equity: Num;
  completed: number;
  phase: ReturnType<typeof pilotPhase>;
}): string {
  const target = IMMUTABLE.completedTradeTarget;
  if (input.phase.phase === "before" && !has(input.equity)) {
    return "The paper pilot has not started yet: trading begins Monday 14 December 2026.";
  }
  const r = totalReturn(input.equity);
  if (!r || r.pct === null) return "No portfolio value has been recorded yet, so there is no result to report.";
  const pct = D(r.pct);
  const dir = pct.gt(0) ? "up" : pct.lt(0) ? "down" : "flat at";
  const amount = `$${Number(D(r.abs).abs().toFixed(2)).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  const move = pct.isZero() ? "flat" : `${dir} ${pct.abs().toFixed(1)}% (${amount})`;
  const when =
    input.phase.phase === "during" && input.phase.day
      ? ` after ${input.phase.day} of 5 pilot days`
      : input.phase.phase === "after"
        ? " at the end of the pilot"
        : "";
  return `The paper portfolio is ${move}${when}, with ${input.completed} of ${target} required trades completed.`;
}
