// Fold 1 (Mr Anand): how the portfolio is doing, in one screen.
import { connection } from "next/server";
import { Fragment } from "react";
import { IMMUTABLE } from "@/contracts/policy";
import { getKarthikOverview } from "@/queries/overview";
import { getOwnerSummary } from "@/queries/owner";
import { getLedger } from "@/queries/trades";
import { newsCounts, pilotClock, tradeStats } from "@/queries/dashboard";
import { fmtNum, fmtUsd } from "../../format";
import { ValueChart } from "../charts";
import { Countdown } from "../client";
import { IconCalendar, IconChevronRight, IconNews, IconTrendUp } from "../icons";
import { load, num } from "../load";
import { CountUp, GrowBar, InView, Reveal } from "../motion";
import { CornerIcon, Delta, ErrorCard, HotWave, InfoTip, PanelTitle } from "../ui";

export async function OverviewFold() {
  await connection();
  const clock = pilotClock(new Date());
  const [k, o, l, n] = await Promise.all([load(getKarthikOverview), load(getOwnerSummary), load(getLedger), load(newsCounts)]);
  if (!k.ok) return <ErrorCard what="the portfolio" />;
  const ov = k.data;
  const stats = tradeStats(l.ok ? l.data : []);
  const points = ov.series.map((p) => ({ t: new Date(p.t).getTime(), v: num(p.equity) }));
  const cost = o.ok ? o.data.costToDate : null;

  const kpis = [
    {
      label: "Trades done",
      value: (
        <>
          <CountUp to={ov.completed} final={String(ov.completed)} />
          <span className="text-[15px] text-ink-3"> / {ov.target}</span>
        </>
      ),
      foot: (
        <div className="mx-auto mt-2 h-1 w-20 rounded-full bg-white/10">
          <GrowBar pct={(ov.completed / Math.max(1, ov.target)) * 100} className="bg-brand" delay={300} />
        </div>
      ),
    },
    {
      label: "Won",
      value: stats.winRatePct === null ? "—" : <CountUp to={Number(stats.winRatePct)} final={`${stats.winRatePct}%`} suffix="%" />,
      foot: <p className="mt-1 text-[12px] text-ink-3">{stats.closed ? `${stats.wins} of ${stats.closed} sold` : "none sold yet"}</p>,
    },
    {
      label: "Cost",
      tip: "What the system has cost to run so far: AI usage is measured on every call; hosting, database and email are on free tiers.",
      value: cost === null ? "—" : fmtUsd(cost, 2),
      foot: <p className="mt-1 text-[12px] text-ink-3">to run, so far</p>,
    },
  ];

  return (
    <section id="overview" aria-labelledby="overview-title" className="fold relative flex flex-col justify-center py-10 lg:py-12">
      <div aria-hidden="true" className="hero-glow pointer-events-none absolute inset-x-[-10vw] inset-y-0 -z-10" />
      <div className="grid items-stretch gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-5 lg:col-span-5">
          <Reveal className="card-hot p-6 sm:p-7">
            <HotWave />
            <div className="relative">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] font-semibold tracking-[0.14em] text-brand uppercase">For Mr Anand · the owner</p>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/40 bg-black/30 px-2.5 py-0.5 text-[12px] font-semibold text-brand-ink">
                  <IconCalendar size={13} />
                  {clock.phase === "before" ? (
                    <>
                      Pilot starts in <Countdown to={clock.startAt} />
                    </>
                  ) : clock.phase === "during" ? (
                    <>
                      Day {clock.day ?? "?"} of 5 · flat in <Countdown to={clock.endAt} />
                    </>
                  ) : (
                    "Pilot finished"
                  )}
                </span>
              </div>
              <h1 id="overview-title" className="mt-5 text-[14px] font-medium tracking-[0.04em] text-ink-2">
                Portfolio value
              </h1>
              <p className="mt-1 text-[46px] leading-[50px] font-semibold tracking-tight sm:text-[58px] sm:leading-[62px]">
                <CountUp to={num(ov.equity)} final={fmtUsd(ov.equity)} decimals={2} prefix="$" />
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="flex items-center gap-2">
                  <Delta abs={ov.totalReturn?.abs ?? null} pct={ov.totalReturn?.pct ?? null} size="lg" />
                  <span className="text-[13px] text-ink-2">since the $100,000 start</span>
                </span>
                <span className="flex items-center gap-2">
                  <Delta abs={ov.today?.abs ?? null} size="sm" />
                  <span className="text-[13px] text-ink-2">today</span>
                </span>
              </div>
              {o.ok ? <p className="mt-4 max-w-md text-[15px] leading-6 text-ink">{o.data.verdict}</p> : null}
            </div>
          </Reveal>

          {/* Three readings joined by a wire, as in a signal chain. */}
          <div className="flex items-stretch">
            {kpis.map((c, i) => (
              <Fragment key={c.label}>
                {i > 0 ? <span aria-hidden="true" className="wire wire-x w-3 shrink-0 self-center sm:w-5" /> : null}
                <Reveal delay={200 + i * 80} className="card min-w-0 flex-1 px-2 pt-4 pb-3 text-center">
                  <PanelTitle className="text-[10px] tracking-[0.14em] sm:text-[11px]">
                    {c.label}
                    {c.tip ? <InfoTip text={c.tip} /> : null}
                  </PanelTitle>
                  <p className="tnum mt-2 text-[22px] leading-7 font-semibold">{c.value}</p>
                  {c.foot}
                </Reveal>
              </Fragment>
            ))}
          </div>

          <Reveal delay={420}>
            <a
              href="#trades"
              className="press group inline-flex min-h-11 items-center gap-2 rounded-full bg-brand px-5 text-[15px] font-semibold text-page no-underline shadow-[0_0_24px_rgba(94,224,143,0.35)] hover:no-underline"
            >
              See every trade and why
              <IconChevronRight size={16} className="transition-transform group-hover:translate-x-0.5" />
            </a>
          </Reveal>
        </div>

        <Reveal delay={150} className="card flex flex-col p-5 pt-6 lg:col-span-7">
          <PanelTitle>Value since the $100,000 start</PanelTitle>
          <div className="mt-3 flex-1">
            {points.length > 1 ? (
              <InView height={340}>
                <ValueChart points={points} baseline={IMMUTABLE.initialCapitalUsd} pilotStart={new Date(clock.startAt).getTime()} height={300} />
              </InView>
            ) : (
              <p className="py-24 text-center text-ink-2">The chart fills in as the broker reports values.</p>
            )}
          </div>
          {n.ok ? (
            <p className="mt-3 flex min-h-10 items-center gap-2 border-t border-white/[0.06] pt-3 pr-14 text-[13px] text-ink-2">
              <IconNews size={15} className="shrink-0 text-brand" />
              <span>
                Read <strong className="tnum text-ink">{fmtNum(n.data.total, 0)}</strong> news items from {n.data.sources} sources ({fmtNum(n.data.last24h, 0)} in the last 24 hours).
              </span>
            </p>
          ) : null}
          <CornerIcon>
            <IconTrendUp size={18} />
          </CornerIcon>
        </Reveal>
      </div>
    </section>
  );
}
