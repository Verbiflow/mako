import { cn } from "@/lib/utils"

/**
 * A tick across a bar at `at`, 0..1, a hairline taller than the bar so it reads over the fill and the track alike:
 * where a plan window's use would stand had it gone at an even pace. Kept inside the bar's ends.
 */
export function PaceTick({ at, className }: { at: number; className?: string }) {
  return (
    <span
      aria-hidden
      data-pace-tick
      className={cn("pointer-events-none absolute top-1/2 h-2 w-px -translate-x-1/2 -translate-y-1/2 bg-foreground/70", className)}
      style={{ left: `clamp(0.5px, ${Math.min(100, Math.max(0, at * 100))}%, calc(100% - 0.5px))` }}
    />
  )
}
