import { createHash } from "node:crypto"
import { ProjectQueueSchema, type ProjectChange, type ProjectCoordination, type ProjectQueue } from "@mako/protocol/project-coordination"
import type { IntegrationQueue } from "./integration-queue.js"

/** The host binds an enrolled destination and project to the authenticated Thread. */
interface Scope {
  projectId: string
  destination: string
  threadId: string
  check?: string
}

type Snapshot = Pick<ProjectCoordination, "projectId" | "version" | "threads" | "evidence">

interface Coordination {
  read(threadId: string): Promise<Snapshot>
  change(threadId: string, row: Extract<ProjectChange, { kind: "evidence" }>): Promise<Snapshot>
}

function membership(current: Snapshot, scope: Scope) {
  if (current.projectId !== scope.projectId || !current.threads.some(row => row.threadId === scope.threadId)) {
    throw new Error("Read the queue from a Thread in its project.")
  }
  return current
}

/** ProjectCoordinationStore checks Thread membership and parses this result with ProjectQueueSchema.
 * Calling the store from inside its own queue reader would re-enter the same read. */
export function integrationReader(queue: IntegrationQueue, binding: { projectId: string; destination: string } & ({ owner: string } | { localOnly: true })) {
  const { projectId, destination } = binding
  return async (request: { owner: string | undefined; projectId: string }): Promise<ProjectQueue | undefined> => {
    if (projectId !== request.projectId) return undefined
    if ("owner" in binding ? !binding.owner || binding.owner !== request.owner : request.owner !== undefined) return undefined
    const { revision, changes, attempts, turn } = await queue.read()
    return ProjectQueueSchema.parse({ destination, revision, changes, attempts, active: turn })
  }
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
      const summary = `${scope.check ?? "Tests"} ${attempt.result === "pass" ? "passed" : "failed"} for ${attempt.ids.length} change${attempt.ids.length === 1 ? "" : "s"} on ${attempt.base}.`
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
