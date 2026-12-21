import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdir, readdir, readFile, stat } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { scrubRun } from "../base/diagnostic-output.js"
import { errorMessage } from "../base/error-message.js"
import { belowMako } from "../base/background-priority.js"
import { hostCommand, hostSpawn } from "../base/host-command.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { onWindows } from "../base/platform.js"
import { signalProcessTree } from "../base/process-tree.js"
import { shellCommand } from "../base/shell-command.js"
import { WAIT_OUTPUT_MAX } from "../contracts/turn-waits.js"
import { AppKeySchema, type AppKey, type ThreadEnvironment } from "../contracts/thread-environments.js"
import { commandEnvironment } from "./environment-tools.js"
import { runKey, ThreadProcesses } from "./thread-processes.js"

/*
 * The commands Threads wait on (`wait` with `run`, docs/access-and-steering.md): each is a detached run of its own,
 * kept as the Threads' apps are (`ThreadProcesses`), so it outlives the turn that started it and the host too, with
 * its output in a file and its exit code beside it. They live in a folder of their own, one per command, so an app's
 * status, idle stop and Stop never see them. And the scripts a wait tries until they pass, each try a short child of
 * this host. Both run in the shell, folder and environment of the Thread's own shell. Whether the Thread may run them
 * is asked before they come here (`WaitScripts`).
 */

/** The longest a command goes on before Mako ends it: a day. */
export const WAIT_RUN_MOST_MS = 24 * 60 * 60_000
/** The commands one Thread may have running at once. */
export const WAIT_RUNS_AT_ONCE = 8
/** A try of a condition that takes longer than this is ended. */
export const WAIT_TRY_MS = 30_000
/** How long a try that ended is given for what it printed last. */
const DRAIN_MS = 200
/** What a try keeps of its output while it runs. */
const TRY_OUTPUT_BYTES = 64 * 1024
/** A command's log and record are kept this long after it started, for an agent that reads the whole log. */
const KEPT_MS = 7 * 24 * 60 * 60_000
const SWEEP_MS = 6 * 60 * 60_000
/** How often a running command's end is looked for: closely at first, then at most a second late. */
const lookAgain = (elapsedMs: number) => Math.min(1_000, 100 + elapsedMs / 50)
/** How often a running command's process is checked against the process table, for a pid the system gave to another. */
const VERIFY_MS = 60_000
/**
 * Whether a script failed because its shell found no such program, which no later try mends. `sh` exits 126 or 127 for
 * it. `cmd /c` exits 1, as for any "no", and only a batch file answers 9009, so there its own words are read too: a
 * Windows in another language tries such a script until its wait ends.
 */
const neverRan = (code: number, printed: string) =>
  onWindows() ? code === 9009 || (code === 1 && printed.includes("is not recognized as an internal or external command")) : code === 126 || code === 127
const RUN = runKey("process", "command")

const JobSchema = z.lazy(() => z.object({
  conversation: z.string(),
  thread: z.string(),
  /** As the person reads it: its secrets masked. */
  command: z.string(),
  at: z.number(),
  /** Mako ended it: the wait it was started for was stopped, or it ran past its day. */
  stopped: z.string().optional(),
}))
type Job = z.infer<typeof JobSchema>

/** How a command ended: its exit code, or none when something killed it, how long it ran and the end of its output. */
export interface WaitRunEnd {
  code?: number
  /** Why, when Mako ended it. */
  stopped?: string
  ms: number
  output: string
  log: string
}

/** One try of a condition: `passed`, `not-yet` with its exit code, or `broken` when the script couldn't run at all. */
export interface WaitTry {
  outcome: "passed" | "not-yet" | "broken"
  /** "exit 1", "no answer in 30s", or why it couldn't start. */
  words: string
  output: string
}

export interface WaitRunsDeps {
  /** One folder per command: its record, log and exit code. */
  root: string
  /** The values the conversation's agent has in its own shell. */
  environment(conversation: string, cwd: string): Promise<ThreadEnvironment | undefined>
  now?(): number
  tryMs?: number
  stopGraceMs?: number
}

