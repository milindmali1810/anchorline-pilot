import { Suspense } from "react";
import { Overview } from "@/components/dash/pages/Overview";
import { PageSkeleton } from "@/components/dash/skeletons";

export default function Home() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Overview />
    </Suspense>
  );
}
