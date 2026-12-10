// Post-trade risk monitor (STRATEGY §5, §7 post-trade, §8 policy changes). Pure: returns the risk-reducing
// actions the execution layer must carry out; it never places orders itself.
import { IMMUTABLE, derivedLimits, type PolicyParams, type PolicyVersion } from "@/contracts/policy";
import type { AccountState, BrokerPosition, ExitReason, OpenOrderExposure, Side } from "@/contracts/trading";
import { D, Decimal } from "@/lib/money";
import { ET, dateIn, zonedToUtc } from "@/lib/time";
import { holdingDeadline, pilotFlatUtc } from "./deadline";
import {
  EXIT_START_BEFORE_DEADLINE_MIN,
  FINAL_SESSION_FLATTEN_START_ET,
  POLICY_CHANGE_GRACE_MIN,
  dec,
  equityBase,
  fmt,
  sym,
} from "./limits";

const MIN = 60_000;

export interface MonitorContext {
  policy: PolicyVersion;
  /** The policy in force before the latest change, if one happened; used to label policy-driven actions. */
  previousPolicy?: PolicyVersion | null;
  account: AccountState;
  positions: BrokerPosition[];
  openOrders: OpenOrderExposure[];
  now: Date;
  startOfSessionEquity: string;
  /** Entry session per open position (from the ledger). A position with no entry is treated as unknown. */
  positionMeta: { symbol: string; entrySessionDate: string }[];
  /** Ordered Alpaca calendar sessions covering the entry sessions and the next max_hold days. */
  tradingDays: { date: string; closeUtc: string }[];
}

export interface MonitorAction {
  symbol: string;
  side: Side; // sell to reduce a long; buy only to cover a short
  qty: string; // shares to close
  kind: "exit" | "trim";
  reason: ExitReason;
  rationale: string;
  /** Latest instant by which the action must be complete. */
  completeByUtc: string;
}

// Higher wins when several actions target one symbol.
const PRIORITY: Record<ExitReason, number> = {
  drawdown_flatten: 100,
  manual_flatten: 90,
  pilot_end: 80,
  holding_deadline: 70,
  policy_change: 60,
  concentration_trim: 50,
  thesis_invalidated: 40,
  stop_loss: 40,
  trailing_stop: 40,
  take_profit: 30,
  time_stop: 30,
};

function deadlineFor(entry: string, ctx: MonitorContext, pp: PolicyParams): Date {
  const closes = new Map(ctx.tradingDays.map((d) => [d.date, new Date(d.closeUtc)]));
  return holdingDeadline(
    entry,
    ctx.tradingDays.map((d) => d.date),
    (date) => closes.get(date) ?? new Date(NaN),
    pp.max_hold_trading_days,
  );
}

function blockedBy(pp: PolicyParams, symbol: string): string | null {
  if (pp.blocked_symbols.map(sym).includes(symbol)) return "symbol is on blocked_symbols";
  if (pp.allowed_symbols_only !== null && !pp.allowed_symbols_only.map(sym).includes(symbol))
    return "symbol is not on allowed_symbols_only";
  return null;
}

