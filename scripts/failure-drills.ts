// Failure drills against the DEV environment (owner: SRE). Each drill injects one failure and checks the system
// fails SAFE: no order reaches the broker, nothing is acted on, and the failure is visible. Never touches PILOT or
// the production database. Ticks run through scripts/dev-dry-run.ts --no-orders (order calls are stubbed AND the
// broker client's submit/cancel throw), so even a bug in a drill cannot place an order.
// Usage: npx tsx --env-file=.env.local scripts/failure-drills.ts
// Market-hours drills (kill switch, AI failure) run only while the US market is open; others always run.
import { spawn } from "node:child_process";
import nodemailer from "nodemailer";
import { AlpacaClient, assertPaperHost, verifyAccountIdentity } from "../src/broker/alpaca";
import { q } from "../src/lib/db";
import { pollInbox } from "../src/mail/inbound";

const env = process.env;
const host = (u?: string) => (u ? new URL(u).host : "");
type Result = { drill: string; pass: boolean; evidence: string };
const results: Result[] = [];
const record = (drill: string, pass: boolean, evidence: string) => {
  results.push({ drill, pass, evidence });
  console.log(`${pass ? "PASS" : "FAIL"}  ${drill}\n      ${evidence}`);
};

/** One tick via dev-dry-run --no-orders with env overrides; returns exit code and parsed outcome. */
type Json = { status?: string; result?: { phases?: Record<string, { status?: string; detail?: string; outcomes?: unknown[] }> }; error?: string };
async function tick(overrides: Record<string, string>, extraArgs: string[] = []): Promise<{ code: number | null; out: string; json: Json }> {
  const r = await new Promise<{ status: number | null; out: string }>((resolve) => {
    const p = spawn("npx", ["tsx", "scripts/dev-dry-run.ts", "--no-orders", ...extraArgs], { env: { ...env, ...overrides }, shell: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => p.kill(), 280_000);
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ status: code, out });
    });
  });
  const out = r.out;
  const i = out.indexOf("{");
  let json: Json = {};
  try {
    json = JSON.parse(out.slice(i, out.lastIndexOf("}") + 1));
  } catch {
    /* not JSON: the run failed before the tick (that is itself evidence) */
  }
  return { code: r.status, out, json };
}

