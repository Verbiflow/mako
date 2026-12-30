import type { CheckWatch } from "../contracts/turn-waits.js"
import { holdWords, type PriorityClass } from "../contracts/leases.js"
import type { Git } from "@mako/git"
import { lstat, readlink, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join, sep } from "node:path"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { inside, probeApp, probeText, type ProbeInput, type TraceRefresh } from "./app-probe.js"
import { isServerId, type KeptServers, type RunningServer } from "./kept-servers.js"
import type { AgentPorts } from "./agent-ports.js"
import { z } from "zod"
import { toolListInput } from "./tool-list-input.js"
import { childProcessEnv } from "../base/child-environment.js"
import { onWindows } from "../base/platform.js"
import { applyControlEnvironment } from "../base/control-launch.js"
import { AppKeySchema, type AppKey, type ThreadEnvironment } from "../contracts/thread-environments.js"
import { THREAD_PORT_COUNT, THREAD_PORT_FIRST } from "../contracts/thread-environments.js"
import type { AppActionOutcome, AppCheckStepView, AppCheckView, AppMark, AppOutputChunk, AppOutputCursor, AppOutputKey, AppProbeView, AgentPortView, AppProcessView, KeptServerView, RoomApp, RoomFit, RoomView, SetupProgress, SetupStep, SharedPort, ThreadAppView } from "../contracts/thread-app.js"
import type { ProjectAppSetup, ProjectRecipeState, RecipeProcessView, RecipeProofSummary, RecipeVersionView, RecipeView } from "../contracts/project-app.js"
import { applyThreadEnvironment, type FolderApp } from "./thread-environment.js"
import type { ProjectVariables } from "./project-variables.js"
import { CheckoutBorrowing } from "./checkout-borrowing.js"
import { GUIDE_READS, type GuideSection } from "./environment-guide-choices.js"
import { carryReport, holdsCredentials, isSpareCheckout, linkedCarry, linkedEntries, linkReach, ownPackages } from "./worktree-carry.js"
import { ago, toolText, when } from "../base/tool-text.js"
import { cleanOutput, OUTPUT_BUDGET, presentOutput } from "./run-output.js"
import { recordState, runStepStates, stepsCommand, stepsOf, type CheckStep, type StepRecord, type StepState } from "./check-steps.js"
import { runKey, type AppOverview, type Leftover, type MemoryLook, type RunKind, type RunSpec, type RunStatus, type ThreadProcesses } from "./thread-processes.js"
import { freeMemory, memoryPressure, type MemoryPressure } from "../base/machine-load.js"
import type { LinkWrites } from "./link-writes.js"
import type { BuildSlots, BuildTicket } from "./build-slots.js"
import { KeyedAdmission } from "../base/keyed-admission.js"
import { hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import { installCommand, installedDigests, installsDue, movableInstalls } from "./checkout-install.js"
import { installKey, type FitResult, type SharedInstalls } from "./shared-installs.js"
import { failedWords, type RecipeRefresh } from "./setup-runs.js"
import { installStatus, settleHanded } from "./spare-install.js"
import { recipeApprovalView, recipeProjectKey, unapprovedWords, type RecipeApprovals } from "./recipe-approvals.js"
import type { AccessTier } from "../contracts/access.js"
import {
  checkoutOf,
  cleanupValues,
  inputsDigest,
  processCwd,
  processPort,
  processValues,
  projectRoot,
  appDraft,
  expandTemplate,
  pinRunning,
  publishDraft,
  publishedVersion,
  readRecipe,
  readVersion,
  REASON_MAX,
  recipePath,
  recipeValues,
  recipeVersions,
  RECIPE_PATH,
  recipeFingerprint,
  recipeIssues,
  RecipeSchema,
  recordProof,
  runningVersion,
  saveDraft,
  StaleDraftError,
  unpinRunning,
  versionCount,
  versionHistory,
  versionNumbers,
  withLinkDefault,
  perThreadValues,
  type VersionHistory,
  type CheckTier,
  type Recipe,
  type RecipeCheck,
  type RecipeProcess,
  type RecipeProof,
  type RecipeProofStep,
  type RecipeRead,
  type RecipeVerify,
  type RecipeAbsent,
  type RecipeAccounts,
  type RecipeWhere,
  syncedWith,
  inPlace,
  placedProofs,
  writtenRecipe,
  type RecipeVersion,
  type WrittenRecipe,
  type PrepareStep,
} from "./thread-recipe.js"
import { localWords } from "@mako/protocol/computer-words"

/** Under the minute most harnesses' MCP clients give a tool call; longer waits come back as "still starting". */
const SETTLE_MS = 25_000
/**
 * How long a check run's first app_check holds the call before it says how each step stands; the caller's next call
 * waits the harness's whole window for the result. A harness that runs tool calls not marked read-only one at a time
 * (Claude Code does) keeps every call after it in the same turn waiting while this one holds: a quick check behind a
 * full one waited the full check's whole run, about 2.5 minutes, for its own 2 seconds.
 */
const FIRST_HOLD_MS = 10_000
/** While the Room is open its memory figures are this fresh: a look reads the process table (about 35 ms) and the footprint of each process whose size moved (about 30 ms of CPU each). */
const ROOM_MEMORY_MS = 15_000
/** Under memory pressure, or for a start that won't fit in free memory, another Thread's app unused this long is stopped to make room. */
const EVICT_QUIET_MS = 15 * 60 * 1000
const PREPARE_KEY = runKey("prepare", "checkout")
/** How soon the checks the last host left running are read again after a read fails, doubling to the most. */
const COUNT_AGAIN_MS = 500
const COUNT_AGAIN_MOST_MS = 30_000
/** How often a start waiting in line looks at memory again. */
const LINE_MS = 5_000
const INSTALL_POLL_MS = 1_000
/** How long a proof waits for the draft's processes to come up, and for each of its verify commands. */
const PROOF_START_MS = 5 * 60_000
const PROOF_VERIFY_MS = 30 * 60_000
/** As many steps as a proof keeps; other hosts read proofs with this limit too. */
const PROOF_STEPS = 50
/** How many published versions app_status and Settings list, to go back to one. */
const HISTORY_LISTED = 5
/** A recipe's cleanup that takes longer than this is stopped, and the worktree goes anyway. */
const CLEANUP_MS = 2 * 60_000
/** A proof listens this much longer for a write through a link: a watch hears one a moment after it's made. */
const LINK_WRITES_SETTLE_MS = 1_000
/**
 * How long app_stop gives what the app left running to exit by itself before
 * calling it left behind: a detached host that idles out once its launcher is
 * gone, such as a profile host's 15 s, leaves within it.
 */
const LEAVE_MS = 20_000
const LEAVE_POLL_MS = 500
/** What the guide asks of each check, which recipe_save measures the last run against. */
const CHECK_TARGETS = {
  quick: { ms: 60_000, words: "about a minute" },
  full: { ms: 5 * 60_000, words: "a few minutes at most" },
} satisfies Record<CheckTier, { ms: number; words: string }>
/** Every tier of check a recipe has. */
const CHECK_TIERS = ["quick", "full"] as const satisfies readonly CheckTier[]

/** The recipe's carry entries named like credentials, and the one rule for them. */
function credentialsSummary(recipe: Recipe): string | undefined {
  const named = (recipe.carry ?? []).filter((entry) => holdsCredentials(entry.path)).map((entry) => entry.path)
  if (!named.length) return undefined
  return `${named.join(", ")} ${named.length === 1 ? "holds credentials" : "hold credentials"}: Mako brings ${named.length === 1 ? "it" : "them"} into each worktree as the recipe's carry says. Never open, print or copy ${named.length === 1 ? "it" : "them"} yourself.`
}

interface Deps {
  git: Git
  /** The marks may have changed without any process doing so: an app joined or left the line for memory. */
  changed?: () => void
  cwd(conversationId: string): string | undefined
  /** The Thread's values now, with the recipe in `cwd`'s checkout. */
  environment(conversationId: string, cwd: string): Promise<ThreadEnvironment | undefined>
  /** What the conversation's agent process was started with. */
  launchedWith(conversationId: string): ThreadEnvironment | undefined
  /** A conversation Mako runs now, to name the Thread setting a project up and say whether its turn is still going; undefined once it's gone. */
  /** `checkWaitMs`: how long its harness lets an MCP call run, when that is longer than `SETTLE_MS`. */
  conversation?(conversationId: string): { title: string; harness: string; working: boolean; checkWaitMs?: number } | undefined
  /** The app in a folder, for a person at the desk; `claim` gives it ports if it has none. */
  folder?(cwd: string, claim: boolean): Promise<FolderApp>
  variables?: Pick<ProjectVariables, "prepareApp">
  processes: ThreadProcesses
  /** The host's build slots: each check run holds one while it runs, and the rest wait their turn. Without it, checks run at once. */
  buildSlots?: BuildSlots
  /** A conversation's class and the Apex it serves (`contracts/leases.ts`), for its place in the build slots' line. */
  leaseOf?(conversationId: string): { priority: PriorityClass; group: string } | undefined
  /** Refreshes the traces of the apps in `processes`' records. */
  traces: TraceRefresh
  /** Where Mako keeps projects' recipes, one file per repository. */
  recipesRoot?: string
  /** Where recipes run here: this computer or a cloud machine (`recipeIn`). */
  where?: RecipeWhere
  /** The account's authority for projects it keeps the recipes of, and each store's mirror of it. */
  recipes?: RecipeAccounts
  /**
   * The person's approvals of committed recipes: without them a committed recipe runs as written, which only a test
   * does. Every host passes its own (`RecipeApprovals`).
   */
  approvals?: RecipeApprovals
  /** The access the conversation's agent runs at now, which decides whether recipe_approve may approve. */
  tier?(conversationId: string): AccessTier | undefined
  /** Whether a named secret has a value here: the host's environment, or a carried file the account's store gave a cloud machine. */
/** Each checkout's recipe refresh, run before its app starts (`RecipeRefresh`). */
  refresh?: RecipeRefresh
    hasSecret?(name: string): boolean
  /** This device's broker for what worktrees take from their main checkouts; without it, one kept in memory. */
  borrowing?: Pick<CheckoutBorrowing, "bring">
  /** This device's shared installs, which a worktree's linked install outputs reach; without them, the main checkout's. */
  installs?: SharedInstalls
  /** Whose app it is, in words, such as `the Thread "Fix login"`, to name whose app was stopped to make room. */
  whose?(app: AppKey): string | undefined
  /** The Worktree Thread whose app it is, for the Room. */
  owner?(app: AppKey): { id: string; title: string } | undefined
  /** The servers agents left running by hand (`KeptServers`), listed beside each app. */
  servers?: Pick<KeptServers, "running" | "measured" | "stop">
  /** The ports agents' processes listen on (`AgentPorts`), listed beside each app and shared with the person's other devices. */
  agents?: Pick<AgentPorts, "current">
  pressure?: () => Promise<MemoryPressure>
  /** Hears what is written into the main checkout through a worktree's links while its app runs; without it, nothing is said of it. */
  linkWrites?: LinkWrites
  freeMemory?: () => Promise<{ freeBytes: number; totalBytes: number } | undefined>
  settleMs?: number
  /** `FIRST_HOLD_MS`, for a test; it's never longer than the call's window. */
  firstHoldMs?: number
  lineMs?: number
  leaveMs?: number
  now?: () => number
}

export interface AppsLook {
  marks: AppMark[]
  /** What changes in it that the marks don't say: a check's run ending, an install, a run's state. */
  signature: string
  /** An app starting, installing or checking: followed every second. */
  settling: boolean
  /** Any run up: followed every few seconds; with none, only what this host does changes anything. */
  alive: boolean
}

export interface EnvironmentTools {
  status(conversationId: string, options?: { versions?: boolean; recipe?: boolean }): Promise<string>
  start(conversationId: string, names?: string[], target?: string): Promise<string>
  stop(conversationId: string, names?: string[]): Promise<string>
  restart(conversationId: string, names?: string[], target?: string): Promise<string>
  logs(conversationId: string, target: { process: string } | { check: CheckTier; step?: string }, lines: number): Promise<string>
  /** What the Thread's app touches outside its checkout and ports, for finding what two copies would fight over. */
  probe(conversationId: string): Promise<string>
  /** Linked package folders made the checkout's own, so an install there can't write into the main checkout. */
  ownPackages(conversationId: string): Promise<string>
  /** `steps` reruns only those of a check's named steps. */
  check(conversationId: string, tier: CheckTier, target?: string, steps?: string[]): Promise<string>
  /**
   * Hears the end of the Thread's app check of `tier` that's under way or waiting for a build slot (`onEnd`, with how it
   * went), from the run's own exit; false when none is, which a wait on it could never outlast.
   */
  watchCheck(conversationId: string, tier: CheckTier, onEnd: (words: string) => void, signal: AbortSignal, item: CheckWatch): Promise<boolean>
  /** This Thread's app checks running or waiting for a build slot, each with when it began; none for a Thread with no app here. */
  checksUnderWay(conversationId: string): Promise<{ tier: CheckTier; since: number }[]>
  port(conversationId: string, port: number): Promise<string>
  /** Saves the recipe as a draft only this Thread runs. */
  save(conversationId: string, recipe: Recipe, reason?: string): Promise<string>
  /** Saves an earlier version's recipe as a new draft made from the published version, to be proved and published like any other. */
  restore(conversationId: string, version: number, reason: string): Promise<string>
  /** Proves this Thread's draft, then publishes it to every Thread; `checked` is how the agent's own checks went. */
  publish(conversationId: string, checked?: AgentCheck[]): Promise<string>
  /** Runs the recipe's cleanup for a worktree about to be removed; what happened, or nothing when there's none to run. */
  cleanup(checkout: string): Promise<string | undefined>
  /**
   * Closes the trace of each app that ended since the last look, so a probe of it counts only what happened while it ran.
   * Says how many apps run, so the sampler knows when nothing is left to follow.
   */
  traceApps(): Promise<number>
  /**
   * One look at every app on this Mac for the sampler that pushes the marks (`ThreadAppSampler`): the marks, and
   * whether anything is under way, which it follows closely, or alive, which it follows at all.
   */
  look(): Promise<AppsLook>
  /** How to set up the recipe; the project shows as being set up by this conversation until its checks pass or its turn ends with one saved. */
  guide(conversationId: string, section?: GuideSection | "all"): Promise<string>
  /** Approves the project's committed recipe as it's written now, for an agent on full access; below it, says who approves it. */
  approve(conversationId: string): Promise<string>
  /** The same app, for a person at the desk, by folder. */
  desk: DeskApp
}

/**
 * A folder's app from the desk: what the strip and the Output dock show,
 * and what their buttons do. Each action waits as the agents' tools do, so
 * a caller that shouldn't wait doesn't await it and reads `view` instead.
 */
export interface DeskApp {
  /** `target` is the one the person picked to run, whose full check the view shows. */
  view(cwd: string, target?: string): Promise<ThreadAppView>
  start(cwd: string, target?: string): Promise<AppActionOutcome>
  stop(cwd: string): Promise<void>
  restart(cwd: string, target?: string): Promise<AppActionOutcome>
  check(cwd: string, tier: CheckTier, target?: string, steps?: string[]): Promise<AppActionOutcome>
  /** Stops every other app on this Mac, then starts this one whatever the memory. */
  makeRoom(cwd: string, target?: string): Promise<AppActionOutcome>
  /** For a recipe that runs one copy at a time: stops the copy another checkout runs, then starts this one. */
  takeTurn(cwd: string, target?: string): Promise<AppActionOutcome>
  output(cwd: string, key: AppOutputKey, cursor?: AppOutputCursor): Promise<AppOutputChunk>
  /** What the app touches outside its checkout and ports, as `app_status` with probe reports it. */
  probe(cwd: string): Promise<AppProbeView>
  /** Every checkout on this Mac whose app isn't stopped, for the sidebar. */
  marks(): Promise<AppMark[]>
  /** Every app running or waiting for memory on this Mac, with what each holds and how many more fit; the marks come with it. */
  room(): Promise<RoomView>
  /** Stops each app, as its own Stop does; one waiting for memory leaves the line. */
  stopApps(apps: string[]): Promise<void>
  /** The project's recipe written out, for Settings. */
  setup(cwd: string): Promise<ProjectAppSetup>
  /**
   * Every port this device's Threads serve on and share with the person's other devices: each running app's processes'
   * ports, each kept server's, and each port an agent's process listens on (`AgentPorts`).
   */
  shared(): Promise<SharedPort[]>
  /**
   * Publishes the published version before the current one again, as a new version carrying the proof it was published
   * with: the person's undo of a version, from Settings. Answers the version it went back to and the new one.
   */
  rollback(cwd: string): Promise<{ from: number; to: number; version: number }>
  /** What a rollback would do now: the version it brings back, and the one it replaces; undefined when there's none. */
  rollbackTarget(cwd: string): Promise<{ from: number; to: number } | undefined>
}

/** The published version before `current` that a rollback brings back, newest first by when each was published. */
async function previousPublished(file: string, current: number | undefined): Promise<RecipeVersion | undefined> {
  if (current === undefined) return undefined
  const records = (await Promise.all((await versionNumbers(file)).map((version) => readVersion(file, version))))
    .filter((record): record is RecipeVersion => record?.state === "published" && record.version !== current)
  const now = (await readVersion(file, current))?.recipe
  // The newest published before it whose recipe differs: bringing back the same recipe would change nothing.
  return records
    .sort((left, right) => (right.publishedAt ?? right.savedAt) - (left.publishedAt ?? left.savedAt))
    .find((record) => now === undefined || JSON.stringify(record.recipe) !== JSON.stringify(now))
}

interface Context {
  environment: ThreadEnvironment
  checkout: string
}

type Read = RecipeRead
type Ready = Context & { recipe: Recipe; read: Extract<Read, { kind: "ready" }> }

/** How one of the recipe's `check` verifications went, in the publishing agent's words. */
interface AgentCheck {
  target?: string
  passed: boolean
  how: string
}

/** One of a recipe's verifications: the recipe's own, or a target's. */
interface Verification {
  /** In a proof's steps: `verify`, or `verify web`. */
  label: string
  /** The run it's kept as: `verify`, or `verify-web`. */
  run: string
  target?: string
  verify: RecipeVerify
}

type ProofOutcome =
  | { kind: "failed" | "published" | "proved"; text: string }
  | { kind: "checking"; text: string; checks: Verification[]; steps: RecipeProofStep[]; up: Record<string, number>; startedAt: number }

interface ProofRun {
  version: number
  /** `publish`: a draft, published once it passes. `prove`: the published version, proved in a place it hadn't passed in yet. */
  mode: "publish" | "prove"
  startedAt: number
  /** What it's doing now, for a call that finds it still going. */
  step: string
  done: Promise<ProofOutcome>
  outcome?: ProofOutcome
}

interface InLine {
  since: number
  again(): Promise<StartOutcome>
}

interface Unprepared {
  message: string
  shown: boolean
  /** The install is still running, rather than failed or refused. */
  installing?: true
}

interface Setup {
  conversation: string
  since: number
  /** A start in the conversation's app came up the way `app_start` reports it: every process still up a moment past its port. */
  appStarted: boolean
}

type StartOutcome =
  | { kind: "nothing" }
  | ({ kind: "blocked" } & Unprepared)
  | { kind: "waiting"; notes: string[]; message: string }
  | { kind: "elsewhere"; whose: string }
  | { kind: "started"; notes: string[]; lines: string[]; refused: { name: string; reason: string }[]; stillStarting: boolean; address?: string }

/** recipe_save's line on whom publishing reaches: the project's other checkouts that have run its app, those running now, and the versions those run. */
export function reachLine({ others, up, versions }: { others: number; up: number; versions: readonly number[] }): string {
  if (!others) return localWords("No other checkout of this project has run its app on this Mac, so once it's published the next ones start with it.")
  const them = others === 1 ? "the other checkout of this project that has run its app" : `the ${others} other checkouts of this project that have run its app`
  const pinned = versions.length ? ` (${versions.map((version) => `version ${version}`).join(", ")})` : ""
  const running = !up
    ? `${others === 1 ? "It isn't running now, so it takes" : "None runs now, so each takes"} it at its next start.`
    : up === others
      ? `${up === 1 ? "It runs now and keeps the version it" : "All run now and keep the version they"} started with${pinned} until app_start with restart.`
      : `${up === 1 ? "One running now keeps the version it" : `${up} running now keep the version they`} started with${pinned} until app_start with restart; the rest take it at their next start.`
  return localWords(`Published, it reaches ${them} on this Mac. ${running}`)
}

/** What every command Mako runs for an app starts from: the host's environment without Mako's own secrets, with the Thread's values when there's a Thread. */
export function commandEnvironment(environment?: ThreadEnvironment): NodeJS.ProcessEnv {
  const base = childProcessEnv(process.env)
  delete base.ELECTRON_RUN_AS_NODE
  delete base.MAKO_CONVERSATIONS_TOKEN
  applyControlEnvironment(base)
  // Even an accidental agent binding gives an app neither the agent's artifact root nor its private grant.
  applyThreadEnvironment(base, environment && { ...environment, threadDataDir: undefined, variables: undefined })
  // An app isn't the agent: it may name the Session that started it, never prove it.
  delete base.MAKO_SESSION_PROOF
  return base
}

export function environmentTools(deps: Deps): EnvironmentTools {
  const { git } = deps
  const settleMs = deps.settleMs ?? SETTLE_MS
  /**
   * Starts waiting in line for memory, oldest first: when each joined, and
   * how to try it again with the recipe as it is then. Whoever asked, the
   * desk shows it waiting, and it starts by itself once there's room.
   */
  const line = new LineOfApps(() => deps.changed?.())
  let lineTimer: ReturnType<typeof setTimeout> | undefined
  const pressure = deps.pressure ?? memoryPressure
  const followLine = () => {
    if (lineTimer || !line.size) return
    lineTimer = setTimeout(() => {
      void (async () => {
        if ((await pressure().catch(() => "critical")) === "critical") return
        const [app, next] = [...line.entries()].sort((a, b) => a[1].since - b[1].since)[0]!
        const outcome = await next.again().catch(() => undefined)
        if (outcome?.kind !== "waiting") line.delete(app)
      })().finally(() => {
        lineTimer = undefined
        followLine()
      })
    }, deps.lineMs ?? LINE_MS)
    lineTimer.unref?.()
  }
  /** The run installing a checkout: one a spare checkout handed over with it, else the app's own. */
  /** `shown`: only for showing it (`ThreadProcesses.status`). */
  const installOf = async (app: AppKey, checkout: string, options: { shown?: boolean } = {}) => {
    const carrier = (await deps.processes.prepared(checkout)).by ?? app
    return { carrier, status: await installStatus(deps.processes, carrier, options) }
  }
  /** Starts that found their checkout's install still running, by app: each goes ahead once its install has ended. */
  const afterInstall = new Map<AppKey, { checkout: string; again: () => Promise<StartOutcome> }>()
  let installTimer: ReturnType<typeof setTimeout> | undefined
  const followInstalls = () => {
    if (installTimer || !afterInstall.size) return
    installTimer = setTimeout(() => {
      void (async () => {
        for (const [app, { checkout, again }] of Array.from(afterInstall)) {
          const install = (await installOf(app, checkout)).status
          if (install?.state.kind === "running" || install?.state.kind === "starting") continue
          afterInstall.delete(app)
          await again().catch(() => undefined)
        }
      })().finally(() => {
        installTimer = undefined
        followInstalls()
      })
    }, INSTALL_POLL_MS)
    installTimer.unref?.()
  }
  /**
   * Projects an agent is setting up, by main checkout: the conversation that
   * read the guide, when it did, and whether a start of its Thread's app has
   * come up, since a stopped process leaves no record to read that from later.
   */
  const setups = new Map<string, Setup>()
  /** The conversation whose setup's turn ended before a recipe was saved, by main checkout: it may be asking something. */
  const stoppedSetups = new Map<string, string>()
  const appUp = async (app: AppKey) =>
    (await deps.processes.status(app)).some((run) => run.kind === "process" && (run.state.kind === "running" || run.state.kind === "starting"))
  /**
   * The recipe an app runs: its draft if it has one, else the version its
   * running processes started with, else the published one. A version
   * published while the app runs reaches it at its next start.
   */
  const readFor = async (checkout: string, environment: ThreadEnvironment): Promise<Read> => {
    const read = await readRecipe(git, checkout, environment, deps.recipesRoot, deps.where, deps.recipes, deps.approvals)
    if (read.kind !== "ready" || read.draft || read.version === undefined || !read.saved) return read
    const pinned = await runningVersion(read.saved, environment.app)
    if (pinned === undefined || pinned === read.version) return read
    if (!(await appUp(environment.app))) {
      await unpinRunning(read.saved, environment.app)
      return read
    }
    const record = await readVersion(read.saved, pinned)
    if (!record) return read
    const running = { ...read, recipe: record.recipe, version: pinned, from: join(recipeVersions(read.saved), `${pinned}.json`), newer: read.version }
    return deps.where ? inPlace(running, deps.where) : running
  }
  const context = async (conversationId: string): Promise<Context & { read: Read }> => {
    const cwd = deps.cwd(conversationId)
    if (!cwd) throw new Error("Mako isn't running this conversation.")
    const environment = await deps.environment(conversationId, cwd)
    if (!environment) throw new Error("This conversation isn't in a Thread yet, so it has no app or ports of its own.")
    const checkout = await checkoutOf(git, cwd)
    await deps.processes.touch(environment.app, checkout)
    return { environment, checkout, read: await readFor(checkout, environment) }
  }
  const folderContext = async (cwd: string): Promise<Context & { read: Read }> => {
    if (!deps.folder) throw new Error("This Mako can't run apps from the desk.")
    const found = await deps.folder(cwd, true)
    const environment = found.environment!
    await deps.processes.touch(environment.app, found.checkout)
    return { environment, checkout: found.checkout, read: await readFor(found.checkout, environment) }
  }
  const withRecipe = async (conversationId: string): Promise<Ready> => ready(await context(conversationId), deps.tier?.(conversationId) === "full")
  /** `fullAccess`: the agent asking may approve a committed recipe that waits for approval (`recipe_approve`). */
  const ready = ({ read, ...rest }: Context & { read: Read }, fullAccess = false): Ready => {
    if (read.kind === "none" && read.unapproved) throw new Error(unapprovedWords(read.unapproved, fullAccess))
    if (read.kind === "none")
      throw new Error("This project has no recipe yet, so Mako has nothing to start or check. Run what you need yourself on this Thread's ports. recipe_save with guide says how to set one up, which gives every Thread this; do that when the user asks.")
    if (read.kind === "invalid") throw new Error(`The project's recipe is broken, so nothing can start: ${read.message}`)
    return { ...rest, recipe: read.recipe, read }
  }
  /** The processes to run: those named, a target's, or with neither the first target's, or every process when the recipe has no targets. */
  const chosen = (recipe: Recipe, read: { absent?: RecipeAbsent | undefined; where?: RecipeWhere | undefined }, names?: string[], target?: string) => {
    const { absent } = read
    const all = Object.keys(recipe.processes)
    // What this place can't run is named as such, not as something the recipe lacks.
    const here = read.where?.place === "cloud" ? "this cloud machine" : "this computer"
    const needs = (name: string) => absent?.processes.find((process) => process.name === name)?.needs
    const words = (name: string) => `${name} needs ${needs(name) === "mac" ? "a Mac with its screen" : "Linux"}`
    if (target !== undefined) {
      if (absent?.targets.includes(target)) throw new Error(`The target ${target} doesn't run on ${here}: ${absent.processes.map((process) => words(process.name)).join(", ")}.`)
      const found = recipe.targets?.[target]
      if (!found) throw new Error(`The recipe has no target named ${target}; it has ${Object.keys(recipe.targets ?? {}).join(", ") || "none"}.`)
      if (names?.length) throw new Error("Name processes or a target, not both.")
      return found.processes
    }
    if (!names?.length) return Object.values(recipe.targets ?? {})[0]?.processes ?? all
    const elsewhere = names.filter((name) => needs(name) !== undefined)
    if (elsewhere.length) throw new Error(`${elsewhere.map(words).join(", ")}, so ${elsewhere.length === 1 ? "it doesn't" : "they don't"} run on ${here}.`)
    const unknown = names.filter((name) => !all.includes(name))
    if (unknown.length) throw new Error(`The recipe has no process named ${unknown.join(", ")}; it has ${all.join(", ") || "none"}.`)
    return names
  }
  const env = (context: Context, recipe: Recipe, own: Record<string, string> = {}) =>
    ({ ...commandEnvironment({ ...context.environment, values: recipeValues(recipe, context.environment) }), ...own })
  const processSpecs = async (context: Ready, names: string[]): Promise<RunSpec[]> =>
    Promise.all(names.map(async (name) => {
      const { recipe, checkout, environment } = context
      const spec = recipe.processes[name]!
      const cwd = await processCwd(checkout, name, spec)
      const own = processValues(recipe, spec, environment)
      const run: RunSpec = {
        kind: "process",
        name,
        command: spec.command,
        cwd,
        env: env(context, recipe, own),
      }
      // Only the actual app command gets a grant. Its readiness probe and every setup or check keep the base env.
      const { variables } = deps
      if (variables && deps.approvals && deps.where?.place === "local") {
        run.variables = async () => {
          const granted = await variables.prepareApp(checkout, cwd, async () => {
            const next = await readFor(checkout, environment)
            return next.kind === "ready" && next.from === context.read.from && recipeFingerprint(next.recipe) === recipeFingerprint(recipe)
              && await processCwd(checkout, name, spec) === cwd
          })
          const key = (name: string) => onWindows() ? name.toUpperCase() : name
          const reserved = new Set(Object.keys(own).map(key))
          return Object.fromEntries(Object.entries(granted).filter(([name]) => !reserved.has(key(name))))
        }
      }
      const port = processPort(spec, context.environment)
      if (port !== undefined) run.port = port
      if (spec.ready) run.ready = spec.ready
      return run
    }))
  /** A checkout's linked step fitted to its shared install, one fit at a time per checkout and step; one that takes longer than a call waits answers `building` and goes on. */
  const fitting = new Map<string, Promise<FitResult>>()
  const fitShared = async (installs: SharedInstalls, checkout: string, step: PrepareStep, root: string): Promise<FitResult> => {
    const id = `${checkout}\0${step.command}`
    let work = fitting.get(id)
    if (!work) {
      work = installs.fit(git, checkout, step, [root]).finally(() => fitting.delete(id))
      fitting.set(id, work)
    }
    let timer: NodeJS.Timeout | undefined
    const waited = await Promise.race([work, new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), settleMs)
    })]).finally(() => clearTimeout(timer))
    if (waited) return waited
    const key = await installKey(git, checkout, step)
    return { kind: "building", key, log: installs.log(key) }
  }
  /**
   * Runs the recipe's install and catch-up steps whose inputs changed; a
   * message when the checkout isn't ready yet, `shown` when the desk's view
   * already says why.
   */
  const prepare = async (current: Context & { recipe: Recipe }): Promise<Unprepared | undefined> => {
    const steps = current.recipe.prepare
    if (!steps.length) return undefined
    const { app } = current.environment
    const { checkout } = current
    const settled = async (): Promise<Unprepared | undefined> => {
      const record = await deps.processes.prepared(checkout)
      const status = await installStatus(deps.processes, record.by ?? app)
      if (status?.state.kind === "running") {
        const handed = record.by ? ", which started before this Thread took the checkout" : ""
        return { shown: true, installing: true, message: `Preparing this checkout (${status.command})${handed}; it keeps going. Call again to wait for it, or app_logs with process "prepare" to watch it.` }
      }
      if (!record.pending) return undefined
      // A spare checkout's install ran without this Thread's values; what it didn't finish runs now as the Thread's own.
      if (record.by) {
        const passed = status?.state.kind === "exited" && status.state.code === 0
        await settleHanded(deps.processes, checkout, passed ? await movableInstalls(git, checkout, steps, record.pending) : {})
        return undefined
      }
      if (!status) {
        // Stopped before it finished, and its run forgotten: it runs again now.
        await deps.processes.savePrepared(checkout, { done: record.done })
        return undefined
      }
      const passed = status.state.kind === "exited" && status.state.code === 0
      await deps.processes.savePrepared(checkout, { done: passed ? { ...record.done, ...(await installedDigests(git, checkout, steps, record.pending)) } : record.done })
      if (passed) return undefined
      return { shown: true, message: `Preparing this checkout ${checkResult(status)}${took(status)}, so nothing started; it runs again on the next start. It ran: ${status.command}\n\n${await runOutput(deps.processes, app, PREPARE_KEY)}` }
    }
    const earlier = await settled()
    if (earlier) return earlier
    const record = await deps.processes.prepared(checkout)
    const found = await installsDue(git, checkout, steps, record.done, deps.installs)
    if (!found.length) return undefined
    const root = await projectRoot(git, checkout)
    const due: typeof found = []
    for (const entry of found) {
      if (!entry.step.link || !deps.installs || root === checkout) {
        due.push(entry)
        continue
      }
      // A linked step's outputs become the shared install of this checkout's own inputs; no install runs here.
      const fit = await fitShared(deps.installs, checkout, entry.step, root)
      if (fit.kind === "building")
        return { shown: false, installing: true, message: `Installing this checkout's packages (${entry.step.command}) into the shared install for its ${entry.step.inputs.join(", ")}, which every checkout with the same inputs then links in milliseconds; it keeps going. Call again to wait for it. Its output so far is in ${fit.log}.` }
      if (fit.kind === "linked" || fit.kind === "current") {
        const current = await deps.processes.prepared(checkout)
        await deps.processes.savePrepared(checkout, { ...current, done: { ...current.done, [entry.command]: entry.digest } })
        continue
      }
      // Its own packages, or a shared install that couldn't be built: the step runs here, as it always did.
      due.push(entry)
    }
    if (!due.length) return undefined
    // An install over the links would write into the packages they reach.
    if (due.some(({ step }) => step.link)) await ownPackages(git, checkout, due.map(({ step }) => step))
    await deps.processes.savePrepared(checkout, { ...record, pending: Object.fromEntries(due.map((step) => [step.command, step.digest])) })
    const command = installCommand(due)
    const result = await deps.processes.start(app, [{ kind: "prepare", name: "checkout", command, cwd: checkout, env: env(current, current.recipe) }])
    if (result.refused.length) {
      await deps.processes.savePrepared(checkout, record)
      return { shown: false, message: `This checkout needs preparing (${command}) because ${await prepareReason(current.recipe, checkout)}, which can't run while the app does: stop it with app_stop, then call again.` }
    }
    await deps.processes.settle(app, [PREPARE_KEY], settleMs)
    return settled()
  }
  /** Catch up older worktrees with the recipe's carry, keeping their own edits and the copies they made their own. */
  const borrowing = deps.borrowing ?? CheckoutBorrowing.inMemory(git)
  const bringCheckoutFiles = async ({ checkout, recipe, environment }: Context & { recipe: Recipe }) => {
    const root = await projectRoot(git, checkout)
    if (root === checkout) return
    // A link never replaces what the worktree has; a copy makes an entry the recipe stopped linking the worktree's own.
    await borrowing.bring(environment.thread ?? checkout, root, checkout, recipe.carry ?? [])
  }
  /**
   * Why a copy of the app doesn't fit now, by its project's estimate: free
   * memory is less than a copy's peak, or the container runtime's machine has
   * less left than its containers'.
   */
  const shortFor = async (checkout: string): Promise<string | undefined> => {
    const [estimate, free, look] = await Promise.all([
      projectRoot(git, checkout).then((root) => deps.processes.estimate(root)),
      (deps.freeMemory ?? freeMemory)().catch(() => undefined),
      recentMemory(ROOM_MEMORY_MS),
    ])
    if (estimate.kind !== "ready") return undefined
    if (free && free.freeBytes < estimate.peakBytes)
      return `Each copy of this app peaks around ${bytes(estimate.peakBytes)} (the median of its recent runs) and ${bytes(free.freeBytes)} is free`
    const runtime = look?.containerRuntime
    const left = runtime ? Math.max(0, runtime.totalBytes - runtime.usedBytes) : undefined
    if (estimate.containerBytes && runtime && left !== undefined && left < estimate.containerBytes)
      return `Each copy's containers peak around ${bytes(estimate.containerBytes)} and the container runtime's machine has ${bytes(left)} of its ${bytes(runtime.totalBytes)} left`
    return undefined
  }
  /**
   * Under memory pressure, or when the app's copies peak at more than is
   * free, stops other Threads' quiet apps first; the start waits only while
   * the machine stays critical.
   */
  const makeRoom = async (app: AppKey, checkout: string): Promise<{ refused?: string; notes: string[] }> => {
    const notes: string[] = []
    const roomy = async () => (await pressure()) === "normal" && !(await shortFor(checkout))
    if (await roomy()) return { notes }
    const now = (deps.now ?? Date.now)()
    const others = (await deps.processes.active()).filter((entry) => entry.app !== app)
    // A spare checkout's install is for a Thread nobody has started yet, so it goes first; one handed to a Thread left a link where it was.
    const ahead = (await Promise.all(others.map(async (entry) => {
      const checkout = deps.processes.checkoutOf(entry.app)
      return checkout && isSpareCheckout(checkout) && !(await lstat(checkout).catch(() => undefined))?.isSymbolicLink() ? [entry] : []
    }))).flat()
    if (ahead.length) {
      for (const entry of ahead) await deps.processes.stop(entry.app)
      notes.push(`Stopped the install of ${ahead.length === 1 ? "a checkout" : `${ahead.length} checkouts`} kept ready for new Threads, to make room.`)
      if (await roomy()) return { notes }
    }
    for (const quiet of others.filter((entry) => !ahead.includes(entry) && entry.usedAt < now - EVICT_QUIET_MS).sort((a, b) => a.usedAt - b.usedAt)) {
      await deps.processes.stop(quiet.app)
      notes.push(`Stopped the quiet app of ${deps.whose?.(quiet.app) || quiet.app} (${bytes(quiet.memoryBytes)}, unused for ${minutes(now - quiet.usedAt)}) to make room.`)
      if (await roomy()) return { notes }
    }
    const level = await pressure()
    if (level === "normal") {
      const short = await shortFor(checkout)
      return { notes: short ? [...notes, `${short}; the app starts anyway.`] : notes }
    }
    if (level !== "critical") return { notes: [...notes, localWords("This Mac is short of memory; the app starts anyway.")] }
    const running = (await deps.processes.active()).filter((entry) => entry.app !== app)
      .map((entry) => `${deps.whose?.(entry.app) || entry.app} (${bytes(entry.memoryBytes)}, used ${minutes(now - entry.usedAt)} ago)`)
    return {
      notes,
      refused: localWords(`Waiting in line for memory: this Mac is critically short of memory${running.length ? `, with these apps running: ${running.join(", ")}` : ""}. Nothing has started yet; Mako starts it by itself once there's room, and app_status shows when. If it can't wait, ask the user whether to stop one of those apps; app_stop takes it out of the line.`),
    }
  }
  const packagesSummary = async (read: Read, checkout: string) => {
    if (read.kind !== "ready" || !read.recipe.prepare.some((step) => step.link)) return undefined
    const linked = await linkedEntries(git, checkout, read.recipe.prepare)
    if (!linked.length) return "This checkout's own (installed or cloned here, or the main checkout); install as usual."
    const { installs } = deps
    const stale = installs ? (await Promise.all(read.recipe.prepare.filter((step) => step.link).map(async (step) => await installs.state(git, checkout, step) === "stale" ? [step] : []))).flat() : []
    const reach = installs ? "the shared install of this checkout's lockfile, which other checkouts with the same lockfile use too" : "the main checkout's"
    return [
      `${linked.join(", ")} link each entry to ${reach}. Call app_own_packages before you install, add, remove or upgrade a dependency here; an install over the links writes into theirs.`,
      stale.length ? `${stale.flatMap((step) => step.inputs).join(", ")} changed since they were linked; the next app_start or app_check links the install that matches.` : undefined,
    ].filter(Boolean).join(" ")
  }
  const sharedSummary = async (read: Read, checkout: string) => {
    if (read.kind !== "ready") return undefined
    const shared = await linkedCarry(git, checkout, read.recipe)
    return shared.length
      ? `${shared.join(", ")} ${shared.length === 1 ? "is" : "are"} linked to the main checkout's, so a write there changes it for every Thread. worktree_bring with an entry and no link makes it this checkout's own first.`
      : undefined
  }
  const prepareSummary = async (recipe: Recipe, checkout: string) => {
    const { done, pending, by } = await deps.processes.prepared(checkout)
    const root = await projectRoot(git, checkout)
    const { installs } = deps
    const linked = root === checkout || installs ? [] : await linkedEntries(git, checkout, recipe.prepare)
    const handed = by && (await installStatus(deps.processes, by))?.state.kind === "running" ? pending : undefined
    return Object.fromEntries(await Promise.all(recipe.prepare.map(async (step) => {
      if (handed?.[step.command] !== undefined) return [step.command, "installing now, in a run that started before this Thread took the checkout; a start waits for it"] as const
      const shared = installs && step.link && root !== checkout ? await installs.state(git, checkout, step) : undefined
      if (shared === "fits") return [step.command, "up to date"] as const
      if (shared === "stale") return [step.command, "links the shared install of its inputs before the next start or check"] as const
      const digest = await inputsDigest(git, checkout, step.inputs)
      // As prepare() decides: linked packages need no install while the inputs match the main checkout's.
      const current = done[step.command] === digest || (step.link === true && linked.length > 0 && (await inputsDigest(git, root, step.inputs)) === digest)
      return [step.command, current ? "up to date" : "runs before the next start or check"] as const
    })))
  }
  /** Other checkouts of this project with the app's processes up: a recipe that runs one copy at a time waits for them. */
  const copiesElsewhere = async (current: Context): Promise<AppKey[]> => {
    const project = await projectRoot(git, current.checkout)
    const found: AppKey[] = []
    for (const other of await deps.processes.active()) {
      if (other.app === current.environment.app) continue
      const checkout = deps.processes.checkoutOf(other.app)
      if (!checkout || (await projectRoot(git, checkout).catch(() => checkout)) !== project) continue
      const runs = await deps.processes.status(other.app)
      if (runs.some((run) => run.kind === "process" && (run.state.kind === "running" || run.state.kind === "starting"))) found.push(other.app)
    }
    return found
  }
  /** Follows what this checkout's links reach in the main checkout, as its app comes up. */
  const followLinks = async (current: Ready) => {
    const { app } = current.environment
    if (!deps.linkWrites) return
    // A step whose packages link into a shared install is followed there; the rest of what links, in the main checkout.
    const { installs } = deps
    const shared = installs ? (await Promise.all(current.recipe.prepare.filter((step) => step.link).map(async (step) => {
      const held = await installs.held(git, current.checkout, step).catch(() => undefined)
      const stamp = held?.kind === "shared" ? await installs.stamp(held.key) : undefined
      return stamp ? [{ step, reach: { root: installs.folder(stamp.key), entries: stamp.entries.map((entry) => ({ entry, folder: true })) } }] : []
    }))).flat() : []
    const rest = { ...current.recipe, prepare: current.recipe.prepare.map((step) => shared.some((item) => item.step === step) ? { ...step, link: false } : step) }
    const reach = await linkReach(git, await projectRoot(git, current.checkout), rest).catch(() => undefined)
    if (reach || shared.length) await deps.linkWrites.begin(app, [...reach ? [reach] : [], ...shared.map((item) => item.reach)])
    else deps.linkWrites.end(app)
  }
  /** Where linked writes landed, in words: a shared install the checkout's packages link to, or the main checkout. */
  const writtenPlace = (root: string) => deps.installs && root.startsWith(`${deps.installs.root}${sep}`) ? "the shared install this checkout's packages link to" : "the main checkout"
  const writtenText = (paths: string[]) => (paths.length > 8 ? `${paths.slice(0, 8).join(", ")} and ${paths.length - 8} more` : paths.join(", "))
  const linkWritesSummary = async (app: AppKey, read: Read, checkout: string) => {
    if (read.kind !== "ready") return undefined
    const written = await deps.linkWrites?.written(app)
    if (!written || (!written.paths.length && !written.lost) || !(await appUp(app))) return undefined
    const place = writtenPlace(written.root)
    if (!written.paths.length) return `Since this app came up, file events in ${place} were lost (${written.root}), so whether anything wrote through the links isn't known.`
    const here = written.root === checkout
    return `Since this app came up, ${writtenText(written.paths)} changed in ${place} (${written.root}), inside what worktrees link to${here ? "" : ", through this checkout's links or another's"}. That changes every linked Thread's copy. If this app or an agent here wrote it, set "link": false for that entry in the recipe${here ? "" : ", and make this checkout's own first: app_own_packages for install outputs, worktree_bring with the entry and no link for carry"}.`
  }
  /**
   * A cloud start of a published version that passed no proof on a cloud machine, said before it runs: the same
   * checks may meet what only differs here (a value, a patched process, a missing tool). Undefined otherwise.
   */
  const unprovedHere = async (current: Ready): Promise<string | undefined> => {
    const { read } = current
    if (read.where?.place !== "cloud" || read.draft || read.version === undefined || !read.saved) return undefined
    const record = await readVersion(read.saved, read.version)
    if (!record) return undefined
    const proofs = placedProofs(record)
    if (proofs.cloud?.steps.every((step) => step.passed)) return undefined
    const local = proofs.local?.steps.every((step) => step.passed)
    return `Version ${read.version} of the recipe ${local ? "was proved on a Mac but never on a cloud machine" : "hasn't passed a proof yet"}: it runs here as its cloud part says, and a failure here may be what only differs here, such as a value, a patched process or a tool the machine lacks.`
  }
  /**
   * The recipe's refresh, as the app starts with none of its processes up: brings the checkout current. A failed step
   * is said beside the start, with where its log is, and the app starts anyway; it runs again at the next start.
   */
  const refreshBefore = async (current: Ready, before: RunStatus[]): Promise<string | undefined> => {
    if (!deps.refresh || !current.recipe.refresh?.length) return undefined
    if (before.some((entry) => entry.kind === "process" && (entry.state.kind === "running" || entry.state.kind === "starting"))) return undefined
    const run = await deps.refresh.run(current.checkout, current.recipe, env(current, current.recipe), "the app started")
    const failed = run && failedWords(run)
    if (!run || !failed) return undefined
    return `The recipe's refresh step ${failed} before the app started, which started anyway; it runs again at the next start. Its output is in ${deps.refresh.logFile(current.checkout)}:\n${run.log.split("\n").slice(-20).join("\n")}`
  }
  /** Starts the named processes, or all; under critical memory it joins the line with `again`, unless `anyway`. */
  const startIn = async (current: Ready, names: string[] | undefined, again: () => Promise<StartOutcome>, anyway = false): Promise<StartOutcome> => {
    const picked = chosen(current.recipe, current.read, names)
    if (!picked.length) return { kind: "nothing" }
    // On a cloud machine a named secret comes from the account's secret store, in a carried file, or from the
    // machine's environment: one neither has is said now, not as a crash midway.
    if (current.read.where?.place === "cloud") {
      const missing = (current.recipe.secretNames ?? []).filter((name) => !deps.hasSecret?.(name))
      if (missing.length) throw new Error(`This cloud machine has no value for ${missing.join(", ")}, which the recipe names as ${missing.length === 1 ? "a secret" : "secrets"} the app reads, so nothing was started. A cloud machine gets the files the recipe carries from the person's account, once they copy them to the cloud in Settings › Projects & Git; until then, or after they removed one there, it isn't here. Never ask for a value or write one yourself: tell the person what's missing.`)
    }
    const { app } = current.environment
    const before = await deps.processes.status(app)
    const idle = picked.filter((name) => !before.some((entry) => entry.kind === "process" && entry.name === name && (entry.state.kind === "running" || entry.state.kind === "starting")))
    let notes: string[] = []
    if (idle.length && current.recipe.oneAtATime) {
      const [holder] = await copiesElsewhere(current)
      if (holder) {
        line.delete(app)
        return { kind: "elsewhere", whose: deps.whose?.(holder) || holder }
      }
    }
    await bringCheckoutFiles(current)
    if (idle.length) {
      const preparing = await prepare(current)
      if (preparing?.installing) {
        afterInstall.set(app, { checkout: current.checkout, again })
        followInstalls()
        const command = (await installOf(app, current.checkout)).status?.command ?? "the recipe's install"
        return { kind: "blocked", shown: true, message: `Preparing this checkout (${command}); the app starts by itself once it's done, and app_status shows when. app_logs with process "prepare" watches it.` }
      }
      if (preparing) return { kind: "blocked", ...preparing }
      const refreshed = await refreshBefore(current, before)
      const room = anyway ? { notes: [] } : await makeRoom(app, current.checkout)
      if (room.refused) {
        line.set(app, { since: line.get(app)?.since ?? (deps.now ?? Date.now)(), again })
        followLine()
        return { kind: "waiting", notes: room.notes, message: room.refused }
      }
      notes = refreshed ? [...room.notes, refreshed] : room.notes
    }
    line.delete(app)
    const unproved = await unprovedHere(current)
    if (unproved) notes = [...notes, unproved]
    if (idle.length) await deps.processes.ofProject(app, await projectRoot(git, current.checkout))
    const fresh = !before.some((entry) => entry.kind === "process" && (entry.state.kind === "running" || entry.state.kind === "starting"))
    if (fresh) await followLinks(current)
    const result = await deps.processes.start(app, await processSpecs(current, picked))
    if (fresh && result.started.length && current.read.saved && current.read.version !== undefined)
      await pinRunning(current.read.saved, app, current.read.version)
    const statuses = await deps.processes.settle(app, picked.map((name) => runKey("process", name)), settleMs)
    if (picked.every((name) => statuses.find((entry) => entry.kind === "process" && entry.name === name)?.state.kind === "running"))
      for (const setup of setups.values()) {
        const cwd = deps.cwd(setup.conversation)
        if (cwd && (await deps.environment(setup.conversation, cwd).catch(() => undefined))?.app === app) setup.appStarted = true
      }
    const lines = await Promise.all(picked.map(async (name) => {
      const refused = result.refused.find((entry) => entry.name === name)
      if (refused) return `${name}: not started. ${refused.reason}`
      const status = statuses.find((entry) => entry.name === name)
      const already = !result.started.includes(name)
      return `${name}: ${describe(status)}${already && status?.state.kind === "running" ? " (it was already running)" : ""}${await failureTail(deps.processes, app, status)}`
    }))
    return { kind: "started", notes, lines, refused: result.refused, stillStarting: statuses.some((status) => status.state.kind === "starting"), address: appAddress(current.recipe, current.environment, [...statuses, ...before]) }
  }
  const startText = (outcome: StartOutcome): string => {
    if (outcome.kind === "nothing") return "The recipe names no processes to start."
    if (outcome.kind === "blocked") return outcome.message
    if (outcome.kind === "waiting") return [...outcome.notes, outcome.message].join("\n")
    if (outcome.kind === "elsewhere")
      return localWords(`Only one copy of this project's app runs at a time on this Mac (the recipe sets oneAtATime), and ${outcome.whose} has it running, so nothing started here. Ask the user whether to stop that copy; never stop it yourself.`)
    return [
      ...outcome.notes,
      ...outcome.lines,
      outcome.address ? `App: ${outcome.address}` : undefined,
      outcome.stillStarting ? `Still starting after ${Math.round(settleMs / 1000)} seconds; call app_status to see when it's up, or app_logs to see why not.` : undefined,
    ].filter(Boolean).join("\n")
  }
  const again = (conversationId: string, names?: string[]) => async (): Promise<StartOutcome> => {
    const current = await withRecipe(conversationId)
    return startIn(current, names, again(conversationId, names))
  }
  /** A desk start of `target`, or of the first target's processes when there's none or the recipe no longer has it. */
  const deskStart = (current: Ready, cwd: string, target: string | undefined, anyway = false) => {
    const known = knownTarget(current.recipe, target)
    return startIn(current, known === undefined ? undefined : chosen(current.recipe, current.read, undefined, known), deskAgain(cwd, known), anyway)
  }
  const deskAgain = (cwd: string, target?: string) => async (): Promise<StartOutcome> => deskStart(ready(await folderContext(cwd)), cwd, target)
  const start = async (conversationId: string, names?: string[], target?: string) => {
    const current = await withRecipe(conversationId)
    const picked = chosen(current.recipe, current.read, names, target)
    return startText(await startIn(current, picked, again(conversationId, picked)))
  }
  /** Stops the named processes, or the whole app with its install step and any check under way; finished checks keep their results. */
  const stopIn = async ({ environment, checkout, read }: Context & { read?: Read }, names?: string[]) => {
    if (names?.length && read?.kind === "ready") chosen(read.recipe, read, names)
    afterInstall.delete(environment.app)
    const runs = await deps.processes.status(environment.app)
    const up = (status: RunStatus) => status.state.kind === "running" || status.state.kind === "starting"
    const picked = runs.filter((status) => names?.length ? status.kind === "process" && names.includes(status.name) : status.kind !== "check" || up(status))
    // What it holds open is gone once it stops, and a probe names who changed a folder by it.
    const before = names?.length ? undefined : await deps.processes.footprint(environment.app, [checkout, environment.dataDir])
    if (before?.pids.length) await deps.traces.refresh([{ folder: before.folder, pids: before.pids }]).catch(() => {})
    await deps.processes.stop(environment.app, picked.map((status) => runKey(status.kind, status.name)))
    // The whole app includes an install a spare checkout handed over with this one.
    const handed = names?.length ? undefined : await installOf(environment.app, checkout)
    if (handed && handed.carrier !== environment.app) {
      await deps.processes.stop(handed.carrier)
      if (handed.status) picked.push(handed.status)
    }
    const inLine = line.delete(environment.app)
    const were = picked.filter(up).map((status) => status.kind === "check" ? `the ${status.name} check` : status.kind === "prepare" ? "the prepare step" : status.name)
    const { leftovers, pids, folder } = await deps.processes.footprint(environment.app, [checkout, environment.dataDir])
    if (!pids.length) {
      deps.linkWrites?.end(environment.app)
      await deps.traces.refresh([{ folder, pids: [], ended: true }]).catch(() => {})
    }
    return { were, inLine, leftovers }
  }
  /** What the app left running, once each has had `leaveMs` to exit by itself: those that did, with when, and those still there. */
  const leaving = async ({ environment, checkout }: Context, leftovers: Leftover[]) => {
    const began = Date.now()
    const gone = new Map<number, number>()
    let stayed = leftovers
    while (stayed.length && Date.now() - began < (deps.leaveMs ?? LEAVE_MS)) {
      await new Promise((resolve) => setTimeout(resolve, LEAVE_POLL_MS))
      const now = (await deps.processes.footprint(environment.app, [checkout, environment.dataDir])).leftovers
      for (const entry of stayed) if (!now.some((left) => left.pid === entry.pid)) gone.set(entry.pid, Date.now() - began)
      stayed = now
    }
    return { gone: leftovers.flatMap((entry) => gone.has(entry.pid) ? [{ ...entry, ms: gone.get(entry.pid)! }] : []), stayed, waited: Date.now() - began }
  }
  /** The servers this Thread's agents left running by hand, each by the name app_stop takes; undefined with none. */
  const leftRunning = async (environment: ThreadEnvironment, checkout: string, now: number) => {
    const servers = serversAt(await deps.servers?.running().catch(() => []) ?? [], environment.app, checkout)
    if (!servers.length) return undefined
    return Object.fromEntries(servers.map((server) => [server.id, [
      `${server.command} on port ${server.ports.join(", ")}`,
      `up since ${when(server.startedAt, now)}`,
      server.thread === (environment.thread ?? environment.app) ? "this Thread's agent started it by hand, and app_stop with this name in processes stops it" : `started by ${serverThread(server)?.title ? `the Thread "${serverThread(server)!.title}"` : "another Thread"}: leave it alone`,
    ].join("; ")]))
  }
  /** Stops this Thread's own servers of those names, and says so of each. */
  const stopServers = async (conversationId: string, ids: string[]): Promise<string[]> => {
    const { environment } = await context(conversationId)
    const running = await deps.servers?.running() ?? []
    return Promise.all(ids.map(async (id) => {
      const server = running.find((each) => each.id === id)
      if (!server) return `${id} isn't running.`
      if (server.thread !== (environment.thread ?? environment.app)) return `Another Thread's agent started ${id}, so it stays up: ask the user before stopping it.`
      await deps.servers?.stop(id, "its Thread's agent stopped it")
      return `Stopped ${server.command} (${id}).`
    }))
  }
  const stop = async (conversationId: string, asked?: string[]): Promise<string> => {
    const servers = asked?.filter(isServerId) ?? []
    if (!servers.length) return stopApp(conversationId, asked)
    const names = asked!.filter((name) => !isServerId(name))
    return [...await stopServers(conversationId, servers), ...names.length ? [await stopApp(conversationId, names)] : []].join("\n")
  }
  const stopApp = async (conversationId: string, names?: string[]) => {
    const current = await context(conversationId)
    const { were, inLine, leftovers } = await stopIn(current, names)
    const { gone, stayed, waited } = await leaving(current, leftovers)
    const seconds = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`
    const went = gone.length
      ? ` Still running at first, then gone by ${gone.length === 1 ? "itself" : "themselves"}: ${gone.map((entry) => `pid ${entry.pid} (${entry.command}) after ${seconds(entry.ms)}`).join("; ")}.`
      : ""
    const left = stayed.length
      ? ` Still running ${seconds(waited)} later, though, and likely left behind by the app: ${stayed.map((entry) => `pid ${entry.pid} (${entry.command})`).join("; ")}. Each started since the app came up and outlived the process that started it, so no stop reaches it; ${stayed.every((entry) => entry.sure) ? "each carries the app's mark" : "each carries the app's mark or works in this checkout or data folder"}. Stop one yourself if it's the app's and shouldn't outlive it.`
      : ""
    const running = await deps.processes.appContainers(current.environment.app)
    const contained = running?.length
      ? ` Its containers ${running.map((container) => container.name).join(", ")} are still running: a stop ends what Mako started, and Compose or docker run with -d hands containers to the runtime. Stop them with docker compose down (or docker stop) if they shouldn't outlive the app, and run Compose in the foreground as one of the recipe's processes so the next stop ends them.`
      : ""
    if (were.length) return `Stopped ${were.join(", ")}, with every process each had started.${went}${left}${contained}`
    return (inLine ? "Nothing was running; the start waiting for memory was taken out of the line." : "Nothing was running.") + went + left + contained
  }
  const probe = async ({ environment, checkout }: Context): Promise<AppProbeView> => {
    const { pids, commands, leftovers, since, records, folder } = await deps.processes.footprint(environment.app, [checkout, environment.dataDir])
    const own = [checkout, environment.dataDir, records].filter(Boolean)
    const input: ProbeInput = {
      folder,
      traces: deps.traces,
      pids,
      commands,
      leftovers,
      own,
      skip: [...own, await projectRoot(git, checkout), join(homedir(), ".mako")],
      ports: { first: environment.port, last: environment.port + environment.ports - 1 },
      owner: async (port) => {
        const owner = await deps.processes.portOwner(port)
        return owner ? deps.processes.ownerName(owner, environment.app) : "nothing listening now"
      },
    }
    if (since !== undefined) input.since = since
    if (deps.now) input.now = deps.now
    const containers = await deps.processes.appContainers(environment.app)
    if (containers) input.containers = containers
    return probeApp(input)
  }
  /** Apps seen running at the last look; one gone since gets its trace closed. */
  let wereActive = new Map<string, AppKey>()
  const traceApps = async (): Promise<number> => {
    const apps = await deps.processes.active()
    const active = new Map(apps.map(({ folder, app }) => [folder, app]))
    const ended = [...wereActive].filter(([folder]) => !active.has(folder))
    wereActive = active
    for (const [, app] of ended) deps.linkWrites?.end(app)
    if (ended.length) await deps.traces.refresh(ended.map(([folder]) => ({ folder, pids: [], ended: true })))
    return apps.length
  }
  /**
   * Check runs a conversation hasn't had the result of yet, by app, tier and
   * conversation: the run its last app_check started or joined, and that
   * run's result once a newer run replaced it. Its next app_check gets this
   * instead of starting a run, so calling again to wait never loses a result.
   */
  const owed = new Map<string, { startedAt: number; result?: string }>()
  const owedKey = (app: AppKey, tier: CheckTier, conversation: string) => `${app}\0${tier}\0${conversation}`
  const checkRun = async (app: AppKey, tier: CheckTier) => (await deps.processes.status(app)).find((entry) => entry.kind === "check" && entry.name === tier)
  /** Each step of a run of steps as that run has it so far. */
  const runSteps = async (app: AppKey, status: RunStatus, read?: Map<string, StepRecord>): Promise<StepResult[]> => {
    const steps = stepsOf(status.command) ?? []
    const records = read ?? await deps.processes.steps(app, runKey("check", status.name))
    return runStepStates(steps, records, { startedAt: status.startedAt, up: isUp(status) }).map((state, index) => ({ step: steps[index]!, state }))
  }
  /** Each step of the check as it stands: the run under way's state for the steps it runs, and every other step's last result. */
  const checkStepsNow = async (app: AppKey, plan: CheckPlan, status: RunStatus | undefined): Promise<StepResult[]> => {
    const records = await deps.processes.steps(app, runKey("check", plan.run))
    const running = status && isUp(status) && status.name === plan.run ? await runSteps(app, status, records) : []
    return (plan.steps ?? []).map((step) => {
      const inRun = running.find((entry) => entry.step.name === step.name && entry.step.command === step.command)
      return inRun ?? { step, state: recordState(records.get(step.name), step.command) }
    })
  }
  /** A check as the desk shows it; a check of steps passes once every step's last result is a pass of the recipe's command. */
  const checkViewOf = async (app: AppKey, tier: CheckTier, check: RecipeCheck, status: RunStatus | undefined): Promise<AppCheckView> => {
    const plan = checkPlan(tier, `${tier} check`, check)
    if (!plan.steps) return checkView(tier, plan.command, status)
    const results = await checkStepsNow(app, plan, status)
    const view: AppCheckView = { tier, command: plan.steps.map((step) => `${step.name}: ${step.command}`).join("; "), state: stepsState(results, status), steps: results.map(stepView) }
    const ends = results.flatMap(({ state }) => ("at" in state ? [state.at] : []))
    if ((view.state === "passed" || view.state === "failed") && ends.length) view.at = Math.max(...ends)
    return view
  }
  /** A check's last result in one line for app_status; a check of steps says each step's. */
  const checkSummary = async (app: AppKey, tier: CheckTier, check: RecipeCheck | undefined, status: RunStatus | undefined, now: number): Promise<string> => {
    if (!Array.isArray(check)) return checkLine(check, status, now)
    const results = await checkStepsNow(app, checkPlan(tier, `${tier} check`, check), status)
    const state = stepsState(results, status)
    const ends = results.flatMap((entry) => ("at" in entry.state ? [entry.state.at] : []))
    const head = state === "running" ? "running"
      : state === "never" ? (results.some((entry) => entry.state.kind !== "never") ? "not every step has run yet" : "not run yet")
      : `${state} ${when(Math.max(...ends), now)}`
    return `${head}: ${resultsLine(results, now)}`
  }
  /** Each failed step's own output, sharing one reply's room between them. */
  const failedOutputs = async (app: AppKey, run: string, results: StepResult[]): Promise<string[]> => {
    const failed = results.filter((entry) => entry.state.kind === "failed")
    const share = { lines: Math.floor(OUTPUT_BUDGET.lines / Math.max(1, failed.length)), chars: Math.floor(OUTPUT_BUDGET.chars / Math.max(1, failed.length)) }
    return Promise.all(failed.map(async ({ step, state }) => {
      const output = await deps.processes.output(app, runKey("check", run), step.name).catch(() => undefined)
      return `${step.name} ${stepWords(state, 0)}. It ran: ${step.command}\n\n${output ? presentOutput(output.text, output.log, share) : "(its output couldn't be read)"}`
    }))
  }
  const checkReport = async (app: AppKey, tier: CheckTier, status: RunStatus | undefined, plan: CheckPlan) => {
    const actual = status?.command ?? plan.command
    const ran = stepsOf(actual)
    if (!plan.steps && !ran) {
      const stale = actual !== plan.command ? ` It ran ${actual}, and the recipe now names a different ${tier} check, so this run doesn't prove it. Call app_check again to run the current recipe.` : ""
      const passed = status?.state.kind === "exited" && status.state.code === 0
      if (passed) return `The ${tier} check passed${took(status)}.${stale}`
      return `The ${tier} check ${checkResult(status)}${took(status)}.${stale || ` It ran: ${actual}`}\n\n${await runOutput(deps.processes, app, runKey("check", tier))}`
    }
    if (!status || !ran) {
      const stale = ` It ran ${describeRun(actual)}, and the recipe now names a different ${tier} check, so this run doesn't prove it. Call app_check again to run the current recipe.`
      return `The ${tier} check ${checkResult(status)}${took(status)}.${status ? stale : ""}`
    }
    const results = await runSteps(app, status)
    const verdict = status.state.kind === "exited" ? (status.state.code === 0 ? "passed" : "failed") : checkResult(status)
    const only = plan.steps && ran.length < plan.steps.length ? ` (only ${ran.map((step) => step.name).join(", ")})` : ""
    const stale = changedSteps(ran, plan.steps).length
      ? ` The recipe's ${tier} check changed after this run started (${changedSteps(ran, plan.steps).join(", ")}), so this run doesn't prove it. Call app_check again to run the current recipe.`
      : ""
    const others = (plan.steps ?? []).filter((step) => !ran.some((entry) => entry.name === step.name))
    const records = others.length ? await deps.processes.steps(app, runKey("check", plan.run)) : new Map<string, StepRecord>()
    const failed = results.filter((entry) => entry.state.kind === "failed").map((entry) => entry.step.name)
    const now = (deps.now ?? Date.now)()
    const last = (step: CheckStep) => {
      const state = recordState(records.get(step.name), step.command)
      return `${step.name} ${stepWords(state, now)}${"at" in state ? ` (${when(state.at, now)})` : ""}`
    }
    return [
      `The ${tier} check${only} ${verdict}${took(status)}: ${resultsLine(results, now)}.${stale}`,
      ...await failedOutputs(app, plan.run, results),
      others.length ? `Not in this run, with their last results: ${others.map(last).join("; ")}.` : undefined,
      failed.length && failed.length < (plan.steps ?? ran).length ? `Once you've fixed it, app_check with steps ${JSON.stringify(failed)} runs only ${failed.length === 1 ? "that step" : "those steps"}.` : undefined,
    ].filter(Boolean).join("\n\n")
  }
  /** Before a new run replaces a finished one, keeps its result for each conversation still owed it. */
  const keepOwedResults = async (app: AppKey, tier: CheckTier, plan: CheckPlan) => {
    const status = await checkRun(app, tier)
    if (!status || status.state.kind === "running" || status.state.kind === "starting") return
    const waiting = [...owed.entries()].filter(([key, entry]) => key.startsWith(`${app}\0${tier}\0`) && entry.result === undefined && entry.startedAt === status.startedAt)
    if (!waiting.length) return
    const result = await checkReport(app, tier, status, plan)
    for (const [, entry] of waiting) entry.result = result
  }
  const checkWait = (conversation?: string) =>
    deps.settleMs ?? (conversation === undefined ? undefined : deps.conversation?.(conversation)?.checkWaitMs) ?? SETTLE_MS
  /** A run's first call: until when it holds before saying how the run stands (`FIRST_HOLD_MS`), by the wall clock its waits keep. */
  const firstHold = (conversation?: string) => Date.now() + Math.min(deps.firstHoldMs ?? FIRST_HOLD_MS, checkWait(conversation))
  /** Waits for the check under way, until `until` at the latest, and returns its result or says it's still running. */
  const awaitCheck = async (app: AppKey, tier: CheckTier, plan: CheckPlan, conversation: string | undefined, joined: boolean, until: number): Promise<string> => {
    const [status] = await deps.processes.settle(app, [runKey("check", tier)], Math.max(0, until - Date.now()))
    const now = (deps.now ?? Date.now)()
    const joinedNote = joined && status?.startedAt ? ` This call joined a run already under way, started ${when(status.startedAt, now)}.` : ""
    if (status?.state.kind === "running" || status?.state.kind === "starting") {
      const actual = status.command
      const ran = stepsOf(actual)
      const stale = (ran ? changedSteps(ran, plan.steps).length > 0 : actual !== plan.command) ? ` The recipe now names a different ${tier} check; this run doesn't prove it.` : ""
      const progress = ran ? `: ${resultsLine(await runSteps(app, status), now)}.` : "."
      const logs = ran ? `app_logs with check "${tier}" shows its output so far, and with a step too, that step's alone` : `app_logs with check "${tier}" shows its output so far`
      return `The ${tier} check${ran ? "" : ` (${actual})`} is still running, ${elapsed(now - (status.startedAt ?? now))} in, and keeps going${progress}${joinedNote} Your next app_check with tier "${tier}" waits for this same run and returns its result, rather than starting another; ${logs}.${stale}`
    }
    if (conversation !== undefined) owed.delete(owedKey(app, tier, conversation))
    return (await checkReport(app, tier, status, plan)) + (joinedNote ? `\n${joinedNote.trim()}` : "")
  }
  /** A check run from its first call until it has started (`pendingChecks`): who's owed its result, and its start. */
  interface PendingCheck {
    target?: string
    run?: CheckRun
    exitedAtStart?: number
    slot: string
    /** When its first call asked for it. */
    at: number
    callers: Set<string>
    /** Its slot is its own: what a call waits for within its window, the run's start after it. */
    granted: Promise<void>
    grant(): void
    started: Promise<boolean>
  }
  const checkIn = async (current: Ready, tier: CheckTier, again: () => Promise<StartOutcome>, conversation?: string, target?: string, only?: string[]): Promise<string> => {
    if (target !== undefined && !current.recipe.targets?.[target])
      throw new Error(`The recipe has no target named ${target}; it has ${Object.keys(current.recipe.targets ?? {}).join(", ") || "none"}.`)
    const aimed = target ?? Object.keys(current.recipe.targets ?? {})[0]
    const check = tierCheck(current.recipe, tier, aimed)
    if (!check) throw new Error(`The recipe has no ${tier} check${aimed !== undefined && tier === "full" ? ` for ${aimed}` : ""}.`)
    const plan = checkPlan(tier, `${tier} check`, check, only)
    const { app } = current.environment
    const mine = conversation === undefined ? undefined : owedKey(app, tier, conversation)
    const waiting = mine === undefined ? undefined : owed.get(mine)
    if (mine !== undefined && waiting) {
      const status = await checkRun(app, tier)
      const up = status?.state.kind === "running" || status?.state.kind === "starting"
      // A call again for the run it was told is still going: this one waits the call's whole window for its result.
      if (waiting.result === undefined && up && status?.startedAt === waiting.startedAt) return awaitCheck(app, tier, plan, conversation, false, Date.now() + checkWait(conversation))
      owed.delete(mine)
      const earlier = "This is the run your last app_check left running. If you've changed files since it started, call app_check again for a new run."
      if (waiting.result !== undefined) return `${waiting.result}\n${earlier}`
      if (status?.startedAt === waiting.startedAt) return `${await checkReport(app, tier, status, plan)}\n${earlier}`
      return `The ${tier} check your last app_check left running was stopped before it finished, so it has no result. Call app_check again to run it.`
    }
    if (tier === "full") {
      const names = chosen(current.recipe, current.read, undefined, aimed)
      if (names.length) {
        const running = startText(await startIn(current, names, again))
        const statuses = await deps.processes.status(app)
        const down = names.filter((name) => statuses.find((entry) => entry.kind === "process" && entry.name === name)?.state.kind !== "running")
        if (down.length) return `The full check needs the app running, and ${down.join(", ")} isn't up yet:\n${running}`
      }
      else await bringCheckoutFiles(current)
    }
    else {
      await bringCheckoutFiles(current)
      const preparing = await prepare(current)
      if (preparing) return preparing.message
    }
    const slot = slotKey(app, tier)
    // One run per app and tier from here until it has started, in place before anything is awaited: a repeat joins it.
    const { record: pending, joined } = pendingChecks.open(slot, () => pendingCheck(slot, aimed))
    // This conversation asked for this run before, and was told it waits for a slot: this call waits the whole window.
    const askedBefore = mine !== undefined && pending.callers.has(mine)
    if (mine !== undefined) pending.callers.add(mine)
    if (!joined) pending.started = startCheck(current, tier, plan, conversation, pending).finally(() => pendingChecks.retire(pending))
    return waitForSlot(app, tier, plan, conversation, pending, joined, askedBefore ? Date.now() + checkWait(conversation) : firstHold(conversation))
  }
  const pendingCheck = (slot: string, target: string | undefined): PendingCheck => {
    let grant!: () => void
    const granted = new Promise<void>((resolve) => (grant = resolve))
    return { slot, target, at: Date.now(), callers: new Set<string>(), granted, grant, started: Promise.resolve(false) }
  }
  /** A check's run: its slot taken, then started once it's granted, each caller owed its result. True when it joined a run under way. */
  const startCheck = async (current: Ready, tier: CheckTier, plan: CheckPlan, conversation: string | undefined, pending: PendingCheck): Promise<boolean> => {
    const { app } = current.environment
    // Before it joins the line: its slot, once it comes, goes straight to starting the run.
    await keepOwedResults(app, tier, plan)
    const slots = deps.buildSlots
    // A run already under way holds its own slot; one that didn't start holds none.
    const fresh = slots !== undefined && !slots.has(pending.slot)
    const lease = conversation ? deps.leaseOf?.(conversation) : undefined
    const exclusive = current.recipe.exclusiveChecks?.includes(tier) === true
    const ticket = slots?.take({ key: pending.slot, label: `the ${tier} check of ${(conversation && deps.conversation?.(conversation)?.title) || current.checkout}`, ...lease, ...(exclusive && { exclusive }) })
    await ticket?.granted
    pending.grant()
    // Whether the ticket is this call's to give back: one recovery adopted while it waited is the surviving run's.
    const own = () => fresh && !ticket?.survivor()
    let started: string[]
    try {
      ({ started } = await deps.processes.start(app, [{ kind: "check", name: tier, command: plan.command, cwd: current.checkout, env: env(current, current.recipe) }]))
    } catch (error) {
      if (own()) ticket?.release()
      throw error
    }
    if (own() && !started.includes(tier)) ticket?.release()
    const status = await checkRun(app, tier)
    if (status?.startedAt !== undefined) {
      for (const caller of pending.callers) owed.set(caller, { startedAt: status.startedAt })
      const existing = activeChecks.get(pending.slot)
      if (existing && existing.startedAt !== status.startedAt) finishCheck(app, tier, existing)
      const run = existing?.startedAt === status.startedAt ? existing : {
        startedAt: status.startedAt,
        target: started.includes(tier) ? pending.target : undefined,
        listeners: new Set<(words: string) => void>(),
      }
      pending.run = run
      if (pending.exitedAtStart !== status.startedAt && (status.state.kind === "running" || status.state.kind === "starting")) activeChecks.set(pending.slot, run)
    }
    return !started.includes(tier)
  }
  /** Checks that wait for a build slot or are starting, by app and tier: each starts on its own the moment one frees, and a repeat call joins it. */
  const pendingChecks = new KeyedAdmission<PendingCheck>((pending) => pending.slot)
  const slotKey = (app: AppKey, tier: CheckTier) => `${app}\0${tier}`
  interface CheckRun {
    startedAt: number
    target?: string
    listeners: Set<(words: string) => void>
  }
  const activeChecks = new Map<string, CheckRun>()
  const finishCheck = (app: AppKey, tier: CheckTier, run: CheckRun) => {
    const slot = slotKey(app, tier)
    if (activeChecks.get(slot) === run) activeChecks.delete(slot)
    if (!run.listeners.size) return
    void checkRun(app, tier).catch(() => undefined).then(status => {
      // A new run can own the slot by the time its predecessor's result is read.
      const state = status?.startedAt === run.startedAt ? status.state : undefined
      const words = state?.kind === "exited"
        ? state.code === 0 ? `the ${tier} check passed` : `the ${tier} check failed (exit ${state.code}). Read app_logs with check "${tier}".`
        : `the ${tier} check ended. Verify the result with app_status.`
      for (const end of run.listeners) end(words)
      run.listeners.clear()
    })
  }
  deps.processes.onExit((app, key, startedAt) => {
    for (const tier of ["quick", "full"] as const) {
      if (key !== runKey("check", tier)) continue
      const slot = slotKey(app, tier)
      const pending = pendingChecks.get(slot)
      if (pending) pending.exitedAtStart = startedAt
      const run = activeChecks.get(slot)
      if (run && startedAt !== undefined && run.startedAt !== startedAt) continue
      if (run) finishCheck(app, tier, run)
      deps.buildSlots?.release(slot)
    }
  })
  /** Why the checks the last host left running can't be counted yet: no slot goes out until they are. */
  let uncounted: string | undefined
  const until = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref())
  /**
   * The checks the last host left running hold their slots before any is granted (`BuildSlots.recover`), each until
   * its exit is seen: this host didn't spawn them, so it can't hear their exit and looks for it instead. A read that
   * fails says nothing of what runs, so it's read again and no slot goes out meanwhile; a check that waits says why.
   */
  const recoverSlots = async (slots: BuildSlots): Promise<void> => {
    for (let wait = COUNT_AGAIN_MS; ; wait = Math.min(wait * 2, COUNT_AGAIN_MOST_MS)) {
      try {
        for (const active of await deps.processes.activeRead())
          for (const run of active.runs) {
            if (run.kind !== "check" || (run.name !== "quick" && run.name !== "full")) continue
            const tier: CheckTier = run.name
            const ticket = slots.recover({ key: slotKey(active.app, tier), label: `the ${tier} check of ${deps.processes.checkoutOf(active.app) ?? active.folder}` })
            if (ticket) void holdThrough(active.app, tier, ticket)
          }
        uncounted = undefined
        return slots.recovered()
      } catch (error) {
        const why = errorMessage({ error })
        if (why !== uncounted) hostWarn("environment", "the checks the last host left running couldn't be read; no build slot goes out until they can", { error: why })
        uncounted = why
        await until(wait)
      }
    }
  }
  /**
   * Holds a survivor's slot until it exits as any run's does (`ThreadProcesses.whenGone`), and through any run a caller
   * was starting as it did: that run holds it on. Nothing of a survivor is ended for finding it: only a stop does that.
   */
  const holdThrough = async (app: AppKey, tier: CheckTier, ticket: BuildTicket): Promise<void> => {
    for (;;) {
      await untilExited(app, tier)
      for (let reading = false; !reading;)
        reading = await deps.processes.whenGone(app, runKey("check", tier)).then(() => true, () => until(COUNT_AGAIN_MS).then(() => false))
      const starting = pendingChecks.get(slotKey(app, tier))
      if (!starting) return ticket.release()
      await starting.started.catch(() => {})
    }
  }
  /** Until a check run this host didn't spawn has exited. A look that fails isn't an exit: its slot stays held. */
  const untilExited = async (app: AppKey, tier: CheckTier): Promise<void> => {
    for (;;) {
      const look = await deps.processes.settle(app, [runKey("check", tier)], 60_000).then(([status]) => ({ status }), () => undefined)
      if (!look) await until(COUNT_AGAIN_MS)
      else if (look.status?.state.kind !== "running" && look.status?.state.kind !== "starting") return
    }
  }
  if (deps.buildSlots) void recoverSlots(deps.buildSlots)
  /** Waits for a check's build slot until `until` at the latest: its result once it ran, else where it stands in line. */
  const waitForSlot = async (app: AppKey, tier: CheckTier, plan: CheckPlan, conversation: string | undefined, pending: PendingCheck, joined: boolean, until: number): Promise<string> => {
    if (!deps.buildSlots) return awaitCheck(app, tier, plan, conversation, (await pending.started) && !joined, until)
    let timer: ReturnType<typeof setTimeout> | undefined
    const came = await Promise.race([Promise.race([pending.granted, pending.started]).then(() => true), new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, until - Date.now())) })]).finally(() => clearTimeout(timer))
    if (came) return awaitCheck(app, tier, plan, conversation, (await pending.started) && !joined, until)
    return `The ${tier} check ${slotWait(app, tier)}. It starts on its own the moment one frees; your next app_check with tier "${tier}" waits for this same run and returns its result.`
  }
  /** Where a check waiting for a build slot stands: "waits for a build slot: 1 of 1 in use (…), and it's next". */
  const slotWait = (app: AppKey, tier: CheckTier): string => {
    if (uncounted) return `waits for a build slot: none goes out until the checks the last host left running can be read (${uncounted}), and Mako keeps trying`
    const reading = deps.buildSlots!.reading()
    const ahead = deps.buildSlots!.ahead(slotKey(app, tier))
    const stuck = deps.processes.unending()
    // Who holds each, since when (`holdWords`): a wait names its holder.
    const holders = reading.held.map(holdWords)
    return `waits for a build slot: ${reading.holders.length} of ${reading.slots} in use (${[...holders, ...stuck].join("; ")})${ahead ? `, ${ahead} ahead of it` : ", and it's next"}`
  }
  /** Why the install step runs now: the first step due, in words. */
  const prepareReason = async (recipe: Recipe, checkout: string): Promise<string> => {
    const { done } = await deps.processes.prepared(checkout)
    if (!Object.keys(done).length) return "this checkout hasn't been set up yet"
    for (const step of recipe.prepare) {
      if (done[step.command] === undefined) return "the recipe's install step changed"
      if (done[step.command] !== await inputsDigest(git, checkout, step.inputs)) return `${step.inputs.join(", ")} changed`
    }
    return "its inputs changed"
  }
  /**
   * How far a setup has got, read from what Mako itself did for the setup
   * conversation's Thread since it read the guide: whether a recipe reads as
   * ready, whether that Thread's processes came up, and how its checks ended.
   * Nothing depends on the agent saying so.
   */
  const setupProgress = async (setup: Setup): Promise<SetupProgress> => {
    const cwd = deps.cwd(setup.conversation)
    const environment = cwd ? await deps.environment(setup.conversation, cwd) : undefined
    const read = cwd && environment ? await readRecipe(git, await checkoutOf(git, cwd), environment, deps.recipesRoot, deps.where, deps.recipes, deps.approvals).catch(() => undefined) : undefined
    if (!environment || read?.kind !== "ready") return { recipe: "running", app: "waiting", checks: "waiting" }
    const runs = (await deps.processes.status(environment.app)).filter((entry) => (entry.startedAt ?? 0) >= setup.since)
    const failed = (entry: RunStatus) => entry.state.kind === "ended" || (entry.state.kind === "exited" && entry.state.code !== 0)
    const working = (entry: RunStatus) => entry.state.kind === "starting" || entry.state.kind === "running"
    const processes = Object.keys(read.recipe.processes).map((name) => runs.find((entry) => entry.kind === "process" && entry.name === name))
    const app: SetupStep = setup.appStarted ? "done"
      : processes.some((entry) => entry && failed(entry)) ? "failed"
      : processes.some((entry) => entry && working(entry)) ? "running"
      : "waiting"
    const checks = await Promise.all((["quick", "full"] as const).flatMap((tier) => {
      const check = read.recipe.checks[tier]
      if (check === undefined) return []
      const status = runs.find((entry) => entry.kind === "check" && entry.name === tier)
      if (!Array.isArray(check)) {
        const run = status?.command === check ? status : undefined
        return [Promise.resolve(run?.state.kind === "exited" && run.state.code === 0 ? "passed" : run && working(run) ? "running" : run && failed(run) ? "failed" : "never")]
      }
      return [checkViewOf(environment.app, tier, check, status).then((view) => view.state)]
    }))
    const checkStep: SetupStep = checks.length && checks.every((state) => state === "passed") ? "done"
      : checks.includes("running") ? "running"
      : checks.includes("failed") ? "failed"
      : checks.includes("passed") ? "running"
      : "waiting"
    return { recipe: "done", app, checks: checkStep }
  }
  /** A server's own Thread, by its title. */
  const serverThread = (server: RunningServer) => {
    const thread = AppKeySchema.safeParse(server.thread)
    return thread.success ? deps.owner?.(thread.data) : undefined
  }
  /** Those of the servers agents left running that a checkout's Threads started: a Worktree Thread's own, or any at work in the folder. */
  const serversAt = (servers: readonly RunningServer[], app: AppKey, checkout: string) =>
    servers.filter((server) => server.thread === app || inside(server.folder, checkout))
  const deskView = async (cwd: string, target?: string): Promise<ThreadAppView> => {
    if (!deps.folder) throw new Error("This Mako can't run apps from the desk.")
    const found = await deps.folder(cwd, false)
    const [read, running, agents] = await Promise.all([appView(found, target), deps.servers?.running().catch(() => []) ?? [], deps.agents?.current().catch(() => []) ?? []])
    const kept = new Set(running.flatMap((server) => server.ports))
    // What this Thread's agents serve that neither its app nor a kept server already lists.
    const listening = agents.filter((agent) => agent.thread === found.app && !kept.has(agent.port)).map(({ port, pid, command }): AgentPortView => ({ port, pid, command, address: { host: "localhost", port } }))
    const view = listening.length ? { ...read, listening } : read
    const own = serversAt(running, found.app, found.checkout)
    if (!own.length || !deps.servers) return view
    const measured = await deps.servers.measured(own)
    return { ...view, servers: own.map((server): KeptServerView => {
      const thread = serverThread(server)?.title
      return { id: server.id, command: server.command, ports: server.ports, startedAt: server.startedAt, memoryBytes: measured.get(server.id) ?? server.memoryBytes, ...thread && { thread }, address: { host: "localhost", port: server.ports[0]! } }
    }) }
  }
  const appView = async (found: FolderApp, target?: string): Promise<ThreadAppView> => {
    const environment = found.environment ?? placeholder(found.app)
    let read: Read
    try {
      read = await readRecipe(git, found.checkout, environment, deps.recipesRoot, deps.where, deps.recipes, deps.approvals)
    } catch (error) {
      read = { kind: "invalid", checkout: found.checkout, message: `the recipe couldn't be read: ${error instanceof Error ? error.message : String(error)}` }
    }
    const setup = setups.get(found.root)
    const thread = setup && deps.conversation?.(setup.conversation)
    if (setup && !thread) setups.delete(found.root)
    if (setup && thread) {
      const progress = await setupProgress(setup)
      // Done once its checks pass, or once its turn ends. A turn that ends without a
      // recipe may be asking something, so the project reads as not set up, with a way back to it.
      if (progress.recipe === "done" && (progress.checks === "done" || !thread.working)) setups.delete(found.root)
      else if (thread.working) return { kind: "setting-up", project: found.project, root: found.root, thread: { title: thread.title, harness: thread.harness, conversation: setup.conversation }, progress }
      else {
        setups.delete(found.root)
        stoppedSetups.set(found.root, setup.conversation)
      }
    }
    if (read.kind !== "ready") {
      if (read.kind === "none") {
        const left = stoppedSetups.get(found.root)
        const leftThread = left && deps.conversation?.(left)
        const none: Extract<ThreadAppView, { kind: "none" }> = { kind: "none", project: found.project, root: found.root }
        if (read.unapproved) none.approval = recipeApprovalView(read.unapproved)
        if (left && leftThread) none.stopped = { title: leftThread.title, conversation: left }
        else if (left) stoppedSetups.delete(found.root)
        return none
      }
      return { kind: "invalid", project: found.project, root: found.root, message: read.message }
    }
    const runs = found.environment ? await deps.processes.status(found.app, { shown: true }) : []
    const run = (kind: RunStatus["kind"], name: string) => runs.find((entry) => entry.kind === kind && entry.name === name)
    const processes = Object.entries(read.recipe.processes).map(([name, spec]) => processView(name, found.environment && processPort(spec, found.environment), run("process", name)))
    const targets = Object.keys(read.recipe.targets ?? {})
    const aimed = knownTarget(read.recipe, target) ?? targets[0]
    const checks = await Promise.all((["quick", "full"] as const).flatMap((tier) => {
      const check = tierCheck(read.recipe, tier, aimed)
      return check ? [checkViewOf(found.app, tier, check, run("check", tier))] : []
    }))
    const view: ThreadAppView = { kind: "ready", project: found.project, phase: "stopped", processes, checks }
    if (targets.length) view.targets = targets
    const browser = processes.find((entry) => entry.name === "web" && entry.state === "running" && entry.port !== undefined)
      ?? processes.find((entry) => entry.state === "running" && entry.port !== undefined)
    if (found.environment && browser?.port !== undefined) view.address = { host: found.environment.host, port: browser.port }
    const up = processes.filter((entry) => entry.state === "running" || entry.state === "starting")
    const started = runs.filter((entry) => entry.kind === "process" && entry.startedAt !== undefined && (entry.state.kind === "running" || entry.state.kind === "starting"))
    if (started.length) view.startedAt = Math.min(...started.map((entry) => entry.startedAt!))
    const installing = found.environment ? (await installOf(found.app, found.checkout, { shown: true })).status : undefined
    const lastStart = Math.max(0, ...runs.filter((entry) => entry.kind === "process").map((entry) => entry.startedAt ?? 0))
    if (installing?.state.kind === "running" || installing?.state.kind === "starting") {
      view.prepare = { command: installing.command, reason: await prepareReason(read.recipe, found.checkout) }
      view.phase = "preparing"
    }
    else if (installing?.state.kind === "exited" && installing.state.code !== 0 && installing.state.at >= lastStart) {
      view.prepare = { command: installing.command, reason: await prepareReason(read.recipe, found.checkout), exit: { code: installing.state.code, at: installing.state.at } }
      view.phase = "crashed"
    }
    else if (processes.some((entry) => entry.state === "exited")) view.phase = "crashed"
    else if (up.some((entry) => entry.state === "starting")) view.phase = "starting"
    else if (up.length) view.phase = "running"
    else if (line.has(found.app)) {
      const others = (await deps.processes.active()).filter((entry) => entry.app !== found.app)
      view.phase = "waiting"
      view.room = { apps: others.length, bytes: others.reduce((sum, entry) => sum + entry.memoryBytes, 0) }
    }
    else if (read.recipe.oneAtATime) {
      const [holder] = await copiesElsewhere({ environment, checkout: found.checkout })
      if (holder) view.elsewhere = deps.whose?.(holder) || "another checkout of this project"
    }
    return view
  }
  /** What a person should hear after an action; the view shows the rest. */
  const deskOutcome = (outcome: StartOutcome): AppActionOutcome => {
    if (outcome.kind === "nothing") return { problems: ["The recipe names no processes to start."] }
    if (outcome.kind === "blocked") return { problems: outcome.shown ? [] : [outcome.message] }
    if (outcome.kind === "waiting") return { problems: [] }
    if (outcome.kind === "elsewhere") return { problems: [`Only one copy of this app runs at a time, and ${outcome.whose} has it.`] }
    return { problems: outcome.refused.map((entry) => `${entry.name} didn't start: ${entry.reason}`) }
  }
  /** The last look at memory, or a new one when that's older than `ms`. */
  const recentMemory = async (ms: number): Promise<MemoryLook | undefined> => {
    const last = deps.processes.lastMemory()
    if (last && (deps.now ?? Date.now)() - last.at < ms) return last
    return deps.processes.memory().catch(() => last)
  }
  /**
   * About how many copies of the project's app fit: those running, and as
   * many more as free memory holds at the median peak, or as the container
   * runtime's machine holds of their containers when that's fewer.
   */
  const fitOf = async (root: string, freeBytes: number | undefined, running: number, runtime?: MemoryLook["containerRuntime"]): Promise<RoomFit["estimate"]> => {
    const estimate = await deps.processes.estimate(root)
    if (estimate.kind !== "ready") return estimate
    const fit: Extract<RoomFit["estimate"], { kind: "ready" }> = { ...estimate, running }
    if (freeBytes === undefined) return fit
    let more = Math.floor(freeBytes / estimate.peakBytes)
    if (estimate.containerBytes && runtime) {
      const inRuntime = Math.floor(Math.max(0, runtime.totalBytes - runtime.usedBytes) / estimate.containerBytes)
      if (inRuntime < more) {
        more = inRuntime
        fit.limitedBy = "containers"
      }
    }
    return { ...fit, atOnce: running + more }
  }
  /** Said only once it's known: nothing while Mako is still learning the app's size. */
  const fitText = (estimate: RoomFit["estimate"], freeBytes: number | undefined) => {
    if (estimate.kind === "containers") return "this app starts containers Mako couldn't read (none was started by Compose in this checkout or mounts a folder of it, or no container runtime answered), so it can't say how many copies of it fit"
    if (estimate.kind !== "ready" || estimate.atOnce === undefined || freeBytes === undefined) return undefined
    const contained = estimate.containerBytes ? `, ${bytes(estimate.containerBytes)} of it in its containers` : ""
    const limit = estimate.limitedBy === "containers" ? ", limited by what the container runtime's machine has left for containers" : ""
    return `each copy of this app peaks around ${bytes(estimate.peakBytes)}${contained} (the median of its last ${estimate.runs} runs); with ${bytes(freeBytes)} free, about ${estimate.atOnce} fit at once${limit}, counting the ${estimate.running} running now`
  }
  const roomReport = async (app: AppKey, checkout: string): Promise<string> => {
    const [overview, level, free, root] = await Promise.all([deps.processes.overview(), pressure(), (deps.freeMemory ?? freeMemory)().catch(() => undefined), rootOf(checkout)])
    const up = (entry: AppOverview, kind?: RunKind) => entry.runs.some((run) => (!kind || run.kind === kind) && (run.state.kind === "running" || run.state.kind === "starting"))
    const running = overview.filter((entry) => up(entry)).length
    const copies = (await Promise.all(overview.map(async (entry) =>
      up(entry, "process") && (entry.project ?? (entry.checkout ? await rootOf(entry.checkout) : undefined)) === root))).filter(Boolean).length
    const queued = line.get(app)
    return [
      localWords(`memory ${level}; ${running} app${running === 1 ? "" : "s"} running on this Mac`),
      fitText(await fitOf(root, free?.freeBytes, copies, (await recentMemory(ROOM_MEMORY_MS))?.containerRuntime), free?.freeBytes),
      queued ? `waiting in line for memory since ${minutes((deps.now ?? Date.now)() - queued.since)} ago; it starts by itself once there's room` : undefined,
    ].filter(Boolean).join("; ")
  }
  /** Where each project's main checkout is, by checkout, for apps that ran before Mako kept their project. */
  const roots = new Map<string, string>()
  const rootOf = async (checkout: string) => {
    let root = roots.get(checkout)
    if (root === undefined) {
      root = await projectRoot(git, checkout).catch(() => checkout)
      roots.set(checkout, root)
    }
    return root
  }
  const roomApp = async (entry: AppOverview, state: AppMark["state"], look: MemoryLook | undefined): Promise<RoomApp> => {
    const room: RoomApp = { app: entry.app, kind: entry.app.startsWith("folder-") ? "folder" : "thread", state, runs: [] }
    let checkout = entry.checkout
    let owner: AppKey | undefined = room.kind === "thread" ? entry.app : undefined
    if (checkout && isSpareCheckout(checkout)) {
      room.kind = "spare"
      // A spare a Thread took mid-install leaves a link where it was, to the Thread's checkout.
      if ((await lstat(checkout).catch(() => undefined))?.isSymbolicLink()) {
        checkout = await readlink(checkout).catch(() => checkout)
        if (checkout && deps.folder) owner = (await deps.folder(checkout, false).catch(() => undefined))?.app
      }
    }
    if (checkout) room.checkout = checkout
    const root = entry.project ?? (checkout ? await rootOf(checkout) : undefined)
    if (root) room.project = { root, name: basename(root) }
    const thread = owner ? deps.owner?.(owner) : undefined
    if (thread) room.thread = thread
    const up = entry.runs.filter((run) => run.state.kind === "running" || run.state.kind === "starting")
    room.runs = up.map((run) => run.kind === "process" ? run.name : run.kind === "prepare" ? "install" : `${run.name} check`)
    const port = entry.runs.find((run) => run.kind === "process" && run.state.kind === "running" && run.port !== undefined)?.port
    if (port !== undefined) room.port = port
    const memory = up.length ? look?.apps.get(entry.app) : undefined
    if (memory) room.memoryBytes = memory.bytes
    if (memory?.containerBytes) room.containerBytes = memory.containerBytes
    if (memory?.containers) room.containers = true
    if (up.length && entry.upAt !== undefined) room.upAt = entry.upAt
    if (entry.usedAt) room.usedAt = entry.usedAt
    const queued = line.get(entry.app)
    if (queued) room.waitingSince = queued.since
    return room
  }
  const marksFrom = (overview: AppOverview[]): AppMark[] => {
    const marks: AppMark[] = []
    const seen = new Set<AppKey>()
    for (const entry of overview) {
      seen.add(entry.app)
      const state = markState(entry.runs) ?? (line.has(entry.app) ? "waiting" : undefined)
      if (!entry.checkout || !state) continue
      const mark: AppMark = { checkout: entry.checkout, state }
      const port = entry.runs.find((run) => run.kind === "process" && run.state.kind === "running" && run.port !== undefined)?.port
      if (state === "running" && port !== undefined) mark.port = port
      marks.push(mark)
    }
    for (const app of line.keys()) {
      const checkout = seen.has(app) ? undefined : deps.processes.checkoutOf(app)
      if (checkout) marks.push({ checkout, state: "waiting" })
    }
    return marks
  }
  const setupView = async (cwd: string): Promise<{ view: ProjectAppSetup; read: Read; checkout: string }> => {
    if (!deps.folder) throw new Error("This Mako can't run apps from the desk.")
    const found = await deps.folder(cwd, false)
    const read = await readRecipe(git, found.checkout, found.environment ?? placeholder(found.app), deps.recipesRoot, deps.where, deps.recipes, deps.approvals)
    const view: ProjectAppSetup = { project: found.project, root: found.root, recipe: await recipeState(read, found.app, await accountState(read)) }
    return { view, read, checkout: found.checkout }
  }
  /** Proofs of drafts, by app: the one under way or last finished, which a later recipe_publish waits for or finishes. */
  const proofs = new Map<AppKey, ProofRun>()
  const whoIs = (conversationId: string) => {
    const thread = deps.conversation?.(conversationId)
    return thread ? `the Thread "${thread.title}" (${thread.harness})` : undefined
  }
  /**
   * What publishing would reach: the project's other checkouts whose app has
   * run on this Mac, those running now on the version they started with.
   * Spares aren't counted; they take the published version when claimed.
   */
  const publishReach = async (app: AppKey, root: string, file: string | undefined) => {
    const apps: AppOverview[] = []
    for (const entry of await deps.processes.overview().catch(() => [])) {
      if (entry.checkout && isSpareCheckout(entry.checkout)) continue
      if (entry.project === root || (entry.checkout && (await rootOf(entry.checkout)) === root)) apps.push(entry)
    }
    const others = apps.filter((entry) => entry.app !== app)
    const up = others.filter((entry) => entry.runs.some((run) => run.kind === "process" && (run.state.kind === "running" || run.state.kind === "starting")))
    const versions = file ? (await Promise.all(up.map((entry) => runningVersion(file, entry.app)))).filter((version) => version !== undefined) : []
    return { apps, others: others.length, up: up.length, versions: [...new Set(versions)].sort((a, b) => a - b) }
  }
  /** Each check's last run in any checkout of the project, against the guide's targets, and whether this save changed it since. */
  const checkTimes = (apps: AppOverview[], before: Recipe | undefined, after: Recipe) => (["quick", "full"] as const).flatMap((tier) => {
    if (after.checks[tier] === undefined) return []
    const runs = apps.flatMap((entry) => entry.runs.flatMap((run) =>
      run.kind === "check" && run.name === tier && run.state.kind === "exited" && run.startedAt !== undefined
        ? [{ ms: run.state.at - run.startedAt, at: run.state.at, passed: run.state.code === 0 }]
        : []))
    const last = runs.sort((a, b) => b.at - a.at)[0]
    if (!last) return [localWords(`The ${tier} check hasn't run on this Mac yet; the guide's target is ${CHECK_TARGETS[tier].words}.`)]
    const changed = before !== undefined && JSON.stringify(before.checks[tier]) !== JSON.stringify(after.checks[tier]) ? ", before this change to it" : ""
    const over = last.ms > CHECK_TARGETS[tier].ms
    const elsewhere = tier === "quick" ? "checks.full, or into an agent's own shell for the work that needs it" : "an agent's own shell for the work that needs it"
    return [`The ${tier} check last ${last.passed ? "passed" : "failed"} in ${elapsed(last.ms)}${changed}, ${over ? `over the guide's target of ${CHECK_TARGETS[tier].words}: move what's slow out of it, into ${elsewhere}` : `within the guide's target of ${CHECK_TARGETS[tier].words}`}.`]
  })
  const save = async (conversationId: string, recipe: Recipe, reason?: string): Promise<string> => {
    if (!deps.recipesRoot) throw new Error("This Mako has nowhere to keep recipes, so nothing was saved.")
    const { environment, checkout, read } = await context(conversationId)
    const root = await projectRoot(git, checkout)
    const carried = await carryReport(git, recipe, root)
    const worktrees = await lstat(join(root, ".git")).then(() => true, () => false)
    const named = recipe.cleanup || !worktrees ? [] : perThreadValues(recipe)
    const authority = await deps.recipes?.forWrite(await recipePath(git, deps.recipesRoot, checkout), checkout)
    const saved = await saveDraft(git, deps.recipesRoot, checkout, recipe, environment, { by: whoIs(conversationId), reason }, (deps.now ?? Date.now)(), authority)
    // What a full-access agent saves is approved as it saves it, as it could run those commands unasked anyway; below
    // full access the draft waits for the person, so an agent can't run through Mako what its harness would ask about.
    const fullAccess = deps.tier?.(conversationId) === "full"
    if (fullAccess && deps.approvals) await deps.approvals.vouch(await recipeProjectKey(git, checkout), recipeFingerprint(saved.version.recipe))
    const after = await readRecipe(git, checkout, environment, deps.recipesRoot, deps.where, deps.recipes, deps.approvals)
    if (after.kind === "none" && after.unapproved?.draft)
      return [`Saved as draft version ${saved.version.version}.`, unapprovedWords(after.unapproved, fullAccess)].join(" ")
    if (after.kind !== "ready") throw new Error(`Saved, but it doesn't read back as ready: ${after.kind === "invalid" ? after.message : "no recipe"}`)
    const running = await appUp(environment.app)
    const changes = read.kind === "ready" ? recipeChanges(read.recipe, after.recipe) : []
    const reach = await publishReach(environment.app, root, after.saved)
    const { version } = saved
    if (version.state === "published")
      return `That's version ${version.version}, the published recipe, so this Thread has no draft any more and runs version ${version.version} like every other Thread.${running ? " Its processes still run as they were started; app_start with restart runs them with it." : ""}`
    return [
      read.kind === "ready" && read.draft && read.version === version.version
        ? `That's this Thread's draft already, version ${version.version}; nothing changed.`
        : `Saved as draft version ${version.version}${version.parent === undefined ? ", the project's first recipe" : `, made from version ${version.parent}`}. Only this Thread runs it; every other Thread keeps ${saved.published === undefined ? (after.ignored ? `the committed ${RECIPE_PATH}` : "running without a recipe") : `version ${saved.published}`} until it's published.`,
      read.kind === "none"
        ? undefined
        : read.kind === "invalid"
          ? "The recipe it replaces here couldn't be read, so there's nothing to compare it with."
          : changes.length
            ? `Changed from what this Thread ran:\n${changes.map((change) => `  ${change}`).join("\n")}`
            : undefined,
      reachLine(reach),
      ...checkTimes(reach.apps, read.kind === "ready" ? read.recipe : undefined, after.recipe),
      after.ignored ? `This checkout also has a committed ${RECIPE_PATH}; once this is published, Mako's recipe comes first and that file is ignored.` : undefined,
      ...carried,
      named.length ? `${named.join(", ")} ${named.length === 1 ? "names" : "name"} something for each Thread, and the recipe has no cleanup. Whatever the app makes under ${named.length === 1 ? "that name" : "those names"}, such as a database, a Compose project's volumes or a profile folder, stays after the Thread's worktree is removed. Add a cleanup that removes the Thread's own and nothing shared; none is needed if nothing is kept under the name.` : undefined,
      running ? "This Thread's processes still run as they were started; app_start with restart runs them with the draft." : undefined,
      "Iterate with app_start restart and app_check as you need. Once it works, recipe_publish proves it and publishes it to every Thread.",
    ].filter(Boolean).join("\n")
  }
  const stepsLine = (steps: RecipeProofStep[]) =>
    steps.map((step) => `${step.name} ${step.passed ? "passed" : "failed"}${step.ms === undefined ? "" : ` in ${elapsed(step.ms)}`}`).join(", ")
  const proofRecord = (current: Ready, steps: RecipeProofStep[], by: string | undefined): RecipeProof => {
    const place = current.read.where?.place ?? "local"
    const proof: RecipeProof = { at: (deps.now ?? Date.now)(), on: place === "cloud" ? "a cloud machine" : localWords("this Mac"), place, checkout: current.checkout, steps }
    if (by) proof.by = by
    return proof
  }
  /** Publishes the draft Mako proved, unless the app saved another since or another version was published meanwhile. */
  const publishProved = async (current: Ready, version: number, steps: RecipeProofStep[], by: string | undefined, started: number): Promise<ProofOutcome> => {
    const file = current.read.saved!
    const { app } = current.environment
    if ((await appDraft(file, app))?.version !== version)
      return { kind: "failed", text: `Draft ${version} wasn't published: this Thread saved another draft while it was being proven. Call recipe_publish to prove that one.` }
    try {
      await publishDraft(file, app, version, proofRecord(current, steps, by), (deps.now ?? Date.now)(), await deps.recipes?.forWrite(file, current.checkout))
    } catch (error) {
      if (!(error instanceof StaleDraftError)) throw error
      await recordProof(file, version, proofRecord(current, steps, by), await deps.recipes?.forWrite(file, current.checkout))
      const parent = current.read.draft?.parent === undefined ? undefined : await readVersion(file, current.read.draft.parent)
      const since = error.published && parent ? recipeChanges(parent.recipe, error.published.recipe) : []
      return {
        kind: "failed",
        text: [
          `Draft ${version} passed its proof but wasn't published: ${error.message} Publishing it would undo that version's changes.`,
          error.published?.by ? `${error.published.by} published it${error.published.reason ? `: ${error.published.reason}` : ""}.` : undefined,
          since.length ? `What it changed:\n${since.map((change) => `  ${change}`).join("\n")}` : undefined,
          "Make your change on top of it: take the recipe from app_status after app_stop (or the published file it names), apply your change, recipe_save, and recipe_publish again.",
        ].filter(Boolean).join("\n"),
      }
    }
    await pinRunning(file, app, version)
    proofs.delete(app)
    return {
      kind: "published",
      text: `Published version ${version} in ${elapsed((deps.now ?? Date.now)() - started)}: ${stepsLine(steps)}. Every Thread of this project uses it from its next app start; apps already running keep the version they started with until then.`,
    }
  }
  /**
   * Whether anything wrote into what the recipe's links reach in the main
   * checkout while the draft was proven, as a `links` step; the reason it
   * fails, if it does. Nothing linked, or nothing to hear it with, adds no step.
   */
  const linksWritten = async (current: Ready, steps: RecipeProofStep[]): Promise<string | undefined> => {
    if (!(await deps.linkWrites?.written(current.environment.app))) return undefined
    await new Promise((settle) => setTimeout(settle, LINK_WRITES_SETTLE_MS))
    const written = await deps.linkWrites?.written(current.environment.app)
    if (!written) return undefined
    steps.push({ name: "links", passed: !written.paths.length && !written.lost })
    if (!written.paths.length && written.lost) return `while it was proven, file events in ${writtenPlace(written.root)} were lost (${written.root}), so Mako can't tell whether anything wrote through the links. recipe_publish again proves the draft afresh.`
    if (!written.paths.length) return undefined
    const here = written.root === current.checkout
    return [
      `while it was proven, ${writtenText(written.paths)} changed in ${writtenPlace(written.root)} (${written.root}), inside what the recipe links${here ? " in a worktree" : ", through this checkout's links or another worktree's"}.`,
      `A linked entry is shared by every Thread that links it, so nothing may write into it. Set "link": false for the carry entry or install step whose entry that is, so each worktree gets its own copy. If something else wrote it meanwhile, such as an install in the main checkout, recipe_publish again proves the draft afresh.`,
    ].join(" ")
  }
  /**
   * Mako's part of a draft's proof: stop the app, install what's due, start
   * every process the recipe's targets need, wait until each is running, and
   * run each `verify.run`. Then either the agent's checks are what's left,
   * or the draft is published.
   */
  const prove = async (current: Ready, run: ProofRun, by: string | undefined): Promise<ProofOutcome> => {
    const { app } = current.environment
    const { recipe } = current
    const version = run.version
    const file = current.read.saved!
    const now = deps.now ?? Date.now
    const steps: RecipeProofStep[] = []
    const fail = async (why: string): Promise<ProofOutcome> => {
      await recordProof(file, version, proofRecord(current, steps, by), await deps.recipes?.forWrite(file, current.checkout))
      return { kind: "failed", text: notPassed(current, run, why) }
    }
    const names = [...new Set(recipe.targets ? Object.values(recipe.targets).flatMap((target) => target.processes) : Object.keys(recipe.processes))]
    run.step = "stopping the app to start it fresh"
    await deps.processes.stop(app, Object.keys(recipe.processes).map((name) => runKey("process", name)))
    if (recipe.prepare.length) {
      run.step = "installing"
      const began = now()
      for (;;) {
        const preparing = await prepare(current)
        if (!preparing) break
        if (!preparing.installing) {
          steps.push({ name: "install", passed: false, ms: now() - began })
          return fail(preparing.message)
        }
        await deps.processes.settle(app, [PREPARE_KEY], PROOF_START_MS)
      }
      steps.push({ name: "install", passed: true, ms: now() - began })
    }
    else await bringCheckoutFiles(current)
    if (names.length) {
      run.step = `starting ${names.join(", ")}`
      const began = now()
      const outcome = await startIn(current, names, async () => ({ kind: "nothing" }), true)
      if (outcome.kind !== "started") {
        steps.push({ name: "start", passed: false, ms: now() - began })
        return fail(startText(outcome))
      }
      const statuses = await deps.processes.settle(app, names.map((name) => runKey("process", name)), PROOF_START_MS)
      const down = statuses.filter((status) => status.kind === "process" && status.state.kind !== "running")
      if (down.length || statuses.length < names.length) {
        steps.push({ name: "start", passed: false, ms: now() - began })
        const lines = await Promise.all(names.map(async (name) => {
          const status = statuses.find((entry) => entry.kind === "process" && entry.name === name)
          return `${name}: ${describe(status)}${await failureTail(deps.processes, app, status)}`
        }))
        return fail(`not every process came up within ${elapsed(PROOF_START_MS)}:\n${lines.join("\n")}`)
      }
      steps.push({ name: "start", passed: true, ms: now() - began })
    }
    const verifications = recipeVerifications(recipe)
    for (const [index, verification] of verifications.entries()) {
      if (!("run" in verification.verify)) continue
      const plan = checkPlan(verification.run, verification.label, verification.verify.run)
      const shown = describeRun(plan.command)
      const key = runKey("check", verification.run)
      run.step = `running ${verification.label} (${shown})`
      await deps.processes.stop(app, [key])
      await deps.processes.start(app, [{ kind: "check", name: verification.run, command: plan.command, cwd: current.checkout, env: env(current, recipe) }])
      const [status] = await deps.processes.settle(app, [key], PROOF_VERIFY_MS)
      const results = status && plan.steps ? await runSteps(app, status) : []
      const stepRecords = (timedOut: boolean): RecipeProofStep[] => {
        const records = results.flatMap(({ step, state }): RecipeProofStep[] => {
          if (state.kind === "passed" || state.kind === "failed") return [{ name: `${verification.label}: ${step.name}`, passed: state.kind === "passed", ms: state.at - state.startedAt, command: step.command }]
          return timedOut && state.kind === "running" ? [{ name: `${verification.label}: ${step.name}`, passed: false, ms: now() - state.startedAt, command: step.command }] : []
        })
        if (steps.length + records.length + (verifications.length - index - 1) <= PROOF_STEPS) return records
        const ms = status?.startedAt === undefined ? 0 : (status.state.kind === "exited" ? status.state.at : now()) - status.startedAt
        return [{ name: verification.label, passed: !timedOut && status?.state.kind === "exited" && status.state.code === 0, ms, command: shown.slice(0, 4_000) }]
      }
      if (status?.state.kind === "running" || status?.state.kind === "starting") {
        await deps.processes.stop(app, [key])
        steps.push(...(plan.steps ? stepRecords(true) : [{ name: verification.label, passed: false, ms: PROOF_VERIFY_MS, command: plan.command }]))
        return fail(`${verification.label} (${shown}) didn't finish within ${elapsed(PROOF_VERIFY_MS)}, so Mako stopped it${plan.steps ? `: ${resultsLine(results, now())}` : ""}. A verification proves the recipe works; it isn't a test suite.`)
      }
      const passed = status?.state.kind === "exited" && status.state.code === 0
      if (plan.steps) {
        steps.push(...stepRecords(false))
        const verdict = status?.state.kind === "exited" ? "failed" : checkResult(status)
        if (!passed) return fail([`${verification.label} ${verdict}${took(status)}: ${resultsLine(results, now())}.`, ...await failedOutputs(app, verification.run, results)].join("\n\n"))
        continue
      }
      steps.push({ name: verification.label, passed, ms: status?.state.kind === "exited" && status.startedAt !== undefined ? status.state.at - status.startedAt : 0, command: plan.command })
      if (!passed) return fail(`${verification.label} (${plan.command}) ${checkResult(status)}${took(status)}.\n\n${await runOutput(deps.processes, app, key)}`)
    }
    const checks = verifications.filter((verification) => "check" in verification.verify)
    if (!checks.length) {
      const written = await linksWritten(current, steps)
      if (written) return fail(written)
      return run.mode === "prove" ? provedHere(current, version, steps, by) : publishProved(current, version, steps, by, run.startedAt)
    }
    const up = Object.fromEntries((await deps.processes.status(app))
      .filter((status) => status.kind === "process" && names.includes(status.name))
      .map((status) => [status.name, status.startedAt ?? 0]))
    const address = appAddress(recipe, current.environment, await deps.processes.status(app))
    return {
      kind: "checking",
      checks,
      steps,
      up,
      startedAt: run.startedAt,
      text: [
        `${run.mode === "prove" ? "Version" : "Draft"} ${version} is up for your checks: ${steps.length ? stepsLine(steps) : "nothing to install or start"}${address ? `, at ${address}` : ""}. Now check what the recipe asks, yourself:`,
        ...checks.map((check) => `- ${check.target ? `${check.target}: ` : ""}${"check" in check.verify ? expandTemplate(check.verify.check, current.environment) : ""}`),
        "Use whatever shows it: the running app through Mako's computer control, app_logs, a request from your shell. Don't restart the app or save the recipe in between; Mako publishes only the copy it started.",
        `Then call recipe_publish with checked: for each${checks.some((check) => check.target) ? " target" : ""}, whether it passed and, in a sentence or two, how you saw it. That's kept with the version.`,
      ].join("\n"),
    }
  }
  /** The processes that stopped or restarted since a proof started them. */
  const movedSince = async (app: AppKey, up: Record<string, number>) => {
    const statuses = await deps.processes.status(app)
    return Object.entries(up).filter(([name, at]) => {
      const status = statuses.find((entry) => entry.kind === "process" && entry.name === name)
      return status?.state.kind !== "running" || status.startedAt !== at
    }).map(([name]) => name)
  }
  /** Kept by the account, and why what's shown may be behind it; undefined for a recipe this computer keeps alone. */
  const accountState = async (read: Read): Promise<{ behind?: string } | undefined> => {
    if (read.kind !== "ready" || !read.saved || !(await syncedWith(read.saved))) return undefined
    const behind = deps.recipes?.failure(read.saved)
    return behind ? { behind } : {}
  }
  /** Where a proof ran, as its history says it. */
  const placeWords = (current: Ready) => (current.read.where?.place === "cloud" ? "a cloud machine" : "this computer")
  /** Why a proof didn't pass, said for what it was proving. */
  const notPassed = (current: Ready, run: ProofRun, why: string) =>
    run.mode === "prove"
      ? `Version ${run.version} didn't pass its proof on ${placeWords(current)}: ${why}\n\nIt stays the published version, and its history keeps this proof. What only differs here (a value, a patched process, a tool the machine lacks) belongs in the recipe's cloud part: recipe_save a draft with it, then recipe_publish.`
      : `Draft ${run.version} wasn't published: ${why}\n\nIt stays this Thread's draft, and every other Thread keeps the published version. Fix it, recipe_save, then recipe_publish again.`
  /** The published version, passed in a place it hadn't passed in yet: its proof kept, nothing published. */
  const provedHere = async (current: Ready, version: number, steps: RecipeProofStep[], by: string | undefined): Promise<ProofOutcome> => {
    const file = current.read.saved!
    await recordProof(file, version, proofRecord(current, steps, by), await deps.recipes?.forWrite(file, current.checkout))
    proofs.delete(current.environment.app)
    return { kind: "proved", text: `Version ${version}, the published one, passed its proof on ${placeWords(current)}: ${stepsLine(steps)}. Its history now shows it proved here, and every Thread goes on running it.` }
  }
  /** Finishes a proof that waits on the agent's checks, with how they went. */
  const finishChecks = async (current: Ready, run: ProofRun | undefined, checked: AgentCheck[], by: string | undefined): Promise<string> => {
    const version = current.read.version!
    const outcome = run?.version === version ? run.outcome : undefined
    if (outcome?.kind !== "checking")
      throw new Error(`Mako hasn't started draft ${version} for your checks yet. Call recipe_publish without checked first: it installs and starts the draft, runs what Mako can, then says what to check.`)
    const moved = await movedSince(current.environment.app, outcome.up)
    if (moved.length)
      throw new Error(`${moved.join(", ")} stopped or restarted after Mako started draft ${version}, so what you checked isn't the copy Mako proved. Call recipe_publish without checked to start it again.`)
    const unknown = checked.filter((check) => !outcome.checks.some((wanted) => wanted.target === check.target))
    if (unknown.length) throw new Error(`The recipe asks for no check ${unknown.map((check) => check.target ?? "without a target").join(", ")}; it asks for ${outcome.checks.map((check) => check.target ?? "one without a target").join(", ")}.`)
    const missing = outcome.checks.filter((wanted) => !checked.some((check) => check.target === wanted.target))
    if (missing.length) throw new Error(`Say how every check went; missing: ${missing.map((check) => check.target ?? "the recipe's check").join(", ")}.`)
    const steps = [...outcome.steps, ...checked.map((check) => ({ name: check.target ? `check ${check.target}` : "check", passed: check.passed, how: check.how }))]
    const failed = checked.filter((check) => !check.passed)
    // SAFETY: a checking outcome is only ever this run's, which the line above found for this version.
    const proving = run!
    if (failed.length) {
      await recordProof(current.read.saved!, version, proofRecord(current, steps, by), await deps.recipes?.forWrite(current.read.saved!, current.checkout))
      proofs.delete(current.environment.app)
      return notPassed(current, proving, `${failed.map((check) => check.target ?? "the check").join(", ")} didn't pass.`)
    }
    const written = await linksWritten(current, steps)
    if (written) {
      await recordProof(current.read.saved!, version, proofRecord(current, steps, by), await deps.recipes?.forWrite(current.read.saved!, current.checkout))
      proofs.delete(current.environment.app)
      return notPassed(current, proving, written)
    }
    return (proving.mode === "prove" ? await provedHere(current, version, steps, by) : await publishProved(current, version, steps, by, outcome.startedAt)).text
  }
  const desk: DeskApp = {
    view: deskView,
    async setup(cwd) {
      return (await setupView(cwd)).view
    },
    async rollbackTarget(cwd) {
      if (!deps.recipesRoot || !deps.folder) return undefined
      const found = await deps.folder(cwd, false)
      const file = await recipePath(git, deps.recipesRoot, found.checkout)
      await deps.recipes?.forRead(file, found.checkout).catch(() => undefined)
      const current = await publishedVersion(file, (deps.now ?? Date.now)())
      const target = await previousPublished(file, current)
      return current !== undefined && target ? { from: current, to: target.version } : undefined
    },
    async rollback(cwd) {
      if (!deps.recipesRoot || !deps.folder) throw new Error("This Mako keeps no versions of recipes.")
      const found = await deps.folder(cwd, false)
      const file = await recipePath(git, deps.recipesRoot, found.checkout)
      const authority = await deps.recipes?.forWrite(file, found.checkout)
      const now = (deps.now ?? Date.now)()
      const current = await publishedVersion(file, now)
      const target = await previousPublished(file, current)
      if (current === undefined || !target) throw new Error("The project has no earlier published version to go back to.")
      const proofs = placedProofs(target)
      const proof = proofs.cloud ?? proofs.local ?? target.proof
      if (!proof) throw new Error(`Version ${target.version} was published without a proof, so it can't be published again as it was.`)
      const environment = found.environment ?? placeholder(found.app)
      const saved = await saveDraft(git, deps.recipesRoot, found.checkout, target.recipe, environment, { by: "the person, in Settings", reason: `Back to version ${target.version}: rolled back from version ${current}` }, now, authority)
      if (saved.version.state === "published") return { from: current, to: target.version, version: saved.version.version }
      const done = await publishDraft(saved.file, environment.app, saved.version.version, proof, now, authority)
      deps.changed?.()
      return { from: current, to: target.version, version: done.version }
    },
    async start(cwd, target) {
      return deskOutcome(await deskStart(ready(await folderContext(cwd)), cwd, target))
    },
    async stop(cwd) {
      await stopIn(await folderContext(cwd))
    },
    async restart(cwd, target) {
      await stopIn(ready(await folderContext(cwd)))
      return deskOutcome(await deskStart(ready(await folderContext(cwd)), cwd, target))
    },
    async check(cwd, tier, target, steps) {
      const current = ready(await folderContext(cwd))
      const known = knownTarget(current.recipe, target)
      await checkIn(current, tier, deskAgain(cwd, known), undefined, known, steps)
      return { problems: [] }
    },
    async makeRoom(cwd, target) {
      const current = ready(await folderContext(cwd))
      const others = (await deps.processes.active()).filter((entry) => entry.app !== current.environment.app)
      for (const other of others) await deps.processes.stop(other.app)
      return deskOutcome(await deskStart(current, cwd, target, true))
    },
    async takeTurn(cwd, target) {
      const current = ready(await folderContext(cwd))
      for (const other of await copiesElsewhere(current)) await deps.processes.stop(other)
      return deskOutcome(await deskStart(current, cwd, target))
    },
    async output(cwd, key, cursor) {
      if (!deps.folder) throw new Error("This Mako can't run apps from the desk.")
      const found = await deps.folder(cwd, false)
      const empty: AppOutputChunk = { text: "", cursor: cursor ?? { file: "", offset: 0 }, reset: false }
      if (!found.environment) return empty
      const [run, step] = outputRun(key)
      const app = key === "prepare" ? (await installOf(found.app, found.checkout)).carrier : found.app
      return { ...await deps.processes.readLog(app, run, cursor, undefined, step), app }
    },
    async probe(cwd) {
      if (!deps.folder) throw new Error("This Mako can't run apps from the desk.")
      const found = await deps.folder(cwd, false)
      if (!found.environment) throw new Error("This app hasn't run here yet, so there's nothing to look at. app_start starts it; probe it while it runs.")
      return probe({ environment: found.environment, checkout: found.checkout })
    },
    async marks() {
      return marksFrom(await deps.processes.overview())
    },
    async shared() {
      const [overview, servers, agents] = await Promise.all([deps.processes.overview(), deps.servers?.running().catch(() => []) ?? [], deps.agents?.current().catch(() => []) ?? []])
      const shared = new Map<number, SharedPort>()
      for (const entry of overview)
        for (const run of entry.runs)
          if (run.kind === "process" && run.port !== undefined && (run.state.kind === "running" || run.state.kind === "starting"))
            shared.set(run.port, { port: run.port, name: run.name, source: "app", thread: entry.app })
      for (const server of servers)
        for (const port of server.ports) if (!shared.has(port)) shared.set(port, { port, name: server.command, source: "kept", thread: server.thread })
      for (const agent of agents) if (!shared.has(agent.port)) shared.set(agent.port, { port: agent.port, name: agent.command, source: "agent", thread: agent.thread })
      return [...shared.values()].sort((left, right) => left.port - right.port)
    },
    async room() {
      const [overview, level, look] = await Promise.all([
        deps.processes.overview(),
        pressure().catch((): MemoryPressure => "normal"),
        recentMemory(ROOM_MEMORY_MS),
      ])
      const apps: RoomApp[] = []
      const listed = new Set<AppKey>()
      for (const entry of overview) {
        listed.add(entry.app)
        const state = markState(entry.runs) ?? (line.has(entry.app) ? "waiting" : undefined)
        if (state) apps.push(await roomApp(entry, state, look))
      }
      for (const app of line.keys()) {
        if (!listed.has(app)) apps.push(await roomApp({ app, checkout: deps.processes.checkoutOf(app), usedAt: 0, runs: [] }, "waiting", look))
      }
      const roots = new Map(apps.flatMap((entry) => entry.project ? [[entry.project.root, entry.project.name] as const] : []))
      const fits = await Promise.all([...roots].map(async ([root, name]): Promise<RoomFit> => {
        const running = apps.filter((entry) => entry.project?.root === root && entry.kind !== "spare" && entry.state === "running").length
        return { root, name, estimate: await fitOf(root, look?.freeBytes, running, look?.containerRuntime) }
      }))
      for (const server of await deps.servers?.running().catch(() => []) ?? []) {
        const root = server.folder && await rootOf(server.folder)
        const thread = serverThread(server)
        apps.push({
          app: server.id,
          kind: "server",
          state: "running",
          ...server.folder && { checkout: server.folder },
          ...root && { project: { root, name: basename(root) } },
          ...thread && { thread },
          runs: [server.command],
          port: server.ports[0]!,
          memoryBytes: server.memoryBytes,
          upAt: server.startedAt,
          usedAt: server.usedAt,
        })
      }
      const view: RoomView = { at: (deps.now ?? Date.now)(), pressure: level, apps, fits, marks: marksFrom(overview) }
      if (look?.freeBytes !== undefined) view.freeBytes = look.freeBytes
      if (look?.totalBytes !== undefined) view.totalBytes = look.totalBytes
      if (look?.containerRuntime) view.containerRuntime = look.containerRuntime
      return view
    },
    async stopApps(all) {
      const servers = all.filter(isServerId)
      const keys = all.filter((key) => !isServerId(key))
      await Promise.all(servers.map((server) => deps.servers?.stop(server, "the person stopped it")))
      const apps = keys.map((key) => {
        const app = AppKeySchema.safeParse(key)
        if (!app.success) throw new Error(`${key} isn't an app Mako runs.`)
        return app.data
      })
      for (const app of apps) {
        const checkout = deps.processes.checkoutOf(app)
        const found = checkout && deps.folder ? await deps.folder(checkout, false).catch(() => undefined) : undefined
        // As its own Stop does, where its checkout is still its own; a spare checkout's install has no Thread to ask.
        if (found?.environment?.app === app) {
          await stopIn({ environment: found.environment, checkout: found.checkout })
          continue
        }
        afterInstall.delete(app)
        line.delete(app)
        await deps.processes.stop(app)
      }
    },
  }
  const look = async (): Promise<AppsLook> => {
    const [overview, servers] = await Promise.all([deps.processes.overview(), deps.servers?.running().catch(() => []) ?? []])
    const up = (kind: string) => kind === "running" || kind === "starting"
    const marks = marksFrom(overview)
    return {
      marks,
      signature: JSON.stringify([marks, servers.map((server) => server.id), overview.map((entry) => [entry.app, entry.upAt, entry.runs.map((run) => [run.kind, run.name, run.state, run.startedAt])])]),
      settling: marks.some((mark) => mark.state === "starting") || overview.some((entry) => entry.runs.some((run) => run.kind !== "process" && up(run.state.kind))),
      alive: servers.length > 0 || overview.some((entry) => entry.runs.some((run) => up(run.state.kind))),
    }
  }
  return {
    desk,
    traceApps,
    look,
    async approve(conversationId) {
      const { read } = await context(conversationId)
      const waiting = read.kind === "none" ? read.unapproved : undefined
      if (!waiting) return read.kind === "none" ? "This project has no recipe waiting for approval." : "Nothing waits for approval: this Thread's recipe runs as it is."
      // Below full access the agent's own commands wait for the person; approving would run these past them.
      if (deps.tier?.(conversationId) !== "full") throw new Error(unapprovedWords(waiting, false))
      if (!deps.approvals?.writable) throw new Error("A cloud machine can't approve a recipe: the person approves it from their Mac or phone, on the card above this Thread's composer.")
      await deps.approvals.approve(waiting.project, waiting.fingerprint)
      return waiting.draft
        ? `Approved draft version ${waiting.draft.version} as it's written now: this Thread runs it, and recipe_publish proves it for every Thread. Another save asks again.`
        : `Approved ${RECIPE_PATH} as it's written now: its setup, processes and checks run for every Thread of the project, and spares install it. An edit to it asks again.`
    },
    async guide(conversationId, section) {
      const cwd = deps.cwd(conversationId)
      const environment = cwd ? await deps.environment(conversationId, cwd).catch(() => undefined) : undefined
      if (cwd && environment) {
        const checkout = await checkoutOf(git, cwd)
        const root = await projectRoot(git, checkout)
        // Changing a recipe that works leaves every Thread seeing its app as it is.
        const working = (await readRecipe(git, checkout, environment, deps.recipesRoot, deps.where, deps.recipes, deps.approvals).catch(() => undefined))?.kind === "ready"
        if (!working && setups.get(root)?.conversation !== conversationId)
          setups.set(root, { conversation: conversationId, since: (deps.now ?? Date.now)(), appStarted: false })
        if (!working) stoppedSetups.delete(root)
      }
      return (await import("./environment-guide.js")).guideText(section)
    },
    async status(conversationId, options = {}) {
      const { environment, checkout, read } = await context(conversationId)
      const runs = await deps.processes.status(environment.app)
      const launched = deps.launchedWith(conversationId)
      const values = read.kind === "ready" ? recipeValues(read.recipe, environment) : {}
      const shellValues = launched?.values ?? {}
      const shellMatches = JSON.stringify(Object.entries(shellValues).sort()) === JSON.stringify(Object.entries(values).sort())
      const processNames = read.kind === "ready" ? Object.keys(read.recipe.processes) : []
      const now = (deps.now ?? Date.now)()
      const recipeProcesses = read.kind === "ready" ? read.recipe.processes : {}
      const targetChecks = read.kind === "ready" ? Object.entries(read.recipe.targets ?? {}).flatMap(([name, target]) => (target.full === undefined ? [] : [[`full for ${name}`, "full", target.full] as const])) : []
      const checks = await Promise.all([
        ...(["quick", "full"] as const).map((tier) => [tier, tier, read.kind === "ready" ? read.recipe.checks[tier] : undefined] as const),
        ...targetChecks,
      ].flatMap(([label, tier, check]) => {
        const status = runs.find((entry) => entry.kind === "check" && entry.name === tier)
        const waits = label === tier && pendingChecks.has(slotKey(environment.app, tier))
        return check !== undefined || (status && label === tier) ? [checkSummary(environment.app, tier, check, status, now).then((line) => [label, waits ? `${slotWait(environment.app, tier)}; before it, ${line}` : line] as const)] : []
      }))
      const report = {
        app: read.kind === "ready" ? appAddress(read.recipe, environment, runs) : `http://${environment.host}:${environment.port}`,
        ports: `${environment.port}-${environment.port + environment.ports - 1}`,
        dataFolder: environment.dataDir,
        recipe: recipeSummary(read, read.saved ? await versionHistory(read.saved, environment.app, HISTORY_LISTED) : undefined, now, options.versions === true, options.recipe === true, deps.tier?.(conversationId) === "full"),
        values: Object.keys(values).length ? values : undefined,
        yourShell: launched === undefined
          ? "Mako didn't start this agent process with this Thread's values."
          : shellMatches ? "has these values"
          : `has ${Object.keys(shellValues).length ? `older values (${Object.entries(shellValues).map(([name, value]) => `${name}=${value}`).join(", ")})` : "none of these values"}: the recipe changed after this agent started. Mako's processes use the new ones; a new Session gets them too.`,
        processes: Object.fromEntries([
          ...processNames.map((name) => {
            const status = runs.find((entry) => entry.kind === "process" && entry.name === name)
            return [name, processLine(processPort(recipeProcesses[name]!, environment), status, now)]
          }),
          ...runs.filter((entry) => entry.kind === "process" && !processNames.includes(entry.name))
            .map((entry) => [entry.name, `${processLine(entry.port, entry, now)}; no longer in the recipe (it ran ${entry.command}), and app_stop with its name stops it`]),
        ]),
        leftRunning: await leftRunning(environment, checkout, now),
        prepare: read.kind === "ready" && read.recipe.prepare.length ? await prepareSummary(read.recipe, checkout) : undefined,
        packages: await packagesSummary(read, checkout),
        shared: await sharedSummary(read, checkout),
        writesThroughLinks: await linkWritesSummary(environment.app, read, checkout),
        room: await roomReport(environment.app, checkout),
        checks: checks.length ? Object.fromEntries(checks) : undefined,
        credentials: read.kind === "ready" ? credentialsSummary(read.recipe) : undefined,
      }
      return toolText(report)
    },
    start,
    stop,
    async restart(conversationId, names, target) {
      const current = await withRecipe(conversationId)
      const picked = chosen(current.recipe, current.read, names, target)
      await deps.processes.stop(current.environment.app, picked.map((name) => runKey("process", name)))
      // With nothing left running, the app is no longer held to the version it started with.
      const next = (await appUp(current.environment.app)) ? current : await withRecipe(conversationId)
      const restarted = next === current ? picked : chosen(next.recipe, next.read, names, target)
      return startText(await startIn(next, restarted, again(conversationId, restarted)))
    },
    async probe(conversationId) {
      return probeText(await probe(await context(conversationId)))
    },
    async ownPackages(conversationId) {
      const current = await withRecipe(conversationId)
      const steps = current.recipe.prepare.filter((step) => step.link)
      const linked = await linkedEntries(git, current.checkout, steps)
      if (!linked.length)
        return "This checkout's install outputs are its own already (installed or cloned here, or this is the main checkout), so installing here touches nothing else. Install as you normally would."
      const running = (await deps.processes.status(current.environment.app)).some((entry) => entry.kind === "process" && (entry.state.kind === "running" || entry.state.kind === "starting"))
      const owned = await ownPackages(git, current.checkout, steps)
      const copied = owned.filter((item) => item.cloned).map((item) => item.entry)
      const unlinked = owned.filter((item) => !item.cloned).map((item) => item.entry)
      const install = [...new Set(steps.map((step) => step.command))].join(", then ")
      return [
        copied.length ? `${copied.join(", ")} ${copied.length === 1 ? "is" : "are"} now this checkout's own: a copy of the main checkout's, so installing here no longer touches the main checkout. Install, add, remove or upgrade packages as you normally would.` : undefined,
        unlinked.length ? `${unlinked.join(", ")} no longer ${unlinked.length === 1 ? "links" : "link"} to the main checkout's, and ${unlinked.length === 1 ? "is" : "are"} gone here: this volume can't copy them cheaply, so run the install (${install}) to make ${unlinked.length === 1 ? "it" : "them"} in full before using ${unlinked.length === 1 ? "it" : "them"}.` : undefined,
        running ? "The running app still has the old outputs loaded; restart it with app_start restart after installing." : undefined,
      ].filter(Boolean).join(" ")
    },
    async logs(conversationId, target, lines) {
      const { environment, checkout } = await context(conversationId)
      const key = "check" in target ? runKey("check", target.check) : target.process === "prepare" ? PREPARE_KEY : runKey("process", target.process)
      const app = key === PREPARE_KEY ? (await installOf(environment.app, checkout)).carrier : environment.app
      return cleanOutput(await deps.processes.logs(app, key, lines, "check" in target ? target.step : undefined))
    },
    async check(conversationId, tier, target, steps) {
      return checkIn(await withRecipe(conversationId), tier, again(conversationId), conversationId, target, steps)
    },
    async checksUnderWay(conversationId) {
      const cwd = deps.cwd(conversationId)
      const environment = cwd ? await deps.environment(conversationId, cwd).catch(() => undefined) : undefined
      if (!environment) return []
      const runs = await deps.processes.status(environment.app)
      return CHECK_TIERS.flatMap((tier) => {
        const status = runs.find((entry) => entry.kind === "check" && entry.name === tier)
        if (status?.state.kind === "running" || status?.state.kind === "starting") return [{ tier, since: status.startedAt ?? 0 }]
        const waiting = pendingChecks.get(slotKey(environment.app, tier))
        return waiting ? [{ tier, since: waiting.at }] : []
      })
    },
    async watchCheck(conversationId, tier, onEnd, signal, item) {
      const { app } = (await context(conversationId)).environment
      const slot = slotKey(app, tier)
      const listen = (run: CheckRun) => {
        if (signal.aborted) return
        run.listeners.add(onEnd)
        signal.addEventListener("abort", () => run.listeners.delete(onEnd), { once: true })
      }
      const pending = pendingChecks.get(slot)
      if (pending && item.startedAt === undefined && !activeChecks.has(slot)) {
        if (item.target && item.target !== pending.target) return false
        void pending.started.then(() => {
          if (signal.aborted) return
          const run = pending.run
          if (!run || (item.target && run.target !== item.target)) {
            onEnd(`Couldn't confirm the requested ${tier} check. Verify the run with app_status.`)
            return
          }
          item.startedAt = run.startedAt
          listen(run)
          if (activeChecks.get(slot) !== run) finishCheck(app, tier, run)
        }, () => {
          if (!signal.aborted) onEnd(`Couldn't confirm the ${tier} check started. Check app_status.`)
        })
        return true
      }
      let run = activeChecks.get(slot)
      if (!run) {
        // A surviving process belongs to the previous host. Only a stored start time proves its target.
        const status = await checkRun(app, tier)
        if (signal.aborted || status?.startedAt === undefined || (status.state.kind !== "running" && status.state.kind !== "starting")) return false
        run = activeChecks.get(slot)
        if (!run) {
          if (item.target && item.startedAt !== status.startedAt) return false
          const survivor: CheckRun = { startedAt: status.startedAt, target: item.target, listeners: new Set() }
          run = survivor
          activeChecks.set(slot, survivor)
          void untilExited(app, tier).then(() => finishCheck(app, tier, survivor))
        }
      }
      if (item.startedAt !== undefined && item.startedAt !== run.startedAt) return false
      if (item.target && item.target !== run.target) return false
      item.startedAt = run.startedAt
      listen(run)
      return true
    },
    async port(conversationId, port) {
      const { environment } = await context(conversationId)
      const owner = await deps.processes.portOwner(port)
      if (!owner) return localWords(`Nothing on this Mac listens on port ${port}.`)
      const server = owner.app ? undefined : (await deps.servers?.running().catch(() => []))?.find((each) => each.pids.includes(owner.pid))
      if (server)
        return server.thread === (environment.thread ?? environment.app)
          ? `Port ${port} belongs to this Thread: its agent left ${server.command} running (pid ${owner.pid}). app_stop with processes ["${server.id}"] stops it.`
          : `Port ${port} belongs to ${serverThread(server)?.title ? `the Thread "${serverThread(server)!.title}"` : "another Thread"}, whose agent left ${server.command} running (pid ${owner.pid}). Leave it alone and tell the user.`
      return deps.processes.describeHolder(port, environment.app)
    },
    save,
    async restore(conversationId, version, reason) {
      if (!deps.recipesRoot) throw new Error("This Mako has nowhere to keep recipes, so nothing was saved.")
      const file = await recipePath(git, deps.recipesRoot, (await context(conversationId)).checkout)
      const record = await readVersion(file, version)
      if (!record) {
        const kept = await versionNumbers(file)
        throw new Error(kept.includes(version)
          ? `Not saved: this Mako can't read version ${version}'s recipe (a newer Mako may have saved it), so it can't bring it back.`
          : `Not saved: the project has no version ${version}${kept.length ? `; it keeps ${numberList(kept)}, and app_status with versions: true lists the newest` : ""}.`)
      }
      const now = (deps.now ?? Date.now)()
      if (version === (await publishedVersion(file, now)))
        return `Version ${version} is the published version already, so there's nothing to go back to. ${(await save(conversationId, record.recipe, reason))}`
      const because = new RegExp(`^back to version ${version}\\b`, "i").test(reason) ? reason : `Back to version ${version}: ${reason}`
      if (because.length > REASON_MAX)
        throw new Error(`Not saved: the history keeps this reason after "Back to version ${version}: ", so it can be at most ${REASON_MAX - (because.length - reason.length)} characters; it's ${reason.length}.`)
      let saved: string
      try {
        saved = await save(conversationId, record.recipe, because)
      } catch (error) {
        const problem = (error instanceof Error ? error.message : String(error)).replace(/^Not saved: /, "")
        throw new Error(`Not saved: version ${version}'s recipe can't run in this checkout as it was: ${problem}. To start from it anyway, take its "recipe" from ${join(recipeVersions(file), `${version}.json`)}, fix that, and pass it to recipe_save as recipe.`, { cause: error })
      }
      const was = record.state === "published"
        ? `published ${when(record.publishedAt ?? record.savedAt, now)}`
        : `a draft saved ${when(record.savedAt, now)} and never published`
      return `Brought back version ${version} (${was}${record.by ? ` by ${record.by}` : ""}${record.reason ? `: ${record.reason}` : ""}) as a new draft; the history keeps every version as it was.\n${saved}`
    },
    async publish(conversationId, checked) {
      if (!deps.recipesRoot) throw new Error("This Mako has nowhere to keep recipes.")
      const current = await withRecipe(conversationId)
      const { app } = current.environment
      const version = current.read.version
      if (version === undefined || !current.read.saved) return "This Thread has no draft to publish. recipe_save makes one."
      let mode: ProofRun["mode"] = "publish"
      if (!current.read.draft) {
        if (current.read.newer) return `This Thread has no draft to publish; it runs version ${version}, and version ${current.read.newer} is published. Restart the app to take it.`
        // The published version, in a place it hasn't passed in yet: proved here, published as it is.
        const record = await readVersion(current.read.saved, version)
        const here = record && placedProofs(record)[current.read.where?.place ?? "local"]
        if (here?.steps.every((step) => step.passed)) return `This Thread has no draft to publish; it runs version ${version}, the published one, which passed its proof on ${placeWords(current)} already. recipe_save makes a draft.`
        mode = "prove"
      }
      const by = whoIs(conversationId)
      const earlier = proofs.get(app)
      if (checked?.length) return finishChecks(current, earlier, checked, by)
      const reuse = earlier?.version === version && earlier.mode === mode
        && (!earlier.outcome || (earlier.outcome.kind === "checking" && !(await movedSince(app, earlier.outcome.up)).length))
      const run: ProofRun = reuse ? earlier : { version, mode, startedAt: (deps.now ?? Date.now)(), step: "starting", done: Promise.resolve({ kind: "failed", text: "" }) }
      if (!reuse) {
        run.done = prove(current, run, by).catch((error: Error) => ({ kind: "failed" as const, text: notPassed(current, run, `the proof broke off (${error.message}).`) }))
        void run.done.then((outcome) => { run.outcome = outcome })
        proofs.set(app, run)
      }
      const waited = await Promise.race([run.done, new Promise<undefined>((done) => setTimeout(() => done(undefined), checkWait(conversationId)).unref?.())])
      if (waited) return waited.text
      return `The proof of ${mode === "prove" ? "version" : "draft"} ${version} is still running (${run.step}), ${elapsed((deps.now ?? Date.now)() - run.startedAt)} in, and keeps going. Call recipe_publish again to wait for this same proof; it doesn't start another.`
    },
    async cleanup(checkout) {
      if (!deps.folder) return undefined
      const found = await deps.folder(checkout, false)
      if (!found.environment) return undefined
      const read = await readFor(found.checkout, found.environment)
      if (read.kind !== "ready" || !read.recipe.cleanup) return undefined
      const { app } = found.environment
      const command = read.recipe.cleanup
      const key = runKey("check", "cleanup")
      await deps.processes.start(app, [{ kind: "check", name: "cleanup", command, cwd: found.checkout, env: env({ environment: found.environment, checkout: found.checkout }, read.recipe, cleanupValues(read.recipe, found.environment)) }])
      const [status] = await deps.processes.settle(app, [key], CLEANUP_MS)
      if (status?.state.kind === "running" || status?.state.kind === "starting") {
        await deps.processes.stop(app, [key])
        return `cleanup (${command}) didn't finish within ${elapsed(CLEANUP_MS)}, so Mako stopped it`
      }
      const passed = status?.state.kind === "exited" && status.state.code === 0
      return passed ? `cleanup (${command}) passed${took(status)}` : `cleanup (${command}) ${checkResult(status)}${took(status)}: ${cleanOutput((await deps.processes.output(app, key).catch(() => ({ text: "" }))).text)}`
    },
  }
}

