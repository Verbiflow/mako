import { getMako, hasBridge } from "@/lib/bridge"
import type { ChatMessage } from "@/lib/types"
import { errorMessage } from "@mako/host/contracts/error-message"
import type { ModelTraceAnswer, ModelTraceTurn } from "@mako/host/contracts/model-trace"

/** Where a transcript comes from, as `TranscriptSource` names it. */
export interface TraceSource {
  liveId?: string
  threadPath?: string
}

/** The turn its prompt opened, by every id the window holds for it, its time and its first words. */
export function traceTurn(prompt: ChatMessage): ModelTraceTurn {
  const ids = [prompt.requestId, prompt.id, ...prompt.origin?.entries.map((entry) => entry.id) ?? [], prompt.anchor?.id]
    .filter((id): id is string => Boolean(id))
  const words = prompt.blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n").slice(0, 400)
  return { ids: [...new Set(ids)].slice(0, 8), ...prompt.timestamp !== undefined && { at: prompt.timestamp }, ...words && { words } }
}

/**
 * What the model saw in the turn `prompt` opened, read by the host that runs the session from its harness's record. A
 * window with no host to ask, a transcript with no session behind it, or a read that failed, gets why.
 */
export async function readModelTrace(source: TraceSource, prompt: ChatMessage): Promise<ModelTraceAnswer> {
  const target = source.liveId ? { live: source.liveId } : source.threadPath ? { path: source.threadPath } : undefined
  if (!hasBridge() || !target) return { kind: "unavailable", reason: "This transcript has no session on this computer to read.", unknowable: [] }
  return getMako().modelTrace(target, traceTurn(prompt)).catch((error: Error): ModelTraceAnswer => ({ kind: "unavailable", reason: errorMessage({ error }), unknowable: [] }))
}
