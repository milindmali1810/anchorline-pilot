import { describe, expect, it } from "vitest";
import type { Bar } from "@/broker/alpaca";
import * as M from "@/jobs/market";
import { weekdays } from "./fakes";

const b = (t: string, c: number, v = 100, o = c): Bar => ({ t, o: String(o), h: String(c), l: String(c), c: String(c), v: String(v), vw: null });

describe("market inputs", () => {
  it("reference price uses only bars that ended before the event", () => {
    const bars = [b("2026-12-14T15:18:00Z", 99), b("2026-12-14T15:19:00Z", 100), b("2026-12-14T15:20:00Z", 105)];
    expect(M.refPriceAt(bars, new Date("2026-12-14T15:20:00Z"))).toBe(100);
    expect(M.refPriceAt(bars, new Date("2026-12-14T15:19:30Z"))).toBe(99); // the 15:19 bar was still open
    expect(M.refPriceAt([b("2026-12-14T15:25:00Z", 101, 1, 100.5)], new Date("2026-12-14T15:20:00Z"))).toBe(100.5);
  });

  it("r_ex is the symbol's return minus SPY's, null on missing inputs", () => {
    expect(M.rExPct(100, 102, 500, 505)).toBeCloseTo(1, 9);
    expect(M.rExPct(null, 102, 500, 505)).toBeNull();
  });

  it("RVOL compares the last 15 min with the same ET window of prior sessions", () => {
    const now = new Date("2026-12-14T15:30:00Z");
    const bars = [b("2026-12-11T15:20:00Z", 0, 500), b("2026-12-10T15:20:00Z", 0, 1500), b("2026-12-14T15:20:00Z", 0, 3000)];
    expect(M.rvol(bars, now, ["2026-12-10", "2026-12-11"])).toBe(3);
    expect(M.rvol(bars, now, [])).toBeNull();
  });

  it("ADV needs 20 complete days before the session and ignores today's partial bar", () => {
    const days = weekdays("2026-11-02", "2026-12-14");
    const daily = days.map((d) => b(`${d.date}T05:00:00Z`, 50, d.date === "2026-12-14" ? 1 : 1_000_000));
    expect(M.adv20Usd(daily, "2026-12-14")).toBe(50_000_000);
    expect(M.adv20Usd(daily.slice(-10), "2026-12-14")).toBeNull();
  });

  it("spread in bps of mid; one-sided or crossed quotes are null", () => {
    expect(M.spreadBps("99.95", "100.05")).toBe(10);
    expect(M.spreadBps("0", "100")).toBeNull();
    expect(M.spreadBps("101", "100")).toBeNull();
  });
});

describe("calendar helpers", () => {
  const cal = weekdays("2026-12-01", "2026-12-31");

  it("session info and the previous close come from the calendar", () => {
    expect(M.sessionFor("2026-12-14", cal)).toEqual({
      date: "2026-12-14",
      openUtc: "2026-12-14T14:30:00.000Z",
      closeUtc: "2026-12-14T21:00:00.000Z",
      prevCloseUtc: "2026-12-11T21:00:00.000Z",
    });
    expect(M.sessionFor("2026-12-13", cal)).toBeNull();
  });

  it("pilot session index and remaining sessions feed the planner", () => {
    expect(M.pilotSessionInfo("2026-12-14", cal)).toEqual({ sessionIndex: 1, sessionsRemaining: 5 });
    expect(M.pilotSessionInfo("2026-12-18", cal)).toEqual({ sessionIndex: 5, sessionsRemaining: 1 });
    expect(M.pilotSessionInfo("2026-12-11", cal)).toEqual({ sessionIndex: 0, sessionsRemaining: 5 });
  });

  it("the entry window ends at 14:30 ET on the final pilot session", () => {
    expect(M.entryWindowEt("2026-12-17", ["09:35", "15:00"], "14:30")).toEqual(["09:35", "15:00"]);
    expect(M.entryWindowEt("2026-12-18", ["09:35", "15:00"], "14:30")).toEqual(["09:35", "14:30"]);
  });
});
