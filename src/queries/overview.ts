// Karthik overview view model (DESIGN.md §6 /karthik first screen). Server-only, read-only.
import "server-only";
import { q } from "@/lib/db";
import { IMMUTABLE } from "@/contracts/policy";
import { D } from "@/lib/money";
import {
  countCompletedTrades,
  dayChange,
  holdingDay,
  largestPosition,
  sellByCountdown,
  shareOf,
  totalReturn,
  type Change,
  type Countdown,
  type Dec,
} from "./calc";
import {
  activePolicy,
  allPositions,
  equitySeries,
  isActive,
  iso,
  latestSnapshot,
  policyCapPct,
  policyCashReservePct,
  toIso,
  type EquityPoint,
  type PositionRow,
} from "./common";
import { todayCost, type TodayCost } from "./operations";

export interface OpenPositionVM {
  id: string;
  symbol: string;
  qty: Dec;
  entryAvgPrice: Dec | null;
  costBasis: Dec | null; // entry_avg_price × qty
  marketValue: Dec | null; // from the latest snapshot's broker positions; null = not recorded
  unrealizedPl: Dec | null;
  pctOfEquity: Dec | null; // marketValue (else cost basis) / equity × 100
  pctBasis: "market" | "cost" | null;
  holdingDay: number | null; // entry session = day 1
  deadlineAt: string | null;
  countdown: Countdown | null;
  rationale: string;
  headline: string | null;
}

export interface DecisionVM {
  id: string; // candidate id (or position id for exits)
  href: string | null; // inspector link
  at: string;
  symbol: string;
  kind: "entry" | "exit" | "rejected";
  line: string; // one-line reason, verbatim from the record
  score: Dec | null;
  threshold: Dec | null;
}

export interface ExceptionVM {
  level: "warning" | "serious" | "critical";
  title: string;
  detail: string;
  at: string | null;
}

export interface KarthikOverview {
  now: string;
  snapshotAt: string | null;
  equity: Dec | null;
  cash: Dec | null;
  invested: Dec | null;
  cashPct: Dec | null;
  cashReservePct: number | null;
  totalReturn: Change | null;
  today: Change | null;
  completed: number;
  target: number;
  openCount: number;
  largest: { symbol: string; pct: Dec; basis: "market" | "cost" } | null;
  capPct: number | null;
  policyVersion: number | null;
  todayCost: TodayCost;
  series: EquityPoint[];
  open: OpenPositionVM[];
  decisions: DecisionVM[];
  quietReason: string | null; // "why we didn't trade" when no entries today
  exceptions: ExceptionVM[];
}

export function openPositionsVM(positions: PositionRow[], snap: Awaited<ReturnType<typeof latestSnapshot>>, now: Date): OpenPositionVM[] {
  const broker = new Map((snap?.positions ?? []).map((p) => [p.symbol, p]));
  return positions
    .filter((p) => isActive(p.status))
    .map((p) => {
      const b = broker.get(p.symbol);
      const costBasis = p.entryAvgPrice ? D(p.entryAvgPrice).mul(D(p.qty)).toFixed(2) : null;
      const value = b?.marketValue ?? null;
      const basisValue = value ?? costBasis;
      return {
        id: p.id,
        symbol: p.symbol,
        qty: p.qty,
        entryAvgPrice: p.entryAvgPrice,
        costBasis,
        marketValue: value,
        unrealizedPl: b?.unrealizedPl ?? null,
        pctOfEquity: snap ? shareOf(basisValue, snap.equity) : null,
        pctBasis: (value ? "market" : costBasis ? "cost" : null) as OpenPositionVM["pctBasis"],
        holdingDay: holdingDay(p.entrySession, now),
        deadlineAt: p.deadlineAt,
        countdown: sellByCountdown(p.deadlineAt ? new Date(p.deadlineAt) : null, now),
        rationale: p.rationale,
        headline: p.headline,
      };
    })
    .sort((a, b) => (a.countdown?.msLeft ?? Infinity) - (b.countdown?.msLeft ?? Infinity));
}

/**
 * Karthik overview.
 * - equity/cash/invested: latest portfolio_snapshots (equity, cash, long_market_value)
 * - total return: (equity − 100000) / 100000; today: equity − last_equity
 * - completed: positions closed with entry_qty > 0, of 20
 * - largest position: broker market value (snapshot raw.positions) / equity, else cost basis / equity
 * - today's cost: see operations.todayCost
 * - decisions: candidates scored today (US/Eastern date) + exits closed today
 * - exceptions: failed latest job runs, unprocessed inbound emails, open incidents, overdue holdings, cap breaches
 */
