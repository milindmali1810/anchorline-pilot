// Data freshness for stale indicators (DESIGN.md §5 "System states"). Server-only.
import "server-only";
import { q } from "@/lib/db";
import { freshness, type FreshnessState } from "./calc";
import { fixturesPresent, iso, toIso } from "./common";

export interface JobStatus {
  job: string;
  status: "running" | "ok" | "skipped" | "error";
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  lastOkAt: string | null;
  errors24h: number;
  error: string | null; // job_runs.detail.error when present
  nextRunAt: string | null; // job_runs.detail.next_run_at when the scheduler records it
}

export interface Freshness {
  now: string;
  snapshotAt: string | null; // latest portfolio_snapshots.taken_at
  state: FreshnessState; // fresh | stale | closed (outside US hours) | none (no snapshot yet)
  ageMin: number | null;
  lastJobAt: string | null; // most recent job_runs.started_at across all jobs
  jobs: JobStatus[];
  failingJobs: number; // jobs whose latest run is 'error'
  fixtures: boolean;
}

/**
 * Freshness of the authoritative data.
 * Sources: portfolio_snapshots (latest taken_at), job_runs (latest run per job, last ok, errors in 24 h).
 * Rule: during US market hours a snapshot older than 15 minutes is stale; outside hours the last value stands.
 */
export async function dataFreshness(): Promise<Freshness> {
  const [snap, latest, agg, fixtures] = await Promise.all([
    q<{ at: string }>(`select ${iso("taken_at")} as at from portfolio_snapshots order by taken_at desc limit 1`),
    q<{
      job: string;
      status: JobStatus["status"];
      trigger: string;
      started_at: string;
      finished_at: string | null;
      detail: Record<string, unknown> | null;
    }>(
      `select distinct on (job) job, status, trigger, ${iso("started_at")} as started_at,
              ${iso("finished_at")} as finished_at, detail
         from job_runs order by job, started_at desc`,
    ),
    q<{ job: string; last_ok: string | null; errors_24h: number }>(
      `select job, ${iso("max(started_at) filter (where status = 'ok')")} as last_ok,
              (count(*) filter (where status = 'error' and started_at > now() - interval '24 hours'))::int as errors_24h
         from job_runs group by job`,
    ),
    fixturesPresent(),
  ]);
  const now = new Date();
  const snapshotAt = toIso(snap[0]?.at);
  const f = freshness(snapshotAt ? new Date(snapshotAt) : null, now);
  const aggBy = new Map(agg.map((a) => [a.job, a]));
  const jobs: JobStatus[] = latest.map((r) => {
    const started = toIso(r.started_at)!;
    const finished = toIso(r.finished_at);
    const detail = r.detail ?? {};
    const a = aggBy.get(r.job);
    return {
      job: r.job,
      status: r.status,
      trigger: r.trigger,
      startedAt: started,
      finishedAt: finished,
      durationMs: finished ? new Date(finished).getTime() - new Date(started).getTime() : null,
      lastOkAt: toIso(a?.last_ok),
      errors24h: Number(a?.errors_24h ?? 0),
      error: typeof detail.error === "string" ? detail.error : null,
      nextRunAt: toIso(detail.next_run_at),
    };
  });
  jobs.sort((x, y) => (x.status === "error" ? -1 : 0) - (y.status === "error" ? -1 : 0) || x.job.localeCompare(y.job));
  const lastJobAt = jobs.reduce<string | null>((m, j) => (!m || j.startedAt > m ? j.startedAt : m), null);
  return {
    now: now.toISOString(),
    snapshotAt,
    state: f.state,
    ageMin: f.ageMin,
    lastJobAt,
    jobs,
    failingJobs: jobs.filter((j) => j.status === "error").length,
    fixtures,
  };
}
