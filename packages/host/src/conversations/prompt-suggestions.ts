import { randomUUID } from "node:crypto"
import { userTextFrom } from "@mako/sessions"
import { isTurnStart } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import { hostWarn } from "../base/host-log.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import {
  SUGGESTION_INSTRUCTIONS,
  SUGGESTION_PROMPT_CHARS,
  SUGGESTION_REPLY_CHARS,
  suggestionPrompt,
  suggestionText,
  suggestionTurn,
  type PromptSuggestion,
} from "../contracts/prompt-suggestions.js"
import type { TokenCounts } from "../contracts/providers-acp.js"
import type { HelperRun } from "../contracts/usage-ledger.js"
import type { PromptSuggestionsCapability } from "../harnesses/index.js"
import type { LivePromptSuggestions } from "./live-runtime.js"

/** Room for a reasoning model's low effort and one line. */
const SUGGESTION_OUTPUT_TOKENS = 512
/** How long an answer is waited for: the person is looking at the composer. */
const SUGGESTION_TIMEOUT_MS = 15_000
/** How many turns' asks are remembered, so a turn is asked about once however many windows show it. */
const ASKED_KEPT = 500

/** The person's utility model, as `UtilityWork` resolves it: one short completion in plain text. */
export interface SuggestionModel {
  id: string
  complete(request: { instructions: string; prompt: string; maxOutputTokens: number; reasoning: "low" }, signal: AbortSignal): Promise<string>
}

/** What a suggestion reads of a conversation: what memory holds of it now, never a read from disk. */
export interface SuggestedConversation {
  session: { status: string; harness: string; cwd: string }
  requests: readonly Pick<LiveRequest, "id" | "status" | "actor" | "goal" | "text" | "displayText" | "nativeRun">[]
  blocks: readonly Entry[]
  suggestion?: PromptSuggestion
}

export interface PromptSuggestionsDeps {
  /** What memory holds of the conversation (`LiveConversations.heldForSuggestion`). */
  held(conversation: string): SuggestedConversation | undefined
  /** Whether only the person drives the conversation's Thread: false for a Fin or a linked run, which an agent leads. */
  personal(conversation: string): boolean
  /** The person's switch (`PROMPT_SUGGESTIONS`), read each time, so a change needs no restart. */
  enabled(): Promise<boolean>
  /** The harness's own suggestion, as its live driver declares it. */
  native(harness: string): PromptSuggestionsCapability | undefined
  /** The person's utility model, `onUsage` hearing each call's tokens; undefined when they connected none. */
  model(onUsage: (tokens: TokenCounts | undefined) => void): Promise<SuggestionModel | undefined>
  /** Where a utility call's spend goes: Settings › Usage, as "Mako: Next-prompt suggestions". */
  record?(run: HelperRun): void
  /** Offers it in the composer if the turn it follows still stands (`LiveConversations.offerSuggestion`). */
  offer(conversation: string, suggestion: PromptSuggestion): boolean
  timeoutMs?: number
  now?(): number
}

/**
 * The person's last message and the end of the agent's reply to it, cut short: what a utility call carries. Undefined
 * when the reply said nothing in words, which leaves nothing to follow up.
 */
export function lastExchange(conversation: Pick<SuggestedConversation, "blocks" | "requests">, after: string): { prompt: string; reply: string } | undefined {
  const { blocks } = conversation
  const asks = (block: Entry | undefined) => block?.type === "user" && block.requestId === after && isTurnStart(block)
  let start = blocks.length - 1
  while (start >= 0 && !asks(blocks[start])) start -= 1
  if (start < 0) return undefined
  const asked = blocks[start]
  const request = conversation.requests.find((each) => each.id === after)
  const prompt = (userTextFrom(asked?.type === "user" ? asked.text : undefined) ?? request?.displayText ?? request?.text ?? "").trim()
  const said: string[] = []
  for (let index = start + 1; index < blocks.length; index += 1) {
    const block = blocks[index]
    if (isTurnStart(block)) break
    if (block?.type === "text" && block.text.trim()) said.push(block.text.trim())
  }
  const reply = said.join("\n\n")
  if (!prompt || !reply) return undefined
  return {
    prompt: prompt.length > SUGGESTION_PROMPT_CHARS ? `${prompt.slice(0, SUGGESTION_PROMPT_CHARS - 1)}…` : prompt,
    reply: reply.length > SUGGESTION_REPLY_CHARS ? `…${reply.slice(-(SUGGESTION_REPLY_CHARS - 1))}` : reply,
  }
}

/**
 * The next prompt a Thread's empty composer offers once a turn the person sent completes (`contracts/prompt-suggestions.ts`).
 *
 * A harness that suggests by itself (`pushed`, Claude Code) is asked to as its session launches, never for a Fin, and
 * what it sends after a turn is offered (`harnessSuggested`). Every other suggestion is asked for only by a window that
 * shows the Thread (`ask`, `mako:live-suggest`), once per completed turn however many windows and devices show it: the
 * harness's own where Mako asks it (`asked`, Codex's `thread/sample`), else one short call to the person's utility
 * model with the last exchange cut short. Nothing is asked for a Fin or a linked run, a turn that failed or was
 * stopped, a turn the person didn't send, or while another message waits; and every answer is offered only if the turn
 * it follows is still the latest (`LiveConversations.offerSuggestion`). Neither the excerpt nor the reply is logged.
 */
