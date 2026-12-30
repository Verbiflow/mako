import { mkdir, readdir, readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { diskFiles } from "../base/physical-files.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { FOOTPRINT_PARTS, FOOTPRINT_REARM_SHARE, footprintAgentLine, footprintStep, type FootprintCrossing, type FootprintParts, type ThreadFootprint } from "../contracts/thread-footprint.js"
import { fileStamp, footprintStamp } from "./footprint-stamp.js"
import type { MeasuredFootprint } from "./tree-walks.js"

/** How often the pass looks: the disk watch's cadence (`DISK_EVERY_MS`). */
export const FOOTPRINT_PASS_MS = 10 * 60_000
const MAX_AGE = 24 * 60 * 60_000
const RETRY_PARTIAL = 60 * 60_000
/** Rotate inexpensive metadata checks independently of the smaller budget for recursive walks. */
const PROBES_PER_PASS = 64
const BACKLOG_PER_PASS = 12
/** How many of a Thread's biggest folders are kept, across its parts. */
const LARGEST = 3

const PartsSchema = z.lazy(() => z.object({ scratch: z.number(), data: z.number(), worktree: z.number() }).strict())
const EntrySchema = z.lazy(() => z.object({
  thread: ThreadIdSchema, bytes: z.number(), parts: PartsSchema, largest: z.array(z.object({ path: z.string(), bytes: z.number() })).max(LARGEST),
  sharing: z.object({ covered: z.number(), privateBytes: z.number() }).optional(),
  partial: z.boolean().optional(), logical: z.number().optional(), lengths: z.boolean().optional(),
  stamp: z.string().optional(), measuredAt: z.number(), step: z.number().default(0),
  /** The line its agent hears on its next turn, kept until a turn takes it. */
  line: z.string().max(4_000).optional(),
}).strict())
const StateSchema = z.lazy(() => z.object({ version: z.literal(1), threads: z.array(EntrySchema) }).strict())
type Entry = z.infer<typeof EntrySchema>
/** What's kept, by Thread. */
type State = Map<ThreadId, Entry>

/** Where a Thread's own files are on this device; a part it has none of is absent. */
export type FootprintRoots = Partial<Record<keyof FootprintParts, string>>

/** A registry may not exist yet. Any other read failure must abort the pass before pruning cached owners. */
export async function footprintOwners(shared: string): Promise<Set<ThreadId>> {
  const owners = new Set<ThreadId>()
  for (const registry of ["scratch-owners", "thread-data-owners"]) {
    const names = await readdir(join(shared, registry)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return []
    })
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      const thread = ThreadIdSchema.safeParse(name.slice(0, -5))
      if (thread.success) owners.add(thread.data)
    }
  }
  return owners
}

interface Deps {
  /** Host-owned, beside the scratch registries: what each Thread was measured at, so a restart starts from it. */
  file: string
  /** Every Thread with a root of its own here: its registered scratch or data, or a worktree Mako made for it. */
  threads(): Promise<ThreadId[]>
  roots(thread: ThreadId): FootprintRoots
  /** Threads with a turn at work now: measure them every pass. */
  working(): ThreadId[]
  /** A Fin closed or a Thread archived: its agent isn't told, only the person. */
  ended?(thread: ThreadId): boolean
  title?(thread: ThreadId): string | undefined
  measure(roots: FootprintRoots): Promise<MeasuredFootprint>
  now?(): number
}

/** Only inspect immediate children of current roots. A saved path may belong to an old checkout. */
async function stamp(roots: FootprintRoots, largest: Entry["largest"]): Promise<string | undefined> {
  const paths = FOOTPRINT_PARTS.map((part) => roots[part])
  const facts = new Map<string, string>()
  const folders = new Set<string>()
  for (const path of [...paths, ...largest.map((entry) => entry.path)]) {
    if (!path) continue
    if (!paths.includes(path) && !folders.has(dirname(path))) {
      if (facts.get(dirname(path)) !== "missing") return undefined
      facts.set(path, "missing")
      continue
    }
    try {
      const info = await diskFiles.lstat(path, { bigint: true })
      facts.set(path, fileStamp(info))
      if (paths.includes(path) && info.isDirectory() && !info.isSymbolicLink()) folders.add(path)
    } catch (error) {
      facts.set(path, error instanceof Error && "code" in error && error.code === "ENOENT" ? "missing" : "unreadable")
    }
  }
  return footprintStamp(roots, facts, largest)
}

function expired(entry: Entry, now: number): boolean {
  return !entry.stamp || now < entry.measuredAt || now - entry.measuredAt >= MAX_AGE
}

