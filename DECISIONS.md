# Architecture & key decisions

Status: **PROPOSED — awaiting owner approval** (2026-12-10). Facts tagged VERIFIED were checked against official vendor docs on 2026-12-10 by the specialist named; everything else is a decision or a documented assumption.

## D1 — Shape: one TypeScript modular monolith on Vercel
Next.js (App Router, TypeScript) serves the three dashboards **and** the job endpoints (`/api/jobs/*`). Internal modules, each owning its files: `broker/` (Alpaca REST), `news/` (ingest + dedupe), `intel/` (LLM event extraction), `strategy/` (scoring, sizing, exits), `risk/` (deterministic pre-trade gate), `execution/` (order lifecycle, reconciliation), `policy/` (versioned rules + email instructions), `mail/` (IMAP in, SMTP out, report builder), `learning/` (source credibility), `costs/`, `db/`.
*Why:* one repo, one deploy, one language, shared types between backend and UI. Python was considered; a split stack doubles hosting and contract surface for a 3-day build.

## D2 — Scheduling: Supabase `pg_cron` → `pg_net` → Vercel job route (primary), GitHub Actions (backup)
- Vercel Hobby cannot do it: legacy cron is once/day; Vercel Schedules on Hobby is ≥15 min with 15-min jitter. VERIFIED (SRE) vercel.com/docs/schedules/limits.
- Vercel Pro ($20/mo) would allow 1-min schedules. VERIFIED. Kept as the paid fallback.
- Supabase `pg_cron` supports schedules down to seconds; `pg_net` makes async HTTP calls. VERIFIED (SRE) supabase.com/docs/guides/cron.
- GitHub Actions schedules: min 5 min, can be delayed or dropped under load. VERIFIED. So they're only a backstop.
- Each tick is **idempotent and lease-locked** in Postgres. Duplicate triggers are harmless, and a missed tick is caught by the next one.
- Function limit: 300 s per invocation on Hobby (Fluid compute). VERIFIED. The job route returns 202 immediately and runs the work with `after()`.

