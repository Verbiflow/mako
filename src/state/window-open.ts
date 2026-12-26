import type { Origin } from "@/state/screen-origin"
import type { AcpPresence } from "@/state/acp-presence"
import { acp } from "@/state/acp"
import { inboxView } from "@/state/inbox-view"
import { stage } from "@/state/stage"
import { windowRoutesStore } from "@/state/window-routes"

// What opens through the window's routes, apart from the routes themselves (`window-routes.ts`): the desktop's way
// needs its whole conversation state, which a page that only reads the routes (the web's list) shouldn't load.

/** The Agents panel, opened or put away: the window's own where it routes, the stage's on the desktop. */
export function toggleAgentsPanel(): void {
  const { routes } = windowRoutesStore.get()
  if (routes?.agents) routes.agents()
  else stage.toggle("agents")
}

/** Open a listed conversation: in place on the desktop, at its address where the window routes. */
export function openConversation(by: Origin, presence: AcpPresence): void {
  const { routes } = windowRoutesStore.get()
  if (routes) {
    by.apply(() => {
      inboxView.close()
      routes.open(presence)
    })
  } else acp.open(by, presence.key)
}
