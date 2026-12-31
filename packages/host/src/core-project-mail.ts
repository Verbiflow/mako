import { existsSync } from "node:fs"
import { join } from "node:path"
import { hostWarn } from "./base/host-log.js"
import { maskWritten } from "./base/written-mask.js"
import { sessionAccessTier } from "./contracts/access.js"
import { projectKeyOf } from "./contracts/project-identity.js"
import { declareProjectMail, ProjectEnrollment, samePin, projectPeerLink, ProjectPeers, projectNotice, registerDesktopPeers, type MailPin } from "./conversations/index.js"
import type { ConversationToolsParts } from "./core-conversation-tools.js"
import type { MakoTools } from "./tools/index.js"

type Parts = Pick<ConversationToolsParts, "methods" | "environment" | "shell" | "deviceInventory" | "cloudMachine" |
  "deviceTrust" | "publicationOwner" | "live" | "opened" | "late" | "threads" | "apiRunOfConversation">

export function openProjectMail({ methods, environment, shell, deviceInventory, cloudMachine, deviceTrust, publicationOwner,
  live, opened, late, threads, apiRunOfConversation }: Parts) {
  const enabled = deviceInventory && !cloudMachine
  const policies = enabled ? new ProjectEnrollment(join(environment.dataRoot, "project-mail.json")) : undefined
  let mailbox: ProjectPeers | undefined
  const path = join(environment.dataRoot, "project-mail.sqlite")
  const mail = () => mailbox ??= new ProjectPeers(path)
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
  const policy = (project: string) => {
    const here = scope()
    return here && policies?.project(here.owner, here.device, project)
  }
  const coordination = opened.projectCoordination
  declareProjectMail(methods, async request => {
    const here = scope()
    if (!policies || !here) throw new Error("Open this project on the desktop that owns the Thread.")
    const { owner, projectId, current } = await coordination.membership(request.threadId)
    current()
    if (owner !== here.owner || here.device !== scope()?.device || (here.signed && !here.signed.current()))
      throw new Error("Reopen this project on its account.")
    return policies.update(request, owner, here.device, projectId)
  })
  // Only a discovery query needs claims. Inbox reads and direct calls need no queue or project exchange.
  const roster = (membership: Awaited<ReturnType<typeof coordination.membership>>) => ({
    projectId: membership.projectId, claims: [],
    threads: membership.current().map(({ threadId, title }) => ({ threadId, title: maskWritten(title) })),
  })
  const link = projectPeerLink(methods, policies && { send: (target, message) => mail().send(target, message) }, policies && deviceTrust ? {
    account, trust: deviceTrust.trust, read: async thread => roster(await coordination.membership(thread)),
    permits: (project, from, to) => !!policy(project)?.permits(from, to),
    local: (pin, projectId) => {
      const here = scope()
      if (!here || pin.device !== here.device || !local(pin)) return
      const access = policies.project(here.owner, here.device, projectId)
      if (!access.view.enabled) return
      return { threadId: pin.thread, projectId, enrollment: access.enrollment, account: JSON.stringify([here.owner]) }
    },
  } : undefined)

  function registration(conversation: string) {
    const here = policies && scope()
    const pin = here && place(conversation, here.device, true)
    return pin && { pin, owner: here.owner }
  }

  function resolver(conversation: string, authorized: () => string, { pin, owner }: NonNullable<ReturnType<typeof registration>>): Parameters<typeof registerDesktopPeers>[2] {
    return async () => {
      if (!policies) return
      const here = scope()
      const valid = () => {
        const now = scope()
        const active = now && now.owner === owner && now.device === pin.device && place(authorized(), now.device)
        return !!active && samePin(active, pin) && (!here?.signed || here.signed.current())
      }
      if (!here || !valid()) return
      const membership = await coordination.membership(pin.thread)
      if (membership.owner !== owner || !valid()) return
      const { projectId } = membership
      const access = policies.project(owner, pin.device, projectId)
      if (!access.view.enabled) return
      const locals = new Map<string, string>()
      const ambiguous = new Set<string>()
      for (const { sessionId, threadId } of membership.current()) {
        if (!sessionId) continue
        if (locals.has(threadId)) ambiguous.add(threadId)
        locals.set(threadId, sessionId)
      }
      if (locals.get(pin.thread) !== conversation || ambiguous.has(pin.thread)) return
      const grant = { threadId: pin.thread, projectId, enrollment: access.enrollment, account: JSON.stringify([owner]) }
      const direct = here.signed && projectKeyOf(projectId) ? link : undefined
      const localIds = new Set<string>()
      return { grant, authority: {
        caller: () => valid() && access.current() ? grant : undefined,
        read: async (thread, discovery) => {
          const view = discovery ? await coordination.read(thread) : roster(membership)
          for (const row of view.threads) localIds.add(row.threadId)
          return view
        },
        link: direct,
        canContact: (from, to) => {
          const peer = from === pin.thread ? to : from
          const session = locals.get(peer)
          // A remote member must already have passed both desktops' checks in projectPeerLink.
          if (!session) return !!direct && !localIds.has(peer)
          const other = place(session, pin.device)
          if (!other || other.thread !== peer || ambiguous.has(peer)) return false
          return from === pin.thread ? access.permits(pin, other) : access.permits(other, pin)
        },
      } }
    }
  }
  const register: MakoTools = (server, authorized, conversation) => {
    const start = conversation && registration(conversation)
    if (conversation && start) registerDesktopPeers(server, mail, resolver(conversation, authorized, start))
  }

  // A desktop that has never received mail needs no database. All later writes go through mail().
  if (policies && existsSync(path)) {
    try {
      mail()
    } catch {
      // A broken inbox must not prevent host startup. An explicit call can still open it later.
    }
  }
  const reconnect = (device?: string) => {
    try {
      mailbox?.reconnected(device)
    } catch {
      hostWarn("project-mail", "could not restore a deferred inbox reminder")
    }
  }
  if (policies) {
    const stop = late.cloud?.onThreadListings?.(notice => {
      if (notice === "linked") reconnect()
      else if (notice !== "account-changed" && "event" in notice && notice.event.type === "device-quiet" && notice.event.since === null)
        reconnect(notice.event.deviceId)
    })
    shell.stopping.signal.addEventListener("abort", () => stop?.(), { once: true })
    const state = late.cloud?.sessionAccount?.().state
    if (state?.status === "signed-in" && state.connection === "connected") reconnect()
  }
  if (policies) late.projectNotice = async conversation => {
    if (!mailbox) return
    const thread = threads.store?.journalPlacement(conversation)?.thread
    if (!thread || !mailbox.waiting(thread)) return
    const start = registration(conversation)
    if (start) return projectNotice(mailbox, resolver(conversation, () => conversation, start))
  }
  return { register, registration }
}
