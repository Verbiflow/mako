import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { z } from "zod"
import { PackagedApp } from "./lib/packaged-app.mjs"
import { scriptedModel } from "./scripted-model.ts"
import { runtimeLocation } from "@mako/host/transport/service"
import { invokeRuntime } from "@mako/host/transport/connection"
import type { JsonValue } from "@mako/host/contracts/json"
import { LifecycleStateSchema } from "@mako/host/contracts/app-lifecycle"
import { lifecycleCommandFor } from "../electron/menu-bar-menu"

/**
 * Mako in the menu bar, on a packaged scratch app (docs/updates-and-exit.md, "Quitting and the menu bar"): two Claude
 * Code turns at work against the scripted model, then, one step at a time as `<root>/run/step` is written,
 *
 *   menu        the app at work, its window open: the menu opens when `<run>/menu-proof` reads `open` or `open-alt`
 *               (`MAKO_MENU_BAR_PROOF`, so no pointer is taken), and the person's driver photographs its window
 *   quit        Quit as ⌘Q leaves it: the windows close, the desktop and host stay, the turns go on, the note shows
 *   completely  Quit Mako Completely, as the menu asks it: the host and desktop leave, each turn cut as host-quit
 *   reopen      the app opens again and continues both turns
 *
 * `--reopen` opens a run's app again and checks the continuation alone; `--stop-after <step>` ends after that step.
 * `--dark` runs the app with the dark appearance (`-AppleInterfaceStyle Dark`, its own process only) for the menu's
 * dark look. Nothing here touches the person's app, home or data.
 *
 *   npx tsx scripts/prove-menu-bar.ts --root <scratch> --app <scratch>/Mako.app [--dark]
 */
const { values } = parseArgs({ options: { root: { type: "string" }, app: { type: "string" }, dark: { type: "boolean" }, reopen: { type: "boolean" }, "stop-after": { type: "string" } } })
const root = values.root ?? ""
const app = values.app ?? ""
assert.ok(root && app.endsWith("/Mako.app"), "--root and --app <…/Mako.app> are required")
const run = join(root, values.dark ? "run-dark" : "run")
const home = join(run, "home")
const workspace = join(run, "workspace")
const evidence = join(run, "evidence.jsonl")
const stepFile = join(run, "step")
await mkdir(home, { recursive: true })
await mkdir(workspace, { recursive: true })
const started = Date.now()
type Fields = Record<string, JsonValue | undefined>
const say = async (event: string, fields: Fields = {}) => {
  const line = { at: new Date().toISOString(), s: Math.round((Date.now() - started) / 1000), event, ...fields }
  console.log(JSON.stringify(line))
  await appendFile(evidence, `${JSON.stringify(line)}\n`)
}
const step = async (name: string) => {
  await say("waiting for step", { step: name })
  for (;;) {
    const now = await readFile(stepFile, "utf8").then((text) => text.trim(), () => "")
    if (now === name) return
    await delay(500)
  }
}

