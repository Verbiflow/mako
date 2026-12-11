import { lazy, Suspense } from "react"
import { ScanTextIcon } from "lucide-react"
import type { ModelTraceState } from "./use-model-trace"

const ModelTracePanel = lazy(() => import("./model-trace-panel").then((module) => ({ default: module.ModelTracePanel })))

/**
 * "What it saw", beside a finished turn's Original when Settings › Maintenance turns originals on: the context the
 * model received for the turn its prompt opened, read from the harness's record on this computer. A debugging aid for
 * steering and Mako's instruction layers, so it's offered only where the person turned that on.
 */
export function ModelTraceButton({ trace }: { trace: ModelTraceState }) {
  if (!trace.offered) return null
  return (
    <button
      id={`${trace.id}-button`}
      type="button"
      data-model-trace=""
      aria-expanded={trace.open}
      aria-controls={trace.open ? trace.id : undefined}
      onClick={() => trace.setOpen((open) => !open)}
      title="What the model saw this turn: its instructions, the words delivered, compactions, what was cut and each response"
      className="pressable flex h-5 items-center gap-1 px-1 hover:text-foreground focus-visible:text-foreground aria-expanded:text-foreground"
    >
      <ScanTextIcon className="size-3" />
      <span>What it saw</span>
    </button>
  )
}

/** The trace under the turn's footer while it's open, its code read the first time. */
export function ModelTraceRegion({ trace }: { trace: ModelTraceState }) {
  if (!trace.open || !trace.prompt) return null
  const close = () => {
    trace.setOpen(false)
    focusLater(`${trace.id}-button`)
  }
  return (
    <Suspense fallback={<p data-model-trace-loading="" aria-live="polite" className="mt-2 text-label text-muted-foreground">Reading what the model saw…</p>}>
      <ModelTracePanel id={trace.id} source={trace.source} prompt={trace.prompt} onClose={close} />
    </Suspense>
  )
}

/** Focus back on the button once the panel that held it is gone. */
function focusLater(button: string): void {
  requestAnimationFrame(() => document.getElementById(button)?.focus())
}
