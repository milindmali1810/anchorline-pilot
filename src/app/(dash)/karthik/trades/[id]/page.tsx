import type { Metadata } from "next";
import { Suspense } from "react";
import { InspectorBody } from "@/components/karthik/InspectorBody";
import { InspectorDrawer } from "@/components/karthik/InspectorDrawer";
import { TradesSkeleton, TradesView } from "@/components/karthik/TradesView";
import { AccessNeeded, DashFrame, PageTitle } from "@/components/shell/frame";
import { attempt, guard } from "@/components/shell/guard";
import { ErrorNote, Skeleton } from "@/components/ui/primitives";
import { getDecision } from "@/queries/trades";

export const metadata: Metadata = { title: "Decision" };

// Deep-linkable decision inspector: the ledger renders underneath, the drawer overlays it.
export default function DecisionPage({ params }: PageProps<"/karthik/trades/[id]">) {
  return (
    <DashFrame route="Investment head" roles={["karthik"]} tab="trades">
      <Suspense fallback={<TradesSkeleton />}>
        <Decision params={params} />
      </Suspense>
    </DashFrame>
  );
}

async function Decision({ params }: { params: PageProps<"/karthik/trades/[id]">["params"] }) {
  const session = await guard("karthik");
  if (!session) return <AccessNeeded />;
  const { id } = await params;
  return (
    <>
      <PageTitle title="Trade ledger" />
      <div className="mt-4">
        <TradesView />
      </div>
      <Suspense
        fallback={
          <InspectorDrawer title="Decision">
            <div aria-busy="true" className="space-y-3 p-4">
              <span className="sr-only">Loading decision…</span>
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          </InspectorDrawer>
        }
      >
        <DecisionDrawer id={id} />
      </Suspense>
    </>
  );
}

async function DecisionDrawer({ id }: { id: string }) {
  const r = await attempt(() => getDecision(id));
  if (!r.ok) {
    return (
      <InspectorDrawer title="Decision">
        <div className="p-4">
          <ErrorNote what="this decision" />
        </div>
      </InspectorDrawer>
    );
  }
  if (!r.data) {
    return (
      <InspectorDrawer title="Decision not found">
        <div className="p-4">
          <p className="font-medium">No trade or rejected opportunity has this id.</p>
          <p className="mt-1 text-ink-2">The link may be mistyped, or the record belongs to another database. Close this panel to return to the ledger.</p>
        </div>
      </InspectorDrawer>
    );
  }
  return (
    <InspectorDrawer title={`Decision · ${r.data.symbol}`}>
      <InspectorBody d={r.data} />
    </InspectorDrawer>
  );
}