/** The values an app would have, to read its recipe before it has claimed any: the view claims nothing. */
function placeholder(app: AppKey): ThreadEnvironment {
  return { app, host: "localhost", port: THREAD_PORT_FIRST, ports: THREAD_PORT_COUNT, dataDir: "" }
}

/** The run an output is of, and the step of it for one step's output. */
function outputRun(key: AppOutputKey): [string, string | undefined] {
  if (key === "prepare") return [PREPARE_KEY, undefined]
  if (key.startsWith("check:")) {
    const [tier, step] = key.slice("check:".length).split(":")
    return [runKey("check", tier!), step]
  }
  return [runKey("process", key.slice("process:".length)), undefined]
}

/** The desk view's phase from an app's runs alone, as `deskView` orders it; nothing for a stopped app. */
function markState(runs: AppOverview["runs"]): AppMark["state"] | undefined {
  const up = (run: AppOverview["runs"][number]) => run.state.kind === "running" || run.state.kind === "starting"
  const installing = runs.find((run) => run.kind === "prepare" && runKey(run.kind, run.name) === PREPARE_KEY)
  const processes = runs.filter((run) => run.kind === "process")
  const lastStart = Math.max(0, ...processes.map((run) => run.startedAt ?? 0))
  if (installing && up(installing)) return "starting"
  if (installing?.state.kind === "exited" && installing.state.code !== 0 && installing.state.at >= lastStart) return "crashed"
  if (processes.some((run) => run.state.kind === "exited")) return "crashed"
  if (processes.some((run) => run.state.kind === "starting")) return "starting"
  if (processes.some((run) => run.state.kind === "running")) return "running"
  return undefined
}

