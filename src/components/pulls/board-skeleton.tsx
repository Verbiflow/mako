import { Skeleton } from "@/components/ui/skeleton"

/** The list's shape while its first read is out, or its code (`pulls-panel.tsx`): a section header and a few dense rows. */
export function BoardSkeleton() {
  return (
    <div data-board-loading aria-busy className="flex flex-col gap-1 px-2 pt-2">
      <Skeleton className="mb-2 h-3 w-24" />
      {[72, 58, 80, 64].map((width) => (
        <div key={width} className="flex h-11 items-center gap-2">
          <Skeleton className="size-3.5 shrink-0" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-2.5 w-16" />
            <Skeleton className="h-3" style={{ width: `${width}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}
