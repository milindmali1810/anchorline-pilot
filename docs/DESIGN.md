# Anchorline Capital - Pilot Dashboard Design System

Source of truth for the dashboard UI of the autonomous news-driven paper-trading pilot (14-18 Dec 2026,
$100,000 Alpaca **paper** account). Three audiences, three routes: `/karthik`, `/family`, `/owner`.

> **Superseded on 11 Dec 2026 (owner decision, DECISIONS.md D11 addendum):** the three routes are now one open page at `/`
> with seven screen-sized sections and a sticky nav bar, in a dark "glass" theme (green signal colour on near-black).
> The sections below describe the earlier design and are kept for the record.
**The one thing a viewer must remember:** every number on screen can be traced to a reason and a source.

## 1. Skill evaluation

| Skill | Read? | What we adopt | What we reject |
|---|---|---|---|
| `design-taste-frontend` (tasteskill 2.5.1) | SKILL.md read in full; `references/` listed (22 files: system, layout-v4, copy, motion, cards...), not opened - it targets marketing sites | Anti-slop stance; one system (one button pair, one panel style, one radius scale, one link look); `sharp` radius for fintech; equal left/right edges; quiet hover/press feedback, no tilt/carousel/timed tabs; skip link, visible focus, heading order, 44px taps; never violet; never invented figures | One-section-per-screen, heroes, photographs, dealt "moments", shader effects, word budgets, randomly dealt palettes, its `gate.mjs` checker (built for landing pages; not armed) |
| `ui-ux-pro-max` | SKILL.md read; **ran** `search.py`: `--design-system` (density 8, motion 2, variance 2), `style` "fintech dashboard" / "financial data table", `color` "fintech banking trust", `typography` "financial dashboard" / "tabular numbers", `chart` "portfolio equity time series" / "financial dashboard", `ux` (tables, loading, colour-only), `--stack nextjs` | **Data-Dense Dashboard** style (12-col grid, 8px gaps, 36px rows, sticky headers); "Financial Trust" pairing (IBM Plex Sans); banking navy-on-light palette direction; line chart for equity with visible table fallback; never colour alone; `overflow-x-auto` tables; stable skeletons with `aria-busy`; `next/dynamic` for charts; App Router with colocated `_components` | Its "Enterprise Gateway" landing pattern; dark default + `#22C55E` green accent and "avoid light default" (our readers print and read in daylight); Fira Code headings; GSAP scroll reveal; glassmorphism / HUD / bento results; gold accent |
| `dataviz` | Not found by folder search under `~/.claude` or `AppData`; it is a bundled skill, loaded via the Skill tool (served from `AppData\Local\Temp\claude\bundled-skills\...\dataviz`). Read SKILL.md + `references/palette.md`; **ran** `scripts/validate_palette.js` on every palette below | Procedure (form first, colour last); one y-axis only; fixed categorical order, cap 3 series where all pairs show; status palette always with icon + label; text in text inks, never series colour; recessive grid; crosshair tooltip + table view; titles state what is shown | Its `system-ui` face (we use Plex Sans); proportional hero figures (we use tabular numerals on live-refreshing KPIs to stop width jitter) |
| `design-consultation` (gstack) | Skimmed: section index, Important Rules, font-role lists in `sections/proposal-and-preview.md` | DESIGN.md as source of truth; "X because Y" for every choice; memorable-thing; font role rules (Plex Sans allowed as UI on an Operate surface but not as display voice; IBM Plex Mono for data) | Interactive Q&A, competitor research, preview-page generation, preamble/telemetry (not run) |

## 2. Design direction

Institutional, calm, data-dense. It should read like a custodian statement that happens to be live, not a trading app.
- **Light theme primary**, white panels on a cool off-white page, navy ink. Dark theme optional (tokens in 3.2).
- **Banned:** gradients, neon, glassmorphism, glow, drop-shadow stacks, card soup (panels inside panels), bento tiles,
  emoji icons, decorative illustrations, count-up animations, confetti, "AI sparkle" iconography.
- **Hierarchy by type and rules, not boxes.** Sections separated by 1px hairlines and whitespace; a panel border only
  where a block is a distinct object (chart, table, drawer). Two boxes deep at most.
- **Honesty labels are part of the layout:** a persistent `PAPER PORTFOLIO - simulated money, real prices` tag in the
  top bar; "Not investment advice" in the footer; every figure shows its as-of time.
- **Time:** IST primary (the firm is in Coimbatore), US/Eastern secondary in tooltips and the inspector
  (`21:05 IST / 10:35 ET`). Market hours band (~20:00-02:30 IST) shaded on intraday axes.

## 3. Design tokens

