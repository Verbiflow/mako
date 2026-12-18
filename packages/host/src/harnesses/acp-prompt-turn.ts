import { failureEvidenceOf } from "../contracts/provider-failure.js"
import type { ProviderFailureEvidence } from "../contracts/provider-failure-evidence.js"
import type { FailureLink } from "../contracts/provider-failure.js"
import { randomUUID } from "node:crypto"
import type { PromptResponse } from "@agentclientprotocol/sdk"
import { errorMessage } from "../base/error-message.js"

export type AcpTurnResult =
  | { kind: "completed"; stopReason: PromptResponse["stopReason"] }
  | { kind: "failed"; error: string; failureEvidence?: ProviderFailureEvidence; failureLink?: FailureLink }

/**
 * What a turn about to end `end_turn`, nothing else in flight, does instead (`AcpTurnWatch.ended`): fails with the
 * error its agent kept, sends `prompt` into the same turn to carry it on, or is `held` for its process's exit to end,
 * which Mako ended to carry the turn on in a new one.
 */
export type AcpTurnEnding =
  | { kind: "failed"; error: string; failureEvidence?: ProviderFailureEvidence; failureLink?: FailureLink }
  | { kind: "resume"; prompt: () => Promise<PromptResponse> }
  | { kind: "held" }

export class AcpPromptTurn {
  readonly id = randomUUID()
  private pending = 0
  private closed = false
  private canceled = false
  private result: AcpTurnResult | undefined
  /** The result stands whatever the prompts still answer: the agent's store said the turn's reply finished (`finished`). */
  private final = false
  /** The prompts sent and not yet answered. */
  private readonly inflight = new Set<Promise<PromptResponse>>()

  private readonly settled: (result: AcpTurnResult) => void
  private readonly ending: (() => AcpTurnEnding | undefined) | undefined

  constructor(settled: (result: AcpTurnResult) => void, ending?: () => AcpTurnEnding | undefined) {
    this.settled = settled
    this.ending = ending
  }

  get acceptsSteering(): boolean {
    return this.pending > 0 && !this.closed && !this.canceled
  }

  /** The client cancelled the turn and it hasn't ended yet: what the agent reports meanwhile is the stop's. */
  get stopping(): boolean {
    return this.canceled && !this.closed
  }

  cancel(): void {
    if (this.acceptsSteering) this.canceled = true
  }

  failed(reason: string, failureEvidence?: ProviderFailureEvidence, failureLink?: FailureLink): void {
    this.result = { kind: "failed", error: reason, ...failureEvidence && { failureEvidence }, ...failureLink && { failureLink } }
  }

  /** The agent's store says the turn's reply finished, though its prompt went silent: it ends completed, whatever the cancel that follows answers. */
  finished(): void {
    this.result = { kind: "completed", stopReason: "end_turn" }
    this.final = true
  }

  /**
   * Carry a running turn on past a request that hung: `cancel` it, wait up to `waitMs` for the prompts it ends to be
   * answered, then send `resume` into the same turn, held open throughout so it never settles between them. The
   * turn's ending is the resume's; a Stop meanwhile ends it as stopped.
   */
  async recover(cancel: () => Promise<void>, resume: () => Promise<PromptResponse>, waitMs: number): Promise<void> {
    if (!this.acceptsSteering) throw new Error("This ACP turn is not running")
    const hung = [...this.inflight]
    this.pending += 1
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await cancel()
      await Promise.race([Promise.allSettled(hung), new Promise((resolve) => { timer = setTimeout(resolve, waitMs) })])
      await this.send(resume)
    } finally {
      clearTimeout(timer)
      this.pending -= 1
      this.settleSoon()
    }
  }

  async send(prompt: () => Promise<PromptResponse>, kind: "prompt" | "steer" = "prompt"): Promise<void> {
    if (this.closed) throw new Error("This ACP turn has finished")
    if (this.canceled) throw new Error("This ACP turn is stopping")
    this.pending += 1
    let call: Promise<PromptResponse> | undefined
    try {
      call = prompt()
      this.inflight.add(call)
      const response = await call
      if (this.result?.kind !== "failed" && !this.final &&
        (this.result === undefined || this.result.stopReason === "cancelled" || response.stopReason !== "cancelled"))
        this.result = { kind: "completed", stopReason: response.stopReason }
    } catch (error) {
      if (kind === "prompt" && !this.final)
        this.result = { kind: "failed", error: errorMessage({ error }), failureEvidence: failureEvidenceOf({ error }) }
      throw error
    } finally {
      if (call) this.inflight.delete(call)
      this.pending -= 1
      this.settleSoon()
    }
  }

  /**
   * Sends a prompt into the running turn and answers once the agent took it or refused it. Taken: it answered the
   * prompt, it answered another prompt of the turn after this one was sent (agy ends the running prompt to take the
   * new one), or `went` resolved (the agent went on with its turn after it). Refused: the prompt failed first, or the
   * turn was cancelled before any of that. Before, the steer said taken as it was sent, and a refusal only reached the
   * log (2026-12-18).
   */
  async steer(prompt: () => Promise<PromptResponse>, went: Promise<void>): Promise<{ taken: true } | { refused: string }> {
    const earlier = [...this.inflight]
    let answered: PromptResponse | undefined
    const sent = this.send(async () => (answered = await prompt()), "steer")
    const taken = { taken: true } as const
    const own = (async () => {
      try {
        await sent
      } catch (error) {
        return { refused: errorMessage({ error }) }
      }
      return answered?.stopReason === "cancelled" ? { refused: "The turn was stopped before the agent took it" } : taken
    })()
    return Promise.race([
      own,
      ...earlier.map((call) => call.then(() => taken, () => taken)),
      went.then(() => taken),
    ])
  }

  private settleSoon(): void {
    setImmediate(() => {
      if (this.pending || this.closed || !this.result) return
      const ending = !this.final && !this.canceled && this.result.kind === "completed" && this.result.stopReason === "end_turn" ? this.ending?.() : undefined
      if (ending?.kind === "resume") {
        // Held open from here, so the turn never settles between its end and the prompt that carries it on.
        void this.send(ending.prompt).catch(() => undefined)
        return
      }
      if (ending?.kind === "held") {
        this.closed = true
        return
      }
      if (ending?.kind === "failed") this.result = { kind: "failed", error: ending.error, ...ending.failureEvidence && { failureEvidence: ending.failureEvidence }, ...ending.failureLink && { failureLink: ending.failureLink } }
      this.closed = true
      this.settled(this.canceled && this.result.kind === "completed"
        ? { kind: "completed", stopReason: "cancelled" }
        : this.result)
    })
  }
}
