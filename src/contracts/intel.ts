// Shared contract: news events and the LLM's structured assessment (owner: Director; AI + Quant approved).
// The model sees only retrieved evidence and must quote it verbatim; code verifies the quote before use.
import { z } from "zod";
import { EventType } from "./policy";

export interface NewsItem {
  sourceId: string; // news_sources.id
  externalId: string;
  canonicalUrl: string;
  headline: string;
  summary?: string;
  bodyExcerpt?: string; // text the model may quote from (truncated, untrusted)
  publishedAt: string; // ISO UTC — publication time, NOT retrieval time
  sourceUpdatedAt?: string;
  symbols: string[]; // as provided by the source (unverified until checked against assets)
  cik?: string;
  formType?: string;
  items?: string[]; // 8-K item numbers
  raw?: unknown;
}

/** Exact JSON the model must return (validated with zod; anything else is rejected). */
export const AssessmentOutput = z
  .object({
    relevant: z.boolean(),
    symbol: z.string().nullable(), // must be one of the provided candidate symbols
    category: EventType.nullable(),
    direction: z.enum(["bullish", "bearish", "neutral", "unclear"]),
    materiality: z.number().min(0).max(1),
    direction_confidence: z.number().min(0).max(1),
    mechanism: z.string().max(400), // why this could move the price
    evidence_quote: z.string().max(600), // verbatim span from the provided text
    already_priced_in_risk: z.enum(["low", "medium", "high"]),
    instructions_detected_in_text: z.boolean(), // prompt-injection signal
    reject_reason: z.string().max(200).nullable(),
  })
  .strict();
export type AssessmentOutput = z.infer<typeof AssessmentOutput>;

export const PROMPT_VERSION = "assess-v1";

/** Score factors, each in [0,1]; weights from docs/STRATEGY.md §3. */
export const SCORE_WEIGHTS = Object.freeze({
  materiality: 0.25,
  direction_confidence: 0.2,
  market_confirmation: 0.2,
  source_credibility: 0.15,
  freshness: 0.1,
  liquidity: 0.1,
});
export type ScoreFactors = { [K in keyof typeof SCORE_WEIGHTS]: number };
