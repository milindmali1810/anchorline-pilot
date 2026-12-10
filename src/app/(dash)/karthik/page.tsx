import type { Metadata } from "next";
import { Suspense } from "react";
import { OverviewSkeleton, OverviewView } from "@/components/karthik/OverviewView";
import { AccessNeeded, DashFrame, DataBanners, PageTitle } from "@/components/shell/frame";
import { attempt, guard } from "@/components/shell/guard";
import { ErrorNote } from "@/components/ui/primitives";
import { getKarthikOverview } from "@/queries/overview";

export const metadata: Metadata = { title: "Overview" };

// Server-rendered at request time: the session cookie is read inside the Suspense boundary, so the
// static shell holds no data and every figure is queried per request.
export default function KarthikOverviewPage() {
  return (
    <DashFrame route="Investment head" roles={["karthik"]} tab="overview">
      <Suspense fallback={<OverviewSkeleton />}>
        <Overview />
      </Suspense>
    </DashFrame>
  );
}

async function Overview() {
  const session = await guard("karthik");
  if (!session) return <AccessNeeded />;
  const r = await attempt(getKarthikOverview);
  return (
    <>
      <PageTitle title="Pilot overview">Every figure links to its record: open a decision to see the news, the reason and the rule checks.</PageTitle>
      <DataBanners />
      <div className="mt-4">{r.ok ? <OverviewView d={r.data} /> : <ErrorNote what="the overview" />}</div>
    </>
  );
}
