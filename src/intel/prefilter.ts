// Deterministic pre-LLM filter (owner: AI/Intel). Nothing reaches the model unless it passes here.
// Every skip carries machine-readable reasons; they feed the "Why we didn't trade" report.
import { MATERIAL_8K_ITEMS, LOW_MATERIALITY_8K_ITEMS } from "@/news/edgar";
import { SOURCE_IDS, type Query, defaultQuery } from "@/news/sources";
import { isPlausibleUsTicker } from "@/news/util";
import { ET, dateIn, hhmmIn, zonedToUtc } from "@/lib/time";

/** A news_events row as the intel layer sees it. */
export interface StoredEvent {
  id: string;
  sourceId: string;
  canonicalUrl: string;
  headline: string;
  summary: string | null;
  bodyExcerpt: string | null;
  publishedAt: string; // ISO UTC
  symbols: string[];
  cik: string | null;
  formType: string | null;
  items: string[];
  dedupeKey: string;
}

export type SkipReason =
  | "published_after_now" // look-ahead guard
  | "stale"
  | "no_symbol"
  | "no_plausible_ticker"
  | "too_many_symbols"
  | "duplicate_cluster_assessed"
  | "no_8k_items"
  | "low_materiality_8k_items"
  | "not_8k_item_allowlisted"
  | "no_event_keywords"
  | "excluded_event_type"
  | "scheduling_notice"
  | "routine_notice"
  | "risk_gate_source";

export interface PrefilterParams {
  maxEventAgeMin: number; // STRATEGY §2 max_event_age_min
  overnightCutoffEt: string; // overnight events eligible until this ET time
  sessionOpenEt: string;
  priorCloseEt: string;
  maxSymbols: number; // multi-ticker roundups are not events
}
export const DEFAULT_PREFILTER_PARAMS: PrefilterParams = Object.freeze({
  maxEventAgeMin: 60,
  overnightCutoffEt: "10:30",
  sessionOpenEt: "09:30",
  priorCloseEt: "16:00",
  maxSymbols: 3,
});

export interface PrefilterContext {
  now: Date;
  /** Earliest published_at in the dedupe cluster; a repost never refreshes freshness. */
  clusterFirstSeenAt?: string;
  /** Some event in this dedupe cluster already has an assessment row. */
  clusterAssessed: boolean;
  params?: Partial<PrefilterParams>;
}

export interface PrefilterResult {
  pass: boolean;
  reasons: SkipReason[];
  candidates: string[]; // plausible tickers the model may choose from
  freshness: { ageMin: number; overnight: boolean };
}

const EVENT_KEYWORDS =
  /\b(earnings|results|revenues?|eps|quarter(ly)?|q[1-4]|fiscal|guidance|outlook|forecast|raises?|raised|acquir\w*|acquisition|merger|merge|buyout|takeover|fda|approv\w*|clearance|authori[sz]\w*|contracts?|award\w*|agreement|partnership|partners?|collaborat\w*|licens\w*|buyback|repurchase|dividend|launch\w*|unveil\w*|upgrade\w*|downgrade\w*|price target|coverage|record|milestone|trial|phase [123i]+|topline|patent|settlement|bankrupt\w*|chapter 11|delist\w*|restat\w*|resign\w*|appoint\w*|ceo|cfo|recall\w*|investigation|subpoena|layoffs?|restructur\w*|impairment|wins?|selected|order|orders)\b/i;
const EXCLUDED_EVENT =
  /\b(class action|investor alert|shareholder alert|shareholders? (are )?(encouraged|reminded)|securities fraud|lawsuit (has been )?filed|law firm|investors? who (lost|purchased|bought)|deadline alert|reverse (stock )?split|public offering|private placement|registered direct|at-the-market|atm (offering|program)|proposed offering|pricing of|prices? \$?[\d.,]+ ?(million|billion)? (offering|of notes)|shelf registration|convertible (senior )?notes offering)\b/i;
