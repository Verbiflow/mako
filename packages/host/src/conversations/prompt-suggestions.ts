import { randomUUID } from "node:crypto"
import { onlyForTheAgent, startsInternal, userTextFrom } from "@mako/sessions"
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
import { BRIEF_AGAIN, DIGEST_AGAIN, fromAnotherThread, sentByMako } from "../contracts/children.js"
import type { TokenCounts } from "../contracts/providers-acp.js"
import type { HelperRun } from "../contracts/usage-ledger.js"
import type { HelperModel, PromptSuggestionsCapability } from "../harnesses/index.js"
import type { LivePromptSuggestions } from "./live-runtime.js"

/** Room for a reasoning model's low effort and one line. */
const SUGGESTION_OUTPUT_TOKENS = 512
/** How long an answer is waited for: the person is looking at the composer. */
const SUGGESTION_TIMEOUT_MS = 15_000
/** How many turns' asks are remembered, so a turn is asked about once however many windows show it. */
const ASKED_KEPT = 500

/** A line Mako gives an agent for a file the person attached: its name, then where it is (`attachmentDescription`). */
const ATTACHMENT_LINE = /^[^\n:]{1,200}: (?:inline [\w.+-]+\/[\w.+-]+ attachment|(?:\/|~\/|[A-Za-z]:[\\/])\S*)$/
/** What heads the files a headless run lists for its agent. */
const ATTACHED_FILES = /^attached files, read their content/i

/**
 * Whether a suggestion only repeats words Mako put around the person's messages rather than anything they'd type: a
 * Fin's or another Thread's message and its headers (`[mako · …]`), Mako's note and other tags written for the agent,
 * a brief or a digest sent again, or a line naming an attached file. A model shown a conversation full of these can
 * predict another; the person never sends one.
 */
