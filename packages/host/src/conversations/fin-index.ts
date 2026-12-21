import type { ThreadRef } from "@mako/sessions"
import { finPullRequests, type FinPullRequest, type Report, type ThreadParent, edgeStopped, type HeldPull, listedUnderApex } from "../contracts/agents.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import type { KeptAnswer, KeptMark, ThreadStore } from "../threads/index.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { Apex } from "./queued-starts.js"
import type { ReportMark } from "./fin-requests.js"

/**
 * What the engine keeps of one Fin's reports, so nothing reads them again while none is new: the pull requests their
 * artifacts name, oldest report first, and each report's mark. `last` is the newest report it was read up to.
 */
interface ReportsHeld {
  last: string | undefined
  pulls: Pick<Report, "artifacts">[]
  marks: ReportMark[]
}

/** A report's mark (`ReportMark`): what's kept of it once it's read. */
function reportMark(report: Report): ReportMark {
  return { at: report.at, status: report.status, ...(report.handoff && { handoff: report.handoff }), ...(report.awaits && { awaits: report.awaits }), ...(report.answers && { answers: report.answers }) }
}

/** What `FinIndex` asks of the parts of the engine built on it. */
interface FinIndexEngine {
  entriesCleared(): void
  entriesMoved(edges: ReturnType<ThreadStore["edges"]>, changed: ReadonlySet<string>): void
}

/** What `FinIndex` is built on. */
interface FinIndexParts {
  deps: Pick<AgentsDeps, "heldPullState" | "heldPulls" | "live">
  store: () => ThreadStore | undefined
  engine: FinIndexEngine
}

/**
 * What this host keeps of the store: every Fin's latest report and answer, the pull requests and marks its reports
 * hold, and which conversation is which Fin's. `sync` takes in what moved, so whoever asks reads nothing twice.
 */
export class FinIndex {
  private readonly deps: FinIndexParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly engine: FinIndexEngine
  private readonly conversations = new Map<string, string>()
  private readonly childOf = new Map<string, string>()
  /** By Fin, the newest answer to a question in its report, as the store keeps it (`ChildJournal.answered`). */
  private latestAnswers = new Map<string, KeptAnswer>()
  private latestReports = new Map<string, Report>()
  /**
   * By Fin, what its reports say that a row is built from (`ReportsHeld`): read once, added to as each report is kept
   * (`reportKept`), and read again only when its newest isn't the store's (`reportsOf`). Each prompt and each list read
   * every report of every Fin again: 11 MB parsed a call for an Apex whose Fins held 6,520.
   */
  private readonly reportsHeld = new Map<string, ReportsHeld>()
  /** Reports this host kept and took in as it did (`keepReport`), until `sync` reads them back from the store: each is taken in once. */
  private readonly keptHere = new Set<string>()
  private seen: unknown
  /** The store's `moved` when `sync` last took it in, and where its reports and answers were read to. */
  private syncedAt: number | undefined
  private keptMark: KeptMark = { reports: 0, answers: 0, titles: 0, journals: 0 }
  /** Conversations that aren't a Fin's, so activity in them costs a set lookup: emptied when the edges change. */
  private readonly notFins = new Set<string>()

  constructor(parts: FinIndexParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.engine = parts.engine
  }

  /** The conversation that speaks for a Thread here: its newest Session's. */
  conversationFor(thread: string): string | undefined {
    return this.conversationOf(thread)
  }

  /** A Fin's open pull requests from what this host holds: its worktree branches' as last read, and its reports' (`finPullRequests`). */
  openPRsOf(edge: ThreadParent): FinPullRequest[] {
    return finPullRequests(this.heldPullsOf(edge.child), this.reportsOf(edge.child).pulls, this.deps.heldPullState)
  }

  /** The pull requests of a Thread's own branches, as last read. */
  heldPullsOf(thread: string): HeldPull[] {
    const { heldPulls } = this.deps
    if (!heldPulls) return []
    return (this.store()?.worktrees() ?? []).filter((worktree) => worktree.thread === thread).flatMap((worktree) => heldPulls(worktree.repoRoot, worktree.branch))
  }

