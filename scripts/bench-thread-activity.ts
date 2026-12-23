import { randomUUID } from "node:crypto"
import { parseArgs } from "node:util"
import type { ThreadRef } from "@mako/sessions"
import { deriveActivity, indexActivityRefs } from "@mako/host/threads/activity"
import type { ProviderActivitySession } from "@mako/host/threads/harnesses"

/**
 * What one reconcile of the harnesses' activity costs the host's loop: `npm run bench:thread-activity`.
 *
 * The catalog reconciles within 250 ms of any store write (`RECONCILE_MS`), so with Fins writing it runs up to four
 * times a second. Each probed session the catalog has no exact identity for (a session not catalogued yet, or one a
 * probe names by a prefix of its id) was looked for in every catalogued row, so a reconcile cost the probes' misses
 * times the catalog: one held a person's host 793 ms (6,000 rows). The world here is that catalog: `--refs` rows over
 * five harnesses, and `--probes` probed sessions of which `--hits` are catalogued exactly, the rest misses. It prints
 * one JSON line and exits 1 when the median reconcile is over `--budget-ms`.
 */
const { values } = parseArgs({
  options: {
    refs: { type: "string", default: "6000" },
    probes: { type: "string", default: "300" },
    hits: { type: "string", default: "30" },
    runs: { type: "string", default: "40" },
    "budget-ms": { type: "string", default: "5" },
  },
})
const HARNESSES = ["claude", "codex", "cursor", "grok", "opencode"]
const refCount = Number(values.refs)
const probeCount = Number(values.probes)
const hitCount = Math.min(Number(values.hits), probeCount)

const refs: ThreadRef[] = Array.from({ length: refCount }, (_, at) => {
  const harness = HARNESSES[at % HARNESSES.length]!
  const nativeId = randomUUID()
  return { harness, nativeId, path: `/Users/someone/.${harness}/sessions/${nativeId}.jsonl` }
})
const probes = new Map<string, ProviderActivitySession[]>()
for (let at = 0; at < probeCount; at++) {
  const harness = HARNESSES[at % HARNESSES.length]!
  // A hit names a catalogued session by its whole id; a miss names one the catalog doesn't list.
  const nativeId = at < hitCount ? refs.find((ref, index) => ref.harness === harness && index % 97 === at % 97)?.nativeId ?? randomUUID() : randomUUID()
  const list = probes.get(harness) ?? []
  list.push({ nativeId, status: "open" })
  probes.set(harness, list)
}

const index = indexActivityRefs(refs)
const reconcile = () => deriveActivity({
  index,
  probes: probes.entries(),
  writes: new Map(),
  heldElsewhere: () => false,
  heldHere: () => false,
  previous: new Map(),
  now: Date.now(),
})
// Warm: the first runs compile it.
for (let at = 0; at < 5; at++) reconcile()
const times: number[] = []
let found = 0
for (let at = 0; at < Number(values.runs); at++) {
  const started = performance.now()
  found = reconcile().size
  times.push(performance.now() - started)
}
times.sort((left, right) => left - right)
const median = times[Math.floor(times.length / 2)]!
const indexStarted = performance.now()
indexActivityRefs(refs)
const indexMs = performance.now() - indexStarted
const budget = Number(values["budget-ms"])
console.log(JSON.stringify({ refs: refCount, probes: probeCount, hits: hitCount, found, medianMs: Number(median.toFixed(3)), maxMs: Number(times.at(-1)!.toFixed(3)), indexMs: Number(indexMs.toFixed(1)), budgetMs: budget }))
if (median > budget) {
  console.error(`a reconcile took ${median.toFixed(1)} ms at the median, over its ${budget} ms budget`)
  process.exit(1)
}
