import { randomUUID } from "node:crypto"
import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises"
import { createReadStream } from "node:fs"
import { createInterface } from "node:readline"
import { BorrowingSnapshot, snapshotStamp } from "./borrowing-snapshot.js"
import type { BorrowingState, PersonAsk } from "./borrowing-state.js"
export type { PersonAsk } from "./borrowing-state.js"
import { join } from "node:path"
import {
  emptyBroker,
  LeaseEventSchema,
  liveLeases,
  standingGrants,
  step,
  stepAll,
  type Actor,
  type BorrowAnswer,
  type BorrowPush,
  type Borrower,
  type Borrowing,
  type BrokerInput,
  type BrokerStepResult,
  type Capability,
  type Grant,
  type Kind,
  type Lease,
  type LeaseEnd,
  type LeaseEvent,
  type Need,
  type Slots,
  type SourceAnswer,
  type SourceAsk,
} from "@mako/protocol/borrow"
import { acquireHostLock } from "./host-lock.js"

/**
 * This device's own broker: the borrowing contract for borrowers on this device, such as a worktree taking files
 * from its project's main checkout or a Thread's harness taking a saved key. It decides by the protocol's one `step`,
 * as the account's broker does. Its state remains the legacy JSON snapshot; its lease log is JSON lines beside it
 * (names and versions, never a value).
 *
 * Every operation holds the folder's lock (kernel-held, so a crash frees it), reloads only after a file stamp changes, steps and atomically writes the compacted snapshot. Brokers over one folder, in one process or several hosts, are one
 * broker: a revoke one made is never undone by another's older copy. Each answers as the source for the kinds it was
 * given; an ask for a kind it can't answer waits in the state for a broker that can.
 *
 * Without a folder it keeps everything in memory: the same decisions, for a host that keeps nothing on disk.
 */
export type SourceFn = (ask: SourceAsk) => Promise<SourceAnswer>

export interface LocalBorrowingOptions {
  /** Where its state, log and lock live; none keeps them in memory. */
  folder?: string
  /** This device's ID, as grants name it as their source. */
  device: string
  /** The account its grants are within; a device that isn't signed in has its own. */
  account: string
  /** What this device says, as a source, of the kinds this broker serves: a version and size, or why not. */
  sources: Partial<Record<Kind, SourceFn>>
  now?: () => number
}

/** Everything kept on disk: the broker's state, the asks waiting on the person, and asks no source here has answered. */
type Kept = BorrowingState

/** How long an operation waits for the folder's lock before it fails, saying so. */
const LOCK_WAIT_MS = 30_000

/**
 * How large the lease log grows before it's set aside as `events.1.jsonl`, replacing the one set aside before: the log
 * keeps at most about twice this. Unbounded, a device renewing its worktrees' leases every hour grew it past 250 MB,
 * read whole by every Setup view. An earlier build reads `events.jsonl` alone and sees the newer part.
 */
export const EVENTS_ROTATE_BYTES = 16 * 1024 * 1024
const EVENTS = "events.jsonl"
const EVENTS_BEFORE = "events.1.jsonl"


class BorrowingLockTimeout extends Error {
  constructor(folder: string) {
    super(`The device's borrowing state in ${folder} stayed locked for ${LOCK_WAIT_MS / 1000} s`)
    this.name = "BorrowingLockTimeout"
  }
}

export class LocalBorrowing implements Borrowing {
  readonly device: string
  readonly account: string
  readonly folder: string | undefined
  #store: BorrowingSnapshot | undefined
  #memory: Kept
  #closing: Promise<void> | undefined
  #queue: Promise<unknown> = Promise.resolve()
  #log: LeaseEvent[] = []
  /** Changes kept in memory, for a broker without a folder: what `stamp` says there. */
  #changes = 0
  readonly #listeners = new Set<(borrower: Borrower, push: BorrowPush) => void>()
  readonly #options: LocalBorrowingOptions

  constructor(options: LocalBorrowingOptions) {
    this.#options = options
    this.device = options.device
    this.account = options.account
    this.folder = options.folder
    this.#memory = { state: emptyBroker(options.account), waiting: [], unanswered: [] }
  }

