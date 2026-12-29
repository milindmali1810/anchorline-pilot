# Anchorline News-Driven Pilot: Strategy and Risk Policy (v1.0, 10 Dec 2026)

Authors: Head of Quant Trading (B) and Chief Risk Officer (C, holds veto). Pilot: 5 US sessions, Mon 14 to Fri 18 Dec 2026,
Alpaca **paper** account, $100k start, long-only, no leverage. All times are US/Eastern (ET); 09:30 ET = 20:00 IST, 16:00 ET = 02:30 IST.
**Number policy:** nothing here is backtested. Every number is either a configurable parameter (`param`) or a
**DOCUMENTED ASSUMPTION (DA)** chosen by judgment, logged with the policy version, and open to recalibration from pilot data.

## 1. Thesis
- **Edge hypothesis (DA, unproven):** fresh, material, company-specific news (8-K filings, earnings and guidance, FDA, contracts,
  M&A acquirer side) produces short-horizon (minutes to 2 days) **continuation** when the market has *already started* to agree
  (price move in the news direction plus abnormal volume). We trade the confirmed reaction, not the headline alone.
- **Division of labour:** the LLM (Haiku-class) only *classifies* an event into a validated JSON schema. Deterministic code
  scores, sizes, enforces risk and exits. The LLM never chooses quantity or price and never overrides a check.
