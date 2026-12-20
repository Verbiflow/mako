import { lazy, Suspense } from "react"
import { Shimmer } from "@/components/ui/shimmer"

// The dock draws through xterm, which the desk's start never needs: its code loads when the dock first opens.
const Panel = lazy(() => import("@/components/inspector/output-panel").then((module) => ({ default: module.OutputPanel })))

export function OutputPanel() {
  return (
    <Suspense fallback={<p className="p-3 text-ui"><Shimmer text="Loading output…" /></p>}>
      <Panel />
    </Suspense>
  )
}
