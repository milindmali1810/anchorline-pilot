// In-memory test doubles for the outbox and the inbound repo. FIXTURE CODE — no DB, no network.
import { vi } from "vitest";
import { DEFAULT_POLICY, type PolicyParams, type PolicyVersion } from "@/contracts/policy";
import type { InboundRecord, InboundRepo } from "@/mail/inbound";
import type { OutboxRow, OutboxStore, Transport } from "@/mail/smtp";

export function memoryOutbox(): OutboxStore & { rows: Map<string, OutboxRow> } {
  const rows = new Map<string, OutboxRow>();
  return {
    rows,
    async insertIfAbsent(r) {
      if (!rows.has(r.idempotency_key))
        rows.set(r.idempotency_key, { ...r, id: `id-${rows.size + 1}`, status: "pending", provider_message_id: null, attempts: 0, last_error: null });
      return { ...rows.get(r.idempotency_key)! };
    },
    async claim(key, max) {
      const r = rows.get(key);
      if (!r || r.attempts >= max || !(r.status === "failed" || (r.status === "pending" && r.attempts === 0))) return null;
      r.attempts++;
      r.status = "pending";
      return { ...r };
    },
    async markSent(key, id) {
      Object.assign(rows.get(key)!, { status: "sent", provider_message_id: id, last_error: null });
    },
    async markFailed(key, error) {
      Object.assign(rows.get(key)!, { status: "failed", last_error: error });
    },
    async get(key) {
      const r = rows.get(key);
      return r ? { ...r } : null;
    },
  };
}

export function fakeTransport(fail = 0) {
  let n = 0;
  const sendMail = vi.fn(async (m: Parameters<Transport["sendMail"]>[0]) => {
    if (n++ < fail) throw new Error("connect ETIMEDOUT smtp.gmail.com:465 password=hunter2");
    return { messageId: `<sent-${n}@gmail.com>`, response: "250 OK", to: m.to };
  });
  return { sendMail };
}

export function memoryInboundRepo(start: PolicyParams = DEFAULT_POLICY) {
  const records: InboundRecord[] = [];
  const incidents: { severity: string; kind: string; message: string }[] = [];
  const versions: PolicyVersion[] = [
    { version: 1, params: start, source: "default", reason: "default", effective_at: "2026-12-10T00:00:00.000Z" },
  ];
  const repo: InboundRepo = {
    async seen(id) {
      const r = records.find((x) => x.message_id === id);
      return r ? { uid: r.imap_uid } : undefined;
    },
    async record(rec, np) {
      if (records.some((x) => x.message_id === rec.message_id)) return { recorded: false, policyVersion: null };
      records.push(rec);
      if (!np) return { recorded: true, policyVersion: null };
      const v: PolicyVersion = { version: versions.length + 1, params: np.params, source: "email", reason: np.reason, effective_at: "2026-12-15T10:00:00.000Z" };
      versions.push(v);
      return { recorded: true, policyVersion: v };
    },
    async incident(severity, kind, message) {
      incidents.push({ severity, kind, message });
    },
  };
  return { repo, records, incidents, versions, current: async () => versions[versions.length - 1] };
}
