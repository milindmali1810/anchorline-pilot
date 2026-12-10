// Trade ledger + decision inspector view models (DESIGN.md §5). Server-only, read-only.
import "server-only";
import { q } from "@/lib/db";
import { D } from "@/lib/money";
import { holdingDay, realizedPnl, sellByCountdown, tradeReturnPct, type Dec } from "./calc";
import { allPositions, iso, latestSnapshot, mapPosition, toIso } from "./common";

export type LedgerStatus = "open" | "closed" | "rejected" | "cancelled";

export interface LedgerRow {
  id: string; // position id, or candidate id for a rejected opportunity
  at: string; // ISO: opened_at / created_at / scored_at
  day: string; // US/Eastern session date (YYYY-MM-DD)
  symbol: string;
  side: "BUY" | "—";
  qty: Dec | null;
  entry: Dec | null;
  exitOrCurrent: Dec | null; // exit avg price (closed) or broker current price (open)
  exitIsCurrent: boolean;
  pnl: Dec | null; // realized (closed) or unrealized from the snapshot (open)
  pnlPct: Dec | null;
  status: LedgerStatus;
  holdDay: number | null;
  sellBy: string | null;
  sellByLabel: string | null;
  sellByLevel: "ok" | "warning" | "critical" | null;
  headline: string | null;
  source: string | null;
  reason: string; // rationale (trades) or reject reason (rejected)
}

const etDay = (isoStr: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(isoStr));

/**
 * Ledger rows.
 * Trades: positions (all statuses except never-filled 'cancelled' with entry_qty = 0, shown as cancelled).
 *   P&L closed = realizedPnl(); open = snapshot raw.positions unrealized_pl; % = (exit|current − entry) / entry.
 * Rejected: candidates with decision 'reject' (latest 300), reason = candidates.reject_reason.
 */
export async function getLedger(): Promise<LedgerRow[]> {
  const now = new Date();
  const [positions, snap, rejected] = await Promise.all([
    allPositions(),
    latestSnapshot(),
    q<{ id: string; at: string; symbol: string; reject_reason: string | null; headline: string | null; source: string | null }>(
      `select c.id::text, ${iso("c.scored_at")} as at, c.symbol, c.reject_reason, n.headline, s.name as source
         from candidates c
         join event_assessments a on a.id = c.assessment_id
         join news_events n on n.id = a.news_event_id
         left join news_sources s on s.id = n.source_id
        where c.decision = 'reject' order by c.scored_at desc limit 300`,
    ),
  ]);
  const broker = new Map((snap?.positions ?? []).map((p) => [p.symbol, p]));
  const rows: LedgerRow[] = positions.map((p) => {
    const at = p.openedAt ?? p.createdAt;
    const open = p.status === "open" || p.status === "opening" || p.status === "closing";
    const b = open ? broker.get(p.symbol) : undefined;
    const exitOrCurrent = open ? (b?.currentPrice ?? null) : p.exitAvgPrice;
    const cd = open ? sellByCountdown(p.deadlineAt ? new Date(p.deadlineAt) : null, now) : null;
    return {
      id: p.id,
      at,
      day: etDay(at),
      symbol: p.symbol,
      side: "BUY",
      qty: D(p.entryQty).gt(0) ? p.entryQty : p.qty,
      entry: p.entryAvgPrice,
      exitOrCurrent,
      exitIsCurrent: open,
      pnl: open ? (b?.unrealizedPl ?? null) : realizedPnl({ realized_pnl: p.realizedPnl, entry_avg_price: p.entryAvgPrice, exit_avg_price: p.exitAvgPrice, exit_qty: p.exitQty }),
      pnlPct: tradeReturnPct(p.entryAvgPrice, exitOrCurrent),
      status: open ? "open" : p.status === "closed" ? "closed" : "cancelled",
      holdDay: open ? holdingDay(p.entrySession, now) : null,
      sellBy: p.deadlineAt,
      sellByLabel: cd?.label ?? null,
      sellByLevel: cd?.level ?? null,
      headline: p.headline,
      source: p.sourceName,
      reason: p.rationale,
    };
  });
  for (const c of rejected) {
    const at = toIso(c.at)!;
    rows.push({
      id: c.id,
      at,
      day: etDay(at),
      symbol: c.symbol,
      side: "—",
      qty: null,
      entry: null,
      exitOrCurrent: null,
      exitIsCurrent: false,
      pnl: null,
      pnlPct: null,
      status: "rejected",
      holdDay: null,
      sellBy: null,
      sellByLabel: null,
      sellByLevel: null,
      headline: c.headline,
      source: c.source,
      reason: c.reject_reason ?? "Rejected (no reason recorded).",
    });
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : -1));
  return rows;
}

