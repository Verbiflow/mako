import { isDeepStrictEqual } from "node:util"
import { peerReference, savedReference, type HistoryLine } from "../contracts/cloud-history.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { exceeds, opensTurn, PAYLOAD_LIMITS, previewLines, PROSE_LIMITS, steeredMessages, steersShown, type Thread, type ThreadPage, type ThreadRef } from "@mako/sessions"
import { attachmentDescription, describeToolDetails } from "@mako/sessions/content"
import type { Entry } from "@mako/sessions/entries"
import { isPartial } from "../contracts/history-pages.js"
import type { LiveSnapshot, LiveSummary } from "../contracts/live-conversations.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { retrieve, SourceRange } from "./project-retrieval.js"
import { BATCH_LIMIT, LIST_LIMIT, peerHistory, projectHistory, projectOf, type ProjectReads } from "./project-history.js"
import type { ThreadCatalog, ThreadStore } from "../threads/index.js"
import { resumed } from "./resumed-history.js"
import { heldReferences, rootThread, treeEdges, type HeldReference } from "./thread-tree.js"
import { parseThreadToken, threadReferenceId } from "@mako/sessions/thread-references"
import { coldHistoryRow, sameNativeSession } from "../contracts/thread-list.js"
import { readMessage } from "@mako/sessions/context-wire"
import { matchesDispatch, type DispatchCaller } from "./dispatch-origin.js"
import { access } from "./history-pages.js"
import type { DispatchOrigin, PromptDelivery } from "../contracts/prompt-delivery.js"
import { THREAD_INDEX_HITS, type ThreadIndexAnswer, type ThreadIndexHit, type ThreadIndexQuery } from "../contracts/thread-index.js"
import { fieldPreview } from "./live-assets.js"

/**
 * `thread_history` on the `mako` server: a running agent reads its Thread's
 * history, and that of each thread its messages referenced, whole. It reads
 * views, never the files a transcript names: a live conversation's history
 * once read (its base whole, then its blocks), and a native session as the
 * catalog decodes it. So it answers alike on the laptop and in the cloud, and
 * when a transcript file is gone.
 *
 * Its notation is the transcript's (`@mako/sessions/transcript-builder`):
 * a Session's turns are numbered from its first prompt, the entries before
 * that are turn 0, and the same thresholds decide what is shown and what is
 * named, so turn 12 of a transcript an agent was handed is turn 12 here. An
 * entry is `<turn>.<k>`, `k` counting from the turn's first entry (0, its
 * prompt), and a field of one is `<turn>.<k>/<field>`. The Thread's other
 * Sessions are addressed with their number first, `2:12.3`. A field too
 * long to show is named with its size and first lines. `payload` pages what
 * the journal kept, marking previews whose original it cannot verify.
 */

/** What one reply carries, at most, before it says where the next starts: under every harness's MCP result limit. */
const PAGE_CHARS = 12_000
/** Turns `turns` lists in one reply when no range is given. */
const INDEX_TURNS = 80
const INDEX_REQUEST = 100
const INDEX_ANSWER = 80
const SEARCH_HITS = 25
/** The most `limit` asks of any action: each caps it at its own page (`LIST_LIMIT`, `SEARCH_HITS`, `INDEX_TURNS`). */
const LIMIT_MOST = 100

/** A search's hits on one page: `limit`, at most `SEARCH_HITS`. */
function hitsShown(input: ThreadHistoryInput): number {
  return Math.min(input.limit ?? SEARCH_HITS, SEARCH_HITS)
}
/**
 * What one search reads of the conversations no host holds in memory, newest first, in characters of their entries:
 * the rest it names as turns to search next. Read cold (`ThreadHistoryDeps.cold`), so a search loads no journal.
 */
const SEARCH_CHARS = 4_000_000
/** Characters of blocks a search reads cold between its yields to what else the host has to do. */
const SEARCH_READ_CHARS = 256 * 1024
/** Turns a search matches between its yields to what else the host has to do. */
const SEARCH_TURNS_PER_YIELD = 64
const SNIPPET_CHARS = 70
/** Native sessions read whole, kept until there are more than this many or they hold more than this many characters. */
const OPENED_THREADS = 4
const OPENED_CHARS = 256 * 1024 * 1024
/**
 * Entries of a native record a search counts and reads at a time, newest first: a viewer's page, so what it parses past
 * its budget is a page at most, and its index of turn openers is one number a page.
 */
const RECORD_CHUNK = 200
/** Records whose turn openers a search keeps counted, the least recently searched let go first. */
const RECORD_INDEXES = 64
/** Nor one record past this many characters: it serves the call that opened it and isn't kept, whatever else is. */
const OPENED_RECORD_CHARS = 64 * 1024 * 1024
/**
 * Nor one no call has read for this long. A reader paging through a session asks again within seconds; kept for the
 * host's life, four sessions read once stayed at up to 256M characters, about 400 MB of heap.
 */
const OPENED_IDLE_MS = 3 * 60_000

/** A native session read whole for the history tool, kept for its next call (`threadHistoryTools`). */
interface OpenedRecord {
  /** Its catalog row when it was read: a row that moved since is read again. */
  stamp: string
  chars: number
  thread: Promise<Thread | null>
  idle?: ReturnType<typeof setTimeout>
}

const ACTIONS = ["turns", "read", "search", "payload", "export", "list", "batch"] as const
/** `thread` for a search of the caller's whole tree. */
const WHOLE_TREE = "tree"
/** `thread` for a search of every Thread of the caller's project on this device. */
const WHOLE_PROJECT = "project"
/** A call's arguments, as most harnesses record them: one JSON object. */
const CallArgumentsSchema = z.lazy(() => z.record(z.string(), z.json()))
type Action = (typeof ACTIONS)[number]

type DispatchMatch = "peer" | "here" | undefined

export interface ThreadHistoryDeps {
  saved?(id: string, harness: string): Promise<{ title: string; lines: HistoryLine[]; earlier: boolean } | undefined>
  project?: ProjectReads
  /** Every conversation this host keeps, loaded or not, with the Thread and Session it belongs to. */
  conversations(): readonly LiveSummary[]
  /** A conversation once its history is read (`LiveConversations.historySnapshot`). */
  snapshot(id: string): Promise<LiveSnapshot | null>
  /** Whether a conversation is held in memory: one that isn't, a search reads cold (`cold`) instead of reading it in. */
  resident?(id: string): boolean
  /**
   * A conversation's journal read where it lies, nothing of it read in (`LiveConversations.coldView`): its metadata and
   * requests, its blocks by index, the blocks that open its turns; closed once read. Undefined when it can't be read so.
   */
  cold?(id: string): Promise<ColdRead | ColdRefused>
  /** The Thread store; null where it didn't open, and then a conversation is its own history. */
  store(): Pick<ThreadStore, "thread" | "sessionContents" | "edges" | "worktrees"> | null
  /** Whether the person archived a conversation's Thread: a project's search passes it over. */
  archived?(id: string): boolean
  /**
   * The Thread index (`docs/thread-index.md`) searched: a project's search reads the Threads it ranks first, and names
   * each it ranked with the words that matched, though its budget runs out before their turns are read.
   */
  threadIndex?(query: ThreadIndexQuery): Promise<ThreadIndexAnswer | undefined>
  /** Native sessions as the catalog reads them. */
  catalog: Pick<ThreadCatalog, "list" | "ref" | "open" | "entry"> & Partial<Pick<ThreadCatalog, "nativePath" | "page" | "referenceRows" | "thread">>
  /** Identity checks available now to the caller, never copied from the Thread being read. */
  dispatchCaller?(caller: string): DispatchCaller | undefined
  /** How long a native session read whole stays for the next call once none reads it (`OPENED_IDLE_MS`); a test's is short. */
  openedIdleMs?: number
  /** A Session's whole transcript as a file, the bundle a switch and an `@` chip hand over: a conversation's, or a native session's. */
  bundle?: {
    live(conversation: string): Promise<{ file: string } | null>
    native(path: string): Promise<{ file: string } | null>
  }
}

/** The turns a search's `turns` names: its Session when it names one, and its first and last. */
interface AskedTurns {
  session?: number
  from: number
  to: number
}

/** What a search has left to read cold this call (`SEARCH_CHARS`), and the turns it names. */
interface SearchRead {
  budget: { left: number }
  asked?: AskedTurns
}

/**
 * Why a conversation isn't read cold (`LiveConversations.coldSearch`): `busy` passes; `structural` is what its journal
 * is, with its session's own record where that holds its history.
 */
export interface ColdRefused {
  refused: { kind: "busy" } | { kind: "structural"; why: string; record?: { path: string; harness: string } }
}

/** A journal read cold for a search: what `ColdJournal` gives of it. */
interface ColdRead {
  snapshot: LiveSnapshot
  journal: { readonly length: number; at(index: number): Entry | undefined; turnOpeners(covered: number): number[]; close(): void }
}

export interface ThreadHistoryInput {
  queries?: string[]
  sources?: z.infer<typeof SourceRange>[]
  action: Action
  since?: string
  until?: string
  limit?: number
  cursor?: string
  sessions?: { session: string; cursor?: string }[]
  thread?: string | undefined
  turns?: string | undefined
  query?: string | undefined
  regex?: boolean | undefined
  ref?: string | undefined
  offset?: number | undefined
}

/** Whose history: a Thread's Sessions, one conversation with no Thread, or one native session; `home` is the Session addressed without a number. */
type Scope =
  | { kind: "thread"; thread: ThreadId; home: { conversation: string } | { session: string; row?: ThreadRef } | undefined }
  | { kind: "conversation"; id: string }
  | { kind: "native"; row: ThreadRef }

/** One Session's history. */
interface Part {
  /** 1-based, in the Thread's tab order. */
  session: number
  /** The Thread store's id for it. */
  sessionId?: string
  harness: string
  title?: string
  conversation?: string
  /** Where entries before `baseLength` were decoded from, to read one whole that a page shortened. */
  record?: ThreadRef
  baseLength: number
  entries: readonly Entry[]
  journal?: LiveSnapshot
  turns: Turn[]
  /** Its first entries are a parent Session's, which this one forked from: search counts them there. */
  inherited: number
  forkOf?: number
  /** Why its history couldn't be read. */
  missing?: string
  /** Its last turn is still running. */
  running?: true
  /** Turns before its first entry, which a search read cold left out: its turns number on from here. */
  turnOffset?: number
}

interface Turn {
  /** 0 for what came before the first prompt. */
  number: number
  part: Part
  /** Entries `[start, end)` of `part.entries`. */
  start: number
  end: number
}

interface View {
  title?: string
  parts: Part[]
  /** The Session a turn or ref without a number means. */
  home: Part
  /** Threads the requests referenced: what else this caller may read. */
  references: HeldReference[]
  /** The calling conversation, when the view is its own Thread. */
  caller?: string
}

interface Field {
  name: string
  text: string
  /** What the person or the agent wrote, shown up to `PROSE_LIMITS`. */
  prose?: true
  partial?: boolean
}

export interface ThreadHistoryTools {
  answer(conversationId: string, input: ThreadHistoryInput): Promise<string>
}

