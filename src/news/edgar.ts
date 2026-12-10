// SEC EDGAR 8-K current-filings adapter (owner: AI/Intel).
// Feed: getcurrent Atom (VERIFIED format per DECISIONS D7). Fair access: ≤10 req/s with a declared User-Agent
// carrying a contact email (SEC policy). We pace requests ≥150 ms apart (≤~7 req/s) and cap document fetches per run.
import type { NewsItem } from "@/contracts/intel";
import { SOURCE_IDS } from "./sources";
import {
  type FetchLike,
  htmlToText,
  nodeText,
  normalizeWhitespace,
  sleep,
  toIsoUtc,
  truncateBytes,
  xmlParser,
} from "./util";

export const EDGAR_FEED_URL =
  "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&owner=include&count=40&output=atom";
export const EDGAR_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const SEC_ORIGIN = "https://www.sec.gov";
const MIN_REQUEST_SPACING_MS = 150;
const TICKER_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_EXCERPT_BYTES = 4096;

/** 8-K items that can carry a tradable (or thesis-invalidating) company-specific event. */
export const MATERIAL_8K_ITEMS: ReadonlySet<string> = new Set([
  "1.01", // entry into a material definitive agreement
  "1.02", // termination of a material definitive agreement (bearish)
  "1.03", // bankruptcy or receivership (bearish)
  "2.01", // completion of acquisition or disposition
  "2.02", // results of operations and financial condition (earnings)
  "2.05", // exit/restructuring costs (bearish)
  "2.06", // material impairments (bearish)
  "3.01", // delisting notice (bearish)
  "4.02", // non-reliance on prior financials (bearish)
  "5.02", // officer/director departures/appointments (low M, still an event)
  "7.01", // Regulation FD disclosure (often guidance / investor decks)
  "8.01", // other events (often FDA, contracts, buybacks)
]);

/** Items that on their own never justify an LLM call (exhibits-only, votes, bylaws, dilution, debt…). */
export const LOW_MATERIALITY_8K_ITEMS: ReadonlySet<string> = new Set([
  "2.03", "2.04", "3.02", "3.03", "4.01", "5.01", "5.03", "5.04", "5.05", "5.06", "5.07", "5.08", "9.01",
]);

export function edgarUserAgent(env: Record<string, string | undefined> = process.env): string {
  const mail = env.MAIL_ADDRESS?.trim();
  if (!mail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
    throw new Error("MAIL_ADDRESS is not set to a valid email; SEC requires a contact User-Agent (failing closed)");
  }
  return `Anchorline Pilot ${mail}`;
}

export interface EdgarEntry {
  formType: string; // 8-K | 8-K/A
  company: string;
  cik: string; // 10-digit, zero-padded
  role: string; // Filer | Subject | Reporting
  accession: string; // 0000320193-26-000110
  indexUrl: string;
  updated: string; // ISO UTC (EDGAR acceptance/update time)
  items: string[];
  itemLines: string[];
}

const TITLE_RE = /^(\S+)\s+-\s+(.*?)\s+\((\d{1,10})\)\s+\(([A-Za-z ]+)\)\s*$/;

