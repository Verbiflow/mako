import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { writeFileAtomicallySync } from "@mako/lazy/atomic-file"
import { z } from "zod"
import { hostWarn } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import { hostSocketCall } from "../base/host-client.js"
import type { ProjectMailRequest, ProjectMailView } from "../contracts/project-coordination.js"

const pin = z.lazy(() => z.object({ thread: z.uuid(), device: z.string(), session: z.uuid(), generation: z.number().int().nonnegative() }))
const saved = z.lazy(() => z.array(z.object({
  scope: z.string(), projectId: z.string(), enrollment: z.uuid(), revision: z.uuid(),
  grants: z.array(z.object({ from: pin, to: pin })),
})))
export type MailPin = z.infer<typeof pin>
type Policy = z.infer<typeof saved>[number]
export type MailChoice = { pin: MailPin; title: string; device?: string }

function digest(parts: readonly unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

export function samePin(a: MailPin, b: MailPin) {
  return a.thread === b.thread && a.device === b.device && a.session === b.session && a.generation === b.generation
}

export function participants(policy: Policy) {
  const byThread = new Map<string, MailPin>()
  for (const { from, to } of policy.grants) {
    byThread.set(from.thread, from)
    byThread.set(to.thread, to)
  }
  return [...byThread.values()]
}

/** Each desktop owns its own mailbox generation. Only the exact directed pair has to match across devices. */
export function directionId(project: string, from: MailPin, to: MailPin) {
  const fields = (p: MailPin) => [p.thread, p.device, p.session, p.generation]
  return digest([project, fields(from), fields(to)])
}

export class ProjectEnrollment {
  private policies: Policy[]
  private readonly file: string

  constructor(file: string) {
    this.file = file
    this.policies = []
    if (!existsSync(file)) return
    try {
      this.policies = saved.parse(JSON.parse(readFileSync(file, "utf8")))
    } catch {
      // Unreadable consent can never authorize contact or prevent the desktop from starting.
      hostWarn("project-mail", "could not read project messaging permissions, so messaging is off")
    }
  }

  get empty() { return !this.policies.some(policy => policy.grants.length) }

  forThread(owner: string | undefined, device: string, thread: string) {
    const scope = digest([owner, device])
    return this.policies.find(policy => policy.scope === scope &&
      policy.grants.some(edge => edge.from.thread === thread || edge.to.thread === thread))
  }

  update(request: ProjectMailRequest, owner: string | undefined, device: string, projectId: string,
    choices: MailChoice[], disconnected: boolean): ProjectMailView {
    const scope = digest([owner, device])
    const policy = this.policies.find(row => row.scope === scope && row.projectId === projectId)
    const revision = digest([scope, projectId, policy?.revision])
    const options = choices.map(choice => ({ ...choice, id: digest([scope, projectId, choice.pin.thread,
      choice.pin.device, choice.pin.session, choice.pin.generation]) }))
    const label = (p: MailPin) => options.find(item => samePin(item.pin, p))?.id ?? p.thread
    if (request.action === "read") return {
      revision, disconnected, choices: options.map(({ id, pin, title, device }) => ({ id, session: pin.session, title, device })),
      grants: policy?.grants.map(({ from, to }) => ({ from: label(from), to: label(to) })) ?? [],
    }
    const stale = "Project access changed. Refresh and choose the Threads again."
    if (request.revision !== revision) throw new Error(stale)
    const next = this.policies.filter(row => row !== policy)
    if (request.action === "allow") {
      const from = options.find(row => row.id === request.from)?.pin
      const to = options.find(row => row.id === request.to)?.pin
      if (!from || !to || from.thread === to.thread || (from.device !== device && to.device !== device)) throw new Error(stale)
      for (const p of [from, to]) {
        const other = this.forThread(owner, device, p.thread)
        if (other && (other !== policy || participants(other).some(row => row.thread === p.thread && !samePin(row, p))))
          throw new Error("Revoke the previous project permission before allowing a moved Thread.")
      }
      const grants = policy?.grants ?? []
      if (grants.some(edge => samePin(edge.from, from) && samePin(edge.to, to))) throw new Error(stale)
      next.push({ scope, projectId, enrollment: policy?.enrollment ?? randomUUID(), revision: randomUUID(), grants: [...grants, { from, to }] })
    }
    if (request.action === "revoke") {
      if (!policy?.grants.length) throw new Error(stale)
      // Keep the revision so a delayed allow from before this revocation cannot turn contact back on.
      next.push({ ...policy, enrollment: randomUUID(), revision: randomUUID(), grants: [] })
    }
    writeFileAtomicallySync(this.file, JSON.stringify(next), { mode: 0o600, durable: true })
    this.policies = next
    return this.update({ action: "read", threadId: request.threadId }, owner, device, projectId, choices, disconnected)
  }
}

export function declareProjectMail(methods: MethodTable, manage: (request: ProjectMailRequest) => Promise<ProjectMailView>) {
  methods.handle("mako:project-mail", (request: ProjectMailRequest) => {
    if (hostSocketCall()?.sessionProof)
      throw new Error("Open this project on the desktop that owns the Thread.")
    return manage(request)
  })
}
