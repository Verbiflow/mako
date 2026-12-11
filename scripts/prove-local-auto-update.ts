import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { userInfo } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { extractFile, uncacheAll } from "@electron/asar"
import WebSocket from "ws"
import { z } from "zod"
import { PackagedApp } from "./lib/packaged-app.mjs"
import { scriptedModel } from "./scripted-model.ts"
import { runtimeLocation } from "@mako/host/transport/service"
import { invokeRuntime } from "@mako/host/transport/connection"
import type { JsonValue } from "@mako/host/contracts/json"

/**
 * A locally signed scratch app updating itself (docs/updates-and-exit.md, "Building and installing by itself"):
 * an older build notices a newer `main` on its source checkout's remote, builds it in its own clean copy while the
 * checkout holds uncommitted files, waits through a running turn (Claude Code against the scripted model, a `sleep`)
 * and the quiet period after it, then installs, and the app reopens on the new build. Nothing here touches the
 * person's app, home or data: the app, its home, its profile, the checkout and the remote are all under `--root`, and
 * the install replaces only `--app` (`MAKO_LOCAL_INSTALL_TARGET`).
 *
 *   npx tsx scripts/prove-local-auto-update.ts --root <scratch> --app <scratch>/app/Mako.app --checkout <scratch>/checkout
 *
 * Writes `evidence.jsonl` and screenshots of Settings › Maintenance under `<root>/run`.
 *
 * With `--safe-point <ms>` the turn outlasts the safe point instead (pass a `--sleep` longer than the build and the safe
 * point together): the app installs while it runs, handing the turn to the reopened app, which continues it and says
 * once that it updated itself (`AutoUpdateState.installed`, the toast).
 */

const { values } = parseArgs({ options: { root: { type: "string" }, app: { type: "string" }, checkout: { type: "string" }, quiet: { type: "string" }, sleep: { type: "string" }, "safe-point": { type: "string" } } })
const root = values.root ?? ""
const app = values.app ?? ""
const checkout = values.checkout ?? ""
assert.ok(root && app.endsWith("/Mako.app") && checkout, "--root, --app <…/Mako.app> and --checkout are required")
const quietMs = Number(values.quiet ?? 90_000)
const sleepSeconds = Number(values.sleep ?? 240)
const safePointMs = values["safe-point"] === undefined ? undefined : Number(values["safe-point"])
const run = join(root, "run")
const home = join(run, "home")
const workspace = join(run, "workspace")
const evidence = join(run, "evidence.jsonl")
await mkdir(home, { recursive: true })
await mkdir(workspace, { recursive: true })
const started = Date.now()
/** What one line of evidence carries beside its event: JSON's values. */
type Fields = Record<string, JsonValue | undefined>
const say = async (event: string, fields: Fields = {}) => {
  const line = { at: new Date().toISOString(), s: Math.round((Date.now() - started) / 1000), event, ...fields }
  console.log(JSON.stringify(line))
  await appendFile(evidence, `${JSON.stringify(line)}\n`)
}

const Metadata = z.object({ makoBuild: z.object({ id: z.string(), revision: z.string().nullable(), dirty: z.boolean(), from: z.string().optional(), automatic: z.boolean().optional() }) }).loose()
/** The bundle's stamped build, read out of its archive (read afresh: the install replaces it under the same path). */
function stamped(bundle: string) {
  uncacheAll()
  return Metadata.parse(JSON.parse(extractFile(join(bundle, "Contents/Resources/app.asar"), "package.json").toString("utf8"))).makoBuild
}
/** Whether the bundle's archive holds `text` anywhere. */
const holds = (bundle: string, text: string) => readFileSync(join(bundle, "Contents/Resources/app.asar")).includes(Buffer.from(text))