/** The history tool's reader, with the native sessions it last read whole. */
export function threadHistoryTools(deps: ThreadHistoryDeps): ThreadHistoryTools {
  const opened = new Map<string, OpenedRecord>()
  const openedIdleMs = deps.openedIdleMs ?? OPENED_IDLE_MS
  /** Lets go of `path`'s record, and of the timer that would have, which holds it too. */
  const forgetOpened = (path: string, kept = opened.get(path)) => {
    if (!kept) return
    clearTimeout(kept.idle)
    if (opened.get(path) === kept) opened.delete(path)
  }
  /** Keeps `kept` for the next call, until none reads it for `openedIdleMs`. */
  const keepOpened = (path: string, kept: OpenedRecord) => {
    clearTimeout(kept.idle)
    kept.idle = setTimeout(() => forgetOpened(path, kept), openedIdleMs)
    kept.idle.unref?.()
  }
  /**
   * Each searched record's turn openers, counted a chunk of `RECORD_CHUNK` entries at a time: the count, and what
   * `opensTurn` reads of its last entry when that's a prompt (`PromptMark`, which the next chunk's first opener depends
   * on), with the view it was counted from (`ViewIdentity`). Numbers only. A record whose view extends the counted one
   * (an append) keeps its whole chunks and counts on; one rewritten (compacted, restored, decoded again) is counted again.
   */
  const indexes = new Map<string, { total: number; view: ViewIdentity; chunks: { opens: number; last: PromptMark | undefined }[] }>()

  /** Entries `[from, to)` of a native record, a page at a time, as its viewer pages it; null when it can't be read. */
  async function entriesOf(path: string, from: number, to: number): Promise<Entry[] | null> {
    const parts: Entry[][] = []
    let before = to
    while (before > from) {
      const page = await deps.catalog.page!(path, before, before - from)
      if (!page || !page.entries.length || page.start >= before) return page && before === to ? [] : null
      parts.unshift(page.entries.slice(Math.max(0, from - page.start)))
      before = page.start
    }
    return parts.flat()
  }

  /** A record's turn openers by chunk, counting only what it doesn't hold yet, giving way to the host between chunks. */
  async function recordIndex(path: string, head: ThreadPage) {
    const total = head.total
    const view = identityOf(head)
    let index = indexes.get(path)
    indexes.delete(path)
    if (index && !extendsView(index, view, total)) index = undefined
    const chunks = index ? index.chunks.slice(0, Math.floor(index.total / RECORD_CHUNK)) : []
    for (let from = chunks.length * RECORD_CHUNK; from < total; from += RECORD_CHUNK) {
      const entries = await entriesOf(path, from, Math.min(total, from + RECORD_CHUNK))
      if (!entries) return null
      let previous = promptBefore(chunks.at(-1)?.last)
      let opens = 0
      for (const entry of entries) {
        if (opensTurn(entry, previous)) opens += 1
        previous = entry
      }
      chunks.push({ opens, last: markOf(previous) })
      await new Promise((next) => setImmediate(next))
    }
    const counted = { total, view, chunks }
    indexes.set(path, counted)
    for (const key of indexes.keys()) {
      if (indexes.size <= RECORD_INDEXES) break
      indexes.delete(key)
    }
    return counted
  }

  /**
   * What of a native record a search reads within its `budget`, newest first, parsing only that (and, once per record
   * and its appends, the counting of its turn openers, `recordIndex`): its entries from the opener of their first turn,
   * within the turns `asked` names when it does, and how many turns come before, so they number as `read` numbers them.
   */
  async function recordWindow(path: string, budget: { left: number }, asked?: AskedTurns): Promise<{ entries: Entry[]; offset: number; total: number; turns: number } | null> {
    const head = await deps.catalog.page?.(path, undefined, 1)
    if (!head) return null
    const total = head.total
    const index = await recordIndex(path, head)
    if (!index) return null
    const turns = index.chunks.reduce((sum, chunk) => sum + chunk.opens, 0)
    // The entry the `n`th turn opens at, reading one chunk; `total` past the last.
    const openerAt = async (n: number): Promise<number> => {
      let before = 0
      for (const [k, chunk] of index.chunks.entries()) {
        if (before + chunk.opens < n) {
          before += chunk.opens
          continue
        }
        const from = k * RECORD_CHUNK
        const entries = await entriesOf(path, from, Math.min(total, from + RECORD_CHUNK)) ?? []
        let previous = promptBefore(index.chunks[k - 1]?.last)
        for (const [i, entry] of entries.entries()) {
          if (opensTurn(entry, previous) && ++before === n) return from + i
          previous = entry
        }
      }
      return total
    }
    const end = asked && asked.to < turns ? await openerAt(asked.to + 1) : total
    const floor = asked ? Math.min(await openerAt(asked.from), end) : 0
    // Newest chunks first, within the budget.
    const kept: Entry[][] = []
    let start = end
    let read = 0
    while (start > floor && budget.left > 0) {
      const from = Math.max(floor, Math.floor((start - 1) / RECORD_CHUNK) * RECORD_CHUNK)
      const entries = await entriesOf(path, from, start)
      if (!entries) return null
      let cut = entries.length
      while (cut > 0 && budget.left > 0) {
        cut -= 1
        const chars = entryChars(entries[cut])
        budget.left -= chars
        read += chars
      }
      kept.unshift(entries.slice(cut))
      start = from + cut
      if (read >= SEARCH_READ_CHARS) {
        read = 0
        await new Promise((next) => setImmediate(next))
      }
    }
    // A turn whole: back to the entry that opens it, a chunk's prefix read once, then the chunk before if need be.
    let window = kept.flat()
    for (;;) {
      const k = Math.floor(Math.max(0, start - 1) / RECORD_CHUNK)
      const from = Math.max(floor, k * RECORD_CHUNK)
      const prefix = start > from ? await entriesOf(path, from, start) ?? [] : []
      const before = (i: number) => (i > 0 ? prefix[i - 1] : from === k * RECORD_CHUNK ? promptBefore(index.chunks[k - 1]?.last) : undefined)
      // The window's own first entry opens a turn, or what precedes it in this chunk does.
      let at = window[0] && opensTurn(window[0], prefix.at(-1) ?? before(0)) ? prefix.length : -1
      for (let i = prefix.length - 1; at < 0 && i >= 0; i--) if (opensTurn(prefix[i], before(i))) at = i
      if (at >= 0 || from <= floor) {
        const from2 = at >= 0 ? at : 0
        window = [...prefix.slice(from2), ...window]
        budget.left -= prefix.slice(from2).reduce((sum, entry) => sum + entryChars(entry), 0)
        start = from + from2
        // Turns before: whole chunks from the index, then this chunk's own up to the window.
        // A range that begins inside this chunk begins at its own opener: the turns before it are the range's own count.
        let opens = from > k * RECORD_CHUNK && asked ? asked.from - 1 : index.chunks.slice(0, k).reduce((sum, chunk) => sum + chunk.opens, 0)
        for (let i = 0; i < from2; i++) if (opensTurn(prefix[i], before(i))) opens += 1
        return { entries: window, offset: start > 0 ? opens : 0, total, turns }
      }
      // No opener in this chunk before the window: all of it goes in, and the chunk before is read.
      window = [...prefix, ...window]
      budget.left -= prefix.reduce((sum, entry) => sum + entryChars(entry), 0)
      start = from
    }
  }

  /** A native session whole, read again only once its catalog row moved. */
  function open(path: string): Promise<Thread | null> {
    const row = deps.catalog.ref(path)
    if (row && coldHistoryRow(row)) {
      // Never serve a cached transcript or restore a provider store for a broad history search.
      forgetOpened(path)
      return Promise.resolve(null)
    }
    if (!row) return deps.catalog.open(path)
    const stamp = JSON.stringify([row.harness, row.nativeId, row.identity, row.sessionId, row.threadId, row.bytes, row.updatedAt, row.revision, row.title])
    const held = opened.get(path)
    if (held?.stamp === stamp) {
      // The most recently read goes last.
      opened.delete(path)
      opened.set(path, held)
      keepOpened(path, held)
      return held.thread
    }
    forgetOpened(path, held)
    const kept: OpenedRecord = { stamp, chars: 0, thread: deps.catalog.open(path) }
    opened.set(path, kept)
    keepOpened(path, kept)
    void kept.thread.then((thread) => {
      kept.chars = thread ? thread.entries.reduce((sum, entry) => sum + entryChars(entry), 0) : 0
      // One record too big to keep is let go once its caller has it: the newest alone once stayed, whatever its size.
      if (kept.chars > OPENED_RECORD_CHARS) {
        forgetOpened(path, kept)
        return
      }
      let total = 0
      for (const value of opened.values()) total += value.chars
      for (const [key, value] of opened) {
        if (opened.size <= 1 || (opened.size <= OPENED_THREADS && total <= OPENED_CHARS)) break
        total -= value.chars
        forgetOpened(key, value)
      }
    }, () => forgetOpened(path, kept))
    return kept.thread
  }

  async function livePart(summary: LiveSummary, session: number): Promise<{ part: Part; snapshot: LiveSnapshot | null }> {
    const id = summary.session.id
    const snapshot = await deps.snapshot(id)
    const part: Part = { session, harness: summary.session.harness, conversation: id, baseLength: 0, entries: [], turns: [], inherited: 0 }
    if (summary.sessionId) part.sessionId = summary.sessionId
    if (!snapshot) return { part: { ...part, missing: "its journal couldn't be read" }, snapshot }
    const base = await resumed({ openThread: async (path) => {
      const thread = await open(path)
      return thread && snapshot.base && sameRecord(snapshot.base.ref, thread.ref) ? thread : null
    } }, snapshot)
    part.harness = snapshot.session.harness
    if (snapshot.session.id === id && (!snapshot.sessionId || snapshot.sessionId === summary.sessionId)) part.journal = snapshot
    part.baseLength = base.length
    part.entries = [...base, ...snapshot.blocks.slice(snapshot.baseCoveredBlocks ?? 0)]
    if (snapshot.session.title) part.title = snapshot.session.title
    if (snapshot.base) part.record = snapshot.base.ref
    if (snapshot.historyFailure) part.missing = snapshot.historyFailure
    if (snapshot.session.status === "running") part.running = true
    return { part, snapshot }
  }

  /**
   * A session's record as a search reads it: how many turns it holds, and the window of it a search reads (`windowOf`
   * over entries already in memory, else `recordWindow` paging it newest first, never reading it whole). Null when it
   * can't be read.
   */
  async function recordOf(path: string | undefined, held?: readonly Entry[]): Promise<{ turns: number; window(budget: { left: number }, asked?: AskedTurns): Promise<{ entries: Entry[]; offset: number }> } | null> {
    if (held) {
      const turns = (await openersOf(held)).length
      return { turns, window: async (budget, asked) => {
        const window = await windowOf(held, budget, asked)
        return { entries: held.slice(window.start, window.end), offset: window.offset }
      } }
    }
    if (!path) return { turns: 0, window: async () => ({ entries: [], offset: 0 }) }
    if (!deps.catalog.page) {
      const thread = await open(path)
      return thread ? recordOf(undefined, thread.entries) : null
    }
    const head = await deps.catalog.page(path, undefined, 1)
    const index = head && await recordIndex(path, head)
    if (!index) return null
    return { turns: index.chunks.reduce((sum, chunk) => sum + chunk.opens, 0), window: async (budget, asked) => (await recordWindow(path, budget, asked)) ?? { entries: [], offset: 0 } }
  }

  /**
   * A conversation for a search, read cold when no host holds it in memory: its newest turns within what the search has
   * left to read (`budget`), its session's record before its blocks included, whole turns from the one that opens the
   * window, numbered as `read` numbers them; or the turns `turns` asks for, when it names this Session. Nothing of it
   * is read in, and its journal closes once read. One that can't be read cold is searched in its session's own record
   * when that holds its history, else said to be unsearchable here; one only busy for now says to search again. One in
   * memory reads as `livePart` does.
   */
  async function coldPart(summary: LiveSummary, session: number, budget: { left: number }, asked?: AskedTurns): Promise<{ part: Part; snapshot: LiveSnapshot | null }> {
    const id = summary.session.id
    if (!deps.cold || (deps.resident?.(id) ?? true)) return livePart(summary, session)
    const cold = await deps.cold(id)
    const part: Part = { session, harness: summary.session.harness, conversation: id, baseLength: 0, entries: [], turns: [], inherited: 0 }
    if (summary.sessionId) part.sessionId = summary.sessionId
    const mine = asked && (asked.session === undefined || asked.session === session) ? asked : undefined
    if ("refused" in cold) {
      const { refused } = cold
      if (refused.kind === "busy") return { part: { ...part, missing: "it was being read in, let go of or run as this searched: search again in a moment" }, snapshot: null }
      if (!refused.record) return { part: { ...part, missing: `it can't be searched here (${refused.why}): thread_read shows its turns` }, snapshot: null }
      // Its history is its session's own record: searched there, newest first, never read whole.
      const record = await recordOf(refused.record.path)
      if (!record) return { part: { ...part, missing: `its session's record couldn't be read on this device: thread_read shows what Mako kept` }, snapshot: null }
      const window = await record.window(budget, mine)
      part.harness = refused.record.harness
      part.entries = window.entries
      part.baseLength = part.entries.length
      if (window.offset) part.turnOffset = window.offset
      const title = deps.catalog.ref(refused.record.path)?.title
      if (title) part.title = title
      return { part, snapshot: null }
    }
    try {
      const { snapshot, journal } = cold
      const covered = Math.min(snapshot.baseCoveredBlocks ?? 0, journal.length)
      // Its session's record before its blocks: the page it holds when that's all of it, else paged newest first.
      const page = snapshot.base
      const record = await recordOf(page?.ref.path, !page ? [] : page.start === 0 && !page.preview ? page.entries : undefined)
      if (!record) return { part: { ...part, missing: "its session's record couldn't be read on this device: thread_read shows what Mako kept" }, snapshot }
      const baseTurns = record.turns
      const openers = journal.turnOpeners(covered)
      const opening = new Set(openers)
      // The block a turn of the journal's own starts at: base turns come first.
      const blockOf = (turn: number) => openers[turn - baseTurns - 1] ?? journal.length
      let end = journal.length
      let floor = covered
      if (mine && mine.to <= baseTurns) end = covered
      else if (mine) {
        end = mine.to + 1 - baseTurns > openers.length ? journal.length : blockOf(mine.to + 1)
        floor = mine.from <= baseTurns ? covered : blockOf(mine.from)
      }
      let start = end
      let read = 0
      while (start > floor && budget.left > 0) {
        start -= 1
        const entry = journal.at(start)
        const chars = entry ? entryChars(entry) : 0
        budget.left -= chars
        read += chars
        // Each block is parsed as it's read: the host's other work goes between every `SEARCH_READ_CHARS` of them.
        if (read >= SEARCH_READ_CHARS) {
          read = 0
          await new Promise((next) => setImmediate(next))
        }
      }
      // A turn whole: back to the block that opens it.
      while (start > floor && !opening.has(start)) {
        start -= 1
        const entry = journal.at(start)
        if (entry) budget.left -= entryChars(entry)
      }
      const blocks: Entry[] = []
      for (let index = start; index < end; index++) {
        const entry = journal.at(index)
        if (entry) blocks.push(entry)
      }
      // The record before its blocks, as far as the budget goes, newest first, when the blocks were all read.
      const reached = start <= covered && (!mine || mine.from <= baseTurns)
      const window = reached && budget.left > 0 ? await record.window(budget, mine && { from: mine.from, to: Math.min(mine.to, baseTurns) }) : undefined
      const kept = window ? window.entries : []
      part.harness = snapshot.session.harness
      part.entries = [...kept, ...blocks]
      part.baseLength = kept.length
      const offset = window ? window.offset : start <= covered ? baseTurns : baseTurns + openers.filter((opener) => opener < start).length
      if (offset) part.turnOffset = offset
      if (snapshot.session.title) part.title = snapshot.session.title
      if (snapshot.base) part.record = snapshot.base.ref
      if (snapshot.historyFailure) part.missing = snapshot.historyFailure
      return { part, snapshot }
    } finally {
      cold.journal.close()
    }
  }

  async function nativePart(row: ThreadRef, session: number): Promise<Part> {
    const { path, harness } = row
    if (coldHistoryRow(row)) return { session, harness, sessionId: row.sessionId, entries: [], turns: [], baseLength: 0, inherited: 0,
      missing: "only a saved copy is available here. Read it through an exact saved reference" }
    if (!sameRecord(row, deps.catalog.ref(path))) throw missingReference()
    const thread = await open(path)
    if (!sameRecord(row, deps.catalog.ref(path)) || (thread && !sameRecord(row, thread.ref))) throw missingReference()
    const part: Part = { session, harness, record: row, baseLength: thread?.entries.length ?? 0, entries: thread?.entries ?? [], turns: [], inherited: 0 }
    const title = row.title ?? thread?.ref.title
    if (title) part.title = title
    if (row.sessionId) part.sessionId = row.sessionId
    if (!thread) part.missing = "its native session couldn't be read on this device"
    return part
  }

  /** The Sessions a scope reads, each whole, with the threads their requests referenced. */
  async function view(scope: Scope, caller?: string, search?: SearchRead): Promise<View> {
    const listing = new Map(deps.conversations().map((summary) => [summary.session.id, summary]))
    const parts: Part[] = []
    const snapshots = new Map<string, LiveSnapshot>()
    let title: string | undefined
    const addLive = async (summary: LiveSummary) => {
      const read = search ? await coldPart(summary, parts.length + 1, search.budget, search.asked) : await livePart(summary, parts.length + 1)
      parts.push(read.part)
      if (read.snapshot) snapshots.set(summary.session.id, read.snapshot)
    }
    if (scope.kind === "thread") {
      const store = deps.store()
      const thread = store?.thread(scope.thread)
      title = thread?.title
      for (const session of thread?.sessions ?? []) {
        const contents = store!.sessionContents(session)
        const live = contents.conversations.flatMap((id) => {
          const summary = listing.get(id)
          if (!summary || (summary.sessionId && summary.sessionId !== session) || (summary.threadId && summary.threadId !== scope.thread)) return []
          return [summary]
        })
        for (const summary of live) await addLive(summary)
        if (live.length) continue
        const selected = scope.home && "session" in scope.home && scope.home.session === session ? scope.home.row : undefined
        if (selected) {
          if (contents.natives.some(({ path, harness }) => selected.path === path && selected.harness === harness))
            parts.push(await nativePart(selected, parts.length + 1))
          continue
        }
        const natives = contents.natives.flatMap(({ path, harness }) => {
          const row = deps.catalog.thread ? deps.catalog.thread({ path }) : deps.catalog.ref(path)
          return row && row.harness === harness && row.sessionId === session && row.threadId === scope.thread ? [row] : []
        })
        const native = natives.find((row) => row.identity === undefined) ?? natives[0]
        if (native) parts.push(await nativePart(native, parts.length + 1))
      }
      // The caller is always its own Thread's, even before the store placed it.
      const own = caller ? listing.get(caller) : undefined
      if (own && !parts.some((part) => part.conversation === caller)) await addLive(own)
    } else if (scope.kind === "conversation") {
      const summary = listing.get(scope.id)
      if (!summary) throw new Error("Mako doesn't keep this conversation on this device.")
      await addLive(summary)
    } else parts.push(await nativePart(scope.row, 1))
    if (!parts.length) throw new Error("Nothing of this thread is on this device.")
    for (const part of parts) {
      part.turns = turnsOf(part)
      // A fork's first turns are its parent's: search counts them in the parent, read shows them in both.
      const ancestry = part.conversation ? snapshots.get(part.conversation)?.control?.ancestry : undefined
      const parent = ancestry?.kind === "fork" ? parts.find((other) => other.conversation === ancestry.parentId) : undefined
      if (parent && parent !== part) {
        part.forkOf = parent.session
        part.inherited = inheritedLength(part, snapshots.get(part.conversation!)!)
      }
    }
    const homeOf = (): Part | undefined => {
      if (scope.kind !== "thread") return parts[0]
      if (caller) return parts.find((part) => part.conversation === caller)
      const home = scope.home
      if (!home) return undefined
      return "conversation" in home ? parts.find((part) => part.conversation === home.conversation) : parts.find((part) => part.sessionId === home.session)
    }
    const home = homeOf()
    if (!home && scope.kind === "thread" && scope.home) throw missingReference()
    const read: View = { parts, home: home ?? parts.at(-1)!, references: heldReferences([...snapshots.values()].flatMap((snapshot) => snapshot.requests)) }
    title ??= parts.find((part) => part.title)?.title
    if (title) read.title = title
    if (caller) read.caller = caller
    return read
  }

  /** The caller's own Thread, or its conversation alone where the store has no Thread for it. */
  function ownScope(conversationId: string): Scope {
    const summary = deps.conversations().find((candidate) => candidate.session.id === conversationId)
    return placed(summary?.threadId, { conversation: conversationId }) ?? { kind: "conversation", id: conversationId }
  }

  function placed(threadId: string | undefined, home: Extract<Scope, { kind: "thread" }>["home"]): Scope | undefined {
    const thread = threadId ? ThreadIdSchema.safeParse(threadId) : undefined
    return thread?.success && deps.store()?.thread(thread.data) ? { kind: "thread", thread: thread.data, home } : undefined
  }

  /** A grant names an exact token. A provider's distinct store identity wins over a bare native ID. */
  function referenced(ref: string): Scope | undefined {
    const token = parseThreadToken(ref)
    if (!token) return undefined
    const { harness, id } = token
    const catalog = deps.catalog
    const rows = (catalog.referenceRows?.(harness, id) ?? catalog.list({ harness })).filter((row) => row.harness === harness)
    const exact = rows.filter((row) => threadReferenceId(row) === id)
    const matches = exact.length ? exact : rows.filter((row) => row.nativeId === id)
    const row = matches[0]
    if (row && matches.some((other) => !sameNativeSession(row, other) || row.threadId !== other.threadId ||
      (row.path !== other.path && !(row.threadId && row.sessionId)) || !sameRecord(other, catalog.ref(other.path)))) return undefined

    // A switched conversation can still hold the binding that minted the token.
    // Multiple listings are harmless only when they lead to the same Session.
    const live = row?.identity === id && row.nativeId !== id ? [] : deps.conversations().filter((summary) =>
      (summary.session.harness === harness && summary.session.nativeId === id) ||
      summary.nativeIds?.some((binding) => binding.provider === harness && binding.nativeId === id))
    const first = live[0]
    if (first) {
      const { threadId, sessionId } = first
      if (live.some((other) => other.threadId !== threadId || other.sessionId !== sessionId)) return undefined
      if (row?.sessionId && row.sessionId !== sessionId) return undefined
      if (row?.threadId && row.threadId !== threadId) return undefined
      if (row && !row.threadId && !row.sessionId && row.path !== first.session.nativePath) return undefined
      if (live.some((other) => other.session.id !== first.session.id))
        return sessionId ? placed(threadId, { session: sessionId }) : undefined
      return placed(threadId, { conversation: first.session.id }) ?? { kind: "conversation", id: first.session.id }
    }
    if (!row) return undefined
    if (row.threadId && row.sessionId) return placed(row.threadId, { session: row.sessionId, row })
    return { kind: "native", row }
  }

  /** The Threads of the caller's own tree: its Fins, its Apex, the Fins beside it. */
  function kin(conversationId: string): { top: string; edges: ReturnType<typeof treeEdges> } | undefined {
    const store = deps.store()
    const scope = ownScope(conversationId)
    if (!store || scope.kind !== "thread") return undefined
    const edges = treeEdges(store.edges(), scope.thread)
    return { top: edges[0]?.parent ?? scope.thread, edges }
  }

  /**
   * The person's Threads in the caller's project on this device, newest worked first: each Thread with a conversation
   * here (not archived, not run elsewhere) whose folder is in the same project as the caller's, read from the listing
   * and the store's worktrees, nothing of a journal. The caller's own Thread is one of them.
   */
  function project(conversationId: string): { thread: string; title?: string }[] {
    const scope = projectOf(deps, conversationId)
    if (!scope) return []
    const { store, listed, includes } = scope
    const found = new Map<string, { worked: number; title?: string }>()
    for (const summary of listed) {
      const thread = summary.threadId
      if (!thread || summary.elsewhere !== undefined || deps.archived?.(summary.session.id)) continue
      if (!includes(summary.session.cwd)) continue
      const worked = Math.max(summary.promptedAt ?? 0, summary.createdAt)
      const held = found.get(thread)
      if (!held || worked > held.worked) found.set(thread, { worked, ...(summary.session.title && { title: summary.session.title }) })
    }
    return [...found].sort(([, left], [, right]) => right.worked - left.worked).flatMap(([thread, { title: said }]) => {
      const record = ThreadIdSchema.safeParse(thread).success ? store.thread(ThreadIdSchema.parse(thread)) : undefined
      if (!record) return []
      const title = record.title ?? said
      return [{ thread, ...(title && { title }) }]
    })
  }

  async function scoped(conversationId: string, thread: string | undefined, search?: SearchRead): Promise<View> {
    const ref = thread?.trim().replace(/^@/, "") ?? ""
    const token = parseThreadToken(ref)
    const textToken = token && (savedReference(token.id) || peerReference(token.id)) ? token : undefined
    const before = textToken && deps.dispatchCaller?.(conversationId)
    // Another Thread's search reads the caller's own only for what it references: none of its history is searched.
    const own = await view(ownScope(conversationId), conversationId, search && thread ? { budget: { left: 0 } } : search)
    if (!thread) return own
    const known = own.references.find((reference) => reference.ref === ref)
    if (textToken) {
      // An exact message grant is required even within a project or Shiver. Never fall back to a native ID.
      if (!before || !known || known.harness !== textToken.harness || deps.archived?.(conversationId) ||
          !isDeepStrictEqual(before, deps.dispatchCaller?.(conversationId))) throw missingReference()
      const page = peerReference(textToken.id)
        ? await peerHistory(deps, conversationId, before, textToken.id, textToken.harness)
        : await deps.saved?.(textToken.id, textToken.harness)
      if (!page || deps.archived?.(conversationId) || !isDeepStrictEqual(before, deps.dispatchCaller?.(conversationId)))
        throw missingReference()
      if ("error" in page) throw new Error(page.error)
      if (!page.lines.length) throw missingReference()
      const part: Part = { session: 1, harness: textToken.harness, entries: page.lines, turns: [], baseLength: 0, inherited: 0 }
      part.turns = turnsOf(part)
      return { parts: [part], home: part, title: page.title, references: [] }
    }
    const tree = kin(conversationId)
    const name = ref.replace(/^fin:/, "")
    const named = tree?.edges.filter((edge) => edge.name === name) ?? []
    const member = tree?.top === ref || tree?.edges.some((edge) => edge.child === ref) ? ref
      : named.length === 1 && !ref.startsWith("thread:") ? named[0].child : undefined
    // A Thread of this project, by the ID `search` with thread: project names it by, is readable too.
    const inProject = !member && !known && project(conversationId).some((each) => each.thread === ref)
    const scope = member || inProject ? placed(member ?? ref, undefined) : referenced(ref)
    const ownTree = scope?.kind === "thread" && (scope.thread === tree?.top || tree?.edges.some((edge) => edge.child === scope.thread))
    if (!known && !ownTree && !inProject) {
      const readable = own.references.length ? own.references.map((reference) => reference.ref).join(", ") : "none"
      const family = tree?.edges.length ? ` this tree's: ${tree.edges.map((edge) => edge.name).join(", ")};` : ""
      throw new Error(`${ref} isn't in this Thread's tree, its project or one its messages referenced, so it isn't readable here. Omit thread for this Thread;${family} referenced threads: ${readable}.`)
    }
    if (!scope || (known?.harness && known.harness !== parseThreadToken(ref)?.harness)) throw missingReference()
    const read = await view(scope, undefined, search)
    read.references = []
    if (known?.title) read.title ??= known.title
    return read
  }

  /** `search` over every Thread of the caller's tree, each hit under the Thread it's in, so `read` can open it. */
  async function searchTree(conversationId: string, input: ThreadHistoryInput): Promise<string> {
    const tree = kin(conversationId)
    if (!tree) throw new Error("This Thread has no tree: omit thread for its own history.")
    const members = [{ thread: tree.top, name: "the top Apex" }, ...tree.edges.map((edge) => ({ thread: edge.child, name: `fin:${edge.name}` }))]
    return searchThreads(members, input)
  }

  /**
   * `search` over every Thread of the caller's project here, each hit under its Thread's title and ID: those the Thread
   * index ranks for the words first, best first, then the rest newest worked first. Threads it ranked whose turns the
   * search's budget didn't reach are still named, with the words around the match.
   */
  async function searchProject(conversationId: string, input: ThreadHistoryInput): Promise<string> {
    const listed = project(conversationId)
    if (!listed.length) throw new Error("This Thread has no project on this device: omit thread for its own history.")
    const ranked = await indexRanked(listed, input)
    const first = new Set(ranked.map((hit) => hit.thread))
    const named = new Map(listed.map((member) => [member.thread, JSON.stringify(member.title ?? "Untitled")]))
    const members = [...ranked.map((hit) => hit.thread), ...listed.map((member) => member.thread).filter((thread) => !first.has(thread))]
      .map((thread) => ({ thread, name: named.get(thread) ?? JSON.stringify("Untitled") }))
    return searchThreads(members, input, { ranked, quiet: true })
  }

  /** The index's hits among the project's Threads, best first; none where there's no index or the words are a regex. */
  async function indexRanked(listed: readonly { thread: string }[], input: ThreadHistoryInput): Promise<ThreadIndexHit[]> {
    if (!deps.threadIndex || input.regex || !input.query?.trim()) return []
    const answer = await deps.threadIndex({ query: input.query, limit: THREAD_INDEX_HITS }).catch(() => undefined)
    const inProject = new Set(listed.map((member) => member.thread))
    return answer?.hits.filter((hit) => inProject.has(hit.thread)) ?? []
  }

  /**
   * One search over several Threads in order, within one `SEARCH_CHARS` of what they read cold: once that's spent, the
   * Threads after it aren't opened at all, and are counted as not searched.
   */
  async function searchThreads(members: readonly { thread: string; name: string }[], input: ThreadHistoryInput,
    index: { ranked: readonly ThreadIndexHit[]; quiet: boolean } = { ranked: [], quiet: false }): Promise<string> {
    const pattern = searchPattern(input)
    const skip = input.offset ?? 0
    const lines: string[] = []
    let total = 0
    let turns = 0
    let searched = 0
    const unread: string[] = []
    const budget = { left: SEARCH_CHARS }
    const older: string[] = []
    const found = new Set<string>()
    for (const { thread, name } of members) {
      if (budget.left <= 0) break
      searched += 1
      const scope = placed(thread, undefined)
      const read = scope && await view(scope, undefined, { budget }).catch(() => undefined)
      if (!read) {
        unread.push(name)
        continue
      }
      turns += await matches(read, input, pattern, (hit) => {
        total += 1
        found.add(thread)
        if (total > skip && lines.length < hitsShown(input)) lines.push(`${name} (${thread}) ${hit()}`)
      })
      for (const part of read.parts) {
        if (part.turnOffset) older.push(`${name} session ${part.session}, turns 1–${part.turnOffset}`)
        // A Session read nothing of says why: busy for now, or one search can't read here.
        if (part.missing && !part.entries.length) unread.push(`${name} session ${part.session} (${part.missing})`)
      }
      // Many histories: what else this host has to do goes between them.
      await new Promise((next) => setImmediate(next))
    }
    const left = members.length - searched
    // What the index found that no turn here showed: a Thread past the budget, or one whose history wouldn't open.
    const indexed = skip ? [] : index.ranked.filter((hit) => !found.has(hit.thread)).slice(0, SEARCH_HITS)
      .map((hit) => `${members.find((member) => member.thread === hit.thread)?.name ?? JSON.stringify(hit.title ?? "Untitled")} (${hit.thread}) ` +
        `worked ${new Date(hit.activityAt).toISOString().slice(0, 10)}${hit.snippet ? `: ${hit.snippet}` : ""}`)
    const also = indexed.length ? [`Also matching, by the Thread index (search one by its ID for its turns):`, ...indexed] : []
    // A project's Threads that couldn't be read are many and say nothing the index didn't: only a tree's are named.
    const missed = (unread.length && !index.quiet ? ` Not read: ${unread.join(", ")}.` : "")
      + (older.length ? ` Older history not searched: ${older.join("; ")}; search one Thread with turns to reach it.` : "")
      + (left ? ` ${plural(left, "older Thread")} not searched: search one by its ID to reach it.` : "")
    if (!total) return [`No match for ${JSON.stringify(input.query)} across ${plural(turns, "turn")} of ${plural(searched, "Thread")}.${missed}`, ...also].join("\n")
    const more = skip + lines.length < total ? ` More: offset=${skip + lines.length}.` : ""
    return [`${plural(total, "hit")} for ${JSON.stringify(input.query)} across ${plural(searched, "Thread")}; ${skip + 1}–${skip + lines.length} shown.${more}${missed}`, ...lines, ...also].join("\n")
  }

  /** Every Session of a view as a file, each the bundle a switch or a chip hands over. */
  async function exported(read: View): Promise<string> {
    const { bundle } = deps
    if (!bundle) throw new Error("This host can't write a transcript.")
    const lines = await Promise.all(read.parts.map(async (part) => {
      const file = part.conversation ? await bundle.live(part.conversation)
        : part.record && sameRecord(part.record, deps.catalog.ref(part.record.path)) ? await bundle.native(part.record.path)
        : null
      return `Session ${part.session} (${part.harness}, ${plural(part.turns.length, "turn")}): ${file?.file ?? `not written: ${part.missing ?? "nothing of it is on this device"}`}`
    }))
    return [`${read.title ?? "This Thread"}, as transcript files. Some fields may be previews:`, ...lines].join("\n")
  }

  /** Check the caller's current grant for this exact historical device. No file or device is read. */
  async function dispatchMatch(caller: string, origin: DispatchOrigin): Promise<DispatchMatch> {
    const current = deps.dispatchCaller?.(caller)
    if (!current) return
    if (matchesDispatch(origin, current, current.device)) return "here"
    const places = deps.project?.places
    const store = deps.store()
    if (!places || !store || places.cloud()?.cloudOrigin?.() !== current.origin) return
    const apex = rootThread(store.edges(), current.thread)
    const permission = await access(places, current.thread, apex, { matchesDevice: (device) => matchesDispatch(origin, current, device) })
    if (permission.partial || permission.devices.size !== 1 || permission.account !== current.account || permission.device !== current.device) return
    const cloud = places.cloud()
    if (!cloud?.accountHeard?.() || cloud.accountId?.() !== current.account || cloud.cloudOrigin?.() !== current.origin) return
    const now = deps.dispatchCaller?.(caller)
    if (now && now.account === current.account && now.origin === current.origin && now.device === current.device &&
      now.revision === current.revision && now.thread === current.thread && now.session === current.session && now.generation === current.generation &&
      places.listed()?.account === current.account && store === deps.store() && rootThread(store.edges(), now.thread) === apex) return "peer"
  }

  const pages = projectHistory(deps, (entry, pattern) => {
    const kind = kindOf(entry)
    const stamp = entry.at === undefined || entry.at > 8.64e15 ? "" : new Date(entry.at).toISOString() + " "
    const label = stamp + kind.slice(0, 100)
    if (!pattern) return [label, ...fields(entry).map((field) => field.text.slice(0, 140))].join(" ")
    for (const field of [{ name: "", text: kind }, ...fields(entry)]) {
      const hit = pattern.exec(field.text)
      if (hit) return label + " " + field.name + " " + snippet(field.text, hit.index, hit[0].length)
    }
    return undefined
  })

  return {
    async answer(conversationId, input) {
      if (input.queries || input.sources) {
        const { action, queries, sources, thread, ...other } = input
        if (Object.values(other).some(value => value !== undefined) || (thread !== undefined && thread !== WHOLE_PROJECT))
          throw new Error("Use project queries or sources alone.")
        if (action === "search" && queries && thread === WHOLE_PROJECT) return retrieve(deps, conversationId, { queries, patterns: queries.map(query => searchPattern({ action, query })) })
        if (action === "read" && sources) return retrieve(deps, conversationId, { sources })
        throw new Error("Set thread to project for a query array.")
      }
      if (input.action === "list" || input.action === "batch")
        return pages(conversationId, input, input.query ? searchPattern({ ...input, regex: false }) : undefined)
      // limit counts search hits and turns lines too; only list's and batch's own fields are refused, by name.
      const listOnly = (["since", "until", "cursor", "sessions"] as const).filter((field) => input[field] !== undefined)
      if (listOnly.length)
        throw new Error(`${listOnly.join(", ")} ${listOnly.length === 1 ? "is" : "are"} for thread_read with thread project, which pages Sessions by date. Leave ${listOnly.length === 1 ? "it" : "them"} out here.`)
      const whole = input.thread?.trim()
      if (whole === WHOLE_TREE || whole === WHOLE_PROJECT) {
        if (input.action !== "search") throw new Error(`thread: "${whole}" is for thread_search; read one Thread by its ID${whole === WHOLE_TREE ? " or a Fin's name" : ""}.`)
        return whole === WHOLE_TREE ? searchTree(conversationId, input) : searchProject(conversationId, input)
      }
      const token = whole && parseThreadToken(whole.replace(/^@/, ""))
      if (token && (savedReference(token.id) || peerReference(token.id))) {
        if (input.action === "payload" || input.action === "export") throw new Error("This reference offers only message text: read its turns with thread_read, or search it with thread_search.")
        const page = await scoped(conversationId, whole)
        const result = input.action === "turns" ? index(page, input) : input.action === "search" ? await search(page, input) :
          await readTurns(page, input, async () => undefined)
        return (peerReference(token.id) ? "Remote" : "Saved") + " message text only. This may be partial. Turn numbers refer to this slice.\n" + result
      }
      // A search reads what no host holds in memory cold, at most `SEARCH_CHARS` of it, newest first.
      const read = await scoped(conversationId, input.thread, input.action === "search" ? { budget: { left: SEARCH_CHARS }, ...searchedTurns(input.turns) } : undefined)
      switch (input.action) {
        case "turns":
          return index(read, input)
        case "read":
          return readTurns(read, input, (origin) => dispatchMatch(conversationId, origin))
        case "search":
          return search(read, input)
        case "payload":
          return payload(read, input, deps.catalog)
        case "export":
          return exported(read)
      }
    },
  }
}


