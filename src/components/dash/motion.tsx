"use client";
// Motion and navigation helpers for the one-page dashboard:
// - SectionNav: sticky nav that jumps to each fold and highlights the fold on screen (scroll-spy),
//   with a sliding indicator.
// - Reveal: fades content up when it scrolls into view (once).
// - CountUp: counts a number up to its final, server-formatted value.
// Everything respects prefers-reduced-motion, and content stays visible without JavaScript.
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cx } from "./ui";

export const SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "trades", label: "Trades" },
  { id: "holdings", label: "Holdings" },
  { id: "news", label: "News & AI" },
  { id: "rules", label: "Rules" },
  { id: "costs", label: "Costs" },
  { id: "family", label: "Family" },
] as const;

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const useIsoLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Same links, nothing highlighted: shown while the live nav loads (wrap SectionNav in Suspense with this). */
export function SectionNavFallback() {
  return (
    <nav aria-label="Dashboard sections" className="relative min-w-0">
      <div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
        {SECTIONS.map((s) => (
          <a key={s.id} href={`/#${s.id}`} className="flex h-9 shrink-0 items-center rounded-full px-3.5 text-[14px] font-semibold text-ink-2 no-underline hover:no-underline">
            {s.label}
          </a>
        ))}
      </div>
    </nav>
  );
}

