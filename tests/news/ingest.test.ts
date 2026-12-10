import { beforeEach, describe, expect, it } from "vitest";
import type { NewsItem } from "@/contracts/intel";
import { _resetIngestStateForTests, dedupeKey, ingest, normalizeHeadline, sameStory } from "@/news/ingest";
import { FakeDb } from "../intel/fakeDb";

const item = (over: Partial<NewsItem>): NewsItem => ({
  sourceId: "prnewswire:release",
  externalId: "x1",
  canonicalUrl: "https://example.test/x1",
  headline: "Acme Robotics Wins $250 Million Defense Contract",
  publishedAt: "2026-12-10T14:05:00.000Z",
  symbols: ["ACMR"],
  ...over,
});

beforeEach(() => _resetIngestStateForTests());

describe("dedupe key", () => {
  it("is stable across case, punctuation, wire tags and exchange-ticker tags", () => {
    expect(normalizeHeadline("Acme Robotics (NASDAQ: ACMR) Wins $250 Million Defense Contract - PR Newswire")).toBe(
      "acme robotics wins 250 million defense contract",
    );
    expect(dedupeKey(item({}))).toBe(dedupeKey(item({ headline: "ACME ROBOTICS WINS $250 MILLION DEFENSE CONTRACT!", symbols: ["acmr"] })));
    expect(dedupeKey(item({}))).not.toBe(dedupeKey(item({ symbols: ["OTHR"] })));
    expect(dedupeKey(item({}))).not.toBe(dedupeKey(item({ publishedAt: "2026-12-11T14:05:00.000Z" })));
  });

  it("treats near-identical long headlines as the same story but not different ones", () => {
    expect(sameStory("Acme Robotics Wins $250 Million Defense Contract From US Army", "Acme Robotics Wins $250 Million Defense Contract From U.S. Army")).toBe(false);
    expect(sameStory("Acme Robotics Wins $250 Million Defense Contract From the US Army Today", "Acme Robotics Wins $250 Million Defense Contract From the US Army")).toBe(true);
    expect(sameStory("Acme Robotics Wins Contract", "Acme Robotics Misses Estimates")).toBe(false);
  });
});

describe("ingest", () => {
  it("clusters syndicated copies across sources into one dedupe_key and marks the copy", async () => {
    const db = new FakeDb();
    const prn = item({ externalId: "prn-1", symbols: [] }); // PRN text gave no ticker
    const alpacaCopy = item({
      sourceId: "alpaca:press_release",
      externalId: "41234567",
      headline: "Acme Robotics Wins $250 Million Defense Contract - Globe Newswire",
      publishedAt: "2026-12-10T14:06:10.000Z",
      symbols: ["ACMR"],
    });
    const res = await ingest([alpacaCopy, prn], { db: db.query });
    expect(res.map((r) => r.status)).toEqual(["inserted", "inserted"]);
    expect(res[0].dedupeKey).toBe(res[1].dedupeKey);
    const first = res.find((r) => r.externalId === "prn-1")!;
    const copy = res.find((r) => r.externalId === "41234567")!;
    expect(first.duplicateOf).toBeNull();
    expect(copy.duplicateOf).toBe(first.id);
    expect(db.events.find((e) => e.id === copy.id)!.raw).toMatchObject({ duplicate_of: first.id });
    expect(db.sources.size).toBe(5); // source rows ensured with priors
  });

  it("does not cluster the same headline outside the 120-minute window", async () => {
    const db = new FakeDb();
    const a = await ingest([item({ externalId: "a", publishedAt: "2026-12-10T14:00:00.000Z" })], { db: db.query });
    const b = await ingest(
      [item({ sourceId: "alpaca:staff", externalId: "b", publishedAt: "2026-12-10T16:30:00.000Z", symbols: ["ACMR", "XYZ"] })],
      { db: db.query },
    );
    expect(b[0].duplicateOf).toBeNull();
    expect(b[0].dedupeKey).not.toBe(a[0].dedupeKey);
  });

  it("is idempotent on (source_id, external_id)", async () => {
    const db = new FakeDb();
    await ingest([item({})], { db: db.query });
    const again = await ingest([item({})], { db: db.query });
    expect(again[0].status).toBe("already_ingested");
    expect(db.events).toHaveLength(1);
  });
});
