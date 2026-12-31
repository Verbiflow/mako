import type { Reclaimed } from "./journal-reclaim.js"
import { join } from "node:path"
import type { UnopenedConversation } from "../contracts/unopened-conversations.js"
import { disconnectedContext } from "../base/execution-context.js"
import { errorMessage, type FailureBoundary } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { compactionPending, RESTART_RETIRED_MOVE, carryingWords, quietSwitch, retiredMove } from "../contracts/conversation-control.js"
import type { Interruption, LiveRequest, LiveSnapshot, LiveSummary } from "../contracts/live-conversations.js"
import { holdDue, holdOf, sooner, transferDue } from "../contracts/request-hold.js"
import type { NativeActivity } from "../contracts/native-activity.js"
import { disconnectNativeAgents, endWithTurns, isActiveNativeAgent, isBusyProviderWork } from "../contracts/native-agents.js"
import type { ConversationMemory } from "../contracts/provider-residency.js"
import { ContentWeights, residencyPlan, type ResidencyPlan } from "../contracts/residency.js"
import { SessionIdSchema } from "../contracts/thread-identity.js"
import { personPromptedAt } from "../contracts/worked-at.js"
import type { JournalFacts } from "../threads/index.js"
import { isTurnStart, reduceLiveUpdates } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import { inSlices, StepsStopped } from "@mako/sessions/slices"
import { closeCutOffCalls, recordCutOffCalls } from "./interrupted-turn.js"
import { clearAutoContinue } from "./live-auto-continue.js"
import { uncertainPaging } from "./peer-history-prefix.js"
import { JournalReaders } from "./journal-readers.js"
import { cutLast, strandedTurn, workTakenAt } from "../contracts/turn-continuation.js"
import { JournalWriter } from "./journal-writer.js"
import { ColdJournal, LiveJournal, PAGE_REQUESTS_AT, askedListing, bindingMetadata, journalIds, listJournal, storedFirstRequest, storedQueue, storedRequest, turnIndexWhole, type ListedJournal } from "./live-journal.js"
import { backfillMemory } from "./live-ledger.js"
import { conversationControl, residentOf, type Dependencies, type Resident } from "./live-runtime.js"
import { interruptRequests, requestTurnEnd } from "./live-settlement.js"
import { isPaged, pagedWeight } from "./paged-entries.js"
import { WalPrimer } from "./wal-primer.js"
import { JournalDormancy } from "./journal-dormancy.js"

/**
 * What the host holds of conversations nothing is using; see `ResidencyBudget`.
 * Journals here run to 95MB, and a host that kept each one it loaded held
 * 640MB minutes after starting.
 */
export const CONVERSATION_MEMORY = { bytes: 128 * 1024 * 1024, recent: 2, sweepMs: 15_000, idleMs: 60_000 }

/**
 * What a conversation in memory holds whatever its content weighs, nearly all of it outside the heap: its journal's
 * connection to SQLite with its statements, pages and log index. Measured over 300 conversations read in as a host
 * reads them (2026-11-18): 222 KB of footprint each at 43 KB of content (54 KB of heap), 283 KB at 170 KB (190 KB of
 * heap); the writer's connection, while every resident held one, was another 270 to 300 KB (`LiveJournal.writeWith`
 * now opens it only to stream). Counted for each beside its content, or a few hundred small conversations at rest (an
 * Apex's Fins, all read in as the host starts) weigh next to nothing, fit any budget, and hold this each for the host's
 * life. One let go is its listing's line, and read back in under a millisecond (p95 1 ms at 43 KB, 3 ms at 170 KB).
 */
const RESIDENT_HELD_BYTES = 160 * 1024

/**
 * One reader loading this many conversations from disk between two sweeps is
 * named in the log: a window opens one at a time, so a count like this is a
 * job or a call reading the rail in bulk, which the budget can only chase.
 * The Sessions report once loaded every conversation this host had, every
 * second, and the host ran out of heap 90 seconds after each start.
 */
export const BULK_LOADS = 8

/** The residency plan's name for what windows' cold views hold, counted as pinned. */
const COLD_VIEWS = "cold history views"

/**
 * What a conversation keeps in memory of its newest finished entries, by
 * characters of content, besides the turn running: what a window opening it
 * reads first. Everything before is paged (`paged-entries.ts`).
 */
export const WARM_CHARS = 256 * 1024
/** How long paging a conversation's entries holds the loop before letting other work run. */
const PAGE_SLICE_MS = 4
/** The newest requests, which a window and the next turns read, stay warm whatever they hold. */
const WARM_REQUESTS = 16
/** A request done with: what it says changes no more, and nothing reads its words but a window and its history. */
const FINISHED_REQUESTS: ReadonlySet<LiveRequest["status"]> = new Set(["completed", "failed", "canceled", "interrupted", "uncertain"])
/** How long a sweep lets conversations go before it leaves the thread to the rest of the host. */
const UNLOAD_SLICE_MS = 8
/** Journals the worker holds for their closes at once (`unloadOverBudget`): well within what it takes waiting. */
const HOLD_BATCH = 16

/** The name of a load nothing named: work outside a call, a job or a domain load. */
const UNNAMED_READER = "unnamed work"
/** The largest conversations in memory the readout lists. */
const HELD_SHOWN = 12

/** A reader may still show these Fins even if the journal advances while the parent is away. */
export interface UnloadedChildren {
  revision: number
  entries: readonly WeakRef<object>[]
}

/** What an unloaded conversation keeps that its journal does not. */
interface Unloaded {
  review?: { from: number; through: number }
  children?: UnloadedChildren
  generation: number
  commands: LiveSnapshot["session"]["commands"]
  activityAt?: number
  nativeActivity?: NativeActivity
}

/** What the records ask of the conversations they let go. */
interface RecordHooks {
  /** Work for the conversation outside its resident: a start, a refresh, a stop, a provider switch. */
  busy(resident: Resident): boolean
  flush(resident: Resident): void
  storageFailed(resident: Resident, boundary: FailureBoundary): void
  /** A journal was read in; what it names but doesn't keep is read now (`LiveSources.readBase`). */
  loaded(resident: Resident, reviewed?: number, children?: UnloadedChildren): void
  reviewed?(snapshot: LiveSnapshot): number | undefined
  /** Preserve recovery intent before healing a crash's journal; queued inputs still have their original provenance here. */
  recovered?(previous: LiveSnapshot, snapshot: LiveSnapshot): void
  /** Entries of the conversation were paged: whatever still holds them warm (a window's view) may hold the paged ones instead. */
  paged?(id: string, unchanged?: LiveSnapshot): void
  /** The conversation was let go: what still holds its entries (a window's view) lets them go too. */
  released?(id: string): void
  /** A closed journal much of which is free, to compact (`JournalReclaims`). */
  compact(path: string): void | Promise<Reclaimed | void>
}

/**
 * The conversations a host holds in memory and the ones only on disk. A
 * journal is read in when something needs it, and let go once the memory
 * budget has no room for it and nothing is using it.
 */
/** What the fork index keeps of each fork (`LiveRecords.forks`). */
interface ForkFacts {
  parentId: string
  /** `ForkInput.point`, as its journal keeps it. */
  point: string
  createdAt: number
  /** Its first request, once one is admitted (`ancestry.firstRequest`). */
  firstRequest?: string
}

/**
 * Why a journal isn't read cold (`LiveRecords.cold`): `busy`, something under way (read in, being let go of, a turn
 * running) that passes; `structural`, what the journal is, which doesn't, with its session's own record where that
 * holds its history.
 */
export type ColdRefusal = { kind: "busy" } | { kind: "structural"; why: string; record?: { path: string; harness: string } }

export interface ColdOptions {
  pageRequests?: boolean
  releasing?: boolean
  refused?: (why: ColdRefusal) => void
  passive?: boolean
}

export type { ListedJournal } from "./live-journal.js"

