import assert from "node:assert/strict"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { devinProviderTurns } from "@mako/host/harnesses/devin/provider-turns"

// Devin 3000.18.13 runs a turn of its own when a shell it moved to the background exits
// (`harness:decode-pairs devin steered-shell`): the shell's call completes with `terminal_exit`, and that
// announces the turn, named for the command. A foreground call's completion announces nothing.
const observer = devinProviderTurns()
const update = (toolCallId: string, fields: Record<string, unknown>): SessionNotification =>
  // SAFETY: the shape Devin sends, as the steered-shell pair records it.
  ({ sessionId: "s", update: { sessionUpdate: "tool_call_update", toolCallId, ...fields } }) as SessionNotification

assert.equal(observer.updateCause?.(update("call_1", { status: "in_progress", _meta: { "cognition.ai/inferenceToolName": "exec" } })), undefined)
assert.equal(observer.updateCause?.(update("call_1", {
  status: "in_progress",
  _meta: { "cognition.ai/background": true, "cognition.ai/backgroundShellId": "8c05d5", "cognition.ai/backgroundCommand": "sleep 3" },
})), undefined)
const woke = observer.updateCause?.(update("call_1", { status: "completed", _meta: { terminal_exit: { terminal_id: "8c05d5", exit_code: 0, signal: null } } }))
assert.equal(woke?.sessionId, "s")
assert.equal(woke?.reason, "Background command \"sleep 3\" completed (exit code 0)")
assert.deepEqual(woke?.cause, { kind: "command", outcome: "finished", name: "sleep 3", exitCode: 0 })
assert.equal(observer.updateCause?.(update("call_1", { status: "completed", _meta: { terminal_exit: { exit_code: 0 } } })), undefined,
  "a shell's exit announces one turn")

const failed = observer.updateCause?.(update("call_2", { status: "in_progress", _meta: { "cognition.ai/background": true, "cognition.ai/backgroundShellId": "a1" } }))
assert.equal(failed, undefined)
assert.equal(observer.updateCause?.(update("call_2", { status: "completed", _meta: { terminal_exit: { exit_code: 2 } } }))?.reason,
  "A background command failed (exit code 2)")

assert.equal(observer.updateCause?.(update("call_3", { status: "completed", _meta: { terminal_exit: { exit_code: 0 } } })), undefined,
  "a foreground call's exit announces nothing")

console.log("Devin shell wake: a background shell's exit announces one turn, named for its command; a foreground exit announces none")
