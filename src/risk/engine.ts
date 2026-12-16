// Deterministic pre-trade risk gate (CRO-owned, STRATEGY §7). Pure: no DB, no network, no clock reads.
// Every check is evaluated (no short-circuit) so the audit row shows all of them; any failure rejects.
// Fail closed: a missing/unparseable input or an exception fails the check that needed it.
import { IMMUTABLE, PolicyParams, derivedLimits, type PolicyVersion } from "@/contracts/policy";
import type {
  AccountState,
  BrokerPosition,
  OpenOrderExposure,
  OrderProposal,
  Quote,
  RiskCheck,
  RiskDecision,
} from "@/contracts/trading";
import { D, Decimal } from "@/lib/money";
import { ET, dateIn, zonedToUtc } from "@/lib/time";
import { effectiveDeadline } from "./deadline";
import {
  ALLOWED_EXCHANGES,
  ASK_VS_LAST_MAX_PCT,
  ENTRY_QUOTE_MAX_AGE_SEC,
  FINAL_SESSION_ENTRY_CUTOFF_ET,
  HOLD_DEADLINE_BEFORE_CLOSE_MIN,
  MAX_SPREAD_BPS,
  MIN_RUNWAY_MIN,
  IEX_SPREAD_WAIVER_ADV_USD,
  iexSpreadWaived,
  MissingInput,
  PRICE_BUFFER_PCT,
  QUOTE_FUTURE_SKEW_SEC,
  conservative,
  dec,
  equityBase,
  fmt,
  sym,
} from "./limits";

export { holdingDeadline, effectiveDeadline, pilotFlatUtc } from "./deadline";
export { monitor, type MonitorAction, type MonitorContext } from "./monitor";

export interface RiskContext {
  policy: PolicyVersion;
  account: AccountState;
  positions: BrokerPosition[];
  openOrders: OpenOrderExposure[];
  quote: Quote | null;
  asset: { symbol: string; tradable: boolean; status: string; exchange?: string } | null;
  now: Date;
  clock: { isOpen: boolean; nextClose: string };
  session: { date: string; openUtc: string; closeUtc: string } | null;
  tradingHost: string;
  expectedAccountNumber: string;
  entriesSuspended: boolean;
  sessionEntriesSoFar: number;
  startOfSessionEquity: string;
  haltedSymbols: string[];
  hasVerifiedEvidence: boolean;
  /** 20-day average dollar volume from consolidated daily bars; enables the IEX spread waiver (limits.ts). */
  adv20Usd?: number | null;
  /** Holding deadline of the position this entry would open (from holdingDeadline()). If absent the
   *  strictest possible deadline (entry session close − 20 min) is used. */
  positionDeadlineUtc?: string;
}

type Outcome = { passed: boolean; detail: string };
const MIN = 60_000;

function run(check: string, fn: () => Outcome): RiskCheck {
  try {
    const r = fn();
    return { check, passed: r.passed === true, detail: r.detail };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { check, passed: false, detail: e instanceof MissingInput ? msg : `error: ${msg}` };
  }
}

function need<T>(v: T | null | undefined, name: string): T {
  if (v === null || v === undefined) throw new MissingInput(`missing: ${name}`);
  return v;
}

function validNow(ctx: RiskContext): Date {
  const now = need(ctx.now, "now");
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new MissingInput("missing: now (invalid)");
  return now;
}

function utc(v: string | null | undefined, name: string): Date {
  const d = new Date(need(v, name));
  if (Number.isNaN(d.getTime())) throw new MissingInput(`missing: ${name} (invalid timestamp)`);
  return d;
}

function params(ctx: RiskContext): PolicyParams {
  return need(need(ctx.policy, "policy").params, "policy.params");
}

/** Signed held qty for a symbol (sum across rows; negative = short). */
function heldQty(ctx: RiskContext, symbol: string): Decimal {
  return need(ctx.positions, "positions")
    .filter((p) => sym(p.symbol) === symbol)
    .reduce((acc, p) => acc.add(dec(p.qty, `position ${p.symbol}.qty`)), D(0));
}

// ---------- common checks (entries and exits) ----------

