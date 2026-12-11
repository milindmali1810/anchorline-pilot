import type { Metadata } from "next";
import { Suspense } from "react";
import { TradeStory } from "@/components/dash/pages/TradeStory";
import { ListSkeleton } from "@/components/dash/skeletons";

export const metadata: Metadata = { title: "Trade story" };

export default function Page({ params }: PageProps<"/karthik/trades/[id]">) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <Story params={params} />
    </Suspense>
  );
}

async function Story({ params }: { params: PageProps<"/karthik/trades/[id]">["params"] }) {
  const { id } = await params;
  return <TradeStory id={id} />;
}
