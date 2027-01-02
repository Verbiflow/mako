import { duplicate, waitDigest, waitInputError } from "./wait-admission.js"
import { isTurnStart, liveToolFinished } from "@mako/sessions/live-content"
import { identifyTool } from "@mako/sessions/tool-identity"
import { hostLog } from "../base/host-log.js"
import { WAIT_LIMIT_MS } from "../contracts/agent-tools.js"
import { pullKey, pullRef, reportPhase, FIN_WORD, type AgentCaller, type Report, edgeStopped } from "../contracts/agents.js"
import { childGroup, childLine, childStateOf, QUIET_MS, stoodFor } from "../contracts/children.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import { isBackgroundProcess } from "../contracts/native-agents.js"
import { heldWork } from "../contracts/background-work.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import type { ThreadStore } from "../threads/index.js"
import { testRunReceipt } from "./fin-requirements.js"
import { namedUuid } from "./cloud-moves.js"
import { MET_WORDS_MAX, type PullWaits } from "./agent-pull-waits.js"
import type { QuietWatch } from "./fin-quiet.js"
import { clipped } from "./agent-tool-compact.js"
import { type TurnWaits, turnWaitId } from "./turn-waits.js"
import { isWaitScript, scriptsOf, type WaitScripts, type PreparedScripts } from "./wait-scripts.js"
import { commandWords } from "../contracts/wait-commands.js"
import { SHIVER_STEPS_MAX, SHIVER_WAIT, shiverWaitNote, shiverWaitSeconds, metLines, turnWaitItemKey, turnWaitItemWords, turnWaitDescription, turnWaitLine, turnWaitMovedNote, WAIT_CONDITION_LIFE_S, type ShiverFin, type TurnWait, type TurnWaitCancel, type TurnWaitItem, type TurnWaitLine, type TurnWaitMet } from "../contracts/turn-waits.js"
import { AFTER_WAIT, guessesWork, type TurnWaitInput, type TurnWaitResult } from "../contracts/thread-tools.js"
import { randomUUID } from "node:crypto"
import { NO_CHECKS_MS, PULL_READ_FAILED_MS, pullStandingOutcome, pullWakeNote } from "../contracts/pull-waits.js"
import { type PollReading, turnOf } from "../base/poll-answers.js"
import { AFTER_WAIT_TIMEOUT, FINS_WAKE, unchangedNext } from "../contracts/poll-words.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { Apex } from "./queued-starts.js"
import { isTurnWaitNote, TURN_WAIT_ACTOR } from "./fin-requests.js"
import { unknownFin } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { FinCallers } from "./fin-callers.js"
import type { FinDeliveries } from "./fin-deliveries.js"
import type { FinTurns } from "./fin-turns.js"

type RunWait = Extract<TurnWaitItem, { kind: "test-run" }>

/** The Shiver check-in's wait ID seed (`turn_waits.id`), as stored since before the Shiver was named: kept for its stored IDs. */
const SHIVER_WAIT_KEY = "crew"

/** Whether a message is Mako's note of a pull request's outcome. */
function isPullNote(request: Pick<LiveRequest, "actor">): boolean {
  return request.actor?.kind === "service" && request.actor.name === "pull-watch"
}

/** The Fins a wait leaves out: with no result coming from them, what reads one or gives it work. */
function idleWords(names: readonly string[]): string {
  return `${names.join(", ")} ${names.length === 1 ? "isn't" : "aren't"} at work, so no result is coming: read ${names.length === 1 ? "its report" : "their reports"} with agents_read, or send work with agents_send.`
}

/** What `FinWaits` asks of the parts of the engine built on it. */
interface FinWaitsEngine {
  pollReading(apex: Apex, call: string, facts: string, now: number): PollReading
}

/** What `FinWaits` is built on. */
interface FinWaitsParts {
  deps: Pick<AgentsDeps, "archived" | "commandAsk" | "leftServers" | "live" | "quietMs" | "watchCheck" | "watchDeviceAsk">
  store: () => ThreadStore | undefined
  now: () => number
  quiet: QuietWatch
  pullWaits: PullWaits
  turnWaits: TurnWaits
  waitScripts: WaitScripts
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  deliveries: FinDeliveries
  turns: FinTurns
  engine: FinWaitsEngine
}

type WatchedItem = Extract<TurnWaitItem, { kind: "check" | "device" }>

/** Until arm returns, the callbacks write directly into its initial facts. Only a fresh row takes ownership. */
class WaitEvents {
  readonly controller = new AbortController()
  id?: string

  [Symbol.dispose](): void {
    if (!this.id) this.controller.abort()
  }
}

/** `wait`: what a turn waits on, when each item is met, and the one note that wakes it. Mako's own check-in on a Shiver is one of them. */
export class FinWaits {
  private readonly starting = new Map<string, { digest: string; result: Promise<TurnWaitResult> }>()
  private readonly deps: FinWaitsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly quiet: QuietWatch
  private readonly pullWaits: PullWaits
  private readonly turnWaits: TurnWaits
  private readonly waitScripts: WaitScripts
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly deliveries: FinDeliveries
  private readonly turns: FinTurns
  private readonly engine: FinWaitsEngine
  private readonly shutdown = new AbortController()
  private readonly events = new Map<string, WaitEvents>()
  private readonly waiters = new Set<() => void>()

  constructor(parts: FinWaitsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.quiet = parts.quiet
    this.pullWaits = parts.pullWaits
    this.turnWaits = parts.turnWaits
    this.waitScripts = parts.waitScripts
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.deliveries = parts.deliveries
    this.turns = parts.turns
    this.engine = parts.engine
  }

  /** The conversation's armed wait as the person's waiting line reads it: what it waits on, each item met or not. */
  turnWaitLine(conversation: string): TurnWaitLine | undefined {
    const armed = this.store()?.armedTurnWaitOf(conversation)
    return armed && turnWaitLine(armed)
  }

