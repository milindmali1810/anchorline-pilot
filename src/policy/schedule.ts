// Start dates for emailed policy changes (D14, owner: Security). PURE.
// policy_versions rows are full snapshots and the highest version whose effective_at has passed is in force, so a
// change made while another is still waiting must re-issue the waiting one on top, or it would be silently lost.
import type { PolicyParams, PolicyVersion } from "@/contracts/policy";
import { ET, dateIn, zonedToUtc } from "@/lib/time";
import { evaluateChange } from "./change";

export interface PolicyDraft {
  params: PolicyParams;
  reason: string;
  /** ISO start time; null = immediately (the database's now()). */
  effective_at: string | null;
}

const at = (v: PolicyVersion) => Date.parse(v.effective_at);

/** Start of the requested US/Eastern date, or null (= immediately) when there is no date or it is not in the future. */
export function startTime(effectiveDate: string | null, now: Date): Date | null {
  return effectiveDate && effectiveDate > dateIn(now, ET) ? zonedToUtc(effectiveDate, "00:00", ET) : null;
}

/** The version in force at `when`: the highest one that has started by then. */
export function inForceAt(versions: PolicyVersion[], when: Date): PolicyVersion {
  return versions.filter((v) => at(v) <= when.getTime()).reduce((a, b) => (b.version > a.version ? b : a));
}

/**
 * Waiting changes that start after `start`, rebuilt on top of the new policy `next`. A field the new email sets
 * (`accepted`) wins over an older waiting change to that field. `dropped` lists versions that no longer fit.
 */
export function carryForward(
  versions: PolicyVersion[],
  start: Date,
  next: PolicyParams,
  accepted: Partial<PolicyParams>,
): { drafts: PolicyDraft[]; dropped: number[] } {
  const waiting = versions
    .filter((v) => at(v) > start.getTime() && !versions.some((w) => w.version > v.version && at(w) <= at(v)))
    .sort((a, b) => at(a) - at(b));
  const drafts: PolicyDraft[] = [];
  const dropped: number[] = [];
  let oldBase = inForceAt(versions, start).params;
  let base = next;
  for (const w of waiting) {
    const diff = Object.fromEntries(
      Object.entries(w.params).filter(([k, v]) => !(k in accepted) && JSON.stringify(v) !== JSON.stringify(oldBase[k as keyof PolicyParams])),
    );
    oldBase = w.params;
    if (!Object.keys(diff).length) continue;
    const ev = evaluateChange(base, diff);
    if (!ev.next || ev.rejected.length) {
      dropped.push(w.version);
      continue;
    }
    base = ev.next;
    drafts.push({ params: ev.next, reason: `Carried forward from v${w.version}: ${w.reason}`, effective_at: w.effective_at });
  }
  return { drafts, dropped };
}
