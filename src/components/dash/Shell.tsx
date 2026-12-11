// App shell for every dashboard page: brand, paper-money badge, live market clock, data time,
// and the switch between the three views (owner overview, Karthik's trading desk, family view).
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { fixturesPresent } from "@/queries/common";
import { dataFreshness } from "@/queries/freshness";
import { pilotClock } from "@/queries/dashboard";
import { LiveUpdated, MarketClock, PersonaNav } from "./client";
import { IconAlert, IconLogo } from "./icons";
import { SkeletonBlock } from "./ui";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-line bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/80">
        <div className="mx-auto flex max-w-[1320px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 lg:px-8">
          <Link href="/" className="flex items-center gap-2.5 text-ink no-underline hover:no-underline">
            <IconLogo size={32} />
            <span className="flex flex-col leading-tight">
              <span className="text-[16px] font-semibold tracking-tight">Anchorline Capital</span>
              <span className="text-[12px] text-ink-2">AI news-trading pilot · 14–18 Dec 2026</span>
            </span>
          </Link>
          <span
            className="inline-flex items-center rounded-full bg-warn-soft px-2.5 py-0.5 text-[12px] leading-5 font-semibold text-warn-ink"
            title="Pretend money on an Alpaca paper account. Prices are real; no real money is used."
          >
            Paper money · real prices
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
            <Suspense fallback={<SkeletonBlock className="h-7 w-64 rounded-full" />}>
              <HeaderStatus />
            </Suspense>
          </div>
        </div>
        <div className="mx-auto max-w-[1320px] px-4 pb-3 lg:px-8">
          <PersonaNav />
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1320px] flex-1 px-4 pt-6 pb-16 lg:px-8">
        <Suspense fallback={null}>
          <TestDataNotice />
        </Suspense>
        {children}
      </main>
      <footer className="border-t border-line bg-surface">
        <div className="mx-auto flex max-w-[1320px] flex-wrap gap-x-6 gap-y-1 px-4 py-5 text-[13px] leading-5 text-ink-2 lg:px-8">
          <span>Every number here comes from the system’s own records and the broker’s paper account. Nothing is made up or estimated without saying so.</span>
          <span>Times are India time (IST); New York time (ET) is shown where it matters. Learning exercise, not investment advice.</span>
        </div>
      </footer>
    </div>
  );
}

async function HeaderStatus() {
  await connection();
  const clock = pilotClock(new Date());
  let at: string | null = null;
  try {
    at = (await dataFreshness()).snapshotAt;
  } catch {
    at = null;
  }
  return (
    <>
      <MarketClock open={clock.marketOpen} nextChangeAt={clock.nextChangeAt} />
      <LiveUpdated at={at} />
    </>
  );
}

/** Shown only when the database holds rows written by the dev fixture script (never in production). */
async function TestDataNotice() {
  await connection();
  let present = false;
  try {
    present = await fixturesPresent();
  } catch {
    present = false;
  }
  if (!present) return null;
  return (
    <div role="note" className="mb-6 flex items-start gap-3 rounded-[12px] border border-warning/50 bg-warn-soft px-4 py-3 text-[14px] leading-5 text-warn-ink">
      <IconAlert size={18} className="mt-0.5 shrink-0" />
      <p>
        <strong>Test data shown.</strong> This database contains practice rows marked “[FIXTURE]” or “[DEV TEST]”. They are not pilot trades. The
        live pilot database has none.
      </p>
    </div>
  );
}
