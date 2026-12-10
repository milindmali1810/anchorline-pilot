// Nasdaq trade-halt RSS (owner: AI/Intel). Risk-gate input only (a veto), never a trading signal.
// Nasdaq asks for ≤1 query/min (D7). Enforced across processes with a system_state slot claimed atomically:
// only the caller that wins the slot fetches; everyone else reads the cached result.
import { ET, zonedToUtc } from "@/lib/time";
import { type Query, defaultQuery } from "./sources";
import { type FetchLike, nodeText, xmlParser } from "./util";

export const HALTS_FEED_URL = "http://www.nasdaqtrader.com/rss.aspx?feed=tradehalts";
export const HALTS_MIN_INTERVAL_S = 60;
const SLOT_KEY = "nasdaq_halts_last_fetch";
const CACHE_KEY = "nasdaq_halts_cache";

export interface TradeHalt {
  symbol: string;
  haltTime: string; // ISO UTC
  reasonCode: string;
  resumed: boolean;
}

/** "12/10/2026" + "10:15:32(.123)" (US/Eastern) → ISO UTC; null when malformed. */
export function etToIso(mdY: string, time: string): string | null {
  const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(mdY.trim());
  const t = /^(\d{2}):(\d{2})(?::(\d{2}))?/.exec(time.trim());
  if (!d || !t) return null;
  const base = zonedToUtc(`${d[3]}-${d[1]}-${d[2]}`, `${t[1]}:${t[2]}`, ET);
  return new Date(base.getTime() + Number(t[3] ?? 0) * 1000).toISOString();
}

/** Pure: parse the trade-halts RSS (ndaq:* fields). `resumed` = a resumption trade time exists and has passed. */
export function parseHaltsRss(xml: string, now: Date): TradeHalt[] {
  const doc = xmlParser(["item"]).parse(xml) as { rss?: { channel?: { item?: Record<string, unknown>[] } } };
  const out: TradeHalt[] = [];
  for (const it of doc.rss?.channel?.item ?? []) {
    const symbol = (nodeText(it["ndaq:IssueSymbol"]) || nodeText(it.title)).trim().toUpperCase();
    const haltTime = etToIso(nodeText(it["ndaq:HaltDate"]), nodeText(it["ndaq:HaltTime"]));
    if (!symbol || !haltTime) continue;
    const resDate = nodeText(it["ndaq:ResumptionDate"]);
    const resTrade = nodeText(it["ndaq:ResumptionTradeTime"]);
    const resumeAt = resDate && resTrade ? etToIso(resDate, resTrade) : null;
    out.push({
      symbol,
      haltTime,
      reasonCode: nodeText(it["ndaq:ReasonCode"]).trim(),
      resumed: resumeAt !== null && Date.parse(resumeAt) <= now.getTime(),
    });
  }
  return out;
}

/**
 * Current halts. Throws if the feed can't be read and no cache exists — the risk gate must treat a throw as
 * "halt status unknown" and fail closed.
 */
export async function fetchHalts(opts: { fetchImpl?: FetchLike; now?: Date; db?: Query } = {}): Promise<TradeHalt[]> {
  const db = opts.db ?? defaultQuery;
  const now = opts.now ?? new Date();
  const claimed = await db(
    `insert into system_state (key, value, updated_at) values ($1, $2::jsonb, $3)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at
     where system_state.updated_at <= $3::timestamptz - make_interval(secs => $4)
     returning key`,
    [SLOT_KEY, JSON.stringify({ at: now.toISOString() }), now.toISOString(), HALTS_MIN_INTERVAL_S],
  );
  if (claimed.length === 0) {
    const rows = await db<{ value: { halts?: TradeHalt[] } }>(`select value from system_state where key = $1`, [CACHE_KEY]);
    const cached = rows[0]?.value?.halts;
    if (!cached) throw new Error("halts_unavailable: rate-limit slot held and no cached halts");
    return cached;
  }
  const f = opts.fetchImpl ?? fetch;
  const res = await f(HALTS_FEED_URL, { headers: { "User-Agent": "Anchorline Pilot (paper-trading risk gate)" } });
  if (!res.ok) throw new Error(`Nasdaq halts RSS HTTP ${res.status}`);
  const halts = parseHaltsRss(await res.text(), now);
  await db(
    `insert into system_state (key, value, updated_at) values ($1, $2::jsonb, $3)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    [CACHE_KEY, JSON.stringify({ fetchedAt: now.toISOString(), halts }), now.toISOString()],
  );
  return halts;
}