  /**
   * The person's Stop waiting on the line they saw: that wait ends, waking no one. A wait that already ended, or a newer
   * one armed since, is left as it is, so a repeat stops nothing more. Answers whether it ended now or by them before.
   */
  stopWaiting(conversation: string, wait: string): boolean {
    const armed = this.store()?.armedTurnWaitOf(conversation)
    if (armed?.id !== wait) return this.store()?.turnWaitsOf(conversation).find((held) => held.id === wait)?.cancelled?.by === "person"
    return this.turnWaits.cancel(armed.id, "person")?.cancelled?.by === "person"
  }

  /**
   * An Apex whose turn ended with its Fins at work, and no wait of its own armed, waits for the Shiver: a check-in on its
   * Fins, made automatic. Each turn's end arms it again, replacing the last; a wait the agent arms replaces it. Their
   * reports still wake it as ever; at its time it hears how each one stands. It backs off: a turn its own note started,
   * with no report since, doubles the next (`shiverWaitSeconds`); any report, or a turn anyone else started, resets it.
   */
  shiverCheckIn(conversation: string, request: string): void {
    const store = this.store()
    if (!store || !this.rows.leadsFins(conversation) || this.deps.live.atWork(conversation) || this.deps.archived?.(conversation)) return
    const armed = store.armedTurnWaitOf(conversation)
    if (armed && armed.armedBy !== "mako") return
    if (!this.shiverAtWork(conversation).length) return
    const woke = store.turnWaitOfRequest(request)
    const step = woke?.armedBy === "mako" && !this.shiverReportedSince(conversation, woke.createdAt) ? Math.min((woke.crewStep ?? 0) + 1, SHIVER_STEPS_MAX) : 0
    this.armShiver(conversation, `${SHIVER_WAIT_KEY}\0${request}`, step)
  }

  private armShiver(conversation: string, clientKey: string, step: number): void {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (!thread) return
    this.turnWaits.arm({ conversation, thread, clientKey, description: SHIVER_WAIT, seconds: shiverWaitSeconds(step), armedBy: "mako", crewStep: step })
  }

  /**
   * Mako's check-in waits on a Shiver at work. Once none of the Thread's Fins is at work, queued or waiting on the
   * person, it has nothing left to check on: it fires now, as met, and passes quietly (`deliverWait`), so "Waiting for
   * the Shiver" leaves the transcript with the work it waited for rather than an hour or more later. Each Fin's result
   * woke its Apex already; a Fin set going again arms a new one at its Apex's next turn's end.
   */
  checkInsPast(thread: string): void {
    const store = this.store()
    if (!store) return
    for (const conversation of this.index.conversationsOfThread(thread)) {
      const armed = store.armedTurnWaitOf(conversation)
      if (armed?.armedBy !== "mako" || this.shiverAtWork(conversation).length) continue
      if (this.rows.roster(conversation).some((agent) => agent.child && childGroup(childStateOf(agent)) === "needs")) continue
      hostLog("waits", "Shiver check-in past: no Fin at work", { wait: armed.id, conversation })
      this.turnWaits.fireNow(armed.id)
    }
  }

  /** Whether any of the conversation's Fins reported since `at`: what resets the check-in's backoff. */
  private shiverReportedSince(conversation: string, at: number): boolean {
    return this.rows.roster(conversation).some((agent) => {
      const report = agent.child && this.index.latest.get(agent.child.thread)
      return report !== undefined && report.at >= at
    })
  }

  /** The conversation's Fins at work or about to start, as its Shiver check-in names them. */
  private shiverAtWork(conversation: string): ShiverFin[] {
    if (!this.index.showsFins(conversation)) return []
    const now = this.now()
    return this.rows.roster(conversation).flatMap((agent): ShiverFin[] => {
      if (!agent.child) return []
      const state = childStateOf(agent)
      const group = childGroup(state)
      if (group !== "working" && group !== "queued") return []
      const last = this.quiet.lastActivity(agent.child.thread) ?? (group === "working" ? agent.since : undefined)
      return [{ name: agent.child.name ?? agent.title, line: childLine(state, now) ?? "At work", ...(last !== undefined && { quietMs: now - last }) }]
    })
  }

  /** At a request's handoff: a pull request's note goes only while its wait holds, and is retired once it doesn't. */
  admits(conversation: string, request: Pick<LiveRequest, "id" | "actor">): boolean {
    if (isTurnWaitNote(request)) return this.turnWaits.admits(request.id, wait => this.inScope(wait)) && !this.turns.reportAskAnswered(conversation, request)
    if (!isPullNote(request)) return true
    const child = this.index.childOfConversation(conversation)
    const kept = child ? this.store()?.pullWakeOfRequest(child, request.id) : undefined
    if (!kept || kept.obsolete !== undefined) return false
    if (this.pullWaits.holds(kept.child, kept.report, kept.pull)) return true
    this.pullWaits.retireWake(kept)
    return false
  }

