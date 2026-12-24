import { z } from "zod"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import type { EntryOriginal } from "@mako/sessions/record-original"
import { isReplyEntry, replyOpened, replyRole } from "@mako/sessions/entries"
import { changedEntryStart, isTurnStart } from "@mako/sessions/live-content"
import { mediaFacts } from "@mako/sessions/turn-media"
import type { JsonObject, JsonValue } from "./json.js"
import type { ContextManifest } from "./conversation-control.js"
import { CHILDREN_BINDING, type ChildStateReading } from "./native-agents.js"
import type { LiveSnapshot } from "./live-conversations.js"
import type { PromptIndex, PromptWords } from "./prompt-index.js"
import { HISTORY_PARTS_IN_FLIGHT, PEER_PAGE_BYTES, PEER_PAGE_FRAMES, PROJECT_PAGE_FRAMES, type FinPath, type LiveHistoryRead, LIVE_HISTORY_CHUNK_CHARS, SNAPSHOT_CHUNK_CHARS, type LiveHistoryChunk, type LiveHistoryCursor, type LiveHistoryPage, type LiveHistorySnapshot, type LiveHistoryWindow, type ReplyOpener, begunAt } from "./live-history.js"

/**
 * How a view of a conversation's history goes to a window, whichever reader holds the view: a host's of its own
 * conversations (`LiveHistoryReader`), or a copy's, on a Mac or in a browser (`CopyHistory`). Pages of at most
 * `PAGE_ITEMS` items and about `PAGE_CHARS`, each large call as its head (`detail` reads the whole), and every read's
 * answer in bounded frames (`HistoryRecords`).
 */
export const PAGE_CHARS = 192 * 1024
export const PAGE_ITEMS = 80
const TOOL_PREVIEW = 2048
/** How much of each string a preview's input keeps (`previewInput`). */
const INPUT_STRING_PREVIEW = 256
const MAX_RECORDS = 8
const MAX_ACTIVE_READS = 32
// Keep room for the four conversations a desk can show, including with older remote readers.
const LOCAL_READS = 4
const IDLE_MS = 10 * 60_000

/** A version for each large call a view serves, so a window knows the whole it reads is the one its preview was cut from. */
export class HistoryVersions {
  readonly #versions = new WeakMap<Entry, string>()

  of(block: Entry): string {
    const held = this.#versions.get(block)
    if (held) return held
    const version = crypto.randomUUID()
    this.#versions.set(block, version)
    return version
  }
}

/**
 * A view's live blocks as its pages read them: held in memory (`arrayBlocks`), or read from a journal where it lies, a
 * page at a time (`ColdJournal`). `before` is what a page ending at `index` carries of the blocks before it.
 */
export interface HistoryBlocks {
  readonly length: number
  at(index: number): Entry | undefined
  /** A saved entry as this reader is shown it, before its preview is measured. */
  saved?(entry: Entry, index: number): Entry
  before(index: number, covered: number): PageCounts
  /** Where the reply the block at `index` draws in opened, read back no further than `from` (`replyOpened`). */
  replyOpened(index: number, from: number): number | undefined
}

/** What a page carries of the blocks before it: the turns that begin among those from `covered`, and the requests whose prompt is among them. */
export interface PageCounts {
  turnStart: number
  earlierRequests: string[]
}

/** Blocks in memory, counted by walking them. */
export function arrayBlocks(blocks: readonly Entry[]): HistoryBlocks {
  return {
    length: blocks.length,
    at: (index) => blocks[index],
    before(index, covered) {
      let turnStart = 0
      const earlierRequests: string[] = []
      for (let at = 0; at < index; at++) {
        const block = blocks[at]
        if (block?.type === "user" && block.requestId) earlierRequests.push(block.requestId)
        if (at >= covered && isTurnStart(block)) turnStart++
      }
      return { turnStart, earlierRequests }
    },
    replyOpened: (index, from) => replyOpened((at) => blocks[at], index, from),
  }
}

/** What a page ending at `index` counted of the blocks before it, from `covered`: kept to count the next page from. */
export interface HeldCounts extends PageCounts {
  index: number
  covered: number
}

/**
 * `before` of `blocks`, counted on from `counts`, what a page of `earlier` (an earlier revision, or these same blocks)
 * counted. Where the blocks up to the nearer end are the same blocks, only those between the two ends are walked; a
 * streaming conversation's newest page walked all 19,700 blocks before it on each read, 4 ms of a 7 ms capture.
 */
export function countedBefore(blocks: Entry[], index: number, covered: number, earlier?: Entry[], counts?: HeldCounts): HeldCounts {
  if (earlier && counts && counts.covered === covered) {
    const from = counts.index
    const same = changedEntryStart(earlier, blocks)
    if (index >= from && same >= from && index - from < index) {
      let turnStart = counts.turnStart
      const earlierRequests = counts.earlierRequests.slice()
      for (let at = from; at < index; at++) {
        const block = blocks[at]
        if (block?.type === "user" && block.requestId) earlierRequests.push(block.requestId)
        if (at >= covered && isTurnStart(block)) turnStart++
      }
      return { index, covered, turnStart, earlierRequests }
    }
    if (index < from && same >= index && from - index < index) {
      // The blocks given back are the earlier revision's: theirs are what the held counts counted.
      let turnStart = counts.turnStart
      let requests = counts.earlierRequests.length
      for (let at = index; at < from; at++) {
        const block = earlier[at]
        if (block?.type === "user" && block.requestId) requests--
        if (at >= covered && isTurnStart(block)) turnStart--
      }
      return { index, covered, turnStart, earlierRequests: counts.earlierRequests.slice(0, requests) }
    }
  }
  return { index, covered, ...arrayBlocks(blocks).before(index, covered) }
}

