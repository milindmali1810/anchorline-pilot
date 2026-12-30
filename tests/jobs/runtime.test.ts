import { describe, expect, it, vi } from "vitest";
import {
  JobError,
  acquireLeaseSql,
  buildHeartbeat,
  decideLease,
  defaultTimeoutMs,
  isStale,
  isUsMarketHoursApprox,
  redact,
  releaseLeaseSql,
  restsAfterPilot,
  runJob,
  severityFor,
  type JobStore,
  type Lease,
} from "@/jobs/runtime";

/** In-memory JobStore whose lease logic is decideLease (the documented mirror of the SQL). */
function memoryStore(now = () => new Date()) {
  const leases = new Map<string, Lease>();
  const runs: { id: string; job: string; trigger: string; status: string; detail: Record<string, unknown> }[] = [];
  const incidents: { severity: string; kind: string; message: string }[] = [];
  const store: JobStore = {
    async acquireLease(job, holder, s) {
      const d = decideLease(leases.get(job) ?? null, holder, now(), s);
      if (d.acquired) leases.set(job, d.lease);
      return d.acquired;
    },
    async releaseLease(job, holder) {
      if (leases.get(job)?.holder === holder) leases.delete(job);
    },
    async startRun(job, trigger, status, detail) {
      const id = String(runs.length + 1);
      runs.push({ id, job, trigger, status, detail: { ...detail } });
      return id;
    },
    async finishRun(id, status, detail) {
      const r = runs.find((x) => x.id === id)!;
      r.status = status;
      Object.assign(r.detail, detail);
    },
    async recordIncident(i) {
      incidents.push(i);
    },
  };
  return { store, leases, runs, incidents };
}

describe("lease SQL", () => {
  it("acquires atomically and only takes over an expired lease (or our own)", () => {
    const { text, params } = acquireLeaseSql("tick", "h1", 150);
    expect(text).toMatch(/insert into job_leases/i);
    expect(text).toMatch(/on conflict \(job\) do update/i);
    expect(text).toMatch(/where job_leases\.expires_at < now\(\) or job_leases\.holder = excluded\.holder/i);
    expect(text).toMatch(/returning holder/i);
    expect(params).toEqual(["tick", "h1", 150]);
  });
  it("releases only when we still hold it", () => {
    const { text, params } = releaseLeaseSql("tick", "h1");
    expect(text).toMatch(/delete from job_leases where job = \$1 and holder = \$2/);
    expect(params).toEqual(["tick", "h1"]);
  });
});

describe("decideLease", () => {
  const now = new Date("2026-12-14T15:00:00Z");
  it("acquires when no lease exists", () => {
    const d = decideLease(null, "a", now, 150);
    expect(d.acquired).toBe(true);
    expect(d.lease.expiresAt.toISOString()).toBe("2026-12-14T15:02:30.000Z");
  });
  it("skips while another holder's lease is live", () => {
    const held = { holder: "b", expiresAt: new Date(now.getTime() + 1000) };
    expect(decideLease(held, "a", now, 150)).toEqual({ acquired: false, lease: held });
  });
  it("takes over an expired lease", () => {
    const expired = { holder: "b", expiresAt: new Date(now.getTime() - 1) };
    expect(decideLease(expired, "a", now, 150).acquired).toBe(true);
  });
  it("re-acquire by the same holder succeeds (retried statement is safe)", () => {
    const mine = { holder: "a", expiresAt: new Date(now.getTime() + 60_000) };
    expect(decideLease(mine, "a", now, 150).acquired).toBe(true);
  });
});

describe("runJob", () => {
  it("runs, records ok with the result, and releases the lease", async () => {
    const m = memoryStore();
    const out = await runJob("tick", "scheduler", async () => ({ n: 1 }), { leaseSeconds: 150, store: m.store });
    expect(out.status).toBe("ok");
    expect(out.result).toEqual({ n: 1 });
    expect(m.runs[0]).toMatchObject({ job: "tick", trigger: "scheduler", status: "ok" });
    expect(m.leases.size).toBe(0);
  });

  it("a duplicate trigger while the lease is held records 'skipped' and does not run", async () => {
    const m = memoryStore();
    let release!: () => void;
    const slow = runJob("tick", "scheduler", () => new Promise((r) => (release = () => r("done"))), {
      leaseSeconds: 150,
      store: m.store,
    });
    await vi.waitFor(() => expect(m.leases.size).toBe(1));
    const fn = vi.fn(async () => "should not run");
    const dup = await runJob("tick", "backup", fn, { leaseSeconds: 150, store: m.store });
    expect(dup.status).toBe("skipped");
    expect(fn).not.toHaveBeenCalled();
    expect(m.runs.find((r) => r.trigger === "backup")).toMatchObject({ status: "skipped", detail: { reason: "lease_held" } });
    release();
    expect((await slow).status).toBe("ok");
  });

  it("errors are recorded with a redacted message and raise an incident with the class severity", async () => {
    const m = memoryStore();
    const out = await runJob(
      "tick",
      "manual",
      async () => {
        throw new JobError("exposure breach on postgres://user:pw@host/db", "critical");
      },
      { leaseSeconds: 150, store: m.store },
    );
    expect(out.status).toBe("error");
    expect(out.error).not.toContain("pw");
    expect(m.runs[0]).toMatchObject({ status: "error", detail: { severity: "critical", errorClass: "JobError" } });
    expect(m.incidents).toHaveLength(1);
    expect(m.incidents[0]).toMatchObject({ severity: "critical", kind: "job_error:tick" });
    expect(m.leases.size).toBe(0);
  });

  it("times out, aborts the signal, and keeps the lease until it expires", async () => {
    const m = memoryStore();
    let aborted = false;
    const out = await runJob(
      "tick",
      "scheduler",
      (ctx) =>
        new Promise(() => {
          ctx.signal.addEventListener("abort", () => (aborted = true));
        }),
      { leaseSeconds: 2, timeoutMs: 20, store: m.store },
    );
    expect(out.status).toBe("error");
    expect(aborted).toBe(true);
    expect(m.incidents[0].severity).toBe("high");
    expect(m.leases.size).toBe(1); // not released: the handler may still be running
  });

  it("refuses a timeout that is not shorter than the lease", async () => {
    const m = memoryStore();
    await expect(
      runJob("tick", "manual", async () => 1, { leaseSeconds: 10, timeoutMs: 10_000, store: m.store }),
    ).rejects.toThrow(/shorter than the lease/);
  });

  it("default timeout stays below the function limit and 30 s inside the lease", () => {
    expect(defaultTimeoutMs(150)).toBe(120_000);
    expect(defaultTimeoutMs(600)).toBe(240_000);
  });
});

