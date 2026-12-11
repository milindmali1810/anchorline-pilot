import type { Metadata } from "next";
import { Suspense } from "react";
import { HoldingsPage } from "@/components/dash/pages/Desk";
import { ListSkeleton } from "@/components/dash/skeletons";

export const metadata: Metadata = { title: "Holdings" };

export default function Page() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <HoldingsPage />
    </Suspense>
  );
}
