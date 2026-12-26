import { mkdir, readFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { FOOTPRINT_PARTS, type FootprintParts, type ThreadFootprint } from "../contracts/thread-footprint.js"
import type { FolderFootprint } from "./tree-walks.js"

/** How often the pass looks: the disk watch's cadence (`DISK_EVERY_MS`). */
export const FOOTPRINT_PASS_MS = 10 * 60_000
/** Threads never measured that one pass takes up, so a first start walks a few at a time. */
const BACKLOG_PER_PASS = 12
/** How many of a Thread's biggest folders are kept, across its parts. */
const LARGEST = 3

const PartsSchema = z.lazy(() => z.object({ scratch: z.number(), data: z.number(), worktree: z.number() }).strict())
const EntrySchema = z.lazy(() => z.object({
  thread: ThreadIdSchema, bytes: z.number(), parts: PartsSchema, largest: z.array(z.object({ path: z.string(), bytes: z.number() })).max(LARGEST),
  measuredAt: z.number(),
}).strict())
const StateSchema = z.lazy(() => z.object({ version: z.literal(1), threads: z.array(EntrySchema) }).strict())
type Entry = z.infer<typeof EntrySchema>
/** What's kept, by Thread. */
type State = Map<ThreadId, Entry>

/** Where a Thread's own files are on this device; a part it has none of is absent. */
export type FootprintRoots = Partial<Record<keyof FootprintParts, string>>

interface Deps {
  /** Host-owned, beside the scratch registries: what each Thread was measured at, so a restart starts from it. */
  file: string
  /** Every Thread with a root of its own here: its registered scratch or data, or a worktree Mako made for it. */
  threads(): Promise<ThreadId[]>
  roots(thread: ThreadId): FootprintRoots
  /** Threads with a turn at work now: only they write, so only they're measured again. */
  working(): ThreadId[]
  title?(thread: ThreadId): string | undefined
  measure(path: string, skip: readonly string[]): Promise<FolderFootprint>
  now?(): number
}

/**
 * Each Thread's own footprint on this device: its scratch, its data folder and its worktree's files without Git's
 * metadata, attributed to the Thread whose root it is. Never a Fin's in its lead's: each counts what it wrote.
 *
 * A pass every `FOOTPRINT_PASS_MS` measures only the Threads at work now or at the last pass (a turn that just ended
 * wrote until it did), plus a few never measured and any marked `changed` (a removal). A quiet Thread costs nothing.
 * Each walk runs on the tree-walk worker; what it found is kept in `file`, so a restart measures nothing again.
 */
export class ThreadFootprints {
  readonly #deps: Deps
  #state: State | undefined
  #pass: Promise<void> | undefined
  /** At work at the last pass: measured once more after their turn ends. */
  #working = new Set<ThreadId>()
  readonly #dirty = new Set<ThreadId>()

  constructor(deps: Deps) { this.#deps = deps }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  async #load(): Promise<State> {
    if (this.#state) return this.#state
    const text = await readFile(this.#deps.file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    const parsed = text === null ? undefined : StateSchema.safeParse(JSON.parse(text))
    if (parsed && !parsed.success) hostWarn("storage", "thread footprints were unreadable; measuring again", { file: this.#deps.file })
    this.#state = new Map(parsed?.success ? parsed.data.threads.map((entry) => [entry.thread, entry]) : [])
    return this.#state
  }

  async #save(state: State): Promise<void> {
    await mkdir(dirname(this.#deps.file), { recursive: true, mode: 0o700 })
    await writeFileAtomically(this.#deps.file, JSON.stringify({ version: 1, threads: [...state.values()] }), { mode: 0o600 })
  }

  /** One pass at a time; a second asker shares it. */
  pass(): Promise<void> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<void> {
    const started = performance.now()
    const state = await this.#load()
    const working = new Set(this.#deps.working())
    const known = await this.#deps.threads()
    const unmeasured = known.filter((thread) => !state.has(thread)).slice(0, BACKLOG_PER_PASS)
    const due = new Set([...working, ...this.#working, ...this.#dirty, ...unmeasured])
    this.#working = working
    this.#dirty.clear()
    let measured = 0
    for (const thread of due) {
      const entry = await this.#measure(thread).catch((error) => {
        hostWarn("storage", "a Thread's footprint could not be measured", { thread, error: errorMessage({ error }) })
        return undefined
      })
      if (!entry) continue
      measured += 1
      state.set(thread, entry)
    }
    // A Thread with no root left here (removed, moved away) is forgotten, and measured afresh if it comes back.
    const present = new Set(known)
    let forgot = 0
    for (const thread of state.keys()) if (!present.has(thread) && state.delete(thread)) forgot += 1
    if (measured || forgot) await this.#save(state)
    if (measured) hostLog("storage", "measured Thread footprints", { measured, known: known.length, ms: Math.round(performance.now() - started) })
  }

  async #measure(thread: ThreadId): Promise<Entry> {
    const roots = this.#deps.roots(thread)
    const parts: FootprintParts = { scratch: 0, data: 0, worktree: 0 }
    const largest: Entry["largest"] = []
    for (const part of FOOTPRINT_PARTS) {
      const root = roots[part]
      if (!root) continue
      const found = await this.#deps.measure(root, part === "worktree" ? [".git"] : [])
      parts[part] = found.bytes
      largest.push(...found.largest)
    }
    largest.sort((a, b) => b.bytes - a.bytes)
    return { thread, bytes: parts.scratch + parts.data + parts.worktree, parts, largest: largest.slice(0, LARGEST), measuredAt: this.#now() }
  }

  /** Something removed some of the Thread's files: its next pass measures it again. */
  changed(thread: ThreadId): void {
    this.#dirty.add(thread)
  }

  /** Every measured Thread's footprint, biggest first. */
  async list(): Promise<ThreadFootprint[]> {
    const state = await this.#load()
    return [...state.values()]
      .map((entry) => {
        const title = this.#deps.title?.(entry.thread)
        return { ...entry, ...title !== undefined && { title } }
      })
      .sort((a, b) => b.bytes - a.bytes)
  }
}
