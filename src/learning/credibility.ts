// Source-credibility learning (owner: AI/Intel). STRATEGY §3: Beta(alpha, beta) per source; a CLOSED trade is a win
// when net P&L after the slippage assumption > 0 AND (when known) r_ex at exit > 0; otherwise a loss.
// credibility = clamp(alpha / (alpha + beta), 0.2, 0.9). One update per (source, position) — enforced by the
// unique constraint on source_credibility_history, so retries and duplicate articles never double-count.
import { withTx } from "@/lib/db";
import { D } from "@/lib/money";
import type { Query } from "@/news/sources";

export const CREDIBILITY_MIN = 0.2;
export const CREDIBILITY_MAX = 0.9;
/** DOCUMENTED ASSUMPTION (STRATEGY §4): 5 bps per side; Alpaca paper fills are idealised. */
export const SLIPPAGE_BPS_PER_SIDE = 5;

export interface BetaState {
  alpha: number;
  beta: number;
}
export interface BetaUpdate extends BetaState {
  mean: number;
  credibility: number;
}

export const clampCredibility = (x: number) => Math.min(CREDIBILITY_MAX, Math.max(CREDIBILITY_MIN, x));

/** Pure: Beta posterior after one outcome in [0,1] (1 = win, 0 = loss). */
export function updateBeta(prior: BetaState, outcome: number): BetaUpdate {
  if (!(prior.alpha > 0) || !(prior.beta > 0)) throw new Error("Beta prior parameters must be > 0");
  if (!(outcome >= 0 && outcome <= 1)) throw new Error("outcome must be in [0,1]");
  const alpha = prior.alpha + outcome;
  const beta = prior.beta + (1 - outcome);
  const mean = alpha / (alpha + beta);
  return { alpha, beta, mean, credibility: clampCredibility(mean) };
}

export interface ClosedTrade {
  entryAvgPrice: string | number | null;
  exitAvgPrice: string | number | null;
  exitQty: string | number;
  realizedPnl: string | number | null;
  rExAtExit?: number | null; // symbol excess return vs SPY at exit, if the caller measured it
  slippageBpsPerSide?: number;
}

/** Pure: win/loss label with the numbers used, so an auditor can recompute it. */
export function classifyOutcome(t: ClosedTrade): { outcome: 0 | 1; netPnl: string; reason: string } | null {
  const qty = D(t.exitQty);
  const bps = t.slippageBpsPerSide ?? SLIPPAGE_BPS_PER_SIDE;
  if (t.entryAvgPrice == null || t.exitAvgPrice == null || qty.lte(0)) {
    if (t.realizedPnl == null) return null;
  }
  const entry = D(t.entryAvgPrice ?? 0);
  const exit = D(t.exitAvgPrice ?? 0);
  const gross = t.realizedPnl != null ? D(t.realizedPnl) : exit.minus(entry).mul(qty);
  const slippage = entry.plus(exit).mul(qty).mul(bps).div(10_000);
  const net = gross.minus(slippage);
  const rEx = t.rExAtExit;
  const win = net.gt(0) && (rEx == null || rEx > 0);
  const reason =
    `gross ${gross.toFixed(2)} - slippage ${slippage.toFixed(2)} (${bps} bps/side) = net ${net.toFixed(2)}; ` +
    `r_ex at exit ${rEx == null ? "unknown" : rEx.toFixed(4)} → ${win ? "win" : "loss"}`;
  return { outcome: win ? 1 : 0, netPnl: net.toFixed(2), reason };
}

export type TxRunner = <T>(fn: (db: Query) => Promise<T>) => Promise<T>;
const defaultTx: TxRunner = (fn) =>
  withTx((c) => fn(async <T,>(text: string, params?: unknown[]) => (await c.query(text, params ?? [])).rows as T[]));

export type ApplyStatus = "applied" | "already_applied" | "not_found" | "not_closed" | "no_source" | "missing_prices";
export interface ApplyResult {
  status: ApplyStatus;
  positionId: string;
  sourceId?: string;
  outcome?: 0 | 1;
  prev?: { alpha: number; beta: number; credibility: number };
  next?: BetaUpdate;
  reason?: string;
}

/** Apply one closed position's outcome to its source. Idempotent; safe to call repeatedly. */
export async function applyOutcome(positionId: string, opts: { runTx?: TxRunner; rExAtExit?: number | null } = {}): Promise<ApplyResult> {
  const run = opts.runTx ?? defaultTx;
  return run(async (db) => {
    const pos = (
      await db<{
        id: string;
        status: string;
        source_id: string | null;
        entry_avg_price: string | null;
        exit_avg_price: string | null;
        exit_qty: string;
        realized_pnl: string | null;
        learning_applied: boolean;
      }>(
        `select id, status, source_id, entry_avg_price, exit_avg_price, exit_qty, realized_pnl, learning_applied
         from positions where id = $1 for update`,
        [positionId],
      )
    )[0];
    if (!pos) return { status: "not_found", positionId };
    if (pos.status !== "closed") return { status: "not_closed", positionId };
    if (!pos.source_id) return { status: "no_source", positionId };
    if (pos.learning_applied) return { status: "already_applied", positionId, sourceId: pos.source_id };

    const label = classifyOutcome({
      entryAvgPrice: pos.entry_avg_price,
      exitAvgPrice: pos.exit_avg_price,
      exitQty: pos.exit_qty,
      realizedPnl: pos.realized_pnl,
      rExAtExit: opts.rExAtExit ?? null,
    });
    if (!label) return { status: "missing_prices", positionId, sourceId: pos.source_id };

    const src = (
      await db<{ alpha: string; beta: string; credibility: string; sample_size: number }>(
        `select alpha, beta, credibility, sample_size from news_sources where id = $1 for update`,
        [pos.source_id],
      )
    )[0];
    if (!src) return { status: "no_source", positionId, sourceId: pos.source_id };
    const prev = { alpha: Number(src.alpha), beta: Number(src.beta), credibility: Number(src.credibility) };
    const next = updateBeta(prev, label.outcome);

    const inserted = await db<{ id: string }>(
      `insert into source_credibility_history (source_id, position_id, prev_score, new_score, alpha, beta, sample_size, outcome, reason)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (source_id, position_id) do nothing returning id`,
      [pos.source_id, positionId, prev.credibility, next.credibility, next.alpha, next.beta, Number(src.sample_size) + 1, label.outcome, label.reason],
    );
    if (inserted.length > 0) {
      await db(
        `update news_sources set alpha = $2, beta = $3, credibility = $4, sample_size = sample_size + 1, updated_at = now()
         where id = $1`,
        [pos.source_id, next.alpha, next.beta, next.credibility],
      );
    }
    await db(`update positions set learning_applied = true where id = $1`, [positionId]);
    if (inserted.length === 0) return { status: "already_applied", positionId, sourceId: pos.source_id };
    return { status: "applied", positionId, sourceId: pos.source_id, outcome: label.outcome, prev, next, reason: label.reason };
  });
}