/**
 * A Session's turns, as the transcript groups them (`groupTurns`): one opens
 * at each prompt the person sent (a steer, and a chunk continuing the same
 * message, stay in theirs) and at each turn the harness started; what comes
 * before the first is turn 0.
 */
function turnsOf(part: Part): Turn[] {
  const turns: Turn[] = []
  let current: Turn | undefined
  let previous: Entry | undefined
  let opened = 0
  for (const [index, entry] of part.entries.entries()) {
    const opens = opensTurn(entry, previous)
    if (opens || !current) {
      current = { number: opens ? (part.turnOffset ?? 0) + ++opened : 0, part, start: index, end: index + 1 }
      turns.push(current)
    } else current.end = index + 1
    previous = entry
  }
  return turns
}

/** How many of a fork's first entries it inherited: those before its own first prompt. */
function inheritedLength(part: Part, snapshot: LiveSnapshot): number {
  const own = new Set(snapshot.requests.map((request) => request.id))
  const first = part.entries.findIndex((entry) => entry.type === "user" && entry.requestId !== undefined && own.has(entry.requestId))
  return first >= 0 ? first : own.size === 0 ? part.entries.length : 0
}

function missingReference(): Error {
  return new Error("This reference is missing or ambiguous here. Use a full, unambiguous reference from thread_read or a Thread ID you can read.")
}

