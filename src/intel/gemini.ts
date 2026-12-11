// Gemini provider seam (owner: AI/Intel). Used for both LLM calls when GEMINI_API_KEY is set; otherwise the
// Anthropic path runs unchanged. This module only builds requests and reads responses: callers keep every guard.
import { GoogleGenAI, type GenerateContentParameters, type GenerateContentResponse } from "@google/genai";
import { z } from "zod";
import type { TokenUsage } from "./usage";

/** Minimal surface we need from the SDK client (lets tests inject a fake; the real client satisfies it). */
export interface GeminiClient {
  models: { generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse> };
}

/** Provider choice: Gemini whenever a Gemini key is configured. */
export function geminiEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.GEMINI_API_KEY?.trim());
}

let defaultClient: GeminiClient | null = null;
export function getGeminiClient(): GeminiClient {
  if (!defaultClient) {
    defaultClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      // 3 attempts total (like the Anthropic client's maxRetries: 2); cap backoff so a tick never stalls for a minute.
      httpOptions: { timeout: 30_000, retryOptions: { attempts: 3, maxDelay: 10 } },
    });
  }
  return defaultClient;
}

/** JSON-Schema keywords `responseJsonSchema` accepts (SDK 3.9.0 GenerateContentConfig docs). Others are dropped. */
const ALLOWED_KEYWORDS = new Set([
  "$id", "$defs", "$ref", "$anchor", "type", "format", "title", "description", "enum", "items", "prefixItems",
  "minItems", "maxItems", "minimum", "maximum", "anyOf", "oneOf", "properties", "additionalProperties", "required",
]);

function prune(node: unknown, parentKey?: string): unknown {
  if (Array.isArray(node)) return node.map((n) => prune(n));
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    // Keys under `properties`/`$defs` are field names, not keywords.
    if (parentKey === "properties" || parentKey === "$defs" || ALLOWED_KEYWORDS.has(k)) out[k] = prune(v, k);
  }
  return out;
}

/**
 * Pure: a zod schema as the JSON-Schema subset Gemini enforces. Dropped keywords (e.g. maxLength, $schema) are
 * still enforced afterwards because callers re-validate the output with the original zod schema.
 */
export function geminiJsonSchema(schema: z.ZodType): unknown {
  return prune(z.toJSONSchema(schema));
}

/**
 * Pure: Gemini usageMetadata → our token buckets.
 * - Thinking tokens are billed at the output rate (pricing page: "Output price (including thinking tokens)").
 * - cachedContentTokenCount is a subset of promptTokenCount (SDK docs), billed at the cache-read rate.
 * - Tool-use prompt tokens are input (we send no tools, so normally 0).
 */
export function geminiUsage(meta: GenerateContentResponse["usageMetadata"]): TokenUsage {
  const prompt = meta?.promptTokenCount ?? 0;
  const cached = Math.min(meta?.cachedContentTokenCount ?? 0, prompt);
  return {
    input_tokens: prompt - cached + (meta?.toolUsePromptTokenCount ?? 0),
    output_tokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0),
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
  };
}

export interface GeminiReply {
  text: string;
  /** null ⇒ normal stop; otherwise why the output must not be used. */
  failure: "truncated" | "blocked" | null;
}

/** Pure: the answer text (thought parts excluded) and whether generation ended normally. */
export function readGeminiReply(res: GenerateContentResponse): GeminiReply {
  const cand = res.candidates?.[0];
  const text = (cand?.content?.parts ?? []).flatMap((p) => (!p.thought && typeof p.text === "string" ? [p.text] : [])).join("");
  if (res.promptFeedback?.blockReason || !cand) return { text, failure: "blocked" };
  if (cand.finishReason === "MAX_TOKENS") return { text, failure: "truncated" };
  if (cand.finishReason && cand.finishReason !== "STOP") return { text, failure: "blocked" };
  return { text, failure: null };
}
