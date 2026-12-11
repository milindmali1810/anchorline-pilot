# Anchorline pilot — RUNBOOK (owner: SRE)

Pilot: US sessions 14–18 Dec 2026 (09:30–16:00 ET = 14:30–21:00 UTC = 20:00–02:30 IST). Paper only.

## How it runs unattended
- **Triggers** call `GET /api/jobs/<job>?trigger=…` with `Authorization: Bearer $CRON_SECRET`:
  - Primary, every minute: **cron-job.org** (`?trigger=scheduler`) — or Vercel Schedules if Pro is bought (below).
  - Backup, every 5 min, Mon–Fri 13:00–21:55 UTC: GitHub Actions `.github/workflows/backup-tick.yml` (`?trigger=backup`). Needs repo **variable** `APP_URL` and repo **secret** `CRON_SECRET`.
- The route answers **202** at once and runs the job in `after()` (best-effort). `?sync=1` waits and returns 200/500.
- `runJob` takes a Postgres lease (`job_leases`). A second trigger while the lease is live records `job_runs.status='skipped'` and does nothing. Every tick is idempotent, so duplicate or missed triggers are harmless: the next minute catches up.
- Leases: tick/reconcile 240 s (timeout 120 s), report/eod 270 s (timeout 240 s). Route `maxDuration` 300 s. On timeout the run is marked `error`, an incident is raised, the handler's `signal` is aborted, and the lease is **kept** until it expires so a zombie run can't overlap the next one.
- Every error writes `job_runs.detail.error` (redacted message only) and an `incidents` row (`kind = job_error:<job>`).
- **Health:** `GET /api/health` (public) → `status ok|stale|degraded`, `db`, `lastTick`, `lastReport`, `stale`, time in UTC/ET/IST, git sha. HTTP 503 when the DB is down or no ok tick for > 5 min during market hours. Point an uptime monitor (cron-job.org can do this) at it.
- **Smoke after each deploy:** `CRON_SECRET=… npx tsx scripts/smoke.ts https://<deployment>` (runs one real, lease-locked tick).

### cron-job.org setup (free option, D2b-2)
Job per endpoint, method GET, header `Authorization: Bearer <CRON_SECRET>`, timeout 30 s, "notify on failure" on.
- tick: every minute, Mon–Fri, 14:00–21:59 UTC → `https://<app>/api/jobs/tick?trigger=scheduler`
- report / reconcile / eod: once the Director registers them, at the times they specify, with `?trigger=scheduler`.

### Vercel Schedules (only if Pro is bought, D2b-1)
Hobby schedules are ≥15 min with 15-min jitter, so none are configured (`vercel.json` holds only `regions: ["iad1"]`). On Pro, add to `vercel.json` (schema per the vercel-schedules skill; not verified against live docs):
```json
"schedules": {
  "tick": { "schedule": "* 14-21 * * 1-5", "path": "/api/jobs/tick?trigger=scheduler", "requestMethod": "GET", "jitter": 1 }
}
```
Path targets send `Authorization: Bearer $CRON_SECRET` (CRON_SECRET must be set in Vercel env; ≥16 chars). `requestMethod` defaults to POST — the route accepts both. TODO verify on first deploy: whether a query string is allowed in `path`; without it the run is recorded as `scheduler` only if the user agent starts with `vercel-cron`, otherwise `manual`. Keep cron-job.org off or on — duplicates are skipped by the lease. Keep the GitHub backup on either way.

## Failure modes
Format: **Detect** · **Safe behaviour** · **Recover** · **Retry limit** · **Verify**.

