import { z } from "zod"
import type { ThreadPage } from "@mako/sessions"
import type { LiveSnapshot } from "./live-conversations.js"
import { isReplyEntry, replyOpened, replyRole, type Entry } from "@mako/sessions/entries"

export const LiveHistoryCursorSchema = z.lazy(() => z.object({
  blocks: z.number().int().nonnegative(),
  base: z.number().int().nonnegative(),
}))
export type LiveHistoryCursor = z.infer<typeof LiveHistoryCursorSchema>

const LiveHistoryAddressSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("live"), index: z.number().int().nonnegative() }),
  /** A saved entry of the capture's native base, by its id. */
  z.object({ kind: z.literal("base"), id: z.string() }),
]))
export type LiveHistoryAddress = z.infer<typeof LiveHistoryAddressSchema>
export type PromptPlace = z.infer<typeof PromptPlaceSchema>

/** Where a prompt lies (`PromptPlace`): a journal block by index, or a native history entry by position and id. */
export const PromptPlaceSchema = z.lazy(() => z.discriminatedUnion("side", [
  z.object({ side: z.literal("live"), index: z.number().int().nonnegative() }),
  z.object({ side: z.literal("base"), index: z.number().int().nonnegative(), id: z.string().max(512).optional() }),
]))

// A path starts at a listed Session and ends at the journal being read. Bound both
// the work of rechecking every part and the size of one saved route.
export const FIN_PATH_LIMIT = 8
export const FinPath = z.lazy(() => z.array(z.object({
  thread: z.uuid(), session: z.uuid(), conversation: z.string().min(1).max(512),
  harness: z.string().min(1).max(128), nativeId: z.string().min(1).max(512).optional(), generation: z.int().nonnegative(),
})).min(2).max(FIN_PATH_LIMIT))
export type FinPath = z.infer<typeof FinPath>
// A passive reader only accepts one bounded page. Older owners ignore this hint, so the
// reader always enforces its own limit too.
const PassivePage = z.enum(["peer", "project"])
export const PEER_PAGE_FRAMES = 8
export const PEER_PAGE_BYTES = 2 * 1024 * 1024
export const PROJECT_PAGE_FRAMES = 4

/**
 * A background copy's page asked with its calls as the copy keeps them, by name, state and the images they made
 * (`leanEntry`). An older owner ignores it and sends them whole, which the copy reduces itself.
 */
const LeanPage = z.literal(true)

/**
 * Why a window reads a conversation's newest page again, logged by its host and the owner (`docs/tracing.md`). Any
 * short slug, so an owner older or newer than the window takes what it doesn't know; an older one ignores it.
 */
const ReadCause = z.string().regex(/^[a-z][a-z-]{0,31}$/)

/** An answer asked for packed against `base`, the reader's last newest page (`transport/history-packing.ts`). */
export const HistoryPackSchema = z.lazy(() => z.object({
  zstd: z.literal(1),
  base: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}))
export type HistoryPack = z.infer<typeof HistoryPackSchema>

