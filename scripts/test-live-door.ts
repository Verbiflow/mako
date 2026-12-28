import assert from "node:assert/strict"
import { AdmissionRefusedError, HostCallTimeoutError, OwnerUnavailableError } from "@mako/host/contracts/host-connection"
import type { HeldWrite, WriteOf } from "@mako/host/contracts/held-writes"
import type { LiveHistoryRead, LiveHistorySnapshot } from "@mako/host/contracts/live-history"
import { copySnapshot } from "@mako/host/contracts/copy-history"
import { setImmediate as turn } from "node:timers/promises"
import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { toast } from "sonner"
import type { LiveBatch, LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import { personNow } from "../src/state/screen-origin"

/**
 * One door for what reaches the window about a live conversation (`receiveLive`, `src/state/live-door.ts`). The
 * store's own subscription watches every write (`watchDoor`): a live conversation made, or any field but the window's
 * own changed, while nothing is being taken in through the door, fails, whichever path wrote it. Each way in (a batch,
 * one that waited on a snapshot, a listing, a reconnect's and a boot's summaries, an unlisting, its owner's connection,
 * a snapshot read or an action's answer, an approval's receipt, a recapture, an earlier page, a move's and a return's
 * and a continue's step) is driven here and must change the conversation through it. Then #524's tenth review: a listing
 * that says a newer start while a fresh read is out moves the read, on both bridges, so its answer isn't the last word.
 */
/** The window's bridge: each read waits in turn to be answered, or answers at once with `answer`. */
const reads: ((snapshot: LiveSnapshot) => void)[] = []
let answer: ((id: string) => LiveSnapshot) | undefined
const read = (id: string) => answer ? Promise.resolve(answer(id)) : new Promise<LiveSnapshot>((done) => reads.push(done))
let approvalCalls = 0
/** What the host says it's sending, and the answers taken back from it. */
let hostHeld: HeldWrite[] = []
const takenBack: WriteOf[] = []
const legacy = { liveSnapshot: read, livePermission: async () => { approvalCalls++ },
  heldWrites: async (cancel?: WriteOf) => {
    if (cancel) takenBack.push(cancel)
    return hostHeld
  }, liveEarlier: (id: string) => read(id), liveTransfer: (id: string) => read(id), liveAcknowledgeAction: async () => {}, answerAgentAsk: async (id: string, ask: string, allow: boolean) => { const want = held(id)?.control?.asks?.find(each => each.id === ask)?.want; return want ? { outcome: "answered", ask, allow, want } : { outcome: "missing", ask } },
  // A rewind answers with the fork it makes; a capture, with the conversation that holds its session, which may be one
  // already there.
  liveRewind: (_id: string, input: { id: string }) => read(input.id), liveCapture: (id: string) => read(id),
  liveFork: (_id: string, input: { id: string }) => read(input.id) }
const framed = {
  ...legacy,
  liveRead: async (id: string) => {
    const data = JSON.stringify(await read(id))
    return { record: "read-response", offset: 0, data, next: null, total: data.length }
  },
}
Object.defineProperty(globalThis, "window", { value: { mako: legacy }, configurable: true, writable: true })
Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => setTimeout(run, 16), cancelAnimationFrame: clearTimeout })
const { acpStore, removeAcpConversation, updateAcpConversation } = await import("../src/state/acp-state")
const recovery = await import("../src/state/live-recovery")
const { letGoLive, readingLive, receiveLive, receivingLive } = await import("../src/state/live-door")
const { answerLiveApproval, answerSending, heldAnswersChanged, heldAnswersRead, takeBackAnswer, useAnswerHeld } = await import("../src/state/live-approvals")
const { answerAgentAsk } = await import("../src/state/agent-ask-cards")
const { threadMoveStepped, threadReturnStepped } = await import("../src/state/cloud-moves")
const { threadContinueStepped } = await import("../src/state/cloud-continues")
const { submitTransfer } = await import("../src/state/live-transfers")
const { acp } = await import("../src/state/acp")
const { restorePendingStart } = await import("../src/state/acp-start")
const { acknowledgeLiveAction } = await import("../src/state/live-actions")
const { fromWindowCode, watchDoor, watchReads, writerOf } = await import("./live-door-watch")

const door = watchDoor(acpStore, receivingLive)
// Every read of a conversation's snapshot on either bridge, made with no read of it out (`readLive`), is caught.
const bridgeReads = [watchReads(legacy, readingLive), watchReads(framed, readingLive)]
const bypassed = () => bridgeReads.flatMap((watch) => watch.bypasses.splice(0))
const settle = async () => { for (let wait = 0; wait < 12; wait += 1) await turn() }
// SAFETY: an approval as the window reads it.
const approval = (id: string) => ({ id, observationId: "o", sessionId: "s", title: "Run", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] }) as never
const session = (id: string, status: "ready" | "running" = "ready") => ({ id, harness: "codex", cwd: "/fixture", title: "Door", status, connection: "connected" as const, modes: [], currentMode: null, configOptions: [] })
const snapshot = (id: string, epoch: string, revision: number, permissions: never[] = []): LiveSnapshot =>
  ({ session: session(id), epoch, revision, createdAt: 1, blocks: [], requests: [], permissions, base: null, nativeAgents: { agents: [], limited: false } })
const summary = (id: string, epoch: string, revision: number, more: Partial<LiveSummary> = {}): LiveSummary => ({ session: session(id), epoch, revision, createdAt: 1, ...more })
const batch = (id: string, epoch: string, revision: number, more: Partial<LiveBatch> = {}) => ({ id, epoch, revision, updates: [], ...more })
const held = (id: string) => acpStore.get().conversations[id]

/** Drives one way in, which must change the conversation, and through the door alone. */
async function through(what: string, id: string, act: () => void | Promise<void>): Promise<void> {
  const before = held(id)
  await act()
  await settle()
  assert.notEqual(held(id), before, `${what}: changed the conversation`)
  assert.deepEqual(door.strays.splice(0), [], `${what}: went through the door`)
  assert.deepEqual(bypassed(), [], `${what}: read through the window's one read`)
}

