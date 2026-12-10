// In-memory ExecutionStore and broker for execution tests. No network, no database.
import { randomUUID } from "node:crypto";
import type { BrokerPosition, IntentPurpose } from "@/contracts/trading";
import type { BrokerOrder, FillActivity, SubmitOrderInput } from "@/broker/alpaca";
import type { ExecutionBroker } from "@/execution/engine";
import type {
  EntryIntentState,
  IntentStatus,
  LedgerFill,
  OrderLink,
  PositionPatch,
  PositionRow,
} from "@/execution/ledger";
import type { ExecutionStore, IncidentInput, IntentRow, NewIntent, NewPosition } from "@/execution/store";

export const T0 = "2026-12-14T14:00:00.000Z"; // rows are created at T0
export const NOW = new Date("2026-12-14T15:00:00.000Z"); // engine clock

type StoredIntent = IntentRow & { error: string | null; input: NewIntent };

export class FakeStore implements ExecutionStore {
  intents: StoredIntent[] = [];
  orders = new Map<string, BrokerOrder>();
  fills = new Map<string, { activity: FillActivity; positionId: string | null }>();
  positions = new Map<string, PositionRow>();
  incidents: IncidentInput[] = [];
  log: string[] = [];
  /** Timestamp given to new intent and position rows. */
  clock: () => string = () => T0;

  async tx<T>(fn: (s: ExecutionStore) => Promise<T>): Promise<T> {
    return fn(this);
  }
  async getIntentByClientOrderId(id: string) {
    return this.intents.find((i) => i.clientOrderId === id) ?? null;
  }
  async insertIntent(i: NewIntent) {
    if (this.intents.some((x) => x.clientOrderId === i.clientOrderId)) return null;
    const row: StoredIntent = {
      id: randomUUID(),
      positionId: i.positionId,
      symbol: i.symbol,
      side: i.side,
      purpose: i.purpose,
      clientOrderId: i.clientOrderId,
      status: "pending",
      createdAt: this.clock(),
      error: null,
      input: i,
    };
    this.intents.push(row);
    this.log.push(`intent:pending:${i.clientOrderId}`);
    return row;
  }
  async setIntentStatus(id: string, status: IntentStatus, error: string | null) {
    const i = this.intents.find((x) => x.id === id)!;
    i.status = status;
    i.error = error;
    this.log.push(`intent:${status}:${i.clientOrderId}`);
  }
  async listUnresolvedIntents(pendingBefore: Date) {
    return this.intents.filter(
      (i) =>
        ((i.status === "pending" || i.status === "submitted") && Date.parse(i.createdAt) < pendingBefore.getTime()) ||
        i.status === "unknown",
    );
  }
  async hasUnresolvedEntry(symbol: string) {
    return this.intents.some(
      (i) => i.symbol === symbol && i.purpose === "entry" && ["pending", "submitted", "unknown"].includes(i.status),
    );
  }
  async nextSeq(positionId: string, purpose: IntentPurpose) {
    return this.intents.filter((i) => i.positionId === positionId && i.purpose === purpose).length + 1;
  }
  async upsertOrder(o: BrokerOrder) {
    this.orders.set(o.id, o);
    const i = this.intents.find((x) => x.clientOrderId === o.clientOrderId);
    return i ? { intentId: i.id, intentStatus: i.status } : null;
  }
  async orderLinks(orderIds: string[]): Promise<OrderLink[]> {
    return orderIds.flatMap((id) => {
      const o = this.orders.get(id);
      if (!o) return [];
      const i = this.intents.find((x) => x.clientOrderId === o.clientOrderId);
      return [{ orderId: id, clientOrderId: o.clientOrderId, positionId: i?.positionId ?? null, purpose: i?.purpose ?? null }];
    });
  }
  async entryIntentStates(positionId: string): Promise<EntryIntentState[]> {
    return this.intents
      .filter((i) => i.positionId === positionId && i.purpose === "entry")
      .map((i) => ({
        intentStatus: i.status,
        orderStatus: [...this.orders.values()].find((o) => o.clientOrderId === i.clientOrderId)?.status ?? null,
      }));
  }
  async latestFillTime() {
    let max: string | null = null;
    for (const { activity } of this.fills.values()) {
      if (!max || Date.parse(activity.transactionTime) > Date.parse(max)) max = activity.transactionTime;
    }
    return max;
  }
  async insertFills(rows: { activity: FillActivity; positionId: string | null }[]) {
    const out: string[] = [];
    for (const r of rows) {
      if (this.fills.has(r.activity.id)) continue;
      this.fills.set(r.activity.id, r);
      out.push(r.activity.id);
    }
    return out;
  }
  async fillsForPosition(positionId: string): Promise<LedgerFill[]> {
    return [...this.fills.values()]
      .filter((f) => f.positionId === positionId)
      .map(({ activity: a }) => {
        const o = this.orders.get(a.orderId);
        const i = o ? this.intents.find((x) => x.clientOrderId === o.clientOrderId) : undefined;
        return { id: a.id, side: a.side, qty: a.qty, price: a.price, transactionTime: a.transactionTime, purpose: i?.purpose ?? null };
      });
  }
  async insertPosition(p: NewPosition) {
    const active = [...this.positions.values()].some(
      (x) => x.symbol === p.symbol && ["opening", "open", "closing"].includes(x.status),
    );
    if (active) return null;
    const row = makePosition({ symbol: p.symbol, policyVersion: p.policyVersion, createdAt: this.clock() });
    this.positions.set(row.id, row);
    return { ...row };
  }
  async getPosition(id: string) {
    const p = this.positions.get(id);
    return p ? { ...p } : null;
  }
  async listActivePositions() {
    return [...this.positions.values()].filter((p) => ["opening", "open", "closing"].includes(p.status)).map((p) => ({ ...p }));
  }
  async updatePosition(id: string, patch: PositionPatch) {
    Object.assign(this.positions.get(id)!, patch);
    this.log.push(`position:${id}:${JSON.stringify(patch)}`);
  }
  async raiseIncident(i: IncidentInput) {
    if (i.dedupeKey && this.incidents.some((x) => x.kind === i.kind && x.dedupeKey === i.dedupeKey)) return;
    this.incidents.push(i);
  }
}

