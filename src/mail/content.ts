// New-content extraction for inbound mail (owner: Security).
// Only the newest text the sender typed is passed on. Quoted replies, forwarded sections and
// signatures are dropped, so an instruction hidden in quoted history is never interpreted.
// Attachments are never read: we take only mailparser's body text/html and ignore `attachments`.
import { simpleParser } from "mailparser";

export const MAX_BODY_CHARS = 4000;

const CUT_MARKERS: RegExp[] = [
  /^-{2,}\s*Forwarded message\s*-{2,}/i,
  /^Begin forwarded message:/i,
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^_{10,}\s*$/, // Outlook separator line
  /^From:\s.*$/i, // Outlook-style quoted header block (only matched after some content, see below)
];

/** Strip quoted history and signatures from a plain-text body. Pure. */
export function stripQuotedText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    // "On <date>, <name> wrote:" — Gmail may wrap it over up to 3 lines.
    if (/^On\s/i.test(t)) {
      const joined = lines.slice(i, i + 3).map((l) => l.trim()).join(" ");
      if (/^On\s.+\bwrote:/i.test(joined)) break;
    }
    if (/^.{0,120}\bwrote:\s*$/i.test(t) && lines[i + 1]?.trim().startsWith(">")) break;
    if (CUT_MARKERS.slice(0, 4).some((re) => re.test(t))) break;
    if (CUT_MARKERS[4].test(t) && kept.some((k) => k.trim()) && /^(Sent|Date|To|Subject):/i.test(lines[i + 1]?.trim() ?? ""))
      break;
    if (t === "--" || line === "-- ") break; // RFC 3676 signature delimiter
    if (/^Sent from my /i.test(t)) break;
    if (t.startsWith(">")) continue; // inline quoted line
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

/** Minimal HTML → text that drops Gmail quote blocks, blockquotes and non-visible elements. Pure. */
export function htmlToNewText(html: string): string {
  let h = html;
  h = h.replace(/<(script|style|head|title)[\s\S]*?<\/\1\s*>/gi, "");
  // Gmail puts the whole quoted thread inside <div class="gmail_quote">…; everything after it is history.
  const gq = h.search(/<div[^>]*class=["'][^"']*gmail_quote[^"']*["']/i);
  if (gq >= 0) h = h.slice(0, gq);
  const yq = h.search(/<div[^>]*(id|class)=["'][^"']*(yahoo_quoted|divRplyFwdMsg|appendonsend)[^"']*["']/i);
  if (yq >= 0) h = h.slice(0, yq);
  h = h.replace(/<blockquote[\s\S]*?<\/blockquote\s*>/gi, "");
  // Hidden elements are a classic injection carrier; drop the ones we can recognise cheaply.
  h = h.replace(/<([a-z0-9]+)[^>]*style=["'][^"']*(display\s*:\s*none|visibility\s*:\s*hidden)[^"']*["'][^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  h = h.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n");
  h = h.replace(/<[^>]+>/g, "");
  h = h.replace(/&(#?[a-z0-9]+);/gi, (m, e: string) => ENTITIES[e.toLowerCase()] ?? m);
  return h;
}

/** Choose the newest text: prefer text/plain, fall back to HTML. Truncated to MAX_BODY_CHARS. Pure. */
export function extractNewContent(text: string | undefined | null, html: string | undefined | null): string {
  const base = text && text.trim() ? text : html ? htmlToNewText(html) : "";
  const out = stripQuotedText(base);
  return out.length > MAX_BODY_CHARS ? out.slice(0, MAX_BODY_CHARS) + "\n[truncated]" : out;
}

export interface ParsedEmail {
  subject: string;
  newText: string;
  attachmentCount: number; // reported only; contents are never read
}

/** Parse a raw RFC 822 message (mailparser) and return only the new body text. */
export async function parseEmail(raw: Buffer | string): Promise<ParsedEmail> {
  // skipHtmlToText: otherwise mailparser synthesises `text` from HTML *including* Gmail quote blocks.
  const m = await simpleParser(raw, { skipHtmlToText: true, skipImageLinks: true, skipTextLinks: true, skipTextToHtml: true });
  const html = typeof m.html === "string" ? m.html : null;
  return {
    subject: (m.subject ?? "").replace(/[\r\n]+/g, " ").slice(0, 300),
    newText: extractNewContent(m.text, html),
    attachmentCount: m.attachments?.length ?? 0,
  };
}
