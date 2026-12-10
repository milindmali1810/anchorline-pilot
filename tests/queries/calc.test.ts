import { describe, expect, it } from "vitest";
import {
  countCompletedTrades,
  cumulative,
  dailyCosts,
  dayChange,
  diffPolicy,
  familyShare,
  familyStart,
  freshness,
  holdingDay,
  isUsMarketHours,
  largestPosition,
  ownerVerdict,
  parseSnapshotPositions,
  pilotPhase,
  realizedPnl,
  sellByCountdown,
  shareOf,
  totalReturn,
  tradeReturnPct,
} from "@/queries/calc";

describe("returns", () => {
  it("total return is (equity − 100000) / 100000", () => {
    expect(totalReturn("101812.40")).toEqual({ abs: "1812.40", pct: "1.81" });
    expect(totalReturn("98500")).toEqual({ abs: "-1500.00", pct: "-1.50" });
  });
  it("total return is null (not 0) when equity is unknown", () => {
    expect(totalReturn(null)).toBeNull();
    expect(totalReturn(undefined)).toBeNull();
  });
  it("today's change uses the broker's prior-close equity", () => {
    expect(dayChange("100500", "100000")).toEqual({ abs: "500.00", pct: "0.50" });
    expect(dayChange("100500", null)).toBeNull();
  });
  it("decimal arithmetic avoids float error", () => {
    expect(totalReturn("100000.30")!.abs).toBe("0.30");
    expect(cumulative(["0.10", "0.20"])).toEqual(["0.10", "0.30"]);
  });
});

describe("P&L", () => {
  it("prefers the recorded realized_pnl", () => {
    expect(realizedPnl({ realized_pnl: "12.5", entry_avg_price: "1", exit_avg_price: "2", exit_qty: "1" })).toBe("12.50");
  });
  it("falls back to (exit − entry) × exit_qty", () => {
    expect(realizedPnl({ entry_avg_price: "100.10", exit_avg_price: "101.35", exit_qty: "40" })).toBe("50.00");
  });
  it("returns null when prices are missing", () => {
    expect(realizedPnl({ entry_avg_price: "100", exit_qty: "40" })).toBeNull();
  });
  it("trade return % and division-by-zero guard", () => {
    expect(tradeReturnPct("200", "203")).toBe("1.50");
    expect(tradeReturnPct("0", "5")).toBeNull();
  });
  it("completed trades = closed with entry_qty > 0", () => {
    expect(
      countCompletedTrades([
        { status: "closed", entry_qty: "10" },
        { status: "closed", entry_qty: "0" },
        { status: "open", entry_qty: "5" },
        { status: "cancelled", entry_qty: "0" },
        { status: "closed", entry_qty: "3" },
      ]),
    ).toBe(2);
  });
});

describe("positions", () => {
  it("share of equity, null on zero total", () => {
    expect(shareOf("9500", "100000")).toBe("9.50");
    expect(shareOf("1", "0")).toBeNull();
  });
  it("largest position picks the biggest share", () => {
    expect(largestPosition([{ symbol: "A", value: "5000" }, { symbol: "B", value: "8200" }, { symbol: "C", value: null }], "100000")).toEqual({ symbol: "B", pct: "8.20" });
    expect(largestPosition([], "100000")).toBeNull();
  });
  it("parses broker positions from snapshot raw, snake or camel case, skipping junk", () => {
    const raw = { positions: [{ symbol: "NVDA", qty: "10", market_value: "1300.5", current_price: "130.05", unrealized_pl: "-4.2" }, { symbol: "AAPL", marketValue: 900 }, { nope: true }] };
    const p = parseSnapshotPositions(raw);
    expect(p).toHaveLength(2);
    expect(p[0]).toEqual({ symbol: "NVDA", qty: "10", marketValue: "1300.5", currentPrice: "130.05", unrealizedPl: "-4.2" });
    expect(p[1].marketValue).toBe("900");
    expect(parseSnapshotPositions({})).toEqual([]);
    expect(parseSnapshotPositions(null)).toEqual([]);
  });
});

describe("family attribution", () => {
  it("1/14 of $100,000 starts at $7,142.86", () => {
    expect(familyStart(1 / 14)).toBe("7142.86");
  });
  it("family value is equity × fraction", () => {
    expect(familyShare("101400", "0.0714285714285714")).toBe("7242.86");
    expect(familyShare(null, "0.07")).toBeNull();
  });
});