export const LiveHistoryReadSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("snapshot"), wide: z.literal(true).optional(), passive: PassivePage.optional(), via: FinPath.optional(),
    // A selection in this window may use the desktop's watched view. Removed before forwarding.
    opening: z.literal(true).optional(),
    // The reader may acknowledge two recently saved shows from this owner. Neither digest grants a read.
    outputs: z.union([z.literal(true), z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(2)]).optional(),
    // Only an authenticated direct passive head can certify the live prefix of a prior view.
    prefix: z.union([z.literal(true), z.uuid()]).optional(),
    from: LiveHistoryCursorSchema.optional(), epoch: z.string().optional(),
    ifCurrent: z.object({ token: z.string().uuid(), revision: z.number().int().nonnegative() }).optional(),
    pack: HistoryPackSchema.optional(), lean: LeanPage.optional(), why: ReadCause.optional() }),
  z.object({ kind: z.literal("earlier"), passive: PassivePage.optional(), via: FinPath.optional(), token: z.string().uuid(), before: LiveHistoryCursorSchema,
    lean: LeanPage.optional() }),
  z.object({ kind: z.literal("range"), token: z.string().uuid(), from: LiveHistoryCursorSchema, to: LiveHistoryCursorSchema }),
  z.object({ kind: z.literal("detail"), token: z.string().uuid(), at: LiveHistoryAddressSchema }),
  /** The bytes an entry of the view was read from (`EntryOriginal`): its record's, and the stream lines it names. */
  z.object({ kind: z.literal("original"), token: z.string().uuid(), at: LiveHistoryAddressSchema }),
  z.object({ kind: z.literal("part"), via: FinPath.optional(), record: z.string().uuid(), offset: z.number().int().nonnegative(),
    pack: HistoryPackSchema.optional() }),
  /** Every prompt of the view's history before `before` (`PromptIndex`, `contracts/prompt-index.ts`). */
  z.object({ kind: z.literal("prompts"), token: z.string().uuid(), before: LiveHistoryCursorSchema.optional() }),
  /** One prompt's whole words (`PromptWords`), wherever in the view's history it lies, loaded or not. */
  z.object({ kind: z.literal("prompt"), token: z.string().uuid(), at: PromptPlaceSchema }),
]))
export type LiveHistoryRead = z.infer<typeof LiveHistoryReadSchema>
export type LiveHistorySnapshot = LiveSnapshot | { kind: "unchanged"; token: string; revision: number; epoch: string } | null

/** One immutable view of retained history. These coordinates are absolute;
 * renderer arrays are windows, never journal indexes. */
export interface LiveHistoryWindow {
  token: string
  /** Old hosts page earlier history but cannot reload arbitrary released turns. */
  ranges?: true
  blockStart: number
  blockEnd: number
  /** The turns that begin among the blocks from where the base covers them to `blockStart`. This build's desk numbers
   * nothing by it (an item is named by its stamp, `Entry.block`); a desk from before does, so it is still counted. */
  turnStart: number
  /** Requests whose user turn is retained before `blockStart`, whether the
   * native base now shows it or its page is not loaded. They are on screen
   * even though no delivered block carries their id. */
  earlierRequests: string[]
  before: LiveHistoryCursor | null
  /**
   * Where the reply the block at `blockStart` draws in opened, when that is before it: a window beginning inside a
   * long reply names it by this, as a desk holding the reply from its start does (`replyOpened`). An older host sends
   * none, and its reader names the reply by its first block, as before.
   */
  replyOpened?: number
  /** The same of the base's first entry: the entry that opened its reply, as a desk names it (its id and place). */
  baseReplyOpened?: ReplyOpener
}

/**
 * `window` begun where `page` does, as when pages are put together: from its first block, with the turns and the
 * cursor before that, and inside the reply that one begins inside of, if any.
 */
export function begunAt(window: LiveHistoryWindow, page: Pick<LiveHistoryWindow, "blockStart" | "turnStart" | "before" | "replyOpened" | "baseReplyOpened">): LiveHistoryWindow {
  const { blockStart, turnStart, before, replyOpened, baseReplyOpened } = page
  const begun: LiveHistoryWindow = { ...window, blockStart, turnStart, before }
  delete begun.replyOpened
  delete begun.baseReplyOpened
  return { ...begun, ...replyOpened !== undefined && { replyOpened }, ...baseReplyOpened && { baseReplyOpened } }
}

/** The entry that opened a reply a page begins inside of: where it is, and what names it on a desk. */
export interface ReplyOpener {
  at: number
  id?: string
  block?: number
  reply?: number
}

/**
 * Where the reply the entry of `page` at `baseStart` draws in opened, when before it, and what names that reply
 * (`LiveHistoryWindow.baseReplyOpened`): read back no further than the page begins. A window holding a page from
 * `baseStart` reads it again from each later reading of the page that begins before it, where a merge may have named
 * the reply otherwise since.
 */
