import type { Metadata } from "next";
import { Suspense } from "react";
import { OwnerSkeleton, OwnerView } from "@/components/owner/OwnerView";
import { AccessNeeded, DashFrame, DataBanners } from "@/components/shell/frame";
import { attempt, guard } from "@/components/shell/guard";
import { ErrorNote } from "@/components/ui/primitives";
import { getOwnerSummary } from "@/queries/owner";

export const metadata: Metadata = { title: "Owner summary" };

export default function OwnerPage() {
  return (
    <DashFrame route="Owner summary" roles={["owner", "karthik"]}>
      <Suspense fallback={<OwnerSkeleton />}>
        <Owner />
      </Suspense>
    </DashFrame>
  );
}

async function Owner() {
  const session = await guard("owner", "karthik");
  if (!session) return <AccessNeeded />;
  const r = await attempt(getOwnerSummary);
  return (
    <>
      <h1 className="sr-only">Owner summary of the paper-trading pilot</h1>
      <DataBanners />
      {r.ok ? <OwnerView d={r.data} /> : <div className="pt-6"><ErrorNote what="the summary" /></div>}
    </>
  );
}