const paperOnly = (ctx: RiskContext): RiskCheck =>
  run("paper_only", () => {
    const host = need(ctx.tradingHost, "tradingHost").replace(/\/+$/, "");
    return {
      passed: IMMUTABLE.paperOnly === true && host === IMMUTABLE.tradingHost,
      detail: `tradingHost=${host} required=${IMMUTABLE.tradingHost}`,
    };
  });

const accountIdentity = (ctx: RiskContext): RiskCheck =>
  run("account_identity", () => {
    const expected = need(ctx.expectedAccountNumber, "expectedAccountNumber");
    const actual = need(need(ctx.account, "account").accountNumber, "account.accountNumber");
    return {
      passed: expected.length > 0 && actual === expected,
      detail: `account=${actual} expected=${expected || "(empty)"}`,
    };
  });

// ---------- entry checks (STRATEGY §7, in order) ----------

function entryChecks(p: OrderProposal, ctx: RiskContext): RiskCheck[] {
  const symbol = sym(p.symbol ?? "");
  const checks: RiskCheck[] = [];
  const add = (c: RiskCheck) => checks.push(c);

  const eqNow = () => dec(need(ctx.account, "account").equity, "account.equity");
  const eqStart = () => dec(ctx.startOfSessionEquity, "startOfSessionEquity");
  const eqBase = () => equityBase(eqNow(), eqStart());
  const limit = () => dec(p.limitPrice, "proposal.limitPrice");
  const qty = () => dec(p.qty, "proposal.qty");
  /** This order at the conservative price: qty × limit × (1 + buffer). */
  const newConservative = () => conservative(limit()).mul(qty());
  const openBuys = () => need(ctx.openOrders, "openOrders").filter((o) => o.side === "buy");
  /** Open buy order exposure at the conservative price. A null limit uses this symbol's ask, else fails. */
  const pendingBuy = (o: OpenOrderExposure): Decimal => {
    const q = dec(o.openQty, `openOrder ${o.symbol}.openQty`);
    let px: Decimal;
    if (o.limitPrice !== null && o.limitPrice !== undefined) px = dec(o.limitPrice, `openOrder ${o.symbol}.limitPrice`);
    else if (ctx.quote && sym(o.symbol) === symbol && sym(ctx.quote.symbol) === symbol) px = dec(ctx.quote.ask, "quote.ask");
    else throw new MissingInput(`missing: limitPrice for open buy ${o.symbol} (no price to bound it)`);
    return conservative(px).mul(q);
  };

  add(paperOnly(ctx));
  add(accountIdentity(ctx));
  add(
    run("account_status", () => {
      const a = need(ctx.account, "account");
      const ok = String(a.status).toUpperCase() === "ACTIVE" && a.tradingBlocked === false && a.accountBlocked === false;
      return { passed: ok, detail: `status=${a.status} tradingBlocked=${a.tradingBlocked} accountBlocked=${a.accountBlocked}` };
    }),
  );
  add(
    run("policy_version", () => {
      const pol = need(ctx.policy, "policy");
      const vOk = Number.isInteger(pol.version) && pol.version >= 0;
      const parsed = PolicyParams.safeParse(pol.params);
      const issues = parsed.success ? "" : ` issues=${parsed.error.issues.map((i) => i.message).join("; ")}`;
      return { passed: vOk && parsed.success, detail: `version=${pol.version} schemaValid=${parsed.success}${issues}` };
    }),
  );
  add(
    run("trading_halted", () => {
      const pp = params(ctx);
      return {
        passed: pp.trading_halted === false && pp.flatten_now === false,
        detail: `policy.trading_halted=${pp.trading_halted} policy.flatten_now=${pp.flatten_now}`,
      };
    }),
  );
  add(
    run("entries_suspended", () => ({
      passed: need(ctx.entriesSuspended, "entriesSuspended") === false,
      detail: `entriesSuspended=${ctx.entriesSuspended}`,
    })),
  );
  add(
    run("daily_loss_limit", () => {
      const pp = params(ctx);
      const pnl = eqNow().sub(eqStart());
      const base = eqBase();
      const limitUsd = base.mul(pp.daily_loss_limit_pct).div(100);
      return {
        passed: pnl.gt(limitUsd.neg()),
        detail: `sessionPnl=${fmt(pnl)} (equity ${fmt(eqNow())} - startOfSession ${fmt(eqStart())}); block at <= -${pp.daily_loss_limit_pct}% x equityBase ${fmt(base)} = -${fmt(limitUsd)}`,
      };
    }),
  );
  add(
    run("drawdown_limit", () => {
      const pp = params(ctx);
      const floor = D(IMMUTABLE.initialCapitalUsd).mul(100 - pp.drawdown_halt_pct).div(100);
      return {
        passed: eqNow().gt(floor),
        detail: `equity=${fmt(eqNow())}; entries blocked at <= ${100 - pp.drawdown_halt_pct}% x initialCapital ${IMMUTABLE.initialCapitalUsd} = ${fmt(floor)}`,
      };
    }),
  );
  add(
    run("pilot_window", () => {
      const s = need(ctx.session, "session");
      const ok = s.date >= IMMUTABLE.pilotStartSession && s.date <= IMMUTABLE.pilotEndSession;
      return { passed: ok, detail: `session=${s.date} pilot=${IMMUTABLE.pilotStartSession}..${IMMUTABLE.pilotEndSession}` };
    }),
  );
  add(
    run("market_open", () => {
      const now = validNow(ctx);
      const s = need(ctx.session, "session");
      const open = utc(s.openUtc, "session.openUtc");
      const close = utc(s.closeUtc, "session.closeUtc");
      const isOpen = need(need(ctx.clock, "clock").isOpen, "clock.isOpen");
      const today = dateIn(now, ET);
      const ok = isOpen === true && today === s.date && now >= open && now < close;
      return {
        passed: ok,
        detail: `clock.isOpen=${isOpen} nowEtDate=${today} session=${s.date} now=${now.toISOString()} open=${open.toISOString()} close=${close.toISOString()}`,
      };
    }),
  );
  add(
    run("entry_window", () => {
      const now = validNow(ctx);
      const s = need(ctx.session, "session");
      const [ws, we] = params(ctx).entry_window_et;
      const end = s.date === IMMUTABLE.pilotEndSession && FINAL_SESSION_ENTRY_CUTOFF_ET < we ? FINAL_SESSION_ENTRY_CUTOFF_ET : we;
      const from = zonedToUtc(s.date, ws, ET);
      const to = zonedToUtc(s.date, end, ET);
      return {
        passed: now >= from && now <= to,
        detail: `now=${now.toISOString()} window=${ws}-${end} ET (${from.toISOString()}..${to.toISOString()})${end !== we ? " final-session cutoff" : ""}`,
      };
    }),
  );
  add(
    run("deadline_runway", () => {
      const now = validNow(ctx);
      const s = need(ctx.session, "session");
      const close = utc(s.closeUtc, "session.closeUtc");
      const strictest = new Date(close.getTime() - HOLD_DEADLINE_BEFORE_CLOSE_MIN * MIN);
      const hold = ctx.positionDeadlineUtc ? utc(ctx.positionDeadlineUtc, "positionDeadlineUtc") : strictest;
      const eff = effectiveDeadline(hold);
      const runwayMin = (eff.getTime() - now.getTime()) / MIN;
      return {
        passed: runwayMin >= MIN_RUNWAY_MIN,
        detail: `effectiveDeadline=${eff.toISOString()} (hold ${hold.toISOString()}${ctx.positionDeadlineUtc ? "" : " = session close - 20 min, positionDeadlineUtc not supplied"}) runway=${runwayMin.toFixed(1)} min, min ${MIN_RUNWAY_MIN}`,
      };
    }),
  );
  add(
    run("evidence_present", () => ({
      passed: need(ctx.hasVerifiedEvidence, "hasVerifiedEvidence") === true,
      detail: `hasVerifiedEvidence=${ctx.hasVerifiedEvidence} (requireNewsEvidence=${IMMUTABLE.requireNewsEvidence})`,
    })),
  );
  add(
    run("written_reason", () => {
      const r = (p.rationale ?? "").trim();
      return { passed: r.length >= 10, detail: `rationaleLength=${r.length} min 10` };
    }),
  );
  add(
    run("symbol_allowed", () => {
      const pp = params(ctx);
      const blocked = pp.blocked_symbols.map(sym).includes(symbol);
      const allowList = pp.allowed_symbols_only;
      const inAllow = allowList === null || allowList.map(sym).includes(symbol);
      return {
        passed: symbol.length > 0 && !blocked && inAllow,
        detail: `symbol=${symbol} blocked=${blocked} allowedOnly=${allowList === null ? "any" : allowList.join(",")}`,
      };
    }),
  );
  add(
    run("asset_tradable", () => {
      const a = need(ctx.asset, "asset");
      const pp = params(ctx);
      const ask = dec(need(ctx.quote, "quote").ask, "quote.ask");
      const exOk = a.exchange === undefined ? true : (ALLOWED_EXCHANGES as readonly string[]).includes(a.exchange.toUpperCase());
      const ok = sym(a.symbol) === symbol && a.tradable === true && String(a.status).toLowerCase() === "active" && exOk && ask.gte(pp.min_price);
      return {
        passed: ok,
        detail: `asset=${a.symbol} tradable=${a.tradable} status=${a.status} exchange=${a.exchange ?? "not supplied"} ask=${fmt(ask)} minPrice=${pp.min_price}`,
      };
    }),
  );
  add(
    run("not_halted", () => {
      const halted = need(ctx.haltedSymbols, "haltedSymbols").map(sym).includes(symbol);
      return { passed: !halted, detail: `symbol=${symbol} onHaltList=${halted} (${ctx.haltedSymbols.length} halted)` };
    }),
  );
  add(
    run("quote_fresh", () => {
      const now = validNow(ctx);
      const q = need(ctx.quote, "quote");
      const at = utc(q.at, "quote.at");
      const ageSec = (now.getTime() - at.getTime()) / 1000;
      const ok = sym(q.symbol) === symbol && q.feed !== "delayed_sip" && ageSec <= ENTRY_QUOTE_MAX_AGE_SEC && ageSec >= -QUOTE_FUTURE_SKEW_SEC;
      return { passed: ok, detail: `quote=${q.symbol} feed=${q.feed} age=${ageSec.toFixed(1)}s max ${ENTRY_QUOTE_MAX_AGE_SEC}s` };
    }),
  );
  add(
    run("quote_sane", () => {
      const q = need(ctx.quote, "quote");
      const bid = dec(q.bid, "quote.bid");
      const ask = dec(q.ask, "quote.ask");
      const last = dec(q.last, "quote.last");
      if (!bid.gt(0) || !ask.gt(bid) || !last.gt(0))
        return { passed: false, detail: `bid=${bid} ask=${ask} last=${last}: need bid>0, ask>bid, last>0` };
      const mid = bid.add(ask).div(2);
      const spreadBps = ask.sub(bid).div(mid).mul(10_000);
      const askVsLastPct = ask.sub(last).abs().div(last).mul(100);
      const waived = spreadBps.gt(MAX_SPREAD_BPS) && iexSpreadWaived(ctx.adv20Usd);
      return {
        passed: (spreadBps.lte(MAX_SPREAD_BPS) || waived) && askVsLastPct.lte(ASK_VS_LAST_MAX_PCT),
        detail:
          `bid=${bid} ask=${ask} last=${last} spread=${fmt(spreadBps, 1)}bps max ${MAX_SPREAD_BPS}` +
          (waived ? ` (waived: IEX-only quote, adv20 ${ctx.adv20Usd} >= ${IEX_SPREAD_WAIVER_ADV_USD})` : "") +
          `; |ask-last|=${fmt(askVsLastPct, 2)}% max ${ASK_VS_LAST_MAX_PCT}%`,
      };
    }),
  );
  add(
    run("order_shape", () => ({
      passed: p.side === "buy" && p.orderType === "limit" && p.limitPrice !== undefined && p.limitPrice !== null && limit().gt(0),
      detail: `side=${p.side} type=${p.orderType} limitPrice=${p.limitPrice ?? "none"} (entries: limit buy only)`,
    })),
  );
  add(
    run("qty_whole_positive", () => {
      const q = qty();
      return { passed: q.isInteger() && q.gte(1), detail: `qty=${p.qty} must be an integer >= 1` };
    }),
  );
  add(
    run("limit_price_band", () => {
      const ask = dec(need(ctx.quote, "quote").ask, "quote.ask");
      const lp = limit();
      const pStar = conservative(ask);
      return {
        passed: lp.gte(ask) && lp.lte(pStar),
        detail: `limit=${lp} band=[ask ${ask}, P* ${fmt(pStar, 4)}] (P* = ask x ${1 + PRICE_BUFFER_PCT / 100})`,
      };
    }),
  );
  add(
    run("notional_cap", () => {
      const pp = params(ctx);
      const notional = qty().mul(limit());
      const cap = eqBase().mul(pp.target_position_pct[1]).div(100);
      return {
        passed: notional.lte(cap),
        detail: `notional=${fmt(notional)} (qty ${p.qty} x limit ${p.limitPrice}) <= maxTarget ${pp.target_position_pct[1]}% x equityBase ${fmt(eqBase())} = ${fmt(cap)}`,
      };
    }),
  );
  add(
    run("per_symbol_exposure", () => {
      const pp = params(ctx);
      const capPct = Math.min(derivedLimits(pp).entryCapPct, IMMUTABLE.absolutePositionCeilingPct);
      const ask = ctx.quote && sym(ctx.quote.symbol) === symbol ? dec(ctx.quote.ask, "quote.ask") : null;
      let posValue = D(0);
      for (const pos of need(ctx.positions, "positions").filter((x) => sym(x.symbol) === symbol)) {
        const mv = dec(pos.marketValue, `position ${pos.symbol}.marketValue`).abs();
        const atAsk = ask ? dec(pos.qty, `position ${pos.symbol}.qty`).abs().mul(ask) : D(0);
        posValue = posValue.add(Decimal.max(mv, atAsk));
      }
      const pending = openBuys()
        .filter((o) => sym(o.symbol) === symbol)
        .reduce((acc, o) => acc.add(pendingBuy(o)), D(0));
      const mine = newConservative();
      const total = posValue.add(pending).add(mine);
      const base = eqBase();
      const cap = base.mul(capPct).div(100);
      return {
        passed: total.lte(cap),
        detail: `position ${fmt(posValue)} + openBuys ${fmt(pending)} + thisOrder ${fmt(mine)} (at limit x ${1 + PRICE_BUFFER_PCT / 100}) = ${fmt(total)} = ${fmt(total.div(base).mul(100), 3)}% of equityBase ${fmt(base)} (min(equity ${fmt(eqNow())}, startOfSession ${fmt(eqStart())})); cap ${capPct}% = ${fmt(cap)}`,
      };
    }),
  );
  add(
    run("cash_reserve", () => {
      const pp = params(ctx);
      const cash = dec(need(ctx.account, "account").cash, "account.cash");
      const pending = openBuys().reduce((acc, o) => acc.add(pendingBuy(o)), D(0));
      const mine = newConservative();
      const projected = cash.sub(pending).sub(mine);
      const reservePct = Math.max(pp.cash_reserve_pct, IMMUTABLE.minCashFloorPct);
      const base = eqBase();
      const required = base.mul(reservePct).div(100);
      return {
        passed: projected.gte(required) && projected.gte(0),
        detail: `cash ${fmt(cash)} - openBuys ${fmt(pending)} - thisOrder ${fmt(mine)} = ${fmt(projected)}; required >= max(${pp.cash_reserve_pct}%, floor ${IMMUTABLE.minCashFloorPct}%) x equityBase ${fmt(base)} = ${fmt(required)} (cash, never buying power)`,
      };
    }),
  );
  add(
    run("no_leverage", () => {
      const a = need(ctx.account, "account");
      const cash = dec(a.cash, "account.cash");
      const lmv = dec(a.longMarketValue, "account.longMarketValue");
      const equity = eqNow();
      const pending = openBuys().reduce((acc, o) => acc.add(pendingBuy(o)), D(0));
      const gross = lmv.add(pending).add(newConservative());
      const maxGross = equity.mul(IMMUTABLE.maxLeverage);
      return {
        passed: cash.gte(0) && gross.lte(maxGross),
        detail: `cash=${fmt(cash)} >= 0; gross after order ${fmt(gross)} (longMV ${fmt(lmv)} + openBuys ${fmt(pending)} + this) <= ${IMMUTABLE.maxLeverage}x equity ${fmt(maxGross)}; account.multiplier=${a.multiplier} shortingEnabled=${a.shortingEnabled}`,
      };
    }),
  );
  add(
    run("max_open_positions", () => {
      const pp = params(ctx);
      const held = new Set(
        need(ctx.positions, "positions")
          .filter((x) => !dec(x.qty, `position ${x.symbol}.qty`).isZero())
          .map((x) => sym(x.symbol)),
      );
      const pendingEntries = new Set(openBuys().map((o) => sym(o.symbol)).filter((s) => !held.has(s)));
      const count = held.size + pendingEntries.size;
      return {
        passed: count + 1 <= pp.max_open_positions,
        detail: `open positions ${held.size} + pending entries ${pendingEntries.size} + this 1 = ${count + 1} <= max ${pp.max_open_positions}`,
      };
    }),
  );
  add(
    run("max_new_entries", () => {
      const pp = params(ctx);
      const n = need(ctx.sessionEntriesSoFar, "sessionEntriesSoFar");
      return {
        passed: Number.isInteger(n) && n >= 0 && n + 1 <= pp.max_new_entries_per_session,
        detail: `entries this session ${n} + this 1 <= max ${pp.max_new_entries_per_session}`,
      };
    }),
  );
  add(
    run("no_duplicate", () => {
      const held = heldQty(ctx, symbol);
      const orders = need(ctx.openOrders, "openOrders").filter((o) => sym(o.symbol) === symbol).length;
      return { passed: held.isZero() && orders === 0, detail: `symbol=${symbol} heldQty=${held} openOrders=${orders} (no pyramiding)` };
    }),
  );
  add(
    run("long_only", () => {
      const shorts = need(ctx.positions, "positions").filter((x) => dec(x.qty, `position ${x.symbol}.qty`).isNegative());
      return {
        passed: p.side === "buy" && shorts.length === 0,
        detail: `side=${p.side}; short positions in account: ${shorts.length ? shorts.map((s) => `${s.symbol} ${s.qty}`).join(",") : "none"}`,
      };
    }),
  );
  return checks;
}