export function baseReplyOpened(page: Pick<ThreadPage, "entries" | "start">, baseStart: number): ReplyOpener | undefined {
  const { entries, start: origin } = page
  const entry = (index: number) => entries[index - origin]
  const at = baseStart > origin ? openedBefore(entry, baseStart, origin + entries.length,
    (index) => replyOpened(entry, index, origin)) : undefined
  const opener = at === undefined ? undefined : entries[at - origin]
  return opener && replyOpener(opener, at!)
}

/** What names the reply `entry`, at `at`, opens on a desk: its id and the live places it stands for. */
function replyOpener(entry: Entry, at: number): ReplyOpener {
  const reply = isReplyEntry(entry) ? entry.reply : undefined
  return { at, ...entry.id !== undefined && { id: entry.id }, ...entry.block !== undefined && { block: entry.block }, ...reply !== undefined && { reply } }
}

/** Where the reply the first entry from `start` that draws in opened (`opened`), when before `start`. */
export function openedBefore(at: (index: number) => Entry | undefined, start: number, end: number, opened: (index: number) => number | undefined): number | undefined {
  let first = start
  for (let entry = at(first); first < end && entry && replyRole(entry) === "passes"; entry = at(++first));
  if (first >= end) return undefined
  const found = opened(first)
  return found !== undefined && found < start ? found : undefined
}

/** Earlier pages carry content only, never a second copy of old controls. */
export interface LiveHistoryPage {
  blocks: Entry[]
  base: ThreadPage | null
  history: LiveHistoryWindow
}

/** Optional evidence on one personal desktop's newest page. An older owner ignores the request.
 * Whole writes already travel in the page. Only an explicit show can need separate bytes. */
export const PAGE_OUTPUT_BYTES = 16 * 1024
export const PageOutputMime = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"])
const PageOutputs = z.lazy(() => z.array(z.object({
  path: z.string().min(1).max(4096),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.int().positive().max(PAGE_OUTPUT_BYTES),
  kind: z.enum(["write", "show"]),
  mime: PageOutputMime.optional(),
  data: z.string().max(4 * Math.ceil(PAGE_OUTPUT_BYTES / 3)).optional(),
}).strict()).max(2))
export type PageOutput = z.infer<typeof PageOutputs>[number]

/** Even one giant native block/control value travels in bounded frames.
 * Parts belong to a captured record; fetching them never repeats an operation. */
export const LiveHistoryChunkSchema = z.lazy(() => z.object({
  record: z.string(),
  offset: z.number().int().nonnegative(),
  /** Known when the final part has been made, sometimes one part before it is sent. */
  total: z.number().int().nonnegative().optional(),
  data: z.string(),
  next: z.number().int().nonnegative().nullable(),
  /** This host serves parts ahead of the one last read (`HISTORY_PARTS_IN_FLIGHT`); one from before it rebuilt the answer for each. */
  ahead: z.literal(true).optional(),
  verifiedPath: z.literal(true).optional(),
  prefix: z.object({ token: z.uuid(), prior: z.uuid().optional() }).optional().catch(undefined),
  // Replaces prefix only on a single head frame. The new token is in that
  // page. Echo the old token and the exact number of entries displaced.
  shift: z.tuple([z.uuid(), z.int().positive()]).optional().catch(undefined),
  // Only alongside a verified prior prefix or shift. The two coordinates
  // bound the immutable resident base. Older hosts certify live blocks alone.
  resident: z.tuple([z.int().nonnegative(), z.int().nonnegative()]).optional().catch(undefined),
  outputs: PageOutputs.optional().catch(undefined),
}))
export type LiveHistoryChunk = z.infer<typeof LiveHistoryChunkSchema>

// A JSON-escaped frame is at most ~1.6 MiB, including pathological strings.
export const LIVE_HISTORY_CHUNK_CHARS = 256 * 1024
// The data is already serialized JSON. Its control characters are escaped, so quoting it for the wire
// takes at most three UTF-8 bytes per code unit, plus a possible split surrogate at each end.
// Keep the frame under 2 MiB and use this size only for readers that learn it from the first part.
export const SNAPSHOT_CHUNK_CHARS = 512 * 1024
/**
 * How many parts of one answer a window asks for at once. Asked one after another, a 3.6 MB answer was 15 round trips,
 * each a gateway's from a phone; the host makes them in order either way, keeping those it passes (`HistoryRecords`).
 */
