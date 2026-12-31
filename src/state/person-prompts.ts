import { APEX_NOTE_PREFIX } from "@mako/host/contracts/apexes"
import { mailWords } from "@mako/host/contracts/apex-mail-words"
import { automationTaskWords } from "@mako/host/contracts/automation-task-words"
import { agentWords } from "@mako/host/contracts/children"
import { foldedParts, type LiveRequest } from "@mako/host/contracts/live-conversations"
import { attachedPromptWords, isContinuation, promptLabel, resumedAccount, shortPromptLabel, type Exchange } from "@/lib/exchanges"
import { textOf } from "@/lib/format"
import type { ChatMessage } from "@/lib/types"
import { savedMakoPrompt } from "@/state/prompt-delivery"

type Author = "person" | "joined" | "agent" | "service"
export type PromptAuthors = ReadonlyMap<string, Author>

/** A person can paste a whole wake or agent message. Only guess from the words when the journal can't tell us. */
export function promptAuthors(requests: readonly LiveRequest[]): PromptAuthors {
  const authors = new Map<string, Author>()
  for (const request of requests) {
    if (request.quiet || request.joinedInto || request.continues || request.review || request.goal || request.digest || request.actor?.kind === "service")
      authors.set(request.id, "service")
    else if (request.actor?.kind === "agent") authors.set(request.id, "agent")
    else if (request.actor?.kind === "person") authors.set(request.id, request.joined?.length ? "joined" : "person")
  }
  return authors
}

/** Read the original message once, before its body can be replaced by a truncated, single-line placeholder. */
const labels = new WeakMap<ChatMessage, { author?: Author; words?: string }>()

/** The person's words of `exchange`'s prompt, whole, as the navigator's flyout reads them; undefined for no question of theirs. */
export function personPromptWords(exchange: Exchange, authors?: PromptAuthors): string | undefined {
  if (exchange.unloaded !== undefined) return exchange.unloadedPrompt
  if (exchange.direct?.note?.direct) return promptLabel(exchange)
  const prompt = exchange.prompt
  if (!prompt || prompt.role !== "user" || prompt.steeringFor) return undefined
  const author = prompt.requestId ? authors?.get(prompt.requestId) : undefined
  const held = labels.get(prompt)
  if (held && held.author === author) return held.words
  const words = isContinuation(prompt) || resumedAccount(prompt) ? undefined
    : questionWords(textOf(prompt.blocks, false), prompt.blocks.flatMap((block) => block.type === "attachment" ? [block.name] : []), author)
  labels.set(prompt, { author, words })
  return words
}

export function personPromptLabel(exchange: Exchange, authors?: PromptAuthors): string | undefined {
  if (exchange.unloaded !== undefined) return exchange.unloadedPrompt
  const words = personPromptWords(exchange, authors)
  return words === undefined ? undefined : shortPromptLabel(words)
}

/**
 * The person's words of a prompt with `raw` as its text and `attachments` as its files' names, sent by `author`, or
 * undefined when it's no question of theirs: Mako's or an agent's words, a wait's end, a report. One rule for a prompt
 * on a loaded page and one only the prompt index holds (`indexedPromptWords`), so a tick is the same either way.
 */
export function questionWords(raw: string, attachments: readonly string[], author?: Author, makoPrompt?: boolean): string | undefined {
  if (author === "service") return undefined
  // A person's message always carries a folded turn. Split before trimming so an attachment alone can carry it too.
  const first = (author === "person" ? raw : foldedParts(raw)?.[0]?.text ?? raw).trim()
  let words = first
  if (author !== "person" && author !== "joined") {
    const agent = agentWords(first)
    if (agent?.passedOn) words = agent.body
    else if (agent || author === "agent" || first.startsWith(APEX_NOTE_PREFIX) || mailWords(first) ||
      automationTaskWords(first) || makoPrompt || savedMakoPrompt(first)) return undefined
  }
  if (words) {
    const said = attachedPromptWords(words).trim()
    if (said) return said
  }
  return attachments.length ? attachments[0] || "Attachment" : undefined
}

/** An indexed prompt's words, by the same rule as a loaded one's (`questionWords`). */
export function indexedPromptWords(entry: { requestId?: string; text: string; attachments?: readonly string[]; goal?: true }, authors?: PromptAuthors): string | undefined {
  return questionWords(entry.text, entry.attachments ?? [], entry.requestId ? authors?.get(entry.requestId) : undefined, entry.goal)
}
