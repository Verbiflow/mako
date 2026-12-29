import type { Git } from "@mako/git"
import { createHash, randomUUID } from "node:crypto"
import { mkdir, stat } from "node:fs/promises"
import { connect } from "node:net"
import { basename, join } from "node:path"
import { hostWarn } from "../base/host-log.js"
import { within } from "../base/path-style.js"
import { SESSION_PROOF_VARIABLE } from "../contracts/agent-tools.js"
import { SESSION_VARIABLE, ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { worktreeCheckout, worktreeSlug } from "../contracts/thread-worktrees.js"
import {
  AppKeySchema,
  THREAD_HOST_SUFFIX,
  THREAD_PORT_COUNT,
  THREAD_PORT_FIRST,
  THREAD_PORT_LAST,
  type AppKey,
  type ThreadEnvironment,
  type ThreadEnvironmentValues,
  type ThreadRecipeProcess,
} from "../contracts/thread-environments.js"
import type { ThreadStore } from "../threads/index.js"
import { checkoutOf, processPort, projectKey, projectRoot, readRecipe, recipeValues, type RecipeApprovalCheck } from "./thread-recipe.js"
import { linkedCarry, linkedEntries, missingEntries, missingText } from "./worktree-carry.js"
import type { Recipe, RecipeAccounts, RecipeWhere } from "./thread-recipe.js"
import { localWords } from "@mako/protocol/computer-words"

// `MAKO_COMMIT_ATTRIBUTION` is an older Mako's, cleared so a Mako started from one of its Threads doesn't carry it.
const VARIABLES = ["MAKO_SESSION_ID", "MAKO_SESSION_PROOF", "MAKO_THREAD_ID", "MAKO_THREAD_HOST", "MAKO_THREAD_PORT", "MAKO_THREAD_PORTS", "MAKO_THREAD_URL", "MAKO_THREAD_DATA_DIR", "MAKO_APP_DATA_DIR", "MAKO_THREAD_SCRATCH_DIR", "MAKO_BUILD_CACHE_DIR", "MAKO_THREAD_VALUES", "MAKO_THREAD_VARIABLES", "MAKO_COMMIT_ATTRIBUTION"] as const
/** Where Cargo builds in a project's shared cache (`ThreadEnvironment.buildCacheDir`). */
const CARGO_TARGET = "cargo-target"
/** Lists the recipe's names Mako set, so a Mako started inside a Thread can clear them. */
const RECIPE_NAMES = "MAKO_THREAD_VALUES"
/** Lists the names of the person's variables Mako set (`ThreadEnvironment.variables`), for the same. */
const VARIABLE_NAMES = "MAKO_THREAD_VARIABLES"
/** A Thread unused this long gives its ports to a new one when every block is held. */
const RECLAIM_AFTER_MS = 7 * 24 * 60 * 60 * 1000
const CLAIM_ATTEMPTS = 3
const PROBE_TIMEOUT_MS = 250
const HOST_LABEL_LENGTH = 40
/** Each turn's note reads the main checkout's ignored files at most this often per checkout. */
const MISSING_FRESH_MS = 30_000

/**
 * Sets a Thread's values on an agent process's environment, and clears ones
 * inherited from a Mako that was itself started from a Thread.
 */
export function applyThreadEnvironment(env: NodeJS.ProcessEnv, environment?: ThreadEnvironment): void {
  for (const name of [...(env[RECIPE_NAMES]?.split(",") ?? []), ...(env[VARIABLE_NAMES]?.split(",") ?? [])]) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) delete env[name]
  // A target an outer Mako set lies in its build cache; one the person set anywhere else stays.
  if (env.MAKO_BUILD_CACHE_DIR && env.CARGO_TARGET_DIR && within(env.MAKO_BUILD_CACHE_DIR, env.CARGO_TARGET_DIR)) delete env.CARGO_TARGET_DIR
  for (const name of VARIABLES) delete env[name]
  if (!environment) return
  if (environment.thread) env.MAKO_THREAD_ID = environment.thread
  env.MAKO_THREAD_HOST = environment.host
  env.MAKO_THREAD_PORT = String(environment.port)
  env.MAKO_THREAD_PORTS = String(environment.ports)
  env.MAKO_THREAD_URL = threadUrl(environment)
  env.MAKO_APP_DATA_DIR = environment.dataDir
  env.MAKO_THREAD_DATA_DIR = environment.threadDataDir ?? environment.dataDir
  if (environment.scratchDir) env.MAKO_THREAD_SCRATCH_DIR = environment.scratchDir
  if (environment.buildCacheDir) {
    env.MAKO_BUILD_CACHE_DIR = environment.buildCacheDir
    // Every checkout of the project builds into one Cargo target, so a new worktree's build reuses what the others
    // built. Cargo locks a target while it builds, so two Threads' builds of one project take turns, and on Windows a
    // program one Thread runs from the target keeps the next build from replacing it until it exits. One incremental
    // build waiting its turn still beats a cold build per Fin, on disk always and usually on time. Set before the
    // person's variables and the recipe's values, which win; a target the person already has is theirs.
    env.CARGO_TARGET_DIR ||= join(environment.buildCacheDir, CARGO_TARGET)
  }
  if (environment.commits) applyCommitHooks(env, environment.commits)
  // The person's variables for a Thread of a project they turned on here, held in memory only; the recipe's own values,
  // such as a Thread's port, are set after them and win a name they share.
  const variables = Object.entries(environment.variables ?? {})
  for (const [name, value] of variables) env[name] = value
  if (variables.length) env[VARIABLE_NAMES] = variables.map(([name]) => name).join(",")
  const values = Object.entries(environment.values ?? {})
  for (const [name, value] of values) env[name] = value
  if (values.length) env[RECIPE_NAMES] = values.map(([name]) => name).join(",")
  // Who the agent is, set last: nothing the person or a recipe sets can name another Session or carry its proof.
  if (environment.session) env[SESSION_VARIABLE] = environment.session
  if (environment.session && environment.sessionProof) env[SESSION_PROOF_VARIABLE] = environment.sessionProof
}