/** How long journals are listed in one go before the loop turns (`listJournals`). */
const LIST_SLICE_MS = 8

const listed = listJournal

/**
 * Every saved journal's listing under `root` (but those `ahead` holds), read a few milliseconds' worth at a time, for the host to hand the
 * conversations as they are made (`Dependencies.listed`). Read inside their constructor, 370 journals held the loop
 * 460 ms as the host started, through which a window's first calls waited.
 */
export async function listJournals(root: string, ahead?: ReadonlyMap<string, ListedJournal>): Promise<Map<string, ListedJournal>> {
  const journals = new Map<string, ListedJournal>()
  let since = performance.now()
  for (const id of journalIds(root)) {
    // Listed ahead on worker threads (`listJournalsAhead`): only what they left out is read here.
    const known = ahead?.get(id)
    if (known) {
      journals.set(id, known)
      continue
    }
    journals.set(id, listed(root, id))
    if (performance.now() - since < LIST_SLICE_MS) continue
    await new Promise<void>((resolve) => setImmediate(resolve))
    since = performance.now()
  }
  return journals
}

export class LiveRecords {
  private readonly dependencies: Dependencies
  private readonly hooks: RecordHooks
  private readonly residents = new Map<string, Resident>()
  /** Conversations on disk only, as the listing has them. */
  private readonly recovered = new Map<string, LiveSummary>()
  /** Kept with the cold line but never sent with it. A missing binding (null) differs from an unpinned one. */
  private readonly pins = new WeakMap<LiveSummary, string | null>()
  /** Activity stays on the host, separate from the time the person last sent a message. */
  private readonly activity = new WeakMap<LiveSummary, number>()
  /** Conversations the host before this one left with a message waiting, paused or running, as `open` found them. */
  private readonly unsettled = new Set<string>()
  /**
   * Conversations on disk whose last request that ran was cut short (`cutLast`): what a starting host watches a Fin
   * for (`CutTurns.watchCut`), from each journal's summary and kept as each is let go, so starting reads none in for it.
   */
  private readonly cutAtRest = new Set<string>()
  /** When each conversation on disk last took up work (`workTakenAt`), kept as `cutAtRest` is: a Fin sent back to work since its report isn't done. */
  private readonly workAtRest = new Map<string, number>()
  /** The exact request a cut report still describes. A cold line lasts only until its next load. */
  private readonly stranded = new WeakMap<LiveSummary, string | null>()
  /** Conversations `sweep` let go this host life; `load` puts each back as it was. */
  private readonly unloaded = new Map<string, Unloaded>()
  /** Residents `unload` let go, so a continuation still holding one cannot write through it. */
  private readonly released = new WeakSet<Resident>()
  private readonly weights = new ContentWeights(pagedWeight)
  /** Each loaded conversation's listing line as last made, with what it was read from (`summaryOf`); gone with its resident. */
  private readonly summarized = new WeakMap<Resident, { requests: LiveSnapshot["requests"]; control: LiveSnapshot["control"]; facts: SummaryFacts; summary: LiveSummary }>()
  /** Journals being read in a slice at a time (`loadSliced`). */
  private readonly reading = new Map<string, Promise<Resident | undefined>>()
  /** Paging under way, one conversation at a time; see `pageOut`. */
  private paging?: Promise<void>
  /**
   * Journals let go whose paged entries are still somewhere (a read under
   * way): held until those are collected and the journal has tidied its file
   * (`LiveJournal.released`), since nothing else would hear of it.
   */
  private readonly releasing = new Map<string, LiveJournal>()
  /** The conversation each binding's driver events belong to; the journal's index doesn't hold it. */
  readonly owners = new Map<string, string>()
  /** Who read conversations in from disk, by the work that was running (`HostWork.current`), this host life. */
  private readonly loadsBy = new Map<string, number>()
  /** The same since the last sweep: where a reader loading in bulk is caught. */
  private sinceSweep = new Map<string, number>()
  /** Readers already named for bulk loads since the last sweep: each is said once. */
  private bulkSaid = new Set<string>()
  private sweepTimer?: ReturnType<typeof setTimeout>
  private idleTimer?: ReturnType<typeof setTimeout>
  private stopped = false
  /** Where journals read in a slice at a time are read: off the loop (`JournalReaders`). */
  private readonly readers = new JournalReaders()
  private readonly upgrading = new Set<string>()

  private prepareFacts(journal: ColdJournal, readable: () => boolean): void {
    const { key, snapshot } = journal
    if (snapshot.requests.length < PAGE_REQUESTS_AT || this.upgrading.has(key)) return
    this.upgrading.add(key)
    setImmediate(async () => {
      try {
        if (readable() && journal.canBuildFacts()) await this.readers.scan(key, snapshot.revision)
      } catch {
        // The full view remains valid. A later open or write can supply the index.
      } finally {
        this.upgrading.delete(key)
      }
    })
  }

  /** Writes a journal's WAL header off the host's thread before reading it in commits (`WalPrimer`). */
  private readonly primer = new WalPrimer()
  /** Where running turns' streamed rows are written (`JournalWriter`); `MAKO_JOURNAL_WRITER=0` has each journal write its own, as before. */
  private readonly writer = process.env.MAKO_JOURNAL_WRITER === "0" ? undefined : new JournalWriter()
  /** Closes the connections of journals in memory that nothing has used for a while (`LiveJournal.sleep`). */
  private readonly dormancy: JournalDormancy

  constructor(dependencies: Dependencies, hooks: RecordHooks) {
    this.dependencies = dependencies
    this.hooks = hooks
    this.dormancy = new JournalDormancy(dependencies.dormantMs)
  }

  /**
   * Each fork's parent, the point it was made at (`ForkInput.point`, as its journal keeps it) and when: what an edited
   * prompt's versions are read from (`LiveConversations.promptVersions`), without reading any journal in.
   */
  readonly forks = new Map<string, ForkFacts>()

  /** Saved conversations `open` couldn't read: kept for recovery, and said in the rail and Diagnostics. */
  readonly unopened: UnopenedConversation[] = []

  /** Lists every saved journal, as the host before this one left it, for the Thread store to register. */
  open(): JournalFacts[] {
    const { dependencies } = this
    const journals: JournalFacts[] = []
    for (const id of journalIds(dependencies.root)) {
      try {
        const facts = this.list(id, dependencies.listed?.get(id) ?? listed(dependencies.root, id))
        if (facts) journals.push(facts)
      } catch (error) {
        // Kept for recovery, and said where the person looks (`unopened`) rather than as a toast at every start.
        hostWarn("live", "a saved conversation couldn't be opened; its journal is kept", { conversation: id, error: errorMessage({ error }) })
        this.unopened.push({ conversation: id, journal: join(dependencies.root, `${id}.sqlite`), error: errorMessage({ error }) })
      }
    }
    return journals
  }

  /**
   * Lists a journal that came onto disk after `open`: one restored from the account's backup
   * (`JournalBackups.restore`). A conversation already listed or in memory stays as it is.
   */
  adopt(id: string): JournalFacts | undefined {
    if (this.residents.has(id) || this.recovered.has(id)) return undefined
    return this.list(id, listed(this.dependencies.root, id))
  }

