import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, sep } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { withoutAccounts } from "./account-variables.mjs"
import { realModelsAllowed } from "./real-models.mjs"
import { removeScratch } from "./scratch-processes.mjs"

/**
 * A throwaway Mako host: one that runs beside the person's own, and any number of others, sharing nothing with them.
 *
 * Each lives in a root of its own (`devHostRoot`), outside the platform's application-data folder, which makes it an
 * isolated host (`HostEnvironment.isolated`): its user root is its data root, so it keeps its Thread store, secrets,
 * accounts, attribution and catalog there and starts no shared catalog reader and no login sync. Its socket (or
 * Windows pipe) and its locks are named after that data root. Its `HOME` is a scratch home in the same root, so the
 * harnesses it starts read and write no session, setting or sign-in of the person's, a Mac's login keychain isn't
 * reachable from it (`keychainReachable`), and its secrets are sealed with a key file in its root instead
 * (`MAKO_SECRET_KEY_FILE`). It inherits no launch variable of the host a Fin runs under (`MAKO_*`), no harness
 * credential or endpoint (`withoutAccounts`), and no cloud: it is signed in nowhere, so it has no device identity and
 * no device links. It is sealed (`MAKO_SEALED=1`, whatever `extra` says): it starts a harness only on a stand-in model
 * on this computer, so a Thread an agent starts in it to try a change sends nothing to a hosted model, OpenCode Zen's
 * free models included. Only the person's own `MAKO_REAL_MODELS=1` leaves it unsealed.
 *
 * Its compiled modules are cached in one folder every throwaway host of this checkout shares
 * (`MAKO_COMPILE_CACHE_DIR`), so only the first start compiles them: a start took 9 to 13 s to answer its first
 * window with each root's own cold cache, and 1 to 2 s with a warm one.
 *
 * It ends with whoever started it: `stop` removes its root unless it was made `keep`. A launcher that is killed
 * leaves the host its lease no longer holds; a profile host stops itself 15 s after nothing holds it
 * (`host-idle.ts`), and the next start of the same name removes the root.
 */

/**
 * What a throwaway host must not inherit beside every account variable (`withoutAccounts`): a host's launch variables,
 * the person's folders, bus and agents.
 */
const NOT_INHERITED = /^(MAKO_|XDG_|npm_|NODE_OPTIONS$|NODE_COMPILE_CACHE$|ELECTRON_|VITE_|SSH_AUTH_SOCK$|DBUS_SESSION_BUS_ADDRESS$|GIT_ASKPASS$|SSH_ASKPASS$)/i

/** This checkout's root. */
export const CHECKOUT = resolve(import.meta.dirname, "..", "..")

/** Where throwaway hosts live: the Thread's scratch folder inside Mako, else the system's temporary folder. Never the checkout. */
export function devHostsFolder(env = process.env) {
  return join(env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "mako-dev-hosts")
}

/** A host's name: what tells it from the others in the folder. */
export function devHostName(name) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$/.test(name)) throw new Error(`A dev host's name is letters, digits, dots, dashes and underscores, up to 40: ${name}`)
  return name
}

/** A host's root and what's in it. */
export function devHostRoot(name, env = process.env) {
  const root = join(devHostsFolder(env), devHostName(name))
  return { root, data: join(root, "data"), home: join(root, "home"), record: join(root, "dev-host.json"), output: join(root, "host-output.log") }
}

/** The compile cache every throwaway host of this checkout shares. */
function compileCache(env) {
  const checkout = createHash("sha256").update(CHECKOUT).digest("hex").slice(0, 8)
  return join(devHostsFolder(env), ".cache", `compile-${checkout}`)
}

