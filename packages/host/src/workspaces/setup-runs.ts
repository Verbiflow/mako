import { createHash } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import type { Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostCommand } from "../base/host-command.js"
import { onWindows } from "../base/platform.js"
import { RECIPE_PATH, recipeFingerprint, RecipeSchema, recipeIssues, REFRESH_DEFAULT_SECONDS, type PrepareStep, type Recipe, type RecipeApprovalCheck } from "./thread-recipe.js"
import { installedDigests } from "./checkout-install.js"

/**
 * The recipe's setup and refresh as Mako runs them outside a Thread's app: the setup's base steps on a cloud snapshot's
 * builder, before its snapshot keeps them, and the refresh steps as a Thread starts here or a cloud machine opens its
 * checkout or wakes. Each step runs in the checkout through bash, its output and errors kept together, the end of them
 * in a log; the first that fails stops the rest, since a later step may need what it made.
 */

/** The most of a run's output kept: its end, where a failure says why. */
export const SETUP_LOG_MAX = 32 * 1024
/** How long a setup step may run on a builder: the builder's own lease is fifteen minutes. */
export const BASE_STEP_MS = 10 * 60_000
/** How much one step's output is read before the rest is dropped. */
const STEP_BUFFER = 8 * 1024 * 1024

export const SetupStepRunSchema = z.lazy(() => z.object({
  name: z.string(),
  ok: z.boolean(),
  /** Its exit code; null when it was stopped. */
  code: z.number().int().nullable(),
  ms: z.number().nonnegative(),
  timedOut: z.literal(true).optional(),
}).strict())
export type SetupStepRun = z.infer<typeof SetupStepRunSchema>

export const SetupRunSchema = z.object({
  at: z.number(),
  why: z.string(),
  ok: z.boolean(),
  ms: z.number().nonnegative(),
  steps: z.array(SetupStepRunSchema),
  /** The end of the output, each step under a `$ name` line. */
  log: z.string(),
}).strict()
export type SetupRun = z.infer<typeof SetupRunSchema>
/** A run as a checkout keeps it, with the checkout it ran in. */
const KeptRunSchema = SetupRunSchema.extend({ checkout: z.string() })

export type SetupStepSpec = { name: string; command: string; timeoutMs: number }

/** `text`'s last `max` bytes or so, cut at a line where it can be. */
export function logTail(text: string, max = SETUP_LOG_MAX): string {
  if (Buffer.byteLength(text) <= max) return text
  const cut = text.slice(-max)
  const line = cut.indexOf("\n")
  return `…\n${line >= 0 && line < 200 ? cut.slice(line + 1) : cut}`
}

/** How a failed command comes back from `hostCommand`: its output so far, its exit code, and whether it was stopped. */
const ExitCodeSchema = z.number().int()
const FailedSchema = z.lazy(() => z.object({ message: z.string(), stdout: z.string().optional(), code: z.unknown().optional(), killed: z.boolean().optional() }))

/** Runs `steps` in order in `cwd`, stopping at the first that fails. */
export async function runSetupSteps(steps: readonly SetupStepSpec[], options: { cwd: string; env: NodeJS.ProcessEnv; why: string; now?: () => number }): Promise<SetupRun> {
  const now = options.now ?? Date.now
  const at = now()
  const began = performance.now()
  const runs: SetupStepRun[] = []
  let log = ""
  for (const step of steps) {
    const stepBegan = performance.now()
    log += `$ ${step.name}: ${step.command}\n`
    if (onWindows()) {
      runs.push({ name: step.name, ok: false, code: null, ms: 0 })
      log += "Setup steps run through bash, which this computer lacks.\n"
      break
    }
    try {
      // Its errors with its output, in the order they came.
      const { stdout } = await hostCommand("/bin/bash", ["-c", `exec 2>&1\n${step.command}`], { cwd: options.cwd, env: options.env, timeout: step.timeoutMs, maxBuffer: STEP_BUFFER })
      log += stdout
      runs.push({ name: step.name, ok: true, code: 0, ms: Math.round(performance.now() - stepBegan) })
    } catch (error) {
      const failed = FailedSchema.safeParse(error).data ?? { message: String(error) }
      const code = ExitCodeSchema.safeParse(failed.code).data ?? null
      // Stopped by its deadline: the runner kills its group and says so, by signal or by the exit that follows.
      const timedOut = failed.killed === true && performance.now() - stepBegan >= step.timeoutMs
      log += failed.stdout ?? ""
      if (timedOut) log += `\nStopped after ${Math.round(step.timeoutMs / 1000)} s.\n`
      else if (code !== null) log += `\nExited with ${code}.\n`
      else log += `\n${failed.message.split("\n")[0]}\n`
      const ran: SetupStepRun = { name: step.name, ok: false, code, ms: Math.round(performance.now() - stepBegan) }
      if (timedOut) ran.timedOut = true
      runs.push(ran)
      break
    }
    if (!log.endsWith("\n")) log += "\n"
    log = logTail(log, SETUP_LOG_MAX * 2)
  }
  return { at, why: options.why, ok: runs.length === steps.length && runs.every((run) => run.ok), ms: Math.round(performance.now() - began), steps: runs, log: logTail(log) }
}

