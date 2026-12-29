import type { Git } from "@mako/git"
import { hostWarn } from "./base/host-log.js"
import type { HostStopping } from "./base/host-stopping.js"
import { integrationEvidence, integrationReader, projectAuthorities, startProjectWorker, type IntegrationQueue, type IntegrationWorker } from "./git/index.js"
import type { HostConfig } from "./host-config.js"
import type { ProjectCoordinationStore } from "./workspaces/index.js"

function binding(coordination: ProjectCoordinationStore, queue: IntegrationQueue, projectId: string, destination: string,
  threadId: string, permits: () => boolean, check?: string) {
  const read = async () => {
    if (!permits()) throw new Error("This Thread cannot run the project queue.")
    const current = await coordination.read(threadId)
    if (!permits() || current.projectId !== projectId || current.queue?.destination !== destination)
      throw new Error("Reconnect the enrolled project queue.")
    return current
  }
  return {
    async access() { await read() },
    async run(worker: IntegrationWorker, action: "run" | "reconcile") {
      await read()
      const outcome = action === "run" ? await queue.run({
        test: (candidate, changes) => worker.test(candidate, changes),
        github: worker.github,
        authorize: async (change, base) => {
          const result = await worker.authorize(change, base)
          await read()
          return result
        },
      }) : "reconcile"
      // A failed projection must never hide a completed publication or invite another dispatch.
      const recorded = await integrationEvidence(queue, {
        read,
        change: (id, change) => coordination.recordTest(id, change, destination, permits),
      }, { threadId, projectId, destination, check }).then(() => true, () => false)
      return { outcome, recorded }
    },
  }
}

export async function openProjectQueues(config: HostConfig, git: Git, coordination: ProjectCoordinationStore, stopping: HostStopping) {
  const { signal } = stopping
  const project = config.project
  if (project?.integration) {
    const { queue, destination, dispatch } = project.integration
    const { projectId } = project
    coordination.queue = integrationReader(queue, { ...project.scope, destination, projectId })
    dispatch?.connect((threadId, action) => stopping.run(() =>
      binding(coordination, queue, projectId, destination, threadId, () => !signal.aborted && dispatch.permits(threadId)).run(dispatch.worker, action)), signal)
    return
  }
  const authorities = await projectAuthorities(git, config.environment.dataRoot).catch(() => {
    hostWarn("integration", "Could not open the private project queues.")
    return []
  })
  if (!authorities.length) return
  const readers = authorities.map(({ grant, queue }) => integrationReader(queue, {
    ...grant.scope, destination: grant.destination, projectId: grant.projectId,
  }))
  coordination.queue = async request => {
    for (const read of readers) {
      const view = await read(request)
      if (view) return view
    }
    return undefined
  }
  const wakes: Array<() => void> = []
  for (const authority of authorities) {
    const { projectId, destination, threadId } = authority.grant
    const task = binding(coordination, authority.queue, projectId, destination, threadId, () => !signal.aborted, "git diff --check")
    try {
      const worker = await startProjectWorker(git, authority, signal, task.access, task.run)
      if (signal.aborted) await worker.stop()
      else {
        stopping.register("project queue", worker.stop)
        wakes.push(worker.wake)
      }
    } catch {
      hostWarn("integration", "Could not start the project queue worker.")
    }
  }
  return () => { for (const wake of wakes) wake() }
}
