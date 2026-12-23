import { spawn } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join, relative, resolve } from "node:path"
import { createServer } from "vite"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { appDataFolder, ensureRuntime, fixtureProfile, noteFixtureCheckout, runtimeDataRoot } from "@mako/host/transport/service"
import { invokeRuntime, settleRuntime } from "@mako/host/transport/connection"
import { hostChannels } from "@mako/host/contracts/host-call-inputs"
import { socketCalls } from "@mako/host/contracts/client-calls"
import { fixtureDeskRefusal } from "@mako/host/contracts/fixture-desk-policy"
import { holdHostLease } from "@mako/host/base/host-idle"
import { DEV_HOST_BUILD_ENV, devHostBuild } from "@mako/host/base/dev-host-build"
import { webHostProxy } from "./web-dev-proxy.mjs"
import { DeskClients } from "@mako/host/base/desk-clients"
import { manualDevUpdates } from "./dev-updates.mjs"
import { buildPreload } from "../scripts/build-preload.mjs"
import { createHash } from "node:crypto"
import { publishDevRendererRegistration } from "@mako/host/control/dev-renderer-registration"
import { checkPreview, hostInput, inspectBuild, rebuild, verifyPreviewBuild } from "../scripts/lib/desk-iteration.mjs"
import { replaceDevHost } from "./dev-host-replacement.mjs"

// ORCA: Electron-based hosts leak this. If it stays set, Electron boots as Node
// and `require("electron")` is the npm stub instead of the real API.
delete process.env.ELECTRON_RUN_AS_NODE

const require = createRequire(import.meta.url)
const electronPath = require("electron")
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const web = process.argv.includes("--web")
const iterate = process.argv.includes("--iterate")
const hot = process.argv.includes("--hot")
// Development gets its own host by default. Sharing the installed app's host
// means every "Restart Mako" here drops the calls of the desk you actually use,
// and every install there closes this one. `--shared` opts back in on purpose.
const shared = process.argv.includes("--shared")
// A fixture desk is a web page on a profile of its own whose host refuses every
// write, provider call and process, for agents to look at the interface with.
const fixture = process.argv.includes("--fixture")
const preview = iterate && shared
if (fixture && shared) throw new Error("A fixture desk never uses the installed app's host; drop --shared.")
// A terminal inside a Mako host inherits the host's launch variables. If they
// leak into this launcher, `npm run dev` attaches to that host instead of the
// `dev` profile.
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.MAKO_FIXTURE_DESK
if (!preview) delete env.MAKO_PREVIEW_HOST
if (!shared && env.MAKO_WEB_SOCKET) {
  for (const key of ["MAKO_DATA_ROOT", "MAKO_WEB_SOCKET", "MAKO_HOST_EXECUTABLE", "MAKO_CLIENT_ID", "VITE_DEV_SERVER_URL"])
    delete env[key]
}
const checkout = createHash("sha256").update(root).digest("hex").slice(0, 8)
if (fixture) {
  if (env.MAKO_PROFILE && !env.MAKO_PROFILE.startsWith("fixture-"))
    throw new Error("A fixture desk runs on a fixture- profile; unset MAKO_PROFILE or name one that starts with fixture-.")
  delete env.MAKO_DATA_ROOT
}
const profile = fixture ? fixtureProfile(root, env) : env.MAKO_PROFILE || (process.argv.includes("--sandbox") ? `sandbox-${checkout}` : shared ? undefined : "dev")
const dataRoot = runtimeDataRoot(appDataFolder(), { ...env, MAKO_PROFILE: profile })
if (iterate) {
  if (fixture || web || !hot || shared !== Boolean(env.MAKO_PREVIEW_HOST)) throw new Error("Use scripts/desk-iterate.mjs for a desktop preview")
  checkPreview(env, profile, dataRoot)
}
// The host survives the launcher. Method names alone cannot detect a changed
// implementation, so compare executable content before serving the renderer.
// A host this launcher starts is handed the build it hashed, so it needn't read
// the whole build again before it answers.
const expectedBuild = shared ? undefined : devHostBuild(root)
const runtimeEnv = { ...env, MAKO_PROFILE: profile, ...(expectedBuild && { [DEV_HOST_BUILD_ENV]: expectedBuild }) }
if (fixture) runtimeEnv.MAKO_FIXTURE_DESK = "1"
const startRuntime = () => ensureRuntime({ dataRoot, executable: electronPath, args: [root], cwd: root, env: runtimeEnv })
let runtime = preview
  ? await import("../dist-electron/preview-host.js").then(({ previewHost }) => previewHost(env.MAKO_PREVIEW_HOST))
  : await startRuntime()
