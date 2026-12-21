import { randomUUID } from "node:crypto"

/** How long an agent's same words again are its retry of one call: a lost answer is asked for again at once. */
const RETRY_MS = 2 * 60_000

/** What an agent called with no key of its own, by who called and with what, and the key Mako gave it. */
const given = new Map<string, { key: string; at: number }>()

/**
 * The key for an agent's call that named none. Models leave it out (Devin's in a quarter of its calls, December 2026),
 * and refusing cost each a turn or more spent reading the schema again. The same call within two minutes gets the same
 * key, so a retry is still one call; after that the same words are said again on purpose.
 */
export function keylessCall(call: string, now = Date.now()): string {
  for (const [each, { at }] of given) if (now - at >= RETRY_MS) given.delete(each)
  const held = given.get(call)
  if (held) return held.key
  const key = `mako-${randomUUID()}`
  given.set(call, { key, at: now })
  return key
}
