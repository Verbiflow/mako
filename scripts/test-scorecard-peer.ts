import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect, createServer, Socket, type Server } from "node:net"
import { createInterface } from "node:readline"
import { z } from "zod"
import { HostCallTimeoutError } from "@mako/host/contracts/host-connection"
import { accepted, boundedCall, connected, connectFailure, peer, spawned, watchSilence } from "./lib/scorecard-peer.ts"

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

// A device says each newer revision its desk holds, with the epoch that numbered it: the driver keeps them in order,
// a new epoch's lower revision included, and a line that isn't one is only said.
const revised = await peer("revised", spawned(process.execPath, ["-e", `
  const say = (line, then) => process.stdout.write(JSON.stringify(line) + "\\n", then)
  say({ ev: "ready", at: 0, platform: process.platform })
  say({ ev: "revision", conversation: "c", revision: 3, epoch: "e1", at: 100 })
  say({ ev: "revision", conversation: "c", revision: 1, epoch: "e2", at: 150 })
  say({ ev: "revision", conversation: "c", revision: "four", at: 160 })
  process.stdin.once("data", (line) => say({ id: JSON.parse(String(line).split("\\n")[0]).id, value: 1 }, () => process.exit(0)))
`]))
assert.equal(await revised.ask("clock"), 1, "a device that said its revisions answers")
assert.deepEqual(revised.revisions.get("c"), [{ revision: 3, epoch: "e1", at: 100 }, { revision: 1, epoch: "e2", at: 150 }], "each revision is kept with its epoch, in order")
await revised.gone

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
// is turned away without writing anything, and so is a connection that answers another run, or never answers; the
// device keeps listening, and a driver that never comes is given up on.
let port = 0
const taken = accepted(0, "runA", { confirmWithinMs: 200, listening: (drawn) => void (port = drawn) })
while (!port) await sleep(5)
assert.match(await settled(connected(port, "runB", { withinMs: 2_000 }), 3_000), /^refused: port \d+: it isn't run runB's device/, "another run's driver is turned away")
// A client that reads the device's run and answers with another.
const liar = connect({ port, host: "127.0.0.1" }).on("error", () => undefined)
liar.once("data", () => liar.write(`${JSON.stringify({ run: "runB" })}\n`))
const liarClosed = new Promise((resolve) => liar.once("close", resolve))
// A client that reads the device's run and never answers.
const mumbler = connect({ port, host: "127.0.0.1" }).on("error", () => undefined)
mumbler.resume()
const mumblerClosed = new Promise((resolve) => mumbler.once("close", resolve))
assert.equal(await settled(liarClosed, 1_000), "answered", "a client that answers another run is closed")
assert.equal(await settled(mumblerClosed, 1_000), "answered", "and one that never answers, once it has had its time")
assert.equal(await settled(taken, 50), "pending", "and neither is taken")
// Two of the right run at once: one is taken, and the other is let go of.
const [one, two] = await Promise.all([connected(port, "runA"), connected(port, "runA")])
one.output.write(`${JSON.stringify({ id: 1, op: "clock" })}\n`)
two.output.write(`${JSON.stringify({ id: 1, op: "clock" })}\n`)
const device_ = await taken
assert.ok(device_, "a driver came")
const first = await new Promise<string>((resolve) => createInterface({ input: device_.input }).once("line", resolve))
assert.deepEqual(JSON.parse(first), { id: 1, op: "clock" }, "the right driver is taken, and its first command arrives whole")
const dropped = await Promise.race([one.exited.then(() => 1), two.exited.then(() => 2), sleep(1_000).then(() => 0)])
assert.notEqual(dropped, 0, "the other driver of that run is let go of")
device_.input.destroy()
one.close()
two.close()
const unvisited = accepted(0, "runC", { noDriverWithinMs: 200 })
assert.equal(await settled(unvisited, 1_000), "answered", "a device no driver comes to stops waiting")
assert.equal(await unvisited, undefined, "with no driver")

// A device's first line is a line: a listener that says more without ending one is given up on.
const talker = createServer((socket) => socket.write("x".repeat(2_048)))
const talkerPort = await new Promise<number>((resolve) => talker.listen(0, "127.0.0.1", () => resolve(portOf(talker))))
assert.match(await settled(connected(talkerPort, "runA", { withinMs: 2_000 }), 1_000), /^refused: port \d+: said more than a line/, "a listener that says more than a line is given up on")
talker.close()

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

// A call to a device's host has its bound as a whole: one whose connection is never made (a Windows pipe's handshake
// comes before the call's own timeout starts) fails in time as not answered, and its own end later is heard by nobody.
let refuseLater: (error: Error) => void = () => undefined
const neverConnected = new Promise<string>((_resolve, reject) => void (refuseLater = reject))
const boundedAt = Date.now()
assert.equal(await settled(boundedCall(neverConnected, 100), 1_000), `refused: ${new HostCallTimeoutError(true).message}`, "a call never connected fails at its bound")
assert.ok(Date.now() - boundedAt < 900, "at its bound, not later")
await assert.rejects(boundedCall(new Promise((_resolve, reject) => setTimeout(() => reject(new Error("never")), 10_000).unref()), 50), HostCallTimeoutError, "as a call not answered in time")
refuseLater(new Error("its connection failed after its bound"))
assert.equal(await boundedCall(Promise.resolve("answered"), 100), "answered", "while one answered within it is its answer")
await sleep(150)

// Why a host's stop call found no connection is looked at within what's left of the stop's 30 s. With nothing left it
// still has one short look, which a missing socket answers at once, rather than a millisecond and a connection that
// got no answer in 0.0 s.
const absent = join(tmpdir(), `scorecard-peer-${process.pid}.sock`)
assert.equal(await connectFailure(absent, 0), "ENOENT", "a look with no time left still says what a connection met")
assert.equal(await connectFailure(absent, -250), "ENOENT", "as does one past the time")
assert.equal(await connectFailure(absent, 1_000), "ENOENT", "and one with time")
// A connection that never answers, as one on a host too busy to take it: its look ends with the time left, or a second.
const unanswered = () => new Socket()
assert.equal(await connectFailure(absent, 0, unanswered), "no answer to a connection before the stop's time ran out", "a look that outlasts the time left says the time ran out")
assert.equal(await connectFailure(absent, 500, unanswered), "no answer to a connection before the stop's time ran out", "as does one given less than a second")
assert.equal(await connectFailure(absent, 5_000, unanswered), "no answer to a connection in 1 s", "while one with more is given a second")
// The short look with no time left is long enough for a refusal that takes a moment, as on a loaded computer: a
// connection refused after 50 ms still says so. (A missing socket on macOS answers within a millisecond, which
// proves nothing about how long the look is.)
const refusedLate = () => {
  const late = new Socket()
  setTimeout(() => late.emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })), 50)
  return late
}
assert.equal(await connectFailure(absent, 0, refusedLate), "ECONNREFUSED", "a look with no time left still waits a moment for its answer")
const taker = createServer((socket) => socket.destroy())
await new Promise<void>((resolve) => taker.listen(absent, resolve))
assert.equal(await connectFailure(absent, 1_000), "something takes connections there now, but didn't take the call's", "or that something takes it now")
taker.close()
rmSync(absent, { force: true })

console.log("scorecard peer: a device's asks are refused once it has ended; it's pinged while idle; one never ready, or a port that never says its run, is given up on without a word to it; a device takes only its own run's driver; it counts as silence only time it ran through; a call to its host fails at its bound, connected or not, and why it found no connection is looked at only in the time left")
