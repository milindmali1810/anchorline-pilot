// The per-minute tick (owner: Director). Wires every module into one unattended run.
// Order: context → reconcile → protective stops → monitor/exits → snapshot → news → entries → learning → mail → report.
// Each phase has its own try/catch, so a failure in one never blocks the risk-reducing phases that follow.
// AI proposes, deterministic code decides: an LLM assessment reaches the broker only via scoreCandidate →
// sizePosition → risk.evaluate → openPosition. Every broker/DB side effect first checks the abort signal and the
// time budget. All I/O goes through TickDeps so the orchestration is tested with fakes (tests/jobs).
import { DEFAULT_POLICY, IMMUTABLE, type PolicyParams, type PolicyVersion } from "@/contracts/policy";
import type { NewsItem } from "@/contracts/intel";
import type { AccountState, BrokerPosition, ExitReason, OpenOrderExposure, OrderProposal } from "@/contracts/trading";
import type { AlpacaClient, Bar, BrokerOrder, CalendarDay, MarketClock } from "@/broker/alpaca";
import type { ExitResult, OpenPositionInput, ReconcileSummary, SubmitResult } from "@/execution/engine";
import type { PositionRow } from "@/execution/ledger";
import { effectiveDeadline, evaluate, holdingDeadline, monitor, pilotFlatUtc, type MonitorAction, type RiskContext } from "@/risk/engine";
import { ALLOWED_EXCHANGES, FINAL_SESSION_ENTRY_CUTOFF_ET, MAX_SPREAD_BPS, conservative, iexSpreadWaived } from "@/risk/limits";
import { effectiveThreshold, exitSignal, plannerStatus, scoreCandidate, sizePosition, type CandidateInputs, type ExitSignal } from "@/strategy";
import { SWING_MIN_SCORE } from "@/strategy/params";
import type { AssessResult } from "@/intel/assess";
import { isAnalystHeadline, type Selection, type StoredEvent } from "@/intel/prefilter";
import type { BudgetCheck } from "@/intel/usage";
import type { TradeHalt } from "@/news/halts";
import type { IngestResult } from "@/news/ingest";
import type { ApplyResult } from "@/learning/credibility";
import { dailyReportKey, finalReportKey, type SendInput, type SendResult } from "@/mail/smtp";
import { D, Decimal } from "@/lib/money";
import { ET, IST, dateIn, hhmmIn } from "@/lib/time";
import { redact, type JobContext } from "./runtime";
import { CredentialsMissingError, isProduction, type BrokerMode, type Env } from "./env";
import * as M from "./market";

// ---------- ports ----------

export type TickBroker = Pick<
  AlpacaClient,
  | "getAccount"
  | "getClock"
  | "getCalendar"
  | "getAsset"
  | "getPositions"
  | "listOrders"
  | "getLatestQuote"
  | "getBars"
  | "getNews"
  | "submitOrder"
  | "getOrderByClientId"
  | "getOrder"
  | "cancelOrder"
  | "getFillActivities"
>;

export interface TickBrokerSession {
  client: TickBroker;
  mode: BrokerMode;
  account: AccountState;
  expectedAccountNumber: string;
}

export interface PositionExtra {
  id: string;
  score: number | null; // candidate score at entry
  refPrice: number | null; // event-reference price recorded with the candidate
  deadlineAt: string | null;
}

export interface CandidateRow {
  assessmentId: string;
  symbol: string;
  factors: unknown;
  score: number;
  threshold: number;
  decision: "trade" | "reject";
  rejectReason: string | null;
  policyVersion: number;
  market: unknown;
}

export interface SnapshotRow {
  equity: string;
  cash: string;
  longMarketValue: string;
  lastEquity: string | null;
  openPositions: number;
  raw: unknown;
}

export interface TickDeps {
  env: Env;
  now(): Date;
  connectBroker(): Promise<TickBrokerSession>;
  // policy + state
  currentPolicy(): Promise<PolicyVersion>;
  getState<T>(key: string): Promise<T | null>;
  setState(key: string, value: unknown): Promise<void>;
  /** Atomically claim a rate-limit slot: true only if the last claim is ≥ minIntervalSec old. */
  claimSlot(key: string, minIntervalSec: number, now: Date): Promise<boolean>;
  // execution
  reconcile(client: TickBroker): Promise<ReconcileSummary>;
  listActivePositions(): Promise<PositionRow[]>;
  positionExtras(ids: string[]): Promise<PositionExtra[]>;
  placeProtectiveStop(client: TickBroker, positionId: string, stopPrice: string, opts: { policyVersion?: number }): Promise<SubmitResult>;
  exitPosition(
    client: TickBroker,
    positionId: string,
    reason: ExitReason,
    opts: { type: "market" | "limit"; qty?: string; policyVersion?: number; note?: string },
  ): Promise<ExitResult>;
  cancelOpenEntries(client: TickBroker, filter: { submittedBefore?: Date }): Promise<{ cancelled: string[]; failed: { orderId: string; error: string }[] }>;
  openPosition(client: TickBroker, input: OpenPositionInput): Promise<{ positionId: string | null; submit: SubmitResult }>;
  // snapshots
  lastSnapshotAt(): Promise<Date | null>;
  insertSnapshot(row: SnapshotRow): Promise<void>;
  // news
  fetchEdgar(since: Date, now: Date): Promise<NewsItem[]>;
  fetchPrnewswire(since: Date): Promise<NewsItem[]>;
  fetchAlpacaNews(client: TickBroker, since: Date, now: Date): Promise<NewsItem[]>;
  ingest(items: NewsItem[]): Promise<IngestResult[]>;
  fetchHalts(now: Date): Promise<TradeHalt[]>;
  // intel + candidates
  checkAiBudget(now: Date): Promise<BudgetCheck>;
  /** Record an incident unless one of the same kind was recorded in the last hour (no flooding). */
  raiseIncident(severity: "critical" | "high" | "medium" | "low", kind: string, message: string, detail: unknown): Promise<void>;
  selectEvents(now: Date): Promise<Selection>;
  assessEvent(ev: StoredEvent, opts: { now: Date; candidates: string[] }): Promise<AssessResult>;
  clusterInfo(dedupeKey: string): Promise<{ firstSeen: string; sources: string[] }>;
  sourceCredibility(sourceId: string): Promise<number | null>;
  /** Highest p_bearish of a bearish assessment for the symbol since `since`, or null. */
  recentBearish(symbol: string, since: Date): Promise<number | null>;
  insertCandidate(row: CandidateRow): Promise<string>;
  sessionEntries(sinceUtc: Date): Promise<number>;
  completedTrades(): Promise<number>;
  // learning
  closedUnlearned(): Promise<string[]>;
  applyOutcome(positionId: string): Promise<ApplyResult>;
  // mail + report
  mailConfigured(): boolean;
  pollInbox(): Promise<{ status: string }[]>;
  retryFailedEmails(): Promise<SendResult[]>;
  outboxExists(key: string): Promise<boolean>;
  sendEmail(input: SendInput): Promise<SendResult>;
  buildDailyReport(asOf: Date): Promise<{ subject: string; text: string; html: string }>;
  buildFinalReport(asOf: Date): Promise<{ subject: string; text: string; html: string }>;
  fixedCostsRecorded(day: string): Promise<boolean>;
  recordFixedCosts(day: string): Promise<unknown>;
}

