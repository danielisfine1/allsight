import { Skeleton } from "@/components/ui/skeleton";

// First load: skeletons the size of the final layout, so nothing jumps when
// the data arrives (09 §4). Refetches keep the previous frame instead.
export default function OverviewLoading() {
  return (
    <div aria-busy aria-label="Loading the Overview" className="flex flex-col">
      <div className="flex h-[45px] items-center gap-2 border-b px-4 md:px-6">
        <Skeleton className="h-7 w-52" />
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-7 w-20" />
      </div>
      <div className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <div className="grid gap-3 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-52 rounded-lg" />
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-48 rounded-lg" />
          <Skeleton className="h-48 rounded-lg" />
        </div>
        <Skeleton className="h-72 rounded-lg" />
        <Skeleton className="h-[26rem] rounded-lg" />
      </div>
    </div>
  );
}
