import { hostLog } from "../base/host-log.js"
import type { ReminderCadence } from "./control-cadence.js"
import { agentMessageOrder } from "./agent-message-order.js"
import { type AgentToolRole, type AgentsStatus, type FrontDoorChild, contextLine, frontDoorNote } from "../contracts/agent-tools.js"
import type { PlacedRules, ThreadParent } from "../contracts/agents.js"
import { childGroup } from "../contracts/children.js"
import { roleRuleLines, type RoleRuleLines } from "../contracts/fin-tuning.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { SessionIdSchema } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import type { FinChanges } from "./fin-changes.js"
import type { PullLandings } from "./pull-landings.js"
import type { PullUpkeep } from "./pull-upkeep.js"
import { UnwaitedWork, type LeftWork } from "./unwaited-work.js"
import type { ApexMessages } from "./apex-messages.js"
import type { WaitScripts } from "./wait-scripts.js"
import { KeptNotes } from "./kept-notes.js"
import type { Apexes } from "./apexes.js"
import type { ApexStandingLines } from "../contracts/apexes.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { FinModels } from "./fin-models.js"
import type { FinMessages } from "./fin-messages.js"
import type { FinOwed } from "./fin-owed.js"

/** The standing line of the person's rules for where each Fin runs (`finPolicyNote`), among Mako's note's. */
export const FIN_ROUTING_LINE = "fin-routing"

const NO_FIN_ROUTING = "The person has no rules now for where each Fin runs: any you read before no longer apply."

/** What `FrontDoor` asks of the parts of the engine built on it. */
interface FrontDoorEngine {
  apexes(): Pick<Apexes, "standing" | "turnLines"> | undefined
  frontDoorChild(edge: ThreadParent, facts?: boolean, acting?: ReadonlySet<string>): FrontDoorChild
}

/** What `FrontDoor` is built on. */
interface FrontDoorParts {
  deps: Pick<AgentsDeps, "archived" | "checksUnderWay" | "contextRoom" | "deviceWork" | "finPolicy" | "heldPullState" | "live" | "notes">
  store: () => ThreadStore | undefined
  now: () => number
  messages: ApexMessages
  landings: PullLandings
  upkeep: PullUpkeep
  waitScripts: WaitScripts
  changes: FinChanges
  index: FinIndex
  states: FinStates
  rows: FinRows
  models: FinModels
  finMessages: FinMessages
  owed: FinOwed
  engine: FrontDoorEngine
}

/** What an agent's turn starts with: its rules, its Fins as they stand, what its last turn left running, and how much context it has. */
export class FrontDoor {
  private readonly deps: FrontDoorParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly messages: ApexMessages
  private readonly landings: PullLandings
  private readonly upkeep: PullUpkeep
  private readonly waitScripts: WaitScripts
  private readonly changes: FinChanges
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly models: FinModels
  private readonly finMessages: FinMessages
  private readonly owed: FinOwed
  private readonly engine: FrontDoorEngine
  /** When each Apex conversation's front door last listed its Fins: one unchanged since is counted, not described again. */
  private readonly doorSaid = new Map<string, number>()
  /** What each conversation's last turn left running with no wait, said once at its next turn's start. */
  private readonly unwaited = new UnwaitedWork()
  /** Conversations compacted since their last prompt from the person (`contextNote`). */
  private readonly justCompacted = new Set<string>()
  /** What a Thread hears of its own notes once its context is compacted. */
  private readonly kept: KeptNotes | undefined
  /** Conversations told their context is near its harness's compaction, once each time it comes near (`contextNote`). */
  private readonly nearTold = new Set<string>()

