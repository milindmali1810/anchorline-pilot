// Job registry (owner: SRE; handlers wired by the Director). Maps job names to handlers.
import type { JobContext } from "./runtime";
import { reconcileHandler, reportHandler, tickHandler } from "./handlers";

export const JOB_NAMES = ["tick", "report", "reconcile", "eod"] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** A handler returns a small JSON-serialisable summary; it is stored in job_runs.detail.result. */
export type JobHandler = (ctx: JobContext) => Promise<unknown>;

export interface JobSpec {
  handler: JobHandler;
  /** Lease length. The runtime times the job out 30 s before the lease ends, so runs never overlap. */
  leaseSeconds: number;
}

/** tick runs every minute; its 240 s lease (210 s timeout) fits a full tick, and a crashed run blocks ~4 ticks. */
export const DEFAULT_LEASE_SECONDS: Record<JobName, number> = {
  tick: 240,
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

registerJob("tick", tickHandler);
registerJob("report", reportHandler);
registerJob("reconcile", reconcileHandler);
