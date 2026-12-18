import { registeredHarnessIds } from "./registered-harnesses.ts"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { hostLifecycle } from "@mako/host/base/host-lifecycle"
import { HostCallLifetime } from "@mako/host/transport/call-lifetime"
import { HostMethods } from "@mako/host/transport/methods"
import { HostStopping, HostStoppingError } from "@mako/host/base/host-stopping"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { runtimeFailure, runtimeFailureError } from "@mako/host/contracts/runtime"
import { waitsFor } from "../src/state/delivery-policy"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { gatewayHostCalls, sendWithRepeats } from "@mako/host/contracts/gateway-host-calls"
import { decodeRuntimeValue, encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import { stoppedCallError, HostCallRefusedError } from "@mako/host/transport/call-lifetime"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { SessionMemory } from "@mako/host/threads/session-memory"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const tick = () => new Promise<void>(done => setImmediate(done))

// Every stop joins the first: cleanup runs once and the process ends once.
const cleanup = deferred()
let cleaned = 0, quits = 0
const host = hostLifecycle({
  cleanup: () => { cleaned++; return cleanup.promise },
  exit: () => { quits++ }, log() {}, failed: async error => { throw error },
})
const first = host.stop({ kind: "request", action: "quit" })
assert.equal(host.stop({ kind: "signal", signal: "SIGTERM" }), first, "A later stop joins the first")
await tick(); await tick()
assert.equal(cleaned, 1); assert.equal(quits, 0, "The process ends only after cleanup")
cleanup.resolve(); await first
assert.equal(quits, 1)
assert.deepEqual(host.state(), { kind: "stopped", reason: { kind: "request", action: "quit" }, code: 0 })

// A boot/read started before shutdown can still use its store until it drains.
const lifetime = new HostCallLifetime(), reading = deferred()
let storeOpen = true, completed = false
const read = lifetime.run(async () => { await reading.promise; assert.ok(storeOpen); completed = true })
const drained = lifetime.close().then(() => { storeOpen = false })
await assert.rejects(lifetime.run(async () => { throw Error("must not start") }), /host is stopping/)
await tick(); assert.equal(storeOpen, true)
reading.resolve(); await read; await drained
assert.equal(completed, true); assert.equal(storeOpen, false)

// A person's message sent while the host stops is a disconnect to its client, never a refusal: the outbox keeps it.
// One refused before admission can be sent again. An interrupted one needs a receipt.
{
  const stopping = new HostStopping()
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork, stopping })
  const answering = deferred()
  const ran: string[] = []
  // SAFETY: the table parses this call's arguments with its generated schema before the handler runs; the fixture reads
  // only the request ID, a string there, and answers nothing the caller reads.
  methods.handle("mako:live-prompt", (async (_id: string, requestId: string) => {
    ran.push(requestId)
    if (requestId === "under-way") await new Promise<never>((_resolve, reject) => stopping.signal.addEventListener("abort", () => reject(stopping.signal.reason), { once: true }))
    answering.resolve()
    return null
  }) as never)
  const heard = async (call: Promise<unknown>) => {
    const error = await call.then(() => undefined, (caught: Error) => caught)
    assert.ok(error instanceof RuntimeDisconnectedError, `a disconnect, not ${String(error)}`)
    const client = runtimeFailureError(runtimeFailure(error))
    assert.ok(client instanceof RuntimeDisconnectedError, `the client hears a disconnect, not ${client.name}`)
    return { unconfirmed: client.unconfirmed, outbox: waitsFor(client) }
  }
  const underWay = methods.invoke("mako:live-prompt", ["c", "under-way", "the long one"])
  await tick()
  const drained = methods.close()
  assert.deepEqual(await heard(methods.invoke("mako:live-prompt", ["c", "after-close", "sent as Mako quits"])), { unconfirmed: false, outbox: "Waiting for Mako to reconnect" }, "refused as the host stops: it never ran, and waits")
  assert.ok(!ran.includes("after-close"), "it never ran")
  await stopping.stop().catch(() => {})
  assert.deepEqual(await heard(underWay), { unconfirmed: true, outbox: "Waiting for Mako to reconnect" }, "cut by the stop: check its receipt")
  await drained
}

// Work that says what the stop means for it keeps its words: an unfinished sign-in is "Mako quit before sign-in
// finished; sign in again.", a refusal its caller shows, never a disconnect a repeat would answer differently.
{
  const stopping = new HostStopping()
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork, stopping })
  methods.handle("mako:account-login-wait", async () => {
    throw new HostStoppingError("Mako quit before sign-in finished; sign in again.")
  })
  const error = await methods.invoke("mako:account-login-wait", ["login"]).then(() => undefined, (caught: Error) => caught)
  assert.ok(error && !(error instanceof RuntimeDisconnectedError), `its own words, not a disconnect: ${String(error)}`)
  const client = runtimeFailureError(runtimeFailure(error))
  assert.match(client.message, /Mako quit before sign-in finished; sign in again/)
  assert.ok(!(client instanceof RuntimeDisconnectedError), "the client hears the words, not a reconnect")
  assert.equal(waitsFor(client), undefined, "and shows them: nothing waits to send it again")
}

