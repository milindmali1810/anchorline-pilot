// Pure position/fill state machine (owner: Backend). No I/O here: everything is a function of its inputs,
// so fill attribution, averages, P&L and status transitions are unit-tested without a broker or database.
import type { BrokerPosition, IntentPurpose, Side } from "@/contracts/trading";
import { D, Decimal } from "@/lib/money";
import { ET, dateIn } from "@/lib/time";
import type { BrokerOrder, FillActivity } from "@/broker/alpaca";

export type PositionStatus = "opening" | "open" | "closing" | "closed" | "cancelled";
export type IntentStatus = "blocked" | "pending" | "submitted" | "unknown" | "acknowledged" | "failed";

export interface PositionRow {
  id: string;
  symbol: string;
  status: PositionStatus;
  policyVersion: number;
  qty: string;
  entryQty: string;
  entryAvgPrice: string | null;
  exitQty: string;
  exitAvgPrice: string | null;
  realizedPnl: string | null;
  exitReason: string | null;
  stopOrderId: string | null;
  entrySession: string | null;
  openedAt: string | null;
  closedAt: string | null;
  createdAt: string;
}

export interface LedgerFill {
  id: string; // Alpaca activity id
  side: Side;
  qty: string;
  price: string;
  transactionTime: string;
  purpose?: IntentPurpose | null; // purpose of the intent that produced the order, if ours
}

// ---------- order status ----------
const DEAD = new Set(["canceled", "expired", "rejected", "replaced", "done_for_day"]);

/** live = may still fill; filled = done with fills; dead = terminal without (further) fills. */
export function classifyOrderStatus(status: string): "live" | "filled" | "dead" {
  if (status === "filled") return "filled";
  if (DEAD.has(status)) return "dead";
  return "live";
}

// ---------- fills → position aggregates ----------
export interface FillAggregate {
  qty: string;
  entryQty: string;
  entryAvgPrice: string | null;
  exitQty: string;
  exitAvgPrice: string | null;
  realizedPnl: string | null; // only when flat after at least one buy
  firstBuyAt: string | null;
  lastSellAt: string | null;
  oversold: boolean; // sells exceed buys: never expected, raise an incident
  closedByStop: boolean; // a sell fill came from our protective stop
}

const AVG_DP = 6;

/** Recompute everything from the full fill set. Duplicate activity ids are counted once. */
export function aggregateFills(fills: LedgerFill[]): FillAggregate {
  const unique = new Map<string, LedgerFill>();
  for (const f of fills) if (!unique.has(f.id)) unique.set(f.id, f);
  let buyQty = D(0);
  let buyNotional = D(0);
  let sellQty = D(0);
  let sellNotional = D(0);
  let firstBuyAt: string | null = null;
  let lastSellAt: string | null = null;
  let closedByStop = false;
  for (const f of unique.values()) {
    const q = D(f.qty);
    const n = q.mul(D(f.price));
    const t = Date.parse(f.transactionTime);
    if (f.side === "buy") {
      buyQty = buyQty.add(q);
      buyNotional = buyNotional.add(n);
      if (firstBuyAt === null || t < Date.parse(firstBuyAt)) firstBuyAt = f.transactionTime;
    } else {
      sellQty = sellQty.add(q);
      sellNotional = sellNotional.add(n);
      if (lastSellAt === null || t > Date.parse(lastSellAt)) lastSellAt = f.transactionTime;
      if (f.purpose === "stop") closedByStop = true;
    }
  }
  const qty = buyQty.sub(sellQty);
  return {
    qty: qty.toString(),
    entryQty: buyQty.toString(),
    entryAvgPrice: buyQty.gt(0) ? buyNotional.div(buyQty).toDecimalPlaces(AVG_DP).toString() : null,
    exitQty: sellQty.toString(),
    exitAvgPrice: sellQty.gt(0) ? sellNotional.div(sellQty).toDecimalPlaces(AVG_DP).toString() : null,
    realizedPnl: qty.isZero() && buyQty.gt(0) ? sellNotional.sub(buyNotional).toString() : null,
    firstBuyAt,
    lastSellAt,
    oversold: qty.lt(0),
    closedByStop,
  };
}

/**
 * opening → open on the first buy fill; open/closing → closed when qty returns to 0;
 * opening → cancelled when the entry is dead with zero fills. `closing` is set by exitPosition, not by fills.
 * A late fill on a cancelled position re-opens it (the cancel raced the fill).
 */
export function nextPositionStatus(current: PositionStatus, agg: FillAggregate, entryLive: boolean): PositionStatus {
  if (current === "closed" || agg.oversold) return current;
  const entryQty = D(agg.entryQty);
  const qty = D(agg.qty);
  if (entryQty.isZero()) return current === "opening" && !entryLive ? "cancelled" : current;
  if (qty.isZero()) return entryLive ? "closing" : "closed";
  return current === "closing" ? "closing" : "open";
}

export interface EntryIntentState {
  intentStatus: IntentStatus;
  orderStatus: string | null;
}

/** Could the entry still produce fills? Unknown/unsynced counts as live (conservative). */
export function entryStillLive(states: EntryIntentState[]): boolean {
  return states.some(
    (s) =>
      s.intentStatus === "pending" ||
      s.intentStatus === "submitted" ||
      s.intentStatus === "unknown" ||
      (s.intentStatus === "acknowledged" && (s.orderStatus === null || classifyOrderStatus(s.orderStatus) === "live")),
  );
}

