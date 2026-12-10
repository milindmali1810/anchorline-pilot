// Thin persistence layer for execution (owner: Backend). The engine talks to this interface only, so the
// order lifecycle is testable with an in-memory store. pgStore() is the real implementation (src/lib/db.ts).
import type { IntentPurpose, RiskCheck, Side } from "@/contracts/trading";
import { q, withTx } from "@/lib/db";
import type { BrokerOrder, FillActivity } from "@/broker/alpaca";
import type {
  EntryIntentState,
  IntentStatus,
  LedgerFill,
  OrderLink,
  PositionPatch,
  PositionRow,
  PositionStatus,
} from "./ledger";

export interface IntentRow {
  id: string;
  positionId: string | null;
  symbol: string;
  side: Side;
  purpose: IntentPurpose;
  clientOrderId: string;
  status: IntentStatus;
  createdAt: string;
}

export interface NewIntent {
  positionId: string | null;
  candidateId: string | null;
  symbol: string;
  side: Side;
  purpose: IntentPurpose;
  orderType: "limit" | "market" | "stop";
  qty: string;
  limitPrice: string | null;
  stopPrice: string | null;
  clientOrderId: string;
  rationale: string;
  riskChecks: RiskCheck[];
  riskPassed: boolean;
  policyVersion: number;
}

export interface NewPosition {
  symbol: string;
  rationale: string;
  candidateId: string | null;
  newsEventId: string | null;
  sourceId: string | null;
  policyVersion: number;
  deadlineAt: string | null;
}

export interface IncidentInput {
  severity: "critical" | "high" | "medium" | "low";
  kind: string;
  message: string;
  detail?: Record<string, unknown>;
  /** If set, no new incident is written while an unresolved one with the same kind + key exists. */
  dedupeKey?: string;
}

export interface ExecutionStore {
  /** Run fn in one DB transaction (nested calls reuse the outer one). */
  tx<T>(fn: (s: ExecutionStore) => Promise<T>): Promise<T>;
  getIntentByClientOrderId(clientOrderId: string): Promise<IntentRow | null>;
  /** status 'pending'. Null if the client_order_id already exists (another writer won). */
  insertIntent(i: NewIntent): Promise<IntentRow | null>;
  setIntentStatus(id: string, status: IntentStatus, error: string | null): Promise<void>;
  /** pending/submitted older than `pendingBefore`, plus every unknown. */
  listUnresolvedIntents(pendingBefore: Date): Promise<IntentRow[]>;
  nextSeq(positionId: string, purpose: IntentPurpose): Promise<number>;
  /** Any entry intent in this symbol whose broker outcome is not yet known (pending/submitted/unknown). */
  hasUnresolvedEntry(symbol: string): Promise<boolean>;
  /** Upsert the broker mirror; returns the linked intent (by client_order_id), if any. */
  upsertOrder(o: BrokerOrder): Promise<{ intentId: string; intentStatus: IntentStatus } | null>;
  orderLinks(orderIds: string[]): Promise<OrderLink[]>;
  entryIntentStates(positionId: string): Promise<EntryIntentState[]>;
  latestFillTime(): Promise<string | null>;
  /** Insert-if-absent by activity id; returns the ids actually inserted. */
  insertFills(rows: { activity: FillActivity; positionId: string | null }[]): Promise<string[]>;
  fillsForPosition(positionId: string): Promise<LedgerFill[]>;
  /** Status 'opening'. Null if the symbol already has an active (opening/open/closing) position. */
  insertPosition(p: NewPosition): Promise<PositionRow | null>;
  getPosition(id: string, forUpdate?: boolean): Promise<PositionRow | null>;
  listActivePositions(): Promise<PositionRow[]>;
  updatePosition(id: string, patch: PositionPatch): Promise<void>;
  raiseIncident(i: IncidentInput): Promise<void>;
}

// ---------- Postgres implementation ----------
type Exec = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

const ts = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
const str = (v: unknown): string | null => (v == null ? null : String(v));

const POSITION_COLS = `id, symbol, status, policy_version, qty::text as qty, entry_qty::text as entry_qty,
  entry_avg_price::text as entry_avg_price, exit_qty::text as exit_qty, exit_avg_price::text as exit_avg_price,
  realized_pnl::text as realized_pnl, exit_reason, stop_order_id, entry_session::text as entry_session,
  opened_at, closed_at, created_at`;

