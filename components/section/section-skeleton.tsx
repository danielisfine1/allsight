import { Skeleton } from "@/components/ui/skeleton";

// First load of a section page: skeletons the size of the layout (09 §4).
export function SectionSkeleton({ label, tiles = 4 }: { label: string; tiles?: number }) {
  return (
    <div aria-busy aria-label={label} className="flex flex-col">
      <div className="flex h-[45px] items-center gap-2 border-b px-4 md:px-6">
        <Skeleton className="h-7 w-52" />
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-7 w-20" />
      </div>
      <div className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <Skeleton className="h-7 w-64" />
        {tiles > 0 && (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: tiles }, (_, i) => (
              <Skeleton key={i} className="h-32 rounded-lg" />
            ))}
          </div>
        )}
        <Skeleton className="h-80 rounded-lg" />
        <Skeleton className="h-64 rounded-lg" />
      </div>
    </div>
  );
}
