/** A restart can leave both a cut turn and its paused queue. Keep them together until admission,
 * then let their owners read the journal again. No request or provider work is copied here.
 */
export class FinRestarts {
  readonly #waiting = new Map<string, { current(): boolean; turn?: () => void; paused?: () => void }>()
  #released = false

  get size(): number {
    return this.#waiting.size
  }

  has(conversation: string): boolean {
    return this.#waiting.has(conversation)
  }

  hold(conversation: string, current: () => boolean, kind: "turn" | "paused", resume: () => void): void {
    const waiting = this.#waiting.get(conversation)
    if (waiting) waiting[kind] ??= resume
    else this.#waiting.set(conversation, { current, [kind]: resume })
  }

  /** A fresh look at the machine admits another sibling. An empty device need never wait for a look. */
  observed(): void {
    this.#released = false
  }

  drain(room: (conversation: string) => boolean, busy: () => boolean): void {
    for (const [conversation, waiting] of this.#waiting) {
      if (!waiting.current()) {
        this.#waiting.delete(conversation)
        continue
      }
      if (this.#released && busy()) return
      if (!room(conversation)) continue
      this.#waiting.delete(conversation)
      this.#released = true
      waiting.turn?.()
      if (waiting.current()) waiting.paused?.()
      // A relaunched brief can be opening its provider before the engine sees it at work.
      return
    }
  }
}
