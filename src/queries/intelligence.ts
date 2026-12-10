// Intelligence view model: news ingested, assessments, rejected opportunities, source credibility. Server-only.
import "server-only";
import { q } from "@/lib/db";
import { D } from "@/lib/money";
import type { Dec } from "./calc";
import { iso, toIso } from "./common";

export interface EventVM {
  id: string;
  headline: string;
  url: string;
  source: string;
  publishedAt: string;
  symbols: string[];
  formType: string | null;
  assessed: number;
  outcome: "traded" | "rejected" | "assessed" | "not assessed";
  outcomeDetail: string | null;
}

export interface AssessmentVM {
  id: string;
  at: string;
  symbol: string | null;
  headline: string;
  category: string | null;
  direction: string | null;
  materiality: Dec | null;
  confidence: Dec | null;
  evidenceVerified: boolean;
  injectionSuspected: boolean;
  rejectedReason: string | null;
  model: string | null;
}

export interface RejectedVM {
  id: string;
  at: string;
  symbol: string;
  score: Dec;
  threshold: Dec;
  reason: string;
  headline: string;
}

export interface SourceVM {
  id: string;
  name: string;
  kind: string;
  credibility: Dec;
  prior: Dec; // prior_alpha / (prior_alpha + prior_beta)
  sampleSize: number;
  tradesDriven: number;
  wins: number;
  losses: number;
  avgReturnPct: Dec | null;
  updatedAt: string;
  history: { at: string; score: Dec }[]; // for the sparkline
}

export interface LearningVM {
  at: string;
  sourceId: string;
  symbol: string;
  positionId: string;
  prev: Dec;
  next: Dec;
  outcome: Dec;
  reason: string;
}

export interface IntelligenceVM {
  events: EventVM[];
  assessments: AssessmentVM[];
  rejected: RejectedVM[];
  sources: SourceVM[];
  learning: LearningVM[];
  totals: { events: number; assessed: number; traded: number; rejected: number };
}

/**
 * Intelligence.
 * - events: news_events newest 60, with assessment count and the candidate outcome (trade/reject) if any.
 * - sources: news_sources; trades driven = positions closed per source; win = realized_pnl > 0;
 *   avg return = mean((exit − entry) / entry × 100) over closed trades; prior = α₀/(α₀+β₀).
 * - learning: source_credibility_history newest 100.
 */
