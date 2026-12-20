import { cn } from "@/lib/utils"

/**
 * A tab of the Output dock: a square cell, full height, on the strip's tone.
 * A shown tab takes the output's own page colour, so it opens straight into
 * the output below it.
 */
export function dockTab(shown: boolean): string {
  return cn(
    "group relative flex h-full shrink-0 items-center gap-1 px-3 text-ui transition-[background-color,color] duration-150 ease-(--ease-out)",
    shown ? "bg-terminal text-foreground" : "text-muted-foreground/80 hover:bg-fill-hover hover:text-foreground"
  )
}

/** A text button inside one of the dock's bars: nearly square, no icon. */
export function dockButton(tone: "primary" | "plain"): string {
  return cn(
    "pressable inline-flex h-7 shrink-0 items-center px-3 text-ui font-medium whitespace-nowrap transition-[background-color,color,opacity] duration-150 disabled:pointer-events-none disabled:opacity-40",
    tone === "primary"
      ? "bg-foreground text-terminal hover:bg-foreground/88"
      : "text-foreground bg-fill-hover hover:bg-fill-selected"
  )
}
