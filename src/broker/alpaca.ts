// Alpaca REST client (owner: Backend). PAPER ONLY: the hosts are code constants (D6, D8) and every
// request URL is re-checked by assertPaperHost before it leaves the process. There is no base-URL option.
// Broker numbers are kept as decimal strings; callers compute with src/lib/money.ts.
import { IMMUTABLE } from "@/contracts/policy";
import type { AccountState, BrokerPosition, Quote, Side } from "@/contracts/trading";

// ---------- errors ----------
export class BrokerHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
    public readonly method: string,
    public readonly path: string,
  ) {
    super(`Alpaca ${method} ${path} -> HTTP ${status}: ${body.slice(0, 300)}`);
    this.name = "BrokerHttpError";
  }
}

export class BrokerTimeoutError extends Error {
  constructor(public readonly method: string, public readonly path: string, public readonly timeoutMs: number) {
    super(`Alpaca ${method} ${path} timed out after ${timeoutMs} ms`);
    this.name = "BrokerTimeoutError";
  }
}

/** The request never got an HTTP response (DNS, TLS, reset). Outcome of a POST is therefore unknown. */
export class BrokerNetworkError extends Error {
  constructor(public readonly method: string, public readonly path: string, cause: unknown) {
    super(`Alpaca ${method} ${path} network error: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "BrokerNetworkError";
  }
}

/** The broker answered 2xx but the body is missing a field we rely on. */
export class BrokerResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrokerResponseError";
  }
}

/** True when a submit's outcome is unknown and must be looked up by client_order_id before any retry. */
export function isUncertainOutcome(e: unknown): boolean {
  return (
    e instanceof BrokerTimeoutError ||
    e instanceof BrokerNetworkError ||
    (e instanceof BrokerHttpError && e.status >= 500)
  );
}

// ---------- host pin ----------
const ALLOWED_ORIGINS: ReadonlySet<string> = new Set([IMMUTABLE.tradingHost, IMMUTABLE.dataHost]);

/** Throws unless `url` is on the paper trading host or the market-data host. */
export function assertPaperHost(url: string): void {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`Refusing non-URL broker target: ${url}`);
  }
  if (u.username || u.password || !ALLOWED_ORIGINS.has(u.origin)) {
    throw new Error(`Refusing non-paper Alpaca host: ${u.origin} (allowed: ${[...ALLOWED_ORIGINS].join(", ")})`);
  }
}

// ---------- broker types (beyond src/contracts/trading.ts) ----------
export interface AccountConfig {
  no_shorting?: boolean;
  max_margin_multiplier?: string;
  fractional_trading?: boolean;
  [k: string]: unknown;
}

export interface MarketClock {
  timestamp: string;
  isOpen: boolean;
  nextOpen: string;
  nextClose: string;
}

export interface CalendarDay {
  date: string; // YYYY-MM-DD
  open: string; // HH:MM, US/Eastern
  close: string;
}

export interface AssetInfo {
  id: string;
  symbol: string;
  name: string | null;
  exchange: string;
  assetClass: string;
  status: string;
  tradable: boolean;
  shortable: boolean;
  fractionable: boolean;
}

export type OrderType = "limit" | "market" | "stop";
export type TimeInForce = "day" | "gtc";

export interface BrokerOrder {
  id: string;
  clientOrderId: string;
  symbol: string;
  side: Side;
  type: string;
  timeInForce: string;
  qty: string | null;
  filledQty: string;
  filledAvgPrice: string | null;
  limitPrice: string | null;
  stopPrice: string | null;
  status: string;
  submittedAt: string | null;
  updatedAt: string | null;
  raw: Record<string, unknown>;
}

export interface SubmitOrderInput {
  symbol: string;
  side: Side;
  type: OrderType;
  time_in_force: TimeInForce;
  qty: string;
  limit_price?: string;
  stop_price?: string;
  client_order_id: string;
}

export interface FillActivity {
  id: string;
  orderId: string;
  symbol: string;
  side: Side;
  qty: string;
  price: string;
  transactionTime: string;
  type: string; // fill | partial_fill
  raw: Record<string, unknown>;
}

export interface LatestTrade {
  symbol: string;
  price: string;
  size: string | null;
  at: string; // ISO UTC trade time
  feed: "iex";
}

export interface Bar {
  t: string;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
  vw: string | null;
}

export interface NewsArticle {
  id: string;
  headline: string;
  author: string | null;
  createdAt: string;
  updatedAt: string;
  summary: string | null;
  content: string | null;
  url: string | null;
  symbols: string[];
  source: string | null;
}

export interface ClientOptions {
  keyId: string;
  secretKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Injectable for tests; used only for the bounded 429 backoff on GETs. */
  sleep?: (ms: number) => Promise<void>;
}

type Json = Record<string, unknown>;
type Query = Record<string, string | number | boolean | undefined | null>;

// ---------- field mapping helpers ----------
function reqStr(o: Json, k: string): string {
  const v = o[k];
  if (v === undefined || v === null || v === "") throw new BrokerResponseError(`Alpaca response missing "${k}"`);
  return String(v);
}
const optStr = (o: Json, k: string): string | null => (o[k] === undefined || o[k] === null ? null : String(o[k]));

export function mapOrder(o: Json): BrokerOrder {
  return {
    id: reqStr(o, "id"),
    clientOrderId: reqStr(o, "client_order_id"),
    symbol: reqStr(o, "symbol"),
    side: reqStr(o, "side") as Side,
    type: reqStr(o, "type"),
    timeInForce: reqStr(o, "time_in_force"),
    qty: optStr(o, "qty"),
    filledQty: optStr(o, "filled_qty") ?? "0",
    filledAvgPrice: optStr(o, "filled_avg_price"),
    limitPrice: optStr(o, "limit_price"),
    stopPrice: optStr(o, "stop_price"),
    status: reqStr(o, "status"),
    submittedAt: optStr(o, "submitted_at"),
    updatedAt: optStr(o, "updated_at"),
    raw: o,
  };
}

const WHOLE_SHARES = /^[1-9]\d*$/;

// ---------- client ----------
export class AlpacaClient {
  private readonly keyId: string;
  private readonly secretKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: ClientOptions) {
    if (!opts.keyId || !opts.secretKey) throw new Error("Alpaca keyId and secretKey are required");
    this.keyId = opts.keyId;
    this.secretKey = opts.secretKey;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async request<T>(
    host: "trading" | "data",
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    opts: { query?: Query; body?: unknown; nullOn404?: boolean } = {},
  ): Promise<T> {
    const base = host === "trading" ? IMMUTABLE.tradingHost : IMMUTABLE.dataHost;
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    assertPaperHost(url.toString());

    const maxAttempts = method === "GET" ? 3 : 1; // never auto-retry anything that changes state
    for (let attempt = 1; ; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      let status: number;
      let text: string;
      let retryAfter: string | null;
      try {
        const res = await this.fetchImpl(url.toString(), {
          method,
          headers: {
            "APCA-API-KEY-ID": this.keyId,
            "APCA-API-SECRET-KEY": this.secretKey,
            Accept: "application/json",
            ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          signal: ctrl.signal,
          cache: "no-store",
        });
        status = res.status;
        retryAfter = res.headers.get("retry-after");
        text = await res.text();
      } catch (e) {
        if (ctrl.signal.aborted) throw new BrokerTimeoutError(method, url.pathname, this.timeoutMs);
        throw new BrokerNetworkError(method, url.pathname, e);
      } finally {
        clearTimeout(timer);
      }

      if (status === 429 && attempt < maxAttempts) {
        const hinted = Number(retryAfter);
        const waitMs = Number.isFinite(hinted) && hinted > 0 ? Math.min(hinted * 1000, 5000) : 500 * 2 ** (attempt - 1);
        await this.sleep(waitMs);
        continue;
      }
      if (status === 404 && opts.nullOn404) return null as T;
      if (status < 200 || status >= 300) throw new BrokerHttpError(status, text, method, url.pathname);
      if (!text) return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new BrokerResponseError(`Alpaca ${method} ${url.pathname} returned non-JSON body`);
      }
    }
  }

  // ----- account -----
  async getAccount(): Promise<AccountState> {
    const a = await this.request<Json>("trading", "GET", "/v2/account");
    return {
      accountNumber: reqStr(a, "account_number"),
      status: reqStr(a, "status"),
      tradingBlocked: a.trading_blocked === true,
      accountBlocked: a.account_blocked === true,
      shortingEnabled: a.shorting_enabled === true,
      multiplier: reqStr(a, "multiplier"),
      equity: reqStr(a, "equity"),
      lastEquity: reqStr(a, "last_equity"),
      cash: reqStr(a, "cash"),
      longMarketValue: reqStr(a, "long_market_value"),
      fetchedAt: new Date().toISOString(),
    };
  }

  getAccountConfig(): Promise<AccountConfig> {
    return this.request<AccountConfig>("trading", "GET", "/v2/account/configurations");
  }

  /** Enforce no_shorting, 1x margin and fractional trading. PATCHes only the fields that differ. */
  async ensureSafeConfig(): Promise<{ changed: boolean; config: AccountConfig }> {
    const current = await this.getAccountConfig();
    const patch = unsafeConfigFields(current);
    if (Object.keys(patch).length === 0) return { changed: false, config: current };
    const config = await this.request<AccountConfig>("trading", "PATCH", "/v2/account/configurations", { body: patch });
    const still = unsafeConfigFields(config);
    if (Object.keys(still).length > 0) {
      throw new BrokerResponseError(`Account configuration still unsafe after PATCH: ${Object.keys(still).join(", ")}`);
    }
    return { changed: true, config };
  }

  // ----- calendar & clock -----
  async getClock(): Promise<MarketClock> {
    const c = await this.request<Json>("trading", "GET", "/v2/clock");
    return {
      timestamp: reqStr(c, "timestamp"),
      isOpen: c.is_open === true,
      nextOpen: reqStr(c, "next_open"),
      nextClose: reqStr(c, "next_close"),
    };
  }

  async getCalendar(start: string, end: string): Promise<CalendarDay[]> {
    const days = await this.request<Json[]>("trading", "GET", "/v2/calendar", { query: { start, end } });
    return days.map((d) => ({ date: reqStr(d, "date"), open: reqStr(d, "open"), close: reqStr(d, "close") }));
  }

  // ----- assets & positions -----
  async getAsset(symbol: string): Promise<AssetInfo> {
    const a = await this.request<Json>("trading", "GET", `/v2/assets/${encodeURIComponent(symbol)}`);
    return {
      id: reqStr(a, "id"),
      symbol: reqStr(a, "symbol"),
      name: optStr(a, "name"),
      exchange: reqStr(a, "exchange"),
      assetClass: reqStr(a, "class"),
      status: reqStr(a, "status"),
      tradable: a.tradable === true,
      shortable: a.shortable === true,
      fractionable: a.fractionable === true,
    };
  }

  async getPositions(): Promise<BrokerPosition[]> {
    const ps = await this.request<Json[]>("trading", "GET", "/v2/positions");
    return ps.map((p) => ({
      symbol: reqStr(p, "symbol"),
      qty: reqStr(p, "qty"),
      avgEntryPrice: reqStr(p, "avg_entry_price"),
      marketValue: optStr(p, "market_value") ?? "0",
      currentPrice: optStr(p, "current_price") ?? "0",
      unrealizedPl: optStr(p, "unrealized_pl") ?? "0",
    }));
  }

  // ----- orders -----
  async listOrders(opts: { status: "open" | "closed" | "all"; after?: string; limit?: number }): Promise<BrokerOrder[]> {
    const os = await this.request<Json[]>("trading", "GET", "/v2/orders", {
      query: { status: opts.status, after: opts.after, limit: opts.limit },
    });
    return os.map(mapOrder);
  }

  /** Null when the broker has no order with this client_order_id (404). */
  async getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null> {
    const o = await this.request<Json | null>("trading", "GET", "/v2/orders:by_client_order_id", {
      query: { client_order_id: clientOrderId },
      nullOn404: true,
    });
    return o ? mapOrder(o) : null;
  }

  async getOrder(id: string): Promise<BrokerOrder> {
    return mapOrder(await this.request<Json>("trading", "GET", `/v2/orders/${encodeURIComponent(id)}`));
  }

  /** Single attempt, never retried. On timeout the caller must look the order up by client_order_id. */
  async submitOrder(input: SubmitOrderInput): Promise<BrokerOrder> {
    if (!WHOLE_SHARES.test(input.qty)) throw new Error(`qty must be a positive whole number of shares, got "${input.qty}"`);
    if (input.type === "limit" && !input.limit_price) throw new Error("limit order requires limit_price");
    if (input.type === "stop" && !input.stop_price) throw new Error("stop order requires stop_price");
    if (!input.client_order_id || input.client_order_id.length > 128) throw new Error("client_order_id required (<=128)");
    const body: Record<string, string> = {
      symbol: input.symbol,
      side: input.side,
      type: input.type,
      time_in_force: input.time_in_force,
      qty: input.qty,
      client_order_id: input.client_order_id,
    };
    if (input.limit_price) body.limit_price = input.limit_price;
    if (input.stop_price) body.stop_price = input.stop_price;
    return mapOrder(await this.request<Json>("trading", "POST", "/v2/orders", { body }));
  }

  async cancelOrder(id: string): Promise<void> {
    await this.request<unknown>("trading", "DELETE", `/v2/orders/${encodeURIComponent(id)}`);
  }

  // ----- fills -----
  /** All FILL activities after `after` (ascending), following page_token until a short page. */
  async getFillActivities(opts: { after?: string; pageToken?: string } = {}): Promise<FillActivity[]> {
    const pageSize = 100;
    const out: FillActivity[] = [];
    let token = opts.pageToken;
    for (let page = 0; page < 100; page++) {
      const rows = await this.request<Json[]>("trading", "GET", "/v2/account/activities/FILL", {
        query: { after: opts.after, direction: "asc", page_size: pageSize, page_token: token },
      });
      for (const r of rows) {
        out.push({
          id: reqStr(r, "id"),
          orderId: reqStr(r, "order_id"),
          symbol: reqStr(r, "symbol"),
          side: reqStr(r, "side") as Side,
          qty: reqStr(r, "qty"),
          price: reqStr(r, "price"),
          transactionTime: reqStr(r, "transaction_time"),
          type: optStr(r, "type") ?? "fill",
          raw: r,
        });
      }
      if (rows.length < pageSize) return out;
      token = reqStr(rows[rows.length - 1], "id");
    }
    throw new BrokerResponseError("FILL activity pagination exceeded 100 pages");
  }

  // ----- market data (IEX real-time on the free plan) -----
  /** IEX quote (bid/ask, `at` = quote time) plus the last IEX trade price. */
  async getLatestQuote(symbol: string): Promise<Quote> {
    const s = encodeURIComponent(symbol);
    const q = await this.request<{ quote?: Json }>("data", "GET", `/v2/stocks/${s}/quotes/latest`, { query: { feed: "iex" } });
    if (!q.quote) throw new BrokerResponseError(`No IEX quote for ${symbol}`);
    const trade = await this.getLatestTrade(symbol);
    return { symbol, bid: reqStr(q.quote, "bp"), ask: reqStr(q.quote, "ap"), last: trade.price, at: reqStr(q.quote, "t"), feed: "iex" };
  }

  /** Last IEX trade. Not a Quote: a trade carries no bid/ask and we do not invent them. */
  async getLatestTrade(symbol: string): Promise<LatestTrade> {
    const s = encodeURIComponent(symbol);
    const t = await this.request<{ trade?: Json }>("data", "GET", `/v2/stocks/${s}/trades/latest`, { query: { feed: "iex" } });
    if (!t.trade) throw new BrokerResponseError(`No IEX trade for ${symbol}`);
    return { symbol, price: reqStr(t.trade, "p"), size: optStr(t.trade, "s"), at: reqStr(t.trade, "t"), feed: "iex" };
  }

  async getBars(opts: {
    symbols: string[];
    timeframe: string;
    start: string;
    end?: string;
    feed: "iex" | "sip";
  }): Promise<Record<string, Bar[]>> {
    const out: Record<string, Bar[]> = {};
    let token: string | undefined;
    for (let page = 0; page < 100; page++) {
      const r = await this.request<{ bars?: Record<string, Json[]>; next_page_token?: string | null }>(
        "data",
        "GET",
        "/v2/stocks/bars",
        {
          query: {
            symbols: opts.symbols.join(","),
            timeframe: opts.timeframe,
            start: opts.start,
            end: opts.end,
            feed: opts.feed,
            limit: 10000,
            page_token: token,
          },
        },
      );
      for (const [sym, bars] of Object.entries(r.bars ?? {})) {
        (out[sym] ??= []).push(
          ...bars.map((b) => ({
            t: reqStr(b, "t"),
            o: reqStr(b, "o"),
            h: reqStr(b, "h"),
            l: reqStr(b, "l"),
            c: reqStr(b, "c"),
            v: reqStr(b, "v"),
            vw: optStr(b, "vw"),
          })),
        );
      }
      if (!r.next_page_token) return out;
      token = r.next_page_token;
    }
    throw new BrokerResponseError("bars pagination exceeded 100 pages");
  }

  /** One page of Alpaca news; pass nextPageToken back as pageToken for the next page. */
  async getNews(opts: {
    symbols?: string[];
    start?: string;
    end?: string;
    limit?: number;
    pageToken?: string;
    includeContent?: boolean;
  } = {}): Promise<{ items: NewsArticle[]; nextPageToken: string | null }> {
    const r = await this.request<{ news?: Json[]; next_page_token?: string | null }>("data", "GET", "/v1beta1/news", {
      query: {
        symbols: opts.symbols?.join(","),
        start: opts.start,
        end: opts.end,
        limit: opts.limit,
        page_token: opts.pageToken,
        include_content: opts.includeContent,
      },
    });
    const items = (r.news ?? []).map((n) => ({
      id: reqStr(n, "id"),
      headline: reqStr(n, "headline"),
      author: optStr(n, "author"),
      createdAt: reqStr(n, "created_at"),
      updatedAt: optStr(n, "updated_at") ?? reqStr(n, "created_at"),
      summary: optStr(n, "summary"),
      content: optStr(n, "content"),
      url: optStr(n, "url"),
      symbols: Array.isArray(n.symbols) ? n.symbols.map(String) : [],
      source: optStr(n, "source"),
    }));
    return { items, nextPageToken: r.next_page_token ?? null };
  }
}

/** Fields of the config that violate the safe profile, with the value they must be set to. */
export function unsafeConfigFields(c: AccountConfig): Partial<AccountConfig> {
  const patch: Partial<AccountConfig> = {};
  if (c.no_shorting !== true) patch.no_shorting = true;
  if (String(c.max_margin_multiplier) !== "1") patch.max_margin_multiplier = "1";
  if (c.fractional_trading !== true) patch.fractional_trading = true;
  return patch;
}

/** Boot check (D6): throws unless this is the pinned paper account and it can trade. */
export async function verifyAccountIdentity(
  client: Pick<AlpacaClient, "getAccount">,
  expectedAccountNumber: string,
): Promise<AccountState> {
  if (!expectedAccountNumber) throw new Error("Expected Alpaca account number is not configured");
  const a = await client.getAccount();
  if (a.accountNumber !== expectedAccountNumber) {
    throw new Error(`Alpaca account mismatch: connected account does not match the pinned paper account`);
  }
  if (a.tradingBlocked || a.accountBlocked) throw new Error("Alpaca account is blocked (trading or account)");
  if (a.status !== "ACTIVE") throw new Error(`Alpaca account status is ${a.status}, expected ACTIVE`);
  return a;
}
