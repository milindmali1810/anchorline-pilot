// Pure helpers the tick uses to turn Alpaca calendar and bar data into strategy/risk inputs (owner: Director).
// No I/O: every function is a function of its arguments, so the numbers can be unit-tested and audited.
import { IMMUTABLE } from "@/contracts/policy";
import type { Bar, CalendarDay } from "@/broker/alpaca";
import { ET, dateIn, hhmmIn, zonedToUtc } from "@/lib/time";

const MIN = 60_000;

export interface SessionInfo {
  date: string; // YYYY-MM-DD (US/Eastern)
  openUtc: string;
  closeUtc: string;
  prevCloseUtc: string | null; // close of the previous calendar session
}

const openOf = (d: CalendarDay) => zonedToUtc(d.date, d.open, ET);
const closeOf = (d: CalendarDay) => zonedToUtc(d.date, d.close, ET);

/** Session info for an ET date, from Alpaca's calendar. Null when that date is not a trading day. */
export function sessionFor(date: string, calendar: CalendarDay[]): SessionInfo | null {
  const days = [...calendar].sort((a, b) => a.date.localeCompare(b.date));
  const i = days.findIndex((d) => d.date === date);
  if (i < 0) return null;
  const prev = i > 0 ? days[i - 1] : null;
  return {
    date,
    openUtc: openOf(days[i]).toISOString(),
    closeUtc: closeOf(days[i]).toISOString(),
    prevCloseUtc: prev ? closeOf(prev).toISOString() : null,
  };
}

/** Ordered trading days with their closes (MonitorContext.tradingDays shape). */
export function tradingDays(calendar: CalendarDay[]): { date: string; closeUtc: string }[] {
  return [...calendar]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({ date: d.date, closeUtc: closeOf(d).toISOString() }));
}

/** Most recent session close at or before `now` (null if the calendar has none). */
export function lastCloseAtOrBefore(now: Date, calendar: CalendarDay[]): Date | null {
  let best: Date | null = null;
  for (const d of calendar) {
    const c = closeOf(d);
    if (c.getTime() <= now.getTime() && (!best || c > best)) best = c;
  }
  return best;
}

/** Up to `n` sessions strictly before `date`, oldest first. */
export function priorSessions(date: string, calendar: CalendarDay[], n: number): CalendarDay[] {
  return [...calendar]
    .filter((d) => d.date < date)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-n);
}

/** Pilot sessions from the calendar and the planner inputs derived from them for `date`. */
export function pilotSessionInfo(date: string, calendar: CalendarDay[]): { sessionIndex: number; sessionsRemaining: number } {
  const pilot = calendar
    .map((d) => d.date)
    .filter((d) => d >= IMMUTABLE.pilotStartSession && d <= IMMUTABLE.pilotEndSession)
    .sort();
  const idx = pilot.indexOf(date);
  if (idx >= 0) return { sessionIndex: idx + 1, sessionsRemaining: pilot.length - idx };
  return { sessionIndex: 0, sessionsRemaining: pilot.filter((d) => d > date).length };
}

/** Entry window end for a session: the policy end, or the final-session cutoff on the last pilot day. */
export function entryWindowEt(date: string, window: [string, string], finalCutoffEt: string): [string, string] {
  const end = date === IMMUTABLE.pilotEndSession && finalCutoffEt < window[1] ? finalCutoffEt : window[1];
  return [window[0], end];
}

export function insideEntryWindow(now: Date, session: SessionInfo, window: [string, string]): boolean {
  if (dateIn(now, ET) !== session.date) return false;
  const t = hhmmIn(now, ET);
  return t >= window[0] && t <= window[1];
}

// ---------- market confirmation ----------

