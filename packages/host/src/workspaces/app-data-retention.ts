import { randomUUID } from "node:crypto"
import { lstat, readdir, realpath, rename, rm } from "node:fs/promises"
import { join, sep } from "node:path"
import { AppKeySchema, type AppKey } from "../contracts/thread-environments.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ReclaimClass, ReclaimItem } from "../contracts/storage.js"
import { localWords } from "@mako/protocol/computer-words"
import { hostLog } from "../base/host-log.js"
import { OpenFileIndex } from "./open-file-index.js"

/** How many entries a look for recent writes reads in one folder before it judges by those it read. */
const RECENT_WALK_LIMIT = 20_000
/** A folder written this recently is in use, whoever's it is. */
const RECENT_MS = 2 * 86_400_000
/** A Thread's own folder in `thread-data` holds its registered scratch too, and the retirements under way of either. */
const REGISTERED = new Set(["scratch"])
const RETIRING = /^\.(?:scratch|data|app-data)-retiring-/
/**
 * How old a look at open files and running apps may be when an item is removed against it. Removing many items used to
 * run lsof once for each: a person's OK for the 3,000 entries of one folder's app data was 3,000 runs.
 */
const FRESH_LOOK_MS = 5_000

interface Deps {
  /** `<shared>/thread-data`: one folder per app key, a Thread's or a folder's. */
  root: string
  title(thread: ThreadId): string | undefined
  /** Known Threads only: an unknown id is a Thread this Mac no longer lists. */
  known(thread: ThreadId): boolean
  owner(thread: ThreadId): { quietAt: number; finishedAt?: number } | undefined
  archived(thread: ThreadId): boolean
  fin(thread: ThreadId): boolean
  /** Fins only: every Apex above it closed or archived. */
  ancestorsClosed(thread: ThreadId): boolean
  /** Who a folder's app key belongs to, in words. */
  whose(app: AppKey): string | undefined
  /** Every app running now, read once per look; unreadable throws, and each folder it would decide is kept. */
  runningApps(): Promise<readonly AppKey[]>
  using(path: string): Promise<string[]>
  /** A complete open-file snapshot; rejection is unknown, not an empty list. */
  openFiles(): Promise<string[]>
  idleDays(): Promise<number>
  /**
   * Whether the Thread's `scratch` is the registered root Thread scratch retires. One an agent made itself, by that
   * name, when registering failed is the Thread's data like any other: nothing else would ever remove it, and on
   * 2026-11-30 one held 21 GB of build output. Without it, every `scratch` is taken as registered, as before.
   */
  registered?(thread: ThreadId): boolean
  now?(): number
}

class Kept extends Error {}

/**
 * One look at what's open and what's running, shared by every item judged against it. Unreadable open files leave
 * `open` unknown; running apps are read the first time an item asks, and a failed read keeps each item that asked.
 */
interface Look {
  at: number
  open: OpenFileIndex | undefined
  running(): Promise<ReadonlySet<AppKey>>
}

/**
 * What Fins left in `thread-data/<app key>` before Thread scratch had a root of its own (#732, #759): the folder was
 * `MAKO_THREAD_DATA_DIR`, and Mako's own AGENTS.md sent scratch checkouts, benches and packaged builds there. Nothing
 * registered it, so nothing ever removed any: on one Mac it held 175 GB. A Thread's folder goes, all but its registered
 * scratch, once the Thread is archived, or is a Fin that finished under closed Apexes and stayed quiet; a finished
 * personal Thread's, a Thread this Mac no longer lists, and each folder of a project's shared app data go only when the
 * person agrees. Whatever is open, running, written in the last two days or holds a `.keep` stays.
 */
export class AppDataRetention {
  readonly store = "app-data"
  readonly #deps: Deps
  #pass: Promise<AppDataPass> | undefined

