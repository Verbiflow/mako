import type { SessionPublication, ThreadCatalog, ThreadStore } from "../threads/index.js"
import type { RemoteAppHint } from "../contracts/remote-app.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"
import { LISTED_ASK_OPTIONS, LISTED_LINEAGE, LISTED_PER_FRAME, LISTED_PER_OWNER, ReportedSessionSchema, rowsForLink, sameApex, sameHead, type ListedAsking, type ListedHead, type ListedMove, type ListedSession, type ListedState, type ReportedSession, type SessionsReport } from "@mako/protocol/thread-listing"
import type { ArchiveSession } from "@mako/protocol/session-history"
import type { ThreadRef } from "@mako/sessions"
import { listedUnderApex } from "../contracts/agents.js"
import { finAskWaiting } from "../contracts/children.js"
import type { FinAsk, NativeAgent } from "../contracts/native-agents.js"
import type { LifecycleWork } from "../contracts/app-lifecycle.js"
import type { CheckoutHead } from "../contracts/checkout-heads.js"
import { drivePath, projectFolder } from "../contracts/worktree-paths.js"
import { coldHistoryRow, internalReviewSession, listedAsThread } from "../contracts/thread-list.js"
import { nativeStartedAt } from "../contracts/worked-at.js"
import { leadSession, threadName } from "../contracts/thread-names.js"
import type { ExternalThreadActivity } from "../contracts/host-events-boot.js"
import type { LiveSummary } from "../contracts/live-conversations.js"
import { holdsRetainedImage } from "./stream-merging.js"
import type { SessionExecution } from "../contracts/thread-execution.js"
import { SessionIdSchema, ThreadIdSchema, type SessionId, type ThreadId, type ThreadPlacement } from "../contracts/thread-identity.js"
import { BASE_PATCH_LIVE_FORM, COMPACT_LIVE_FORM, COMPACT_LIVE_VERSION, EPHEMERAL_LIVE_VERSION, LIVE_FORM, Payload, SESSIONS_VERSION, WHOLE_LIVE_FORM, linkLiveForm, type LiveForm, type RuntimeLink, type ServedRuntime } from "@mako/protocol"
import type { HostWork } from "../base/event-loop.js"
import type { Foreground } from "../base/foreground.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { ToolSteps } from "../contracts/tool-steps.js"
import { encodeRuntimeEvent, readEventLine, type RuntimeEvent, type RuntimeEventChannel } from "../contracts/runtime-value.js"
import { DIRECT_KEPT, GATEWAY_KEPT, KeptUpdates, gatewayEventLine, keptAsSent, historyChangedNotice, liveLines, servedFor, writtenFor, type DirectSink, type KeptBound, type KeptReadings, type KeptUpdate, type NumberFloor } from "../transport/index.js"
import type { OwnerReading } from "../contracts/sync-readings.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { unreservedNumbers } from "../base/update-numbers.js"
import { archivedByKeys, liveArchiveKeys, threadArchiveKey } from "../contracts/thread-lifecycle.js"
import { namedUuid } from "./cloud-moves.js"
import { finActivity, keepsParent, ownerFins, publishedWork, rememberFins } from "./fin-window.js"
import { syncChangeAt, syncTier } from "./sync-window.js"
import { asks, needsYouWaiting, type Waiting } from "@mako/protocol/attention"

/** A rail row as the report reads it: a session one of this Mac's harnesses keeps, placed in its Thread and Session. */
export type NativeRow = Pick<ThreadRef, "harness" | "nativeId" | "path" | "cwd" | "workspace" | "worktrees" | "lineage" | "title" | "startedAt" | "updatedAt" | "threadId" | "sessionId" | "archived" | "copyOnly" | "nativeArchived" | "locked" | "heldBy" | "parent" | "nativeAgent" | "cold">

/** An archive can arrive before the catalog refreshes the row. */
function hiddenNative(hidden: ReadonlySet<string>, harness: string, nativeId: string, path: string): boolean {
  return hidden.size > 0 && (hidden.has(threadArchiveKey({ kind: "native", provider: harness, nativeId })) || hidden.has(threadArchiveKey({ kind: "file", path })))
}

/** What the report reads of this host: its conversations, their work, the sessions its harnesses keep, and its Thread store. */
export type ReportSources = {
  publication?: SessionPublication
  /** The owner keeps the remainder for uploads, including Fins and Sessions without a project. */
  unlisted?(rows: ReportedSession[]): void
  archive?: {
    native(missing: ReadonlySet<string>): readonly NativeRow[]
    parent(thread: ThreadId): ArchiveSession["parent"]
  }
  /** Every conversation this host has, loaded or not (`LiveConversations.summaries`). */
  summaries(): readonly LiveSummary[]
  /**
   * Every session this Mac's harnesses keep that the sync window may take (`HostCatalog.recent`: moved within it, or a
   * Session of a Thread that did), the ones a terminal or another app runs included, each with the Thread and Session
   * the catalog placed it in; never cut to the rail's length. A Mako conversation's own session is among them.
   */
  native(): readonly NativeRow[]
  /** What a native session's process is doing, by its path, as the activity engine reads it. */
  activity(path: string): ExternalThreadActivity | undefined
  /** The lifecycle's work, which says which conversations work or wait (`lifecycleWork`). */
  work(): readonly LifecycleWork[]
  /** What a conversation waits on, and its line, while it waits (`LiveConversations.waitingOn`). */
  waitingOn(conversationId: string): Waiting | undefined
  /**
   * The keys of everything archived here (`ThreadArchives.snapshot().keys`), read once a report: a conversation whose
   * listing names one (`liveArchiveKeys`) is its owner's word, so every other device's list drops it too.
   */
  hidden(): ReadonlySet<string>
  /** The last recorded work in this conversation, read from the listing or the live journal in memory. */
  lastMoved(conversationId: string): number | undefined
  placement(conversationId: string): ThreadPlacement | undefined
  /** The Session's place among its Thread's Sessions as this host's store keeps them (`ReportedSession.order`); undefined where unknown. */
  sessionOrder?(placement: ThreadPlacement): number | undefined
  /** Whether a Thread is a child's whose Apex is here (`listedUnderApex`): it goes up inside its parent's Thread, never as a row. */
  childThread?(thread: ThreadId): boolean
  /**
   * Who may execute each of these Sessions (`ThreadStore.executionsOf`), asked once a report for every row's Session,
   * so a report reads the store once however many rows it has, and not at all while nothing was committed.
   */
  executions(sessions: readonly SessionId[]): ReadonlyMap<SessionId, SessionExecution>
  /** Each of these Threads' names (`ThreadStore.titlesOf`), asked once a report as `executions` is. */
  titles(threads: readonly ThreadId[]): ReadonlyMap<ThreadId, { title?: string; titleSource?: string }>
  /** What the person marked each of these Threads with (`ThreadStore.marksOf`), asked once a report as `titles` is. */
  marks?(threads: readonly ThreadId[]): ReadonlyMap<ThreadId, ThreadMarkEntry>
  /** The Session each of these that is a fork was forked from (`ThreadStore.forksOf`), asked once a report as `executions` is. */
  forks?(sessions: readonly SessionId[]): ReadonlyMap<SessionId, SessionId>
  /** A move of this Thread to the cloud under way here (`MovesUnderWay`), said on each of its rows while it goes. */
  moving?(thread: ThreadId): ListedMove | undefined
  /**
   * The Thread worktree a folder is in, if it is in one this Mac made: the project folder it stands for on the rail
   * (`projectFolder` over the Thread store's worktrees) and its branch. Read from what the store holds.
   */
  worktree?(folder: string): { project: string; branch: string } | undefined
  /**
   * The same folder in the project, for a folder in a worktree no `worktree` or row names it by: one a tool other than
   * Mako made, or one that's gone, as hosts remember it (`WorktreeOrigins.projectFolder`).
   */
  origin?(folder: string): string | undefined
  /**
   * What a project folder has checked out, as far as this host has read it (`CheckoutHeadService.known`); undefined
   * until then, and the source starts reading it, so a later report says it.
   */
  head?(project: string): CheckoutHead | null | undefined
  /**
   * A project folder's identity on every device (`ProjectIdentities.peek`), as far as this host has read it: undefined
   * or null until then (or for one with none), and the source starts reading it, so a later report says it.
   */
  identity?(project: string): string | null | undefined
  /**
   * A Thread worktree's origin on GitHub and the branch it pushes to, as far as this host has read them; undefined
   * until then (or for one with neither), and the source starts reading them, so a later report says them.
   */
  repository?(folder: string): ReportedSession["repository"]
  /** How many things a conversation whose turn ended still waits on (`backgroundWork`); undefined while none. */
  background?(conversationId: string): number | undefined
  /** What one of a conversation's Fins asks the person, which its row waits on (`finAsking`). */
  asking?(conversationId: string): FinAsking | undefined
  /** What a conversation's agent asked through Mako's tools, which its row waits on (`LiveConversations.askWaiting`). */
  asked?(conversationId: string): Waiting | undefined
  /** The complete roster, before limiting what the link carries. */
  roster?(conversationId: string): readonly NativeAgent[] | undefined
  /** A conversation's Fins, as its roster lists them for every other device (`listedFins`). */
  fins?(conversationId: string): ReportedSession["fins"]
  /** The deliberate Apex a conversation is the Apex's own conversation of, as its row lists it (`Apexes.listed`). */
  apex?(thread: ThreadId, conversationId: string): ReportedSession["apex"]
  now(): number
}

/** A Fin's ask on its Apex's row: what the row waits on, and the ask a phone answers in a tap. */
type FinAsking = { waiting: Waiting; asking: Omit<ListedAsking, "under"> }

/** What the person's row says of a Fin's ask that's theirs (`Agents.personAsk`): the Fin's name before its line. */
export function finAsking(found: { fin: ThreadId; name: string; line: string; ask: FinAsk; more: number } | undefined): FinAsking | undefined {
  if (!found) return undefined
  const options = found.ask.options?.slice(0, LISTED_ASK_OPTIONS).map((option) => (option.label.length > 80 ? `${option.label.slice(0, 79)}…` : option.label))
  const asking: FinAsking["asking"] = { fin: found.fin, name: found.name.slice(0, 200), ask: found.ask.id }
  if (options?.length) asking.options = options
  if (options && found.ask.recommended !== undefined && found.ask.recommended < options.length) asking.recommended = found.ask.recommended
  if (found.more) asking.more = found.more
  const waiting = finAskWaiting(found.ask, found.name, found.line)
  return { waiting: { for: waiting.for, line: line(waiting.line) }, asking }
}

const iso = (ms: number) => new Date(ms).toISOString()
const line = (text: string) => (text.length > 200 ? `${text.slice(0, 199)}…` : text)

/** The conversation a native session is opened as when another device opens it: named from its Session, so two devices opening it at once open one. */
export function nativeConversation(session: string): string {
  return namedUuid(`mako native session conversation\0${session}`)
}

/** Whether a row's Session is at work, or its Thread on its way: it goes first, and is listed whatever its age. */
export const busyRow = (row: Pick<ReportedSession, "state" | "move">) => row.state === "working" || row.state === "waiting" || row.state === "moving" || row.move !== undefined

/** How a list ranks two rows of one Session: one at work over one at rest, then the one that moved last. */
function preferred(left: ReportedSession, right: ReportedSession): ReportedSession {
  if (busyRow(left) !== busyRow(right)) return busyRow(left) ? left : right
  return right.activityAt > left.activityAt ? right : left
}

/** What a list shows of a conversation that its own turns move: where it stands, its title, what it waits on, and its background work. */
export type ConversationShown = Pick<ReportedSession, "state" | "title" | "waitingOn" | "waitingFor" | "background" | "promptedAt" | "asking" | "fins">

/**
 * What a conversation waits on the person for, by the one rule every surface asks by: what it names (an approval, a
 * question, `waitingOn`), else, while its lifecycle has it waiting on the person with nothing more to say, needs-you.
 * Undefined when nothing it says asks (`asks`, the protocol's own predicate).
 */
export function personWaiting(said: Waiting | undefined, working: LifecycleWork["status"] | undefined): Waiting | undefined {
  const waiting = said ?? (working === "waiting" ? needsYouWaiting(undefined) : undefined)
  return waiting && asks(waiting.for) ? waiting : undefined
}

/**
 * What a list shows of one of this host's conversations that its own turns move, as its row says it: each conversation's
 * row is made with this (`ownedSessions`), and each of its batches is checked against it (`SessionPublisher.own`), so
 * whether a batch moved anything a list shows is decided by the row's own rule, never a second one. `working` is the
 * lifecycle's word on it; `execution`, when known, whether it's leaving this host; `background`, what its ended turn
 * left running, said only while that's why it's at work; `promptedAt`, the person's last message to it
 * (`personPromptedAt`), which moves its project on every rail, a steer into a running turn included.
 */
