import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { connect, createServer, type Server } from "node:net"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { cloneableRemote } from "@mako/host/contracts/place-checkout"
import { cloneable, fileServer, finCloud, finRefusal, heldHere, linkThere, listenedHereToo, servedProject, signInCloud, type Forwarded, type Relay, type Wiring } from "./lib/scorecard-fin.ts"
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

// A test's deadline, not the driver's: a server left listening fails the run here rather than holding it open forever.
setTimeout(() => {
  console.error("scorecard fin remote: still running after 3 minutes, so something it opened was never closed")
  process.exit(1)
}, 180_000).unref()

/** Whether a connection to `port` here is refused: nothing listens there. */
const refused = (port: number, host = "127.0.0.1") => new Promise<boolean>((resolve) => {
  const socket = connect({ port, host })
  socket.once("connect", () => {
    socket.destroy()
    resolve(false)
  }).once("error", () => resolve(true))
})

// The address both devices are told: the remote's link port there, never the driver's cloud port.
assert.equal(finCloud(driverCloud, 48_123), "http://127.0.0.1:48123", "with a device on another computer, both are told its link's port there")
assert.notEqual(new URL(finCloud(driverCloud, 48_123)).port, new URL(driverCloud).port, "not the driver's own loopback port")
assert.equal(finCloud(driverCloud, undefined), driverCloud, "both here, the cloud's own address")
// What each device is told at sign-in: under --fin, with the watcher there, both the watcher's link port there.
const linkPorts = new Map([["watcher", 48_123]])
for (const name of ["owner", "watcher"])
  assert.equal(signInCloud({ fin: true, remote: true, cloudUrl: driverCloud, linkPorts, name, port: 41_000 }), "http://127.0.0.1:48123", `the ${name} is told the watcher's link port there`)
assert.equal(signInCloud({ fin: true, remote: false, cloudUrl: driverCloud, linkPorts: new Map(), name: "owner", port: 41_000 }), driverCloud, "both here, the cloud's own")
assert.equal(signInCloud({ fin: false, remote: true, cloudUrl: driverCloud, linkPorts, name: "watcher", port: 41_000 }), "http://127.0.0.1:48123", "without --fin each its own link's port")
assert.equal(signInCloud({ fin: false, remote: true, cloudUrl: driverCloud, linkPorts, name: "owner", port: 41_000 }), "http://127.0.0.1:41000", "the one here at its link here")
assert.throws(() => signInCloud({ fin: true, remote: true, cloudUrl: driverCloud, linkPorts: new Map(), name: "owner", port: 41_000 }), /isn't forwarded yet/, "never the driver's cloud for want of the port there")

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
  } } }, () => listenHere(port), () => listeners.get(port)?.close()),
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

// One there that something else listens on too is given up as well, and the listener here on it closed with its tunnel.
{
  const { server: first, port: firstPort } = await listening()
  const { server: second, port: secondPort } = await listening()
  await Promise.all([first, second].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  const lowest = Math.min(firstPort, secondPort)
  const order = [firstPort, secondPort]
  const told: string[] = []
  const given = await forwardPort<Forwarded>({
    taken: new Set(), range: { from: lowest, span: Math.abs(firstPort - secondPort) + 1 }, random: () => (order.shift() === lowest ? 0 : 0.999_999),
    open: (port) => listenedHereToo(port, { up: Promise.resolve(), ended: new Promise(() => undefined), child: { kill: () => true } }, () => listenHere(port), () => listeners.get(port)?.close()),
    owners: async (port) => ({ known: true, owners: port === firstPort ? [1, 2] : [1] }),
    say: (line) => void told.push(line),
  })
  assert.equal(given.port, secondPort, `a port shared there is given up: ${told.join("; ")}`)
  assert.ok(await refused(firstPort), "and nothing here still listens on it")
  assert.ok(!(await refused(secondPort)), "while the one kept is listened on")
  for (const server of listeners.values()) server.close()
  listeners.clear()
}

// One held by another process on all of this computer's addresses, where a listen on 127.0.0.1 alone still succeeds: a
// port the person's own service has, which the run would shadow for loopback clients, is given up too, held at 0.0.0.0
// or at [::], whoever holds it and with no tool to list who does: this looks with `lsof` nowhere on PATH.
// The holder takes no connection: none from the network is served while it does (`maxConnections`), and each that
// arrives is closed at once.
const holder = spawn(process.execPath, ["-e", `const net = require("node:net")
const hold = (host) => new Promise((done) => { const s = net.createServer((c) => c.destroy()); s.maxConnections = 0; s.listen({ port: 0, host, ipv6Only: host === "::" }, () => done(s.address().port)) })
Promise.all([hold("0.0.0.0"), hold("::")]).then((ports) => console.log(ports.join(" ")))`], { stdio: ["ignore", "pipe", "inherit"] })
const withoutTools = mkdtempSync(join(tmpdir(), "scorecard-fin-path-"))
const path = process.env.PATH
try {
  const [heldV4 = 0, heldV6 = 0] = (await new Promise<string>((resolve) => holder.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString())))).trim().split(" ").map(Number)
  const { server: spare, port: sparePort } = await listening()
  await new Promise<void>((resolve) => spare.close(() => resolve()))
  const order = [heldV4, heldV6, sparePort]
  const from = Math.min(...order)
  const range = { from, span: Math.max(...order) - from + 1 }
  const drawn = new Set<number>()
  /** Draws each of `order` in turn, out of the ports in the range not drawn yet, as `drawPort` lists them. */
  const next = () => {
    const free = Array.from({ length: range.span }, (_, at) => from + at).filter((port) => !drawn.has(port))
    return (free.indexOf(order.shift() ?? from) + 0.5) / free.length
  }
  const elsewhere: string[] = []
  process.env.PATH = withoutTools
  const shadowed = await forwardPort<Forwarded>({
    taken: drawn, range, random: next,
    open: (port) => listenedHereToo(port, { up: Promise.resolve(), ended: new Promise(() => undefined), child: { kill: () => true } }, () => listenHere(port), () => listeners.get(port)?.close()),
    owners: async () => ({ known: true, owners: [1] }),
    say: (line) => void elsewhere.push(line),
  })
  process.env.PATH = path
  assert.equal(shadowed.port, sparePort, `ports another process holds here at 0.0.0.0 and at [::] are given up: ${elsewhere.join("; ")}`)
  for (const [held, at] of [[heldV4, "0.0.0.0"], [heldV6, "[::]"]] as const)
    assert.ok(elsewhere.some((line) => line.includes(`port ${held} is taken on this computer`) && line.includes(at)), `saying where it's held: ${elsewhere.join("; ")}`)
} finally {
  process.env.PATH = path
  rmSync(withoutTools, { recursive: true, force: true })
  holder.kill()
  for (const server of listeners.values()) server.close()
  listeners.clear()
}

