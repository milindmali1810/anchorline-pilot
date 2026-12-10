// GET /api/health — public, no secrets (owner: SRE). 200 when healthy; 503 when the DB is unreachable or
// the tick is stale during market hours, so an external uptime monitor can alert on status alone.
import { connection } from "next/server";
import { heartbeat, type Heartbeat } from "@/jobs/runtime";
import { fmtEt, fmtIst } from "@/lib/time";

export async function GET() {
  await connection(); // request-time, never prerendered
  const now = new Date();
  let hb: Heartbeat | null = null;
  try {
    hb = await heartbeat(now);
  } catch {
    hb = null; // detail deliberately not exposed
  }
  const stale = hb?.stale ?? null;
  const status = !hb ? "degraded" : stale ? "stale" : "ok";
  const body = {
    status,
    db: hb ? "ok" : "error",
    lastTick: hb?.jobs.tick?.lastOk ?? null,
    lastReport: hb?.jobs.report?.lastOk ?? null,
    stale,
    marketHours: hb?.marketHours ?? null,
    now: { utc: now.toISOString(), et: fmtEt(now), ist: fmtIst(now) },
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? null,
  };
  return Response.json(body, { status: status === "ok" ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
