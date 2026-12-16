import { createHmac, randomUUID } from "node:crypto"
import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "../base/host-client.js"
import type { ThreadRef } from "@mako/sessions"
import type { MethodTable } from "../base/methods.js"
import type { CloudAccount } from "../contracts/cloud-account.js"
import type { LiveSummary } from "../contracts/live-conversations.js"
import type { SessionReview } from "../contracts/sync-status.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { archivedByKeys, liveArchiveKeys } from "../contracts/thread-lifecycle.js"
import { realNativePath, type ThreadStore } from "../threads/index.js"

interface ReviewSources {
  account(): CloudAccount | undefined
  owner(): string | undefined
  enrollment(): string | undefined
  store(): ThreadStore | null
  summaries(): LiveSummary[]
  native(): readonly ThreadRef[]
  hidden(): ReadonlySet<string>
  moving(thread: ThreadId): boolean
  changed(): void
}

/** The desk asks once on opening and once on confirmation. Keep no second inventory or reusable approval. */
export function declareSessionReview(methods: MethodTable, sources: ReviewSources): void {
  const lifetime = randomUUID()
  const review = () => {
    const client = hostClient()
    if (client.startsWith(GATEWAY_CLIENT) || hostSocketCall()?.sessionProof) return
    const view = sources.account()
    const state = view?.state
    const owner = sources.owner()
    const enrollment = sources.enrollment()
    const store = sources.store()
    if (!store || !store.writable || !owner || !enrollment || !view?.cloud || state?.status !== "signed-in" ||
      state.kept === "fixture" || state.device.kind !== "desktop" || state.connection !== "connected") return
    const { account, device } = state
    const destination = { account: account.id, device: device.id, email: account.email, cloud: view.cloud }
    const scope = JSON.stringify([client, owner, enrollment, destination, device.createdAt, account.entitlements])
    const live = new Map(sources.summaries().map(summary => [summary.session.id, summary]))
    const hidden = sources.hidden()
    const records = new Map<string, ThreadRef | null>()
    for (const ref of sources.native()) {
      const key = JSON.stringify([ref.harness, ref.nativeId])
      records.set(key, records.has(key) ? null : ref)
    }
    const row = (candidate: ReturnType<ThreadStore["reviewCandidates"]>[number]) => {
      const summary = live.get(candidate.conversation)
      if (!summary || summary.elsewhere || summary.copy || summary.via || summary.accountListed || summary.hasSignInHold ||
        summary.hasSessionQuestions || summary.hasCompactionRecovery || summary.folderHold || summary.waitingOn ||
        archivedByKeys(liveArchiveKeys(summary), hidden, undefined) || sources.moving(candidate.thread) ||
        (candidate.parent && sources.moving(candidate.parent.thread))) return
      const ref = records.get(JSON.stringify([candidate.harness, candidate.native]))
      if (!ref || ref.sessionId !== candidate.session || ref.threadId !== candidate.thread ||
        ref.archived || ref.copyOnly || ref.nativeArchived || ref.locked || ref.active || ref.parentNativeId ||
        ref.parent?.thread !== candidate.parent?.thread || ref.parent?.session !== candidate.parent?.session ||
        summary.parent?.thread !== candidate.parent?.thread || summary.parent?.session !== candidate.parent?.session ||
        (summary.threadId && summary.threadId !== candidate.thread) || (summary.sessionId && summary.sessionId !== candidate.session) ||
        ref.nativeAgent || ref.childOf || ref.heldBy || ref.clientCopy || ref.lineage?.length ||
        (ref.identity && ref.identity !== candidate.native) ||
        (candidate.path && candidate.path !== ref.path && candidate.path !== realNativePath(ref.path)) ||
        (summary.threadPath && (candidate.origin === "new" || summary.threadPath !== ref.path)) || summary.nativePaths?.some(path => path !== ref.path)) return
      const { session, createdAt } = summary
      if (session.status === "running" || session.status === "starting" || session.harness !== candidate.harness ||
        session.nativeId !== candidate.native || summary.nativeIds?.some(id =>
          id.provider !== candidate.harness || id.nativeId !== candidate.native)) return
      const fields = { session: candidate.session, title: candidate.title || session.title || "Untitled Session",
        folder: session.cwd, harness: session.harness, createdAt }
      const choice = createHmac("sha256", lifetime).update(JSON.stringify([scope, candidate, fields, session.title,
        summary.epoch, summary.revision, summary.threadPath, summary.nativePaths, summary.nativeIds,
        ref.path, ref.updatedAt, ref.revision, ref.bytes, ref.title, ref.cwd])).digest("hex")
      return { ...fields, choice }
    }
    return { store, destination, owner, row }
  }

  methods.handle("mako:review-sessions", (): SessionReview | null => {
    const current = review()
    if (!current) return null
    const sessions = current.store.reviewCandidates(current.owner).flatMap(candidate => current.row(candidate) ?? [])
    return { ...current.destination, sessions: sessions.sort((a, b) => b.createdAt - a.createdAt) }
  })
  methods.handle("mako:confirm-sessions", (choices: string[]) => {
    const current = review()
    if (!current || !current.store.confirmSessions(current.owner, choices, candidate => current.row(candidate)?.choice)) return false
    sources.changed()
    return true
  })
}
