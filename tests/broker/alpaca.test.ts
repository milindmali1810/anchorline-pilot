import { describe, expect, it } from "vitest";
import {
  AlpacaClient,
  BrokerHttpError,
  BrokerNetworkError,
  BrokerTimeoutError,
  assertPaperHost,
  isUncertainOutcome,
  verifyAccountIdentity,
} from "@/broker/alpaca";
import type { AccountState } from "@/contracts/trading";

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error | "hang";

/** fetch double: replies are consumed in order; the last one repeats. */
function fakeFetch(...replies: Reply[]) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body as string | undefined,
    });
    const r = replies.length > 1 ? replies.shift()! : replies[0];
    if (r === "hang") {
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
      );
    }
    if (r instanceof Error) throw r;
    const body = r.body === undefined ? "" : typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    return new Response(body || null, { status: r.status ?? 200, headers: r.headers });
  }) as typeof fetch;
  return { impl, calls };
}

const sleeps: number[] = [];
function client(f: typeof fetch, timeoutMs = 10_000) {
  return new AlpacaClient({ keyId: "PKTEST", secretKey: "secret", fetchImpl: f, timeoutMs, sleep: async (ms) => void sleeps.push(ms) });
}

const ORDER = {
  id: "o-1",
  client_order_id: "al-entry-ACME-abc-1",
  symbol: "ACME",
  side: "buy",
  type: "limit",
  time_in_force: "day",
  qty: "10",
  filled_qty: "0",
  filled_avg_price: null,
  limit_price: "101.25",
  stop_price: null,
  status: "accepted",
  submitted_at: "2026-12-14T14:40:00Z",
  updated_at: "2026-12-14T14:40:00Z",
};

describe("paper host pin", () => {
  it("accepts only the paper trading host and the data host", () => {
    expect(() => assertPaperHost("https://paper-api.alpaca.markets/v2/account")).not.toThrow();
    expect(() => assertPaperHost("https://data.alpaca.markets/v2/stocks/bars")).not.toThrow();
  });

  it.each([
    "https://api.alpaca.markets/v2/account", // live trading
    "http://paper-api.alpaca.markets/v2/account", // plain http
    "https://paper-api.alpaca.markets.evil.example/v2/account", // look-alike
    "https://user:pw@paper-api.alpaca.markets/v2/account", // embedded credentials
    "https://paper-api.alpaca.markets:8443/v2/account", // other port
    "not a url",
  ])("rejects %s", (url) => {
    expect(() => assertPaperHost(url)).toThrow();
  });

  it("sends every trading call to the paper host with both auth headers", async () => {
    const f = fakeFetch({ body: [] });
    await client(f.impl).getPositions();
    expect(f.calls[0].url).toBe("https://paper-api.alpaca.markets/v2/positions");
    expect(f.calls[0].headers["APCA-API-KEY-ID"]).toBe("PKTEST");
    expect(f.calls[0].headers["APCA-API-SECRET-KEY"]).toBe("secret");
  });

  it("ignores any attempt to pass a live base URL", async () => {
    const f = fakeFetch({ body: [] });
    // @ts-expect-error baseUrl is deliberately not an option
    const c = new AlpacaClient({ keyId: "k", secretKey: "s", fetchImpl: f.impl, baseUrl: "https://api.alpaca.markets" });
    await c.getPositions();
    expect(new URL(f.calls[0].url).origin).toBe("https://paper-api.alpaca.markets");
  });
});

describe("mapping", () => {
  it("maps the account keeping money as strings", async () => {
    const f = fakeFetch({
      body: {
        account_number: "PA123",
        status: "ACTIVE",
        trading_blocked: false,
        account_blocked: false,
        shorting_enabled: false,
        multiplier: "1",
        equity: "100000.12",
        last_equity: "99950.5",
        cash: "100000.12",
        long_market_value: "0",
      },
    });
    const a = await client(f.impl).getAccount();
    expect(a).toMatchObject({ accountNumber: "PA123", equity: "100000.12", lastEquity: "99950.5", multiplier: "1" });
    expect(typeof a.cash).toBe("string");
  });

  it("combines the IEX quote and last IEX trade from the data host", async () => {
    const f = fakeFetch(
      { body: { symbol: "ACME", quote: { bp: 100.1, ap: 100.2, t: "2026-12-14T15:00:00Z" } } },
      { body: { symbol: "ACME", trade: { p: 100.15, s: 50, t: "2026-12-14T14:59:59Z" } } },
    );
    const q = await client(f.impl).getLatestQuote("ACME");
    expect(q).toEqual({ symbol: "ACME", bid: "100.1", ask: "100.2", last: "100.15", at: "2026-12-14T15:00:00Z", feed: "iex" });
    expect(f.calls[0].url).toBe("https://data.alpaca.markets/v2/stocks/ACME/quotes/latest?feed=iex");
    expect(f.calls[1].url).toBe("https://data.alpaca.markets/v2/stocks/ACME/trades/latest?feed=iex");
  });
});