export const HISTORY_PARTS_IN_FLIGHT = 4

/** What a read against a view the host let go says; a window reads the conversation again and retries against the new view. */
export const HISTORY_VIEW_EXPIRED = "This history view expired. Open the conversation again to refresh it."
/** A read against a view or a read the host let go, or against history the native session rewrote: reading again repairs it. */
export function isHistoryExpired(error: Error): boolean {
  return /history (?:view|read) expired|native history changed/.test(error.message)
}

/** Read one paged answer on either side of the desk bridge, checking the record and offsets before decoding it. */
export async function readHistoryParts<T>(input: LiveHistoryRead, read: (part: LiveHistoryRead) => Promise<LiveHistoryChunk>): Promise<T> {
  // An older owner ignores wide. Follow the part size it actually served for this record.
  let chunk = await read(input.kind === "snapshot" ? { ...input, wide: true } : input)
  const stride = chunk.data.length
  const record = chunk.record
  let offset = 0
  const pieces: string[] = []
  // The parts after the first are asked for `HISTORY_PARTS_IN_FLIGHT` at a time, each where a whole part ends, and
  // taken in order; an ask past the end gets an empty last part, and one still on its way when the end comes is dropped.
  const asked = new Map<number, Promise<LiveHistoryChunk>>()
  let ahead = 0
  const ask = () => {
    while (asked.size < HISTORY_PARTS_IN_FLIGHT && (chunk.total === undefined || ahead < chunk.total)) {
      const at = ahead
      const part = read({ kind: "part", record, offset: at })
      // An ask past the end may fail on a host from before it answered one; only a part this read takes can fail it.
      part.catch(() => {})
      asked.set(at, part)
      ahead += stride
    }
  }
  for (;;) {
    if (chunk.record !== record || chunk.offset !== offset || !chunk.data.length)
      throw new Error("The history response changed while it was loading. Try opening the conversation again.")
    pieces.push(chunk.data)
    offset += chunk.data.length
    if (chunk.next === null) {
      if (chunk.total !== offset) throw new Error("The history response ended before it was complete.")
      break
    }
    if (chunk.next !== offset) throw new Error("The history response skipped a part.")
    // A host from before it served parts ahead is read a part at a time, as it was.
    if (!chunk.ahead && !asked.size) {
      chunk = await read({ kind: "part", record, offset })
      continue
    }
    if (!ahead) ahead = offset
    ask()
    const next = asked.get(offset)
    asked.delete(offset)
    if (!next) throw new Error("The history response skipped a part.")
    chunk = await next
  }
  // SAFETY: same trusted producer/consumer boundary as createMakoBridge; the framing
  // above proves complete delivery, and JSON.parse rejects malformed content.
  return JSON.parse(pieces.join("")) as T
}

/** A host start as its epoch says it (`LiveConversations.epoch`): its generation on its data root, and that root's name. */
function startOf(epoch: string): { generation: number; root: string } | undefined {
  const said = /^g(\d+)\.([A-Za-z0-9_-]{8,16})\./.exec(epoch)
  return said ? { generation: Number(said[1]), root: said[2]! } : undefined
}

/**
 * Whether `said` is older than `held`, as one order: an older start of the host, whatever its revision, or an older
 * revision of the same start; a newer start always wins. Undefined where the order can't be established: either epoch
 * says no generation (a build before they did), or they're of two data roots (another device's, or a record lost).
 * One that names no start at all is read as the same start.
 */
export function olderLiveVersion(said: { epoch?: string; revision: number }, held: { epoch?: string; revision: number }): boolean | undefined {
  if (said.epoch === undefined || held.epoch === undefined || said.epoch === held.epoch) return said.revision < held.revision
  const [saidStart, heldStart] = [startOf(said.epoch), startOf(held.epoch)]
  if (!saidStart || !heldStart || saidStart.root !== heldStart.root || saidStart.generation === heldStart.generation) return undefined
  return saidStart.generation < heldStart.generation
}
