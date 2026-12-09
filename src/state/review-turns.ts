import { countedChanges } from "@mako/host/contracts/turn-changes"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { fileRoot, recordedTurnChanges, type Unsure } from "@/lib/turn-changes"
import { turnWords } from "@/state/prompt-delivery"
import type { TurnScope } from "@/state/review-scope"

/**
 * Changes, turn by turn: which of a conversation's turns changed files in a repository, "Turn 3 of 7" among them,
 * and the turn a step lands on. Apart from the Review stream (`review-stream.tsx`), so `test-review-turns.ts` checks
 * the numbering and the steps without a window.
 */

/** A turn the scope menu offers: its scope, its place among the turns that changed files here, and what it changed. */
export interface TurnChoice {
  scope: TurnScope
  /** Its place among the turns that changed files here, oldest first: "Turn 3 of 7". */
  number: number
  /** Files, and net lines, the turn's record counts as its own in this repository; null for a turn read from its checkpoints. */
  files: number | null
  added: number
  removed: number
  /** Files not sure whose, counted apart. */
  unsure: Unsure
}

/**
 * Every finished turn of conversation `key` that changed files in `workspace`, newest first: those whose record names
 * a file here, and those from before the record whose checkpoints either side saved it. Kept as one string, so a
 * selector returning it is stable; `turnChoices` reads it back.
 */
export function changedTurnRows(key: string, requests: readonly LiveRequest[], workspace: string): string {
  const rows: string[] = []
  requests.forEach((request) => {
    const counted = countedChanges(request.changes)
    const before = request.snapshots?.before
    const words = turnWords(requests, request)
    if (counted) {
      if (!counted.files.some((file) => fileRoot(file) === workspace)) return
      // The turn's own, as its line and its header count them; files not sure whose apart.
      const here = recordedTurnChanges(request.changes, workspace)
      if (!here) return
      rows.push([key, request.id, rows.length + 1, here.files, here.insertions ?? 0, here.deletions ?? 0, here.unsure.lines, here.unsure.files, words].join("\t"))
    } else if (before?.kind === "ready" && request.snapshots?.after?.kind === "ready" && before.snapshot.scope === workspace) {
      rows.push([key, request.id, rows.length + 1, -1, 0, 0, 0, 0, words].join("\t"))
    }
  })
  return rows.reverse().join("\n")
}

/** The turns `changedTurnRows` kept, newest first. */
export function turnChoices(rows: string): TurnChoice[] {
  return (rows ? rows.split("\n") : []).map((row): TurnChoice => {
    const [conversation = "", requestId = "", number = "0", files = "-1", added = "0", removed = "0", unsureLines = "0", unsureFiles = "0", ...prompt] = row.split("\t")
    return { scope: { kind: "turn", conversation, requestId, prompt: prompt.join("\t") }, number: Number(number), files: Number(files) < 0 ? null : Number(files), added: Number(added), removed: Number(removed), unsure: { lines: Number(unsureLines), files: Number(unsureFiles) } }
  })
}

/**
 * The turn a step lands on from `turns[at]` (newest first, so the earlier turn is the next one down the list), or
 * undefined at either end. From another scope (`at` -1), Earlier is the last turn and Later goes nowhere.
 */
export function steppedTurn<T>(turns: readonly T[], at: number, by: 1 | -1): T | undefined {
  return at === -1 ? (by === -1 ? turns[0] : undefined) : turns[at - by]
}

/** "Turn 3 of 7", and whether Earlier and Later have a turn to go to. */
export interface TurnStepping {
  words: string
  earlier: boolean
  later: boolean
}

export function turnStepping(number: number, count: number): TurnStepping {
  return { words: `Turn ${number} of ${count}`, earlier: number > 1, later: number < count }
}
