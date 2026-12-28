import { mkdir, readFile } from "node:fs/promises"
import { dirname, sep } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { Git } from "@mako/git"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import { BUILD_CACHE_MIN_BYTES, DONE_FREES_AFTER_MS, personMayFree, type DoneBuildHeld, type DoneBuildHold, type DoneBuildsPass, type DoneBuildsReport } from "../contracts/done-builds.js"
import type { ReclaimItem, ReclaimOutcome } from "../contracts/storage.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { cacheQualifies, cacheStands, checkoutCaches, finishCutRemovals, removeCaches, scratchCaches, type FolderIdentity, type FoundCache } from "./build-caches.js"
import type { TreeWalks } from "./tree-walks.js"

/** How often Done Threads are looked at; a Thread Done ten minutes is freed within this of it. */
export const DONE_BUILDS_PASS_MS = 5 * 60_000
/** The freed records kept, newest first. */
const KEPT_FREED = 2_000

/** A Thread at rest: marked Done, archived, or a Fin that finished (`restingThreads`), and since when. */
export interface RestingThread {
  thread: ThreadId
  since: number
  /** A Fin that finished with no Done mark: what's held and removed says it finished, not that it was marked Done. */
  finished?: true
}

interface Deps {
  /** Where what was freed is kept (`freed`), so the rail says it after a restart. */
  file: string
  /** Where a removal notes the folder it renamed aside, so a crash cut short is finished. */
  asideFile: string
  git: Pick<Git, "run">
  walks: Pick<TreeWalks, "cacheSize" | "taggedFolders">
  /** Every Thread marked Done, archived, or a Fin that finished, here. */
  resting(): readonly RestingThread[] | Promise<readonly RestingThread[]>
  /** Whether `thread` is still at rest since `since`: reopened (any turn ends Done, a Fin's new turn ends its finish), it's not. */
  stillResting(thread: ThreadId, since: number): boolean
  /**
   * The Thread's own worktree repositories under Mako's worktrees folder, each with the main checkout it's a linked
   * worktree of, and its scratch while that's still the folder registered to it. Never a main checkout.
   */
  places(thread: ThreadId): Promise<{ repositories: { path: string; main?: string }[]; checkout?: string; scratch?: string }>
  /**
   * When the Thread went quiet: undefined while a turn runs or one is queued, while it continues elsewhere, or when
   * that's unknown. Nothing of a Thread that isn't quiet goes.
   */
  quietAt(thread: ThreadId): number | undefined
  /** The Thread that started this Fin; undefined for the person's own. */
  starter(thread: ThreadId): ThreadId | undefined
  /** What has `path` open: a provider, an app, a server. Rejected: unknown, kept. */
  using(path: string, thread: ThreadId): Promise<string[]>
  /**
   * Another Thread at work whose checkout is `path`, is in it or holds it, as known without waiting on anything: read
   * last before each rename, since it may start while open files and Git are read.
   */
  othersAtWork(path: string, thread: ThreadId): string | undefined
  /**
   * Every open file here, and every process's working folder; absent on Windows, where renaming a folder with a file
   * open in it is refused instead.
   */
  openFiles?(): Promise<string[]>
  title(thread: ThreadId): string | undefined
  changed(report: DoneBuildsReport): void
  now?(): number
}

const FreedSchema = z.lazy(() => z.object({
  version: z.literal(1),
  freed: z.array(z.object({ thread: z.string(), bytes: z.number().nonnegative(), at: z.number() })),
}).strict())

const HOLD_WORDS = {
  working: "Its Thread is working.",
  "in use": "Its checkout is open in a provider, an app or a terminal.",
  "starter working": "The Thread that started it is working.",
  "just done": "It was marked Done a moment ago.",
  refused: "Its removal was refused; the next pass tries again.",
} satisfies Record<DoneBuildHold, string>

