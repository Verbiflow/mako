import type { Git } from "@mako/git"
import { LogFold } from "./log-fold.js"
import { MISSING_FILE, type FileContents } from "../contracts/git-workspace-search.js"
import { PEER_COPY_REFUSED, PEER_FILES_DENIED, peerReadRefusal, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import type { FailureBoundary } from "./error-message.js"
import { hostLog, hostLogKept } from "./host-log.js"

type Operation = "project-sync" | "peer-workspace" | "peer-git" | "peer-files" | "file-open" | "worktree-snapshot" | "worktree-copy"
type Stage = "source" | "prepare" | "mapping" | "checkout" | "owner" | "verification" | "permission" | "placement" |
  "capture" | "inventory" | "fetch" | "install" | "reuse" | "queue" | "open" | "read" | "transcript" | "workspace" | "saved" | "base"
type Outcome = "ok" | "skipped" | "deferred" | "failed" | "refused"
export type WorkspaceReason = "stale-placement" | "opt-out" | "ineligible-journal" | "unsupported-checkout" | "missing-permission" |
  "shared-place" | "owner-offline" | "unconfirmed" | "busy" | "unavailable" | "withheld" | "missing" | "incomplete" |
  "changed" | "unchanged" | "budget" | "disk" | "pinned" | "unverified" | "publication" | "foreground" | "connection" |
  "signer" | "offline" | "request" | "listing" | "checkout" | "directory" | "session-folder" | "worktree-placement" |
  "worktree-registration" | "registered-root" | "repository-boundary" | "selection" | "selected-root" | "target" | "evidence"

interface Counts {
  started?: number
  repositories?: number
  files?: number
  withheld?: number
  blobs?: number
  reused?: number
  attempt?: number
  ineligible?: number
  duplicates?: number
  overLimit?: number
  complete?: boolean
}

// Stateless readers share the host's Git lifetime. A queue or method table owns its own log.
const logs = new WeakMap<Git, WorkspaceLog>()

export function workspaceLog(git: Git) {
  let log = logs.get(git)
  if (!log) {
    log = new WorkspaceLog()
    logs.set(git, log)
  }
  return log
}

export class WorkspaceLog {
  readonly #fold = new LogFold()

  // Only fixed codes participate in the key. Neither file names nor callers split a burst.
  note(op: Operation, stage: Stage, outcome: Outcome, reason?: WorkspaceReason, counts: Counts = {}): undefined {
    if (!hostLogKept()) return
    const said = this.#fold.say([op, stage, outcome, reason].join("/"))
    if (!said) return
    const { started, ...details } = counts
    const scope = op === "project-sync" || op === "worktree-copy" || op === "file-open" ? op : "peer-workspace"
    hostLog(scope, "workspace decision", {
      op, stage, outcome, reason, ...details,
      elapsedMs: started === undefined ? undefined : Math.round(performance.now() - started),
      suppressed: said.repeats || undefined,
    })
  }

  async file(stage: "workspace" | "transcript", read: () => Promise<FileContents>) {
    const started = performance.now()
    try {
      const file = await read()
      const reason = file.withheld === MISSING_FILE ? "missing" : file.withheld ? "withheld" : undefined
      this.note("file-open", stage, reason ? "refused" : "ok", reason, { started })
      return file
    } catch (error) {
      this.note("file-open", stage, "failed", workspaceFailure({ error }), { started })
      throw error
    }
  }
}

// The peer still receives the original refusal. The diagnostic code is local.
export class WorkspaceRefusal extends Error {
  readonly #reason: WorkspaceReason

  constructor(message: string, reason: WorkspaceReason, cause?: unknown) {
    super(message, { cause })
    this.#reason = reason
  }

  get reason() { return this.#reason }
}

export function workspaceFailure({ error }: FailureBoundary, fallback: WorkspaceReason = "unavailable"): WorkspaceReason {
  if (error instanceof WorkspaceRefusal) return error.reason
  if (error instanceof RuntimeDisconnectedError) return error.unconfirmed ? "unconfirmed" : "owner-offline"
  if (error instanceof Error) {
    if (error.message === PEER_FILES_DENIED) return "missing-permission"
    // The owner's log says which placement rule refused it; this device knows only that one did.
    if (error.message.endsWith(PEER_COPY_REFUSED)) return "unsupported-checkout"
    const refusal = peerReadRefusal(error.message)
    if (refusal) return refusal === "sharing" ? "ineligible-journal" : "stale-placement"
  }
  return fallback
}
