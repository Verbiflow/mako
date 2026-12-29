import { createHash } from "node:crypto"
import { z } from "zod"
import { ProjectKeySchema } from "@mako/protocol/account-rules"
import { isPartial } from "../contracts/history-pages.js"
import { liveMemory, topicKey, type Memory } from "../contracts/memory.js"
import { candidates, sourceOf } from "./project-history.js"
import { historySlice, type HistorySession } from "./history-pages.js"
import type { ThreadHistoryDeps } from "./thread-history.js"

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const sessionId = z.uuid()
export const SourceRange = z.lazy(() => z.strictObject({
  project: digest, thread: z.uuid().optional(), artifact: z.union([sessionId, digest]), revision: digest,
  kind: z.enum(["decision", "evidence"]), start: z.int().nonnegative().optional(), end: z.int().positive().optional(),
}))
type Range = z.infer<typeof SourceRange>
type Document = { source: Range; text: string; partial?: boolean; at?: number; role?: string }
type Lookup = { queries: string[]; patterns: RegExp[] } | { sources: Range[] }
const MAX_PAGES = 8
const RANGE = 512

function hash(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

/** A scoped topic survives a move from a local file to its account copy. */
function decision(project: string, item: Memory): Document {
  const { scope, topic, lesson, quote, confirmedAt, by } = item
  const artifact = hash(scope, topicKey(topic))
  const revision = hash(artifact, lesson, quote, confirmedAt, by)
  return { source: { project, kind: "decision", artifact, revision, ...(by && { thread: by }) },
    text: [lesson, quote].join("\n"), at: confirmedAt, role: "person" }
}

function excerpt(doc: Document, start: number, end: number) {
  const { text, ...facts } = doc
  const stop = Math.min(end, start + RANGE, text.length)
  return { ...facts, start, end: stop, length: text.length, text: text.slice(start, stop) }
}

/** The index only orders reads. A pointer carries no permission and no cached text. */
export async function retrieve(deps: ThreadHistoryDeps, caller: string, lookup: Lookup) {
  const project = deps.project
  if (!project) throw new Error("Project history is unavailable here.")
  const requests = "sources" in lookup ? lookup.sources : []
  const queries = "queries" in lookup ? lookup.queries : []
  const wanted = requests.length ? new Set(requests.filter(r => r.kind === "evidence" && sessionId.safeParse(r.artifact).success).map(r => r.artifact)) : undefined
  const localOnly = !wanted?.size
  const scope = await candidates(deps, caller, wanted, undefined, localOnly)
  const key = ProjectKeySchema.safeParse(await project.projectKey?.(scope.home)).data
  const id = hash(key ?? scope.home)
  const used = new Map<string, string>()
  const limited = new Set<string>()
  const { local, places, hide } = project
  const pages = new Map<string, Document[]>()
  let incomplete = false
  let offline = false
  let widened = false
  async function load(row: HistorySession) {
    if (used.has(row.session)) return
    used.set(row.session, sourceOf(row))
    const page = await historySlice(local, localOnly ? undefined : places, row, scope.permission).catch(() => null)
    if (!page) {
      offline = true
      return
    }
    const docs: Document[] = []
    pages.set(row.session, docs)
    if (page.next) limited.add(row.session)
    for (const entry of page.entries.reverse()) {
      const raw = entry.type === "tool" ? entry.output : entry.type === "user" || entry.type === "text" ? entry.text : undefined
      const partial = isPartial(entry) || (entry.type === "tool" && !!entry.historyRest)
      if (partial) limited.add(row.session)
      if (!raw) continue
      const text = hide(raw)
      const revision = hash(entry.type, entry.at, text, partial)
      docs.push({ source: { project: id, thread: row.thread, artifact: row.session, kind: "evidence", revision },
        text, role: entry.type, at: entry.at, ...(partial && { partial }) })
    }
  }

  const matches = queries.map(() => new Array<ReturnType<typeof excerpt>>())
  if ("queries" in lookup) {
    const ranked = new Map<string, number>()
    for (const query of queries) {
      const answer = await deps.threadIndex?.({ query, limit: MAX_PAGES }).catch(() => undefined)
      for (const [rank, hit] of (answer?.hits ?? []).entries())
        ranked.set(hit.thread, Math.min(rank, ranked.get(hit.thread) ?? MAX_PAGES))
    }
    // Reserve half the reads for recent work even if every ranked excerpt proves stale.
    const recent = [...scope.rows.values()].sort((a, b) => b.activity - a.activity)
    const first = recent.filter(row => ranked.has(row.thread))
      .sort((a, b) => ranked.get(a.thread)! - ranked.get(b.thread)!).slice(0, MAX_PAGES / 2)
    for (const row of [...first, ...recent]) {
      if (used.size >= MAX_PAGES) break
      if (used.has(row.session)) continue
      if (!ranked.has(row.thread)) widened = true
      await load(row)
      for (const doc of pages.get(row.session) ?? []) {
        for (const [i, pattern] of lookup.patterns.entries()) {
          if (matches[i].length) continue
          const at = doc.text.search(pattern)
          if (at >= 0) matches[i].push(excerpt(doc, Math.max(0, at - 60), at + queries[i].length + 80))
        }
      }
      if (matches.every(group => group.length)) break
    }
    if (used.size < scope.rows.size) incomplete = true
  } else {
    for (const request of requests) {
      const row = scope.rows.get(request.artifact)
      if (request.kind === "evidence" && request.project === id && row && row.thread === request.thread) await load(row)
    }
  }

  const ranking = queries.length ? await import("../contracts/memory-recall.js") : undefined
  // Recheck every placement after the last await, including revocations while a page was in flight.
  const current = await candidates(deps, caller, new Set(used.keys()), undefined, localOnly)
  if (current.identity !== scope.identity || [...used].some(([session, source]) => {
    const row = current.rows.get(session)
    return !row || sourceOf(row) !== source
  })) return JSON.stringify({ status: "denied" })
  const memories = current.callerSession && (queries.length || requests.some(r => r.kind === "decision"))
    ? project.memories?.(current.callerSession, caller) : []
  const decisions = memories?.filter(item => item.kind === "decision" && item.saidBy === "person" && item.quote) ?? []
  if (ranking) {
    for (const [i, query] of queries.entries()) {
      const item = ranking.recallMemories(decisions, { query, limit: 1 }).found[0]
      if (item) matches[i].unshift(excerpt(decision(id, hide(item)), 0, 240))
    }
    return JSON.stringify({ local: true, portable: !!key, widened, incomplete: incomplete || !!limited.size || offline || !memories, offline,
      results: matches.map(hits => ({ hits })) })
  }
  const results = requests.map(request => {
    const { start = 0, end = start + RANGE, artifact, revision } = request
    if (request.project !== id) return { status: "denied" }
    let doc: Document | undefined
    if (request.kind === "decision") {
      if (!memories) return { status: "offline" }
      const item = decisions.find(item => {
        const { source } = decision(id, hide(item))
        return source.artifact === artifact && source.revision === revision
      })
      if (!item) return { status: "stale" }
      if (!liveMemory(item)) return { status: "superseded" }
      doc = decision(id, hide(item))
      if (doc.source.thread !== request.thread) return { status: "denied" }
    } else {
      if (!used.has(artifact) || scope.rows.get(artifact)?.thread !== request.thread) return { status: "denied" }
      const page = pages.get(artifact)
      if (!page) return { status: "offline" }
      doc = page.find(item => item.source.revision === revision && item.source.thread === request.thread)
      if (!doc) return { status: limited.has(artifact) ? "incomplete" : "stale" }
    }
    if (end <= start || start >= doc.text.length) return { status: "invalid-range" }
    return { status: doc.partial ? "incomplete" : "ok", ...excerpt(doc, start, end) }
  })
  return JSON.stringify({ results })
}
