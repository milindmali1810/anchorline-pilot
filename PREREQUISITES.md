# Prerequisite tracker

Live register of accounts, credentials and integrations. Status keys: READY · CAN CONFIGURE AUTOMATICALLY · HUMAN ACTION REQUIRED · BLOCKED · OPTIONAL.
Secrets never go in this file, the repo, or chat — only in `.env.local` (local) and the hosting provider's encrypted env settings.

Last updated: 2026-12-10 22:20 IST

| # | Prerequisite | Status | Evidence / notes | Owner |
|---|---|---|---|---|
| P1 | Assessment PDF | READY | Read in full (2 pages). | Director |
| P2 | GitHub account + `gh` auth | READY | `gh` logged in as `milindmali1810`, scopes `repo, gist, read:org`. | SRE |
| P3 | Local git repo + identity | READY | `git init -b main`; repo-local identity = GitHub noreply address. | SRE |
| P4 | GitHub remote repository | CAN CONFIGURE AUTOMATICALLY | Will create via `gh repo create` once you approve the architecture. Public (assessors need to open it). | SRE |
| P5 | Vercel account | READY | CLI logged in; team `milindmali1810s-projects`, plan **Hobby**. | SRE |
| P6 | Postgres database | READY | Neon project `anchorline-pilot` (us-east-1). Branch `main` = production, migrated: 21 tables, policy v1, 14 families. Branch `dev` = local dev/tests. URLs only in `.env.local`. | Backend |
| P7 | Reliable scheduler | CAN CONFIGURE AFTER DEPLOY | cron-job.org account created by owner (2026-12-10). Job (every 1 min → /api/jobs/tick) is created after the first deploy; GitHub Actions backup every 5 min. | You + SRE |
| P8 | Alpaca **paper** PILOT account + key pair | READY | PA3ES7FKR verified read-only and locked with owner OK (no shorting, margin 1). Keys on Vercel production; production tick verified in pilot mode 2026-12-11. | You + Backend |
| P9 | LLM API key (runtime) | READY | Owner chose Gemini (2026-12-11). GEMINI_API_KEY verified (model list + 2 live calls), set locally and on Vercel production. Models: gemini-3.5-flash-lite (assessment), gemini-3.8-flash (policy email). Key is provided by Mesa (free tier); its project limits are not visible to the owner. The system caps itself at 280 assessment calls a day, and any Google limit refusal is recorded as an ai_rate_limited incident with Google's message, which names the limit. | You + AI |
| P10 | System mailbox (send + read) | HUMAN ACTION REQUIRED | Provider decision pending security review. | You + Security |
| P11 | Safe test recipient for email | READY | Use the system mailbox itself / your own inbox; never squad_1 during dev without your OK. | Security |
| P12 | Runtime model + pricing | READY (VERIFIED via claude-api skill, cached 2026-11-03) | `claude-haiku-5-5` $0.10 in / $0.50 out per MTok (≤100K prompt). `claude-sonnet-5-5` $2 / $10. | AI |
| P13 | News sources | PARTLY VERIFIED | Live PR Newswire RSS and Nasdaq halts parsed in a real tick 2026-12-11. EDGAR needs MAIL_ADDRESS (contact User-Agent); Alpaca News needs keys. | AI |
| P14 | Separate DEV paper account for tests | READY | PA34O108E, verified separate from PILOT, locked (no shorting, margin 1). Read-only tick ran clean 2026-12-11. | You + Backend |
| P15 | Submission form (key pair + email) | BLOCKED (external) | Form not yet received from assessors. | You |
| P16 | Live URL + repo URL verification | NOT STARTED | After deploy. | Reviewer |

## Your action checklist (do these in any order; ~45 min total)
Put every secret into `D:\Mesa\AI End term 2\.env.local`. Copy `.env.example` to `.env.local` first. Don't paste secrets into chat. I'll copy them into Vercel's encrypted env settings from that file.

### H1 — Alpaca paper accounts (~10 min)
1. Go to https://alpaca.markets and sign up, choosing **paper trading only**. Do not fund or open a live account.
2. In the dashboard's account switcher, make sure you're on a **Paper** account. Create a second paper account, so you have two:
   - **ANCHORLINE-PILOT**: the account we submit for assessment.
   - **ANCHORLINE-DEV**: used only for my tests.
3. For each account, open *API Keys → Generate*. Copy the Key ID and Secret straight into `.env.local`:
   - PILOT keys go in `ALPACA_KEY_ID` / `ALPACA_SECRET_KEY`.
   - DEV keys go in `ALPACA_DEV_KEY_ID` / `ALPACA_DEV_SECRET_KEY`.
   - The secret is shown only once.
4. Put the PILOT account number (shown in the dashboard, e.g. `PA…`) into `ALPACA_EXPECTED_ACCOUNT_NUMBER`.

**Expected result:** both accounts show $100,000 of paper cash.

### H2 — ~~Anthropic API key~~ replaced by Gemini (done 2026-12-11)
1. Sign in to the Claude Console at https://console.anthropic.com. This is separate from your claude.ai subscription, which does not include API credits.
2. Go to *Billing* and add a small prepaid credit, e.g. **$5**. This step needs your payment approval. The pilot should cost cents to low dollars per day on Haiku 5.5. A hard budget cap is enforced in code.
3. Optional but recommended: in *Limits*, set a monthly spend limit.
4. Go to *API Keys → Create key* and name it `anchorline-runtime`. Paste it into `ANTHROPIC_API_KEY`.

### H3 — System mailbox (~15 min)
1. Create a **new** Google account for the system, e.g. `anchorline.pilot.<yourname>@gmail.com`. Use a new account rather than your personal or school one. Phone verification is yours to do.
2. Go to https://myaccount.google.com/security and turn on **2-Step Verification**.
3. Go to https://myaccount.google.com/apppasswords and create an app password named `anchorline`. Paste the 16 characters into `MAIL_APP_PASSWORD`, and put the address in `MAIL_ADDRESS`.
4. In `DEV_REPORT_TO`, put an inbox you read (e.g. your own Gmail). Dev reports go there, never to squad_1.
5. Tell me the system address in chat. It isn't secret, and it's needed for the submission.

### H4 — cron-job.org account — ✅ account created 2026-12-10 (job settings follow after deploy)
1. Sign up at https://cron-job.org (free) and verify your email.
2. Stop there. After the first deploy I will send the job settings to enter (URL, every 1 minute, Authorization header, failure notifications on). Don't create the job before the app is live.

### H5 — Later, at submission
Submit the PILOT key pair and the system email through the assessors' form when it arrives. I can't see or fill that form.
