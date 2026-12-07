import type { ComponentProps } from "react"
import { observeVisibleAnimation } from "@/lib/visible-animation"
import { cn } from "@/lib/utils"

/**
 * A placeholder bar whose glint (`.skeleton::after`) crosses it while what it stands for loads. The glint runs on the
 * gate every spinner and sweep runs on (`observeVisibleAnimation`): off screen, in a hidden or unattended window, or
 * under reduced motion it rests, and it moves again once seen.
 */
function Skeleton({ className, ...props }: ComponentProps<"span">) {
  return <span ref={observeVisibleAnimation} data-slot="skeleton" aria-hidden className={cn("skeleton", className)} {...props} />
}

export { Skeleton }
