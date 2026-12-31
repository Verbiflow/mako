import { directionId, samePin } from "./project-enrollment.js"
import { z } from "zod"
import { callDigest, CarriedAuthSchema } from "@mako/protocol/device-trust"
import { ProjectKeySchema } from "@mako/protocol/account-rules"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { hostClient } from "../base/host-client.js"
import { maskWritten } from "../base/written-mask.js"
import type { MethodTable } from "../base/methods.js"
import type { JsonValue } from "../contracts/json.js"
import type { CloudAccount } from "../usage/index.js"
import type { ControlConfig } from "../control/index.js"
import { peerMessage, peerScope, type PeerAuthority, type PeerGrant, type ProjectPeers } from "./project-peers.js"

const action = "mako:project-peer"
const pin = z.lazy(() => z.strictObject({ thread: z.uuid(), device: z.uuid(), session: z.uuid(), generation: z.number().int().nonnegative() }))
const ask = z.lazy(() => z.strictObject({
  project: ProjectKeySchema, enrollment: z.string().min(1).max(128), source: pin, target: pin,
  direction: z.enum(["from", "to"]), recipient: z.uuid().optional(), message: peerMessage.optional(),
}))
const found = z.lazy(() => z.strictObject({ title: z.string().max(200), recipient: z.uuid() }))
const receipt = z.lazy(() => z.union([z.enum(["access", "stored", "conflict", "replay", "coalesced", "full", "too_large"]), z.string().regex(/^retired:[0-9a-f]{32}$/)]))
type Pin = z.infer<typeof pin>
type Ask = z.infer<typeof ask>
type Account = NonNullable<ReturnType<NonNullable<CloudAccount["projectAccount"]>>>
type Trust = NonNullable<ControlConfig["deviceTrust"]>["trust"]

interface Endpoint extends Pick<PeerAuthority, "read"> {
  account(): Pick<Account, "device" | "owner" | "listings" | "current" | "direct"> | undefined
  trust: Pick<Trust, "callerAuth" | "refresh" | "check" | "projectDevice">
  permits(project: string, from: Pin, to: Pin): boolean
  local(placement: Pin, project: string): PeerGrant | undefined
}

function listed(rows: readonly ListedSession[], project: string) {
  const pins = new Map<string, Pin>()
  const multiple = new Set<string>()
  for (const row of rows) {
    if (row.project?.identity !== project || row.runsOn.kind !== "device" || row.via || row.move ||
        row.state === "moving" || (row.continued && row.continued.phase !== "failed")) continue
    if (pins.has(row.thread)) multiple.add(row.thread)
    pins.set(row.thread, { thread: row.thread, session: row.session, generation: row.generation, device: row.runsOn.deviceId })
  }
  // A Thread with competing live placements has no unambiguous direct destination.
  for (const id of multiple) pins.delete(id)
  return pins
}

function allowed(endpoint: Endpoint, request: Ask, local: Pin, account: ReturnType<Endpoint["account"]>) {
  const { source, target, project, enrollment, direction } = request
  const grant = endpoint.local(local, project)
  if (!account?.current() || account.device !== local.device || grant?.threadId !== local.thread ||
      grant.projectId !== project || grant.account !== JSON.stringify([account.owner]) || enrollment !== (direction === "from" ? directionId(project, source, target) : directionId(project, target, source)) ||
      source.thread === target.thread || (request.message && (direction !== "from" || request.message.to !== target.thread))) return false
  return direction === "from" ? endpoint.permits(project, source, target) : endpoint.permits(project, target, source)
}

