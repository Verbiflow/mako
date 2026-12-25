import assert from "node:assert/strict"
import { earlyStops } from "./lib/scorecard-fin.ts"

// `--fin` stops the owner's device partway through the run. Its ending then must not end the run as one that lost a
// device, and the run's cleanup must count what that stop answered rather than ask a device that's gone again.
const stops = earlyStops()
assert.equal(stops.stopped("owner"), false, "a device not stopped yet is one whose ending is a loss")
assert.equal(stops.answer("owner"), undefined, "and its cleanup asks it to stop")

let asked = 0
const answer = { left: ["a folder"], done: true }
const first = await stops.stop("owner", async () => {
  asked++
  return answer
})
assert.deepEqual(first, answer)
assert.equal(stops.stopped("owner"), true, "stopped by the run, its ending isn't a loss")
assert.equal(stops.stopped("watcher"), false, "and the other device's still is")
assert.deepEqual(await stops.answer("owner"), answer, "the cleanup counts what its stop said it left")
const again = await stops.stop("owner", async () => {
  asked++
  return null
})
assert.deepEqual(again, answer, "a second stop answers what the first did")
assert.equal(asked, 1, "and asks the device once")
console.log("scorecard fin: a device the run stopped partway isn't lost, and its one stop's answer is what its cleanup counts")