export function echoesMako(text: string): boolean {
  const trimmed = text.trim()
  return /^\[mako\b/i.test(trimmed) || /^<\/?mako[-_]/i.test(trimmed) || startsInternal(trimmed) || onlyForTheAgent(trimmed) ||
    sentByMako(trimmed) || fromAnotherThread(trimmed) || trimmed.startsWith(BRIEF_AGAIN.slice(0, 24)) || trimmed.startsWith(DIGEST_AGAIN.slice(0, 24)) ||
    ATTACHED_FILES.test(trimmed) || ATTACHMENT_LINE.test(trimmed)
}

/** A reply as a suggestion to offer (`suggestionText`), unless it echoes Mako's own words (`echoesMako`). */
export function offerable(reply: string | null | undefined): string | undefined {
  const text = suggestionText(reply)
  return text && !echoesMako(text) ? text : undefined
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
  /**
   * The model a one-shot suggestion for the conversation goes to (`OneShotRoutes`): its own harness on its own
   * account, else another the person is signed into, else their API connection; `onUsage` hears each call's tokens.
   * Undefined when none can answer.
   */
  model(onUsage: (tokens: TokenCounts | undefined) => void, conversation: string): Promise<HelperModel | undefined>
  /** Whether a window shows the conversation now (`LiveHistoryReader.shown`): a harness that's asked is asked as its turn ends. */
  shown?(conversation: string): boolean
  /** Where each suggestion's spend goes: Settings › Usage, as "Mako: Next-prompt suggestions". */
  record?(run: HelperRun): void
  /** Offers it in the composer if the turn it follows still stands (`LiveConversations.offerSuggestion`). */
  offer(conversation: string, suggestion: PromptSuggestion): boolean
  timeoutMs?: number
  now?(): number
}

/**
 * The person's last message and the end of the agent's reply to it, cut short: what a one-shot call carries. Undefined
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
 * what it sends after a turn is offered (`harnessSuggested`). A harness Mako asks (`asked`, Codex's `thread/sample`)
 * is asked as the turn ends when a window shows the Thread (`turnEnded`), so its answer is there when the person
 * looks; otherwise once a window does (`ask`, `mako:live-suggest`). Every other harness's suggestion is a one-shot
 * call (`OneShotRoutes`) with the last exchange cut short, asked only by a window that shows the Thread. Each completed
 * turn is asked about once however many windows and devices show it; a newer turn's start drops an ask still out
 * (`turnStarted`). Nothing is asked for a Fin or a linked run, a turn that failed or was stopped, a turn the person
 * didn't send, or while another message waits; an answer that echoes Mako's own words is dropped (`echoesMako`); and
 * every answer is offered only if the turn it follows is still the latest (`LiveConversations.offerSuggestion`). Each
 * ask is a helper run in the usage ledger. Neither the excerpt nor the reply is logged.
 */
export class PromptSuggestions implements LivePromptSuggestions {
  readonly #deps: PromptSuggestionsDeps
  /** The turns asked about, by conversation and request, oldest first. */
  readonly #asked = new Set<string>()
  readonly #asking = new Map<string, Promise<PromptSuggestion | null>>()
  /** What drops each conversation's ask still out once its next turn starts. */
  readonly #stale = new Map<string, AbortController>()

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

  /** A turn of the conversation ended: a harness Mako asks is asked now, while a window shows the Thread. */
  turnEnded(conversation: string): void {
    const held = this.#deps.held(conversation)
    if (!held || this.#deps.native(held.session.harness)?.kind !== "asked" || !this.#deps.shown?.(conversation)) return
    void this.ask(conversation)
  }

  /** A turn of the conversation started: an ask for the turn before is no longer wanted. */
  turnStarted(conversation: string): void {
    this.#stale.get(conversation)?.abort()
    this.#stale.delete(conversation)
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
    const stale = new AbortController()
    this.#stale.get(conversation)?.abort()
    this.#stale.set(conversation, stale)
    const signal = AbortSignal.any([stale.signal, AbortSignal.timeout(this.#deps.timeoutMs ?? SUGGESTION_TIMEOUT_MS)])
    const made = this.#make(conversation, due.held, due.after, signal)
      .catch((error: Error) => {
        if (!stale.signal.aborted) hostWarn("prompt-suggestions", "a suggestion couldn't be made", { conversation, error: error.name })
        return null
      })
      .finally(() => {
        this.#asking.delete(key)
        if (this.#stale.get(conversation) === stale) this.#stale.delete(conversation)
      })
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
    const suggestion = offerable(text)
    if (!due || !suggestion || !(await this.#deps.enabled())) return
    this.#deps.offer(conversation, { text: suggestion, after: due.after, by: "harness" })
  }

  async #make(conversation: string, held: SuggestedConversation, after: string, signal: AbortSignal): Promise<PromptSuggestion | null> {
    if (!(await this.#deps.enabled())) return null
    const native = this.#deps.native(held.session.harness)
    // Its own arrives after the turn by itself; one it didn't send (a session's first turn, near a limit) isn't made up.
    if (native?.kind === "pushed") return null
    const text = native?.kind === "asked" ? await this.#harnessOwn(conversation, native, held, after, signal) : await this.#oneShot(conversation, held, after, signal)
    const suggestion = offerable(text)
    if (!suggestion || signal.aborted) return null
    const offered: PromptSuggestion = { text: suggestion, after, by: native?.kind === "asked" ? "harness" : "utility" }
    return this.#deps.offer(conversation, offered) ? offered : null
  }

  /** The harness's own, for the turn's native run, its spend a helper run. */
  async #harnessOwn(conversation: string, native: Extract<PromptSuggestionsCapability, { kind: "asked" }>, held: SuggestedConversation, after: string, signal: AbortSignal): Promise<string | undefined> {
    // The turn's own run, on the process that ran it: a Session moved since has nothing of it to sample.
    const run = held.requests.find((request) => request.id === after)?.nativeRun
    if (!run) return undefined
    const { harness } = held.session
    const now = () => this.#deps.now?.() ?? Date.now()
    const started = now()
    let outcome: HelperRun["outcome"] = "failed"
    let answer: Awaited<ReturnType<typeof native.ask>>
    try {
      answer = await native.ask(run.bindingId, run.runId, signal)
      outcome = signal.aborted ? "cancelled" : answer ? "completed" : "failed"
      return answer?.text
    } catch (error) {
      // The error's name only: a harness's message can quote the conversation.
      hostWarn("prompt-suggestions", "the harness didn't suggest a next prompt", { conversation, harness, error: error instanceof Error ? error.name : "unknown" })
      return undefined
    } finally {
      this.#record(held, started, now() - started, outcome, answer?.model ? `${harness}/${answer.model}` : harness, answer?.tokens, 1)
    }
  }

  /** One one-shot call (`OneShotRoutes`), its spend a helper run. */
  async #oneShot(conversation: string, held: SuggestedConversation, after: string, signal: AbortSignal): Promise<string | undefined> {
    const exchange = lastExchange(held, after)
    if (!exchange) return undefined
    let calls = 0
    let spent: TokenCounts | undefined
    const model = await this.#deps.model((tokens) => {
      calls += 1
      spent = tokens ?? spent
    }, conversation).catch(() => undefined)
    // Read again after the wait: a message may have gone since.
    if (!model || signal.aborted || this.#due(conversation)?.after !== after) return undefined
    const now = () => this.#deps.now?.() ?? Date.now()
    const started = now()
    let outcome: HelperRun["outcome"] = "failed"
    try {
      const reply = await model.complete({ instructions: SUGGESTION_INSTRUCTIONS, prompt: suggestionPrompt(exchange), maxOutputTokens: SUGGESTION_OUTPUT_TOKENS, reasoning: "low" }, signal)
      outcome = "completed"
      return reply
    } catch (error) {
      if (signal.aborted) outcome = "cancelled"
      else hostWarn("prompt-suggestions", "a suggestion request failed", { conversation, model: model.id, error: error instanceof Error ? error.name : "unknown" })
      return undefined
    } finally {
      this.#record(held, started, now() - started, outcome, model.id, spent, calls || 1)
    }
  }

  #record(held: SuggestedConversation, at: number, durationMs: number, outcome: HelperRun["outcome"], connection: string, tokens: TokenCounts | undefined, calls: number): void {
    this.#deps.record?.({
      id: randomUUID(), at, purpose: "prompt-suggestion", trigger: "A turn's end, its Thread on screen", connection,
      ...(held.session.cwd && { cwd: held.session.cwd }), outcome, durationMs, calls, ...(tokens && { tokens }),
    })
  }
}
