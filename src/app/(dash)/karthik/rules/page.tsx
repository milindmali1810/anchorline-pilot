import type { Metadata } from "next";
import { Suspense } from "react";
import { RulesPage } from "@/components/dash/pages/Insight";
import { ListSkeleton } from "@/components/dash/skeletons";

export const metadata: Metadata = { title: "Rules & emails" };

export default function Page() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <RulesPage />
    </Suspense>
  );
}