/** What a hold says of `rest`: a Fin that finished was never marked Done. */
function holdWords(hold: DoneBuildHold, rest: RestingThread): string {
  return hold === "just done" && rest.finished ? "It finished a moment ago." : HOLD_WORDS[hold]
}

/** Where a Thread's build output lies (`Deps.places`). */
type Places = Awaited<ReturnType<Deps["places"]>>

/** Every folder of `places`: a file open anywhere in one keeps all of its caches. */
const rootsOf = (places: Places) => [...new Set([places.checkout, places.scratch, ...places.repositories.map(({ path }) => path)].filter((path): path is string => path !== undefined))]

/** Whether `path` is `folder` or inside it, as open-file paths are spelled. */
const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}${sep}`)

/** A folder that no longer qualifies just before it's moved: it, and the rest of its unit, simply stay. */
class NoLongerStands extends Error {}

class Held extends Error {
  readonly hold: DoneBuildHold
  constructor(hold: DoneBuildHold, reason: string) {
    super(reason)
    this.hold = hold
  }
}

/**
 * Done Threads give back their build output (`contracts/done-builds.ts`): a Thread marked Done, by the person or by
 * its pull request merging or its issues closing, archived, or a Fin that finished (`restingThreads`), loses the tagged
 * build caches in its own worktree and scratch, and its checkouts' ignored `node_modules`, once it has rested ten
 * minutes and nothing runs in it, even when its checkout stays for its local changes. Its next turn ends Done, or the
 * Fin's finish, and builds or installs again. Each folder is looked at again just before it goes.
 */
export class DoneBuildOutput {
  readonly #deps: Deps
  #at: number | null = null
  #freed: DoneBuildsReport["freed"] | undefined
  #held = new Map<ThreadId, DoneBuildHeld>()
  /** Threads looked at to the end since they came to rest, by when: looked at again only once they rest anew. */
  readonly #looked = new Map<ThreadId, number>()
  #pass: Promise<DoneBuildsPass> | undefined
  /** Passes asked for and not yet finished, the one running included: Maintenance says Removing… while any are. */
  #passes = 0
  #removed: ((outcome: ReclaimOutcome) => void) | undefined

  constructor(deps: Deps) { this.#deps = deps }

  /** Where each pass that removed something is told: Settings › Maintenance's recent removals (`MakoStorage.record`). */
  tellRemovals(removed: (outcome: ReclaimOutcome) => void): void { this.#removed = removed }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  async report(): Promise<DoneBuildsReport> {
    return { at: this.#at, freed: await this.#readFreed(), held: [...this.#held.values()].sort((a, b) => b.bytes - a.bytes), freeing: this.#passes > 0 }
  }

  /** What the person's Remove would take: what's held only for a reason they may waive. */
  removableBytes(): number {
    return [...this.#held.values()].filter((held) => personMayFree(held.hold)).reduce((sum, held) => sum + held.bytes, 0)
  }

  /**
   * One pass: `done` is Mako's own, every few minutes; `person` is the person's Remove, which also takes what was Done
   * a moment ago and a Fin's whose starting Thread works. Neither takes a working Thread's or a checkout in use. A
   * second asker joins the pass running.
   */
  run(trigger: "done" | "person"): Promise<DoneBuildsPass> {
    const previous: Promise<unknown> = this.#pass ?? Promise.resolve()
    this.#passes++
    // A pass that failed doesn't stop the next: each runs once the one before it ends, however it ended.
    const start = () => this.#runPass(trigger)
    const pass: Promise<DoneBuildsPass> = previous.then(start, start).finally(() => {
      this.#passes--
      if (this.#pass === pass) this.#pass = undefined
    })
    this.#pass = pass
    return pass
  }

  async #runPass(trigger: "done" | "person"): Promise<DoneBuildsPass> {
    await mkdir(dirname(this.#deps.asideFile), { recursive: true, mode: 0o700 }).catch(() => undefined)
    await finishCutRemovals(this.#deps.asideFile, this.#deps.walks).catch(() => undefined)
    const outcome: ReclaimOutcome = { at: new Date(this.#now()).toISOString(), trigger: trigger === "person" ? "person" : "done", consent: trigger === "person" ? "approve" : "now", freedBytes: 0, removed: [], kept: [] }
    const resting = await this.#deps.resting()
    const restingIds = new Set(resting.map(({ thread }) => thread))
    for (const thread of this.#held.keys()) if (!restingIds.has(thread)) this.#held.delete(thread)
    for (const rest of resting) {
      const { thread, since } = rest
      if (trigger === "done" && this.#looked.get(thread) === since) continue
      const tally = { bytes: 0 }
      try {
        await this.#free(rest, trigger, outcome, tally)
        this.#held.delete(thread)
        this.#looked.set(thread, since)
      } catch (error) {
        if (!(error instanceof Held)) hostWarn("storage", "a Done Thread's build output could not be looked at", { thread, error: errorMessage({ error }) })
      }
      if (tally.bytes) await this.#noteFreed(thread, tally.bytes)
    }
    this.#at = this.#now()
    if (outcome.removed.length) {
      hostLog("storage", "Done Threads' build output freed", { trigger, folders: outcome.removed.length, freed: outcome.freedBytes })
      this.#removed?.(outcome)
    }
    // The report Maintenance hears says Removing… only while another pass waits: this one is over.
    const report = { ...await this.report(), freeing: this.#passes > 1 }
    this.#deps.changed(report)
    return { report, freedBytes: outcome.freedBytes }
  }

  /**
   * Frees one Thread's caches, adding what went to `tally`. A hold is noted with what it keeps and thrown. One already
   * noted isn't measured again while it holds: a working Thread's caches aren't walked every pass.
   */
  async #free(rest: RestingThread, trigger: "done" | "person", outcome: ReclaimOutcome, tally: { bytes: number }): Promise<void> {
    const { thread } = rest
    const known = this.#held.get(thread), early = this.#holdNow(rest, trigger)
    if (known && early) {
      // A hold the person's Remove can't waive (something has its folders open) is looked at again, without walking
      // them, before one it can (its starting Thread works) takes its place: Maintenance offers only bytes Remove can
      // free, and a hold that's over isn't kept.
      const busy = !personMayFree(known.hold) && personMayFree(early) ? await this.#inUse(thread, await this.#deps.places(thread)) : undefined
      const next: DoneBuildHeld = busy ? { ...known, hold: "in use", reason: busy } : { ...known, hold: early, reason: holdWords(early, rest) }
      this.#held.set(thread, next)
      throw new Held(next.hold, next.reason)
    }
    const places = await this.#deps.places(thread)
    const found: FoundCache[] = []
    for (const { path, main } of places.repositories) found.push(...await checkoutCaches(this.#deps.git, path, main))
    if (places.scratch) found.push(...await scratchCaches(this.#deps.git, this.#deps.walks, places.scratch))
    // Each unit goes whole or not at all: a tagged cache alone, or one checkout's installs together (T3 Code's groups).
    const units = new Map<string, FoundCache[]>()
    for (const cache of found) {
      const key = cache.kind === "packages" ? `packages:${cache.repository!.root}` : `cache:${cache.path}`
      units.set(key, [...units.get(key) ?? [], cache])
    }
    const caches: { cache: FoundCache; bytes: number; unit: FoundCache[]; removed?: true }[] = []
    for (const unit of units.values()) {
      const measured = await this.#qualifyUnit(unit)
      if (measured) for (const [index, cache] of unit.entries()) caches.push({ cache, bytes: measured[index]!.bytes, unit })
    }
    if (!caches.length) {
      // A turn can still write its first cache after Done. Only remember an empty scan once the Thread rests.
      if (early) throw new Held(early, holdWords(early, rest))
      return
    }
    // What's held is what's still there: a folder removed before the hold isn't counted again.
    const hold = (kind: DoneBuildHold, reason = holdWords(kind, rest)): never => {
      const held = new Held(kind, reason), left = caches.filter((entry) => !entry.removed)
      this.#held.set(thread, { thread, ...this.#deps.title(thread) !== undefined && { title: this.#deps.title(thread) }, bytes: left.reduce((sum, { bytes }) => sum + bytes, 0), folders: left.length, hold: kind, reason: held.message })
      throw held
    }
    const resting = () => {
      const now = this.#holdNow(rest, trigger)
      if (now) hold(now)
      const other = places.checkout && this.#deps.othersAtWork(places.checkout, thread)
      if (other) hold("in use", `Its checkout is shared with ${other}.`)
    }
    const guard = async () => {
      resting()
      for (const path of [places.checkout, places.scratch]) {
        if (!path) continue
        const users = await this.#deps.using(path, thread).catch(() => ["an unknown user"])
        if (users.length) hold("in use", `Its checkout is open in ${users[0]}.`)
      }
    }
    const roots = rootsOf(places)
    await guard()
    for (const unit of new Set(caches.map((entry) => entry.unit))) {
      // The unit measured afresh (the walk is slow), then everything quick looked at again just before it's moved
      // aside: who's in the checkout, which files are open, whether Git still ignores it all, and that each is still
      // the folder measured. Whether the Thread is at rest is looked at last, before each rename, with nothing waited
      // on between it and the rename.
      const measured = await this.#qualifyUnit(unit)
      if (!measured) continue
      // Every folder of the unit passes these before any is moved, and each again just before its own rename, since
      // a folder moved before it may have taken a moment: a checkout's installs never go in part.
      const ready = async (cache: FoundCache) => {
        await guard()
        const open = await this.#deps.openFiles?.().catch(() => null)
        if (open === null) hold("in use", "Which files are open couldn't be read.")
        if (open?.some((file) => inside(file, cache.path))) hold("in use", "A process has a file open in it.")
        // A command the starting Thread runs in the checkout (`cd <checkout> && node check.mjs`) may hold nothing open
        // in the cache between imports, but its working folder is in the checkout: as worktree retirement does,
        // anything open anywhere in it keeps every cache.
        if (open?.some((file) => roots.some((root) => inside(file, root)))) hold("in use", "A process has its checkout open.")
        const kept = await cacheStands(this.#deps.git, cache)
        if (kept) throw new NoLongerStands(kept)
      }
      try {
        for (const cache of unit) await ready(cache)
        const byPath = new Map(unit.map((cache) => [cache.path, cache]))
        await removeCaches(unit.map((cache, index) => ({ path: cache.path, identity: measured[index]!.identity, ...cache.kind && { kind: cache.kind } })), this.#deps.asideFile, this.#deps.walks, { ready: (cache) => ready(byPath.get(cache.path)!), last: resting })
      } catch (error) {
        if (error instanceof Held) throw error
        if (error instanceof NoLongerStands) continue
        hostWarn("storage", "a Done Thread's build output was kept", { thread, path: unit[0]!.path, folders: unit.length, error: errorMessage({ error }) })
        hold("refused", `Its removal was refused (${errorMessage({ error })}); the next pass tries again.`)
      }
      for (const [index, cache] of unit.entries()) {
        const bytes = measured[index]!.bytes
        caches.find((each) => each.cache === cache)!.removed = true
        hostLog("storage", "removed a Done Thread's build output", { thread, path: cache.path, bytes })
        tally.bytes += bytes
        const why = rest.finished ? "Its Fin finished" : "Its Thread is Done"
        const reason = cache.kind === "packages" ? `${why}; the next install makes it again.` : `${why}; the next build makes it again.`
        const item: ReclaimItem = { id: `build-output:${cache.path}`, store: "build-output", path: cache.path, label: this.#deps.title(thread) ?? `Thread ${thread}`, thread, bytes, class: "now", reason }
        outcome.removed.push(item)
        outcome.freedBytes += bytes
      }
    }
  }

  /** Why something has the Thread's folders open now, as each removal reads it, without walking them; or nothing. */
  async #inUse(thread: ThreadId, places: Places): Promise<string | undefined> {
    const other = places.checkout && this.#deps.othersAtWork(places.checkout, thread)
    if (other) return `Its checkout is shared with ${other}.`
    for (const path of [places.checkout, places.scratch]) {
      if (!path) continue
      const users = await this.#deps.using(path, thread).catch(() => ["an unknown user"])
      if (users.length) return `Its checkout is open in ${users[0]}.`
    }
    const open = await this.#deps.openFiles?.().catch(() => null)
    if (open === null) return "Which files are open couldn't be read."
    const roots = rootsOf(places)
    return open?.some((file) => roots.some((root) => inside(file, root))) ? "A process has its checkout open." : undefined
  }

  /**
   * Each folder of `unit` measured, or nothing when any of them must stay or together they'd free under
   * `BUILD_CACHE_MIN_BYTES`: a checkout's installs, each counted with no floor of its own, go together or not at all.
   */
  async #qualifyUnit(unit: readonly FoundCache[]): Promise<{ bytes: number; identity: FolderIdentity }[] | undefined> {
    const measured: { bytes: number; identity: FolderIdentity }[] = []
    for (const cache of unit) {
      const qualified = await cacheQualifies(this.#deps.git, this.#deps.walks, cache, 0)
      if ("kept" in qualified) return undefined
      measured.push(qualified)
    }
    return measured.reduce((sum, { bytes }) => sum + bytes, 0) >= BUILD_CACHE_MIN_BYTES ? measured : undefined
  }

  /**
   * What holds the Thread by what's known without reading its folders: a turn, its first minutes Done, and for a Fin
   * that only finished, its starting Thread's turn, since that Thread may still build in it before it lands the work.
   * A Done mark or an archive says the work is over, so neither waits on the starting Thread: one that started a
   * hundred Fins works nearly all the time, and its Done Fins' caches stayed for good. A starting Thread actually in
   * the checkout is still caught, by who has it open and which files and working folders are open in it, just before
   * each folder goes. Where open files can't be read (Windows), a Done Fin waits on its starting Thread as before.
   */
  #holdNow(rest: RestingThread, trigger: "done" | "person"): DoneBuildHold | undefined {
    const { thread, since } = rest
    if (!this.#deps.stillResting(thread, since) || this.#deps.quietAt(thread) === undefined) return "working"
    const starter = rest.finished || !this.#deps.openFiles ? this.#deps.starter(thread) : undefined
    if (trigger === "done" && starter && this.#deps.quietAt(starter) === undefined) return "starter working"
    if (trigger === "done" && this.#now() - since < DONE_FREES_AFTER_MS) return "just done"
    return undefined
  }

  async #readFreed(): Promise<DoneBuildsReport["freed"]> {
    if (this.#freed) return this.#freed
    const text = await readFile(this.#deps.file, "utf8").catch(() => null)
    let freed: DoneBuildsReport["freed"] = []
    try {
      const parsed = text === null ? undefined : FreedSchema.safeParse(JSON.parse(text))
      if (parsed?.success) freed = parsed.data.freed
    } catch {
      // A torn or hand-edited file says nothing was freed.
    }
    this.#freed = freed
    return freed
  }

  /** What a Thread's latest removal freed, added to what it freed before; written as far as the disk lets it. */
  async #noteFreed(thread: ThreadId, bytes: number): Promise<void> {
    const freed = await this.#readFreed()
    const before = freed.find((entry) => entry.thread === thread)?.bytes ?? 0
    this.#freed = [{ thread, bytes: before + bytes, at: this.#now() }, ...freed.filter((entry) => entry.thread !== thread)].slice(0, KEPT_FREED)
    await mkdir(dirname(this.#deps.file), { recursive: true, mode: 0o700 })
      .then(() => writeFileAtomically(this.#deps.file, JSON.stringify({ version: 1, freed: this.#freed }), { mode: 0o600 }))
      .catch(() => undefined)
  }
}
