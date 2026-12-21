/** A restart can leave both a cut turn and its paused queue. Keep them together until admission,
 * then let their owners read the journal again. No request or provider work is copied here.
 */
export class FinRestarts {
  readonly #waiting = new Map<string, { current(): boolean; turn?: () => void; paused?: () => void }>()
  /** Resumed since the last look at the machine. */
  #released = 0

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

  /** A fresh look at the machine admits another batch. An empty device need never wait for a look. */
  observed(): void {
    this.#released = 0
  }

  /**
   * Resumes what `room` still takes, with as many as this drain already resumed, `batch` at most between two looks at
   * the machine: what those take shows before more follow.
   */
  drain(room: (released: number) => boolean, busy: () => boolean, batch: number): void {
    let now = 0
    for (const [conversation, waiting] of this.#waiting) {
      if (!waiting.current()) {
        this.#waiting.delete(conversation)
        continue
      }
      if ((this.#released >= batch && busy()) || !room(now)) return
      this.#waiting.delete(conversation)
      this.#released += 1
      now += 1
      waiting.turn?.()
      if (waiting.current()) waiting.paused?.()
    }
  }
}
