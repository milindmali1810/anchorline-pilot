import { describe, expect, it } from "vitest";
import { evaluate } from "@/risk/engine";
import type { RiskDecision } from "@/contracts/trading";
import { account, ctx, entry, et, exitP, policyV, pos, session } from "./fixtures";

const check = (d: RiskDecision, id: string) => {
  const c = d.checks.find((x) => x.check === id);
  if (!c) throw new Error(`check ${id} not present: ${d.checks.map((x) => x.check).join(",")}`);
  return c;
};
const failed = (d: RiskDecision) => d.checks.filter((c) => !c.passed).map((c) => c.check);

const ENTRY_CHECK_IDS = [
  "paper_only", "account_identity", "account_status", "policy_version", "trading_halted", "entries_suspended",
  "daily_loss_limit", "drawdown_limit", "pilot_window", "market_open", "entry_window", "deadline_runway",
  "evidence_present", "written_reason", "symbol_allowed", "asset_tradable", "not_halted", "quote_fresh",
  "quote_sane", "order_shape", "qty_whole_positive", "limit_price_band", "notional_cap", "per_symbol_exposure",
  "cash_reserve", "no_leverage", "max_open_positions", "max_new_entries", "no_duplicate", "long_only",
];

describe("risk engine: baseline", () => {
  it("approves a compliant entry and runs every check in order", () => {
    const d = evaluate(entry(), ctx());
    expect(failed(d)).toEqual([]);
    expect(d.approved).toBe(true);
    expect(d.checks.map((c) => c.check)).toEqual(ENTRY_CHECK_IDS);
    expect(d.policyVersion).toBe(1);
    expect(d.evaluatedAt).toBe("2026-12-14T16:00:00.000Z");
  });
  it("every check carries numeric detail an auditor can recompute", () => {
    const d = evaluate(entry(), ctx());
    expect(check(d, "per_symbol_exposure").detail).toContain("thisOrder 5040.08");
    expect(check(d, "cash_reserve").detail).toContain("= 94959.92");
  });
  it("rejects an unknown purpose", () => {
    const d = evaluate({ ...entry(), purpose: "yolo" as never }, ctx());
    expect(d.approved).toBe(false);
  });
});

describe("paper / identity / account", () => {
  it("blocks a live trading host", () => {
    const d = evaluate(entry(), ctx({ tradingHost: "https://api.alpaca.markets" }));
    expect(d.approved).toBe(false);
    expect(check(d, "paper_only").passed).toBe(false);
  });
  it("blocks the wrong account number", () => {
    const d = evaluate(entry(), ctx({ account: account({ accountNumber: "PA-OTHER" }) }));
    expect(check(d, "account_identity").passed).toBe(false);
  });
  it("blocks a trading-blocked account", () => {
    const d = evaluate(entry(), ctx({ account: account({ tradingBlocked: true }) }));
    expect(check(d, "account_status").passed).toBe(false);
  });
  it("blocks an invalid policy", () => {
    const d = evaluate(entry(), ctx({ policy: policyV({ cash_reserve_pct: 1 }) }));
    expect(check(d, "policy_version").passed).toBe(false);
  });
});

