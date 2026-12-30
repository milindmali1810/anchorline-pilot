// POST|GET /api/jobs/:job?trigger=scheduler|backup|manual[&sync=1]   (owner: SRE)
// Auth: Authorization: Bearer ${CRON_SECRET}. Default: 202 at once, job runs in after() (best-effort;
// safe because every tick is idempotent and lease-locked, and the next minute re-runs). sync=1 waits.
import { after, connection, type NextRequest } from "next/server";
import { headers } from "next/headers";
import { getJob, isJobName } from "@/jobs/registry";
import { runJob, redact, restsAfterPilot } from "@/jobs/runtime";
import { checkBearer, parseTrigger } from "../auth";

// `export const dynamic` is not allowed with cacheComponents (Next 16); reading headers() and calling
// connection() keeps this handler request-time.
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number) => Response.json(body, { status, headers: NO_STORE });

async function handle(req: NextRequest, { params }: { params: Promise<{ job: string }> }) {
  await connection();
  const h = await headers();

  const auth = checkBearer(h.get("authorization"), process.env.CRON_SECRET);
  if (auth === "unconfigured") return json({ error: "auth_unconfigured" }, 503);
  if (auth !== "ok") return json({ error: "unauthorized" }, 401);

  const { job } = await params;
  if (!isJobName(job)) return json({ error: "unknown_job" }, 404);
  const spec = getJob(job);
  if (!spec) return json({ error: "job_not_registered", job }, 404);

  const trigger = parseTrigger(req.nextUrl.searchParams.get("trigger"), h.get("user-agent"));
  if (!trigger) return json({ error: "bad_trigger", allowed: ["scheduler", "backup", "manual"] }, 400);

  // Answered before any database call, so the database can sleep between working ticks.
  if (job === "tick" && restsAfterPilot(new Date(), trigger)) {
    return json({ accepted: false, job, trigger, resting: "pilot_over" }, 200);
  }

  const run = () => runJob(job, trigger, spec.handler, { leaseSeconds: spec.leaseSeconds });

  if (req.nextUrl.searchParams.get("sync") === "1") {
    try {
      const out = await run();
      return json({ job, trigger, ...out }, out.status === "error" ? 500 : 200);
    } catch (e) {
      // Lease/run bookkeeping failed (usually the database). The error text is redacted.
      return json({ job, trigger, status: "error", error: redact(e instanceof Error ? e.message : String(e)) }, 500);
    }
  }

  after(async () => {
    try {
      const out = await run();
      if (out.status === "error") console.error(`[jobs] ${job} (${trigger}) error: ${out.error}`);
    } catch (e) {
      console.error(`[jobs] ${job} (${trigger}) not run: ${redact(e instanceof Error ? e.message : String(e))}`);
    }
  });
  return json({ accepted: true, job, trigger }, 202);
}

export const GET = handle;
export const POST = handle;
