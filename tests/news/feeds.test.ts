import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type AlpacaNewsArticle, classifyAlpacaPublisher, fetchNew as alpacaFetchNew, mapAlpacaArticle } from "@/news/alpaca";
import { extractTickersFromText, fetchNew as prnFetchNew, parsePrnRss, PRN_FEED_URL } from "@/news/prnewswire";
import { etToIso, fetchHalts, parseHaltsRss, HALTS_FEED_URL } from "@/news/halts";
import { FakeDb } from "../intel/fakeDb";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

// HANDWRITTEN, recorded-shape Alpaca News article (fields per Alpaca /v1beta1/news docs; values illustrative).
const ARTICLE: AlpacaNewsArticle = {
  id: 41234567,
  headline: "Acme Robotics Wins $250 Million Defense Contract",
  author: "Globe Newswire",
  created_at: "2026-12-10T14:05:30Z",
  updated_at: "2026-12-10T15:59:00Z",
  summary: "Acme Robotics announced a <b>$250 million</b> award.",
  content: "<p>BOSTON -- Acme Robotics, Inc. today announced it has been awarded a $250 million contract.</p>",
  symbols: ["ACMR", "acmr", "BRK.B", "TOOLONG1"],
  source: "benzinga",
  url: "https://www.benzinga.com/pressreleases/26/12/41234567/acme",
};

describe("Alpaca news mapping", () => {
  it("maps fields, uses created_at (first seen) and strips HTML", () => {
    const item = mapAlpacaArticle(ARTICLE)!;
    expect(item).toMatchObject({
      sourceId: "alpaca:press_release",
      externalId: "41234567",
      publishedAt: "2026-12-10T14:05:30.000Z",
      sourceUpdatedAt: "2026-12-10T15:59:00.000Z",
      symbols: ["ACMR", "BRK.B"],
      summary: "Acme Robotics announced a $250 million award.",
    });
    expect(item.bodyExcerpt).toBe("BOSTON -- Acme Robotics, Inc. today announced it has been awarded a $250 million contract.");
  });

  it("classifies wire copy as press_release and everything else as staff", () => {
    expect(classifyAlpacaPublisher({ author: "PRNewswire", source: "benzinga", headline: "x" })).toBe("alpaca:press_release");
    expect(classifyAlpacaPublisher({ author: "Business Wire", source: "benzinga", headline: "x" })).toBe("alpaca:press_release");
    expect(classifyAlpacaPublisher({ author: "Benzinga Newsdesk", source: "benzinga", headline: "x" })).toBe("alpaca:staff");
    expect(classifyAlpacaPublisher({ author: null, source: "benzinga", headline: "x" })).toBe("alpaca:staff");
  });

  it("follows next_page_token and passes the since window", async () => {
    const calls: Record<string, unknown>[] = [];
    const items = await alpacaFetchNew({
      since: new Date("2026-12-10T14:00:00Z"),
      getNews: async (p) => {
        calls.push(p);
        return p.pageToken
          ? { news: [{ ...ARTICLE, id: 2 }], next_page_token: null }
          : { news: [ARTICLE], next_page_token: "tok-2" };
      },
    });
    expect(items.map((i) => i.externalId)).toEqual(["41234567", "2"]);
    expect(calls[0]).toMatchObject({ start: "2026-12-10T14:00:00.000Z", includeContent: true });
    expect(calls[1].pageToken).toBe("tok-2");
  });
});

describe("PR Newswire RSS", () => {
  it("parses items and extracts only exchange-qualified US tickers as unverified candidates", () => {
    const items = parsePrnRss(fx("prnewswire.handwritten.xml"));
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      sourceId: "prnewswire:release",
      headline: "Acme Robotics Wins $250 Million Defense Contract",
      publishedAt: "2026-12-10T14:05:00.000Z",
      symbols: ["ACMR"],
      raw: { symbolsFromText: true },
    });
    expect(extractTickersFromText("Foo (NYSE American: OLDR) and (TSX: ABC) and (OTCQX: ZZZZ)")).toEqual(["OLDR"]);
  });

  it("fetchNew drops items at or before `since`", async () => {
    const items = await prnFetchNew({
      since: new Date("2026-12-10T00:00:00Z"),
      fetchImpl: async (url) => {
        expect(url).toBe(PRN_FEED_URL);
        return new Response(fx("prnewswire.handwritten.xml"));
      },
    });
    expect(items.map((i) => i.symbols[0])).toEqual(["ACMR", "WDGT"]);
  });
});

describe("Nasdaq trade halts", () => {
  it("converts ET halt times to UTC and flags resumptions", () => {
    expect(etToIso("12/10/2026", "10:15:32.123")).toBe("2026-12-10T15:15:32.000Z");
    const halts = parseHaltsRss(fx("nasdaq-halts.handwritten.xml"), new Date("2026-12-10T15:30:00Z"));
    expect(halts).toEqual([
      { symbol: "HALT", haltTime: "2026-12-10T15:15:32.000Z", reasonCode: "T1", resumed: false },
      { symbol: "LUDP", haltTime: "2026-12-10T14:40:00.000Z", reasonCode: "LUDP", resumed: true },
    ]);
  });

  it("enforces ≤1 fetch per minute across callers and serves the cache in between", async () => {
    const db = new FakeDb();
    let fetches = 0;
    const fetchImpl = async (url: string) => {
      expect(url).toBe(HALTS_FEED_URL);
      fetches++;
      return new Response(fx("nasdaq-halts.handwritten.xml"));
    };
    const t0 = new Date("2026-12-10T15:30:00Z");
    const a = await fetchHalts({ fetchImpl, now: t0, db: db.query });
    const b = await fetchHalts({ fetchImpl, now: new Date(t0.getTime() + 30_000), db: db.query });
    expect(fetches).toBe(1);
    expect(b).toEqual(a);
    await fetchHalts({ fetchImpl, now: new Date(t0.getTime() + 61_000), db: db.query });
    expect(fetches).toBe(2);
  });
});
