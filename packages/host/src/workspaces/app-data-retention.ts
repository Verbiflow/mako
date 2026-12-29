import type { OpenFiles } from "./open-files.js"
import { createHash, randomUUID } from "node:crypto"
import { join, sep } from "node:path"
import { AppKeySchema, type AppKey } from "../contracts/thread-environments.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ReclaimClass, ReclaimItem } from "../contracts/storage.js"
import { localWords } from "@mako/protocol/computer-words"
import { hostLog } from "../base/host-log.js"
import { recoveryFolder, retirementTree, visitRetirement } from "./retirement-tree.js"
import { diskFiles } from "../base/physical-files.js"
import { OpenFileIndex } from "./open-file-index.js"
import { TreeWalks, type FolderFacts } from "./tree-walks.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { lstat, readdir, rename } = diskFiles

/** How many entries a look for recent writes reads in one folder before it judges by those it read. */
const RECENT_WALK_LIMIT = 20_000
/** A folder written this recently is in use, whoever's it is. */
const RECENT_MS = 2 * 86_400_000
/** A Thread's own folder in `thread-data` holds its registered scratch too, and the retirements under way of either. */
const REGISTERED = new Set(["scratch"])
/** A folder's newest write, saved by a pass, is read again after this long even when its own entry hasn't changed. */
const RESTAMP_MS = 86_400_000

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
  openFiles: OpenFiles
  idleDays(): Promise<number>
  /**
   * Whether Mako may remove these folders by itself: it follows the person's choice for Thread scratch, off unless
   * they turn it on. Off, nothing is `now` and only their OK removes a folder. Absent, it may.
   */
  removing?(): Promise<boolean>
  /**
   * Whether the Thread's `scratch` is the registered root Thread scratch retires. One an agent made itself, by that
   * name, when registering failed is the Thread's data like any other: nothing else would ever remove it, and on
   * 2026-11-30 one held 21 GB of build output. Without it, every `scratch` is taken as registered, as before.
   */
  registered?(thread: ThreadId): boolean | Promise<boolean>
  /** Where tree walks run: the host's one walk worker, or one of this store's own. */
  walks?: TreeWalks
  now?(): number
}

class Kept extends Error {}

/**
 * One look at what's open and what's running, shared by every item judged against it. Unreadable open files leave
 * `open` unknown; running apps are read the first time an item asks, and a failed read keeps each item that asked.
 */
interface Look {
  open(path: string): Promise<OpenFileIndex | undefined>
  running(): Promise<ReadonlySet<AppKey>>
}

/** A folder to judge: a Thread's, with its parts, or one entry of a folder's app data. */
interface Candidate {
  app: AppKey
  thread?: ThreadId
  path: string
  parts: string[]
}

/** A part's newest write as a pass read it, with the part's own entry then: a pass reuses it while that entry is unchanged. */
interface Stamp {
  entry: string
  newest: number
  readAt: number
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
  readonly #walks: TreeWalks
  #pass: Promise<AppDataPass> | undefined
  readonly #stamps = new Map<string, Stamp>()

