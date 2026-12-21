import { agentWords } from "./children.js"
import { foldedParts, type LiveRequest } from "./live-conversations.js"

/** The person's own words in a message: a passed-on message's part before what the lead added, or a message less what was folded into it. */
export function ownWords(request: LiveRequest): string {
  const actor = request.actor
  if (actor?.kind === "agent") return agentWords(request.text)?.passedOn ? agentWords(request.text)!.body : ""
  const parts = foldedParts(request.text)
  return parts ? parts.filter((part, index) => index === 0 || part.by === "same").map((part) => part.text).join("\n") : request.text
}
