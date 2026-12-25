import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { cloneableRemote } from "@mako/host/contracts/place-checkout"
import { cloneable, fileServer, finCloud, finRefusal, listenedHereToo, type Forwarded } from "./lib/scorecard-fin.ts"
import { forwardPort } from "./lib/scorecard-sweep.ts"

// `--fin` with the watcher on another computer (`--remote`): the Fin it places there is the case that matters, a Fin placed on a
// different computer from its Apex. Both devices name the cloud by one address, which device trust signs into every
// object, and neither may be told the driver's own loopback port, which is nothing on the other computer. So the remote
// device's link is forwarded to a port there that the device here reaches its own link at too, a port free on both;
// and the Fin's project, which the watcher clones, is served from here at an address that names it on both, since
// Mako won't clone a folder on another computer. A whole remote run needs SSH and PowerShell on the other end, so these
// are its parts, on stand-ins: the address each device is told, the port free on both, the project's clone, and what's
// still refused.
const driverCloud = "http://127.0.0.1:41234"

// The address both devices are told: the remote's link port there, never the driver's cloud port.
assert.equal(finCloud(driverCloud, 48_123), "http://127.0.0.1:48123", "with a device on another computer, both are told its link's port there")
assert.notEqual(new URL(finCloud(driverCloud, 48_123)).port, new URL(driverCloud).port, "not the driver's own loopback port")
assert.equal(finCloud(driverCloud, undefined), driverCloud, "both here, the cloud's own address")

// A port free on both: one taken here is given up for another, as one taken there is, and nothing is left listening on
// the one given up.
const AddressSchema = z.object({ port: z.number() })
const listening = async () => {
  const server: Server = createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { server, port: AddressSchema.parse(server.address()).port }
}
const { server: taken, port: takenPort } = await listening()
const { server: free, port: freePort } = await listening()
await new Promise<void>((resolve) => free.close(() => resolve()))
const killed: number[] = []
const listeners = new Map<number, Server>()
const listenHere = (port: number) => new Promise<void>((resolve, reject) => {
  const server = createServer()
  server.once("error", reject).listen(port, "127.0.0.1", () => {
    listeners.set(port, server)
    resolve()
  })
})
const low = Math.min(takenPort, freePort)
/** Draws the port taken here first, then the free one: each is the range's end (`drawPort` takes a share of what's free). */
const draws = [takenPort, freePort]
const draw = () => (draws.shift() === low ? 0 : 0.999_999)
const said: string[] = []
const forwarded = await forwardPort<Forwarded>({
  taken: new Set(), range: { from: low, span: Math.abs(takenPort - freePort) + 1 }, random: draw,
  open: (port) => listenedHereToo(port, { up: Promise.resolve(), ended: new Promise(() => undefined), child: { kill: () => {
    killed.push(port)
    return true
  } } }, listenHere(port), () => listeners.get(port)?.close()),
  owners: async () => ({ known: true, owners: [1] }),
  say: (line) => void said.push(line),
})
assert.equal(forwarded.port, freePort, `a port taken here is given up for one free on both: ${said.join("; ")}`)
assert.deepEqual(killed, [takenPort], "the tunnel to the port taken here is ended")
assert.ok(said.some((line) => line.includes(`port ${takenPort} is taken on this computer`)), `and said: ${said.join("; ")}`)
assert.ok(listeners.has(freePort), "this computer listens on the port the other one does")
for (const server of listeners.values()) server.close()
taken.close()
listeners.clear()

// One held by another process on all of this computer's addresses, where a listen on 127.0.0.1 alone still succeeds: a
// port the person's own service has, which the run would shadow for loopback clients, is given up too.
const holder = spawn(process.execPath, ["-e", 'const s = require("node:net").createServer().listen(0, "0.0.0.0", () => console.log(s.address().port))'], { stdio: ["ignore", "pipe", "inherit"] })
try {
  const heldPort = Number(await new Promise<string>((resolve) => holder.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString().trim()))))
  const { server: spare, port: sparePort } = await listening()
  await new Promise<void>((resolve) => spare.close(() => resolve()))
  const lowest = Math.min(heldPort, sparePort)
  const order = [heldPort, sparePort]
  const elsewhere: string[] = []
  const shadowed = await forwardPort<Forwarded>({
    taken: new Set(), range: { from: lowest, span: Math.abs(heldPort - sparePort) + 1 }, random: () => (order.shift() === lowest ? 0 : 0.999_999),
    open: (port) => listenedHereToo(port, { up: Promise.resolve(), ended: new Promise(() => undefined), child: { kill: () => true } }, listenHere(port), () => listeners.get(port)?.close()),
    owners: async () => ({ known: true, owners: [1] }),
    say: (line) => void elsewhere.push(line),
  })
  assert.equal(shadowed.port, sparePort, `a port another process holds here on every address is given up: ${elsewhere.join("; ")}`)
  assert.ok(elsewhere.some((line) => line.includes(`port ${heldPort} is taken on this computer`) && line.includes(String(holder.pid))), `naming what holds it: ${elsewhere.join("; ")}`)
} finally {
  holder.kill()
  for (const server of listeners.values()) server.close()
}

