import { createHash, randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { hostClient, hostSocketCall, GATEWAY_CLIENT } from "./base/host-client.js"
import type { StagingRequest, StagingView } from "./contracts/project-coordination.js"
import type { Git } from "@mako/git"
import { hostWarn } from "./base/host-log.js"
import type { HostStopping } from "./base/host-stopping.js"
import { integrationEvidence, integrationReader, projectAuthorities, startProjectWorker, provisionProjectQueue, submitProjectChange, type Authority, type IntegrationQueue, type IntegrationWorker } from "./git/index.js"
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
        authorize: async (change, base, candidate) => {
          const result = await worker.authorize(change, base, candidate)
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

export async function openProjectQueues(config: HostConfig, git: Git, coordination: ProjectCoordinationStore, stopping: HostStopping,
  enrollment: () => string | undefined, placement: (owner: string | undefined, conversation: string, thread: string) => (string | number | undefined)[] | undefined) {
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
  const authorities: Authority[] = await projectAuthorities(git, config.environment.dataRoot).catch(() => {
    hostWarn("integration", "Could not open the private project queues.")
    return []
  })
  const workers = new Map<Authority, Awaited<ReturnType<typeof startProjectWorker>>>()
  const readers = new Map<Authority, ReturnType<typeof integrationReader>>()
  const nonce = randomUUID()
  const digest = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex")
  const local = async (threadId: string) => {
    const account = enrollment()
    const { owner, folder, sessionId, projectId, permits } = await coordination.localProject(threadId)
    const pin = () => {
      signal.throwIfAborted()
      const here = placement(owner, sessionId, threadId)
      if (!here || account !== enrollment() || !permits()) throw new Error("Open a local full-access Thread in this project.")
      return digest([owner, folder, projectId, threadId, here])
    }
    const held = pin()
    return { account, owner, projectId, folder, pin: held, validate() {
      if (held !== pin()) throw new Error("Reopen the project on this desktop.")
    } }
  }
  coordination.queue = async request => {
    for (const [authority, read] of readers) {
      if (authority.grant.pin) continue
      const view = await read(request)
      if (view) return view
    }
    return undefined
  }
  async function start(authority: Authority) {
    const { projectId, destination, threadId, scope, pin } = authority.grant
    readers.set(authority, integrationReader(authority.queue, { ...scope, destination, projectId }))
    if (authority.disabled) return
    // Desktop staging keeps the journal on this device. It never writes to shared project memory.
    const sessionForQueue = async () => {
      const session = await local(threadId)
      if (authority.disabled || session.pin !== pin) throw new Error("Reconnect the original staging Session.")
      return session
    }
    const access = async () => { await sessionForQueue() }
    const task = pin ? {
      access,
      async run(worker: IntegrationWorker, action: "run" | "reconcile") {
        await access()
        const outcome = action === "run" ? await authority.queue.run({
          test: worker.test,
          async authorize(change, base, candidate) {
            const session = await sessionForQueue()
            const result = await worker.authorize(change, base, candidate)
            session.validate()
            return { ...result, allowed: result.allowed && !authority.disabled && !signal.aborted }
          },
        }) : "reconcile"
        return { outcome, recorded: true }
      },
    } : binding(coordination, authority.queue, projectId, destination, threadId, () => !signal.aborted, "git diff --check")
    try {
      const worker = await startProjectWorker(git, authority, signal, task.access, task.run, config.projectResults)
      if (signal.aborted) await worker.stop()
      else workers.set(authority, worker)
    } catch {
      hostWarn("integration", "Could not start the project queue worker.")
    }
  }
  stopping.register("project queues", async () => { await Promise.all([...workers.values()].map(worker => worker.stop())) })
  for (const authority of authorities) await start(authority)

  async function manage(request: StagingRequest): Promise<StagingView | null> {
    if (!hostSocketCall() || hostSocketCall()?.sessionProof || hostClient().startsWith(GATEWAY_CLIENT))
      throw new Error("Manage local staging from this desktop.")
    const { threadId, action } = request
    const { account, owner, projectId, folder, pin, validate } = await local(threadId)
    const scope = owner ? { owner } : { localOnly: true }
    let authority = authorities.find(({ grant }) => grant.projectId === projectId &&
      ("owner" in grant.scope ? grant.scope.owner === owner : !owner))
    if (authority && !authority.grant.pin) return null
    const context = () => digest([nonce, hostClient(), account, pin, authority?.grant.base, authority?.disabled, config.projectResults?.policy])
    if (action !== "inspect" && request.context !== context()) throw new Error("Refresh local staging first.")
    if (action === "enable") {
      if (authority) throw new Error("This project already has a destination.")
      const root = await provisionProjectQueue(git, config.environment.dataRoot, folder, JSON.stringify({
        projectId, scope, pin, threadId, destination: "Local staging · Git check", publication: "local-integration-only",
        test: "git-diff-check", base: request.commit, policy: config.projectResults?.policy,
      }), validate)
      authority = (await projectAuthorities(git, config.environment.dataRoot)).find(row => row.root === root)
      if (!authority) throw new Error("Reopen the local staging destination.")
      authorities.push(authority)
      await start(authority)
    } else if (action !== "inspect") {
      if (!authority || authority.disabled) throw new Error("Local staging is off.")
      const worker = workers.get(authority)
      if (action === "disable") {
        await writeFile(join(authority.root, "disabled"), "", { flag: "wx", mode: 0o600 })
        authority.disabled = true
        workers.delete(authority)
        await worker?.stop()
      } else {
        if (authority.grant.pin !== pin) throw new Error("Open the original staging Session.")
        if (action === "submit") await submitProjectChange(git, authority.root, folder, request.commit, validate)
        if (worker) worker.wake()
        else await start(authority)
      }
    }
    const queue = authority && await readers.get(authority)?.({ owner, projectId })
    validate()
    const worker = authority && workers.get(authority)
    return {
      queue, original: !authority || authority.grant.pin === pin, context: context(),
      base: authority?.grant.base, policy: authority ? authority.grant.policy : config.projectResults?.policy,
      phase: !authority ? "new" : authority.disabled ? "disabled" : !worker || worker.paused() ? "paused" : "running",
    }
  }
  let tail = Promise.resolve()
  return {
    wake() { for (const worker of workers.values()) worker.wake() },
    manage(request: StagingRequest) {
      const next = tail.then(() => manage(request))
      tail = next.then(() => {}, () => {})
      return next
    },
  }
}