/** A web process is preferred; recipes without one use their first listening process. */
function appAddress(recipe: Recipe, environment: ThreadEnvironment, runs?: RunStatus[]): string | undefined {
  const entries = Object.entries(recipe.processes)
  const active = entries.filter(([name]) => {
    const run = runs?.find((run) => run.kind === "process" && run.name === name)
    return run && run.port !== undefined && (run.state.kind === "running" || run.state.kind === "starting")
  })
  const available = active.length ? active : entries
  const picked = available.find(([name, spec]) => name === "web" && spec.port) ?? available.find(([, spec]) => spec.port)
  if (!picked) return undefined
  const [name, spec] = picked
  const status = runs?.find((run) => run.kind === "process" && run.name === name)
  const port = status && (status.state.kind === "running" || status.state.kind === "starting") ? status.port : processPort(spec, environment)
  return port === undefined ? undefined : `http://${environment.host}:${port}`
}

function processView(name: string, port: number | undefined, status: RunStatus | undefined): AppProcessView {
  const view: AppProcessView = { name, state: "stopped" }
  const listening = status && (status.state.kind === "running" || status.state.kind === "starting") ? status.port : port
  if (listening !== undefined) view.port = listening
  if (!status) return view
  if (status.memoryBytes !== undefined) view.memoryBytes = status.memoryBytes
  if (status.state.kind === "running" || status.state.kind === "starting") view.state = status.state.kind
  if (status.state.kind === "exited") {
    view.state = "exited"
    view.exit = { code: status.state.code, afterMs: Math.max(0, status.state.at - (status.startedAt ?? status.state.at)), at: status.state.at }
  }
  return view
}

