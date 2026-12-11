// One fold of the one-page dashboard: a screen-sized section with a short header.
import type { ReactNode } from "react";
import { Reveal } from "../motion";

export function Fold({
  id,
  who,
  title,
  sub,
  action,
  children,
}: {
  id: string;
  who: string;
  title: string;
  sub: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="fold flex flex-col justify-center py-10 lg:py-12">
      <Reveal className="mb-6 flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold tracking-[0.08em] text-brand uppercase">{who}</p>
          <h2 id={`${id}-title`} className="mt-1 text-[26px] leading-8 font-semibold tracking-tight sm:text-[30px] sm:leading-9">
            {title}
          </h2>
          <p className="mt-1 max-w-2xl text-[15px] leading-6 text-ink-2">{sub}</p>
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </Reveal>
      {children}
    </section>
  );
}

export function FoldSkeleton({ id }: { id: string }) {
  return (
    <section id={id} className="fold flex flex-col justify-center py-12" aria-busy="true">
      <div className="skeleton mb-3 h-4 w-28" />
      <div className="skeleton mb-6 h-8 w-72" />
      <div className="skeleton h-[420px] w-full rounded-[16px]" />
    </section>
  );
}
