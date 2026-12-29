import { join } from "node:path"
import { sessionAccessTier } from "./contracts/access.js"
import { projectKeyOf } from "./contracts/project-identity.js"
import { declareProjectMail, ProjectEnrollment, participants, samePin, listedPeer, projectPeerLink, ProjectPeers, registerProjectPeers, type MailChoice, type MailPin } from "./conversations/index.js"
import type { ConversationToolsParts } from "./core-conversation-tools.js"
import type { MakoTools } from "./tools/index.js"

type Parts = Pick<ConversationToolsParts, "methods" | "environment" | "shell" | "deviceInventory" | "cloudMachine" |
  "deviceTrust" | "publicationOwner" | "live" | "opened" | "late" | "threads" | "apiRunOfConversation">

export function openProjectMail({ methods, environment, shell, deviceInventory, cloudMachine, deviceTrust, publicationOwner,
  live, opened, late, threads, apiRunOfConversation }: Parts) {
  const enabled = deviceInventory && !cloudMachine
  const policies = enabled ? new ProjectEnrollment(join(environment.dataRoot, "project-mail.json")) : undefined
  let mailbox: ProjectPeers | undefined
  const mail = () => mailbox ??= new ProjectPeers(join(environment.dataRoot, "project-mail.sqlite"))
  shell.stopping.register("project mail", () => mailbox?.close())
  const account = () => late.cloud?.projectAccount?.()
  const scope = () => {
    const owner = publicationOwner()
    const signed = account()
    if (owner ? signed?.owner !== owner || !signed.current() : signed || late.cloud?.accountId?.()) return
    return { owner, device: signed?.device ?? "local", signed }
  }
  const place = (conversation: string, device: string, listing = false): MailPin | undefined => {
    if (shell.stopping.signal.aborted || apiRunOfConversation(conversation) || late.archivedHere?.(conversation) ||
        (!listing && sessionAccessTier(live.session(conversation)) !== "full")) return
    const store = threads.store
    const placed = store?.journalPlacement(conversation)
    if (!placed) return
    const execution = store?.execution(placed.session)
    if (execution && execution.state !== "here") return
    return { ...placed, device, generation: execution?.generation ?? 1 }
  }
  const local = (pin: MailPin) => live.summaries().some(row => {
    if (row.threadId !== pin.thread) return false
    const current = place(row.session.id, pin.device)
    return current && samePin(current, pin)
  })
  const policyOf = (thread: string) => {
    const here = scope()
    return here && policies?.forThread(here.owner, here.device, thread)
  }
  const grant = (pin: MailPin) => {
    const here = scope()
    if (!here || here.device !== pin.device) return
    const policy = policies?.forThread(here.owner, here.device, pin.thread)
    if (!policy || !participants(policy).some(p => samePin(p, pin))) return
    return { threadId: pin.thread, projectId: policy.projectId, account: JSON.stringify([here.owner]), enrollment: policy.enrollment }
  }
  const caller = (conversation: string, listing = false) => {
    if (!policies || policies.empty) return
    const here = scope()
    const pin = here && place(conversation, here.device, listing)
    return pin && grant(pin)
  }
  const canContact = (from: string, to: string) => {
    const here = scope()
    const edge = here && policies?.forThread(here.owner, here.device, from)?.grants.find(row => row.from.thread === from && row.to.thread === to)
    if (!here || !edge) return false
    return [edge.from, edge.to].every(p => p.device !== here.device || local(p))
  }
  declareProjectMail(methods, async request => {
    const here = scope()
    if (!policies || !here)
      throw new Error("Open this project on the desktop that owns the Thread.")
    const { owner, projectId, current } = await opened.projectCoordination.membership(request.threadId)
    current()
    const { device, signed } = here
    const choices: MailChoice[] = []
    let disconnected = false
    if (request.action !== "revoke" && signed && deviceTrust && projectKeyOf(projectId)) {
      const trust = deviceTrust.trust
      const rows = await Promise.all([signed.listings(), trust.refresh()]).then(([list]) => list, () => undefined)
      disconnected = !rows
      for (const row of rows ?? []) {
        if (row.runsOn.kind !== "device" || row.runsOn.deviceId === device || row.project?.identity !== projectId) continue
        const pin = { thread: row.thread, session: row.session, generation: row.generation, device: row.runsOn.deviceId }
        const name = trust.projectDevice(pin.device, pin.thread)
        if (name && listedPeer([row], projectId, pin)) choices.push({ pin, device: name, title: row.title ?? "" })
      }
    }
    const latest = scope()
    if (owner !== here.owner || latest?.device !== device || latest.owner !== owner || (signed && !signed.current()))
      throw new Error("Reopen this project on its account.")
    const titles = new Map(current().map(row => [row.threadId, row.title]))
    const sessions = new Map<string, string>()
    for (const { threadId, session } of live.summaries()) {
      if (!threadId || !titles.has(threadId)) continue
      const pin = place(session.id, device)
      if (pin?.thread !== threadId) continue
      sessions.set(pin.session, session.id)
      choices.push({ pin, title: titles.get(threadId) ?? "" })
    }
    const before = request.action === "read" ? [] : choices.filter(choice => choice.pin.device === device)
      .map(({ pin }) => ({ pin, enrolled: !!grant(pin) }))
    const view = policies.update(request, owner, device, projectId, choices, disconnected)
    // A harness can cache its tool list for the life of the process. Take the new list at its next safe launch.
    for (const { pin, enrolled } of before) {
      const conversation = sessions.get(pin.session)
      if (conversation && enrolled !== !!grant(pin)) live.refreshEnvironment(conversation)
    }
    return view
  })
  const read = (thread: string) => opened.projectCoordination.read(thread)
  const link = projectPeerLink(methods, policies && { send: (target, message) => mail().send(target, message) }, policies && deviceTrust ? {
    account, trust: deviceTrust.trust, read, canContact,
    placements: thread => {
      const policy = policyOf(thread)
      return policy ? participants(policy) : []
    },
    local: pin => local(pin) ? grant(pin) : undefined,
  } : undefined)
  const register: MakoTools = (server, authorized, conversation) => {
    if (!conversation) return
    const initial = caller(conversation, true)
    if (!initial) return
    const here = scope()
    const policy = policyOf(initial.threadId)
    if (!here || !policy) return
    const remote = participants(policy).some(pin => pin.device !== here.device)
    if (remote && !link) return
    registerProjectPeers(server, mail(), {
      caller: () => caller(authorized()), read, canContact, link: remote ? link : undefined,
    }, initial)
  }
  return { register, registration: (conversation: string) => {
    const initial = caller(conversation, true)
    return initial && policyOf(initial.threadId)?.revision
  } }
}
