// Server-side access helpers for dashboard pages. Wraps src/auth/session.ts (Security-owned).
import "server-only";
import { cache } from "react";
import { unstable_rethrow } from "next/navigation";
import { AccessDenied, getSession, requireRole } from "@/auth/session";
import type { Role, Session } from "@/contracts/trading";
import { dataFreshness } from "@/queries/freshness";

/** requireRole, but returns null instead of throwing so the page can render "This view needs an access link".
 *  A misconfigured session secret also yields null (no data shown), logged server-side. */
export async function guard(...roles: Role[]): Promise<Session | null> {
  try {
    return await requireRole(...roles);
  } catch (e) {
    unstable_rethrow(e);
    if (!(e instanceof AccessDenied)) console.error("[guard] session check failed:", (e as Error).message);
    return null;
  }
}

/** Session without a role requirement (for the top-bar freshness indicator). */
export async function currentSession(): Promise<Session | null> {
  try {
    return await getSession();
  } catch (e) {
    unstable_rethrow(e);
    return null;
  }
}

export type Attempt<T> = { ok: true; data: T } | { ok: false; error: string };

/** Run a query; on failure keep rendering with a clear message instead of a crash or a fabricated value. */
export async function attempt<T>(fn: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    unstable_rethrow(e);
    console.error("[dashboard query]", (e as Error).message);
    return { ok: false, error: (e as Error).message };
  }
}

/** One freshness read per request, shared by the top bar and the page banners. */
export const freshnessOnce = cache(() => attempt(dataFreshness));
