import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { API_RUN_LOG_GENERATION, isApiRunLog } from "@mako/protocol/device-runs"
import { Payload, type LocalSeqStore, type OwedEvent, type OwedEventStore, type ThreadClaim } from "@mako/protocol"
import { z } from "zod"
import type { HostEvent } from "../contracts/host-events-boot.js"
import { encodeRuntimeEvent } from "../contracts/runtime-value.js"
import { gatewayCompactLine, gatewayEventLine } from "../transport/index.js"
import { hostLog, hostWarn } from "../base/host-log.js"

/**
 * The event logs of the public API runs on this device (`@mako/protocol/device-runs`' `apiRunLog`).
 *
 * A cloud run's events are its Thread's log in the cloud, which its machine fills with every live batch its host
 * emits. A run on this device is read the same way: the account makes a Thread for the run's log before it sends the
 * start, run by this device's runtime, and this host writes into it, over its runtime's link and in the same frames a
 * machine uses, the live batches of the run's tree: the run's own conversations (a harness switch starts another in
 * the same Thread) and its Fins' here. Nothing else this host runs goes there. Each batch is cut to what the gateway
 * carries as a machine's is (`gatewayEventLine`): one too large goes as the notice that its history changed.
 *
 * What's owed a log outlives the link and the process: its numbers and the events not yet acknowledged are on disk
 * (`RunLogStore`), so a device that drops off the network mid-turn sends what its turn did once it's back, and a host
 * that restarts sends what it owed under the same numbers, which the log records once.
 */

const OWED = ".owed.jsonl"

/** How long a log owed nothing stays claimed on the runtime's link after its last batch; the next batch holds it again. */
export const RUN_LOG_IDLE_MS = 10 * 60_000

const IndexSchema = z.lazy(() => z.object({
  v: z.literal(1),
  logs: z.record(z.string(), z.object({ conversation: z.string(), thread: z.string().optional(), at: z.number(), ended: z.literal(true).optional() })),
  numbers: z.record(z.string(), z.number().int().nonnegative()),
}))
type Index = z.infer<typeof IndexSchema>

/** A line of a log's owed file: an event owed, or one paid. */
const OwedLineSchema = z.lazy(() => z.union([
  z.object({ g: z.number().int(), l: z.number().int(), e: z.string(), k: z.string().optional(), c: z.string().optional() }),
  z.object({ g: z.number().int(), p: z.number().int() }),
]))

type Kept = OwedEvent & { generation: number }

/**
 * Which logs this device writes, the numbers reserved for each, and what each is owed, in a folder of its own: an
 * index written whole as it changes, and an append-only file of owed events per log, emptied once all are paid.
 * Only run logs are kept (`keeps`); any other Thread this device's runtime runs numbers in memory as before.
 */
export class RunLogStore implements LocalSeqStore, OwedEventStore {
  readonly #folder: string
  #index: Index = { v: 1, logs: {}, numbers: {} }
  /** Numbers of Threads that aren't run logs, for this process's life. */
  readonly #passing = new Map<string, number>()
  /** What each log is owed, read from its file the first time it's asked. */
  readonly #owed = new Map<string, Map<number, Kept>>()
  #writing: Promise<void> = Promise.resolve()

  constructor(folder: string) {
    this.#folder = folder
    const path = join(folder, "index.json")
    if (!existsSync(path)) return
    try {
      this.#index = IndexSchema.parse(JSON.parse(readFileSync(path, "utf8")))
    } catch (error) {
      // Numbering a log from 1 again could reuse a number it already sent, which the log would take for a repeat:
      // every log starts past the clock instead.
      const floor = Math.floor(Date.now() / 1_000) * 1_000
      hostWarn("run-logs", "the API run logs' index couldn't be read; their numbers start from the clock", { error: String(error), floor })
      this.#index = { v: 1, logs: {}, numbers: { "*": floor } }
    }
  }