/**
 * Git in the agent's processes runs Mako's hooks (`commit-attribution.ts`), told as one more command-line setting
 * after any the environment already has, as `git -c` would be; the hooks run the repository's own first. An
 * environment variable, unlike a folder on `PATH`, outlasts a login shell's profile.
 */
function applyCommitHooks(env: NodeJS.ProcessEnv, commits: NonNullable<ThreadEnvironment["commits"]>): void {
  const count = /^\d+$/.test(env.GIT_CONFIG_COUNT ?? "") ? Number(env.GIT_CONFIG_COUNT) : 0
  for (let index = 0; index < count; index++)
    if (env[`GIT_CONFIG_KEY_${index}`] === "core.hooksPath" && env[`GIT_CONFIG_VALUE_${index}`] === commits.hooks) return
  env[`GIT_CONFIG_KEY_${count}`] = "core.hooksPath"
  env[`GIT_CONFIG_VALUE_${count}`] = commits.hooks
  env.GIT_CONFIG_COUNT = String(count + 1)
}

/**
 * The note's first line on a cloud machine, for every harness: where the agent runs, what of the person's computer
 * isn't there, and how it gets what it lacks. A Thread moved from a computer keeps that computer's path for its
 * folder, so without this an agent takes the machine for the computer and looks for its files and sign-ins.
 */