  /**
   * `wait`: a turn's wait (`contracts/turn-waits.ts`), started, cancelled or read. An agent waits in its own Thread on
   * its Fins, pull requests, commands, conditions and a time; one that could never end is refused (a Fin stopped or
   * finished, a pull request closed, or merged when it waits for checks or a review). It's kept in the Thread store and
   * wakes the Thread once.
   */
  async turnWait(caller: AgentCaller, input: TurnWaitInput): Promise<TurnWaitResult> {
    const store = this.store()
    if (!store) return { refused: "unavailable", why: "Waits need the Thread store, which didn't open on this host." }
    const apex = caller.kind === "person" ? undefined : this.callers.apexOf(caller)
    if (apex && "refused" in apex) return { refused: "no-thread", why: apex.why }
    if (apex?.conversation && input.conversation && input.conversation !== apex.conversation) return { refused: "not-yours", why: "An agent waits in its own Thread: leave conversation out." }
    const conversation = apex?.conversation ?? input.conversation
    if (!conversation) return { refused: "no-thread", why: "Name the conversation that waits (--conversation), or call it from a Thread's shell, where MAKO_SESSION_ID names it." }
    const thread = apex?.thread ?? store.journalPlacement(conversation)?.thread
    if (!thread) return { refused: "no-thread", why: "Mako doesn't know that conversation here." }
    const why = waitInputError(input)
    if (why) return { refused: "invalid", why }
    const action = input.action ?? "start"
    if (action === "hold") return this.hold(caller, input)
    if (action === "list") {
      const armed = store.armedTurnWaitOf(conversation)
      const line = armed ? turnWaitLine(armed) : undefined
      return { outcome: "listed", ...(line && { wait: { id: line.wait, description: line.description, waitsOn: line.items.map((item) => ({ what: item.words, met: item.met })), returnWhen: line.returnWhen, ...(line.endsBy !== undefined && { endsBy: new Date(line.endsBy).toISOString() }) } }) }
    }
    if (action === "cancel") {
      const armed = store.armedTurnWaitOf(conversation)
      const stopped = armed?.items.filter((item) => item.kind === "process" && armed.met[turnWaitItemKey(item)] === undefined).map(turnWaitItemWords)
      if (armed) this.turnWaits.cancel(armed.id, caller.kind === "person" ? "person" : "agent")
      this.deps.commandAsk?.retire(conversation)
      return { outcome: "cancelled", ...(armed && { wait: armed.id }), ...(stopped?.length && { stopped }) }
    }
    const scripts = scriptsOf(input.on ?? [])
    if (scripts.length && caller.kind !== "agent") return { refused: "access", why: "Only a Thread's own agent waits on a command or a condition: call it from its mako tools, or from its shell." }
    return this.startOnce(caller, apex, { conversation, thread }, input, store)
  }

  /** Join in-flight work only. The store owns retries after this call, including after a host exit. */
  private async startOnce(caller: AgentCaller, apex: Apex | undefined, place: { conversation: string; thread: string }, input: TurnWaitInput, store: ThreadStore, allowed = false): Promise<TurnWaitResult> {
    if (input.clientKey === undefined) return this.startWait(caller, apex, place, input, allowed)
    const id = turnWaitId(place.conversation, input.clientKey)
    const digest = waitDigest(input)
    const conflict = { refused: "invalid", why: "This clientKey belongs to a different wait. Use the original request to retry it." } as const
    const running = this.starting.get(id)
    if (running) return running.digest === digest ? running.result : conflict
    const replay = (): TurnWaitResult | undefined => {
      const start = store.waitStart(id)
      if (start && start.digest !== digest) return conflict
      const wait = store.turnWait(id)
      if (wait) return this.waitResult(wait, [], [])
      if (start?.answer) return start.answer
      if (!start?.dispatched) return undefined
      const jobs = start.jobs.map((job) => JSON.stringify(job)).join(", ")
      return { refused: "failed", why: `Command outcome unknown. Do not run it again. ${jobs ? `Check known jobs with wait on ${jobs}. ` : ""}Inspect the command's effects before continuing.` }
    }
    const known = replay()
    if (known) return known
    let dispatched = false
    const result = Promise.resolve().then(async () => {
      try {
        const answer = await this.startWait(caller, apex, place, input, allowed, {
          reserve: (dispatch) => {
            if (!store.reserveWaitStart(id, digest, dispatch)) return replay() ?? conflict
            dispatched = dispatch
          },
          started: (item) => store.recordWaitJob(id, item),
        })
        if ("outcome" in answer && answer.outcome === "already-done") store.finishWaitStart(id, answer)
        if (dispatched && "refused" in answer) {
          const status = replay()
          if (status && "refused" in status) return { ...answer, why: `${answer.why} ${status.why}` }
        }
        return answer
      } catch (error) {
        if (!dispatched) throw error
        return replay() ?? { refused: "failed" as const, why: "Command outcome unknown. Check its effects. Do not run it again." }
      }
    })
    this.starting.set(id, { digest, result })
    try {
      return await result
    } finally {
      this.starting.delete(id)
    }
  }

  /**
   * The person allowed what a wait asked to run (`commandAsk`): it runs and the wait is armed, as its agent's own call
   * would. Its agent, whose turn has ended, hears only what the wait itself won't tell it: that it's over already, or
   * why it couldn't be armed.
   */
  async waitAllowed(conversation: string, ask: string, call: string): Promise<void> {
    const store = this.store()
    const placed = store?.journalPlacement(conversation)
    if (!store || !placed) throw new Error("Mako doesn't know that conversation here.")
    const caller: AgentCaller = { kind: "agent", session: placed.session }
    const [, wait] = hostCallSchema("mako:turn-wait").parse([caller, JSON.parse(call)])
    const apex = this.callers.apexOf(caller)
    const why = waitInputError(wait)
    const answer = "refused" in apex ? apex : why ? { refused: "invalid", why } : await this.startOnce(caller, apex, { conversation, thread: placed.thread }, { ...wait, clientKey: wait.clientKey ?? ask }, store, true)
    const said = `"${wait.description ?? "your wait"}"`
    if ("refused" in answer) await this.deliveries.noteFromMako(conversation, namedUuid(`mako wait asked\0${ask}\0refused`), `Mako: the person allowed ${said}, and it couldn't start: ${answer.why}`)
    else if (answer.outcome === "already-done") await this.deliveries.noteFromMako(conversation, namedUuid(`mako wait asked\0${ask}\0done`), `Mako: the person allowed ${said}, and it's over already.\n${answer.met.join("\n")}`)
  }

