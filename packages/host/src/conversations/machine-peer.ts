import {
  MachineContactSchema, MachinePeerAskSchema, MachinePeerReplySchema, machinePeerPath,
  type MachineContact, type MachinePeerAsk, type MachinePeerReply,
} from "@mako/protocol/machine-peer"
import { maskWritten } from "../base/written-mask.js"
import { peerMessage, peerScope, type PeerGrant, type ProjectPeers, type PeerMessage, type PeerView } from "./project-peers.js"

type Side = MachineContact["sender"]

interface Endpoint {
  side: Side
  /** Check the live binding, placement, account, enrollment and directional permission on every call. */
  local(contact: MachineContact): PeerGrant | undefined
  /** A single authenticated POST. A renewal or redirect must never repeat it. */
  post(path: string, ask: MachinePeerAsk, current: () => boolean): Promise<{ ok: boolean; json(): Promise<unknown> }>
}

/** Bind one explicit direction. Neither a project listing nor a tool argument can enroll an endpoint. */
export function machinePeerLink(mailbox: ProjectPeers, endpoint: Endpoint, lease: MachineContact) {
  const contact = MachineContactSchema.parse(lease)
  const { side } = endpoint
  const sender = contact.sender === side
  const self = contact[side].thread
  const remote = contact[side === "cloud" ? "desktop" : "cloud"].thread
  const path = machinePeerPath(contact, side)
  const local = () => {
    if (Date.now() >= contact.expires) return
    const grant = endpoint.local(contact)
    if (grant?.threadId === self && grant.projectId === contact.project && grant.enrollment === contact.enrollment && grant.account)
      return grant
  }
  const valid = (grant: PeerGrant) => grant.threadId === self && grant.projectId === contact.project &&
    grant.enrollment === contact.enrollment && local()?.account === grant.account

  async function exchange(action: MachinePeerAsk["action"], current: () => boolean): Promise<MachinePeerReply> {
    const ask = MachinePeerAskSchema.safeParse({ contact, action }).data
    if (!ask || !current()) return "access"
    try {
      const reply = await endpoint.post(path, ask, current)
      if (reply.ok) {
        const parsed = MachinePeerReplySchema.safeParse(await reply.json()).data
        if (parsed && current()) return parsed
      }
    } catch {
      // A connection loss may follow a successful store. Never retry a send.
    }
    return "unknown"
  }

  async function listen() {
    const grant = local()
    if (!grant) return "access"
    const current = () => valid(grant)
    const offer = await exchange({ kind: "listen" }, current)
    if (typeof offer === "string") return offer
    if (sender || "message" in offer) return "access"
    const { ticket } = offer
    const delivery = await exchange({ kind: "take", ticket }, current)
    if (typeof delivery === "string" || !("message" in delivery) || delivery.ticket !== ticket ||
        !peerMessage.safeParse(delivery.message).success || delivery.message.to !== self || !current()) return "access"
    const scope = peerScope({ ...grant, threadId: remote }, {
      projectId: contact.project, threads: [self, remote].map(threadId => ({ threadId, title: "" })), claims: [],
    })
    const result = mailbox.send(scope, delivery.message)
    const receipt = MachinePeerAskSchema.safeParse({ contact, action: { kind: "receipt", ticket, result } }).data
    await exchange(receipt?.action ?? { kind: "receipt", ticket, result: "access" }, current)
    return result
  }

  return {
    listen,
    async members(grant: PeerGrant, direction: "from" | "to", current: () => boolean, view: PeerView, only?: ReadonlySet<string>) {
      const members = new Map<string, string>()
      const live = () => current() && valid(grant)
      const row = view.threads.find(t => t.threadId === self)
      if (!row || view.projectId !== contact.project || !live() || view.threads.some(t => t.threadId === remote)) return members
      members.set(self, row.title)
      if (sender !== (direction === "from") || (only && !only.has(remote))) return members
      const reply = await exchange({ kind: "probe" }, live)
      if (typeof reply !== "string" && !("message" in reply) && live()) members.set(remote, "")
      return members
    },
    async send(grant: PeerGrant, message: PeerMessage, current: () => boolean) {
      if (!sender || !peerMessage.safeParse(message).success || message.to !== remote ||
          [message.to, message.topic, message.text, message.clientKey].some(value => maskWritten(value) !== value)) return "access"
      const live = () => current() && valid(grant)
      const ready = await exchange({ kind: "probe" }, live)
      if (typeof ready === "string" || "message" in ready) return "access"
      const reply = await exchange({ kind: "send", ticket: ready.ticket, message }, live)
      return typeof reply === "string" && reply !== "idle" ? reply : "unknown"
    },
  }
}
