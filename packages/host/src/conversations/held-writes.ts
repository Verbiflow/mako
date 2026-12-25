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
export const HELD_ON_LOSS = ["mako:live-permission"] as const
export const heldOnLoss: ReadonlySet<string> = new Set(HELD_ON_LOSS)

export type HeldOnLossChannel = (typeof HELD_ON_LOSS)[number]

export function isHeldOnLoss(channel: string): channel is HeldOnLossChannel {
  return heldOnLoss.has(channel)
}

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
* How a held write goes: a message's way to go again once lost. `waitWhileOff`: refused by the cloud because its device
 * is off, before anything reached it, it waits for the device to wake rather than failing as off. An answer has nowhere
 * else to wait; a message isn't, as the account keeps it for its device by its id. The account says when the device
 * links again after any call to it the gateway refused as off (`device-quiet` with no `since`), so nothing here looks.
 * For an answer a host that stopped tried, that try's loss (`lost`), so it's held as perhaps taken from the start; and
 * what's done as it's first held here (`began`) and as it ends here (`ended`, not as this host stops), which keeps an
 * answer on disk meanwhile. A write made again that joins the one held changes none of these.
 */
export type HeldHow<T> = {
  again?: SendAgain<T>
  waitWhileOff?: true
  lost?: RuntimeDisconnectedError
  began?: () => void
  ended?: () => void
}