export function conversationShown(conversation: {
  session: Pick<LiveSummary["session"], "id" | "status" | "title">
  working: LifecycleWork["status"] | undefined
  execution?: SessionExecution | undefined
  waitingOn: (conversationId: string) => Waiting | undefined
  background?: number | undefined
  promptedAt?: number | undefined
  asking?: ((conversationId: string) => FinAsking | undefined) | undefined
  /**
   * Whether a Fin's Thread may be shown asking from this row (the account's publication). Asked only when one asks: the
   * publication behind it was computed again on every batch a Thread store write had dropped it after, 2 s of a
   * 10-Fin load run's host thread for a check that is rarely needed.
   */
  finAllowed?: ((fin: string) => boolean) | undefined
  /** What its agent asked through Mako's tools (`LiveConversations.askWaiting`). */
  asked?: ((conversationId: string) => Waiting | undefined) | undefined
  fins?: ((conversationId: string) => ReportedSession["fins"]) | undefined
}): ConversationShown {
  const { session, working, execution } = conversation
  const state: ListedState = execution?.state === "leaving" || execution?.state === "in-transit" ? "moving"
    : working === "waiting" ? "waiting"
    : working ? "working"
    : session.status === "failed" ? "failed"
    : session.status === "running" || session.status === "starting" ? "working"
    : "idle"
  const shown: ConversationShown = { state }
  if (session.title) shown.title = line(session.title)
  if (conversation.promptedAt !== undefined) shown.promptedAt = iso(conversation.promptedAt)
  if (state === "working" && session.status !== "running" && session.status !== "starting" && conversation.background) shown.background = conversation.background
  if (state === "waiting") {
    // A native agent of its waiting on the person says nothing more than that it does.
    const on = personWaiting(conversation.waitingOn(session.id), working) ?? needsYouWaiting(undefined)
    shown.waitingOn = on.line
    shown.waitingFor = on.for
  }
  // Its own ask goes first; a Fin's waits behind it, and a move says nothing more.
  const under = state === "working" || state === "idle" || state === "failed" ? state : undefined
  // What its agent asked through Mako's tools leaves it working or idle, and waits on the person all the same.
  const asked = under && conversation.asked?.(session.id)
  const fin = under && !asked && conversation.asking?.(session.id)
  if (asked) {
    shown.state = "waiting"
    shown.waitingOn = asked.line
    shown.waitingFor = asked.for
    delete shown.background
  } else if (fin && (!conversation.finAllowed || conversation.finAllowed(fin.asking.fin))) {
    shown.state = "waiting"
    shown.waitingOn = fin.waiting.line
    shown.waitingFor = fin.waiting.for
    shown.asking = { ...fin.asking, under }
    delete shown.background
  }
  const fins = conversation.fins?.(session.id)
  if (fins) shown.fins = fins
  return shown
}

/** A checkout's head as a list says it: what it has checked out, without where its worktree's main checkout is. */
export function listedHead(head: CheckoutHead): ListedHead {
  return head.kind === "detached" ? { kind: "detached", commit: head.commit } : { kind: head.kind, name: head.name }
}

/**
 * The harnesses a Session ran in before `harness`, oldest first, each once in a row, as its rail row wears them: from
 * every harness it ran in, in order, the current one last.
 */
function earlierHarnesses(ran: readonly string[], harness: string): string[] {
  const order: string[] = []
  for (const each of ran) if (order.at(-1) !== each) order.push(each)
  if (order.at(-1) === harness) order.pop()
  return order.slice(-LISTED_LINEAGE)
}

/** Each Thread's last activity, as the newest of its rows': a Thread is in the window whole, its older Sessions too. */
export function threadActivity(rows: readonly Pick<ReportedSession, "thread" | "activityAt">[]): Map<string, string> {
  const newest = new Map<string, string>()
  for (const row of rows) if ((newest.get(row.thread) ?? "") < row.activityAt) newest.set(row.thread, row.activityAt)
  return newest
}

/** One deadline for the list, or for a cached upload scope that also distinguishes the first day. */
export function nextSyncChange(rows: readonly ReportedSession[], now: number, tiers: boolean): number {
  let at = Infinity
  for (const time of threadActivity(rows).values()) at = Math.min(at, syncChangeAt(Date.parse(time), now, tiers))
  const seen = new Set<string>()
  for (const row of rows) {
    if (!row.fins || seen.has(row.thread)) continue
    seen.add(row.thread)
    for (const fin of finActivity(row) ?? []) {
      if (!fin.busy) at = Math.min(at, syncChangeAt(fin.at, now, tiers))
    }
  }
  return at
}

export type ArchiveSource = Pick<ReportedSession, "session" | "thread" | "conversation" | "harness" | "nativeId" | "activityAt" | "generation" | "project" | "threadTitle"> &
  Pick<ArchiveSession, "parent" | "kind"> & { localFolder?: string; readingPath?: string; createdAt?: string }

interface PlacedConversation {
  summary: LiveSummary
  placed: ThreadPlacement
}

/** The recent rail omits local children and cold standalone records. Never add those rows to the feed. */
function archiveSources(sources: ReportSources, report: {
  rows: ReportedSession[]
  children: PlacedConversation[]
  opened: ReadonlySet<string>
  hidden: ReadonlySet<string>
  summaries: readonly LiveSummary[]
  window: readonly NativeRow[]
  executions: ReadonlyMap<string, SessionExecution>
}) {
  const { archive, publication } = sources
  const { rows, children, opened, hidden, summaries, window } = report
  if (!archive || !publication) return
  const result: ArchiveSource[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    seen.add(row.session)
    if (row.nativeId && !row.move && row.state !== "moving") result.push({ ...row, kind: row.capture ? "native" : "journal" })
  }
  const extra = new Map<SessionId, Omit<ArchiveSource, "generation">>()
  for (const { summary, placed } of children) {
    const { id, harness, nativeId } = summary.session
    if (!publication.conversations.has(id) || seen.has(placed.session)) continue
    seen.add(placed.session)
    if (!nativeId || publication.natives.get(`${harness}\n${nativeId}`) !== placed.session ||
      sources.moving?.(placed.thread)) continue
    const parent = archive.parent(placed.thread)
    if (!parent || !publication.sessions.has(parent.session) || !publication.threads.has(parent.thread)) continue
    extra.set(placed.session, { session: placed.session, thread: placed.thread, conversation: id, harness, nativeId, parent,
      kind: "journal", activityAt: iso(Math.max(summary.createdAt, sources.lastMoved(id) ?? 0)) })
  }
  // The archive names a Session once, but its journal may have run under several native identities.
  // Read earlier bindings from the same placement without replacing the journal on another device.
  const prior = new Map<string, string>()
  for (const summary of summaries) {
    const { session } = summary
    if (!summary.nativeIds?.length || summary.elsewhere || !publication.conversations.has(session.id) ||
        (hidden.size && archivedByKeys(liveArchiveKeys(summary), hidden, undefined))) continue
    for (const { provider, nativeId } of summary.nativeIds) {
      if (provider === session.harness && nativeId === session.nativeId) continue
      const key = `${provider}\n${nativeId}`
      if (publication.natives.has(key)) prior.set(key, session.id)
    }
  }
  const missing = new Set(prior.keys())
  for (const [key, session] of publication.natives) if (!seen.has(session)) missing.add(key)
  const older = missing.size ? archive.native(missing) : []
  for (const ref of older) {
    const { harness, nativeId, path, updatedAt } = ref
    if (!ref.sessionId || seen.has(ref.sessionId) || publication.natives.get(`${harness}\n${nativeId}`) !== ref.sessionId ||
      !updatedAt || opened.has(path) || (ref.archived && !coldHistoryRow(ref)) || ref.copyOnly || ref.nativeArchived || !listedAsThread(ref) ||
      hiddenNative(hidden, harness, nativeId, path)) continue
    const session = SessionIdSchema.safeParse(ref.sessionId)
    const thread = ThreadIdSchema.safeParse(ref.threadId)
    if (!session.success || !thread.success || sources.moving?.(thread.data) || sources.childThread?.(thread.data)) continue
    const cwd = ref.workspace ?? ref.cwd
    const project = cwd && (sources.worktree?.(cwd)?.project ?? projectFolder(ref.worktrees, cwd) ?? cwd)
    extra.set(session.data, { session: session.data, thread: thread.data, conversation: nativeConversation(session.data),
      harness, nativeId, kind: "native", activityAt: updatedAt,
      ...project && { localFolder: sources.origin?.(project) ?? project } })
  }
  if (extra.size) {
    const executions = sources.executions([...extra.keys()])
    const titles = sources.titles([...extra.values()].map(row => ThreadIdSchema.parse(row.thread)))
    for (const [session, row] of extra) {
      const execution = executions.get(session)
      if (execution?.state !== "here" || !publication.sessions.has(session) || !publication.threads.has(row.thread)) continue
      const title = titles.get(ThreadIdSchema.parse(row.thread))?.title
      result.push({ ...row, generation: execution.generation, ...title && { threadTitle: line(title) } })
    }
  }
  const readings = result.filter(row => row.parent || row.kind === "native")
  if (prior.size) {
    const admitted = new Map<string, ArchiveSource>()
    for (const row of rows) {
      const execution = report.executions.get(row.session)
      if (!row.capture && !row.move && row.state !== "moving" && execution?.state === "here" && execution.owner.kind === "device")
        admitted.set(row.session, row)
    }
    for (const row of readings) if (row.parent) admitted.set(row.session, row)
    const include = (ref: NativeRow) => {
      const { harness, nativeId, updatedAt, path } = ref
      const key = `${harness}\n${nativeId}`
      const owner = ref.sessionId && admitted.get(ref.sessionId)
      if (!owner || owner.conversation !== prior.get(key) || publication.natives.get(key) !== owner.session ||
          owner.thread !== ref.threadId || owner.parent?.thread !== ref.parent?.thread || owner.parent?.session !== ref.parent?.session ||
          !updatedAt || !path || ref.archived || ref.cold || ref.copyOnly || ref.nativeArchived || internalReviewSession(ref) ||
          hiddenNative(hidden, harness, nativeId, path)) return
      readings.push({ session: owner.session, thread: owner.thread, conversation: owner.conversation, generation: owner.generation,
        parent: owner.parent, harness, nativeId, activityAt: updatedAt, readingPath: path })
    }
    for (const ref of window) include(ref)
    for (const ref of older) include(ref)
  }
  return { archive: result, readings }
}

/**
 * The Sessions this host owns, as the account's list shows them, one row each: its conversations, closed ones
 * included, and the sessions its harnesses keep that Mako hasn't opened (a terminal's Claude Code, Cursor's editor,
 * Codex's CLI), each filed under a Session whose owner is here (or which is leaving here, or released and not yet
 * claimed: `moving`), at the generation the store holds. Those of every Thread in the sync window, whole, any at work
 * now (`syncTier`), and every Apex's, however quiet: the ones at work first, then by their Thread's last activity, then their own, newest first.
 * A Session that runs elsewhere is the other owner's to say; an archived conversation isn't listed, nor is a session
 * its harness deleted or archived.
 */