  /** The person didn't allow what a wait asked to run: nothing ran, and its agent hears so. */
  async waitDeclined(conversation: string, ask: string, commands: readonly string[]): Promise<void> {
    await this.deliveries.noteFromMako(conversation, namedUuid(`mako wait asked\0${ask}\0declined`), `Mako: the person didn't allow ${commands.map((command) => `“${commandWords(command)}”`).join(", ")}, so nothing ran and nothing waits. Go on without it, or ask them.`)
  }

  /** Arms a start's wait, running what it names once the rest of it stands. `allowed`: the person allowed what it runs. */
  private async startWait(caller: AgentCaller, apex: Apex | undefined, { conversation, thread }: { conversation: string; thread: string }, input: TurnWaitInput, allowed: boolean, receipt?: {
    reserve(dispatch: boolean): TurnWaitResult | undefined
    started(item: { job: string; device?: string }): void
  }): Promise<TurnWaitResult> {
    // A check or PR read can outlive the turn that made the call. Never lend its wait to a later turn.
    const originRequest = caller.kind === "agent" ? turnOf(this.deps.live.held(conversation)?.requests) : undefined
    const since = this.now()
    // Resolve Fins before any reads, then check them again just before arming in case one ended meanwhile.
    const met: Record<string, TurnWaitMet> = {}
    const asked = input.on ?? []
    const found = new Map<number, TurnWaitItem>()
    for (const on of asked) {
      if (!("sibling" in on)) continue
      if (asked.length !== 1 || !on.clientKey || on.clientKey.length > 200 || !on.testRun || on.testRun.length > 512)
        return { refused: "invalid", why: "Wait on one sibling with its exact report key and test run ref." }
      const pair = apex && this.callers.siblingIn(apex, on.sibling)
      if (!pair || apex?.away) return { refused: "unknown-fin", why: "Name another local Fin of the same Thread." }
      const { own, edge } = pair
      const item: RunWait = { kind: "test-run", parent: own.parent, child: edge.child, name: edge.name,
        source: edge.op, recipient: own.op, clientKey: on.clientKey, ref: on.testRun }
      if (!this.sameSiblings(thread, item)) return { refused: "access", why: "Both Fins must still belong to the same local Thread." }
      found.set(0, item)
      const words = this.runOutcome(item)
      if (words) met[turnWaitItemKey(item)] = { at: this.now(), words }
    }
    let at: number | undefined
    if (input.at !== undefined) {
      at = Date.parse(input.at)
      if (!Number.isFinite(at)) return { refused: "invalid", why: `${input.at} isn't a time: give it as ISO 8601, such as 2026-11-16T09:00:00-08:00.` }
    }
    const scripts = scriptsOf(asked)
    // One tried until it passes always has an end, so one that never does still wakes its agent.
    const seconds = input.seconds ?? (at === undefined && scripts.some(([, on]) => "passes" in on) ? WAIT_CONDITION_LIFE_S : undefined)
    const description = input.description ?? ""
    const planned = this.waitNames(apex, asked, found)
    if ("refused" in planned) return planned
    const refused = this.turnWaits.refusal({ description, ...(seconds !== undefined && { seconds }), ...(at !== undefined && { at }) }, asked.length)
    if (refused) return refused
    const twice = scripts.find(([, on]) => "run" in on && on.device === undefined && this.runsInShell(conversation, on.run))?.[1]
    if (twice && "run" in twice) return { refused: "invalid", why: `“${commandWords(twice.run)}” is running already, started in your shell, so it wasn't started again. Stop that one first and call this again, or wait with {passes: "<script>"} on what it leaves.` }
    const checked = scripts.length ? await this.waitScripts.check(conversation, scripts, allowed) : undefined
    if (checked && "refused" in checked) return checked
    const stopped = { refused: "unavailable", why: "The host stopped during setup. Verify the wait and any command outcomes before continuing." } as const
    if (this.shutdown.signal.aborted) return stopped
    using events = new WaitEvents()
    // Register every local check before a device read can outlive its run. Keep the caller's display order.
    const checks = asked.flatMap((on, index) => {
      if (!("check" in on)) return []
      const item: WatchedItem = { kind: "check", tier: on.check, ...(on.target && { target: on.target }) }
      found.set(index, item)
      return [this.observe(conversation, item, events, met)]
    })
    if (checks.length) {
      const refusal = (await Promise.all(checks)).find(result => result !== undefined)
      if (refusal) return refusal
      if (this.shutdown.signal.aborted) return stopped
    }
    for (const [index, on] of asked.entries()) {
      if (!("ask" in on)) continue
      const item: WatchedItem = { kind: "device", device: on.device, ask: on.ask }
      const refusal = await this.observe(conversation, item, events, met)
      if (this.shutdown.signal.aborted) return stopped
      if (refusal) return refusal
      found.set(index, item)
    }
    const notices: string[] = []
    for (const [index, on] of asked.entries()) {
      if (!("pull" in on)) continue
      const ref = pullRef(on.pull)
      if (!ref) return { refused: "invalid", why: `${on.pull} isn't a pull request: name it as owner/name#412, #412 or its URL.` }
      const item: Extract<TurnWaitItem, { kind: "pull" }> = { kind: "pull", pull: pullKey(ref), ...(on.until && { until: on.until }) }
      // A review during another lookup counts, even if it predates the eventual arm.
      if (!on.until || on.until === "review") item.since = since
      const reading = await this.pullWaits.readOnce(item, conversation)
      if (this.shutdown.signal.aborted) return stopped
      if (reading === "unavailable") return { refused: "unavailable", why: `This host can't watch ${item.pull}. Read its state with pull_request_status and number ${ref.number}.` }
      if (!reading) notices.push(`Couldn't read ${item.pull}. Mako retries and reports an unknown outcome after ${PULL_READ_FAILED_MS / 60_000} minutes of continuous read failures.`)
      else if (reading.state === "open" && !reading.checks.length && (!item.until || item.until === "checks"))
        notices.push(`No checks yet on ${item.pull}. Mako reports missing checks after ${NO_CHECKS_MS / 60_000} minutes on the same head.`)
      if (reading?.state === "closed") return { refused: "never", why: `${item.pull} was closed without merging. Check the replacement PR before waiting again.` }
      if (reading?.state === "merged") {
        if (item.until !== "merge") return { refused: "never", why: `${item.pull} is merged already. Remove it from the wait and continue.` }
        met[turnWaitItemKey(item)] = { at: this.now(), words: "merged" }
      }
      // Out of the merge queue with nothing to put it back: a wait for its merge would never end by itself, so the
      // agent hears so now, with the queue's reason, instead of waiting on it.
      const standing = reading ? pullStandingOutcome(reading, item.until) : undefined
      if (reading && standing) met[turnWaitItemKey(item)] = { at: this.now(), words: clipped(pullWakeNote(item.pull, reading.url, standing).slice(`Mako: PR ${item.pull} `.length), MET_WORDS_MAX) }
      found.set(index, item)
    }
    const expired = this.turnWaits.refusal({ description, seconds, at }, asked.length)
    if (expired) return expired
    if (checked && !this.waitScripts.sameAccess(conversation, checked.tier)) return { refused: "access", why: "The Thread's access changed during the wait request. Check its access and try again." }
    const replay = receipt?.reserve(!!checked && !checked.ask)
    if (replay) return replay
    let prepared: PreparedScripts | undefined
    if (checked) {
      if (checked.ask) {
        if (!this.deps.commandAsk) return { refused: "access", why: "This Thread's access asks before a command, and this host can't ask for a wait's: run it in your shell instead." }
        return { outcome: "asked", ask: this.deps.commandAsk.raise(conversation, { kind: "command", why: description, commands: checked.ask, wait: JSON.stringify(input) }), next: AFTER_WAIT.asked }
      }
      const running = await this.waitScripts.prepare(conversation, thread, checked, { allowed, description, signal: this.shutdown.signal, started: receipt?.started })
      if ("refused" in running) return running
      prepared = running
      for (const [index, item] of running.items) found.set(index, item)
      Object.assign(met, running.met)
    }
    if (this.shutdown.signal.aborted) {
      await prepared?.abandon()
      return stopped
    }
    const named = this.waitNames(apex, asked, found)
    if ("refused" in named) {
      await prepared?.abandon()
      return named
    }
    const { items, idle } = named
    // A wait on the same checks Mako waits on for the rest of a run (`armSettles`) keeps its head: the failure it heard
    // already doesn't wake it again.
    const settling = this.store()?.armedTurnWaitOf(conversation)
    const failedOn = settling?.failedOn !== undefined && items.some((item) => item.kind === "pull" && item.until === "checks" && settling.items.some((each) => each.kind === "pull" && each.pull === item.pull)) ? settling.failedOn : undefined
    const armed = this.turnWaits.arm({
      conversation,
      thread,
      originRequest,
      // Without a key a start can't be told from its retry, so it's a wait of its own.
      clientKey: input.clientKey ?? randomUUID(),
      description,
      items,
      ...(input.returnWhen && { returnWhen: input.returnWhen }),
      ...(seconds !== undefined && { seconds }),
      ...(at !== undefined && { at }),
      ...(failedOn !== undefined && { failedOn }),
      met,
    })
    if ("refused" in armed) {
      await prepared?.abandon()
      return { refused: armed.refused, why: armed.why }
    }
    if ("alreadyDone" in armed) {
      const said = items.flatMap((item): string[] => {
        const over = armed.met[turnWaitItemKey(item)]
        if (over) return isWaitScript(item) ? metLines([[item, over]]) : [over.words]
        return item.kind === "process" ? [`${turnWaitItemWords(item)} is still running: wait on {job: "${item.job}"${item.device ? `, device: "${item.device}"` : ""}}.`] : []
      })
      return { outcome: "already-done", met: said, next: AFTER_WAIT.alreadyDone }
    }
    hostLog("agents", "turn wait", { conversation, wait: armed.wait.id, items: items.length, existed: armed.existed })
    if (!armed.existed && items.some((item) => item.kind === "device" || item.kind === "check")) {
      events.id = armed.wait.id
      this.events.set(conversation, events)
    }
    if (prepared) this.waitScripts.watch(armed.wait)
    const result = this.waitResult(armed.wait, armed.replaced, idle, !items.length && caller.kind === "agent" && guessesWork(description))
    if (!armed.existed && notices.length && "outcome" in result && result.outcome === "armed") result.next += ` ${notices.join(" ")}`
    return result
  }

