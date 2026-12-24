// A file the person attaches, read by the real Grok and Antigravity through Mako's ACP driver, in scratch homes, against
// scripted models: Mako stages it outside the project (`stagedAttachmentsFolder`), and its read reaches the person
// only when the driver isn't told that folder (`AcpEngineDependencies.attachments`), as before the fix.
//
//   staged   a staged text file: Grok's own read of the linked file and agy's model's `read_file` ask nobody
//   before   the same, with the driver told no staged folder: each asks the person once
//   outside  a file attached from another folder outside the project: each still asks, so only the staged folder is granted
//
//   MAKO_HARNESS_BUILDS=<a folder of Mako's copies of grok and antigravity> node scripts/prove-staged-reads-live.mjs
//
// Needs `npx tsgo -b packages/sessions packages/host` first: it loads the host from its dist. No account is used.
import "./lib/harness-launch-guard.mjs"
import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { testScratch } from "./lib/test-scratch.mjs"

if (!process.versions.electron) {
  if (!process.env.MAKO_HARNESS_BUILDS) {
    console.log("SKIP: set MAKO_HARNESS_BUILDS to a folder holding Mako's copies of grok and antigravity")
    process.exit(0)
  }
  const root = testScratch("mako-staged-reads-")
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "mako-staged-reads", main: fileURLToPath(import.meta.url) }))
  const env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(root, "home"), TMPDIR: process.env.TMPDIR ?? "/tmp", MAKO_HARNESS_BUILDS: process.env.MAKO_HARNESS_BUILDS,
    MAKO_STAGED_ROOT: root, MAKO_REPO: resolve("."),
  }
  const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
  const deadline = setTimeout(() => child.kill("SIGTERM"), 5 * 60_000)
  const [code] = await once(child, "exit")
  clearTimeout(deadline)
  process.exitCode = code ?? 1
} else {
  const { app } = await import("electron")
  void check().then(() => app.exit(0), (error) => {
    console.error(error)
    app.exit(1)
  })
}