function toPosition(r: Record<string, unknown>): PositionRow {
  return {
    id: String(r.id),
    symbol: String(r.symbol),
    status: r.status as PositionStatus,
    policyVersion: Number(r.policy_version),
    qty: String(r.qty),
    entryQty: String(r.entry_qty),
    entryAvgPrice: str(r.entry_avg_price),
    exitQty: String(r.exit_qty),
    exitAvgPrice: str(r.exit_avg_price),
    realizedPnl: str(r.realized_pnl),
    exitReason: str(r.exit_reason),
    stopOrderId: str(r.stop_order_id),
    entrySession: str(r.entry_session),
    openedAt: ts(r.opened_at),
    closedAt: ts(r.closed_at),
    createdAt: ts(r.created_at) ?? "",
  };
}

const INTENT_COLS = "id, position_id, symbol, side, purpose, client_order_id, status, created_at";
function toIntent(r: Record<string, unknown>): IntentRow {
  return {
    id: String(r.id),
    positionId: str(r.position_id),
    symbol: String(r.symbol),
    side: r.side as Side,
    purpose: r.purpose as IntentPurpose,
    clientOrderId: String(r.client_order_id),
    status: r.status as IntentStatus,
    createdAt: ts(r.created_at) ?? "",
  };
}

const PATCH_COLUMNS: Record<keyof PositionPatch, string> = {
  status: "status",
  qty: "qty",
  entryQty: "entry_qty",
  entryAvgPrice: "entry_avg_price",
  exitQty: "exit_qty",
  exitAvgPrice: "exit_avg_price",
  realizedPnl: "realized_pnl",
  exitReason: "exit_reason",
  stopOrderId: "stop_order_id",
  entrySession: "entry_session",
  openedAt: "opened_at",
  closedAt: "closed_at",
};

