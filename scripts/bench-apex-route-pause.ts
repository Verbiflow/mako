import { ROUTE_STILL_MS, draftAsks, routeWanted, type DraftMoment } from "../src/lib/apex-route-chip.ts"

/**
 * How many utility-model calls a new Thread's draft makes as it's typed, at the composer's old pause (600 ms) and its
 * pause now (`ROUTE_STILL_MS`), on scripted typing: no window and no model. Each draft is typed a key at a time with
 * a key every 90–400 ms (median ~180 ms, about 55 words a minute), a short gap between words, a pause to think after
 * some words, and now and then a few keys taken back and typed again. Two typists: fluent (a pause to think after
 * 12% of words, 0.8–4 s) and hesitant (also a 0.5–1.5 s hesitation after a quarter of words). The host keeps an
 * answer for the same words ten minutes, so its model calls are the distinct words a draft asks about. Not a check:
 * numbers for a person to read.
 *
 *   npx tsx --tsconfig tsconfig.app.json scripts/bench-apex-route-pause.ts [--drafts 2000] [--seed 7]
 */
const args = process.argv.slice(2)
const arg = (name: string, fallback: number) => Number(args[args.indexOf(`--${name}`) + 1]) || fallback
const DRAFTS = arg("drafts", 2_000)
let seed = arg("seed", 7)

/** A small seeded generator (mulberry32), so a run can be repeated. */
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
}
const between = (low: number, high: number) => low + (high - low) * random()
/** A key's gap: mostly near 180 ms, sometimes slower. */
const keyGap = () => Math.min(400, Math.max(90, 180 * Math.exp((random() - 0.5) * 0.9)))

const WORDS = "fix the search index rebuild so query latency stays under budget and add a test for cold start on the billing webhook retry path in mobile apps crash when launching after update docs page for release notes".split(" ")
const apexes = [{ conversation: "c-search", description: "Search: the index, its rebuilds and query speed." }]
const wanted = (text: string) => routeWanted(text, apexes)

interface Typist {
  name: string
  /** How often a word is followed by a hesitation of 0.5–1.5 s. */
  hesitates: number
}
const TYPISTS: readonly Typist[] = [{ name: "fluent", hesitates: 0 }, { name: "hesitant", hesitates: 0.25 }]

function typeDraft(typist: Typist): DraftMoment[] {
  const words = Array.from({ length: Math.round(between(8, 30)) }, () => WORDS[Math.floor(random() * WORDS.length)]!)
  const moments: DraftMoment[] = []
  let at = 0
  let text = ""
  const key = (next: string) => {
    text = next
    moments.push({ at, text })
    at += keyGap()
  }
  words.forEach((word, index) => {
    for (const letter of `${index ? " " : ""}${word}`) key(text + letter)
    // A slip: a few keys taken back and typed again.
    if (random() < 0.05) {
      const back = Math.min(word.length, 1 + Math.floor(random() * 3))
      for (let n = 0; n < back; n += 1) key(text.slice(0, -1))
      for (const letter of word.slice(-back)) key(text + letter)
    }
    at += between(0, 250)
    if (random() < typist.hesitates) at += between(500, 1_500)
    // A pause to think, more often at the end of a clause.
    if (random() < 0.12) at += between(800, 4_000)
  })
  return moments
}

/** A count over every draft: its mean, median, 90th percentile and most. */
interface Spread {
  mean: number
  median: number
  p90: number
  max: number
}

function summary(counts: readonly number[]): Spread {
  const sorted = [...counts].sort((a, b) => a - b)
  return {
    mean: Math.round((counts.reduce((sum, each) => sum + each, 0) / counts.length) * 100) / 100,
    median: sorted[Math.floor(sorted.length / 2)]!,
    p90: sorted[Math.floor(sorted.length * 0.9)]!,
    max: sorted.at(-1)!,
  }
}

const results: Record<string, Spread> = {}
for (const typist of TYPISTS) {
  const drafts = Array.from({ length: DRAFTS }, () => typeDraft(typist))
  const words = drafts.map((draft) => draft.at(-1)!.text.split(" ").length)
  console.log(`${typist.name}: ${DRAFTS} scripted drafts, ${summary(words).median} words median (${Math.min(...words)}–${Math.max(...words)})`)
  for (const stillMs of [600, ROUTE_STILL_MS]) {
    const calls = drafts.map((draft) => new Set(draftAsks(draft, stillMs, wanted).map((text) => text.toLowerCase().replace(/\s+/g, " "))).size)
    const stats = summary(calls)
    results[`${typist.name} ${stillMs} ms`] = stats
    console.log(`  still ${String(stillMs).padStart(5)} ms: utility calls per draft mean ${stats.mean}, median ${stats.median}, p90 ${stats.p90}, max ${stats.max}`)
  }
}
if (args.includes("--json")) console.log(JSON.stringify({ drafts: DRAFTS, results }))
