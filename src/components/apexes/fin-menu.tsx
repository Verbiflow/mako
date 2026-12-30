import type { ReactNode } from "react"
import { CornerUpLeftIcon } from "lucide-react"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger, MenuItem } from "@/components/ui/menu"
import { useRailAcp } from "@/state/acp-state"
import { apexConversation } from "@/state/apex-fins"
import { releaseFromApex } from "@/state/apexes"
import { useWindowRoutes } from "@/state/window-routes"

/**
 * Whether the person can take this Fin out of its Apex from here: one of its Threads this host keeps (its Apex's
 * conversation is here, not another device's), run as a Session of its own (never a harness's own subagent, which
 * lives in its Apex's process), and not placed on another device, whose record it is.
 */
function useRemovableFrom(agent: NativeAgent, apex: { thread?: string; conversation?: string }): string | undefined {
  const routed = useWindowRoutes((state) => state.routes !== null)
  const child = agent.child
  return useRailAcp(state => {
    if (routed || !child || child.origin === "discovered" || (child.place && child.place !== "here")) return undefined
    const led = apex.conversation ? state.conversations[apex.conversation] : apex.thread ? apexConversation(state, apex.thread) : undefined
    return led && !led.elsewhere ? apex.thread ?? led.threadId : undefined
  })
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
  const thread = useRemovableFrom(agent, apex)
  const fin = agent.child?.thread
  if (nested || !fin || !thread) return children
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
