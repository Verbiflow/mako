import { statSync } from "node:fs"
import { withinFolder } from "../base/real-folders.js"
import { join } from "node:path"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { nativeRecord } from "../harnesses/index.js"
import type { ThreadPage } from "@mako/sessions"
import { currentRecordPath, findRecordPath } from "@mako/sessions/record-files"
import type { BaseSource, BaseSpan, LiveBatch, LiveSnapshot, LiveRequest } from "../contracts/live-conversations.js"
import type { LiveSessionState } from "../contracts/providers-acp.js"
import { capturedThread } from "./live-context.js"
import { copiedBaseBytesSteps, journalIds, LiveJournal, type ColdJournal } from "./live-journal.js"
import { activeBinding, bindingPath, conversationControl, noteCarriedFolders, residentOf, type Dependencies, type LiveAccess, type Resident } from "./live-runtime.js"
import { captureNativeHistory, nativeHistoryRevision, withSeed } from "./native-history.js"
import { baseKeptBecause, baseKeptOnceHeld, baseUnread, samePlace, sourceOfPage, spanIds, spanOf, storedBase } from "./base-source.js"
import { cutOffRequests, firstLiveStartSteps, mergedBaseSteps } from "./stream-merging.js"
import { sameEntries, samePage, sharedEntries } from "./shared-entries.js"
import { forkHistory } from "./live-forks.js"
import { type CompactionRecovery, ForkPointSchema } from "../contracts/conversation-control.js"
import type { Entry } from "@mako/sessions/entries"
import { retainMismatches } from "../base/stream-mismatches.js"
import { isPaged, pagedOf, readBack } from "./paged-entries.js"
import { inSlices, sliceTurn, SLICE_MS, type Steps } from "@mako/sessions/slices"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { declaredStreamOnly, mergeStream } from "@mako/sessions/stream-merge"
import { streamDifferences } from "@mako/sessions/harnesses"

/**
 * Waits before reading an unread base again after an error: the catalog
 * restarting or a store mid-write passes in seconds. A session neither its
 * harness nor the record store has is not retried until the next load.
 */
const BASE_READ_RETRIES = [500, 2_000, 8_000]

/** How many times a history read from its session is merged again when what it merges with changed while it merged. */
const MERGE_ATTEMPTS = 3

/** `settleBases` lets the host breathe this long between journals, and checks this often whether work it waits on finished. */
const SETTLE_PAUSE_MS = 2_000
/** How long a sweep waits for a journal it let go to finish closing before it stamps it: past that, it reads it again. */
const CLOSE_SETTLE_WAIT_MS = 2_000
/** How long after a window last read a conversation `settleBases` reads none in: what the person opens goes first. */
const PERSON_QUIET_MS = 10_000
/**
 * The longest `settleBases` waits for the person's quiet before a journal. Past it the sweep ends and leaves the rest
 * (`deferred`) to the next, which goes on from there: on 2026-11-27 a sweep waited 14 hours behind one conversation,
 * open all that time as host work. A sweep is a few minutes at most, and never stays open on the person's Mac.
 */
const SETTLE_WAIT_MS = 60_000
/**
 * How long a whole history read pages back while windows still wait for their newest pages (`windowsAnswered`), and
 * how long a bulk read-in waits for windows between two journals (`LiveConversations.readIn`): long enough for a
 * window's first answer under a host's start, short enough that one person opening Thread after Thread never stops it.
 */
export const WINDOWS_FIRST_MS = 2_000
/** The sweep, as the host's work is named (`HostWork.run`): who it reads in is counted to it. */
export const SETTLE_WORK = "move journals' copies onto their sessions' records"

/** What `settleBases` did: each journal that kept a copy, how long it took, and why the copy stays when it does. */
export interface SettledBases {
  copies: number
  moved: number
  freed: number
  /**
   * Copies left for the next sweep: their own conversation at work, the person reading past `SETTLE_WAIT_MS`, or the
   * host beginning to stop.
   */
  deferred: number
  ms: number
  journals: { id: string; bytes: number; ms: number; keptBecause?: string }[]
}

type SourcesAccess = Pick<LiveAccess,
  "dependencies" | "admission" | "load" | "loadSliced" | "require" | "resident" | "residents" | "add" | "actor" | "register" |
  "stamp" | "snapshot" | "summaries" | "sameSession" | "flush" | "pending" | "reconcileQuestions" | "scheduleHibernation" |
  "release" | "hasActiveWork" | "isWorking" | "restoreBase">

/**
 * Where each conversation's history comes from and where its native session
 * is: captured from a provider's store, read back when the store moves on,
 * paged further back, and found again when the provider names it anew.
 */
export class LiveSources {
  private readonly access: SourcesAccess
  private readonly captures = new Map<string, Promise<LiveSnapshot>>()
  // Refresh reads an already durable conversation; unlike an initial capture,
  // it must not hold shutdown open while waiting on an external native store.
  private readonly refreshes = new Map<string, Promise<LiveSnapshot>>()
  private readonly baseReads = new WeakMap<Resident, Promise<void>>()
  /** Conversations whose history is read once nothing the person waits on reads one (`readBaseLater`), oldest first. */
  private readonly laterBases = new Set<string>()
  private readingLater: Promise<void> | undefined
  /** History reads the person waits on, under way (`readBase`), and what waits for there to be none. */
  private urgentBaseReads = 0
  private readonly urgentSettled: (() => void)[] = []
  /** A history page read from its session whose merge was overtaken: the next `readBase` merges it without reading again. */
  private readonly pagesRead = new WeakMap<Resident, { source: BaseSource; page: ThreadPage }>()
  private readonly baseHolds = new WeakMap<Resident, Promise<void>>()
  /** Spans of a first session read again by this build (`refreshSpan`), one at a time per conversation. */
  private readonly spanRefreshes = new WeakMap<Resident, Promise<void>>()
  /** Why a history that went on in several sessions keeps its copy though its first session is held: its reading wasn't found exact. */
  private readonly unspanned = new WeakMap<Resident, string>()
  /**
   * Conversations whose session neither its harness nor the record store had
   * when a refresh asked for it: gone, or served only as Mako's archive copy
   * (`ThreadRef.copyOnly`).
   */
  private readonly missing = new WeakSet<Resident>()
  /**
   * What a sweep last found of each journal it may skip: the journal's stamp
   * (`journalStamp`) when it found it without a copy or kept the copy it has,
   * and, for a copy kept for its session's sake (gone from all but the
   * journal, or read again with other turns), the session's stamp then
   * (`sessionStamp`). A write to either asks again.
   */
  private readonly settledAt = new Map<string, { journal: string; session?: { source: BaseSource; stamp: string } }>()
  /** Open journals whose close `remember` waits for, to stamp them by their files then. */
  private readonly watchedClose = new WeakSet<LiveJournal>()
  /** By conversation, the close of a journal a sweep remembered, until it settled: the next sweep stamps after it. */
  private readonly closing = new Map<string, Promise<void>>()
  private settling: Promise<SettledBases> | undefined
  /** Windows' reads of conversations under way (`windowSnapshot`), and when one last began or ended. */
  private personReads = 0
  private personReadAt = -Infinity
  /** Newest pages being read from the sync daemon, by `newestKey`: a window's and its whole read's ask once between them. */
  private readonly newestReads = new Map<string, Promise<ThreadPage | null>>()
  /** Windows waiting for a history's newest page (`newestBase`), and what waits for there to be none (`windowsAnswered`). */
  private windowsAsking = 0
  /** Since when some window has waited for a newest page (`windowsAsking`), and some window has read or waited at all. */
  private askingSince = 0
  private windowsSince = 0
  private readonly windowsQuiet: (() => void)[] = []

  constructor(access: SourcesAccess) {
    this.access = access
  }

  /** The native paths being captured into a journal now. */
  capturing(): IterableIterator<string> {
    return this.captures.keys()
  }

  refreshing(id: string): boolean {
    return this.refreshes.has(id)
  }

  /**
   * `within`: the folder the conversation goes on in here. Records that name a folder outside it (written on a slot of
   * one of the person's own machines, in the slot's clone) are taken as the conversation's in `within`.
   */
  capture(id: string, path: string, within?: string): Promise<LiveSnapshot> {
    this.access.admission.assert()
    z.string().uuid().parse(id)
    const owned = this.access.summaries().find(
      (summary) =>
        summary.threadPath === path || summary.nativePaths?.includes(path)
    )
    if (owned) return Promise.resolve(this.access.require(owned.session.id).snapshot)
    const pending = this.captures.get(path)
    if (pending) return pending
    const work = this.captureNative(id, path, within)
    this.captures.set(path, work)
    void work.finally(() => this.captures.delete(path)).catch(() => {})
    return work
  }

  private async captureNative(id: string, path: string, within?: string): Promise<LiveSnapshot> {
    const { dependencies } = this.access
    const existing = this.access.load(id)
    if (existing) {
      const recorded = existing.snapshot.base?.ref.path ?? existing.snapshot.baseSource?.path
      if (!recorded || !samePlace(recorded, path))
        throw new Error("This conversation ID belongs to another source")
      return existing.snapshot
    }
    const before = await dependencies.checkpoint?.(path)
    const base = await captureNativeHistory(path, dependencies.history)
    if (!base) throw new Error("The source history could not be captured")
    const owned = this.access.summaries().find((summary) =>
      summary.session.harness === base.ref.harness &&
      summary.session.nativeId === base.ref.nativeId &&
      this.access.sameSession(summary.session.id, { harness: base.ref.harness, nativeId: base.ref.nativeId, identity: base.ref.identity, path })
    )
    if (owned) return this.access.require(owned.session.id).snapshot
    const after = await dependencies.checkpoint?.(path, base.ref.harness)
    const checkpoint = before === after ? after : undefined
    const snapshot: LiveSnapshot = {
      session: {
        id,
        harness: base.ref.harness,
        nativeId: base.ref.nativeId,
        settings: base.ref.settings,
        cwd: within !== undefined && !insideFolder(base.ref.cwd, within) ? within : (base.ref.cwd ?? ""),
        title: base.ref.title,
        status: "ready",
        connection: "disconnected",
        modes: [],
        currentMode: null,
        configOptions: [],
      },
      revision: 0,
      createdAt: Date.now(),
      threadPath: path,
      base,
      blocks: [],
      permissions: [],
      requests: [],
      control: {
        merges: [],
        activeBindingId: id,
        bindings: [
          {
            id,
            provider: base.ref.harness,
            nativeId: base.ref.nativeId,
            path,
            checkpoint,
            tuning: base.ref.settings,
            coveredBlocks: 0,
            includesBase: true,
          },
        ],
        transfers: [],
      },
    }
    const journal = new LiveJournal(dependencies.root, id)
    try {
      await journal.writeAhead(base)
      journal.commit(snapshot)
    } catch (error) {
      journal.close()
      throw error
    }
    this.access.add(residentOf(snapshot, journal))
    this.access.register(snapshot, this.access.actor())
    try { await this.access.reconcileQuestions(this.access.require(id)) } catch (error) {
      hostLog("live", "native question import deferred", { conversation: id, error: errorMessage({ error }) })
    }
    void this.holdBase(this.access.require(id))
    return this.access.require(id).snapshot
  }

