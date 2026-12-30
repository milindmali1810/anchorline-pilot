// Job runtime (owner: SRE). Every trigger (scheduler, GitHub backup, manual) goes through runJob, which
// takes a Postgres lease so duplicate or overlapping triggers are harmless: the loser records 'skipped'.
import { randomUUID } from "node:crypto";
import { IMMUTABLE } from "@/contracts/policy";
import { q } from "@/lib/db";
import { ET, dateIn, hhmmIn } from "@/lib/time";

export type Trigger = "scheduler" | "backup" | "manual";
export type Severity = "critical" | "high" | "medium" | "low";

export interface JobContext {
  job: string;
  trigger: Trigger;
  runId: string;
  /** Aborted when the run times out. Handlers should stop before their next side effect. */
  signal: AbortSignal;
}

export interface RunOutcome {
  status: "ok" | "skipped" | "error";
  runId: string;
  durationMs: number;
  result?: unknown;
  error?: string;
}

/** Throw this from a handler to choose the incident severity (default for other errors: 'medium'). */
export class JobError extends Error {
  constructor(
    message: string,
    readonly severity: Severity = "high",
  ) {
    super(message);
    this.name = "JobError";
  }
}

export class JobTimeoutError extends Error {
  constructor(job: string, ms: number) {
    super(`${job} exceeded ${ms} ms`);
    this.name = "JobTimeoutError";
  }
}

export function severityFor(e: unknown): Severity {
  if (e instanceof JobError) return e.severity;
  if (e instanceof JobTimeoutError) return "high";
  return "medium";
}

// ---------- SQL (builders are pure so tests can check them without a database) ----------

export interface Query {
  text: string;
  params: unknown[];
}

/**
 * Atomic acquire: inserts the lease, or takes it over only if it has expired (or we already hold it,
 * which makes a retried statement after a lost response safe). Returns a row only when we hold it.
 */
export function acquireLeaseSql(job: string, holder: string, leaseSeconds: number): Query {
  return {
    text: `insert into job_leases (job, holder, expires_at)
           values ($1, $2, now() + make_interval(secs => $3))
           on conflict (job) do update
             set holder = excluded.holder, expires_at = excluded.expires_at
             where job_leases.expires_at < now() or job_leases.holder = excluded.holder
           returning holder, expires_at`,
    params: [job, holder, leaseSeconds],
  };
}

/** Release only if we still hold it; a lease that expired and was taken over is left alone. */
export function releaseLeaseSql(job: string, holder: string): Query {
  return { text: `delete from job_leases where job = $1 and holder = $2`, params: [job, holder] };
}

export interface Lease {
  holder: string;
  expiresAt: Date;
}

/** Pure mirror of acquireLeaseSql's semantics (the SQL is authoritative; this documents and tests it). */
export function decideLease(
  existing: Lease | null,
  holder: string,
  now: Date,
  leaseSeconds: number,
): { acquired: boolean; lease: Lease } {
  const free = !existing || existing.expiresAt.getTime() < now.getTime() || existing.holder === holder;
  if (!free) return { acquired: false, lease: existing };
  return { acquired: true, lease: { holder, expiresAt: new Date(now.getTime() + leaseSeconds * 1000) } };
}

// ---------- persistence port (DB in production, in-memory in tests) ----------

export interface JobStore {
  acquireLease(job: string, holder: string, leaseSeconds: number): Promise<boolean>;
  releaseLease(job: string, holder: string): Promise<void>;
  startRun(job: string, trigger: Trigger, status: "running" | "skipped", detail: object): Promise<string>;
  finishRun(runId: string, status: "ok" | "error", detail: object): Promise<void>;
  recordIncident(i: { severity: Severity; kind: string; message: string; detail: object }): Promise<void>;
}

