import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { createServer } from "vite"
import { runtimeLocation } from "@mako/host/transport/service"
import { runtimeInfo } from "@mako/host/transport/connection"
import { isHostChannel } from "@mako/host/contracts/host-call-inputs"
import { CLIENT_CALLS } from "@mako/host/contracts/client-calls"
import { readOnlyHostCalls, replayableHostCalls } from "@mako/host/contracts/host-call-policy"
import { fixtureCloudHostCalls, fixtureDeskHostCalls, fixtureDeskRefusal } from "@mako/host/contracts/fixture-desk-policy"
import { publishDevRendererRegistration } from "@mako/host/control/dev-renderer-registration"
import { registeredDeskBrowsers } from "../packages/control-runtime/dist/desk-browser-registration.js"
import { webHostProxy } from "../electron/web-dev-proxy.mjs"
import { spawnHost } from "./lib/host-launch.mjs"
import { withoutAccounts } from "./lib/account-variables.mjs"
import { AGENT_VIEWS_ENV } from "@mako/host/contracts/desktop-channel"
import { desktopLaunchEnvironment } from "@mako/host/application/local-update-installer"

for (const channel of fixtureDeskHostCalls) {
  assert.ok(isHostChannel(channel), `${channel} is a host call`)
  // Boot builds the provider-free workspace shell, which is state, so it is not replay-safe. A Mac's leaving notice
  // writes nothing, and isn't a read because replayed after a wake it would close the runtime's link again.
  assert.ok(readOnlyHostCalls.has(channel) || channel === "mako:boot" || channel === "mako:machine-leaving", `${channel} is a read`)
  assert.ok(!replayableHostCalls.has(channel), `${channel} is not a replayed mutation`)
}
// The Mako account reaches only a cloud on loopback from a fixture desk; `CloudAccounts` enforces that.
for (const channel of fixtureCloudHostCalls) {
  assert.ok(isHostChannel(channel), `${channel} is a host call`)
  assert.equal(fixtureDeskRefusal(channel), undefined, `${channel} is allowed`)
}
for (const channel of ["mako:live-start", "mako:list-models", "mako:git-status", "mako:live-read", "mako:browser-control-status", "mako:control-preview"])
  assert.ok(fixtureDeskRefusal(channel), `${channel} is refused`)
assert.equal(fixtureDeskRefusal("mako:checkout-heads"), undefined, "Branches and outside worktrees show in a fixture desk")
assert.ok(fixtureDeskRefusal("mako:lifecycle-command"), "Pages never stop the fixture host")
assert.equal(fixtureDeskRefusal("mako:lifecycle-command", "socket"), undefined, "The launcher may replace an outdated fixture host")

const root = resolve(".")
const scratch = await mkdtemp(join(tmpdir(), "mako-fixture-desk-"))
const dataRoot = join(scratch, "fixture-host")
const location = runtimeLocation(dataRoot)
await mkdir(location.directory, { recursive: true, mode: 0o700 })
const profile = `fixture-test-${process.pid}`
const server = await createServer({
  cacheDir: join(scratch, "vite"),
  logLevel: "silent",
  define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true", "import.meta.env.MAKO_SHARED_RUNTIME": "true", "import.meta.env.MAKO_CLIENT_PROFILE": JSON.stringify(profile), "import.meta.env.MAKO_SOURCE_ROOT": JSON.stringify(root) },
  plugins: [webHostProxy(location.socket, { refuse: fixtureDeskRefusal })],
  server: { host: "127.0.0.1", port: Number(process.env.MAKO_THREAD_PORT ?? 0), strictPort: true },
})
await server.listen()
const url = server.resolvedUrls.local[0]
const origin = new URL(url).origin
// A home of its own and none of this shell's account variables: the fixture host is sealed, and nothing of the
// person's (their harness folders, keychain items or keys) is in its reach.
const home = join(scratch, "home")
await mkdir(home)
const env = { ...withoutAccounts(process.env), HOME: home, USERPROFILE: home, MAKO_DATA_ROOT: dataRoot, MAKO_PROFILE: profile, MAKO_FIXTURE_DESK: "1", MAKO_WEB_SOCKET: location.socket }
for (const key of ["MAKO_PROD", "VITE_DEV_SERVER_URL"]) delete env[key]
// --app=<Mako.app> runs the same checks against a packaged bundle's host.
const app = process.argv.find((arg) => arg.startsWith("--app="))?.slice("--app=".length)
let host
let removeRenderer = () => {}
let cdp
let agentViewsPid
// What the host printed, for a failure: it's kept quiet unless MAKO_TEST_TRACE=1.
let output = ""

