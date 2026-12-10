// Outbound email with a transactional outbox (owner: Security).
// The outbound_emails row is written BEFORE sending; its unique idempotency_key guarantees an email
// is sent at most once. A send is "claimed" by atomically bumping attempts; a crash mid-send leaves the
// row 'pending' with attempts ≥ 1, which is never auto-retried (at-most-once beats a duplicate report).
import nodemailer from "nodemailer";
import { IMMUTABLE } from "@/contracts/policy";
import { dateIn, IST } from "@/lib/time";
import { q } from "@/lib/db";

export type OutboundKind = "daily_report" | "policy_ack" | "final_report" | "alert";
export const MAX_SEND_ATTEMPTS = 5;

export interface SendInput {
  kind: OutboundKind;
  idempotencyKey: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface OutboxRow {
  id: string;
  kind: OutboundKind;
  idempotency_key: string;
  to_addr: string;
  subject: string;
  body_text: string;
  body_html: string | null;
  status: "pending" | "sent" | "failed";
  provider_message_id: string | null;
  attempts: number;
  last_error: string | null;
}

export interface SendResult {
  status: "sent" | "failed" | "already_sent" | "gave_up" | "in_flight";
  row: OutboxRow;
}

/** Storage operations the send state machine needs (SQL by default; in-memory in tests). */
export interface OutboxStore {
  insertIfAbsent(row: Omit<OutboxRow, "id" | "status" | "provider_message_id" | "attempts" | "last_error">): Promise<OutboxRow>;
  /** Atomically claim a send: attempts++ iff status is 'failed' (or fresh 'pending' with 0 attempts) and attempts < max. */
  claim(key: string, maxAttempts: number): Promise<OutboxRow | null>;
  markSent(key: string, providerMessageId: string | null, response: string): Promise<void>;
  markFailed(key: string, error: string): Promise<void>;
  get(key: string): Promise<OutboxRow | null>;
}

export interface Transport {
  sendMail(m: { from: string; to: string; subject: string; text: string; html?: string }): Promise<{ messageId?: string; response?: string }>;
}

/** Stable idempotency keys: one daily report per IST date, one final report, one ack per inbound message. */
export const dailyReportKey = (asOf: Date) => `daily_report:${dateIn(asOf, IST)}`;
export const finalReportKey = () => `final_report:${IMMUTABLE.pilotEndSession}`;
export const policyAckKey = (messageId: string) => `policy_ack:${messageId}`;

/**
 * DEV safety: outside Vercel production every email goes to DEV_REPORT_TO with a "[DEV]" prefix.
 * Throws rather than fall back to the real recipient. Pure (env passed in).
 */
export function resolveRecipient(
  to: string,
  subject: string,
  env: Record<string, string | undefined> = process.env,
): { to: string; subject: string } {
  if (env.VERCEL_ENV === "production") return { to, subject };
  const dev = env.DEV_REPORT_TO?.trim();
  if (!dev) throw new Error("DEV_REPORT_TO is not set — refusing to send email from a non-production environment");
  if (dev.toLowerCase() === IMMUTABLE.authorisedPolicySender.toLowerCase())
    throw new Error("DEV_REPORT_TO must not be the assessors' address");
  return { to: dev, subject: subject.startsWith("[DEV]") ? subject : `[DEV] ${subject}` };
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim().slice(0, 250);
/** Errors are stored without anything that looks like a credential. */
const scrub = (s: string) => s.replace(/(pass(word)?|auth|login)[^\s]*\s*[:=]\s*\S+/gi, "$1=[redacted]").slice(0, 1000);

export async function sendEmail(input: SendInput, deps: { store?: OutboxStore; transport?: Transport; env?: Record<string, string | undefined> } = {}): Promise<SendResult> {
  const store = deps.store ?? sqlOutboxStore;
  const env = deps.env ?? process.env;
  const { to, subject } = resolveRecipient(input.to, oneLine(input.subject), env);
  const row = await store.insertIfAbsent({
    kind: input.kind,
    idempotency_key: input.idempotencyKey,
    to_addr: to,
    subject,
    body_text: input.text,
    body_html: input.html ?? null,
  });
  if (row.status === "sent") return { status: "already_sent", row };
  return attemptSend(input.idempotencyKey, { store, transport: deps.transport, env });
}

/** One send attempt for an existing outbox row (used by sendEmail and by retryFailedEmails). */
export async function attemptSend(
  key: string,
  deps: { store?: OutboxStore; transport?: Transport; env?: Record<string, string | undefined> } = {},
): Promise<SendResult> {
  const store = deps.store ?? sqlOutboxStore;
  const env = deps.env ?? process.env;
  const claimed = await store.claim(key, MAX_SEND_ATTEMPTS);
  if (!claimed) {
    const row = (await store.get(key))!;
    if (row.status === "sent") return { status: "already_sent", row };
    return { status: row.attempts >= MAX_SEND_ATTEMPTS ? "gave_up" : "in_flight", row };
  }
  // Re-check the stored recipient against the DEV rule: a row written in prod is never re-sent from dev.
  const { to } = resolveRecipient(claimed.to_addr, claimed.subject, env);
  if (to !== claimed.to_addr) {
    await store.markFailed(key, "recipient differs from DEV_REPORT_TO in a non-production environment");
    return { status: "failed", row: (await store.get(key))! };
  }
  try {
    const transport = deps.transport ?? gmailTransport(env);
    const info = await transport.sendMail({
      from: env.MAIL_ADDRESS ?? "",
      to: claimed.to_addr,
      subject: claimed.subject,
      text: claimed.body_text,
      html: claimed.body_html ?? undefined,
    });
    await store.markSent(key, info.messageId ?? null, String(info.response ?? "").slice(0, 500));
    return { status: "sent", row: (await store.get(key))! };
  } catch (e) {
    await store.markFailed(key, scrub(e instanceof Error ? e.message : String(e)));
    return { status: "failed", row: (await store.get(key))! };
  }
}

/** Retry failed sends (bounded by MAX_SEND_ATTEMPTS). Call once per scheduler tick. */
export async function retryFailedEmails(deps: { store?: OutboxStore; transport?: Transport } = {}): Promise<SendResult[]> {
  const rows = await q<{ idempotency_key: string }>(
    "select idempotency_key from outbound_emails where status = 'failed' and attempts < $1 order by created_at limit 10",
    [MAX_SEND_ATTEMPTS],
  );
  const out: SendResult[] = [];
  for (const r of rows) out.push(await attemptSend(r.idempotency_key, deps));
  return out;
}

function gmailTransport(env: Record<string, string | undefined>): Transport {
  const user = env.MAIL_ADDRESS;
  const pass = env.MAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("MAIL_ADDRESS / MAIL_APP_PASSWORD not set");
  return nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
}

const COLS = "id, kind, idempotency_key, to_addr, subject, body_text, body_html, status, provider_message_id, attempts, last_error";

export const sqlOutboxStore: OutboxStore = {
  async insertIfAbsent(r) {
    await q(
      `insert into outbound_emails (kind, idempotency_key, to_addr, subject, body_text, body_html, status)
       values ($1,$2,$3,$4,$5,$6,'pending') on conflict (idempotency_key) do nothing`,
      [r.kind, r.idempotency_key, r.to_addr, r.subject, r.body_text, r.body_html],
    );
    return (await this.get(r.idempotency_key))!;
  },
  async claim(key, max) {
    const rows = await q<OutboxRow>(
      `update outbound_emails set attempts = attempts + 1, status = 'pending'
        where idempotency_key = $1 and attempts < $2
          and (status = 'failed' or (status = 'pending' and attempts = 0))
        returning ${COLS}`,
      [key, max],
    );
    return rows[0] ?? null;
  },
  async markSent(key, id, response) {
    await q(
      `update outbound_emails set status = 'sent', provider_message_id = $2, provider_response = $3, sent_at = now(), last_error = null
        where idempotency_key = $1`,
      [key, id, response],
    );
  },
  async markFailed(key, error) {
    await q("update outbound_emails set status = 'failed', last_error = $2 where idempotency_key = $1", [key, error]);
  },
  async get(key) {
    const rows = await q<OutboxRow>(`select ${COLS} from outbound_emails where idempotency_key = $1`, [key]);
    return rows[0] ?? null;
  },
};
