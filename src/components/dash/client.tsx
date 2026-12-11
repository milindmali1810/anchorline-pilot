"use client";
// Small interactive pieces of the shell: navigation with active state, the live market clock,
// and the "updated … / refresh" control that re-reads the server every minute while the tab is visible.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useEffect, useState, useTransition } from "react";
import { IconChart, IconClock, IconHome, IconRefresh, IconUsers } from "./icons";
import { cx } from "./ui";

const PERSONAS = [
  { href: "/", label: "Overview", who: "For Mr Anand, the owner", icon: IconHome, match: (p: string) => p === "/" },
  { href: "/karthik", label: "Trading desk", who: "For Karthik, investment head", icon: IconChart, match: (p: string) => p.startsWith("/karthik") },
  { href: "/family", label: "Family view", who: "For each client family", icon: IconUsers, match: (p: string) => p.startsWith("/family") },
];

// The navs read the URL, which on dynamic routes is only known at request time, so each nav sits in
// <Suspense> with a static copy (nothing highlighted) as its fallback.
export function PersonaNav() {
  return (
    <Suspense fallback={<PersonaLinks path="" />}>
      <PersonaNavLive />
    </Suspense>
  );
}

function PersonaNavLive() {
  return <PersonaLinks path={usePathname() ?? "/"} />;
}

function PersonaLinks({ path }: { path: string }) {
  return (
    <nav aria-label="Dashboard views" className="grid grid-cols-3 gap-2 sm:flex">
      {PERSONAS.map((p) => {
        const active = p.match(path);
        const Icon = p.icon;
        return (
          <Link
            key={p.href}
            href={p.href}
            aria-current={active ? "page" : undefined}
            className={cx(
              "flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-[12px] border px-2 py-2 text-center no-underline transition-colors hover:no-underline sm:shrink-0 sm:flex-row sm:gap-3 sm:px-3.5 sm:text-left",
              active ? "border-brand bg-brand text-white shadow-[0_4px_14px_rgba(47,91,211,0.28)]" : "border-line bg-surface text-ink hover:border-[#c9d3e3] hover:bg-surface-2",
            )}
          >
            <Icon size={18} />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="text-[14px] font-semibold">{p.label}</span>
              <span className={cx("hidden text-[12px] sm:inline", active ? "text-white/80" : "text-ink-2")}>{p.who}</span>
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

const DESK = [
  { href: "/karthik", label: "Trades" },
  { href: "/karthik/holdings", label: "Holdings" },
  { href: "/karthik/news", label: "News & AI" },
  { href: "/karthik/rules", label: "Rules & emails" },
  { href: "/karthik/costs", label: "Costs & system" },
];

export function DeskNav() {
  return (
    <Suspense fallback={<DeskLinks path="" />}>
      <DeskNavLive />
    </Suspense>
  );
}

function DeskNavLive() {
  return <DeskLinks path={usePathname() ?? ""} />;
}

function DeskLinks({ path }: { path: string }) {
  return (
    <nav aria-label="Trading desk sections" className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto px-1">
      {DESK.map((d) => {
        const active = d.href === "/karthik" ? path === "/karthik" || path.startsWith("/karthik/trades") : path.startsWith(d.href);
        return (
          <Link
            key={d.href}
            href={d.href}
            aria-current={active ? "page" : undefined}
            className={cx(
              "min-h-10 shrink-0 rounded-full px-4 py-2 text-[14px] leading-6 font-semibold no-underline hover:no-underline",
              active ? "bg-ink text-white" : "text-ink-2 hover:bg-surface hover:text-ink",
            )}
          >
            {d.label}
          </Link>
        );
      })}
    </nav>
  );
}

const fmtLeft = (ms: number) => {
  if (ms <= 0) return "now";
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
};
const tz = (iso: string, zone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const dayTz = (iso: string, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));

/** "US market open · closes in 2h 10m" / "US market closed · opens Mon 20:00 IST (in 2d 3h)". */
export function MarketClock({ open, nextChangeAt }: { open: boolean; nextChangeAt: string }) {
  const router = useRouter();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, []);
  const left = now === null ? null : new Date(nextChangeAt).getTime() - now;
  useEffect(() => {
    if (left !== null && left <= 0) router.refresh();
  }, [left, router]);
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-[13px] leading-5">
      <span className={cx("size-2 rounded-full", open ? "bg-ok" : "bg-baseline")} aria-hidden="true" />
      <span className="font-semibold">{open ? "US market open" : "US market closed"}</span>
      <span className="hidden text-ink-2 sm:inline">
        ·{" "}
        {open
          ? `closes ${tz(nextChangeAt, "Asia/Kolkata")} IST`
          : `opens ${dayTz(nextChangeAt, "Asia/Kolkata")}, ${tz(nextChangeAt, "Asia/Kolkata")} IST`}
        {left !== null ? ` (in ${fmtLeft(left)})` : ""}
      </span>
    </span>
  );
}

/** Last data time + manual refresh; refreshes itself every 60 s while the page is visible. */
export function LiveUpdated({ at }: { at: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") start(() => router.refresh());
    }, 60_000);
    return () => clearInterval(t);
  }, [router]);
  return (
    <span className="inline-flex items-center gap-2 text-[13px] leading-5 text-ink-2">
      <IconClock size={15} />
      <span>{at ? `Data from ${tz(at, "Asia/Kolkata")} IST, ${dayTz(at, "Asia/Kolkata")}` : "No data recorded yet"}</span>
      <button
        type="button"
        onClick={() => start(() => router.refresh())}
        className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border border-line bg-surface px-2.5 font-semibold text-ink hover:bg-surface-2"
        aria-label="Refresh the data now"
      >
        <IconRefresh size={14} className={pending ? "animate-spin" : undefined} />
        <span className="hidden sm:inline">{pending ? "Refreshing" : "Refresh"}</span>
      </button>
    </span>
  );
}

/** Countdown text that keeps ticking on the client ("2d 3h 10m"). */
export function Countdown({ to, prefix }: { to: string; prefix?: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, []);
  if (now === null) return <span className="tnum">&nbsp;</span>;
  const ms = new Date(to).getTime() - now;
  return (
    <span className="tnum">
      {prefix}
      {fmtLeft(ms)}
    </span>
  );
}


/** Family switcher: the brief asks for one representative family view; the picker shows the same view for any family. */
export function FamilyPicker({ options, value }: { options: { id: string; name: string }[]; value: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <label className="flex items-center gap-2 text-[14px] font-medium text-ink-2">
      <IconUsers size={16} />
      <span>Family</span>
      <select
        value={value}
        disabled={pending}
        onChange={(e) => start(() => router.push(`/family?f=${encodeURIComponent(e.target.value)}`))}
        className="min-h-10 cursor-pointer rounded-[10px] border border-line bg-surface px-3 font-semibold text-ink outline-none focus:border-brand"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}