function checkView(tier: CheckTier, command: string, status: RunStatus | undefined): AppCheckView {
  const view: AppCheckView = { tier, command, state: "never" }
  if (status && status.command !== command) return view
  if (status?.state.kind === "running" || status?.state.kind === "starting") view.state = "running"
  if (status?.state.kind === "exited") {
    view.state = status.state.code === 0 ? "passed" : "failed"
    view.at = status.state.at
  }
  return view
}

interface RecipeSummary {
  /** Which version this app runs, and whether it's published. */
  version?: string
  /** This Thread's draft and the newest published versions, one line each, newest first; only when asked. */
  versions?: string[]
  /** How to go back to one of them. */
  goBack?: string
  /** Set only for a recipe that can't be used, with why. */
  broken?: string
  /** The file in use, or the one that's broken. */
  file?: string
  /** Where recipe_save writes, when that isn't the file in use. */
  savedIn?: string
  ignored?: string
  contents?: WrittenRecipe | string
}

function recipeSummary(read: Awaited<ReturnType<typeof readRecipe>>, history: VersionHistory | undefined, now: number, listed: boolean, whole: boolean, fullAccess: boolean): RecipeSummary | string {
  if (read.kind === "none" && read.unapproved) return `waiting for approval: ${unapprovedWords(read.unapproved, fullAccess)}`
  if (read.kind === "none") return "none: agents run things themselves on this Thread's ports; recipe_save with guide says how to set one up"
  const summary: RecipeSummary = {}
  if (read.kind === "invalid") summary.broken = read.message
  if (read.from) summary.file = read.from
  if (read.saved && read.saved !== read.from) summary.savedIn = read.saved
  if (read.kind === "ready" && read.version !== undefined)
    summary.version = read.draft
      ? `${read.version}, this Thread's draft${read.draft.parent === undefined ? "" : `, made from version ${read.draft.parent}`}; only this Thread runs it until recipe_publish proves and publishes it`
      : read.newer !== undefined
        ? `${read.version}, which this app's processes started with; version ${read.newer} is published, and app_start restart of the whole app runs it`
        : `${read.version}, published`
  if (history && history.kept.length > 1) {
    const draft = history.entries.some((entry) => entry.state === "draft")
    const newest = `${draft ? "this Thread's draft and " : ""}the newest published`
    if (listed) summary.versions = history.entries.map((entry) => versionLine(entry, now))
    const kept = !listed ? `${history.kept.length} versions kept; app_status with versions: true lists ${newest}`
      : `${history.kept.length} versions kept${history.kept.length > history.entries.length ? `; listed are ${newest}` : ""}`
    summary.goBack = `${kept}. recipe_save with a version number instead of a recipe saves that version's recipe as this Thread's draft; recipe_publish proves it again before every Thread gets it.`
  }
  if (read.kind === "ready") {
    if (read.ignored) summary.ignored = `${read.ignored}: committed with the project, but the recipe saved in Mako comes first`
    // The whole recipe only when asked: a status read for the app's state needn't carry it every time.
    if (whole) summary.contents = writtenRecipe(read.recipe)
    else summary.contents = `${Object.keys(read.recipe.processes).length} processes (${Object.keys(read.recipe.processes).join(", ")}); app_status with recipe: true shows all of it`
  }
  return summary
}

