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
/** How many lessons `memory_recall` answers when the call names no `limit`, and the most it answers. */
export const RECALL_LIMIT = 8
export const RECALL_MAX = 20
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

/**
 * How much a lesson the person said in their own words, or a decision, counts for over the most recently confirmed
 * when the note picks its essentials: as if confirmed this much later.
 */
const ESSENTIAL_BONUS_MS = 30 * 24 * 3_600_000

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
  const rank = (memory: Memory) => memory.confirmedAt + (memory.saidBy === "person" || memory.kind === "decision" ? ESSENTIAL_BONUS_MS : 0)
  const live = memories.filter((memory) => memory.scope === scope && liveMemory(memory))
  const chosen = new Set(live.sort((a, b) => rank(b) - rank(a)).slice(0, MEMORY_NOTED))
  return live.filter((memory) => chosen.has(memory)).sort((a, b) => b.confirmedAt - a.confirmedAt)
}

/** How many of a scope's lessons the note leaves to `memory_recall`. */
export function unnotedCount(memories: readonly Memory[], scope: MemoryScope): number {
  return Math.max(0, memories.filter((memory) => memory.scope === scope && liveMemory(memory)).length - MEMORY_NOTED)
}

/** A word as recall compares it: lowercased, and a plural's or a tense's ending taken off a longer word. */
function stem(word: string): string {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3)
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2)
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -2)
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1)
  return word
}

function stems(text: string): Set<string> {
  return new Set([...wordSet(text)].map(stem))
}

/** What `memory_recall` asks: words to match, one scope, how many. */
export interface RecallAsk {
  query?: string
  scope?: MemoryScope
  limit?: number
}

/** Scopes from the most specific: a tie goes to the lesson closer to this work. */
const SPECIFIC = { folder: 0, "you-folder": 1, you: 2 } as const satisfies Record<MemoryScope, number>

/** What recall found: the lessons, most relevant first, and how many more matched past the limit. */
export interface Recalled {
  found: Memory[]
  more: number
}

/**
 * The lessons a reader keeps that best answer `ask`, most relevant first, and how many more matched. Each query word
 * weighs by how few lessons hold it, counting twice in a topic and half in the person's quote; a tie goes to the more
 * specific scope, then the last confirmed. With no words: the last confirmed. A replaced lesson is never recalled.
 */
export function recallMemories(memories: readonly Memory[], ask: RecallAsk): Recalled {
  const limit = Math.max(1, Math.min(Math.trunc(ask.limit ?? RECALL_LIMIT), RECALL_MAX))
  const pool = memories.filter((memory) => liveMemory(memory) && (ask.scope === undefined || memory.scope === ask.scope))
  const words = [...stems(ask.query ?? "")]
  const order = (a: Memory, b: Memory) => SPECIFIC[a.scope] - SPECIFIC[b.scope] || b.confirmedAt - a.confirmedAt
  if (!words.length) {
    const found = [...pool].sort((a, b) => b.confirmedAt - a.confirmedAt)
    return { found: found.slice(0, limit), more: Math.max(0, found.length - limit) }
  }
  const read = pool.map((memory) => ({ memory, topic: stems(memory.topic), lesson: stems(memory.lesson), quote: stems(memory.quote ?? "") }))
  const weight = new Map(words.map((word) => [word, Math.log(1 + read.length / (1 + read.filter((each) => each.topic.has(word) || each.lesson.has(word) || each.quote.has(word)).length))]))
  const scored = read.map((each) => ({
    memory: each.memory,
    score: words.reduce((sum, word) => sum + weight.get(word)! * ((each.topic.has(word) ? 2 : 0) + (each.lesson.has(word) ? 1 : 0) + (each.quote.has(word) ? 0.5 : 0)), 0),
  })).filter((each) => each.score > 0).sort((a, b) => b.score - a.score || order(a.memory, b.memory))
  return { found: scored.slice(0, limit).map((each) => each.memory), more: Math.max(0, scored.length - limit) }
}

/** Two lessons alike enough that one may say what the other does: how much of the smaller's words the other holds. */
const ALIKE = 0.6

/**
 * Lessons of one scope and folder that look like they say the same thing, or that one may have replaced: the same
 * topic's words, or most of one's words in the other. What a consolidation run starts from; it decides, the person
 * approves. Each group's key is its lessons' ids, so a group already looked at can be told apart from a new one.
 */
export function memoryCandidates(memories: readonly Memory[]): { key: string; ids: string[] }[] {
  const live = memories.filter(liveMemory)
  const words = new Map(live.map((memory) => [memory.id, stems(`${memory.topic} ${memory.lesson}`)]))
  const topics = new Map(live.map((memory) => [memory.id, [...stems(memory.topic)].sort().join(" ")]))
  const alike = (a: Memory, b: Memory) => {
    if (a.scope !== b.scope || (a.folder ?? "") !== (b.folder ?? "")) return false
    if (topics.get(a.id) && topics.get(a.id) === topics.get(b.id)) return true
    const one = words.get(a.id)!
    const other = words.get(b.id)!
    const [small, large] = one.size <= other.size ? [one, other] : [other, one]
    return small.size > 0 && [...small].filter((word) => large.has(word)).length / small.size >= ALIKE
  }
  const groups: Memory[][] = []
  for (const memory of live) {
    const group = groups.find((each) => each.some((other) => alike(memory, other)))
    if (group) group.push(memory)
    else groups.push([memory])
  }
  return groups.filter((group) => group.length > 1).map((group) => {
    const ids = group.map((memory) => memory.id).sort()
    return { key: ids.join(","), ids }
  })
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
