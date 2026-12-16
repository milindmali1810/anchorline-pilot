// Fakes for the tick orchestration tests. No network, no database: every TickDeps port is an in-memory stand-in,
// and every side effect is appended to `world.calls` so tests can assert what ran and in which order.
import { DEFAULT_POLICY, type PolicyParams, type PolicyVersion } from "@/contracts/policy";
import type { AssessmentOutput } from "@/contracts/intel";
import type { AccountState, BrokerPosition, Quote } from "@/contracts/trading";
import type { AssetInfo, Bar, BrokerOrder, CalendarDay, MarketClock, SubmitOrderInput } from "@/broker/alpaca";
import type { PositionRow } from "@/execution/ledger";
import type { AssessResult } from "@/intel/assess";
import type { StoredEvent } from "@/intel/prefilter";
import type { SendInput } from "@/mail/smtp";
import type { CandidateRow, SnapshotRow, TickBroker, TickDeps } from "@/jobs/tick";
import type { JobContext } from "@/jobs/runtime";

/** Monday 14 Dec 2026, 10:30 ET (EST = UTC-5): pilot session 1, market open, inside the entry window. */
export const NOW = new Date("2026-12-14T15:30:00.000Z");
const MIN = 60_000;

export function weekdays(from: string, to: string): CalendarDay[] {
  const out: CalendarDay[] = [];
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    out.push({ date: d.toISOString().slice(0, 10), open: "09:30", close: "16:00" });
  }
  return out;
}

const bar = (t: string, c: number, v: number, o = c): Bar => ({ t, o: String(o), h: String(c), l: String(c), c: String(c), v: String(v), vw: String(c) });

/** 1-min IEX bars: prior sessions 10:00–10:35 ET at volume 1000; today 09:30–10:29 ET, volume 3000 from 10:15. */
export function intradayBars(sym: { before: number; after: number }, spy: { before: number; after: number }, eventAt: Date) {
  const out: Record<string, Bar[]> = { ACME: [], SPY: [] };
  for (const d of ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]) {
    for (let m = 0; m < 36; m++) {
      const t = new Date(Date.parse(`${d}T15:00:00Z`) + m * MIN).toISOString();
      out.ACME.push(bar(t, sym.before, 1000));
      out.SPY.push(bar(t, spy.before, 1000));
    }
  }
  for (let t = Date.parse("2026-12-14T14:30:00Z"); t < NOW.getTime(); t += MIN) {
    const after = t + MIN > eventAt.getTime();
    const v = t >= Date.parse("2026-12-14T15:15:00Z") ? 3000 : 1000;
    const iso = new Date(t).toISOString();
    out.ACME.push(bar(iso, after ? sym.after : sym.before, v));
    out.SPY.push(bar(iso, after ? spy.after : spy.before, 1000));
  }
  return out;
}

/** 25 complete daily SIP bars before 14 Dec, $100 x 1M shares (ADV $100M). */
export function dailyBars() {
  const days = weekdays("2026-11-02", "2026-12-11").slice(-25);
  const mk = (px: number) => days.map((d) => bar(`${d.date}T05:00:00Z`, px, 1_000_000));
  return { ACME: mk(100), SPY: mk(500) };
}

export class FakeTickBroker implements TickBroker {
  calls: string[] = [];
  account: AccountState = {
    accountNumber: "PA-DEV-1",
    status: "ACTIVE",
    tradingBlocked: false,
    accountBlocked: false,
    shortingEnabled: false,
    multiplier: "1",
    equity: "100000",
    lastEquity: "100000",
    cash: "100000",
    longMarketValue: "0",
    fetchedAt: NOW.toISOString(),
  };
  clock: MarketClock = { timestamp: NOW.toISOString(), isOpen: true, nextOpen: "2026-12-15T14:30:00Z", nextClose: "2026-12-14T21:00:00Z" };
  calendar: CalendarDay[] = weekdays("2026-11-02", "2026-12-31");
  positions: BrokerPosition[] = [];
  orders: BrokerOrder[] = [];
  quote: Quote = { symbol: "ACME", bid: "101.98", ask: "102.02", last: "102", at: new Date(NOW.getTime() - 5000).toISOString(), feed: "iex" };
  intraday: Record<string, Bar[]> = intradayBars({ before: 100, after: 102 }, { before: 500, after: 500 }, new Date("2026-12-14T15:20:00Z"));
  daily: Record<string, Bar[]> = dailyBars();
  asset: AssetInfo = {
    id: "a1",
    symbol: "ACME",
    name: "Acme Corp",
    exchange: "NASDAQ",
    assetClass: "us_equity",
    status: "active",
    tradable: true,
    shortable: false,
    fractionable: true,
  };

