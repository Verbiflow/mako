import { z } from "zod"
import type { AcpBackgroundObserver } from "../acp-source.js"
import type { NativeAgentObservation } from "../../contracts/native-agents.js"

/**
 * agy's commands that outlive their turn, checked 2026-12-02 on agy 1.5.22 against a scripted Gemini endpoint in a
 * scratch home (`run_command` with `WaitMsBeforeAsync: 500`):
 *
 * - One its model starts with `IsDaemon` runs on after the turn ends `end_turn`, its call `in_progress`. Stop's
 *   `session/cancel`, with no turn running, ended it at once, and agy reported the call `failed` ("Command was
 *   terminated by signal or canceled."); `session/close` ended it too. agy's process exiting on its stdin closing
 *   left it running, and a `session/load` after that replays the call `failed`.
 * - One without `IsDaemon` that goes on in the background holds its turn open until it ends, then wakes the model in
 *   that turn, so it is the turn's work: `session/cancel` during it answers the prompt `cancelled` and ends it.
 */
const DaemonCall = z.object({
  name: z.literal("run_command"),
  rawInput: z.object({ CommandLine: z.string().optional(), toolSummary: z.string().optional(), IsDaemon: z.literal(true) }).loose(),
}).loose()

/** agy's daemon commands: the running count, and each as a roster entry. */
export function antigravityBackground(): AcpBackgroundObserver {
  const daemons = new Map<string, { title: string; command?: string }>()
  return {
    sessionUpdate({ sessionId, update }) {
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return undefined
      const before = daemons.size
      const items: NativeAgentObservation[] = []
      const entry = (call: { title: string; command?: string }, state: NativeAgentObservation["state"]): NativeAgentObservation => ({
        nativeId: update.toolCallId, title: call.title.slice(0, 512), work: "command", ...call.command && { detail: call.command.slice(0, 8192) },
        background: true, stoppable: false, source: "antigravity run_command IsDaemon", state,
      })
      const known = daemons.get(update.toolCallId)
      if (update.status === "completed" || update.status === "failed") {
        if (known) {
          daemons.delete(update.toolCallId)
          items.push(entry(known, update.status === "failed" ? { kind: "failed", error: "The command was ended or failed" } : { kind: "completed" }))
        }
      } else if (!known && update.status !== "pending") {
        const call = DaemonCall.safeParse(update).data
        if (call) {
          const started = { title: call.rawInput.toolSummary || call.rawInput.CommandLine || "Background command", ...call.rawInput.CommandLine && { command: call.rawInput.CommandLine } }
          daemons.set(update.toolCallId, started)
          items.push(entry(started, { kind: "working" }))
        }
      }
      return daemons.size === before && !items.length ? undefined : { sessionId, running: daemons.size, items }
    },
    /** Stop's own `session/cancel` ends every daemon, with or without a running turn, and agy reports each call `failed`. */
    async stop() {},
  }
}
