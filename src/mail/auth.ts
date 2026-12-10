// Sender authentication for policy emails (owner: Security). PURE — no I/O, no clock reads.
// Rule (DECISIONS.md D4): trust ONLY the topmost Authentication-Results header written by
// mx.google.com (Gmail prepends its own; anything below it, or from another authserv-id, may be
// attacker-supplied). Require dkim=pass for the authorised domain, an exact From address, a fresh
// Date and an unseen Message-ID. DMARC is p=none at the domain, so dmarc=pass is NOT required.
import { IMMUTABLE } from "@/contracts/policy";

export const TRUSTED_AUTHSERV_ID = "mx.google.com";
export const MAX_AGE_MS = 48 * 60 * 60 * 1000;
export const MAX_FUTURE_SKEW_MS = 10 * 60 * 1000;

export interface HeaderField {
  name: string; // as written
  value: string; // unfolded, untrimmed of inner whitespace
}

/** The raw header block: everything before the first empty line. */
export function headerBlock(raw: string): string {
  const m = /\r?\n\r?\n/.exec(raw);
  return m ? raw.slice(0, m.index) : raw;
}

/** RFC 5322 header fields in their original order (top first), continuation lines unfolded. */
export function parseHeaders(raw: string): HeaderField[] {
  const out: HeaderField[] = [];
  for (const line of headerBlock(raw).split(/\r?\n/)) {
    if (/^[ \t]/.test(line)) {
      if (out.length) out[out.length - 1].value += " " + line.trim();
      continue;
    }
    const i = line.indexOf(":");
    if (i <= 0) continue; // not a header field (e.g. mbox "From " line) — ignore
    out.push({ name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return out;
}

export const headersNamed = (h: HeaderField[], name: string) =>
  h.filter((f) => f.name.toLowerCase() === name.toLowerCase());

/** Remove RFC 5322 comments "(…)" (nested) outside quoted strings. */
export function stripComments(s: string): string {
  let out = "";
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length) {
      if (depth === 0) out += c + s[i + 1];
      i++;
      continue;
    }
    if (depth === 0 && c === '"') quoted = !quoted;
    if (!quoted && c === "(") {
      depth++;
      continue;
    }
    if (!quoted && c === ")" && depth > 0) {
      depth--;
      continue;
    }
    if (depth === 0) out += c;
  }
  return out;
}

export interface MethodResult {
  method: string; // e.g. dkim
  result: string; // e.g. pass
  props: Record<string, string>; // e.g. { "header.d": "pg27.mesaschool.co" }
}

export interface AuthResultsHeader {
  authservId: string;
  results: MethodResult[];
}

/** Parse one Authentication-Results value (RFC 8601). Comments are stripped before parsing. */
export function parseAuthenticationResults(value: string): AuthResultsHeader {
  const parts = stripComments(value)
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  // authserv-id may be followed by an optional version number: "mx.google.com 1"
  const authservId = (parts.shift() ?? "").split(/\s+/)[0].toLowerCase();
  const results: MethodResult[] = [];
  for (const part of parts) {
    const tokens = part.split(/\s+/).filter(Boolean);
    const head = /^([a-z0-9_-]+)(?:\/[0-9]+)?=([a-z0-9_-]+)$/i.exec(tokens[0] ?? "");
    if (!head) continue;
    const props: Record<string, string> = {};
    for (const t of tokens.slice(1)) {
      const kv = /^([a-z0-9_.-]+)=(.*)$/i.exec(t);
      if (kv) props[kv[1].toLowerCase()] = kv[2].replace(/^"|"$/g, "");
    }
    results.push({ method: head[1].toLowerCase(), result: head[2].toLowerCase(), props });
  }
  return { authservId, results };
}

/**
 * Extract the single mailbox address from a From header value. Returns null if there is not exactly one.
 * When an angle-addr is present, ONLY the angle-addr counts — a display name that looks like an
 * address ("squad_1@pg27.mesaschool.co <evil@x.com>") is ignored.
 */
export function extractFromAddress(value: string): string | null {
  // Drop quoted display names and comments so their contents cannot inject "<" or "," or "@".
  const v = stripComments(value).replace(/"(?:[^"\\]|\\.)*"/g, '""').trim();
  if (!v || /[\r\n]/.test(v)) return null;
  const angles = v.match(/<[^<>]*>/g) ?? [];
  if (angles.length > 1) return null;
  let addr: string;
  if (angles.length === 1) {
    const rest = v.replace(angles[0], "");
    if (/[<>,;]/.test(rest)) return null; // group syntax / multiple mailboxes / stray brackets
    addr = angles[0].slice(1, -1).trim();
  } else {
    if (/[<>,;\s]/.test(v)) return null;
    addr = v;
  }
  addr = addr.replace(/^mailto:/i, "");
  // Plain dot-atom local part only: no quoted local parts, no source routes, exactly one "@".
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/.test(addr)) return null;
  return addr.toLowerCase();
}

/** Normalise a Message-ID header to its "<…>" form, or null if malformed/missing. */
export function normaliseMessageId(value: string | undefined): string | null {
  if (!value) return null;
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(stripComments(value));
  return m ? `<${m[1]}>` : null;
}

