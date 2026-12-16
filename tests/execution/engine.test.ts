import { describe, expect, it } from "vitest";
import { BrokerHttpError, BrokerTimeoutError } from "@/broker/alpaca";
import { clientOrderId, type OrderProposal, type RiskDecision } from "@/contracts/trading";
import {
  cancelOpenEntries,
  exitPosition,
  openPosition,
  placeProtectiveStop,
  reconcile,
  submitIntent,
  UNRESOLVED,
} from "@/execution/engine";
import { FakeBroker, FakeStore, NOW, makeFill, makeOrder, makePosition } from "./fakes";

const approved: RiskDecision = { approved: true, checks: [{ check: "all", passed: true, detail: "ok" }], policyVersion: 3, evaluatedAt: NOW.toISOString() };
const rejected: RiskDecision = { ...approved, approved: false };

/** Store and engine share a movable clock starting at t = 15:00:00Z; at(sec) moves it to t + sec. */
function clocked() {
  const base = setup();
  const t0 = Date.parse("2026-12-14T15:00:00.000Z");
  let t = new Date(t0);
  base.store.clock = () => t.toISOString();
  const at = (sec: number) => {
    t = new Date(t0 + sec * 1000);
  };
  return { ...base, deps: { ...base.deps, now: () => t }, at };
}

function setup() {
  const store = new FakeStore();
  const broker = new FakeBroker();
  const deps = { store, now: () => NOW, sleep: async () => {} };
  return { store, broker, deps };
}

const entry = (over: Partial<OrderProposal> = {}): OrderProposal => ({
  purpose: "entry", symbol: "ACME", side: "buy", orderType: "limit", qty: "10", limitPrice: "100.10",
  rationale: "8-K item 2.02 beat (event e1)", ...over,
});

function seedOpen(store: FakeStore, broker: FakeBroker, qty = "10", over = {}) {
  const pos = makePosition({ status: "open", qty, entryQty: qty, entryAvgPrice: "100", ...over });
  store.positions.set(pos.id, pos);
  broker.positions = [{ symbol: "ACME", qty, avgEntryPrice: "100", marketValue: "1000", currentPrice: "100", unrealizedPl: "0" }];
  return pos;
}

