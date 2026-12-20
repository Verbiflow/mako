import { lazy, Suspense } from "react"
import { Shimmer } from "@/components/ui/shimmer"

// The panel's code and the prompt icons' font load together, and no terminal opens before the font is there
// (`terminal-symbols.ts`): xterm rasterises each glyph once, and an icon drawn before the font arrived stays blank.
const Panel = lazy(() =>
  Promise.all([
    import("@/components/inspector/terminal-panel"),
    import("@/lib/terminal-symbols").then((module) => module.loadTerminalSymbols()),
  ]).then(([module]) => ({
    default: module.TerminalPanel,
  }))
)

export function TerminalPanel() {
  return (
    <Suspense fallback={<p className="p-3 text-ui"><Shimmer text="Loading terminal…" /></p>}>
      <Panel />
    </Suspense>
  )
}
