// PR Newswire RSS adapter (owner: AI/Intel). Company-issued releases; secondary source needing corroboration (D7).
// Tickers are NOT tagged by the feed: symbols come only from exchange-qualified mentions in the text
// ("(NASDAQ: ACME)") and stay UNVERIFIED candidates (raw.symbolsFromText = true) until checked against assets.
import type { NewsItem } from "@/contracts/intel";
import { SOURCE_IDS } from "./sources";
import { type FetchLike, htmlToText, isPlausibleUsTicker, nodeText, normalizeWhitespace, toIsoUtc, truncateBytes, xmlParser } from "./util";

export const PRN_FEED_URL = "https://www.prnewswire.com/rss/news-releases-list.rss";

const US_EXCHANGE_TICKER_RE =
  /\b(?:NASDAQ|Nasdaq|NasdaqGS|NasdaqGM|NasdaqCM|NYSE American|NYSE Arca|NYSE MKT|NYSE|Nyse|AMEX|Cboe BZX|CBOE)\s*:\s*([A-Z]{1,5}(?:[.-][A-Z]{1,2})?)\b/g;

/** Pure: exchange-qualified US tickers mentioned in text (OTC/foreign exchanges ignored). */
export function extractTickersFromText(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(US_EXCHANGE_TICKER_RE)) if (isPlausibleUsTicker(m[1])) out.add(m[1]);
  return [...out];
}

/** Pure: parse the PRN RSS 2.0 feed into NewsItems. */
export function parsePrnRss(xml: string): NewsItem[] {
  const doc = xmlParser(["item"]).parse(xml) as { rss?: { channel?: { item?: Record<string, unknown>[] } } };
  const out: NewsItem[] = [];
  for (const it of doc.rss?.channel?.item ?? []) {
    const headline = normalizeWhitespace(htmlToText(nodeText(it.title)));
    const link = nodeText(it.link).trim();
    const guid = nodeText(it.guid).trim() || link;
    const publishedAt = toIsoUtc(nodeText(it.pubDate));
    if (!headline || !link || !publishedAt) continue;
    const description = normalizeWhitespace(htmlToText(nodeText(it.description)));
    const symbols = extractTickersFromText(`${headline} ${description}`);
    out.push({
      sourceId: SOURCE_IDS.prnewswire,
      externalId: guid,
      canonicalUrl: link,
      headline,
      summary: description ? truncateBytes(description, 4096) : undefined,
      publishedAt,
      symbols,
      raw: { symbolsFromText: true, creator: nodeText(it["dc:creator"]) || null },
    });
  }
  return out;
}

export async function fetchNew(opts: { since: Date; fetchImpl?: FetchLike }): Promise<NewsItem[]> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f(PRN_FEED_URL, { headers: { "User-Agent": "Anchorline Pilot (paper-trading research)", Accept: "application/rss+xml" } });
  if (!res.ok) throw new Error(`PR Newswire RSS HTTP ${res.status}`);
  return parsePrnRss(await res.text()).filter((i) => Date.parse(i.publishedAt) > opts.since.getTime());
}
