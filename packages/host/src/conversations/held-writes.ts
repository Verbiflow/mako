import { localWords } from "@mako/protocol/computer-words"
import type { HeldWrite, HeldWriteEnd, HeldWriteOutcome, WriteOf } from "../contracts/held-writes.js"
import { OwnerUnavailableError, RuntimeDisconnectedError } from "../contracts/host-connection.js"

/**
 * Answers this host keeps while the link to the device or cloud Thread they're for is down, sent again under their one
 * operation id. The owner settles each by its own id: an approval keeps one answer by its digest and a host that
 * restarted refuses one it didn't raise; a question's answer goes as the request of the question's id. So it's taken
 * once however often it goes. Before, a watcher's answer given while its link was down failed as "check that your last
 * action went through", and the person had to answer again once it was back. An answer to a device that's off (asleep,
 * or its app quit) has nowhere else to wait, so it waits here until the device wakes (`waitWhileOff`).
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
export type HeldFor = WriteOf & { owner: string }

/**
 * What a message sends again after a loss that may have reached its owner: its value, or undefined when the owner can't
 * say the first never reached a host before it. The message then ends with its loss, and its sender follows it by its
 * receipt.
 */
export type SendAgain<T> = () => Promise<{ value: T } | undefined>

type Stopped = { outcome: "cancelled" | "dropped"; reason: string }

/** Why what's held for a conversation is let go here: no longer listed, moved to another owner, or under another account. */
export type DropWhy = "unlisted" | "moved" | "account"

/**
 * How a held write goes: a message's way to go again once lost, and what to do each time it starts to wait.
 * `waitWhileOff`: refused by the cloud because its device is off, before anything reached it, it waits for the device to
 * wake rather than failing as off. An answer has nowhere else to wait; a message isn't, as the account keeps it for its
 * device by its id.
 */
export type HeldHow<T> = {
  again?: SendAgain<T>
  waitWhileOff?: true
  /**
   * Its owner is watched for coming back, which nothing else may say: a device back within seconds is never said quiet,
   * and one whose agent waits for this write sends nothing.
   */
  away?: () => void
}

type Held<T> = {
  of: HeldFor
  /** A message's way to go again once lost; an answer goes again as itself. */
  again?: SendAgain<T>
  /** Refused as off before anything reached its device, it waits for the device to wake (`HeldHow`). */
  waitWhileOff?: true
  /** The loss that may have reached the owner, once one did: from then on it's said as perhaps taken. */
  lost?: RuntimeDisconnectedError
  /** Shown in every window: an answer from its first try, a message once it's held. */
  listed: boolean
  /** Its wait for its owner's next sign of being back, armed before each try: true then, false to stop. */
  wake?: (back: boolean) => void
  /** Waiting for its owner, no try on its way: what the person can take back. */
  waiting?: true
  /** Why it stopped waiting, when taken back or let go here. */
  stopped?: Stopped
  /** What it ended with for stopping here, which its end says. */
  stoppedWith?: Error
}