- **Backend crash / function timeout** · Detect: `job_runs` error rows, `incidents job_error:*`, health `stale` · Safe: lease expires (≤240 s), next tick re-runs; broker-side stops protect positions between ticks (D9) · Recover: read Vercel runtime logs, fix, redeploy, run smoke · Retry: automatic every minute; if 3 consecutive errors, investigate before trading continues · Verify: health 200, `lastTick` < 2 min old.
- **Scheduler miss (cron-job.org down/late)** · Detect: health `stale`, cron-job.org failure email, `job_runs` only show `trigger=backup` · Safe: GitHub backup ticks every ~5 min; stops rest at the broker · Recover: re-enable/repair the cron-job.org job, or trigger manually (`curl -H "Authorization: Bearer …" "$APP_URL/api/jobs/tick?trigger=manual&sync=1"`) · Retry: n/a · Verify: `trigger=scheduler` rows every minute again.
- **Neon suspend / outage** · Detect: health `db:error` (503), sync tick 500 · Safe: no lease → no job runs → no orders; the DB client retries 3× (cold start is a few hundred ms) · Recover: Neon console status; if the endpoint is suspended, any query wakes it · Retry: every tick; >10 min outage during market hours → consider manual flatten at the broker · Verify: health `db:ok`.
- **Alpaca timeout / 429 / outage** · Detect: tick errors mentioning the broker, `trade_intents.status='unknown'` · Safe: no retry of a submit without reconciling by `client_order_id` first (D8); entries pause · Recover: wait; the `reconcile` job/tick re-syncs orders and fills · Retry: at most once per tick; back off on 429 · Verify: `orders` mirror matches the Alpaca dashboard.
- **Anthropic outage / daily budget hit** · Detect: errors in intel, `ai_usage` sum vs `AI_DAILY_BUDGET_USD` · Safe: no new assessments → no new entries; exits and stops are deterministic and keep running · Recover: wait for the API or next budget day; never raise the budget without the owner · Retry: next tick · Verify: new `event_assessments` rows.
- **Gmail outage** · Detect: `outbound_emails.status='failed'`, `last_error` · Safe: trading unaffected; inbound policy changes simply aren't applied yet · Recover: rows stay idempotent per `idempotency_key`; resend on the next report run · Retry: ≤3 attempts per email · Verify: `status='sent'`.
- **Stale prices** · Detect: quote `at` older than allowed in the risk check · Safe: risk gate fails closed → no entry · Recover: check Alpaca data status / IEX feed · Retry: next tick · Verify: candidates resume scoring with fresh `market` snapshots.
- **Partial fills** · Detect: `orders.filled_qty < qty`, `fills.fill_type='partial_fill'` · Safe: position qty is taken from fills only; remainder of a day order expires at close · Recover: reconcile; resize the stop to the filled qty · Retry: n/a · Verify: `positions.qty` = Alpaca position qty.
- **Unexpected policy change** · Detect: new `policy_versions` row, `inbound_emails` status · Safe: only DKIM-verified mail from the authorised sender is applied, validated by the zod contract; immutable limits can't change (D4, policy.ts) · Recover: if wrong, insert a corrective `policy_versions` row (source `system`) · Retry: n/a · Verify: dashboard shows the expected version.
- **Exposure breach** · Detect: risk check / incident `critical` · Safe: no new entries; trim per `derivedLimits` · Recover: confirm trim filled · Retry: each tick · Verify: position ≤ cap in Alpaca.
- **Final-session failure (18 Dec, flat by 15:35 ET)** · Detect: open positions after 15:20 ET on 18 Dec, `eod` errors · Safe: tick enforces the deadline; stops remain · Recover: **manual flatten** (below) by 15:45 ET at the latest · Verify: Alpaca shows 0 positions and 0 open orders.

## Manual emergency steps (run in the Neon SQL editor on branch `main`)
1. **Stop new entries** (tick must honour this key):
   ```sql
   update system_state set value = '{"suspended": true, "reason": "manual halt"}', updated_at = now()
   where key = 'entries_suspended';
   ```
2. **Halt trading or flatten via policy** (new version; `flatten_now` sells everything at the next tick):
   ```sql
   insert into policy_versions (version, params, source, reason)
   select v.version + 1, v.params || '{"trading_halted": true, "flatten_now": true}'::jsonb, 'system', 'manual emergency flatten'
   from (select * from policy_versions order by version desc limit 1) v;
   ```
3. **If the app itself is down:** close all positions and cancel orders in the Alpaca **paper** dashboard (owner does this by hand). Then pause the triggers: disable the cron-job.org job and `gh workflow disable backup-tick`.
4. Record what happened: `insert into incidents (severity, kind, message) values ('critical', 'manual_intervention', '<what and why>');`
5. Undo: set `entries_suspended` back to `false` and insert a policy version with `trading_halted=false, flatten_now=false`; re-enable triggers; run smoke.

## Costs
`recordFixedCosts(day)` writes one `cost_entries` row per category; set `COST_VERCEL_PLAN=hobby|pro` (unset → hosting amount null, basis `unknown`). `dailyCosts(from, to)` groups AI usage by **IST date** and lists unknown categories explicitly; `knownTotalUsd` is a lower bound whenever `unknown` is non-empty.
