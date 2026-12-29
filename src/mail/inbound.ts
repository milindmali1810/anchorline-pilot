// Inbound policy-email pipeline (owner: Security).
// dedupe (Message-ID) → sender auth → [unauthenticated: quarantine, no reply] → newest text only →
// LLM interpretation → deterministic evaluation → atomic record + policy version → acknowledgement.
import { createHash } from "node:crypto";
import { IMMUTABLE, type PolicyParams, type PolicyVersion } from "@/contracts/policy";
import { ET, dateIn, fmtEt, fmtIst } from "@/lib/time";
import { q, withTx } from "@/lib/db";
import { checkSenderAuth, type AuthCheckResult } from "./auth";
import { parseEmail } from "./content";
import { policyAckKey, sendEmail, type SendResult } from "./smtp";
import { fetchNewMessages, mailboxPosition } from "./imap";
import { evaluateChange, type ChangeEvaluation } from "@/policy/change";
import { interpretEmail, type Interpretation } from "@/policy/interpret";
import { carryForward, inForceAt, startTime, type PolicyDraft } from "@/policy/schedule";
import { createVersionTx, policyTimeline } from "@/policy/store";

export type InboundStatus = "quarantined" | "ignored" | "applied" | "rejected" | "clarification_requested" | "error";

export interface InboundRecord {
  message_id: string;
  imap_uid: number | null;
  from_addr: string | null;
  subject: string;
  sent_at: string | null;
  auth: AuthCheckResult;
  authenticated: boolean;
  body_text: string;
  status: InboundStatus;
  decision: unknown;
}

export interface InboundRepo {
  /** Returns the stored IMAP uid if this Message-ID was already processed, else undefined. */
  seen(messageId: string): Promise<{ uid: number | null } | undefined>;
  /** Insert the record and any new policy versions atomically; returns the first. recorded=false → lost a race to a duplicate. */
  record(rec: InboundRecord, newPolicies?: PolicyDraft[]): Promise<{ recorded: boolean; policyVersion: PolicyVersion | null }>;
  incident(severity: "critical" | "high" | "medium" | "low", kind: string, message: string, detail: unknown): Promise<void>;
}

export interface InboundDeps {
  now: () => Date;
  repo: InboundRepo;
  /** The policy in force plus any versions still waiting for their start date. */
  policyTimeline: () => Promise<PolicyVersion[]>;
  interpret: (i: { subject: string; body: string; current: PolicyParams }) => Promise<Interpretation>;
  send: typeof sendEmail;
}

export interface InboundOutcome {
  status: InboundStatus | "duplicate";
  messageId: string;
  reasons: string[];
  policyVersion: number | null;
  ack: SendResult | null;
}

export interface Decision {
  status: Exclude<InboundStatus, "quarantined" | "error">;
  evaluation: ChangeEvaluation | null;
}

/** Pure: map an interpretation to an outcome. Ambiguous → keep policy (safety flags excepted), ask. */
export function decide(current: PolicyParams, interp: Interpretation): Decision {
  if (!interp.isConditionChange) return { status: "ignored", evaluation: null };
  if (interp.ambiguous) {
    const safety: Record<string, unknown> = {};
    if (interp.proposed.trading_halted === true) safety.trading_halted = true;
    if (interp.proposed.flatten_now === true) safety.flatten_now = true;
    const evaluation = evaluateChange(current, safety, interp.outOfSchemaRequests);
    for (const k of Object.keys(interp.proposed)) {
      if (!(k in safety)) evaluation.rejected.push({ field: k, reason: "not applied: the request was ambiguous — awaiting clarification" });
    }
    return { status: "clarification_requested", evaluation };
  }
  const evaluation = evaluateChange(current, interp.proposed, interp.outOfSchemaRequests);
  return { status: evaluation.next ? "applied" : "rejected", evaluation };
}

const fmtVal = (v: unknown) => JSON.stringify(v);
const noUrls = (s: string) => s.replace(/\b(https?:\/\/|www\.)\S+/gi, "[link removed]").replace(/[\r\n]+/g, " ").trim();