  /**
   * Reads the history the journal names by `baseSource` instead of keeping:
   * once per resident, from the view an earlier build decoded when there is
   * one (refresh reads it again for this build), else from the session, or
   * the record store when its harness no longer has it. Every route that
   * tells a harness something new waits for it, so the session is still the
   * history the live blocks continue when it is read.
   */
  readBase(resident: Resident): Promise<void> {
    return this.readBaseAs(resident, true)
  }

  /**
   * `readBase` for a conversation read in for work of its own (resuming Fins, a restart's cut turns, a sweep) rather
   * than for something the person waits on: queued, and read one at a time while no history the person waits on is
   * being read (a window's, a message's: `readBase`). One let go before its turn, or whose history was read meanwhile,
   * is passed over. A host starting on 2026-12-02 read 45 Fins' journals in to resume them, each reading its whole
   * history from the sync daemon at once beside the windows' own (35 let go again before their reads ended), and the
   * windows waited 5 to 32 s for histories that read in under a second at rest.
   */
  readBaseLater(resident: Resident): void {
    if (!baseUnread(resident.snapshot) || this.baseReads.has(resident)) return
    this.laterBases.add(resident.snapshot.session.id)
    this.pumpLater()
  }

  cancelLaterRead(id: string): void {
    this.laterBases.delete(id)
  }

  private pumpLater(): void {
    // Started after this turn of the loop: a window that read the conversation in reads its history first.
    this.readingLater ??= new Promise((resolve) => setImmediate(resolve)).then(() => this.readLater()).finally(() => {
      this.readingLater = undefined
      if (this.laterBases.size) this.pumpLater()
    })
  }

  private async readLater(): Promise<void> {
    // A window can keep the queue waiting through many unloads. Keep no journal or snapshot alive for its turn.
    while (this.laterBases.size) {
      while (this.urgentBaseReads > 0) await new Promise<void>((resolve) => this.urgentSettled.push(resolve))
      if (this.access.admission.closed) {
        this.laterBases.clear()
        return
      }
      const id = this.laterBases.values().next().value
      if (id === undefined) return
      this.laterBases.delete(id)
      const resident = this.access.resident(id)
      if (!resident) continue
      await this.readBaseAs(resident, false).catch(() => undefined)
    }
  }

  /** `urgent`: something the person waits on asked (`readBase`); background reads wait for every one (`readBaseLater`). */
  private readBaseAs(resident: Resident, urgent: boolean): Promise<void> {
    if (!baseUnread(resident.snapshot)) return Promise.resolve()
    const running = this.baseReads.get(resident)
    if (running) return running
    if (urgent) this.urgentBaseReads += 1
    const work = this.readBaseNow(resident).finally(() => {
      this.baseReads.delete(resident)
      if (!urgent || --this.urgentBaseReads > 0) return
      for (const settled of this.urgentSettled.splice(0)) settled()
    })
    this.baseReads.set(resident, work)
    return work
  }

  /**
   * `stale`: the base read before, by an earlier build's decoder, which this reads again by this build's and replaces
   * (`refreshSpan`); without it, the base still to be read. Read again, a failure leaves the base as it was.
   */
  private async readBaseNow(resident: Resident, stale?: ThreadPage): Promise<void> {
    const { dependencies } = this.access
    const id = resident.snapshot.session.id
    const source = resident.snapshot.baseSource
    if (!source) return
    const started = performance.now()
    const replacing = stale ?? null
    // A page read before and not yet merged (its merge kept being overtaken) is merged again, not read again: a queued
    // message waited on a whole history read on every drain.
    const kept = stale ? undefined : this.pagesRead.get(resident)
    let page: ThreadPage | null = kept?.source === source ? kept.page : null
    let failure: string | undefined
    for (const wait of page ? [] : [...BASE_READ_RETRIES, undefined]) {
      try {
        const path = await this.locate(source)
        // Its newest page is the one a window opening it asks for too: asked once between them. The pages before it
        // wait for every window's newest page (`windowsAnswered`).
        const staleHistory = dependencies.staleHistory
        page = (!stale && staleHistory && await captureNativeHistory(path, (at, before) => this.historyPage(at, before, staleHistory, true))) ||
          await captureNativeHistory(path, (at, before) => this.historyPage(at, before, dependencies.history, false))
        failure = page ? undefined : "Neither its harness nor Mako's record store has this session any more."
        // A span of its session: as it begins now, else as Mako had captured it when the journal let its copy go.
        const span = source.span
        if (span) {
          const asOf = dependencies.historyAsOf
          const pinned = (page && spanOf(page, span)) ??
            (asOf ? await captureNativeHistory(path, (at, before) => asOf(at, span.heldAt, before)).then((read) => read && spanOf(read, span)) : null)
          if (pinned) page = pinned
          else {
            page = null
            failure = "Its session has been rewritten since this conversation went on in another, and Mako's records don't hold the part it continues as it was."
          }
        }
        break
      } catch (error) {
        failure = errorMessage({ error })
        if (wait === undefined || this.access.admission.closed) break
        await new Promise((resolve) => setTimeout(resolve, wait))
      }
    }
    if (page && (page.ref.harness !== source.harness || page.ref.nativeId !== source.nativeId)) {
      failure = "The session at its path is another one now."
      page = null
    }
    if (this.access.resident(id) !== resident || (resident.snapshot.base ?? null) !== replacing || resident.snapshot.baseSource !== source) return
    const ms = Math.round(performance.now() - started)
    if (!page && stale) {
      hostLog("live", "a conversation's history stays as an earlier build read it", { conversation: id, harness: source.harness, ms, error: failure })
      return
    }
    if (!page) {
      hostWarn("live", "a conversation's history could not be read from its session", { conversation: id, harness: source.harness, ms, error: failure })
      resident.snapshot = { ...resident.snapshot, historyFailure: failure }
    } else {
      hostLog("live", stale ? "history read again from its session by this build" : "history read from its session", {
        conversation: id, harness: source.harness, ms, entries: page.entries.length,
        translator: page.translator ?? "none", restored: page.ref.archived === true, ...stale && { was: stale.translator ?? "none" },
      })
      for (let attempt = 1; ; attempt++) {
        const snapshot = resident.snapshot
        const recordStart = recordLiveStart(snapshot)
        // The record holds a fork's inherited turns as its harness copied them; its parent's history gives them back what the parent's stream said.
        const inherited = recordStart && isFork(snapshot) ? await this.parentHistory(snapshot) : undefined
        // The merge reads every block it covers; paged ones are read back first, between other work.
        const blocks = await readBack(snapshot.blocks.slice(0, snapshot.baseCoveredBlocks ?? 0))
        // A slice at a time: a history of 150MB merged in one stretch held the loop for a third of a second.
        const merged = await inSlices(mergedBaseSteps(page, blocks, snapshot.baseCoveredBlocks ?? 0, recordStart, { inherited, cutOff: cutOffRequests(snapshot.requests) }))
        if (this.access.resident(id) !== resident || (resident.snapshot.base ?? null) !== replacing || resident.snapshot.baseSource !== source) return
        // What changed meanwhile (the blocks paged, a turn streaming past them) keeps the merge, unless it changed what was merged.
        const now = resident.snapshot
        if (now !== snapshot && !sameMergeInputs(snapshot, now)) {
          if (attempt < MERGE_ATTEMPTS) continue
          // Merged when the history is next needed (`readBase`), from the page read now; read again, at the next refresh.
          if (!stale) this.pagesRead.set(resident, { source, page })
          hostLog("live", "what a conversation's history merges with kept changing while it merged", { conversation: id, attempts: attempt })
          return
        }
        this.pagesRead.delete(resident)
        // A memory sweep drops this page. Restoring it advances the window's revision.
        // Review still verifies the underlying native record and the journal independently.
        const inheritedChanged = recordStart !== undefined && snapshot.baseSupplied !== merged.supplied
        if (!stale && !inheritedChanged && baseUnread(now) && !now.historyFailure && !source.span &&
          now.control?.bindings.length === 1 && page.ref.path === source.path && !page.unread?.length &&
          page.entries.length === page.total && baseKeptBecause({ ...now, base: merged.base }) === null) {
          this.access.restoreBase(resident, merged.base)
          break
        }
        resident.snapshot = {
          ...now, base: merged.base, historyFailure: undefined,
          // Read again, the inherited turns hold what the parent's history gives them now, or nothing when it gives none.
          ...inheritedChanged && {
            baseLiveStart: merged.liveStart ?? recordStart, baseSupplied: merged.supplied ?? (snapshot.baseSupplied === undefined ? undefined : 0),
          },
        }
        break
      }
    }
    this.access.flush(resident)
  }

  /**
   * A conversation that went on in more than one session shows a span of its first as its history
   * (`BaseSource.span`), read back when it loads, where an earlier build's view of that session answers first
   * (`staleHistory`). A refresh reads a session again only while one session holds every live block, so that span
   * stayed as the earlier build's decoder read it until the conversation was read in again. Now, once the session's
   * newest page as this build serves it names another decoder of its harness than the span's (`translator`, each
   * harness's own), the span is read again by this build and replaces it; a span read by this build's decoder is
   * not read again. In the background: whatever waits on the history has the span it read, and the next revision
   * says the history changed.
   */
  refreshSpan(resident: Resident): Promise<void> {
    const running = this.spanRefreshes.get(resident)
    if (running) return running
    const work = this.refreshSpanNow(resident).catch((error) => {
      hostLog("live", "a span of a conversation's first session wasn't read again", { conversation: resident.snapshot.session.id, error: errorMessage({ error }) })
    }).finally(() => this.spanRefreshes.delete(resident))
    this.spanRefreshes.set(resident, work)
    return work
  }

