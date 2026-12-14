import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { test } from "node:test"
import { z } from "zod"
import { LinuxHostUpdates } from "@mako/host/application/linux-host-updates"
import { buildLabel, chosenBuild, linked, readTrial, writeTrial } from "@mako/host/base/linux-host-layout"
import { MACHINE_SETUP_SCRIPT } from "@mako/host/usage/machine-setup-script"

/**
 * A Linux machine's host keeps itself current (docs/linux-device.md, "How it stays current"): its launcher starts it
 * again on a new build and takes a build that doesn't start back; its updater downloads the release's build, checks it
 * by its sha256 and stages it, then swaps it in for the install; and machine setup over SSH lays a Mac's build out
 * beside a running host, which moves to it once no turn runs, never restarted in the middle of one. Every home and
 * layout here is a temporary folder of the test's.
 */
const ENTRY = resolve("packages/host/dist/mako-host.js")
const folder = mkdtempSync(join(tmpdir(), "mako-linux-updates-"))
process.on("exit", () => rmSync(folder, { recursive: true, force: true }))

const stamp = (id: string, builtAt: string) => ({ id, builtAt, revision: id.slice(0, 1).repeat(40), dirty: false })

/**
 * A build whose host does, at each of its starts, what `acts` says: `relaunch` (exits for its launcher to start it
 * again), `swap` (swaps `current` to `swapTo` as an install does, and leaves), `fail` (exits 1 before it has started),
 * `up` (has started, proving a trial, and quits). Each start is logged with the flags its Node was given.
 */
function fakeBuild(root: string, name: string, how: { stamp?: ReturnType<typeof stamp>; acts?: string[]; swapTo?: string; cli?: boolean } = {}): string {
  const build = join(root, "builds", name)
  mkdirSync(join(build, "packages/host/dist"), { recursive: true })
  writeFileSync(join(build, "package.json"), JSON.stringify({ name: "mako", version: "0.0.1", ...(how.stamp && { makoBuild: how.stamp }) }))
  writeFileSync(join(build, "behave.json"), JSON.stringify({ acts: how.acts ?? [], swapTo: how.swapTo }))
  writeFileSync(join(build, ".installed"), "")
  writeFileSync(
    join(build, "packages/host/dist/mako-host.js"),
    `#!/usr/bin/env -S node --max-semi-space-size=16
const fs = require("node:fs"), path = require("node:path")
const build = path.resolve(__dirname, "../../..")
const root = process.env.MAKO_HOST_ROOT
const home = process.env.HOME
const command = process.argv[2]
if (${how.cli === true} && command !== undefined && command !== "launch") {
  if (command === "update") {
    const answer = fs.existsSync(home + "/answer") ? fs.readFileSync(home + "/answer", "utf8").trim() : "none"
    if (answer === "none") process.exit(2)
    if (answer === "unknown") process.exit(1)
    console.log(answer)
  } else if (command === "status") {
    if (fs.existsSync(home + "/starting")) fs.unlinkSync(home + "/starting")
    else console.log("Links: account connected")
  } else {
    fs.appendFileSync(home + "/calls", command + "\\n")
    if (command === "stop" && fs.existsSync(home + "/busy")) process.exit(1)
  }
  process.exit(0)
}
if (${how.cli === true}) { fs.appendFileSync(home + "/calls", "launch " + path.basename(build) + "\\n"); process.exit(0) }
const log = process.env.TEST_LOG
const started = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n").filter((line) => line.startsWith(path.basename(build) + " ")).length : 0
fs.appendFileSync(log, path.basename(build) + " " + process.env.MAKO_HOST_LAUNCHER + " " + process.execArgv.join(" ") + "\\n")
const { acts, swapTo } = JSON.parse(fs.readFileSync(path.join(build, "behave.json"), "utf8"))
const act = acts[started] ?? "up"
if (act === "relaunch") process.exit(75)
if (act === "fail") process.exit(1)
if (act === "stop") {
  process.on("SIGTERM", () => process.exit(75))
  console.error("ready to stop")
  setTimeout(() => process.exit(1), 5000)
  return
}
if (act === "swap") {
  const next = path.join(root, "builds", swapTo)
  fs.writeFileSync(path.join(root, "trial.json"), JSON.stringify({ build: fs.realpathSync(next), previous: fs.realpathSync(build), attempts: 0 }))
  fs.rmSync(path.join(root, "previous"), { force: true }); fs.symlinkSync(fs.realpathSync(build), path.join(root, "previous"))
  fs.rmSync(path.join(root, "current"), { force: true }); fs.symlinkSync(next, path.join(root, "current"))
  process.exit(0)
}
const trial = path.join(root, "trial.json")
if (fs.existsSync(trial) && JSON.parse(fs.readFileSync(trial, "utf8")).build === fs.realpathSync(build)) fs.rmSync(trial)
process.exit(0)
`
  )
  chmodSync(join(build, "packages/host/dist/mako-host.js"), 0o755)
  return realpathSync(build)
}

