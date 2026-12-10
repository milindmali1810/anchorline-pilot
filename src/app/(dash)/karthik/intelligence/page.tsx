import type { Metadata } from "next";
import { Suspense } from "react";
import { IntelligenceView } from "@/components/karthik/IntelligenceView";
import { AccessNeeded, DashFrame, DataBanners, PageTitle } from "@/components/shell/frame";
import { attempt, guard } from "@/components/shell/guard";
import { ErrorNote, Skeleton } from "@/components/ui/primitives";
import { getIntelligence } from "@/queries/intelligence";

export const metadata: Metadata = { title: "Intelligence" };

export default function IntelligencePage() {
  return (
    <DashFrame route="Investment head" roles={["karthik"]} tab="intelligence">
      <Suspense
        fallback={
          <div aria-busy="true" className="space-y-4 pt-6">
            <span className="sr-only">Loading intelligence…</span>
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-[104px] w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        }
      >
        <Intelligence />
      </Suspense>
    </DashFrame>
  );
}

async function Intelligence() {
  const session = await guard("karthik");
  if (!session) return <AccessNeeded />;
  const r = await attempt(getIntelligence);
  return (
    <>
      <PageTitle title="Intelligence">What the system read, how it judged it, and how far it trusts each source.</PageTitle>
      <DataBanners />
      <div className="mt-4">{r.ok ? <IntelligenceView d={r.data} /> : <ErrorNote what="intelligence" />}</div>
    </>
  );
}
