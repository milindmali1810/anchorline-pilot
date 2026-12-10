// Job-endpoint auth and query parsing (owner: SRE). Not a route file: route.ts may only export handlers.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Trigger } from "@/jobs/runtime";

export type AuthResult = "ok" | "missing" | "invalid" | "unconfigured";

const MIN_SECRET_LENGTH = 16;
const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/**
 * Checks `Authorization: Bearer <CRON_SECRET>`. cron-job.org, the GitHub backup and Vercel Schedules
 * path targets all send this same scheme (Vercel: per the vercel-schedules skill; see RUNBOOK).
 * Both sides are SHA-256 hashed first, so the comparison is constant-time and leaks no length.
 */
export function checkBearer(header: string | null, secret: string | undefined): AuthResult {
  if (!secret || secret.length < MIN_SECRET_LENGTH) return "unconfigured"; // fail closed
  if (!header) return "missing";
  const m = /^Bearer (.+)$/.exec(header.trim());
  if (!m) return "invalid";
  return timingSafeEqual(digest(m[1]), digest(secret)) ? "ok" : "invalid";
}

const TRIGGERS: readonly Trigger[] = ["scheduler", "backup", "manual"];

/**
 * `?trigger=` wins. Without it, Vercel's scheduler (user agent `vercel-cron/…`) counts as 'scheduler';
 * anything else is 'manual'. Returns null for an unrecognised value.
 */
export function parseTrigger(param: string | null, userAgent: string | null): Trigger | null {
  if (param !== null) return (TRIGGERS as readonly string[]).includes(param) ? (param as Trigger) : null;
  return userAgent?.toLowerCase().startsWith("vercel-cron") ? "scheduler" : "manual";
}
