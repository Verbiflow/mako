import type { tidyDecisions } from "./tidy.js"
import { z } from "zod"
import type { MethodTable } from "../base/methods.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import { GATEWAY_CLIENT, hostClient, hostSocketCall, personalDevice } from "../base/host-client.js"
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
export function declareThreadMarkMethods(methods: MethodTable, input: { store: ThreadStore | null; emit(event: HostEvent): void; review: ReturnType<typeof tidyDecisions>["review"] }) {
  const { store, emit } = input
  methods.handle("mako:thread-marks", (): ThreadMarkEntry[] => store?.marks() ?? [])
  methods.handle("mako:thread-mark", (operationId: string, thread: string, change: ThreadMarkChange): ThreadMarkEntry => {
    if (!store) throw new Error("This Mako couldn't open its Thread store, so it can't mark a Thread.")
    const parsed = ThreadMarkChangeSchema.parse(change)
    const human = !hostSocketCall()?.sessionProof && (!hostClient().startsWith(GATEWAY_CLIENT) || personalDevice())
    if (parsed.review && !human) throw new Error("Open this suggestion in your review list.")
    const entry = parsed.review ? input.review(ThreadIdSchema.parse(thread), parsed.review, OperationIdSchema.parse(operationId)) : store.markThread({
      operationId: OperationIdSchema.parse(operationId),
      thread: ThreadIdSchema.parse(thread),
      change: parsed,
      actor: store.person(),
      humanDone: parsed.humanDone === true && human,
    })
    emit({ type: "thread-marks", marks: [entry] })
    return entry
  })
}

/**
 * Work started in Thread `thread`, carried by `carrier` (the message its turn carries, the person's steer, or undefined
 * for a turn its harness started by itself), wherever it runs: this Mac (`core.ts`'s `turnStarted`), the cloud or
 * another device (`CloudConversations`, as their batches reach this Mac, once a turn). Work that starts in a Done Thread
 * ends its Done (`ThreadStore.workStarted`), so it reads as at work on every surface (the rail and its "N done", the
 * phone, an Apex's Overview, an issue's Threads) and never sits folded away with its spinner going. Whoever's work it
 * is: the person's message, typed, queued or steered in, an automation's run or the API's continue, another agent's,
 * Fins' news, or a turn its harness started by itself. The one that leaves it is Mako's own note of what happened
 * (`isMakoNote`: the pull request's outcome, a wait that fired) in a Thread that a merge or its issues closing marked
 * Done: that's the same news telling the agent, not new work. A person's Done ends at any turn, as they resumed it.
 *
 * A mark that lands while a turn runs (the pull request merged as the agent lands it) stands: that turn is the work
 * that merged, and the next one ends it.
 */
export function doneEndsAtWork(input: { store: ThreadStore | null; emit(event: HostEvent): void }, thread: string | undefined, carrier: Pick<LiveRequest, "actor"> | undefined): void {
  const { store, emit } = input
  const id = ThreadIdSchema.safeParse(thread)
  if (!store?.writable || !id.success) return
  const mark = store.markEntry(id.data)
  if (!mark?.tidy && mark?.status !== "done") return
  if (mark.status === "done" && mark.by !== "person" && isMakoNote(carrier?.actor)) return
  const entry = store.workStarted(id.data)
  if (entry) emit({ type: "thread-marks", marks: [entry] })
}

/** The message a running turn carries: it stays `dispatching` through its turn. Undefined for a turn its harness began by itself. */
export function turnCarrier(requests: readonly Pick<LiveRequest, "status" | "actor">[] | undefined): Pick<LiveRequest, "actor"> | undefined {
  return requests?.find((request) => request.status === "dispatching")
}