/** A raw catalog row or decoder may lack placement, but cannot contradict the selected identity. */
function sameRecord(expected: ThreadRef, actual: ThreadRef | undefined): boolean {
  return Boolean(actual && !coldHistoryRow(actual) && actual.path === expected.path && actual.harness === expected.harness &&
    actual.nativeId === expected.nativeId && actual.identity === expected.identity &&
    (!actual.sessionId || !expected.sessionId || actual.sessionId === expected.sessionId) &&
    (!actual.threadId || !expected.threadId || actual.threadId === expected.threadId))
}

function entryChars(entry: Entry): number {
  // Count the original field lengths even when a marker hides a long attachment name.
  if (entry.type === "tool") return (entry.input?.length ?? 0) + (entry.output?.length ?? 0)
    + (entry.details?.length ? describeToolDetails(entry.details).length : 0)
  return fields(entry).reduce((sum, field) => sum + field.text.length, 0)
}

/** An entry's text, by field: what `read` shows, `search` matches and `payload` pages. */
function fields(entry: Entry): Field[] {
  const all: Field[] = []
  const add = (name: string, text: string | undefined, prose?: true) => {
    if (text) all.push(prose ? { name, text, prose } : { name, text })
  }
  switch (entry.type) {
    case "user":
    case "text":
    case "proposed-plan":
      add("text", entry.text, true)
      break
    case "thinking":
      add("text", entry.text)
      break
    case "tool":
      for (const name of ["input", "output"] as const) {
        const text = entry[name] ?? ""
        if (!text && !(name === "output" && entry.outputLength)) continue
        const preview = fieldPreview(text)
        const partial = preview !== undefined || Boolean(entry.contentOmitted) || (name === "output" && (entry.outputLength ?? 0) > text.length)
        all.push({ name, text: preview ?? text, partial })
      }
      add("details", entry.details?.length ? describeToolDetails(entry.details) : undefined)
      break
    case "plan":
      add("text", entry.entries.map((step) => `${step.status}: ${step.content}`).join("\n"))
      break
    case "event":
    case "provider-turn":
      add("detail", entry.detail)
      add("body", entry.body)
      break
    case "unread":
      add("raw", entry.raw === undefined ? undefined : JSON.stringify(entry.raw))
      break
    case "attachment":
      break
  }
  return all
}