// The turn: Claude Code, pointed at the scripted model from its settings in the scratch home, runs a long sleep.
let replies = 0
const model = await scriptedModel({
  reply: () => {
    replies += 1
    return replies === 1
      // Claude Code refuses a bare `sleep`; a timer in Node waits the same, inside the Bash tool's own time limit.
      ? { call: { id: "call_sleep", name: "Bash", arguments: { command: `node -e 'setTimeout(() => console.log("slept"), ${sleepSeconds * 1000})'`, description: "Wait a while", timeout: sleepSeconds * 1000 + 60_000 } } }
      : { text: "Done waiting." }
  },
  aside: "A long wait",
})
await mkdir(join(home, ".claude"), { recursive: true })
await writeFile(join(home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "proof-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }))
await writeFile(join(home, ".claude.json"), "{}")
execFileSync("git", ["init", "-q", "-b", "main", workspace])

const before = stamped(app)
await say("old app", { build: before })
const profile = join(run, "profile")
await mkdir(join(profile, "updates"), { recursive: true, mode: 0o700 })
await writeFile(join(profile, "updates", "source.json"), JSON.stringify(checkout), { mode: 0o600 })
const dirty = execFileSync("git", ["-C", checkout, "status", "--porcelain"], { encoding: "utf8" }).trim()
await say("checkout", { head: execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), dirty })

// Signing. A scratch home has no keychains, so the packager wouldn't find the local signing identity the old app was
// signed with. Two shims on the scratch app's PATH reach the person's login keychain for signing alone: `node`, the
// one the build resolves, names it to the packager (`CSC_KEYCHAIN`; a build inherits only HOME, PATH and a few
// others), and `codesign` signs with the real home's keychain list. The app, Claude Code and everything else keep the
// scratch home, so nothing else reads that keychain.
const realHome = userInfo().homedir
const shims = join(run, "bin")
await mkdir(shims, { recursive: true })
const keychain = join(realHome, "Library/Keychains/login.keychain-db")
await writeFile(join(shims, "node"), `#!/bin/sh\nCSC_KEYCHAIN=${JSON.stringify(keychain)} exec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 })
await writeFile(join(shims, "codesign"), `#!/bin/sh\nHOME=${JSON.stringify(realHome)} exec /usr/bin/codesign "$@"\n`, { mode: 0o755 })

// What the launching shell carries that a person's app wouldn't: npm's (`npm_package_json`, `npm_execpath`, … point
// the build's packager at this repository), an agent session's, and sign-ins, none of which a scratch app may hold.
const inherited = Object.fromEntries(Object.keys(process.env)
  .filter((key) => /^npm_|^INIT_CWD$|^NODE$|^CLAUDE|^AI_AGENT$|^GATEWAY_|^AWS_|TOKEN|SECRET|PASSWORD|API_KEY|CONNECTION_STRING/i.test(key))
  .map((key) => [key, undefined]))

const pkg = new PackagedApp({
  executable: join(app, "Contents/MacOS/Mako"),
  root: run,
  workspace,
  env: {
    ...inherited,
    HOME: home,
    PATH: [shims, join(process.execPath, ".."), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    MAKO_LOCAL_INSTALL_TARGET: app,
    MAKO_AUTO_UPDATE_TIMING: JSON.stringify({ firstAfterMs: 3_000, quietMs, awaySeconds: 0, tickMs: 3_000, spreadMs: 0, ...safePointMs !== undefined && { safePointMs } }),
    // No harness copies to download: Claude Code runs from the app's own SDK build.
    MAKO_HARNESS_BUILDS: "none",
    GIT_AUTHOR_NAME: "Proof", GIT_AUTHOR_EMAIL: "proof@example.invalid", GIT_COMMITTER_NAME: "Proof", GIT_COMMITTER_EMAIL: "proof@example.invalid",
  },
})
const launched = await pkg.start()
await say("launched", { pid: launched.pid, host: launched.hostPid })

const InstallationSchema = z.object({ build: z.object({ revision: z.string().nullable() }).loose().nullable(), local: z.object({ kind: z.string(), phase: z.string().optional() }).loose(), auto: z.object({ on: z.boolean(), step: z.object({ kind: z.string(), for: z.string().optional(), revision: z.string().optional(), since: z.string().optional() }) }).loose().nullable().optional() }).loose()
const installation = async () => InstallationSchema.parse(await pkg.evaluate("window.mako.installationState()"))
const openMaintenance = () => pkg.evaluate(`window.dispatchEvent(new CustomEvent("mako:settings", { detail: "updates" })), true`)
await delay(2_000)
await openMaintenance()

const conversationId = randomUUID()
const requestId = randomUUID()
let turn: "not started" | "running" | "ended" = "not started"
let turnEndedAt = 0
let last = ""
const shots = new Set<string>()
const shoot = async (name: string) => {
  if (shots.has(name)) return
  shots.add(name)
  await openMaintenance()
  await delay(1_500)
  await pkg.screenshot(join(run, `${name}.png`))
  await say("screenshot", { name })
}
/** A DevTools reply, as the screenshot reads it. */
const DevToolsReply = z.object({ id: z.number().optional(), result: z.object({ data: z.string().optional() }).optional() })
const RequestSchema = z.object({ requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()).optional() }).loose()

// Watch until the host starts the install. After that the old app is on its way out: a DevTools call into it can hang
// until its socket times out, so the watch reads nothing more from it and only waits for its process to end.
let installingAt: number | null = null
let turnAtInstall: "not started" | "running" | "ended" | null = null
for (const deadline = Date.now() + 40 * 60_000; ;) {
  if (Date.now() > deadline) throw new Error("the automatic update didn't install within 40 minutes")
  if (pkg.child?.exitCode !== null || pkg.child?.signalCode) break
  const state = await installation().catch(() => null)
  if (state) {
    const now = JSON.stringify({ local: state.local.kind, phase: state.local.phase, auto: state.auto?.step })
    if (now !== last) await say("state", { local: state.local.kind, phase: state.local.phase, auto: state.auto?.step, turn })
    last = now
    if (state.auto?.step.kind === "installing") {
      installingAt = Date.now()
      turnAtInstall = turn
      await say("installing", { turn })
      break
    }
    if (state.local.kind === "building" && state.local.phase === "compiling") await shoot("1-building")
    // The turn starts as the build packages, so it's still running when the build is ready.
    if (turn === "not started" && state.local.kind === "building" && (state.local.phase === "packaging" || state.local.phase === "verifying")) {
      await pkg.evaluate(`window.mako.liveStart("claude", ${JSON.stringify(workspace)}, ${JSON.stringify({ conversationId, title: "A long wait", modeId: "bypassPermissions", initialRequest: { id: requestId, text: "Wait a while, then say so.", attachments: [] } })}).then(() => true)`)
      turn = "running"
      await say("turn started")
    }
    if (turn === "running") {
      const snap = RequestSchema.parse(await pkg.evaluate(`window.mako.liveSnapshot(${JSON.stringify(conversationId)})`).catch(() => ({})))
      const request = snap.requests?.find((item) => item.id === requestId)
      if (request && ["completed", "failed", "interrupted", "uncertain"].includes(request.status)) {
        turn = "ended"
        turnEndedAt = Date.now()
        await say("turn ended", { status: request.status })
      }
    }
    if (state.auto?.step.kind === "waiting" && turn === "running") await shoot("2-waiting-for-turn")
    if (state.auto?.step.kind === "waiting" && turn === "ended") await shoot("3-waiting-quiet")
  }
  await delay(2_000)
}
for (const deadline = Date.now() + 2 * 60_000; pkg.child?.exitCode === null && !pkg.child?.signalCode; await delay(250)) {
  if (Date.now() > deadline) throw new Error("the old app didn't leave within 2 minutes of the install starting")
}
const leftAt = Date.now()
const leftMarker = join(run, "left-to-install")
await writeFile(leftMarker, "")
await say("app left to install", { afterInstallingMs: installingAt ? leftAt - installingAt : null, afterTurnEndedMs: turnEndedAt && installingAt ? installingAt - turnEndedAt : null, quietMs })
if (safePointMs !== undefined) assert.equal(turnAtInstall, "running", "past the safe point it installs while the turn runs")
else if (turnEndedAt && installingAt) assert.ok(installingAt - turnEndedAt >= quietMs, "never before the quiet period after the turn")

// The installer replaces the scratch bundle and opens it again on the same profile.
let after = before
for (const deadline = Date.now() + 5 * 60_000; after.id === before.id; await delay(3_000)) {
  if (Date.now() > deadline) throw new Error("the scratch app wasn't replaced within 5 minutes")
  after = existsSync(join(app, "Contents/Resources/app.asar")) ? (() => {
    try {
      return stamped(app)
    } catch {
      return before
    }
  })() : before
}
await say("new app", { build: after, dirtyMarkerInBuild: holds(app, "DIRTY-CHECKOUT-MARKER") })
const receipt = await readFile(join(profile, "updates", "install-result.json"), "utf8").catch(() => null)
await say("receipt", { receipt })

// The reopened app: its host on the same profile, and its window over its own DevTools port.
const socket = runtimeLocation(profile).socket
const InstalledSchema = z.json().nullable()
let reopened: JsonValue | null = null
for (const deadline = Date.now() + 3 * 60_000; !reopened; await delay(2_000)) {
  if (Date.now() > deadline) throw new Error("the reopened app's host didn't answer within 3 minutes")
  reopened = InstalledSchema.parse(await invokeRuntime(socket, randomUUID(), "mako:installation-state", []).catch(() => null))
}
await say("reopened host", { installation: reopened })
if (safePointMs !== undefined) {
  // The reopened host continues the turn the install cut, and says once that it updated itself.
  const Snapshot = z.object({ requests: z.array(z.object({ id: z.string(), status: z.string(), interruption: z.object({ reason: z.string() }).loose().optional() }).loose()) }).loose()
  const Said = z.object({ auto: z.object({ installed: z.object({ revision: z.string(), handedOff: z.number() }).optional() }).loose().nullable().optional() }).loose()
  let requests: z.infer<typeof Snapshot>["requests"] = []
  for (const deadline = Date.now() + 3 * 60_000; requests.length < 2; await delay(2_000)) {
    if (Date.now() > deadline) throw new Error("the reopened host didn't continue the cut turn within 3 minutes")
    const snapshot = Snapshot.nullable().safeParse(await invokeRuntime(socket, randomUUID(), "mako:live-snapshot", [conversationId]).catch(() => null))
    requests = snapshot.success && snapshot.data ? snapshot.data.requests : []
  }
  await say("continued", { requests: requests.map((request) => ({ id: request.id, status: request.status, reason: request.interruption?.reason ?? null })) })
  assert.equal(requests[0]?.interruption?.reason, "host-quit", "the install cut the turn as a restart does")
  const said = Said.parse(reopened).auto?.installed
  await say("installed note", { installed: said })
  assert.equal(said?.handedOff, 1, "the reopened host says the one turn went on")
}
// Whichever client folder the reopened window took, its port file is the one written since the install.
let portFile: string | undefined
for (const deadline = Date.now() + 60_000; !portFile && Date.now() < deadline; await delay(1_000))
  portFile = execFileSync("find", [run, "-name", "DevToolsActivePort", "-newer", leftMarker], { encoding: "utf8" }).split("\n").find(Boolean)
if (portFile) {
  const port = Number(readFileSync(portFile, "utf8").split("\n")[0])
  const List = z.array(z.object({ type: z.string(), url: z.string(), webSocketDebuggerUrl: z.string() }).loose())
  let target: z.infer<typeof List>[number] | undefined
  for (const deadline = Date.now() + 60_000; !target && Date.now() < deadline; await delay(1_000))
    target = List.parse(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json().catch(() => [])).find((item) => item.type === "page" && item.url.startsWith("mako-app:"))
  if (target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve) => ws.once("open", resolve))
    let id = 0
    const command = (method: string, params: Fields = {}) => new Promise<{ result?: { data?: string } }>((resolve) => {
      const mine = ++id
      ws.on("message", (data: Buffer) => {
        const message = DevToolsReply.parse(JSON.parse(data.toString()))
        if (message.id === mine) resolve(message)
      })
      ws.send(JSON.stringify({ id: mine, method, params }))
    })
    await delay(4_000)
    // Before Settings covers it: the reopened desk, with its one line about the install while it shows.
    const opened = await command("Page.captureScreenshot", { format: "png" })
    if (opened.result?.data) await writeFile(join(run, "4a-reopened.png"), Buffer.from(opened.result.data, "base64"))
    await say("screenshot", { name: "4a-reopened" })
    await command("Runtime.evaluate", { expression: `window.dispatchEvent(new CustomEvent("mako:settings", { detail: "updates" }))` })
    await delay(3_000)
    const shot = await command("Page.captureScreenshot", { format: "png" })
    if (shot.result?.data) await writeFile(join(run, "4-installed.png"), Buffer.from(shot.result.data, "base64"))
    await say("screenshot", { name: "4-installed" })
    ws.close()
  }
} else await say("no DevTools port for the reopened app")
await say("done", { turnReplies: replies })
process.exit(0)