  private async refreshSpanNow(resident: Resident): Promise<void> {
    const { baseSource: source, base } = resident.snapshot
    if (!source?.span || !base) return
    const latest = await this.access.dependencies.history(await this.locate(source))
    if (!latest || latest.ref.harness !== source.harness || latest.ref.nativeId !== source.nativeId || latest.translator === base.translator) return
    if (this.access.resident(resident.snapshot.session.id) !== resident || resident.snapshot.base !== base || resident.snapshot.baseSource !== source) return
    await this.readBaseNow(resident, base)
  }

  /**
   * The history fork `snapshot` went on from, as its parent shows it now
   * (`forkHistory`). Undefined, with a line in the host log, when its parent
   * is gone or no longer holds that point; its record then stands alone for
   * the turns it inherited.
   */
  private async parentHistory(snapshot: LiveSnapshot): Promise<readonly Entry[] | undefined> {
    const ancestry = snapshot.control?.ancestry
    if (ancestry?.kind !== "fork") return undefined
    const loaded = Boolean(this.access.resident(ancestry.parentId))
    const parent = await this.access.loadSliced(ancestry.parentId).catch(() => undefined)
    try {
      if (!parent) throw new Error("its parent's journal can't be opened")
      await this.readBase(parent)
      return await readBack(forkHistory(parent.snapshot, ForkPointSchema.parse(JSON.parse(ancestry.point))))
    } catch (error) {
      hostLog("live", "a fork's inherited turns read as its record has them", { conversation: snapshot.session.id, parent: ancestry.parentId, error: errorMessage({ error }) })
      return undefined
    } finally {
      if (parent && !loaded) this.access.release(ancestry.parentId)
    }
  }

  /**
   * Drops the journal's copy of an idle conversation's base once its
   * session's records are in the record store, so the history can be read
   * again from them whatever its harness does with its own.
   */
  holdBase(resident: Resident): Promise<void> {
    const running = this.baseHolds.get(resident)
    if (running) return running
    const work = this.holdBaseNow(resident).finally(() => this.baseHolds.delete(resident))
    this.baseHolds.set(resident, work)
    return work
  }

  private async holdBaseNow(resident: Resident): Promise<void> {
    const snapshot = resident.snapshot
    const base = snapshot.base
    const hold = this.access.dependencies.holdHistory
    const source = base && sourceOfPage(base)
    if (!hold || !base || !source || snapshot.baseSource || baseKeptOnceHeld(snapshot) !== null) return
    const id = snapshot.session.id
    const path = await this.locate(source)
    const held = await hold(path).catch((error) => {
      hostLog("live", "a session's records could not be held; its journal keeps the history", { conversation: id, harness: source.harness, error: errorMessage({ error }) })
      return false
    })
    if (!held) {
      // A session its harness has deleted, which the store never took: the journal's copy is all that's left. The
      // catalog may still serve Mako's archive copy of it (`ThreadRef.copyOnly`), which no capture can take either.
      const read = await this.access.dependencies.history(path).catch(() => null)
      if (!read || read.ref.copyOnly) this.missing.add(resident)
      return
    }
    const heldAt = Date.now()
    // Gone on in more than one session, its history is part of the first: read back and found exact before the copy goes.
    const spanned = (snapshot.control?.bindings.length ?? 0) > 1
    const proven = spanned ? await this.provenSpan(snapshot, base, path, heldAt) : undefined
    const span = proven && "span" in proven ? proven.span : undefined
    if (proven && "why" in proven) this.unspanned.set(resident, proven.why)
    const now = resident.snapshot
    if (this.access.resident(id) !== resident || now.base !== base || now.baseSource || (spanned && !span)) return
    resident.snapshot = { ...now, baseSource: { ...source, path, ...span && { span } } }
    this.access.flush(resident)
    hostLog("live", "history kept by its session's records instead of the journal", { conversation: id, harness: source.harness, entries: base.entries.length, span: span?.entries })
  }

  /**
   * The span of its session a conversation's history is, when the session
   * read now begins with it: the record's entries the history holds, which
   * merged with the live blocks as the journal merged them give the history
   * it keeps, turn for turn (`sameTurns`). A newer decoder may name or cite
   * them otherwise, as it may any history it reads again. Why not, with a
   * line in the host log, when they don't, and the journal keeps its copy.
   */
  private async provenSpan(snapshot: LiveSnapshot, base: ThreadPage, path: string, heldAt: number): Promise<{ span: BaseSpan } | { why: string }> {
    const id = snapshot.session.id
    const keep = (why: string) => {
      hostLog("live", "a history that went on in several sessions keeps its copy", { conversation: id, why })
      return { why }
    }
    if (isFork(snapshot) && (snapshot.baseSupplied ?? 0) > 0) return keep("a fork whose inherited turns its parent's history adds to")
    const read = await captureNativeHistory(path, this.access.dependencies.history).catch(() => null)
    if (!read || read.entries.length < base.total) return keep("its session no longer holds what the history read")
    const entries = read.entries.slice(0, base.total)
    const span: BaseSpan = { entries: base.total, ids: spanIds(entries), heldAt }
    const blocks = await readBack(snapshot.blocks.slice(0, snapshot.baseCoveredBlocks ?? 0))
    const rebuilt = await inSlices(mergedBaseSteps({ ...read, entries, total: base.total, hasEarlier: false }, blocks, snapshot.baseCoveredBlocks ?? 0, recordLiveStart(snapshot), { cutOff: cutOffRequests(snapshot.requests) }))
    return await inSlices(sameTurns(rebuilt.base.entries, base.entries)) ? { span } : keep("its session, read again, holds other turns than the history it keeps")
  }

  /**
   * A passive look at a record that covers the whole stream. Merge a consistent reading with the same cut-offs
   * as a resident. A repeat still asks the current decoder for the newest page before trusting that merge.
   */
  async passiveBase(snapshot: LiveSnapshot, journal: ColdJournal, prior?: ThreadPage): Promise<ThreadPage | null> {
    const source = snapshot.baseSource
    if (!source) return null
    if (snapshot.baseLiveStart === undefined) {
      // A record-only view keeps paging backwards independently. Revalidate the original newest page alone.
      const newest = await this.newestBase(source)
      if (!newest || !prior) return newest
      const entries = await sharedEntries(prior.entries, newest.entries)
      return samePage(prior, { ...newest, entries }) ? prior : null
    }
    try {
      const path = await this.locate(source)
      const read = (before?: number) => this.historyPage(path, before, this.access.dependencies.history, false)
      const latest = await read()
      if (!latest || latest.preview || latest.unread?.length || latest.ref.path !== path ||
          latest.ref.harness !== source.harness || latest.ref.nativeId !== source.nativeId) return null
      if (prior) {
        if (latest.translator !== prior.translator || nativeHistoryRevision(latest) !== nativeHistoryRevision(prior)) return null
        if (latest.checkpoint !== undefined) return prior
      }
      const page = await captureNativeHistory(path, async (_, before) => {
        if (before === undefined) return latest
        const earlier = await read(before)
        return earlier && earlier.ref.harness === source.harness && earlier.translator === latest.translator &&
          !earlier.preview && !earlier.unread?.length ? earlier : null
      })
      if (!page || page.start !== 0 || page.entries.length !== page.total || !journal.current()) return null
      const stopping = () => this.access.admission.closed
      const blocks = await inSlices(journal.stream(), undefined, stopping)
      const merged = await inSlices(mergedBaseSteps(page, blocks, journal.length, snapshot.baseLiveStart,
        { cutOff: cutOffRequests(snapshot.requests) }), undefined, stopping)
      if (!prior) return merged.base
      const entries = await sharedEntries(prior.entries, merged.base.entries)
      return samePage(prior, { ...merged.base, entries }) ? prior : null
    } catch {
      // A missing or changing history goes through the resident's refresh and recovery checks.
      return null
    }
  }

  /**
   * The newest page of a conversation's history as its session's record holds it, for a window's cold view: as
   * `readBaseNow` reads it (an earlier build's view of the unchanged record first), but one page, not every one. Null
   * when the record can't be read, or holds another session now; the window then reads the conversation in.
   */
  async newestBase(source: BaseSource): Promise<ThreadPage | null> {
    const { dependencies } = this.access
    this.windowsBegin()
    this.windowsAsking += 1
    try {
      const path = await this.locate(source)
      const staleHistory = dependencies.staleHistory
      const page = (staleHistory && await this.historyPage(path, undefined, staleHistory, true)) || await this.historyPage(path, undefined, dependencies.history, false)
      return page && page.ref.harness === source.harness && page.ref.nativeId === source.nativeId ? page : null
    } catch {
      return null
    } finally {
      this.windowsAsking -= 1
      this.windowsChanged()
    }
  }

  /**
   * A page of the session at `path`, by `read` (`stale`: an earlier build's view). Its newest page is read once for
   * everyone asking for it meanwhile: a window opening a conversation and the whole read that window starts asked the
   * sync daemon for the same page twice, so 16 windows opening at once made 32 asks. A page before it waits for every
   * window's newest page (`windowsAnswered`): 16 whole reads paging back at once queued each window's newest page behind
   * their own.
   */
  private async historyPage(path: string, before: number | undefined, read: (path: string, before?: number) => Promise<ThreadPage | null>, stale: boolean): Promise<ThreadPage | null> {
    if (before !== undefined) {
      await this.windowsAnswered()
      return await read(path, before)
    }
    // By path alone: `read` takes no time, so a page as Mako had captured it (`historyAsOf`) is never read through here.
    const key = `${stale ? "stale" : "fresh"}\n${path}`
    const running = this.newestReads.get(key)
    if (running) return await running
    const reading = read(path).finally(() => this.newestReads.delete(key))
    this.newestReads.set(key, reading)
    return await reading
  }

