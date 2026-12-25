import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import type { SessionPublication } from "../threads/index.js"
import { publishedWork } from "./fin-window.js"
import type { LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import { HISTORY_VIEW_EXPIRED, type LiveHistoryAddress, type LiveHistoryRead, type LiveHistoryChunk, type LiveHistoryCursor } from "../contracts/live-history.js"
import { HISTORY_READ_EXPIRED, HistoryCursorError, PAGE_ITEMS, HistoryRecords, HistoryVersions, arrayBlocks, countedBefore, historyCapture, historyPage, historyRange, isPartial, type FinGrant, type HeldCounts, type HistoryBlocks, type HistoryRequest, type PageCounts, type HistoryValue } from "../contracts/history-pages.js"
import type { ColdJournal } from "./live-journal.js"
import { nativeHistoryRevision } from "./native-history.js"
import { coveredAttachments, cutOffRequests, IMAGE_ROWS, mergedBaseSteps } from "./stream-merging.js"
import { inSlices } from "@mako/sessions/slices"
import { ContentWeights } from "../contracts/residency.js"
import { isReplyEntry, type Entry } from "@mako/sessions/entries"
import { readOriginal, readStreamOriginal, type EntryOriginal } from "@mako/sessions/record-original"
import { GATEWAY_CLIENT, hostClient, personalDevice } from "../base/host-client.js"
import { historyReading, type HistorySource, type ProofMiss, type ViewLoss } from "./owner-history-log.js"
import { inlinedPreview, readsNoFile, retainedPreview, toolImages } from "./tool-images.js"
import { answerMedia, type ServedAnswer } from "../media/index.js"
import { writtenMaskVersion, type WrittenMask } from "../base/written-mask.js"
import { markPrefix, prefixGap, VIEWS_PER_CONVERSATION } from "./peer-history-prefix.js"
import { pagedOf, pagedWeight } from "./paged-entries.js"
import { PromptIndexes, type NativeEntry, type NativePage } from "./prompt-index.js"

const NATIVE_CHANGED = "The native history changed since this capture. Open the current conversation before loading earlier messages."
/** What views keep alive beyond what memory holds of their conversations anyway. */
const VIEW_BYTES = 128 * 1024 * 1024
/**
 * How often every view is weighed whole, for what weighing one at capture misses: views gone idle, and what an older
 * view keeps alive as its conversation moves on. Reads never weigh the views.
 */
const PRUNE_MS = 30_000
/** Views let go, remembered by token so a read naming one says why. */
const GONE_KEPT = 256
const IDLE_MS = 10 * 60_000
/** A conversation a window read this recently is on screen (`shown`), of the few read last. */
const SHOWN_MS = 10 * 60_000
/** How many conversations at most are on screen at once: a person reads a few side by side, not the rail's every row. */
const SHOWN_MOST = 4
/**
 * A capture a window reads from. `cold`: its blocks are read where the journal lies, a page at a time, under a read
 * transaction the view holds until it's let go (`ColdJournal`); `snapshot.blocks` is then empty.
 */
interface View {
  id: string
  snapshot: LiveSnapshot
  used: number
  shownAt?: number
  cold?: ColdJournal
  /** What it keeps alive beyond memory, as last weighed: at capture, or by the last weighing of every view. */
  bytes?: number
  mergedBytes?: number
  recheck?: ColdView["recheck"]
  prior?: string[]
  extended?: boolean
  prefix?: PrefixProof
  invalidated?: ProofMiss
  /** What its last page counted of the blocks before it, for the next page and the next revision's view to count on from. */
  counts?: HeldCounts
}

/**
 * Of a conversation's views only a background copy has read (no `shownAt`), as many as a window's, for the prefix it
 * proves across them (`peer-history-prefix.ts`). They're kept apart from a window's, so a copy's capture of each
 * revision never pushes out the view a window is reading, which it would then read again whole.
 */
const COPY_VIEWS = VIEWS_PER_CONVERSATION

/** How many of one conversation's views like `view`, a window's or only a copy's, are kept. */
function viewsKept(view: View): number {
  return view.shownAt === undefined ? COPY_VIEWS : VIEWS_PER_CONVERSATION
}

/** Which of `views` are a window's and which only a copy's, for counting each apart (`viewsKept`). */
function viewKind(view: View): string {
  return `${view.shownAt === undefined ? "copy" : "window"}:${view.id}`
}

// A journal mark can outlive its display view. Never pin the snapshot, its
// native history or a mask through this binding. A collected object cannot
// match a missing one. Only the owning reader can look up its tokens.
interface PrefixProof {
  storageOnly?: boolean
  mark: ReturnType<typeof markPrefix>
  token: string
  scope: string
  mask: WeakRef<object> | "unmasked"
  id: string
  epoch: LiveSnapshot["epoch"]
  threadId: LiveSnapshot["threadId"]
  sessionId: LiveSnapshot["sessionId"]
  harness: LiveSnapshot["session"]["harness"]
  nativeId: LiveSnapshot["session"]["nativeId"]
  base: WeakRef<object> | null
  entries?: WeakRef<object>
  ref?: WeakRef<object>
  start?: number
  length?: number
  supplied?: number
  extended?: boolean
  baseSource?: WeakRef<object>
  baseCoveredBlocks?: number
  baseLiveStart?: number
}

function sameMask(proof: PrefixProof, mask: WrittenMask): boolean {
  return (proof.mask === "unmasked" ? proof.mask : proof.mask.deref()) === mask
}

function sameBase(proof: PrefixProof, snapshot: LiveSnapshot): boolean {
  return (proof.base ? !!snapshot.base && proof.base.deref() === snapshot.base : snapshot.base === null) &&
    (proof.baseSource ? !!snapshot.baseSource && proof.baseSource.deref() === snapshot.baseSource : snapshot.baseSource === undefined) &&
    proof.baseCoveredBlocks === snapshot.baseCoveredBlocks && proof.baseLiveStart === snapshot.baseLiveStart &&
    proof.supplied === snapshot.baseSupplied && proof.start === snapshot.base?.start && proof.length === snapshot.base?.entries.length &&
    proof.entries?.deref() === snapshot.base?.entries && proof.ref?.deref() === snapshot.base?.ref
}

// Storage equivalence only keeps a candidate. The fresh head still has
// to prove the full span, scope, identity, mask, lifetime and displacement.
function pagingGap(proof: PrefixProof, snapshot: LiveSnapshot): ProofMiss | undefined {
  if (!sameBase(proof, snapshot)) return "base"
  const reason = prefixGap(snapshot, proof.mark, proof.mark.start)
  if (!reason) proof.storageOnly = true
  return reason
}

interface LostView {
  why: ViewLoss
  at: number
  proof?: PrefixProof & { used: number }
  invalidated?: ProofMiss
}

/** A parent can gain or lose Fins without another journal write, including while it stays cold. */
function sameRoster(left: LiveSnapshot, right: LiveSnapshot): boolean {
  return isDeepStrictEqual(left.nativeAgents, right.nativeAgents) &&
    isDeepStrictEqual(left.fins, right.fins) && isDeepStrictEqual(left.children, right.children)
}
/** Conversation `id` read where its journal lies, when nothing holds it in memory (`LiveConversations.coldView`). */
export interface ColdView {
  journal: ColdJournal
  snapshot: LiveSnapshot
  still(): boolean
  /** Revalidate the journal and its native record, and take the current roster. */
  recheck?(): Promise<LiveSnapshot | undefined>
}
type ColdOpener = (passive: boolean) => Promise<ColdView | undefined>

/**
 * For a view read where its journal lies, reads in steps where the replies a page beginning among the blocks from `lo`
 * to before `hi` begins inside of opened, so the page reads it at once (`repliesOpenedSteps`): a long reply's rows,
 * read at once, would hold the host's loop.
 */
async function repliesRead(journal: ColdJournal | undefined, snapshot: LiveSnapshot, lo: number, hi: number): Promise<void> {
  if (!journal) return
  const covered = snapshot.baseCoveredBlocks ?? 0
  const from = Math.max(covered, lo), to = Math.min(journal.length, hi)
  if (from < to) await inSlices(journal.repliesOpenedSteps(from, to, covered))
}

function blocksOf(view: View): HistoryBlocks {
  return view.cold ?? arrayBlocks(view.snapshot.blocks)
}
/** Where an entry's bytes are read: its record by the catalog, and Mako's streams folder. */
interface Originals {
  record(path: string, id: string): Promise<EntryOriginal | null>
  streams: string
}
const snapshotIdentity = z.lazy(() => z.object({
  session: z.object({ id: z.string() }), revision: z.number(), createdAt: z.number(),
  // These are already typed internal arrays. Check the response category
  // without cloning/validating every retained block on the host's main loop.
  blocks: z.custom<LiveSnapshot["blocks"]>(Array.isArray),
  permissions: z.custom<LiveSnapshot["permissions"]>(Array.isArray),
  requests: z.custom<LiveSnapshot["requests"]>(Array.isArray),
  base: z.object({ entries: z.custom<Entry[]>(Array.isArray), start: z.number() }).nullable(),
}))
const snapshotContainer = z.lazy(() => z.object({ snapshot: snapshotIdentity.nullable() }))
const resultArray = z.lazy(() => z.array(z.unknown()))

type OutputOffer = (view: LiveSnapshot, known: string[]) => Promise<LiveHistoryChunk["outputs"]>

/** The journal stays complete. Only display windows and explicitly requested
 * details cross the bridge; every read is pinned to an immutable capture. */
export class LiveHistoryReader {
  // Store coordinates only for pages a peer actually saw. An old coordinate never authorizes a read.
  private readonly imageRows = new Map<string, number>()

  imageRow(id: string, path: string) {
    return this.imageRows.get(JSON.stringify([id, path]))
  }

  private rememberImages(id: string, entry: Entry, index: number) {
    for (const { path } of toolImages(entry)) {
      const key = JSON.stringify([id, path])
      this.imageRows.delete(key)
      this.imageRows.set(key, index)
      if (this.imageRows.size > IMAGE_ROWS) this.imageRows.delete(this.imageRows.keys().next().value!)
    }
  }

  // The answers with media in pages a peer actually saw, so its window can ask for their pictures (`ConversationMedia`).
  private readonly answers = new Map<string, ServedAnswer & { conversation: string }>()

  /** The answers of conversation `id` with media in pages a peer saw, oldest seen first. */
  servedAnswers(id: string): ServedAnswer[] {
    return [...this.answers.values()].filter((answer) => answer.conversation === id)
  }

  private rememberAnswer(id: string, entry: Entry) {
    if (entry.type !== "text" || !entry.id) return
    const paths = answerMedia(entry.text)
    if (!paths.size) return
    const key = JSON.stringify([id, entry.id])
    this.answers.delete(key)
    this.answers.set(key, { conversation: id, id: entry.id, ...(entry.at !== undefined && { at: entry.at }), paths: [...paths] })
    if (this.answers.size > IMAGE_ROWS) this.answers.delete(this.answers.keys().next().value!)
  }

  private pageBlocks(view: View): HistoryBlocks {
    const live = blocksOf(view)
    const before = view.cold ? live.before.bind(live) : (index: number, covered: number) => this.counted(view, index, covered)
    const rows = view.snapshot.base && coveredAttachments(view.snapshot.base)
    // The merge put the stream's retained file in place of the record's inline copy of each image it covers
    // (`mergedBaseSteps`). This computer's windows read that file, and the person's other desktop, browser or phone
    // reads it by reference, when it draws it. A reader through the gateway that is none of those (a shared page's
    // viewer, a machine) reads no file here: it gets the record's bytes back inline, as it always has.
    if (!personalDevice()) {
      const plain = view.cold ? live : { ...live, before }
      if (!rows || !readsNoFile()) return plain
      return { ...plain, saved: (entry, index) => {
        const row = rows.get(index)
        return row === undefined ? entry : inlinedPreview(entry, live.at(row))
      } }
    }
    return {
      length: live.length,
      at: index => {
        const entry = live.at(index)
        if (entry) {
          this.rememberImages(view.id, entry, index)
          this.rememberAnswer(view.id, entry)
        }
        return entry
      },
      before,
      replyOpened: live.replyOpened.bind(live),
      saved: (entry, index) => {
        this.rememberAnswer(view.id, entry)
        const row = rows?.get(index)
        if (row !== undefined) this.rememberImages(view.id, entry, row)
        return entry
      },
    }
  }

  /**
   * What a page of `view` ending at `index` carries of the blocks before it, counted on from its last page or, for a
   * new revision's view, from the conversation's newest other view in memory (`countedBefore`).
   */
  private counted(view: View, index: number, covered: number): PageCounts {
    let from = view.counts ? view : undefined
    if (!from) for (const other of this.views.values())
      if (other !== view && other.id === view.id && other.counts && !other.cold && (!from || other.used > from.used)) from = other
    view.counts = countedBefore(view.snapshot.blocks, index, covered, from?.snapshot.blocks, from?.counts)
    return view.counts
  }

  private readonly views = new Map<string, View>()
  private readonly opening = new Map<string, Promise<ColdView | undefined>>()
  private readonly records = new HistoryRecords()
  private readonly versions = new HistoryVersions()
  private readonly weights = new ContentWeights(pagedWeight)
  private readonly nativePage?: NativePage
  private readonly nativeEntry?: NativeEntry
  private readonly prompts: PromptIndexes
  private readonly originals?: Originals
  /** What memory holds of a conversation now, without reading one only on disk back in. */
  private readonly held?: (id: string) => LiveSnapshot | undefined
  /** The last cold view of conversation `id`'s journal file `key` was let go (`JournalReclaims.released`). */
  private readonly coldReleased?: (key: string, id: string) => void
  private readonly gone = new Map<string, LostView>()
  /** The sum of the views' `bytes`. */
  private viewBytes = 0
  /**
   * Over this, a new view weighs every view (`pruneSoon`). It's `VIEW_BYTES`, unless views no weighing lets go (the one
   * read last, each held conversation's newest) were over it at the last weighing: then a little past what they were,
   * so each capture doesn't weigh them all again only to keep them.
   */
  private pruneAbove = VIEW_BYTES
  /** A weighing of the views a capture asked for, still to run (`pruneSoon`). */
  private pruneDue?: ReturnType<typeof setImmediate>
  /** The next weighing of every view, `PRUNE_MS` after the last (`pruneLater`). */
  private pruneTimer?: ReturnType<typeof setTimeout>

  constructor(
    nativePage?: NativePage,
    nativeEntry?: NativeEntry,
    originals?: Originals,
    held?: (id: string) => LiveSnapshot | undefined,
    coldReleased?: (key: string, id: string) => void,
  ) {
    this.nativePage = nativePage; this.nativeEntry = nativeEntry; this.originals = originals; this.held = held; this.coldReleased = coldReleased
    this.prompts = new PromptIndexes(nativePage, nativeEntry)
  }

  /**
   * Conversation `id`'s entries were paged (`paged-entries.ts`): its views of
   * earlier revisions hold the paged entries too, so what they keep alive is
   * what memory keeps of the conversation, not its whole history again.
   */
  paged(id: string, unchanged?: LiveSnapshot): void {
    const held = this.held?.(id)
    const storage = held && held.session.id === id && held === unchanged ? held : undefined
    this.invalidateProofs(id, "paged", storage)
    for (const view of this.views.values()) {
      if (view.id !== id) continue
      // A foreground capture of this very revision may have no mark yet.
      // Only a subsequent authorized passive read can create its first one.
      const fresh = storage && !view.cold && !view.prior && storage.revision === view.snapshot.revision &&
        storage.blocks === view.snapshot.blocks && storage.base === view.snapshot.base && storage.baseSource === view.snapshot.baseSource
      if (view.prefix && storage) view.invalidated = pagingGap(view.prefix, storage)
      else if (!fresh) view.invalidated ??= "paged"
      if (view.invalidated) view.prefix = undefined
      if (view.snapshot.blocks !== held?.blocks) swapPaged(view.snapshot.blocks)
      const entries = view.snapshot.base?.entries
      if (entries && entries !== held?.base?.entries) swapPaged(entries)
      if (view.snapshot.requests !== held?.requests) swapPaged(view.snapshot.requests)
    }
  }

  /**
   * Conversation `id` was read into memory: its cold views go, each holding a read transaction on a journal now being
   * written, and a window reading one reads the conversation again, from memory.
   */
  loaded(id: string): void {
    this.invalidateProofs(id, "loaded")
    for (const [token, view] of Array.from(this.views)) if (view.id === id && view.cold) this.letGo(token, view, "loaded")
  }

  /** Whether a cold view holds journal file `key`, which isn't compacted meanwhile (`JournalReclaims`). */
  holds(key: string): boolean {
    for (const view of this.views.values()) if (view.cold?.key === key) return true
    return false
  }

  /**
   * Whether a window shows conversation `id`: one of the `SHOWN_MOST` it read last, within `SHOWN_MS`, from memory
   * (a cold view holds nothing of it in memory). The host keeps one shown in memory (`LiveRecords.pinned`): let go, its
   * next read starts over, its history read from its session again.
   */
  shown(id: string, now = Date.now()): boolean {
    const latest = new Map<string, number>()
    for (const view of this.views.values())
      if (!view.cold && view.shownAt !== undefined && now - view.shownAt < SHOWN_MS)
        latest.set(view.id, Math.max(latest.get(view.id) ?? 0, view.shownAt))
    if (!latest.has(id)) return false
    return [...latest].sort((left, right) => right[1] - left[1]).slice(0, SHOWN_MOST).some(([shown]) => shown === id)
  }

  /** A cold view holds the blocks it paged and, for a passive merge, the resulting history. */
  coldBytes(): number {
    let bytes = 0
    for (const view of this.views.values()) {
      if (!view.cold) continue
      bytes += view.cold.chars * 2
      if (view.snapshot.baseLiveStart !== undefined && view.snapshot.base) {
        view.mergedBytes ??= this.weights.of(view.snapshot)
        bytes += view.mergedBytes
      }
    }
    return bytes
  }

  /** Conversation `id` was let go: its views go with it, and a window reading one reads the conversation again. */
  released(id: string): void {
    this.prompts.forget(id)
    this.invalidateProofs(id, "released")
    for (const [token, view] of Array.from(this.views)) if (view.id === id) this.letGo(token, view, "released")
  }

  /** The captures this reader holds of conversation `id`, newest last: what its views keep alive, for a diagnostic. */
  viewsOf(id: string): LiveSnapshot[] {
    return Array.from(this.views.values()).flatMap((view) => (view.id === id ? [view.snapshot] : []))
  }

  /** Shared response boundary for operations that return a snapshot. */
  present<Result>(value: Result): Result {
    const array = resultArray.safeParse(value)
    if (array.success) {
      // SAFETY: mapping preserves this internal response's array shape; each
      // snapshot keeps its public contract with optional history metadata.
      return array.data.map(item => this.present(item)) as Result
    }
    if (snapshotContainer.safeParse(value).success) {
      // SAFETY: the container parser established the snapshot property. Its
      // typed internal producer owns all remaining fields, preserved below.
      const container = value as Result & { snapshot: LiveSnapshot | null }
      return { ...container, snapshot: this.present(container.snapshot) }
    }
    if (!snapshotIdentity.safeParse(value).success) return value
    // SAFETY: only typed internal LiveSnapshot producers reach this boundary; native
    // data is validated by its provider/journal before becoming a snapshot.
    const snapshot = value as Result & LiveSnapshot
    if (snapshot.history) return value
    // SAFETY: capture preserves every required LiveSnapshot field and adds a
    // display window. No other host result satisfies snapshotIdentity.
    return this.capture(snapshot) as Result
  }

  capture(snapshot: LiveSnapshot, from?: LiveHistoryCursor, opened?: ColdView, passive = false): LiveSnapshot {
    const held = [...this.views].find(([, view]) => view.id === snapshot.session.id &&
      view.snapshot.epoch === snapshot.epoch && view.snapshot.revision === snapshot.revision)
    let token = held?.[0] ?? randomUUID()
    let view: View
    if (held) {
      // A view of the same revision is read on; the journal opened for this one isn't needed.
      view = held[1]
      if (opened && view.cold !== opened.journal) opened.journal.close()
      if (!sameRoster(view.snapshot, snapshot)) {
        // A second reader can still ask with the previous token. Keep its cursors valid, but only
        // the new token can confirm this roster. All readers share one pinned history and journal.
        const aliases = [token, ...view.prior ?? []]
        this.views.delete(token)
        token = randomUUID()
        if (aliases.length === VIEWS_PER_CONVERSATION) this.rememberLoss(aliases.pop()!, "roster-replaced")
        view.prior = aliases
        // Its history is what it was. What the view proves of it goes on under the new name.
        if (view.prefix) view.prefix = { ...view.prefix, token }
        view.snapshot = { ...view.snapshot, nativeAgents: snapshot.nativeAgents, fins: snapshot.fins, children: snapshot.children }
      }
    } else {
      view = { id: snapshot.session.id, snapshot, used: Date.now(), ...opened && { cold: opened.journal, recheck: opened.recheck } }
    }
    this.touchView(token, view, passive)
    if (!held) this.added(view)
    return historyCapture(token, view.snapshot, this.versions, from, this.pageBlocks(view))
  }

  async read(id: string, input: LiveHistoryRead, snapshot: () => Promise<LiveSnapshot | null>, coldOpen?: ColdOpener, offer?: OutputOffer, published?: SessionPublication, grant?: FinGrant, scope?: string): Promise<LiveHistoryChunk> {
    const remote = hostClient().startsWith(GATEWAY_CLIENT)
    const started = performance.now()
    const path: HistorySource = {}
    try {
      const { frame, value } = await this.records.read(id, input, remote,
        request => this.readValue(id, request, snapshot, coldOpen, published, path), grant)
      let prefix: Pick<LiveHistoryChunk, "prefix" | "shift" | "resident"> | undefined
      const unchanged = !!value && "kind" in value && value.kind === "unchanged"
      // The evidence speaks for the transcript alone, so files and the check of a held view can come with it.
      if (input.kind === "snapshot" && input.passive === "peer" && input.prefix && !unchanged) {
        if (scope && !input.via && !input.from && frame.next === null && frame.data &&
            value && "session" in value && "blocks" in value) {
          prefix = this.prefix(scope, input.prefix, value, path)
        } else path[input.prefix === true ? "headMiss" : "proofMiss"] = !scope ? "scope" : frame.next !== null ? "multipart" : "ineligible"
      }
      if (remote && input.kind !== "part") {
        const page = value && "blocks" in value ? value : undefined
        const empty = !frame.data.length || value === null
        historyReading(this, input, started, {
          stage: "owner.read", ...path, outcome: empty ? "empty" : "ready",
          reason: !frame.data.length ? "page-limit" : value === null ? "absent" : value === undefined ? "roster-only" :
            unchanged ? "unchanged" : frame.next === null ? "single" : "multipart",
          items: page ? page.blocks.length + (page.base?.entries.length ?? 0) : undefined,
        })
      }
      if (offer && input.kind === "snapshot" && input.outputs && frame.next === null && frame.data.length && frame.data.length <= 128 * 1024 &&
          value && "session" in value && "blocks" in value) {
        // Optional copies can never turn a successful history read into an error.
        const outputs = await offer(value, input.outputs === true ? [] : input.outputs).catch(() => undefined)
        if (outputs?.length) return { ...frame, ...prefix, outputs }
      }
      return prefix ? { ...frame, ...prefix } : frame
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined
      if (message === HISTORY_VIEW_EXPIRED && "token" in input) {
        const gone = this.gone.get(input.token)
        historyReading(this, input, started, {
          stage: "owner.read", outcome: "expired",
          reason: this.views.has(input.token) ? "wrong-view" : gone?.why ?? "unknown-view",
          goneMs: gone && Math.max(0, Date.now() - gone.at),
        })
      } else if (remote || error instanceof HistoryCursorError) {
        historyReading(this, input, started, {
          stage: "owner.read", source: path.source, outcome: message === HISTORY_READ_EXPIRED ? "expired" : "failed",
          reason: error instanceof HistoryCursorError ? error.facts.reason : message === HISTORY_READ_EXPIRED ? "record" :
            message === "Other history reads are still finishing. Try this read again shortly." ? "busy" :
            message === NATIVE_CHANGED ? "native-changed" : "read",
        })
      }
      throw error
    }
  }

  // Only the original immutable base can accompany the live proof. Pages
  // prepended by a catalog read have an independent lifetime.
  private prefix(scope: string, asked: string | true, head: LiveSnapshot, path: HistorySource): Pick<LiveHistoryChunk, "prefix" | "shift" | "resident"> | undefined {
    const miss = (why: ProofMiss) => {
      path[asked === true ? "headMiss" : "proofMiss"] = why
      return undefined
    }
    const mask = writtenMaskVersion()
    const history = head.history
    if (!mask) return miss("mask")
    if (!history?.before || !head.epoch) return miss("boundary")
    // A newest page that still reaches into the native base has no visible live
    // block beneath it. Only the unchanged resident base can stand under it.
    const overBase = history.blockStart <= (head.baseCoveredBlocks ?? 0)
    if (overBase && !head.base) return miss("boundary")
    const { token, blockStart } = history
    const view = this.views.get(token)
    if (!view || view.id !== head.session.id || view.snapshot.revision !== head.revision) return miss("current")
    if (view.cold) return miss("cold")
    if (view.extended) return miss("base")
    if (view.invalidated) return miss(view.invalidated)
    const snapshot = view.snapshot
    const mark = markPrefix(snapshot, blockStart)
    view.prefix ??= {
      mark, scope, token, mask: mask === "unmasked" ? mask : new WeakRef(mask),
      id: view.id, epoch: snapshot.epoch, threadId: snapshot.threadId, sessionId: snapshot.sessionId,
      harness: snapshot.session.harness, nativeId: snapshot.session.nativeId,
      base: snapshot.base && new WeakRef(snapshot.base), baseSource: snapshot.baseSource && new WeakRef(snapshot.baseSource),
      entries: snapshot.base ? new WeakRef(snapshot.base.entries) : undefined, ref: snapshot.base ? new WeakRef(snapshot.base.ref) : undefined,
      start: snapshot.base?.start, length: snapshot.base?.entries.length, supplied: snapshot.baseSupplied,
      baseCoveredBlocks: snapshot.baseCoveredBlocks, baseLiveStart: snapshot.baseLiveStart,
    }
    const proof = view.prefix
    if (mark.uncertain) return miss("paged")
    if (!sameMask(proof, mask)) return miss("mask")
    if (proof.scope !== scope) return miss("scope")
    if (proof.token !== token) return miss("roster-replaced")
    if (proof.mark !== mark) return miss("mark-lost")
    if (!sameBase(proof, snapshot)) return miss("base")
    const fresh = { prefix: { token } }
    if (asked === true || asked === token) return fresh
    const gap = (why: ProofMiss) => {
      path.proofMiss = why
      return fresh
    }
    // The very history already saved, renamed when its roster alone changed. This page carries the new roster.
    if (view.prior?.includes(asked)) return { prefix: { token, prior: asked } }
    const prior = this.views.get(asked) ?? [...this.views.values()].find(each => each.prior?.includes(asked))
    const loss = prior ? undefined : this.gone.get(asked)
    const old = prior?.prefix ?? loss?.proof
    if (!old) return gap(prior?.invalidated ?? loss?.invalidated ?? loss?.why ?? "missing")
    if (old.token !== asked && !prior?.prior?.includes(asked)) return gap("roster-replaced")
    if (old.scope !== scope) return gap("scope")
    if (!sameMask(old, mask)) return gap("mask")
    const used = prior?.used ?? loss?.proof?.used
    if (used === undefined || Date.now() - used > IDLE_MS) return gap("idle")
    if (old.id !== view.id || old.epoch !== snapshot.epoch || old.threadId !== snapshot.threadId ||
        old.sessionId !== snapshot.sessionId || old.harness !== snapshot.session.harness ||
        old.nativeId !== snapshot.session.nativeId) return gap("identity")
    if (old.mark.born >= snapshot.revision) return gap("revision")
    if (!sameBase(old, snapshot) || (prior && !old.extended && !sameBase(old, prior.snapshot))) return gap("base")
    const reason = prefixGap(snapshot, old.mark, blockStart)
    if (reason) return gap(reason)
    if (loss) path.proofFrom = loss.why
    if (old.storageOnly) path.storageOnly = true
    if (overBase && (old.extended || old.mark.baseChanged)) return gap("base")
    const count = blockStart - old.mark.start
    // Never give a fixed-boundary reader a shifted proof.
    const result: Pick<LiveHistoryChunk, "prefix" | "shift" | "resident"> =
      count ? { shift: [asked, count] } : { prefix: { token, prior: asked } }
    if (snapshot.base && !old.extended && !old.mark.baseChanged)
      result.resident = [snapshot.baseCoveredBlocks ?? 0, snapshot.base.start]
    return result
  }

  /** Opening and paging a long journal each take a few tens of milliseconds. Give each a turn of its own. */
  private async openCold(open: ColdOpener, passive: boolean): Promise<ColdView | undefined> {
    const cold = await open(passive)
    if (cold) await new Promise((resolve) => setImmediate(resolve))
    return cold
  }

  /** Concurrent passive looks share just the opening. Each caller still projects its own grant and page. */
  private openPassive(id: string, open: ColdOpener): Promise<ColdView | undefined> {
    const running = this.opening.get(id)
    if (running) return running
    const work = this.openCold(open, true).finally(() => this.opening.delete(id))
    this.opening.set(id, work)
    return work
  }

  private async readValue(id: string, input: HistoryRequest, snapshot: () => Promise<LiveSnapshot | null>, coldOpen: ColdOpener | undefined, published: SessionPublication | undefined, path: HistorySource): Promise<HistoryValue> {
    let value: HistoryValue | undefined
    if (input.kind === "snapshot") {
      // One nothing holds in memory is read where its journal lies, and isn't read in for a window to look at it.
      const prior = input.passive && coldOpen ? [...this.views.values()].find(view => view.id === id && view.recheck) : undefined
      // A failed proof needs the regular refresh, which retires the old transaction before a new revision is shown.
      let checked: LiveSnapshot | undefined
      let cold: ColdView | undefined
      if (prior) {
        const fresh = await prior.recheck?.()
        if (prior.cold?.current() && fresh && fresh.threadId === prior.snapshot.threadId && fresh.sessionId === prior.snapshot.sessionId &&
            isDeepStrictEqual(fresh.parent, prior.snapshot.parent)) checked = fresh
      } else if (coldOpen) {
        cold = await (input.passive ? this.openPassive(id, coldOpen) : this.openCold(coldOpen, false))
      }
      if (cold) {
        // Where the replies the capture can begin inside of opened, read in steps before the capture reads it at once.
        const from = input.epoch !== undefined && input.epoch === cold.snapshot.epoch ? input.from : undefined
        const target = from ? from.blocks : cold.journal.length
        await repliesRead(cold.journal, cold.snapshot, target - PAGE_ITEMS, from ? target + PAGE_ITEMS : target)
      }
      // Read in meanwhile (its `loaded` came before this view was held): a view must not pin a journal a host writes.
      if (cold && !cold.still()) {
        cold.journal.close()
        cold = undefined
      }
      path.source = checked ? "rechecked" : cold ? "cold" : "resident"
      const captured = checked ?? cold?.snapshot ?? await snapshot()
      if (!captured) value = null
      else {
        const held = input.ifCurrent && this.views.get(input.ifCurrent.token)
        if (held?.id === id && input.epoch !== undefined && held.snapshot.epoch === input.epoch && captured.epoch === input.epoch &&
            held.snapshot.revision === captured.revision && captured.revision === input.ifCurrent?.revision &&
            sameRoster(held.snapshot, captured)) {
          if (cold && held.cold !== cold.journal) cold.journal.close()
          this.touchView(input.ifCurrent.token, held, !!input.passive)
          value = { kind: "unchanged", token: input.ifCurrent.token, revision: captured.revision, epoch: captured.epoch }
        } else value = this.capture(captured, input.epoch !== undefined && input.epoch === captured.epoch ? input.from : undefined, cold, !!input.passive)
      }
    } else {
      const current = this.views.get(input.token)
      const prior = current ? undefined : [...this.views].find(([, view]) => view.id === id && view.prior?.includes(input.token))
      const view = current ?? prior?.[1]
      if (!view || view.id !== id) throw new Error(HISTORY_VIEW_EXPIRED)
      path.source = prior ? "prior-roster" : "retained"
      this.touchView(prior?.[0] ?? input.token, view, input.kind === "earlier" && !!input.passive)
      if (input.kind === "prompts") value = await this.prompts.index(id, input.token, view.snapshot, blocksOf(view), input.before)
      else if (input.kind === "prompt") value = await this.prompts.words(view.snapshot, blocksOf(view), input.at)
      else if (input.kind === "earlier" || input.kind === "range") {
        const before = input.kind === "earlier" ? input.before : input.to
        const base = view.snapshot.base
        if (base?.hasEarlier && before.base === base.start && before.blocks === (view.snapshot.baseCoveredBlocks ?? 0)) {
          path.source = "native"
          // The view can leave for the loss index during either await. Downgrade
          // first so even that saved mark can only certify live blocks.
          view.extended = true
          if (view.prefix) view.prefix.extended = true
          const earlier = await this.nativePage?.(base.ref.path, base.start)
          if (!earlier || earlier.start + earlier.entries.length !== base.start ||
              nativeHistoryRevision(earlier) !== nativeHistoryRevision(base))
            throw new Error(NATIVE_CHANGED)
          const { blocks, baseCoveredBlocks, baseLiveStart, requests } = view.snapshot
          const merged = await inSlices(mergedBaseSteps({ ...base, entries: [...earlier.entries, ...base.entries], start: earlier.start, hasEarlier: earlier.hasEarlier },
            blocks, baseCoveredBlocks ?? 0, baseLiveStart, { cutOff: cutOffRequests(requests) }))
          // Another read of this page may have prepended it meanwhile.
          if (view.snapshot.base === base) {
            view.snapshot = { ...view.snapshot, base: merged.base }
            this.reweigh(view)
          }
        }
        if (input.kind === "range") await repliesRead(view.cold, view.snapshot, input.from.blocks, Math.min(input.to.blocks, input.from.blocks + PAGE_ITEMS))
        else await repliesRead(view.cold, view.snapshot, input.before.blocks - PAGE_ITEMS, input.before.blocks)
        value = input.kind === "range" ? historyRange(input.token, view.snapshot, input.from, input.to, this.versions, this.pageBlocks(view))
          : historyPage(input.token, view.snapshot, input.before, this.versions, this.pageBlocks(view))
      }
      else if (input.kind === "original") value = await this.original(view.snapshot, blocksOf(view), input.at)
      else value = await this.detail(view, input.at)
      if (value === undefined) throw new Error("That retained history item is unavailable.")
    }
    // Filter after capture. Local and remote readers can hold the same pinned view.
    if (published && input.kind === "snapshot" && value && "session" in value && "blocks" in value)
      value = publishedWork(value, published)
    return value
  }

  /** Entry `at` of the view whole: a large call's every byte, a saved one read again from its record when the view holds its head. */
  private async detail(view: View, at: LiveHistoryAddress): Promise<Entry | undefined> {
    if (at.kind === "live") {
      const value = blocksOf(view).at(at.index)
      return value?.type === "tool" ? { ...value, historyVersion: this.versions.of(value) } : value
    }
    const base = view.snapshot.base
    const id = at.id
    const index = base ? base.entries.findIndex(entry => entry.id === id) : -1
    let value = base?.entries[index]
    const version = value?.type === "tool" ? this.versions.of(value) : undefined
    if (base && value && isPartial(value)) {
      const before = await this.nativePage?.(base.ref.path)
      if (!before || nativeHistoryRevision(before) !== nativeHistoryRevision(base))
        throw new Error("The native history changed. Open the conversation again before reading this output.")
      const full = await this.nativeEntry?.(base.ref.path, id)
      const after = await this.nativePage?.(base.ref.path)
      if (!full || full.type !== value.type || isPartial(full) || !after || nativeHistoryRevision(after) !== nativeHistoryRevision(base))
        throw new Error("The whole entry could not be read from the captured native history.")
      // It keeps what the view added to the record's entry: its stream lines, and the live place, reply and call id it
      // is named by (`Entry.block`, `reply`, `liveId`).
      const reply = isReplyEntry(value) ? value.reply : undefined
      let named: Entry = { ...full, ...value.stream && { stream: value.stream }, ...value.block !== undefined && { block: value.block } }
      if (reply !== undefined && isReplyEntry(named)) named = { ...named, reply }
      value = named.type === "tool" && value.type === "tool" && value.liveId !== undefined ? { ...named, liveId: value.liveId } : named
    }
    // An image the merge took from a live row opens as the page showed it, read again from the record or not: the
    // retained file, or inline for a reader that reads no file here.
    const row = base && value ? coveredAttachments(base)?.get(base.start + index) : undefined
    if (base && value && row !== undefined) {
      const block = blocksOf(view).at(row)
      value = readsNoFile() ? inlinedPreview(value, block) : retainedPreview(value, block, base.ref.path)
    }
    return value?.type === "tool" ? { ...value, historyVersion: version } : value
  }

  /**
   * What `at` was read from, as the view holds it: a base entry's record
   * (the catalog's reading, which knows a session the harness deleted), and
   * the stream lines any entry names. One the record no longer holds by its
   * id is read by the bytes the view names.
   */
  private async original(snapshot: LiveSnapshot, blocks: HistoryBlocks, at: LiveHistoryAddress): Promise<EntryOriginal> {
    const base = snapshot.base
    const entry = at.kind === "live" ? blocks.at(at.index) : base?.entries.find((each) => each.id === at.id)
    if (!entry) throw new Error("That retained history item is unavailable.")
    const record = at.kind === "base" && base && entry.record
      ? await this.originals?.record(base.ref.path, at.id).catch(() => null) ?? await readOriginal(base.ref.path, entry.record)
      : undefined
    const stream = entry.stream && this.originals ? await readStreamOriginal(this.originals.streams, entry.stream) : undefined
    return { kept: record?.kept ?? false, parts: record?.parts ?? [], ...stream && { stream } }
  }

  /**
   * A new view, weighed by what it shares with memory by position (`ContentWeights.beyond`), with its conversation's
   * older views, which share less of it now. Past what each kind keeps (`viewsKept`), the conversation's least
   * recently used of that kind goes. Every view is weighed again only when the total is over budget: weighing them all walks every block of every
   * held conversation, which took 20ms at the median and seconds at worst when each capture and read did it.
   */
  private added(view: View): void {
    const same = [...this.views].reverse().filter(([, other]) => other.id === view.id).sort((left, right) => right[1].used - left[1].used)
    const held = this.held?.(view.id)
    const counted = new Map<string, number>()
    for (const [token, other] of same) {
      const count = (counted.get(viewKind(other)) ?? 0) + 1
      counted.set(viewKind(other), count)
      if (count > viewsKept(other)) this.letGo(token, other, "replaced")
      else this.weigh(other, held)
    }
    if (this.viewBytes > this.pruneAbove) this.pruneSoon()
    this.pruneLater()
  }

  /** A view grew (a native page prepended): weigh it again. */
  private reweigh(view: View): void {
    this.weigh(view, this.held?.(view.id))
    if (this.viewBytes > this.pruneAbove) this.pruneSoon()
  }

  private weigh(view: View, held: LiveSnapshot | undefined): void {
    const bytes = this.weights.beyond(view.snapshot, held) + (view.cold ? view.cold.chars * 2 : 0)
    this.viewBytes += bytes - (view.bytes ?? 0)
    view.bytes = bytes
  }

  /**
   * The views weighed once what a capture serves has gone out, on a turn of
   * the loop of its own: weighing a conversation of 150MB and its views takes
   * 20ms, and in the same stretch as the capture's first chunks it held the
   * loop past 50.
   */
  private pruneSoon(): void {
    this.pruneDue ??= setImmediate(() => this.pruneViews())
  }

  private pruneLater(): void {
    if (this.pruneTimer || !this.views.size) return
    this.pruneTimer = setTimeout(() => this.pruneViews(), PRUNE_MS)
    this.pruneTimer.unref()
  }

  /**
   * Views stay while they cost little. A conversation's newest view stays while memory holds the conversation: it
   * shares what memory holds, so it keeps only what changed since alive. The rest stay most recently used first while
   * what they keep alive beyond memory fits `VIEW_BYTES`, and none past what each kind keeps of one conversation,
   * so one conversation's stream never pushes out the view of another being read. Runs when a new view takes the
   * total over budget and every `PRUNE_MS`, never in a read: it walks every block of every held conversation.
   */
  private pruneViews(): void {
    clearImmediate(this.pruneDue)
    clearTimeout(this.pruneTimer)
    this.pruneDue = this.pruneTimer = undefined
    const now = Date.now()
    const shared = new Set<object>()
    const newer = new Map<string, number>()
    const ofKind = new Map<string, number>()
    let bytes = 0
    let first = true
    for (const [key, view] of [...this.views].reverse().sort((a, b) => b[1].used - a[1].used)) {
      const count = newer.get(view.id) ?? 0
      const held = count === 0 ? this.held?.(view.id) : undefined
      if (held) this.weights.share(held, shared)
      const weight = this.weights.of(view.snapshot, shared) + (view.cold ? view.cold.chars * 2 : 0)
      const kind = ofKind.get(viewKind(view)) ?? 0
      const why = kind >= viewsKept(view) ? "replaced"
        : first || held ? undefined
        : now - view.used > IDLE_MS ? "idle"
        : bytes + weight > VIEW_BYTES ? "memory" : undefined
      first = false
      if (why) this.letGo(key, view, why)
      else {
        newer.set(view.id, count + 1)
        ofKind.set(viewKind(view), kind + 1)
        bytes += weight
        view.bytes = weight
        this.weights.share(view.snapshot, shared)
      }
    }
    this.viewBytes = bytes
    this.pruneAbove = bytes > VIEW_BYTES ? bytes + VIEW_BYTES / 8 : VIEW_BYTES
    this.pruneLater()
  }

  private letGo(token: string, view: View, why: ViewLoss): void {
    this.views.delete(token)
    this.viewBytes -= view.bytes ?? 0
    if (view.cold) {
      view.cold.close()
      if (!this.holds(view.cold.key)) this.coldReleased?.(view.cold.key, view.id)
    }
    for (const alias of view.prior ?? []) this.rememberLoss(alias, why)
    this.rememberLoss(token, why, view)
  }

  private invalidateProofs(id: string, reason: "paged" | "loaded" | "released", storage?: LiveSnapshot): void {
    for (const loss of this.gone.values()) {
      if (loss.proof?.id !== id) continue
      loss.invalidated = storage ? pagingGap(loss.proof, storage) : reason
      if (loss.invalidated) loss.proof = undefined
    }
  }

  // Reuse the bounded loss index. Only display pressure may leave a proof,
  // never an alias or a cursor that could read the discarded snapshot.
  private rememberLoss(token: string, why: ViewLoss, view?: View): void {
    const loss: LostView = { why, at: Date.now(), invalidated: view?.invalidated }
    if ((why === "memory" || why === "replaced") && view && !view.cold && view.prefix &&
        view.prefix.token === token && loss.at - view.used <= IDLE_MS && (view.prefix.extended || sameBase(view.prefix, view.snapshot)))
      loss.proof = { ...view.prefix, used: view.used }
    this.gone.set(token, loss)
    if (this.gone.size > GONE_KEPT) this.gone.delete(this.gone.keys().next().value!)
  }

  private touchView(token: string, view: View, passive: boolean): void {
    view.used = Date.now()
    // Backfill uses the same capture, but cannot pin it as a window or displace one.
    if (!passive) view.shownAt = view.used
    this.views.delete(token)
    this.views.set(token, view)
  }
}

/** Puts each entry's paged copy where `entries` holds the entry warm, so the warm one can go. */
function swapPaged<Value extends Entry | LiveRequest>(values: Value[]): void {
  for (let index = 0; index < values.length; index++) {
    const paged = pagedOf(values[index])
    if (paged) values[index] = paged
  }
}
