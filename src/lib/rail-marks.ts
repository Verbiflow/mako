import type { ThreadPurposeKind } from "@mako/host/contracts/thread-purposes"
import { formatDay, formatTime, workspaceName } from "@/lib/format"
import type { AppMark } from "@/state/thread-app"
import { WORK_STATUS_WORDS, type WorkStatus } from "@mako/host/contracts/thread-marks"
import type { RailGrouping } from "@/state/prefs"
import type { ThreadStatus } from "@/state/threads"

/** Under a project header, ordinary titles line up whether or not the Thread has Fins. */
export function finDisclosure(indent: boolean | undefined, madeApex: boolean, leads: boolean) {
  if (madeApex) return "mark"
  if (!leads) return undefined
  return indent ? "menu" : "mark"
}

/** An app's state in words, for its mark's tip and a row's. */
export function appMarkLabel(state: AppMark["state"], port: number | undefined): string {
  if (state === "running") return port === undefined ? "App running" : `App running on port ${port}`
  if (state === "starting") return "App starting"
  if (state === "waiting") return "App waiting for memory; it starts by itself once there's room"
  return "App crashed; its Thread has the log"
}

/**
 * A row's title tone: the open one full and medium; one that needs the person, or holds an answer not yet read or a
 * Mark as unread, full; a Done one muted; the rest quieter. The title fades at its trailing edge (`rail-fade`) instead
 * of ending on an ellipsis.
 */
export function titleTone(lit: boolean, status: ThreadStatus, marks: { work?: WorkStatus | null; unread?: boolean } = {}): string {
  if (lit) return "font-medium text-foreground"
  if (status.kind === "needs-permission" || (status.kind === "review" && status.unread) || marks.unread) return "text-foreground"
  if (marks.work === "done") return "text-muted-foreground"
  return "text-foreground/80"
}

/** What Mako started a Thread for, in its row's tip: the host's record names the project. */
export function purposeWords(kind: ThreadPurposeKind, project: string | undefined): string {
  return { setup: project ? `Mako started this Thread to set up ${workspaceName(project)}` : "Mako started this Thread to set this project up" }[kind]
}

/** What each way of organising the rail is called, in its view menu and on its header. */
export const RAIL_GROUPING_WORDS = {
  apexes: "Apexes & Threads",
  "apex-fins": "Show Fins",
  project: "By project",
  recent: "Recent",
  archived: "Archived",
} satisfies Record<RailGrouping, string>

/** The line under the projects: how many wait behind it, or, opened, the way to fold them again. */
export function moreFoldersWords(hidden: number, showAll: boolean): string {
  return showAll ? "Fewer folders" : `${hidden} more folders`
}

/**
 * "N to resolve": the footer's lines, the MCP one counted once for each server it names (it names the first and counts
 * the rest), or nothing while no line stands.
 */
export function railIssueCount(lines: number, servers: number): number {
  return lines ? lines + Math.max(0, servers - 1) : 0
}

/** What a Thread row's tip says, top to bottom: each line the row has, those it hasn't left out. */
export interface ThreadRowTip {
  age?: string
  title: string
  /** Where the Thread came from, as its header's crumb says it ("Split from …"). */
  origin?: string
  /** The row's mark: an Apex's ring says its words; otherwise a quiet row says only a Mark as unread. */
  mark: { fins?: "dot" | "beside"; label: string }
  quiet: boolean
  markedUnread: boolean
  statusLabel: string
  project?: string
  work?: WorkStatus | null
  fins?: string
  health?: readonly string[]
  sessions?: string
  purpose?: string
  kept?: string
  archivedIn?: string
  lineage: string
  cwd?: string
  handle?: string
  branch?: string
  pinned: boolean
  app?: string
  worktree?: readonly string[]
}

/**
 * A row's full text for the rail's own tip (`rail-tip.tsx`), never a native `title`: on macOS those arrive late or not at
 * all. What the row no longer draws (its status, project, Sessions, setup, handle, branch, app) is here, the handle on
 * a line of its own.
 */
export function threadRowTip(tip: ThreadRowTip): string {
  return [
    tip.title,
    tip.origin,
    tip.age,
    tip.mark.fins === "dot" ? tip.mark.label : tip.quiet ? (tip.markedUnread ? "Marked unread" : undefined) : tip.statusLabel,
    tip.project,
    tip.work ? WORK_STATUS_WORDS[tip.work] : undefined,
    tip.fins,
    ...(tip.health ?? []),
    tip.sessions,
    tip.purpose,
    tip.kept,
    tip.archivedIn,
    tip.lineage,
    tip.cwd,
    tip.handle,
    tip.branch ? `Worktree on ${tip.branch}` : undefined,
    tip.pinned ? "Pinned" : undefined,
    tip.app,
    "Double-click the title to rename",
    tip.worktree ? `\n${tip.worktree.join("\n")}` : undefined,
  ]
    .filter(Boolean)
    .join("\n")
}

/** The words an Apex's own dot says while one of its Fins asks the person. */
export function finNeedsYou(ask: string): string {
  return `A Fin needs you: ${ask}`
}

/** A label only. The folder's existing tip still has its path. Never show a home, drive or network share here. */
export function projectHints(folders: readonly { name: string; key: string; remote?: string }[]): Map<string, string> {
  const groups = new Map<string, string[]>()
  const owners = new Map<string, string>()
  for (const { name, key, remote } of folders) {
    if (remote) owners.set(key, remote)
    const label = name.toLowerCase()
    const group = groups.get(label)
    if (group) group.push(key)
    else groups.set(label, [key])
  }
  const hints = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    group.sort()
    if (group.some(key => owners.has(key))) {
      // The owner disambiguates most groups. Never expose a remote parent folder as a hint. A number tells apart only
      // the headings one owner has twice, counted among that owner's: this device's one heading of a name stays
      // "Local", whatever other devices list under the same name.
      const devices = group.map(key => owners.get(key) ?? "Local")
      const counts = new Map<string, number>()
      for (const device of devices) counts.set(device, (counts.get(device) ?? 0) + 1)
      const numbered = new Map<string, number>()
      group.forEach((key, i) => {
        const device = devices[i]!
        const n = (numbered.get(device) ?? 0) + 1
        numbered.set(device, n)
        hints.set(key, counts.get(device) === 1 ? device : `${device} · #${n}`)
      })
      continue
    }
    const parents = group.map((path) => {
      const parent = path.slice(0, path.lastIndexOf("/"))
      if (/^(?:\/\/|(?:[a-z]:)?\/(?:users|home)\/[^/]+$)/i.test(parent)) return ""
      return parent.slice(parent.lastIndexOf("/") + 1)
    })
    const clear = parents.every((part) => /^[\p{L}\p{N}_-]{1,20}$/u.test(part)) && new Set(parents).size === group.length
    group.forEach((key, i) => hints.set(key, clear ? parents[i]! : "#" + (i + 1)))
  }
  return hints
}

/** The exact date behind the short age, separate from a device's last contact. */
export function railAge(source: string, at: number | string | undefined): string | undefined {
  return at === undefined ? undefined : `${source} · ${formatDay(at)}, ${formatTime(at)}`
}
