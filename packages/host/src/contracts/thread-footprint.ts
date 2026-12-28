import { computerWords, localComputerWords, localWords, type ComputerWords } from "@mako/protocol/computer-words"
import type { ThreadId } from "./thread-identity.js"

const GIB = 1024 ** 3

/**
 * The first size at which a Thread's own files earn a word: 20 GB, as the person asked on 2026-12-25 after a PC was down
 * to 21 GB free with most of it in Threads' scratch. Each later word comes at double the last (40, 80, 160 GB…): a
 * Thread hears once each time it doubles, so a Thread growing without end hears a handful of lines, never one per file
 * or per write.
 */
export const FOOTPRINT_FIRST_STEP_BYTES = 20 * GIB

/** Below this share of the step it heard of, a Thread that cleaned up can hear of it again when it grows back. */
export const FOOTPRINT_REARM_SHARE = 0.75

/** The step `bytes` has reached: 0 under the first, else the largest 20 GB × 2ⁿ at or under it. */
export function footprintStep(bytes: number): number {
  if (!(bytes >= FOOTPRINT_FIRST_STEP_BYTES)) return 0
  let step = FOOTPRINT_FIRST_STEP_BYTES
  while (step * 2 <= bytes) step *= 2
  return step
}

/** The step after `step`: the first for none yet. */
export function nextFootprintStep(step: number): number {
  return step ? step * 2 : FOOTPRINT_FIRST_STEP_BYTES
}

/** A Thread's own files on this device, by where they are: what it wrote, never its Fins'. */
export interface FootprintParts {
  /** Its registered scratch root. */
  scratch: number
  /** Its own data folder. */
  data: number
  /** The worktree Mako made for it, without Git's metadata: its build output, installs and untracked files. */
  worktree: number
}

/** One Thread's own footprint as its last measurement found it. */
export interface ThreadFootprint {
  thread: ThreadId
  title?: string
  bytes: number
  parts: FootprintParts
  /** Its biggest folders, biggest first, each with its absolute path. */
  largest: { path: string; bytes: number }[]
  /** File lengths by name, including repeated links. Older measurements have no breakdown. */
  logical?: number
  /** The displayed estimate uses file lengths where allocation is unavailable. */
  lengths?: boolean
  /** Private file data only among the single-link files the device could check. */
  sharing?: { covered: number; privateBytes: number }
  partial?: boolean
  measuredAt: number
  /** The step it last reached (`footprintStep`); 0 for none. */
  step: number
}

/** A Thread that has just reached a step it wasn't told of. */
export interface FootprintCrossing {
  footprint: ThreadFootprint
  /** Whether its agent was at work and not finished, so it hears the line on its next turn; an idle or finished one doesn't. */
  told: boolean
}

export function gigabytes(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GB`
}

/** Each part of a footprint, in the order they're measured and named. */
export const FOOTPRINT_PARTS = ["scratch", "data", "worktree"] as const satisfies readonly (keyof FootprintParts)[]
const PART_WORDS = { scratch: "scratch", data: "data folder", worktree: "worktree" } satisfies Record<keyof FootprintParts, string>

/** "scratch 18.2 GB, worktree 3.1 GB": the parts over a tenth of a GB, biggest first. */
export function footprintPartsWords(parts: FootprintParts): string {
  return FOOTPRINT_PARTS
    .filter((part) => parts[part] >= GIB / 10)
    .sort((a, b) => parts[b] - parts[a])
    .map((part) => `${PART_WORDS[part]} ${gigabytes(parts[part])}`)
    .join(", ")
}

/**
 * The one line the Thread's agent hears on its next turn: the size, its biggest folders, and what to do. It names no
 * app screen: the agent deletes with its own shell what its work no longer needs.
 */
export function footprintAgentLine(footprint: Pick<ThreadFootprint, "bytes" | "parts" | "largest" | "step" | "sharing" | "partial" | "lengths">): string {
  const largest = footprint.largest.slice(0, 3).map((entry) => `${entry.path} (${gigabytes(entry.bytes)})`).join(", ")
  const { sharing } = footprint
  return [
    `Storage: this Thread's own files on this computer reached ${footprint.partial ? "a partial estimate of " : "about "}${gigabytes(footprint.bytes)} (${footprintPartsWords(footprint.parts)}).`,
    footprint.lengths ? "This counts file lengths. Disk space recovered may differ." : "Shared blocks count toward this estimate. Removing files may free less.",
    sharing && sharing.covered >= GIB / 10 ? `Of ${gigabytes(sharing.covered)} checked for sharing, about ${gigabytes(sharing.privateBytes)} was private file data.` : "",
    largest ? `Largest: ${largest}.` : "",
    "Delete with your shell what your work no longer needs (old builds, downloaded models, renders) and keep what it still uses.",
    `You'll hear this again only past ${gigabytes(nextFootprintStep(footprint.step))}.`,
  ].filter(Boolean).join(" ")
}

/** The estimate can include blocks shared with other files, even when all names in a Thread were counted. */
function threadsWords(footprints: readonly Pick<ThreadFootprint, "title" | "bytes" | "partial">[]): string {
  return footprints.map((footprint) => `${footprint.title?.trim() || "A Thread"} ${gigabytes(footprint.bytes)}${footprint.partial ? " (partial)" : ""}`).join(", ")
}

/**
 * The person's one notice for the Threads that reached a step in one pass, in this computer's words ("this Mac" on a
 * Mac). It says nothing is removed: removal is theirs unless they turned it on.
 */
export function footprintNoticeWords(crossings: readonly Pick<FootprintCrossing, "footprint">[]): string {
  const shown = crossings.slice(0, 3).map(({ footprint }) => footprint)
  const more = crossings.length > shown.length ? `, and ${crossings.length - shown.length} more` : ""
  const [only] = crossings.length === 1 ? shown : []
  const parts = only ? footprintPartsWords(only.parts) : ""
  return localWords(`Estimated storage on this Mac: ${threadsWords(shown)}${more}${parts ? ` (${parts})` : ""}. Removing shared files may free less.`)
}

/**
 * Where the device's free space earns a calm notice: under 50 GB, or 5% of a disk over a TB, at most 100 GB. Each
 * halving below it is a step of its own, down to the low line (`storageLowBytes`), where Mako's own pass speaks.
 */
export function diskNoticeBytes(totalBytes: number): number {
  return Math.min(100 * GIB, Math.max(50 * GIB, Math.round(totalBytes * 0.05)))
}

/** The low-disk notice in the computer's words (`words`, else `localWords`' own), naming the Threads that keep the most here. */
export function diskNoticeWords(freeBytes: number, biggest: readonly Pick<ThreadFootprint, "title" | "bytes" | "partial">[], words: ComputerWords = localComputerWords()): string {
  const named = biggest.slice(0, 3)
  return computerWords(`This Mac has ${gigabytes(freeBytes)} free.${named.length ? ` Largest Threads by estimated size: ${threadsWords(named)}.` : ""}`, words)
}