// ---------- options, results ----------

export interface TickOptions {
  /** New work (news, entries, learning, mail, report) stops once the run is this old. */
  budgetMs: number;
  /** Risk-reducing side effects (stops, exits) may continue until this age. Below the 210 s job timeout. */
  riskBudgetMs: number;
  maxAssessPerTick: number;
  /** Dev dry runs only: let the entry pipeline run on non-pilot sessions (risk still rejects with pilot_window). */
  entriesOutsidePilot: boolean;
  /** The 'report' job ignores report_time_ist outside production so it can be triggered for testing. */
  reportIgnoresTime: boolean;
}

export const DEFAULT_TICK_OPTIONS: TickOptions = {
  budgetMs: 150_000,
  riskBudgetMs: 190_000,
  maxAssessPerTick: 3,
  entriesOutsidePilot: false,
  reportIgnoresTime: false,
};

/** Interval gates (seconds). 110 s ≈ "every 2 minutes" with tolerance for scheduler jitter on a 60 s tick. */
export const NEWS_INTERVAL_S = 110;
export const MAIL_INTERVAL_S = 110;
export const SNAPSHOT_INTERVAL_MS = 5 * 60_000;
/** Entry limit orders unfilled after this long are cancelled (STRATEGY §4: "cancel the unfilled remainder"). */
export const ENTRY_ORDER_TTL_MS = 120_000;
export const NEWS_FIRST_LOOKBACK_MS = 18 * 3_600_000;
export const NEWS_OVERLAP_MS = 5 * 60_000;
/** Time an entry assessment needs left in the budget before it starts. */
const ENTRY_RESERVE_MS = 45_000;

export type PhaseName =
  | "context"
  | "reconcile"
  | "stops"
  | "exits"
  | "snapshot"
  | "news"
  | "entries"
  | "learning"
  | "mail"
  | "report";

export interface PhaseResult {
  status: "ok" | "skipped" | "error";
  detail?: string;
  [k: string]: unknown;
}

export interface TickSummary {
  at: string;
  mode: BrokerMode | null;
  marketOpen: boolean | null;
  policyVersion: number | null;
  phases: Partial<Record<PhaseName, PhaseResult>>;
  stopped?: string;
}

interface TickState {
  now: Date;
  policy: PolicyVersion | null;
  /** policy.params, or DEFAULT_POLICY for risk-reducing logic when no valid policy could be loaded. */
  params: PolicyParams;
  entriesSuspended: boolean;
  broker: TickBrokerSession | null;
  brokerSkip: string | null;
  clock: MarketClock | null;
  calendar: CalendarDay[] | null;
  session: M.SessionInfo | null;
  account: AccountState | null;
  brokerPositions: BrokerPosition[] | null;
  haltedSymbols: string[] | null;
}

interface Run {
  deps: TickDeps;
  ctx: JobContext;
  opts: TickOptions;
  st: TickState;
  sum: TickSummary;
  canAct(kind: "risk" | "new", reserveMs?: number): boolean;
}

const msg = (e: unknown) => redact(e instanceof Error ? e.message : String(e)).slice(0, 300);
/** Gemini (Google) refused the call because a quota/rate limit was reached. Google's message names the limit. */
const isAiRateLimited = (e: unknown) => /RESOURCE_EXHAUSTED/.test(e instanceof Error ? e.message : String(e));
const skipped = (detail: string): PhaseResult => ({ status: "skipped", detail });

async function phase(r: Run, name: PhaseName, fn: () => Promise<PhaseResult>): Promise<void> {
  try {
    r.sum.phases[name] = await fn();
  } catch (e) {
    r.sum.phases[name] = { status: "error", detail: msg(e) };
  }
}

function makeRun(ctx: JobContext, deps: TickDeps, opts: TickOptions): Run {
  const t0 = Date.now();
  const now = deps.now();
  const sum: TickSummary = { at: now.toISOString(), mode: null, marketOpen: null, policyVersion: null, phases: {} };
  const st: TickState = {
    now,
    policy: null,
    params: DEFAULT_POLICY,
    entriesSuspended: true, // fail closed until the flag is read
    broker: null,
    brokerSkip: null,
    clock: null,
    calendar: null,
    session: null,
    account: null,
    brokerPositions: null,
    haltedSymbols: null,
  };
  return {
    deps,
    ctx,
    opts,
    st,
    sum,
    canAct(kind, reserveMs = 0) {
      if (ctx.signal.aborted) {
        sum.stopped ??= "aborted";
        return false;
      }
      const limit = kind === "risk" ? opts.riskBudgetMs : opts.budgetMs;
      if (Date.now() - t0 + reserveMs > limit) {
        sum.stopped ??= "time budget";
        return false;
      }
      return true;
    },
  };
}

// ---------- entry point ----------

export async function runTick(ctx: JobContext, deps: TickDeps, optsIn: Partial<TickOptions> = {}): Promise<TickSummary> {
  const r = makeRun(ctx, deps, { ...DEFAULT_TICK_OPTIONS, ...optsIn });
  await phase(r, "context", () => loadContext(r, true));
  await phase(r, "reconcile", () => reconcilePhase(r));
  await phase(r, "stops", () => stopsPhase(r));
  await phase(r, "exits", () => exitsPhase(r));
  await phase(r, "snapshot", () => snapshotPhase(r));
  await phase(r, "news", () => newsPhase(r));
  await phase(r, "entries", () => entriesPhase(r));
  await phase(r, "learning", () => learningPhase(r));
  await phase(r, "mail", () => mailPhase(r));
  await phase(r, "report", () => reportPhase(r));
  return r.sum;
}

