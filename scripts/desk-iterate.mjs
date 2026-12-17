import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { stopDevHost } from "../electron/dev-host-replacement.mjs"
import { inspectBuild, previewEnvironment, rebuild } from "./lib/desk-iteration.mjs"
import { removeScratch } from "./lib/scratch-processes.mjs"

const root = resolve(import.meta.dirname, "..")
const args = process.argv.slice(2)
const shared = args[0] === "--shared"
if (shared) args.shift()
const target = shared && args[0] && !args[0].startsWith("-") ? resolve(args.shift()) : undefined
if (process.platform !== "darwin" || (args.length && (args.length !== 2 || args[0] !== "--automation")))
  throw new Error("On macOS run node scripts/desk-iterate.mjs [--shared [DATA_ROOT]] [--automation PORT]")
const folder = await realpath(await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "desk-")))
let child
let stopping = false
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => {
  stopping = true
  child?.kill("SIGTERM")
})

async function run(command, args, env) {
  // Let an in-flight build finish. Killing just npm could leave a compiler writing behind the next launch.
  const processChild = spawn(command, args, { cwd: root, env, stdio: "inherit", detached: true })
  if (command !== "npm") child = processChild
  const [code, signal] = await once(processChild, "exit")
  child = undefined
  if (signal && !stopping) throw new Error(`${command} ended on ${signal}`)
  return code
}

// The ordinary launcher leaves a detached host alive. Let this private one
// finish before modifying any files it could still import, even on Ctrl+C.
async function closePreview(dataRoot) {
  const { runtimeLocation } = await import("@mako/host/transport/service")
  const { invokeRuntime, settleRuntime } = await import("@mako/host/transport/connection")
  const { socket } = runtimeLocation(dataRoot)
  const probe = () => settleRuntime(socket)
  const current = await probe()
  if (current.state === "absent") return
  if (current.state !== "ready") throw new Error("Preview host is still closing")
  const other = await stopDevHost({
    original: current.info, probe, sleep: delay,
    command: command => invokeRuntime(socket, crypto.randomUUID(), "mako:lifecycle-command", [command]),
    readState: () => invokeRuntime(socket, crypto.randomUUID(), "mako:lifecycle-state", []),
    report: console.log,
  })
  if (other) throw new Error("Another host took over the preview")
}

try {
  const env = previewEnvironment(folder, process.env.PORT || "5173", args[1])
  await mkdir(env.HOME)
  while (!stopping) {
    const start = performance.now()
    const inputs = inspectBuild(root, true)
    if (await run("npm", ["run", "build:electron"], process.env) !== 0) {
      if (stopping) break
      throw new Error("Desktop build failed")
    }
    if (stopping) break
    if (inputs !== inspectBuild(root)) {
      console.log("Host sources changed during the build. Building the new revision.")
      continue
    }
    const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim()
    console.log(`[desk] HEAD ${revision} · inputs ${inputs} · build ${Math.round(performance.now() - start)} ms`)
    if (shared) {
      const { appDataFolder, runtimeDataRoot } = await import("@mako/host/transport/service")
      const installed = runtimeDataRoot(appDataFolder(), {})
      env.MAKO_PREVIEW_HOST = target ?? installed
      if (env.MAKO_AUTOMATION && env.MAKO_PREVIEW_HOST === installed)
        throw new Error("Only enable automation with disposable test data.")
    }
    let code
    try {
      code = await run(process.execPath, ["electron/start.mjs", "--hot", "--iterate", ...(shared ? ["--shared"] : [])], { ...env, MAKO_PREVIEW_INPUTS: inputs })
    } finally {
      if (!shared) await closePreview(env.MAKO_DATA_ROOT)
    }
    if (code === rebuild) continue
    if (!stopping) process.exitCode = code
    break
  }
} finally {
  await removeScratch(folder)
}
