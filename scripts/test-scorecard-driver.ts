import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { connect } from "node:net"
import { join, relative } from "node:path"
import { z } from "zod"

// A scorecard run (scripts/scorecard-sync.ts, both devices on this computer) ended partway, once its devices' hosts
// have started: by Ctrl-C, SIGINT to its process group as a terminal sends it, or by a device killed outright. What the
// run started is undone, newest first: its devices stop their hosts and remove their folders, then its links and its
// cloud close. What a device couldn't undo is counted by the run (`cleaning up: …`), even when Ctrl-C ended that device
// before the run asked it to stop, and a host whose device was killed is stopped by the run itself (`endHost`).
//
// Its hosts are stand-ins, never a real host: on the host's socket they answer the two calls a device's stop makes
// (`quitHost`), and quit as a real host does or stay, to reach the stop's later stages. Each step that must come after
// another waits for it, in files under `hosts/` the stand-ins and the test write. Its model is the scripted stand-in.
// Its folders are under the temp folder's `scorecard-driver-*`, and its hosts' runtime folders are the temp folder's
// `mako-host-*` (a socket in a deeper folder would pass macOS's 104-byte limit); a test that fails removes each that the
// run said was its own, and one killed outright leaves them.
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
// Electron installs itself on its first `require` in a fresh node_modules, which two runs' devices at once would race.
createRequire(import.meta.url)("electron")

/**
 * How a run ends, and what its hosts do:
 * - "quit": Ctrl-C, and both hosts quit when asked. Both say they started before they listen, as hosts still coming up
 *   when a run is ended. The owner's listens once its device's stop has begun (`go`): its quit has to wait until it can
 *   be heard. The watcher's never listens, and exits once its device's stop has begun (`exit`): its quit mustn't wait on
 *   a host that has gone.
 * - "stay": Ctrl-C. The owner's host quits when asked, leaving a process that names its device's folder until the test
 *   lets it go (`release`), as what a host started can outlive it. The watcher's stays through its SIGTERM, so it's killed.
 * - "killed": the owner's device is killed outright. Both hosts stay until a SIGTERM. The watcher's is slow: it says it
 *   started, listens only 25 s into its device's stop (`listen`, once the device says its stop has begun), and never
 *   answers, so the stop's calls have only the 5 s left of its 30.
 * - "failed": Ctrl-C, and both hosts quit when asked, but each device's stop then fails (`--fail-stop`), as one whose
 *   lease or folders failed would: the run takes it that its host may still be there.
 */
type End = "quit" | "stay" | "killed" | "failed"
/** What a stand-in host was given (a direct route: the port its owner says, `MAKO_DIRECT_SAID_PORT`, and its own) and its device. */
const GivenSchema = z.object({ routes: z.string().nullable(), said: z.string().nullable(), lan: z.number().nullable(), device: z.number() })

/**
 * A host that answers on its socket as a host does to a device's stop (`mako:lifecycle-state`, then
 * `mako:lifecycle-command` to quit, which it notes in `quit-<pid>`), as `end` has it. It answers nothing else, so its
 * device's start waits on it as on a host still starting. The owner's is the one given a direct port (every run's
 * route is direct), on which it listens as a host does. It writes down what it was given, and says it started (its id
 * in `hosts/`) once it listens, or, the "quit" and slow ones, before.
 */