type Held<T> = {
  of: HeldFor
  how: HeldHow<T>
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
  /** Its conversation's turn waits on it (`#wakeInOrder`): called once it's held again or ended, not on every try. */
  tried?: () => void
  /** Waiting for its owner, no try on its way: what the person can take back. */
  waiting?: true
  /** Held only behind an older write of its conversation (`#older`): it goes once the writes before it end. */
  behind?: true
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
  /** Conversations whose held writes are being woken in turn; `again`: a sign came meanwhile, so another round follows. */
  readonly #waking = new Map<string, { again: boolean }>()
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
   * owner too. `send` is one operation, mostly: every call of it carries the same id, and it's told whether an earlier
   * try may have reached the owner. `key` names what it sends.
   *
   * With `again` (a message or steer), a loss known to precede its owner fails at once, as it would unheld: its sender's
   * outbox sends it again in order. One that may have reached the owner is held, and `again` goes in its place.
   */
  deliver(key: string, of: HeldFor, send: () => Promise<T>, how: HeldHow<T> = {}): Promise<T> {
    return this.#join(key, of, send, how, undefined)
  }

  /** `lost`: the loss of the one this was made again after, which it keeps: a message lost once never goes as itself. */
  #join(key: string, of: HeldFor, send: () => Promise<T>, how: HeldHow<T>, lost: RuntimeDisconnectedError | undefined): Promise<T> {
    const joined = this.#held.get(key)
    // Taken back while a try was on its way, and made again: it goes once that try ends, as its answer if it landed.
    // It doesn't keep the first's place among its conversation's writes: the person made it again after the writes
    // made since, so it goes after them, in the order the person made them (`#older`, `#wakeInOrder`). Kept in the
    // first's place, a message the person took back and sent again would reach the agent before ones they sent
    // while it was taken back.
    if (joined?.held.stopped) {
      const stopped = joined.held
      // Its loss as it ended: a try still out as this joins may yet have reached the owner.
      return joined.delivered.catch(() => this.#join(key, of, send, how, stopped.lost ?? lost))
    }
    if (joined) return joined.delivered
    const { again, waitWhileOff } = how
    const carried = how.lost ?? (again && lost)
    const held: Held<T> = { of, how, ...again && { again }, ...waitWhileOff && { waitWhileOff }, ...carried && { lost: carried }, listed: !again || !!carried }
    how.began?.()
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
      this.#answered(held)
      return value
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      // A host that stops says nothing: its windows read what's held again as it's back. One stopped here says so, as
      // perhaps taken where a try may have reached its owner, and so is an answer its owner refused after such a try,
      // over whatever path: the owner may refuse a repeat for having taken the first (an approval already answered, a
      // host that restarted and didn't raise it, an ask no longer open).
      const stopped = held.stopped && error === held.stoppedWith ? { ...held.stopped, ...held.lost && { perhapsTaken: true as const } } : undefined
      const unconfirmed = error === held.lost ? { outcome: "unconfirmed" as const, reason } : held.lost && !held.again
        ? { outcome: "unconfirmed" as const, reason: `${reason} It may have reached its device before the link dropped.` } : undefined
      this.#end(key, held, stopped ?? (this.#closed ? undefined : unconfirmed ?? { outcome: "refused", reason }))
      throw error
    }
  }

  async #deliver(held: Held<T>, send: () => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      // Armed before the try: an owner that comes back while it fails still has it sent again.
      const back = new Promise<boolean>((resolve) => (held.wake = resolve))
      try {
        const value = await this.#try(held, send, tries)
        if (tries) this.#log("a held write was taken", { stage: "send", outcome: "applied", kind: held.of.kind, held: tries })
        return value
      } catch (error) {
        if (!(error instanceof RuntimeDisconnectedError) || this.#closed || error === held.lost) throw error
        const first = error.unconfirmed && !held.lost
        // A loss that may have reached the owner stays the write's loss: a later one before anything did can't undo it.
        if (error.unconfirmed) held.lost ??= error
        if (held.stopped) throw this.#stopped(held, held.stopped)
        const off = !held.lost && error instanceof OwnerUnavailableError
        if (!held.lost && (held.again || (off && !held.waitWhileOff))) throw error
        // The gateway carries a message on its way across its owner's relink, and answers one it couldn't as unknown
        // only once that owner is back (or past its quiet moment); nothing else may follow, as its agent may have nothing
        // to say. So a message's first such loss goes again once at once, through its owner's check: an owner still
        // away refuses it unapplied, and then only the owner's own signals send it. An answer's tries repeat it already.
        // One made after a write of its conversation still held waits for it instead, in order.
        if (first && held.again) {
          if (!this.#older(held)) continue
          held.behind = true
        }
        this.#log(off ? "a write waits for its owner to wake" : "a write waits for the link to its owner", { stage: "send", outcome: "held", kind: held.of.kind, held: tries, delivery: held.lost ? "unconfirmed" : "not-applied" })
        held.listed = true
        held.waiting = true
        this.#changed(this.held())
        this.#tried(held)
        if (!(await back)) throw held.stopped ? this.#stopped(held, held.stopped) : held.lost ?? error
        // Taken back as it was woken: it doesn't go.
        if (held.stopped) throw this.#stopped(held, held.stopped)
        delete held.waiting
        delete held.behind
        this.#changed(this.held())
      } finally {
        held.wake = undefined
      }
    }
  }

  /** One try: the write itself, or a lost message through its owner's check. */
  #try(held: Held<T>, send: () => Promise<T>, tries: number): Promise<T> {
    return held.lost && held.again ? this.#again(held.again, held.lost, tries) : send()
  }

  /** Whether a write of `held`'s conversation made before it is still on its way or held. */
  #older(held: Held<T>): boolean {
    for (const { held: other } of this.#held.values()) {
      if (other === held) return false
      if (other.of.conversationId === held.of.conversationId) return true
    }
    return false
  }

  /** Its owner answered, so it's reachable: what's held for it goes now, in order. */
  #answered(held: Held<T>): void {
    for (const { held: other } of this.#held.values()) if (other.wake && other.of.owner === held.of.owner) return this.back(held.of.owner)
  }

  /** Settles once `held` is held again or ended. */
  #turn(held: Held<T>): Promise<void> {
    return new Promise<void>((resolve) => (held.tried = resolve))
  }

  #tried(held: Held<T>): void {
    const tried = held.tried
    held.tried = undefined
    tried?.()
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
    // A host that stops keeps it, to send again as it starts.
    if (!this.#closed) held.how.ended?.()
    this.#tried(held)
    // One held only behind it goes now, however it ended.
    const conversation = held.of.conversationId
    for (const { held: other } of this.#held.values()) {
      if (!this.#closed && other.behind && other.of.conversationId === conversation) {
        this.#wakeInOrder(conversation)
        break
      }
    }
    if (!ended || !held.listed) return
    this.#changed(this.held(), { kind: held.of.kind, conversationId: held.of.conversationId, requestId: held.of.requestId, ...ended })
  }

  /**
   * The person took back `write` before it went again: it isn't sent again. Settles once one that waited has ended here,
   * so what `ended` does (forgetting it on disk) has begun.
   */
  cancel(write: WriteOf): Promise<void> {
    return this.#stop((of) => of.kind === write.kind && of.conversationId === write.conversationId && of.requestId === write.requestId, "cancelled", "cancelled")
  }

  /** What's held for these conversations, or for every one, is let go, and said so by why (`DropWhy`). */
  drop(conversations: ReadonlySet<string> | "all", why: DropWhy): void {
    void this.#stop((of) => conversations === "all" || conversations.has(of.conversationId), "dropped", why)
  }

  /** Settles once each that waited has ended; one on its way ends with its try. */
  #stop(which: (of: HeldFor) => boolean, outcome: Stopped["outcome"], why: keyof (typeof STOPPED_WORDS)["answer"]): Promise<void> {
    const ending: Promise<T>[] = []
    let onItsWay = false
    for (const { held, delivered } of this.#held.values()) {
      if (held.stopped || !which(held.of)) continue
      held.stopped = { outcome, reason: STOPPED_WORDS[held.of.kind][why] }
      // Waiting, it ends now; on its way, it ends with that try's answer, and every window hears it's no longer waiting.
      if (held.waiting) {
        held.wake?.(false)
        ending.push(delivered)
      } else onItsWay ||= held.listed
    }
    if (onItsWay) this.#changed(this.held())
    return Promise.allSettled(ending).then(() => undefined)
  }

  /**
   * `owner` may be back: a direct route to it opened or closed, the account said it woke, it answered a check, or its
   * events came. With no owner, this computer's own link came back (the gateway's opened again, or it woke), which may
   * reach every owner. Nothing here asks after an owner: the gateway carries a write on its way across a link that's
   * back within the account's quiet threshold, so only an owner away longer, which the account says woke, is waited for.
   */
  back(owner?: string): void {
    const conversations = new Set<string>()
    for (const { held } of this.#held.values()) if (held.wake && (owner === undefined || held.of.owner === owner)) conversations.add(held.of.conversationId)
    for (const conversation of conversations) this.#wakeInOrder(conversation)
  }

  /**
   * Wakes one conversation's held writes in the order they were made, each once the one before it was taken, refused or
   * held again, so two messages, or a message and an answer, reach their owner in the order the person made them. One
   * whose try is out isn't woken: the ones after it wait for that try's end, and it's woken in turn if it's held again.
   * One made while they're being woken is woken in its turn too. A sign that comes meanwhile wakes them once more after.
   */
  #wakeInOrder(conversation: string): void {
    const waking = this.#waking.get(conversation)
    if (waking) {
      waking.again = true
      return
    }
    const round = { again: false }
    this.#waking.set(conversation, round)
    void (async () => {
      do {
        round.again = false
        for (const { held } of this.#held.values()) {
          if (held.of.conversationId !== conversation) continue
          if (!held.waiting) await this.#turn(held)
          const wake = held.wake
          if (!held.waiting || !wake) continue
          const tried = this.#turn(held)
          wake(true)
          await tried
        }
      } while (round.again && !this.#closed)
      this.#waking.delete(conversation)
    })()
  }

  /** The host is stopping: each held write fails with its last loss, and nothing is kept. */
  close(): void {
    this.#closed = true
    for (const { held } of this.#held.values()) held.wake?.(false)
  }
}