/** What an entry is, in a few words: the head of its line in `read` and `search`. */
function kindOf(entry: Entry): string {
  switch (entry.type) {
    case "user":
      return entry.steeringFor ? "prompt (steering)" : "prompt"
    case "text":
      return "reply"
    case "thinking":
      return "thinking"
    case "proposed-plan":
      return `proposed plan (${entry.status})`
    case "tool": {
      const state = [entry.status, entry.unfinished ? "unfinished" : undefined].filter(Boolean).join(", ")
      return `tool ${toolName(entry)}${state ? ` (${state})` : ""}`
    }
    case "plan":
      return "plan"
    case "event":
      return `event: ${entry.label}${entry.tone ? ` (${entry.tone})` : ""}`
    case "provider-turn":
      return `turn the harness started: ${entry.reason}`
    case "unread":
      return `unread ${entry.kind} record (${entry.reason})`
    case "attachment":
      return `attachment ${attachmentDescription(entry.attachment)} (${entry.attachment.mimeType})`
  }
}

function toolName(entry: Extract<Entry, { type: "tool" }>): string {
  return entry.name ?? entry.title ?? "call"
}

const count = (value: number) => value.toLocaleString("en-US")
const plural = (value: number, one: string, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`

function firstLine(text: string, max: number): string {
  const line = text.split("\n").find((candidate) => candidate.trim())?.trim() ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function stamp(at: number | undefined, previous?: number): string {
  if (at === undefined) return ""
  const moment = new Date(at)
  const pad = (value: number) => String(value).padStart(2, "0")
  const time = `${pad(moment.getHours())}:${pad(moment.getMinutes())}`
  const sameDay = previous !== undefined && new Date(previous).toDateString() === moment.toDateString()
  return sameDay ? time : `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())} ${time}`
}

/** How another Session's turns are addressed: `2:`; the home Session's need nothing. */
function prefix(view: View, part: Part): string {
  return part === view.home ? "" : `${part.session}:`
}

/** The Session a `2:` prefix names, or the home one. */
function partOf(view: View, session: string | undefined): Part {
  if (session === undefined) return view.home
  const part = view.parts.find((candidate) => candidate.session === Number(session))
  if (!part) throw new Error(`This Thread has sessions 1–${view.parts.length}; ${session} isn't one.`)
  return part
}

function turnOf(part: Part, number: number, view: View): Turn {
  const turn = part.turns.find((candidate) => candidate.number === number)
  if (!turn) {
    const first = part.turns[0]?.number ?? 1
    const last = part.turns.at(-1)?.number ?? 0
    throw new Error(last ? `${part === view.home ? "This session" : `Session ${part.session}`} has turns ${first}–${last}; ${number} isn't one.` : "It has no turns yet.")
  }
  return turn
}

interface Range {
  part: Part
  from: number
  fromEntry: number
  to: number
  toEntry?: number
}

/**
 * A turn range: `12`, `40-60`, `12.7-14`, `12.7-12.30`, any of them after a session's `2:`. `12.7-9`, whose end is below
 * its turn, is entries 7–9 of turn 12.
 */
function range(text: string | undefined, view: View): Range | undefined {
  if (text === undefined) return undefined
  const found = /^\s*(?:(\d+):)?(\d+)(?:\.(\d+))?\s*(?:-\s*(\d+)(?:\.(\d+))?\s*)?$/.exec(text)
  if (!found) throw new Error(`turns takes a turn or a range such as 12, 40-60, 12.7-14 or 2:5-9 (session 2); got ${JSON.stringify(text)}.`)
  const part = partOf(view, found[1])
  const from = Number(found[2])
  const last = part.turns.at(-1)?.number ?? 0
  turnOf(part, from, view)
  // "580.26-27" is entries 26–27 of turn 580, as agents write it: an end below the start turn after an entry is an entry.
  const entries = found[3] !== undefined && found[4] !== undefined && found[5] === undefined && Number(found[4]) < from
  if (entries && Number(found[4]) < Number(found[3]))
    throw new Error(`${text} runs backwards: entries ${found[3]} to ${found[4]} of turn ${from}. Write ${from}.${found[4]}-${from}.${found[3]}.`)
  const to = entries ? from : Math.min(found[4] === undefined ? from : Number(found[4]), last)
  if (to < from) throw new Error(`${text} runs backwards: turn ${from} to turn ${to}. Write ${to}-${from}, or ${from}.${found[3] ?? 0}-${from}.N for entries of turn ${from}.`)
  const parsed: Range = { part, from, fromEntry: Number(found[3] ?? 0), to }
  if (entries) parsed.toEntry = Number(found[4])
  else if (found[5] !== undefined) parsed.toEntry = Number(found[5])
  return parsed
}

function header(view: View): string[] {
  const name = `${view.caller ? "This Thread" : "Thread"}${view.title ? ` "${view.title}"` : ""}`
  const span = (part: Part) => {
    const last = part.turns.at(-1)?.number ?? 0
    return last ? `turns 1–${last}` : "no turns"
  }
  const notes = (part: Part) => [
    part.forkOf ? `a fork of session ${part.forkOf}: it holds that session's first ${plural(part.inherited, "entry", "entries")}` : undefined,
    part.missing,
  ].filter(Boolean)
  const lines: string[] = []
  const [only] = view.parts
  if (only && view.parts.length === 1) {
    const part = only
    lines.push(`${name} · ${part.harness}: ${span(part)}${notes(part).map((note) => `; ${note}`).join("")}.`)
  } else {
    lines.push(`${name}: ${plural(view.parts.length, "session")}.`)
    for (const part of view.parts) {
      const own = part.conversation !== undefined && part.conversation === view.caller ? ["this session"] : []
      const address = part === view.home ? " (turns and refs without a session number)" : ` (address as ${part.session}:<turn>)`
      lines.push(`Session ${part.session} · ${part.harness}${part.title && part.title !== view.title ? ` "${part.title}"` : ""}: ${span(part)}${[...own, ...notes(part)].map((note) => `; ${note}`).join("")}${address}`)
    }
  }
  if (view.references.length) {
    lines.push("Referenced threads. Pass the exact reference as thread to check access.")
    for (const reference of view.references) lines.push(`  ${reference.ref}${reference.title ? ` "${reference.title}"` : ""}${reference.harness ? ` (${reference.harness})` : ""}`)
  }
  return lines
}