const until = async (read, label, ms = 90_000) => {
  const end = Date.now() + ms
  for (;;) {
    const value = await read().catch(() => undefined)
    if (value) return value
    if (Date.now() > end) throw new Error(`Timed out: ${label}`)
    await new Promise((done) => setTimeout(done, 100))
  }
}
const post = (options, body) => new Promise((done, fail) => {
  const outgoing = request({ method: "POST", ...options }, (response) => {
    const chunks = []
    response.on("data", (chunk) => chunks.push(chunk))
    response.on("end", () => done({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }))
  })
  outgoing.on("error", fail)
  outgoing.setTimeout(15_000, () => outgoing.destroy(new Error(`No reply to ${body.slice(0, 120)}`)))
  outgoing.end(body)
})
const call = (channel, ...args) => JSON.stringify({ channel, args: args.map((value) => ({ kind: "value", value })) })
const socketCall = async (body) => JSON.parse((await post({ socketPath: location.socket, path: "/rpc", headers: { "content-type": "application/json" } }, body)).body)
const pageCall = async (body) => {
  const target = new URL("/__mako/rpc", url)
  const reply = await post({ host: target.hostname, port: target.port, path: target.pathname, headers: { "content-type": "application/json", origin, "sec-fetch-site": "same-origin", "x-mako-client": "web" } }, body)
  return { status: reply.status, reply: reply.status === 200 ? JSON.parse(reply.body) : reply.body }
}

