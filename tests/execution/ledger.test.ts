import { describe, expect, it } from "vitest";
import {
  aggregateFills,
  attributeFills,
  classifyOrderStatus,
  crossCheckPositions,
  entryStillLive,
  nextPositionStatus,
  planPositionUpdate,
  sellableQty,
  type LedgerFill,
} from "@/execution/ledger";
import { makeFill, makePosition } from "./fakes";

const buy = (id: string, qty: string, price: string, t = "2026-12-14T14:35:00Z"): LedgerFill => ({
  id, side: "buy", qty, price, transactionTime: t, purpose: "entry",
});
const sell = (id: string, qty: string, price: string, t = "2026-12-15T15:00:00Z", purpose: LedgerFill["purpose"] = "exit"): LedgerFill => ({
  id, side: "sell", qty, price, transactionTime: t, purpose,
});

describe("aggregateFills", () => {
  it("computes the average entry price with decimal (not float) math", () => {
    // 0.1 + 0.2 style float error would show up here: (3*10.1 + 7*10.2)/10 = 10.17 exactly
    const a = aggregateFills([buy("a", "3", "10.1"), buy("b", "7", "10.2")]);
    expect(a.entryAvgPrice).toBe("10.17");
    expect(a.qty).toBe("10");
  });

  it("rounds a repeating average to 6 dp", () => {
    const a = aggregateFills([buy("a", "1", "10"), buy("b", "1", "10"), buy("c", "1", "10.01")]);
    expect(a.entryAvgPrice).toBe("10.003333");
  });

  it("counts a duplicate activity id once", () => {
    const f = buy("dup", "5", "100");
    const a = aggregateFills([f, f, { ...f }]);
    expect(a.entryQty).toBe("5");
  });

  it("realizes P&L only when flat, from exact notional", () => {
    const partial = aggregateFills([buy("a", "10", "100"), sell("s1", "4", "103.5")]);
    expect(partial.qty).toBe("6");
    expect(partial.realizedPnl).toBeNull();
    const flat = aggregateFills([buy("a", "10", "100"), sell("s1", "4", "103.5"), sell("s2", "6", "99.25")]);
    expect(flat.qty).toBe("0");
    expect(flat.exitAvgPrice).toBe("100.95");
    expect(flat.realizedPnl).toBe("9.5"); // 414 + 595.5 - 1000
  });

  it("flags sells exceeding buys", () => {
    expect(aggregateFills([buy("a", "1", "1"), sell("s", "2", "1")]).oversold).toBe(true);
  });
});

describe("nextPositionStatus", () => {
  const agg = (fills: LedgerFill[]) => aggregateFills(fills);
  it("opening → open on a first (partial) buy fill", () => {
    expect(nextPositionStatus("opening", agg([buy("a", "4", "100")]), true)).toBe("open");
  });
  it("opening stays opening while the entry is live with no fills", () => {
    expect(nextPositionStatus("opening", agg([]), true)).toBe("opening");
  });
  it("opening → cancelled when the entry is dead with zero fills", () => {
    expect(nextPositionStatus("opening", agg([]), false)).toBe("cancelled");
  });
  it("closing stays closing after a partial sell, then closes at qty 0", () => {
    expect(nextPositionStatus("closing", agg([buy("a", "10", "1"), sell("s", "3", "1")]), false)).toBe("closing");
    expect(nextPositionStatus("closing", agg([buy("a", "10", "1"), sell("s", "10", "1")]), false)).toBe("closed");
  });
  it("open → closed directly when a broker-side stop sells everything", () => {
    expect(nextPositionStatus("open", agg([buy("a", "10", "1"), sell("s", "10", "1")]), false)).toBe("closed");
  });
  it("a late fill re-opens a cancelled position; closed is terminal", () => {
    expect(nextPositionStatus("cancelled", agg([buy("a", "1", "1")]), false)).toBe("open");
    expect(nextPositionStatus("closed", agg([buy("a", "1", "1")]), false)).toBe("closed");
  });
});

