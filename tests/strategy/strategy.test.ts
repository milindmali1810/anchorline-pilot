import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "@/contracts/policy";
import { SCORE_WEIGHTS } from "@/contracts/intel";
import {
  effectiveThreshold,
  exitSignal,
  plannerStatus,
  scoreCandidate,
  sizePosition,
  type CandidateInputs,
  type MarketState,
  type PositionState,
} from "@/strategy";
import { evaluate } from "@/risk/engine";
import { ctx, entry, et } from "../risk/fixtures";

const NOW = et("2026-12-14", "11:00");

const cand = (o: Partial<CandidateInputs> = {}, market: Partial<CandidateInputs["market"]> = {}): CandidateInputs => ({
  symbol: "XYZ",
  assessment: {
    relevant: true,
    symbol: "XYZ",
    category: "earnings_beat",
    direction: "bullish",
    materiality: 0.8,
    direction_confidence: 0.8,
    instructions_detected_in_text: false,
  },
  sourceKey: "edgar:8-K:2.02",
  evidenceVerified: true,
  isPrimarySubject: true,
  novelty: "new",
  contradictingBearishWithin24h: false,
  credibility: 0.6,
  corroborated: true,
  eventFirstSeenUtc: new Date(NOW.getTime() - 15 * 60_000).toISOString(),
  now: NOW,
  session: { date: "2026-12-14", openUtc: "2026-12-14T14:30:00Z", prevCloseUtc: "2026-12-11T21:00:00Z" },
  policy: DEFAULT_POLICY,
  ...o,
  market: { rExPct: 0.9, rvol: 2, adv20Usd: 2e8, spreadBps: 10, price: 50, ...market },
});
const gate = (r: ReturnType<typeof scoreCandidate>, name: string) => r.gates.find((g) => g.name === name)!;

describe("scoreCandidate", () => {
  it("computes each factor exactly per STRATEGY §3 and the weighted sum", () => {
    const r = scoreCandidate(cand());
    expect(r.eligible).toBe(true);
    expect(r.factors.materiality).toBeCloseTo(0.9, 9); // 0.9 lookup x high 1.0
    expect(r.factors.direction_confidence).toBeCloseTo(0.6, 9); // (0.8-0.5)/0.5
    expect(r.factors.source_credibility).toBeCloseTo(0.65, 9); // 0.6 + 0.05 corroboration
    expect(r.factors.freshness).toBeCloseTo(Math.exp(-0.5), 9); // 15 min, tau 30
    expect(r.factors.market_confirmation).toBeCloseTo(0.55, 9); // 0.5*0.6 + 0.5*0.5
    expect(r.factors.liquidity).toBeCloseTo(0.875, 9); // 0.5*1 + 0.5*0.75
    const manual = (Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]).reduce((s, k) => s + SCORE_WEIGHTS[k] * r.factors[k], 0);
    expect(r.score).toBeCloseTo(manual, 6);
    expect(r.score).toBeCloseTo(0.700653, 6);
  });
  it.each([
    ["bullish", cand({ assessment: { ...cand().assessment, direction: "bearish" } })],
    ["p_bullish_min", cand({ assessment: { ...cand().assessment, direction_confidence: 0.59 } })],
    ["magnitude_min", cand({ assessment: { ...cand().assessment, materiality: 0.3 } })],
    ["evidence_verified", cand({ evidenceVerified: false })],
    ["no_injection_signal", cand({ assessment: { ...cand().assessment, instructions_detected_in_text: true } })],
    ["event_type_allowed", cand({ assessment: { ...cand().assessment, category: "acquisition_target" } })],
    ["confirmation_r_ex", cand({}, { rExPct: 0.2 })],
    ["confirmation_r_ex", cand({}, { rExPct: 12 })],
    ["freshness", cand({ eventFirstSeenUtc: new Date(NOW.getTime() - 90 * 60_000).toISOString() })],
    ["liquidity_adv", cand({}, { adv20Usd: 1e7 })],
    ["liquidity_spread", cand({}, { spreadBps: 55, adv20Usd: 5e7 })],
    ["liquidity_price", cand({}, { price: 3 })],
    ["primary_subject", cand({ isPrimarySubject: false })],
    ["no_contradicting_bearish", cand({ contradictingBearishWithin24h: true })],
  ])("hard gate %s fails", (name, input) => {
    const r = scoreCandidate(input);
    expect(gate(r, name).passed).toBe(false);
    expect(r.eligible).toBe(false);
  });
  it("waives a wide IEX spread for a stock trading >= $100M a day, and only then (D12)", () => {
    // ORCL on 15 Dec 2026: $3.4bn a day, 146 bps on the IEX-only quote.
    const liquid = scoreCandidate(cand({}, { spreadBps: 146, adv20Usd: 3.4e9 }));
    expect(gate(liquid, "liquidity_spread").passed).toBe(true);
    expect(gate(liquid, "liquidity_spread").detail).toMatch(/waived/);
    expect(liquid.factors.liquidity).toBeCloseTo(0.5, 9); // spread half still scores 0: no free points
    expect(gate(scoreCandidate(cand({}, { spreadBps: 146, adv20Usd: 9.9e7 })), "liquidity_spread").passed).toBe(false);
    expect(gate(scoreCandidate(cand({}, { spreadBps: -5, adv20Usd: 3.4e9 })), "liquidity_spread").passed).toBe(false);
    expect(gate(scoreCandidate(cand({}, { spreadBps: null, adv20Usd: 3.4e9 })), "liquidity_spread").passed).toBe(false);
  });
  it("fails closed when market data is missing", () => {
    const r = scoreCandidate(cand({}, { rExPct: null, spreadBps: null }));
    expect(r.eligible).toBe(false);
    expect(r.factors.market_confirmation).toBe(0.25); // only the RVOL half
  });
  it("overnight events: eligible until 10:30 ET, age from the open, x0.8", () => {
    const overnight = cand({ eventFirstSeenUtc: "2026-12-14T12:00:00Z", now: et("2026-12-14", "10:00") }); // 07:00 ET
    const r = scoreCandidate(overnight);
    expect(r.overnight).toBe(true);
    expect(gate(r, "freshness").passed).toBe(true);
    expect(r.factors.freshness).toBeCloseTo(Math.exp(-1) * 0.8, 9); // 30 min since 09:30
    expect(gate(scoreCandidate({ ...overnight, now: et("2026-12-14", "10:31") }), "freshness").passed).toBe(false);
  });
});

