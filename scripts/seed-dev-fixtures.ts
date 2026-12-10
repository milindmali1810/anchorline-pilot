// Dev-only visual-review fixtures for the dashboards. Every row is CLEARLY LABELLED:
//   headlines / rationales / reasons start with "[FIXTURE]", source id 'fixture', URLs https://example.com/fixture/...,
//   ids / client order ids prefixed "fixture-", snapshots carry raw.fixture = true. Dashboards show a FIXTURE banner
//   whenever the 'fixture' source exists.
// Safety: refuses to run unless DATABASE_URL and DATABASE_URL_PROD are both set and point at DIFFERENT hosts
//   (i.e. DATABASE_URL is the Neon dev branch). Never touches non-fixture rows.
// Usage:
//   npx tsx --env-file=.env.local scripts/seed-dev-fixtures.ts           # (re)write fixtures
//   npx tsx --env-file=.env.local scripts/seed-dev-fixtures.ts --clear   # delete fixture rows only
import { randomUUID } from "node:crypto";
import type { PoolClient } from "@neondatabase/serverless";
import { withTx } from "../src/lib/db";

const TAG = "[FIXTURE]";

function hostOf(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set; refusing to run (cannot prove this is the dev branch).`);
  try {
    return new URL(v).host;
  } catch {
    throw new Error(`${name} is not a valid URL; refusing to run.`);
  }
}

function assertDevBranch(): string {
  const dev = hostOf("DATABASE_URL");
  const prod = hostOf("DATABASE_URL_PROD");
  if (dev === prod) throw new Error(`DATABASE_URL host equals DATABASE_URL_PROD host (${dev}); refusing to touch production.`);
  return dev;
}

/** Deletes only fixture-labelled rows, children first. Returns counts per table. */
async function clearFixtures(c: PoolClient): Promise<Record<string, number>> {
  const steps: [string, string][] = [
    ["fills", `delete from fills where id like 'fixture-%'`],
    ["orders", `delete from orders where id like 'fixture-%'`],
    ["trade_intents", `delete from trade_intents where client_order_id like 'fixture-%'`],
    ["source_credibility_history", `delete from source_credibility_history where source_id = 'fixture'`],
    ["positions", `delete from positions where source_id = 'fixture' and rationale like '[FIXTURE]%'`],
    ["candidates", `delete from candidates where assessment_id in (select id from event_assessments where prompt_version = 'fixture')`],
    ["event_assessments", `delete from event_assessments where prompt_version = 'fixture'`],
    ["news_events", `delete from news_events where source_id = 'fixture'`],
    ["news_sources", `delete from news_sources where id = 'fixture'`],
    ["portfolio_snapshots", `delete from portfolio_snapshots where raw->>'fixture' = 'true'`],
    ["ai_usage", `delete from ai_usage where purpose = 'fixture'`],
    ["cost_entries", `delete from cost_entries where category = 'fixture'`],
    ["job_runs", `delete from job_runs where trigger = 'fixture'`],
    ["incidents", `delete from incidents where kind = 'fixture'`],
    ["inbound_emails", `delete from inbound_emails where message_id like '<fixture-%'`],
    ["outbound_emails", `delete from outbound_emails where idempotency_key like 'fixture:%'`],
  ];
  const out: Record<string, number> = {};
  for (const [table, sql] of steps) out[table] = (await c.query(sql)).rowCount ?? 0;
  return out;
}

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const etDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ms));

interface TradeSpec {
  symbol: string;
  headline: string;
  status: "open" | "closed";
  qty: number;
  entry: number;
  exit?: number;
  current?: number;
  openedHoursAgo: number;
  closedHoursAgo?: number;
  deadlineInHours: number; // relative to now
  exitReason?: string;
}

const TRADES: TradeSpec[] = [
  { symbol: "AAPL", headline: "Apple raises full-year services guidance", status: "closed", qty: 40, entry: 192.1, exit: 195.4, openedHoursAgo: 70, closedHoursAgo: 30, deadlineInHours: -10, exitReason: "take_profit" },
  { symbol: "MSFT", headline: "Microsoft signs multi-year federal cloud contract", status: "closed", qty: 15, entry: 420.0, exit: 412.3, openedHoursAgo: 66, closedHoursAgo: 20, deadlineInHours: -5, exitReason: "stop_loss" },
  { symbol: "NVDA", headline: "NVIDIA announces new data-centre supply agreement", status: "open", qty: 50, entry: 131.2, current: 133.05, openedHoursAgo: 26, deadlineInHours: 30 },
  { symbol: "JPM", headline: "JPMorgan announces $10bn share buyback", status: "open", qty: 30, entry: 241.5, current: 240.1, openedHoursAgo: 50, deadlineInHours: 3 },
];

const REJECTS = [
  { symbol: "TSLA", headline: "Tesla files 8-K on executive appointment", reason: "Score 0.52 below threshold 0.65: low materiality for an executive appointment." },
  { symbol: "KO", headline: "Coca-Cola reaffirms dividend", reason: "No observed price reaction within 15 minutes; market confirmation gate failed." },
  { symbol: "XOM", headline: "Exxon press release on refinery maintenance", reason: "Evidence quote not found verbatim in the retrieved text." },
];

async function writeFixtures(c: PoolClient) {
  const now = Date.now();
  const written: Record<string, number> = {};
  const bump = (t: string, n = 1) => (written[t] = (written[t] ?? 0) + n);

  const pv = await c.query(`select max(version) as v from policy_versions`);
  const policyVersion = pv.rows[0]?.v;
  if (!policyVersion) throw new Error("No policy_versions row. Run `npm run db:migrate` on the dev branch first.");

  await c.query(
    `insert into news_sources (id, name, kind, prior_alpha, prior_beta, alpha, beta, credibility, sample_size)
     values ('fixture', '${TAG} Fixture source (dev only)', 'aggregator', 5, 5, 6, 5, 0.545, 2)`,
  );
  bump("news_sources");

  const mkEvent = async (symbol: string, headline: string, hoursAgo: number) => {
    const id = randomUUID();
    const slug = `${symbol.toLowerCase()}-${id.slice(0, 8)}`;
    await c.query(
      `insert into news_events (id, source_id, external_id, canonical_url, headline, summary, body_excerpt, published_at, retrieved_at, symbols, dedupe_key, raw)
       values ($1, 'fixture', $2, $3, $4, $5, $6, $7, $7, $8, $2, '{"fixture": true}')`,
      [id, `fixture-${slug}`, `https://example.com/fixture/${slug}`, `${TAG} ${headline}`, `${TAG} Fixture summary.`, `${TAG} Fixture body text for visual review.`, iso(now - hoursAgo * H), [symbol]],
    );
    bump("news_events");
    const usage = randomUUID();
    await c.query(
      `insert into ai_usage (id, at, model, purpose, input_tokens, output_tokens, cost_usd, pricing_ref)
       values ($1, $2, 'claude-haiku-5-5', 'fixture', 1800, 220, 0.00029, '${TAG} not a real API call')`,
      [usage, iso(now - hoursAgo * H + 60_000)],
    );
    bump("ai_usage");
    const assessment = randomUUID();
    await c.query(
      `insert into event_assessments (id, news_event_id, symbol, model, prompt_version, category, direction, materiality, direction_confidence,
                                      mechanism, evidence_quote, evidence_verified, ai_usage_id, created_at)
       values ($1, $2, $3, 'claude-haiku-5-5', 'fixture', 'other', 'bullish', 0.7, 0.66, $4, $5, true, $6, $7)`,
      [assessment, id, symbol, `${TAG} Fixture mechanism.`, `${TAG} Fixture evidence quote.`, usage, iso(now - hoursAgo * H + 90_000)],
    );
    bump("event_assessments");
    return { eventId: id, assessmentId: assessment };
  };

  const factors = (score: number) => ({
    materiality: { value: 0.7, weight: 0.25 },
    direction_confidence: { value: 0.66, weight: 0.2 },
    market_confirmation: { value: score > 0.6 ? 0.8 : 0.2, weight: 0.2 },
    source_credibility: { value: 0.5, weight: 0.15 },
    freshness: { value: 0.9, weight: 0.1 },
    liquidity: { value: 0.95, weight: 0.1 },
  });

  const brokerPositions: { symbol: string; qty: string; market_value: string; current_price: string; unrealized_pl: string }[] = [];

  for (const t of TRADES) {
    const { eventId, assessmentId } = await mkEvent(t.symbol, t.headline, t.openedHoursAgo + 0.2);
    const candidate = randomUUID();
    await c.query(
      `insert into candidates (id, assessment_id, symbol, scored_at, factors, score, threshold, decision, policy_version, market)
       values ($1, $2, $3, $4, $5, 0.71, 0.65, 'trade', $6, '{"fixture": true}')`,
      [candidate, assessmentId, t.symbol, iso(now - (t.openedHoursAgo + 0.1) * H), JSON.stringify(factors(0.71)), policyVersion],
    );
    bump("candidates");
    const position = randomUUID();
    const opened = now - t.openedHoursAgo * H;
    const closed = t.closedHoursAgo !== undefined ? now - t.closedHoursAgo * H : null;
    const pnl = t.exit !== undefined ? ((t.exit - t.entry) * t.qty).toFixed(2) : null;
    await c.query(
      `insert into positions (id, symbol, status, candidate_id, news_event_id, source_id, rationale, policy_version, entry_session, deadline_at,
                              qty, entry_qty, entry_avg_price, exit_qty, exit_avg_price, realized_pnl, exit_reason, opened_at, closed_at, created_at)
       values ($1, $2, $3, $4, $5, 'fixture', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $17)`,
      [
        position, t.symbol, t.status, candidate, eventId,
        `${TAG} Bought ${t.symbol} after the news “${t.headline}”. Fixture rationale for visual review only.`,
        policyVersion, etDate(opened), iso(now + t.deadlineInHours * H),
        t.status === "open" ? t.qty : 0, t.qty, t.entry, t.status === "closed" ? t.qty : 0, t.exit ?? null, pnl, t.exitReason ?? null,
        iso(opened), closed ? iso(closed) : null,
      ],
    );
    bump("positions");
    const intent = randomUUID();
    const coid = `fixture-entry-${t.symbol}-${position.slice(0, 8)}`;
    await c.query(
      `insert into trade_intents (id, position_id, candidate_id, symbol, side, purpose, order_type, qty, limit_price, client_order_id, rationale,
                                  risk_checks, risk_passed, policy_version, status, created_at)
       values ($1, $2, $3, $4, 'buy', 'entry', 'limit', $5, $6, $7, $8, $9, true, $10, 'acknowledged', $11)`,
      [
        intent, position, candidate, t.symbol, t.qty, t.entry, coid, `${TAG} entry`,
        JSON.stringify([
          { check: "paper_only", passed: true, detail: `${TAG} paper host` },
          { check: "per_symbol_cap", passed: true, detail: `${TAG} ${((t.qty * t.entry) / 1000).toFixed(1)}% ≤ 9% entry cap` },
          { check: "cash_reserve", passed: true, detail: `${TAG} cash after trade above 10%` },
          { check: "news_evidence", passed: true, detail: `${TAG} quote verified` },
        ]),
        policyVersion, iso(opened - 30_000),
      ],
    );
    bump("trade_intents");
    const order = `fixture-order-${position.slice(0, 8)}`;
    await c.query(
      `insert into orders (id, client_order_id, intent_id, symbol, side, type, time_in_force, qty, limit_price, status, filled_qty, filled_avg_price, submitted_at, raw)
       values ($1, $2, $3, $4, 'buy', 'limit', 'day', $5, $6, 'filled', $5, $6, $7, '{"fixture": true}')`,
      [order, coid, intent, t.symbol, t.qty, t.entry, iso(opened - 20_000)],
    );
    bump("orders");
    await c.query(
      `insert into fills (id, order_id, symbol, side, qty, price, transaction_time, fill_type, position_id, raw)
       values ($1, $2, $3, 'buy', $4, $5, $6, 'fill', $7, '{"fixture": true}')`,
      [`fixture-fill-${position.slice(0, 8)}`, order, t.symbol, t.qty, t.entry, iso(opened), position],
    );
    bump("fills");
    if (t.status === "closed" && closed) {
      const exitOrder = `fixture-order-x-${position.slice(0, 8)}`;
      const exitIntent = randomUUID();
      await c.query(
        `insert into trade_intents (id, position_id, symbol, side, purpose, order_type, qty, client_order_id, rationale, risk_checks, risk_passed, policy_version, status, created_at)
         values ($1, $2, $3, 'sell', 'exit', 'market', $4, $5, $6, '[]', true, $7, 'acknowledged', $8)`,
        [exitIntent, position, t.symbol, t.qty, `fixture-exit-${t.symbol}-${position.slice(0, 8)}`, `${TAG} exit`, policyVersion, iso(closed - 30_000)],
      );
      await c.query(
        `insert into orders (id, client_order_id, intent_id, symbol, side, type, time_in_force, qty, status, filled_qty, filled_avg_price, submitted_at, raw)
         values ($1, $2, $3, $4, 'sell', 'market', 'day', $5, 'filled', $5, $6, $7, '{"fixture": true}')`,
        [exitOrder, `fixture-exit-${t.symbol}-${position.slice(0, 8)}`, exitIntent, t.symbol, t.qty, t.exit, iso(closed - 20_000)],
      );
      await c.query(
        `insert into fills (id, order_id, symbol, side, qty, price, transaction_time, fill_type, position_id, raw)
         values ($1, $2, $3, 'sell', $4, $5, $6, 'fill', $7, '{"fixture": true}')`,
        [`fixture-fill-x-${position.slice(0, 8)}`, exitOrder, t.symbol, t.qty, t.exit, iso(closed), position],
      );
      bump("trade_intents");
      bump("orders");
      bump("fills");
      const win = (t.exit ?? 0) > t.entry;
      await c.query(
        `insert into source_credibility_history (source_id, position_id, prev_score, new_score, alpha, beta, sample_size, outcome, reason, created_at)
         values ('fixture', $1, $2, $3, $4, 5, 1, $5, $6, $7)`,
        [position, 0.5, win ? 0.545 : 0.5, win ? 6 : 5, win ? 1 : 0, `${TAG} ${win ? "Win" : "Loss"} on ${t.symbol}.`, iso(closed + 60_000)],
      );
      bump("source_credibility_history");
    } else {
      const mv = (t.qty * (t.current ?? t.entry)).toFixed(2);
      brokerPositions.push({
        symbol: t.symbol,
        qty: String(t.qty),
        market_value: mv,
        current_price: String(t.current ?? t.entry),
        unrealized_pl: ((((t.current ?? t.entry) - t.entry) * t.qty)).toFixed(2),
      });
    }
  }

  for (const [i, r] of REJECTS.entries()) {
    const { assessmentId } = await mkEvent(r.symbol, r.headline, 8 + i * 5);
    await c.query(
      `insert into candidates (id, assessment_id, symbol, scored_at, factors, score, threshold, decision, reject_reason, policy_version)
       values ($1, $2, $3, $4, $5, 0.52, 0.65, 'reject', $6, $7)`,
      [randomUUID(), assessmentId, r.symbol, iso(now - (8 + i * 5) * H + 120_000), JSON.stringify(factors(0.52)), `${TAG} ${r.reason}`, policyVersion],
    );
    bump("candidates");
  }

  // Hourly snapshots for the last 72 h. Equity path is a fixed fixture curve, not market data.
  const invested = brokerPositions.reduce((s, p) => s + Number(p.market_value), 0);
  for (let h = 72; h >= 0; h--) {
    const equity = 100000 + (72 - h) * 9.5 + Math.round(Math.sin(h / 5) * 140);
    await c.query(
      `insert into portfolio_snapshots (taken_at, equity, cash, long_market_value, last_equity, open_positions, raw)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [iso(now - h * H), equity, (equity - invested).toFixed(2), invested.toFixed(2), 100000 + (72 - Math.min(72, h + 24)) * 9.5, brokerPositions.length, JSON.stringify({ fixture: true, positions: h === 0 ? brokerPositions : [] })],
    );
    bump("portfolio_snapshots");
  }

  for (let d = 2; d >= 0; d--) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(now - d * 24 * H));
    await c.query(
      `insert into cost_entries (day, category, amount_usd, basis, note) values ($1, 'fixture', $2, $3, $4)`,
      [day, d === 0 ? null : 0, d === 0 ? "unknown" : "free_tier_confirmed", `${TAG} Fixture cost entry`],
    );
    bump("cost_entries");
  }

  const jobs: [string, string, string | null][] = [
    ["fixture:news-scan", "ok", null],
    ["fixture:decision-run", "ok", null],
    ["fixture:exit-sweep", "ok", null],
    ["fixture:inbox-check", "error", `${TAG} IMAP login timed out (fixture)`],
    ["fixture:daily-report", "ok", null],
  ];
  for (const [job, status, error] of jobs) {
    await c.query(
      `insert into job_runs (job, trigger, started_at, finished_at, status, detail) values ($1, 'fixture', $2, $3, $4, $5)`,
      [job, iso(now - 5 * 60_000), iso(now - 5 * 60_000 + 2300), status, JSON.stringify(error ? { error, fixture: true } : { fixture: true })],
    );
    bump("job_runs");
  }

  await c.query(`insert into incidents (at, severity, kind, message) values ($1, 'medium', 'fixture', $2)`, [iso(now - 4 * H), `${TAG} Example incident for layout review.`]);
  bump("incidents");

  await c.query(
    `insert into inbound_emails (message_id, from_addr, subject, sent_at, received_at, auth, authenticated, body_text, status, decision, processed_at)
     values ('<fixture-1@example.com>', 'someone@example.com', $1, $2, $2, '{"verdict": "fail", "dkim": "none", "reason": "[FIXTURE] sender not authorised"}', false, $3, 'quarantined', '{"summary": "[FIXTURE] Quarantined: failed authentication; not applied."}', $2),
            ('<fixture-2@example.com>', 'fixture@example.com', $4, $5, $5, '{"verdict": "pass", "dkim": "pass"}', true, $3, 'ignored', '{"summary": "[FIXTURE] Received, not a policy change: a question about the daily report."}', $5)`,
    [`${TAG} Please buy more`, iso(now - 6 * H), `${TAG} body`, `${TAG} Question about the report`, iso(now - 3 * H)],
  );
  bump("inbound_emails", 2);

  await c.query(
    `insert into outbound_emails (kind, idempotency_key, to_addr, subject, body_text, status, attempts, created_at, sent_at)
     values ('daily_report', $1, 'fixture@example.com', $2, $3, 'sent', 1, $4, $4)`,
    [`fixture:daily_report:${etDate(now)}`, `${TAG} Daily report`, `${TAG} Fixture report body for layout review.\nNo real figures.`, iso(now - 2 * H)],
  );
  bump("outbound_emails");

  return written;
}

async function main() {
  const clear = process.argv.includes("--clear");
  const host = assertDevBranch();
  console.log(`Target: ${host} (differs from DATABASE_URL_PROD host). Mode: ${clear ? "clear" : "write"}.`);
  const result = await withTx(async (c) => {
    const removed = await clearFixtures(c);
    const written = clear ? {} : await writeFixtures(c);
    return { removed, written };
  });
  const fmt = (o: Record<string, number>) =>
    Object.entries(o)
      .filter(([, n]) => n > 0)
      .map(([t, n]) => `  ${t.padEnd(28)} ${n}`)
      .join("\n") || "  (none)";
  console.log(`Removed existing fixture rows:\n${fmt(result.removed)}`);
  if (!clear) console.log(`Wrote fixture rows (all labelled ${TAG} / source 'fixture' / ids 'fixture-'):\n${fmt(result.written)}`);
}

main().catch((e) => {
  console.error(`seed-dev-fixtures: ${(e as Error).message}`);
  process.exit(1);
});