const SCHEDULING = /\b(to (host|present|participate|announce|report|release|hold)|will (host|present|participate|announce|report|release|hold)|conference call|webcast|fireside chat)\b/i;
/** Housekeeping notices: on 14-15 Dec 2026 these used 26 AI calls, 20 came back not relevant, none scored above 0.46 (D12). */
const ROUTINE =
  /\b(financial calendar|(interim )?share buyback (progress|report)|treasury share transactions|share transactions|general meeting|meeting dates|(financial )?reporting date|blackout period|scholarship|foundation|sustainability rating|ecovadis|programming schedule|corporate responsibility plan|head of investor relations)\b/i;
/** Analyst rating or price-target headlines (STRATEGY analyst_action, lowest materiality of the tradable types). */
const ANALYST = /\b(upgrades?|downgrades?|initiates? coverage|price target|maintains|reiterates?)\b/i;
export function isAnalystHeadline(ev: Pick<StoredEvent, "headline">): boolean {
  return ANALYST.test(ev.headline);
}
const REPORTS_RESULTS = /\b(reports?|reported|posts?|delivers?|announces? (record|results|fourth|third|second|first))\b/i;

function previousWeekday(dateEt: string): string {
  const d = new Date(`${dateEt}T12:00:00Z`);
  do d.setUTCDate(d.getUTCDate() - 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

/** Pure: freshness per STRATEGY §2 (intraday ≤ 60 min; overnight items eligible until 10:30 ET). */
export function freshness(publishedAt: string, now: Date, p: PrefilterParams = DEFAULT_PREFILTER_PARAMS) {
  const t = Date.parse(publishedAt);
  const ageMin = (now.getTime() - t) / 60_000;
  if (ageMin < 0) return { ok: false, future: true, ageMin, overnight: false };
  if (ageMin <= p.maxEventAgeMin) return { ok: true, future: false, ageMin, overnight: false };
  const today = dateIn(now, ET);
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const isWeekday = weekday >= 1 && weekday <= 5;
  const priorClose = zonedToUtc(previousWeekday(today), p.priorCloseEt, ET).getTime();
  const open = zonedToUtc(today, p.sessionOpenEt, ET).getTime();
  const overnight = isWeekday && hhmmIn(now, ET) < p.overnightCutoffEt && t > priorClose && t < open;
  return { ok: overnight, future: false, ageMin, overnight };
}

/** Pure: all deterministic checks for one event. */
export function prefilter(ev: StoredEvent, ctx: PrefilterContext): PrefilterResult {
  const p = { ...DEFAULT_PREFILTER_PARAMS, ...ctx.params };
  const reasons: SkipReason[] = [];
  const isEdgar = ev.sourceId === SOURCE_IDS.edgar;

  if (ev.sourceId === SOURCE_IDS.halts) reasons.push("risk_gate_source");

  // Look-ahead guard uses this item's own time; freshness uses the cluster's first-seen time.
  const own = freshness(ev.publishedAt, ctx.now, p);
  const fr = freshness(ctx.clusterFirstSeenAt ?? ev.publishedAt, ctx.now, p);
  if (own.future) reasons.push("published_after_now");
  else if (!fr.ok) reasons.push(fr.future ? "published_after_now" : "stale");

  const candidates = [...new Set(ev.symbols.map((s) => s.trim().toUpperCase()))].filter(isPlausibleUsTicker);
  if (ev.symbols.length === 0) reasons.push("no_symbol");
  else if (candidates.length === 0) reasons.push("no_plausible_ticker");
  else if (!isEdgar && candidates.length > p.maxSymbols) reasons.push("too_many_symbols");

  if (ctx.clusterAssessed) reasons.push("duplicate_cluster_assessed");

  if (isEdgar) {
    if (ev.items.length === 0) reasons.push("no_8k_items");
    else if (!ev.items.some((i) => MATERIAL_8K_ITEMS.has(i))) {
      reasons.push(ev.items.every((i) => LOW_MATERIALITY_8K_ITEMS.has(i)) ? "low_materiality_8k_items" : "not_8k_item_allowlisted");
    }
  } else {
    const text = `${ev.headline} ${ev.summary ?? ""}`;
    if (EXCLUDED_EVENT.test(text)) reasons.push("excluded_event_type");
    else if (SCHEDULING.test(ev.headline) && !REPORTS_RESULTS.test(ev.headline)) reasons.push("scheduling_notice");
    else if (ROUTINE.test(ev.headline)) reasons.push("routine_notice");
    else if (!EVENT_KEYWORDS.test(text)) reasons.push("no_event_keywords");
  }

  return { pass: reasons.length === 0, reasons, candidates, freshness: { ageMin: fr.ageMin, overnight: fr.overnight } };
}

interface EventRow {
  id: string;
  source_id: string;
  canonical_url: string;
  headline: string;
  summary: string | null;
  body_excerpt: string | null;
  published_at: string | Date;
  symbols: string[] | null;
  cik: string | null;
  form_type: string | null;
  items: string[] | null;
  dedupe_key: string;
  cluster_first_seen: string | Date;
  cluster_assessed: boolean;
}

export function rowToStoredEvent(r: Omit<EventRow, "cluster_first_seen" | "cluster_assessed">): StoredEvent {
  return {
    id: r.id,
    sourceId: r.source_id,
    canonicalUrl: r.canonical_url,
    headline: r.headline,
    summary: r.summary,
    bodyExcerpt: r.body_excerpt,
    publishedAt: new Date(r.published_at).toISOString(),
    symbols: r.symbols ?? [],
    cik: r.cik,
    formType: r.form_type,
    items: r.items ?? [],
    dedupeKey: r.dedupe_key,
  };
}

export interface Selection {
  eligible: { event: StoredEvent; candidates: string[] }[];
  skipped: { event: StoredEvent; reasons: SkipReason[] }[];
}

/** Pure: run the prefilter over loaded rows and keep at most ONE event per dedupe cluster. */
export function selectFromRows(rows: EventRow[], now: Date, params?: Partial<PrefilterParams>): Selection {
  const sel: Selection = { eligible: [], skipped: [] };
  const taken = new Set<string>();
  for (const r of rows) {
    const event = rowToStoredEvent(r);
    const res = prefilter(event, {
      now,
      clusterFirstSeenAt: new Date(r.cluster_first_seen).toISOString(),
      clusterAssessed: r.cluster_assessed || taken.has(r.dedupe_key),
      params,
    });
    if (res.pass) {
      taken.add(r.dedupe_key);
      sel.eligible.push({ event, candidates: res.candidates });
    } else sel.skipped.push({ event, reasons: res.reasons });
  }
  return sel;
}

/** Load recent events (≤ lookbackHours, covers overnight) and select those worth an LLM call. */
export async function selectEventsForAssessment(now: Date, opts: { db?: Query; lookbackHours?: number; params?: Partial<PrefilterParams> } = {}) {
  const db = opts.db ?? defaultQuery;
  const since = new Date(now.getTime() - (opts.lookbackHours ?? 18) * 3_600_000).toISOString();
  const rows = await db<EventRow>(
    `select e.id, e.source_id, e.canonical_url, e.headline, e.summary, e.body_excerpt, e.published_at, e.symbols,
            e.cik, e.form_type, e.items, e.dedupe_key,
            (select min(c.published_at) from news_events c where c.dedupe_key = e.dedupe_key) as cluster_first_seen,
            exists (select 1 from event_assessments a join news_events c on c.id = a.news_event_id
                    where c.dedupe_key = e.dedupe_key) as cluster_assessed
     from news_events e
     where e.published_at >= $1
     order by e.published_at asc, e.retrieved_at asc`,
    [since],
  );
  return selectFromRows(rows, now, opts.params);
}
