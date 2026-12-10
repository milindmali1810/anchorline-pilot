# Build plan

Now: 10 Dec 2026, ~23:00 IST. Deadline: **13 Dec EoD** (target: deployed and verified by 13 Dec 18:00 IST). Pilot: 14–18 Dec.

## Execution mode
- Native agent teams are experimental and not enabled, so I don't use them.
- I (the Director) own the shared contracts (`src/contracts/`, `db/schema.sql`) and do all integration.
- Specialists run as parallel subagents, each in its own git worktree, with exclusive ownership of the files listed below. I merge each branch after review.

## Milestones (critical path in bold)
| # | Milestone | Owner | Depends on | Target |
|---|---|---|---|---|
| M0 | **Scaffold Next.js app, contracts, DB schema, GitHub repo** | Director | approval | 11 Dec 02:00 |
| M1 | **Broker client + execution (order lifecycle, reconciliation, idempotency)** | Backend | M0 | 11 Dec 14:00 |
| M2 | **Risk engine + tests** | CRO | M0 | 11 Dec 14:00 |
| M3 | News ingest (EDGAR, Alpaca, PRN, halts) + LLM extraction + scoring | AI + Quant | M0 | 11 Dec 18:00 |
| M4 | Policy engine + email in/out + daily report | Security | M0 | 11 Dec 18:00 |
| M5 | Dashboards (3 roles), design system | Design + Frontend | M0 contracts | 12 Dec 12:00 |
| M6 | **Scheduler (pg_cron → job routes), leases, heartbeats, learning, costs** | SRE | M1–M4 | 12 Dec 12:00 |
| M7 | **Deploy, live integration on the DEV paper account, failure drills** | SRE + Director | M6, H1–H4 | 12 Dec 22:00 |
| M8 | Release gates 1–8, independent acceptance, submission pack | Reviewer | M7 | 13 Dec 18:00 |

## File ownership (no two writers on one path)
| Path | Owner |
|---|---|
| `src/contracts/**`, `db/**`, `src/lib/db.ts` | Director |
| `src/broker/**`, `src/execution/**` | Backend |
| `src/risk/**`, `src/strategy/**` | CRO + Quant |
| `src/news/**`, `src/intel/**`, `src/learning/**` | AI |
| `src/policy/**`, `src/mail/**`, `src/auth/**` | Security |
| `src/app/(dash)/**`, `src/components/**`, `src/styles/**` | Frontend (Design reviews) |
| `src/app/api/jobs/**`, `src/jobs/**`, `src/costs/**`, `.github/**`, `vercel.json` | SRE |
| `REQUIREMENTS.md`, `TEST_RESULTS.md`, `SUBMISSION.md` | Reviewer |

## Human actions
Listed in `PREREQUISITES.md` (H1–H5). Development continues against fixtures while these are pending. Fixtures live only in `tests/fixtures/` and never reach the production DB.
