import { z } from "zod"
import type { MethodTable } from "../base/methods.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import { ThreadMarkChangeSchema, type ThreadMarkChange, type ThreadMarkEntry } from "../contracts/thread-marks.js"
import { isMakoNote, ThreadIdSchema } from "../contracts/thread-identity.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import type { ThreadStore } from "./store.js"

const OperationIdSchema = z.string().uuid()

/**
 * What the person marks Threads with, for every window: each Thread's workflow status and Mark as unread
 * (`contracts/thread-marks.ts`), and a change to them, receipted by its operation id so a repeat changes nothing again.
 * Every change is told to every window as `thread-marks`, and reaches the person's other devices with the Sessions
 * this host reports.
 */
export function declareThreadMarkMethods(methods: MethodTable, input: { store: ThreadStore | null; emit(event: HostEvent): void }) {
  const { store, emit } = input
  methods.handle("mako:thread-marks", (): ThreadMarkEntry[] => store?.marks() ?? [])
  methods.handle("mako:thread-mark", (operationId: string, thread: string, change: ThreadMarkChange): ThreadMarkEntry => {
    if (!store) throw new Error("This Mako couldn't open its Thread store, so it can't mark a Thread.")
    const entry = store.markThread({
      operationId: OperationIdSchema.parse(operationId),
      thread: ThreadIdSchema.parse(thread),
      change: ThreadMarkChangeSchema.parse(change),
      actor: store.person(),
    })
    emit({ type: "thread-marks", marks: [entry] })
    return entry
  })
}

/**
 * A turn began in `conversationId` (`turnStarted`), over its `requests`: work that starts in a Done Thread ends its Done
 * (`ThreadStore.workStarted`), so it reads as at work on every surface (the rail and its "N done", the phone, an Apex's
 * Overview, an issue's Threads) and never sits folded away with its spinner going. Whoever's turn it is: the person's
 * message, typed or queued, an automation's run or the API's continue, another agent's, Fins' news, or one
 * its harness started by itself. The one turn that leaves it is Mako's own note of what happened (`isMakoNote`: the
 * pull request's outcome, a wait that fired) in a Thread that a merge or its issues closing marked Done: that's the same
 * news telling the agent, not new work. A person's Done ends at any turn, as they resumed it.
 *
 * A mark that lands while a turn runs (the pull request merged as the agent lands it) stands: that turn is the work
 * that merged, and the next one ends it. Nothing is filed under "N done" until it's been Done three days
 * (`foldsAsDone`), so no Thread at work is.
 */
export function doneEndsAtWork(input: { store: ThreadStore | null; emit(event: HostEvent): void }, conversationId: string, requests: readonly Pick<LiveRequest, "status" | "actor">[] | undefined): void {
  const { store, emit } = input
  if (!store?.writable) return
  const thread = store.journalPlacement(conversationId)?.thread
  const mark = thread && store.markEntry(thread)
  if (!thread || mark?.status !== "done") return
  // The message its turn carries stays `dispatching` through the turn; a turn its harness started by itself has none.
  const carrier = requests?.find((request) => request.status === "dispatching")
  if (mark.by !== "person" && isMakoNote(carrier?.actor)) return
  const entry = store.workStarted(thread)
  if (entry) emit({ type: "thread-marks", marks: [entry] })
}