const standIn = (hosts: string, end: End) => `const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs")
const { dirname, join } = require("node:path")
const hosts = ${JSON.stringify(hosts)}
const end = ${JSON.stringify(end)}
const socket = process.env.MAKO_WEB_SOCKET
mkdirSync(dirname(socket), { recursive: true })
const state = (operation) => ({ work: [], revision: "1", operation })
let lan = null
try {
  lan = JSON.parse(readFileSync(join(process.env.MAKO_DATA_ROOT, "direct", "ports.json"), "utf8")).lan
} catch {}
const owner = lan !== null
writeFileSync(join(hosts, process.pid + ".json"), JSON.stringify({ routes: process.env.MAKO_DIRECT_ROUTES ?? null, said: process.env.MAKO_DIRECT_SAID_PORT ?? null, lan, device: process.ppid }))
// A port already taken is the test's to see in what this wrote down, not a host that never starts.
const direct = new Promise((resolve) => (owner ? require("node:net").createServer((peer) => peer.end("direct\\n")).on("error", resolve).listen(lan, "127.0.0.1", resolve) : resolve()))
const started = () => void direct.then(() => writeFileSync(join(hosts, String(process.pid)), ""))
const after = (file, then) => (existsSync(join(hosts, file)) ? then() : setTimeout(() => after(file, then), 50))
if (end === "stay" && !owner) process.on("SIGTERM", () => undefined)
const slow = end === "killed" && !owner
// When the slow one is signalled, for the test to hold against its stop's 30 s.
if (slow) process.on("SIGTERM", () => {
  writeFileSync(join(hosts, "sigterm-" + process.pid), String(Date.now()))
  process.exit(0)
})
const server = require("node:http").createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => (body += chunk)).on("end", () => {
    if (request.url !== "/rpc") return void response.writeHead(404).end()
    const { channel } = JSON.parse(body)
    const quit = channel === "mako:lifecycle-command"
    const answer = () => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, value: state(quit ? { kind: "waiting", action: "quit" } : { kind: "idle" }) }))
    // The slow one takes each call and never answers it.
    if (slow) return
    answer()
    if (!quit) return
    writeFileSync(join(hosts, "quit-" + process.pid), "")
    if (end === "stay" && owner) {
      // Not this host's child once it has gone (the shell's own), so nothing that ends what its host started ends it.
      const left = require("node:child_process").spawn("/bin/sh", ["-c", 'while [ ! -e "$1" ]; do sleep 0.1; done', process.env.MAKO_DATA_ROOT, join(hosts, "release")], { detached: true, stdio: "ignore" })
      writeFileSync(join(hosts, "left"), String(left.pid))
    }
    if (end === "quit" || end === "failed" || owner) setTimeout(() => process.exit(0), 50)
  })
})
if (end === "quit" && owner) {
  started()
  after("go", () => server.listen(socket))
} else if (end === "quit") {
  started()
  after("exit", () => process.exit(0))
} else if (slow) {
  started()
  after("listen", () => setTimeout(() => server.listen(socket), 25_000))
} else server.listen(socket, started)
`

