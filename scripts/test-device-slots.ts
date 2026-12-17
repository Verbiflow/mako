import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { DeviceSlots, SLOTS_RUNNING_MAX, agentHash } from "@mako/host/usage/device-slots"
import { declareDeviceSlotMethods } from "@mako/host/usage/device-slot-methods"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { linkAdvertisement } from "@mako/host/base/advertiser"
import { MACHINE_SETUP_SCRIPT } from "@mako/host/usage/machine-setup-script"

/**
 * Cloud Threads on a person's own Linux machine, each in a slot this host runs (`DeviceSlots`): the gateway's agent
 * kept by its hash, each slot's folder the person's alone, its agent started with the slot's folder and this
 * machine's host install, opened once per machine and generation, kept to its deployment, paused (agent stopped,
 * files kept), resumed, started again with the host, closed with its folder, and reached on its agent's port alone.
 * The agent here is a stand-in that serves `/state` as the machine agent does and says what it was started with.
 */

const AddressSchema = z.object({ port: z.number().int().positive() })

const root = mkdtempSync(join(tmpdir(), "device-slots-"))
const home = join(root, ".mako-host")
const hostRoot = join(root, "install")
const STAND_IN = `
import { createServer } from "node:http"
import { appendFileSync } from "node:fs"
const slot = process.env.MAKO_AGENT_SLOT
appendFileSync(slot + "/starts", "start\\n")
if (process.env.MAKO_AGENT_PRECLONE) appendFileSync(slot + "/preclone", process.env.MAKO_AGENT_PRECLONE)
const server = createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => (body += chunk))
  request.on("end", () => {
    response.writeHead(request.url === "/missing" ? 404 : 200, { "content-type": "application/json", "x-stand-in": "yes" })
    response.end(JSON.stringify({ path: request.url, method: request.method, body, slot, hostRoot: process.env.MAKO_AGENT_HOST_ROOT }))
  })
})
server.listen(Number(process.env.MAKO_AGENT_PORT), "127.0.0.1")
process.once("SIGTERM", () => { appendFileSync(slot + "/starts", "stop\\n"); process.exit(0) })
`
const files = [{ name: "agent.mjs", bytes: Buffer.from(STAND_IN) }, { name: "git", bytes: Buffer.from("#!/bin/sh\nexec git \"$@\"\n") }]
const sha256 = agentHash(files)
const agent = { sha256, files: files.map((file) => ({ name: file.name, base64: file.bytes.toString("base64"), executable: file.name === "git" })) }
const modeOf = (path: string) => statSync(path).mode & 0o777
const size = { vcpu: 2, memoryMiB: 4096 }
const open = (machine: string, generation = 1, deployment = "staging") => ({ deployment, key: { machine, generation }, image: "mako-machine-test", size, labels: { thread: machine }, agent: sha256 })

