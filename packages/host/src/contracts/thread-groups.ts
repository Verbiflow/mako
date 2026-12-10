import { z } from "zod"
import { SessionOriginSchema } from "./thread-execution.js"
import { SessionIdSchema, ThreadIdSchema } from "./thread-identity.js"

/**
 * A Thread with more than one Session, as a window draws it: its Sessions in
 * tab order. A Thread with one Session has no group, because its row is
 * already the whole Thread.
 */
export const ThreadGroupSchema = z.lazy(() => z.object({
  id: ThreadIdSchema,
  sessions: z
    .array(
      z.object({
        id: SessionIdSchema,
        origin: SessionOriginSchema,
        /** False for a `+` Session whose first send has not started a conversation yet. */
        started: z.boolean(),
        /** The Session a fork was forked from. */
        forkOf: SessionIdSchema.optional(),
      })
    )
    .min(2),
  /**
   * An Apex's conversation that leads it now, its newest; the others are history, never woken. Only an Apex keeps
   * several conversations once a Thread is one conversation (`docs/one-conversation.md`).
   */
  live: SessionIdSchema.optional(),
}))
export type ThreadGroup = z.infer<typeof ThreadGroupSchema>

/** What changed about one Thread's grouping; `group` is null once it holds one Session. */
export interface ThreadGroupChange {
  thread: string
  group: ThreadGroup | null
}