  /** Whether any run's log is kept here: none, and a batch costs nothing to look at. */
  any(): boolean {
    return Object.keys(this.#index.logs).length > 0
  }

  /** A run's log, kept for its conversation (and, once known, its Thread). Written before its harness starts. */
  async open(log: string, conversation: string): Promise<void> {
    const held = this.#index.logs[log]
    if (held?.conversation === conversation) return
    this.#index.logs[log] = { conversation, at: Date.now() }
    await this.#save()
  }

  async placed(log: string, thread: string): Promise<void> {
    const held = this.#index.logs[log]
    if (!held || held.thread === thread) return
    held.thread = thread
    await this.#save()
  }

  /** The log a conversation's run started with, if one did; the logs whose run's Thread is `thread`. */
  byConversation(conversation: string): string | undefined {
    for (const [log, held] of Object.entries(this.#index.logs)) if (!held.ended && held.conversation === conversation) return log
    return undefined
  }

  byThread(thread: string): string | undefined {
    for (const [log, held] of Object.entries(this.#index.logs)) if (!held.ended && held.thread === thread) return log
    return undefined
  }

  /** The logs owed anything, claimed again as the runtime starts so they go at its first enrolment. */
  held(): ThreadClaim[] {
    let files: string[]
    try {
      files = readdirSync(this.#folder).filter((name) => name.endsWith(OWED) && statSync(join(this.#folder, name)).size > 0)
    } catch {
      return []
    }
    return files.map((name) => name.slice(0, -OWED.length)).filter((log) => this.keeps(log) && this.owed(log, API_RUN_LOG_GENERATION).length).map((threadId) => ({ threadId, generation: API_RUN_LOG_GENERATION }))
  }

  /** Every run log, from its first assignment (which may come before its run's start reaches this host) to its end. */
  keeps(threadId: string): boolean {
    return isApiRunLog(threadId) && !this.#index.logs[threadId]?.ended
  }

  reserved(threadId: string, generation: number): number {
    if (!this.keeps(threadId)) return this.#passing.get(`${threadId}:${generation}`) ?? 0
    return this.#index.numbers[`${threadId}:${generation}`] ?? this.#index.numbers["*"] ?? 0
  }

  async reserve(threadId: string, generation: number, upTo: number): Promise<void> {
    if (!this.keeps(threadId)) return void this.#passing.set(`${threadId}:${generation}`, upTo)
    this.#index.numbers[`${threadId}:${generation}`] = upTo
    await this.#save()
  }

  owed(threadId: string, generation: number): OwedEvent[] {
    return [...this.#read(threadId).values()].filter((each) => each.generation === generation).map((each) => ({ localSeq: each.localSeq, event: each.event, ...(each.compact && { compact: each.compact }), ...(each.correlationId && { correlationId: each.correlationId }) }))
  }

  owe(threadId: string, generation: number, event: OwedEvent): void {
    this.#read(threadId).set(event.localSeq, { ...event, generation })
    this.#append(threadId, { g: generation, l: event.localSeq, e: event.event, ...(event.compact !== undefined && { k: event.compact }), ...(event.correlationId && { c: event.correlationId }) })
  }

  paid(threadId: string, generation: number, localSeq: number): void {
    const owed = this.#read(threadId)
    if (!owed.delete(localSeq)) return
    // All paid: the file starts again empty, so it never holds more than what's owed at once.
    if (!owed.size) this.#empty(threadId)
    else this.#append(threadId, { g: generation, p: localSeq })
  }

  /** The log was taken from this device: nothing it's owed would be recorded, and nothing more is written for it. */
  dropped(threadId: string): void {
    this.#owed.delete(threadId)
    rmSync(this.#owedPath(threadId), { force: true })
    const held = this.#index.logs[threadId]
    if (!held || held.ended) return
    held.ended = true
    hostWarn("run-logs", "an API run's log no longer takes this device's events", { log: threadId })
    void this.#save().catch(() => undefined)
  }

  #read(threadId: string): Map<number, Kept> {
    let owed = this.#owed.get(threadId)
    if (owed) return owed
    owed = new Map()
    this.#owed.set(threadId, owed)
    const path = this.#owedPath(threadId)
    if (!existsSync(path)) return owed
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line) continue
      let parsed
      try {
        parsed = OwedLineSchema.parse(JSON.parse(line))
      } catch {
        // A line cut short as the process stopped: what came before it is whole, and nothing came after.
        break
      }
      if ("p" in parsed) owed.delete(parsed.p)
      else owed.set(parsed.l, { generation: parsed.g, localSeq: parsed.l, event: parsed.e, ...(parsed.k !== undefined && { compact: parsed.k }), ...(parsed.c !== undefined && { correlationId: parsed.c }) })
    }
    return owed
  }

  #append(threadId: string, line: z.infer<typeof OwedLineSchema>): void {
    try {
      mkdirSync(this.#folder, { recursive: true, mode: 0o700 })
      appendFileSync(this.#owedPath(threadId), `${JSON.stringify(line)}\n`, { mode: 0o600 })
    } catch (error) {
      // Still owed in memory, and sent from there; only a restart before it's acknowledged would lose it.
      hostWarn("run-logs", "an API run's owed event couldn't be kept on disk", { log: threadId, error: String(error) })
    }
  }

  #empty(threadId: string): void {
    try {
      if (existsSync(this.#owedPath(threadId))) writeFileSync(this.#owedPath(threadId), "")
    } catch (error) {
      hostWarn("run-logs", "an API run's paid events couldn't be cleared", { log: threadId, error: String(error) })
    }
  }

  #owedPath(threadId: string): string {
    return join(this.#folder, `${threadId}${OWED}`)
  }

  #save(): Promise<void> {
    const text = JSON.stringify(this.#index)
    const write = this.#writing.then(async () => {
      await mkdir(this.#folder, { recursive: true, mode: 0o700 })
      await writeFileAtomically(join(this.#folder, "index.json"), text, { mode: 0o600 })
    })
    this.#writing = write.catch(() => {})
    return write
  }
}

export interface RunLogPorts {
  /** The Thread-store Thread a conversation is in, once it's placed. */
  threadOf(conversation: string): string | undefined
  /** A Thread's leads, nearest first. */
  ancestors(thread: string): string[]
  /** Puts an event on the log's outbox on this device's runtime link (`CloudAccounts.runLogEmit`); false where there's none. */
  emit(log: string, event: Payload, correlationId: string | undefined, compact: Payload | undefined): boolean
  /** Stops claiming a log owed nothing (`RuntimeThreads.release`). */
  release(log: string): boolean
  now?: () => number
}

/** Writes each batch of an API run's tree into the run's log (see the top of this file). */
export class RunLogs {
  readonly #store: RunLogStore
  readonly #ports: RunLogPorts
  readonly #now: () => number
  /** Each conversation's log, or null for one in no run's tree; a conversation not yet placed isn't cached. */
  readonly #logOf = new Map<string, string | null>()
  /** When each log claimed on the link last took a batch. */
  readonly #active = new Map<string, number>()
  /** Logs whose batch found no runtime link to go on, said once each. */
  readonly #unsent = new Set<string>()

  constructor(store: RunLogStore, ports: RunLogPorts) {
    this.#store = store
    this.#ports = ports
    this.#now = ports.now ?? Date.now
  }

  /** A run starting here: its log, kept before its harness starts so the first batch goes into it. */
  async open(log: string, conversation: string): Promise<void> {
    await this.#store.open(log, conversation)
    this.#forgetNone()
  }

  /** The run's Thread here: every conversation in it, and in its Fins' Threads, writes into its log. */
  async placed(log: string, thread: string): Promise<void> {
    await this.#store.placed(log, thread)
    this.#forgetNone()
  }

  /** One of this host's events: a batch of a conversation in an API run's tree goes into that run's log. */
  own(event: HostEvent): void {
    if (event.type !== "live-batch" || !this.#store.any()) return
    const log = this.#find(event.batch.id)
    if (!log) return
    const encoded = encodeRuntimeEvent(event)
    const line = gatewayEventLine("event", encoded)
    if (line.fit === "too-large") return hostWarn("run-logs", "an API run's event too large for its log wasn't sent", { log, type: line.type, bytes: line.bytes })
    const compact = gatewayCompactLine(encoded)
    const sent = this.#ports.emit(log, Payload.encoded(line.text), encoded.trace, compact === undefined ? undefined : Payload.encoded(compact))
    if (!sent && !this.#unsent.has(log)) {
      this.#unsent.add(log)
      hostWarn("run-logs", "an API run's batch has no runtime link to go on; its log misses it", { log })
    }
    if (sent) this.#active.set(log, this.#now())
  }

  /** Lets go of the logs that took nothing for `RUN_LOG_IDLE_MS` and are owed nothing, so the link claims only those at work. */
  sweep(): void {
    const now = this.#now()
    for (const [log, at] of this.#active) {
      if (now - at < RUN_LOG_IDLE_MS || !this.#ports.release(log)) continue
      this.#active.delete(log)
      hostLog("run-logs", "an idle API run's log let go; its next batch holds it again", { log })
    }
  }

  #find(conversation: string): string | undefined {
    const cached = this.#logOf.get(conversation)
    if (cached !== undefined) return cached ?? undefined
    const direct = this.#store.byConversation(conversation)
    if (direct) {
      this.#logOf.set(conversation, direct)
      return direct
    }
    const thread = this.#ports.threadOf(conversation)
    // Not placed yet: asked again with its next batch.
    if (!thread) return undefined
    for (const each of [thread, ...this.#ports.ancestors(thread)]) {
      const log = this.#store.byThread(each)
      if (log) {
        this.#logOf.set(conversation, log)
        return log
      }
    }
    this.#logOf.set(conversation, null)
    return undefined
  }

  /** A run's log or Thread is new: a conversation read as in no run's tree may be in its. */
  #forgetNone(): void {
    for (const [conversation, log] of this.#logOf) if (log === null) this.#logOf.delete(conversation)
  }
}
