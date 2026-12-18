import type { ModelTraceAnswer, ModelTraceTarget, ModelTraceTurn } from "../contracts/model-trace.js"
import { loadModelTrace, type ModelTraceCapability } from "../harnesses/index.js"

/** What reading a turn's trace needs of the host: where a session is, and what its harness can read. */
export interface ModelTraceSources {
  /** A live conversation's harness and record. */
  live(id: string): { harness: string; nativePath?: string } | undefined
  /** A saved session's harness, by its record's path. */
  saved(path: string): { harness: string } | undefined
  capability(harness: string): ModelTraceCapability | undefined
  /** Hides every value this computer holds (`redactHeld`). */
  hide<T>(value: T): T
}

/**
 * What the model saw in one turn (`contracts/model-trace.ts`): the session's harness reads its own record, the turn
 * asked for is picked from it, and the result is hidden, scrubbed and cut before it leaves the host. A harness that
 * reads nothing, a session not on this computer and a turn not yet recorded each answer why, with what's unknowable.
 */
export async function readModelTrace(target: ModelTraceTarget, turn: ModelTraceTurn, sources: ModelTraceSources): Promise<ModelTraceAnswer> {
  const found = "live" in target ? sources.live(target.live) : withPath(sources.saved(target.path), target.path)
  if (!found) return { kind: "unavailable", reason: "This session isn't on this computer, so what its model saw can't be read here.", unknowable: [] }
  const capability = sources.capability(found.harness)
  if (!capability) return { kind: "unavailable", reason: "This session's harness isn't installed here.", unknowable: [] }
  if (capability.kind !== "recorded") return { kind: "unavailable", reason: capability.reason, unknowable: [...capability.unknowable] }
  const path = found.nativePath
  if (!path) return { kind: "unavailable", reason: "The harness hasn't written this session's record yet.", unknowable: [...capability.unknowable] }
  // A record can disappear while the transcript stays open. Never send a reader's raw error to the desk.
  const recorded = await Promise.resolve().then(() => capability.read(path)).catch(() => undefined)
  if (!recorded) return { kind: "unavailable", reason: "Mako couldn't read this session's record on this computer.", unknowable: [...capability.unknowable] }
  const { finishTrace, pickTurn } = await loadModelTrace()
  const picked = pickTurn(recorded.turns, turn)
  const unknowable = [...capability.unknowable, ...recorded.unknowable ?? []]
  if (!picked) return { kind: "unavailable", reason: "This turn isn't in the harness's record yet, or the record no longer holds it.", unknowable }
  return { kind: "trace", trace: finishTrace({ harness: found.harness, source: recorded.source, ...picked.trace, unknowable }, sources.hide) }
}

function withPath(found: { harness: string } | undefined, nativePath: string): { harness: string; nativePath: string } | undefined {
  return found && { harness: found.harness, nativePath }
}
