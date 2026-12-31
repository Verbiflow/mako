import { attentionLine } from "@mako/host/contracts/notifications"
import { formatRelative } from "@/lib/format"
import type { RunPlace } from "@mako/host/contracts/account-devices"
import type { MoveWay } from "./move-progress"
import { CLOUD_WHERE, placeLine, type WebThread } from "./threads"

/** What a row says under its title, and in which tone. */
interface RowDetail {
  text: string
  tone: "attention" | "negative" | "working" | "faint"
  /** Where it runs, as a glyph at the line's head: only on a row that says where. */
  place?: RunPlace
  /** How long its run has gone, after "Working", in figures that hold their width as they count. */
  elapsed?: string
  /** What changed since the Thread was last opened, spoken before its place. */
  lead?: "Done" | "Updated"
  /** The device the glyph stands for, said beside it: a Fin placed there, waiting on the person. */
  where?: string
  /** On its way between a Mac and the cloud: its mark is a blinking arrow, up or down, where its place stood. */
  move?: MoveWay
}

/** What else a row reads besides its Thread: the time now, when its run started, and whether it finished unread. */
export interface RowContext {
  now?: number
  /** When its run started, as known: its owner's word, or when this browser first saw it at work. */
  workingSince?: number
  /** It finished since it was last on screen here (`read-state.ts`). */
  done?: boolean
  /** It's on its way between a Mac and the cloud, as this browser follows it or the list says (`moves.ts`). */
  move?: MoveWay
}

/**
 * Whether a Thread's turn ended since it was last on screen here (`seen`, `read-state.ts`): finished or failed, as both
 * are news to read under Finished. A Thread never opened here isn't news; nor is an archived one.
 */
export function endedUnread(thread: Pick<WebThread, "standing" | "archived" | "activityAt">, seen: number | undefined): boolean {
  return (thread.standing === "idle" || thread.standing === "failed") && !thread.archived && seen !== undefined && thread.activityAt > seen
}

/** A run's length as a row counts it: seconds in its first minute, then minutes, then hours and minutes. */
function workingFor(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/**
 * What a row says under its title, in as few words as say it: what it waits on, that it failed, that it works and for
 * how long, or its project (and its computer's name, when the account has more than one), led by "Done" when its run
 * finished since it was last opened. A quiet Mac is said once, at the list's head.
 */
export function rowDetail(thread: WebThread, named: boolean, context: RowContext = {}): RowDetail {
  if (thread.archived) return { text: `Archived ${formatRelative(Date.parse(thread.archived.archivedAt))}`, tone: "faint" }
  // A Fin placed on another device says the device, before what it waits on there.
  if (thread.standing === "waiting") return { text: attentionLine(thread.waitingFor ?? "needs-you", thread.waitingOn), tone: "attention", ...(thread.apex && thread.where !== CLOUD_WHERE && { place: "device" as const, where: thread.where }) }
  if (thread.standing === "failed") return { text: "Failed", tone: "negative" }
  if (thread.standing === "working") {
    const since = context.workingSince
    return since !== undefined && context.now !== undefined ? { text: "Working", tone: "working", elapsed: workingFor(context.now - since) } : { text: "Working", tone: "working" }
  }
  if (context.move) return { text: context.move === "cloud" ? "Moving to the cloud" : "Coming back from the cloud", tone: "working", move: context.move }
  if (thread.standing === "moving") return { text: "Moving", tone: "working" }
  if (thread.waitingMessages) return { text: thread.waitingMessages === 1 ? "1 message waiting" : `${thread.waitingMessages} messages waiting`, tone: "faint" }
  const line = placeLine(thread.where, thread.project, { named, machine: thread.machine })
  const detail: RowDetail = { text: line.text, tone: "faint", place: line.place }
  // A paused cloud session can be listed as idle without a known outcome.
  if (context.done && !thread.quietSince) detail.lead = cloudUpdate(thread) ? "Updated" : "Done"
  return detail
}

/** An idle cloud row says only that it changed. Explicit Done marks still stand. */
export function cloudUpdate(thread: WebThread): boolean {
  return thread.standing === "idle" && thread.workStatus !== "done" && thread.sessions.some((session) => session.row.runsOn.kind === "cloud")
}
