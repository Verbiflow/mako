import { backgroundKeys, type LifecycleAction, type LifecycleBackground, type LifecycleCommand, type LifecycleState, type LifecycleWork } from "@mako/host/contracts/app-lifecycle"

/**
 * What the menu bar item says (`menu-bar.ts`), from the host's lifecycle reading alone: kept apart from Electron so
 * its words and choices are tested as they are (`scripts/test-menu-bar.ts`).
 *
 * It reads like a macOS menu extra: a line saying what Mako is doing, the agents at work by name (each opens its
 * Thread), then Open Mako, Restart Mako and Quit Mako Completely. Holding Option as it opens turns a restart that would
 * wait for agents into one that goes now, the way Option shows a menu extra's further choices.
 */

export type MenuBarAction = "open" | "restart" | "restart-now" | "cancel" | "quit"

export type MenuBarEntry =
  | { kind: "status"; label: string }
  | { kind: "agent"; id: string; label: string; sublabel: string; state: AgentState; opens: boolean }
  | { kind: "more"; label: string }
  | { kind: "action"; action: MenuBarAction; label: string; sublabel?: string; accelerator?: string; enabled: boolean }
  | { kind: "separator" }

/** How an agent's row marks it: the system's own status dots (green, yellow, clear). */
export type AgentState = "working" | "needs-you" | "queued"

/** Rows past this go behind "and N more", which opens Mako: a menu taller than the screen scrolls, which nobody wants. */
export const MENU_BAR_AGENT_ROWS = 8

const STATE_WORDS = {
  running: { state: "working", words: "Working" },
  finishing: { state: "working", words: "Finishing" },
  waiting: { state: "needs-you", words: "Needs you" },
  queued: { state: "queued", words: "Queued" },
} satisfies Record<LifecycleWork["status"], { state: AgentState; words: string }>

const PENDING_WORDS = {
  restart: { line: "Restarts once agents finish", cancel: "Cancel Restart", doing: "Restarting…" },
  install: { line: "Installs the update once agents finish", cancel: "Cancel Update", doing: "Installing the update…" },
  quit: { line: "Quits once agents finish", cancel: "Cancel Quit", doing: "Quitting…" },
} satisfies Record<LifecycleAction, { line: string; cancel: string; doing: string }>

/** The agents worth a row: a Thread's turn, never Mako's own housekeeping (its update build, a Fin's report on its way). */
export function menuBarAgents(lifecycle: LifecycleState | null): LifecycleWork[] {
  return (lifecycle?.work ?? []).filter((item) => item.id !== "local-build" && !item.id.startsWith("notice:"))
}

/** The menu bar item's icon, with its dot or without, and its tooltip. */
export interface MenuBarLook {
  working: boolean
  tooltip: string
}

