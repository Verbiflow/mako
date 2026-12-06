import type { ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { z } from "zod"
import { closeHostChild, hostSpawn } from "../base/host-command.js"
import { onWindows } from "../base/platform.js"
import { endChildInput, writeChildInput } from "@mako/sessions/child-input"
import type { JsonObject } from "../contracts/json.js"

/*
 * Commands another device's Thread runs on this one (`control.device(name).run`), as jobs the caller reads while they
 * run: `exec` starts one and waits a little for it, so a short command is one round trip with all of its output; a long
 * one answers with what it printed so far and its job, which `exec-read` follows from an offset, waiting for more
 * (a long poll), so output streams at the link's pace with no round trip spent on nothing. Each job's output is kept up
 * to `JOB_OUTPUT_BYTES`, the oldest dropped first and said as skipped; a job ends with its exit, or is stopped, and is
 * forgotten `JOB_KEPT_MS` after it ended unread. Only its caller (device and Thread) reads, writes to or stops it.
 */

/** How much of one job's output is kept for its reader: what it hasn't read past this is dropped, oldest first. */
export const JOB_OUTPUT_BYTES = 8 * 1024 * 1024
/** The most of a job's output one read carries back. */
const READ_BYTES = 1024 * 1024
/** How long `exec` and `exec-read` wait for output or the end before they answer with what there is. */
const WAIT_MS = 20_000
/** The longest a command may be given before it's ended: a day. */
const JOB_MOST_MS = 24 * 3_600_000
/** A job's end is kept this long for its reader to hear it. */
const JOB_KEPT_MS = 10 * 60_000
/** The most jobs one caller holds at once, running or ended unread. */
const JOBS_PER_CALLER = 32

/** A path as the person writes it on this device: `~` is its home. */
export function onDevice(path: string): string {
  return path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(path)
}

const ExecSchema = z.lazy(() => z.object({
  action: z.literal("exec"),
  cmd: z.string().min(1).max(64 * 1024),
  cwd: z.string().max(4096).optional(),
  /** Extra environment for the command: names and values, never logged. */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(64 * 1024)).optional(),
  stdin: z.string().max(4 * 1024 * 1024).optional(),
  /** How long `exec` waits for the command before answering with its job (at most `WAIT_MS`); 0 answers at once. */
  waitMs: z.number().int().min(0).max(WAIT_MS).optional(),
  /** Ends the command past this long; none by default. */
  timeoutMs: z.number().int().positive().max(JOB_MOST_MS).optional(),
}).strict())

const ExecReadSchema = z.lazy(() => z.object({
  action: z.literal("exec-read"),
  job: z.string().min(1).max(64),
  /** The offset in the job's output to read from: the `next` of the last read. */
  after: z.number().int().min(0),
  waitMs: z.number().int().min(0).max(WAIT_MS).optional(),
}).strict())

const ExecWriteSchema = z.lazy(() => z.object({ action: z.literal("exec-write"), job: z.string().min(1).max(64), data: z.string().max(4 * 1024 * 1024), end: z.boolean().optional() }).strict())
const ExecStopSchema = z.lazy(() => z.object({ action: z.literal("exec-stop"), job: z.string().min(1).max(64) }).strict())

/** What a read answers: output from `from` to `next`, whether some was dropped before it, and the exit once it ended. */
export type JobRead = {
  job: string
  from: number
  next: number
  output: string
  skipped?: number
  running: boolean
  exitCode?: number | null
  signal?: string | null
  ms: number
}

type Job = {
  id: string
  owner: string
  child: ChildProcess
  started: number
  /** Output kept, from `base` on: stdout and stderr interleaved as they came. */
  chunks: Buffer[]
  base: number
  size: number
  ended?: { code: number | null; signal: string | null; at: number }
  waiters: Set<() => void>
  forget?: NodeJS.Timeout
  timeout?: NodeJS.Timeout
}

export class DeviceJobs {
  readonly #jobs = new Map<string, Job>()

