import { open, opendir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { z } from "zod"
import { agyApiError, agyCallSteps, agyErrorWords, agyRunDirectory } from "@mako/sessions"
import { agyCommandOutput } from "@mako/sessions/harnesses"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import type { NativeActivityObservation } from "../../contracts/native-activity.js"
import type { AcpLiveFiles, AcpLiveReading } from "../acp-source.js"

/**
 * What agy writes only to its own files while a turn runs, and says over ACP once the turn or the call ends:
 *
 * - Its model requests' retries. A request refused with 429 or 503 is tried again, waiting what the reply's
 *   `RetryInfo` asks or backing off, with nothing on the wire: 5 refusals with `retryDelay: 37s` were 195 s of silence
 *   (agy 1.5.22, scripted endpoint, 2026-12-02), 8 refusals of 503 were 141 s before it gave up. Each retry is one
 *   line of the session's process log (`<data>/log/acp-*-<pid>.log`): `run.go:308] Run: attempt 2 failed (Error 429,
 *   Message: …, Status: RESOURCE_EXHAUSTED, Details: […]), retrying in 39.08s`. agy 1.5.32 logs the same words from
 *   `machine_generate.go:598`, so the source file and line it names aren't read.
 * - The output of a command or a workflow still running. `run_command` and `run_workflow` wait `WaitMsBeforeAsync`
 *   and then leave their work running in the background, and the call says nothing until it ends: its output so far is
 *   the file `<data>/brain/<session>/.system_generated/tasks/task-<n>.log`, made when it goes to the background and
 *   appended to as it prints (a workflow's `log()` lines and its agents' starts and answers). A foreground command that
 *   ends within its wait has no file.
 * - What a timer waits on. `schedule` with a `TimerCondition` naming a background task (`<session>/task-483`) stays open
 *   until that task ends or the timer runs out, saying nothing meanwhile: the task's file is what's happening, so it
 *   is the timer's output so far.
 * - The result of a web search, a swarm call, a timer or a workflow. Their calls end over ACP with no output at all (agy 1.5.22,
 *   scripted endpoint, 2026-12-02); what the model read is `<data>/brain/<session>/.system_generated/steps/<idx>/output.txt`,
 *   where `<idx>` is the conversation's step that ran the call.
 *
 * Reads only what each file added since its last read, at most `TAIL_BYTES` of a command's output.
 */

const TAIL_BYTES = 8 * 1024
/** The most a read takes of a log's new lines; agy writes a few hundred bytes a step. */
const LOG_READ_BYTES = 256 * 1024
const RETRY = /\b\w+\.go:\d+\] Run: attempt (\d+) failed \((.*)\), retrying in ([\d.]+)(ms|s|m|h)\s*$/
/** A Go duration's unit in ms, as agy's log writes the wait ("39.08s", "500ms", "2m"). */
const unitMs = (unit: string) => unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000
const TASK = /^task-(\d+)\.log$/
/** A call that goes on in the background once it has run `WaitMsBeforeAsync` (`run_command`, `run_workflow`). */
const Backgrounding = z.lazy(() => z.looseObject({ WaitMsBeforeAsync: z.number() }))
const NamedCall = z.lazy(() => z.looseObject({ name: z.string() }))
/** The calls whose result agy writes only to the step's output file. */
const FILED_RESULTS = new Set(["search_web", "swarm", "run_workflow", "schedule"])
/** A timer that ends early when a background task does: `TimerCondition` names it as `<session>/task-<n>`. */
const TaskTimer = z.lazy(() => z.looseObject({ TimerCondition: z.string().regex(/(?:^|\/)task-\d+$/) }))
/** How many reads a finished call's result file is looked for before Mako stops looking. */
const RESULT_READS = 20
/** The most of a result read: a search's answer and its sources, a workflow's logs. */
const RESULT_BYTES = 64 * 1024

export interface AgyRetry {
  attempt: number
  /** Gemini's status and words, or agy's own when it isn't an API error. */
  reason: string
  /** How long agy waits before the next attempt, in ms. */
  delayMs: number
  /** The HTTP status of an API error. */
  status?: number
}

/** One retry line of agy's log, or undefined for any other line. */
export function agyRetry(line: string): AgyRetry | undefined {
  const matched = RETRY.exec(line)
  if (!matched) return undefined
  const [, attempt, failure, amount, unit] = matched
  const api = agyApiError(failure!)
  const reason = api ? agyErrorWords(api) : failure!.trim()
  return {
    attempt: Number(attempt), reason: reason.length > 200 ? reason.slice(0, 199) + "…" : reason,
    delayMs: Math.round(Number(amount) * unitMs(unit!)), ...api && { status: api.code },
  }
}

