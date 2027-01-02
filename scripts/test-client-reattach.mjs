// Run with tsx after build:electron. The host and model have no sign-in or production profile.
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { request as post } from "node:http"
import { WindowShutdown } from "@mako/host/application/window-shutdown"
import { encodeRuntimeCall } from "@mako/host/contracts/runtime"
import { runtimeConnection } from "@mako/host/transport/pipe"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { invokeRuntime, subscribeRuntime } from "@mako/host/transport/connection"
import { runtimeEventLine } from "@mako/host/contracts/runtime-value"
import { readRunEventCursor, runEventsAfter } from "@mako/protocol/run-events"
import { startDevHost } from "./lib/dev-host.mjs"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"

// A fresh renderer store for each open, with only its localStorage persisted.
if (process.argv[2] === "draft") {
  const [, , , phase, file, key] = process.argv
  const saved = new Map(phase === "save" ? [] : JSON.parse(readFileSync(file, "utf8")))
  Object.defineProperty(globalThis, "localStorage", { value: {
    getItem: k => saved.get(k) ?? null,
    setItem: (k, v) => saved.set(k, v),
    removeItem: k => saved.delete(k),
  } })
  const { draftsWriter, rememberDraft, draftText } = await import("../src/state/drafts.ts")
  const { assertDraftsSaved } = await import("../src/lib/draft-persistence.ts")
  await draftsWriter
  if (phase === "save") {
    rememberDraft(key, "unsent words")
    assertDraftsSaved()
    writeFileSync(file, JSON.stringify([...saved]))
  } else assert.equal(draftText(key), "unsent words")
  process.exit(0)
}

const id = randomUUID()
const request = randomUUID()
const port = Number(process.env.MAKO_THREAD_PORT ?? 0)
const model = await scriptedModel({
  port: port && port + 5, answers: SCRIPTED_GETS,
  reply(text) {
    if (text.includes("Stop control")) return { call: { id: "call_stop", name: "Bash", arguments: { command: "echo unexpected >> approved.txt", description: "Stop this" } } }
    if (text.includes("call_write")) return { text: "Write complete." }
    return { text: "Writing.", call: { id: "call_write", name: "Bash", arguments: { command: "echo once >> approved.txt", description: "Append one line" } } }
  },
})
const streams = new Set()
let host
async function until(read) {
  for (const deadline = Date.now() + 45000; Date.now() < deadline; await delay(50)) {
    const value = await read()
    if (value) return value
  }
  throw new Error("Timed out waiting for " + read.name)
}

async function connect(role) {
  const client = randomUUID()
  const ready = Promise.withResolvers()
  const log = []
  const close = subscribeRuntime(host.socket, client, packet => {
    if (packet.channel === "ready") ready.resolve(packet.runtime)
    else if (packet.conversation === id && packet.type === "live-batch")
      log.push({ seq: log.length + 1, at: new Date().toISOString(), text: runtimeEventLine("event", packet).trimEnd() })
  }, end => assert.fail(end.why), { role, history: true })
  streams.add(close)
  const timeout = setTimeout(() => ready.reject(Error("No runtime greeting")), 15000)
  const info = await ready.promise.finally(() => clearTimeout(timeout))
  assert.equal(info.instanceId, host.started.info.instanceId)
  assert.equal(info.pid, host.pid)
  return { client, log, close, call: (channel, ...args) => invokeRuntime(host.socket, client, "mako:" + channel, args) }
}

async function dropReply(client, channel, args) {
  await new Promise((resolve, reject) => {
    const rpc = post({ ...runtimeConnection(host.socket), agent: false, path: "/rpc", method: "POST",
      headers: { "x-mako-window": client, "content-type": "application/json" },
    }, response => {
      response.destroy()
      if (response.statusCode === 200) resolve()
      else reject(Error("Unexpected RPC status " + response.statusCode))
    })
    rpc.setTimeout(45000, () => rpc.destroy(Error("No RPC response")))
    rpc.on("error", reject)
    rpc.end(encodeRuntimeCall(channel, args))
  })
}