describe("submitIntent", () => {
  it("writes the intent as pending BEFORE calling the broker, then acknowledges", async () => {
    const { store, broker, deps } = setup();
    const pos = makePosition();
    let intentAtSubmit: string | undefined;
    const orig = broker.submitOrder.bind(broker);
    broker.submitOrder = async (i) => {
      intentAtSubmit = store.intents.find((x) => x.clientOrderId === i.client_order_id)?.status;
      return orig(i);
    };
    const r = await submitIntent(broker, entry(), approved, { positionId: pos.id, seq: 1 }, deps);
    expect(intentAtSubmit).toBe("pending");
    expect(r.status).toBe("acknowledged");
    expect(r.clientOrderId).toBe(clientOrderId({ purpose: "entry", symbol: "ACME", positionId: pos.id, seq: 1 }));
    expect(store.intents[0]).toMatchObject({ status: "acknowledged" });
    expect(store.intents[0].input).toMatchObject({ riskPassed: true, policyVersion: 3, qty: "10" });
    expect(store.orders.size).toBe(1);
  });

  it("refuses an unapproved entry without touching the DB or broker", async () => {
    const { store, broker, deps } = setup();
    const r = await submitIntent(broker, entry(), rejected, { positionId: makePosition().id, seq: 1 }, deps);
    expect(r.status).toBe("blocked");
    expect(store.intents).toHaveLength(0);
    expect(broker.calls).toHaveLength(0);
  });

  it("refuses a short-creating sell even for a risk-reducing exit", async () => {
    const { store, broker, deps } = setup();
    broker.positions = [{ symbol: "ACME", qty: "5", avgEntryPrice: "1", marketValue: "5", currentPrice: "1", unrealizedPl: "0" }];
    const r = await submitIntent(
      broker, { ...entry(), purpose: "exit", side: "sell", qty: "6" }, rejected, { positionId: makePosition().id, seq: 1 }, deps,
    );
    expect(r).toMatchObject({ status: "blocked" });
    expect(r.error).toMatch(/exceeds held/);
    expect(store.intents).toHaveLength(0);
    expect(broker.calls.some((c) => c.startsWith("submitOrder"))).toBe(false);
  });

  it("rejects a buy labelled as an exit and a fractional qty", async () => {
    const { broker, deps } = setup();
    const id = makePosition().id;
    expect((await submitIntent(broker, entry({ purpose: "exit" }), approved, { positionId: id, seq: 1 }, deps)).status).toBe("blocked");
    expect((await submitIntent(broker, entry({ qty: "2.5" }), approved, { positionId: id, seq: 1 }, deps)).status).toBe("blocked");
  });

  it("timeout → unknown → lookup finds the order → acknowledged, submitted exactly once", async () => {
    const { store, broker, deps } = setup();
    broker.submitError = new BrokerTimeoutError("POST", "/v2/orders", 10000);
    broker.submitCreatesOrderDespiteError = true;
    const r = await submitIntent(broker, entry(), approved, { positionId: makePosition().id, seq: 1 }, deps);
    expect(r.status).toBe("acknowledged");
    expect(broker.calls.filter((c) => c.startsWith("submitOrder"))).toHaveLength(1);
    const lookupIdx = broker.calls.findIndex((c) => c.startsWith("getOrderByClientId"));
    expect(lookupIdx).toBeGreaterThan(broker.calls.findIndex((c) => c.startsWith("submitOrder")));
    expect(store.log.filter((l) => l.startsWith("intent:"))).toEqual([
      `intent:pending:${r.clientOrderId}`, `intent:unknown:${r.clientOrderId}`, `intent:acknowledged:${r.clientOrderId}`,
    ]);
  });

  it("timeout then 404 at t+5s → stays unknown; no new entry in that symbol, exits still allowed", async () => {
    const { store, broker, deps, at } = clocked();
    broker.submitError = new BrokerTimeoutError("POST", "/v2/orders", 10000);
    const first = await openPosition(broker, { proposal: entry(), decision: approved }, deps);
    expect(first.submit.status).toBe("unknown");

    at(5);
    await reconcile(broker, deps);
    expect(store.intents[0].status).toBe("unknown");
    expect(store.positions.get(first.positionId!)!.status).toBe("opening");

    broker.submitError = null;
    const again = await openPosition(broker, { proposal: entry(), decision: approved }, deps);
    expect(again).toMatchObject({ positionId: null, submit: { status: "blocked", error: UNRESOLVED } });
    const direct = await submitIntent(broker, entry(), approved, { positionId: makePosition().id, seq: 1 }, deps);
    expect(direct).toMatchObject({ status: "blocked", error: UNRESOLVED });
    expect(broker.calls.filter((c) => c.startsWith("submitOrder:buy"))).toHaveLength(1);

    broker.positions = [{ symbol: "ACME", qty: "5", avgEntryPrice: "1", marketValue: "5", currentPrice: "1", unrealizedPl: "0" }];
    const exit = await submitIntent(
      broker, { ...entry(), purpose: "exit", side: "sell", qty: "5" }, approved, { positionId: makePosition().id, seq: 1 }, deps,
    );
    expect(exit.status).toBe("acknowledged");
  });

  it("404 still at t+61s → failed, and a seq+1 retry is allowed", async () => {
    const { store, broker, deps, at } = clocked();
    const positionId = makePosition().id;
    broker.submitError = new BrokerTimeoutError("POST", "/v2/orders", 10000);
    const r = await submitIntent(broker, entry(), approved, { positionId, seq: 1 }, deps);
    expect(r.status).toBe("unknown");

    at(61);
    await reconcile(broker, deps);
    expect(store.intents[0]).toMatchObject({ status: "failed" });
    expect(store.intents[0].error).toMatch(/seq\+1/);

    broker.submitError = null;
    const same = await submitIntent(broker, entry(), approved, { positionId, seq: 1 }, deps);
    expect(same).toMatchObject({ status: "failed", reusedExisting: true });
    const next = await submitIntent(broker, entry(), approved, { positionId, seq: 2 }, deps);
    expect(next.status).toBe("acknowledged");
    expect(next.clientOrderId).not.toBe(r.clientOrderId);
    expect(broker.calls.filter((c) => c.startsWith("submitOrder"))).toHaveLength(2);
  });

  it("order appears at t+30s → acknowledged with no incident", async () => {
    const { store, broker, deps, at } = clocked();
    broker.submitError = new BrokerTimeoutError("POST", "/v2/orders", 10000);
    const first = await openPosition(broker, { proposal: entry(), decision: approved }, deps);
    expect(first.submit.status).toBe("unknown");

    at(30);
    const landed = makeOrder({ clientOrderId: first.submit.clientOrderId!, status: "new" });
    broker.orders.set(landed.id, landed);
    await reconcile(broker, deps);
    expect(store.intents[0].status).toBe("acknowledged");
    expect(store.incidents).toEqual([]);
    expect(store.positions.get(first.positionId!)!.status).toBe("opening");
  });

  it("an existing pending intent is reconciled by lookup, never resubmitted", async () => {
    const { broker, deps, store } = setup();
    const positionId = makePosition().id;
    const coid = clientOrderId({ purpose: "entry", symbol: "ACME", positionId, seq: 1 });
    await store.insertIntent({ positionId, candidateId: null, symbol: "ACME", side: "buy", purpose: "entry",
      orderType: "limit", qty: "10", limitPrice: "100", stopPrice: null, clientOrderId: coid, rationale: "r", riskChecks: [], riskPassed: true, policyVersion: 3 });
    const o = makeOrder({ clientOrderId: coid });
    broker.orders.set(o.id, o);
    const r = await submitIntent(broker, entry(), approved, { positionId, seq: 1 }, deps);
    expect(r).toMatchObject({ status: "acknowledged", reusedExisting: true });
    expect(broker.calls.some((c) => c.startsWith("submitOrder"))).toBe(false);
  });

  it("a 4xx rejection → failed with an incident", async () => {
    const { store, broker, deps } = setup();
    broker.submitError = new BrokerHttpError(403, '{"message":"insufficient buying power"}', "POST", "/v2/orders");
    const r = await submitIntent(broker, entry(), approved, { positionId: makePosition().id, seq: 1 }, deps);
    expect(r.status).toBe("failed");
    expect(store.intents[0].status).toBe("failed");
    expect(store.incidents[0]).toMatchObject({ kind: "order_rejected" });
    expect(broker.calls.some((c) => c.startsWith("getOrderByClientId"))).toBe(false);
  });
});

