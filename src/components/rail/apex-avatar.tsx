import type { CSSProperties } from "react"
import { ApexMark } from "@/components/ui/apex-mark"
import { GENERATED_ICONS, identityHash } from "@/lib/project-icons"
import { cn } from "@/lib/utils"

/**
 * An Apex's face on the rail: a round tile (a square is a project's alone) in a hue its Thread picks from the project
 * icons' set, the Apex's mark (a lead fin and its pod) on it. The same Apex wears the same hue on every device.
 */
export function ApexAvatar({ thread, size = 16, className }: { thread: string; size?: number; className?: string }) {
  const hue = GENERATED_ICONS[identityHash(thread) % GENERATED_ICONS.length]!.hue
  // SAFETY: a custom property passes through React's style as named; CSSProperties lists only the standard ones.
  const style = { "--avatar-hue": hue, width: size, height: size } as CSSProperties
  return (
    <span aria-hidden data-apex-avatar style={style} className={cn("rail-avatar flex shrink-0 items-center justify-center rounded-full", className)}>
      <ApexMark className={size >= 20 ? "size-3.5" : "size-2.5"} />
    </span>
  )
}
