import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { z } from "zod"
import { retained, sampler, scoreCard } from "./lib/scorecard-compare.ts"
import { FIXTURES, replay } from "./lib/scorecard-replay.ts"

// The scorecard's raw comparison of an item on two desks, pinned byte for byte.
//
// Fixed device answers go through the comparison in scripts/lib/scorecard-compare.ts on a fake clock
// (scripts/lib/scorecard-replay.ts): every sample before the report filters it, the progress lines, what it asked of
// each desk and did to each link, the card, its table and the samples the report keeps. They're written as JSON and
// compared with the golden file, recorded when the comparison moved out of scripts/scorecard-sync.ts unchanged. What
// the scorecard adds after an item's raw sample must leave these bytes as they are.
//
//   npx tsx scripts/test-scorecard-raw.ts            compare with the golden
//   npx tsx scripts/test-scorecard-raw.ts --update   write it again, to review its diff
const { values } = parseArgs({ options: { update: { type: "boolean", default: false } } })
const GOLDEN = fileURLToPath(new URL("./fixtures/scorecard-raw/golden.json", import.meta.url))

const replayed = await replay({ sampler, scoreCard, retained }, FIXTURES)
const bytes = `${JSON.stringify(replayed.raw, null, 1)}\n`
if (values.update) {
  writeFileSync(GOLDEN, bytes)
  console.log(`wrote ${GOLDEN}`)
  process.exit(0)
}
const golden = readFileSync(GOLDEN, "utf8")
if (bytes !== golden) {
  let at = 0
  while (at < bytes.length && bytes[at] === golden[at]) at++
  assert.fail(`the raw comparison's bytes differ from the golden at ${at} of ${golden.length}/${bytes.length}: golden …${golden.slice(Math.max(0, at - 200), at + 200)} | now …${bytes.slice(Math.max(0, at - 200), at + 200)}`)
}

// What the fixtures stand for, so a golden recorded from a comparison that skipped one of them can't pass for it.
const { samples } = replayed.raw
assert.equal(samples.length, FIXTURES.length, "one sample per fixture")
const at = (n: number) => samples[n - 1]!
assert.equal(at(1).complete, true, "two desks that draw the same are complete")
assert.equal(at(2).sameWords, false, "words that differ are said")
assert.equal(at(2).watcherAt.at(-1), undefined, "a marker never drawn has no time")
assert.equal(at(3).sameWords, true, "the same words under other ids are said")
assert.equal(at(4).complete, null, "an owner that draws none of the family leaves it unknown")
assert.equal(at(5).ownerTurn, "failed", "a failed owner turn is said")
assert.match(at(6).error ?? "", /live-prompt|call/, "a refused prompt is the sample's error")
assert.equal("openMs" in at(7), true, "the open time's key stays, undefined, when neither desk opened one")
assert.equal(at(7).openMs, undefined)
assert.notEqual(at(8).openMs, undefined, "one desk that opened one gives its open time")
assert.equal(at(11).complete, true, "the same image bytes are complete")
assert.equal(at(12).complete, false, "other bytes are not")
assert.equal(at(13).complete, false, "an owner that loads no bytes is not")
assert.match(at(15).error ?? "", /media/, "a refused image read is the sample's error")
assert.notEqual(at(17).writeMs, undefined, "an approval answered from the watcher has its write time")
assert.match(at(18).error ?? "", /never drew the approval/)
assert.match(at(19).error ?? "", /never its approval/)
assert.deepEqual(Object.keys(at(20)).filter((key) => key === "diff" || key === "sameWords"), ["diff", "sameWords"], "a difference says where, then whether only ids differ")
assert.match(at(22).error ?? "", /never settled/)
assert.equal(at(28).sameWords, false)
assert.match(at(31).error ?? "", /the watcher's answer never reached it/, "an owner still asking the approval the watcher answered is the watcher's miss")
assert.equal(at(31).ownerTurn, undefined)
assert.equal(at(32).outcome, "applied", "an answer written while the link is down goes through once it's up")
assert.ok(replayed.raw.links.some((each) => each.item === 32 && each.did === "down") && replayed.raw.links.some((each) => each.item === 32 && each.did === "up"), "the link was kept down, then let up")
assert.notEqual(at(33).writeMs, undefined, "a question answered from the watcher has its write time once the owner holds it")
assert.match(at(34).error ?? "", /^the watcher's write: /, "a refused write is the sample's error")
assert.match(at(35).error ?? "", /never drew the question/)
assert.equal(at(36).outcome, "applied")
assert.equal(at(36).writeMs, undefined, "an answer the owner never holds has no write time")
const card = z.array(z.object({ kind: z.string(), writes: z.array(z.unknown()) }).loose()).parse(replayed.raw.card)
const writes = (kind: string) => card.find((row) => row.kind === kind)?.writes.length
assert.equal(writes("watcher-send"), 3, "the card lists each disturbed write")
assert.ok(replayed.raw.links.some((each) => each.did === "freeze") && replayed.raw.links.some((each) => each.did === "cut"), "the links were cut and stalled")
assert.ok(replayed.raw.retained.length > 0 && replayed.raw.retained.length < samples.length, "the report keeps some samples and not others")
console.log(`the raw comparison's ${bytes.length} bytes match the golden, over ${FIXTURES.length} items`)
