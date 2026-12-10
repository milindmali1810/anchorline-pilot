// Operations & cost view model (DESIGN.md §6 Operations & Cost). Server-only, read-only.
import "server-only";
import { q } from "@/lib/db";
import { D } from "@/lib/money";
import { countCompletedTrades, cumulative, dailyCosts, type CostBasis, type DailyCost, type Dec } from "./calc";
import { iso, toIso } from "./common";
import { dataFreshness, type JobStatus } from "./freshness";

export interface CostEntryVM {
  day: string;
  category: string;
  amount: Dec | null; // null = UNKNOWN
  basis: CostBasis;
  note: string;
}

export interface TodayCost {
  day: string; // IST date
  llm: Dec; // measured: sum(ai_usage.cost_usd) for the IST date
  aiCalls: number;
  other: Dec; // known cost_entries amounts for the date
  total: Dec; // llm + other (known parts only)
  entries: CostEntryVM[];
  hasUnknown: boolean; // any cost_entries row with amount_usd null, or no non-AI entry recorded at all
  nonAiRecorded: boolean;
}

/**
 * Today's running cost (IST calendar day; the firm reports in IST).
 * Calculation: sum(ai_usage.cost_usd) where at is today in Asia/Kolkata [basis: measured per call from the
 * API's usage block × pricing_ref] + sum(cost_entries.amount_usd) where day = today [basis as recorded].
 * cost_entries.day is read as an IST date. A null amount is UNKNOWN and never counted as 0.
 */
export async function todayCost(): Promise<TodayCost> {
  const [ai, entries] = await Promise.all([
    q<{ day: string; cost: string | null; calls: number }>(
      `select (now() at time zone 'Asia/Kolkata')::date::text as day, sum(cost_usd)::text as cost, count(*)::int as calls
         from ai_usage where (at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date`,
    ),
    q<{ day: string; category: string; amount_usd: string | null; basis: CostBasis; note: string }>(
      `select day::text, category, amount_usd::text, basis, note from cost_entries
        where day = (now() at time zone 'Asia/Kolkata')::date order by category`,
    ),
  ]);
  const llm = D(ai[0]?.cost ?? 0);
  const known = entries.filter((e) => e.amount_usd !== null).reduce((s, e) => s.plus(D(e.amount_usd)), D(0));
  return {
    day: ai[0]?.day ?? "",
    llm: llm.toFixed(2),
    aiCalls: Number(ai[0]?.calls ?? 0),
    other: known.toFixed(2),
    total: llm.plus(known).toFixed(2),
    entries: entries.map((e) => ({ day: e.day, category: e.category, amount: e.amount_usd, basis: e.basis, note: e.note })),
    hasUnknown: entries.some((e) => e.amount_usd === null || e.basis === "unknown") || entries.length === 0,
    nonAiRecorded: entries.length > 0,
  };
}

export interface ModelUsageVM {
  model: string;
  calls: number;
  inputTokens: string;
  outputTokens: string;
  cacheReadTokens: string;
  costUsd: Dec;
  pricingRefs: string;
}

export interface IncidentVM {
  id: number;
  at: string;
  severity: string;
  kind: string;
  message: string;
  resolvedAt: string | null;
}

export interface ReportVM {
  id: string;
  kind: string;
  subject: string;
  status: string;
  createdAt: string;
  sentAt: string | null;
  bodyText: string;
  lastError: string | null;
}

export interface OperationsVM {
  now: string;
  daily: (DailyCost & { cumulative: Dec })[];
  totalToDate: Dec;
  anyUnknown: boolean;
  costPerTrade: Dec | null; // totalToDate / completed trades
  completed: number;
  entries: CostEntryVM[];
  byModel: ModelUsageVM[];
  byPurpose: { purpose: string; calls: number; costUsd: Dec }[];
  jobs: JobStatus[];
  incidents: IncidentVM[];
  reports: ReportVM[];
}