/** The 'report' job: policy + report phase only (no broker). Same idempotency keys as the tick. */
export async function runReport(ctx: JobContext, deps: TickDeps, optsIn: Partial<TickOptions> = {}): Promise<TickSummary> {
  const r = makeRun(ctx, deps, { ...DEFAULT_TICK_OPTIONS, reportIgnoresTime: !isProduction(deps.env), ...optsIn });
  await phase(r, "context", () => loadContext(r, false));
  await phase(r, "report", () => reportPhase(r));
  return r.sum;
}

/** The 'reconcile' job: connect (identity-checked in production) and reconcile. */
export async function runReconcile(ctx: JobContext, deps: TickDeps): Promise<TickSummary> {
  const r = makeRun(ctx, deps, DEFAULT_TICK_OPTIONS);
  await phase(r, "context", () => loadContext(r, true));
  await phase(r, "reconcile", () => reconcilePhase(r));
  return r.sum;
}

// ---------- a. context ----------

async function loadContext(r: Run, withBroker: boolean): Promise<PhaseResult> {
  const { deps, st, sum } = r;
  const notes: string[] = [];
  try {
    st.policy = await deps.currentPolicy();
    st.params = st.policy.params;
    sum.policyVersion = st.policy.version;
  } catch (e) {
    notes.push(`policy unavailable (entries blocked; exits use defaults): ${msg(e)}`);
  }
  try {
    const flag = await deps.getState<{ suspended?: boolean }>("entries_suspended");
    st.entriesSuspended = flag?.suspended === true;
  } catch (e) {
    st.entriesSuspended = true;
    notes.push(`entries_suspended unreadable (treated as suspended): ${msg(e)}`);
  }
  if (!withBroker) return { status: notes.length ? "error" : "ok", detail: notes.join("; ") || undefined };

  try {
    st.broker = await deps.connectBroker();
    sum.mode = st.broker.mode;
    st.account = st.broker.account;
  } catch (e) {
    st.brokerSkip = e instanceof CredentialsMissingError ? "credentials missing" : `broker unavailable: ${msg(e)}`;
    notes.push(e instanceof CredentialsMissingError ? msg(e) : st.brokerSkip);
  }
  if (st.broker) {
    try {
      const client = st.broker.client;
      st.clock = await client.getClock();
      sum.marketOpen = st.clock.isOpen;
      const today = dateIn(st.now, ET);
      const start = new Date(st.now.getTime() - 14 * 86_400_000);
      const end = new Date(st.now.getTime() + 14 * 86_400_000);
      st.calendar = await client.getCalendar(dateIn(start, ET), dateIn(end, ET));
      st.session = M.sessionFor(today, st.calendar);
    } catch (e) {
      notes.push(`clock/calendar unavailable: ${msg(e)}`);
    }
  }
  return {
    status: notes.length ? "error" : "ok",
    detail: notes.join("; ") || undefined,
    entriesSuspended: st.entriesSuspended,
    session: st.session?.date ?? null,
  };
}

const brokerOrSkip = (r: Run): TickBrokerSession | PhaseResult =>
  r.st.broker ?? skipped(r.st.brokerSkip ?? "broker unavailable");
const isSession = (x: TickBrokerSession | PhaseResult): x is TickBrokerSession => "client" in x;

// ---------- b. reconcile ----------

async function reconcilePhase(r: Run): Promise<PhaseResult> {
  const b = brokerOrSkip(r);
  if (!isSession(b)) return b;
  if (!r.canAct("risk")) return skipped(r.sum.stopped!);
  const s = await r.deps.reconcile(b.client);
  return {
    status: "ok",
    intentsResolved: s.intentsResolved,
    ordersSynced: s.ordersSynced,
    fillsInserted: s.fillsInserted,
    transitions: s.transitions.length,
    incidents: s.incidents.length,
  };
}

// ---------- c. protective stops ----------

export function stopPriceFor(entryAvgPrice: string, stopLossPct: number): string {
  return D(entryAvgPrice).mul(1 - stopLossPct / 100).toDecimalPlaces(2, Decimal.ROUND_DOWN).toFixed(2);
}

async function stopsPhase(r: Run): Promise<PhaseResult> {
  const b = brokerOrSkip(r);
  if (!isSession(b)) return b;
  const { deps, st } = r;
  const active = (await deps.listActivePositions()).filter((p) => p.status === "open" && p.entryAvgPrice && D(p.qty).gt(0));
  if (active.length === 0) return { status: "ok", placed: 0 };
  const open = await b.client.listOrders({ status: "open", limit: 500 });
  const openIds = new Set(open.map((o) => o.id));
  const results: { symbol: string; status: string; error?: string }[] = [];
  for (const pos of active) {
    if (pos.stopOrderId && openIds.has(pos.stopOrderId)) continue; // stop is resting
    // A working exit/trim sell reserves the shares; the stop would be rejected. The exit owns the position.
    if (open.some((o) => o.symbol === pos.symbol && o.side === "sell" && o.id !== pos.stopOrderId)) continue;
    if (!r.canAct("risk")) break;
    const stop = stopPriceFor(pos.entryAvgPrice!, st.params.stop_loss_pct);
    const res = await deps.placeProtectiveStop(b.client, pos.id, stop, { policyVersion: st.policy?.version });
    results.push({ symbol: pos.symbol, status: res.status, ...(res.error ? { error: res.error.slice(0, 120) } : {}) });
  }
  return { status: "ok", placed: results.filter((x) => x.status === "acknowledged").length, results };
}

// ---------- d. monitor + exits ----------

const exposure = (o: BrokerOrder): OpenOrderExposure => ({
  symbol: o.symbol,
  side: o.side,
  openQty: Decimal.max(0, D(o.qty ?? 0).sub(D(o.filledQty))).toString(),
  limitPrice: o.limitPrice,
});

function policyForRiskReduction(st: TickState): PolicyVersion {
  return (
    st.policy ?? {
      version: -1,
      params: DEFAULT_POLICY,
      source: "default",
      reason: "policy unavailable: defaults used for risk-reducing actions only",
      effective_at: st.now.toISOString(),
    }
  );
}

function tradeClass(score: number | null, openedAt: string, entrySession: string): "INTRADAY" | "SWING" {
  if (score === null || score < SWING_MIN_SCORE) return "INTRADAY";
  if (hhmmIn(new Date(openedAt), ET) >= "13:30") return "INTRADAY";
  if (entrySession === IMMUTABLE.pilotEndSession) return "INTRADAY";
  return "SWING";
}

interface PlannedExit {
  symbol: string;
  reason: ExitReason;
  qty?: string; // set for trims
  source: "monitor" | "signal";
  rationale: string;
}

