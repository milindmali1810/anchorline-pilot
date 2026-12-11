// One-off LIVE check of the Gemini integration (owner: AI/Intel). Makes exactly 2 real API calls:
//   1. assessEvent on a hand-written FIXTURE article (not real news; the company and ticker are invented);
//   2. interpretEmail on a tiny fake policy email.
// It never touches a database: the assessment runs against an in-memory stand-in that only prints what would
// have been written, and the policy usage record is printed instead of inserted. Never prints the API key.
// Usage: npx tsx --env-file=<path to .env.local> scripts/llm-smoke.ts
import { DEFAULT_POLICY } from "../src/contracts/policy";
import { ASSESS_GEMINI_MODEL, assessEvent } from "../src/intel/assess";
import { geminiEnabled, getGeminiClient } from "../src/intel/gemini";
import type { StoredEvent } from "../src/intel/prefilter";
import type { Query } from "../src/news/sources";
import { INTERPRET_GEMINI_MODEL, interpretEmail } from "../src/policy/interpret";

if (!geminiEnabled()) {
  console.error("GEMINI_API_KEY is not set; nothing to verify.");
  process.exit(1);
}

const now = new Date();

/** In-memory stand-in for the 4 statements assessEvent issues. Anything else throws. Nothing is persisted. */
const writes: { table: string; params: unknown[] }[] = [];
const noDb: Query = async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
  const sql = text.replace(/\s+/g, " ").trim();
  if (sql.startsWith("select id, evidence_verified")) return [];
  if (sql.startsWith("select coalesce(sum(cost_usd), 0)")) return [{ total: "0" } as T];
  if (sql.startsWith("insert into ai_usage")) return writes.push({ table: "ai_usage", params }), [{ id: "smoke-usage" } as T];
  if (sql.startsWith("insert into event_assessments")) return writes.push({ table: "event_assessments", params }), [{ id: "smoke-assessment" } as T];
  throw new Error(`llm-smoke: unexpected SQL ${sql.slice(0, 60)}`);
};

// FIXTURE: invented text for a smoke test. It is NOT real news and FXTW is not a real company.
const FIXTURE: StoredEvent = {
  id: "00000000-0000-4000-8000-000000000001",
  sourceId: "fixture",
  canonicalUrl: "https://example.invalid/fixture",
  headline: "FIXTURE: Fixturo Widgets Inc raises full-year revenue guidance after record third quarter",
  summary: null,
  bodyExcerpt:
    "FIXTURE (not real news). Fixturo Widgets Inc (FXTW) reported third-quarter revenue of $412 million, up 18% from a year earlier, and raised its full-year revenue guidance to $1.6 billion from $1.5 billion.",
  publishedAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
  symbols: ["FXTW"],
  cik: null,
  formType: null,
  items: [],
  dedupeKey: "fixture-smoke",
};

async function main() {
  const gemini = getGeminiClient();

  console.log(`\n== 1. assessEvent (${ASSESS_GEMINI_MODEL}) on a FIXTURE article ==`);
  const a = await assessEvent(FIXTURE, { gemini, now, budgetUsd: "1", db: noDb });
  console.log(JSON.stringify({ rejectedReason: a.rejectedReason, evidenceVerified: a.evidenceVerified, injectionSuspected: a.injectionSuspected, usage: a.usage, output: a.output }, null, 2));
  const u = writes.find((w) => w.table === "ai_usage");
  if (u) console.log("ai_usage row (not written):", JSON.stringify({ model: u.params[1], input: u.params[3], output: u.params[4], cache_read: u.params[5], cost_usd: u.params[7], pricing_ref: u.params[8], request_id: u.params[9] }));

  console.log(`\n== 2. interpretEmail (${INTERPRET_GEMINI_MODEL}) on a fake policy email ==`);
  const i = await interpretEmail(
    { subject: "FIXTURE policy change", body: "Please lower the max position size to 5% and stop trading TSLA. Thanks.", current: DEFAULT_POLICY },
    { gemini, record: async (r) => console.log("ai_usage row (not written):", JSON.stringify(r)) },
  );
  console.log(JSON.stringify(i, null, 2));
}

main().catch((e) => {
  console.error("llm-smoke failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
