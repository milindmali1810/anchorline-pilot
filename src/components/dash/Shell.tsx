// App shell: one sticky bar with the brand, the section nav (jumps to each fold) and the market clock.
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { fixturesPresent } from "@/queries/common";
import { dataFreshness } from "@/queries/freshness";
import { pilotClock } from "@/queries/dashboard";
import { LiveUpdated, MarketClock } from "./client";
import { IconLogo } from "./icons";
import { SectionNav, SectionNavFallback } from "./motion";
import { SkeletonBlock } from "./ui";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <Suspense fallback={null}>
        <TestDataStrip />
      </Suspense>
      <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-page/75 backdrop-blur-md">
        <div className="mx-auto flex h-[var(--nav-h)] max-w-[1320px] items-center gap-3 px-4 lg:px-8">
          <Link href="/" className="flex shrink-0 items-center gap-2 text-ink no-underline hover:no-underline" aria-label="Anchorline Capital, back to the top">
            <IconLogo size={30} />
            <span className="hidden text-[15px] font-semibold tracking-tight md:inline">Anchorline</span>
          </Link>
          <div className="min-w-0 flex-1 md:flex md:justify-center">
            <Suspense fallback={<SectionNavFallback />}>
              <SectionNav />
            </Suspense>
          </div>
          <div className="hidden shrink-0 items-center gap-2 lg:flex">
            <Suspense fallback={<SkeletonBlock className="h-7 w-40 rounded-full" />}>
              <HeaderStatus />
            </Suspense>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1320px] flex-1 overflow-x-clip px-4 lg:px-8">
        {children}
      </main>
      <footer className="border-t border-white/[0.06]">
        <p className="mx-auto max-w-[1320px] px-4 py-4 text-[13px] leading-5 text-ink-2 lg:px-8">
          Paper money at real prices: no real money is at risk. Every number comes from the system’s records and the broker’s paper account. Times in India time (IST).
        </p>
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
async function TestDataStrip() {
  await connection();
  let present = false;
  try {
    present = await fixturesPresent();
  } catch {
    present = false;
  }
  if (!present) return null;
  return (
    <div role="note" className="bg-warn-soft px-4 py-1.5 text-center text-[13px] leading-5 text-warn-ink">
      <strong>Test data.</strong> Rows marked “[FIXTURE]” or “[DEV TEST]” are practice records, not pilot trades. The live pilot database has none.
    </div>
  );
}