async function exitsPhase(r: Run): Promise<PhaseResult> {
  const b = brokerOrSkip(r);
  if (!isSession(b)) return b;
  const { deps, st } = r;
  if (!st.clock) return skipped("clock unavailable");
  if (!st.clock.isOpen) return skipped("market closed");
  const client = b.client;
  const now = st.now;

  // Unfilled entry remainders are cancelled (risk-reducing: they would add exposure later).
  let staleEntriesCancelled = 0;
  if (r.canAct("risk")) {
    const c = await deps.cancelOpenEntries(client, { submittedBefore: new Date(now.getTime() - ENTRY_ORDER_TTL_MS) });
    staleEntriesCancelled = c.cancelled.length;
  }

  const account = await client.getAccount();
  const positions = await client.getPositions();
  const openOrders = await client.listOrders({ status: "open", limit: 500 });
  st.account = account;
  st.brokerPositions = positions;
  const active = await deps.listActivePositions();
  const policy = policyForRiskReduction(st);
  const calendar = st.calendar ?? [];
  const days = M.tradingDays(calendar);

  const actions: MonitorAction[] = monitor({
    policy,
    account,
    positions,
    openOrders: openOrders.map(exposure),
    now,
    startOfSessionEquity: account.lastEquity,
    positionMeta: active.filter((p) => p.entrySession).map((p) => ({ symbol: p.symbol, entrySessionDate: p.entrySession! })),
    tradingDays: days,
  });

  const planned = new Map<string, PlannedExit>();
  for (const a of actions) {
    planned.set(a.symbol, { symbol: a.symbol, reason: a.reason, qty: a.kind === "trim" ? a.qty : undefined, source: "monitor", rationale: a.rationale });
  }

  // Strategy exit signals for ledger positions the monitor did not already act on.
  const held = new Map(positions.filter((p) => D(p.qty).gt(0)).map((p) => [p.symbol, p]));
  const signalPositions = active.filter(
    (p) => p.status === "open" && p.entryAvgPrice && p.openedAt && p.entrySession && held.has(p.symbol) && !planned.has(p.symbol),
  );
  const signalErrors: string[] = [];
  if (signalPositions.length && st.session) {
    const extras = new Map((await deps.positionExtras(signalPositions.map((p) => p.id))).map((x) => [x.id, x]));
    let bars: Record<string, Bar[]> = {};
    try {
      const since = Math.min(...signalPositions.map((p) => Date.parse(p.openedAt!)));
      bars = await client.getBars({
        symbols: signalPositions.map((p) => p.symbol),
        timeframe: "1Min",
        start: new Date(since).toISOString(),
        end: now.toISOString(),
        feed: "iex",
      });
    } catch (e) {
      signalErrors.push(`bars: ${msg(e)}`);
    }
    for (const p of signalPositions) {
      try {
        const bp = held.get(p.symbol)!;
        const ex = extras.get(p.id);
        const price = bp.currentPrice;
        const hwm = Math.max(Number(p.entryAvgPrice), Number(price), M.highSince(bars[p.symbol] ?? [], new Date(p.openedAt!)) ?? 0);
        let deadline = ex?.deadlineAt ?? null;
        if (!deadline) {
          try {
            const closes = new Map(days.map((d) => [d.date, new Date(d.closeUtc)]));
            deadline = effectiveDeadline(
              holdingDeadline(p.entrySession!, days.map((d) => d.date), (d) => closes.get(d) ?? new Date(NaN), policy.params.max_hold_trading_days),
            ).toISOString();
          } catch {
            deadline = ""; // unknown deadline → exitSignal exits conservatively
          }
        }
        const pBear = await deps.recentBearish(p.symbol, new Date(p.openedAt!));
        const sig: ExitSignal | null = exitSignal(
          {
            symbol: p.symbol,
            qty: bp.qty,
            avgEntryPrice: p.entryAvgPrice!,
            entryAtUtc: p.openedAt!,
            entrySessionDate: p.entrySession!,
            tradeClass: tradeClass(ex?.score ?? null, p.openedAt!, p.entrySession!),
            // Unknown reference price disables only the failed-confirmation rule (price < 0 never holds).
            eventReferencePrice: ex?.refPrice != null ? String(ex.refPrice) : "0",
            highWaterMark: String(hwm),
            currentStop: stopPriceFor(p.entryAvgPrice!, policy.params.stop_loss_pct),
            deadlineUtc: deadline,
          },
          {
            price,
            sessionDate: st.session.date,
            sessionCloseUtc: st.session.closeUtc,
            bearishEvent: pBear === null ? null : { pBearish: pBear },
            retraction: false, // no retraction feed is wired (known gap)
          },
          policy.params,
          now,
        );
        if (sig) planned.set(p.symbol, { symbol: p.symbol, reason: sig.reason, source: "signal", rationale: sig.rationale });
      } catch (e) {
        signalErrors.push(`${p.symbol}: ${msg(e)}`);
      }
    }
  }

  if ([...planned.values()].some((x) => x.reason === "drawdown_flatten") && !st.entriesSuspended && r.canAct("risk")) {
    await deps.setState("entries_suspended", { suspended: true, reason: "drawdown_flatten: equity at or below the flatten floor" });
    st.entriesSuspended = true;
  }

  const results: { symbol: string; reason: ExitReason; status: string; error?: string }[] = [];
  for (const x of planned.values()) {
    const pos = active.find((p) => p.symbol === x.symbol);
    if (!pos) {
      results.push({ symbol: x.symbol, reason: x.reason, status: "no_ledger_position" });
      continue;
    }
    // An exit sell is already working at the broker: don't cancel and resend it every minute.
    if (openOrders.some((o) => o.symbol === x.symbol && o.clientOrderId.startsWith("al-exit-"))) {
      results.push({ symbol: x.symbol, reason: x.reason, status: "exit_working" });
      continue;
    }
    if (!r.canAct("risk")) break;
    const res = await deps.exitPosition(client, pos.id, x.reason, { type: "market", qty: x.qty, policyVersion: st.policy?.version, note: x.rationale });
    results.push({ symbol: x.symbol, reason: x.reason, status: res.status, ...(res.error ? { error: res.error.slice(0, 120) } : {}) });
  }
  return {
    status: signalErrors.length ? "error" : "ok",
    detail: signalErrors.length ? signalErrors.join("; ").slice(0, 300) : undefined,
    staleEntriesCancelled,
    planned: planned.size,
    results,
  };
}

// ---------- e. snapshot ----------

