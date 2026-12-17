import { describe, expect, it } from "vitest";
import { runReport, runTick, stopPriceFor, corroborated } from "@/jobs/tick";
import { CredentialsMissingError } from "@/jobs/env";
import {
  EVENT,
  NOW,
  SIDE_EFFECT,
  World,
  assessResult,
  assessment,
  brokerPosition,
  intradayBars,
  jobCtx,
  order,
  policy,
  position,
  FakeTickBroker,
} from "./fakes";

const at = (iso: string) => new Date(iso);
/** A position entered Wed 9 Dec: with max hold 3 its deadline (Fri 11 Dec 15:40 ET) has passed. */
const overduePosition = () => position({ entrySession: "2026-12-09", openedAt: "2026-12-09T15:00:00Z" });

function withHeld(w: World, p = overduePosition()) {
  w.active = [p];
  w.fakeBroker.positions = [brokerPosition({ symbol: p.symbol })];
  w.fakeBroker.orders = [order({ id: "stop-1" })];
  w.active[0].stopOrderId = "stop-1";
}

describe("tick: credentials and phase isolation", () => {
  it("missing credentials skip the broker phases with 'credentials missing' and the tick still completes", async () => {
    const w = new World();
    w.broker = new CredentialsMissingError("ALPACA_DEV_KEY_ID, ALPACA_DEV_SECRET_KEY");
    w.unlearned = ["pos-closed"];
    w.now = at("2026-12-14T14:00:00Z"); // 19:30 IST: report due
    const s = await runTick(jobCtx(), w.deps());
    for (const p of ["reconcile", "stops", "exits", "snapshot", "entries"] as const) {
      expect(s.phases[p]).toEqual({ status: "skipped", detail: "credentials missing" });
    }
    expect(s.phases.news?.fetched).toMatchObject({ alpaca: "credentials missing", edgar: 0, prnewswire: 0 });
    expect(w.calls).toContain("applyOutcome:pos-closed");
    expect(w.calls).toContain("sendEmail:daily_report:2026-12-14");
  });

  it("a failing reconcile and a failing news fetch/ingest do not block stops, exits, learning or the report", async () => {
    const w = new World();
    withHeld(w);
    w.unlearned = ["pos-closed"];
    w.now = at("2026-12-14T15:30:00Z");
    const deps = w.deps({
      reconcile: async () => {
        throw new Error("alpaca 503");
      },
      fetchEdgar: async () => {
        throw new Error("EDGAR feed HTTP 503");
      },
      ingest: async () => {
        throw new Error("db down");
      },
    });
    const s = await runTick(jobCtx(), deps);
    expect(s.phases.reconcile).toMatchObject({ status: "error", detail: expect.stringContaining("alpaca 503") });
    expect(s.phases.news).toMatchObject({ status: "error", detail: expect.stringContaining("db down") });
    expect(w.calls).toContain("exitPosition:pos-1:holding_deadline");
    expect(w.calls).toContain("applyOutcome:pos-closed");
    expect(w.state.get("news_cursor")).toBeUndefined(); // ingest failed → cursor not advanced
  });

  it("an unreadable policy still lets exits run (defaults) and blocks entries", async () => {
    const w = new World();
    withHeld(w);
    w.policy = new Error("policy_versions v9 failed validation");
    w.events = [EVENT];
    const s = await runTick(jobCtx(), w.deps());
    expect(w.calls).toContain("exitPosition:pos-1:holding_deadline");
    expect(s.phases.entries).toEqual({ status: "skipped", detail: "policy unavailable" });
    expect(w.calls.some((c) => c.startsWith("assessEvent"))).toBe(false);
  });
});

