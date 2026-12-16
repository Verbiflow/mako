import type { LifecycleWork } from "../contracts/app-lifecycle.js"
import type { TerminalChunk, TerminalEvent, TerminalRead, TerminalSession } from "../contracts/terminal.js"
import { TERMINAL_READ_HOLD_MS, terminalWork } from "../contracts/terminal.js"
import type { TerminalDaemonClient } from "./client.js"

/** The daemon client whose attachments another device's reads take: its events come here, never to a window. */
export const TERMINAL_READER = "terminal-reads"

/** A shell nobody has read for this long is let go: its reader detaches, and the next read starts from its screen. */
const UNREAD_MS = 2 * 60_000

/** How recently a read shell's output or a write to it keeps a cloud machine from pausing. */
export const TERMINAL_ACTIVE_MS = 60_000

/** How often a cloud machine reads which of its shells run a command (`watchForeground`). */
const FOREGROUND_EVERY_MS = 10_000

/** The most output one read answers with (at least one chunk): the next read asks for the rest. */
const READ_BYTES = 64 * 1024

/** The leading chunks up to `bytes` of text, and always the first. */
function firstBytes(output: readonly TerminalChunk[], bytes: number): TerminalChunk[] {
  const taken: TerminalChunk[] = []
  let size = 0
  for (const chunk of output) {
    size += chunk.data.length
    if (taken.length && size > bytes) break
    taken.push(chunk)
  }
  return taken
}

type Followed = {
  session?: TerminalSession
  /** Output the daemon sent and no read has passed yet: unacknowledged, so the daemon pauses the shell past its window. */
  output: TerminalChunk[]
  removed: boolean
  readAt: number
  activeAt: number
  waiting: Set<() => void>
}

/**
 * A cloud machine's shells as the person's Mac reads them through the account, one held read at a time
 * (`mako:terminal-read`). The machine's daemon numbers each shell's output; a read names the last number it has, which
 * acknowledges everything up to it, so a slow link pauses the shell through the daemon's own flow control instead of
 * piling output up here. A read from before what's kept, or from none, gets the screen as it stands.
 */
export class TerminalReads {
  readonly #client: () => TerminalDaemonClient
  readonly #now: () => number
  readonly #followed = new Map<string, Followed>()
  /** By shell, the command each runs in its foreground, as the daemon last listed them. */
  #running = new Map<string, { command: string; conversation?: string }>()
  #watch: NodeJS.Timeout | undefined
  #settled?: () => void

  constructor(client: () => TerminalDaemonClient, now: () => number = Date.now) {
    this.#client = client
    this.#now = now
  }

  /** The reader's daemon events: output and status for the shells it attached. */
  receive(event: TerminalEvent): void {
    const id = event.type === "output" ? event.sessionId : event.type === "status" ? event.session.id : event.type === "removed" ? event.sessionId : undefined
    const followed = id === undefined ? undefined : this.#followed.get(id)
    if (!followed) return
    if (event.type === "output") {
      followed.output.push({ sequence: event.sequence, data: event.data })
      followed.activeAt = this.#now()
    } else if (event.type === "status") followed.session = event.session
    else followed.removed = true
    for (const wake of followed.waiting) wake()
  }

  /** A write to a shell the person types in: it keeps the machine up as its output does. */
  touched(sessionId: string): void {
    const followed = this.#followed.get(sessionId)
    if (followed) followed.activeAt = this.#now()
  }

