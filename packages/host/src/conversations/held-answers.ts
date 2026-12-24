import { OwnerUnavailableError, RuntimeDisconnectedError } from "../contracts/host-connection.js"

/**
 * Writes kept while the link to the device or cloud Thread they're for is down, and sent again under their one
 * operation id once something says it may be back. Only a write its owner settles by its own id belongs here: the
 * owner takes the first and answers a repeat as it answered the first, or refuses it when what it was for is gone, so a
 * held write is applied once however often it goes.
 *
 * `mako:live-permission`: an approval keeps one answer by its digest and a host that restarted refuses one it didn't
 * raise; a question's answer goes as the request of the question's id. Before, a watcher's answer given while its link
 * was down failed as "check that your last action went through", and the person had to answer again once it was back.
 */
export const heldOnLoss: ReadonlySet<string> = new Set(["mako:live-permission"])

type HeldLog = (message: string, fields: Record<string, string | number>) => void

export class HeldAnswers {
  readonly #log: HeldLog
  /** Each held write's wait for the next sign of a link coming back: true then, false once this closes. */
  readonly #waiting = new Set<(back: boolean) => void>()
  /** Held writes by what they send: the same answer given again (another window, a reload) joins the first. */
  readonly #held = new Map<string, Promise<unknown>>()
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
   * answer on its way) keeps it until `back` is next called, and it goes again; the owner's answer, a value or a
   * refusal, settles it. An owner the cloud found off before anything reached it refuses it as that, as any call to a
   * device that's off is, unless an earlier try may have reached it: then it waits for the owner too. `send` is one
   * operation: every call of it carries the same id. `key` names what it sends.
   */
  deliver<T>(key: string, send: () => Promise<T>): Promise<T> {
    const joined = this.#held.get(key)
    // SAFETY: a key names one channel and its arguments, so the write held under it answers with the same type.
    if (joined) return joined as Promise<T>
    const delivered = this.#deliver(send).finally(() => this.#held.delete(key))
    this.#held.set(key, delivered)
    return delivered
  }

  async #deliver<T>(send: () => Promise<T>): Promise<T> {
    let uncertain = false
    for (let held = 0; ; held++) {
      // Armed before the try: a link that comes back while it fails still sends it again.
      let hear!: (back: boolean) => void
      const back = new Promise<boolean>((resolve) => (hear = resolve))
      this.#waiting.add(hear)
      try {
        const value = await send()
        if (held) this.#log("a held answer was taken", { stage: "send", outcome: "applied", held })
        return value
      } catch (error) {
        if (!(error instanceof RuntimeDisconnectedError) || this.#closed) throw error
        uncertain ||= error.unconfirmed
        if (error instanceof OwnerUnavailableError && !uncertain) throw error
        this.#log("an answer waits for the link to its owner", { stage: "send", outcome: "held", held, delivery: uncertain ? "unconfirmed" : "not-applied" })
        if (!(await back)) throw error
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