  private waitResult(wait: TurnWait, replaced: readonly TurnWait[], idle: readonly string[], guessed = false): TurnWaitResult {
    // The store keeps a keyed wait after it ends. A retry must never promise a wake that can't happen.
    if (wait.state === "cancelled" || wait.cancelled) return { outcome: "cancelled", wait: wait.id }
    if (wait.state === "fired") return {
      outcome: "already-done",
      met: metLines(wait.items.flatMap((item) => {
        const met = wait.met[turnWaitItemKey(item)]
        return met ? [[item, met] as const] : []
      })),
      next: wait.fired?.why === "time" ? "The deadline passed. Continue now and check any unfinished work." : "This wait already fired. Continue now.",
    }
    return {
      outcome: "armed",
      wait: wait.id,
      waitsOn: wait.items.map(turnWaitItemWords),
      ...(wait.endsBy !== undefined && { endsBy: new Date(wait.endsBy).toISOString() }),
      ...(replaced.length && { replaced: replaced.map(turnWaitDescription) }),
      ...(idle.length && { notWaitedOn: [idleWords(idle)] }),
      next: guessed ? AFTER_WAIT.guessed : AFTER_WAIT.armed,
    }
  }

  /**
   * The things a wait names in their order, `found` holding those read already, its Fins looked up now. A Fin with no
   * result coming is left out of a wait on other things, which goes on without it; alone, it's refused.
   */
  private waitNames(apex: Apex | undefined, asked: NonNullable<TurnWaitInput["on"]>, found: ReadonlyMap<number, TurnWaitItem>): Extract<TurnWaitResult, { refused: string }> | { items: TurnWaitItem[]; idle: string[] } {
    const items: TurnWaitItem[] = []
    const idle: string[] = []
    const fins = new Map<string, number>()
    for (const [index, on] of asked.entries()) {
      const item = found.get(index)
      if (item) items.push(item)
      if (!("fin" in on)) continue
      if (!apex) return { refused: "invalid", why: `Wait on a ${FIN_WORD} from its lead's own Thread.` }
      const edge = this.callers.resolve(apex, on.fin, false)
      if (!edge) return { refused: "unknown-fin", why: `${on.fin} isn't a ${FIN_WORD} of this Thread: agents_list names them.` }
      const first = fins.get(edge.child)
      if (first !== undefined) return { refused: "invalid", why: duplicate(first, index) }
      fins.set(edge.child, index)
      if (edge.closedAt !== undefined || this.states.stateOf(edge).kind === "ended") idle.push(edge.name)
      else items.push({ kind: "fin", fin: edge.child, name: edge.name })
    }
    return idle.length === asked.length && idle.length ? { refused: "never", why: idleWords(idle) } : { items, idle }
  }