// The watch reads a stack with either separator (a Windows checkout's has backslashes): the store's frames, its own and
// asWindow's are passed, the writer named, and the window's code told from a suite's.
{
  const stack = (writer: string) => ["Error: where",
    "    at Object.set (C:\\work\\mako\\src\\state\\store.ts:52:44)",
    "    at <anonymous> (C:\\work\\mako\\scripts\\live-door-watch.ts:49:57)",
    "    at <anonymous> (C:\\work\\mako\\src\\state\\acp-state.ts:907:27)",
    "    at asWindow (C:\\work\\mako\\src\\state\\screen-origin.ts:39:12)",
    "    at removeAcpConversation (C:\\work\\mako\\src\\state\\acp-state.ts:907:3)",
    `    at ${writer}`,
    "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)"].join("\n")
  const fromWindow = writerOf(stack("forgetLive (C:\\work\\mako\\src\\state\\live-recovery.ts:1283:3)"))
  assert.equal(fromWindow, "at forgetLive (C:\\work\\mako\\src\\state\\live-recovery.ts:1283:3)", "a Windows stack's writer is named")
  assert.equal(fromWindowCode(fromWindow, "C:\\work\\mako"), true, "as the window's code")
  const fromSuite = writerOf(stack("<anonymous> (C:\\work\\mako\\scripts\\test-live-refresh.ts:779:5)"))
  assert.equal(fromSuite, "at <anonymous> (C:\\work\\mako\\scripts\\test-live-refresh.ts:779:5)", "a suite's writer is named")
  assert.equal(fromWindowCode(fromSuite, "C:\\work\\mako"), false, "and not taken for the window's code")
}

// The window's code is this repository's own src, not any folder named src: a checkout under one (~/src/mako) or a
// package's own (node_modules/x/src), a suite's frame there or a frame of another checkout's src beside it.
{
  const root = "/Users/someone/src/mako"
  const frame = (at: string) => `at write (${at}:1:1)`
  assert.equal(fromWindowCode(frame(`${root}/src/state/live-recovery.ts`), root), true, "this checkout's src is the window's code")
  assert.equal(fromWindowCode(`at ${root}/src/state/live-recovery.ts:1:1`, root), true, "named with no function too")
  assert.equal(fromWindowCode(frame(`file://${root}/src/state/live-recovery.ts`), root), true, "or as a file URL")
  assert.equal(fromWindowCode(frame(`${root}/node_modules/x/src/index.js`), root), false, "a package's src isn't")
  assert.equal(fromWindowCode(frame(`${root}/scripts/test-live-refresh.ts`), root), false, "nor a suite under a src folder")
  assert.equal(fromWindowCode(frame("/Users/someone/src/other/src/state/live-recovery.ts"), root), false, "nor another checkout's src")
  assert.equal(fromWindowCode(frame(`/elsewhere${root}/src/state/live-recovery.ts`), root), false, "nor a path that only ends like it")
  assert.equal(fromWindowCode(frame("C:\\Users\\someone\\src\\mako\\node_modules\\x\\src\\index.js"), "C:\\Users\\someone\\src\\mako"), false, "with either separator")
  assert.equal(fromWindowCode(frame("file:///C:/Users/someone/src/mako/src/state/live-recovery.ts"), "C:\\Users\\someone\\src\\mako"), true, "a Windows file URL of this checkout's src is")
  // Windows paths name the same file in either case (a drive letter the stack writes lower), and a file URL spells a
  // space or another character of the path in percent escapes.
  assert.equal(fromWindowCode(frame("c:\\users\\someone\\src\\mako\\src\\state\\live-recovery.ts"), "C:\\Users\\someone\\src\\mako"), true, "a Windows path in another case is this checkout's")
  assert.equal(fromWindowCode(frame("/users/someone/src/mako/src/state/live-recovery.ts"), root), false, "a POSIX path's case still counts")
  assert.equal(fromWindowCode(frame("file:///Users/someone/my%20checkouts/mako/src/state/live-recovery.ts"), "/Users/someone/my checkouts/mako"), true, "a file URL's escapes are read")
  assert.equal(fromWindowCode(frame("file:///C:/Users/someone/my%20checkouts/mako/src/state/live-recovery.ts"), "C:\\Users\\someone\\my checkouts\\mako"), true, "a Windows file URL's too")
  assert.equal(fromWindowCode(frame("file:///Users/someone/my%20checkouts/mako/node_modules/x/src/index.js"), "/Users/someone/my checkouts/mako"), false, "and a package's src under it still isn't")
}

