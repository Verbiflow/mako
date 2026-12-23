import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { buildHost } from "./lib/host-build.mjs"
import { CHECKOUT, devHostEnv } from "./lib/dev-host.mjs"
import { removeScratch } from "./lib/scratch-processes.mjs"

/*
 * No test, proof or packaging run leaves anything in the person's `~/.mako`. A scratch person's home holds a
 * `~/.mako` as their `dev` host left it: its Thread store, its session ledger with its own row, and whatever its shared
 * catalog reader wrote before it retired (the reader outlives the host, so the snapshot waits for it). Then three hosts start
 * on profile roots in that home's application-data folder, as a launcher starts them, answer a window and stop:
 *
 * - a fixture desk's, which reads the person's `~/.mako` read-only to show their real Threads;
 * - a `--sandbox` desk's;
 * - a proof's named profile.
 *
 * After each, the person's `~/.mako` is byte for byte what it was, and the sandbox and the proof each kept a ledger of
 * their own. The person's session ledger once held 652 rows, all but a few from such hosts and tests, and every host's
 * start walked their dead roots.
 */

await buildHost(CHECKOUT)
const { appDataFor } = await import("@mako/host/base/host-environment")
const { runtimeLocation } = await import("@mako/host/transport/service")
const { probeRuntime, invokeRuntime } = await import("@mako/host/transport/connection")
const { HOST_NODE_OPTIONS } = await import("@mako/host/base/process-warnings")
const { holdHostLease } = await import("@mako/host/base/host-idle")
const { logsRoot } = await import("@mako/host/base/host-log")

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mako-person-stores-")))
const person = join(scratch, "person")
const theirs = join(person, ".mako")
// Windows and Linux name the application-data folder by variable; the hosts get the same ones (`devHostEnv`).
const appData = appDataFor(process.platform, person, { APPDATA: join(person, "AppData", "Roaming"), XDG_CONFIG_HOME: join(person, ".config") })
mkdirSync(appData, { recursive: true })
const program = join(CHECKOUT, "packages", "host", "dist", "mako-host.js")
const running = new Set()

/** Starts a host on the profile root `name` in the person's application data, asks what a window asks first, stops it. */
async function hostOn(name, profile, extra = {}) {
  const data = join(appData, name)
  // The scratch home stands for the person's own (`personsHome`): there, only the Mako they keep shares `~/.mako`.
  const env = devHostEnv({ data, home: person }, { name: profile, extra: { MAKO_PROFILE: profile, MAKO_PERSON_HOME: person, ...extra } })
  const { socket, directory } = runtimeLocation(data)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const releaseLease = await holdHostLease(directory)
  const log = join(scratch, `${name}.log`)
  const output = openSync(log, "a")
  const child = spawn(process.execPath, [...HOST_NODE_OPTIONS, program], { cwd: CHECKOUT, env: { ...env, MAKO_WEB_SOCKET: socket }, stdio: ["ignore", output, output] })
  closeSync(output)
  running.add(child)
  const exited = new Promise((done) => child.once("exit", done))
  try {
    let ready
    for (const deadline = Date.now() + 60_000; !ready && Date.now() < deadline && child.exitCode === null; await delay(50))
      ready = (await probeRuntime(runtimeLocation(data).socket, { timeoutMs: 2_000 }).catch(() => undefined))?.state === "ready"
    assert.ok(ready, `the ${profile} host answers:\n${readFileSync(log, "utf8").slice(-2000)}`)
    const window = randomUUID()
    await invokeRuntime(runtimeLocation(data).socket, window, "mako:boot", [])
    await invokeRuntime(runtimeLocation(data).socket, window, "mako:threads", [])
    return { data, socket: runtimeLocation(data).socket, readers: () => readersStartedBy(data) }
  } finally {
    child.kill("SIGTERM")
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000)
    await exited
    clearTimeout(timer)
    running.delete(child)
    await releaseLease()
  }
}

/**
 * Every entry under `folder`, by its path: a file with a digest of its bytes, a link with its target, anything else by
 * its kind. The socket the dev host's shared catalog reader listens on (`catalogs/<key>/reader.sock`) can't be read,
 * but one added or removed still counts as a change.
 */