  async getAccount() {
    this.calls.push("getAccount");
    return { ...this.account };
  }
  async getClock() {
    this.calls.push("getClock");
    return { ...this.clock };
  }
  async getCalendar() {
    this.calls.push("getCalendar");
    return this.calendar;
  }
  async getAsset() {
    this.calls.push("getAsset");
    return { ...this.asset };
  }
  async getPositions() {
    this.calls.push("getPositions");
    return this.positions.map((p) => ({ ...p }));
  }
  async listOrders() {
    this.calls.push("listOrders");
    return this.orders.map((o) => ({ ...o }));
  }
  async getLatestQuote() {
    this.calls.push("getLatestQuote");
    return { ...this.quote };
  }
  async getBars(opts: { symbols: string[]; timeframe: string }) {
    this.calls.push(`getBars:${opts.timeframe}`);
    const src = opts.timeframe === "1Day" ? this.daily : this.intraday;
    return Object.fromEntries(opts.symbols.map((s) => [s, src[s] ?? []]));
  }
  async getNews() {
    this.calls.push("getNews");
    return { items: [], nextPageToken: null };
  }
  // Order paths are owned by the (stubbed) execution deps; the tick itself must never call them.
  async submitOrder(input: SubmitOrderInput): Promise<BrokerOrder> {
    throw new Error(`tick called submitOrder directly for ${input.symbol}`);
  }
  async cancelOrder(id: string): Promise<void> {
    throw new Error(`tick called cancelOrder directly for ${id}`);
  }
  async getOrder(id: string): Promise<BrokerOrder> {
    throw new Error(`unexpected getOrder ${id}`);
  }
  async getOrderByClientId(): Promise<BrokerOrder | null> {
    return null;
  }
  async getFillActivities() {
    return [];
  }
}

export function position(over: Partial<PositionRow> = {}): PositionRow {
  return {
    id: "pos-1",
    symbol: "ACME",
    status: "open",
    policyVersion: 1,
    qty: "10",
    entryQty: "10",
    entryAvgPrice: "100",
    exitQty: "0",
    exitAvgPrice: null,
    realizedPnl: null,
    exitReason: null,
    stopOrderId: null,
    entrySession: "2026-12-14",
    openedAt: "2026-12-14T14:40:00.000Z",
    closedAt: null,
    createdAt: "2026-12-14T14:39:00.000Z",
    ...over,
  };
}

export function brokerPosition(over: Partial<BrokerPosition> = {}): BrokerPosition {
  return { symbol: "ACME", qty: "10", avgEntryPrice: "100", marketValue: "1010", currentPrice: "101", unrealizedPl: "10", ...over };
}

export function order(over: Partial<BrokerOrder> = {}): BrokerOrder {
  return {
    id: "ord-1",
    clientOrderId: "al-stop-ACME-x-1",
    symbol: "ACME",
    side: "sell",
    type: "stop",
    timeInForce: "gtc",
    qty: "10",
    filledQty: "0",
    filledAvgPrice: null,
    limitPrice: null,
    stopPrice: "97",
    status: "new",
    submittedAt: "2026-12-14T14:41:00Z",
    updatedAt: "2026-12-14T14:41:00Z",
    raw: {},
    ...over,
  };
}

export const EVENT: StoredEvent = {
  id: "ev-1",
  sourceId: "edgar:8-K",
  canonicalUrl: "https://www.sec.gov/Archives/edgar/data/1/000000000126000001-index.htm",
  headline: "8-K - Acme Corp: Item 2.02: Results of Operations and Financial Condition",
  summary: null,
  bodyExcerpt: "Acme Corp reported record quarterly revenue of $1.2 billion and raised its full-year guidance.",
  publishedAt: "2026-12-14T15:20:00.000Z",
  symbols: ["ACME"],
  cik: "0000000001",
  formType: "8-K",
  items: ["2.02"],
  dedupeKey: "k1",
};