  /**
   * Resolves once no window waits for a history's newest page (`newestBase`), or once windows have waited
   * `WINDOWS_FIRST_MS` since they began: a window whose page never comes, or a person opening Thread after Thread,
   * holds whole reads back that long at most, not that long for each page.
   */
  windowsAnswered(): Promise<void> {
    return this.windowsQuietFor(() => this.windowsAsking === 0, () => this.askingSince)
  }

  /** `windowsAnswered`, and no window reading a conversation in either (`windowSnapshot`): what bulk read-ins wait for. */
  windowsDone(): Promise<void> {
    return this.windowsQuietFor(() => this.windowsAsking === 0 && this.personReads === 0, () => this.windowsSince)
  }

  private windowsBegin(): void {
    const now = performance.now()
    if (this.windowsAsking === 0) this.askingSince = now
    if (this.windowsAsking === 0 && this.personReads === 0) this.windowsSince = now
  }

  private windowsQuietFor(quiet: () => boolean, since: () => number): Promise<void> {
    const due = () => since() + WINDOWS_FIRST_MS - performance.now()
    if (quiet() || due() <= 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let queued = false
      const check = () => {
        queued = false
        if (timer) clearTimeout(timer)
        const left = due()
        if (quiet() || left <= 0) return resolve()
        // Not unref'd: the work waiting here is what keeps the host going, and the wait is bounded.
        timer = setTimeout(check, left)
        if (!queued) {
          queued = true
          this.windowsQuiet.push(() => { if (queued) check() })
        }
      }
      check()
    })
  }

  private windowsChanged(): void {
    for (const wait of this.windowsQuiet.splice(0)) wait()
  }

  /** Where `source`'s session is now, by its identity; its harness may have moved it, as Codex compresses an idle rollout in place. */
  private located(source: BaseSource): string {
    return bindingPath(this.access.dependencies, { harness: source.harness, nativeId: source.nativeId }, source.path) ?? source.path
  }

  /** `located`, off the thread, for whatever goes on to read the session's history: a window opening or a sweep asks often. */
  private async locate(source: BaseSource): Promise<string> {
    const path = this.access.dependencies.nativePath?.({ harness: source.harness, nativeId: source.nativeId, nativePath: source.path }) ?? source.path
    return await findRecordPath(path) ?? path
  }

  /**
   * Moves journals that still keep a copy of their history onto their
   * sessions' records (`holdBase`), newest first and one at a time, a pause
   * apart; one whose own conversation is at work waits for the next sweep,
   * and none goes while the person reads. One whose session is gone, or whose live blocks continue a
   * reading only it has, keeps its copy as the history it shows. A journal
   * unchanged since a sweep found it without a copy, or keeping its copy for
   * a reason of its own, is skipped, as is one kept for its session's sake
   * while that session is unchanged too; one sweep runs at a time.
   */
  settleBases(pauseMs = SETTLE_PAUSE_MS, waitMs = SETTLE_WAIT_MS): Promise<SettledBases> {
    const work = this.access.dependencies.work
    this.settling ??= (work?.run ? work.run(SETTLE_WORK, () => this.settleNow(pauseMs, waitMs)) : this.settleNow(pauseMs, waitMs)).finally(() => { this.settling = undefined })
    return this.settling
  }

  /**
   * The journal's file and its write-ahead log as they stand: a write to either changes it. An empty log holds no
   * write, and a reader makes one as it opens the journal (a read-only open of a WAL journal creates it, and the
   * hourly rewind budget reads every journal), so an empty log stamps as none: stamped by its time, the sweep found
   * every journal it remembered changed and read its 24 copies in again every 15 minutes.
   * One this host holds open stamps as what it has written (`LiveJournal.writeStamp`): its files change with no write
   * as a checkpoint moves its log into it, which landed after the stamp and had the sweep read it in again.
   */
  private journalStamp(id: string): string {
    const open = this.access.resident(id)?.journal
    if (open) return `open:${open.writeStamp()}`
    const { root } = this.access.dependencies
    const at = (path: string) => { try { const info = statSync(path); return info.size ? `${info.mtimeMs}/${info.size}` : "0" } catch { return "0" } }
    return `${at(join(root, `${id}.sqlite`))}:${at(join(root, `${id}.sqlite-wal`))}`
  }

  /**
   * The session's file where it is now (`located`), as it stands: its harness
   * writing it, moving it or deleting it, or giving a deleted one back,
   * changes it. A store of many sessions (`sessions.db#id`) stamps as gone.
   */
  private sessionStamp(source: BaseSource): string {
    const path = this.located(source)
    try {
      const info = statSync(path)
      return `${path}:${info.size}:${info.mtimeMs}`
    } catch {
      return `${path}:gone`
    }
  }

  /**
   * Remembers what a sweep found of a journal, as `stamp` stands. One still open, which the sweep couldn't let go (a
   * window had it, or work came), stamps as what it has written; once it closes having written nothing more, the
   * stamp becomes its files' as its close left them. Kept as the open stamp, the next sweep found it changed and read
   * it in again with nothing new (gate 24 on Linux, 2026-12-08). Written to, or opened again before its close tidied
   * its file, it is read again. One let go whose close waits on its paged entries (`closing`) is stamped by its files
   * before that close's checkpoint touches them, so it too is stamped again once the close settled: stamped only then,
   * the next sweep read it in again with nothing new (gate 24, 2026-12-08, again).
   */
  private remember(id: string, settled: { journal: string; session?: { source: BaseSource; stamp: string } }, closing?: LiveJournal): void {
    this.settledAt.set(id, settled)
    const journal = this.access.resident(id)?.journal ?? closing
    // Watched once per opening, however many sweeps remember it meanwhile.
    if (!journal || this.watchedClose.has(journal)) return
    this.watchedClose.add(journal)
    const watched = journal.closedAndReleased().then(() => {
      const now = this.settledAt.get(id)
      if (now?.journal !== settled.journal) return
      if (journal.tidyingCancelled || (now.journal.startsWith("open:") && `open:${journal.writeStamp()}` !== now.journal)) this.settledAt.delete(id)
      else this.settledAt.set(id, { ...now, journal: this.journalStamp(id) })
    }).finally(() => {
      if (this.closing.get(id) === watched) this.closing.delete(id)
    })
    this.closing.set(id, watched)
  }

  private async settleNow(pauseMs: number, waitMs: number): Promise<SettledBases> {
    const { root } = this.access.dependencies
    const started = performance.now()
    const copies: { id: string; bytes: number; changed: number }[] = []
    // One slice's time for the journals together: a journal with no copy is measured within its own slice, so awaiting
    // each alone never left the thread, and a few hundred of them, each opened and its base row read, held it 136 ms.
    let until = performance.now() + SLICE_MS
    for (const id of journalIds(root)) {
      if (performance.now() >= until) {
        await sliceTurn()
        until = performance.now() + SLICE_MS
      }
      try {
        // A journal let go whose close hasn't settled yet is stamped once it has, as `remember` restamps it then.
        const closing = this.closing.get(id)
        if (closing && !this.access.resident(id)) await Promise.race([closing, new Promise((resolve) => setTimeout(resolve, CLOSE_SETTLE_WAIT_MS))])
        const stamp = this.journalStamp(id)
        const settled = this.settledAt.get(id)
        if (settled?.journal === stamp && (!settled.session || this.sessionStamp(settled.session.source) === settled.session.stamp)) continue
        // Summed a slice at a time: a copy of 150MB measured at once held the loop for 150ms.
        const bytes = await inSlices(copiedBaseBytesSteps(root, id))
        if (!bytes) this.remember(id, { journal: stamp })
        else copies.push({ id, bytes, changed: statSync(join(root, `${id}.sqlite`)).mtimeMs })
      } catch (error) {
        hostWarn("live", "a journal's copy of its history could not be measured", { conversation: id, error: errorMessage({ error }) })
      }
    }
    copies.sort((a, b) => b.changed - a.changed)
    const journals: SettledBases["journals"] = []
    let deferred = 0
    for (const [index, { id, bytes }] of copies.entries()) {
      // A window reading a conversation goes first: each journal read in here weighs on the memory what it opens holds,
      // and its session's read waits on the same catalog. Waited on only so long: what is left goes in the next sweep.
      // A conversation at work keeps its own copy until a sweep finds it quiet; the others go meanwhile, a pause apart.
      // Waiting for no work anywhere left every copy where it was on a Mac whose Fins always run: 35 deferred at every
      // sweep from 2026-11-28 on, none moved.
      const busy = () => this.personReading(pauseMs ? PERSON_QUIET_MS : 0)
      const waitUntil = performance.now() + waitMs
      while (!this.access.admission.closed && busy() && performance.now() < waitUntil)
        await new Promise((resolve) => setTimeout(resolve, Math.min(SETTLE_PAUSE_MS, pauseMs || 50, Math.max(1, waitUntil - performance.now()))))
      if (this.access.admission.closed || busy()) {
        deferred += copies.length - index
        break
      }
      if (this.access.isWorking(id)) {
        deferred += 1
        continue
      }
      const began = performance.now()
      const loaded = Boolean(this.access.resident(id))
      const resident = await this.access.loadSliced(id).catch(() => undefined)
      if (!resident) {
        journals.push({ id, bytes, ms: Math.round(performance.now() - began), keptBecause: "Mako could not open its journal" })
        this.settledAt.set(id, { journal: this.journalStamp(id) })
        continue
      }
      // The session as it stands before it is read: one that changes while the sweep reads it is asked again.
      const base = resident.snapshot.base
      const source = base ? sourceOfPage(base) : undefined
      const sessionBefore = source && { source, stamp: this.sessionStamp(source) }
      let keptBecause: string | null
      // A reason of the journal's own holds until it changes; one of its session's (gone from all but the journal, or
      // read again with other turns) until either changes; a hold the record store refused is asked again next time.
      let ownReason = false
      let sessionReason = false
      try {
        // A conversation whose last turn ended before this build took coverage then may not have taken it: it does now.
        await this.checkpointIdle(resident)
        await this.refreshedSnapshot(id)
        await this.holdBase(resident)
        const onceHeld = baseKeptOnceHeld(resident.snapshot)
        const unspanned = this.unspanned.get(resident)
        keptBecause = baseKeptBecause(resident.snapshot) && (onceHeld ?? unspanned ?? baseKeptBecause(resident.snapshot))
        sessionReason = onceHeld === null && unspanned !== undefined
        // Gone from its harness, and never captured: the journal's copy is all that's left of it.
        if (keptBecause && !resident.snapshot.baseSource && this.missing.has(resident)) {
          keptBecause = "its session is gone from its harness, and Mako's records never held it: the copy is all there is"
          sessionReason = true
        }
        ownReason = onceHeld !== null
      } catch (error) {
        keptBecause = errorMessage({ error })
        hostWarn("live", "a journal's history stays in it", { conversation: id, error: keptBecause })
      }
      let unchanged = true
      let closing: LiveJournal | undefined
      if (!loaded) {
        if (!this.access.release(id)) hostLog("live", "a journal the sweep opened stays open; it compacts when it is let go", { conversation: id })
        else if (!resident.journal.pagedCount()) {
          // Checkpoint release can still change the DB/WAL timestamps. Stamp after it, as the old synchronous close
          // did, but never remember an old reason if another opener took this file while we waited. Paged entries
          // may still be held by this frame, so those keep their existing deferred-close behavior.
          await resident.journal.released()
          unchanged = !resident.journal.tidyingCancelled
        } else closing = resident.journal
      }
      const settled: SettledBases["journals"][number] = { id, bytes, ms: Math.round(performance.now() - began) }
      if (keptBecause) settled.keptBecause = keptBecause
      if (!unchanged) this.settledAt.delete(id)
      else if (keptBecause && ownReason) this.remember(id, { journal: this.journalStamp(id) }, closing)
      else if (keptBecause && sessionReason && sessionBefore) this.remember(id, { journal: this.journalStamp(id), session: sessionBefore }, closing)
      journals.push(settled)
      if (pauseMs && index < copies.length - 1) await new Promise((resolve) => setTimeout(resolve, pauseMs))
    }
    const why = new Map<string, number>()
    let freed = 0
    for (const journal of journals) {
      if (journal.keptBecause) why.set(journal.keptBecause, (why.get(journal.keptBecause) ?? 0) + 1)
      else freed += journal.bytes
    }
    const moved = journals.filter((journal) => !journal.keptBecause).length
    const ms = Math.round(performance.now() - started)
    if (copies.length)
      hostLog("live", "journals moved onto their sessions' records", {
        // `ms` counts the pauses between journals and the waits for work to end; `workMs` only the journals' own.
        copies: copies.length, moved, kept: journals.length - moved, freed, ms, workMs: journals.reduce((sum, journal) => sum + journal.ms, 0),
        ...deferred && { deferred },
        why: [...why].map(([reason, count]) => `${count}: ${reason}`).join("; ") || undefined,
      })
    return { copies: copies.length, moved, freed, deferred, ms, journals }
  }

  /** Observe native history independently of whether another client owns execution.
   * A single binding records which retained live blocks its native store covers. */
  async refreshCompletedCut(id: string, request: LiveRequest): Promise<boolean> {
    let applied = false
    await this.refreshedSnapshot(id, { request, applied: () => { applied = true } })
    return applied
  }

  async refreshCompaction(resident: Resident, recovery: CompactionRecovery): Promise<boolean> {
    let applied = false
    await this.refreshedSnapshot(resident.snapshot.session.id, undefined, { id: recovery.id, bindingId: recovery.bindingId, applied: () => { applied = true } })
    return applied
  }

  /**
   * What a window opening conversation `id` is answered with: `refreshedSnapshot`, unless its history is still to be
   * read from its session (`readBase`), which reads every page of it and merges it whole: seconds for a long one, and
   * the window showed nothing meanwhile (13 to 18 s for 15 to 23 thousand entries, 2026-11-19). Then the window is
   * answered as soon as the newest page is read (`newestBase`), as a cold view of it is; the whole read goes on, and
   * once it lands the conversation's next revision says its history changed, which the window reads again.
   */
  async windowSnapshot(id: string): Promise<LiveSnapshot | null> {
    this.windowsBegin()
    this.personReads += 1
    this.personReadAt = performance.now()
    try {
      const resident = this.access.resident(id) ? this.access.load(id) : await this.access.loadSliced(id)
      if (!resident) return null
      const source = resident.snapshot.baseSource
      if (!source || !baseUnread(resident.snapshot)) return await this.refreshedSnapshot(id)
      const whole = this.refreshedSnapshot(id)
      // Whichever comes first: a history read whole from a view at hand is as quick as its newest page.
      type First = { snapshot: LiveSnapshot | null } | { page: ThreadPage } | undefined
      const first = await Promise.race<First>([
        whole.then((snapshot) => ({ snapshot }), () => undefined),
        this.newestBase(source).then((page): First | Promise<First> => (page ? { page } : whole.then((snapshot) => ({ snapshot })))),
      ])
      if (!first) return await whole
      if ("snapshot" in first) return first.snapshot
      void whole.catch(() => undefined)
      // Read whole meanwhile, or another conversation now: answered as it stands.
      if (this.access.resident(id) !== resident || !baseUnread(resident.snapshot) || resident.snapshot.baseSource !== source) return await whole
      hostLog("live", "a window shows a history's newest page while the rest is read", { conversation: id, harness: source.harness, entries: first.page.entries.length, of: first.page.total })
      return { ...this.access.stamp(resident.snapshot), base: first.page }
    } finally {
      this.personReads -= 1
      this.personReadAt = performance.now()
      this.windowsChanged()
    }
  }

  /** Whether a window read a conversation within `ms`, or is reading one: background work waits for it. */
  personReading(ms: number): boolean {
    return this.personReads > 0 || performance.now() - this.personReadAt < ms
  }

  async refreshedSnapshot(id: string, completion?: { request: LiveRequest; applied(): void }, recovery?: { id: string; bindingId: string; applied(): void }): Promise<LiveSnapshot | null> {
    // A window opening a conversation only on disk reads it in a slice at a time; one in memory is read on now.
    const resident = this.access.resident(id) ? this.access.load(id) : await this.access.loadSliced(id)
    if (!resident) return null
    if (baseUnread(resident.snapshot)) {
      await this.readBase(resident)
      if (this.access.resident(id) !== resident) return this.access.snapshot(id)
    }
    // A span of a first session an earlier build's decoder read is read again by this build's, after this answers.
    if (resident.snapshot.baseSource?.span && resident.snapshot.base) void this.refreshSpan(resident)
    try {
      const catchup = this.access.reconcileQuestions(resident)
      if (catchup) await catchup
    } catch (error) {
      hostLog("live", "native question refresh deferred", { conversation: id, error: errorMessage({ error }) })
    }
    this.access.flush(resident)
    // A block the session said while it was quiet stands past what its record covers. A harness that writes a block
    // before it says it can have had its record read in between, so the base holds it already, and it showed twice. The
    // blocks the base holds, up to the first it doesn't, are covered now, by the base and the record alike, in one step
    // with nothing awaited between the check and the cover (`heldByBase`); the rest stand after the base, as before.
    // While a read is in flight the cover waits: it changes the conversation under that read, which would then never
    // land, and a compaction recovery's would wait 30 s for the next. Every read is begun by a refresh that found none
    // in flight, and covered first unless it's a completion's or a recovery's, which cover every block themselves; so
    // the cover lands at the latest with the first refresh after the read in flight ends.
    if (!completion && !recovery && !this.refreshes.has(id)) {
      const held = heldByBase(resident)
      if (held !== undefined) {
        resident.snapshot = coveredTo(resident.snapshot, held)
        this.access.flush(resident)
      }
    }
    const base = resident.snapshot.base
    const bindings = resident.snapshot.control?.bindings ?? []
    const recovering = Boolean(recovery && resident.snapshot.control?.compactionRecovery?.id === recovery.id &&
      resident.snapshot.control.activeBindingId === recovery.bindingId && resident.snapshot.control.compactionRecovery.state.kind === "reconcile")
    const binding = recovering ? activeBinding(resident) : bindings.length === 1 ? bindings[0] : undefined
    // Verified completion or compaction reconciliation reads this before opening a provider. All live blocks belong to the cut;
    // merge them with its native result using the existing cut-off/history rules, under the same snapshot fence.
    const completing = recovering || Boolean(completion && binding && resident.snapshot.requests.includes(completion.request) &&
      completion.request.interruption?.reason === "host-crashed" && completion.request.nativeRun?.bindingId === binding.id)
    const recorded = binding?.path ?? base?.ref.path
    const nativeId = binding?.nativeId ?? base?.ref.nativeId
    const provider = binding?.provider ?? base?.ref.harness
    const path = recorded && nativeId && provider ? this.located({ harness: provider, nativeId, path: recorded }) : recorded
    let covered = completing ? resident.snapshot.blocks.length : binding?.coveredBlocks ?? 0
    // Past what the record covers, only the notices a session gives as it opens (Codex's sandbox warning on every
    // Linux start) can stand while it's read: no turn wrote them, so the record hasn't moved past them.
    const uncovered = resident.snapshot.blocks.slice(covered)
    const onlyOpening = uncovered.every((block) => block.type === "event" && block.setup === true)
    // A batch withdrew a block the base covers, and another stands past the count: the base still holds the one
    // withdrawn, which the base alone can't tell from the one said in its place. The record can, so it's read, and
    // what it holds past the count, up to the first block it doesn't, is covered with the merge (`heldIn`); the rest
    // stay past it, as `heldByBase` leaves them. While it holds none, nothing merges. A first block its harness
    // declares no record holds (an opening notice, a person's message to a Fin) keeps the count where it is for good,
    // so nothing is read for it. A completion or a recovery covers every block, so none stands past the count for it.
    const staleBase = resident.withdrawnUnderBase === true && provider !== undefined && recordable(uncovered, provider)
    // A fork that hasn't opened a session of its own has only the copy it began from: its parent's record goes on past the fork.
    if (!path || !nativeId || ((!completing) && (resident.opening || resident.transferring)) || (isFork(resident.snapshot) && !binding) ||
        resident.snapshot.session.status === "running" ||
        resident.snapshot.requests.some((request) => request.status === "dispatching") ||
        (!completing && resident.snapshot.blocks.length > 0 && (!binding?.includesBase || (!onlyOpening && !staleBase))))
      return this.access.snapshot(id)
    const pending = this.refreshes.get(id)
    if (pending) return pending
    const { dependencies } = this.access
    const before = resident.snapshot
    const generation = resident.generation
    // Nothing the merge keeps changed since the read began. A frame that flushed updates only into blocks the merge
    // covers changed nothing it keeps: it takes those blocks from the record (`movedUnder`), and a read that outlasted a
    // frame while a covered call streamed never landed. An update the harness sent meanwhile waits for its batch in
    // `updates`, not yet in the snapshot's blocks: one that adds a block, which the record may already hold, would land
    // it after a base that holds it too, so it is a change, as a flushed one is (`addsBlocks`). A completion or a
    // recovery is of every block it read, so it holds them all. Blocks may move only under the count the read began
    // with: one the stale-base read covers past it (`staleBase`) was never covered, so a frame that swapped it is a change.
    const counted = covered
    const unmoved = () => (resident.snapshot === before || (!completing && movedUnder(before, resident.snapshot, counted))) &&
      !addsBlocks(resident.snapshot.blocks, resident.updates)
    const work = (async (): Promise<LiveSnapshot> => {
      try {
        const latest = await dependencies.history(path)
        if (!latest || latest.ref.copyOnly) this.missing.add(resident)
        else this.missing.delete(resident)
        if (!latest || latest.ref.nativeId !== nativeId || latest.ref.harness !== provider)
          return this.access.stamp(resident.snapshot)
        if (completing && latest.ref.copyOnly) return this.access.stamp(resident.snapshot)
        if (recovering && (latest.preview || latest.unread?.length)) return this.access.stamp(resident.snapshot)
        if (staleBase) {
          const held = heldIn(latest.entries, before.blocks, covered, provider)
          // The merge holds the whole record. Past a block it doesn't hold, which stays past the count, an entry it
          // holds would show twice: in the base, and past the count once the stream says it, as it did or will.
          if (held === covered || (held < before.blocks.length && heldPast(latest.entries, before.blocks, covered, held, provider)))
            return this.access.stamp(resident.snapshot)
          covered = held
        }
        const sameRevision = base && (resident.snapshot.baseCoveredBlocks ?? 0) === covered && latest.checkpoint !== undefined && latest.checkpoint === base.checkpoint &&
          latest.translator === base.translator &&
          latest.ref.bytes === base.ref.bytes && latest.ref.revision === base.ref.revision &&
          latest.ref.updatedAt === base.ref.updatedAt && latest.total === base.total &&
          // A fork an earlier build merged left its inherited turns as its record has them; they read once more, with its parent's history.
          !(isFork(resident.snapshot) && resident.snapshot.baseSupplied === undefined && (recordLiveStart(resident.snapshot) ?? 0) > 0)
        if (sameRevision && !recovering) {
          if (completing) completion?.applied()
          return this.access.stamp(resident.snapshot)
        }
        const read = await captureNativeHistory(path, async (path, before) => {
          const page = before === undefined ? latest : await dependencies.history(path, before)
          if (recovering && (!page || page.ref.copyOnly || page.preview || page.unread?.length || page.ref.path !== path ||
            page.ref.nativeId !== nativeId || page.ref.harness !== provider)) throw new Error("The native recovery source could not be verified")
          return page
        })
        if (recovering && (!read || read.start !== 0 || read.entries.length !== read.total)) return this.access.stamp(resident.snapshot)
        const seeded = read && binding?.seeded
          ? withSeed(read, capturedThread(before, 0, true).entries, binding.seeded) ?? read
          : read
        // The merge reads every block the record covers; paged ones are read back first, between other work.
        const coveredBlocks = seeded ? await readBack(before.blocks.slice(0, covered)) : []
        // Until the base first covers live blocks, it is the history they
        // continue; a base read from another store says nothing of where.
        const first = (before.baseCoveredBlocks ?? 0) === 0
        const recordStart = !seeded || covered === 0 ? undefined
          : first ? await inSlices(firstLiveStartSteps(base, seeded, coveredBlocks))
            : base?.ref.nativeId === seeded.ref.nativeId ? recordLiveStart(before) : undefined
        // A fork's own record holds the turns it inherited; they merge with
        // its parent's history: the copy it began from, then the reading
        // that merge left (`inheritedOf`).
        const inherited = !recordStart || !base || !isFork(before) ? undefined
          : first ? await readBack(base.entries) : before.baseSupplied !== undefined ? await readBack(inheritedOf(before) ?? []) : await this.parentHistory(before)
        // A slice at a time, as every merge of a whole history (`readBaseNow`); what changed meanwhile is checked below.
        const merged = seeded && await inSlices(mergedBaseSteps(seeded, coveredBlocks, covered, recordStart, { inherited, cutOff: cutOffRequests(before.requests) }))
        const baseLiveStart = merged?.liveStart ?? recordStart
        // A fork whose parent can't give its inherited turns back has them as its record does: nothing supplied.
        const baseSupplied = merged?.supplied ?? (recordStart && isFork(before) ? 0 : undefined)
        // What the history said before keeps its objects, so the journal writes, the weights measure and the views
        // hold only the turns it gained, and nothing below compares it whole on one stretch of the loop.
        const refreshed = merged && (base ? { ...merged.base, entries: await sharedEntries(base.entries, merged.base.entries) } : merged.base)
        const current = () => this.access.resident(id) === resident && unmoved() &&
          resident.generation === generation && (completing || (!resident.opening && !resident.transferring)) && !this.access.admission.closed
        if (refreshed && current() &&
            ((before.baseCoveredBlocks ?? 0) !== covered || before.baseSupplied !== baseSupplied || !base || !samePage(base, refreshed))) {
          // The journal keeps a new reading until the record store holds what
          // it adds (`holdBase`); the same history, moved or decoded by
          // another build, is still the one it holds.
          const sameHistory = base !== null && (before.baseCoveredBlocks ?? 0) === covered && sameEntries(base.entries, refreshed.entries)
          // Onto the conversation as it is when the merge lands: what flushed into the blocks it covers stays.
          const mergedInto = (snapshot: LiveSnapshot): LiveSnapshot =>
            ({ ...snapshot, base: refreshed, baseCoveredBlocks: covered, baseLiveStart, baseSupplied, baseSource: sameHistory ? before.baseSource : undefined })
          // An idle read no longer stages the history. A changed record can be the first work that needs
          // a copy, so give it the same sliced write as a turn and check ownership again after yielding.
          if (before.baseSource && storedBase(mergedInto(resident.snapshot))) {
            await resident.journal.writeAhead(refreshed)
            if (!current()) return this.access.stamp(resident.snapshot)
          }
          // What the record held past the count is covered by the binding too, as `heldByBase` covers it.
          resident.snapshot = staleBase ? coveredTo(mergedInto(resident.snapshot), covered) : mergedInto(resident.snapshot)
          resident.withdrawnUnderBase = false
          this.access.flush(resident)
          if (completing) { completion?.applied(); if (recovering) recovery?.applied() }
          // A block the record held before was compared then; the record standing alone is one finding.
          const known = before.baseCoveredBlocks ?? 0
          if (merged.merge && covered > known) {
            // A conversation continued in another harness reports that one's runtime, which wrote neither side.
            const context = before.session.harness === refreshed.ref.harness ? binding?.executionContext ?? before.session.executionContext : undefined
            retainMismatches({
              harness: refreshed.ref.harness, version: context?.runtime.kind === "reported" ? context.runtime.version : undefined, conversation: id, path: refreshed.ref.path,
              mismatches: merged.merge.unaligned ? merged.merge.mismatches : merged.merge.mismatches.filter((mismatch) => mismatch.at >= known),
            })
          }
        }
        if (recovering && unmoved() && this.access.resident(id) === resident && resident.generation === generation &&
          resident.snapshot.control?.compactionRecovery?.id === recovery?.id && resident.snapshot.control?.activeBindingId === recovery?.bindingId &&
          resident.snapshot.control?.compactionRecovery?.state.kind === "reconcile" && !this.access.admission.closed) recovery?.applied()
        void this.holdBase(resident)
      } catch (error) {
        hostLog("live", "native history refresh deferred", { conversation: id, error: errorMessage({ error }) })
      }
      return this.access.stamp(resident.snapshot)
    })()
    this.refreshes.set(id, work)
    void work.finally(() => this.refreshes.delete(id)).catch(() => {})
    return work
  }

  /**
   * The harness dropped its history from native run `run` on, as OpenCode's
   * revert does, whoever asked for it. The live blocks still hold what it
   * dropped; its store holds what remains, so the transcript is read back.
   */
  nativeRewound(resident: Resident, run: string): void {
    const id = resident.snapshot.session.id
    const request = resident.snapshot.requests.find((candidate) => candidate.nativeRun?.runId === run)
    hostLog("live", "native history rewound", { conversation: id, request: request?.id ?? "none" })
    const before = resident.snapshot.base
    void this.refreshedSnapshot(id).then(() => {
      if (this.access.resident(id) !== resident || resident.snapshot.base !== before) return
      const binding = activeBinding(resident)
      hostWarn("live", "a native rewind stays drawn until the store is read again", {
        conversation: id, status: resident.snapshot.session.status,
        covered: binding?.coveredBlocks ?? 0, blocks: resident.snapshot.blocks.length,
      })
    })
  }

  async earlier(id: string): Promise<LiveSnapshot> {
    const resident = this.access.require(id)
    await this.readBase(resident)
    if (this.access.pending(resident))
      throw new Error(
        "Wait for the provider switch before loading earlier history"
      )
    const base = resident.snapshot.base
    if (!base?.hasEarlier) return resident.snapshot
    const earlier = await this.access.dependencies.history(base.ref.path, base.start)
    if (
      earlier &&
      JSON.stringify([
        earlier.checkpoint,
        earlier.ref.revision,
        earlier.ref.bytes,
        earlier.ref.updatedAt,
      ]) !==
        JSON.stringify([
          base.checkpoint,
          base.ref.revision,
          base.ref.bytes,
          base.ref.updatedAt,
        ])
    )
      throw new Error(
        "The native history changed since this capture. Open the current provider history to read earlier turns."
      )
    if (this.access.pending(resident))
      throw new Error("History loading was superseded by a provider switch")
    // Another caller may already have prepended this page.
    if (
      earlier &&
      resident.snapshot.base === base &&
      earlier.total >= base.total &&
      earlier.start < base.start
    ) {
      const before = resident.snapshot
      // Its live part may begin in the page before, when the base began after it.
      const merged = await inSlices(mergedBaseSteps({
        ...base,
        entries: [...earlier.entries, ...base.entries],
        start: earlier.start,
        hasEarlier: earlier.hasEarlier,
      }, await readBack(before.blocks.slice(0, before.baseCoveredBlocks ?? 0)), before.baseCoveredBlocks ?? 0, before.baseLiveStart, { cutOff: cutOffRequests(before.requests) }))
      // Another caller may have prepended it meanwhile, or the history changed under the merge.
      if (resident.snapshot.base === base && (resident.snapshot === before || sameMergeInputs(before, resident.snapshot))) {
        resident.snapshot = {
          ...resident.snapshot,
          control: {
            ...conversationControl(resident),
            bindings: conversationControl(resident).bindings.map((binding) => ({
              ...binding,
              includesBase: false,
            })),
          },
          base: merged.base,
        }
        this.access.flush(resident)
      }
    }
    return resident.snapshot
  }

  async bind(id: string, path: string): Promise<LiveSnapshot> {
    const resident = this.access.require(id)
    await this.readBase(resident)
    const page = await this.access.dependencies.history(path)
    if (
      !page ||
      page.ref.nativeId !== resident.snapshot.session.nativeId ||
      page.ref.harness !== resident.snapshot.session.harness
    )
      throw new Error(
        "That native session does not belong to this conversation"
      )
    resident.snapshot = {
      ...resident.snapshot,
      threadPath: path,
      control: {
        ...conversationControl(resident),
        bindings: conversationControl(resident).bindings.map((binding) =>
          binding.id === conversationControl(resident).activeBindingId
            ? { ...binding, path }
            : binding
        ),
      },
    }
    this.access.flush(resident)
    void this.checkpointIdle(resident)
    return resident.snapshot
  }

  /** Native identity belongs to the host, including sessions never opened in a renderer. */
  discoverNativePaths(only?: { harness: string; nativeId: string }): void {
    for (const resident of this.access.residents()) {
      if (resident.opening || resident.transferring) continue
      // A catalog row's change moves only its own session's file: every other resident would only be worked out again.
      if (only) {
        const binding = activeBinding(resident)
        if (binding?.provider !== only.harness || binding.nativeId !== only.nativeId) continue
      }
      this.discoverNativePath(resident)
    }
  }

  discoverNativePath(resident: Resident): void {
    const binding = activeBinding(resident)
    if (!binding?.nativeId) return
    const session = { ...resident.snapshot.session, harness: binding.provider, nativeId: binding.nativeId, nativePath: binding.path }
    // A driver's session keeps the file it reports, under whichever encoding that file is in now.
    const path = resident.driver && binding.path ? currentRecordPath(binding.path) : bindingPath(this.access.dependencies, session, binding.path)
    if (!path || path === binding.path) return
    updateBinding(this.access.dependencies, resident, { ...session, nativePath: path })
    this.access.flush(resident)
    void this.checkpointIdle(resident)
    this.access.scheduleHibernation(resident)
  }

  /** `discoverNativePath`, then the driver's own lookup by native ID when the catalog doesn't list the session. */
  async locateNativePath(resident: Resident): Promise<void> {
    this.discoverNativePath(resident)
    const binding = activeBinding(resident)
    if (!binding?.nativeId || binding.path) return
    const { dependencies } = this.access
    const resume = dependencies.driver(binding.provider)?.resume
    const locate = resume?.kind === "native" ? resume.locate : undefined
    const env = locate ? await (dependencies.accountEnv?.(binding) ?? Promise.resolve(process.env)) : process.env
    const path = await locate?.(binding, resident.snapshot.session.cwd, env).catch((error) => {
      hostWarn("recovery", "native session lookup failed", { harness: binding.provider, binding: binding.id, error: errorMessage({ error }) })
      return undefined
    })
    const current = activeBinding(resident)
    if (!path || current?.id !== binding.id || current.nativeId !== binding.nativeId || current.path) return
    hostLog("recovery", "native session located by its ID", { harness: binding.provider, binding: binding.id })
    updateBinding(dependencies, resident, { ...resident.snapshot.session, harness: binding.provider, nativeId: binding.nativeId, nativePath: path })
    this.access.flush(resident)
  }

  /**
   * Records, once the session is quiet, which live blocks its record covers: they are what a refresh merges. Resolves
   * when that's settled. Never while the conversation closes: a turn Mako's quit, restart or update cuts short settles
   * as its harness's process is still going down and writing its record, so a checkpoint then covers the cut turn and
   * the record moves past it a moment later. The next host read that move as the session continued outside Mako
   * (2026-12-10). A close leaves the last quiet turn's checkpoint, and the record's move after it is the cut turn's own.
   */
  checkpointIdle(resident: Resident): Promise<void> {
    const { dependencies } = this.access
    const bindingId = conversationControl(resident).activeBindingId
    const path = resident.snapshot.threadPath
    const blocks = resident.snapshot.blocks
    const generation = resident.generation
    if (
      !path ||
      resident.closing ||
      !settled(resident.snapshot.session.status) ||
      !dependencies.checkpoint
    )
      return Promise.resolve()
    // Where the session is now, by its identity: Codex compresses an idle rollout in place.
    const binding = activeBinding(resident)
    const at = binding?.nativeId ? this.located({ harness: binding.provider, nativeId: binding.nativeId, path }) : path
    return dependencies
      .checkpoint(at, resident.snapshot.session.harness)
      .then((checkpoint) => {
        if (
          !checkpoint ||
          this.access.resident(resident.snapshot.session.id) !== resident ||
          resident.closing ||
          resident.generation !== generation ||
          conversationControl(resident).activeBindingId !== bindingId ||
          !settled(resident.snapshot.session.status) ||
          resident.snapshot.blocks !== blocks ||
          resident.snapshot.threadPath !== path ||
          resident.snapshot.requests.some(
            (request) => request.status === "dispatching"
          )
        )
          return
        const control = conversationControl(resident)
        // Coverage it already has is no change: writing it again would end a refresh under way for nothing.
        const known = control.bindings.find((binding) => binding.id === bindingId)
        if (known?.checkpoint === checkpoint && known.coveredBlocks === blocks.length) return
        resident.snapshot = {
          ...resident.snapshot,
          control: {
            ...control,
            bindings: control.bindings.map((binding) =>
              binding.id === bindingId
                ? { ...binding, checkpoint, coveredBlocks: blocks.length }
                : binding
            ),
          },
        }
        this.access.flush(resident)
      })
      .catch(() => {})
  }
}