describe("per-symbol exposure", () => {
  it("blocks an order that would exceed the 9% entry cap (10% rule)", () => {
    const d = evaluate(entry({ qty: "200" }), ctx()); // 200 x 50.15 x 1.005 = 10080.15 > 9000
    expect(d.approved).toBe(false);
    expect(check(d, "per_symbol_exposure").passed).toBe(false);
    expect(check(d, "per_symbol_exposure").detail).toContain("= 10080.15");
  });
  it("counts the existing position AND open buy orders (aggregate exposure)", () => {
    const base = { positions: [pos("XYZ", "120", "50")] }; // 6000
    const without = evaluate(entry({ qty: "30" }), ctx(base)); // 6000 + 1512.02 = 7512.02
    expect(check(without, "per_symbol_exposure").passed).toBe(true);
    const withPending = evaluate(
      entry({ qty: "30" }),
      ctx({ ...base, openOrders: [{ symbol: "XYZ", side: "buy", openQty: "30", limitPrice: "50.15" }] }),
    ); // 6000 + 1512.0225 + 1512.0225 = 9024.045 > 9000
    expect(check(withPending, "per_symbol_exposure").passed).toBe(false);
    expect(check(withPending, "per_symbol_exposure").detail).toContain("= 9024.04");
    expect(check(withPending, "no_duplicate").passed).toBe(false); // no pyramiding either
  });
  it("measures against the LOWER of current and start-of-session equity", () => {
    // equity fell to 97,000: cap = 9% x 97,000 = 8,730. 172 sh -> 8,668.93 ok; 175 sh -> 8,820.13 blocked
    const c = ctx({ account: account({ equity: "97000", cash: "97000" }) });
    expect(check(evaluate(entry({ qty: "172" }), c), "per_symbol_exposure").passed).toBe(true);
    const d = evaluate(entry({ qty: "175" }), c);
    expect(check(d, "per_symbol_exposure").passed).toBe(false);
    expect(check(d, "per_symbol_exposure").detail).toContain("equityBase 97000.00");
  });
  it("does not let intraday equity gains raise the cap above start-of-session", () => {
    const c = ctx({ account: account({ equity: "103000", cash: "103000" }) });
    const d = evaluate(entry({ qty: "179" }), c); // 179 x 50.40075 = 9021.73 > 9% x 100,000
    expect(check(d, "per_symbol_exposure").passed).toBe(false);
  });
});

describe("cash", () => {
  it("blocks when projected cash would fall below the 10% reserve", () => {
    const d = evaluate(entry(), ctx({ account: account({ cash: "12000" }) })); // 12000 - 5040.08 = 6959.92 < 10000
    expect(check(d, "cash_reserve").passed).toBe(false);
  });
  it("two concurrent orders compete for the same cash: the second is blocked", () => {
    const c = { account: account({ cash: "20000" }) };
    const first = evaluate(entry(), ctx(c));
    expect(first.approved).toBe(true);
    const second = evaluate(
      entry({ symbol: "ABC" }),
      ctx({ ...c, openOrders: [{ symbol: "XYZ", side: "buy", openQty: "100", limitPrice: "50.15" }] }, "ABC"),
    ); // 20000 - 5040.08 - 5040.08 = 9919.85 < 10000
    expect(second.approved).toBe(false);
    expect(failed(second)).toEqual(["cash_reserve"]);
  });
  it("uses cash, never buying power (no leverage with negative cash)", () => {
    const d = evaluate(entry(), ctx({ account: account({ cash: "-500", equity: "100000" }) }));
    expect(check(d, "no_leverage").passed).toBe(false);
    expect(check(d, "cash_reserve").passed).toBe(false);
  });
  it("fails closed on an open buy with no limit price in another symbol", () => {
    const d = evaluate(entry(), ctx({ openOrders: [{ symbol: "ABC", side: "buy", openQty: "10", limitPrice: null }] }));
    expect(check(d, "cash_reserve").passed).toBe(false);
    expect(check(d, "cash_reserve").detail).toMatch(/^missing:/);
  });
});

describe("shorts / quantity / price", () => {
  it("blocks a sell proposed as an entry (short attempt)", () => {
    const d = evaluate(entry({ side: "sell" }), ctx());
    expect(check(d, "long_only").passed).toBe(false);
    expect(check(d, "order_shape").passed).toBe(false);
  });
  it("blocks entries while any short exists", () => {
    const d = evaluate(entry(), ctx({ positions: [pos("ABC", "-10", "20")] }));
    expect(check(d, "long_only").passed).toBe(false);
  });
  it.each(["0", "1.5", "-3", "abc"])("blocks qty %s", (qty) => {
    const d = evaluate(entry({ qty }), ctx());
    expect(d.approved).toBe(false);
    expect(check(d, "qty_whole_positive").passed).toBe(false);
  });
  it("blocks a limit outside [ask, ask x 1.005]", () => {
    expect(check(evaluate(entry({ limitPrice: "50.30" }), ctx()), "limit_price_band").passed).toBe(false);
    expect(check(evaluate(entry({ limitPrice: "49.95" }), ctx()), "limit_price_band").passed).toBe(false);
  });
  it("blocks a market-order entry", () => {
    expect(check(evaluate(entry({ orderType: "market", limitPrice: undefined }), ctx()), "order_shape").passed).toBe(false);
  });
});

