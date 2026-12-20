import { TerminalSquareIcon } from "lucide-react"
import { Blank } from "@/components/ui/kit"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { stage } from "@/state/stage"
import { outputsOf, threadAppDriver, useThreadApp } from "@/state/thread-app"
import { AppOutputTabs, AppOutputView } from "./app-output"
import { dockButton } from "./dock-tab-style"

/** The dock below the conversation: what the folder's app and its checks print, one tab per process or step. */
export function OutputPanel() {
  const { cwd } = useWorkspaceFocus()
  const ready = useThreadApp((state) => state.byCwd[cwd ?? ""]?.kind === "ready")
  const shown = useThreadApp((state) => {
    const view = state.byCwd[cwd ?? ""]
    const key = state.shown?.cwd === cwd ? state.shown?.key : undefined
    if (view?.kind !== "ready") return undefined
    const outputs = outputsOf(view, key)
    // An output that ended (an install that finished) gives way to the app's first process.
    return outputs.some((output) => output.key === key) ? key : outputs.find((output) => output.key.startsWith("process:"))?.key
  })
  return (
    <div data-output-panel className="relative flex h-full min-h-0 min-w-0 flex-col bg-terminal">
      <header
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget) stage.toggleDockExpanded()
        }}
        className="relative flex h-9 shrink-0 items-stretch bg-shell shadow-[inset_0_-1px_0_var(--hairline)]"
      >
        <AppOutputTabs cwd={cwd} shown={shown} />
      </header>
      {shown && cwd ? (
        <AppOutputView cwd={cwd} outputKey={shown} />
      ) : (
        <Blank
          icon={<TerminalSquareIcon />}
          title="Nothing running"
          body="What this folder's app and its checks print shows here."
          action={
            cwd && ready ? (
              <button type="button" onClick={() => threadAppDriver()?.start(cwd)} className={dockButton("plain")}>
                Start app
              </button>
            ) : undefined
          }
        />
      )}
    </div>
  )
}