/** Pure: parse the getcurrent Atom feed. Entries that don't match the documented shape are dropped. */
export function parseEdgarAtom(xml: string): EdgarEntry[] {
  const doc = xmlParser(["entry", "link"]).parse(xml) as { feed?: { entry?: Record<string, unknown>[] } };
  const out: EdgarEntry[] = [];
  for (const e of doc.feed?.entry ?? []) {
    const title = normalizeWhitespace(nodeText(e.title));
    const m = TITLE_RE.exec(title);
    if (!m) continue;
    const links = (e.link as Record<string, string>[] | undefined) ?? [];
    const href = links.find((l) => (l["@_rel"] ?? "alternate") === "alternate")?.["@_href"] ?? "";
    const summaryText = htmlToText(nodeText(e.summary));
    const id = nodeText(e.id);
    const accession =
      /accession-number=(\d{10}-\d{2}-\d{6})/.exec(id)?.[1] ?? /AccNo:\s*(\d{10}-\d{2}-\d{6})/.exec(summaryText)?.[1];
    const updated = toIsoUtc(nodeText(e.updated));
    if (!accession || !updated || !href) continue;
    const itemLines = [...summaryText.matchAll(/Item\s+(\d\.\d{2})\s*:\s*(.*?)(?=\s*Item\s+\d\.\d{2}\s*:|$)/g)].map((x) =>
      `Item ${x[1]}: ${x[2].trim()}`,
    );
    const items = [...new Set([...summaryText.matchAll(/Item\s+(\d\.\d{2})/g)].map((x) => x[1]))];
    out.push({
      formType: m[1],
      company: m[2],
      cik: m[3].padStart(10, "0"),
      role: m[4].trim(),
      accession,
      indexUrl: href.startsWith("http") ? href : `${SEC_ORIGIN}${href}`,
      updated,
      items,
      itemLines,
    });
  }
  return out;
}

/** Pure: company_tickers.json ({"0":{"cik_str":320193,"ticker":"AAPL","title":"Apple Inc."},…}) → CIK → tickers. */
export function parseCompanyTickers(json: unknown): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (!json || typeof json !== "object") return map;
  for (const row of Object.values(json as Record<string, unknown>)) {
    if (!row || typeof row !== "object") continue;
    const { cik_str, ticker } = row as { cik_str?: unknown; ticker?: unknown };
    if ((typeof cik_str !== "number" && typeof cik_str !== "string") || typeof ticker !== "string") continue;
    const cik = String(cik_str).padStart(10, "0");
    const t = ticker.trim().toUpperCase();
    const list = map.get(cik) ?? [];
    if (!list.includes(t)) list.push(t);
    map.set(cik, list);
  }
  return map;
}

/** Pure: documents listed on an EDGAR filing index page (-index.htm). Inline-XBRL viewer links are unwrapped. */
export function parseFilingIndex(html: string): { type: string; url: string }[] {
  const docs: { type: string; url: string }[] = [];
  for (const row of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]);
    if (cells.length < 4) continue;
    const href = /href="([^"]+)"/i.exec(cells[2])?.[1];
    const type = htmlToText(cells[3]);
    if (!href || !type) continue;
    const path = href.replace(/^\/ix\?doc=/, "");
    if (!/\.(htm|html|txt)$/i.test(path)) continue;
    docs.push({ type, url: path.startsWith("http") ? path : `${SEC_ORIGIN}${path}` });
  }
  return docs;
}

/** Pure: excerpt (≤ maxBytes) of the filing text — 8-K body from its first "Item x.xx", then Exhibit 99.1. */
export function buildExcerpt(primaryText: string | null, ex99Text: string | null, maxBytes = MAX_EXCERPT_BYTES): string {
  const parts: string[] = [];
  if (primaryText) {
    const at = primaryText.search(/Item\s+\d\.\d{2}/);
    parts.push(truncateBytes(at >= 0 ? primaryText.slice(at) : primaryText, ex99Text ? Math.floor(maxBytes / 2) : maxBytes));
  }
  if (ex99Text) {
    const used = Buffer.byteLength(parts.join(" "), "utf8");
    parts.push(truncateBytes(ex99Text, Math.max(0, maxBytes - used - 1)));
  }
  return truncateBytes(parts.join(" ").trim(), maxBytes);
}

// ---- CIK → ticker cache (memory, per process, 24 h TTL) ----
let tickerCache: { at: number; map: Map<string, string[]> } | null = null;
export function _resetTickerCacheForTests() {
  tickerCache = null;
}

export async function getCikTickerMap(opts: { fetchImpl?: FetchLike; now?: Date; userAgent?: string } = {}) {
  const now = (opts.now ?? new Date()).getTime();
  if (tickerCache && now - tickerCache.at < TICKER_TTL_MS) return tickerCache.map;
  const f = opts.fetchImpl ?? fetch;
  const res = await f(EDGAR_TICKERS_URL, { headers: { "User-Agent": opts.userAgent ?? edgarUserAgent(), Accept: "application/json" } });
  if (!res.ok) throw new Error(`company_tickers.json HTTP ${res.status}`);
  const map = parseCompanyTickers(await res.json());
  if (map.size === 0) throw new Error("company_tickers.json parsed to an empty map");
  tickerCache = { at: now, map };
  return map;
}

