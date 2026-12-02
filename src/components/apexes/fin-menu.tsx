import type { ReactNode } from "react"
import { CornerUpLeftIcon } from "lucide-react"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger, MenuItem } from "@/components/ui/menu"
import { useAcp } from "@/state/acp-state"
import { apexConversation } from "@/state/apex-fins"
import { releaseFromApex } from "@/state/apexes"
import { useWindowRoutes } from "@/state/window-routes"

/**
 * Whether the person can take this Fin out of its Apex from here: one of its Threads this host keeps (its Apex's
 * conversation is here, not another device's), run as a Session of its own (never a harness's own subagent, which
 * lives in its Apex's process), and not placed on another device, whose record it is.
 */
function useRemovable(agent: NativeAgent, apex: { thread?: string; conversation?: string }): boolean {
  const routed = useWindowRoutes((state) => state.routes !== null)
  const here = useAcp((state) => {
    const led = apex.conversation ? state.conversations[apex.conversation] : apex.thread ? apexConversation(state, apex.thread) : undefined
    return led !== undefined && !led.elsewhere
  })
  const child = agent.child
  return !routed && here && child !== undefined && child.origin !== "discovered" && (!child.place || child.place === "here")
}

/**
 * A Fin row's right-click menu, wherever the Fin is listed (the rail under its Apex, its Apex's Overview): Remove from
 * the Apex, which makes it a Thread of its own again, back in the Threads list. A Fin nothing here can take out keeps
 * the plain row.
 */
export function FinContextMenu({ agent, apex, apexTitle, nested = false, children }: {
  agent: NativeAgent
  /** Its Apex, by Thread or by the conversation that leads it. */
  apex: { thread?: string; conversation?: string }
  apexTitle: string
  /** A Fin of one of the Apex's Fins, listed under it: its own Apex's row takes it out, not this one's. */
  nested?: boolean
  children: ReactNode
}) {
  const removable = useRemovable(agent, apex)
  const thread = useAcp((state) => apex.thread ?? (apex.conversation ? state.conversations[apex.conversation]?.threadId : undefined))
  const fin = agent.child?.thread
  if (nested || !removable || !fin || !thread) return children
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-52">
        <MenuItem data-fin-action="remove-from-apex" onSelect={() => void releaseFromApex({ thread: fin, title: agent.title }, { thread, name: apexTitle })}>
          <CornerUpLeftIcon className="size-3.5" />Remove from {apexTitle}
        </MenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
