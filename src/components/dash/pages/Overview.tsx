// Overview: the page everyone lands on (Mr Anand's summary). Plain English first, numbers second.
import Link from "next/link";
import { connection } from "next/server";
import { IMMUTABLE } from "@/contracts/policy";
import { D } from "@/lib/money";
import { getKarthikOverview } from "@/queries/overview";
import { getOwnerSummary } from "@/queries/owner";
import { getLedger, type LedgerRow } from "@/queries/trades";
import { newsCounts, pilotClock, tradeStats, type PilotClock } from "@/queries/dashboard";
import { firstSentence, fmtIst, fmtNum, fmtPct, fmtSignedPct, fmtUsd } from "../../format";
import { Donut, ValueChart } from "../charts";
import { Countdown } from "../client";
import {
  IconAlert,
  IconBrain,
  IconBriefcase,
  IconCalendar,
  IconCoins,
  IconHelp,
  IconNews,
  IconPie,
  IconScale,
  IconShield,
  IconTarget,
  IconTrendUp,
  IconTrophy,
  IconWallet,
  IconZap,
} from "../icons";
import { load, num } from "../load";
import { Bar, Card, CardHead, Delta, Empty, ErrorCard, Pill, RowLink, Stat, StatusBadge, Ticker, cx } from "../ui";

const PALETTE = ["var(--cat-1)", "var(--cat-2)", "var(--cat-3)", "var(--cat-4)", "var(--cat-5)", "var(--cat-6)"];