/** The bounds a retained cursor failed, without its token or any conversation content. */
export class HistoryCursorError extends Error {
  readonly facts: {
    reason: "blocks-after-end" | "blocks-before-covered" | "base-before-start" | "base-after-end"
    beforeBlocks: number; beforeBase: number
    covered: number; blocks: number; baseStart: number; baseEnd: number
    revision: number; epoch: string | undefined
  }

  constructor(facts: HistoryCursorError["facts"]) {
    super("Invalid retained history cursor")
    this.facts = facts
  }
}

/** The page of `source` ending at `before`: its live blocks back from there, then its saved entries once they're done. */
export function historyPage(token: string, source: LiveSnapshot, before: LiveHistoryCursor, versions: HistoryVersions,
  live: HistoryBlocks = arrayBlocks(source.blocks)): LiveHistoryPage {
  const page = pageOf(token, source, before, versions, live)
  return { ...page, history: { ...page.history, ...repliesOpened(source, live, page.history.blockStart, page.base?.start ?? 0) } }
}

/** `historyPage` without where the replies it begins inside of opened, which pages put together say once, for the first. */
function pageOf(token: string, source: LiveSnapshot, before: LiveHistoryCursor, versions: HistoryVersions, live: HistoryBlocks): LiveHistoryPage {
  const covered = source.baseCoveredBlocks ?? 0
  const baseOrigin = source.base?.start ?? 0
  const baseEnd = baseOrigin + (source.base?.entries.length ?? 0)
  const invalid = before.blocks > live.length ? "blocks-after-end"
    : before.blocks < covered ? "blocks-before-covered"
    : before.base < baseOrigin ? "base-before-start"
    : before.base > baseEnd ? "base-after-end" : undefined
  if (invalid) throw new HistoryCursorError({ reason: invalid, beforeBlocks: before.blocks, beforeBase: before.base,
    covered, blocks: live.length, baseStart: baseOrigin, baseEnd, revision: source.revision, epoch: source.epoch })
  const blocks: Entry[] = []
  const entries: Entry[] = []
  let chars = 0
  let blockStart = before.blocks
  let baseStart = before.base
  while (blockStart > covered && blocks.length < PAGE_ITEMS) {
    const original = live.at(blockStart - 1)!
    const preview = previewLive(original, blockStart - 1)
    const block = preview.type === "tool" && preview.historyRest ? { ...preview, historyVersion: versions.of(original) } : preview
    const size = JSON.stringify(block).length
    if (blocks.length && chars + size > PAGE_CHARS) break
    blocks.push(block)
    chars += size
    blockStart--
  }
  if (blockStart === covered) {
    while (baseStart > baseOrigin && entries.length + blocks.length < PAGE_ITEMS) {
      const original = source.base!.entries[baseStart - baseOrigin - 1]!
      const preview = previewSaved(live.saved?.(original, baseStart - 1) ?? original)
      const entry = preview.type === "tool" && isPartial(preview) ? { ...preview, historyVersion: versions.of(original) } : preview
      const size = JSON.stringify(entry).length
      if (entries.length + blocks.length > 0 && chars + size > PAGE_CHARS) break
      entries.push(entry)
      chars += size
      baseStart--
    }
  }
  const { turnStart, earlierRequests } = live.before(blockStart, covered)
  const base: ThreadPage | null = source.base ? {
    ...source.base, entries: entries.reverse(), start: baseStart,
    hasEarlier: baseStart > baseOrigin || source.base.hasEarlier,
  } : null
  return {
    blocks: blocks.reverse(), base,
    history: { token, ranges: true, blockStart, blockEnd: before.blocks, turnStart, earlierRequests,
      before: blockStart > covered || baseStart > baseOrigin || source.base?.hasEarlier ? { blocks: blockStart, base: baseStart } : null },
  }
}

/**
 * Where the replies a page's blocks and its base's entries begin inside of opened, when before them (`replyOpened`): a
 * page beginning inside a reply names it as a desk holding all of it does. Read from the first entry that draws, as a
 * desk draws nothing of those before it; blocks are read back to the base's cover, entries to the first the base holds,
 * and a reply that began before those is named from there, alike on every desk.
 */