describe("tick: exits and stops", () => {
  it("exits run while entries are suspended, and entries never assess", async () => {
    const w = new World();
    withHeld(w);
    w.state.set("entries_suspended", { suspended: true, reason: "manual halt" });
    w.events = [EVENT];
    const s = await runTick(jobCtx(), w.deps());
    expect(w.calls).toContain("exitPosition:pos-1:holding_deadline");
    expect(s.phases.entries).toEqual({ status: "skipped", detail: "entries suspended" });
    expect(w.calls.some((c) => c.startsWith("assessEvent") || c.startsWith("openPosition"))).toBe(false);
  });

  it("policy flatten_now exits every held position (manual_flatten) and halts entries", async () => {
    const w = new World();
    w.policy = policy({ flatten_now: true, trading_halted: true }, 3);
    const p = position(); // fresh position, no other exit reason
    w.active = [p];
    w.fakeBroker.positions = [brokerPosition()];
    w.events = [EVENT];
    const s = await runTick(jobCtx(), w.deps());
    expect(w.calls).toContain("exitPosition:pos-1:manual_flatten");
    expect(s.phases.entries).toEqual({ status: "skipped", detail: "policy halts trading" });
  });

  it("does not resend an exit while one is already working at the broker", async () => {
    const w = new World();
    withHeld(w);
    w.fakeBroker.orders = [order({ id: "x1", clientOrderId: "al-exit-ACME-pos1-1", type: "market" })];
    const s = await runTick(jobCtx(), w.deps());
    expect(w.calls.some((c) => c.startsWith("exitPosition"))).toBe(false);
    expect(s.phases.exits?.results).toEqual([{ symbol: "ACME", reason: "holding_deadline", status: "exit_working" }]);
  });

  it("exits do not run while the market is closed", async () => {
    const w = new World();
    withHeld(w);
    w.fakeBroker.clock.isOpen = false;
    const s = await runTick(jobCtx(), w.deps());
    expect(s.phases.exits).toEqual({ status: "skipped", detail: "market closed" });
    expect(w.calls.some((c) => c.startsWith("exitPosition"))).toBe(false);
  });

  it("places a protective stop at the policy stop % for an open position without a resting stop", async () => {
    const w = new World();
    w.policy = policy({ stop_loss_pct: 3 });
    w.active = [position({ entryAvgPrice: "101.37" })];
    w.fakeBroker.positions = [brokerPosition()];
    await runTick(jobCtx(), w.deps());
    expect(stopPriceFor("101.37", 3)).toBe("98.32"); // 101.37 x 0.97 = 98.3289, rounded down to the cent
    expect(w.calls).toContain("placeProtectiveStop:pos-1:98.32");
  });

  it("leaves a resting stop alone", async () => {
    const w = new World();
    w.active = [position({ stopOrderId: "stop-1" })];
    w.fakeBroker.positions = [brokerPosition()];
    w.fakeBroker.orders = [order({ id: "stop-1" })];
    await runTick(jobCtx(), w.deps());
    expect(w.calls.some((c) => c.startsWith("placeProtectiveStop"))).toBe(false);
  });
});

