import { describe, expect, it } from "vitest";
import { effectiveDeadline, holdingDeadline, monitor, pilotFlatUtc, type MonitorContext } from "@/risk/engine";
import { DAYS, NOW, account, closeUtc, et, policyV, pos } from "./fixtures";

const mctx = (o: Partial<MonitorContext> = {}): MonitorContext => ({
  policy: policyV(),
  previousPolicy: null,
  account: account(),
  positions: [pos("XYZ", "100", "50")],
  openOrders: [],
  now: NOW,
  startOfSessionEquity: "100000",
  positionMeta: [{ symbol: "XYZ", entrySessionDate: "2026-12-14" }],
  tradingDays: DAYS.map((d) => ({ date: d, closeUtc: closeUtc(d).toISOString() })),
  ...o,
});

describe("holdingDeadline (strict: entry session = day 1, flat 20 min before day-N close)", () => {
  it("Mon 14 Dec entry, 3 days -> Wed 16 Dec 15:40 ET", () => {
    expect(holdingDeadline("2026-12-14", DAYS, closeUtc, 3).toISOString()).toBe("2026-12-16T20:40:00.000Z");
  });
  it("skips the weekend: Fri 11 Dec entry -> Tue 15 Dec 15:40 ET", () => {
    expect(holdingDeadline("2026-12-11", DAYS, closeUtc, 3).toISOString()).toBe("2026-12-15T20:40:00.000Z");
  });
  it("follows an early close from the calendar (Fri 27 Nov 2026 closes 13:00 ET)", () => {
    const days = ["2026-11-25", "2026-11-27", "2026-11-30"]; // Thanksgiving 26 Nov closed
    const close = (d: string) => new Date(d === "2026-11-27" ? `${d}T18:00:00Z` : `${d}T21:00:00Z`);
    expect(holdingDeadline("2026-11-25", days, close, 2).toISOString()).toBe("2026-11-27T17:40:00.000Z"); // 12:40 ET
    expect(holdingDeadline("2026-11-25", days, close, 3).toISOString()).toBe("2026-11-30T20:40:00.000Z");
  });
  it("max hold 1 means intraday", () => {
    expect(holdingDeadline("2026-12-14", DAYS, closeUtc, 1).toISOString()).toBe("2026-12-14T20:40:00.000Z");
  });
  it("fails closed on an unknown session, a short calendar or a bad maxHold", () => {
    expect(() => holdingDeadline("2026-12-12", DAYS, closeUtc, 3)).toThrow();
    expect(() => holdingDeadline("2026-12-23", DAYS, closeUtc, 3)).toThrow();
    expect(() => holdingDeadline("2026-12-14", DAYS, closeUtc, 0)).toThrow();
  });
  it("effective deadline never passes the pilot flat time (18 Dec 15:35 ET)", () => {
    expect(pilotFlatUtc().toISOString()).toBe("2026-12-18T20:35:00.000Z");
    expect(effectiveDeadline(new Date("2026-12-22T20:40:00Z")).toISOString()).toBe("2026-12-18T20:35:00.000Z");
  });
});