// The Fin's project: cloneable from another computer by Mako's rule, which a folder here isn't, and cloned from the
// address it's served at.
const above = mkdtempSync(join(tmpdir(), "scorecard-fin-remote-"))
const root = join(above, "served")
try {
  // A file beside the folder served, which a path climbing out of it would reach.
  writeFileSync(join(above, "beside"), "not the project's")
  const files = fileServer(join(root, "fin-origin.git"))
  let served = 0
  for (let tries = 0; !served && tries < 5; tries++) {
    const port = 49_000 + Math.floor(Math.random() * 900)
    served = await files.listen(port).then(() => port, () => 0)
  }
  assert.ok(served, "the project is served from here")
  const address = `http://127.0.0.1:${served}`
  const work = cloneable(root, address)
  const origin = execFileSync("git", ["-C", work, "remote", "get-url", "origin"], { encoding: "utf8" }).trim()
  assert.equal(origin, `${address}/fin-origin.git`, "the owner's checkout names the served address as its origin")
  assert.ok(cloneableRemote(origin), "which Mako clones on another device")
  assert.ok(!cloneableRemote(`file://${join(root, "fin-origin.git")}`), "as it wouldn't the folder here")
  const clone = join(root, "clone")
  // Off the event loop the server answers on: a clone is another process asking it.
  const cloned = await new Promise<number | null>((resolve) => {
    spawn("git", ["clone", "-q", origin, clone], { stdio: "ignore" }).on("exit", (code) => resolve(code))
  })
  assert.equal(cloned, 0, "and Git clones it from there")
  assert.equal(readFileSync(join(clone, "README.md"), "utf8"), "A project a placed Fin clones.\n", "whole")
  // The bare repository alone: not the owner's checkout beside it, nothing a path climbs to, nor a link out of it.
  symlinkSync(join(above, "beside"), join(root, "fin-origin.git", "linked"))
  for (const path of ["/..%2fbeside", "/fin-origin.git/..%2f..%2fbeside", "/fin-project/README.md", "/fin-project/.git/config", "/fin-origin.git/linked"])
    assert.equal((await fetch(`${address}${path}`)).status, 404, `${path} isn't served`)
  // A path that can't be read as one is a bad request, answered: not a throw that would end the run on either computer.
  for (const malformed of ["/%ff", "/%00"]) assert.equal((await fetch(`${address}${malformed}`)).status, 400, `${malformed} is a bad request`)
  // A file it can stat and not read (as one gone between the two) ends that answer, not the server.
  const unreadable = join(root, "fin-origin.git", "unreadable")
  writeFileSync(unreadable, "not to be read")
  chmodSync(unreadable, 0o000)
  const read = await fetch(`${address}/fin-origin.git/unreadable`).then(async (answer) => (await answer.text()).length, () => -1)
  assert.ok(read <= 0, "nothing of it is sent")
  assert.equal((await fetch(`${address}/fin-origin.git/HEAD`)).status, 200, "and the server still serves")
  files.close()
} finally {
  rmSync(above, { recursive: true, force: true })
}

// What still can't work is refused before anything starts, saying what to run instead; the watcher on another computer
// isn't. The options are checked as the driver checks them, without starting one.
const refusal = "--fin makes the Fin's project on this computer, where its Apex runs: run it with --owner local, and --remote naming the computer to place the Fin on"
assert.equal(finRefusal({ fin: true, owner: "remote" }), refusal, "--fin with its Apex on another computer is refused")
assert.equal(finRefusal({ fin: true, owner: "local" }), undefined, "--fin with the watcher on another computer isn't")
assert.equal(finRefusal({ fin: false, owner: "remote" }), undefined, "nor is a run without --fin")
// The driver refuses it before anything starts: with an `ssh` here that notes any call, none is made.
const stands = mkdtempSync(join(tmpdir(), "scorecard-fin-ssh-"))
try {
  writeFileSync(join(stands, "ssh"), `#!/bin/sh\necho "$@" >> "${join(stands, "called")}"\nexit 255\n`, { mode: 0o755 })
  const refused = spawnSync(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--fin", "--owner", "remote", "--remote", "someone@example.invalid"], {
    encoding: "utf8", timeout: 60_000, env: { ...process.env, PATH: `${stands}:${process.env.PATH ?? ""}`, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" },
  })
  assert.ok(refused.status !== 0 && refused.stderr.includes(refusal), `the driver refuses it: ${refused.stderr.slice(-1_000)}`)
  assert.ok(!existsSync(join(stands, "called")), "before any ssh")
} finally {
  rmSync(stands, { recursive: true, force: true })
}
assert.ok(!existsSync(above), "its folder is gone")
console.log("scorecard fin remote: the watcher on another computer is told the cloud at its link's port there, a port free on both, and clones the Fin's project from the address it's served at; only its Apex there is refused")
