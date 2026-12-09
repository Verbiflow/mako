import type { RailNav } from "@/state/prefs"

/** A row of the rail's fixed top, by what it runs or opens (`data-rail-top-row`). */
export type RailTopRow = "session.new" | "apex.new" | "view.command-palette" | "inbox" | "pulls" | "automations" | "setup"

/**
 * The rail's top rows, top to bottom: New thread always; New Apex wherever its form is; then Search, the Inbox, Pull
 * requests, Automations and Setup as the person keeps them (Customize sidebar; Setup hidden at first). A window whose
 * Threads live on another computer (`routed`, the web desk) shows only what it can reach: Search, the Inbox and Pull
 * requests, which it asks of the computers that run its projects.
 */
export function railTopRows(nav: RailNav, { routed, apexNew }: { routed: boolean; apexNew: boolean }): RailTopRow[] {
  const shows = (id: keyof RailNav) => nav[id] && (!routed || id === "search" || id === "inbox" || id === "pulls")
  return [
    "session.new",
    ...(apexNew ? ["apex.new" as const] : []),
    ...(shows("search") ? ["view.command-palette" as const] : []),
    ...(shows("inbox") ? ["inbox" as const] : []),
    ...(shows("pulls") ? ["pulls" as const] : []),
    ...(shows("automations") ? ["automations" as const] : []),
    ...(shows("setup") ? ["setup" as const] : []),
  ]
}