  /**
   * What a Fin's reports say (`ReportsHeld`), from what's held while its newest report is the one the store has, and
   * read from the store otherwise: a Fin with no new report costs no read and no parse.
   */
  reportsOf(child: string): ReportsHeld {
    this.sync()
    const latest = this.latest.get(child)?.id
    const held = this.reportsHeld.get(child)
    if (held && held.last === latest) return held
    const reports = this.store()?.reportsOf(child, 0) ?? []
    const read: ReportsHeld = { last: reports.at(-1)?.id, pulls: reports.flatMap((report) => (report.artifacts?.some((artifact) => artifact.kind === "pull-request") ? [{ artifacts: report.artifacts }] : [])), marks: reports.map(reportMark) }
    this.reportsHeld.set(child, read)
    return read
  }

  /** A report this host just kept is a Fin's latest at once, and `sync` doesn't take it in again. */
  reportTaken(child: string, report: Report): void {
    this.keptHere.add(report.id)
    this.latestReports.set(child, report)
  }

  /** The answer a Fin's question has now, or with none, that it has none, before the store is read for it again. */
  answerTaken(child: string, answer: KeptAnswer | undefined): void {
    if (answer) this.latestAnswers.set(child, answer)
    else this.latestAnswers.delete(child)
  }

  /**
   * A report was kept, by this host or another: what's held of its Fin's reports takes it in when it follows the one
   * held last, and is dropped otherwise, to be read again when next asked for. Called before `latest` moves to it.
   */
  reportKept(report: Report): void {
    const held = this.reportsHeld.get(report.child)
    if (!held) return
    if (held.last === report.id) return
    if (held.last !== this.latest.get(report.child)?.id) return void this.reportsHeld.delete(report.child)
    held.last = report.id
    held.marks.push(reportMark(report))
    if (report.artifacts?.some((artifact) => artifact.kind === "pull-request")) held.pulls.push({ artifacts: report.artifacts })
  }

  /** The Apex of a Fin, from its edge: the Session that started it, and that Session's conversation here. */
  apexOfEdge(edge: ThreadParent): Apex {
    const conversation = this.conversationOfSession(edge.parentSession)
    return { session: edge.parentSession, thread: edge.parent, ...(conversation && { conversation }) }
  }

  /** The harness a Fin is on now: an automatic move's, which leaves what it was asked for as it was. */
  harnessOf(edge: ThreadParent): string {
    const running = edge.run && !edge.run.ended ? edge.run.harness : undefined
    return running ?? edge.tuned?.rerouted?.to?.harness ?? edge.asked.harness ?? edge.run?.harness ?? "unknown"
  }

  /**
   * The Thread whose row this device lists for `thread` in the account: itself, or for a Fin listed inside its lead's
   * Thread here (`listedUnderApex`), the nearest lead up its tree that has a row of its own. One placed here from
   * another place's Apex has its own row (`ThreadParent.remote`), so it stands for itself.
   */
  listedThreadOf(thread: string): string {
    const edges = this.store()?.edges()
    const seen = new Set<string>()
    let at = thread
    for (let edge = edges?.of(at); listedUnderApex(edge) && !seen.has(edge.parent); edge = edges?.of(at)) {
      seen.add(at)
      at = edge.parent
    }
    return at
  }

  rootOf(thread: string): string {
    return this.store()?.ancestors(thread).at(-1) ?? thread
  }

  /** The conversation of the lead `parent` has over `child`, while it still leads it. */
  leadConversation(child: string, parent: string): string | undefined {
    const edge = this.store()?.edges().of(child)
    return edge?.parent === parent ? this.frontOf(edge.parent, edge.parentSession) : undefined
  }

  /** Whether this Apex is a Fin that was stopped, and not resumed since. */
  apexStopped(thread: string): boolean {
    return edgeStopped(this.store()?.edges().of(thread))
  }