describe("planPositionUpdate", () => {
  it("sets opened_at and the US/Eastern entry session from the first buy", () => {
    // 01:30 UTC on 15 Dec is 20:30 ET on 14 Dec
    const pos = makePosition();
    const { patch } = planPositionUpdate(pos, [buy("a", "2", "50", "2026-12-15T01:30:00.000Z")], false);
    expect(patch).toMatchObject({ status: "open", qty: "2", entryAvgPrice: "50", openedAt: "2026-12-15T01:30:00.000Z", entrySession: "2026-12-14" });
  });

  it("closes with realized P&L, closed_at and stop_loss reason when the stop filled", () => {
    const pos = makePosition({ status: "open", stopOrderId: "stop-1", openedAt: "2026-12-14T14:35:00Z", entrySession: "2026-12-14" });
    const fills = [buy("a", "10", "100"), sell("s", "10", "97", "2026-12-14T16:00:00.000Z", "stop")];
    const { patch } = planPositionUpdate(pos, fills, false);
    expect(patch).toMatchObject({
      status: "closed",
      realizedPnl: "-30",
      closedAt: "2026-12-14T16:00:00.000Z",
      exitReason: "stop_loss",
      stopOrderId: null,
    });
  });

  it("returns an empty patch when nothing changed (numeric formats compared as decimals)", () => {
    const pos = makePosition({
      status: "open", qty: "10.000", entryQty: "10", entryAvgPrice: "100.500000",
      openedAt: "2026-12-14T14:35:00+00:00", entrySession: "2026-12-14",
    });
    expect(planPositionUpdate(pos, [buy("a", "10", "100.5", "2026-12-14T14:35:00Z")], false).patch).toEqual({});
  });
});

describe("helpers", () => {
  it("entryStillLive treats unknown and unsynced intents as live", () => {
    expect(entryStillLive([{ intentStatus: "unknown", orderStatus: null }])).toBe(true);
    expect(entryStillLive([{ intentStatus: "acknowledged", orderStatus: null }])).toBe(true);
    expect(entryStillLive([{ intentStatus: "acknowledged", orderStatus: "partially_filled" }])).toBe(true);
    expect(entryStillLive([{ intentStatus: "acknowledged", orderStatus: "expired" }, { intentStatus: "failed", orderStatus: null }])).toBe(false);
    expect(entryStillLive([])).toBe(false);
  });

  it("classifies order statuses", () => {
    expect(classifyOrderStatus("filled")).toBe("filled");
    expect(classifyOrderStatus("canceled")).toBe("dead");
    expect(classifyOrderStatus("pending_cancel")).toBe("live");
  });

  it("attributes fills via order → intent and dedupes activity ids", () => {
    const f1 = makeFill({ id: "f1", orderId: "o1" });
    const f2 = makeFill({ id: "f2", orderId: "o-foreign" });
    const r = attributeFills([f1, f1, f2], [{ orderId: "o1", clientOrderId: "al-entry-x", positionId: "p1", purpose: "entry" }]);
    expect(r.rows.map((x) => [x.activity.id, x.positionId])).toEqual([["f1", "p1"], ["f2", null]]);
    expect(r.unattributed.map((x) => x.id)).toEqual(["f2"]);
  });

  it("sellableQty is min(requested, held) and never negative", () => {
    expect(sellableQty(undefined, "7")).toBe("7");
    expect(sellableQty("10", "7")).toBe("7");
    expect(sellableQty("3", "7")).toBe("3");
    expect(sellableQty("3", "0")).toBe("0");
    expect(sellableQty("3", "-2")).toBe("0");
  });

  it("cross-check flags foreign, short and missing positions, but not a pending sell", () => {
    const issues = crossCheckPositions(
      [{ symbol: "FRGN", qty: "5", avgEntryPrice: "1", marketValue: "5", currentPrice: "1", unrealizedPl: "0" },
       { symbol: "SHRT", qty: "-1", avgEntryPrice: "1", marketValue: "-1", currentPrice: "1", unrealizedPl: "0" }],
      [{ id: "p1", symbol: "GONE", status: "open", qty: "3" }, { id: "p2", symbol: "SELLING", status: "closing", qty: "3" }],
      [{ symbol: "SELLING", side: "sell" }],
    );
    expect(issues.map((i) => `${i.kind}:${i.symbol}`).sort()).toEqual([
      "foreign_position:FRGN", "position_missing_at_broker:GONE", "short_detected:SHRT",
    ]);
  });
});