  private list(id: string, read: ReturnType<typeof listed>): JournalFacts | undefined {
    const { dependencies } = this
    if ("error" in read) throw new Error(read.error)
    const { found } = read
    if (!found) return undefined
    const { ancestry, threadSession, unsettled, cut, tookWorkAt, nativeBindings, pin, lastMoved, ...summary } = found
    if (unsettled) this.unsettled.add(id)
    if (cut) this.cutAtRest.add(id)
    if (tookWorkAt !== undefined) this.workAtRest.set(id, tookWorkAt)
    if (ancestry) this.forks.set(id, { parentId: ancestry.parentId, point: ancestry.point, createdAt: summary.createdAt, ...ancestry.firstRequest && { firstRequest: ancestry.firstRequest } })
    dependencies.memory?.rememberBindings(id, nativeBindings, summary.createdAt)
    backfillMemory(dependencies.memory, dependencies.root, id, summary.session)
    this.recover(id, pin, lastMoved, {
      ...summary,
      session: {
        ...summary.session,
        status:
          summary.session.status === "closed"
            ? "closed"
            : summary.session.status === "ready"
              ? "ready"
              : "failed",
        connection: "disconnected",
        error:
          "The previous provider connection ended. Its saved output is available.",
      },
    })
    return {
      conversationId: id,
      createdAt: summary.createdAt,
      harness: summary.session.harness,
      threadPath: summary.threadPath,
      bindings: nativeBindings,
      ancestry,
      session: threadSession ? SessionIdSchema.parse(threadSession) : undefined,
    }
  }

  /** A conversation in memory; never reads one in. */
  get(id: string): Resident | undefined {
    return this.residents.get(id)
  }

  has(id: string): boolean {
    return this.residents.has(id)
  }

  values(): IterableIterator<Resident> {
    return this.residents.values()
  }

  ids(): string[] {
    return [...this.residents.keys()]
  }

  /** Keeps a new conversation, its journal already written. */
  add(resident: Resident): void {
    resident.journal.checkpointWith(this.primer)
    if (this.writer) resident.journal.writeWith(this.writer)
    resident.journal.rest()
    resident.journal.sleepWith(this.dormancy)
    this.residents.set(resident.snapshot.session.id, resident)
    // A fork made now joins the index as a saved one does at `open`.
    const ancestry = resident.snapshot.control?.ancestry
    if (ancestry) this.forks.set(resident.snapshot.session.id, { parentId: ancestry.parentId, point: ancestry.point, createdAt: resident.snapshot.createdAt, ...ancestry.firstRequest && { firstRequest: ancestry.firstRequest } })
  }

  private recover(id: string, pin: string | null | undefined, lastMoved: number, summary: LiveSummary): void {
    this.recovered.set(id, summary)
    this.activity.set(summary, lastMoved)
    if (pin !== undefined) this.pins.set(summary, pin)
  }

  lastMoved(id: string): number | undefined {
    const resident = this.residents.get(id)
    const summary = resident ? this.summaryOf(resident) : this.recovered.get(id)
    if (!summary) return undefined
    return Math.max(summary.createdAt, summary.promptedAt ?? 0, resident?.journal.lastMoved ?? this.activity.get(summary) ?? 0)
  }

  pinnedAccount(id: string, harness: string): string | null | undefined {
    const snapshot = this.residents.get(id)?.snapshot
    if (snapshot) return snapshot.session.harness === harness ? bindingMetadata(snapshot).pin : null
    const cold = this.recovered.get(id)
    return cold?.session.harness === harness ? this.pins.get(cold) : null
  }

  /** The session as the listing has it, without reading an unloaded conversation's transcript back. */
  session(id: string): LiveSummary["session"] | undefined {
    return this.residents.get(id)?.snapshot.session ?? this.recovered.get(id)?.session
  }

  /**
   * The listing's line for every conversation, loaded or not. A loaded one's line is kept (`summaryOf`), so listing
   * again costs a lookup for each conversation that didn't change.
   */
  listing(): LiveSummary[] {
    const listing = [...this.recovered.values()]
    for (const resident of this.residents.values()) listing.push(this.summaryOf(resident))
    return listing
  }

  /** The listing's line for one conversation, loaded or not, as `listing` has it: no other's is made. */
  summary(id: string): LiveSummary | undefined {
    const resident = this.residents.get(id)
    return resident ? this.summaryOf(resident) : this.recovered.get(id)
  }

  /**
   * The listing's lines for the conversations of `only`, in the order `listing` has them, each looked up by its ID:
   * a report of one row makes one line, never every conversation's.
   */
  listingOf(only: ReadonlySet<string>): LiveSummary[] {
    const onDisk: string[] = []
    const loaded: string[] = []
    for (const id of only) {
      if (this.recovered.has(id)) onDisk.push(id)
      if (this.residents.has(id)) loaded.push(id)
    }
    // Several of one kind go in the order they're kept, which the IDs alone say: nothing is made to find it.
    const ordered = (found: string[], kept: ReadonlyMap<string, object>) => found.length > 1 ? [...kept.keys()].filter((id) => only.has(id)) : found
    return [
      ...ordered(onDisk, this.recovered).flatMap((id) => this.recovered.get(id) ?? []),
      ...ordered(loaded, this.residents).flatMap((id) => this.summary(id) ?? []),
    ]
  }

  /**
   * A loaded conversation's line, made again only for what changed of what it's read from. A snapshot is never changed
   * in place, so each part is the same while the object it's read from is: the scans of its requests, actions and
   * transfers (`summaryFacts`) run again when its requests or its control are other objects, and the line is another
   * object only when those facts, its session or its revision are. An Apex with thousands of digests was scanned
   * three times on every listing, by every report.
   */
  private summaryOf(resident: Resident): LiveSummary {
    const { snapshot } = resident
    const held = this.summarized.get(resident)
    const facts = held && held.requests === snapshot.requests && held.control === snapshot.control ? held.facts : summaryFacts(snapshot)
    if (held && held.facts === facts && held.summary.session === snapshot.session && held.summary.revision === snapshot.revision &&
      held.summary.threadPath === snapshot.threadPath && held.summary.createdAt === snapshot.createdAt) return held.summary
    const summary = residentSummary(snapshot, facts)
    this.summarized.set(resident, { requests: snapshot.requests, control: snapshot.control, facts, summary })
    return summary
  }

  /** Whether the host before this one left a message of `id` waiting, paused or running (`open`). */
  leftUnsettled(id: string): boolean {
    return this.unsettled.has(id)
  }

  /** Whether `id` holds work for a sign-in (`hasSignInHold`): from memory when it's there, else from its journal's summary. */
  leftSignInHold(id: string): boolean {
    const resident = this.residents.get(id)
    return resident ? this.summaryOf(resident).hasSignInHold === true : this.recovered.get(id)?.hasSignInHold === true
  }

  /** Whether `id`'s last request that ran was cut short (`cutLast`): from memory when it's there, else from its journal's summary. */
  turnCut(id: string): boolean {
    const resident = this.residents.get(id)
    return resident ? cutLast(resident.snapshot.requests) : this.cutAtRest.has(id)
  }

  /** When `id` last took up work, or was sent some that waits (`workTakenAt`): from memory when it's there, else from its journal's summary. */
  tookWorkAt(id: string): number | undefined {
    const resident = this.residents.get(id)
    return resident ? workTakenAt(resident.snapshot.requests) : this.workAtRest.get(id)
  }

  /** A cut alone is insufficient. A continuation, a queued message or a sign-in hold can supersede the report. */
  strandedRequest(id: string): string | undefined {
    const resident = this.residents.get(id)
    if (resident) return strandedTurn(resident.snapshot.requests)?.id
    const summary = this.recovered.get(id)
    if (!summary || (!this.cutAtRest.has(id) && !this.unsettled.has(id))) return undefined
    // Only a previous host's cut or unfinished queue needs a first reading. Apply the same recovery as a full open.
    if (!this.stranded.has(summary)) {
      const saved = storedQueue(this.dependencies.root, id)
      if (!saved) return undefined
      this.stranded.set(summary, strandedTurn(restartedQueue(saved).requests)?.id ?? null)
    }
    return this.stranded.get(summary) ?? undefined
  }

  unsettledIds(): readonly string[] {
    return [...this.unsettled]
  }

  /** Whether `unload` let this resident go; a write through it is dropped. */
  isReleased(resident: Resident): boolean {
    return this.released.has(resident)
  }