export function SectionNav() {
  // Re-check on every page change: the header stays mounted when moving to a trade story and back.
  const pathname = usePathname();
  // null when no section is on screen, so nothing is highlighted on pages without sections.
  const [active, setActive] = useState<string | null>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);

  // Scroll-spy. Sections are looked up by id on every check, because each fold streams in and
  // replaces its loading placeholder (an observer would keep watching the removed placeholder).
  useEffect(() => {
    let frame = 0;
    // Next keeps a page you left mounted but hidden (display: none), so only count laid-out sections.
    const shown = (id: string) => {
      const el = document.getElementById(id);
      return el && el.getClientRects().length ? el : null;
    };
    // After moving here from another page, jump to the #section once it is laid out.
    let pendingHash = window.location.hash.slice(1) || null;
    const check = () => {
      frame = 0;
      // Keep it aligned while the folds above it finish loading and change height.
      if (pendingHash) {
        const target = shown(pendingHash);
        const offset = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
        if (target && Math.abs(target.getBoundingClientRect().top - offset) > 2) target.scrollIntoView();
      }
      const line = window.innerHeight * 0.4;
      let current: string | null = null;
      for (const s of SECTIONS) {
        const el = shown(s.id);
        if (el && el.getBoundingClientRect().top <= line) current = s.id;
      }
      const last = SECTIONS[SECTIONS.length - 1].id;
      // At the very bottom the last fold may never reach the line.
      if (shown(last) && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = last;
      if (current === null && shown(SECTIONS[0].id)) current = SECTIONS[0].id;
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    // Layout changes (folds streaming in, a hidden page shown again) move sections without a scroll.
    const ro = new ResizeObserver(onScroll);
    ro.observe(document.body);
    // Stop chasing the hash once the person scrolls themselves.
    const cancelHash = () => (pendingHash = null);
    const stopChasing = setTimeout(cancelHash, 5000);
    window.addEventListener("wheel", cancelHash, { passive: true });
    window.addEventListener("touchmove", cancelHash, { passive: true });
    window.addEventListener("keydown", cancelHash);
    window.addEventListener("pointerdown", cancelHash);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", cancelHash);
      window.removeEventListener("touchmove", cancelHash);
      window.removeEventListener("keydown", cancelHash);
      window.removeEventListener("pointerdown", cancelHash);
      ro.disconnect();
      clearTimeout(stopChasing);
      cancelAnimationFrame(frame);
    };
  }, [pathname]);

  useIsoLayout(() => {
    const nav = navRef.current;
    const link = active ? nav?.querySelector<HTMLAnchorElement>(`a[data-id="${active}"]`) : null;
    if (!nav || !link) return;
    setBar({ left: link.offsetLeft, width: link.offsetWidth });
    // Keep the active chip visible on narrow screens.
    const { scrollLeft, clientWidth } = nav;
    if (link.offsetLeft < scrollLeft || link.offsetLeft + link.offsetWidth > scrollLeft + clientWidth)
      nav.scrollTo({ left: link.offsetLeft - 16, behavior: reduced() ? "auto" : "smooth" });
  }, [active]);

  // Re-measure the indicator when the window (and so the nav) changes size.
  useEffect(() => {
    const onResize = () => {
      const link = active ? navRef.current?.querySelector<HTMLAnchorElement>(`a[data-id="${active}"]`) : null;
      if (link) setBar({ left: link.offsetLeft, width: link.offsetWidth });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [active]);

  return (
    <nav aria-label="Dashboard sections" className="relative min-w-0">
      <div ref={navRef} className="no-scrollbar relative flex items-center gap-1 overflow-x-auto">
        {bar && active ? (
          <span
            aria-hidden="true"
            className="chip-on absolute top-1/2 h-9 -translate-y-1/2 rounded-full transition-[left,width] duration-300 ease-out motion-reduce:transition-none"
            style={{ left: bar.left, width: bar.width }}
          />
        ) : null}
        {SECTIONS.map((s) => {
          const on = active === s.id;
          return (
            <a
              key={s.id}
              data-id={s.id}
              href={`/#${s.id}`}
              aria-current={on ? "location" : undefined}
              onClick={() => setActive(s.id)}
              className={cx(
                "relative z-10 flex h-9 shrink-0 items-center rounded-full px-3.5 text-[14px] font-semibold no-underline transition-colors duration-200 hover:no-underline",
                on ? "text-brand-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink",
              )}
            >
              {s.label}
            </a>
          );
        })}
      </div>
    </nav>
  );
}

/** Rises in once when it first appears on the page (load), never on scroll. `delay` staggers siblings (ms). */
export function Reveal({ children, delay = 0, className, as: As = "div" }: { children: ReactNode; delay?: number; className?: string; as?: "div" | "li" | "section" }) {
  return (
    <As className={cx("reveal", className)} style={{ "--reveal-delay": `${delay}ms` } as CSSProperties}>
      {children}
    </As>
  );
}

/**
 * Counts from 0 to `to` when first visible, then shows `final` exactly (the server-formatted value),
 * so rounding during the animation never leaks into the number that stays on screen.
 */
export function CountUp({ to, final, decimals = 0, prefix = "", suffix = "", duration = 1100 }: { to: number; final: string; decimals?: number; prefix?: string; suffix?: string; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [text, setText] = useState(final);
  useEffect(() => {
    const el = ref.current;
    if (!el || reduced() || !Number.isFinite(to) || to === 0) return;
    let raf = 0;
    const fmt = (v: number) =>
      `${prefix}${v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      const t0 = performance.now();
      const step = (t: number) => {
        const p = Math.min(1, (t - t0) / duration);
        const eased = 1 - Math.pow(1 - p, 3);
        if (p < 1) {
          setText(fmt(to * eased));
          raf = requestAnimationFrame(step);
        } else setText(final);
      };
      setText(fmt(0));
      raf = requestAnimationFrame(step);
    });
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [to, final, decimals, prefix, suffix, duration]);
  return (
    <span ref={ref} className="tnum" aria-label={final}>
      <span aria-hidden="true">{text}</span>
    </span>
  );
}

/** A bar that grows to its width when it scrolls into view. */
export function GrowBar({ pct, className, delay = 0 }: { pct: number; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        io.disconnect();
        setTimeout(() => setW(pct), delay);
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [pct, delay]);
  return (
    <div ref={ref} className="h-full w-full">
      <div className={cx("h-full rounded-full transition-[width] duration-[900ms] ease-out", className)} style={{ width: `${Math.max(0, Math.min(100, w))}%` }} />
    </div>
  );
}

/** "Show all" toggle for long lists: the first `limit` children are always shown. */
export function ShowMore({ items, limit, label }: { items: ReactNode[]; limit: number; label: string }) {
  const [open, setOpen] = useState(false);
  const shown = open ? items : items.slice(0, limit);
  return (
    <>
      {shown}
      {items.length > limit ? (
        <li className="list-none px-5 py-3">
          <button type="button" onClick={() => setOpen((o) => !o)} className="cursor-pointer text-[14px] font-semibold text-brand hover:underline" aria-expanded={open}>
            {open ? "Show fewer" : `${label} (${items.length})`}
          </button>
        </li>
      ) : null}
    </>
  );
}

/** Mounts its children only once scrolled into view, so charts play their draw-in animation when seen. */
export function InView({ children, height }: { children: ReactNode; height: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setOn(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ minHeight: height }}>
      {on ? children : null}
    </div>
  );
}
