"use client";
// Trade log with filter chips and ticker search. Every row opens the trade's full story.
import Link from "next/link";
import { useMemo, useState } from "react";
import type { LedgerRow } from "@/queries/trades";
import { firstSentence, fmtIst, fmtUsd } from "../format";
import { IconChevronRight, IconNews, IconSearch } from "./icons";
import { Delta, Empty, Pill, Ticker, cx } from "./ui";

type Filter = "all" | "open" | "closed" | "rejected";

const STATUS: Record<LedgerRow["status"], { label: string; tone: "brand" | "neutral" | "warn" | "gain" | "loss" }> = {
  open: { label: "Holding", tone: "brand" },
  closed: { label: "Sold", tone: "neutral" },
  rejected: { label: "Skipped", tone: "warn" },
  cancelled: { label: "Not filled", tone: "neutral" },
};

export function TradesTable({ rows, limit = 6 }: { rows: LedgerRow[]; limit?: number }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  const counts = useMemo(
    () => ({
      all: rows.length,
      open: rows.filter((r) => r.status === "open").length,
      closed: rows.filter((r) => r.status === "closed").length,
      rejected: rows.filter((r) => r.status === "rejected").length,
    }),
    [rows],
  );
  const shown = useMemo(() => {
    const needle = q.trim().toUpperCase();
    return rows
      .filter((r) => (filter === "all" ? true : r.status === filter))
      .filter((r) => (needle ? r.symbol.includes(needle) || (r.headline ?? "").toUpperCase().includes(needle) : true))
      .sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [rows, filter, q]);
  const visible = all ? shown : shown.slice(0, limit);

  const chips: { id: Filter; label: string }[] = [
    { id: "all", label: "Everything" },
    { id: "open", label: "Holding now" },
    { id: "closed", label: "Sold" },
    { id: "rejected", label: "Skipped" },
  ];

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 px-5 pb-4">
        <div role="group" aria-label="Filter trades" className="flex flex-wrap gap-2">
          {chips.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={filter === c.id}
              onClick={() => {
                setFilter(c.id);
                setAll(false);
              }}
              className={cx(
                "min-h-9 cursor-pointer rounded-full border px-3.5 text-[14px] font-semibold",
                filter === c.id ? "chip-on border-transparent" : "border-line bg-surface text-ink-2 hover:text-ink",
              )}
            >
              {c.label} <span className={cx("tnum ml-1", filter === c.id ? "text-brand-ink/70" : "text-ink-3")}>{counts[c.id]}</span>
            </button>
          ))}
        </div>
        <label className="relative ml-auto w-full sm:w-64">
          <span className="sr-only">Search by stock or headline</span>
          <IconSearch size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search stock or headline"
            className="min-h-10 w-full rounded-full border border-line bg-surface pr-3 pl-9 text-[14px] outline-none focus:border-brand"
          />
        </label>
      </div>

      {shown.length === 0 ? (
        <Empty icon={<IconNews />} title={rows.length ? "Nothing matches this filter" : "No trades yet"}>
          {rows.length ? "Try another filter or clear the search." : "From Monday 14 December every buy, sell and skipped opportunity is listed here with its news and reason."}
        </Empty>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-[14px]">
              <thead>
                <tr className="border-y border-white/[0.06] bg-white/[0.02] text-[11px] font-semibold tracking-[0.12em] text-ink-3 uppercase">
                  <th scope="col" className="py-2.5 pl-5">Stock</th>
                  <th scope="col" className="py-2.5">Status</th>
                  <th scope="col" className="py-2.5 text-right">Bought at</th>
                  <th scope="col" className="py-2.5 text-right">Sold at / now</th>
                  <th scope="col" className="py-2.5 text-right">Profit / loss</th>
                  <th scope="col" className="py-2.5 pl-6">Why (the news)</th>
                  <th scope="col" className="py-2.5 pr-5"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {visible.map((r) => (
                  <tr key={`${r.status}-${r.id}`} className="group relative cursor-pointer hover:bg-white/[0.03]">
                    <td className="py-2.5 pl-5">
                      <div className="flex items-center gap-3">
                        <Ticker symbol={r.symbol} size="sm" />
                        <div>
                          <Link href={`/karthik/trades/${r.id}`} className="font-semibold text-ink no-underline after:absolute after:inset-0 hover:no-underline">
                            {r.symbol}
                          </Link>
                          <p className="text-[12px] text-ink-2">{fmtIst(r.at)}</p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3">
                      <Pill tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Pill>
                      {r.status === "open" && r.sellByLabel ? (
                        <p className={cx("mt-1 text-[12px]", r.sellByLevel === "critical" ? "text-loss-ink" : r.sellByLevel === "warning" ? "text-warn-ink" : "text-ink-2")}>{r.sellByLabel}</p>
                      ) : null}
                    </td>
                    <td className="tnum py-3 text-right">{r.entry ? fmtUsd(r.entry) : "—"}</td>
                    <td className="tnum py-3 text-right">
                      {r.exitOrCurrent ? fmtUsd(r.exitOrCurrent) : "—"}
                      {r.exitIsCurrent && r.exitOrCurrent ? <span className="block text-[11px] text-ink-2">current</span> : null}
                    </td>
                    <td className="py-3 text-right">{r.status === "open" || r.status === "closed" ? <Delta abs={r.pnl} pct={r.pnlPct} size="sm" /> : <span className="text-ink-3">—</span>}</td>
                    <td className="max-w-[420px] py-3 pl-6">
                      <p className="line-clamp-1 font-medium">{r.headline ?? "—"}</p>
                      <p className="line-clamp-1 text-[13px] text-ink-2">
                        {r.source ? `${r.source} · ` : ""}
                        {firstSentence(r.reason, 140)}
                      </p>
                    </td>
                    <td className="py-3 pr-5 text-right">
                      <IconChevronRight size={16} className="inline text-ink-3 transition-transform group-hover:translate-x-0.5" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Mobile cards */}
          <ul className="divide-y divide-white/[0.06] md:hidden">
            {visible.map((r) => (
              <li key={`m-${r.status}-${r.id}`}>
                <Link href={`/karthik/trades/${r.id}`} className="flex gap-3 px-5 py-3 text-ink no-underline hover:bg-white/[0.03] hover:no-underline">
                  <Ticker symbol={r.symbol} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{r.symbol}</span>
                      <Pill tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Pill>
                      <span className="ml-auto">{r.status === "open" || r.status === "closed" ? <Delta abs={r.pnl} size="sm" /> : null}</span>
                    </div>
                    <p className="text-[12px] text-ink-2">{fmtIst(r.at)}</p>
                    <p className="mt-1 line-clamp-2 text-[13px] text-ink-2">{r.headline ?? firstSentence(r.reason, 120)}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          {shown.length > limit ? (
            <div className="border-t border-line px-5 py-3">
              <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="cursor-pointer text-[14px] font-semibold text-brand hover:underline">
                {all ? "Show fewer" : `Show all ${shown.length}`}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
