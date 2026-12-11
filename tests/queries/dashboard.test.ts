import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ q: vi.fn() }));

import { DEFAULT_POLICY } from "@/contracts/policy";
import { maskEmails, pilotClock, ruleSentences, tradeStats } from "@/queries/dashboard";
import type { LedgerRow } from "@/queries/trades";

const row = (o: Partial<LedgerRow>): LedgerRow => ({
  id: "x",
  at: "2026-12-14T15:00:00Z",
  day: "2026-12-14",
  symbol: "AAA",
  side: "BUY",
  qty: "10",
  entry: "100",
  exitOrCurrent: null,
  exitIsCurrent: false,
  pnl: null,
  pnlPct: null,
  status: "closed",
  holdDay: null,
  sellBy: null,
  sellByLabel: null,
  sellByLevel: null,
  headline: null,
  source: null,
  reason: "r",
  ...o,
});

describe("pilotClock", () => {
  it("before the pilot on a Friday evening ET: closed, next open is Monday 09:30 ET", () => {
    const c = pilotClock(new Date("2026-12-11T22:00:00Z")); // Fri 17:00 ET
    expect(c.phase).toBe("before");
    expect(c.marketOpen).toBe(false);
    expect(c.nextChangeAt).toBe("2026-12-14T14:30:00.000Z");
    expect(c.startAt).toBe("2026-12-14T14:30:00.000Z");
    expect(c.endAt).toBe("2026-12-18T20:35:00.000Z");
  });

  it("during a session: open, next change is the 16:00 ET close", () => {
    const c = pilotClock(new Date("2026-12-15T16:00:00Z")); // Tue 11:00 ET
    expect(c.phase).toBe("during");
    expect(c.day).toBe(2);
    expect(c.marketOpen).toBe(true);
    expect(c.nextChangeAt).toBe("2026-12-15T21:00:00.000Z");
  });

  it("before the open on a weekday: next change is the same day's open", () => {
    const c = pilotClock(new Date("2026-12-16T12:00:00Z")); // Wed 07:00 ET
    expect(c.marketOpen).toBe(false);
    expect(c.nextChangeAt).toBe("2026-12-16T14:30:00.000Z");
  });
});

describe("tradeStats", () => {
  it("counts wins, losses, realised and open P&L, and picks best/worst by % return", () => {
    const s = tradeStats([
      row({ id: "a", pnl: "132.00", pnlPct: "1.72" }),
      row({ id: "b", pnl: "-115.50", pnlPct: "-1.83" }),
      row({ id: "c", pnl: "0.06", pnlPct: "0.51" }),
      row({ id: "d", status: "open", pnl: "12.50" }),
      row({ id: "e", status: "rejected" }),
      row({ id: "f", status: "cancelled" }),
    ]);
    expect(s).toMatchObject({ total: 4, open: 1, closed: 3, wins: 2, losses: 1, winRatePct: "67", realized: "16.56", unrealized: "12.50", avgReturnPct: "0.13", skipped: 1 });
    expect(s.best?.id).toBe("a");
    expect(s.worst?.id).toBe("b");
  });

  it("returns nulls, not zeros, when nothing has been sold", () => {
    const s = tradeStats([row({ status: "open" })]);
    expect(s.winRatePct).toBeNull();
    expect(s.avgReturnPct).toBeNull();
    expect(s.unrealized).toBeNull();
    expect(s.best).toBeNull();
    expect(s.worst).toBeNull();
  });
});

describe("ruleSentences", () => {
  it("states the default policy's numbers in plain words", () => {
    const text = ruleSentences(DEFAULT_POLICY as unknown as Record<string, unknown>)
      .map((r) => r.title)
      .join(" | ");
    expect(text).toContain("No stock above 10% of the portfolio");
    expect(text).toContain("Sell within 3 trading days");
    expect(text).toContain("Cut losses at −3%, take profits at +6%");
    expect(text).toContain("Keep at least 10% in cash");
    expect(text).toContain("Only buy when the score is 0.65 or higher");
  });

  it("shows a halt and blocked stocks only when set", () => {
    expect(ruleSentences({ trading_halted: false }).some((r) => r.key === "halt")).toBe(false);
    const r = ruleSentences({ trading_halted: true, blocked_symbols: ["TSLA"] });
    expect(r.some((x) => x.key === "halt")).toBe(true);
    expect(r.find((x) => x.key === "blocked")?.title).toBe("Blocked stocks: TSLA");
  });

  it("returns nothing when no policy is recorded", () => {
    expect(ruleSentences(null)).toEqual([]);
  });
});

describe("maskEmails", () => {
  it("hides the local part of other addresses but keeps the authorised sender", () => {
    expect(maskEmails("From someone.else@gmail.com is not the authorised sender")).toBe("From •••@gmail.com is not the authorised sender");
    expect(maskEmails("squad_1@pg27.mesaschool.co approved")).toBe("squad_1@pg27.mesaschool.co approved");
    expect(maskEmails(null)).toBe("");
  });
});