### 3.1 Typography (Google Fonts, `display=swap`, self-hosted via `next/font`)
| Role | Face | Size/line (px) | Weight | Use |
|---|---|---|---|---|
| display | Source Serif 4 | 28/34 (mobile 24/30) | 600 | Route title; the owner's one-sentence verdict. Nowhere else. |
| h2 | IBM Plex Sans | 18/24 | 600 | Section titles |
| h3 | IBM Plex Sans | 15/20 | 600 | Panel titles, drawer subsections |
| body | IBM Plex Sans | 14/20 | 400 | Prose, reasons, table body on desktop |
| table | IBM Plex Sans | 13/18 | 400; 500 for key cells | Ledger, credibility, health tables |
| kpi | IBM Plex Sans | 24/28 (mobile 20/24) | 500 | KPI values |
| label | IBM Plex Sans | 12/16 | 500 | Column headers, KPI labels, axis titles (sentence case, no all-caps except the PAPER tag) |
| mono | IBM Plex Mono | 12/16 | 400 | Order IDs, tickers in the inspector, timestamps, policy version ids |

`font-variant-numeric: tabular-nums` on all tables, KPI values, axis ticks, timestamps and money. Right-align numbers;
fixed decimals per column (money 2, %, 2, qty 0). Minimum text 12px. Negative numbers use a true minus (U+2212).

### 3.2 Colour (CSS variables, Tailwind maps to them; no raw hex in components)
| Token | Light | Dark | Notes |
|---|---|---|---|
| `--page` | `#f6f7f9` | `#0a0e12` | App background |
| `--surface` | `#ffffff` | `#0f1419` | Panels, tables, chart surface |
| `--surface-2` | `#f0f2f5` | `#161c23` | Table header, zebra (optional), hover row |
| `--ink` | `#0f1a2b` | `#e6e9ee` | Primary text (17.5:1) |
| `--ink-2` | `#5b6573` | `#9aa4b2` | Secondary text, axis ticks (5.9:1) |
| `--border` | `#dfe3e8` | `#2a323c` | Hairlines, panel borders |
| `--grid` | `#eceef1` | `#222a33` | Chart gridlines |
| `--baseline` | `#c2c7cf` | `#47505b` | Chart axis, $100k reference line |
| `--brand` | `#1f4e8c` | `#6c9be0` | Navy: links, active tab, focus ring, equity line (8.3:1) |
| `--gain` | `#00845f` | `#2bb39a` | Marks: up bars, gain deltas. Text 4.7:1 / 7.1:1 |
| `--loss` | `#c2410c` | `#e8692f` | Marks: down bars, loss deltas. Text 5.2:1 / 5.7:1 |
| `--gain-ink` / `--loss-ink` | `#0b6e55` / `#a8360a` | = mark | Small (12px) delta text on light |

Gain/loss is **teal-green vs vermilion**, not red/green: validator PASS in both modes (worst CVD dE 12.4 deutan,
normal-vision dE 25.7 light; dark PASS on `#0f1419`). Never colour alone: always a sign (`+`/`−`), a glyph (▲/▼ as text,
`aria-hidden`, with the sign read out) and, in tables, the word "Gain"/"Loss" in the accessible name.
**Status** (dataviz palette, fixed, always icon + label): ok `#0aac23`, warning `#fbb315`, serious `#f18a59`,
critical `#dc3c3d`. Status colours are never reused as series or as gain/loss.

### 3.3 Chart palette
- **Single-series charts** (equity curve, daily cost, family value): `--brand` line/bars, no legend, direct end label.
- **Categorical** (source type, sector, cost component), fixed order, never cycled. Slots 1-3 validated all-pairs
  (light worst CVD dE 12.6; dark 12.8 on `#0f1419`): 1 `#257de0` / `#338ced`, 2 `#f47230` / `#e76624`,
  3 `#00b894` / `#00a888`. Slots 4-5 for adjacent-only forms (stacked bars): `#f2a600` / `#d28e05`, `#ee7fac` / `#e24d8b`.
  More than 5 categories fold into "Other". Light slots 2-5 are below 3:1 on white, so direct labels or the table
  toggle are mandatory (dataviz relief rule).
- **Sequential** (credibility weight heat cells): blue ramp `#cce3fd` -> `#0e3d7e`, light = low.
- **Diverging** (per-trade return strip): `--loss` <- neutral `#e7e9ed` -> `--gain`, symmetric domain.
- Marks: 2px lines, >=8px markers, 2px surface gap between bars, 4px rounded bar ends at the data end only,
  dashed `--baseline` reference line at $100,000. One y-axis per chart, always.

