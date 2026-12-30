import { constants } from "node:os"
import { z } from "zod"
import { durationText } from "@mako/sessions/events"
import { scrubRun } from "../base/diagnostic-output.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { AccessTier } from "../contracts/access.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import type { TurnWaitOn, TurnWaitResult, TurnWaitScript } from "../contracts/thread-tools.js"
import { routeShellCall, type CallThread } from "../contracts/native-calls.js"
import { commandWords, WAIT_COMMAND_MAX } from "../contracts/wait-commands.js"
import { turnWaitItemKey, WAIT_EVERY_S, type TurnWait, type TurnWaitCancel, type TurnWaitItem, type TurnWaitMet } from "../contracts/turn-waits.js"
import { pause, tail, type WaitRuns, type WaitTry } from "../workspaces/index.js"
import { clipped } from "./agent-tool-compact.js"
import type { LeftWork } from "./unwaited-work.js"
import { duplicate } from "./wait-admission.js"
import type { TurnWaits } from "./turn-waits.js"

/*
 * What a wait runs (`contracts/turn-waits.ts`): commands that go on past the turn (`process`) and scripts tried until
 * they pass (`condition`), here (`WaitRuns`) or on another of the person's devices, through the commands a Thread may
 * already run there (`RemoteControl`, whose person allows each below full access). Here a Thread runs no more than its
 * own shell would let it: on full access at once, on a tier that asks once the person allows the exact command
 * (`AgentAskGate`), and never on one that runs no commands. A condition asks its tier again before every try.
 */

type ProcessItem = Extract<TurnWaitItem, { kind: "process" }>
type ConditionItem = Extract<TurnWaitItem, { kind: "condition" }>
type ScriptItem = ProcessItem | ConditionItem

/** A command that ends this soon is answered in the turn that started it, which costs no wake. */
const QUICK_MS = 1_500
/** Tries in a row that couldn't run at all before a condition is given up on and its agent told. */
const BROKEN_TRIES = 3
/** The longest between two tries, unless the agent asked for longer. */
const EVERY_MOST_MS = 60_000
/** A device that can't be reached for this long ends the wait on it, saying so. */
const DEVICE_LOST_MS = 10 * 60_000
/** Between calls to a device that didn't answer. */
const DEVICE_AGAIN_MS = 5_000
/** The most often a condition is tried over the link to a device, in seconds. */
const DEVICE_EVERY_S = 10
/** How long one call to a device waits there for output or the end (`DeviceJobs`). */
const DEVICE_POLL_MS = 20_000
/** Tiers that run no commands, whoever allows them. */
const RUNS_NOTHING = new Set<AccessTier>(["plan", "chat", "deny"])
const MET_MAX = 400

/** What a device says of a command (`DeviceJobs`), as much as a wait reads. */
const JobReadSchema = z.lazy(() => z.object({ job: z.string(), next: z.number(), output: z.string(), running: z.boolean(), exitCode: z.number().nullish(), signal: z.string().nullish(), ms: z.number() }))
type JobRead = z.infer<typeof JobReadSchema>
/** A device's words for a job it no longer has: past its keeping, or Mako there started again. */
const JOB_GONE = /No such command of this Thread's here/

type Refused = Extract<TurnWaitResult, { refused: string }>
/** A command or script the person is asked to allow, whole. */
export interface WaitCommand { command: string; passes?: true; cwd: string }

/** What a wait runs, as it stands before the wait is armed: its items by place, those met, and what undoes its starts. */
export interface PreparedScripts { items: Map<number, ScriptItem>; met: Record<string, TurnWaitMet>; abandon(): Promise<void> }

interface CheckedScripts {
  tier: AccessTier | undefined
  ask?: WaitCommand[]
  jobs: Map<number, ScriptItem>
  commands: (readonly [number, Exclude<TurnWaitScript, { job: string }>])[]
}

export interface WaitScriptsDeps {
  waits(): Pick<TurnWaits, "met" | "fireNow">
  /** The wait as the store has it now. */
  wait(id: string): TurnWait | undefined
  calls(conversation: string, cwd: string): CallThread
  runs?(): WaitRuns | undefined
  /** One operation of the conversation's Thread on another of the person's devices (`RemoteControl.call`). */
  device?(conversation: string, device: string, command: JsonObject, signal: AbortSignal): Promise<JsonValue>
  tier(conversation: string): AccessTier | undefined
  cwd(conversation: string): string | undefined
  now(): number
  quickMs?: number
}