  /**
   * Where a Thread hears its children (`docs/one-conversation.md`, "Who owns Fins"). A plain Thread is one conversation
   * and owns the Fins it started: they report to the Session that started them, never to another tab of an older build's
   * Thread. An Apex is one identity over its conversations: its newest leads the whole tree, and earlier ones are
   * history, never woken. Before either is known, the Session the person last wrote in. One Session answers, so two
   * never act as the Apex at once.
   */
  frontOf(thread: string, started: string): string | undefined {
    const store = this.store()
    if (store?.apex(thread)) {
      const live = store.liveSession(thread)
      const conversation = live && this.conversationOfSession(live)
      if (conversation) return conversation
    } else {
      const own = this.conversationOfSession(started)
      if (own) return own
    }
    let front: { conversation: string; at: number } | undefined
    for (const conversation of this.conversationsOfThread(thread)) {
      const asked = this.deps.live.held(conversation)?.requests.filter((request) => (!request.actor || request.actor.kind === "person") && request.createdAt !== undefined).at(-1)
      if (asked && (!front || asked.createdAt! > front.at)) front = { conversation, at: asked.createdAt! }
    }
    return front?.conversation ?? this.conversationOfSession(started) ?? this.conversationOf(thread)
  }

  /**
   * A conversation of the `marker` Session on the same harness that is still starting, or hasn't named its native
   * session, may own this one: its shell can't have run anything yet.
   */
  conversationOwns(ref: Pick<ThreadRef, "harness" | "nativeId" | "sessionId">, marker?: string): boolean {
    if (this.deps.live.connectedSession(ref.harness, ref.nativeId) !== null) return true
    if (ref.sessionId !== undefined && (this.store()?.conversationsOf(ref.sessionId).length ?? 0) > 0) return true
    return marker !== undefined && (this.store()?.conversationsOf(marker) ?? []).some((conversation) => {
      const session = this.deps.live.session(conversation)
      return session?.harness === ref.harness && (session.nativeId === undefined || session.connection === "starting")
    })
  }

  conversationOfSession(session: string): string | undefined {
    return this.store()?.conversationsOf(session).at(-1)
  }

  /** The conversation that drives a Thread's turns here: its newest Session's. */
  conversationOf(thread: string): string | undefined {
    const known = this.conversations.get(thread)
    if (known) return known
    const sessions = this.sessionsOf(thread)
    for (let index = sessions.length - 1; index >= 0; index -= 1) {
      // A Session's newest journal, as `conversationOfSession` reads it.
      const conversation = sessions[index].at(-1)
      if (!conversation) continue
      this.conversations.set(thread, conversation)
      // Only a Fin's: a top-level Thread's conversation named here once read as a Fin's (`childOfConversation`).
      if (this.store()?.edges().of(thread)) this.childOf.set(conversation, thread)
      return conversation
    }
    return undefined
  }

  /** The conversation a Fin was just given here, before any look at the store finds it. */
  bindConversation(child: string, conversation: string): void {
    this.conversations.set(child, conversation)
    this.childOf.set(conversation, child)
  }

  /**
   * A Thread's conversations, Session by Session in its order: every Fin's read together in one look at the store, and
   * held until it moves (`ThreadStore.threadConversations`), since a roster and the list read each Fin's on every look.
   */
  sessionsOf(thread: string): string[][] {
    const store = this.store()
    if (!store) return []
    return store.threadConversations([thread], () => store.edges().all.map((edge) => edge.child)).get(thread) ?? []
  }

  /** Of a Thread's Sessions, newest first, the first conversation `picked` takes. */
  newestOf(thread: string, picked: (conversation: string) => boolean): string | undefined {
    const sessions = this.sessionsOf(thread)
    for (let index = sessions.length - 1; index >= 0; index -= 1)
      for (const conversation of sessions[index])
        if (picked(conversation)) return conversation
    return undefined
  }

  /**
   * The conversations a Thread's Fins go to as they move: its newest Session's, by the store's order of its Sessions.
   * Every move went to every Session, and one let go of was read back from its journal for it and held while its Fins
   * worked: on 2026-11-07, with progress going to the newest alone (#517), a window was still sent 62 whole rosters in
   * ten minutes for each of 13 Sessions besides the newest, 157 of the 226 MiB of rosters it took. A window draws a
   * Thread's Fins, and counts what each of its Sessions waits on, from its newest Session by the same order
   * (`threadChildren`, `conversationWork`), and one read in takes its Fins as they are then.
   */
  finReaders(thread: string): string[] {
    const store = this.store()
    const sessions = store?.thread(ThreadIdSchema.parse(thread))?.sessions ?? []
    return sessions.length ? (store?.conversationsOf(sessions[sessions.length - 1]) ?? []) : []
  }