/** The turn's harness, where a switch changed it: its prompt names the harness it went to. */
function harnessOf(turn: Turn): string {
  const first = turn.part.entries[turn.start]
  return (first?.type === "user" ? first.provider : undefined) ?? turn.part.harness
}

/**
 * One line per turn: when, the request, and what was done; under it, as the
 * transcript's index has them, the messages sent into it while the agent
 * worked, the latest `STEER_LINES`. Asked for one turn (`turns="12"`, or
 * `"12.40"` from its entry 40 on), it lists every one.
 */
function index(view: View, input: ThreadHistoryInput): string {
  const asked = range(input.turns, view)
  const part = asked?.part ?? view.home
  const turns = part.turns
  if (!turns.length) return [...header(view), "No turns yet."].join("\n")
  const last = turns.at(-1)!.number
  const to = asked?.to ?? last
  const from = asked?.from ?? Math.max(turns[0].number, to - Math.min(input.limit ?? INDEX_TURNS, INDEX_TURNS) + 1)
  const lines: string[] = []
  let chars = 0
  let previousAt: number | undefined
  let previousHarness: string | undefined
  let shownTo = from - 1
  const at = prefix(view, part)
  const one = asked !== undefined && asked.from === asked.to
  let more = ""
  for (const turn of turns) {
    if (turn.number < from || turn.number > to) continue
    const line = turnLine(view, turn, previousAt, previousHarness)
    const steers = turn.number === 0 ? [] : steeredMessages(turn.part.entries.slice(turn.start, turn.end))
    const sub = (steer: { k: number; words: string }) => `  - ${at}${turn.number}.${steer.k}: "${steer.words}"`
    if (one) {
      // The one turn asked for, every message sent into it, a page at a time.
      lines.push(line.text)
      chars += line.text.length + 1
      for (const steer of steers) {
        if (steer.k < (asked?.fromEntry ?? 0)) continue
        const text = sub(steer)
        if (chars + text.length > PAGE_CHARS) {
          more = ` More: turns="${at}${turn.number}.${steer.k}" index=true.`
          break
        }
        lines.push(text)
        chars += text.length + 1
      }
      shownTo = turn.number
      break
    }
    const { earlier, shown } = steersShown(steers)
    const block = [
      line.text,
      ...(earlier ? [`  - ${plural(earlier, "earlier message")} not listed: turns="${at}${turn.number}" index=true lists every one`] : []),
      ...shown.map(sub),
    ].join("\n")
    if (lines.length && chars + block.length > PAGE_CHARS) break
    lines.push(block)
    chars += block.length + 1
    previousAt = line.at ?? previousAt
    previousHarness = line.harness
    shownTo = turn.number
  }
  const earlier = from > turns[0].number ? ` Earlier: turns="${at}${Math.max(turns[0].number, from - INDEX_TURNS)}-${from - 1}" index=true.` : ""
  const later = shownTo < last ? ` Later: turns="${at}${shownTo + 1}-${Math.min(last, shownTo + INDEX_TURNS)}" index=true.` : ""
  const which = view.parts.length > 1 ? `Session ${part.session}, turns` : "Turns"
  return [...header(view), `${which} ${from}–${shownTo} of ${last}.${earlier}${later}${more}`, ...lines].join("\n")
}

function turnLine(view: View, turn: Turn, previousAt: number | undefined, previousHarness: string | undefined): { text: string; at?: number; harness: string } {
  const entries = turn.part.entries
  const first = entries[turn.start]
  const tools = new Map<string, number>()
  const edited = new Set<string>()
  let replies = 0
  let lastReply: string | undefined
  let at: number | undefined
  let steered = 0
  for (let index = turn.start; index < turn.end; index++) {
    const entry = entries[index]
    at ??= entry.at
    if (turn.number !== 0 && entry.type === "user" && entry.steeringFor !== undefined) steered++
    if (entry.type === "text" && entry.text.trim()) {
      replies++
      lastReply = entry.text
    } else if (entry.type === "tool") {
      tools.set(toolName(entry), (tools.get(toolName(entry)) ?? 0) + 1)
      for (const detail of entry.details ?? []) if (detail.type === "diff") edited.add(detail.path)
    }
  }
  const harness = harnessOf(turn)
  const asked = turn.number === 0
    ? `(before the first prompt: ${kindOf(first)})`
    : first.type === "user"
      ? firstLine(readMessage(first.text).body, INDEX_REQUEST) || "(empty prompt)"
      : kindOf(first)
  const done: string[] = []
  const calls = [...tools.values()].reduce((sum, value) => sum + value, 0)
  if (calls) done.push(`${plural(calls, "tool")} (${[...tools].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, value]) => `${name} ${value}`).join(", ")}${tools.size > 4 ? ", …" : ""})`)
  if (edited.size) done.push(`edited ${[...edited].slice(0, 4).map((path) => path.split("/").at(-1)).join(", ")}${edited.size > 4 ? ` +${edited.size - 4}` : ""}`)
  if (lastReply) done.push(`${replies > 1 ? `${replies} replies, last: ` : ""}"${firstLine(lastReply, INDEX_ANSWER)}"`)
  if (turn.part.running && turn === turn.part.turns.at(-1)) done.push("running now")
  else if (!done.length) done.push(plural(turn.end - turn.start, "entry", "entries"))
  const when = stamp(at, previousAt)
  const switched = previousHarness !== undefined && harness !== previousHarness ? ` [${harness}]` : ""
  const sent = steered ? ` (+${plural(steered, "message")} sent while it worked, below)` : ""
  const line = `${prefix(view, turn.part)}${turn.number}${when ? ` ${when}` : ""}${switched} ${asked}${sent} → ${done.join(" · ")}`
  return at === undefined ? { text: line, harness } : { text: line, at, harness }
}

function indented(text: string, by = "    "): string {
  return text.split("\n").map((line) => `${by}${line}`).join("\n")
}

function lineCount(text: string): number {
  let lines = 1
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) lines++
  return lines
}

/** A field as `read` shows it: whole, or named with its size and first lines. */
function renderField(field: Field, ref: string, entry: Entry): string {
  // A last newline shows as nothing; the payload keeps it.
  const shown = (field.name === "input" && entry.type === "tool" ? compactInput(field.text) : field.text).replace(/\n$/, "")
  const label = field.partial ? `${field.name} (partial preview)` : field.name
  const bare = field.prose && field.name === "text"
  if (!exceeds(shown, field.prose ? PROSE_LIMITS : PAYLOAD_LIMITS)) {
    if (bare) return shown
    return shown.includes("\n") ? `  ${label}:\n${indented(shown)}` : `  ${label}: ${shown}`
  }
  const lines = previewLines(field.text)
  return `  ${label}: ${count(field.text.length)} chars, ${plural(lineCount(field.text), "line")} → thread_read ref="${ref}/${field.name}"; it begins:\n${indented(lines.join("\n"))}`
}

/** A call's JSON arguments as `key: value` lines, the same content without quotes and braces. */
function compactInput(text: string): string {
  const parsed = callArguments(text)
  if (!parsed) return text
  return Object.entries(parsed).map(([key, value]) => {
    const string = z.string().safeParse(value)
    if (!string.success) return `${key}: ${JSON.stringify(value)}`
    return string.data.includes("\n") ? `${key}: |\n${indented(string.data, "  ")}` : `${key}: ${string.data}`
  }).join("\n")
}