function repliesOpened(source: LiveSnapshot, live: HistoryBlocks, blockStart: number, baseStart: number): Pick<LiveHistoryWindow, "replyOpened" | "baseReplyOpened"> {
  const covered = source.baseCoveredBlocks ?? 0
  const block = blockStart > covered ? openedBefore((index) => live.at(index), blockStart, live.length,
    (index) => live.replyOpened(index, covered)) : undefined
  const entries = source.base?.entries ?? []
  const origin = source.base?.start ?? 0
  const entry = (index: number) => entries[index - origin]
  const at = baseStart > origin ? openedBefore(entry, baseStart, origin + entries.length,
    (index) => replyOpened(entry, index, origin)) : undefined
  const opener = at === undefined ? undefined : entries[at - origin]
  return {
    ...block !== undefined && { replyOpened: block },
    ...opener && { baseReplyOpened: replyOpener(opener, at!) },
  }
}

/** What names the reply `entry`, at `at`, opens on a desk: its id and the live places it stands for. */
function replyOpener(entry: Entry, at: number): ReplyOpener {
  const reply = isReplyEntry(entry) ? entry.reply : undefined
  return { at, ...entry.id !== undefined && { id: entry.id }, ...entry.block !== undefined && { block: entry.block }, ...reply !== undefined && { reply } }
}

/** Where the reply the first entry from `start` that draws in opened (`opened`), when before `start`. */
function openedBefore(at: (index: number) => Entry | undefined, start: number, end: number, opened: (index: number) => number | undefined): number | undefined {
  let first = start
  for (let entry = at(first); first < end && entry && replyRole(entry) === "passes"; entry = at(++first));
  if (first >= end) return undefined
  const found = opened(first)
  return found !== undefined && found < start ? found : undefined
}

/** The pages of `source` from `from` to `to`, as one: what a window that let pages go reads back. */
export function historyRange(token: string, source: LiveSnapshot, from: LiveHistoryCursor, to: LiveHistoryCursor, versions: HistoryVersions,
  live: HistoryBlocks = arrayBlocks(source.blocks)): LiveHistoryPage {
  if (from.blocks > to.blocks || from.base > to.base) throw new Error("Invalid retained history range")
  const parts: LiveHistoryPage[] = []
  let cursor = to
  while (cursor.blocks > from.blocks || cursor.base > from.base) {
    const page = pageOf(token, source, cursor, versions, live)
    parts.push(page)
    const next = { blocks: page.history.blockStart, base: page.base?.start ?? 0 }
    if (next.blocks === cursor.blocks && next.base === cursor.base) throw new Error("That retained history range is unavailable.")
    cursor = next
  }
  if (!parts.length) throw new Error("Invalid empty history range")
  parts.reverse()
  const first = parts[0]!, last = parts.at(-1)!
  const allBlocks = parts.flatMap(part => part.blocks)
  const allEntries = parts.flatMap(part => part.base?.entries ?? [])
  const base = last.base ? { ...last.base, entries: allEntries.slice(from.base - (first.base?.start ?? 0)), start: from.base,
    hasEarlier: from.base > 0 || Boolean(source.base?.hasEarlier) } : null
  // Recompute the prefix's turn numbering from a page ending at `from`.
  const prefix = pageOf(token, source, from, versions, live)
  const turnStart = prefix.history.turnStart + prefix.blocks.filter(isTurnStart).length
  return { blocks: allBlocks.slice(from.blocks - first.history.blockStart), base,
    history: begunAt({ ...last.history, blockEnd: to.blocks }, { blockStart: from.blocks, turnStart,
      before: from.blocks > (source.baseCoveredBlocks ?? 0) || base?.hasEarlier ? from : null,
      ...repliesOpened(source, live, from.blocks, from.base) }) }
}

/**
 * A manifest as a window reads it: without `resources`, the path of every payload its transcript moved out, which only
 * the agent reading the transcript opens and nothing a window shows names. One long Thread's were 942 KB, sent again
 * in each request that carried the transcript and each transfer and merge that made it.
 */
function shownManifest(manifest: ContextManifest): ContextManifest {
  if (!manifest.resources) return manifest
  const shown = { ...manifest }
  delete shown.resources
  return shown
}

function shownManifests(manifests: ContextManifest[]): ContextManifest[] {
  return manifests.some((manifest) => manifest.resources) ? manifests.map(shownManifest) : manifests
}

type ShownRequest = LiveSnapshot["requests"][number]

/**
 * A request's attachments whose bytes a window never reads: a completed request's, each saved where `path` names it.
 * The window draws a prompt from its turn's blocks, and resends or edits only a request that isn't completed. A Fin's
 * nine screenshots were 4.6 MB of base64 in every read of its conversation.
 */
function savedAttachments(request: ShownRequest): boolean {
  return request.status === "completed" && request.attachments.some((attachment) => attachment.data !== undefined && attachment.path !== undefined)
}

/** A request as a window reads it: no manifest's resources (`shownManifest`), no completed request's saved bytes. */
function shownRequest(request: ShownRequest): ShownRequest {
  const named = request.context?.some((manifest) => manifest.resources)
  const saved = savedAttachments(request)
  if (!named && !saved) return request
  return {
    ...request,
    ...(named && request.context && { context: shownManifests(request.context) }),
    ...(saved && { attachments: request.attachments.map((attachment) => {
      if (attachment.data === undefined || attachment.path === undefined) return attachment
      const shown = { ...attachment }
      delete shown.data
      return shown
    }) }),
  }
}