/** The active binding as the connected `session` reports it: its native ID, record, account and settings. */
export function updateBinding(dependencies: Pick<Dependencies, "driver" | "nativePath" | "noteCarried">, resident: Resident, session: LiveSessionState): void {
  const control = conversationControl(resident)
  const active = activeBinding(resident)
  // A session a switch opened learns its native id after it opens: its transcript is the record store's to keep from then.
  if (active && session.nativeId && session.nativeId !== active.nativeId)
    noteCarriedFolders(dependencies, resident.snapshot, { id: active.id, provider: active.provider, nativeId: session.nativeId })
  const reported = session.nativePath ?? resident.snapshot.threadPath
  // A session that changes native ID (Claude's /clear) can still report the
  // previous session's source; that pairing would reopen the wrong record.
  const renamed = Boolean(active?.nativeId && session.nativeId && session.nativeId !== active.nativeId)
  const driver = resident.driver ?? dependencies.driver(session.harness)
  const before = renamed && active?.path ? nativeRecord(driver, active.path, active.nativeId) : undefined
  const after = renamed && reported ? nativeRecord(driver, reported, session.nativeId) : undefined
  const stale = renamed && Boolean(reported) && (!after || (before?.path === after.path && before.record === after.record))
  const path = bindingPath(dependencies, session, stale ? undefined : reported)
  if (renamed)
    hostLog("live", "a session changed native ID", {
      conversation: resident.snapshot.session.id, harness: session.harness,
      source: path ? (stale ? "found by catalog" : "reported") : "awaiting location",
    })
  const context = session.executionContext && {
    ...session.executionContext,
    store: path ? { kind: "located" as const, path }
      : stale ? { kind: "unavailable" as const, reason: "The session's new native source has not been located yet" }
      : session.executionContext.store,
  }
  resident.snapshot = {
    ...resident.snapshot,
    session: { ...resident.snapshot.session, executionContext: context },
    threadPath: path,
    control: {
      ...control,
      bindings: control.bindings.map((binding) =>
        binding.id === control.activeBindingId
          ? {
              ...binding,
              nativeId: session.nativeId ?? binding.nativeId,
              executionContext: context ?? binding.executionContext,
              path: renamed ? path : path ?? binding.path,
              tuning: session.settings ?? binding.tuning,
              modeId:
                session.currentMode ?? binding.modeId,
            }
          : binding
      ),
    },
  }
}

