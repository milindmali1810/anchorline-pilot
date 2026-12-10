// Shared contract: the pilot policy (owner: Director; bounds from docs/STRATEGY.md §8, CRO-approved).
// Mutable fields can change only through a validated, versioned policy update (src/policy/).
// IMMUTABLE values are code constants — no email, env var or DB row can alter them.
import { z } from "zod";

export const IMMUTABLE = Object.freeze({
  paperOnly: true,
  tradingHost: "https://paper-api.alpaca.markets",
  dataHost: "https://data.alpaca.markets",
  longOnly: true,
  maxLeverage: 1,
  useBuyingPower: false,
  requireNewsEvidence: true,
  requireWrittenReason: true,
  absolutePositionCeilingPct: 20,
  minCashFloorPct: 5,
  llmMaySizeOrOverride: false,
  pilotStartSession: "2026-12-14", // first US/Eastern session on which entries may open
  pilotEndSession: "2026-12-18",   // last session; must be flat by pilotEndFlatEt
  pilotEndFlatEt: "15:35",
  authorisedPolicySender: "squad_1@pg27.mesaschool.co",
  authorisedDkimDomain: "pg27.mesaschool.co",
  initialCapitalUsd: 100000,
  completedTradeTarget: 20,
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
const symbol = z.string().regex(/^[A-Z][A-Z0-9.\-]{0,9}$/, "ticker");

export const EVENT_TYPES = [
  "earnings_beat",
  "guidance_raise",
  "material_contract",
  "acquisition_target",
  "regulatory_approval",
  "product_launch",
  "partnership",
  "buyback_dividend",
  "analyst_action",
  "macro",
  "other",
] as const;
export const EventType = z.enum(EVENT_TYPES);

export const PolicyParams = z
  .object({
    max_position_pct: z.number().min(1).max(IMMUTABLE.absolutePositionCeilingPct),
    target_position_pct: z.tuple([z.number().min(0.5), z.number().min(0.5)]),
    cash_reserve_pct: z.number().min(IMMUTABLE.minCashFloorPct).max(100),
    max_hold_trading_days: z.number().int().min(1).max(5),
    max_open_positions: z.number().int().min(0).max(20),
    max_new_entries_per_session: z.number().int().min(0).max(20),
    entry_threshold: z.number().min(0.55).max(0.95),
    entry_threshold_floor: z.number().min(0.55).max(0.95),
    stop_loss_pct: z.number().min(1).max(10),
    take_profit_pct: z.number().min(1).max(25),
    daily_loss_limit_pct: z.number().min(0.5).max(5),
    drawdown_halt_pct: z.number().min(1).max(10),
    drawdown_flatten_pct: z.number().min(1).max(15),
    entry_window_et: z.tuple([hhmm, hhmm]),
    allowed_event_types: z.array(EventType).min(0),
    blocked_symbols: z.array(symbol),
    allowed_symbols_only: z.array(symbol).nullable(),
    blocked_sectors: z.array(z.string().min(1).max(60)),
    allowed_sources: z.array(z.string().min(1)).nullable(), // null = all configured
    min_price: z.number().min(1).max(1000),
    min_adv_usd: z.number().min(1e6).max(1e10),
    trading_halted: z.boolean(),
    flatten_now: z.boolean(),
    report_time_ist: hhmm,
  })
  .strict()
  .superRefine((p, ctx) => {
    const [lo, hi] = p.target_position_pct;
    if (lo > hi) ctx.addIssue({ code: "custom", message: "target_position_pct min > max" });
    if (hi > p.max_position_pct - 1)
      ctx.addIssue({ code: "custom", message: "target max must be ≤ max_position_pct − 1" });
    if (p.entry_threshold_floor > p.entry_threshold)
      ctx.addIssue({ code: "custom", message: "threshold floor above threshold" });
    if (p.drawdown_flatten_pct < p.drawdown_halt_pct)
      ctx.addIssue({ code: "custom", message: "flatten drawdown must be ≥ halt drawdown" });
    if (p.entry_window_et[0] >= p.entry_window_et[1])
      ctx.addIssue({ code: "custom", message: "entry window start must precede end" });
    if (p.report_time_ist >= "20:00")
      ctx.addIssue({ code: "custom", message: "report must be scheduled before the ~20:00 IST open" });
  });
export type PolicyParams = z.infer<typeof PolicyParams>;

export const DEFAULT_POLICY: PolicyParams = {
  max_position_pct: 10,
  target_position_pct: [5, 8],
  cash_reserve_pct: 10,
  max_hold_trading_days: 3,
  max_open_positions: 10,
  max_new_entries_per_session: 8,
  entry_threshold: 0.65,
  entry_threshold_floor: 0.58,
  stop_loss_pct: 3,
  take_profit_pct: 6,
  daily_loss_limit_pct: 2,
  drawdown_halt_pct: 5,
  drawdown_flatten_pct: 8,
  entry_window_et: ["09:35", "15:00"],
  allowed_event_types: [...EVENT_TYPES],
  blocked_symbols: [],
  allowed_symbols_only: null,
  blocked_sectors: [],
  allowed_sources: null,
  min_price: 5,
  min_adv_usd: 2e7,
  trading_halted: false,
  flatten_now: false,
  report_time_ist: "19:00",
};

/** Derived limits the risk engine uses (CRO buffers below the stated rule). */
export function derivedLimits(p: PolicyParams) {
  return {
    entryCapPct: p.max_position_pct - 1, // e.g. 9% at entry when rule is 10%
    trimTriggerPct: p.max_position_pct - 0.5, // passive breach handling
    trimToPct: Math.max(0.5, p.max_position_pct - 2),
  };
}

export interface PolicyVersion {
  version: number;
  params: PolicyParams;
  source: "default" | "email" | "system";
  reason: string;
  effective_at: string;
}