  /** Hears every push this broker makes to a borrower here: a lease decided after it waited, ended, or newer at its source. */
  onPush(listener: (borrower: Borrower, push: BorrowPush) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  grant(grant: Grant, signal?: AbortSignal): Promise<string | undefined> {
    return this.#change(async (kept) => {
      if (this.#store?.hasEnded(grant.id)) return "That grant has ended; a new grant takes a new ID"
      return (await this.#step(kept, { type: "grant", grant, at: this.#now() })).rejected
    }, signal)
  }

  borrow(need: Need): Promise<BorrowAnswer> {
    return this.#change(async (kept) => {
      const result = await this.#step(kept, { type: "borrow", need, at: this.#now(), lease: randomUUID(), ask: randomUUID() })
      if (result.rejected || !result.answer) return { refusal: { refused: "unavailable", reason: "error" } }
      return result.answer
    })
  }

  renew(lease: string): Promise<BorrowAnswer> {
    return this.#change(async (kept) => (await this.#step(kept, { type: "renew", lease, at: this.#now() })).answer ?? { refusal: { refused: "unavailable", reason: "error" } })
  }

  /**
   * Renews every lease named, in one change: the state is read and written once however many there are. A device's
   * worktrees hold thousands; renewed one change each, a pass held the host's thread for minutes.
   */
  renewAll(leases: readonly string[]): Promise<Map<string, BorrowAnswer>> {
    return this.#change(async (kept) => {
      const at = this.#now()
      const results = await this.#stepAll(kept, leases.map((lease) => ({ type: "renew", lease, at })))
      return new Map(leases.map((lease, index) => [lease, results[index]?.answer ?? { refusal: { refused: "unavailable", reason: "error" } }]))
    })
  }

  release(lease: string): Promise<void> {
    return this.#change(async (kept) => void (await this.#step(kept, { type: "release", lease, at: this.#now() })))
  }

  /** Releases every lease named, in one change. */
  releaseAll(leases: readonly string[]): Promise<void> {
    if (!leases.length) return Promise.resolve()
    return this.#change(async (kept) => {
      const at = this.#now()
      await this.#stepAll(kept, leases.map((lease) => ({ type: "release", lease, at })))
    })
  }

  revoke(grant: string, by: Actor, signal?: AbortSignal): Promise<void> {
    return this.#change(async (kept) => void (await this.#step(kept, { type: "revoke", grant, by, at: this.#now() })), signal)
  }

  /** Every lease of a Thread here ends, its waiting asks with it, and the grants that end with it. */
  threadEnded(thread: string): Promise<void> {
    return this.#change(async (kept) => void (await this.#step(kept, { type: "thread-ended", account: this.account, thread, at: this.#now() })))
  }

  /**
   * What this device can serve and its room, as it advertises them (`Advertiser`): a need here under a grant over
   * capable devices routes to it by the same rule as the account's broker. Said only when it changed, it costs a write.
   */
  advertise(capabilities: Capability[], slots: Slots): Promise<void> {
    return this.#change(async (kept) => {
      const known = kept.state.devices[this.device]
      if (known?.online && JSON.stringify([known.capabilities, known.slots]) === JSON.stringify([capabilities, slots])) return
      await this.#step(kept, { type: "advertise", device: this.device, capabilities, slots, at: this.#now() })
    })
  }

  /** Ends leases and grants whose time has come, and answers asks waiting for a source this broker has. */
  tick(): Promise<void> {
    return this.#change(async (kept) => void (await this.#step(kept, { type: "tick", at: this.#now() })))
  }

  /** The person's answer to an ask that waited on them. */
  answer(ask: string, answer: SourceAnswer): Promise<BorrowAnswer | undefined> {
    return this.#change(async (kept) => {
      const before = kept.waiting.length
      kept.waiting = kept.waiting.filter((waiting) => waiting.ask.ask !== ask)
      if (kept.waiting.length === before) return undefined
      return (await this.#step(kept, { type: "source-answer", ask, answer, at: this.#now() })).answer
    })
  }

  /** The asks waiting on the person here, oldest first. */
  async asks(): Promise<PersonAsk[]> {
    return structuredClone((await this.#read()).waiting).sort((left, right) => left.at - right.at)
  }

  /**
   * The leases that stand, by borrower and grant, and of one kind (`kind`) or under a need's `correlationId` starting
   * with `correlation`: chosen before they're copied, so a few of a folder's thousands copy only those few.
   */
  async leases(filter: { borrower?: Partial<Borrower>; grant?: string; kind?: Kind; correlation?: string } = {}): Promise<Lease[]> {
    const { kind, correlation, ...chosen } = filter
    const { state } = await this.#read()
    return structuredClone(liveLeases(state, chosen).filter((lease) => (!kind || lease.resource.kind === kind) && (correlation === undefined || !!state.leases[lease.id]?.correlation.startsWith(correlation))))
  }

  async grants(signal?: AbortSignal): Promise<Grant[]> {
    return structuredClone(standingGrants((await this.#read(signal)).state, this.#now()))
  }

  async lease(id: string): Promise<{ lease: Lease; ended?: LeaseEnd } | undefined> {
    const held = (await this.#read()).state.leases[id]
    if (!held) return undefined
    return structuredClone(held.ended ? { lease: held.lease, ended: held.ended.why } : { lease: held.lease })
  }

  async *events(since = 0): AsyncIterable<LeaseEvent> {
    const folder = this.folder
    if (!folder) { for (const event of this.#log) if (event.at >= since) yield event; return }
    // Read without the lock: a log set aside while this reads it can show a stretch twice or not at all.
    for (const name of [EVENTS_BEFORE, EVENTS]) {
      const stream = createReadStream(join(folder, name), { encoding: "utf8" })
      const lines = createInterface({ input: stream, crlfDelay: Infinity })
      try {
        for await (const line of lines) if (line) {
          const event = LeaseEventSchema.parse(JSON.parse(line))
          if (event.at >= since) yield event
        }
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
      } finally { lines.close(); stream.destroy() }
    }
  }

  /**
   * Runs `work` holding the folder's lock, for an adapter keeping a file of its own beside the state (what it placed):
   * read, changed and written back with no other broker between.
   */
  locked<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.#closing) return Promise.reject(new Error("This device's borrowing broker is closed"))
    const next = this.#queue.then(() => this.#withLock(work, signal))
    this.#queue = next.catch(() => undefined)
    return next
  }

  /**
   * Runs `work` holding the folder's lock while `lease` stands, and says how it ended if it doesn't. Nothing `work`
   * does can fall after the lease's revoke: a revoke takes the same lock, so it comes wholly before `work` or sees
   * everything `work` did.
   */
  whileLeased<T>(lease: string, work: () => Promise<T>): Promise<{ done: T } | { ended: LeaseEnd }> {
    return this.locked(async () => {
      const held = (await this.#load()).state.leases[lease]
      if (!held) return { ended: "released" as const }
      return held.ended ? { ended: held.ended.why } : { done: await work() }
    })
  }

  /**
   * What the state reads as now, without the lock or a read of it: a change by any broker over the folder (a grant, a
   * lease issued, ended or renewed, a revoke) moves it, and while it stands every lease stands as it was. Without a
   * folder, a count of the changes made.
   */
  stamp(): Promise<string> {
    return this.folder ? snapshotStamp(this.folder) : Promise.resolve(`memory:${this.#changes}`)
  }

  #now(): number {
    return (this.#options.now ?? Date.now)()
  }

  async #withLock<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    const folder = this.folder
    if (!folder) return work()
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const until = Date.now() + LOCK_WAIT_MS
    for (;;) {
      signal?.throwIfAborted()
      const lock = await acquireHostLock(folder, { purpose: "borrowing", waitMs: 0 })
      if (lock.kind === "held")
        try {
          signal?.throwIfAborted()
          return await work()
        } finally {
          await lock.release()
        }
      if (Date.now() >= until) throw new BorrowingLockTimeout(folder)
      await new Promise((done) => setTimeout(done, 5))
    }
  }

  async #load(): Promise<Kept> {
    const folder = this.folder
    if (!folder) return this.#memory
    this.#store ??= new BorrowingSnapshot(folder, this.account)
    return this.#store.read()
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    // Drain this connection's work, without waiting for another process's broker lock just to close our handle.
    const done = this.#queue.then(() => { this.#store = undefined })
    this.#queue = done.catch(() => undefined)
    return this.#closing = done
  }

  #read(signal?: AbortSignal): Promise<Kept> {
    return this.locked(() => this.#load(), signal)
  }

  /**
   * One change: under the lock, the state as it is on disk, the change, asks waiting for this broker's sources, and
   * the state written back. The change works on a copy of the lists it edits and shares everything else with the state
   * as loaded: a step never edits a record in place, it makes the new state beside the old, so the loaded state stays
   * as it was until the change is written. Copying the whole state took longer than the step.
   */
  #change<T>(work: (kept: Kept) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const pushes: Array<[Borrower, BorrowPush]> = []
    const done = this.locked(async () => {
      const loaded = await this.#load()
      const kept: Kept = { state: { ...loaded.state, grants: { ...loaded.state.grants } }, waiting: [...loaded.waiting], unanswered: [...loaded.unanswered] }
      const events: LeaseEvent[] = []
      this.#effects = { events, pushes }
      try {
        const value = await work(kept)
        await this.#answerWaiting(kept)
        await this.#save(kept, events)
        return value
      } finally {
        this.#effects = undefined
      }
    }, signal)
    return done.then((value) => {
      for (const [borrower, push] of pushes) for (const listener of this.#listeners) listener(structuredClone(borrower), structuredClone(push))
      return structuredClone(value)
    })
  }

  #effects: { events: LeaseEvent[]; pushes: Array<[Borrower, BorrowPush]> } | undefined

  async #step(kept: Kept, input: BrokerInput) {
    if (input.type === "borrow" && !kept.state.devices[this.device]?.online) kept.state = step(kept.state, { type: "device", device: this.device, online: true, at: input.at }).state
    const result = step(kept.state, input)
    kept.state = result.state
    return this.#follow(kept, input, result)
  }

  /** Inputs decided in one step, each result followed as `#step` follows its one. */
  async #stepAll(kept: Kept, inputs: readonly BrokerInput[]): Promise<BrokerStepResult[]> {
    const { state, results } = stepAll(kept.state, inputs)
    kept.state = state
    for (const [index, result] of results.entries()) await this.#follow(kept, inputs[index]!, result)
    return results
  }

  /** A step's effects: its log lines and pushes kept for the change, and its asks to this broker's sources answered. */
  async #follow<R extends BrokerStepResult>(kept: Kept, input: BrokerInput, result: R): Promise<R> {
    const asks: SourceAsk[] = []
    this.#collect(result.effects, asks)
    for (const ask of asks) {
      if (ask.askPerson) kept.waiting.push({ ask, at: input.at })
      else if (!this.#options.sources[ask.resource.kind]) kept.unanswered.push(ask)
      else {
        const answered = await this.#answer(kept, ask)
        if (input.type === "borrow" && answered) result.answer = answered
      }
    }
    return result
  }

  async #answer(kept: Kept, ask: SourceAsk): Promise<BorrowAnswer | undefined> {
    const source = this.#options.sources[ask.resource.kind]
    if (!source) return undefined
    const answer = await source(ask).catch((): SourceAnswer => ({ answer: "unavailable", reason: "error" }))
    const answered = step(kept.state, { type: "source-answer", ask: ask.ask, answer, at: this.#now() })
    kept.state = answered.state
    this.#collect(answered.effects, [])
    return answered.answer
  }

  /** Asks another broker over this folder couldn't answer, for a kind this one serves. */
  async #answerWaiting(kept: Kept): Promise<void> {
    const mine = kept.unanswered.filter((ask) => this.#options.sources[ask.resource.kind])
    if (!mine.length) return
    kept.unanswered = kept.unanswered.filter((ask) => !this.#options.sources[ask.resource.kind])
    for (const ask of mine) if (kept.state.asks[ask.ask]) await this.#answer(kept, ask)
  }

  #collect(effects: ReturnType<typeof step>["effects"], asks: SourceAsk[]): void {
    const into = this.#effects
    for (const effect of effects) {
      if (effect.effect === "log") into?.events.push(effect.event)
      else if (effect.effect === "push") into?.pushes.push([effect.borrower, effect.push])
      else if (effect.effect === "ask" && effect.device === this.device) asks.push(effect.ask)
    }
  }

  /** The log first, then the state, so a crash between leaves a line too many, never a decision unlogged. */
  async #save(kept: Kept, events: readonly LeaseEvent[]): Promise<void> {
    kept.waiting = kept.waiting.filter((waiting) => kept.state.asks[waiting.ask.ask])
    kept.unanswered = kept.unanswered.filter((ask) => kept.state.asks[ask.ask])
    const folder = this.folder
    if (!folder) {
      this.#memory = kept
      this.#changes++
      this.#log.push(...events)
      return
    }
    if (events.length) {
      const log = join(folder, EVENTS)
      await appendFile(log, events.map((event) => `${JSON.stringify(event)}\n`).join(""), { mode: 0o600 })
      const { size } = await stat(log)
      // A log from before there was a limit is let go rather than set aside: kept, every read would parse it whole.
      if (size > 2 * EVENTS_ROTATE_BYTES) await rm(log, { force: true })
      else if (size > EVENTS_ROTATE_BYTES) await rename(log, join(folder, EVENTS_BEFORE))
    }
    await this.#store!.write(kept)
  }
}
