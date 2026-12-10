// News source registry + credibility priors (owner: AI/Intel).
// Priors are DOCUMENTED ASSUMPTIONS from docs/STRATEGY.md §3 (EDGAR Beta(6,4), wire press release Beta(5,5),
// aggregator staff Beta(4,5)); they mirror db/seed.sql so either path yields the same rows.
//
// sourceId scheme (news_sources.id, also the credibility-learning key):
//   edgar:8-K              SEC EDGAR 8-K / 8-K/A current feed (one key for all items; see note below)
//   alpaca:press_release   Alpaca News items that are company-issued wire releases (GlobeNewswire, PRN, BusinessWire…)
//   alpaca:staff           Alpaca News items written by the aggregator's own staff/analysts
//   prnewswire:release     PR Newswire RSS releases (company-issued; needs corroboration)
//   nasdaq:halts           Nasdaq trade-halt RSS (risk gate only, never a signal; no learning)
// Note: STRATEGY §3 suggests per-item keys (edgar:8-K:2.02). With ~20 pilot trades that splits an already thin
// sample ~6 ways, so the pilot learns per feed. The 8-K item numbers stay on news_events.items for later analysis.
import { q } from "@/lib/db";

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
export const defaultQuery: Query = (text, params) => q(text, params ?? []);

export const SOURCE_IDS = {
  edgar: "edgar:8-K",
  alpacaPress: "alpaca:press_release",
  alpacaStaff: "alpaca:staff",
  prnewswire: "prnewswire:release",
  halts: "nasdaq:halts",
} as const;
export type SourceId = (typeof SOURCE_IDS)[keyof typeof SOURCE_IDS];

export interface SourceDef {
  id: SourceId;
  name: string;
  kind: "filing" | "newswire" | "aggregator" | "exchange" | "macro";
  priorAlpha: number;
  priorBeta: number;
}

export const SOURCE_DEFS: readonly SourceDef[] = Object.freeze([
  { id: SOURCE_IDS.edgar, name: "SEC EDGAR 8-K filings", kind: "filing", priorAlpha: 6, priorBeta: 4 },
  { id: SOURCE_IDS.prnewswire, name: "PR Newswire company releases", kind: "newswire", priorAlpha: 5, priorBeta: 5 },
  { id: SOURCE_IDS.alpacaPress, name: "Alpaca News — press releases", kind: "aggregator", priorAlpha: 5, priorBeta: 5 },
  { id: SOURCE_IDS.alpacaStaff, name: "Alpaca News — staff/analyst", kind: "aggregator", priorAlpha: 4, priorBeta: 5 },
  { id: SOURCE_IDS.halts, name: "Nasdaq trade halts (risk gate)", kind: "exchange", priorAlpha: 1, priorBeta: 1 },
]);

/** Insert any missing source rows with their priors. Never overwrites learned alpha/beta. */
export async function ensureSources(db: Query = defaultQuery): Promise<void> {
  for (const s of SOURCE_DEFS) {
    const mean = s.priorAlpha / (s.priorAlpha + s.priorBeta);
    await db(
      `insert into news_sources (id, name, kind, prior_alpha, prior_beta, alpha, beta, credibility)
       values ($1, $2, $3, $4, $5, $4, $5, $6)
       on conflict (id) do nothing`,
      [s.id, s.name, s.kind, s.priorAlpha, s.priorBeta, Math.min(0.9, Math.max(0.2, mean))],
    );
  }
}
