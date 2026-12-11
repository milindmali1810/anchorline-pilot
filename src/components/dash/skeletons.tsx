// Loading placeholders that reserve the final layout so nothing jumps when data arrives.
import { SkeletonBlock } from "./ui";

export function PageSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <SkeletonBlock className="h-36 w-full rounded-[18px]" />
      <div className="grid gap-6 lg:grid-cols-3">
        <SkeletonBlock className="h-[460px] rounded-[16px] lg:col-span-2" />
        <SkeletonBlock className="h-[460px] rounded-[16px]" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <SkeletonBlock key={i} className="h-32 rounded-[16px]" />
        ))}
      </div>
    </div>
  );
}

export function ListSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <SkeletonBlock key={i} className="h-28 rounded-[16px]" />
        ))}
      </div>
      <SkeletonBlock className="h-[520px] w-full rounded-[16px]" />
    </div>
  );
}