/**
 * Where in each list of requests a window reads one other than as it's kept (`shownRequest`), found once for the list:
 * a long Thread's 4,047 requests, 3 of them shown otherwise, were looked through and copied into a new list on each
 * read, 2 ms of a streaming conversation's every read. Paging puts a request where it was, its manifests and
 * attachments unchanged, so where a list's are stays true.
 */
const shownAt = new WeakMap<ShownRequest[], number[]>()

function shownRequests(requests: ShownRequest[]): ShownRequest[] {
  let at = shownAt.get(requests)
  if (!at) {
    at = []
    for (let index = 0; index < requests.length; index++) {
      const request = requests[index]!
      if (request.context?.some((manifest) => manifest.resources) || savedAttachments(request)) at.push(index)
    }
    shownAt.set(requests, at)
  }
  if (!at.length) return requests
  const shown = requests.slice()
  for (const index of at) shown[index] = shownRequest(requests[index]!)
  return shown
}

/**
 * What a window reads of a snapshot's requests and control: each the same object unless a manifest in it named its
 * resources (`shownManifest`) or a completed request held its attachments' bytes (`savedAttachments`). A 122 MB Fin's
 * first read was 10 MB, 4.7 MB of it its transfers' and merges' manifests.
 */
function shownSnapshot(snapshot: LiveSnapshot): LiveSnapshot {
  const requests = shownRequests(snapshot.requests)
  const control = snapshot.control
  const named = control && (control.merges.some((merge) => merge.manifest.resources) ||
    control.transfers.some((transfer) => transfer.state.kind === "accepted" && transfer.state.manifest.resources))
  if (requests === snapshot.requests && !named) return snapshot
  return {
    ...snapshot,
    requests,
    ...(control && named && {
      control: {
        ...control,
        merges: control.merges.map((merge) => merge.manifest.resources ? { ...merge, manifest: shownManifest(merge.manifest) } : merge),
        transfers: control.transfers.map((transfer) => transfer.state.kind === "accepted" && transfer.state.manifest.resources
          ? { ...transfer, state: { ...transfer.state, manifest: shownManifest(transfer.state.manifest) } } : transfer),
      },
    }),
  }
}

/** A capture's newest page, and the pages back to `from` when a window held those: the snapshot a read answers. */
export function historyCapture(token: string, snapshot: LiveSnapshot, versions: HistoryVersions, from?: LiveHistoryCursor,
  live: HistoryBlocks = arrayBlocks(snapshot.blocks)): LiveSnapshot {
  const newest = { blocks: live.length, base: snapshot.base ? snapshot.base.start + snapshot.base.entries.length : 0 }
  // A background refresh keeps the range the reader explicitly loaded. It
  // must not throw away earlier pages while a large live event arrives.
  if (!from) return { ...shownSnapshot(snapshot), ...historyPage(token, snapshot, newest, versions, live) }
  const tail = pageOf(token, snapshot, newest, versions, live)
  const target = { blocks: Math.max(snapshot.baseCoveredBlocks ?? 0, from.blocks), base: from.base }
  const pages = [tail]
  let page = tail
  while (page.history.before && (page.history.blockStart > target.blocks || (page.base?.start ?? 0) > target.base)) {
    if (page.history.before.blocks === (snapshot.baseCoveredBlocks ?? 0) && page.history.before.base === snapshot.base?.start) break
    page = pageOf(token, snapshot, page.history.before, versions, live)
    pages.push(page)
  }
  pages.reverse()
  return { ...shownSnapshot(snapshot), blocks: pages.flatMap(part => part.blocks),
    base: tail.base ? { ...tail.base, entries: pages.flatMap(part => part.base?.entries ?? []),
      start: page.base!.start, hasEarlier: page.base!.hasEarlier } : null,
    history: begunAt(tail.history, { ...page.history, ...repliesOpened(snapshot, live, page.history.blockStart, page.base?.start ?? 0) }) }
}

function previewLive(block: Entry, index: number): Entry {
  if (block.type !== "tool" || !largeTool(block)) return block
  // What the turn made stays: its shelf reads the preview's media facts.
  return { ...block, input: previewInput(block.input), output: block.output?.slice(0, TOOL_PREVIEW),
    details: undefined, attachments: undefined, effects: undefined, ...mediaFacts(block, TOOL_PREVIEW),
    historyRest: { index, length: block.output?.length ?? 0 } }
}

/** A saved entry as a page carries it: a large call's head, or an unread record without its raw body; `detail` reads the whole. */
function previewSaved(entry: Entry): Entry {
  if (entry.type === "unread") {
    if (entry.raw === undefined || JSON.stringify(entry.raw).length <= TOOL_PREVIEW) return entry
    const preview = { ...entry, rawOmitted: true as const }
    delete preview.raw
    return preview
  }
  if (entry.type !== "tool" || !largeTool(entry)) return entry
  return { ...entry, input: previewInput(entry.input), output: entry.output?.slice(0, TOOL_PREVIEW) ?? "",
    outputLength: entry.outputLength ?? entry.output?.length ?? 0, contentOmitted: true,
    details: undefined, attachments: undefined, effects: undefined, ...mediaFacts(entry, TOOL_PREVIEW) }
}