describe("quote", () => {
  it("blocks a stale quote (> 60 s) and allows a 30 s one", () => {
    const now = ctx().now;
    const q = (ageS: number) => ({ symbol: "XYZ", bid: "49.98", ask: "50.00", last: "50.00", at: new Date(now.getTime() - ageS * 1000).toISOString(), feed: "iex" as const });
    expect(check(evaluate(entry(), ctx({ quote: q(90) })), "quote_fresh").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ quote: q(30) })), "quote_fresh").passed).toBe(true);
  });
  it("never prices an entry off the delayed SIP feed", () => {
    const c = ctx();
    expect(check(evaluate(entry(), ctx({ quote: { ...c.quote!, feed: "delayed_sip" } })), "quote_fresh").passed).toBe(false);
  });
  it("blocks a spread above 40 bps", () => {
    const c = ctx();
    const d = evaluate(entry(), ctx({ quote: { ...c.quote!, bid: "49.70" } })); // ~60 bps
    expect(check(d, "quote_sane").passed).toBe(false);
  });
  it("waives the 40 bps cap for a stock trading >= $100M a day, but keeps the ask-vs-last bound (D12)", () => {
    const c = ctx();
    const wide = { ...c.quote!, bid: "49.70" }; // ~60 bps
    expect(check(evaluate(entry(), ctx({ quote: wide, adv20Usd: 3.4e9 })), "quote_sane").passed).toBe(true);
    expect(check(evaluate(entry(), ctx({ quote: wide, adv20Usd: 9.9e7 })), "quote_sane").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ quote: wide, adv20Usd: null })), "quote_sane").passed).toBe(false);
    const farAsk = { ...c.quote!, bid: "49.70", ask: "51.50" }; // ask 3% above last
    expect(check(evaluate(entry(), ctx({ quote: farAsk, adv20Usd: 3.4e9 })), "quote_sane").passed).toBe(false);
  });
  it("fails closed with a missing quote", () => {
    const d = evaluate(entry(), ctx({ quote: null }));
    expect(d.approved).toBe(false);
    expect(check(d, "quote_fresh").detail).toBe("missing: quote");
  });
});

describe("windows", () => {
  it("blocks entries before the pilot (11 Dec) and after it (21 Dec)", () => {
    for (const date of ["2026-12-11", "2026-12-21"]) {
      const d = evaluate(entry(), ctx({ session: session(date), now: et(date, "11:00") }));
      expect(check(d, "pilot_window").passed).toBe(false);
    }
  });
  it("blocks entries in the first 5 minutes and after the 15:00 ET cutoff", () => {
    for (const t of ["09:32", "15:05"]) {
      const d = evaluate(entry(), ctx({ now: et("2026-12-14", t) }));
      expect(check(d, "entry_window").passed).toBe(false);
    }
    expect(check(evaluate(entry(), ctx({ now: et("2026-12-14", "14:45") })), "entry_window").passed).toBe(true);
  });
  it("applies the 14:30 ET cutoff on the final session (18 Dec)", () => {
    const d = evaluate(entry(), ctx({ session: session("2026-12-18"), now: et("2026-12-18", "14:45") }));
    expect(check(d, "entry_window").passed).toBe(false);
  });
  it("blocks when the market is closed", () => {
    const c = ctx();
    expect(check(evaluate(entry(), ctx({ clock: { ...c.clock, isOpen: false } })), "market_open").passed).toBe(false);
  });
  it("requires 45 min of runway to the strictest deadline when none is supplied", () => {
    const d = evaluate(entry(), ctx({ now: et("2026-12-14", "14:58"), positionDeadlineUtc: undefined })); // 15:40 - 14:58 = 42 min
    expect(check(d, "deadline_runway").passed).toBe(false);
  });
  it("caps runway at the pilot flat time (18 Dec 15:35 ET)", () => {
    const d = evaluate(
      entry(),
      ctx({ session: session("2026-12-17"), now: et("2026-12-17", "11:00"), positionDeadlineUtc: "2026-12-21T20:40:00Z" }),
    );
    expect(check(d, "deadline_runway").detail).toContain("effectiveDeadline=2026-12-18T20:35:00.000Z");
  });
});

