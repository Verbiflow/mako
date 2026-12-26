import { mkdir, readFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { FOOTPRINT_PARTS, FOOTPRINT_REARM_SHARE, footprintAgentLine, footprintStep, type FootprintCrossing, type FootprintParts, type ThreadFootprint } from "../contracts/thread-footprint.js"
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
  measuredAt: z.number(), step: z.number().default(0),
  /** The line its agent hears on its next turn, kept until a turn takes it. */
  line: z.string().max(4_000).optional(),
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
  /** A Fin closed or a Thread archived: its agent isn't told, only the person. */
  ended?(thread: ThreadId): boolean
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
 *
 * A Thread that reaches a step (`footprintStep`: 20 GB, then each doubling) is a crossing once: the step is kept with
 * its footprint before the pass answers, so neither another write nor a restart says it again. One already over a step
 * when first measured, and quiet, is taken as it stands, so a first start doesn't announce every big Thread at once.
 *
 * The agent that wrote the files hears one line on its next turn (`notices`), only when it was at work and isn't
 * finished: never the Thread that started it, a sibling, or an idle or finished Fin. The line is kept until a turn takes
 * it, so a restart neither loses nor repeats it.
 */
export class ThreadFootprints {
  readonly #deps: Deps
  /** What's kept, read once: every reader shares the one map. */
  #state: Promise<State> | undefined
  #pass: Promise<FootprintCrossing[]> | undefined
  /** At work at the last pass: measured once more after their turn ends. */
  #working = new Set<ThreadId>()
  readonly #dirty = new Set<ThreadId>()
  /** Saves in order, so an older snapshot never lands after a newer one. */
  #saving: Promise<void> = Promise.resolve()

  constructor(deps: Deps) { this.#deps = deps }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  #load(): Promise<State> {
    this.#state ??= this.#read().catch((error) => {
      this.#state = undefined
      throw error
    })
    return this.#state
  }

  async #read(): Promise<State> {
    const text = await readFile(this.#deps.file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    const kept = text === null ? [] : keptEntries(text)
    if (!kept) hostWarn("storage", "thread footprints were unreadable; measuring again", { file: this.#deps.file })
    return new Map((kept ?? []).map((entry) => [entry.thread, entry]))
  }

  #save(state: State): Promise<void> {
    const text = JSON.stringify({ version: 1, threads: [...state.values()] })
    const write = this.#saving.then(async () => {
      await mkdir(dirname(this.#deps.file), { recursive: true, mode: 0o700 })
      await writeFileAtomically(this.#deps.file, text, { mode: 0o600 })
    })
    this.#saving = write.catch(() => undefined)
    return write
  }

  /** One pass at a time; a second asker shares it. It answers the Threads that reached a step they weren't told of. */
  pass(): Promise<FootprintCrossing[]> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<FootprintCrossing[]> {
    const started = performance.now()
    const state = await this.#load()
    const working = new Set(this.#deps.working())
    const known = await this.#deps.threads()
    const unmeasured = known.filter((thread) => !state.has(thread)).slice(0, BACKLOG_PER_PASS)
    const due = new Set([...working, ...this.#working, ...this.#dirty, ...unmeasured])
    const worked = new Set([...working, ...this.#working])
    this.#working = working
    this.#dirty.clear()
    let measured = 0
    const crossings: FootprintCrossing[] = []
    for (const thread of due) {
      const entry = await this.#measure(thread).catch((error) => {
        hostWarn("storage", "a Thread's footprint could not be measured", { thread, error: errorMessage({ error }) })
        return undefined
      })
      if (!entry) continue
      measured += 1
      const before = state.get(thread), reached = footprintStep(entry.bytes)
      // A Thread that cleaned up well under the step it heard of can hear of it again if it grows back.
      let step = before && entry.bytes >= before.step * FOOTPRINT_REARM_SHARE ? before.step : Math.min(before?.step ?? 0, reached)
      // A line not yet heard stays, unless a newer one replaces it.
      let line = before?.line
      if (reached > step) {
        step = reached
        const told = worked.has(thread) && this.#deps.ended?.(thread) !== true
        if (told) line = footprintAgentLine({ ...entry, step })
        if (before || worked.has(thread)) crossings.push({ footprint: this.#footprint({ ...entry, step }), told })
      }
      state.set(thread, { ...entry, step, ...line !== undefined && { line } })
    }
    // A Thread with no root left here (removed, moved away) is forgotten, and measured afresh if it comes back.
    const present = new Set(known)
    let forgot = 0
    for (const thread of state.keys()) if (!present.has(thread) && state.delete(thread)) forgot += 1
    if (measured || forgot) await this.#save(state)
    if (measured) hostLog("storage", "measured Thread footprints", { measured, known: known.length, crossed: crossings.length, ms: Math.round(performance.now() - started) })
    return crossings
  }

  /** The footprint as a reader sees it: the line is its agent's alone. */
  #footprint(entry: Entry): ThreadFootprint {
    const title = this.#deps.title?.(entry.thread)
    const { thread, bytes, parts, largest, measuredAt, step } = entry
    return { thread, bytes, parts, largest, measuredAt, step, ...title !== undefined && { title } }
  }

  /**
   * What the Thread's turn that starts now hears of its storage: its line once, through Mako's note, which every
   * harness's prompt carries (`makoNote`'s notices). Taken as it's read: the turn after hears nothing.
   */
  async notices(thread: ThreadId): Promise<string[]> {
    const state = await this.#load()
    const entry = state.get(thread)
    if (entry?.line === undefined) return []
    const { line, ...rest } = entry
    state.set(thread, rest)
    await this.#save(state).catch((error) => hostWarn("storage", "a heard storage line could not be saved", { thread, error: errorMessage({ error }) }))
    return [line]
  }

  async #measure(thread: ThreadId): Promise<Omit<Entry, "step" | "line">> {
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
    return [...state.values()].map((entry) => this.#footprint(entry)).sort((a, b) => b.bytes - a.bytes)
  }
}

/** What the file keeps; undefined for a torn or hand-edited one, which the next passes measure again. */
function keptEntries(text: string): Entry[] | undefined {
  try {
    const parsed = StateSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data.threads : undefined
  } catch {
    return undefined
  }
}
