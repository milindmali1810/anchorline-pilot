# Submission checklist

Deadline: **13 Dec 2026, end of day** (treated as IST midnight; submit earlier). Requirement IDs refer to `REQUIREMENTS.md`.

The form contents (Alpaca key pair, system mailbox address) are **never** committed to this repository. They are entered by the owner directly into the assessment form.

| # | Item | Requirement | Status | Owner |
|---|---|---|---|---|
| 1 | Live system link with its dashboard: `https://anchorline-pilot-psi.vercel.app`. One page for all three readers; it opens directly with no sign-in (owner decision, 11 Dec). The older personal access links still work and land on the same page. | R34, R40 | Deployed 11 Dec; recheck from a private window on 13 Dec | Owner pastes into form |
| 2 | GitHub repository link: `https://github.com/milindmali1810/anchorline-pilot` | R35, R40 | Public since 11 Dec (owner approved) after a full-history secret scan (gitleaks plus a value search: no secrets). Opens logged-out (HTTP 200) | Done |
| 3 | Alpaca **paper** key pair of the PILOT account (PA3ES7FKR), via the form Mesa sends | R36 | Waiting for the form | Owner (Claude must not enter keys) |
| 4 | System email address (sends reports, reads policy changes); given in the form, not in this repository | R37 | Sending and reading verified (test reports delivered; inbound read and quarantine verified) | Owner |
| 5 | Daily report to `squad_1@pg27.mesaschool.co` at 19:00 IST each evening through 18 Dec, plus the final report after the 18 Dec flat | R26–R29 | Owner approved on 11 Dec; production sending on. First report sent 11 Dec 20:24 IST (Gmail SMTP 250 OK) | Done |
| 6 | Policy changes accepted only from `squad_1@pg27.mesaschool.co` (DKIM-verified) | R30 | Authentication tested; unauthorised mail quarantined in drills | Done |
| 7 | Every link that opens anything (dashboard, repo, news links behind trades) resolves for outsiders | R40 | Dashboard links verified; news links checked at ingest | Recheck on 13 Dec |

## Before submitting (13 Dec)
- [ ] Production smoke test passes (`scripts/smoke.ts`).
- [ ] `/api/health` is ok and the last tick is under 2 minutes old.
- [x] Mail credentials are on production and the owner has approved reports to squad_1 (11 Dec).
- [x] The repository opens from a logged-out browser (public since 11 Dec; recheck on 13 Dec).
- [ ] The dashboard link opens from a private browser window.
- [ ] PILOT account is flat with no orders, locked (no shorting, margin 1), $100,000.
