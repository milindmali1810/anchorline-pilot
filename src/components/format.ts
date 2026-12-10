// Display formatting (pure; safe on server and client). Money arrives as decimal strings; we group digits
// on the string itself so no value passes through a float. Negative numbers use a true minus (U+2212).
import Decimal from "decimal.js";

export const MINUS = "−";
export const UNKNOWN = "Unknown";

type V = string | number | null | undefined;
const ok = (v: V): v is string | number => v !== null && v !== undefined && v !== "" && !Number.isNaN(Number(v));

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Fixed-decimals number with thousands separators; true minus for negatives. */
export function fmtNum(v: V, dp = 2): string {
  if (!ok(v)) return UNKNOWN;
  const d = new Decimal(v).toDecimalPlaces(dp);
  const s = d.abs().toFixed(dp);
  const [i, f] = s.split(".");
  return `${d.isNeg() && !d.isZero() ? MINUS : ""}${group(i)}${f ? `.${f}` : ""}`;
}

export function fmtUsd(v: V, dp = 2): string {
  if (!ok(v)) return UNKNOWN;
  const d = new Decimal(v);
  const body = fmtNum(d.abs().toString(), dp);
  return `${d.isNeg() && !d.toDecimalPlaces(dp).isZero() ? MINUS : ""}$${body}`;
}

/** "+$12.30" / "−$12.30" / "$0.00" */
export function fmtSignedUsd(v: V, dp = 2): string {
  if (!ok(v)) return UNKNOWN;
  const d = new Decimal(v).toDecimalPlaces(dp);
  const sign = d.gt(0) ? "+" : d.lt(0) ? MINUS : "";
  return `${sign}$${fmtNum(d.abs().toString(), dp)}`;
}

/** "+1.25%" / "−0.40%" / "0.00%" */
export function fmtSignedPct(v: V, dp = 2): string {
  if (!ok(v)) return UNKNOWN;
  const d = new Decimal(v).toDecimalPlaces(dp);
  const sign = d.gt(0) ? "+" : d.lt(0) ? MINUS : "";
  return `${sign}${d.abs().toFixed(dp)}%`;
}

export function fmtPct(v: V, dp = 2): string {
  return ok(v) ? `${fmtNum(v, dp)}%` : UNKNOWN;
}

export type Direction = "gain" | "loss" | "flat" | "unknown";
export function direction(v: V): Direction {
  if (!ok(v)) return "unknown";
  const d = new Decimal(v);
  return d.gt(0) ? "gain" : d.lt(0) ? "loss" : "flat";
}

const dtf = (tz: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", ...opts });

/** "14 Dec, 21:05 IST" */
export function fmtIst(iso: string | null | undefined, withDate = true): string {
  if (!iso) return UNKNOWN;
  const d = new Date(iso);
  const t = dtf("Asia/Kolkata", { hour: "2-digit", minute: "2-digit" }).format(d);
  if (!withDate) return `${t} IST`;
  const day = dtf("Asia/Kolkata", { day: "numeric", month: "short" }).format(d);
  return `${day}, ${t} IST`;
}

/** "14 Dec, 10:35 ET" */
export function fmtEt(iso: string | null | undefined, withDate = true): string {
  if (!iso) return UNKNOWN;
  const d = new Date(iso);
  const t = dtf("America/New_York", { hour: "2-digit", minute: "2-digit" }).format(d);
  if (!withDate) return `${t} ET`;
  const day = dtf("America/New_York", { day: "numeric", month: "short" }).format(d);
  return `${day}, ${t} ET`;
}

/** "21:05 IST / 10:35 ET" (DESIGN.md §2) */
export const fmtBoth = (iso: string | null | undefined) => (iso ? `${fmtIst(iso)} / ${fmtEt(iso, false)}` : UNKNOWN);

/** "14 Dec 2026" from a YYYY-MM-DD date. */
export function fmtDay(ymd: string | null | undefined): string {
  if (!ymd) return UNKNOWN;
  const d = new Date(`${ymd}T12:00:00Z`);
  return dtf("UTC", { day: "numeric", month: "short", year: "numeric" }).format(d);
}

export function fmtAge(min: number | null): string {
  if (min === null) return UNKNOWN;
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

export function fmtDuration(ms: number | null): string {
  if (ms === null || ms < 0) return UNKNOWN;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

/** First sentence of a rationale, for one-line summaries. Full text stays in the inspector. */
export function firstSentence(text: string | null | undefined, max = 180): string {
  if (!text) return "";
  const m = text.match(/^(.+?[.!?])(\s|$)/);
  const s = (m ? m[1] : text).trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
