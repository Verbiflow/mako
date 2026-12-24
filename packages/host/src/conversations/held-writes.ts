import { OwnerUnavailableError, RuntimeDisconnectedError } from "../contracts/host-connection.js"

/**
 * Writes kept while the link to the device or cloud Thread they're for is down, and sent again once something says it
 * may be back. Only a write its owner settles by its own id belongs here, so a held write is applied once however
 * often it goes.
 *
 * `mako:live-permission`: an approval keeps one answer by its digest and a host that restarted refuses one it didn't
 * raise; a question's answer goes as the request of the question's id. It goes again as itself, the same operation.
 * Before, a watcher's answer given while its link was down failed as "check that your last action went through", and
 * the person had to answer again once it was back.
 *
 * A message or a steer (`resentOnLoss`) goes again through the host the first went to (`mako:live-resend`), which a
 * restored or restarted owner refuses unread: a repeat of it as itself could reach an owner without the first's receipt.
 */
export const heldOnLoss: ReadonlySet<string> = new Set(["mako:live-permission"])

type HeldLog = (message: string, fields: Record<string, string | number>) => void

/**
 * What a write sends again after a loss that may have reached its owner: its value, or undefined when the owner can't
 * say the first never reached a host before it. The write then ends with its loss, and its sender follows it by its
 * receipt.
 */
export type SendAgain<T> = () => Promise<{ value: T } | undefined>

/** `T`: what the owner answers a write with, as its caller takes it. */
export class HeldWrites<T> {
  readonly #log: HeldLog
  /** Each held write's wait for the next sign of a link coming back: true then, false once this closes. */
  readonly #waiting = new Set<(back: boolean) => void>()
  /** Held writes by what they send: the same write made again (another window, a reload) joins the first. */
  readonly #held = new Map<string, Promise<T>>()
  #closed = false

  constructor(log: HeldLog) {
    this.#log = log
  }

  /** How many writes wait now. */
  get size(): number {
    return this.#held.size
  }

  /**
   * Sends `send` until it's answered. A loss (`RuntimeDisconnectedError`: the link dropped, or the owner's did with the
   * write on its way) keeps it until `back` is next called, and it goes again; the owner's answer, a value or a
   * refusal, settles it. An owner the cloud found off before anything reached it refuses it as that, as any call to a
   * device that's off is, unless an earlier try may have reached it: then it waits for the owner too. `send` is one
   * operation: every call of it carries the same id. After a loss that may have reached the owner, `again`, when given,
   * goes in its place. `key` names what it sends.
   */
  deliver(key: string, send: () => Promise<T>, again?: SendAgain<T>): Promise<T> {
    const joined = this.#held.get(key)
    if (joined) return joined
    const delivered = this.#deliver(send, again).finally(() => this.#held.delete(key))
    this.#held.set(key, delivered)
    return delivered
  }

  async #deliver(send: () => Promise<T>, again: SendAgain<T> | undefined): Promise<T> {
    let lost: RuntimeDisconnectedError | undefined
    for (let held = 0; ; held++) {
      // Armed before the try: a link that comes back while it fails still sends it again.
      let hear!: (back: boolean) => void
      const back = new Promise<boolean>((resolve) => (hear = resolve))
      this.#waiting.add(hear)
      try {
        let value: T
        if (lost?.unconfirmed && again) {
          const answer = await again()
          if (!answer) {
            this.#log("a held write's owner can't say it never took it", { stage: "send", outcome: "unconfirmed", held })
            throw lost
          }
          value = answer.value
        } else value = await send()
        if (held) this.#log("a held write was taken", { stage: "send", outcome: "applied", held })
        return value
      } catch (error) {
        if (!(error instanceof RuntimeDisconnectedError) || this.#closed || error === lost) throw error
        // A loss that may have reached the owner stays the write's loss: a later one before anything did can't undo it.
        if (!lost?.unconfirmed) lost = error
        if (error instanceof OwnerUnavailableError && !lost.unconfirmed) throw error
        this.#log("a write waits for the link to its owner", { stage: "send", outcome: "held", held, delivery: lost.unconfirmed ? "unconfirmed" : "not-applied" })
        if (!(await back)) throw lost
      } finally {
        this.#waiting.delete(hear)
      }
    }
  }

  /**
   * A link may be back: the gateway's opened again, the Mac woke, a direct route opened or closed, or a device was heard
   * (it answered, the account said it's reachable, or its events came).
   */
  back(): void {
    for (const hear of this.#waiting) hear(true)
    this.#waiting.clear()
  }

  /** The host is stopping: each held write fails with its last loss, and nothing is kept. */
  close(): void {
    this.#closed = true
    for (const hear of this.#waiting) hear(false)
    this.#waiting.clear()
  }
}
