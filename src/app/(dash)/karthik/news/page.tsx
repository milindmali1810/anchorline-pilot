import type { Metadata } from "next";
import { Suspense } from "react";
import { NewsPage } from "@/components/dash/pages/Insight";
import { ListSkeleton } from "@/components/dash/skeletons";

export const metadata: Metadata = { title: "News & AI" };

export default function Page() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <NewsPage />
    </Suspense>
  );
}
