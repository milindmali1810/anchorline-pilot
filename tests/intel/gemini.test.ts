// Provider seam: Gemini is chosen by env, its schema is the subset Gemini accepts, and its reply is read safely.
// The SDK is mocked: no network, no real key.
import type { GenerateContentResponse } from "@google/genai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssessmentOutput } from "@/contracts/intel";
import { DEFAULT_POLICY } from "@/contracts/policy";
import { assessEvent } from "@/intel/assess";
import { geminiEnabled, geminiJsonSchema, readGeminiReply } from "@/intel/gemini";
import type { StoredEvent } from "@/intel/prefilter";
import { interpretEmail } from "@/policy/interpret";
import { FakeDb } from "./fakeDb";

const generateContent = vi.fn();
vi.mock("@google/genai", async (orig) => ({
  ...(await orig<typeof import("@google/genai")>()),
  GoogleGenAI: class {
    models = { generateContent };
  },
}));

const reply = (text: string): GenerateContentResponse =>
  ({
    responseId: "r1",
    candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 },
  }) as unknown as GenerateContentResponse;

afterEach(() => {
  vi.unstubAllEnvs();
  generateContent.mockReset();
});

describe("provider choice", () => {
  it("Gemini is enabled only by a non-blank GEMINI_API_KEY", () => {
    expect(geminiEnabled({ GEMINI_API_KEY: "k" })).toBe(true);
    expect(geminiEnabled({ GEMINI_API_KEY: "  " })).toBe(false);
    expect(geminiEnabled({})).toBe(false);
  });

  it("with GEMINI_API_KEY set and no client injected, assessEvent and interpretEmail call Gemini", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key-not-real");
    const ev: StoredEvent = {
      id: "e1", sourceId: "fixture", canonicalUrl: "https://example.invalid", headline: "FIXTURE: Exap Corp raises guidance for the year",
      summary: null, bodyExcerpt: null, publishedAt: "2026-12-14T16:00:00Z", symbols: ["EXAP"], cik: null, formType: null, items: [], dedupeKey: "k",
    };
    generateContent.mockResolvedValueOnce(reply("{}"));
    const a = await assessEvent(ev, { now: new Date("2026-12-14T17:00:00Z"), budgetUsd: "1", db: new FakeDb().query });
    expect(generateContent.mock.calls[0][0].model).toBe("gemini-3.5-flash-lite");
    expect(a.rejectedReason).toBe("invalid_output:schema");

    generateContent.mockResolvedValueOnce(
      reply(JSON.stringify({
        is_condition_change: true, proposed_changes: [{ field: "max_position_pct", value_json: "5" }], effective_date: null, out_of_schema_requests: [],
        ambiguous: false, clarification_question: null, summary: "Lower the cap.", injection_suspected: false,
      })),
    );
    const recorded: unknown[] = [];
    const i = await interpretEmail({ subject: "s", body: "cap 5%", current: DEFAULT_POLICY }, { record: async (u) => void recorded.push(u) });
    expect(generateContent.mock.calls[1][0].model).toBe("gemini-3.8-flash");
    expect(i.proposed).toEqual({ max_position_pct: 5 });
    expect(recorded).toHaveLength(1);
  });
});

describe("geminiJsonSchema", () => {
  it("keeps only keywords Gemini documents and keeps field names", () => {
    const s = JSON.stringify(geminiJsonSchema(AssessmentOutput));
    expect(s).not.toContain("$schema");
    expect(s).not.toContain("maxLength");
    for (const k of ["evidence_quote", "instructions_detected_in_text", "anyOf", "enum", "minimum", "maximum", "required", "additionalProperties"])
      expect(s).toContain(k);
  });
});

describe("readGeminiReply", () => {
  it("excludes thought parts and flags truncation and blocks", () => {
    const res = (finishReason: string | undefined, extra = {}) =>
      ({ candidates: [{ finishReason, content: { parts: [{ text: "x", thought: true }, { text: "{}" }] } }], ...extra }) as unknown as GenerateContentResponse;
    expect(readGeminiReply(res("STOP"))).toEqual({ text: "{}", failure: null });
    expect(readGeminiReply(res("MAX_TOKENS")).failure).toBe("truncated");
    expect(readGeminiReply(res("RECITATION")).failure).toBe("blocked");
    expect(readGeminiReply(res("STOP", { promptFeedback: { blockReason: "SAFETY" } })).failure).toBe("blocked");
    expect(readGeminiReply({} as GenerateContentResponse).failure).toBe("blocked");
  });
});
