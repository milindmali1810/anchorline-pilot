import { describe, expect, it } from "vitest";
import { type StoredEvent, freshness, prefilter, selectFromRows } from "@/intel/prefilter";

const NOON_ET = new Date("2026-12-14T17:00:00Z"); // Mon 14 Dec 2026 12:00 ET

const ev = (over: Partial<StoredEvent> = {}): StoredEvent => ({
  id: "e1",
  sourceId: "edgar:8-K",
  canonicalUrl: "https://www.sec.gov/x-index.htm",
  headline: "8-K - EXAMPLE APPLIANCE CORP: Item 2.02: Results of Operations and Financial Condition",
  summary: "Item 2.02: Results of Operations and Financial Condition",
  bodyExcerpt: null,
  publishedAt: "2026-12-14T16:40:00.000Z",
  symbols: ["EXAP"],
  cik: "0000320193",
  formType: "8-K",
  items: ["2.02", "9.01"],
  dedupeKey: "k1",
  ...over,
});

describe("prefilter: freshness and look-ahead", () => {
  it("passes a fresh, material, single-ticker 8-K", () => {
    const r = prefilter(ev(), { now: NOON_ET, clusterAssessed: false });
    expect(r).toMatchObject({ pass: true, reasons: [], candidates: ["EXAP"] });
  });

  it("rejects a stale intraday event (90 min old)", () => {
    const r = prefilter(ev({ publishedAt: "2026-12-14T15:30:00.000Z" }), { now: NOON_ET, clusterAssessed: false });
    expect(r.pass).toBe(false);
    expect(r.reasons).toContain("stale");
  });

  it("rejects an event published after `now` (look-ahead guard)", () => {
    const r = prefilter(ev({ publishedAt: "2026-12-14T17:10:00.000Z" }), { now: NOON_ET, clusterAssessed: false });
    expect(r.reasons).toContain("published_after_now");
    expect(r.reasons).not.toContain("stale");
  });

  it("keeps overnight events eligible until 10:30 ET, then drops them", () => {
    const weekend = "2026-12-12T15:00:00.000Z"; // Saturday, after Friday's close
    expect(freshness(weekend, new Date("2026-12-14T15:00:00Z"))).toMatchObject({ ok: true, overnight: true }); // 10:00 ET
    expect(freshness(weekend, new Date("2026-12-14T15:45:00Z")).ok).toBe(false); // 10:45 ET
    expect(freshness("2026-12-11T18:00:00.000Z", new Date("2026-12-14T15:00:00Z")).ok).toBe(false); // Fri 13:00 ET, before close
  });

  it("a repost does not refresh freshness: the cluster's first-seen time counts", () => {
    const r = prefilter(ev(), { now: NOON_ET, clusterAssessed: false, clusterFirstSeenAt: "2026-12-14T14:45:00.000Z" });
    expect(r.reasons).toContain("stale");
  });
});

describe("prefilter: materiality, symbols, duplicates", () => {
  it("skips exhibits-only and shareholder-vote 8-Ks without an LLM call", () => {
    expect(prefilter(ev({ items: ["9.01"] }), { now: NOON_ET, clusterAssessed: false }).reasons).toEqual(["low_materiality_8k_items"]);
    expect(prefilter(ev({ items: ["5.07"] }), { now: NOON_ET, clusterAssessed: false }).reasons).toEqual(["low_materiality_8k_items"]);
    expect(prefilter(ev({ items: [] }), { now: NOON_ET, clusterAssessed: false }).reasons).toEqual(["no_8k_items"]);
  });

  it("requires a plausible US ticker and rejects multi-ticker roundups", () => {
    expect(prefilter(ev({ symbols: [] }), { now: NOON_ET, clusterAssessed: false }).reasons).toContain("no_symbol");
    expect(prefilter(ev({ symbols: ["123", "TOOLONGX"] }), { now: NOON_ET, clusterAssessed: false }).reasons).toContain("no_plausible_ticker");
    const roundup = ev({ sourceId: "alpaca:staff", headline: "Earnings roundup: AAA, BBB, CCC, DDD report results", items: [], symbols: ["AAA", "BBB", "CCC", "DDD"] });
    expect(prefilter(roundup, { now: NOON_ET, clusterAssessed: false }).reasons).toContain("too_many_symbols");
  });

  it("excludes law-firm alerts, offerings and scheduling notices; needs event keywords", () => {
    const base = { sourceId: "prnewswire:release", items: [], symbols: ["WDGT"] };
    const reasons = (headline: string) => prefilter(ev({ ...base, headline, summary: null }), { now: NOON_ET, clusterAssessed: false }).reasons;
    expect(reasons("INVESTOR ALERT: Law Firm Announces Class Action Against Widget Co")).toEqual(["excluded_event_type"]);
    expect(reasons("Widget Co Announces Pricing of $50 Million Public Offering")).toEqual(["excluded_event_type"]);
    expect(reasons("Widget Co to Host Investor Day Webcast")).toEqual(["scheduling_notice"]);
    expect(reasons("Widget Co Celebrates Its Founders")).toEqual(["no_event_keywords"]);
    expect(reasons("Widget Co Announces 2027 Financial Calendar")).toEqual(["routine_notice"]);
    expect(reasons("Widget Co Reports Share Buyback Progress")).toEqual(["routine_notice"]);
    expect(reasons("Widget Co Extraordinary General Meeting Results")).toEqual(["routine_notice"]);
    expect(reasons("Widget Co Wins $40 Million Contract")).toEqual([]);
    expect(reasons("Widget Co Reports Record Third Quarter Results")).toEqual([]);
  });

  it("skips clusters already assessed and keeps only one event per cluster per batch", () => {
    expect(prefilter(ev(), { now: NOON_ET, clusterAssessed: true }).reasons).toEqual(["duplicate_cluster_assessed"]);
    const row = (id: string, cluster_assessed = false) => ({
      id, source_id: "edgar:8-K", canonical_url: "u", headline: ev().headline, summary: null, body_excerpt: null,
      published_at: "2026-12-14T16:40:00.000Z", symbols: ["EXAP"], cik: null, form_type: "8-K", items: ["2.02"],
      dedupe_key: "same", cluster_first_seen: "2026-12-14T16:40:00.000Z", cluster_assessed,
    });
    const sel = selectFromRows([row("a"), row("b")], NOON_ET);
    expect(sel.eligible.map((e) => e.event.id)).toEqual(["a"]);
    expect(sel.skipped[0]).toMatchObject({ event: { id: "b" }, reasons: ["duplicate_cluster_assessed"] });
  });
});