/**
 * A large call's input as a preview carries it: still the call's own JSON,
 * each long string cut to its head, so what names the call (an agent's
 * description, a command, a path) reads on its row before the rest is
 * fetched. A plain cut at the preview's length left JSON that no longer
 * parsed, and an agent started with a long prompt read only "Agent" while it
 * ran. Input that isn't JSON, or is still too long once cut, keeps its head.
 * The row's detail reads the whole (`detail`).
 */
function previewInput(input: string | undefined): string | undefined {
  if (input === undefined || input.length <= TOOL_PREVIEW) return input
  try {
    const parsed = PreviewJson.safeParse(JSON.parse(input))
    const cut = parsed.success ? JSON.stringify(parsed.data) : undefined
    if (cut !== undefined && cut.length <= TOOL_PREVIEW) return cut
  } catch {
    // Not JSON: a raw command line, a patch. Its head is what there is to show.
  }
  return input.slice(0, TOOL_PREVIEW)
}

/** A JSON value with each string past `INPUT_STRING_PREVIEW` cut to its head and marked so. */
const PreviewJson: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string().transform((text) => (text.length > INPUT_STRING_PREVIEW ? `${text.slice(0, INPUT_STRING_PREVIEW)}…` : text)),
  z.number(), z.boolean(), z.null(), z.array(PreviewJson), z.record(z.string(), PreviewJson),
]))

/** Whether a page carries `entry` as its head only: `detail` reads the whole. */
export function isPartial(entry: Entry): boolean {
  if (entry.type === "unread") return Boolean(entry.rawOmitted)
  return entry.type === "tool" && (Boolean(entry.contentOmitted || entry.attachmentsOmitted) ||
    (entry.outputLength ?? 0) > (entry.output?.length ?? 0))
}

function largeTool(block: { input?: string; output?: string; details?: unknown; attachments?: unknown }): boolean {
  return (block.input?.length ?? 0) > TOOL_PREVIEW || (block.output?.length ?? 0) > TOOL_PREVIEW ||
    JSON.stringify([block.details, block.attachments]).length > TOOL_PREVIEW
}

/**
 * The history a reader serializes: typed internal values (a snapshot, a page,
 * an entry, an original), JSON-shaped all the way down. Its top is checked to
 * be a JSON value; what is under it is told apart value by value below, by
 * what each is, without a schema run on each: one run on every value of a
 * large conversation's snapshot held the host's loop for a tenth of a second
 * a read, all of it on the loop.
 */
const JsonTop = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.unknown()), z.record(z.string(), z.unknown())]))
const HistoryJsonSchema = z.custom<JsonValue>((value) => JsonTop.safeParse(value).success)

/**
 * Values made by Mako with every string bounded (`boundedJson`): framed whole by `JSON.stringify`, which a prompt index's
 * thousands of entries need, the walk below taking 25 ms for 2,400 of them where `JSON.stringify` takes 1.
 */
const bounded = new WeakSet<object>()

/** Marks `value` as one whose strings are each short, so it frames as one piece (`pieces`). */
export function boundedJson<T extends object>(value: T): T {
  bounded.add(value)
  return value
}

/** Serialize trusted JSON-shaped history without allocating an entire giant
 * tool result's encoded string. Splitting strings before escaping preserves
 * even surrogate pairs and control characters across frame boundaries. An
 * own `__proto__` key is data, and kept. */
function* pieces(input: JsonValue | undefined): Generator<string> {
  if ((Array.isArray(input) || isJsonObject(input)) && (bounded.has(input) || wholeRoom(input, WHOLE_CHARS) >= 0)) {
    yield JSON.stringify(input)
    return
  }
  if (isString(input)) {
    yield '"'
    for (let start = 0; start < input.length; start += 16 * 1024)
      yield JSON.stringify(input.slice(start, start + 16 * 1024)).slice(1, -1)
    yield '"'
  } else if (input === null || is(input, "Boolean") || (is(input, "Number") && Number.isFinite(input))) {
    yield JSON.stringify(input)
  } else if (Array.isArray(input)) {
    yield "["
    for (let index = 0; index < input.length; index++) {
      if (index) yield ","
      yield* pieces(input[index] ?? null)
    }
    yield "]"
  } else if (isJsonObject(input)) {
    yield "{"
    let comma = false
    for (const [key, item] of Object.entries(input)) {
      if (item === undefined) continue
      if (comma) yield ","
      comma = true
      yield JSON.stringify(key) + ":"
      yield* pieces(item)
    }
    yield "}"
  } else throw new Error("History holds a value JSON can't carry")
}

/**
 * About how many characters of strings and keys a value may hold to be framed whole (`wholeRoom`). A streaming
 * conversation's 52 KB newest page made 640 KB of garbage a read framed piece by piece, a string and a step for each
 * value; framed whole it makes the page.
 */
const WHOLE_CHARS = 64 * 1024

/**
 * The room `room` leaves once `input` is framed, or -1 when it's past it or isn't a value the walk in `pieces` frames
 * as `JSON.stringify` does: only primitive finite numbers, booleans, null, primitive strings, and arrays and objects of
 * them. Anything else, a boxed value or one without a JSON form, is left to that walk, which says so.
 */
