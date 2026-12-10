// CRO constants from docs/STRATEGY.md that are not (yet) fields of the policy contract.
// Each is a DOCUMENTED ASSUMPTION; moving them into IMMUTABLE / PolicyParams is a contract change request.
import { D, Decimal } from "@/lib/money";

/** Conservative-price buffer: P* = price × (1 + 0.5%). Shared by sizing and the risk gate so they agree. */
export const PRICE_BUFFER_PCT = 0.5;
/** Limit buy is placed at ask × (1 + 0.3%) (STRATEGY §4). */
export const LIMIT_OFFSET_PCT = 0.3;
/** Max quote age for an entry, seconds (Director brief; STRATEGY §7.9 says 5 s, see report). */
export const ENTRY_QUOTE_MAX_AGE_SEC = 60;
/** Tolerated clock skew for a quote stamped slightly in the future. */
export const QUOTE_FUTURE_SKEW_SEC = 5;
/** Max IEX spread for an entry, basis points of mid. */
export const MAX_SPREAD_BPS = 40;
/** Ask must be within this % of the last trade. */
export const ASK_VS_LAST_MAX_PCT = 2;
/** Minimum runway from entry to the effective deadline, minutes. */
export const MIN_RUNWAY_MIN = 45;
/** Holding deadline = this many minutes before the deadline session's calendar close (15:40 on a 16:00 close). */
export const HOLD_DEADLINE_BEFORE_CLOSE_MIN = 20;
/** Engine starts selling this many minutes before a holding deadline (15:30 for a 15:40 deadline). */
export const EXIT_START_BEFORE_DEADLINE_MIN = 10;
/** On the final pilot session no entries after this ET time. */
export const FINAL_SESSION_ENTRY_CUTOFF_ET = "14:30";
/** On the final pilot session start flattening at this ET time (flat by IMMUTABLE.pilotEndFlatEt). */
export const FINAL_SESSION_FLATTEN_START_ET = "15:15";
/** A policy change that makes a position non-compliant must be fixed within this many minutes. */
export const POLICY_CHANGE_GRACE_MIN = 15;
/** Listing venues accepted for entries (Alpaca asset.exchange values). */
export const ALLOWED_EXCHANGES = ["NYSE", "NASDAQ", "AMEX", "ARCA", "BATS"] as const;

export class MissingInput extends Error {}

/** Parse a decimal string; throws MissingInput for null/undefined/empty/NaN/Infinity. */
export function dec(v: string | number | null | undefined, name: string): Decimal {
  if (v === null || v === undefined || v === "") throw new MissingInput(`missing: ${name}`);
  let d: Decimal;
  try {
    d = D(v);
  } catch {
    throw new MissingInput(`missing: ${name} (unparseable "${String(v)}")`);
  }
  if (!d.isFinite()) throw new MissingInput(`missing: ${name} (non-finite)`);
  return d;
}

/** P* for a given price. */
export const conservative = (price: Decimal): Decimal => price.mul(1 + PRICE_BUFFER_PCT / 100);

/** min(equity now, equity at start of session): the base for every percent limit (STRATEGY §4). */
export function equityBase(equityNow: Decimal, startOfSession: Decimal): Decimal {
  return Decimal.min(equityNow, startOfSession);
}

export const fmt = (d: Decimal, dp = 2) => d.toDecimalPlaces(dp).toFixed(dp);
export const sym = (s: string) => s.trim().toUpperCase();
