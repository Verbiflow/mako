import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { childStateOf, endedUnfinished } from "@mako/host/contracts/children"
import { RowActions } from "@/components/ui/row-actions"
import { acpStore, actionableFins, agentAccess, useRailAcp } from "@/state/acp-state"
import { acp } from "@/state/acp"
import { address, addresseeOf } from "@/state/apex-fins"
import { doThisFirst } from "@/state/pause-all"
import { offersDoFirst } from "@/lib/pause-all-words"

/**
 * What the person can do with one Fin, from any row that lists it (the Shiver card, the side rail): write to it, which
 * also resumes one stopped or failed, or stop it. Opening it is the row itself. Inside the row's fill at its right end
 * while the row (`HOVER_ROW`) is hovered or focused, and always, in its line (`always`), when the row is itself a
 * question for the person, such as a quiet Fin.
 */
export function FinRowActions({ agent, conversation, always = false }: {
  agent: NativeAgent
  /** The Apex's conversation: its composer is the one addressed, and its host stops the Fin. */
  conversation: string | undefined
  always?: boolean
}) {
  const access = useRailAcp((state) => agentAccess(conversation ? state.conversations[conversation] : undefined))
  if (access === "read-only") return null
  const current = () => conversation && actionableFins(acpStore.get(), conversation)?.includes(agent)
  const addressee = addresseeOf(agent)
  const state = childStateOf(agent)
  const message = endedUnfinished(state) ? "Continue" : state.kind === "ended" && state.outcome === "failed" ? "Retry" : state.kind === "ended" && state.outcome === "stopped" ? "Resume" : "Message"
  const canMessage = Boolean(conversation && addressee)
  const canStop = Boolean(conversation && agent.stoppable)
  // "Do this first": the person's alone, for a Fin that waits for room or works now (design §21).
  const canFirst = access === "local" && offersDoFirst(agent, conversation)
  if (!canMessage && !canStop && !canFirst) return null
  const hint = message === "Message" ? `Write to ${agent.title} from this composer` : `Write to ${agent.title}: your message ${message === "Retry" ? "tries again from where it failed" : message === "Continue" ? "sends it on from where it ended" : "resumes it"}`
  return (
    <RowActions data-fin-actions={agent.child?.thread} always={always} className="shrink-0 pr-1">
      {canMessage ? (
        <button
          type="button"
          data-fin-action={message.toLowerCase()}
          title={hint}
          onClick={() => {
            if (!conversation || !addressee || !current()) return
            address(conversation, addressee)
            window.dispatchEvent(new CustomEvent("mako:focus-composer"))
          }}
          className="pressable h-7 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          {message}
        </button>
      ) : null}
      {canFirst ? (
        <button
          type="button"
          data-fin-action="first"
          title={`Do ${agent.title} first: ahead of everything waiting, for room, a build slot or a land, until its work ends`}
          onClick={() => {
            if (conversation && current()) void doThisFirst(conversation, agent.nativeId)
          }}
          className="pressable h-7 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          Do this first
        </button>
      ) : null}
      {canStop ? (
        <button
          type="button"
          key={agent.child?.stopId}
          data-fin-action="stop"
          title={`Stop ${agent.title}; a message resumes it`}
          onClick={() => {
            if (conversation && current()) void acp.stopAgent(conversation, agent)
          }}
          className="pressable h-7 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          Stop
        </button>
      ) : null}
    </RowActions>
  )
}
