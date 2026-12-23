// A client making the same call, arguments and all, over and over is named once a minute by method and count; a long read's parts, pages read one after another, other subjects and an ordinary pace are not.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { RepeatedCalls } from "@mako/host/transport/repeated-calls"

const said: HostLogLine[] = []
const stop = followHostLog((line) => { if (line.scope === "rpc") said.push(line) })
const calls = new RepeatedCalls({ windowMs: 10_000, limit: 40 })
let now = 1_000_000
for (let n = 0; n < 200; n++) calls.note("desktop", "mako:live-read", ["c-1", { kind: "part", record: "r", offset: n }], undefined, now)
for (let n = 0; n < 39; n++) calls.note("desktop", "mako:live-read", ["c-2", { kind: "snapshot" }], undefined, now += 250)
for (let n = 0; n < 90; n++) calls.note("desktop", "mako:live-read", ["c-3", { kind: "earlier", token: "t", before: { blocks: 0, base: 7000 - 80 * n } }], undefined, now += 50)
assert.equal(said.length, 0, "a long read's parts, pages one after another and fewer calls than the limit say nothing")
now += 11_000
for (let n = 0; n < 45; n++) calls.note("desktop", "mako:live-read", ["c-2", { kind: "snapshot" }], `call-${n}`, now += 200)
assert.equal(said[0]?.fields?.correlationId, undefined)
assert.equal(said.length, 1, "the same read 40 times within ten seconds is said once")
assert.deepEqual([said[0]!.message, said[0]!.fields?.client, said[0]!.fields?.channel, said[0]!.fields?.subject], ["a client keeps making the same call", undefined, "mako:live-read", undefined])
for (let n = 0; n < 45; n++) calls.note("desktop", "mako:live-read", ["c-2", { kind: "snapshot" }], undefined, now += 200)
assert.equal(said.length, 1, "while it lasts, at most once a minute")
now += 61_000
for (let n = 0; n < 40; n++) calls.note("desktop", "mako:live-read", ["c-2", { kind: "snapshot" }], undefined, now += 100)
assert.equal(said.length, 2, "and again a minute later")

// A long argument counts by its length and its ends, not hashed whole: every host call is noted.
const big = (fill: string) => ["c-4", { files: [{ name: "a", base64: fill.repeat(8 * 1024 * 1024) }] }]
const whole = (args: unknown[]) => createHash("sha256").update(JSON.stringify(args)).digest("base64")
let noted = 0
let hashed = 0
// Alternating, so a busy machine slows both alike.
for (let round = 0; round < 6; round++) {
  const args = big(String(round))
  let started = performance.now()
  whole(args)
  hashed += performance.now() - started
  started = performance.now()
  calls.note("desktop", "mako:machine-slot-take", args, undefined, now += 1)
  noted += performance.now() - started
}
assert.ok(noted * 10 < hashed, `noting an 8 MB call costs a tenth of hashing it at most (${noted.toFixed(1)} ms against ${hashed.toFixed(1)} ms)`)
const before = said.length
for (let n = 0; n < 40; n++) calls.note("desktop", "mako:machine-slot-take", big(n % 2 ? "x" : "y"), undefined, now += 10)
assert.equal(said.length, before, "long arguments that differ are different calls")
for (let n = 0; n < 40; n++) calls.note("desktop", "mako:machine-slot-take", big("z"), undefined, now += 10)
assert.equal(said.length, before + 1, "and the same long one forty times is a repeat")
stop()
console.log(`PASS: a client repeating one call is named by method and count, once a minute; an 8 MB call is noted in ${(noted / 6).toFixed(2)} ms, hashed whole in ${(hashed / 6).toFixed(1)} ms`)
