// Quant parameters from docs/STRATEGY.md that are not policy-contract fields. All are DOCUMENTED ASSUMPTIONS
// (DA): judgment, not backtested; logged with every decision so they can be recalibrated from pilot data.
import type { EVENT_TYPES } from "@/contracts/policy";

export type EventType = (typeof EVENT_TYPES)[number];

/** M lookup by event type (STRATEGY §3, mapped onto the contract's EVENT_TYPES). 0 = never tradable. */
export const MATERIALITY_LOOKUP: Record<EventType, number> = {
  earnings_beat: 0.9, // spec: "earnings beat + guidance raise 0.9" (contract has no separate combo type)
  guidance_raise: 0.8,
  material_contract: 0.7,
  acquisition_target: 0, // excluded: cash-deal target price is pinned to the deal
  regulatory_approval: 0.9,
  product_launch: 0.4,
  partnership: 0.5, // not in spec table; DA between product (0.4) and contract (0.7)
  buyback_dividend: 0.5,
  analyst_action: 0.3,
  macro: 0, // macro is context only, never opens a position
  other: 0.2,
};
export const EXCLUDED_EVENT_TYPES: readonly EventType[] = ["acquisition_target", "macro"];

/** Contract `materiality` is continuous [0,1]; spec uses tiers {high 1.0, med 0.7, low 0.4}. Bucketing (DA): */
export const MAGNITUDE_TIERS = { highMin: 0.7, medMin: 0.4 } as const;
export const MAGNITUDE_MULT = { high: 1.0, med: 0.7, low: 0.4 } as const;

export const MIN_P_BULLISH = 0.6;
export const R_EX_MIN_PCT = 0.3; // confirmation must exist
export const R_EX_MAX_PCT = 15; // anti-chase (D13: was 10; see DECISIONS.md D13)
export const R_EX_FULL_PCT = 1.5; // r_ex at which K's price half saturates
export const RVOL_FULL = 3; // RVOL at which K's volume half saturates
export const ADV_REF_USD = 20_000_000; // L's log10 reference
export const MAX_SPREAD_BPS_SCORE = 40;
export const MAX_EVENT_AGE_MIN = 60;
export const FRESHNESS_TAU_MIN = 30;
export const OVERNIGHT_MULT = 0.8;
export const OVERNIGHT_CUTOFF_ET = "10:30";
export const CORROBORATION_BONUS = 0.05;
export const CREDIBILITY_CAP = 0.95;
export const CREDIBILITY_CLAMP = [0.2, 0.9] as const;

/** Sizing (STRATEGY §4). */
export const RISK_PER_TRADE_PCT = 0.3;

/** Exits (STRATEGY §5). */
export const TRAIL_ACTIVATE_PCT = 3.0;
export const TRAIL_GAP_PCT = 2.0;
export const FAILED_CONFIRMATION_WINDOW_MIN = 30;
export const INVALIDATION_P_BEARISH = 0.6;
export const SWING_MIN_SCORE = 0.75;
export const TIME_STOP_BEFORE_CLOSE_MIN = 15; // 15:45 ET on a 16:00 close

/** Planner (STRATEGY §6). */
export const PACE_PER_SESSION = 4;
export const PILOT_SESSIONS = 5;
export const THRESHOLD_RELAX_PER_TRADE = 0.02;
