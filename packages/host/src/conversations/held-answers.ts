import type { AnswerOf, HeldAnswer, HeldAnswerEnd } from "../contracts/held-answers.js"
import { OwnerUnavailableError, RuntimeDisconnectedError } from "../contracts/host-connection.js"

/**
 * Writes kept while the link to the device or cloud Thread they're for is down, and sent again under their one
 * operation id once something says that owner may be back. Only a write its owner settles by its own id belongs here:
 * the owner takes the first and answers a repeat as it answered the first, or refuses it when what it was for is gone,
 * so a held write is applied once however often it goes.
 *
 * `mako:live-permission`: an approval keeps one answer by its digest and a host that restarted refuses one it didn't
 * raise; a question's answer goes as the request of the question's id. Before, a watcher's answer given while its link
 * was down failed as "check that your last action went through", and the person had to answer again once it was back.
 */
export const HELD_ON_LOSS = ["mako:live-permission"] as const
export const heldOnLoss: ReadonlySet<string> = new Set(HELD_ON_LOSS)

export type HeldOnLossChannel = (typeof HELD_ON_LOSS)[number]

export function isHeldOnLoss(channel: string): channel is HeldOnLossChannel {
  return heldOnLoss.has(channel)
}

type HeldLog = (message: string, fields: Record<string, string | number>) => void

/** What the host's windows hear as its answers on their way change: every one now, and the one that just ended. */
type HeldChanged = (held: HeldAnswer[], ended?: HeldAnswerEnd) => void

/** Who a held answer is for: the runtime or cloud Thread that settles it (`owner`), and what it answers. */
export type HeldFor = HeldAnswer & { owner: string }

type Stopped = { outcome: "cancelled" | "dropped"; reason: string }

/**
 * How one answer is held: whether a try may have reached its owner before this host held it (`uncertain`: a host that
 * stopped tried it), and what's done as it's first held here (`began`) and as it ends here (`ended`, not as this host
 * stops), which keeps it on disk meanwhile. An answer given again that joins the one held changes none of these.
 */
export type HeldHow = { uncertain?: boolean; began?: () => void; ended?: () => void }

/**
 * A refusal its owner gave a try sent as a new operation (over a direct route that opened) after an earlier try may
 * have reached it: the owner may have refused it for having taken that one (an approval already answered, an ask no
 * longer open), so it's said as perhaps taken, and read back.
 */
export class RefusedAfterLossError extends Error {
  readonly unconfirmed = true
}

type Held = {
  of: HeldFor
  /** Whether a try may have reached the owner. */
  uncertain: boolean
  how: HeldHow
  /** Its wait for its owner's next sign of being back, armed before each try: true then, false to stop. */
  wake?: (back: boolean) => void
  /** Waiting for its owner, no try on its way: what the person can take back. */
  waiting?: true
  /** Why it stopped waiting, when taken back or let go here. */
  stopped?: Stopped
  /** What it ended with for stopping here, which its end says. */
  stoppedWith?: Error
}

/** `T`: what the owner answers a write with, as its caller takes it. */
export class HeldAnswers<T> {
  readonly #log: HeldLog
  readonly #changed: HeldChanged
  /** Held writes by what they send: the same answer given again (another window, a reload) joins the first. */
  readonly #held = new Map<string, { held: Held; delivered: Promise<T> }>()
  #closed = false

  constructor(log: HeldLog, changed: HeldChanged) {
    this.#log = log
    this.#changed = changed
  }

  /**
   * The answers on their way now, sent or held: each shown so in every window, whose own call may have stopped waiting
   * (45 s) while its first try still repeats (`sendWithRepeats`) or after it was held. One taken back while a try was on
   * its way stays until that try ends, since it may still land.
   */
  held(): HeldAnswer[] {
    // One stopped while it waited ends now, though its end is said a moment later.
    return [...this.#held.values()].filter(({ held }) => !(held.waiting && held.stopped)).map(({ held: { of, waiting } }) =>
      ({ conversationId: of.conversationId, requestId: of.requestId, ...waiting && { waiting } }))
  }

  /**
   * Sends `send` until it's answered. A loss (`RuntimeDisconnectedError`: the link dropped, or the owner's did with the
   * answer on its way) keeps it until `back` is next called for its owner, and it goes again; the owner's answer, a
   * value or a refusal, settles it. An owner the cloud found off before anything reached it refuses it as that, as any
   * call to a device that's off is, unless an earlier try may have reached it: then it waits for the owner too. `send`
   * is one operation, mostly: every call of it carries the same id, and it's told whether an earlier try may have
   * reached the owner. `key` names what it sends.
   */
  deliver(key: string, of: HeldFor, send: (uncertain: boolean) => Promise<T>, how: HeldHow = {}): Promise<T> {
    const joined = this.#held.get(key)
    // Taken back while a try was on its way, and given again: it goes once that try ends, as its answer if it landed.
    if (joined?.held.stopped) return joined.delivered.catch(() => this.deliver(key, of, send, how))
    if (joined) return joined.delivered
    const held: Held = { of, how, uncertain: !!how.uncertain }
    how.began?.()
    const delivered = this.#settle(key, held, send)
    this.#held.set(key, { held, delivered })
    this.#changed(this.held())
    return delivered
  }