export class PromptSuggestions implements LivePromptSuggestions {
  readonly #deps: PromptSuggestionsDeps
  /** The turns asked about, by conversation and request, oldest first. */
  readonly #asked = new Set<string>()
  readonly #asking = new Map<string, Promise<PromptSuggestion | null>>()

  constructor(deps: PromptSuggestionsDeps) {
    this.#deps = deps
  }

  async launches(conversation: string): Promise<boolean> {
    return this.#deps.personal(conversation) && (await this.#deps.enabled())
  }

  harnessSuggested(conversation: string, text: string): void {
    void this.#take(conversation, text).catch((error: Error) =>
      hostWarn("prompt-suggestions", "a harness's suggestion was dropped", { conversation, error: error.name }))
  }

  /**
   * A window shows the conversation: its suggestion, made now if it's due and none was asked for this turn. Null when
   * none is offered. Concurrent asks for one turn share the one answer.
   */
  ask(conversation: string): Promise<PromptSuggestion | null> {
    const due = this.#due(conversation)
    if (!due) return Promise.resolve(null)
    if (due.held.suggestion?.after === due.after) return Promise.resolve(due.held.suggestion)
    const key = `${conversation}\n${due.after}`
    const asking = this.#asking.get(key)
    if (asking) return asking
    if (this.#asked.has(key)) return Promise.resolve(null)
    this.#asked.add(key)
    if (this.#asked.size > ASKED_KEPT) this.#asked.delete(this.#asked.values().next().value!)
    const made = this.#make(conversation, due.held, due.after)
      .catch((error: Error) => {
        hostWarn("prompt-suggestions", "a suggestion couldn't be made", { conversation, error: error.name })
        return null
      })
      .finally(() => this.#asking.delete(key))
    this.#asking.set(key, made)
    return made
  }

  /** The conversation and the turn a suggestion would follow, when one is due. */
  #due(conversation: string): { held: SuggestedConversation; after: string } | undefined {
    const held = this.#deps.held(conversation)
    const after = held && suggestionTurn(held)
    if (!held || !after || !this.#deps.personal(conversation)) return undefined
    return { held, after }
  }

  async #take(conversation: string, text: string): Promise<void> {
    const due = this.#due(conversation)
    const suggestion = suggestionText(text)
    if (!due || !suggestion || !(await this.#deps.enabled())) return
    this.#deps.offer(conversation, { text: suggestion, after: due.after, by: "harness" })
  }

  async #make(conversation: string, held: SuggestedConversation, after: string): Promise<PromptSuggestion | null> {
    if (!(await this.#deps.enabled())) return null
    const native = this.#deps.native(held.session.harness)
    // Its own arrives after the turn by itself; one it didn't send (a session's first turn, near a limit) isn't made up.
    if (native?.kind === "pushed") return null
    const text = native?.kind === "asked" ? await this.#harnessOwn(conversation, native, held, after) : await this.#utility(conversation, held, after)
    const suggestion = suggestionText(text)
    if (!suggestion) return null
    const offered: PromptSuggestion = { text: suggestion, after, by: native?.kind === "asked" ? "harness" : "utility" }
    return this.#deps.offer(conversation, offered) ? offered : null
  }

  /** The harness's own, for the turn's native run. */
  async #harnessOwn(conversation: string, native: Extract<PromptSuggestionsCapability, { kind: "asked" }>, held: SuggestedConversation, after: string): Promise<string | undefined> {
    // The turn's own run, on the process that ran it: a Session moved since has nothing of it to sample.
    const run = held.requests.find((request) => request.id === after)?.nativeRun
    if (!run) return undefined
    return native.ask(run.bindingId, run.runId, AbortSignal.timeout(this.#deps.timeoutMs ?? SUGGESTION_TIMEOUT_MS)).catch((error: Error) => {
      // The error's name only: a harness's message can quote the conversation.
      hostWarn("prompt-suggestions", "the harness didn't suggest a next prompt", { conversation, harness: held.session.harness, error: error.name })
      return undefined
    })
  }

  /** One call to the person's utility model, its spend a helper run. */
  async #utility(conversation: string, held: SuggestedConversation, after: string): Promise<string | undefined> {
    const exchange = lastExchange(held, after)
    if (!exchange) return undefined
    let calls = 0
    let spent: TokenCounts | undefined
    const model = await this.#deps.model((tokens) => {
      calls += 1
      spent = tokens ?? spent
    }).catch(() => undefined)
    // Read again after the wait: a message may have gone since.
    if (!model || this.#due(conversation)?.after !== after) return undefined
    const now = () => this.#deps.now?.() ?? Date.now()
    const started = now()
    let outcome: HelperRun["outcome"] = "failed"
    try {
      const reply = await model.complete(
        { instructions: SUGGESTION_INSTRUCTIONS, prompt: suggestionPrompt(exchange), maxOutputTokens: SUGGESTION_OUTPUT_TOKENS, reasoning: "low" },
        AbortSignal.timeout(this.#deps.timeoutMs ?? SUGGESTION_TIMEOUT_MS))
      outcome = "completed"
      return reply
    } catch (error) {
      hostWarn("prompt-suggestions", "a suggestion request failed", { conversation, model: model.id, error: error instanceof Error ? error.name : "unknown" })
      return undefined
    } finally {
      this.#deps.record?.({
        id: randomUUID(), at: started, purpose: "prompt-suggestion", trigger: "A turn's end, its Thread on screen", connection: model.id,
        ...(held.session.cwd && { cwd: held.session.cwd }), outcome, durationMs: now() - started, calls: calls || 1, ...(spent && { tokens: spent }),
      })
    }
  }
}