export function ownedSessions(sources: ReportSources, quiet?: (rows: ReportedSession[], archive?: ArchiveSource[], readings?: ArchiveSource[]) => void): ReportedSession[] {
  const work = new Map(sources.work().map((item) => [item.id, item.status]))
  const now = sources.now()
  // Every path a conversation of this host reads, closed ones included: its session is that conversation's to list.
  const opened = new Set<string>()
  const summaries = sources.summaries()
  for (const summary of summaries) {
    if (summary.threadPath) opened.add(summary.threadPath)
    for (const path of summary.nativePaths ?? []) opened.add(path)
  }
  const hidden = sources.hidden()
  // The rows that may be listed, each placed in its Thread and Session; what the store says of those is read for all
  // of them at once below.
  const conversations: PlacedConversation[] = []
  const children: PlacedConversation[] = []
  for (const summary of summaries) {
    // A closed conversation is the person's still: another device's message reopens it (`reopenClosed`). An archived one
    // is read off the listing, never by loading the journal: this is a pure function of what the host already holds.
    if (archivedByKeys(liveArchiveKeys(summary), hidden, undefined)) continue
    const placed = sources.placement(summary.session.id)
    if (!placed) continue
    if (sources.childThread?.(placed.thread)) {
      if (quiet && sources.archive) children.push({ summary, placed })
    } else conversations.push({ summary, placed })
  }
  const natives: { ref: NativeRow; session: SessionId; thread: ThreadId }[] = []
  const window = sources.native()
  for (const ref of window) {
    if (ref.archived || ref.copyOnly || ref.nativeArchived || !ref.updatedAt || hiddenNative(hidden, ref.harness, ref.nativeId, ref.path)) continue
    // A child's Session is listed inside its parent's Thread, as that Thread's roster, never as a row.
    if (!listedAsThread(ref)) continue
    const sessionId = SessionIdSchema.safeParse(ref.sessionId)
    const threadId = ThreadIdSchema.safeParse(ref.threadId)
    if (!sessionId.success || !threadId.success) continue
    if (opened.has(ref.path)) continue
    natives.push({ ref, session: sessionId.data, thread: threadId.data })
  }
  const placedSessions = [...conversations.map(({ placed }) => placed.session), ...natives.map(({ session }) => session)]
  const executions = sources.executions(placedSessions)
  const forks = sources.forks?.(placedSessions)
  const reportedThreads = [...new Set([...conversations.map(({ placed }) => placed.thread), ...natives.map(({ thread }) => thread)])]
  const titles = sources.titles(reportedThreads)
  const marks = sources.marks?.(reportedThreads)
  // What the person marked the Thread with: every device's list shows its status, and that it's to be read again.
  const marked = (row: ReportedSession, thread: ThreadId) => {
    const entry = marks?.get(thread)
    if (entry?.status) {
      row.workStatus = entry.status
      if (entry.statusAt !== null) row.workStatusAt = entry.statusAt
    }
    if (entry?.unreadAt != null) row.markedUnread = true
  }
  // What the rail shows of a row besides its state: the project it's filed under and what that has checked out, the
  // worktree it works in, and the agents it ran in before.
  const rail = (reported: string | undefined, worktrees: NativeRow["worktrees"], lineage: readonly string[], harness: string): Pick<ReportedSession, "project" | "worktree" | "lineage" | "repository"> => {
    const fields: Pick<ReportedSession, "project" | "worktree" | "lineage" | "repository"> = {}
    // A Windows harness can report its folder in the extended spelling (`\\?\C:\…`): the project is looked up in the
    // plain one, as Mako recorded its worktrees.
    const folder = reported && drivePath(reported)
    if (folder) {
      const made = sources.worktree?.(folder)
      const named = made?.project ?? projectFolder(worktrees, folder) ?? folder
      // A conversation's row carries no worktrees, and a worktree made from one since removed names a folder that's gone.
      const project = sources.origin?.(named) ?? named
      const head = sources.head?.(project)
      const identity = sources.identity?.(project)
      fields.project = { folder: project, ...head && { head: listedHead(head) }, ...identity && { identity } }
      if (made) fields.worktree = { branch: made.branch }
      const repository = made && sources.repository?.(folder)
      if (repository) fields.repository = repository
    }
    const earlier = earlierHarnesses(lineage, harness)
    if (earlier.length) fields.lineage = earlier
    return fields
  }
  // The Thread's name, whoever gave it: the person, Mako at its start, or Mako's generated title.
  const threadTitle = (thread: ThreadId) => {
    const found = titles.get(thread)
    return found?.title ? line(found.title) : undefined
  }

  const families = new Map<string, ReturnType<typeof ownerFins>>()
  const published = sources.publication?.threads
  const bySession = new Map<string, ReportedSession>()
  const add = (row: ReportedSession) => {
    const allowed = sources.publication
    if (allowed) {
      if (!allowed.sessions.has(row.session) || !allowed.threads.has(row.thread)) return
      if (!allowed.conversations.has(row.conversation) && row.conversation !== nativeConversation(row.session)) return
      if (row.nativeId && allowed.natives.get(`${row.harness}\n${row.nativeId}`) !== row.session) return
      if (row.fins && !sources.roster) {
        row.fins = row.fins.filter(fin => allowed.threads.has(fin.thread))
        if (!row.fins.length) delete row.fins
      }
    }
    const family = families.get(row.thread)
    if (family) rememberFins(row, family.work)
    const held = bySession.get(row.session)
    bySession.set(row.session, held ? preferred(held, row) : row)
  }
  for (const { summary, placed } of conversations) {
    const { session } = summary
    const execution = executions.get(placed.session)
    if (execution?.state === "elsewhere") continue
    const roster = sources.roster?.(session.id)
    if (roster?.length && !families.has(placed.thread))
      families.set(placed.thread, ownerFins(roster, published, hidden, sources.lastMoved))
    const shown = conversationShown({
      session, working: work.get(session.id), execution, waitingOn: sources.waitingOn,
      background: sources.background?.(session.id), promptedAt: summary.promptedAt, asked: sources.asked,
      asking: sources.asking, finAllowed: published && ((fin) => published.has(fin)),
      fins: sources.roster ? () => families.get(placed.thread)?.listed : sources.fins,
    })
    const movedAt = Math.max(summary.createdAt, sources.lastMoved(session.id) ?? 0)
    const row: ReportedSession = {
      session: placed.session,
      thread: placed.thread,
      conversation: session.id,
      harness: session.harness,
      ...shown,
      createdAt: iso(summary.createdAt),
      activityAt: iso(movedAt),
      displayRevision: summary.revision,
      generation: execution?.generation ?? 1,
    }
    const titled = threadTitle(placed.thread)
    if (titled) row.threadTitle = titled
    marked(row, placed.thread)
    const move = sources.moving?.(placed.thread)
    if (move) row.move = move
    if (session.cwd) row.folder = session.cwd
    if (session.nativeId) row.nativeId = session.nativeId
    const forkOf = forks?.get(placed.session)
    if (forkOf) row.forkOf = forkOf
    const apex = sources.apex?.(placed.thread, session.id)
    if (apex) row.apex = apex
    const order = sources.sessionOrder?.(placed)
    if (order !== undefined) row.order = order
    Object.assign(row, rail(session.cwd || undefined, undefined, (summary.nativeIds ?? []).map((id) => id.provider), session.harness))
    // A harness or ID the protocol can't carry is left out, never the rest.
    const parsed = ReportedSessionSchema.safeParse(row)
    if (parsed.success) add(parsed.data)
  }
  const listedConversations = new Set(bySession.keys())
  for (const { ref, session, thread } of natives) {
    if (listedConversations.has(session)) continue
    const execution = executions.get(session)
    if (execution?.state === "elsewhere") continue
    const activity = sources.activity(ref.path)
    const state: ListedState = execution?.state === "leaving" || execution?.state === "in-transit" ? "moving"
      : activity?.status === "needs-input" ? "waiting"
      : activity?.status === "active" ? "working"
      : "idle"
    const movedAt = Date.parse(ref.updatedAt ?? "")
    const startedAt = nativeStartedAt(ref)
    if (!Number.isFinite(movedAt) || startedAt === undefined) continue
    const row: ReportedSession = {
      session,
      thread,
      conversation: nativeConversation(session),
      harness: ref.harness,
      state,
      createdAt: iso(startedAt),
      activityAt: iso(movedAt),
      generation: execution?.generation ?? 1,
      nativeId: ref.nativeId,
      capture: { path: ref.path },
    }
    const titled = threadTitle(thread)
    if (titled) row.threadTitle = titled
    marked(row, thread)
    const move = sources.moving?.(thread)
    if (move) row.move = move
    if (ref.title) row.title = line(ref.title)
    const forkOf = forks?.get(session)
    if (forkOf) row.forkOf = forkOf
    // The hollow ring this Mac's rail draws (`threadStatus`): its harness's app holds it, not another Mako host.
    if (state === "idle" && !ref.heldBy && (activity?.status === "open" || ref.locked)) row.openElsewhere = true
    if (state === "waiting") {
      // A terminal's harness says only that it waits for input, in its own words when it has some.
      const on = needsYouWaiting(activity?.detail)
      row.waitingOn = on.line
      row.waitingFor = on.for
    }
    if (ref.cwd) row.folder = ref.cwd
    Object.assign(row, rail(ref.workspace ?? ref.cwd, ref.worktrees, (ref.lineage ?? []).map((origin) => origin.harness), ref.harness))
    const parsed = ReportedSessionSchema.safeParse(row)
    if (parsed.success) add(parsed.data)
  }
  const rows = [...bySession.values()]
  const threads = threadActivity(rows)
  // An Apex is long-lived: quiet past the window, it stays on every device's list with its Fins, as it stays on this
  // Mac's rail, never gone from the phone a week after its last turn. A Thread that only started Fins stays while one
  // of them is at work, moved within the window or awaits a decision from the person.
  const retained = new Set<string>()
  for (const row of rows) if (!retained.has(row.thread) && keepsParent(row, now)) retained.add(row.thread)
  const tiered = rows.filter((row) => retained.has(row.thread) || syncTier(Date.parse(threads.get(row.thread) ?? row.activityAt), busyRow(row), now) !== undefined)
  const recent = tiered.sort((left, right) => syncOrder(left, right, threads)).slice(0, LISTED_PER_OWNER)
  if (quiet || sources.unlisted) {
    // The cut can split a Thread. A backed-up Session below it still belongs in project history.
    const listed = new Set(recent.map(row => row.session))
    const rest = rows.filter(row => !listed.has(row.session) && !row.move && row.state !== "moving")
    sources.unlisted?.(rest)
    if (quiet) {
      const inventory = archiveSources(sources, { rows, children, opened, hidden, summaries, window, executions })
      quiet(rest.filter(row => !!row.nativeId && !!row.project), inventory?.archive, inventory?.readings)
    }
  }
  return recent
}

/**
 * Every row with its Thread's name as every device shows it (`threadName`): the name the store keeps, else the title of
 * the Thread's first Session among the rows, else its agent's. Worked out over the whole list as it goes out, never
 * kept in it, so a few rows worked out again (`rowsOf`) are named by the same Sessions as the whole list.
 *
 * A Thread's Fins go on one of its rows, its newest Session's (the one every reader takes them from: `newestSaid`, a
 * phone's first row that has them): each row of a Thread is made with the Thread's whole roster, and an Apex of 14
 * Sessions and 65 Fins sent it 14 times in every list, and again on each row at every change to it.
 */
export function withThreadNames<T extends ReportedSession>(rows: readonly T[], label: (harness: string) => string, kept?: WeakMap<T, T>): T[] {
  const byThread = new Map<string, T[]>()
  for (const row of rows) {
    const held = byThread.get(row.thread)
    if (held) held.push(row)
    else byThread.set(row.thread, [row])
  }
  const names = new Map<string, string>()
  const finsOn = new Map<string, T>()
  for (const [thread, sessions] of byThread) {
    const stored = sessions.find((row) => row.threadTitle)?.threadTitle
    const lead = leadSession(sessions.map((row) => ({ title: row.title, harness: row.harness, order: row.order, createdAt: Date.parse(row.createdAt) })))
    names.set(thread, threadName(stored, lead, label))
    let newest: T | undefined
    for (const row of sessions) if (row.fins && (!newest || newerSession(row, newest))) newest = row
    if (newest) finsOn.set(thread, newest)
  }
  // A row named as last time is the same object as last time, so the reporter sees it unchanged without comparing it.
  return rows.map((row) => {
    const name = names.get(row.thread)!
    const unfinned = row.fins !== undefined && finsOn.get(row.thread) !== row
    if (row.threadTitle === name && !unfinned) return row
    const held = kept?.get(row)
    if (held?.threadTitle === name && (unfinned ? held.fins === undefined : held.fins === row.fins)) return held
    const named: T = { ...row, threadTitle: name }
    if (unfinned) delete named.fins
    kept?.set(row, named)
    return named
  })
}

/** Whether `left` is a later Session of its Thread than `right`: by its place among them, else by when it began. */
export function newerSession(left: ReportedSession, right: ReportedSession): boolean {
  const place = (left.order ?? -1) - (right.order ?? -1)
  return place ? place > 0 : left.createdAt > right.createdAt
}

/** The order Sessions go in: the ones at work first, then by their Thread's last activity, then their own, newest first. */
export function syncOrder(left: ReportedSession, right: ReportedSession, threads: ReadonlyMap<string, string>): number {
  if (busyRow(left) !== busyRow(right)) return busyRow(left) ? -1 : 1
  const byThread = (threads.get(right.thread) ?? right.activityAt).localeCompare(threads.get(left.thread) ?? left.activityAt)
  return byThread || right.activityAt.localeCompare(left.activityAt)
}

/** A Session's place among its Thread's Sessions, as the store that owns the Thread keeps them: what its row says as `order`. */
export function sessionOrderIn(sessions: readonly string[] | undefined, session: string): number | undefined {
  const at = sessions?.indexOf(session) ?? -1
  return at >= 0 ? at : undefined
}

/** What `sameShown` compares by its JSON: a row's Fins and its ask. */
type ShownJson = ReportedSession["fins"] | ReportedSession["asking"]

/**
 * What the gateway said is watched on `link`, and the live form each one's watchers read where that's above 1:
 * `conversations` published here, and `withheld`, those it named that weren't, watched once they are.
 */
type GatewayWatch = { link: RuntimeLink; conversations: Set<string>; withheld: Set<string>; forms: Readonly<Record<string, LiveForm>> }

/** A conversation's batch as its host emits it, in each form it has (`HostEvent`). */
type LiveBatchEvent = Extract<HostEvent, { type: "live-batch" }>

/** Whether two rows show the same but for when they last moved. */
function sameShown(left: ReportedSession, right: ReportedSession, json: (value: ShownJson) => string = (value) => JSON.stringify(value) ?? ""): boolean {
  // A row no report reworked is the one the link holds: nothing of it is compared, and its Fins aren't written out.
  if (left === right) return true
  return left.session === right.session && left.thread === right.thread && left.threadTitle === right.threadTitle && left.conversation === right.conversation &&
    left.workStatus === right.workStatus && left.workStatusAt === right.workStatusAt && left.markedUnread === right.markedUnread &&
    left.harness === right.harness && left.title === right.title && left.state === right.state && left.waitingOn === right.waitingOn && left.waitingFor === right.waitingFor &&
    left.folder === right.folder && left.createdAt === right.createdAt && left.generation === right.generation &&
    left.nativeId === right.nativeId && left.capture?.path === right.capture?.path && left.background === right.background &&
    left.project?.folder === right.project?.folder && sameHead(left.project?.head, right.project?.head) &&
    left.worktree?.branch === right.worktree?.branch && (left.lineage ?? []).join("\0") === (right.lineage ?? []).join("\0") &&
    left.promptedAt === right.promptedAt && left.openElsewhere === right.openElsewhere && left.forkOf === right.forkOf && left.order === right.order &&
    left.move?.to === right.move?.to && left.move?.step === right.move?.step &&
    (left.asking === right.asking || json(left.asking) === json(right.asking)) && (left.fins === right.fins || json(left.fins) === json(right.fins)) &&
    sameApex(left.apex, right.apex)
}

/**
 * Activity and journal revisions move with every streamed batch. Group them for a minute so each batch
 * doesn't cause an account write and work on every device. Changes to other listed fields go at once.
 */
export const ACTIVITY_REPORT_MS = 60_000

/**
 * Rows the account lists as this device's, at work, that this host no longer reports (`reported`): withdrawn, by the
 * generation the account holds, unless already withdrawn on this link. While ownership is under review an earlier
 * listing of a Session this host can't vouch for stands as it was last told (`standingRows`). One at rest may stand;
 * one at work would say working, with a Stop, on every other device for as long as review lasts, since nothing
 * reports its work any more. Settling it at rest instead would announce a finished turn that never happened. A row on
 * its way between devices, or continued in the cloud, is its move's to settle.
 */
function stuckAtWork(held: readonly ListedSession[] | undefined, reported: readonly ReportedSession[], withdrawn: ReadonlySet<string>): Array<{ session: string; generation: number }> {
  if (!held?.length) return []
  const here = new Set(reported.map(row => row.session))
  return held.flatMap(row => (row.state === "working" || row.state === "waiting") && !row.move && !row.continued &&
    !here.has(row.session) && !withdrawn.has(`${row.session}:${row.generation}`) ? [{ session: row.session, generation: row.generation }] : [])
}

/**
 * The rows the account lists as this device's for Sessions here this host can't vouch for (`unvouched`), at rest:
 * named in a full list (`owned`) beside the rows it reports, so the account leaves them as they are, neither listed
 * again nor erased, while every other row it holds for this device follows what this device reports. Undefined while
 * the account's list isn't known, or when it and the reported rows together are more than one list may name: then no
 * full list can go, and only what this host publishes is withdrawn.
 */
