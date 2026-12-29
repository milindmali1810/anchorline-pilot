// Governance view model: policy versions, inbound instructions, rule compliance per trade. Server-only.
import "server-only";
import { q } from "@/lib/db";
import { diffPolicy } from "./calc";
import { iso, toIso } from "./common";

export interface PolicyVersionVM {
  version: number;
  source: "default" | "email" | "system";
  reason: string;
  effectiveAt: string;
  createdAt: string;
  changes: string[]; // plain-language diff vs previous version
  params: Record<string, unknown>;
  firstDecisionAt: string | null; // first candidate scored under this version
  active: boolean;
}

export interface InboundEmailVM {
  id: string;
  from: string | null;
  subject: string | null;
  receivedAt: string;
  status: string;
  authenticated: boolean;
  authVerdict: string; // human summary of the auth jsonb
  decisionSummary: string | null;
  policyVersion: number | null;
  processedAt: string | null;
}

export interface ComplianceRowVM {
  positionId: string;
  symbol: string;
  openedAt: string | null;
  policyVersion: number;
  checks: number;
  failed: number;
  blocked: boolean;
}

export interface GovernanceVM {
  policies: PolicyVersionVM[];
  emails: InboundEmailVM[];
  compliance: ComplianceRowVM[];
}

function authVerdict(auth: unknown, authenticated: boolean): string {
  const o = (auth ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  for (const k of ["verdict", "dkim", "spf", "dmarc", "reason"]) {
    const v = o[k];
    if (typeof v === "string" || typeof v === "boolean") parts.push(`${k}: ${String(v)}`);
  }
  return parts.length ? parts.join(" · ") : authenticated ? "authenticated" : "not authenticated";
}

function decisionSummary(d: unknown): string | null {
  if (!d || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  for (const k of ["summary", "reason", "classification", "explanation"]) {
    if (typeof o[k] === "string" && o[k]) return o[k] as string;
  }
  return null;
}

/**
 * Governance.
 * - policies: policy_versions newest first, diffPolicy(prev.params, params) as "what changed",
 *   "applied from" = first candidates.scored_at with that policy_version. Active = highest effective version.
 * - emails: inbound_emails newest 50 with status, authentication verdict (auth jsonb) and decision summary.
 * - compliance: entry trade_intents per position: number of risk checks and how many failed.
 */
export async function getGovernance(): Promise<GovernanceVM> {
  const [policies, firsts, emails, compliance] = await Promise.all([
    q<{ version: number; params: Record<string, unknown>; source: PolicyVersionVM["source"]; reason: string; effective_at: string; created_at: string; is_active: boolean }>(
      `select version, params, source, reason, ${iso("effective_at")} as effective_at, ${iso("created_at")} as created_at,
              version = (select max(version) from policy_versions where effective_at <= now()) as is_active
         from policy_versions order by version asc`,
    ),
    q<{ policy_version: number; first_at: string }>(
      `select policy_version, ${iso("min(scored_at)")} as first_at from candidates group by policy_version`,
    ),
    q<{ id: string; from_addr: string | null; subject: string | null; received_at: string; status: string; authenticated: boolean; auth: unknown; decision: unknown; policy_version: number | null; processed_at: string | null }>(
      `select id::text, from_addr, subject, ${iso("received_at")} as received_at, status, authenticated, auth, decision,
              policy_version, ${iso("processed_at")} as processed_at
         from inbound_emails order by received_at desc limit 50`,
    ),
    q<{ position_id: string; symbol: string; opened_at: string | null; policy_version: number; checks: number; failed: number; blocked: boolean }>(
      `select p.id::text as position_id, p.symbol, ${iso("p.opened_at")} as opened_at, t.policy_version,
              coalesce(jsonb_array_length(t.risk_checks), 0)::int as checks,
              (select count(*)::int from jsonb_array_elements(t.risk_checks) c where (c->>'passed')::boolean is not true) as failed,
              not t.risk_passed as blocked
         from positions p
         join lateral (select * from trade_intents ti where ti.position_id = p.id and ti.purpose = 'entry'
                        order by ti.created_at asc limit 1) t on true
        order by p.opened_at desc nulls last limit 100`,
    ),
  ]);
  const firstBy = new Map(firsts.map((f) => [f.policy_version, toIso(f.first_at)]));
  const vms: PolicyVersionVM[] = policies.map((p, i) => ({
    version: p.version,
    source: p.source,
    reason: p.reason,
    effectiveAt: toIso(p.effective_at)!,
    createdAt: toIso(p.created_at)!,
    // Compare with the version it was built on: the latest earlier one that starts no later (D14).
    changes: diffPolicy(policies.slice(0, i).findLast((b) => b.effective_at <= p.effective_at)?.params ?? null, p.params),
    params: p.params,
    firstDecisionAt: firstBy.get(p.version) ?? null,
    active: Boolean(p.is_active),
  }));
  return {
    policies: vms.reverse(),
    emails: emails.map((e) => ({
      id: e.id,
      from: e.from_addr,
      subject: e.subject,
      receivedAt: toIso(e.received_at)!,
      status: e.status,
      authenticated: e.authenticated,
      authVerdict: authVerdict(e.auth, e.authenticated),
      decisionSummary: decisionSummary(e.decision),
      policyVersion: e.policy_version,
      processedAt: toIso(e.processed_at),
    })),
    compliance: compliance.map((c) => ({
      positionId: c.position_id,
      symbol: c.symbol,
      openedAt: toIso(c.opened_at),
      policyVersion: c.policy_version,
      checks: c.checks,
      failed: c.failed,
      blocked: c.blocked,
    })),
  };
}