try {
  host = spawnHost(env, { app: app && join(app, "Contents", "MacOS", "Mako"), stdio: ["ignore", "pipe", "pipe"] })
  if (app) console.log(`Fixture host from ${app}`)
  const trace = process.env.MAKO_TEST_TRACE === "1"
  host.stdout.on("data", (chunk) => { output += chunk; if (trace) process.stdout.write(chunk) })
  host.stderr.on("data", (chunk) => { output += chunk; if (trace) process.stderr.write(chunk) })
  // A host that exited never answers: say so at once rather than wait out the limit.
  const exited = once(host, "exit").then(([code, signal]) => { throw new Error(`The fixture host exited (${signal ?? `exit ${code}`}) before it answered`) })
  exited.catch(() => {})
  const info = await Promise.race([until(() => runtimeInfo(location.socket), "fixture host"), exited])
  console.log(`Fixture host ${info.pid} is ready`)
  assert.equal(info.pid, host.pid)
  assert.equal(info.fixture, true, "The host reports that it is a fixture desk")
  for (const call of CLIENT_CALLS) assert.ok(!info.methods.includes(call), `The host doesn't offer ${call} on its socket: each client answers it`)

  // Garbage arguments: a refusal here, not a validation error, shows the check
  // ran before the handler's schema and so before the handler.
  // The desk window's boot loads the workspace's automations, so the listed
  // set can change here legitimately; a save would change the file.
  const automationsFile = join(root, ".mako", "automations.json")
  const savedAutomations = () => readFile(automationsFile, "utf8").catch(() => null)
  const automations = await savedAutomations()
  // The Mako account reaches only a cloud on loopback from a fixture desk; `CloudAccounts` enforces that.
for (const channel of fixtureCloudHostCalls) {
  assert.ok(isHostChannel(channel), `${channel} is a host call`)
  assert.equal(fixtureDeskRefusal(channel), undefined, `${channel} is allowed`)
}
for (const channel of ["mako:live-start", "mako:list-models", "mako:git-status", "mako:automations-save", "mako:relaunch", "mako:thread-archive", "mako:not-a-channel"]) {
    const reply = await socketCall(call(channel, { garbage: true }, 7))
    assert.equal(reply.ok, false, channel)
    assert.equal(reply.code, "fixture-refused", `${channel} on the socket: ${JSON.stringify(reply)}`)
  }
  assert.equal(await savedAutomations(), automations, "A refused save wrote nothing")
  assert.equal((await socketCall(call("mako:threads"))).ok, true, "Allowed reads run")
  assert.equal((await socketCall(call("mako:boot"))).ok, true, "The interface can boot")
  const lifecycle = await socketCall(call("mako:lifecycle-command", { kind: "cancel" }))
  assert.notEqual(lifecycle.code, "fixture-refused", "The launcher can still replace the fixture host")
  const malformed = await socketCall("{\"channel\":")
  assert.equal(malformed.ok, false, "A malformed call is not run")

  // The Mako account reaches only a cloud on loopback from a fixture desk; `CloudAccounts` enforces that.
for (const channel of fixtureCloudHostCalls) {
  assert.ok(isHostChannel(channel), `${channel} is a host call`)
  assert.equal(fixtureDeskRefusal(channel), undefined, `${channel} is allowed`)
}
for (const channel of ["mako:live-start", "mako:lifecycle-command", "mako:list-models", "mako:not-a-channel"]) {
    const { reply } = await pageCall(call(channel, { kind: "cancel" }))
    assert.equal(reply.code, "fixture-refused", `${channel} through the page proxy: ${JSON.stringify(reply)}`)
  }
  assert.equal((await pageCall("not json")).reply.code, "fixture-refused", "A body that names no call is refused at the proxy")
  assert.equal((await pageCall(JSON.stringify({ args: [] }))).reply.code, "fixture-refused")
  const read = await pageCall(call("mako:threads"))
  assert.equal(read.reply.ok, true, `Allowed reads pass the proxy byte for byte: ${JSON.stringify(read)}`)
  console.log("Socket and page proxy refusals hold")

  if (app) {
    assert.equal(host.exitCode, null, `The fixture host stayed up: ${output.slice(-2000)}`)
    // A packaged host builds its desk browser only for its agents' control
    // tools, which need a live Session. The bundle's agent views app, started
    // as the host starts it, must still attach as one and leave with it.
    const views = spawn(join(app, "Contents", "MacOS", "Mako"), ["--use-mock-keychain"], {
      env: { ...desktopLaunchEnvironment(process.env), MAKO_DATA_ROOT: dataRoot, MAKO_PROFILE: profile, [AGENT_VIEWS_ENV]: "1" },
      stdio: "ignore",
    })
    agentViewsPid = views.pid
    const log = () => readFile(join(dataRoot, "logs", "host.log"), "utf8")
    await until(async () => new RegExp(`desktop attached pid=${views.pid} role=agent-views`).test(await log()), "the agent views app attached", 30_000)
    console.log(`Agent views app ${views.pid} attached`)
    console.log("PASS: a packaged fixture desk host refuses writes, provider, git, process and unknown calls from its socket and its page proxy before any handler runs; allowed reads and boot still work; the bundle's agent views app attaches to it. Agents' desk windows are checked without --app")
  } else {
    // With no desktop open, the host starts the agent views app for agents'
    // desk windows. Each window is a page on the socket, which refuses what a
    // fixture desk refuses itself before the host sees it.
    removeRenderer = publishDevRendererRegistration(dirname(location.socket), { profile, sourceRoot: root, url })
    const desk = await until(async () => registeredDeskBrowsers().find((browser) => browser.profile === profile), "desk registration")
    assert.equal(desk.fixture, true, "Agents discovering the desk see a fixture desk")
    console.log(`Desk registered as a fixture at ${new Date().toISOString()}`)
    cdp = new WebSocket(await desk.endpoint())
    await new Promise((done, fail) => { cdp.onopen = done; cdp.onerror = fail })
    let sequence = 0
    const pending = new Map()
    cdp.onmessage = (event) => {
      const message = JSON.parse(event.data)
      const held = pending.get(message.id)
      if (!held) return
      pending.delete(message.id)
      if (message.error) held.fail(new Error(message.error.message))
      else held.done(message.result)
    }
    // The first target starts the agent views app, an Electron cold start that a loaded CI Mac running another
    // Electron check beside it took past 30 s; its later calls answer in milliseconds.
    const send = (method, params = {}, sessionId, ms = 30_000) => new Promise((done, fail) => {
      const id = ++sequence
      const timer = setTimeout(() => { pending.delete(id); fail(new Error(`${method} timed out after ${ms / 1000} s`)) }, ms)
      pending.set(id, { done: (value) => { clearTimeout(timer); done(value) }, fail: (error) => { clearTimeout(timer); fail(error) } })
      cdp.send(JSON.stringify({ id, method, params, sessionId }))
    })
    console.log(`Target.createTarget sent at ${new Date().toISOString()}`)
    const { targetId } = await send("Target.createTarget", {}, undefined, 90_000)
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      return result.result.value
    }
    console.log(`Agent views window ${targetId} attached`)
    await until(() => evaluate("Boolean(window.mako)"), "desk bridge")
    const outcome = (expression) => evaluate(`${expression}.then(() => "ran", (error) => String(error?.message ?? error))`)
    for (const [label, expression] of [
      ["live-start", `window.mako.liveStart("codex", "/tmp", { conversationId: crypto.randomUUID() })`],
      ["list-models", `window.mako.listModels()`],
      ["lifecycle-command", `window.mako.lifecycleCommand({ kind: "cancel" })`],
      ["automations-save", `window.mako.saveAutomation("/tmp", { id: "x", name: "x", prompt: { objective: "x" } })`],
    ]) assert.match(await outcome(expression), /fixture desk refused/, `An agent views window's ${label} is refused`)
    assert.equal(await savedAutomations(), automations, "No desk window wrote automations")
    assert.equal(await outcome("window.mako.threads()"), "ran", "An agent views window can read")
    if (process.platform === "win32") {
      await evaluate("document.documentElement.classList.toggle('light')")
      await evaluate("new Promise(resolve => requestAnimationFrame(() => resolve(true)))")
      assert.equal(await outcome("window.mako.threads()"), "ran")
      const log = await readFile(join(`${dataRoot}-ui-agent-views`, "logs", "desktop.log"), "utf8")
      assert.doesNotMatch(log, /title[ -]?bar overlay.*not enabled/i)
    }
    await send("Target.closeTarget", { targetId })
    assert.equal(host.exitCode, null, `The fixture host stayed up: ${output.slice(-2000)}`)
    const started = (await readFile(join(dataRoot, "logs", "host.log"), "utf8")).match(/agent views app started pid=(\d+)/)
    assert.ok(started, "The host started the agent views app for the window")
    agentViewsPid = Number(started[1])
    console.log("PASS: a fixture desk host refuses writes, provider, git, process and unknown calls from its socket, its page proxy and the agent views app's windows before any handler runs; allowed reads and boot still work; the desk is registered as a fixture")
  }
} catch (error) {
  console.error(error)
  // The end of the host's log, beside this test's own times, for a failure that never reached its window.
  const said = await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")
  if (output) console.error(`The host's last output:\n${output.slice(-3_000)}`)
  console.error(said.split("\n").slice(-80).join("\n") || "host.log says nothing of the agent views app")
  process.exitCode = 1
} finally {
  cdp?.close()
  removeRenderer()
  if (host && host.exitCode === null) {
    const exited = once(host, "exit")
    const within = (ms) => Promise.race([exited.then(() => true), new Promise((done) => setTimeout(() => done(false), ms))])
    // The launcher's own path: the host quits once it has nothing running.
    const quit = await socketCall(call("mako:lifecycle-command", { kind: "wait", action: "quit" })).catch((error) => ({ ok: false, error: error.message }))
    if (!(await within(20_000))) {
      console.error(`Fixture host ${host.pid} did not quit through its lifecycle: ${JSON.stringify(quit)}`)
      process.exitCode = 1
      host.kill("SIGTERM")
      if (!(await within(3_000))) host.kill("SIGKILL")
      await exited
    }
  }
  if (agentViewsPid) {
    // The host's stop ends the app's process group (SIGTERM, then SIGKILL), but macOS can keep an ended process for
    // seconds as it tears it down, 15 s on a CI runner (#671), so its pid still answers. The app ends itself a minute
    // after its last window closed, so only a bound well under that tells a host that let it run: 30 s.
    const alive = () => { try { process.kill(agentViewsPid, 0); return true } catch { return false } }
    const began = Date.now()
    const watch = async (ms) => { while (alive() && Date.now() < began + ms) await new Promise((done) => setTimeout(done, 100)) }
    await watch(10_000)
    if (alive()) {
      // Slow: what it was doing, and what each side logged of its end.
      console.log(`The agent views app ${agentViewsPid} was still there 10 s after its host quit:`)
      console.log(spawnSync("ps", ["-o", "pid,ppid,stat,etime,command", "-p", String(agentViewsPid)], { encoding: "utf8" }).stdout.trim())
      for (const file of [join(dataRoot, "logs", "host.log"), join(`${dataRoot}-ui-agent-views`, "logs", "desktop.log")]) {
        const lines = (await readFile(file, "utf8").catch((error) => error.message)).split("\n")
        const said = lines.filter((line) => /agent views|signal|quitting|leaving|desktop (attached|detached)|stopp|Could not stop/.test(line)).slice(-40)
        console.log(`${file}:\n${said.join("\n") || lines.slice(-20).join("\n")}`)
      }
      await watch(30_000)
    }
    if (alive()) {
      console.error(`The agent views app ${agentViewsPid} outlived its host by 30 s`)
      process.exitCode = 1
      process.kill(agentViewsPid, "SIGKILL")
    } else console.log(`The agent views app left with its host (${Date.now() - began} ms after it quit)`)
  }
  await server.close()
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  await rm(location.directory, { recursive: true, force: true })
  process.exit(process.exitCode ?? 0)
}