function contents(folder) {
  const found = new Map()
  const walk = (path, relative) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const inner = join(path, entry.name)
      const named = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        found.set(`${named}/`, "folder")
        walk(inner, named)
      } else if (entry.isFile()) found.set(named, createHash("sha256").update(readFileSync(inner)).digest("hex"))
      else found.set(named, entry.isSymbolicLink() ? `link to ${readlinkSync(inner)}` : entry.isSocket() ? "socket" : "other")
    }
  }
  walk(folder, "")
  return found
}

/**
 * The pid of each shared catalog reader the host on `data` started, from its log. A reader runs detached
 * (`connectOnDemandCatalog`): it outlives the host that started it, and on its own schedule claims
 * `catalogs/<key>/` and writes `logs/syncd.log` in the person's `~/.mako`, then retires 10 s after its last client
 * leaves. A dev host stopped a moment after it starts one leaves those writes still to come.
 */
const readersStartedBy = (data) =>
  [...readFileSync(join(logsRoot(data), "host.log"), "utf8").matchAll(/\bshared catalog reader started pid=(\d+)/g)].map((match) => Number(match[1]))

/** Whether `pid` can still write: a zombie no init reaped (a container's) can't. */
const alive = (pid) => {
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (error?.code === "ESRCH" || error?.code === "EPERM") return false
    throw error
  }
  if (process.platform !== "linux") return true
  let stat
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8")
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ESRCH") return false
    throw error
  }
  // `<pid> (<command>) <state> …`: the command may hold spaces and parentheses, the state follows the last `)`.
  return stat[stat.lastIndexOf(")") + 2] !== "Z"
}

/** Waits for each of `pids` to end, so what they write lands before a snapshot rather than inside a host's run. */
async function ended(pids, who) {
  for (const deadline = Date.now() + 30_000; ; await delay(100)) {
    const left = pids.filter(alive)
    if (!left.length) return
    assert.ok(Date.now() < deadline, `${who}'s shared catalog reader (pid ${left.join(", ")}) still runs 30 s after its last client left`)
  }
}

const ledgerSockets = (path) => {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare("SELECT socket FROM runtime_hosts").all().map((row) => String(row.socket))
  } finally {
    db.close()
  }
}

try {
  // The person's own development host shares their `~/.mako`, and leaves it as a host the person keeps does.
  const dev = await hostOn("mako-dev", "dev")
  assert.ok(existsSync(join(theirs, "session-memory.sqlite")), "the dev host keeps the person's ledger")
  assert.deepEqual(ledgerSockets(join(theirs, "session-memory.sqlite")), [dev.socket], "and its row is the only one")
  // The dev host's reader is the person's, and writes in their `~/.mako` until it retires: the snapshot comes after.
  await ended(dev.readers(), "the dev host")
  const before = contents(theirs)

  const unchanged = (who) => {
    const after = contents(theirs)
    for (const [path, digest] of after) assert.equal(before.get(path), digest, `${who} changed or added ${path} in the person's ~/.mako`)
    for (const path of before.keys()) assert.ok(after.has(path), `${who} removed ${path} from the person's ~/.mako`)
  }

  const fixture = await hostOn("mako-fixture-test", "fixture-test", { MAKO_FIXTURE_DESK: "1" })
  // A fixture desk joins a reader already serving but never starts one: one would claim the person's `catalogs/`.
  assert.deepEqual(fixture.readers(), [], "a fixture desk starts no shared catalog reader")
  unchanged("a fixture desk")

  for (const [name, profile] of [["mako-sandbox-test", "sandbox-test"], ["mako-review-proof", "review-proof"]]) {
    const host = await hostOn(name, profile)
    assert.deepEqual(host.readers(), [], `the ${profile} host starts no shared catalog reader of the person's`)
    unchanged(`the ${profile} host`)
    assert.deepEqual(ledgerSockets(join(host.data, "session-memory.sqlite")), [host.socket], `the ${profile} host keeps a ledger of its own`)
  }
  console.log("A fixture desk, a sandbox desk and a proof's profile left the person's ~/.mako byte for byte as it was")
} finally {
  for (const child of running) child.kill("SIGKILL")
  await removeScratch(scratch)
}
