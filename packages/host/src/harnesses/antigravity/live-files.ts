import { open, opendir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { z } from "zod"
import { agyApiError, agyDataDirectory, agyErrorWords } from "@mako/sessions"
import type { NativeActivityObservation } from "../../contracts/native-activity.js"
import type { AcpLiveFiles, AcpLiveReading } from "../acp-source.js"

/**
 * What agy writes only to its own files while a turn runs, and says over ACP once the turn or the call ends:
 *
 * - Its model requests' retries. A request refused with 429 or 503 is tried again, waiting what the reply's
 *   `RetryInfo` asks or backing off, with nothing on the wire: 5 refusals with `retryDelay: 37s` were 195 s of silence
 *   (agy 1.5.22, scripted endpoint, 2026-12-02), 8 refusals of 503 were 141 s before it gave up. Each retry is one
 *   line of the session's process log (`<data>/log/acp-*-<pid>.log`): `run.go:308] Run: attempt 2 failed (Error 429,
 *   Message: …, Status: RESOURCE_EXHAUSTED, Details: […]), retrying in 39.08s`.
 * - The output of a command still running. `run_command` waits `WaitMsBeforeAsync` and then leaves the command
 *   running in the background, and its call says nothing until the command ends: its output so far is the file
 *   `<data>/brain/<session>/.system_generated/tasks/task-<n>.log`, made when it goes to the background and appended
 *   to as it prints. A foreground command that ends within its wait has no file.
 *
 * Reads only what each file added since its last read, at most `TAIL_BYTES` of a command's output.
 */

const TAIL_BYTES = 8 * 1024
/** The most a read takes of a log's new lines; agy writes a few hundred bytes a step. */
const LOG_READ_BYTES = 256 * 1024
const RETRY = /\brun\.go:\d+\] Run: attempt (\d+) failed \((.*)\), retrying in ([\d.]+)(ms|s|m|h)\s*$/
/** A Go duration's unit in ms, as agy's log writes the wait ("39.08s", "500ms", "2m"). */
const unitMs = (unit: string) => unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000
const TASK = /^task-(\d+)\.log$/
const RunCommand = z.looseObject({ WaitMsBeforeAsync: z.number().optional() })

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

interface RunningCall { id: string; startedAt: number; task?: string }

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
  /** Each task file's output so far, by file, and the files whose call has ended. */
  private readonly outputs = new Map<string, string>()
  private readonly ended = new Set<string>()
  private retrying = false

  constructor(input: AgyLiveFilesInput) {
    this.input = input
    this.clock = input.clock ?? Date.now
    this.root = join(input.env.GEMINI_HOME || join(input.env.HOME || homedir(), ".gemini"), agyDataDirectory(input.env))
    this.tasks = join(this.root, "brain", input.nativeId, ".system_generated", "tasks")
  }

  observe(update: SessionNotification["update"]): void {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return
    const id = update.toolCallId
    if (update.status === "completed" || update.status === "failed") {
      const task = this.running.get(id)?.task
      if (task) this.ended.add(task)
      this.running.delete(id)
      return
    }
    if (update.sessionUpdate === "tool_call" && update.kind === "execute" && RunCommand.safeParse(update.rawInput).success && !this.running.has(id))
      this.running.set(id, { id, startedAt: Date.now() })
  }

  async read(): Promise<AcpLiveReading> {
    const [activity, outputs] = await Promise.all([this.readLog(), this.running.size ? this.readTasks() : []])
    return { ...activity !== undefined && { activity }, outputs }
  }

  dispose(): void {
    this.running.clear()
    this.outputs.clear()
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
   * The log of the process that runs the session: with `--process-per-session` a worker's
   * (`acp-worker-<time>-<pid>.log`), else the server's, the one written since the launch that names the session.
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
    const claimed = new Set([...this.running.values()].flatMap((call) => call.task ? [call.task] : []))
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
      const path = join(this.tasks, call.task)
      const added = await readAdded(path, this.offsets.get(path) ?? 0, TAIL_BYTES)
      if (!added?.text) continue
      this.offsets.set(path, added.offset)
      const output = ((this.outputs.get(call.task) ?? "") + added.text).slice(-TAIL_BYTES)
      this.outputs.set(call.task, output)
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