  constructor(deps: Deps) {
    this.#deps = deps
    this.#walks = deps.walks ?? new TreeWalks()
  }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  #look(): Look {
    let snapshot: Promise<OpenFileIndex | undefined> | undefined
    let root: string | undefined
    const open = (path: string) => {
      if (!snapshot || (this.#deps.openFiles.scoped && root !== path)) {
        root = path
        snapshot = this.#deps.openFiles(path).then(paths => new OpenFileIndex(paths), () => undefined)
      }
      return snapshot
    }
    let running: Promise<ReadonlySet<AppKey>> | undefined
    return { open, running: () => running ??= this.#deps.runningApps().then((apps) => new Set(apps)) }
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
    for (const item of items) sizes.set(item.id, await this.#walks.allocatedBytes(item.parts ?? [item.path]))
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
    const look = this.#look()
    const candidates: Candidate[] = []
    for (const name of names.sort()) {
      const app = AppKeySchema.safeParse(name)
      if (!app.success) continue
      const thread = ThreadIdSchema.safeParse(name)
      if (thread.success) {
        const candidate = await this.#threadCandidate(app.data, thread.data)
        if (candidate) candidates.push(candidate)
      } else for (const part of await this.#parts(join(this.#deps.root, name))) candidates.push({ app: app.data, path: part, parts: [part] })
    }
    const facts = await this.#facts(candidates, true)
    const items: ReclaimItem[] = []
    const removing = await this.#removing()
    for (const [index, candidate] of candidates.entries()) items.push(this.#offered(await this.#item(candidate, facts?.[index], look), removing))
    // A part no longer listed has no stamp to keep.
    const listed = new Set(candidates.flatMap((candidate) => candidate.parts))
    for (const part of this.#stamps.keys()) if (!listed.has(part)) this.#stamps.delete(part)
    return items
  }

  /** Removes each item a fresh look still puts within `consent`; the rest are kept, each with why. */
  async reclaim(items: readonly ReclaimItem[], consent: "now" | "approve"): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    for (const item of items) {
      try {
        const candidate = await this.#candidate(item)
        if (!candidate) throw new Kept("It is no longer there.")
        const moves = []
        for (const path of candidate.parts) {
          const aside = join(path.slice(0, path.lastIndexOf(sep)), `.app-data-retiring-${randomUUID()}`)
          moves.push({ path, aside, tree: await retirementTree(path) })
        }
        const confirm = async (current: Candidate) => {
          const look = this.#look()
          const facts = (await this.#facts([current], false))?.[0]
          const checked = await this.#item(current, facts, look)
          if (current === candidate && checked.id !== item.id) throw new Kept("The files changed since inspection.")
          const offered = this.#offered(checked, consent === "approve" || await this.#removing())
          if (offered.class === "keep" || (offered.class === "approve" && consent === "now")) throw new Kept(offered.reason)
          return look
        }
        await confirm(candidate)
        for (const { path, tree } of moves) await visitRetirement(path, tree, false)
        for (const { path, aside } of moves) await rename(path, aside)
        const moved = { ...candidate, path: candidate.thread ? candidate.path : moves[0]!.aside, parts: moves.map(move => move.aside) }
        const look = await confirm(moved)
        const open = await look.open(moved.path)
        if (!open || open.holds(item.path) || (await this.#deps.using(item.path)).length ||
          await lstat(join(moved.path, ".keep")).then(() => true, error => error.code !== "ENOENT" && error.code !== "ENOTDIR"))
          throw new Kept("The folder is open or explicitly kept.")
        for (const { path, aside, tree } of moves) {
          if (await lstat(path).then(() => true, error => error.code !== "ENOENT") || open.holds(aside) || (await this.#deps.using(aside)).length)
            throw new Kept("The folder changed during retirement.")
          await visitRetirement(aside, tree, false)
        }
        for (const { aside, tree } of moves) await visitRetirement(aside, tree, true)
        outcome.set(item.id, true)
      } catch (error) { outcome.set(item.id, error instanceof Kept ? error.message : `Kept: ${error instanceof Error ? error.message : String(error)}`) }
    }
    return outcome
  }

  async #removing(): Promise<boolean> {
    return (await this.#deps.removing?.()) ?? true
  }

  /** Off, what could go now waits for the person's OK instead: the low-disk pass and this store's own take only `now`. */
  #offered(item: ReclaimItem, removing: boolean): ReclaimItem {
    return removing || item.class !== "now" ? item : { ...item, class: "approve", reason: "Mako removes nothing here by itself; it goes when you choose to remove it." }
  }

  async #candidate(item: ReclaimItem): Promise<Candidate | undefined> {
    const relative = item.path.startsWith(`${this.#deps.root}${sep}`) ? item.path.slice(this.#deps.root.length + 1).split(sep) : []
    const app = AppKeySchema.safeParse(relative[0])
    if (!app.success) return undefined
    const thread = ThreadIdSchema.safeParse(relative[0])
    let candidate: Candidate | undefined
    if (thread.success && relative.length === 1) candidate = await this.#threadCandidate(app.data, thread.data)
    else if (!thread.success && relative.length === 2 && !recoveryFolder(relative[1]!) && await lstat(item.path).then(() => true, () => false)) candidate = { app: app.data, path: item.path, parts: [item.path] }
    return candidate
  }

  /** The folder's own entries, never its registered scratch or a retirement under way. */
  async #parts(folder: string, thread?: ThreadId): Promise<string[]> {
    const info = await lstat(folder)
    if (!info.isDirectory() || info.isSymbolicLink()) return []
    const scratchRegistered = thread === undefined || (await this.#deps.registered?.(thread)) !== false
    const registered = (name: string) => REGISTERED.has(name) && scratchRegistered
    return (await readdir(folder)).filter((name) => !registered(name) && !recoveryFolder(name) && name !== ".keep" && name !== ".DS_Store").sort().map((name) => join(folder, name))
  }

  async #threadCandidate(app: AppKey, thread: ThreadId): Promise<Candidate | undefined> {
    const path = join(this.#deps.root, thread)
    const parts = await this.#parts(path, thread)
    return parts.length ? { app, thread, path, parts } : undefined
  }

  /**
   * Every candidate's facts in one answer from the walk worker, or none if it couldn't answer, which keeps them all.
   * `saved`, for a pass: a part's newest write is reused while its own entry is unchanged and the reading is under a
   * day old. A write deep inside changes no entry above it, so what a pass shows can be that late, but nothing is
   * removed on it: a removal (`reclaim`) reads every part again. Each pass read every entry of 3,700 folders.
   */
  async #facts(candidates: readonly Candidate[], saved: boolean): Promise<FolderFacts[] | undefined> {
    if (!candidates.length) return []
    const now = this.#now()
    const reused = (part: string) => {
      const stamp = saved ? this.#stamps.get(part) : undefined
      return stamp && now - stamp.readAt < RESTAMP_MS ? { entry: stamp.entry, newest: stamp.newest } : undefined
    }
    const asked = candidates.map((candidate) => ({ path: candidate.path, parts: candidate.parts.map((part) => ({ path: part, saved: reused(part) })) }))
    const facts = await this.#walks.folders(asked, RECENT_WALK_LIMIT).catch(() => undefined)
    if (saved && facts) for (const [index, candidate] of candidates.entries()) {
      for (const [at, part] of candidate.parts.entries()) {
        const read = facts[index]?.parts[at]
        if (read && "walked" in read && read.walked) this.#stamps.set(part, { entry: read.entry, newest: read.newest, readAt: now })
      }
    }
    return facts
  }

  async #item(candidate: Candidate, facts: FolderFacts | undefined, look: Look): Promise<ReclaimItem> {
    const item = await (candidate.thread === undefined ? this.#folderItem(candidate.app, candidate.path, facts, look) : this.#threadItem(candidate.app, candidate.thread, candidate.parts, facts, look))
    // Consent follows the parts that were offered, even if another pass refreshed the cache.
    const entries = facts?.parts.map(part => "entry" in part ? part.entry : null)
    const generation = createHash("sha256").update(JSON.stringify([candidate.parts, entries])).digest("hex")
    return { ...item, id: item.id + ":" + generation }
  }

  async #threadItem(app: AppKey, thread: ThreadId, parts: string[], facts: FolderFacts | undefined, look: Look): Promise<ReclaimItem> {
    const path = join(this.#deps.root, thread)
    const known = this.#deps.known(thread)
    const item: ReclaimItem = {
      id: `app-data:${path}`, store: "app-data", path, label: this.#deps.title(thread) ?? (known ? `Thread ${thread}` : "A Thread no longer listed"),
      thread, bytes: null, class: "keep", reason: "", parts,
    }
    const judged = await this.#judge(path, facts, look, async () => {
      if (!known) return ["approve", localWords("Its Thread is no longer listed on this Mac.")]
      if ((await look.running()).has(app)) throw new Kept("The Thread's app is running.")
      const owner = this.#deps.owner(thread)
      if (!owner) throw new Kept("The Thread is active, elsewhere, or its state is unknown.")
      if (this.#deps.archived(thread)) return ["now", "The Thread is archived."]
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

  async #folderItem(app: AppKey, path: string, facts: FolderFacts | undefined, look: Look): Promise<ReclaimItem> {
    const whose = this.#deps.whose(app)
    const name = path.slice(path.lastIndexOf(sep) + 1)
    const item: ReclaimItem = { id: `app-data:${path}`, store: "app-data", path, label: `${name}, in ${whose ?? "a folder's app data"}`, ...(whose && { project: whose }), bytes: null, class: "keep", reason: "" }
    const judged = await this.#judge(path, facts, look, async () => {
      if ((await look.running()).has(app)) throw new Kept("The folder's app is running.")
      return ["approve", "A folder's app data, shared by every Thread working there."]
    })
    return { ...item, ...judged, usedAt: judged.newest || undefined }
  }

  /** The guards in order, the first that holds keeping the folder; what the file system says is in `facts`. */
  async #judge(path: string, facts: FolderFacts | undefined, look: Look, classify: () => Promise<[ReclaimClass, string]>): Promise<{ class: ReclaimClass; reason: string; newest: number }> {
    let newest = 0
    try {
      if (!facts || facts.real === null) throw new Error("The folder's facts couldn't be read.")
      if (facts.real !== path) throw new Kept("The folder is a link.")
      if (facts.keep) throw new Kept("Explicitly kept.")
      const open = await look.open(path)
      if (!open) throw new Kept("Open-file inspection is unavailable.")
      if (open.holds(path) || (await this.#deps.using(path)).length)
        throw new Kept("A provider, terminal or process has it open.")
      for (const part of facts.parts) {
        if ("error" in part) throw new Error(part.error)
        newest = Math.max(newest, part.newest)
      }
      if (this.#now() - newest < RECENT_MS) throw new Kept("Written in the last two days.")
      const [verdict, reason] = await classify()
      return { class: verdict, reason, newest }
    } catch (error) {
      return { class: "keep", reason: error instanceof Kept ? error.message : "A guard could not be read; it is kept.", newest }
    }
  }

}

/** What a pass removed by itself, and what a fresh look kept. */
interface AppDataPass {
  removed: number
  freedBytes: number
  kept: number
}