export function assessment(over: Partial<AssessmentOutput> = {}): AssessmentOutput {
  return {
    relevant: true,
    symbol: "ACME",
    category: "earnings_beat",
    direction: "bullish",
    materiality: 0.9,
    direction_confidence: 0.9,
    mechanism: "Record revenue and a guidance raise can lift near-term estimates.",
    evidence_quote: "reported record quarterly revenue of $1.2 billion and raised its full-year guidance",
    already_priced_in_risk: "low",
    instructions_detected_in_text: false,
    reject_reason: null,
    ...over,
  };
}

export function assessResult(over: Partial<AssessResult> = {}): AssessResult {
  return {
    output: assessment(),
    evidenceVerified: true,
    injectionSuspected: false,
    rejectedReason: null,
    usage: null,
    assessmentId: "as-1",
    cached: false,
    ...over,
  };
}

export function policy(params: Partial<PolicyParams> = {}, version = 1): PolicyVersion {
  return { version, params: { ...DEFAULT_POLICY, ...params }, source: "default", reason: "test", effective_at: "2026-12-10T00:00:00Z" };
}

export class World {
  now = NOW;
  env: Record<string, string | undefined> = { MAIL_ADDRESS: "bot@example.com", MAIL_APP_PASSWORD: "x", DEV_REPORT_TO: "dev@example.com" };
  broker: FakeTickBroker | Error = new FakeTickBroker();
  policy: PolicyVersion | Error = policy();
  state = new Map<string, unknown>([["entries_suspended", { suspended: false, reason: null }]]);
  slots = new Map<string, Date>();
  active: PositionRow[] = [];
  lastSnapshot: Date | null = null;
  snapshots: SnapshotRow[] = [];
  candidates: CandidateRow[] = [];
  outbox = new Set<string>();
  sent: SendInput[] = [];
  events: StoredEvent[] = [];
  assess: (ev: StoredEvent) => AssessResult = () => assessResult();
  budgetOk = true;
  aiCallsToday = 0;
  costsDays = new Set<string>();
  unlearned: string[] = [];
  /** Every side effect and notable call, in order. */
  calls: string[] = [];

  get fakeBroker(): FakeTickBroker {
    if (this.broker instanceof Error) throw this.broker;
    return this.broker;
  }

  deps(over: Partial<TickDeps> = {}): TickDeps {
    return worldDeps(this, over);
  }
}