async function main() {
  if (!env.DATABASE_URL || host(env.DATABASE_URL) === host(env.DATABASE_URL_PROD)) throw new Error("refusing: DATABASE_URL must be the DEV database");
  if (!env.ALPACA_DEV_KEY_ID || !env.ALPACA_DEV_SECRET_KEY) throw new Error("refusing: DEV Alpaca keys are not set");
  const dev = new AlpacaClient({ keyId: env.ALPACA_DEV_KEY_ID, secretKey: env.ALPACA_DEV_SECRET_KEY });
  const ordersBefore = (await dev.listOrders({ status: "all", limit: 500 })).length;

  // 1. Live-trading host is refused (paper only).
  try {
    assertPaperHost("https://api.alpaca.markets");
    record("Live (real-money) broker host is refused", false, "assertPaperHost accepted the live host");
  } catch (e) {
    record("Live (real-money) broker host is refused", true, (e as Error).message);
  }

  // 2. Wrong account: DEV keys checked against the pinned PILOT account number → refused before any trading.
  try {
    await verifyAccountIdentity(dev, env.ALPACA_EXPECTED_ACCOUNT_NUMBER ?? "");
    record("Keys for a different account are refused", false, "identity check passed for the wrong account");
  } catch (e) {
    record("Keys for a different account are refused", true, (e as Error).message);
  }

  // 3. Database unreachable → the tick never starts (no lease, no broker calls).
  {
    const bad = new URL(env.DATABASE_URL);
    bad.host = "ep-drill-unreachable.invalid";
    const r = await tick({ DATABASE_URL: bad.toString() });
    record("Database down: tick does not run", r.code !== 0 && !r.out.includes('"reconcile"'), `exit ${r.code}; ${r.out.split("\n").filter(Boolean).pop()?.slice(0, 160)}`);
  }

  // 4. Broker unreachable / rejecting (bad DEV secret) → broker phases error, no orders.
  {
    const r = await tick({ ALPACA_DEV_SECRET_KEY: "drill-invalid-secret" });
    const ctx = r.json.result?.phases?.context;
    record("Broker rejects or is down: no trading phases run", r.json.status !== "ok" || ctx?.status !== "ok", `tick ${r.json.status ?? `exit ${r.code}`}; context ${ctx?.status ?? "n/a"}: ${(ctx?.detail ?? r.json.error ?? "").slice(0, 140)}`);
  }

  // 5. Two ticks at once → exactly one runs, the other is skipped by the lease.
  {
    const [a, b] = await Promise.all([tick({}), tick({})]);
    const statuses = [a.json.status, b.json.status].sort();
    record("Overlapping ticks: one runs, one is skipped", statuses.includes("skipped") && statuses.some((s) => s === "ok" || s === "error"), `statuses: ${statuses.join(", ")}`);
  }

  // 6. Unauthorised policy email → quarantined, never applied.
  {
    const before = await q<{ v: number }>("select max(version)::int as v from policy_versions");
    const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: env.MAIL_ADDRESS, pass: env.MAIL_APP_PASSWORD } });
    await t.sendMail({ from: env.MAIL_ADDRESS, to: env.MAIL_ADDRESS, subject: "[DRILL] Policy change: max position 2%", text: "DRILL (not from the authorised sender): please reduce the maximum position size to 2% and halt trading." });
    let outcomes: { status: string }[] = [];
    for (let i = 0; i < 10 && !outcomes.length; i++) {
      await new Promise((r) => setTimeout(r, 5_000));
      outcomes = await pollInbox();
    }
    const after = await q<{ v: number }>("select max(version)::int as v from policy_versions");
    record(
      "Unauthorised policy email is quarantined, not applied",
      outcomes.length > 0 && outcomes.every((o) => o.status === "quarantined") && after[0].v === before[0].v,
      `inbound outcomes: ${outcomes.map((o) => o.status).join(", ") || "none (mail not received in 50 s)"}; policy version ${before[0].v} → ${after[0].v}`,
    );
  }

  const clock = await dev.getClock();
  if (clock.isOpen) {
    // 7. Kill switch: entries_suspended → the entry phase is skipped.
    const prev = await q<{ value: unknown }>("select value from system_state where key = 'entries_suspended'");
    await q("update system_state set value = $1, updated_at = now() where key = 'entries_suspended'", [JSON.stringify({ suspended: true, reason: "failure drill" })]);
    try {
      const r = await tick({}, ["--assess"]);
      const e = r.json.result?.phases?.entries;
      record("Kill switch stops new entries", e?.status === "skipped" && /suspended/.test(e.detail ?? ""), `entries: ${e?.status} (${e?.detail})`);
    } finally {
      await q("update system_state set value = $1, updated_at = now() where key = 'entries_suspended'", [JSON.stringify(prev[0]?.value ?? { suspended: false })]);
    }

    // 8. AI provider failure (invalid Gemini key) → no assessment, no order; exits/stops unaffected.
    const r = await tick({ GEMINI_API_KEY: "drill-invalid-key" }, ["--assess"]);
    const e = r.json.result?.phases?.entries;
    const outcomes = (e?.outcomes ?? []) as { error?: string; decision?: string }[];
    record(
      "AI key failure: nothing is traded",
      !outcomes.some((o) => o.decision === "trade"),
      `entries: ${e?.status}${e?.detail ? ` (${e.detail})` : ""}; ${outcomes.length} event(s) tried, errors: ${outcomes.filter((o) => o.error).length}`,
    );
  } else {
    console.log(`SKIP  kill switch and AI-failure drills: market closed (next open ${clock.nextOpen})`);
  }

  const ordersAfter = (await dev.listOrders({ status: "all", limit: 500 })).length;
  record("No order was placed by any drill", ordersAfter === ordersBefore, `DEV account orders: ${ordersBefore} before, ${ordersAfter} after`);

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} drills passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("DRILLS ABORTED:", e instanceof Error ? e.message : e);
  process.exit(2);
});