try {
  const extra = {
    MAKO_SEALED: "1", MAKO_HARNESS_BUILDS: "none",
    ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "reattach-test",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ...(port && { MAKO_CONVERSATION_MCP_PORT: String(port + 6), MAKO_DESK_BROWSER_PORT: String(port + 7), MAKO_RUNTIME_CONTROL_PORT: String(port + 8) }),
  }
  host = await startDevHost({ name: randomUUID(), extra, async prepare(paths) {
    mkdirSync(join(paths.home, "project"), { recursive: true })
    extra.CLAUDE_CONFIG_DIR = join(paths.home, ".claude")
    await pointAt("claude", paths, model.url, extra, "reattach-test")
  } })
  const witness = await connect("observer")
  const first = await connect("window")
  const project = join(host.paths.home, "project")
  const settings = await first.call("conversation-settings")
  await first.call("conversation-settings-set", { ...settings, continueAfterRestart: false })
  assert.equal((await first.call("conversation-settings")).continueAfterRestart, false)
  await dropReply(first.client, "mako:live-start", ["claude", project, {
    conversationId: id, modeId: "default", title: "Reattach proof",
    initialRequest: { id: request, text: "Write a line.", attachments: [] },
  }])
  async function pending() {
    const snapshot = await first.call("live-snapshot", id)
    if (snapshot?.requests.some(r => r.status === "failed")) throw Error(snapshot.requests[0].error)
    return snapshot?.permissions.length && snapshot
  }
  const before = await until(pending)
  assert.equal(before.permissions.length, 1)
  assert.equal(before.requests.length, 1)
  const receipt = before.requests[0].nativeDelivery
  assert.equal(receipt.evidence.kind, "accepted")
  assert.equal(before.requests[0].id, request)
  assert.ok(!existsSync(join(project, "approved.txt")))
  // The same host can run unrelated one-shot work. Count every child owned by this conversation.
  const children = () => JSON.parse(readFileSync(join(host.paths.data, "runtime", "provider-children.json"))).children.filter(child => child.owner === id)
  const [provider] = children()
  assert.ok(provider)
  assert.equal(provider.kind, "claude:sdk")
  assert.equal(provider.host, host.pid)
  assert.equal(children().length, 1)
  const draft = phase => execFileSync(process.execPath, [...process.execArgv, process.argv[1], "draft", phase, join(host.paths.root, "draft.json"), id])
  await until(function firstCaughtUp() { return first.log.length >= before.revision })
  const gate = new WindowShutdown(50)
  await assert.rejects(gate.request([first.client], token => gate.acknowledge(token, "other")), /could not save/)
  const saving = new WindowShutdown()
  await saving.request([first.client], token => {
    draft("save")
    saving.acknowledge(token, first.client)
  })
  first.close()
  const second = await connect("window")
  draft("open")
  const after = await second.call("live-snapshot", id)
  assert.equal(after.epoch, before.epoch)
  assert.ok(after.revision >= before.revision)
  assert.deepEqual(after.permissions, before.permissions)
  assert.deepEqual(after.requests[0].nativeDelivery, receipt)
  assert.deepEqual(children().map(c => c.pid), [provider.pid])
  process.kill(provider.pid, 0)
  assert.equal(after.requests.length, 1)
  const [card] = after.permissions
  const allow = card.options.find(o => o.kind === "allow_once")
  assert.ok(allow)

  // Discard the answer at the HTTP boundary. Recover from the snapshot without resending.
  second.close()
  await dropReply(second.client, "mako:live-permission", [id, card.id, { kind: "choice", optionId: allow.optionId }])
  await until(async function completed() {
    const snapshot = await witness.call("live-snapshot", id)
    return snapshot.requests[0].status === "completed"
  })
  const third = await connect("window")
  const final = await third.call("live-snapshot", id)
  assert.equal(final.epoch, before.epoch)
  assert.ok(final.revision > after.revision)
  assert.equal(final.requests.length, 1)
  assert.equal(final.requests[0].status, "completed")
  assert.deepEqual(final.requests[0].nativeDelivery, receipt)
  assert.equal(final.permissions.length, 0)
  assert.deepEqual(children().map(c => c.pid), [provider.pid])
  assert.equal(final.requests[0].id, request)
  const lines = () => readFileSync(join(project, "approved.txt"), "utf8").trim()
  assert.equal(lines(), "once")
  const revisions = log => log.map(entry => JSON.parse(entry.text).payload.batch.revision)
  await until(function caughtUp() { return revisions(witness.log).at(-1) >= final.revision })
  const seen = revisions(witness.log)
  assert.deepEqual(seen, Array.from({ length: final.revision }, (_, i) => i + 1))
  assert.deepEqual(revisions(first.log), seen.slice(0, first.log.length))
  assert.ok(first.log.length >= before.revision)
  // Local /events has no replay cursor. Feed the uninterrupted observer's log to the
  // public projection independently, including cursors within a single batch.
  const events = runEventsAfter(witness.log, { after: 0, taken: 0 }, { run: id })
  for (const type of ["turn.started", "ask.opened", "ask.closed", "tool.completed", "turn.completed", "run.result"])
    assert.equal(events.filter(e => e.event.type === type).length, 1, type)
  assert.ok(events.some(e => e.id.includes(":")))
  for (const [i, e] of events.entries())
    assert.deepEqual(runEventsAfter(witness.log, readRunEventCursor(e.id), { run: id }), events.slice(i + 1))
  console.log("PASS same host and provider, saved draft, one accepted attempt and one result", seen.length, "revisions,", events.length, "projected cursors")

  const stop = randomUUID()
  await third.call("live-prompt", id, stop, "Stop control", [])
  await until(async function askedAgain() {
    const snapshot = await third.call("live-snapshot", id)
    return snapshot.permissions.length === 1
  })
  await third.call("live-cancel", id)
  third.close()
  const fourth = await connect("window")
  const stopped = await until(async function interrupted() {
    const snapshot = await fourth.call("live-snapshot", id)
    return !snapshot.permissions.length && snapshot.requests.at(-1).status === "interrupted" && snapshot
  })
  assert.equal(stopped.requests.at(-1).interruption.reason, "stopped")
  assert.deepEqual(stopped.requests.map(r => r.id), [request, stop])
  assert.equal(lines(), "once")
  console.log("PASS explicit stop stayed interrupted across reconnect")
} finally {
  for (const close of streams) close()
  await host?.stop()
  await model.close()
}
