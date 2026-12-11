// Dashboard helpers shared by the public dashboard pages: pilot/market clock, trade statistics,
// plain-English rule sentences and e-mail masking. Pure functions except listFamilies().
import "server-only";
import { IMMUTABLE } from "@/contracts/policy";
import { q } from "@/lib/db";
import { D } from "@/lib/money";
import { ET, dateIn, hhmmIn, zonedToUtc } from "@/lib/time";
import { isUsMarketHours, pilotPhase, type Dec } from "./calc";
import type { LedgerRow } from "./trades";

// ---------- clock ----------

export interface PilotClock {
  now: string;
  phase: "before" | "during" | "after";
  day: number | null; // 1..5 during the pilot
  startAt: string; // first session open (UTC ISO)
  endAt: string; // final flat (UTC ISO)
  marketOpen: boolean;
  nextChangeAt: string; // next open (when closed) or today's close (when open)
}

const isWeekend = (ymd: string) => {
  const wd = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  return wd === 0 || wd === 6;
};
const nextDay = (ymd: string) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** Pilot phase and US market state. Holidays are not modelled (14–18 Dec 2026 is a full NYSE week). */
export function pilotClock(now: Date): PilotClock {
  const ph = pilotPhase(now);
  const open = isUsMarketHours(now);
  let nextChange: Date;
  if (open) nextChange = zonedToUtc(dateIn(now, ET), "16:00", ET);
  else {
    let day = dateIn(now, ET);
    if (isWeekend(day) || hhmmIn(now, ET) >= "16:00") day = nextDay(day);
    while (isWeekend(day)) day = nextDay(day);
    nextChange = zonedToUtc(day, "09:30", ET);
  }
  return {
    now: now.toISOString(),
    phase: ph.phase,
    day: ph.day,
    startAt: zonedToUtc(IMMUTABLE.pilotStartSession, "09:30", ET).toISOString(),
    endAt: zonedToUtc(IMMUTABLE.pilotEndSession, IMMUTABLE.pilotEndFlatEt, ET).toISOString(),
    marketOpen: open,
    nextChangeAt: nextChange.toISOString(),
  };
}

// ---------- trade statistics ----------

export interface TradeStats {
  total: number; // positions that bought something (open + closed)
  open: number;
  closed: number;
  wins: number;
  losses: number;
  winRatePct: Dec | null;
  realized: Dec; // sum of realized P&L of closed trades
  unrealized: Dec | null; // sum over open trades (null when none recorded)
  avgReturnPct: Dec | null;
  best: LedgerRow | null;
  worst: LedgerRow | null;
  skipped: number; // rejected opportunities
}

export function tradeStats(rows: LedgerRow[]): TradeStats {
  const closed = rows.filter((r) => r.status === "closed");
  const open = rows.filter((r) => r.status === "open");
  const withPnl = closed.filter((r) => r.pnl !== null);
  const wins = withPnl.filter((r) => D(r.pnl!).gt(0)).length;
  const losses = withPnl.filter((r) => D(r.pnl!).lt(0)).length;
  const realized = withPnl.reduce((s, r) => s.plus(D(r.pnl!)), D(0));
  const openPnl = open.filter((r) => r.pnl !== null);
  const pcts = closed.filter((r) => r.pnlPct !== null).map((r) => D(r.pnlPct!));
  const byPct = [...closed].filter((r) => r.pnlPct !== null).sort((a, b) => D(b.pnlPct!).comparedTo(D(a.pnlPct!)));
  return {
    total: closed.length + open.length,
    open: open.length,
    closed: closed.length,
    wins,
    losses,
    winRatePct: withPnl.length ? D(wins).div(withPnl.length).mul(100).toFixed(0) : null,
    realized: realized.toFixed(2),
    unrealized: openPnl.length ? openPnl.reduce((s, r) => s.plus(D(r.pnl!)), D(0)).toFixed(2) : null,
    avgReturnPct: pcts.length ? pcts.reduce((s, p) => s.plus(p), D(0)).div(pcts.length).toFixed(2) : null,
    best: byPct[0] ?? null,
    worst: byPct.length > 1 ? byPct[byPct.length - 1] : null,
    skipped: rows.filter((r) => r.status === "rejected").length,
  };
}

// ---------- rules in plain English ----------

export interface RuleSentence {
  key: string;
  title: string;
  text: string;
}