async function run(end: End): Promise<{ took: number; stops: string[] }> {
  const base = mkdtempSync(join(tmpdir(), "scorecard-driver-"))
  const host = join(base, "host")
  const hosts = join(base, "hosts")
  mkdirSync(join(host, "dist-electron"), { recursive: true })
  mkdirSync(hosts)
  writeFileSync(join(host, "dist-electron", "entry.js"), standIn(hosts, end))
  const started = () => readdirSync(hosts).filter((name) => /^\d+$/.test(name)).map(Number)
  const signal = (file: string) => writeFileSync(join(hosts, file), "")
  /** What on this computer names the test's folder: the run's processes, while any is left. */
  const naming = () => spawnSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).stdout.split("\n").filter((row) => row.includes(base) && !row.includes("ps -axww"))
  const what = { quit: "hosts that quit when asked", stay: "hosts that stay", killed: "a device killed outright", failed: "devices whose stops fail" }[end]
  // Every run's route is direct, which gives the owner's host a direct port: in the "quit" run with the owner saying
  // another port than its own (`--disturb-direct`).
  const route = end === "quit" ? ["--direct", "--disturb-direct"] : ["--direct"]
  const failing = end === "failed" ? ["--fail-stop"] : []
  // The run that ends its own hosts (`endHost`) is given its hosts' checkout as a relative path, which it must still
  // match against the absolute one in each host's command line.
  const checkout = end === "killed" ? relative(process.cwd(), host) : host
  const driver = spawn(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--owner", "local", "--root", join(base, "data"), "--host-folder", checkout, ...route, ...failing], {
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
    // Both hosts' runtime folders are there by now, each to be removed.
    for (const deadline = Date.now() + 10_000; kept.some((folder) => !existsSync(folder)); await pause(100)) assert.ok(Date.now() < deadline, `its folders are there (${what}): ${kept.filter((folder) => !existsSync(folder)).join(", ")}`)
    const given = new Map(started().map((pid) => [pid, GivenSchema.parse(JSON.parse(readFileSync(join(hosts, `${pid}.json`), "utf8")))]))
    const [ownerHost, owner] = [...given].find(([, each]) => each.lan !== null) ?? []
    const [watcherHost] = [...given].find(([, each]) => each.lan === null) ?? []
    assert.ok(owner && ownerHost && watcherHost, `one host is the owner's, given a direct port, and one the watcher's: ${JSON.stringify([...given])}`)
    assert.deepEqual([...given.values()].map((each) => each.routes), ["1", "1"], "both hosts take direct routes")
    // Each host's command line names its entry, its last argument, by the absolute path, as `endHost` and this test's
    // cleanup look for it: a whole argument, since a relative path that climbs to it has the absolute one inside it.
    // Matched at the end, not split on spaces, so a path with one in it still is.
    const commands = started().map((pid) => spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim())
    assert.ok(commands.every((command) => command.endsWith(` ${join(host, "dist-electron", "entry.js")}`)), `each host names its checkout's absolute path (${what}): ${commands.join("; ")}`)
    if (end === "quit") {
      // The owner's host alone has a direct port and says another, the one the run's link listens on and carries to it.
      assert.ok(owner.said !== null && Number(owner.said) !== owner.lan, `the owner's host says another port than its own: ${JSON.stringify([...given.values()])}`)
      assert.deepEqual(given.get(watcherHost), { routes: "1", said: null, lan: null, device: given.get(watcherHost)?.device }, "the watcher's has neither")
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
    if (end === "killed") {
      // Its own device, which started it, and names the test's folder in its command line.
      assert.ok(naming().some((row) => Number(row.trim().split(/\s+/)[0]) === owner.device), `the owner's device is the run's (${what})`)
      process.kill(owner.device, "SIGKILL")
    } else process.kill(-(driver.pid ?? 0), "SIGINT")
    /**
     * Writes `file` once the run has said `line`, or has ended: a step that must come after what the line says. Resolves
     * with when it wrote it, a little after the line was said, or with nothing if the run ended without saying it.
     */
    const afterLine = async (line: string, file: string) => {
      while (driver.exitCode === null && !said.includes(line)) await pause(100)
      signal(file)
      return said.includes(line) ? Date.now() : undefined
    }
    const steps = Promise.all([
      // The owner's host listens, and the watcher's exits, only once each device's stop is waiting on it.
      end === "quit" && afterLine("[owner] its stop has begun", "go"),
      end === "quit" && afterLine("[watcher] its stop has begun", "exit"),
      // What the owner's host left goes once the run has counted it: the run, by then, has asked the watcher to stop
      // and the owner, which had ended.
      end === "stay" && afterLine("cleaning up: the owner device: its folder ", "release"),
      // The slow host's 25 s run from its device's stop.
      end === "killed" && afterLine("[watcher] its stop has begun", "listen"),
    ])
    const [code] = await Promise.race([exited, sleep(170_000).then(() => [undefined])])
    const stepped = await steps
    // Each step came after its line, not after a run that ended without saying it: the killed run's SIGTERM is held
    // against when its line was said.
    assert.ok(!stepped.includes(undefined), `the run said each line its steps wait for (${what}): ${said.slice(-3_000)}`)
    const slowBegan = stepped[3]
    const took = Date.now() - sent
    const stops = [...said.matchAll(/^.*host \d+ (stopped in|didn't stop).*$/gm)].map((match) => match[0])
    assert.equal(code, end === "killed" ? 1 : 130, `the run ends as ${end === "killed" ? "a lost device" : "Ctrl-C"} ends it (${what}): ${said.slice(-3_000)}`)
    const couldnt = [...said.matchAll(/^cleaning up: (.+)$/gm)].map((match) => match[1] ?? "")
    /** The folders the run removed itself, because their devices left them. */
    const removed = [...said.matchAll(/^removed the (\w+) device's folder (.+), which it left$/gm)].map((match) => `${match[1]} ${match[2]}`).sort()
    /** The hosts the run stopped itself, because their devices ended without stopping them. */
    const ended = [...said.matchAll(/^the (\w+) device ended without stopping its host (\d+): stopping it here$/gm)].map((match) => `${match[1]} ${match[2]}`)
    /** The hosts the run stopped itself, should they still be there, because their devices' stops failed. */
    const failedStops = [...said.matchAll(/^the (\w+) device's stop failed: stopping its host (\d+) here, should it still be there$/gm)].map((match) => `${match[1]} ${match[2]}`)
    const allFolders = [...said.matchAll(/^\[(\w+)\] its folder is (.+)$/gm)].map((match) => `${match[1]} ${match[2]}`).sort()
    const ownerFolders = [...said.matchAll(/^\[owner\] its folder is (.+)$/gm)].map((match) => `owner ${match[1]}`).sort()
    const fast = (line: string) => /stopped in [0-9.]+ s$/.test(line) && Number(/in ([0-9.]+) s/.exec(line)?.[1]) < 15
    if (end === "quit") {
      assert.deepEqual(couldnt, [], `with nothing it couldn't undo (${what})`)
      assert.equal(stops.filter(fast).length, 2, `each host stops as asked, within seconds (${what}): ${stops.join("; ")}`)
      assert.ok(existsSync(join(hosts, `quit-${ownerHost}`)), `the owner's host was asked to quit once it listened (${what})`)
      assert.ok(!existsSync(join(hosts, `quit-${watcherHost}`)), `and the watcher's, gone before it listened, never was (${what})`)
      assert.deepEqual(removed, [], `each folder removed by its own device (${what})`)
    } else if (end === "stay") {
      // The watcher's device killed its host, which wouldn't stop, and said so as the run asked it to stop. The
      // owner's said its folder stays as it ended, before the run asked: the run counts both, and removes that folder
      // once what named it has gone.
      const left = existsSync(join(hosts, "left")) ? readFileSync(join(hosts, "left"), "utf8") : "(none)"
      const ownerFolder = /^\[owner\] its folder is (.+)$/m.exec(said)?.[1]
      assert.deepEqual(couldnt, [`the watcher device: host ${watcherHost} didn't stop; killing it, which can leave what it started`, `the owner device: its folder ${ownerFolder} stays: sh ${left} outlived its host and still name it`], `with what it couldn't undo counted (${what}): ${said.slice(-3_000)}`)
      assert.equal(stops.filter(fast).length, 1, `the owner's host stops as asked (${what}): ${stops.join("; ")}`)
      assert.deepEqual(removed, [`owner ${ownerFolder}`], `and the run removed the folder the owner left (${what})`)
    } else if (end === "failed") {
      // Each device stopped its host and then failed, and said so: the run counts that, stops each host itself should it
      // still be there (each has gone), and removes the folders each device left.
      const failure = "its stop failed: it was told to fail (--fail-stop)"
      assert.deepEqual(couldnt, [`the watcher device: ${failure}`, `the owner device: ${failure}`], `with each failure counted once (${what}): ${said.slice(-3_000)}`)
      assert.equal(stops.filter(fast).length, 2, `each host stops as asked, within seconds (${what}): ${stops.join("; ")}`)
      assert.deepEqual(failedStops, [`watcher ${watcherHost}`, `owner ${ownerHost}`], `the run stops each host itself, should it still be there (${what})`)
      assert.deepEqual(removed, allFolders, `and removes the folders each left (${what})`)
    } else {
      // The watcher's host is signalled at its 30 s: its calls had only what was left of them, so its SIGTERM comes at
      // the deadline, not past it (a call given a fixed 10 s would make it about 35 s, a few seconds more about 33). The
      // deadline is held where the SIGTERM arrives, from when the test saw the stop begin, which is a little after it
      // did: how long the host then takes to go is a busy computer's, and not the stop's to bound. The owner's device
      // stopped nothing: the run stops its host, through the host's own stop by signal, and removes its folders.
      assert.deepEqual(couldnt, [], `with nothing it couldn't undo (${what}): ${said.slice(-3_000)}`)
      assert.ok(stops.some((line) => new RegExp(`^\\[watcher\\] host ${watcherHost} stopped in (3\\d|[4-9]\\d)\\.\\d s \\(its quit call failed: it didn't answer in time\\)$`).test(line)), `the watcher's host, slow to answer, stops once signalled, after its 30 s (${what}): ${stops.join("; ")}`)
      const signalledAt = existsSync(join(hosts, `sigterm-${watcherHost}`)) ? Number(readFileSync(join(hosts, `sigterm-${watcherHost}`), "utf8")) : Number.NaN
      const signalledIn = (signalledAt - Number(slowBegan)) / 1000
      assert.ok(signalledIn < 31, `and its SIGTERM comes at its stop's 30 s, not past them (${what}): ${signalledIn.toFixed(1)} s after its stop began`)
      assert.deepEqual(ended, [`owner ${ownerHost}`], `the run stopped the owner's host itself (${what})`)
      assert.deepEqual(removed, ownerFolders, `and removed the owner's folders (${what})`)
    }
    if (end !== "killed") assert.deepEqual(ended, [], `a device that stopped stopped its own host (${what})`)
    if (end !== "failed") assert.deepEqual(failedStops, [], `no device's stop failed (${what})`)
    assert.deepEqual(started().filter(alive), [], `its hosts ended (${what})`)
    assert.deepEqual(kept.filter((folder) => existsSync(folder)), [], `its folders removed, its hosts' too (${what})`)
    assert.deepEqual(readdirSync(join(base, "data")), [], `nothing left where its devices' data went (${what})`)
    assert.deepEqual(naming(), [], `and nothing of it still running (${what})`)
    return { took, stops }
  } finally {
    for (const file of ["go", "exit", "release", "listen"]) signal(file)
    // Only what is this run's: its driver's group, while it leads one, and its own stand-ins and what they left, whose
    // command lines name its folder (a process id may since be another's).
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

// The run whose hosts stay alongside the others, one after another: the first whose hosts quit as asked, the stop a
// real host takes, then the one whose devices' stops fail, then the one with a device killed outright. Each run's own
// cleanup is done before a failure ends the test.
const next = (before: Promise<unknown>, end: End) => before.then(() => run(end), () => run(end))
const quitting = run("quit")
const failing = next(quitting, "failed")
const results = await Promise.allSettled([quitting, run("stay"), failing, next(failing, "killed")])
const failed = results.flatMap((each) => (each.status === "rejected" ? [each.reason] : []))
if (failed.length) throw failed.length === 1 ? failed[0] : new AggregateError(failed, `${failed.length} runs failed`)
const [quit, stay, failedStop, killed] = results.map((each) => (each.status === "fulfilled" ? each.value : { took: 0, stops: [] }))
assert.ok(quit && stay && failedStop && killed)
assert.ok(quit.took < 15_000, `a run whose hosts quit undoes itself in seconds: ${quit.took} ms (${quit.stops.join("; ")})`)
process.stdout.write(`scorecard driver: a run ended partway undoes what it started, and counts what its devices couldn't (${(quit.took / 1000).toFixed(1)} s with hosts that quit, ${(stay.took / 1000).toFixed(1)} s with hosts that stay, ${(failedStop.took / 1000).toFixed(1)} s with stops that fail, ${(killed.took / 1000).toFixed(1)} s with a device killed)\n`)
