import { MACHINE_WORKSPACE_CALLS } from "../contracts/gateway-allowed.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import { repositoryKey } from "../contracts/project-pulls.js"
import { z } from "zod"
import { localWords } from "@mako/protocol/computer-words"

/**
 * A conversation's folder that lives on another host, a cloud machine's clone: a window looking at that conversation
 * reads its files and its Git there, through the conversation's own route, never a copy on this Mac. Every cloud Thread
 * of one repository has the same path on its machine, so the folder is known by its conversation, not by its path.
 */
export type ElsewhereFolder = {
  /** The conversation whose folder it is. */
  conversation: string
  /** Where it is, in words: `a cloud machine`. */
  where: string
  /** A stream update cannot restore access. Skip automatic status reads until the owner confirms it. */
  gitRefused?(): boolean
  /** Activity after a status started needs a fresh read once it finishes. */
  gitPending?(): Promise<{ value: EncodedValue }> | undefined
  /**
   * A host call answered in that folder by the host that has it when the call is made, with its answer as that host
   * encoded it; `here` once the folder is this Mac's again (its Thread came back), for this host to answer.
   */
  call(channel: string, args: readonly unknown[], how?: { passive?: boolean }): Promise<{ value: EncodedValue } | "here">
}

/** What a window reads and changes in its folder, answered by the host that has it. */
const ELSEWHERE_CALLS: ReadonlySet<string> = new Set([
  ...MACHINE_WORKSPACE_CALLS,
  // Its pull requests, from its machine's own GitHub access. A commit message is drafted here, by this Mac's model, from
  // what the machine reads of its changes (`GitDrafting.commitMessageFrom`).
  "mako:github-status",
  "mako:pull-request",
  "mako:pull-requests",
  "mako:pull-request-search",
  "mako:pull-branches",
  "mako:create-pull",
  "mako:merge-pull",
  "mako:rerun-checks",
])

/** A folder's app, run where the folder is: each names the folder as its first argument. */
const ELSEWHERE_APP_CALLS: ReadonlySet<string> = new Set([
  "mako:thread-app",
  "mako:thread-app-start",
  "mako:thread-app-stop",
  "mako:thread-app-restart",
  "mako:thread-app-check",
  "mako:thread-app-output",
  "mako:thread-app-probe",
  "mako:thread-app-make-room",
  "mako:thread-app-take-turn",
  // The recipe's refresh in its checkout, as the machine's controls read it and run it again.
  "mako:checkout-refresh",
  "mako:checkout-refresh-log",
  "mako:checkout-refresh-run",
])

/** Whether a window whose folder is `folder`, elsewhere, has this call answered there. */
export function answeredElsewhere(channel: string, args: readonly unknown[], folder: string): boolean {
  return ELSEWHERE_CALLS.has(channel) || namesFolder(channel, args, folder)
}

/** Whether this call answered elsewhere names the window's `folder`, which its machine may have at another path. */
export function namesFolder(channel: string, args: readonly unknown[], folder: string): boolean {
  return appCall(channel, args, folder) || boardOf(channel, args, folder)
}

/** A call to `folder`'s app or its checkout's refresh, which names the folder first. */
function appCall(channel: string, args: readonly unknown[], folder: string): boolean {
  return ELSEWHERE_APP_CALLS.has(channel) && args[0] === folder
}

/**
 * `args` of a call answered elsewhere (`answeredElsewhere`) with the window's `folder` named as the machine has it,
 * `there`: a Thread moved from Windows has its checkout at another path on its machine, which knows nothing of `C:\`.
 */
export function argsThere(channel: string, args: readonly unknown[], folder: string, there: string): readonly unknown[] {
  if (there === folder) return args
  if (appCall(channel, args, folder)) return [there, ...args.slice(1)]
  if (boardOf(channel, args, folder)) {
    const [request, ...rest] = BoardArgsSchema.parse(args)
    return [{ ...request, folders: [there] }, ...rest]
  }
  return args
}

/** The Pull requests tab's board of that folder alone, which its machine reads from its clone's repository. */
function boardOf(channel: string, args: readonly unknown[], folder: string): boolean {
  if (channel !== "mako:project-board") return false
  const request = BoardArgsSchema.safeParse(args)
  return request.success && request.data[0].folders.length === 1 && request.data[0].folders[0] === folder
}

/** A board's request, as `mako:project-board`'s schema took it: the folders it reads. */
const BoardArgsSchema = z.lazy(() => z.tuple([z.looseObject({ folders: z.array(z.string()) })]))
/** A board as its machine answered it: its repositories, by key (`repositoryKey`). */
const BoardAnswerSchema = z.lazy(() => z.looseObject({ repositories: z.record(z.string(), z.unknown()) }))
/** One pull request opened from a board, as `mako:board-pull`'s schema took it. */
const BoardPullArgsSchema = z.lazy(() => z.tuple([z.looseObject({ repository: z.string() })]))

/**
 * The repositories each cloud folder's board named, as its machine answered it, so a pull request opened from that
 * board is read on the machine too, with its GitHub access, and one of any other repository stays this Mac's.
 */
export class ElsewhereBoards {
  readonly #repositories = new Map<string, ReadonlySet<string>>()

  /** `folder`'s board, answered by its machine (`mako:project-board`). */
  heard(folder: string, value: EncodedValue): void {
    const board = BoardAnswerSchema.safeParse(decodeRuntimeValue(value))
    if (board.success) this.#repositories.set(folder, new Set(Object.keys(board.data.repositories)))
  }

  /** Whether `mako:board-pull`'s (or `mako:board-issue`'s) `args` open a row of a repository `folder`'s board named. */
  opens(args: readonly unknown[], folder: string): boolean {
    const request = BoardPullArgsSchema.safeParse(args)
    return request.success && Boolean(this.#repositories.get(folder)?.has(repositoryKey(request.data[0].repository)))
  }
}

/**
 * Why a folder elsewhere doesn't open in an editor or Finder here: this Mac keeps no copy of it (a Thread started in
 * the cloud, or another device's). A Thread moved from here has its worktree here, following each cloud turn, and that
 * opens. The window says it beside Bring back to edit.
 */
export function openElsewhereWords(where: string): string {
  return localWords(`Its folder is on ${where}, and this Mac has no copy of it to open.`)
}
