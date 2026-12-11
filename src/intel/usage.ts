// AI usage metering + daily budget guard (owner: AI/Intel).
// Every LLM API call (Anthropic or Gemini) is recorded in ai_usage with the response's token counts and a cost
// computed here.
// The guard only gates NEW assessments; exits, risk checks and reporting never call it.
import { D, Decimal } from "@/lib/money";
import { ET, dateIn, zonedToUtc } from "@/lib/time";
import { type Query, defaultQuery } from "@/news/sources";

export const PRICING_REF = "claude-api skill model table cached 2026-11-03";
export const GEMINI_PRICING_REF = "https://ai.google.dev/gemini-api/docs/pricing (Standard paid tier) read 2026-12-11";

interface ModelPrice {
  inputPerMTok: string;
  outputPerMTok: string;
  /** Prompts above this many input tokens bill at the long-context rates (when listed). */
  longContextThreshold?: number;
  longInputPerMTok?: string;
  longOutputPerMTok?: string;
  /** Listed cache-read price; when absent we bill cache reads at the full input rate (conservative). */
  cacheReadPerMTok?: string;
  /** Where the price came from (stored in ai_usage.pricing_ref); defaults to PRICING_REF. */
  ref?: string;
  /** A published price change: from this UTC instant these rates replace the ones above. */
  next?: { fromUtc: string; inputPerMTok: string; outputPerMTok: string; cacheReadPerMTok?: string };
}

/**
 * Per-MTok USD prices (VERIFIED against the claude-api skill model table, cached 2026-11-03):
 * Haiku 5.5 $0.10 in / $0.50 out for prompts ≤100K, $0.50 / $2.50 beyond; Sonnet 5.5 $2 / $10, cache reads $0.10.
 * ASSUMPTION: cache writes bill at 1.25× the input rate (standard 5-min TTL multiplier); unlisted cache-read
 * prices bill at the full input rate. We send no cache_control, so both normally stay 0.
 */
export const PRICING: Readonly<Record<string, ModelPrice>> = Object.freeze({
  "claude-haiku-5-5": {
    inputPerMTok: "0.10",
    outputPerMTok: "0.50",
    longContextThreshold: 100_000,
    longInputPerMTok: "0.50",
    longOutputPerMTok: "2.50",
  },
  "claude-sonnet-5-5": { inputPerMTok: "2", outputPerMTok: "10", cacheReadPerMTok: "0.10" },
  /**
   * Gemini, Standard paid tier, per MTok, VERIFIED on the official pricing page on 2026-12-11. Output prices
   * include thinking tokens; no prompt-size tiers are listed for these models. Cache-read = context caching price
   * (implicit caching; we create no explicit caches, so no storage charge applies).
   */
  "gemini-3.5-flash-lite": { inputPerMTok: "0.30", outputPerMTok: "2.50", cacheReadPerMTok: "0.03", ref: GEMINI_PRICING_REF },
  "gemini-3.8-flash": {
    inputPerMTok: "0.75", // "through December 31, 2026"
    outputPerMTok: "3.75",
    cacheReadPerMTok: "0.075",
    ref: GEMINI_PRICING_REF,
    next: { fromUtc: "2027-01-01T00:00:00Z", inputPerMTok: "1.50", outputPerMTok: "7.50", cacheReadPerMTok: "0.15" }, // "starting January 1, 2027"
  },
});
const CACHE_WRITE_MULTIPLIER = "1.25";

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Pure: USD cost of one call made at `at`. Throws for an unpriced model (we never record a guessed cost). */
export function computeCostUsd(model: string, u: TokenUsage, at: Date = new Date()): Decimal {
  const listed = PRICING[model];
  if (!listed) throw new Error(`No pricing for model ${model}; add it to PRICING with a source before calling it`);
  const p: ModelPrice = listed.next && at.getTime() >= Date.parse(listed.next.fromUtc) ? { ...listed, ...listed.next } : listed;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  const promptTokens = u.input_tokens + cacheRead + cacheWrite;
  const long = p.longContextThreshold !== undefined && promptTokens > p.longContextThreshold;
  const inRate = D(long ? p.longInputPerMTok : p.inputPerMTok);
  const outRate = D(long ? p.longOutputPerMTok : p.outputPerMTok);
  const readRate = p.cacheReadPerMTok && !long ? D(p.cacheReadPerMTok) : inRate;
  return D(u.input_tokens)
    .mul(inRate)
    .plus(D(u.output_tokens).mul(outRate))
    .plus(D(cacheRead).mul(readRate))
    .plus(D(cacheWrite).mul(inRate).mul(CACHE_WRITE_MULTIPLIER))
    .div(1_000_000)
    .toDecimalPlaces(8);
}