// The watch itself: what its host said, written around the door, is caught; through it, it isn't.
{
  const id = "watched"
  recovery.applyLiveSnapshot(snapshot(id, "g1.watchroot.a", 1))
  updateAcpConversation(id, (current) => ({ ...current, sending: true }))
  assert.deepEqual(door.strays.splice(0), [], "what only the window says needs no door")
  updateAcpConversation(id, (current) => current.kind === "live" ? { ...current, permission: approval("around") } : current)
  const written = door.strays.splice(0)
  assert.deepEqual(written.map(({ key, fields }) => ({ key, fields })), [{ key: id, fields: ["permission"] }], "a host's word written around the door is caught")
  // Named by what wrote it, a write that runs in no scope of the window's (`asWindow`) as a removal does: this suite.
  assert.match(written[0]?.by ?? "", /scripts[\\/]test-live-door\.ts/, `named by its writer, not ${written[0]?.by}`)
  receiveLive(id, { from: "answer" }, () => updateAcpConversation(id, (current) => current.kind === "live" ? { ...current, permission: null } : current))
  assert.deepEqual(door.strays.splice(0), [], "and through it, isn't")
  // A removal counts as a change does: an unlisting around the door is caught, and through it, or as the window's own
  // let-go (the person closed it), isn't.
  removeAcpConversation(id)
  const around = door.strays.splice(0)
  assert.deepEqual(around.map(({ key, fields }) => ({ key, fields })), [{ key: id, fields: ["removed"] }], "an unlisting written around the door is caught")
  // Named by what removed it, not by the window's scope the store's removal runs in (`asWindow`): here, this suite,
  // whose own fixtures may write around the door.
  assert.match(around[0]?.by ?? "", /scripts[\\/]test-live-door\.ts/, `named by its caller, not ${around[0]?.by}`)
  // The window's own code letting it go around the door is caught as well, and named.
  recovery.applyLiveSnapshot(snapshot(id, "g1.watchroot.a", 2))
  recovery.forgetLive(id)
  const forgotten = door.strays.splice(0)
  assert.deepEqual(forgotten.map(({ key, fields }) => ({ key, fields })), [{ key: id, fields: ["removed"] }], "the window's own removal around the door is caught")
  assert.match(forgotten[0]?.by ?? "", /src[\\/]state[\\/]live-recovery\.ts/, `named by the window's code, not ${forgotten[0]?.by}`)
  // Told apart by this checkout's own root, as a suite's watch tells them (`failAroundTheDoor`).
  assert.equal(fromWindowCode(forgotten[0]?.by), true, "the window's removal is counted as the window's code")
  assert.equal(fromWindowCode(around[0]?.by), false, "and this suite's isn't")
  // However short a stack this process keeps: the writer is below the store's frames, asWindow's and the watch's own.
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 3
  try {
    recovery.applyLiveSnapshot(snapshot(id, "g1.watchroot.a", 2))
    recovery.forgetLive(id)
  } finally {
    Error.stackTraceLimit = limit
  }
  const deep = door.strays.splice(0)
  assert.match(deep[0]?.by ?? "", /src[\\/]state[\\/]live-recovery\.ts/, `named however short the stack kept, not ${deep[0]?.by}`)
  recovery.applyLiveSnapshot(snapshot(id, "g1.watchroot.a", 2))
  recovery.unlistLive([id])
  recovery.applyLiveSnapshot(snapshot(id, "g1.watchroot.a", 3))
  letGoLive(id, () => removeAcpConversation(id))
  assert.deepEqual(door.strays.splice(0), [], "an unlisting through the door, and the window's own let-go, aren't")
  // And a read: one of a conversation's snapshot made around the window's one read is caught; through it, it isn't.
  answer = (asked) => snapshot(asked, "g1.watchroot.a", 4)
  await legacy.liveSnapshot(id)
  assert.deepEqual(bypassed().map(({ method, asked }) => ({ method, asked })), [{ method: "liveSnapshot", asked: id }], "a read around the window's one read is caught")
  await recovery.readBackLive(id)
  assert.deepEqual(bypassed(), [], "and through it, isn't")
  answer = undefined
  letGoLive(id, () => removeAcpConversation(id))
}

// The first saved page stays off screen until an independent read confirms it or gives a better answer.
for (const outcome of ["confirmed", "updated", "owner", "unlisted", "legacy"]) {
  const id = "copy-" + outcome
  const token = crypto.randomUUID()
  const page = { ...snapshot(id, "copy-200", 200), copy: { at: 200 },
    history: { token, blockStart: 0, blockEnd: 0, turnStart: 0, earlierRequests: [], before: null } }
  recovery.applyLiveSnapshot({ ...snapshot(id, "copy-100", 100), copy: { at: 100 } })
  const confirm = Promise.withResolvers<LiveHistorySnapshot>()
  const asked: LiveHistoryRead[] = []
  const bridge = { ...legacy, liveRead: async (_id: string, input: LiveHistoryRead) => {
    asked.push(input)
    const data = JSON.stringify(asked.length === 1 ? page : await confirm.promise)
    return { record: token, offset: 0, data, next: null, total: data.length }
  } }
  Object.assign(globalThis.window, { mako: bridge })
  await recovery.hydrateLive(id, false, false, false, "copy-changed")
  await settle()
  assert.equal(held(id)?.revision, 100)
  assert.equal(asked.length, 2)
  const second = asked[1]
  assert.ok(second?.kind === "snapshot" && second.why === "unplaced")
  assert.equal(second.confirmCopy, token)
  assert.equal(second.epoch, "copy-100")
  if (outcome === "unlisted") recovery.unlistLive([id])
  confirm.resolve(outcome === "owner" ? { ...snapshot(id, "", 1), epoch: undefined }
    : outcome === "updated" ? { ...snapshot(id, "copy-201", 201), copy: { at: 201 } }
    : outcome === "legacy" ? page : { kind: "unchanged", token, epoch: "copy-200", revision: 200 })
  await settle()
  assert.equal(held(id)?.revision, outcome === "owner" ? 1 : outcome === "updated" ? 201 : outcome === "unlisted" ? undefined : 200, outcome)
  assert.equal(asked.length, 2)
  recovery.unlistLive([id])
}
Object.assign(globalThis.window, { mako: legacy })

// A stale approval button can outlive its owner. A copy has no permission and never sends a choice.
{
  const id = "remote-copy", epoch = "g1.doorroot0.a"
  const listed = summary(id, epoch, 1, { elsewhere: "Studio" })
  const live = { ...snapshot(id, epoch, 1, [approval("active")]), elsewhere: listed.elsewhere }
  const copy = copySnapshot({ listed, conversationId: id, harness: "codex", createdAt: 1, waiting: [], waitingChanges: 0 }, {
    ref: { path: "/copy", harness: "codex", nativeId: id }, entries: [], start: 0, total: 0, hasEarlier: false,
  })
  assert.deepEqual(copy.permissions, [])
  answer = () => live
  recovery.applyLiveSnapshot(live)
  const respond = () => answerLiveApproval(id, "active", { kind: "choice", optionId: "allow" })
  assert.equal(await respond(), true)
  recovery.markLiveOwnerDisconnected([id])
  assert.equal(await respond(), false)
  recovery.applyLiveSnapshot(copy, undefined, undefined, true)
  assert.ok(held(id)?.copy)
  assert.equal(await respond(), false)
  recovery.applyLiveBatch(batch(id, copy.epoch!, copy.revision + 1, { permissions: live.permissions }))
  const shown = held(id)
  assert.ok(shown?.kind === "live" && !shown.permission)
  recovery.unlistLive([id])
  assert.equal(await respond(), false)
  assert.equal(approvalCalls, 1)
  answer = undefined
}

