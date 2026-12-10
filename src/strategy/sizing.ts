// Position sizing (STRATEGY §4). Pure, decimal-safe. Uses the SAME conservative price as the risk gate
// (limit × (1 + 0.5%)), so a sized order never trips per_symbol_exposure / cash_reserve by construction.
import { derivedLimits, type PolicyParams } from "@/contracts/policy";
import { D, Decimal } from "@/lib/money";
import { LIMIT_OFFSET_PCT, conservative } from "@/risk/limits";
import { RISK_PER_TRADE_PCT } from "./params";

export interface SizeInputs {
  score: number;
  /** equity_base = min(equity now, equity at start of session); the caller passes the lower one. */
  equity: string;
  /** Current IEX ask. */
  price: string;
  policy: PolicyParams;
  /** Existing exposure in this symbol at the conservative price (position + open buy orders). */
  existingExposure: string;
  /** Threshold the score was judged against (effectiveThreshold().theta); default policy.entry_threshold. */
  theta?: number;
  /** Optional cash headroom: cash − open buys − reserve. Clips the size if given. */
  cashHeadroom?: string;
}

export interface SizeResult {
  qty: string; // whole shares; "0" = skip
  notional: string; // qty × limit
  limitPrice: string;
  conservativePrice: string; // limit × (1 + buffer)
  pctOfEquity: number; // conservative notional / equity, percent
  targetPct: number;
  binding: "target" | "risk_per_trade" | "symbol_cap" | "cash" | "skip";
  detail: string;
}

const skip = (detail: string, targetPct = 0): SizeResult => ({
  qty: "0",
  notional: "0.00",
  limitPrice: "0",
  conservativePrice: "0",
  pctOfEquity: 0,
  targetPct,
  binding: "skip",
  detail,
});

export function sizePosition(inp: SizeInputs): SizeResult {
  const pol = inp.policy;
  let eq: Decimal, ask: Decimal, existing: Decimal;
  try {
    eq = D(inp.equity);
    ask = D(inp.price);
    existing = D(inp.existingExposure);
  } catch {
    return skip("invalid numeric input");
  }
  if (!eq.isFinite() || !eq.gt(0) || !ask.isFinite() || !ask.gt(0) || !existing.isFinite() || existing.isNegative())
    return skip(`invalid input: equity=${inp.equity} price=${inp.price} existing=${inp.existingExposure}`);
  if (!Number.isFinite(inp.score)) return skip("score not finite");

  const theta = inp.theta ?? pol.entry_threshold;
  if (inp.score < theta) return skip(`score ${inp.score} < threshold ${theta}`);

  const [minT, maxT] = pol.target_position_pct;
  const raw = minT + ((inp.score - theta) / (1 - theta)) * (maxT - minT);
  const targetPct = Math.min(maxT, Math.max(minT, raw));

  const budgets: [SizeResult["binding"], Decimal][] = [
    ["target", eq.mul(targetPct).div(100)],
    ["risk_per_trade", eq.mul(RISK_PER_TRADE_PCT).div(100).div(pol.stop_loss_pct / 100)],
    ["symbol_cap", eq.mul(derivedLimits(pol).entryCapPct).div(100).sub(existing)],
  ];
  if (inp.cashHeadroom !== undefined) {
    const c = D(inp.cashHeadroom);
    budgets.push(["cash", c.isFinite() ? c : D(0)]);
  }
  const [binding, budget] = budgets.reduce((a, b) => (b[1].lt(a[1]) ? b : a));

  // Limit = ask × 1.003 rounded down to a cent, but never below the ask (risk band is [ask, ask × 1.005]).
  let limit = ask.mul(1 + LIMIT_OFFSET_PCT / 100).toDecimalPlaces(2, Decimal.ROUND_DOWN);
  if (limit.lt(ask)) limit = ask.toDecimalPlaces(2, Decimal.ROUND_UP);
  if (limit.gt(conservative(ask))) return skip(`no cent-valid limit within [ask, ask x 1.005] for ask ${ask}`, targetPct);
  const unit = conservative(limit);

  const qty = budget.gt(0) ? budget.div(unit).floor() : D(0);
  const detail =
    `S=${inp.score} theta=${theta} -> target ${targetPct.toFixed(4)}%; budgets: ` +
    budgets.map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ") +
    `; binding ${binding}; limit ${limit} (ask ${ask} x ${1 + LIMIT_OFFSET_PCT / 100}); conservative ${unit.toFixed(4)}; qty floor(${budget.toFixed(2)} / ${unit.toFixed(4)}) = ${qty}`;
  if (qty.lt(1)) return { ...skip(`qty < 1: ${detail}`, targetPct) };

  return {
    qty: qty.toString(),
    notional: qty.mul(limit).toFixed(2),
    limitPrice: limit.toFixed(2),
    conservativePrice: unit.toFixed(4),
    pctOfEquity: qty.mul(unit).div(eq).mul(100).toDecimalPlaces(4).toNumber(),
    targetPct,
    binding,
    detail,
  };
}