describe("errors", () => {
  it("severity: explicit JobError wins, plain errors are medium", () => {
    expect(severityFor(new JobError("x", "low"))).toBe("low");
    expect(severityFor(new Error("x"))).toBe("medium");
  });
  it("redact strips bearer tokens, URL credentials and secret env values", () => {
    const env = { CRON_SECRET: "supersecretvalue123", PATH: "/usr/bin/whatever" };
    const out = redact("Bearer abc.def failed for https://u:p@x.io and supersecretvalue123 in /usr/bin/whatever", env);
    expect(out).toBe("Bearer [redacted] failed for https://***@x.io and [redacted] in /usr/bin/whatever");
  });
});

describe("restsAfterPilot", () => {
  const minutes = (day: string) =>
    Array.from({ length: 60 }, (_, m) => m).filter(
      (m) => !restsAfterPilot(new Date(`${day}T16:${String(m).padStart(2, "0")}:30Z`), "scheduler"),
    );
  it("never rests before or during the pilot, including the whole last US day", () => {
    expect(minutes("2026-12-13")).toHaveLength(60);
    expect(minutes("2026-12-18")).toHaveLength(60);
    expect(restsAfterPilot(new Date("2026-12-19T04:59:00Z"), "scheduler")).toBe(false); // 23:59 ET on the 18th
  });
  it("afterwards works twice an hour, two minutes each time", () => {
    expect(minutes("2026-12-19")).toEqual([10, 11, 40, 41]);
    expect(restsAfterPilot(new Date("2026-12-30T16:20:00Z"), "backup")).toBe(true);
  });
  it("never blocks a manual run", () => {
    expect(restsAfterPilot(new Date("2026-12-30T16:20:00Z"), "manual")).toBe(false);
  });
});

describe("heartbeat", () => {
  const mon1500Et = new Date("2026-12-14T20:00:00Z"); // Mon 15:00 ET
  it("market hours approximation (ET, weekdays 09:30–16:00)", () => {
    expect(isUsMarketHoursApprox(mon1500Et)).toBe(true);
    expect(isUsMarketHoursApprox(new Date("2026-12-14T14:29:00Z"))).toBe(false); // 09:29 ET
    expect(isUsMarketHoursApprox(new Date("2026-12-14T21:00:00Z"))).toBe(false); // 16:00 ET
    expect(isUsMarketHoursApprox(new Date("2026-12-12T17:00:00Z"))).toBe(false); // Saturday
  });
  it("stale only during market hours and only after 5 min without an ok tick", () => {
    const at = (minAgo: number) => new Date(mon1500Et.getTime() - minAgo * 60_000).toISOString();
    expect(isStale(at(4), mon1500Et, true)).toBe(false);
    expect(isStale(at(6), mon1500Et, true)).toBe(true);
    expect(isStale(null, mon1500Et, true)).toBe(true);
    expect(isStale(at(600), mon1500Et, false)).toBe(false);
  });
  it("allows 40 min between ticks once the pilot is over", () => {
    const now = new Date("2026-12-30T16:00:00Z");
    expect(isStale("2026-12-30T15:25:00Z", now, true)).toBe(false);
    expect(isStale("2026-12-30T15:15:00Z", now, true)).toBe(true);
  });
  it("buildHeartbeat normalises timestamps and flags a stale tick", () => {
    const hb = buildHeartbeat(
      [
        { job: "tick", last_ok: new Date("2026-12-14T19:50:00Z"), last_run: "2026-12-14T19:59:00Z", last_status: "error" },
        { job: "report", last_ok: null, last_run: null, last_status: null },
      ],
      mon1500Et,
      true,
    );
    expect(hb.stale).toBe(true);
    expect(hb.jobs.tick).toEqual({
      lastOk: "2026-12-14T19:50:00.000Z",
      lastRun: "2026-12-14T19:59:00.000Z",
      lastStatus: "error",
    });
    expect(hb.jobs.report.lastOk).toBeNull();
  });
});