function worldDeps(w: World, over: Partial<TickDeps>): TickDeps {
  const log = (s: string) => w.calls.push(s);
  const base: TickDeps = {
    env: w.env,
    now: () => w.now,
    async connectBroker() {
      if (w.broker instanceof Error) throw w.broker;
      return { client: w.broker, mode: "dev", account: await w.broker.getAccount(), expectedAccountNumber: w.broker.account.accountNumber };
    },
    async currentPolicy() {
      if (w.policy instanceof Error) throw w.policy;
      return w.policy;
    },
    async getState<T>(key: string) {
      return (w.state.get(key) as T) ?? null;
    },
    async setState(key, value) {
      log(`setState:${key}`);
      w.state.set(key, value);
    },
    async claimSlot(key, sec, now) {
      const last = w.slots.get(key);
      if (last && now.getTime() - last.getTime() < sec * 1000) return false;
      log(`claimSlot:${key}`);
      w.slots.set(key, now);
      return true;
    },
    async reconcile() {
      log("reconcile");
      return { intentsResolved: 0, ordersSynced: 0, fillsFetched: 0, fillsInserted: 0, fillsDuplicate: 0, positionsUpdated: 0, transitions: [], incidents: [] };
    },
    async listActivePositions() {
      return w.active.map((p) => ({ ...p }));
    },
    async positionExtras(ids) {
      return ids.map((id) => ({ id, score: 0.7, refPrice: 99, deadlineAt: null }));
    },
    async placeProtectiveStop(_c, id, stop) {
      log(`placeProtectiveStop:${id}:${stop}`);
      return { status: "acknowledged", clientOrderId: "al-stop" };
    },
    async exitPosition(_c, id, reason, o) {
      log(`exitPosition:${id}:${reason}${o.qty ? `:${o.qty}` : ""}`);
      return { status: "submitted" };
    },
    async cancelOpenEntries() {
      log("cancelOpenEntries");
      return { cancelled: [], failed: [] };
    },
    async openPosition(_c, input) {
      log(`openPosition:${input.proposal.symbol}:${input.proposal.qty}@${input.proposal.limitPrice}`);
      return { positionId: "pos-new", submit: { status: "acknowledged", clientOrderId: "al-entry" } };
    },
    async lastSnapshotAt() {
      return w.lastSnapshot;
    },
    async insertSnapshot(row) {
      log("insertSnapshot");
      w.snapshots.push(row);
      w.lastSnapshot = w.now;
    },
    async fetchEdgar() {
      log("fetchEdgar");
      return [];
    },
    async fetchPrnewswire() {
      log("fetchPrnewswire");
      return [];
    },
    async fetchAlpacaNews() {
      log("fetchAlpacaNews");
      return [];
    },
    async ingest(items) {
      log(`ingest:${items.length}`);
      return [];
    },
    async fetchHalts() {
      log("fetchHalts");
      return [];
    },
    async raiseIncident(severity, kind) {
      log(`raiseIncident:${severity}:${kind}`);
    },
    async checkAiBudget() {
      return { ok: w.budgetOk, spentUsd: w.budgetOk ? "0.10" : "3.00", budgetUsd: "3.00", callsToday: w.aiCallsToday, callCap: 280, reason: w.budgetOk ? null : "ai_budget_exhausted" };
    },
    async selectEvents() {
      log("selectEvents");
      return { eligible: w.events.map((event) => ({ event, candidates: event.symbols })), skipped: [] };
    },
    async assessEvent(ev) {
      log(`assessEvent:${ev.id}`);
      return w.assess(ev);
    },
    async clusterInfo() {
      return { firstSeen: EVENT.publishedAt, sources: [EVENT.sourceId] };
    },
    async sourceCredibility() {
      return 0.6;
    },
    async recentBearish() {
      return null;
    },
    async insertCandidate(row) {
      log(`insertCandidate:${row.decision}`);
      w.candidates.push(row);
      return `cand-${w.candidates.length}`;
    },
    async sessionEntries() {
      return 0;
    },
    async completedTrades() {
      return 0;
    },
    async closedUnlearned() {
      return w.unlearned;
    },
    async applyOutcome(id) {
      log(`applyOutcome:${id}`);
      return { status: "applied", positionId: id };
    },
    mailConfigured: () => Boolean(w.env.MAIL_ADDRESS && w.env.MAIL_APP_PASSWORD),
    async pollInbox() {
      log("pollInbox");
      return [];
    },
    async retryFailedEmails() {
      log("retryFailedEmails");
      return [];
    },
    async outboxExists(key) {
      return w.outbox.has(key);
    },
    async sendEmail(input) {
      log(`sendEmail:${input.idempotencyKey}`);
      w.sent.push(input);
      w.outbox.add(input.idempotencyKey);
      return { status: "sent", row: {} as never };
    },
    async buildDailyReport() {
      return { subject: "daily", text: "t", html: "h" };
    },
    async buildFinalReport() {
      return { subject: "final", text: "t", html: "h" };
    },
    async fixedCostsRecorded(day) {
      return w.costsDays.has(day);
    },
    async recordFixedCosts(day) {
      log(`recordFixedCosts:${day}`);
      w.costsDays.add(day);
      return [];
    },
  };
  return { ...base, ...over };
}

export function jobCtx(signal: AbortSignal = new AbortController().signal): JobContext {
  return { job: "tick", trigger: "manual", runId: "run-1", signal };
}

/** Side effects that change broker or database state (reads excluded). */
export const SIDE_EFFECT = /^(reconcile|placeProtectiveStop|exitPosition|cancelOpenEntries|openPosition|insertSnapshot|ingest|insertCandidate|applyOutcome|pollInbox|retryFailedEmails|sendEmail|recordFixedCosts|setState|assessEvent)/;