export const CLOUD_MACHINE_INSTRUCTIONS = [
  "You run in Mako's cloud, not on the person's computer: a Linux machine of this Thread's own (Debian, user node, home /home/node), which pauses when the Thread is idle.",
  "This Thread's folder is a clone of its GitHub repository. A Thread moved from a computer keeps that computer's path for it, but nothing else of that computer is here: none of the person's other folders, and none of its sign-ins, keychain, VPN or local services.",
  "Git and gh reach GitHub through Mako's GitHub App, for this Thread's repository. Commits made here name who the person chose in Settings › Projects & Git, themselves or Mako's bot with them as co-author, as Mako set Git's identity before you started: never set user.name, user.email, --author or GIT_AUTHOR_*, and never copy an identity from another commit. A push of commits naming anyone else is refused. Node with npm, Git, gh, curl and Chromium are installed; anything else the project needs goes in the recipe's prepare, so every Thread has it.",
  "The project's carried files (an .env, a local settings file) are placed in this checkout from Mako's Settings › Projects & Git › this project › In Mako Cloud. The person's computers are reachable from here while they're online: control.devices() on mako-computer lists them, and control.device(name) runs commands, moves files and folders, forwards its local, LAN or VPN services and drives its signed-in browser; below full access, the person there allows each call that acts, so give your reason. For access neither has, a computer that's offline, or one that refuses, say exactly what you need and ask the person: to add the file there, to push it to the repository, or to bring the Thread back to their computer for that step. Never ask for a secret's value in the conversation.",
].join(" ")

/**
 * One line for the note sent with each prompt; it names only what the process was started with. Values only: how to
 * use them (worktree_move, app_*, the recipe) is the primer's (`contracts/primer.ts`), said once.
 */
export function threadEnvironmentInstructions(environment: ThreadEnvironment, place: "local" | "cloud" = "local"): string {
  const last = environment.port + environment.ports - 1
  const sharing = place === "cloud"
    ? "This machine is this Thread's alone, but its agents share it: never stop a process you didn't start."
    : "Other Threads' agents share this machine: never stop a process you didn't start, and if the project needs a fixed port that is taken, say so instead."
  const values = `This Thread's own values, already in your shell's environment: ports ${environment.port}-${last} (MAKO_THREAD_PORT, MAKO_THREAD_PORTS), host ${environment.host} (${threadUrl(environment)} is MAKO_THREAD_URL; the name keeps this Thread's cookies apart), and a private data folder (MAKO_THREAD_DATA_DIR). Run anything you start for this Thread on those ports. ${sharing}`
  // Before this, agents were told clones and builds go in the data folder, and nothing removed it: 175 GB on one Mac.
  // Then each Fin copied the repository into its scratch and built it there from nothing: 577 GiB on one Windows PC.
  // A second copy made as Mako makes its own (`application/upstream-copy.ts`): `--shared`, borrowing the objects.
  const copies = "If you truly need a second copy of the repository, `git clone --shared` it from the main checkout, so its objects aren't copied."
  const builds = environment.buildCacheDir
    ? `Build in your checkout, never in a copy of it: ${environment.buildCacheDir} (MAKO_BUILD_CACHE_DIR) holds build caches every Thread of this project shares, and Cargo builds into it (CARGO_TARGET_DIR) unless the person or the recipe set a target; another Thread's build of this project can hold its lock for a while, so wait for it. ${copies}`
    : environment.scratchDir ? `Build in your checkout, never in a copy of it. ${copies}` : undefined
  const scratch = environment.scratchDir ? `Packaged apps, test homes, benchmark worlds and generated outputs go in ${environment.scratchDir} (MAKO_THREAD_SCRATCH_DIR), never in the checkout or the data folder. Remove your own temporary files when finished. Automatic cleanup depends on retention settings. A .keep file in the scratch root protects it.` : undefined
  const data = environment.threadDataDir ? "MAKO_THREAD_DATA_DIR is for small evidence someone reads afterwards (screenshots, reports, proofs), never a copy of the checkout or a build. A Fin’s goes after it finishes and every ancestor closes or is archived, once that cleanup is enabled; a .keep file retains it. Shared app state stays in MAKO_APP_DATA_DIR and recipe {data}; it is not retired with the Thread." : undefined
  return [values, data, builds, scratch, missingInstructions(environment), recipeInstructions(environment)].filter(Boolean).join(" ")
}