/** `watches`: a timer showing the task it waits on, whose file is another call's. */
interface RunningCall { id: string; startedAt: number; task?: string; watches?: true }

export interface AgyLiveFilesInput {
  nativeId: string
  env: NodeJS.ProcessEnv
  /** Host epoch ms the launch started: a log or task file older than it is another launch's. */
  since: number
  clock?: () => number
}

export class AgyLiveFiles implements AcpLiveFiles {
  private readonly root: string
  private readonly tasks: string
  private readonly input: AgyLiveFilesInput
  private readonly clock: () => number
  /** The session's process log, once a log names the session, and how far it was read. */
  private log: { path: string; offset: number } | undefined
  private readonly offsets = new Map<string, number>()
  /** Running `execute` calls by their id, in the order they started. */
  private readonly running = new Map<string, RunningCall>()
  /** Each call's output so far, by call, and the task files whose call has ended. */
  private readonly outputs = new Map<string, string>()
  private readonly ended = new Set<string>()
  private retrying = false
  /** Finished calls whose result is still to be read, by id: how many reads have looked for it. */
  private readonly results = new Map<string, number>()
  /** The conversation's steps already searched for the calls they ran, and the step each call ran in. */
  private searched = -1
  private readonly steps = new Map<string, number>()

  constructor(input: AgyLiveFilesInput) {
    this.input = input
    this.clock = input.clock ?? Date.now
    // The folder the session's agy runs in (`agyRunDirectory`): its logs are that folder's own, its `brain` the store's.
    this.root = join(input.env.GEMINI_HOME || join(input.env.HOME || homedir(), ".gemini"), agyRunDirectory(input.env))
    this.tasks = join(this.root, "brain", input.nativeId, ".system_generated", "tasks")
  }

  observe(update: SessionNotification["update"]): void {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return
    const id = update.toolCallId
    if (update.status === "completed" || update.status === "failed") {
      const call = this.running.get(id)
      if (call?.task && !call.watches) this.ended.add(call.task)
      this.running.delete(id)
      this.outputs.delete(id)
      this.offsets.delete(id)
      if (update.status === "completed" && FILED_RESULTS.has(NamedCall.safeParse(update).data?.name ?? "") && !this.results.has(id)) this.results.set(id, 0)
      return
    }
    if (update.sessionUpdate !== "tool_call" || this.running.has(id)) return
    const timer = NamedCall.safeParse(update).data?.name === "schedule" ? TaskTimer.safeParse(update.rawInput).data : undefined
    if (timer) this.running.set(id, { id, startedAt: Date.now(), task: `${timer.TimerCondition.split("/").at(-1)}.log`, watches: true })
    else if (update.kind === "execute" || Backgrounding.safeParse(update.rawInput).success) this.running.set(id, { id, startedAt: Date.now() })
  }

  async read(): Promise<AcpLiveReading> {
    const [activity, outputs, results] = await Promise.all([this.readLog(), this.running.size ? this.readTasks() : [], this.results.size ? this.readResults() : []])
    return { ...activity !== undefined && { activity }, outputs: [...outputs, ...results] }
  }

  dispose(): void {
    this.running.clear()
    this.outputs.clear()
    this.results.clear()
  }

  /** The result of each finished call agy wrote only to its step's output file, once it's there. */
  private async readResults(): Promise<{ id: string; output: string }[]> {
    if ([...this.results.keys()].some((id) => !this.steps.has(id))) {
      const ran = agyCallSteps({ open: (path) => openReadOnly(path, { timeout: 150 }).database }, join(this.root, "conversations", this.input.nativeId + ".db"), this.searched)
      for (const { idx, toolId } of ran) {
        this.steps.set(toolId, idx)
        this.searched = Math.max(this.searched, idx)
      }
    }
    const outputs: { id: string; output: string }[] = []
    for (const [id, reads] of this.results) {
      const step = this.steps.get(id)
      const text = step === undefined ? undefined : await readAdded(join(this.root, "brain", this.input.nativeId, ".system_generated", "steps", String(step), "output.txt"), 0, RESULT_BYTES)
      if (text?.text) {
        this.results.delete(id)
        this.steps.delete(id)
        outputs.push({ id, output: agyCommandOutput(text.text).trimEnd() })
      } else if (reads + 1 >= RESULT_READS) this.results.delete(id)
      else this.results.set(id, reads + 1)
    }
    return outputs
  }

