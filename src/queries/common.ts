// Shared read-only SQL for the dashboard view models. Server-only: never import from a client component.
import "server-only";
import { q } from "@/lib/db";
import { parseSnapshotPositions, type Dec, type SnapshotPosition } from "./calc";

/** SQL fragment: timestamptz as an ISO-8601 string with offset (driver-independent). */
export const iso = (col: string) => `to_json(${col})#>>'{}'`;

/** Normalise a DB value that should be an ISO timestamp. */
export function toIso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export interface Snapshot {
  takenAt: string;
  equity: Dec;
  cash: Dec;
  longMarketValue: Dec;
  lastEquity: Dec | null;
  openPositions: number;
  positions: SnapshotPosition[];
}

/** Latest broker account snapshot. Source: portfolio_snapshots (append-only, newest by taken_at). */
export async function latestSnapshot(): Promise<Snapshot | null> {
  const rows = await q<{
    taken_at: string;
    equity: string;
    cash: string;
    long_market_value: string;
    last_equity: string | null;
    open_positions: number;
    raw: unknown;
  }>(
    `select ${iso("taken_at")} as taken_at, equity::text, cash::text, long_market_value::text,
            last_equity::text, open_positions, raw
       from portfolio_snapshots order by taken_at desc limit 1`,
  );
  const r = rows[0];
  if (!r) return null;
  return {
    takenAt: toIso(r.taken_at)!,
    equity: r.equity,
    cash: r.cash,
    longMarketValue: r.long_market_value,
    lastEquity: r.last_equity,
    openPositions: Number(r.open_positions),
    positions: parseSnapshotPositions(r.raw),
  };
}

export interface EquityPoint {
  t: string; // ISO
  equity: Dec;
}

/**
 * Equity curve. Source: portfolio_snapshots.equity over the pilot window (from 7 Dec so a dev run shows too).
 * Down-sampled evenly to at most `max` points; the last point is always kept.
 */
export async function equitySeries(max = 400): Promise<EquityPoint[]> {
  const rows = await q<{ t: string; equity: string }>(
    `select ${iso("taken_at")} as t, equity::text from portfolio_snapshots
      where taken_at >= timestamptz '2026-12-07 00:00:00+00' order by taken_at asc`,
  );
  const pts = rows.map((r) => ({ t: toIso(r.t)!, equity: r.equity }));
  if (pts.length <= max) return pts;
  const step = pts.length / max;
  const out: EquityPoint[] = [];
  for (let i = 0; i < max - 1; i++) out.push(pts[Math.floor(i * step)]);
  out.push(pts[pts.length - 1]);
  return out;
}

/** Daily close per US/Eastern session: last snapshot of each ET date. Source: portfolio_snapshots. */
export async function dailyCloseSeries(): Promise<EquityPoint[]> {
  const rows = await q<{ t: string; equity: string }>(
    `select distinct on ((taken_at at time zone 'America/New_York')::date)
            ${iso("taken_at")} as t, equity::text
       from portfolio_snapshots
      where taken_at >= timestamptz '2026-12-07 00:00:00+00'
      order by (taken_at at time zone 'America/New_York')::date, taken_at desc`,
  );
  return rows.map((r) => ({ t: toIso(r.t)!, equity: r.equity }));
}

export interface ActivePolicy {
  version: number;
  params: Record<string, unknown>;
  effectiveAt: string;
  source: string;
  reason: string;
}

/** Policy in force now: highest version whose effective_at has passed. Source: policy_versions. */
export async function activePolicy(): Promise<ActivePolicy | null> {
  const rows = await q<{ version: number; params: Record<string, unknown>; effective_at: string; source: string; reason: string }>(
    `select version, params, ${iso("effective_at")} as effective_at, source, reason
       from policy_versions where effective_at <= now() order by version desc limit 1`,
  );
  const r = rows[0];
  return r
    ? { version: r.version, params: r.params, effectiveAt: toIso(r.effective_at)!, source: r.source, reason: r.reason }
    : null;
}

export const policyCapPct = (p: ActivePolicy | null): number | null =>
  p && typeof p.params.max_position_pct === "number" ? p.params.max_position_pct : null;

export const policyCashReservePct = (p: ActivePolicy | null): number | null =>
  p && typeof p.params.cash_reserve_pct === "number" ? p.params.cash_reserve_pct : null;

export interface PositionRow {
  id: string;
  symbol: string;
  status: string;
  rationale: string;
  policyVersion: number;
  entrySession: string | null;
  deadlineAt: string | null;
  qty: Dec;
  entryQty: Dec;
  entryAvgPrice: Dec | null;
  exitQty: Dec;
  exitAvgPrice: Dec | null;
  realizedPnl: Dec | null;
  exitReason: string | null;
  openedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  sourceId: string | null;
  sourceName: string | null;
  newsEventId: string | null;
  headline: string | null;
  newsUrl: string | null;
}

/** All position lifecycles with their triggering news. Source: positions ⟕ news_events ⟕ news_sources. */
export async function allPositions(): Promise<PositionRow[]> {
  const rows = await q<Record<string, unknown>>(
    `select p.id::text, p.symbol, p.status, p.rationale, p.policy_version,
            p.entry_session::text as entry_session, ${iso("p.deadline_at")} as deadline_at,
            p.qty::text, p.entry_qty::text, p.entry_avg_price::text, p.exit_qty::text, p.exit_avg_price::text,
            p.realized_pnl::text, p.exit_reason, ${iso("p.opened_at")} as opened_at, ${iso("p.closed_at")} as closed_at,
            ${iso("p.created_at")} as created_at, p.source_id, s.name as source_name,
            p.news_event_id::text, n.headline, n.canonical_url
       from positions p
       left join news_events n on n.id = p.news_event_id
       left join news_sources s on s.id = coalesce(p.source_id, n.source_id)
      order by coalesce(p.opened_at, p.created_at) desc`,
  );
  return rows.map(mapPosition);
}

export function mapPosition(r: Record<string, unknown>): PositionRow {
  const s = (k: string) => (r[k] === null || r[k] === undefined ? null : String(r[k]));
  return {
    id: String(r.id),
    symbol: String(r.symbol),
    status: String(r.status),
    rationale: String(r.rationale ?? ""),
    policyVersion: Number(r.policy_version),
    entrySession: s("entry_session"),
    deadlineAt: toIso(r.deadline_at),
    qty: s("qty") ?? "0",
    entryQty: s("entry_qty") ?? "0",
    entryAvgPrice: s("entry_avg_price"),
    exitQty: s("exit_qty") ?? "0",
    exitAvgPrice: s("exit_avg_price"),
    realizedPnl: s("realized_pnl"),
    exitReason: s("exit_reason"),
    openedAt: toIso(r.opened_at),
    closedAt: toIso(r.closed_at),
    createdAt: toIso(r.created_at) ?? new Date(0).toISOString(),
    sourceId: s("source_id"),
    sourceName: s("source_name"),
    newsEventId: s("news_event_id"),
    headline: s("headline"),
    newsUrl: s("canonical_url"),
  };
}

export const isActive = (status: string) => status === "opening" || status === "open" || status === "closing";

/** True when rows written by scripts/seed-dev-fixtures.ts are present (dashboards then show a FIXTURE banner). */
export async function fixturesPresent(): Promise<boolean> {
  const rows = await q<{ present: boolean }>(`select exists(select 1 from news_sources where id = 'fixture') as present`);
  return Boolean(rows[0]?.present);
}