export class WaitRuns {
  readonly #deps: WaitRunsDeps
  readonly #processes: ThreadProcesses
  readonly #now: () => number
  /** Commands this host knows to be running, by job: what a turn's end reads at once (`left`). */
  readonly #running = new Map<string, Job>()
  /** What each command this host started is, word for word, by job: the same one asked for again is waited on, not run beside itself. */
  readonly #started = new Map<string, string>()
  /** The one look at each running command's end, shared by whoever waits on it. */
  readonly #following = new Map<string, Promise<WaitRunEnd | undefined>>()
  readonly #closing = new AbortController()

  constructor(deps: WaitRunsDeps) {
    this.#deps = deps
    this.#now = deps.now ?? Date.now
    this.#processes = new ThreadProcesses({
      root: deps.root,
      listening: async () => false,
      containers: async () => undefined,
      now: this.#now,
      ...(deps.stopGraceMs !== undefined && { stopGraceMs: deps.stopGraceMs }),
    })
  }

  /** Takes up the commands the last host left running, and clears what's long over. */
  async open(jobs: { every(name: string, ms: number, run: () => Promise<void>): void }): Promise<void> {
    jobs.every("clear the logs of commands Threads waited on", SWEEP_MS, () => this.sweep())
    await this.sweep()
  }

  /** The folder a wait's command or script runs in, checked: `cwd` as the agent named it, from the Thread's own. */
  async folder(base: string, cwd: string | undefined): Promise<{ folder: string } | { why: string }> {
    const folder = cwd ? (isAbsolute(cwd) ? cwd : resolve(base, cwd)) : base
    const found = await stat(folder).catch(() => undefined)
    return found?.isDirectory() ? { folder } : { why: `There's no folder ${folder}.` }
  }

  /** What a shell says is wrong with a script before any of it runs; nothing where the shell can't tell (cmd). */
  async syntax(script: string): Promise<string | undefined> {
    if (onWindows()) return undefined
    return hostCommand("/bin/sh", ["-n", "-c", script], { timeout: 5_000 }).then(() => undefined, (error: Error & { stderr?: string }) => tail(error.stderr || error.message) || "The shell can't read it.")
  }

  async start(input: { conversation: string; thread: string; command: string; cwd: string }): Promise<{ job: string } | { why: string }> {
    const asked = JSON.stringify([input.conversation, input.cwd, input.command])
    const same = [...this.#started].find(([, each]) => each === asked)
    if (same) return { job: same[0] }
    const held = [...this.#running.values()].filter((job) => job.conversation === input.conversation)
    if (held.length >= WAIT_RUNS_AT_ONCE) return { why: `${WAIT_RUNS_AT_ONCE} commands of this Thread are running already: wait on those first.` }
    const app = AppKeySchema.parse(randomUUID())
    const job: Job = { conversation: input.conversation, thread: input.thread, command: scrubRun(input.command), at: this.#now() }
    // Counted at once, so several started together are held to the same number.
    this.#running.set(app, job)
    this.#started.set(app, asked)
    try {
      const environment = await this.#deps.environment(input.conversation, input.cwd)
      const variables = environment?.variables
      await mkdir(join(this.#deps.root, app), { recursive: true, mode: 0o700 })
      await this.#save(app, job)
      await this.#processes.start(app, [{
        kind: "process",
        name: "command",
        command: input.command,
        cwd: input.cwd,
        env: shellEnvironment(environment),
        ...(variables && { variables: async () => variables }),
      }])
    } catch (error) {
      this.#running.delete(app)
      this.#started.delete(app)
      return { why: `It couldn't be started: ${errorMessage({ error })}` }
    }
    hostLog("waits", "command started", { job: app, conversation: input.conversation })
    void this.#follow(app, job)
    return { job: app }
  }

  /** The command a job of this conversation's is, as the person reads it; nothing for another's, or one long gone. */
  async commandOf(conversation: string, job: string): Promise<string | undefined> {
    const app = AppKeySchema.safeParse(job)
    const known = app.success ? await this.#job(app.data) : undefined
    return known?.conversation === conversation ? known.command : undefined
  }

  /** Until the command is over: nothing when `signal`, or this host, ends the look first. */
  async ended(job: string, signal: AbortSignal): Promise<WaitRunEnd | undefined> {
    const app = AppKeySchema.parse(job)
    const known = await this.#job(app)
    if (!known) return { ms: 0, output: "", log: this.#processes.logOf(app, RUN), stopped: "Mako no longer has its record" }
    const stop = new Promise<undefined>((done) => {
      if (signal.aborted) done(undefined)
      else signal.addEventListener("abort", () => done(undefined), { once: true })
    })
    return Promise.race([this.#follow(app, known), stop])
  }

  /** Follows a command to its end, whether or not anyone waits on it: one past its day is ended here. */
  #follow(app: AppKey, known: Job): Promise<WaitRunEnd | undefined> {
    const following = this.#following.get(app)
    if (following) return following
    const followed = this.#untilOver(app, known).finally(() => this.#following.delete(app))
    this.#following.set(app, followed)
    return followed
  }

  async #untilOver(app: AppKey, known: Job): Promise<WaitRunEnd | undefined> {
    const signal = this.#closing.signal
    let verifyAt = this.#now() + VERIFY_MS
    while (!signal.aborted) {
      const end = await this.#processes.endOf(app, RUN)
      if (end) return this.#end(app, known, end)
      const now = this.#now()
      if (now - known.at > WAIT_RUN_MOST_MS) {
        await this.stop(app, "it ran a whole day, the longest a wait's command may")
        continue
      }
      if (now >= verifyAt) {
        verifyAt = now + VERIFY_MS
        // Also what trims its log. A pid the system gave to another process after a restart is no run of ours.
        const state = (await this.#processes.status(app, { shown: true }).catch(() => []))[0]?.state
        if (state?.kind === "ended" || state?.kind === "exited") return this.#end(app, known, state.kind === "exited" ? state : { at: now })
      }
      await pause(lookAgain(now - known.at), signal)
    }
    return undefined
  }

  /** This host stops: its commands go on, for the next one to follow. */
  close(): void {
    this.#closing.abort()
  }

  /** Ends a command with everything it started, if it's still running. */
  async stop(job: string, why: string): Promise<void> {
    const app = AppKeySchema.parse(job)
    const known = await this.#job(app)
    if (!known || known.stopped !== undefined || await this.#processes.endOf(app, RUN)) return
    // Said first, so whoever hears it end hears why.
    await this.#save(app, { ...known, stopped: why })
    await this.#processes.stop(app)
    this.#running.delete(app)
    this.#started.delete(app)
    hostLog("waits", "command stopped", { job, conversation: known.conversation, why })
  }

  /** Ends every command the conversation has running: its Thread was stopped, archived or moved. */
  async stopOf(conversation: string, why: string): Promise<void> {
    const jobs = [...this.#running].filter(([, job]) => job.conversation === conversation)
    await Promise.all(jobs.map(([job]) => this.stop(job, why).catch((error) => hostWarn("waits", "a command wasn't stopped with its Thread", { job, error: errorMessage({ error }) }))))
  }

  /** The conversation's commands still running, as this host last saw them. */
  left(conversation: string): { job: string; command: string }[] {
    return [...this.#running].flatMap(([job, known]) => (known.conversation === conversation ? [{ job, command: known.command }] : []))
  }

  /** Runs a condition's script once, held to `WAIT_TRY_MS`. */
  async attempt(conversation: string, script: string, cwd: string, signal: AbortSignal): Promise<WaitTry> {
    const environment = await this.#deps.environment(conversation, cwd)
    const limit = this.#deps.tryMs ?? WAIT_TRY_MS
    const shell = shellCommand(script)
    return await new Promise<WaitTry>((done) => {
      const env = { ...shellEnvironment(environment), ...environment?.variables }
      const child = hostSpawn(shell.file, shell.args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: !onWindows(), windowsHide: true, windowsVerbatimArguments: shell.windowsVerbatimArguments })
      belowMako(child.pid)
      let printed = ""
      const keep = (chunk: Buffer) => { printed = (printed + chunk.toString()).slice(-TRY_OUTPUT_BYTES) }
      child.stdout.on("data", keep)
      child.stderr.on("data", keep)
      let late = false
      const end = () => { if (child.pid !== undefined) signalProcessTree(child.pid, "SIGKILL", { held: true }) }
      const timer = setTimeout(() => {
        late = true
        end()
      }, limit)
      signal.addEventListener("abort", end, { once: true })
      const answer = (outcome: WaitTry["outcome"], words: string) => {
        clearTimeout(timer)
        signal.removeEventListener("abort", end)
        done({ outcome, words, output: tail(hideValues(printed, environment?.variables)) })
      }
      child.once("error", (error) => answer("broken", error.message))
      // Its own exit, given a moment for its last output: a script that leaves something running holds its pipes open,
      // and has still answered.
      child.once("exit", (code, killed) => void Promise.race([once(child, "close"), pause(DRAIN_MS, signal)]).then(() => {
        if (late) return answer("broken", `no answer in ${Math.round(limit / 1000)}s, the longest one try may take`)
        if (code === 0) return answer("passed", "exit 0")
        if (code === null) return answer("broken", `killed by ${killed}`)
        answer(neverRan(code, printed) ? "broken" : "not-yet", `exit ${code}`)
      }))
    })
  }

  /** Forgets commands long over, and learns which are still running. */
  async sweep(): Promise<void> {
    const now = this.#now()
    for (const name of await readdir(this.#deps.root).catch(() => [])) {
      const app = AppKeySchema.safeParse(name)
      if (!app.success || this.#running.has(app.data)) continue
      const job = await this.#job(app.data)
      const over = job?.stopped !== undefined || await this.#processes.endOf(app.data, RUN).catch(() => undefined) !== undefined
      // A folder with no record yet may be another host's, starting its command now.
      const at = job?.at ?? (await stat(join(this.#deps.root, name)).catch(() => undefined))?.mtimeMs ?? 0
      if (!over && job) {
        this.#running.set(app.data, job)
        void this.#follow(app.data, job)
      } else if (now - at > KEPT_MS) await this.#processes.discard(app.data).catch((error) => hostWarn("waits", "a finished command's log wasn't cleared", { job: name, error: errorMessage({ error }) }))
    }
  }

  async #end(app: AppKey, known: Job, end: { code?: number; at: number }): Promise<WaitRunEnd> {
    this.#running.delete(app)
    this.#started.delete(app)
    // Read again: a stop that ended it said why there.
    const stopped = (await this.#job(app))?.stopped
    const log = this.#processes.logOf(app, RUN)
    const output = await this.#processes.logs(app, RUN, OUTPUT_LINES).catch(() => "")
    return { ...(end.code !== undefined && { code: end.code }), ...(stopped !== undefined && { stopped }), ms: Math.max(0, end.at - known.at), output: tail(output), log }
  }

  async #job(app: AppKey): Promise<Job | undefined> {
    const text = await readFile(join(this.#deps.root, app, "job.json"), "utf8").catch(() => undefined)
    if (text === undefined) return undefined
    try {
      return JobSchema.parse(JSON.parse(text))
    } catch {
      return undefined
    }
  }

  async #save(app: AppKey, job: Job): Promise<void> {
    await writeFileAtomically(join(this.#deps.root, app, "job.json"), JSON.stringify(job), { mode: 0o600 })
  }
}

/** The agent's shell as Mako's commands have it (`commandEnvironment`), with the Thread's own data folder. */
function shellEnvironment(environment: ThreadEnvironment | undefined): NodeJS.ProcessEnv {
  const env = commandEnvironment(environment)
  if (environment?.threadDataDir) env.MAKO_THREAD_DATA_DIR = environment.threadDataDir
  return env
}

const OUTPUT_LINES = 20

/** The last lines of some output, its secrets masked, cut to what an item keeps. */
export function tail(output: string): string {
  const text = scrubRun(output).trimEnd().split("\n").slice(-OUTPUT_LINES).join("\n")
  return text.length > WAIT_OUTPUT_MAX ? `…${text.slice(text.length - WAIT_OUTPUT_MAX + 1)}` : text
}

/** The Thread's own variables masked where a script printed them, as a command's log has them masked. */
function hideValues(text: string, variables: Record<string, string> | undefined): string {
  return Object.values(variables ?? {}).filter(Boolean).reduce((hidden, value) => hidden.replaceAll(value, "***"), text)
}

/** Sleeps `ms`, or until `signal`: whichever is first. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) return done()
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      done()
    }
    const timer = setTimeout(finish, ms)
    timer.unref()
    signal.addEventListener("abort", finish, { once: true })
  })
}
