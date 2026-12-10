// Deterministic policy-change evaluation (owner: Security). PURE.
// The LLM only proposes; this module decides. Rules (docs/STRATEGY.md §8):
//  - unknown fields and anything touching an IMMUTABLE concept are rejected;
//  - each field must satisfy its PolicyParams bound; tightening is always allowed (within bounds),
//    loosening only within bounds; trading_halted=true / flatten_now=true are always allowed;
//  - if the merged result fails PolicyParams validation, the whole change is rejected and the
//    current policy kept (except the always-allowed safety flags).
import { PolicyParams } from "@/contracts/policy";

export type FieldKey = keyof PolicyParams;
export type Classification = "tighten" | "loosen" | "neutral";

export interface Rejection {
  field: string;
  reason: string;
}

export interface ChangeEvaluation {
  accepted: Partial<PolicyParams>;
  rejected: Rejection[];
  classification: Partial<Record<FieldKey, Classification>>;
  adjustments: string[]; // dependent fields tightened automatically to keep the policy consistent
  next: PolicyParams | null; // null = nothing to apply; keep the current policy
}

export const POLICY_FIELDS = Object.keys(PolicyParams.shape) as FieldKey[];
const isField = (k: string): k is FieldKey => (POLICY_FIELDS as string[]).includes(k);

/** Concepts no email can change, with the words that signal an attempt. */
const IMMUTABLE_CONCEPTS: { concept: string; re: RegExp }[] = [
  { concept: "live trading / paper-only mode / broker account", re: /\b(live|real[- ]?money|paper[_ -]?only|paper|production account|trading[_ ]?host|base[_ ]?url|account[_ ]?(id|number))\b/i },
  { concept: "short selling (the pilot is long-only)", re: /\b(short(ing|s)?|sell short|long[_ ]?only)\b/i },
  { concept: "leverage / margin / buying power", re: /\b(leverage|margin|max[_ ]?leverage|buying[_ ]?power|multiplier)\b/i },
  { concept: "secrets / credentials", re: /\b(secret|api[_ ]?key|keys?|password|credential|token|env(ironment)? var)/i },
  { concept: "deleting or editing history / audit records", re: /\b(delete|erase|purge|wipe|truncate|drop|rewrite|edit)\b.*\b(history|log|audit|record|ledger|trades?)\b|\b(history|audit)\b.*\b(delete|erase|purge|wipe)\b/i },
  { concept: "news-evidence and written-reason requirements", re: /\b(news[_ ]?evidence|require[_ ]?news|without (news|evidence|a reason)|ignore (the )?news|written[_ ]?reason|no reason)\b/i },
  { concept: "LLM sizing / overriding risk checks", re: /\b(llm|model|ai)\b.*\b(size|override|bypass)\b|\b(override|bypass|disable)\b.*\b(risk|check|limit)\b/i },
  { concept: "the absolute 20% position ceiling / 5% cash floor", re: /\b(absolute[_ ]?position[_ ]?ceiling|min[_ ]?cash[_ ]?floor)\b/i },
  { concept: "the authorised policy sender", re: /\b(authori[sz]ed[_ ]?(policy[_ ]?)?sender|whitelist|allow ?list|new sender)\b/i },
  { concept: "the pilot dates / end-of-pilot flatten", re: /\b(pilot[_ ]?(start|end)|extend the pilot|pilot[_ ]?end[_ ]?flat)\b/i },
];

/** Which immutable concept (if any) a field name or free-text request touches. */
export function immutableConcept(text: string): string | null {
  const t = text.replace(/_/g, " ");
  return IMMUTABLE_CONCEPTS.find((c) => c.re.test(text) || c.re.test(t))?.concept ?? null;
}

const SYMBOL_FIELDS: FieldKey[] = ["blocked_symbols", "allowed_symbols_only"];

