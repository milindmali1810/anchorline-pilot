// Order lifecycle, reconciliation and exits (owner: Backend).
// Rules: the intent row is written BEFORE the broker call; a submit is never blindly retried (uncertain
// outcomes are looked up by client_order_id, and a retry after "not found" must use seq+1); a resting stop
// is cancelled AND confirmed before any other sell is sent (D9 amendment 2). The broker is the source of truth.
import {
  clientOrderId,
  type ExitReason,
  type IntentPurpose,
  type OrderProposal,
  type RiskDecision,
} from "@/contracts/trading";
import { D } from "@/lib/money";
import { BrokerHttpError, type AlpacaClient, type BrokerOrder, type TimeInForce } from "@/broker/alpaca";
import {
  attributeFills,
  classifyOrderStatus,
  crossCheckPositions,
  entryStillLive,
  heldQty,
  planPositionUpdate,
  sellableQty,
  type PositionRow,
  type PositionStatus,
} from "./ledger";
import { pgStore, type ExecutionStore, type IntentRow } from "./store";

export type ExecutionBroker = Pick<
  AlpacaClient,
  "getPositions" | "submitOrder" | "getOrderByClientId" | "getOrder" | "cancelOrder" | "listOrders" | "getFillActivities"
>;

export interface ExecDeps {
  store: ExecutionStore;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

function deps(d?: Partial<ExecDeps>): ExecDeps {
  return {
    store: d?.store ?? pgStore(),
    now: d?.now ?? (() => new Date()),
    sleep: d?.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
}

/** Pending intents younger than this may still be in flight in another invocation; leave them alone. */
const IN_FLIGHT_MS = 60_000;
const RISK_REDUCING: ReadonlySet<IntentPurpose> = new Set(["exit", "stop", "cancel_stop"]);
/** Detail returned when an earlier entry in the symbol has an unknown outcome (possible live order). */
export const UNRESOLVED = "unresolved order outcome";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface SubmitResult {
  status: "acknowledged" | "failed" | "unknown" | "blocked";
  clientOrderId: string | null;
  intentId?: string;
  order?: BrokerOrder;
  /** True when an intent with this client_order_id already existed and was reconciled instead of resubmitted. */
  reusedExisting?: boolean;
  error?: string;
}

/** Structural checks that do not need the broker. Returns an error string or null. */
export function validateProposal(p: OrderProposal): string | null {
  if (p.purpose === "cancel_stop") return "cancel_stop is not an order; stops are cancelled by exitPosition/placeProtectiveStop";
  if (p.purpose === "entry" && p.side !== "buy") return "entry must be a buy (long-only)";
  if (p.purpose !== "entry" && p.side !== "sell") return `${p.purpose} must be a sell`;
  if (p.purpose === "entry" && p.orderType !== "limit") return "entries are limit orders only";
  if (!/^[1-9]\d*$/.test(p.qty)) return `qty must be a positive whole number, got "${p.qty}"`;
  if (p.orderType === "limit" && !p.limitPrice) return "limit order requires limitPrice";
  if (p.orderType === "stop" && !p.stopPrice) return "stop order requires stopPrice";
  if (!p.rationale?.trim()) return "a written rationale is required";
  return null;
}

/**
 * Persist the intent, then submit once. Uncertain outcome → status 'unknown' → immediate lookup by
 * client_order_id → acknowledged or failed (a later retry must use seq+1). 4xx → failed + incident.
 */
export async function submitIntent(
  client: ExecutionBroker,
  proposal: OrderProposal,
  decision: RiskDecision,
  ctx: { positionId: string; seq: number; timeInForce?: TimeInForce },
  depsIn?: Partial<ExecDeps>,
): Promise<SubmitResult> {
  const d = deps(depsIn);
  const invalid = validateProposal(proposal);
  if (invalid) return { status: "blocked", clientOrderId: null, error: invalid };
  if (!decision.approved && !RISK_REDUCING.has(proposal.purpose)) {
    return { status: "blocked", clientOrderId: null, error: "risk decision not approved" };
  }
  const coid = clientOrderId({ purpose: proposal.purpose, symbol: proposal.symbol, positionId: ctx.positionId, seq: ctx.seq });

  const existing = await d.store.getIntentByClientOrderId(coid);
  if (existing) return reconcileExistingIntent(client, existing, d);

  if (proposal.purpose === "entry" && (await d.store.hasUnresolvedEntry(proposal.symbol))) {
    return { status: "blocked", clientOrderId: coid, error: UNRESOLVED };
  }

  if (proposal.side === "sell") {
    const held = heldQty(await client.getPositions(), proposal.symbol);
    if (D(proposal.qty).gt(D(held))) {
      return { status: "blocked", clientOrderId: coid, error: `sell qty ${proposal.qty} exceeds held ${held}` };
    }
  }

  const intent = await d.store.insertIntent({
    positionId: ctx.positionId,
    candidateId: proposal.candidateId ?? null,
    symbol: proposal.symbol,
    side: proposal.side,
    purpose: proposal.purpose,
    orderType: proposal.orderType,
    qty: proposal.qty,
    limitPrice: proposal.limitPrice ?? null,
    stopPrice: proposal.stopPrice ?? null,
    clientOrderId: coid,
    rationale: proposal.rationale,
    riskChecks: decision.checks,
    riskPassed: decision.approved,
    policyVersion: decision.policyVersion,
  });
  if (!intent) {
    const raced = await d.store.getIntentByClientOrderId(coid);
    if (!raced) throw new Error(`intent insert for ${coid} conflicted but no row found`);
    return reconcileExistingIntent(client, raced, d);
  }

  let order: BrokerOrder;
  try {
    order = await client.submitOrder({
      symbol: proposal.symbol,
      side: proposal.side,
      type: proposal.orderType,
      time_in_force: ctx.timeInForce ?? (proposal.orderType === "stop" ? "gtc" : "day"),
      qty: proposal.qty,
      limit_price: proposal.limitPrice,
      stop_price: proposal.stopPrice,
      client_order_id: coid,
    });
  } catch (e) {
    if (e instanceof BrokerHttpError && e.status >= 400 && e.status < 500) {
      await d.store.tx(async (s) => {
        await s.setIntentStatus(intent.id, "failed", errMsg(e));
        await s.raiseIncident({
          severity: proposal.side === "sell" ? "high" : "medium",
          kind: "order_rejected",
          message: `Alpaca rejected ${proposal.purpose} ${proposal.side} ${proposal.qty} ${proposal.symbol}: HTTP ${e.status}`,
          detail: { clientOrderId: coid, status: e.status, body: e.body.slice(0, 1000) },
        });
      });
      return { status: "failed", clientOrderId: coid, intentId: intent.id, error: errMsg(e) };
    }
    // Timeout, network error, 5xx or anything else: the order may or may not exist. Never resubmit.
    await d.store.setIntentStatus(intent.id, "unknown", errMsg(e));
    return resolveUncertain(client, intent, d);
  }
  await d.store.tx(async (s) => {
    await s.upsertOrder(order);
    await s.setIntentStatus(intent.id, "acknowledged", null);
  });
  return { status: "acknowledged", clientOrderId: coid, intentId: intent.id, order };
}

/**
 * Look the order up by client_order_id: found → acknowledged; lookup error → stays unknown.
 * 404 → failed only once IN_FLIGHT_MS has passed since the intent was written: a timed-out request can still
 * land at Alpaca after an immediate lookup, and "failed" licenses a seq+1 retry. Until then it stays unknown
 * and reconcile() repeats the lookup on later ticks.
 */
async function resolveUncertain(client: ExecutionBroker, intent: IntentRow, d: ExecDeps): Promise<SubmitResult> {
  const base = { clientOrderId: intent.clientOrderId, intentId: intent.id };
  let found: BrokerOrder | null;
  try {
    found = await client.getOrderByClientId(intent.clientOrderId);
  } catch (e) {
    return { ...base, status: "unknown", error: `lookup failed: ${errMsg(e)}` };
  }
  if (found) {
    const order = found;
    await d.store.tx(async (s) => {
      await s.upsertOrder(order);
      await s.setIntentStatus(intent.id, "acknowledged", null);
    });
    return { ...base, status: "acknowledged", order };
  }
  if (d.now().getTime() - Date.parse(intent.createdAt) < IN_FLIGHT_MS) {
    return { ...base, status: "unknown", error: "order not visible at broker yet; outcome unresolved, lookup retried by reconcile" };
  }
  const error = "no broker order for client_order_id after uncertain submit; a retry must use seq+1";
  await d.store.setIntentStatus(intent.id, "failed", error);
  return { ...base, status: "failed", error };
}

async function reconcileExistingIntent(client: ExecutionBroker, existing: IntentRow, d: ExecDeps): Promise<SubmitResult> {
  const base = { clientOrderId: existing.clientOrderId, intentId: existing.id, reusedExisting: true };
  if (existing.status === "failed" || existing.status === "blocked") {
    return { ...base, status: existing.status, error: `intent already ${existing.status}; use seq+1` };
  }
  const age = d.now().getTime() - Date.parse(existing.createdAt);
  if ((existing.status === "pending" || existing.status === "submitted") && age < IN_FLIGHT_MS) {
    return { ...base, status: "unknown", error: "intent is in flight in another invocation" };
  }
  if (existing.status === "acknowledged") {
    const o = await client.getOrderByClientId(existing.clientOrderId);
    if (o) await d.store.upsertOrder(o);
    return { ...base, status: "acknowledged", order: o ?? undefined };
  }
  const r = await resolveUncertain(client, existing, d);
  return { ...r, reusedExisting: true };
}

// ---------- entries ----------
export interface OpenPositionInput {
  proposal: OrderProposal;
  decision: RiskDecision;
  newsEventId?: string | null;
  sourceId?: string | null;
  deadlineAt?: string | null;
}

/** Create the positions row ('opening'), then submit the entry (whole-share limit, TIF day). */
export async function openPosition(
  client: ExecutionBroker,
  input: OpenPositionInput,
  depsIn?: Partial<ExecDeps>,
): Promise<{ positionId: string | null; submit: SubmitResult }> {
  const d = deps(depsIn);
  const { proposal, decision } = input;
  const blocked = (error: string) => ({ positionId: null, submit: { status: "blocked" as const, clientOrderId: null, error } });
  if (proposal.purpose !== "entry") return blocked("openPosition requires purpose 'entry'");
  const invalid = validateProposal(proposal);
  if (invalid) return blocked(invalid);
  if (!decision.approved) return blocked("risk decision not approved");
  if (await d.store.hasUnresolvedEntry(proposal.symbol)) return blocked(UNRESOLVED);

  const pos = await d.store.insertPosition({
    symbol: proposal.symbol,
    rationale: proposal.rationale,
    candidateId: proposal.candidateId ?? null,
    newsEventId: input.newsEventId ?? null,
    sourceId: input.sourceId ?? null,
    policyVersion: decision.policyVersion,
    deadlineAt: input.deadlineAt ?? null,
  });
  if (!pos) return blocked(`an active position already exists for ${proposal.symbol}`);

  const submit = await submitIntent(
    client,
    { ...proposal, positionId: pos.id },
    decision,
    { positionId: pos.id, seq: 1, timeInForce: "day" },
    d,
  );
  if (submit.status === "failed" || submit.status === "blocked") {
    await d.store.updatePosition(pos.id, { status: "cancelled" });
  }
  return { positionId: pos.id, submit };
}

/** Cancel open entry (buy) orders we placed, e.g. at the end of the entry window. Reconcile updates positions. */
export async function cancelOpenEntries(
  client: ExecutionBroker,
  filter: { symbol?: string; submittedBefore?: Date } = {},
): Promise<{ cancelled: string[]; failed: { orderId: string; error: string }[] }> {
  const open = await client.listOrders({ status: "open", limit: 500 });
  const targets = open.filter(
    (o) =>
      o.side === "buy" &&
      o.clientOrderId.startsWith("al-entry-") &&
      (!filter.symbol || o.symbol === filter.symbol) &&
      (!filter.submittedBefore || (o.submittedAt !== null && Date.parse(o.submittedAt) < filter.submittedBefore.getTime())),
  );
  const cancelled: string[] = [];
  const failed: { orderId: string; error: string }[] = [];
  for (const o of targets) {
    try {
      await client.cancelOrder(o.id);
      cancelled.push(o.id);
    } catch (e) {
      failed.push({ orderId: o.id, error: errMsg(e) });
    }
  }
  return { cancelled, failed };
}

// ---------- cancel + confirm ----------
export type CancelOutcome = "canceled" | "filled" | "unconfirmed";

/** Request a cancel, then poll the order until it is terminal (max ~timeoutMs). */
export async function cancelAndConfirm(
  client: Pick<ExecutionBroker, "cancelOrder" | "getOrder">,
  orderId: string,
  sleep: (ms: number) => Promise<void>,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<{ outcome: CancelOutcome; order?: BrokerOrder }> {
  const pollMs = opts.pollMs ?? 250;
  const polls = Math.max(1, Math.ceil((opts.timeoutMs ?? 5000) / pollMs));
  try {
    await client.cancelOrder(orderId);
  } catch {
    // e.g. 422 "order is not cancelable" because it already filled: the poll below tells us which.
  }
  let last: BrokerOrder | undefined;
  for (let i = 0; i <= polls; i++) {
    try {
      last = await client.getOrder(orderId);
      const cls = classifyOrderStatus(last.status);
      if (cls === "filled") return { outcome: "filled", order: last };
      if (cls === "dead") return { outcome: "canceled", order: last };
    } catch {
      // keep polling until the deadline
    }
    if (i < polls) await sleep(pollMs);
  }
  return { outcome: "unconfirmed", order: last };
}

// ---------- protective stop & exits ----------
function sellDecision(pos: PositionRow, policyVersion: number | undefined, now: Date, detail: string): RiskDecision {
  return {
    approved: true,
    checks: [{ check: "sell_side", passed: true, detail }],
    policyVersion: policyVersion ?? pos.policyVersion,
    evaluatedAt: now.toISOString(),
  };
}

/** Stop sell (TIF gtc) for the full broker-held qty; replaces a resting stop only after its cancel is confirmed. */
export async function placeProtectiveStop(
  client: ExecutionBroker,
  positionId: string,
  stopPrice: string,
  opts: { policyVersion?: number } = {},
  depsIn?: Partial<ExecDeps>,
): Promise<SubmitResult> {
  const d = deps(depsIn);
  const pos = await d.store.getPosition(positionId);
  if (!pos || pos.status !== "open") {
    return { status: "blocked", clientOrderId: null, error: `position ${positionId} is not open` };
  }
  if (pos.stopOrderId) {
    const r = await cancelAndConfirm(client, pos.stopOrderId, d.sleep);
    if (r.outcome === "filled") {
      await reconcile(client, d);
      return { status: "blocked", clientOrderId: null, error: "existing stop already filled" };
    }
    if (r.outcome === "unconfirmed") {
      await d.store.raiseIncident({
        severity: "high",
        kind: "stop_cancel_unconfirmed",
        message: `Could not confirm cancel of stop ${pos.stopOrderId} for ${pos.symbol}; new stop not placed`,
        detail: { positionId, stopOrderId: pos.stopOrderId },
      });
      return { status: "blocked", clientOrderId: null, error: "existing stop cancel unconfirmed" };
    }
    await d.store.updatePosition(pos.id, { stopOrderId: null });
  }
  const held = sellableQty(undefined, heldQty(await client.getPositions(), pos.symbol));
  if (D(held).isZero()) return { status: "blocked", clientOrderId: null, error: `broker holds no ${pos.symbol}` };

  const seq = await d.store.nextSeq(pos.id, "stop");
  const res = await submitIntent(
    client,
    {
      purpose: "stop",
      symbol: pos.symbol,
      side: "sell",
      orderType: "stop",
      qty: held,
      stopPrice,
      positionId: pos.id,
      rationale: `Protective stop at ${stopPrice} for ${held} ${pos.symbol} (position ${pos.id})`,
    },
    sellDecision(pos, opts.policyVersion, d.now(), `protective stop for broker-held qty ${held}`),
    { positionId: pos.id, seq, timeInForce: "gtc" },
    d,
  );
  if (res.status === "acknowledged" && res.order) await d.store.updatePosition(pos.id, { stopOrderId: res.order.id });
  return res;
}

export interface ExitResult {
  status: "submitted" | "stop_filled" | "stop_cancel_unconfirmed" | "flat" | "noop" | "failed" | "unknown" | "blocked";
  submit?: SubmitResult;
  error?: string;
}

/**
 * Exit: cancel+confirm our open orders in the symbol (unfilled entries, the resting stop, any earlier exit),
 * then sell min(requested, held). If the stop filled meanwhile the position is already exiting; if a sell's
 * cancel cannot be confirmed no second sell is sent.
 */
export async function exitPosition(
  client: ExecutionBroker,
  positionId: string,
  reason: ExitReason,
  opts: { type: "market" | "limit"; limitPrice?: string; qty?: string; policyVersion?: number; note?: string },
  depsIn?: Partial<ExecDeps>,
): Promise<ExitResult> {
  const d = deps(depsIn);
  if (opts.type === "limit" && !opts.limitPrice) return { status: "blocked", error: "limit exit requires limitPrice" };
  const pos = await d.store.getPosition(positionId);
  if (!pos || pos.status === "closed" || pos.status === "cancelled") return { status: "noop" };

  const open = (await client.listOrders({ status: "open", limit: 500 })).filter((o) => o.symbol === pos.symbol);
  const toCancel = new Map<string, "buy" | "sell">();
  for (const o of open) if (o.clientOrderId.startsWith("al-")) toCancel.set(o.id, o.side);
  if (pos.stopOrderId) toCancel.set(pos.stopOrderId, "sell");

  let stopCancelled = false;
  for (const [orderId, side] of toCancel) {
    const r = await cancelAndConfirm(client, orderId, d.sleep);
    if (side === "sell" && r.outcome === "filled" && orderId === pos.stopOrderId) {
      await reconcile(client, d);
      return { status: "stop_filled" };
    }
    if (r.outcome === "unconfirmed") {
      await d.store.raiseIncident({
        severity: side === "sell" ? "high" : "medium",
        kind: side === "sell" ? "sell_cancel_unconfirmed" : "entry_cancel_unconfirmed",
        message: `Could not confirm cancel of ${side} order ${orderId} for ${pos.symbol}${side === "sell" ? "; exit not sent" : ""}`,
        detail: { positionId, orderId, reason },
      });
      if (side === "sell") return { status: "stop_cancel_unconfirmed", error: `cancel of ${orderId} unconfirmed` };
    }
    if (orderId === pos.stopOrderId) stopCancelled = true;
  }
  if (stopCancelled) await d.store.updatePosition(pos.id, { stopOrderId: null });

  const held = heldQty(await client.getPositions(), pos.symbol);
  const qty = sellableQty(opts.qty, held);
  if (D(qty).isZero()) {
    await reconcile(client, d);
    return { status: "flat" };
  }
  const full = D(qty).eq(D(held));
  await d.store.tx(async (s) => {
    const cur = await s.getPosition(pos.id, true);
    if (!cur) return;
    const status: PositionStatus = full && (cur.status === "open" || cur.status === "opening") ? "closing" : cur.status;
    await s.updatePosition(pos.id, { status, exitReason: reason });
  });

  const seq = await d.store.nextSeq(pos.id, "exit");
  const submit = await submitIntent(
    client,
    {
      purpose: "exit",
      symbol: pos.symbol,
      side: "sell",
      orderType: opts.type,
      qty,
      limitPrice: opts.limitPrice,
      positionId: pos.id,
      exitReason: reason,
      rationale: `Exit (${reason}) ${qty} of ${held} ${pos.symbol} held (position ${pos.id})${opts.note?.trim() ? `: ${opts.note.trim()}` : ""}`,
    },
    sellDecision(pos, opts.policyVersion, d.now(), `exit ${reason}: qty ${qty} <= broker-held ${held}`),
    { positionId: pos.id, seq, timeInForce: "day" },
    d,
  );
  if ((submit.status === "failed" || submit.status === "blocked") && stopCancelled) {
    await d.store.raiseIncident({
      severity: "critical",
      kind: "unprotected_position",
      message: `Stop for ${pos.symbol} was cancelled but the exit sell ${submit.status}: ${submit.error ?? ""}`,
      detail: { positionId, reason, clientOrderId: submit.clientOrderId },
    });
  }
  return { status: submit.status === "acknowledged" ? "submitted" : submit.status, submit, error: submit.error };
}

// ---------- reconciliation ----------
export interface ReconcileSummary {
  intentsResolved: number;
  ordersSynced: number;
  fillsFetched: number;
  fillsInserted: number;
  fillsDuplicate: number;
  positionsUpdated: number;
  transitions: { positionId: string; symbol: string; from: PositionStatus; to: PositionStatus }[];
  incidents: { severity: string; kind: string; message: string }[];
}

/** Sync orders and fills from the broker, recompute positions from fills, and flag mismatches. */
export async function reconcile(
  client: ExecutionBroker,
  depsIn?: Partial<ExecDeps>,
  opts: { lookbackDays?: number } = {},
): Promise<ReconcileSummary> {
  const d = deps(depsIn);
  const { store } = d;
  const now = d.now();
  const since = new Date(now.getTime() - (opts.lookbackDays ?? 7) * 86_400_000);
  const summary: ReconcileSummary = {
    intentsResolved: 0,
    ordersSynced: 0,
    fillsFetched: 0,
    fillsInserted: 0,
    fillsDuplicate: 0,
    positionsUpdated: 0,
    transitions: [],
    incidents: [],
  };
  const incident = async (i: Parameters<ExecutionStore["raiseIncident"]>[0]) => {
    await store.raiseIncident(i);
    summary.incidents.push({ severity: i.severity, kind: i.kind, message: i.message });
  };

  // 1. Intents whose submit outcome is still unknown.
  for (const intent of await store.listUnresolvedIntents(new Date(now.getTime() - IN_FLIGHT_MS))) {
    const r = await resolveUncertain(client, intent, d);
    if (r.status !== "unknown") summary.intentsResolved++;
  }

  // 2. Orders: open + recent.
  const openOrders = await client.listOrders({ status: "open", limit: 500 });
  const recent = await client.listOrders({ status: "all", after: since.toISOString(), limit: 500 });
  const orders = new Map<string, BrokerOrder>();
  for (const o of [...recent, ...openOrders]) orders.set(o.id, o);
  for (const o of orders.values()) {
    const link = await store.upsertOrder(o);
    summary.ordersSynced++;
    if (link?.intentStatus === "failed") {
      await store.setIntentStatus(link.intentId, "acknowledged", null);
      await incident({
        severity: "high",
        kind: "order_found_for_failed_intent",
        message: `Broker has order ${o.id} (${o.clientOrderId}) for an intent marked failed; check for a duplicate`,
        detail: { orderId: o.id, clientOrderId: o.clientOrderId },
        dedupeKey: o.id,
      });
    }
  }

  // 3. Fills since the latest stored one (with overlap; the activity id dedupes).
  const latest = await store.latestFillTime();
  const after = latest ? new Date(Date.parse(latest) - 60_000).toISOString() : since.toISOString();
  const activities = await client.getFillActivities({ after });
  summary.fillsFetched = activities.length;
  const orderIds = [...new Set(activities.map((a) => a.orderId))];
  let links = await store.orderLinks(orderIds);
  const missing = orderIds.filter((id) => !links.some((l) => l.orderId === id));
  if (missing.length) {
    for (const id of missing) {
      try {
        await store.upsertOrder(await client.getOrder(id));
      } catch {
        // foreign or vanished order: its fills stay unattributed and are flagged below
      }
    }
    links = await store.orderLinks(orderIds);
  }
  const { rows, unattributed } = attributeFills(activities, links);
  const inserted = new Set(await store.insertFills(rows));
  summary.fillsInserted = inserted.size;
  summary.fillsDuplicate = rows.length - inserted.size;
  for (const a of unattributed.filter((u) => inserted.has(u.id))) {
    await incident({
      severity: "medium",
      kind: "unattributed_fill",
      message: `Fill ${a.id} (${a.side} ${a.qty} ${a.symbol}) has no ledger position`,
      detail: { activityId: a.id, orderId: a.orderId },
      dedupeKey: a.id,
    });
  }

  // 4. Recompute every active position plus any position that just received fills.
  const ids = new Set((await store.listActivePositions()).map((p) => p.id));
  for (const r of rows) if (r.positionId && inserted.has(r.activity.id)) ids.add(r.positionId);
  for (const id of ids) {
    try {
      await store.tx(async (s) => {
        const pos = await s.getPosition(id, true);
        if (!pos) return;
        const fills = await s.fillsForPosition(id);
        const young = now.getTime() - Date.parse(pos.createdAt) < IN_FLIGHT_MS;
        const live = young || entryStillLive(await s.entryIntentStates(id));
        const { patch, agg } = planPositionUpdate(pos, fills, live);
        if (agg.oversold) {
          await s.raiseIncident({
            severity: "critical",
            kind: "oversold_position",
            message: `Position ${id} ${pos.symbol}: sells exceed buys (net ${agg.qty})`,
            dedupeKey: id,
          });
          summary.incidents.push({ severity: "critical", kind: "oversold_position", message: `oversold ${pos.symbol}` });
        }
        if (Object.keys(patch).length === 0) return;
        await s.updatePosition(id, patch);
        summary.positionsUpdated++;
        if (patch.status && patch.status !== pos.status) {
          summary.transitions.push({ positionId: id, symbol: pos.symbol, from: pos.status, to: patch.status });
        }
      });
    } catch (e) {
      await incident({
        severity: "high",
        kind: "position_update_failed",
        message: `Could not update position ${id}: ${errMsg(e)}`,
        dedupeKey: id,
      });
    }
  }

  // 5. Broker positions vs the ledger.
  const brokerPositions = await client.getPositions();
  const active = await store.listActivePositions();
  for (const issue of crossCheckPositions(brokerPositions, active, openOrders)) {
    await incident({
      severity: issue.severity,
      kind: issue.kind,
      message: issue.message,
      detail: { symbol: issue.symbol },
      dedupeKey: `${issue.kind}:${issue.symbol}`,
    });
  }
  return summary;
}
