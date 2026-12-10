// Exit signals (STRATEGY §5). Pure. The broker-side stop rests independently; this engine decides the rest.
// Priority: thesis invalidation > stop > trailing > take-profit > holding deadline > time stop.
import type { PolicyParams } from "@/contracts/policy";
import type { ExitReason } from "@/contracts/trading";
import { D, Decimal } from "@/lib/money";
import { EXIT_START_BEFORE_DEADLINE_MIN } from "@/risk/limits";
import {
  FAILED_CONFIRMATION_WINDOW_MIN,
  INVALIDATION_P_BEARISH,
  TIME_STOP_BEFORE_CLOSE_MIN,
  TRAIL_ACTIVATE_PCT,
  TRAIL_GAP_PCT,
} from "./params";

const MIN = 60_000;

export interface PositionState {
  symbol: string;
  qty: string;
  avgEntryPrice: string;
  entryAtUtc: string;
  entrySessionDate: string;
  tradeClass: "INTRADAY" | "SWING";
  eventReferencePrice: string; // price at the event, for failed-confirmation
  highWaterMark: string; // highest price since entry
  currentStop?: string; // resting stop level, if any
  deadlineUtc: string; // effective deadline (risk.effectiveDeadline(holdingDeadline(...)))
}

export interface MarketState {
  price: string; // latest trade
  sessionDate: string;
  sessionCloseUtc: string; // from the calendar (early closes move the time stop)
  bearishEvent?: { pBearish: number } | null; // new same-symbol bearish classification
  retraction?: boolean; // source retracted/corrected the story
}

export interface ExitSignal {
  reason: ExitReason;
  rationale: string;
}

/** Trailing stop level: after +3% from entry, max(current stop, entry, HWM × (1 − 2%)); ratchets up only. */
export function trailingStop(position: PositionState, policy: PolicyParams): { active: boolean; stop: Decimal } {
  const entry = D(position.avgEntryPrice);
  const hwm = D(position.highWaterMark);
  const base = entry.mul(1 - policy.stop_loss_pct / 100);
  const current = position.currentStop ? Decimal.max(D(position.currentStop), base) : base;
  const active = hwm.gte(entry.mul(1 + TRAIL_ACTIVATE_PCT / 100));
  if (!active) return { active, stop: current };
  return { active, stop: Decimal.max(current, entry, hwm.mul(1 - TRAIL_GAP_PCT / 100)) };
}

export function exitSignal(position: PositionState, market: MarketState, policy: PolicyParams, now: Date): ExitSignal | null {
  const px = D(market.price);
  const entry = D(position.avgEntryPrice);
  const t = now.getTime();
  const sym = position.symbol;
  const retPct = px.sub(entry).div(entry).mul(100);

  // 1. Thesis invalidation
  if (market.retraction) return { reason: "thesis_invalidated", rationale: `${sym}: source retracted or corrected the story.` };
  if (market.bearishEvent && market.bearishEvent.pBearish >= INVALIDATION_P_BEARISH)
    return {
      reason: "thesis_invalidated",
      rationale: `${sym}: new bearish event p_bearish ${market.bearishEvent.pBearish} >= ${INVALIDATION_P_BEARISH}.`,
    };
  const sinceEntryMin = (t - new Date(position.entryAtUtc).getTime()) / MIN;
  const ref = D(position.eventReferencePrice);
  if (sinceEntryMin <= FAILED_CONFIRMATION_WINDOW_MIN && px.lt(ref))
    return {
      reason: "thesis_invalidated",
      rationale: `${sym}: failed confirmation, price ${px} < event-reference ${ref} ${sinceEntryMin.toFixed(1)} min after entry (window ${FAILED_CONFIRMATION_WINDOW_MIN}).`,
    };

  // 2. Stop-loss
  const stopLevel = entry.mul(1 - policy.stop_loss_pct / 100);
  if (px.lte(stopLevel))
    return { reason: "stop_loss", rationale: `${sym}: price ${px} <= stop ${stopLevel.toFixed(4)} (entry ${entry} - ${policy.stop_loss_pct}%).` };

  // 3. Trailing
  const trail = trailingStop(position, policy);
  if (trail.active && px.lte(trail.stop))
    return {
      reason: "trailing_stop",
      rationale: `${sym}: price ${px} <= trailing stop ${trail.stop.toFixed(4)} (HWM ${position.highWaterMark}, gap ${TRAIL_GAP_PCT}%).`,
    };

  // 4. Take-profit
  const tp = entry.mul(1 + policy.take_profit_pct / 100);
  if (px.gte(tp))
    return { reason: "take_profit", rationale: `${sym}: price ${px} >= take-profit ${tp.toFixed(4)} (+${policy.take_profit_pct}%).` };

  // 5. Holding deadline (strict 3-day rule / pilot flat), selling starts 10 min before
  const deadline = new Date(position.deadlineUtc).getTime();
  if (!Number.isFinite(deadline) || t >= deadline - EXIT_START_BEFORE_DEADLINE_MIN * MIN)
    return {
      reason: "holding_deadline",
      rationale: `${sym}: within ${EXIT_START_BEFORE_DEADLINE_MIN} min of deadline ${position.deadlineUtc} (or deadline unknown).`,
    };

  // 6. Time stop: INTRADAY flat 15 min before today's close; SWING soft stop on D+1 unless trailing in profit
  const timeStop = new Date(market.sessionCloseUtc).getTime() - TIME_STOP_BEFORE_CLOSE_MIN * MIN;
  if (t >= timeStop) {
    if (position.tradeClass === "INTRADAY")
      return { reason: "time_stop", rationale: `${sym}: INTRADAY class, ${TIME_STOP_BEFORE_CLOSE_MIN} min before close; return ${retPct.toFixed(2)}%.` };
    const laterSession = market.sessionDate > position.entrySessionDate;
    const trailingInProfit = trail.active && px.gt(entry);
    if (laterSession && !trailingInProfit)
      return { reason: "time_stop", rationale: `${sym}: SWING soft time stop on ${market.sessionDate} (entered ${position.entrySessionDate}), trailing not in profit; return ${retPct.toFixed(2)}%.` };
  }
  return null;
}