## D3 — Database: Neon Postgres (owner decision, 2026-12-10). **APPROVED**
Supabase is out (owner's call), so D2's Supabase `pg_cron` option is dropped. The scheduler is re-decided in D2b.
- Project `anchorline-pilot` (`fancy-shape-07386455`), AWS us-east-1 (same region as Vercel `iad1`), Postgres 17, database `anchorline`, branch `main` = production.
- Development and tests use a separate Neon **branch**, never `main`.
- Free tier: compute suspends after 5 min idle; cold start "a few hundred ms". VERIFIED (SRE). The client uses a ≥10 s connect timeout plus retry.
- Maintenance window: Sunday 04:00–05:00 UTC, outside every pilot session.
- Driver: `@neondatabase/serverless` over the pooled endpoint.

## D2b — Scheduler without Supabase — **DECIDED: cron-job.org (owner, 2026-12-10)**
Neon has no built-in cron. Options:
1. **Vercel Pro ($20/mo):** Vercel Schedules every minute, 1-min jitter. One vendor, most reliable. VERIFIED (SRE).
2. **cron-job.org (free, new account):** per-minute HTTP pings to the job route, with failure emails. No SLA. VERIFIED (SRE).
3. **GitHub Actions only (free):** ≥5 min, may be delayed or dropped under load. VERIFIED. Too weak as the only trigger.
Chosen: option 2. cron-job.org calls `GET /api/jobs/tick?trigger=scheduler` every minute with a Bearer secret. The route answers 202 immediately and does the work after the response, so a short pinger timeout is harmless. Whether cron-job.org supports custom request headers on the free plan is ASSUMED and gets verified during setup; the fallback is a secret query parameter on a dedicated scheduler-only key. GitHub Actions stays as the backup trigger and every tick stays idempotent and lease-locked.

## D4 — Email: dedicated Gmail account, app password, IMAP + SMTP
- SMTP `smtp.gmail.com:465`, IMAP `imap.gmail.com:993`. App password needs 2-Step Verification. 500 sends/day. VERIFIED (Security).
- Sender verification uses the **first** `Authentication-Results` header written by `mx.google.com`. We require `dkim=pass` with `header.d=pg27.mesaschool.co` and an exact From of `squad_1@pg27.mesaschool.co`. We also reject replays: Message-ID must be unseen and Date within 48 h.
- pg27.mesaschool.co publishes a Google DKIM key. DMARC is `p=none`, so we enforce the rule ourselves. VERIFIED (Security, DNS lookup).
- Residual risk: the headers come from IMAP raw source. That they survive this is UNKNOWN until we test with one real message.
- A message that fails authentication is logged and quarantined, never applied. It gets no auto-reply, so we don't create a backscatter channel.

## D5 — Runtime AI: Anthropic API
- `claude-haiku-5-5` handles event extraction and classification. It runs on structured outputs and is given only the evidence IDs it may cite.
- `claude-sonnet-5-5` parses policy-change emails (low volume, security-sensitive).
- Pricing per MTok: Haiku 5.5 $0.10 in / $0.50 out (≤100K prompt); Sonnet 5.5 $2 / $10. VERIFIED via the claude-api skill's model table (cached 2026-11-03).
- Cost is metered from each response's `usage` and stored per call.
- The model choice follows the directive's "economical models for routine classification".

**Gemini switch (AI engineer, 2026-12-11).** The owner has a Gemini key and no Anthropic key. When `GEMINI_API_KEY` is set, both LLM uses go to Gemini through Google's official SDK `@google/genai` 3.9.0 (`models.generateContent`). Without it, the Anthropic path above runs unchanged. Every guard is the same on both paths:
- prompts, untrusted-data wrapping and zod re-validation;
- the verbatim evidence check, the candidate-symbol check and the injection regex plus model flag;
- the daily budget, and one assessment per (event, PROMPT_VERSION).
- **Models.** Pinned stable ids from the key's model list (no `*-latest` aliases, no previews):
  - **Event assessment: `gemini-3.5-flash-lite`.** The newest stable Flash-Lite. Thinking is set to `minimal`, which is its default and the level Google recommends for classification.
  - **Policy emails: `gemini-3.8-flash`.** Google calls it its most intelligent Flash model. Thinking is set to `medium`, its default; it does not support `minimal`.
  - `gemini-3.5-flash`, `gemini-2.5-flash` and `gemini-2.5-pro` are listed for the key, but none has a price on the pricing page, so we don't use them.
- **Prices.** Standard paid tier, per MTok. VERIFIED on 2026-12-11 at https://ai.google.dev/gemini-api/docs/pricing, which now redirects to aistudio.google.com/docs/pricing. Google labels the output price "including thinking tokens", so we bill `thoughtsTokenCount` as output.
  - `gemini-3.5-flash-lite`: $0.30 in, $2.50 out, $0.03 for cached input.
  - `gemini-3.8-flash`: $0.75 / $3.75 / $0.075 through 31 Dec 2026. From 1 Jan 2027 it is $1.50 / $7.50 / $0.15; the code applies this by call date.
  - Neither model lists prompt-size tiers.
- **Usage mapping.**
  - input = `promptTokenCount` − `cachedContentTokenCount`; the cached tokens are billed at the cache price. We assume the cached tokens are a subset of the prompt tokens, as the SDK docs say.
  - output = `candidatesTokenCount` + `thoughtsTokenCount`.
- **Structured output.** `responseJsonSchema` comes from `z.toJSONSchema`, reduced to the keywords the SDK documents. That drops `$schema` and `maxLength`; Google strips `maxLength` anyway. zod still enforces every bound afterwards.
- **Free tier.** If this key is on the free tier, Google's terms say free-tier prompts and responses are "Used to improve our products" (the pricing table says Yes for free, No for paid). Our prompts contain public news text and the assessors' policy emails. The tier of the key is UNKNOWN from the API.
  - On the free tier, the actual bill is $0, but `ai_usage` still records the paid-tier price. That makes the budget guard conservative.
  - Free-tier rate limits also apply. Google publishes per-model RPM/RPD only on the account's AI Studio rate-limit page, so the limits for this key are UNKNOWN. RPD resets at midnight Pacific.
  - A 429 is retried up to 3 attempts in total, with backoff capped at 10 s. After that the event is skipped for that tick.
- **Live check (`scripts/llm-smoke.ts`, 2026-12-11, FIXTURE article).**
  - Assessment: 684 in / 213 out = $0.0007377.
  - Policy email: 1,358 in / 2,196 out, including thinking = $0.0092535.
  - At about 1,000 assessments a day that is roughly $0.75–1.10. That is close to the $1 default `AI_DAILY_BUDGET_USD`, so set it explicitly (the example uses 3).

## D6 — Paper-only enforcement (immutable)
The broker client hard-codes the paper host and refuses to start if the base URL isn't it. At boot it checks the account ID against `ALPACA_EXPECTED_ACCOUNT_ID`. No email or policy can change either.

## D7 — News sources and initial credibility priors (AI specialist, 2026-12-10)
| Source | Role | Prior | Basis |
|---|---|---|---|
| SEC EDGAR 8-K Atom feed (`getcurrent&type=8-K&output=atom`) | Primary signal | high | Primary, legally mandated filings. Item numbers (2.02, 1.01, …) in the entry summary. CIK→ticker via `company_tickers.json`. VERIFIED. Fair access is ≤10 req/s with a declared User-Agent containing a contact email; we use the system mailbox address. |
| Alpaca News API | Primary signal (fast) | medium | Pending broker specialist verification |
| PR Newswire RSS | Secondary; needs corroboration | lower | Company-issued, possibly promotional. VERIFIED feeds exist; ticker presence UNKNOWN |
| Nasdaq Trade Halt RSS | Risk gate (veto), not a signal | n/a | Official exchange source, ≤1 query/min. VERIFIED |
| BLS / BEA calendars | Macro context only | n/a | In-window: PPI Tue 15 Dec 08:30 ET, import/export prices Thu 17 Dec 08:30 ET, BEA international transactions Fri 18 Dec 08:30 ET. No FOMC in the window. VERIFIED |
Wire releases are never counted as independent confirmation of the same company's own filing.

## D8 — Alpaca integration (Broker specialist, 2026-12-10)
- **Hosts:** trading is pinned to `https://paper-api.alpaca.markets`; data comes from `https://data.alpaca.markets`. Paper and live keys are not interchangeable. VERIFIED.
- **Client:** we call the REST API directly through a thin typed `fetch` client. We don't use `@alpacahq/alpaca-trade-api` (6.3.0, maintained). That keeps the host pin, idempotency and error handling under our control and adds no dependency. `@alpacahq/typescript-sdk` is archived and not used. VERIFIED.
- **Account safety configuration**, applied at setup through `PATCH /v2/account/configurations`, then re-checked on every boot:
  - `no_shorting=true`
  - `max_margin_multiplier="1"`
  - `fractional_trading=true`
  - Field names VERIFIED. The PATCH body shape is to be confirmed on first call.
- **Idempotency:** we compute `client_order_id` deterministically (≤128 chars), write it to the DB before submitting, and on timeout reconcile via `GET /v2/orders:by_client_order_id` before any retry. VERIFIED endpoints. What Alpaca does with a duplicate ID is UNKNOWN, so it gets tested on the dev account.
- **Orders:**
  - Long-only whole-share limit orders, TIF `day`.
  - Bracket orders are possible but not used: we manage exits in our own code, so one exit engine enforces the time and thesis rules.
  - Notional orders are market + `day` only, and are avoided.
- **Fills:** we read `GET /v2/account/activities/FILL` and the order's `filled_qty` / `filled_avg_price`. VERIFIED. Paper randomly partial-fills about 10% of eligible orders. VERIFIED. That's handled explicitly.
- **Market data:** the free plan gives real-time IEX only, 200 historical calls/min. VERIFIED. SIP data is usable only when ≥15 min old. Quotes are IEX, so spread checks are conservative and documented as IEX-based.
- **News API:** `GET /v1beta1/news` plus a websocket. Fields include `id`, `headline`, `created_at`, `updated_at`, `symbols`, `source`, `url`. VERIFIED.
  - ⚠ Without real-time entitlement the default `end` is now−15 min. Whether the free plan is delayed is UNKNOWN until tested with real keys. That's why EDGAR stays the primary fast source.
- **Calendar and clock:** `/v2/calendar` and `/v3/clock`. VERIFIED. 14–18 Dec 2026 is a full NYSE week with no holidays or early closes. VERIFIED (nyse.com).
- **Test isolation:** Alpaca lets you create several paper accounts, each starting at $100k. VERIFIED. You create **two**: a DEV account for integration tests and a PILOT account that is assessed. The PILOT account gets no orders before 14 Dec unless you approve.

## D9 — Strategy & risk (Quant + CRO, full spec in `docs/STRATEGY.md`), with Director amendments
Adopted as written:
- **Holding rule:** the entry session is day 1, so a position must be flat before 15:40 ET on day 3. This is the stricter reading.
- **Final day:** flat by 15:35 ET on 18 Dec.
- **Score:** six weighted factors, entry threshold 0.65. Hard gates: the evidence quote must appear verbatim in the retrieved source, and the price reaction must already be observed.
- **Sizing:** 5–8% of equity per position, 9% cap at entry (pending orders included), cash reserve ≥ 10%. Sizing uses cash, never buying power.
- **Kill switches:** −2% in a day blocks new entries for that day. Equity at 95% of start blocks entries; at 92% the system sells everything and halts.
- **Learned credibility:** bounded to [0.2, 0.9].
- **Trade pacing toward 20:** the threshold may relax to a floor of 0.58 when behind pace. Evidence and risk gates never relax.

Director amendments (integration constraints):
1. **Monitor cadence:** the spec says every 15 s, but the scheduler ticks once a minute (D2). The resting broker-side stop orders (−3%) cover the gaps between ticks. **Resolved: 60 s tick + broker-side stops.**
2. **Exit conflicts:** a resting stop order reserves the shares, so a market or limit sell for the same shares would be rejected. Every engine exit must cancel the stop, confirm the cancel, then sell. That sequence is implemented and tested in `execution/` as one routine.
3. **Data feed:** the liquidity filter (20-day average dollar volume) uses daily bars from the full consolidated feed, which are always ≥ 15 min old and therefore allowed on the free plan (D8). Market confirmation uses IEX real-time data. If either is unavailable, the check fails and no trade is placed.

## D10 — Design system (Product Design; full spec in `docs/DESIGN.md`)
- **Direction:** institutional, light-first, data-dense. No gradients, neon, glass or nested cards. A permanent "PAPER PORTFOLIO" label is always shown.
- **Type:** IBM Plex Sans / Mono with tabular numerals; Source Serif 4 for titles only.
- **Gain/loss colours:** `#00845f` / `#c2410c`. Validated colour-blind safe with the dataviz validator. Every value is also paired with a sign, an arrow and a word.
- **Stack:** Next.js + Tailwind + Recharts (lazy-loaded) + TanStack Table. Every chart has a table fallback.
- **Skills actually used:**
  - `ui-ux-pro-max`: search script run 12×.
  - `dataviz`: palette validator run.
  - `design-taste-frontend`: read; only its fintech-relevant rules adopted, since it targets marketing sites.
  - `design-consultation`: skimmed.

## D11 — Stakeholder access (server-enforced roles, links that always open)
- **Roles:** `karthik`, `owner`, `family:<id>`.
- **Access links:** each role has a long random access link (`/a/<token>`). Opening it sets a signed httpOnly session cookie and redirects to that role's view. Every API route checks the role on the server.
  - A family session can read only its own attribution.
  - Only the `karthik` role can read costs, policy, sources and the ledger internals.
- **Bare `/`:** shows a neutral page explaining access, so a bare URL still opens. The submitted links are the three access links.
- **Family allocation:** an equal 1/14 split, labelled ILLUSTRATIVE everywhere. It is configurable in the DB.
- **Data exposure:** nothing on any page is a secret, but the roles still keep the family view to its own share.

### D11 addendum — one open dashboard (2026-12-11, owner decision)
- The dashboard is **one page at `/` that opens without sign-in**, so the submitted link always works for every reader.
- Seven sections, one screen each, reached from a sticky nav bar: Overview (Mr Anand), Trades, Holdings, News & AI, Rules, Costs (Karthik) and Family (a picker for any of the 14 families).
- Each trade keeps its own page (`/karthik/trades/<id>`) with the full story.
- Old addresses redirect to the matching section (`/owner` → `/`, `/karthik/costs` → `/#costs`, `/family` → `/#family`, and so on). The access links from D11 still work and land on the same page.
- Nothing shown is a secret: email addresses other than the authorised policy sender are masked, and no keys or credentials ever reach the browser.

## Status
All specialist inputs received. This document is ready for owner approval.
- Strategy and risk parameters
- Design system

### D5 addendum — free-tier call cap (2026-12-11, owner decision)
The owner chose to stay on the Gemini free tier rather than enable billing or spread load over several keys (keys in one project share its quota, and rotating projects to get around limits risks breaking Google's terms). The system makes at most **280 assessment calls a day** (`AI_DAILY_CALL_CAP`, counted per Pacific day because that is when Google resets the daily limit), leaving headroom under the 300-a-day limit. Eligible news is ranked by source credibility, then newest first, so on busy days the lower-ranked items go unassessed. Policy-email interpretation runs on a different model and is not capped. The dollar budget (`AI_DAILY_BUDGET_USD`) still applies.

## D12 — Mid-pilot data fixes (2026-12-16, owner decision)
After two pilot sessions (14–15 Dec) the system had scored 432 candidates and traded none. The production records showed two data problems, not a strategy problem. Both are fixed without loosening any risk limit: position size, cash reserve, stops, holding period and the score threshold are unchanged.
- **IEX spread waiver.** Quotes come from the free IEX feed, which shows only IEX's own order book, so the spread it reports can be far wider than the real market's. ORCL ($3.4bn traded a day) showed 146 bps. Five candidates scored 0.58–0.75 and failed only the spread gate. For a stock whose 20-day average dollar volume (consolidated daily bars) is at least **$100M**, an IEX spread above 40 bps is now treated as a feed artefact, in both the score gate and the risk check. The ask must still be within 2% of the last trade, and the spread half of the liquidity factor still scores 0, so a waived spread earns no points. Smaller stocks keep the 40 bps limit.
- **AI call budget.** The 280 daily calls ran out by about 12:30 ET each day, leaving the last 2.5 hours of the entry window with no assessments.
  - Analyst-rating headlines took 151 of 560 calls and none reached the threshold (best 0.57). They are now ranked last and are skipped once half the day's calls are used.
  - Routine notices (financial calendars, buyback progress reports, general meetings and similar) took 26 calls: 20 came back not relevant and none scored above 0.46. The prefilter now skips them (`routine_notice`).
  - An event whose tickers Alpaca cannot trade on a US exchange is skipped before the model. If Alpaca itself is unavailable this check lets events through, and the risk engine re-checks tradability before any order.

## D13 — Last-day rule fixes from a replay of pilot data (2026-12-17, owner decision)
The owner asked why so few trades were taken and whether the rules were wrong. Every scored candidate from 14–17 Dec was replayed against real 1-minute consolidated bars (read-only; entry at the next bar open +0.05%, the pilot's exits). Samples are small, so only the two changes the evidence supports were made. Position size, cash reserve, stop, take-profit, trailing stop, holding period, failed-confirmation exit and the score threshold are unchanged.
- **Price liquid stocks from the last trade, not the IEX ask (bug).** D12 waived the wide IEX spread, but the limit price was still set from the IEX ask, and the risk check still required that ask within 2% of the last trade. On 17 Dec KMX (IEX ask 56.34, last trade 54.38, $118M a day) and CTAS were refused (`risk:quote_sane`) after passing every other check; replayed, KMX reached the +6% take-profit. For a stock whose wide spread is waived (20-day dollar volume at least $100M) and whose last trade lies inside the quote, the ask is now taken as the last trade: the limit is last × 1.003 and the IEX quote is kept in the candidate record. If the real ask is higher, the capped limit order just does not fill. Smaller stocks are unchanged.
- **Anti-chase limit 10% → 15%.** Ideas whose price had already beaten the market by more than 10% were refused. Of the two such pilot ideas with a passing score, JBL (+13.6% after a guidance raise) reached +6% and ALKS (+18.9%) also reached +6%. The limit is now 15%, so JBL-type moves qualify and ALKS-type moves are still refused; the -3% stop and the score are unchanged.
- **Considered and not changed:** lowering the score bar to 0.50 (7 extra ideas, net about -$90 on same-day exits), removing the 30-minute failed-confirmation exit (it cut QBTS and NDSN at -1.0% and -1.7%; without it both hit the -3% stop), accepting moves under +0.3% (flat same-day), and lowering the spread waiver to $20M a day (2 of 3 extra ideas hit the stop). Trades are still never forced to reach 20.

## D14 — Emailed rule changes wait for their start date (2026-12-29, after the pilot)
On 18 Dec the committee's email lowered the limit per stock to 5% "from the US trading session of Monday 21 December". The system applied it at once (policy v2, 06:56 ET on 18 Dec): the store supported a start date but nothing read one from the email. Effect: the CCL buy on 18 Dec was sized at 4% of the portfolio instead of about 5.7%. The pilot's records are left as they happened.
- The model now also returns `effective_date` (US/Eastern date, or null). Code decides what it means: a future date starts at 00:00 ET that day; no date, today or a past date starts immediately. A date that is not a real calendar date is never guessed: nothing is applied and the sender is asked.
- Policy versions are full snapshots, so a change made while another waits re-issues the waiting one on top of it, on its original date (`src/policy/schedule.ts`). If both set the same field, the newer email wins. A waiting change that no longer fits raises a high incident.
- The acknowledgement says "scheduled" and that nothing changes until the date. The daily report and the dashboard show the waiting version, and the report lists the change again on the day it starts.
- One email with different start dates for different changes is treated as ambiguous and answered with a question.

## D15 — The job rests after the pilot (2026-12-30)
On 29 Dec at about 18:15 UTC the live dashboard lost its database: the Neon free plan allows 100 CU-hours per project per month and the project had used 110. Neon suspends an idle database after 5 minutes, but the tick ran every minute, day and night, so it never slept. No data was lost; Neon reopens the project on 1 January (UTC) or on an upgrade.
- After the last pilot day (US/Eastern), automatic ticks work only at :10-:11 and :40-:41 each hour. Other pings are answered before any database call. Estimated use is about 45 CU-hours a month instead of about 186, plus dashboard visits.
- During the pilot dates nothing changes. Manual runs always work.
- Cost: a policy email sent after the pilot is answered within about half an hour instead of about two minutes. The health check allows 40 minutes between ticks after the pilot.