/** Required risk-reducing actions right now. Empty array = nothing to do. */
export function monitor(ctx: MonitorContext): MonitorAction[] {
  const now = ctx.now;
  const pp = ctx.policy.params;
  const prev = ctx.previousPolicy?.params ?? null;
  // Equity-based rules need equity; time-based exits must still fire if it is missing, so don't throw here.
  let equity: Decimal | null = null;
  let base: Decimal | null = null;
  try {
    equity = dec(ctx.account?.equity, "account.equity");
    base = equityBase(equity, dec(ctx.startOfSessionEquity, "startOfSessionEquity"));
  } catch {
    base = null;
  }
  const nowIso = now.toISOString();
  const graceIso = new Date(now.getTime() + POLICY_CHANGE_GRACE_MIN * MIN).toISOString();
  const best = new Map<string, MonitorAction>();

  const propose = (a: MonitorAction) => {
    const cur = best.get(a.symbol);
    if (!cur) return void best.set(a.symbol, a);
    const curFull = cur.kind === "exit";
    const newFull = a.kind === "exit";
    if ((newFull && !curFull) || (newFull === curFull && PRIORITY[a.reason] > PRIORITY[cur.reason])) best.set(a.symbol, a);
  };

  const flatFloor = D(IMMUTABLE.initialCapitalUsd).mul(100 - pp.drawdown_flatten_pct).div(100);
  const drawdownFlatten = equity !== null && equity.lte(flatFloor);
  const flatUtc = pilotFlatUtc();
  const finalStart = zonedToUtc(IMMUTABLE.pilotEndSession, FINAL_SESSION_FLATTEN_START_ET, ET);
  const pilotOver = dateIn(now, ET) > IMMUTABLE.pilotEndSession;
  const pilotFlatten = pilotOver || now >= finalStart;

  for (const pos of ctx.positions) {
    const symbol = sym(pos.symbol);
    const q = dec(pos.qty, `position ${pos.symbol}.qty`);
    if (q.isZero()) continue;
    const side: Side = q.isPositive() ? "sell" : "buy";
    const all = q.abs().toString();
    const exit = (reason: ExitReason, rationale: string, completeBy: string) =>
      propose({ symbol, side, qty: all, kind: "exit", reason, rationale, completeByUtc: completeBy });

    if (drawdownFlatten)
      exit(
        "drawdown_flatten",
        `Equity ${fmt(equity!)} <= ${100 - pp.drawdown_flatten_pct}% of initial ${IMMUTABLE.initialCapitalUsd} (${fmt(flatFloor)}): flatten all and halt.`,
        nowIso,
      );
    if (pp.flatten_now) exit("manual_flatten", `Policy v${ctx.policy.version} flatten_now=true: close every position now.`, nowIso);
    if (pilotFlatten)
      exit(
        "pilot_end",
        pilotOver
          ? `Pilot ended ${IMMUTABLE.pilotEndSession}; position still open: close immediately.`
          : `Final pilot session: flattening from ${FINAL_SESSION_FLATTEN_START_ET} ET, flat by ${IMMUTABLE.pilotEndFlatEt} ET (${flatUtc.toISOString()}).`,
        pilotOver || now >= flatUtc ? nowIso : flatUtc.toISOString(),
      );

    // Holding deadline (recomputed under the CURRENT policy, so a shortened max_hold applies at once).
    const meta = ctx.positionMeta.find((m) => sym(m.symbol) === symbol);
    if (!meta) {
      exit("holding_deadline", `Unknown position (no entry record): holding deadline cannot be proven, exiting conservatively.`, nowIso);
    } else {
      let deadline: Date | null = null;
      try {
        deadline = deadlineFor(meta.entrySessionDate, ctx, pp);
      } catch (e) {
        exit("holding_deadline", `Holding deadline not computable (${(e as Error).message}): exiting conservatively.`, nowIso);
      }
      if (deadline && now.getTime() >= deadline.getTime() - EXIT_START_BEFORE_DEADLINE_MIN * MIN) {
        let prevDeadline: Date | null = null;
        if (prev) {
          try {
            prevDeadline = deadlineFor(meta.entrySessionDate, ctx, prev);
          } catch {
            prevDeadline = null;
          }
        }
        const policyDriven = prevDeadline !== null && prevDeadline.getTime() > deadline.getTime();
        if (policyDriven) {
          exit(
            "policy_change",
            `Policy v${ctx.policy.version} cut max_hold_trading_days ${prev!.max_hold_trading_days} -> ${pp.max_hold_trading_days}: entered ${meta.entrySessionDate}, new deadline ${deadline.toISOString()}.`,
            now >= deadline ? graceIso : deadline.toISOString(),
          );
        } else {
          exit(
            "holding_deadline",
            `Entered ${meta.entrySessionDate} (day 1); max hold ${pp.max_hold_trading_days} sessions; flat by ${deadline.toISOString()} (20 min before that session's close). Selling from ${EXIT_START_BEFORE_DEADLINE_MIN} min before.`,
            now >= deadline ? nowIso : deadline.toISOString(),
          );
        }
      }
    }

    // Symbol no longer permitted by policy.
    const why = blockedBy(pp, symbol);
    if (why) exit("policy_change", `Policy v${ctx.policy.version}: ${why}; exit within ${POLICY_CHANGE_GRACE_MIN} min.`, graceIso);

    // Passive concentration breach: > trimTrigger% of equityBase -> trim to trimTo%.
    if (q.isPositive() && base !== null) {
      const lim = derivedLimits(pp);
      const mv = dec(pos.marketValue, `position ${pos.symbol}.marketValue`).abs();
      const pctNow = mv.div(base).mul(100);
      if (pctNow.gt(lim.trimTriggerPct)) {
        const price = dec(pos.currentPrice, `position ${pos.symbol}.currentPrice`);
        const target = base.mul(lim.trimToPct).div(100);
        const sellQty = Decimal.min(q, mv.sub(target).div(price).ceil());
        const prevTrigger = prev ? derivedLimits(prev).trimTriggerPct : null;
        const policyDriven = prevTrigger !== null && pctNow.lte(prevTrigger);
        propose({
          symbol,
          side: "sell",
          qty: sellQty.toString(),
          kind: sellQty.eq(q) ? "exit" : "trim",
          reason: policyDriven ? "policy_change" : "concentration_trim",
          rationale: `${symbol} market value ${fmt(mv)} = ${fmt(pctNow, 3)}% of equityBase ${fmt(base)} > trim trigger ${lim.trimTriggerPct}%${policyDriven ? ` (policy v${ctx.policy.version} lowered max_position_pct to ${pp.max_position_pct})` : ""}; sell ${sellQty} @ ~${price} to reach <= ${lim.trimToPct}% (${fmt(target)}).`,
          completeByUtc: policyDriven ? graceIso : nowIso,
        });
      }
    }
  }
  return [...best.values()];
}