  /** Each callback belongs to this registration, even when its replacement names the same tier or ask. */
  private async observe(conversation: string, item: WatchedItem, events: WaitEvents, met: Record<string, TurnWaitMet>) {
    const signal = AbortSignal.any([events.controller.signal, this.shutdown.signal])
    const key = turnWaitItemKey(item)
    let heard = false
    const end = (words: string) => {
      if (signal.aborted || heard) return
      heard = true
      if (events.id) this.turnWaits.met(events.id, item, words)
      else met[key] = { at: this.now(), words }
    }
    const watching = await (item.kind === "check"
      ? this.deps.watchCheck?.(conversation, item.tier, end, signal, item)
      : this.deps.watchDeviceAsk?.(conversation, item.device, item.ask, end, signal))?.catch(() => undefined)
    if (watching || heard) return
    if (watching === undefined) return { refused: "unavailable", why: item.kind === "device"
      ? `Can't read ask ${item.ask} on ${item.device}. Retry the wait on this ask when connected. Don't repeat the device action.`
      : `Can't observe ${turnWaitItemWords(item)}. Check app_status and retry the wait.` } as const
    return { refused: "never", why: item.kind === "device"
      ? `No pending ask ${item.ask} on ${item.device}. Verify the outcome before taking further action.`
      : `No active ${item.tier} check${item.target ? ` for ${item.target}` : ""}. Check app_status. If needed, start it with app_check ${JSON.stringify({ tier: item.tier, target: item.target })} and wait on that run.` } as const
  }

  /** Also called for replacements and automatic waits, which don't go through startWait. */
  settleEvents(conversation: string): void {
    const events = this.events.get(conversation)
    if (!events || this.store()?.armedTurnWaitOf(conversation)?.id === events.id) return
    events.controller.abort()
    this.events.delete(conversation)
  }

  stopEvents(): void {
    this.shutdown.abort()
    for (const events of this.events.values()) events.controller.abort()
    this.events.clear()
  }

  /**
   * Whether the conversation's agent has this very command running in its own shell: a call of this turn that hasn't
   * ended, or one its harness keeps in the background. Codex's models start a long command there first and name it to
   * `wait` as it goes on, which ran a build, or a deploy, twice.
   */
  private runsInShell(conversation: string, command: string): boolean {
    const held = this.deps.live.held(conversation)
    if (!held) return false
    const wanted = command.trim()
    if (heldWork(held.nativeAgents, this.now()).some((agent) => agent.detail?.trim() === wanted)) return true
    for (let index = held.blocks.length - 1; index >= 0; index -= 1) {
      const block = held.blocks[index]
      if (block?.type === "tool" && !liveToolFinished(block.status) &&
        identifyTool({ harness: held.session.harness, name: block.name, input: block.input, acpKind: block.toolKind, title: block.title }).command?.trim() === wanted) return true
      if (isTurnStart(block)) return false
    }
    return false
  }

  /**
   * A conversation's turn began. One its harness began itself, on a background command that ended since its agent armed
   * a wait on a time alone for such work ("Waiting for the tests"), is what that wait guessed at: the wait ends, so one
   * finished command wakes its agent once. A time that names no work stays, and so does a wait on something of its own.
   */
  turnStarted(conversation: string): void {
    const held = this.deps.live.held(conversation)
    if (!held || turnOf(held.requests) !== undefined) return
    const wait = this.store()?.armedTurnWaitOf(conversation)
    if (!wait || wait.items.length || wait.armedBy !== undefined || !guessesWork(wait.description)) return
    if (!held.nativeAgents?.agents.some((agent) => isBackgroundProcess(agent) && (agent.settledAt ?? 0) >= wait.createdAt)) return
    this.turnWaits.cancel(wait.id, "replaced")
  }

  /** What the armed waits wait on that this host watches itself, watched again as it starts: its end was the last host's to hear. */
  rewatchWaits(): void {
    for (const wait of this.store()?.armedTurnWaits() ?? []) {
      this.waitScripts.watch(wait)
      this.rewatch(wait, "while Mako was stopped")
    }
  }

