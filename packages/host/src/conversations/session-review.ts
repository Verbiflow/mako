import { createHmac, randomUUID } from "node:crypto"
import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "../base/host-client.js"
import type { ReaderPlace, ThreadRef } from "@mako/sessions"
import { hostLog } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import type { CloudAccount } from "../contracts/cloud-account.js"
import type { LiveSummary } from "../contracts/live-conversations.js"
import type { SessionReview } from "../contracts/sync-status.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { archivedByKeys, liveArchiveKeys, threadArchiveKey } from "../contracts/thread-lifecycle.js"
import type { ThreadStore } from "../threads/index.js"
import { reviewFork } from "./fork-review.js"
import { reviewLaunch } from "./live-journal.js"
import { reviewReaders, standaloneRecord, type RecordProof } from "./native-review.js"

type Failure = "candidate" | "eligibility" | "revision" | "launch" | "provider" | "primary" | "shared"
type History = Awaited<ReturnType<typeof reviewFork>>
type Candidate = ReturnType<ThreadStore["reviewCandidates"]>[number]

interface ReviewSources {
  place: ReaderPlace
  journalRoot: string
  account(): CloudAccount | undefined
  owner(): string | undefined
  enrollment(): string | undefined
  store(): ThreadStore | null
  summaries(): LiveSummary[]
  waitForReview(id: string): Promise<void> | undefined
  reviewRevision(summary: LiveSummary): number | undefined
  native(): readonly ThreadRef[]
  hidden(): ReadonlySet<string>
  moving(thread: ThreadId): boolean
  changed(): void
}

