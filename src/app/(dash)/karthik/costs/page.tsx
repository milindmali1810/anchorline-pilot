import type { Metadata } from "next";
import { Suspense } from "react";
import { CostsPage } from "@/components/dash/pages/Insight";
import { ListSkeleton } from "@/components/dash/skeletons";

export const metadata: Metadata = { title: "Costs & system" };

export default function Page() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <CostsPage />
    </Suspense>
  );
}
