import { PaperTag } from "@/components/ui/primitives";

// Neutral landing page (D11): explains the pilot and how access works. Static; shows no data.
export default function Home() {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex min-h-14 max-w-[1440px] flex-wrap items-center gap-4 px-3 py-2 sm:px-4 lg:px-6">
          <span className="font-serif text-[20px] leading-6 font-semibold tracking-tight">Anchorline</span>
          <PaperTag />
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1440px] flex-1 px-3 py-12 sm:px-4 lg:px-6">
        <div className="max-w-2xl">
          <h1 className="font-serif text-[24px] leading-[30px] font-semibold sm:text-[28px] sm:leading-[34px]">
            Anchorline Capital’s news-driven paper-trading pilot
          </h1>
          <p className="mt-4">
            From Monday 14 to Friday 18 December 2026, an automated system reads company filings and market news, decides whether a
            US stock is worth buying, and records every decision with its reason, the news behind it and the rules it was checked
            against.
          </p>
          <p className="mt-3">
            It trades a <strong className="font-semibold">paper portfolio</strong>: $100,000 of simulated money on a broker’s paper
            account, using real market prices. No client money is invested.
          </p>
          <div className="mt-8 border-t border-line pt-6">
            <h2 className="text-[18px] leading-6 font-semibold">Viewing the pilot</h2>
            <p className="mt-2 text-ink-2">
              Each stakeholder has their own view. Use the access link you were given; it opens your view directly and keeps you signed
              in on this device. Without it, no portfolio information is shown.
            </p>
          </div>
        </div>
      </main>
      <footer className="border-t border-line bg-surface">
        <div className="mx-auto max-w-[1440px] px-3 py-4 text-[12px] leading-4 text-ink-2 sm:px-4 lg:px-6">
          Paper trading pilot. Simulated money, real prices. Not investment advice.
        </div>
      </footer>
    </div>
  );
}