/**
 * Each Thread's own footprint on this device: its scratch, its data folder and its worktree's files without Git's
 * metadata, attributed to the Thread whose root it is. Never a Fin's in its lead's: each counts what it wrote.
 *
 * A pass every `FOOTPRINT_PASS_MS` measures the Threads at work now or at the last pass (a turn that just ended
 * wrote until it did), plus removals and a bounded share of quiet Threads needing a fresh estimate.
 * Each walk runs on the tree-walk worker; what it found is kept in `file`, so a restart can reuse recent estimates.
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
  #probe = 0
  #backlog = 0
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
    const worked = new Set([...working, ...this.#working])
    this.#working = working
    const present = new Set(known)
    const due = new Set([...worked].filter((thread) => present.has(thread)))
    const now = this.#now()
    let invalidated = 0
    for (const thread of this.#dirty) {
      if (!present.has(thread)) this.#dirty.delete(thread)
      const entry = state.get(thread)
      if (entry?.stamp) {
        delete entry.stamp
        invalidated++
      }
    }
    for (let i = 0; i < Math.min(known.length, PROBES_PER_PASS); i++) {
      const thread = known[this.#probe % known.length]!
      this.#probe = (this.#probe + 1) % known.length
      const entry = state.get(thread)
      if (!entry || due.has(thread) || expired(entry, now)) continue
      if (await stamp(this.#deps.roots(thread), entry.largest) !== entry.stamp) {
        delete entry.stamp
        invalidated++
      }
    }
    // Resume after the last attempt, even when the worker failed or the same trees always hit the limit.
    let budget = BACKLOG_PER_PASS
    for (let i = 0; i < known.length && budget; i++) {
      const thread = known[this.#backlog % known.length]!
      this.#backlog = (this.#backlog + 1) % known.length
      if (due.has(thread)) continue
      const entry = state.get(thread)
      if (!entry || expired(entry, now) || (entry.partial && now - entry.measuredAt >= RETRY_PARTIAL)) {
        due.add(thread)
        budget--
      }
    }
    let measured = 0
    const crossings: FootprintCrossing[] = []
    for (const thread of due) {
      this.#dirty.delete(thread)
      const entry = await this.#measure(thread).catch((error) => {
        hostWarn("storage", "a Thread's footprint could not be measured", { thread, error: errorMessage({ error }) })
        return undefined
      })
      // A turn could have taken the pending line while the worker was running.
      const before = state.get(thread)
      if (!entry || this.#dirty.has(thread)) {
        if (before?.stamp) {
          delete before.stamp
          invalidated++
        }
        continue
      }
      measured += 1
      const reached = footprintStep(entry.bytes)
      // A Thread that cleaned up well under the step it heard of can hear of it again if it grows back.
      let step = before && (entry.partial || entry.bytes >= before.step * FOOTPRINT_REARM_SHARE) ? before.step : Math.min(before?.step ?? 0, reached)
      // A cleanup or a new estimate below the threshold cancels an obsolete prompt.
      let line = before?.line && !expired(before, this.#now()) && reached >= before.step ? footprintAgentLine({ ...entry, step }) : undefined
      if (reached > step) {
        step = reached
        const told = worked.has(thread) && this.#deps.ended?.(thread) !== true
        if (told) line = footprintAgentLine({ ...entry, step })
        if (before || worked.has(thread)) crossings.push({ footprint: this.#footprint({ ...entry, step }), told })
      }
      state.set(thread, { ...entry, step, ...line !== undefined && { line } })
    }
    // A Thread with no root left here (removed, moved away) is forgotten, and measured afresh if it comes back.
    let forgot = 0
    for (const thread of state.keys()) if (!present.has(thread) && state.delete(thread)) forgot += 1
    if (measured || forgot || invalidated) await this.#save(state)
    if (measured) hostLog("storage", "measured Thread footprints", { measured, known: known.length, crossed: crossings.length, ms: Math.round(performance.now() - started) })
    return crossings
  }

  /** The footprint as a reader sees it: the line is its agent's alone. */
  #footprint(entry: Entry, titles = true): ThreadFootprint {
    const title = titles ? this.#deps.title?.(entry.thread) : undefined
    const { thread, bytes, parts, largest, measuredAt, step, partial, logical, lengths, sharing } = entry
    return { thread, bytes, parts, largest, measuredAt, step, partial, logical, lengths, sharing, ...title !== undefined && { title } }
  }

  /**
   * What the Thread's turn that starts now hears of its storage: its line once, through Mako's note, which every
   * harness's prompt carries (`makoNote`'s notices). Taken as it's read: the turn after hears nothing.
   */
  async notices(thread: ThreadId): Promise<string[]> {
    const state = await this.#load()
    const entry = state.get(thread)
    if (entry?.line === undefined || this.#dirty.has(thread) || expired(entry, this.#now())) return []
    const { line, ...rest } = entry
    state.set(thread, rest)
    await this.#save(state).catch((error) => hostWarn("storage", "a heard storage line could not be saved", { thread, error: errorMessage({ error }) }))
    return [line]
  }

  async #measure(thread: ThreadId): Promise<Omit<Entry, "step" | "line"> | undefined> {
    const roots = this.#deps.roots(thread)
    const found = await this.#deps.measure(roots)
    const signature = await stamp(this.#deps.roots(thread), found.largest)
    // Never attach a new timestamp to old counts if a root or large entry changed during the walk.
    // A capped walk can stop before visiting all roots. Keep it explicitly partial until its retry.
    if (!signature || (found.stamp !== undefined && found.stamp !== signature)) return undefined
    return { thread, ...found, stamp: signature, measuredAt: this.#now() }
  }

  /** A removal hides the old estimate immediately and queues a background walk. */
  changed(thread: ThreadId): void {
    this.#dirty.add(thread)
  }

  /** Recheck the largest cached entries before highlighting them in Tidy. */
  async current(thread: ThreadId): Promise<boolean> {
    const entry = (await this.#load()).get(thread)
    return !!entry?.stamp && !this.#dirty.has(thread) && entry.stamp === await stamp(this.#deps.roots(thread), entry.largest)
  }

  /** Every measured Thread's footprint, biggest first. */
  async list(titles = true): Promise<ThreadFootprint[]> {
    const state = await this.#load()
    const now = this.#now()
    return [...state.values()]
      .filter((entry) => !this.#dirty.has(entry.thread) && !expired(entry, now))
      .map((entry) => this.#footprint(entry, titles))
      .sort((a, b) => b.bytes - a.bytes)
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