  constructor(deps: Deps) { this.#deps = deps }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  /** What's open now, and what's running, read once for every item judged against it: each folder read every app's records. */
  async #look(): Promise<Look> {
    const open = await this.#deps.openFiles().then((paths) => new OpenFileIndex(paths), () => undefined)
    let running: Promise<ReadonlySet<AppKey>> | undefined
    return { at: performance.now(), open, running: () => running ??= this.#deps.runningApps().then((apps) => new Set(apps)) }
  }

  /**
   * Removes what is expendable now (`now`) by itself, each item looked at again first; what needs the person's OK
   * waits for them. The store had no pass of its own, so its `now` went only when the disk ran low or the person chose
   * it: on 2026-12-01 one Mac kept 4.6 GB of archived Threads' folders after the update that classed them.
   */
  run(): Promise<AppDataPass> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<AppDataPass> {
    const started = performance.now()
    const items = (await this.items()).filter((item) => item.class === "now")
    const pass: AppDataPass = { removed: 0, freedBytes: 0, kept: 0 }
    if (!items.length) return pass
    const sizes = new Map<string, number>()
    for (const item of items) sizes.set(item.id, await allocatedBytes(item.parts ?? [item.path]))
    const outcome = await this.reclaim(items, "now")
    const kept: string[] = []
    for (const item of items) {
      const result = outcome.get(item.id)
      if (result === true) { pass.removed++; pass.freedBytes += sizes.get(item.id) ?? 0 }
      else { pass.kept++; kept.push(result ?? "unknown") }
    }
    if (pass.removed || pass.kept) hostLog("thread-data", "Threads' old data folders removed", {
      removed: pass.removed, freed: pass.freedBytes, kept: pass.kept, ...(kept.length && { why: [...new Set(kept)].join("; ") }), ms: Math.round(performance.now() - started),
    })
    return pass
  }

  async items(): Promise<ReclaimItem[]> {
    const names = await readdir(this.#deps.root).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error })
    // Open files are listed only when there is a folder to judge: the hourly pass of an idle host starts no process.
    if (!names.some((name) => AppKeySchema.safeParse(name).success)) return []
    const look = await this.#look()
    const items: ReclaimItem[] = []
    for (const name of names.sort()) {
      const app = AppKeySchema.safeParse(name)
      if (!app.success) continue
      const thread = ThreadIdSchema.safeParse(name)
      if (thread.success) {
        const item = await this.#threadItem(app.data, thread.data, look)
        if (item) items.push(item)
      } else for (const part of await this.#parts(join(this.#deps.root, name))) items.push(await this.#folderItem(app.data, part, look))
    }
    return items
  }

  /** Removes each item a fresh look still puts within `consent`; the rest are kept, each with why. */
  async reclaim(items: readonly ReclaimItem[], consent: "now" | "approve"): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    let look: Look | undefined
    for (const item of items) {
      try {
        if (!look || performance.now() - look.at > FRESH_LOOK_MS) look = await this.#look()
        const current = await this.#current(item, look)
        if (!current) throw new Kept("It is no longer there.")
        if (current.class === "keep" || (current.class === "approve" && consent === "now")) throw new Kept(current.reason)
        for (const part of current.parts ?? [current.path]) await this.#remove(part)
        outcome.set(item.id, true)
      } catch (error) { outcome.set(item.id, error instanceof Kept ? error.message : `Kept: ${error instanceof Error ? error.message : String(error)}`) }
    }
    return outcome
  }

  async #current(item: ReclaimItem, look: Look): Promise<ReclaimItem | undefined> {
    const relative = item.path.startsWith(`${this.#deps.root}${sep}`) ? item.path.slice(this.#deps.root.length + 1).split(sep) : []
    const app = AppKeySchema.safeParse(relative[0])
    if (!app.success) return undefined
    const thread = ThreadIdSchema.safeParse(relative[0])
    if (thread.success && relative.length === 1) return this.#threadItem(app.data, thread.data, look)
    if (!thread.success && relative.length === 2) {
      const present = await lstat(item.path).then(() => true, () => false)
      return present ? this.#folderItem(app.data, item.path, look) : undefined
    }
    return undefined
  }

  /** The folder's own entries, never its registered scratch or a retirement under way. */
  async #parts(folder: string, thread?: ThreadId): Promise<string[]> {
    const info = await lstat(folder)
    if (!info.isDirectory() || info.isSymbolicLink()) return []
    const registered = (name: string) => REGISTERED.has(name) && (thread === undefined || this.#deps.registered?.(thread) !== false)
    return (await readdir(folder)).filter((name) => !registered(name) && !RETIRING.test(name) && name !== ".keep" && name !== ".DS_Store").sort().map((name) => join(folder, name))
  }

  async #threadItem(app: AppKey, thread: ThreadId, look: Look): Promise<ReclaimItem | undefined> {
    const path = join(this.#deps.root, thread)
    const parts = await this.#parts(path, thread)
    if (!parts.length) return undefined
    const known = this.#deps.known(thread)
    const item: ReclaimItem = {
      id: `app-data:${path}`, store: "app-data", path, label: this.#deps.title(thread) ?? (known ? `Thread ${thread}` : "A Thread no longer listed"),
      thread, bytes: null, class: "keep", reason: "", parts,
    }
    const judged = await this.#judge(path, parts, look, async () => {
      if (!known) return ["approve", localWords("Its Thread is no longer listed on this Mac.")]
      if ((await look.running()).has(app)) throw new Kept("The Thread's app is running.")
      const owner = this.#deps.owner(thread)
      if (this.#deps.archived(thread)) return ["now", "The Thread is archived."]
      if (!owner) throw new Kept("The Thread is active, elsewhere, or its state is unknown.")
      item.usedAt = owner.quietAt
      const days = await this.#deps.idleDays()
      const quiet = this.#now() - owner.quietAt >= days * 86_400_000
      if (this.#deps.fin(thread)) {
        if (owner.finishedAt === undefined) throw new Kept("The Fin hasn't finished.")
        if (!this.#deps.ancestorsClosed(thread)) return ["approve", "The Fin finished; an Apex above it is still open."]
        return quiet ? ["now", `The Fin finished and has been quiet for ${days} days.`] : ["approve", `The Fin finished; it hasn't been quiet for ${days} days.`]
      }
      return owner.finishedAt !== undefined && quiet ? ["approve", `Quiet for ${days} days, not archived.`] : ["approve", "Not archived."]
    })
    return { ...item, ...judged, usedAt: Math.max(item.usedAt ?? 0, judged.newest) || undefined }
  }

  async #folderItem(app: AppKey, path: string, look: Look): Promise<ReclaimItem> {
    const whose = this.#deps.whose(app)
    const name = path.slice(path.lastIndexOf(sep) + 1)
    const item: ReclaimItem = { id: `app-data:${path}`, store: "app-data", path, label: `${name}, in ${whose ?? "a folder's app data"}`, ...(whose && { project: whose }), bytes: null, class: "keep", reason: "" }
    const judged = await this.#judge(path, [path], look, async () => {
      if ((await look.running()).has(app)) throw new Kept("The folder's app is running.")
      return ["approve", "A folder's app data, shared by every Thread working there."]
    })
    return { ...item, ...judged, usedAt: judged.newest || undefined }
  }

  async #judge(path: string, parts: string[], look: Look, classify: () => Promise<[ReclaimClass, string]>): Promise<{ class: ReclaimClass; reason: string; newest: number }> {
    let newest = 0
    try {
      if (await realpath(path) !== path) throw new Kept("The folder is a link.")
      if (await lstat(join(path, ".keep")).then(() => true, () => false)) throw new Kept("Explicitly kept.")
      if (!look.open) throw new Kept("Open-file inspection is unavailable.")
      if (look.open.holds(path) || (await this.#deps.using(path)).length)
        throw new Kept("A provider, terminal or process has it open.")
      for (const part of parts) newest = Math.max(newest, await newestWrite(part))
      if (this.#now() - newest < RECENT_MS) throw new Kept("Written in the last two days.")
      const [verdict, reason] = await classify()
      return { class: verdict, reason, newest }
    } catch (error) {
      return { class: "keep", reason: error instanceof Kept ? error.message : "A guard could not be read; it is kept.", newest }
    }
  }

  async #remove(path: string): Promise<void> {
    const parent = path.slice(0, path.lastIndexOf(sep))
    const info = await lstat(path)
    const aside = join(parent, `.app-data-retiring-${randomUUID()}`)
    await rename(path, aside)
    const moved = await lstat(aside)
    if (moved.ino !== info.ino || moved.dev !== info.dev) throw new Kept("The folder changed as it was removed; it is kept aside for review.")
    // Links inside are removed as links, never followed.
    await rm(aside, { recursive: true, force: false })
  }
}