  /** A request as the conversation keeps it: from memory when it's loaded, else read from its journal without loading it. */
  request(id: string, requestId: string): LiveRequest | undefined {
    const resident = this.residents.get(id)
    if (resident) return resident.snapshot.requests.find((request) => request.id === requestId)
    return this.recovered.has(id) ? storedRequest(this.dependencies.root, id, requestId) : undefined
  }

  /** The first message the conversation sent that wasn't taken back: from memory when it's loaded, else from its journal without loading it. */
  firstRequest(id: string): LiveRequest | undefined {
    const resident = this.residents.get(id)
    if (resident) return resident.snapshot.requests.find((request) => request.status !== "canceled")
    return this.recovered.has(id) ? storedFirstRequest(this.dependencies.root, id) : undefined
  }

  require(id: string): Resident {
    const resident = this.load(id)
    if (!resident) throw new Error("This conversation is unavailable")
    return resident
  }

  load(id: string): Resident | undefined {
    const existing = this.residents.get(id)
    if (existing) {
      existing.usedAt = this.dependencies.now?.() ?? Date.now()
      return existing
    }
    if (!this.recovered.has(id)) return undefined
    const journal = this.openJournal(id)
    const started = performance.now()
    return this.readIn(id, journal, journal.read(), started)
  }

  /**
   * `load`, a journal on disk read a slice at a time (`LiveJournal.readSliced`)
   * while the host goes on: what a window opening a conversation, or work that
   * waits for one anyway, reads it in with. A `load` meanwhile reads it at
   * once, and stands.
   */
  loadSliced(id: string): Promise<Resident | undefined> {
    if (this.residents.has(id) || !this.recovered.has(id)) return Promise.resolve(this.load(id))
    const running = this.reading.get(id)
    if (running) return running
    // Work with no name of its own is known by who asked, read now: the read goes on in slices, past its caller's stack.
    const from = this.dependencies.work?.current() ? undefined : callers(new Error().stack)
    const work = this.loadInSlices(id, from).finally(() => this.reading.delete(id))
    this.reading.set(id, work)
    return work
  }

  private async loadInSlices(id: string, from?: string): Promise<Resident | undefined> {
    const journal = this.openJournal(id)
    const started = performance.now()
    let previous: LiveSnapshot | null
    try {
      previous = await journal.readSliced(() => this.stopping(), (path, withLog) => this.readers.read(path, withLog))
    } catch (error) {
      journal.discard()
      // Cut by the host's stop: not read, and nothing's wrong with it.
      if (error instanceof StepsStopped) return undefined
      throw error
    }
    if (this.stopping()) {
      journal.discard()
      return undefined
    }
    if (this.residents.has(id) || !this.recovered.has(id)) {
      // Read in at once meanwhile, or gone: the journal open now owns the file.
      journal.discard()
      return this.load(id)
    }
    // Reading in commits the restart's changes: its WAL's header is written, and synced, off this thread first.
    await this.primer.prime(journal.file)
    if (this.stopping()) {
      journal.discard()
      return undefined
    }
    if (this.residents.has(id) || !this.recovered.has(id)) {
      journal.discard()
      return this.load(id)
    }
    return this.readIn(id, journal, previous, started, from)
  }

  /** A journal of a conversation on disk, opened to read it in. */
  private openJournal(id: string): LiveJournal {
    // A journal let go that hasn't tidied its file yet leaves that to the one opening it now, which writes ahead again.
    const releasing = this.releasing.get(id)
    if (releasing) {
      releasing.keepFile()
      this.releasing.delete(id)
    }
    return new LiveJournal(this.dependencies.root, id)
  }

  /** The conversation `journal` read as `previous`, taken on as a resident. */
  private readIn(id: string, journal: LiveJournal, previous: LiveSnapshot | null, started: number, from?: string): Resident | undefined {
    if (!previous) {
      journal.close()
      return undefined
    }
    const by = this.noteLoad()
    const unloaded = this.unloaded.get(id)
    if (unloaded) {
      hostLog("residency", "conversation reloaded", { conversation: id, ms: Math.round(performance.now() - started), blocks: previous.blocks.length, by, ...(by === UNNAMED_READER && from && { from }) })
      return this.reload(journal, previous, unloaded, by)
    }
    const snapshot = afterRestart(previous, this.dependencies.root, (provider) => this.dependencies.driver(provider)?.backgroundStop.kind === "ends-with-turn")
    this.hooks.recovered?.(previous, snapshot)
    journal.commit(snapshot, previous, undefined, "restore")
    const resident = residentOf(snapshot, journal, { usedAt: this.dependencies.now?.() ?? Date.now(), loadedBy: by })
    this.add(resident)
    this.recovered.delete(id)
    this.ownBindings(resident)
    this.scheduleSweep()
    this.hooks.loaded(resident)
    return resident
  }

  /**
   * A conversation is being read in from disk: counts it to the work that's
   * running, and names that work once when it reads in bulk (`BULK_LOADS`).
   */
  private noteLoad(): string {
    const by = this.dependencies.work?.current() ?? UNNAMED_READER
    this.loadsBy.set(by, (this.loadsBy.get(by) ?? 0) + 1)
    const sinceSweep = (this.sinceSweep.get(by) ?? 0) + 1
    this.sinceSweep.set(by, sinceSweep)
    if (sinceSweep >= BULK_LOADS && !this.bulkSaid.has(by)) {
      this.bulkSaid.add(by)
      hostWarn("residency", "one reader is loading conversations in bulk", {
        by, ...(by === UNNAMED_READER && { from: callers(new Error().stack) }), loads: sinceSweep, loaded: this.residents.size, budget: this.memoryBudget().bytes,
        hint: "a list or a job must read the listing (LiveSummary), never a journal; see BULK_LOADS",
      })
    }
    return by
  }

  /** Every reader that loaded a conversation from disk this host life, most first. */
  private loads(): ConversationMemory["loads"] {
    return [...this.loadsBy].map(([by, count]) => ({ by, count })).sort((left, right) => right.count - left.count).slice(0, 10)
  }

  /** The harness Sessions a conversation is bound to, from memory or its listing: never reads its journal in. */
  nativeIds(id: string): readonly { provider: string; nativeId: string }[] {
    const resident = this.residents.get(id)
    if (!resident) return this.recovered.get(id)?.nativeIds ?? []
    return (resident.snapshot.control?.bindings ?? []).flatMap((binding) => (binding.nativeId ? [{ provider: binding.provider, nativeId: binding.nativeId }] : []))
  }

