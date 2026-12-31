import { useEffect, useSyncExternalStore } from "react"
import type { MediaCheck, MediaConfirmation } from "@mako/host/contracts/turn-media"
import type { MediaCandidate } from "@mako/sessions/turn-media"
import { imageReadPoint, noteSavedPage, whenImageAvailable } from "./transcript-media"
import { resolveBatches, type TranscriptFileSource } from "./transcript-owner"
import { getMako, hasBridge } from "@/lib/bridge"

/**
 * What the host made of the files a turn's records name (`MediaCheck`),
 * asked once per tick however many turns render, and kept. The host keeps
 * its answer by call and path, so a reopened conversation is answered from
 * there, not the disk. A finished call's answer stands; a running call's
 * file may not exist yet, so its "not yet" is asked again as the call
 * moves on (its check changes when it ends) or after a few seconds.
 */
type MediaAnswer = MediaConfirmation | undefined

const PENDING_MS = 3_000
const MAX_KEPT = 20_000
const MAX_BATCH = 200

interface SavedAnswer {
  answer: MediaConfirmation
  at: number
  retry?: ReturnType<typeof imageReadPoint>
}
const kept = new Map<string, SavedAnswer>()
const inFlight = new Set<string>()
const asking = new Map<string, { source: TranscriptFileSource; items: [string, MediaCheck][] }>()
const listeners = new Map<string, Set<() => void>>()
let scheduled = false

/** The check a candidate needs, or undefined for one whose bytes the call returned. */
export function mediaCheck(candidate: MediaCandidate): MediaCheck | undefined {
  if (!candidate.path || candidate.evidence === "attached") return undefined
  const check: MediaCheck = { callId: candidate.callId, path: candidate.path, evidence: candidate.evidence }
  if (candidate.startedAt !== undefined) check.startedAt = Math.round(candidate.startedAt)
  if (candidate.endedAt !== undefined) check.endedAt = Math.round(candidate.endedAt)
  if (candidate.digest) check.digest = candidate.digest
  if (candidate.pageDigest) check.pageDigest = candidate.pageDigest
  return check
}

const groupOf = (source: TranscriptFileSource) => JSON.stringify([source.liveId, source.threadPath, source.owner?.generation])
const keyOf = (group: string, check: MediaCheck) => JSON.stringify([group, check.callId, check.path, check.evidence, check.digest, check.pageDigest, check.endedAt])

function fresh(entry: SavedAnswer | undefined, now: number): boolean {
  return !!entry && ((!entry.retry && entry.answer.kind !== "pending") || now - entry.at < PENDING_MS)
}

function request(source: TranscriptFileSource, group: string, check: MediaCheck, key: string): void {
  if (inFlight.has(key)) return
  inFlight.add(key)
  let batch = asking.get(group)
  if (!batch) asking.set(group, (batch = { source, items: [] }))
  batch.items.push([key, check])
  if (scheduled) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    const batches = [...asking.values()]
    asking.clear()
    resolveBatches(batches, MAX_BATCH, send)
  })
}

async function send(source: TranscriptFileSource, batch: [string, MediaCheck][], current: boolean): Promise<void> {
  const remote = source.owner?.remote ? source.liveId : undefined
  const point = remote ? imageReadPoint(remote) : undefined
  let answers: readonly MediaConfirmation[] = []
  try {
    if (current && hasBridge()) {
      const checks = batch.map(([, check]) => check)
      answers = remote ? await getMako().liveTurnMedia(remote, checks) : await getMako().resolveTurnMedia(checks)
    }
  } catch {
    answers = []
  }
  const at = Date.now()
  batch.forEach(([key, check], index) => {
    inFlight.delete(key)
    kept.delete(key)
    const answer = answers[index] ?? { kind: "dropped", reason: "Mako couldn't check it" }
    if (answer.kind === "kept") noteSavedPage(source, answer.media)
    const retry = !answers[index] || answer.kind === "pending" || (check.evidence === "embedded" && answer.kind === "dropped")
    kept.set(key, { answer, at, retry: retry ? point : undefined })
    for (const listener of listeners.get(key) ?? []) listener()
  })
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
}

/**
 * Each check's answer, in order; undefined while it is first asked. The
 * same array comes back while no answer changes. With `ask` false it only
 * reads what the host already answered, asking nothing.
 */
export function useMediaAnswers(source: TranscriptFileSource, checks: readonly (MediaCheck | undefined)[], ask = true): readonly MediaAnswer[] {
  const group = groupOf(source)
  const keys = checks.map((check) => (check ? keyOf(group, check) : ""))
  const signature = keys.join("\u0001")
  const answers = useSyncExternalStore(
    (listener) => {
      const subscribed = keys.filter(Boolean)
      const sets = subscribed.map((key) => {
        let set = listeners.get(key)
        if (!set) listeners.set(key, (set = new Set()))
        set.add(listener)
        return set
      })
      return () => sets.forEach((set, index) => {
        set.delete(listener)
        if (!set.size) listeners.delete(subscribed[index]!)
      })
    },
    () => {
      const now = Date.now()
      const found: MediaAnswer[] = keys.map((key, index) => {
        if (!key) return undefined
        const entry = kept.get(key)
        if (ask && !source.owner?.unavailable && !fresh(entry, now)) request(source, group, checks[index]!, key)
        return entry?.answer
      })
      return remembered(signature, found)
    },
  )
  useEffect(() => {
    if (!ask || !source.liveId || !source.owner?.remote) return
    const liveId = source.liveId
    const stops = signature.split("\u0001").flatMap(key => {
      const entry = kept.get(key)
      if (!entry?.retry) return []
      return [whenImageAvailable(liveId, entry.retry, () => {
        if (kept.get(key) === entry) forgetAnswer(key)
      })]
    })
    return () => stops.forEach(stop => stop())
  }, [answers, ask, signature, source.liveId, source.owner])
  return answers
}

function forgetAnswer(key: string) {
  kept.delete(key)
  for (const listener of listeners.get(key) ?? []) listener()
}

export function recheckEmbed(source: TranscriptFileSource, check: MediaCheck) {
  forgetAnswer(keyOf(groupOf(source), check))
}

/** One array per signature and answers, so a snapshot that didn't change is the same object. */
const last = new Map<string, readonly MediaAnswer[]>()
function remembered(signature: string, answers: MediaAnswer[]): readonly MediaAnswer[] {
  const previous = last.get(signature)
  if (previous && previous.length === answers.length && previous.every((answer, index) => answer === answers[index])) return previous
  last.delete(signature)
  last.set(signature, answers)
  while (last.size > 2_000) last.delete(last.keys().next().value!)
  return answers
}

/** Only a person's confirmation sends files. An interrupted save has an unknown outcome. */
export async function pageBundle(conversation: string, version: string, action: "review" | "save") {
  try {
    return await getMako().pageBundle(conversation, version, action)
  } catch {
    return { kind: action === "save" ? "unknown" as const : "unavailable" as const }
  }
}
