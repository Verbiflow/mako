import { fieldsOf, type PaletteIcon, type PaletteItem } from "@/components/palette/palette-search"

// The account's Threads as the palette's rows where a window lists them itself (the web's): apart from the desk's own
// sources (`palette-sources.ts`), which read the desk's conversation state, so the web's list can search without it.

/** How soon each kind of Thread comes in the palette: the one that needs the person first. */
export const URGENCY = { needs: 0, working: 1, failed: 2, unread: 3, idle: 4 } satisfies Record<Extract<PaletteIcon, { kind: "thread" }>["state"], number>

/** A laptop browser's Threads (`WebThread`, folded from the account's list), as the palette's rows. */
export interface ListedThread {
  id: string
  title: string
  project?: string
  harness?: string
  agents: string
  where?: string
  sessionTitle?: string
  offline?: boolean
  at: number
  standing: "waiting" | "failed" | "working" | "moving" | "idle"
  archived: boolean
  done?: boolean
  apex?: string
  open: () => void
}

const LISTED_STATE = { waiting: "needs", working: "working", moving: "working", failed: "failed", idle: "idle" } as const

export function listedThreadItems(listed: readonly ListedThread[]): PaletteItem[] {
  return listed.map(listedThreadItem)
}

export function listedThreadItem(thread: ListedThread): PaletteItem {
  const state = LISTED_STATE[thread.standing]
  return {
    id: `thread:${thread.id}`,
    group: thread.apex ? "fins" : "threads",
    title: thread.title,
    fields: fieldsOf(thread.title, thread.project, thread.agents, thread.where, thread.id, thread.sessionTitle !== thread.title ? thread.sessionTitle : undefined),
    primary: 1,
    meta: [thread.apex ? `Fin of ${thread.apex}` : thread.project, thread.agents, thread.where, thread.offline ? "offline" : undefined, thread.archived ? "archived" : thread.done ? "Done" : undefined].filter(Boolean).join(" · "),
    at: thread.at,
    icon: thread.apex ? { kind: "fin", harness: thread.harness, state } : { kind: "thread", harness: thread.harness, state },
    urgency: URGENCY[state],
    ...((thread.archived || thread.done) && { queryOnly: true }),
    run: thread.open,
  }
}
