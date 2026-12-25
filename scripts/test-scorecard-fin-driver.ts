import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"

// `--fin`'s proof stops the owner's device partway, as a device that goes quiet. The driver (scripts/scorecard-sync.ts,
// both devices on this computer) ends a run that loses a device, so that stop goes through the run's own
// (`stopOwner`, `earlyStops`): the device's ending then isn't a loss, the run's cleanup counts what that stop answered
// rather than asking a device that has gone, and the Fin's checkout goes after the devices have stopped.
//
// The proof needs real hosts, so the run here is `--stop-owner-early`: its stand-in hosts never sign in, and once the
// owner's has started the run stops the owner's device through that same stop, then waits to be ended (Ctrl-C). Its
// devices' stops fail once they've stopped their hosts (`--fail-stop`), so what the owner's stop answered is something
// to count: a cleanup that asked again would hear nothing, and take it that the device ended without stopping its host.
// The stand-ins answer on the host's socket the two calls a device's stop makes, quit as asked, and note it. Its model
// is the scripted stand-in. Its folders are under the temp folder's `scorecard-fin-driver-*`.
/** A wait between looks, which holds the process. */
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** A bound raced against what holds the process anyway (the driver): it doesn't hold it itself. */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
// Electron installs itself on its first `require` in a fresh node_modules, which the devices would race.
createRequire(import.meta.url)("electron")

const standIn = (hosts: string) => `const { mkdirSync, writeFileSync } = require("node:fs")
const { dirname, join } = require("node:path")
const hosts = ${JSON.stringify(hosts)}
const socket = process.env.MAKO_WEB_SOCKET
mkdirSync(dirname(socket), { recursive: true })
const state = (operation) => ({ work: [], revision: "1", operation })
require("node:http").createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => (body += chunk)).on("end", () => {
    if (request.url !== "/rpc") return void response.writeHead(404).end()
    const quit = JSON.parse(body).channel === "mako:lifecycle-command"
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, value: state(quit ? { kind: "waiting", action: "quit" } : { kind: "idle" }) }))
    if (!quit) return
    writeFileSync(join(hosts, "quit-" + process.pid), "")
    setTimeout(() => process.exit(0), 50)
  })
}).listen(socket, () => writeFileSync(join(hosts, String(process.pid)), ""))
`

// Both devices on this computer reach the cloud at its one loopback address: a run with one on another computer is refused
// before anything starts, not told an address that's nothing there.
for (const remote of [["--remote", "someone@example.invalid"], ["--owner", "remote", "--remote", "someone@example.invalid"]]) {
  const refused = spawnSync(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--fin", ...remote], { encoding: "utf8", timeout: 60_000, env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" } })
  assert.ok(refused.status !== 0 && refused.stderr.includes("--fin runs both devices on this computer: it takes --owner local and no --remote"), `--fin ${remote.join(" ")} is refused: ${refused.stderr.slice(-1_000)}`)
}

