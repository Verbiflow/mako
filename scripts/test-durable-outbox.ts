import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { toast } from "sonner"
import { z } from "zod"
import type { LiveAction, LiveActionInput, LiveSnapshot, PromptAttachment } from "@/lib/types"
import type { WriteOf } from "@mako/host/contracts/held-writes"
import { AdmissionRefusedError, CloudRecoveryError, HostCallTimeoutError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { auditId, auditSnapshot } from "./performance-audit-fixtures"

/**
 * The person's message always goes: the composer hands it to this device's outbox at once (`sendTo`, `steerTo`), it
 * shows where it stands (steering, on its way, waiting and why), and it reaches the host once, in the order sent, as
 * a steer or a message, whatever the host was doing when it was sent: away, slow, stalled, busy with a rewind or
 * another steer, or restarted mid-delivery. The host here is a script that keeps what it took by ID, as
 * `LiveConversations.submit` does. The last part runs as a reloaded page, in a process of its own, on the storage the
 * first left.
 *
 *   tsx --tsconfig tsconfig.app.json scripts/test-durable-outbox.ts
 */
const reloaded = process.argv[2] === "--reload"
const directory = reloaded ? process.argv[3]! : mkdtempSync(join(tmpdir(), "mako-durable-outbox-"))
const storage = join(directory, "storage.json")
const kept = (): Record<string, string> => {
  try {
    return z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(storage, "utf8")))
  } catch {
    return {}
  }
}
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    get length() {
      return Object.keys(kept()).length
    },
    key: (index: number) => Object.keys(kept()).reverse()[index] ?? null,
    getItem: (key: string) => kept()[key] ?? null,
    setItem: (key: string, value: string) => writeFileSync(storage, JSON.stringify({ ...kept(), [key]: value })),
    removeItem: (key: string) => {
      const { [key]: _gone, ...rest } = kept()
      writeFileSync(storage, JSON.stringify(rest))
    },
  },
})
Object.defineProperty(globalThis, "window", { value: { addEventListener() {}, removeEventListener() {} }, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore, updateAcpConversation } = await import("../src/state/acp-state")
// What the window's own code writes of a conversation goes through the door (`receiveLive`), or the suite fails.
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive: receivingThroughTheDoor, readingLive: readingThroughTheDoor } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingThroughTheDoor, readingThroughTheDoor)
const { applyLiveSnapshot, checkCloudStatus } = await import("../src/state/live-recovery")
const { cloudAccountStore } = await import("../src/state/cloud-account")
const { cloudMovesStore } = await import("../src/state/cloud-moves")
const { continueTurn, discardWaiting, restorePendingMessages, resumeMessage, sendTo, sendWaitingNow, steerTo } = await import("../src/state/acp-queue")
const { cloudHold, releaseCloud } = await import("../src/state/cloud-recovery")
const { beginDelivery, deliveryState, identifyMessage, pendingMessages, saveMessage, settleMessage } = await import("../src/state/message-outbox")
const { hostConnectionStore } = await import("../src/state/host-connection")
const { promptDelivery } = await import("../src/state/prompt-delivery")
const { feedbackInFlight, finishFeedback, followFeedbackReceipts } = await import("../src/state/feedback-delivery")
const { preserveSendingDraft, sendRecoveryStore, takeInterruptedSend } = await import("../src/state/send-recovery")
const feedback = { kind: "diff" as const, owner: { conversation: auditId(800) }, id: "note" }
function sendingNote(text: string) {
  const id = preserveSendingDraft({ key: conversation, conversation, text, attachments: [{
    id: "chip", index: 1, name: "a.ts:1", mimeType: "text/plain", kind: "text", feedback,
    detail: { kind: "comment", path: "a.ts", side: "new", startLine: 1, endLine: 1, source: "diff", code: "a", comment: text },
  }] })
  assert.ok(id)
  return id
}
installMockBridge()
mock.method(toast, "error", () => "fixture")
mock.method(toast, "info", () => "fixture")
const bridge = getMako()
mock.method(bridge, "liveRead", async () => {
  throw new Error("Unknown Mako host method")
})

const conversation = auditId(800)
const turn = auditId(801)

