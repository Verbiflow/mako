import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { randomUUID } from "node:crypto"
import { mkdir, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { startWebHost } from "@mako/host/transport/server"
import { runtimeLocation } from "@mako/host/transport/service"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { z } from "zod"
import { testScratch } from "./lib/test-scratch.mjs"

// The real desktop, main process and preload, against a host that answers a
// few channels: a window gets each answer as the host meant it, though main
// forwards the host's encoding unread and only the preload decodes it.

const root = testScratch("mako-desktop-answers-")
const location = runtimeLocation(root)
await mkdir(location.directory, { recursive: true, mode: 0o700 })

// Spaced, escaped and large, as no re-encoding would leave it.
const status = `{ "branch" : "main", "price": 1.50, "e": "\\u00e9", "files": ${JSON.stringify(Array.from({ length: 20_000 }, (_, index) => ({ path: `src/${index}.ts`, staged: index % 2 === 0 })))} }`
const answers = {
  "mako:boot": async () => JSON.stringify({ fixture: "boot" }),
  "mako:git-status": async () => status,
  "mako:git-commit": async () => { throw new Error("Nothing to commit") },
  "mako:git-stage-all": async () => undefined,
}
/** Every call the host was sent, with its arguments as they arrived. */
const heard = []
const host = await startWebHost(location.socket, async (channel, args) => {
  heard.push([channel, args])
  // As the host's method table does (`HostMethods`): it is the one that checks what main forwards.
  hostCallSchema(channel).parse(args)
  const answer = answers[channel]
  if (!answer) throw new Error(`The fixture host doesn't answer ${channel}`)
  return answer()
}, async () => new Response(null, { status: 404 }), undefined, {
  protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: Object.keys(answers),
})

// Events too: the host's forwarded by main unread, as its own are, and decoded by the preload.
const notice = { type: "notice", level: "info", message: `é ${"x".repeat(200_000)}` }
const output = { type: "output", sessionId: "terminal-1", sequence: 1, data: "ls\r\n" }
let reported
const result = new Promise((resolve) => { reported = resolve })
const page = createServer((request, response) => {
  if (request.method === "POST" && request.url === "/listening") {
    host.event(notice)
    host.terminal(output)
    response.end()
    return
  }
  if (request.method === "POST" && request.url === "/result") {
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => { reported(JSON.parse(Buffer.concat(chunks).toString("utf8"))); response.end() })
    return
  }
  response.end(`<!doctype html><title>Answers</title><script type="module">
    const events = []
    const terminal = []
    window.mako.onEvent((event) => events.push(event))
    window.mako.onTerminalEvent((event) => terminal.push(event))
    const outcome = async (call) => {
      try { const value = await call(); return { type: typeof value, value } }
      catch (error) { return { error: String(error?.message ?? error) } }
    }
    const results = {
      boot: await outcome(() => window.mako.boot()),
      status: await outcome(() => window.mako.gitStatus()),
      commit: await outcome(() => window.mako.gitCommit("fixture")),
      staged: await outcome(() => window.mako.gitStageAll()),
      // Main forwards a call it doesn't answer as the window sent it, so the host's check is the one that refuses it.
      malformed: await outcome(() => window.mako.gitCommit(42, { amend: "yes" })),
      // A call main answers itself it checks, and the host never hears of it.
      ownMalformed: await outcome(() => window.mako.pickFolder(42)),
      crashesDir: await outcome(() => window.mako.crashesDir()),
      badge: await outcome(() => window.mako.setBadgeCount(0)),
    }
    await fetch("/listening", { method: "POST" })
    const deadline = Date.now() + 10000
    while (!(events.some((event) => event.type === "notice") && terminal.length) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20))
    results.events = events
    results.terminal = terminal
    await fetch("/result", { method: "POST", body: JSON.stringify(results) })
  </script>`)
})
page.listen(0, "127.0.0.1")
await once(page, "listening")
const address = z.object({ port: z.number() }).parse(page.address())

const env = { ...process.env, MAKO_DATA_ROOT: root, VITE_DEV_SERVER_URL: `http://127.0.0.1:${address.port}` }
for (const key of ["ELECTRON_RUN_AS_NODE", "MAKO_PROD", "MAKO_PROFILE", "MAKO_WEB_SOCKET", "MAKO_AUTOMATION"]) delete env[key]
const child = spawn(resolve("node_modules/.bin/electron"), [resolve("."), "--background"], { env, stdio: ["ignore", "inherit", "inherit"] })
const exited = once(child, "exit")
let deadline
try {
  const results = await Promise.race([
    result,
    exited.then(([code]) => { throw new Error(`The desktop quit (${code}) before its window reported`) }),
    new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("The desktop's window didn't report within 60 seconds")), 60_000) }),
  ])

  assert.deepEqual(results.status, { type: "object", value: JSON.parse(status) }, "a large value the host encoded its own way decodes as the host meant it")
  assert.equal(results.boot.type, "object")
  assert.equal(results.boot.value.fixture, "boot", "boot keeps the host's fields")
  assert.deepEqual(results.boot.value.desktop, { chooseFolder: true, sourceRoot: resolve(".") }, "boot carries this app's folder chooser and source, beside the host's answer")
  assert.match(results.commit.error ?? "", /Nothing to commit/, "a host failure reaches the window as one")
  assert.deepEqual(results.staged, { type: "undefined" }, "a call that answers nothing answers undefined")
  assert.match(results.malformed.error ?? "", /expected string/, "a malformed call main forwards gets the host's refusal")
  assert.deepEqual(heard.find(([channel, args]) => channel === "mako:git-commit" && args[0] === 42)?.[1], [42, { amend: "yes" }], "and reaches the host as the window sent it")
  assert.match(results.ownMalformed.error ?? "", /expected string/, "main refuses a malformed call it answers itself")
  assert.ok(!heard.some(([channel]) => channel === "mako:pick-folder"), "and never forwards it")
  assert.deepEqual(results.crashesDir, { type: "string", value: join(root, "crashes") }, "main's own answers cross encoded too")
  assert.deepEqual(results.badge, { type: "undefined" }, "a client call that answers nothing answers undefined")
  assert.deepEqual(results.events.filter((event) => event.type === "notice"), [notice], "a host event reaches the window as the host meant it")
  assert.deepEqual(results.terminal, [output], "and a terminal event")
  console.log("Desktop answers: the window decodes main's forwarded and own answers, and the host's events, as their senders meant them")
} finally {
  clearTimeout(deadline)
  child.kill("SIGTERM")
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))])
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  host.close()
  page.close()
  await rm(root, { recursive: true, force: true })
}