const STOPPED_WORDS = {
  answer: {
    cancelled: "You took your answer back before it was sent.",
    unlisted: "This Thread is no longer listed here, so your answer wasn't sent.",
    moved: "This Thread moved, so your answer wasn't sent. Answer it where it runs now.",
    account: localWords("This Mac is signed in to another account now, so your answer wasn't sent."),
  },
  message: {
    cancelled: "You dismissed your message before it was sent again.",
    unlisted: "This Thread is no longer listed here, so your message wasn't sent again.",
    moved: "This Thread moved, so your message wasn't sent again. Send it where it runs now.",
    account: localWords("This Mac is signed in to another account now, so your message wasn't sent again."),
  },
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
   * may have stopped waiting (45 s) while the first try still repeats (`sendWithRepeats`) or after it was held. One
   * taken back while a try was on its way stays until that try ends, since it may still land; one stopped while it
   * waited ends now, though its end is said a moment later.
   */
  held(): HeldWrite[] {
    return [...this.#held.values()].filter(({ held }) => held.listed && !(held.waiting && held.stopped))
      .map(({ held: { of, waiting } }) => ({ kind: of.kind, conversationId: of.conversationId, requestId: of.requestId, ...waiting && { waiting } }))
  }

  /**
   * Sends `send` until it's answered. A loss (`RuntimeDisconnectedError`: the link dropped, or the owner's did with the
   * write on its way) keeps it until `back` is next called for its owner, and it goes again; the owner's answer, a value
   * or a refusal, settles it. An owner the cloud found off before anything reached it refuses it as that, as any call
   * to a device that's off is, unless an earlier try may have reached it or it `waitWhileOff`: then it waits for the
   * owner too. `send` is
   * one operation: every call of it carries the same id. `key` names what it sends.
   *
   * With `again` (a message or steer), a loss known to precede its owner fails at once, as it would unheld: its sender's
   * outbox sends it again in order. One that may have reached the owner is held, and `again` goes in its place. `away`,
   * each time it starts to wait.
   */
  deliver(key: string, of: HeldFor, send: () => Promise<T>, how: HeldHow<T> = {}): Promise<T> {
    const joined = this.#held.get(key)
    // Taken back while a try was on its way, and made again: it goes once that try ends, as its answer if it landed.
    if (joined?.held.stopped) return joined.delivered.catch(() => this.deliver(key, of, send, how))
    if (joined) return joined.delivered
    const { again, away, waitWhileOff } = how
    const held: Held<T> = { of, ...again && { again }, ...waitWhileOff && { waitWhileOff }, listed: !again }
    const delivered = this.#settle(key, held, send, away)
    this.#held.set(key, { held, delivered })
    if (held.listed) this.#changed(this.held())
    return delivered
  }

  /** Delivers it, and tells the windows how it ended. */
  async #settle(key: string, held: Held<T>, send: () => Promise<T>, away: (() => void) | undefined): Promise<T> {
    try {
      const value = await this.#deliver(held, send, away)
      this.#end(key, held, { outcome: "taken" })
      return value
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      // A host that stops says nothing: its windows read what's held again as it's back. One stopped here says so, as
      // perhaps taken where a try may have reached its owner; a refusal its owner gave meanwhile is said as that.
      const stopped = held.stopped && error === held.stoppedWith ? { ...held.stopped, ...held.lost && { perhapsTaken: true as const } } : undefined
      this.#end(key, held, stopped ?? (this.#closed ? undefined : error === held.lost ? { outcome: "unconfirmed", reason } : { outcome: "refused", reason }))
      throw error
    }
  }

  async #deliver(held: Held<T>, send: () => Promise<T>, away: (() => void) | undefined): Promise<T> {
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
        const off = !held.lost && error instanceof OwnerUnavailableError
        if (!held.lost && (held.again || (off && !held.waitWhileOff))) throw error
        this.#log(off ? "a write waits for its owner to wake" : "a write waits for the link to its owner", { stage: "send", outcome: "held", kind: held.of.kind, held: tries, delivery: held.lost ? "unconfirmed" : "not-applied" })
        held.listed = true
        held.waiting = true
        this.#changed(this.held())
        away?.()
        if (!(await back)) throw held.stopped ? this.#stopped(held, held.stopped) : held.lost ?? error
        delete held.waiting
        this.#changed(this.held())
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
    held.stoppedWith = held.lost
      ? new RuntimeDisconnectedError(true, held.of.conversationId, `${stopped.reason} It may have reached its device before the link dropped.`)
      : new Error(stopped.reason)
    return held.stoppedWith
  }

  #end(key: string, held: Held<T>, ended: HeldWriteOutcome | undefined): void {
    if (this.#held.get(key)?.held !== held) return
    this.#held.delete(key)
    if (!ended || !held.listed) return
    this.#changed(this.held(), { kind: held.of.kind, conversationId: held.of.conversationId, requestId: held.of.requestId, ...ended })
  }

  /** The person took back `write` before it went again: it isn't sent again. */
  cancel(write: WriteOf): boolean {
    return this.#stop((of) => of.kind === write.kind && of.conversationId === write.conversationId && of.requestId === write.requestId, "cancelled", "cancelled")
  }

  /** What's held for these conversations, or for every one, is let go, and said so by why (`DropWhy`). */
  drop(conversations: ReadonlySet<string> | "all", why: DropWhy): void {
    this.#stop((of) => conversations === "all" || conversations.has(of.conversationId), "dropped", why)
  }

  #stop(which: (of: HeldFor) => boolean, outcome: Stopped["outcome"], why: keyof (typeof STOPPED_WORDS)["answer"]): boolean {
    let stopped = false
    let onItsWay = false
    for (const { held } of this.#held.values()) {
      if (held.stopped || !which(held.of)) continue
      held.stopped = { outcome, reason: STOPPED_WORDS[held.of.kind][why] }
      stopped = true
      // Waiting, it ends now; on its way, it ends with that try's answer, and every window hears it's no longer waiting.
      if (held.waiting) held.wake?.(false)
      else onItsWay ||= held.listed
    }
    if (onItsWay) this.#changed(this.held())
    return stopped
  }

  /**
   * `owner` may be back: a direct route to it opened or closed, the account said it woke, it answered a check, or its
   * events came. With no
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