interface Took { how: "prompt" | "steer"; id: string; text: string }
/** The scripted host: what it took, by ID and in order, how often it was asked, and how it answers now. */
interface ScriptedHost { took: Took[]; asked: number; running: boolean; refusals: Error[]; stallMs: number; answerLost: boolean }
const host: ScriptedHost = {
  took: [],
  asked: 0,
  running: false,
  /** Thrown at the next tries, one each, before the host takes anything. */
  refusals: [],
  /** How long it takes to answer. */
  stallMs: 0,
  /** Whether it takes the message and then loses its answer (`HostCallTimeoutError`): the bridge's deadline. */
  answerLost: false,
}
let revision = 100
function snapshot(): LiveSnapshot {
  const base = auditSnapshot(1, "claude")
  base.session.id = conversation
  base.session.status = host.running ? "running" : "ready"
  base.revision = ++revision
  base.requests = [
    { id: turn, text: "a long turn", attachments: [], status: host.running ? "dispatching" : "completed" },
    ...host.took.filter((each) => each.how === "prompt").map((each) => ({ id: each.id, text: each.text, attachments: [], status: "queued" as const })),
  ]
  const steers = host.took.filter((each) => each.how === "steer")
  if (steers.length)
    base.control = {
      activeBindingId: auditId(802), bindings: [], merges: [], transfers: [],
      actions: steers.map((each) => ({ input: { kind: "steer" as const, id: each.id, requestId: turn, text: each.text, attachments: [] }, digest: "fixture", bindingId: auditId(802), createdAt: 1, state: { kind: "accepted" as const } })),
    }
  return base
}
async function answer(take: () => void): Promise<void> {
  host.asked++
  if (host.stallMs) await new Promise((resolve) => setTimeout(resolve, host.stallMs))
  const refusal = host.refusals.shift()
  if (refusal) throw refusal
  take()
  if (host.answerLost) throw new HostCallTimeoutError(true)
}
mock.method(bridge, "livePrompt", (_id: string, requestId: string, text: string) => answer(() => {
  if (!host.took.some((each) => each.id === requestId)) host.took.push({ how: "prompt", id: requestId, text })
}))
mock.method(bridge, "liveAction", async (_id: string, input: LiveActionInput) => {
  await answer(() => {
    if (input.kind === "steer" && !host.took.some((each) => each.id === input.id)) host.took.push({ how: "steer", id: input.id, text: input.text })
  })
  return { input, digest: "fixture", bindingId: auditId(802), createdAt: 1, state: { kind: "accepted" } } satisfies LiveAction
})
mock.method(bridge, "liveSnapshot", async () => snapshot())