const pct = (v: unknown) => (typeof v === "number" ? `${v}%` : "—");

/** The active policy as short sentences a non-trader can read. Only fields that exist are shown. */
export function ruleSentences(p: Record<string, unknown> | null | undefined): RuleSentence[] {
  if (!p) return [];
  const out: RuleSentence[] = [];
  const tgt = Array.isArray(p.target_position_pct) ? (p.target_position_pct as number[]) : null;
  out.push({ key: "news", title: "Every buy needs a news reason", text: "The system only buys a stock because of a specific news item or filing, and writes down why." });
  if (p.max_position_pct !== undefined)
    out.push({
      key: "cap",
      title: `No stock above ${pct(p.max_position_pct)} of the portfolio`,
      text: tgt ? `Each new buy is sized at ${tgt[0]}–${tgt[1]}% of the portfolio, so one bad stock cannot sink it.` : "One bad stock cannot sink the portfolio.",
    });
  if (p.max_hold_trading_days !== undefined)
    out.push({ key: "hold", title: `Sell within ${p.max_hold_trading_days} trading days`, text: "Every position is sold by its deadline, whatever happens." });
  if (p.stop_loss_pct !== undefined || p.take_profit_pct !== undefined)
    out.push({
      key: "exits",
      title: `Cut losses at −${p.stop_loss_pct ?? "?"}%, take profits at +${p.take_profit_pct ?? "?"}%`,
      text: "A protective sell order sits with the broker from the moment a stock is bought.",
    });
  if (p.cash_reserve_pct !== undefined)
    out.push({ key: "cash", title: `Keep at least ${pct(p.cash_reserve_pct)} in cash`, text: "No borrowing and no margin: the account can never run out of cash." });
  if (p.daily_loss_limit_pct !== undefined)
    out.push({
      key: "loss",
      title: `Stop buying after a ${pct(p.daily_loss_limit_pct)} loss in a day`,
      text: `If the portfolio falls ${pct(p.drawdown_halt_pct)} from its start, new buying stops; at ${pct(p.drawdown_flatten_pct)} everything is sold.`,
    });
  if (p.entry_threshold !== undefined)
    out.push({
      key: "score",
      title: `Only buy when the score is ${p.entry_threshold} or higher`,
      text: "News is scored from 0 to 1 using its importance, the source's track record and the stock's price move. Weak signals are skipped.",
    });
  if (Array.isArray(p.entry_window_et))
    out.push({
      key: "window",
      title: `Buys only between ${(p.entry_window_et as string[])[0]} and ${(p.entry_window_et as string[])[1]} New York time`,
      text: "It avoids the noisy first minutes after the open and the last hour before the close.",
    });
  if (p.trading_halted === true) out.push({ key: "halt", title: "Buying is paused", text: "A rule change has paused new buys. Existing positions are still managed." });
  if (Array.isArray(p.blocked_symbols) && p.blocked_symbols.length)
    out.push({ key: "blocked", title: `Blocked stocks: ${(p.blocked_symbols as string[]).join(", ")}`, text: "These stocks will not be bought." });
  return out;
}

// ---------- privacy ----------

/** Mask the local part of any e-mail address: "someone@gmail.com" → "•••@gmail.com". The assessors' address stays. */
export function maskEmails(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(/([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (m, _l, dom: string) =>
    m.toLowerCase() === IMMUTABLE.authorisedPolicySender ? m : `•••@${dom}`,
  );
}

// ---------- news reading counters ----------

export interface NewsCounts {
  total: number;
  last24h: number;
  sources: number;
  assessed: number;
}

export async function newsCounts(): Promise<NewsCounts> {
  const r = await q<NewsCounts>(
    `select (select count(*)::int from news_events) as total,
            (select count(*)::int from news_events where retrieved_at > now() - interval '24 hours') as "last24h",
            (select count(distinct source_id)::int from news_events) as sources,
            (select count(distinct news_event_id)::int from event_assessments) as assessed`,
  );
  return r[0] ?? { total: 0, last24h: 0, sources: 0, assessed: 0 };
}

// ---------- families ----------

export interface FamilyOption {
  id: string;
  name: string;
}

export async function listFamilies(): Promise<FamilyOption[]> {
  return q<FamilyOption>(`select id, display_name as name from families order by id`);
}
