// Holding-deadline arithmetic (STRATEGY §5, strict reading). Pure: calendar data is passed in.
import { IMMUTABLE } from "@/contracts/policy";
import { ET, zonedToUtc } from "@/lib/time";
import { HOLD_DEADLINE_BEFORE_CLOSE_MIN } from "./limits";

const MIN = 60_000;

/**
 * Strict "sold within N trading days": the entry session is day 1, so the position must be flat
 * HOLD_DEADLINE_BEFORE_CLOSE_MIN (20) minutes before the close of session N.
 * `tradingDays` are ordered session dates (YYYY-MM-DD, from Alpaca /v2/calendar); the close comes from the
 * calendar too, so early-close days move the deadline automatically.
 * Throws (fail closed) if the entry session is unknown or the calendar does not reach day N.
 */
export function holdingDeadline(
  entrySessionDate: string,
  tradingDays: string[],
  calendarCloseUtc: (date: string) => Date,
  maxHold: number,
): Date {
  if (!Number.isInteger(maxHold) || maxHold < 1) throw new Error(`invalid maxHold ${maxHold}`);
  const idx = tradingDays.indexOf(entrySessionDate);
  if (idx < 0) throw new Error(`entry session ${entrySessionDate} not in trading calendar`);
  const day = tradingDays[idx + maxHold - 1];
  if (!day) throw new Error(`trading calendar does not reach day ${maxHold} after ${entrySessionDate}`);
  const close = calendarCloseUtc(day);
  if (Number.isNaN(close.getTime())) throw new Error(`no calendar close for ${day}`);
  return new Date(close.getTime() - HOLD_DEADLINE_BEFORE_CLOSE_MIN * MIN);
}

/** The absolute pilot flat instant: IMMUTABLE.pilotEndFlatEt on IMMUTABLE.pilotEndSession. */
export function pilotFlatUtc(): Date {
  return zonedToUtc(IMMUTABLE.pilotEndSession, IMMUTABLE.pilotEndFlatEt, ET);
}

/** effective_deadline = min(hold_deadline, pilot flat). */
export function effectiveDeadline(holdDeadline: Date): Date {
  const flat = pilotFlatUtc();
  return holdDeadline.getTime() < flat.getTime() ? holdDeadline : flat;
}
