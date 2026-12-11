# Anchorline Capital: news-driven paper-trading pilot

An autonomous system that reads market news, decides whether a news event justifies buying a US stock, and trades an **Alpaca paper account** ($100,000 of simulated money at real market prices). The pilot runs over the US sessions of **14–18 December 2026**, and every position is closed by **18 Dec 15:35 ET**.

**Core rule: AI proposes; deterministic code decides and executes.** The language model only reads news and returns a structured assessment. Scoring, risk checks, sizing, orders, stops and exits are plain code with fixed rules, and the model never calls the broker.

## Live system

| What | Where |
|---|---|
| Dashboard (Mr Anand, Karthik and the families, on one page) | https://anchorline-pilot-psi.vercel.app (opens directly, no sign-in; a nav bar jumps to Overview, Trades, Holdings, News & AI, Rules, Costs and Family) |
| Health check | https://anchorline-pilot-psi.vercel.app/api/health |
| System mailbox (sends reports, reads policy changes) | A dedicated Gmail account; the address is given to Mesa in the submission form |
| Daily report recipient and the only trusted policy sender | squad_1@pg27.mesaschool.co |

## How it works

A scheduler (cron-job.org, every minute; GitHub Actions as a backup) calls one authenticated endpoint, `/api/jobs/tick`. A database lease ensures only one tick runs at a time. Each tick runs these phases in order, and each one fails closed:

1. **Context:** confirm the broker account is the pinned paper account (identity, active, not blocked), and read the market clock and policy.
2. **Reconcile:** sync orders and fills from Alpaca, which is always the source of truth.
3. **Stops:** make sure every open position has a broker-side protective stop.
4. **Exits:** take profit, stop loss, time stops, holding deadlines and the final flatten.
5. **Snapshot:** record equity, cash and P&L.
6. **News:** ingest SEC EDGAR 8-K filings, PR Newswire, Alpaca news and Nasdaq trading halts; deduplicate.
7. **Entries:** prefilter → AI assessment → score → risk engine → sized limit order.
8. **Learning:** update source credibility from trade outcomes.
9. **Mail:** read the inbox and apply authenticated policy changes.
10. **Report:** send the daily report before the US open.

### Strategy and risk (deterministic)
- **Entry:**
  - The news item must name a specific stock.
  - The model's evidence quote must appear **word for word** in the source.
  - The price reaction must already be visible.
  - The six-factor score must reach **0.65**. When behind the 20-trade pace it may relax to a floor of 0.58, but the evidence and risk gates never relax.
- **Sizing and limits:**
  - Positions are 5–8% of equity, capped at 9% (derived from a 10% limit).
  - Long only, no margin, no shorting. The account is also locked this way at the broker.
  - Entries are whole-share limit orders within 09:35–15:00 ET.
- **Exits:** stop −3%, take profit +6%, hold at most 3 sessions, and all positions closed by 18 Dec 15:35 ET.
- **Kill switches:**
  - Daily loss −2%.
  - New entries halt at 95% of starting equity, and everything is closed at 92%.
  - A manual `entries_suspended` switch (see `RUNBOOK.md`).

### AI layer
- **Models:** Google Gemini. News assessment uses `gemini-3.5-flash-lite`; reading policy emails uses `gemini-3.8-flash`. Both are pinned model versions.
- **Untrusted input:** articles and emails are treated as untrusted data, wrapped as such in the prompt, and screened for prompt injection. The output is validated against a strict schema.
- **Limits:** a daily dollar budget and a cap of **280 assessment calls a day** (the key is on the free tier). The most credible, newest news is assessed first.
- **Cost:** the cost of every call is recorded from the API's own token counts.

### Email governance
Policy changes are accepted only from `squad_1@pg27.mesaschool.co`, and only if Gmail's DKIM check passes for that domain, the message is recent and it hasn't been processed before. Anything else is quarantined and logged. Nothing in an email is ever executed. Every change creates a new policy version and an acknowledgement email.

## Repository layout

| Path | Contents |
|---|---|
| `src/contracts/` | Shared types: policy, trading, intel |
| `src/broker/` | Alpaca REST client; refuses any non-paper host |
| `src/news/`, `src/intel/` | News ingestion, prefilter, AI assessment, usage and cost |
| `src/strategy/`, `src/risk/` | Scoring, sizing, exits; pre-trade risk engine |
| `src/execution/` | Order lifecycle, idempotent submission, reconciliation |
| `src/policy/`, `src/mail/` | Versioned policy, inbound email authentication, reports |
| `src/jobs/` | Tick orchestration, job runner (leases, heartbeat) |
| `src/app/` | Next.js dashboards, access links, job and health endpoints |
| `db/` | Postgres schema and seed |
| `scripts/` | Migrations, smoke test, DEV dry run, DEV order test, failure drills |

## Running it

Stack: Next.js 16, TypeScript, Neon Postgres, Vercel (region iad1), Node 22+.

```bash
cp .env.example .env.local   # fill in; never commit real values
npm ci
npm run db:migrate            # applies db/schema.sql + seed to DATABASE_URL (dev branch)
npm run dev                   # http://localhost:3000
npm run typecheck && npm test && npm run lint && npm run build
```

Useful scripts (all refuse to run against production or the PILOT account where that matters):

| Command | What it does |
|---|---|
| `npx tsx scripts/smoke.ts <url>` | Production smoke test (needs `CRON_SECRET`) |
| `npx tsx --env-file=.env.local scripts/dev-dry-run.ts --no-orders` | One full tick on DEV with order calls disabled |
| `npx tsx --env-file=.env.local scripts/dev-order-test.ts` | Real paper orders on the **DEV** account: buy → fill → stop → exit |
| `npx tsx --env-file=.env.local scripts/failure-drills.ts` | Injected failures, each of which must fail safe |
| `npx tsx --env-file=.env.local scripts/create-access-links.ts <url> [--prod]` | Create stakeholder access links (only hashes are stored) |

## Documents
- `REQUIREMENTS.md`: requirements traced to the assessment brief.
- `DECISIONS.md`: architecture and strategy decisions.
- `PREREQUISITES.md`: accounts and keys.
- `RUNBOOK.md`: operations, failure modes and emergency steps.
- `TEST_RESULTS.md`: evidence.
- `SUBMISSION.md`: submission checklist.

Fixture or illustrative data appears only in tests and in a clearly labelled dev seed. Production dashboards show real records only.
