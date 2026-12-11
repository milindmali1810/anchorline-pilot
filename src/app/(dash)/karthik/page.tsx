import type { Metadata } from "next";
import { Suspense } from "react";
import { TradesPage } from "@/components/dash/pages/Desk";
import { ListSkeleton } from "@/components/dash/skeletons";

export const metadata: Metadata = { title: "Trades" };

export default function Page() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <TradesPage />
    </Suspense>
  );
}