// An answer its host holds while the link to the device that asked is down: the card says it's on its way while this
// window's call is out or its host has it, a second click sends nothing, and a window that stopped waiting (its own
// call's 45 s) hears from its host how the answer ended: taken, refused (the card asks again), or gone with a host that
// stopped. The person can take a held one back.
{
  const id = "held-answer", epoch = "g1.doorroot0.h"
  const live = snapshot(id, epoch, 1, [approval("held")])
  answer = () => live
  recovery.applyLiveSnapshot(live)
  const calls: PromiseWithResolvers<void>[] = []
  const permission = legacy.livePermission
  legacy.livePermission = () => {
    const call = Promise.withResolvers<void>()
    calls.push(call)
    return call.promise
  }
  const allow = { kind: "choice", optionId: "allow" } as const
  const held = { kind: "answer" as const, conversationId: id, requestId: "held" }
  const first = answerLiveApproval(id, "held", allow)
  await settle()
  assert.equal(answerSending("held"), true, "the card says it's sending")
  assert.equal(await answerLiveApproval(id, "held", allow), false, "a second click while it's on its way")
  assert.equal(calls.length, 1, "sends nothing")
  calls[0]!.resolve()
  assert.equal(await first, true)
  assert.equal(answerSending("held"), false, "taken")

  // The host holds it past this window's own wait, and later says the device refused it: the card asks again.
  const waited = answerLiveApproval(id, "held", allow)
  await settle()
  heldAnswersChanged([held])
  calls[1]!.reject(new HostCallTimeoutError(true))
  assert.equal(await waited, false)
  assert.equal(answerSending("held"), true, "this window stopped waiting; its host holds the answer still")
  heldAnswersChanged([], { ...held, outcome: "refused", reason: "That approval is no longer pending on this connection" })
  await settle()
  assert.equal(answerSending("held"), false, "refused where it was asked, with the approval still showing: the card asks again")

  // Held again, and the host stops before it's sent: the window reads what its new host holds, none, and asks again.
  const lost = answerLiveApproval(id, "held", allow)
  await settle()
  heldAnswersChanged([held])
  calls[2]!.reject(new HostCallTimeoutError(true))
  await lost
  await heldAnswersRead([])
  assert.equal(answerSending("held"), false, "gone with the host that held it: the card asks again")

  // Held, then taken back from the card: the host is told, and the card asks again once it says so.
  heldAnswersChanged([held])
  assert.equal(answerSending("held"), true, "another window's answer, held by this window's host, shows as on its way")
  await takeBackAnswer("held")
  assert.deepEqual(takenBack, [held])
  assert.equal(answerSending("held"), false)

  // Taken back while its host is away: nothing throws, and the card shows what its host last said until it's back.
  const holds = legacy.heldWrites
  legacy.heldWrites = async () => { throw new Error("The host stopped") }
  heldAnswersChanged([{ ...held, waiting: true }])
  await takeBackAnswer("held")
  assert.equal(answerSending("held"), true, "still on its way, as its host last said")
  legacy.heldWrites = holds
  heldAnswersChanged([])

  // Taken back after a try may have reached the device: a window that stopped waiting for it reads it back, since it may
  // have been taken. One taken back before any try could land is the person's own doing, and asks again as it is.
  let readBack = 0
  const reading = legacy.liveSnapshot
  legacy.liveSnapshot = (asked: string) => (readBack++, reading(asked))
  for (const perhapsTaken of [true, false]) {
    const given = answerLiveApproval(id, "held", allow)
    await settle()
    heldAnswersChanged([held])
    assert.equal(calls.length, perhapsTaken ? 4 : 5, "sent")
    calls.at(-1)!.reject(new HostCallTimeoutError(true))
    await given
    readBack = 0
    heldAnswersChanged([], { ...held, outcome: "cancelled", reason: "You took your answer back before it was sent.", ...perhapsTaken && { perhapsTaken } })
    await settle()
    assert.equal(answerSending("held"), false)
    assert.equal(readBack, perhapsTaken ? 1 : 0, perhapsTaken ? "perhaps taken: read back" : "not sent: nothing to read")
  }

  // The window that gave the answer offers Take back as soon as its host says the answer waits, with its own call still
  // out (#3094's F4a: it showed only once that call's 45 s were up). Taken back, the call ends with the host's "took your
  // answer back", whichever the window hears first: nothing is said as a failure, nothing is read back, and the card
  // asks again.
  const shown = () => {
    let value = false
    renderToString(createElement(() => ((value = useAnswerHeld("held")), null)))
    return value
  }
  const toasts = () => toast.getHistory().length
  const cancelled = { ...held, outcome: "cancelled", reason: "You took your answer back before it was sent." } as const
  for (const endFirst of [false, true]) {
    const given = answerLiveApproval(id, "held", allow)
    await settle()
    heldAnswersChanged([{ ...held, waiting: true }])
    assert.equal(shown(), true, "Take back shows while this window's own call is out")
    hostHeld = []
    await takeBackAnswer("held")
    const before = toasts()
    readBack = 0
    if (endFirst) heldAnswersChanged([], cancelled)
    calls.at(-1)!.reject(new Error(cancelled.reason))
    assert.equal(await given, false)
    if (!endFirst) heldAnswersChanged([], cancelled)
    await settle()
    assert.equal(toasts(), before, `taken back${endFirst ? ", its end heard first" : ""}: not said as a failure`)
    assert.equal(readBack, 0, "not sent: nothing to read")
    assert.equal(answerSending("held"), false, "the card asks again")
  }

  // A Take back that races the start of a try: the try lands, and the person is told their answer had already gone
  // (#3094's F4b: the card went from sending to answered with nothing said). Once, whether it was this window's answer
  // or another's.
  for (const own of [true, false]) {
    const given = own ? answerLiveApproval(id, "held", allow) : undefined
    await settle()
    heldAnswersChanged([{ ...held, waiting: true }])
    hostHeld = [held]
    await takeBackAnswer("held")
    assert.equal(answerSending("held"), true, "its try is on its way: still sending")
    assert.equal(shown(), false, "and can't be taken back")
    const before = toast.getHistory().length
    heldAnswersChanged([], { ...held, outcome: "taken" })
    if (own) {
      calls.at(-1)!.resolve()
      assert.equal(await given, true)
    }
    await settle()
    const said = toast.getHistory().slice(before)
    assert.deepEqual(said.map((each) => "title" in each ? each.title : undefined), ["Your answer was already sent"], own ? "said once, in the window that gave it" : "said in the window that took it back")
    hostHeld = []
  }

  // The app quits with an answer held and starts again, and its host lets the answer go as it starts: the window that
  // starts takes up what the last one left unsaid, and says it wasn't sent (#3094's N5: only the host's log said it).
  const stored = new Map<string, string>()
  const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key), key: (at: number) => [...stored.keys()][at] ?? null, get length() { return stored.size } }
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true })
  /** A window that opens loads the module anew; the query makes this load another instance of it. */
  const windowOf = async (name: string) => {
    const specifier: string = `../src/state/live-approvals.ts?window=${name}`
    // SAFETY: the same module as above, loaded again.
    return await import(specifier) as typeof import("../src/state/live-approvals")
  }
  const titles = (from: number) => toast.getHistory().slice(from).map((each) => "title" in each ? each.title : undefined)
  const realNow = Date.now
  const clock = { ahead: 0 }
  Date.now = () => realNow() + clock.ahead

  // A window opens, or one reloads, while another window's answer is on its way and the host doesn't list it (a Thread
  // on this Mac, or a remote one a moment before it's held): it isn't taken up, as that window says how it ends
  // (review-f5-delta2's F3: the window that opened said "Your answer wasn't sent" while it was on its way).
  const out = answerLiveApproval(id, "held", allow)
  await settle()
  assert.equal(stored.size, 1, "left in the profile's storage as it goes")
  const beforeOpen = toast.getHistory().length
  const opened = await windowOf("opened")
  await opened.heldAnswersRead([])
  await settle()
  assert.deepEqual(titles(beforeOpen), [], "nothing said by the window that opened")
  assert.equal(stored.size, 1, "nor taken up")
  calls.at(-1)!.resolve()
  assert.equal(await out, true, "the window that gave it says it was taken")
  await settle()
  assert.equal(stored.size, 0)
  assert.deepEqual(titles(beforeOpen).filter((title) => title === "Your answer wasn't sent"), [], "and nobody says it wasn't sent")

  const quit = answerLiveApproval(id, "held", allow)
  await settle()
  heldAnswersChanged([held])
  calls.at(-1)!.reject(new HostCallTimeoutError(true))
  assert.equal(await quit, false)
  assert.equal(stored.size, 1, "left unsaid in the profile's storage")
  hostHeld = []
  const before = toast.getHistory().length
  // The app starts again within seconds: the answer is younger than a call can be out, so it waits till it's older.
  clock.ahead = 44_950
  const started = await windowOf("started")
  await started.heldAnswersRead([])
  await settle()
  assert.deepEqual(titles(before), [], "not yet: a window's call could still be out for it")
  clock.ahead = 46_000
  for (let turn = 0; turn < 100 && stored.size; turn++) await new Promise((resolve) => setTimeout(resolve, 10))
  await settle()
  assert.deepEqual(titles(before), ["Your answer wasn't sent"], "said by the window that started, once it's older, with nothing else asking")
  assert.equal(stored.size, 0, "and taken out")
  Date.now = realNow
  // The window from before, still open, doesn't say it again.
  await heldAnswersRead([])
  await settle()
  assert.equal(toast.getHistory().length, before + 1, "said once")
  Reflect.deleteProperty(globalThis, "localStorage")
  legacy.liveSnapshot = reading
  legacy.livePermission = permission
  recovery.unlistLive([id])
  answer = undefined
}

