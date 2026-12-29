// Report rendering from FIXTURE rows (illustrative numbers, not pilot results).
import { describe, expect, it } from "vitest";
import { renderDailyReport, renderFinalReport, type DailyReportData } from "@/mail/report";

const emptyActivity = { newsEvents: 0, assessments: 0, candidates: 0, traded: 0, topRejects: [], bestScore: null, bestThreshold: null };
const base = (o: Partial<DailyReportData> = {}): DailyReportData => ({
  asOf: new Date("2026-12-13T13:30:00Z"), // 19:00 IST, before the pilot
  periodStart: null,
  policyVersion: 1,
  snapshot: null,
  trades: [],
  closed: [],
  completedTotal: 0,
  open: [],
  policyChanges: [],
  emails: [],
  incidents: [],
  incidentTotal: 0,
  activity: emptyActivity,
  costs: { label: "2026-12-12 (UTC day)", aiUsd: "0", aiCalls: 0, entries: [] },
  ...o,
});

describe("daily report rendering", () => {
  it("first report before the pilot says so honestly and labels unknowns", () => {
    const r = renderDailyReport(base());
    expect(r.subject).toBe("Anchorline pilot — daily report 2026-12-13");
    expect(r.text).toMatch(/^ANCHORLINE PILOT — DAILY REPORT 2026-12-13\nCovers everything up to 13 Dec 19:00 IST \(first report\)/);
    expect(r.text).toMatch(/IN SHORT\nPortfolio value UNKNOWN: no broker snapshot recorded yet\.\nNo trades: the pilot starts 2026-12-14/);
    expect(r.text).toMatch(/WHY NO TRADES\nThe pilot has not started/);
    expect(r.text).toMatch(/Nothing — all cash\./);
    expect(r.text).toMatch(/at least \$0\.00 — AI \$0\.00 \(0 calls\) · not known yet: hosting, database, email, market data, news/);
    expect(r.text).not.toMatch(/RULE CHANGES|ISSUES TO LOOK AT|BOUGHT|SOLD/);
    expect(r.text.split("\n").length).toBeLessThan(60);
  });

  it("a rule change waiting for its start date is shown as waiting, not as changed (D14)", () => {
    const t = renderDailyReport(base({ asOf: new Date("2026-12-18T13:30:00Z"), policyChanges: [{ version: 2, effective_at: "2026-12-21T05:00:00Z", reason: "cap 5%" }] })).text;
    expect(t).toMatch(/Rules: unchanged \(v1\); v2 starts 21 Dec 00:00 ET \(see below\)\./);
  });

  it("renders the summary, buys, sells with their result, holdings, rule changes, issues and cost", () => {
    const r = renderDailyReport(
      base({
        asOf: new Date("2026-12-15T13:30:00Z"),
        periodStart: new Date("2026-12-14T13:30:00Z"),
        policyVersion: 2,
        snapshot: { taken_at: "2026-12-15T13:00:00Z", equity: "100523.10", cash: "80000", long_market_value: "20523.10", last_equity: "100400" },
        trades: [
          { side: "buy", symbol: "ACME", qty: "50", avg_price: "190.123", at: "2026-12-14T15:01:00Z", rationale: "8-K: material contract with DoD", exit_reason: null, news_url: "https://www.sec.gov/Archives/edgar/data/1/x.htm?a=1&b=<2>" },
          { side: "sell", symbol: "ACME", qty: "50", avg_price: "195", at: "2026-12-14T19:30:00Z", rationale: null, exit_reason: "take_profit", news_url: null },
        ],
        closed: [{ symbol: "ACME", entry_qty: "50", entry_avg_price: "190.123", exit_avg_price: "195", realized_pnl: "243.85", exit_reason: "take_profit", closed_at: "2026-12-14T19:30:05Z" }],
        completedTotal: 4,
        open: [{ symbol: "BETA", qty: "20", entry_avg_price: "40", deadline_at: "2026-12-16T20:50:00Z" }],
        policyChanges: [{ version: 2, effective_at: "2026-12-15T09:58:00Z", reason: "Email <x@y> from squad_1: max_position_pct" }],
        emails: [{ status: "applied", count: 1 }, { status: "quarantined", count: 2 }],
        incidents: [{ at: "2026-12-15T09:00:00Z", severity: "medium", kind: "email_spoof_suspected", message: "Quarantined email" }],
        incidentTotal: 3,
        costs: {
          label: "2026-12-14 (UTC day)",
          aiUsd: "0.0412",
          aiCalls: 12,
          entries: [
            { category: "hosting", amount_usd: "0", basis: "free_tier_confirmed", note: "Vercel Hobby" },
            { category: "database", amount_usd: null, basis: "unknown", note: "Neon usage not yet billed" },
          ],
        },
      }),
    );
    const t = r.text;
    expect(t).toMatch(/Covers 14 Dec 19:00 IST → 15 Dec 19:00 IST · paper money only/);
    expect(t).toMatch(/Portfolio \$100,523\.10 · today \+\$123\.10 \(\+0\.12%\) · since start \+\$523\.10 \(\+0\.52%\)/);
    expect(t).toMatch(/Since the last report: bought 1 stock, sold 1\. Closed trades made \+\$243\.85 \(1 won, 0 lost\)\./);
    expect(t).toMatch(/Completed so far: 4 of 20\. Holding now: BETA\./);
    expect(t).toMatch(/Rules: changed to v2 \(see below\)\. 1 issue to look at \(see below\)\./);
    expect(t).toMatch(/BOUGHT \(1\)\n• ACME — 50 shares at \$190\.12 \(14 Dec 10:01 ET\)\n  Why: 8-K: material contract with DoD\n  Source: https:\/\/www\.sec\.gov/);
    expect(t).toMatch(/SOLD \(1\)\n• ACME — 50 shares at \$195\.00 \(14 Dec 14:30 ET\), bought at \$190\.12 → \+\$243\.85\n  Why: price reached the take-profit level\./);
    expect(t).toMatch(/• BETA — 20 shares bought at \$40\.00 · must sell by 16 Dec 15:50 ET/);
    expect(t).toMatch(/• v2 from 15 Dec 04:58 ET: Email <x@y> from squad_1/);
    expect(t).toMatch(/Emails received: 1 applied, 2 quarantined/);
    expect(t).toMatch(/ISSUES TO LOOK AT \(1\)\n• \[medium\] 15 Dec 04:00 ET email spoof suspected: Quarantined email/);
    expect(t).toMatch(/at least \$0\.04 — AI \$0\.04 \(12 calls\) · free: hosting · not known yet: database, email, market data, news/);
    expect(t).toMatch(/figures from the broker at 15 Dec 18:30 IST/);
    expect(t.split("\n").length).toBeLessThan(60);
    // HTML is escaped and links are clickable
    expect(r.html).toContain("&lt;2&gt;");
    expect(r.html).toContain('<a href="https://www.sec.gov/');
    expect(r.html).not.toContain("<2>");
    expect(r.html).toContain("Issues to look at");
  });

  it("shows the buy reason in plain words, the exit explanation and why other ideas were skipped", () => {
    const r = renderDailyReport(
      base({
        asOf: new Date("2026-12-17T13:31:00Z"),
        periodStart: new Date("2026-12-16T13:31:00Z"),
        trades: [
          {
            side: "buy", symbol: "NDSN", qty: "17", avg_price: "324.92", at: "2026-12-16T15:01:31Z",
            rationale:
              'earnings_beat (edgar:8-K, https://www.sec.gov/Archives/edgar/data/72331/000007233126000085/0000072331-26-000085-index.htm): "Adjusted earnings per diluted share were $3.52, also a quarterly record". Score 0.700202 >= threshold 0.58; r_ex 1.589965% RVOL 2.353243; buy 17 @ limit 326.00 (5.5736% of equity, binding target).',
            exit_reason: null, news_url: "https://www.sec.gov/Archives/edgar/data/72331/x-index.htm", order_rationale: "entry",
          },
          {
            side: "sell", symbol: "NDSN", qty: "17", avg_price: "318.54", at: "2026-12-16T15:19:14Z", rationale: null, exit_reason: "thesis_invalidated", news_url: null,
            order_rationale: "Exit (thesis_invalidated) 17 of 17 NDSN held (position p-1): NDSN: failed confirmation, price 318.6 < event-reference 319.9 17.7 min after entry (window 30).",
          },
          {
            side: "sell", symbol: "QBTS", qty: "583", avg_price: "8.75", at: "2026-12-16T14:50:45Z", rationale: null, exit_reason: "thesis_invalidated", news_url: null,
            order_rationale: "Exit (thesis_invalidated) 583 of 583 QBTS held (position p-2)",
          },
        ],
        closed: [{ symbol: "NDSN", entry_qty: "17", entry_avg_price: "324.92", exit_avg_price: "318.54", realized_pnl: "-108.46", exit_reason: "thesis_invalidated", closed_at: "2026-12-16T15:19:20Z" }],
        activity: { newsEvents: 900, assessments: 170, candidates: 138, traded: 2, topRejects: [{ reason: "gates:magnitude_min", count: 30 }], bestScore: "0.77", bestThreshold: "0.58" },
      }),
    );
    const t = r.text;
    expect(t).toMatch(
      /• NDSN — 17 shares at \$324\.92 \(16 Dec 10:01 ET\)\n  Why: earnings beat — "Adjusted earnings per diluted share were \$3\.52, also a quarterly record"\n  score 0\.70 \(needed 0\.58\) · beat the market by 1\.59% since the news · volume 2\.4× normal · 5\.6% of the portfolio/,
    );
    expect(t).toMatch(/Since the last report: bought 1 stock, sold 2\. Closed trades made -\$108\.46 \(0 won, 1 lost\)\./);
    // sells are listed in time order: QBTS first
    expect(t).toMatch(/SOLD \(2\)\n• QBTS — 583 shares at \$8\.75 \(16 Dec 09:50 ET\) — part of the holding\n  Why: the news case failed: the price fell back below its pre-news level/);
    expect(t).toMatch(/• NDSN — 17 shares at \$318\.54 \(16 Dec 10:19 ET\), bought at \$324\.92 → -\$108\.46\n  Why: the news case failed.*\n  Detail: NDSN: failed confirmation, price 318\.6 < event-reference 319\.9/);
    expect(t).not.toMatch(/position p-2/);
    expect(t).toMatch(/WHY OTHER IDEAS WERE SKIPPED\n136 of 138 scored ideas were not bought\.\nMain reasons:\n  • news too small to move the price \(30\)/);
    expect(r.html).toContain("136 of 138");
    expect(r.html).toContain("failed confirmation");
  });

  it("explains a no-trade day from candidate records, in plain words", () => {
    const r = renderDailyReport(
      base({
        asOf: new Date("2026-12-16T13:30:00Z"),
        periodStart: new Date("2026-12-15T13:30:00Z"),
        activity: {
          newsEvents: 2900, assessments: 280, candidates: 6, traded: 0,
          topRejects: [{ reason: "score_below_threshold", count: 4 }, { reason: "gates:magnitude_min,confirmation_r_ex", count: 3 }, { reason: "gates:magnitude_min", count: 2 }],
          bestScore: "0.612", bestThreshold: "0.65",
        },
      }),
    );
    expect(r.text).toMatch(/No trades since the last report\. The best idea scored 0\.61; it needed 0\.65\./);
    expect(r.text).toMatch(/WHY NO TRADES\n2,900 news items read → 280 checked by the AI → 6 scored → 0 good enough to buy\./);
    expect(r.text).toMatch(/Main reasons \(one idea can fail several checks\):\n  • news too small to move the price \(5\)\n  • overall score below the bar \(4\)\n  • share price did not confirm the news \(3\)/);
    expect(r.text).not.toMatch(/pilot starts|gates:/);
  });

  it("caps long lists to stay skimmable", () => {
    const trades = Array.from({ length: 30 }, (_, i) => ({ side: "sell" as const, symbol: `S${i}`, qty: "1", avg_price: "10", at: "2026-12-15T15:00:00Z", rationale: null, exit_reason: "time_stop", news_url: null }));
    const r = renderDailyReport(base({ asOf: new Date("2026-12-15T13:30:00Z"), trades }));
    expect(r.text).toMatch(/\+22 more/);
    expect(r.text.split("\n").length).toBeLessThan(60);
  });

  it("final report summarises the whole pilot", () => {
    const r = renderFinalReport({
      asOf: new Date("2026-12-18T22:00:00Z"),
      snapshot: { taken_at: "2026-12-18T21:00:00Z", equity: "99800", cash: "99800", long_market_value: "0", last_equity: "99900" },
      closedAll: [
        { symbol: "A", entry_qty: "10", entry_avg_price: "10", exit_avg_price: "11", realized_pnl: "10", exit_reason: "take_profit", closed_at: "2026-12-15T15:00:00Z" },
        { symbol: "B", entry_qty: "10", entry_avg_price: "10", exit_avg_price: null, realized_pnl: null, exit_reason: null, closed_at: "2026-12-16T15:00:00Z" },
      ],
      open: [],
      policyChanges: [],
      incidentsBySeverity: [{ severity: "low", count: 3 }],
      costs: { label: "whole pilot", aiUsd: "1.23", aiCalls: 300, entries: [] },
    });
    expect(r.text).toMatch(/Cumulative P&L: -\$200\.00 \(-0\.20%\)/);
    expect(r.text).toMatch(/Realized P&L on completed trades: \+\$10\.00 \(1 trade\(s\) with UNKNOWN P&L excluded\)/);
    expect(r.text).toMatch(/Shortfall vs the 20-trade target: 18/);
    expect(r.text).toMatch(/None \(flat\)/);
  });
});

