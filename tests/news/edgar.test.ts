import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  EDGAR_FEED_URL,
  EDGAR_TICKERS_URL,
  _resetTickerCacheForTests,
  buildExcerpt,
  edgarUserAgent,
  fetchNew,
  getCikTickerMap,
  parseCompanyTickers,
  parseEdgarAtom,
  parseFilingIndex,
} from "@/news/edgar";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const ATOM = fx("edgar-8k-atom.handwritten.xml");
const TICKERS = fx("company-tickers.handwritten.json");
const INDEX = fx("edgar-filing-index.handwritten.htm");
const PRIMARY_DOC =
  "<html><body><p>UNITED STATES SECURITIES AND EXCHANGE COMMISSION</p><p>Check the appropriate box below</p>" +
  "<p>Item 2.02 Results of Operations and Financial Condition.</p><p>On December 10, 2026, Example Appliance Corp issued a press release.</p></body></html>";
const EX991 = `<html><body><p>Example Appliance Corp reports record quarterly revenue of $9.1 billion, up 14% year over year.</p>${"<p>Additional detail paragraph for length.</p>".repeat(300)}</body></html>`;
const ENV = { MAIL_ADDRESS: "ops@example.test" };

function fakeFetch(routes: Record<string, string>, log: { url: string; ua: string | null }[]) {
  return async (url: string, init?: RequestInit) => {
    log.push({ url, ua: new Headers(init?.headers).get("User-Agent") });
    const body = routes[url];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body, { status: 200 });
  };
}

beforeEach(() => _resetTickerCacheForTests());

describe("EDGAR Atom parsing", () => {
  it("parses form, company, padded CIK, accession, items and acceptance time", () => {
    const entries = parseEdgarAtom(ATOM);
    expect(entries).toHaveLength(5); // malformed title dropped
    const e = entries[0];
    expect(e).toMatchObject({
      formType: "8-K",
      company: "EXAMPLE APPLIANCE CORP",
      cik: "0000320193",
      role: "Filer",
      accession: "0000320193-26-000110",
      items: ["2.02", "9.01"],
      updated: "2026-12-10T21:30:12.000Z",
    });
    expect(e.itemLines).toEqual([
      "Item 2.02: Results of Operations and Financial Condition",
      "Item 9.01: Financial Statements and Exhibits",
    ]);
  });

  it("keeps company names containing parentheses and 8-K/A forms", () => {
    const entries = parseEdgarAtom(ATOM);
    expect(entries[1].company).toBe("BIOGEN STYLE THERAPEUTICS INC (MA)");
    expect(entries[1].cik).toBe("0001652044");
    expect(entries[3]).toMatchObject({ formType: "8-K/A", items: ["5.07"] });
    expect(entries[4].role).toBe("Subject");
  });
});

describe("CIK → ticker mapping", () => {
  it("maps zero-padded CIKs to every listed share class, upper-cased", () => {
    const map = parseCompanyTickers(JSON.parse(TICKERS));
    expect(map.get("0000320193")).toEqual(["EXAP"]);
    expect(map.get("0001652044")).toEqual(["BGST", "BGSTB"]);
    expect(map.get("0002222222")).toEqual(["VOTE"]);
    expect(map.has("_comment")).toBe(false);
  });

  it("caches the map in memory for 24 h", async () => {
    const log: { url: string; ua: string | null }[] = [];
    const f = fakeFetch({ [EDGAR_TICKERS_URL]: TICKERS }, log);
    const t0 = new Date("2026-12-10T12:00:00Z");
    await getCikTickerMap({ fetchImpl: f, now: t0, userAgent: "x" });
    await getCikTickerMap({ fetchImpl: f, now: new Date(t0.getTime() + 23 * 3600_000), userAgent: "x" });
    expect(log).toHaveLength(1);
    await getCikTickerMap({ fetchImpl: f, now: new Date(t0.getTime() + 25 * 3600_000), userAgent: "x" });
    expect(log).toHaveLength(2);
  });
});

describe("EDGAR fetchNew", () => {
  it("fails closed without MAIL_ADDRESS and makes no request", async () => {
    const log: { url: string; ua: string | null }[] = [];
    expect(() => edgarUserAgent({})).toThrow(/MAIL_ADDRESS/);
    await expect(fetchNew({ since: new Date(0), env: {}, fetchImpl: fakeFetch({}, log) })).rejects.toThrow(/MAIL_ADDRESS/);
    expect(log).toHaveLength(0);
  });

  it("sends the declared User-Agent, filters by time and role, maps tickers and caps document fetches", async () => {
    const log: { url: string; ua: string | null }[] = [];
    const base = "https://www.sec.gov/Archives/edgar/data/320193/000032019326000110/";
    const f = fakeFetch(
      {
        [EDGAR_FEED_URL]: ATOM,
        [EDGAR_TICKERS_URL]: TICKERS,
        [`${base}0000320193-26-000110-index.htm`]: INDEX,
        [`${base}exap-20261210.htm`]: PRIMARY_DOC,
        [`${base}exap-ex991.htm`]: EX991,
      },
      log,
    );
    const items = await fetchNew({
      since: new Date("2026-12-10T21:15:00Z"),
      env: ENV,
      fetchImpl: f,
      maxDocFetches: 1,
      sleepImpl: async () => {},
    });
    expect(log.every((l) => l.ua === "Anchorline Pilot ops@example.test")).toBe(true);
    expect(items.map((i) => i.externalId)).toEqual(["0000320193-26-000110", "0001652044-26-000077"]);
    const [exap, bio] = items;
    expect(exap).toMatchObject({ sourceId: "edgar:8-K", symbols: ["EXAP"], cik: "0000320193", items: ["2.02", "9.01"] });
    expect(exap.publishedAt).toBe("2026-12-10T21:30:12.000Z");
    expect(exap.bodyExcerpt!.startsWith("Item 2.02 Results of Operations")).toBe(true);
    expect(exap.bodyExcerpt).toContain("record quarterly revenue of $9.1 billion");
    expect(Buffer.byteLength(exap.bodyExcerpt!, "utf8")).toBeLessThanOrEqual(4096);
    expect(bio.symbols).toEqual(["BGST", "BGSTB"]);
    expect(bio.bodyExcerpt).toBeUndefined(); // document-fetch cap reached
    expect(log.filter((l) => l.url.includes("Archives"))).toHaveLength(3); // index + 8-K + EX-99.1
  });
});

describe("filing documents", () => {
  it("lists index documents and unwraps inline-XBRL viewer links", () => {
    const docs = parseFilingIndex(INDEX);
    expect(docs).toEqual([
      { type: "8-K", url: "https://www.sec.gov/Archives/edgar/data/320193/000032019326000110/exap-20261210.htm" },
      { type: "EX-99.1", url: "https://www.sec.gov/Archives/edgar/data/320193/000032019326000110/exap-ex991.htm" },
    ]);
  });

  it("builds an excerpt starting at the first Item heading, capped at 4 KB", () => {
    const ex = buildExcerpt("Cover page boilerplate Item 8.01 Other Events. The FDA approved X.", "y".repeat(10_000));
    expect(ex.startsWith("Item 8.01 Other Events.")).toBe(true);
    expect(Buffer.byteLength(ex, "utf8")).toBeLessThanOrEqual(4096);
  });
});
