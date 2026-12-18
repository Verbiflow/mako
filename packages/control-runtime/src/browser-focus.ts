import type { BrowserConnection } from "./browser-connection.js"

/** Target-local focus emulation shared by input and live capture. Never activates a tab. */
export class BrowserFocus {
  private tail: Promise<void> = Promise.resolve()
  private users = 0
  private enabled = false
  private closed = false
  private dialogOpen = false
  /** A release that waits before restoring the page, so the next action finds it still visible. */
  private lingering: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly connection: Pick<BrowserConnection, "send">,
    private readonly sessionId: string
  ) {}

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation)
    this.tail = result.then(
      () => {},
      () => {}
    )
    return result
  }

  private async disable() {
    if (!this.enabled) return
    try {
      await this.connection.send(
        "Emulation.setFocusEmulationEnabled",
        { enabled: false },
        AbortSignal.timeout(2000),
        this.sessionId
      )
      this.enabled = false
    } catch (error) {
      // An unconfirmed reset cannot leave a live attachment holding fake focus.
      this.closed = true
      await this.connection
        .send(
          "Target.detachFromTarget",
          { sessionId: this.sessionId },
          AbortSignal.timeout(2000)
        )
        .catch(() => {})
      throw error
    }
  }

  /** Modal handlers block focus-reset acknowledgements. Keep the target-local
   * hold until the dialog closes; session teardown still resets or detaches. */
  setDialogOpen(open: boolean): Promise<void> {
    this.dialogOpen = open
    if (open) return Promise.resolve()
    return this.enqueue(async () => {
      if (!this.closed && !this.dialogOpen && this.users === 0)
        await this.disable()
    })
  }

  /**
   * Hold focus emulation until the returned release. A release given `lingerMs` restores the page only once no one
   * has held it for that long: a background tab is hidden, and Chrome then runs its timers about once a second, skips
   * its animation frames and can hold a screenshot for seconds, so an agent's next action, wait or screenshot inside
   * that time finds it still running at full speed.
   */
  async acquire(
    signal = AbortSignal.timeout(5000)
  ): Promise<(lingerMs?: number) => Promise<void>> {
    clearTimeout(this.lingering)
    this.lingering = undefined
    await this.enqueue(async () => {
      signal.throwIfAborted()
      if (this.closed) throw new Error("The tab's focus attachment ended")
      if (!this.enabled) {
        // A lost response may still have changed the browser. Always reset it.
        this.enabled = true
        try {
          await this.connection.send(
            "Emulation.setFocusEmulationEnabled",
            { enabled: true },
            signal,
            this.sessionId
          )
          signal.throwIfAborted()
          if (this.closed) throw new Error("The tab's focus attachment ended")
        } catch (error) {
          await this.disable().catch(() => {})
          throw error
        }
      }
      this.users++
    })
    let released = false
    return (lingerMs = 0) => {
      if (released) return Promise.resolve()
      released = true
      return this.enqueue(async () => {
        if (this.closed) return
        if (--this.users > 0 || this.dialogOpen) return
        if (lingerMs > 0) this.linger(lingerMs)
        else await this.disable()
      })
    }
  }

  private linger(ms: number) {
    clearTimeout(this.lingering)
    this.lingering = setTimeout(() => {
      this.lingering = undefined
      // A failed reset detaches the session itself (disable); nothing is left to report to.
      void this.enqueue(async () => {
        if (!this.closed && this.users === 0 && !this.dialogOpen) await this.disable()
      }).catch(() => {})
    }, ms)
    this.lingering.unref?.()
  }

  close(): Promise<void> {
    clearTimeout(this.lingering)
    this.lingering = undefined
    this.closed = true
    return this.enqueue(async () => {
      this.users = 0
      await this.disable()
    })
  }
}
