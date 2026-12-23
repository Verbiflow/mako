import { GATEWAY_CLIENT, hostClient } from "../base/host-client.js"
import { hostLog, hostLogKept } from "../base/host-log.js"
import type { HistoryCursorError } from "../contracts/history-pages.js"
import type { LiveHistoryRead } from "../contracts/live-history.js"
import type { LiveHistoryReader } from "./live-history-reader.js"
import type { PeerHistoryAccess } from "./peer-history-access.js"

type Owner = LiveHistoryReader | (() => PeerHistoryAccess | undefined)
export type GateReason = "access-unavailable" | "unplaced" | "unlisted" | "thread-unpublished" | "session-unpublished" |
  "journal-unpublished" | "archived" | "execution-away" | "native-owner" | "path-target" | "path-mode" | "path-loop" |
  "path-placement" | "path-identity" | "path-generation" | "path-edge" | "grant-changed"

export type ViewLoss = "loaded" | "released" | "idle" | "memory" | "replaced" | "roster-replaced"
export type ProofMiss = ViewLoss | "scope" | "mask" | "boundary" | "cold" | "current" | "paged" | "missing" |
  "untracked" | "mark-lost" | "changed" | "identity" | "base" | "revision" | "multipart" | "ineligible"
export interface HistorySource {
  proofMiss?: ProofMiss
  /** Why a head asked to start a proof got none. The viewer's next head then starts a fresh copy. */
  headMiss?: ProofMiss
  proofFrom?: ViewLoss
  storageOnly?: true
  source?: "resident" | "cold" | "rechecked" | "retained" | "prior-roster" | "native"
}

type Reading = HistorySource & {
  stage: "owner.read" | "owner.delivery" | "owner.access" | "owner.recheck"
  outcome: "ready" | "returned" | "refused" | "failed" | "expired" | "empty"
  reason: GateReason | HistoryCursorError["facts"]["reason"] | ViewLoss | "unknown-view" | "wrong-view" |
    "record" | "read" | "busy" | "native-changed" | "roster-only" | "page-limit" | "absent" | "unchanged" | "single" | "multipart"
  goneMs?: number
  items?: number
}

// Keep counters with the reader or the host's access function. No timer, per-client
// state or retained correlation. The next sample includes the calls it coalesced.
interface Samples {
  until: number
  misses: number
  successes: number
  failures: number
  seen: Set<string>
  failed: Set<string>
  suppressed: number
}
const samples = new WeakMap<Owner, Samples>()

export function historyReading(owner: Owner, input: LiveHistoryRead, started: number, reading: Reading) {
  if (!hostLogKept()) return
  const success = reading.outcome === "ready" || reading.outcome === "returned"
  if (success && input.kind === "part") return
  const client = hostClient()
  const route = client.startsWith("gateway:desktop:") ? "desktop" : client.startsWith(GATEWAY_CLIENT) ? "gateway" : "local"
  if (success && route === "local") return
  const page = input.kind === "snapshot" ? "head" : input.kind
  const mode = input.kind === "part" ? "part" : "passive" in input && input.passive ? input.passive : "foreground"
  const depth = "via" in input ? input.via?.length ?? 0 : 0
  const why = input.kind === "snapshot" ? input.why : undefined
  const now = performance.now()
  let bucket = samples.get(owner)
  if (!bucket) {
    bucket = { until: 0, misses: 0, successes: 0, failures: 0, seen: new Set(), failed: new Set(), suppressed: 0 }
    samples.set(owner, bucket)
  }
  if (now >= bucket.until) {
    bucket.until = now + 60_000
    bucket.misses = bucket.successes = bucket.failures = 0
    bucket.seen.clear()
    bucket.failed.clear()
  }
  const lane = [route, page, mode, depth > 0].join("/")
  const recovered = success && bucket.failed.delete(lane)
  const key = [lane, reading.stage, reading.source, reading.outcome, reading.reason, reading.proofFrom, reading.headMiss, reading.storageOnly, recovered, why].join("/")
  // Reserve four of the twelve ready lines for the exact calls that could
  // lose older pages, even when ordinary heads have already coalesced.
  if (success && reading.proofMiss) {
    if (++bucket.misses > 4) {
      bucket.suppressed++
      return
    }
  } else {
    if (bucket.seen.has(key) || (success ? bucket.successes >= 8 : bucket.failures >= 24)) {
      bucket.suppressed++
      return
    }
    bucket.seen.add(key)
    if (success) bucket.successes++
    else {
      bucket.failures++
      bucket.failed.add(lane)
    }
  }
  hostLog("history", "owner history", {
    op: "host.live-read",
    route, page, mode, depth, why, stage: reading.stage, outcome: reading.outcome, reason: reading.reason,
    source: reading.source, proofMiss: reading.proofMiss, headMiss: reading.headMiss, proofFrom: reading.proofFrom, storageOnly: reading.storageOnly,
    items: reading.items, goneMs: reading.goneMs, elapsedMs: Math.round(now - started),
    ...recovered && { afterFailure: true },
    suppressed: bucket.suppressed,
  })
  bucket.suppressed = 0
}
