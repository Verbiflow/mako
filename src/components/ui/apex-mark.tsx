import { FIN } from "@/components/ui/mako-mark"
import { cn } from "@/lib/utils"

/**
 * An Apex: the Mako fin leading its pod, two smaller fins trailing behind it, one above and one below, as a lead
 * shark's Fins follow it. Worn on its row's badge, its strip's count, its panel and its chips. Each fin is the brand's
 * own path (`FIN`), placed: the lone fin stays `MakoMark`'s, and the trailing pair tells the two apart at a glance.
 * Solid shapes with no strokes or nodes, so at 10 to 16 px it can't be read as a Git branch beside `GitBranchIcon`.
 */
export function ApexMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" fill="currentColor" className={cn("size-3.5 shrink-0", className)}>
      <path d={FIN} transform="translate(4.562 1.434) scale(0.41)" />
      <path d={FIN} transform="translate(-1.342 -0.487) scale(0.27)" />
      <path d={FIN} transform="translate(-1.342 8.013) scale(0.27)" />
    </svg>
  )
}
