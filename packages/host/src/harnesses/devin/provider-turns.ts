import { z } from "zod"
import { backgroundCommandTurn, subagentTurn } from "@mako/sessions"
import type { AcpProviderTurnObserver } from "../acp-source.js"

const SubagentMeta = z.lazy(() => z.object({
  "cognition.ai/subagent_started": z.object({ agentId: z.string(), title: z.string(), depth: z.number().optional(), isBackground: z.boolean().optional() }).optional(),
  "cognition.ai/subagent_completed": z.object({ agentId: z.string(), success: z.boolean(), summary: z.string().optional(), depth: z.number().optional() }).optional(),
}))

const ShellMeta = z.lazy(() => z.object({
  "cognition.ai/background": z.literal(true).optional(),
  "cognition.ai/backgroundCommand": z.string().optional(),
  terminal_exit: z.object({ exit_code: z.number().nullish(), signal: z.string().nullish() }).optional(),
}))

const AgentStoppedSchema = z.lazy(() => z.object({ sessionId: z.string(), cause: z.string() }))

/**
 * Verified 2026-09-27 against devin 3000.6.14: when a background subagent of
 * the session finishes with no turn running, Devin completes the subagent's
 * call with `cognition.ai/subagent_completed`, then runs a turn on its
 * `<subagent_completion_notification>` with no prompt pending and no user
 * chunk, and ends it with `_cognition.ai/agent_stopped`, cause `complete`.
 * A cancel ends a turn with cause `cancelled`. Stopping a subagent with
 * `session/cancel` completes its call unsuccessfully and starts no turn; the
 * `agent_stopped` that follows clears the announcement. `depth` counts from
 * the session, so only a depth-1 subagent reports to it. The completion's
 * `summary` is the subagent's report, the text saved history reads from its
 * completion notification; how long it ran is measured here, from the
 * start to the completion this host saw.
 *
 * Checked 2026-10-25 against devin 3000.11.205 (`harness:decode-pairs`): a
 * foreground subagent completes the same way, as its own call's result,
 * which its parent's turn waited on; saved history draws nothing for it, so
 * neither does this.
 */
export function devinProviderTurns(now: () => number = Date.now): AcpProviderTurnObserver {
  const titles = new Map<string, { title: string; at: number; background: boolean }>()
  /** Each shell moved to the background, by its call, with the command it runs. */
  const shells = new Map<string, string | undefined>()
  return {
    // Verified 2026-10-12 against devin 3000.10.23 (scripts/probe-provider-turn.mjs): a background subagent that
    // finished while its parent's turn ran was written into that turn, and the turn answered it. Devin 3000.11.205
    // holds the prompt's turn open until its background subagents report, so each report comes this way
    // (`harness:decode-pairs devin subagent-wake`).
    midTurn: "marker",
    updateCause({ sessionId, update }) {
      if (update.sessionUpdate !== "tool_call_update") return undefined
      // From 3000.18.13 a shell moved to the background by a steer that came while it ran ("Command interrupted.
      // Command running in background"), the one route recorded, wakes Devin when it exits: its call completes with
      // `terminal_exit`, and Devin runs a turn on "Background shell … exited with code 0" (`harness:decode-pairs devin
      // steered-shell`).
      const shell = ShellMeta.safeParse(update._meta ?? {}).data
      if (shell?.["cognition.ai/background"]) {
        shells.set(update.toolCallId, shell["cognition.ai/backgroundCommand"])
        if (shells.size > 256) shells.delete(shells.keys().next().value!)
      }
      if (shells.has(update.toolCallId) && (update.status === "completed" || update.status === "failed")) {
        const command = shells.get(update.toolCallId)
        shells.delete(update.toolCallId)
        const exit = shell?.terminal_exit
        return { sessionId, ...backgroundCommandTurn({
          ...command && { command }, ...exit && { exitCode: exit.exit_code ?? null, signal: exit.signal ?? null },
          ...update.status === "failed" && { failed: true },
        }) }
      }
      const parsed = SubagentMeta.safeParse(update._meta ?? {})
      if (!parsed.success) return undefined
      const started = parsed.data["cognition.ai/subagent_started"]
      if (started) titles.set(started.agentId, { title: started.title, at: now(), background: started.isBackground ?? true })
      const completed = parsed.data["cognition.ai/subagent_completed"]
      if (!completed) return undefined
      const begun = titles.get(completed.agentId)
      titles.delete(completed.agentId)
      if ((completed.depth ?? 1) > 1 || begun?.background === false) return undefined
      return {
        sessionId,
        ...subagentTurn({
          description: begun?.title,
          id: completed.agentId,
          state: completed.success ? "completed" : "failed",
          durationMs: begun ? now() - begun.at : undefined,
          result: completed.summary,
        }),
      }
    },
    ended(method, params) {
      if (method !== "_cognition.ai/agent_stopped") return undefined
      const parsed = AgentStoppedSchema.safeParse(params)
      if (!parsed.success) return undefined
      return { sessionId: parsed.data.sessionId, interrupted: parsed.data.cause === "cancelled" }
    },
  }
}