const socket = runtime.socket
const missingOn = (info) =>
  socketCalls(hostChannels).filter((method) => !info.methods.includes(method))
const needsRestart = (info) => missingOn(info).length > 0 ||
  (expectedBuild !== undefined && info.devBuild !== expectedBuild) ||
  (fixture && info.fixture !== true)
if (iterate) {
  const expected = preview && runtime.info.devBuild ? devHostBuild(root) : expectedBuild
  verifyPreviewBuild(runtime.info, require("../package.json").version, expected, missingOn(runtime.info))
} else if (needsRestart(runtime.info)) {
  if (!shared) {
    console.warn(`[mako-client] Replacing host ${runtime.info.pid} with the build from ${root}. Running work is allowed to finish.`)
    const replacement = await replaceDevHost({
      original: runtime.info,
      probe: () => settleRuntime(socket),
      command: (command) => invokeRuntime(socket, crypto.randomUUID(), "mako:lifecycle-command", [command]),
      readState: () => invokeRuntime(socket, crypto.randomUUID(), "mako:lifecycle-state", []),
      report: (message) => console.warn(`[mako-client] ${message}`),
      start: startRuntime,
      compatible: (info) => !needsRestart(info),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    })
    runtime = { ...runtime, ...replacement }
  } else {
    console.warn(`[mako-client] Host pid ${runtime.info.pid} has an older build. Restarting through Mako's lifecycle; running work is allowed to finish.`)
    await invokeRuntime(socket, crypto.randomUUID(), "mako:relaunch", [])
    const deadline = Date.now() + 60_000
    for (;;) {
      const probe = await settleRuntime(socket).catch(() => null)
      if (probe?.state === "ready" && !needsRestart(probe.info)) {
        runtime = { ...runtime, info: probe.info }
        break
      }
      if (Date.now() >= deadline) {
        throw new Error("The previous host has not finished restarting. No new web client was started against the old build. Let its running work finish, then run this command again.")
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}
if (fixture && runtime.info.fixture !== true)
  throw new Error(`Host ${runtime.info.pid} is not a fixture desk host; no page was served.`)
if (fixture) await noteFixtureCheckout(dataRoot, root)
// A profile host stops itself once nothing has used it for a while. This
// launcher is a user, even between page loads, so it holds a lease keyed by
// its own pid; a crashed launcher's lease expires with it.
const releaseLease = profile && !preview ? await holdHostLease(runtime.directory) : null
const cacheDirectory = iterate ? join(env.HOME, "vite") : await mkdtemp(join(tmpdir(), "mako-vite-"))
const server = await createServer({
  cacheDir: cacheDirectory,
  ...(iterate && { envFile: false }),
  define: { "import.meta.env.MAKO_MANUAL_RELOAD": JSON.stringify(!hot), "import.meta.env.MAKO_SHARED_RUNTIME": "true", "import.meta.env.MAKO_CLIENT_PROFILE": JSON.stringify(profile ?? ""), "import.meta.env.MAKO_SOURCE_ROOT": JSON.stringify(root) },
  plugins: preview ? [] : [webHostProxy(socket, { ...fixture && { refuse: fixtureDeskRefusal }, clients: new DeskClients() }), ...(!hot ? [manualDevUpdates()] : [])],
  root,
  server: {
    host: "127.0.0.1",
    // A launcher given PORT answers there or not at all; without one, Vite moves past a taken 5173.
    port: Number(env.PORT) || 5173,
    strictPort: Boolean(Number(env.PORT)),
  },
})
await server.listen()
server.printUrls()
const url = server.resolvedUrls?.local[0]
if (!url) {
  await server.close()
  if (!iterate) await rm(cacheDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  throw new Error("Vite did not expose a local development URL")
}
const removeDevRendererRegistration = preview ? null : publishDevRendererRegistration(
  runtime.directory,
  {
    profile: profile ?? "default",
    sourceRoot: root,
    url,
  }
)

// The renderer hot-reloads through Vite; the host cannot. Keeping the host
// build watcher includes the shared Node packages, so their edits are on disk when the
// window says "rebuilt", and Restart Mako loads it without leaving the desk.
// Iteration instead waits for the private host to exit before writing any output.
const compiler = iterate ? null : spawn(
  process.execPath,
  [
    join(root, "node_modules", "typescript", "bin", "tsc"),
    "-b",
    "tsconfig.electron.json",
    "--watch",
    "--preserveWatchOutput",
  ],
  { stdio: "inherit", cwd: root }
)
// The preload is one bundled script (renderers are sandboxed); rebuild it too.
const stopPreloadBuild = iterate ? null : await buildPreload({ watch: true })

const desktopEnvironment = {
  ...env,
  ...(preview && { MAKO_PREVIEW_INSTANCE: runtime.info.instanceId }),
  VITE_DEV_SERVER_URL: url,
  MAKO_PROFILE: profile,
  MAKO_DATA_ROOT: dataRoot,
}
console.log(`[mako-client] ${preview ? "Shared preview" : fixture ? `Fixture desk ${profile}; writes, provider calls and processes are refused` : profile ? `Profile ${profile}` : "Installed app's shared host"} · host ${runtime.info.pid} · ${hot ? "automatic hot updates" : "manual reload"} · ${url}`)
let child
let stopping = false

function launch() {
  child = spawn(electronPath, ["."], {
    stdio: "inherit",
    cwd: root,
    env: desktopEnvironment,
  })
  if (iterate) console.log(`[desk] Electron ${child.pid} · host ${runtime.info.pid} · build ${runtime.info.devBuild ?? runtime.info.version}`)
  child.on("exit", (code, signal) => {
    void stop(signal ? 1 : (code ?? 0))
  })
}

async function stop(code, signal) {
  if (stopping) return
  stopping = true
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill(signal ?? "SIGTERM")
  }
  if (compiler && compiler.exitCode === null && compiler.signalCode === null) {
    compiler.kill("SIGTERM")
  }
  await stopPreloadBuild?.()
  await server.close()
  removeDevRendererRegistration?.()
  await releaseLease?.()
  if (!iterate) await rm(cacheDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  process.exitCode = code
}

if (iterate) {
  server.watcher.on("all", (event, file) => {
    const path = relative(root, file)
    if (!stopping && hostInput(path)) {
      if (preview) {
        console.warn(`[desk] ${path} needs a separate build. Run without --shared to test host changes.`)
        void stop(1)
        return
      }
      console.log(`[desk] ${event} ${path} · rebuilding preview`)
      void stop(rebuild)
    }
  })
  // Close the gap between the compiler's last read and Vite starting its watcher.
  if (inspectBuild(root) !== env.MAKO_PREVIEW_INPUTS) {
    console.warn("[desk] Host inputs changed before the preview opened.")
    await stop(preview ? 1 : rebuild)
  }
}
if (!stopping && !web && !fixture) launch()
process.once("SIGINT", () => void stop(130, "SIGINT"))
process.once("SIGTERM", () => void stop(143, "SIGTERM"))