/** The desk asks once on opening and once on confirmation. Keep no second inventory or reusable approval. */
export function declareSessionReview(methods: MethodTable, sources: ReviewSources): void {
  const lifetime = randomUUID()
  // A short-lived comparison explains a refusal on this host. It cannot
  // validate a choice. Keep only keyed digests, separate from the signing key.
  const diagnosticKey = randomUUID()
  const digest = (value: string) => createHmac("sha256", diagnosticKey).update(value).digest("hex")
  const recent = new Map<string, Map<string, string>>()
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
    const row = (candidate: Candidate) => {
      const summary = live.get(candidate.conversation)
      const count = candidate.records.length
      if (!summary || summary.elsewhere || summary.copy || summary.via || summary.accountListed || summary.hasSignInHold ||
        (summary.hasSessionQuestions && !candidate.split && !candidate.forkSource) || summary.hasCompactionRecovery || summary.folderHold || summary.waitingOn ||
        archivedByKeys(liveArchiveKeys(summary), hidden, undefined) || sources.moving(candidate.thread) ||
        (candidate.source && sources.moving(candidate.source)) || (candidate.parent && sources.moving(candidate.parent.thread)) ||
        summary.parent?.thread !== candidate.parent?.thread || summary.parent?.session !== candidate.parent?.session ||
        (summary.threadId && summary.threadId !== candidate.thread) || (summary.sessionId && summary.sessionId !== candidate.session) ||
        summary.nativePaths?.length !== count || summary.nativeIds?.length !== count) return
      const { session, createdAt } = summary
      if (candidate.pairing && createdAt !== (candidate.forkSource ? candidate.pairing.createdAt : candidate.pairing.sourceAt)) return
      if (session.status === "running" || session.status === "starting") return
      const originals: { ref: ThreadRef; locator: Candidate["records"][number] }[] = []
      for (const record of candidate.records) {
        const ref = records.get(JSON.stringify([record.harness, record.native]))
        if (!ref || ref.sessionId !== candidate.session || ref.threadId !== candidate.thread || !standaloneRecord(ref) ||
          ref.parent?.thread !== candidate.parent?.thread || ref.parent?.session !== candidate.parent?.session ||
          !summary.nativePaths.includes(ref.path) || !summary.nativeIds.some(id =>
            id.provider === ref.harness && id.nativeId === ref.nativeId)) return
        if (record.alternate && [record.path, record.alternate.path].some(path => hidden.has(threadArchiveKey({ kind: "file", path })))) return
        originals.push({ ref, locator: record })
      }
      const active = originals.find(({ ref }) => ref.harness === session.harness && ref.nativeId === session.nativeId)
      if (!active || (summary.threadPath && summary.threadPath !== active.ref.path)) return
      return { originals, summary, session, createdAt }
    }
    const checked = (candidate: Candidate, proofs: RecordProof[] | undefined, failed?: Set<string>, inherited?: readonly string[]) => {
      const reject = (category: Failure) => {
        failed?.add(category)
        return undefined
      }
      const current = row(candidate)
      if (!current) return reject("eligibility")
      if (!proofs || proofs.length !== current.originals.length) return reject("provider")
      const { originals, summary, session, createdAt } = current
      const revision = sources.reviewRevision(summary)
      if (revision === undefined) return reject("revision")
      const launch = reviewLaunch(sources.journalRoot, summary, candidate.session, candidate.origin === "new",
        originals.map(({ ref }) => ref), Boolean(candidate.split), revision, candidate.forkSource?.conversation)
      if (!launch) return reject("launch")
      for (const [i, { ref, locator }] of originals.entries()) {
        const failure = proofs[i]!.mismatch(ref, locator)
        if (failure) return reject(failure)
      }
      const evidence = originals.map(({ ref }, i) => [proofs[i]!.evidence, ref.path, ref.updatedAt, ref.revision, ref.bytes, ref.title, ref.cwd])
      const fields = { session: candidate.session, title: candidate.title || session.title || "Untitled Session",
        folder: session.cwd, harness: session.harness, createdAt }
      if (Boolean(inherited) !== Boolean(candidate.forkSource)) return reject("launch")
      const choice = candidate.session + "." + createHmac("sha256", lifetime).update(JSON.stringify([scope, candidate, fields, session.title, launch, evidence, inherited,
        summary.epoch, revision, summary.threadPath, summary.nativePaths, summary.nativeIds])).digest("hex")
      const { revision: threadRevision, relations, ...placement } = candidate
      return { item: { ...fields, choice }, parts: {
        client, account: [owner, enrollment, destination, device.createdAt, account.entitlements],
        placement, threadRevision, relations, display: [fields, session.title], launch: [launch, inherited],
        native: proofs.map(proof => proof.evidence), catalog: evidence.map(entry => entry.slice(1)),
        epoch: summary.epoch, revision, bindings: [summary.threadPath, summary.nativePaths, summary.nativeIds],
      } }
    }
    return { store, destination, owner, row, scope, checked }
  }

  // Provider reads can yield. Rebuild every local check afterward and verify file stamps inside the write lock.
  // The Session prefix narrows the reads only. The MAC still covers every field and the exact account.
  const prepare = async (choices?: string[], failed?: Set<string>) => {
    const initial = review()
    if (!initial) return
    const selected = choices && new Set(choices.map(choice => choice.split(".", 1)[0]))
    if (selected && (!selected.size || selected.size !== choices?.length)) return
    const readers = reviewReaders(sources.place)
    const proofs = new Map<string, RecordProof[]>()
    const forks: Candidate[] = []
    const prepareLaunch = async (candidate: Candidate) => {
      const row = initial.row(candidate)
      if (!row) {
        failed?.add("eligibility")
        return false
      }
      const checked: RecordProof[] = []
      for (const { ref, locator } of row.originals) {
        const proof = await readers.check(ref, locator)
        if (!proof) {
          failed?.add("provider")
          return false
        }
        checked.push(proof)
      }
      proofs.set(candidate.conversation, checked)
      return true
    }
    try {
      for (const candidate of initial.store.reviewCandidates(initial.owner)) {
        if (selected && !selected.delete(candidate.session)) continue
        if (!await prepareLaunch(candidate) || !candidate.forkSource) continue
        if (await prepareLaunch(candidate.forkSource)) forks.push(candidate)
      }
      if (selected?.size) failed?.add("candidate")
    } finally {
      readers.close()
    }
    // Even idle parents post roster revisions off-thread. Let outstanding
    // commits finish before rechecking every input and taking the write lock.
    await Promise.all([...proofs.keys()].map(id => sources.waitForReview(id)))
    const histories = new Map<string, History>()
    for (const fork of forks) {
      const history = await reviewFork(sources.journalRoot, fork.forkSource!.conversation, fork.conversation, fork.session)
      if (!history) failed?.add("launch")
      histories.set(fork.conversation, history)
    }
    return { store: initial.store, scope: initial.scope, proofs, histories }
  }
  const recheck = (prepared: Awaited<ReturnType<typeof prepare>>) => {
    const current = prepared && review()
    if (!current || prepared.scope !== current.scope || prepared.store !== current.store) return
    return { ...current, checked: (candidate: Candidate, failed?: Set<string>) => {
      const proof = prepared.proofs.get(candidate.conversation)
      const source = candidate.forkSource
      if (!source) return current.checked(candidate, proof, failed)
      const history = prepared.histories.get(candidate.conversation)
      const original = current.checked(source, prepared.proofs.get(source.conversation), failed)
      if (!history || !original || history.parent !== source.conversation || history.session !== candidate.session) {
        failed?.add("launch")
        return
      }
      const checked = current.checked(candidate, proof, failed, [original.item.choice, history.evidence])
      if (history.current()) return checked
      failed?.add("launch")
      return undefined
    } }
  }
  methods.handle("mako:review-sessions", async (): Promise<SessionReview | null> => {
    const current = recheck(await prepare())
    if (!current) return null
    const sessions = current.store.reviewCandidates(current.owner).flatMap(candidate => {
      const result = current.checked(candidate)
      if (!result) return []
      if (!recent.size) setTimeout(() => recent.clear(), 5 * 60_000).unref()
      if (recent.size >= 256) recent.delete(recent.keys().next().value!)
      recent.set(digest(result.item.choice), new Map(Object.entries(result.parts).map(([key, value]) =>
        [key, digest(JSON.stringify([key, value]))])))
      return result.item
    })
    return { ...current.destination, sessions: sessions.sort((a, b) => b.createdAt - a.createdAt) }
  })
  methods.handle("mako:confirm-sessions", async (choices: string[]) => {
    // Keep the refusal stage local. Never log a choice, Session or account identifier.
    const changed = new Set<string>()
    const refuse = (reason: string) => {
      hostLog("sessions", "local review needs a fresh selection", { reason, ...(changed.size && { changed: [...changed].sort().join(",") }) })
      return false
    }
    const prepared = await prepare(choices, changed)
    if (!prepared) return refuse("review unavailable or selection invalid")
    const current = recheck(prepared)
    if (!current) return refuse("account, enrollment or store changed during review")
    if (changed.size || prepared.proofs.size !== choices.length + prepared.histories.size) return refuse("selected Session or native record unavailable")
    const submitted = new Map(choices.map(choice => [choice.split(".", 1)[0], choice]))
    let verified = 0
    const saved = current.store.confirmSessions(current.owner, choices, candidate => {
      const choice = submitted.get(candidate.session)
      if (!choice) return
      submitted.delete(candidate.session)
      const checked = current.checked(candidate, changed)
      if (!checked) return
      verified++
      if (checked.item.choice !== choice) {
        const prior = recent.get(digest(choice))
        if (prior) for (const [key, value] of Object.entries(checked.parts))
          if (prior.get(key) !== digest(JSON.stringify([key, value]))) changed.add(key)
      }
      return checked.item.choice
    })
    if (submitted.size) changed.add("candidate")
    if (!saved) return refuse(verified === choices.length ? "selection changed since review" : "final Session check failed")
    sources.changed()
    return true
  })
}
