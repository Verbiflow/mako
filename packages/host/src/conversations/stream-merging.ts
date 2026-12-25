import { isReplyEntry, type Entry } from "@mako/sessions/entries"
import { streamDifferences } from "@mako/sessions/harnesses"
import type { ThreadPage } from "@mako/sessions"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { mergeStreamSteps, recordSpanSteps, type StreamMerge } from "@mako/sessions/stream-merge"
import { atOnce, type Steps } from "@mako/sessions/slices"
import { readInlinedPreview, retainedPreview, toolImages } from "./tool-images.js"

export const IMAGE_ROWS = 512
// Each merge gets its own reference. Reusing or paging the entries leaves these coordinates intact. One is kept for
// every merged call that streamed attachments, two numbers each: they are how a reader that reads no file here gets
// the record's bytes back (`inlinedPreview`), whatever the history's age.
// Coordinates only locate the matching journal row. They never authorize serving a file.
const attachmentRows = new WeakMap<ThreadPage["ref"], Map<number, number>>()

export function coveredAttachments(base: ThreadPage): ReadonlyMap<number, number> | undefined {
  return attachmentRows.get(base.ref)
}

/** The live row that holds image `path` of a merged call in `base`, for a reader that drew it from a batch and never paged it. */
export function retainedRow(base: ThreadPage, path: string): number | undefined {
  for (const [index, row] of attachmentRows.get(base.ref) ?? []) {
    const entry = base.entries[index - base.start]
    if (entry) for (const image of toolImages(entry)) if (image.path === path) return row
  }
}

/**
 * Whether `entries` of a page of history `ref`, the first at index `start` (a page's own, or a page patch's, `from`),
 * hold an image the merge took from a live row (`retainedPreview`): this computer's file, which the person's devices
 * read and a reader that reads no file here is given inline, so no one copy of them suits both.
 */
export function holdsRetainedImage(ref: ThreadPage["ref"], entries: readonly Entry[], start: number): boolean {
  for (const [index] of attachmentRows.get(ref) ?? []) {
    const entry = entries[index - start]
    if (entry && !toolImages(entry).next().done) return true
  }
  return false
}

/**
 * `base` for a whole snapshot read by a reader that reads no file of this computer (a shared page's viewer, a
 * machine): each image the merge took from a live row back inline, as the record holds it. `at` reads a live row. Each
 * file is read off the loop, one at a time, so the loop is never held for all of them and no more than one file's bytes
 * are read but not yet given back.
 */
export async function readInlinedBase(base: ThreadPage, at: (row: number) => Entry | undefined): Promise<ThreadPage> {
  let entries: Entry[] | undefined
  for (const [index, row] of attachmentRows.get(base.ref) ?? []) {
    const entry = base.entries[index - base.start]
    const inlined = entry && await readInlinedPreview(entry, at(row))
    if (!inlined || inlined === entry) continue
    entries ??= [...base.entries]
    entries[index - base.start] = inlined
  }
  return entries ? { ...base, entries } : base
}

interface MergedBase {
  base: ThreadPage
  /** The merge of the base's live part with the blocks it covers; absent when they weren't merged. */
  merge?: StreamMerge
  /** Where the live blocks begin in the merged base: `liveStart`, moved past what `inherited` added before it. */
  liveStart?: number
  /** How many entries `inherited` added before the live start. */
  supplied?: number
}

interface MergeOptions {
  /** A native fork's inherited turns, as its parent shows them (below). */
  inherited?: readonly Entry[]
  /** The requests whose turns were cut off (`cutOffRequests`): what they streamed and the record lacks stays, where the harness declares it. */
  cutOff?: ReadonlySet<string>
}

/** The requests whose turns ended without their record keeping all they streamed: stopped, failed, or lost with the process, as Mako's log has them. */
export function cutOffRequests(requests: readonly Pick<LiveRequest, "id" | "status">[]): Set<string> {
  return new Set(requests.flatMap((request) => request.status === "interrupted" || request.status === "failed" || request.status === "uncertain" ? [request.id] : []))
}