// ---------- exit / stop / trim checks (risk-reducing: never blocked by entry rules) ----------

function exitChecks(p: OrderProposal, ctx: RiskContext): RiskCheck[] {
  const symbol = sym(p.symbol ?? "");
  const checks: RiskCheck[] = [paperOnly(ctx), accountIdentity(ctx)];
  if (p.purpose === "cancel_stop") return checks; // cancelling adds no exposure

  checks.push(
    run("no_short", () => {
      const held = heldQty(ctx, symbol);
      // sell reduces a long; buy may only cover an existing short. Never flips sign.
      const ok = (p.side === "sell" && held.gt(0)) || (p.side === "buy" && held.lt(0));
      return { passed: ok, detail: `side=${p.side} heldQty=${held} (sell needs a long, buy only covers a short)` };
    }),
  );
  checks.push(
    run("exit_qty_within_held", () => {
      const q = dec(p.qty, "proposal.qty");
      const held = heldQty(ctx, symbol).abs();
      const reserved = need(ctx.openOrders, "openOrders")
        .filter((o) => sym(o.symbol) === symbol && o.side === p.side)
        .reduce((acc, o) => acc.add(dec(o.openQty, `openOrder ${o.symbol}.openQty`)), D(0));
      return {
        passed: q.gt(0) && q.add(reserved).lte(held),
        detail: `qty ${q} + reserved by other open ${p.side}s ${reserved} = ${q.add(reserved)} <= held ${held}`,
      };
    }),
  );
  return checks;
}

const EXIT_PURPOSES = new Set(["exit", "stop", "trim", "cancel_stop"]);

/** Evaluate one order proposal. Approved only if every applicable check passes. */
export function evaluate(p: OrderProposal, ctx: RiskContext): RiskDecision {
  let checks: RiskCheck[];
  if (p?.purpose === "entry") checks = entryChecks(p, ctx);
  else if (p && EXIT_PURPOSES.has(p.purpose)) checks = exitChecks(p, ctx);
  else checks = [{ check: "purpose", passed: false, detail: `unknown purpose ${String(p?.purpose)}` }];

  const now = ctx?.now instanceof Date && !Number.isNaN(ctx.now.getTime()) ? ctx.now : new Date(0);
  return {
    approved: checks.length > 0 && checks.every((c) => c.passed),
    checks,
    policyVersion: typeof ctx?.policy?.version === "number" ? ctx.policy.version : -1,
    evaluatedAt: now.toISOString(),
  };
}
