import assert from "node:assert/strict"
import { peer, spawned } from "./lib/scorecard-peer.ts"

// A scorecard device that ends while the driver is between asks (a crash, its own stop, a dropped link) must fail the
// driver's next ask at once: one that never settles holds the driver forever, and its cleanup never runs.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const settled = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise.then(() => "answered", (error: Error) => `refused: ${error.message}`), sleep(ms).then(() => "pending")])

// Says it's ready, answers one ask, and exits 200 ms later.
const device = `
  process.stdout.write(JSON.stringify({ ev: "ready", at: Date.now(), platform: process.platform }) + "\\n")
  process.stdin.once("data", (line) => process.stdout.write(JSON.stringify({ id: JSON.parse(line).id, value: 1 }) + "\\n"))
  setTimeout(() => process.exit(0), 200)
`
const it = await peer("device", spawned(process.execPath, ["-e", device]))
assert.equal(await it.ask("clock"), 1, "a live device answers")
assert.equal(await it.gone, "exited 0", "the device ended")
const late = await settled(it.ask("status"), 2_000)
assert.match(late, /^refused: device exited 0/, `an ask after the device ended is refused at once, not left ${late}`)

// An ask pending as the device ends is refused too.
const quiet = await peer("quiet", spawned(process.execPath, ["-e", device.replace(/process\.stdin.*\n/, "process.stdin.resume()\n")]))
const pending = await settled(quiet.ask("status"), 2_000)
assert.match(pending, /^refused: quiet exited 0 before answering status/, `an ask pending as the device ends is refused, not ${pending}`)

console.log("scorecard peer: an ask sent after its device ended, or pending as it ended, is refused at once")