/**
 * `base` with the part that holds the conversation's first `covered` live
 * blocks, from `liveStart` on, merged with them (`mergeStream`): the
 * record's entries, naming the stream frames they came from beside their
 * own bytes, and what the stream alone says, as `base`'s harness declares.
 * Every reading of a base goes through it, read again from its session or
 * kept by the journal, so the history Mako shows is one merge whichever
 * read it. A base whose live start isn't known, or lies before the page,
 * stays as its record says. `total` stays the record's count: it is only
 * compared with another reading of the same record.
 *
 * `inherited` is, for a native fork, the history it went on from as its
 * parent shows it (`forkHistory`). The fork's record holds those turns as
 * its harness copied them, so they merge with it the way the parent's
 * record merged with the parent's stream: the record's entries stand, and
 * the parent's setup notices and Mako's words for its prompts come back.
 * Then `base` must be a reading of the record, whole, with `liveStart`
 * counted in it; the result says where the live part begins once the
 * inherited turns have what the parent's stream supplied. Their
 * differences were the parent's, reported when its own turns landed.
 */
export function mergedBase(base: ThreadPage, blocks: readonly Entry[], covered: number, liveStart: number | undefined, options: MergeOptions = {}): MergedBase {
  return atOnce(mergedBaseSteps(base, blocks, covered, liveStart, options))
}

/** `mergedBase` as `Steps`, for a caller that merges a slice at a time (`inSlices`); its inputs mustn't change meanwhile. */
export function* mergedBaseSteps(base: ThreadPage, blocks: readonly Entry[], covered: number, liveStart: number | undefined, options: MergeOptions = {}): Steps<MergedBase> {
  const { cutOff, inherited } = options
  let entries = base.entries
  let start = liveStart
  let supplied: number | undefined
  if (inherited?.length && liveStart !== undefined && base.start === 0 && !base.hasEarlier) {
    const prefix = Math.min(liveStart, entries.length)
    // A parent's history brought into its fork carries the parent's places, which name blocks of another reading: it
    // is all before the live part, which keeps no stamp (below).
    const merge = yield* mergeStreamSteps(entries.slice(0, prefix), inherited, streamDifferences(base.ref.harness))
    if (!merge.unaligned) {
      supplied = merge.entries.length - prefix
      entries = [...merge.entries, ...entries.slice(prefix)]
      start = liveStart + supplied
    }
  }
  const at = { ...supplied !== undefined && { liveStart: start, supplied } }
  if (covered <= 0 || start === undefined) {
    // No block is covered: a place an earlier merge gave names none.
    entries = yield* unplacedSteps(entries, entries.length)
    return { base: entries === base.entries ? base : { ...base, entries }, ...at }
  }
  // A page beginning after the live part does is all of it, and the end of what the blocks hold: it is stamped as the
  // whole would be, so its items keep their names when the pages before it are read in.
  const suffix = start < base.start
  const from = suffix ? 0 : Math.min(start - base.start, entries.length)
  const rows = new Map<number, number>()
  // Each entry the merge places is stamped with its live place (`Entry.block`, `MergedEntry`): every desk names the
  // record's copy of an item as it named the live item, whatever it holds of the blocks. One stamped so already, by
  // the merge before, is kept as it is; what the merge places nowhere, and what is before the live part, has no stamp.
  // Each image the stream retained as a file stands in for the record's copy of the same bytes, once, here: every
  // reading of the base, a batch's, a page's, this computer's windows' and the person's other devices', holds one
  // source for it, and memory holds no base64 the journal has as a file.
  // The live call each covered call id was, for a call of the record's the merge left unpaired (a later page pairs
  // nothing before what it holds that differs): its image is the same call's, whose bytes `retainedPreview` checks, so
  // it's taken from the file however the merge paired the call, and the whole and its pages hold one source for it.
  let calls: Map<string, number> | undefined
  const callRow = (id: string) => {
    if (!calls) {
      calls = new Map()
      for (let at = 0; at < covered; at++) {
        const block = blocks[at]!
        if (block.type === "tool" && block.attachments?.length && !calls.has(block.id)) calls.set(block.id, at)
      }
    }
    return calls.get(id)
  }
  const merge = yield* mergeStreamSteps(entries.slice(from), blocks.slice(0, covered), streamDifferences(base.ref.harness), cutOff,
    (merged, index, { row, place, reply }) => {
      const block = row === undefined ? undefined : blocks[row]!
      let entry = merged
      const imageRow = row ?? (entry.type === "tool" && entry.attachments?.length ? callRow(entry.id) : undefined)
      const imageBlock = imageRow === undefined ? undefined : blocks[imageRow]!
      if (entry.type === "tool" && imageBlock?.type === "tool" && imageBlock.attachments?.length) {
        rows.set(base.start + from + index, imageRow!)
        entry = retainedPreview(entry, imageBlock, base.ref.path)
      }
      if (place === undefined && reply === undefined) return unplaced(entry)
      // A call is named by its live id too, where the record's differs.
      const liveId = entry.type === "tool" && block?.type === "tool" && block.id !== entry.id ? block.id : undefined
      if (entry.block === place && replyOf(entry) === reply && (entry.type !== "tool" || entry.liveId === liveId)) return entry
      const next = { ...unplaced(entry) }
      if (place !== undefined) next.block = place
      if (reply !== undefined && isReplyEntry(next)) next.reply = reply
      if (next.type === "tool" && liveId !== undefined) next.liveId = liveId
      return next
    }, suffix)
  const earlier = from ? yield* unplacedSteps(entries, from) : entries
  const ref = rows.size ? { ...base.ref } : base.ref
  if (rows.size) attachmentRows.set(ref, rows)
  return {
    base: { ...base, ref, entries: from ? [...earlier.slice(0, from), ...merge.entries] : merge.entries },
    merge,
    ...at,
  }
}

