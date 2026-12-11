"use client";
// Live news feed with outcome filter. Headlines open the original article in a new tab.
import Link from "next/link";
import { useMemo, useState } from "react";
import type { EventVM } from "@/queries/intelligence";
import { fmtIst } from "../format";
import { IconExternal, IconNews } from "./icons";
import { Empty, Pill, cx } from "./ui";

type F = "all" | "traded" | "rejected" | "assessed" | "not assessed";

const OUT: Record<EventVM["outcome"], { label: string; tone: "gain" | "warn" | "brand" | "neutral" }> = {
  traded: { label: "Led to a trade", tone: "gain" },
  rejected: { label: "Skipped by rules", tone: "warn" },
  assessed: { label: "Read by AI", tone: "brand" },
  "not assessed": { label: "Not assessed", tone: "neutral" },
};

export function NewsFeed({ events }: { events: EventVM[] }) {
  const [f, setF] = useState<F>("all");
  const counts = useMemo(() => {
    const c: Record<F, number> = { all: events.length, traded: 0, rejected: 0, assessed: 0, "not assessed": 0 };
    for (const e of events) c[e.outcome]++;
    return c;
  }, [events]);
  const shown = f === "all" ? events : events.filter((e) => e.outcome === f);
  const chips: { id: F; label: string }[] = [
    { id: "all", label: "All news" },
    { id: "traded", label: "Led to a trade" },
    { id: "rejected", label: "Skipped" },
    { id: "assessed", label: "Read by AI" },
    { id: "not assessed", label: "Not assessed" },
  ];
  return (
    <div>
      <div role="group" aria-label="Filter news" className="flex flex-wrap gap-2 px-5 pb-4">
        {chips.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={f === c.id}
            onClick={() => setF(c.id)}
            className={cx(
              "min-h-9 cursor-pointer rounded-full border px-3.5 text-[14px] font-semibold",
              f === c.id ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink-2 hover:text-ink",
            )}
          >
            {c.label} <span className={cx("tnum ml-1", f === c.id ? "text-white/70" : "text-ink-3")}>{counts[c.id]}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <Empty icon={<IconNews />} title="No news in this group yet" />
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {shown.map((e) => (
            <li key={e.id} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-start sm:gap-4">
              <div className="w-36 shrink-0 text-[12px] leading-5 text-ink-2">
                <p>{fmtIst(e.publishedAt)}</p>
                <p className="font-semibold text-ink">{e.source}</p>
              </div>
              <div className="min-w-0 flex-1">
                <a href={e.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-start gap-1 font-semibold text-ink hover:text-brand">
                  <span className="line-clamp-2">{e.headline}</span>
                  <IconExternal size={13} className="mt-1 shrink-0 text-ink-3" />
                </a>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {e.symbols.slice(0, 5).map((s) => (
                    <span key={s} className="rounded-[6px] bg-surface-2 px-1.5 py-0.5 text-[12px] font-semibold text-ink-2">
                      {s}
                    </span>
                  ))}
                  {e.formType ? <span className="text-[12px] text-ink-2">SEC form {e.formType}</span> : null}
                  {e.outcomeDetail ? <span className="text-[12px] text-ink-2">· {e.outcomeDetail}</span> : null}
                </div>
              </div>
              <div className="shrink-0">
                <Pill tone={OUT[e.outcome].tone}>{OUT[e.outcome].label}</Pill>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="px-5 py-3 text-[12px] text-ink-2">
        Showing the newest {events.length} items. Every trade links back to its news on the{" "}
        <Link href="/karthik">trade log</Link>.
      </p>
    </div>
  );
}
