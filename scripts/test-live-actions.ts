import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { withHostClient } from "@mako/host/base/host-client"
import { nativeCheckpoint } from "@mako/host/harnesses/native-continuation"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import type { LiveActionInput } from "@mako/host/contracts/live-actions"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type {
  ProviderLiveDriver,
  ProviderSteerResult,
} from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const root = mkdtempSync(join(tmpdir(), "mako-live-actions-"))
const states = new Map<string, LiveSessionState>()
const sent: string[] = []
let steeringCalls = 0
let steeredImage: string | undefined
let compactionCalls = 0
let compactionId: string | undefined
let answer: () => Promise<ProviderSteerResult> = async () => ({
  kind: "accepted",
})
const driver: ProviderLiveDriver = {
  ...noCapabilities,
  resume: fixtureResume(),
  steering: { kind: "supported", hears: "at its next step", lands: "step", via: "Injected driver fixture", steer: async (id, input) => {
    steeringCalls++
    steeredImage = input.attachments[0]?.data
    assert.equal(input.expectedRunId, states.get(id)?.nativeRunId)
    return answer()
  } },
  launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
  planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
  turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
  provider: "fixture",
  available: () => true,
  async start(cwd, options) {
    const state: LiveSessionState = {
      id: options.conversationId,
      nativeId: "native-fixture",
      harness: "fixture",
      cwd,
      status: "ready",
      connection: "connected",
      modes: [],
      currentMode: null,
      configOptions: [],
    }
    states.set(state.id, state)
    return state
  },
  async prompt(id, text, _attachments, _settings, dispatch) {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    sent.push(text)
    const state = states.get(id)
    assert.ok(state)
    const running: LiveSessionState = {
      ...state,
      status: "running",
      nativeRunId: randomUUID(),
    }
    states.set(id, running)
    owner.observe({ type: "live-session", session: running })
  },
  compaction: { kind: "supported", async start(id, actionId) {
    compactionCalls++
    compactionId = actionId
    const state = states.get(id)
    assert.ok(state)
    const running: LiveSessionState = {
      ...state,
      status: "running",
      nativeRunId: randomUUID(),
    }
    states.set(id, running)
    owner.observe({ type: "live-session", session: running })
  } },
  async permission() {},
  async cancel() {},
  async setMode() {},
  close() {},
}
const dependencies = {
  root: join(root, "journals"),
  appPath: root,
  driver: () => driver,
  history: async () => null,
  emit: () => {},
}
let owner = new LiveConversations(dependencies)
const id = randomUUID()
async function connected(conversationId: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (owner.snapshot(conversationId)?.session.connection === "connected") return
    await delay(10)
  }
  assert.fail("Fixture provider did not connect")
}
function finish() {
  const state = states.get(id)
  assert.ok(state)
  const ready: LiveSessionState = { ...state, status: "ready" }
  states.set(id, ready)
  owner.observe({ type: "live-session", session: ready })
}
function steering(requestId: string): LiveActionInput {
  return {
    kind: "steer",
    id: randomUUID(),
    requestId,
    text: "Keep the existing API",
    attachments: [],
  }
}
try {
  await owner.start("fixture", root, { conversationId: id })
  await connected(id)
  const first = randomUUID()
  owner.submit(id, first, "first")
  const receipt = Promise.withResolvers<ProviderSteerResult>()
  answer = () => receipt.promise
  const input = steering(first)
  const pending = owner.act(id, input)
  assert.equal(steeringCalls, 1)
  assert.equal((await owner.act(id, input)).state.kind, "dispatching")
  assert.equal(steeringCalls, 1, "double-click never writes twice")
  await assert.rejects(
    owner.act(id, { ...input, kind: "compact" }),
    /different input/
  )
  const second = randomUUID()
  owner.submit(id, second, "second")
  finish()
  assert.deepEqual(
    sent,
    ["first"],
    "terminal event cannot drain a queue ahead of the steering receipt"
  )
  receipt.resolve({ kind: "accepted" })
  assert.equal((await pending).state.kind, "accepted")
  assert.deepEqual(sent, ["first", "second"])
  assert.equal(
    owner
      .snapshot(id)
      ?.blocks.filter(
        (block) => block.type === "user" && block.steeringFor === first
      ).length,
    1
  )
  assert.equal((await owner.act(id, input)).state.kind, "accepted")
  assert.equal((await owner.act(id, input)).sender, "person", "the receipt keeps who sent it, whatever its words say")
  assert.equal(steeringCalls, 1)
  console.log(
    "PASS: exact active turn, durable duplicate receipt, changed-ID rejection, and queue/receipt ordering"
  )

  const failed = steering(second)
  const commit = mock.method(LiveJournal.prototype, "commit", () => {
    throw new Error("disk full")
  })
  await assert.rejects(owner.act(id, failed), /disk full/)
  commit.mock.restore()
  assert.equal(steeringCalls, 1, "a failed intent save never dispatches")
  answer = async () => {
    throw new Error("response lost after write")
  }
  const uncertain = steering(second)
  assert.ok(uncertain.kind === "steer")
  const data = Buffer.alloc(2048, 19).toString("base64")
  uncertain.attachments.push({ name: "image.png", mimeType: "image/png", data })
  const lost = await withHostClient("gateway:desktop:fixture", async () => {
    await owner.holdAttachments(uncertain.id, uncertain.attachments)
    return owner.act(id, uncertain)
  })
  assert.equal(lost.state.kind, "uncertain")
  assert.equal(steeredImage, data)
  assert.ok(!JSON.stringify([lost, owner.snapshot(id)]).includes(data))
  assert.equal(steeringCalls, 2)
  await owner.stop()
  owner = new LiveConversations(dependencies)
  const reopened = await owner.act(id, uncertain)
  assert.equal(reopened.digest, lost.digest)
  assert.deepEqual(reopened.input, lost.input)
  assert.deepEqual(reopened.state, lost.state)
  assert.ok(!JSON.stringify(owner.snapshot(id)).includes(data))
  assert.equal(steeringCalls, 2, "restart cannot resend an uncertain action")
  const originalOutcome = owner.snapshot(id)?.control?.actions?.at(-1)?.state
  const failedAckSave = mock.method(LiveJournal.prototype, "commit", () => { throw new Error("acknowledgement disk full") })
  await assert.rejects(owner.acknowledgeAction(id, uncertain.id), /acknowledgement disk full/)
  failedAckSave.mock.restore()
  assert.deepEqual(owner.snapshot(id)?.control?.actions?.at(-1)?.state, originalOutcome,
    "failed acknowledgement persistence cannot dismiss the unknown outcome")
  await owner.acknowledgeAction(id, uncertain.id)
  const acknowledged = owner.snapshot(id)?.control?.actions?.at(-1)
  assert.equal(acknowledged?.state.kind, "acknowledged")
  assert.ok(acknowledged?.state.kind === "acknowledged" && acknowledged.state.receipt)
  assert.deepEqual(acknowledged.state.receipt.outcome, originalOutcome)
  await owner.acknowledgeAction(id, uncertain.id)
  assert.deepEqual(owner.snapshot(id)?.control?.actions?.at(-1), acknowledged, "duplicate acknowledgement preserves the first receipt")
  await owner.stop()
  owner = new LiveConversations(dependencies)
  assert.deepEqual(await owner.act(id, uncertain), acknowledged, "reopening retains the outcome and acknowledgement without replay")
  await owner.acknowledgeAction(id, uncertain.id)
  assert.equal(steeringCalls, 2)
  assert.equal(
    owner.snapshot(id)?.control?.actions?.at(-1)?.state.kind,
    "acknowledged"
  )
  console.log(
    "PASS: pre-dispatch storage failure and restart preserve uncertain steering without replay"
  )

  const compactOwner = new LiveConversations({
    ...dependencies,
    root: join(root, "compact-journals"),
  })
  await owner.stop()
  owner = compactOwner
  await owner.start("fixture", root, { conversationId: id })
  await connected(id)
  const failedRequest = randomUUID()
  owner.submit(id, failedRequest, "Exceeds the context window")
  await assert.rejects(
    owner.act(id, { kind: "compact", id: randomUUID() }),
    /Wait for the conversation/
  )
  const failedState = states.get(id)
  assert.ok(failedState)
  const contextFailure: LiveSessionState = {
    ...failedState,
    status: "failed",
    error: "Context window exceeded",
  }
  states.set(id, contextFailure)
  owner.observe({ type: "live-session", session: contextFailure })
  assert.equal(
    owner.snapshot(id)?.requests.find((request) => request.id === failedRequest)?.status,
    "failed"
  )
  const compact: LiveActionInput = { kind: "compact", id: randomUUID() }
  assert.equal((await owner.act(id, compact)).state.kind, "accepted")
  const before = sent.length
  owner.submit(id, randomUUID(), "after compaction")
  assert.equal(sent.length, before)
  finish()
  assert.equal(sent.length, before, "idle is not evidence that compaction finished")
  owner.observe({ type: "live-action-result", id, actionId: randomUUID(), result: { kind: "completed" } })
  assert.equal(sent.length, before, "an unrelated action cannot release the queue")
  assert.ok(compactionId)
  owner.observe({ type: "live-action-result", id, actionId: compactionId, result: { kind: "completed" } })
  assert.equal(
    owner.snapshot(id)?.control?.actions?.at(-1)?.state.kind,
    "completed"
  )
  assert.equal(sent.at(-1), "after compaction")
  assert.equal((await owner.act(id, compact)).state.kind, "completed")
  assert.equal(compactionCalls, 1)
  console.log(
    "PASS: compaction recovers a failed session, waits for completion before draining, and never repeats on retry"
  )
  finish()
  const slowCompact: LiveActionInput = { kind: "compact", id: randomUUID() }
  await owner.act(id, slowCompact)
  const waiting = randomUUID()
  owner.submit(id, waiting, "after a slow compaction")
  const slowBefore = sent.length
  owner.observe({ type: "live-action-result", id, actionId: slowCompact.id, result: { kind: "uncertain", reason: "The provider has not confirmed compaction yet." } })
  assert.equal(owner.snapshot(id)?.control?.actions?.at(-1)?.state.kind, "uncertain")
  assert.equal(sent.length, slowBefore, "an unconfirmed compaction still holds the queue")
  finish()
  assert.equal(sent.length, slowBefore, "an idle session is not a confirmation")
  owner.observe({ type: "live-action-result", id, actionId: slowCompact.id, result: { kind: "completed" } })
  assert.equal(owner.snapshot(id)?.control?.actions?.at(-1)?.state.kind, "completed", "a late confirmation settles it")
  assert.equal(sent.at(-1), "after a slow compaction", "and releases the queued message")
  console.log("PASS: a compaction reported unconfirmed completes on the provider's late confirmation and releases the queue")
  finish()
  const failedCompact: LiveActionInput = { kind: "compact", id: randomUUID() }
  await owner.act(id, failedCompact)
  const heldRequest = randomUUID()
  owner.submit(id, heldRequest, "Run after verified compaction recovery")
  const compactState = states.get(id)
  assert.ok(compactState)
  owner.observe({ type: "live-session", session: { ...compactState, status: "failed", error: "Compaction failed" } })
  owner.observe({ type: "live-action-result", id, actionId: failedCompact.id, result: { kind: "failed", reason: "Compaction failed" } })
  assert.equal(owner.snapshot(id)?.requests.find((request) => request.id === heldRequest)?.status, "queued", "recovery owns the queue instead of leaving it held without a successor")
  assert.equal(owner.snapshot(id)?.control?.actions?.find(action => action.input.id === failedCompact.id)?.state.kind, "failed")
  const attempts = compactionCalls
  await delay(0)
  assert.equal(compactionCalls, attempts + 1, "one journaled retry starts independently of the renderer")
  finish()
  owner.observe({ type: "live-action-result", id, actionId: compactionId!, result: { kind: "completed" } })
  assert.equal(sent.at(-1), "Run after verified compaction recovery")
  finish()
  const interruptedCompact: LiveActionInput = { kind: "compact", id: randomUUID() }
  await owner.act(id, interruptedCompact)
  const dispatched = compactionCalls
  await owner.stop()
  owner = new LiveConversations({ ...dependencies, root: join(root, "compact-journals") })
  assert.equal((await owner.act(id, interruptedCompact)).state.kind, "uncertain")
  assert.equal(compactionCalls, dispatched, "restart cannot repeat compaction")
  console.log("PASS: failed compaction owns a retry and queued work; restart preserves an unknown outcome without replay")
  const compactOutcome = owner.snapshot(id)?.control?.actions?.at(-1)?.state
  await Promise.all([
    owner.acknowledgeAction(id, interruptedCompact.id),
    owner.acknowledgeAction(id, interruptedCompact.id),
  ])
  const compactAck = owner.snapshot(id)?.control?.actions?.at(-1)
  assert.ok(compactAck?.state.kind === "acknowledged" && compactAck.state.receipt)
  assert.deepEqual(compactAck.state.receipt.outcome, compactOutcome)
  assert.equal(owner.snapshot(id)?.session.connection, "disconnected")
  await owner.stop()
  owner = new LiveConversations({ ...dependencies, root: join(root, "compact-journals") })
  assert.deepEqual(await owner.act(id, interruptedCompact), compactAck)
  assert.equal(compactionCalls, dispatched)
  console.log("PASS: concurrent compaction acknowledgement retains original uncertainty across reopen without replay")


  await owner.stop()
  owner = new LiveConversations({ ...dependencies, root: join(root, "ack-close-race") })
  await owner.start("fixture", root, { conversationId: id })
  await connected(id)
  const racingCompact: LiveActionInput = { kind: "compact", id: randomUUID() }
  await owner.act(id, racingCompact)
  owner.observe({ type: "live-action-result", id, actionId: racingCompact.id, result: { kind: "uncertain", reason: "Still awaiting native completion" } })
  const closeGate = Promise.withResolvers<void>()
  driver.close = () => closeGate.promise
  const ackClosing = owner.acknowledgeAction(id, racingCompact.id)
  owner.observe({ type: "live-action-result", id, actionId: racingCompact.id, result: { kind: "completed" } })
  closeGate.resolve()
  await ackClosing
  driver.close = () => {}
  assert.equal(owner.snapshot(id)?.control?.actions?.at(-1)?.state.kind, "completed",
    "acknowledgement must not overwrite a native result received while disconnecting")
  console.log("PASS: completion arriving during acknowledgement disconnect remains authoritative")

  for (const ended of [
    { status: "ready", connection: "connected", lastStop: "cancelled" },
    { status: "failed", connection: "connected", error: "Provider failed" },
    { status: "ready", connection: "disconnected" },
  ] as const) {
    await owner.stop()
    owner = new LiveConversations({ ...dependencies, root: join(root, randomUUID()) })
    await owner.start("fixture", root, { conversationId: id })
    await connected(id)
    const requestId = randomUUID()
    owner.submit(id, requestId, "turn that will end without a steering receipt")
    const late = Promise.withResolvers<ProviderSteerResult>()
    answer = () => late.promise
    const action = steering(requestId)
    const pendingAction = owner.act(id, action)
    const queuedId = randomUUID()
    owner.submit(id, queuedId, "preserve this follow-up")
    const before = sent.length
    const state = states.get(id)
    assert.ok(state)
    owner.observe({ type: "live-session", session: { ...state, ...ended } })
    assert.equal(owner.snapshot(id)?.control?.actions?.at(-1)?.state.kind, "uncertain")
    assert.equal(owner.snapshot(id)?.requests.find(request => request.id === queuedId)?.status, "held")
    assert.deepEqual(owner.lifecycleWork(), [], "An ended turn and paused queue do not prevent restart")
    assert.equal(sent.length, before, "Settling an unknown steer must not replay queued work")
    late.resolve({ kind: "accepted" })
    assert.equal((await pendingAction).state.kind, "uncertain", "A late receipt cannot release an interrupted queue")
    assert.equal(sent.length, before)
    await owner.acknowledgeAction(id, action.id)
    assert.equal(sent.length, before, "Acknowledgement preserves the paused queue")
  }
  console.log("PASS: cancelled, failed and disconnected turns settle unconfirmed steering, retain queued input and release lifecycle work")

  const blocks = reduceLiveUpdates(
    [],
    [
      { kind: "user", requestId: first, text: "initial" },
      { kind: "tool", id: "tool", title: "Edit", status: "running" },
      { kind: "text", id: "answer", text: "before " },
      {
        kind: "user",
        requestId: input.id,
        steeringFor: first,
        text: "steering",
      },
      { kind: "tool-update", id: "tool", status: "completed", output: "saved" },
      { kind: "text", id: "answer", text: "after" },
    ]
  )
  assert.ok(
    blocks.some(
      (block) =>
        block.type === "tool" &&
        block.output === "saved" &&
        block.status === "completed"
    )
  )
  assert.equal(blocks.filter((block) => block.type === "text").length, 1)
  assert.ok(
    blocks.some(
      (block) => block.type === "text" && block.text === "before after"
    )
  )
  console.log(
    "PASS: steering preserves in-flight tool results and streamed message identity"
  )
  await owner.stop()
  const nativePath = join(root, "native.jsonl")
  writeFileSync(nativePath, "before shutdown")
  const exit = Promise.withResolvers<void>()
  let discoveredPath: string | undefined
  const closingDriver: ProviderLiveDriver = {
    ...driver,
    close: async () => {
      await exit.promise
      writeFileSync(nativePath, "shutdown metadata")
    },
  }
  owner = new LiveConversations({
    ...dependencies,
    driver: () => closingDriver,
    checkpoint: nativeCheckpoint,
    nativePath: () => discoveredPath,
    history: async () => ({
      ref: { harness: "fixture", nativeId: "native-fixture", path: nativePath },
      entries: [],
      start: 0,
      total: 0,
      hasEarlier: false,
    }),
  })
  const closingId = randomUUID()
  await owner.start("fixture", root, { conversationId: closingId })
  await connected(closingId)
  assert.equal(owner.snapshot(closingId)?.threadPath, undefined)
  discoveredPath = nativePath
  owner.discoverNativePaths()
  assert.equal(owner.snapshot(closingId)?.threadPath, nativePath)
  assert.equal(
    owner.snapshot(closingId)?.control?.bindings.at(-1)?.path,
    nativePath
  )
  const revision = owner.snapshot(closingId)?.revision
  owner.discoverNativePaths()
  assert.equal(owner.snapshot(closingId)?.revision, revision)
  const closing = owner.close(closingId)
  exit.resolve()
  await closing
  assert.equal(owner.snapshot(closingId)?.session.connection, "disconnected")
  assert.equal(
    owner.snapshot(closingId)?.control?.bindings.at(-1)?.checkpoint,
    await nativeCheckpoint(nativePath)
  )
  console.log(
    "PASS: owned shutdown waits for process exit before fingerprinting native resume"
  )
} finally {
  await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
