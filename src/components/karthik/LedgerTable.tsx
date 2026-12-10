"use client";
// Trade ledger (TanStack Table v9): sort, filter by status/source/day, ticker search, CSV export.
// Desktop: table with sticky header + first column. Mobile (<768): stacked rows. Row → inspector URL.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  tableFeatures,
  useTable,
  type SortingState,
} from "@tanstack/react-table";
import type { LedgerRow } from "@/queries/trades";
import { direction, fmtBoth, fmtDay, fmtIst, fmtNum, fmtSignedPct, fmtSignedUsd, fmtUsd, UNKNOWN } from "../format";
import { cx } from "../ui/primitives";

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, basic: sortFn_basic },
});
const helper = createColumnHelper<typeof features, LedgerRow>();
const num = (v: string | null) => (v === null ? Number.NEGATIVE_INFINITY : Number(v));

function PnlCell({ value, pct }: { value: string | null; pct?: boolean }) {
  const dir = direction(value);
  if (dir === "unknown") return <span className="text-ink-2">—</span>;
  const cls = dir === "gain" ? "text-gain-ink" : dir === "loss" ? "text-loss-ink" : "text-ink-2";
  const glyph = dir === "gain" ? "▲" : dir === "loss" ? "▼" : "";
  return (
    <span className={cx("tnum whitespace-nowrap", cls)}>
      <span aria-hidden="true">{glyph} </span>
      <span className="sr-only">{dir === "gain" ? "Gain " : dir === "loss" ? "Loss " : ""}</span>
      {pct ? fmtSignedPct(value) : fmtSignedUsd(value)}
    </span>
  );
}

function StatusChip({ row }: { row: LedgerRow }) {
  const label = row.status === "open" ? "Open" : row.status === "closed" ? "Closed" : row.status === "rejected" ? "No trade" : "Cancelled";
  return (
    <span className={cx("inline-flex rounded-sm border px-1.5 py-px text-[12px] leading-4", row.status === "open" ? "border-brand text-brand" : "border-line text-ink-2")}>
      {label}
    </span>
  );
}

function HeldCell({ row }: { row: LedgerRow }) {
  if (row.status !== "open") return <span className="text-ink-2">—</span>;
  const warn = row.sellByLevel === "warning" || row.sellByLevel === "critical" || (row.holdDay ?? 0) >= 3;
  return (
    <span className="flex flex-col gap-0.5" title={row.sellBy ? `Sell by ${fmtBoth(row.sellBy)}` : undefined}>
      <span className={cx("inline-flex w-fit rounded-sm border px-1.5 py-px text-[12px] leading-4", warn ? "border-warning" : "border-line")}>
        {row.holdDay ? `Day ${row.holdDay} of 3` : "Day ?"}
        {warn ? <span className="sr-only"> (warning: sell-by near)</span> : null}
      </span>
      <span className="text-[12px] leading-4 text-ink-2">{row.sellByLabel ?? "No sell-by recorded"}</span>
    </span>
  );
}

