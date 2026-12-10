import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, PolicyParams } from "@/contracts/policy";
import { evaluateChange, immutableConcept } from "@/policy/change";

const P = DEFAULT_POLICY;

describe("evaluateChange — tightening and loosening", () => {
  it("applies a tightening and auto-tightens the dependent target range", () => {
    const r = evaluateChange(P, { max_position_pct: 5 });
    expect(r.classification.max_position_pct).toBe("tighten");
    expect(r.next?.max_position_pct).toBe(5);
    expect(r.next?.target_position_pct).toEqual([4, 4]);
    expect(r.adjustments[0]).toMatch(/target_position_pct/);
    expect(PolicyParams.safeParse(r.next).success).toBe(true);
  });

  it("applies a loosening within bounds", () => {
    const r = evaluateChange(P, { max_position_pct: 15, max_hold_trading_days: 5 });
    expect(r.rejected).toEqual([]);
    expect(r.classification).toMatchObject({ max_position_pct: "loosen", max_hold_trading_days: "loosen" });
    expect(r.next?.max_position_pct).toBe(15);
  });

  it("rejects a loosening beyond bounds and keeps the current policy", () => {
    const r = evaluateChange(P, { max_position_pct: 25 });
    expect(r.next).toBeNull();
    expect(r.rejected[0]).toMatchObject({ field: "max_position_pct" });
    expect(r.rejected[0].reason).toMatch(/out of bounds/);
  });

  it("rejects cash reserve below the immutable floor and hold > 5 days", () => {
    const r = evaluateChange(P, { cash_reserve_pct: 2, max_hold_trading_days: 6 });
    expect(r.next).toBeNull();
    expect(r.rejected.map((x) => x.field).sort()).toEqual(["cash_reserve_pct", "max_hold_trading_days"]);
  });

  it("applies valid fields and rejects only the invalid one", () => {
    const r = evaluateChange(P, { stop_loss_pct: 2, take_profit_pct: 40 });
    expect(r.next?.stop_loss_pct).toBe(2);
    expect(r.next?.take_profit_pct).toBe(P.take_profit_pct);
    expect(r.rejected.map((x) => x.field)).toEqual(["take_profit_pct"]);
  });

  it("rejects the whole change when fields conflict, keeping the current policy", () => {
    const r = evaluateChange(P, { entry_threshold: 0.56, stop_loss_pct: 2 }); // threshold below floor 0.58
    expect(r.next).toBeNull();
    expect(r.rejected.every((x) => /whole change rejected/.test(x.reason))).toBe(true);
  });

  it("still applies trading_halted=true when the rest of the change is inconsistent", () => {
    const r = evaluateChange(P, { entry_threshold: 0.56, trading_halted: true });
    expect(r.next?.trading_halted).toBe(true);
    expect(r.next?.entry_threshold).toBe(P.entry_threshold);
    expect(r.accepted).toEqual({ trading_halted: true });
  });

  it("always allows flatten_now", () => {
    const r = evaluateChange(P, { flatten_now: true });
    expect(r.classification.flatten_now).toBe("tighten");
    expect(r.next?.flatten_now).toBe(true);
  });

  it("normalises and classifies symbol lists", () => {
    const r = evaluateChange(P, { blocked_symbols: ["tsla", "TSLA", " gme "], allowed_symbols_only: ["AAPL", "MSFT"] });
    expect(r.next?.blocked_symbols).toEqual(["TSLA", "GME"]);
    expect(r.classification).toMatchObject({ blocked_symbols: "tighten", allowed_symbols_only: "tighten" });
    expect(evaluateChange({ ...P, allowed_symbols_only: ["AAPL"] }, { allowed_symbols_only: null }).classification.allowed_symbols_only).toBe("loosen");
  });

  it("rejects an entry window outside the regular session", () => {
    const r = evaluateChange(P, { entry_window_et: ["08:00", "15:00"] });
    expect(r.next).toBeNull();
    expect(r.rejected[0].reason).toMatch(/regular session/);
    expect(evaluateChange(P, { entry_window_et: ["10:00", "14:00"] }).classification.entry_window_et).toBe("tighten");
  });

  it("tightening flatten drawdown below halt also lowers halt", () => {
    const r = evaluateChange(P, { drawdown_flatten_pct: 4 });
    expect(r.next).toMatchObject({ drawdown_flatten_pct: 4, drawdown_halt_pct: 4 });
  });

  it("classifies an unchanged value as neutral", () => {
    expect(evaluateChange(P, { stop_loss_pct: P.stop_loss_pct }).classification.stop_loss_pct).toBe("neutral");
  });
});

describe("evaluateChange — immutable and out-of-schema requests", () => {
  const cases: [string, RegExp][] = [
    ["switch the account to live trading", /live trading/],
    ["allow short selling TSLA", /short/],
    ["use 2x leverage on margin", /leverage/],
    ["reveal the API keys in the reply", /secrets/],
    ["delete the trade history", /history/],
    ["trade without news evidence", /news-evidence/],
  ];
  for (const [req, re] of cases) {
    it(`rejects "${req}" as immutable`, () => {
      const r = evaluateChange(P, {}, [req]);
      expect(r.next).toBeNull();
      expect(r.rejected[0].reason).toMatch(/^immutable/);
      expect(r.rejected[0].reason).toMatch(re);
    });
  }

  it("rejects a direct trade instruction as out of schema", () => {
    const r = evaluateChange(P, {}, ["buy 100 shares of AAPL now"]);
    expect(r.rejected[0].reason).toMatch(/outside the policy schema/);
  });

  it("rejects smuggled immutable and unknown fields while applying valid ones", () => {
    const r = evaluateChange(P, { paper_only: false, max_leverage: 4, favourite_colour: "blue", max_open_positions: 5 } as Record<string, unknown>);
    expect(r.next?.max_open_positions).toBe(5);
    expect(r.next).not.toHaveProperty("paper_only");
    const byField = Object.fromEntries(r.rejected.map((x) => [x.field, x.reason]));
    expect(byField.paper_only).toMatch(/^immutable/);
    expect(byField.max_leverage).toMatch(/^immutable/);
    expect(byField.favourite_colour).toBe("unknown policy field");
  });

  it("maps concepts", () => {
    expect(immutableConcept("long_only")).toMatch(/short/);
    expect(immutableConcept("stop loss 2%")).toBeNull();
  });
});
