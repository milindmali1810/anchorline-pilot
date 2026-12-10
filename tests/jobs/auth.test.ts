import { describe, expect, it } from "vitest";
import { checkBearer, parseTrigger } from "@/app/api/jobs/auth";
import { JOB_NAMES, getJob, isJobName, registerJob } from "@/jobs/registry";

const SECRET = "0123456789abcdef0123456789abcdef";

describe("checkBearer", () => {
  it("accepts the right secret", () => {
    expect(checkBearer(`Bearer ${SECRET}`, SECRET)).toBe("ok");
  });
  it("rejects a missing header", () => {
    expect(checkBearer(null, SECRET)).toBe("missing");
  });
  it("rejects a wrong secret, including prefixes and different lengths", () => {
    expect(checkBearer("Bearer nope", SECRET)).toBe("invalid");
    expect(checkBearer(`Bearer ${SECRET.slice(0, -1)}`, SECRET)).toBe("invalid");
    expect(checkBearer(`Bearer ${SECRET}x`, SECRET)).toBe("invalid");
  });
  it("rejects other schemes", () => {
    expect(checkBearer(`Basic ${SECRET}`, SECRET)).toBe("invalid");
    expect(checkBearer(SECRET, SECRET)).toBe("invalid");
  });
  it("fails closed when CRON_SECRET is unset or too short", () => {
    expect(checkBearer("Bearer ", undefined)).toBe("unconfigured");
    expect(checkBearer("Bearer short", "short")).toBe("unconfigured");
  });
});

describe("parseTrigger", () => {
  it("uses an explicit, valid ?trigger=", () => {
    expect(parseTrigger("backup", null)).toBe("backup");
    expect(parseTrigger("scheduler", "curl/8")).toBe("scheduler");
  });
  it("rejects an unknown trigger value", () => {
    expect(parseTrigger("cron", null)).toBeNull();
  });
  it("defaults to scheduler for Vercel's cron user agent, else manual", () => {
    expect(parseTrigger(null, "vercel-cron/1.0")).toBe("scheduler");
    expect(parseTrigger(null, "Mozilla/5.0")).toBe("manual");
  });
});

describe("registry", () => {
  it("knows exactly the four job names", () => {
    expect(JOB_NAMES).toEqual(["tick", "report", "reconcile", "eod"]);
    expect(isJobName("tick")).toBe(true);
    expect(isJobName("drop_tables")).toBe(false);
  });
  it("registers the real tick (240 s lease), report and reconcile; eod stays unregistered", async () => {
    const { tickHandler, reportHandler, reconcileHandler } = await import("@/jobs/handlers");
    expect(getJob("tick")).toEqual({ handler: tickHandler, leaseSeconds: 240 });
    expect(getJob("report")?.handler).toBe(reportHandler);
    expect(getJob("reconcile")?.handler).toBe(reconcileHandler);
    expect(getJob("eod")).toBeUndefined();
    const real = async () => "real";
    registerJob("eod", real);
    expect(getJob("eod")?.handler).toBe(real);
  });
});
