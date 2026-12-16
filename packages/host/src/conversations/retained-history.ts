import { RETAINED_MS, RETAINED_SESSIONS, retainedTarget, type RetainedAnswer, type RetainedTarget } from "@mako/protocol/retained-history"
import type { ListedSession, ReportedSession } from "@mako/protocol/thread-listing"
import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { LiveHistoryChunk, LiveHistoryRead } from "../contracts/live-history.js"
import type { ReadingStatus } from "../contracts/sync-status.js"
import type { CloudAccount } from "../usage/index.js"
import { peerGrant, type PeerHistoryAccess } from "./peer-history-access.js"
import { retainedBody, retainedDigest } from "./retained-pages.js"

interface Sources {
  cloud?: Pick<CloudAccount, "sessionEnrollment" | "sessionAccount" | "retainedHistory">
  access(): PeerHistoryAccess | undefined
  reported(): readonly ReportedSession[] | undefined
  listed(): Iterable<ListedSession>
  read(id: string, input: LiveHistoryRead): Promise<LiveHistoryChunk>
  stopping: AbortSignal
}

type Status = Extract<RetainedAnswer, { kind: "status" }>

/** A receipt belongs to the account, enrollment and listing which acknowledged it. Never replay an uncertain write. */
export class ReadingPublisher {
  readonly #sources: Sources
  #held?: { enrollment: string; status: Status }
  #checking?: Promise<RetainedAnswer | undefined>
  #unsupported?: string
  #pending = false
  #fullUntil = 0
  readonly #checked = new Map<string, string>()

  constructor(sources: Sources) {
    this.#sources = sources
  }