// What a listen at each address says of a port, on stand-ins for the listens: one that fails but not as taken can't
// tell the port is free, and is said as that; a computer without IPv6 has nothing to hold at [::].
const answering = (answers: Record<string, string | undefined>) => async (_port: number, host: string) => {
  const code = answers[host]
  return code === undefined ? undefined : Object.assign(new Error(`listen ${code}`), { code })
}
assert.equal(await heldHere(41_000, answering({ "0.0.0.0": "EADDRINUSE" })), "something here already listens at 0.0.0.0:41000", "held at 0.0.0.0")
assert.equal(await heldHere(41_000, answering({ "0.0.0.0": "EACCES" })), "couldn't tell whether anything here listens at 0.0.0.0:41000: listen EACCES", "a listen refused otherwise can't tell")
assert.equal(await heldHere(41_000, answering({ "::": "EMFILE" })), "couldn't tell whether anything here listens at [::]:41000: listen EMFILE", "at [::] too")
assert.equal(await heldHere(41_000, answering({ "::": "EAFNOSUPPORT" })), undefined, "without IPv6, nothing is held at [::]")
assert.equal(await heldHere(41_000, answering({ "::": "EADDRNOTAVAIL" })), undefined, "nor where [::] isn't an address here")
assert.equal(await heldHere(41_000, answering({ "::": "EAFNOSUPPORT", "::1": "EAFNOSUPPORT" })), undefined, "nor at ::1")
assert.equal(await heldHere(41_000, answering({ "0.0.0.0": "EAFNOSUPPORT" })), "couldn't tell whether anything here listens at 0.0.0.0:41000: listen EAFNOSUPPORT", "though an IPv4 one is no such excuse")

// A service on ::1 alone, which a client that's refused at 127.0.0.1 tries next: the run's relay there would answer
// it instead, so the port is held for the run too.
{
  const loopback6 = createServer()
  const at = await new Promise<number | undefined>((resolve) => {
    loopback6.once("error", () => resolve(undefined)).listen({ port: 0, host: "::1", ipv6Only: true }, () => resolve(AddressSchema.parse(loopback6.address()).port))
  })
  if (at === undefined) console.log("scorecard fin remote: no ::1 here, so a holder there isn't tried")
  else {
    assert.equal(await heldHere(at), `something here already listens at [::1]:${at}`, "a port held at ::1 alone is held")
    await new Promise<void>((resolve) => loopback6.close(() => resolve()))
    assert.equal(await heldHere(at), undefined, "and free once it isn't")
  }
}

