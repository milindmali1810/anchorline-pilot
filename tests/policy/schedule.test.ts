import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, type PolicyParams, type PolicyVersion } from "@/contracts/policy";
import { carryForward, inForceAt, startTime } from "@/policy/schedule";

const v = (version: number, effective_at: string, p: Partial<PolicyParams> = {}): PolicyVersion => ({
  version, effective_at, params: { ...DEFAULT_POLICY, ...p }, source: "email", reason: `r${version}`,
});
const NOW = new Date("2026-12-18T11:56:00Z");
const v1 = v(1, "2026-12-10T00:00:00.000Z");
const cap5 = v(2, "2026-12-21T05:00:00.000Z", { max_position_pct: 5, target_position_pct: [4, 4] });

describe("startTime", () => {
  it("future date → midnight US/Eastern; no date, today or past → immediately", () => {
    expect(startTime("2026-12-21", NOW)?.toISOString()).toBe("2026-12-21T05:00:00.000Z");
    expect(startTime("2026-07-06", new Date("2026-07-01T12:00:00Z"))?.toISOString()).toBe("2026-07-06T04:00:00.000Z"); // DST
    for (const d of [null, "2026-12-18", "2026-12-01"]) expect(startTime(d, NOW)).toBeNull();
    // 19 Dec in India is still 18 Dec in New York, so 19 Dec is a future session date.
    expect(startTime("2026-12-19", new Date("2026-12-18T20:00:00Z"))?.toISOString()).toBe("2026-12-19T05:00:00.000Z");
  });
});

describe("carryForward", () => {
  it("nothing waiting → nothing to re-issue", () => {
    expect(carryForward([v1], NOW, DEFAULT_POLICY, {})).toEqual({ drafts: [], dropped: [] });
  });

  it("keeps the waiting change's own date and adds it to the new policy", () => {
    const next = { ...DEFAULT_POLICY, stop_loss_pct: 2 };
    const { drafts } = carryForward([v1, cap5], NOW, next, { stop_loss_pct: 2 });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ effective_at: cap5.effective_at, params: { stop_loss_pct: 2, max_position_pct: 5 } });
  });

  it("the newer email wins when both set the same field", () => {
    const accepted = { max_position_pct: 3, target_position_pct: [2, 2] as [number, number] };
    expect(carryForward([v1, cap5], NOW, { ...DEFAULT_POLICY, ...accepted }, accepted)).toEqual({ drafts: [], dropped: [] });
  });

  it("two waiting changes are both kept, in date order", () => {
    const later = v(3, "2026-12-22T05:00:00.000Z", { max_position_pct: 5, target_position_pct: [4, 4], cash_reserve_pct: 20 });
    const { drafts } = carryForward([v1, cap5, later], NOW, { ...DEFAULT_POLICY, stop_loss_pct: 2 }, { stop_loss_pct: 2 });
    expect(drafts.map((d) => [d.params.stop_loss_pct, d.params.max_position_pct, d.params.cash_reserve_pct])).toEqual([[2, 5, 10], [2, 5, 20]]);
  });

  it("a waiting change that no longer fits is reported, not hidden", () => {
    const floor = v(2, "2026-12-21T05:00:00.000Z", { entry_threshold_floor: 0.64 });
    const next = { ...DEFAULT_POLICY, entry_threshold: 0.6 };
    expect(carryForward([v1, floor], NOW, next, { entry_threshold: 0.6 })).toEqual({ drafts: [], dropped: [2] });
  });

  it("inForceAt picks the highest version that has started", () => {
    expect(inForceAt([v1, cap5], NOW).version).toBe(1);
    expect(inForceAt([v1, cap5], new Date("2026-12-21T14:30:00Z")).version).toBe(2);
  });
});
