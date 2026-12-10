// Family view model (DESIGN.md §6 /family). Server-only, read-only.
// Every query here is scoped to ONE family: callers pass session.familyId; no function lists other families.
import "server-only";
import { q } from "@/lib/db";
import { D } from "@/lib/money";
import { familyShare, familyStart, tradeReturnPct, type Change, type Dec } from "./calc";
import { allPositions, equitySeries, isActive, latestSnapshot, type EquityPoint } from "./common";

export interface FamilyHoldingVM {
  symbol: string;
  familyAmount: Dec | null; // (market value, else cost) × fraction
  amountBasis: "market" | "cost" | null;
  reason: string;
}

export interface FamilyActivityVM {
  id: string;
  sentence: string; // "Sold Apple after 2 days, +1.2%"
  returnPct: Dec | null;
  headline: string | null;
  closedAt: string | null;
}

export interface FamilyVM {
  familyId: string;
  displayName: string;
  fraction: Dec;
  illustrative: boolean;
  start: Dec; // 100000 × fraction
  value: Dec | null; // latest equity × fraction
  change: Change | null; // value − start
  snapshotAt: string | null;
  series: EquityPoint[]; // equity × fraction
  holdings: FamilyHoldingVM[];
  activity: FamilyActivityVM[];
}

function tradingDaysHeld(entrySession: string | null, closedAt: string | null): number | null {
  if (!entrySession || !closedAt) return null;
  const end = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(closedAt));
  const d = new Date(`${entrySession}T12:00:00Z`);
  const e = new Date(`${end}T12:00:00Z`);
  let n = 0;
  while (d <= e) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) n++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
}

/**
 * Family share (ILLUSTRATIVE, D11).
 * - value = latest portfolio_snapshots.equity × families.allocation_fraction; start = 100000 × fraction.
 * - series = equity curve × fraction. Holdings = open positions, (market value or cost) × fraction.
 * - activity = last 5 closed positions as plain sentences with their news headline.
 * Returns null when the family id does not exist.
 */
export async function getFamilyView(familyId: string): Promise<FamilyVM | null> {
  const fam = await q<{ id: string; display_name: string; fraction: string; illustrative: boolean }>(
    `select id, display_name, allocation_fraction::text as fraction, illustrative from families where id = $1`,
    [familyId],
  );
  const f = fam[0];
  if (!f) return null;
  const [snap, series, positions] = await Promise.all([latestSnapshot(), equitySeries(), allPositions()]);
  const start = familyStart(f.fraction)!;
  const value = snap ? familyShare(snap.equity, f.fraction) : null;
  const broker = new Map((snap?.positions ?? []).map((p) => [p.symbol, p]));

  const holdings: FamilyHoldingVM[] = positions
    .filter((p) => isActive(p.status))
    .map((p) => {
      const mv = broker.get(p.symbol)?.marketValue ?? null;
      const cost = p.entryAvgPrice ? D(p.entryAvgPrice).mul(D(p.qty)).toFixed(2) : null;
      const base = mv ?? cost;
      return {
        symbol: p.symbol,
        familyAmount: base ? familyShare(base, f.fraction) : null,
        amountBasis: mv ? ("market" as const) : cost ? ("cost" as const) : null,
        reason: p.rationale,
      };
    });

  const activity: FamilyActivityVM[] = positions
    .filter((p) => p.status === "closed" && D(p.entryQty).gt(0))
    .sort((a, b) => ((a.closedAt ?? "") < (b.closedAt ?? "") ? 1 : -1))
    .slice(0, 5)
    .map((p) => {
      const ret = tradeReturnPct(p.entryAvgPrice, p.exitAvgPrice);
      const days = tradingDaysHeld(p.entrySession, p.closedAt);
      const retText = ret === null ? "" : `, ${D(ret).gte(0) ? "+" : "−"}${D(ret).abs().toFixed(1)}%`;
      const dayText = days === null ? "" : ` after ${days} trading day${days === 1 ? "" : "s"}`;
      return {
        id: p.id,
        sentence: `Sold ${p.symbol}${dayText}${retText}`,
        returnPct: ret,
        headline: p.headline,
        closedAt: p.closedAt,
      };
    });

  return {
    familyId: f.id,
    displayName: f.display_name,
    fraction: f.fraction,
    illustrative: f.illustrative,
    start,
    value,
    change: value ? { abs: D(value).minus(D(start)).toFixed(2), pct: D(start).isZero() ? null : D(value).minus(D(start)).div(D(start)).mul(100).toFixed(2) } : null,
    snapshotAt: snap?.takenAt ?? null,
    series: series.map((s) => ({ t: s.t, equity: familyShare(s.equity, f.fraction)! })),
    holdings,
    activity,
  };
}