/** The icon and its tooltip: the dot while any agent works or waits for the person. */
export function menuBarLook(lifecycle: LifecycleState | null, reachable: boolean): MenuBarLook {
  if (!reachable) return { working: false, tooltip: "Mako" }
  const agents = menuBarAgents(lifecycle)
  return { working: agents.length > 0, tooltip: agents.length ? `Mako · ${statusLine(agents)}` : "Mako" }
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function statusLine(agents: LifecycleWork[]): string {
  if (!agents.length) return "No agents working"
  const needs = agents.filter((item) => item.status === "waiting").length
  const working = agents.length - needs
  if (!working) return `${count(needs, "agent needs", "agents need")} you`
  return needs ? `${count(working, "agent", "agents")} working · ${needs} need${needs === 1 ? "s" : ""} you` : `${count(working, "agent", "agents")} working`
}

export function menuBarEntries(lifecycle: LifecycleState | null, options: { reachable: boolean; alt: boolean }): MenuBarEntry[] {
  if (!options.reachable)
    return [
      { kind: "status", label: "Mako isn't running" },
      { kind: "separator" },
      { kind: "action", action: "open", label: "Open Mako", enabled: true },
      { kind: "separator" },
      { kind: "action", action: "quit", label: "Quit Mako Completely", accelerator: "Command+Q", enabled: true },
    ]
  const agents = menuBarAgents(lifecycle)
  const operation = lifecycle?.operation ?? { kind: "idle" as const }
  const entries: MenuBarEntry[] = [{ kind: "status", label: statusLine(agents) }]
  for (const item of agents.slice(0, MENU_BAR_AGENT_ROWS)) {
    const { state, words } = STATE_WORDS[item.status]
    entries.push({
      kind: "agent",
      id: item.id,
      label: item.title || "Untitled Thread",
      sublabel: item.lead ? `Fin of ${item.lead.title} · ${words}` : words,
      state,
      // A Thread's own conversation opens; a run outside one (a CLI session Mako watches) has nothing to open.
      opens: !item.id.includes(":"),
    })
  }
  if (agents.length > MENU_BAR_AGENT_ROWS) entries.push({ kind: "more", label: `and ${agents.length - MENU_BAR_AGENT_ROWS} more…` })
  entries.push({ kind: "separator" }, { kind: "action", action: "open", label: "Open Mako", enabled: true })
  const leaving = operation.kind === "stopping" || operation.kind === "applying"
  // A process an agent left running (a dev server) stops with the host: the item says so, and choosing it is the go-ahead.
  const stopsLine = processesLine(lifecycle?.background ?? [])
  if (operation.kind === "waiting") {
    const words = PENDING_WORDS[operation.action]
    entries.push({ kind: "status", label: words.line }, { kind: "action", action: "cancel", label: words.cancel, enabled: true })
  } else if (leaving) entries.push({ kind: "status", label: PENDING_WORDS[operation.action].doing })
  else if (!agents.length) entries.push({ kind: "action", action: "restart", label: "Restart Mako", ...stopsLine && { sublabel: stopsLine }, enabled: true })
  else if (options.alt)
    entries.push({ kind: "action", action: "restart-now", label: "Restart Mako Now", sublabel: "Turns pause and go on after it", enabled: true })
  else entries.push({ kind: "action", action: "restart", label: "Restart Mako When Agents Finish", ...stopsLine && { sublabel: stopsLine }, enabled: true })
  entries.push(
    { kind: "separator" },
    {
      kind: "action",
      action: "quit",
      label: "Quit Mako Completely",
      ...(agents.length > 0 ? { sublabel: "Turns pause and go on when Mako opens" } : stopsLine && { sublabel: stopsLine }),
      accelerator: "Command+Q",
      enabled: !leaving,
    },
  )
  return entries
}

/**
 * What quitting completely asks the host: with agents at work, stop them as a restart does, so each turn is cut as
 * `host-quit` and the next start continues it (`closeForExit`); with none, quit at once. Restart Now asks the same of a
 * restart.
 */
export function lifecycleCommandFor(action: "quit" | "restart-now" | "restart", lifecycle: LifecycleState | null): LifecycleCommand {
  // The processes its item named stop too: the person read them there.
  const stops = backgroundKeys(lifecycle?.background ?? [])
  const wait = (lifecycleAction: LifecycleAction): LifecycleCommand => ({ kind: "wait", action: lifecycleAction, ...stops.length && { stops } })
  if (action === "restart") return wait("restart")
  const lifecycleAction = action === "quit" ? "quit" : "restart"
  return lifecycle?.work.length ? { kind: "stop", action: lifecycleAction, revision: lifecycle.revision } : wait(lifecycleAction)
}

/** "Stops Review Studio on port 20053", "Stops vite and 2 more": the processes a restart or quit ends; undefined for none. */
export function processesLine(background: readonly LifecycleBackground[]): string | undefined {
  const labels = background.flatMap((item) => item.processes.map((process) => process.label))
  const count = background.reduce((total, item) => total + item.processes.length + item.unnamed, 0)
  if (!count) return undefined
  const [first] = labels
  if (!first) return `Stops ${count === 1 ? "a background process" : `${count} background processes`}`
  return count > 1 ? `Stops ${first} and ${count - 1} more` : `Stops ${first}`
}
