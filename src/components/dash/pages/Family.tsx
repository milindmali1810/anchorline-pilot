// Family view: one client family's share of the pilot portfolio, in plain words.
import Link from "next/link";
import { connection } from "next/server";
import { D } from "@/lib/money";
import { getFamilyView } from "@/queries/family";
import { listFamilies, pilotClock } from "@/queries/dashboard";
import { fmtIst, fmtPct, fmtUsd } from "../../format";
import { ValueChart } from "../charts";
import { FamilyPicker } from "../client";
import { IconAlert, IconBriefcase, IconTrendUp, IconUsers, IconZap } from "../icons";
import { load, num } from "../load";
import { Card, CardHead, Delta, Empty, ErrorCard, Ticker } from "../ui";

export async function FamilyPage({ familyId }: { familyId: string | null }) {
  await connection();
  const fams = await load(listFamilies);
  if (!fams.ok) return <ErrorCard what="the family list" />;
  const options = fams.data;
  const id = familyId && options.some((f) => f.id === familyId) ? familyId : (options[0]?.id ?? null);
  if (!id) return <Card className="p-8 text-center">No client families are set up.</Card>;
  const r = await load(() => getFamilyView(id));
  if (!r.ok) return <ErrorCard what="this family's share" />;
  const f = r.data;
  if (!f) return <ErrorCard what="this family's share" />;
  const clock = pilotClock(new Date());
  const points = f.series.map((p) => ({ t: new Date(p.t).getTime(), v: num(p.equity) }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[24px] leading-8 font-semibold">{f.displayName}</h1>
          <p className="text-[14px] text-ink-2">
            Your family’s {fmtPct(D(f.fraction).mul(100).toFixed(2), 2)} share of the Anchorline pilot portfolio
          </p>
        </div>
        <FamilyPicker options={options} value={id} />
      </div>

      {f.illustrative ? (
        <div role="note" className="flex items-start gap-3 rounded-[12px] border border-line bg-surface px-4 py-3 text-[14px] leading-5 text-ink-2">
          <IconAlert size={18} className="mt-0.5 shrink-0 text-brand" />
          <p>
            <strong className="text-ink">Illustrative split.</strong> The brief does not give each family’s real stake, so the pilot is shown split equally across the 14
            families (1/14 each). The trades and prices are real; only the split is an assumption.
          </p>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="px-5 pt-5">
            <p className="flex items-center gap-2 text-[14px] font-medium text-ink-2">
              <IconTrendUp size={16} className="text-brand" /> Your share is worth
            </p>
            <p className="tnum mt-1 text-[40px] leading-[44px] font-semibold tracking-tight">{fmtUsd(f.value)}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Delta abs={f.change?.abs ?? null} pct={f.change?.pct ?? null} size="lg" />
              <span className="text-[14px] text-ink-2">since your {fmtUsd(f.start)} start</span>
            </div>
            <p className="mt-1 text-[12px] text-ink-2">Last updated {fmtIst(f.snapshotAt)}</p>
          </div>
          <div className="px-3 pt-3 pb-4 sm:px-5">
            {points.length > 1 ? (
              <ValueChart points={points} baseline={num(f.start)} pilotStart={new Date(clock.startAt).getTime()} />
            ) : (
              <Empty icon={<IconTrendUp />} title="The chart fills in as values are recorded" />
            )}
          </div>
        </Card>

        <Card>
          <CardHead icon={<IconUsers size={18} />} title="In plain words" />
          <div className="space-y-3 px-5 pb-5 text-[15px] leading-6">
            <p>
              Your family started with <strong>{fmtUsd(f.start)}</strong> in the pilot.
            </p>
            <p>
              Today it is worth <strong>{fmtUsd(f.value)}</strong>, which is{" "}
              {f.change ? (
                D(f.change.abs).isZero() ? (
                  "the same as the start"
                ) : (
                  <>
                    <Delta abs={f.change.abs} size="sm" /> {D(f.change.abs).gt(0) ? "more" : "less"} than the start
                  </>
                )
              ) : (
                "not yet known"
              )}
              .
            </p>
            <p className="text-[14px] text-ink-2">
              {clock.phase === "before"
                ? "Trading starts on Monday 14 December. Until then the money waits in cash."
                : clock.phase === "during"
                  ? "The system buys and sells on its own for five US trading days."
                  : "The pilot has ended and everything has been sold."}
            </p>
            <p className="text-[14px] text-ink-2">This is a practice account with pretend money at real prices. No real money is at risk.</p>
          </div>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHead icon={<IconBriefcase size={18} />} title="What your share holds now" sub="Your part of each stock the portfolio owns" />
          {f.holdings.length ? (
            <ul className="divide-y divide-line pb-2">
              {f.holdings.map((h) => (
                <li key={h.symbol} className="flex items-center gap-3 px-5 py-3">
                  <Ticker symbol={h.symbol} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{h.symbol}</p>
                    <p className="line-clamp-2 text-[13px] text-ink-2">{h.reason}</p>
                  </div>
                  <div className="text-right">
                    <p className="tnum font-semibold">{fmtUsd(h.familyAmount)}</p>
                    <p className="text-[11px] text-ink-2">{h.amountBasis === "market" ? "current value" : h.amountBasis === "cost" ? "at cost" : ""}</p>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<IconBriefcase />} title="All in cash right now">
              Your share is fully in cash until the system buys a stock.
            </Empty>
          )}
        </Card>

        <Card>
          <CardHead icon={<IconZap size={18} />} title="Recent trades" sub="The last stocks bought and sold" />
          {f.activity.length ? (
            <ul className="divide-y divide-line pb-2">
              {f.activity.map((a) => (
                <li key={a.id}>
                  <Link href={`/karthik/trades/${a.id}`} className="flex items-start gap-3 px-5 py-3 text-ink no-underline hover:bg-surface-2 hover:no-underline">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{a.sentence}</p>
                      {a.headline ? <p className="line-clamp-1 text-[13px] text-ink-2">{a.headline}</p> : null}
                      <p className="text-[12px] text-ink-2">{fmtIst(a.closedAt)}</p>
                    </div>
                    {a.returnPct ? <Delta pct={a.returnPct} size="sm" /> : null}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<IconZap />} title="No finished trades yet">
              Each finished trade will appear here in one simple sentence.
            </Empty>
          )}
        </Card>
      </div>
    </div>
  );
}