function missingInstructions(environment: ThreadEnvironment): string | undefined {
  const missing = environment.missing && missingText(environment.missing)
  if (!missing) return undefined
  const fix = environment.recipe?.kind === "ready"
    ? "add each to the recipe's carry, prepare or leave (recipe_save guide), then recipe_save and recipe_publish"
    : "set up the project's recipe: recipe_save with guide says how"
  return `This worktree has only what Git checks out and what the recipe brings, so it lacks ${missing}, which the main checkout (${environment.missing!.main}) has. If your work needs one, call worktree_bring with it: Mako brings it without anyone reading it. Never copy one yourself. So every new worktree gets them, ${fix}.`
}

function recipeInstructions(environment: ThreadEnvironment): string | undefined {
  const recipe = environment.recipe
  if (!recipe) return undefined
  if (recipe.kind === "none" && recipe.unapproved) return `The project's recipe (committed in .mako/recipe.json, or a draft saved below full access) waits for the person's approval, so none of it runs yet: its values aren't in your shell and app_start can't start it. app_status shows its commands; don't set up another recipe in its place.`
  // No recipe yet: the primer's app line names recipe_save's guide (`PrimerThread.noRecipe`).
  if (recipe.kind === "none") return undefined
  if (recipe.kind === "invalid") return `The project's recipe is broken, so its values aren't set and its processes can't start: ${recipe.message}. Tell the user; recipe_save with guide says how to repair it.`
  const names = Object.entries(environment.values ?? {}).map(([name, value]) => `${name}=${value}`)
  const processes = recipe.processes.map((entry) => entry.port === undefined ? entry.name : `${entry.name} on ${entry.port}`)
  return [
    names.length ? `The project's recipe also sets ${names.join(", ")} in your shell.` : undefined,
    processes.length ? `Its processes, for app_start: ${processes.join(", ")}.` : undefined,
    recipe.checks.length ? `Its checks, for app_check: ${recipe.checks.join(", ")}.` : undefined,
    recipe.linked?.length ? `This checkout's ${recipe.linked.join(", ")} link each entry to an install shared with other checkouts, the one its own lockfile names, so it needed no install. An install here would write through the links into theirs: before you install, add, remove or upgrade any dependency, call app_own_packages, which gives this checkout its own copy in a few seconds, then install as usual. When its lockfile changes (a merge, a pull), the next app_start or app_check links the install that matches.` : undefined,
    recipe.shared?.length ? `This checkout's ${recipe.shared.join(", ")} ${recipe.shared.length === 1 ? "is" : "are"} linked to the main checkout's, so a write there changes it for every Thread. To change ${recipe.shared.length === 1 ? "it" : "one"} in this Thread only, first call worktree_bring with it and no link, which makes it this checkout's own.` : undefined,
  ].filter(Boolean).join(" ")
}

function threadUrl(environment: ThreadEnvironment): string {
  return `http://${environment.host}:${environment.port}`
}

interface ThreadEnvironmentDependencies {
  git: Git
  store: ThreadStore
  /** Existing app data namespace, keyed by AppKey; never migrated or adopted for Thread retirement. */
  dataRoot: string
  /** Where Mako keeps projects' recipes, one file per repository. */
  recipesRoot?: string
  /**
   * Where each project's shared build cache goes, one folder per repository (`ThreadEnvironment.buildCacheDir`). A
   * visible folder of its own, so Maintenance measures it; Cargo never removes what it built there.
   */
  buildCacheRoot?: string
  /** Which volume a folder is on; the build cache is only used on the checkout's own. */
  volume?: (path: string) => Promise<number>
  /** Where recipes run here: this computer or a cloud machine (`recipeIn`). */
  where?: RecipeWhere
  /** The account's authority for projects it keeps the recipes of. */
  recipes?: RecipeAccounts
  /** The person's approvals of committed recipes; without them (a test) a committed recipe runs as written. */
  approvals?: RecipeApprovalCheck
  /** Whether anything accepts connections on a local port. */
  listening?: (port: number) => Promise<boolean>
  now?: () => number
  scratch?: (thread: ThreadId) => Promise<string>
  /** Separate registered agent artifacts; app state remains at dataRoot/<AppKey>. */
  threadData?: { path(thread: ThreadId): string; ensure(thread: ThreadId): Promise<string> }
  /**
   * The person's variables for a Thread in `checkout` when its project is turned on here, from this host's memory or
   * taken from the account: what the Thread's processes then get (`ThreadEnvironment.variables`). Never throws.
   */
  variables?: (checkout: string, thread: ThreadId) => Promise<Record<string, string>>
}