function standingRows(held: readonly ListedSession[] | undefined, reported: readonly ReportedSession[], unvouched: ReadonlySet<string>,
  stuck: ReadonlyArray<{ session: string }>): Array<{ session: string; generation: number }> | undefined {
  if (!held) return undefined
  const here = new Set(reported.map(row => row.session))
  const withdrawn = new Set(stuck.map(row => row.session))
  const standing = held.flatMap(row => unvouched.has(row.session) && !here.has(row.session) && !withdrawn.has(row.session)
    ? [{ session: row.session, generation: row.generation }] : [])
  return reported.length + standing.length <= LISTED_PER_OWNER ? standing : undefined
}

/**
 * The row the link holds after `row` is reported over `sent`: `sent` still, when all that moved is the row's last
 * activity or journal revision, less than `ACTIVITY_REPORT_MS` on. The publisher comes back for that update when the minute ends.
 */
function held(sent: ReportedSession | undefined, row: ReportedSession, same: (sent: ReportedSession, row: ReportedSession) => boolean, now: number): ReportedSession {
  if (sent === row) return row
  if (!sent || !same(sent, row) || sent.repository?.url !== row.repository?.url || sent.repository?.branch !== row.repository?.branch) return row
  if (row.activityAt === sent.activityAt && row.displayRevision === sent.displayRevision) return sent
  const last = Date.parse(sent.activityAt)
  const delta = Date.parse(row.activityAt) - last
  return delta >= 0 && delta < ACTIVITY_REPORT_MS && now - last < ACTIVITY_REPORT_MS ? sent : row
}

/**
 * Turns what this host owns into reports for its link: on a new link, every Session it owns by ID and generation
 * (`owned`, so the list drops what it no longer has), then its rows in batches; after that only what changed, and
 * what left (`gone`). A row whose last activity alone moved waits until it's moved a minute (`ACTIVITY_REPORT_MS`).
 * What a link was sent is forgotten with it: the next one hears everything again.
 */
export class SessionReporter {
  #link: RuntimeLink | undefined
  readonly #sent = new Map<string, ReportedSession>()
  #activityDue = Infinity

  /** Earliest held activity, even when the last batch produced no report at all. */
  get activityDue(): number {
    return this.#activityDue
  }