  /**
   * The machine's work in its shells, or none: a command running in one, silent or not (`watchForeground`), or one
   * read here that had output or input within `TERMINAL_ACTIVE_MS`.
   */
  work(): LifecycleWork | undefined {
    const running = [...new Set([...this.#running.values()].map(entry => entry.command))]
    return running.length || this.activeUntil() !== undefined ? terminalWork(running) : undefined
  }

  /** Remote input or output holds a shell through this instant, even on a device with no foreground watch. */
  activeUntil(conversation?: string): number | undefined {
    let last = 0
    for (const followed of this.#followed.values()) {
      const owner = followed.session?.conversation
      if (!followed.removed && (!conversation || !owner || owner === conversation))
        last = Math.max(last, followed.activeAt + TERMINAL_ACTIVE_MS + 1)
    }
    return last > this.#now() ? last : undefined
  }

  /** A silent command has no deadline. The machine's next foreground reading tells us when it ends. */
  foregroundBusy(conversation: string, settled: () => void): boolean {
    if (![...this.#running.values()].some(entry => !entry.conversation || entry.conversation === conversation)) return false
    this.#settled = settled
    return true
  }

  /**
   * On a cloud machine: reads every `FOREGROUND_EVERY_MS` which shells run a command, so a silent build keeps the
   * machine awake, and each read's session says it (`TerminalSession.foreground`). The timer holds no process open.
   */
  watchForeground(): void {
    if (this.#watch) return
    const look = () => {
      void this.#client().list().then((sessions) => {
        const previous = this.#running
        this.#running = new Map(sessions.flatMap(session => session.status === "running" && session.foreground
          ? [[session.id, { command: session.foreground, conversation: session.conversation }] as const] : []))
        if (this.#settled && [...previous.keys()].some(id => !this.#running.has(id))) {
          const settled = this.#settled
          this.#settled = undefined
          settled()
        }
      }, () => {})
    }
    look()
    this.#watch = setInterval(look, FOREGROUND_EVERY_MS)
    this.#watch.unref()
  }

  async read(sessionId: string, after: number, holdMs: number): Promise<TerminalRead> {
    this.#forgetUnread()
    const followed = this.#followed.get(sessionId)
    if (followed?.removed) {
      this.#followed.delete(sessionId)
      return { kind: "removed" }
    }
    const first = followed?.output[0]?.sequence
    const kept = followed?.session && (first === undefined ? after >= followed.session.sequence : after >= first - 1)
    if (!followed || after < 0 || !kept) return this.#attach(sessionId)
    followed.readAt = this.#now()
    this.#pass(sessionId, followed, after)
    if (!followed.output.length && holdMs > 0 && followed.session?.status === "running") await this.#wait(followed, Math.min(holdMs, TERMINAL_READ_HOLD_MS))
    if (followed.removed) {
      this.#followed.delete(sessionId)
      return { kind: "removed" }
    }
    return { kind: "output", session: this.#withForeground(followed.session!), output: firstBytes(followed.output, READ_BYTES) }
  }

  /** A shell as a read says it: with the command it runs, as last listed. */
  #withForeground(session: TerminalSession): TerminalSession {
    const copy = { ...session }
    delete copy.foreground
    const running = this.#running.get(session.id)
    if (running) copy.foreground = running.command
    return copy
  }

  /** Lets every shell go, as the terminals domain closes. */
  dispose(): void {
    clearInterval(this.#watch)
    this.#watch = undefined
    for (const followed of this.#followed.values()) for (const wake of followed.waiting) wake()
    this.#followed.clear()
  }

  async #attach(sessionId: string): Promise<TerminalRead> {
    const at = this.#now()
    const followed: Followed = this.#followed.get(sessionId) ?? { output: [], removed: false, readAt: at, activeAt: at, waiting: new Set() }
    this.#followed.set(sessionId, followed)
    try {
      const snapshot = await this.#client().attach(sessionId)
      followed.session = snapshot.session
      followed.output = followed.output.filter((chunk) => chunk.sequence > snapshot.sequence)
      followed.readAt = this.#now()
      return { kind: "snapshot", snapshot }
    } catch (error) {
      this.#followed.delete(sessionId)
      throw error
    }
  }

  /** Output up to `after` reached the reader: dropped here and acknowledged to the daemon, which lets the shell go on. */
  #pass(sessionId: string, followed: Followed, after: number): void {
    const before = followed.output.length
    followed.output = followed.output.filter((chunk) => chunk.sequence > after)
    if (followed.output.length !== before) void this.#client().acknowledge(sessionId, after).catch(() => {})
  }

  #wait(followed: Followed, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        followed.waiting.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      followed.waiting.add(done)
    })
  }

  #forgetUnread(): void {
    const before = this.#now() - UNREAD_MS
    for (const [sessionId, followed] of this.#followed) {
      if (followed.readAt >= before || followed.waiting.size) continue
      this.#followed.delete(sessionId)
      void this.#client().detach(sessionId).catch(() => {})
    }
  }
}
