import { personNow } from "@/state/screen-origin"
import { useContext } from "react"
import { Action } from "@/components/ui/kit"
import { TranscriptPaneContext, type ConversationScope } from "@/state/conversation-scope"
import { closeWorkbenchPane } from "@/state/session-panes"

/** A chat without focus whose Session has no transcript to stream. */
export function PaneNotice({ scope }: { scope: Extract<ConversationScope, { kind: "draft" | "missing" }> }) {
  const paneId = useContext(TranscriptPaneContext)
  return (
    <div data-pane-notice={scope.kind} className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-ui text-faint">
      <p>
        {scope.kind === "draft"
          ? `A draft${scope.title ? ` beside “${scope.title}”` : ""}, not sent yet. Click to write it here.`
          : "This session isn't in its thread any more. Close the pane or open another tab."}
      </p>
      {scope.kind === "missing" && paneId ? (
        <Action tone="tonal" size="md" onClick={() => closeWorkbenchPane(personNow(), paneId)}>
          Close pane
        </Action>
      ) : null}
    </div>
  )
}