  #scope() {
    const { cloud, stopping } = this.#sources
    const state = cloud?.sessionAccount?.().state
    const enrollment = cloud?.sessionEnrollment?.()
    if (stopping.aborted || !enrollment || !cloud?.retainedHistory || state?.status !== "signed-in" ||
        state.kept === "fixture" || state.connection !== "connected" || state.device.kind !== "desktop") return
    return { account: state.account.id, device: state.device.id, enrollment, send: cloud.retainedHistory }
  }

  async settings(account: string, device: string, change?: { on: boolean; previous: string | null }): Promise<ReadingStatus | null> {
    const scope = this.#scope()
    if (!scope || scope.account !== account || scope.device !== device) return null
    if (this.#checking) {
      if (change) return null
      await this.#checking
      return this.#status(scope.enrollment)
    }
    this.#held = undefined
    this.#checking = scope.send(change ? { kind: "choose", account, device, ...change } : { kind: "status", account, device })
      .finally(() => { this.#checking = undefined })
    const answer = await this.#checking
    if (this.#scope()?.enrollment !== scope.enrollment) return null
    this.#unsupported = !answer || answer.kind === "unavailable" ? scope.enrollment : undefined
    if (answer?.kind !== "status") return null
    this.#held = { enrollment: scope.enrollment, status: answer }
    if (change) this.#checked.clear()
    if (change || !answer.on) this.#fullUntil = 0
    const status = this.#status(scope.enrollment)
    // An explicit check lets the owner try again after another desktop freed space.
    this.#fullUntil = 0
    return status
  }

  #status(enrollment: string) {
    if (this.#scope()?.enrollment !== enrollment || this.#held?.enrollment !== enrollment) return null
    const { on, version, held } = this.#held.status
    return { on, version, count: held.length, full: Date.now() < this.#fullUntil }
  }

  #current(target: RetainedTarget, enrollment: string, local: ReportedSession | undefined, checked?: string) {
    if (!local || local.move || local.capture || local.activityAt !== target.activityAt || local.changedAt !== target.changedAt || local.generation !== target.generation ||
        local.conversation !== target.conversation || (local.state !== "idle" && local.state !== "failed")) return
    const access = this.#sources.access()
    const summary = access?.summary(target.conversation)
    if (!summary || summary.elsewhere || summary.via) return
    if (target.displayRevision !== undefined &&
        (target.displayRevision !== local.displayRevision || target.displayRevision !== summary.revision)) return
    // Unchanged Sessions need no journal queries. Every actual read still needs a fresh grant.
    const stamp = JSON.stringify([target, summary.epoch, summary.revision])
    if (stamp === checked) return
    const grant = peerGrant(target.conversation, access)
    if (!grant || grant.enrollment !== enrollment || grant.session !== target.session || grant.thread !== target.thread ||
        (grant.generation ?? 1) !== target.generation || grant.harness !== target.harness || grant.nativeId !== target.nativeId) return
    return stamp
  }

  async look() {
    this.#pending = false
    const scope = this.#scope()
    if (!scope || this.#checking || this.#unsupported === scope.enrollment) return
    const { account, device, enrollment, send } = scope
    if (this.#held?.enrollment !== enrollment) {
      this.#checked.clear()
      this.#fullUntil = 0
      await this.settings(account, device)
    }
    const held = this.#held
    if (!held || held.enrollment !== enrollment || !held.status.on || !held.status.version || Date.now() < this.#fullUntil) return
    const targets = [...this.#sources.listed()].flatMap(row => {
      const target = retainedTarget(row)
      return target?.owner === device && Date.parse(target.activityAt) >= Date.now() - RETAINED_MS ? [target] : []
    }).sort((a, b) => Date.parse(b.activityAt) - Date.parse(a.activityAt)).slice(0, RETAINED_SESSIONS)
    const active = new Set(targets.map(target => target.session))
    for (const id of this.#checked.keys()) if (!active.has(id)) this.#checked.delete(id)
    const reported = new Map(this.#sources.reported()?.map(row => [row.session, row]))
    const valid = () => this.#held === held && this.#scope()?.enrollment === enrollment
    let remaining = 4
    for (const target of targets) {
      const stamp = this.#current(target, enrollment, reported.get(target.session), this.#checked.get(target.session))
      if (!stamp) continue
      if (!remaining--) {
        this.#pending = true
        break
      }
      const current = () => valid() && this.#current(target, enrollment, this.#sources.reported()?.find(row => row.session === target.session)) === stamp
      if (!current()) return
      const body = await retainedBody(account, target, input => {
        if (!current()) throw new Error("The reading permission changed.")
        return this.#sources.read(target.conversation, input)
      }).catch(() => undefined)
      if (!current()) return
      if (!body) {
        // A page that cannot be represented must not starve the rest of the list.
        this.#checked.set(target.session, stamp)
        continue
      }
      const digest = retainedDigest(body)
      const receipt = held.status.held.find(item => item.session === target.session && item.listedAt === target.listedAt)
      if (receipt?.digest !== digest) {
        // Reconcile a lost reply by status before deciding whether any upload remains.
        const result = await send({ account, device, kind: "put", consent: held.status.version, body, previous: receipt?.digest ?? null })
          .catch(() => undefined)
        if (!valid()) return
        if (result?.kind !== "saved" || result.digest !== digest || result.session !== target.session || result.listedAt !== target.listedAt) {
          if (result?.kind === "full") {
            // Don't resend the same body on every listing. Reconsider when a known copy expires.
            this.#fullUntil = Math.min(...targets.map(row => Date.parse(row.activityAt))) + RETAINED_MS + 1
          } else {
            this.#held = undefined
            this.#pending = !result || result.kind === "changed"
          }
          return
        }
        held.status.held = held.status.held.filter(item => item.session !== target.session)
        held.status.held.push(result)
      }
      this.#checked.set(target.session, stamp)
    }
  }

  pending() { return this.#pending }
}

export function declareReadingSettings(methods: MethodTable, publisher: ReadingPublisher, look: () => void) {
  methods.handle("mako:reading-settings", async (account: string, device: string, change?: { on: boolean; previous: string | null }) => {
    if (hostClient().startsWith(GATEWAY_CLIENT) || hostSocketCall()?.sessionProof) return null
    const status = await publisher.settings(account, device, change)
    if (status?.on) look()
    return status
  })
}
