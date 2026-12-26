// CI starts this with Node directly, past the .npmrc that loads the guard into what npm starts: it seals itself first.
import "./lib/harness-launch-guard.mjs?seal-only"
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { probeRuntime } from "@mako/host/transport/connection"
import { publishedHostPipe, runtimeIdentity, windowsRuntimeDirectory } from "@mako/host/transport/pipe"
import { runtimeLocation } from "@mako/host/transport/service"
import { helperName, hostProcesses } from "./lib/host-processes.mjs"
import { processStarts, recordProcessStarts, startsFile } from "./lib/process-starts.mjs"

/**
 * A host nobody is using keeps no helper process, on a Mac, on Linux and on Windows: with no window subscribed and no
 * project open, the file watcher's child has nothing to watch (the plugins folder is followed only while a window
 * hears of it), no Git helper runs, and nobody reads what the harnesses' processes do, so the probes' child, which
 * a Mac's half-minute `lsof` for each harness kept alive, has nothing to run. Each is some 25 MB that an idle host
 * held for nothing. What the host starts as it boots goes after its idle wait, and none comes back: the watch after
 * that is longer than the harnesses' half-minute look was. Nor does it start any process at all while it idles, one
 * too brief for a listing to catch included: signed out of Mako, it ran `security` every minute to read a harness's
 * sign-in from the Keychain, with nowhere to send it. Every start is written as it happens by a preload
 * (`process-starts-preload.cjs`), over a watch longer than that minute.
 *
 * The host has Codex and Grok, whose CLIs list their MCP servers: the account's follow, 90 s after a start and every ten
 * minutes, ran both while nothing either reads had changed (2026-12-04), which a runner with neither installed never
 * saw. Outside Windows the host's `PATH` holds a stand-in for each (answering a version and an empty listing) and no
 * install of the person's, and its home is a scratch one where neither declares a server. With `--pinned` it runs
 * Mako's own pinned builds of the two instead (`scripts/lib/pinned-proof.ts`), which every start of them must be.
 */
const windows = process.platform === "win32"
const scratch = await mkdtemp(join(tmpdir(), "mako-idle-helpers-"))
const dataRoot = join(scratch, "data")
const hostCli = resolve("packages/host/dist/mako-host.js")
const env = { ...process.env, MAKO_PROD: "1", MAKO_TELEMETRY: "off", MAKO_DATA_ROOT: dataRoot }
for (const key of ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "VITE_DEV_SERVER_URL", "MAKO_WEB_SOCKET"]) delete env[key]
const starts = startsFile(scratch)
Object.assign(env, recordProcessStarts(starts))
// The person's own sessions, open while this runs, are looked at for as long as they are: a host in their home isn't idle.
// Its local folder, where it publishes its pipe, is that home's, as the launch guard's seal derives it for a launch
// given a home of its own. This process's client reads the pipe's secret from its own local folder, so it looks there too.
if (windows) {
  const local = join(scratch, "AppData", "Local")
  Object.assign(env, { USERPROFILE: scratch, LOCALAPPDATA: local })
  process.env.LOCALAPPDATA = local
}
// Windows draws a pipe for each start and publishes it; elsewhere the socket is named here, in a folder of its own.
if (!windows) Object.assign(env, { HOME: scratch, MAKO_WEB_SOCKET: join(scratch, "run", "h.sock") })
/** The harnesses the host finds, which it must leave alone while idle. */
const HARNESSES = ["codex", "grok"]
const pinned = !windows && process.argv.includes("--pinned") ? await import("./lib/pinned-proof.ts").then(({ pinnedProof }) => pinnedProof(HARNESSES)) : undefined
if (pinned) Object.assign(env, { PATH: process.env.PATH }, pinned.env)
else if (!windows) Object.assign(env, { PATH: await standInPath(join(scratch, "harnesses")) })
for (const key of ["NVM_BIN", "NVM_DIR", "NVM_INC", "CODEX_EXECUTABLE", "CODEX_HOME", "GROK_HOME"]) if (!windows) delete env[key]
const host = spawn(process.execPath, [hostCli], { env, stdio: ["ignore", "ignore", "pipe"], windowsHide: true })
let said = ""
host.stderr.on("data", (data) => { said = (said + data).slice(-4000) })
const socket = () => env.MAKO_WEB_SOCKET ?? (windows ? publishedHostPipe(windowsRuntimeDirectory(runtimeIdentity(dataRoot), env), runtimeIdentity(dataRoot)) : runtimeLocation(dataRoot).socket)