function callArguments(text: string): z.infer<typeof CallArgumentsSchema> | undefined {
  if (!text.startsWith("{")) return undefined
  try {
    const parsed = CallArgumentsSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

function renderEntry(entry: Entry, ref: string): string {
  const lines = [`[${ref}] ${kindOf(entry)}`]
  if (entry.type === "user") {
    // The words; each item the person attached is one line, its body in the prompt's payload.
    const message = readMessage(entry.text)
    if (message.body) lines.push(renderField({ name: "text", text: message.body, prose: true }, ref, entry))
    for (const item of message.items)
      lines.push(`  context [${item.n}] ${item.kind}${Object.entries(item.attrs).map(([name, value]) => ` ${name}="${value}"`).join("")}${item.body ? ` (${count(item.body.length)} chars: thread_read ref="${ref}/text")` : ""}`)
  } else {
    const shown = fields(entry)
    for (const field of shown) lines.push(renderField(field, ref, entry))
    if (entry.type === "tool" && shown.some((field) => field.partial)) {
      lines.push(`  Only a preview is shown. Try thread_read ref="${ref}" for the available text.`)
      return lines.join("\n")
    }
  }
  if (entry.type === "user" || entry.type === "tool")
    for (const attachment of entry.attachments ?? []) lines.push(`  attachment ${attachmentDescription(attachment)} (${attachment.mimeType})`)
  return lines.join("\n")
}

/** A native checkpoint can cover a journal's own prompts. Only the portion merged from retained blocks counts. */
function dispatches(part: Part): Map<number, PromptDelivery> {
  const found = new Map<number, PromptDelivery>()
  const journal = part.journal
  if (!part.sessionId || !journal?.requests.some((request) => request.nativeDelivery?.origin)) return found
  const base = journal.base
  const covered = journal.baseCoveredBlocks ?? 0
  const merged = base && !base.preview && covered && journal.baseLiveStart !== undefined && journal.baseLiveStart >= base.start
    ? part.baseLength - base.entries.length + journal.baseLiveStart - base.start : part.baseLength
  const requests = new Map<string, PromptDelivery | undefined>()
  for (const { id, nativeDelivery } of journal.requests)
    requests.set(id, requests.has(id) ? undefined : nativeDelivery)

  const openers = new Map<string, Turn | undefined>()
  for (const turn of part.turns) {
    const { start, number } = turn
    const entry = part.entries[start]
    if (entry?.type !== "user" || !entry.requestId || entry.steeringFor || !number) continue
    const own = start >= merged && start >= part.inherited && !openers.has(entry.requestId)
    openers.set(entry.requestId, own ? turn : undefined)
  }
  // A repeated opener or a copied base without a matching retained block proves nothing.
  for (const [index, block] of journal.blocks.entries()) {
    if (block.type !== "user" || !block.requestId || block.steeringFor) continue
    const turn = openers.get(block.requestId)
    if (!turn) continue
    const delivery = requests.get(block.requestId)
    if (!delivery?.gated || !delivery.ownerGeneration || delivery.origin?.session !== part.sessionId) continue
    if (delivery.evidence.kind === "prepared" || delivery.evidence.kind === "not-accepted") continue
    if (found.has(turn.number) || (index < covered) !== (turn.start < part.baseLength)) {
      found.delete(turn.number)
      openers.delete(block.requestId)
    } else found.set(turn.number, delivery)
  }
  return found
}

function dispatchNote(delivery: PromptDelivery | undefined, match: DispatchMatch): string {
  if (!delivery?.origin) return "dispatch unknown"
  const { kind, system } = delivery.origin
  const host = kind === "slot" ? "machine slot" : kind
  const route = match === "here" ? " · this device"
    : match === "peer" ? " · dispatch device matched a current grant. Check control.devices(). For verified scratch, use d.scratchList then d.scratch with preview:true" : ""
  return `dispatch on ${system} ${host} (generation ${delivery.ownerGeneration}, ${delivery.evidence.kind}) · file producer unknown${route}`
}

function turnHeading(view: View, turn: Turn): string {
  const at = turn.part.entries[turn.start]?.at
  const where = view.parts.length > 1 ? ` · session ${turn.part.session}` : ""
  const name = turn.number === 0 ? "Before turn 1" : `Turn ${turn.number}`
  return `## ${name}${where} · ${harnessOf(turn)}${at === undefined ? "" : ` · ${stamp(at)}`}`
}

/** Turns whole, a page at a time; the newest when none is named. */
async function readTurns(view: View, input: ThreadHistoryInput, resolve: (origin: DispatchOrigin) => Promise<DispatchMatch>): Promise<string> {
  const newest = view.home.turns.at(-1)
  if (!newest && input.turns === undefined) return "No turns yet."
  const asked = range(input.turns, view) ?? { part: view.home, from: newest!.number, fromEntry: 0, to: newest!.number }
  const at = prefix(view, asked.part)
  const out: string[] = []
  const sent = dispatches(asked.part)
  let match: DispatchMatch
  const selected = input.turns !== undefined && asked.from === asked.to ? sent.get(asked.from) : undefined
  if (selected?.evidence.kind === "accepted" && selected.origin?.kind === "device" && selected.origin.deviceRef) {
    try {
      match = await resolve(selected.origin)
    } catch {
      // History remains readable when the account cannot be reached.
    }
  }
  let chars = 0
  for (const turn of asked.part.turns) {
    if (turn.number < asked.from || turn.number > asked.to) continue
    const size = turn.end - turn.start
    const first = turn.number === asked.from ? asked.fromEntry : 0
    const last = turn.number === asked.to && asked.toEntry !== undefined ? Math.min(asked.toEntry, size - 1) : size - 1
    if (first >= size) throw new Error(`Turn ${at}${turn.number} has entries ${turn.number}.0–${turn.number}.${size - 1}.`)
    const heading = turnHeading(view, turn) + (first ? ` (from entry ${turn.number}.${first})` : "") + ` · ${dispatchNote(sent.get(turn.number), match)}`
    out.push(heading)
    chars += heading.length + 1
    for (let k = first; k <= last; k++) {
      const text = renderEntry(turn.part.entries[turn.start + k], `${at}${turn.number}.${k}`)
      if (out.length > 1 && chars + text.length > PAGE_CHARS) {
        const until = asked.toEntry !== undefined ? `-${asked.to}.${asked.toEntry}` : asked.to !== turn.number ? `-${asked.to}` : ""
        out.push(`\nMore: thread_read turns="${at}${turn.number}.${k}${until}".`)
        return out.join("\n")
      }
      out.push(text)
      chars += text.length + 1
    }
  }
  const last = asked.part.turns.at(-1)?.number ?? 0
  if (asked.to < last) out.push(`\n(${asked.to + 1 === last ? `Turn ${at}${last} follows` : `Turns ${at}${asked.to + 1}–${last} follow`}: thread_read turns="${at}${asked.to + 1}${asked.to + 1 === last ? "" : `-${last}`}".)`)
  return out.join("\n")
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function snippet(text: string, at: number, length: number): string {
  const start = Math.max(0, at - SNIPPET_CHARS)
  const end = Math.min(text.length, at + length + SNIPPET_CHARS)
  const flat = (part: string) => part.replace(/\s+/g, " ")
  return `${start > 0 ? "…" : ""}${flat(text.slice(start, at))}«${flat(text.slice(at, at + length))}»${flat(text.slice(at + length, end))}${end < text.length ? "…" : ""}`
}

/**
 * Hits newest first, this Session's before the others': each field that
 * matches, with a snippet around its first match. A fork's inherited turns
 * are counted in the Session they came from.
 */
function searchPattern(input: ThreadHistoryInput): RegExp {
  const query = input.query
  if (!query) throw new Error("search needs a query.")
  try {
    return new RegExp(input.regex ? query : escapeRegex(query), "i")
  } catch (error) {
    throw new Error(`The regex doesn't parse: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

/** What `opensTurn` reads of the entry before one: that it was a prompt, and its message's ID. */
interface PromptMark {
  messageId?: string
}

/** The view of a record an index was counted from: what a rewrite changes and an append moves forward. */
interface ViewIdentity {
  translator?: string
  checkpoint?: number
  revision?: string
  bytes?: number
}

function identityOf(page: ThreadPage): ViewIdentity {
  return { ...(page.translator !== undefined && { translator: page.translator }), ...(page.checkpoint !== undefined && { checkpoint: page.checkpoint }),
    ...(page.ref.revision !== undefined && { revision: page.ref.revision }), ...(page.ref.bytes !== undefined && { bytes: page.ref.bytes }) }
}

/**
 * Whether a record's view now (`view`, `total` entries) extends the one its index was counted from: unchanged, or an
 * append (the same translator, a checkpoint unchanged or on, more bytes and no fewer entries). A rewrite to as many
 * entries or more (a compaction, a restore, a new translator's decoding) doesn't, and is counted again.
 */
function extendsView(index: { total: number; view: ViewIdentity }, view: ViewIdentity, total: number): boolean {
  const was = index.view
  if (total < index.total || was.translator !== view.translator) return false
  if (was.revision === view.revision && was.bytes === view.bytes && was.checkpoint === view.checkpoint) return total === index.total
  const checkpointOn = was.checkpoint === view.checkpoint || (was.checkpoint !== undefined && view.checkpoint !== undefined && view.checkpoint >= was.checkpoint)
  return was.bytes !== undefined && view.bytes !== undefined && view.bytes > was.bytes && checkpointOn
}

/** What an index keeps of a chunk's last entry: its message's ID when it's a prompt, else nothing. */
function markOf(entry: Entry | undefined): PromptMark | undefined {
  if (entry?.type !== "user") return undefined
  return entry.messageId !== undefined ? { messageId: entry.messageId } : {}
}

/** The prompt a mark stands for, as `opensTurn` reads the entry before: a bare one with the same message's ID. */
function promptBefore(mark: PromptMark | undefined): Entry | undefined {
  return mark ? { type: "user", id: "", text: "", ...(mark.messageId !== undefined && { messageId: mark.messageId }) } : undefined
}

/** The entries that open a turn (`opensTurn`), by index, giving way to the host as a long record is counted. */
async function openersOf(entries: readonly Entry[]): Promise<number[]> {
  const opens: number[] = []
  for (let index = 0; index < entries.length; index++) {
    if (opensTurn(entries[index], entries[index - 1])) opens.push(index)
    if (index % 50_000 === 49_999) await new Promise((next) => setImmediate(next))
  }
  return opens
}

/**
 * What of a record a search reads within its `budget`: the newest entries first, back to the entry that opens their
 * first turn, within the turns `asked` names when it does; `offset` is how many turns come before, so they number as
 * `read` numbers them. It gives way to the host every `SEARCH_READ_CHARS` it weighs.
 */
async function windowOf(entries: readonly Entry[], budget: { left: number }, asked?: AskedTurns): Promise<{ start: number; end: number; offset: number }> {
  const openers = await openersOf(entries)
  const end = asked && asked.to < openers.length ? openers[asked.to] : entries.length
  const floor = asked ? Math.min(openers[asked.from - 1] ?? entries.length, end) : 0
  let start = end
  let read = 0
  while (start > floor && budget.left > 0) {
    start -= 1
    const chars = entryChars(entries[start])
    budget.left -= chars
    read += chars
    if (read >= SEARCH_READ_CHARS) {
      read = 0
      await new Promise((next) => setImmediate(next))
    }
  }
  const opening = new Set(openers)
  while (start > floor && !opening.has(start)) {
    start -= 1
    budget.left -= entryChars(entries[start])
  }
  return { start, end, offset: openers.filter((opener) => opener < start).length }
}

/** The turns a search's `turns` names, before a view is read: its Session when it names one, and its first and last. */
function searchedTurns(text: string | undefined): Pick<SearchRead, "asked"> {
  const found = text === undefined ? null : /^\s*(?:(\d+):)?(\d+)(?:\.\d+)?\s*(?:-\s*(\d+)(?:\.\d+)?\s*)?$/.exec(text)
  if (!found) return {}
  const from = Number(found[2])
  return { asked: { ...(found[1] !== undefined && { session: Number(found[1]) }), from, to: found[3] === undefined ? from : Number(found[3]) } }
}

/**
 * Each match in a view, newest first, its line made only if it's kept; how many turns were searched. It gives way to
 * what else the host has to do every `SEARCH_TURNS_PER_YIELD` turns and between Sessions.
 */
async function matches(view: View, input: ThreadHistoryInput, pattern: RegExp, hit: (line: () => string) => void): Promise<number> {
  const asked = range(input.turns, view)
  const parts = asked ? [asked.part] : [view.home, ...view.parts.filter((part) => part !== view.home)]
  let searched = 0
  for (const part of parts) {
    const at = prefix(view, part)
    const floor = asked || !part.forkOf ? 0 : part.inherited
    for (let t = part.turns.length - 1; t >= 0; t--) {
      const turn = part.turns[t]
      if (asked && (turn.number < asked.from || turn.number > asked.to)) continue
      if (turn.end <= floor) break
      searched++
      if (searched % SEARCH_TURNS_PER_YIELD === 0) await new Promise((next) => setImmediate(next))
      for (let index = Math.max(turn.start, floor); index < turn.end; index++) {
        const entry = part.entries[index]
        const ref = `${at}${turn.number}.${index - turn.start}`
        const named = entry.type === "tool" ? toolName(entry) : entry.type === "event" ? entry.label : undefined
        const searchable = fields(entry)
        if (named) searchable.unshift({ name: "", text: named })
        for (const field of searchable) {
          const found = pattern.exec(field.text)
          if (found) hit(() => `[${field.name ? `${ref}/${field.name}` : ref}] ${kindOf(entry)}${field.partial ? " (partial preview)" : ""}: ${snippet(field.text, found.index, found[0].length)}`)
        }
      }
    }
    await new Promise((next) => setImmediate(next))
  }
  return searched
}

async function search(view: View, input: ThreadHistoryInput): Promise<string> {
  const pattern = searchPattern(input)
  const { query } = input
  const skip = input.offset ?? 0
  const hits: string[] = []
  let total = 0
  const searched = await matches(view, input, pattern, (hit) => {
    total++
    if (total > skip && hits.length < hitsShown(input)) hits.push(hit())
  })
  const asked = input.turns !== undefined
  const scope = asked ? ` in turns ${input.turns}` : ""
  // What a search read cold left out, by the turns that reach it.
  const older = view.parts.filter((part) => part.turnOffset).map((part) => `turns: "${part.session}:1-${part.turnOffset}"`)
  // A Session read nothing of says why: busy for now, or one search can't read here.
  const unread = view.parts.filter((part) => part.missing && !part.entries.length).map((part) => `session ${part.session}: ${part.missing}`)
  const left = (older.length ? ` Older turns weren't searched: search again with ${older.join(" or ")}.` : "") + (unread.length ? ` Not searched: ${unread.join("; ")}.` : "")
  if (!total) return `No match for ${JSON.stringify(query)}${scope} across ${plural(searched, "turn")}.${left}`
  const more = skip + hits.length < total ? ` More: offset=${skip + hits.length}.` : ""
  return [`${plural(total, "hit")} for ${JSON.stringify(query)}${scope}, newest first; ${skip + 1}–${skip + hits.length} shown.${more}${left}`, ...hits].join("\n")
}

/** Only the catalog can expand a shortened native page, and only for its original record and entry. */
async function nativeEntry(catalog: Pick<ThreadCatalog, "entry" | "ref">, row: ThreadRef, entry: Entry): Promise<Entry> {
  if (!entry.id || !sameRecord(row, catalog.ref(row.path))) return entry
  if (entry.type === "tool" && (fieldPreview(entry.input ?? "") !== undefined || fieldPreview(entry.output ?? "") !== undefined)) return entry
  const full = await catalog.entry(row.path, entry.id).catch(() => null)
  if (!full || full.id !== entry.id || !sameRecord(row, catalog.ref(row.path))) return entry
  if (entry.type === "unread" && full.type === "unread" && entry.kind === full.kind) return full
  if (entry.type !== "tool" || full.type !== "tool" || entry.name !== full.name) return entry
  if (entry.outputLength !== undefined && entry.outputLength !== (full.output?.length ?? 0)) return entry
  if (entry.output && !full.output?.startsWith(entry.output)) return entry
  return full
}

/** One field, a page of characters at a time. Live spill attachments carry no independent proof of ownership. */
async function payload(view: View, input: ThreadHistoryInput, catalog: Pick<ThreadCatalog, "entry" | "ref">): Promise<string> {
  const found = /^\s*(?:(\d+):)?(\d+)\.(\d+)(?:\/([a-z]+))?\s*$/.exec(input.ref ?? "")
  if (!found) throw new Error(`ref takes a ref from thread_read or thread_search, such as 12.7, 12.7/output or 2:12.7/output; got ${JSON.stringify(input.ref ?? "")}.`)
  const part = partOf(view, found[1])
  const turn = turnOf(part, Number(found[2]), view)
  const k = Number(found[3])
  const at = prefix(view, part)
  if (k >= turn.end - turn.start) throw new Error(`Turn ${at}${turn.number} has entries ${turn.number}.0–${turn.number}.${turn.end - turn.start - 1}.`)
  const index = turn.start + k
  let entry = part.entries[index]
  if (isPartial(entry) && part.record && index < part.baseLength) entry = await nativeEntry(catalog, part.record, entry)
  const all = fields(entry)
  const usual = all.find((field) => field.name === "output") ?? all[0]
  // A ref guessed for the wrong kind of entry (`/input` of a reply) reads what that entry has, saying so.
  const named = found[4] === undefined ? usual : all.find((candidate) => candidate.name === found[4])
  const field = named ?? usual
  if (!field) throw new Error(`${at}${turn.number}.${k} (${kindOf(entry)}) has no text.`)
  const instead = named ? "" : `${at}${turn.number}.${k} is a ${kindOf(entry)}, with no ${found[4]}; its ${field.name} follows. It has ${all.map((candidate) => candidate.name).join(", ")}.\n`
  const text = field.text
  const start = Math.min(input.offset ?? 0, text.length)
  let end = Math.min(text.length, start + PAGE_CHARS)
  if (end < text.length) {
    // A page ends at a line where one is near, and never between the halves of a surrogate pair.
    const newline = text.lastIndexOf("\n", end - 1)
    if (newline >= start + PAGE_CHARS * 0.8) end = newline + 1
    else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
  }
  const ref = `${at}${turn.number}.${k}/${field.name}`
  const range = `chars ${count(start)}–${count(end)} of ${count(text.length)}`
  const span = field.partial
    ? `partial preview, ${range} available. The original could not be verified. Use thread_read turns="${at}${turn.number}" on the same Thread for context.`
    : start === 0 && end === text.length ? `${count(text.length)} chars, whole` : range
  const more = end < text.length ? `\n\nMore: thread_read ref="${ref}" offset=${end}.` : ""
  return `${instead}[${ref}] ${kindOf(entry)} · ${span}\n${text.slice(start, end)}${more}`
}

async function reply(work: () => Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await work() }] }
  } catch (error) {
    return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] }
  }
}