describe("tick: entry gating", () => {
  const assessed = (w: World) => w.calls.some((c) => c.startsWith("assessEvent"));

  it("no entry outside the entry window (09:32 ET)", async () => {
    const w = new World();
    w.events = [EVENT];
    w.now = at("2026-12-14T14:32:00Z");
    const s = await runTick(jobCtx(), w.deps());
    expect(s.phases.entries).toEqual({ status: "skipped", detail: "outside entry window 09:35-15:00 ET" });
    expect(w.calls).not.toContain("selectEvents");
  });

  it("no entry after the 14:30 ET cutoff on the final pilot session", async () => {
    const w = new World();
    w.events = [EVENT];
    w.now = at("2026-12-18T19:45:00Z"); // 14:45 ET Fri 18 Dec
    const s = await runTick(jobCtx(), w.deps());
    expect(s.phases.entries?.detail).toBe("outside entry window 09:35-14:30 ET");
    expect(assessed(w)).toBe(false);
  });

  it("no entry when the market is closed", async () => {
    const w = new World();
    w.events = [EVENT];
    w.fakeBroker.clock.isOpen = false;
    const s = await runTick(jobCtx(), w.deps());
    expect(s.phases.entries).toEqual({ status: "skipped", detail: "market closed" });
    expect(assessed(w)).toBe(false);
  });

  it("no entry (and no LLM call) when the AI budget is exhausted", async () => {
    const w = new World();
    w.events = [EVENT];
    w.budgetOk = false;
    const s = await runTick(jobCtx(), w.deps());
    expect(s.phases.entries?.detail).toMatch(/AI budget exhausted/);
    expect(assessed(w)).toBe(false);
  });

  it("no entry before the pilot unless a dev run opts in", async () => {
    const w = new World();
    w.events = [EVENT];
    w.now = at("2026-12-11T15:30:00Z");
    const s = await runTick(jobCtx(), w.deps());
    expect(s.phases.entries?.detail).toMatch(/outside pilot sessions/);
    expect(assessed(w)).toBe(false);
  });

  it("fails closed when the halt list is unavailable", async () => {
    const w = new World();
    w.events = [EVENT];
    const s = await runTick(
      jobCtx(),
      w.deps({
        fetchHalts: async () => {
          throw new Error("halts_unavailable");
        },
      }),
    );
    expect(s.phases.entries?.detail).toBe("halt list unavailable (fail closed)");
    expect(assessed(w)).toBe(false);
  });
});

