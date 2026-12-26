// Runs the real agy through Mako's ACP driver, in a scratch home, against a scripted Gemini endpoint, and measures
// what the window would draw while the turn works where agy says nothing on the wire: a command it left running in
// the background, and its retries of a refused model request. Prints each visible event's time and the longest gap
// between them, with Mako reading agy's own files (`liveFiles`) and without.
//
//   MAKO_AGY=/path/to/agy node scripts/prove-antigravity-live.mjs        (agy 1.5.19 or later; no account is used)
//
// Needs `npx tsgo -b packages/host` first: it loads the host from its dist.
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { testScratch } from "./lib/test-scratch.mjs"

const RETRY_DELAY_S = 6
const COMMAND_S = 16

if (!process.versions.electron) {
  const agy = process.env.MAKO_AGY
  if (!agy) {
    console.log("SKIP: set MAKO_AGY to an agy executable (1.5.19 or later)")
    process.exit(0)
  }
  const root = testScratch("mako-agy-live-")
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "mako-agy-live", main: fileURLToPath(import.meta.url) }))
  const home = join(root, "home")
  mkdirSync(join(home, "work"), { recursive: true })
  // A scratch home, a made-up key and file storage: agy reads no keychain item and no account of the person's.
  const env = {
    PATH: `${dirname(agy)}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, TMPDIR: process.env.TMPDIR ?? "/tmp",
    MAKO_AGY_LIVE_ROOT: root, MAKO_REPO: resolve("."), MAKO_AGY_LIVE_OUT: process.env.MAKO_AGY_LIVE_OUT ?? "",
    GEMINI_API_KEY: "scripted-key", SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0", AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  }
  const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
  const deadline = setTimeout(() => child.kill("SIGTERM"), 240_000)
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

/** Gemini's streamGenerateContent, scripted: each request for the main model takes the next step. */
function scriptedGemini(steps) {
  let step = 0
  const chunk = (parts, finish) => "data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts }, index: 0, ...finish && { finishReason: finish } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } }) + "\r\n\r\n"
  const server = createServer((request, response) => {
    request.resume()
    request.on("end", async () => {
      if (/lite/.test(request.url ?? "")) {
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.end(chunk([{ text: "A title" }], "STOP"))
        return
      }
      const next = steps[step++] ?? { text: "Done." }
      if (next.fail) {
        response.writeHead(next.fail.status, { "content-type": "application/json" })
        response.end(JSON.stringify(next.fail.body))
        return
      }
      response.writeHead(200, { "content-type": "text/event-stream" })
      for (const thought of next.thought ?? []) {
        response.write(chunk([{ text: thought, thought: true }]))
        await delay(300)
      }
      response.end(chunk([...next.text ? [{ text: next.text }] : [], ...next.call ? [{ functionCall: next.call }] : []], "STOP"))
    })
  })
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)))
}

const quota = (retryDelay) => ({ fail: { status: 429, body: { error: { code: 429, message: "You exceeded your current quota.", status: "RESOURCE_EXHAUSTED",
  details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }] } } } })

async function check() {
  const { app } = await import("electron")
  const root = process.env.MAKO_AGY_LIVE_ROOT
  const repo = process.env.MAKO_REPO
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const { NativeStores } = await import(join(repo, "packages/sessions/dist/read-only-sqlite.js"))
  const { createHarnessHost, detachedHarnessContext } = await import(join(repo, "packages/host/dist/harnesses/harness-host.js"))
  const { antigravityAcp } = await import(join(repo, "packages/host/dist/harnesses/antigravity/acp.js"))
  const { createAcpEngine } = await import(join(repo, "packages/host/dist/harnesses/acp.js"))
  const { ProviderLaunchTrace } = await import(join(repo, "packages/host/dist/harnesses/provider-launch.js"))
  const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
  const work = join(process.env.HOME, "work")

  async function run(label, source) {
    const server = await scriptedGemini([
      { thought: ["**Planning**\n\nRun the long check. "], call: { name: "run_command", args: { CommandLine: `for i in $(seq 1 ${COMMAND_S}); do echo "line $i"; sleep 1; done`, WaitMsBeforeAsync: 2000, toolSummary: "Long check" } } },
      quota(`${RETRY_DELAY_S}s`), quota(`${RETRY_DELAY_S}s`),
      { text: "All done." },
    ])
    const env = { ...process.env, GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${server.address().port}` }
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
    await acp.prompt(id, "Run the long check.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    for (let waited = 0; ; waited += 100) {
      await delay(100)
      if (events.some(({ event, at: when }) => when > sent && event.type === "live-session" && event.session.status === "ready")) break
      if (waited > 120_000) throw new Error(`${label}: the turn never ended; status ${session()?.status}`)
    }
    await acp.close(id)
    server.close()
    // What the window draws: content updates, and the turn's own activity (a retry it waits on).
    const visible = events.filter(({ at: when, event }) => when >= sent && (
      ((event.type === "live-update" || event.type === "live-updates") && (event.update ? [event.update] : event.updates).some((update) => ["text", "thinking", "tool", "tool-update"].includes(update.kind))) ||
      (event.type === "live-activity" && event.activity)))
    const times = [sent, ...visible.map(({ at: when }) => when)]
    const gaps = times.slice(1).map((time, index) => time - times[index])
    const outputs = visible.flatMap(({ event }) => event.type === "live-update" && event.update.kind === "tool-update" && event.update.output && !event.update.status ? [event.update.output] : [])
    const retries = visible.flatMap(({ event }) => event.type === "live-activity" ? [event.activity] : [])
    const summary = {
      label,
      firstVisibleMs: Math.round(gaps[0] ?? Infinity),
      maxGapMs: Math.round(Math.max(...gaps)),
      turnMs: Math.round(times.at(-1) - sent),
      liveOutputs: outputs.length,
      lastLiveOutput: outputs.at(-1)?.trim().split("\n").at(-1),
      retries: retries.map((retry) => `${retry.kind} attempt ${retry.attempt}: ${retry.reason}`),
      timeline: visible.map(({ at: when, event }) => `${((when - sent) / 1000).toFixed(1)}s ${event.type === "live-activity" ? `activity ${event.activity.kind}` : (event.update ? [event.update] : event.updates).map((update) => `${update.kind}${update.status ? ":" + update.status : ""}`).join(",")}`),
    }
    console.log(JSON.stringify(summary, null, 1))
    return summary
  }

  const before = await run("before (ACP alone)", { ...antigravityAcp, liveFiles: undefined })
  const after = await run("after (with agy's own files)", antigravityAcp)
  if (process.env.MAKO_AGY_LIVE_OUT) writeFileSync(process.env.MAKO_AGY_LIVE_OUT, JSON.stringify({ before, after }, null, 1))
  assert.ok(after.liveOutputs >= COMMAND_S / 2, `the command's output streamed while it ran (${after.liveOutputs} reads)`)
  assert.ok(after.retries.some((retry) => /\(429 RESOURCE_EXHAUSTED\)/.test(retry)), "the window said agy was retrying a refused request, and why")
  assert.ok(after.maxGapMs < before.maxGapMs / 2, `the longest silence shrank (${before.maxGapMs} ms → ${after.maxGapMs} ms)`)
  console.log(`PASS: agy's silent work shows: longest gap ${before.maxGapMs} ms → ${after.maxGapMs} ms, ${after.liveOutputs} live output reads, ${after.retries.length} retry notices`)
}