  /**
   * Each Fins' and ask's JSON as compared, by the object (`sameShown`), and each row's comparison with what the link
   * held: a report compares a row with what was sent three times, and what was sent stays the same object report after
   * report, so an Apex's Fins were written out six times for each of its rows at every report.
   */
  readonly #json = new WeakMap<NonNullable<ShownJson>, string>()
  readonly #compared = new WeakMap<ReportedSession, { sent: ReportedSession; same: boolean }>()
  readonly #same = (sent: ReportedSession, row: ReportedSession): boolean => {
    if (sent === row) return true
    const kept = this.#compared.get(row)
    if (kept?.sent === sent) return kept.same
    const same = sameShown(sent, row, this.#jsonOf)
    this.#compared.set(row, { sent, same })
    return same
  }
  readonly #jsonOf = (value: ShownJson): string => {
    if (value === undefined) return ""
    const kept = this.#json.get(value)
    if (kept !== undefined) return kept
    const json = JSON.stringify(value)
    this.#json.set(value, json)
    return json
  }

  /**
   * The reports to send now on `link`, in order; none when nothing changed. A row whose shown fields changed says when
   * (`changedAt`, by its conversation), so the device that hears it knows how long the change took.
   */
  reports(link: RuntimeLink, rows: readonly ReportedSession[], changedAt: (row: ReportedSession) => string | undefined = () => undefined, at = -Infinity): SessionsReport[] {
    const fresh = link !== this.#link
    if (fresh) {
      this.#link = link
      this.#sent.clear()
    }
    const now = new Map(rows.map((row) => [row.session, row]))
    this.#activityDue = Infinity
    const changed = rows.filter((row) => {
      const sent = this.#sent.get(row.session)
      if (held(sent, row, this.#same, at) !== sent) return true
      if (sent && (sent.activityAt !== row.activityAt || sent.displayRevision !== row.displayRevision))
        this.#activityDue = Math.min(this.#activityDue, Date.parse(sent.activityAt) + ACTIVITY_REPORT_MS)
      return false
    })
    const gone = [...this.#sent.values()].filter((row) => !now.has(row.session)).map(({ session, generation }) => ({ session, generation }))
    if (!fresh && !changed.length && !gone.length) return []
    const batches: SessionsReport[] = []
    const said = changed.map((row) => {
      const sent = this.#sent.get(row.session)
      const at = sent && this.#same(sent, row) ? undefined : changedAt(row)
      return at ? { ...row, changedAt: at } : row
    })
    for (let start = 0; start < Math.max(said.length, 1); start += LISTED_PER_FRAME) batches.push({ listed: said.slice(start, start + LISTED_PER_FRAME), gone: [] })
    batches[0].gone = gone
    if (fresh) batches[0].owned = rows.map(({ session, generation }) => ({ session, generation }))
    return batches
  }

  /** The reports went: they're what the link holds now. */
  sent(rows: readonly ReportedSession[], at = -Infinity): void {
    const next = rows.map((row) => held(this.#sent.get(row.session), row, this.#same, at))
    this.#sent.clear()
    for (const row of next) this.#sent.set(row.session, row)
  }

  /** A report didn't go: the next one starts over, as on a new link. */
  forget(): void {
    this.#link = undefined
    this.#sent.clear()
    this.#activityDue = Infinity
  }
}

/** The runtime link a host serves its Sessions on, while it's up: the link itself (one per connection), and what serves on it. */
export type SessionLink = { link: RuntimeLink; served: Pick<ServedRuntime, "version" | "sessions" | "live" | "ephemeral"> }

/** An edit can bring back older siblings that aren't listed. Index the catalog once, including those siblings. */
export class ReportWindow {
  readonly rows: ThreadRef[]
  readonly #paths = new Map<string, number>()
  readonly #threads = new Map<string, number[]>()
  readonly #natives = new Map<string, number>()
  readonly #olderPaths: ReadonlyMap<string, string> | undefined
  readonly #kept: ReadonlyMap<string, string> | undefined

  static read(catalog: Pick<ThreadCatalog, "recent">, since: string): ReportWindow {
    const paths = new Map<string, string>()
    const kept = new Map<string, string>()
    return new ReportWindow(catalog.recent(since, paths, kept), paths, kept)
  }

  constructor(rows: ThreadRef[], olderPaths?: ReadonlyMap<string, string>, kept?: ReadonlyMap<string, string>) {
    this.#kept = kept
    this.#olderPaths = olderPaths
    this.rows = rows
    for (const [index, ref] of rows.entries()) {
      this.#paths.set(ref.path, index)
      this.#natives.set(`${ref.harness}\n${ref.nativeId}`, index)
      if (!ref.threadId) continue
      const held = this.#threads.get(ref.threadId)
      if (held) held.push(index)
      else this.#threads.set(ref.threadId, [index])
    }
  }

  /** A new placement or identity needs the catalog's choice of siblings again. */
  update(ref: ThreadRef): boolean {
    const index = this.#paths.get(ref.path)
    if (index === undefined) return false
    const held = this.rows[index]
    if (held.parent?.thread !== ref.parent?.thread) return false
    if (held.threadId !== ref.threadId || held.sessionId !== ref.sessionId || held.harness !== ref.harness || held.nativeId !== ref.nativeId) return false
    this.rows[index] = ref
    return true
  }

  path(harness: string, nativeId: string): string | undefined {
    const ref = this.native(harness, nativeId)
    if (!ref) return this.#olderPaths?.get(`${harness}\n${nativeId}`)
    return ref.archived || ref.nativeArchived || ref.copyOnly || internalReviewSession(ref) ? undefined : ref.path
  }

  historyPath(harness: string, nativeId: string): string | undefined {
    const ref = this.native(harness, nativeId)
    if (ref) return coldHistoryRow(ref) && listedAsThread(ref) ? ref.path : this.path(harness, nativeId)
    return this.path(harness, nativeId) ?? this.#kept?.get(`${harness}\n${nativeId}`)
  }

  olderPaths(missing: ReadonlySet<string>): Set<string> {
    const paths = new Set<string>()
    for (const key of missing) {
      const index = this.#natives.get(key)
      const ref = index === undefined ? undefined : this.rows[index]
      if (ref && coldHistoryRow(ref)) paths.add(ref.path)
      const path = this.#olderPaths?.get(key) ?? this.#kept?.get(key)
      if (path && !this.#natives.has(key)) paths.add(path)
    }
    return paths
  }

  hasPath(path: string): boolean {
    return this.#paths.has(path)
  }

  native(harness: string, nativeId: string): ThreadRef | undefined {
    const index = this.#natives.get(`${harness}\n${nativeId}`)
    return index === undefined ? undefined : this.rows[index]
  }

  /** A cached path can outlive a Fin's move. Check the current local parent before using it. */
  fins(hidden: ReadonlySet<string>, localParent: (child: string) => string | undefined) {
    return (parent: string, harness: string, nativeId: string) => {
      const ref = this.native(harness, nativeId)
      if (!ref?.threadId || localParent(ref.threadId) !== parent || ref.archived || ref.copyOnly || ref.nativeArchived || internalReviewSession(ref)) return undefined
      if (hiddenNative(hidden, harness, nativeId, ref.path)) return undefined
      return { threadId: ref.threadId, sessionId: ref.sessionId, path: ref.path }
    }
  }

  /** Use the same journals and native rows as a full report, even for a Thread that aged off the list. */
  affected(conversations: ReadonlySet<string>, paths: ReadonlySet<string>, store: Pick<ThreadStore, "journalPlacement" | "threadConversations"> & Partial<Pick<ThreadStore, "edges">>) {
    const threads = new Set<string>()
    for (const id of conversations) {
      const placed = store.journalPlacement(id)
      if (placed) threads.add(placed.thread)
    }
    for (const path of paths) {
      const index = this.#paths.get(path)
      const thread = index === undefined ? undefined : this.rows[index]?.threadId
      if (!thread) return undefined
      threads.add(thread)
    }
    // A local Fin has no independent row. Even a parent currently off the list needs to see its return to work.
    const edges = store.edges?.()
    for (const thread of threads) {
      const edge = edges?.of(thread)
      if (listedUnderApex(edge)) threads.add(edge.parent)
    }
    const only = new Set(conversations)
    for (const sessions of store.threadConversations(threads).values())
      for (const journals of sessions) for (const id of journals) only.add(id)
    const natives: ThreadRef[] = []
    for (const thread of threads) for (const index of this.#threads.get(thread) ?? []) natives.push(this.rows[index])
    return { threads, only, natives }
  }
}

type RowsOf = (conversations: ReadonlySet<string>, paths: ReadonlySet<string>) =>
  { rows: readonly ReportedSession[]; threads: ReadonlySet<string> } | undefined

/** Recomputed at most this often while things change, and at least this often regardless (a rename, a move's step). */
const REPORT_MS = 1_000
/** Only a pending journal change needs a check. A prolonged outage falls back to the normal relink and resend. */
const PUBLICATION_CHECKS = [5_000, 15_000, 45_000]
/**
 * The whole list is worked out again at least this often, the safety net for what changes without an event: every
 * change that has one (a batch, a native session's write or row, a move, an archive, a rename) reworks its own rows, or
 * the whole list for a structural one, as it comes.
 */
export const SWEEP_MS = 5 * 60_000
/**
 * Every row is told again at least this often, as on a new link (`owned` with them): a report the link took and the
 * account never applied (the gateway's call to the account's list failed, and only it logged so) left that row, or a
 * Session gone from here, as it was on every device until the row changed again. Told again, the account writes only
 * what differs, so it costs a read of each row there, once an hour.
 */
export const RESEND_MS = 60 * 60_000
/** A change is reported this soon after it, the first in a quiet stretch; a deadline then paces the rest. */
const SOON_MS = 200
/** How long a change to a row's Fins alone waits for others with it: one report for a burst of steps. */
export const FINS_COALESCE_MS = 250
/**
 * A change a list shows (a conversation starting or ending work, waiting on a person, renamed; a Session archived) goes
 * on the next turn of the event loop, with whatever else changed in that turn, at most this many times in any second:
 * two changes a moment apart (a turn's request ending, then its session) both go at once, and a state that flaps (a
 * tool call on and off) reports ten times a second at most, not once a batch.
 */
const SHOWN_PER_SECOND = 10
/**
 * A report is followed by a rest of this many times what it took less one, so however slow a report gets, reports take
 * at most one part in this many of the host's one thread. The counts above pace by the clock alone: a report that
 * took two seconds, allowed ten times a second, was all the loop did.
 */
export const REPORT_COST_TIMES = 5
/**
 * A report quicker than this is followed by no rest: at the rates above it takes a twentieth of the thread at most,
 * and a quiet host's change goes on the next turn of the loop as before.
 */
export const REPORT_FREE_MS = 5
/**
 * No rest outlasts this. A report's cost is read off the wall clock, which a Mac asleep through one, or its clock
 * set, moves by hours: the rest that would earn ends here instead.
 */
const REPORT_REST_MAX_MS = 60_000
/**
 * A running js call's steps go to another device at most this often, the newest each time: its window hears them four
 * times a second over the socket, a phone once a second over the gateway.
 */
const STEPS_RELAY_MS = 1_000
/** The work a report runs as, on its reconcile deadline and soon after a change alike: what it reads in is counted to it. */
export const REPORT_WORK = "tell the account this host's Sessions"

/**
 * What a host tells the cloud of its Sessions, on whichever link it serves: the list's rows when they change (a change a
 * list shows, on the next turn of the event loop; any other within `SOON_MS` of the first, then at most once a second;
 * nothing while nothing does; a whole reconcile every `SWEEP_MS` catches what moves without an event; and none before
 * the rest the last one's cost earned, `REPORT_COST_TIMES`), and a conversation's live
 * updates while another device watches it. A Mac and a cloud machine run the same one. What's watched belongs to the link it was
 * said on, so a reconnect never carries an old link's watchers onto a new one.
 */
export class SessionPublisher {
  readonly #reporter = new SessionReporter()
  readonly #behind?: (row: ReportedSession) => boolean | undefined
  readonly #unconfirmed = new Map<string, { row: ReportedSession; due: number; attempt: number }>()
  #checkAt = Infinity
  readonly #appPosition: (() => { epoch: string; revision: number }) | undefined
  readonly #appsFollowing: (() => ReadonlySet<string> | undefined) | undefined
  readonly #threadPassing: ((event: RuntimeEvent) => void) | undefined
  readonly #publication?: () => SessionPublication
  readonly #enrollment?: () => string | undefined
  #listedFor?: string
  readonly #rows: () => readonly ReportedSession[] | undefined
  readonly #label: (harness: string) => string
  /** Each row as last named (`withThreadNames`), by the row as made. */
  readonly #named = new WeakMap<ReportedSession, ReportedSession>()
  /** When the rest after the last report ends (`#paced`): none starts before. */
  #restUntil = Number.NEGATIVE_INFINITY
  readonly #rowsOf: RowsOf | undefined
  readonly #now: () => number
  #current: SessionLink | undefined
  /** The link the last report went out on: a link not reported on yet is told every row. */
  #reportedLink: RuntimeLink | undefined
  /** What the gateway said is watched (`GatewayWatch`). */
  #watching: GatewayWatch | undefined
  /**
   * Conversations the gateway watches whose watchers missed a batch while this host didn't publish them, or that a new
   * link couldn't send them: the next batch goes to them as the notice to read the conversation again
   * (`#admitPublished`, `event`, `#resend`).
   */
  readonly #rereadOwed = new Set<string>()
  #dirty = true
  /** Changes since the last report. Journal and native edits to one Thread share a single read. */
  readonly #touched = new Set<string>()
  readonly #touchedNative = new Set<string>()
  #reportedAt = Number.NEGATIVE_INFINITY
  #expiresAt = Infinity
  #expiredAt = Number.NEGATIVE_INFINITY
  /** When the whole list was last worked out: at least every `SWEEP_MS`, for what moves without an event. */
  #wholeAt = Number.NEGATIVE_INFINITY
  /** When every row was last told on the link, as on a new one (`RESEND_MS`). */
  #toldAllAt = Number.NEGATIVE_INFINITY
  #listed: readonly ReportedSession[] | undefined
  /** `#listed` was worked out for a reader (`inventory`) since the last report: the next report sends it as it stands. */
  #unreported = false
  /** A partial inventory cannot send owned on reconnect. Keep just the last successful list for this enrollment. */
  #lastSent: readonly ReportedSession[] = []
  /** The link whose full list (`owned`) was held back while the account's list wasn't known: it goes once it can. */
  #ownedOwed: RuntimeLink | undefined
  readonly #held?: () => readonly ListedSession[] | undefined
  /** Rows at work withdrawn on the link the last report went out on (`stuckAtWork`), by `session:generation`: said once a link. */
  readonly #withdrawn = new Set<string>()
  readonly #reportNow: (() => void) | undefined
  readonly #sent: (() => void) | undefined
  readonly #rowsSent: (() => void) | undefined
  readonly #work: Pick<HostWork, "run">
  readonly #foreground: Pick<Foreground, "idle"> | undefined
  readonly #schedule: (run: () => void, afterMs: number) => void
  #closed = false
  #deadline: { at: number; cancel(): void } | undefined
  #soonAsked = false
  readonly #shown: ((conversation: string) => ConversationShown | undefined) | undefined
  readonly #shownInputs: ((conversation: string) => readonly unknown[] | undefined) | undefined
  /** Each conversation's last reading of what a list shows, by the wall clock, and what it was read from (`#sawBatch`). */
  readonly #shownRead = new Map<string, { at: number; inputs: readonly unknown[]; timer?: NodeJS.Timeout }>()
  /**
   * What a list shows of each conversation as its last batch left it, so a batch that moved it is told from one that
   * didn't: all but its Fins as one string (`base`), and its Fins as the list they were and that list written out.
   */
  readonly #shownOf = new Map<string, { base: string; fins: ConversationShown["fins"]; finsKey: string; promptedAt: string | undefined }>()
  /** A change a list shows is waiting for its report: the next report goes whatever the second's pacing says. */
  #urgent = false
  #shownAsked = false
  #finsAsked = false
  /** When the early reports of the last second went, oldest first, at most `SHOWN_PER_SECOND`. */
  readonly #shownAt: number[] = []
  /** When what a list shows of each conversation last changed, said with its row (`changedAt`). */
  readonly #changedAt = new Map<string, number>()
  /**
   * This runtime's number for each update of a conversation (`live`'s `n`), one count per conversation, above any number
   * it gave before, here or before it last started (`options.numbers`); and the last few of each conversation watched
   * through the gateway or directly, to send again on a new link from where the gateway says it got to, and to resume a
   * direct watcher from where it was, whichever route it heard the last on.
   */
  readonly #kept: KeptUpdates
  /** The gateway's word on a link not yet served: what it last relayed, to send the rest once the link is. */
  #after: { link: RuntimeLink; after: Readonly<Record<string, number>> } | undefined
  /** Each watched conversation's running js call's steps on their way out (`#relaySteps`): the newest not yet sent. */
  readonly #steps = new Map<string, { pending?: ToolSteps; last: number; armed: boolean }>()
  /**
   * The device's direct watchers (`transport/direct-server.ts`), on its local network or tailnet: they hear a watched
   * conversation's updates as the gateway does, numbered with the same `n`, whether or not the gateway watches it too.
   */
  #direct: DirectSink | undefined
  /** Updates sent again on a new link, and notices to read a conversation again sent in their place, for Diagnostics. */
  #resent = 0
  #notices = 0

  constructor(options: {
    appPosition?: () => { epoch: string; revision: number }
    appsFollowing?: () => ReadonlySet<string> | undefined
    /**
     * On a cloud machine: passing state (a running call's steps, an app's hint) for the Threads its runtime runs, whose
     * readers follow the Thread's stream rather than a conversation's (`MachineRuntime.passing`). Each goes as it goes
     * to a conversation's watchers, throttled alike, routed by its conversation.
     */
    threadPassing?: (event: RuntimeEvent) => void
    publication?: () => SessionPublication
    enrollment?: () => string | undefined
    /** This desktop's applied account listing, already held by the router. */
    behind?: (row: ReportedSession) => boolean | undefined
    /**
     * The rows the account lists as this device's, as this desktop last applied them; undefined while it doesn't know.
     * Under review, a row there at work that this host no longer reports is withdrawn (`stuckAtWork`), and one at rest
     * for a Session it can't vouch for is named in the full list, so it stands (`standingRows`).
     */
    held?: () => readonly ListedSession[] | undefined
    rows: () => readonly ReportedSession[] | undefined
    /** All affected Threads, even those with no rows left. An unknown path falls back to a full report. */
    rowsOf?: RowsOf
    /**
     * What a list shows of one conversation now (`conversationShown`), read when its batch comes: a batch that moved it
     * is reported on the next turn of the event loop. Without it, every batch waits for the normal deadline.
     */
    shown?: (conversation: string) => ConversationShown | undefined
    /**
     * What `shown` is read from, as objects a change replaces: a batch that leaves them all as the last reading found
     * them, within `FINS_COALESCE_MS` of it, is read once that time is up rather than at once.
     */
    shownInputs?: (conversation: string) => readonly unknown[] | undefined
    now?: () => number
    /**
     * Where this host's numbers of its conversations' updates start, kept on its data root so a host started again never
     * numbers below what it gave (`numberFloor`). Without it, from the clock now, as a test's publisher does.
     */
    numbers?: NumberFloor
    /**
     * Reports on the link the host serves now (`report` with that link), on a change or reconcile deadline.
     * Without it, the caller must drive reports itself.
     */
    reportNow?: () => void
    /**
     * A watched conversation's update went out: the link it went on is asked whether it's alive if it's been silent a
     * while (`CloudLink.probeIfSilent`), so a stalled link the owner sends into is replaced in seconds.
     */
    sent?: () => void
    /** Rows that changed went to the account: what follows the list (its Sessions' uploads) looks again now. */
    rowsSent?: () => void
    /** Names every report as `REPORT_WORK`, so what it reads in is counted to it. */
    work?: Pick<HostWork, "run">
    /** The quiet reconcile is routine work; it waits behind a foreground start, as the old host job did. */
    foreground?: Pick<Foreground, "idle">
    schedule?: (run: () => void, afterMs: number) => void
    /** A harness's name as the person reads it, for a Thread nobody named whose first Session has no title (`threadName`). */
    label?: (harness: string) => string
  }) {
    this.#label = options.label ?? ((harness) => harness)
    this.#appPosition = options.appPosition
    this.#appsFollowing = options.appsFollowing
    this.#threadPassing = options.threadPassing
    this.#publication = options.publication
    this.#enrollment = options.enrollment
    this.#behind = options.behind
    this.#held = options.held
    this.#rows = options.rows
    this.#rowsOf = options.rowsOf
    this.#shown = options.shown
    this.#shownInputs = options.shownInputs
    this.#now = options.now ?? Date.now
    this.#reportNow = options.reportNow
    this.#sent = options.sent
    this.#rowsSent = options.rowsSent
    this.#work = options.work ?? { run: (_label, fn) => fn() }
    this.#foreground = options.foreground
    const schedule = options.schedule ?? ((run, afterMs) => setTimeout(run, afterMs).unref?.())
    this.#schedule = (run, afterMs) => schedule(() => { if (!this.#closed) run() }, afterMs)
    this.#kept = new KeptUpdates(options.numbers ?? unreservedNumbers(this.#now()))
  }

  /** The Sessions the account lists of this host as last worked out, every link's version alike; undefined until then. */
  listed(): readonly ReportedSession[] | undefined {
    return this.#listedFor === this.#enrollment?.() ? this.#listed : undefined
  }

  /**
   * The whole list as it stands now, one for every reader of this device's Sessions (cloud checkpoints, the Apex a
   * Thread belongs to) and the report alike: the list last worked out, with only the Threads changed since worked out
   * again (`rowsOf`), or the whole list once anything else moved. What it works out, the next report sends as it is.
   * Each reader making its own was 21 s of the loop in 425 s of a Mac's profiles (2026-12-20). Undefined until the
   * list can be made.
   */
  inventory(): readonly ReportedSession[] | undefined {
    if (this.#closed) return undefined
    this.#enroll(this.#enrollment?.())
    const now = this.#now()
    const changed = this.#touched.size > 0 || this.#touchedNative.size > 0
    const whole = !this.#listed || this.#dirty || now - this.#wholeAt >= SWEEP_MS || now >= this.#expiresAt
    if (!whole && !changed) return this.#listed
    const some = whole ? undefined : this.#withRowsOf(false)
    const all = some ?? this.#rows()
    if (!all) return undefined
    if (!some) this.#wholeAt = now
    if (now >= this.#expiresAt) this.#expiredAt = now
    this.#expiresAt = nextSyncChange(all, now, false)
    this.#listed = all
    this.#touched.clear()
    this.#touchedNative.clear()
    this.#dirty = false
    this.#unreported = true
    return all
  }

  /** Another enrollment's list starts over: nothing listed, sent or vouched for under the last one is kept. */
  #enroll(enrollment: string | undefined): void {
    if (this.#listedFor === enrollment) return
    this.#unconfirmed.clear()
    this.#withdrawn.clear()
    this.#checkAt = Infinity
    this.#listed = undefined
    this.#lastSent = []
    this.#listedFor = enrollment
    this.#reporter.forget()
    this.#dirty = true
  }

  /** No report may read a store after the host releases it, even if an early callback was already queued. */
  close(): void {
    this.#closed = true
    for (const { timer } of this.#shownRead.values()) clearTimeout(timer)
    this.#shownRead.clear()
    this.#unconfirmed.clear()
    this.#cancelDeadline()
    this.#current = undefined
    this.#direct = undefined
  }

  #cancelDeadline(): void {
    this.#deadline?.cancel()
    this.#deadline = undefined
  }

  /** A held final edit can go from the cached rows without another batch or a catalog read. */
  #scheduleQuietReport(): void {
    this.#reportAfter(Math.min(this.#wholeAt + SWEEP_MS, this.#expiresAt, this.#reporter.activityDue, this.#checkAt) - this.#now())
  }

  /** One wake covers pending rows, a refused send, the next expiry and the next whole-list reconcile. */
  #reportAfter(ms: number): void {
    if (this.#closed || !this.#reportNow || !this.#current || this.#current.served.version < SESSIONS_VERSION) return
    const at = this.#now() + ms
    if (this.#deadline && this.#deadline.at <= at) return
    this.#cancelDeadline()
    const timer = setTimeout(() => {
      if (this.#deadline !== deadline || this.#closed) return
      const run = () => {
        if (this.#deadline !== deadline || this.#closed) return
        this.#deadline = undefined
        this.#publish()
      }
      const quiet = !this.#dirty && !this.#unreported && !this.#urgent && !this.#touched.size && !this.#touchedNative.size
      if (quiet && this.#foreground) void this.#foreground.idle().then(run)
      else run()
    }, Math.max(0, ms))
    timer.unref?.()
    const deadline = { at, cancel: () => clearTimeout(timer) }
    this.#deadline = deadline
  }

  #publish(): void {
    if (this.#closed || !this.#reportNow || !this.#current) return
    try { this.#work.run(REPORT_WORK, this.#reportNow) }
    catch (error) { this.#failed(error instanceof Error ? error.message : String(error)) }
  }

  /** A report threw: the next one starts over, as on a new link, on its retry deadline. */
  #failed(error: string): void {
    this.#reporter.forget()
    this.#reportedLink = undefined
    this.#dirty = true
    hostWarn("sessions", "the account's Session report failed", { error })
    this.#reportAfter(REPORT_MS)
  }

  /**
   * Runs a report and starts the rest its cost earns: `REPORT_COST_TIMES` times what it took, from
   * its start. A report quicker than `REPORT_FREE_MS` earns none.
   */
  #paced(run: () => void): void {
    const began = this.#now()
    try { run() }
    finally {
      const ended = this.#now()
      const cost = ended - began
      if (cost >= REPORT_FREE_MS) this.#restUntil = Math.max(this.#restUntil, ended + (REPORT_COST_TIMES - 1) * cost)
    }
  }

  /**
   * Something a row may show changed: a batch, a move, a rename. Reported soon, on the link the host serves then
   * (`reportNow`), never on one held from before: a link that closed or was replaced meanwhile isn't reported on.
   */
  changed(): void {
    this.#dirty = true
    this.#soon()
  }

  /** A report `SOON_MS` from now, on the link the host serves then; one already asked for stands. */
  #soon(): void {
    const reportNow = this.#reportNow
    if (this.#soonAsked || !reportNow || !this.#current) return
    this.#soonAsked = true
    this.#schedule(() => {
      this.#soonAsked = false
      this.#publish()
    }, SOON_MS)
  }

  /**
   * Projects whose checkout was read again (a branch, a rebase): the rows beside them alone are worked out again, soon,
   * as `changed` reports. Read as each project was first listed, each read had the whole list worked out again: 11
   * times in a person-scale bench's five minutes. A row of a native session is worked out by its path.
   */
  projectsMoved(folders: Iterable<string>): void {
    const listed = this.#listed
    if (!listed || this.#dirty) return this.changed()
    const moved = new Set(folders)
    let touched = false
    for (const row of listed) {
      if (!row.project || !moved.has(row.project.folder)) continue
      if (row.capture) this.#touchedNative.add(row.capture.path)
      else this.#touched.add(row.conversation)
      touched = true
    }
    if (touched) this.#soon()
  }

  /**
   * A conversation of this host moved as a list shows it with no batch of its own (its work started, settled or ended,
   * or it was just opened): its Thread is worked out again, on the next turn of the event loop.
   */
  conversationMoved(conversation: string): void {
    this.#touched.add(conversation)
    this.#rowShowsChanged()
  }

  /**
   * A native session moved (its file was written, its catalog row changed): its Thread is reported soon, as
   * `changed` reports, without working the whole list out again.
   */
  nativeChanged(path: string): void {
    if (!this.#rowsOf) return this.changed()
    this.#touchedNative.add(path)
    this.#soon()
  }

  /**
   * Something a list shows changed for certain: a conversation's state, a Session archived here. Reported on the next
   * turn of the event loop, on the link the host serves then, bypassing the second's pacing, at most
   * `SHOWN_PER_SECOND` times a second. It doesn't wait for a held foreground: it reads what the host already holds.
   */
  showsChanged(): void {
    this.#dirty = true
    this.#rowShowsChanged()
  }

  /** What a list shows of a conversation already touched (`#touch`) changed: reported as `showsChanged` is, its row alone. */
  #rowShowsChanged(): void {
    this.#urgent = true
    const reportNow = this.#reportNow
    if (this.#shownAsked || !reportNow || !this.#current) return
    this.#shownAsked = true
    if ((this.#shownAt.at(-1) ?? -Infinity) > this.#now()) this.#shownAt.length = 0
    this.#schedule(() => {
      this.#shownAsked = false
      this.#shownAt.push(this.#now())
      if (this.#shownAt.length > SHOWN_PER_SECOND) this.#shownAt.shift()
      this.#publish()
    }, this.#shownAt.length < SHOWN_PER_SECOND ? 0 : Math.max(0, this.#shownAt[0] + 1_000 - this.#now()))
  }

  /** Reports on the owning link what changed since the last report there, from a change or deadline. */
  report(current: SessionLink | undefined): void {
    if (this.#closed) return
    this.#paced(() => this.#reportOn(current))
  }

  #reportOn(current: SessionLink | undefined): void {
    // A link reported on before, served again after a moment without one, already holds the rows.
    const enrollment = this.#enrollment?.()
    if (!current || current.link !== this.#reportedLink) {
      this.#unconfirmed.clear()
      this.#withdrawn.clear()
      this.#checkAt = Infinity
    }
    this.#enroll(enrollment)
    if (current && current.link !== this.#reportedLink) this.#dirty = true
    this.#current = current
    this.#cancelDeadline()
    if (!current || current.served.version < SESSIONS_VERSION) return
    const now = this.#now()
    if (now < this.#reportedAt) {
      // Old deadlines can be hours ahead after a clock correction. Rebuild before accepting another delta.
      this.#reportedAt = this.#restUntil = this.#expiredAt = this.#toldAllAt = -Infinity
      this.#shownAt.length = 0
      this.#dirty = true
    }
    // The rest the last report earned by its cost isn't over: this one waits it out, a change a list shows too, and
    // goes on the deadline set here as the rest ends, with no other event.
    if (this.#restUntil - now > REPORT_REST_MAX_MS) this.#restUntil = now + REPORT_REST_MAX_MS
    if (this.#restUntil > now) {
      this.#reportAfter(this.#restUntil - now)
      return
    }
    // The first expiry has its own deadline. Nearby ones share the normal one-second report budget.
    const expiry = now >= this.#expiresAt
    if (!this.#urgent && (!expiry || now - this.#expiredAt < REPORT_MS) && now - this.#reportedAt < REPORT_MS) {
      this.#reportAfter(this.#reportedAt + REPORT_MS - now)
      return
    }
    if (current.link !== this.#reportedLink) this.#toldAllAt = now
    else if (now - this.#toldAllAt >= RESEND_MS) {
      // Told again whole, as on a new link: whatever the account missed of it is put right.
      this.#reporter.forget()
      this.#dirty = true
      this.#toldAllAt = now
    }
    if (now >= this.#checkAt) this.#checkPublication(current, now)
    const touched = this.#touched.size > 0 || this.#touchedNative.size > 0
    const changed = this.#dirty || this.#unreported || touched
    if (!expiry && !changed && !this.#urgent && now < this.#reporter.activityDue && now - this.#wholeAt < SWEEP_MS) {
      this.#scheduleQuietReport()
      return
    }
    const whole = this.#dirty || now - this.#wholeAt >= SWEEP_MS || (expiry && !changed)
    const some = whole ? undefined : touched ? this.#withRowsOf(expiry) : this.#listed
    const all = some ?? this.#rows()
    if (!all) { this.#reportAfter(REPORT_MS); return }
    if (!some) this.#wholeAt = now
    if (expiry) this.#expiredAt = now
    this.#expiresAt = nextSyncChange(all, now, false)
    this.#listed = all
    this.#touched.clear()
    this.#touchedNative.clear()
    // Each Thread's name as every device shows it, worked out over the whole list as it goes: never kept in `listed`, so a
    // few rows worked out again are named by the same Sessions.
    const rows = rowsForLink(withThreadNames(all, this.#label, this.#named), current.served.version)
    this.#dirty = false
    this.#unreported = false
    this.#urgent = false
    this.#reportedAt = now
    this.#reportedLink = current.link
    const reports = this.#reporter.reports(current.link, rows, (row) => {
      const at = this.#changedAt.get(row.conversation)
      return at === undefined ? undefined : new Date(at).toISOString()
    }, now)
    // Under review, a full list names the rows the account holds for Sessions this host can't vouch for, so it leaves
    // them as they are (`standingRows`). Without the account's list it can't, and an owned set would erase them.
    const publication = this.#publication?.()
    const held = publication?.review ? this.#held?.() : undefined
    const stuck = publication?.review ? stuckAtWork(held, rows, this.#withdrawn) : []
    const standing = publication?.unvouched && standingRows(held, rows, publication.unvouched, stuck)
    const full = !publication?.review || !!standing
    // A link whose full list was held back hears it once it can go, without every row again.
    if (full && this.#ownedOwed === current.link && !reports[0]?.owned) {
      if (!reports.length) reports.push({ listed: [], gone: [] })
      reports[0].owned = rows.map(({ session, generation }) => ({ session, generation }))
    }
    if (!reports.length && stuck.length) reports.push({ listed: [], gone: [] })
    if (!reports.length) {
      this.#scheduleQuietReport()
      // An edit or expiry outside the compact roster can change uploads without changing the wire row.
      if (expiry || changed || whole) this.#rowsSent?.()
      return
    }
    let owed = false
    for (const report of reports) {
      if (standing) {
        report.owned?.push(...standing)
        report.gone = report.gone.filter(row => !publication.unvouched!.has(row.session))
      } else if (publication?.review) {
        if (report.owned) {
          const kept = new Set(report.owned.map(row => row.session))
          report.gone = this.#lastSent.filter(row => !kept.has(row.session)).map(({ session, generation }) => ({ session, generation }))
          delete report.owned
          owed = true
        }
        report.gone = report.gone.filter(row => publication.sessions.has(row.session))
      }
      report.reportedAt = new Date(now).toISOString()
    }
    if (stuck.length) {
      const said = new Set(reports[0].gone.map(row => row.session))
      reports[0].gone.push(...stuck.filter(row => !said.has(row.session)))
    }
    if (reports.every((report) => current.served.sessions(report))) {
      this.#reporter.sent(rows, now)
      this.#lastSent = rows
      if (owed) this.#ownedOwed = current.link
      else if (reports[0]?.owned) this.#ownedOwed = undefined
      for (const { session, generation } of stuck) this.#withdrawn.add(`${session}:${generation}`)
      if (this.#behind && this.#rowsOf && enrollment) {
        for (const report of reports) {
          for (const { session } of report.gone) this.#unconfirmed.delete(session)
          for (const row of report.listed) {
            this.#unconfirmed.delete(row.session)
            if (row.displayRevision === undefined || row.move || row.state === "moving" || row.capture || this.#behind(row) === false) continue
            const due = now + PUBLICATION_CHECKS[0]
            this.#unconfirmed.set(row.session, { row, due, attempt: 0 })
            this.#checkAt = Math.min(this.#checkAt, due)
          }
        }
      }
      this.#scheduleQuietReport()
      this.#rowsSent?.()
    } else {
      // Told again in full on its retry deadline, as a new link is.
      this.#reporter.forget()
      this.#reportedLink = undefined
      this.#dirty = true
      this.#reportAfter(REPORT_MS)
    }
  }

  /** Check the ordinary account stream in memory. If the account still trails this owner, rebuild
   * only the affected Threads from current authority and send at most one frame of fresh rows.
   * Never send a cached frame, ownership inventory, withdrawal or operation on this path. */
  #checkPublication(current: SessionLink, now: number): void {
    this.#checkAt = Infinity
    if (!this.#behind || !this.#rowsOf) return
    const missing = new Map<string, ReportedSession>()
    for (const [id, check] of this.#unconfirmed) {
      if (check.due <= now && missing.size >= LISTED_PER_FRAME) check.due = now + REPORT_MS
      if (check.due <= now) {
        const behind = this.#behind(check.row)
        if (behind) missing.set(id, check.row)
        const delay = PUBLICATION_CHECKS[++check.attempt]
        if (behind === false || !delay) {
          this.#unconfirmed.delete(id)
          continue
        }
        check.due = now + delay
      }
      this.#checkAt = Math.min(this.#checkAt, check.due)
    }
    if (!missing.size) return
    const fresh = this.#rowsOf(new Set([...missing.values()].map(row => row.conversation)), new Set())
    if (!fresh) return
    const listed = withThreadNames(fresh.rows, this.#label, this.#named).filter(row => {
      const expected = missing.get(row.session)
      if (!expected || expected.displayRevision !== row.displayRevision || expected.activityAt !== row.activityAt ||
          !sameShown(expected, row) || !this.#behind?.(row)) return false
      missing.delete(row.session)
      return true
    })
    // A superseded or withdrawn row cannot become an eligible retry on later readmission.
    for (const id of missing.keys()) this.#unconfirmed.delete(id)
    if (listed.length) current.served.sessions({ listed, gone: [], reportedAt: iso(now) })
  }

  /** The list as last reported, each Thread named as every device shows it (`withThreadNames`); undefined before one. */
  named(): ReportedSession[] | undefined {
    const listed = this.listed()
    return listed && withThreadNames(listed, this.#label, this.#named)
  }

  /** Replace entire affected Threads, so losing the last recent Session also withdraws its quiet siblings. */
  #withRowsOf(expiry: boolean): readonly ReportedSession[] | undefined {
    const listed = this.#listed
    if (!listed || !this.#rowsOf) return undefined
    const fresh = this.#rowsOf(this.#touched, this.#touchedNative)
    if (!fresh) return undefined
    // If a different Thread aged out during this edit, refresh the full inventory and its history too.
    if (expiry && nextSyncChange(listed.filter(row => !fresh.threads.has(row.thread)), this.#reportedAt, false) <= this.#now()) return undefined
    const bySession = new Map(fresh.rows.map((row) => [row.session, row]))
    const rows: ReportedSession[] = []
    for (const row of listed) {
      const again = bySession.get(row.session)
      // A move between Threads can change both sets of siblings, even if only the new placement is known.
      if (again && again.thread !== row.thread) return undefined
      if (again) {
        rows.push(again)
        bySession.delete(row.session)
      } else if (!fresh.threads.has(row.thread)) {
        if (this.#touched.has(row.conversation) || (row.capture && this.#touchedNative.has(row.capture.path))) return undefined
        rows.push(row)
      }
    }
    // At capacity, only a full report can refill an opening or choose what an arrival displaces.
    if (listed.length === LISTED_PER_OWNER && (rows.length < listed.length || rows.some((row, index) => {
      const previous = listed[index]
      return row !== previous && ((busyRow(previous) && !busyRow(row)) || row.activityAt < previous.activityAt)
    }))) return undefined
    if (rows.length + bySession.size > LISTED_PER_OWNER) return undefined
    rows.push(...bySession.values())
    return rows
  }

  /**
   * The host's link to the cloud is up and served (enrolled): watched conversations go out on it from now, without
   * waiting for the next report to learn of it, and what the gateway said it missed is sent.
   */
  linked(current: SessionLink): void {
    if (this.#closed) return
    this.#current = current
    this.#resend()
    this.#reportAfter(0)
  }

  /** Where the device's direct watchers are, or none once its direct routes are off: they resume from what's kept here. */
  direct(sink: DirectSink | undefined): void {
    if (this.#closed) return
    this.#direct = sink
    sink?.from({
      head: (conversation) => this.#kept.head(conversation),
      open: (conversation) => this.#kept.open(conversation),
      // A watcher resuming a conversation this host doesn't publish now is sent none of what was kept of it: it reads the
      // conversation again, and that read asks whether it's published, as the gateway's resend and a direct tail do.
      since: (conversation, after, reads) => this.published(conversation) ? this.#kept.since(conversation, after, reads) : undefined,
      unwatched: (conversation) => this.#keepFor(conversation),
    })
    // Direct routes stopped (or another listener took over): what was numbered and kept only for their watchers goes.
    for (const conversation of this.#kept.conversations()) this.#keepFor(conversation)
  }

  /**
   * What's kept of a conversation shrinks to what its watchers still need: the direct bound once the gateway stops
   * watching it, nothing once it's watched nowhere. A follower further back reads it again.
   */
  #keepFor(conversation: string): void {
    if (!this.#watchedAnywhere(conversation)) return this.#kept.drop(conversation)
    this.#kept.bound(conversation, this.#keptBound(conversation))
    // Watched through the gateway alone, by watchers that all read a newer form than the whole one: the whole lines
    // kept for one that read only it go. A direct watcher may still read only it (its form isn't said here): they stay
    // until it goes too.
    if (this.#watching?.conversations.has(conversation) === true && this.#direct?.watches(conversation) !== true) this.#kept.unreadWhole(conversation, this.#formOf(conversation))
  }

  /** How much of `conversation`'s updates is kept: the gateway's resend window while it watches, else a direct tail's. */
  #keptBound(conversation: string): KeptBound {
    return this.#watching?.conversations.has(conversation) === true ? GATEWAY_KEPT : DIRECT_KEPT
  }

  /** Whether `conversation` may be read elsewhere now: published from here, where this host publishes. */
  published(conversation: string): boolean {
    return !this.#publication || this.#publication().conversations.has(conversation)
  }

  /** Whether anyone elsewhere watches `conversation`: through the gateway, or directly. */
  #watchedAnywhere(conversation: string): boolean {
    return this.#watching?.conversations.has(conversation) === true || this.#direct?.watches(conversation) === true
  }

  /**
   * Whether `conversation`'s update goes nowhere, as nobody watches it: then it's numbered all the same, so a follower
   * that comes back from its last number is told it missed something, rather than that it missed nothing.
   */
  #passed(conversation: string): boolean {
    this.#admitPublished(conversation)
    if (this.#watchedAnywhere(conversation)) return false
    this.#kept.pass(conversation)
    return true
  }

  /**
   * A conversation the gateway watches that this host didn't publish when it said so (`watch`), published now: watched
   * from its next update on, as the gateway said, which would otherwise wait for the gateway's next word on what it
   * watches. Its watchers were sent nothing meanwhile, and the gateway's numbering doesn't show it, so its next batch
   * goes to them as the notice to read the conversation again. Only a withheld conversation's publication is read.
   */
  #admitPublished(conversation: string): void {
    const watching = this.#watching
    if (!watching?.withheld.has(conversation) || !this.published(conversation)) return
    watching.withheld.delete(conversation)
    watching.conversations.add(conversation)
    this.#rereadOwed.add(conversation)
    this.#keepFor(conversation)
  }

  /**
   * The gateway says which of this host's conversations another device watches, on `link`: the whole set, from link
   * version 9 the number of the last update it relayed of each (`after`), so a new link sends what came after, and from
   * 13 the live form every watcher of each reads (`forms`), the one its updates go in from now (`live-form.ts`).
   */
  watch(link: RuntimeLink, conversations: readonly string[], after?: Readonly<Record<string, number>>, forms: Readonly<Record<string, LiveForm>> = {}): void {
    if (this.#closed) return
    const publication = this.#publication?.()
    // What isn't published here is withheld, and kept, so it's watched as the gateway said once it is
    // (`#admitPublished`). One withheld before and published now owes its watchers the batches they missed meanwhile;
    // one the gateway no longer names owes nothing.
    const asked = new Set(conversations)
    const withheld = new Set(publication ? conversations.filter((id) => !publication.conversations.has(id)) : [])
    if (publication) conversations = conversations.filter(id => publication.conversations.has(id))
    for (const id of this.#watching?.withheld ?? []) if (asked.has(id) && !withheld.has(id)) this.#rereadOwed.add(id)
    for (const id of this.#rereadOwed) if (!asked.has(id)) this.#rereadOwed.delete(id)
    const before = this.#watching?.link === link ? this.#watching.forms : {}
    for (const conversation of conversations) {
      const form = forms[conversation] ?? WHOLE_LIVE_FORM
      const was = before[conversation] ?? WHOLE_LIVE_FORM
      if (form !== was) hostLog("sync", "a watched conversation's watchers read another live form; its updates go in it from now", { conversation, form, was })
    }
    this.#watching = { link, conversations: new Set(conversations), withheld, forms }
    for (const conversation of this.#kept.conversations()) this.#keepFor(conversation)
    if (after) {
      // What the gateway relayed may be numbered past this host's numbers (`KeptUpdates.relayed`): they go on above it.
      for (const [conversation, n] of Object.entries(after)) this.#kept.relayed(conversation, n)
      this.#after = { link, after }
    }
    this.#resend()
    for (const conversation of this.#appsFollowing?.() ?? []) this.appReady(conversation)
  }

  /** Confirms delivery through the actual watched stream, never merely through an accepted RPC. */
  appReady(conversation: string): void {
    const position = this.#appPosition?.()
    if (position && this.#appsFollowing?.()?.has(conversation)) this.#appHint({ type: "conversation-app-hint", conversationId: conversation, ...position, fields: [], ready: true })
  }

  #appHint(hint: RemoteAppHint): void {
    // A cloud Thread's readers follow its stream, not the conversation's: on its machine the same hint goes there too.
    this.#threadPassing?.({ type: hint.type, conversation: hint.conversationId, payload: JSON.stringify(hint) })
    const current = this.#watched(hint.conversationId)
    const direct = this.#directWatching(hint.conversationId)
    // Older gateways would keep a normal live frame. Send none: the preview keeps polling until real delivery proves
    // the hint path. Passing state takes neither the host's n nor a gateway tail slot, including the ready handshake.
    const gateway = current && current.served.version >= EPHEMERAL_LIVE_VERSION ? current : undefined
    if (!gateway && !direct) return
    const line = gatewayEventLine("event", { type: hint.type, conversation: hint.conversationId, payload: JSON.stringify(hint) })
    if (line.fit !== "whole") return
    direct?.ephemeral(hint.conversationId, line.text)
    if (gateway?.served.ephemeral(hint.conversationId, Payload.encoded(line.text))) this.#sent?.()
  }

  /** Once the link the gateway's `after` was said on is the one served: what each watched conversation missed, in order. */
  #resend(): void {
    const said = this.#after
    const current = this.#current
    if (!said || !current || said.link !== current.link || this.#watching?.link !== current.link) return
    this.#after = undefined
    for (const [conversation, last] of Object.entries(said.after)) {
      const kept = this.#watching.conversations.has(conversation) ? this.#kept.after(conversation, last) : undefined
      if (!kept) continue
      // Watched, but not published here now: none of it goes, and its watchers read it again once it is if a batch went
      // by meanwhile, kept or given up. Where only steps went by there's nothing to read again, as below.
      if (!this.#watched(conversation)) {
        if (kept.batch !== undefined) this.#rereadOwed.add(conversation)
        continue
      }
      // Kept still, past what the gateway relayed: a direct watcher further back is resumed from it.
      const { missed } = kept
      if (!missed.length) continue
      const reads = linkLiveForm(this.#formOf(conversation), current.served.version)
      if (kept.gone || missed.some((update) => update.direct || !servedFor(update, reads))) {
        // More went by than was kept, or some was kept only in a form its watchers don't read (as only direct watchers
        // read it), or as only direct watchers were sent it (`KeptUpdate.direct`): its watchers read the conversation
        // again rather than miss part of it, at its newest batch, kept or given up, whatever went after it (a move's
        // steps). Where only steps went by, there's nothing to read again: the steps still kept go again, below, so a
        // move's progress shows where it stands.
        const head = kept.batch === undefined ? null : readEventLine(kept.batch)
        const notice = head?.type === "live-batch" ? historyChangedNotice({ type: head.type, conversation: head.conversation, payload: head.payload }) : null
        const line = notice && gatewayEventLine("event", notice)
        if (line && line.fit !== "too-large") {
          current.served.live(conversation, Payload.encoded(line.text), { n: missed.at(-1)!.n })
          // The notice is to read it as it is now, so a reread owed for a batch skipped before it is paid with it too.
          this.#rereadOwed.delete(conversation)
          this.#notices += 1
          hostLog("sync", "a watched conversation missed more than was kept on a new link; its watchers read it again", { conversation, missed: missed.length })
          continue
        }
        // No notice: what only direct watchers were sent can't go in its place, and the rest without it would leave a
        // gap. None of it goes, the log says so, and its watchers read the conversation again at its next batch. A kept
        // direct update is a batch, whose line a notice is always made from, so this guards against what can't happen
        // today.
        if (missed.some((update) => update.direct)) {
          this.#rereadOwed.add(conversation)
          hostWarn("sync", "a watched conversation's missed updates hold one only direct watchers read, and no notice could be made; none went again", { conversation, missed: missed.length })
          continue
        }
      }
      for (const update of missed) this.#send(current, conversation, update)
      this.#resent += missed.length
      hostLog("sync", "a watched conversation's updates the gateway didn't relay went again on a new link", { conversation, updates: missed.length })
    }
  }

  /** How much of its conversations' updates this host keeps, and of how many conversations it holds a numbering. */
  kept(): KeptReadings {
    return this.#kept.readings()
  }

  /** What this host sends of its own watched conversations, for Diagnostics' Sync. */
  readings(): OwnerReading {
    const watching = this.#watching
    const version = this.#current?.served.version ?? 0
    const forms = watching ? [...watching.conversations].map((conversation) => linkLiveForm(this.#formOf(conversation), version)) : []
    const compact = forms.filter((form) => form >= COMPACT_LIVE_FORM).length
    const patched = forms.filter((form) => form >= BASE_PATCH_LIVE_FORM).length
    return { watched: forms.length, compact, patched, negotiated: version >= COMPACT_LIVE_VERSION, resent: this.#resent, notices: this.#notices }
  }

  /** The live form a watched conversation's updates go in on the link it's watched on. */
  #formOf(conversation: string): LiveForm {
    return this.#watching?.forms[conversation] ?? WHOLE_LIVE_FORM
  }

  /**
   * One update on `current`, in the form the gateway last said every watcher of its conversation reads: the newest one
   * it has that fits and that form takes (`writtenFor`), else whole. The same update sent again on a new link goes in
   * what that link says, and never past what the link carries (`linkLiveForm`). One kept as only direct watchers were
   * sent it (`KeptUpdate.direct`) never goes: neither caller hands it one (`event` keeps none while the gateway
   * watches, and `#resend` sends the notice to read the conversation again in its place, or nothing), and it stays
   * here as the last guard.
   */
  #send(current: SessionLink, conversation: string, update: KeptUpdate): void {
    if (update.direct) return
    const served = servedFor(update, linkLiveForm(this.#formOf(conversation), current.served.version))
    if (!served) return
    current.served.live(conversation, Payload.encoded(served.line), { n: served.n, ...(served.correlationId && { correlationId: served.correlationId }), ...(served.form !== undefined && { form: served.form }) })
  }

  /**
   * One of the host's outgoing events, encoded: a watched conversation's batch goes to its watchers, and every batch may
   * change a row. The gateway carries a cloud Thread's events and these alike, up to `MAX_EVENT_BYTES`: a batch larger
   * goes as the notice to read the conversation again (`gatewayEventLine`), so the watcher reads it rather than the link
   * closing on it. `relayed` makes the event as the gateway's watchers are sent it, where that isn't `event`
   * (`relayedPage`): made only where it goes to them or is kept for them.
   */
  event(channel: RuntimeEventChannel, event: RuntimeEvent, relayed?: () => RuntimeEvent): void {
    if (channel !== "event") return
    if (event.type === "live-batch") this.#touch(event.conversation)
    const conversation = event.conversation
    if (!conversation) return
    // Numbered whether it's sent or not (`#passed`), so a follower back later tells from its last number that something
    // went by; kept and sent only while watched through the gateway or directly, and sent now on the gateway's link if
    // that's the one up.
    if (this.#passed(conversation)) return
    // A direct watch or a subscription from before an account change is not a history grant: nothing of a conversation
    // not published here goes, a batch, a move's step or any other (nor a call's steps or an app's hint:
    // `#directWatching`, `#watched`). It's numbered all the same, and the gateway's watchers, which missed a batch, read
    // the conversation again at its next one once it's published again. A missed step alone needs no reread, as on a
    // new link (`#resend`): a move's next step says where it stands.
    if (!this.published(conversation)) {
      if (event.type === "live-batch" && this.#watching?.conversations.has(conversation) === true) this.#rereadOwed.add(conversation)
      return this.#kept.skip(conversation)
    }
    const line = gatewayEventLine(channel, event)
    if (line.fit === "too-large") {
      this.#kept.skip(conversation)
      return hostWarn("sessions", "a watched conversation's event too large for the gateway wasn't sent", { conversation, type: line.type, bytes: line.bytes })
    }
    const n = this.#kept.number(conversation)
    const correlationId = event.trace
    // Direct watchers get it in the newest form they all read (`writtenFor`); the gateway's in the newest form it says
    // they read, up to which its lines are written. While the gateway watches, it's kept compact and in the gateway's
    // form, for a later link or watcher that reads less, and whole only while a watcher it went to reads only that (or
    // it has no other line they read): a turn's end at a long history is its page whole twice over, so a later link or
    // watcher that reads only the whole form is told to read the conversation again instead (`servedFor`). While only
    // direct watchers watch, it's kept as they were sent it alone, as their tail kept it before, so as many updates
    // are kept in as many bytes, and marked where the gateway's watchers are sent another line (`KeptUpdate.direct`).
    const direct = this.#direct?.watches(conversation) === true
    const gatewayForm = this.#formOf(conversation)
    const lines = liveLines(event, direct ? LIVE_FORM : gatewayForm)
    const sent = direct ? this.#direct!.live(conversation, line.text, { n, ...(correlationId && { correlationId }), ...lines }) : undefined
    const batch = event.type === "live-batch" ? { batch: true as const } : undefined
    let update: KeptUpdate
    if (this.#watching?.conversations.has(conversation) !== true && sent) update = { n, ...keptAsSent(sent), ...(correlationId && { correlationId }), ...batch, ...(relayed && { direct: true as const }) }
    else {
      // The gateway's line: a page only some of its watchers read goes there as the notice to read it again
      // (`relayedPage`); direct watchers, the person's own devices, get the page. A batch's line always goes, whole or
      // as the notice; one that didn't would go as an update too large for the gateway does, numbered and not kept.
      // Owed (`#admitPublished`): the batch goes to the gateway's watchers as the notice to read the conversation again.
      const owed = event.type === "live-batch" && this.#rereadOwed.delete(conversation) ? historyChangedNotice(event) : null
      const relayedEvent = owed ?? relayed?.() ?? event
      const relayedLine = relayedEvent === event ? line : gatewayEventLine(channel, relayedEvent)
      if (relayedLine.fit === "too-large") return
      const relayedLines = relayedEvent === event ? lines : liveLines(relayedEvent, gatewayForm)
      const { line: formedLine, form } = writtenFor(relayedLine.text, relayedLines, gatewayForm)
      const whole = form === undefined || (sent !== undefined && sent.form === undefined)
      update = { n, ...(whole && { text: relayedLine.text }), ...(relayedLines.compact !== undefined && { compact: relayedLines.compact }),
        ...(form !== undefined && form > COMPACT_LIVE_FORM && { formed: { line: formedLine, form } }), ...(correlationId && { correlationId }), ...batch }
    }
    this.#kept.keep(conversation, update, this.#keptBound(conversation))
    const current = this.#watched(conversation)
    if (!current) return
    this.#send(current, conversation, update)
    // A sampled update: logged here, at the gateway and on each device that hears it, under its trace.
    if (correlationId) hostLog("sync", "traced update sent", { trace: correlationId, conversation, n })
    this.#sent?.()
  }

  /**
   * One of this host's own events, as its conversations emit it: a batch may change a row, and a watched conversation's
   * goes to its watchers, encoded only then, so an event nobody elsewhere watches costs nothing.
   */
  own(event: HostEvent): void {
    if (event.type === "view-hint") {
      if (event.hint.domain !== "apps") return
      // Ephemeral metadata never enters the journal/replay tail or evicts a live batch. Reconnect and demand renewal
      // reconcile the apps revision. Only conversations whose app a client follows are named (`#appHint` sends each to
      // its watchers, and on a machine to its Thread), and no local folder keys go out.
      for (const conversation of this.#appsFollowing?.() ?? [])
        this.#appHint({ type: "conversation-app-hint", conversationId: conversation, epoch: event.hint.epoch, revision: event.hint.revision, fields: event.hint.fields })
      return
    }

    // A Session archived here leaves every device's list, and a Thread renamed here is renamed there: the owner's word
    // is the one that counts, and no batch says either.
    if (event.type === "thread-archives" || event.type === "thread-titles" || event.type === "thread-marks") return this.showsChanged()
    // A project's checkout moved to another branch, or a rebase began or ended: its rows say so beside the project.
    if (event.type === "checkout-heads") return this.projectsMoved(Object.keys(event.heads))
    // A deliberate Apex was made, renamed, read or let go, or its plan changed: its row says it whole, so every device
    // shows it as it stands, its owner off or not.
    if (event.type === "apexes" || event.type === "apex-plan") return this.changed()
    // A Thread filed under an Apex or taken out: listed there, or on its own, at once.
    if (event.type === "thread-parents") return this.showsChanged()
    // A move's steps go to whoever watches the conversation it was asked from, as its window hears them: a device that
    // has it open follows the move as it goes, each upload's bytes included. The way back's too, to a device that
    // follows this host for the conversation coming back.
    if (event.type === "thread-move-step" || event.type === "thread-return-step") {
      if (!this.#passed(event.conversationId)) this.event("event", { type: event.type, conversation: event.conversationId, payload: JSON.stringify(event) })
      return
    }
    if (event.type === "tool-steps") return this.#relaySteps(event.conversationId, event.steps)
    if (event.type !== "live-batch") return
    this.#touch(event.batch.id)
    this.#sawBatch(event.batch.id, event.batch.trace)
    // Nobody watches it: numbered, and encoded for nobody.
    if (this.#passed(event.batch.id)) return
    const published = event.batch.control?.questions || event.batch.nativeAgents ? this.#publication?.() : undefined
    const batch = published ? publishedWork(event.batch, published) : event.batch
    const compact = published && event.compact ? publishedWork(event.compact, published) : event.compact
    // A roster's change is read against the roster a reader holds, so it goes only where nothing of the batch was left out.
    const outgoing: LiveBatchEvent = batch === event.batch && compact === event.compact ? event : { type: event.type, batch, compact }
    const held = retainedImageIn(outgoing)
    this.event("event", encodeRuntimeEvent(outgoing), held && (() => encodeRuntimeEvent(relayedPage(outgoing, held))))
  }

  /**
   * Whether `conversation`'s batch left what its row is read from as the last reading found it, within
   * `FINS_COALESCE_MS` of that reading: then one reading follows once that time is up, for every such batch meanwhile.
   * A conversation streaming read its row, its tree's asks and its Fins for each batch, to find them as they were; its
   * own state, requests, control or permissions moving is read at once. Paced by the wall clock, which a test's clock
   * standing still doesn't stop.
   */
  #shownPaced(conversation: string): boolean {
    const inputs = this.#shownInputs?.(conversation)
    if (!inputs) return false
    const last = this.#shownRead.get(conversation)
    const at = performance.now()
    if (last && at - last.at < FINS_COALESCE_MS && last.inputs.length === inputs.length && last.inputs.every((value, index) => value === inputs[index])) {
      last.timer ??= setTimeout(() => {
        last.timer = undefined
        last.at = -Infinity
        if (!this.#closed) this.#sawBatch(conversation, undefined)
      }, FINS_COALESCE_MS - (at - last.at))
      last.timer.unref()
      return true
    }
    if (last?.timer) clearTimeout(last.timer)
    this.#shownRead.set(conversation, { at, inputs })
    return false
  }

  /** A batch of `conversation` came: its Thread is worked out again, or the whole list for a batch of none. */
  #touch(conversation: string | undefined): void {
    if (conversation) this.#touched.add(conversation)
    else this.#dirty = true
    this.#reportAfter(REPORT_MS)
  }

  /**
   * A conversation's batch came: whether it moved what a list shows of it, which then goes at once (`showsChanged`).
   * Its Fins are written out to compare only when they're another list than its last batch's (`listedFins` gives the
   * same one while its roster stands): an Apex's every batch once wrote all of its Fins, 226 of them, to find none moved.
   */
  #sawBatch(conversation: string, trace: string | undefined): void {
    if (this.#shownPaced(conversation)) return
    const shown = this.#shown?.(conversation)
    if (!shown) return
    const base = `${shown.state}\0${shown.waitingFor ?? ""}\0${shown.waitingOn ?? ""}\0${shown.title ?? ""}\0${shown.background ?? ""}\0${shown.promptedAt ?? ""}\0${shown.asking ? JSON.stringify(shown.asking) : ""}`
    const before = this.#shownOf.get(conversation)
    const fins = before && before.fins === shown.fins ? before.finsKey : shown.fins ? JSON.stringify(shown.fins) : ""
    if (before?.base === base && before.finsKey === fins) {
      // Another list that says the same: the next batch with it compares nothing.
      before.fins = shown.fins
      return
    }
    this.#shownOf.set(conversation, { base, fins: shown.fins, finsKey: fins, promptedAt: shown.promptedAt })
    // Only its Fins moved (a step, a place in line): said within FINS_COALESCE_MS, once for all that move meanwhile.
    if (before?.base === base) {
      this.#changedAt.set(conversation, this.#now())
      if (this.#finsAsked) return
      this.#finsAsked = true
      this.#schedule(() => {
        this.#finsAsked = false
        this.#rowShowsChanged()
      }, FINS_COALESCE_MS)
      return
    }
    if (before && shown.promptedAt !== before.promptedAt)
      hostLog("sync", "a message the person sent goes on its row at once, and every rail moves its project", { conversation, promptedAt: shown.promptedAt, ...(trace && { trace }) })
    this.#changedAt.set(conversation, this.#now())
    this.#rowShowsChanged()
  }

  /**
   * A watched conversation's running js call's steps, to whoever watches it: the newest at most every
   * `STEPS_RELAY_MS`, and the call's end (`null`) at once. They go as passing state (`ephemeral`, link version 27), which
   * the gateway relays to its watchers that read it and keeps nothing of, and this host keeps none either: steps from
   * before a dropped link are worth nothing to a watcher who comes back, and they mustn't push the batches kept to send
   * again out of the gateway's tail. A gateway on an older link would number and keep them as any update, so it hears
   * none, and its watchers see a running call without its steps.
   */
  #relaySteps(conversation: string, steps: ToolSteps | null): void {
    if (!steps) {
      this.#steps.delete(conversation)
      this.#sendSteps(conversation, null)
      return
    }
    let relay = this.#steps.get(conversation)
    if (!relay) this.#steps.set(conversation, (relay = { last: -Infinity, armed: false }))
    relay.pending = steps
    if (relay.armed) return
    const fire = (held: NonNullable<typeof relay>) => {
      held.armed = false
      // The call ended meanwhile, or a newer call's steps took its place.
      if (!held.pending || this.#steps.get(conversation) !== held) return
      const pending = held.pending
      held.pending = undefined
      held.last = this.#now()
      this.#sendSteps(conversation, pending)
    }
    const wait = relay.last + STEPS_RELAY_MS - this.#now()
    if (wait <= 0) return fire(relay)
    relay.armed = true
    const held = relay
    this.#schedule(() => fire(held), wait)
  }

  #sendSteps(conversation: string, steps: ToolSteps | null): void {
    const event = { type: "tool-steps" as const, conversationId: conversation, steps }
    const routed = { type: event.type, conversation, payload: JSON.stringify(event) }
    // A cloud Thread's readers follow its stream, not the conversation's: on its machine the same steps go there too.
    this.#threadPassing?.(routed)
    const current = this.#watched(conversation)
    const direct = this.#directWatching(conversation)
    if (!current && !direct) return
    const line = gatewayEventLine("event", routed)
    if (line.fit !== "whole") return
    direct?.ephemeral(conversation, line.text)
    current?.served.ephemeral(conversation, Payload.encoded(line.text))
  }

  /** The device's direct watchers, when one watches `conversation` and this host publishes it now (`published`). */
  #directWatching(conversation: string): DirectSink | undefined {
    return this.#direct?.watches(conversation) === true && this.published(conversation) ? this.#direct : undefined
  }

  /**
   * The current link, when another device watches `conversation` on it and this host publishes it now: the one way
   * anything of a conversation goes to the gateway (a batch, a move's or a call's steps, an app's hint, what a new link
   * sends again), so nothing of one unpublished since the gateway said what it watches goes.
   */
  #watched(conversation: string | undefined): SessionLink | undefined {
    const current = this.#current
    if (!conversation || !current || this.#watching?.link !== current.link || !this.#watching.conversations.has(conversation)) return undefined
    return this.published(conversation) ? current : undefined
  }
}

/** Which of a batch's lines hold an image the merge took from a retained file: its page, and its page patch's entries. */
type RetainedImageIn = { page: boolean; patch: boolean }

/** Where a batch holds an image the merge took from a retained file (`holdsRetainedImage`); undefined where none does. */
function retainedImageIn(event: LiveBatchEvent): RetainedImageIn | undefined {
  const base = event.batch.base
  const page = Boolean(base && holdsRetainedImage(base.ref, base.entries, base.start))
  const patch = event.patched?.basePatch
  const patchHolds = patch !== undefined && holdsRetainedImage(patch.ref, patch.entries, patch.from)
  return page || patchHolds ? { page, patch: patchHolds } : undefined
}

/**
 * A batch as the gateway relays it to every watcher alike: the person's devices, which read this computer's files,
 * and a shared page's viewer or a machine, which read none. A line holding an image the merge took from a retained
 * file (`held`) suits only one of them. Where the page holds one, the batch and its compact line go as the notice that
 * the history changed, and the roster line, which carries the page too, doesn't go; each reader reads the page again,
 * page by page, with the source its kind reads (`LiveHistoryReader`). A page patch goes as it is where the entries it
 * carries hold none: its readers hold the page they read, and it names the entries before them by id alone; one whose
 * entries hold one doesn't go, so its readers hear the notice. Direct watchers are the person's own devices, which
 * read the files.
 */
function relayedPage(event: LiveBatchEvent, held: RetainedImageIn): LiveBatchEvent {
  const { batch, compact, rostered, patched } = event
  const notice = { base: undefined, historyChanged: true }
  return { type: event.type, batch: held.page ? { ...batch, ...notice } : batch, ...(compact && { compact: held.page ? { ...compact, ...notice } : compact }),
    ...(rostered && !held.page && { rostered }), ...(patched && !held.patch && { patched }) }
}