export async function Overview() {
  await connection();
  const now = new Date();
  const clock = pilotClock(now);
  const [k, o, l, n] = await Promise.all([load(getKarthikOverview), load(getOwnerSummary), load(getLedger), load(newsCounts)]);
  if (!k.ok) return <ErrorCard what="the portfolio" />;
  const ov = k.data;
  const ledger = l.ok ? l.data : [];
  const stats = tradeStats(ledger);
  const points = ov.series.map((p) => ({ t: new Date(p.t).getTime(), v: num(p.equity) }));

  // Broker figures only (cash + each position's market value), so the slices always add up to the account.
  const slices = [
    { name: "Cash", value: num(ov.cash), color: "var(--baseline)" },
    ...ov.open.filter((p) => p.marketValue !== null).map((p, i) => ({ name: p.symbol, value: num(p.marketValue), color: PALETTE[i % PALETTE.length] })),
  ].filter((s) => s.value > 0);
  const sliceTotal = slices.reduce((s, x) => s + x.value, 0);

  return (
    <div className="space-y-6">
      <h1 className="sr-only">Overview of the Anchorline paper-trading pilot</h1>
      <PilotBanner clock={clock} news={n.ok ? n.data : null} />

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="flex flex-wrap items-end justify-between gap-4 px-5 pt-5">
            <div>
              <p className="flex items-center gap-2 text-[14px] font-medium text-ink-2">
                <IconTrendUp size={16} className="text-brand" /> Portfolio value
              </p>
              <p className="tnum mt-1 text-[40px] leading-[44px] font-semibold tracking-tight sm:text-[46px] sm:leading-[52px]">{fmtUsd(ov.equity)}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="flex items-center gap-2">
                  <Delta abs={ov.totalReturn?.abs ?? null} pct={ov.totalReturn?.pct ?? null} size="lg" />
                  <span className="text-[14px] text-ink-2">since the $100,000 start</span>
                </span>
                <span className="flex items-center gap-2">
                  <Delta abs={ov.today?.abs ?? null} pct={ov.today?.pct ?? null} size="sm" />
                  <span className="text-[13px] text-ink-2">today</span>
                </span>
              </div>
            </div>
          </div>
          {o.ok ? <p className="mx-5 mt-4 rounded-[12px] bg-surface-2 px-4 py-3 text-[15px] leading-6 text-ink">{o.data.verdict}</p> : null}
          <div className="px-3 pt-3 pb-4 sm:px-5">
            {points.length > 1 ? (
              <ValueChart points={points} baseline={IMMUTABLE.initialCapitalUsd} pilotStart={new Date(clock.startAt).getTime()} />
            ) : (
              <Empty icon={<IconTrendUp />} title="The value chart fills in as the broker reports values">It updates every minute while the system runs.</Empty>
            )}
          </div>
        </Card>

        <Card>
          <CardHead icon={<IconPie size={18} />} title="Where the money is" sub="Cash versus the stocks held right now" />
          <div className="px-5 pb-5">
            {slices.length ? (
              <>
                <Donut slices={slices} center={fmtUsd(String(sliceTotal), 0)} centerSub="total value" size={190} />
                <ul className="mt-4 space-y-2">
                  {slices.map((s) => (
                    <li key={s.name} className="flex items-center gap-2 text-[14px]">
                      <span className="size-3 shrink-0 rounded-[4px]" style={{ background: s.color }} aria-hidden="true" />
                      <span className="font-medium">{s.name}</span>
                      <span className="tnum ml-auto text-ink-2">{fmtUsd(String(s.value), 0)}</span>
                      <span className="tnum w-14 text-right font-semibold">{sliceTotal ? `${((s.value / sliceTotal) * 100).toFixed(1)}%` : "—"}</span>
                    </li>
                  ))}
                </ul>
                <Link href="/karthik/holdings" className="mt-4 inline-block text-[14px] font-semibold">
                  See every holding →
                </Link>
              </>
            ) : (
              <Empty icon={<IconWallet />} title="Nothing recorded yet" />
            )}
          </div>
        </Card>
      </div>

      <section aria-label="Key numbers" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          icon={<IconWallet size={16} />}
          label="Cash available"
          tip="Money not invested in any stock. The rules say the account must never run out of cash and must keep a reserve."
          value={fmtUsd(ov.cash, 0)}
          sub={ov.cashPct ? `${fmtPct(ov.cashPct, 1)} of the portfolio · reserve ${ov.cashReservePct ?? "?"}%` : undefined}
        />
        <Stat
          icon={<IconTarget size={16} />}
          label="Completed trades"
          tip="A completed trade is one stock bought and then sold. The committee wants at least 20 by the end of the pilot, but only with good reasons."
          value={
            <>
              {ov.completed}
              <span className="text-[18px] text-ink-2"> / {ov.target}</span>
            </>
          }
          sub={`${stats.open} open now · ${stats.skipped} opportunities skipped`}
          href="/karthik"
        >
          <Bar value={ov.completed} max={ov.target} label="Completed trades towards the goal of 20" />
        </Stat>
        <Stat
          icon={<IconTrophy size={16} />}
          label="Trades that made money"
          tip="Of the trades that are finished, how many sold for more than they cost."
          value={stats.winRatePct === null ? "—" : `${stats.winRatePct}%`}
          sub={stats.closed ? `${stats.wins} won · ${stats.losses} lost of ${stats.closed} finished` : "No finished trades yet"}
          href="/karthik"
        />
        <Stat
          icon={<IconCoins size={16} />}
          label="Profit from finished trades"
          tip="Money made or lost on stocks already sold. Stocks still held are not counted until they are sold."
          value={<Delta abs={stats.realized} size="lg" className="text-[26px] leading-8" />}
          sub={stats.avgReturnPct ? `Average ${fmtSignedPct(stats.avgReturnPct)} per trade` : "Counts once a stock is sold"}
          href="/karthik"
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHead
            icon={<IconShield size={18} />}
            title="Are the safety rules being followed?"
            sub="Checked against the latest numbers from the broker"
            action={
              <Link href="/karthik/rules" className="text-[14px] font-semibold">
                All rules →
              </Link>
            }
          />
          <ul className="divide-y divide-line px-5 pb-3">
            {(o.ok ? o.data.rules : []).map((r) => (
              <li key={r.rule} className="flex items-start gap-3 py-3">
                <StatusBadge tone={r.state}>{r.state === "ok" ? "OK" : r.state === "warning" ? "Watch" : r.state === "critical" ? "Broken" : "Unknown"}</StatusBadge>
                <div className="min-w-0">
                  <p className="font-semibold">{r.rule}</p>
                  <p className="text-[14px] leading-5 text-ink-2">{r.text}</p>
                </div>
              </li>
            ))}
            {ov.largest && ov.capPct !== null ? (
              <li className="py-3">
                <p className="mb-2 text-[14px] text-ink-2">
                  Biggest single stock: <strong className="text-ink">{ov.largest.symbol}</strong> at {fmtPct(ov.largest.pct, 1)} (limit {ov.capPct}%)
                </p>
                <Bar value={num(ov.largest.pct)} max={Math.max(ov.capPct * 1.2, num(ov.largest.pct))} marker={ov.capPct} tone={D(ov.largest.pct).gt(ov.capPct) ? "loss" : "gain"} label="Largest position against the cap" />
              </li>
            ) : null}
          </ul>
        </Card>

        <Card>
          <CardHead
            icon={<IconZap size={18} />}
            title="Latest activity"
            sub="What the system bought, sold or chose to skip, and why"
            action={
              <Link href="/karthik" className="text-[14px] font-semibold">
                Every trade →
              </Link>
            }
          />
          <Activity rows={ledger} />
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHead icon={<IconBriefcase size={18} />} title="Held right now" sub="Each stock must be sold within 3 trading days" />
          {ov.open.length ? (
            <ul className="divide-y divide-line pb-2">
              {ov.open.map((p) => (
                <li key={p.id}>
                  <RowLink href={`/karthik/trades/${p.id}`} className="px-5 py-3">
                    <Ticker symbol={p.symbol} />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{p.symbol}</p>
                      <p className="truncate text-[13px] text-ink-2">{p.headline ?? firstSentence(p.rationale, 90)}</p>
                    </div>
                    <div className="text-right">
                      <Delta abs={p.unrealizedPl} size="sm" />
                      <p className={cx("text-[12px]", p.countdown?.level === "critical" ? "text-loss-ink" : p.countdown?.level === "warning" ? "text-warn-ink" : "text-ink-2")}>
                        {p.holdingDay ? `Day ${p.holdingDay} of 3 · ` : ""}
                        {p.countdown?.label ?? ""}
                      </p>
                    </div>
                  </RowLink>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<IconBriefcase />} title="No stocks held right now">
              {clock.phase === "before" ? "Buying starts when the pilot opens on Monday 14 December." : "All money is in cash until the next strong news signal."}
            </Empty>
          )}
        </Card>

        <Card>
          <CardHead icon={<IconTrophy size={18} />} title="Best and worst trade so far" sub="Ranked by percentage return" />
          <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2">
            <BestWorst label="Best trade" row={stats.best} tone="gain" />
            <BestWorst label="Worst trade" row={stats.worst} tone="loss" />
          </div>
          {o.ok ? (
            <div className="mx-5 mb-5 flex items-center gap-3 rounded-[12px] bg-surface-2 px-4 py-3">
              <IconCoins size={18} className="text-brand" />
              <p className="text-[14px] leading-5">
                Running the system has cost <strong className="tnum">{fmtUsd(o.data.costToDate, 2)}</strong> so far
                {o.data.costHasUnknown ? " (some costs not yet known)" : ""}.{" "}
                <Link href="/karthik/costs" className="font-semibold">
                  Cost by day →
                </Link>
              </p>
            </div>
          ) : null}
        </Card>
      </div>

      <HowItWorks />
      <Glossary />
    </div>
  );
}

function PilotBanner({ clock, news }: { clock: PilotClock; news: { total: number; last24h: number; sources: number } | null }) {
  const title =
    clock.phase === "before" ? "The pilot starts Monday 14 December" : clock.phase === "during" ? `Pilot day ${clock.day ?? "?"} of 5` : "The pilot has finished";
  const body =
    clock.phase === "before"
      ? "Trading begins at 8:00 pm India time (9:30 am in New York). Until then the system reads the news every minute but invests nothing."
      : clock.phase === "during"
        ? clock.marketOpen
          ? "The US market is open. The system is reading news and trading on its own; nobody presses a button."
          : "The US market is closed. The system keeps reading news and will act at the next open."
        : "Everything was sold by 18 December. The numbers below are the final result.";
  return (
    <section
      aria-label="Pilot status"
      className="overflow-hidden rounded-[18px] bg-[linear-gradient(120deg,#1b2b5a_0%,#2f5bd3_60%,#4b7bec_100%)] text-white shadow-[0_10px_30px_rgba(31,64,175,0.25)]"
    >
      <div className="flex flex-wrap items-center gap-6 px-6 py-5">
        <div className="min-w-0 flex-[1_1_380px]">
          <p className="flex items-center gap-2 text-[13px] font-semibold tracking-wide text-white/80 uppercase">
            <IconCalendar size={16} /> 14–18 December 2026 · 5 US trading days
          </p>
          <p className="mt-1 text-[24px] leading-8 font-semibold">{title}</p>
          <p className="mt-1 max-w-2xl text-[15px] leading-6 text-white/85">{body}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          {clock.phase === "before" ? (
            <BannerStat label="Starts in" value={<Countdown to={clock.startAt} />} />
          ) : clock.phase === "during" ? (
            <BannerStat label="Must be all cash in" value={<Countdown to={clock.endAt} />} />
          ) : null}
          {news ? <BannerStat label="News items read" value={<span className="tnum">{fmtNum(news.total, 0)}</span>} sub={`${fmtNum(news.last24h, 0)} in the last 24 h`} /> : null}
          {news ? <BannerStat label="News sources" value={<span className="tnum">{news.sources}</span>} sub="filings, wires, market news" /> : null}
        </div>
      </div>
    </section>
  );
}

function BannerStat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div className="min-w-[132px] rounded-[14px] bg-white/12 px-4 py-3 ring-1 ring-white/20 backdrop-blur">
      <p className="text-[12px] font-semibold text-white/75 uppercase">{label}</p>
      <p className="mt-0.5 text-[22px] leading-7 font-semibold">{value}</p>
      {sub ? <p className="text-[12px] text-white/75">{sub}</p> : null}
    </div>
  );
}