const columns = helper.columns([
  helper.accessor("at", {
    header: "Time (IST)",
    sortFn: "alphanumeric",
    cell: (c) => (
      <time dateTime={c.getValue()} title={fmtBoth(c.getValue())} className="tnum whitespace-nowrap">
        {fmtIst(c.getValue())}
      </time>
    ),
  }),
  helper.accessor("symbol", {
    header: "Ticker",
    sortFn: "alphanumeric",
    cell: (c) => (
      <Link href={`/karthik/trades/${c.row.original.id}`} className="font-mono text-[12px] font-medium" onClick={(e) => e.stopPropagation()}>
        {c.getValue()}
      </Link>
    ),
  }),
  helper.accessor("side", { header: "Side", enableSorting: false }),
  helper.accessor((r) => num(r.qty), { id: "qty", header: "Qty", sortFn: "basic", cell: (c) => <span className="tnum">{c.row.original.qty ? fmtNum(c.row.original.qty, 0) : "—"}</span> }),
  helper.accessor((r) => num(r.entry), { id: "entry", header: "Entry", sortFn: "basic", cell: (c) => <span className="tnum">{c.row.original.entry ? fmtUsd(c.row.original.entry) : "—"}</span> }),
  helper.accessor((r) => num(r.exitOrCurrent), {
    id: "exit",
    header: "Exit / current",
    sortFn: "basic",
    cell: (c) => {
      const r = c.row.original;
      if (r.status === "rejected") return <span className="text-ink-2">—</span>;
      return (
        <span className="tnum">
          {r.exitOrCurrent ? fmtUsd(r.exitOrCurrent) : UNKNOWN}
          {r.exitIsCurrent && r.exitOrCurrent ? <span className="text-ink-2"> now</span> : null}
        </span>
      );
    },
  }),
  helper.accessor((r) => num(r.pnl), { id: "pnl", header: "P&L $", sortFn: "basic", cell: (c) => <PnlCell value={c.row.original.pnl} /> }),
  helper.accessor((r) => num(r.pnlPct), { id: "pnlPct", header: "P&L %", sortFn: "basic", cell: (c) => <PnlCell value={c.row.original.pnlPct} pct /> }),
  helper.accessor((r) => r.sellBy ?? "", { id: "held", header: "Held / sell-by", sortFn: "alphanumeric", cell: (c) => <HeldCell row={c.row.original} /> }),
  helper.accessor((r) => r.headline ?? "", {
    id: "news",
    header: "News trigger",
    enableSorting: false,
    cell: (c) => {
      const r = c.row.original;
      return (
        <span className="block max-w-[320px]">
          <span className="line-clamp-2">{r.headline ?? "No news event linked"}</span>
          {r.source ? <span className="mt-0.5 inline-flex rounded-sm border border-line px-1.5 text-[12px] leading-4 text-ink-2">{r.source}</span> : null}
        </span>
      );
    },
  }),
  helper.accessor("status", { header: "Status", sortFn: "alphanumeric", cell: (c) => <StatusChip row={c.row.original} /> }),
]);

const NUMERIC = new Set(["qty", "entry", "exit", "pnl", "pnlPct"]);

type StatusFilter = "trades" | "all" | "open" | "closed" | "rejected";

function toCsv(rows: LedgerRow[]): string {
  const head = ["time_utc", "day_et", "symbol", "side", "qty", "entry", "exit_or_current", "pnl_usd", "pnl_pct", "status", "hold_day", "sell_by_utc", "source", "headline", "reason"];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [
    head.join(","),
    ...rows.map((r) =>
      [r.at, r.day, r.symbol, r.side, r.qty, r.entry, r.exitOrCurrent, r.pnl, r.pnlPct, r.status, r.holdDay, r.sellBy, r.source, r.headline, r.reason].map(esc).join(","),
    ),
  ].join("\n");
}