/** Pure: the acknowledgement text sent to the authorised sender. */
export function composeAck(a: {
  subject: string;
  messageId: string;
  status: InboundStatus;
  before: PolicyVersion;
  after: PolicyVersion | null;
  evaluation: ChangeEvaluation | null;
  interp: Interpretation | null;
  error?: string;
  /** The change waits for its start date (D14). */
  scheduled?: boolean;
}): { subject: string; text: string } {
  const L: string[] = [];
  const label: Record<InboundStatus, string> = {
    applied: a.scheduled && a.after ? `policy v${a.after.version} scheduled from ${dateIn(new Date(a.after.effective_at), ET)}` : `policy updated to v${a.after?.version}`,
    rejected: "no change applied",
    clarification_requested: a.after ? `safety flags applied (v${a.after.version}); clarification needed` : "clarification needed — no change applied",
    ignored: "no condition change found",
    error: "could not be processed — no change applied",
    quarantined: "not processed",
  };
  const subj = `Re: ${a.subject || "(no subject)"} — ${label[a.status]}`.slice(0, 200);
  L.push(`Anchorline pilot — acknowledgement of your email "${a.subject || "(no subject)"}" (${a.messageId}).`, "");

  if (a.after && a.evaluation) {
    const eff = new Date(a.after.effective_at);
    L.push(
      a.scheduled
        ? `RESULT: policy version ${a.after.version} is scheduled. Nothing changes until its start date; v${a.before.version} applies until then.`
        : `RESULT: policy version ${a.after.version} is now active (was v${a.before.version}).`,
    );
    L.push(`Effective: ${eff.toISOString().replace(".000Z", "Z")} UTC · ${fmtEt(eff)} · ${fmtIst(eff)}. It applies to every decision after this time.`, "");
    L.push("Changed:");
    for (const [k, v] of Object.entries(a.evaluation.accepted)) {
      const cls = a.evaluation.classification[k as keyof PolicyParams] ?? "neutral";
      L.push(`- ${k}: ${fmtVal(a.before.params[k as keyof PolicyParams])} → ${fmtVal(v)} (${cls})`);
    }
    for (const adj of a.evaluation.adjustments) L.push(`  note: ${adj}`);
    if (Object.values(a.evaluation.classification).includes("tighten"))
      L.push("", "Open positions that no longer meet a tightened limit are trimmed or exited by the risk engine at the next decision ticks" + (a.scheduled ? " after the start date." : "."));
  } else if (a.status === "error") {
    L.push(`RESULT: your message could not be interpreted (${a.error ?? "processing error"}). The policy is unchanged (v${a.before.version}). Please resend the instruction.`);
  } else if (a.status === "ignored") {
    L.push(`RESULT: no change to the pilot's conditions was found, so nothing was changed (policy v${a.before.version}).`);
    L.push("Only condition changes sent from this address are actioned; your message is logged and noted in the daily report.");
  } else {
    L.push(`RESULT: no change applied. The policy remains v${a.before.version}.`);
  }

  if (a.status === "clarification_requested" && a.interp?.clarificationQuestion) {
    L.push("", `Clarification needed: ${noUrls(a.interp.clarificationQuestion).slice(0, 500)}`, "Please reply with the exact value(s); until then the current limits stay in force.");
  }
  const rejected = a.evaluation?.rejected ?? [];
  if (rejected.length) {
    L.push("", "Not applied:");
    for (const r of rejected.slice(0, 15)) L.push(`- ${noUrls(r.field).slice(0, 120)}: ${r.reason}`);
  }
  if (a.interp?.injectionSuspected) L.push("", "Note: the message contained text that looked like instructions to the system; it was treated as data and not followed.");
  L.push("", "This will also appear in the next daily report.", "— Anchorline pilot (automated message; replies from this address are actioned only for condition changes)");
  return { subject: subj, text: L.join("\n") };
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export async function processInbound(raw: Buffer | string, uid: number | null, deps: InboundDeps = defaultDeps()): Promise<InboundOutcome> {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8");
  const rawStr = buf.toString("latin1"); // header block is ASCII; latin1 never throws
  const now = deps.now();
  const pre = checkSenderAuth({ raw: rawStr, now });
  const messageId = pre.messageId ?? `<missing-${sha(buf).slice(0, 32)}@anchorline.invalid>`;

  // 1. Replay / re-delivery: never process a Message-ID twice.
  const prior = await deps.repo.seen(messageId);
  if (prior) {
    if (prior.uid !== uid)
      await deps.repo.incident("low", "email_replay", `Message-ID ${messageId} seen again (uid ${uid}); ignored`, { from: pre.from });
    return { status: "duplicate", messageId, reasons: ["Message-ID already processed (replay)"], policyVersion: null, ack: null };
  }

  // 2. Authentication (pure). Parse the body only to keep an audit copy; it is never acted on if unauthenticated.
  const auth = pre;
  const parsed = await parseEmail(buf);
  const base = {
    message_id: messageId,
    imap_uid: uid,
    from_addr: auth.from,
    subject: parsed.subject,
    sent_at: auth.sentAt,
    auth,
    authenticated: auth.authenticated,
    body_text: parsed.newText,
  };

  if (!auth.authenticated) {
    const r = await deps.repo.record({ ...base, status: "quarantined", decision: { reasons: auth.reasons, attachments_ignored: parsed.attachmentCount } });
    if (r.recorded)
      await deps.repo.incident(
        auth.claimsAuthorisedSender ? "medium" : "low",
        auth.claimsAuthorisedSender ? "email_spoof_suspected" : "email_unauthorised",
        `Quarantined email from ${auth.from ?? "unknown"}: ${auth.reasons[0] ?? "unauthenticated"}`,
        { messageId, reasons: auth.reasons },
      );
    return { status: r.recorded ? "quarantined" : "duplicate", messageId, reasons: auth.reasons, policyVersion: null, ack: null };
  }

  // 3. Authenticated: interpret the newest text only.
  const timeline = await deps.policyTimeline();
  const current = inForceAt(timeline, now);
  let before = current; // the policy the change is applied to: the one in force when it starts
  let start: Date | null = null; // null = immediately
  let interp: Interpretation | null = null;
  let decision: Decision;
  let errorText: string | undefined;
  if (!parsed.newText.trim()) {
    decision = { status: "ignored", evaluation: null };
  } else {
    try {
      interp = await deps.interpret({ subject: parsed.subject, body: parsed.newText, current: current.params });
      start = startTime(interp.effectiveDate, now);
      if (start) before = inForceAt(timeline, start);
      decision = decide(before.params, interp);
    } catch (e) {
      errorText = e instanceof Error ? e.message.slice(0, 200) : "interpretation failed";
      decision = { status: "ignored", evaluation: null }; // placeholder; status forced to error below
    }
  }
  const status: InboundStatus = errorText ? "error" : decision.status;
  const ev = decision.evaluation;
  const newPolicy: PolicyDraft | undefined =
    ev?.next && !errorText
      ? {
          params: ev.next,
          effective_at: start?.toISOString() ?? null,
          reason: `Email ${messageId} from ${IMMUTABLE.authorisedPolicySender}: ${Object.keys(ev.accepted).join(", ")}${interp?.summary ? ` — ${noUrls(interp.summary).slice(0, 300)}` : ""}`,
        }
      : undefined;
  const carried = newPolicy && ev ? carryForward(timeline, start ?? now, newPolicy.params, ev.accepted) : { drafts: [], dropped: [] };
  const r = await deps.repo.record(
    {
      ...base,
      status,
      decision: {
        error: errorText ?? null,
        attachments_ignored: parsed.attachmentCount,
        interpretation: interp,
        accepted: ev?.accepted ?? {},
        rejected: ev?.rejected ?? [],
        classification: ev?.classification ?? {},
        adjustments: ev?.adjustments ?? [],
        policy_version_before: before.version,
        effective_date: interp?.effectiveDate ?? null,
      },
    },
    newPolicy ? [newPolicy, ...carried.drafts] : [],
  );
  if (!r.recorded) return { status: "duplicate", messageId, reasons: ["processed concurrently"], policyVersion: null, ack: null };

  if (carried.dropped.length)
    await deps.repo.incident("high", "scheduled_policy_dropped", `Waiting policy change(s) v${carried.dropped.join(", v")} no longer fit after ${messageId} and will not start`, carried);

  // 4. Acknowledge to the authorised sender only (never to the From header of an unverified mail).
  const ack = composeAck({ subject: parsed.subject, messageId, status, before, after: r.policyVersion, evaluation: ev, interp, error: errorText, scheduled: start !== null });
  let sent: SendResult | null = null;
  try {
    sent = await deps.send({ kind: "policy_ack", idempotencyKey: policyAckKey(messageId), to: IMMUTABLE.authorisedPolicySender, subject: ack.subject, text: ack.text });
  } catch (e) {
    await deps.repo.incident("medium", "ack_send_failed", `Ack for ${messageId} not sent`, { error: e instanceof Error ? e.message : String(e) });
  }
  return { status, messageId, reasons: ev?.rejected.map((x) => `${x.field}: ${x.reason}`) ?? [], policyVersion: r.policyVersion?.version ?? null, ack: sent };
}

// ---------- SQL-backed defaults ----------

export const sqlInboundRepo: InboundRepo = {
  async seen(messageId) {
    const rows = await q<{ imap_uid: string | null }>("select imap_uid from inbound_emails where message_id = $1", [messageId]);
    return rows[0] ? { uid: rows[0].imap_uid === null ? null : Number(rows[0].imap_uid) } : undefined;
  },
  async record(rec, newPolicies = []) {
    return withTx(async (c) => {
      const ins = await c.query<{ id: string }>(
        `insert into inbound_emails (message_id, imap_uid, from_addr, subject, sent_at, auth, authenticated, body_text, status, decision, processed_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
         on conflict (message_id) do nothing returning id`,
        [rec.message_id, rec.imap_uid, rec.from_addr, rec.subject, rec.sent_at, JSON.stringify(rec.auth), rec.authenticated, rec.body_text, rec.status, JSON.stringify(rec.decision)],
      );
      const id = ins.rows[0]?.id;
      if (!id) return { recorded: false, policyVersion: null };
      let pv: PolicyVersion | null = null;
      for (const p of newPolicies) {
        const v = await createVersionTx(c, p.params, "email", p.reason, id, p.effective_at);
        pv ??= v;
      }
      if (!pv) return { recorded: true, policyVersion: null };
      await c.query("update inbound_emails set policy_version = $2 where id = $1", [id, pv.version]);
      return { recorded: true, policyVersion: pv };
    });
  },
  async incident(severity, kind, message, detail) {
    await q("insert into incidents (severity, kind, message, detail) values ($1,$2,$3,$4)", [severity, kind, message.slice(0, 500), JSON.stringify(detail ?? null)]);
  },
};

export function defaultDeps(): InboundDeps {
  return { now: () => new Date(), repo: sqlInboundRepo, policyTimeline, interpret: (i) => interpretEmail(i), send: sendEmail };
}

/** One poll: fetch new mail after the stored cursor and process each message in UID order. */
export async function pollInbox(deps: InboundDeps = defaultDeps()): Promise<InboundOutcome[]> {
  const rows = await q<{ value: { uidValidity: string; lastUid: number } }>("select value from system_state where key = 'mail_cursor'");
  const cursor = rows[0]?.value ?? { uidValidity: "", lastUid: 0 };
  // A fresh cursor starts at the end of the mailbox: mail already there (possibly unrelated, personal mail) is never
  // ingested, stored or shown. The same applies if UIDVALIDITY changes (UIDs were reset) — logged as an incident.
  if (!cursor.uidValidity) return baselineCursor(deps, "first poll");
  const fetched = await fetchNewMessages(cursor.lastUid);
  if (fetched.uidValidity !== cursor.uidValidity) return baselineCursor(deps, "UIDVALIDITY changed");
  let lastUid = cursor.lastUid;
  const out: InboundOutcome[] = [];
  for (const m of fetched.messages) {
    if (m.uid <= lastUid) continue;
    if (!m.source) {
      await deps.repo.incident("low", "email_oversized", `IMAP uid ${m.uid} skipped: ${m.size} bytes`, { uid: m.uid });
    } else {
      out.push(await processInbound(m.source, m.uid, deps)); // throws on infra failure → cursor not advanced
    }
    lastUid = m.uid;
    await saveCursor(fetched.uidValidity, lastUid);
  }
  return out;
}

async function saveCursor(uidValidity: string, lastUid: number): Promise<void> {
  await q(
    `insert into system_state (key, value, updated_at) values ('mail_cursor', $1, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [JSON.stringify({ uidValidity, lastUid })],
  );
}

async function baselineCursor(deps: InboundDeps, why: string): Promise<InboundOutcome[]> {
  const pos = await mailboxPosition();
  await saveCursor(pos.uidValidity, pos.lastUid);
  await deps.repo.incident("low", "mail_cursor_baselined", `Inbox cursor set to uid ${pos.lastUid} (${why}); ${pos.exists} earlier message(s) not ingested`, pos);
  return [];
}