describe("planner and threshold relaxation", () => {
  it("tracks pace 4/8/12/16/20 and the deficit", () => {
    const s = plannerStatus({ completed: 5, openPositions: 1, sessionIndex: 3, sessionsRemaining: 3 });
    expect(s).toMatchObject({ paceTargetPrevClose: 8, paceTargetThisClose: 12, inFlight: 6, deficit: 2, remainingToTarget: 15, neededPerRemainingSession: 5, onPace: false });
  });
  it("relaxes 0.02 per missing trade", () => {
    expect(effectiveThreshold(DEFAULT_POLICY, { deficit: 0 }).theta).toBe(0.65);
    expect(effectiveThreshold(DEFAULT_POLICY, { deficit: 2 }).theta).toBe(0.61);
  });
  it("never relaxes below policy.entry_threshold_floor, for any deficit", () => {
    for (let d = 0; d <= 50; d++) expect(effectiveThreshold(DEFAULT_POLICY, { deficit: d }).theta).toBeGreaterThanOrEqual(0.58);
    expect(effectiveThreshold(DEFAULT_POLICY, { deficit: 50 }).theta).toBe(0.58);
    expect(effectiveThreshold({ ...DEFAULT_POLICY, entry_threshold_floor: 0.62 }, { deficit: 9 }).theta).toBe(0.62);
  });
  it("ignores a negative or non-finite deficit (never tightens past base or loosens wrongly)", () => {
    expect(effectiveThreshold(DEFAULT_POLICY, { deficit: -5 }).theta).toBe(0.65);
    expect(effectiveThreshold(DEFAULT_POLICY, { deficit: NaN }).theta).toBe(0.65);
  });
});

describe("sizePosition", () => {
  const base = { equity: "100000", price: "50.00", policy: DEFAULT_POLICY, existingExposure: "0" };
  it("scales 5%..8% with score above theta, whole shares, limit = ask x 1.003", () => {
    const r = sizePosition({ ...base, score: 0.8 }); // target 5 + (0.15/0.35)*3 = 6.2857%
    expect(r.targetPct).toBeCloseTo(6.285714, 5);
    expect(r.limitPrice).toBe("50.15");
    expect(r.qty).toBe("124"); // floor(6285.71 / (50.15 x 1.005))
    expect(r.binding).toBe("target");
    expect(sizePosition({ ...base, score: 1 }).targetPct).toBe(8);
  });
  it("skips below threshold", () => {
    expect(sizePosition({ ...base, score: 0.6 }).qty).toBe("0");
  });
  it("risk-per-trade clip binds with a wide stop (0.3% / 6% = 5%)", () => {
    const r = sizePosition({ ...base, score: 1, policy: { ...DEFAULT_POLICY, stop_loss_pct: 6 } });
    expect(r.binding).toBe("risk_per_trade");
    expect(r.pctOfEquity).toBeLessThanOrEqual(5);
  });
  it("existing exposure shrinks the order to stay under the 9% cap", () => {
    const r = sizePosition({ ...base, score: 1, existingExposure: "7000" });
    expect(r.binding).toBe("symbol_cap");
    expect(Number(r.qty) * Number(r.conservativePrice) + 7000).toBeLessThanOrEqual(9000);
  });
  it("never exceeds the cap or max target, across scores, prices and equities", () => {
    for (const score of [0.58, 0.65, 0.7, 0.8, 0.9, 1]) {
      for (const price of ["5.01", "17.33", "50", "123.45", "999.99"]) {
        for (const equity of ["100000", "93000.55", "250000"]) {
          for (const existing of ["0", "3000", "8999"]) {
            const r = sizePosition({ score, equity, price, policy: DEFAULT_POLICY, existingExposure: existing, theta: 0.58 });
            const cons = Number(r.qty) * Number(r.conservativePrice);
            const cap = 0.09 * Number(equity);
            if (Number(existing) >= cap) expect(r.qty).toBe("0"); // already at/over cap: never add
            else expect(cons + Number(existing)).toBeLessThanOrEqual(cap + 1e-6);
            expect(Number(r.notional)).toBeLessThanOrEqual(0.08 * Number(equity) + 1e-6);
            expect(Number.isInteger(Number(r.qty))).toBe(true);
          }
        }
      }
    }
  });
  it("a sized order passes the risk engine by construction", () => {
    const r = sizePosition({ ...base, score: 0.9 });
    const d = evaluate(entry({ qty: r.qty, limitPrice: r.limitPrice }), ctx());
    expect(d.approved).toBe(true);
  });
});

