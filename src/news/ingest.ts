// News ingest + syndication dedupe (owner: AI/Intel).
// dedupe_key = sha256(normalised headline | sorted symbols | US/Eastern date bucket). Syndicated copies whose
// symbol tags differ by source (e.g. PRN text-extracted vs Alpaca-tagged) are folded into an existing cluster when
// their normalised headlines match within ±120 min (STRATEGY §2) and their symbol sets overlap or one is empty.
// One cluster = one dedupe_key = at most one assessment → at most one candidate → at most one learning update.
import { createHash } from "node:crypto";
import type { NewsItem } from "@/contracts/intel";
import { ET, dateIn } from "@/lib/time";
import { type Query, defaultQuery, ensureSources } from "./sources";

export const CLUSTER_WINDOW_MIN = 120;

const WIRE_TAGS =
  /\b(pr ?newswire|globe ?newswire|business ?wire|accesswire|newsfile|press release|benzinga)\b/g;

/** Pure: headline normalised for clustering (case, punctuation, ticker tags and wire names removed). */
export function normalizeHeadline(h: string): string {
  return h
    .toLowerCase()
    .replace(/\((?:nasdaq|nyse(?: american| arca| mkt)?|amex|otc\w*|tsx)\s*:\s*[a-z.\-]+\)/g, " ")
    .replace(WIRE_TAGS, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Pure: dedupe key for one item. */
export function dedupeKey(item: Pick<NewsItem, "headline" | "symbols" | "publishedAt">): string {
  const symbols = [...new Set(item.symbols.map((s) => s.toUpperCase()))].sort().join(",");
  const bucket = dateIn(new Date(item.publishedAt), ET);
  return createHash("sha256").update(`${normalizeHeadline(item.headline)}|${symbols}|${bucket}`).digest("hex").slice(0, 40);
}

export interface RecentEvent {
  id: string;
  dedupeKey: string;
  headline: string;
  symbols: string[];
  publishedAt: string;
}

function tokens(s: string): Set<string> {
  return new Set(s.split(" ").filter(Boolean));
}

/** Pure: same story? Equal normalised headline, or token Jaccard ≥ 0.85 for headlines of ≥ 5 tokens. */
export function sameStory(a: string, b: string): boolean {
  const na = normalizeHeadline(a);
  const nb = normalizeHeadline(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = tokens(na);
  const tb = tokens(nb);
  if (ta.size < 5 || tb.size < 5) return false;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter) >= 0.85;
}

/** Pure: existing cluster this item belongs to (earliest member), or null. */
export function findCluster(item: Pick<NewsItem, "headline" | "symbols" | "publishedAt">, recent: RecentEvent[]): RecentEvent | null {
  const t = Date.parse(item.publishedAt);
  const syms = new Set(item.symbols.map((s) => s.toUpperCase()));
  const matches = recent.filter((r) => {
    if (Math.abs(Date.parse(r.publishedAt) - t) > CLUSTER_WINDOW_MIN * 60_000) return false;
    const overlap = r.symbols.length === 0 || syms.size === 0 || r.symbols.some((s) => syms.has(s.toUpperCase()));
    return overlap && sameStory(item.headline, r.headline);
  });
  matches.sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
  return matches[0] ?? null;
}

export interface IngestResult {
  externalId: string;
  sourceId: string;
  status: "inserted" | "already_ingested";
  id: string | null;
  dedupeKey: string;
  duplicateOf: string | null; // earliest event id in the same cluster, if this is a syndicated copy
}

let sourcesEnsured = false;

export async function ingest(items: NewsItem[], opts: { db?: Query } = {}): Promise<IngestResult[]> {
  const db = opts.db ?? defaultQuery;
  if (items.length === 0) return [];
  if (!sourcesEnsured) {
    await ensureSources(db);
    sourcesEnsured = true;
  }
  const times = items.map((i) => Date.parse(i.publishedAt));
  const lo = new Date(Math.min(...times) - CLUSTER_WINDOW_MIN * 60_000).toISOString();
  const hi = new Date(Math.max(...times) + CLUSTER_WINDOW_MIN * 60_000).toISOString();
  const recent: RecentEvent[] = (
    await db<{ id: string; dedupe_key: string; headline: string; symbols: string[]; published_at: string | Date }>(
      `select id, dedupe_key, headline, symbols, published_at from news_events
       where published_at between $1 and $2 order by published_at asc`,
      [lo, hi],
    )
  ).map((r) => ({
    id: r.id,
    dedupeKey: r.dedupe_key,
    headline: r.headline,
    symbols: r.symbols ?? [],
    publishedAt: new Date(r.published_at).toISOString(),
  }));

  const results: IngestResult[] = [];
  const ordered = [...items].sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
  for (const item of ordered) {
    const cluster = findCluster(item, recent);
    const key = cluster?.dedupeKey ?? dedupeKey(item);
    const rows = await db<{ id: string }>(
      `insert into news_events (source_id, external_id, canonical_url, headline, summary, body_excerpt, published_at,
         source_updated_at, symbols, cik, form_type, items, dedupe_key, raw)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
       on conflict (source_id, external_id) do nothing
       returning id`,
      [
        item.sourceId,
        item.externalId,
        item.canonicalUrl,
        item.headline,
        item.summary ?? null,
        item.bodyExcerpt ?? null,
        item.publishedAt,
        item.sourceUpdatedAt ?? null,
        item.symbols,
        item.cik ?? null,
        item.formType ?? null,
        item.items ?? [],
        key,
        JSON.stringify({ source: item.raw ?? null, duplicate_of: cluster?.id ?? null }),
      ],
    );
    const id = rows[0]?.id ?? null;
    if (id) {
      recent.push({ id, dedupeKey: key, headline: item.headline, symbols: item.symbols, publishedAt: item.publishedAt });
    }
    results.push({
      externalId: item.externalId,
      sourceId: item.sourceId,
      status: id ? "inserted" : "already_ingested",
      id,
      dedupeKey: key,
      duplicateOf: cluster?.id ?? null,
    });
  }
  return results;
}

export function _resetIngestStateForTests() {
  sourcesEnsured = false;
}
