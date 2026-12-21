import { randomUUID } from "node:crypto"

/** How long an agent's same words again are its retry of one call: a lost answer is asked for again at once. */
const RETRY_MS = 2 * 60_000

/**
 * Keys for agents' calls that named none. Models leave them out (Devin's in a quarter of its calls, December 2026), and
 * refusing cost each a turn or more spent reading the schema again. The same call within two minutes gets the same key,
 * so a retry is still one call; after that the same words are said again on purpose. One per host, as a harness may
 * open a new server between a call and its retry.
 */
export class KeylessCalls {
  /** What an agent called with, by who called, and the key it got. */
  readonly #given = new Map<string, { key: string; at: number }>()

  keyFor(call: string, now = Date.now()): string {
    for (const [each, { at }] of this.#given) if (now - at >= RETRY_MS) this.#given.delete(each)
    const held = this.#given.get(call)
    if (held) return held.key
    const key = `mako-${randomUUID()}`
    this.#given.set(call, { key, at: now })
    return key
  }
}