  /** Whether the conversation hears its Thread's Fins move (`finReaders`): only then do they hold it in memory. */
  showsFins(conversation: string): boolean {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    return thread !== undefined && this.finReaders(thread).includes(conversation)
  }

  conversationsOfThread(thread: string): string[] {
    const store = this.store()
    return (store?.thread(ThreadIdSchema.parse(thread))?.sessions ?? []).flatMap((session) => store?.conversationsOf(session) ?? [])
  }

  childOfConversation(conversation: string): string | undefined {
    const known = this.childOf.get(conversation)
    if (known) return known
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (!thread || !this.store()?.edges().of(thread)) return undefined
    this.childOf.set(conversation, thread)
    return thread
  }

  /** The Fin a conversation is already known to be, without a look at the store. */
  knownChild(conversation: string): string | undefined {
    return this.childOf.get(conversation)
  }

  /** `childOfConversation` for what asks on every stamp: a conversation that isn't a Fin's costs a set lookup, until the edges change. */
  childStamped(conversation: string): string | undefined {
    if (this.notFins.has(conversation)) return undefined
    const child = this.childOfConversation(conversation)
    if (!child) this.notFins.add(conversation)
    return child
  }

  /**
   * Takes in what the store holds that this host's entries are built on. Edges that changed rebuild everything; any
   * other commit (another Mako's, a title, this host's own report) takes the reports and answers kept since, and only
   * the Fins they're of read again, with the rosters above them. Rebuilt on every commit, a day's 226 Fins were read
   * again on every report and every list, seconds of the loop on a store other Makos commit to all day.
   */
  sync(): void {
    const store = this.store()
    if (!store) return
    const moved = store.moved()
    if (moved === this.syncedAt) return
    this.syncedAt = moved
    const edges = store.edges()
    if (edges !== this.seen) {
      this.seen = edges
      this.notFins.clear()
      this.keptMark = store.keptMark()
      // Read whole from here: nothing kept before this mark comes back, and what's held of each Fin's reports is
      // checked against its newest as it's asked for (`reportsOf`).
      this.keptHere.clear()
      this.latestReports = store.latestReports()
      this.latestAnswers = store.latestAnswers()
      this.engine.entriesCleared()
      return
    }
    const since = store.keptSince(this.keptMark)
    this.keptMark = since.mark
    if (since.lost) {
      // Title changes were pruned past this mark before they were read: what any Fin shows may have changed.
      this.keptHere.clear()
      this.latestReports = store.latestReports()
      this.latestAnswers = store.latestAnswers()
      this.engine.entriesCleared()
      return
    }
    // A Fin renamed, or its Session given another journal, shows that in its entry: read again, with the rosters above,
    // and the conversation it's read from found again.
    const changed = new Set<string>(since.threads)
    for (const thread of since.threads) this.conversations.delete(thread)
    for (const report of since.reports) {
      if (!this.keptHere.delete(report.id)) this.reportKept(report)
      this.latestReports.set(report.child, report)
      changed.add(report.child)
    }
    // An answer's delivery is marked on its row in place, so answers are read again whole; there are few.
    const answers = store.latestAnswers()
    for (const child of new Set([...answers.keys(), ...this.answersHeld.keys()]))
      if (JSON.stringify(answers.get(child)) !== JSON.stringify(this.answersHeld.get(child))) changed.add(child)
    this.latestAnswers = answers
    this.engine.entriesMoved(edges, changed)
  }

  /** Every Fin's latest report, as `sync` last read the store. */
  get latest(): ReadonlyMap<string, Report> {
    return this.latestReports
  }

  /** By Fin, the newest answer to a question in its report, as `sync` last read the store. */
  get answersHeld(): ReadonlyMap<string, KeptAnswer> {
    return this.latestAnswers
  }
}
