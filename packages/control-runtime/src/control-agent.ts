import { controlFaultData, controlRecovery, type ControlFaultData, type ControlRecovery } from "@mako/control/control"
import {
  ControlProgramError,
  PROGRAM_TIME_LIMIT_MS,
  programErrorText,
  type ControlCellReport,
  type ControlEffect,
  type ControlProgramOutput,
  type ControlSteps,
} from "@mako/control/program"
import type { JsonObject, JsonValue } from "./json.js"
import type { ControlSession } from "./control-session.js"
import type { SessionOperation } from "./control-session-protocol.js"

export type ControlAgentOperation = Extract<
  SessionOperation,
  { method: "js" | "js-reset" }
>
export type ControlAgentRequest = (
  operation: ControlAgentOperation,
  signal: AbortSignal,
  /** A js call's steps so far, as its calls start and settle (`ControlProgramExecution.steps`). */
  steps?: (steps: ControlSteps) => void
) => Promise<JsonValue>

/**
 * The `_meta` key of a js result's report, for programs that grade or audit
 * a task. Agent clients keep `_meta` from the model, so the report costs no
 * tokens; `structuredContent` would replace or repeat the printed text.
 */
export const JS_REPORT_META = "dev.mako/js"

/**
 * The `_meta` key under which a result states the media files it made,
 * `{ via: "produced", files: [{ path }] }`. Mako's transcript reads it
 * (`MEDIA_META` in `@mako/sessions/turn-media`, which this must equal) and
 * shows the files to the person, so a recording or a saved screenshot is a
 * fact of the turn rather than a path in printed text.
 */
export const MEDIA_META = "dev.mako/media"

export type JsReport =
  | ({ status: "completed" } & ControlCellReport)
  | {
      status: "failed"
      /** `code` and `outcome` are absent for a plain script error. */
      error: {
        message: string
        code?: string
        outcome?: ControlFaultData["outcome"]
        recovery?: ControlRecovery
      }
      effects: ControlEffect[]
    }

type FailedReport = Extract<JsReport, { status: "failed" }>

function reportMeta(report: JsReport): JsonObject {
  const files = report.status === "completed" ? report.files : undefined
  return {
    [JS_REPORT_META]: report,
    ...files?.length && { [MEDIA_META]: { via: "produced", files: files.map((path) => ({ path })) } },
  }
}

const nextAction = {
  observe: "Check the exact target before acting again.",
  screenshot: "Take a fresh screenshot.",
  "correct-request": "Correct the request.",
  "ask-user": "Ask the person before proceeding.",
  "use-different-tool": "Use a different tool.",
} satisfies Record<Exclude<ControlRecovery["next"], "stop">, string>

/** Keep this ahead of user output and arbitrary error text on both transports. */
export function effectCounts(effects: readonly ControlEffect[]): string {
  const unknown = effects.reduce((count, effect) => count + Number(effect.outcome === "unknown"), 0)
  return `${effects.length - unknown} completed, ${unknown} unknown`
}

/** Only typed facts and counts belong here. Messages, call arguments and even fault codes can be arbitrary text. */
function failureNotice({ error, effects }: FailedReport): string {
  const { outcome, recovery } = error
  const lines = ["Cell failed."]
  if (recovery) {
    if (outcome === "rejected") lines.push("The call was rejected.")
    if (outcome === "unknown") lines.push("Call outcome unknown.")
    lines.push({
      "not-sent": "The failing step was not sent.",
      sent: "The failing step was sent.",
      unknown: "Dispatch unknown.",
    }[recovery.dispatch])
  }
  if (effects.length) lines.push(`Cell effects: ${effectCounts(effects)}.`)
  if (recovery?.next === "stop") return lines.join(" ") + " Stop here. Do not rerun the cell."
  // Dispatch describes the failing step alone. Earlier steps can have run even without an effect recorder.
  lines.push("Do not rerun the cell.")
  if (effects.some(effect => effect.outcome === "unknown") || outcome === "unknown" || recovery?.dispatch === "unknown")
    lines.push("Do not repeat uncertain actions.")
  const next = recovery?.next ?? "observe"
  if (effects.length && next !== "observe" && next !== "screenshot") lines.push("Check the exact target.")
  lines.push(nextAction[next])
  return lines.join(" ")
}

/** The session and the MCP transport can both throw. Decode the cause before formatting either reply. */
export function failedJsAnswer(cause: unknown) {
  const cell = cause instanceof ControlProgramError ? cause : undefined
  const error = cell?.cause ?? cause
  const fault = controlFaultData(error)
  const report: FailedReport = {
    status: "failed",
    error: {
      message: error instanceof Error ? error.message : String(error),
      ...(fault && { ...fault, recovery: controlRecovery(fault) }),
    },
    effects: cell ? [...cell.effects] : [],
  }
  const output = cell?.output ?? []
  const detail = programErrorText(cause)
  const content = joinText([...output, { type: "text", text: detail }])
  // Retention cuts each text independently. Keep the original blocks and their file digests intact.
  // A short standalone error already fits in the preview. Clients may concatenate blocks without a separator.
  if (output.length || detail.length > 512)
    content.unshift({ type: "text", text: failureNotice(report) + "\n" })
  return { isError: true, content, _meta: reportMeta(report) }
}

/** The same typed bridge serves embedded MCP and worker/socket hosts. */
export function controlAgent(
  session: Pick<ControlSession, "execute" | "resetProgram">
): ControlAgentRequest {
  return async (operation, signal, steps): Promise<JsonValue> => {
    if (operation.method === "js-reset") {
      await session.resetProgram(signal)
      return {
        content: [
          {
            type: "text",
            text: "Program bindings and shared CLI state cleared. Targets and recordings remain owned by this task. The next js call includes documentation; observe before further input.",
          },
        ],
      }
    }
    let report: ControlCellReport = { effects: [] }
    try {
      const content = await session.execute(
        { source: operation.code },
        signal,
        {
          yield: false,
          mode: "repl",
          timeoutMs: Math.min(operation.timeout_ms ?? operation.timeoutMs ?? 30_000, PROGRAM_TIME_LIMIT_MS),
          report: (cell) => {
            report = cell
          },
          ...steps && { steps },
        }
      )
      return {
        content: content.length
          ? joinText(content)
          : [{ type: "text", text: "Completed; no value emitted." }],
        _meta: reportMeta({ status: "completed", ...report }),
      }
    } catch (error) {
      return failedJsAnswer(error)
    }
  }
}

/**
 * MCP clients join a result's text blocks differently, some with nothing
 * between them, so printed lines leave as one block. Images stay separate.
 */
function joinText(
  blocks: readonly ControlProgramOutput[]
): ControlProgramOutput[] {
  const joined: ControlProgramOutput[] = []
  for (const block of blocks) {
    const previous = joined.at(-1)
    if (block.type === "text" && previous?.type === "text")
      joined[joined.length - 1] = {
        type: "text",
        text: `${previous.text}\n${block.text}`,
      }
    else joined.push(block)
  }
  return joined
}
