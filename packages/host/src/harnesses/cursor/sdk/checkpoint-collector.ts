import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { Worker } from "node:worker_threads"
import { z } from "zod"
import { cursorSdkDirectoryName } from "@mako/sessions"
import { CURSOR_QUIET_MS } from "@mako/sessions/cursor-sdk-collect"
import { errorMessage } from "../../../base/error-message.js"
import { publishFile } from "../../../base/published-files.js"
import { hostLog, hostWarn } from "../../../base/host-log.js"
import type { StorageCollection } from "../../../contracts/storage.js"
import type { CollectContext, HarnessStorage } from "../../../usage/index.js"
import { workerLimits } from "../../../base/worker-limits.js"

/** One agent's sweep; the largest store seen, 10.6 GB, took 72 s with its VACUUM. */
const SWEEP_TIMEOUT_MS = 15 * 60_000
/** How long an agent must have been still before a sweep the person asked for takes it. */
const PERSON_QUIET_MS = 5 * 60_000

const StampSchema = z.lazy(() => z.object({ size: z.number(), mtimeMs: z.number(), rule: z.number().optional(), dormant: z.boolean().optional() }))
const StampsSchema = z.lazy(() => z.record(z.string(), StampSchema))
const SweepSchema = z.lazy(() => z.object({
  directory: z.string(),
  agentId: z.string().optional(),
  outcome: z.enum(["collected", "skipped"]),
  reason: z.string().optional(),
  roots: z.number(),
  placed: z.number(),
  deleted: z.number(),
  stranded: z.number(),
  deletedBytes: z.number(),
  fileBefore: z.number(),
  fileAfter: z.number(),
  vacuumed: z.boolean(),
  ms: z.number(),
  stamp: StampSchema.optional(),
}))
const ReadingSchema = z.lazy(() => z.object({ agentId: z.string(), stamp: z.string(), running: z.boolean(), stillMs: z.number() }).nullable())
const RetiredSchema = z.lazy(() => z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("removed"), bytes: z.number() }),
  z.object({ outcome: z.literal("kept"), reason: z.string() }),
]))
const CompactedSchema = z.lazy(() => z.object({ outcome: z.enum(["vacuumed", "skipped"]), reason: z.string().optional(), fileBefore: z.number(), fileAfter: z.number(), ms: z.number() }))

type Stamp = z.infer<typeof StampSchema>
/** A worker that ended without its reply: stopped, timed out, or failed. */
type Failed = { error: string }
/** What one worker does (`checkpoint-collector-worker.ts`). */
type Task =
  | { kind: "sweep"; stateRoot: string; directory: string; quietMs: number; stamp?: Stamp }
  | { kind: "read"; stateRoot: string; agentId: string }
  | { kind: "retire"; stateRoot: string; agentId: string; stamp: string; quietMs: number }
  | { kind: "index"; stateRoot: string; quietMs: number }

/**
 * Collects what Cursor's SDK leaves in Mako's agent stores, one agent at a time, each in a worker: a sweep reads every
 * root in a store, gigabytes for a long agent, and its VACUUM holds the store for seconds.
 *
 * Each pass sweeps every quiet agent's superseded checkpoints (`collectCursorCheckpoints`). Then, given Mako's Threads
 * (`CollectContext`), it removes the agents of Threads that ended (archived, a Fin closed as finished, or finished) once
 * they have been quiet as long as a finished Thread's worktree is kept: each only after Mako's records took it
 * (`SessionCatalog.hold`) while the agent read the same before and after, and only if it still reads so, under the
 * index's write lock, as it goes (`retireCursorSdkAgent`). The Thread's next message restores the agent from the
 * records before the SDK opens it (`restoringResume`). On 2026-12-01 every one of 156 agents on a long-used Mac had been
 * quiet for three weeks, and they held 17 GB. Last, `index.db` gives back what removed agents' rows held, while no agent
 * is open or running (`compactCursorSdkIndex`).
 *
 * A store a session has open is never swept or removed (`hold`), and a session that opens one mid-sweep stops the sweep
 * first: SQLite rolls back the batch or VACUUM it was in, and every batch already committed deleted only what nothing
 * kept reads. One that opens an agent as it's being removed waits for the removal, and its next message restores it.
 * A headless run takes the same hold before it starts. What each store was when last collected is kept beside the
 * stores (`stampsPath`), so a pass skips the ones that haven't moved since.
 */
export class CursorCheckpointCollector implements HarnessStorage {
  readonly provider = "cursor"
  readonly part = "cursor-sdk"
  readonly #stateRoot: string
  readonly #stampsPath: string
  /** Each agent folder's holders: sessions and headless starts. */
  readonly #held = new Map<string, number>()
  /** The worker under way that a hold stops: a sweep of the folders it names, or the index's VACUUM, which any hold stops. */
  #stoppable: { stops(directories: readonly string[]): boolean; stop(): Promise<void> } | undefined
  /** An agent being removed, which a hold waits for rather than stops. */
  #retiring: { directory: string; done: Promise<z.infer<typeof RetiredSchema> | Failed> } | undefined
  #pass: Promise<StorageCollection> | undefined
  #last: StorageCollection | undefined

