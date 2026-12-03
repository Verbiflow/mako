import { Notice, NoticeAction } from "@/components/ui/notice"
import { application, useApplication } from "@/state/application"

/**
 * An update, restart or quit waiting or under way, under the title bar. Code of its own beside the dialog that starts
 * it (`application-dialog.tsx`), which the desk reads only once the window has settled (`desk/pieces.ts`).
 */
export function ApplicationNotice() {
  const lifecycle = useApplication((state) => state.lifecycle)
  const busy = useApplication((state) => state.busy)
  if (!lifecycle || lifecycle.operation.kind === "idle") return null
  const { operation, work } = lifecycle
  const label =
    operation.action === "install"
      ? "Update"
      : operation.action === "restart"
        ? "Restart"
        : "Quit"
  return (
    <Notice
      tone={operation.kind === "error" ? "danger" : operation.kind === "waiting" ? "info" : "progress"}
      title={
        operation.kind === "waiting"
          ? `${label} will begin when ${work.length ? "active work finishes" : "Mako is ready"}`
          : operation.kind === "error"
            ? operation.message
            : `${label} in progress`
      }
      description={
        operation.kind === "waiting"
          ? "You can keep working."
          : operation.kind === "error"
            ? undefined
            : "Saving conversations and closing safely…"
      }
      className="overlay-panel"
      actions={
        operation.kind === "waiting" || operation.kind === "error" ? (
          <NoticeAction disabled={busy} onClick={() => void application.cancel()}>
            {operation.kind === "waiting" ? `Cancel ${label.toLowerCase()}` : "Dismiss"}
          </NoticeAction>
        ) : null
      }
    />
  )
}
