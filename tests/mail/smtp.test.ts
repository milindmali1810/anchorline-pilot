import { describe, expect, it } from "vitest";
import { dailyReportKey, finalReportKey, MAX_SEND_ATTEMPTS, policyAckKey, resolveRecipient, sendEmail, attemptSend } from "@/mail/smtp";
import { fakeTransport, memoryOutbox } from "./memory";

const DEV = { VERCEL_ENV: "preview", DEV_REPORT_TO: "owner.dev@example.com", MAIL_ADDRESS: "bot@example.com" };
const PROD = { VERCEL_ENV: "production", MAIL_ADDRESS: "bot@example.com" };
const report = { kind: "daily_report" as const, idempotencyKey: "daily_report:2026-12-15", to: "squad_1@pg27.mesaschool.co", subject: "Daily report", text: "body" };

describe("idempotency keys", () => {
  it("keys the daily report by IST date", () => {
    expect(dailyReportKey(new Date("2026-12-14T13:30:00Z"))).toBe("daily_report:2026-12-14"); // 19:00 IST
    expect(dailyReportKey(new Date("2026-12-14T19:00:00Z"))).toBe("daily_report:2026-12-15"); // 00:30 IST next day
    expect(finalReportKey()).toBe("final_report:2026-12-18");
    expect(policyAckKey("<a@b>")).toBe("policy_ack:<a@b>");
  });
});

describe("DEV recipient safety", () => {
  it("rewrites the recipient and prefixes [DEV] outside production", () => {
    expect(resolveRecipient("squad_1@pg27.mesaschool.co", "Daily report", DEV)).toEqual({ to: "owner.dev@example.com", subject: "[DEV] Daily report" });
  });
  it("leaves production alone", () => {
    expect(resolveRecipient("squad_1@pg27.mesaschool.co", "Daily report", PROD)).toEqual({ to: "squad_1@pg27.mesaschool.co", subject: "Daily report" });
  });
  it("refuses to send from dev without DEV_REPORT_TO, or with it set to the assessors", () => {
    expect(() => resolveRecipient("x@y.z", "s", { VERCEL_ENV: "development" })).toThrow(/DEV_REPORT_TO/);
    expect(() => resolveRecipient("x@y.z", "s", {})).toThrow(/DEV_REPORT_TO/);
    expect(() => resolveRecipient("x@y.z", "s", { DEV_REPORT_TO: "SQUAD_1@pg27.mesaschool.co" })).toThrow(/assessors/);
  });
  it("the transport only ever sees the dev address from a dev environment", async () => {
    const t = fakeTransport();
    await sendEmail(report, { store: memoryOutbox(), transport: t, env: DEV });
    expect(t.sendMail.mock.calls[0][0].to).toBe("owner.dev@example.com");
    expect(t.sendMail.mock.calls[0][0].subject).toBe("[DEV] Daily report");
  });
  it("a row stored by production is never re-sent from dev", async () => {
    const store = memoryOutbox();
    await sendEmail(report, { store, transport: fakeTransport(1), env: PROD }); // fails once → status failed
    const t = fakeTransport();
    const r = await attemptSend(report.idempotencyKey, { store, transport: t, env: DEV });
    expect(r.status).toBe("failed");
    expect(t.sendMail).not.toHaveBeenCalled();
  });
});

describe("outbox state machine", () => {
  it("sends once and never twice for the same idempotency key", async () => {
    const store = memoryOutbox();
    const t = fakeTransport();
    const a = await sendEmail(report, { store, transport: t, env: PROD });
    const b = await sendEmail({ ...report, text: "different body" }, { store, transport: t, env: PROD });
    expect(a.status).toBe("sent");
    expect(a.row.provider_message_id).toBe("<sent-1@gmail.com>");
    expect(b.status).toBe("already_sent");
    expect(t.sendMail).toHaveBeenCalledOnce();
  });

  it("records a failure (with secrets scrubbed) and succeeds on retry", async () => {
    const store = memoryOutbox();
    const t = fakeTransport(1);
    const a = await sendEmail(report, { store, transport: t, env: PROD });
    expect(a.status).toBe("failed");
    expect(a.row.attempts).toBe(1);
    expect(a.row.last_error).not.toContain("hunter2");
    const b = await sendEmail(report, { store, transport: t, env: PROD });
    expect(b.status).toBe("sent");
    expect(b.row.attempts).toBe(2);
  });

  it(`gives up after ${MAX_SEND_ATTEMPTS} attempts`, async () => {
    const store = memoryOutbox();
    const t = fakeTransport(100);
    let last;
    for (let i = 0; i < MAX_SEND_ATTEMPTS + 2; i++) last = await sendEmail(report, { store, transport: t, env: PROD });
    expect(last!.status).toBe("gave_up");
    expect(t.sendMail).toHaveBeenCalledTimes(MAX_SEND_ATTEMPTS);
  });

  it("does not re-send a row left in flight (pending with attempts ≥ 1)", async () => {
    const store = memoryOutbox();
    await store.insertIfAbsent({ kind: "daily_report", idempotency_key: "k", to_addr: "a@b.c", subject: "s", body_text: "t", body_html: null });
    await store.claim("k", 5); // simulate a crash after claiming
    const t = fakeTransport();
    const r = await attemptSend("k", { store, transport: t, env: PROD });
    expect(r.status).toBe("in_flight");
    expect(t.sendMail).not.toHaveBeenCalled();
  });
});