  /** Starts `cmd` in a shell for `owner`, and answers once it ended or `waitMs` passed, with all its output so far. */
  async start(owner: string, command: JsonObject, signal: AbortSignal): Promise<JobRead> {
    const asked = ExecSchema.parse(command)
    const held = [...this.#jobs.values()].filter((job) => job.owner === owner)
    if (held.length >= JOBS_PER_CALLER) {
      const oldestEnded = held.filter((job) => job.ended).sort((a, b) => a.started - b.started)[0]
      if (!oldestEnded) throw new Error(`${JOBS_PER_CALLER} commands of this Thread are running here; stop one (exec-stop) before starting another.`)
      this.#drop(oldestEnded)
    }
    const shell = onWindows() ? { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", asked.cmd] } : { file: "/bin/sh", args: ["-c", asked.cmd] }
    const child = hostSpawn(shell.file, shell.args, {
      cwd: asked.cwd ? onDevice(asked.cwd) : homedir(),
      env: { ...process.env, ...asked.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    const job: Job = { id: randomUUID(), owner, child, started: performance.now(), chunks: [], base: 0, size: 0, waiters: new Set() }
    this.#jobs.set(job.id, job)
    const take = (chunk: Buffer) => {
      job.chunks.push(chunk)
      job.size += chunk.byteLength
      // Past what's kept, the oldest goes: the reader hears how much it missed.
      while (job.size - job.base > JOB_OUTPUT_BYTES && job.chunks.length > 1) job.base += job.chunks.shift()!.byteLength
      this.#wake(job)
    }
    child.stdout?.on("data", take)
    child.stderr?.on("data", take)
    const ended = (code: number | null, signalName: string | null) => {
      if (job.ended) return
      job.ended = { code, signal: signalName, at: Date.now() }
      clearTimeout(job.timeout)
      job.forget = setTimeout(() => this.#drop(job), JOB_KEPT_MS)
      job.forget.unref()
      this.#wake(job)
    }
    child.once("close", ended)
    child.once("error", (error) => {
      take(Buffer.from(`${error.message}\n`))
      ended(127, null)
    })
    if (asked.timeoutMs) {
      job.timeout = setTimeout(() => void this.stop(owner, { action: "exec-stop", job: job.id }), asked.timeoutMs <= JOB_MOST_MS ? asked.timeoutMs : JOB_MOST_MS)
      job.timeout.unref()
    }
    if (asked.stdin !== undefined) endChildInput(child, asked.stdin)
    return this.#read(job, 0, asked.waitMs ?? WAIT_MS, signal)
  }

  read(owner: string, command: JsonObject, signal: AbortSignal): Promise<JobRead> {
    const asked = ExecReadSchema.parse(command)
    return this.#read(this.#owned(owner, asked.job), asked.after, asked.waitMs ?? WAIT_MS, signal)
  }

  async write(owner: string, command: JsonObject) {
    const asked = ExecWriteSchema.parse(command)
    const job = this.#owned(owner, asked.job)
    if (job.ended) throw new Error("That command has ended.")
    if (asked.end) endChildInput(job.child, asked.data)
    else await writeChildInput(job.child, asked.data)
    return { job: job.id, wrote: Buffer.byteLength(asked.data) }
  }

  async stop(owner: string, command: JsonObject) {
    const id = ExecStopSchema.parse(command).job
    const job = this.#owned(owner, id)
    if (job.ended) return { job: id, stopped: false }
    await closeHostChild(job.child)
    return { job: id, stopped: true }
  }

  #owned(owner: string, id: string): Job {
    const job = this.#jobs.get(id)
    if (!job || job.owner !== owner) throw new Error("No such command of this Thread's here: it ended and was forgotten, or it was never started.")
    return job
  }

  #wake(job: Job): void {
    for (const wake of job.waiters) wake()
  }

  async #read(job: Job, after: number, waitMs: number, signal: AbortSignal): Promise<JobRead> {
    if (after >= job.size && !job.ended && waitMs > 0) {
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(timer)
          job.waiters.delete(finish)
          signal.removeEventListener("abort", finish)
          done()
        }
        const timer = setTimeout(finish, waitMs <= WAIT_MS ? waitMs : WAIT_MS)
        job.waiters.add(finish)
        signal.addEventListener("abort", finish, { once: true })
      })
      // A burst comes in pieces: what follows within a moment goes with it.
      if (!job.ended) await new Promise((done) => setTimeout(done, 15))
    }
    const from = Math.max(after, job.base)
    const all = Buffer.concat(job.chunks)
    const slice = all.subarray(from - job.base, Math.min(all.byteLength, from - job.base + READ_BYTES))
    const next = from + slice.byteLength
    const ended = job.ended && next >= job.size ? job.ended : undefined
    return {
      job: job.id,
      from,
      next,
      output: slice.toString("utf8"),
      ...(from > after && { skipped: from - after }),
      running: !ended,
      ...(ended && { exitCode: ended.code, signal: ended.signal }),
      ms: Math.round(performance.now() - job.started),
    }
  }

  #drop(job: Job): void {
    clearTimeout(job.forget)
    clearTimeout(job.timeout)
    this.#jobs.delete(job.id)
    if (!job.ended) void closeHostChild(job.child).catch(() => undefined)
  }

  /** Every job of an owner whose session closed. */
  closeOwner(owner: string): void {
    for (const job of this.#jobs.values()) if (job.owner === owner) this.#drop(job)
  }

  close(): void {
    for (const job of this.#jobs.values()) this.#drop(job)
  }
}