### 3.4 Spacing, radius, borders, elevation, motion
- Spacing scale (4px base): 4, 8, 12, 16, 24, 32, 48. Panel padding 16 (12 compact). Grid gap 16 desktop, 12 mobile.
- Table row 36px (32 in compact mode), cell padding 8 x 12, sticky header, sticky first column on scroll.
- Radius: `--r-sm 2px` (badges, inputs), `--r-md 4px` (panels, buttons, drawer). Nothing rounder. Pills only for the PAPER tag.
- Borders: 1px `--border`. Focus: 2px `--brand` outline, 2px offset, never removed.
- Elevation: none on panels. One shadow token for overlays only: `0 8px 24px rgba(15,26,43,.12)` (drawer, popover).
- Motion: 120ms (hover, press), 200ms (drawer slide, tab underline), `ease-out`. No scroll reveal, no number
  count-up, no auto-rotating content. `prefers-reduced-motion`: all transitions 0ms.

## 4. Layout grid
- 12-column grid, max content width 1440px, outer margin 24px (16 tablet, 12 mobile), gutter 16px.
- App shell: top bar 56px (wordmark "Anchorline", route name, PAPER tag, data-as-of + freshness dot with label,
  theme toggle). `/karthik` adds a 44px sticky section tab bar: Overview, Trades, Intelligence, Governance,
  Operations & Cost (each a real URL: `/karthik/trades` etc., deep-linkable).
- Desktop spans: KPI strip 12; equity chart 8 + open positions 4; ledger 12; inspector drawer 480px overlay from right
  (does not reflow the ledger). Breakpoints (Tailwind): `sm 640`, `md 768`, `lg 1024`, `xl 1280`, `2xl 1440`.

## 5. Component inventory
| Component | Spec | States |
|---|---|---|
| **KPI strip** | 4-7 tiles in one row, separated by hairlines (not boxed cards). Label (12px `--ink-2`), value (kpi, tnum), delta line with sign+glyph, optional context ("of 20 required", "cap 10%"). Thresholded KPIs show a status icon + word when breached. | loading skeleton at final size; stale (value greyed + "as of 21:05 IST"); error (last good value kept + "Could not refresh"); never `0` as a placeholder |
| **Equity chart** | Recharts `LineChart`, portfolio value vs dashed $100k baseline, trading-day x-axis (14-18 Dec) with intraday points; markers for trade entries/exits (shape: ▲ entry, ▼ exit), click marker opens inspector. Crosshair tooltip: time IST/ET, value, day change. "Show as table" toggle. Title: "Portfolio value, 14-18 Dec 2026". | empty before 14 Dec: baseline only + "Pilot starts Mon 14 Dec, 20:00 IST"; loading; stale; error |
| **Trade ledger table** | TanStack Table. Columns: time (IST), ticker, side, qty, entry, exit/current, P&L $ and %, held/sell-by (day 1/3 badge; day 3 = warning), news trigger (headline, truncated, source chip), status (open/closed/rejected). Sort, filter by status/source/day, search ticker, CSV export. Row click -> inspector. Rejected/no-trade decisions included via filter. | empty ("No trades yet" / "Quiet day: no trade, reason: ..."), loading rows, error banner above table, stale |
| **Decision inspector drawer** | 480px right drawer (full-screen sheet on mobile), URL `/karthik/trades/[id]`, Esc closes, focus trapped and returned. Order: verdict line (BUY 42 NVDA @ $..., 4.1% of portfolio) -> **reason (verbatim, full text)** -> news event (headline, source, published time, link out, credibility score at decision time) -> rule checks (position % vs 10% cap, cash after trade, sell-by date, policy version in force) each with pass icon + label -> broker record (Alpaca order id, fills, mono) -> outcome (P&L, exit reason) -> learning update (source weight before -> after) -> cost of this decision (LLM tokens, $). | loading, not-found id, broker-mismatch warning |
| **Policy timeline** | Vertical timeline, newest first. Each node: policy version (mono), effective time, trigger (baseline / Karthik email), plain-language diff of rule changes, "applied from" first affected decision. Other inbound emails listed as "Received, not a policy change" with the classification reason. | empty (baseline only), error |
| **Source credibility table** | Source, type (filing / regulator / newswire / macro), trades driven, wins/losses, avg return (diverging cell), current weight (sequential cell + number), 5-day weight sparkline (single series), last updated. Default sort: weight desc. | empty ("No closed trades yet, weights at prior"), loading, stale |
| **Health monitor** | Table of scheduled jobs: pre-market scan, decision run, order placement, exit sweep (3-day rule), evening email report, inbox check, broker API, news feeds. Columns: last run, duration, next run, status (icon + word). Plus "last email report sent" with link to its content. | all-ok summary line; failure row pinned to top with error text |
| **Daily cost chart** | Bar per day, stacked by component (LLM, data APIs, hosting) using categorical slots 1-3, total labelled above bar; table toggle. | empty, loading |
| **System states** (global) | Freshness rule: during market hours data older than 15 min = stale; outside hours, show last close. Stale = amber banner with icon, age and last successful run; Error = panel-level message saying what failed and what is still shown; Loading = skeletons with reserved height (CLS < 0.1) and `aria-busy`; Empty = one sentence why + when data will appear. | - |