const num = (s: string | null | undefined): number | null => {
  if (s === null || s === undefined || s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/**
 * Price at the event: close of the last 1-min bar that ENDED at or before `at` (so no post-event trading leaks in);
 * if there is none, the open of the first bar after. Null without usable bars.
 */
export function refPriceAt(bars: Bar[], at: Date): number | null {
  const sorted = [...bars].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  let before: Bar | null = null;
  for (const b of sorted) if (Date.parse(b.t) + MIN <= at.getTime()) before = b;
  if (before) return num(before.c);
  const after = sorted.find((b) => Date.parse(b.t) >= at.getTime() - MIN);
  return after ? num(after.o) : null;
}

/** Close of the last complete daily bar dated before `date` (ET). */
export function prevDailyClose(daily: Bar[], date: string): number | null {
  const before = daily.filter((b) => dateIn(new Date(b.t), ET) < date).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  return before.length ? num(before[before.length - 1].c) : null;
}

/** r_ex in percent: symbol return since the reference minus SPY return over the same interval. */
export function rExPct(symRef: number | null, symNow: number | null, spyRef: number | null, spyNow: number | null): number | null {
  if (!symRef || !symNow || !spyRef || !spyNow || symRef <= 0 || spyRef <= 0) return null;
  const r = ((symNow / symRef - 1) - (spyNow / spyRef - 1)) * 100;
  return Number.isFinite(r) ? Math.round(r * 1e6) / 1e6 : null;
}

const volIn = (bars: Bar[], from: number, to: number) =>
  bars.reduce((s, b) => {
    const t = Date.parse(b.t);
    return t >= from && t < to ? s + (num(b.v) ?? 0) : s;
  }, 0);

/**
 * RVOL (STRATEGY §3): IEX volume in the last 15 min / mean IEX volume over the same ET clock window in the prior
 * sessions. Null when there is no prior volume to compare against (fail closed).
 */
export function rvol(bars: Bar[], now: Date, prior: string[]): number | null {
  if (prior.length === 0) return null;
  const from = new Date(now.getTime() - 15 * MIN);
  const recent = volIn(bars, from.getTime(), now.getTime());
  const fromEt = hhmmIn(from, ET);
  const toEt = hhmmIn(now, ET);
  const past = prior.map((d) => volIn(bars, zonedToUtc(d, fromEt, ET).getTime(), zonedToUtc(d, toEt, ET).getTime()));
  const mean = past.reduce((a, b) => a + b, 0) / past.length;
  if (!(mean > 0)) return null;
  return Math.round((recent / mean) * 1e6) / 1e6;
}

/** 20-day average dollar volume from complete daily bars dated before `date`. Null with fewer than 20 days. */
export function adv20Usd(daily: Bar[], date: string): number | null {
  const done = daily.filter((b) => dateIn(new Date(b.t), ET) < date).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  if (done.length < 20) return null;
  const last = done.slice(-20);
  let sum = 0;
  for (const b of last) {
    const px = num(b.vw) ?? num(b.c);
    const v = num(b.v);
    if (px === null || v === null) return null;
    sum += px * v;
  }
  return Math.round(sum / 20);
}

/** Quoted spread in basis points of mid; null for a one-sided or crossed quote. */
export function spreadBps(bid: string, ask: string): number | null {
  const b = num(bid);
  const a = num(ask);
  if (b === null || a === null || !(b > 0) || !(a >= b)) return null;
  const mid = (a + b) / 2;
  return Math.round(((a - b) / mid) * 10_000 * 1000) / 1000;
}

/** Last bar close (e.g. SPY "now" from 1-min IEX bars). */
export function lastClose(bars: Bar[]): number | null {
  if (bars.length === 0) return null;
  const last = [...bars].sort((a, b) => Date.parse(a.t) - Date.parse(b.t))[bars.length - 1];
  return num(last.c);
}

/** Highest high since `since` (the high-water mark for the trailing stop). */
export function highSince(bars: Bar[], since: Date): number | null {
  let hi: number | null = null;
  for (const b of bars) {
    if (Date.parse(b.t) < since.getTime() - MIN) continue;
    const h = num(b.h);
    if (h !== null && (hi === null || h > hi)) hi = h;
  }
  return hi;
}
