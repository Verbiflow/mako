import { pendingReportAction, settleCall, type ReportAction } from "../contracts/report-actions.js"
import { hostLog } from "../base/host-log.js"
import { APEX_DIGEST_FINS, LIST_ENDED_FOR_MS, type AgentsApexes, type AgentsShiver, type OtherApex, type AgentStrip, type ShiverMate, type AgentsListInput, type AgentsListed, type AgentsListResult, type AgentsStatusInput, type AgentsStatusResult, type AgentsReadCall, type ReportSelection, type AgentsReadInput, type AgentsReadResult, type ThreadSpend, type FrontDoorChild, LEGACY_SHIVER_SCOPE } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { ruleWords, decisionOn, decisionWords, waitingStateWords, waitingWords, type ChildRole, reportPhase, reportWord, FIN_WORD, type AgentCaller, type AgentRefused, type ChildState, queuedWords, type Report, type ThreadParent, closedFinished } from "../contracts/agents.js"
import { CHILD_GROUPS, childGroup, childLine, rollup } from "../contracts/children.js"
import type { BillingRoute, HarnessStanding } from "../contracts/account-usage.js"
import { conversationBuckets, harnessRow, spendByRole, spendOf, statusAnswer, threadSpendOf, type SpendBucket, type StatusFinFacts, type TreeThreadSpend } from "./agent-status.js"
import { finTuningLine } from "../contracts/fin-tuning.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import { threadHandle } from "../contracts/thread-handles.js"
import type { PendingActionThreads, ThreadStore } from "../threads/index.js"
import { type AgentRuns, lastStep } from "./agent-runs.js"
import { foldList, foldShiver } from "./agent-list-fold.js"
import type { FinChanges, ChangeFacts } from "./fin-changes.js"
import { readWithArtifacts, reportedArtifacts } from "./report-artifacts.js"
import { selectReports } from "./select-reports.js"
import { finTranscript } from "./fin-transcript.js"
import { firstParagraph, summaryInWake } from "./agent-wakes.js"
import { noteLine } from "./agent-tool-compact.js"
import type { ApexMessages } from "./apex-messages.js"
import { placeName } from "./agent-places.js"
import { agoWords, placeWords, type AccountApex } from "./apex-mail.js"
import { PollAnswers, type PollReading, turnOf } from "../base/poll-answers.js"
import { AFTER_LIST, AFTER_READ, FINS_WAKE, unchangedNext } from "../contracts/poll-words.js"
import { apexDescription, descriptionParts } from "../contracts/apexes.js"
import type { AgentsDeps, OtherApexRef } from "./agent-deps.js"
import { type Apex, parseQueued, placeOf } from "./queued-starts.js"
import { finReceipt } from "./fin-receipts.js"
import { settingsIn } from "./fin-requests.js"
import { unknownFin } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import { lastRequest, type FinSnapshot, type FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { FinCallers } from "./fin-callers.js"
import type { FinNotes } from "./fin-notes.js"
import type { ThreadReach } from "./thread-reach.js"
import type { FinRoom } from "./fin-room.js"
import type { StartQueue } from "./start-queue.js"
import { type PlacedFins, placedTargets } from "./placed-fins.js"
import type { AwayStops } from "./away-stops.js"
import type { FinQuestions } from "./fin-questions.js"
import type { FinOwed } from "./fin-owed.js"
import type { FrontDoor } from "./front-door.js"

/** Entries `agents_read` reads of a transcript, whose calls it folds (`finTranscript`), and the characters it returns at most. */
const READ_ENTRIES = 120

const READ_CHARS = 8_000
// Fit all 16,000 summary characters with room for the heading, a question and evidence.
const REPORT_CHARS = 24_000

/** A cloud Fin last known working whose machine a passive look found asleep, as `agents_list` and `agents_status` say it. */
const CLOUD_FIN_ASLEEP = "Its cloud machine is asleep, so it runs no turn now. It was last known working, and it's asked how it stands once its machine is heard awake. A message wakes it."

/** A listed Fin waiting on its Apex: a question or action open, blocked, or ended with a decision. */
function needsApex(strip: AgentStrip): boolean {
  const { state } = strip
  return Boolean(strip.pendingQuestions || strip.pendingActions || strip.custodyActions || strip.owes) || state.kind === "blocked" || (state.kind === "ended" && state.decision !== undefined)
}

/** What a listed Fin's change mark reads of its row (`FinChanges`). */
function stripChange(strip: AgentStrip): ChangeFacts {
  return { state: strip.state, unconfirmed: strip.unconfirmed, report: strip.report, ...(strip.openPRs && { pulls: strip.openPRs }), questions: strip.pendingQuestions ?? 0, actions: strip.pendingActions ?? 0, owes: strip.owes ?? 0 }
}

function finTopic(edge: ThreadParent): string {
  return noteLine(edge.asked.brief.objective, 160)
}

/** Match only what a sibling can see, before reading state and reports for a row. */
function matchesMate(edge: ThreadParent, query: string): boolean {
  if (!query) return true
  const name = edge.name.toLowerCase()
  if (query.startsWith("fin:")) return name === query.slice(4)
  return name.includes(query) || finTopic(edge).toLowerCase().includes(query)
}

/** A Fin as another Fin of its Apex reads it: the person's words to it directly stay its own. */
function shiverMate(fin: FrontDoorChild): ShiverMate {
  return { name: fin.name, harness: fin.harness, state: fin.state, topic: fin.topic, ...(fin.branch && { branch: fin.branch }), ...(fin.report && { report: fin.report }), ...(fin.idleFor !== undefined && { idleFor: fin.idleFor }), ...(fin.openPRs && { openPRs: fin.openPRs }) }
}

/**
 * What an Apex handles as its peers read it: its description's first line, and the lines that say what it covers and
 * what it doesn't, each as written; anything else it says goes with the line, so nothing the person wrote is lost.
 */
function peerLines(description: string | undefined): Pick<OtherApex, "line" | "covers" | "not"> {
  const parts = descriptionParts(description)
  if (!parts) return {}
  const rest = (parts.more ?? "").split("\n").map((line) => line.trim()).filter(Boolean)
  const after = (label: RegExp) => rest.filter((line) => label.test(line)).map((line) => line.replace(label, "").trim()).join(" ")
  const covers = after(/^covers:\s*/i)
  const not = after(/^not:\s*/i)
  const said = rest.filter((line) => !/^(covers|not):/i.test(line)).join(" ")
  return { line: said ? `${parts.line} ${said}` : parts.line, ...(covers && { covers }), ...(not && { not }) }
}

/** What `FinViews` is built on. */
interface FinViewsParts {
  pullNext(action: ReportAction, to: string): string | undefined
  deps: Pick<AgentsDeps, "catalog" | "cloudFins" | "cloudLimits" | "harnessLabel" | "history" | "live" | "polls" | "price" | "readAccountApexes" | "standing">
  store: () => ThreadStore | undefined
  now: () => number
  stopped: () => boolean
  runs: AgentRuns
  messages: ApexMessages
  changes: FinChanges
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  notes: FinNotes
  reach: ThreadReach
  room: FinRoom
  queue: StartQueue
  placed: PlacedFins
  awayStops: AwayStops
  questions: FinQuestions
  owed: FinOwed
  door: FrontDoor
}

/** What `agents_list`, `agents_status` and `agents_read` answer, and the spend and strips they're built from. Nothing here changes a Fin. */
export class FinViews {
  private readonly pullNext: FinViewsParts["pullNext"]
  private readonly deps: FinViewsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly stopped: () => boolean
  private readonly runs: AgentRuns
  private readonly messages: ApexMessages
  private readonly changes: FinChanges
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly notes: FinNotes
  private readonly reach: ThreadReach
  private readonly room: FinRoom
  private readonly queue: StartQueue
  private readonly placed: PlacedFins
  private readonly awayStops: AwayStops
  private readonly questions: FinQuestions
  private readonly owed: FinOwed
  private readonly door: FrontDoor
  /** Which reads repeat what the caller already read, unchanged (`PollAnswers`). */
  private readonly polls: PollAnswers

  constructor(parts: FinViewsParts) {
    this.pullNext = parts.pullNext
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.stopped = parts.stopped
    this.runs = parts.runs
    this.messages = parts.messages
    this.changes = parts.changes
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.notes = parts.notes
    this.reach = parts.reach
    this.room = parts.room
    this.queue = parts.queue
    this.placed = parts.placed
    this.awayStops = parts.awayStops
    this.questions = parts.questions
    this.owed = parts.owed
    this.door = parts.door
    this.polls = this.deps.polls ?? new PollAnswers()
  }

  async list(caller: AgentCaller, input: AgentsListInput): Promise<AgentsListResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    if (input.scope === "threads") return this.reach.threadsMatching(apex, input.query)
    if (input.scope === "shiver" || input.scope === LEGACY_SHIVER_SCOPE) return this.shiverOf(apex, input)
    if (input.scope === "apexes") {
      await this.deps.readAccountApexes?.()
      return this.apexesOf(apex)
    }
    const store = this.store()!
    const strips: AgentStrip[] = []
    // Fins the fold drops whatever the budget (`unlisted`): counted from what's held, their rows never built.
    const dropped: { child: string; facts: ChangeFacts }[] = []
    const actions = store.pendingActionThreads()
    // A wait that starts while listPlaced yields belongs to the next delta, so capture it with its row.
    const awaitingByChild = new Map<string, string>()
    const began = this.now()
    const visit = (parent: string, under?: string) => {
      for (const edge of store.edges().children(parent)) {
        if (apex.away && !this.callers.visibleToParent(apex, edge)) continue
        const current = this.states.snapshot(edge)
        const facts = input.scope === "all" || input.ended ? undefined : this.unlisted(edge, current, began, actions)
        if (facts) dropped.push({ child: edge.child, facts })
        else {
          strips.push(this.strip(edge, current, actions, under))
          if (current.state.kind === "working" && current.reading.awaiting) awaitingByChild.set(edge.child, current.reading.awaiting)
        }
        if (input.scope === "tree") visit(edge.child, edge.name)
      }
      for (const { placeholder, queued } of this.queue.heldFor(parent))
        strips.push({
          child: placeholder.child,
          name: placeholder.name,
          ...(under && { under }),
          harness: placeholder.asked.harness ?? this.index.harnessOf(placeholder),
          origin: placeholder.origin,
          state: { kind: "queued", ...queued },
          startedAt: placeholder.createdAt,
        })
    }
    visit(apex.thread)
    // For an Apex on another device, each strip is this host's newest word on its Fin: an older notice changes nothing after it.
    if (apex.away) {
      const said = this.placed.saidNow()
      for (const strip of strips) if (!strip.under) strip.said = said
    }
    await this.listPlaced(apex, input, strips)
    const counts = this.room.treeCounts(this.index.rootOf(apex.thread))
    const tree = this.room.treeAnswer(counts)
    // Each Fin's change mark, read at one tick of this host's clock: `mark` is this list's, so what changed after it
    // shows next time. A mark this host can't read (another host's, an earlier life's, one ahead) lists them all.
    const now = this.now()
    const tick = this.changes.tick(now)
    for (const strip of strips) {
      const awaiting = awaitingByChild.get(strip.child)
      strip.changedAt = this.changes.at(strip.child, { ...stripChange(strip), ...(awaiting && { awaiting }) }, tick)
      // A device comparing this row needs its exact report too. Keep ordinary full lists small.
      if (!apex.away && input.since === undefined && strip.report) delete strip.report.id
    }
    const since = this.changes.since(input.since)
    // What needs its Apex is listed whatever changed: a question, an action, a decision, a block (`needsApex`).
    const changed = since === undefined ? strips : strips.filter((strip) => strip.changedAt! > since || needsApex(strip))
    // A dropped Fin keeps its mark as its row would have: unchanged since the mark, it's counted there, else as folded.
    const folded = dropped.filter(({ child, facts }) => {
      const at = this.changes.at(child, facts, tick)
      return since === undefined || at > since || (facts.owes ?? 0) > 0
    }).length
    const unchanged = strips.length - changed.length + dropped.length - folded
    const marked = { tree, mark: this.changes.mark(tick), ...(since !== undefined && { unchanged }) }
    const listed: AgentsListed = input.scope === "all" || input.ended ? { children: changed, ...marked } : { ...foldList(changed, now, undefined, folded), ...marked }
    return this.polled(apex, listed, input, strips, now)
  }

  /**
   * A list's `next` while its Fins are at work and none waits on the caller: their reports wake it. Read again with
   * nothing changed, it says so (`PollAnswers`); the time after, it's only that.
   */
  private polled(apex: Apex, listed: AgentsListed, input: AgentsListInput, strips: readonly AgentStrip[], now: number): AgentsListed {
    const working = strips.filter((strip) => !strip.under && (strip.state.kind === "working" || strip.state.kind === "starting" || strip.state.kind === "queued")).map((strip) => strip.name)
    if (!working.length || strips.some(strip => strip.unconfirmed || needsApex(strip))) return listed
    // A retry after a lost delta still needs every row since the caller’s mark.
    if (input.since !== undefined && listed.children.length) return { ...listed, next: AFTER_LIST }
    const facts = JSON.stringify([listed.tree, listed.folded ?? null, listed.unchanged ?? null, listed.children.map((strip) => [strip.child, strip.changedAt ?? null, strip.state.kind])])
    const reading = this.pollReading(apex, `agents_list ${input.scope ?? "children"} ${input.ended === true} ${input.since !== undefined}`, facts, now)
    if (reading.since === undefined) return { ...listed, next: AFTER_LIST }
    const next = unchangedNext("agents_list", reading.since, working, FINS_WAKE)
    hostLog("agents", "poll answered unchanged", { conversation: apex.conversation, tool: "agents_list", repeats: reading.repeats, since: reading.since })
    // The time after, every Fin is counted unchanged and none listed again.
    return reading.repeats >= 2 ? { children: [], tree: listed.tree, ...(listed.mark && { mark: listed.mark }), unchanged: strips.length, unchangedSince: reading.since, next } : { ...listed, next }
  }

  /** How a read stands against the caller's last read of the same call, in the caller's current turn. */
  pollReading(apex: Apex, call: string, facts: string, now: number): PollReading {
    const conversation = apex.away ? undefined : apex.conversation
    const requests = conversation ? (this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests : undefined
    return this.polls.read(conversation, call, facts, turnOf(requests), now)
  }

  /**
   * The Apex's Fins placed elsewhere, as their devices say they stand: each place is asked once, its strips take the
   * place of what this device reads from their notices, and its Fins' own Fins join a `tree`. A place that can't be
   * asked leaves this device's reading, which says where the Fin is.
   */
  private async listPlaced(apex: Apex, input: AgentsListInput, strips: AgentStrip[]): Promise<void> {
    const targets = placedTargets(this.store()!.edges().children(apex.thread))
    await Promise.all(targets.map(async (edge) => {
      const where = placeOf(edge.asked.place)
      const listed = await this.placed.listAway(apex, edge, { ...(input.scope === "tree" && { scope: "tree" as const }) })
      if ("unconfirmed" in listed) {
        const held = strips.find(strip => strip.child === edge.child)
        if (!held || (edge.placed?.target.kind !== "cloud" && !edge.placed?.moving)) return
        const stop = this.awayStops.unansweredStop(edge)
        const asleep = !stop && listed.asleep && held.state.kind === "working"
        held.unconfirmed = stop ?? (asleep ? CLOUD_FIN_ASLEEP : listed.unconfirmed)
        if (asleep) held.asleep = true
        return
      }
      for (const strip of listed.children) {
        const at = strips.findIndex((mine) => mine.child === strip.child)
        if (at >= 0) strips[at] = { ...strip, place: where }
        else if (strip.under) strips.push({ ...strip, place: where })
      }
    }))
  }

  /**
   * `agents_status`: the Apex's work in one read (`AgentsStatus`), from what this host holds: each Fin's state and row as
   * the list reads them, the Shiver's spend from the conversations in memory (and a harness's own totals for one that
   * isn't), and each harness's account as its last reading left it (`AgentsDeps.standing`). No journal is read in, no
   * transcript read and no provider asked: a conversation memory doesn't hold is counted in `spend.unread`.
   */
  async status(caller: AgentCaller, input: AgentsStatusInput): Promise<AgentsStatusResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    const store = this.store()!
    const now = this.now()
    const live = this.deps.live
    const fins: StatusFinFacts[] = []
    const cloud = this.deps.cloudFins ? this.deps.cloudLimits?.() : undefined
    for (const edge of store.edges().children(apex.thread)) {
      const { state, reading } = this.states.snapshot(edge)
      const latest = this.states.latestOf(edge.child)
      const pulls = this.index.openPRsOf(edge)
      const harness = reading.harness ?? this.index.harnessOf(edge)
      const limit = state.kind === "working" ? this.room.limitWaitOf(reading.conversation, harness, now) : undefined
      const runsOn = reading.runsOn ? finTuningLine(reading.runsOn) : reading.model ?? edge.asked.model
      // Two cached readings disagree. Neither identifies a turn that ended, so keep its budget slot.
      const missed = this.placed.unconfirmedCloud.get(edge.child)
      const cloudWorking = edge.placed?.target.kind === "cloud" && state.kind === "working" ? edge.placed : undefined
      const stop = cloudWorking ? this.awayStops.unansweredStop(edge) : undefined
      // A passive look found its machine asleep: it runs no turn while it sleeps, and is asked again once it wakes.
      const asleep = cloudWorking && !stop && missed?.asleep && missed.epoch === (cloudWorking.epoch ?? 1)
      const unconfirmed = cloudWorking && !asleep && (
        stop ?? (missed?.epoch === (cloudWorking.epoch ?? 1) ? missed.why :
        cloudWorking.unconfirmedAt === (cloudWorking.epoch ?? 1) ? "The last check could not confirm this Fin. List it again to check its owner without waking it." :
        !cloud?.unavailable && cloud?.running === 0 ? "The account last reported no running machines." : undefined)
      )
      const recovery = state.kind === "ended" && state.outcome === "failed" && reading.conversation
        ? this.states.accountRecovery(edge, reading.conversation) : undefined
      fins.push({
        ...(recovery && { recovery }),
        ...(unconfirmed && { unconfirmed: `Last known working. ${unconfirmed}` }),
        ...(asleep && { asleep: CLOUD_FIN_ASLEEP }),
        name: edge.name,
        state,
        harness,
        ...(runsOn && { runsOn }),
        ...(edge.placed && edge.asked.place && { where: edge.asked.place }),
        startedAt: edge.createdAt,
        ...(reading.awaiting && { awaiting: reading.step }),
        ...(state.kind === "working" && reading.quiet && { quietSince: reading.quiet.since }),
        ...(latest && { report: { status: latest.status, ...(latest.unfinished && { unfinished: true as const }), line: latest.unfinished ? latest.summary.split("\n", 1)[0] : reportPhase(latest) ?? latest.summary.split("\n", 1)[0], at: latest.at } }),
        ...(pulls.length && { prs: pulls }),
        ...(limit && { limit }),
      })
    }
    for (const { placeholder, queued } of this.queue.heldFor(apex.thread))
      fins.push({ name: placeholder.name, state: { kind: "queued", ...queued }, harness: placeholder.asked.harness ?? this.index.harnessOf(placeholder), ...(placeholder.asked.model && { runsOn: placeholder.asked.model }), startedAt: placeholder.createdAt })

    // What the Shiver spent: the Apex's Thread and every Thread under it, each by the conversations it ran here.
    const threads: { thread: string; role: ChildRole | "apex"; placed: boolean; name?: string }[] = [{ thread: apex.thread, role: "apex", placed: false }]
    const visit = (parent: string, depth: number) => {
      if (depth > 64) return
      for (const edge of store.edges().children(parent)) {
        threads.push({ thread: edge.child, role: edge.role, placed: Boolean(edge.placed), ...(parent === apex.thread && { name: edge.name }) })
        visit(edge.child, depth + 1)
      }
    }
    visit(apex.thread, 0)
    const standing = this.standings()
    const held = await this.heldSpend(threads, standing, now)
    // Keep the first match even if a queued placeholder repeats a name.
    const firstByName = new Map<string, StatusFinFacts>()
    for (const fin of fins) if (!firstByName.has(fin.name)) firstByName.set(fin.name, fin)
    const spent: SpendBucket[][] = []
    const roleBuckets: { role: ChildRole | "apex"; buckets: SpendBucket[] }[] = []
    let unread = 0
    let counted = 0
    for (const [index, each] of threads.entries()) {
      const { conversations: buckets, whole } = held[index]
      if (whole) counted += 1
      else unread += 1
      spent.push(...buckets)
      const total = buckets.flat()
      if (!total.length) continue
      roleBuckets.push({ role: each.role, buckets: total })
      const fin = each.name === undefined ? undefined : firstByName.get(each.name)
      if (fin) fin.spent = { usd: total.reduce((sum, bucket) => sum + bucket.usd, 0), tokens: total.reduce((sum, bucket) => sum + bucket.tokens, 0) }
    }

    // Each harness the Apex and its Fins run on, with how much its account has left.
    const apexHarness = apex.conversation ? live.session(apex.conversation)?.harness : undefined
    const used = new Map<string, number>()
    if (apexHarness) used.set(apexHarness, 0)
    for (const fin of fins) {
      if (fin.where || fin.harness === "unknown") continue
      // At work: running here, not waiting out its limit's reset.
      const working = (fin.state.kind === "working" || fin.state.kind === "starting") && !fin.limit ? 1 : 0
      used.set(fin.harness, (used.get(fin.harness) ?? 0) + working)
    }
    const harnesses = await Promise.all([...used].map(async ([harness, working]) => harnessRow(harness, await standing(harness), working, now)))

    const root = this.index.rootOf(apex.thread)
    const tree = this.room.treeCounts(root)
    const waiting = this.room.treeWaiting(root)
    const machines = cloud && !cloud.unavailable && cloud.atOnce !== undefined && cloud.running !== undefined ? { running: cloud.running, of: cloud.atOnce } : undefined
    // Which of its harnesses a cloud Fin can run on, from their declarations: what it reads before naming place: cloud.
    const cloudStanding = this.room.cloudStanding()
    const atWork = fins.some((fin) => fin.state.kind === "working" || fin.state.kind === "starting" || fin.state.kind === "queued")
    // What its Apex must answer: reading on is then what it should do, not ending its turn.
    const asks = fins.some((fin) => (fin.state.kind === "blocked" && fin.state.on !== "person") || (fin.state.kind === "ended" && fin.state.decision?.on === "lead"))
    // Count each report once, even when its source and its custodian are both in the list. A custodian can
    // read only its own assignments, never the source conversation through this link.
    const actions = apex.away ? undefined : store.reportActionInbox(apex.thread)
    const oldest = actions?.items[0]
    return statusAnswer({
      fins,
      ...(actions && oldest && { actions: {
        total: actions.total,
        oldest: {
          report: oldest.report,
          owner: oldest.owner,
          version: oldest.version,
          agents_read: oldest.parent === apex.thread ? { child: oldest.child, report: oldest.report } : { child: apex.thread, view: "actions" },
        },
      } }),
      room: { tree: { running: tree.running, ...(waiting && { waiting }) }, here: this.room.deviceRoom(root), ...(machines && { machines }), ...(cloudStanding && { cloud: cloudStanding }) },
      spend: { models: spendOf(spent), byRole: spendByRole(roleBuckets), threads: counted, unread },
      harnesses,
      ...(apex.conversation && !apex.away && { context: this.door.contextOf(apex.conversation) }),
      ...(atWork && !asks && !oldest && !fins.some(fin => fin.unconfirmed) && { next: AFTER_LIST }),
    }, input.detail === true, now)
  }

  /**
   * What the Thread of `conversation` and every Fin under it spent, for the composer meter's popover: what `agents_status`
   * sums for a Shiver, from what memory holds. Null for a Thread with no Fins, whose popover says its own spend alone.
   */
  async threadSpend(conversation: string): Promise<ThreadSpend | null> {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread || !store.edges().children(thread).length) return null
    const threads: (Pick<TreeThreadSpend, "fin" | "under"> & { thread: string; placed: boolean })[] = [{ thread, placed: false }]
    const seen = new Set<string>([thread])
    const visit = (parent: string, fin: TreeThreadSpend["fin"], depth: number) => {
      if (depth > 64) return
      for (const edge of store.edges().children(parent)) {
        if (seen.has(edge.child)) continue
        seen.add(edge.child)
        const own = fin ?? { thread: edge.child, name: edge.name }
        threads.push({ thread: edge.child, placed: Boolean(edge.placed), fin: own, ...(fin && { under: true }) })
        visit(edge.child, own, depth + 1)
      }
    }
    visit(thread, undefined, 0)
    const held = await this.heldSpend(threads, this.standings(), this.now())
    return threadSpendOf(threads.map((each, index) => ({ ...(each.fin && { fin: each.fin }), ...(each.under && { under: true }), buckets: held[index].conversations.flat(), whole: held[index].whole })))
  }

  /** Each harness's account as memory holds it (`AgentsDeps.standing`), read once for each account a caller asks of. */
  private standings(): (harness: string, account?: string) => Promise<HarnessStanding> {
    const standings = new Map<string, Promise<HarnessStanding>>()
    return (harness, account) => {
      const key = `${harness}\u0000${account ?? ""}`
      let found = standings.get(key)
      if (!found) {
        found = this.deps.standing?.(harness, account).catch((): HarnessStanding => ({ route: "unknown" })) ?? Promise.resolve({ route: "unknown" as const })
        standings.set(key, found)
      }
      return found
    }
  }

  /**
   * What each Thread spent here, by the conversations it ran, from what memory holds (`conversationBuckets`): never a
   * journal read in for it. `whole` is false for one placed on another device, with no conversation yet, or with one
   * memory holds no spend of.
   */
  private async heldSpend(threads: readonly { thread: string; placed: boolean }[], standing: (harness: string, account?: string) => Promise<HarnessStanding>, now: number): Promise<{ conversations: SpendBucket[][]; whole: boolean }[]> {
    const live = this.deps.live
    const sessions = this.store()!.threadConversations(threads.filter(each => !each.placed).map(each => each.thread))
    const conversations = threads.map(each => each.placed ? [] : sessions.get(each.thread)?.flat() ?? [])
    const routes = new Map<string, BillingRoute>()
    for (const owned of conversations)
      for (const conversation of owned) {
        const harness = live.session(conversation)?.harness
        if (!harness) continue
        const pinned = live.pinnedAccount(conversation, harness)
        routes.set(`${conversation}\u0000${harness}`, (await standing(harness, pinned)).route)
      }
    const routeIn = (conversation: string) => (harness: string) => routes.get(`${conversation}\u0000${harness}`) ?? "unknown"
    return threads.map((each, index) => {
      if (each.placed) return { conversations: [], whole: false }
      const buckets = conversations[index].map((conversation) => {
        const held = live.held(conversation)
        return conversationBuckets(held, live.session(conversation), routeIn(conversation), this.deps.price, now, held && settingsIn(held)?.model)
      })
      return { conversations: buckets.flatMap((bucket) => (bucket ? [bucket] : [])), whole: buckets.length > 0 && buckets.every((bucket) => bucket !== undefined) }
    })
  }

  selectReports(caller: AgentCaller, input: AgentsReadCall): ReportSelection {
    if (caller.kind !== "agent") return { refused: "unsupported", why: "Select reports on the owning host." }
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    const store = this.store()!
    const version = store.version()
    const result = selectReports(input, child => this.callers.resolve(apex, child, true), store)
    // No awaits between authorization and return. A second writer can still move a Thread.
    if (this.stopped() || this.store() !== store || store.version(true) !== version)
      return { refused: "stale-owner", why: "The store changed during selection. Read again on the current owner." }
    return result
  }

  async read(caller: AgentCaller, input: AgentsReadInput): Promise<AgentsReadResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    if (input.child.startsWith("send:")) {
      if (apex.away || Object.keys(input).some(key => key !== "child"))
        return { refused: "conflict", why: "Use only child send:<Fin ID>:<request> from the sending Session." }
      const [, child, request, extra] = input.child.split(":")
      const missing = { refused: "unavailable" as const, why: "No local receipt for this Session. Delivery is unknown. Do not resend." }
      if (!child || !request || extra !== undefined) return missing
      const own = this.callers.resolve(apex, child, false)
      const edge = own ?? this.callers.siblingIn(apex, child)?.edge
      if (!edge || edge.child !== child || edge.placed) return missing
      const conversation = this.index.conversationOf(child)
      if (!conversation) return missing
      const snapshot = this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation)
      if (!snapshot) return missing
      const text = finReceipt(snapshot, apex.session, request, this.now(), own ? () => this.store()!.reportsOf(child) : undefined)
      if (!text) return missing
      // A peer gets no report, question, transcript, or details of the running step.
      return { child, name: edge.name, state: snapshot.session.status === "running" ? { kind: "working" } : { kind: "idle" }, text }
    }
    if (input.child.startsWith("start:")) {
      if (apex.away || Object.keys(input).some(key => key !== "child"))
        return { refused: "conflict", why: "Look up a start from its original Session using only child start:<clientKey>." }
      const op = `start:${apex.session}:${input.child.slice(6)}`
      const edge = this.store()!.edges().byOp(op)
      if (edge && edge.parent === apex.thread && edge.parentSession === apex.session)
        return { child: edge.child, name: edge.name, state: this.states.stateOf(edge), text: "Start recorded. Read this Fin by its Thread ID for its current report." }
      const held = this.queue.heldFor(apex.thread).find(item => item.op === op)
      if (held) return { child: held.placeholder.child, name: held.placeholder.name, state: { kind: "queued", ...held.queued }, text: "The start is queued. It has no result yet." }
      return { refused: "unavailable", why: "No receipt is available for that start in this Session. Its outcome is unknown. Check agents_list before starting more work." }
    }
    if (input.view === "actions") {
      // Agents read "actions of my Fin" here: say whose they are and where a Fin's own follow-ups are read instead.
      if (!apex.away && input.child !== apex.thread)
        return { refused: "conflict", why: `view actions pages the follow-ups handed to you, so child is your own Thread ID, ${apex.thread}, not ${input.child}. A ${FIN_WORD}'s report and the follow-ups it left you come with agents_read and its name, without view.` }
      const extra = (["report", "afterAsk", "snapshot", "offset", "limit"] as const).filter((field) => input[field] !== undefined)
      if (apex.away || extra.length)
        return { refused: "conflict", why: apex.away ? "view actions reads only the custody of a Thread on this device." : `view actions takes only child (your own Thread ID) and afterAction; leave out ${extra.join(", ")}.` }
      try {
        const actions = this.store()!.reportCustody(apex.thread, input.afterAction)
        const own = this.store()!.edges().of(apex.thread)
        return { child: apex.thread, name: own?.name ?? "self", state: own ? this.states.stateOf(own) : { kind: "idle" }, actions,
          text: actions.items.map(action => this.owed.actionLine(action)).join("\n") }
      } catch { return { refused: "conflict", why: "afterAction must name a report in your exact custody view." } }
    }
    const saved = input.view === "saved"
    if (saved && (apex.away || input.search !== undefined || input.snapshot !== undefined || input.offset !== undefined || input.limit !== undefined))
      return { refused: "conflict", why: "Saved records require the original parent Session and exact cloud Fin ID." }
    const store = this.store()!
    let edge = saved ? store.edges().of(input.child) : this.callers.resolve(apex, input.child, true)
    let evidence: string | undefined
    if (saved) {
      if (!edge || edge.parent !== apex.thread || edge.parentSession !== apex.session || edge.placed?.target.kind !== "cloud")
        return unknownFin(input.child)
      const owner = store.execution(edge.parentSession)
      evidence = await this.placed.savedEvidence(edge)
      const current = store.edges().of(input.child)
      const after = store.execution(edge.parentSession)
      if (!current || current.parent !== apex.thread || current.parentSession !== apex.session || current.op !== edge.op ||
          current.placed?.target.kind !== "cloud" || current.placed.target.thread !== edge.placed.target.thread ||
          this.stopped() || this.store() !== store || owner?.state !== "here" || after?.state !== "here" ||
          after.generation !== owner.generation) return unknownFin(input.child)
      edge = current
    }
    if (edge && input.search !== undefined) {
      const result = await this.searchFin(apex, edge, input)
      return this.stillVisible(apex, edge, store) ? result : unknownFin(input.child)
    }
    if (!edge) {
      const held = this.queue.heldNamed(apex, input.child)
      if (!held) return this.readSibling(apex, input) ?? unknownFin(input.child)
      const state: ChildState = { kind: "queued", ...held.queued }
      const requires = !apex.away && parseQueued(this.store()!.queuedSpawns().find(spawn => spawn.op === held.op))?.input.requires
      if (requires) return { child: held.placeholder.child, name: held.placeholder.name, state, requires: requires.map(need => ({ ...need })),
        text: queuedWords(state), next: "Read the named Fin for its exact report. To change a requirement, use agents_stop on the queued start, then agents_start with a fresh key." }
      return { child: held.placeholder.child, name: held.placeholder.name, state, text: `Queued, not started yet: ${queuedWords(state)}. It has nothing to read until it starts.` }
    }
    const fallback = saved || input.view === "transcript" ? READ_CHARS : REPORT_CHARS
    const limit = Math.max(200, Math.min(input.maxChars ?? fallback, 64_000))
    if (!saved && edge.placed && !edge.placed.routed && (input.report !== undefined || input.afterAsk !== undefined || input.afterAction !== undefined)) return { refused: "unsupported", why: "Exact report reads and question paging for placed Fins need verified receiver capability. Read the specific report on the Fin's owning device." }
    // A local exact read needs the original report and today's open questions. Only a cursor needs their positions.
    const direct = input.report !== undefined && (input.view === undefined || input.view === "report") &&
      input.afterAsk === undefined && input.afterAction === undefined && !apex.away && !edge.placed && !edge.remote
    const reports = direct ? [] : store.reportsOf(edge.child)
    const selected = input.report === undefined ? undefined
      : direct ? store.reportOf(edge.child, input.report) : reports.find((report) => report.id === input.report)
    // Match the default time boundary of reportsOf.
    if (input.report !== undefined && (!selected || (direct && selected.at <= 0) || input.view === "transcript")) return { refused: "conflict", why: "report must name this Fin's stored report and uses the report view." }
    const after = input.afterAsk === undefined ? -1 : reports.findIndex((report) => report.id === input.afterAsk)
    if (input.afterAsk !== undefined && after < 0) return { refused: "conflict", why: "afterAsk must name a report of this Fin." }
    let pending = this.questions.pendingReports(edge)
    if (!direct) {
      const positions = new Map(reports.map((report, index) => [report.id, index]))
      pending = pending.filter((report) => (positions.get(report.id) ?? -1) > after)
    }
    const asks = pending.slice(0, 8).map((report) => ({ id: report.id, question: report.question!.slice(0, 400), on: decisionOn(edge.asked, report), ...(report.action && { action: report.action }) }))
    if (input.afterAction !== undefined) {
      const cursor = this.store()!.reportAction(input.afterAction)
      if (!cursor || cursor.parent !== edge.parent || cursor.child !== edge.child)
        return { refused: "conflict", why: "afterAction must name an action-only report of this Fin." }
    }
    const actions = store.reportActions(edge.parent, edge.child, input.afterAction)
    const state = this.states.stateOf(edge)
    let away: string | undefined
    let unconfirmed: string | undefined
    if (saved) {
      unconfirmed = "Saved parent records only. Check outstanding decisions and any uncertain work with the person before starting anything new."
    } else if (edge.placed) {
      // Its device reads it: its transcript is there, and so is how it stands now.
      const read = await this.placed.askPlace<Exclude<AgentsReadResult, AgentRefused>>(apex, edge, "mako:agents-read", { ...input, child: edge.child }, "read")
      if (!this.stillVisible(apex, edge, store)) return unknownFin(input.child)
      if (!("refused" in read)) return read
      const missing = read.refused === "unknown-child" && edge.placed.target.kind === "cloud"
      if (read.refused !== "place-unavailable" && read.refused !== "unavailable" && !missing) return read
      if (edge.placed.target.kind === "cloud" || edge.placed.moving)
        unconfirmed = this.placed.missedStanding(edge, missing ? `The cloud owner did not recognize this Fin under its parent. Use agents_read with child ${edge.child} and view saved for the parent’s records.` : read.why).unconfirmed
      if (missing && (apex.away || !reports.length || input.view === "transcript"))
        return apex.away ? read : { ...read, why: `The owner has no parent record. Use agents_read with child ${edge.child} and view saved for the parent's own records.` }
      unconfirmed ??= read.why
      away = `${unconfirmed}\nWhat it last reported to this device:`
    }
    // Its outcome: the latest result it reported, without the progress after it or a transcript.
    const outcome = input.view === "outcome" && !selected ? [...reports].reverse().find((report) => report.status !== "progress") : undefined
    const { text: local, artifacts, report } = input.view === "transcript" && !away ? { text: await this.transcript(edge) }
      : input.view === "outcome" && !selected && !outcome ? { text: unconfirmed ? "No result has reached this device." : `No result yet. It is ${state.kind}${state.kind === "working" && state.step ? `: ${state.step}` : ""}.` }
      : this.reportText(edge, state, selected ?? outcome)
    if (input.view === "transcript" && !away && !this.stillVisible(apex, edge, store)) return unknownFin(input.child)
    const text = saved ? [
      evidence ?? "The account could not verify the saved Session.",
      ...(selected ? [local] : []),
      `Original objective\n${edge.asked.brief.objective}`,
      ...(edge.asked.brief.boundaries ?? []).map(line => `Boundary · ${line}`),
      `Stored reports · ${reports.length}. Use view saved with report and the exact ID for one report.`,
      ...reports.slice(-8).map(item => item.id),
      ...(selected ? [] : [reports.length ? local : "No report has reached this device."]),
    ].join("\n") : unconfirmed && !reports.length ? "No report has reached this device." : away ? `${away}\n${local}` : local
    const bounded = readWithArtifacts(text, unconfirmed && !reports.length ? [] : artifacts ?? [], limit, input.view === "transcript" && !away ? "end" : "start")
    if (report && !unconfirmed && !apex.away && apex.conversation && !saved) {
      const wake = lastRequest(this.deps.live.held(apex.conversation)?.requests, request => request.status === "dispatching")?.digest
      const summary = wake && summaryInWake(wake.notices, edge.child, report)
      if (summary) hostLog("agents", "wake report read", { summary, exact: input.report !== undefined, questions: asks.length, actions: actions.items.length })
    }
    const atWork = state.kind === "working" || state.kind === "starting" || state.kind === "queued"
    const followUp = selected?.followUp ? store.reportAction(selected.id) : undefined
    let next: string | undefined
    if (followUp && pendingReportAction(followUp) && !apex.away && !edge.placed && !edge.remote &&
      followUp.parent === apex.thread && followUp.child === edge.child && edge.parent === apex.thread) {
      next = this.pullNext(followUp, edge.child) ?? `After verifying this target, use ${settleCall({ to: edge.child, ...followUp })}.`
    }
    if (!unconfirmed && atWork && !asks.length && !actions.items.length && input.report === undefined && input.view !== "pulls") {
      // Its step too: a read that shows a Fin further on isn't unchanged, though it still hears its report wakes it.
      const facts = JSON.stringify([state.kind, state.kind === "working" ? state.phase ?? state.step ?? null : null, reports.at(-1)?.id ?? null])
      const reading = this.pollReading(apex, `agents_read ${edge.child} ${input.view ?? "report"}`, facts, this.now())
      next = reading.since !== undefined ? unchangedNext(`agents_read of fin:${edge.name}`, reading.since, [edge.name], "Its report wakes you; end your turn.") : AFTER_READ
      if (reading.since !== undefined) {
        hostLog("agents", "poll answered unchanged", { conversation: apex.conversation, tool: "agents_read", child: edge.child, repeats: reading.repeats, since: reading.since })
        if (reading.repeats >= 2) return { child: edge.child, name: edge.name, state, text: next, unchangedSince: reading.since, next }
      }
    }
    return {
      child: edge.child,
      name: edge.name,
      state,
      ...(unconfirmed && { unconfirmed }),
      ...((actions.items.length || input.afterAction !== undefined) && { actions }),
      ...(followUp && { followUp }),
      ...(asks.length && { pending: { asks, ...(pending.length > asks.length && { more: pending.length - asks.length, next: asks.at(-1)!.id }) } }),
      text: bounded.text,
      ...(report && { ...(input.report === undefined && { report }), complete: !bounded.truncated && !away && !saved }),
      ...(bounded.truncated && { truncated: true as const }),
      ...(next && { next }),
      ...(input.view === "transcript" && !unconfirmed && { whole: `That's the last ${READ_ENTRIES} entries of its newest session at most. thread_read with thread: "${edge.child}" reads every turn of every harness it ran on, thread_search finds words in them, and export: true writes it to a file.` }),
    }
  }

  /** An owner or history reply can arrive after a move or a loss of access. */
  private stillVisible(apex: Apex, edge: ThreadParent, store: ThreadStore): boolean {
    if (this.stopped() || this.store() !== store) return false
    if (!apex.away) {
      const session = SessionIdSchema.safeParse(apex.session).data
      if (!session || store.sessionPlacement(session)?.thread !== apex.thread || store.execution(session)?.state !== "here") return false
    }
    const current = this.callers.resolve(apex, edge.child, true)
    return current?.op === edge.op && current.child === edge.child && current.parentSession === edge.parentSession &&
      JSON.stringify(current.placed?.target) === JSON.stringify(edge.placed?.target)
  }

  /**
   * What another Fin of the same lead last reported, for a Fin whose work rests on it: its result and what it made,
   * never its transcript, its questions or its follow-ups, which are its lead's.
   */
  private readSibling(apex: Apex, input: AgentsReadInput): AgentsReadResult | undefined {
    const mate = this.callers.siblingIn(apex, input.child)?.edge
    if (!mate) return undefined
    if (input.view === "transcript" || input.search !== undefined || input.report !== undefined || input.afterAsk !== undefined || input.afterAction !== undefined)
      return { refused: "access", why: `fin:${mate.name} is another ${FIN_WORD} of your lead: you read its last result (agents_read with child alone). thread_search with thread "fin:${mate.name}" searches the rest.` }
    const report = this.notes.resultOf(mate.child)
    const state = this.states.stateOf(mate)
    const text = report ? [report.summary, ...reportedArtifacts(report.artifacts ?? [])].join("\n") : `No result yet. It is ${state.kind}.`
    const limit = Math.max(200, Math.min(input.maxChars ?? REPORT_CHARS, 64_000))
    return { child: mate.child, name: mate.name, state, text: text.slice(0, limit), complete: text.length <= limit, ...(text.length > limit && { truncated: true as const }) }
  }

  /**
   * `agents_read`'s `search`: words found in one Fin's whole history, every Session and harness it ran on, through
   * `thread_search` of its Thread as its Apex would ask it, a page of hits at a time. A placed Fin's history is
   * on its own device, where `thread_search` reads it.
   */
  private async searchFin(apex: Apex, edge: ThreadParent, input: AgentsReadInput): Promise<AgentsReadResult> {
    const query = input.search?.trim()
    if (!query) return { refused: "conflict", why: "search needs words to find." }
    if (input.view !== undefined || input.report !== undefined || input.afterAsk !== undefined || input.afterAction !== undefined || input.snapshot !== undefined)
      return { refused: "conflict", why: "search reads only the Fin's history: leave out view, report, afterAsk, afterAction and snapshot; offset pages on." }
    if (edge.placed) return { refused: "unsupported", why: `${edge.name}'s history is on ${placeName(edge.placed.target)}: thread_search there searches it.` }
    const history = this.deps.history?.()
    if (!history || !apex.conversation) return { refused: "unavailable", why: "This host can't search a Fin's history: thread_search isn't open here." }
    let text: string
    try {
      text = await history.answer(apex.conversation, { action: "search", thread: edge.child, query: query.slice(0, 400), ...(input.offset !== undefined && { offset: input.offset }) })
    } catch (error) {
      return { refused: "unavailable", why: errorMessage({ error }) }
    }
    const limit = Math.max(200, Math.min(input.maxChars ?? READ_CHARS, 64_000))
    const truncated = text.length > limit
    return { child: edge.child, name: edge.name, state: this.states.stateOf(edge), text: truncated ? text.slice(0, limit) : text, ...(truncated && { truncated: true as const }) }
  }

  /**
   * A Fin `foldList` drops whatever the budget, as its row's change mark would read it; undefined for one that's
   * listed. One closed as finished (`closeFinished`: ended six hours and more, nothing open), and one that ended over
   * `LIST_ENDED_FOR_MS` ago with nothing open: no question, no decision, no action it reported or holds, no wait. Read
   * from what the engine holds, so a tree's old Fins cost a list no row each. `scope: all` asks this of none.
   */
  private unlisted(edge: ThreadParent, { state, reading }: FinSnapshot, now: number, actions: PendingActionThreads): ChangeFacts | undefined {
    // A Fin placed elsewhere is listed by its device's word, which takes this row's place (`listPlaced`).
    if (edge.placed) return undefined
    if (state.kind !== "ended" || state.decision || waitingWords(state.waitingOn)) return undefined
    if (actions.has(edge.child) || this.questions.pendingReports(edge).length) return undefined
    const latest = this.states.latestOf(edge.child)
    if (!closedFinished(edge)) {
      const idle = this.states.idleOf(edge, state, reading)
      // The later of when it went quiet and its last report, as the fold reads a row (`lastMoved`): a report since wakes it.
      const quiet = idle === undefined ? undefined : now - idle * 1000
      const moved = quiet === undefined ? latest?.at ?? edge.createdAt : Math.max(quiet, latest?.at ?? quiet)
      if (now - moved <= LIST_ENDED_FOR_MS) return undefined
    }
    const pulls = this.index.openPRsOf(edge)
    return { state, ...(latest && { report: { id: latest.id, status: latest.status, at: latest.at } }), ...(pulls.length && { pulls }), questions: 0, actions: 0, owes: this.owed.owesApex(edge) }
  }

  private strip(edge: ThreadParent, { state, reading }: FinSnapshot, actions: PendingActionThreads, under?: string): AgentStrip {
    const latest = this.states.latestOf(edge.child)
    const waiting = state.kind === "idle" && state.waitingOn?.length
      ? waitingStateWords(state.waitingOn, state.since, this.now())
      : (state.kind === "blocked" || state.kind === "ended") && waitingWords(state.waitingOn)
    const idle = this.states.idleOf(edge, state, reading)
    const pulls = this.index.openPRsOf(edge)
    const pendingQuestions = this.questions.pendingReports(edge).length
    const counts = actions.get(edge.child)
    const pendingActions = counts?.reported.get(edge.parent)
    const custodyActions = counts?.custody
    const owes = this.owed.owesApex(edge)
    return {
      child: edge.child,
      name: edge.name,
      ...(under && { under }),
      harness: reading.harness ?? this.index.harnessOf(edge),
      ...((reading.model ?? edge.asked.model) && { model: reading.model ?? edge.asked.model }),
      ...(reading.runsOn && { runsOn: finTuningLine(reading.runsOn) }),
      ...(edge.tuned?.rule && { rule: ruleWords(edge.tuned.rule) }),
      ...(edge.tuned?.rerouted?.line && { moved: edge.tuned.rerouted.line }),
      origin: edge.origin,
      state,
      ...(reading.title && { title: reading.title }),
      ...(reading.toolUses && { toolUses: reading.toolUses }),
      ...(latest && { report: { id: latest.id, status: latest.status, ...(latest.unfinished && { unfinished: true as const }), line: latest.unfinished ? latest.summary.split("\n", 1)[0].slice(0, 400) : reportPhase(latest) ?? latest.status, at: latest.at } }),
      ...(pendingQuestions && { pendingQuestions }),
      ...(pendingActions && { pendingActions }),
      ...(custodyActions && { custodyActions }),
      ...(owes && { owes }),
      ...(waiting && { waiting }),
      ...(idle !== undefined && { idleFor: idle }),
      ...(pulls.length && { openPRs: pulls }),
      ...(edge.placed && edge.asked.place && { place: edge.asked.place }),
      startedAt: edge.createdAt,
    }
  }

  private reportText(edge: ThreadParent, state: ChildState, selected?: Report) {
    const latest = selected ?? this.states.latestOf(edge.child)
    if (!latest) return { text: `${this.index.latest.has(edge.child) ? "No current report" : "No report yet"}. It is ${state.kind}${state.kind === "working" && state.step ? `: ${state.step}` : ""}.` }
    const implicit = latest.status === "progress" ? " (its turn armed a wait)" : " (its turn ended without a report; this is its last reply)"
    const showState = state.kind !== "ended" && (latest.status === "done" || latest.status === "failed")
    const heading = showState ? `Currently ${state.kind}.\n` : ""
    const lines = [`${heading}${reportWord(latest)}${latest.implicit ? implicit : ""}:`, latest.summary]
    if (latest.question) lines.push(`Question: ${latest.question}`)
    if (latest.options?.length) lines.push(`Options: ${latest.options.map((option) => `${option.label}${option.detail ? ` (${option.detail})` : ""}`).join(" · ")}`)
    const waiting = waitingWords(latest.waitingOn)
    if (waiting) lines.push(waiting)
    // Reserve the hashes until we know how much of the report the caller can see.
    const artifacts = latest.artifacts?.some(item => item.sha256) ? latest.artifacts : undefined
    if (!artifacts) lines.push(...reportedArtifacts(latest.artifacts ?? []))
    return { text: lines.join("\n"), artifacts, report: latest.id }
  }

  private async transcript(edge: ThreadParent): Promise<string> {
    const reading = this.states.childReading(edge)
    const entries = reading.source === "followed"
      ? await this.runs.tail(edge.child, READ_ENTRIES)
      : reading.path ? (await this.deps.catalog.page(reading.path, undefined, READ_ENTRIES).catch(() => null))?.entries ?? [] : []
    if (!entries.length) return "Its transcript has nothing this device can read yet."
    return finTranscript(entries, reading.harness ?? this.index.harnessOf(edge)) || "Its transcript has nothing said yet."
  }

  /** A Fin's Apex as it stands, and the other open Fins it started, as its front-door note names them: no transcript is read. */
  private shiverOf(fin: Apex, { ended, query }: AgentsListInput): AgentsShiver | AgentRefused {
    const store = this.store()!
    const edge = store.edges().of(fin.thread)
    if (!edge) return { refused: "no-parent", why: `This Thread has no lead: scope shiver is for a ${FIN_WORD}. Leave scope out for this Thread's own ${FIN_WORD}s.` }
    this.index.sync()
    const conversation = this.index.frontOf(edge.parent, edge.parentSession)
    const session = conversation ? this.deps.live.session(conversation) : undefined
    const ready = conversation ? this.states.ready(conversation) : "gone"
    const working = ready === "steer" || ready === "queue"
    const held = working && conversation ? this.deps.live.held(conversation) : undefined
    const step = held && session ? lastStep(held.blocks.slice(-24), session.harness) : undefined
    const title = session?.title ?? store.thread(ThreadIdSchema.parse(edge.parent))?.title
    const above = store.edges().of(edge.parent)
    const acting = store.pendingActionThreads()
    const term = query?.trim().toLowerCase() ?? ""
    const mates = store.edges().children(edge.parent)
      .filter(other => other.child !== edge.child && !other.closedAt && matchesMate(other, term))
      .map(other => shiverMate(this.frontDoorChild(other, true, acting)))
    return {
      you: edge.name,
      apex: {
        ...(title && { title }),
        ...(session && { harness: this.deps.harnessLabel(session.harness) }),
        working,
        ...(step && { step }),
        ...(above && { asked: noteLine(above.asked.brief.objective, 160) }),
      },
      ...(ended ? { shiver: mates } : foldShiver(mates, this.now())),
    }
  }

  /**
   * The person's Apexes, here and then elsewhere, from typed state; reading one never wakes it. Each says what it
   * handles and what stands behind it: its Fins and what another would touch. A Thread that only leads Fins isn't
   * listed: it's no peer of others, and the person names it when one should write to it (`thread:<handle>`).
   */
  private apexesOf(caller: Apex): AgentsApexes {
    const store = this.store()!
    const local = this.reach.topThreads(caller).filter((top) => store.apex(top.thread) !== undefined)
    // Resolve aliases once for both the project handles and the first branch of each Thread.
    const worktrees = local.length ? store.worktrees() : []
    const branches = new Map<string, string>()
    for (const row of worktrees) if (!branches.has(row.thread)) branches.set(row.thread, row.branch)
    const here = local.map(top => this.otherApex(top, caller, this.reach.handleOf(top.thread, undefined, worktrees), branches.get(top.thread)))
    const away = this.messages.elsewhereApexes(caller).map((apex) => this.awayApex(caller, apex))
    return { apexes: [...here, ...away] }
  }

  /** An Apex on another host as `scope: apexes` lists it: what it handles, where it runs, and what of yours it holds. */
  private awayApex(caller: Apex, apex: AccountApex): OtherApex {
    const held = this.store()!.mailOut().filter((kept) => kept.to === apex.session && kept.id.startsWith(`m:${caller.session}:`)).length
    return {
      thread: apex.thread,
      handle: threadHandle(apex.thread, apex.folder),
      name: apex.name,
      ...peerLines(apex.description),
      place: placeWords(apex),
      ...(apex.quietSince !== undefined && { quiet: `quiet ${agoWords(this.now() - apex.quietSince)}: its mail waits for it` }),
      ...(held && { held }),
      working: apex.working === true,
      ...(apex.folder && { folder: apex.folder }),
    }
  }

  private otherApex(other: OtherApexRef, caller: Apex, handle: string, branch?: string): OtherApex {
    const store = this.store()!
    const { thread, conversation } = other
    const session = this.deps.live.session(conversation)
    const ready = this.states.ready(conversation)
    const working = ready === "steer" || ready === "queue"
    const held = working ? this.deps.live.held(conversation) : undefined
    const step = held && session ? lastStep(held.blocks.slice(-24), session.harness) : undefined
    const open = store.edges().children(thread).filter((edge) => !edge.closedAt).map((edge) => ({ edge, ...this.states.snapshot(edge) }))
      .sort((a, b) => CHILD_GROUPS.indexOf(childGroup(a.state)) - CHILD_GROUPS.indexOf(childGroup(b.state)))
    const fins = open.slice(0, APEX_DIGEST_FINS).map(({ edge, state, reading }) => {
      const idle = this.states.idleOf(edge, state, reading)
      const pulls = this.index.openPRsOf(edge)
      return { name: edge.name, line: this.digestLine(edge, state), ...(idle !== undefined && { idleFor: idle }), ...(pulls.length && { openPRs: pulls }) }
    })
    const said = this.lastReply(conversation)
    const profile = store.apex(thread)
    const mine = store.owedApexMessages().filter((message) => message.thread === thread && message.sender.thread === caller.thread)
    const unread = mine.filter((message) => message.mail?.kind === "fyi").length
    const owes = mine.filter((message) => message.mail?.kind !== "fyi" && !message.reply && !message.notification).length
    return {
      thread,
      handle,
      ...(profile && { name: profile.name, ...peerLines(apexDescription(profile)) }),
      place: "here",
      ...(unread && { held: unread }),
      ...(owes && { owes }),
      ...(other.title && { title: other.title }),
      ...(session && { harness: this.deps.harnessLabel(session.harness) }),
      working,
      ...(step && { step }),
      ...(session?.cwd && { folder: session.cwd }),
      ...(branch && { branch }),
      fins: rollup(this.rows.roster(conversation)),
      digest: { fins, ...(open.length > fins.length && { more: open.length - fins.length }), ...(said && { said }) },
    }
  }

  /** A Fin in another Apex's digest: its open decision, its last report, or before one, its state. */
  private digestLine(edge: ThreadParent, state: ChildState): string {
    const waiting = state.kind === "idle" && state.waitingOn?.length
      ? waitingStateWords(state.waitingOn, state.since, this.now())
      : (state.kind === "blocked" || state.kind === "ended") && waitingWords(state.waitingOn)
    const line = this.digestWords(edge, state)
    return waiting ? `${line} · ${waiting}` : line
  }

  private digestWords(edge: ThreadParent, state: ChildState): string {
    if (state.kind === "ended" && state.decision) {
      const words = decisionWords(state.decision).replace(/\s+/g, " ")
      return words.length > 240 ? `${words.slice(0, 239).trimEnd()}…` : words
    }
    const latest = this.states.latestOf(edge.child)
    if (latest) return `${latest.status}: ${noteLine(reportPhase(latest) ?? latest.status, 160)}`
    const line = childLine(state)
    return line ? `${state.kind}: ${noteLine(line, 160)}` : state.kind
  }

  /** The first paragraph of what a conversation's agent said as its last finished turn ended. */
  private lastReply(conversation: string): string | undefined {
    const last = lastRequest(this.deps.live.held(conversation)?.requests, (request) => request.status === "completed")
    const text = last ? this.deps.live.turnReply(conversation, last.id)?.text.trim() : undefined
    return text ? firstParagraph(text) : undefined
  }

  /**
   * A Fin as its Apex's front-door note names it: what it was asked, where it stands and what it said last; with
   * `facts`, as the Shiver view reads it, how long it has been idle and its open pull requests too. `acting`: the
   * Threads a pending action names, read once by a note of many Fins.
   */
  frontDoorChild(edge: ThreadParent, facts: boolean, acting: PendingActionThreads): FrontDoorChild {
    const { state, reading } = this.states.snapshot(edge)
    const latest = this.states.latestOf(edge.child)
    const conversation = this.index.conversationOf(edge.child)
    const direct = conversation
      ? lastRequest(this.deps.live.held(conversation)?.requests, (request) => request.actor?.kind === "person" && request.createdAt !== undefined)
      : undefined
    const idle = facts ? this.states.idleOf(edge, state, reading) : undefined
    const held = this.index.openPRsOf(edge)
    const pulls = facts ? held : []
    // Read as `agents_list` reads its row (`stripChange`), so the two marks agree.
    const changedAt = this.changes.at(edge.child, {
      state, ...(state.kind === "working" && { awaiting: reading.awaiting }),
      ...(latest && { report: { id: latest.id, status: latest.status, at: latest.at } }), ...(held.length && { pulls: held }),
      questions: this.questions.pendingReports(edge).length, actions: acting.get(edge.child)?.reported.get(edge.parent) ?? 0, owes: this.owed.owesApex(edge),
    }, this.changes.tick(this.now()))
    return {
      name: edge.name,
      changedAt,
      harness: this.deps.harnessLabel(this.index.harnessOf(edge)),
      state,
      ...(idle !== undefined && { idleFor: idle }),
      ...(pulls.length && { openPRs: pulls }),
      topic: finTopic(edge),
      ...(edge.asked.workspace?.branch && { branch: edge.asked.workspace.branch }),
      ...(latest && { report: { status: latest.status, ...(latest.unfinished && { unfinished: true as const }), line: noteLine(latest.unfinished ? latest.summary : reportPhase(latest) ?? latest.status, 160), at: latest.at } }),
      ...(direct && { direct: { line: noteLine(direct.displayText ?? direct.text, 120), at: direct.createdAt! } }),
    }
  }
}