describe("errors and retries", () => {
  it("maps a non-2xx to BrokerHttpError with status and body", async () => {
    const f = fakeFetch({ status: 403, body: { message: "forbidden" } });
    const e = await client(f.impl).getAccount().catch((x) => x);
    expect(e).toBeInstanceOf(BrokerHttpError);
    expect(e.status).toBe(403);
    expect(e.body).toContain("forbidden");
    expect(e.message).not.toContain("secret");
  });

  it("returns null for by_client_order_id on 404 and encodes the query", async () => {
    const f = fakeFetch({ status: 404, body: { message: "order not found" } });
    expect(await client(f.impl).getOrderByClientId("al-entry-ACME-abc-1")).toBeNull();
    expect(f.calls[0].url).toBe(
      "https://paper-api.alpaca.markets/v2/orders:by_client_order_id?client_order_id=al-entry-ACME-abc-1",
    );
  });

  it("retries a GET on 429 with bounded backoff, at most 3 attempts", async () => {
    sleeps.length = 0;
    const f = fakeFetch({ status: 429, body: "slow down" });
    await expect(client(f.impl).getPositions()).rejects.toMatchObject({ status: 429 });
    expect(f.calls).toHaveLength(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it("succeeds after a 429 on a GET, honouring Retry-After (capped)", async () => {
    sleeps.length = 0;
    const f = fakeFetch({ status: 429, headers: { "retry-after": "60" } }, { body: [] });
    expect(await client(f.impl).getPositions()).toEqual([]);
    expect(sleeps).toEqual([5000]);
  });

  it("never retries POST /v2/orders, even on 429", async () => {
    const f = fakeFetch({ status: 429, body: "rate limited" }, { body: ORDER });
    const c = client(f.impl);
    await expect(
      c.submitOrder({ symbol: "ACME", side: "buy", type: "limit", time_in_force: "day", qty: "10", limit_price: "101.25", client_order_id: "al-entry-ACME-abc-1" }),
    ).rejects.toBeInstanceOf(BrokerHttpError);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].method).toBe("POST");
    expect(JSON.parse(f.calls[0].body!)).toEqual({
      symbol: "ACME",
      side: "buy",
      type: "limit",
      time_in_force: "day",
      qty: "10",
      limit_price: "101.25",
      client_order_id: "al-entry-ACME-abc-1",
    });
  });

  it("times out a hung submit with BrokerTimeoutError, once, and flags it uncertain", async () => {
    const f = fakeFetch("hang");
    const e = await client(f.impl, 20)
      .submitOrder({ symbol: "ACME", side: "buy", type: "limit", time_in_force: "day", qty: "1", limit_price: "1", client_order_id: "x" })
      .catch((x) => x);
    expect(e).toBeInstanceOf(BrokerTimeoutError);
    expect(isUncertainOutcome(e)).toBe(true);
    expect(f.calls).toHaveLength(1);
  });

  it("wraps a transport failure in BrokerNetworkError", async () => {
    const f = fakeFetch(new TypeError("fetch failed"));
    const e = await client(f.impl).getClock().catch((x) => x);
    expect(e).toBeInstanceOf(BrokerNetworkError);
    expect(isUncertainOutcome(e)).toBe(true);
    expect(isUncertainOutcome(new BrokerHttpError(422, "", "POST", "/v2/orders"))).toBe(false);
  });

  it("refuses fractional or missing-price orders before any network call", async () => {
    const f = fakeFetch({ body: ORDER });
    const c = client(f.impl);
    await expect(
      c.submitOrder({ symbol: "ACME", side: "buy", type: "limit", time_in_force: "day", qty: "1.5", limit_price: "1", client_order_id: "x" }),
    ).rejects.toThrow(/whole/);
    await expect(
      c.submitOrder({ symbol: "ACME", side: "sell", type: "stop", time_in_force: "gtc", qty: "1", client_order_id: "x" }),
    ).rejects.toThrow(/stop_price/);
    expect(f.calls).toHaveLength(0);
  });
});

describe("pagination", () => {
  it("follows FILL activity page tokens until a short page", async () => {
    const page = (n: number, start: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `act-${start + i}`,
        order_id: "o-1",
        symbol: "ACME",
        side: "buy",
        qty: "1",
        price: "100",
        transaction_time: "2026-12-14T14:35:00Z",
        type: "partial_fill",
      }));
    const f = fakeFetch({ body: page(100, 0) }, { body: page(3, 100) });
    const fills = await client(f.impl).getFillActivities({ after: "2026-12-14T00:00:00Z" });
    expect(fills).toHaveLength(103);
    expect(f.calls).toHaveLength(2);
    const second = new URL(f.calls[1].url);
    expect(second.pathname).toBe("/v2/account/activities/FILL");
    expect(second.searchParams.get("page_token")).toBe("act-99");
    expect(second.searchParams.get("direction")).toBe("asc");
    expect(fills[0]).toMatchObject({ id: "act-0", orderId: "o-1", qty: "1", price: "100", type: "partial_fill" });
  });

  it("follows bars next_page_token and merges symbols", async () => {
    const bar = (c: number) => ({ t: "2026-12-11T05:00:00Z", o: 1, h: 2, l: 0.5, c, v: 1000, vw: 1.5 });
    const f = fakeFetch(
      { body: { bars: { ACME: [bar(1)] }, next_page_token: "tok" } },
      { body: { bars: { ACME: [bar(2)], BETA: [bar(3)] }, next_page_token: null } },
    );
    const bars = await client(f.impl).getBars({ symbols: ["ACME", "BETA"], timeframe: "1Day", start: "2026-11-01", feed: "sip" });
    expect(bars.ACME.map((b) => b.c)).toEqual(["1", "2"]);
    expect(bars.BETA[0].c).toBe("3");
    expect(new URL(f.calls[1].url).searchParams.get("page_token")).toBe("tok");
  });
});