// The gateway never heard whether the stopping host admitted the prompt. A fork can safely
// repeat under its own ID, but only a receipt can settle the prompt.
{
  const gateway = createFakeGateway()
  let stopping = true
  const prompt = deferred(), fork = deferred()
  const ran: string[] = []
  const invoke = async (channel: string) => {
    if (stopping) {
      if (channel === "mako:live-prompt") prompt.resolve()
      if (channel === "mako:live-fork") fork.resolve()
      throw stoppedCallError(new HostCallRefusedError())
    }
    ran.push(channel)
    return encodeRuntimeValue("taken")
  }
  const mac = { runtimeId: "mac", build: "shutdown", invoke }
  const actor = { kind: "client" as const, client: "web" as const, deviceId: "phone" }
  const phone = gatewayHostCalls(await gateway.connectClient(actor), { runtimeId: "mac", actor, history: false })
  let served = await serveHostThroughGateway(await gateway.connectRuntime(), mac)
  const began = Date.now()
  const how = { conversationId: "c", runtime: "mac" }
  const sent = sendWithRepeats("mako:live-prompt", phone.call("mako:live-prompt", ["c", "sent-as-it-stops", "hello"]), how)
  const unknown = assert.rejects(sent, (error) => error instanceof RuntimeDisconnectedError && error.unconfirmed)
  const branch = { id: randomUUID(), provider: "test", point: { kind: "run", requestId: "original" } }
  const repeatable = sendWithRepeats("mako:live-fork", phone.call("mako:live-fork", ["c", branch]), how)
  await Promise.all([prompt.promise, fork.promise])
  served.close()
  stopping = false
  served = await serveHostThroughGateway(await gateway.connectRuntime(), mac)
  await unknown
  assert.equal(decodeRuntimeValue(await repeatable), "taken", "the next host takes the fork")
  assert.deepEqual(ran, ["mako:live-fork"], "one fork and no prompt replay")
  assert.ok(Date.now() - began < 5_000, `within a repeat or two, not the whole schedule: ${Date.now() - began} ms`)
  served.close()
}

// Every adapter uses the same awaited close -> ownership-release boundary.
for (const provider of [...registeredHarnessIds(), "future"]) {
  const root = mkdtempSync(join(tmpdir(), "mako-shutdown-")), nativeId = randomUUID()
  const memory = new SessionMemory(join(root, "memory.sqlite"), { pid: process.pid, startedAt: Date.now(), label: "shutdown fixture" })
  const close = deferred(), revoke = deferred()
  let closes = 0, finished = false
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    resume: fixtureResume(),
    provider, approvalEvidence: { kind: "submission-only", reason: "shutdown fixture" },
    launchEnvironment: { kind: "unavailable", reason: "shutdown fixture" },
    nativeIdentity: { kind: "unavailable", reason: "shutdown fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "shutdown fixture", feedback: { kind: "next-message", reason: "shutdown fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "shutdown fixture" },
    turnRecovery: { kind: "manual", reason: "shutdown fixture" },
    available: () => true,
    start: async (cwd, options) => ({ id: options.conversationId, harness: provider, cwd, nativeId, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }),
    prompt: async () => {}, permission: async () => {}, cancel: async () => {},
    close: async () => { closes++; await close.promise },
    setMode: async () => {},
  }
  const owner = new LiveConversations({ root, appPath: root, memory, driver: () => driver, history: async () => null, emit() {}, revokeTools: () => revoke.promise })
  try {
    const conversationId = randomUUID()
    await owner.start(provider, root, { conversationId })
    const deadline = Date.now() + 2000
    while (owner.snapshot(conversationId)?.session.status !== "ready") {
      assert.ok(Date.now() < deadline, "Fixture startup deadline")
      await tick()
    }
    assert.ok(memory.owns(provider, nativeId, conversationId))
    const stopped = owner.stop()
    assert.equal(owner.stop(), stopped, "Repeated quit must join one shutdown")
    void stopped.then(() => { finished = true })
    await tick(); assert.equal(closes, 1); assert.equal(finished, false)
    close.resolve(); await tick()
    assert.equal(memory.owns(provider, nativeId, conversationId), false)
    assert.equal(finished, false, "Tool revocation must finish before store close")
    revoke.resolve(); await stopped
    memory.close()
    console.log(`${provider}: provider close, ownership release and tool revocation drained before store close`)
  } finally { close.resolve(); revoke.resolve(); await owner.stop(); rmSync(root, { recursive: true, force: true }) }
}
console.log("Repeated stops, in-flight calls and shutdown admission passed")
