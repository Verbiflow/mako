import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { build } from "esbuild"
import { acquireHostLock } from "@mako/host/base/host-lock"
import { invokeRuntime } from "@mako/host/transport/connection"
import { ensureRuntime } from "@mako/host/transport/service"
import { endHost } from "./lib/host-end.mjs"
import { KEPT, testScratch } from "./lib/test-scratch.mjs"

/**
 * The real host, as `ensureRuntime` runs it under Electron's Helper in Node
 * mode, opening a saved key the desktop's keychain guards. A test app of its
 * own name plays the desktop, in a scratch home with a keychain of its own: it
 * makes its own wrapping key there and wraps the data key, so the person's
 * keychain is never read or changed, and the scratch keychain goes at the end.
 * The host runs with a throwaway HOME, so it can't reach the keychain itself:
 * the saved model connection reads as unavailable until the test app hands the
 * data key over the host's private socket, and then the host opens it. The key
 * is random and never printed; the host's answer must not carry it either.
 */
if (process.platform !== "darwin") {
  console.log("Node-mode host secrets: macOS only, skipped")
  process.exit(0)
}
const NAME = "mako-secrets-proof-host"
const run = promisify(execFile)
const root = testScratch("mako-node-host-secrets-")
const app = join(root, "app")
const dataRoot = join(root, "data")
const home = join(root, "home")
const deskHome = join(root, "desk-home")
const deskKeychain = join(deskHome, "Library", "Keychains", "scratch.keychain-db")
const deskSecurity = (...args) => run("security", args, { env: { ...withoutAccounts(process.env), HOME: deskHome } })
const electron = resolve("node_modules/.bin/electron")
const apiKey = `sk-proof-${randomBytes(24).toString("base64url")}`
const connection = { provider: "openai", model: "proof-model", contextTokens: 128_000 }

function step(name, env) {
  const base = { ...process.env }
  delete base.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, [app], {
    env: { ...base, HOME: deskHome, PROOF_ROOT: dataRoot, PROOF_APP: NAME, PROOF_STEP: name, ...env },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let out = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  return new Promise((done) => child.once("exit", done)).then((code) => {
    const line = out.split("\n").find((entry) => entry.startsWith("PROOF "))
    assert.ok(line, `${name} reported (exit ${code})`)
    return JSON.parse(line.slice("PROOF ".length))
  })
}

let host
try {
  await mkdir(app)
  await mkdir(home)
  // The desktop's keychain: the scratch home's own, unlocked, and the only one it searches.
  await mkdir(join(deskHome, "Library", "Preferences"), { recursive: true })
  await mkdir(join(deskHome, "Library", "Keychains"), { recursive: true, mode: 0o700 })
  await deskSecurity("create-keychain", "-p", "", deskKeychain)
  await deskSecurity("set-keychain-settings", deskKeychain)
  await deskSecurity("list-keychains", "-d", "user", "-s", deskKeychain)
  await deskSecurity("default-keychain", "-d", "user", "-s", deskKeychain)
  await writeFile(join(app, "package.json"), JSON.stringify({ name: NAME, version: "0.0.1", type: "module", main: "check.mjs" }))
  await symlink(resolve("node_modules"), join(app, "node_modules"))
  await build({ entryPoints: ["scripts/secrets-keychain-check.ts"], bundle: true, platform: "node", format: "esm", packages: "external", outfile: join(app, "check.mjs"), logLevel: "warning" })

  const wrote = await step("fresh", { PROOF_SAVED_KEY: "utility/openai", PROOF_VALUE: JSON.stringify({ ...connection, apiKey }) })
  assert.deepEqual([wrote.runtime, wrote.wrote, wrote.format], ["electron", true, 2], "the desktop keeps a model connection under a data key its own wrapping key wraps")

  const started = Date.now()
  host = await ensureRuntime({
    dataRoot,
    executable: resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
    args: [resolve(".")],
    cwd: resolve("."),
    env: { ...withoutAccounts(process.env), HOME: home },
  })
  const client = crypto.randomUUID()
  const settings = () => invokeRuntime(host.socket, client, "mako:utility-model-settings", [])
  console.log(`Node-mode host ready in ${Date.now() - started} ms`)

  const locked = await settings()
  assert.deepEqual(locked.connections, [], "before the handover the host can't open the connection")
  assert.deepEqual(locked.issues.map((issue) => issue.provider), ["openai"], "and says it's unavailable rather than absent")

  const hand = await step("hand", { PROOF_SOCKET: host.socket })
  assert.deepEqual([hand.runtime, hand.handed], ["electron", "handed"], "the desktop unwraps the data key through the keychain and hands it over")

  const opened = await settings()
  assert.deepEqual(opened.issues, [], "after the handover nothing is unavailable")
  assert.deepEqual(opened.connections, [connection], "the Node-mode host opens the saved connection with the handed key")
  assert.equal(JSON.stringify(opened).includes(apiKey), false, "the host's answer doesn't carry the key")

  console.log("Node-mode host secrets: the real host under Electron's Helper in Node mode, with no keychain of its own, reads a saved connection as unavailable, then opens it once an Electron process unwraps the data key through the keychain and hands it over the host's socket")
} finally {
  const quit = await endHost({
    // Quit is the host letting go of its data root, within 15 s: its own stop, which the next host waits for. Then its
    // process goes: macOS has kept one seconds after its exit, every thread ended (15 s on a CI runner, 2026-11-13), so
    // that's given longer, and both times are said.
    quit: async () => {
      if (!host) return true
      const asked = Date.now()
      await invokeRuntime(host.socket, crypto.randomUUID(), "mako:lifecycle-command", [{ kind: "wait", action: "quit" }]).catch(() => undefined)
      let freed
      for (const end = asked + 15_000; freed === undefined && Date.now() < end; await delay(100)) {
        const lock = await acquireHostLock(dataRoot)
        if (lock.kind === "held") {
          freed = Date.now() - asked
          await lock.release()
        }
      }
      if (freed === undefined) return false
      for (const end = asked + 75_000; Date.now() < end && alive(host.info.pid); ) await delay(100)
      console.log(`The host let go of its data root ${freed} ms after its quit, and its process was gone at ${Date.now() - asked} ms`)
      return !alive(host.info.pid)
    },
    // What held it is in its own log, which goes with the scratch folder: kept first, for the job's artifacts.
    keep: () => keepHostLogs(host.info.pid),
    kill: () => process.kill(host.info.pid, "SIGKILL"),
    cleanup: [
      ["deleting the scratch keychain", () => deskSecurity("delete-keychain", deskKeychain).catch(() => undefined)],
      ["removing the scratch folder", () => rm(root, { recursive: true, force: true })],
    ],
  })
  assert.ok(quit, "the host quits through its lifecycle")
}

/**
 * A host that didn't quit: its logs copied to `MAKO_TEST_EVIDENCE` (the job's artifacts) or the kept test folder, and
 * the end of its log printed, so the next hang says what it waited on.
 */
async function keepHostLogs(pid) {
  const into = join(process.env.MAKO_TEST_EVIDENCE ?? KEPT, `node-host-secrets-${pid}`)
  await mkdir(into, { recursive: true })
  await cp(join(dataRoot, "logs"), into, { recursive: true }).catch((error) => console.error(`the host's logs weren't copied: ${error.message}`))
  const log = await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")
  console.error(`The host (pid ${pid}) was still running 15 s after its quit; its logs are in ${into}. The end of its log:\n${log.split("\n").slice(-80).join("\n")}`)
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