/** The base each quiet session's blocks were last aligned with, so a refresh doesn't align the same pair again. */
const alignedWith = new WeakMap<readonly Entry[], ThreadPage>()

/**
 * How many of a quiet session's blocks its base holds, when that is more than it covers: past what it covers, the
 * blocks up to the first the base doesn't hold as the same entry, in order. The base is the record as a read last
 * found it, so a block the record gained before the session said it is there, and nothing is read for it. Nothing while
 * the session runs, opens or moves, or with another binding, a parent's history, or a merge still to come of what the
 * record covers. A notice the session gave as it opened, and a block its harness says only the stream holds, are no
 * base entries: covered, they would be hidden.
 */
function heldByBase(resident: Resident): number | undefined {
  const snapshot = resident.snapshot
  const { base, blocks } = snapshot
  const bindings = snapshot.control?.bindings ?? []
  const binding = bindings.length === 1 ? bindings[0] : undefined
  if (!base || base.ref.copyOnly || !binding?.includesBase || binding.nativeId !== base.ref.nativeId || binding.provider !== base.ref.harness ||
      isFork(snapshot) || resident.opening || resident.transferring || !settled(snapshot.session.status) ||
      snapshot.requests.some((request) => request.status === "dispatching")) return undefined
  const covered = binding.coveredBlocks
  if (covered === 0 || covered !== (snapshot.baseCoveredBlocks ?? 0) || covered >= blocks.length) return undefined
  if (blocks.slice(covered).every((block) => block.type === "event" && block.setup === true)) return undefined
  if (alignedWith.get(blocks) === base) return undefined
  alignedWith.set(blocks, base)
  const held = heldIn(base.entries, blocks, covered, base.ref.harness)
  return held > covered ? held : undefined
}