/** `thread_history`'s description, which a session that listed it before the split read. */
const HISTORY_DESCRIPTION = [
  "Omit thread for this Thread, or use a Thread ID, a Fin's name or the exact granted thread:<harness>:<id> reference. History never grants file access.",
  "Search requires query. Set thread to tree or project to widen it. Read hits by Thread ID and turns. For payload, copy the exact ref from read or search. Tool results may be partial previews.",
  "Set thread to project to list Sessions, then batch 1–4 session objects. Follow next as cursor even on empty pages. For batch, page each Session with the same literal query. Partial means incomplete coverage.",
].join(" ")
/** What each action does, said with the field that picks it. */
const ACTION_WORDS = [
  "turns lists one line per turn, newest first. read shows selected turns and field refs. search finds prompts, replies, thinking and tools, newest first.",
  "payload pages the available text, which may be a partial preview. export writes a transcript per Session.",
  "list returns active Session metadata by last activity. batch returns excerpts per selected Session.",
].join(" ")

/** What an agent reads before calling `thread_search`, in every session: kept short. */
const SEARCH_DESCRIPTION = [
  "Search history newest first. Open hits with thread_read. A project query array returns evidence and saved decisions for thread_read sources.",
  "Omit thread for this Thread, or name a Thread ID, a Fin or the exact granted thread:<harness>:<id>; tree or project widens it.",
  "Results may be partial; history never grants file access.",
].join(" ")
/** What an agent reads before calling `thread_read`, in every session: kept short. */
const READ_DESCRIPTION = [
  "Read history; thread as thread_search takes it. Alone or with index: one line per turn, newest first. turns: those turns, with field refs; last reads the newest.",
  "ref: one field's text, copied from a read or search. export: a transcript file per Session.",
  "thread project: this project's Sessions by last activity; sessions reads 1–4 of them. Follow next as cursor, even past an empty page. Partial means incomplete coverage.",
].join(" ")
const TURNS_FIELD = "last (the newest turn), a turn or a range: 12, 40-60, 12.7-14 (turn 12 entry 7 to turn 14), 12.7-9 (entries 7–9 of turn 12), 2:5-9 (session 2)."

/** `thread_read`'s `turns` for the newest turn of the Session it reads, while it runs too. */
const LAST_TURN = "last"

/** `thread_search`'s call. */
const ThreadSearchSchema = z.object({
  query: z.union([z.string().min(1).max(1024), z.array(z.string().trim().min(1).max(120)).min(1).max(BATCH_LIMIT)])
    .describe("Text, or a JavaScript regex with regex: true. For project alone, pass 1–4 literals as an array for local evidence and saved decisions. Recheck sources with thread_read."),
  regex: z.boolean().optional(),
  thread: z.string().max(1024).optional().describe("tree: this Thread, its Fins, its Apex and the Fins beside it. project: every Thread of this project here."),
  turns: z.string().max(64).optional().describe("Only these turns: 12, 40-60, 2:5-9 (session 2)."),
  limit: z.int().positive().max(LIMIT_MOST).optional().describe(`Hits per page, up to ${SEARCH_HITS}.`),
  offset: z.number().int().nonnegative().optional().describe("Hits to skip."),
}).strict()

/** `thread_read`'s call: what it names picks what it reads (`readAction`). */
const ThreadReadSchema = z.object({
  sources: z.array(SourceRange).min(1).max(BATCH_LIMIT).optional().describe("Alone: 1–4 project source objects from thread_search. Optional zero-based start, exclusive end, up to 512 characters."),
  thread: z.string().max(1024).optional(),
  turns: z.string().max(64).optional().describe(TURNS_FIELD),
  index: z.literal(true).optional().describe("List those turns one line each."),
  ref: z.string().max(64).optional().describe("With its Session prefix, e.g. 2:12.7/output."),
  offset: z.number().int().nonnegative().optional().describe("ref's character to start at."),
  export: z.literal(true).optional(),
  limit: z.int().positive().max(LIMIT_MOST).optional().describe(`Turns the index lists, up to ${INDEX_TURNS}; Sessions a page, up to ${LIST_LIMIT}.`),
  since: z.iso.datetime({ offset: true }).optional().describe("Earliest last activity, inclusive, ISO with timezone."),
  until: z.iso.datetime({ offset: true }).optional().describe("Latest, exclusive."),
  cursor: z.uuid().optional().describe("The previous next, without dates; it lasts five minutes."),
  sessions: z.array(z.strictObject({ session: z.uuid(), cursor: z.uuid().optional() })).min(1).max(BATCH_LIMIT).optional().describe("Session IDs from the list, each with its own next as cursor."),
  query: z.string().min(1).max(1024).optional().describe("With sessions: a case-insensitive literal; repeat it each page."),
}).strict()
type ThreadReadCall = z.infer<typeof ThreadReadSchema>

/**
 * The history action a `thread_read` call names: its Sessions with `sessions`, the project's list with thread project,
 * an export, a field's text by ref, turns, or else the index of turns (of those `turns` names, with `index`). Two of
 * these at once is refused by name.
 */
function readAction(call: ThreadReadCall): ThreadHistoryInput {
  const { export: exported, index, ...input } = call
  if (input.sources) {
    if (index || exported) throw new Error("Use sources alone.")
    return { ...input, action: "read" }
  }
  const project = input.thread?.trim() === WHOLE_PROJECT
  const picked = ([["sessions", input.sessions], ["thread project", project || undefined], ["export", exported], ["ref", input.ref], ["index", index], ["turns", index ? undefined : input.turns]] as const)
    .filter(([, value]) => value !== undefined).map(([name]) => name)
  const listing = picked[0] === "sessions" || picked[0] === "thread project"
  const clash = listing ? picked.filter((name) => name !== "sessions" && name !== "thread project") : picked.slice(1)
  if (clash.length) throw new Error(`${listing ? "sessions and thread project" : picked[0]} can't go with ${clash.join(" or ")}: call thread_read once for each.`)
  if (input.sessions) return { ...input, action: "batch", thread: WHOLE_PROJECT }
  if (input.query !== undefined) throw new Error("query filters sessions; to find words in history, call thread_search.")
  if (project) return { ...input, action: "list", thread: WHOLE_PROJECT }
  if (input.offset !== undefined && !input.ref) throw new Error("offset pages a ref; leave it out, or name the ref.")
  // `last` is the newest turn, as a read naming no turn reads it, and the newest turns as an index lists them.
  const last = input.turns?.trim() === LAST_TURN
  const turns = last ? undefined : input.turns
  return { ...input, turns, action: exported ? "export" : input.ref ? "payload" : index ? "turns" : turns || last ? "read" : "turns" }
}

/**
 * `thread_search` and `thread_read` on a conversation's `mako` server, for the Thread the calling conversation belongs
 * to, and `thread_history`, the one tool they split from, which answers as it did and isn't listed (`MERGED_TOOLS`).
 */
export function registerThreadHistoryTools(server: McpServer, tools: ThreadHistoryTools, conversationId: () => string): void {
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  server.registerTool("thread_search", { description: SEARCH_DESCRIPTION, inputSchema: ThreadSearchSchema, annotations },
    ({ query, ...input }) => reply(() => tools.answer(conversationId(), { ...input, action: "search", ...(Array.isArray(query) ? { queries: query } : { query }) })))
  server.registerTool("thread_read", { description: READ_DESCRIPTION, inputSchema: ThreadReadSchema, annotations },
    (input) => reply(() => tools.answer(conversationId(), readAction(input))))
  server.registerTool(
    "thread_history",
    {
      description: HISTORY_DESCRIPTION,
      inputSchema: z.object({
        action: z.enum(ACTIONS).describe(ACTION_WORDS),
        since: z.iso.datetime({ offset: true }).optional().describe("list: earliest last activity, inclusive, ISO with timezone."),
        until: z.iso.datetime({ offset: true }).optional().describe("list: latest last activity, exclusive."),
        limit: z.int().positive().max(LIMIT_MOST).optional().describe(`list: Sessions per page, up to ${LIST_LIMIT}. search: hits per page, up to ${SEARCH_HITS}. turns: the newest turns listed, up to ${INDEX_TURNS}. A larger number reads as the most.`),
        cursor: z.uuid().optional().describe("list: previous next, without dates. All cursors last up to five minutes."),
        sessions: z.array(z.strictObject({ session: z.uuid(), cursor: z.uuid().optional() })).min(1).max(BATCH_LIMIT).optional().describe("batch: 1–4 Session IDs from list, each with its own next as cursor to page back. Repeat the same optional literal query."),
        thread: z.string().max(1024).optional().describe("A referenced thread, as its item's ref names it (thread:<harness>:<id>), or a Thread of this one's tree: its Fins, its Apex and the Fins beside it, by Thread ID or a Fin's name; for search, tree searches all of them and project every Thread of this project here, newest first, each hit with its Thread's ID to read. Omit for this Thread."),
        turns: z.string().max(64).optional().describe("A turn or range: 12, 40-60, 12.7-14 (turn 12 entry 7 to turn 14), 12.7-9 (entries 7–9 of turn 12), 2:5-9 (session 2)."),
        query: z.string().min(1).max(1024).optional().describe("search: text, or a JavaScript regex with regex: true. batch: optional case-insensitive literal."),
        regex: z.boolean().optional(),
        ref: z.string().max(64).optional().describe("Required for payload. Copy the ref from read or search, including the Session prefix if present, e.g. 2:12.7/output."),
        offset: z.number().int().nonnegative().optional().describe("payload: the character to start at. search: hits to skip."),
      }).strict(),
      annotations,
    },
    (input) => reply(() => tools.answer(conversationId(), input))
  )
}
