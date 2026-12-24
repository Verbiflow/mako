import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { archiveAnywayWords } from "@mako/host/contracts/cloud-archive"
import type { CloudArchiveOutcome, CloudArchiveStep } from "@mako/host/contracts/thread-lifecycle"
import { localWords } from "@mako/protocol/computer-words"

/**
 * A cloud Thread's archive or restore, as a window shows it: one toast per cloud Thread, from the host's first step to
 * the outcome. Archiving it in the cloud takes a few seconds (its machine wakes, packs its checkout and history, and
 * goes); each step says what's happening, and the outcome says what changed, or why nothing did.
 */

const STEP_WORDS = {
  packing: { title: "Archiving thread", description: "Saving its checkout and history in the cloud" },
  ending: { title: "Archiving thread", description: "Ending its cloud machine" },
  bringing: { title: "Restoring thread", description: localWords("Bringing its checkout and history to this Mac") },
} satisfies Record<CloudArchiveStep["kind"], { title: string; description: string }>

/**
 * How many times each cloud Thread's archive was asked again from its toast. A toast whose button was pressed is
 * removed a moment later by its ID, with whatever toast took that ID since, so the next ask's steps and outcome need
 * an ID of their own.
 */
const asked = new Map<string, number>()
const toastId = (thread: string) => `cloud-archive:${thread}:${asked.get(thread) ?? 0}`
/** `ask`, in a toast of its own. */
const anew = (thread: string, ask: () => void) => () => {
  asked.set(thread, (asked.get(thread) ?? 0) + 1)
  ask()
}

/** A step the host said: the cloud Thread's toast shows it. */
export function cloudArchiveStepped(step: CloudArchiveStep): void {
  const words = STEP_WORDS[step.kind]
  toast.loading(words.title, { id: toastId(step.thread), description: words.description })
}

/**
 * The outcome, in the same toast. `archiving`: what the person asked, archiving or restoring. When its machine couldn't
 * start: `again` asks once more, and `anyway` archives it without its machine, keeping what the toast says it keeps.
 */
export function cloudArchiveSettled(outcome: CloudArchiveOutcome, archiving: boolean, anyway: () => void, again: () => void): void {
  const id = toastId(outcome.thread)
  if (outcome.kind === "archived") {
    toast.success("Thread archived", { id, description: "Its cloud machine is gone and its history is kept. Restore it from Archived." })
    return
  }
  if (outcome.kind === "restored") {
    toast.success("Thread restored", { id, description: localWords("It runs on this Mac again.") })
    return
  }
  if (outcome.anyway) {
    toast.error("The thread wasn't archived", {
      id,
      description: archiveAnywayWords(outcome.reason),
      duration: ACTION_TOAST_MS,
      // Losing work is never the only way out: trying again comes first.
      action: { label: "Try again", onClick: anew(outcome.thread, again) },
      cancel: { label: "Archive anyway", onClick: anew(outcome.thread, anyway) },
    })
    return
  }
  toast.error(archiving ? "The thread wasn't archived" : "The thread wasn't restored", { id, description: outcome.reason })
}