  /**
   * Conversation `id` read where it lies (`ColdJournal`), for a window's read of one no host holds in memory: none when
   * it's in memory, being read in or let go, or when its last host wrote it running or sending; then the window's read
   * makes it resident as before. One the last host left is shown as reading it in would leave it (`afterRestart`); one
   * this host let go, exactly as it went (`reload`).
   * `releasing`: read one whose closed journal is still being let go of, as a search does. Its file is kept for the
   * read (a cold journal's opening is `journalOpened`, which keeps a releasing journal from tidying it); a window's
   * view waits for the release instead.
   */
  async cold(id: string, { releasing, refused, passive, pageRequests }: ColdOptions = {}): Promise<{ journal: ColdJournal; snapshot: LiveSnapshot; still: () => boolean } | undefined> {
    const listed = this.recovered.get(id)
    const readable = () => !!listed && this.recovered.get(id) === listed && !this.stopping() && !this.residents.has(id) && !this.reading.has(id) && (releasing || !this.releasing.has(id))
    // Why it isn't read cold, for a search: what's under way passes, what the journal is doesn't.
    const busy = () => (refused?.({ kind: "busy" }), undefined)
    if (!readable()) return busy()
    let journal: ColdJournal | undefined
    try {
      // A journal with a whole turn index is opened from it, here: a few pages. One without is walked on a reader's
      // thread first, which leaves the index; without that answer the opening reads every block here.
      const path = join(this.dependencies.root, `${id}.sqlite`)
      const scanned = turnIndexWhole(path) ? undefined : await this.readers.scan(path).catch(() => undefined)
      if (!readable()) return busy()
      journal = await inSlices(ColdJournal.opening(this.dependencies.root, id, scanned, passive, pageRequests), undefined, () => this.stopping())
    } catch (error) {
      // Cut by the host's stop: the opening closed what it opened, and nothing's wrong with the journal.
      if (error instanceof StepsStopped) return busy()
      throw error
    }
    // None, or one that keeps its own copy of its history: read only as a resident's is.
    if (!journal) return (refused?.({ kind: "structural", why: "its journal keeps its own copy of its history" }), undefined)
    // Read in, or let go, while it opened: read as that left it.
    if (!readable()) {
      journal.close()
      return busy()
    }
    const saved = journal.snapshot
    // One a window's read might refresh from its harness's own record (`LiveSources.refreshedSnapshot`: a single binding
    // that holds the history, or none written yet, as a session continued outside Mako) is read in, where that runs.
    const bindings = saved.control?.bindings ?? []
    const binding = bindings.length === 1 ? bindings[0] : undefined
    // One whose history is its session's record reads that record's newest page as it opens, as such a refresh would.
    const refreshable = !saved.baseSource && Boolean(binding?.path && binding.nativeId) &&
      (journal.length === 0 || (binding!.includesBase && onlyOpening(journal, binding!.coveredBlocks ?? 0)))
    const pending = saved.baseSource && saved.baseLiveStart !== undefined && (saved.session.status === "starting" || saved.permissions.length > 0 ||
      saved.requests.some((request) => request.status === "queued" || request.status === "held"))
    if (pending || refreshable || saved.session.status === "running" || saved.requests.some((request) => request.status === "dispatching")) {
      journal.close()
      // Its history is its harness's own record: a search reads that instead.
      if (refreshable) refused?.({ kind: "structural", why: "its history is its session's own record", ...(binding?.path && { record: { path: binding.path, harness: binding.provider } }) })
      else refused?.({ kind: "busy" })
      return undefined
    }
    if (pageRequests && !passive && journal.requestBoundary === undefined) this.prepareFacts(journal, readable)
    const unloaded = this.unloaded.get(id)
    if (!unloaded) return { journal, still: readable, snapshot: afterRestart(saved, this.dependencies.root, (provider) => this.dependencies.driver(provider)?.backgroundStop.kind === "ends-with-turn") }
    const session = unloaded.commands ? { ...saved.session, commands: unloaded.commands } : saved.session
    return { journal, still: readable, snapshot: {
      ...saved, session,
      ...unloaded.activityAt !== undefined && { activityAt: unloaded.activityAt },
      ...unloaded.nativeActivity && { nativeActivity: unloaded.nativeActivity },
    } }
  }

  /** Only the very revision this host unloaded can carry display-only work
   * across a memory sweep. A different disk revision starts afresh. */
  unloadedReview(id: string, revision: number): number | undefined {
    const review = this.unloaded.get(id)?.review
    return review?.through === revision ? review.from : undefined
  }

  /** Lets go of a conversation now when nothing is using it, as the memory budget would. */
  release(id: string): boolean {
    const resident = this.residents.get(id)
    return Boolean(resident && this.unload(resident))
  }

  /**
   * A conversation `unload` let go, back exactly as it left. None of a
   * restart's recovery applies: only what nothing was running could go.
   */
  private reload(journal: LiveJournal, saved: LiveSnapshot, unloaded: Unloaded, by: string): Resident {
    const id = saved.session.id
    const session = { ...saved.session }
    if (unloaded.commands) session.commands = unloaded.commands
    const snapshot: LiveSnapshot = { ...saved, session }
    if (unloaded.activityAt !== undefined) snapshot.activityAt = unloaded.activityAt
    if (unloaded.nativeActivity) snapshot.nativeActivity = unloaded.nativeActivity
    const resident = residentOf(snapshot, journal, {
      // Past every generation a continuation of the resident it replaces could hold.
      generation: unloaded.generation + 1,
      usedAt: this.dependencies.now?.() ?? Date.now(),
      loadedBy: by,
    })
    this.add(resident)
    this.recovered.delete(id)
    const reviewed = this.unloadedReview(id, saved.revision)
    this.unloaded.delete(id)
    this.ownBindings(resident)
    this.scheduleSweep()
    this.hooks.loaded(resident, reviewed, unloaded.children)
    return resident
  }

  /** Bindings route their driver's events by owner; the owner is not in the journal's index. */
  private ownBindings(resident: Resident): void {
    for (const binding of conversationControl(resident).bindings) this.owners.set(binding.id, resident.snapshot.session.id)
  }

  memory(): ConversationMemory {
    const plan = this.memoryPlan()
    let bytes = 0
    const held: ConversationMemory["held"] = []
    for (const resident of this.residents.values()) {
      const weight = residentWeight(this.weights, resident)
      bytes += weight
      const { session } = resident.snapshot
      held.push({ conversation: session.id, bytes: weight, pinned: this.pinned(resident), ...session.title !== undefined && { title: session.title }, ...resident.loadedBy !== undefined && { by: resident.loadedBy } })
    }
    held.sort((left, right) => right.bytes - left.bytes).splice(HELD_SHOWN)
    return { loaded: this.residents.size, unloaded: this.unloaded.size, bytes, pinnedBytes: plan.pinned, budget: this.memoryBudget().bytes, loads: this.loads(), held }
  }

  private memoryBudget() {
    return this.dependencies.conversationMemory ?? CONVERSATION_MEMORY
  }