export function LedgerTable({ rows }: { rows: LedgerRow[] }) {
  const router = useRouter();
  const [status, setStatus] = useState<StatusFilter>("trades");
  const [source, setSource] = useState("");
  const [day, setDay] = useState("");
  const [query, setQuery] = useState("");
  const [sorting, setSorting] = useState<SortingState>([{ id: "at", desc: true }]);

  const sources = useMemo(() => [...new Set(rows.map((r) => r.source).filter((s): s is string => !!s))].sort(), [rows]);
  const days = useMemo(() => [...new Set(rows.map((r) => r.day))].sort().reverse(), [rows]);
  const data = useMemo(() => {
    const qy = query.trim().toUpperCase();
    return rows.filter(
      (r) =>
        (status === "all" ||
          (status === "trades" && r.status !== "rejected") ||
          r.status === status) &&
        (!source || r.source === source) &&
        (!day || r.day === day) &&
        (!qy || r.symbol.includes(qy)),
    );
  }, [rows, status, source, day, query]);

  const table = useTable({ features, columns, data, state: { sorting }, onSortingChange: setSorting });
  const sorted = table.getRowModel().rows;

  const download = () => {
    const blob = new Blob([toCsv(sorted.map((r) => r.original))], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "anchorline-paper-ledger.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const control = "min-h-11 rounded-md border border-line bg-surface px-3 text-[14px]";
  return (
    <div>
      <div className="no-print mb-3 flex flex-wrap items-end gap-3" role="group" aria-label="Ledger filters">
        <label className="flex flex-col gap-1 text-[12px] leading-4 font-medium text-ink-2">
          Show
          <select className={control} value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
            <option value="trades">Trades (open and closed)</option>
            <option value="open">Open only</option>
            <option value="closed">Closed only</option>
            <option value="rejected">Rejected opportunities</option>
            <option value="all">Everything</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] leading-4 font-medium text-ink-2">
          Source
          <select className={control} value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">All sources</option>
            {sources.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] leading-4 font-medium text-ink-2">
          Day (US session)
          <select className={control} value={day} onChange={(e) => setDay(e.target.value)}>
            <option value="">All days</option>
            {days.map((d) => (
              <option key={d} value={d}>
                {fmtDay(d)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] leading-4 font-medium text-ink-2">
          Ticker
          <input className={cx(control, "w-32 uppercase")} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. NVDA" />
        </label>
        <button type="button" onClick={download} disabled={sorted.length === 0} className={cx(control, "ml-auto text-brand hover:bg-surface-2 disabled:text-ink-2")}>
          Export CSV
        </button>
      </div>
      <p className="mb-2 text-[12px] text-ink-2" aria-live="polite">
        {sorted.length} of {rows.length} row{rows.length === 1 ? "" : "s"} shown
      </p>

      {sorted.length === 0 ? (
        <div className="rounded-md border border-dashed border-line bg-surface px-4 py-6">
          <p className="font-medium">{rows.length === 0 ? "No trades yet — the pilot starts 14 Dec 2026." : "No rows match these filters."}</p>
          <p className="mt-1 text-ink-2">
            {rows.length === 0
              ? "Every trade will be listed here with its news trigger, reason and outcome. Rejected opportunities are available through the Show filter."
              : "Change the filters above to see more."}
          </p>
        </div>
      ) : (
        <>
          {/* Desktop / tablet table */}
          <div className="hidden overflow-auto rounded-md border border-line bg-surface md:block md:max-h-[70vh]" role="region" aria-label="Trade ledger" tabIndex={0}>
            <table className="w-full border-collapse">
              <caption className="sr-only">Trade ledger. Select a row to open the decision inspector.</caption>
              <thead>
                {table.getHeaderGroups().map((g) => (
                  <tr key={g.id}>
                    {g.headers.map((h, i) => {
                      const sortDir = h.column.getIsSorted();
                      const canSort = h.column.getCanSort();
                      return (
                        <th
                          key={h.id}
                          scope="col"
                          aria-sort={sortDir === "asc" ? "ascending" : sortDir === "desc" ? "descending" : undefined}
                          className={cx(
                            "sticky top-0 z-10 bg-surface-2 px-3 py-2 text-[12px] leading-4 font-medium whitespace-nowrap text-ink-2",
                            NUMERIC.has(h.column.id) ? "text-right" : "text-left",
                            i === 0 && "left-0 z-20",
                          )}
                        >
                          {canSort ? (
                            <button type="button" onClick={h.column.getToggleSortingHandler()} className="inline-flex min-h-6 items-center gap-1 hover:text-ink">
                              <table.FlexRender header={h} />
                              <span aria-hidden="true">{sortDir === "asc" ? "↑" : sortDir === "desc" ? "↓" : "↕"}</span>
                            </button>
                          ) : (
                            <table.FlexRender header={h} />
                          )}
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody>
                {sorted.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => router.push(`/karthik/trades/${row.original.id}`)}
                    className="h-9 cursor-pointer border-t border-line bg-surface transition-colors duration-120 ease-out hover:bg-surface-2"
                  >
                    {row.getAllCells().map((cell, i) => (
                      <td
                        key={cell.id}
                        className={cx("px-3 py-2 align-top text-[13px] leading-[18px]", NUMERIC.has(cell.column.id) && "text-right", i === 0 && "sticky-col")}
                      >
                        <table.FlexRender cell={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile stacked rows */}
          <ul className="divide-y divide-line rounded-md border border-line bg-surface md:hidden" aria-label="Trade ledger">
            {sorted.map((row) => {
              const r = row.original;
              return (
                <li key={row.id}>
                  <Link href={`/karthik/trades/${r.id}`} className="block min-h-11 px-3 py-3 text-ink no-underline hover:no-underline active:bg-surface-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex items-baseline gap-2">
                        <span className="font-mono text-[13px] font-medium">{r.symbol}</span>
                        <span className="text-[12px] text-ink-2">{r.side}</span>
                        <StatusChip row={r} />
                      </span>
                      <PnlCell value={r.pnl} />
                    </div>
                    <p className="mt-1 line-clamp-2 text-[14px] text-ink-2">{r.reason}</p>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-ink-2">
                      <span className="tnum">{fmtIst(r.at)}</span>
                      {r.status === "open" ? <HeldCell row={r} /> : null}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
