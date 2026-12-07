import type { CompactionRecovery, ContextTransfer } from "./conversation-control.js"

/**
 * What a compaction's recovery and a switch say, apart from `conversation-control.ts`'s schemas: the desk reads these
 * (`operation-recovery.ts`, the live action notice) and parses none of what they come from, so its start loads none of
 * those schemas.
 */

export function compactionRecovering(recovery: CompactionRecovery | undefined): recovery is CompactionRecovery & { state: Extract<CompactionRecovery["state"], { kind: "retry" | "reconcile" | "replace" }> } {
  return recovery?.state.kind === "retry" || recovery?.state.kind === "reconcile" || recovery?.state.kind === "replace"
}

/** Recovery also owns the backlog between a committed replacement and native delivery. */
export function compactionPending(recovery: CompactionRecovery | undefined): boolean {
  return compactionRecovering(recovery) || recovery?.state.kind === "completed" && Boolean(recovery.state.waiting?.length)
}

/** A switch with no message of its own: the Thread moves, and what next goes there carries its history. */
export function quietSwitch(transfer: Pick<ContextTransfer, "input">): boolean {
  return !transfer.input.text.trim() && !transfer.input.attachments.length
}
