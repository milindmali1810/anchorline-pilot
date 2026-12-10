// Test fixtures for the risk engine (synthetic, test-only; never used outside tests/).
import { DEFAULT_POLICY, IMMUTABLE, type PolicyParams, type PolicyVersion } from "@/contracts/policy";
import type { AccountState, OrderProposal } from "@/contracts/trading";
import type { RiskContext } from "@/risk/engine";
import { holdingDeadline } from "@/risk/engine";

// Dec 2026 is EST (UTC-5): 09:30 ET = 14:30Z, 16:00 ET = 21:00Z.
export const DAYS = ["2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23"];
export const closeUtc = (d: string) => new Date(`${d}T21:00:00Z`);
export const session = (date: string) => ({ date, openUtc: `${date}T14:30:00Z`, closeUtc: `${date}T21:00:00Z` });
/** Instant at HH:MM ET on a December 2026 date. */
export const et = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h + 5, m));
};

export const policyV = (params: Partial<PolicyParams> = {}, version = 1): PolicyVersion => ({
  version,
  params: { ...DEFAULT_POLICY, ...params },
  source: "default",
  reason: "test",
  effective_at: "2026-12-14T00:00:00Z",
});

export const account = (o: Partial<AccountState> = {}): AccountState => ({
  accountNumber: "PA-TEST-1",
  status: "ACTIVE",
  tradingBlocked: false,
  accountBlocked: false,
  shortingEnabled: false,
  multiplier: "1",
  equity: "100000",
  lastEquity: "100000",
  cash: "100000",
  longMarketValue: "0",
  fetchedAt: "2026-12-14T16:00:00Z",
  ...o,
});

export const NOW = et("2026-12-14", "11:00");

export function ctx(o: Partial<RiskContext> = {}, symbol = "XYZ"): RiskContext {
  const now = o.now ?? NOW;
  const date = o.session?.date ?? "2026-12-14";
  return {
    policy: policyV(),
    account: account(),
    positions: [],
    openOrders: [],
    quote: { symbol, bid: "49.98", ask: "50.00", last: "50.00", at: new Date(now.getTime() - 2000).toISOString(), feed: "iex" },
    asset: { symbol, tradable: true, status: "active", exchange: "NASDAQ" },
    now,
    clock: { isOpen: true, nextClose: closeUtc(date).toISOString() },
    session: session(date),
    tradingHost: IMMUTABLE.tradingHost,
    expectedAccountNumber: "PA-TEST-1",
    entriesSuspended: false,
    sessionEntriesSoFar: 0,
    startOfSessionEquity: "100000",
    haltedSymbols: [],
    hasVerifiedEvidence: true,
    positionDeadlineUtc: holdingDeadline(date, DAYS, closeUtc, 3).toISOString(),
    ...o,
  };
}

export const entry = (o: Partial<OrderProposal> = {}): OrderProposal => ({
  purpose: "entry",
  symbol: "XYZ",
  side: "buy",
  orderType: "limit",
  qty: "100",
  limitPrice: "50.15",
  rationale: "8-K item 2.02: revenue beat and raised guidance; price +0.9% vs SPY on 2x RVOL",
  ...o,
});

export const exitP = (o: Partial<OrderProposal> = {}): OrderProposal => ({
  purpose: "exit",
  symbol: "XYZ",
  side: "sell",
  orderType: "limit",
  qty: "100",
  limitPrice: "49.75",
  rationale: "holding deadline",
  exitReason: "holding_deadline",
  ...o,
});

export const pos = (symbol: string, qty: string, price: string) => ({
  symbol,
  qty,
  avgEntryPrice: price,
  marketValue: (Number(qty) * Number(price)).toFixed(2),
  currentPrice: price,
  unrealizedPl: "0",
});