export async function recordUsage(args: {
  model: string;
  purpose: string;
  usage: TokenUsage;
  requestId?: string | null;
  at?: Date;
  db?: Query;
}): Promise<{ id: string; costUsd: string }> {
  const db = args.db ?? defaultQuery;
  const at = args.at ?? new Date();
  const cost = computeCostUsd(args.model, args.usage, at).toFixed();
  const rows = await db<{ id: string }>(
    `insert into ai_usage (at, model, purpose, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
       cost_usd, pricing_ref, request_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
    [
      at.toISOString(),
      args.model,
      args.purpose,
      args.usage.input_tokens,
      args.usage.output_tokens,
      args.usage.cache_read_input_tokens ?? 0,
      args.usage.cache_creation_input_tokens ?? 0,
      cost,
      PRICING[args.model].ref ?? PRICING_REF,
      args.requestId ?? null,
    ],
  );
  return { id: rows[0].id, costUsd: cost };
}

/** Start of the current US/Eastern calendar day (the budget day), as UTC. */
export function budgetDayStart(now: Date): Date {
  return zonedToUtc(dateIn(now, ET), "00:00", ET);
}

export async function spentToday(now: Date = new Date(), db: Query = defaultQuery): Promise<Decimal> {
  const rows = await db<{ total: string | number | null }>(
    `select coalesce(sum(cost_usd), 0)::text as total from ai_usage where at >= $1`,
    [budgetDayStart(now).toISOString()],
  );
  return D(rows[0]?.total ?? 0);
}

/** DOCUMENTED ASSUMPTION: used only when AI_DAILY_BUDGET_USD is unset. */
export const DEFAULT_AI_DAILY_BUDGET_USD = "1.00";

/** Daily budget from env. A malformed value fails closed (budget 0 ⇒ no new assessments). */
export function dailyBudgetUsd(env: Record<string, string | undefined> = process.env): Decimal {
  const raw = env.AI_DAILY_BUDGET_USD?.trim();
  if (!raw) return D(DEFAULT_AI_DAILY_BUDGET_USD);
  try {
    const v = D(raw);
    return v.isFinite() && v.gte(0) ? v : D(0);
  } catch {
    return D(0);
  }
}

/**
 * OWNER DECISION (2026-12-11): stay on the Gemini free tier and make at most this many assessment calls a day, so
 * the key's requests-per-day limit is never hit; on busy days lower-ranked news is simply not assessed.
 * Override with AI_DAILY_CALL_CAP. Policy-email interpretation uses another model and is not capped.
 */
export const DEFAULT_AI_DAILY_CALL_CAP = 280;

/** Daily cap on assessment calls. A malformed value fails closed (0 ⇒ no new assessments). */
export function dailyCallCap(env: Record<string, string | undefined> = process.env): number {
  const raw = env.AI_DAILY_CALL_CAP?.trim();
  if (!raw) return DEFAULT_AI_DAILY_CALL_CAP;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/** Google resets the free tier's daily request count at midnight Pacific, so the call cap counts that day. */
export const QUOTA_TZ = "America/Los_Angeles";
export function quotaDayStart(now: Date): Date {
  return zonedToUtc(dateIn(now, QUOTA_TZ), "00:00", QUOTA_TZ);
}

export async function assessCallsToday(now: Date = new Date(), db: Query = defaultQuery): Promise<number> {
  const rows = await db<{ n: number | string }>(
    `select count(*)::int as n from ai_usage where purpose like 'assess:%' and at >= $1`,
    [quotaDayStart(now).toISOString()],
  );
  return Number(rows[0]?.n ?? 0);
}

export interface BudgetCheck {
  ok: boolean;
  spentUsd: string;
  budgetUsd: string;
  callsToday: number;
  callCap: number;
  reason: "ai_budget_exhausted" | "ai_daily_call_cap" | null;
}

/** Guard for NEW assessments only (dollar budget and daily call cap). Never call this on exit, risk or reporting paths. */
export async function checkAiBudget(
  opts: { now?: Date; budgetUsd?: Decimal.Value; callCap?: number; db?: Query } = {},
): Promise<BudgetCheck> {
  const now = opts.now ?? new Date();
  const db = opts.db ?? defaultQuery;
  const budget = opts.budgetUsd !== undefined ? D(opts.budgetUsd) : dailyBudgetUsd();
  const cap = opts.callCap ?? dailyCallCap();
  const spent = await spentToday(now, db);
  const calls = await assessCallsToday(now, db);
  const reason = !spent.lt(budget) ? "ai_budget_exhausted" : calls >= cap ? "ai_daily_call_cap" : null;
  return { ok: reason === null, spentUsd: spent.toFixed(), budgetUsd: budget.toFixed(), callsToday: calls, callCap: cap, reason };
}