function Activity({ rows }: { rows: LedgerRow[] }) {
  const recent = [...rows].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 7);
  if (!recent.length)
    return (
      <Empty icon={<IconNews />} title="No decisions yet">
        Each buy, sell or skipped opportunity will appear here with its reason.
      </Empty>
    );
  return (
    <ol className="divide-y divide-line pb-2">
      {recent.map((r) => {
        const verb =
          r.status === "open" ? { t: "Bought", tone: "brand" as const } : r.status === "closed" ? { t: "Bought & sold", tone: "neutral" as const } : r.status === "rejected" ? { t: "Skipped", tone: "warn" as const } : { t: "Cancelled", tone: "neutral" as const };
        return (
          <li key={`${r.status}-${r.id}`}>
            <RowLink href={`/karthik/trades/${r.id}`} className="px-5 py-3">
              <Ticker symbol={r.symbol} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{r.symbol}</span>
                  <Pill tone={verb.tone}>{verb.t}</Pill>
                  <span className="text-[12px] text-ink-2">{fmtIst(r.at)}</span>
                </div>
                <p className="truncate text-[13px] text-ink-2">{firstSentence(r.reason, 120)}</p>
              </div>
              {r.status === "closed" || r.status === "open" ? <Delta abs={r.pnl} size="sm" /> : null}
            </RowLink>
          </li>
        );
      })}
    </ol>
  );
}