  constructor(options: { stateRoot: string; stampsPath: string }) {
    this.#stateRoot = options.stateRoot
    this.#stampsPath = options.stampsPath
  }

  /** Holds these agents' stores until the returned release: a sweep of one stops first, and none starts on one meanwhile. */
  async hold(agentIds: readonly string[]): Promise<() => void> {
    const directories = agentIds.map(cursorSdkDirectoryName)
    for (const directory of directories) this.#held.set(directory, (this.#held.get(directory) ?? 0) + 1)
    const retiring = this.#retiring
    if (retiring && directories.includes(retiring.directory)) await retiring.done
    const stoppable = this.#stoppable
    if (stoppable?.stops(directories)) await stoppable.stop()
    let released = false
    return () => {
      if (released) return
      released = true
      for (const directory of directories) {
        const holders = (this.#held.get(directory) ?? 1) - 1
        if (holders > 0) this.#held.set(directory, holders)
        else this.#held.delete(directory)
      }
    }
  }

  collecting(): boolean {
    return this.#pass !== undefined
  }

  last(): StorageCollection | undefined {
    return this.#last
  }

  /** Every quiet agent swept once, and the ended ones removed; a pass asked for while one runs is that pass. */
  collect(trigger: StorageCollection["trigger"], context?: CollectContext): Promise<StorageCollection> {
    this.#pass ??= this.#collect(trigger, context).finally(() => {
      this.#pass = undefined
    })
    return this.#pass
  }

  async #collect(trigger: StorageCollection["trigger"], context: CollectContext | undefined): Promise<StorageCollection> {
    const started = performance.now()
    const pass = randomUUID().slice(0, 8)
    const collection: StorageCollection = { part: this.part, at: new Date().toISOString(), trigger, freedBytes: 0, collected: 0, skipped: 0, ms: 0 }
    const directories = await this.#directories()
    const stamps = await this.#readStamps()
    const quietMs = trigger === "person" ? PERSON_QUIET_MS : CURSOR_QUIET_MS
    for (const directory of directories) {
      if (this.#held.has(directory)) {
        collection.skipped += 1
        continue
      }
      const stamp = stamps.get(directory)
      const outcome = await this.#sweep({ kind: "sweep", stateRoot: this.#stateRoot, directory, quietMs, ...stamp && { stamp } })
      if ("error" in outcome) {
        collection.skipped += 1
        hostWarn("cursor-sdk", "an agent's checkpoints could not be collected", { pass, directory, error: outcome.error })
        continue
      }
      if (outcome.outcome === "collected") collection.collected += 1
      else collection.skipped += 1
      collection.freedBytes += Math.max(0, outcome.fileBefore - outcome.fileAfter)
      if (outcome.stamp) stamps.set(directory, outcome.stamp)
      if (outcome.deleted || outcome.stranded || outcome.reason === "moved" || outcome.reason === "no room to compact")
        hostLog("cursor-sdk", "checkpoints collected", {
          pass,
          agent: outcome.agentId ?? directory,
          deleted: outcome.deleted,
          stranded: outcome.stranded,
          kept: outcome.roots - outcome.deleted,
          before: outcome.fileBefore,
          after: outcome.fileAfter,
          vacuumed: outcome.vacuumed,
          reason: outcome.reason ?? "",
          ms: outcome.ms,
        })
    }
    if (context) await this.#retire(pass, context, collection).catch((error) =>
      hostWarn("cursor-sdk", "ended Threads' agents could not be removed", { pass, error: errorMessage({ error }) }))
    await this.#compactIndex(pass, quietMs, collection)
    const present = new Set(await this.#directories())
    await this.#writeStamps(new Map([...stamps].filter(([directory]) => present.has(directory)))).catch((error) =>
      hostWarn("cursor-sdk", "the checkpoint collector's stamps could not be saved", { pass, error: errorMessage({ error }) }))
    collection.ms = Math.round(performance.now() - started)
    hostLog("cursor-sdk", "checkpoint pass ended", { pass, trigger, collected: collection.collected, skipped: collection.skipped, freed: collection.freedBytes, ms: collection.ms })
    this.#last = collection
    return collection
  }

  #directories(): Promise<string[]> {
    return readdir(join(this.#stateRoot, "agents")).then((names) => names.filter((name) => name.startsWith("agent-")).sort(), () => [])
  }

  /**
   * Removes the agents of ended Threads whose records hold them whole: the agent read before and after the records take
   * it, the same both times, is what they hold; the removal checks it reads so still.
   */
  async #retire(pass: string, context: CollectContext, collection: StorageCollection): Promise<void> {
    const days = await context.hotDays()
    // Never sooner than a sweep takes an agent, whatever the retention says.
    const quietMs = Math.max(days * 86_400_000, CURSOR_QUIET_MS)
    for (const { nativeId, path } of context.ended(this.provider)) {
      const directory = cursorSdkDirectoryName(nativeId)
      // An SDK agent's own store, under the id its folder is named by; a `cursor-agent` store isn't the SDK's to remove.
      if (path !== join(this.#stateRoot, "agents", directory, "store.db") || basename(dirname(path)) !== directory) continue
      if (this.#held.has(directory)) continue
      const kept = (reason: string) => hostLog("cursor-sdk", "an ended Thread's agent was kept", { pass, agent: nativeId, reason })
      const before = await this.#read(nativeId)
      if (!before || before.running || before.stillMs < quietMs) continue
      if (!(await context.hold(path).catch(() => false))) {
        kept("Mako's records don't hold it")
        continue
      }
      const after = await this.#read(nativeId)
      if (after?.stamp !== before.stamp) {
        kept("it moved while Mako's records took it")
        continue
      }
      if (await context.hotDays() !== days) return
      if (this.#held.has(directory)) continue
      const removal = this.#work({ kind: "retire", stateRoot: this.#stateRoot, agentId: nativeId, stamp: before.stamp, quietMs }, RetiredSchema)
      this.#retiring = { directory, done: removal }
      const retired = await removal.finally(() => {
        this.#retiring = undefined
      })
      if ("error" in retired) {
        hostWarn("cursor-sdk", "an ended Thread's agent could not be removed", { pass, agent: nativeId, error: retired.error })
        continue
      }
      if (retired.outcome === "kept") {
        kept(retired.reason)
        continue
      }
      collection.collected += 1
      collection.freedBytes += retired.bytes
      hostLog("cursor-sdk", "an ended Thread's agent was removed; Mako's records hold it", { pass, agent: nativeId, bytes: retired.bytes })
    }
  }

  async #read(agentId: string): Promise<z.infer<typeof ReadingSchema>> {
    const outcome = await this.#work({ kind: "read", stateRoot: this.#stateRoot, agentId }, ReadingSchema)
    return outcome !== null && "error" in outcome ? null : outcome
  }

  /** `index.db` gives back what removed agents' rows held, while the host has no agent open. */
  async #compactIndex(pass: string, quietMs: number, collection: StorageCollection): Promise<void> {
    if (this.#held.size) return
    const compacted = await this.#stoppableWork({ kind: "index", stateRoot: this.#stateRoot, quietMs }, CompactedSchema, () => true)
    if ("error" in compacted) {
      hostWarn("cursor-sdk", "the agent index could not be compacted", { pass, error: compacted.error })
      return
    }
    collection.freedBytes += Math.max(0, compacted.fileBefore - compacted.fileAfter)
    if (compacted.outcome === "vacuumed" || compacted.reason === "no room to compact")
      hostLog("cursor-sdk", "agent index compacted", { pass, outcome: compacted.outcome, reason: compacted.reason ?? "", before: compacted.fileBefore, after: compacted.fileAfter, ms: compacted.ms })
  }

  #sweep(task: Extract<Task, { kind: "sweep" }>): Promise<z.infer<typeof SweepSchema> | Failed> {
    return this.#stoppableWork(task, SweepSchema, (directories) => directories.includes(task.directory))
  }

  /** `#work` that a hold of an agent it `stops` ends: the worker goes, and SQLite rolls back the batch or VACUUM it was in. */
  async #stoppableWork<T>(task: Task, reply: z.ZodType<T>, stops: (directories: readonly string[]) => boolean): Promise<T | Failed> {
    try {
      return await this.#work(task, reply, (stop) => {
        this.#stoppable = { stops, stop }
      })
    } finally {
      this.#stoppable = undefined
    }
  }

  /** One task in its own worker, its reply read as `reply`; `stoppable` hears how to end it early. */
  #work<T>(task: Task, reply: z.ZodType<T>, stoppable?: (stop: () => Promise<void>) => void): Promise<T | Failed> {
    return new Promise((resolve) => {
      const worker = new Worker(new URL("./checkpoint-collector-worker.js", import.meta.url), {
        workerData: task,
        resourceLimits: workerLimits({ maxOldGenerationSizeMb: 512 }),
      })
      let settled = false
      let stopped: (() => void) | undefined
      const finish = (outcome: T | Failed) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        void worker.terminate().finally(() => stopped?.())
        resolve(outcome)
      }
      stoppable?.(() => new Promise((done) => {
        stopped = done
        finish({ error: "stopped for a session that opened the agent" })
      }))
      const timer = setTimeout(() => finish({ error: "timed out" }), SWEEP_TIMEOUT_MS)
      timer.unref?.()
      worker.once("message", (value) => {
        const parsed = reply.safeParse(value)
        finish(parsed.success ? parsed.data : { error: "unreadable reply" })
      })
      worker.once("error", (error) => finish({ error: errorMessage({ error }) }))
      worker.once("exit", (code) => finish({ error: `exited with ${code}` }))
    })
  }

  async #readStamps(): Promise<Map<string, Stamp>> {
    const text = await readFile(this.#stampsPath, "utf8").catch(() => "{}")
    try {
      return new Map(Object.entries(StampsSchema.catch({}).parse(JSON.parse(text))))
    } catch {
      return new Map()
    }
  }

  async #writeStamps(stamps: ReadonlyMap<string, Stamp>): Promise<void> {
    await publishFile(this.#stampsPath, JSON.stringify(Object.fromEntries(stamps)))
  }
}