async function snapshotPhase(r: Run): Promise<PhaseResult> {
  const b = brokerOrSkip(r);
  if (!isSession(b)) return b;
  const { deps, st } = r;
  if (!st.clock || !st.calendar) return skipped("clock unavailable");
  const last = await deps.lastSnapshotAt();
  let why: string | null = null;
  if (st.clock.isOpen) {
    if (!last || st.now.getTime() - last.getTime() >= SNAPSHOT_INTERVAL_MS) why = "interval";
  } else {
    const close = M.lastCloseAtOrBefore(st.now, st.calendar);
    if (!last || (close && last.getTime() < close.getTime())) why = "session_close";
  }
  if (!why) return skipped("not due");
  const account = st.account ?? (await b.client.getAccount());
  const positions = st.brokerPositions ?? (await b.client.getPositions());
  if (!r.canAct("new")) return skipped(r.sum.stopped!);
  await deps.insertSnapshot({
    equity: account.equity,
    cash: account.cash,
    longMarketValue: account.longMarketValue,
    lastEquity: account.lastEquity,
    openPositions: positions.filter((p) => !D(p.qty).isZero()).length,
    raw: {
      reason: why,
      accountFetchedAt: account.fetchedAt,
      positions: positions.map((p) => ({ symbol: p.symbol, qty: p.qty, marketValue: p.marketValue })),
    },
  });
  return { status: "ok", reason: why };
}

// ---------- f. news + halts ----------

type NewsCursor = Partial<Record<"edgar" | "alpaca" | "prnewswire", string>>;

async function newsPhase(r: Run): Promise<PhaseResult> {
  const { deps, st } = r;
  const out: PhaseResult = { status: "ok" };
  const errors: string[] = [];

  // Halts every tick (the module rate-limits itself to ≤ 1 fetch/min and serves a cache otherwise).
  if (r.canAct("new")) {
    try {
      const halts = await deps.fetchHalts(st.now);
      st.haltedSymbols = halts.filter((h) => !h.resumed).map((h) => h.symbol);
      out.halted = st.haltedSymbols.length;
    } catch (e) {
      errors.push(`halts: ${msg(e)}`);
    }
  }

  if (!r.canAct("new")) return { ...out, status: "skipped", detail: r.sum.stopped };
  if (!(await deps.claimSlot("news_last_fetch", NEWS_INTERVAL_S, st.now))) {
    return { ...out, status: errors.length ? "error" : "ok", detail: errors.join("; ") || undefined, fetched: "not due" };
  }
  const cursor = (await deps.getState<NewsCursor>("news_cursor")) ?? {};
  const since = (k: keyof NewsCursor) =>
    cursor[k] ? new Date(Date.parse(cursor[k]!) - NEWS_OVERLAP_MS) : new Date(st.now.getTime() - NEWS_FIRST_LOOKBACK_MS);
  const next: NewsCursor = { ...cursor };
  const items: NewsItem[] = [];
  const counts: Record<string, number | string> = {};
  const sources: [keyof NewsCursor, () => Promise<NewsItem[]>][] = [
    ["edgar", () => deps.fetchEdgar(since("edgar"), st.now)],
    ["prnewswire", () => deps.fetchPrnewswire(since("prnewswire"))],
  ];
  if (st.broker) {
    const client = st.broker.client;
    sources.push(["alpaca", () => deps.fetchAlpacaNews(client, since("alpaca"), st.now)]);
  } else counts.alpaca = st.brokerSkip ?? "broker unavailable";
  for (const [k, fetchSource] of sources) {
    try {
      const got = await fetchSource();
      items.push(...got);
      counts[k] = got.length;
      next[k] = st.now.toISOString();
    } catch (e) {
      errors.push(`${k}: ${msg(e)}`);
    }
  }
  if (!r.canAct("new")) return { ...out, status: "skipped", detail: r.sum.stopped, fetched: counts };
  const ingested = await deps.ingest(items); // throws → cursors not advanced, the next fetch repeats
  await deps.setState("news_cursor", next);
  return {
    ...out,
    status: errors.length ? "error" : "ok",
    detail: errors.join("; ") || undefined,
    fetched: counts,
    inserted: ingested.filter((x) => x.status === "inserted").length,
  };
}

// ---------- g. entries ----------

const MARKET_GATES = new Set(["confirmation_r_ex", "liquidity_price", "liquidity_adv", "liquidity_spread"]);
const COMPANY_ISSUED = new Set(["edgar:8-K", "prnewswire:release", "alpaca:press_release"]);

/** Independent corroboration: the cluster has a source on the other side of company-issued vs independent. */
export function corroborated(sourceId: string, clusterSources: string[]): boolean {
  const mine = COMPANY_ISSUED.has(sourceId);
  return clusterSources.some((s) => s !== sourceId && s !== "nasdaq:halts" && COMPANY_ISSUED.has(s) !== mine);
}

interface MarketData {
  quote: Awaited<ReturnType<TickBroker["getLatestQuote"]>>;
  inputs: CandidateInputs["market"];
  refPrice: number | null;
  snapshot: Record<string, unknown>;
}

const MAX_ASSET_LOOKUPS_PER_TICK = 12;
const ASSET_CACHE_MS = 6 * 3_600_000;
const assetCache = new Map<string, { ok: boolean; at: number }>();

/** True if any candidate is an active, tradable asset on an allowed US exchange. Fails open on broker errors other
 *  than 404/422 (an outage must not silence the news path); the risk engine re-checks tradability before any order. */
async function anyTradable(client: TickBroker, symbols: string[]): Promise<{ ok: boolean; lookups: number }> {
  let lookups = 0;
  for (const s of symbols) {
    const hit = assetCache.get(s);
    if (hit && Date.now() - hit.at < ASSET_CACHE_MS) {
      if (hit.ok) return { ok: true, lookups };
      continue;
    }
    lookups++;
    try {
      const a = await client.getAsset(s);
      const ok = a.tradable && a.status === "active" && (ALLOWED_EXCHANGES as readonly string[]).includes(a.exchange.toUpperCase());
      assetCache.set(s, { ok, at: Date.now() });
      if (ok) return { ok: true, lookups };
    } catch (e) {
      const status = (e as { status?: unknown }).status;
      if (status === 404 || status === 422) assetCache.set(s, { ok: false, at: Date.now() });
      else return { ok: true, lookups };
    }
  }
  return { ok: false, lookups };
}