describe("kill switches", () => {
  it("drawdown: blocks entries at 95% of the $100k start, allows just above", () => {
    const at = evaluate(entry(), ctx({ account: account({ equity: "95000" }), startOfSessionEquity: "95000" }));
    expect(check(at, "drawdown_limit").passed).toBe(false);
    const above = evaluate(entry(), ctx({ account: account({ equity: "95000.01" }), startOfSessionEquity: "95000.01" }));
    expect(check(above, "drawdown_limit").passed).toBe(true);
  });
  it("daily loss: blocks at -2% of equity base, allows -1.9%", () => {
    expect(check(evaluate(entry(), ctx({ account: account({ equity: "98000" }) })), "daily_loss_limit").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ account: account({ equity: "98100" }) })), "daily_loss_limit").passed).toBe(true);
  });
  it("policy trading_halted, flatten_now and manual suspension each block entries", () => {
    expect(check(evaluate(entry(), ctx({ policy: policyV({ trading_halted: true }) })), "trading_halted").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ policy: policyV({ flatten_now: true }) })), "trading_halted").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ entriesSuspended: true })), "entries_suspended").passed).toBe(false);
  });
});

describe("eligibility and portfolio limits", () => {
  it("blocks without verified evidence", () => {
    expect(check(evaluate(entry(), ctx({ hasVerifiedEvidence: false })), "evidence_present").passed).toBe(false);
  });
  it("blocks blocked symbols and symbols outside allowed_symbols_only", () => {
    expect(check(evaluate(entry(), ctx({ policy: policyV({ blocked_symbols: ["XYZ"] }) })), "symbol_allowed").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ policy: policyV({ allowed_symbols_only: ["ABC"] }) })), "symbol_allowed").passed).toBe(false);
  });
  it("blocks halted, non-tradable and OTC assets", () => {
    expect(check(evaluate(entry(), ctx({ haltedSymbols: ["xyz"] })), "not_halted").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ asset: { symbol: "XYZ", tradable: false, status: "active" } })), "asset_tradable").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ asset: { symbol: "XYZ", tradable: true, status: "active", exchange: "OTC" } })), "asset_tradable").passed).toBe(false);
  });
  it("enforces max_open_positions and max_new_entries_per_session", () => {
    const ten = Array.from({ length: 10 }, (_, i) => pos(`S${i}`, "10", "10"));
    expect(check(evaluate(entry(), ctx({ positions: ten })), "max_open_positions").passed).toBe(false);
    expect(check(evaluate(entry(), ctx({ sessionEntriesSoFar: 8 })), "max_new_entries").passed).toBe(false);
  });
});

describe("exits are risk-reducing and never blocked by entry rules", () => {
  const hostile = () =>
    ctx({
      positions: [pos("XYZ", "100", "50")],
      entriesSuspended: true,
      policy: policyV({ trading_halted: true }),
      account: account({ equity: "90000", cash: "1000" }),
      quote: null,
      asset: null,
      session: null,
      clock: { isOpen: false, nextClose: "" },
      hasVerifiedEvidence: false,
      now: et("2026-12-14", "15:55"),
    });
  it("approves a full exit while entries are suspended, halted, in drawdown and with no quote", () => {
    const d = evaluate(exitP(), hostile());
    expect(failed(d)).toEqual([]);
    expect(d.approved).toBe(true);
    expect(d.checks.map((c) => c.check)).toEqual(["paper_only", "account_identity", "no_short", "exit_qty_within_held"]);
  });
  it("still blocks an exit on a live host", () => {
    expect(evaluate(exitP(), { ...hostile(), tradingHost: "https://api.alpaca.markets" }).approved).toBe(false);
  });
  it("blocks selling more than held (would go short)", () => {
    const d = evaluate(exitP({ qty: "101" }), hostile());
    expect(check(d, "exit_qty_within_held").passed).toBe(false);
  });
  it("blocks selling a symbol not held", () => {
    expect(check(evaluate(exitP({ symbol: "ABC" }), hostile()), "no_short").passed).toBe(false);
  });
  it("counts shares reserved by a resting stop: cancel the stop first", () => {
    const c = { ...hostile(), openOrders: [{ symbol: "XYZ", side: "sell" as const, openQty: "100", limitPrice: null }] };
    expect(evaluate(exitP(), c).approved).toBe(false);
    expect(evaluate(exitP({ purpose: "cancel_stop" }), c).approved).toBe(true);
  });
  it("allows a trim exit of part of the position", () => {
    expect(evaluate(exitP({ purpose: "trim", qty: "40" }), hostile()).approved).toBe(true);
  });
});