function reset(running = false): void {
  host.took = []
  host.asked = 0
  host.running = running
  host.refusals = []
  host.stallMs = 0
  host.answerLost = false
  hostConnectionStore.set({ kind: "connected" })
  applyLiveSnapshot(snapshot())
  updateAcpConversation(conversation, (current) => ({ ...current, pendingPrompts: [] }))
  acpStore.set({ activeKey: conversation })
}
const pending = () => acpStore.get().conversations[conversation]?.pendingPrompts ?? []
const waiting = (id: string) => pending().find((prompt) => prompt.id === id)?.waiting
const outbox = () => pendingMessages().filter((command) => command.kind !== "start").map((command) => command.requestId)
async function until(test: () => boolean, ms = 10_000): Promise<void> {
  const by = Date.now() + ms
  while (!test()) {
    if (Date.now() > by) throw new Error("timed out")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

// Every not-yet refusal the host words is said in the row's words, never its internals or an instruction to send again;
// a reason no rule names waits as "Waiting for Mako", its words going to the log.
{
  const { WAITING_FOR_MAKO, waitsFor } = await import("../src/state/delivery-policy")
  for (const said of [
    "Wait for the workspace rewind to finish before sending",
    "Wait for this conversation to connect and finish its pending operation. Send the message again.",
    "A provider switch is pending",
    "Resolve the previous provider action before sending",
    "Codex is still ending the previous turn",
    "This session is moving to the cloud",
  ]) {
    const words = waitsFor(new Error(said))
    assert.match(words ?? "", /^Waiting for /, said)
    assert.doesNotMatch(words ?? "", /pending operation|provider action|again/i, said)
  }
  assert.equal(waitsFor(new Error("The agent execution owner is unavailable.")), undefined, "not a wait: the host refused it")
  assert.equal(WAITING_FOR_MAKO, "Waiting for Mako")
}

if (!reloaded) {
  try {
    // Idle at both addresses while the move owns continuation. Neither tab can add a prompt.
    reset()
    const oldMoves = cloudMovesStore.get().moves
    const target = crypto.randomUUID()
    const paused = snapshot()
    paused.requests = [{ id: turn, text: "moving", status: "interrupted", attachments: [], interruption: { reason: "handed-off", at: 1 } }]
    applyLiveSnapshot(paused)
    applyLiveSnapshot({ ...paused, session: { ...paused.session, id: target } })
    cloudMovesStore.set({ moves: { ...oldMoves, [crypto.randomUUID()]: { direction: "outbound", origin: conversation, target } } })
    assert.equal(await continueTurn(conversation, "handed-off"), false)
    assert.equal(await continueTurn(target, "handed-off"), false)
    assert.deepEqual(outbox(), [])
    assert.equal(host.asked, 0)
    cloudMovesStore.set({ moves: oldMoves })

    // The same conversation ID can be listed again under a different Session while this window is away.
    reset()
    const original = crypto.randomUUID()
    const listed = (sessionId: string) => updateAcpConversation(conversation, current => ({ ...current, sessionId, elsewhere: "Studio", accountListed: true }))
    const signedIn = (id: string) => cloudAccountStore.set({ account: { cloud: "example.com", state: {
      status: "signed-in", kept: "fixture", connection: "connected",
      account: { id, name: "Test", email: "test@example.com", image: null, entitlements: [] },
      device: { id: "sender", kind: "desktop", name: "Sender", platform: "Windows", appVersion: null, enrolledBy: "browser", createdAt: "", lastSeenAt: "" },
    } } })
    signedIn("first")
    listed(original)
    hostConnectionStore.set({ kind: "disconnected", message: "Reconnecting", since: Date.now(), stage: "quiet" })
    const waitingId = crypto.randomUUID()
    assert.ok(await sendTo(conversation, "Keep this here", [], waitingId))
    const saved = pendingMessages().find(command => command.kind === "prompt" && command.requestId === waitingId)
    assert.ok(saved?.kind === "prompt")
    hostConnectionStore.set({ kind: "connected" })
    listed(crypto.randomUUID())
    await resumeMessage(saved)
    assert.equal(host.asked, 0, "a replacement Session cannot inherit a ready send")
    assert.equal(deliveryState(waitingId), "refused")
    assert.ok(discardWaiting(conversation, waitingId))
    listed(original)
    // A queued draft can outlast the outage. Its intent survives the desk reconnecting.
    updateAcpConversation(conversation, current => ({ ...current, copy: { at: Date.now() } }))
    hostConnectionStore.set({ kind: "disconnected", message: "Reconnecting", since: Date.now(), stage: "quiet" })
    const offline = crypto.randomUUID()
    assert.ok(await sendTo(conversation, "Only queue this", [], offline))
    const queuedDraft = pendingMessages().find(command => command.kind === "prompt" && command.requestId === offline)
    assert.ok(queuedDraft?.kind === "prompt" && queuedDraft.queueOnly)
    updateAcpConversation(conversation, current => ({ ...current, copy: undefined }))
    hostConnectionStore.set({ kind: "connected" })
    await resumeMessage(queuedDraft)
    assert.equal(host.asked, 0)
    assert.equal(deliveryState(offline), "refused")
    await sendWaitingNow(conversation, offline)
    assert.deepEqual(host.took.map(item => item.id), [offline])
    assert.equal(deliveryState(offline), undefined)
    host.asked = 0
    const uncertain = crypto.randomUUID()
    const old = { ...saved, requestId: uncertain }
    saveMessage(old)
    assert.ok(await beginDelivery(uncertain))
    signedIn("second")
    await resumeMessage(old)
    assert.equal(deliveryState(uncertain), "checking")
    assert.equal(host.asked, 0, "an account switch cannot turn an uncertain send into a new one")
    assert.equal(pending().some(item => item.id === uncertain), false)
    const unsent = { ...saved, requestId: crypto.randomUUID() }
    saveMessage(unsent)
    await resumeMessage(unsent)
    assert.equal(deliveryState(unsent.requestId), "refused")
    assert.equal(host.asked, 0, "an account switch cannot deliver an unsent draft to the new account")
    settleMessage(uncertain)
    settleMessage(unsent.requestId)
    cloudAccountStore.set({ account: undefined })
    updateAcpConversation(conversation, current => ({ ...current, elsewhere: undefined, sessionId: undefined, accountListed: undefined }))

    // 1. Mako is away: three messages are taken at once, each shown waiting and kept, and nothing is asked of the host.
    reset()
    hostConnectionStore.set({ kind: "disconnected", message: "Reconnecting", since: Date.now(), stage: "quiet" })
    const away = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    for (const [index, id] of away.entries()) assert.equal(await sendTo(conversation, `away ${index}`, [], id), true, "the composer's message is taken")
    assert.equal(host.asked, 0)
    assert.deepEqual(away.map(waiting), ["Waiting for Mako to reconnect", "Waiting for Mako to reconnect", "Waiting for Mako to reconnect"])
    assert.deepEqual(outbox(), away, "the outbox keeps all three, in order")
    const queued = promptDelivery({ ...acpStore.get().conversations[conversation]!, session: { status: "ready" } })
    assert.equal(queued.starting, null, "none is drawn as sent")
    assert.deepEqual(queued.queued.map((prompt) => prompt.id), away, "each shows in the queue, waiting")
    // Mako is back: each reaches it once, in order.
    hostConnectionStore.set({ kind: "connected" })
    await sendWaitingNow(conversation)
    assert.deepEqual(host.took.map((each) => each.id), away)
    assert.deepEqual(outbox(), [])
    assert.deepEqual(away.map(waiting), [undefined, undefined, undefined])
    console.log("Durable outbox: away — taken at once, shown waiting, kept, then each delivered once in order")

    // 2. The host is busy with a rewind: the message waits, says why, and one sent after it waits behind it.
    reset()
    host.refusals = [new Error("Wait for the workspace rewind to finish before sending")]
    const first = crypto.randomUUID(), second = crypto.randomUUID()
    assert.equal(await sendTo(conversation, "first", [], first), true)
    assert.equal(waiting(first), "Waiting for a rewind to finish", "in the row's words, not the host's")
    assert.equal(await sendTo(conversation, "second", [], second), true)
    assert.equal(waiting(second), "Waiting behind an earlier message")
    assert.equal(host.took.length, 0, "the second doesn't overtake the first")
    await sendWaitingNow(conversation)
    assert.deepEqual(host.took.map((each) => each.id), [first, second])
    console.log("Durable outbox: busy — a not-yet refusal waits with its reason in the row's words; later messages wait behind it; then both in order")

    // 3. The host's event loop stalls 5 s: the next message is shown at once, and reaches the host after the first.
    reset()
    host.stallMs = 5_000
    const slow = crypto.randomUUID(), next = crypto.randomUUID()
    const slowSend = sendTo(conversation, "slow", [], slow)
    const nextSend = sendTo(conversation, "next", [], next)
    assert.deepEqual(pending().map((prompt) => prompt.id), [slow, next], "both show at once, in order")
    assert.equal(host.took.length, 0, "while the stalled host has taken neither")
    assert.deepEqual(await Promise.all([slowSend, nextSend]), [true, true])
    assert.deepEqual(host.took.map((each) => each.id), [slow, next])
    assert.equal(host.asked, 2)
    console.log("Durable outbox: slow host — 5 s stalls hold nothing on screen, and order holds")

    // 4. The host took it but its answer was lost to the bridge's deadline: it waits, and asking again sends nothing twice.
    reset()
    host.answerLost = true
    const stopChecking = followFeedbackReceipts()
    await bridge.diffCommentWrite(feedback.owner, { op: "add", id: feedback.id, body: "lost answer",
      anchor: { workspace: "/fixture", path: "a.ts", line: 1, side: "additions" } })
    const lost = sendingNote("lost answer")
    const lostFiles: PromptAttachment[] = []
    identifyMessage(lostFiles, lost)
    mock.method(bridge, "liveSnapshot", async () => { throw new RuntimeDisconnectedError(true) })
    assert.equal(await sendTo(conversation, "lost answer", lostFiles), true)
    await finishFeedback(lost)
    assert.ok(feedbackInFlight(feedback))
    assert.equal(feedbackInFlight({ ...feedback, editId: "later" }), false)
    assert.equal(waiting(lost), "Waiting for Mako, which hasn't answered yet")
    host.answerLost = false
    const receipt = host.took
    host.took = []
    mock.method(bridge, "liveSnapshot", async () => snapshot())
    await sendWaitingNow(conversation)
    await restorePendingMessages()
    assert.equal(host.asked, 1, "even a snapshot that omitted a delivered message cannot authorize a resend")
    assert.deepEqual(outbox(), [lost])
    assert.ok(feedbackInFlight(feedback), "a missing receipt keeps the sent revision reserved")
    assert.equal((await bridge.diffComments(feedback.owner)).length, 1)
    host.took = receipt
    await sendWaitingNow(conversation)
    await sendWaitingNow(conversation)
    assert.deepEqual(host.took.map((each) => each.id), [lost], "taken once")
    assert.deepEqual(outbox(), [])
    await until(() => !feedbackInFlight(feedback))
    assert.deepEqual(await bridge.diffComments(feedback.owner), [], "the matching receipt retires that note")
    stopChecking()
    // The same message sent twice at once is one try.
    const twice = crypto.randomUUID()
    const asked = host.asked
    await Promise.all([sendTo(conversation, "twice", [], twice), sendTo(conversation, "twice", [], twice)])
    assert.equal(host.asked - asked, 1)
    console.log("Durable outbox: a lost answer waits for its receipt; duplicate tries reach the host once")

    // 5. Mid-turn steers: shown as steering at once; a host busy with the previous steer is asked again, not refused.
    reset(true)
    host.refusals = [new Error("Resolve the previous provider action before sending another"), new Error("Resolve the previous provider action before sending another")]
    const steer = crypto.randomUUID()
    const steering = steerTo(conversation, "use the parser", [], steer)
    assert.equal(pending().find((prompt) => prompt.id === steer)?.steering, true, "shown as steering at once")
    assert.equal(await steering, true)
    assert.deepEqual(host.took, [{ how: "steer", id: steer, text: "use the parser" }], "steered once, not queued")
    assert.equal(pending().some((prompt) => prompt.id === steer), false, "the turn shows it now")
    // Away mid-turn: it waits as a steer, and goes into the turn once Mako is back.
    hostConnectionStore.set({ kind: "disconnected", message: "Reconnecting", since: Date.now(), stage: "quiet" })
    const awaySteer = crypto.randomUUID()
    assert.equal(await steerTo(conversation, "also the docs", [], awaySteer), true)
    assert.equal(waiting(awaySteer), "Waiting for Mako to reconnect")
    hostConnectionStore.set({ kind: "connected" })
    await sendWaitingNow(conversation)
    assert.deepEqual(host.took.map((each) => [each.how, each.id]), [["steer", steer], ["steer", awaySteer]])
    // The turn ended while it waited: it goes as the next message instead, once.
    hostConnectionStore.set({ kind: "disconnected", message: "Reconnecting", since: Date.now(), stage: "quiet" })
    const late = crypto.randomUUID()
    await steerTo(conversation, "after all that", [], late)
    host.running = false
    applyLiveSnapshot(snapshot())
    hostConnectionStore.set({ kind: "connected" })
    await sendWaitingNow(conversation)
    assert.deepEqual(host.took.at(-1), { how: "prompt", id: late, text: "after all that" })
    console.log("Durable outbox: steers — shown at once, a busy host asked again, an away one waits as a steer, a turn that ended takes it next")

    // A held owner calls for an explicit recovery. Neither a reconnect nor a fresh renderer can start it.
    for (const unconfirmed of [false, true]) {
      reset(true)
      const id = crypto.randomUUID()
      host.refusals.push(new CloudRecoveryError(unconfirmed))
      assert.equal(await steerTo(conversation, "keep these words", [], id), unconfirmed, "restore an unsent draft, retain an uncertain one")
      assert.equal(cloudHold(conversation), unconfirmed ? "unknown" : "not-applied")
      assert.equal(host.asked, 1, "the steer never falls through to a prompt")
      assert.deepEqual(outbox(), unconfirmed ? [id] : [])
      const fork = crypto.randomUUID()
      const moves = cloudMovesStore.get().moves
      cloudMovesStore.set({ moves: { ...moves, [crypto.randomUUID()]: { direction: "outbound", origin: conversation, target: fork } } })
      host.running = false
      applyLiveSnapshot(snapshot())
      assert.equal(await continueTurn(conversation, "handed-off"), false, "the move owns the original pause")
      assert.equal(await continueTurn(fork, "handed-off"), false, "the fork cannot continue the same turn")
      await sendWaitingNow(conversation)
      await restorePendingMessages()
      assert.equal(host.asked, 1)
      assert.deepEqual(outbox(), unconfirmed ? [id] : [])
      cloudMovesStore.set({ moves })
      const result = spawnSync(process.execPath, [createRequire(import.meta.url).resolve("tsx/cli"), "--tsconfig", "tsconfig.app.json", fileURLToPath(import.meta.url), "--reload", directory, id, "held"], { encoding: "utf8" })
      assert.equal(result.status, 0, result.stderr || result.stdout)
      releaseCloud(conversation)
      settleMessage(id)
    }
    console.log("Held owner: drafts survive definite refusals and unknown messages only check receipts, including after reload")

    reset()
    host.refusals.push(new CloudRecoveryError(false))
    assert.deepEqual(await Promise.all([sendTo(conversation, "first"), sendTo(conversation, "next")]), [false, false])
    assert.equal(host.asked, 1, "a hold also stops the message already waiting in the lane")
    assert.deepEqual(outbox(), [])
    releaseCloud(conversation)

    // A refusal that arrives during recovery has no composer to restore. Keep those words until the person acts.
    const deferred = crypto.randomUUID()
    hostConnectionStore.set({ kind: "disconnected", message: "Reconnecting", since: Date.now(), stage: "quiet" })
    await sendTo(conversation, "remember this", [], deferred)
    hostConnectionStore.set({ kind: "connected" })
    host.refusals.push(new CloudRecoveryError(false))
    await sendWaitingNow(conversation)
    assert.equal(host.asked, 2)
    assert.ok(pending().find(prompt => prompt.id === deferred)?.refused)
    await checkCloudStatus(conversation)
    assert.equal(cloudHold(conversation), undefined)
    await restorePendingMessages()
    assert.equal(host.asked, 2, "a successful status check and reload must not release a terminal refusal")
    assert.deepEqual(outbox(), [deferred])
    await sendWaitingNow(conversation, deferred)
    assert.deepEqual(host.took, [{ how: "prompt", id: deferred, text: "remember this" }])
    console.log("A hold stops the lane and keeps an earlier offline draft until explicitly sent")

    // An older desk lost the first reply. Checking a snapshot with no receipt must never send it.
    reset()
    const [unknown, ready, last] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const
    const files = [{ name: "Pasted image 08:34 AM.png", mimeType: "image/png", path: "C:\\attachments\\abc-123-Pasted image 08:34 AM.png" }]
    const now = Date.now()
    const clock = mock.method(Date, "now", () => now)
    for (const requestId of [unknown, ready, last])
      saveMessage({ kind: "prompt", conversationId: conversation, requestId, text: requestId, attachments: requestId === last ? [] : files })
    clock.mock.restore()
    assert.deepEqual(outbox(), [unknown, ready, last])
    assert.ok(await beginDelivery(unknown))
    await restorePendingMessages()
    await sendWaitingNow(conversation, unknown)
    assert.equal(host.asked, 0)
    assert.deepEqual([unknown, ready, last].map(deliveryState), ["checking", "ready", "ready"])
    host.refusals.push(new AdmissionRefusedError("Attach the file again"))
    assert.ok(discardWaiting(conversation, unknown))
    await until(() => deliveryState(ready) === "refused")
    await restorePendingMessages()
    assert.equal(host.asked, 1, "a definite rejection keeps the restored file for explicit retry")
    assert.deepEqual(outbox(), [ready, last])
    await sendWaitingNow(conversation, ready)
    assert.deepEqual(host.took.map(item => item.id), [ready, last])
    assert.deepEqual(outbox(), [])

    reset()
    const large = crypto.randomUUID()
    let interrupted = true
    const transfer = mock.method(bridge, "preparePromptFiles", async () => {
      assert.equal(deliveryState(large), "ready")
      if (interrupted) throw new RuntimeDisconnectedError(true)
      return files
    })
    await sendTo(conversation, "large", [{ ...files[0]!, size: 1024 * 1024 }], large)
    assert.equal(host.asked, 0)
    assert.equal(deliveryState(large), "ready")
    interrupted = false
    await sendWaitingNow(conversation, large)
    assert.equal(transfer.mock.callCount(), 2)
    transfer.mock.restore()
    const cancelled = sendingNote("cancelled")
    const began = Promise.withResolvers<string>()
    const finished = Promise.withResolvers<string>()
    const blocked = mock.method(bridge, "preparePromptFiles", async (_id: string, _files: PromptAttachment[], attempt: string) => {
      began.resolve(attempt)
      await finished.promise
      throw new Error("Cancelled")
    })
    const stop = mock.method(bridge, "cancelPromptFiles", async (attempt: string) => finished.resolve(attempt))
    const pendingFile = sendTo(conversation, "cancelled", [{ ...files[0]!, size: 1024 * 1024 }], cancelled)
    const attempt = await began.promise
    assert.ok(discardWaiting(conversation, cancelled))
    assert.equal(stop.mock.callCount(), 1)
    assert.equal(await finished.promise, attempt)
    await pendingFile
    await finishFeedback(cancelled)
    assert.equal(sendRecoveryStore.get().interrupted.find(item => item.id === cancelled)?.text, "cancelled")
    takeInterruptedSend(cancelled)
    stop.mock.restore()
    blocked.mock.restore()
    assert.deepEqual(host.took.map(row => row.id), [large])
    assert.deepEqual(outbox(), [])
    console.log("Durable outbox: interrupted uploads resume before admission and removal cancels the exact attempt")

    // A message whose answer was lost and its host holds to send again once the link to its device is back
    // (`held-writes`): dismissing its row stops the host from sending it, and the host's word on how a held one ended
    // refuses or settles its row at once, even after this window stopped waiting for its own call.
    {
      const { heldMessagesChanged } = await import("../src/state/acp-queue")
      const lostOnItsWay = async (text: string) => {
        const id = crypto.randomUUID()
        host.refusals = [new HostCallTimeoutError(true)]
        assert.equal(await sendTo(conversation, text, [], id), true)
        await until(() => pending().some((prompt) => prompt.id === id && prompt.checking))
        return { kind: "message" as const, conversationId: conversation, requestId: id }
      }
      const cancels: WriteOf[] = []
      const heldWrites = mock.method(bridge, "heldWrites", async (cancel?: WriteOf) => {
        if (cancel) cancels.push(cancel)
        return []
      })
      reset()
      const dismissed = await lostOnItsWay("dismissed while held")
      // A resend on its way may still land: its row can't be removed until the host holds it waiting again.
      heldMessagesChanged([dismissed])
      assert.equal(discardWaiting(conversation, dismissed.requestId), false, "a held message with a try on its way stays")
      assert.deepEqual(cancels, [])
      assert.deepEqual(outbox(), [dismissed.requestId])
      heldMessagesChanged([{ ...dismissed, waiting: true }])
      assert.ok(discardWaiting(conversation, dismissed.requestId))
      await until(() => cancels.length > 0)
      assert.deepEqual(cancels, [dismissed], "the host is told not to send it again")
      assert.deepEqual(outbox(), [])

      // The window that sent it still waits for its own call while the host holds the message (45 s on a desktop):
      // dismissing it goes through the host all the same, and the row stays on its way until the host says how it ended.
      const openCall = async (text: string, reached = true) => {
        const id = crypto.randomUUID()
        const call = Promise.withResolvers<void>()
        const prompt = mock.method(bridge, "livePrompt", async (_id: string, requestId: string, words: string) => {
          host.asked++
          if (reached) host.took.push({ how: "prompt", id: requestId, text: words })
          await call.promise
        })
        const sent = sendTo(conversation, text, [], id)
        await until(() => prompt.mock.callCount() > 0)
        prompt.mock.restore()
        return { write: { kind: "message" as const, conversationId: conversation, requestId: id }, call, sent }
      }
      cancels.length = 0
      const open = await openCall("dismissed while its window's call is open")
      heldMessagesChanged([{ ...open.write, waiting: true }])
      assert.ok(discardWaiting(conversation, open.write.requestId), "the host can still stop sending it")
      await until(() => cancels.length > 0)
      assert.deepEqual(cancels, [open.write])
      assert.deepEqual(outbox(), [open.write.requestId], "kept until the host says how it ended")
      const row = pending().find((prompt) => prompt.id === open.write.requestId)
      assert.ok(row && !row.waiting && !row.checking, "its row reads Sending… meanwhile")
      // Cancelled after its first try may have reached its device: its row is followed by its receipt, which it has.
      heldMessagesChanged([], { ...open.write, outcome: "cancelled", reason: "You dismissed your message before it was sent again.", perhapsTaken: true })
      // Its row isn't removed on the host's word alone: it may be in the transcript already, so its receipt decides.
      assert.ok(outbox().includes(open.write.requestId), "followed by its receipt, not removed as unsent")
      assert.ok(pending().some((prompt) => prompt.id === open.write.requestId))
      open.call.reject(new RuntimeDisconnectedError(true, conversation, "You dismissed your message before it was sent again."))
      assert.equal(await open.sent, true)
      await until(() => !outbox().includes(open.write.requestId))
      assert.deepEqual(host.took.map((each) => each.id), [open.write.requestId], "nothing is sent again")

      // One the host ended as unsent is gone at once.
      reset()
      const unsent = await openCall("dismissed before it reached its device", false)
      heldMessagesChanged([{ ...unsent.write, waiting: true }])
      assert.ok(discardWaiting(conversation, unsent.write.requestId))
      heldMessagesChanged([], { ...unsent.write, outcome: "cancelled", reason: "You dismissed your message before it was sent again." })
      assert.deepEqual(outbox(), [])
      assert.equal(pending().some((prompt) => prompt.id === unsent.write.requestId), false)
      unsent.call.reject(new Error("You dismissed your message before it was sent again."))
      await unsent.sent
      assert.deepEqual(outbox(), [])
      assert.equal(pending().some((prompt) => prompt.id === unsent.write.requestId), false, "nothing brings its row back")
      assert.equal(host.took.length, 0, "it never reached its device")
      reset()

      const refused = await lostOnItsWay("refused once the link was back")
      heldMessagesChanged([refused])
      heldMessagesChanged([], { ...refused, outcome: "refused", reason: "A provider switch is pending." })
      assert.equal(deliveryState(refused.requestId), "refused", "its row says it wasn't sent, and Send now can send it again")
      assert.equal(pending().find((prompt) => prompt.id === refused.requestId)?.refused, true)
      assert.ok(discardWaiting(conversation, refused.requestId))

      const taken = await lostOnItsWay("taken once the link was back")
      heldMessagesChanged([taken])
      host.took.push({ how: "prompt", id: taken.requestId, text: "taken once the link was back" })
      heldMessagesChanged([], { ...taken, outcome: "taken" })
      await until(() => !outbox().includes(taken.requestId), 500)
      assert.deepEqual(host.took.map((each) => each.id), [taken.requestId], "its receipt settles it, and nothing is sent from here")

      // Let go by its host (its Thread moved, or this Mac signed in to another account) after its first try may have
      // reached its device: it's followed by its receipt, never left on "On its way" or dropped unsent.
      const dropped = await lostOnItsWay("let go after it may have landed")
      heldMessagesChanged([dropped])
      host.took.push({ how: "prompt", id: dropped.requestId, text: "let go after it may have landed" })
      heldMessagesChanged([], { ...dropped, outcome: "dropped", reason: "This Thread moved, so your message wasn't sent again. Send it where it runs now.", perhapsTaken: true })
      await until(() => !outbox().includes(dropped.requestId), 500)
      assert.deepEqual(host.took.map((each) => each.id), [taken.requestId, dropped.requestId], "its receipt settles it")
      heldWrites.mock.restore()
      console.log("Durable outbox: a message the host holds can be dismissed while it waits, even while its window's call is open, and its host's word refuses or settles its row")
    }

    // 6. The page restarts mid-delivery: the reloaded page sends what the outbox kept once, and nothing the host already took.
    reset()
    hostConnectionStore.set({ kind: "disconnected", message: "Reconnecting", since: Date.now(), stage: "quiet" })
    const survivor = sendingNote("survives a restart")
    await sendTo(conversation, "survives a restart", [], survivor)
    for (const took of [false, true]) {
      const result = spawnSync(process.execPath, [createRequire(import.meta.url).resolve("tsx/cli"), "--tsconfig", "tsconfig.app.json", fileURLToPath(import.meta.url), "--reload", directory, survivor, String(took)], { encoding: "utf8" })
      assert.equal(result.status, 0, result.stderr || result.stdout)
    }
    console.log("Durable outbox: a restart mid-delivery sends the kept message once, and never one the host already took")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  process.exit(0)
} else {
  const id = process.argv[4]!
  const took = process.argv[5] === "true"
  const before = kept()
  try {
    reset()
    if (process.argv[5] === "held") {
      const read = mock.method(bridge, "liveSnapshot", async () => snapshot())
      assert.ok(cloudHold(conversation))
      await restorePendingMessages()
      await sendWaitingNow(conversation)
      assert.equal(read.mock.callCount(), 0)
      assert.equal(host.asked, 0)
      assert.equal(await sendTo(conversation, "new draft"), false)
      assert.equal(host.asked, 0)
      process.exit(0)
    }
    assert.equal(sendRecoveryStore.get().interrupted[0]?.attachments[0]?.error, undefined)
    assert.ok(feedbackInFlight(feedback))
    followFeedbackReceipts()
    if (took) {
      host.took = [{ how: "prompt", id, text: "survives a restart" }]
      applyLiveSnapshot(snapshot())
    }
    const asked = host.asked
    await restorePendingMessages()
    await until(() => outbox().length === 0)
    applyLiveSnapshot(snapshot())
    await until(() => !feedbackInFlight(feedback))
    assert.equal(host.took.filter((each) => each.id === id).length, 1, "the host holds it once")
    assert.equal(host.asked - asked, took ? 0 : 1, took ? "one the host took isn't asked again" : "one it never heard is sent")
  } finally {
    writeFileSync(storage, JSON.stringify(before))
  }
  process.exit(0)
}