  /** Runs `sweep` once things settle, so letting go never lands on a hot path. */
  scheduleSweep(): void {
    if (this.sweepTimer || this.stopped) return
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = undefined
      this.sweep()
    }, this.memoryBudget().sweepMs)
    this.sweepTimer.unref?.()
  }

  /**
   * A sweep once the least recently used of what stays could be idle (`ResidencyBudget.idleMs`): nothing else may
   * come to sweep a host that's quiet. Only while something besides the most recent and the pinned is in memory.
   */
  private sweepWhenIdle(): void {
    const { idleMs, recent } = this.memoryBudget()
    if (idleMs === undefined || this.idleTimer || this.stopped) return
    let loose = 0
    let oldest = Infinity
    for (const resident of this.residents.values()) {
      if (this.pinned(resident)) continue
      loose += 1
      oldest = Math.min(oldest, resident.usedAt ?? 0)
    }
    if (loose <= recent) return
    const now = this.dependencies.now?.() ?? Date.now()
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      this.scheduleSweep()
    }, Math.max(1_000, oldest + idleMs - now))
    this.idleTimer.unref?.()
  }

  private memoryPlan(): ResidencyPlan {
    // What windows' cold views hold (`ColdJournal`) is memory too: it leaves the conversations in memory that much less.
    const cold = this.dependencies.historyHeld?.() ?? 0
    return residencyPlan(
      [...[...this.residents.values()].map((resident) => ({
        id: resident.snapshot.session.id,
        usedAt: resident.usedAt ?? 0,
        weight: residentWeight(this.weights, resident) + RESIDENT_HELD_BYTES,
        pinned: this.pinned(resident),
      })), ...cold ? [{ id: COLD_VIEWS, usedAt: 0, weight: cold, pinned: true }] : []],
      this.memoryBudget(),
      this.dependencies.now?.() ?? Date.now()
    )
  }

  /**
   * Pages what each conversation is done with (`pageOut`), then lets go of
   * what the memory budget still has no room for; see `ResidencyBudget`.
   * Paging comes first: a conversation's weight is what memory keeps of it
   * once paged, and weighing an entry before measures its whole content.
   */
  private sweep(): void {
    if (this.paging) {
      this.scheduleSweep()
      return
    }
    this.paging = this.pageAll().then(() => this.unloadOverBudget()).finally(() => {
      this.paging = undefined
    })
  }

  /**
   * A batch, then a slice, at a time. Each conversation let go closes its journal's connection, and closing the last
   * one checkpoints its log and removes its files on this thread: the worker holds each batch's files first
   * (`LiveJournal.holdForClose`) and closes after, so that's done there. A sweep that let dozens go in one turn of the
   * loop held it 207 ms, and the closes of a 10-Fin load run's sweeps 2.4 to 4 s. One read in again or put to work
   * while the sweep was off the thread is found pinned or gone, and stays.
   */
  private async unloadOverBudget(): Promise<void> {
    if (this.stopped) return
    const plan = this.memoryPlan()
    let freed = 0
    let count = 0
    let until = performance.now() + UNLOAD_SLICE_MS
    for (let start = 0; start < plan.evict.length; start += HOLD_BATCH) {
      const batch = plan.evict.slice(start, start + HOLD_BATCH)
      const journals = batch.flatMap((id) => this.residents.get(id)?.journal ?? [])
      try {
        const holding = journals.flatMap((journal) => journal.holdForClose() ?? [])
        if (holding.length) {
          await Promise.all(holding)
          if (this.stopped) return
          until = performance.now() + UNLOAD_SLICE_MS
        }
        for (const id of batch) {
          if (performance.now() >= until) {
            await new Promise((resolve) => setImmediate(resolve))
            if (this.stopped) return
            until = performance.now() + UNLOAD_SLICE_MS
          }
          const resident = this.residents.get(id)
          const weight = resident ? residentWeight(this.weights, resident) + RESIDENT_HELD_BYTES : 0
          if (resident && this.unload(resident)) {
            freed += weight
            count++
          }
        }
      } finally {
        // One kept in memory after all keeps its connection, and the worker lets go of its file.
        for (const journal of journals) journal.releaseHold()
      }
    }
    this.sweepWhenIdle()
    // Who read in since the last sweep goes with what the sweep let go: a line that frees a gigabyte names who filled it.
    const loads = [...this.sinceSweep].sort((left, right) => right[1] - left[1]).slice(0, 5).map(([by, loaded]) => `${by}=${loaded}`).join(", ")
    this.sinceSweep = new Map()
    this.bulkSaid = new Set()
    if (count)
      hostLog("residency", "conversations unloaded", {
        count, freed, kept: plan.kept, pinned: plan.pinned, budget: this.memoryBudget().bytes, loaded: this.residents.size, unloaded: this.unloaded.size,
        ...loads && { loads },
      })
  }

  /**
   * What memory must keep: anything running, waiting on the person, partway
   * through an operation, or holding a change its journal does not have.
   */
  private pinned(resident: Resident): boolean {
    const { snapshot } = resident
    const control = conversationControl(resident)
    return Boolean(
      resident.driver || resident.connections.size || resident.starting || resident.exited?.size ||
        resident.opening || resident.closing || resident.hibernating || resident.waking ||
        resident.transferring || resident.checkpointing || resident.counting || resident.rewinding ||
        resident.accountSwitching || resident.signInResume || resident.autoContinue || resident.goalContinue || resident.stopping ||
        resident.sideAnswer || snapshot.side ||
        resident.storageFault || resident.timer || resident.updates.length ||
        resident.journalSnapshot !== snapshot ||
        snapshot.session.status === "running" || snapshot.session.status === "starting" ||
        // What waits on the person stays where every row reads it (`LiveConversations.waitingOn`), never read back to find it.
        snapshot.permissions.length || control.questions?.length || control.asks?.length ||
        snapshot.requests.some((request) => request.status === "queued" || request.status === "dispatching") ||
        snapshot.nativeAgents?.agents.some(isBusyProviderWork) ||
        this.hooks.busy(resident) || this.dependencies.historyShown?.(snapshot.session.id)
    )
  }

  /**
   * `MAKO_PAGING_CHECK=1`: every entry the journal's rows hold is paged as
   * soon as a commit wrote it, the turn running included, and every finished
   * request's words, so a suite run with it reads each back from its row
   * wherever it reads one.
   */
  pageAllNow(resident: Resident): void {
    if (process.env.MAKO_PAGING_CHECK !== "1" || this.released.has(resident) || resident.journalSnapshot !== resident.snapshot) return
    const { blocks, base } = resident.snapshot
    // Every field but an entry's type and id is read back, however short.
    resident.journal.pageBlocks(blocks, 0, blocks.length, Infinity, 0)
    if (base) resident.journal.pageBase(base.entries, 0, base.entries.length, Infinity, 0)
    const { requests } = resident.snapshot
    resident.journal.pageRequests(requests, 0, requests.length, Infinity, (request) => FINISHED_REQUESTS.has(request.status), 0)
    this.hooks.paged?.(resident.snapshot.session.id)
  }

  /** Pages every conversation in memory, running or not, one after another. */
  private async pageAll(): Promise<void> {
    for (const resident of Array.from(this.residents.values())) {
      if (this.stopped) return
      try {
        await this.pageOut(resident)
      } catch (error) {
        hostWarn("residency", "a conversation's entries couldn't be paged; memory keeps them", { conversation: resident.snapshot.session.id, error: errorMessage({ error }) })
      }
    }
  }

  /**
   * Pages what a conversation is done with out of memory (`paged-entries.ts`),
   * a slice at a time: its blocks and its history's entries, but the turn
   * running and the newest `WARM_CHARS` of each. A block is paged only while
   * the journal's rows hold the blocks as memory does, and a history entry
   * once its row holds it. Running or idle, pinned or not, a conversation
   * then keeps its last turns and an index of the rest.
   */
  private async pageOut(resident: Resident): Promise<void> {
    const id = resident.snapshot.session.id
    let paged = false
    const journal = resident.journal
    // What was read back since the last pass stays parsed no longer: a window reading now parses it again.
    journal.forgetReads()
    const stamp = journal.writeStamp()
    const stable = () => resident.journalSnapshot === resident.snapshot && resident.journal === journal &&
      !resident.storageFault && !resident.updates.length && journal.holdsCommit(resident.snapshot) && stamp === journal.writeStamp()
    let exact = stable()
    const current = () => this.residents.get(id) === resident && !this.released.has(resident) && !this.stopped
    for (const table of ["blocks", "base"] as const) {
      let at = 0
      for (;;) {
        if (!current()) return
        const { snapshot } = resident
        // A block is read back from its row: only while the last commit wrote every block as memory has it.
        if (table === "blocks" && (resident.journalSnapshot !== snapshot || resident.updates.length || resident.storageFault)) break
        const entries = table === "blocks" ? snapshot.blocks : snapshot.base?.entries
        if (!entries) break
        const warm = warmFrom(entries, (entry) => this.weights.entry(entry) / 2)
        const end = table === "blocks" ? Math.min(warm, runningFrom(resident)) : warm
        while (at < end && isPaged(entries[at])) at++
        if (at >= end) break
        const until = performance.now() + PAGE_SLICE_MS
        try {
          const reached = table === "blocks" ? resident.journal.pageBlocks(entries, at, end, until) : resident.journal.pageBase(entries, at, end, until)
          paged ||= reached.changed
          exact &&= reached.exact && stable()
          if (reached.changed && !exact) uncertainPaging(snapshot)
          at = reached.at
        } catch (error) {
          // Some entries may already have changed before a failed spill.
          this.hooks.paged?.(id)
          throw error
        }
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
    // A finished request's words are read back from its row: only while the last commit wrote every request as memory has it.
    for (let at = 0; ;) {
      if (!current() || !stable()) break
      const { requests } = resident.snapshot
      const end = requests.length - WARM_REQUESTS
      while (at < end && (isPaged(requests[at]) || !FINISHED_REQUESTS.has(requests[at].status))) at++
      if (at >= end) break
      const reached = journal.pageRequests(requests, at, end, performance.now() + PAGE_SLICE_MS, (request) => FINISHED_REQUESTS.has(request.status))
      paged ||= reached.changed
      at = reached.at
      await new Promise((resolve) => setImmediate(resolve))
    }
    // A commit, unload or other change can land at any yield, including
    // the one following the final replacement.
    if (paged) this.hooks.paged?.(id, exact && stable() ? resident.snapshot : undefined)
  }

  /** Lets go of a conversation nothing is using; `load` brings it back as it was. */
  private unload(resident: Resident): boolean {
    try {
      this.hooks.flush(resident)
    } catch (error) {
      this.hooks.storageFailed(resident, { error })
      return false
    }
    if (this.pinned(resident)) return false
    const { snapshot } = resident
    const id = snapshot.session.id
    const summary = this.summaryOf(resident)
    this.recover(id, bindingMetadata(snapshot).pin, resident.journal.lastMoved, summary)
    this.stranded.set(summary, strandedTurn(snapshot.requests)?.id ?? null)
    if (cutLast(snapshot.requests)) this.cutAtRest.add(id)
    else this.cutAtRest.delete(id)
    const tookWorkAt = workTakenAt(snapshot.requests)
    if (tookWorkAt === undefined) this.workAtRest.delete(id)
    else this.workAtRest.set(id, tookWorkAt)
    const reviewed = this.hooks.reviewed?.(snapshot)
    // The engine owns the Fin entries. Keep only identity evidence for the roster this revision showed.
    const children = snapshot.nativeAgents?.agents.filter(agent => agent.child)
    this.unloaded.set(id, {
      children: children?.length ? { revision: snapshot.revision, entries: children.map(agent => new WeakRef(agent)) } : undefined,
      review: reviewed === undefined ? undefined : { from: reviewed, through: snapshot.revision },
      generation: resident.generation,
      commands: snapshot.session.commands,
      activityAt: snapshot.activityAt,
      nativeActivity: snapshot.nativeActivity,
    })
    this.residents.delete(id)
    this.released.add(resident)
    const { journal } = resident
    journal.close((path) => this.hooks.compact(path))
    this.releasing.set(id, journal)
    void journal.released().finally(() => { if (this.releasing.get(id) === journal) this.releasing.delete(id) })
    this.hooks.released?.(id)
    return true
  }

  /** Whether the host has begun to stop, these conversations or the host while it still starts. */
  stopping(): boolean {
    return this.stopped || Boolean(this.dependencies.stopping?.())
  }

  /** Nothing is swept from here on; the host is stopping. */
  stop(): Promise<void> {
    this.stopped = true
    // Old unloaded journals can still be waiting on pages or checkpoint connections. None may start tidying after
    // this owner has stopped; its next open/close can reclaim the space instead.
    for (const journal of this.releasing.values()) journal.keepFile()
    clearTimeout(this.sweepTimer)
    this.sweepTimer = undefined
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    this.dormancy.stop()
    return this.readers.stop()
  }

  /** Already closed journals may still be releasing checkpoints before they can queue their compaction. */
  async releasesSettled(): Promise<void> {
    if (this.stopped) return
    await Promise.all([...this.releasing.values()].map(journal => journal.released()))
  }

  /** Before the journals close as the host stops: what the writer holds of each is written and its writes closed, awaited (`JournalWriter.closeAll`). */
  closeWrites(): Promise<void> {
    return this.writer?.closeAll() ?? Promise.resolve()
  }

  /** All resident journals closed: join their checkpoint handles before the host releases its data root. */
  stopCheckpoints(): Promise<void> {
    return Promise.all([this.primer.stop(), this.writer?.stop()]).then(() => {})
  }

  clear(): void {
    this.residents.clear()
  }
}

/**
 * The roster as a journal's last host should have left it: on a harness
 * that lets nothing outlive the turn that started it (`endsWithTurn`), an
 * entry whose turn had ended ended with that turn, though a build before
 * this one saved it at work, or as lost when its process went. It takes its
 * turn's outcome. One whose turn still ran when that host stopped is left
 * to the disconnect, which can't say how it ended.
 */
export function endedTurnsOnRead(previous: Pick<LiveSnapshot, "session" | "requests" | "nativeAgents">, endsWithTurn: (provider: string) => boolean): LiveSnapshot["nativeAgents"] {
  const requests = new Map(previous.requests.map((request) => [request.id, request]))
  const idle = previous.session.status !== "running" && previous.session.status !== "starting"
  return endWithTurns(previous.nativeAgents, (agent) => {
    const active = isActiveNativeAgent(agent)
    if ((!active && agent.state.kind !== "unknown") || !endsWithTurn(agent.provider)) return undefined
    const request = agent.requestId === undefined ? undefined : requests.get(agent.requestId)
    const end = request && requestTurnEnd(request)
    // Lost, and its turn finished: "unknown" says as much as the turn can.
    if (end) return active || end.kind !== "finished" ? end : undefined
    return active && idle ? { kind: "finished" } : undefined
  })
}

/** Whether a cold journal's blocks past `covered` are only the notices a session gives as it opens, as `refreshedSnapshot` asks. */
function onlyOpening(journal: ColdJournal, covered: number): boolean {
  for (let index = covered; index < journal.length; index++) {
    const block = journal.at(index)
    if (block?.type !== "event" || block.setup !== true) return false
  }
  return true
}

function restartedQueue(previous: Pick<LiveSnapshot, "control" | "requests">) {
  const strandedTransfers = new Set(
    previous.control?.transfers
      .filter(
        (transfer) =>
          transfer.state.kind === "accepted" &&
          previous.requests.some(
            (request) =>
              request.id === transfer.input.id &&
              request.status === "queued"
          )
      )
      .map((transfer) => transfer.input.id) ?? []
  )
  const restartError =
    "The host restarted before the provider switch was activated. Submit a new switch to retry."
  // A request still dispatching in a journal no host is writing was cut
  // short by a host that never reached `stop()`: it died, or was killed.
  // A continuation that host had scheduled died with it.
  const requests = clearAutoContinue(
    interruptRequests(
      previous.requests,
      "host-crashed",
      "Mako closed unexpectedly while this turn was running; whether the provider finished it is unknown"
    ).map((request) =>
      strandedTransfers.has(request.id) &&
      request.status === "queued"
        ? {
            ...request,
            status: "failed" as const,
            error: restartError,
            failure: "resume-failed" as const,
          }
        // Messages still waiting are paused, as a quit pauses them (`closeForExit`): the queue says so and offers
        // Resume. Left queued behind a turn the restart cut short, nothing would ever send them and nothing said why.
        : request.status === "queued" && !compactionPending(previous.control?.compactionRecovery)
          ? { ...request, status: "held" as const }
          : request
    )
  )
  return { requests, strandedTransfers, restartError }
}

/**
 * A journal no host is writing, as this host takes it on: whatever was in
 * flight when the last one ended is settled, and nothing it was doing goes
 * on by itself.
 */
function afterRestart(previous: LiveSnapshot, root: string, endsWithTurn: (provider: string) => boolean): LiveSnapshot {
  const healed = endedTurnsOnRead(previous, endsWithTurn)
  if (healed !== previous.nativeAgents) {
    const ended = healed?.agents.filter((agent, index) => agent !== previous.nativeAgents?.agents[index]).length ?? 0
    hostLog("residency", "roster entries a build before saved at work or lost ended with their turns", { conversation: previous.session.id, harness: previous.session.harness, ended })
  }
  const { requests, strandedTransfers, restartError } = restartedQueue(previous)
  const snapshot: LiveSnapshot = {
    ...previous,
    nativeAgents: disconnectNativeAgents(healed),
    goal: previous.goal?.status === "active"
      ? { ...previous.goal, status: "paused", pending: undefined, note: "Paused when Mako restarted." }
      : previous.goal && { ...previous.goal, pending: undefined },
    control: previous.control
      ? {
          ...previous.control,
          approvalResponses: previous.control.approvalResponses?.map(receipt =>
            receipt.state.kind === "dispatching" ? { ...receipt, state: {
              kind: "uncertain" as const,
              reason: "The host restarted before approval submission was confirmed. It will not be sent again automatically.",
            } } : receipt
          ),
          actions: previous.control.actions?.map((action) =>
            action.state.kind === "dispatching" ||
            (action.input.kind === "compact" &&
              action.state.kind === "accepted")
              ? {
                  ...action,
                  state: {
                    kind: "uncertain" as const,
                    reason:
                      "The host restarted before this provider action was confirmed. It will not be retried automatically.",
                  },
                }
              : action
          ),
          // One under way has an unknown outcome and fails. One that waited behind another switch, or for its time,
          // never started: it goes once its conversation is read in (`LiveConversations` `loaded`), or at its time.
          // One whose message waits in the queue (a Stop held it, or a failed close took it back) waits with that
          // message; a stranded one's retry carries the words its message has now.
          transfers: previous.control.transfers.map((transfer) => {
            // A move has no message to wait with, and what it was decided on went with the last host.
            if (transfer.compaction && (transfer.state.kind === "queued" || transfer.state.kind === "preparing")) return { ...transfer, state: { kind: "queued" as const } }
            if (quietSwitch(transfer) && (transfer.state.kind === "queued" || transfer.state.kind === "preparing")) return retiredMove(transfer, RESTART_RETIRED_MOVE)
            const own = previous.requests.find((request) => request.id === transfer.input.id && (request.status === "queued" || request.status === "held"))
            if (own && (transfer.state.kind === "queued" || transfer.state.kind === "preparing"))
              return { ...transfer, state: { kind: "queued" as const } }
            return transfer.state.kind === "preparing" ||
              (transfer.state.kind === "queued" && !transfer.behind && !transfer.retry) ||
              strandedTransfers.has(transfer.input.id)
              ? {
                  ...transfer,
                  ...(own && { input: carryingWords(transfer.input, own) }),
                  state: {
                    kind: "failed" as const,
                    error: restartError,
                  },
                }
              : transfer
          }),
        }
      : undefined,
    session: {
      ...previous.session,
      executionContext: disconnectedContext(previous.session.executionContext),
      status:
        previous.session.status === "closed"
          ? "closed"
          : previous.session.status === "ready"
            ? "ready"
            : "failed",
      connection: "disconnected",
      error:
        previous.session.status === "running"
          ? "The host restarted before completion was confirmed. Saved output is available."
          : undefined,
    },
    permissions: [],
    requests,
  }
  const crashed = previous.requests.find((request) => request.status === "dispatching")
  const interruption = snapshot.requests.find((request) => request.id === crashed?.id)?.interruption
  if (crashed && interruption) {
    const closing = closeCutOffCalls(snapshot.blocks, crashed.id)
    snapshot.blocks = reduceLiveUpdates(snapshot.blocks, closing)
    const record = recordCutOffCalls(snapshot.blocks, crashed.id, undefined, join(root, "context", "interrupted", crashed.id))
    const told: Interruption = { ...interruption, ...record }
    if (closing.length) told.closed = closing.map((update) => update.id)
    snapshot.requests = snapshot.requests.map((request) => (request.id === crashed.id && request.interruption ? { ...request, interruption: told } : request))
  }
  return snapshot
}

/**
 * Where the newest `WARM_CHARS` of `entries` begin, or the first entry paged already after which all are warm. Each
 * entry's characters are its JSON's, measured once while it's the same object (`chars`): stringified again at each
 * page-out, the warm end of a conversation with long outputs held the thread up to 94 ms with 30 Fins at work.
 */
function warmFrom(entries: readonly Entry[], chars: (entry: Entry) => number): number {
  let total = 0
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]
    if (isPaged(entry)) return index + 1
    total += chars(entry)
    if (total > WARM_CHARS) return index + 1
  }
  return 0
}