describe("account safety", () => {
  it("does not PATCH when the configuration is already safe", async () => {
    const f = fakeFetch({ body: { no_shorting: true, max_margin_multiplier: "1", fractional_trading: true } });
    const r = await client(f.impl).ensureSafeConfig();
    expect(r.changed).toBe(false);
    expect(f.calls).toHaveLength(1);
  });

  it("PATCHes only the unsafe fields and verifies the result", async () => {
    const f = fakeFetch(
      { body: { no_shorting: false, max_margin_multiplier: "4", fractional_trading: true } },
      { body: { no_shorting: true, max_margin_multiplier: "1", fractional_trading: true } },
    );
    const r = await client(f.impl).ensureSafeConfig();
    expect(r.changed).toBe(true);
    expect(f.calls[1].method).toBe("PATCH");
    expect(JSON.parse(f.calls[1].body!)).toEqual({ no_shorting: true, max_margin_multiplier: "1" });
  });

  it("verifyAccountIdentity rejects a different or blocked account", async () => {
    const acct = (over: Partial<AccountState>) => ({
      getAccount: async () =>
        ({ accountNumber: "PA123", status: "ACTIVE", tradingBlocked: false, accountBlocked: false, ...over }) as AccountState,
    });
    await expect(verifyAccountIdentity(acct({}), "PA123")).resolves.toMatchObject({ accountNumber: "PA123" });
    await expect(verifyAccountIdentity(acct({ accountNumber: "PA999" }), "PA123")).rejects.toThrow(/mismatch/);
    await expect(verifyAccountIdentity(acct({ tradingBlocked: true }), "PA123")).rejects.toThrow(/blocked/);
    await expect(verifyAccountIdentity(acct({}), "")).rejects.toThrow();
  });
});
