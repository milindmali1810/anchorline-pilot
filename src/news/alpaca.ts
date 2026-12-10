// Alpaca News adapter (owner: AI/Intel). The HTTP client (host pinning, keys) is owned by the broker module;
// this adapter only receives its `getNews` function. Field names per DECISIONS D8 (VERIFIED).
import type { NewsItem } from "@/contracts/intel";
import { SOURCE_IDS } from "./sources";
import { htmlToText, isPlausibleUsTicker, normalizeWhitespace, toIsoUtc, truncateBytes } from "./util";

export interface AlpacaNewsArticle {
  id: number | string;
  headline: string;
  author?: string | null;
  created_at: string;
  updated_at?: string | null;
  summary?: string | null;
  content?: string | null;
  symbols?: string[] | null;
  source?: string | null;
  url?: string | null;
}
export interface AlpacaNewsPage {
  news: AlpacaNewsArticle[];
  next_page_token?: string | null;
}
export type GetNews = (params: {
  symbols?: string[];
  start?: string;
  end?: string;
  limit?: number;
  pageToken?: string;
  includeContent?: boolean;
}) => Promise<AlpacaNewsPage>;

const WIRE_RE =
  /\b(globe ?newswire|pr ?newswire|business ?wire|accesswire|access ?newswire|newsfile|cision|press release|newsdesk wire|ein presswire)\b/i;

/** Publisher class → sourceId. Company-issued wire copy is a press release; everything else is staff/analyst. */
export function classifyAlpacaPublisher(a: Pick<AlpacaNewsArticle, "author" | "source" | "headline">): string {
  const author = a.author ?? "";
  if (WIRE_RE.test(author) || WIRE_RE.test(a.source ?? "")) return SOURCE_IDS.alpacaPress;
  return SOURCE_IDS.alpacaStaff;
}

/** Pure: one Alpaca article → NewsItem (null if it lacks the fields we need to cite it). */
export function mapAlpacaArticle(a: AlpacaNewsArticle): NewsItem | null {
  const publishedAt = toIsoUtc(a.created_at); // first-seen time, never updated_at (STRATEGY §2)
  const headline = normalizeWhitespace(a.headline ?? "");
  if (!publishedAt || !headline || a.id == null) return null;
  const symbols = [...new Set((a.symbols ?? []).map((s) => s.trim().toUpperCase()).filter(isPlausibleUsTicker))];
  const body = a.content ? truncateBytes(htmlToText(a.content), 4096) : undefined;
  const summary = a.summary ? normalizeWhitespace(htmlToText(a.summary)) : undefined;
  return {
    sourceId: classifyAlpacaPublisher(a),
    externalId: String(a.id),
    canonicalUrl: a.url || `alpaca-news:${a.id}`,
    headline,
    summary: summary || undefined,
    bodyExcerpt: body || undefined,
    publishedAt,
    sourceUpdatedAt: toIsoUtc(a.updated_at) ?? undefined,
    symbols,
    raw: { author: a.author ?? null, source: a.source ?? null, symbols: a.symbols ?? [] },
  };
}

/** Pull articles created since `since`, following next_page_token up to `maxPages`. */
export async function fetchNew(opts: { since: Date; getNews: GetNews; now?: Date; maxPages?: number }): Promise<NewsItem[]> {
  const out: NewsItem[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < (opts.maxPages ?? 5); page++) {
    const res = await opts.getNews({
      start: opts.since.toISOString(),
      end: opts.now?.toISOString(),
      limit: 50,
      includeContent: true,
      pageToken,
    });
    for (const a of res.news ?? []) {
      const item = mapAlpacaArticle(a);
      if (item) out.push(item);
    }
    pageToken = res.next_page_token ?? undefined;
    if (!pageToken) break;
  }
  return out;
}