function wholeRoom(input: JsonValue | undefined, room: number): number {
  if (room < 0) return -1
  if (input === null || input === true || input === false) return room - 5
  if (Array.isArray(input)) {
    let left = room - 2
    for (let index = 0; index < input.length && left >= 0; index++) left = wholeRoom(input[index] ?? null, left - 1)
    return left
  }
  const tag = Object.prototype.toString.call(input)
  if (tag === TAGS.String) return input === String(input) ? room - String(input).length - 2 : -1
  if (tag === TAGS.Number) return input === Number(input) && Number.isFinite(input) ? room - 24 : -1
  if (tag !== TAGS.Object || !isJsonObject(input) || "toJSON" in input) return -1
  let left = room - 2
  for (const key in input) {
    if (!Object.hasOwn(input, key)) return -1
    const item = input[key]
    if (item !== undefined) left = wholeRoom(item, left - key.length - 4)
    if (left < 0) return -1
  }
  return left
}

/** Each tag `is` asks after, made once: building it on each call was most of what a framing check allocated. */
const TAGS = { String: "[object String]", Number: "[object Number]", Boolean: "[object Boolean]", Object: "[object Object]" } as const

/** What a value is by its tag, as `base/json-values` tells it: a boxed string is a string. */
function is(value: JsonValue | undefined, tag: "String" | "Number" | "Boolean" | "Object"): boolean {
  return Object.prototype.toString.call(value) === TAGS[tag]
}

function isString(value: JsonValue | undefined): value is string {
  return is(value, "String")
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return value !== undefined && value !== null && !Array.isArray(value) && is(value, "Object")
}

export function* historyJsonChunks<Value>(value: Value, size: number): Generator<string> {
  let pending = ""
  for (const piece of pieces(HistoryJsonSchema.parse(value))) {
    pending += piece
    while (pending.length >= size) {
      yield pending.slice(0, size)
      pending = pending.slice(size)
    }
  }
  if (pending) yield pending
}

/** A passive reader needs standing and whether an idle Fin is waiting. Never carry its asks or reports. */
function peerStanding(state: ChildStateReading): ChildStateReading {
  switch (state.kind) {
    case "working": return { kind: state.kind }
    case "idle": return { kind: state.kind, waitingOn: state.waitingOn?.slice(0, 1) }
    case "blocked": return { kind: state.kind, on: state.on, question: "" }
    case "ended": return { kind: state.kind, outcome: state.outcome, unfinished: state.unfinished }
    case "queued": return { kind: state.kind, ahead: state.ahead, reason: state.reason }
    case "starting": return state
  }
}

export type FinGrant = (thread: string, session: string, conversation: string, harness: string, nativeId?: string) =>
  { generation: number; branch: boolean } | undefined

/** Preserve every same-device edge, even an incomplete one that prevents the receiver
 * confirming the set. An explicit null withdraws previously verified branch evidence. */
/**
 * A call as a background copy keeps it (`readingEntry`, `conversations/peer-reading-page.ts`): what names it, its state
 * and the images it made, which the copy shows in its place. Its input, output, effects and stream stay with the owner,
 * read when the conversation is opened. They were 84% of a busy Thread's newest page. Every other entry is its words.
 */
export function leanEntry(entry: Entry): Entry {
  if (entry.type !== "tool") return entry
  const { type, id, at, endedAt, name, title, toolKind, status, unfinished } = entry
  const images = entry.attachments?.filter((attachment) => attachment.source.kind === "file" && attachment.mimeType.startsWith("image/"))
  return { type, id, at, endedAt, name, title, toolKind, status, unfinished, contentOmitted: true, ...(images?.length && { attachments: images }) }
}

function peerHead(view: LiveSnapshot, grant?: FinGrant) {
  const { session, sessionId, threadId, epoch, revision, nativeAgents } = view
  const agents = nativeAgents?.agents.filter(agent => agent.bindingId === CHILDREN_BINDING).map(agent => {
    const { bindingId, provider, title, startedAt, observedAt, settledAt, since, child } = agent
    const verified = grant && child?.session && child.conversation && !child.place
      ? grant(child.thread, child.session, child.conversation, provider, child.nativeId) ?? null : undefined
    return { bindingId, provider, title, startedAt, observedAt, settledAt, since, verified, child: child && {
      thread: child.thread, session: child.session, conversation: child.conversation, nativeId: child.nativeId,
      place: child.place, name: child.name, state: child.state && peerStanding(child.state),
    } }
  })
  return { session: { id: session.id, harness: session.harness, nativeId: session.nativeId },
    sessionId, threadId, epoch, revision, nativeAgents: nativeAgents && { limited: nativeAgents.limited, agents } }
}

export const HISTORY_READ_EXPIRED = "This history read expired. Open the conversation again to refresh it."

/** Only a new request can capture a value. Parts address that same answer. */
export type HistoryRequest = Exclude<LiveHistoryRead, { kind: "part" }>
/** What a history read answers: a snapshot, a page, an entry whole, or the record an entry was read from. */
export type HistoryValue = LiveHistorySnapshot | LiveHistoryPage | Entry | EntryOriginal | PromptIndex | PromptWords