/**
 * Hands each Thread the values that keep its folder's running app apart
 * from other folders' on this device, and keeps them for the folder's life.
 */
export class ThreadEnvironments {
  private readonly launched = new Map<string, ThreadEnvironment>()
  private readonly lacking = new Map<string, { at: number; missing: ThreadEnvironment["missing"] }>()
  private readonly dependencies: ThreadEnvironmentDependencies
  private readonly git: Git
  private readonly listening: (port: number) => Promise<boolean>
  private readonly now: () => number

  constructor(dependencies: ThreadEnvironmentDependencies) {
    this.dependencies = dependencies
    this.git = dependencies.git
    this.listening = dependencies.listening ?? portListening
    this.now = dependencies.now ?? Date.now
  }

  /**
   * The values a conversation's agent process starts with, with the names
   * the recipe in `cwd`'s checkout gives them. `title` names the host of a
   * Thread that has no title yet.
   */
  async forLaunch(conversationId: string, title?: string, cwd?: string): Promise<ThreadEnvironment | undefined> {
    const environment = await this.resolve(conversationId, title, cwd, true)
    if (environment?.thread && this.dependencies.threadData) {
      environment.threadDataDir = this.dependencies.threadData.path(environment.thread)
      try { await this.dependencies.threadData.ensure(environment.thread) }
      catch {
        // Never fall back to shared app state or adopt an incomplete generation for retirement.
        hostWarn("threads", "Thread data registration failed; its path remains separate and is kept for review.", { thread: environment.thread })
      }
    }
    if (environment?.thread && this.dependencies.scratch) {
      try { environment.scratchDir = await this.dependencies.scratch(environment.thread) }
      catch (error) {
        delete environment.scratchDir
        // Why, so a scratch folder that stays unregistered can be traced to its cause.
        hostWarn("threads", "Scratch preparation failed; launching without disposable scratch.", { thread: environment.thread, error: error instanceof Error ? error.message : String(error) })
      }
    }
    if (environment) this.launched.set(conversationId, environment)
    else this.launched.delete(conversationId)
    return environment
  }

  /** Other Threads may share this app. Its commands never inherit the caller's variable grant. */
  forConversation(conversationId: string, title?: string, cwd?: string): Promise<ThreadEnvironment | undefined> {
    return this.resolve(conversationId, title, cwd, false)
  }

  /** What the conversation's agent has in its own shell, for a command Mako runs on that agent's behalf (`WaitRuns`). */
  async forShell(conversationId: string, cwd: string): Promise<ThreadEnvironment | undefined> {
    const environment = await this.resolve(conversationId, undefined, cwd, true)
    if (environment?.thread && this.dependencies.threadData) environment.threadDataDir = this.dependencies.threadData.path(environment.thread)
    return environment
  }