// Every way in.
{
  const id = "door", epoch = "g1.doorroot0.a"
  answer = (asked) => snapshot(asked, epoch, held(asked)?.revision ?? 1)
  await through("a snapshot", id, () => recovery.applyLiveSnapshot(snapshot(id, epoch, 1)))
  await through("a batch", id, () => recovery.applyLiveBatch(batch(id, epoch, 2, { session: session(id, "running") })))
  answer = undefined
  // A batch past a gap waits on the read it asks for, then goes on after its answer.
  acpStore.set({ activeKey: id })
  await through("a batch past a gap, the read's answer, and the batch that waited on it", id, async () => {
    recovery.applyLiveBatch(batch(id, epoch, 5, { permissions: [approval("waiting")] }))
    await settle()
    assert.equal(reads.length, 1, "it reads the conversation")
    reads.shift()!(snapshot(id, epoch, 4))
  })
  assert.equal(held(id)?.revision, 5)
  answer = (asked) => snapshot(asked, epoch, held(asked)?.revision ?? 1, [approval("waiting")])
  await through("a recapture", id, () => recovery.recaptureLive(id))
  await through("an approval's receipt", id, async () => {
    recovery.applyLiveBatch(batch(id, epoch, 6))
    // SAFETY: the answer as the approval card sends it; this bridge takes any.
    await answerLiveApproval(id, "waiting", { outcome: "selected", optionId: "allow" } as never)
  })
  await through("an earlier page", id, () => { updateAcpConversation(id, (current) => ({ ...current, sending: false })); answer = (asked) => snapshot(asked, epoch, 7); return recovery.loadEarlierLive(id) })
  acpStore.set({ activeKey: null })
  answer = (asked) => snapshot(asked, epoch, 8)
  // SAFETY: a transfer as the switch sends it; this bridge reads only its id.
  const transfer = { id: "transfer-1", provider: "claude" } as never
  await through("a transfer's answer", id, async () => { await submitTransfer(personNow(), id, transfer) })
  answer = (asked) => snapshot(asked, epoch, 9)
  await through("an action acknowledged, read back", id, () => acknowledgeLiveAction(id, "action-1"))
  answer = undefined
  await through("a reconnect's summary", id, () => recovery.hydrateLiveSummaries([summary(id, epoch, 7, { waitingOn: "Approve" })], "reconnect"))
  await through("its owner gone", id, () => recovery.markLiveOwnerDisconnected([id]))
  // SAFETY: each step as its host event says it, with only the fields its handler reads for the conversation.
  await through("a move's step", id, () => threadMoveStepped(id, "move-1", { kind: "moved", conversations: [id] } as never))
  // SAFETY: as above.
  await through("a return's step", id, () => threadReturnStepped(id, "move-2", { kind: "back", conversations: [id] } as never))
  // SAFETY: as above.
  await through("a continue's step", id, () => threadContinueStepped(id, "op-1", { kind: "continued", cloudThread: "t-door" } as never))
  await through("a listing", id, () => recovery.listLive([summary(id, epoch, 8, { elsewhere: "another Mac", waitingOn: "Approve: run" })]))
  await through("a boot's summary", "door-boot", () => recovery.hydrateLiveSummaries([summary("door-boot", epoch, 1)], { restore: personNow() }))
  acpStore.set({ activeKey: null })
  await through("an unlisting", id, () => recovery.unlistLive([id]))
  answer = undefined
  reads.length = 0
}

