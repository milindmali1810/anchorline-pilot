import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, PolicyParams, derivedLimits } from "@/contracts/policy";

describe("policy contract", () => {
  it("default policy is valid", () => {
    expect(PolicyParams.safeParse(DEFAULT_POLICY).success).toBe(true);
  });
  it("rejects a cap above the immutable 20% ceiling", () => {
    expect(PolicyParams.safeParse({ ...DEFAULT_POLICY, max_position_pct: 25 }).success).toBe(false);
  });
  it("rejects cash reserve below the immutable 5% floor", () => {
    expect(PolicyParams.safeParse({ ...DEFAULT_POLICY, cash_reserve_pct: 2 }).success).toBe(false);
  });
  it("rejects unknown fields (e.g. a smuggled live-trading flag)", () => {
    expect(PolicyParams.safeParse({ ...DEFAULT_POLICY, paper_only: false }).success).toBe(false);
  });
  it("derives entry cap 1pp below the stated rule", () => {
    expect(derivedLimits(DEFAULT_POLICY).entryCapPct).toBe(9);
  });
});