  /** Watches a wait's app checks and asks on devices again; one that's gone was over `meanwhile`, which its wait hears. */
  private rewatch(wait: TurnWait, meanwhile: string): void {
    const receipt = wait.items[0]
    if (receipt?.kind === "test-run" && !wait.met[turnWaitItemKey(receipt)]) this.checkRun(wait, receipt)
    const items = wait.items.filter((item): item is WatchedItem =>
      (item.kind === "device" || item.kind === "check") && !wait.met[turnWaitItemKey(item)])
    if (!items.length || this.shutdown.signal.aborted) return
    this.events.get(wait.conversation)?.controller.abort()
    const events = new WaitEvents()
    events.id = wait.id
    this.events.set(wait.conversation, events)
    for (const item of items) {
      if (events.controller.signal.aborted) break
      if (item.kind === "check" && item.startedAt === undefined) {
        this.turnWaits.met(wait.id, item, `The outcome of ${turnWaitItemWords(item)} is unknown. Verify the original run with app_status before continuing.`)
        continue
      }
      void this.observe(wait.conversation, item, events, wait.met).then((failure) => {
        if (!failure || events.controller.signal.aborted) return
        const words = failure.refused === "never" && item.kind === "check"
          ? `${turnWaitItemWords(item)} ended ${meanwhile}. Check app_status for its result.`
          : failure.why
        this.turnWaits.met(wait.id, item, words)
      })
    }
  }

  /**
   * The conversation's Thread is leaving this host (a move's handover): its waits end, and the notes that tell its agent
   * on arrival are answered, the same however often the handover is asked (`since`, the move's start).
   */
  waitsDeparting(conversation: string, since: number): string[] {
    const ended = this.turnWaits.departing(conversation, since)
    this.endWaits(conversation, "move")
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (thread) void this.deps.leftServers?.end({ thread }, "its Thread moved")
    return ended.map(turnWaitMovedNote)
  }

  /** The move that ended the conversation's waits didn't happen: they're armed again, and what they wait on watched again. */
  waitsStayed(conversation: string, since: number): void {
    for (const wait of this.turnWaits.stayed(conversation, since)) {
      this.waitScripts.watch(wait)
      this.rewatch(wait, "while this Thread was moving")
    }
  }

  /**
   * A turn wait's note into the conversation that waited, as Mako's words under the request it fired with: a Fin's
   * through `deliver` as a pull request's note goes, a Thread's own straight into its queue. `later` when the
   * conversation can't take it now: its next turn's end, or the next start, sends it (`TurnWaits.retry`, `start`).
   */
  async deliverWait(wait: TurnWait): Promise<"taken" | "later"> {
    const due = wait.fired
    if (!due) return "taken"
    if (!this.inScope(wait)) {
      this.turnWaits.cancel(wait.id, "stop")
      return "taken"
    }
    let fired = due
    // The Shiver check-in says how the Shiver stands as it's due, only once one of them has been quiet past QUIET_MS:
    // a Shiver still showing work is armed again at the same step, a turn under way ends by arming the next, and a Shiver
    // that finished has reported.
    if (wait.armedBy === "mako") {
      const shiver = this.shiverAtWork(wait.conversation)
      const reported = this.shiverReportedSince(wait.conversation, wait.createdAt)
      const quiet = !reported && shiver.some((fin) => fin.quietMs !== undefined && fin.quietMs >= (this.deps.quietMs ?? QUIET_MS))
      const busy = this.deps.live.atWork(wait.conversation)
      if (!shiver.length || busy || !quiet) {
        const why = !shiver.length ? "no Fin at work" : busy ? "at work" : reported ? "a Fin reported" : "the Shiver shows work"
        hostLog("waits", "Shiver check-in passed quietly", { wait: wait.id, conversation: wait.conversation, why })
        if (shiver.length && !busy) this.armShiver(wait.conversation, `${SHIVER_WAIT_KEY}\0${wait.id}\0again`, reported ? 0 : wait.crewStep ?? 0)
        return "taken"
      }
      fired = { ...due, text: shiverWaitNote(shiver, stoodFor, shiverWaitSeconds(wait.crewStep ?? 0)) }
    }
    const child = this.index.childOfConversation(wait.conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    // A Fin stopped or archived since its wait fired never takes Mako's note (`sendInto`): held for the next start, it
    // was tried at every start for good, and would have arrived days late if the person ever opened it again. A stop
    // ends a Fin's waits (`threadStopped`); one that fired around the stop ends the same way.
    if (edge && (edgeStopped(edge) || this.deps.archived?.(wait.conversation))) {
      const by = this.deps.archived?.(wait.conversation) || edge.closedReason === "the person archived it" ? "archive" : "stop"
      this.turnWaits.cancel(wait.id, by)
      hostLog("agents", "turn wait note dropped", { wait: wait.id, why: `its ${FIN_WORD} was ${by === "archive" ? "archived" : "stopped"}` })
      return "taken"
    }
    if (edge) {
      const sent = await this.deliveries.deliver(edge, fired.request, fired.text, [], TURN_WAIT_ACTOR, "queue", true)
      if ("refused" in sent) {
        hostLog("agents", "turn wait note held", { wait: wait.id, refused: sent.refused })
        return "later"
      }
      return "taken"
    }
    const live = this.deps.live
    if (!live.session(wait.conversation) || this.deps.archived?.(wait.conversation)) return "later"
    if (live.held(wait.conversation)?.requests.some((request) => request.id === fired.request)) return "taken"
    live.submit(wait.conversation, fired.request, fired.text, [], undefined, undefined, undefined, TURN_WAIT_ACTOR)
    return "taken"
  }

  /**
   * The host came back (`watchWake`: a resume, an unlock, or the clock jumping over a sleep): a wait whose time came
   * meanwhile fires now, once, saying it's late; the timer it armed may have slept through it.
   */
  woke(): void {
    this.turnWaits.check()
  }

  /** Its Thread ended or left: the conversation's waits end, with the commands they run and what they asked to run. */
  endWaits(conversation: string, by: TurnWaitCancel): void {
    this.turnWaits.cancelOf(conversation, by)
    this.waitScripts.departed(conversation, by)
    this.deps.commandAsk?.retire(conversation)
  }

  /** Something a `wait` looks at moved, or the host goes: each looks again. */
  wakeWaiters(): void {
    for (const wake of this.waiters) wake()
  }

  private async hold(caller: AgentCaller, input: TurnWaitInput): Promise<TurnWaitResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    const store = this.store()!
    const children = (input.on ?? []).flatMap(item => "fin" in item ? [item.fin] : [])
    const named = children.map((child) => ({ child, edge: this.callers.resolve(apex, child, true) }))
    const missing = named.find(({ edge }) => !edge)
    if (missing) return unknownFin(missing.child)
    const edges = named.length ? named.flatMap(({ edge }) => edge ?? []) : store.edges().children(apex.thread)
    const after = input.after ?? 0
    const collect = () => edges.flatMap((edge) => store.reportsOf(edge.child, after).map((report) => ({ edge, report })))
      .sort((a, b) => a.report.at - b.report.at)
    let found = collect()
    let timedOut = false
    if (!found.length) {
      timedOut = await new Promise<boolean>((resolve) => {
        const wake = () => {
          found = collect()
          if (!found.length) return
          done(false)
        }
        const timer = setTimeout(() => done(true), Math.max(0, Math.min(input.seconds === undefined ? WAIT_LIMIT_MS : input.seconds * 1000, WAIT_LIMIT_MS)))
        const done = (out: boolean) => {
          clearTimeout(timer)
          this.waiters.delete(wake)
          resolve(out)
        }
        this.waiters.add(wake)
      })
    }
    const answer = {
      outcome: "held" as const,
      reports: found.map(({ edge, report }) => ({ child: edge.child, name: edge.name, status: report.status, line: reportPhase(report) ?? report.status, at: report.at })),
      cursor: found.at(-1)?.report.at ?? after,
      timedOut,
    }
    if (found.length) return answer
    // Its window held with nothing new: reports wake the caller without it. Again and again, it's told how long.
    const reading = this.engine.pollReading(apex, `wait hold ${edges.map((edge) => edge.child).sort().join(",")}`, String(after), this.now())
    if (reading.since === undefined) return { ...answer, next: AFTER_WAIT_TIMEOUT }
    hostLog("agents", "poll answered unchanged", { conversation: apex.conversation, tool: "wait hold", repeats: reading.repeats, since: reading.since })
    return { ...answer, unchangedSince: reading.since, next: unchangedNext("wait hold", reading.since, edges.filter((edge) => { const kind = this.states.stateOf(edge).kind; return kind === "working" || kind === "starting" || kind === "queued" }).map((edge) => edge.name), FINS_WAKE) }
  }

