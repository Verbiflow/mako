import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { connect } from "node:net"
import { join } from "node:path"
import { z } from "zod"

// A scorecard run (scripts/scorecard-sync.ts, both devices on this computer) ended by Ctrl-C partway: once its devices'
// hosts have started, SIGINT to its process group, as a terminal sends it. What the run started is undone, newest
// first: its devices stop their hosts and remove their folders, then its links and its cloud close, and it exits 130.
// What a device couldn't undo is counted by the run (`cleaning up: …`), though Ctrl-C ended that device before the run
// asked it to stop. Its hosts are stand-ins, never a real host: on the host's socket they answer the two calls a
// device's stop makes (`quitHost`), and either quit as a real host does (one of them heard only once it's up, as a host
// still starting is) or, to reach the stop's last stages, stay: one until it's signalled, the other until it's killed. Its model is the scripted stand-in. Its folders are under the temp
// folder's `scorecard-driver-*`, and its hosts' runtime folders are the temp folder's `mako-host-*` (a socket in a
// deeper folder would pass macOS's 104-byte limit); a test that fails removes each that the run said was its own, and
// one killed outright leaves them.
/** A bound raced against what holds the process anyway (a child, a connection): it doesn't hold it itself. */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())
/** A wait between looks, which holds the process: once a run's driver has gone nothing else may, and the test must still fail, and clean up. */
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

type Hosts = "quit" | "stay"
/** What a stand-in host was given of a direct route: the port its owner says (`MAKO_DIRECT_SAID_PORT`), and its own. */
const DirectSchema = z.object({ routes: z.string().nullable(), said: z.string().nullable(), lan: z.number().nullable() })

/**
 * A host that answers on its socket as a host does to a device's stop (`mako:lifecycle-state`, then
 * `mako:lifecycle-command` to quit) and, with "quit", exits as a real host does then: the first of a run's two to start
 * (`first` holds its id) says it started 3 s before it listens, as a host still coming up when the run is ended, the
 * other once it listens. With "stay" it stays: the owner's (the one with a direct port) through a SIGTERM as well, so
 * it's killed, and the watcher's until that SIGTERM, when it leaves a process naming its device's folder for 15 s (`left`
 * holds its id), as what a host started can outlive it. It answers nothing else, so its device's start waits on it as on
 * a host still starting. It writes down what it was given of a direct route, and listens on its own direct port, should
 * it have one, as a host does.
 */
const standIn = (hosts: string, mode: Hosts) => `const { mkdirSync, readFileSync, writeFileSync } = require("node:fs")
const { dirname, join } = require("node:path")
const socket = process.env.MAKO_WEB_SOCKET
mkdirSync(dirname(socket), { recursive: true })
const state = (operation) => ({ work: [], revision: "1", operation })
let first = false
try {
  writeFileSync(join(${JSON.stringify(hosts)}, "first"), String(process.pid), { flag: "wx" })
  first = true
} catch {}
let lan = null
try {
  lan = JSON.parse(readFileSync(join(process.env.MAKO_DATA_ROOT, "direct", "ports.json"), "utf8")).lan
} catch {}
writeFileSync(join(${JSON.stringify(hosts)}, process.pid + ".json"), JSON.stringify({ routes: process.env.MAKO_DIRECT_ROUTES ?? null, said: process.env.MAKO_DIRECT_SAID_PORT ?? null, lan }))
// A port already taken is the test's to see in what this wrote down, not a host that never starts.
const direct = new Promise((resolve) => (lan ? require("node:net").createServer((peer) => peer.end("direct\\n")).on("error", resolve).listen(lan, "127.0.0.1", resolve) : resolve()))
const started = () => void direct.then(() => writeFileSync(join(${JSON.stringify(hosts)}, String(process.pid)), ""))
if (${JSON.stringify(mode)} === "stay")
  process.on("SIGTERM", () => {
    if (lan) return
    // Not this host's child once it has gone (the shell's own), so its device's kill of what its host started misses it.
    const left = require("node:child_process").spawn("/bin/sh", ["-c", "sleep 15; :", process.env.MAKO_DATA_ROOT], { detached: true, stdio: "ignore" })
    writeFileSync(join(${JSON.stringify(hosts)}, "left"), String(left.pid))
    process.exit(0)
  })
const server = require("node:http").createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => (body += chunk)).on("end", () => {
    if (request.url !== "/rpc") return void response.writeHead(404).end()
    const { channel } = JSON.parse(body)
    const quit = channel === "mako:lifecycle-command"
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, value: state(quit ? { kind: "waiting", action: "quit" } : { kind: "idle" }) }))
    if (quit && ${JSON.stringify(mode)} === "quit") setTimeout(() => process.exit(0), 50)
  })
})
if (${JSON.stringify(mode)} === "quit" && first) {
  started()
  setTimeout(() => server.listen(socket), 3_000)
} else server.listen(socket, started)
`