  private async resolve(conversationId: string, title: string | undefined, cwd: string | undefined, agent: boolean): Promise<ThreadEnvironment | undefined> {
    const { store } = this.dependencies
    const placed = store.journalPlacement(conversationId)
    if (!placed) return undefined
    const checkout = cwd ? await checkoutOf(this.git, cwd) : undefined
    const owner = this.appFor(placed.thread, checkout)
    const values = store.useEnvironment(owner.app) ?? await this.claim(owner.app, owner.name ?? worktreeSlug(store.thread(placed.thread)?.title ?? title))
    const environment: ThreadEnvironment = {
      thread: placed.thread,
      app: values.app,
      host: values.host,
      port: values.port,
      ports: THREAD_PORT_COUNT,
      dataDir: this.dataDir(values.app),
    }
    const launched = this.launched.get(conversationId)
    if (launched?.thread === placed.thread && launched.scratchDir) environment.scratchDir = launched.scratchDir
    await mkdir(environment.dataDir, { recursive: true, mode: 0o700 })
    if (!checkout) return environment
    const buildCaches = this.dependencies.buildCacheRoot
    if (buildCaches && await this.sameVolume(buildCaches, checkout)) environment.buildCacheDir = join(buildCaches, await projectKey(this.git, checkout))
    if (agent) {
      const variables = await this.dependencies.variables?.(checkout, placed.thread)
      if (variables && Object.keys(variables).length) environment.variables = variables
    }
    let read: Awaited<ReturnType<typeof readRecipe>>
    try {
      read = await readRecipe(this.git, checkout, environment, this.dependencies.recipesRoot, this.dependencies.where, this.dependencies.recipes, this.dependencies.approvals)
    } catch (error) {
      return { ...environment, recipe: { kind: "invalid", message: `the recipe couldn't be read: ${error instanceof Error ? error.message : String(error)}` } }
    }
    const lacking = await this.missingIn(checkout, read.kind === "ready" ? read.recipe : undefined)
    if (lacking) environment.missing = lacking
    if (read.kind === "none") return { ...environment, recipe: read.unapproved ? { kind: "none", unapproved: true } : { kind: "none" } }
    if (read.kind === "invalid") return { ...environment, recipe: { kind: "invalid", message: read.message } }
    const [linked, shared] = await Promise.all([
      linkedEntries(this.git, checkout, read.recipe.prepare).catch((): string[] => []),
      linkedCarry(this.git, checkout, read.recipe).catch((): string[] => []),
    ])
    const result: ThreadEnvironment = {
      ...environment,
      values: recipeValues(read.recipe, environment),
      recipe: {
        kind: "ready",
        processes: Object.entries(read.recipe.processes).map(([name, spec]) => {
          const entry: ThreadRecipeProcess = { name }
          const port = processPort(spec, environment)
          if (port !== undefined) entry.port = port
          return entry
        }),
        checks: Object.keys(read.recipe.checks),
      },
    }
    if (result.recipe?.kind === "ready" && linked.length) result.recipe.linked = linked
    if (result.recipe?.kind === "ready" && shared.length) result.recipe.shared = shared
    return result
  }

  /**
   * Whether the build cache is on the checkout's volume. A checkout on another drive (D: beside ~/.mako on C:, an
   * external disk) builds in its own folder as before: a cache across drives would move every write there and fill the
   * drive Mako lives on instead.
   */
  private async sameVolume(root: string, checkout: string): Promise<boolean> {
    const volume = this.dependencies.volume ?? (async (path: string) => (await stat(path)).dev)
    try {
      await mkdir(root, { recursive: true })
      const [cache, here] = await Promise.all([volume(root), volume(checkout)])
      return cache === here
    } catch {
      return false
    }
  }

  /** What a Thread's worktree lacks of the main checkout's ignored files; nothing for a checkout that isn't one. */
  private async missingIn(checkout: string, recipe: Recipe | undefined): Promise<ThreadEnvironment["missing"]> {
    const worktree = this.dependencies.store.worktrees().find((candidate) => candidate.path === checkout || worktreeCheckout(candidate) === checkout)
    if (!worktree) return undefined
    const main = worktreeCheckout(worktree) === worktree.path ? worktree.repoRoot : worktree.project
    const key = `${checkout}\0${JSON.stringify(recipe?.leave ?? [])}`
    const cached = this.lacking.get(key)
    if (cached && this.now() - cached.at < MISSING_FRESH_MS) return cached.missing
    const found = await missingEntries(this.git, main, recipe, checkout).catch(() => ({ credentials: [], dependencies: [] }))
    const missing = found.credentials.length || found.dependencies.length ? { main, ...found } : undefined
    this.lacking.set(key, { at: this.now(), missing })
    return missing
  }