/** A recipe's refresh steps as they run. */
export function refreshSpecs(recipe: Recipe): SetupStepSpec[] {
  return (recipe.refresh ?? []).map((step) => ({ name: step.name, command: step.command, timeoutMs: (step.timeoutSeconds ?? REFRESH_DEFAULT_SECONDS) * 1000 }))
}

/** The setup's base steps, which need no Thread and no secret: what a snapshot is built with. */
export function baseSteps(recipe: Recipe): PrepareStep[] {
  return recipe.prepare.filter((step) => (step.phase ?? "base") === "base")
}

/** A failed run in words, for the agent or a log: which step, how it ended. */
export function failedWords(run: SetupRun): string | undefined {
  const failed = run.steps.find((step) => !step.ok)
  if (!failed) return undefined
  return `${failed.name} ${failed.timedOut ? "ran out of time" : failed.code === null ? "couldn't run" : `exited with ${failed.code}`}`
}

/**
 * Each checkout's last refresh, kept under `root` (the run and its log, never a value the steps printed beyond their
 * output), and one run at a time per checkout: a second asked while one runs waits for it and answers it.
 */
export class RecipeRefresh {
  readonly #root: string
  readonly #now: () => number
  readonly #running = new Map<string, Promise<SetupRun>>()
  /** An idle provider waiting on this checkout can reconsider its deadline. */
  settled?: () => void

  constructor(options: { root: string; now?: () => number }) {
    this.#root = options.root
    this.#now = options.now ?? Date.now
  }

  #file(checkout: string): string {
    return join(this.#root, `${createHash("sha256").update(checkout).digest("hex").slice(0, 16)}.json`)
  }

