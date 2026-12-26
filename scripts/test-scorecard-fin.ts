import assert from "node:assert/strict"
import type { JsonValue } from "@mako/host/contracts/json"
import { earlyStops, firstHost } from "./lib/scorecard-fin.ts"

// `--fin` stops the owner's device partway through the run. Its ending then must not end the run as one that lost a
// device, and the run's cleanup must count what that stop answered rather than ask a device that's gone again.
// The driver's own wiring of it (`--stop-owner-early`) is `test-scorecard-fin-driver.ts`'s.

// A test's deadline, not the driver's: a wait that never ends fails here rather than holding the run open.
setTimeout(() => {
  console.error("scorecard fin: still running after a minute, so a wait in it never ended")
  process.exit(1)
}, 60_000).unref()
const stops = earlyStops()
assert.equal(stops.stopped("owner"), false, "a device not stopped yet is one whose ending is a loss")
assert.equal(stops.answer("owner"), undefined, "and its cleanup asks it to stop")

let asked = 0
let answerStop: (value: JsonValue | null) => void = () => undefined
const answer = { left: ["a folder"], done: true }
const first = stops.stop("owner", () => {
  asked++
  return new Promise((resolve) => void (answerStop = resolve))
})
// The device can end as soon as it's asked, before its answer is read: the driver looks at this as it ends.
assert.equal(stops.stopped("owner"), true, "stopped by the run, its ending isn't a loss, while its stop is still under way")
assert.equal(stops.stopped("watcher"), false, "and the other device's still is")
assert.equal(stops.answer("watcher"), undefined, "nor has the other device's stop been answered: its cleanup asks it")
const pending = stops.answer("owner")
assert.ok(pending, "the cleanup waits for the stop under way")
answerStop(answer)
assert.deepEqual(await first, answer)
assert.deepEqual(await pending, answer, "and counts what it said it left")
const again = await stops.stop("owner", async () => {
  asked++
  return null
})
assert.deepEqual(again, answer, "a second stop answers what the first did")
assert.equal(asked, 1, "and asks the device once")

// Each device is its own: another stopped early answers what its own stop did.
const watcherAnswer = { left: [], done: false }
assert.deepEqual(await stops.stop("watcher", async () => watcherAnswer), watcherAnswer)
assert.equal(stops.stopped("watcher"), true, "the watcher, stopped by the run, isn't lost either")
assert.deepEqual(await stops.answer("watcher"), watcherAnswer, "its cleanup counts its own stop's answer")
assert.deepEqual(await stops.answer("owner"), answer, "and the owner's is still the owner's")
// `--stop-owner-early` stops the owner once its host has started: a device that starts none fails the run, saying why,
// rather than leave it waiting.
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5))
const hosts = new Set<number>()
const starting = new Promise<void>(() => undefined)
const found = firstHost({ name: "owner", hosts }, starting, 5_000, tick)
hosts.add(4_242)
assert.equal(await found, 4_242, "its host, once it has one")
await assert.rejects(firstHost({ name: "owner", hosts: new Set() }, Promise.reject(new Error("its harness is missing")), 5_000, tick), /the owner's device started no host: its harness is missing/, "a start that failed first says why")
await assert.rejects(firstHost({ name: "owner", hosts: new Set() }, Promise.resolve(), 5_000, tick), /the owner's device started no host: its start finished without one/, "as does one that finished without a host")
await assert.rejects(firstHost({ name: "owner", hosts: new Set() }, starting, 50, tick), /the owner's device started no host within 0.05 s/, "and one still starting fails once its time is up")

console.log("scorecard fin: a device the run stopped partway isn't lost, from the moment it's asked, its one stop's answer is what its cleanup counts, and one that starts no host fails the wait for it")
