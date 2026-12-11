# Test results

Every entry here was observed by running the system; nothing is estimated. Times are 2026-12-11 unless stated. Fixture data appears only in automated tests and the labelled dev seed.

## 1. Automated tests
`npm test` (vitest): **466 passed, 0 failed** in 31 files. `npm run typecheck`, `npm run lint` and `npm run build` are clean, and the GitHub Actions `ci` workflow passed on every push (16 of 16 runs by 19:05 IST).

| Area | Files | Tests | What is covered |
|---|---|---|---|
| risk | 2 | 66 | 30 entry checks; exits allowed only through the risk-reducing checks; unknown purposes fail closed; kill switches |
| mail | 5 | 64 | DKIM/From/Date/Message-ID authentication, spoofs, replays, quarantine, report rendering, SMTP DEV redirect |
| jobs | 5 | 73 | Tick phase order, fail-closed gates, leases, heartbeat, AI limit incident |
| intel | 4 | 48 | Prefilter, structured output, verbatim evidence, wrong ticker, prompt injection, budget and the 280-call cap, Gemini cost |
| execution | 2 | 43 | Idempotent client order ids, uncertain submits, no duplicate orders, reconciliation, partial fills |
| strategy | 1 | 35 | Scoring, sizing, exits, pacing threshold |
| policy | 3 | 38 | Policy contract, immutable limits, email interpretation |
| queries | 2 | 27 | Dashboard queries, role-scoped data (a family sees only its own share) |
| broker | 1 | 24 | Paper-host pinning, account identity, safe config |
| news | 3 | 20 | Source parsers, dedupe |
| auth | 1 | 11 | Signed session cookies, role checks |
| learning | 1 | 10 | Source credibility updates |
| costs | 1 | 7 | Cost entries, unknowns stay unknown |

## 2. Production (https://anchorline-pilot-psi.vercel.app)
| Check | Result |
|---|---|
| Smoke test (`scripts/smoke.ts`) after every deploy | 5/5 pass: home 200, health 200 (db ok), tick without auth 401, unknown job 404, authenticated tick 200 ok |
| Tick in pilot mode | Connected to PILOT PA3ES7FKR (identity verified); reconcile ok; news fetched from Alpaca (250), PR Newswire, SEC EDGAR (7, then 3 filings), Nasdaq halts |
| Scheduler | cron-job.org calls the tick every minute; every run since 18:25 IST returned 202 in 0.3–1.8 s; `job_runs` rows with `trigger=scheduler` confirm arrival |
| Access links | Karthik, owner and family links each return 303 to their dashboard with a `Secure; HttpOnly; SameSite=lax` session cookie (30 days) |
| Email from production | Switched off until the owner approves reports to squad_1 (mail password not set on production) |

## 3. Broker accounts (Alpaca paper)
| Account | Verified |
|---|---|
| PILOT PA3ES7FKR | ACTIVE, $100,000 equity and cash, 0 positions, 0 orders. Locked with the owner's approval: `no_shorting=true`, `max_margin_multiplier=1`, multiplier 1 |
| DEV PA34O108E | Separate from PILOT; ACTIVE, $100,000; locked the same way. All test orders use this account |

## 4. AI (Gemini)
Live smoke (`scripts/llm-smoke.ts`, labelled fixture inputs, no database writes):
- **Assessment:** 684 input / 213 output tokens, $0.0007377. Accepted, with the evidence quote verified word for word.
- **Policy-email interpretation:** 1,358 / 2,196 tokens (thinking included), $0.0092535. Proposed the expected parameter changes.

## 5. Email
- **Sending:** test daily reports went from whok44063@gmail.com to the DEV address and were delivered to the Mesa inbox (Inbox, not Spam) at 18:39 and 19:05 IST. The sender's Sent Mail confirms each one.
- **Reading:** IMAP login works. On the first poll the inbox cursor was set to the mailbox end (uid 593), so the 420 existing emails were not ingested. The step is logged as incident `mail_cursor_baselined`.

## 6. Dashboards
Reviewed in a browser on the labelled dev fixtures:
- **Karthik views:** overview, trades, intelligence, governance, operations and cost.
- **Family view:** shows only its own illustrative 1/14 share. Opening Karthik's view with a family session shows "needs an access link" and no data.
- **Labelling:** the "FIXTURE DATA PRESENT" banner shows on every page backed by fixtures.
- **Bug found and fixed:** a Cache Components prerender error in the session check. Fixed with `await io()`, following the Next.js docs.

## 7. Failure drills
Pending (`scripts/failure-drills.ts`).

## 8. DEV order test
Pending (`scripts/dev-order-test.ts`, US market hours).
