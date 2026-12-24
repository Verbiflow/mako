import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmod, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { build } from "esbuild"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * The host's secrets against the real macOS keychain, on update from a store
 * an older build left, with Mako's two binaries: Electron's main binary plays
 * Mako (the desktop), and Electron Helper in Node mode plays Mako Helper (the
 * host). Each is its own code identity to the keychain, as Mako's are.
 *
 * Everything runs in a scratch home with a keychain of its own, its default
 * and only one: macOS finds a login keychain under `HOME`, so the person's
 * keychain and its search list are never read or changed. The values are
 * random and never printed.
 *
 * What it proves, in order: the desktop opens a store whose data key
 * `safeStorage` wrapped (format 1, AES-128), moves it to AES-256-GCM under a
 * 256-bit key in an item of its own, and hands the key to the host; the host
 * wraps the key for itself under an item of its own; from then the desktop
 * opens the store with no `safeStorage` at all, and the host on its own reads
 * only its own item. That every step was prompt-free is shown three ways: each
 * step runs unattended under a time limit, and a prompt would hold it until
 * someone answered; SecurityAgent, the process that draws every keychain
 * prompt, logged nothing and wasn't running; and each item's access list
 * trusts exactly the binary that read it.
 */
if (process.platform !== "darwin") {
  console.log("Secrets keychain: macOS only, skipped")
  process.exit(0)
}
const NAME = "mako-secrets-proof"
const STEP_MS = 45_000
const run = promisify(execFile)
const root = testScratch("mako-secrets-keychain-")
const home = join(root, "home")
const keychain = join(home, "Library", "Keychains", "scratch.keychain-db")
const app = join(root, "app")
const data = join(root, "data")
const fresh = join(root, "fresh")
const value = randomBytes(24).toString("base64url")
const desktopBinary = resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
const helperBinary = resolve("node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper")
const socket = join(root, "host.sock")
const security = (...args) => run("security", args, { env: { ...withoutAccounts(process.env), HOME: home } })

/** A step as the desktop (Electron's main binary) or the host (Electron Helper in Node mode), in the scratch home. */
function begin(name, as, env = {}) {
  const base = { ...process.env }
  delete base.ELECTRON_RUN_AS_NODE
  const host = as === "host" || as === "desktop-node"
  const child = spawn(as === "host" ? helperBinary : desktopBinary, [host ? join(app, "check.mjs") : app], {
    env: { ...base, HOME: home, PROOF_ROOT: data, PROOF_VALUE: value, PROOF_SOCKET: socket, PROOF_APP: NAME, PROOF_STEP: name, ...(host && { ELECTRON_RUN_AS_NODE: "1" }), ...env },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let out = ""
  // A keychain prompt holds the step until someone answers it; nobody will, so a step past its time is one that asked.
  const timer = setTimeout(() => child.kill("SIGKILL"), STEP_MS)
  const ready = new Promise((done) => {
    child.once("exit", done)
    child.stdout.on("data", (chunk) => {
      out += chunk
      if (out.includes("PROOF_READY\n")) done()
    })
  })
  const report = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal }))).then(({ code, signal }) => {
    clearTimeout(timer)
    assert.notEqual(signal, "SIGKILL", `${name} (${as}) finished unattended within ${STEP_MS / 1000} s: it waited on no prompt`)
    const line = out.split("\n").find((entry) => entry.startsWith("PROOF "))
    assert.ok(line, `${name} reported (exit ${code})`)
    return JSON.parse(line.slice("PROOF ".length))
  })
  return { ready, report }
}
const step = (name, as, env) => begin(name, as, env).report

