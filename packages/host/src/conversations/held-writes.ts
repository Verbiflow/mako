import type { HeldWrite, HeldWriteEnd } from "../contracts/held-writes.js"
import { OwnerUnavailableError, RuntimeDisconnectedError } from "../contracts/host-connection.js"

/**
 * Answers this host keeps while the link to the device or cloud Thread they're for is down, sent again under their one
 * operation id. The owner settles each by its own id: an approval keeps one answer by its digest and a host that
 * restarted refuses one it didn't raise; a question's answer goes as the request of the question's id. So it's taken
 * once however often it goes. Before, a watcher's answer given while its link was down failed as "check that your last
 * action went through", and the person had to answer again once it was back.
 *
 * A message or a steer is held too, but only once its answer was lost on its way, and goes again through the host the
 * first went to (`SendAgain`, `mako:live-resend`), never as itself: a repeat of one could reach an owner without the
 * first's receipt, a restored or restarted one, and be taken twice.
 */
export const heldOnLoss: ReadonlySet<string> = new Set(["mako:live-permission"])

type HeldLog = (message: string, fields: Record<string, string | number>) => void

/** What the host's windows hear as its writes on their way change: every one now, and the one that just ended. */
type HeldChanged = (held: HeldWrite[], ended?: HeldWriteEnd) => void

/** Who a held write is for: the runtime or cloud Thread that settles it (`owner`), and what it is. */
export type HeldFor = HeldWrite & { owner: string }

/**
 * What a message sends again after a loss that may have reached its owner: its value, or undefined when the owner can't
 * say the first never reached a host before it. The message then ends with its loss, and its sender follows it by its
 * receipt.
 */
export type SendAgain<T> = () => Promise<{ value: T } | undefined>

type Stopped = { outcome: "cancelled" | "dropped"; reason: string }

type Held<T> = {
  of: HeldFor
  /** A message's way to go again once lost; an answer goes again as itself. */
  again?: SendAgain<T>
  /** The loss that may have reached the owner, once one did: from then on it's said as perhaps taken. */
  lost?: RuntimeDisconnectedError
  /** Shown in every window: an answer from its first try, a message once it's held. */
  listed: boolean
  /** Its wait for its owner's next sign of being back: true then, false to stop. */
  wake?: (back: boolean) => void
  /** Why it stopped waiting, when taken back or let go here. */
  stopped?: Stopped
}

const STOPPED_WORDS = {
  answer: { cancelled: "You took your answer back before it was sent.", dropped: "This Thread is no longer listed here, so your answer wasn't sent." },
  message: { cancelled: "You dismissed your message before it was sent again.", dropped: "This Thread is no longer listed here, so your message wasn't sent again." },
} as const

/** `T`: what the owner answers a write with, as its caller takes it. */
export class HeldWrites<T> {
  readonly #log: HeldLog
  readonly #changed: HeldChanged
  /** Held writes by what they send: the same write made again (another window, a reload) joins the first. */
  readonly #held = new Map<string, { held: Held<T>; delivered: Promise<T> }>()
  #closed = false

  constructor(log: HeldLog, changed: HeldChanged) {
    this.#log = log
    this.#changed = changed
  }

  /**
   * The writes on their way now that windows show: each answer sent or held, and each message held. A window's own call
   * may have stopped waiting (45 s) while the first try still repeats (`sendWithRepeats`) or after it was held.
   */
  held(): HeldWrite[] {
    return [...this.#held.values()].filter(({ held }) => held.listed && !held.stopped)
      .map(({ held: { of } }) => ({ kind: of.kind, conversationId: of.conversationId, requestId: of.requestId }))
  }

  /**
   * Sends `send` until it's answered. A loss (`RuntimeDisconnectedError`: the link dropped, or the owner's did with the
   * write on its way) keeps it until `back` is next called for its owner, and it goes again; the owner's answer, a value
   * or a refusal, settles it. An owner the cloud found off before anything reached it refuses it as that, as any call
   * to a device that's off is, unless an earlier try may have reached it: then it waits for the owner too. `send` is
   * one operation: every call of it carries the same id. `key` names what it sends.
   *
   * With `again` (a message or steer), a loss known to precede its owner fails at once, as it would unheld: its sender's
   * outbox sends it again in order. One that may have reached the owner is held, and `again` goes in its place.
   */
  deliver(key: string, of: HeldFor, send: () => Promise<T>, again?: SendAgain<T>): Promise<T> {
    const joined = this.#held.get(key)
    if (joined) return joined.delivered
    const held: Held<T> = { of, ...again && { again }, listed: !again }
    const delivered = this.#settle(key, held, send)
    this.#held.set(key, { held, delivered })
    if (held.listed) this.#changed(this.held())
    return delivered
  }

  /** Delivers it, and tells the windows how it ended. */
  async #settle(key: string, held: Held<T>, send: () => Promise<T>): Promise<T> {
    try {
      const value = await this.#deliver(held, send)
      this.#end(key, held, { outcome: "taken" })
      return value
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      // A host that stops says nothing: its windows read what's held again as it's back.
      this.#end(key, held, held.stopped ?? (this.#closed ? undefined : error === held.lost ? { outcome: "unconfirmed", reason } : { outcome: "refused", reason }))
      throw error
    }
  }