  /**
   * Whose app a checkout runs, resolved: its Worktree Thread's, or else the
   * folder's own, shared by every Thread in it. A Thread with no folder has
   * one of its own. `name` names its host.
   */
  appFor(thread: ThreadId | undefined, checkout: string | undefined): AppOwner {
    if (!checkout) {
      if (!thread) throw new Error("An app belongs to a folder or a Thread")
      return { app: AppKeySchema.parse(thread) }
    }
    const worktree = this.dependencies.store.worktrees().find((candidate) => candidate.path === checkout || worktreeCheckout(candidate) === checkout)
    if (worktree) return { app: AppKeySchema.parse(worktree.thread), name: basename(checkout) }
    return { app: folderApp(checkout), name: basename(checkout) }
  }

  /** What an app holds on this device, if it has claimed anything, without claiming or marking it used. */
  held(app: AppKey): ThreadEnvironment | undefined {
    const values = this.dependencies.store.environment(app)
    return values && { app, host: values.host, port: values.port, ports: THREAD_PORT_COUNT, dataDir: this.dataDir(app) }
  }

  /**
   * The app in the folder at `cwd`, for a person at the desk rather than an
   * agent: whose it is, and its values. Only `claim` gives an app that has
   * never run its ports; a look at the strip claims nothing.
   */
  async forFolder(cwd: string, claim: boolean): Promise<FolderApp> {
    const checkout = await checkoutOf(this.git, cwd)
    const owner = this.appFor(undefined, checkout)
    const root = await projectRoot(this.git, checkout)
    const found: FolderApp = { app: owner.app, checkout, project: basename(root), root }
    const values = claim
      ? this.dependencies.store.useEnvironment(owner.app) ?? await this.claim(owner.app, owner.name ?? basename(checkout))
      : this.dependencies.store.environment(owner.app)
    if (!values) return found
    found.environment = { app: owner.app, host: values.host, port: values.port, ports: THREAD_PORT_COUNT, dataDir: this.dataDir(owner.app) }
    if (ThreadIdSchema.safeParse(owner.app).success) found.environment.thread = ThreadIdSchema.parse(owner.app)
    if (claim) await mkdir(found.environment.dataDir, { recursive: true, mode: 0o700 })
    return found
  }

  /** Existing app state stays here; Thread artifact retirement never removes it. */
  dataDir(app: AppKey): string {
    return join(this.dependencies.dataRoot, AppKeySchema.parse(app))
  }

  /** File reads use the owner's data folder without claiming ports, creating folders or reading recipes. */
  async fileDataDir(owner: { cwd?: string; thread?: ThreadId; conversationId?: string }): Promise<string | string[] | undefined> {
    const launched = owner.conversationId ? this.launchedWith(owner.conversationId) : undefined
    if (launched) return launched.threadDataDir ? [launched.threadDataDir, launched.dataDir] : launched.dataDir
    const thread = owner.thread ?? (owner.conversationId ? this.dependencies.store.journalPlacement(owner.conversationId)?.thread : undefined)
    const checkout = owner.cwd ? await checkoutOf(this.git, owner.cwd) : undefined
    if (!thread && !checkout) return undefined
    const appData = this.dataDir(this.appFor(thread, checkout).app)
    return thread && this.dependencies.threadData ? [this.dependencies.threadData.path(thread), appData] : appData
  }

  /** Launches here establish possible consumers, never an exhaustive list of readers. */
  cacheUsers() {
    const users = new Map<string, Set<string>>()
    for (const { thread, buildCacheDir } of this.launched.values()) {
      if (!thread || !buildCacheDir) continue
      const name = basename(buildCacheDir)
      const group = users.get(name) ?? new Set<string>()
      group.add(thread)
      users.set(name, group)
    }
    return users
  }

