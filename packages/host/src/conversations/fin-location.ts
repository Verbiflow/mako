import { z } from "zod"
import { CHILDREN_BINDING, NativeAgentSchema } from "../contracts/native-agents.js"

// Only the owner supplies these fields. In particular no native paths or instructions cross with a lookup.
const FinAgent = z.lazy(() => NativeAgentSchema.pick({ bindingId: true, title: true, startedAt: true }).extend({
  // Keep the owner's work times even for a Fin outside the compact list. Older locations only have startedAt.
  observedAt: z.number().optional(), settledAt: z.number().optional(), since: z.number().optional(),
  provider: z.string().min(1).max(128),
  child: z.object({
    thread: z.string().uuid(), conversation: z.string().min(1).max(512).optional(),
    session: z.string().uuid().optional(), nativeId: z.string().min(1).max(512).optional(), place: z.string().optional(),
  }).optional(),
}))

export const FinLocationSchema = z.lazy(() => z.object({
  parent: z.object({ thread: z.string().uuid(), session: z.string().uuid() }),
  agent: FinAgent,
}))

/** Select a Fin from its current parent's roster without loading either conversation's journal. */
export function finLocation(parent: { thread: string; session: string }, agents: readonly z.infer<typeof FinAgent>[], thread: string) {
  const agent = agents.find((item) => item.bindingId === CHILDREN_BINDING && item.child?.thread === thread)
  if (!agent?.child?.conversation || agent.child.place || parent.thread === thread) return null
  return FinLocationSchema.parse({ parent, agent })
}

/** Older owners expose the roster only on their newest history page. */
export const LegacyFinPage = z.lazy(() => z.object({
  session: z.object({ id: z.string() }), threadId: z.string(), sessionId: z.string(),
  nativeAgents: z.object({ agents: z.array(FinAgent) }),
}))
