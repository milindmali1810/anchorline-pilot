// Shared dashboard building blocks. Server-safe (no hooks). Colour is never the only signal:
// gains/losses always carry an arrow and a sign, statuses carry an icon and a word.
import Link from "next/link";
import type { ReactNode } from "react";
import { direction, fmtSignedPct, fmtSignedUsd } from "../format";
import { IconAlert, IconCheck, IconChevronRight, IconInfo, IconX } from "./icons";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Card({ children, className, as: As = "section" }: { children: ReactNode; className?: string; as?: "section" | "div" | "article" }) {
  return <As className={cx("card", className)}>{children}</As>;
}

export function CardHead({
  title,
  sub,
  icon,
  action,
  id,
}: {
  title: ReactNode;
  sub?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  id?: string;
}) {
  return (
    <div className="flex flex-wrap items-start gap-3 px-5 pt-5 pb-3">
      {icon ? <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-[10px] bg-brand-soft text-brand">{icon}</span> : null}
      <div className="min-w-0 flex-1">
        <h2 id={id} className="text-[17px] leading-6 font-semibold text-ink">
          {title}
        </h2>
        {sub ? <p className="mt-0.5 text-[14px] leading-5 text-ink-2">{sub}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/** ▲ +$12.30 (+1.25%) in green, ▼ in red, ■ flat in grey. */
export function Delta({ abs, pct, size = "md", className }: { abs?: string | null; pct?: string | null; size?: "sm" | "md" | "lg"; className?: string }) {
  const basis = pct ?? abs ?? null;
  const dir = direction(basis);
  const color = dir === "gain" ? "text-gain-ink" : dir === "loss" ? "text-loss-ink" : "text-ink-2";
  const arrow = dir === "gain" ? "▲" : dir === "loss" ? "▼" : dir === "flat" ? "■" : "";
  const word = dir === "gain" ? "up" : dir === "loss" ? "down" : dir === "flat" ? "flat" : "unknown";
  const sz = size === "lg" ? "text-[17px] leading-6" : size === "sm" ? "text-[13px] leading-5" : "text-[15px] leading-5";
  return (
    <span className={cx("tnum inline-flex items-center gap-1 font-semibold whitespace-nowrap", color, sz, className)}>
      <span aria-hidden="true" className="text-[0.75em]">
        {arrow}
      </span>
      <span className="sr-only">{word} </span>
      {abs !== undefined && abs !== null ? <span>{fmtSignedUsd(abs)}</span> : null}
      {pct !== undefined && pct !== null ? <span>{abs !== undefined && abs !== null ? `(${fmtSignedPct(pct)})` : fmtSignedPct(pct)}</span> : null}
      {abs == null && pct == null ? <span>—</span> : null}
    </span>
  );
}

/** Pill with a soft background tinted by its meaning. */
export function Pill({ tone = "neutral", children, className }: { tone?: "neutral" | "brand" | "gain" | "loss" | "warn"; children: ReactNode; className?: string }) {
  const t = {
    neutral: "bg-surface-2 text-ink-2",
    brand: "bg-brand-soft text-brand-ink",
    gain: "bg-gain-soft text-gain-ink",
    loss: "bg-loss-soft text-loss-ink",
    warn: "bg-warn-soft text-warn-ink",
  }[tone];
  return <span className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] leading-5 font-semibold whitespace-nowrap", t, className)}>{children}</span>;
}

export type StatusTone = "ok" | "warning" | "critical" | "unknown";

export function StatusBadge({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  const map = {
    ok: { cls: "bg-gain-soft text-gain-ink", icon: <IconCheck size={14} /> },
    warning: { cls: "bg-warn-soft text-warn-ink", icon: <IconAlert size={14} /> },
    critical: { cls: "bg-loss-soft text-loss-ink", icon: <IconX size={14} /> },
    unknown: { cls: "bg-surface-2 text-ink-2", icon: <IconInfo size={14} /> },
  }[tone];
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] leading-5 font-semibold whitespace-nowrap", map.cls)}>
      {map.icon}
      {children}
    </span>
  );
}

/** "?" next to a label: hover or focus shows the explanation. Keyboard and screen-reader accessible. */
export function InfoTip({ text, label = "What does this mean?" }: { text: string; label?: string }) {
  return (
    <span className="group/tip relative inline-flex align-middle">
      <button type="button" className="grid size-5 cursor-help place-items-center rounded-full text-ink-3 hover:text-brand focus-visible:text-brand" aria-label={`${label} ${text}`}>
        <IconInfo size={15} />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-[calc(100%+6px)] left-1/2 z-40 w-64 -translate-x-1/2 rounded-[10px] border border-line bg-surface-2 px-3 py-2 text-[13px] leading-5 font-normal text-ink normal-case tracking-normal opacity-0 shadow-[var(--shadow-overlay)] transition-opacity duration-150 group-focus-within/tip:visible group-focus-within/tip:opacity-100 group-hover/tip:visible group-hover/tip:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

/** Horizontal progress with an optional marker (e.g. a cap). Value and max are plain numbers for display. */
export function Bar({ value, max, tone = "brand", marker, label }: { value: number; max: number; tone?: "brand" | "gain" | "loss" | "warn"; marker?: number; label: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const fill = { brand: "bg-brand", gain: "bg-gain", loss: "bg-loss", warn: "bg-warning" }[tone];
  return (
    <div className="relative h-2 w-full rounded-full bg-surface-2" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <div className={cx("h-2 rounded-full", fill)} style={{ width: `${pct}%` }} />
      {marker !== undefined && max > 0 ? (
        <div className="absolute -top-1 h-4 w-0.5 rounded bg-ink-2" style={{ left: `${Math.min(100, (marker / max) * 100)}%` }} aria-hidden="true" />
      ) : null}
    </div>
  );
}

/** KPI tile: icon, label (+ tip), big value, one line of plain-English context. */
export function Stat({
  icon,
  label,
  tip,
  value,
  sub,
  children,
  href,
}: {
  icon: ReactNode;
  label: string;
  tip?: string;
  value: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
  href?: string;
}) {
  const body = (
    <>
      <div className="flex items-center gap-2 text-[13px] leading-5 font-medium text-ink-2">
        <span className="text-brand">{icon}</span>
        <span>{label}</span>
        {tip ? <InfoTip text={tip} /> : null}
      </div>
      <div className="tnum mt-2 text-[26px] leading-8 font-semibold tracking-tight text-ink">{value}</div>
      {sub ? <div className="mt-1 text-[13px] leading-5 text-ink-2">{sub}</div> : null}
      {children ? <div className="mt-3">{children}</div> : null}
    </>
  );
  if (href)
    return (
      <Link href={href} className="card lift block p-4 text-ink no-underline hover:no-underline">
        {body}
      </Link>
    );
  return <div className="card p-4">{body}</div>;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      {icon ? <span className="mb-3 grid size-11 place-items-center rounded-full bg-surface-2 text-ink-3">{icon}</span> : null}
      <p className="font-semibold text-ink">{title}</p>
      {children ? <div className="mt-1 max-w-md text-[14px] leading-5 text-ink-2">{children}</div> : null}
    </div>
  );
}

export function RowLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cx("group flex items-center gap-3 text-ink no-underline hover:bg-surface-2 hover:no-underline", className)}>
      {children}
      <IconChevronRight size={16} className="shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}

export function Ticker({ symbol, size = "md" }: { symbol: string; size?: "sm" | "md" | "lg" }) {
  const s = size === "lg" ? "size-12 text-[14px]" : size === "sm" ? "size-8 text-[11px]" : "size-10 text-[12px]";
  // deterministic hue from the symbol so each stock keeps its colour everywhere
  let h = 0;
  for (const c of symbol) h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    <span
      className={cx("grid shrink-0 place-items-center rounded-[10px] font-bold tracking-tight", s)}
      style={{ background: `hsl(${h} 40% 14%)`, color: `hsl(${h} 75% 74%)`, boxShadow: `inset 0 0 0 1px hsl(${h} 50% 30% / 0.6)` }}
      aria-hidden="true"
    >
      {symbol.slice(0, 4)}
    </span>
  );
}

export function SkeletonBlock({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cx("skeleton", className)} />;
}

export function ErrorCard({ what }: { what: string }) {
  return (
    <Card className="p-5">
      <div className="flex items-start gap-3">
        <span className="text-loss-ink">
          <IconAlert />
        </span>
        <div>
          <p className="font-semibold">Couldn’t load {what} just now.</p>
          <p className="text-[14px] text-ink-2">The database didn’t answer. Nothing is shown rather than a guess. Refresh in a minute.</p>
        </div>
      </div>
    </Card>
  );
}

/** Card title in the panel style: centred capitals between hairlines, a green dot on the card's top edge. */
export function PanelTitle({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <>
      <span aria-hidden="true" className="panel-dot" />
      <p className={cx("panel-title", className)}>{children}</p>
    </>
  );
}

/** Small icon tile pinned to a card's bottom-right corner (the card is position: relative). */
export function CornerIcon({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute right-4 bottom-4 grid size-10 place-items-center rounded-[10px] border border-white/10 bg-white/[0.03] text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
    >
      {children}
    </span>
  );
}

/** Dotted wave of light for the featured card (decorative). */
export function HotWave() {
  const lines = Array.from({ length: 14 }, (_, i) => {
    const amp = 8 + i * 1.4;
    const y0 = 46 + i * 5;
    const ph = i * 0.45;
    let d = "";
    for (let x = 0; x <= 400; x += 8) {
      const y = y0 + Math.sin(x / 55 + ph) * amp * 0.6 + Math.sin(x / 23 + ph * 2) * 3;
      d += `${x ? " L" : "M"}${x} ${y.toFixed(1)}`;
    }
    return d;
  });
  return (
    <svg className="wave" viewBox="0 0 400 140" preserveAspectRatio="none" aria-hidden="true">
      {lines.map((d, i) => (
        <path key={i} d={d} fill="none" stroke="rgb(94 224 143)" strokeOpacity={0.12 + i * 0.03} strokeWidth="1.2" strokeDasharray="1.5 4" strokeLinecap="round" />
      ))}
    </svg>
  );
}
