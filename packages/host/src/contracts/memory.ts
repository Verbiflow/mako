import { z } from "zod"

/**
 * What `memory_save` keeps for the person (`conversations/apexes.ts`, `rule-layers.json`): one lesson, by scope and
 * topic, with where it came from. Its own module, apart from `apexes.ts`, so what reads the rail and the composer at a
 * window's first paint doesn't carry its schema: only the host, Settings › Rules & skills and the account's follow parse one.
 */
/** The person's own scopes, which `memory_save` also saves lessons to. */
export const MEMORY_SCOPES = ["you", "you-folder", "folder"] as const
export type MemoryScope = (typeof MEMORY_SCOPES)[number]
export const MEMORY_TOPIC_CHARS = 80
export const MEMORY_LESSON_CHARS = 600
/** The person's words a lesson keeps as where it came from. */
export const MEMORY_QUOTE_CHARS = 400
/** What a kept item is: a lesson (how to work), or a decision (what was settled). */
export const MEMORY_KINDS = ["lesson", "decision"] as const
export type MemoryKind = (typeof MEMORY_KINDS)[number]
/** Lessons kept in one scope (one folder's, for a folder's); a save past it drops the one confirmed longest ago. */
export const MEMORY_KEPT = 60

export const MemorySchema = z.lazy(() => z.object({
  id: z.string().min(1).max(80),
  scope: z.enum(MEMORY_SCOPES),
  /** The project folder, for `you-folder` and `folder`. */
  folder: z.string().min(1).max(4096).optional(),
  topic: z.string().trim().min(1).max(MEMORY_TOPIC_CHARS),
  lesson: z.string().trim().min(1).max(MEMORY_LESSON_CHARS),
  savedAt: z.number(),
  /** When it was last said or saved again: a lesson nobody confirms for long is the first to go. */
  confirmedAt: z.number(),
  /** The Thread whose agent saved it, when an agent did. */
  by: z.string().uuid().optional(),
  /** What it is; absent: a lesson. */
  kind: z.enum(MEMORY_KINDS).optional(),
  /** The person's own words it came from, as they said them: then `saidBy` is the person. */
  quote: z.string().trim().min(1).max(MEMORY_QUOTE_CHARS).optional(),
  /** Who stated it: the person, in `quote`, or the agent, which drew it from the work. Absent from before: unknown. */
  saidBy: z.enum(["person", "agent"]).optional(),
  /**
   * The lesson that replaced it (`memory_save`'s `replaces`): kept for where it came from, never read by an agent, and
   * left on this device (the account hears it removed). Forgetting the newer one brings it back.
   */
  supersededBy: z.string().min(1).max(80).optional(),
}))
export type Memory = z.infer<typeof MemorySchema>

/** What of a lesson says where it came from: kept with it when it's saved again in the same words, or arrives from the account. */
export function memoryProvenance(memory: Memory): Pick<Memory, "kind" | "quote" | "saidBy"> {
  return { ...(memory.kind && { kind: memory.kind }), ...(memory.quote && { quote: memory.quote }), ...(memory.saidBy && { saidBy: memory.saidBy }) }
}

/** Words of three letters or more, lowercased: what a topic and a turn are matched by. */
function wordSet(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,}/gu) ?? [])
}

/** A lesson's line in the note past its own words: "- ", ": ", " (confirmed 2026-12-03)" and its newline. */
const LINE_CHARS = 28

/**
 * Past the rules' budget, the turn's words choose which lessons a reader takes (`Apexes.standing`): those whose topics
 * the words name stay, and the rest go, the most general scope first and the least recently confirmed first, until
 * `excess` characters of the note are gone, before `ruleParts` cuts any layer's own words. Within the budget, all.
 */
export function lessonsForTurn(memories: readonly Memory[], words: string, excess: number): Memory[] {
  if (excess <= 0) return [...memories]
  const turn = wordSet(words)
  const named = (memory: Memory) => [...wordSet(memory.topic)].some((word) => turn.has(word))
  const dropped = new Set<Memory>()
  let left = excess
  for (const scope of MEMORY_SCOPES)
    for (const memory of memories.filter((each) => each.scope === scope && !each.supersededBy && !named(each)).sort((a, b) => a.confirmedAt - b.confirmedAt)) {
      if (left <= 0) return memories.filter((each) => !dropped.has(each))
      dropped.add(memory)
      left -= memory.topic.length + memory.lesson.length + LINE_CHARS
    }
  return memories.filter((each) => !dropped.has(each))
}