  /**
   * A Fin's result (done or failed) ends the wait it armed before it: what it waited for is moot once it says it's
   * finished. Left armed, its time came minutes later and woke the Fin for nothing, whose turn was then asked to report
   * and said its result again, which woke its Apex a second time. Mako's own Shiver check-in stays: it watches the Fins
   * this one leads. Answers what the ended wait was for, which the report's result says, so a Fin that still wants it
   * arms it again.
   */
  resultEndsWait(child: string, report: Report): string | undefined {
    if (report.status !== "done" && report.status !== "failed") return undefined
    const own = this.store()!.armedTurnWaits().filter((wait) => wait.thread === child && wait.armedBy === undefined && wait.createdAt <= report.at)
    const ended = own.flatMap((wait) => this.turnWaits.cancel(wait.id, "agent")?.cancelled ? [wait.description] : [])
    return ended.length ? ended.join("; ") : undefined
  }

  private inScope(wait: TurnWait): boolean {
    return wait.items.every(item => item.kind !== "test-run" || this.sameSiblings(wait.thread, item))
  }

  private sameSiblings(thread: string, item: RunWait): boolean {
    const edges = this.store()!.edges()
    const own = edges.of(thread)
    const source = edges.of(item.child)
    return thread !== item.child && own?.parent === item.parent && source?.parent === item.parent &&
      own.op === item.recipient && source.op === item.source &&
      !own.remote && !own.placed && !edgeStopped(own) && !source.remote && !source.placed
  }

  private runOutcome(item: RunWait): string | undefined {
    const store = this.store()!
    const source = store.edges().of(item.child)
    if (!source || edgeStopped(source)) return "stopped without release"
    const receipt = testRunReceipt(item.child, item, store)
    if (receipt) return "reported"
    if (receipt === null) return "report did not match, no release"
    if (this.states.stateOf(source).kind === "ended") return "ended without release"
    return undefined
  }

  private checkRun(wait: TurnWait, item: RunWait): void {
    if (!this.sameSiblings(wait.thread, item)) {
      this.turnWaits.cancel(wait.id, "stop")
      return
    }
    const words = this.runOutcome(item)
    if (words) this.turnWaits.met(wait.id, item, words)
  }

  /** Progress can meet a named receipt but never an ordinary child wait. */
  finMet(child: string, words?: string): void {
    for (const wait of this.store()?.armedTurnWaits() ?? []) {
      for (const item of wait.items) {
        if (item.kind === "test-run" && item.child === child) this.checkRun(wait, item)
        if (words && item.kind === "fin" && item.fin === child) this.turnWaits.met(wait.id, item, words)
      }
    }
  }
}
