import { PencilIcon } from "lucide-react"
import { Keys } from "@/components/ui/kit"
import type { EditStanding } from "@/state/queued-edit"

/**
 * The line over the field while it holds a queued message being edited (`queued-edit.ts`): what the field is for, and
 * the keys. Should the message leave the queue before the save, or another device save its own words first, it says
 * so, with the one thing a save does now: send these words as a new message, or put them over the other edit. Cancel
 * and Escape leave the message as it is and bring the draft that was set aside back.
 */
export function QueuedEditBar({
  standing,
  canSteer,
  onCancel,
  onAct,
}: {
  standing: EditStanding
  /** The running turn takes a message now: ⌘↩ saves the message into it, as the row's ↑ sends it. */
  canSteer: boolean
  onCancel: () => void
  /** What Enter does now, as a button: save over the other edit, or send as a new message. */
  onAct: () => void
}) {
  const said =
    standing.kind === "sent"
      ? { what: "Already sent", act: "Send this as a new message" }
      : standing.kind === "removed"
        ? { what: "Removed from the queue", act: "Send this as a new message" }
        : standing.kind === "changed"
          ? { what: "Changed on another device", act: "Save yours over it" }
          : undefined
  return (
    <div data-queued-edit={standing.kind} role="status" className="flex min-w-0 items-center gap-1.5 px-4 pt-2.5 text-label text-faint">
      <PencilIcon aria-hidden className="size-3 shrink-0 text-sea" />
      {said ? (
        <>
          <span className="shrink-0 font-medium text-foreground">{said.what}</span>
          <span aria-hidden>·</span>
          <button
            type="button"
            data-queued-edit-action
            // Pressed, the field keeps focus and its caret.
            onMouseDown={(event) => event.preventDefault()}
            onClick={onAct}
            className="pressable min-w-0 truncate text-foreground underline decoration-hairline underline-offset-2 hover:decoration-current"
          >
            {said.act}
          </button>
        </>
      ) : (
        <span className="min-w-0 truncate font-medium text-muted-foreground">{standing.kind === "missing" ? "Original no longer waiting. Copy your draft before canceling." : "Editing queued message"}</span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {!said && canSteer ? (
          <span className="flex items-center gap-1 whitespace-nowrap">
            <Keys keys={["⌘", "↩"]} /> steers it now
          </span>
        ) : null}
        <button
          type="button"
          data-queued-edit-cancel
          onMouseDown={(event) => event.preventDefault()}
          onClick={onCancel}
          className="pressable flex items-center gap-1 px-1 py-0.5 hover:text-foreground"
        >
          Cancel <Keys keys={["esc"]} />
        </button>
      </span>
    </div>
  )
}