export async function getIntelligence(): Promise<IntelligenceVM> {
  const [events, assessments, rejected, sources, perf, history, totals] = await Promise.all([
    q<{ id: string; headline: string; canonical_url: string; source: string; published_at: string; symbols: string[]; form_type: string | null; assessed: number; traded: number; rejected: number; reason: string | null }>(
      `select n.id::text, n.headline, n.canonical_url, coalesce(s.name, n.source_id) as source,
              ${iso("n.published_at")} as published_at, n.symbols, n.form_type,
              (select count(*)::int from event_assessments a where a.news_event_id = n.id) as assessed,
              (select count(*)::int from candidates c join event_assessments a on a.id = c.assessment_id
                where a.news_event_id = n.id and c.decision = 'trade') as traded,
              (select count(*)::int from candidates c join event_assessments a on a.id = c.assessment_id
                where a.news_event_id = n.id and c.decision = 'reject') as rejected,
              (select coalesce(c.reject_reason, a.rejected_reason) from event_assessments a
                 left join candidates c on c.assessment_id = a.id
                where a.news_event_id = n.id order by a.created_at desc limit 1) as reason
         from news_events n left join news_sources s on s.id = n.source_id
        order by n.published_at desc limit 60`,
    ),
    q<Record<string, unknown>>(
      `select a.id::text, ${iso("a.created_at")} as at, a.symbol, n.headline, a.category, a.direction,
              a.materiality::text, a.direction_confidence::text, a.evidence_verified, a.injection_suspected,
              a.rejected_reason, a.model
         from event_assessments a join news_events n on n.id = a.news_event_id
        order by a.created_at desc limit 60`,
    ),
    q<{ id: string; at: string; symbol: string; score: string; threshold: string; reject_reason: string | null; headline: string }>(
      `select c.id::text, ${iso("c.scored_at")} as at, c.symbol, c.score::text, c.threshold::text, c.reject_reason, n.headline
         from candidates c join event_assessments a on a.id = c.assessment_id join news_events n on n.id = a.news_event_id
        where c.decision = 'reject' order by c.scored_at desc limit 60`,
    ),
    q<{ id: string; name: string; kind: string; credibility: string; prior_alpha: string; prior_beta: string; sample_size: number; updated_at: string }>(
      `select id, name, kind, credibility::text, prior_alpha::text, prior_beta::text, sample_size, ${iso("updated_at")} as updated_at
         from news_sources order by credibility desc, name`,
    ),
    q<{ source_id: string; trades: number; wins: number; losses: number; avg_ret: string | null }>(
      `select source_id, count(*)::int as trades,
              (count(*) filter (where realized_pnl > 0))::int as wins,
              (count(*) filter (where realized_pnl < 0))::int as losses,
              avg((exit_avg_price - entry_avg_price) / nullif(entry_avg_price, 0) * 100)::text as avg_ret
         from positions where status = 'closed' and entry_qty > 0 and source_id is not null group by source_id`,
    ),
    q<{ at: string; source_id: string; symbol: string; position_id: string; prev_score: string; new_score: string; outcome: string; reason: string }>(
      `select ${iso("h.created_at")} as at, h.source_id, p.symbol, h.position_id::text, h.prev_score::text,
              h.new_score::text, h.outcome::text, h.reason
         from source_credibility_history h join positions p on p.id = h.position_id
        order by h.created_at desc limit 100`,
    ),
    q<{ events: number; assessed: number; traded: number; rejected: number }>(
      `select (select count(*)::int from news_events) as events,
              (select count(*)::int from event_assessments) as assessed,
              (select count(*)::int from candidates where decision = 'trade') as traded,
              (select count(*)::int from candidates where decision = 'reject') as rejected`,
    ),
  ]);

  const perfBy = new Map(perf.map((p) => [p.source_id, p]));
  const histBy = new Map<string, { at: string; score: Dec }[]>();
  for (const h of [...history].reverse()) {
    const list = histBy.get(h.source_id) ?? [];
    list.push({ at: toIso(h.at)!, score: h.new_score });
    histBy.set(h.source_id, list);
  }

  return {
    events: events.map((e) => ({
      id: e.id,
      headline: e.headline,
      url: e.canonical_url,
      source: e.source,
      publishedAt: toIso(e.published_at)!,
      symbols: e.symbols ?? [],
      formType: e.form_type,
      assessed: e.assessed,
      outcome: e.traded > 0 ? "traded" : e.rejected > 0 ? "rejected" : e.assessed > 0 ? "assessed" : "not assessed",
      outcomeDetail: e.traded > 0 ? null : e.reason,
    })),
    assessments: assessments.map((a) => ({
      id: String(a.id),
      at: toIso(a.at)!,
      symbol: a.symbol ? String(a.symbol) : null,
      headline: String(a.headline),
      category: a.category ? String(a.category) : null,
      direction: a.direction ? String(a.direction) : null,
      materiality: a.materiality ? String(a.materiality) : null,
      confidence: a.direction_confidence ? String(a.direction_confidence) : null,
      evidenceVerified: Boolean(a.evidence_verified),
      injectionSuspected: Boolean(a.injection_suspected),
      rejectedReason: a.rejected_reason ? String(a.rejected_reason) : null,
      model: a.model ? String(a.model) : null,
    })),
    rejected: rejected.map((r) => ({
      id: r.id,
      at: toIso(r.at)!,
      symbol: r.symbol,
      score: r.score,
      threshold: r.threshold,
      reason: r.reject_reason ?? "No reason recorded.",
      headline: r.headline,
    })),
    sources: sources.map((s) => {
      const p = perfBy.get(s.id);
      const pa = D(s.prior_alpha);
      const pb = D(s.prior_beta);
      return {
        id: s.id,
        name: s.name,
        kind: s.kind,
        credibility: D(s.credibility).toFixed(3),
        prior: pa.plus(pb).isZero() ? "0.000" : pa.div(pa.plus(pb)).toFixed(3),
        sampleSize: s.sample_size,
        tradesDriven: p?.trades ?? 0,
        wins: p?.wins ?? 0,
        losses: p?.losses ?? 0,
        avgReturnPct: p?.avg_ret ? D(p.avg_ret).toFixed(2) : null,
        updatedAt: toIso(s.updated_at)!,
        history: histBy.get(s.id) ?? [],
      };
    }),
    learning: history.map((h) => ({
      at: toIso(h.at)!,
      sourceId: h.source_id,
      symbol: h.symbol,
      positionId: h.position_id,
      prev: D(h.prev_score).toFixed(3),
      next: D(h.new_score).toFixed(3),
      outcome: D(h.outcome).toFixed(2),
      reason: h.reason,
    })),
    totals: totals[0] ?? { events: 0, assessed: 0, traded: 0, rejected: 0 },
  };
}
