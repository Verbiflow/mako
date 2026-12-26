import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { z } from "zod"
import { attempt, laterOf, retained, sampler, scoreCard } from "./lib/scorecard-compare.ts"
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
assert.match(at(31).error ?? "", /the watcher's answer may never have reached it/, "an owner still asking the approval the watcher answered is the watcher's miss")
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
assert.equal(at(38).outcome, "applied", "an answer made while the owner's link blips goes through")
assert.deepEqual(replayed.raw.links.filter((each) => each.item === 38 && each.link === "owner").map((each) => each.did), ["freeze", "down", "up"], "the owner's link froze, dropped and came back")
assert.match(replayed.raw.table, /\| owner relinks \|/, "the table has the owner-relink column")
assert.ok(replayed.raw.links.some((each) => each.did === "freeze") && replayed.raw.links.some((each) => each.did === "cut"), "the links were cut and stalled")
assert.ok(replayed.raw.retained.length > 0 && replayed.raw.retained.length < samples.length, "the report keeps some samples and not others")
console.log(`the raw comparison's ${bytes.length} bytes match the golden, over ${FIXTURES.length} items`)

// What's read once each raw sample is made: its `later`, for every sample, passes included.
const all = replayed.later.samples
const records = laterOf(all)
assert.equal(records.length, samples.length, "every sample has its later record")
/** A later part that was read, failing the test if it failed. */
const read = <T extends object>(part: T | { error: string } | undefined): T | undefined => {
  assert.ok(!(part && "error" in part), `a later part failed: ${JSON.stringify(part)}`)
  return part
}
const held = (n: number) => {
  const record = all[n - 1]!.later?.held
  assert.ok(record && !("error" in record), `item ${n}'s held comparison was made`)
  return record
}
assert.deepEqual(held(1), { owner: { revision: 10, epoch: "epoch-1" }, watcher: { revision: 10, epoch: "epoch-1" }, lastMs: 40, complete: true }, "a watcher that holds the owner's revision late is waited for, and compared then")
assert.equal(held(2).complete, false, "an item the watcher still draws less of once it holds the revision differs then too")
assert.equal(held(3).complete, true, "one that matched once the watcher held the revision is complete then")
assert.equal(held(29).behind, true, "a watcher on another epoch never holds the owner's revision")
assert.equal(held(29).watcher?.epoch, "epoch-2")

// Two desks the raw comparison found different are read again until they draw the same, and that's timed.
const settle = (n: number) => {
  const record = all[n - 1]!.later?.settle
  assert.ok(record && !("error" in record), `item ${n} was read again`)
  return record
}
assert.equal(all[0]!.later?.settle, undefined, "an item that didn't differ isn't read again")
assert.deepEqual({ ms: settle(20).ms, reads: settle(20).reads.map((read) => read.same) }, { ms: 500, reads: [false, false, true] }, "a watcher that draws the item on its third read is timed from the raw sample")
assert.deepEqual(settle(20).reads[0], { ms: 0, owner: { revision: 200, epoch: "epoch-1" }, watcher: { revision: 200, epoch: "epoch-1" }, same: false }, "each read says what each desk held")
assert.equal(settle(3).ms, 0, "one already the same is so at its first read")
assert.equal(settle(2).ms, undefined, "one never the same says so")
assert.match(settle(2).diff ?? "", /^text2 at /, "and how they still differ")
assert.ok(settle(2).reads.at(-1)!.ms >= 30_000, "after 30 s of reads")

// Where the words part, from what the raw comparison read: past ids, and only for an item whose words differ.
assert.equal(all[2]!.later?.wordsDiff, undefined, "the same words under other ids part nowhere")
assert.match(String(all[19]!.later?.wordsDiff), /^reply20 at \d+ of /, "a reply whose words differ says where they part")
assert.ok(!String(all[19]!.later?.wordsDiff).includes('"id"'), "past its ids")
// The raw comparison stops at the first family whose words differ, so it never read item 28's reply, which isn't JSON;
// reading it after fails there, and the raw sample has no error.
assert.match(JSON.stringify(all[27]!.later?.wordsDiff), /"error":".*JSON/, "a family that can't be read fails in its later part")
assert.equal(samples[27]!.error, undefined, "and leaves the raw sample without an error")

// Each desk's state, read right after the raw sample, says whether it's of what was compared.
const state = (n: number) => {
  const record = all[n - 1]!.later?.state
  assert.ok(record && !("error" in record), `item ${n}'s state was read`)
  return record
}
assert.deepEqual(state(1).matchesRaw, { owner: true, watcher: true }, "a state of the drawing compared says so")
assert.deepEqual({ revision: state(1).owner?.revision, epoch: state(1).owner?.epoch }, { revision: 10, epoch: "epoch-1" }, "with the revision and epoch it's of")
assert.deepEqual(state(20).matchesRaw, { owner: true, watcher: false }, "a state of a later drawing says it isn't of what was compared")
assert.equal(all[5]!.later?.state, undefined, "an item whose raw comparison read nothing has no state to match")

// An image item's bytes are read again once the two desks drew it the same, and only then.
assert.deepEqual(all[10]!.later?.image, { owner: { kind: "inline", sha256: "same", size: 10 }, watcher: { kind: "inline", sha256: "same", size: 10 }, complete: true }, "an image that converged has its bytes read again")
assert.equal(all[11]!.later?.image && "complete" in all[11]!.later.image && all[11]!.later.image.complete, false, "other bytes are still other bytes")
assert.equal(all[0]!.later?.image, undefined, "an item that isn't an image has none")

// The exchanges each desk returns are compared place by place, read right after the raw sample.
assert.deepEqual(all[1]!.later?.exchangesDiffer, { owner: { revision: 20, epoch: "epoch-1" }, watcher: { revision: 20, epoch: "epoch-1" }, ids: ["request-2", "request-3"] }, "an exchange that holds other contents, and one only the watcher returns, are said")
assert.deepEqual(read(all[0]!.later?.exchangesDiffer)?.ids, [], "the same exchanges part nowhere")

// Each read after a raw sample refused in turn: the raw part is the golden's bytes, so no sample's raw fields, error or
// pass count moved, and the report is still made, with the failure in the later part.
for (const op of ["status", "items", "state", "media", "exchanges"]) {
  const refused = await replay({ sampler, scoreCard, retained }, FIXTURES.map((each) => ({ ...each, refuseLater: { op } })))
  assert.equal(`${JSON.stringify(refused.raw, null, 1)}\n`, golden, `a refused ${op} after the raw sample leaves the raw comparison's bytes as they were`)
  const report = JSON.parse(JSON.stringify({ card: refused.raw.card, table: refused.raw.table, samples: retained(refused.later.samples), later: laterOf(refused.later.samples) }))
  assert.deepEqual(report.samples, JSON.parse(golden).retained, `the report keeps the same raw samples with ${op} refused`)
  assert.equal(report.later.length, samples.length, `and a later record for every sample with ${op} refused`)
  // Each sample that asked it after its raw sample says so; one that didn't ask (a watcher never caught up) has nothing to say.
  const asked = new Set(refused.later.asks.filter((each) => each.op === op).map((each) => each.item))
  assert.ok(asked.size > 0, `${op} was asked after a raw sample`)
  refused.later.samples.forEach((sample, index) => assert.equal(JSON.stringify(sample.later).includes(`${op}: the stand-in refuses it once the raw sample is made`), asked.has(index + 1), `item ${index + 1}'s later record says the refused ${op} if it asked it`))
}
// What the owner's host holds is read once, outside every sample; a read that fails is said in its place in the report.
const ownerHeld = await attempt(() => replayed.later.owner.ask("held", { conversation: "conversation-main" }))
assert.deepEqual(ownerHeld, { error: "owner held: the stand-in has no such op" }, "a failed read of what the owner holds is said, not thrown")
assert.doesNotThrow(() => JSON.stringify({ card: replayed.raw.card, ownerHeld, samples: retained(all), later: laterOf(all), table: replayed.raw.table }), "and the report is still made")
console.log("what's read after each raw sample is said in its later record, and a failed read there leaves the raw comparison and the report's raw samples as they were")