/** A version in one line for app_status: what it is, when and by whom, whether it was proved, and why it was saved. */
function versionLine(entry: RecipeVersionView, now: number): string {
  const by = entry.by ? ` by ${entry.by}` : ""
  const what = entry.state === "draft"
    ? `this Thread's draft, saved ${ago(now - entry.savedAt)}${by}${entry.parent === undefined ? "" : `, made from ${entry.parent}`}`
    : `published ${ago(now - (entry.publishedAt ?? entry.savedAt))}${by}${entry.current ? ", what every Thread runs" : ""}`
  const proof = !entry.proof ? (entry.state === "draft" ? "not proved yet" : "never proved")
    : !entry.proof.passed ? `its last proof failed at ${entry.proof.failed}`
    : entry.state === "draft" ? "passed its proof, but wasn't published" : "proved"
  const places = placesLine(entry)
  const parts = [`${entry.version}: ${what}`, places ?? proof, entry.readable ? undefined : "this Mako can't read its recipe"]
  return `${parts.filter(Boolean).join("; ")}${entry.reason ? `. ${entry.reason}` : ""}`
}

/** Where a version was proved, when one place has a proof of it: "proved on this computer and on a cloud machine". */
function placesLine(entry: RecipeVersionView): string | undefined {
  const { local, cloud } = entry.places ?? {}
  if (!cloud) return undefined
  const word = (summary: RecipeProofSummary | undefined, where: string) => (!summary ? `not proved on ${where}` : summary.passed ? `proved on ${where}` : `failed on ${where} at ${summary.failed}`)
  return `${word(local, "this computer")}, ${word(cloud, "a cloud machine")}`
}