// Agent tool asks (#461) arrive in control alone. Answer receipts use the same guarded read-back on both bridges.
for (const [name, bridge] of [["legacy", legacy], ["framed", framed]] as const) {
  Object.assign(globalThis.window, { mako: bridge })
  const id = `agent-ask-${name}`, epoch = "g1.agentask.a"
  const ask = { id: "move-ask", at: 1, want: { kind: "move" as const, move: "move-1", handsOff: true } }
  const control: NonNullable<LiveSnapshot["control"]> = { activeBindingId: "00000000-0000-4000-8000-000000000001", bindings: [], merges: [], transfers: [], asks: [ask] }
  recovery.applyLiveSnapshot(snapshot(id, epoch, 1))
  await through(`${name}: a control-only agent ask`, id, () => recovery.applyLiveBatch(batch(id, epoch, 2, { control })))
  assert.equal(held(id)?.kind === "live" && held(id)?.control?.asks?.[0]?.id, ask.id)
  answer = (asked) => ({ ...snapshot(asked, epoch, 3), control: { ...control, asks: [] } })
  await through(`${name}: an agent answer read back without its event`, id, async () => { assert.equal(await answerAgentAsk(id, ask, true), true) })
  assert.deepEqual(held(id)?.kind === "live" && held(id)?.control?.asks, [], "the receipt retires the agent ask")
  answer = undefined
  const answering = answerAgentAsk(id, ask, false)
  await settle()
  assert.equal(reads.length, 1, "one read-back, without replaying the answer")
  recovery.unlistLive([id])
  reads.shift()!({ ...snapshot(id, epoch, 4), control: { ...control, asks: [] } })
  await answering
  assert.equal(held(id), undefined, "an agent answer read back after unlisting doesn't recreate its conversation")
}