describe("monitor", () => {
  it("returns nothing for a compliant book", () => {
    expect(monitor(mctx())).toEqual([]);
  });

  it("passive concentration breach (10% > 9.5%) -> trim to 8%", () => {
    const [a, ...rest] = monitor(mctx({ positions: [pos("XYZ", "200", "50")] }));
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ symbol: "XYZ", side: "sell", kind: "trim", qty: "40", reason: "concentration_trim" });
    expect(a.rationale).toContain("10.000% of equityBase 100000.00");
  });

  it("an equity fall alone can create a breach (measured on the lower equity)", () => {
    const acts = monitor(mctx({ positions: [pos("XYZ", "180", "50")], account: account({ equity: "94000" }) }));
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ kind: "trim", qty: "30", reason: "concentration_trim" }); // 9000 -> <= 7520
  });

  it("policy tightened mid-day (cap 10% -> 8%) makes a compliant position non-compliant -> trim, 15-min grace", () => {
    const acts = monitor(
      mctx({ positions: [pos("XYZ", "160", "50")], policy: policyV({ max_position_pct: 8, target_position_pct: [5, 7] }, 2), previousPolicy: policyV() }),
    );
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ kind: "trim", qty: "40", reason: "policy_change" }); // 8000 -> 6% = 6000
    expect(acts[0].completeByUtc).toBe(new Date(NOW.getTime() + 15 * 60_000).toISOString());
  });

  it("policy blocks a held symbol -> full exit", () => {
    const acts = monitor(mctx({ policy: policyV({ blocked_symbols: ["XYZ"] }, 2), previousPolicy: policyV() }));
    expect(acts).toEqual([expect.objectContaining({ kind: "exit", qty: "100", reason: "policy_change" })]);
  });

  it("policy shortens max hold 3 -> 1 after the new deadline passed -> exit as policy_change", () => {
    const acts = monitor(
      mctx({ now: et("2026-12-15", "11:00"), policy: policyV({ max_hold_trading_days: 1 }, 2), previousPolicy: policyV() }),
    );
    expect(acts).toEqual([expect.objectContaining({ kind: "exit", reason: "policy_change" })]);
  });

  it("holding deadline approaching: sell from 15:30 ET on day 3, nothing at 15:29", () => {
    expect(monitor(mctx({ now: et("2026-12-16", "15:29") }))).toEqual([]);
    const acts = monitor(mctx({ now: et("2026-12-16", "15:31") }));
    expect(acts).toEqual([
      expect.objectContaining({ kind: "exit", qty: "100", reason: "holding_deadline", completeByUtc: "2026-12-16T20:40:00.000Z" }),
    ]);
  });

  it("final session: flatten everything from 15:15 ET, flat by 15:35 ET", () => {
    const meta = [{ symbol: "XYZ", entrySessionDate: "2026-12-18" }];
    expect(monitor(mctx({ now: et("2026-12-18", "15:14"), positionMeta: meta }))).toEqual([]);
    const acts = monitor(mctx({ now: et("2026-12-18", "15:16"), positionMeta: meta }));
    expect(acts).toEqual([expect.objectContaining({ kind: "exit", reason: "pilot_end", completeByUtc: "2026-12-18T20:35:00.000Z" })]);
  });

  it("anything still open after the pilot is closed immediately", () => {
    const now = et("2026-12-21", "10:00");
    const acts = monitor(mctx({ now, positionMeta: [{ symbol: "XYZ", entrySessionDate: "2026-12-21" }] }));
    expect(acts).toEqual([expect.objectContaining({ reason: "pilot_end", completeByUtc: now.toISOString() })]);
  });

  it("drawdown at 92% of start -> flatten every position", () => {
    const acts = monitor(
      mctx({
        account: account({ equity: "92000" }),
        positions: [pos("XYZ", "100", "50"), pos("ABC", "50", "20")],
        positionMeta: [
          { symbol: "XYZ", entrySessionDate: "2026-12-14" },
          { symbol: "ABC", entrySessionDate: "2026-12-14" },
        ],
      }),
    );
    expect(acts.map((a) => [a.symbol, a.reason, a.qty])).toEqual([
      ["XYZ", "drawdown_flatten", "100"],
      ["ABC", "drawdown_flatten", "50"],
    ]);
  });

  it("policy flatten_now -> manual_flatten", () => {
    expect(monitor(mctx({ policy: policyV({ flatten_now: true }) }))).toEqual([
      expect.objectContaining({ reason: "manual_flatten", kind: "exit" }),
    ]);
  });

  it("an unknown position (no entry record) is exited conservatively", () => {
    expect(monitor(mctx({ positionMeta: [] }))).toEqual([expect.objectContaining({ reason: "holding_deadline", kind: "exit" })]);
  });

  it("one action per symbol: a full exit outranks a trim", () => {
    const acts = monitor(mctx({ positions: [pos("XYZ", "200", "50")], account: account({ equity: "91000" }) }));
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ kind: "exit", qty: "200", reason: "drawdown_flatten" });
  });

  it("time-based exits still fire when equity is missing", () => {
    const acts = monitor(mctx({ account: account({ equity: "" }), now: et("2026-12-18", "15:20"), positionMeta: [{ symbol: "XYZ", entrySessionDate: "2026-12-18" }] }));
    expect(acts).toEqual([expect.objectContaining({ reason: "pilot_end" })]);
  });
});