const base = mkdtempSync(join(tmpdir(), "scorecard-fin-driver-"))
const host = join(base, "host")
const hosts = join(base, "hosts")
const data = join(base, "data")
mkdirSync(join(host, "dist-electron"), { recursive: true })
mkdirSync(hosts)
writeFileSync(join(host, "dist-electron", "entry.js"), standIn(hosts))
const started = () => readdirSync(hosts).filter((name) => /^\d+$/.test(name)).map(Number)
/** What on this computer names the test's folder: the run's processes, while any is left. */
const naming = () => spawnSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).stdout.split("\n").filter((row) => row.includes(base) && !row.includes("ps -axww"))
const driver = spawn(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--owner", "local", "--root", data, "--host-folder", host, "--fin", "--stop-owner-early", "--fail-stop"], {
  stdio: ["ignore", "ignore", "pipe"], detached: true, env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" },
})
let said = ""
driver.stderr.on("data", (chunk: Buffer) => void (said += chunk.toString()))
const exited = once(driver, "exit")
const folders = () => [...said.matchAll(/its folder is (.+)$/gm)].map((match) => match[1] ?? "")
const lines = (pattern: RegExp) => [...said.matchAll(pattern)].map((match) => match[0])
try {
  for (const deadline = Date.now() + 240_000; !said.includes("stopped the owner's device early"); await pause(200))
    assert.ok(Date.now() < deadline && driver.exitCode === null, `the run stops the owner's device once its host has started: ${said.slice(-3_000)}`)
  const ownerHost = Number(/^\[owner\] its host is (\d+)$/m.exec(said)?.[1])
  assert.ok(ownerHost > 0, `the owner's device said its host: ${said.slice(-2_000)}`)
  assert.ok(existsSync(join(hosts, `quit-${ownerHost}`)), "its device stopped its host, as asked")
  // The device ends half a second after it answers: a run that took that for a lost device would end then, failed.
  for (const until = Date.now() + 5_000; Date.now() < until && driver.exitCode === null; await pause(100));
  assert.equal(driver.exitCode, null, `a device the run stopped itself isn't one it lost: the run goes on: ${said.slice(-3_000)}`)
  assert.deepEqual(lines(/^.* during the run; ending it$/gm), [], "nothing was lost during the run")
  process.kill(-(driver.pid ?? 0), "SIGINT")
  const [code] = await Promise.race([exited, sleep(180_000).then(() => [undefined])])
  assert.equal(code, 130, `the run ends as Ctrl-C ends it: ${said.slice(-3_000)}`)
  const failure = "its stop failed: it was told to fail (--fail-stop)"
  assert.deepEqual(lines(/^cleaning up: the owner device: .*$/gm), [`cleaning up: the owner device: ${failure}`], `what the owner's one stop answered is counted, once: ${said.slice(-3_000)}`)
  assert.deepEqual(lines(/^\[owner\] its stop has begun$/gm).length, 1, "the owner's device was asked to stop once")
  assert.deepEqual(lines(/^the owner device ended without stopping its host .*$/gm), [], "the cleanup didn't ask a device that had gone, and take its silence for a host left running")
  assert.deepEqual(lines(/^the owner device's stop failed: stopping its host .*$/gm), [`the owner device's stop failed: stopping its host ${ownerHost} here, should it still be there`], "it took the stop's answer: one that failed may have left its host")
  // Removed once the devices that may still write in it have stopped: after the owner's stop is counted.
  const checkoutGone = said.search(/^removed the Fin's checkout /m)
  assert.ok(checkoutGone > said.search(/^the owner device's stop failed: stopping its host /m) && checkoutGone > said.search(/^\[watcher\] its stop has begun$/m), `the Fin's checkout goes after the devices stop: ${said.slice(-3_000)}`)
  assert.deepEqual(started().filter(alive), [], "its hosts ended")
  assert.deepEqual(folders().filter((folder) => existsSync(folder)), [], "its devices' folders are gone, their hosts' too")
  assert.deepEqual(readdirSync(data), [], "and the Fin's checkout went with the run, where the devices' data went")
  assert.deepEqual(naming(), [], "and nothing of it is still running")
} finally {
  try {
    if (driver.exitCode === null && driver.signalCode === null) process.kill(-(driver.pid ?? 0), "SIGKILL")
  } catch {
    // Gone already.
  }
  const ours = new Set(naming().map((row) => Number(row.trim().split(/\s+/)[0])))
  for (const pid of started()) if (ours.has(pid)) process.kill(pid, "SIGKILL")
  for (const folder of folders()) if (folder.startsWith(join(tmpdir(), "mako-host-"))) rmSync(folder, { recursive: true, force: true })
  rmSync(base, { recursive: true, force: true })
}
console.log("scorecard fin driver: a device the run stops partway isn't lost, its one stop's answer is what the cleanup counts, and the Fin's checkout goes after the devices")
