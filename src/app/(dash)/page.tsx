// The whole dashboard on one page: seven screen-sized folds, reached from the sticky nav.
// Each fold loads its own data and streams in independently.
import { Suspense } from "react";
import { CostsFold } from "@/components/dash/folds/CostsFold";
import { FamilyFold } from "@/components/dash/folds/FamilyFold";
import { FoldSkeleton } from "@/components/dash/folds/Fold";
import { HoldingsFold } from "@/components/dash/folds/HoldingsFold";
import { NewsFold } from "@/components/dash/folds/NewsFold";
import { OverviewFold } from "@/components/dash/folds/OverviewFold";
import { RulesFold } from "@/components/dash/folds/RulesFold";
import { TradesFold } from "@/components/dash/folds/TradesFold";

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <>
      <Suspense fallback={<FoldSkeleton id="overview" />}>
        <OverviewFold />
      </Suspense>
      <Suspense fallback={<FoldSkeleton id="trades" />}>
        <TradesFold />
      </Suspense>
      <Suspense fallback={<FoldSkeleton id="holdings" />}>
        <HoldingsFold />
      </Suspense>
      <Suspense fallback={<FoldSkeleton id="news" />}>
        <NewsFold />
      </Suspense>
      <Suspense fallback={<FoldSkeleton id="rules" />}>
        <RulesFold />
      </Suspense>
      <Suspense fallback={<FoldSkeleton id="costs" />}>
        <CostsFold />
      </Suspense>
      <Suspense fallback={<FoldSkeleton id="family" />}>
        <FamilyFold searchParams={searchParams} />
      </Suspense>
    </>
  );
}