  constructor(parts: FrontDoorParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.messages = parts.messages
    this.landings = parts.landings
    this.upkeep = parts.upkeep
    this.waitScripts = parts.waitScripts
    this.changes = parts.changes
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.models = parts.models
    this.finMessages = parts.finMessages
    this.owed = parts.owed
    this.engine = parts.engine
    this.kept = this.deps.notes && new KeptNotes({
      notes: this.deps.notes,
      threadOf: (conversation) => this.store()?.journalPlacement(conversation)?.thread,
      snapshot: (conversation) => this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation) ?? undefined,
      ledBy: (thread, session) => {
        const parent = this.store()?.edges().of(thread)?.parent
        return parent !== undefined && this.store()?.sessionPlacement(SessionIdSchema.parse(session))?.thread === parent
      },
      pullsOf: (thread) => this.index.heldPullsOf(thread),
      ...(this.deps.heldPullState && { stateOf: (key) => this.deps.heldPullState!(key) }),
      now: () => this.now(),
    })
  }

  /** Whether a Thread is an Apex: one the person made, with its profile (`ApexProfile`). Leading Fins never makes one. */
  isMadeApex(thread: string): boolean {
    return this.store()?.apex(thread) !== undefined
  }

  /**
   * What the conversation's Thread is in its tree, for the `agents_*` tools its `mako` server lists (`ROLE_HIDES`): a
   * Fin by its edge, a lead by `leadsFins`. Undefined without the Thread store, which lists every tool.
   */
  toolRole(conversation: string): AgentToolRole | undefined {
    if (!this.store()) return undefined
    const fin = this.index.childOfConversation(conversation) !== undefined
    const leads = this.rows.leadsFins(conversation)
    return fin ? (leads ? "fin-lead" : "fin") : leads ? "lead" : "thread"
  }

  /**
   * The person's standing rules a conversation reads, as standing lines of Mako's note (`roleRuleLines`): a Fin the Fin
   * rules; the rules for Threads that start Fins any top-level Thread, and a Fin that leads; an Apex the person made the
   * Apex rules too. Its process hears them whole once and then as they change, whoever's message starts its turn
   * (`standingLines`).
   */
  ruleLines(conversation: string): RoleRuleLines & ApexStandingLines & { [FIN_ROUTING_LINE]?: string } {
    const own = this.deps.finPolicy?.()
    // A Fin placed here reads the Fin rules its Apex's device sent where this device keeps none (a cloud machine).
    const placed = own?.forFins ? undefined : this.placedRulesOf(conversation)?.forFins
    const policy = placed ? { rules: [], ...own, forFins: placed } : own
    const requests = (this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation))?.requests ?? []
    const read = new Set(requests.flatMap((request) => request.ruleLines ?? []))
    // The layers (`Apexes.standing`): each said once and again when it changes; nothing at all for one with none.
    // The person's rules for where each Fin runs go the same way: the journal keeps what a transcript heard, so a
    // restart doesn't say them again and a compaction or rewind does.
    const routing = this.models.policyLines().join("\n")
    // The turn about to start: past the budget, its words choose which lessons it reads (`RuleReading.words`).
    const words = (requests.find((request) => request.status === "dispatching") ?? requests.at(-1))?.text
    const layered = { ...this.engine.apexes()?.standing(conversation, read, words), ...(routing || read.has(FIN_ROUTING_LINE)) && { [FIN_ROUTING_LINE]: routing || NO_FIN_ROUTING } }
    if (!policy?.forFins && !policy?.forLeads && !policy?.forApexes && !read.size) return layered
    const fin = this.index.childOfConversation(conversation) !== undefined
    const thread = this.store()?.journalPlacement(conversation)?.thread
    const takes = { forFins: fin, forLeads: !fin || this.rows.leadsFins(conversation), forApexes: thread !== undefined && this.isMadeApex(thread) }
    return { ...roleRuleLines(policy, { takes, read }), ...layered }
  }

  /** The rules a placed Fin's Apex's device sent with its start (`RemoteParent.rules`); none for any other conversation. */
  private placedRulesOf(conversation: string): PlacedRules | undefined {
    const child = this.index.childOfConversation(conversation)
    return child ? this.store()?.edges().of(child)?.remote?.rules : undefined
  }

  /**
   * `whole`: its process hasn't heard a note before (new, compacted, a send failed), so every Fin is described. `forgot`:
   * its harness compacted or rewound since the note last went, so the roster rides this prompt whoever's it is.
   */
  frontDoor(conversation: string, request: Pick<LiveRequest, "actor"> & Partial<Pick<LiveRequest, "id" | "nativeDelivery">>, includeGuidance = true, whole = false, forgot = false, reminders?: ReminderCadence): string[] {
    const order = request.actor && request.actor.kind !== "person" ? agentMessageOrder(this.deps.live.snapshot(conversation), request.id, (session) => this.store()?.sessionPlacement(session)?.thread ?? session) : []
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread) return order
    const rules = request.actor && request.actor.kind !== "person" ? order : []
    const open = store.edges().children(thread).filter((edge) => !edge.closedAt)
    this.index.sync()
    const pending = this.owed.reportReminders(thread, open, reminders)
    const person = !request.actor || request.actor.kind === "person"
    const now = this.now()
    // The roster goes before the person's words, and once before anything else after its harness compacted or rewound
    // its history: a digest after a compaction otherwise reaches an Apex that no longer holds its Fins' picture.
    const roster = person || (forgot && open.length > 0)
    const acting = roster ? store.pendingActionThreads() : undefined
    const door = roster ? frontDoorNote(open.map((edge) => this.engine.frontDoorChild(edge, false, acting)), now, person && includeGuidance, whole ? undefined : this.doorSaid.get(conversation)) : []
    // On the marks' own clock: every change this note read came before it.
    if (roster && open.length) this.doorSaid.set(conversation, this.changes.tick(now))
    // A deliberate Apex reads its plan and what needs the person at every turn's start, whoever's message starts it.
    const apex = this.engine.apexes()?.turnLines(conversation, whole || forgot) ?? []
    const unwaited = this.unwaited.take(conversation)
    // A worker Fin has its one piece of work; new work comes to who leads, or could.
    const room = person && (open.length > 0 || !store.edges().of(thread)) ? this.contextNote(conversation) : undefined
    const harness = this.deps.live.session(conversation)?.harness
    if (harness) this.kept?.prompted(conversation, harness)
    const kept = request.nativeDelivery && this.kept?.take(conversation, request.nativeDelivery.attemptId)
    const lines = [...rules, ...(kept ? kept.split("\n") : []), ...apex, ...door, ...this.landings.news(conversation), ...this.upkeep.news(conversation), ...(roster ? this.finMessages.peersSaid.take(thread) : []), ...pending, ...this.owed.owedReminder(conversation), ...this.messages.fyiNote(conversation), ...(unwaited ? [unwaited] : []), ...(room ? [room] : [])]
    hostLog("agents", "front door", { conversation, children: open.length, chars: lines.reduce((sum, line) => sum + line.length + 1, 0) })
    return lines
  }

  /** A conversation's context as `agents_status` says it. */
  contextOf(conversation: string): AgentsStatus["context"] {
    const session = this.deps.live.session(conversation)
    return session ? this.deps.contextRoom?.now(session) : undefined
  }

  /**
   * Said once to a Thread near where its harness compacts, or whose harness just did, ahead of new work: a standing
   * lean says the same from the start (`ORCHESTRATION_INSTRUCTIONS`), and nothing depends on this. Nothing of what's
   * left where no compaction of that harness and model has been seen.
   */
  private contextNote(conversation: string): string | undefined {
    const session = this.deps.live.session(conversation)
    const left = session ? this.deps.contextRoom?.near(session) : undefined
    if (left === undefined) this.nearTold.delete(conversation)
    if (this.justCompacted.delete(conversation)) return contextLine()
    if (left === undefined || this.nearTold.has(conversation)) return undefined
    this.nearTold.add(conversation)
    return contextLine(left)
  }

  forgetUnwaited(conversation: string): void {
    this.unwaited.forget(conversation)
  }

  /**
   * A turn that ended with an app check, a wait's command, a device's command or transfer, or a Fin that never wakes it still running,
   * and no wait of its agent's armed: what it left is said once at its next turn's start (`UnwaitedWork`). A Fin under
   * the default `wake` isn't counted: its result wakes its Apex anyway. Nothing is read that the turn's end doesn't
   * already hold, but the conversation's check runs.
   */
  async leftUnwaited(conversation: string): Promise<void> {
    const store = this.store()
    const thread = store?.journalPlacement(conversation)?.thread
    if (!store || !thread || this.deps.archived?.(conversation)) return
    const agentWaits = () => {
      const armed = store.armedTurnWaitOf(conversation)
      return armed !== undefined && armed.armedBy !== "mako"
    }
    if (agentWaits()) return
    const fins = store.edges().children(thread).flatMap((edge): LeftWork[] => {
      if (edge.closedAt !== undefined || edge.asked.wake !== "never" || edge.asked.mode === "wait") return []
      const group = childGroup(this.states.stateOf(edge))
      if (group !== "working" && group !== "queued") return []
      return [{ key: `fin:${edge.child}:${this.index.latest.get(edge.child)?.id ?? "start"}`, words: `fin:${edge.name}, started with wake: never (wait on {fin: "${edge.name}"})` }]
    })
    // What's held already is kept at once, so a next turn dispatched straight after hears it; the checks follow.
    const held = [...this.deps.deviceWork?.(conversation) ?? [], ...this.waitScripts.left(conversation), ...fins]
    if (held.length) this.unwaited.left(conversation, held)
    const checks = await this.deps.checksUnderWay?.(conversation).catch(() => []) ?? []
    // A wait armed while the check was read covers what the turn left.
    if (checks.length && !agentWaits())
      this.unwaited.left(conversation, checks.map((check) => ({ key: `check:${check.tier}:${check.since}`, words: `the ${check.tier} app check (wait on {check: "${check.tier}"})` })))
  }

  /** Its harness compacted a conversation's context: its notes take what it was told, and it hears what they held (`KeptNotes`). */
  compacted(conversation: string, how: "said" | "seen"): void {
    this.justCompacted.add(conversation)
    this.kept?.compacted(conversation, how)
  }

  /** What a compacted conversation has to hear of its notes, once: on its next tool call, else with its next message. */
  keptNotes(conversation: string, binding: string) {
    return this.kept?.hook(conversation, binding)
  }

  keptNotesAnswered(conversation: string, attempt: string): void {
    this.kept?.answered(conversation, attempt)
  }
}