async function ctrlC(mode: Hosts): Promise<{ took: number; stops: string[] }> {
  const base = mkdtempSync(join(tmpdir(), "scorecard-driver-"))
  const host = join(base, "host")
  const hosts = join(base, "hosts")
  mkdirSync(join(host, "dist-electron"), { recursive: true })
  mkdirSync(hosts)
  writeFileSync(join(host, "dist-electron", "entry.js"), standIn(hosts, mode))
  const started = () => readdirSync(hosts).filter((name) => /^\d+$/.test(name)).map(Number)
  /** What on this computer names the test's folder: the run's processes, while any is left. */
  const naming = () => spawnSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).stdout.split("\n").filter((row) => row.includes(base) && !row.includes("ps -axww"))
  const what = mode === "quit" ? "hosts that quit when asked" : "hosts that stay"
  // Both runs' routes are direct, which gives the owner's host a direct port: in the quitting run with the owner saying
  // another port than its own (`--disturb-direct`).
  const route = mode === "quit" ? ["--direct", "--disturb-direct"] : ["--direct"]
  const driver = spawn(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--owner", "local", "--root", join(base, "data"), "--host-folder", host, ...route], {
    stdio: ["ignore", "ignore", "pipe"], detached: true, env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" },
  })
  let said = ""
  driver.stderr.on("data", (chunk: Buffer) => void (said += chunk.toString()))
  const exited = once(driver, "exit")
  /** The folders its devices said they keep, theirs and their hosts'. */
  const folders = () => [...said.matchAll(/its folder is (.+)$/gm)].map((match) => match[1] ?? "")
  try {
    for (const deadline = Date.now() + 180_000; started().length < 2; await pause(200)) assert.ok(Date.now() < deadline && driver.exitCode === null, `both hosts start (${what}): ${said.slice(-2_000)}`)
    const kept = folders()
    assert.ok(kept.length >= 4, `the devices said their folders, theirs and their hosts' (${what}): ${kept.join(", ")}`)
    // Both hosts' runtime folders hold their sockets by now, so each of its folders is there to be removed.
    for (const deadline = Date.now() + 10_000; kept.some((folder) => !existsSync(folder)); await pause(100)) assert.ok(Date.now() < deadline, `its folders are there (${what}): ${kept.filter((folder) => !existsSync(folder)).join(", ")}`)
    const given = new Map(started().map((pid) => [pid, DirectSchema.parse(JSON.parse(readFileSync(join(hosts, `${pid}.json`), "utf8")))]))
    if (mode === "quit") {
      // The owner's host alone has a direct port and says another, the one the run's link listens on and carries to it.
      const owner = [...given.values()].find((each) => each.lan !== null)
      assert.deepEqual([...given.values()].map((each) => each.routes), ["1", "1"], "both hosts take direct routes")
      assert.ok(owner && owner.said !== null && Number(owner.said) !== owner.lan, `the owner's host says another port than its own: ${JSON.stringify([...given.values()])}`)
      assert.deepEqual([...given.values()].filter((each) => each !== owner), [{ routes: "1", said: null, lan: null }], "the watcher's has neither")
      const through = await Promise.race([
        new Promise<string>((resolve, reject) => {
          let got = ""
          connect(Number(owner.said), "127.0.0.1").on("data", (chunk: Buffer) => void (got += chunk.toString())).on("end", () => resolve(got)).on("error", reject)
        }),
        sleep(5_000).then(() => "nothing in 5 s"),
      ])
      assert.equal(through, "direct\n", "the port it says leads to its own")
    }
    const sent = Date.now()
    process.kill(-(driver.pid ?? 0), "SIGINT")
    const [code] = await Promise.race([exited, sleep(170_000).then(() => [undefined])])
    const took = Date.now() - sent
    const stops = [...said.matchAll(/^.*host \d+ (stopped in|didn't stop).*$/gm)].map((match) => match[0])
    assert.equal(code, 130, `the run ends as Ctrl-C ends it (${what}): ${said.slice(-3_000)}`)
    const couldnt = [...said.matchAll(/^cleaning up: (.+)$/gm)].map((match) => match[1] ?? "")
    /** The folders the run removed itself, because their devices left them. */
    const removed = [...said.matchAll(/^removed the (\w+) device's folder (.+), which it left$/gm)].map((match) => `${match[1]} ${match[2]}`)
    if (mode === "quit") {
      assert.deepEqual(couldnt, [], `with nothing it couldn't undo (${what})`)
      assert.equal(stops.filter((line) => /host \d+ stopped in [0-9.]+ s$/.test(line)).length, 2, `each host stops as asked (${what}): ${stops.join("; ")}`)
      // By its devices themselves: the run removes a device's folder itself only when that device left it.
      assert.deepEqual(removed, [], `each folder removed by its own device (${what})`)
    } else {
      // The watcher's host stops once signalled, and what it left names the watcher's folder: the watcher says its
      // folder stays, and the run removes it once that has gone. The owner's device killed its host, which wouldn't stop,
      // and said so; the run counts that too, though Ctrl-C ended that device before the run, done with the watcher,
      // asked it to stop.
      const stubborn = [...given].find(([, each]) => each.lan !== null)?.[0]
      const left = existsSync(join(hosts, "left")) ? readFileSync(join(hosts, "left"), "utf8") : "(none: its host had no SIGTERM)"
      const watcherFolder = /^\[watcher\] its folder is (.+)$/m.exec(said)?.[1]
      assert.deepEqual(couldnt, [`the watcher device: its folder ${watcherFolder} stays: sh ${left} outlived its host and still name it`, `the owner device: host ${stubborn} didn't stop; killing it, which can leave what it started`], `with what it couldn't undo counted (${what}): ${said.slice(-3_000)}`)
      assert.equal(stops.filter((line) => /host \d+ stopped in (3\d|4\d)\.\d s$/.test(line)).length, 1, `the watcher's host stops once signalled (${what}): ${stops.join("; ")}`)
      assert.deepEqual(removed, [`watcher ${watcherFolder}`], `and the run removed the folder the watcher left (${what})`)
    }
    assert.deepEqual(started().filter(alive), [], `its hosts ended (${what})`)
    assert.deepEqual(kept.filter((folder) => existsSync(folder)), [], `its folders removed, its hosts' too (${what})`)
    assert.deepEqual(readdirSync(join(base, "data")), [], `nothing left where its devices' data went (${what})`)
    assert.deepEqual(naming(), [], `and nothing of it still running (${what})`)
    return { took, stops }
  } finally {
    // Only what is this run's: its driver's group, while it leads one, and its own stand-ins, whose command lines name
    // its folder (a process id may since be another's).
    try {
      if (driver.exitCode === null && driver.signalCode === null) process.kill(-(driver.pid ?? 0), "SIGKILL")
    } catch {
      // Gone already.
    }
    const ours = new Set(naming().map((row) => Number(row.trim().split(/\s+/)[0])))
    const left = existsSync(join(hosts, "left")) ? [Number(readFileSync(join(hosts, "left"), "utf8"))] : []
    for (const pid of [...started(), ...left]) if (ours.has(pid)) process.kill(pid, "SIGKILL")
    for (const folder of folders()) if (folder.startsWith(join(tmpdir(), "mako-host-"))) rmSync(folder, { recursive: true, force: true })
    rmSync(base, { recursive: true, force: true })
  }
}

// Both at once, each its own run: one whose hosts quit as asked, the stop a real host takes, and one whose hosts stay,
// which the device's stop signals once they've had their time (`HOST_STOP_MS`), and then kills. Each run's own cleanup
// is done before a failure ends the test.
const [quitting, staying] = await Promise.allSettled([ctrlC("quit"), ctrlC("stay")])
if (quitting.status === "rejected" || staying.status === "rejected") {
  const failed = [quitting, staying].flatMap((run) => (run.status === "rejected" ? [run.reason] : []))
  throw failed.length === 1 ? failed[0] : new AggregateError(failed, "both runs failed")
}
assert.ok(quitting.value.took < 15_000, `a run whose hosts quit undoes itself in seconds: ${quitting.value.took} ms (${quitting.value.stops.join("; ")})`)
process.stdout.write(`scorecard driver: a run ended by Ctrl-C partway undoes what it started, and counts what its devices couldn't (${(quitting.value.took / 1000).toFixed(1)} s with hosts that quit, ${(staying.value.took / 1000).toFixed(1)} s with hosts that stay)\n`)
