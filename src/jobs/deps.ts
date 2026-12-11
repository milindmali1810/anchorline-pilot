// Production wiring of TickDeps (owner: Director): the real modules plus the few SQL statements the tick needs.
// Tests never import this file's defaults; they build TickDeps from fakes (tests/jobs/fakes.ts).
import type { NewsItem } from "@/contracts/intel";
import {
  cancelOpenEntries,
  exitPosition,
  openPosition,
  placeProtectiveStop,
  reconcile,
  type ExecutionBroker,
} from "@/execution/engine";
import { pgStore } from "@/execution/store";
import { currentPolicy } from "@/policy/store";
import { q } from "@/lib/db";
import { assessEvent } from "@/intel/assess";
import { selectEventsForAssessment } from "@/intel/prefilter";
import { checkAiBudget } from "@/intel/usage";
import { fetchNew as fetchEdgar } from "@/news/edgar";
import { fetchNew as fetchPrn } from "@/news/prnewswire";
import { fetchNew as fetchAlpaca, type GetNews } from "@/news/alpaca";
import { ingest } from "@/news/ingest";
import { fetchHalts } from "@/news/halts";
import { applyOutcome } from "@/learning/credibility";
import { pollInbox } from "@/mail/inbound";
import { retryFailedEmails, sendEmail } from "@/mail/smtp";
import { buildDailyReport, buildFinalReport } from "@/mail/report";
import { recordFixedCosts } from "@/costs";
import { connectBroker, type ClientFactory, type Env } from "./env";
import type { TickBroker, TickDeps } from "./tick";

/** Adapt the broker client's camelCase getNews to the news adapter's raw-API page shape. */
export function getNewsVia(client: Pick<TickBroker, "getNews">): GetNews {
  return async (p) => {
    const page = await client.getNews(p);
    return {
      news: page.items.map((n) => ({
        id: n.id,
        headline: n.headline,
        author: n.author,
        created_at: n.createdAt,
        updated_at: n.updatedAt,
        summary: n.summary,
        content: n.content,
        symbols: n.symbols,
        source: n.source,
        url: n.url,
      })),
      next_page_token: page.nextPageToken,
    };
  };
}

// The execution engine is typed against AlpacaClient's subset; TickBroker is a superset of that subset.
const exec = (c: TickBroker): ExecutionBroker => c;