/** Whether an item is one a wait runs or follows a command for. */
export function isWaitScript(item: TurnWaitItem): item is ScriptItem {
  return item.kind === "process" || item.kind === "condition"
}

/** The scripts among what a wait names, each at its place. */
export function scriptsOf(on: readonly TurnWaitOn[]): (readonly [number, TurnWaitScript])[] {
  return on.flatMap((each, index) => ("run" in each || "passes" in each || "job" in each ? [[index, each] as const] : []))
}

export class WaitScripts {
  readonly #deps: WaitScriptsDeps
  /** The items being watched, by wait and item. */
  readonly #watching = new Map<string, { wait: string; conversation: string; item: ScriptItem; stop: AbortController }>()
  /** Each condition's last try, by wait and item: what a wait whose time ran out says of it. */
  readonly #lastTry = new Map<string, WaitTry>()

  constructor(deps: WaitScriptsDeps) {
    this.#deps = deps
  }

  sameAccess(conversation: string, tier: AccessTier | undefined): boolean {
    return tier === this.#deps.tier(conversation)
  }

  /**
   * Whether the conversation may wait on these, before any of it runs: refused with why, or the commands the person has
   * to allow first, or nothing when they may go. `allowed`: the person did.
   */
  async check(conversation: string, scripts: readonly (readonly [number, TurnWaitScript])[], allowed: boolean): Promise<Refused | CheckedScripts> {
    const tier = this.#deps.tier(conversation)
    const ask: WaitCommand[] = []
    const commands: CheckedScripts["commands"] = []
    const seen = new Map<string, number>()
    for (const [index, on] of scripts) {
      if ("job" in on) continue
      const command = "run" in on ? on.run : on.passes
      if (!command.trim()) return { refused: "invalid", why: "The command is empty." }
      if (command.length > WAIT_COMMAND_MAX) return { refused: "invalid", why: `A command is at most ${WAIT_COMMAND_MAX} characters: put it in a file and run that.` }
      if ("passes" in on && on.every !== undefined && !(on.every >= WAIT_EVERY_S.least && on.every <= WAIT_EVERY_S.most)) return { refused: "invalid", why: `every is ${WAIT_EVERY_S.least} to ${WAIT_EVERY_S.most} seconds.` }
      if (tier && RUNS_NOTHING.has(tier)) return { refused: "access", why: `This Thread's access (${tier}) runs no commands, so its waits run none either.` }
      if (on.device !== undefined) {
        if (!this.#deps.device) return { refused: "unavailable", why: "This host doesn't reach your other devices." }
        // The person there allows each call below full access, which a script tried over and over would ask each time.
        if ("passes" in on && tier !== "full") return { refused: "access", why: `Below full access the person on ${on.device} allows each command, so a script can't be tried there again and again. Use {run, device} with a command that ends when it's true.` }
        const route = routeShellCall({}, { command, background: true })
        if (route.kind === "deny") return { refused: "access", why: route.message }
        commands.push([index, on])
        continue
      }
      const runs = this.#deps.runs?.()
      if (!runs) return { refused: "unavailable", why: "This host runs no commands for a wait." }
      const base = this.#deps.cwd(conversation)
      if (!base) return { refused: "invalid", why: "This Thread has no folder here to run it in." }
      const found = await runs.folder(base, on.cwd)
      if ("why" in found) return { refused: "invalid", why: found.why }
      const route = routeShellCall(this.#deps.calls(conversation, base), { command, cwd: found.folder, background: true })
      if (route.kind === "deny") return { refused: "access", why: route.message }
      if ("run" in on) {
        const key = JSON.stringify([found.folder, command])
        const first = seen.get(key)
        if (first !== undefined) return { refused: "invalid", why: duplicate(first, index) }
        seen.set(key, index)
      } else if (found.folder.length > 4096) return { refused: "invalid", why: "The condition's folder path exceeds 4096 characters." }
      commands.push([index, { ...on, cwd: found.folder }])
      const wrong = await runs.syntax(command)
      if (wrong) return { refused: "invalid", why: `The shell can't read ${commandWords(scrubRun(command))}: ${wrong}` }
      ask.push({ command, cwd: found.folder, ...("passes" in on && { passes: true as const }) })
    }
    // Resolve every existing job before a condition or another command can run, regardless of input order.
    const jobs = new Map<number, ScriptItem>()
    for (const [index, on] of scripts) {
      if (!("job" in on)) continue
      const item = await this.#process(conversation, on)
      if ("refused" in item) return { ...item, why: `${item.why} Verify the job ID and device against the original result. Do not restart the command.` }
      jobs.set(index, item)
    }
    return { tier, jobs, commands, ...(!allowed && tier !== "full" && ask.length && { ask }) }
  }

  /**
   * Tries each condition once and starts each command, after `check` let them go: what the wait names, and what's met
   * already. A script that can't run is refused with its error now, before any command starts.
   */
  async prepare(conversation: string, thread: string, checked: CheckedScripts, options: { allowed: boolean; description: string; signal?: AbortSignal; started?(item: ProcessItem): void }): Promise<Refused | PreparedScripts> {
    const { jobs: items, commands: scripts } = checked
    const met: Record<string, TurnWaitMet> = {}
    const began = this.#deps.now()
    const signal = options.signal ?? new AbortController().signal
    const tried = await Promise.all(scripts.flatMap(([index, on]) => ("passes" in on ? [(async () => {
      const item: ConditionItem = {
        kind: "condition",
        script: on.passes,
        said: scrubRun(on.passes).slice(0, WAIT_COMMAND_MAX),
        every: on.device === undefined ? on.every ?? WAIT_EVERY_S.usual : Math.max(on.every ?? 0, DEVICE_EVERY_S),
        ...(on.device && { device: on.device }),
        ...(on.cwd && { cwd: on.cwd }),
        ...(options.allowed && { allowed: true as const }),
      }
      return { index, item, first: await this.#attempt(conversation, item, signal) }
    })()] : [])))
    for (const { index, item, first } of tried) {
      if (first.outcome === "broken") return { refused: "failed", why: `${conditionWords(item)} couldn't run, so nothing waits on it: ${first.words}.${first.output ? `\n${first.output}` : ""}` }
      items.set(index, item)
      if (first.outcome === "passed") met[turnWaitItemKey(item)] = { at: this.#deps.now(), words: "it passes already", ...(first.output && { output: first.output }) }
    }
    const started: ProcessItem[] = []
    const abandon = async () => { await Promise.all(started.map((item) => this.#stop(conversation, item, "the wait it was started for couldn't be armed"))) }
    for (const [index, on] of scripts) {
      if (!("run" in on)) continue
      if (signal.aborted) {
        await abandon()
        return { refused: "unavailable", why: "The host stopped during setup. Verify any commands already started." }
      }
      const item = await this.#process(conversation, { ...on, thread, description: options.description })
      if ("refused" in item) {
        await abandon()
        return item
      }
      items.set(index, item)
      started.push(item)
      options.started?.(item)
    }
    // One quick to end is answered now, with its output, rather than with another turn.
    const quick = AbortSignal.timeout(this.#deps.quickMs ?? QUICK_MS)
    await Promise.all([...items.values()].map(async (item) => {
      if (item.kind !== "process") return
      const over = await this.#ended(conversation, item, began, quick)
      if (over) met[turnWaitItemKey(item)] = { at: this.#deps.now(), ...over }
    }))
    return { items, met, abandon }
  }

  /** Follows an armed wait's commands and tries its conditions, each until it's met or the wait is over. */
  watch(wait: TurnWait): void {
    for (const item of wait.items) {
      if (!isWaitScript(item)) continue
      const key = `${wait.id}\0${turnWaitItemKey(item)}`
      if (wait.met[turnWaitItemKey(item)] !== undefined || this.#watching.has(key)) continue
      const stop = new AbortController()
      this.#watching.set(key, { wait: wait.id, conversation: wait.conversation, item, stop })
      const watched = item.kind === "process"
        ? this.#ended(wait.conversation, item, wait.createdAt, stop.signal).then((over) => { if (over) this.#deps.waits().met(wait.id, item, over.words, over.output) })
        : this.#untilTrue(wait, item, key, stop.signal)
      void watched.catch((error: Error) => {
        hostWarn("waits", "a wait's command couldn't be followed", { wait: wait.id, error: error.message })
        this.#giveUp(wait.id, item, `Mako couldn't go on with it: ${error.message}`)
      }).finally(() => {
        this.#watching.delete(key)
        this.#lastTry.delete(key)
      })
    }
  }

  /** The conversation's waits moved: what's watched for one that's over, or an item that's met, stops. */
  settle(conversation: string): void {
    for (const each of this.#watching.values()) {
      if (each.conversation !== conversation) continue
      const wait = this.#deps.wait(each.wait)
      if (wait?.state !== "armed" || wait.met[turnWaitItemKey(each.item)] !== undefined) each.stop.abort()
    }
  }

  /** A wait was ended by someone: what it started and still waits on ends with it. */
  ended(wait: TurnWait, by: TurnWaitCancel): void {
    for (const item of wait.items)
      if (item.kind === "process" && wait.met[turnWaitItemKey(item)] === undefined) void this.#stop(wait.conversation, item, STOPPED[by])
  }

  /** The conversation's Thread stopped, was archived or moves away: the commands it still has running here end. */
  departed(conversation: string, by: TurnWaitCancel): void {
    void this.#deps.runs?.()?.stopOf(conversation, STOPPED[by])
  }

  /** The conversation's commands still running here, which nothing may wake it for. */
  left(conversation: string): LeftWork[] {
    return (this.#deps.runs?.()?.left(conversation) ?? []).map(({ job, command }) => ({ key: `job:${job}`, words: `${commandWords(command)} (wait on {job: "${job}"})` }))
  }

  /** What more a note says of an item still pending as a wait's time runs out. */
  standing(wait: TurnWait, item: TurnWaitItem): string | undefined {
    if (item.kind === "process") return `still running; {job: "${item.job}"${item.device ? `, device: "${item.device}"` : ""}} waits on it again`
    if (item.kind !== "condition") return undefined
    const last = this.#lastTry.get(`${wait.id}\0${turnWaitItemKey(item)}`)
    return last && `last try: ${last.words}${last.output ? `, ${clipped(last.output.split("\n").at(-1)!, 200)}` : ""}`
  }

  close(): void {
    for (const { stop } of this.#watching.values()) stop.abort()
  }

  /** A command as a wait keeps it: started, or one already running that's this Thread's own. */
  async #process(conversation: string, on: Extract<TurnWaitScript, { job: string }> | (Extract<TurnWaitScript, { run: string }> & { thread: string; description: string })): Promise<ProcessItem | Refused> {
    const item = (job: string, command: string): ProcessItem => ({ kind: "process", job, command: scrubRun(command).slice(0, WAIT_COMMAND_MAX), ...(on.device !== undefined && { device: on.device }) })
    if (on.device !== undefined) {
      if (!this.#deps.device) return { refused: "unavailable", why: "This host doesn't reach your other devices." }
      try {
        // A job is read once now, so one that isn't this Thread's, or is long gone, is refused rather than waited on.
        const read = JobReadSchema.parse(await this.#deps.device(conversation, on.device, "job" in on
          ? { action: "exec-read", job: on.job, after: 0, waitMs: 0 }
          : { action: "exec", cmd: on.run, waitMs: 0, reason: clipped(`To wait until it ends: ${on.description}`, 500), ...(on.cwd && { cwd: on.cwd }) }, AbortSignal.timeout(60_000)))
        return item(read.job, "run" in on ? on.run : `job ${on.job}`)
      } catch (error) {
        return { refused: "failed", why: errorMessage({ error }) }
      }
    }
    const runs = this.#deps.runs?.()
    if (!runs) return { refused: "unavailable", why: "This host runs no commands for a wait." }
    if ("job" in on) {
      const command = await runs.commandOf(conversation, on.job)
      return command === undefined ? { refused: "never", why: `This Thread has no job ${on.job} here.` } : item(on.job, command)
    }
    const { cwd } = on
    if (cwd === undefined) return { refused: "invalid", why: "This Thread has no folder here to run it in." }
    const started = await runs.start({ conversation, thread: on.thread, command: on.run, cwd })
    return "why" in started ? { refused: "failed", why: started.why } : item(started.job, on.run)
  }

  /** How a command ended, in a note's words with the end of its output; nothing when `signal` ends the look first. */
  async #ended(conversation: string, item: ProcessItem, since: number, signal: AbortSignal): Promise<Omit<TurnWaitMet, "at"> | undefined> {
    if (item.device !== undefined) return this.#endedThere(conversation, item, item.device, since, signal)
    const end = await this.#deps.runs?.()?.ended(item.job, signal)
    if (!end) return undefined
    const how = end.stopped !== undefined ? `stopped after ${took(end.ms)}: ${end.stopped}` : `${exitWords(end.code)} after ${took(end.ms)}`
    return { words: clipped(`${how}. Log: ${end.log}`, MET_MAX), ...(end.output && { output: end.output }) }
  }

  /** The same for a command on another device, read there a long poll at a time so its end comes as it happens. */
  async #endedThere(conversation: string, item: ProcessItem, device: string, since: number, signal: AbortSignal): Promise<Omit<TurnWaitMet, "at"> | undefined> {
    let after = 0
    let printed = ""
    let lostAt: number | undefined
    while (!signal.aborted) {
      let read: JobRead
      try {
        read = JobReadSchema.parse(await this.#deps.device!(conversation, device, { action: "exec-read", job: item.job, after, waitMs: DEVICE_POLL_MS }, signal))
      } catch (error) {
        if (signal.aborted) return undefined
        const why = errorMessage({ error })
        if (JOB_GONE.test(why)) return { words: clipped(`over, but ${device} no longer has its exit code or output: Mako there started again, or it ended while this device was away (${took(this.#deps.now() - since)} ago at most)`, MET_MAX) }
        lostAt ??= this.#deps.now()
        if (this.#deps.now() - lostAt >= DEVICE_LOST_MS) return { words: clipped(`${device} couldn't be reached for ${took(DEVICE_LOST_MS)}, so whether it ended isn't known: ${why}`, MET_MAX) }
        await pause(DEVICE_AGAIN_MS, signal)
        continue
      }
      lostAt = undefined
      after = read.next
      printed = (printed + read.output).slice(-64 * 1024)
      if (read.running) continue
      const output = tail(printed)
      return { words: `${read.signal ? `killed by ${read.signal}` : exitWords(read.exitCode ?? undefined)} after ${took(read.ms)}`, ...(output && { output }) }
    }
    return undefined
  }

  /** Tries a condition until it passes, less often the longer it takes, and gives up on one that can't run. */
  async #untilTrue(wait: TurnWait, item: ConditionItem, key: string, signal: AbortSignal): Promise<void> {
    let broken = 0
    let lostAt: number | undefined
    for (;;) {
      await pause(nextTry(item.every, this.#deps.now() - wait.createdAt), signal)
      if (signal.aborted) return
      // Its Thread's access may have changed since: a script never runs with more than a command would now.
      const tier = this.#deps.tier(wait.conversation)
      // Open, and its access not said yet: a session still starting says it soon.
      if (tier === undefined && !item.allowed && this.#deps.cwd(wait.conversation) !== undefined) continue
      if (tier !== undefined && (RUNS_NOTHING.has(tier) || (tier !== "full" && !item.allowed)))
        return this.#giveUp(wait.id, item, `this Thread's access changed to ${tier}, which doesn't let it run, so Mako stopped trying`)
      // A condition kept over a restart can predate the current policy. Never retry a refusal.
      const base = this.#deps.cwd(wait.conversation) ?? item.cwd
      const thread = item.device === undefined && base ? this.#deps.calls(wait.conversation, base) : {}
      const route = routeShellCall(thread, { command: item.script, cwd: item.cwd, background: true })
      if (route.kind === "deny") return this.#giveUp(wait.id, item, route.message)
      const tried = await this.#attempt(wait.conversation, item, signal)
      if (signal.aborted) return
      this.#lastTry.set(key, tried)
      if (tried.outcome === "passed") return this.#deps.waits().met(wait.id, item, `passed after ${took(this.#deps.now() - wait.createdAt)}`, tried.output || undefined)
      if (tried.outcome === "not-yet") {
        broken = 0
        lostAt = undefined
        continue
      }
      broken += 1
      lostAt ??= this.#deps.now()
      // A device that's asleep or offline is waited out a while; a script that can't run says so at once.
      if (item.device !== undefined ? this.#deps.now() - lostAt >= DEVICE_LOST_MS : broken >= BROKEN_TRIES)
        return this.#giveUp(wait.id, item, `it couldn't run ${broken} times in a row, so Mako stopped trying: ${tried.words}`, tried.output || undefined)
    }
  }

  /** An item that can't come true any more: its agent is woken now, whatever else the wait still names. */
  #giveUp(wait: string, item: ScriptItem, words: string, output?: string): void {
    hostLog("waits", "gave up on an item", { wait, kind: item.kind })
    this.#deps.waits().met(wait, item, clipped(words, MET_MAX), output)
    this.#deps.waits().fireNow(wait)
  }

  async #attempt(conversation: string, item: ConditionItem, signal: AbortSignal): Promise<WaitTry> {
    if (item.device === undefined) {
      const runs = this.#deps.runs?.()
      const cwd = item.cwd ?? this.#deps.cwd(conversation)
      if (!runs || !cwd) return { outcome: "broken", words: "this host has no folder to run it in", output: "" }
      return runs.attempt(conversation, item.script, cwd, signal)
    }
    try {
      const read = JobReadSchema.parse(await this.#deps.device!(conversation, item.device, { action: "exec", cmd: item.script, waitMs: DEVICE_POLL_MS, timeoutMs: DEVICE_POLL_MS + 5_000, ...(item.cwd && { cwd: item.cwd }) }, signal))
      const output = tail(read.output)
      if (read.running) return { outcome: "broken", words: `no answer in ${took(DEVICE_POLL_MS)}, the longest one try there may take`, output }
      if (read.exitCode === 0) return { outcome: "passed", words: "exit 0", output }
      if (read.exitCode === undefined || read.exitCode === null) return { outcome: "broken", words: `killed${read.signal ? ` by ${read.signal}` : ""}`, output }
      return { outcome: [126, 127, 9009].includes(read.exitCode) ? "broken" : "not-yet", words: `exit ${read.exitCode}`, output }
    } catch (error) {
      return { outcome: "broken", words: clipped(errorMessage({ error }), 300), output: "" }
    }
  }

  async #stop(conversation: string, item: ProcessItem, why: string): Promise<void> {
    try {
      if (item.device === undefined) await this.#deps.runs?.()?.stop(item.job, why)
      else await this.#deps.device?.(conversation, item.device, { action: "exec-stop", job: item.job }, AbortSignal.timeout(60_000))
    } catch (error) {
      hostWarn("waits", "a wait's command wasn't stopped with it", { job: item.job, error: errorMessage({ error }) })
    }
  }
}

/** Why a command ended with its wait, as its record says it. */
const STOPPED = {
  agent: "its wait was cancelled",
  person: "the person stopped the wait",
  stop: "its Thread was stopped",
  archive: "its Thread was archived",
  move: "its Thread moved to another device",
  replaced: "another wait took its place",
} satisfies Record<TurnWaitCancel, string>

function conditionWords(item: ConditionItem): string {
  return `“${commandWords(item.said)}”${item.device ? ` on ${item.device}` : ""}`
}

/** How long until a condition's next try: as often as asked at first, then a twentieth of how long it's gone on, a minute at most. */
export function nextTry(every: number, elapsedMs: number): number {
  return Math.max(every * 1000, Math.min(EVERY_MOST_MS, elapsedMs / 20))
}

/** An exit code as a note says it, naming the signal a shell reports as 128 and its number. */
export function exitWords(code: number | undefined): string {
  if (code === undefined) return "killed, with no exit code,"
  if (code === 0) return "finished, exit 0,"
  const signal = Object.entries(constants.signals).find(([, number]) => number === code - 128)?.[0]
  return signal ? `killed by ${signal}, exit ${code},` : `failed, exit ${code},`
}

const took = (ms: number) => (ms < 1000 ? "under a second" : durationText(ms))