describe("tick: entry pipeline and candidate rows", () => {
  it("a Gemini limit error raises one incident and stops assessing for this tick", async () => {
    const w = new World();
    w.events = [EVENT, { ...EVENT, id: "ev-2", dedupeKey: "other" }];
    w.assess = () => {
      throw new Error('{"error":{"code":429,"message":"Quota exceeded for metric: generate_content_free_tier_requests, limit: 300","status":"RESOURCE_EXHAUSTED"}}');
    };
    const s = await runTick(jobCtx(), w.deps());
    expect(w.calls.filter((c) => c.startsWith("assessEvent:"))).toHaveLength(1);
    expect(w.calls).toContain("raiseIncident:medium:ai_rate_limited");
    expect(s.phases.entries).toMatchObject({ status: "error" });
  });

  it("assesses analyst-rating headlines last, and not at all once half the day's AI calls are used (D12)", async () => {
    const analyst = { ...EVENT, id: "ev-analyst", dedupeKey: "a", headline: "Big Bank Upgrades Acme Corp to Buy", publishedAt: "2026-12-14T15:25:00.000Z" };
    const w = new World();
    w.events = [analyst, EVENT];
    await runTick(jobCtx(), w.deps());
    expect(w.calls.filter((c) => c.startsWith("assessEvent:"))).toEqual(["assessEvent:ev-1", "assessEvent:ev-analyst"]);
    const late = new World();
    late.events = [analyst];
    late.aiCallsToday = 140;
    await runTick(jobCtx(), late.deps());
    expect(late.calls.filter((c) => c.startsWith("assessEvent:"))).toEqual([]);
  });

  it("an event naming no stock Alpaca can trade never reaches the model (D12)", async () => {
    const w = new World();
    w.events = [{ ...EVENT, id: "ev-otc", symbols: ["ZZOTC"] }];
    const broker = w.broker as FakeTickBroker;
    broker.asset = { ...broker.asset, symbol: "ZZOTC", exchange: "OTC" };
    await runTick(jobCtx(), w.deps());
    expect(broker.calls).toContain("getAsset");
    expect(w.calls.filter((c) => c.startsWith("assessEvent:"))).toEqual([]);
  });

  it("an approved candidate is written as 'trade' BEFORE openPosition submits the sized limit order", async () => {
    const w = new World();
    w.events = [EVENT];
    const s = await runTick(jobCtx(), w.deps());
    expect(w.candidates).toHaveLength(1);
    const c = w.candidates[0];
    expect(c).toMatchObject({ assessmentId: "as-1", symbol: "ACME", decision: "trade", rejectReason: null, threshold: 0.65, policyVersion: 1 });
    expect(c.score).toBeGreaterThan(0.8);
    const open = w.calls.findIndex((x) => x.startsWith("openPosition"));
    expect(w.calls.indexOf("insertCandidate:trade")).toBeLessThan(open);
    // 6.5% target of $100k at limit 102.32 (ask 102.02 x 1.003, rounded down) with the 0.5% buffer → 63 shares.
    expect(w.calls[open]).toBe("openPosition:ACME:63@102.32");
    expect(s.phases.entries).toMatchObject({ status: "ok", outcomes: [{ event: "ev-1", symbol: "ACME", decision: "trade", submit: "acknowledged" }] });
  });

  it("a bearish assessment is persisted as a reject without fetching market data", async () => {
    const w = new World();
    w.events = [EVENT];
    w.assess = () => assessResult({ output: assessment({ direction: "bearish" }) });
    await runTick(jobCtx(), w.deps());
    expect(w.candidates).toHaveLength(1);
    expect(w.candidates[0]).toMatchObject({ decision: "reject", rejectReason: "gates:bullish" });
    expect(w.fakeBroker.calls).not.toContain("getLatestQuote");
    expect(w.calls.some((c) => c.startsWith("openPosition"))).toBe(false);
  });

  it("an intel-rejected assessment (evidence not verbatim) still writes a candidate reject", async () => {
    const w = new World();
    w.events = [EVENT];
    w.assess = () => assessResult({ evidenceVerified: false, rejectedReason: "evidence_not_verbatim" });
    await runTick(jobCtx(), w.deps());
    expect(w.candidates[0]).toMatchObject({ decision: "reject", rejectReason: "assessment:evidence_not_verbatim" });
  });

  it("no market confirmation (SPY moved as much as the stock) is a reject with the gate named", async () => {
    const w = new World();
    w.events = [EVENT];
    w.fakeBroker.intraday = intradayBars({ before: 100, after: 102 }, { before: 500, after: 510 }, new Date(EVENT.publishedAt));
    await runTick(jobCtx(), w.deps());
    expect(w.candidates[0]).toMatchObject({ decision: "reject", rejectReason: "gates:confirmation_r_ex" });
    expect((w.candidates[0].market as { rExPct: number }).rExPct).toBeCloseTo(0, 6);
    expect(w.calls.some((c) => c.startsWith("openPosition"))).toBe(false);
  });

  it("a liquid stock with a wide IEX-only quote is priced from the last trade, not the inflated ask (D13)", async () => {
    const w = new World();
    w.events = [EVENT];
    // adv20 = $100M (fixture daily bars), IEX ask 3.9% above the last trade: before D13 this failed risk:quote_sane.
    w.fakeBroker.quote = { ...w.fakeBroker.quote, bid: "99.00", ask: "106.00", last: "102.00" };
    await runTick(jobCtx(), w.deps());
    expect(w.candidates[0]).toMatchObject({ decision: "trade", rejectReason: null });
    const m = w.candidates[0].market as { quote: { ask: string }; iexQuote: { ask: string }; pricedFrom: string };
    expect(m.quote.ask).toBe("102.00");
    expect(m.iexQuote.ask).toBe("106.00");
    expect(m.pricedFrom).toMatch(/last trade/);
    // limit = last 102.00 x 1.003 rounded down = 102.30, never the IEX ask
    expect(w.calls.find((c) => c.startsWith("openPosition"))).toMatch(/^openPosition:ACME:\d+@102\.30$/);
  });

  it("a thinly traded stock with a wide quote is still refused (no last-trade pricing below $100M a day)", async () => {
    const w = new World();
    w.events = [EVENT];
    w.fakeBroker.daily = { ...w.fakeBroker.daily, ACME: w.fakeBroker.daily.ACME.map((b) => ({ ...b, v: "100000" })) };
    w.fakeBroker.quote = { ...w.fakeBroker.quote, bid: "99.00", ask: "106.00", last: "102.00" };
    await runTick(jobCtx(), w.deps());
    expect(w.candidates[0].decision).toBe("reject");
    expect((w.candidates[0].market as { quote: { ask: string } }).quote.ask).toBe("106.00");
    expect(w.calls.some((c) => c.startsWith("openPosition"))).toBe(false);
  });

  it("a risk rejection (asset not tradable) is persisted with the failed check and never submitted", async () => {
    const w = new World();
    w.events = [EVENT];
    w.fakeBroker.asset.tradable = false;
    await runTick(jobCtx(), w.deps());
    expect(w.candidates[0]).toMatchObject({ decision: "reject", rejectReason: "risk:asset_tradable" });
    expect(w.calls.some((c) => c.startsWith("openPosition"))).toBe(false);
  });

  it("corroboration needs an independent source, not two company-issued copies", () => {
    expect(corroborated("edgar:8-K", ["edgar:8-K", "prnewswire:release"])).toBe(false);
    expect(corroborated("edgar:8-K", ["edgar:8-K", "alpaca:staff"])).toBe(true);
    expect(corroborated("alpaca:staff", ["alpaca:staff", "edgar:8-K"])).toBe(true);
  });
});