  /** What the conversation's running agent process was started with. */
  launchedWith(conversationId: string): ThreadEnvironment | undefined {
    return this.launched.get(conversationId)
  }

  private async claim(app: AppKey, name: string): Promise<ThreadEnvironmentValues> {
    const { store } = this.dependencies
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
      const held = store.heldEnvironments()
      const host = this.chooseHost(app, name, new Set(held.map((values) => values.host)))
      const heldPorts = new Set(held.map((values) => values.port))
      let port: number | undefined
      for (let base = THREAD_PORT_FIRST; base + THREAD_PORT_COUNT - 1 <= THREAD_PORT_LAST && port === undefined; base += THREAD_PORT_COUNT)
        if (!heldPorts.has(base) && !(await this.blockBusy(base))) port = base
      let reclaim: AppKey | undefined
      if (port === undefined) {
        const cutoff = this.now() - RECLAIM_AFTER_MS
        for (const stale of held) {
          if (stale.usedAt >= cutoff) break
          if (await this.blockBusy(stale.port)) continue
          port = stale.port
          reclaim = stale.app
          break
        }
      }
      if (port === undefined)
        throw new Error(localWords("Every block of ports for Threads on this Mac is held by a Thread used in the last week"))
      const claimed = store.claimEnvironment({ app, host, port, reclaim })
      if (claimed) return claimed
    }
    throw new Error("Other Mako hosts kept taking the ports chosen for this Thread")
  }

  private chooseHost(app: AppKey, name: string, held: ReadonlySet<string>): string {
    const named = hostLabel(name)
    const label = named && named !== "thread" ? named : `t-${app.replace(/^folder-/, "").slice(0, 8)}`
    const candidates = Array.from({ length: 50 }, (_, index) => index === 0 ? label : `${label}-${index + 1}`)
    candidates.push(`${label}-${randomUUID().slice(0, 6)}`)
    const free = candidates.find((candidate) => !held.has(`${candidate}${THREAD_HOST_SUFFIX}`))
    if (!free) throw new Error(`Every hostname for this Thread is taken: ${label}${THREAD_HOST_SUFFIX}`)
    return `${free}${THREAD_HOST_SUFFIX}`
  }

  private async blockBusy(base: number): Promise<boolean> {
    const ports = Array.from({ length: THREAD_PORT_COUNT }, (_, index) => base + index)
    return (await Promise.all(ports.map((port) => this.listening(port)))).some(Boolean)
  }
}

/** A folder's app as the desk sees it: whose it is, which project, and its values once it has any. */
export interface FolderApp {
  app: AppKey
  checkout: string
  /** The project's name, and its main checkout. */
  project: string
  root: string
  environment?: ThreadEnvironment
}

/** Whose app a checkout runs, and the name its host is given. */
interface AppOwner {
  app: AppKey
  name?: string
}

/** The app of a folder no Worktree Thread owns, from its resolved path. */
export function folderApp(checkout: string): AppKey {
  return AppKeySchema.parse(`folder-${createHash("sha256").update(checkout).digest("hex").slice(0, 16)}`)
}

/** A DNS label: lowercase letters, digits and inner hyphens. */
function hostLabel(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, HOST_LABEL_LENGTH).replace(/^-+|-+$/g, "")
}

/** Something listening on either loopback address counts. Loopback refuses at once when nothing listens, so a probe with no answer counts as busy. */
export async function portListening(port: number): Promise<boolean> {
  const answers = await Promise.all(["127.0.0.1", "::1"].map((host) => new Promise<boolean>((resolve) => {
    const socket = connect({ host, port })
    const done = (listening: boolean) => {
      socket.destroy()
      resolve(listening)
    }
    socket.setTimeout(PROBE_TIMEOUT_MS, () => done(true))
    socket.once("connect", () => done(true))
    socket.once("error", () => done(false))
  })))
  return answers.some(Boolean)
}