describe("openPosition", () => {
  it("creates an opening position and submits a day limit entry", async () => {
    const { store, broker, deps } = setup();
    const r = await openPosition(broker, { proposal: entry(), decision: approved }, deps);
    expect(r.submit.status).toBe("acknowledged");
    expect(store.positions.get(r.positionId!)!.status).toBe("opening");
    expect(r.submit.order).toMatchObject({ timeInForce: "day", type: "limit", qty: "10" });
  });

  it("refuses a second active position in the same symbol", async () => {
    const { broker, deps } = setup();
    await openPosition(broker, { proposal: entry(), decision: approved }, deps);
    const r = await openPosition(broker, { proposal: entry(), decision: approved }, deps);
    expect(r).toMatchObject({ positionId: null, submit: { status: "blocked" } });
  });

  it("marks the position cancelled when the entry is rejected", async () => {
    const { store, broker, deps } = setup();
    broker.submitError = new BrokerHttpError(422, "bad", "POST", "/v2/orders");
    const r = await openPosition(broker, { proposal: entry(), decision: approved }, deps);
    expect(store.positions.get(r.positionId!)!.status).toBe("cancelled");
  });
});

describe("exits and stops", () => {
  it("places a gtc stop for the full broker-held qty and stores its id", async () => {
    const { store, broker, deps } = setup();
    const pos = seedOpen(store, broker, "7");
    const r = await placeProtectiveStop(broker, pos.id, "97.00", {}, deps);
    expect(r.status).toBe("acknowledged");
    expect(r.order).toMatchObject({ type: "stop", timeInForce: "gtc", qty: "7", stopPrice: "97.00" });
    expect(store.positions.get(pos.id)!.stopOrderId).toBe(r.order!.id);
  });

  it("cancels the stop, confirms the cancel, THEN sells", async () => {
    const { store, broker, deps } = setup();
    const stop = makeOrder({ side: "sell", type: "stop", clientOrderId: "al-stop-ACME-x-1", status: "new" });
    broker.orders.set(stop.id, stop);
    broker.afterCancel.set(stop.id, ["pending_cancel", "pending_cancel", "canceled"]);
    const pos = seedOpen(store, broker, "10", { stopOrderId: stop.id });

    const r = await exitPosition(broker, pos.id, "take_profit", { type: "limit", limitPrice: "106" }, deps);
    expect(r.status).toBe("submitted");
    const cancelIdx = broker.calls.indexOf(`cancelOrder:${stop.id}`);
    const confirmIdx = broker.calls.lastIndexOf(`getOrder:${stop.id}`);
    const sellIdx = broker.calls.findIndex((c) => c.startsWith("submitOrder:sell"));
    expect(cancelIdx).toBeGreaterThanOrEqual(0);
    expect(confirmIdx).toBeGreaterThan(cancelIdx);
    expect(sellIdx).toBeGreaterThan(confirmIdx);
    expect(broker.calls[sellIdx]).toBe("submitOrder:sell:limit:10");
    expect(store.positions.get(pos.id)).toMatchObject({ status: "closing", exitReason: "take_profit", stopOrderId: null });
  });

  it("if the stop FILLED during the cancel, no second sell is sent", async () => {
    const { store, broker, deps } = setup();
    const stop = makeOrder({ side: "sell", type: "stop", clientOrderId: "al-stop-ACME-x-1" });
    broker.orders.set(stop.id, stop);
    broker.afterCancel.set(stop.id, ["filled"]);
    const pos = seedOpen(store, broker, "10", { stopOrderId: stop.id });
    const r = await exitPosition(broker, pos.id, "time_stop", { type: "market" }, deps);
    expect(r.status).toBe("stop_filled");
    expect(broker.calls.some((c) => c.startsWith("submitOrder"))).toBe(false);
  });

  it("if the cancel cannot be confirmed, no sell is sent and an incident is raised", async () => {
    const { store, broker, deps } = setup();
    const stop = makeOrder({ side: "sell", type: "stop", clientOrderId: "al-stop-ACME-x-1" });
    broker.orders.set(stop.id, stop);
    broker.afterCancel.set(stop.id, ["pending_cancel"]);
    const pos = seedOpen(store, broker, "10", { stopOrderId: stop.id });
    const r = await exitPosition(broker, pos.id, "holding_deadline", { type: "market" }, deps);
    expect(r.status).toBe("stop_cancel_unconfirmed");
    expect(broker.calls.some((c) => c.startsWith("submitOrder"))).toBe(false);
    expect(store.incidents.map((i) => i.kind)).toContain("sell_cancel_unconfirmed");
  });

  it("cancels an unfilled entry first and sells only min(requested, held)", async () => {
    const { store, broker, deps } = setup();
    const pos = seedOpen(store, broker, "4");
    const rest = makeOrder({ side: "buy", clientOrderId: "al-entry-ACME-x-1", status: "partially_filled", filledQty: "4" });
    broker.orders.set(rest.id, rest);
    const r = await exitPosition(broker, pos.id, "thesis_invalidated", { type: "market", qty: "10" }, deps);
    expect(r.status).toBe("submitted");
    expect(broker.calls.indexOf(`cancelOrder:${rest.id}`)).toBeLessThan(broker.calls.findIndex((c) => c.startsWith("submitOrder")));
    expect(broker.calls).toContain("submitOrder:sell:market:4");
  });

  it("keeps the strategy's own exit explanation on the exit intent", async () => {
    const { store, broker, deps } = setup();
    const pos = seedOpen(store, broker, "10");
    const note = "ACME: failed confirmation, price 99 < event-reference 100 4.0 min after entry (window 30).";
    await exitPosition(broker, pos.id, "thesis_invalidated", { type: "market", note }, deps);
    const exit = store.intents.find((x) => x.input.purpose === "exit");
    expect(exit?.input.rationale).toMatch(/^Exit \(thesis_invalidated\) 10 of 10 ACME held \(position [^)]+\): ACME: failed confirmation/);
  });

  it("cancelOpenEntries cancels only our open buy entries matching the filter", async () => {
    const { broker } = setup();
    const ours = makeOrder({ clientOrderId: "al-entry-ACME-x-1", status: "new" });
    const other = makeOrder({ clientOrderId: "manual-1", status: "new" });
    const stop = makeOrder({ side: "sell", clientOrderId: "al-stop-ACME-x-1", status: "new" });
    const otherSym = makeOrder({ symbol: "BETA", clientOrderId: "al-entry-BETA-x-1", status: "new" });
    for (const o of [ours, other, stop, otherSym]) broker.orders.set(o.id, o);
    const r = await cancelOpenEntries(broker, { symbol: "ACME" });
    expect(r.cancelled).toEqual([ours.id]);
  });
});