interface HistoryRecord {
  id: string
  value: HistoryValue
  stride: number
  reader: Generator<string>
  next: IteratorResult<string>
  offset: number
  /** Rereading a part moves the cursor without reopening a completed record. */
  completed?: number
  recent: Map<number, LiveHistoryChunk>
  /** Offsets in recent that a speculative request passed before their own requests arrived. */
  skipped?: Set<number>
  used: number
}

/**
 * What reads answered, each framed as it's asked (`historyJsonChunks`) from the value it pinned: a window reads a
 * large answer part by part, and a part asked again comes from the same value, never a newer one.
 */
export class HistoryRecords {
  readonly #records = new Map<string, HistoryRecord>()
  // A passive reader asks in order, never speculatively. Only the bounded, already serialized
  // remainder can outlive a call. A lost reply cannot pin a generator or its source snapshot.
  readonly #pages = new Map<string, { id: string; parts: LiveHistoryChunk[]; used: number; via?: string }>()
  #opening = 0

  holds(id: string, key: string): boolean {
    return this.#records.get(key)?.id === id || this.#pages.get(key)?.id === id
  }

  /** Reserve before awaiting a journal or native page. Parts already admitted always get through. */
  async read(id: string, input: LiveHistoryRead, remote: boolean, load: (request: HistoryRequest) => Promise<HistoryValue>, grant?: FinGrant): Promise<{ frame: LiveHistoryChunk; value?: HistoryValue }> {
    this.prune()
    if (input.kind === "part") return { frame: this.part(id, input.record, input.offset, input.via) }
    const passive = input.kind === "snapshot" || input.kind === "earlier" ? input.passive : undefined
    const limit = remote || passive ? MAX_ACTIVE_READS - LOCAL_READS : MAX_ACTIVE_READS
    const active = this.#opening + [...this.#records.values()].filter(record => record.completed === undefined).length
    if (active >= limit) throw new Error("Other history reads are still finishing. Try this read again shortly.")
    // Completed passive frames can use spare capacity only. They never displace an active window.
    while (this.#pages.size + active >= MAX_ACTIVE_READS) this.#pages.delete(this.#pages.keys().next().value!)
    this.#opening++
    try {
      const value = await load(input)
      const wide = input.kind === "snapshot" && input.wide
      if (!passive) return { frame: this.open(id, value, wide), value }
      const stride = wide && passive === "peer" ? SNAPSHOT_CHUNK_CHARS : LIVE_HISTORY_CHUNK_CHARS
      // The window's requests and controls can outweigh its entire display budget. Project
      // after publication filtering and keep the original capture for cursors and output proof.
      const page = passive === "peer" && value && "blocks" in value && value.history ? value : undefined
      const head = page && "session" in page ? peerHead(page, grant) : undefined
      // A copy that asks for its calls as it keeps them is sent them so, unless it asks for the files they wrote too.
      const lean = (input.kind === "snapshot" || input.kind === "earlier") && input.lean && !(input.kind === "snapshot" && input.outputs)
      const entries = (list: Entry[]) => lean ? list.map(leanEntry) : list
      const body = page ? { ...head, blocks: entries(page.blocks), base: page.base && { entries: entries(page.base.entries), start: page.base.start },
        history: page.history && { token: page.history.token, before: page.history.before,
          blockStart: page.history.blockStart, blockEnd: page.history.blockEnd } } : value
      const via = "via" in input ? input.via : undefined
      const frame = this.#page(id, historyJsonChunks(body, stride), passive, via)
      if (frame) return { frame, value }
      // A single giant entry may still exceed the limit. A separate complete roster can
      // stand on its own, never as an empty transcript or a partial set of identities.
      if (head?.nativeAgents?.limited === false) {
        const roster = this.#page(id, historyJsonChunks({ ...head, rosterOnly: true }, stride), passive, via)
        if (roster) return { frame: roster }
      }
      return { frame: { record: crypto.randomUUID(), offset: 0, data: "", total: 0, next: null } }
    } finally {
      this.#opening--
    }
  }

  #page(id: string, chunks: Generator<string>, kind: "peer" | "project", via?: FinPath): LiveHistoryChunk | undefined {
    const record = crypto.randomUUID()
    const limit = kind === "peer" ? PEER_PAGE_FRAMES : PROJECT_PAGE_FRAMES
    const parts: LiveHistoryChunk[] = []
    let bytes = 0
    let offset = 0
    let last: LiveHistoryChunk | undefined
    for (const data of chunks) {
      // A single frame always fits, even at three UTF-8 bytes per code unit.
      if (kind === "peer" && last) {
        if (!bytes) bytes = new TextEncoder().encode(last.data).byteLength
        bytes += new TextEncoder().encode(data).byteLength
      }
      if (parts.length === limit || bytes > PEER_PAGE_BYTES) return
      last = { record, offset, data, next: offset + data.length }
      parts.push(last)
      offset += data.length
    }
    if (!last) throw new Error("Missing history frame.")
    last.next = null
    last.total = offset
    const first = parts.shift()!
    if (parts.length) {
      this.#pages.set(record, { id, parts, used: Date.now(), via: JSON.stringify(via) })
      this.prune()
    }
    return first
  }