function makePgStore(exec: Exec, inTx: boolean): ExecutionStore {
  const store: ExecutionStore = {
    async tx(fn) {
      if (inTx) return fn(store);
      return withTx(async (c) => fn(makePgStore(async (t, p) => (await c.query(t, p)).rows, true)));
    },

    async getIntentByClientOrderId(id) {
      const rows = await exec(`select ${INTENT_COLS} from trade_intents where client_order_id = $1`, [id]);
      return rows[0] ? toIntent(rows[0]) : null;
    },

    async insertIntent(i) {
      const rows = await exec(
        `insert into trade_intents (position_id, candidate_id, symbol, side, purpose, order_type, qty, limit_price,
           stop_price, client_order_id, rationale, risk_checks, risk_passed, policy_version, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,'pending')
         on conflict (client_order_id) do nothing
         returning ${INTENT_COLS}`,
        [
          i.positionId, i.candidateId, i.symbol, i.side, i.purpose, i.orderType, i.qty, i.limitPrice, i.stopPrice,
          i.clientOrderId, i.rationale, JSON.stringify(i.riskChecks), i.riskPassed, i.policyVersion,
        ],
      );
      return rows[0] ? toIntent(rows[0]) : null;
    },

    async setIntentStatus(id, status, error) {
      await exec(`update trade_intents set status = $2, error = $3, updated_at = now() where id = $1`, [id, status, error]);
    },

    async listUnresolvedIntents(pendingBefore) {
      const rows = await exec(
        `select ${INTENT_COLS} from trade_intents
          where (status in ('pending','submitted') and created_at < $1) or status = 'unknown'
          order by created_at`,
        [pendingBefore.toISOString()],
      );
      return rows.map(toIntent);
    },

    async hasUnresolvedEntry(symbol) {
      const rows = await exec(
        `select exists (select 1 from trade_intents where symbol = $1 and purpose = 'entry'
                          and status in ('pending','submitted','unknown')) as x`,
        [symbol],
      );
      return rows[0]?.x === true;
    },

    async nextSeq(positionId, purpose) {
      const rows = await exec(
        `select count(*)::int as n from trade_intents where position_id = $1 and purpose = $2`,
        [positionId, purpose],
      );
      return Number(rows[0]?.n ?? 0) + 1;
    },

    async upsertOrder(o) {
      await exec(
        `insert into orders (id, client_order_id, intent_id, symbol, side, type, time_in_force, qty, limit_price,
           stop_price, status, filled_qty, filled_avg_price, submitted_at, broker_updated_at, raw, synced_at)
         values ($1,$2,(select id from trade_intents where client_order_id = $2),$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,now())
         on conflict (id) do update set status = excluded.status, filled_qty = excluded.filled_qty,
           filled_avg_price = excluded.filled_avg_price, broker_updated_at = excluded.broker_updated_at,
           raw = excluded.raw, synced_at = now(), intent_id = coalesce(orders.intent_id, excluded.intent_id)`,
        [
          o.id, o.clientOrderId, o.symbol, o.side, o.type, o.timeInForce, o.qty, o.limitPrice, o.stopPrice, o.status,
          o.filledQty, o.filledAvgPrice, o.submittedAt, o.updatedAt, JSON.stringify(o.raw),
        ],
      );
      const rows = await exec(`select id, status from trade_intents where client_order_id = $1`, [o.clientOrderId]);
      return rows[0] ? { intentId: String(rows[0].id), intentStatus: rows[0].status as IntentStatus } : null;
    },

    async orderLinks(orderIds) {
      if (orderIds.length === 0) return [];
      const rows = await exec(
        `select o.id as order_id, o.client_order_id, ti.position_id, ti.purpose
           from orders o left join trade_intents ti on ti.client_order_id = o.client_order_id
          where o.id = any($1::text[])`,
        [orderIds],
      );
      return rows.map((r) => ({
        orderId: String(r.order_id),
        clientOrderId: String(r.client_order_id),
        positionId: str(r.position_id),
        purpose: (r.purpose ?? null) as IntentPurpose | null,
      }));
    },

    async entryIntentStates(positionId) {
      const rows = await exec(
        `select ti.status as intent_status, o.status as order_status
           from trade_intents ti left join orders o on o.client_order_id = ti.client_order_id
          where ti.position_id = $1 and ti.purpose = 'entry'`,
        [positionId],
      );
      return rows.map((r) => ({ intentStatus: r.intent_status as IntentStatus, orderStatus: str(r.order_status) }));
    },

    async latestFillTime() {
      const rows = await exec(`select max(transaction_time) as t from fills`);
      return ts(rows[0]?.t);
    },

    async insertFills(rows) {
      const inserted: string[] = [];
      for (const { activity: a, positionId } of rows) {
        const r = await exec(
          `insert into fills (id, order_id, symbol, side, qty, price, transaction_time, fill_type, position_id, raw)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
           on conflict (id) do nothing returning id`,
          [a.id, a.orderId, a.symbol, a.side, a.qty, a.price, a.transactionTime, a.type, positionId, JSON.stringify(a.raw)],
        );
        if (r[0]) inserted.push(a.id);
      }
      return inserted;
    },

    async fillsForPosition(positionId) {
      const rows = await exec(
        `select f.id, f.side, f.qty::text as qty, f.price::text as price, f.transaction_time, ti.purpose
           from fills f
           left join orders o on o.id = f.order_id
           left join trade_intents ti on ti.client_order_id = o.client_order_id
          where f.position_id = $1`,
        [positionId],
      );
      return rows.map((r) => ({
        id: String(r.id),
        side: r.side as Side,
        qty: String(r.qty),
        price: String(r.price),
        transactionTime: ts(r.transaction_time) ?? "",
        purpose: (r.purpose ?? null) as IntentPurpose | null,
      }));
    },

    async insertPosition(p) {
      const rows = await exec(
        `insert into positions (symbol, status, candidate_id, news_event_id, source_id, rationale, policy_version, deadline_at)
         values ($1,'opening',$2,$3,$4,$5,$6,$7)
         on conflict do nothing
         returning ${POSITION_COLS}`,
        [p.symbol, p.candidateId, p.newsEventId, p.sourceId, p.rationale, p.policyVersion, p.deadlineAt],
      );
      return rows[0] ? toPosition(rows[0]) : null;
    },

    async getPosition(id, forUpdate = false) {
      const rows = await exec(`select ${POSITION_COLS} from positions where id = $1${forUpdate ? " for update" : ""}`, [id]);
      return rows[0] ? toPosition(rows[0]) : null;
    },

    async listActivePositions() {
      const rows = await exec(
        `select ${POSITION_COLS} from positions where status in ('opening','open','closing') order by created_at`,
      );
      return rows.map(toPosition);
    },

    async updatePosition(id, patch) {
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [k, v] of Object.entries(patch)) {
        const col = PATCH_COLUMNS[k as keyof PositionPatch];
        if (!col) throw new Error(`unknown position field ${k}`);
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      }
      if (sets.length === 0) return;
      await exec(`update positions set ${sets.join(", ")} where id = $1`, params);
    },

    async raiseIncident(i) {
      const detail = { ...(i.detail ?? {}), ...(i.dedupeKey ? { dedupeKey: i.dedupeKey } : {}) };
      if (i.dedupeKey) {
        await exec(
          `insert into incidents (severity, kind, message, detail)
           select $1, $2, $3, $4::jsonb
            where not exists (select 1 from incidents where kind = $2 and resolved_at is null and detail->>'dedupeKey' = $5)`,
          [i.severity, i.kind, i.message, JSON.stringify(detail), i.dedupeKey],
        );
      } else {
        await exec(`insert into incidents (severity, kind, message, detail) values ($1,$2,$3,$4::jsonb)`, [
          i.severity, i.kind, i.message, JSON.stringify(detail),
        ]);
      }
    },
  };
  return store;
}

/** The production store over DATABASE_URL. */
export function pgStore(): ExecutionStore {
  return makePgStore((text, params) => q(text, params ?? []), false);
}