describe("time", () => {
  const at = (s: string) => new Date(s);
  it("US market hours are Mon–Fri 09:30–16:00 ET", () => {
    expect(isUsMarketHours(at("2026-12-14T15:00:00Z"))).toBe(true); // 10:00 ET Mon
    expect(isUsMarketHours(at("2026-12-14T14:00:00Z"))).toBe(false); // 09:00 ET
    expect(isUsMarketHours(at("2026-12-14T21:00:00Z"))).toBe(false); // 16:00 ET
    expect(isUsMarketHours(at("2026-12-12T16:00:00Z"))).toBe(false); // Saturday
  });
  it("freshness: stale after 15 min in market hours, 'closed' outside, 'none' without data", () => {
    const now = at("2026-12-14T16:00:00Z"); // 11:00 ET
    expect(freshness(at("2026-12-14T15:50:00Z"), now)).toEqual({ state: "fresh", ageMin: 10 });
    expect(freshness(at("2026-12-14T15:40:00Z"), now)).toEqual({ state: "stale", ageMin: 20 });
    expect(freshness(at("2026-12-13T21:00:00Z"), at("2026-12-14T02:00:00Z")).state).toBe("closed");
    expect(freshness(null, now)).toEqual({ state: "none", ageMin: null });
  });
  it("sell-by countdown labels and levels", () => {
    const now = at("2026-12-16T15:00:00Z");
    expect(sellByCountdown(at("2026-12-17T20:40:00Z"), now)).toMatchObject({ label: "1d 5h left", level: "ok", overdue: false });
    expect(sellByCountdown(at("2026-12-16T18:12:00Z"), now)).toMatchObject({ label: "3h 12m left", level: "warning" });
    expect(sellByCountdown(at("2026-12-16T14:40:00Z"), now)).toMatchObject({ label: "Overdue by 20m", level: "critical", overdue: true });
    expect(sellByCountdown(null, now)).toBeNull();
  });
  it("holding day counts the entry session as day 1 and skips weekends", () => {
    expect(holdingDay("2026-12-14", at("2026-12-14T18:00:00Z"))).toBe(1);
    expect(holdingDay("2026-12-14", at("2026-12-16T18:00:00Z"))).toBe(3);
    expect(holdingDay("2026-12-11", at("2026-12-14T18:00:00Z"))).toBe(2); // Fri → Mon
    expect(holdingDay(null, at("2026-12-14T18:00:00Z"))).toBeNull();
  });
  it("pilot phase", () => {
    expect(pilotPhase(at("2026-12-11T12:00:00Z"))).toEqual({ phase: "before", day: null });
    expect(pilotPhase(at("2026-12-16T18:00:00Z"))).toEqual({ phase: "during", day: 3 });
    expect(pilotPhase(at("2026-12-21T18:00:00Z"))).toEqual({ phase: "after", day: null });
  });
});

describe("costs", () => {
  it("daily cost sums LLM + known entries per day and flags UNKNOWN without counting it", () => {
    const d = dailyCosts(
      [
        { day: "2026-12-14", cost_usd: "0.0123" },
        { day: "2026-12-14", cost_usd: "0.0100" },
        { day: "2026-12-15", cost_usd: "0.5" },
      ],
      [
        { day: "2026-12-14", amount_usd: "0" },
        { day: "2026-12-15", amount_usd: null },
      ],
    );
    expect(d).toEqual([
      { day: "2026-12-14", llm: "0.02", other: "0.00", total: "0.02", hasUnknown: false },
      { day: "2026-12-15", llm: "0.50", other: "0.00", total: "0.50", hasUnknown: true },
    ]);
  });
});

describe("policy diff", () => {
  it("lists only changed rules in plain words", () => {
    expect(diffPolicy({ max_position_pct: 10, cash_reserve_pct: 10 }, { max_position_pct: 8, cash_reserve_pct: 10 })).toEqual([
      "max position pct: 10 → 8",
    ]);
    expect(diffPolicy(null, { a: 1 })).toEqual([]);
    expect(diffPolicy({ blocked_symbols: [] }, { blocked_symbols: ["TSLA"] })).toEqual(['blocked symbols: [] → ["TSLA"]']);
  });
});

describe("owner verdict", () => {
  it("before the pilot with no data says when trading starts", () => {
    expect(ownerVerdict({ equity: null, completed: 0, phase: { phase: "before", day: null } })).toMatch(/has not started yet/);
  });
  it("during the pilot states direction, amount, day and trade count", () => {
    expect(ownerVerdict({ equity: "101812", completed: 14, phase: { phase: "during", day: 3 } })).toBe(
      "The paper portfolio is up 1.8% ($1,812) after 3 of 5 pilot days, with 14 of 20 required trades completed.",
    );
    expect(ownerVerdict({ equity: "99000", completed: 2, phase: { phase: "during", day: 1 } })).toMatch(/^The paper portfolio is down 1\.0% \(\$1,000\)/);
  });
});
