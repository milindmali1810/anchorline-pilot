// Fold 7: one client family's share, in plain words (the brief's representative family view).
import Link from "next/link";
import { connection } from "next/server";
import { D } from "@/lib/money";
import { getFamilyView } from "@/queries/family";
import { listFamilies, pilotClock } from "@/queries/dashboard";
import { fmtIst, fmtPct, fmtUsd } from "../../format";
import { ValueChart } from "../charts";
import { FamilyPicker } from "../client";
import { IconAlert, IconBriefcase, IconTrendUp } from "../icons";
import { load, num } from "../load";
import { CountUp, InView, Reveal } from "../motion";
import { CornerIcon, Delta, ErrorCard, HotWave, PanelTitle, Ticker } from "../ui";
import { Fold } from "./Fold";

export async function FamilyFold({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const sp = await searchParams;
  const fams = await load(listFamilies);
  if (!fams.ok) return <ErrorCard what="the family list" />;
  const options = fams.data;
  const wanted = typeof sp.f === "string" ? sp.f : null;
  const id = wanted && options.some((f) => f.id === wanted) ? wanted : (options[0]?.id ?? null);
  if (!id) return <ErrorCard what="the families" />;
  const r = await load(() => getFamilyView(id));
  if (!r.ok || !r.data) return <ErrorCard what="this family's share" />;
  const f = r.data;
  const clock = pilotClock(new Date());
  const points = f.series.map((p) => ({ t: new Date(p.t).getTime(), v: num(p.equity) }));
  const share = fmtPct(D(f.fraction).mul(100).toFixed(2), 2);

  return (
    <Fold
      id="family"
      who="For each client family"
      title={`${f.displayName}’s share`}
      sub={`Each of the 14 families owns part of the pilot portfolio. This family’s part is ${share}.`}
      action={<FamilyPicker options={options} value={id} />}
    >
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <Reveal className="card-hot p-5 pt-6">
            <HotWave />
            <PanelTitle className="relative">Your share is worth</PanelTitle>
            <p className="relative mt-3 text-[44px] leading-[48px] font-semibold tracking-tight">
              <CountUp to={num(f.value)} final={fmtUsd(f.value)} decimals={2} prefix="$" />
            </p>
            <p className="relative mt-2 flex flex-wrap items-center gap-2">
              <Delta abs={f.change?.abs ?? null} pct={f.change?.pct ?? null} size="lg" />
              <span className="text-[14px] text-ink-2">since the {fmtUsd(f.start)} start</span>
            </p>
            <p className="relative mt-4 border-t border-white/10 pt-4 text-[15px] leading-6">
              {clock.phase === "before"
                ? "Trading starts on Monday 14 December. Until then the money waits in cash."
                : clock.phase === "during"
                  ? "The system is buying and selling on its own for five US trading days."
                  : "The pilot has ended and everything has been sold."}{" "}
              <span className="text-ink-2">Pretend money at real prices: no real money is at risk.</span>
            </p>
          </Reveal>
          {f.illustrative ? (
            <Reveal delay={100} className="flex items-start gap-2.5 rounded-[12px] border border-white/[0.06] bg-white/[0.02] px-4 py-3 text-[13px] leading-5 text-ink-2">
              <IconAlert size={16} className="mt-0.5 shrink-0 text-brand" />
              <p>
                <strong className="text-ink">Illustrative split.</strong> The brief does not give each family’s real stake, so the portfolio is split equally (1/14 each). The trades
                and prices are real.
              </p>
            </Reveal>
          ) : null}
        </div>

        <div className="space-y-4 lg:col-span-7">
          <Reveal delay={80} className="card p-4 pt-6 sm:p-5 sm:pt-6">
            <PanelTitle>Value of this share</PanelTitle>
            {points.length > 1 ? (
              <InView height={220}>
                <ValueChart points={points} baseline={num(f.start)} pilotStart={new Date(clock.startAt).getTime()} height={200} />
              </InView>
            ) : (
              <p className="py-16 text-center text-ink-2">The chart fills in as values are recorded.</p>
            )}
          </Reveal>
          <div className="grid gap-4 sm:grid-cols-2">
            <Reveal delay={160} className="card p-4 pt-5 pb-16">
              <PanelTitle className="text-[11px]">Held for you now</PanelTitle>
              {f.holdings.length ? (
                <ul className="mt-3 space-y-2">
                  {f.holdings.slice(0, 3).map((h) => (
                    <li key={h.symbol} className="flex items-center gap-2.5 text-[14px]">
                      <Ticker symbol={h.symbol} size="sm" />
                      <span className="font-semibold">{h.symbol}</span>
                      <span className="tnum ml-auto font-semibold">{fmtUsd(h.familyAmount)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[14px] text-ink-2">All in cash right now.</p>
              )}
              <CornerIcon>
                <IconBriefcase size={18} />
              </CornerIcon>
            </Reveal>
            <Reveal delay={220} className="card p-4 pt-5 pb-16">
              <PanelTitle className="text-[11px]">Recent trades</PanelTitle>
              {f.activity.length ? (
                <ul className="mt-3 space-y-2">
                  {f.activity.slice(0, 3).map((a) => (
                    <li key={a.id}>
                      <Link href={`/karthik/trades/${a.id}`} className="block text-[13px] leading-5 text-ink no-underline hover:text-brand">
                        <span className="font-semibold">{a.sentence}</span>
                        <span className="block text-[12px] text-ink-2">{fmtIst(a.closedAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[14px] text-ink-2">None finished yet.</p>
              )}
              <CornerIcon>
                <IconTrendUp size={18} />
              </CornerIcon>
            </Reveal>
          </div>
        </div>
      </div>
    </Fold>
  );
}
