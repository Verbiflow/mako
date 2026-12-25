import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// A scorecard run (scripts/scorecard-sync.ts, both devices on this computer) ended by Ctrl-C partway: once its devices'
// hosts have started, SIGINT to its process group, as a terminal sends it. What the run started is undone, newest
// first: its devices stop their hosts and remove their folders, then its links and its cloud close, and it exits 130
// with nothing left. Its hosts are stand-ins that only wait to be ended, never a real host; its model is the scripted
// stand-in. Its folders are under one of the temp folder's `scorecard-driver-*`, removed as it ends; a test killed
// outright leaves it.
const base = mkdtempSync(join(tmpdir(), "scorecard-driver-"))
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())
const host = join(base, "host")
const hosts = join(base, "hosts")
mkdirSync(join(host, "dist-electron"), { recursive: true })
mkdirSync(hosts)
// A host that says it started and waits, as a real one that never answered would, until it's ended.
writeFileSync(join(host, "dist-electron", "entry.js"), `require("node:fs").writeFileSync(require("node:path").join(${JSON.stringify(hosts)}, String(process.pid)), "")\nsetInterval(() => {}, 1_000)\n`)
const started = () => readdirSync(hosts).map(Number)
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** What on this computer names the test's folder: the run's processes, while any is left. */
const naming = () => (spawnSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).stdout.split("\n").filter((row) => row.includes(base) && !row.includes("ps -axww")))

const driver = spawn(process.execPath, ["--import", "tsx", "scripts/scorecard-sync.ts", "--owner", "local", "--root", join(base, "data"), "--host-folder", host], {
  stdio: ["ignore", "ignore", "pipe"], detached: true, env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" },
})
let said = ""
driver.stderr.on("data", (chunk: Buffer) => void (said += chunk.toString()))
const exited = once(driver, "exit")
try {
  for (const deadline = Date.now() + 180_000; started().length < 2; await sleep(200)) assert.ok(Date.now() < deadline && driver.exitCode === null, `both hosts start: ${said.slice(-2_000)}`)
  const folders = [...said.matchAll(/its folder is (.+)$/gm)].map((match) => match[1] ?? "")
  assert.ok(folders.length >= 2, `the devices said their folders: ${folders.join(", ")}`)
  assert.ok(folders.some((folder) => existsSync(folder)), "which are there")
  process.kill(-(driver.pid ?? 0), "SIGINT")
  const [code] = await Promise.race([exited, sleep(170_000).then(() => [undefined])])
  assert.equal(code, 130, `the run ends as Ctrl-C ends it: ${said.slice(-3_000)}`)
  assert.doesNotMatch(said, /^cleaning up: /m, "with nothing it couldn't undo")
  assert.deepEqual(started().filter(alive), [], "its hosts ended")
  assert.deepEqual(folders.filter((folder) => existsSync(folder)), [], "its folders removed")
  assert.deepEqual(readdirSync(join(base, "data")), [], "nothing left where its devices' data went")
  assert.deepEqual(naming(), [], "and nothing of it still running")
} finally {
  if (driver.exitCode === null) process.kill(-(driver.pid ?? 0), "SIGKILL")
  for (const pid of started()) if (alive(pid)) process.kill(pid, "SIGKILL")
  rmSync(base, { recursive: true, force: true })
}
process.stdout.write("scorecard driver: a run ended by Ctrl-C partway undoes what it started, and leaves nothing\n")
