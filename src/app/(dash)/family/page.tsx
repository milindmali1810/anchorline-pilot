import type { Metadata } from "next";
import { Suspense } from "react";
import { FamilyPage } from "@/components/dash/pages/Family";
import { PageSkeleton } from "@/components/dash/skeletons";

export const metadata: Metadata = { title: "Family view" };

export default function Page({ searchParams }: PageProps<"/family">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Family searchParams={searchParams} />
    </Suspense>
  );
}

async function Family({ searchParams }: { searchParams: PageProps<"/family">["searchParams"] }) {
  const sp = await searchParams;
  const f = typeof sp.f === "string" ? sp.f : null;
  return <FamilyPage familyId={f} />;
}