describe("tick: abort signal and time budget", () => {
  it("an aborted signal stops every side effect", async () => {
    const w = new World();
    withHeld(w);
    w.active[0].stopOrderId = null;
    w.fakeBroker.orders = [];
    w.events = [EVENT];
    w.unlearned = ["pos-closed"];
    w.now = at("2026-12-14T15:30:00Z");
    const ac = new AbortController();
    ac.abort();
    const s = await runTick(jobCtx(ac.signal), w.deps());
    expect(w.calls.filter((c) => SIDE_EFFECT.test(c))).toEqual([]);
    expect(s.stopped).toBe("aborted");
  });

  it("an exhausted time budget stops new work but the risk budget still allows exits", async () => {
    const w = new World();
    withHeld(w);
    w.events = [EVENT];
    const s = await runTick(jobCtx(), w.deps(), { budgetMs: -1 });
    expect(w.calls).toContain("exitPosition:pos-1:holding_deadline");
    expect(w.calls.some((c) => /^(openPosition|assessEvent|ingest|sendEmail|insertSnapshot)/.test(c))).toBe(false);
    expect(s.stopped).toBe("time budget");
  });
});

describe("tick: snapshots and news cadence", () => {
  it("snapshots at most every 5 minutes while open, and once after the session close", async () => {
    const w = new World();
    await runTick(jobCtx(), w.deps());
    w.now = new Date(NOW.getTime() + 60_000);
    await runTick(jobCtx(), w.deps());
    expect(w.snapshots).toHaveLength(1);
    w.now = new Date(NOW.getTime() + 5 * 60_000);
    await runTick(jobCtx(), w.deps());
    expect(w.snapshots).toHaveLength(2);
    // after the close (16:05 ET): one close snapshot, then none
    w.fakeBroker.clock.isOpen = false;
    w.now = at("2026-12-14T21:05:00Z");
    await runTick(jobCtx(), w.deps());
    w.now = at("2026-12-14T21:30:00Z");
    await runTick(jobCtx(), w.deps());
    expect(w.snapshots).toHaveLength(3);
    expect((w.snapshots[2].raw as { reason: string }).reason).toBe("session_close");
  });

  it("news is fetched at most every ~2 minutes, also outside market hours, and the cursor advances", async () => {
    const w = new World();
    w.fakeBroker.clock.isOpen = false;
    w.now = at("2026-12-14T13:00:00Z"); // 08:00 ET, pre-open
    await runTick(jobCtx(), w.deps());
    w.now = at("2026-12-14T13:01:00Z");
    await runTick(jobCtx(), w.deps());
    w.now = at("2026-12-14T13:02:00Z");
    await runTick(jobCtx(), w.deps());
    expect(w.calls.filter((c) => c === "fetchEdgar")).toHaveLength(2);
    expect(w.calls.filter((c) => c === "fetchAlpacaNews")).toHaveLength(2);
    expect(w.state.get("news_cursor")).toEqual({ edgar: "2026-12-14T13:02:00.000Z", prnewswire: "2026-12-14T13:02:00.000Z", alpaca: "2026-12-14T13:02:00.000Z" });
  });
});