/** What a pass removed by itself, and what a fresh look kept. */
export interface AppDataPass {
  removed: number
  freedBytes: number
  kept: number
}

/** Allocated bytes of the trees at `paths`, as `du` counts them; links are not followed. */
async function allocatedBytes(paths: readonly string[]): Promise<number> {
  let total = 0
  const queue = [...paths]
  while (queue.length) {
    const path = queue.pop()!
    const info = await lstat(path).catch(() => undefined)
    if (!info) continue
    total += info.blocks * 512
    if (info.isDirectory()) for (const name of await readdir(path).catch((): string[] => [])) queue.push(join(path, name))
  }
  return total
}

/** The newest modification time in a tree, reading at most `RECENT_WALK_LIMIT` entries; links are not followed. */
async function newestWrite(path: string): Promise<number> {
  const info = await lstat(path)
  let newest = info.mtimeMs, read = 0
  if (!info.isDirectory()) return newest
  const queue = [path]
  while (queue.length && read < RECENT_WALK_LIMIT) {
    const folder = queue.shift()!
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (++read > RECENT_WALK_LIMIT) break
      const child = join(folder, entry.name)
      const stat = await lstat(child).catch(() => undefined)
      if (!stat) continue
      newest = Math.max(newest, stat.mtimeMs)
      if (entry.isDirectory()) queue.push(child)
    }
  }
  return newest
}