/** Where the turn under way begins, its blocks still changing; the end when none is. */
function runningFrom({ snapshot }: Resident): number {
  const running = snapshot.session.status === "running" || snapshot.session.status === "starting" ||
    snapshot.requests.some((request) => request.status === "dispatching")
  if (!running) return snapshot.blocks.length
  let index = snapshot.blocks.length - 1
  while (index > 0 && !isTurnStart(snapshot.blocks[index])) index--
  return Math.max(0, index)
}

function residentWeight(weights: ContentWeights, { snapshot }: Resident): number {
  return weights.of({
    blocks: snapshot.blocks,
    base: snapshot.base,
    requests: snapshot.requests,
    control: snapshot.control,
    configOptions: snapshot.session.configOptions,
  })
}

/** The functions a stack names past this file's, nearest first: work with no name of its own is known by who called it. */
function callers(stack: string | undefined): string {
  return (stack ?? "").split("\n").slice(1).filter((line) => !line.includes("live-records")).slice(0, 4).map((line) => /at (?:async )?(\S+)/.exec(line)?.[1]).filter(Boolean).join(" < ")
}

/** The folder a held message waits for, for the listing (`LiveSummary.folderHold`). */
function folderHeldAt(requests: readonly LiveRequest[]): Pick<LiveSummary, "folderHold"> {
  const path = requests.find((request) => request.folder && request.status === "held")?.folder?.path
  return path === undefined ? {} : { folderHold: path }
}