  /** A read's answer for conversation `id`, held: its first part. */
  open(id: string, value: HistoryValue, wide = false): LiveHistoryChunk {
    const key = crypto.randomUUID()
    const stride = wide ? SNAPSHOT_CHUNK_CHARS : LIVE_HISTORY_CHUNK_CHARS
    const reader = historyJsonChunks(value, stride)
    const held: HistoryRecord = { id, value, stride, reader, next: reader.next(), offset: 0, recent: new Map(), used: Date.now() }
    const first = this.#part(key, held, 0)
    this.#records.set(key, held)
    this.prune()
    return first
  }

  /** The part at `offset` of answer `key`, which conversation `id` was read for. */
  part(id: string, key: string, offset: number, via?: FinPath): LiveHistoryChunk {
    const page = this.#pages.get(key)
    if (page?.id === id && page.via === JSON.stringify(via)) {
      const frame = page.parts[0]
      if (frame?.offset !== offset) throw new Error("Invalid history read position")
      page.parts.shift()
      this.#pages.delete(key)
      if (page.parts.length) this.#pages.set(key, { ...page, used: Date.now() })
      return frame
    }
    const record = this.#records.get(key)
    if (!record || record.id !== id) throw new Error(HISTORY_READ_EXPIRED)
    return this.#part(key, record, offset)
  }

  released(id: string): void {
    for (const [key, page] of this.#pages) if (page.id === id) this.#pages.delete(key)
    for (const [key, record] of this.#records) if (record.id === id) this.#records.delete(key)
  }

  private prune(): void {
    const now = Date.now()
    for (const [key, page] of this.#pages) if (now - page.used > IDLE_MS) this.#pages.delete(key)
    while (this.#pages.size > MAX_RECORDS) this.#pages.delete(this.#pages.keys().next().value!)
    for (const [key, value] of this.#records) if (now - value.used > IDLE_MS) this.#records.delete(key)
    const completed = [...this.#records].filter(([, value]) => value.completed !== undefined).sort((a, b) => a[1].used - b[1].used)
    // The newest answer always stays. Reaching the end out of order can leave earlier
    // requests in transit. Give those priority over replays within the remaining budget.
    const newest = completed.pop()
    if (!newest) return
    completed.sort((a, b) => Number(!!a[1].skipped?.size) - Number(!!b[1].skipped?.size))
    completed.push(newest)
    let bytes = 0
    for (const [index, [key, record]] of completed.reverse().entries()) {
      const weight = record.completed! * 2
      if (index > 0 && (index >= MAX_RECORDS || bytes + weight > 32 * 1024 * 1024)) this.#records.delete(key)
      else bytes += weight
    }
  }

  #part(key: string, record: HistoryRecord, offset: number): LiveHistoryChunk {
    if (offset % record.stride !== 0)
      throw new Error("Invalid history read position")
    record.used = Date.now()
    const cached = record.recent.get(offset)
    if (cached) {
      record.skipped?.delete(offset)
      return cached
    }
    // A window asks for the next parts before the last arrives (`HISTORY_PARTS_IN_FLIGHT`): one ahead of this read's
    // place moves the place there, keeping each part it passes for the ask that's on its way.
    while (offset > record.offset && !record.next.done) {
      if (record.completed === undefined) (record.skipped ??= new Set()).add(record.offset)
      this.#take(key, record)
    }
    // Past the end: the answer was shorter than the window guessed. It reads this empty last part and drops it.
    if (record.next.done && offset >= record.offset) return { record: key, offset, data: "", total: record.offset, next: null }
    if (offset !== record.offset) {
      // Re-read from the pinned answer. The completion and weight of the original stand.
      record.reader = historyJsonChunks(record.value, record.stride)
      record.next = record.reader.next()
      record.offset = 0
      while (record.offset < offset && !record.next.done) {
        record.offset += record.next.value.length
        record.next = record.reader.next()
      }
    }
    if (record.next.done || record.offset !== offset) throw new Error("Invalid history read position")
    return this.#take(key, record)
  }

  /** The part at this read's place, kept for an ask on its way, and the place moved past it. */
  #take(key: string, record: HistoryRecord): LiveHistoryChunk {
    if (record.next.done) throw new Error("Invalid history read position")
    const offset = record.offset
    const data = record.next.value
    record.offset += data.length
    try { record.next = record.reader.next() }
    catch (error) {
      // A failed serializer cannot produce any more parts.
      this.#records.delete(key)
      throw error
    }
    if (record.next.done) record.completed = record.offset
    // A short next part is the last. Say so now to spare the reader calls past the end.
    const total = record.next.done ? record.offset
      : record.next.value.length < record.stride ? record.offset + record.next.value.length : undefined
    const chunk: LiveHistoryChunk = { record: key, offset, data, total,
      next: record.next.done ? null : record.offset, ahead: true }
    record.recent.set(offset, chunk)
    if (record.recent.size > HISTORY_PARTS_IN_FLIGHT + 2) {
      const oldest = record.recent.keys().next().value!
      record.recent.delete(oldest)
      record.skipped?.delete(oldest)
    }
    return chunk
  }
}
