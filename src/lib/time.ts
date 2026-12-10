// Time helpers (owner: Director). Storage is UTC; US/Eastern drives the trading logic; IST is display/report.
// Session open/close times always come from Alpaca's calendar/clock — never hard-coded here.

export const ET = "America/New_York";
export const IST = "Asia/Kolkata";

function parts(d: Date, tz: string) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(d)) o[p.type] = p.value;
  return o;
}

/** YYYY-MM-DD of the given instant in a timezone. */
export function dateIn(d: Date, tz: string): string {
  const p = parts(d, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** HH:MM of the given instant in a timezone. */
export function hhmmIn(d: Date, tz: string): string {
  const p = parts(d, tz);
  return `${p.hour}:${p.minute}`;
}

/** Convert a wall-clock time in `tz` on `date` (YYYY-MM-DD) to a UTC Date. DST-safe. */
export function zonedToUtc(date: string, hhmm: string, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  // offset = (wall time shown in tz for `guess`) - guess
  const p = parts(guess, tz);
  const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return new Date(guess.getTime() - (shown - guess.getTime()));
}

export const fmtEt = (d: Date) => `${dateIn(d, ET)} ${hhmmIn(d, ET)} ET`;
export const fmtIst = (d: Date) => `${dateIn(d, IST)} ${hhmmIn(d, IST)} IST`;