export type PositionPatch = Partial<Omit<PositionRow, "id" | "symbol" | "policyVersion" | "createdAt">>;

const NUMERIC_FIELDS = new Set(["qty", "entryQty", "entryAvgPrice", "exitQty", "exitAvgPrice", "realizedPnl"]);

function sameValue(k: string, a: unknown, b: unknown): boolean {
  if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
  if (NUMERIC_FIELDS.has(k)) return D(a as string).eq(D(b as string));
  if (k === "openedAt" || k === "closedAt") return Date.parse(a as string) === Date.parse(b as string);
  return a === b;
}

/** The position update implied by its fills. Returns only fields that change. */
export function planPositionUpdate(
  pos: PositionRow,
  fills: LedgerFill[],
  entryLive: boolean,
): { patch: PositionPatch; agg: FillAggregate } {
  const agg = aggregateFills(fills);
  const status = nextPositionStatus(pos.status, agg, entryLive);
  const next: PositionPatch = {
    status,
    qty: agg.qty,
    entryQty: agg.entryQty,
    entryAvgPrice: agg.entryAvgPrice,
    exitQty: agg.exitQty,
    exitAvgPrice: agg.exitAvgPrice,
    realizedPnl: status === "closed" ? agg.realizedPnl : null,
    openedAt: pos.openedAt ?? agg.firstBuyAt,
    entrySession: pos.entrySession ?? (agg.firstBuyAt ? dateIn(new Date(agg.firstBuyAt), ET) : null),
    closedAt: status === "closed" ? (pos.closedAt ?? agg.lastSellAt) : null,
  };
  if (status === "closed" && !pos.exitReason && agg.closedByStop) next.exitReason = "stop_loss";
  if (status === "closed" && pos.stopOrderId) next.stopOrderId = null;
  const patch: PositionPatch = {};
  for (const [k, v] of Object.entries(next) as [keyof PositionPatch, unknown][]) {
    if (!sameValue(k, pos[k], v)) (patch as Record<string, unknown>)[k] = v;
  }
  return { patch, agg };
}

// ---------- attribution ----------
export interface OrderLink {
  orderId: string;
  clientOrderId: string;
  positionId: string | null;
  purpose: IntentPurpose | null;
}

/** activity.order_id → orders.client_order_id → trade_intents.position_id. */
export function attributeFills(
  activities: FillActivity[],
  links: OrderLink[],
): { rows: { activity: FillActivity; positionId: string | null }[]; unattributed: FillActivity[] } {
  const byOrder = new Map(links.map((l) => [l.orderId, l]));
  const seen = new Set<string>();
  const rows: { activity: FillActivity; positionId: string | null }[] = [];
  const unattributed: FillActivity[] = [];
  for (const a of activities) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    const positionId = byOrder.get(a.orderId)?.positionId ?? null;
    rows.push({ activity: a, positionId });
    if (!positionId) unattributed.push(a);
  }
  return { rows, unattributed };
}

// ---------- quantities ----------
export function heldQty(positions: BrokerPosition[], symbol: string): string {
  return positions.find((p) => p.symbol === symbol)?.qty ?? "0";
}

/** min(requested, held), never negative; requested omitted = everything held. */
export function sellableQty(requested: string | undefined, held: string): string {
  const h = D(held);
  if (h.lte(0)) return "0";
  if (requested === undefined) return h.toString();
  return Decimal.max(0, Decimal.min(D(requested), h)).toString();
}

// ---------- broker ↔ ledger cross-check ----------
export interface CrossCheckIssue {
  severity: "critical" | "high";
  kind: string;
  symbol: string;
  message: string;
}

export function crossCheckPositions(
  broker: BrokerPosition[],
  active: Pick<PositionRow, "id" | "symbol" | "status" | "qty">[],
  openOrders: Pick<BrokerOrder, "symbol" | "side">[],
): CrossCheckIssue[] {
  const issues: CrossCheckIssue[] = [];
  for (const bp of broker) {
    const q = D(bp.qty);
    if (q.lt(0)) {
      issues.push({ severity: "critical", kind: "short_detected", symbol: bp.symbol, message: `Broker shows a short of ${bp.qty} ${bp.symbol}` });
    } else if (q.gt(0) && !active.some((p) => p.symbol === bp.symbol)) {
      issues.push({ severity: "high", kind: "foreign_position", symbol: bp.symbol, message: `Broker holds ${bp.qty} ${bp.symbol} with no active ledger position` });
    }
  }
  for (const p of active) {
    if ((p.status !== "open" && p.status !== "closing") || !D(p.qty).gt(0)) continue;
    const brokerQty = D(heldQty(broker, p.symbol));
    const pendingSell = openOrders.some((o) => o.symbol === p.symbol && o.side === "sell");
    if (brokerQty.isZero() && !pendingSell) {
      issues.push({ severity: "high", kind: "position_missing_at_broker", symbol: p.symbol, message: `Ledger position ${p.id} holds ${p.qty} ${p.symbol} but broker qty is 0 and no sell is pending` });
    }
  }
  return issues;
}
