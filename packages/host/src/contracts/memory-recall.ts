import { lessonSources, withoutLinks } from "./memory-sources.js"
import type { MemoryRecallInput, MemoryRecallResult, RecalledMemory } from "./apexes.js"
import { liveMemory, MEMORY_SCOPES, topicKey, wordSet, type Memory, type MemoryScope } from "./memory.js"

/**
 * Finding kept lessons by their words: `memory_recall`'s ranking, and the lookalikes a Tidy memories run starts from.
 * Neither runs as a host starts or a note is written, so this loads at their first use (`Apexes.recall`,
 * `workspaces/memory-tidy.ts`), and the host's start doesn't carry it.
 */

/** How many lessons `memory_recall` answers when the call names no `limit`, and the most it answers. */
const RECALL_LIMIT = 8
const RECALL_MAX = 20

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
interface RecallAsk {
  query?: string
  scope?: MemoryScope
  limit?: number
}

/** Scopes from the most specific: a tie goes to the lesson closer to this work. */
const SPECIFIC = { folder: 0, "you-folder": 1, you: 2 } as const satisfies Record<MemoryScope, number>

/** What recall found: the lessons, most relevant first, and how many more matched past the limit. */
interface Recalled {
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
  const query = topicKey(ask.query ?? "")
  const words = [...stems(query)]
  const order = (a: Memory, b: Memory) => SPECIFIC[a.scope] - SPECIFIC[b.scope] || b.confirmedAt - a.confirmedAt
  const source = ask.query?.trim()
  if (source && /^https?:\/\/\S+$/iu.test(source)) {
    const found = pool.filter((memory) => lessonSources(memory.lesson).has(source)).sort(order)
    return { found: found.slice(0, limit), more: Math.max(0, found.length - limit) }
  }
  if (!query) {
    const found = [...pool].sort((a, b) => b.confirmedAt - a.confirmedAt)
    return { found: found.slice(0, limit), more: Math.max(0, found.length - limit) }
  }
  const read = pool.map((memory) => ({ memory, topic: stems(memory.topic), lesson: stems(memory.lesson), quote: stems(memory.quote ?? "") }))
  const weight = new Map(words.map((word) => [word, Math.log(1 + read.length / (1 + read.filter((each) => each.topic.has(word) || each.lesson.has(word) || each.quote.has(word)).length))]))
  const scored = read.map((each) => ({
    memory: each.memory,
    exact: topicKey(each.memory.topic) === query,
    score: words.reduce((sum, word) => sum + weight.get(word)! * ((each.topic.has(word) ? 2 : 0) + (each.lesson.has(word) ? 1 : 0) + (each.quote.has(word) ? 0.5 : 0)), 0),
  })).filter((each) => each.exact || each.score > 0).sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || order(a.memory, b.memory))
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
  const words = new Map(live.map((memory) => [memory.id, stems(`${memory.topic} ${withoutLinks(memory.lesson)}`)]))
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

/**
 * `memory_recall`'s answer from the lessons a Thread reads (the person's everywhere and in its folder, the account's
 * with them): those that best answer the query first, each with where it came from.
 */
export function recallAnswer(memories: readonly Memory[], input: MemoryRecallInput, titleOf: (thread: string) => string | undefined): MemoryRecallResult {
  if (input.scope !== undefined && !MEMORY_SCOPES.includes(input.scope)) return { refused: "invalid", why: "scope is you, you-folder or folder." }
  if (input.query !== undefined && input.query.length > 400) return { refused: "invalid", why: "A query is at most 400 characters: a few words of what to find." }
  const { found, more } = recallMemories(memories, { ...(input.query !== undefined && { query: input.query }), ...(input.scope && { scope: input.scope }), ...(input.limit !== undefined && { limit: input.limit }) })
  const day = (at: number) => new Date(at).toISOString().slice(0, 10)
  const recalled = found.map((memory): RecalledMemory => {
    const thread = memory.by ? titleOf(memory.by) : undefined
    return {
      id: memory.id, scope: memory.scope, topic: memory.topic, lesson: memory.lesson,
      ...(memory.kind && { kind: memory.kind }), ...(memory.saidBy && { saidBy: memory.saidBy }), ...(memory.quote && { quote: memory.quote }),
      saved: day(memory.savedAt), confirmed: day(memory.confirmedAt), ...(thread && { thread }),
      ...(memory.id.startsWith("account-") && { account: true as const }),
    }
  })
  return { outcome: "recalled", memories: recalled, ...(more && { more }), ...(!recalled.length && { next: input.query ? "Nothing kept matches those words: try others, or no query for the newest." : "Nothing is kept for this Thread yet." }) }
}