/** What a listing line says that is read by scanning a conversation's requests and its control: the costly part of it. */
type SummaryFacts = Pick<LiveSummary, "hasCompactionRecovery" | "hasSignInHold" | "folderHold" | "hasSessionQuestions" | "waitingOn" | "waitingFor" | "nativePaths" | "nativeIds" | "wakeAt" | "promptedAt">

/** A pure reading of a snapshot's requests and control, so it holds for as long as both are the same objects. */
function summaryFacts(snapshot: Pick<LiveSnapshot, "requests" | "control">): SummaryFacts {
  const wakes = sooner(wakeAt(snapshot.requests), transferDue(snapshot.control))
  const promptedAt = personPromptedAt(snapshot.requests, snapshot.control?.actions)
  return {
    ...compactionPending(snapshot.control?.compactionRecovery) && { hasCompactionRecovery: true },
    hasSignInHold: snapshot.requests.some(request => request.signIn && request.status !== "canceled"),
    ...folderHeldAt(snapshot.requests),
    hasSessionQuestions: Boolean(snapshot.control?.questions?.length),
    ...askedListing(snapshot.control?.asks),
    nativePaths: snapshot.control?.bindings.flatMap((binding) =>
      binding.path ? [binding.path] : []
    ),
    nativeIds: snapshot.control?.bindings.flatMap((binding) =>
      binding.nativeId ? [{ provider: binding.provider, nativeId: binding.nativeId }] : []
    ),
    ...wakes !== undefined && { wakeAt: wakes },
    ...promptedAt !== undefined && { promptedAt },
  }
}

/** The listing's line for a loaded conversation: what was scanned of it (`summaryFacts`) and what its snapshot says outright. */
function residentSummary(snapshot: LiveSnapshot, facts: SummaryFacts): LiveSummary {
  const { wakeAt: wakes, promptedAt, ...scanned } = facts
  return {
    ...scanned,
    session: snapshot.session,
    revision: snapshot.revision,
    threadPath: snapshot.threadPath,
    createdAt: snapshot.createdAt,
    ...wakes !== undefined && { wakeAt: wakes },
    ...promptedAt !== undefined && { promptedAt },
  }
}

/** The soonest a held request sends itself, if one waits for a time. */
export function wakeAt(requests: readonly LiveRequest[]): number | undefined {
  let soonest: number | undefined
  for (const request of requests) {
    const hold = holdOf(request)
    const at = hold && holdDue(hold)
    if (at !== undefined && (soonest === undefined || at < soonest)) soonest = at
  }
  return soonest
}
