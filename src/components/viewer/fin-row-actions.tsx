import { useRef } from "react"
import { EllipsisIcon } from "lucide-react"
import { MenuContent, MenuItem, MenuOnDemand, MenuSeparator } from "@/components/ui/menu"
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
export function FinRowActions({ agent, conversation, always = false, menu = false }: {
  agent: NativeAgent
  /** The Apex's conversation: its composer is the one addressed, and its host stops the Fin. */
  conversation: string | undefined
  always?: boolean
  /** The Overview has room for one control beside the title. */
  menu?: boolean
}) {
  const writing = useRef(false)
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
  const write = () => {
    if (!conversation || !addressee || !current()) return
    writing.current = menu
    address(conversation, addressee)
    window.dispatchEvent(new CustomEvent("mako:focus-composer"))
  }
  const first = () => {
    if (conversation && current()) void doThisFirst(conversation, agent.nativeId)
  }
  const stop = () => {
    if (conversation && current()) void acp.stopAgent(conversation, agent)
  }
  const firstHint = `Do ${agent.title} first: ahead of everything waiting, for room, a build slot or a land, until its work ends`
  const stopHint = `Stop ${agent.title}; a message resumes it`
  if (menu) {
    const label = `Actions for ${agent.title}`
    return (
      <RowActions data-fin-actions={agent.child?.thread} always={always} className="top-0.5 right-2 bottom-auto shrink-0 self-start bg-none pl-0">
        <MenuOnDemand
          trigger={
            <button type="button" aria-label={label} title={label} className="pressable flex size-6 items-center justify-center text-muted-foreground hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-selected data-[state=open]:text-foreground">
              <EllipsisIcon aria-hidden className="size-4" />
            </button>
          }
          content={
            <MenuContent
              align="end"
              sideOffset={24}
              aria-label={label}
              onCloseAutoFocus={(event) => {
                // Message handed focus to the composer. Escape still returns it to this row.
                if (writing.current) event.preventDefault()
                writing.current = false
              }}
            >
              {canMessage ? <MenuItem data-fin-action={message.toLowerCase()} title={hint} onSelect={write}>{message}</MenuItem> : null}
              {canFirst ? <MenuItem data-fin-action="first" title={firstHint} onSelect={first}>Do this first</MenuItem> : null}
              {canStop && (canMessage || canFirst) ? <MenuSeparator /> : null}
              {canStop ? <MenuItem key={agent.child?.stopId} data-fin-action="stop" title={stopHint} onSelect={stop} className="text-negative">Stop</MenuItem> : null}
            </MenuContent>
          }
        />
      </RowActions>
    )
  }
  return (
    <RowActions data-fin-actions={agent.child?.thread} always={always} className="shrink-0 pr-1">
      {canMessage ? (
        <button
          type="button"
          data-fin-action={message.toLowerCase()}
          title={hint}
          onClick={write}
          className="pressable h-7 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          {message}
        </button>
      ) : null}
      {canFirst ? (
        <button
          type="button"
          data-fin-action="first"
          title={firstHint}
          onClick={first}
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
          title={stopHint}
          onClick={stop}
          className="pressable h-7 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
        >
          Stop
        </button>
      ) : null}
    </RowActions>
  )
}