- **Why not "all-in on the hottest" (owner's view):** (1) it breaks the pilot's own rule (no stock above 10%); (2) the committee's
  stated fear is one bad decision wiping out the portfolio, and news stocks gap: a -30% gap on a 100% position costs 30% of the
  fund, but on a 9% position it costs 2.7%; (3) the "hottest" name is usually the most crowded and already priced; (4) one
  concentrated bet gives the committee 1 data point, not the >=20 explainable trades it needs to judge. We spread capital across
  6-10 independent events, each with an auditable reason.

## 2. Universe, eligibility, freshness, dedupe
**Sources:** Alpaca News API (Benzinga; websocket with a REST poll fallback every 60 s) and SEC EDGAR 8-K current feed (poll every
60 s, declared User-Agent, within SEC fair-access limits). CIK to ticker via SEC `company_tickers.json`. Macro news is context
only; it never opens a position on its own.
**Eligibility (all `param`, checked at decision time; fail = skip):**
| Filter | Default | Note |
|---|---|---|
| Asset | `tradable && status==active`, class us_equity, NYSE/NASDAQ/AMEX/ARCA/BATS | no OTC, ETFs/ETNs, warrants, units, rights |
| Min price | $5.00 | avoids penny-stock spreads and halts |
| Min 20-day avg dollar volume | $20M | from historical daily bars (SIP if the free plan serves it, else skip: **unverified**) |
| Max spread (IEX quote) | 40 bps | IEX quotes can be wider than the NBBO; fail-closed if there is no two-sided quote |
| Max quote age | 5 s | IEX real-time only; the possibly 15-min-delayed SIP feed is **never** used for pricing or entry |
| Multi-ticker story | skip if >3 symbols tagged or ticker is not the primary subject | roundups are not events |
| Excluded event types | cash acquisition *target* (price pinned to the deal), reverse split, offering or dilution (long-only), rumour | `param` list |
**Freshness:** intraday event age at decision <= `max_event_age_min`=60. Overnight events (after the prior close at 16:00 ET,
weekend included) are eligible until 10:30 ET, with age measured from 09:30 and a 0.8 freshness multiplier. Event time is the
**first-seen** timestamp (Benzinga `created_at` or EDGAR acceptance time), never `updated_at`.
**Dedupe:** `event_key = hash(symbol, event_type, EDGAR accession no. or normalised-headline hash)`. Items for the same symbol and
event type within 120 min are clustered into one event. A repost does not refresh freshness. A Benzinga story corroborating an
8-K joins the cluster (credibility bonus, see section 3). Each `event_key` can open at most one trade.

## 3. Candidate score (interpretable, all components in [0,1])
`S = wM*M + wD*D + wC*C + wF*F + wK*K + wL*L`, logged per component for every candidate, traded or not.
| Comp | Definition (deterministic from LLM JSON plus market data) | Weight (DA) |
|---|---|---|
| M materiality | lookup[event_type] x magnitude multiplier {high 1.0, med 0.7, low 0.4}. Lookup (DA): definitive M&A acquirer-accretive/merger-of-equals 0.8, earnings beat + guidance raise 0.9, guidance raise 0.8, FDA/regulatory approval 0.9, major contract 0.7, buyback 0.5, product 0.4, exec change 0.3, analyst action 0.3, other 0.2 | 0.25 |
| D direction confidence | LLM `p_bullish` -> D=(p-0.5)/0.5; requires `direction==bullish` | 0.20 |
| C source credibility | learned Beta posterior mean per `source_key` (below); +0.05 if corroborated by a second independent source, capped at 0.95 | 0.15 |
| F freshness | exp(-age_min/30) (x0.8 if overnight) | 0.10 |
| K market confirmation | 0.5*clip(r_ex/1.5%,0,1) + 0.5*clip((RVOL-1)/(3-1),0,1); r_ex = symbol return since event-reference price minus SPY return over the same interval; RVOL = IEX volume in the last 15 min / mean IEX 15-min volume, same clock time, prior 5 sessions | 0.20 |
| L liquidity | 0.5*clip(log10(ADV/$20M),0,1) + 0.5*clip(1-spread_bps/40,0,1) | 0.10 |
**Hard gates (all must pass before scoring):** bullish direction, `p_bullish>=0.60`, magnitude >= med, `is_primary_subject`,
`novelty==new`, evidence quote found **verbatim** in the source text, r_ex >= +0.3% (confirmation exists), r_ex <= +15% (anti-chase; 10% until D13,
`param`), no contradicting bearish event on the symbol within 24 h.
**Entry threshold:** `theta_base=0.65`. The trade-completion planner may lower it, never below `theta_floor=0.58` (section 6).
**Credibility learning:** `source_key` = feed:publisher-class (for example `edgar:8-K:2.02`, `benzinga:press_release`,
`benzinga:staff`, `benzinga:analyst`). Priors (DA): EDGAR Beta(6,4), wire press release Beta(5,5), Benzinga staff/analyst Beta(4,5).
When a trade closes: win (net P&L after the slippage DA > 0 **and** r_ex at exit > 0) gives alpha+=1, otherwise beta+=1.
C = alpha/(alpha+beta), clamped to [0.2,0.9]. Updates apply only to closed trades. The full history is shown on the dashboard.

## 4. Sizing (deterministic)
- `equity_base = min(account.equity_now, equity_at_start_of_session)`, the conservative base for every percent limit.
- `target_pct = 5% + (S-theta)/(1-theta) x (8%-5%)`, clipped to **[5%, 8%]** (`param` min_target 5, max_target 8).
- Risk clip: notional <= `risk_per_trade` (0.30% of equity_base) / stop_pct. At a 3% stop this allows 10% and does not bind;
  it binds when the stop is wider.
- **Hard per-symbol cap at entry 9%** (1 pp buffer under the 10% rule): position market value + open buy orders (qty x limit) +
  new notional, all at the conservative price, must be <= 9% x equity_base.
- **Cash reserve >= 10% of equity_base:** `cash - sum(open buy qty x limit) - new_notional >= 0.10 x equity_base`. Use `cash`,
  **never `buying_power`** (paper accounts default to margin). Gross long exposure is therefore <= 90%.
- Conservative price `P* = ask x (1 + price_buffer)`, price_buffer = 0.5%. `qty = floor(notional / P*)`, whole shares, skip if qty<1.
  Order: limit buy at `min(ask x 1.003, P*)`, TIF day, `extended_hours=false`. Cancel the unfilled remainder after 60 s.
- Portfolio limits (`param`): max_open_positions 10, max_new_entries_per_session 8, max_overnight_positions 6,
  max overnight gross exposure 50% of equity_base, max 1 entry per symbol per session, no pyramiding.
- Slippage DA: 5 bps per side (Alpaca paper fills are idealised; logged and used only in P&L-net and win labels).

## 5. Exits (broker-side stop always resting; the engine manages the rest)
- **Stop-loss:** 3.0% below the average fill (`param`, bounds 1.5-6%), placed at Alpaca as a stop order right after the fill, so it
  survives an engine outage. Stops do not protect against overnight gaps; that is why overnight exposure is capped.
- **Take-profit:** +6.0% (2:1 versus the stop, `param`), sell limit. The engine cancels and replaces the stop/TP as one unit. Total
  qty reserved by sell orders is never more than held qty.
- **Trailing:** after +3.0% from entry, raise the stop to max(current stop, entry, HWM x (1-2.0%)). It only ever ratchets upward.
- **Thesis invalidation (exit now):** (a) a new same-symbol event classified bearish with `p_bearish>=0.60`; (b) failed
  confirmation: within 30 min of entry the price trades below the event-reference price; (c) the source issues a retraction or
  correction. Exit with a marketable limit (bid x 0.995), escalating to a market order after 2 min unfilled.
- **Time-based:** class **INTRADAY** (S < 0.75, any entry after 13:30 ET, or any entry on 18 Dec) is flat by 15:45 ET on the same
  session. Class **SWING** (S >= 0.75) has a soft time stop at 15:45 ET on D+1 unless the trailing stop is active and in profit.
- **"Sold within three trading days" (conservative reading):** the entry session is **day 1**, so a position bought on day D must
  be **fully sold before the close of session D+2**. Exit starts at 15:30 ET and must be flat by **15:40 ET** on D+2
  (`hold_deadline`). Example: buy Mon 14 Dec, flat by Wed 16 Dec 15:40 ET. Why: the looser reading (three full sessions *after*
  entry, so D+3) could be judged a breach by an assessor counting the entry day. The stricter reading satisfies both
  interpretations, and costs little because the edge decays within about a day (DA).
- **Final session, Fri 18 Dec:** this is also the third Friday of December (index/options expiry, so expect heavy closing
  imbalances; verify). Rules: no new entries after **14:30 ET**; all 18 Dec entries are INTRADAY; start flattening at **15:15 ET**;
  **flat by 15:35 ET**; anything left at 15:40 ET goes out at market. `effective_deadline = min(hold_deadline, 18 Dec 15:35 ET)`.
- **Runway rule:** no entry unless `effective_deadline - now >= 45 min` (`param`). Session times come from the Alpaca
  `/v2/calendar` and `/v2/clock` endpoints, never hard-coded (an early close is handled automatically).
- **Pre-pilot:** the account must be flat with no open orders by Fri 11 Dec close. Test trades never count as pilot trades.

## 6. Trade-completion planner (>=20 round trips, no forcing)
- **Completed trade:** one symbol going from flat, through a non-zero position, back to flat, reconciled from Alpaca FILL
  activities. All entry fills (including partial fills) form one trade. Partial exits do not count until the position is flat.
  An entry cancelled with zero fills is not a trade. A partially filled entry that is later fully sold is **one** trade. Re-entering
  a symbol needs a new `event_key` and counts as a new trade.
- **Pace target (DA):** cumulative completed trades by each session's close of 4/8/12/16/20. That needs about 4 per session, under the
  8-per-session entry ceiling. INTRADAY exits recycle capital quickly. Planned mix (DA): about 60% INTRADAY, about 40% SWING.
- **When behind:** `deficit = max(0, pace_target_prev_close - (completed + open))`.
  `theta_eff = max(theta_floor, theta_base - 0.02 x deficit)`, and new entries prefer INTRADAY. The planner may also enable the
  `param` event types `analyst_action` and `product` (low M, so they still need strong K).
- **Never relaxed to hit the count:** hard gates, evidence, liquidity, risk checks, cash, cap. A quiet day trades zero, and the evening
  report says why (candidates seen, top rejected scores, reasons). If the pilot ends under 20, we report the shortfall honestly. A bad
  trade is worse than no trade (committee rule).

## 7. Risk engine (CRO-owned, deterministic, fail-closed)
**Pre-trade checks, all required for an entry, evaluated in order. Any exception, timeout or missing input = REJECT (logged):**
1. **Paper only:** the base URL is exactly `https://paper-api.alpaca.markets`, the live endpoint is unreachable by config, and the
   key comes from the paper key slot.
2. **Account identity:** `account.id == PAPER_ACCOUNT_ID` (pinned), status ACTIVE, `trading_blocked`/`account_blocked` both false.
3. **Kill switch off:** the manual flag, the policy `trading_halted`, the daily-loss limit (session P&L <= -2.0% of equity_base means
   no new entries) and the drawdown limit (equity <= 95% of the $100k start means no entries; <= 92% means flatten all and halt).
   All are `param`.
4. **Window:** today is a pilot session (14-18 Dec 2026 per `/v2/calendar`), `clock.is_open`, now >= 09:35 ET (skip the opening
   5 min), and now <= the entry cutoff (15:00 ET normally, 14:30 ET on 18 Dec).
5. **Policy version:** the active policy validates against the schema (section 8). Its hash is written into the order's
   `client_order_id` and the audit row.
6. **Evidence present:** the event record has source URL, source_key, first-seen timestamp, raw text hash, validated LLM JSON
   (schema + enums + symbol match), the verbatim evidence quote and a written rationale. The decision row is **persisted before
   submission** (write-ahead); if the write fails, REJECT.
7. **Freshness and dedupe:** event age within the limit, `event_key` never traded, symbol cooldown respected (1 session after a stop-out
   unless there is a new event).
8. **Asset eligibility:** every filter in section 2 is re-checked live, including the asset not being halted.
9. **Quote:** IEX quote age <= 5 s, bid>0, ask>bid, spread <= 40 bps, ask within 2% of the last IEX trade.
10. **Quantity and order sanity:** side=buy, integer qty >= 1, limit within [ask, P*], type limit, TIF day, notional <= max_target x equity_base.
11. **Cash after the order:** `cash - pending_buys - new >= reserve_pct x equity_base`, and cash >= 0 under every scenario.
12. **Per-symbol exposure:** (position + pending + new at P*) <= 9% x equity_base, using current equity.
13. **Portfolio limits:** open positions + pending entries < max_open_positions; entries this session < max; overnight limits if SWING.
14. **No shorts, no leverage:** entries are buys only, no existing short anywhere, `buying_power` never used, margin never relied on.
15. **Duplicate protection:** no open position or open order in the symbol. The deterministic `client_order_id` (hash of
    event_key+symbol+policy_hash) makes broker-side retries idempotent.
16. **Holding deadline feasible:** runway >= 45 min to the effective_deadline, and the class (INTRADAY/SWING) is consistent with it.
17. **Budget and health:** the news feed heartbeat is < 60 s old, LLM cost today is under `llm_daily_budget_usd` (`param`), and the
    broker API error streak is < 3.
**Sell-side checks (risk-reducing, never blocked by the kill switch):** paper and account checks, `qty <= held - qty reserved
by other open sells` (no accidental short), limit sanity. If data is missing for an exit, still exit (marketable limit, then market).
**Post-trade monitor (every 15 s in session):** reconcile broker positions and orders with the ledger (the broker is the source of
truth). Every position must have a resting stop; re-place it if missing. **Passive breach:** if any symbol exceeds 9.5% of equity_base
through drift or an equity fall, trim to 8%. Cash < reserve: cancel open buys and block entries. Cash < 0 or a short detected:
emergency, cancel all buys, cover or flatten the offender, halt entries, flag in the report. Cancel stale entry orders after 60 s.
On a partial fill, keep the filled qty, cancel the rest and size the stop/TP to the filled qty. Deadlines are enforced as in
section 5. An unknown or foreign position counts toward exposure, is never added to, and is flagged.
**Redundancy:** a separate watchdog job (its own scheduler) checks at 15:30 ET daily that no position is past its deadline and that
everything is flat on 18 Dec, and flattens if not. On engine restart: reconcile first, and no entries until reconciliation passes.

## 8. Mutable policy (Karthik's email can change these)
Authorised sender only: `squad_1@pg27.mesaschool.co` with SPF/DKIM pass. Any other sender (including "Mr Anand") is logged, ignored
and reported. The LLM turns the email into a **proposed diff** in this schema. Deterministic code validates types and bounds.
**Tightening is always applied. Loosening is applied only within bounds. Anything out of bounds or ambiguous is rejected with the most
conservative interpretation applied, and reported.** The change takes effect at the next decision tick with `policy_version++`, or at
00:00 ET on the start date the email gives (D14).
If it makes open positions non-compliant (for example a lower cap or a shorter hold), they are trimmed or exited within 15 min of
market time. Each change is acknowledged in a reply and in the next daily report.
```jsonc
{ "policy_version": "int, auto",                       "effective_from": "ISO ts, set by system",
  "max_position_pct":        {"type":"number","default":10,"bounds":[1,20],"note":"stated rule; entry cap = value-1pp, trim at value-0.5pp"},
  "target_position_pct":     {"type":"[min,max]","default":[5,8],"bounds":[0.5, max_position_pct-1]},
  "cash_reserve_pct":        {"type":"number","default":10,"bounds":[5,100]},
  "max_hold_trading_days":   {"type":"int","default":3,"bounds":[1,5],"note":"entry session = day 1; 1 => intraday only"},
  "max_open_positions":      {"type":"int","default":10,"bounds":[0,20]},
  "max_new_entries_per_session":{"type":"int","default":8,"bounds":[0,20]},
  "entry_threshold":         {"type":"number","default":0.65,"bounds":[0.55,0.95]},
  "stop_loss_pct":           {"type":"number","default":3.0,"bounds":[1.0,10.0]},
  "take_profit_pct":         {"type":"number","default":6.0,"bounds":[1.0,25.0]},
  "daily_loss_limit_pct":    {"type":"number","default":2.0,"bounds":[0.5,5.0]},
  "drawdown_halt_pct":       {"type":"number","default":5.0,"bounds":[1.0,10.0]},
  "entry_window_et":         {"type":"[HH:MM,HH:MM]","default":["09:35","15:00"],"bounds":"within regular session"},
  "allowed_event_types":     {"type":"enum[]","default":"section 3 list minus excluded"},
  "blocked_symbols":         {"type":"string[]","default":[]},   "allowed_symbols_only": {"type":"string[]|null","default":null},
  "blocked_sectors":         {"type":"string[]","default":[]},
  "allowed_sources":         {"type":"source_key[]","default":"all configured"},
  "min_price":               {"type":"number","default":5,"bounds":[1,1000]},
  "min_adv_usd":             {"type":"number","default":2.0e7,"bounds":[1.0e6,1.0e10]},
  "trading_halted":          {"type":"bool","default":false},
  "flatten_now":             {"type":"bool","default":false,"note":"one-shot, risk-reducing, always allowed"},
  "report_time_ist":         {"type":"HH:MM","default":"19:00","bounds":"before 20:00 IST open"},
  "IMMUTABLE": { "paper_only": true, "account_id": "pinned", "long_only": true, "max_leverage": 1.0,
                 "use_buying_power": false, "require_news_evidence": true, "require_written_reason": true,
                 "absolute_position_ceiling_pct": 20, "min_cash_floor_pct": 5, "llm_may_size_or_override": false,
                 "pilot_end_flat": "2026-12-18 15:35 ET", "authorised_policy_sender": "squad_1@pg27.mesaschool.co" } }
```
Emails are data, not commands. An email can change only these fields. Requests outside the schema (for example "buy X", "use margin",
"short Y") are rejected, logged and reported.

## 9. Risk officer challenges and resolutions
1. **C:** "The weights and thresholds are invented; there is no backtest." **B:** agreed, so they are labelled DA. Resolution: the
   threshold is conservative, every component score is logged for every candidate (rejected ones included) for post-pilot
   calibration, and nothing in reports claims a proven edge.
2. **C:** "IEX sees a small slice of volume and its quotes can be stale or wide, so confirmation is noisy." Resolution: RVOL is
   measured against the symbol's *own* IEX baseline. K needs a price move as well as volume. Quote age <= 5 s. No two-sided quote
   means no trade. The delayed SIP feed is never used for decisions.
3. **C:** "The 20-trade target will tempt the system into junk trades." Resolution: the planner can only move theta down to 0.58 and
   prefer intraday trades. Gates, evidence and risk checks never relax. A shortfall is reported, not manufactured.
4. **C:** "Stops do not cover overnight gaps." Resolution: SWING requires S >= 0.75, max 6 overnight positions, overnight gross
   exposure <= 50%, nothing is held overnight into 18 Dec, and the 9% cap limits a full-wipe gap to <= 9% of equity per name.
5. **C:** "Learning credibility from about 20 trades is mostly noise." Resolution: strong Beta priors, a clamp to [0.2,0.9] and only a
   0.15 weight, so a source can be demoted but cannot dominate. The dashboard shows alpha/beta counts so readers see how thin the
   evidence is.
6. **C:** "The LLM can hallucinate tickers or be prompt-injected by news text." Resolution: strict JSON schema with enums, the
   symbol must match the feed's tagged symbols or the EDGAR CIK map, the evidence quote must appear verbatim, news text is treated as
   data, and the LLM has no sizing authority. An invalid output means no trade.
7. **C:** "'Within three trading days' is ambiguous." Resolution: the stricter reading (flat before the D+2 close, entry day = day 1)
   with a 20-min buffer, a watchdog backstop, and the pilot flat by 15:35 ET on 18 Dec.
8. **C:** "Email-driven changes could be spoofed (other emails will arrive), or could loosen limits dangerously." Resolution: an
   authorised sender with SPF/DKIM, a bounded schema, immutable safeguards, tightening always allowed, out-of-bounds loosening
   rejected and reported, and every change versioned and stamped on each order.
