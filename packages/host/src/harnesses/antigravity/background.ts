import { z } from "zod"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import type { AcpBackgroundObserver } from "../acp-source.js"
import type { NativeAgentObservation } from "../../contracts/native-agents.js"

/**
 * agy's work that outlives its turn, checked 2026-12-02 on agy 1.5.22 against a scripted Gemini endpoint in a scratch
 * home:
 *
 * - A `run_command` its model starts with `IsDaemon` runs on after the turn ends `end_turn`, its call `in_progress`.
 *   Stop's `session/cancel`, with no turn running, ended it at once, and agy reported the call `failed` ("Command was
 *   terminated by signal or canceled."); `session/close` ended it too. It leads a process group of its own under the
 *   session's worker, on a terminal of its own whose session it leads. When agy goes (a SIGKILL, or its stdin's end
 *   as its host is killed) that terminal closes: a command that doesn't ignore SIGHUP ends with it, one that does
 *   (`nohup`, a server that daemonizes) runs on under init, and a `session/load` after that replays the call `failed`.
 *   Mako ends it as agy exits, or the next host does where agy outlived its host or died with it, as for every harness (`ProviderGroups`).
 * - One without `IsDaemon` that goes on in the background holds its turn open until it ends, then wakes the model in
 *   that turn, so it is the turn's work: `session/cancel` during it answers the prompt `cancelled` and ends it.
 * - A `schedule` with a `CronExpression` and `IsDaemon` returns at once and the turn ends, its call `in_progress`; each
 *   time it fires agy runs its model on the `Prompt` by itself (at 55 s and 115 s for `* * * * *`), and the call
 *   completes with its last firing. Each firing is a turn of agy's own, which only its store says (`antigravityOwnTurns`). `session/cancel` with no turn running completed the call and it never fired;
 *   `session/close` ended it too. A timer (`DurationSeconds`) holds its turn open until it fires, and wakes the model in
 *   that turn; a cancel during it ends both.
 * - `run_workflow` holds its turn open until its script ends, then wakes the model in that turn. A cancel ends the
 *   turn and the script's `python3`, and leaves what the script started running under init in agy's own process group
 *   until agy exits: Mako's Stop ends it (`commandGroups`).
 */
const DaemonCall = z.lazy(() => z.object({
  name: z.literal("run_command"),
  rawInput: z.object({ CommandLine: z.string().optional(), toolSummary: z.string().optional(), IsDaemon: z.literal(true) }).loose(),
}).loose())
const StandingSchedule = z.lazy(() => z.object({
  name: z.literal("schedule"),
  rawInput: z.object({ CronExpression: z.string().min(1), Prompt: z.string().optional(), IsDaemon: z.literal(true) }).loose(),
}).loose())

type ToolCallUpdate = Extract<SessionNotification["update"], { sessionUpdate: "tool_call" | "tool_call_update" }>

interface Standing {
  title: string
  detail?: string
  work: "command" | "task"
  source: string
}

/** What a call starts that outlives its turn, if it starts any. */
function standing(update: ToolCallUpdate): Standing | undefined {
  const command = DaemonCall.safeParse(update).data
  if (command) {
    const line = command.rawInput.CommandLine
    return { title: command.rawInput.toolSummary || line || "Background command", ...line && { detail: line }, work: "command", source: "antigravity run_command IsDaemon" }
  }
  const schedule = StandingSchedule.safeParse(update).data
  if (schedule) {
    const prompt = schedule.rawInput.Prompt
    return { title: `Schedule ${schedule.rawInput.CronExpression}`, ...prompt && { detail: prompt }, work: "task", source: "antigravity schedule IsDaemon" }
  }
  return undefined
}

/** agy's daemon commands and standing schedules: the running count, and each as a roster entry. */
export function antigravityBackground(): AcpBackgroundObserver {
  const running = new Map<string, Standing>()
  return {
    sessionUpdate({ sessionId, update }) {
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return undefined
      const before = running.size
      const items: NativeAgentObservation[] = []
      const entry = (work: Standing, state: NativeAgentObservation["state"]): NativeAgentObservation => ({
        nativeId: update.toolCallId, title: work.title.slice(0, 512), work: work.work, ...work.detail && { detail: work.detail.slice(0, 8192) },
        background: true, stoppable: false, source: work.source, state,
      })
      const known = running.get(update.toolCallId)
      if (update.status === "completed" || update.status === "failed") {
        if (known) {
          running.delete(update.toolCallId)
          items.push(entry(known, update.status === "failed" ? { kind: "failed", error: known.work === "command" ? "The command was ended or failed" : "The schedule was ended or failed" } : { kind: "completed" }))
        }
      } else if (!known && update.status !== "pending") {
        const started = standing(update)
        if (started) {
          running.set(update.toolCallId, started)
          items.push(entry(started, { kind: "working" }))
        }
      }
      return running.size === before && !items.length ? undefined : { sessionId, running: running.size, items }
    },
    /** Stop's own `session/cancel` ends every daemon and standing schedule, with or without a running turn. */
    async stop() {},
  }
}
