import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { writeFileAtomicallySync } from "@mako/lazy/atomic-file"
import { z } from "zod"
import { namedUuid } from "./cloud-moves.js"
import { hostWarn } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import { hostSocketCall } from "../base/host-client.js"
import type { ProjectMailRequest, ProjectMailView } from "../contracts/project-coordination.js"

const pin = z.lazy(() => z.object({ thread: z.uuid(), device: z.string(), session: z.uuid(), generation: z.number().int().nonnegative() }))
const directions = z.lazy(() => z.array(z.object({ from: pin, to: pin })))
const saved = z.lazy(() => z.array(z.object({
  scope: z.string(), projectId: z.string(), enrollment: z.uuid(), revision: z.uuid(),
  enabled: z.boolean().optional(),
  grants: directions, suspended: directions.optional(),
})))
export type MailPin = z.infer<typeof pin>
type Policy = z.infer<typeof saved>[number]
function digest(parts: readonly unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

export function samePin(a: MailPin, b: MailPin) {
  return a.thread === b.thread && a.device === b.device && a.session === b.session && a.generation === b.generation
}

/** Each desktop owns its own mailbox generation. Only the exact directed pair has to match across devices. */
export function directionId(project: string, from: MailPin, to: MailPin) {
  const fields = (p: MailPin) => [p.thread, p.device, p.session, p.generation]
  return digest([project, fields(from), fields(to)])
}

export class ProjectEnrollment {
  private unreadable = false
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
      this.unreadable = true
      hostWarn("project-mail", "could not read project messaging permissions, so messaging is off")
    }
  }

  /** A saved list from an older desktop restricts this project to those exact directions.
   * A saved empty list was a revocation. Neither may turn into a new default. */
  project(owner: string | undefined, device: string, projectId: string) {
    const scope = digest([owner, device])
    const policy = this.policies.find(row => row.scope === scope && row.projectId === projectId)
    const revision = digest([scope, projectId, policy?.revision])
    const restricted = !!(policy?.grants.length || policy?.suspended?.length)
    const enabled = !this.unreadable && (!policy || (policy.enabled ?? !!policy.grants.length))
    const view: ProjectMailView = { revision, enabled, restricted }
    const enrollment = policy?.enrollment ?? namedUuid("project mail " + revision)
    const current = () => this.policies.find(row => row.scope === scope && row.projectId === projectId) === policy
    const permits = (from: MailPin, to: MailPin) => enabled && current() && from.thread !== to.thread &&
      (from.device === device || to.device === device) &&
      (!restricted || !!policy?.grants.some(edge => samePin(edge.from, from) && samePin(edge.to, to)))
    return { scope, policy, view, enrollment, permits, current }
  }

  update(request: ProjectMailRequest, owner: string | undefined, device: string, projectId: string): ProjectMailView {
    const { scope, policy, view } = this.project(owner, device, projectId)
    if (this.unreadable) throw new Error("Restore the messaging permissions file before changing access.")
    if (request.action === "read") return view
    if (request.revision !== view.revision) throw new Error("Project access changed. Refresh this project.")
    const next = this.policies.filter(row => row !== policy)
    // Older desktops only read grants. Keep that list empty while messaging is off.
    const grants = policy?.suspended ?? policy?.grants ?? []
    next.push({ scope, projectId, enrollment: randomUUID(), revision: randomUUID(),
      ...(request.action === "enable" ? { enabled: true, grants } : { enabled: false, grants: [], suspended: grants }) })
    writeFileAtomicallySync(this.file, JSON.stringify(next), { mode: 0o600, durable: true })
    this.policies = next
    return this.project(owner, device, projectId).view
  }
}

export function declareProjectMail(methods: MethodTable, manage: (request: ProjectMailRequest) => Promise<ProjectMailView>) {
  methods.handle("mako:project-mail", (request: ProjectMailRequest) => {
    if (hostSocketCall()?.sessionProof)
      throw new Error("Open this project on the desktop that owns the Thread.")
    return manage(request)
  })
}