/** How long the idle host is watched: past the minute at which it read each harness's sign-in. */
const IDLE_WATCH_MS = 70_000

/** The host's helper processes running now, each by what it is. */
const helpers = async () => (await hostProcesses(host.pid)).flatMap((row) => helperName(row.command) ?? [])

try {
  for (const deadline = Date.now() + 90_000; ; await delay(200)) {
    assert.ok(Date.now() < deadline, `The host's core loaded within 90 s. The host said: ${said}`)
    assert.equal(host.exitCode, null, `The host exited as it started: ${said}`)
    const probe = await probeRuntime(socket(), { timeoutMs: 2_000 }).catch(() => undefined)
    if (probe?.state === "ready" && probe.info.domains?.find((domain) => domain.name === "core")?.state === "ready") break
  }
  // What the host does once its core is ready may start any of them (a `git` in the folder it was started in, a watch
  // made and let go, the probes its own launches ask): each then goes 30 s after its last work. Its start's own
  // one-off reads come within this too: ten seconds in it reads the version of each tool it would say it has.
  await delay(30_000)
  for (const deadline = Date.now() + 75_000; ; await delay(1_000)) {
    const running = await helpers()
    if (!running.length) break
    assert.ok(Date.now() < deadline, `An idle host with no window keeps no helper process, but ${running.join(" and ")} still ran after 75 s`)
  }
  const idleFrom = Date.now()
  for (const until = idleFrom + IDLE_WATCH_MS; Date.now() < until; await delay(2_000))
    assert.deepEqual(await helpers(), [], "and starts none while it idles")
  const started = await processStarts(starts, idleFrom)
  assert.deepEqual(started, [], `An idle host with no window starts no process, but in ${IDLE_WATCH_MS / 1000} s it started ${started.length}`)
  if (pinned) {
    // What it ran of the two before it idled (a version read) was Mako's copy, so the host had them.
    const ran = (await rawStarts(starts)).filter((start) => HARNESSES.includes(basename(start.file)))
    for (const start of ran) assert.ok(start.file.startsWith(pinned.folder), `The host ran ${start.file}, not Mako's copy in ${pinned.folder}`)
    console.log(`on Mako's pinned ${Object.entries(pinned.builds).map(([name, build]) => `${name} ${build.version}`).join(" and ")}; before it idled it ran ${ran.map((start) => `${basename(start.file)} ${start.args.join(" ")}`).join(", ") || "neither"}`)
  }
  console.log(`idle helpers: a host with no window and no project runs no watcher child and no Git helper, and starts no process in ${IDLE_WATCH_MS / 1000} s, with Codex and Grok there (${process.platform})`)
} finally {
  if (windows) {
    // No signal ends a Windows host gracefully: it is asked to stop, and ended with its tree if that fails.
    const run = promisify(execFile)
    const folder = runtimeLocation(dataRoot).directory
    await run(process.execPath, [hostCli, "stop", "--data-root", dataRoot, "--now", "--timeout", "30"], { env, timeout: 60_000 }).catch(() => undefined)
    if (host.exitCode === null) await run("taskkill", ["/PID", String(host.pid), "/T", "/F"]).catch(() => undefined)
    await Promise.race([once(host, "exit"), delay(10_000)])
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  } else {
    host.kill("SIGTERM")
    await Promise.race([once(host, "exit"), delay(10_000)])
    host.kill("SIGKILL")
  }
  await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => undefined)
  await pinned?.remove()
}

/**
 * A `PATH` with a stand-in `codex` and `grok` and none of the person's installs: a folder holding the two and a link to
 * this Node, then the system's folders. Each answers a version, and an empty `mcp list --json`.
 */
async function standInPath(folder) {
  await mkdir(folder, { recursive: true })
  for (const name of HARNESSES)
    await writeFile(join(folder, name), `#!/bin/sh\ncase "$*" in\n  "mcp list --json") echo "[]" ;;\n  *version*) echo "${name} 0.0.0" ;;\nesac\n`, { mode: 0o755 })
  await symlink(process.execPath, join(folder, "node"))
  return [folder, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":")
}

/** Every start the preload wrote, as it wrote it. */
async function rawStarts(file) {
  return (await readFile(file, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line))
}