/** The environment a throwaway host runs with: the launcher's, less what would tie it to the person's. */
export function devHostEnv(paths, { name, env = process.env, extra = {} } = {}) {
  const kept = Object.fromEntries(Object.entries(withoutAccounts(env)).filter(([key]) => !NOT_INHERITED.test(key)))
  const home = paths.home
  return {
    ...kept,
    HOME: home,
    // Windows reads the home and application data from these; Linux's XDG folders go in the scratch home too.
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_CACHE_HOME: join(home, ".cache"),
    MAKO_PROFILE: `throwaway-${name}`,
    MAKO_DATA_ROOT: paths.data,
    MAKO_SECRET_KEY_FILE: join(paths.data, "secrets", "host-key"),
    MAKO_COMPILE_CACHE_DIR: compileCache(env),
    MAKO_TELEMETRY: "off",
    ...extra,
    ...!realModelsAllowed(env) && { MAKO_SEALED: "1" },
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

/**
 * Takes the root `name` for this launcher: refuses while another live launcher holds it, and clears what a dead
 * one left (its host, should it still run, and its files).
 */
async function claimRoot(paths, { probeRuntime, runtimeLocation }) {
  if (existsSync(paths.record)) {
    const left = JSON.parse(readFileSync(paths.record, "utf8"))
    if (left.launcher !== process.pid && alive(left.launcher))
      throw new Error(`The dev host in ${paths.root} is already running (launcher ${left.launcher}). Stop it, or give this one another --name.`)
    const probe = await probeRuntime(runtimeLocation(paths.data).socket, { timeoutMs: 2_000 }).catch(() => undefined)
    if (probe?.state === "ready") {
      process.kill(probe.info.pid, "SIGTERM")
      for (const deadline = Date.now() + 15_000; alive(probe.info.pid) && Date.now() < deadline; ) await delay(100)
    }
  }
  if (existsSync(paths.root)) await removeScratch(paths.root)
  mkdirSync(paths.data, { recursive: true })
  mkdirSync(paths.home, { recursive: true })
  for (const folder of [["AppData", "Roaming"], [".config"], [".local", "share"], [".local", "state"], [".cache"]]) mkdirSync(join(paths.home, ...folder), { recursive: true })
}

/**
 * Starts a throwaway host named `name` from this checkout's build, which `buildHost` brings up to date first:
 * `program`, the host's entry, is its bundle (`hostBundler`) or the package's own `mako-host.js`. `keep` leaves its
 * root when it stops; `prepare(paths)` fills the root before the host first starts.
 */
export async function startDevHost({ name = "host", keep = false, env = process.env, extra = {}, prepare, program = join(CHECKOUT, "packages", "host", "dist", "mako-host.js") } = {}) {
  const paths = devHostRoot(name, env)
  if ((paths.root + sep).startsWith(CHECKOUT + sep)) throw new Error(`A dev host never lives in the checkout: ${paths.root}`)
  // The host's own modules, imported once they're built.
  const { probeRuntime, invokeRuntime } = await import("@mako/host/transport/connection")
  const { runtimeLocation } = await import("@mako/host/transport/service")
  const { HOST_NODE_OPTIONS } = await import("@mako/host/base/process-warnings")
  const { holdHostLease } = await import("@mako/host/base/host-idle")
  await claimRoot(paths, { probeRuntime, runtimeLocation })
  await prepare?.(paths)
  const hostEnv = devHostEnv(paths, { name, env, extra })
  mkdirSync(hostEnv.MAKO_COMPILE_CACHE_DIR, { recursive: true })
  const location = () => runtimeLocation(paths.data)
  const { directory } = location()
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  // Held from before the host starts until the launcher stops: a profile host with no client stops itself.
  const releaseLease = await holdHostLease(directory)
  const client = randomUUID()
  let child
  let exited

  async function start() {
    const began = performance.now()
    const output = openSync(paths.output, "a")
    const { socket } = location()
    child = spawn(process.execPath, [...HOST_NODE_OPTIONS, program], { cwd: CHECKOUT, env: { ...hostEnv, MAKO_WEB_SOCKET: socket }, stdio: ["ignore", output, output] })
    closeSync(output)
    const current = child
    exited = new Promise((done) => current.once("exit", (code, signal) => done({ code, signal })))
    let gone
    void exited.then((exit) => { gone = exit })
    let probe
    for (const deadline = Date.now() + 60_000; Date.now() < deadline && !gone; await delay(25)) {
      probe = await probeRuntime(location().socket, { timeoutMs: 2_000 }).catch(() => undefined)
      if (probe?.state === "ready") break
    }
    if (probe?.state !== "ready") {
      current.kill("SIGKILL")
      const tail = readFileSync(paths.output, "utf8").trimEnd().split("\n").slice(-30).join("\n")
      throw new Error(`The dev host ${gone ? `exited (${gone.signal ?? gone.code})` : "didn't answer within 60 s"}. ${join(paths.data, "logs", "host.log")} and ${paths.output} say why:\n${tail}`)
    }
    const healthMs = performance.now() - began
    // What a window asks first: the host is usable once it answers this.
    await invokeRuntime(location().socket, client, "mako:boot", [])
    const record = { name, launcher: process.pid, host: current.pid, socket: location().socket, data: paths.data, home: paths.home, checkout: CHECKOUT }
    writeFileSync(paths.record, `${JSON.stringify(record, null, 2)}\n`)
    return { pid: current.pid, info: probe.info, healthMs: Math.round(healthMs), readyMs: Math.round(performance.now() - began) }
  }

  async function halt() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const current = child
    current.kill("SIGTERM")
    const timer = setTimeout(() => current.kill("SIGKILL"), 15_000)
    await exited
    clearTimeout(timer)
  }

  const first = await start()
  let stopped = false
  return {
    paths,
    get pid() { return child.pid },
    get socket() { return location().socket },
    started: first,
    /** Calls the host as a window would. */
    call: (channel, ...args) => invokeRuntime(location().socket, client, channel, args),
    /** Stops the host and starts it again from what's built now, on the same data. */
    async restart() {
      await halt()
      return start()
    },
    halt,
    /** Stops the host, and removes its root unless it was made `keep`. */
    async stop() {
      if (stopped) return
      stopped = true
      await halt()
      await releaseLease()
      if (!keep) await removeScratch(paths.root)
    },
  }
}