// #524's tenth review: while a fresh read (asked for a reply it couldn't place) is out, a listing says a newer start
// that asks the person. The read no longer speaks alone, so its answer isn't the last word: the listed start is read,
// and its approval shown. On either bridge.
for (const [name, bridge] of [["legacy", legacy], ["framed", framed]] as const) {
  Object.assign(globalThis.window, { mako: bridge })
  const id = `fresh-list-${name}`, held1 = "g1.rootAAAA.a", asked = "g1.rootBBBB.b", newer = "g2.rootBBBB.c"
  acpStore.set({ activeKey: id })
  recovery.applyLiveSnapshot(snapshot(id, held1, 1))
  recovery.applyLiveSnapshot(snapshot(id, asked, 1))
  assert.equal(reads.length, 1, `${name}: a start it can't place is read afresh`)
  recovery.listLive([summary(id, newer, 1, { elsewhere: "another device", waitingOn: "Current approval", attention: { kind: "approval", key: "current-ask" } })])
  reads.shift()!(snapshot(id, asked, 1))
  await settle()
  assert.equal(reads.length, 1, `${name}: the listed start is read`)
  reads.shift()!(snapshot(id, newer, 1, [approval("current-ask")]))
  await settle()
  const now = held(id)
  assert.equal(now?.epoch, newer, `${name}: its start is taken`)
  assert.equal(now?.kind === "live" ? now.permission?.id : undefined, "current-ask", `${name}: and its approval shown`)
  assert.equal(reads.length, 0, `${name}: with nothing more to read`)
  acpStore.set({ activeKey: null })
}
// #524's twelfth review: a read out of a Session when it's unlisted (a recapture, a read-back) never brings it back,
// on either bridge.
for (const [name, bridge] of [["legacy", legacy], ["framed", framed]] as const) {
  Object.assign(globalThis.window, { mako: bridge })
  for (const kind of ["recapture", "read-back"] as const) {
    const id = `unlisted-${kind}-${name}`, epoch = "g1.unlistroot.a"
    recovery.applyLiveSnapshot(snapshot(id, epoch, 1))
    const reading = kind === "recapture" ? recovery.recaptureLive(id) : recovery.readBackLive(id).then(() => undefined)
    await settle()
    assert.equal(reads.length, 1, `${name}: the ${kind} is out`)
    recovery.unlistLive([id])
    reads.shift()!(snapshot(id, epoch, 2))
    await reading
    await settle()
    assert.equal(held(id), undefined, `${name}: a ${kind} answered after its Session was unlisted doesn't bring it back`)
  }
}
// #524's thirteenth review: a read is of the conversation its answer is about. A rewind answers with the fork it makes,
// so a fork that appears on the stream and is unlisted while the rewind is out isn't brought back by its answer; and a
// read whose answer is about a conversation it didn't name (a capture of a session another conversation holds) is
// weighed by what was unlisted while it was out, as one of the conversation it named is.
Object.assign(globalThis.window, { mako: legacy })
{
  const source = "rewind-source", target = "rewind-target", epoch = "g1.rewindrt.a"
  recovery.applyLiveSnapshot(snapshot(source, epoch, 1))
  // SAFETY: a rewind as its card sends it; this bridge reads only the fork's id.
  const rewinding = acp.rewind(source, { id: target, requestId: "rewind-request", expectedId: "rewind-checkpoint" } as never)
  await settle()
  assert.equal(reads.length, 1, "the rewind is out")
  recovery.applyLiveSnapshot(snapshot(target, epoch, 1))
  recovery.unlistLive([target])
  reads.shift()!(snapshot(target, epoch, 2))
  await rewinding
  await settle()
  assert.equal(held(target), undefined, "the unlisted fork isn't brought back by the rewind's answer")
}
{
  const owner = "capture-owner", captured = "capture-asked", epoch = "g1.captureroot.a"
  recovery.applyLiveSnapshot(snapshot(owner, epoch, 1))
  const capturing = recovery.readLive(captured, () => legacy.liveCapture(captured))
  await settle()
  assert.equal(reads.length, 1, "the capture is out")
  const beside = recovery.readBackLive("capture-beside")
  assert.equal(reads.length, 2, "another keyed read is out beside it")
  recovery.unlistLive([owner])
  reads.pop()!(snapshot("capture-beside", epoch, 1))
  await beside
  // Settling another keyed read must keep the unlisting until this capture is answered too.
  reads.shift()!(snapshot(owner, epoch, 2))
  await capturing
  await settle()
  assert.equal(held(owner), undefined, "a capture answered with the unlisted conversation that holds its session doesn't bring it back")
}
// A normal fork answers with its new id; moving to a worktree can instead keep the source conversation. Both replies
// must respect an unlisting of the conversation they actually return. A transfer keeps the existing conversation.
for (const kind of ["fork", "relocated fork", "transfer"] as const) {
  const source = `identity-${kind}-source`, fork = `identity-${kind}-fork`, epoch = "g1.identityroot.a"
  const target = kind === "fork" ? fork : source
  recovery.applyLiveSnapshot(snapshot(source, epoch, 1))
  const pending = kind === "transfer"
    ? submitTransfer(personNow(), source, { id: "identity-transfer", provider: "codex", text: "", attachments: [] })
    : recovery.readLive(fork, () => legacy.liveFork(source, { id: fork }))
  await settle()
  assert.equal(reads.length, 1, `${kind}: the read is out`)
  if (target === fork) recovery.applyLiveSnapshot(snapshot(target, epoch, 1))
  recovery.unlistLive([target])
  reads.shift()!(snapshot(target, epoch, 2))
  await pending
  await settle()
  assert.equal(held(target), undefined, `${kind}: its answer doesn't bring back the unlisted conversation`)
  // Unlisting only retires reads already out. A later intentional read can take the conversation again.
  answer = () => snapshot(target, epoch, 3)
  if (kind === "transfer") await recovery.readBackLive(source)
  else await recovery.readLive(fork, () => legacy.liveFork(source, { id: fork }))
  answer = undefined
  assert.equal(held(target)?.revision, 3, `${kind}: a read begun after unlisting can take the conversation`)
}
// A read can confirm durable acceptance even when a newer batch overtakes its snapshot. Restoring that start must
// settle its outbox command without replaying the start or replacing the newer state.
{
  Object.assign(globalThis.window, { mako: legacy })
  const id = "start-receipt", epoch = "g1.startreceipt.a"
  const receipt: LiveSnapshot = { ...snapshot(id, epoch, 1), requests: [{ id: "start-request", text: "Go", attachments: [], createdAt: 1, status: "completed" }] }
  recovery.applyLiveSnapshot(receipt)
  const entries = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    get length() { return entries.size },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  } })
  const { beginDelivery, deliveryState, saveMessage } = await import("../src/state/message-outbox")
  const command: Extract<import("../src/state/message-outbox").OutboxCommand, { kind: "start" }> = {
    kind: "start", draftKey: "start-receipt", args: ["codex", "/fixture", {
      conversationId: id, initialRequest: { id: "start-request", text: "Go", attachments: [] },
    }],
  }
  saveMessage(command)
  assert.equal(await beginDelivery("start-request"), true)
  assert.equal(deliveryState("start-request"), "checking")
  let settled = false
  const restoring = restorePendingStart(command).then(() => { settled = true })
  await settle()
  assert.equal(reads.length, 1, "the durable start's receipt is being read")
  recovery.applyLiveBatch(batch(id, epoch, 2))
  reads.shift()!(receipt)
  await settle()
  assert.equal(settled, true, "an overtaken receipt still confirms acceptance without another start")
  assert.equal(reads.length, 0, "no replay or second receipt read")
  assert.equal(held(id)?.revision, 2, "the newer batch still stands")
  await restoring
  assert.equal(deliveryState("start-request"), undefined, "the receipt retired the saved command")
  await restorePendingStart(command)
  assert.equal(reads.length, 0, "a retired command no longer starts recovery")
}
// A listed project's first message is either an editable draft there or a pending receipt, never both.
{
  const { beginStart, launch } = await import("../src/state/acp-start")
  const { draftText, draftsStore, rememberDraft } = await import("../src/state/drafts")
  const { newDraftKey } = await import("../src/state/project-draft")
  const { cloudAccountStore } = await import("../src/state/cloud-account")
  const { identifyMessage, pendingMessages, refusedDelivery } = await import("../src/state/message-outbox")
  const { preserveSendingDraft, settleSendingDraft, interruptSendingDraft, sendRecoveryStore } = await import("../src/state/send-recovery")
  const source = { account: "account", device: "source", generation: 1, session: "s", conversation: "c", thread: "t" }
  const cwd = "/fixture"
  const projectDraft = { key: newDraftKey(), folder: cwd, account: source.account, cloud: false, device: source.device,
    owner: { source, name: "Source", offline: false, folder: cwd } }
  // SAFETY: only the signed-in account ID from the desktop is used for receipt recovery.
  const account = { state: { status: "signed-in", account: { id: source.account }, device: { id: "here" }, connection: "connected" } } as never
  cloudAccountStore.set({ account })
  const text = "Keep the edited first message"
  const other = newDraftKey()
  rememberDraft(other, text)
  let starts = 0
  const send = async (failure: Error, requestId?: string) => {
    Object.assign(legacy, { liveStart: async () => { starts++; throw failure } })
    const starting = beginStart(personNow(), { cwd, harness: "fixture", projectDraft, blocks: [{ type: "user", text }], hiddenUserPrompt: null })
    answer = id => snapshot(id, "g1.project.a", 1)
    const files: import("../src/lib/types").PromptAttachment[] = []
    if (requestId) identifyMessage(files, requestId)
    return launch(starting, { device: source.device, listedProject: source, tuning: {} }, text, files)
  }
  for (const failure of [new AdmissionRefusedError("Unsupported start on older device"), new OwnerUnavailableError(false)]) {
    assert.equal(await send(failure), false)
    assert.equal(draftText(projectDraft.key), "", "the active composer restores an immediate refusal")
    assert.equal(pendingMessages().length, 0)
  }
  for (const refused of [true, false]) {
    const before = starts
    const copy = preserveSendingDraft({ key: projectDraft.key, project: projectDraft, text, attachments: [],
      plans: [{ type: "proposed-plan", id: "plan", text: "Plan", status: "proposed" }] })
    assert.ok(copy)
    assert.equal(await send(new OwnerUnavailableError(true), copy), true)
    settleSendingDraft(copy)
    const command = pendingMessages()[0]
    assert.ok(command?.kind === "start")
    const request = command.args[2].initialRequest
    assert.ok(request)
    assert.equal(request.id, copy)
    removeAcpConversation(command.args[2].conversationId)
    await restorePendingStart(command)
    assert.equal(draftText(projectDraft.key), "", "an unknown result is not a sendable draft")
    assert.equal(starts, before + 1)
    if (refused) refusedDelivery(request.id, "start", true)
    else answer = id => ({ ...snapshot(id, "g1.project.a", 2), requests: [{ ...request, createdAt: 1, status: "completed" }] })
    cloudAccountStore.set({ account: undefined })
    await restorePendingStart(command)
    assert.equal(pendingMessages().length, 1, "another account cannot take the receipt")
    cloudAccountStore.set({ account })
    await settle()
    assert.equal(starts, before + 1, "receipt checks cannot resend a start")
    assert.equal(pendingMessages().length, 0, "the matching account can load after boot without another reconnect")
    assert.equal(draftText(other), text, "a separate draft with identical text survives")
    const restored = draftsStore.get().drafts.find(draft => draft.key === projectDraft.key)
    if (refused) {
      assert.equal(restored?.text, text)
      assert.deepEqual(restored?.project, projectDraft)
      assert.equal(restored?.plans?.[0]?.id, "plan")
      const { clearCapturedDraft } = await import("../src/state/drafts")
      clearCapturedDraft(projectDraft.key, text, restored?.plans)
    } else assert.equal(restored, undefined)
  }
  // A delayed refusal must restore the right revision, even with two sends from the same composer.
  const older = preserveSendingDraft({ key: projectDraft.key, project: projectDraft, text: "Older", attachments: [] })
  const note = preserveSendingDraft({ key: projectDraft.key, project: projectDraft, text: "With comment", attachments: [{
    id: "chip", index: 1, kind: "text", mimeType: "text/plain", name: "Review",
    feedback: { kind: "diff", id: "note", editId: "revision", owner: { folder: cwd } },
    detail: { kind: "comment", path: "a.ts", side: "new", startLine: 1, endLine: 1, source: "diff", code: "a", comment: "Review" },
  }] })
  assert.ok(older && note)
  const before = starts
  assert.equal(await send(new OwnerUnavailableError(true), note), true)
  interruptSendingDraft(note)
  const command = pendingMessages()[0]
  assert.ok(command?.kind === "start")
  assert.equal(command.recovery?.id, note)
  removeAcpConversation(command.args[2].conversationId)
  await restorePendingStart(command)
  assert.ok(sendRecoveryStore.get().interrupted.some(item => item.id === note))
  rememberDraft(projectDraft.key, "Newer")
  refusedDelivery(note, "start", true)
  await restorePendingStart(command)
  assert.equal(starts, before + 1)
  assert.equal(draftText(projectDraft.key), "Newer")
  assert.deepEqual(draftsStore.get().rejected.filter(d => d.key === projectDraft.key)
    .map(d => [d.text, d.attachments[0]?.feedback?.editId]), [["With comment", "revision"]])
  assert.ok(!sendRecoveryStore.get().interrupted.some(item => item.id === note))
  assert.ok(sendRecoveryStore.get().pending.has(older))
  settleSendingDraft(older)
  answer = undefined
}
// A page this window kept from an earlier visit (the web's IndexedDB) draws while the read that opens its conversation
// is out, through the door. The owner's snapshot replaces it whole and is handed on to be kept; a page answered from a
// copy isn't. Once the read has answered, or over a transcript already drawn, a kept page draws nothing.
{
  Object.assign(globalThis.window, { mako: legacy })
  const id = "kept-page", epoch = "g1.keptroot.a"
  const kept: LiveSnapshot[] = []
  const stop = recovery.keepLivePages((page) => kept.push(page))
  recovery.listLive([summary(id, epoch, 5, { elsewhere: "another Mac" })])
  const earlier = { ...snapshot(id, epoch, 3), blocks: [{ type: "text" as const, id: "kept", text: "As it was" }] }
  assert.equal(recovery.previewKeptPage(id, earlier), false, "nothing draws without a read out to replace it")
  const opening = recovery.hydrateLive(id)
  await settle()
  assert.equal(reads.length, 1, "the opening read is out")
  await through("a kept page", id, () => { assert.equal(recovery.previewKeptPage(id, earlier), true) })
  const drawn = held(id)
  assert.ok(drawn?.kind === "live" && !drawn.hydrated && drawn.blocks[0]?.id === "kept", "drawn, and still waiting on its owner")
  assert.equal(recovery.previewKeptPage(id, earlier), false, "a transcript already drawn isn't drawn over")
  reads.shift()!({ ...snapshot(id, epoch, 5), blocks: [{ type: "text", id: "now", text: "As it is" }] })
  await opening
  await settle()
  const now = held(id)
  assert.ok(now?.kind === "live" && now.hydrated && now.blocks.map((block) => block.id).join() === "now", "the owner's page replaces it whole")
  assert.deepEqual(kept.map((page) => page.revision), [5], "and is kept for the next visit")
  assert.equal(recovery.previewKeptPage(id, earlier), false, "a kept page never draws over the owner's")
  stop()
  recovery.unlistLive([id])
  reads.length = 0
}
assert.deepEqual(door.strays, [], "nothing went around the door")
assert.deepEqual(bypassed(), [], "and nothing read around the window's one read")
console.log("Live door: every way in to a conversation's state goes through one door and every snapshot read through one read, a write or read around them is caught, a listing during a fresh read is read after it, and a read out when its Session is unlisted doesn't bring it back, on both bridges; a page kept from an earlier visit draws only while its opening read is out")
process.exit(0)