/**
 * Whether a record could hold the first block of `uncovered`, so the covered count could pass it: a block its harness
 * declares it never records, as every harness declares an opening notice (`SETUP_NOTICES`), keeps the count short of
 * every block after it.
 */
function recordable(uncovered: readonly Entry[], harness: string): boolean {
  const first = uncovered[0]
  return first !== undefined && !declaredStreamOnly(streamDifferences(harness), first)
}

/**
 * How far `entries`, a record's, hold `blocks` past `covered`: up to the first block past the count that pairs with
 * nothing, with another entry, or out of order, or an opening notice or a block the harness never records; `covered`
 * when none past it is held, or the blocks can't be aligned with the record's tail.
 */
function heldIn(entries: readonly Entry[], blocks: readonly Entry[], covered: number, harness: string): number {
  const tail = turnTail(entries, blocks, covered)
  if (!tail) return covered
  const { from } = tail
  const merge = mergeStream(tail.record, blocks.slice(from), recordedDifferences(harness))
  if (merge.unaligned) return covered
  // Held up to the first block past the count that pairs with nothing, with another entry, or out of order: an
  // opening notice the record lacks is one.
  let held = blocks.length
  for (const mismatch of merge.mismatches)
    if (mismatch.kind !== "record-only" && mismatch.at + mismatch.stream.length > covered - from) held = Math.min(held, from + mismatch.at)
  return held
}