export const dbJobStore: JobStore = {
  async acquireLease(job, holder, leaseSeconds) {
    const { text, params } = acquireLeaseSql(job, holder, leaseSeconds);
    const rows = await q<{ holder: string }>(text, params);
    return rows.length === 1 && rows[0].holder === holder;
  },
  async releaseLease(job, holder) {
    const { text, params } = releaseLeaseSql(job, holder);
    await q(text, params);
  },
  async startRun(job, trigger, status, detail) {
    const rows = await q<{ id: string | number }>(
      `insert into job_runs (job, trigger, status, detail, finished_at)
       values ($1, $2, $3::text, $4::jsonb, case when $3::text = 'skipped' then now() end)
       returning id`,
      [job, trigger, status, JSON.stringify(detail)],
    );
    return String(rows[0].id);
  },
  async finishRun(runId, status, detail) {
    await q(
      `update job_runs set status = $2, finished_at = now(), detail = coalesce(detail, '{}'::jsonb) || $3::jsonb
       where id = $1`,
      [runId, status, JSON.stringify(detail)],
    );
  },
  async recordIncident(i) {
    await q(`insert into incidents (severity, kind, message, detail) values ($1, $2, $3, $4::jsonb)`, [
      i.severity,
      i.kind,
      i.message,
      JSON.stringify(i.detail),
    ]);
  },
};

// ---------- runJob ----------

const SECRET_ENV = /SECRET|KEY|PASSWORD|TOKEN|DATABASE_URL/i;

/** Error text only, with credentials stripped: URL userinfo, bearer tokens, and any secret env value. */
export function redact(message: string, env: Record<string, string | undefined> = process.env): string {
  let out = message
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
  for (const [k, v] of Object.entries(env)) {
    if (v && v.length >= 8 && SECRET_ENV.test(k)) out = out.split(v).join("[redacted]");
  }
  return out.slice(0, 500);
}

const MAX_TIMEOUT_MS = 240_000; // below the route's maxDuration (300 s)

/** Timeout ends 30 s before the lease so a slow run is abandoned before anyone else can take over. */
export function defaultTimeoutMs(leaseSeconds: number): number {
  return Math.min(MAX_TIMEOUT_MS, (leaseSeconds - 30) * 1000);
}

function jsonSafe(v: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(v ?? null));
  } catch {
    return "[unserialisable result]";
  }
}

export interface RunJobOptions {
  leaseSeconds: number;
  timeoutMs?: number;
  store?: JobStore;
  holder?: string;
}

export async function runJob(
  name: string,
  trigger: Trigger,
  fn: (ctx: JobContext) => Promise<unknown>,
  opts: RunJobOptions,
): Promise<RunOutcome> {
  const store = opts.store ?? dbJobStore;
  const holder = opts.holder ?? randomUUID();
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs(opts.leaseSeconds);
  if (!(timeoutMs > 0 && timeoutMs < opts.leaseSeconds * 1000)) {
    throw new Error(`${name}: timeout (${timeoutMs} ms) must be positive and shorter than the lease`);
  }
  const t0 = Date.now();
  const elapsed = () => Date.now() - t0;

  if (!(await store.acquireLease(name, holder, opts.leaseSeconds))) {
    const runId = await store.startRun(name, trigger, "skipped", { reason: "lease_held" });
    return { status: "skipped", runId, durationMs: elapsed() };
  }

  let runId: string;
  try {
    runId = await store.startRun(name, trigger, "running", { holder });
  } catch (e) {
    await store.releaseLease(name, holder).catch(logFailure("release lease"));
    throw e;
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    const result = await Promise.race([
      fn({ job: name, trigger, runId, signal: controller.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new JobTimeoutError(name, timeoutMs));
        }, timeoutMs);
      }),
    ]);
    const safe = jsonSafe(result);
    await store.finishRun(runId, "ok", { result: safe, durationMs: elapsed() }).catch(logFailure("finish run"));
    return { status: "ok", runId, durationMs: elapsed(), result: safe };
  } catch (e) {
    const error = redact(e instanceof Error ? e.message : String(e));
    const errorClass = e instanceof Error ? e.name : typeof e;
    const severity = severityFor(e);
    await store
      .finishRun(runId, "error", { error, errorClass, severity, durationMs: elapsed() })
      .catch(logFailure("finish run"));
    await store
      .recordIncident({
        severity,
        kind: `job_error:${name}`,
        message: `${name} (${trigger}) failed: ${error}`,
        detail: { runId, trigger, errorClass },
      })
      .catch(logFailure("record incident"));
    return { status: "error", runId, durationMs: elapsed(), error };
  } finally {
    clearTimeout(timer);
    // After a timeout the handler may still be running (JS can't kill it), so keep the lease until it
    // expires (≥30 s) instead of letting the next tick overlap with it.
    if (!timedOut) await store.releaseLease(name, holder).catch(logFailure("release lease"));
  }
}

