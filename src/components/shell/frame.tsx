// App shell: top bar (wordmark, route, PAPER tag, freshness), optional section tabs, main, footer.
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { fmtAge, fmtBoth, fmtIst } from "../format";
import { StatusIcon } from "../ui/icons";
import { cx, PaperTag, Skeleton } from "../ui/primitives";
import type { Role } from "@/contracts/trading";
import { currentSession, freshnessOnce } from "./guard";

export type KarthikTab = "overview" | "trades" | "intelligence" | "governance" | "operations";

const TABS: { id: KarthikTab; label: string; href: string }[] = [
  { id: "overview", label: "Overview", href: "/karthik" },
  { id: "trades", label: "Trades", href: "/karthik/trades" },
  { id: "intelligence", label: "Intelligence", href: "/karthik/intelligence" },
  { id: "governance", label: "Governance", href: "/karthik/governance" },
  { id: "operations", label: "Operations & Cost", href: "/karthik/operations" },
];

export function DashFrame({
  route,
  roles,
  tab,
  children,
}: {
  route: string; // "Investment head", "Owner summary", "Family view"
  roles: Role[]; // roles allowed on this page; the freshness indicator shows only to them
  tab?: KarthikTab;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex min-h-14 max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 sm:px-4 lg:px-6">
          <div className="flex items-baseline gap-3">
            <span className="font-serif text-[20px] leading-6 font-semibold tracking-tight">Anchorline</span>
            <span className="text-ink-2">{route}</span>
          </div>
          <PaperTag />
          <div className="ml-auto min-w-0">
            <Suspense fallback={<Skeleton className="h-4 w-40" />}>
              <FreshnessIndicator roles={roles} />
            </Suspense>
          </div>
        </div>
        {tab ? <Tabs active={tab} /> : null}
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1440px] flex-1 px-3 pb-12 sm:px-4 lg:px-6">
        {children}
      </main>
      <footer className="border-t border-line bg-surface">
        <div className="mx-auto flex max-w-[1440px] flex-wrap gap-x-6 gap-y-1 px-3 py-4 text-[12px] leading-4 text-ink-2 sm:px-4 lg:px-6">
          <span>Paper trading pilot, 14–18 Dec 2026. Simulated money on an Alpaca paper account; prices are real.</span>
          <span>Not investment advice.</span>
          <span>Times in IST; US/Eastern shown alongside where it matters.</span>
        </div>
      </footer>
    </div>
  );
}

function Tabs({ active }: { active: KarthikTab }) {
  return (
    <nav aria-label="Investment head sections" className="sticky top-0 z-20 border-t border-line bg-surface">
      <ul className="mx-auto flex max-w-[1440px] gap-1 overflow-x-auto px-3 sm:px-4 lg:px-6">
        {TABS.map((t) => (
          <li key={t.id} className="shrink-0">
            <Link
              href={t.href}
              aria-current={t.id === active ? "page" : undefined}
              className={cx(
                "flex h-11 items-center border-b-2 px-3 whitespace-nowrap no-underline transition-colors duration-200 ease-out hover:no-underline",
                t.id === active ? "border-brand font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink",
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** "Data as of 21:05 IST" + health dot. Shown only to a signed-in role; family sees the as-of time only. */
async function FreshnessIndicator({ roles }: { roles: Role[] }) {
  const session = await currentSession();
  if (!session || !roles.includes(session.role)) return null;
  const f = await freshnessOnce();
  if (!f.ok) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[12px] leading-4 text-ink-2">
        <StatusIcon level="unknown" /> Data status unavailable
      </span>
    );
  }
  const d = f.data;
  const asOf = d.snapshotAt ? (
    <span title={fmtBoth(d.snapshotAt)}>
      Data as of <time dateTime={d.snapshotAt}>{fmtIst(d.snapshotAt)}</time>
    </span>
  ) : (
    <span>No portfolio data yet</span>
  );
  const level = d.state === "stale" ? "warning" : d.snapshotAt ? "ok" : "unknown";
  if (session.role === "family") {
    return (
      <span className="inline-flex items-center gap-1.5 text-[12px] leading-4 text-ink-2">
        <StatusIcon level={level} />
        {asOf}
      </span>
    );
  }
  const health =
    d.jobs.length === 0
      ? { level: "unknown" as const, text: "No job runs recorded yet" }
      : d.failingJobs > 0
        ? { level: "critical" as const, text: `${d.failingJobs} job${d.failingJobs === 1 ? "" : "s"} failed` }
        : { level: "ok" as const, text: "All systems running" };
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-[12px] leading-4 text-ink-2">
      <span className="inline-flex items-center gap-1.5">
        <StatusIcon level={level} />
        {asOf}
        {d.state === "stale" ? <span className="text-ink">· stale ({fmtAge(d.ageMin)})</span> : null}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <StatusIcon level={health.level} />
        <span>{health.text}</span>
        {d.lastJobAt ? <span className="hidden md:inline">· last run {fmtIst(d.lastJobAt, false)}</span> : null}
      </span>
    </div>
  );
}

/** Page-level banners: fixture data present (dev) and stale data during market hours. */
export async function DataBanners() {
  const f = await freshnessOnce();
  if (!f.ok) return null;
  const d = f.data;
  return (
    <>
      {d.fixtures ? (
        <div role="note" className="mt-4 flex gap-2 rounded-md border border-line border-l-4 border-l-serious bg-surface px-4 py-3">
          <StatusIcon level="serious" className="mt-0.5" />
          <p>
            <strong className="font-semibold">FIXTURE DATA PRESENT.</strong> This database contains rows written by the dev fixture
            script (marked “[FIXTURE]”, source “fixture”). They are not real trades. Remove them with{" "}
            <code className="font-mono text-[12px]">seed-dev-fixtures --clear</code>.
          </p>
        </div>
      ) : null}
      {d.state === "stale" ? (
        <div role="status" className="mt-4 flex gap-2 rounded-md border border-line border-l-4 border-l-warning bg-surface px-4 py-3">
          <StatusIcon level="warning" className="mt-0.5" />
          <p>
            <strong className="font-semibold">Data is stale.</strong> The last portfolio snapshot is {fmtAge(d.ageMin)} old (
            {fmtIst(d.snapshotAt)}) during market hours. Figures below are the last recorded values
            {d.lastJobAt ? `; the last job ran ${fmtIst(d.lastJobAt)}` : ""}.
          </p>
        </div>
      ) : null}
    </>
  );
}

/** Rendered in place of any data when the role check fails. */
export function AccessNeeded() {
  return (
    <div className="mx-auto max-w-xl py-16">
      <h1 className="font-serif text-[24px] leading-[30px] font-semibold sm:text-[28px] sm:leading-[34px]">This view needs an access link</h1>
      <p className="mt-3 text-ink-2">
        Each stakeholder view opens from the personal access link Anchorline sent you. Open that link again on this device and you
        will be brought back here. No portfolio information is shown without it.
      </p>
      <p className="mt-6">
        <Link href="/">About the pilot</Link>
      </p>
    </div>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="pt-6 pb-4">
      <h1 className="font-serif text-[24px] leading-[30px] font-semibold sm:text-[28px] sm:leading-[34px]">{title}</h1>
      {children ? <div className="mt-1 max-w-3xl text-ink-2">{children}</div> : null}
    </div>
  );
}