export function defaultTickDeps(opts: { env?: Env; clientFactory?: ClientFactory } = {}): TickDeps {
  const env = opts.env ?? process.env;
  const store = pgStore();
  return {
    env,
    now: () => new Date(),
    connectBroker: () => connectBroker(env, opts.clientFactory),

    currentPolicy,
    async getState<T>(key: string) {
      const rows = await q<{ value: T }>("select value from system_state where key = $1", [key]);
      return rows[0]?.value ?? null;
    },
    async setState(key, value) {
      await q(
        `insert into system_state (key, value, updated_at) values ($1, $2::jsonb, now())
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [key, JSON.stringify(value)],
      );
    },
    async claimSlot(key, minIntervalSec, now) {
      const rows = await q(
        `insert into system_state (key, value, updated_at) values ($1, $2::jsonb, $3)
         on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at
         where system_state.updated_at <= $3::timestamptz - make_interval(secs => $4)
         returning key`,
        [key, JSON.stringify({ at: now.toISOString() }), now.toISOString(), minIntervalSec],
      );
      return rows.length === 1;
    },

    reconcile: (c) => reconcile(exec(c), { store }),
    listActivePositions: () => store.listActivePositions(),
    async positionExtras(ids) {
      if (ids.length === 0) return [];
      const rows = await q<{ id: string; score: string | null; ref_price: string | null; deadline_at: string | Date | null }>(
        `select p.id, c.score::text as score, c.market->>'refPrice' as ref_price, p.deadline_at
           from positions p left join candidates c on c.id = p.candidate_id
          where p.id = any($1::uuid[])`,
        [ids],
      );
      return rows.map((r) => ({
        id: String(r.id),
        score: r.score === null ? null : Number(r.score),
        refPrice: r.ref_price === null || r.ref_price === "" ? null : Number(r.ref_price),
        deadlineAt: r.deadline_at === null ? null : new Date(r.deadline_at).toISOString(),
      }));
    },
    placeProtectiveStop: (c, id, stop, o) => placeProtectiveStop(exec(c), id, stop, o, { store }),
    exitPosition: (c, id, reason, o) => exitPosition(exec(c), id, reason, o, { store }),
    cancelOpenEntries: (c, f) => cancelOpenEntries(exec(c), f),
    openPosition: (c, input) => openPosition(exec(c), input, { store }),

    async lastSnapshotAt() {
      const rows = await q<{ t: string | Date | null }>("select max(taken_at) as t from portfolio_snapshots");
      return rows[0]?.t ? new Date(rows[0].t) : null;
    },
    async insertSnapshot(s) {
      await q(
        `insert into portfolio_snapshots (equity, cash, long_market_value, last_equity, open_positions, raw)
         values ($1, $2, $3, $4, $5, $6::jsonb)`,
        [s.equity, s.cash, s.longMarketValue, s.lastEquity, s.openPositions, JSON.stringify(s.raw)],
      );
    },

    fetchEdgar: (since, now) => fetchEdgar({ since, now, env }),
    fetchPrnewswire: (since) => fetchPrn({ since }),
    fetchAlpacaNews: (c, since, now): Promise<NewsItem[]> => fetchAlpaca({ since, now, getNews: getNewsVia(c) }),
    ingest: (items) => ingest(items),
    fetchHalts: (now) => fetchHalts({ now }),

    checkAiBudget: (now) => checkAiBudget({ now }),
    raiseIncident: async (severity, kind, message, detail) => {
      await q(
        `insert into incidents (severity, kind, message, detail)
         select $1, $2, $3, $4::jsonb
         where not exists (select 1 from incidents where kind = $2 and at > now() - interval '1 hour')`,
        [severity, kind, message.slice(0, 500), JSON.stringify(detail ?? null)],
      );
    },
    selectEvents: (now) => selectEventsForAssessment(now),
    assessEvent: (ev, o) => assessEvent(ev, { now: o.now, candidates: o.candidates }),
    async clusterInfo(dedupeKey) {
      const rows = await q<{ first_seen: string | Date; sources: string[] }>(
        `select min(published_at) as first_seen, array_agg(distinct source_id) as sources
           from news_events where dedupe_key = $1`,
        [dedupeKey],
      );
      return { firstSeen: new Date(rows[0].first_seen).toISOString(), sources: rows[0].sources ?? [] };
    },
    async sourceCredibility(sourceId) {
      const rows = await q<{ credibility: string }>("select credibility::text as credibility from news_sources where id = $1", [sourceId]);
      return rows[0] ? Number(rows[0].credibility) : null;
    },
    async recentBearish(symbol, since) {
      const rows = await q<{ p: string | null }>(
        `select max(direction_confidence)::text as p from event_assessments
          where symbol = $1 and direction = 'bearish' and created_at >= $2`,
        [symbol, since.toISOString()],
      );
      return rows[0]?.p == null ? null : Number(rows[0].p);
    },
    async insertCandidate(c) {
      const rows = await q<{ id: string }>(
        `insert into candidates (assessment_id, symbol, factors, score, threshold, decision, reject_reason, policy_version, market)
         values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9::jsonb) returning id`,
        [c.assessmentId, c.symbol, JSON.stringify(c.factors), c.score, c.threshold, c.decision, c.rejectReason, c.policyVersion, JSON.stringify(c.market ?? null)],
      );
      return String(rows[0].id);
    },
    async sessionEntries(since) {
      const rows = await q<{ n: number }>(
        `select count(*)::int as n from trade_intents
          where purpose = 'entry' and status in ('pending','submitted','unknown','acknowledged') and created_at >= $1`,
        [since.toISOString()],
      );
      return Number(rows[0]?.n ?? 0);
    },
    async completedTrades() {
      const rows = await q<{ n: number }>("select count(*)::int as n from positions where status = 'closed' and entry_qty > 0");
      return Number(rows[0]?.n ?? 0);
    },

    async closedUnlearned() {
      const rows = await q<{ id: string }>(
        `select id from positions where status = 'closed' and learning_applied = false and source_id is not null
          order by closed_at limit 20`,
      );
      return rows.map((r) => String(r.id));
    },
    applyOutcome: (id) => applyOutcome(id),

    mailConfigured: () => Boolean(env.MAIL_ADDRESS?.trim() && env.MAIL_APP_PASSWORD?.trim()),
    pollInbox: () => pollInbox(),
    retryFailedEmails: () => retryFailedEmails(),
    async outboxExists(key) {
      const rows = await q("select 1 from outbound_emails where idempotency_key = $1", [key]);
      return rows.length > 0;
    },
    sendEmail: (input) => sendEmail(input, { env }),
    buildDailyReport: (asOf) => buildDailyReport(asOf),
    buildFinalReport: (asOf) => buildFinalReport(asOf),
    async fixedCostsRecorded(day) {
      const rows = await q("select 1 from cost_entries where day = $1::date limit 1", [day]);
      return rows.length > 0;
    },
    recordFixedCosts: (day) => recordFixedCosts(day, env.COST_VERCEL_PLAN),
  };
}