  /** Runs the recipe's refresh in `checkout`; undefined for a recipe with none. */
  run(checkout: string, recipe: Recipe, env: NodeJS.ProcessEnv, why: string): Promise<SetupRun | undefined> {
    const specs = refreshSpecs(recipe)
    if (!specs.length) return Promise.resolve(undefined)
    const running = this.#running.get(checkout)
    if (running) return running
    const run = runSetupSteps(specs, { cwd: checkout, env, why, now: this.#now })
      .then(async (done) => {
        await this.#keep(checkout, done)
        return done
      })
      .finally(() => {
        this.#running.delete(checkout)
        this.settled?.()
      })
    this.#running.set(checkout, run)
    return run
  }

  /** Whether a refresh runs in `checkout` now. */
  running(checkout: string): boolean {
    return this.#running.has(checkout)
  }

  /** The checkout's last refresh, as it was kept. */
  async last(checkout: string): Promise<SetupRun | undefined> {
    const text = await readFile(this.#file(checkout), "utf8").catch(() => undefined)
    if (text === undefined) return undefined
    // Kept with the checkout it ran in, which the run as read leaves out.
    const parsed = KeptRunSchema.safeParse(JSON.parse(text))
    if (!parsed.success) return undefined
    const { checkout: ranIn, ...run } = parsed.data
    return ranIn === checkout ? run : undefined
  }

  /** Where a checkout's last refresh is kept, for its log. */
  logFile(checkout: string): string {
    return this.#file(checkout)
  }

  async #keep(checkout: string, run: SetupRun): Promise<void> {
    await mkdir(this.#root, { recursive: true, mode: 0o700 })
    await writeFileAtomically(this.#file(checkout), `${JSON.stringify({ ...run, checkout })}\n`, { mode: 0o600 })
  }
}

/** Where a snapshot's setup came from: the account's published version, the committed file, or neither. */
export type BaseSetupSource = "account" | "committed" | "none"

/** What a snapshot's builder ran of the setup, as its host answers `prepared`. */
export type BaseSetup = { source: BaseSetupSource; version?: number; ok: boolean; ms: number; steps: SetupStepRun[]; log: string }

/**
 * A snapshot's setup on its builder: the base steps of the recipe the gateway gave (the account's published version),
 * else of the one committed in the clone, run in the clone, and what they did kept as done, so a Thread starting from
 * the snapshot runs only what its own branch changed. The builder has no secrets and no Thread.
 */
export async function runBaseSetup(options: {
  git: Git
  path: string
  given?: { version: number; recipe: unknown }
  /** The person's approvals: a committed recipe's steps run only as they approved it. Without them (a test), as written. */
  approvals?: RecipeApprovalCheck
  env: NodeJS.ProcessEnv
  /** The checkout's install record, which a Thread's start reads to skip what's done (`ThreadProcesses.prepared`). */
  done?: { read(checkout: string): Promise<Record<string, string>>; save(checkout: string, done: Record<string, string>): Promise<void> }
}): Promise<BaseSetup> {
  const began = performance.now()
  let source: BaseSetupSource = "none"
  let recipe: Recipe | undefined
  let version: number | undefined
  let problem: string | undefined
  let waits = false
  if (options.given) {
    const parsed = RecipeSchema.safeParse(options.given.recipe)
    source = "account"
    version = options.given.version
    if (parsed.success) recipe = parsed.data
    else problem = `Version ${options.given.version} of the recipe can't be read here: ${recipeIssues(parsed.error)}`
  } else {
    const text = await readFile(join(options.path, RECIPE_PATH), "utf8").catch(() => undefined)
    if (text !== undefined) {
      source = "committed"
      try {
        const parsed = RecipeSchema.safeParse(JSON.parse(text))
        if (parsed.success) recipe = parsed.data
        else problem = `${RECIPE_PATH}: ${recipeIssues(parsed.error)}`
        // Unapproved, the snapshot is built as if the project had no recipe; a Thread installs once the person approves.
        if (recipe && (await options.approvals?.waiting(options.path, recipeFingerprint(recipe)))) {
          source = "none"
          recipe = undefined
          waits = true
        }
      } catch (error) {
        problem = `${RECIPE_PATH} isn't JSON: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
  const at: Pick<BaseSetup, "source" | "version"> = { source }
  if (version !== undefined) at.version = version
  if (problem) return { ...at, ok: false, ms: Math.round(performance.now() - began), steps: [], log: `${problem}\n` }
  const steps = recipe ? baseSteps(recipe) : []
  if (!steps.length) return { ...at, ok: true, ms: Math.round(performance.now() - began), steps: [], log: recipe ? "The setup has no base steps.\n" : waits ? `The project's ${RECIPE_PATH} waits for the person's approval, so none of it ran.\n` : "The project has no recipe.\n" }
  const run = await runSetupSteps(
    steps.map((step, index) => ({ name: `setup ${index + 1}`, command: step.command, timeoutMs: BASE_STEP_MS })),
    { cwd: options.path, env: options.env, why: "snapshot" },
  )
  if (run.ok && options.done) {
    const pending = Object.fromEntries(steps.map((step) => [step.command, ""]))
    const done = { ...(await options.done.read(options.path)), ...(await installedDigests(options.git, options.path, steps, pending)) }
    await options.done.save(options.path, done)
  }
  return { ...at, ok: run.ok, ms: Math.round(performance.now() - began), steps: run.steps, log: run.log }
}
