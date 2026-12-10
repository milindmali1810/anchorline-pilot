// Trades section body: ledger with filters. Used by /karthik/trades and /karthik/trades/[id] (behind the drawer).
import { getLedger } from "@/queries/trades";
import { attempt } from "../shell/guard";
import { ErrorNote, Skeleton } from "../ui/primitives";
import { LedgerTable } from "./LedgerTable";

export async function TradesView() {
  const r = await attempt(getLedger);
  if (!r.ok) return <ErrorNote what="the trade ledger" />;
  return <LedgerTable rows={r.data} />;
}

export function TradesSkeleton() {
  return (
    <div aria-busy="true" className="mt-4 space-y-3">
      <span className="sr-only">Loading trades…</span>
      <Skeleton className="h-11 w-full max-w-2xl" />
      {Array.from({ length: 8 }, (_, i) => (
        <Skeleton key={i} className="h-9 w-full" />
      ))}
    </div>
  );
}
