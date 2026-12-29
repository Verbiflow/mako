import { createHash } from "node:crypto"
import { IntegrationProjectionSchema, type IntegrationProjection } from "../contracts/integration-queue.js"
import type { IntegrationQueue } from "./integration-queue.js"

interface Evidence {
  id: string
  source: string
  revision: string
  summary: string
}

/** The host binds an enrolled destination and project to the authenticated Thread. */
interface Scope {
  projectId: string
  destination: string
  threadId: string
}

interface Snapshot {
  projectId: string
  threads: { threadId: string }[]
  version: number
  evidence: Evidence[]
}

interface Coordination {
  read(threadId: string): Promise<Snapshot>
  change(threadId: string, row: Evidence & { kind: "evidence"; expectedVersion: number }): Promise<Snapshot>
}

function membership(current: Snapshot, scope: Scope) {
  if (current.projectId !== scope.projectId || !current.threads.some(row => row.threadId === scope.threadId)) {
    throw new Error("Read the queue from a Thread in its project.")
  }
  return current
}

async function projection(queue: IntegrationQueue, destination: string): Promise<IntegrationProjection> {
  const { revision, changes, attempts, turn } = await queue.read()
  return IntegrationProjectionSchema.parse({ destination, revision, changes, attempts, active: turn })
}

/** ProjectCoordinationStore checks Thread membership and parses this result with ProjectQueueSchema.
 * Calling the store from inside its own queue reader would re-enter the same read. */
export function integrationReader(queue: IntegrationQueue, binding: { owner: string; projectId: string; destination: string }) {
  const { owner, projectId, destination } = binding
  return async (request: { owner: string | undefined; projectId: string }) => {
    if (!owner || owner !== request.owner || projectId !== request.projectId) return undefined
    return projection(queue, destination)
  }
}

/** A read-only projection. No owner token or write capability crosses this boundary. */
export async function integrationProjection(queue: IntegrationQueue, project: Coordination, scope: Scope): Promise<IntegrationProjection> {
  membership(await project.read(scope.threadId), scope)
  return projection(queue, scope.destination)
}

/** Record immutable test results separately from publication. A stale version ends this pass. */
export async function integrationEvidence(queue: IntegrationQueue, project: Coordination, scope: Scope) {
  let current = membership(await project.read(scope.threadId), scope)
  const { attempts } = await queue.read()
  for (const attempt of attempts) {
    if (!attempt.candidate) continue
    for (const change of attempt.ids) {
      const source = `queue/${encodeURIComponent(scope.destination)}/${attempt.batch}/${encodeURIComponent(change)}`
      const id = createHash("sha256").update(JSON.stringify([source, attempt.ids])).digest("hex")
      const revision = attempt.candidate
      const summary = `Tests ${attempt.result === "pass" ? "passed" : "failed"} for ${attempt.ids.length} change${attempt.ids.length === 1 ? "" : "s"} on ${attempt.base}.`
      const previous = current.evidence.find(row => row.id === id)
      if (previous) {
        if (previous.source !== source || previous.revision !== revision || previous.summary !== summary) throw new Error("Queue evidence differs from the journal.")
        continue
      }
      const next = await project.change(scope.threadId, { kind: "evidence", expectedVersion: current.version, id, source, revision, summary })
      current = membership(next, scope)
    }
  }
}