function point(root: string, name: string, target: string): void {
  rmSync(join(root, name), { force: true })
  symlinkSync(target, join(root, name))
}

function launch(root: string, log: string, options: { recover?: boolean; stopAt?: string } = {}): Promise<number | null> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [ENTRY, "launch", ...(options.recover ? ["--recover"] : [])], { env: { ...process.env, MAKO_HOST_ROOT: root, TEST_LOG: log }, stdio: ["ignore", "ignore", "pipe"] })
    child.stderr.on("data", (data: Buffer) => {
      if (options.stopAt && data.toString().includes(options.stopAt)) child.kill("SIGTERM")
    })
    child.on("exit", (code) => done(code))
  })
}

const starts = (log: string) => readFileSync(log, "utf8").trim().split("\n").map((line) => line.split(" ")[0])

test("the launcher hands a crash to its supervisor, recovers without one and slows repeated restarts", async () => {
  for (const [name, acts, recover] of [["service", ["fail"], false], ["fallback", ["fail"], true], ["loop", ["relaunch", "relaunch"], false]] as const) {
    const root = join(folder, name)
    point(root, "current", fakeBuild(root, "aaaa", { acts: [...acts] }))
    const log = join(root, "log")
    const start = performance.now()
    assert.equal(await launch(root, log, { recover }), name === "service" ? 1 : 0)
    assert.equal(starts(log).length, name === "service" ? 1 : acts.length + 1)
    if (name !== "service") assert.ok(performance.now() - start >= 990, "the first backoff is one second")
  }
})

test("a stop wins over both a restart request and a pending recovery", async () => {
  for (const [act, stopAt] of [["stop", "ready to stop"], ["fail", "retrying"]] as const) {
    const root = join(folder, act)
    point(root, "current", fakeBuild(root, "aaaa", { acts: [act] }))
    const log = join(root, "log")
    assert.equal(await launch(root, log, { recover: true, stopAt }), 0)
    assert.deepEqual(starts(log), ["aaaa"])
  }
})

test("stop cancels a pending retry even while no host can answer it", async () => {
  const root = join(folder, "cancel")
  point(root, "current", fakeBuild(root, "aaaa", { acts: ["fail"] }))
  const log = join(root, "log")
  const env = { HOME: root, MAKO_HOST_ROOT: root, MAKO_DATA_ROOT: root, TMPDIR: ".", TEST_LOG: log }
  const child = spawn(process.execPath, [ENTRY, "launch", "--recover"], { cwd: root, env, stdio: ["ignore", "ignore", "pipe"] })
  const ended = new Promise((done) => child.on("exit", done))
  for await (const message of child.stderr) {
    if (String(message).includes("retrying")) {
      execFileSync(process.execPath, [ENTRY, "stop"], { cwd: root, env })
      break
    }
  }
  assert.equal(await ended, 0)
  assert.deepEqual(starts(log), ["aaaa"])
  assert.equal(linked(root, "retry"), undefined)
})

