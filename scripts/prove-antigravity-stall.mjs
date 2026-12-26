// Runs the real agy through Mako's ACP driver, in scratch homes, against a scripted Gemini endpoint whose model stream
// stops answering, and checks Mako's recovery (`ProviderAcpSource.stallRecovery`) as the person would meet it:
//
//   stall    a stream silent for 6 minutes is cancelled at Antigravity's 4 and the same turn carries on, its work kept
//   steer    a message sent into the turn during the stall is in the request the turn carries on with
//   command  a command silent for 5.5 minutes holds the turn and is never interrupted
//   capped   with retries spent (shortened to 20 s and 2 here), the next stall fails the turn, offering to continue it
//
//   MAKO_AGY=/path/to/agy node scripts/prove-antigravity-stall.mjs        (agy 1.5.22; no account is used)
//
// Needs `npx tsgo -b packages/sessions packages/host` first: it loads the host from its dist. About seven minutes:
// the four run at once.
import "./lib/harness-launch-guard.mjs"
import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { testScratch } from "./lib/test-scratch.mjs"

const MINUTE = 60_000

if (!process.versions.electron) {
  const agy = process.env.MAKO_AGY
  if (!agy) {
    console.log("SKIP: set MAKO_AGY to an agy executable (1.5.22 or later)")
    process.exit(0)
  }
  const root = testScratch("mako-agy-stall-")
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "mako-agy-stall", main: fileURLToPath(import.meta.url) }))
  // A scratch home per scenario, a made-up key and file storage: agy reads no keychain item and no account of the person's.
  const env = {
    PATH: `${dirname(agy)}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(root, "home"), TMPDIR: process.env.TMPDIR ?? "/tmp",
    MAKO_AGY_STALL_ROOT: root, MAKO_REPO: resolve("."), MAKO_AGY_STALL_OUT: process.env.MAKO_AGY_STALL_OUT ?? "",
    GEMINI_API_KEY: "scripted-key", SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0", AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  }
  const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
  const deadline = setTimeout(() => child.kill("SIGTERM"), 14 * MINUTE)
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

/**
 * Gemini's streamGenerateContent, scripted: each request for the main model takes the next step. A step that `stalls`
 * streams its thinking and then nothing, until the request is closed. Every main request's person messages are kept.
 */
function scriptedGemini(steps) {
  let step = 0
  const requests = []
  const chunk = (parts, finish) => "data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts }, index: 0, ...finish && { finishReason: finish } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } }) + "\r\n\r\n"
  const server = createServer((request, response) => {
    let body = ""
    request.on("data", (data) => { body += data })
    request.on("end", async () => {
      if (/lite/.test(request.url ?? "")) {
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.end(chunk([{ text: "A title" }], "STOP"))
        return
      }
      let contents = []
      try { contents = JSON.parse(body).contents ?? [] } catch { /* kept empty */ }
      const said = contents.filter((content) => content.role === "user").flatMap((content) => content.parts.flatMap((part) => part.text ? [part.text] : []))
      const answered = contents.some((content) => content.parts?.some((part) => part.functionResponse))
      const next = steps[step++] ?? { text: "Done." }
      const seen = { at: performance.now(), step: step - 1, said, answered, contents: contents.length, closed: false }
      requests.push(seen)
      response.writeHead(200, { "content-type": "text/event-stream" })
      for (const thought of next.thought ?? []) response.write(chunk([{ text: thought, thought: true }]))
      if (next.stalls) {
        response.on("close", () => { seen.closed = performance.now() })
        return
      }
      response.end(chunk([...next.text ? [{ text: next.text }] : [], ...next.call ? [{ functionCall: next.call }] : []], "STOP"))
    })
  })
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, requests })))
}

async function check() {
  const { app } = await import("electron")
  const root = process.env.MAKO_AGY_STALL_ROOT
  const repo = process.env.MAKO_REPO
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const { NativeStores } = await import(join(repo, "packages/sessions/dist/read-only-sqlite.js"))
  const { AntigravityProvider } = await import(join(repo, "packages/sessions/dist/index.js"))
  const { MODEL_STALLED, MODEL_STALL_PROMPT } = await import(join(repo, "packages/sessions/dist/events.js"))
  const { createHarnessHost, detachedHarnessContext } = await import(join(repo, "packages/host/dist/harnesses/harness-host.js"))
  const { antigravityAcp } = await import(join(repo, "packages/host/dist/harnesses/antigravity/acp.js"))
  const { createAcpEngine } = await import(join(repo, "packages/host/dist/harnesses/acp.js"))
  const { ProviderLaunchTrace } = await import(join(repo, "packages/host/dist/harnesses/provider-launch.js"))
  const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))

  /** One conversation: its own home and endpoint, one prompt, until the turn ends. */
  async function run(label, steps, { source = antigravityAcp, prompt, during, limitMs } = {}) {
    const home = join(root, label)
    const work = join(home, "work")
    mkdirSync(work, { recursive: true })
    const { server, requests } = await scriptedGemini(steps)
    const env = { ...withoutAccounts(process.env), HOME: home, GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${server.address().port}` }
    const acp = createAcpEngine(source, { processes: providerHost.discovery, servesMcp: () => false, appRoot: repo, approvalRoot: join(root, "approvals", label) })
    const id = randomUUID()
    const events = []
    const at = () => performance.now()
    await acp.start(work, {
      conversationId: id, modeId: "access:full",
      emit: (event) => events.push({ at: at(), event }),
      mcpSnapshot: async () => ({ cwd: work, generatedAt: Date.now(), servers: [], providers: [] }),
      accountLaunch: { env, account: { name: "default" }, selection: { kind: "unavailable" } },
      observeUsage: () => undefined,
      trace: new ProviderLaunchTrace({ provider: "antigravity", conversation: id }),
    })
    const session = () => events.findLast(({ event }) => event.type === "live-session")?.event.session
    const sent = at()
    await acp.prompt(id, prompt, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const steered = during ? during({ acp, id, session, requests }) : undefined
    for (;;) {
      await delay(250)
      const ended = events.find(({ event, at: when }) => when > sent && event.type === "live-session" && (event.session.status === "ready" || event.session.status === "failed"))
      if (ended) break
      if (at() - sent > limitMs) throw new Error(`${label}: the turn never ended; status ${session()?.status}`)
    }
    await steered
    const state = session()
    const nativeId = state.nativeId
    await acp.close(id)
    server.close()
    const updates = events.filter(({ at: when, event }) => when >= sent && event.type === "live-update").map(({ at: when, event }) => ({ at: when - sent, update: event.update }))
    const markers = updates.filter(({ update }) => update.kind === "event")
    const users = updates.filter(({ update }) => update.kind === "user").map(({ update }) => update.text)
    const texts = updates.filter(({ update }) => update.kind === "text").map(({ update }) => update.text).join("")
    const tools = updates.filter(({ update }) => update.kind === "tool-update" && update.output).map(({ update }) => update.output)
    const ended = events.findLast(({ event }) => event.type === "live-session").at - sent
    // Read back from agy's own store, as the Thread reads it once the session is closed.
    const stores = new NativeStores(false)
    const provider = new AntigravityProvider(stores, join(home, ".gemini"))
    const saved = await provider.read(join(home, ".gemini", "mako-antigravity-key", "conversations", nativeId + ".db"))
    return {
      label, status: state.status, lastStop: state.lastStop, error: state.error, failure: state.failureEvidence?.kind, endedMs: Math.round(ended),
      markers: markers.map(({ at: when, update }) => `${(when / 1000).toFixed(1)}s ${update.label}${update.detail ? ` · ${update.detail}` : ""}`),
      users, texts, tools,
      requests: requests.map((request) => ({ at: ((request.at - sent) / 1000).toFixed(1) + "s", step: request.step, contents: request.contents, answered: request.answered, said: request.said.map((text) => text.replace(/^<USER_REQUEST>\n/, "").slice(0, 60)), closed: request.closed ? ((request.closed - sent) / 1000).toFixed(1) + "s" : undefined })),
      saved: saved?.entries.flatMap((entry) => entry.type === "user" ? [`user: ${entry.text.slice(0, 60)}`] : entry.type === "event" ? [`event: ${entry.label}${entry.detail ? ` · ${entry.detail}` : ""}`] : entry.type === "text" ? [`text: ${entry.text.slice(0, 60)}`] : entry.type === "tool" ? [`tool: ${entry.name}`] : []),
      workKept: existsSync(join(work, "work.txt")) ? readFileSync(join(work, "work.txt"), "utf8").trim() : undefined,
    }
  }

  const write = { name: "run_command", args: { CommandLine: "echo WORK-DONE > work.txt && echo ok", WaitMsBeforeAsync: 5000, toolSummary: "Write work" } }
  const hang = { thought: ["**Thinking** about the next step. "], stalls: true }
  const steer = "STEER: use blue for the button"
  const [stall, steered, command, capped] = await Promise.all([
    run("stall", [{ call: write }, hang, { text: "Recovered after the stall." }], { prompt: "Write the work, then think.", limitMs: 8 * MINUTE }),
    run("steer", [{ call: write }, hang, { text: "Using blue, as you asked." }], {
      prompt: "Write the work, then think.", limitMs: 8 * MINUTE,
      // Thirty seconds into the stall the person writes into the turn.
      during: async ({ acp, id, session, requests }) => {
        while (requests.length < 2) await delay(200)
        await delay(30_000)
        const result = await acp.steer(id, { id: randomUUID(), expectedRunId: session().nativeRunId, text: steer, attachments: [] })
        assert.equal(result.kind, "accepted", "the stalled turn took the person's message")
      },
    }),
    run("command", [{ call: { name: "run_command", args: { CommandLine: "sleep 330; echo LONG-DONE", WaitMsBeforeAsync: 60_000, toolSummary: "Long silent check" } } }, { text: "Started the long check." }, { text: "The long check finished." }],
      { prompt: "Run the long silent check.", limitMs: 9 * MINUTE }),
    run("capped", [{ call: write }, hang, hang, hang, { text: "never reached" }], {
      prompt: "Write the work, then think.", limitMs: 4 * MINUTE,
      source: { ...antigravityAcp, stallRecovery: { ...antigravityAcp.stallRecovery, afterMs: 20_000, retries: 2 } },
    }),
  ])
  const all = { stall, steered, command, capped }
  for (const summary of Object.values(all)) console.log(JSON.stringify(summary, null, 1))
  if (process.env.MAKO_AGY_STALL_OUT) writeFileSync(process.env.MAKO_AGY_STALL_OUT, JSON.stringify(all, null, 1))

  const recovered = (summary) => {
    const hung = summary.requests.find((request) => request.step === 1)
    const resumed = summary.requests.find((request) => request.step === 2)
    assert.ok(hung?.closed, `${summary.label}: the hung request was closed`)
    assert.ok(Number.parseFloat(hung.closed) - Number.parseFloat(hung.at) >= 4 * 60 - 1, `${summary.label}: not before four silent minutes (${hung.at} → ${hung.closed})`)
    assert.ok(Number.parseFloat(hung.closed) - Number.parseFloat(hung.at) < 4 * 60 + 15, `${summary.label}: and soon after them`)
    assert.ok(resumed?.answered, `${summary.label}: the request it carried on with holds the work before the stall`)
    assert.equal(summary.status, "ready")
    assert.equal(summary.lastStop, "end_turn")
    assert.equal(summary.workKept, "WORK-DONE")
    assert.deepEqual(summary.markers.map((line) => line.replace(/^[\d.]+s /, "")), [`${MODEL_STALLED} · retrying`], `${summary.label}: one quiet line`)
    assert.ok(!summary.users.some((text) => text === MODEL_STALL_PROMPT), `${summary.label}: Mako's resume never reads as the person's words`)
    assert.ok(summary.saved.includes(`event: ${MODEL_STALLED} · retried`) && !summary.saved.some((line) => line.startsWith("user: The model request")), `${summary.label}: nor read back from agy's store`)
    return resumed
  }
  recovered(stall)
  assert.match(stall.texts, /Recovered after the stall\./)
  // The steer is in the request the turn carried on with, the person's newest words before Mako's resume: agy kept it
  // in the session as it arrived.
  const heard = recovered(steered).said
  assert.ok(heard.at(-2)?.startsWith(steer.slice(0, 20)) && heard.at(-1)?.startsWith(MODEL_STALL_PROMPT.slice(0, 20)), `the person's message reached the model (${JSON.stringify(heard)})`)
  assert.ok(!stall.requests[2].said.some((text) => text.startsWith("STEER")))
  assert.equal(command.status, "ready")
  assert.deepEqual(command.markers, [], "a command silent for 5.5 minutes is never a stall")
  assert.ok(command.tools.some((output) => output.includes("LONG-DONE")), "and it ran to its end")
  assert.equal(capped.status, "failed")
  assert.equal(capped.failure, "network", "out of retries, the turn failed as a dropped connection, which offers to continue it")
  assert.match(capped.error ?? "", new RegExp(`^${MODEL_STALLED}`))
  assert.deepEqual(capped.markers.map((line) => line.replace(/^[\d.]+s /, "")), [`${MODEL_STALLED} · retrying`, `${MODEL_STALLED} · retrying`, `Retried 2 times · ${MODEL_STALLED}`])
  assert.equal(capped.requests.filter((request) => request.closed).length, 3, "each hung request was closed")
  assert.ok(!capped.saved.some((line) => line.startsWith("event: Recovered")), "read back, no cancel reads as a retry")
  console.log(`PASS: a 6-minute stall carried on at ${stall.requests[1].closed} (turn ended ${(stall.endedMs / 1000).toFixed(1)}s); a steer sent in the stall reached the request after it; a 5.5-minute silent command ran to its end untouched; retries capped at 2, then the turn failed (${capped.failure})`)
}