/**
 * Operations & cost.
 * - daily: dailyCosts() over ai_usage (bucketed by IST date) and cost_entries; cumulative running sum.
 * - cost per trade: cumulative known cost / completed trades (positions closed with entry_qty > 0).
 * - AI usage by model/purpose: ai_usage grouped; tokens summed; cost = sum(cost_usd).
 * - jobs: dataFreshness().jobs (job_runs latest per job). Incidents: incidents newest first.
 * - reports: outbound_emails newest first (daily/final reports, acks, alerts).
 */
export async function getOperations(): Promise<OperationsVM> {
  const [aiDaily, entries, byModel, byPurpose, fresh, incidents, reports, pos] = await Promise.all([
    q<{ day: string; cost_usd: string }>(
      `select (at at time zone 'Asia/Kolkata')::date::text as day, sum(cost_usd)::text as cost_usd
         from ai_usage group by 1 order by 1`,
    ),
    q<{ day: string; category: string; amount_usd: string | null; basis: CostBasis; note: string }>(
      `select day::text, category, amount_usd::text, basis, note from cost_entries order by day desc, category`,
    ),
    q<{ model: string; calls: number; input_tokens: string; output_tokens: string; cache_read: string; cost: string; refs: string }>(
      `select model, count(*)::int as calls, sum(input_tokens)::text as input_tokens, sum(output_tokens)::text as output_tokens,
              sum(cache_read_tokens)::text as cache_read, sum(cost_usd)::text as cost,
              string_agg(distinct pricing_ref, '; ') as refs
         from ai_usage group by model order by sum(cost_usd) desc`,
    ),
    q<{ purpose: string; calls: number; cost: string }>(
      `select purpose, count(*)::int as calls, sum(cost_usd)::text as cost from ai_usage group by purpose order by sum(cost_usd) desc`,
    ),
    dataFreshness(),
    q<{ id: number; at: string; severity: string; kind: string; message: string; resolved_at: string | null }>(
      `select id::int, ${iso("at")} as at, severity, kind, message, ${iso("resolved_at")} as resolved_at
         from incidents order by (resolved_at is null) desc, at desc limit 50`,
    ),
    q<{ id: string; kind: string; subject: string; status: string; created_at: string; sent_at: string | null; body_text: string; last_error: string | null }>(
      `select id::text, kind, subject, status, ${iso("created_at")} as created_at, ${iso("sent_at")} as sent_at,
              body_text, last_error
         from outbound_emails order by created_at desc limit 20`,
    ),
    q<{ status: string; entry_qty: string }>(`select status, entry_qty::text from positions`),
  ]);

  const daily = dailyCosts(aiDaily, entries.map((e) => ({ day: e.day, amount_usd: e.amount_usd })));
  const cum = cumulative(daily.map((d) => d.total));
  const totalToDate = cum.length ? cum[cum.length - 1] : "0.00";
  const completed = countCompletedTrades(pos);

  return {
    now: new Date().toISOString(),
    daily: daily.map((d, i) => ({ ...d, cumulative: cum[i] })),
    totalToDate,
    anyUnknown: daily.some((d) => d.hasUnknown),
    costPerTrade: completed > 0 ? D(totalToDate).div(completed).toFixed(2) : null,
    completed,
    entries: entries.map((e) => ({ day: e.day, category: e.category, amount: e.amount_usd, basis: e.basis, note: e.note })),
    byModel: byModel.map((m) => ({
      model: m.model,
      calls: m.calls,
      inputTokens: m.input_tokens ?? "0",
      outputTokens: m.output_tokens ?? "0",
      cacheReadTokens: m.cache_read ?? "0",
      costUsd: D(m.cost ?? 0).toFixed(4),
      pricingRefs: m.refs ?? "",
    })),
    byPurpose: byPurpose.map((p) => ({ purpose: p.purpose, calls: p.calls, costUsd: D(p.cost ?? 0).toFixed(4) })),
    jobs: fresh.jobs,
    incidents: incidents.map((i) => ({ ...i, at: toIso(i.at)!, resolvedAt: toIso(i.resolved_at) })),
    reports: reports.map((r) => ({
      id: r.id,
      kind: r.kind,
      subject: r.subject,
      status: r.status,
      createdAt: toIso(r.created_at)!,
      sentAt: toIso(r.sent_at),
      bodyText: r.body_text,
      lastError: r.last_error,
    })),
  };
}