function BestWorst({ label, row, tone }: { label: string; row: LedgerRow | null; tone: "gain" | "loss" }) {
  if (!row)
    return (
      <div className="rounded-[12px] border border-dashed border-line p-4">
        <p className="text-[13px] font-medium text-ink-2">{label}</p>
        <p className="mt-1 text-[14px] text-ink-2">Shows once trades are finished.</p>
      </div>
    );
  return (
    <Link href={`/karthik/trades/${row.id}`} className={cx("lift block rounded-[12px] border p-4 text-ink no-underline hover:no-underline", tone === "gain" ? "border-gain/30 bg-gain-soft/50" : "border-loss/30 bg-loss-soft/50")}>
      <p className="text-[13px] font-medium text-ink-2">{label}</p>
      <div className="mt-2 flex items-center gap-3">
        <Ticker symbol={row.symbol} size="sm" />
        <div>
          <p className="font-semibold">{row.symbol}</p>
          <Delta abs={row.pnl} pct={row.pnlPct} size="sm" />
        </div>
      </div>
      {row.headline ? <p className="mt-2 line-clamp-2 text-[13px] leading-5 text-ink-2">{row.headline}</p> : null}
    </Link>
  );
}

function HowItWorks() {
  const steps = [
    { icon: <IconNews size={20} />, title: "1. Reads the news", text: "Company filings (SEC), press-release wires and market news, every minute." },
    { icon: <IconBrain size={20} />, title: "2. AI judges it", text: "An AI model says what the news means for the stock and quotes the evidence." },
    { icon: <IconScale size={20} />, title: "3. Rules decide", text: "Fixed code scores it and checks every safety rule. The AI can never place a trade." },
    { icon: <IconZap size={20} />, title: "4. Buys, then sells", text: "It buys with a protective stop and sells within 3 trading days. It learns which sources to trust." },
  ];
  return (
    <section aria-labelledby="how" className="card p-5">
      <h2 id="how" className="text-[17px] font-semibold">
        How the system works
      </h2>
      <p className="text-[14px] text-ink-2">It runs on its own, every minute, with nobody at the desk.</p>
      <ol className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((s) => (
          <li key={s.title} className="rounded-[14px] bg-surface-2 p-4">
            <span className="grid size-10 place-items-center rounded-[12px] bg-surface text-brand shadow-[var(--shadow-card)]">{s.icon}</span>
            <p className="mt-3 font-semibold">{s.title}</p>
            <p className="mt-1 text-[14px] leading-5 text-ink-2">{s.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Glossary() {
  const terms = [
    ["Paper trading", "Practice trading with pretend money at real market prices. No real money is ever at risk."],
    ["Position / holding", "A stock the system currently owns."],
    ["Profit and loss (P&L)", "How much a trade made (green, ▲) or lost (red, ▼)."],
    ["Stop-loss", "An automatic sell order that limits the loss if the price falls a set amount (here 3%)."],
    ["Take-profit", "An automatic sell when the price has risen a set amount (here 6%)."],
    ["Score and threshold", "Each news item gets a score from 0 to 1. The system only buys when the score clears the threshold."],
    ["Source trust", "How much the system believes a news source. It goes down when a source's trades lose money."],
  ];
  return (
    <details className="card group p-5">
      <summary className="flex cursor-pointer list-none items-center gap-3 font-semibold">
        <IconHelp size={18} className="text-brand" /> New to trading? What the words mean
        <span className="ml-auto text-[13px] font-medium text-brand group-open:hidden">Show</span>
        <span className="ml-auto hidden text-[13px] font-medium text-brand group-open:inline">Hide</span>
      </summary>
      <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
        {terms.map(([t, d]) => (
          <div key={t}>
            <dt className="font-semibold">{t}</dt>
            <dd className="text-[14px] leading-5 text-ink-2">{d}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 flex items-center gap-2 text-[13px] text-ink-2">
        <IconAlert size={14} /> Learning exercise. Nothing here is investment advice.
      </p>
    </details>
  );
}