/** An OpenAI chat-completions endpoint for Grok: words, then nothing more. */
function chatModel() {
  const server = createServer(async (request, response) => {
    for await (const _ of request) { /* the request is read whole */ }
    if (request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ object: "list", data: [{ id: "double", object: "model" }] }))
      return
    }
    response.writeHead(200, { "content-type": "text/event-stream" })
    const chunk = (delta, finish = null) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "double", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    chunk({ role: "assistant", content: "The notes ask for the green tent." })
    chunk({}, "stop")
    response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "double", choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`)
    response.end("data: [DONE]\n\n")
  })
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)))
}

/** Gemini's streamGenerateContent for agy: the first request reads `path` with `read_file`, the next answers. */
function geminiModel(path) {
  const chunk = (parts) => "data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts }, index: 0, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } }) + "\r\n\r\n"
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const data of request) body += data
    response.writeHead(200, { "content-type": "text/event-stream" })
    if (/lite/.test(request.url ?? "")) return response.end(chunk([{ text: "A title" }]))
    let contents = []
    try { contents = JSON.parse(body).contents ?? [] } catch { /* none */ }
    const answered = contents.some((content) => content.parts?.some((part) => part.functionResponse))
    response.end(chunk(answered ? [{ text: "The notes ask for the green tent." }] : [{ functionCall: { name: "read_file", args: { Path: path() } } }]))
  })
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)))
}

async function check() {
  const { app } = await import("electron")
  const root = process.env.MAKO_STAGED_ROOT
  const repo = process.env.MAKO_REPO
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const { NativeStores } = await import(join(repo, "packages/sessions/dist/read-only-sqlite.js"))
  const { createHarnessHost, detachedHarnessContext } = await import(join(repo, "packages/host/dist/harnesses/harness-host.js"))
  const { createAcpEngine } = await import(join(repo, "packages/host/dist/harnesses/acp.js"))
  const { createGrokAcpSource } = await import(join(repo, "packages/host/dist/harnesses/grok/acp.js"))
  const { antigravityAcp } = await import(join(repo, "packages/host/dist/harnesses/antigravity/acp.js"))
  const { stagedAttachmentsFolder } = await import(join(repo, "packages/host/dist/base/host-environment.js"))
  const { stageBytes } = await import(join(repo, "packages/host/dist/workspaces/staging.js"))
  const { ProviderLaunchTrace } = await import(join(repo, "packages/host/dist/harnesses/provider-launch.js"))
  const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
  const staged = stagedAttachmentsFolder(join(root, "user"))
  const elsewhere = join(root, "elsewhere")
  mkdirSync(elsewhere, { recursive: true })
  const notes = Buffer.from("Packing list for the café trip, code TXT-4821.\nBring the green tent.\n").toString("base64")

  /** One prompt carrying one file, until its turn ends; what reached the person to allow. */
  async function run(harness, label, { told, from }) {
    const home = join(root, `${harness}-${label}`)
    const work = join(home, "work")
    mkdirSync(join(home, ".grok"), { recursive: true })
    mkdirSync(work, { recursive: true })
    // Staged as the window stages a file with no path: into the folder the host names, or elsewhere for `outside`.
    const file = await stageBytes(from === "staged" ? staged : elsewhere, "notes.txt", notes)
    const grok = harness === "grok"
    const server = grok ? await chatModel() : await geminiModel(() => file.path)
    const url = `http://127.0.0.1:${server.address().port}`
    if (grok) writeFileSync(join(home, ".grok", "config.toml"), `[features]\ntelemetry = false\n\n[models]\ndefault = "double"\n\n[model.double]\nmodel = "double"\nbase_url = "${url}/v1"\nname = "Double"\napi_key = "double-key"\napi_backend = "chat_completions"\ncontext_window = 128000\n`)
    const env = grok
      ? { ...withoutAccounts(process.env), HOME: home, GROK_HOME: join(home, ".grok"), GROK_TELEMETRY_ENABLED: "0" }
      : { ...withoutAccounts(process.env), HOME: home, GOOGLE_GEMINI_BASE_URL: url, GEMINI_API_KEY: "scripted-key", AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" }
    const source = grok ? createGrokAcpSource() : antigravityAcp
    const engine = createAcpEngine(source, {
      processes: providerHost.discovery, servesMcp: () => false, appRoot: repo, approvalRoot: join(home, "approvals"),
      ...told && { attachments: staged },
    })
    const id = randomUUID()
    const events = []
    const asked = []
    await engine.start(work, {
      conversationId: id, modeId: "access:ask",
      emit: (event) => {
        events.push(event)
        if (event.type !== "live-permission") return
        asked.push(event.request.title)
        const allow = event.request.options.find((option) => option.kind === "allow_once")
        setTimeout(() => void engine.respondPermission(id, event.request.id, { kind: "choice", optionId: allow.optionId }), 20)
      },
      mcpSnapshot: async () => ({ cwd: work, generatedAt: Date.now(), servers: [], providers: [] }),
      accountLaunch: { env, account: { name: "default" }, selection: { kind: "unavailable" } },
      observeUsage: () => undefined,
      trace: new ProviderLaunchTrace({ provider: harness, conversation: id }),
    })
    const session = () => events.findLast((event) => event.type === "live-session")?.session
    await engine.prompt(id, "Read the attached file, then say what it asks for. Don't run commands.", [{ name: "notes.txt", mimeType: "text/plain", size: file.size, path: file.path }], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    for (let waited = 0; session()?.status !== "ready"; waited += 100) {
      if (waited > 90_000) throw new Error(`${harness} ${label}: the turn never ended; status ${session()?.status} ${session()?.error ?? ""}`)
      await delay(100)
    }
    const replied = events.some((event) => event.type === "live-update" && event.update.kind === "text" && /green tent/.test(event.update.text ?? ""))
    await engine.close(id)
    server.close()
    console.log(`  ${harness} ${label}: asked the person ${asked.length ? asked.map((title) => JSON.stringify(title)).join(", ") : "nothing"}; ${replied ? "answered" : "no answer drawn"}`)
    return asked
  }

  for (const harness of ["grok", "antigravity"]) {
    assert.deepEqual(await run(harness, "staged", { told: true, from: "staged" }), [], `${harness} reads a staged file unasked`)
    assert.equal((await run(harness, "before", { told: false, from: "staged" })).length, 1, `${harness} asked for the staged file before the fix`)
    assert.equal((await run(harness, "outside", { told: true, from: "elsewhere" })).length, 1, `${harness} still asks for a file outside the staged folder`)
  }
  console.log("PASS: Grok and Antigravity read a staged attachment unasked through Mako's driver; it asked before, and a file from anywhere else still asks")
}
