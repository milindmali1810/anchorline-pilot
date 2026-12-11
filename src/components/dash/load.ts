// Server-side loading helper: a failed query renders a clear "couldn't load" card instead of crashing
// the page or showing a made-up value.
import "server-only";
import { unstable_rethrow } from "next/navigation";

export type Loaded<T> = { ok: true; data: T } | { ok: false };

export async function load<T>(fn: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    unstable_rethrow(e);
    console.error("[dashboard query]", (e as Error).message);
    return { ok: false };
  }
}

/** Display number from a decimal string (charts only; never used for money arithmetic). */
export const num = (v: string | null | undefined): number => (v === null || v === undefined || v === "" ? 0 : Number(v));
