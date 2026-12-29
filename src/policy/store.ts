// Versioned policy store (owner: Security). policy_versions is append-only; the active policy is the
// highest version whose effective_at ≤ now. Every stored params blob is re-validated on read (fail closed).
import type { PoolClient } from "@neondatabase/serverless";
import { PolicyParams, type PolicyVersion } from "@/contracts/policy";
import { q, withTx } from "@/lib/db";

interface Row {
  version: number;
  params: unknown;
  source: PolicyVersion["source"];
  reason: string;
  effective_at: string | Date;
  source_email_id?: string | null;
}

const iso = (v: string | Date) => (v instanceof Date ? v : new Date(v)).toISOString();

export function rowToVersion(r: Row): PolicyVersion {
  const parsed = PolicyParams.safeParse(r.params);
  if (!parsed.success) throw new Error(`policy_versions v${r.version} failed validation — refusing to use it`);
  return { version: Number(r.version), params: parsed.data, source: r.source, reason: r.reason, effective_at: iso(r.effective_at) };
}

/** Active policy. Throws if none exists or the stored row is invalid — callers must then halt entries. */
export async function currentPolicy(): Promise<PolicyVersion> {
  const rows = await q<Row>(
    `select version, params, source, reason, effective_at from policy_versions
      where effective_at <= now() order by version desc limit 1`,
  );
  if (!rows[0]) throw new Error("no effective policy version (run db:migrate)");
  return rowToVersion(rows[0]);
}

/** Policy timeline: the version in force plus any still waiting for their start date. */
export async function policyTimeline(): Promise<PolicyVersion[]> {
  const current = await currentPolicy();
  const rows = await q<Row>("select version, params, source, reason, effective_at from policy_versions where effective_at > now() order by version");
  return [current, ...rows.map(rowToVersion)];
}

/** Insert the next version inside an existing transaction. Serialised by an advisory lock. */
export async function createVersionTx(
  c: PoolClient,
  params: PolicyParams,
  source: PolicyVersion["source"],
  reason: string,
  emailId?: string,
  effectiveAt: string | null = null, // null = now
): Promise<PolicyVersion> {
  const valid = PolicyParams.safeParse(params);
  if (!valid.success) throw new Error(`refusing to store invalid policy: ${valid.error.issues.map((i) => i.message).join("; ")}`);
  if (!reason.trim()) throw new Error("a policy version needs a reason");
  await c.query("select pg_advisory_xact_lock(hashtext('policy_versions'))");
  const { rows } = await c.query<{ next: number }>("select coalesce(max(version), 0) + 1 as next from policy_versions");
  const version = Number(rows[0].next);
  const ins = await c.query<Row>(
    `insert into policy_versions (version, params, source, source_email_id, reason, effective_at)
     values ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()))
     returning version, params, source, reason, effective_at`,
    [version, JSON.stringify(valid.data), source, emailId ?? null, reason.slice(0, 2000), effectiveAt],
  );
  return rowToVersion(ins.rows[0]);
}

/** Atomically create the next policy version (version = max + 1). */
export async function createVersion(
  params: PolicyParams,
  source: PolicyVersion["source"],
  reason: string,
  emailId?: string,
): Promise<PolicyVersion> {
  return withTx((c) => createVersionTx(c, params, source, reason, emailId));
}

export interface PolicyHistoryEntry extends PolicyVersion {
  source_email_id: string | null;
}

/** All versions, newest first. Invalid historical rows are surfaced, not hidden. */
export async function policyHistory(): Promise<PolicyHistoryEntry[]> {
  const rows = await q<Row>(
    "select version, params, source, reason, effective_at, source_email_id from policy_versions order by version desc",
  );
  return rows.map((r) => ({ ...rowToVersion(r), source_email_id: r.source_email_id ?? null }));
}
