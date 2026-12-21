import { z } from "zod"
import { HistoryMarkSchema, HistoryReadSchema } from "./watcher-child.js"

/*
 * The attribution writer's own line to the watcher child, so what it asks of the file system never waits on the host's
 * thread: on 2026-12-19 a read of history waited up to 29 s for a host that was busy. The writer listens on a socket
 * only this user can reach, the host tells the child where (`serve`), and the child connects and proves it's the one
 * told. Both are the same build. One JSON value a line.
 */

/** What the writer asks. An `id` is the writer's and never reused. */
export const PortRequestSchema = z.lazy(() => z.discriminatedUnion("t", [
  /** Hear a checkout's files change, as the host's own tree watches do (`watchTree`). */
  z.object({ t: z.literal("tree"), id: z.number().int(), root: z.string() }),
  /** Hear a checkout's HEAD or index move, where its Git folder is outside it (`watchOutsideGitDir`). */
  z.object({ t: z.literal("head"), id: z.number().int(), root: z.string() }),
  z.object({ t: z.literal("close"), id: z.number().int() }),
  z.object({ t: z.literal("mark"), id: z.number().int() }),
  z.object({ t: z.literal("since"), id: z.number().int(), mark: HistoryMarkSchema, roots: z.array(z.string()), ignore: z.array(z.string()), exclude: z.array(z.string()) }),
]))
export type PortRequest = z.infer<typeof PortRequestSchema>

export const PortReplySchema = z.lazy(() => z.discriminatedUnion("t", [
  /** First on every connection. `history` is false where only parcel could read it, whose lock would hold every watch. */
  z.object({ t: z.literal("hello"), token: z.string(), history: z.boolean() }),
  z.object({ t: z.literal("ready"), id: z.number().int() }),
  z.object({ t: z.literal("failed"), id: z.number().int(), message: z.string() }),
  /** Paths relative to the tree's root. */
  z.object({ t: z.literal("changed"), id: z.number().int(), paths: z.array(z.string()) }),
  z.object({ t: z.literal("dropped"), id: z.number().int(), why: z.enum(["dropped", "polling", "listening"]) }),
  z.object({ t: z.literal("gone"), id: z.number().int() }),
  z.object({ t: z.literal("moved"), id: z.number().int() }),
  z.object({ t: z.literal("marked"), id: z.number().int(), mark: HistoryMarkSchema }),
  HistoryReadSchema.extend({ t: z.literal("history"), id: z.number().int() }),
  /** How late events come now, whenever that moves. */
  z.object({ t: z.literal("lag"), lagMs: z.number().nonnegative() }),
]))
export type PortReply = z.infer<typeof PortReplySchema>
