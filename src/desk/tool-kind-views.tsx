import {
  BashBody,
  EditBody,
  FileTarget,
  SkillBody,
  SubagentBody,
  WaitBody,
  WriteBody,
} from "@/components/transcript/tool-views"
import { planFeedbackOf } from "@mako/sessions/harnesses"
import { registerToolKindView, type ToolCall } from "@/extend/slots"
import { callFacts, factsNote } from "@/lib/tools"

/**
 * Tool rows' views by the shared kind (`packages/sessions/src/tool-identity.ts`), so every harness's shell, edit and
 * agent draws the same row: the desk's (`installBuiltins`), and a shared Thread's page's, whose transcript is the
 * desk's own. The row's summary is the identity's target unless a view says otherwise. Returns how to take them back.
 */
export function installToolKindViews(): () => void {
  const disposers = [
    registerToolKindView("shell", { body: BashBody }),
    // A file row says how much it read or changed after the file, in the label face: ":120–180", "+12 −3".
    ...(["edit", "delete", "move"] as const).map((kind) =>
      registerToolKindView(kind, {
        summary: (call: ToolCall) => {
          const files = callFacts(call).files
          return files ? filesSummary(files, factsNote(call)) : fileSummary(call, factsNote(call))
        },
        body: EditBody,
        openPath: (call: ToolCall) => call.tool.path,
      })
    ),
    registerToolKindView("write", {
      summary: (call: ToolCall) => fileSummary(call, factsNote(call)),
      body: WriteBody,
      openPath: (call: ToolCall) => call.tool.path,
    }),
    registerToolKindView("read", {
      summary: (call: ToolCall) => fileSummary(call, factsNote(call)),
      openPath: (call: ToolCall) => call.tool.path,
    }),
    registerToolKindView("plan-exit", {
      summary: (call: ToolCall) => {
        const feedback = planFeedbackOf(call.result)
        return feedback ? `You asked for changes: ${feedback}` : call.tool.target
      },
    }),
    registerToolKindView("skill", { body: SkillBody }),
    ...(["shell-output", "wait"] as const).map((kind) => registerToolKindView(kind, { body: WaitBody })),
    ...(["agent", "agent-message", "agent-wait", "agents"] as const).map((kind) =>
      registerToolKindView(kind, { body: SubagentBody })
    ),
  ]
  return () => disposers.forEach((dispose) => dispose())
}

function fileSummary(call: ToolCall, note?: string) {
  const path = call.tool.target ?? call.tool.path
  return path ? <FileTarget path={path} note={note} /> : note ?? ""
}

/** A patch of several files: how many, then what it changed in all of them. */
function filesSummary(files: number, note?: string) {
  return <>{files} files{note ? <span className="text-label"> {note}</span> : null}</>
}