describe("reconcile", () => {
  async function opened() {
    const { store, broker, deps } = setup();
    const r = await openPosition(broker, { proposal: entry(), decision: approved }, deps);
    const order = r.submit.order!;
    return { store, broker, deps, positionId: r.positionId!, order };
  }

  it("partial then full entry fills: opening → open with exact average, duplicates ignored", async () => {
    const { store, broker, deps, positionId, order } = await opened();
    const f1 = makeFill({ id: "act-1", orderId: order.id, qty: "4", price: "100.05", transactionTime: "2026-12-14T14:36:00.000Z", type: "partial_fill" });
    broker.activities = [f1];
    broker.positions = [{ symbol: "ACME", qty: "4", avgEntryPrice: "100.05", marketValue: "400", currentPrice: "100", unrealizedPl: "0" }];
    let s = await reconcile(broker, deps);
    expect(s.transitions).toEqual([{ positionId, symbol: "ACME", from: "opening", to: "open" }]);
    expect(store.positions.get(positionId)).toMatchObject({ qty: "4", entrySession: "2026-12-14", openedAt: "2026-12-14T14:36:00.000Z" });

    const f2 = makeFill({ id: "act-2", orderId: order.id, qty: "6", price: "100.10", transactionTime: "2026-12-14T14:37:00.000Z" });
    broker.activities = [f1, f2, f1];
    broker.positions[0].qty = "10";
    s = await reconcile(broker, deps);
    expect(s.fillsInserted).toBe(1);
    expect(s.fillsDuplicate).toBe(1);
    expect(store.positions.get(positionId)).toMatchObject({ status: "open", qty: "10", entryQty: "10", entryAvgPrice: "100.08" });

    s = await reconcile(broker, deps); // a third run changes nothing
    expect(s.fillsInserted).toBe(0);
    expect(s.positionsUpdated).toBe(0);
  });

  it("stop fills at the broker → closed with realized P&L and stop_loss", async () => {
    const { store, broker, deps, positionId, order } = await opened();
    broker.activities = [makeFill({ id: "b", orderId: order.id, qty: "10", price: "100", transactionTime: "2026-12-14T14:36:00.000Z" })];
    broker.positions = [{ symbol: "ACME", qty: "10", avgEntryPrice: "100", marketValue: "1000", currentPrice: "100", unrealizedPl: "0" }];
    broker.orders.get(order.id)!.status = "filled";
    await reconcile(broker, deps);
    const stop = await placeProtectiveStop(broker, positionId, "97", {}, deps);
    broker.activities.push(makeFill({ id: "s", orderId: stop.order!.id, side: "sell", qty: "10", price: "96.9", transactionTime: "2026-12-14T16:00:00.000Z" }));
    broker.positions = [];
    const s = await reconcile(broker, deps);
    expect(s.transitions.map((t) => t.to)).toEqual(["closed"]);
    expect(store.positions.get(positionId)).toMatchObject({ status: "closed", realizedPnl: "-31", exitReason: "stop_loss", closedAt: "2026-12-14T16:00:00.000Z" });
  });

  it("entry expired with zero fills → cancelled", async () => {
    const { store, broker, deps, positionId, order } = await opened();
    broker.orders.get(order.id)!.status = "expired";
    const s = await reconcile(broker, deps);
    expect(s.transitions).toEqual([{ positionId, symbol: "ACME", from: "opening", to: "cancelled" }]);
    expect(store.positions.get(positionId)!.status).toBe("cancelled");
  });

  it("flags a broker position with no ledger position, once", async () => {
    const { store, broker, deps } = setup();
    broker.positions = [{ symbol: "ZZZ", qty: "3", avgEntryPrice: "1", marketValue: "3", currentPrice: "1", unrealizedPl: "0" }];
    await reconcile(broker, deps);
    await reconcile(broker, deps);
    expect(store.incidents.filter((i) => i.kind === "foreign_position")).toHaveLength(1);
    expect(store.incidents[0].severity).toBe("high");
  });

  it("resolves a stale unknown intent by lookup and flags an order that appears for a failed intent", async () => {
    const { store, broker, deps } = setup();
    broker.submitError = new BrokerTimeoutError("POST", "/v2/orders", 10000);
    const r = await submitIntent(broker, entry(), approved, { positionId: makePosition().id, seq: 1 }, deps);
    expect(r.status).toBe("failed");
    // the order shows up at the broker later (the timed-out request did land)
    const late = makeOrder({ clientOrderId: r.clientOrderId! });
    broker.orders.set(late.id, late);
    await reconcile(broker, deps);
    expect(store.intents[0].status).toBe("acknowledged");
    expect(store.incidents.map((i) => i.kind)).toContain("order_found_for_failed_intent");
  });
});