export function makePosition(over: Partial<PositionRow> = {}): PositionRow {
  return {
    id: randomUUID(),
    symbol: "ACME",
    status: "opening",
    policyVersion: 1,
    qty: "0",
    entryQty: "0",
    entryAvgPrice: null,
    exitQty: "0",
    exitAvgPrice: null,
    realizedPnl: null,
    exitReason: null,
    stopOrderId: null,
    entrySession: null,
    openedAt: null,
    closedAt: null,
    createdAt: T0,
    ...over,
  };
}

export function makeOrder(over: Partial<BrokerOrder> = {}): BrokerOrder {
  return {
    id: randomUUID(),
    clientOrderId: "al-entry-ACME-x-1",
    symbol: "ACME",
    side: "buy",
    type: "limit",
    timeInForce: "day",
    qty: "10",
    filledQty: "0",
    filledAvgPrice: null,
    limitPrice: "100",
    stopPrice: null,
    status: "new",
    submittedAt: T0,
    updatedAt: T0,
    raw: {},
    ...over,
  };
}

export function makeFill(over: Partial<FillActivity> & { orderId: string }): FillActivity {
  return {
    id: randomUUID(),
    symbol: "ACME",
    side: "buy",
    qty: "10",
    price: "100",
    transactionTime: "2026-12-14T14:35:00.000Z",
    type: "fill",
    raw: {},
    ...over,
  };
}

/** Scriptable broker. `calls` records every method invocation in order. */
export class FakeBroker implements ExecutionBroker {
  calls: string[] = [];
  positions: BrokerPosition[] = [];
  orders = new Map<string, BrokerOrder>();
  activities: FillActivity[] = [];
  /** Throw from submitOrder (after optionally creating the order, to simulate a lost response). */
  submitError: Error | null = null;
  submitCreatesOrderDespiteError = false;
  /** Status sequence returned by getOrder after cancelOrder, per order id. */
  afterCancel = new Map<string, string[]>();

  async getPositions() {
    this.calls.push("getPositions");
    return this.positions.map((p) => ({ ...p }));
  }
  async submitOrder(input: SubmitOrderInput) {
    this.calls.push(`submitOrder:${input.side}:${input.type}:${input.qty}`);
    const order = makeOrder({
      clientOrderId: input.client_order_id,
      symbol: input.symbol,
      side: input.side,
      type: input.type,
      timeInForce: input.time_in_force,
      qty: input.qty,
      limitPrice: input.limit_price ?? null,
      stopPrice: input.stop_price ?? null,
      status: "accepted",
    });
    if (this.submitError) {
      if (this.submitCreatesOrderDespiteError) this.orders.set(order.id, order);
      throw this.submitError;
    }
    this.orders.set(order.id, order);
    return order;
  }
  async getOrderByClientId(id: string) {
    this.calls.push(`getOrderByClientId:${id}`);
    return [...this.orders.values()].find((o) => o.clientOrderId === id) ?? null;
  }
  async getOrder(id: string) {
    this.calls.push(`getOrder:${id}`);
    const seq = this.afterCancel.get(id);
    const o = this.orders.get(id);
    if (!o) throw new Error(`no order ${id}`);
    if (seq && seq.length) o.status = seq.length > 1 ? seq.shift()! : seq[0];
    return { ...o };
  }
  async cancelOrder(id: string) {
    this.calls.push(`cancelOrder:${id}`);
    if (!this.afterCancel.has(id)) {
      const o = this.orders.get(id);
      if (o) o.status = "canceled";
    }
  }
  async listOrders(opts: { status: "open" | "closed" | "all"; after?: string; limit?: number }) {
    this.calls.push(`listOrders:${opts.status}`);
    const all = [...this.orders.values()].map((o) => ({ ...o }));
    if (opts.status === "open") return all.filter((o) => !["filled", "canceled", "expired", "rejected"].includes(o.status));
    return all;
  }
  async getFillActivities(opts: { after?: string; pageToken?: string } = {}) {
    this.calls.push("getFillActivities");
    return this.activities.filter((a) => !opts.after || Date.parse(a.transactionTime) > Date.parse(opts.after));
  }
}
