import { cloudUnavailableLine } from "../contracts/cloud-placement.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { afterStart, WAIT_LIMIT_MS, type AgentsLinkInput, type AgentsLinkResult, type AgentsStarted, type AgentsStartInput, type AgentsStartResult, type StartWaited, type WaitedReport } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { insideOf, under, within } from "../base/path-style.js"
import { meetings, overlapWhy, touchesRefusal, touchPath, type OverlapMate } from "../contracts/fin-overlap.js"
import { FinRequirementsSchema } from "../contracts/fin-requirements.js"
import { sameRequirements } from "./fin-requirements.js"
import { accessModeId } from "../contracts/access.js"
import { childAccess, ruleWords, childMode, type Brief, PlaceSchema, type CarriedFile, type PlacedRules, LEAD_ROLE, STARTED_IT, FIN_WORD, type AgentCaller, type ChildStart, type ChildSpec, type Report, type ThreadParent, edgeStopped } from "../contracts/agents.js"
import { capitalized, mergeDecisionPacket, briefText, finName } from "../contracts/children.js"
import { askedRefusal, fitBrief } from "../contracts/brief-fit.js"
import type { KeyedAdmission } from "../base/keyed-admission.js"
import { finTuningLine } from "../contracts/fin-tuning.js"
import { AFTER_LIMIT } from "../contracts/native-agents.js"
import type { LiveStartOptions } from "../contracts/live-conversations.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import { uniqueName, type ThreadStore } from "../threads/index.js"
import type { AgentRuns } from "./agent-runs.js"
import type { AgentWakes, Notice } from "./agent-wakes.js"
import { namedUuid } from "./cloud-moves.js"
import type { PullWatch } from "./pull-watch.js"
import type { FinCollisions } from "./fin-collisions.js"
import { ownWords } from "../contracts/own-words.js"
import { arrivedFiles } from "./sent-files.js"
import { briefGaps } from "./brief-gaps.js"
import { pictureNote } from "../contracts/shared-notes.js"
import type { CommittedFinSource } from "../contracts/fin-source.js"
import type { AgentsDeps } from "./agent-deps.js"
import { type Apex, HERE, parseQueued, type QueuedStart, startRecord, type StartRecord, type Tuned } from "./queued-starts.js"
import { offered, refuse, waitingAhead } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import { type FinCallers, placingKey } from "./fin-callers.js"
import type { FinHandoffs } from "./fin-handoff.js"
import type { FinNotes } from "./fin-notes.js"
import { asHost, type ThreadReach } from "./thread-reach.js"
import type { FinRoom } from "./fin-room.js"
import type { StartQueue } from "./start-queue.js"
import type { FinModels, Ruled } from "./fin-models.js"
import type { PlacedFins } from "./placed-fins.js"
import type { AwayStarts } from "./away-starts.js"

/**
 * What an Apex changed itself counts against a Fin's `touches` from the earliest start of its Fins at work, or this
 * long before the start, whichever is earlier: older changes are its own base, most likely committed.
 */
const OWN_CHANGES_MS = 30 * 60_000

/** How long a start refused for overlap may come again under its key without asking the person again (`startRetries`). */
const OVERLAP_RETRY_MS = 15 * 60_000

/** Keys held for that per conversation: past it the oldest goes. */
const OVERLAP_RETRIES_KEPT = 32

/** What a start refused for a place no host speaks is told: the places there are. */
const PLACE_WORDS = "place is here, device:<name> or cloud."

/** A `wait` start holding for its Fin: the Apex's conversation whose turn made the call, and how it hears the Fin move. */
interface Hold {
  child: string
  apex?: string
  check(): void
  end(): void
}

function waitedReport(store: ThreadStore, report: Report): WaitedReport {
  return { status: report.status, ...(report.action && { action: report.action }), ...(report.followUp && { followUp: store.reportAction(report.id) }), ...(report.unfinished && { unfinished: true as const }), summary: report.summary, ...(report.artifacts?.length && { artifacts: report.artifacts }), ...(report.question && { question: report.question }), ...(report.decides && { decides: report.decides }) }
}

function withoutPlacedBecause(input: AgentsStartInput): AgentsStartInput {
  if (input.placedBecause === undefined) return input
  const asked = { ...input }
  delete asked.placedBecause
  return asked
}

/** What `FinStarts` asks of the parts of the engine built on it. */
interface FinStartsEngine {
  end(asked: ThreadParent, why: string): Promise<boolean>
}

/** What `FinStarts` is built on. */
interface FinStartsParts {
  deps: Pick<AgentsDeps, "catalog" | "finPolicy" | "harnessLabel" | "harnesses" | "instructionEdits" | "live" | "modes" | "startLive" | "verifySource">
  store: () => ThreadStore | undefined
  now: () => number
  runs: AgentRuns
  wakes: AgentWakes
  collisions: FinCollisions
  pulls: PullWatch
  starts: KeyedAdmission<StartRecord>
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  handoffs: FinHandoffs
  notes: FinNotes
  reach: ThreadReach
  room: FinRoom
  queue: StartQueue
  models: FinModels
  placed: PlacedFins
  away: AwayStarts
  engine: FinStartsEngine
}

/**
 * Starting a Fin here: one record per Apex and client key, from the call's first step until its Fin has a conversation.
 * Admission decides whether and where it runs; `launch` starts it; a `wait` start holds for its result.
 */
export class FinStarts {
  private readonly deps: FinStartsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly runs: AgentRuns
  private readonly wakes: AgentWakes
  private readonly collisions: FinCollisions
  private readonly pulls: PullWatch
  private readonly starts: KeyedAdmission<StartRecord>
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly handoffs: FinHandoffs
  private readonly notes: FinNotes
  private readonly reach: ThreadReach
  private readonly room: FinRoom
  private readonly queue: StartQueue
  private readonly models: FinModels
  private readonly placed: PlacedFins
  private readonly away: AwayStarts
  private readonly engine: FinStartsEngine
  private readonly starting = new Set<string>()
  /** `wait` starts holding now: while one holds a Fin, its reports answer the start rather than wake its Apex. */
  private readonly holds = new Set<Hold>()
  /** Per conversation, the keys of its starts refused for overlap, and when: a retry under one asks nobody (`startRetries`). */
  private readonly overlapRetries = new Map<string, Map<string, number>>()

  constructor(parts: FinStartsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.runs = parts.runs
    this.wakes = parts.wakes
    this.collisions = parts.collisions
    this.pulls = parts.pulls
    this.starts = parts.starts
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.handoffs = parts.handoffs
    this.notes = parts.notes
    this.reach = parts.reach
    this.room = parts.room
    this.queue = parts.queue
    this.models = parts.models
    this.placed = parts.placed
    this.away = parts.away
    this.engine = parts.engine
  }

