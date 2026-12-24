import assert from "node:assert/strict"
import { connect, createServer, type Server } from "node:net"
import { createInterface } from "node:readline"
import { z } from "zod"
import { accepted, connected, peer, spawned, watchSilence } from "./lib/scorecard-peer.ts"

// The scorecard driver's side of a device and the device's side of its port (scripts/scorecard-sync.ts).
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** How `promise` has settled within `ms`: answered, refused (and why), or still pending. */
const settled = <T>(promise: Promise<T>, ms: number) => {
  let timer: NodeJS.Timeout | undefined
  const waited = new Promise<string>((resolve) => void (timer = setTimeout(() => resolve("pending"), ms)))
  return Promise.race([promise.then(() => "answered", (error: Error) => `refused: ${error.message}`), waited]).finally(() => clearTimeout(timer))
}
const AddressSchema = z.object({ port: z.number() })
/** The port `server` listens on. */
const portOf = (server: Server) => AddressSchema.parse(server.address()).port
const freePort = () => new Promise<number>((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const port = portOf(server)
    server.close(() => resolve(port))
  })
})

// A device that says it's ready, answers its first ask, and exits once that answer is out.
const device = (answers = "process.stdin.once") => `
  process.stdout.write(JSON.stringify({ ev: "ready", at: Date.now(), platform: process.platform }) + "\\n")
  ${answers}("data", (line) => process.stdout.write(JSON.stringify({ id: JSON.parse(String(line).split("\\n")[0]).id, value: 1 }) + "\\n", () => process.exit(0)))
`

// A device that ends while the driver is between asks (a crash, its own stop, a dropped link) must fail the driver's
// next ask at once: one that never settles holds the driver forever, and its cleanup never runs.
const it = await peer("device", spawned(process.execPath, ["-e", device()]))
assert.equal(await it.ask("clock"), 1, "a live device answers")
assert.equal(await it.gone, "exited 0", "the device ended")
const late = await settled(it.ask("status"), 2_000)
assert.match(late, /^refused: device exited 0/, `an ask after the device ended is refused at once, not left ${late}`)

// An ask pending as the device ends is refused too.
const quiet = await peer("quiet", spawned(process.execPath, ["-e", "process.stdout.write(JSON.stringify({ ev: 'ready' }) + '\\n'); process.stdin.once('data', () => process.exit(0))"]))
const pending = await settled(quiet.ask("status"), 2_000)
assert.match(pending, /^refused: quiet exited 0 before answering status/, `an ask pending as the device ends is refused, not ${pending}`)

// The driver pings a device it isn't asking anything, so the device never takes its silence for a driver gone.
const pinged = await peer("pinged", spawned(process.execPath, ["-e", device()]), { pingMs: 20 })
assert.equal(await settled(pinged.gone, 2_000), "answered", "a device the driver asks nothing still hears from it")

// A device that never says it's ready is given up on, not waited for forever.
const mute = spawned(process.execPath, ["-e", "process.stdin.resume()"])
assert.match(await settled(peer("mute", mute, { readyWithinMs: 200 }), 2_000), /^refused: mute wasn't ready in 0.2 s/, "a device that's never ready is given up on")
assert.equal(await settled(mute.exited, 2_000), "answered", "and its input closed, which ends it")

// Something else listening on a device's port that never speaks: the driver gives up on it, having said nothing to it.
let heard = 0
const silent = createServer((socket) => socket.on("data", (chunk) => void (heard += chunk.length)))
const silentPort = await new Promise<number>((resolve) => silent.listen(0, "127.0.0.1", () => resolve(portOf(silent))))
const reached = await settled(connected(silentPort, "run1", { withinMs: 300 }).then((channel) => peer("device", channel)), 2_000)
assert.match(reached, /^refused: .*said nothing in 0.3 s/, `a listener that never speaks is given up on, not ${reached}`)
assert.equal(heard, 0, "and the driver wrote nothing to it")
silent.close()

// A device's port: it says its run first, and takes only the driver that says the same run back. Another run's driver
// is turned away without writing anything, and so is a connection that never answers; the device keeps listening.
const port = await freePort()
const taken = accepted(port, "runA", { confirmWithinMs: 200 })
assert.match(await settled(connected(port, "runB", { withinMs: 2_000 }), 3_000), /^refused: port \d+: it isn't run runB's device/, "another run's driver is turned away")
// A client that reads the device's run and never answers.
const mumbler = connect({ port, host: "127.0.0.1" }).on("error", () => undefined)
await sleep(400)
assert.equal(await settled(taken, 50), "pending", "a driver that never says its run isn't taken either")
const channel = await connected(port, "runA")
channel.output.write(`${JSON.stringify({ id: 1, op: "clock" })}\n`)
const device_ = await taken
assert.ok(device_, "a driver came")
const first = await new Promise<string>((resolve) => createInterface({ input: device_.input }).once("line", resolve))
assert.deepEqual(JSON.parse(first), { id: 1, op: "clock" }, "the right driver is taken, and its first command arrives whole")
device_.input.destroy()
mumbler.destroy()

// A device stopped with its driver (Ctrl-Z stops them together) hasn't heard its driver's silence while it was stopped:
// resumed, it waits for the driver's next ping rather than ending at once. Stopped here by blocking the event loop.
let fell = 0
const watch = watchSilence(300, () => void fell++, { tickMs: 50 })
const blocked = Date.now() + 600
while (Date.now() < blocked);
await sleep(150)
assert.equal(fell, 0, "time a device spent stopped isn't its driver's silence")
watch.heard()
await sleep(150)
assert.equal(fell, 0, "and what it hears restarts the count")
await sleep(400)
assert.equal(fell, 1, "while a silence it was running through ends it, once")

console.log("scorecard peer: a device's asks are refused once it has ended; it's pinged while idle; one never ready, or a port that never says its run, is given up on without a word to it; a device takes only its own run's driver; it counts as silence only time it ran through")