test("only an absent socket lets update or stop tell setup that no host runs", () => {
  const cwd = join(folder, "probe")
  mkdirSync(cwd)
  // A loop in the path makes a probe fail even as root. Keep the socket path short on macOS.
  symlinkSync("loop", join(cwd, "loop"))
  const run = (command: string, temp: string) => spawnSync(process.execPath, [ENTRY, command], {
    cwd, env: { HOME: cwd, MAKO_DATA_ROOT: cwd, TMPDIR: temp }, stdio: "ignore",
  }).status
  assert.equal(run("update", "absent"), 2)
  assert.equal(run("stop", "absent"), 0)
  assert.equal(run("update", "loop"), 1)
  assert.equal(run("stop", "loop"), 1)
})

test("the launcher starts the host again when it asks, and on the build an install swapped in", async () => {
  const root = join(folder, "launch-swap")
  const a = fakeBuild(root, "aaaa", { acts: ["relaunch", "swap"], swapTo: "bbbb" })
  const b = fakeBuild(root, "bbbb")
  point(root, "current", a)
  const log = join(root, "log")
  assert.equal(await launch(root, log), 0)
  assert.deepEqual(starts(log), ["aaaa", "aaaa", "bbbb"], "a restart starts it again; an install starts the new build")
  assert.match(readFileSync(log, "utf8").split("\n")[0]!, /^aaaa 1 --max-semi-space-size=16$/, "the host knows its launcher, and runs with its entry's own Node flags")
  assert.equal(linked(root, "current"), b)
  assert.equal(readTrial(root), undefined, "the new build started, so its trial is over")
})

test("a build that doesn't start goes back to the one before", async () => {
  const root = join(folder, "launch-back")
  const a = fakeBuild(root, "aaaa", { acts: ["swap"], swapTo: "bbbb" })
  fakeBuild(root, "bbbb", { acts: ["fail", "fail"] })
  point(root, "current", a)
  const log = join(root, "log")
  assert.equal(await launch(root, log), 0)
  assert.deepEqual(starts(log), ["aaaa", "bbbb", "aaaa"])
  assert.equal(linked(root, "current"), a, "the build before runs again")
  assert.equal(readTrial(root), undefined)
  assert.ok(!existsSync(join(root, "previous")))

  // Started twice on trial without proving itself (the launcher itself restarted between), it goes back before a third.
  const again = join(folder, "launch-twice")
  const one = fakeBuild(again, "aaaa")
  const two = fakeBuild(again, "bbbb")
  point(again, "current", two)
  writeTrial(again, { build: two, previous: one, attempts: 2 })
  const log2 = join(again, "log")
  assert.equal(await launch(again, log2), 0)
  assert.deepEqual(starts(log2), ["aaaa"])
})

test("in the container, the newest of the image's build and the volume's runs", () => {
  const root = join(folder, "image")
  const image = fakeBuild(join(folder, "image-opt"), "opt", { stamp: stamp("1111111111111111", "2026-12-01T00:00:00.000Z") })
  assert.equal(chosenBuild(root, image), image, "with nothing downloaded, the image's")
  const newer = fakeBuild(root, "2222222222222222", { stamp: stamp("2222222222222222", "2026-12-02T00:00:00.000Z") })
  point(root, "current", newer)
  assert.equal(chosenBuild(root, image), newer, "a newer download takes over")
  const older = fakeBuild(root, "0000000000000000", { stamp: stamp("0000000000000000", "2026-11-30T00:00:00.000Z") })
  point(root, "current", older)
  assert.equal(chosenBuild(root, image), image, "a newer image takes over from an older download")
  assert.equal(buildLabel(newer), "2222222")
  assert.equal(buildLabel(join(root, "builds", "abcdef0123456789"), "mac"), "abcdef0", "a Mac's build by its own hash")
})

