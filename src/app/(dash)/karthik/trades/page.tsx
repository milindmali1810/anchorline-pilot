import type { Metadata } from "next";
import { Suspense } from "react";
import { TradesSkeleton, TradesView } from "@/components/karthik/TradesView";
import { AccessNeeded, DashFrame, DataBanners, PageTitle } from "@/components/shell/frame";
import { guard } from "@/components/shell/guard";

export const metadata: Metadata = { title: "Trades" };

export default function TradesPage() {
  return (
    <DashFrame route="Investment head" roles={["karthik"]} tab="trades">
      <Suspense fallback={<TradesSkeleton />}>
        <Trades />
      </Suspense>
    </DashFrame>
  );
}

async function Trades() {
  const session = await guard("karthik");
  if (!session) return <AccessNeeded />;
  return (
    <>
      <PageTitle title="Trade ledger">
        Every position the system opened, with its news trigger and outcome. Select a row to see the full decision record.
      </PageTitle>
      <DataBanners />
      <div className="mt-4">
        <TradesView />
      </div>
    </>
  );
}
