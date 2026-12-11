"use client";
// Small interactive pieces: the live market clock, the "updated / refresh" control that re-reads the
// server every minute while the tab is visible, countdowns and the family picker.
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { IconRefresh, IconUsers } from "./icons";
import { cx } from "./ui";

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
      <span className={cx("size-2 rounded-full", open ? "pulse-dot bg-gain text-gain" : "bg-baseline")} aria-hidden="true" />
      <span className="font-semibold">{open ? "Market open" : "Market closed"}</span>
      <span className="hidden text-ink-2 xl:inline">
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
      <span title={at ? `Latest broker data: ${dayTz(at, "Asia/Kolkata")}, ${tz(at, "Asia/Kolkata")} IST. Refreshes every minute.` : undefined}>
        {at ? `Updated ${tz(at, "Asia/Kolkata")}` : "No data yet"}
      </span>
      <button
        type="button"
        onClick={() => start(() => router.refresh())}
        className="grid size-8 cursor-pointer place-items-center rounded-full border border-line bg-surface text-ink hover:bg-surface-2"
        aria-label="Refresh the data now"
      >
        <IconRefresh size={14} className={pending ? "animate-spin" : undefined} />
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
        onChange={(e) => start(() => router.replace(`/?f=${encodeURIComponent(e.target.value)}#family`, { scroll: false }))}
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
