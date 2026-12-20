import { BUILD_WAIT_MOST_MS, type BuildGate, type BuildPass, type BuildWait } from "../contracts/build-gate.js"
import { buildCommand } from "./fin-cost-sampler.js"

/**
 * The build lane: a build or test run an agent starts from its shell takes a slot at the call's gate, before it runs.
 * Three type checks at once held 12 GB on a 36 GB Mac, and what pushes a machine into compression, swap and jetsam is
 * the builds several agents start together, not the agents. So a build goes at once while memory has room for it, and
 * waits for a running one to finish when it hasn't, for a bounded time, after which it runs anyway. With room nothing
 * waits: the lane never makes a build slower than it was without it on a machine that could take it.
 *
 * Everything decided here is pure or driven by the host's clock and readings, so a test world replays it.
 */

const GB = 1024 ** 3
const MINUTE = 60_000

/** How often a waiting build looks at the machine again, besides each time a slot frees. */
export const BUILD_LOOK_MS = 2_000
/**
 * A slot whose call's end was never heard (its hook or stream said nothing, the turn was stopped) frees after this.
 * Builds that take longer still hold their memory, which the next look at free memory reads.
 */
export const BUILD_HOLD_MOST_MS = 15 * MINUTE

/** What one look at the machine tells the lane. */
export interface BuildRoom {
  /** What the system could give apps now (`freeMemory`); undefined where it can't be read. */
  freeBytes?: number
  /** One build's peak here, as this machine measured it (`FinCost.buildMemoryBytes`). */
  peakBytes: number
  /** Left free past the builds, so the system never compresses to fit one (`buildLeave`). */
  leaveBytes: number
  /** The machine reads short of memory now: swap nearly gone or the system's own pressure. */
  pressed: boolean
  /** Where free memory can't be read: how many builds capacity keeps room for (`FinCapacity.builds`). */
  slots: number
  /** The builds running now, each with what its processes hold where that was measured. */
  running: readonly { usedBytes?: number }[]
}

/** What's left free past the builds: a sixteenth of memory, at least 1 GB. */
export function buildLeave(totalBytes: number): number {
  return Math.max(GB, totalBytes / 16)
}

/**
 * Whether one more build fits now. The only build never waits, whatever the machine reads. Past it, a machine short of
 * memory takes none; one whose free memory can be read takes another while what's free, less what each running build
 * may still take before its peak and the margin, holds one more peak; one that can't be read takes capacity's number.
 */
export function buildFits(room: BuildRoom): boolean {
  if (!room.running.length) return true
  if (room.pressed) return false
  if (room.freeBytes === undefined) return room.running.length < Math.max(1, room.slots)
  const coming = room.running.reduce((sum, build) => sum + Math.max(0, room.peakBytes - (build.usedBytes ?? 0)), 0)
  return room.freeBytes - coming - room.leaveBytes >= room.peakBytes
}

/** A build call at the gate: the conversation it runs in (its call tree's one slot), and its shell line. */
export interface BuildCall {
  conversation: string
  command: string
}

/** A slot held: its conversation, its shell line and when it took it. */
export interface BuildHolding {
  conversation: string
  command: string
  since: number
}

export interface BuildLaneDeps {
  /** One look at the machine with the lane's holders (`BuildRoom`): the host reads memory and what they hold. */
  room(holders: readonly BuildHolding[]): Promise<BuildRoom>
  /** Builds running that the lane doesn't hold (the app checks' slots, `BuildSlots`), read at once. */
  others?(): number
  /** Each change in who waits in a conversation: its wait, or undefined once it's through. */
  waits?(conversation: string, wait: BuildWait | undefined): void
  now?(): number
  /** Timers, for a test's clock. */
  setTimer?(run: () => void, ms: number): BuildTimer
}

/** A timer the lane can cancel: a waiter's bound, or its next look. */
export interface BuildTimer {
  cancel(): void
}

interface Waiter {
  call: BuildCall
  since: number
  until: number
  resolve(pass: BuildPass): void
  done: boolean
  timer: BuildTimer
}

/**
 * The lane's slots, one per conversation that runs a build: a conversation holding one passes again at once, so a
 * build that runs a build, or several calls of one turn, take one slot between them. The rest wait in the order they
 * came, each until a look finds room for it, a slot frees, or its bound passes.
 */
export class BuildLane implements BuildGate {
  readonly #deps: BuildLaneDeps
  readonly #held = new Map<string, BuildHolding>()
  readonly #line: Waiter[] = []
  #looking: Promise<void> | undefined
  /** The last read of the room and what it let through: the next waits for it. */
  #turns: Promise<void> = Promise.resolve()
  #again = false
  #ticker: BuildTimer | undefined
  /** The conversations last told they wait. */
  #told = new Set<string>()

  constructor(deps: BuildLaneDeps) {
    this.#deps = deps
  }