async function gatherMarket(client: TickBroker, symbol: string, firstSeen: Date, session: M.SessionInfo, calendar: CalendarDay[], now: Date): Promise<MarketData> {
  const quote = await client.getLatestQuote(symbol);
  const prior = M.priorSessions(session.date, calendar, 5);
  const open = new Date(session.openUtc);
  const start = prior.length ? new Date(M.sessionFor(prior[0].date, calendar)!.openUtc) : open;
  const intraday = await client.getBars({ symbols: [symbol, "SPY"], timeframe: "1Min", start: start.toISOString(), end: now.toISOString(), feed: "iex" });
  // Consolidated daily bars are only allowed on the free plan when ≥ 15 min old (D8/D9).
  const daily = await client.getBars({
    symbols: [symbol, "SPY"],
    timeframe: "1Day",
    start: new Date(now.getTime() - 45 * 86_400_000).toISOString(),
    end: new Date(now.getTime() - 16 * 60_000).toISOString(),
    feed: "sip",
  });
  const symBars = intraday[symbol] ?? [];
  const spyBars = intraday.SPY ?? [];
  const overnight = firstSeen.getTime() < open.getTime();
  const symRef = overnight ? M.prevDailyClose(daily[symbol] ?? [], session.date) : M.refPriceAt(symBars, firstSeen);
  const spyRef = overnight ? M.prevDailyClose(daily.SPY ?? [], session.date) : M.refPriceAt(spyBars, firstSeen);
  const symNow = Number(quote.last);
  const spyNow = M.lastClose(spyBars.filter((b) => Date.parse(b.t) >= open.getTime()));
  const inputs = {
    rExPct: M.rExPct(symRef, symNow, spyRef, spyNow),
    rvol: M.rvol(symBars, now, prior.map((d) => d.date)),
    adv20Usd: M.adv20Usd(daily[symbol] ?? [], session.date),
    spreadBps: M.spreadBps(quote.bid, quote.ask),
    price: Number.isFinite(symNow) ? symNow : null,
  };
  // D13: the free IEX quote shows one exchange, so for a liquid stock its ask can sit several % above the real market
  // (KMX 17 Dec: ask 56.34 vs last trade 54.38). Pricing the limit from that ask fails quote_sane / overpays. For a
  // stock whose wide IEX spread is waived (adv20 >= $100M), price from the last trade when it lies inside the quote.
  // Worst case the real ask is higher and the capped limit order simply does not fill.
  const last = Number(quote.last);
  const useLast =
    inputs.spreadBps !== null && inputs.spreadBps > MAX_SPREAD_BPS && iexSpreadWaived(inputs.adv20Usd) && last > Number(quote.bid) && last < Number(quote.ask);
  const priced: MarketData["quote"] = useLast ? { ...quote, ask: quote.last } : quote;
  return {
    quote: priced,
    inputs,
    refPrice: symRef,
    snapshot: {
      quote: priced,
      ...(useLast ? { iexQuote: quote, pricedFrom: "last trade (IEX-only quote, liquid stock)" } : {}),
      refPrice: symRef,
      spyRef,
      spyNow,
      overnight,
      ...inputs,
      feeds: { quote: "iex", intraday: "iex", daily: "sip>=15min old" },
    },
  };
}

const failedGates = (gates: { name: string; passed: boolean }[], filter: (n: string) => boolean = () => true) =>
  gates.filter((g) => !g.passed && filter(g.name)).map((g) => g.name);

