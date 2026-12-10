// AI usage metering + daily budget guard (owner: AI/Intel).
// Every Anthropic API call is recorded in ai_usage with tokens from response.usage and a cost computed here.
// The guard only gates NEW assessments; exits, risk checks and reporting never call it.
import { D, Decimal } from "@/lib/money";
import { ET, dateIn, zonedToUtc } from "@/lib/time";
import { type Query, defaultQuery } from "@/news/sources";

export const PRICING_REF = "claude-api skill model table cached 2026-11-03";

interface ModelPrice {
  inputPerMTok: string;
  outputPerMTok: string;
  /** Prompts above this many input tokens bill at the long-context rates (when listed). */
  longContextThreshold?: number;
  longInputPerMTok?: string;
  longOutputPerMTok?: string;
  /** Listed cache-read price; when absent we bill cache reads at the full input rate (conservative). */
  cacheReadPerMTok?: string;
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
});
const CACHE_WRITE_MULTIPLIER = "1.25";

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Pure: USD cost of one call. Throws for an unpriced model (we never record a guessed cost). */
export function computeCostUsd(model: string, u: TokenUsage): Decimal {
  const p = PRICING[model];
  if (!p) throw new Error(`No pricing for model ${model}; add it to PRICING with a source before calling it`);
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
  const cost = computeCostUsd(args.model, args.usage).toFixed();
  const rows = await db<{ id: string }>(
    `insert into ai_usage (at, model, purpose, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
       cost_usd, pricing_ref, request_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
    [
      (args.at ?? new Date()).toISOString(),
      args.model,
      args.purpose,
      args.usage.input_tokens,
      args.usage.output_tokens,
      args.usage.cache_read_input_tokens ?? 0,
      args.usage.cache_creation_input_tokens ?? 0,
      cost,
      PRICING_REF,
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

export interface BudgetCheck {
  ok: boolean;
  spentUsd: string;
  budgetUsd: string;
  reason: "ai_budget_exhausted" | null;
}

/** Guard for NEW assessments only. Never call this on exit, risk or reporting paths. */
export async function checkAiBudget(opts: { now?: Date; budgetUsd?: Decimal.Value; db?: Query } = {}): Promise<BudgetCheck> {
  const budget = opts.budgetUsd !== undefined ? D(opts.budgetUsd) : dailyBudgetUsd();
  const spent = await spentToday(opts.now ?? new Date(), opts.db ?? defaultQuery);
  const ok = spent.lt(budget);
  return { ok, spentUsd: spent.toFixed(), budgetUsd: budget.toFixed(), reason: ok ? null : "ai_budget_exhausted" };
}