// ---------- inspector ----------

export interface RiskCheckVM {
  check: string;
  passed: boolean;
  detail: string;
}

export interface IntentVM {
  id: string;
  purpose: string;
  side: string;
  orderType: string;
  qty: Dec;
  limitPrice: Dec | null;
  stopPrice: Dec | null;
  clientOrderId: string;
  status: string;
  riskPassed: boolean;
  checks: RiskCheckVM[];
  policyVersion: number;
  error: string | null;
  createdAt: string;
}

export interface OrderVM {
  id: string;
  clientOrderId: string;
  side: string;
  type: string;
  qty: Dec | null;
  limitPrice: Dec | null;
  status: string;
  filledQty: Dec;
  filledAvgPrice: Dec | null;
  submittedAt: string | null;
}

export interface FillVM {
  id: string;
  orderId: string;
  side: string;
  qty: Dec;
  price: Dec;
  at: string;
  type: string;
}

export interface FactorVM {
  name: string;
  value: number | null;
  weight: number | null;
}

export interface DecisionDetail {
  kind: "position" | "rejected";
  id: string;
  symbol: string;
  status: string;
  verdict: string; // "BUY 42 NVDA @ $..." or "REJECTED NVDA"
  reason: string; // verbatim rationale or reject reason
  pctOfEquityAtEntry: Dec | null;
  news: {
    headline: string;
    url: string;
    source: string | null;
    sourceKind: string | null;
    publishedAt: string;
    retrievedAt: string;
  } | null;
  assessment: {
    model: string | null;
    promptVersion: string;
    category: string | null;
    direction: string | null;
    materiality: Dec | null;
    confidence: Dec | null;
    mechanism: string | null;
    evidenceQuote: string | null;
    evidenceVerified: boolean;
    injectionSuspected: boolean;
    rejectedReason: string | null;
  } | null;
  candidate: {
    score: Dec;
    threshold: Dec;
    decision: string;
    rejectReason: string | null;
    factors: FactorVM[];
    policyVersion: number;
    scoredAt: string;
    market: unknown;
  } | null;
  policyVersion: number | null;
  entrySession: string | null;
  deadlineAt: string | null;
  intents: IntentVM[];
  orders: OrderVM[];
  fills: FillVM[];
  outcome: {
    entryAvgPrice: Dec | null;
    exitAvgPrice: Dec | null;
    realizedPnl: Dec | null;
    returnPct: Dec | null;
    exitReason: string | null;
    openedAt: string | null;
    closedAt: string | null;
  } | null;
  credibilityAtEntry: { value: Dec; basis: "learning history (before this trade)" | "score factor at decision" | "current source value" } | null;
  learning: { prev: Dec; next: Dec; outcome: Dec; reason: string; at: string } | null;
  cost: { model: string; inputTokens: number; outputTokens: number; costUsd: Dec; pricingRef: string } | null;
  brokerMismatch: string | null; // fills total differs from recorded entry qty
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function factorsOf(raw: unknown): FactorVM[] {
  if (!raw || typeof raw !== "object") return [];
  return Object.entries(raw as Record<string, unknown>).map(([name, v]) => {
    if (typeof v === "number") return { name, value: v, weight: null };
    const o = (v ?? {}) as Record<string, unknown>;
    return {
      name,
      value: typeof o.value === "number" ? o.value : null,
      weight: typeof o.weight === "number" ? o.weight : null,
    };
  });
}

/** One decision: a position lifecycle by id, or a rejected candidate by id. null = not found. */
export async function getDecision(id: string): Promise<DecisionDetail | null> {
  if (!UUID.test(id)) return null;
  const posRows = await q<Record<string, unknown>>(
    `select p.id::text, p.symbol, p.status, p.rationale, p.policy_version,
            p.entry_session::text as entry_session, ${iso("p.deadline_at")} as deadline_at,
            p.qty::text, p.entry_qty::text, p.entry_avg_price::text, p.exit_qty::text, p.exit_avg_price::text,
            p.realized_pnl::text, p.exit_reason, ${iso("p.opened_at")} as opened_at, ${iso("p.closed_at")} as closed_at,
            ${iso("p.created_at")} as created_at, p.source_id, null as source_name, p.news_event_id::text,
            null as headline, null as canonical_url, p.candidate_id::text as candidate_id
       from positions p where p.id = $1`,
    [id],
  );
  let candidateId: string | null;
  let pos: ReturnType<typeof mapPosition> | null = null;
  if (posRows[0]) {
    pos = mapPosition(posRows[0]);
    candidateId = posRows[0].candidate_id ? String(posRows[0].candidate_id) : null;
  } else {
    candidateId = id;
  }

  const cand = candidateId
    ? (
        await q<{
          id: string;
          assessment_id: string;
          symbol: string;
          scored_at: string;
          factors: unknown;
          score: string;
          threshold: string;
          decision: string;
          reject_reason: string | null;
          policy_version: number;
          market: unknown;
        }>(
          `select id::text, assessment_id::text, symbol, ${iso("scored_at")} as scored_at, factors, score::text,
                  threshold::text, decision, reject_reason, policy_version, market
             from candidates where id = $1`,
          [candidateId],
        )
      )[0]
    : undefined;
  if (!pos && !cand) return null;

  const assessmentRows = cand
    ? await q<Record<string, unknown>>(
        `select a.news_event_id::text, a.model, a.prompt_version, a.category, a.direction, a.materiality::text,
                a.direction_confidence::text, a.mechanism, a.evidence_quote, a.evidence_verified, a.injection_suspected,
                a.rejected_reason, a.ai_usage_id::text
           from event_assessments a where a.id = $1`,
        [cand.assessment_id],
      )
    : [];
  const a = assessmentRows[0];
  const newsId = pos?.newsEventId ?? (a ? String(a.news_event_id) : null);

  const [news, intents, orders, fills, hist, usage, snapAtEntry] = await Promise.all([
    newsId
      ? q<{ headline: string; canonical_url: string; source: string | null; kind: string | null; source_id: string; published_at: string; retrieved_at: string; credibility: string | null }>(
          `select n.headline, n.canonical_url, s.name as source, s.kind, n.source_id, ${iso("n.published_at")} as published_at,
                  ${iso("n.retrieved_at")} as retrieved_at, s.credibility::text
             from news_events n left join news_sources s on s.id = n.source_id where n.id = $1`,
          [newsId],
        )
      : Promise.resolve([]),
    pos
      ? q<Record<string, unknown>>(
          `select id::text, purpose, side, order_type, qty::text, limit_price::text, stop_price::text, client_order_id,
                  status, risk_passed, risk_checks, policy_version, error, ${iso("created_at")} as created_at
             from trade_intents where position_id = $1 order by created_at asc`,
          [pos.id],
        )
      : cand
        ? q<Record<string, unknown>>(
            `select id::text, purpose, side, order_type, qty::text, limit_price::text, stop_price::text, client_order_id,
                    status, risk_passed, risk_checks, policy_version, error, ${iso("created_at")} as created_at
               from trade_intents where candidate_id = $1 order by created_at asc`,
            [cand.id],
          )
        : Promise.resolve([]),
    pos
      ? q<Record<string, unknown>>(
          `select o.id, o.client_order_id, o.side, o.type, o.qty::text, o.limit_price::text, o.status, o.filled_qty::text,
                  o.filled_avg_price::text, ${iso("o.submitted_at")} as submitted_at
             from orders o join trade_intents t on t.id = o.intent_id
            where t.position_id = $1 order by o.submitted_at asc nulls last`,
          [pos.id],
        )
      : Promise.resolve([]),
    pos
      ? q<Record<string, unknown>>(
          `select id, order_id, side, qty::text, price::text, ${iso("transaction_time")} as at, fill_type
             from fills where position_id = $1 order by transaction_time asc`,
          [pos.id],
        )
      : Promise.resolve([]),
    pos
      ? q<{ prev_score: string; new_score: string; outcome: string; reason: string; created_at: string }>(
          `select prev_score::text, new_score::text, outcome::text, reason, ${iso("created_at")} as created_at
             from source_credibility_history where position_id = $1 order by created_at asc limit 1`,
          [pos.id],
        )
      : Promise.resolve([]),
    a?.ai_usage_id
      ? q<{ model: string; input_tokens: number; output_tokens: number; cost_usd: string; pricing_ref: string }>(
          `select model, input_tokens, output_tokens, cost_usd::text, pricing_ref from ai_usage where id = $1`,
          [String(a.ai_usage_id)],
        )
      : Promise.resolve([]),
    pos?.openedAt
      ? q<{ equity: string }>(
          `select equity::text from portfolio_snapshots where taken_at <= $1::timestamptz order by taken_at desc limit 1`,
          [pos.openedAt],
        )
      : Promise.resolve([]),
  ]);

  const n = news[0];
  const factors = cand ? factorsOf(cand.factors) : [];
  const credFactor = factors.find((f) => f.name === "source_credibility");
  const h = hist[0];
  const credibilityAtEntry = h
    ? { value: h.prev_score, basis: "learning history (before this trade)" as const }
    : credFactor?.value !== null && credFactor?.value !== undefined
      ? { value: String(credFactor.value), basis: "score factor at decision" as const }
      : n?.credibility
        ? { value: n.credibility, basis: "current source value" as const }
        : null;

  const fillsVM: FillVM[] = fills.map((f) => ({
    id: String(f.id),
    orderId: String(f.order_id),
    side: String(f.side),
    qty: String(f.qty),
    price: String(f.price),
    at: toIso(f.at)!,
    type: String(f.fill_type),
  }));
  let brokerMismatch: string | null = null;
  if (pos && fillsVM.length > 0) {
    const bought = fillsVM.filter((f) => f.side === "buy").reduce((s, f) => s.plus(D(f.qty)), D(0));
    if (!bought.eq(D(pos.entryQty))) {
      brokerMismatch = `Broker fills total ${bought.toString()} shares bought; the position records ${pos.entryQty}.`;
    }
  }

  const symbol = pos?.symbol ?? cand!.symbol;
  const entryEquity = snapAtEntry[0]?.equity;
  const pctOfEquityAtEntry =
    pos?.entryAvgPrice && entryEquity && D(entryEquity).gt(0)
      ? D(pos.entryAvgPrice).mul(D(pos.entryQty)).div(D(entryEquity)).mul(100).toFixed(2)
      : null;

  return {
    kind: pos ? "position" : "rejected",
    id,
    symbol,
    status: pos ? pos.status : "rejected",
    verdict: pos
      ? `BUY ${pos.entryQty} ${symbol}${pos.entryAvgPrice ? ` @ $${D(pos.entryAvgPrice).toFixed(2)}` : ""}`
      : `NO TRADE · ${symbol}`,
    reason: pos ? pos.rationale : (cand?.reject_reason ?? "Rejected (no reason recorded)."),
    pctOfEquityAtEntry,
    news: n
      ? {
          headline: n.headline,
          url: n.canonical_url,
          source: n.source,
          sourceKind: n.kind,
          publishedAt: toIso(n.published_at)!,
          retrievedAt: toIso(n.retrieved_at)!,
        }
      : null,
    assessment: a
      ? {
          model: a.model ? String(a.model) : null,
          promptVersion: String(a.prompt_version),
          category: a.category ? String(a.category) : null,
          direction: a.direction ? String(a.direction) : null,
          materiality: a.materiality ? String(a.materiality) : null,
          confidence: a.direction_confidence ? String(a.direction_confidence) : null,
          mechanism: a.mechanism ? String(a.mechanism) : null,
          evidenceQuote: a.evidence_quote ? String(a.evidence_quote) : null,
          evidenceVerified: Boolean(a.evidence_verified),
          injectionSuspected: Boolean(a.injection_suspected),
          rejectedReason: a.rejected_reason ? String(a.rejected_reason) : null,
        }
      : null,
    candidate: cand
      ? {
          score: cand.score,
          threshold: cand.threshold,
          decision: cand.decision,
          rejectReason: cand.reject_reason,
          factors,
          policyVersion: cand.policy_version,
          scoredAt: toIso(cand.scored_at)!,
          market: cand.market,
        }
      : null,
    policyVersion: pos?.policyVersion ?? cand?.policy_version ?? null,
    entrySession: pos?.entrySession ?? null,
    deadlineAt: pos?.deadlineAt ?? null,
    intents: intents.map((t) => ({
      id: String(t.id),
      purpose: String(t.purpose),
      side: String(t.side),
      orderType: String(t.order_type),
      qty: String(t.qty),
      limitPrice: t.limit_price ? String(t.limit_price) : null,
      stopPrice: t.stop_price ? String(t.stop_price) : null,
      clientOrderId: String(t.client_order_id),
      status: String(t.status),
      riskPassed: Boolean(t.risk_passed),
      checks: Array.isArray(t.risk_checks)
        ? (t.risk_checks as Record<string, unknown>[]).map((c) => ({
            check: String(c.check ?? "unnamed"),
            passed: Boolean(c.passed),
            detail: String(c.detail ?? ""),
          }))
        : [],
      policyVersion: Number(t.policy_version),
      error: t.error ? String(t.error) : null,
      createdAt: toIso(t.created_at)!,
    })),
    orders: orders.map((o) => ({
      id: String(o.id),
      clientOrderId: String(o.client_order_id),
      side: String(o.side),
      type: String(o.type),
      qty: o.qty ? String(o.qty) : null,
      limitPrice: o.limit_price ? String(o.limit_price) : null,
      status: String(o.status),
      filledQty: String(o.filled_qty ?? "0"),
      filledAvgPrice: o.filled_avg_price ? String(o.filled_avg_price) : null,
      submittedAt: toIso(o.submitted_at),
    })),
    fills: fillsVM,
    outcome: pos
      ? {
          entryAvgPrice: pos.entryAvgPrice,
          exitAvgPrice: pos.exitAvgPrice,
          realizedPnl:
            pos.status === "closed"
              ? realizedPnl({ realized_pnl: pos.realizedPnl, entry_avg_price: pos.entryAvgPrice, exit_avg_price: pos.exitAvgPrice, exit_qty: pos.exitQty })
              : null,
          returnPct: pos.status === "closed" ? tradeReturnPct(pos.entryAvgPrice, pos.exitAvgPrice) : null,
          exitReason: pos.exitReason,
          openedAt: pos.openedAt,
          closedAt: pos.closedAt,
        }
      : null,
    credibilityAtEntry,
    learning: h ? { prev: h.prev_score, next: h.new_score, outcome: h.outcome, reason: h.reason, at: toIso(h.created_at)! } : null,
    cost: usage[0]
      ? {
          model: usage[0].model,
          inputTokens: Number(usage[0].input_tokens),
          outputTokens: Number(usage[0].output_tokens),
          costUsd: D(usage[0].cost_usd).toFixed(4),
          pricingRef: usage[0].pricing_ref,
        }
      : null,
    brokerMismatch,
  };
}
