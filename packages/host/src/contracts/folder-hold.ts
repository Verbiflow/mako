import { z } from "zod"
import type { LiveRequest } from "./live-conversations.js"

/**
 * Why the folder a conversation runs in was gone when a start looked for it, as the host read it then: what brings it
 * back, so the hold above the composer offers that one thing.
 *
 * - `volume`: it's on a disk that isn't mounted (an external drive, a network share). It comes back with the disk,
 *   and the hold lets go by itself then.
 * - `worktree`: the Thread's own worktree, which Mako makes again by itself before a start whenever Git still has its
 *   commit (`ThreadWorktreeService.remakeGone`). This one it couldn't, for `why`; Remake worktree tries again.
 * - `moved`: moved, renamed or deleted, with nothing of Mako's to make it from. The person chooses where it is now.
 *   `project` is the project folder a worktree was made from, when that's what moved: choosing its new place makes the
 *   worktree again from there.
 *
 * Kept free of host imports so the renderer reads the same hold.
 */
export type FolderGone =
  | { kind: "volume"; volume: string }
  | { kind: "worktree"; why: string; branch?: string }
  | { kind: "moved"; project?: string }

/** A message waiting for its conversation's folder to be there again (`LiveRequest.folder`). */
export interface FolderHold {
  /** The folder the conversation runs in, as its session names it. */
  path: string
  gone: FolderGone
  /** When the start found it gone (epoch ms). */
  at: number
}

export const FolderHoldSchema = z.lazy(() => z.object({
  path: z.string().max(4096),
  gone: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("volume"), volume: z.string().max(4096) }),
    z.object({ kind: z.literal("worktree"), why: z.string().max(4000), branch: z.string().max(1024).optional() }),
    z.object({ kind: z.literal("moved"), project: z.string().max(4096).optional() }),
  ]),
  at: z.number(),
}))

/**
 * The queue once a start found the folder gone: every message waiting to go waits for it instead, held in its place,
 * and the one the start was for keeps the words the person typed. Nothing was sent, so nothing is lost or repeated.
 */
export function holdForFolder(requests: readonly LiveRequest[], hold: FolderHold): LiveRequest[] {
  return requests.map((request) => (request.status === "queued" ? { ...request, status: "held", folder: hold, retry: undefined } : request))
}

/** The queue once the folder is there again: what waited for it queues again, in order. */
export function releaseFolder(requests: readonly LiveRequest[]): LiveRequest[] {
  if (!requests.some((request) => request.folder)) return [...requests]
  return requests.map((request) => {
    if (!request.folder) return request
    const rest = { ...request }
    delete rest.folder
    return request.status === "held" && !request.editing && request.pause !== "stop" ? { ...rest, status: "queued" } : rest
  })
}

/** What waits on a missing folder in this conversation: the hold, and how many messages wait for it. */
export function folderPause(requests: readonly Pick<LiveRequest, "status" | "folder">[]): { hold: FolderHold; waiting: number } | undefined {
  let hold: FolderHold | undefined
  let waiting = 0
  for (const request of requests) {
    if (!request.folder || request.status !== "held") continue
    hold ??= request.folder
    waiting += 1
  }
  return hold && { hold, waiting }
}

/** Whether a launch's outcome left queued messages waiting for their folder rather than failed. */
export function folderHeld(before: readonly LiveRequest[], after: readonly LiveRequest[]): boolean {
  const queued = new Set(before.filter((request) => request.status === "queued").map((request) => request.id))
  return after.some((request) => queued.has(request.id) && request.status === "held" && request.folder !== undefined)
}

/** The folder's last name, as a person reads it: "billing-api" of "/Users/you/Code/billing-api". */
export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

/** The hold's one line: what's gone, then what brings it back. */
export interface FolderHoldWords {
  title: string
  detail: string
}

/** The hold's one line, said where it shows: above the composer, in the queue, on the phone's dock. */
export function folderHoldWords(hold: FolderHold): FolderHoldWords {
  const gone = hold.gone
  switch (gone.kind) {
    case "volume":
      return { title: `${folderName(gone.volume)} isn't connected`, detail: `This Thread's folder is on it. Connect it and Mako sends what waits.` }
    case "worktree":
      return { title: "Mako couldn't remake this Thread's worktree", detail: gone.why }
    case "moved":
      return gone.project
        ? { title: `${folderName(gone.project)} moved`, detail: `This Thread's worktree was made from ${gone.project}, which isn't there now. Choose where the project is, and Mako makes the worktree again from it.` }
        : { title: `${folderName(hold.path)} is gone`, detail: `${hold.path} was moved, renamed or deleted. Choose where it is now, and Mako sends what waits there.` }
  }
}