/** An enrollment pins both ends. A signed request cannot follow a moved Session to another mailbox. */
export function projectPeerLink(methods: MethodTable, mailbox?: Pick<ProjectPeers, "send">, enrolled?: Endpoint): PeerAuthority["link"] {
  methods.handle("mako:project-peer", async (body: JsonValue, proof: JsonValue) => {
    if (!mailbox || !enrolled) return "access"
    const { trust } = enrolled
    const request = ask.safeParse(body).data
    const carried = CarriedAuthSchema.safeParse(proof).data
    const account = enrolled.account()
    if (!request || !account || !carried || hostClient() !== "gateway:desktop:" + request.source.device) return "access"
    const { source, target, message, project } = request
    if (source.device === target.device || !allowed(enrolled, request, target, account)) return "access"
    const before = enrolled.local(target, project)?.enrollment
    if (!before || (message && request.recipient !== before)) return "access"
    await trust.refresh()
    const paired = () => !!trust.projectDevice(source.device, source.thread)
    if (!paired()) return "access"
    const checked = await trust.check({ via: "desktop:" + source.device, thread: source.thread, label: "Project mail",
      action, existingOnly: true, needs: undefined, carried, digest: () => callDigest([request]) })
    if (!checked.run || checked.trust !== "free") return "access"
    const view = await enrolled.read(target.thread, false)
    const pins = listed(await account.listings(), project)
    const sender = pins.get(source.thread)
    const destination = pins.get(target.thread)
    const recipient = view.threads.find(row => row.threadId === target.thread)
    const grant = enrolled.local(target, project)
    if (!paired() || !grant || grant.enrollment !== before || !recipient || view.projectId !== project || !sender || !destination || !samePin(sender, source) || !samePin(destination, target) ||
        !allowed(enrolled, request, target, account)) return "access"
    if (!message) return { recipient: grant.enrollment, title: request.direction === "from" ? recipient.title.slice(0, 200) : "" }
    return mailbox.send(peerScope({ ...grant, threadId: source.thread }, {
      projectId: project, threads: [recipient, { threadId: source.thread, title: "" }], claims: [],
    }), message)
  })

  if (!mailbox || !enrolled) return
  const endpoint = enrolled
  const { trust } = endpoint
  async function contact(request: Ask, current: () => boolean) {
    const account = endpoint.account()
    const { source, target } = request
    const valid = () => current() && !!trust.projectDevice(target.device, target.thread) && allowed(endpoint, request, source, account)
    if (!account || !valid() || maskWritten(JSON.stringify(request)) !== JSON.stringify(request)) return "access"
    const proof = await trust.callerAuth(target.device, { thread: source.thread, action, digest: await callDigest([request]) })
    if (!proof || !valid()) return "access"
    const result = await account.direct(target.device, [request, proof], valid)
    return valid() ? result : "unknown"
  }

  return {
    async members(grant, direction, current, view, only, verified, query) {
      const members = new Map<string, string>()
      const account = endpoint.account()
      if (!account?.current()) return members
      const project = grant.projectId
      for (const row of view.threads) members.set(row.threadId, row.title)
      if (!members.has(grant.threadId) || (only && [...only].every(id => members.has(id)))) return members
      const rows = await account.listings()
      const pins = listed(rows, project)
      const source = pins.get(grant.threadId)
      if (!source || source.device !== account.device || !current() || !account.current()) return direction === "to" ? new Map() : members
      // Narrow a search with already published work before asking another desktop to confirm access.
      const term = query?.toLowerCase()
      const candidates = new Set<string>()
      if (term) {
        for (const row of rows) {
          if (!row.title || (row.thread + " " + row.title).toLowerCase().includes(term)) candidates.add(row.thread)
        }
        for (const claim of view.claims) if (claim.path.toLowerCase().includes(term)) candidates.add(claim.ownerThreadId)
      }
      const targets = [...pins.values()].filter(p => p.device !== source.device && !members.has(p.thread) &&
        (!only || only.has(p.thread)) && (!term || candidates.has(p.thread)))
      if (targets.length) await trust.refresh()
      for (const target of targets) {
        if (!trust.projectDevice(target.device, target.thread)) continue
        const enrollment = direction === "from" ? directionId(project, source, target) : directionId(project, target, source)
        const request = ask.safeParse({ source, target, project, enrollment, direction }).data
        if (!request || !current() || !allowed(endpoint, request, source, account)) continue
        const result = await contact(request, current).catch(() => undefined)
        const peer = found.safeParse(result).data
        if (peer && account.current() && allowed(endpoint, request, source, account)) {
          members.set(target.thread, peer.title)
          verified?.({ source, target, enrollment: peer.recipient,
            current: () => !!trust.projectDevice(target.device, target.thread) && allowed(endpoint, request, source, account),
          })
        }
        // Do not issue a cursor past mail we could not check after a disconnection.
        if (!peer && result !== "access" && direction === "to") return new Map<string, string>()
      }
      if (!account.current()) members.clear()
      return members
    },
    async send(grant, message, current, recipient) {
      // The recipient may have revoked and re-enabled the same direction since discovery.
      if (!recipient) return "access"
      const { source, target } = recipient
      if (source.thread !== grant.threadId || target.thread !== message.to || source.device === target.device) return "access"
      const request = ask.safeParse({ source, target, project: grant.projectId, enrollment: directionId(grant.projectId, source, target), direction: "from", recipient: recipient.enrollment, message }).data
      if (!request) return "access"
      const result = await contact(request, current).catch(() => "unknown")
      return receipt.safeParse(result).data ?? "unknown"
    },
  }
}