/** The recipe in use, written out for a person: where it's kept, when it was saved, and what it runs. */
async function recipeState(read: Read, app: AppKey, account?: { behind?: string }): Promise<ProjectRecipeState> {
  if (read.kind === "none") return read.unapproved ? { kind: "none", approval: recipeApprovalView(read.unapproved) } : { kind: "none" }
  if (read.kind === "invalid") return read.from ? { kind: "invalid", message: read.message, file: read.from } : { kind: "invalid", message: read.message }
  const { recipe } = read
  const saved = read.from === read.saved || read.version !== undefined
  const state: ProjectRecipeState = {
    kind: "ready",
    source: saved ? "mako" : "committed",
    file: read.from,
    earlier: read.saved ? Math.max(0, (await versionCount(read.saved)) - 1) : 0,
    recipe: {
      values: recipe.values,
      processes: Object.entries(recipe.processes).map(([name, spec]) => {
        const written: RecipeProcessView = { name, command: spec.command }
        if (spec.port) written.port = spec.port
        if (spec.cwd) written.cwd = spec.cwd
        return written
      }),
      checks: Object.fromEntries((["quick", "full"] as const).flatMap((tier) => {
        const check = recipe.checks[tier]
        return check === undefined ? [] : [[tier, Array.isArray(check) ? check : [{ command: check }]]]
      })),
      prepare: recipe.prepare.map((step) => {
        const view: RecipeView["prepare"][number] = { command: step.command, inputs: step.inputs, outputs: step.outputs ?? [], link: step.link === true }
        if (step.phase) view.phase = step.phase
        return view
      }),
      refresh: (recipe.refresh ?? []).map((step) => {
        const view: NonNullable<RecipeView["refresh"]>[number] = { name: step.name, command: step.command }
        if (step.timeoutSeconds) view.timeoutSeconds = step.timeoutSeconds
        return view
      }),
      carry: (recipe.carry ?? []).map((entry) => ({ ...entry, credentials: holdsCredentials(entry.path) })),
      oneAtATime: recipe.oneAtATime ?? false,
    },
    versions: read.saved ? (await versionHistory(read.saved, app, HISTORY_LISTED)).entries : [],
  }
  const savedAt = (await stat(read.from).catch(() => undefined))?.mtimeMs
  if (savedAt !== undefined) state.savedAt = Math.round(savedAt)
  if (read.version !== undefined) state.version = read.version
  if (read.draft) state.draft = true
  if (read.ignored) state.ignored = read.ignored
  if (account) state.account = account
  return state
}

