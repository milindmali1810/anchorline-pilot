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
    expect(r.text).toMatch(/pilot not started yet/);
    expect(r.text).toMatch(/since records began \(first report\)/);
    expect(r.text).toMatch(/No portfolio snapshot recorded yet — equity, cash and P&L are UNKNOWN/);
    expect(r.text).toMatch(/No trades — why:\n  The pilot has not started/);
    expect(r.text).toMatch(/hosting: UNKNOWN \(not recorded\)/);
    expect(r.text).toMatch(/Total: ≥ \$0\.0000 \(5 components unknown\)/);
    expect(r.text.split("\n").length).toBeLessThan(60);
  });

  it("renders trades, P&L with defined denominators, positions, policy changes and costs", () => {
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
        closed: [{ symbol: "ACME", entry_qty: "50", entry_avg_price: "190.123", exit_avg_price: "195", realized_pnl: "243.85", exit_reason: "take_profit", closed_at: "2026-12-14T19:30:00Z" }],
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
    expect(t).toMatch(/Equity: \$100523\.10 \(start \$100000\.00\) · Cash: \$80000\.00/);
    expect(t).toMatch(/Daily P&L: \+\$123\.10 \(\+0\.12%\)¹ · Cumulative P&L: \+\$523\.10 \(\+0\.52%\)²/);
    expect(t).toMatch(/Completed trades: 4 of 20 target/);
    expect(t).toMatch(/BUY  ACME 50 @ \$190\.12 .* — 8-K: material contract with DoD/);
    expect(t).toMatch(/news: https:\/\/www\.sec\.gov/);
    expect(t).toMatch(/SELL ACME 50 @ \$195\.00 .* — exit: take_profit/);
    expect(t).toMatch(/realized \+\$243\.85, exit take_profit/);
    expect(t).toMatch(/BETA 20 sh @ \$40\.00 — sell by 2026-12-16 15:50 ET/);
    expect(t).toMatch(/v2 effective 2026-12-15 04:58 ET/);
    expect(t).toMatch(/Inbound email: 1 applied, 2 quarantined/);
    expect(t).toMatch(/\[medium\].*email_spoof_suspected/);
    expect(t).toMatch(/AI \(model API, 12 calls\): \$0\.0412/);
    expect(t).toMatch(/database: UNKNOWN/);
    expect(t).toMatch(/¹ Daily P&L = equity − broker's prior-close equity/);
    expect(t.split("\n").length).toBeLessThan(60);
    // HTML is escaped and links are clickable
    expect(r.html).toContain("&lt;2&gt;");
    expect(r.html).toContain('<a href="https://www.sec.gov/');
    expect(r.html).not.toContain("<2>");
  });

  it("shows the full buy reason, the plain exit explanation and why other ideas were not traded", () => {
    const r = renderDailyReport(
      base({
        asOf: new Date("2026-12-17T13:31:00Z"),
        periodStart: new Date("2026-12-16T13:31:00Z"),
        trades: [
          {
            side: "buy", symbol: "NDSN", qty: "17", avg_price: "324.92", at: "2026-12-16T15:01:31Z",
            rationale: 'earnings_beat (edgar:8-K, https://www.sec.gov/Archives/edgar/data/72331/000007233126000085/0000072331-26-000085-index.htm): "Adjusted earnings per diluted share were $3.52, also a quarterly record". Score 0.700202 >= threshold 0.58',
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
        activity: { newsEvents: 900, assessments: 170, candidates: 138, traded: 2, topRejects: [{ reason: "gates:magnitude_min", count: 30 }], bestScore: "0.77", bestThreshold: "0.58" },
      }),
    );
    const t = r.text;
    expect(t).toMatch(/BUY  NDSN 17 @ \$324\.92 .* — earnings_beat: "Adjusted earnings per diluted share were \$3\.52, also a quarterly record"\. Score 0\.700202 >= threshold 0\.58/);
    expect(t).toMatch(/SELL NDSN 17 @ \$318\.54 .* — exit: thesis_invalidated — NDSN: failed confirmation, price 318\.6 < event-reference 319\.9/);
    // no stored explanation (exits before 17 Dec 2026): the plain meaning of the code, never the internal note
    expect(t).toMatch(/SELL QBTS 583 @ \$8\.75 .* — exit: thesis_invalidated — the news case failed: the price fell back below its pre-news level/);
    expect(t).not.toMatch(/position p-2/);
    expect(t).toMatch(/Other ideas: 136 of 138 scored candidates not traded \(news items 900, assessed by the model 170\)\./);
    expect(t).toMatch(/Top rejection reasons: gates:magnitude_min \(30\)\./);
    expect(r.html).toContain("Other ideas: 136 of 138");
    expect(r.html).toContain("failed confirmation");
  });

  it("explains a no-trade day from candidate records", () => {
    const r = renderDailyReport(
      base({
        asOf: new Date("2026-12-16T13:30:00Z"),
        periodStart: new Date("2026-12-15T13:30:00Z"),
        activity: { newsEvents: 42, assessments: 17, candidates: 6, traded: 0, topRejects: [{ reason: "score_below_threshold", count: 4 }, { reason: "spread_too_wide", count: 2 }], bestScore: "0.612", bestThreshold: "0.65" },
      }),
    );
    expect(r.text).toMatch(/No trades — why:/);
    expect(r.text).toMatch(/News items ingested: 42 · assessed by the model: 17 · scored candidates: 6 · approved to trade: 0/);
    expect(r.text).toMatch(/Best candidate score 0\.612 vs threshold 0\.650/);
    expect(r.text).toMatch(/score_below_threshold \(4\)/);
    expect(r.text).not.toMatch(/pilot not started/);
  });

  it("caps long lists to stay skimmable", () => {
    const trades = Array.from({ length: 30 }, (_, i) => ({ side: "sell" as const, symbol: `S${i}`, qty: "1", avg_price: "10", at: "2026-12-15T15:00:00Z", rationale: null, exit_reason: "time_stop", news_url: null }));
    const r = renderDailyReport(base({ asOf: new Date("2026-12-15T13:30:00Z"), trades }));
    expect(r.text).toMatch(/\+18 more/);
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