  start(caller: AgentCaller, given: AgentsStartInput): Promise<AgentsStartResult> {
    // Why Mako placed a Fin is Mako's own word, never a caller's.
    const input = withoutPlacedBecause(given)
    return input.mode === "wait" ? this.startWaiting(caller, input) : this.admitOnce(caller, input)
  }

  /**
   * One admission per Apex and client key: the record is made before anything is awaited, so a second call with the
   * same key, while the first is still deciding or launching, joins its answer rather than starting again.
   */
  admitOnce(caller: AgentCaller, input: AgentsStartInput, prepared?: { source: CommittedFinSource; root: string }, placed?: { rules?: PlacedRules; shared?: string; files?: CarriedFile[] }): Promise<AgentsStartResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return Promise.resolve(apex)
    if (prepared) { apex.source = prepared.source; apex.sourceRoot = prepared.root }
    if (placed?.rules && apex.away) apex.away.rules = placed.rules
    if (placed?.shared && apex.away) apex.away.shared = placed.shared
    if (placed?.files && apex.away) apex.away.files = placed.files
    const op = `start:${apex.session}:${input.clientKey}`
    // A handoff can remove the original edge while the launch journal still belongs to its Thread.
    // The key must never launch a second copy, or reveal the new supervisor's work.
    const store = this.store()!
    const existing = store.edges().byOp(op)
    if (existing ? existing.parent !== apex.thread : !this.starts.has(op) && store.journalPlacement(namedUuid(op)))
      return Promise.resolve({ refused: "conflict", why: "That start already made a Thread. It is no longer yours to start again." })
    const { record, joined } = this.starts.open(op, () => startRecord(op, apex.thread, input.name ?? input.title))
    if (joined && !sameRequirements(record.requires, input.requires))
      return Promise.resolve({ refused: "conflict", why: "This clientKey already names a different start. Use a fresh key for changed evidence." })
    if (joined) return record.answer.then((answer) => ("refused" in answer ? answer : { ...answer, deduped: true as const }))
    record.requires = input.requires
    if (input.touches?.length) record.touches = input.touches
    if (input.workspace?.branch) record.branch = input.workspace.branch
    const said = this.saidFor(apex)
    if (said) apex.said = said
    record.answer = this.admit(apex, input, record).then((answer) => this.withGaps(apex, input, answer)).finally(() => this.retire(record))
    return record.answer
  }

  /** What the person wrote that this turn of the lead's answers: a brief that paraphrases it loses what they asked for. */
  private saidFor(apex: Apex): string | undefined {
    const requests = apex.conversation && !apex.away ? this.deps.live.held(apex.conversation)?.requests ?? [] : []
    const asked = requests.find((request) => request.status === "dispatching" && (!request.actor || request.actor.kind === "person"))
    return asked && (ownWords(asked).trim() || undefined)
  }

  private withGaps(apex: Apex, input: AgentsStartInput, answer: AgentsStartResult): AgentsStartResult {
    if ("refused" in answer || answer.deduped || apex.away) return answer
    const beside = input.workspace || input.touches?.length ? this.store()!.edges().children(apex.thread).filter((edge) => edge.child !== answer.child && (edge.asked.workspace || edge.asked.touches?.length) && this.states.stateOf(edge).kind === "working").map((edge) => edge.name) : []
    const gaps = briefGaps(input, beside, answer.place)
    return gaps ? { ...answer, gaps } : answer
  }

  /** A start's record, in place before its first await (`starts`). */
  record(op: string, thread: string, name?: string): StartRecord {
    return this.starts.open(op, () => startRecord(op, thread, name)).record
  }

  /**
   * Its own settle gives back what it held: its name, its place and its stop. A place given back goes to what waits in
   * the same tick, whichever way the start ended; a record its replacement already took over gives back nothing.
   */
  retire(record: StartRecord): void {
    if (!this.starts.retire(record)) return
    if (record.launching) void this.queue.drain()
  }

  /** Its Apex stopped it: no edge is written for it from now (`startWanted`), and one written already ends. */
  cancelRecord(record: StartRecord): void {
    record.cancelled = true
    const edge = this.store()?.edges().byOp(record.op)
    if (edge) void this.engine.end(edge, `${STARTED_IT} stopped it`)
  }

  /** How many starts are under way, each holding its name, place and stop until it settles: none once all have. */
  startsUnderWay(): number {
    return this.starts.size
  }

  /**
   * The keys of this conversation's starts refused for overlap lately: the person approved the call that was refused,
   * so its retry under the same key, with `proceed` or `after`, goes without asking them again (`CallThread.startRetries`).
   */
  startRetries(conversation: string): readonly string[] {
    const kept = this.overlapRetries.get(conversation)
    if (!kept) return []
    const since = this.now() - OVERLAP_RETRY_MS
    for (const [key, at] of kept) if (at < since) kept.delete(key)
    if (!kept.size) this.overlapRetries.delete(conversation)
    return [...kept.keys()]
  }

  private keepRetry(apex: Apex, clientKey: string): void {
    if (!apex.conversation) return
    const kept = this.overlapRetries.get(apex.conversation) ?? new Map<string, number>()
    kept.delete(clientKey)
    kept.set(clientKey, this.now())
    while (kept.size > OVERLAP_RETRIES_KEPT) kept.delete(kept.keys().next().value!)
    this.overlapRetries.set(apex.conversation, kept)
  }

  /**
   * Whether an agent's start would edit what another of its Threads edits (`AgentsStartInput.touches`): what its Fins
   * at work or waiting to start said they'd touch, what they changed since they started, and what the caller changed
   * itself (`FinCollisions.writtenBy`). A Fin it starts after, or one whose branch it starts on, doesn't count, nor
   * does any start without `touches` or the person's own. Paths meet repo-relative, in the caller's folder; a path in
   * a Thread's worktree is read as the same path in its main checkout, so Fins in worktrees of their own meet too.
   */
  private startOverlap(apex: Apex, input: AgentsStartInput, op: string): { why: string; files: string[]; with: string[] } | undefined {
    const store = this.store()
    if (!store || apex.away || !input.touches?.length) return undefined
    const folder = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    if (!folder) return undefined
    const worktrees = store.worktrees()
    const inMain = (path: string): string => {
      const tree = worktrees.find((worktree) => within(worktree.path, path))
      return !tree ? path : path === tree.path ? tree.repoRoot : under(tree.repoRoot, insideOf(tree.path, path))
    }
    const root = inMain(folder)
    const relative = (path: string): string | undefined => {
      const main = inMain(path)
      return main === root ? "" : within(root, main) ? insideOf(root, main) : undefined
    }
    const declared = (touches: readonly string[] | undefined): string[] => (touches ?? []).flatMap((touch) => {
      const path = touch.startsWith("/") ? relative(touch) : touchPath(touch)
      return path === undefined ? [] : [path]
    })
    const mine = declared(input.touches)
    if (!mine.length) return undefined
    const after = this.queue.afterOf(apex, input.after ?? [], input.requires)
    const sequenced = new Set("refused" in after ? [] : after.flatMap((ref) => [ref.gate?.child ?? ref.child, ref.op].filter((id): id is string => id !== undefined)))
    const named = new Set((input.after ?? []).map(finName))
    const onBranch = new Set([input.workspace?.base, input.workspace?.branch].filter((branch): branch is string => branch !== undefined))
    const mates: OverlapMate[] = []
    const meet = (mate: Omit<OverlapMate, "files">, theirs: readonly string[]) => {
      const files = meetings(mine, theirs)
      if (files.length) mates.push({ ...mate, files })
    }
    const now = this.now()
    let earliest = now - OWN_CHANGES_MS
    for (const edge of store.edges().children(apex.thread)) {
      if (edge.closedAt !== undefined || edge.op === op || sequenced.has(edge.child) || named.has(edge.name)) continue
      const state = this.states.stateOf(edge)
      if (state.kind !== "starting" && state.kind !== "working" && state.kind !== "blocked" && state.kind !== "queued") continue
      const branch = edge.asked.workspace?.branch ?? worktrees.find((worktree) => worktree.thread === edge.child)?.branch
      if (branch !== undefined && onBranch.has(branch)) continue
      earliest = Math.min(earliest, edge.createdAt)
      const changed = edge.placed ? [] : this.collisions.writtenBy(edge.child, edge.createdAt).flatMap((file) => relative(file) ?? [])
      const said = declared(edge.asked.touches)
      const how = meetings(mine, said).length || !changed.length ? "editing" : "changed"
      meet({ name: edge.name, how, ...(branch !== undefined && { branch }) }, [...said, ...changed])
    }
    const queued = new Set<string>()
    for (const { spawn, queued: waiting } of this.queue.queuedOfApex(apex)) {
      queued.add(spawn.op)
      if (spawn.op === op || store.edges().byOp(spawn.op) || sequenced.has(spawn.op)) continue
      const name = waiting.input.name ?? waiting.input.title
      const branch = waiting.input.workspace?.branch
      if ((name !== undefined && named.has(name)) || (branch !== undefined && onBranch.has(branch))) continue
      meet({ name: name ?? "queued", how: "will edit", ...(branch !== undefined && { branch }) }, declared(waiting.input.touches))
    }
    // Starts deciding or launching beside this one, as an Apex starts its pieces in one turn: no edge or row says them yet.
    for (const other of this.starts.values()) {
      if (other.op === op || other.thread !== apex.thread || !other.touches || queued.has(other.op) || store.edges().byOp(other.op)) continue
      const name = other.name ?? other.asked
      if ((name !== undefined && named.has(name)) || (other.branch !== undefined && onBranch.has(other.branch))) continue
      meet({ name: name ?? "unnamed", how: "will edit", ...(other.branch !== undefined && { branch: other.branch }) }, declared(other.touches))
    }
    const own = this.collisions.writtenBy(apex.thread, earliest).flatMap((file) => relative(file) ?? [])
    meet({ how: "changed" }, own)
    // Another Apex's Fins at work on this device in the same repository: what they said they'd touch, read in their own
    // folder, and what they changed since they started. Their trees don't share a plan with this one, so the refusal
    // names that Apex to ask rather than a Fin to send it to.
    const ownRoot = this.index.rootOf(apex.thread)
    for (const edge of store.edges().all) {
      if (edge.closedAt !== undefined || this.index.rootOf(edge.parent) === ownRoot) continue
      const state = this.states.stateOf(edge)
      if (state.kind !== "starting" && state.kind !== "working" && state.kind !== "blocked" && state.kind !== "queued") continue
      // For a placed/cloud Fin, its parent's local conversation folder identifies which repo checkout it was placed from.
      const theirFolder = edge.placed
        ? (this.index.conversationOf(edge.parent) ? this.deps.live.session(this.index.conversationOf(edge.parent)!)?.cwd : undefined)
        : (this.index.conversationOf(edge.child) ? this.deps.live.session(this.index.conversationOf(edge.child)!)?.cwd : undefined)
      if (!theirFolder || relative(theirFolder) === undefined) continue
      const base = relative(theirFolder)!
      const said = (edge.asked.touches ?? []).flatMap((touch) => {
        const path = touch.startsWith("/") ? relative(touch) : touchPath(touch)
        return path === undefined ? [] : [base && !touch.startsWith("/") ? `${base}/${path}` : path]
      })
      const changed = edge.placed ? [] : this.collisions.writtenBy(edge.child, edge.createdAt).flatMap((file) => relative(file) ?? [])
      const root = this.index.rootOf(edge.parent)
      const branch = edge.asked.workspace?.branch ?? worktrees.find((worktree) => worktree.thread === edge.child)?.branch
      const how = meetings(mine, said).length || !changed.length ? "editing" : "changed"
      meet({ name: edge.name, how, apex: { name: store.apex(root)?.name ?? store.thread(ThreadIdSchema.parse(root))?.title ?? (this.index.conversationOf(root) && this.deps.live.session(this.index.conversationOf(root)!)?.title) ?? "another Thread", handle: this.reach.handleOf(root) }, ...(branch !== undefined && { branch }) }, [...said, ...changed])
    }
    // Cross-Apex queued and in-flight starts in the same repository, so simultaneous fan-outs across Apexes also meet.
    const otherQueued = new Set<string>()
    for (const spawn of store.queuedSpawns()) {
      otherQueued.add(spawn.op)
      if (spawn.op === op || store.edges().byOp(spawn.op) || spawn.tree === ownRoot) continue
      const parsed = parseQueued(spawn)
      if (!parsed || !parsed.input.touches?.length) continue
      const theirFolder = parsed.input.cwd ?? (parsed.lead.conversation ? this.deps.live.session(parsed.lead.conversation)?.cwd : undefined)
      if (!theirFolder || relative(theirFolder) === undefined) continue
      const base = relative(theirFolder)!
      const said = parsed.input.touches.flatMap((touch) => {
        const path = touch.startsWith("/") ? relative(touch) : touchPath(touch)
        return path === undefined ? [] : [base && !touch.startsWith("/") ? `${base}/${path}` : path]
      })
      const root = spawn.tree
      const name = parsed.input.name ?? parsed.input.title ?? "queued"
      const branch = parsed.input.workspace?.branch
      meet({ name, how: "will edit", apex: { name: store.apex(root)?.name ?? store.thread(ThreadIdSchema.parse(root))?.title ?? (this.index.conversationOf(root) && this.deps.live.session(this.index.conversationOf(root)!)?.title) ?? "another Thread", handle: this.reach.handleOf(root) }, ...(branch !== undefined && { branch }) }, said)
    }
    for (const other of this.starts.values()) {
      if (other.op === op || !other.touches?.length || otherQueued.has(other.op) || store.edges().byOp(other.op)) continue
      const root = this.index.rootOf(other.thread)
      if (root === ownRoot) continue
      const theirConv = this.index.conversationOf(other.thread)
      const theirFolder = theirConv ? this.deps.live.session(theirConv)?.cwd : undefined
      if (!theirFolder || relative(theirFolder) === undefined) continue
      const base = relative(theirFolder)!
      const said = other.touches.flatMap((touch) => {
        const path = touch.startsWith("/") ? relative(touch) : touchPath(touch)
        return path === undefined ? [] : [base && !touch.startsWith("/") ? `${base}/${path}` : path]
      })
      const name = other.name ?? other.asked ?? "unnamed"
      meet({ name, how: "will edit", apex: { name: store.apex(root)?.name ?? store.thread(ThreadIdSchema.parse(root))?.title ?? (this.index.conversationOf(root) && this.deps.live.session(this.index.conversationOf(root)!)?.title) ?? "another Thread", handle: this.reach.handleOf(root) }, ...(other.branch !== undefined && { branch: other.branch }) }, said)
    }
    if (!mates.length) return undefined
    return { why: overlapWhy(mates, input.workspace !== undefined), files: [...new Set(mates.flatMap((mate) => mate.files))], with: mates.map((mate) => (mate.apex ? `apex:${mate.apex.handle}/fin:${mate.name}` : mate.name ? `fin:${mate.name}` : "self")) }
  }

  /** Whether the start `op` is under way: deciding, launching, or taken from its queue row and coming up. */
  startUnderWay(op: string): boolean {
    return this.starts.has(op)
  }

  /** Whether a start under way is still wanted: one its Apex stopped isn't (`mako:live-start` asks before writing its edge). */
  startWanted(op: string): boolean {
    return this.starts.get(op)?.cancelled !== true
  }

  private async startWaiting(caller: AgentCaller, input: AgentsStartInput): Promise<AgentsStartResult> {
    const began = this.now()
    const answer = await this.admitOnce(caller, input)
    if ("refused" in answer) return answer
    const window = Math.max(0, Math.min(input.timeoutMs ?? WAIT_LIMIT_MS, WAIT_LIMIT_MS) - (this.now() - began))
    const waited = answer.child ? await this.hold(answer.child, window) : { outcome: "pending" as const }
    hostLog("agents", "start waited", { child: answer.child ?? answer.name, outcome: waited.outcome, ms: this.now() - began, ...(answer.deduped && { deduped: true }) })
    return { ...answer, waited, next: afterStart(input.wake ?? "decisions", waited) }
  }

  /**
   * A Fin's brief with the Decision Packet of the Fin starting it merged in (goal, decisions, rejected alternatives,
   * patterns, sourceRef), so a sub-Fin keeps what its lead was told; the caller's own conversation is the sourceRef.
   */
  private inheritedBrief(apex: Apex, brief: Brief): Brief {
    const parentEdge = this.store()?.edges().of(apex.thread)
    const session = apex.conversation ? this.deps.live.session(apex.conversation) : undefined
    const defaultSourceRef = session?.harness && session.nativeId
      ? `thread:${session.harness}:${session.nativeId}`
      : apex.thread
    const packet = mergeDecisionPacket(parentEdge?.asked.brief.packet, brief.packet, defaultSourceRef)
    return packet ? { ...brief, packet } : brief
  }

  async admit(apex: Apex, rawInput: AgentsStartInput, start: StartRecord): Promise<AgentsStartResult> {
    // Checked once, here, against what its record keeps: a start is refused now, naming the field, or it starts. What
    // runs over an item's limit is carried into the objective and said in the answer, never refused later.
    const fitted = fitBrief(this.inheritedBrief(apex, rawInput.brief))
    if ("refused" in fitted) return refuse(rawInput.clientKey, "conflict", fitted.refused)
    const input: AgentsStartInput = { ...rawInput, brief: fitted.brief }
    // A place no host speaks (such as an older host's view of a gated start) is a place refusal, before the record's
    // check would call it a conflict.
    if (input.place !== undefined && !PlaceSchema.safeParse(input.place).success) return refuse(rawInput.clientKey, "place-unavailable", PLACE_WORDS)
    const unkept = askedRefusal(askedOf(input))
    if (unkept) return refuse(rawInput.clientKey, "conflict", unkept)
    const answer = await this.admitFitted(apex, input, start)
    return fitted.carried && !("refused" in answer) ? { ...answer, note: [answer.note, fitted.carried].filter(Boolean).join(" ") } : answer
  }

  private async admitFitted(apex: Apex, input: AgentsStartInput, start: StartRecord): Promise<AgentsStartResult> {
    const store = this.store()!
    const place = input.place === undefined ? HERE : PlaceSchema.safeParse(input.place).data
    if (input.requires !== undefined) {
      const needs = FinRequirementsSchema.safeParse(input.requires)
      if (!needs.success || needs.data.length + (input.after?.length ?? 0) > AFTER_LIMIT)
        return refuse(input.clientKey, "conflict", "Use 1–8 requirements, at most 20 including after. Use full lowercase commit IDs and canonical https://github.com/owner/repo/pull/123 URLs.")
      if (apex.away || place !== HERE) return refuse(input.clientKey, "unsupported", "Evidence requires the local host. Start this Fin here with local prerequisites.")
      input.requires = needs.data
    }
    if (!place) return refuse(input.clientKey, "place-unavailable", PLACE_WORDS)
    const op = `start:${apex.session}:${input.clientKey}`
    // Asked by a turn answering an API run's message: the start keeps that binding, so it launches bound even after the
    // turn ends.
    const turnBound = this.callers.apiRunOf(apex.thread) ? undefined : this.callers.bindingOf(apex)
    if (turnBound) store.keepApiRun(placingKey(op), turnBound)
    const bounds = touchesRefusal(input)
    if (bounds) return refuse(op, "conflict", bounds)
    // A repeat of a start that went ahead answers its Fin, whatever has started since; a refusal is never its key's answer.
    if (!store.edges().byOp(op) && !store.queuedSpawns().some((spawn) => spawn.op === op)) {
      const overlap = this.startOverlap(apex, input, op)
      if (overlap && input.proceed === undefined) {
        this.keepRetry(apex, input.clientKey)
        return refuse(op, "overlap", overlap.why)
      }
      if (overlap) hostLog("agents", "start overlap proceed", { op, proceed: input.proceed, files: overlap.files.join(" "), with: overlap.with.join(" ") })
    }
    // No place named and no room here: the first other place the facts say fits takes it (`placeByFacts`), and its
    // answer says where and why, before it waits here. A start that waits on others, or repeats one that went ahead, is never moved.
    const fresh = !store.edges().byOp(op) && !store.queuedSpawns().some((spawn) => spawn.op === op)
    // Named files are read now, so a path that can't go is said while the lead can still name another.
    if (fresh && input.files?.length) {
      const files = await this.reach.filesFrom(apex, input.files)
      if ("refused" in files) return refuse(op, "conflict", files.refused)
    }
    const chosen = input.place === undefined && !input.after?.length && !input.requires && !input.files?.length && fresh ? await this.room.placeByFacts(apex, input) : undefined
    const dip = chosen && "dip" in chosen ? chosen.dip : undefined
    let away = chosen
    if (chosen && "place" in chosen) {
      const placed = await this.away.admitAway(apex, { ...input, place: chosen.place, queue: false, placedBecause: chosen.because.slice(0, 300) }, start, chosen.place)
      if (!("refused" in placed)) {
        hostLog("agents", "start sent elsewhere", { op, place: chosen.place, because: chosen.because })
        const note = [placed.note, chosen.passing].filter(Boolean).join(" ")
        return { ...placed, placedBecause: chosen.because, ...(note && { note }) }
      }
      // A place Mako chose that can't take this project is a fact for the answer, never the answer: the caller named no
      // place, so a refusal that says "leave place out" would send it round in a circle. One that filled meanwhile is one too.
      if (placed.refused !== "place-unavailable" && placed.refused !== "budget") return placed
      away = { facts: `${chosen.place === "cloud" ? "cloud" : chosen.place.slice("device:".length)}: ${placed.why}` }
    }
    if (away && "facts" in away) start.facts = away.facts
    if (input.account !== undefined && !input.harness && input.rule === undefined)
      return refuse(op, "unknown-harness", "Name the harness that owns the requested account.")
    if (place !== HERE) return this.away.admitAway(apex, input, start, place)
    const kept = store.edges().byOp(op)
    if (kept) return this.started(kept, apex, true)
    const waitingStart = store.queuedSpawns().find(spawn => spawn.op === op)
    if (waitingStart) {
      if (!sameRequirements(parseQueued(waitingStart)?.input.requires, input.requires))
        return refuse(op, "conflict", "This clientKey already names a different start. Stop the queued Fin and use a fresh key to change its requirements.")
      return this.queue.queuedAnswer(op, apex, true)
    }
    const policy = this.deps.finPolicy?.()
    const followed = input.rule === undefined ? undefined : policy?.rules[input.rule - 1]
    if (input.rule !== undefined && !followed)
      return refuse(op, "unknown-rule", policy?.rules.length
        ? `The person has ${policy.rules.length} rule${policy.rules.length === 1 ? "" : "s"}, so there's no rule ${input.rule}: ${policy.rules.map((rule, index) => `${index + 1}. ${rule.when}`).join(" ")}`
        : "The person has no rules for Fins: leave rule out.")
    const byRole = followed || input.harness !== undefined || input.model !== undefined ? undefined : this.models.roleRuleOf(apex, input.role, policy)
    const otherwise = !followed && !byRole && input.harness === undefined && input.model === undefined ? policy?.otherwise : undefined
    const ruled: Ruled | undefined = followed
      ? { target: followed.target, who: `Your rule ${input.rule}`, rule: { n: input.rule!, when: followed.when } }
      : byRole
        ? { target: byRole.rule.target, who: byRole.n ? `Your rule ${byRole.n}` : `Your rule for ${input.role} Fins`, rule: { ...(byRole.n && { n: byRole.n }), when: byRole.rule.when } }
        : otherwise ? { target: otherwise, who: "Your choice for work no rule fits", rule: { when: "No rule fit" } } : undefined
    let asked = input.harness ?? ruled?.target.harness ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.harness : undefined)
    // On a cloud machine only a harness that runs in the cloud is here (`harnesses`): one named is refused with why, and
    // one only inherited (its Apex's own) goes to the nearest that runs here.
    const keeps = asked && !this.deps.harnesses().includes(asked) ? this.room.cloudKept(asked) : undefined
    let cloudNote: string | undefined
    if (keeps && asked) {
      const nearest = await this.room.nearestCloud(asked)
      if (input.harness !== undefined || ruled?.target.account !== undefined || followed || byRole || !nearest) return refuse(op, "unknown-harness", this.room.cloudWords(asked, keeps, nearest, `${this.deps.harnessLabel(asked)} on one of their devices (place: device:<name>)`))
      cloudNote = `${cloudUnavailableLine(this.deps.harnessLabel(asked))}, so it runs on ${this.deps.harnessLabel(nearest)}, the person's next harness that does.`
      asked = nearest
    }
    if (!asked || !this.deps.harnesses().includes(asked))
      return refuse(op, "unknown-harness", `No harness named ${asked ?? "(none)"} runs here: ${this.deps.harnesses().join(", ")}.`)
    const own = this.states.tierOf(apex)
    const allowed = childAccess(own, input.access)
    if (!allowed) return refuse(op, "access", `A ${FIN_WORD} runs at most at its lead's access: this Thread is on ${own}, so ${input.access} is refused.`)
    const fit = await this.models.fitAccess(apex, asked, allowed, own, input, ruled)
    if ("refused" in fit) return refuse(op, "access", fit.refused)
    // A Fin starts where it was asked, its account at its limit or not: Mako never moves work by itself. One on an
    // account that's out waits for the reset in its tree's notice, where the person's click takes it elsewhere.
    const harness = fit.harness
    const fitted = fit
    const account = this.models.startAccount(harness, input, ruled?.target)
    if (account !== undefined) input = { ...input, account }
    const selected = account !== undefined ? await this.models.accountFor(harness, account, input.model) : undefined
    if (selected && "refused" in selected) return refuse(op, selected.refused, selected.why)
    const held = selected ? undefined : await this.models.heldStart(harness)
    const mode = childMode(this.deps.modes(harness), fitted.tier)
    if (!mode) return refuse(op, "access", `${this.deps.harnessLabel(harness)} runs on ${offered(this.deps.modes(harness))}, each above ${fitted.tier}, the most this ${FIN_WORD} may have. Start it on another harness.`)
    const tier = mode.tier
    const decided: Tuned | { refused: string } = await this.models.tuningOf(apex, harness, selected ? { ...input, account: selected.account } : input, ruled)
    if ("refused" in decided) return refuse(op, "unknown-model", decided.refused)
    if (account !== undefined && decided.settings?.model && decided.settings.model !== input.model) {
      const resolved = await this.models.accountFor(harness, account, decided.settings.model)
      if ("refused" in resolved) return refuse(op, resolved.refused, resolved.why)
    }
    const note = [cloudNote, fitted.note, held, decided.note].filter(Boolean).join(" ")
    const tuned: Tuned = {
      ...decided,
      ...(note && { note }),
      ...(ruled && { rule: ruled.rule }),
    }
    const attached = this.reach.threadRefs(apex, this.handoffs.handedOn(apex, input).threads)
    if ("refused" in attached) return refuse(op, attached.refused, attached.why)
    const tree = this.index.rootOf(apex.thread)
    if ((input.after?.length ?? 0) > AFTER_LIMIT)
      return refuse(op, "conflict", `A start waits on at most ${AFTER_LIMIT} ${FIN_WORD}s; it names ${input.after!.length}. Name the last of a chain instead of each one.`)
    // What it starts after is read as the call made it; one of those that ends meanwhile is the queue's to tell (`tellHeld`).
    const after = this.queue.afterOf(apex, input.after ?? [], input.requires)
    if ("refused" in after) return refuse(op, after.refused, after.why)
    // Only this device is read for a start here. The tree's Fins elsewhere are asked how they stand as it goes on, for
    // its Apex's view of them: no other place holds it up.
    void this.placed.reconcilePlaced(this.away.placedUnder(tree))
    await Promise.all([this.room.readMac(), this.room.observe(), this.starts.recovery])
    // From here to its place or its queue row nothing is awaited: every budget is checked and taken in one step, so two
    // starts deciding together never both take the last of one.
    if (start.cancelled) return refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    // A queued spawn is one the tree has started (`treeCounts`): once the budget would refuse it, it never waits.
    const counts = this.room.treeCounts(tree)
    const rate = this.room.rateRefusal(counts)
    if (rate) {
      const queued = store.queuedSpawns().filter((spawn) => spawn.tree === tree && !store.edges().byOp(spawn.op)).length
      return refuse(op, "budget", `${rate}${queued ? ` ${queued} of those still wait to start.` : ""}`)
    }
    // It waits for the Fins it starts after, or for room here, behind every start that waits for it already, unless its
    // Apex would rather be refused (`queue: false`).
    const where = HERE
    const working = this.room.working(where)
    const full = this.room.full(where, 0, tree)
    const waiting = this.room.waitingForRoom(where)
    const why = !after.length && (full || waiting > 0) ? "place-full" : undefined
    if (why && input.queue === false)
      return refuse(op, "budget", `${capitalized(full ?? `${working} ${FIN_WORD}s are at work here`)}.${waitingAhead(waiting)}${start.facts ? ` No other place fits it now: ${start.facts}.` : this.room.elsewhere(where)} ${dip ? `${dip} ` : ""}Leave queue out to have it start when there's room, or pass after: to start it after one of yours.`)
    if (why || after.length) {
      const record: QueuedStart = { lead: apex, input, tier, harness, tuned, ...(why && { why }), ...(after.length && { after }) }
      if (input.requires) {
        const stand = this.queue.afterStand(record)
        if (stand.refused || stand.held) return refuse(op, "conflict", stand.refused ?? "The prerequisite stopped or failed. Review its result and start again.")
      }
      this.queue.changeQueue((held) => held.queueSpawn({ op, tree, record: JSON.stringify(record), at: this.now() }))
      hostLog("agents", "start queued", { op, ...(why && { why }), ...(after.length && { after: after.map((ref) => ref.name).join(" ") }), working, ...(full && { full }), waiting, place: where })
      if (input.requires?.some(need => need.kind === "merge")) this.pulls.refresh()
      const answer = this.queue.queuedAnswer(op, apex, false)
      // Its queue row stands for it now: the drain that takes the row makes it a record of its own.
      this.retire(start)
      void this.queue.drain()
      return dip && why ? { ...answer, note: [answer.note, `${dip} It waits here for that; name a place to start it there now.`].filter(Boolean).join(" ") } : answer
    }
    // Its place, and its share of the tree's budgets, are its record's from the step that found them free.
    start.launching = { where, tree }
    return this.launch(op, { lead: apex, input, tier, harness, tuned }, start)
  }

  async link(caller: AgentCaller, input: AgentsLinkInput): Promise<AgentsLinkResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    let process: Awaited<ReturnType<AgentRuns["processOf"]>>
    if (input.pid !== undefined) {
      try {
        process = await this.runs.processOf(input.pid)
      } catch (error) {
        return { refused: "unavailable", why: `Process ${input.pid} is running, but Mako couldn't read when it started (${errorMessage({ error })}). Try again.` }
      }
      if (!process) return { refused: "unknown-child", why: `No process ${input.pid} runs on this device; leave pid out for a run that has ended.` }
    }
    const path = this.deps.catalog.nativePath({ harness: input.harness, nativeId: input.session })
    const ref = path ? this.deps.catalog.ref(path) : undefined
    if (!ref) return { refused: "unknown-child", why: `No ${input.harness} session with that ID is on this device.` }
    if (this.index.conversationOwns(ref)) return { refused: "conflict", why: `That session is a conversation of its own; it can't be a ${FIN_WORD}.` }
    const before = this.store()!.edges().byRun(input.harness, input.session)
    const adopted = await this.runs.adopt({
      parentSession: apex.session,
      ref,
      origin: "linked",
      ...(process && { process }),
      ...(input.name && { name: input.name }),
      ...(input.role && { role: input.role }),
      startedBy: { kind: "agent", session: SessionIdSchema.parse(apex.session) },
    })
    if ("refused" in adopted) {
      hostLog("agents", "link refused", { refused: adopted.refused, harness: input.harness })
      return adopted
    }
    this.rows.forget(apex.thread)
    return { child: adopted.child, name: adopted.name, origin: adopted.origin, ...(before && { deduped: true as const }) }
  }

  /** Whether a start's harness is being started now. */
  isLaunching(op: string): boolean {
    return this.starting.has(op)
  }

  /**
   * Starts a Fin for its record: its name, taken now beside every other record's of its Apex and every written edge,
   * is the record's until the record settles, so two launching side by side never take one.
   */
  async launch(op: string, queued: QueuedStart, start: StartRecord): Promise<AgentsStartResult> {
    if (queued.away) return this.away.launchAway(op, queued, start)
    const store = this.store()!
    const { lead: apex, input, tier, harness } = queued

    const began = performance.now()
    const others = [...this.starts.values()].flatMap((other) => (other !== start && other.thread === apex.thread && other.name ? [other.name] : []))
    const name = uniqueName(input.name ?? input.title ?? input.brief.objective, new Set([...store.edges().children(apex.thread).map((edge) => edge.name), ...others]))
    start.name = name
    const cwd = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    if (!cwd) return refuse(op, "unavailable", "There's no folder to start it in: name one, or start it from a Thread that has one.")
    const conversationId = namedUuid(op)
    const parent: ChildStart = {
      parent: ThreadIdSchema.parse(apex.thread),
      parentSession: SessionIdSchema.parse(apex.session),
      name,
      role: input.role ?? "worker",
      origin: "started",
      ...(apex.source && { source: apex.source }),
      asked: { ...askedOf(input), harness, access: tier },
      op,
      startedBy: { kind: "agent", session: SessionIdSchema.parse(apex.session) },
      // Its Apex is on another device: its notices go to that device's runtime, or to the account where that device
      // keeps a record of it, and never to a conversation here.
      ...(apex.away && { remote: { device: apex.away.device, ...(apex.away.conversation && { conversation: apex.away.conversation }), access: apex.away.access, ...(apex.away.records && { account: true as const }), ...(apex.away.rules && { rules: apex.away.rules }) } }),
    }
    // Each stage's milliseconds, for the start's log line: a start that took minutes says where.
    const stages: Record<string, number> = {}
    let mark = began
    const stage = (name: string) => {
      const at = performance.now()
      stages[`${name}Ms`] = Math.round(at - mark)
      mark = at
    }
    const selected = input.account !== undefined ? await this.models.accountFor(harness, input.account, queued.tuned?.settings?.model) : undefined
    if (selected && "refused" in selected) return refuse(op, selected.refused, selected.why)
    const decided = queued.tuned ?? await this.models.tuningOf(apex, harness, selected ? { ...input, account: selected.account } : input)
    stage("tuning")
    if ("refused" in decided) return refuse(op, "unknown-model", decided.refused)
    parent.tuned = { source: decided.source, ...(decided.settings?.model && decided.words && { model: decided.settings.model, words: decided.words }), ...(decided.note && { note: decided.note }), ...(decided.rerouted && { rerouted: decided.rerouted }), ...(decided.rule && { rule: decided.rule }) }
    const tuning = decided.settings
    const workspace = input.workspace
    // A worktree is made from commits: what the checkout it's made from has changed of the instructions is named in the brief.
    const edits = workspace ? await this.deps.instructionEdits?.(cwd).catch(() => undefined) : undefined
    stage("edits")
    const attached = this.reach.threadRefs(apex, this.handoffs.handedOn(apex, input).threads)
    if ("refused" in attached) return refuse(op, attached.refused, attached.why)
    const shared = apex.away ? apex.away.shared : await this.notes.sharedFor(apex, input, true)
    stage("notes")
    const files = apex.away ? arrivedFiles(apex.away.files) : await this.reach.filesFrom(apex, input.files)
    stage("files")
    if ("refused" in files) return refuse(op, "conflict", files.refused)
    // An API run's work is bound before its harness runs: the binding a placed start carried, or its lead's.
    const bound = store.apiRun(placingKey(op)) ?? this.callers.bindingOf(apex)
    const options: LiveStartOptions = {
      conversationId,
      ...(bound && { apiRun: bound }),
      ...(decided.rerouted?.to?.why === "account" && { account: decided.rerouted.to.account }),
      ...(selected && { account: selected.account }),
      // A lead Fin starts Fins too: it reads the person's rules with its brief.
      initialRequest: { id: namedUuid(`${op}\nbrief`), ...await this.reach.withContext([briefText(input.brief, name, input.role, edits, shared), ...(input.role === LEAD_ROLE ? [this.models.policyLines().join("\n")] : []), pictureNote(files)].filter(Boolean).join("\n\n"), attached), attachments: files },
      title: input.title ?? name,
      modeId: childMode(this.deps.modes(harness), tier)?.id ?? accessModeId(tier),
      ...(tuning && { tuning }),
      ...(workspace && {
        worktree: true,
        // A branch is taken if it's there, else made from base (`AgentsStartInput.workspace`).
        ...(workspace.branch ? { worktreeStart: { kind: "branch" as const, branch: workspace.branch, make: { ...(workspace.base && { from: workspace.base }) } } } : workspace.base ? { worktreeStart: { kind: "from" as const, ref: workspace.base } } : {}),
      }),
      parent,
    }
    stage("brief")
    if (start.cancelled) return refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
    this.starting.add(op)
    this.rows.forget(apex.thread)
    try {
      if (apex.source) {
        if (!apex.sourceRoot || !this.deps.verifySource || await this.deps.verifySource(apex.sourceRoot, apex.source) !== cwd)
          throw new Error("The Fin's committed source is no longer prepared.")
        if (start.cancelled) return refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
      }
      // Workspace preparation can yield while an earlier result is superseded.
      if (input.requires) {
        const stand = this.queue.afterStand(queued)
        if (stand.held || stand.refused || stand.pending.length) return refuse(op, "conflict", stand.refused ?? "The required evidence changed before launch. Check the latest report and retry.")
      }
      await asHost(files, () => this.deps.startLive(harness, cwd, options))
      stage(workspace ? "worktreeAndLaunch" : "launch")
    } catch (error) {
      if (!store.edges().byOp(op)) {
        this.starting.delete(op)
        this.rows.forget(apex.thread)
        if (start.cancelled) return refuse(op, "conflict", `${capitalized(STARTED_IT)} stopped it before it started.`)
        return refuse(op, "unavailable", `It didn't start: ${errorMessage({ error })}`)
      }
      hostWarn("agents", "a start reply failed after its Fin was recorded", { op, error: errorMessage({ error }) })
    } finally {
      this.starting.delete(op)
    }
    const edge = store.edges().byOp(op)
    if (!edge) return refuse(op, "unavailable", `Its Thread was made without its edge; it was not started as a ${FIN_WORD}.`)
    // Stopped while its edge was being written: it ends now, as a stop would have.
    if (start.cancelled) {
      if (!edge.resumed && !edgeStopped(edge)) await this.engine.end(edge, `${STARTED_IT} stopped it before it started`)
      return this.started(edge, apex, false)
    }
    this.index.bindConversation(edge.child, conversationId)
    hostLog("agents", "start admitted", { op, child: edge.child, harness, access: tier, ms: Math.round(performance.now() - began), ...stages })
    this.rows.childMoved(edge, false)
    this.notes.noteStart(apex, input, edge.child)
    return this.started(edge, apex, false)
  }

  started(edge: ThreadParent, apex: Apex, deduped: boolean): AgentsStarted {
    const state = this.states.stateOf(edge)
    const counts = this.room.treeCounts(this.index.rootOf(apex.thread))
    const conversation = this.index.conversationOf(edge.child)
    const reading = this.states.childReading(edge)
    const runsOn = reading.runsOn ? finTuningLine(reading.runsOn) : reading.model
    return {
      child: edge.child,
      name: edge.name,
      ...(conversation && { conversation }),
      state: state.kind,
      ...(runsOn && { runsOn }),
      ...(edge.tuned?.note && { note: edge.tuned.note }),
      ...(edge.tuned?.rule && { rule: ruleWords(edge.tuned.rule) }),
      ...(edge.tuned?.rerouted && { limited: { harness: edge.tuned.rerouted.from, ...(edge.tuned.rerouted.until !== undefined && { until: edge.tuned.rerouted.until }), ...(edge.tuned.rerouted.instead && { instead: edge.tuned.rerouted.instead }) } }),
      ...(edge.tuned?.rerouted?.line && { moved: edge.tuned.rerouted.line }),
      tree: this.room.treeAnswer(counts),
      ...this.room.placeWords(this.index.rootOf(apex.thread)),
      ...(edge.placed && edge.asked.place && { place: edge.asked.place }),
      ...(deduped && { deduped: true as const }),
      next: afterStart(edge.asked.wake ?? "decisions"),
    }
  }

  /**
   * Holds a `wait` start's answer for at most `window` ms: until its Fin's
   * result, a question it asks, or the window's or the Apex's turn's end.
   * While it holds, the Fin's reports answer it instead of waking the Apex,
   * and once it lets go they wake the Apex (`reportRoute`), the result
   * settled-only. A repeat of the start answers the result again.
   */
  private hold(child: string, window: number): Promise<StartWaited> {
    const now = this.outcomeOf(child)
    if (now || window <= 0) return Promise.resolve(this.answered(child, now ?? { outcome: "pending" }))
    const edge = this.store()!.edges().of(child)
    const apex = edge && (this.index.conversationOfSession(edge.parentSession) ?? this.index.conversationOf(edge.parent))
    return new Promise((resolve) => {
      const done = (outcome: StartWaited) => {
        clearTimeout(timer)
        this.holds.delete(hold)
        resolve(this.answered(child, outcome))
      }
      const hold: Hold = {
        child,
        ...(apex && { apex }),
        check: () => {
          const outcome = this.outcomeOf(child)
          if (outcome) done(outcome)
        },
        end: () => done({ outcome: "pending" }),
      }
      const timer = setTimeout(() => hold.end(), window)
      this.holds.add(hold)
    })
  }

  /** Where a waited-for Fin stands: its result, a question it waits on, or nothing yet. */
  private outcomeOf(child: string): StartWaited | undefined {
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!store || !edge) return { outcome: "result", report: { status: "failed", summary: "Its Thread is gone from this device." } }
    const last = store.reportsOf(child, 0).filter((report) => report.status !== "progress").at(-1)
    if (last && (last.status === "done" || last.status === "failed")) return { outcome: "result", report: waitedReport(store, last) }
    const state = this.states.stateOf(edge)
    if (state.kind === "blocked") {
      const asking = last && (last.status === "blocked" || last.status === "needs-input") ? waitedReport(store, last) : undefined
      return { outcome: "question", question: state.question, answers: state.on === "lead" ? "you" : "the person", ...(asking && { report: asking }) }
    }
    // A turn's end writes its report just after it shows as ended; only a closed delegation ends without one.
    if (state.kind === "ended" && edgeStopped(edge)) return { outcome: "result", report: { status: "failed", summary: `It was stopped${state.reason ? `: ${state.reason}` : "."}` } }
    return undefined
  }

  /** A wait's answer carried the report: the Apex heard it, so a wake waiting with it is taken back. */
  private answered(child: string, outcome: StartWaited): StartWaited {
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!store || !edge || outcome.outcome === "pending") return outcome
    const report = store.reportsOf(child, 0).filter((candidate) => candidate.status !== "progress").at(-1)
    if (!report || (outcome.outcome === "question" && !outcome.report)) return outcome
    const conversation = this.index.frontOf(edge.parent, edge.parentSession)
    if (conversation) this.wakes.withdraw(conversation, `notice:${child}:${report.id}`)
    store.markReportsDelivered([report.id], this.now())
    return outcome
  }

  checkHolds(child: string): void {
    for (const hold of this.holds) if (hold.child === child) hold.check()
  }

  /** Whether a `wait` start holds for a Fin's result now. */
  isHeld(child: string): boolean {
    return [...this.holds].some((hold) => hold.child === child)
  }

  /** Whether a `wait` start answers with this report itself, so its notice wakes nobody. */
  heldNotice(notice: Pick<Notice, "id" | "report">): boolean {
    return [...this.holds].some((hold) => notice.id === `notice:${hold.child}:${notice.report.id}`)
  }

  endHoldsOf(apex: string): void {
    for (const hold of this.holds) if (hold.apex === apex) hold.end()
  }

  endHolds(): void {
    for (const hold of this.holds) hold.end()
  }
}

/** What a start asked for, as its Fin's record keeps it (`ChildSpec`): the same when it's checked and when it's kept. */
function askedOf(input: AgentsStartInput): Omit<ChildSpec, "harness"> & { harness?: string } {
  return {
    brief: input.brief,
    ...(input.harness && { harness: input.harness }),
    ...(input.model && { model: input.model }),
    ...(input.reasoning && { reasoning: input.reasoning }),
    ...(input.fast !== undefined && { fast: input.fast }),
    ...(input.rule !== undefined && { rule: input.rule }),
    ...(input.access && { access: input.access }),
    ...(input.place && { place: input.place }),
    ...(input.workspace && { workspace: input.workspace }),
    ...(input.mode && { mode: input.mode }),
    ...(input.wake && { wake: input.wake }),
    ...(input.touches?.length && { touches: input.touches }),
    ...(input.proceed && { proceed: input.proceed }),
  }
}
