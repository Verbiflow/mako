import type { LiveRequest } from "../contracts/live-conversations.js"
import type { GuardedChange, GuardVerdict, Prose, ProseReads, ProseSource } from "../contracts/prose-guard.js"

export interface ProseGuardDeps {
  /** The conversation's messages as memory holds them, and the one whose turn runs now. */
  requests(conversation: string): readonly LiveRequest[] | undefined
  active(conversation: string): string | null
  /** The messages automations' runs sent the conversation: their words are a prompt, not the person's. */
  automationRequests(conversation: string): ReadonlySet<string>
  /** What it reads as standing: the person's own rules, and the lessons kept for it. */
  reads(conversation: string): ProseReads
}

/** How much of what a Thread was handed through Mako's tools (a skill it read) is kept to check against. */
const SEEN_KEPT = 20

/**
 * The host's side of `contracts/prose-guard.ts`: it knows the turn's sender and what the Thread reads, which the agent
 * can't claim. A tool asks it before a change it would make at once; a refused change is remembered by its key, so the
 * same change in a later turn the person began is theirs. What decides (`contracts/prose-check.ts`) loads at the first
 * question, not as the host starts.
 */
export class ProseGuard {
  readonly #deps: ProseGuardDeps
  readonly #seen = new Map<string, Prose[]>()
  readonly #refused = new Map<string, string>()

  constructor(deps: ProseGuardDeps) {
    this.#deps = deps
  }

  /** Words the Thread was handed through Mako's tools: they count as stored prose until the host restarts. */
  saw(conversation: string, source: ProseSource, text: string): void {
    this.#seen.set(conversation, [...(this.#seen.get(conversation) ?? []), { source, text }].slice(-SEEN_KEPT))
  }

  async check(conversation: string, change: GuardedChange): Promise<GuardVerdict> {
    const active = this.#deps.active(conversation)
    const requests = active ? this.#deps.requests(conversation) : undefined
    // Called outside a turn this host runs: nothing to tell its sender by, and the tool's own gate stands.
    if (!active || !requests) return { ok: true }
    const { proseVerdict } = await import("../contracts/prose-check.js")
    const key = `${conversation}\0${change.kind}\0${change.key}`
    const refusedIn = this.#refused.get(key)
    const { verdict, turn } = proseVerdict(change, {
      requests, active, automation: this.#deps.automationRequests(conversation), reads: this.#deps.reads(conversation),
      seen: this.#seen.get(conversation) ?? [], ...(refusedIn !== undefined && { refusedIn }),
    })
    if (!verdict.ok && turn) this.#refused.set(key, turn)
    else if (verdict.ok) this.#refused.delete(key)
    return verdict
  }
}