describe("tick: reports", () => {
  it("sends the daily report once per IST date after report_time_ist, including the first (pre-pilot) day", async () => {
    const w = new World();
    w.fakeBroker.clock.isOpen = false;
    w.now = at("2026-12-12T13:00:00Z"); // Sat 18:30 IST: before 19:00
    await runTick(jobCtx(), w.deps());
    expect(w.sent).toHaveLength(0);
    w.now = at("2026-12-12T13:31:00Z"); // 19:01 IST
    await runTick(jobCtx(), w.deps());
    w.now = at("2026-12-12T13:32:00Z");
    await runTick(jobCtx(), w.deps());
    expect(w.sent.map((m) => [m.kind, m.idempotencyKey, m.to])).toEqual([["daily_report", "daily_report:2026-12-12", "squad_1@pg27.mesaschool.co"]]);
    expect(w.calls.filter((c) => c.startsWith("recordFixedCosts"))).toEqual(["recordFixedCosts:2026-12-12"]);
  });

  it("never re-sends a report whose idempotency key is already in the outbox (any status)", async () => {
    const w = new World();
    w.now = at("2026-12-15T13:45:00Z");
    w.outbox.add("daily_report:2026-12-15");
    const s = await runTick(jobCtx(), w.deps());
    expect(w.sent).toHaveLength(0);
    expect(s.phases.report?.daily).toBe("already queued");
  });

  it("sends the final report once, after the final flat on 18 Dec", async () => {
    const w = new World();
    w.active = [position()];
    w.fakeBroker.positions = [brokerPosition()];
    w.now = at("2026-12-18T20:36:00Z"); // 15:36 ET, still holding
    let s = await runTick(jobCtx(), w.deps());
    expect(s.phases.report?.final).toBe("waiting for final flat");
    w.active = [];
    w.fakeBroker.positions = [];
    w.now = at("2026-12-18T20:40:00Z");
    await runTick(jobCtx(), w.deps());
    w.now = at("2026-12-18T20:41:00Z");
    s = await runTick(jobCtx(), w.deps());
    expect(w.sent.filter((m) => m.kind === "final_report").map((m) => m.idempotencyKey)).toEqual(["final_report:2026-12-18"]);
    expect(s.phases.report?.final).toBe("already queued");
  });

  it("the report job ignores report time outside production but uses the same key, and respects it in production", async () => {
    const w = new World();
    w.now = at("2026-12-13T05:00:00Z"); // 10:30 IST
    await runReport(jobCtx(), w.deps());
    expect(w.sent.map((m) => m.idempotencyKey)).toEqual(["daily_report:2026-12-13"]);
    await runReport(jobCtx(), w.deps());
    expect(w.sent).toHaveLength(1);

    const prod = new World();
    prod.env = { ...prod.env, VERCEL_ENV: "production" };
    prod.now = at("2026-12-13T05:00:00Z");
    const s = await runReport(jobCtx(), prod.deps());
    expect(prod.sent).toHaveLength(0);
    expect(s.phases.report?.daily).toBe("not due");
  });

  it("skips reports when mail credentials are missing (does not burn the idempotency key)", async () => {
    const w = new World();
    w.env = {};
    w.now = at("2026-12-14T14:00:00Z");
    const s = await runTick(jobCtx(), w.deps());
    expect(s.phases.report).toEqual({ status: "skipped", detail: "mail credentials missing" });
    expect(s.phases.mail).toEqual({ status: "skipped", detail: "mail credentials missing" });
  });
});
