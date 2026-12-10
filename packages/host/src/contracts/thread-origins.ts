import { z } from "zod"
import { ThreadIdSchema } from "./thread-identity.js"

/**
 * Where a Thread came from, for its header (`docs/one-conversation.md`). A Thread is one conversation, so a fork, a
 * second conversation opened beside one, and a Session a split took out of an older Thread are each a Thread of their
 * own in their source's place. The header names the source ("Forked from …") and opens it, where its Fins stay.
 */
export const ThreadOriginSchema = z.lazy(() => z.object({
  thread: ThreadIdSchema,
  /** `fork`: forked from `from`'s conversation; `split`: one of `from`'s tabs before Threads were one conversation; `new`: opened beside `from`. */
  why: z.enum(["fork", "split", "new"]),
  from: ThreadIdSchema,
  /** The source's name when it was split, for a source since renamed or gone. */
  fromTitle: z.string().optional(),
  /** The source is gone (archived away or merged into nothing this store knows). */
  gone: z.literal(true).optional(),
}))
export type ThreadOrigin = z.infer<typeof ThreadOriginSchema>