// Every port tried taken on this computer: that's said, rather than blamed on the other computer's ssh server.
{
  const held = await Promise.all([listening(), listening(), listening()])
  const ports = held.map(({ port }) => port)
  const from = Math.min(...ports)
  const range = { from, span: Math.max(...ports) - from + 1 }
  const drawn = new Set<number>()
  const order = [...ports]
  const next = () => {
    const free = Array.from({ length: range.span }, (_, at) => from + at).filter((port) => !drawn.has(port))
    return (free.indexOf(order.shift() ?? from) + 0.5) / free.length
  }
  try {
    await assert.rejects(forwardPort<Forwarded>({
      taken: drawn, range, random: next,
      open: (port) => listenedHereToo(port, { up: Promise.resolve(), ended: new Promise(() => undefined), child: { kill: () => true } }, () => listenHere(port), () => listeners.get(port)?.close()),
      owners: async () => ({ known: true, owners: [1] }),
      say: () => undefined,
    }), (error: Error) => {
      assert.match(error.message, /3 ports tried, each taken on this computer$/, "each taken here, it says so")
      assert.doesNotMatch(error.message, /ssh server/, "and doesn't blame the other computer")
      return true
    })
  } finally {
    for (const { server } of held) server.close()
    for (const server of listeners.values()) server.close()
    listeners.clear()
  }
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
  // Its files are named under its own name alone: `/fin-project/HEAD` isn't the bare repository's HEAD.
  for (const path of ["/..%2fbeside", "/fin-origin.git/..%2f..%2fbeside", "/fin-project/README.md", "/fin-project/.git/config", "/fin-origin.git/linked", "/fin-project/HEAD", "/anything/HEAD"])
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
  // Read-only: what Git's dumb HTTP asks, a GET, and nothing else.
  for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await fetch(`${address}/fin-origin.git/HEAD`, { method })).status, 404, `a ${method} isn't answered`)
  // On loopback alone: the tunnel carries it to the other computer, and nothing on the network reaches it.
  const network = Object.values(networkInterfaces()).flat().find((each) => each?.family === "IPv4" && !each.internal)?.address
  // A computer on no network (offline, a container with loopback alone) has no address to be refused at.
  if (network === undefined) console.log("scorecard fin remote: no network address here, so loopback alone isn't tried")
  else assert.ok(await refused(served, network), "it listens on loopback alone: this computer's network address is refused")
  files.close()
  assert.ok(await refused(served), "and once closed, not at all")
} finally {
  rmSync(above, { recursive: true, force: true })
}

// How the driver wires the remote device's link and the Fin's project, on stand-ins for its tunnels and relays.
{
  const { server: spare, port: drawn } = await listening()
  await new Promise<void>((resolve) => spare.close(() => resolve()))
  const opened: string[][] = []
  const relays: { name: string; upstream: number; listened: number[]; closed: number }[] = []
  const cleanups: (() => Promise<void>)[] = []
  const carried: string[] = []
  const wiring: Wiring = {
    forwardLink: async (open) => {
      const tunnel = open(drawn)
      await tunnel.up
      return { port: drawn, tunnel }
    },
    tunnel: (...forwards) => {
      opened.push(forwards)
      return { up: Promise.resolve(), ended: new Promise(() => undefined), child: { kill: () => true } }
    },
    cleanup: (step) => void cleanups.push(step),
  }
  const link = (name: string, upstream: number): Relay => {
    const listened: number[] = []
    const relay = { name, upstream, listened, closed: 0 }
    relays.push(relay)
    return { listen: async (port) => {
      listened.push(port)
      return port
    }, close: () => void relay.closed++ }
  }
  const options = { name: "watcher", other: { name: "owner", port: 41_001 }, localPort: 41_002, devicePort: 41_003, port: 41_004 }
  const plain = await linkThere({ ...wiring, link }, { ...options, fin: false })
  assert.equal(plain.port, drawn, "the remote device's link is at the port drawn there")
  assert.deepEqual(opened, [["-L", "41002:127.0.0.1:41003", "-R", `${drawn}:127.0.0.1:41004`]], "its tunnel forwards the device's port here and its link's there")
  assert.equal(relays.length, 0, "without --fin, nothing here listens on the port there")
  opened.length = 0
  const placed = await linkThere({ ...wiring, link }, { ...options, fin: true })
  assert.equal(placed.port, drawn, "under --fin too")
  assert.deepEqual(relays.map(({ name, upstream, listened }) => ({ name, upstream, listened })), [{ name: "owner at the watcher's port", upstream: 41_001, listened: [drawn] }], "under --fin the device here reaches its own link at that port here too")
  assert.equal(cleanups.length, 1, "a relay the run ends")
  await cleanups[0]?.()
  assert.ok((relays[0]?.closed ?? 0) > 0, "and ending it closes the relay")
  cleanups.length = 0

  const projects = mkdtempSync(join(tmpdir(), "scorecard-fin-served-"))
  try {
    cloneable(projects)
    opened.length = 0
    assert.equal(await servedProject({ ...wiring, carrying: async (what) => void carried.push(what) }, { remote: false, root: projects }), undefined, "with both here, the project isn't served")
    assert.deepEqual([opened, cleanups.length], [[], 0], "and nothing is opened for it")
    const at = await servedProject({ ...wiring, carrying: async (what) => void carried.push(what) }, { remote: true, root: projects })
    assert.equal(at, `http://127.0.0.1:${drawn}`, "with the watcher there, it's served at the port drawn, which names it on both")
    assert.deepEqual(opened, [["-R", `${drawn}:127.0.0.1:${drawn}`]], "forwarded there to the same port")
    assert.deepEqual(carried, ["Fin's project's"], "a route the run watches")
    assert.equal((await fetch(`${at}/fin-origin.git/HEAD`)).status, 200, "the bare repository answers here")
    for (const step of cleanups) await step()
    assert.ok(await refused(drawn), "and the run's end closes it")
  } finally {
    rmSync(projects, { recursive: true, force: true })
  }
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
