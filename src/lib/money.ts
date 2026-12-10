// Decimal-safe arithmetic for every money/qty calculation (owner: Director).
import Decimal from "decimal.js";

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_EVEN });

export { Decimal };
export const D = (v: Decimal.Value | null | undefined): Decimal => new Decimal(v ?? 0);

/** Percentage a / b × 100, or null if the denominator is zero (never divide silently by 0). */
export function pct(a: Decimal.Value, b: Decimal.Value): Decimal | null {
  const den = D(b);
  return den.isZero() ? null : D(a).div(den).mul(100);
}

export const usd = (v: Decimal.Value) => D(v).toDecimalPlaces(2).toFixed(2);