function bytes(count: number): string {
  if (count >= 1024 ** 3) return `${(count / 1024 ** 3).toFixed(1)} GB`
  return `${Math.max(1, Math.round(count / 1024 ** 2))} MB`
}

function minutes(ms: number): string {
  const total = Math.round(ms / 60_000)
  if (total < 60) return `${total} min`
  const hours = Math.round(total / 60)
  return `${hours} hour${hours === 1 ? "" : "s"}`
}

function describe(status: RunStatus | undefined): string {
  if (!status) return "stopped"
  const state = status.state
  const where = status.port === undefined ? "" : ` on port ${status.port}`
  if (state.kind === "running") return `running${where}`
  if (state.kind === "starting") {
    if (status.ready === undefined) return `starting; port ${status.port} doesn't answer yet`
    const failure = status.readyFailure
    if (!failure) return `starting; its ready command (${status.ready}) hasn't passed yet`
    return `starting; its ready command (${status.ready}) hasn't passed yet: its latest try ${failure.code === null ? "was stopped or couldn't run" : `exited ${failure.code}`}`
  }
  if (state.kind === "exited") return state.code === 0 ? "finished (exit 0)" : `crashed (exit ${state.code})`
  if (state.kind === "ended") return localWords("ended without an exit code (something outside Mako stopped it, or the Mac restarted)")
  return "stopped"
}

