// Shared helpers for news adapters (owner: AI/Intel). Pure functions; no network, no DB.
import { XMLParser } from "fast-xml-parser";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** XML parser shared by the Atom/RSS adapters. Values stay strings (CIKs keep leading zeros). */
export function xmlParser(arrayTags: string[]): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    isArray: (name) => arrayTags.includes(name),
  });
}

/** Text content of a parsed XML node (string, or object with #text). */
export function nodeText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object" && "#text" in (v as Record<string, unknown>)) {
    return nodeText((v as Record<string, unknown>)["#text"]);
  }
  return "";
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  reg: "®",
  trade: "™",
  copy: "©",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** HTML → plain text: drops script/style, turns block tags into line breaks, decodes entities. */
export function htmlToText(html: string): string {
  const noScripts = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ");
  const withBreaks = noScripts.replace(/<\s*(br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, "\n");
  const stripped = withBreaks.replace(/<[^>]*>/g, " ");
  return normalizeWhitespace(decodeEntities(stripped));
}

/** Collapse all whitespace runs (incl. NBSP) to one space and trim. The ONLY normalisation used for evidence checks. */
export function normalizeWhitespace(s: string): string {
  return s.replace(/[\s  -​  　]+/g, " ").trim();
}

/** Truncate to at most `maxBytes` UTF-8 bytes without splitting a code point. */
export function truncateBytes(s: string, maxBytes: number): string {
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= maxBytes) return s;
  let out = buf.subarray(0, maxBytes).toString("utf8");
  if (out.endsWith("�")) out = out.slice(0, -1);
  return out;
}

/** Plausible US-listed common-stock ticker: 1–5 letters, optional class suffix (BRK.B, BF-B). */
export function isPlausibleUsTicker(s: string): boolean {
  return /^[A-Z]{1,5}([.-][A-Z]{1,2})?$/.test(s);
}

/** Parse a date string to ISO UTC; null when unparseable. */
export function toIsoUtc(s: string | undefined | null): string | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
