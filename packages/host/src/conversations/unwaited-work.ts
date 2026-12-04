/**
 * Work a turn left running with nothing to wake its agent when it ends: an app check, a command or transfer on another
 * device, a Fin started with `wake: never`. A turn that ends so, with no wait of the agent's armed, is told once, at the
 * start of its next turn, what it left and how to wait on it; each piece of work is named once however many turns
 * it outlives (`UnwaitedWork`).
 */

/** One piece of work a turn left, named once by `key`. */
export interface LeftWork {
  key: string
  /** What it is, with how to wait on it or read it: "the full app check (wait on {check: \"full\"})". */
  words: string
}

/** Pieces a conversation was told of, at most this many remembered: older ones have long ended. */
const TOLD_KEPT = 64

/** What each conversation's last turn left unwaited, said once at its next turn's start. */
export class UnwaitedWork {
  readonly #untold = new Map<string, LeftWork[]>()
  readonly #told = new Map<string, string[]>()

  /** The turn ended with this work running and no wait: keeps what it wasn't told of yet. */
  left(conversation: string, work: readonly LeftWork[]): void {
    const told = this.#told.get(conversation) ?? []
    const untold = this.#untold.get(conversation) ?? []
    const fresh = work.filter((each) => !told.includes(each.key) && !untold.some((held) => held.key === each.key))
    if (fresh.length) this.#untold.set(conversation, [...untold, ...fresh])
  }

  /** The note for the conversation's next turn, once: undefined when its last turn left nothing unwaited. */
  take(conversation: string): string | undefined {
    const untold = this.#untold.get(conversation)
    if (!untold?.length) return undefined
    this.#untold.delete(conversation)
    this.#told.set(conversation, [...(this.#told.get(conversation) ?? []), ...untold.map((each) => each.key)].slice(-TOLD_KEPT))
    return unwaitedNote(untold)
  }

  /** The conversation ended or left this host: nothing of it is kept. */
  forget(conversation: string): void {
    this.#untold.delete(conversation)
    this.#told.delete(conversation)
  }
}

/** The note: what was left, and that ending a turn on work hears nothing of it unless the turn waits. */
export function unwaitedNote(work: readonly LeftWork[]): string {
  return `Your last turn ended with ${work.map((each) => each.words).join("; ")} still running, and no wait: nothing wakes you when ${work.length === 1 ? "it ends" : "they end"}. When your next step needs a result, wait on it (the wait tool) rather than ending the turn.`
}