const logged: Array<{ message: string; agent?: string }> = []
const slots = new DeviceSlots({ home, hostRoot, byDefault: true, log: (message, fields) => void logged.push({ message, agent: String(fields?.agent) }) })
await slots.load()
let second: DeviceSlots | undefined
try {
  // The agent: refused when its files aren't what it says; kept once, the person's alone.
  await assert.rejects(slots.take({ ...agent, sha256: "0".repeat(64) }), /hash to/)
  await assert.rejects(slots.open(open("m-before")), /send it first/, "no slot without its agent")
  assert.deepEqual(await slots.take(agent), { sha256, kept: true })
  assert.deepEqual(await slots.take(agent), { sha256, kept: false })
  assert.equal(modeOf(join(home, "slot-agents", sha256)), 0o700)
  assert.equal(modeOf(join(home, "slot-agents", sha256, "agent.mjs")), 0o600)
  assert.equal(modeOf(join(home, "slot-agents", sha256, "git")), 0o700)

  // The device's copies of two repositories, one brought up to date after the other.
  for (const [name, at] of [["older", 1_000], ["newer", 2_000]] as const) {
    const copy = join(home, "repos", "acme", `${name}.git`)
    mkdirSync(copy, { recursive: true })
    writeFileSync(join(copy, "mako-ready"), "")
    utimesSync(join(copy, "mako-ready"), at, at)
  }
  // Opened: the slot's folder the person's alone, its agent started with it and this machine's install, its hash logged.
  const first = await slots.open(open("m-1"))
  assert.deepEqual(logged.find((line) => line.message === "a slot's agent started")?.agent, sha256, "each slot's start names the agent it runs")
  assert.equal(first.state, "running")
  assert.ok(first.startedAt)
  const folder = join(home, "slots", first.id)
  assert.equal(modeOf(folder), 0o700)
  assert.equal(modeOf(join(home, "slots")), 0o700)
  assert.equal(modeOf(join(folder, "slot.json")), 0o600)
  const state = await slots.fetch({ deployment: "staging", id: first.id, port: 7070, method: "GET", path: "/state" })
  assert.equal(state.status, 200)
  assert.equal(state.headers["x-stand-in"], "yes")
  const said = JSON.parse(Buffer.from(state.body, "base64").toString())
  assert.equal(said.slot, folder)
  assert.equal(said.hostRoot, hostRoot)
  const booted = await slots.fetch({ deployment: "staging", id: first.id, port: 7070, method: "POST", path: "/boot", body: Buffer.from('{"machine":"m-1"}').toString("base64") })
  assert.equal(JSON.parse(Buffer.from(booted.body, "base64").toString()).body, '{"machine":"m-1"}', "a request's body reaches the agent")
  await assert.rejects(slots.fetch({ deployment: "staging", id: first.id, port: 22, method: "GET", path: "/" }), /agent's port/, "the agent's port alone")

  // A slot kept warm once one is taken: its agent started already, never listed; the next open takes it as it is. It's
  // told which of the device's copies of repositories to clone ahead: the one brought up to date last.
  await slots.settled()
  const warm = (await readdir(join(home, "slots"))).filter((name) => name.startsWith("s-") && name !== first.id)
  assert.equal(warm.length, 1, "one slot kept warm")
  assert.deepEqual((await slots.list("staging")).map((slot) => slot.id), [first.id], "and it's no machine's yet")
  assert.equal(readFileSync(join(home, "slots", warm[0]!, "starts"), "utf8"), "start\n", "its agent started")
  assert.equal(readFileSync(join(home, "slots", warm[0]!, "preclone"), "utf8"), join(home, "repos", "acme", "newer.git"), "the copy brought up to date last")
  const fromWarm = await slots.open(open("m-warm"))
  assert.equal(fromWarm.id, warm[0], "taken as it is")
  assert.equal(readFileSync(join(home, "slots", warm[0]!, "starts"), "utf8"), "start\n", "its agent not started again")
  await slots.settled()
  await slots.close({ deployment: "staging", id: fromWarm.id })

  // A gateway's retry of the same machine and generation answers the same slot; another generation is another slot.
  assert.equal((await slots.open(open("m-1"))).id, first.id)
  const next = await slots.open(open("m-1", 2))
  assert.notEqual(next.id, first.id)

  // Each deployment sees its own.
  assert.deepEqual((await slots.list("production")), [])
  assert.equal(await slots.status({ deployment: "production", id: first.id }), null)
  await assert.rejects(slots.pause({ deployment: "production", id: first.id }), /No such slot/)
  await slots.close({ deployment: "production", id: first.id })
  assert.ok(existsSync(folder), "another deployment's close leaves it")

  // Paused: its agent stopped, its files kept; resumed, the same folder.
  writeFileSync(join(folder, "work-file"), "kept")
  assert.equal((await slots.pause({ deployment: "staging", id: first.id })).state, "paused")
  assert.equal(readFileSync(join(folder, "starts"), "utf8"), "start\nstop\n", "the agent was asked to stop")
  await assert.rejects(slots.fetch({ deployment: "staging", id: first.id, port: 7070, method: "GET", path: "/state" }), /isn't running/)
  assert.equal((await slots.pause({ deployment: "staging", id: first.id })).state, "paused", "pausing a paused slot changes nothing")
  assert.equal((await slots.resume({ deployment: "staging", id: first.id })).state, "running")
  assert.equal(readFileSync(join(folder, "work-file"), "utf8"), "kept")

  // A handful at most run at once.
  for (let index = (await slots.list("staging")).filter((slot) => slot.state === "running").length; index < SLOTS_RUNNING_MAX; index++) await slots.open(open(`m-fill-${index}`))
  await assert.rejects(slots.open(open("m-over")), new RegExp(`runs ${SLOTS_RUNNING_MAX} cloud Threads`))
  await slots.pause({ deployment: "staging", id: next.id })

  // The host stops: every agent stops; started again, the slots the gateway left running run again, a paused one stays paused.
  await slots.stop()
  second = new DeviceSlots({ home, hostRoot, byDefault: true })
  await second.load()
  await second.restore()
  const again = await second.list("staging")
  assert.equal(again.find((slot) => slot.id === first.id)?.state, "running")
  assert.equal(again.find((slot) => slot.id === next.id)?.state, "paused")
  assert.equal(readFileSync(join(folder, "starts"), "utf8").split("\n").filter((line) => line === "start").length, 3)

  // Closed: its folder gone; closed again, nothing.
  await second.close({ deployment: "staging", id: first.id })
  assert.ok(!existsSync(folder))
  assert.ok(existsSync(join(home, "slot-logs", first.id, "agent.log")), "its agent's log is kept past the close")
  await second.close({ deployment: "staging", id: first.id })
  assert.equal(await second.status({ deployment: "staging", id: first.id }), null)

  // The person turns it off: no slot opens, what runs goes on, the choice holds across a restart and is said in the advertise.
  assert.deepEqual(second.capability(), { capability: "cloud-threads", version: "1", attributes: { on: "yes" } })
  assert.deepEqual(await second.set(false), { on: false, byDefault: true })
  await assert.rejects(second.open(open("m-off")), /turned it off/)
  assert.ok(!(await readdir(join(home, "slots"))).some((name) => name.startsWith("s-") && JSON.parse(readFileSync(join(home, "slots", name, "slot.json"), "utf8")).want === "spare"), "off: none kept warm")
  assert.equal(second.capability().attributes?.on, "no")
  const third = new DeviceSlots({ home, hostRoot, byDefault: true })
  await third.load()
  assert.equal(third.on, false, "kept across a restart")
  await third.set(true)
  // A machine joined some other way: off until its person turns it on.
  const joined = new DeviceSlots({ home: join(root, "other"), hostRoot })
  await joined.load()
  assert.deepEqual(joined.setting(), { on: false, byDefault: false })

  // Only the gateway's own `slots` caller reaches them; a person's device, a Thread on a machine and another gateway caller don't.
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareDeviceSlotMethods(methods, () => second)
  const call = (client: string) => methods.invoke("mako:machine-slot-has", [sha256], client).then((value) => decodeRuntimeValue(value), (error: Error) => error.message)
  assert.equal(await call("gateway:runtime:gateway:slots"), true)
  for (const client of ["web", "gateway:device:d-1", "gateway:runtime:m-1.g1", "gateway:runtime:gateway:thread-1"]) assert.match(String(await call(client)), /Only Mako's cloud opens a slot|A machine runs no Thread here/, client)
  // "Run cloud Threads here" is the person's, from this machine or another of their devices; never the gateway's or a machine's.
  const choose = (client: string, on: boolean) => methods.invoke("mako:machine-slots-set", [on], client).then((value) => decodeRuntimeValue(value), (error: Error) => error.message)
  assert.deepEqual(await choose("web", false), { on: false, byDefault: true })
  assert.deepEqual(await choose("gateway:device:d-1", true), { on: true, byDefault: true })
  for (const client of ["gateway:runtime:gateway:slots", "gateway:runtime:m-1.g1"]) assert.match(String(await choose(client, false)), /Only the person|A machine runs no Thread here/, client)
  assert.equal(second.on, true)
} finally {
  await slots.stop()
  await second?.stop()
  rmSync(root, { recursive: true, force: true })
}

{
  // A slot kept warm is taken once its agent answers, not while it's starting: the start writes the slot's record as
  // its agent answers, and a take before that was written back to a spare, a Thread's slot then uncounted against
  // the limit and unlisted. Its readiness is held here until the next open has found it.
  const held = mkdtempSync(join(tmpdir(), "device-slots-held-"))
  const ports = await Promise.all([0, 1, 2].map(() => new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = AddressSchema.parse(server.address())
      server.close(() => resolve(port))
    })
  })))
  const sparePort = ports[1]!
  const free = [...ports]
  let reached!: () => void
  const spareStarting = new Promise<void>((resolve) => (reached = resolve))
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  const slotsHeld = new DeviceSlots({
    home: join(held, ".mako-host"),
    hostRoot,
    byDefault: true,
    freePort: async () => free.shift()!,
    fetch: async (input, init) => {
      if (String(input).startsWith(`http://127.0.0.1:${sparePort}/state`)) {
        reached()
        await released
      }
      return fetch(input, init)
    },
  })
  await slotsHeld.load()
  try {
    await slotsHeld.take(agent)
    const own = await slotsHeld.open(open("h-1"))
    await spareStarting
    const spare = (await readdir(join(held, ".mako-host", "slots"))).find((name) => name !== own.id)!
    assert.equal(JSON.parse(readFileSync(join(held, ".mako-host", "slots", spare, "slot.json"), "utf8")).port, sparePort, "the slot kept warm is the one held")
    const taking = slotsHeld.open(open("h-2"))
    release()
    const taken = await taking
    await slotsHeld.settled()
    assert.equal(taken.id, spare, "the slot kept warm is taken")
    assert.equal(taken.state, "running")
    assert.deepEqual((await slotsHeld.list("staging")).map((slot) => slot.id).sort(), [own.id, spare].sort(), "and stays the machine's once its start is done")
    assert.equal(JSON.parse(readFileSync(join(held, ".mako-host", "slots", spare, "slot.json"), "utf8")).want, "running")
  } finally {
    release()
    await slotsHeld.stop()
    rmSync(held, { recursive: true, force: true })
  }
}

{
  // Where this machine takes no Threads, the gateway's calls are refused, not run.
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareDeviceSlotMethods(methods, () => undefined)
  const refused = await methods.invoke("mako:machine-slot-list", ["staging"], "gateway:runtime:gateway:slots").then(() => "ran", (error: Error) => error.message)
  assert.match(refused, /doesn't take cloud Threads/)
}

{
  // Every frame on the device's link says it, whatever it lends; a lent capability of the same name never stands in for it.
  const said = linkAdvertisement({ capabilities: [{ capability: "cloud-threads", version: "9" }, { capability: "gpu" }], slots: { used: 0, of: 1 }, at: 1 }, [{ capability: "cloud-threads", version: "1", attributes: { on: "yes" } }])
  assert.deepEqual(said.capabilities.filter((each) => each.capability === "cloud-threads"), [{ capability: "cloud-threads", version: "1", attributes: { on: "yes" } }])
  assert.ok(said.capabilities.some((each) => each.capability === "gpu"))
  // A machine Mako sets up runs Threads unless its person turns that off.
  assert.match(MACHINE_SETUP_SCRIPT, /export MAKO_PROD=1 MAKO_DEVICE_SLOTS=1 /)
}

console.log("device slots: ok")
