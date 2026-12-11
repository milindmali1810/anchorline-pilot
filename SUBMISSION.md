# Submission checklist

Deadline: **13 Dec 2026, end of day** (treated as IST midnight; submit earlier). Requirement IDs refer to `REQUIREMENTS.md`.

The form contents (access links, Alpaca key pair) are **never** committed to this repository. They are entered by the owner directly into the assessment form.

| # | Item | Requirement | Status | Owner |
|---|---|---|---|---|
| 1 | Live system link with its dashboard: submit the three personal access links (Karthik, Mr Anand, family) from the local, gitignored `ACCESS_LINKS.local.txt`. Each opens its dashboard directly. | R34, R40 | Links created and tested on production (303 → dashboard, 30-day session) | Owner pastes into form |
| 2 | GitHub repository link: `https://github.com/milindmali1810/anchorline-pilot`. It must open for the evaluators: make it public, or add them as collaborators. | R35, R40 | Repository is **private**; owner decision pending | Owner |
| 3 | Alpaca **paper** key pair of the PILOT account (PA3ES7FKR), via the form Mesa sends | R36 | Waiting for the form | Owner (Claude must not enter keys) |
| 4 | System email address: `whok44063@gmail.com` (sends reports, reads policy changes) | R37 | Sending and reading verified (test reports delivered; inbound read and quarantine verified) | Owner |
| 5 | Daily report to `squad_1@pg27.mesaschool.co` at 19:00 IST each evening through 18 Dec, plus the final report after the 18 Dec flat | R26–R29 | Owner approved on 11 Dec; production sending on. First report sent 11 Dec 20:24 IST (Gmail SMTP 250 OK) | Done |
| 6 | Policy changes accepted only from `squad_1@pg27.mesaschool.co` (DKIM-verified) | R30 | Authentication tested; unauthorised mail quarantined in drills | Done |
| 7 | Every link that opens anything (dashboard, repo, news links behind trades) resolves for outsiders | R40 | Dashboard links verified; news links checked at ingest | Recheck on 13 Dec |

## Before submitting (13 Dec)
- [ ] Production smoke test passes (`scripts/smoke.ts`).
- [ ] `/api/health` is ok and the last tick is under 2 minutes old.
- [x] Mail credentials are on production and the owner has approved reports to squad_1 (11 Dec).
- [ ] The repository opens from a logged-out browser.
- [ ] Each access link opens from a private browser window.
- [ ] PILOT account is flat with no orders, locked (no shorting, margin 1), $100,000.