describe("designed HTML report", () => {
  const snap = (equity: string, last: string) => ({ taken_at: "2026-12-15T20:00:00Z", equity, cash: "90000", long_market_value: "10000", last_equity: last });

  it("shows gains in green, losses in red, with thousands separators", () => {
    const up = renderDailyReport(base({ asOf: new Date("2026-12-15T13:30:00Z"), snapshot: snap("101250.50", "100000") })).html;
    expect(up).toContain("$101,250.50");
    expect(up).toMatch(/color:#15803D;font-weight:600">\+\$1,250\.50 \(\+1\.25%\)/);
    expect(up).toContain("Pilot in progress");
    const down = renderDailyReport(base({ asOf: new Date("2026-12-15T13:30:00Z"), snapshot: snap("99000", "100000") })).html;
    expect(down).toMatch(/color:#B91C1C;font-weight:600">−\$1,000\.00 \(-1\.00%\)/);
  });

  it("before the pilot shows the amber not-started banner and UNKNOWN without a snapshot", () => {
    const h = renderDailyReport(base()).html;
    expect(h).toContain("Pilot not started yet");
    expect(h).toContain("UNKNOWN");
  });

  it("final report renders as designed HTML", () => {
    const h = renderFinalReport({ asOf: new Date("2026-12-18T21:00:00Z"), snapshot: null, closedAll: [], open: [], policyChanges: [], incidentsBySeverity: [], costs: { label: "whole pilot", aiUsd: "0", aiCalls: 0, entries: [] } }).html;
    expect(h).toContain("Final report");
    expect(h).toContain("Pilot finished");
    expect(h).toContain("the portfolio is flat");
  });
});
