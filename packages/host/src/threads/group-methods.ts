import type { MethodTable } from "../base/methods.js"
import type { ThreadStore } from "./store.js"
import type { ThreadGroup } from "../contracts/thread-groups.js"
import type { ThreadPurpose } from "../contracts/thread-purposes.js"
import type { ThreadOrigin } from "../contracts/thread-origins.js"
import type { ThreadSplit } from "../contracts/thread-splits.js"
import { SessionIdSchema, ThreadIdSchema, type ThreadPlacement } from "../contracts/thread-identity.js"

/**
 * A window's view of multi-Session Threads: the groups to draw, and a new
 * Session in a Thread for a `+` tab's first send. The operation ID is the
 * tab's own, so a send repeated after a dropped connection gets the Session
 * the first attempt created.
 */
export function declareThreadGroupMethods(methods: MethodTable, store: ThreadStore | null, announceGroup: (thread: string) => void, problem?: string, notify?: (message: string) => void, publicationOwner?: () => string | undefined) {
  // Every window asks for groups as it loads: without a store each says why,
  // and a store started over after damage is told once.
  let told = false
  methods.handle("mako:thread-groups", (): ThreadGroup[] => {
    if (!store) {
      if (problem) throw new Error(problem)
      return []
    }
    if (problem && !told) {
      told = true
      notify?.(problem)
    }
    return store.groups()
  })
  methods.handle("mako:thread-purposes", (): ThreadPurpose[] => store?.purposes() ?? [])
  // A Thread's header names where it came from (a fork's source, the Thread it was opened beside), where its Fins stay.
  methods.handle("mako:thread-origin", (thread: string): ThreadOrigin | null => store?.threadOrigin(ThreadIdSchema.parse(thread)) ?? null)
  // The Threads the split made, for a window to carry its new-tab drafts to them once (`carryDrafts`).
  methods.handle("mako:thread-splits", (): ThreadSplit[] => store?.threadSplits() ?? [])
  // `session`: the ID a device gave a `+` tab in a Thread that moved to this cloud machine, so both name it alike.
  methods.handle("mako:thread-create-session", (operationId: string, thread: string, session?: string): ThreadPlacement => {
    if (!store) throw new Error("This Mako couldn't open its Thread store, so it can't add a session to a Thread.")
    const placed = store.createSession({
      operationId, creator: publicationOwner?.(), thread: ThreadIdSchema.parse(thread), actor: store.person(),
      ...session && { session: SessionIdSchema.parse(session) },
    })
    announceGroup(placed.thread)
    return placed
  })
}