  /** The newest retry line agy logged since the last read; `null` once a retry it reported is over (its next line isn't one). */
  private async readLog(): Promise<NativeActivityObservation | null | undefined> {
    const log = this.log ?? await this.findLog()
    if (!log) return undefined
    const added = await readAdded(log.path, log.offset, LOG_READ_BYTES)
    if (!added) return undefined
    log.offset = added.offset
    let newest: AgyRetry | undefined
    let after = false
    for (const line of added.text.split("\n")) {
      const retry = agyRetry(line)
      if (retry) { newest = retry; after = false } else if (newest && line.trim()) after = true
    }
    if (newest && !after) {
      this.retrying = true
      return { kind: "retrying", attempt: newest.attempt + 1, reason: newest.reason, retryAt: this.clock() + newest.delayMs }
    }
    if (this.retrying && (after || added.text.trim())) {
      this.retrying = false
      return null
    }
    return undefined
  }

  /**
   * The log of the process that runs the session: the server's, the one written since the launch that names the
   * session, or a worker's (`acp-worker-<time>-<pid>.log`) where agy ran with `--process-per-session`, as Mako did
   * before 2026-12-20.
   */
  private async findLog(): Promise<{ path: string; offset: number } | undefined> {
    const folder = join(this.root, "log")
    let names: string[] = []
    try {
      for await (const entry of await opendir(folder)) if (entry.isFile() && /^acp-.*\.log$/.test(entry.name)) names.push(entry.name)
    } catch { return undefined }
    names = names.sort().reverse().slice(0, 16)
    for (const name of names) {
      const path = join(folder, name)
      const info = await stat(path).catch(() => undefined)
      if (!info || info.mtimeMs < this.input.since - 5_000) continue
      const whole = await readAdded(path, 0, LOG_READ_BYTES * 4)
      const named = whole?.text.indexOf(this.input.nativeId) ?? -1
      if (!whole || named < 0) continue
      // From the line that first names the session: what's before it was the process's start, or another session's.
      const next = whole.text.indexOf("\n", named)
      const start = whole.offset - Buffer.byteLength(whole.text)
      this.log = { path, offset: next < 0 ? whole.offset : start + Buffer.byteLength(whole.text.slice(0, next + 1)) }
      return this.log
    }
    return undefined
  }

  /** Each running command's output so far, from the task file agy made when it sent the command to the background. */
  private async readTasks(): Promise<{ id: string; output: string }[]> {
    const found: { file: string; number: number; born: number }[] = []
    try {
      for await (const entry of await opendir(this.tasks)) {
        const number = TASK.exec(entry.name)?.[1]
        if (!number || this.ended.has(entry.name)) continue
        const info = await stat(join(this.tasks, entry.name)).catch(() => undefined)
        if (info && info.mtimeMs >= this.input.since) found.push({ file: entry.name, number: Number(number), born: info.birthtimeMs || info.ctimeMs })
      }
    } catch { return [] }
    // agy runs a step's calls one after another, so a command goes to the background before the next one starts:
    // each new file is the running call that started first and has none yet.
    const claimed = new Set([...this.running.values()].flatMap((call) => call.task && !call.watches ? [call.task] : []))
    for (const task of found.sort((left, right) => left.number - right.number)) {
      if (claimed.has(task.file)) continue
      const call = [...this.running.values()].find((each) => !each.task && each.startedAt <= task.born + 1_000)
      if (!call) continue
      call.task = task.file
      claimed.add(task.file)
    }
    const outputs: { id: string; output: string }[] = []
    for (const call of this.running.values()) {
      if (!call.task) continue
      const added = await readAdded(join(this.tasks, call.task), this.offsets.get(call.id) ?? 0, TAIL_BYTES)
      if (!added?.text) continue
      this.offsets.set(call.id, added.offset)
      const output = ((this.outputs.get(call.id) ?? "") + added.text).slice(-TAIL_BYTES)
      this.outputs.set(call.id, output)
      outputs.push({ id: call.id, output })
    }
    return outputs
  }
}

/** What a file holds past `offset`, its last `limit` bytes when it grew more, and where it ends. */
async function readAdded(path: string, offset: number, limit: number): Promise<{ text: string; offset: number } | undefined> {
  let file
  try { file = await open(path, "r") } catch { return undefined }
  try {
    const { size } = await file.stat()
    if (size < offset) offset = 0
    if (size === offset) return { text: "", offset }
    const start = Math.max(offset, size - limit)
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
    return { text: buffer.subarray(0, bytesRead).toString("utf8"), offset: start + bytesRead }
  } catch { return undefined }
  finally { await file.close().catch(() => undefined) }
}