  /** Delivers it, and tells the windows how it ended. */
  async #settle(key: string, held: Held, send: (uncertain: boolean) => Promise<T>): Promise<T> {
    try {
      const value = await this.#deliver(held, send)
      this.#end(key, held, { outcome: "taken" })
      return value
    } catch (error) {
      // A host that stops says nothing: its windows read what's held again as it's back. One stopped here says so, as
      // perhaps taken where a try may have reached its owner; a refusal its owner gave meanwhile is said as that.
      const stopped = held.stopped && error === held.stoppedWith ? { ...held.stopped, ...held.uncertain && { unconfirmed: true as const } } : undefined
      const unconfirmed = error instanceof RefusedAfterLossError && { unconfirmed: true as const }
      this.#end(key, held, this.#closed ? undefined : stopped ?? { outcome: "refused", reason: error instanceof Error ? error.message : String(error), ...unconfirmed })
      throw error
    }
  }

  async #deliver(held: Held, send: (uncertain: boolean) => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      // Armed before the try: an owner that comes back while it fails still has it sent again.
      const back = new Promise<boolean>((resolve) => (held.wake = resolve))
      try {
        const value = await send(held.uncertain)
        if (tries) this.#log("a held answer was taken", { stage: "send", outcome: "applied", held: tries })
        return value
      } catch (error) {
        if (!(error instanceof RuntimeDisconnectedError) || this.#closed) throw error
        held.uncertain ||= error.unconfirmed
        if (held.stopped) throw this.#stopped(held, held.stopped)
        if (error instanceof OwnerUnavailableError && !held.uncertain) throw error
        this.#log("an answer waits for the link to its owner", { stage: "send", outcome: "held", held: tries, delivery: held.uncertain ? "unconfirmed" : "not-applied" })
        held.waiting = true
        this.#changed(this.held())
        if (!await back) throw held.stopped ? this.#stopped(held, held.stopped) : error
        delete held.waiting
        this.#changed(this.held())
      } finally {
        held.wake = undefined
      }
    }
  }

  /** It stopped waiting here: said as unsent, or as perhaps taken when a try may have reached its owner. */
  #stopped(held: Held, stopped: Stopped): Error {
    held.stoppedWith = held.uncertain
      ? new RuntimeDisconnectedError(true, held.of.conversationId, `${stopped.reason} It may have reached its device before the link dropped.`)
      : new Error(stopped.reason)
    return held.stoppedWith
  }

  #end(key: string, held: Held, ended: { outcome: "taken" } | { outcome: "refused" | "cancelled" | "dropped"; reason: string; unconfirmed?: true } | undefined): void {
    if (this.#held.get(key)?.held !== held) return
    this.#held.delete(key)
    // A host that stops keeps it, to send again as it starts.
    if (!this.#closed) held.how.ended?.()
    if (!ended) return
    this.#changed(this.held(), { conversationId: held.of.conversationId, requestId: held.of.requestId, ...ended })
  }

  /** The person took back their answer to `answer.requestId` before it reached its device: it isn't sent again. */
  cancel(answer: AnswerOf): boolean {
    return this.#stop((of) => of.conversationId === answer.conversationId && of.requestId === answer.requestId,
      { outcome: "cancelled", reason: "You took your answer back before it was sent." })
  }

  /**
   * What's held for these conversations, or for every one, is let go and said so (`reason`): no longer listed here,
   * moved to another device or cloud Thread, or kept under an account this Mac no longer uses.
   */
  drop(conversations: ReadonlySet<string> | "all", reason: string): void {
    this.#stop((of) => conversations === "all" || conversations.has(of.conversationId), { outcome: "dropped", reason })
  }

  #stop(which: (of: HeldFor) => boolean, why: Stopped): boolean {
    let stopped = false
    let onItsWay = false
    for (const { held } of this.#held.values()) {
      if (held.stopped || !which(held.of)) continue
      held.stopped = why
      stopped = true
      // Waiting, it ends now; on its way, it ends with that try's answer, and every window hears it's no longer waiting.
      if (held.waiting) held.wake?.(false)
      else onItsWay = true
    }
    if (onItsWay) this.#changed(this.held())
    return stopped
  }

  /**
   * `owner` may be back: a direct route to it opened or closed, the account said it woke, it answered a check, or its
   * events came. With no owner, this computer's own link came back (the gateway's opened again, or it woke), which may
   * reach every owner.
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
