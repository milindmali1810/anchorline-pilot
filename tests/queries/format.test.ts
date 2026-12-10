import { describe, expect, it } from "vitest";
import { direction, firstSentence, fmtBoth, fmtSignedPct, fmtSignedUsd, fmtUsd, MINUS } from "@/components/format";

describe("display formatting", () => {
  it("money uses grouping, 2 dp and a true minus", () => {
    expect(fmtUsd("101812.4")).toBe("$101,812.40");
    expect(fmtUsd("-1500")).toBe(`${MINUS}$1,500.00`);
    expect(fmtUsd(null)).toBe("Unknown");
  });
  it("signed values carry + / − and never colour alone", () => {
    expect(fmtSignedUsd("12.3")).toBe("+$12.30");
    expect(fmtSignedUsd("-0.4")).toBe(`${MINUS}$0.40`);
    expect(fmtSignedPct("0")).toBe("0.00%");
    expect(direction("-1")).toBe("loss");
    expect(direction(undefined)).toBe("unknown");
  });
  it("times show IST with ET alongside", () => {
    expect(fmtBoth("2026-12-14T15:35:00Z")).toBe("14 Dec, 21:05 IST / 10:35 ET");
  });
  it("first sentence for one-line reasons", () => {
    expect(firstSentence("Bought on a raised guidance. Second part.")).toBe("Bought on a raised guidance.");
  });
});
