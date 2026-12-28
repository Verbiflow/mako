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
const MEMORY_KINDS = ["lesson", "decision"] as const
export type MemoryKind = (typeof MEMORY_KINDS)[number]
/**
 * Lessons kept in one scope (one folder's, for a folder's); a save past it drops the one confirmed longest ago. One a
 * newer one replaced (`supersededBy`) isn't counted and never dropped: it's kept for where the newer came from.
 */
export const MEMORY_KEPT = 60
/**
 * Lessons of one scope the note carries every turn (`notedMemories`): the essentials. The rest are kept as ever and
 * reached on demand with `memory_recall`, which the note's line for that scope names.
 */
export const MEMORY_NOTED = 12
/** How many older lessons one `memory_save` with `merges` may fold into its lesson. */
export const MERGES_MAX = 12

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
  /** The ranking bonus another device sent without its private provenance. */
  priority: z.literal(true).optional(),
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
export function memoryProvenance(memory: Memory): Pick<Memory, "kind" | "quote" | "saidBy" | "priority"> {
  return { ...(memory.priority && { priority: memory.priority }), ...(memory.kind && { kind: memory.kind }), ...(memory.quote && { quote: memory.quote }), ...(memory.saidBy && { saidBy: memory.saidBy }) }
}

/** Words of three letters or more, lowercased: what a topic and a turn are matched by. */
export function wordSet(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,}/gu) ?? [])
}

/**
 * How much a lesson the person said in their own words, or a decision, counts for over the most recently confirmed
 * when the note picks its essentials: as if confirmed this much later.
 */
const ESSENTIAL_BONUS_MS = 30 * 24 * 3_600_000

export function memoryPriority(memory: Memory): boolean {
  return memory.priority === true || memory.saidBy === "person" || memory.kind === "decision"
}

/** Whether a lesson is read at all: one another replaced (`supersededBy`) never is. */
export function liveMemory(memory: Memory): boolean {
  return !memory.supersededBy
}

/**
 * The lessons of `scope` the note carries, the last confirmed first: the person's own words and decisions ahead of an
 * agent's lessons of the same month, at most `MEMORY_NOTED`. The same lessons every turn until one is saved, so the
 * note's line for the scope isn't sent again for nothing.
 */
export function notedMemories(memories: readonly Memory[], scope: MemoryScope): Memory[] {
  const rank = (memory: Memory) => memory.confirmedAt + (memoryPriority(memory) ? ESSENTIAL_BONUS_MS : 0)
  const live = memories.filter((memory) => memory.scope === scope && liveMemory(memory))
  const chosen = new Set(live.sort((a, b) => rank(b) - rank(a)).slice(0, MEMORY_NOTED))
  return live.filter((memory) => chosen.has(memory)).sort((a, b) => b.confirmedAt - a.confirmedAt)
}

/** How many of a scope's lessons the note leaves to `memory_recall`. */
export function unnotedCount(memories: readonly Memory[], scope: MemoryScope): number {
  return Math.max(0, memories.filter((memory) => memory.scope === scope && liveMemory(memory)).length - MEMORY_NOTED)
}


/** A lesson's line in the note past its own words: "- ", ": ", " (confirmed 2026-12-03)" and its newline. */
const LINE_CHARS = 28

/**
 * Past the rules' budget, the turn's words choose which of the note's lessons a reader takes (`Apexes.standing`): those
 * whose topics the words name stay, and the rest go, the most general scope first and the least recently confirmed
 * first, until `excess` characters of the note are gone, before `ruleParts` cuts any layer's own words. Answers the ids
 * left out this turn, which the note counts with the lessons `memory_recall` reaches. Within the budget, none.
 */
export function lessonsForTurn(memories: readonly Memory[], words: string, excess: number): Set<string> {
  const dropped = new Set<string>()
  if (excess <= 0) return dropped
  const turn = wordSet(words)
  const named = (memory: Memory) => [...wordSet(memory.topic)].some((word) => turn.has(word))
  let left = excess
  for (const scope of MEMORY_SCOPES)
    for (const memory of notedMemories(memories, scope).filter((each) => !named(each)).sort((a, b) => a.confirmedAt - b.confirmedAt)) {
      if (left <= 0) return dropped
      dropped.add(memory.id)
      left -= memory.topic.length + memory.lesson.length + LINE_CHARS
    }
  return dropped
}
