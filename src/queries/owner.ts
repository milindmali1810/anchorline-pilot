// Owner (Mr Anand) summary view model (DESIGN.md §6 /owner). Server-only, read-only.
import "server-only";
import { q } from "@/lib/db";
import { IMMUTABLE } from "@/contracts/policy";
import { D } from "@/lib/money";
import {
  countCompletedTrades,
  ownerVerdict,
  pilotPhase,
  realizedPnl,
  shareOf,
  totalReturn,
  tradeReturnPct,
  type Change,
  type Dec,
} from "./calc";
import {
  activePolicy,
  allPositions,
  dailyCloseSeries,
  iso,
  latestSnapshot,
  policyCapPct,
  policyCashReservePct,
  toIso,
  type EquityPoint,
} from "./common";
import { openPositionsVM } from "./overview";

export type RuleState = "ok" | "warning" | "critical" | "unknown";

export interface RuleLine {
  rule: string;
  state: RuleState;
  text: string;
}

export interface ClosedTradeVM {
  id: string;
  symbol: string;
  pnl: Dec | null;
  returnPct: Dec | null;
  reason: string;
  closedAt: string | null;
}

export interface OwnerVM {
  now: string;
  snapshotAt: string | null;
  verdict: string;
  equity: Dec | null;
  totalReturn: Change | null;
  completed: number;
  target: number;
  costToDate: Dec; // measured AI + known non-AI
  costHasUnknown: boolean;
  series: EquityPoint[];
  rules: RuleLine[];
  policyChange: { version: number; at: string; reason: string } | null;
  best: ClosedTradeVM | null;
  worst: ClosedTradeVM | null;
}

/**
 * Owner summary.
 * - verdict: ownerVerdict() from latest equity, completed trades and the pilot day.
 * - cost to date: sum(ai_usage.cost_usd) + sum(known cost_entries.amount_usd); unknown entries flagged.
 * - rules: position cap = largest open position % of equity vs policy max_position_pct;
 *   cash = cash / equity vs policy cash_reserve_pct; 3-day exits = no open position past deadline_at and
 *   no closed position closed after its deadline_at.
 * - best/worst: closed positions ranked by return % (exit − entry) / entry.
 */
export async function getOwnerSummary(): Promise<OwnerVM> {
  const now = new Date();
  const [snap, policy, positions, series, cost, lastEmailPolicy] = await Promise.all([
    latestSnapshot(),
    activePolicy(),
    allPositions(),
    dailyCloseSeries(),
    q<{ ai: string | null; other: string | null; unknown: boolean }>(
      `select (select sum(cost_usd)::text from ai_usage) as ai,
              (select sum(amount_usd)::text from cost_entries) as other,
              exists(select 1 from cost_entries where amount_usd is null or basis = 'unknown') as unknown`,
    ),
    q<{ version: number; at: string; reason: string }>(
      `select version, ${iso("effective_at")} as at, reason from policy_versions
        where source = 'email' and effective_at <= now() order by version desc limit 1`,
    ),
  ]);

  const completed = countCompletedTrades(positions.map((p) => ({ status: p.status, entry_qty: p.entryQty })));
  const open = openPositionsVM(positions, snap, now);
  const cap = policyCapPct(policy);
  const reserve = policyCashReservePct(policy);
  const rules: RuleLine[] = [];

  // Position cap
  if (!snap) rules.push({ rule: "Position size cap", state: "unknown", text: "No portfolio snapshot recorded yet." });
  else if (open.length === 0) rules.push({ rule: "Position size cap", state: "ok", text: "No open positions." });
  else {
    const worst = open.reduce((m, o) => (o.pctOfEquity && (!m.pctOfEquity || D(o.pctOfEquity).gt(m.pctOfEquity)) ? o : m), open[0]);
    const over = cap !== null && worst.pctOfEquity !== null && D(worst.pctOfEquity).gt(cap);
    rules.push({
      rule: "Position size cap",
      state: worst.pctOfEquity === null || cap === null ? "unknown" : over ? "critical" : "ok",
      text:
        worst.pctOfEquity === null
          ? "Position values not recorded in the latest snapshot."
          : `Largest position ${worst.symbol} is ${D(worst.pctOfEquity).toFixed(1)}% of the portfolio (limit ${cap ?? "unknown"}%).`,
    });
  }
  // Cash
  const cashPct = snap ? shareOf(snap.cash, snap.equity) : null;
  rules.push({
    rule: "Never out of cash",
    state: cashPct === null ? "unknown" : reserve !== null && D(cashPct).lt(reserve) ? "warning" : D(cashPct).lt(0) ? "critical" : "ok",
    text: cashPct === null ? "No portfolio snapshot recorded yet." : `Cash is ${D(cashPct).toFixed(1)}% of the portfolio (minimum reserve ${reserve ?? "unknown"}%).`,
  });
  // 3-day exits
  const overdueOpen = open.filter((o) => o.countdown?.overdue).length;
  const lateClosed = positions.filter((p) => p.status === "closed" && p.closedAt && p.deadlineAt && p.closedAt > p.deadlineAt).length;
  rules.push({
    rule: "Sold within 3 trading days",
    state: overdueOpen + lateClosed > 0 ? "critical" : "ok",
    text:
      overdueOpen + lateClosed > 0
        ? `${overdueOpen + lateClosed} position${overdueOpen + lateClosed === 1 ? "" : "s"} held past the sell-by time.`
        : completed + open.length === 0
          ? "No positions taken yet."
          : "Every position so far was sold, or is still inside its sell-by time.",
  });

  const closed: ClosedTradeVM[] = positions
    .filter((p) => p.status === "closed" && D(p.entryQty).gt(0))
    .map((p) => ({
      id: p.id,
      symbol: p.symbol,
      pnl: realizedPnl({ realized_pnl: p.realizedPnl, entry_avg_price: p.entryAvgPrice, exit_avg_price: p.exitAvgPrice, exit_qty: p.exitQty }),
      returnPct: tradeReturnPct(p.entryAvgPrice, p.exitAvgPrice),
      reason: p.rationale,
      closedAt: p.closedAt,
    }))
    .filter((t) => t.returnPct !== null)
    .sort((a, b) => D(b.returnPct!).cmp(D(a.returnPct!)));

  const costTotal = D(cost[0]?.ai ?? 0).plus(D(cost[0]?.other ?? 0));
  const lp = lastEmailPolicy[0];

  return {
    now: now.toISOString(),
    snapshotAt: snap?.takenAt ?? null,
    verdict: ownerVerdict({ equity: snap?.equity, completed, phase: pilotPhase(now) }),
    equity: snap?.equity ?? null,
    totalReturn: totalReturn(snap?.equity),
    completed,
    target: IMMUTABLE.completedTradeTarget,
    costToDate: costTotal.toFixed(2),
    costHasUnknown: Boolean(cost[0]?.unknown),
    series,
    rules,
    policyChange: lp ? { version: lp.version, at: toIso(lp.at)!, reason: lp.reason } : null,
    best: closed[0] ?? null,
    worst: closed.length > 1 ? closed[closed.length - 1] : null,
  };
}
