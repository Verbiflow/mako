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

interface Endpoint extends Pick<PeerAuthority, "read" | "canContact"> {
  account(): Pick<Account, "device" | "owner" | "listings" | "current" | "direct"> | undefined
  trust: Pick<Trust, "callerAuth" | "refresh" | "check" | "projectDevice">
  placements(thread: string): readonly Pin[]
  local(placement: Pin): PeerGrant | undefined
}

function matches(a: Pin | undefined, b: Pin) {
  return !!a && samePin(a, b)
}

export function present(rows: readonly ListedSession[], project: string, p: Pin) {
  return rows.some(row => row.thread === p.thread && row.session === p.session && row.generation === p.generation &&
    row.project?.identity === project && row.runsOn.kind === "device" && row.runsOn.deviceId === p.device &&
    !row.via && !row.move && row.state !== "moving" && (!row.continued || row.continued.phase === "failed"))
}

function allowed(endpoint: Endpoint, request: Ask, local: Pin, account: ReturnType<Endpoint["account"]>) {
  const { source, target, project, enrollment, direction } = request
  const grant = endpoint.local(local)
  if (!account?.current() || account.device !== local.device || grant?.threadId !== local.thread ||
      grant.projectId !== project || grant.account !== JSON.stringify([account.owner]) || enrollment !== (direction === "from" ? directionId(project, source, target) : directionId(project, target, source)) ||
      source.thread === target.thread || (request.message && (direction !== "from" || request.message.to !== target.thread))) return false
  const pins = endpoint.placements(local.thread)
  return matches(pins.find(p => p.thread === source.thread), source) && matches(pins.find(p => p.thread === target.thread), target) &&
    (direction === "from" ? endpoint.canContact(source.thread, target.thread) : endpoint.canContact(target.thread, source.thread))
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
    const before = enrolled.local(target)?.enrollment
    if (!before || (message && request.recipient !== before)) return "access"
    await trust.refresh()
    const paired = () => !!trust.projectDevice(source.device, source.thread)
    if (!paired()) return "access"
    const checked = await trust.check({ via: "desktop:" + source.device, thread: source.thread, label: "Project mail",
      action, existingOnly: true, needs: undefined, carried, digest: () => callDigest([request]) })
    if (!checked.run || checked.trust !== "free") return "access"
    const view = await enrolled.read(target.thread)
    const rows = await account.listings()
    const recipient = view.threads.find(row => row.threadId === target.thread)
    const grant = enrolled.local(target)
    if (!paired() || !grant || grant.enrollment !== before || !recipient || view.projectId !== project || !present(rows, project, source) || !present(rows, project, target) ||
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
    await trust.refresh()
    if (!account || !valid() || maskWritten(JSON.stringify(request)) !== JSON.stringify(request)) return "access"
    const proof = await trust.callerAuth(target.device, { thread: source.thread, action, digest: await callDigest([request]) })
    if (!proof || !valid()) return "access"
    const result = await account.direct(target.device, [request, proof], valid)
    return valid() ? result : "unknown"
  }

  return {
    async members(grant, direction, current, view, only, verified) {
      const members = new Map<string, string>()
      const account = endpoint.account()
      const pins = endpoint.placements(grant.threadId).map(p => ({ ...p }))
      const source = pins.find(p => p.thread === grant.threadId)
      if (!source || !account || source.device !== account.device || !account.current()) return members
      const project = grant.projectId
      const local = new Map(view.threads.map(row => [row.threadId, row.title]))
      const self = local.get(source.thread)
      if (self === undefined) return members
      members.set(source.thread, self)
      // An empty inbox and a checkpoint have no remote author to verify.
      if (only?.size === 0) return members
      const rows = await account.listings()
      if (!current() || !account.current() || !present(rows, project, source)) return new Map<string, string>()
      for (const target of pins) {
        if (target.thread === source.thread || (only && !only.has(target.thread))) continue
        const request = ask.safeParse({ source, target, project, enrollment: direction === "from" ? directionId(project, source, target) : directionId(project, target, source), direction }).data
        if (!request || !current() || !allowed(endpoint, request, source, account) || !present(rows, project, target)) continue
        if (target.device === source.device) {
          const title = local.get(target.thread)
          if (title !== undefined && allowed(endpoint, request, target, account)) members.set(target.thread, title)
        } else if (!local.has(target.thread)) {
          const result = await contact(request, current).catch(() => undefined)
          const peer = found.safeParse(result).data
          if (peer && account.current() && allowed(endpoint, request, source, account)) {
            members.set(target.thread, peer.title)
            verified?.(target.thread, peer.recipient)
          }
          // Do not issue a cursor past mail we could not check after a disconnection.
          if (!peer && result !== "access" && direction === "to") return new Map<string, string>()
        }
      }
      const latest = new Map(endpoint.placements(grant.threadId).map(p => [p.thread, p]))
      for (const p of pins) if (!matches(latest.get(p.thread), p)) members.delete(p.thread)
      if (!account.current()) members.clear()
      return members
    },
    async send(grant, message, current, recipient) {
      // The recipient may have revoked and re-enabled the same direction since discovery.
      if (!recipient) return "access"
      const pins = endpoint.placements(grant.threadId)
      const source = pins.find(p => p.thread === grant.threadId)
      const target = pins.find(p => p.thread === message.to)
      if (!source || !target || source.device === target.device) return "access"
      const request = ask.safeParse({ source, target, project: grant.projectId, enrollment: directionId(grant.projectId, source, target), direction: "from", recipient, message }).data
      if (!request) return "access"
      const result = await contact(request, current).catch(() => "unknown")
      return receipt.safeParse(result).data ?? "unknown"
    },
  }
}