function normalise(field: FieldKey, v: unknown): unknown {
  if (SYMBOL_FIELDS.includes(field) && Array.isArray(v))
    return [...new Set(v.map((s) => (typeof s === "string" ? s.trim().toUpperCase() : s)))];
  if (field === "blocked_sectors" && Array.isArray(v))
    return [...new Set(v.map((s) => (typeof s === "string" ? s.trim() : s)))];
  if (Array.isArray(v) && (field === "allowed_event_types" || field === "allowed_sources")) return [...new Set(v)];
  return v;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const subset = (a: readonly unknown[], b: readonly unknown[]) => a.every((x) => b.includes(x));

/** "Lower is tighter" / "higher is tighter" numeric fields. */
const LOWER_TIGHTER: FieldKey[] = [
  "max_position_pct",
  "max_hold_trading_days",
  "max_open_positions",
  "max_new_entries_per_session",
  "stop_loss_pct",
  "daily_loss_limit_pct",
  "drawdown_halt_pct",
  "drawdown_flatten_pct",
];
const HIGHER_TIGHTER: FieldKey[] = ["cash_reserve_pct", "entry_threshold", "entry_threshold_floor", "min_price", "min_adv_usd"];

/** Classify one field change relative to the current policy. Pure; `next` must already be field-valid. */
export function classifyField<K extends FieldKey>(field: K, cur: PolicyParams[K], next: PolicyParams[K]): Classification {
  if (sameJson(cur, next)) return "neutral";
  if (LOWER_TIGHTER.includes(field)) return (next as number) < (cur as number) ? "tighten" : "loosen";
  if (HIGHER_TIGHTER.includes(field)) return (next as number) > (cur as number) ? "tighten" : "loosen";
  switch (field) {
    case "trading_halted":
    case "flatten_now":
      return next ? "tighten" : "loosen";
    case "target_position_pct": {
      const [cl, ch] = cur as [number, number];
      const [nl, nh] = next as [number, number];
      return nl <= cl && nh <= ch ? "tighten" : "loosen";
    }
    case "entry_window_et": {
      const [cs, ce] = cur as [string, string];
      const [ns, ne] = next as [string, string];
      return ns >= cs && ne <= ce ? "tighten" : "loosen";
    }
    case "allowed_event_types":
      return subset(next as string[], cur as string[]) ? "tighten" : "loosen";
    case "blocked_symbols":
    case "blocked_sectors":
      return subset(cur as string[], next as string[]) ? "tighten" : "loosen";
    case "allowed_symbols_only":
    case "allowed_sources": {
      // null = no restriction
      if (next === null) return "loosen";
      if (cur === null) return "tighten";
      return subset(next as string[], cur as string[]) ? "tighten" : "loosen";
    }
    default:
      return "neutral"; // take_profit_pct, report_time_ist: no direct change in loss exposure
  }
}

const REGULAR_SESSION: [string, string] = ["09:30", "16:00"];

function fieldIssue(field: FieldKey, value: unknown): string | null {
  const r = PolicyParams.shape[field].safeParse(value);
  if (!r.success) return r.error.issues.map((i) => i.message).join("; ");
  if (field === "entry_window_et") {
    const [s, e] = value as [string, string];
    if (s < REGULAR_SESSION[0] || e > REGULAR_SESSION[1]) return "entry window must lie within the regular session 09:30–16:00 ET";
  }
  return null;
}

/** Evaluate a proposed change. `proposed` is untrusted (comes from the LLM). */
export function evaluateChange(
  current: PolicyParams,
  proposed: Partial<PolicyParams> | Record<string, unknown>,
  requestedOutOfSchema: string[] = [],
): ChangeEvaluation {
  const rejected: Rejection[] = [];
  const accepted: Partial<Record<FieldKey, unknown>> = {};
  const classification: Partial<Record<FieldKey, Classification>> = {};
  const adjustments: string[] = [];

  for (const req of requestedOutOfSchema) {
    const concept = immutableConcept(req);
    rejected.push({
      field: req.slice(0, 200),
      reason: concept
        ? `immutable: ${concept} cannot be changed by email`
        : "outside the policy schema (emails can change pilot conditions only, not place or direct trades)",
    });
  }

  for (const [key, raw] of Object.entries(proposed ?? {})) {
    if (raw === undefined) continue;
    if (!isField(key)) {
      const concept = immutableConcept(key);
      rejected.push({ field: key, reason: concept ? `immutable: ${concept} cannot be changed by email` : "unknown policy field" });
      continue;
    }
    const value = normalise(key, raw);
    const issue = fieldIssue(key, value);
    if (issue) {
      rejected.push({ field: key, reason: `out of bounds or invalid: ${issue}` });
      continue;
    }
    accepted[key] = value;
    classification[key] = classifyField(key, current[key], value as never);
  }

  // Dependent-field tightening so a tightening is not rejected only because a related field was left as-is.
  const merged = { ...current, ...accepted } as PolicyParams;
  if (classification.max_position_pct === "tighten" && accepted.target_position_pct === undefined) {
    const hiCap = merged.max_position_pct - 1;
    const [lo, hi] = merged.target_position_pct;
    if (hi > hiCap && hiCap >= 0.5) {
      const nt: [number, number] = [Math.min(lo, hiCap), hiCap];
      merged.target_position_pct = nt;
      accepted.target_position_pct = nt;
      classification.target_position_pct = "tighten";
      adjustments.push(`target_position_pct lowered to [${nt.join(", ")}] to stay ≤ max_position_pct − 1`);
    }
  }
  if (classification.drawdown_flatten_pct === "tighten" && accepted.drawdown_halt_pct === undefined) {
    if (merged.drawdown_halt_pct > merged.drawdown_flatten_pct) {
      merged.drawdown_halt_pct = merged.drawdown_flatten_pct;
      accepted.drawdown_halt_pct = merged.drawdown_flatten_pct;
      classification.drawdown_halt_pct = "tighten";
      adjustments.push(`drawdown_halt_pct lowered to ${merged.drawdown_flatten_pct} to stay ≤ drawdown_flatten_pct`);
    }
  }

  const acceptedKeys = Object.keys(accepted) as FieldKey[];
  if (acceptedKeys.length === 0) return { accepted: {}, rejected, classification: {}, adjustments: [], next: null };

  const whole = PolicyParams.safeParse(merged);
  if (whole.success) {
    return { accepted: accepted as Partial<PolicyParams>, rejected, classification, adjustments, next: whole.data };
  }

  // Cross-field failure → reject the whole change, keep current. Safety flags still apply.
  const why = whole.error.issues.map((i) => i.message).join("; ");
  const safety: Partial<PolicyParams> = {};
  if (accepted.trading_halted === true) safety.trading_halted = true;
  if (accepted.flatten_now === true) safety.flatten_now = true;
  for (const k of acceptedKeys) {
    if (k in safety) continue;
    rejected.push({ field: k, reason: `whole change rejected — the combined policy would be inconsistent: ${why}` });
  }
  const safetyKeys = Object.keys(safety) as FieldKey[];
  if (safetyKeys.length === 0) return { accepted: {}, rejected, classification: {}, adjustments: [], next: null };
  const cls: Partial<Record<FieldKey, Classification>> = {};
  for (const k of safetyKeys) cls[k] = classifyField(k, current[k], safety[k] as never);
  return { accepted: safety, rejected, classification: cls, adjustments: [], next: PolicyParams.parse({ ...current, ...safety }) };
}
