import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// A scorecard run (scripts/scorecard-sync.ts, both devices on this computer) ended by Ctrl-C partway: once its devices'
// hosts have started, SIGINT to its process group, as a terminal sends it. What the run started is undone, newest
// first: its devices stop their hosts and remove their folders, then its links and its cloud close, and it exits 130
// with nothing left. Its hosts are stand-ins, never a real host: on the host's socket they answer the two calls a
// device's stop makes (`quitHost`), and either quit as a real host does or, to reach the stop's last stages, stay until
// they're signalled. Its model is the scripted stand-in. Its folders are under the temp folder's `scorecard-driver-*`,
// removed as it ends; a test killed outright leaves them.
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * A host that says it started, then answers on its socket as a host does to a device's stop (`mako:lifecycle-state`,
 * then `mako:lifecycle-command` to quit) and, if `quits`, exits as a real host does then. It answers nothing else, so
 * its device's start waits on it as on a host still starting.
 */
const standIn = (hosts: string, quits: boolean) => `const { mkdirSync, writeFileSync } = require("node:fs")
const { dirname, join } = require("node:path")
writeFileSync(join(${JSON.stringify(hosts)}, String(process.pid)), "")
const socket = process.env.MAKO_WEB_SOCKET
mkdirSync(dirname(socket), { recursive: true })
const state = (operation) => ({ work: [], revision: "1", operation })
require("node:http").createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => (body += chunk)).on("end", () => {
    if (request.url !== "/rpc") return void response.writeHead(404).end()
    const { channel } = JSON.parse(body)
    const quit = channel === "mako:lifecycle-command"
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, value: state(quit ? { kind: "waiting", action: "quit" } : { kind: "idle" }) }))
    if (quit && ${quits}) setTimeout(() => process.exit(0), 50)
  })
}).listen(socket)
`

async function ctrlC(quits: boolean): Promise<number> {
  const base = mkdtempSync(join(tmpdir(), "scorecard-driver-"))
  const host = join(base, "host")
  const hosts = join(base, "hosts")
  mkdirSync(join(host, "dist-electron"), { recursive: true })
  mkdirSync(hosts)
  writeFileSync(join(host, "dist-electron", "entry.js"), standIn(hosts, quits))
  const started = () => readdirSync(hosts).map(Number)
  /** What on this computer names the test's folder: the run's processes, while any is left. */
  const naming = () => spawnSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).stdout.split("\n").filter((row) => row.includes(base) && !row.includes("ps -axww"))
  const what = quits ? "hosts that quit when asked" : "hosts that stay until signalled"
  const driver = spawn(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--owner", "local", "--root", join(base, "data"), "--host-folder", host], {
    stdio: ["ignore", "ignore", "pipe"], detached: true, env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" },
  })
  let said = ""
  driver.stderr.on("data", (chunk: Buffer) => void (said += chunk.toString()))
  const exited = once(driver, "exit")
  try {
    for (const deadline = Date.now() + 180_000; started().length < 2; await sleep(200)) assert.ok(Date.now() < deadline && driver.exitCode === null, `both hosts start (${what}): ${said.slice(-2_000)}`)
    const folders = [...said.matchAll(/its folder is (.+)$/gm)].map((match) => match[1] ?? "")
    assert.ok(folders.length >= 4, `the devices said their folders, theirs and their hosts' (${what}): ${folders.join(", ")}`)
    // Both hosts' runtime folders hold their sockets by now, so each of its folders is there to be removed.
    for (const deadline = Date.now() + 10_000; folders.some((folder) => !existsSync(folder)); await sleep(100)) assert.ok(Date.now() < deadline, `its folders are there (${what}): ${folders.filter((folder) => !existsSync(folder)).join(", ")}`)
    const sent = Date.now()
    process.kill(-(driver.pid ?? 0), "SIGINT")
    const [code] = await Promise.race([exited, sleep(170_000).then(() => [undefined])])
    const took = Date.now() - sent
    assert.equal(code, 130, `the run ends as Ctrl-C ends it (${what}): ${said.slice(-3_000)}`)
    assert.doesNotMatch(said, /^cleaning up: /m, `with nothing it couldn't undo (${what})`)
    assert.deepEqual(started().filter(alive), [], `its hosts ended (${what})`)
    assert.match(said, quits ? /host \d+ stopped in [0-9.]+ s/ : /host \d+ stopped in (3\d|4\d)\.\d s/, `as a host stops (${what})`)
    assert.deepEqual(folders.filter((folder) => existsSync(folder)), [], `its folders removed, its hosts' too (${what})`)
    assert.deepEqual(readdirSync(join(base, "data")), [], `nothing left where its devices' data went (${what})`)
    assert.deepEqual(naming(), [], `and nothing of it still running (${what})`)
    return took
  } finally {
    if (driver.exitCode === null) process.kill(-(driver.pid ?? 0), "SIGKILL")
    for (const pid of started()) if (alive(pid)) process.kill(pid, "SIGKILL")
    rmSync(base, { recursive: true, force: true })
  }
}

// Both at once, each its own run: one whose hosts quit as asked, the stop a real host takes, and one whose hosts stay,
// which the device's stop signals once they've had their time (`HOST_STOP_MS`).
const [quitting, staying] = await Promise.all([ctrlC(true), ctrlC(false)])
assert.ok(quitting < 15_000, `a run whose hosts quit undoes itself in seconds: ${quitting} ms`)
process.stdout.write(`scorecard driver: a run ended by Ctrl-C partway undoes what it started, and leaves nothing (${(quitting / 1000).toFixed(1)} s with hosts that quit, ${(staying / 1000).toFixed(1)} s with hosts that stay)\n`)