  /**
   * Lets a call through once it may run: at once when it isn't a build, when its conversation holds a slot, or while
   * memory has room; else once a slot frees or `budgetMs` (the hook's, at most `BUILD_WAIT_MOST_MS`) passes. A call
   * whose `signal` aborts leaves the line.
   */
  async enter(conversation: string, command: string, budgetMs: number, signal?: AbortSignal): Promise<BuildPass> {
    if (!buildCommand(command)) return { kind: "not-build" }
    const call = { conversation, command }
    this.#expire()
    const held = this.#held.get(call.conversation)
    if (held) return { kind: "held" }
    const now = this.#now()
    // The only build, with nobody in line, goes without a look: nothing to share the machine with.
    if (!this.#held.size && !this.#line.length && !this.#others()) {
      this.#take(call, now)
      return { kind: "room", waitedMs: 0 }
    }
    const bound = Math.max(0, Math.min(budgetMs, BUILD_WAIT_MOST_MS))
    // One at a time, as a look lets waiters through: builds asking together each read a room the others took a slot of.
    const passed = await this.#inTurn(async (): Promise<BuildPass | undefined> => {
      if (this.#held.has(call.conversation)) return { kind: "held" }
      if (this.#line.length || !buildFits(await this.#room())) return undefined
      this.#take(call, now)
      return { kind: "room", waitedMs: 0 }
    })
    if (passed) return passed
    if (!bound || signal?.aborted) {
      if (!signal?.aborted) this.#take(call, now)
      return signal?.aborted ? { kind: "cancelled", waitedMs: 0 } : { kind: "bound", waitedMs: 0 }
    }
    return new Promise<BuildPass>((resolve) => {
      const waiter: Waiter = { call, since: now, until: now + bound, resolve, done: false, timer: { cancel: () => {} } }
      waiter.timer = this.#timer(() => this.#through(waiter, "bound"), bound)
      signal?.addEventListener("abort", () => this.#through(waiter, "cancelled"), { once: true })
      this.#line.push(waiter)
      this.#said()
      this.#tick()
      void this.#look()
    })
  }

  /** A shell call of `conversation` ended: if it was a build, its slot frees and the next in line may take it. */
  ended(conversation: string, command: string): void {
    if (!buildCommand(command) || !this.#held.delete(conversation)) return
    if (this.#line.length) void this.#look()
  }

  /** The slots held now, oldest first. */
  holding(): BuildHolding[] {
    this.#expire()
    return [...this.#held.values()]
  }

  /** The builds waiting now, in the order they go. */
  waiting(): BuildWait[] {
    return this.#line.map((waiter) => this.#wait(waiter))
  }

  #take(call: BuildCall, now: number): void {
    this.#held.set(call.conversation, { conversation: call.conversation, command: call.command, since: now })
  }

  #through(waiter: Waiter, kind: "room" | "bound" | "cancelled"): void {
    if (waiter.done) return
    waiter.done = true
    waiter.timer.cancel()
    this.#line.splice(this.#line.indexOf(waiter), 1)
    // A build past its bound runs, so it holds a slot like any other; a cancelled one never runs.
    if (kind !== "cancelled" && !this.#held.has(waiter.call.conversation)) this.#take(waiter.call, this.#now())
    waiter.resolve({ kind, waitedMs: this.#now() - waiter.since })
    this.#said()
    if (!this.#line.length) {
      this.#ticker?.cancel()
      this.#ticker = undefined
    }
  }

  /** Looks at the machine and lets through, in order, every waiter there's room for; one look at a time. */
  async #look(): Promise<void> {
    if (this.#looking) {
      this.#again = true
      return this.#looking
    }
    this.#looking = this.#inTurn(async () => {
      do {
        this.#again = false
        this.#expire()
        if (!this.#line.length) return
        const room = await this.#room()
        const running = [...room.running]
        // A waiter let through leaves the line, so the look walks a copy of it.
        for (const waiter of this.#line.filter((each) => !each.done)) {
          // A conversation that took a slot meanwhile (another of its calls) lets its waiting calls through with it.
          if (this.#held.has(waiter.call.conversation)) {
            this.#through(waiter, "room")
            continue
          }
          if (!buildFits({ ...room, running })) break
          running.push({})
          this.#through(waiter, "room")
        }
      } while (this.#again)
    }).finally(() => {
      this.#looking = undefined
    })
    return this.#looking
  }

  /** Looks again every `BUILD_LOOK_MS` while anything waits: memory frees without a slot freeing, as other work ends. */
  #tick(): void {
    if (this.#ticker) return
    const next = () => {
      this.#ticker = this.#timer(() => {
        this.#ticker = undefined
        if (!this.#line.length) return
        void this.#look().finally(() => {
          if (this.#line.length && !this.#ticker) next()
        })
      }, BUILD_LOOK_MS)
    }
    next()
  }

  /** Runs `work` once every read of the room before it has let its calls through. */
  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#turns.then(work)
    this.#turns = turn.then(() => {}, () => {})
    return turn
  }

  #room(): Promise<BuildRoom> {
    return this.#deps.room([...this.#held.values()])
  }

  #expire(): void {
    const now = this.#now()
    for (const [conversation, held] of this.#held) if (now - held.since >= BUILD_HOLD_MOST_MS) this.#held.delete(conversation)
  }

  #wait(waiter: Waiter): BuildWait {
    return { conversation: waiter.call.conversation, command: waiter.call.command, since: waiter.since, until: waiter.until, running: this.#held.size + this.#others() }
  }

  /** Tells each conversation in line where it stands, and one that's through that it is. */
  #said(): void {
    const waits = this.#deps.waits
    if (!waits) return
    const first = new Map<string, Waiter>()
    for (const waiter of this.#line) if (!first.has(waiter.call.conversation)) first.set(waiter.call.conversation, waiter)
    for (const conversation of this.#told) if (!first.has(conversation)) waits(conversation, undefined)
    for (const [conversation, waiter] of first) waits(conversation, this.#wait(waiter))
    this.#told = new Set(first.keys())
  }

  #others(): number {
    return this.#deps.others?.() ?? 0
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  #timer(run: () => void, ms: number): BuildTimer {
    if (this.#deps.setTimer) return this.#deps.setTimer(run, ms)
    const timer = setTimeout(run, ms)
    timer.unref?.()
    return { cancel: () => clearTimeout(timer) }
  }
}
