import type { Entry } from "@mako/sessions/entries"
import { streamDifferences } from "@mako/sessions/harnesses"
import type { ThreadPage } from "@mako/sessions"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { mergeStreamSteps, recordSpanSteps, type StreamMerge } from "@mako/sessions/stream-merge"
import { atOnce, type Steps } from "@mako/sessions/slices"
import { inlinedPreview, retainedPreview, toolImages } from "./tool-images.js"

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
 * `base` as a reader that reads no file of this computer is shown it (a shared page's viewer, a machine): each image
 * the merge took from a live row (`retainedPreview`) back inline, as the record holds it. `at` reads a live row.
 */
export function inlinedBase(base: ThreadPage, at: (row: number) => Entry | undefined): ThreadPage {
  const rows = attachmentRows.get(base.ref)
  if (!rows) return base
  let entries: Entry[] | undefined
  for (const [index, row] of rows) {
    const entry = base.entries[index - base.start]
    const inlined = entry && inlinedPreview(entry, at(row))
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
  const { cutOff } = options
  // Each merge stamps what it pairs anew: a stamp a base kept from an earlier merge, or a parent's history brought into
  // its fork, names a block of another reading.
  const inherited = options.inherited && (unstamped(options.inherited) ?? options.inherited)
  let entries = unstamped(base.entries) ?? base.entries
  let start = liveStart
  let supplied: number | undefined
  if (inherited?.length && liveStart !== undefined && base.start === 0 && !base.hasEarlier) {
    const prefix = Math.min(liveStart, entries.length)
    const merge = yield* mergeStreamSteps(entries.slice(0, prefix), inherited, streamDifferences(base.ref.harness))
    if (!merge.unaligned) {
      supplied = merge.entries.length - prefix
      entries = [...merge.entries, ...entries.slice(prefix)]
      start = liveStart + supplied
    }
  }
  const at = { ...supplied !== undefined && { liveStart: start, supplied } }
  if (covered <= 0 || start === undefined || start < base.start)
    return { base: entries === base.entries ? base : { ...base, entries }, ...at }
  const from = Math.min(start - base.start, entries.length)
  const rows = new Map<number, number>()
  // Each entry paired with a live block, or taken from one, is stamped with that block's place (`Entry.block`): every
  // desk names the record's copy of an item as it named the live item, whatever it holds of the blocks. Each image the
  // stream retained as a file stands in for the record's copy of the same bytes, once, here: every reading of the
  // base, a batch's, a page's, this computer's windows' and the person's other devices', holds one source for it, and
  // memory holds no base64 the journal has as a file.
  const merge = yield* mergeStreamSteps(entries.slice(from), blocks.slice(0, covered), streamDifferences(base.ref.harness), cutOff,
    (entry, index, row) => {
      const block = blocks[row]!
      let kept = entry
      if (entry.type === "tool" && block.type === "tool" && block.attachments?.length) {
        rows.set(base.start + from + index, row)
        kept = retainedPreview(entry, block)
      }
      return kept.block === row ? kept : { ...kept, block: row }
    })
  const ref = rows.size ? { ...base.ref } : base.ref
  if (rows.size) attachmentRows.set(ref, rows)
  return {
    base: { ...base, ref, entries: from ? [...entries.slice(0, from), ...merge.entries] : merge.entries },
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

/** `entries` without the stamps an earlier merge gave them (`Entry.block`), each one that had one a new object; undefined when none had. */
function unstamped(entries: readonly Entry[]): Entry[] | undefined {
  let out: Entry[] | undefined
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!
    if (entry.block === undefined) continue
    const rest = { ...entry }
    delete rest.block
    out ??= [...entries]
    out[index] = rest
  }
  return out
}