describe("exitSignal", () => {
  const position = (o: Partial<PositionState> = {}): PositionState => ({
    symbol: "XYZ",
    qty: "100",
    avgEntryPrice: "50",
    entryAtUtc: et("2026-12-14", "10:00").toISOString(),
    entrySessionDate: "2026-12-14",
    tradeClass: "SWING",
    eventReferencePrice: "49.50",
    highWaterMark: "50.50",
    deadlineUtc: "2026-12-16T20:40:00Z",
    ...o,
  });
  const mkt = (price: string, o: Partial<MarketState> = {}): MarketState => ({
    price,
    sessionDate: "2026-12-14",
    sessionCloseUtc: "2026-12-14T21:00:00Z",
    ...o,
  });
  const at = et("2026-12-14", "12:00");

  it("holds when nothing triggers", () => {
    expect(exitSignal(position(), mkt("50.50"), DEFAULT_POLICY, at)).toBeNull();
  });
  it("stop-loss at -3%", () => {
    expect(exitSignal(position(), mkt("48.50"), DEFAULT_POLICY, at)?.reason).toBe("stop_loss");
  });
  it("take-profit at +6%", () => {
    expect(exitSignal(position({ highWaterMark: "53" }), mkt("53.00"), DEFAULT_POLICY, at)?.reason).toBe("take_profit");
  });
  it("trailing stop after +3%: max(entry, HWM x 0.98)", () => {
    // HWM 52.5 (+5%) -> trail 51.45; price 51.40 hits it
    expect(exitSignal(position({ highWaterMark: "52.50" }), mkt("51.40"), DEFAULT_POLICY, at)?.reason).toBe("trailing_stop");
    expect(exitSignal(position({ highWaterMark: "52.50" }), mkt("51.50"), DEFAULT_POLICY, at)).toBeNull();
  });
  it("thesis invalidation: bearish event, retraction, failed confirmation", () => {
    expect(exitSignal(position(), mkt("50.5", { bearishEvent: { pBearish: 0.7 } }), DEFAULT_POLICY, at)?.reason).toBe("thesis_invalidated");
    expect(exitSignal(position(), mkt("50.5", { retraction: true }), DEFAULT_POLICY, at)?.reason).toBe("thesis_invalidated");
    const early = et("2026-12-14", "10:20");
    expect(exitSignal(position(), mkt("49.40"), DEFAULT_POLICY, early)?.reason).toBe("thesis_invalidated");
  });
  it("INTRADAY time stop at 15:45 ET (15 min before the calendar close)", () => {
    const p = position({ tradeClass: "INTRADAY" });
    expect(exitSignal(p, mkt("50.5"), DEFAULT_POLICY, et("2026-12-14", "15:44"))).toBeNull();
    expect(exitSignal(p, mkt("50.5"), DEFAULT_POLICY, et("2026-12-14", "15:45"))?.reason).toBe("time_stop");
  });
  it("SWING soft time stop on D+1 unless the trailing stop is active and in profit", () => {
    const d1 = mkt("50.5", { sessionDate: "2026-12-15", sessionCloseUtc: "2026-12-15T21:00:00Z" });
    const t = et("2026-12-15", "15:46");
    expect(exitSignal(position(), d1, DEFAULT_POLICY, t)?.reason).toBe("time_stop");
    expect(exitSignal(position({ highWaterMark: "52" }), { ...d1, price: "51.5" }, DEFAULT_POLICY, t)).toBeNull();
  });
  it("holding deadline: sells from 10 min before the deadline", () => {
    const d2 = mkt("50.5", { sessionDate: "2026-12-16", sessionCloseUtc: "2026-12-16T21:00:00Z" });
    expect(exitSignal(position({ highWaterMark: "52" }), { ...d2, price: "51.5" }, DEFAULT_POLICY, et("2026-12-16", "15:30"))?.reason).toBe(
      "holding_deadline",
    );
  });
});
