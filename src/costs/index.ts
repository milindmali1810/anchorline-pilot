// Cost accounting (owner: SRE). AI cost is metered per call (ai_usage); everything else is an explicit
// cost_entries row with an honest basis. Unknown amounts stay null — never silently zero.
//
// Day boundary: IST calendar date (Asia/Kolkata). The daily report is read in India at 19:00 IST, so
// costs line up with the reader's calendar. Trade-off: one US session (20:00–02:30 IST) spans two IST
// dates, so per-session attribution would need the ET date instead.
import { D, Decimal } from "@/lib/money";
import { q } from "@/lib/db";

export type CostBasis = "billed" | "measured" | "estimate" | "free_tier_confirmed" | "unknown";

export interface CostEntry {
  day: string; // YYYY-MM-DD (IST)
  category: string;
  amountUsd: string | null; // null = unknown
  basis: CostBasis;
  note: string;
}

/** Categories every day should have a fixed-cost row for; a missing one is reported as unknown. */
export const FIXED_CATEGORIES = ["hosting", "database", "email", "market_data", "news", "scheduler"] as const;

const daysInMonth = (day: string) => {
  const [y, m] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** Pure: the fixed-cost rows for one day. COST_VERCEL_PLAN = 'hobby' | 'pro'; anything else → unknown. */
export function fixedCostRows(day: string, vercelPlan: string | undefined): CostEntry[] {
  const plan = vercelPlan?.trim().toLowerCase();
  const hosting: CostEntry =
    plan === "hobby"
      ? { day, category: "hosting", amountUsd: "0", basis: "free_tier_confirmed", note: "Vercel Hobby plan (free)" }
      : plan === "pro"
        ? {
            day,
            category: "hosting",
            amountUsd: D(20).div(daysInMonth(day)).toDecimalPlaces(4).toFixed(4),
            basis: "billed",
            note: `Vercel Pro $20/month prorated over ${daysInMonth(day)} days (usage overages not included)`,
          }
        : {
            day,
            category: "hosting",
            amountUsd: null,
            basis: "unknown",
            note: "COST_VERCEL_PLAN not set to hobby|pro; Vercel plan unknown",
          };
  return [
    hosting,
    { day, category: "database", amountUsd: "0", basis: "free_tier_confirmed", note: "Neon free plan" },
    { day, category: "email", amountUsd: "0", basis: "free_tier_confirmed", note: "Gmail account (free), app password" },
    {
      day,
      category: "market_data",
      amountUsd: "0",
      basis: "free_tier_confirmed",
      note: "Alpaca Basic market data (IEX real-time), free with paper account",
    },
    { day, category: "news", amountUsd: "0", basis: "free_tier_confirmed", note: "SEC EDGAR and public RSS feeds (free)" },
    {
      day,
      category: "scheduler",
      amountUsd: "0",
      basis: "estimate",
      note: "cron-job.org (free) + GitHub Actions backup; assumed within free included minutes, not confirmed",
    },
  ];
}

/** Upsert the fixed-cost rows for a day (idempotent; re-running corrects a changed plan). */
export async function recordFixedCosts(day: string, vercelPlan = process.env.COST_VERCEL_PLAN): Promise<CostEntry[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("day must be YYYY-MM-DD");
  const rows = fixedCostRows(day, vercelPlan);
  for (const r of rows) {
    await q(
      `insert into cost_entries (day, category, amount_usd, basis, note) values ($1, $2, $3, $4, $5)
       on conflict (day, category) do update
         set amount_usd = excluded.amount_usd, basis = excluded.basis, note = excluded.note`,
      [r.day, r.category, r.amountUsd, r.basis, r.note],
    );
  }
  return rows;
}

export interface AiDayRow {
  day: string;
  cost_usd: string;
  calls: number | string;
}

export interface CostEntryRow {
  day: string;
  category: string;
  amount_usd: string | null;
  basis: CostBasis;
  note: string;
}

export interface DailyCost {
  day: string;
  ai: { usd: string; calls: number; basis: "measured" };
  fixed: CostEntry[];
  /** Sum of every known amount. A lower bound whenever `unknown` is non-empty. */
  knownTotalUsd: string;
  /** Categories whose amount is null or that have no row for the day. */
  unknown: string[];
}

function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** Pure: combine per-day AI totals and cost entries for every day in [from, to]. */
export function aggregateDailyCosts(from: string, to: string, ai: AiDayRow[], entries: CostEntryRow[]): DailyCost[] {
  return eachDay(from, to).map((day) => {
    const a = ai.find((r) => r.day === day);
    const fixed: CostEntry[] = entries
      .filter((e) => e.day === day)
      .map((e) => ({ day, category: e.category, amountUsd: e.amount_usd, basis: e.basis, note: e.note }));
    const unknown = fixed.filter((f) => f.amountUsd == null).map((f) => f.category);
    for (const c of FIXED_CATEGORIES) if (!fixed.some((f) => f.category === c)) unknown.push(c);
    const aiUsd = D(a?.cost_usd ?? 0);
    const known = fixed.reduce((s, f) => (f.amountUsd == null ? s : s.plus(f.amountUsd)), new Decimal(aiUsd));
    return {
      day,
      ai: { usd: aiUsd.toFixed(), calls: Number(a?.calls ?? 0), basis: "measured" },
      fixed,
      knownTotalUsd: known.toFixed(),
      unknown,
    };
  });
}

/** Daily costs between two IST dates (inclusive). */
export async function dailyCosts(fromDate: string, toDate: string): Promise<DailyCost[]> {
  const ai = await q<AiDayRow>(
    `select to_char((at at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as day,
            sum(cost_usd)::text as cost_usd, count(*)::int as calls
       from ai_usage
      where (at at time zone 'Asia/Kolkata')::date between $1::date and $2::date
      group by 1`,
    [fromDate, toDate],
  );
  const entries = await q<CostEntryRow>(
    `select to_char(day, 'YYYY-MM-DD') as day, category, amount_usd::text as amount_usd, basis, note
       from cost_entries where day between $1::date and $2::date`,
    [fromDate, toDate],
  );
  return aggregateDailyCosts(fromDate, toDate, ai, entries);
}
