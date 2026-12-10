"use client";
// Decision inspector drawer: 480px from the right on desktop, full-screen sheet on mobile.
// Esc and the Close button return to the ledger URL; focus is trapped inside while open.
import { useRouter } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "../ui/icons";

export function InspectorDrawer({ title, children, backHref = "/karthik/trades" }: { title: string; children: ReactNode; backHref?: string }) {
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        router.push(backHref, { scroll: false });
        return;
      }
      if (e.key !== "Tab" || !ref.current) return;
      const f = ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"]), summary');
      if (f.length === 0) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [router, backHref]);

  return (
    <div className="fixed inset-0 z-40">
      <button
        type="button"
        aria-label="Close inspector"
        tabIndex={-1}
        onClick={() => router.push(backHref, { scroll: false })}
        className="absolute inset-0 hidden h-full w-full cursor-default bg-ink/20 md:block"
      />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="inspector-title"
        className="absolute inset-0 flex flex-col bg-surface shadow-[var(--shadow-overlay)] md:left-auto md:w-[480px] md:border-l md:border-line"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2">
          <h2 id="inspector-title" className="text-[15px] leading-5 font-semibold">
            {title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={() => router.push(backHref, { scroll: false })}
            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md px-2 text-brand hover:bg-surface-2"
          >
            <CloseIcon />
            <span>Close</span>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </div>
  );
}