  async #deliver(held: Held<T>, send: () => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      // Armed before the try: an owner that comes back while it fails still has it sent again.
      const back = new Promise<boolean>((resolve) => (held.wake = resolve))
      try {
        const value = held.lost && held.again ? await this.#again(held.again, held.lost, tries) : await send()
        if (tries) this.#log("a held write was taken", { stage: "send", outcome: "applied", kind: held.of.kind, held: tries })
        return value
      } catch (error) {
        if (!(error instanceof RuntimeDisconnectedError) || this.#closed || error === held.lost) throw error
        // A loss that may have reached the owner stays the write's loss: a later one before anything did can't undo it.
        if (error.unconfirmed) held.lost ??= error
        if (held.stopped) throw this.#stopped(held, held.stopped)
        if (!held.lost && (held.again || error instanceof OwnerUnavailableError)) throw error
        if (!held.listed) {
          held.listed = true
          this.#changed(this.held())
        }
        this.#log("a write waits for the link to its owner", { stage: "send", outcome: "held", kind: held.of.kind, held: tries, delivery: held.lost ? "unconfirmed" : "not-applied" })
        if (!(await back)) throw held.stopped ? this.#stopped(held, held.stopped) : held.lost ?? error
      } finally {
        held.wake = undefined
      }
    }
  }

  /** A message sent again through the host the first went to; one that can't say ends with the first's loss. */
  async #again(again: SendAgain<T>, lost: RuntimeDisconnectedError, tries: number): Promise<T> {
    const answer = await again()
    if (answer) return answer.value
    this.#log("a held write's owner can't say it never took it", { stage: "send", outcome: "unconfirmed", held: tries })
    throw lost
  }

  /** It stopped waiting here: said as unsent, or as perhaps taken when a try may have reached its owner. */
  #stopped(held: Held<T>, stopped: Stopped): Error {
    if (!held.lost) return new Error(stopped.reason)
    return new RuntimeDisconnectedError(true, held.of.conversationId, `${stopped.reason} It may have reached its device before the link dropped.`)
  }

  #end(key: string, held: Held<T>, ended: { outcome: "taken" } | { outcome: Exclude<HeldWriteEnd["outcome"], "taken">; reason: string } | undefined): void {
    if (this.#held.get(key)?.held !== held) return
    this.#held.delete(key)
    if (!ended || !held.listed) return
    this.#changed(this.held(), { kind: held.of.kind, conversationId: held.of.conversationId, requestId: held.of.requestId, ...ended })
  }

  /** The person took back `write` before it went again: it isn't sent again. */
  cancel(write: HeldWrite): boolean {
    return this.#stop((of) => of.kind === write.kind && of.conversationId === write.conversationId && of.requestId === write.requestId, "cancelled")
  }

  /** These conversations are no longer listed here: what's held for them is let go. */
  drop(conversations: ReadonlySet<string>): void {
    this.#stop((of) => conversations.has(of.conversationId), "dropped")
  }

  #stop(which: (of: HeldFor) => boolean, outcome: Stopped["outcome"]): boolean {
    let stopped = false
    for (const { held } of this.#held.values()) {
      if (held.stopped || !which(held.of)) continue
      held.stopped = { outcome, reason: STOPPED_WORDS[held.of.kind][outcome] }
      // Waiting, it ends now; on its way, it ends with that try's answer.
      held.wake?.(false)
      stopped = true
    }
    return stopped
  }

  /**
   * `owner` may be back: a direct route to it opened or closed, the account said it woke, or its events came. With no
   * owner, this computer's own link came back (the gateway's opened again, or it woke), which may reach every owner.
   */
  back(owner?: string): void {
    for (const { held } of this.#held.values()) if (owner === undefined || held.of.owner === owner) held.wake?.(true)
  }

  /** The host is stopping: each held write fails with its last loss, and nothing is kept. */
  close(): void {
    this.#closed = true
    for (const { held } of this.#held.values()) held.wake?.(false)
  }
}
