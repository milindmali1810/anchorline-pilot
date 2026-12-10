// Post-deploy smoke test (owner: SRE). Never prints the secret.
// Usage: CRON_SECRET=… npx tsx scripts/smoke.ts https://<deployment>
//    or: npx tsx --env-file=.env.local scripts/smoke.ts https://<deployment>   (secret must match the deployment's)
// Note: the authenticated check runs ONE real tick synchronously. Ticks are idempotent and lease-locked, so
// this is equivalent to one scheduler tick (it may report 'skipped' if a scheduled tick holds the lease).

interface Check {
  name: string;
  path: string;
  auth: boolean;
  expect: number[];
  validate?: (body: unknown) => string | null; // null = ok, else reason
}

const base = (process.argv[2] ?? process.env.SMOKE_URL ?? "").replace(/\/+$/, "");
const secret = process.env.CRON_SECRET;

const checks: Check[] = [
  { name: "home page", path: "/", auth: false, expect: [200] },
  {
    name: "health",
    path: "/api/health",
    auth: false,
    expect: [200],
    validate: (b) => {
      const o = b as { status?: string; db?: string };
      return o?.db === "ok" ? null : `db=${String(o?.db)} status=${String(o?.status)}`;
    },
  },
  { name: "tick without auth", path: "/api/jobs/tick", auth: false, expect: [401] },
  { name: "unknown job (auth)", path: "/api/jobs/does-not-exist", auth: true, expect: [404] },
  {
    name: "tick sync (auth)",
    path: "/api/jobs/tick?trigger=manual&sync=1",
    auth: true,
    expect: [200],
    validate: (b) => {
      const s = (b as { status?: string })?.status;
      return s === "ok" || s === "skipped" ? null : `run status=${String(s)}`;
    },
  },
];

async function run(c: Check) {
  const t0 = Date.now();
  try {
    const res = await fetch(base + c.path, {
      headers: c.auth ? { Authorization: `Bearer ${secret}` } : {},
      redirect: "manual",
      signal: AbortSignal.timeout(c.path.includes("sync=1") ? 290_000 : 30_000),
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON (e.g. the HTML home page) */
    }
    let note = c.expect.includes(res.status) ? (c.validate?.(body) ?? "") : `expected ${c.expect.join("|")}`;
    const pass = c.expect.includes(res.status) && note === "";
    if (pass && body && typeof body === "object" && "status" in body) note = `status=${String(body.status)}`;
    return { check: c.name, http: res.status, ms: Date.now() - t0, result: pass ? "PASS" : "FAIL", note };
  } catch (e) {
    return { check: c.name, http: 0, ms: Date.now() - t0, result: "FAIL", note: e instanceof Error ? e.message : String(e) };
  }
}

async function main() {
  if (!/^https?:\/\//.test(base)) {
    console.error("usage: npx tsx scripts/smoke.ts <https://deployment-url>");
    process.exit(2);
  }
  if (!secret) {
    console.error("CRON_SECRET is not set in the environment");
    process.exit(2);
  }
  console.log(`smoke: ${base}`);
  const rows = [];
  for (const c of checks) rows.push(await run(c)); // sequential: keeps the output ordered and load trivial
  console.table(rows);
  const failed = rows.filter((r) => r.result !== "PASS").length;
  console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
  process.exit(failed ? 1 : 0);
}

main();