export interface EdgarFetchOpts {
  since: Date;
  fetchImpl?: FetchLike;
  now?: Date;
  maxDocFetches?: number; // filings enriched with document text per run (default 10)
  sleepImpl?: (ms: number) => Promise<void>;
  env?: Record<string, string | undefined>;
}

/** Fetch new 8-K filings since `since`, mapped to NewsItems (symbols from the SEC CIK map). */
export async function fetchNew(opts: EdgarFetchOpts): Promise<NewsItem[]> {
  const ua = edgarUserAgent(opts.env); // fail closed before any request
  const f = opts.fetchImpl ?? fetch;
  const pause = opts.sleepImpl ?? sleep;
  const headers = { "User-Agent": ua, "Accept-Encoding": "gzip, deflate" };
  let lastReq = 0;
  const paced = async (url: string) => {
    const wait = lastReq + MIN_REQUEST_SPACING_MS - Date.now();
    if (wait > 0) await pause(wait);
    lastReq = Date.now();
    return f(url, { headers });
  };

  const feedRes = await paced(EDGAR_FEED_URL);
  if (!feedRes.ok) throw new Error(`EDGAR feed HTTP ${feedRes.status}`);
  const entries = parseEdgarAtom(await feedRes.text()).filter(
    (e) => e.role === "Filer" && /^8-K(\/A)?$/.test(e.formType) && Date.parse(e.updated) > opts.since.getTime(),
  );
  if (entries.length === 0) return [];
  const tickers = await getCikTickerMap({ fetchImpl: f, now: opts.now, userAgent: ua });

  let budget = opts.maxDocFetches ?? 10;
  const items: NewsItem[] = [];
  for (const e of entries) {
    const symbols = tickers.get(e.cik) ?? [];
    let bodyExcerpt: string | undefined;
    let enrichError: string | undefined;
    const material = e.items.some((i) => MATERIAL_8K_ITEMS.has(i));
    if (material && symbols.length > 0 && budget > 0) {
      budget--;
      try {
        bodyExcerpt = await fetchExcerpt(e.indexUrl, paced);
      } catch (err) {
        enrichError = err instanceof Error ? err.message : String(err);
      }
    }
    items.push({
      sourceId: SOURCE_IDS.edgar,
      externalId: e.accession,
      canonicalUrl: e.indexUrl,
      headline: `${e.formType} - ${e.company}${e.itemLines.length ? `: ${e.itemLines.join("; ")}` : ""}`,
      summary: e.itemLines.join("\n") || undefined,
      bodyExcerpt: bodyExcerpt || undefined,
      publishedAt: e.updated,
      symbols,
      cik: e.cik,
      formType: e.formType,
      items: e.items,
      raw: { company: e.company, role: e.role, enrichError: enrichError ?? null },
    });
  }
  return items;
}

async function fetchExcerpt(indexUrl: string, get: (url: string) => Promise<Response>): Promise<string> {
  const idx = await get(indexUrl);
  if (!idx.ok) throw new Error(`filing index HTTP ${idx.status}`);
  const docs = parseFilingIndex(await idx.text());
  const primary = docs.find((d) => /^8-K(\/A)?$/.test(d.type));
  const ex99 = docs.find((d) => /^EX-99(\.1)?$/i.test(d.type));
  const read = async (url?: string) => {
    if (!url) return null;
    const r = await get(url);
    if (!r.ok) throw new Error(`filing document HTTP ${r.status}`);
    return htmlToText(await r.text());
  };
  const primaryText = await read(primary?.url);
  const ex99Text = await read(ex99?.url);
  return buildExcerpt(primaryText, ex99Text);
}
