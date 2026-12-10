import { describe, expect, it } from "vitest";
import { FIXED_CATEGORIES, aggregateDailyCosts, fixedCostRows, type CostEntryRow } from "@/costs";

describe("fixedCostRows", () => {
  it("Hobby is a confirmed free tier", () => {
    const h = fixedCostRows("2026-12-14", "hobby").find((r) => r.category === "hosting")!;
    expect(h).toMatchObject({ amountUsd: "0", basis: "free_tier_confirmed" });
  });
  it("Pro is $20/month prorated over the days of that month", () => {
    const h = fixedCostRows("2026-12-14", "pro").find((r) => r.category === "hosting")!;
    expect(h).toMatchObject({ amountUsd: "0.6452", basis: "billed" }); // 20 / 31
  });
  it("an unset plan is unknown with a null amount, never zero", () => {
    const h = fixedCostRows("2026-12-14", undefined).find((r) => r.category === "hosting")!;
    expect(h).toMatchObject({ amountUsd: null, basis: "unknown" });
  });
  it("covers every fixed category, each with a note", () => {
    const rows = fixedCostRows("2026-12-14", "hobby");
    expect(rows.map((r) => r.category).sort()).toEqual([...FIXED_CATEGORIES].sort());
    expect(rows.every((r) => r.note.length > 0)).toBe(true);
  });
});

describe("aggregateDailyCosts", () => {
  const entries = (day: string, plan?: string): CostEntryRow[] =>
    fixedCostRows(day, plan).map((r) => ({
      day: r.day,
      category: r.category,
      amount_usd: r.amountUsd,
      basis: r.basis,
      note: r.note,
    }));

  it("sums AI cost (decimal-exact) with known fixed costs", () => {
    const out = aggregateDailyCosts(
      "2026-12-14",
      "2026-12-14",
      [{ day: "2026-12-14", cost_usd: "0.1", calls: "3" }],
      [...entries("2026-12-14", "pro")].map((e) => (e.category === "hosting" ? { ...e, amount_usd: "0.2" } : e)),
    );
    expect(out).toHaveLength(1);
    expect(out[0].ai).toEqual({ usd: "0.1", calls: 3, basis: "measured" });
    expect(out[0].knownTotalUsd).toBe("0.3");
    expect(out[0].unknown).toEqual([]);
  });

  it("lists unknown amounts instead of counting them as zero", () => {
    const [d] = aggregateDailyCosts("2026-12-14", "2026-12-14", [], entries("2026-12-14", undefined));
    expect(d.unknown).toEqual(["hosting"]);
    expect(d.knownTotalUsd).toBe("0"); // lower bound only; `unknown` says so
  });

  it("a day with no recorded fixed costs reports every category as unknown", () => {
    const out = aggregateDailyCosts("2026-12-14", "2026-12-15", [], entries("2026-12-14", "hobby"));
    expect(out.map((d) => d.day)).toEqual(["2026-12-14", "2026-12-15"]);
    expect(out[0].unknown).toEqual([]);
    expect(out[1].unknown).toEqual([...FIXED_CATEGORIES]);
    expect(out[1].ai).toEqual({ usd: "0", calls: 0, basis: "measured" });
  });
});