async function entriesPhase(r: Run): Promise<PhaseResult> {
  const b = brokerOrSkip(r);
  if (!isSession(b)) return b;
  const { deps, st, opts } = r;
  const now = st.now;
  if (!st.clock || !st.calendar) return skipped("clock unavailable");
  if (!st.clock.isOpen) return skipped("market closed");
  const session = st.session;
  if (!session) return skipped("not a trading session");
  const inPilot = session.date >= IMMUTABLE.pilotStartSession && session.date <= IMMUTABLE.pilotEndSession;
  if (!inPilot && !opts.entriesOutsidePilot) return skipped(`outside pilot sessions (${IMMUTABLE.pilotStartSession}..${IMMUTABLE.pilotEndSession})`);
  if (!st.policy) return skipped("policy unavailable");
  const params = st.policy.params;
  const window = M.entryWindowEt(session.date, params.entry_window_et, FINAL_SESSION_ENTRY_CUTOFF_ET);
  if (!M.insideEntryWindow(now, session, window)) return skipped(`outside entry window ${window[0]}-${window[1]} ET`);
  if (st.entriesSuspended) return skipped("entries suspended");
  if (params.trading_halted || params.flatten_now) return skipped("policy halts trading");
  if (st.haltedSymbols === null) return skipped("halt list unavailable (fail closed)");
  if (!r.canAct("new", ENTRY_RESERVE_MS)) return skipped(r.sum.stopped!);
  const budget = await deps.checkAiBudget(now);
  if (!budget.ok)
    return skipped(
      budget.reason === "ai_daily_call_cap"
        ? `AI daily call cap reached (${budget.callsToday}/${budget.callCap})`
        : `AI budget exhausted (${budget.spentUsd}/${budget.budgetUsd} USD)`,
    );

  const client = b.client;
  const active = await deps.listActivePositions();
  const pilot = M.pilotSessionInfo(session.date, st.calendar);
  const planner = plannerStatus({
    completed: await deps.completedTrades(),
    sessionsRemaining: pilot.sessionsRemaining,
    openPositions: active.length,
    sessionIndex: pilot.sessionIndex,
  });
  const theta = effectiveThreshold(params, planner);
  const sel = await deps.selectEvents(now);
  // Most promising first, since the daily call cap leaves some news unassessed on busy days:
  // more credible source first, then newest (most edge left).
  const cred = new Map<string, number>();
  for (const s of new Set(sel.eligible.map((e) => e.event.sourceId))) cred.set(s, (await deps.sourceCredibility(s)) ?? 0);
  // Analyst-rating headlines go last, and only while under half the day's AI calls are used: on 14-15 Dec 2026
  // they took 151 of 560 calls and none reached the entry threshold (best 0.57), starving the afternoon (D12).
  const analystOk = budget.callsToday < budget.callCap / 2;
  const ranked = [...sel.eligible]
    .filter((e) => analystOk || !isAnalystHeadline(e.event))
    .sort(
      (a, b) =>
        Number(isAnalystHeadline(a.event)) - Number(isAnalystHeadline(b.event)) ||
        (cred.get(b.event.sourceId) ?? 0) - (cred.get(a.event.sourceId) ?? 0) ||
        Date.parse(b.event.publishedAt) - Date.parse(a.event.publishedAt),
    );
  // An event whose tickers Alpaca cannot trade on a US exchange never reaches the model (D12).
  const picked: typeof ranked = [];
  let lookups = 0;
  for (const e of ranked) {
    if (picked.length >= opts.maxAssessPerTick || lookups >= MAX_ASSET_LOOKUPS_PER_TICK) break;
    const t = await anyTradable(client, e.candidates);
    lookups += t.lookups;
    if (t.ok) picked.push(e);
  }
  const days = M.tradingDays(st.calendar);
  const outcomes: Record<string, unknown>[] = [];

  for (const { event, candidates } of picked) {
    if (!r.canAct("new", ENTRY_RESERVE_MS)) break;
    const o: Record<string, unknown> = { event: event.id };
    outcomes.push(o);
    try {
      const res = await deps.assessEvent(event, { now, candidates });
      const out = res.output;
      if (!res.assessmentId || !out || !out.symbol) {
        o.result = res.rejectedReason ?? "no_assessment";
        continue;
      }
      const symbol = out.symbol;
      o.symbol = symbol;
      const cluster = await deps.clusterInfo(event.dedupeKey);
      const bear = await deps.recentBearish(symbol, new Date(now.getTime() - 24 * 3_600_000));
      const base: Omit<CandidateInputs, "market"> = {
        symbol,
        assessment: out,
        sourceKey: event.sourceId,
        evidenceVerified: res.evidenceVerified,
        isPrimarySubject: candidates.length <= 3 && candidates.includes(symbol),
        novelty: "new", // selectEvents admits only clusters with no earlier assessment
        contradictingBearishWithin24h: bear !== null,
        credibility: (await deps.sourceCredibility(event.sourceId)) ?? 0,
        corroborated: corroborated(event.sourceId, cluster.sources),
        eventFirstSeenUtc: cluster.firstSeen,
        now,
        session: { date: session.date, openUtc: session.openUtc, prevCloseUtc: session.prevCloseUtc ?? session.openUtc },
        policy: params,
      };
      const record = async (decision: "trade" | "reject", rejectReason: string | null, sc: ReturnType<typeof scoreCandidate>, market: unknown) => {
        if (!r.canAct("new")) throw new Error(r.sum.stopped ?? "stopped");
        const id = await deps.insertCandidate({
          assessmentId: res.assessmentId!,
          symbol,
          factors: { values: sc.factors, gates: sc.gates, overnight: sc.overnight, theta: theta.detail, planner: planner.detail },
          score: sc.score,
          threshold: theta.theta,
          decision,
          rejectReason,
          policyVersion: st.policy!.version,
          market,
        });
        o.decision = decision;
        if (rejectReason) o.reason = rejectReason.slice(0, 160);
        o.score = sc.score;
        return id;
      };

      // 1. Gates that need no market data (saves API calls and keeps the reason specific).
      const pre = scoreCandidate({ ...base, market: { rExPct: null, rvol: null, adv20Usd: null, spreadBps: null, price: null } });
      if (res.rejectedReason) {
        await record("reject", `assessment:${res.rejectedReason}`, pre, null);
        continue;
      }
      const preFail = failedGates(pre.gates, (n) => !MARKET_GATES.has(n));
      if (preFail.length) {
        await record("reject", `gates:${preFail.join(",")}`, pre, null);
        continue;
      }

      // 2. Market confirmation (IEX real-time + SIP daily ≥ 15 min old). Unavailable data → reject (fail closed).
      let mkt: MarketData;
      try {
        mkt = await gatherMarket(client, symbol, new Date(cluster.firstSeen), session, st.calendar, now);
      } catch (e) {
        await record("reject", `market_data_unavailable:${msg(e)}`, pre, null);
        continue;
      }
      const sc = scoreCandidate({ ...base, market: mkt.inputs });
      const marketJson = mkt.snapshot;
      if (!sc.eligible) {
        await record("reject", `gates:${failedGates(sc.gates).join(",")}`, sc, marketJson);
        continue;
      }
      if (sc.score < theta.theta) {
        await record("reject", `score ${sc.score} < threshold ${theta.theta}`, sc, marketJson);
        continue;
      }

      // 3. Size from fresh account state.
      const account = await client.getAccount();
      const positions = await client.getPositions();
      const openOrders = await client.listOrders({ status: "open", limit: 500 });
      const equityBase = Decimal.min(D(account.equity), D(account.lastEquity));
      const buyExposure = (o2: BrokerOrder) =>
        o2.side === "buy" ? conservative(D(o2.limitPrice ?? mkt.quote.ask)).mul(Decimal.max(0, D(o2.qty ?? 0).sub(D(o2.filledQty)))) : D(0);
      const existing = positions
        .filter((p) => p.symbol === symbol)
        .reduce((s, p) => s.add(D(p.marketValue).abs()), D(0))
        .add(openOrders.filter((x) => x.symbol === symbol).reduce((s, x) => s.add(buyExposure(x)), D(0)));
      const openBuys = openOrders.reduce((s, x) => s.add(buyExposure(x)), D(0));
      const reserve = equityBase.mul(Math.max(params.cash_reserve_pct, IMMUTABLE.minCashFloorPct)).div(100);
      const size = sizePosition({
        score: sc.score,
        equity: equityBase.toString(),
        price: mkt.quote.ask,
        policy: params,
        existingExposure: existing.toString(),
        theta: theta.theta,
        cashHeadroom: D(account.cash).sub(openBuys).sub(reserve).toString(),
      });
      if (size.qty === "0") {
        await record("reject", `size:${size.detail}`, sc, { ...marketJson, size });
        continue;
      }

      // 4. Deterministic risk gate on the exact order.
      let deadlineIso: string | undefined;
      try {
        const closes = new Map(days.map((d) => [d.date, new Date(d.closeUtc)]));
        deadlineIso = effectiveDeadline(
          holdingDeadline(session.date, days.map((d) => d.date), (d) => closes.get(d) ?? new Date(NaN), params.max_hold_trading_days),
        ).toISOString();
      } catch {
        deadlineIso = undefined; // risk then assumes the strictest deadline
      }
      const proposal: OrderProposal = {
        purpose: "entry",
        symbol,
        side: "buy",
        orderType: "limit",
        qty: size.qty,
        limitPrice: size.limitPrice,
        rationale: rationaleFor(event, out, sc.score, theta.theta, mkt.inputs, size),
      };
      const asset = await client.getAsset(symbol);
      const riskCtx: RiskContext = {
        policy: st.policy,
        account,
        positions,
        openOrders: openOrders.map(exposure),
        quote: mkt.quote,
        asset: { symbol: asset.symbol, tradable: asset.tradable, status: asset.status, exchange: asset.exchange },
        now,
        clock: { isOpen: st.clock.isOpen, nextClose: st.clock.nextClose },
        session: { date: session.date, openUtc: session.openUtc, closeUtc: session.closeUtc },
        tradingHost: IMMUTABLE.tradingHost,
        expectedAccountNumber: b.expectedAccountNumber,
        entriesSuspended: st.entriesSuspended,
        sessionEntriesSoFar: await deps.sessionEntries(new Date(session.openUtc)),
        startOfSessionEquity: account.lastEquity,
        haltedSymbols: st.haltedSymbols,
        hasVerifiedEvidence: res.evidenceVerified,
        adv20Usd: mkt.inputs.adv20Usd,
        positionDeadlineUtc: deadlineIso,
      };
      const decision = evaluate(proposal, riskCtx);
      const failed = decision.checks.filter((c) => !c.passed).map((c) => c.check);
      const marketWithRisk = { ...marketJson, size, risk: decision.checks };
      if (!decision.approved) {
        await record("reject", `risk:${failed.join(",")}`, sc, marketWithRisk);
        continue;
      }
      const candidateId = await record("trade", null, sc, marketWithRisk);

      // 5. Submit (write-ahead intent inside openPosition). Only a risk-approved proposal gets here.
      if (!r.canAct("new")) {
        o.submit = r.sum.stopped;
        break;
      }
      const opened = await deps.openPosition(client, {
        proposal: { ...proposal, candidateId },
        decision,
        newsEventId: event.id,
        sourceId: event.sourceId,
        deadlineAt: deadlineIso ?? null,
      });
      o.submit = opened.submit.status;
      if (opened.submit.error) o.error = opened.submit.error.slice(0, 160);
    } catch (e) {
      o.error = msg(e);
      if (isAiRateLimited(e)) {
        // Stop assessing this tick; keep Google's full message (it states which limit and its value).
        await deps.raiseIncident("medium", "ai_rate_limited", "Gemini refused an assessment: rate or daily limit reached", {
          event: event.id,
          error: redact(e instanceof Error ? e.message : String(e)).slice(0, 1500),
        });
        break;
      }
    }
  }
  return {
    status: outcomes.some((x) => x.error) ? "error" : "ok",
    eligible: sel.eligible.length,
    skippedByPrefilter: sel.skipped.length,
    theta: theta.theta,
    outcomes,
  };
}