export interface AuthCheckInput {
  raw: string; // full RFC 822 source (only the header block is read)
  now: Date;
  alreadySeen?: boolean; // caller's DB check on the Message-ID
  authorisedSender?: string; // defaults to IMMUTABLE (overridable only in tests)
  dkimDomain?: string;
}

export interface AuthCheckResult {
  authenticated: boolean;
  reasons: string[]; // empty when authenticated; otherwise every failed rule
  from: string | null;
  claimsAuthorisedSender: boolean; // From matched but something else failed → likely spoof
  messageId: string | null;
  sentAt: string | null; // ISO UTC from the Date header
  subject: string | null;
  authservId: string | null;
  dkim: { result: string; domain: string | null }[];
  spf: string | null;
  dmarc: string | null;
}

function dkimDomainOf(r: MethodResult): string | null {
  const d = r.props["header.d"];
  if (d) return d.toLowerCase();
  // Gmail's own A-R often carries header.i=@domain instead of header.d. Use its domain part.
  const i = r.props["header.i"];
  if (i && i.includes("@")) return i.slice(i.lastIndexOf("@") + 1).toLowerCase();
  return null;
}

export function checkSenderAuth(input: AuthCheckInput): AuthCheckResult {
  const sender = (input.authorisedSender ?? IMMUTABLE.authorisedPolicySender).toLowerCase();
  const domain = (input.dkimDomain ?? IMMUTABLE.authorisedDkimDomain).toLowerCase();
  const headers = parseHeaders(input.raw);
  const reasons: string[] = [];

  // --- From: exactly one header, exactly one mailbox, exact match ---
  const fromHeaders = headersNamed(headers, "from");
  let from: string | null = null;
  if (fromHeaders.length !== 1) reasons.push(`expected exactly one From header, found ${fromHeaders.length}`);
  else {
    from = extractFromAddress(fromHeaders[0].value);
    if (!from) reasons.push("From header is malformed or contains more than one address");
  }
  const claimsAuthorisedSender = from === sender || fromHeaders.some((f) => f.value.toLowerCase().includes(sender));
  if (from && from !== sender) reasons.push(`From ${from} is not the authorised sender`);
  if (headersNamed(headers, "sender").length > 0 && from === sender) {
    const s = extractFromAddress(headersNamed(headers, "sender")[0].value);
    if (s !== sender) reasons.push("Sender header differs from the authorised sender");
  }

  // --- Authentication-Results: topmost one from the trusted authserv-id only ---
  let authservId: string | null = null;
  let dkim: AuthCheckResult["dkim"] = [];
  let spf: string | null = null;
  let dmarc: string | null = null;
  const trusted = headersNamed(headers, "authentication-results")
    .map((h) => parseAuthenticationResults(h.value))
    .find((a) => a.authservId === TRUSTED_AUTHSERV_ID);
  if (!trusted) reasons.push(`no Authentication-Results header from ${TRUSTED_AUTHSERV_ID}`);
  else {
    authservId = trusted.authservId;
    dkim = trusted.results
      .filter((r) => r.method === "dkim")
      .map((r) => ({ result: r.result, domain: dkimDomainOf(r) }));
    spf = trusted.results.find((r) => r.method === "spf")?.result ?? null;
    dmarc = trusted.results.find((r) => r.method === "dmarc")?.result ?? null;
    if (!dkim.some((d) => d.result === "pass" && d.domain === domain))
      reasons.push(`no dkim=pass for ${domain} in the ${TRUSTED_AUTHSERV_ID} Authentication-Results`);
  }

  // --- Date: present, parseable, ≤ 48 h old, ≤ 10 min in the future ---
  let sentAt: string | null = null;
  const dateHeaders = headersNamed(headers, "date");
  if (dateHeaders.length !== 1) reasons.push(`expected exactly one Date header, found ${dateHeaders.length}`);
  else {
    const t = Date.parse(stripComments(dateHeaders[0].value).trim());
    if (Number.isNaN(t)) reasons.push("Date header is not parseable");
    else {
      sentAt = new Date(t).toISOString();
      const age = input.now.getTime() - t;
      if (age > MAX_AGE_MS) reasons.push("Date is more than 48 h old (stale or replayed)");
      if (-age > MAX_FUTURE_SKEW_MS) reasons.push("Date is more than 10 min in the future");
    }
  }

  // --- Message-ID: present, single, unseen ---
  const midHeaders = headersNamed(headers, "message-id");
  const messageId = midHeaders.length === 1 ? normaliseMessageId(midHeaders[0].value) : null;
  if (!messageId) reasons.push("Message-ID missing, duplicated or malformed");
  if (input.alreadySeen) reasons.push("Message-ID already processed (replay)");

  const subj = headersNamed(headers, "subject")[0]?.value ?? null;
  return {
    authenticated: reasons.length === 0,
    reasons,
    from,
    claimsAuthorisedSender,
    messageId,
    sentAt,
    subject: subj,
    authservId,
    dkim,
    spf,
    dmarc,
  };
}