/** A process in one line: its state and port, then for a run Mako knows of, its pid, start, memory and log. */
function processLine(port: number | undefined, status: RunStatus | undefined, now: number): string {
  const up = status?.state.kind === "running" || status?.state.kind === "starting"
  const parts = [describe(status) + (port !== undefined && !(up && status?.port !== undefined) ? ` (port ${port})` : "")]
  if (!status) return parts[0]!
  if (up && status.pid) parts.push(`pid ${status.pid}`)
  if (status.startedAt) parts.push(`started ${when(status.startedAt, now)}`)
  if (status.state.kind === "exited") parts.push(`ended ${when(status.state.at, now)}`)
  if (status.memoryBytes) parts.push(bytes(status.memoryBytes))
  parts.push(`log ${status.log}`)
  return parts.join("; ")
}

/** A check's last result in one line, with its command when the recipe's is different or gone. */
function checkLine(command: string | undefined, status: RunStatus | undefined, now: number): string {
  const result = checkResult(status) + (status?.state.kind === "exited" ? ` ${when(status.state.at, now)}` : "")
  return status && status.command !== command ? `${result}; ran ${status.command}` : result
}

/** How long a finished run took, as " in 2 min 48 s"; nothing for one still going. */
function took(status: RunStatus | undefined): string {
  if (status?.state.kind !== "exited" || status.startedAt === undefined) return ""
  return ` in ${elapsed(status.state.at - status.startedAt)}`
}

function elapsed(ms: number): string {
  const seconds = Math.max(0, ms) / 1000
  if (seconds < 10) return `${seconds.toFixed(1)} s`
  if (seconds < 60) return `${Math.round(seconds)} s`
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)} min${whole % 60 ? ` ${whole % 60} s` : ""}`
}

function checkResult(status: RunStatus | undefined): string {
  if (!status) return "not run yet"
  if (status.state.kind === "running") return "running"
  if (status.state.kind === "exited") return status.state.code === 0 ? "passed" : `failed (exit ${status.state.code})`
  if (status.state.kind === "ended") return "ended without an exit code"
  return "not run yet"
}

function isUp(status: RunStatus): boolean {
  return status.state.kind === "running" || status.state.kind === "starting"
}

/** Version numbers with runs written as ranges, as "versions 1 to 4, 7 and 9". */
function numberList(numbers: readonly number[]): string {
  const runs: [number, number][] = []
  for (const number of numbers) {
    const last = runs.at(-1)
    if (last && number === last[1] + 1) last[1] = number
    else runs.push([number, number])
  }
  const words = runs.map(([first, last]) => (first === last ? String(first) : `${first} to ${last}`))
  const listed = words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words.join("")
  return `${numbers.length === 1 ? "version" : "versions"} ${listed}`
}

/** A check as Mako runs it: the run it's kept as, the command that run runs, and for a check of steps, which. */
interface CheckPlan {
  /** Such as `quick`, `full` or `verify-web`. */
  run: string
  /** Every step the recipe names for it; none for a check of one command. */
  steps?: CheckStep[]
  /** One command, or the script for the steps this run is for: all of them, or those asked for. */
  command: string
}

interface StepResult {
  step: CheckStep
  state: StepState
}

/** A target a person picked at the desk, while the recipe still has it; their pick may be older than the recipe. */
function knownTarget(recipe: Recipe, target: string | undefined): string | undefined {
  return target !== undefined && recipe.targets?.[target] ? target : undefined
}

/** The check a tier runs: a target's own full check, or the recipe's. */
function tierCheck(recipe: Recipe, tier: CheckTier, target: string | undefined): RecipeCheck | undefined {
  return (tier === "full" && target !== undefined ? recipe.targets?.[target]?.full : undefined) ?? recipe.checks[tier]
}

/** `only` names the steps to run; every step when it's empty. */
function checkPlan(run: string, what: string, check: RecipeCheck, only?: readonly string[]): CheckPlan {
  if (!Array.isArray(check)) {
    if (only?.length) throw new Error(`The ${what} is one command (${check}), with no named steps to choose from; call it without steps.`)
    return { run, command: check }
  }
  const steps = check
  const unknown = (only ?? []).filter((name) => !steps.some((step) => step.name === name))
  if (unknown.length) throw new Error(`The ${what} has no step named ${unknown.join(", ")}; its steps are ${steps.map((step) => step.name).join(", ")}.`)
  return { run, steps, command: stepsCommand(only?.length ? steps.filter((step) => only.includes(step.name)) : steps) }
}

/** The steps of a run that the recipe now names differently or not at all. */
function changedSteps(ran: readonly CheckStep[], current: readonly CheckStep[] | undefined): string[] {
  return ran.filter((step) => current?.find((entry) => entry.name === step.name)?.command !== step.command).map((step) => step.name)
}

/** What a run ran, for a person: its command, or its steps with theirs. */
function describeRun(command: string): string {
  const steps = stepsOf(command)
  return steps ? `the steps ${steps.map((step) => `${step.name} (${step.command})`).join(", ")}` : command
}

function stepWords(state: StepState, now: number, afterFailure = false): string {
  switch (state.kind) {
    case "waiting":
      return "waiting for the steps before it"
    case "running":
      return `running, ${elapsed(now - state.startedAt)} in`
    case "passed":
      return `passed in ${elapsed(state.at - state.startedAt)}`
    case "failed":
      return `failed (exit ${state.code}) in ${elapsed(state.at - state.startedAt)}`
    case "stopped":
      return "stopped before it finished"
    case "skipped":
      return afterFailure ? "didn't run, since a step before it failed" : "didn't run"
    default:
      return "not run yet"
  }
}

/** A check of steps as a whole: running while its run is, passed once every step's last result passed. */
function stepsState(results: readonly StepResult[], status: RunStatus | undefined): AppCheckView["state"] {
  if (status && isUp(status)) return "running"
  if (results.every((entry) => entry.state.kind === "passed")) return "passed"
  if (results.some((entry) => entry.state.kind === "failed")) return "failed"
  return "never"
}

function stepView({ step, state }: StepResult): AppCheckStepView {
  const view: AppCheckStepView = { name: step.name, command: step.command, state: "never" }
  if (state.kind === "waiting" || state.kind === "running") view.state = state.kind
  if (state.kind === "passed" || state.kind === "failed") {
    view.state = state.kind
    view.ms = state.at - state.startedAt
    view.at = state.at
  }
  return view
}

/** A run's steps in one line, as "typecheck passed in 38 s; lint failed (exit 1) in 12 s". */
function resultsLine(results: readonly StepResult[], now: number): string {
  const failed = results.some((entry) => entry.state.kind === "failed")
  return results.map(({ step, state }) => `${step.name} ${stepWords(state, now, failed)}`).join("; ")
}

/** Every field of a recipe by its path, such as `checks.quick` or `prepare[0].link`, written as JSON. */
function recipeFields(recipe: Recipe): Map<string, string> {
  const found = new Map<string, string>()
  const put = (path: string, value: string | boolean | readonly string[] | undefined) => {
    if (value !== undefined) found.set(path, JSON.stringify(value))
  }
  /** A process, or a place's patch of one: the same fields either way. */
  const putProcess = (path: string, spec: Partial<RecipeProcess>) => {
    const { command, cwd, port, values: own, ready, platform, ...unlistedProcess } = spec
    const noneInProcess: Record<string, never> = unlistedProcess
    void noneInProcess
    put(`${path}.command`, command)
    put(`${path}.cwd`, cwd)
    put(`${path}.port`, port)
    put(`${path}.ready`, ready)
    put(`${path}.platform`, platform)
    for (const [key, value] of Object.entries(own ?? {})) put(`${path}.values.${key}`, value)
  }
  // A field added to the recipe fails to compile here until it's listed below.
  const { $schema, values, processes, targets, checks, exclusiveChecks, prepare, refresh, carry, leave, oneAtATime, verify, cleanup, secretNames, places, ...unlisted } = recipe
  const none: Record<string, never> = unlisted
  void none
  put("$schema", $schema)
  for (const [name, value] of Object.entries(values)) put(`values.${name}`, value)
  for (const [name, spec] of Object.entries(processes)) {
    putProcess(`processes.${name}`, spec)
  }
  for (const place of ["local", "cloud"] as const) {
    const { values: placeValues, processes: patches, ...unlistedPlace } = places?.[place] ?? {}
    const noneInPlace: Record<string, never> = unlistedPlace
    void noneInPlace
    for (const [name, value] of Object.entries(placeValues ?? {})) put(`places.${place}.values.${name}`, value)
    for (const [name, patch] of Object.entries(patches ?? {})) putProcess(`places.${place}.processes.${name}`, patch)
  }
  put("secretNames", secretNames)
  put("exclusiveChecks", exclusiveChecks)
  const putCheck = (path: string, given: RecipeCheck | undefined) => {
    if (!Array.isArray(given)) return put(path, given)
    put(path, given.map((step) => step.name))
    for (const { name, command, parallel, ...unlistedStep } of given) {
      const noneInStep: Record<string, never> = unlistedStep
      void noneInStep
      put(`${path}.${name}.command`, command)
      put(`${path}.${name}.parallel`, parallel)
    }
  }
  const putVerify = (path: string, given: RecipeVerify | undefined) => {
    if (given && "run" in given) putCheck(`${path}.run`, given.run)
    if (given && "check" in given) put(`${path}.check`, given.check)
  }
  for (const [name, target] of Object.entries(targets ?? {})) {
    const { processes: runs, full, verify: own, ...unlistedTarget } = target
    const noneInTarget: Record<string, never> = unlistedTarget
    void noneInTarget
    put(`targets.${name}.processes`, runs)
    putCheck(`targets.${name}.full`, full)
    putVerify(`targets.${name}.verify`, own)
  }
  putCheck("checks.quick", checks.quick)
  putCheck("checks.full", checks.full)
  prepare.forEach(({ command, inputs, outputs, link, phase, ...unlistedStep }, index) => {
    const noneInStep: Record<string, never> = unlistedStep
    void noneInStep
    put(`setup[${index}].command`, command)
    put(`setup[${index}].inputs`, inputs)
    put(`setup[${index}].outputs`, outputs)
    put(`setup[${index}].link`, link)
    put(`setup[${index}].phase`, phase)
  })
  for (const { name, command, timeoutSeconds, ...unlistedStep } of refresh ?? []) {
    const noneInStep: Record<string, never> = unlistedStep
    void noneInStep
    put(`refresh.${name}.command`, command)
    put(`refresh.${name}.timeoutSeconds`, timeoutSeconds === undefined ? undefined : String(timeoutSeconds))
  }
  for (const entry of carry ?? []) put(`carry[${JSON.stringify(entry.path)}]`, entry.link ? "linked" : "copied")
  put("leave", leave)
  put("oneAtATime", oneAtATime)
  putVerify("verify", verify)
  put("cleanup", cleanup)
  return found
}

/** Every field that differs between two recipes, as "checks.quick: was …, now …". */
function recipeChanges(before: Recipe, after: Recipe): string[] {
  const old = recipeFields(before)
  const now = recipeFields(after)
  return [...new Set([...old.keys(), ...now.keys()])].flatMap((path) => {
    const was = old.get(path)
    const is = now.get(path)
    if (was === is) return []
    if (was === undefined) return [`${path}: added, ${is}`]
    if (is === undefined) return [`${path}: removed, was ${was}`]
    return [`${path}: was ${was}, now ${is}`]
  })
}

/** Every verification a recipe asks for before a version is published: its own, then each target's. */
function recipeVerifications(recipe: Recipe): Verification[] {
  return [
    ...(recipe.verify ? [{ label: "verify", run: "verify", verify: recipe.verify }] : []),
    ...Object.entries(recipe.targets ?? {}).flatMap(([name, target]) => target.verify ? [{ label: `verify ${name}`, run: `verify-${name}`, target: name, verify: target.verify }] : []),
  ]
}

async function runOutput(processes: ThreadProcesses, app: AppKey, key: string): Promise<string> {
  const run = await processes.output(app, key).catch(() => undefined)
  return run ? presentOutput(run.text, run.log) : "(its output couldn't be read)"
}

async function failureTail(processes: ThreadProcesses, app: AppKey, status: RunStatus | undefined): Promise<string> {
  if (status?.state.kind === "starting") {
    const said = status.readyFailure?.output.trim()
    return said ? `\n\nIts ready command's latest try printed:\n${said}` : ""
  }
  if (!status || status.state.kind === "running") return ""
  if (status.state.kind === "exited" && status.state.code === 0) return ""
  return `\n\n${await runOutput(processes, app, runKey(status.kind, status.name))}`
}

async function reply(work: () => Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await work() }] }
  } catch (error) {
    return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] }
  }
}

/** Read in order. A revoked grant must also prevent returning the earlier results. */
async function readSections(conversationId: () => string, sections: { label: string; read: (id: string) => Promise<string> }[]) {
  const results: string[] = []
  for (const { label, read } of sections) {
    const id = conversationId()
    try {
      results.push(`${label}\n${await read(id)}`)
    } catch (error) {
      conversationId()
      results.push(`${label} failed. Stopped here. ${error instanceof Error ? error.message : String(error)}`)
      throw new Error(results.join("\n\n"), { cause: error })
    }
  }
  conversationId()
  return results.join("\n\n")
}

/**
 * The app, recipe and port tools on a conversation's `mako` server. They act
 * on the calling conversation's Thread only: its processes, its ports, its
 * checks. Each description says when to call it, since that's all an agent
 * reads before choosing a tool.
 */
export function registerEnvironmentTools(server: McpServer, tools: EnvironmentTools, conversationId: () => string): void {
  const processNames = toolListInput(z.array(z.string().min(1).max(32)).max(20)).optional()
  const names = z.object({
    processes: processNames.describe("The recipe's process names, all of them when left out, or a server's from app_status's leftRunning."),
  }).strict()
  const aimed = z.object({
    processes: processNames.describe("The recipe's process names; when left out, the target's, or the first target's, or all of them if the recipe has no targets."),
    target: z.string().min(1).max(32).optional().describe("One of the recipe's targets, such as web or desktop, to run the processes it needs."),
  }).strict()
  server.registerTool(
    "app_status",
    {
      description:
        "Call first to run, check or diagnose the app. Shows address, ports, data folder, recipe version, processes, values, exits and latest checks. Set recipe to true before editing. Use probe for conflicts. With recipe or versions, status runs before probe.",
      inputSchema: z.object({
        versions: z.boolean().optional().describe("Also list the recipe's recent versions."),
        recipe: z.boolean().optional().describe("Also show the whole recipe, before changing it."),
        probe: z.boolean().optional().describe("Probe ports, services, owners, remote hosts, file writes, leftovers and app state changes."),
      }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ versions = false, recipe = false, probe }) => reply(() => {
      const status = (id: string) => tools.status(id, { versions, recipe })
      if (!probe) return status(conversationId())
      if (!versions && !recipe) return tools.probe(conversationId())
      return readSections(conversationId, [
        { label: "Status", read: status },
        { label: "Subsequent probe", read: (id) => tools.probe(id) },
      ])
    })
  )
  server.registerTool(
    "app_start",
    {
      description:
        "Run this Thread's app through its recipe on its ports. Processes survive your turn and Mako restarts. Reports readiness after up to 25 seconds per process, failure logs and port conflicts. Low memory can queue startup. Set restart to true after startup, configuration or dependency changes.",
      inputSchema: aimed.extend({
        restart: z.boolean().optional().describe("Stop the processes first, then start them again."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ processes, target, restart }) => reply(() => restart === true ? tools.restart(conversationId(), processes, target) : tools.start(conversationId(), processes, target))
  )
  server.registerTool(
    "app_stop",
    {
      description: "Stop only this Thread's app processes. Reports any still running after 20 seconds.",
      inputSchema: names,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ processes }) => reply(() => tools.stop(conversationId(), processes))
  )
  server.registerTool(
    "app_logs",
    {
      description: "Read stdout and stderr for one process or check. Only a check takes step. Long replies link retained logs when available.",
      inputSchema: z.object({
        process: z.string().min(1).max(32).optional(),
        check: z.enum(["quick", "full"]).optional(),
        step: z.string().min(1).max(32).optional().describe("One of the check's named steps, such as lint."),
        lines: z.number().int().min(1).max(1_000).default(100),
        jsonl: z.boolean().optional().describe("For large replies, return a local scratch file of {line,text} rows to search. Only the requested log tail."),
      }).strict()
        .refine((input) => (input.process === undefined) !== (input.check === undefined), "Name a process or a check, not both")
        .refine((input) => input.step === undefined || input.check !== undefined, "A step belongs to a check: name the check too"),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ process, check, step, lines }) => reply(() => tools.logs(conversationId(), process === undefined ? (step === undefined ? { check: check! } : { check: check!, step }) : { process }, lines))
  )
  server.registerTool(
    "app_own_packages",
    {
      description:
        "Call before changing dependencies when app_status or instructions say installs link to main. Makes a private copy so installs cannot change main.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => reply(() => tools.ownPackages(conversationId()))
  )
  server.registerTool(
    "app_check",
    {
      description:
        "Run a recipe check. Tier quick needs no app. Tier full starts it. If still running, call wait with a description and on [{check: \"quick\"}] or [{check: \"full\"}], including the same target if set. End your turn once armed. Repeat app_check after wake for results. Run long one-off suites in your shell.",
      inputSchema: z.object({
        tier: z.enum(["quick", "full"]),
        target: z.string().min(1).max(32).optional().describe("For a recipe with targets: whose full check, and whose processes it starts; the first target's when left out."),
        steps: z.array(z.string().min(1).max(32)).min(1).max(20).optional().describe("For a check of named steps: run only these, such as [\"lint\"] after fixing what lint found. Every step when left out."),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ tier, target, steps }) => reply(() => tools.check(conversationId(), tier, target, steps))
  )
  server.registerTool(
    "recipe_save",
    {
      description:
        "Save a draft for this Thread in the same turn as any change of yours that alters how the project installs, starts or is checked. Pass either the whole recipe (app_status with recipe true) or a prior version number (versions true). Test with app_start restart and app_check before recipe_publish. Before setting up or repairing a recipe, read guide: index first, then a section; it saves nothing.",
      inputSchema: z.object({
        recipe: z.record(z.string(), z.unknown()).optional().describe("The whole recipe: values, processes, checks, setup, and refresh, targets, verify, carry, cleanup and oneAtATime when it needs them."),
        version: z.number().int().positive().optional().describe("Instead of recipe: an earlier version's number, to save its recipe as a new draft."),
        reason: z.string().trim().min(1).max(REASON_MAX).optional().describe("Why, in a line, for the project's version history, such as \"Run the API on its own port\", or for a version, why go back to it. Required to save."),
        guide: z.enum(GUIDE_READS).optional().describe("Instead of saving: how to set up a recipe, its index or one section, and its fields."),
      }).strict()
        .refine((input) => input.guide !== undefined || (input.recipe === undefined) !== (input.version === undefined), "Pass a recipe or a version number, not both")
        .refine((input) => input.guide === undefined || (input.recipe === undefined && input.version === undefined && input.reason === undefined), "guide reads the guide and saves nothing: leave recipe, version and reason out")
        .refine((input) => input.guide !== undefined || input.reason !== undefined, "Say why in reason: it goes in the project's version history"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ recipe, version, reason, guide }) => reply(async () => {
      if (guide !== undefined) return tools.guide(conversationId(), guide === "index" ? undefined : guide)
      if (reason === undefined) throw new Error("Say why in reason: it goes in the project's version history")
      if (version !== undefined) return tools.restore(conversationId(), version, reason)
      const parsed = RecipeSchema.safeParse(recipe)
      if (!parsed.success) throw new Error(`Not saved: ${recipeIssues(parsed.error)}`)
      const saving = withLinkDefault(parsed.data)
      const defaulted = saving.prepare.filter((step, index) => step.link && parsed.data.prepare[index]!.link === undefined).map((step) => step.command)
      return [
        await tools.save(conversationId(), saving, reason),
        recipe && "secrets" in recipe ? "secrets is now part of carry: its files are under carry, copied like any other. Write them in carry from now on." : undefined,
        defaulted.length ? `${defaulted.join(", ")} didn't say whether to link ${defaulted.length === 1 ? "its" : "their"} outputs, so ${defaulted.length === 1 ? "it links them" : "they link them"}, Mako's default, and the saved version says "link": true.` : undefined,
      ].filter(Boolean).join("\n")
    })
  )
  server.registerTool(
    "recipe_approve",
    {
      description:
        "Call when app_status says the recipe waits for approval and this Thread is on full access, after reading its commands: approves it as written. Below full access only the person approves it.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => reply(() => tools.approve(conversationId()))
  )
  server.registerTool(
    "recipe_publish",
    {
      description:
        "Publish a working draft project-wide. Stops this app, installs, starts and verifies it. Failures leave a draft with diagnostics. For verify.check, perform the requested checks and call again with checked. Call again to finish a running proof. Without a draft, only verifies the published recipe.",
      inputSchema: z.object({
        checked: z.array(z.object({
          target: z.string().min(1).max(32).optional().describe("The target the check is for; left out for the recipe's own verify."),
          passed: z.boolean(),
          how: z.string().trim().min(1).max(2_000).describe("What you did and saw, in a sentence or two, such as \"Opened the URL through computer control, signed in as the seeded user, the inbox listed 3 threads\"."),
        }).strict()).max(20).optional().describe("Only after recipe_publish said what to check: how each check went."),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ checked }) => reply(() => tools.publish(conversationId(), checked?.map((check) => {
      return check.target === undefined
        ? { passed: check.passed, how: check.how }
        : { passed: check.passed, how: check.how, target: check.target }
    })))
  )
  const portNumber = z.number().int().min(1).max(65_535)
  server.registerTool(
    "port_holder",
    {
      description: localWords("Who holds these ports on this Mac? Pass one or a list of up to 10. Check before assuming it's free or stopping anything. Identifies other Threads and outside processes."),
      inputSchema: z.object({ port: z.union([portNumber, z.array(portNumber).min(1).max(10)]) }).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ port }) => reply(() => !Array.isArray(port) ? tools.port(conversationId(), port) :
      readSections(conversationId, port.map((number) => ({ label: `Port ${number}`, read: (id) => tools.port(id, number) }))))
  )
}

/** The apps waiting in line for memory, which says when one joins or leaves: the marks show them waiting. */
class LineOfApps extends Map<AppKey, InLine> {
  private readonly moved: () => void

  constructor(moved: () => void) {
    super()
    this.moved = moved
  }

  override set(app: AppKey, entry: InLine): this {
    const joined = !this.has(app)
    super.set(app, entry)
    if (joined) this.moved()
    return this
  }

  override delete(app: AppKey): boolean {
    const left = super.delete(app)
    if (left) this.moved()
    return left
  }
}
