// Shared contract: trading intents, risk decisions, broker mirror types (owner: Director).
// Money/qty values cross module boundaries as decimal strings; compute with decimal.js (src/lib/money.ts).
import { z } from "zod";

export type Side = "buy" | "sell";
export type IntentPurpose = "entry" | "exit" | "stop" | "trim" | "cancel_stop";
export type ExitReason =
  | "take_profit"
  | "stop_loss"
  | "trailing_stop"
  | "thesis_invalidated"
  | "time_stop"
  | "holding_deadline"
  | "pilot_end"
  | "policy_change"
  | "concentration_trim"
  | "drawdown_flatten"
  | "manual_flatten";

/** What strategy hands to risk. Nothing reaches the broker without a passing RiskDecision. */
export interface OrderProposal {
  purpose: IntentPurpose;
  symbol: string;
  side: Side;
  orderType: "limit" | "market" | "stop";
  qty: string; // whole shares as decimal string
  limitPrice?: string;
  stopPrice?: string;
  positionId?: string;
  candidateId?: string;
  rationale: string; // human-readable, cites the news event
  exitReason?: ExitReason;
}

export interface RiskCheck {
  check: string; // stable id, e.g. "paper_only", "per_symbol_cap"
  passed: boolean;
  detail: string; // numbers used, so an auditor can recompute
}

export interface RiskDecision {
  approved: boolean;
  checks: RiskCheck[];
  policyVersion: number;
  evaluatedAt: string; // ISO UTC
}

/** Deterministic client_order_id: same intent → same id, so a retry can never double-submit. */
export function clientOrderId(parts: {
  purpose: IntentPurpose;
  symbol: string;
  positionId: string;
  seq: number;
}): string {
  const id = `al-${parts.purpose}-${parts.symbol}-${parts.positionId.replace(/-/g, "").slice(0, 16)}-${parts.seq}`;
  if (id.length > 128) throw new Error("client_order_id exceeds Alpaca's 128-char limit");
  return id;
}

/** Snapshot of account state the risk engine evaluates against (always fetched fresh from the broker). */
export interface AccountState {
  accountNumber: string;
  status: string;
  tradingBlocked: boolean;
  accountBlocked: boolean;
  shortingEnabled: boolean;
  multiplier: string;
  equity: string;
  lastEquity: string;
  cash: string;
  longMarketValue: string;
  fetchedAt: string;
}

export interface BrokerPosition {
  symbol: string;
  qty: string;
  avgEntryPrice: string;
  marketValue: string;
  currentPrice: string;
  unrealizedPl: string;
}

export interface OpenOrderExposure {
  symbol: string;
  side: Side;
  openQty: string; // qty - filled_qty
  limitPrice: string | null;
}

export interface Quote {
  symbol: string;
  bid: string;
  ask: string;
  last: string;
  at: string; // ISO UTC of the quote/trade
  feed: "iex" | "sip" | "delayed_sip";
}

export const Role = z.enum(["karthik", "owner", "family"]);
export type Role = z.infer<typeof Role>;
export interface Session {
  role: Role;
  familyId?: string;
}
