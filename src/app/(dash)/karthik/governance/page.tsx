import type { Metadata } from "next";
import { Suspense } from "react";
import { GovernanceView } from "@/components/karthik/GovernanceView";
import { AccessNeeded, DashFrame, DataBanners, PageTitle } from "@/components/shell/frame";
import { attempt, guard } from "@/components/shell/guard";
import { ErrorNote, Skeleton } from "@/components/ui/primitives";
import { getGovernance } from "@/queries/governance";

export const metadata: Metadata = { title: "Governance" };

export default function GovernancePage() {
  return (
    <DashFrame route="Investment head" roles={["karthik"]} tab="governance">
      <Suspense
        fallback={
          <div aria-busy="true" className="space-y-4 pt-6">
            <span className="sr-only">Loading governance records…</span>
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-[104px] w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        }
      >
        <Governance />
      </Suspense>
    </DashFrame>
  );
}

async function Governance() {
  const session = await guard("karthik");
  if (!session) return <AccessNeeded />;
  const r = await attempt(getGovernance);
  return (
    <>
      <PageTitle title="Governance">The rules in force, every change to them, and the instructions received by email.</PageTitle>
      <DataBanners />
      <div className="mt-4">{r.ok ? <GovernanceView d={r.data} /> : <ErrorNote what="governance records" />}</div>
    </>
  );
}