export async function getKarthikOverview(): Promise<KarthikOverview> {
  const now = new Date();
  const [snap, policy, positions, series, cost, cands, jobErr, emails, incidents] = await Promise.all([
    latestSnapshot(),
    activePolicy(),
    allPositions(),
    equitySeries(),
    todayCost(),
    q<{ id: string; at: string; symbol: string; decision: string; reject_reason: string | null; score: string; threshold: string; rationale: string | null; position_id: string | null }>(
      `select c.id::text, ${iso("c.scored_at")} as at, c.symbol, c.decision, c.reject_reason, c.score::text, c.threshold::text,
              p.rationale, p.id::text as position_id
         from candidates c left join positions p on p.candidate_id = c.id
        where (c.scored_at at time zone 'America/New_York')::date = (now() at time zone 'America/New_York')::date
        order by c.scored_at desc limit 50`,
    ),
    q<{ job: string; at: string; detail: Record<string, unknown> | null; status: string }>(
      `select distinct on (job) job, ${iso("started_at")} as at, detail, status from job_runs order by job, started_at desc`,
    ).then((rows) => rows.filter((r) => r.status === "error")),
    q<{ n: number; oldest: string | null }>(
      `select count(*)::int as n, ${iso("min(received_at)")} as oldest from inbound_emails where processed_at is null`,
    ),
    q<{ severity: string; kind: string; message: string; at: string }>(
      `select severity, kind, message, ${iso("at")} as at from incidents where resolved_at is null order by at desc limit 20`,
    ),
  ]);

  const open = openPositionsVM(positions, snap, now);
  const capPct = policyCapPct(policy);
  const largestRaw = largestPosition(
    open.map((o) => ({ symbol: o.symbol, value: o.marketValue ?? o.costBasis })),
    snap?.equity,
  );
  const largestBasis = largestRaw ? (open.find((o) => o.symbol === largestRaw.symbol)?.pctBasis ?? "cost") : null;

  const todayEt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
  const etDate = (isoStr: string | null) =>
    isoStr ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(isoStr)) : null;

  const decisions: DecisionVM[] = cands.map((c) => ({
    id: c.id,
    href: c.position_id ? `/karthik/trades/${c.position_id}` : `/karthik/trades/${c.id}`,
    at: toIso(c.at)!,
    symbol: c.symbol,
    kind: c.decision === "trade" ? "entry" : "rejected",
    line: c.decision === "trade" ? (c.rationale ?? "Trade approved (no rationale recorded on the position).") : (c.reject_reason ?? "Rejected (no reason recorded)."),
    score: c.score,
    threshold: c.threshold,
  }));
  for (const p of positions) {
    if (p.status === "closed" && etDate(p.closedAt) === todayEt) {
      decisions.push({
        id: p.id,
        href: `/karthik/trades/${p.id}`,
        at: p.closedAt!,
        symbol: p.symbol,
        kind: "exit",
        line: `Exited: ${p.exitReason ? p.exitReason.replace(/_/g, " ") : "exit reason not recorded"}.`,
        score: null,
        threshold: null,
      });
    }
  }
  decisions.sort((a, b) => (a.at < b.at ? 1 : -1));

  const entries = decisions.filter((d) => d.kind === "entry").length;
  let quietReason: string | null = null;
  if (entries === 0) {
    const rejected = decisions.filter((d) => d.kind === "rejected");
    if (rejected.length > 0) {
      const counts = new Map<string, number>();
      for (const r of rejected) counts.set(r.line, (counts.get(r.line) ?? 0) + 1);
      const [top, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      quietReason = `No trade today: ${rejected.length} opportunit${rejected.length === 1 ? "y was" : "ies were"} scored and rejected. Most common reason${n > 1 ? ` (${n}×)` : ""}: “${top}”`;
    } else {
      quietReason = "No trade today: no news event produced a scored opportunity.";
    }
  }

  const exceptions: ExceptionVM[] = [];
  for (const j of jobErr) {
    exceptions.push({
      level: "critical",
      title: `Job failed: ${j.job}`,
      detail: typeof j.detail?.error === "string" ? j.detail.error : "Latest run ended in error (no message recorded).",
      at: toIso(j.at),
    });
  }
  for (const o of open) {
    if (o.countdown?.overdue) {
      exceptions.push({ level: "critical", title: `${o.symbol} held past its sell-by time`, detail: o.countdown.label, at: o.deadlineAt });
    }
    if (capPct !== null && o.pctOfEquity !== null && D(o.pctOfEquity).gt(capPct)) {
      exceptions.push({
        level: "serious",
        title: `${o.symbol} above the ${capPct}% position cap`,
        detail: `${o.pctOfEquity}% of equity (${o.pctBasis === "market" ? "market value" : "at cost"}).`,
        at: snap?.takenAt ?? null,
      });
    }
  }
  const unprocessed = emails[0]?.n ?? 0;
  if (unprocessed > 0) {
    exceptions.push({
      level: "warning",
      title: `${unprocessed} inbound email${unprocessed === 1 ? "" : "s"} not yet processed`,
      detail: "Policy instructions are applied only after authentication and validation.",
      at: toIso(emails[0]?.oldest),
    });
  }
  for (const i of incidents) {
    exceptions.push({
      level: i.severity === "critical" || i.severity === "high" ? "critical" : i.severity === "medium" ? "serious" : "warning",
      title: `Incident: ${i.kind.replace(/_/g, " ")}`,
      detail: i.message,
      at: toIso(i.at),
    });
  }

  return {
    now: now.toISOString(),
    snapshotAt: snap?.takenAt ?? null,
    equity: snap?.equity ?? null,
    cash: snap?.cash ?? null,
    invested: snap?.longMarketValue ?? null,
    cashPct: snap ? shareOf(snap.cash, snap.equity) : null,
    cashReservePct: policyCashReservePct(policy),
    totalReturn: totalReturn(snap?.equity),
    today: dayChange(snap?.equity, snap?.lastEquity),
    completed: countCompletedTrades(positions.map((p) => ({ status: p.status, entry_qty: p.entryQty }))),
    target: IMMUTABLE.completedTradeTarget,
    openCount: open.length,
    largest: largestRaw && largestBasis ? { ...largestRaw, basis: largestBasis } : null,
    capPct,
    policyVersion: policy?.version ?? null,
    todayCost: cost,
    series,
    open,
    decisions,
    quietReason,
    exceptions,
  };
}