## 6. Information architecture

### `/karthik` - investment head (full picture)
Overview first screen, in priority order:
1. Top bar with PAPER tag, data-as-of, health dot ("All systems running" / "1 job failed").
2. KPI strip: portfolio value; total P&L $ / %; today P&L; completed trades `n / 20`; open positions with largest
   position % vs 10% cap; cash % (never-out-of-cash check); today's running cost $.
3. Today's decisions: a short list of trades placed or exited today, each with its one-line reason; on a quiet day the
   "no trade, because ..." statement in its place.
4. Equity chart (8 col) + open positions with sell-by countdown (4 col).
5. Exceptions panel: rule breaches, failed jobs, unprocessed emails (hidden when empty, replaced by "No exceptions").
Sections: **Trades** (ledger + inspector); **Intelligence** (news events ingested, events acted on vs ignored with
reason, source credibility table); **Governance** (policy timeline, rule-compliance table per trade, daily email
reports archive); **Operations & Cost** (daily cost chart, cost per trade, token/API usage table, health monitor).
Excluded: per-family views (separate route), marketing copy, predictions or "next pick" teasers.

### `/family` - one representative family (point of contact)
First screen, in priority order:
1. Banner, always visible, not dismissible: "Illustrative view: this family's share is shown as an equal 1/14 of the
   pilot's $100,000 paper portfolio ($7,142.86 at start). No real money is invested."
2. Family share value now, change $ / % since 14 Dec (sign + glyph), as-of time.
3. Value chart of the share (same curve scaled by 1/14, own label), baseline $7,142.86.
4. "What the pilot holds now": holdings list with the family's proportional amount and a plain-English one-line reason.
5. "Recent activity": last 5 closed trades as sentences ("Sold Apple after 2 days, +1.2%"), each with the news headline.
6. Footer: how the share is calculated; contact Anchorline; not investment advice.
Excluded: other families, running costs, source weights, policy/email internals, order ids, jargon (no "P&L", "fills").

### `/owner` - Mr Anand (overall summary)
First screen, in priority order:
1. One-sentence verdict in display type, generated from data: "The paper portfolio is up 1.8% ($1,812) after 3 of 5
   pilot days, with 14 of 20 required trades completed."
2. Four KPIs: portfolio value vs $100,000; total return %; trades completed `n / 20`; total running cost to date.
3. Equity chart (simplified: daily close points, baseline).
4. "Is it following the rules?" - three status lines with icon + word: position cap, cash, 3-day exits; plus
   "Conditions changed on <date> by Karthik's email; the system follows the new rule."
5. Best and worst closed trade, each with its reason in one line.
Excluded: full ledger, inspector, source tables, health table, per-day cost breakdown (link "Full detail" to `/karthik`).

## 7. Stack
Next.js (App Router, server components fetch from the pilot DB/Alpaca read API), Tailwind with the tokens above as
CSS variables, **Recharts** for charts (SVG, React-native, composable `ReferenceLine`/tooltips, data volume is tiny:
5 days, tens of trades), loaded with `next/dynamic` (`ssr: false`) behind a sized skeleton. TanStack Table for the
ledger. Lucide icons (stroke 1.5) only. Rejected: TradingView Lightweight Charts (candlesticks not needed, canvas
weaker for a11y), Chart.js (imperative, poorer React fit), Tremor/shadcn chart presets (rounded card-soup defaults).

## 8. Responsive rules (mobile first; family and owner are phone-first)
- `< 768`: single column; KPI strip becomes a 2-column grid (owner: 2 x 2); equity chart full width, 200px tall,
  4 x-ticks max, tap shows tooltip (no hover-only information anywhere).
- Ledger becomes stacked rows: ticker + side + P&L on line 1, reason (2 lines, clamped) on line 2, held/sell-by badge;
  tap opens the inspector as a full-screen sheet with a visible Close button.
- Wide tables (credibility, health, cost) keep table form inside `overflow-x-auto` with a sticky first column.
- `/karthik` tab bar scrolls horizontally with the active tab scrolled into view.
- Tap targets 44px with 8px spacing; body stays 14px minimum on mobile; no horizontal page scroll at 320px.
- Test widths: 320, 390, 768, 1024, 1440.

## 9. Accessibility and copy rules
WCAG 2.2 AA: text contrast 4.5:1, non-text 3:1, visible focus, skip link, landmarks, one h1 per route, every chart has
an `aria-label` summary sentence plus a table view. Copy is plain and checkable: numbers with units and time, reasons
quoted verbatim from the decision record, sources linked. Never "guaranteed", "AI-powered", or forecasts.
