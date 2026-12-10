import type { Metadata } from "next";
import { Suspense } from "react";
import { OperationsView } from "@/components/karthik/OperationsView";
import { AccessNeeded, DashFrame, DataBanners, PageTitle } from "@/components/shell/frame";
import { attempt, guard } from "@/components/shell/guard";
import { ErrorNote, Skeleton } from "@/components/ui/primitives";
import { getOperations } from "@/queries/operations";

export const metadata: Metadata = { title: "Operations & Cost" };

export default function OperationsPage() {
  return (
    <DashFrame route="Investment head" roles={["karthik"]} tab="operations">
      <Suspense
        fallback={
          <div aria-busy="true" className="space-y-4 pt-6">
            <span className="sr-only">Loading operations and cost…</span>
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-[104px] w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        }
      >
        <Operations />
      </Suspense>
    </DashFrame>
  );
}

async function Operations() {
  const session = await guard("karthik");
  if (!session) return <AccessNeeded />;
  const r = await attempt(getOperations);
  return (
    <>
      <PageTitle title="Operations & Cost">What the pilot costs to run each day, and whether every scheduled job is healthy.</PageTitle>
      <DataBanners />
      <div className="mt-4">{r.ok ? <OperationsView d={r.data} /> : <ErrorNote what="operations and cost" />}</div>
    </>
  );
}