const AddressSchema = z.object({ port: z.number() })
/** The port a server listening on TCP took. */
function portOf(server: Server): number {
  return AddressSchema.parse(server.address()).port
}

/** A release as the workflow publishes it, served from this process: its manifest, the build and a Node. */
async function release(dir: string, build: string, how: { id: string; builtAt: string; node?: string; corrupt?: boolean }): Promise<{ url: string; server: Server; served: string[] }> {
  mkdirSync(dir, { recursive: true })
  const asset = join(dir, "host.tar.gz")
  execFileSync("tar", ["-czf", asset, "-C", build, "."])
  const nodeDir = join(dir, "node-src", "node-v99.0.0-linux-arm64", "bin")
  mkdirSync(nodeDir, { recursive: true })
  writeFileSync(join(nodeDir, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  const nodeTar = join(dir, "node.tar.gz")
  execFileSync("tar", ["-czf", nodeTar, "-C", join(dir, "node-src"), "node-v99.0.0-linux-arm64"])
  const sum = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex")
  const served: string[] = []
  const server = createServer((request, response) => {
    served.push(request.url ?? "")
    const file = request.url === "/r/host.tar.gz" ? asset : request.url === "/node.tar.gz" ? nodeTar : undefined
    if (request.url === "/r/manifest.json") {
      const port = portOf(server)
      const manifest = {
        format: 1, id: how.id, revision: how.id.slice(0, 1).repeat(40), version: how.id.slice(0, 7), builtAt: how.builtAt,
        assets: { arm64: { url: "host.tar.gz", sha256: how.corrupt ? "0".repeat(64) : sum(asset), size: readFileSync(asset).length } },
        node: { version: how.node ?? process.versions.node, arm64: { url: `http://127.0.0.1:${port}/node.tar.gz`, sha256: sum(nodeTar) } },
        harnessBuilds: { format: 1, builds: {} },
      }
      response.end(JSON.stringify(manifest))
    } else if (file) response.end(readFileSync(file))
    else response.writeHead(404).end()
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  return { url: `http://127.0.0.1:${portOf(server)}/r/manifest.json`, server, served }
}

test("following the release: a newer build is downloaded, checked, staged, swapped in, and the swap undone if the host stays", async () => {
  const root = join(folder, "release")
  const running = fakeBuild(root, "1111111111111111", { stamp: stamp("1111111111111111", "2026-12-01T00:00:00.000Z") })
  point(root, "current", running)
  const next = fakeBuild(join(folder, "release-src"), "next", { stamp: stamp("2222222222222222", "2026-12-02T00:00:00.000Z") })
  rmSync(join(next, ".installed"))
  const served = await release(join(folder, "release-served"), next, { id: "2222222222222222", builtAt: "2026-12-02T00:00:00.000Z", node: "99.0.0" })
  const seen: string[] = []
  let asked = 0
  const updates = new LinuxHostUpdates({ root, follows: "release", appRoot: running, mode: "auto", release: served.url, arch: "arm64", changed: (state) => seen.push(state.status), installWhenIdle: async () => { asked += 1 } })
  try {
    assert.equal(updates.state().version, "1111111")
    const ready = await updates.check()
    assert.deepEqual([ready.status, ready.available, ready.version], ["ready", "2222222", "1111111"])
    assert.ok(seen.includes("checking") && seen.includes("downloading"), `it said where it was: ${seen.join(", ")}`)
    assert.equal(asked, 1, "on auto it asks for the install once no turn runs")
    const staged = linked(root, "staged")!
    assert.equal(basename(staged), "2222222222222222")
    assert.equal(readFileSync(join(staged, ".mako-node"), "utf8").trim(), "99.0.0", "the build names the Node it runs on")
    assert.ok(existsSync(join(root, "node", "v99.0.0", "bin", "node")), "and that Node is laid out, once")
    assert.deepEqual(await updates.nextHarnessBuilds(), { format: 1, builds: {} }, "its harness builds are fetched before it installs")
    const undo = updates.swap()
    assert.equal(linked(root, "current"), staged)
    assert.equal(linked(root, "previous"), running)
    assert.deepEqual(readTrial(root), { build: staged, previous: running, attempts: 0 })
    assert.equal(linked(root, "staged"), undefined)
    undo()
    assert.equal(linked(root, "current"), running, "a host that didn't leave runs on as it was")
    assert.equal(linked(root, "staged"), staged)
    assert.equal(readTrial(root), undefined)
    // Looked again, nothing is downloaded twice.
    served.served.length = 0
    assert.equal((await updates.check()).status, "ready")
    assert.deepEqual(served.served, ["/r/manifest.json"])
  } finally {
    served.server.close()
  }

  // The running build, or one newer than the release's, is current.
  const same = await release(join(folder, "release-same"), next, { id: "1111111111111111", builtAt: "2026-12-01T00:00:00.000Z" })
  const older = await release(join(folder, "release-older"), next, { id: "0000000000000000", builtAt: "2026-11-01T00:00:00.000Z" })
  try {
    for (const url of [same.url, older.url]) {
      const current = new LinuxHostUpdates({ root, follows: "release", appRoot: running, mode: "ask", release: url, arch: "arm64", changed: () => {}, installWhenIdle: async () => assert.fail("nothing to install") })
      assert.equal((await current.check()).status, "current")
      assert.equal(linked(root, "staged"), undefined, "a staged build the release no longer names goes")
    }
  } finally {
    same.server.close()
    older.server.close()
  }

  // Bytes that aren't the release's sha256 are never unpacked.
  const fresh = join(folder, "release-corrupt")
  const mine = fakeBuild(fresh, "1111111111111111", { stamp: stamp("1111111111111111", "2026-12-01T00:00:00.000Z") })
  const corrupt = await release(join(folder, "release-corrupt-served"), next, { id: "3333333333333333", builtAt: "2026-12-03T00:00:00.000Z", corrupt: true })
  try {
    const failing = new LinuxHostUpdates({ root: fresh, follows: "release", appRoot: mine, mode: "ask", release: corrupt.url, arch: "arm64", changed: () => {}, installWhenIdle: async () => {} })
    const failed = await failing.check()
    assert.equal(failed.status, "error")
    assert.match(failed.error ?? "", /didn't match its sha256/)
    assert.ok(!existsSync(join(fresh, "builds", "3333333333333333")))
    assert.equal(linked(fresh, "staged"), undefined)
  } finally {
    corrupt.server.close()
  }
})

test("following a Mac: only the build it staged, never the release; a started build ends its trial and old builds go", async () => {
  const root = join(folder, "mac")
  const running = fakeBuild(root, "aaaaaaaaaaaaaaaa", { stamp: stamp("0e33f870c7d302ca", "2026-09-11T20:56:36.694Z") })
  const before = fakeBuild(root, "cccccccccccccccc")
  fakeBuild(root, "dddddddddddddddd")
  point(root, "current", running)
  point(root, "previous", before)
  writeTrial(root, { build: running, previous: before, attempts: 1 })
  const updates = new LinuxHostUpdates({ root, follows: "mac", appRoot: running, mode: "auto", release: "http://127.0.0.1:9/never", arch: "x64", changed: () => {}, installWhenIdle: async () => {} })
  assert.equal(updates.state().version, "aaaaaaa", "named by its own build, not the stamp its Mac's checkout carried")
  const scheduled: string[] = []
  updates.start((name) => scheduled.push(name))
  assert.deepEqual(scheduled, [], "a machine following its Mac never looks at the release")
  assert.equal(readTrial(root), undefined, "it started, so its trial is over")
  await new Promise((done) => setTimeout(done, 200))
  assert.ok(!existsSync(join(root, "builds", "dddddddddddddddd")), "a build nothing names goes")
  assert.ok(existsSync(before), "the one before stays, to go back to")
  assert.equal((await updates.check()).status, "current")
  const sent = fakeBuild(root, "bbbbbbbbbbbbbbbb")
  point(root, "staged", sent)
  assert.deepEqual(await updates.check(), { status: "ready", available: "bbbbbbb", version: "aaaaaaa" })
})

test("machine setup again lays the Mac's build beside a running host, which moves to it once idle; with none running it starts on it", () => {
  const home = join(folder, "box with $spaces")
  const M = join(home, ".mako-host")
  // Builds already laid out (as an earlier install left them), so the install step only places them.
  const cli = { cli: true }
  const a = fakeBuild(M, "aaaaaaaaaaaaaaaa", cli)
  fakeBuild(M, "bbbbbbbbbbbbbbbb", cli)
  fakeBuild(M, "cccccccccccccccc", cli)
  mkdirSync(join(M, "node", "v24.23.0", "bin"), { recursive: true })
  symlinkSync(process.execPath, join(M, "node", "v24.23.0", "bin", "node"))
  symlinkSync("builds/aaaaaaaaaaaaaaaa", join(M, "current"))
  // No systemd, cron or setsid of the machine's: the test's own, which change nothing.
  const tools = join(folder, "box-tools")
  mkdirSync(tools, { recursive: true })
  const stub = (name: string, script: string) => writeFileSync(join(tools, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  for (const tool of ["systemctl", "loginctl", "crontab"]) stub(tool, "exit 1")
  stub("setsid", `"$@" || echo rejected >>"$HOME/calls"`)
  stub("sleep", `echo "$1" >>"$HOME/delays"`)
  const step = (...args: string[]) => execFileSync("sh", ["-s", "--", ...args], { input: MACHINE_SETUP_SCRIPT, env: { HOME: home, PATH: `${tools}:/usr/bin:/bin` }, encoding: "utf8" }).trim()
  const calls = () => (existsSync(join(home, "calls")) ? readFileSync(join(home, "calls"), "utf8").trim().split("\n") : [])
  const waitFor = (what: string) => {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
      if (calls().includes(what)) return
      execFileSync("sleep", ["0.1"])
    }
    assert.fail(`${what} never came: ${calls().join(", ")}`)
  }

  // A host running a turn: the build is staged, the host asked, and nothing restarted.
  assert.equal(step("install", "bbbbbbbbbbbbbbbb", "24.23.0"), 'MAKO-HAVE {"build":"bbbbbbbbbbbbbbbb","node":"24.23.0"}')
  assert.equal(readFileSync(join(M, "follows"), "utf8"), "mac\n", "it follows the Mac, never the release")
  assert.equal(linked(M, "current"), a, "the running build stays current")
  assert.equal(basename(linked(M, "staged")!), "bbbbbbbbbbbbbbbb")
  assert.ok(!existsSync(join(M, "builds", "cccccccccccccccc")), "a build nothing names goes")
  assert.match(step("probe"), /"build":"aaaaaaaaaaaaaaaa","staged":"bbbbbbbbbbbbbbbb"/, "the Mac reads both, and sends neither again")
  writeFileSync(join(home, "answer"), JSON.stringify({ kind: "installing", version: "bbbbbbb" }))
  assert.equal(step("start"), 'MAKO-STARTED {"service":"process","linger":false,"update":"once-idle"}')
  assert.deepEqual(calls(), [], "the running host was neither stopped nor started again")
  assert.equal(basename(linked(M, "staged")!), "bbbbbbbbbbbbbbbb", "the host moves to it itself, once idle")
  assert.match(readFileSync(join(M, "bin", "mako-host"), "utf8"), /set -- launch/, "the service runs the host through its launcher")

  // A failed request, a failed update or an unconfirmed stop must not replace a running build.
  for (const answer of ["unknown", JSON.stringify({ kind: "failed", why: "busy" })]) {
    writeFileSync(join(home, "answer"), answer)
    assert.throws(() => step("start"), { status: 3 })
    assert.equal(linked(M, "current"), a)
    assert.deepEqual(calls(), [])
  }
  writeFileSync(join(home, "busy"), "")
  writeFileSync(join(home, "answer"), JSON.stringify({ kind: "unsupported", why: "old" }))
  step("start")
  waitFor("rejected")
  assert.equal(linked(M, "current"), a)
  assert.equal(basename(linked(M, "staged")!), "bbbbbbbbbbbbbbbb")
  assert.deepEqual(calls(), ["stop", "rejected"])
  rmSync(join(home, "busy"))
  rmSync(join(home, "calls"))

  // A host from before the launcher: it quits once its turns end, through its own stop, and starts on the new build.
  writeFileSync(join(home, "answer"), JSON.stringify({ kind: "unsupported", why: "Mako there doesn't update itself." }))
  assert.equal(step("start"), 'MAKO-STARTED {"service":"process","linger":false,"update":"once-idle"}')
  waitFor("launch bbbbbbbbbbbbbbbb")
  assert.deepEqual(calls().filter((call) => call !== "stop").at(-1), "launch bbbbbbbbbbbbbbbb")
  assert.ok(calls().indexOf("stop") < calls().indexOf("launch bbbbbbbbbbbbbbbb"), `it waited for the old host to stop: ${calls().join(", ")}`)
  assert.equal(basename(linked(M, "current")!), "bbbbbbbbbbbbbbbb")

  // No host running: the new build is current at once, and started.
  rmSync(join(home, "calls"), { force: true })
  stub("crontab", `if [ "$1" = -l ]; then echo "old # mako-host"; echo "# kept"; else cat >"$HOME/table"; fi`)
  writeFileSync(join(home, "starting"), "")
  fakeBuild(M, "eeeeeeeeeeeeeeee", cli)
  step("install", "eeeeeeeeeeeeeeee", "24.23.0")
  writeFileSync(join(home, "answer"), "none")
  assert.equal(step("start"), 'MAKO-STARTED {"service":"process","linger":true,"update":"restarted"}')
  assert.equal(readFileSync(join(home, "delays"), "utf8"), "0.25\n")
  assert.equal(readFileSync(join(home, "table"), "utf8"), '# kept\n@reboot "$HOME/.mako-host/bin/mako-host" launch --recover >>"$HOME/.mako-host/host.log" 2>&1 # mako-host\n')
  waitFor("launch eeeeeeeeeeeeeeee")
  assert.equal(basename(linked(M, "current")!), "eeeeeeeeeeeeeeee")
  assert.equal(linked(M, "staged"), undefined)
  assert.equal(readlinkSync(join(home, ".local", "bin", "mako-host")), join(M, "bin", "mako-host"))
  assert.deepEqual(calls(), ["launch eeeeeeeeeeeeeeee"])
  assert.doesNotMatch(MACHINE_SETUP_SCRIPT, /host\.pid/)

  stub("systemctl", `echo "$*" >>"$HOME/service"`)
  stub("loginctl", "exit 0")
  assert.equal(step("start"), 'MAKO-STARTED {"service":"systemd","linger":true,"update":"restarted"}')
  const service = readFileSync(join(home, "service"), "utf8")
  assert.match(service, /--user enable mako-host.service\n--user start mako-host.service/)
  assert.doesNotMatch(service, /restart|stop/)
  const unit = readFileSync(join(home, ".config/systemd/user/mako-host.service"), "utf8")
  assert.match(unit, /ExecStart="%h\/\.mako-host\/bin\/mako-host"/)
  for (const text of [unit, readFileSync("runtime/host/mako-host.service", "utf8")]) {
    for (const line of ["KillMode=mixed", "Restart=on-failure", "RestartSec=5", "WantedBy=default.target"]) assert.ok(text.split("\n").includes(line))
  }
})