/**
 * Whether `entries`, a record's, hold anything past the blocks `heldIn` found they hold, up to `held`: aligned with only
 * those, every entry past them is one only the record holds, which its stream says later or never. True when they
 * can't be aligned.
 */
function heldPast(entries: readonly Entry[], blocks: readonly Entry[], covered: number, held: number, harness: string): boolean {
  const tail = turnTail(entries, blocks, covered)
  if (!tail) return true
  const merge = mergeStream(tail.record, blocks.slice(tail.from, held), recordedDifferences(harness))
  return merge.unaligned === true || merge.mismatches.some((mismatch) => mismatch.kind === "record-only" && mismatch.at >= held - tail.from)
}

/**
 * The record's tail and the blocks' from the last covered call, or the prompt: a text run after it folds into one unit
 * on both sides, and only the turn's tail is aligned, however long the turn. Undefined when the record lacks that
 * call or prompt, or either side holds a paged block.
 */
function turnTail(entries: readonly Entry[], blocks: readonly Entry[], covered: number): { from: number; record: readonly Entry[] } | undefined {
  let from = covered - 1
  while (from > 0 && blocks[from]!.type !== "tool" && blocks[from]!.type !== "user") from--
  const anchor = blocks[from]!
  let start = entries.length - 1
  while (start >= 0 && !anchors(entries[start]!, anchor)) start--
  if (start < 0) return undefined
  const record = entries.slice(start)
  if (record.some((entry) => isPaged(entry)) || blocks.slice(from).some((block) => isPaged(block))) return undefined
  return { from, record }
}

/**
 * What a harness declares only its stream keeps, a merge takes from the stream with no mismatch, though the record
 * lacks it (a stopped turn's calls). Aligned without those declarations, every block the record lacks is a mismatch,
 * so only blocks paired with a record entry are held.
 */
function recordedDifferences(harness: string) {
  return streamDifferences(harness).filter((difference) => difference.holds !== "stream")
}

/** Whether a base `entry` is where the record holds `block`: the same call, or, for a prompt, the record's last one. */
function anchors(entry: Entry, block: Entry): boolean {
  return block.type === "tool" ? entry.type === "tool" && entry.id === block.id : entry.type === "user"
}

/** `snapshot` with its base and its binding covering its first `held` blocks. */
function coveredTo(snapshot: LiveSnapshot, held: number): LiveSnapshot {
  const control = snapshot.control
  if (!control) return snapshot
  return { ...snapshot, baseCoveredBlocks: held, control: { ...control, bindings: control.bindings.map((binding) => ({ ...binding, coveredBlocks: held })) } }
}

function isFork(snapshot: LiveSnapshot): boolean {
  return snapshot.control?.ancestry?.kind === "fork"
}

/**
 * Whether `now` moved from `before` only by frames that flushed updates into the first `covered` blocks: however those
 * blocks changed, as many blocks as before, every block past them the same, and nothing else but checkpoints, the revision
 * and when it last showed work. A merge takes those blocks from the record, so what such a frame changed is nothing the merge
 * keeps. A frame that withdrew one moves what the base and its binding cover (`withdrawnUnder`), so it is no such
 * frame.
 */
function movedUnder(before: LiveSnapshot, now: LiveSnapshot, covered: number): boolean {
  if (now.blocks.length !== before.blocks.length || covered > before.blocks.length) return false
  for (let index = covered; index < before.blocks.length; index++) if (now.blocks[index] !== before.blocks[index]) return false
  if (!sameFieldsExcept(before, now, ["blocks", "revision", "activityAt", "requests"])) return false
  // Saving a checkpoint replaces the request while the record is being read. The merge keeps the latest
  // checkpoints. A different request, a dispatch or a cut-off must still invalidate the read.
  return before.requests === now.requests || (before.requests.length === now.requests.length &&
    before.requests.every((request, index) => request === now.requests[index] || sameFieldsExcept(request, now.requests[index]!, ["snapshots"])))
}

function sameFieldsExcept<T extends LiveSnapshot | LiveRequest>(before: T, now: T, ignored: readonly (keyof T)[]): boolean {
  const fields = (value: T) => Object.entries(value).filter(([key, item]) =>
    item !== undefined && !ignored.some(field => key === field))
  const was = new Map(fields(before))
  const is = fields(now)
  return is.length === was.size && is.every(([key, value]) => was.get(key) === value)
}

/**
 * Whether `updates`, waiting for their batch, add a block to `blocks`. A merge covers blocks up to a count and takes
 * each of them from the record (`mergedBaseSteps`), so an update to a block it covers changes nothing it keeps: kept,
 * its base is the one a merge just before the update would have left, and the update lands behind it, as one sent
 * after the merge does. A block added is appended (`reduceLiveUpdates`), past what the merge covers, after a base that
 * may already hold it. A withdrawal only takes blocks away, and its batch takes what the merge covers down by the ones
 * it withdrew under it (`withdrawnUnder`): what is left past the covered count was there before, the opening notices
 * no record holds. A call's update replaces its call in place, so a call streaming its output is
 * answered without reducing; otherwise a copy is reduced, so the turn index the batch's own flush reuses stays.
 */
function addsBlocks(blocks: readonly Entry[], updates: LiveBatch["updates"]): boolean {
  if (updates.every((update) => update.kind === "tool-update")) return false
  let added = false
  reduceLiveUpdates([...blocks], updates, (_block, previous) => { if (!previous) added = true })
  return added
}

/**
 * Whether `now` merges with a history read from its session as `before` did:
 * the same blocks covered, each the same entry or its paged copy, the same
 * live start and the same turns cut off.
 */
function sameMergeInputs(before: LiveSnapshot, now: LiveSnapshot): boolean {
  const covered = before.baseCoveredBlocks ?? 0
  if ((now.baseCoveredBlocks ?? 0) !== covered || now.baseLiveStart !== before.baseLiveStart || now.baseSupplied !== before.baseSupplied ||
      now.control?.ancestry !== before.control?.ancestry || now.blocks.length < covered) return false
  if (now.requests !== before.requests) {
    const was = cutOffRequests(before.requests)
    const is = cutOffRequests(now.requests)
    if (was.size !== is.size || [...was].some((request) => !is.has(request))) return false
  }
  for (let index = 0; index < covered; index++) {
    const was = before.blocks[index]
    const is = now.blocks[index]
    if (was !== is && pagedOf(was) !== is && pagedOf(is) !== was) return false
  }
  return true
}

/** Where the live blocks begin in the base's record: the live start, less what a fork's inherited turns gained from its parent's history. */
function recordLiveStart(snapshot: LiveSnapshot): number | undefined {
  return snapshot.baseLiveStart === undefined ? undefined : snapshot.baseLiveStart - (snapshot.baseSupplied ?? 0)
}

/** The turns before the live blocks, as the base shows them: a fork's inherited turns, merged with its parent's history when they were read. */
function inheritedOf(snapshot: LiveSnapshot): Entry[] | undefined {
  const { base, baseLiveStart } = snapshot
  return base && baseLiveStart !== undefined && baseLiveStart >= base.start ? base.entries.slice(0, baseLiveStart - base.start) : undefined
}

/**
 * A session whose last turn ended, as it ended: its record holds all it
 * will of the turns so far. A failed turn's session says `failed` until the
 * next prompt, and one Mako closed says `closed`; what its record never kept
 * of a turn cut off is the stream's (`cutOffRequests`), so covering it loses
 * nothing.
 */
export function settled(status: LiveSnapshot["session"]["status"]): boolean {
  return status === "ready" || status === "failed" || status === "closed"
}

/**
 * Whether two readings of a history hold the same turns: entry for entry the
 * same kind, the same words (whitespace aside) and the same calls, whatever
 * ids or bytes each names, which a decoder change may move.
 */
function* sameTurns(left: readonly Entry[], right: readonly Entry[]): Steps<boolean> {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) {
    if (turnItem(left[index]) !== turnItem(right[index])) return false
    if (index % 256 === 255) yield
  }
  return true
}

function turnItem(entry: Entry): string {
  switch (entry.type) {
    case "user":
    case "text":
    case "thinking":
      return `${entry.type}\0${entry.text.replace(/\s+/g, "")}`
    case "tool":
      return `tool\0${entry.id}`
    // An event's detail is its decoder's wording: Codex's "Interrupted" said "interrupted" again until dfbbc3e1.
    case "event":
      return `event\0${entry.label}`
    default:
      return entry.type
  }
}

/** Whether `cwd` is `folder` or below it, however either is spelled (`withinFolder`). */
function insideFolder(cwd: string | undefined, folder: string): boolean {
  return withinFolder(cwd, folder)
}
