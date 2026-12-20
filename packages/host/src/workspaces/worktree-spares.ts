import { randomUUID } from "node:crypto"
import { present, presentOnly } from "../base/present.js"
import { appendFile, lstat, mkdir, open, readFile, readdir, readlink, rename, rm, stat, statfs, symlink, unlink, writeFile } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { AppKeySchema } from "../contracts/thread-environments.js"
import { PROJECT_CHECKOUT_FILE, projectCheckoutText } from "../contracts/thread-worktrees.js"
import { projectRepositories } from "../git/index.js"
import { folderApp } from "./thread-environment.js"
import { inputsDigest } from "./thread-recipe.js"
import { CARRYING, CARRYING_STALE_MS, carryOutputs, cloneTracked, isSpareCheckout, removeBelowAgents, SPARE_PREFIX, type CheckoutSetup } from "./worktree-carry.js"
import { PARALLEL_CHECKOUT, type Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { mapLimit } from "@mako/protocol/map-limit"

/**
 * Enough for two new Threads in a row without waiting; the one after that waits for a refill. A project whose starts
 * lately found none ready (a Thread starting its Fins together) keeps as many more as the most that did at once (`burst`).
 */
const SPARES_PER_PROJECT = 2
/** Every project's first two together. */
const MAX_SPARES = 6
/**
 * Every project's spares past its first two together: a project's bursts take no other project's first two, and the
 * pool's disk stays bounded.
 */
const MAX_EXTRA_SPARES = 4
/** Starts this close together are one burst. */
const BURST_WINDOW_MS = 10 * 60_000
/** A project nobody has started a worktree Thread in for a day gives its disk back. */
const IDLE_MS = 24 * 60 * 60_000
const MIN_FREE_BYTES = 10 * 1024 ** 3
/** A filling lock older than this belongs to a host that died mid-checkout. */
const FILL_LOCK_MS = 15 * 60_000
const LOCK_REASON = "Mako keeps this checkout ready for a new Thread"
/** While memory is short or a Thread installs or checks, a spare's install looks again this often, and gives up after an hour. */
const INSTALL_RETRY_MS = 15_000
const INSTALL_WAIT_MS = 60 * 60_000
const INSTALL_POLL_MS = 2_000
/** A claim, its move and an install starting or ending each take well under a second. */
const HOLD_WAIT_MS = 60_000

const SpareSchema = z.lazy(() => z.object({
  id: z.string().uuid(),
  repoRoot: z.string(),
  path: z.string(),
  /** The commit checked out; empty for a project folder's, whose `members` each name theirs. */
  base: z.string(),
  /** A project folder of several repositories: each one's worktree, at its place inside `path` as in the folder, and the commit there. */
  members: z.array(z.object({ repoRoot: z.string(), base: z.string() })).optional(),
  state: z.enum(["preparing", "ready"]),
  pid: z.number(),
  createdAt: z.number(),
  /** Install steps' outputs cloned in from the main checkout, with the digest of the inputs they fit. */
  outputs: z.array(z.object({ command: z.string(), inputs: z.array(z.string()), digest: z.string(), entries: z.array(z.string()) })).default([]),
  tookMs: z.number().optional(),
  /** The install steps it ran once ready, as its own app's prepare run: under way, or how that ended. */
  install: z.object({
    app: AppKeySchema,
    command: z.string(),
    /** What the steps read, so a claim at another commit knows whether a reset would change them under the run. */
    inputs: z.array(z.string()),
    state: z.enum(["running", "passed", "failed", "stopped"]),
    /** The host that records how it ends. */
    host: z.number(),
  }).optional(),
}))
export type Spare = z.infer<typeof SpareSchema>

/** The commit a start wants a repository's worktree at. */
export interface SpareTarget { repoRoot: string; base: string }

/** The spare's worktrees as they are at `path`: the one of its repository, or one per repository of its project folder. */
function worktreesOf(spare: Pick<Spare, "repoRoot" | "path" | "base" | "members">, path = spare.path): Array<SpareTarget & { path: string }> {
  if (!spare.members) return [{ repoRoot: spare.repoRoot, base: spare.base, path }]
  return spare.members.map((member) => ({ ...member, path: join(path, relative(spare.repoRoot, member.repoRoot)) }))
}

/** Whether the spare mirrors what a start needs: one repository, or the same repositories of a project folder. */
function fits(spare: Spare, repositories: readonly string[] | undefined): boolean {
  if (!repositories || !spare.members) return !repositories && !spare.members
  const held = spare.members.map((member) => member.repoRoot).sort()
  return held.length === repositories.length && [...repositories].sort().every((repoRoot, index) => repoRoot === held[index])
}

/**
 * Ready spares in the order a claim takes them: installed or needing none,
 * then one installing, then one whose install hasn't started (`waiting`),
 * then one whose install ended without passing.
 */
function claimOrder(spare: Spare, waiting: boolean): number {
  if (spare.install?.state === "passed") return 0
  if (!spare.install) return waiting ? 2 : 0
  return spare.install.state === "running" ? 1 : 3
}

async function isLink(path: string): Promise<boolean> {
  return Boolean((await lstat(path).catch(() => undefined))?.isSymbolicLink())
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

/**
 * Checkouts made ahead of time for projects that start Threads in worktrees,
 * so a first send takes one instead of waiting for `git worktree add`.
 *
 * A spare is a detached, locked worktree beside the project's Thread
 * worktrees (`.spare-…`), checked out and given the outputs of the recipe's
 * install steps in the background band. A project folder of several
 * repositories gets a folder mirroring it, with one such worktree of each
 * repository at its place. Hooks don't run while it's prepared;
 * the claim's `git checkout -b` runs them, as a fresh worktree would. Records
 * live in `spares/`, one file each, so the installed app and a development
 * host sharing this root see one pool: a claim renames the record, which
 * only one process can do.
 *
 * Once ready, a spare runs what of the install cloning didn't cover, as an
 * app of its own (`spareInstall`), one spare at a time, at the lowest
 * priority, and only while memory is plentiful and no Thread is installing
 * or checking. The checkout's install record goes with it to the Thread.
 * A claim while that install runs hands it over: its processes are paused
 * for the move, a link where the spare was keeps the paths they resolved
 * working, and the record names the run, so the Thread's start waits for it
 * instead of installing again.
 */
export class WorktreeSpares {
  private readonly git: Git
  private readonly root: string
  private readonly records: string
  private readonly trash: string
  private readonly projectFolder: (repoRoot: string) => string
  private readonly setup: CheckoutSetup | undefined
  private filling: Promise<void> = Promise.resolve()
  private installs: Promise<void> = Promise.resolve()
  /** Spares this host has queued an install or a follow for. */
  private readonly queued = new Set<string>()
  /** Trash folders being deleted now, so a sweep doesn't start a second delete of one. */
  private readonly emptying = new Set<string>()
  private readonly waitingForTrash = new Set<() => void>()

  constructor(git: Git, root: string, projectFolder: (repoRoot: string) => string, setup?: CheckoutSetup) {
    this.git = git
    this.root = root
    this.records = join(root, "spares")
    this.trash = join(root, "trash")
    this.projectFolder = projectFolder
    this.setup = setup
  }

  /** A project is starting worktree Threads: keep its spares and top them up in the background. */
  async want(repoRoot: string): Promise<void> {
    await mkdir(this.records, { recursive: true, mode: 0o700 })
    await writeFile(this.wantedFile(repoRoot), String(Date.now()), { mode: 0o600 })
    this.filling = this.filling.then(() => this.fill(repoRoot)).catch(() => {})
  }

  private emptied(path: string): void {
    this.emptying.delete(path)
    if (this.emptying.size) return
    for (const resolve of this.waitingForTrash) resolve()
    this.waitingForTrash.clear()
  }

  /** A project can move once fills, installs and background Git removals have released it. */
  async settled(): Promise<void> {
    await this.filling
    for (let installs = this.installs; ; installs = this.installs) {
      await installs
      if (this.emptying.size) await new Promise<void>((resolve) => this.waitingForTrash.add(resolve))
      if (installs === this.installs && !this.emptying.size) return
    }
  }

  /**
   * Take a ready spare of `repoRoot`, or none; of a project folder, one
   * holding `repositories`, no more and no fewer. Only one caller anywhere
   * gets a given spare.
   */
  async claim(repoRoot: string, repositories?: readonly string[]): Promise<Spare | undefined> {
    const ready = (await this.list()).filter((spare) => spare.repoRoot === repoRoot && spare.state === "ready" && fits(spare, repositories))
      .sort((a, b) => claimOrder(a, this.queued.has(a.id)) - claimOrder(b, this.queued.has(b.id)) || a.createdAt - b.createdAt)
    for (const spare of ready) {
      const taken = await this.holding(spare.id, () => rename(this.file(spare.id), this.file(spare.id, "claimed")).then(() => true, () => false))
      if (!taken) continue
      const current = (await this.read(spare.id, "claimed")) ?? spare
      if (await present(current.path) && !(await isLink(current.path))) return current
      await rm(this.file(spare.id, "claimed"), { force: true })
    }
    // A project that wants spares had none for this start: the next fill makes more (`burst`).
    if (!(await this.idle(repoRoot, 0))) await this.missed(repoRoot).catch(() => {})
    return undefined
  }

  /**
   * Turn a claimed spare into the checkout at `path` on `branch`, each
   * worktree at its target's commit, with its install record. An install
   * still running goes with it, unless the claim's commits change what it
   * reads; then it stops, and the Thread's start installs.
   */
  async place(spare: Spare, path: string, branch: string, targets: readonly SpareTarget[]): Promise<void> {
    const installer = this.setup?.spareInstall
    await this.holding(spare.id, async () => {
      const install = spare.install
      let running = Boolean(install && installer && (await installer.settle(spare.path)) === "running")
      if (running && install && installer && !(await sameInputs(this.git, spare, targets, install.inputs))) {
        await installer.stop(install.app)
        await installer.settle(spare.path)
        running = false
      }
      const record = await this.setup?.prepared(spare.path)
      if (record && (record.pending || Object.keys(record.done).length)) {
        await this.setup!.savePrepared(path, running ? { ...record, link: spare.path } : record)
        await this.setup!.forgetPrepared?.(spare.path)
      }
      const handOver = running && install && installer
        ? (move: () => Promise<void>) => installer.paused(install.app, async () => {
            await move()
            await symlink(path, spare.path)
          })
        : undefined
      try {
        await placeSpare(this.git, spare, path, branch, targets, handOver)
      } catch (error) {
        // Never moved: the start checks out afresh at `path`, which the record doesn't describe.
        if (!(await present(path))) await this.setup?.forgetPrepared?.(path)
        throw error
      }
    })
  }

  /** The claimed spare is a Thread's worktree now. */
  async used(spare: Spare): Promise<void> {
    await rm(this.file(spare.id, "claimed"), { force: true })
  }

  /** Ready and preparing spares, after giving back what's idle, orphaned or half-made by a host that died. */
  async sweep(): Promise<Spare[]> {
    const now = Date.now()
    const kept: Spare[] = []
    for (const spare of await this.list(true)) {
      const orphaned = spare.state === "preparing" && !alive(spare.pid)
      if (orphaned || (await this.idle(spare.repoRoot, spare.createdAt, now)) || !(await present(spare.path)) || (await isLink(spare.path))) {
        // Held, as a claim and a spare's last step are: one claimed meanwhile is a Thread's, and one still being made
        // anywhere finds its record gone and gives its checkout back itself (`prepare`).
        await this.holding(spare.id, async () => {
          const current = await this.read(spare.id)
          if (current) await this.discard(current)
        }).catch(() => {})
      } else {
        kept.push(spare)
        // Its install outlived the host that followed it.
        if (spare.install?.state === "running" && !alive(spare.install.host)) this.queue(spare.id, () => this.adopt(spare.id))
      }
    }
    for (const name of await readdir(this.records).catch(() => [])) {
      if (!name.endsWith(".claimed")) continue
      const path = join(this.records, name)
      const claimed = SpareSchema.safeParse(await readFile(path, "utf8").then(JSON.parse).catch(() => null)).data
      const age = now - ((await stat(path).catch(() => null))?.mtimeMs ?? now)
      // A claim finishes in seconds; one this old stopped with its host, before or after the move.
      if (claimed && age > FILL_LOCK_MS) {
        if (await present(claimed.path)) await this.discard(claimed)
        await rm(path, { force: true })
      }
    }
    for (const project of await readdir(this.root).catch(() => [])) {
      const staging = join(this.root, project, CARRYING)
      for (const name of await readdir(staging).catch(() => [])) {
        const path = join(staging, name)
        const age = now - ((await stat(path).catch(() => null))?.mtimeMs ?? now)
        if (age > CARRYING_STALE_MS) void removeBelowAgents(path)
      }
      // Links left where a claimed spare was: an install handed over that has ended is recorded for its Thread, which may not have started since.
      for (const name of await readdir(join(this.root, project)).catch(() => [])) {
        const link = join(this.root, project, name)
        if (!isSpareCheckout(name) || !(await isLink(link))) continue
        const target = await readlink(link).catch(() => "")
        const record = target ? await this.setup?.prepared(target).catch(() => undefined) : undefined
        if (record?.link === link && record.pending && (await this.setup?.spareInstall?.settle(target).catch(() => "running")) === "running") continue
        await unlink(link).catch(() => {})
      }
    }
    for (const name of await readdir(this.trash).catch(() => []))
      if (name.endsWith(CLAIM)) void this.dropStaleClaim(join(this.trash, name))
      else void this.emptyTrash(join(this.trash, name))
    return kept
  }

  /** Spares as recorded, ready or being made, without giving any back. */
  recorded(): Promise<Spare[]> {
    return this.list()
  }

  /**
   * Remove a spare: its install stopped, moved aside at once, deleted in the
   * background band. A link where it was means a Thread has it now, with
   * whatever runs there.
   */
  async discard(spare: Spare): Promise<void> {
    await rm(this.file(spare.id), { force: true })
    await rm(this.file(spare.id, "claimed"), { force: true })
    if (await isLink(spare.path)) return
    const installer = this.setup?.spareInstall
    if (spare.install && installer) {
      await installer.stop(spare.install.app).catch(() => {})
      await installer.settle(spare.path).catch(() => {})
    }
    await this.setup?.forgetPrepared?.(spare.path).catch(() => {})
    if (!(await present(spare.path))) {
      for (const worktree of worktreesOf(spare)) await this.git.output(worktree.repoRoot, ["worktree", "prune"]).catch(() => {})
    } else if (spare.members) await this.setAsideFolder(spare)
    else await this.setAside(spare.repoRoot, spare.path)
  }

  /**
   * `repoRoot` is a repository's top folder, or a project folder that isn't
   * one; a project's spare holds a worktree of each repository in it.
   */
  private async fill(repoRoot: string): Promise<void> {
    const project = await present(join(repoRoot, ".git")) ? undefined : await projectRepositories(this.git, repoRoot)
    if (project && "refusal" in project) return
    const repositories = project?.roots
    if ((await presentOnly(repositories ?? [repoRoot], (repository) => join(repository, ".gitmodules"))).length) return
    const release = await this.lockFilling(repoRoot)
    if (!release) return
    try {
      for (;;) {
        let spares = await this.sweep()
        // Gone idle since this fill was asked for (another host's tidy may have said so): its spares were just given back, and it gets none.
        if (await this.idle(repoRoot, Date.now())) return
        // A project folder whose repositories changed since its spares were made: they mirror what it was. One claimed meanwhile is a Thread's.
        // So is one whose install outputs were cloned for inputs the main checkout no longer has (its lockfile
        // changed): handed to a Thread, they'd be thrown away on the send and installed again, so it's made again here.
        const outdated = await Promise.all(spares.map(async (spare) => spare.repoRoot === repoRoot && spare.state === "ready" && await this.outdated(spare)))
        const stale = spares.filter((spare, index) => spare.repoRoot === repoRoot && spare.state === "ready" && (!fits(spare, repositories) || outdated[index]))
        for (const spare of stale) await this.holding(spare.id, async () => { if (await this.read(spare.id)) await this.discard(spare) })
        spares = spares.filter((spare) => !stale.includes(spare))
        // Installs given up on while the machine was busy, stopped to make room, or never started by a host that stopped, go again.
        for (const spare of spares)
          if (spare.repoRoot === repoRoot && spare.state === "ready" && (!spare.install || spare.install.state === "stopped")) this.queue(spare.id, () => this.install(spare.id))
        const held = spares.filter((spare) => spare.repoRoot === repoRoot).length
        if (held >= SPARES_PER_PROJECT + await this.burst(repoRoot)) return
        const counts = new Map<string, number>()
        for (const spare of spares) counts.set(spare.repoRoot, (counts.get(spare.repoRoot) ?? 0) + 1)
        const [firsts, extras] = [...counts.values()].reduce(([first, extra], count) =>
          [first + Math.min(count, SPARES_PER_PROJECT), extra + Math.max(0, count - SPARES_PER_PROJECT)], [0, 0])
        if (held < SPARES_PER_PROJECT ? firsts >= MAX_SPARES : extras >= MAX_EXTRA_SPARES) return
        const space = await statfs(this.projectFolder(repoRoot)).catch(() => statfs(repoRoot))
        if (space.bavail * space.bsize < MIN_FREE_BYTES) return
        await this.prepare(repoRoot, repositories)
      }
    } finally {
      await release()
    }
  }

  /** Whether the main checkout's install inputs are no longer the ones a spare's cloned outputs were made for. */
  private async outdated(spare: Spare): Promise<boolean> {
    for (const outputs of spare.outputs) {
      const now = await inputsDigest(this.git, spare.repoRoot, outputs.inputs).catch(() => outputs.digest)
      if (now !== outputs.digest) return true
    }
    return false
  }

  /**
   * Looks again at every project that has spares: one let go, or made for a lockfile the main checkout has since
   * changed, is made again. Runs at start and every hour (`tidy`), and a start or a composer set to Worktree asks
   * the same of its own project (`want`).
   */
  async refill(): Promise<void> {
    const now = Date.now()
    const projects = new Set<string>()
    for (const spare of await this.list()) {
      // A project nobody starts Threads in anymore is giving its spares back (`sweep`), not getting new ones.
      if (!(await this.idle(spare.repoRoot, spare.createdAt, now))) projects.add(spare.repoRoot)
    }
    for (const repoRoot of projects) this.filling = this.filling.then(() => this.fill(repoRoot)).catch(() => {})
  }

  /** One install at a time in this host, behind the others; a spare already queued here isn't queued twice. */
  private queue(id: string, work: () => Promise<void>): void {
    if (!this.setup?.spareInstall || this.queued.has(id)) return
    this.queued.add(id)
    this.installs = this.installs.then(work).catch(() => {}).finally(() => this.queued.delete(id))
  }

  /** Starts the spare's install once the machine is quiet enough, then follows it to its end. */
  private async install(id: string): Promise<void> {
    const installer = this.setup?.spareInstall
    if (!installer) return
    const began = Date.now()
    for (;;) {
      const started = await this.holding(id, async () => {
        const spare = await this.read(id)
        if (!spare || spare.state !== "ready" || (spare.install && spare.install.state !== "stopped")) return undefined
        const app = folderApp(spare.path)
        const result = await installer.start(app, spare.path)
        if (result && result !== "wait") await this.save({ ...spare, install: { app, ...result, state: "running", host: process.pid } })
        return result
      })
      if (started === undefined) return
      if (started !== "wait") break
      if (Date.now() - began > INSTALL_WAIT_MS) return
      await delay(INSTALL_RETRY_MS)
    }
    await this.follow(id)
  }

  /** Follows an install whose host stopped. */
  private async adopt(id: string): Promise<void> {
    const taken = await this.holding(id, async () => {
      const spare = await this.read(id)
      if (spare?.install?.state !== "running" || alive(spare.install.host)) return false
      await this.save({ ...spare, install: { ...spare.install, host: process.pid } })
      return true
    })
    if (taken) await this.follow(id)
  }

  /**
   * Waits for the spare's install to end and records how, giving way when
   * memory runs out. Once a Thread has claimed it, the record went with
   * the checkout, and the link where it was says where to.
   */
  private async follow(id: string): Promise<void> {
    const installer = this.setup!.spareInstall!
    const first = await this.read(id)
    if (!first?.install) return
    const { path } = first
    for (;;) {
      await delay(INSTALL_POLL_MS)
      const over = await this.holding(id, async () => {
        const spare = await this.read(id)
        if (!spare?.install) {
          const moved = await readlink(path).catch(() => undefined)
          if (moved !== undefined) return (await installer.settle(moved)) !== "running"
          // Claimed, and not moved yet: the move leaves the link, or no install to follow.
          return !(await this.read(id, "claimed"))
        }
        if (spare.install.state !== "running") return true
        const gaveWay = await installer.critical()
        if (gaveWay) await installer.stop(spare.install.app)
        const state = await installer.settle(spare.path)
        if (state === "running") return false
        await this.save({ ...spare, install: { ...spare.install, state: gaveWay || state === "none" ? "stopped" : state } })
        return true
      })
      if (over) return
    }
  }

  /**
   * One change to a spare at a time, across every host sharing the pool:
   * a claim, its move, and its install starting or ending. A lock whose
   * holder has gone is taken over.
   */
  private async holding<T>(id: string, work: () => Promise<T>): Promise<T> {
    await mkdir(this.records, { recursive: true, mode: 0o700 })
    const path = this.file(id, "lock")
    const deadline = Date.now() + HOLD_WAIT_MS
    for (;;) {
      try {
        const handle = await open(path, "wx", 0o600)
        await handle.writeFile(String(process.pid))
        await handle.close()
        break
      } catch (error) {
        if (!z.object({ code: z.literal("EEXIST") }).safeParse(error).success) throw error
      }
      const holder = Number(await readFile(path, "utf8").catch(() => "0"))
      const age = Date.now() - ((await stat(path).catch(() => null))?.mtimeMs ?? Date.now())
      if (holder ? !alive(holder) : age > 5_000) {
        await rm(path, { force: true })
        continue
      }
      if (Date.now() > deadline) throw new Error("Another Mako has been changing this spare checkout for a minute.")
      await delay(25)
    }
    try {
      return await work()
    } finally {
      await rm(path, { force: true })
    }
  }

  private async read(id: string, suffix: "json" | "claimed" = "json"): Promise<Spare | undefined> {
    const text = await readFile(this.file(id, suffix), "utf8").catch(() => undefined)
    if (text === undefined) return undefined
    try {
      return SpareSchema.safeParse(JSON.parse(text)).data
    } catch {
      return undefined
    }
  }

  private async prepare(repoRoot: string, repositories: readonly string[] | undefined): Promise<void> {
    const began = performance.now()
    const id = randomUUID()
    const head = (repository: string) => this.git.output(repository, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
    const members = repositories && await Promise.all(repositories.map(async (repository) => ({ repoRoot: repository, base: await head(repository) })))
    const folder = this.projectFolder(repoRoot)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    let spare: Spare = {
      id,
      repoRoot,
      path: join(folder, `${SPARE_PREFIX}${id.slice(0, 8)}`),
      base: members ? "" : await head(repoRoot),
      ...(members && { members }),
      state: "preparing",
      pid: process.pid,
      createdAt: Date.now(),
      outputs: [],
    }
    await this.save(spare)
    try {
      if (members) {
        await mkdir(spare.path, { mode: 0o700 })
        // Names the project, so the spare reads its recipe as a Thread's checkout of it does.
        await writeFile(join(spare.path, PROJECT_CHECKOUT_FILE), projectCheckoutText(repoRoot), { mode: 0o600 })
      }
      // A project folder's repositories each have their own turn for what their checkouts share, so their worktrees
      // are made side by side, two at a time: one after another, a spare of two repositories took the sum of both.
      // One that fails is thrown once none is still being written: the spare is given back whole, below.
      const failed: Error[] = []
      await mapLimit(worktreesOf(spare), 2, async (worktree) => {
        try {
          await this.git.output(worktree.repoRoot, ["worktree", "add", "--detach", "--no-checkout", worktree.path, worktree.base], true)
          await this.git.output(worktree.repoRoot, ["worktree", "lock", "--reason", LOCK_REASON, worktree.path])
          await cloneTracked(this.git, worktree.repoRoot, worktree.path, worktree.base, true)
          await this.git.output(worktree.path, [...PARALLEL_CHECKOUT, "reset", "--hard", "-q", worktree.base], true)
        } catch (error) {
          failed.push(error instanceof Error ? error : new Error(String(error)))
        }
      })
      if (failed[0]) throw failed[0]
      const written = Date.now()
      // The record goes with the spare to its Thread's path (`place`).
      const recipe = await this.setup?.recipe(spare.path)
      const { carried } = await carryOutputs(this.git, repoRoot, spare.path, recipe?.prepare ?? [], this.setup, true)
      // Git trusts an index entry only when its file is older than the index,
      // to the second; entries written in the index's own second are re-read
      // by the next command, 80-180 ms for 2,000 files. Refreshing once that
      // second has passed moves the cost here, off the send.
      const pastSecond = Math.ceil((written + 1) / 1000) * 1000 - Date.now()
      if (pastSecond > 0) await delay(pastSecond)
      await mapLimit(worktreesOf(spare), 2, (worktree) => this.git.output(worktree.path, ["update-index", "-q", "--refresh"], true).catch(() => {}))
      const ready: Spare = { ...spare, state: "ready", outputs: carried, tookMs: Math.round(performance.now() - began) }
      // A sweep anywhere may have given it back while it was made (its project went idle): then it isn't saved again, but removed.
      const kept = await this.holding(id, async () => {
        if (!(await this.read(id))) return false
        await this.save(ready)
        return true
      })
      if (!kept) {
        await this.discard(spare)
        return
      }
      spare = ready
    } catch (error) {
      await this.discard(spare)
      throw error
    }
    this.queue(id, () => this.install(id))
  }

  /** One host fills a project at a time; a lock left by a host that died is taken over. */
  private async lockFilling(repoRoot: string): Promise<(() => Promise<void>) | undefined> {
    await mkdir(this.records, { recursive: true, mode: 0o700 })
    const path = join(this.records, `${basename(this.projectFolder(repoRoot))}.filling`)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await open(path, "wx", 0o600)
        await handle.writeFile(String(process.pid))
        await handle.close()
        return () => rm(path, { force: true })
      } catch {
        const holder = Number(await readFile(path, "utf8").catch(() => "0"))
        const age = Date.now() - ((await stat(path).catch(() => null))?.mtimeMs ?? 0)
        if (holder && alive(holder) && age < FILL_LOCK_MS) return undefined
        await rm(path, { force: true })
      }
    }
    return undefined
  }

  /** `prune` deletes records that aren't a spare (a write cut short, another version's shape). */
  private async list(prune = false): Promise<Spare[]> {
    const spares: Spare[] = []
    for (const name of await readdir(this.records).catch(() => [])) {
      if (!name.endsWith(".json")) continue
      const text = await readFile(join(this.records, name), "utf8").catch(() => null)
      if (text === null) continue
      const parsed = SpareSchema.safeParse((() => {
        try {
          return JSON.parse(text)
        } catch {
          return null
        }
      })())
      if (parsed.success) spares.push(parsed.data)
      else if (prune) await rm(join(this.records, name), { force: true })
    }
    return spares
  }

  /** Whether nobody has wanted the project's spares for a day; `since` stands in when no start has ever said it did. */
  private async idle(repoRoot: string, since: number, now = Date.now()): Promise<boolean> {
    const wanted = Number(await readFile(this.wantedFile(repoRoot), "utf8").catch(() => "0")) || since
    return now - wanted > IDLE_MS
  }

  /**
   * A start found none of the project's spares ready, for `burst`: a line appended, so starts at once, in this host or
   * another sharing the pool, are each counted.
   */
  private async missed(repoRoot: string): Promise<void> {
    await mkdir(this.records, { recursive: true, mode: 0o700 })
    await appendFile(this.missesFile(repoRoot), `${Date.now()}\n`, { mode: 0o600 })
  }

  /**
   * The most starts of the project that found no spare within any ten minutes of the last day: how many more its next
   * burst wants. Run by the project's fill alone, which drops what's a day old.
   */
  private async burst(repoRoot: string): Promise<number> {
    const now = Date.now()
    const file = this.missesFile(repoRoot)
    const all = (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number).filter(Number.isFinite)
    const starts = all.filter((at) => now - at < IDLE_MS).sort((a, b) => a - b)
    if (starts.length < all.length) await writeFileAtomically(file, starts.map((at) => `${at}\n`).join(""), { mode: 0o600 }).catch(() => {})
    let most = 0
    for (let first = 0, last = 0; last < starts.length; last += 1) {
      while (starts[last]! - starts[first]! > BURST_WINDOW_MS) first += 1
      most = Math.max(most, last - first + 1)
    }
    return most
  }

  private missesFile(repoRoot: string): string {
    return join(this.records, `${basename(this.projectFolder(repoRoot))}.missed`)
  }

  private wantedFile(repoRoot: string): string {
    return join(this.records, `${basename(this.projectFolder(repoRoot))}.wanted`)
  }

  private file(id: string, suffix = "json"): string {
    return join(this.records, `${id}.${suffix}`)
  }

  /**
   * Empty a trash folder no one is moving or emptying: not in this process (`emptying`), and not in another sharing
   * the trash (the installed app and a dev profile share ~/.mako's worktrees), whose claim beside it names a live
   * process. A folder left by a crash mid-move still has its repository's record of it, holding its branch, so each
   * repository it was a worktree of is pruned once it's gone.
   */
  private emptyTrash(path: string): Promise<void> {
    if (this.emptying.has(path)) return Promise.resolve()
    this.emptying.add(path)
    return (async () => {
      if (await claimedByLiving(path)) return
      const repositories = await worktreeRepositories(path)
      await removeBelowAgents(path)
      for (const common of repositories) await this.git.output(common, ["worktree", "prune"]).catch(() => {})
      await rm(claimFile(path), { force: true })
    })().finally(() => this.emptied(path))
  }

  /** A claim whose folder is gone and whose process is too: nothing will remove it otherwise. */
  private async dropStaleClaim(claim: string): Promise<void> {
    const folder = claim.slice(0, -CLAIM.length)
    if (await present(folder) || await claimedByLiving(folder)) return
    await rm(claim, { force: true })
  }

  /**
   * Remove a worktree without waiting on its files: Git moves it into the
   * trash (a rename, and Git's own records follow), then deletes it in the
   * background band. Callers check first that nothing uncommitted is lost.
   */
  async setAside(repoRoot: string, path: string): Promise<void> {
    await mkdir(this.trash, { recursive: true, mode: 0o700 })
    const aside = join(this.trash, randomUUID())
    // Claimed before it's moved there: a sweep of the trash (any spare's fill) deletes what isn't being emptied, and
    // took this one between the move and freeing its branch, so Git still held the branch for a worktree gone from disk.
    this.emptying.add(aside)
    try {
      await claim(aside)
    } catch (error) {
      // A claim that couldn't be written moves nothing: the folder isn't left marked as being emptied.
      this.emptied(aside)
      throw error
    }
    const moved = await this.git.output(repoRoot, ["worktree", "move", "-f", "-f", path, aside]).then(() => true, () => false)
    if (!moved) {
      try {
        await rm(claimFile(aside), { force: true })
        this.emptying.add(path)
      } finally {
        this.emptied(aside)
      }
    }
    const target = moved ? aside : path
    // Frees its branch now rather than when the delete finishes, so it can be checked out elsewhere at once.
    const commit = await this.git.output(target, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")
    if (commit) await this.git.output(target, ["update-ref", "--no-deref", "HEAD", commit]).catch(() => {})
    void this.git.output(repoRoot, ["worktree", "remove", "-f", "-f", target], true)
      .catch(() => removeBelowAgents(target).then(() => this.git.output(repoRoot, ["worktree", "prune"])))
      .catch(() => {})
      .then(() => rm(claimFile(target), { force: true }))
      .catch(() => {})
      .finally(() => this.emptied(target))
  }

  /**
   * A project folder's spare: its folder moved into the trash whole, each
   * repository told where its worktree went and that it's no longer kept,
   * then removed in the background band.
   */
  private async setAsideFolder(spare: Spare): Promise<void> {
    await mkdir(this.trash, { recursive: true, mode: 0o700 })
    const aside = join(this.trash, randomUUID())
    // Claimed before it's moved there, as setAside's: a sweep would delete it while each repository is told where it went.
    this.emptying.add(aside)
    try {
      await claim(aside)
      await rename(spare.path, aside)
    } catch (error) {
      this.emptied(aside)
      await rm(claimFile(aside), { force: true })
      throw error
    }
    const worktrees = worktreesOf(spare, aside)
    for (const worktree of worktrees) {
      await this.git.output(worktree.repoRoot, ["worktree", "repair", worktree.path]).catch(() => {})
      await this.git.output(worktree.repoRoot, ["worktree", "unlock", worktree.path]).catch(() => {})
    }
    void Promise.all(worktrees.map((worktree) => this.git.output(worktree.repoRoot, ["worktree", "remove", "-f", "-f", worktree.path], true).catch(() => {})))
      .then(() => removeBelowAgents(aside))
      .then(() => Promise.all(worktrees.map((worktree) => this.git.output(worktree.repoRoot, ["worktree", "prune"]))))
      .catch(() => {})
      .then(() => rm(claimFile(aside), { force: true }))
      .catch(() => {})
      .finally(() => this.emptied(aside))
  }

  private async save(spare: Spare): Promise<void> {
    await mkdir(this.records, { recursive: true, mode: 0o700 })
    await writeFileAtomically(this.file(spare.id), JSON.stringify(spare), { mode: 0o600 })
  }
}

/**
 * Turn a claimed spare into the checkout at `path` on `branch`, which the
 * start has already created in each repository at its target's commit. The
 * reset writes only what changed since the spare was made. A project
 * folder's spare moves as one folder, each repository then told where its
 * worktree is. `around` wraps the move, for an install that goes on
 * running through it.
 */
export async function placeSpare(git: Git, spare: Spare, path: string, branch: string, targets: readonly SpareTarget[], around?: (move: () => Promise<void>) => Promise<void>): Promise<void> {
  await Promise.all(worktreesOf(spare).map(async (worktree) => {
    const base = targets.find((target) => target.repoRoot === worktree.repoRoot)?.base
    if (!base) throw new Error(`${basename(worktree.repoRoot)} isn't one of the repositories this checkout starts`)
    if (worktree.base !== base) await git.output(worktree.path, [...PARALLEL_CHECKOUT, "reset", "--hard", "-q", base])
  }))
  const placed = worktreesOf(spare, path)
  const move = async () => {
    if (!spare.members) {
      await git.output(spare.repoRoot, ["worktree", "move", "-f", "-f", spare.path, path])
      return
    }
    await rename(spare.path, path)
    // Each repository is told where its own worktree is: different repositories, so none waits for another's turn.
    await Promise.all(placed.map((worktree) => git.output(worktree.repoRoot, ["worktree", "repair", worktree.path])))
  }
  await (around ? around(move) : move())
  await Promise.all(placed.flatMap((worktree) => [
    git.output(worktree.repoRoot, ["worktree", "unlock", worktree.path]).catch(() => {}),
    git.output(worktree.path, ["checkout", "-q", branch]),
  ]))
}

/** Whether `inputs` are the same at the spare's commits and the targets', so the resets leave them as they are. */
async function sameInputs(git: Git, spare: Spare, targets: readonly SpareTarget[], inputs: readonly string[]): Promise<boolean> {
  for (const worktree of worktreesOf(spare)) {
    const base = targets.find((target) => target.repoRoot === worktree.repoRoot)?.base
    if (!base) return false
    if (base === worktree.base) continue
    // A project folder's inputs are named by their place in it; each repository compares its own.
    const inside = relative(spare.repoRoot, worktree.repoRoot)
    const own = inputs.flatMap((input) => {
      const at = relative(inside, input)
      return at.startsWith("..") || isAbsolute(at) ? [] : [at || "."]
    })
    if (own.length && !(await git.output(worktree.repoRoot, ["diff", "--quiet", worktree.base, base, "--", ...own]).then(() => true, () => false))) return false
  }
  return true
}

/** Beside a trash folder being moved or emptied: the process doing it, for every process sharing the trash. */
const CLAIM = ".claim"
const ClaimSchema = z.lazy(() => z.object({ pid: z.number().int().positive(), at: z.number() }))
/** A claim older than this claims nothing, whoever has its pid now: a move or an emptying takes minutes, and a pid is reused. */
const CLAIM_MAX_AGE_MS = 24 * 60 * 60_000
const claimFile = (folder: string) => `${folder}${CLAIM}`

async function claim(folder: string): Promise<void> {
  await writeFile(claimFile(folder), JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 })
}

/** Whether a live process claims the folder; a claim its process left behind (a crash), or one past a day, claims nothing. */
async function claimedByLiving(folder: string, now = Date.now()): Promise<boolean> {
  const text = await readFile(claimFile(folder), "utf8").catch(() => undefined)
  if (text === undefined) return false
  let pid: number
  try {
    const parsed = ClaimSchema.safeParse(JSON.parse(text))
    if (!parsed.success || now - parsed.data.at > CLAIM_MAX_AGE_MS) return false
    pid = parsed.data.pid
  } catch {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Alive, but another user's: still a claim.
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

/** The common folders of the repositories a trash folder is a worktree of: its own and, for a project folder, its children's. */
async function worktreeRepositories(folder: string): Promise<string[]> {
  const gitFiles = [join(folder, ".git"), ...(await readdir(folder).catch(() => [])).map((name) => join(folder, name, ".git"))]
  const commons = new Set<string>()
  for (const file of gitFiles) {
    const text = await readFile(file, "utf8").catch(() => "")
    // A worktree's .git file: "gitdir: <common>/worktrees/<name>".
    const gitdir = /^gitdir: (.+)$/m.exec(text)?.[1]?.trim()
    if (gitdir && basename(dirname(gitdir)) === "worktrees") commons.add(dirname(dirname(gitdir)))
  }
  return [...commons]
}