/**
 * Where a conversation's live blocks begin in `record` when it first covers
 * `blocks`, `base` being the history they continue. A base that is this
 * record's own reading ends there. One copied from another session (a
 * fork's parent, the history a seed carries) is that session's merged
 * history, longer than this record by what the parent's stream supplied, so
 * the record is aligned with it (`recordSpan`). Undefined when they can't
 * be aligned, and the record then stands alone.
 */
export function firstLiveStart(base: ThreadPage | null, record: ThreadPage, blocks: readonly Entry[]): number | undefined {
  return atOnce(firstLiveStartSteps(base, record, blocks))
}

/** `firstLiveStart` as `Steps`. */
export function* firstLiveStartSteps(base: ThreadPage | null, record: ThreadPage, blocks: readonly Entry[]): Steps<number | undefined> {
  if (!base) return 0
  if (base.ref.harness === record.ref.harness && base.ref.nativeId === record.ref.nativeId) return base.start + base.entries.length
  const from = base.start - record.start
  if (from < 0) return undefined
  const span = yield* recordSpanSteps(record.entries.slice(from), base.entries, blocks)
  return span === undefined ? undefined : base.start + span
}

/** How many entries a pass over a base goes through between two stops. */
const ENTRIES_PER_STEP = 256

/** The live place that names the reply `entry` opens, where an earlier merge stamped one (`Entry.reply`). */
function replyOf(entry: Entry): number | undefined {
  return isReplyEntry(entry) ? entry.reply : undefined
}

/** `entry` without a place an earlier merge stamped it with (`Entry.block`, a reply's `reply`, and a call's `liveId`). */
function unplaced(entry: Entry): Entry {
  if (entry.block === undefined && replyOf(entry) === undefined && !(entry.type === "tool" && entry.liveId !== undefined)) return entry
  const rest = { ...entry }
  delete rest.block
  if (isReplyEntry(rest)) delete rest.reply
  if (rest.type === "tool") delete rest.liveId
  return rest
}

/** `entries` with none of the first `end` stamped, a slice at a time; the same array when none was. */
function* unplacedSteps(entries: Entry[], end: number): Steps<Entry[]> {
  let out: Entry[] | undefined
  for (let index = 0; index < end; index++) {
    if (index % ENTRIES_PER_STEP === ENTRIES_PER_STEP - 1) yield
    const entry = entries[index]!
    const kept = unplaced(entry)
    if (kept === entry) continue
    out ??= [...entries]
    out[index] = kept
  }
  return out ?? entries
}
