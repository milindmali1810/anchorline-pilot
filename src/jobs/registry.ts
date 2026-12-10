// Job registry (owner: SRE). Maps job names to handlers. The Director wires the real orchestration by
// calling registerJob('tick', realTick) from a module this file (or the job route) imports.
import type { JobContext } from "./runtime";

export const JOB_NAMES = ["tick", "report", "reconcile", "eod"] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** A handler returns a small JSON-serialisable summary; it is stored in job_runs.detail.result. */
export type JobHandler = (ctx: JobContext) => Promise<unknown>;

export interface JobSpec {
  handler: JobHandler;
  /** Lease length. The runtime times the job out 30 s before the lease ends, so runs never overlap. */
  leaseSeconds: number;
}

/** tick runs every minute: a short lease means a crashed run blocks at most ~2 ticks. */
export const DEFAULT_LEASE_SECONDS: Record<JobName, number> = {
  tick: 150,
  reconcile: 150,
  report: 270,
  eod: 270,
};

const jobs = new Map<JobName, JobSpec>();

export function isJobName(s: string): s is JobName {
  return (JOB_NAMES as readonly string[]).includes(s);
}

export function registerJob(name: JobName, handler: JobHandler, leaseSeconds = DEFAULT_LEASE_SECONDS[name]): void {
  jobs.set(name, { handler, leaseSeconds });
}

export function getJob(name: JobName): JobSpec | undefined {
  return jobs.get(name);
}

// Placeholder until the Director registers the real tick. It does nothing and says so.
registerJob("tick", async () => ({ placeholder: true, note: "tick orchestration not wired yet" }));
