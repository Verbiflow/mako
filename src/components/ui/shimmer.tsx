import type { ReactNode } from "react"
import { observeVisibleAnimation } from "@/lib/visible-animation"
import { cn } from "@/lib/utils"

/**
 * Loading text with a crest of light running through it. The words, and over them a copy in full ink seen through a
 * window that slides across (`.shimmer-crest` in `index.css`): both move by transform alone, so the compositor runs the
 * sweep and the page neither restyles nor repaints for it. The copy takes `className` too, so it lays out as the words
 * do. It rests while it is off screen; a part that colours itself keeps its colour only where motion is reduced.
 */
export function Shimmer({ text, children, className }: { text?: string; children?: ReactNode; className?: string }) {
  const words = children ?? text
  return (
    <span ref={observeVisibleAnimation} className={cn("shimmer-text", className)}>
      {words}
      <span aria-hidden className="shimmer-crest">
        <span className={cn("shimmer-crest-words", className)}>{words}</span>
      </span>
    </span>
  )
}
