import { describe, expect, it } from "vitest";
import { GEMINI_PRICING_REF, PRICING_REF, budgetDayStart, checkAiBudget, computeCostUsd, dailyBudgetUsd, dailyCallCap, quotaDayStart, recordUsage } from "@/intel/usage";
import { geminiUsage } from "@/intel/gemini";
import { FakeDb } from "./fakeDb";

describe("Gemini cost calculation (pricing page read 2026-12-11)", () => {
  const DEC = new Date("2026-12-15T15:00:00Z");

  it("prices gemini-3.5-flash-lite at $0.30 in / $2.50 out / $0.03 cache read per MTok", () => {
    expect(computeCostUsd("gemini-3.5-flash-lite", { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 }, DEC).toFixed()).toBe("2.83");
  });

  it("prices gemini-3.8-flash at $0.75 / $3.75 through 2026 and $1.50 / $7.50 from 1 Jan 2027", () => {
    const u = { input_tokens: 1_000_000, output_tokens: 1_000_000 };
    expect(computeCostUsd("gemini-3.8-flash", u, DEC).toFixed()).toBe("4.5");
    expect(computeCostUsd("gemini-3.8-flash", u, new Date("2026-12-31T23:59:59Z")).toFixed()).toBe("4.5");
    expect(computeCostUsd("gemini-3.8-flash", u, new Date("2027-01-01T00:00:00Z")).toFixed()).toBe("9");
  });

  it("maps usageMetadata: thinking tokens bill as output, cached prompt tokens as cache reads", () => {
    const u = geminiUsage({ promptTokenCount: 2000, cachedContentTokenCount: 500, candidatesTokenCount: 200, thoughtsTokenCount: 100 });
    expect(u).toEqual({ input_tokens: 1500, output_tokens: 300, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 });
    expect(geminiUsage(undefined)).toEqual({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  });

  it("records Gemini calls with the Gemini pricing source", async () => {
    const db = new FakeDb();
    await recordUsage({ model: "gemini-3.5-flash-lite", purpose: "assess:test", usage: { input_tokens: 684, output_tokens: 213 }, at: DEC, db: db.query });
    expect(db.usage[0]).toMatchObject({ cost_usd: "0.0007377", pricing_ref: GEMINI_PRICING_REF });
  });

  it("refuses unpriced Gemini ids rather than guess (gemini-3.5-flash is not on the pricing page)", () => {
    expect(() => computeCostUsd("gemini-3.5-flash", { input_tokens: 1, output_tokens: 1 })).toThrow(/No pricing/);
  });
});

describe("AI cost calculation", () => {
  it("prices Haiku 5.5 at $0.10 in / $0.50 out per MTok", () => {
    expect(computeCostUsd("claude-haiku-5-5", { input_tokens: 100_000, output_tokens: 1_000_000 }).toFixed()).toBe("0.51");
    expect(computeCostUsd("claude-haiku-5-5", { input_tokens: 2000, output_tokens: 300 }).toFixed()).toBe("0.00035");
  });

  it("applies Haiku's long-context tier above 100K prompt tokens and prices Sonnet 5.5 at $2/$10", () => {
    expect(computeCostUsd("claude-haiku-5-5", { input_tokens: 200_000, output_tokens: 1000 }).toFixed()).toBe("0.1025");
    expect(computeCostUsd("claude-sonnet-5-5", { input_tokens: 10_000, output_tokens: 1000, cache_read_input_tokens: 100_000 }).toFixed()).toBe("0.04");
  });

  it("refuses to price an unknown model rather than guess", () => {
    expect(() => computeCostUsd("claude-unknown-9", { input_tokens: 1, output_tokens: 1 })).toThrow(/No pricing/);
  });

  it("records each call with tokens, cost and the pricing source", async () => {
    const db = new FakeDb();
    const r = await recordUsage({ model: "claude-haiku-5-5", purpose: "assess:test", usage: { input_tokens: 2000, output_tokens: 300 }, requestId: "req_1", db: db.query });
    expect(r.costUsd).toBe("0.00035");
    expect(db.usage[0]).toMatchObject({ input_tokens: 2000, output_tokens: 300, pricing_ref: PRICING_REF, request_id: "req_1" });
  });
});

describe("AI daily budget", () => {
  it("reads AI_DAILY_BUDGET_USD and fails closed on a malformed value", () => {
    expect(dailyBudgetUsd({ AI_DAILY_BUDGET_USD: "2.5" }).toFixed()).toBe("2.5");
    expect(dailyBudgetUsd({}).toFixed()).toBe("1");
    expect(dailyBudgetUsd({ AI_DAILY_BUDGET_USD: "lots" }).toFixed()).toBe("0");
    expect(dailyBudgetUsd({ AI_DAILY_BUDGET_USD: "-1" }).toFixed()).toBe("0");
  });

  it("counts spend from the start of the US/Eastern day only", async () => {
    const now = new Date("2026-12-14T17:00:00Z");
    expect(budgetDayStart(now).toISOString()).toBe("2026-12-14T05:00:00.000Z");
    const db = new FakeDb();
    db.usage.push({ at: "2026-12-14T04:59:00.000Z", cost_usd: "5" }); // previous ET day
    db.usage.push({ at: "2026-12-14T06:00:00.000Z", cost_usd: "0.4" });
    expect(await checkAiBudget({ now, budgetUsd: "0.5", db: db.query })).toMatchObject({ ok: true, spentUsd: "0.4" });
    db.usage.push({ at: "2026-12-14T16:00:00.000Z", cost_usd: "0.1" });
    expect(await checkAiBudget({ now, budgetUsd: "0.5", db: db.query })).toMatchObject({ ok: false, reason: "ai_budget_exhausted" });
  });
});

describe("daily assessment call cap (free tier, owner decision 2026-12-11)", () => {
  const now = new Date("2026-12-15T18:00:00Z"); // 10:00 PST

  it("defaults to 280 and fails closed on a malformed value", () => {
    expect(dailyCallCap({})).toBe(280);
    expect(dailyCallCap({ AI_DAILY_CALL_CAP: "150" })).toBe(150);
    expect(dailyCallCap({ AI_DAILY_CALL_CAP: "lots" })).toBe(0);
    expect(dailyCallCap({ AI_DAILY_CALL_CAP: "-1" })).toBe(0);
  });

  it("counts the Pacific day, when Google resets its daily limit", () => {
    expect(quotaDayStart(now).toISOString()).toBe("2026-12-15T08:00:00.000Z");
  });

  it("stops new assessments at the cap, counting only today's assessment calls", async () => {
    const db = new FakeDb();
    db.usage.push({ at: "2026-12-15T07:59:00.000Z", purpose: "assess:v1", cost_usd: "0" }); // previous Pacific day
    db.usage.push({ at: "2026-12-15T09:00:00.000Z", purpose: "policy:v1", cost_usd: "0" }); // policy email: not capped
    db.usage.push({ at: "2026-12-15T09:00:00.000Z", purpose: "assess:v1", cost_usd: "0" });
    expect(await checkAiBudget({ now, budgetUsd: "3", callCap: 2, db: db.query })).toMatchObject({ ok: true, callsToday: 1 });
    db.usage.push({ at: "2026-12-15T10:00:00.000Z", purpose: "assess:v1", cost_usd: "0" });
    expect(await checkAiBudget({ now, budgetUsd: "3", callCap: 2, db: db.query })).toMatchObject({ ok: false, callsToday: 2, reason: "ai_daily_call_cap" });
  });
});
