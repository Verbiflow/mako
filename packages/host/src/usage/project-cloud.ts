import { randomUUID } from "node:crypto"
import type { ProjectChange } from "@mako/protocol/project-coordination"
import { projectMachinePath, ProjectExchangeSchema, ProjectReplySchema, type ProjectExchange, type ProjectReply } from "@mako/protocol/project-exchange"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import type { MachineGatewayLink } from "./machine-runtime.js"

interface ProjectTransport {
  rows(): readonly Pick<ReportedSession, "session" | "generation" | "thread" | "project" | "move">[] | undefined
  account(): { owner: string; exchange(ask: ProjectExchange): Promise<ProjectReply> } | undefined
  machine(): MachineGatewayLink | null
}

/** Bind each receipt to one version so a retired operation cannot become a new edit. */
function projectOperation(version: number) {
  if (!Number.isSafeInteger(version) || version < 0 || version > 0xffffffffffff)
    throw new Error("Read a project version that fits the operation identifier.")
  const prefix = version.toString(16).padStart(12, "0")
  return `${prefix.slice(0, 8)}-${prefix.slice(8)}-8${randomUUID().slice(15)}`
}

/** Use the same Session inventory as publication. A missing placement cannot turn into an independent local write. */
export function projectTransport(source: ProjectTransport) {
  return async ({ owner, projectId, threadId, change }: { owner: string; projectId: string; threadId: string; change?: ProjectChange }) => {
    const placement = () => source.rows()?.find(row => row.thread === threadId && row.project?.identity === projectId && !row.move)
    const row = placement()
    if (!row) throw new Error("Reconnect the project Thread and read its state again.")
    const ask = ProjectExchangeSchema.parse({ project: projectId, threadId, session: row.session, generation: row.generation,
      ...change && { change, op: projectOperation(change.expectedVersion) } })
    const link = source.machine()
    let reply: ProjectReply
    if (link && owner === "machine:" + link.machine) {
      const response = await fetch(new URL(projectMachinePath(link.machine), link.gatewayUrl), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
        headers: { authorization: "Bearer " + link.credential, "content-type": "application/json" },
        body: JSON.stringify(ask),
      })
      if (!response.ok) throw new Error("Reconnect this machine and read the project again.")
      reply = ProjectReplySchema.parse(await response.json())
      if (link !== source.machine()) throw new Error("Read the project on its current machine.")
    } else {
      const account = source.account()
      if (!account || owner !== account.owner) throw new Error("Reopen the project on its account.")
      reply = await account.exchange(ask)
    }
    const current = placement()
    if (current?.session !== ask.session || current.generation !== ask.generation || change && !reply.applied)
      throw new Error("Read the latest project state before editing again.")
    return reply.state
  }
}
