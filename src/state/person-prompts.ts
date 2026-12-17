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
    if (request.continues || request.review || request.goal || request.digest || request.actor?.kind === "service")
      authors.set(request.id, "service")
    else if (request.actor?.kind === "agent") authors.set(request.id, "agent")
    else if (request.actor?.kind === "person") authors.set(request.id, request.joined?.length ? "joined" : "person")
  }
  return authors
}

/** Read the original message once, before its body can be replaced by a truncated, single-line placeholder. */
const labels = new WeakMap<ChatMessage, { author?: Author; label?: string }>()

export function personPromptLabel(exchange: Exchange, authors?: PromptAuthors): string | undefined {
  if (exchange.unloaded !== undefined) return exchange.unloadedPrompt
  if (exchange.direct?.note?.direct) return promptLabel(exchange)
  const prompt = exchange.prompt
  if (!prompt || prompt.role !== "user" || prompt.steeringFor) return undefined
  const author = prompt.requestId ? authors?.get(prompt.requestId) : undefined
  const held = labels.get(prompt)
  if (held && held.author === author) return held.label
  const label = readLabel(prompt, author)
  labels.set(prompt, { author, label })
  return label
}

function readLabel(prompt: ChatMessage, author?: Author): string | undefined {
  if (author === "service" || isContinuation(prompt) || resumedAccount(prompt)) return undefined
  const raw = textOf(prompt.blocks, false)
  // A person's message always carries a folded turn. Split before trimming so an attachment alone can carry it too.
  const first = (author === "person" ? raw : foldedParts(raw)?.[0]?.text ?? raw).trim()
  let words = first
  if (author !== "person" && author !== "joined") {
    const agent = agentWords(first)
    if (agent?.passedOn) words = agent.body
    else if (agent || author === "agent" || first.startsWith(APEX_NOTE_PREFIX) || mailWords(first) ||
      automationTaskWords(first) || savedMakoPrompt(first)) return undefined
  }
  if (words) return shortPromptLabel(attachedPromptWords(words))
  const attachment = prompt.blocks.find(block => block.type === "attachment")
  return attachment ? shortPromptLabel(attachment.name) || "Attachment" : undefined
}