function rationaleFor(
  ev: StoredEvent,
  out: NonNullable<AssessResult["output"]>,
  score: number,
  theta: number,
  m: CandidateInputs["market"],
  size: ReturnType<typeof sizePosition>,
): string {
  const quote = out.evidence_quote.replace(/\s+/g, " ").slice(0, 300);
  return (
    `${out.category ?? "event"} (${ev.sourceId}, ${ev.canonicalUrl}): "${quote}". ` +
    `Score ${score} >= threshold ${theta}; r_ex ${m.rExPct}% RVOL ${m.rvol}; ` +
    `buy ${size.qty} @ limit ${size.limitPrice} (${size.pctOfEquity}% of equity, binding ${size.binding}).`
  ).slice(0, 1000);
}

// ---------- h. learning ----------

async function learningPhase(r: Run): Promise<PhaseResult> {
  const ids = await r.deps.closedUnlearned();
  const results: Record<string, number> = {};
  for (const id of ids) {
    if (!r.canAct("new")) break;
    const res = await r.deps.applyOutcome(id);
    results[res.status] = (results[res.status] ?? 0) + 1;
  }
  return { status: "ok", positions: ids.length, results };
}

// ---------- i. mail ----------

async function mailPhase(r: Run): Promise<PhaseResult> {
  const { deps, st } = r;
  if (!deps.mailConfigured()) return skipped("mail credentials missing");
  if (!r.canAct("new")) return skipped(r.sum.stopped!);
  let polled: number | string = "not due";
  if (await deps.claimSlot("mail_last_poll", MAIL_INTERVAL_S, st.now)) {
    const outcomes = await deps.pollInbox();
    polled = outcomes.length;
  }
  if (!r.canAct("new")) return { status: "ok", polled, retried: 0 };
  const retried = await deps.retryFailedEmails();
  return { status: "ok", polled, retried: retried.length };
}

// ---------- j. reports + fixed costs ----------

export function reportRecipient(env: Env): string {
  return env.REPORT_TO?.trim() || IMMUTABLE.authorisedPolicySender;
}

async function reportPhase(r: Run): Promise<PhaseResult> {
  const { deps, st, opts } = r;
  if (!deps.mailConfigured()) return skipped("mail credentials missing");
  const now = st.now;
  const istDay = dateIn(now, IST);
  const out: PhaseResult = { status: "ok" };

  if (!(await deps.fixedCostsRecorded(istDay))) {
    if (!r.canAct("new")) return skipped(r.sum.stopped!);
    await deps.recordFixedCosts(istDay);
    out.fixedCosts = istDay;
  }

  // Daily report: once per IST date from the first deployed day through the last pilot session's date.
  const due = opts.reportIgnoresTime || hhmmIn(now, IST) >= st.params.report_time_ist;
  if (istDay <= IMMUTABLE.pilotEndSession && due) {
    const key = dailyReportKey(now);
    if (await deps.outboxExists(key)) out.daily = "already queued";
    else if (r.canAct("new")) {
      const rep = await deps.buildDailyReport(now);
      const sent = await deps.sendEmail({ kind: "daily_report", idempotencyKey: key, to: reportRecipient(deps.env), subject: rep.subject, text: rep.text, html: rep.html });
      out.daily = sent.status;
    }
  } else out.daily = "not due";

  // Final report: once, after the final flat (18 Dec 15:35 ET) when the book is flat, or after that session's close.
  if (now.getTime() >= pilotFlatUtc().getTime()) {
    const key = finalReportKey();
    const closeOfLast = st.calendar ? M.sessionFor(IMMUTABLE.pilotEndSession, st.calendar)?.closeUtc : undefined;
    const flat = (await deps.listActivePositions()).length === 0;
    const pastClose = closeOfLast ? now.getTime() >= Date.parse(closeOfLast) : dateIn(now, ET) > IMMUTABLE.pilotEndSession;
    if (!flat && !pastClose) out.final = "waiting for final flat";
    else if (await deps.outboxExists(key)) out.final = "already queued";
    else if (r.canAct("new")) {
      const rep = await deps.buildFinalReport(now);
      const sent = await deps.sendEmail({ kind: "final_report", idempotencyKey: key, to: reportRecipient(deps.env), subject: rep.subject, text: rep.text, html: rep.html });
      out.final = sent.status;
    }
  }
  return out;
}