function logFailure(what: string) {
  return (e: unknown) => console.error(`[jobs] could not ${what}: ${redact(e instanceof Error ? e.message : String(e))}`);
}

// ---------- after the pilot ----------

const pilotOver = (now: Date) => dateIn(now, ET) > IMMUTABLE.pilotEndSession;

/**
 * After the pilot there is nothing to trade, and a tick every minute keeps the database awake all month
 * (about 186 CU-hours; the Neon free plan allows 100). So automatic ticks then work only at :10-:11 and
 * :40-:41. Two minutes, so one late or lost ping does not matter; not :00/:30, where pings often run late.
 */
export function restsAfterPilot(now: Date, trigger: Trigger): boolean {
  if (trigger === "manual" || !pilotOver(now)) return false;
  const m = now.getUTCMinutes() % 30;
  return m !== 10 && m !== 11;
}

// ---------- heartbeat ----------

export const STALE_AFTER_MS = 5 * 60_000;
export const STALE_AFTER_PILOT_MS = 40 * 60_000;

/**
 * Approximate US regular hours (Mon–Fri 09:30–16:00 ET) for MONITORING only — trading logic uses Alpaca's
 * clock/calendar. 14–18 Dec 2026 is a full NYSE week (DECISIONS D8), so the approximation is exact there.
 */
export function isUsMarketHoursApprox(now: Date): boolean {
  const weekday = new Date(`${dateIn(now, ET)}T12:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const t = hhmmIn(now, ET);
  return t >= "09:30" && t < "16:00";
}

/** Stale = during market hours, no successful tick within the last 5 minutes (40 after the pilot). */
export function isStale(lastOk: string | null, now: Date, marketHours: boolean): boolean {
  if (!marketHours) return false;
  if (!lastOk) return true;
  return now.getTime() - new Date(lastOk).getTime() > (pilotOver(now) ? STALE_AFTER_PILOT_MS : STALE_AFTER_MS);
}

export interface JobHeartbeat {
  lastOk: string | null;
  lastRun: string | null;
  lastStatus: string | null;
}

export interface Heartbeat {
  checkedAt: string;
  marketHours: boolean;
  stale: boolean; // about the 'tick' job
  jobs: Record<string, JobHeartbeat>;
}

export interface HeartbeatRow {
  job: string;
  last_ok: Date | string | null;
  last_run: Date | string | null;
  last_status: string | null;
}

const iso = (v: Date | string | null): string | null => (v == null ? null : new Date(v).toISOString());

export function buildHeartbeat(rows: HeartbeatRow[], now: Date, marketHours: boolean): Heartbeat {
  const jobs: Record<string, JobHeartbeat> = {};
  for (const r of rows) jobs[r.job] = { lastOk: iso(r.last_ok), lastRun: iso(r.last_run), lastStatus: r.last_status };
  return {
    checkedAt: now.toISOString(),
    marketHours,
    stale: isStale(jobs.tick?.lastOk ?? null, now, marketHours),
    jobs,
  };
}

export async function heartbeat(now = new Date(), marketHours = isUsMarketHoursApprox(now)): Promise<Heartbeat> {
  const rows = await q<HeartbeatRow>(
    `select j.job, j.last_ok, r.started_at as last_run, r.status as last_status
       from (select job, max(finished_at) filter (where status = 'ok') as last_ok
               from job_runs where started_at > now() - interval '7 days' group by job) j
       cross join lateral (select status, started_at from job_runs
                            where job = j.job order by started_at desc limit 1) r`,
  );
  return buildHeartbeat(rows, now, marketHours);
}
