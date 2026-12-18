import { GATEWAY_CLIENT, hostClient, hostCorrelation } from "../base/host-client.js"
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
export interface HistorySource {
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
  successes: number
  failures: number
  seen: Set<string>
  failed: Set<string>
  suppressed: number
}
const samples = new WeakMap<Owner, Samples>()
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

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
  const now = performance.now()
  let bucket = samples.get(owner)
  if (!bucket) {
    bucket = { until: 0, successes: 0, failures: 0, seen: new Set(), failed: new Set(), suppressed: 0 }
    samples.set(owner, bucket)
  }
  if (now >= bucket.until) {
    bucket.until = now + 60_000
    bucket.successes = bucket.failures = 0
    bucket.seen.clear()
    bucket.failed.clear()
  }
  const lane = [route, page, mode, depth > 0].join("/")
  const recovered = success && bucket.failed.delete(lane)
  const key = [lane, reading.stage, reading.source, reading.outcome, reading.reason, recovered].join("/")
  if (bucket.seen.has(key) || (success ? bucket.successes >= 12 : bucket.failures >= 24)) {
    bucket.suppressed++
    return
  }
  bucket.seen.add(key)
  if (success) bucket.successes++
  else {
    bucket.failures++
    bucket.failed.add(lane)
  }
  const correlation = hostCorrelation()
  // null prevents hostLog from supplying an unchecked inbound correlation.
  hostLog("history", "owner history", {
    op: "host.live-read", correlationId: correlation?.length === 36 && UUID.test(correlation) ? correlation : null,
    route, page, mode, depth, stage: reading.stage, outcome: reading.outcome, reason: reading.reason,
    source: reading.source, items: reading.items, goneMs: reading.goneMs, elapsedMs: Math.round(now - started),
    ...recovered && { afterFailure: true },
    suppressed: bucket.suppressed,
  })
  bucket.suppressed = 0
}