// Each turn: Claude Code runs a long wait through its Bash tool, then says it's done.
const SLEEP_SECONDS = 1_200
const model = await scriptedModel({
  // Until the wait has printed, every request (a new turn, or one the next start continues) waits again.
  reply: (heard) => {
    return heard.includes("slept")
      ? { text: "Done waiting." }
      : { call: { id: `call_${randomUUID().slice(0, 8)}`, name: "Bash", arguments: { command: `node -e 'setTimeout(() => console.log("slept"), ${SLEEP_SECONDS * 1000})'`, description: "Wait a while", timeout: SLEEP_SECONDS * 1000 + 60_000 } } }
  },
  aside: "A long wait",
})
await mkdir(join(home, ".claude"), { recursive: true })
await writeFile(join(home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "proof-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }))
await writeFile(join(home, ".claude.json"), "{}")
if (!existsSync(join(workspace, ".git"))) {
  execFileSync("git", ["init", "-q", "-b", "main", workspace])
  await writeFile(join(workspace, "README.md"), "A project for the menu bar proof.\n")
}

const inherited = Object.fromEntries(Object.keys(process.env)
  .filter((key) => /^npm_|^INIT_CWD$|^NODE$|^CLAUDE|^AI_AGENT$|^GATEWAY_|^AWS_|TOKEN|SECRET|PASSWORD|API_KEY|CONNECTION_STRING/i.test(key))
  .map((key) => [key, undefined]))
const pkg = new PackagedApp({
  executable: join(app, "Contents/MacOS/Mako"),
  root: run,
  workspace,
  args: values.dark ? ["-AppleInterfaceStyle", "Dark"] : [],
  env: {
    ...inherited,
    HOME: home,
    PATH: [join(process.execPath, ".."), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    MAKO_HARNESS_BUILDS: "none",
    MAKO_MENU_BAR_PROOF: join(run, "menu-proof"),
    GIT_AUTHOR_NAME: "Proof", GIT_AUTHOR_EMAIL: "proof@example.invalid", GIT_COMMITTER_NAME: "Proof", GIT_COMMITTER_EMAIL: "proof@example.invalid",
  },
})
const socket = runtimeLocation(pkg.profile).socket
const Request = z.object({ id: z.string(), status: z.string(), interruption: z.object({ reason: z.string() }).loose().optional() }).loose()
const Snapshot = z.object({ requests: z.array(Request) }).loose()
const Lifecycle = z.object({ work: z.array(z.object({ id: z.string(), title: z.string(), status: z.string() }).loose()), operation: z.object({ kind: z.string() }).loose() }).loose()
const hostCall = (channel: string, args: JsonValue[] = []) => invokeRuntime(socket, randomUUID(), channel, args)
const requestsOf = async (id: string) => {
  const parsed = Snapshot.nullable().safeParse(await hostCall("mako:live-snapshot", [id]).catch(() => null))
  return parsed.success && parsed.data ? parsed.data.requests : []
}
const alive = (pid: number | undefined) => {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** `--stop-after <step>` ends the run there, its app and host stopped: a look (the dark menu, the note) needs no more. */
async function stopAfter(name: string) {
  if (values["stop-after"] !== name) return
  await pkg.stop()
  await say("done", { stoppedAfter: name })
  process.exit(0)
}
const threadsFile = join(run, "threads.json")
const Threads = z.array(z.object({ id: z.string(), title: z.string() }))
const Json = z.json()
const DevToolsPages = z.array(z.object({ url: z.string() }).loose())
const threads = values.reopen
  ? Threads.parse(JSON.parse(await readFile(threadsFile, "utf8")))
  : [{ id: randomUUID(), title: "Fix the login redirect" }, { id: randomUUID(), title: "Write the release notes" }]
if (!values.reopen) await atWorkThenQuit()

async function atWorkThenQuit() {
const launched = await pkg.start()
const clientPid = launched.pid
await say("launched", { pid: clientPid ?? null, host: launched.hostPid, dark: Boolean(values.dark) })
await writeFile(threadsFile, JSON.stringify(threads))
for (const thread of threads)
  await pkg.evaluate(`window.mako.liveStart("claude", ${JSON.stringify(workspace)}, ${JSON.stringify({ conversationId: thread.id, title: thread.title, modeId: "bypassPermissions", initialRequest: { id: randomUUID(), text: "Wait a while, then say so.", attachments: [] } })}).then(() => true)`)
for (const thread of threads)
  await pkg.waitFor(async () => (await requestsOf(thread.id)).some((request) => request.status === "dispatching"), Boolean, `${thread.title} at work`, 120_000)
const atWork = Json.parse(await hostCall("mako:lifecycle-state"))
assert.equal(Lifecycle.parse(atWork).work.length, threads.length, "both turns are the host's work")
await say("agents at work", { lifecycle: atWork })

await step("menu")
await stopAfter("menu")

// Quit, as ⌘Q leaves it in the menu bar: the windows close with their drafts saved; nothing else stops.
await step("quit")
const hostBefore = (await pkg.host())?.pid
await pkg.evaluate("void window.mako.quitClient(), true").catch(() => undefined)
await pkg.waitFor(async () => {
  const port = Number((await readFile(join(pkg.clientFolder, "DevToolsActivePort"), "utf8").catch(() => "0")).split("\n")[0])
  const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json().then((list) => DevToolsPages.parse(list)), () => [])
  return !pages.some((page) => page.url.startsWith("mako-app:"))
}, Boolean, "the windows closed", 30_000)
await delay(1_500)
const note = Json.parse(JSON.parse(await readFile(join(pkg.clientFolder, "menu-bar.json"), "utf8").catch(() => "{}")))
const afterQuit = { clientAlive: alive(clientPid), host: (await pkg.host())?.pid ?? null, hostBefore: hostBefore ?? null, note }
const working = await Promise.all(threads.map(async (thread) => ({ title: thread.title, statuses: (await requestsOf(thread.id)).map((request) => request.status) })))
await say("quit to the menu bar", { ...afterQuit, working })
assert.ok(afterQuit.clientAlive, "the desktop stays, in the menu bar")
assert.equal(afterQuit.host, hostBefore, "the same host goes on")
assert.ok(working.every((thread) => thread.statuses.includes("dispatching")), "both turns still at work")
await stopAfter("quit")

// Quit Mako Completely: what the menu's item asks the host (`lifecycleCommandFor`, as `MenuBar` sends it; a native
// menu's item can't be clicked without the pointer). The host cuts both turns and stops; the desktop follows it out.
await step("completely")
const lifecycle = LifecycleStateSchema.parse(await hostCall("mako:lifecycle-state"))
const command = Json.parse(lifecycleCommandFor("quit", lifecycle))
await say("quit completely asked", { command })
await hostCall("mako:lifecycle-command", [command])
for (const deadline = Date.now() + 120_000; (await pkg.host()) || alive(clientPid); await delay(500))
  if (Date.now() > deadline) throw new Error("Mako didn't quit completely within two minutes")
await say("quit completely", { clientAlive: alive(clientPid), host: (await pkg.host())?.pid ?? null, exit: pkg.child?.exitCode ?? null })
}

// Opened again: the next host continues each turn the quit cut.
await step("reopen")
pkg.child = undefined
await pkg.start()
for (const thread of threads)
  await pkg.waitFor(async () => (await requestsOf(thread.id)).length >= 2, Boolean, `${thread.title} continued`, 180_000)
const continued = await Promise.all(threads.map(async (thread) => ({ title: thread.title, requests: (await requestsOf(thread.id)).map((request) => ({ status: request.status, reason: request.interruption?.reason ?? null })) })))
await say("reopened and continued", { continued })
for (const thread of continued) assert.equal(thread.requests[0]?.reason, "host-quit", `${thread.title}: cut as Mako's own quit, for the next start to continue`)
await pkg.stop()
await say("done")
process.exit(0)
