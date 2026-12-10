// /family: one family's ILLUSTRATIVE share. Plain language, no jargon, no internals (DESIGN.md §6).
import type { FamilyVM } from "@/queries/family";
import { ValuePanel } from "../charts/panels";
import { firstSentence, fmtIst, fmtUsd } from "../format";
import { StatusIcon } from "../ui/icons";
import { Delta, EmptyState, Mono, Section, Skeleton } from "../ui/primitives";

/** Not dismissible; shown before any figure. */
export function IllustrativeBanner({ start }: { start: string }) {
  return (
    <div role="note" className="mt-4 flex gap-2 rounded-md border border-line border-l-4 border-l-brand bg-surface px-4 py-3">
      <StatusIcon level="unknown" className="mt-0.5" />
      <p>
        <strong className="font-semibold">Illustrative view:</strong> this family’s share is shown as an equal 1/14 of the pilot’s
        $100,000 paper portfolio ({fmtUsd(start)} at start). No real money is invested.
      </p>
    </div>
  );
}

export function FamilyView({ d }: { d: FamilyVM }) {
  return (
    <>
      <IllustrativeBanner start={d.start} />
      <div className="pt-6 pb-2">
        <h1 className="font-serif text-[24px] leading-[30px] font-semibold sm:text-[28px] sm:leading-[34px]">{d.displayName}: your illustrative share</h1>
      </div>

      <section aria-label="Share value" className="rounded-md border border-line bg-surface px-4 py-4">
        <p className="text-[12px] leading-4 font-medium text-ink-2">Value of the share now</p>
        <p className="tnum mt-1 text-[24px] leading-7 font-medium">{d.value ? fmtUsd(d.value) : "Not available yet"}</p>
        <p className="mt-1">
          {d.change ? (
            <>
              <Delta abs={d.change.abs} pct={d.change.pct} size="md" /> <span className="text-ink-2">since 14 Dec (started at {fmtUsd(d.start)})</span>
            </>
          ) : (
            <span className="text-ink-2">The pilot starts on Monday 14 December 2026. The value will show from the first trading evening.</span>
          )}
        </p>
        {d.snapshotAt ? <p className="mt-1 text-[12px] text-ink-2">As of {fmtIst(d.snapshotAt)}</p> : null}
      </section>

      <Section id="chart" title="How the share has moved" className="mt-6">
        <ValuePanel
          title="Value of this family's share, 14–18 Dec 2026"
          series={d.series}
          baseline={d.start}
          baselineLabel={`${fmtUsd(d.start)} at start`}
          valueLabel="Share value"
          emptyText="Nothing to show yet. The line starts at the first trading evening, Monday 14 December 2026."
        />
      </Section>

      <Section id="holdings" title="What the pilot holds now" description="Your share of each company the pilot owns, and why it was bought.">
        {d.holdings.length === 0 ? (
          <EmptyState title="Nothing held right now">The pilot buys only after news it judges important. Each holding is sold within three trading days.</EmptyState>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {d.holdings.map((h) => (
              <li key={h.symbol} className="px-4 py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <Mono>{h.symbol}</Mono>
                  <span className="tnum">
                    {h.familyAmount ? fmtUsd(h.familyAmount) : "Amount not known yet"}
                    {h.amountBasis === "cost" ? <span className="text-[12px] text-ink-2"> (purchase value)</span> : null}
                  </span>
                </div>
                <p className="mt-1 text-ink-2">{firstSentence(h.reason, 200)}</p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="activity" title="Recent activity" description="The last five completed trades.">
        {d.activity.length === 0 ? (
          <EmptyState title="No trades yet — the pilot starts 14 Dec 2026">Each completed trade will be described here in one sentence, with the news behind it.</EmptyState>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line bg-surface">
            {d.activity.map((a) => (
              <li key={a.id} className="px-4 py-3">
                <p className="font-medium">{a.sentence}</p>
                {a.headline ? <p className="mt-1 text-ink-2">News: {a.headline}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="how" title="How this share is calculated">
        <p className="max-w-3xl">
          The pilot runs one $100,000 paper portfolio for all 14 client families. For illustration only, each family is shown an equal
          1/14 part of it: the portfolio’s value multiplied by 1/14. Prices are real; the money is simulated. This is not investment
          advice. For questions, contact Anchorline Capital.
        </p>
      </Section>
    </>
  );
}

export function FamilySkeleton() {
  return (
    <div aria-busy="true" className="space-y-4 pt-4">
      <span className="sr-only">Loading your view…</span>
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-8 w-72" />
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-[300px] w-full" />
    </div>
  );
}
