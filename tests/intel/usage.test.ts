import { describe, expect, it } from "vitest";
import { PRICING_REF, budgetDayStart, checkAiBudget, computeCostUsd, dailyBudgetUsd, recordUsage } from "@/intel/usage";
import { FakeDb } from "./fakeDb";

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