/** `log show`'s time: this Mac's own zone, to the second. */
function localTime(date) {
  const two = (n) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

/**
 * Each item of the scratch keychain: its service, account, and the code its access list lets read it without asking
 * (each trusted application's `cdhash` requirement) and its partition. `dump-keychain` without `-d` shows no secret.
 */
async function accessLists() {
  const { stdout } = await security("dump-keychain", "-a", keychain)
  return stdout.split(/^keychain: /m).slice(1).map((entry) => ({
    service: /"svce"<blob>="([^"]*)"/.exec(entry)?.[1],
    account: /"acct"<blob>="([^"]*)"/.exec(entry)?.[1],
    readers: [...entry.matchAll(/requirement: cdhash H"([0-9a-f]+)"/g)].map((match) => match[1]),
    partitions: [...entry.matchAll(/description: (cdhash:[0-9a-f]+|teamid:\S+|apple\S*)/g)].map((match) => match[1]),
  }))
}

/** A binary's code hash, as the keychain's access lists name it. */
async function codeHash(binary) {
  const { stderr } = await run("codesign", ["-dvvv", binary])
  const hash = /^CDHash=([0-9a-f]+)$/m.exec(stderr)?.[1]
  assert.ok(hash, `${binary} is signed`)
  return hash
}

try {
  // The scratch home's keychain: unlocked, no password, never locked by sleep, and the only one this home searches.
  await mkdir(join(home, "Library", "Preferences"), { recursive: true })
  await mkdir(join(home, "Library", "Keychains"), { recursive: true })
  await chmod(join(home, "Library"), 0o700)
  await chmod(join(home, "Library", "Keychains"), 0o700)
  await security("create-keychain", "-p", "", keychain)
  await security("set-keychain-settings", keychain)
  await security("list-keychains", "-d", "user", "-s", keychain)
  await security("default-keychain", "-d", "user", "-s", keychain)
  const searched = (await security("list-keychains", "-d", "user")).stdout.trim()
  assert.equal(searched.replace(/"/g, "").trim(), await realpath(keychain), "the scratch home searches its own keychain alone")

  await mkdir(app)
  await writeFile(join(app, "package.json"), JSON.stringify({ name: NAME, version: "0.0.1", type: "module", main: "check.mjs" }))
  await symlink(resolve("node_modules"), join(app, "node_modules"))
  await build({ entryPoints: ["scripts/secrets-keychain-check.ts"], bundle: true, platform: "node", format: "esm", packages: "external", outfile: join(app, "check.mjs"), logLevel: "warning" })

  const started = new Date()
  // An older build's store: format 1, its data key wrapped by safeStorage (AES-128-CBC), records sealed under it.
  const older = await step("older", "desktop")
  assert.equal(older.wrote, true)
  assert.equal(older.format, 1)
  const olderFile = JSON.parse(await readFile(join(data, "secrets", "data-key"), "utf8"))
  assert.equal(Buffer.from(olderFile.wrapped, "base64").subarray(0, 3).toString(), "v10", "safeStorage's own format")

  // Updated: the desktop starts the host, opens the store, moves it, and hands the key over; the host wraps it for itself.
  const host = begin("serve", "host")
  await host.ready
  const hand = await step("hand", "desktop")
  assert.equal(hand.handed, "handed", "the desktop opens the older store and hands its key over")
  assert.equal(hand.format, 2, "and moved it to AES-256-GCM as it opened it")
  const served = await host.report
  assert.equal(served.wanted, true)
  assert.equal(served.matched, true, "the host opens every record with the handed key")
  assert.equal(served.adopted, true, "and wraps the key for itself")
  assert.notEqual(served.holder, hand.holder, "the host and the desktop are different binaries")
  const moved = JSON.parse(await readFile(join(data, "secrets", "data-key"), "utf8"))
  assert.equal(moved.format, 2)
  assert.notEqual(moved.id, olderFile.id, "a fresh data key replaces the AES-128-exposed key")
  assert.deepEqual(moved.rotation, { state: "complete" }, "the old key was retired")
  assert.equal("wrapped" in moved, false, "no safeStorage copy is left at rest")
  assert.deepEqual(moved.wraps.map((entry) => entry.holder).sort(), [hand.holder, served.holder].sort(), "one wrap for each binary")

  const oldKey = await step("old-key-read", "desktop", { PROOF_OLD_WRAPPED: olderFile.wrapped })
  assert.equal(oldKey.failed, "locked:unreadable", "the key recovered from a v10 backup opens none of the re-sealed records")

  // From now on: no safeStorage for the desktop, and no desktop for the host.
  const desktop = await step("desktop-read", "desktop")
  assert.equal(desktop.matched, true, "the desktop opens the store from its own item, with no safeStorage")
  const alone = await step("host-alone", "host")
  assert.equal(alone.wanted, false, "a restarted Helper can open its own item before asking the updated desktop")
  assert.equal(alone.matched, true, "the host on its own opens it from its own item")

  // An older domain file safeStorage sealed is taken over by a host that is safeStorage's own binary in Node mode.
  const legacy = await step("legacy-read", "desktop-node")
  assert.deepEqual([legacy.matched, legacy.adopted], [true, true], "an older safeStorage file is taken over")

  // A store made fresh by this build: format 2 from the start.
  const made = await step("fresh", "desktop", { PROOF_ROOT: fresh })
  assert.deepEqual([made.wrote, made.format, made.holders?.length], [true, 2, 1])
  const finished = new Date()

  // No prompt: SecurityAgent, which draws every keychain prompt, logged nothing over the run and isn't running.
  const agent = await run("/usr/bin/log", ["show", "--start", localTime(started), "--end", localTime(new Date(finished.getTime() + 1_000)), "--predicate", 'process == "SecurityAgent"', "--style", "compact"])
  const agentLines = agent.stdout.split("\n").filter((line) => /SecurityAgent\[/.test(line))
  assert.deepEqual(agentLines, [], "SecurityAgent logged nothing: no keychain prompt was shown")
  const agentRunning = await run("pgrep", ["-x", "SecurityAgent"]).then(() => true, () => false)
  assert.equal(agentRunning, false, "SecurityAgent isn't running")

  // And each item's access list trusts exactly the binary that reads it: no other binary reads it without asking.
  const [desktopHash, helperHash] = await Promise.all([codeHash(desktopBinary), codeHash(helperBinary)])
  assert.notEqual(desktopHash, helperHash)
  const lists = await accessLists()
  const item = (service, account) => lists.find((entry) => entry.service === service && (account === undefined || entry.account === account))
  const only = (hash) => ({ readers: [hash], partitions: [`cdhash:${hash}`] })
  const trusts = (entry) => ({ readers: entry?.readers, partitions: entry?.partitions })
  assert.deepEqual(trusts(item(`${NAME} Safe Storage`)), only(desktopHash), "safeStorage's item: the desktop's alone")
  assert.deepEqual(trusts(item(`${NAME} Wrapping Key`, hand.holder)), only(desktopHash), "the desktop's wrapping key: the desktop's alone")
  assert.deepEqual(trusts(item(`${NAME} Wrapping Key`, served.holder)), only(helperHash), "the host's wrapping key: the host's alone")
  const binaryOf = { [desktopHash]: "Electron (desktop)", [helperHash]: "Electron Helper (host)" }
  for (const entry of lists) console.log(`  ${entry.service} / ${entry.account}: read without asking only by ${entry.readers.map((hash) => `${binaryOf[hash] ?? "?"} cdhash ${hash.slice(0, 12)}`).join(", ")}`)
  console.log(`  ${(finished.getTime() - started.getTime()) / 1000} s unattended; SecurityAgent log lines: ${agentLines.length}; SecurityAgent running: ${agentRunning}`)

  console.log("Secrets keychain: in a scratch keychain, the desktop moves an older safeStorage-wrapped store to AES-256-GCM under its own 256-bit item and hands the key over, the host wraps it under its own item, then the desktop reads with no safeStorage and the host alone reads its own item, every record readable throughout; an older safeStorage file is taken over; a fresh store is format 2; no keychain prompt anywhere")
} finally {
  await security("delete-keychain", keychain).catch(() => undefined)
  await rm(root, { recursive: true, force: true })
}
