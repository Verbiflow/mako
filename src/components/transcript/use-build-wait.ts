import { useContext } from "react"
import type { BuildWait } from "@mako/host/contracts/build-gate"
import type { ToolCall } from "@/extend/slots"
import { useBuildWaits } from "@/state/build-waits"
import { TurnRunningContext, useTranscriptSource } from "./source-context"

/**
 * The build a running command waits to start while the machine has no room for it beside the builds already running
 * (`build-wait`); nothing for any other call, or once it runs. A conversation waits for one build at a time.
 */
export function useBuildWait(call: ToolCall): BuildWait | undefined {
  const { liveId } = useTranscriptSource()
  const turnRunning = useContext(TurnRunningContext)
  const ours = Boolean(liveId) && call.pending && turnRunning && call.tool.kind === "shell"
  return useBuildWaits((state) => (ours && liveId ? state.waiting[liveId] : undefined))
}
