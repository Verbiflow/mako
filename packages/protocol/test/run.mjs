import "./wire-version-migration.mjs"
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { runGatewayConformance, runMediaConformance, runSshConformance } from "../dist/conformance.js"
import { SSH_ACK_EVERY_BYTES, SSH_CHUNK_BYTES, SSH_WINDOW_BYTES, SshIncoming, SshOutgoing, SshRefusedError } from "../dist/ssh.js"
import { SSH_VERSION } from "../dist/version.js"
import { CORRELATION_HEADER, GatewayHttpError, RETRY_AFTER_MOST_MS, gatewayCalls, retryAfterMs } from "../dist/gateway-http.js"
import { recordsOverHttp } from "../dist/records-http.js"
import { MOVE_CHECKPOINT_MAX_BYTES, MoveAnswerSchema, MoveCarrySchema, MoveCheckpointSchema, MoveClaimRequestSchema, MoveTreeSchema, ReturnStateSchema, ReturnBeginRequestSchema, treeCut, treeCutWords } from "../dist/moves.js"
import { RECIPE_WIRE_BYTES, recipeFits } from "../dist/recipes.js"
import { recipesOverHttp } from "../dist/recipes-http.js"
import { createFakeGateway } from "../dist/fake-gateway.js"
import { DIRECT_FRAME_BYTES, DIRECT_SEQ_BASE, DirectRouteGroup, directRoutedSession, resumeOn } from "../dist/direct-routes.js"
import { sessionStream, streamConversation } from "../dist/socket.js"
import { AccountSessions } from "../dist/account-sessions.js"
import { AccountEventSchema } from "../dist/account-events.js"
import { AccessChoicesAnswerSchema, AccessChoosingSchema, applyAccessChoosing, sameAccessChoices } from "../dist/access-choices.js"
import { WaitingInputSchema, WaitingMessageSchema, sameWaiting } from "../dist/waiting.js"
import { ATTENTION_SUMMARY_FROM, ATTENTION_WORDS, AttentionKindSchema, asks, attentionFact, attentionHeadline, attentionKey, attentionLine, attentionSummary, foldedBody, needsYouWaiting, questionWaiting, requestWaiting, rowWaitingFor, factStands, noticeTag, readNotice } from "../dist/attention.js"
import { ASKING_VERSION, CONTINUE_VERSION, FIN_STATES_VERSION, FINS_VERSION, FORKS_VERSION, BORROW_LINK_VERSION, SESSION_ORDER_VERSION } from "../dist/version.js"
import { checkpointBundles, namedLikeSecret } from "../dist/device-checkpoints.js"
import { CONTINUE_APPLIED_MAX, ContinueOfferSchema, ContinueStateSchema, cloudRuntimeOf, continueCloudThread, continueHandOver, continueRefusal, continueRefusalText, continueTreeCut, namedUuid as continueUuid } from "../dist/continues.js"
import { ArchivedThreadSchema, LISTED_FINS, ListedSessionSchema, QuietDeviceSchema, ReportedSessionSchema, SessionListingsSchema, SessionsReportSchema, mayReplace, rowsForLink, sameListed } from "../dist/thread-listing.js"
import { CHUNK_HEADER_BYTES, RecordBundleSchema, RecordConflictError, decodeChunkPack, encodeChunkPack, planRecordImport, recordChunks } from "../dist/records.js"
import { BorrowPushSchema } from "../dist/borrow.js"
import {
  CLOSE_CODES,
  PING,
  PONG,
  answerUnreadable,
  clientSessionOverSockets,
  decodeClientFrame,
  decodeGatewayClientFrame,
  encodeClientFrame,
  encodeGatewayClientFrame,
  encodeMediaMessage,
  gatewayOverSockets,
  LINK_VERSION,
  MEDIA_MESSAGE_LIMIT,
  PORT_BODY_LIMIT,
  PORTS_VERSION,
  PORT_SOCKET_LINK_VERSION,
  encodePortSocketMessage,
  decodePortSocketMessage,
  QUIET_VERSION,
  ADVERTISE_LINK_VERSION,
  LEND_LINK_VERSION,
  decodePortHead,
  encodePortHead,
  MediaTooLargeError,
  decodeMediaMessage,
  mediaStreamOf,
  GatewayFrameEnvelopeSchema,
  OperationEnvelopeSchema,
  PROBLEM_DETAIL_LIMIT,
  PROTOCOL_VERSION,
  SUPPORTED_VERSIONS,
  Payload,
  ReplyEnvelopeSchema,
  RuntimeFrameEnvelopeSchema,
  RuntimeRefusedError,
  WireError,
  decodeEventFrame,
  decodeGatewayFrame,
  decodeOperation,
  decodeReply,
  decodeRuntimeFrame,
  encodeEventFrame,
  encodeGatewayFrame,
  encodeOperation,
  encodeReply,
  encodeRuntimeFrame,
  negotiate,
  nextStep,
  offeredCredential,
  problem,
  problemType,
  renewal,
  runtimeLinkOverSocket,
  serveRuntime,
  subprotocols,
  Inbox,
  RuntimeThreads,
  threadStream,
  LiveTail,
  LINGER_MS,
  NUMBERED_LIVE_VERSION,
  WAITING_FOR_VERSION,
  MOVES_VERSION,
  RAIL_VERSION,
  PROMPTED_VERSION,
  StreamCursor,
  followAgainInMs,
  readStreamNotice,
  streamNoticeText,
  ACTION_PATCH_LIVE_FORM,
  ACTION_PATCH_LIVE_VERSION,
  BASE_PATCH_LIVE_FORM,
  BASE_PATCH_LIVE_VERSION,
  COMPACT_LIVE_FORM,
  COMPACT_LIVE_VERSION,
  LIVE_FORM,
  ROSTER_LIVE_FORM,
  linkLiveForm,
  PASSING_THREAD_VERSION,
  WHOLE_LIVE_FORM,
  clientEndpointPath,
  declaredLiveForm,
  frameFor,
  logFor,
  readersForm,
} from "../dist/index.js"

const operation = {
  v: PROTOCOL_VERSION,
  id: "6f1c2a8e-4b1d-4c3a-9f0e-2d7b5a9c1e34",
  op: "thread.send",
  target: { kind: "thread", threadId: "th-1" },
  correlationId: "c-1",
  actor: { kind: "client", client: "web", deviceId: "browser-1" },
  attempt: 1,
}

describe("versions", () => {
  test("both sides settle on the newest version they share", () => {
    assert.equal(negotiate({ min: 1, max: 3 }, { min: 2, max: 5 }), 3)
    assert.equal(negotiate({ min: 1, max: 1 }, { min: 1, max: 1 }), 1)
  })
  test("envelopes stay at version 1 on every link version, so a runtime from before link version 2 reads every operation", () => {
    assert.equal(PROTOCOL_VERSION, 1)
    assert.equal(SUPPORTED_VERSIONS.max, 48)
    const operation = { v: 1, id: crypto.randomUUID(), op: "thread.send", target: { kind: "thread", threadId: "th-1" }, input: Payload.of({}), correlationId: crypto.randomUUID(), actor: { kind: "client", client: "desktop", deviceId: "d-1" }, attempt: 1 }
    assert.equal(decodeOperation(encodeOperation(operation)).v, 1)
  })
  test("an activity frame crosses as its envelope alone", () => {
    const frame = { type: "activity", threadId: "th-1", generation: 3, busy: true, work: ["Codex: a turn"] }
    assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame(frame)), frame)
    assert.throws(() => decodeRuntimeFrame(encodeRuntimeFrame({ ...frame, work: Array.from({ length: 21 }, () => "x") })), WireError)
  })
  test("ranges that don't overlap have no version", () => {
    assert.equal(negotiate({ min: 1, max: 2 }, { min: 3, max: 4 }), null)
  })
})

describe("cursor", () => {
  test("the next number applies, a repeat is dropped, and a jump asks to resume", () => {
    assert.deepEqual(nextStep(4, { seq: 5 }), { kind: "apply" })
    assert.deepEqual(nextStep(4, { seq: 4 }), { kind: "duplicate" })
    assert.deepEqual(nextStep(4, { seq: 2 }), { kind: "duplicate" })
    assert.deepEqual(nextStep(4, { seq: 7 }), { kind: "gap", after: 4 })
  })
})

describe("schemas", () => {
  test("an operation takes no fields it doesn't define", () => {
    assert.equal(OperationEnvelopeSchema.safeParse(operation).success, true)
    assert.equal(
      OperationEnvelopeSchema.safeParse({ ...operation, extra: 1 }).success,
      false
    )
  })
  test("an operation names one target: a Thread or a runtime", () => {
    assert.equal(
      OperationEnvelopeSchema.safeParse({
        ...operation,
        target: { kind: "runtime", runtimeId: "laptop" },
      }).success,
      true
    )
    for (const target of [
      undefined,
      { kind: "thread" },
      { kind: "thread", threadId: "th-1", runtimeId: "laptop" },
      { kind: "account" },
    ])
      assert.equal(
        OperationEnvelopeSchema.safeParse({ ...operation, target }).success,
        false,
        JSON.stringify(target)
      )
  })
  test("a long message is cut, never refused", () => {
    const made = problem("failed", "It failed", "c-1", "unknown", {
      detail: "x".repeat(PROBLEM_DETAIL_LIMIT + 10),
    })
    assert.equal(made.detail.length, PROBLEM_DETAIL_LIMIT)
    assert.ok(made.detail.endsWith("…"))
    assert.equal(
      ReplyEnvelopeSchema.safeParse({
        v: PROTOCOL_VERSION,
        id: operation.id,
        ok: false,
        problem: made,
      }).success,
      true
    )
  })
  test("operation names are lowercase words joined by dots", () => {
    for (const op of ["Thread.send", "thread..send", "thread_send", ".send"])
      assert.equal(
        OperationEnvelopeSchema.safeParse({ ...operation, op }).success,
        false,
        op
      )
  })
  test("a problem names a known type and whether it ran", () => {
    const reply = {
      v: PROTOCOL_VERSION,
      id: operation.id,
      ok: false,
      problem: problem("fenced", "moved", "c-1", "not-applied", {
        generation: 3,
      }),
    }
    assert.equal(ReplyEnvelopeSchema.safeParse(reply).success, true)
    assert.equal(
      ReplyEnvelopeSchema.safeParse({
        ...reply,
        problem: { ...reply.problem, type: "urn:mako:problem:nope" },
      }).success,
      false
    )
    assert.equal(
      ReplyEnvelopeSchema.safeParse({
        ...reply,
        problem: { ...reply.problem, outcome: undefined },
      }).success,
      false
    )
  })
  test("frames reject unknown types and wrong directions", () => {
    assert.equal(
      RuntimeFrameEnvelopeSchema.safeParse({ type: "ping" }).success,
      true
    )
    assert.equal(
      RuntimeFrameEnvelopeSchema.safeParse({
        type: "ack",
        threadId: "th-1",
        generation: 1,
        localSeq: 1,
        seq: 1,
      }).success,
      false
    )
    assert.equal(
      GatewayFrameEnvelopeSchema.safeParse({ type: "ping" }).success,
      false
    )
  })
})

describe("wire", () => {
  const pretty = Payload.encoded('{\n  "files": ["a\\nb"],\n  "size": 1.50\n}')
  const withInput = { ...operation, input: pretty }

  test("every frame comes back as it went, its payload byte for byte", () => {
    const ok = { v: PROTOCOL_VERSION, id: operation.id, ok: true, value: pretty }
    const empty = { v: PROTOCOL_VERSION, id: operation.id, ok: true, seq: 4 }
    const failed = {
      v: PROTOCOL_VERSION,
      id: operation.id,
      ok: false,
      problem: problem("failed", "It failed", "c-1", "unknown"),
    }
    assert.deepEqual(decodeOperation(encodeOperation(withInput)), withInput)
    for (const reply of [ok, empty, failed])
      assert.deepEqual(decodeReply(encodeReply(reply)), reply)
    for (const frame of [
      { type: "ping" },
      { type: "event", threadId: "th-1", generation: 1, localSeq: 1, event: pretty },
      { type: "reply", reply: ok },
      { type: "reply", reply: failed },
    ])
      assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame(frame)), frame)
    for (const frame of [
      { type: "operation", generation: 2, operation: withInput },
      { type: "fence", threadId: "th-1", generation: 2 },
      { type: "borrow", threadId: "th-1", seq: 3, push: { push: "ended", lease: "l-1", why: "revoked" } },
    ])
      assert.deepEqual(decodeGatewayFrame(encodeGatewayFrame(frame)), frame)
    assert.throws(() => decodeGatewayFrame(encodeGatewayFrame({ type: "borrow", threadId: "th-1", seq: 3, push: { push: "ended", lease: "l-1", why: "revoked", value: "x" } })), "a borrow frame holds no value")
    const event = {
      v: PROTOCOL_VERSION,
      stream: "thread:th-1",
      seq: 1,
      at: new Date(0).toISOString(),
      event: pretty,
    }
    assert.deepEqual(decodeEventFrame(encodeEventFrame(event)), event)
  })

  test("the envelope is one line and the payload follows it as its producer wrote it", () => {
    const text = encodeOperation(withInput)
    const end = text.indexOf("\n")
    const { input, ...envelope } = withInput
    assert.equal(text.slice(0, end), JSON.stringify(envelope))
    assert.equal(text.slice(end + 1), input.text)
  })

  test("a payload where there is none, none where there is one, and an envelope that isn't JSON are refused", () => {
    const ping = `${JSON.stringify({ type: "ping" })}\n{}`
    const bare = JSON.stringify({ type: "event", threadId: "th-1", generation: 1, localSeq: 1 })
    const failure = `${encodeReply({
      v: PROTOCOL_VERSION,
      id: operation.id,
      ok: false,
      problem: problem("failed", "It failed", "c-1", "unknown"),
    })}\n"value"`
    const { input: _, ...envelope } = withInput
    for (const [decode, text] of [
      [decodeRuntimeFrame, ping],
      [decodeRuntimeFrame, bare],
      [decodeReply, failure],
      [decodeOperation, JSON.stringify(envelope)],
      [decodeOperation, `{"v":1,\n"id":"x"}\n{}`],
      [decodeReply, "not json"],
      [decodeGatewayFrame, `${JSON.stringify({ type: "nope" })}`],
    ])
      assert.throws(() => decode(text), WireError, text)
  })

  test("a payload is decoded by its consumer, which learns then whether its producer sent JSON", () => {
    assert.deepEqual(Payload.encoded('{ "a" : [1.50] }').decode(), { a: [1.5] })
    assert.throws(() => Payload.encoded("{").decode(), SyntaxError)
  })
})

describe("the fake gateway passes the conformance suite", () => {
  runGatewayConformance(async () => createFakeGateway(), test)
})

const client = { kind: "client", client: "desktop", deviceId: "desk-1" }
const call = (target, input, extra = {}) => ({
  v: PROTOCOL_VERSION,
  id: crypto.randomUUID(),
  op: "files.read",
  target,
  input: Payload.of(input),
  correlationId: crypto.randomUUID(),
  actor: client,
  attempt: 1,
  ...extra,
})
const laptop = { kind: "runtime", runtimeId: "laptop" }
const answer = (operation, value) => ({
  v: PROTOCOL_VERSION,
  id: operation.id,
  ok: true,
  value: Payload.of(value),
})

describe("a Thread whose runtime is asleep", () => {
  test("takes an operation marked defer without waking it, answers deferred, and delivers it in order when its runtime is back", async () => {
    const gateway = createFakeGateway()
    const session = await gateway.connectClient(client)
    const thread = { kind: "thread", threadId: "th-sleep" }
    const close = call(thread, { name: "close" }, { op: "host.live-close", whenAsleep: "defer" })
    const first = await session.call(close)
    assert.deepEqual({ ok: first.ok, deferred: first.deferred }, { ok: true, deferred: true })
    assert.deepEqual((await session.call({ ...close, attempt: 2 })).deferred, true, "a repeat of its id is answered the same")
    const plain = await session.call(call(thread, { name: "read" }))
    assert.equal(plain.ok, false, "one not marked defer is still refused while nobody runs the Thread")
    assert.deepEqual(gateway.deferred("th-sleep"), [close.id])
    const seen = []
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "machine", build: "test", handle: async (operation) => (seen.push(operation.input.decode().name), answer(operation, null)) })
    await gateway.assign("th-sleep", "machine")
    while (!seen.length) await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(seen, ["close"])
    assert.deepEqual(gateway.deferred("th-sleep"), [])
    runtime.close()
    await runtime.done
    await gateway.close()
  })

  test("an operation's envelope may ask to be deferred, and a reply may say it was", () => {
    const { input: _input, ...envelope } = call(laptop, null)
    assert.equal(OperationEnvelopeSchema.safeParse({ ...envelope, whenAsleep: "defer" }).success, true)
    assert.equal(OperationEnvelopeSchema.safeParse({ ...envelope, whenAsleep: "later" }).success, false)
    assert.equal(OperationEnvelopeSchema.safeParse({ ...envelope, ahead: true }).success, true)
    assert.equal(OperationEnvelopeSchema.safeParse({ ...envelope, ahead: false }).success, false)
    assert.equal(OperationEnvelopeSchema.safeParse({ ...envelope, repeatable: true }).success, true)
    assert.equal(OperationEnvelopeSchema.safeParse({ ...envelope, repeatable: false }).success, false)
    assert.equal(ReplyEnvelopeSchema.safeParse({ v: PROTOCOL_VERSION, id: crypto.randomUUID(), ok: true, deferred: true }).success, true)
  })
})

describe("an operation its caller calls repeatable", () => {
  test("reaches the runtime without the gateway's own word, which a runtime on an older protocol would refuse", async () => {
    const gateway = createFakeGateway()
    const session = await gateway.connectClient(client)
    const seen = []
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "machine", build: "test", handle: async (operation) => (seen.push(operation), answer(operation, null)) })
    const thread = { kind: "thread", threadId: "th-repeatable" }
    await gateway.assign("th-repeatable", "machine")
    const reply = await session.call(call(thread, { name: "start" }, { op: "host.live-start", repeatable: true }))
    assert.equal(reply.ok, true)
    assert.equal(seen.length, 1)
    assert.equal("repeatable" in seen[0], false)
    runtime.close()
    await runtime.done
    await gateway.close()
  })
})

describe("a window's passive look", () => {
  test("reaches a runtime that runs without the gateway's own word, and is answered at once, unapplied, while none does", async () => {
    const gateway = createFakeGateway()
    const session = await gateway.connectClient(client)
    const seen = []
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "machine", build: "test", handle: async (operation) => (seen.push(operation), answer(operation, null)) })
    const thread = { kind: "thread", threadId: "th-passive" }
    await gateway.assign("th-passive", "machine")
    assert.equal((await session.call(call(thread, { name: "status" }, { op: "host.thread-app", passive: true }))).ok, true)
    assert.equal("passive" in seen[0], false)
    runtime.close()
    await runtime.done
    const asleep = await session.call(call(thread, { name: "status" }, { op: "host.thread-app", passive: true }))
    assert.equal(asleep.ok, false)
    assert.equal(asleep.problem.outcome, "not-applied")
    await gateway.close()
  })
})

describe("a device's runtime whose link just dropped", () => {
  const device = { kind: "runtime", runtimeId: "d-mac" }
  const serve = async (gateway, seen) =>
    serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-mac", build: "test", handle: async (operation) => (seen.push(operation.id), answer(operation, "taken")) })

  test("keeps a client's operation for its next link, sends it there once, and a repeat of its id joins it", async () => {
    const gateway = createFakeGateway({ nextLinkWaitMs: 60_000 })
    const session = await gateway.connectClient(client)
    const seen = []
    const first = await serve(gateway, seen)
    first.close()
    await first.done
    const operation = call(device, { name: "approve" }, { op: "host.live-permission" })
    const held = session.call(operation)
    const repeat = session.call({ ...operation, attempt: 2 })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(seen, [], "nothing goes while the link is down")
    const second = await serve(gateway, seen)
    const [reply, repeated] = await Promise.all([held, repeat])
    assert.equal(reply.ok, true)
    assert.equal(reply.value.decode(), "taken")
    assert.equal(repeated.ok, true)
    assert.deepEqual(seen, [operation.id], "sent once, on the new link")
    second.close()
    await second.done
    await gateway.close()
  })

  test("answers it unapplied once the link has been down that long, and keeps nothing past it", async () => {
    const gateway = createFakeGateway({ nextLinkWaitMs: 200 })
    const session = await gateway.connectClient(client)
    const seen = []
    const first = await serve(gateway, seen)
    first.close()
    await first.done
    let answered = false
    const replied = session.call(call(device, { name: "approve" }, { op: "host.live-permission" })).finally(() => (answered = true))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(answered, false, "kept while the wait lasts")
    const reply = await replied
    assert.equal(reply.ok, false)
    assert.equal(reply.problem.outcome, "not-applied")
    const later = await session.call(call(device, { name: "approve" }, { op: "host.live-permission" }))
    assert.equal(later.problem.outcome, "not-applied", "past the hold, refused at once")
    const second = await serve(gateway, seen)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(seen, [], "and its next link is sent nothing")
    second.close()
    await second.done
    await gateway.close()
  })

  /** A first link that takes each operation and never answers, then drops with them in flight. */
  const taking = async (gateway, seen, count) => {
    const first = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-mac", build: "test", handle: (operation) => (seen.push(operation.id), new Promise(() => {})) })
    return { first, taken: async () => { while (seen.length < count) await new Promise((resolve) => setImmediate(resolve)) } }
  }

  test("carries a repeatable operation in flight as the link drops to the next link, and answers it once", async () => {
    const gateway = createFakeGateway({ nextLinkWaitMs: 60_000 })
    const session = await gateway.connectClient(client)
    const seen = []
    const { first, taken } = await taking(gateway, seen, 1)
    const operation = call(device, { name: "approve" }, { op: "host.live-permission", repeatable: true })
    const reply = session.call(operation)
    await taken()
    first.close()
    await first.done
    let answered = false
    void reply.then(() => (answered = true))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(answered, false, "not answered unknown as the link drops")
    const second = await serve(gateway, seen)
    const settled = await reply
    assert.equal(settled.ok, true)
    assert.equal(settled.value.decode(), "taken")
    assert.deepEqual(seen, [operation.id, operation.id], "sent again on the next link, under its one id")
    second.close()
    await second.done
    await gateway.close()
  })

  test("answers an operation in flight that isn't repeatable unknown only once the runtime is back, and never sends it again", async () => {
    const gateway = createFakeGateway({ nextLinkWaitMs: 60_000 })
    const session = await gateway.connectClient(client)
    const seen = []
    const { first, taken } = await taking(gateway, seen, 1)
    // An operation a repeat could do twice (a restart the person asked for), so its client never marks it repeatable.
    const operation = call(device, { name: "restart" }, { op: "host.file-events-restart" })
    const reply = session.call(operation)
    await taken()
    first.close()
    await first.done
    let answered = false
    void reply.then(() => (answered = true))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(answered, false, "not answered while the runtime is away")
    const second = await serve(gateway, seen)
    const settled = await reply
    assert.equal(settled.problem.outcome, "unknown", "the runtime is back: its client checks whether it took it")
    assert.deepEqual(seen, [operation.id], "never sent again")
    second.close()
    await second.done
    await gateway.close()
  })

  test("answers a carried operation unknown, not unapplied, once the link has been down that long", async () => {
    const gateway = createFakeGateway({ nextLinkWaitMs: 30 })
    const session = await gateway.connectClient(client)
    const seen = []
    const { first, taken } = await taking(gateway, seen, 1)
    const reply = session.call(call(device, { name: "approve" }, { op: "host.live-permission", repeatable: true }))
    await taken()
    first.close()
    await first.done
    assert.equal((await reply).problem.outcome, "unknown", "it may have been taken before the link dropped")
    await gateway.close()
  })

  test("keeps nothing for a runtime that said it's going, nor for one that never linked", async () => {
    const gateway = createFakeGateway({ nextLinkWaitMs: 60_000 })
    const session = await gateway.connectClient(client)
    const runtime = await serve(gateway, [])
    assert.equal(runtime.goingQuiet("sleep"), true)
    await runtime.done
    const going = await session.call(call(device, { name: "approve" }, { op: "host.live-permission" }))
    assert.equal(going.problem.outcome, "not-applied")
    const never = await session.call(call({ kind: "runtime", runtimeId: "d-never" }, { name: "approve" }, { op: "host.live-permission" }))
    assert.equal(never.problem.outcome, "not-applied")
    await gateway.close()
  })
})

describe("a runtime served through serveRuntime", () => {
  test("answers operations as they finish, not in the order they came", async () => {
    const gateway = createFakeGateway()
    const release = new Map()
    const runtime = await serveRuntime(await gateway.connectRuntime(), {
      runtimeId: "laptop",
      build: "test",
      handle: (operation) =>
        new Promise((resolve) =>
          release.set(operation.input.decode().name, () =>
            resolve(answer(operation, operation.input.decode().name))
          )
        ),
    })
    const session = await gateway.connectClient(client)
    const slow = session.call(call(laptop, { name: "slow" }))
    const fast = session.call(call(laptop, { name: "fast" }))
    while (release.size < 2)
      await new Promise((resolve) => setImmediate(resolve))
    release.get("fast")()
    assert.equal((await fast).value.decode(), "fast")
    release.get("slow")()
    assert.equal((await slow).value.decode(), "slow")
    runtime.close()
    await runtime.done
    await gateway.close()
  })

  test("says whether it's working, for the Threads it runs, on a gateway that speaks version 2; an older one never hears it", async () => {
    const gateway = createFakeGateway()
    const link = await gateway.connectRuntime()
    const runtime = await serveRuntime(link, { runtimeId: "machine", build: "test", handle: async (operation) => answer(operation, null) })
    await gateway.assign("th-1", "machine")
    while (!runtime.claims().length) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(runtime.version, LINK_VERSION)
    assert.equal(runtime.activity(true, ["Claude Code: a turn"]), true)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual({ busy: gateway.activity("th-1").busy, work: gateway.activity("th-1").work }, { busy: true, work: ["Claude Code: a turn"] })
    runtime.activity(false, [])
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(gateway.activity("th-1").busy, false)
    // Taken by another runtime: what this one says of the Thread no longer counts.
    await gateway.assign("th-1", "elsewhere")
    runtime.activity(true, ["late"])
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(gateway.activity("th-1").busy, false)
    runtime.close()
    // A runtime that negotiated version 1 sends nothing.
    const older = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "old", build: "test", versions: { min: 1, max: 1 }, handle: async (operation) => answer(operation, null) })
    await gateway.assign("th-2", "old")
    while (!older.claims().length) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(older.version, 1)
    assert.equal(older.activity(true, ["x"]), false)
    assert.equal(gateway.activity("th-2"), undefined)
    older.close()
    await gateway.close()
  })

  test("reports its Sessions on a gateway that speaks version 5; an older one never hears it, and version 4's listing is taken and dropped", async () => {
    const gateway = createFakeGateway()
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-mac", build: "test", handle: async (operation) => answer(operation, null) })
    const report = { owned: [{ session: "0b8f3e1a-7c2d-4f6a-9e5b-1d3c8a7f2e60", generation: 1 }], listed: [], gone: [] }
    assert.equal(runtime.sessions(report), true)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(gateway.reports("d-mac"), [report])
    runtime.close()
    const oldLink = await gateway.connectRuntime()
    const older = await serveRuntime(oldLink, { runtimeId: "old", build: "test", versions: { min: 1, max: 4 }, handle: async (operation) => answer(operation, null) })
    assert.equal(older.version, 4)
    assert.equal(older.sessions(report), false)
    await gateway.assign("th-2", "old")
    while (!older.claims().length) await new Promise((resolve) => setImmediate(resolve))
    // A runtime from 2026-10-24 on version 4 sends the listing keyed by cloud Thread: its link holds.
    oldLink.send({ type: "listing", threadId: "th-2", generation: 1, listing: { conversations: [{ id: "c-1", harness: "codex" }] } })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(gateway.reports("old"), [])
    assert.equal(older.claims().length, 1, "its link held")
    older.close()
    await gateway.close()
  })

  test("a conversation's live updates go to whoever watches it: the runtime is told on the first watcher, again on a new link, and once the last has been gone a while", async () => {
    let clock = Date.parse("2026-10-29T12:00:00.000Z")
    const gateway = createFakeGateway({ now: () => new Date(clock) })
    const watching = []
    const serve = async () => serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-mac", build: "test", handle: async (operation) => answer(operation, null), watch: (conversations) => watching.push([...conversations]) })
    let runtime = await serve()
    const watcher = await gateway.connectClient(client)
    const stream = sessionStream("d-mac", "c-1")
    assert.deepEqual(streamConversation(stream), { runtimeId: "d-mac", conversation: "c-1" })
    const first = watcher.subscribe({ stream, after: 0 })
    const second = watcher.subscribe({ stream, after: 0 })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(watching, [["c-1"]], "a new link watches nothing until the first watcher")
    for (const reader of [first, second]) assert.equal(readStreamNotice((await reader.next(1_000)).event.text)?.streamNotice, "head", "each watcher hears the stream's head first")
    assert.equal(runtime.live("c-1", Payload.of({ n: 1 }), { n: 1 }), true)
    assert.deepEqual([(await first.next(1_000)).event.decode(), (await second.next(1_000)).event.decode()], [{ n: 1 }, { n: 1 }])
    runtime.close()
    runtime = await serve()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(watching.at(-1), ["c-1"], "a new link hears what's watched")
    first.close()
    second.close()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(watching.at(-1), ["c-1"], "a stream the last watcher left lingers, so one back from a dropped link misses nothing")
    clock += LINGER_MS
    runtime.live("c-1", Payload.of({ n: 2 }), { n: 2 })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(watching.at(-1), [], "and goes once nobody has watched it for a while")
    runtime.close()
    await gateway.close()
  })

  test("a live stream's tail serves a watcher back from a dropped link, and says to read again past what it keeps; a cursor tells each frame apart", () => {
    const tail = new LiveTail(1_000, { frames: 3 })
    const at = new Date()
    for (const n of [1, 2, 3, 4]) tail.take(`u${n}`, at, { n })
    assert.equal(tail.take("u4 again", at, { n: 4 }), undefined, "a runtime's resend is relayed once")
    assert.equal(tail.head, 1_004)
    assert.deepEqual(tail.since(1_002)?.map((frame) => frame.text), ["u3", "u4"])
    assert.deepEqual(tail.since(1_004), [])
    assert.equal(tail.since(1_000), undefined, "past what it keeps")
    assert.equal(tail.since(999), undefined, "from before the stream began")
    assert.equal(readStreamNotice(tail.opening(1)[0].text)?.streamNotice, "reread")
    const cursor = new StreamCursor("live")
    assert.equal(cursor.resumeAfter(), 0)
    assert.deepEqual(cursor.heard({ seq: 1, text: "an update from a gateway that numbers by the clock" }), { kind: "apply" })
    assert.deepEqual(cursor.heard({ seq: 1_004, text: streamNoticeText({ streamNotice: "head", head: 1_004 }) }), { kind: "notice" })
    assert.equal(cursor.resumeAfter(), 1_004)
    assert.deepEqual(cursor.heard({ seq: 1_005, text: "u5" }), { kind: "apply" })
    assert.deepEqual(cursor.heard({ seq: 1_005, text: "u5" }), { kind: "duplicate" })
    assert.deepEqual(cursor.heard({ seq: 1_007, text: "u7" }), { kind: "gap", after: 1_005 })
    assert.deepEqual(cursor.heard({ seq: 1_008, text: "u8, still on its way" }), { kind: "duplicate" }, "dropped until what was asked for begins")
    assert.deepEqual(cursor.heard({ seq: 1_008, text: streamNoticeText({ streamNotice: "head", head: 1_008 }) }), { kind: "notice" })
    assert.deepEqual(cursor.heard({ seq: 1_006, text: "u6" }), { kind: "apply" })
    assert.deepEqual(cursor.heard({ seq: 1_009, text: streamNoticeText({ streamNotice: "reread", head: 1_009 }) }), { kind: "reread" })
    assert.equal(cursor.last, 1_009)
    const log = new StreamCursor("log", 10)
    assert.deepEqual(log.heard({ seq: 12, text: "{}" }), { kind: "gap", after: 10 })
    assert.deepEqual(log.heard({ seq: 11, text: "{}" }), { kind: "apply" })
    assert.equal(followAgainInMs(0, () => 0.5), 50)
    assert.equal(followAgainInMs(1), 250)
  })

  test("a gateway says the owner's number of each update only on a connection that said it reads them: an older client's strict frames never carry it, and a newer client reads frames without it", async () => {
    const gateway = createFakeGateway()
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-mac", build: "test", handle: async (operation) => answer(operation, null) })
    const stream = sessionStream("d-mac", "c-1")
    const [older, numbered] = [await gateway.connectClient(client), await gateway.connectClient(client, { numbered: true })]
    const [olderReader, numberedReader] = [older.subscribe({ stream, after: 0 }), numbered.subscribe({ stream, after: 0 })]
    await olderReader.next(1_000)
    await numberedReader.next(1_000)
    runtime.live("c-1", Payload.of({ u: 1 }), { n: 7 })
    const [olderFrame, numberedFrame] = [await olderReader.next(1_000), await numberedReader.next(1_000)]
    assert.equal(numberedFrame.n, 7)
    assert.equal(olderFrame.n, undefined)
    const olderWire = encodeGatewayClientFrame({ type: "event", event: olderFrame })
    assert.ok(!olderWire.includes("\"n\":"), "nothing an older client's strict schema refuses")
    const decoded = decodeGatewayClientFrame(olderWire)
    assert.ok(decoded.type === "event" && decoded.event.n === undefined, "and a newer client reads a frame without it")
    // A notice opening a subscription says the owner's number at the head too, only where it's read.
    const [olderAgain, numberedAgain] = [older.subscribe({ stream, after: 0 }), numbered.subscribe({ stream, after: 0 })]
    const [olderNotice, numberedNotice] = [await olderAgain.next(1_000), await numberedAgain.next(1_000)]
    assert.equal(readStreamNotice(numberedNotice.event.text)?.n, 7)
    assert.equal(readStreamNotice(olderNotice.event.text)?.n, undefined)
    assert.ok(!olderNotice.event.text.includes("\"n\":") && olderNotice.n === undefined)
    for (const reader of [olderReader, numberedReader, olderAgain, numberedAgain]) reader.close()
    runtime.close()
    await gateway.close()
  })

  test("a follower keeps its place on each route, resumes the one it moves to from its place there, and reads again where it has none", () => {
    const direct = DIRECT_SEQ_BASE + 5_000
    const cursor = new StreamCursor("live")
    cursor.heard({ seq: direct, text: streamNoticeText({ streamNotice: "head", head: direct }) })
    assert.deepEqual(cursor.heard({ seq: direct + 1, text: "u1" }), { kind: "apply" })
    // Moved to the gateway, where it never was: the gateway can't place a direct number, so it reads again there.
    assert.equal(resumeOn(cursor.resumeAfter(), "gateway", cursor.places()), direct + 1, "no place there: the gateway says to read again")
    assert.deepEqual(cursor.heard({ seq: 2_000, text: streamNoticeText({ streamNotice: "reread", head: 2_000 }) }), { kind: "reread" })
    assert.deepEqual(cursor.heard({ seq: 2_001, text: "u2" }), { kind: "apply" })
    assert.deepEqual(cursor.places(), { direct: direct + 1, gateway: 2_001 })
    // Back on the direct route, from its place there: its head, then what came since.
    assert.equal(resumeOn(cursor.resumeAfter(), "direct", cursor.places()), direct + 1)
    assert.deepEqual(cursor.heard({ seq: direct + 3, text: streamNoticeText({ streamNotice: "head", head: direct + 3 }) }), { kind: "notice" })
    assert.equal(cursor.last, direct + 1, "it holds the direct route's numbering from its place there")
    assert.deepEqual(cursor.heard({ seq: direct + 2, text: "u2, heard on the gateway too" }), { kind: "apply" })
    assert.deepEqual(cursor.heard({ seq: direct + 3, text: "u3" }), { kind: "apply" })
    // A head below its place there is a stream that started over: it reads again.
    assert.equal(resumeOn(cursor.resumeAfter(), "gateway", cursor.places()), 2_001)
    assert.deepEqual(cursor.heard({ seq: 1_500, text: streamNoticeText({ streamNotice: "head", head: 1_500 }) }), { kind: "reread" })
    assert.equal(resumeOn(0, "direct", cursor.places()), 0, "a new watcher starts at the head on either")
  })

  test("a follower that had what a route sent through the other one resumes that route from there", () => {
    const direct = DIRECT_SEQ_BASE + 5_000
    const cursor = new StreamCursor("live")
    cursor.heard({ seq: direct, text: streamNoticeText({ streamNotice: "head", head: direct }) })
    cursor.heard({ seq: direct + 1, text: "u1" })
    cursor.heard({ seq: 2_000, text: streamNoticeText({ streamNotice: "reread", head: 2_000 }) })
    // On the gateway, it had what the direct route sent through u3 by asking the device for it.
    cursor.caughtUp(direct + 3)
    assert.deepEqual(cursor.places(), { direct: direct + 3, gateway: 2_000 })
    assert.equal(cursor.last, 2_000, "its place on the route it's on is its own")
    cursor.caughtUp(direct + 2)
    assert.equal(cursor.places().direct, direct + 3, "never back")
    cursor.caughtUp(2_500)
    assert.deepEqual(cursor.places(), { direct: direct + 3, gateway: 2_000 }, "nor on the route it's on")
    assert.equal(resumeOn(cursor.resumeAfter(), "direct", cursor.places()), direct + 3)
  })

  test("what a follower had of a direct route through the other one counts by its owner's numbers: the same update relayed again is a repeat", () => {
    const direct = DIRECT_SEQ_BASE + 7
    const cursor = new StreamCursor("live")
    assert.deepEqual(cursor.heard({ seq: direct, n: 7, text: streamNoticeText({ streamNotice: "head", head: direct, n: 7 }) }), { kind: "notice" })
    assert.deepEqual(cursor.heard({ seq: direct + 1, n: 8, text: "u8" }), { kind: "apply" })
    // Dropped to the gateway, which can't place it: what the direct route sent since, 9 and 10, it has from the device.
    assert.deepEqual(cursor.heard({ seq: 2_000, text: streamNoticeText({ streamNotice: "reread", head: 2_000 }) }), { kind: "reread" })
    cursor.caughtUp(direct + 3)
    assert.equal(cursor.n, 10)
    // The gateway relays 9 and 10 too, after its notice: had already, by their owner's numbers.
    assert.deepEqual(cursor.heard({ seq: 2_001, n: 9, text: "u9 again" }), { kind: "duplicate" })
    assert.deepEqual(cursor.heard({ seq: 2_002, n: 10, text: "u10 again" }), { kind: "duplicate" })
    assert.deepEqual(cursor.heard({ seq: 2_003, n: 11, text: "u11" }), { kind: "apply" })
  })

  test("a tail says the owner's number at its head only where its newest update carries it", () => {
    const tail = new LiveTail(100)
    const at = new Date()
    tail.take("u5", at, { n: 5 })
    assert.equal(readStreamNotice(tail.opening(0, WHOLE_LIVE_FORM, true)[0].text)?.n, 5)
    // An update from an owner that says no number (a build from before them): the head is past 5, and no number says where.
    tail.take("u?", at)
    for (const after of [0, 101]) {
      const [notice] = tail.opening(after, WHOLE_LIVE_FORM, true)
      assert.equal(readStreamNotice(notice.text)?.n, undefined, `opened after ${after}`)
    }
  })

  test("a follower whose first subscription went through the gateway resumes a direct route numbered by its owner's numbers from the last it had, reading nothing again", () => {
    const notice = (streamNotice, head, n) => streamNoticeText({ streamNotice, head, ...(n !== undefined && { n }) })
    const cursor = new StreamCursor("live")
    // The gateway numbers the stream by the clock, and says the owner's number of each update to a follower that reads it.
    assert.deepEqual(cursor.heard({ seq: 2_000, n: 40, text: notice("head", 2_000, 40) }), { kind: "notice" })
    assert.deepEqual(cursor.heard({ seq: 2_001, n: 41, text: "u41" }), { kind: "apply" })
    assert.equal(cursor.n, 41)
    // Moved onto the direct route, where it has no place: the route can't place the gateway's number and says to read
    // again, at its head by the owner's numbers. It holds that head already.
    assert.equal(resumeOn(cursor.resumeAfter(), "direct", cursor.places()), 2_001, "no direct place yet")
    assert.deepEqual(cursor.heard({ seq: DIRECT_SEQ_BASE + 41, text: notice("reread", DIRECT_SEQ_BASE + 41, 41) }), { kind: "notice" }, "nothing to read again")
    assert.equal(cursor.places().direct, DIRECT_SEQ_BASE + 41)
    assert.deepEqual(cursor.heard({ seq: DIRECT_SEQ_BASE + 42, n: 42, text: "u42" }), { kind: "apply" })

    // Another follower, behind the direct route when it moves: asked again from its own number there, once.
    const behind = new StreamCursor("live")
    behind.heard({ seq: 2_000, n: 40, text: notice("head", 2_000, 40) })
    behind.heard({ seq: 2_001, n: 41, text: "u41" })
    assert.deepEqual(behind.heard({ seq: DIRECT_SEQ_BASE + 43, text: notice("reread", DIRECT_SEQ_BASE + 43, 43) }), { kind: "gap", after: DIRECT_SEQ_BASE + 41 })
    assert.equal(resumeOn(behind.resumeAfter(), "direct", behind.places()), DIRECT_SEQ_BASE + 41)
    assert.deepEqual(behind.heard({ seq: DIRECT_SEQ_BASE + 43, text: notice("head", DIRECT_SEQ_BASE + 43, 43) }), { kind: "notice" })
    assert.deepEqual(behind.heard({ seq: DIRECT_SEQ_BASE + 42, n: 42, text: "u42" }), { kind: "apply" })
    assert.deepEqual(behind.heard({ seq: DIRECT_SEQ_BASE + 43, n: 43, text: "u43" }), { kind: "apply" })
    // Back on the gateway, from its place there: what the gateway relayed since, 42 and 43, it had through the direct
    // route, a repeat by its owner's number whatever the gateway's.
    assert.deepEqual(behind.heard({ seq: 2_003, n: 43, text: notice("head", 2_003, 43) }), { kind: "notice" })
    assert.deepEqual(behind.heard({ seq: 2_002, n: 42, text: "u42 again" }), { kind: "duplicate" })
    assert.deepEqual(behind.heard({ seq: 2_003, n: 43, text: "u43 again" }), { kind: "duplicate" })
    assert.deepEqual(behind.heard({ seq: 2_004, n: 44, text: "u44" }), { kind: "apply" })
    // Asked by its number, a direct route that says to read again no longer keeps that far back: read again, once.
    assert.deepEqual(behind.heard({ seq: DIRECT_SEQ_BASE + 2_000, text: notice("reread", DIRECT_SEQ_BASE + 2_000, 2_000) }), { kind: "reread" })
  })

  test("a follower of a gateway or device that says no owner's numbers places itself by each route's own, as before", () => {
    const cursor = new StreamCursor("live")
    cursor.heard({ seq: 2_000, text: streamNoticeText({ streamNotice: "head", head: 2_000 }) })
    assert.deepEqual(cursor.heard({ seq: 2_001, text: "u1" }), { kind: "apply" })
    assert.equal(cursor.n, undefined)
    assert.deepEqual(cursor.places(), { gateway: 2_001 })
    // A device whose direct route says no owner's numbers can't be resumed from the gateway's: it reads again there.
    assert.deepEqual(cursor.heard({ seq: DIRECT_SEQ_BASE + 9, text: streamNoticeText({ streamNotice: "reread", head: DIRECT_SEQ_BASE + 9 }) }), { kind: "reread" })
    // And a device that says them, under a gateway that doesn't: no number to go by, so the same.
    const under = new StreamCursor("live")
    under.heard({ seq: 2_000, text: streamNoticeText({ streamNotice: "head", head: 2_000 }) })
    under.heard({ seq: 2_001, text: "u1" })
    assert.deepEqual(under.heard({ seq: DIRECT_SEQ_BASE + 9, text: streamNoticeText({ streamNotice: "reread", head: DIRECT_SEQ_BASE + 9, n: 9 }) }), { kind: "reread" })
  })

  test("a live update goes with its runtime's number and trace, and a report with when it went, only on a link that knows them; older links get them without", async () => {
    const gateway = createFakeGateway()
    const sent = []
    const tap = (link) => ({ ...link, send: (frame) => { sent.push(frame); link.send(frame) } })
    const newer = await serveRuntime(tap(await gateway.connectRuntime()), { runtimeId: "d-new", build: "test", handle: async (operation) => answer(operation, null) })
    const older = await serveRuntime(tap(await gateway.connectRuntime()), { runtimeId: "d-old", build: "test", versions: { min: 1, max: NUMBERED_LIVE_VERSION - 1 }, handle: async (operation) => answer(operation, null) })
    const report = { listed: [], gone: [], reportedAt: "2026-10-29T12:00:00.000Z" }
    for (const runtime of [newer, older]) {
      runtime.live("c-1", Payload.of({}), { n: 3, correlationId: "st-1" })
      runtime.sessions(report)
    }
    const of = (type) => sent.filter((frame) => frame.type === type)
    assert.deepEqual(of("live").map(({ n, correlationId }) => [n, correlationId]), [[3, "st-1"], [undefined, undefined]])
    assert.deepEqual(of("sessions").map((frame) => frame.report.reportedAt), ["2026-10-29T12:00:00.000Z", undefined])
    const row = { session: crypto.randomUUID(), thread: crypto.randomUUID(), conversation: "c-1", harness: "codex", state: "idle", createdAt: report.reportedAt, activityAt: report.reportedAt, generation: 1, changedAt: report.reportedAt }
    assert.equal(rowsForLink([row], NUMBERED_LIVE_VERSION)[0].changedAt, report.reportedAt)
    assert.equal(rowsForLink([row], NUMBERED_LIVE_VERSION - 1)[0].changedAt, undefined)
    newer.close()
    older.close()
    await gateway.close()
  })

  test("a runtime going quiet on purpose says so on a link that knows the frame, and its link is let go at once; an older link never hears it", async () => {
    const lines = []
    const gateway = createFakeGateway({ log: (line) => lines.push(line) })
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-mac", build: "test", handle: async (operation) => answer(operation, null) })
    assert.equal(runtime.version, LINK_VERSION)
    assert.equal(runtime.goingQuiet("sleep"), true)
    await runtime.done
    assert.deepEqual(lines.filter((line) => line.event === "going-quiet" || line.event === "disconnected").map((line) => line.event), ["going-quiet", "disconnected"])
    assert.equal(runtime.goingQuiet("quit"), false, "a closed link says nothing")
    const older = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-old", build: "test", versions: { min: 1, max: QUIET_VERSION - 1 }, handle: async (operation) => answer(operation, null) })
    assert.equal(older.goingQuiet("sleep"), false, "a gateway on version 7 never sees the frame; it finds out from the heartbeats")
    assert.equal(lines.filter((line) => line.event === "going-quiet").length, 1)
    assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "going-quiet", reason: "sign-out" })), { type: "going-quiet", reason: "sign-out" })
    assert.throws(() => decodeRuntimeFrame(JSON.stringify({ type: "going-quiet", reason: "bored" })), WireError)
    older.close()
    await gateway.close()
  })

  test("a device hears what it lends and beats for the sessions it serves on a link that knows the frames; an older link hears none and beats nothing", async () => {
    const gateway = createFakeGateway()
    const heard = []
    const lending = { asked: (ask) => heard.push(["asked", ask.ask]), lent: (lease) => heard.push(["lent", lease.id]), ended: (lease, why) => heard.push(["ended", lease, why]) }
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-mac", build: "test", lending, handle: async (operation) => answer(operation, null) })
    const borrower = { account: "a", repository: "acme/shop", thread: "t1", place: { kind: "machine", machine: "m-1" } }
    const ask = { ask: "a1", grant: "g1", resource: { kind: "operation", ref: "ios-simulator" }, ref: "ios-simulator", mode: "relay", borrower, why: "check the page", askPerson: true }
    const lease = { id: "l1", grant: "g1", grantVersion: 1, borrower, resource: { kind: "operation", ref: "ios-simulator" }, source: { kind: "capable", requires: [{ capability: "ios-simulator" }] }, mode: "relay", access: "run", version: "g1", issuedAt: 1, expiresAt: 2, delivery: { transfer: "none", secret: false }, device: "mac", session: { state: "starting", heartbeatMs: 60_000, lastBeat: 1 } }
    assert.equal(gateway.lend("d-mac", { type: "source-ask", ask }), true)
    assert.equal(gateway.lend("d-mac", { type: "lent", lease }), true)
    assert.equal(gateway.lend("d-mac", { type: "lent-ended", lease: "l1", why: "revoked" }), true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(heard, [["asked", "a1"], ["lent", "l1"], ["ended", "l1", "revoked"]])
    assert.equal(runtime.beat("l1"), true)
    assert.equal(runtime.beat("l1", { phase: "booting", percent: 40 }), true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(gateway.beats("d-mac"), [{ lease: "l1" }, { lease: "l1", progress: { phase: "booting", percent: 40 } }])
    const older = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-old", build: "test", versions: { min: 1, max: LEND_LINK_VERSION - 1 }, handle: async (operation) => answer(operation, null) })
    assert.equal(older.beat("l1"), false, "a gateway before version 24 keeps no session alive through it")
    for (const frame of [{ type: "source-ask", ask }, { type: "lent", lease }, { type: "lent-ended", lease: "l1", why: "lost" }]) assert.deepEqual(decodeGatewayFrame(encodeGatewayFrame(frame)), frame)
    assert.throws(() => decodeGatewayFrame(encodeGatewayFrame({ type: "lent-ended", lease: "l1", why: "bored" })), "a lease ends one of the contract's ways")
    assert.throws(() => decodeRuntimeFrame(JSON.stringify({ type: "lease-beat", lease: "l1", progress: { phase: "running", output: "secret" } })), WireError, "progress is a phase, never the output's words")
    runtime.close()
    older.close()
    await gateway.close()
  })

  test("a device says what it can serve and its room on a link that knows the frame; never a value, and an older link never hears it", async () => {
    const gateway = createFakeGateway()
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-mac", build: "test", handle: async (operation) => answer(operation, null) })
    const advertisement = {
      capabilities: [
        { capability: "macos", version: "26.1", attributes: { arch: "arm64" } },
        { capability: "ios-simulator", version: "26.1", attributes: { runtime: "iOS 26.1", device: "iPhone 17 Pro", form: "phone" } },
      ],
      slots: { used: 2, of: 6 },
      load: "14 cores, 36 GB",
      at: 1_000,
    }
    assert.equal(runtime.advertise(advertisement), true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(gateway.advertisements("d-mac"), [advertisement])
    const older = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-old", build: "test", versions: { min: 1, max: ADVERTISE_LINK_VERSION - 1 }, handle: async (operation) => answer(operation, null) })
    assert.equal(older.advertise(advertisement), false, "a gateway before version 23 routes nothing to it by capability")
    assert.deepEqual(gateway.advertisements("d-old"), [])
    assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "advertise", ...advertisement })), { type: "advertise", ...advertisement })
    const token = { capability: "cli", attributes: { command: "gh" }, token: "ghp_x" }
    assert.throws(() => decodeRuntimeFrame(JSON.stringify({ type: "advertise", ...advertisement, capabilities: [token] })), WireError, "a capability carries names, never a value")
    runtime.close()
    older.close()
    await gateway.close()
  })

  test("a handler that throws is answered as internal, with an unknown outcome", async () => {
    const gateway = createFakeGateway()
    const runtime = await serveRuntime(await gateway.connectRuntime(), {
      runtimeId: "laptop",
      build: "test",
      handle: async () => {
        throw new Error("disk on fire")
      },
    })
    const reply = await (
      await gateway.connectClient(client)
    ).call(call(laptop, {}))
    assert.equal(reply.ok, false)
    assert.equal(reply.problem.type, "urn:mako:problem:internal")
    assert.equal(reply.problem.outcome, "unknown")
    assert.equal(reply.problem.detail, "disk on fire")
    runtime.close()
    await gateway.close()
  })

  test("follows assign and fence, and refuses work for a Thread it no longer runs", async () => {
    const gateway = createFakeGateway()
    const frames = []
    const runtime = await serveRuntime(await gateway.connectRuntime(), {
      runtimeId: "laptop",
      build: "test",
      handle: async (operation, generation) => answer(operation, generation),
      onFrame: (frame) => frames.push(frame.type),
    })
    const generation = await gateway.assign("th-1", "laptop")
    const session = await gateway.connectClient(client)
    const thread = { kind: "thread", threadId: "th-1" }
    assert.equal(
      (await session.call(call(thread, {}))).value.decode(),
      generation
    )
    assert.equal(runtime.generation("th-1"), generation)

    await gateway.assign("th-1", "elsewhere")
    while (runtime.generation("th-1") !== undefined)
      await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(frames, ["assign", "operation", "fence"])
    runtime.close()
    await gateway.close()
  })

  test("a refused enrolment throws with the gateway's reason", async () => {
    const gateway = createFakeGateway()
    await assert.rejects(
      serveRuntime(await gateway.connectRuntime(), {
        runtimeId: "laptop",
        build: "test",
        versions: { min: SUPPORTED_VERSIONS.max + 1, max: SUPPORTED_VERSIONS.max + 1 },
        handle: async () => assert.fail("never called"),
      }),
      (error) =>
        error instanceof RuntimeRefusedError &&
        error.problem.type === "urn:mako:problem:unsupported-version"
    )
    await gateway.close()
  })

  test("renews its link's token when it's due; a refused renewal ends the link", async () => {
    const seen = []
    const gateway = createFakeGateway({ renew: (token) => (token === "good" ? 1_800_000_000 : undefined) })
    const link = await gateway.connectRuntime()
    const tokens = ["good", "bad"]
    const runtime = await serveRuntime(link, {
      runtimeId: "laptop",
      build: "test",
      handle: async (operation) => answer(operation, null),
      credential: { token: async () => tokens.shift(), renewInMs: () => 0 },
      onFrame: (frame) => seen.push(frame.type),
    })
    await runtime.done
    assert.deepEqual(seen, ["renewed", "refused"])
  })
  test("a credential rides as the second subprotocol, read back only beside mako.v1", () => {
    assert.deepEqual(subprotocols("t-1"), ["mako.v1", "mako.token.t-1"])
    assert.equal(offeredCredential(subprotocols("t-1").join(", ")), "t-1")
    assert.equal(offeredCredential("mako.token.t-1"), undefined, "without mako.v1")
    assert.equal(offeredCredential("mako.v1, mako.token."), undefined, "an empty credential")
    assert.equal(offeredCredential(null), undefined)
  })
  test("a token supply that fails is tried again, and a renewal left unanswered is sent again", async () => {
    const sent = []
    let calls = 0
    const renewing = renewal(
      { token: async () => (++calls === 1 ? Promise.reject(new Error("offline")) : `t-${calls}`), renewInMs: () => 0 },
      (token) => sent.push(token)
    )
    await new Promise((resolve) => setTimeout(resolve, 2_300))
    assert.deepEqual(sent, ["t-2"], "after the failed supply, one more try a second later")
    renewing.renewed()
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    assert.deepEqual(sent, ["t-2", "t-3"], "once renewed, the next one is on schedule")
    renewing.stop()
  })
  test("a runtime knows the Threads it runs, to claim them on its next link, and why its link ended", async () => {
    const gateway = createFakeGateway()
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "laptop", build: "test", handle: async (operation) => answer(operation, null) })
    const generation = await gateway.assign("th-1", "laptop")
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(runtime.claims(), [{ threadId: "th-1", generation }])
    await gateway.close()
    assert.equal(await runtime.ended, undefined, "closed, not refused")
    const next = await serveRuntime(await createFakeGateway({ renew: () => undefined }).connectRuntime(), {
      runtimeId: "laptop",
      build: "test",
      threads: runtime.claims(),
      handle: async (operation) => answer(operation, null),
      credential: { token: async () => "t", renewInMs: () => 0 },
    })
    assert.equal((await next.ended)?.type, "urn:mako:problem:unauthorized")
  })
  test("sends heartbeats at the pace the gateway asked for, and stops once closed", async () => {
    const gateway = createFakeGateway({ heartbeatMs: 5 })
    const link = await gateway.connectRuntime()
    let beats = 0
    const counted = {
      ...link,
      send: (frame) => {
        if (frame.type === "ping") beats++
        link.send(frame)
      },
      next: link.next,
      frames: link.frames,
      close: link.close,
      get closed() {
        return link.closed
      },
    }
    const runtime = await serveRuntime(counted, {
      runtimeId: "laptop",
      build: "test",
      handle: async (operation) => answer(operation, null),
    })
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.ok(beats >= 3, `${beats} heartbeats in 40 ms`)
    runtime.close()
    await runtime.done
    const after = beats
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(beats, after)
    await gateway.close()
  })
})

/** A link the test plays the gateway's side of: what the runtime sent, and frames pushed to it. */
function scriptedLink() {
  const inbox = new Inbox()
  const sent = []
  let closed = false
  return {
    sent,
    push: (frame) => inbox.push(frame),
    events: () => sent.filter((frame) => frame.type === "event").map((frame) => frame.localSeq),
    send: (frame) => {
      if (!closed) sent.push(frame)
    },
    sendUnchecked: () => {},
    next: (timeoutMs) => inbox.next(timeoutMs),
    frames: () => inbox,
    close: () => {
      closed = true
      inbox.close()
    },
    get closed() {
      return closed
    },
  }
}
const settle = () => new Promise((resolve) => setImmediate(resolve))
const enrolled = { type: "enrolled", version: PROTOCOL_VERSION, heartbeatMs: 60_000 }

describe("a runtime's outbox", () => {
  test("a Thread's events reach its stream in order and are dropped once acknowledged", async () => {
    const gateway = createFakeGateway()
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "laptop", build: "test", handle: async (operation) => answer(operation, null) })
    await gateway.assign("th-1", "laptop")
    while (runtime.generation("th-1") === undefined) await settle()
    assert.deepEqual([1, 2, 3].map((n) => runtime.emit("th-1", Payload.of({ n }))), [1, 2, 3])
    assert.equal(runtime.emit("th-other", Payload.of({})), undefined, "not a Thread it runs")
    const stream = (await gateway.connectClient(client)).subscribe({ stream: threadStream("th-1"), after: 0 })
    const seen = []
    while (seen.length < 3) seen.push((await stream.next()).event.decode().n)
    assert.deepEqual(seen, [1, 2, 3])
    runtime.close()
    await gateway.close()
  })

  test("what was emitted with no link up goes on the next link, after its enrolment, and is recorded once", async () => {
    const gateway = createFakeGateway()
    const generation = await gateway.assign("th-1", "laptop")
    const threads = new RuntimeThreads({ claims: [{ threadId: "th-1", generation }] })
    threads.emit("th-1", Payload.of("offline-1"))
    const first = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    threads.emit("th-1", Payload.of("online"))
    while (threads.stats()[0].waiting) await settle()
    first.close()
    await first.done
    threads.emit("th-1", Payload.of("offline-2"))
    assert.equal(threads.stats()[0].waiting, 1)
    const second = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    while (threads.stats()[0].waiting) await settle()
    const stream = (await gateway.connectClient(client)).subscribe({ stream: threadStream("th-1"), after: 0 })
    const seen = []
    for (let i = 0; i < 3; i++) seen.push((await stream.next()).event.decode())
    assert.deepEqual(seen, ["offline-1", "online", "offline-2"])
    const [stats] = threads.stats()
    assert.deepEqual(stats, { ...stats, localSeq: 3, acked: 3, lost: 0 })
    second.close()
    await gateway.close()
  })

  test("what a link took but never acknowledged goes on the next link, and counts as resent", async () => {
    const threads = new RuntimeThreads({ claims: [{ threadId: "th-1", generation: 1 }] })
    const first = scriptedLink()
    first.push(enrolled)
    const runtime = await serveRuntime(first, { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    for (let i = 0; i < 3; i++) runtime.emit("th-1", Payload.of(i))
    first.push({ type: "ack", threadId: "th-1", generation: 1, localSeq: 1, seq: 1 })
    await settle()
    runtime.close()
    const second = scriptedLink()
    second.push(enrolled)
    const again = await serveRuntime(second, { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    assert.deepEqual(second.events(), [2, 3])
    const [stats] = threads.stats()
    assert.deepEqual(stats, { ...stats, sent: 5, acked: 1, resent: 2, waiting: 2 })
    again.close()
  })

  test("a rejection it may recover from sends that event and everything after it again, once", async () => {
    const link = scriptedLink()
    link.push(enrolled)
    const threads = new RuntimeThreads({ claims: [{ threadId: "th-1", generation: 2 }] })
    const runtime = await serveRuntime(link, { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    for (let i = 0; i < 4; i++) runtime.emit("th-1", Payload.of(i))
    assert.deepEqual(link.events(), [1, 2, 3, 4])
    const unavailable = (localSeq) => ({ type: "rejected", threadId: "th-1", generation: 2, localSeq, problem: problem("unavailable", "not taken", "c", "not-applied") })
    link.push({ type: "ack", threadId: "th-1", generation: 2, localSeq: 1, seq: 10 })
    // The batch holding 2 failed; 3 and 4 were already on their way, and the gateway refused them too.
    link.push(unavailable(2))
    link.push(unavailable(3))
    link.push(unavailable(4))
    await settle()
    assert.deepEqual(link.events(), [1, 2, 3, 4, 2, 3, 4], "sent again from 2, once")
    // The resend failed as well: from 2 again.
    link.push(unavailable(2))
    await settle()
    assert.deepEqual(link.events().slice(7), [2, 3, 4])
    for (const localSeq of [2, 3, 4]) link.push({ type: "ack", threadId: "th-1", generation: 2, localSeq, seq: 9 + localSeq })
    link.push(unavailable(3))
    await settle()
    assert.equal(threads.stats()[0].waiting, 0)
    assert.equal(threads.stats()[0].seq, 13)
    assert.equal(link.events().length, 10, "a late rejection of an acknowledged event sends nothing")
    link.push({ type: "rejected", threadId: "th-1", generation: 1, localSeq: 1, problem: problem("unavailable", "old", "c", "not-applied") })
    await settle()
    assert.equal(link.events().length, 10, "a rejection under another generation isn't this one's")
    runtime.close()
  })

  test("a fence, or a rejection as fenced, drops the Thread and what it was owed", async () => {
    const link = scriptedLink()
    link.push(enrolled)
    const threads = new RuntimeThreads({ claims: [{ threadId: "th-1", generation: 1 }, { threadId: "th-2", generation: 1 }] })
    const runtime = await serveRuntime(link, { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    runtime.emit("th-1", Payload.of("a"))
    runtime.emit("th-2", Payload.of("b"))
    link.push({ type: "fence", threadId: "th-1", generation: 2 })
    link.push({ type: "rejected", threadId: "th-2", generation: 1, localSeq: 1, problem: problem("fenced", "moved", "c", "not-applied", { generation: 2 }) })
    await settle()
    assert.deepEqual(threads.claims(), [])
    assert.equal(runtime.emit("th-1", Payload.of("late")), undefined)
    link.push({ type: "assign", threadId: "th-1", generation: 3 })
    await settle()
    assert.equal(runtime.emit("th-1", Payload.of("again")), 1, "a new generation numbers from 1")
    runtime.close()
  })

  test("numbers reserved on disk carry over a restart, and nothing past the reservation is sent before it's written", async () => {
    const disk = new Map()
    const writes = []
    const numbers = {
      reserved: (threadId, generation) => disk.get(`${threadId}:${generation}`) ?? 0,
      reserve: (threadId, generation, upTo) =>
        new Promise((resolve) => writes.push(() => {
          disk.set(`${threadId}:${generation}`, upTo)
          resolve()
        })),
    }
    const link = scriptedLink()
    link.push(enrolled)
    const threads = new RuntimeThreads({ claims: [{ threadId: "th-1", generation: 4 }], numbers })
    const runtime = await serveRuntime(link, { runtimeId: "m-1", build: "test", threads, handle: async (operation) => answer(operation, null) })
    runtime.emit("th-1", Payload.of(1))
    runtime.emit("th-1", Payload.of(2))
    assert.deepEqual(link.events(), [], "waiting for the reservation")
    assert.equal(writes.length, 1, "one write for the block")
    writes.shift()()
    await settle()
    assert.deepEqual(link.events(), [1, 2])
    runtime.close()
    const restarted = new RuntimeThreads({ claims: [{ threadId: "th-1", generation: 4 }], numbers })
    assert.equal(restarted.emit("th-1", Payload.of(3)), 1_001, "after what the last process reserved")
    assert.equal(writes.length, 1)
  })

  test("what a kept Thread was owed when its runtime stopped goes again under its own numbers, and the gateway records it once", async () => {
    const gateway = createFakeGateway()
    const generation = await gateway.assign("rl-1", "laptop")
    // The disk a restart finds: the numbers reserved, and what each kept Thread is owed.
    const disk = { numbers: new Map(), owed: new Map(), dropped: [] }
    const numbers = {
      reserved: (threadId, gen) => disk.numbers.get(`${threadId}:${gen}`) ?? 0,
      reserve: async (threadId, gen, upTo) => void disk.numbers.set(`${threadId}:${gen}`, upTo),
    }
    const owed = {
      keeps: (threadId) => threadId.startsWith("rl-"),
      owed: (threadId, gen) => [...(disk.owed.get(threadId) ?? new Map()).values()].filter((each) => each.generation === gen).map((each) => ({ localSeq: each.localSeq, event: each.event })),
      owe: (threadId, gen, event) => {
        const kept = disk.owed.get(threadId) ?? new Map()
        kept.set(event.localSeq, { ...event, generation: gen })
        disk.owed.set(threadId, kept)
      },
      paid: (threadId, _gen, localSeq) => disk.owed.get(threadId)?.delete(localSeq),
      dropped: (threadId) => (disk.owed.delete(threadId), disk.dropped.push(threadId)),
    }
    const first = new RuntimeThreads({ claims: [{ threadId: "rl-1", generation }, { threadId: "th-2", generation }], numbers, owed })
    const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "laptop", build: "test", threads: first, handle: async (operation) => answer(operation, null) })
    runtime.emit("rl-1", Payload.of("before"))
    for (;;) {
      await settle()
      if (!first.stats().find((each) => each.threadId === "rl-1").waiting) break
    }
    assert.equal(disk.owed.get("rl-1").size, 0, "an acknowledged event is owed no more")
    runtime.close()
    await runtime.done
    // Off the network, then the process stops: two events owed, and only the kept Thread's are on disk.
    first.emit("rl-1", Payload.of("offline 1"), "trace-1", Payload.of("compact 1"))
    first.emit("rl-1", Payload.of("offline 2"))
    first.emit("th-2", Payload.of("not kept"))
    assert.deepEqual([...disk.owed.get("rl-1").values()].map((each) => [each.localSeq, JSON.parse(each.event), each.correlationId]), [[2, "offline 1", "trace-1"], [3, "offline 2", undefined]])
    assert.equal(disk.owed.get("th-2"), undefined, "a Thread the store doesn't keep writes nothing")

    const restarted = new RuntimeThreads({ claims: [{ threadId: "rl-1", generation }], numbers, owed })
    assert.deepEqual(restarted.stats().map((each) => [each.threadId, each.waiting]), [["rl-1", 2]], "taken back as it's claimed")
    assert.equal(restarted.emit("rl-1", Payload.of("after")), 1_001, "a new event is numbered past the reservation")
    const again = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "laptop", build: "test", threads: restarted, handle: async (operation) => answer(operation, null) })
    while (restarted.stats()[0].waiting) await settle()
    const stream = (await gateway.connectClient(client)).subscribe({ stream: threadStream("rl-1"), after: 0 })
    const seen = []
    for (let i = 0; i < 4; i++) seen.push((await stream.next()).event.decode())
    assert.deepEqual(seen, ["before", "offline 1", "offline 2", "after"], "in order, none lost to the restart")
    assert.equal(disk.owed.get("rl-1").size, 0)
    again.close()
    await again.done
    // A process that stopped after the gateway recorded an event but before its acknowledgement arrived owes it still.
    owed.owe("rl-1", generation, { localSeq: 2, event: Payload.of("offline 1").text })
    const third = new RuntimeThreads({ claims: [{ threadId: "rl-1", generation }], numbers, owed })
    const last = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "laptop", build: "test", threads: third, handle: async (operation) => answer(operation, null) })
    while (third.stats()[0].waiting) await settle()
    last.emit("rl-1", Payload.of("last"))
    assert.equal((await stream.next()).event.decode(), "last", "the resend was recorded once: nothing between")
    last.close()
    await gateway.close()
  })

  test("a Thread it owes nothing is let go, claimed no more, and held again under the numbers kept for it", async () => {
    const disk = new Map()
    const numbers = { reserved: (threadId, gen) => disk.get(`${threadId}:${gen}`) ?? 0, reserve: async (threadId, gen, upTo) => void disk.set(`${threadId}:${gen}`, upTo) }
    const link = scriptedLink()
    link.push(enrolled)
    const threads = new RuntimeThreads({ claims: [{ threadId: "rl-1", generation: 1 }], numbers })
    const runtime = await serveRuntime(link, { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    runtime.emit("rl-1", Payload.of("a"))
    await settle()
    assert.equal(threads.release("rl-1"), false, "owed one, it stays")
    link.push({ type: "ack", threadId: "rl-1", generation: 1, localSeq: 1, seq: 1 })
    await settle()
    assert.equal(threads.release("rl-1"), true)
    assert.deepEqual(threads.claims(), [])
    assert.equal(runtime.emit("rl-1", Payload.of("b")), undefined, "not held, nothing numbered")
    threads.assign("rl-1", 1)
    assert.equal(runtime.emit("rl-1", Payload.of("c")), 1_001, "past the numbers reserved before")
    runtime.close()
  })

  test("past its bound the oldest events are given up and counted, and an event too large for the gateway is refused", () => {
    const lost = []
    const threads = new RuntimeThreads({ claims: [{ threadId: "th-1", generation: 1 }], maxBytes: 10, maxEventBytes: 8, onLost: (threadId, count) => lost.push([threadId, count]) })
    for (let i = 0; i < 4; i++) threads.emit("th-1", Payload.of("abc"))
    assert.deepEqual(lost, [["th-1", 1], ["th-1", 1]])
    assert.deepEqual([threads.stats()[0].waiting, threads.stats()[0].lost, threads.stats()[0].bytes], [2, 2, 10])
    assert.throws(() => threads.emit("th-1", Payload.of("é".repeat(4))), RangeError, "measured in UTF-8 bytes")
  })
})

describe("the live form", () => {
  const compactEnrolled = { ...enrolled, version: COMPACT_LIVE_VERSION }
  const sentEvents = (link) => link.sent.filter((frame) => frame.type === "event").map((frame) => [frame.event.text, frame.form])

  test("an event emitted with its compact form goes in it only while the gateway says every reader of its Thread reads it, chosen as it's sent, and again on a new link only once that link says so", async () => {
    const threads = new RuntimeThreads({ claims: [{ threadId: "th-1", generation: 1 }] })
    const first = scriptedLink()
    first.push(compactEnrolled)
    const runtime = await serveRuntime(first, { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    const emit = (n) => runtime.emit("th-1", Payload.encoded(`whole ${n}`), undefined, Payload.encoded(`compact ${n}`))
    emit(1)
    first.push({ type: "live-form", threadId: "th-1", form: COMPACT_LIVE_FORM })
    await settle()
    assert.equal(runtime.form("th-1"), COMPACT_LIVE_FORM)
    emit(2)
    runtime.emit("th-1", Payload.encoded("only whole 3"))
    assert.deepEqual(sentEvents(first), [["whole 1", undefined], ["compact 2", COMPACT_LIVE_FORM], ["only whole 3", undefined]])
    assert.deepEqual([threads.stats()[0].form, threads.stats()[0].compact], [COMPACT_LIVE_FORM, 1])
    runtime.close()

    const second = scriptedLink()
    second.push(compactEnrolled)
    const again = await serveRuntime(second, { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    assert.deepEqual(sentEvents(second), [["whole 1", undefined], ["whole 2", undefined], ["only whole 3", undefined]], "sent again in form 1, which every reader reads, until this link says otherwise")
    again.close()

    const older = scriptedLink()
    older.push({ ...enrolled, version: COMPACT_LIVE_VERSION - 1 })
    const old = await serveRuntime(older, { runtimeId: "laptop", build: "test", threads, handle: async (operation) => answer(operation, null) })
    older.push({ type: "live-form", threadId: "th-1", form: COMPACT_LIVE_FORM })
    await settle()
    assert.equal(old.form("th-1"), WHOLE_LIVE_FORM, "a link before the compact form never writes it")
    old.close()
  })

  test("a Thread's passing state goes only for a Thread this runtime runs, under its generation, on a link that speaks it, and is kept nowhere", () => {
    const threads = new RuntimeThreads({ claims: [{ threadId: "th-1", generation: 3 }] })
    const sent = []
    const send = (frame) => sent.push(frame)
    assert.equal(threads.passing("th-1", Payload.of("steps 0")), false, "no link, nothing sent and nothing held")
    threads.attach(send, PASSING_THREAD_VERSION - 1)
    assert.equal(threads.passing("th-1", Payload.of("steps 1")), false, "a link before passing state")
    threads.attach(send, PASSING_THREAD_VERSION)
    assert.equal(threads.passing("th-2", Payload.of("steps 2")), false, "a Thread it doesn't run")
    assert.equal(threads.passing("th-1", Payload.of("steps 3"), "st-1"), true)
    assert.deepEqual(sent.map((frame) => [frame.type, frame.threadId, frame.generation, frame.correlationId, frame.event.decode()]), [["passing", "th-1", 3, "st-1", "steps 3"]])
    assert.deepEqual([threads.stats()[0].waiting, threads.stats()[0].localSeq], [0, 0], "nothing numbered, nothing waits on an ack")
    threads.attach(send, PASSING_THREAD_VERSION)
    assert.equal(sent.length, 1, "a new link sends none of it again")
  })

  test("a live update in the compact form goes only on a link that agreed it", async () => {
    const gateway = createFakeGateway()
    const sent = []
    const tap = (link) => ({ ...link, send: (frame) => { sent.push(frame); link.send(frame) } })
    const newer = await serveRuntime(tap(await gateway.connectRuntime()), { runtimeId: "d-new", build: "test", handle: async (operation) => answer(operation, null) })
    const older = await serveRuntime(tap(await gateway.connectRuntime()), { runtimeId: "d-old", build: "test", versions: { min: 1, max: COMPACT_LIVE_VERSION - 1 }, handle: async (operation) => answer(operation, null) })
    assert.equal(newer.live("c-1", Payload.of({}), { n: 1, form: COMPACT_LIVE_FORM }), true)
    assert.equal(older.live("c-1", Payload.of({}), { n: 1, form: COMPACT_LIVE_FORM }), false)
    assert.equal(older.live("c-1", Payload.of({}), { n: 2 }), true)
    assert.deepEqual(sent.filter((frame) => frame.type === "live").map(({ n, form }) => [n, form]), [[1, COMPACT_LIVE_FORM], [2, undefined]])
    newer.close()
    older.close()
    await gateway.close()
  })

  test("a live update with its roster or page as what changed goes only on a link that carries forms 3 and 4", async () => {
    const gateway = createFakeGateway()
    const sent = []
    const tap = (link) => ({ ...link, send: (frame) => { sent.push(frame); link.send(frame) } })
    const newer = await serveRuntime(tap(await gateway.connectRuntime()), { runtimeId: "d-new", build: "test", handle: async (operation) => answer(operation, null) })
    const older = await serveRuntime(tap(await gateway.connectRuntime()), { runtimeId: "d-old", build: "test", versions: { min: 1, max: BASE_PATCH_LIVE_VERSION - 1 }, handle: async (operation) => answer(operation, null) })
    assert.equal(newer.live("c-1", Payload.of({}), { n: 1, form: BASE_PATCH_LIVE_FORM }), true)
    assert.equal(older.live("c-1", Payload.of({}), { n: 1, form: BASE_PATCH_LIVE_FORM }), false, "a gateway before them would refuse the frame")
    assert.equal(older.live("c-1", Payload.of({}), { n: 2, form: ROSTER_LIVE_FORM }), false)
    assert.equal(older.live("c-1", Payload.of({}), { n: 3, form: COMPACT_LIVE_FORM }), true)
    assert.deepEqual(sent.filter((frame) => frame.type === "live").map(({ n, form }) => [n, form]), [[1, BASE_PATCH_LIVE_FORM], [3, COMPACT_LIVE_FORM]])
    newer.close()
    older.close()
    await gateway.close()
  })

  test("a runtime is told the form its readers read only as far as its link carries: 2 at most before link version 45", () => {
    assert.equal(BASE_PATCH_LIVE_VERSION, 45)
    assert.deepEqual([1, 2, 3, 4].map((form) => linkLiveForm(form, BASE_PATCH_LIVE_VERSION - 1)), [1, 2, 2, 2])
    assert.deepEqual([1, 2, 3, 4].map((form) => linkLiveForm(form, BASE_PATCH_LIVE_VERSION)), [1, 2, 3, 4])
    assert.equal(linkLiveForm(ACTION_PATCH_LIVE_FORM, ACTION_PATCH_LIVE_VERSION - 1), BASE_PATCH_LIVE_FORM)
    assert.equal(linkLiveForm(ACTION_PATCH_LIVE_FORM, ACTION_PATCH_LIVE_VERSION), ACTION_PATCH_LIVE_FORM)
    // A form newer than this build knows, as a later one might pass on before it says which link carries it: told as
    // the newest this build carries on the link, never as itself.
    assert.deepEqual([BASE_PATCH_LIVE_VERSION - 1, BASE_PATCH_LIVE_VERSION, ACTION_PATCH_LIVE_VERSION].map((version) => linkLiveForm(LIVE_FORM + 1, version)),
      [COMPACT_LIVE_FORM, BASE_PATCH_LIVE_FORM, LIVE_FORM])
  })

  test("a client says the form it reads on its connection's route; a gateway reads one it doesn't know as the newest it does, and none as form 1", () => {
    assert.equal(clientEndpointPath({ kind: "runtime", runtimeId: "d 1" }, COMPACT_LIVE_FORM), "/v1/runtimes/d%201/clients?live=2")
    assert.equal(clientEndpointPath({ kind: "thread", threadId: "th-1" }), "/v1/threads/th-1/connect")
    assert.equal(clientEndpointPath({ kind: "account", accountId: "a-1" }, COMPACT_LIVE_FORM), "/v1/accounts/a-1/connect?live=2")
    const declared = (search) => declaredLiveForm(new URL(`wss://gateway.test/v1/threads/th-1/connect${search}`))
    assert.deepEqual(["?live=2", "?live=3", "?live=4", "?live=9", "", "?live=1", "?live=0", "?live=two"].map(declared),
      [COMPACT_LIVE_FORM, ROSTER_LIVE_FORM, BASE_PATCH_LIVE_FORM, ACTION_PATCH_LIVE_FORM, WHOLE_LIVE_FORM, WHOLE_LIVE_FORM, WHOLE_LIVE_FORM, WHOLE_LIVE_FORM])
    assert.equal(clientEndpointPath({ kind: "runtime", runtimeId: "d-1" }, LIVE_FORM), "/v1/runtimes/d-1/clients?live=5", "this build says action patches")
    assert.deepEqual(readersForm([BASE_PATCH_LIVE_FORM, COMPACT_LIVE_FORM, ROSTER_LIVE_FORM]), { form: COMPACT_LIVE_FORM, readers: 3, whole: 0 })
    assert.deepEqual(readersForm([COMPACT_LIVE_FORM, WHOLE_LIVE_FORM, COMPACT_LIVE_FORM]), { form: WHOLE_LIVE_FORM, readers: 3, whole: 1 })
    assert.deepEqual(readersForm([]), { form: WHOLE_LIVE_FORM, readers: 0, whole: 0 }, "a reader who comes later may read no other")
  })

  test("a tail's update and a log's events reach each reader in the form it reads, or as the notice to read again in their place", () => {
    const tail = new LiveTail(100)
    const at = new Date()
    tail.take("whole 1", at, { n: 1 })
    const compact = tail.take("compact 2", at, { n: 2, form: COMPACT_LIVE_FORM })
    tail.take("whole 3", at, { n: 3, form: WHOLE_LIVE_FORM })
    assert.equal(frameFor(compact, COMPACT_LIVE_FORM), compact)
    assert.deepEqual(readStreamNotice(frameFor(compact, WHOLE_LIVE_FORM).text), { streamNotice: "reread", head: 102 })
    assert.deepEqual(tail.opening(101, COMPACT_LIVE_FORM).map((frame) => frame.text).slice(1), ["compact 2", "whole 3"])
    assert.equal(readStreamNotice(tail.opening(101, WHOLE_LIVE_FORM)[0].text)?.streamNotice, "reread")
    assert.equal(tail.opening(102, WHOLE_LIVE_FORM).length, 2, "what it missed after the compact update it reads")
    assert.deepEqual([tail.view().compact, tail.view().rereads], [1, 1])
    const log = [{ seq: 1 }, { seq: 2, form: COMPACT_LIVE_FORM }, { seq: 3, form: COMPACT_LIVE_FORM }, { seq: 4 }, { seq: 5, form: COMPACT_LIVE_FORM }]
    assert.deepEqual(logFor(log, WHOLE_LIVE_FORM).map(({ seq, event }) => [seq, event !== undefined]), [[1, true], [3, false], [4, true], [5, false]])
    assert.equal(logFor(log, COMPACT_LIVE_FORM).every(({ event }) => event !== undefined), true)
  })
})

describe("the fake gateway's log", () => {
  test("has one line per operation, with its correlation ID, target and where the answer came from", async () => {
    const lines = []
    const gateway = createFakeGateway({ log: (line) => lines.push(line) })
    const runtime = await serveRuntime(await gateway.connectRuntime(), {
      runtimeId: "laptop",
      build: "test",
      handle: async (operation) => answer(operation, "ok"),
    })
    const session = await gateway.connectClient(client)
    const sent = call(laptop, {})
    await session.call(sent)
    await session.call({ ...sent, attempt: 2 })
    await session.call(call({ kind: "runtime", runtimeId: "gone" }, {}))
    const operations = lines.filter((line) => line.event === "operation")
    assert.deepEqual(
      operations.map(
        ({ correlationId, target, attempt, outcome, answeredBy }) => ({
          correlationId:
            correlationId === sent.correlationId ? "sent" : "other",
          target,
          attempt,
          outcome,
          answeredBy,
        })
      ),
      [
        {
          correlationId: "sent",
          target: "runtime:laptop",
          attempt: 1,
          outcome: "ok",
          answeredBy: "runtime",
        },
        {
          correlationId: "sent",
          target: "runtime:laptop",
          attempt: 2,
          outcome: "ok",
          answeredBy: "earlier-attempt",
        },
        {
          correlationId: "other",
          target: "runtime:gone",
          attempt: 1,
          outcome: "owner-unavailable",
          answeredBy: "gateway",
        },
      ]
    )
    for (const line of operations)
      assert.ok(Number.isInteger(line.ms) && line.ms >= 0)
    runtime.close()
    await gateway.close()
  })
})

// The socket transport, proved by running the whole conformance suite through it: the fake gateway
// served over in-memory sockets that behave as WebSockets do (text frames, asynchronous delivery,
// close on both ends), so every case crosses the client and runtime adapters and the client frames.
class MemorySocket {
  readyState = 0
  peer = undefined
  listeners = { open: [], message: [], close: [], error: [] }
  addEventListener(type, listener) {
    this.listeners[type].push(listener)
  }
  emit(type, event = {}) {
    for (const listener of this.listeners[type]) listener(event)
  }
  send(data) {
    if (this.readyState !== 1) throw new Error("not open")
    const peer = this.peer
    queueMicrotask(() => peer.readyState === 1 && peer.emit("message", { data }))
  }
  close() {
    for (const end of [this, this.peer]) {
      if (end.readyState === 3) continue
      end.readyState = 3
      queueMicrotask(() => end.emit("close"))
    }
  }
}

function socketPair() {
  const near = new MemorySocket()
  const far = new MemorySocket()
  near.peer = far
  far.peer = near
  queueMicrotask(() => {
    near.readyState = 1
    far.readyState = 1
    near.emit("open")
    far.emit("open")
  })
  return [near, far]
}

describe("direct route selection", () => {
  const lan = { kind: "lan", url: "wss://192.168.1.1:1234", cert: "pinned" }
  const other = { ...lan, url: "wss://10.0.0.1:1234" }
  const tail = { kind: "tailnet", url: "wss://studio.tail1234.ts.net:47443" }
  const turn = () => new Promise((resolve) => setImmediate(resolve))

  async function start(t, open, routes = [lan, other, tail, lan], usable = () => true) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
    const gateway = []
    const opened = []
    const session = directRoutedSession({
      async call(operation) {
        gateway.push(operation.id)
        return answer(operation, "gateway")
      },
      wake() {},
      close() {},
    }, {
      learn: async () => ({ runtimeId: laptop.runtimeId, routes }),
      usable,
      open(route, endpoint, signal) {
        opened.push(route)
        return open(route, endpoint, signal)
      },
    })
    t.after(() => session.close())
    const first = call(laptop, {})
    await session.call(first)
    await turn()
    return { session, first, gateway, opened }
  }

  test("the browser filter sees only eligible origins before any credential is offered", async (t) => {
    const seen = []
    const { opened } = await start(t, () => socketPair()[0], [
      { ...tail, url: "wss://example.com:47443" },
      { ...tail, url: "wss://studio.tail1234.ts.net.example.com:47443" },
      { ...tail, url: "wss://studio.tail1234.ts.net:47443@example.com" },
      { ...tail, url: "wss://studio.tail1234.ts.net:1234" },
      { ...tail, cert: lan.cert },
      { ...lan, url: "wss://203.0.113.1:1234" },
      { ...lan, url: "wss://192.168.1.1.example.com:1234" },
      { ...lan, url: "wss://192.168.1.1:99999" },
      { ...lan, cert: "" },
      lan, tail,
    ], (route) => {
      seen.push(route)
      return route.kind === "tailnet"
    })
    assert.deepEqual(seen, [lan, tail])
    assert.deepEqual(opened, [tail])
  })

  test("a healthy LAN needs one socket, released even if no direct call follows", async (t) => {
    const [near, peer] = socketPair()
    const { session, opened } = await start(t, () => near)
    peer.send(PONG)
    await turn()
    session.wake()
    t.mock.timers.tick(3_000)
    assert.deepEqual(opened, [lan])
    assert.equal(session.routeOf(laptop.runtimeId).kind, "lan")
    session.close()
    assert.equal(peer.readyState, 3)
  })

  test("whoever counts frames hears each one on the route that carried it, a late reply's kind included", async (t) => {
    const seen = { gateway: [], lan: [] }
    const ends = { gateway: socketPair(), lan: socketPair() }
    const held = []
    for (const [name, [, far]] of Object.entries(ends)) far.addEventListener("message", ({ data }) => {
      if (data === PING) return far.send(PONG)
      const frame = decodeClientFrame(data)
      if (frame.type !== "call") return
      const reply = encodeGatewayClientFrame({ type: "reply", reply: answer(frame.operation, name) })
      if (frame.operation.op === "host.slow") held.push(reply)
      else far.send(reply)
    })
    const gateway = clientSessionOverSockets(() => ends.gateway[0], { carried: (endpoint, frame) => seen.gateway.push({ endpoint, ...frame }) })
    const session = directRoutedSession(gateway, {
      learn: async () => ({ runtimeId: laptop.runtimeId, routes: [lan] }),
      usable: () => true,
      open: () => ends.lan[0],
      carried: (runtimeId, kind, frame) => seen[kind].push({ runtimeId, ...frame }),
    })
    t.after(() => session.close())
    await session.call(call(laptop, { word: "界" }, { op: "host.boot", passive: true }))
    while (session.routeOf(laptop.runtimeId)?.via !== "direct") await turn()
    await session.call(call(laptop, {}, { op: "host.live-read" }))
    // The caller gives up, and the answer still crosses the network.
    const stop = new AbortController()
    const slow = session.call(call(laptop, {}, { op: "host.slow" }), stop.signal)
    while (!held.length) await turn()
    stop.abort(new Error("enough"))
    await assert.rejects(slow, /enough/)
    ends.lan[1].send(held[0])
    ends.lan[1].send(encodeGatewayClientFrame({ type: "event", event: { v: PROTOCOL_VERSION, stream: sessionStream(laptop.runtimeId, "c"), seq: 1, at: new Date(0).toISOString(), event: Payload.of({}) } }))
    await turn()
    const said = (frames) => frames.map(({ way, kind, passive }) => [way, kind, passive])
    assert.deepEqual(said(seen.gateway), [["sent", "host.boot", true], ["received", "host.boot", true]])
    assert.deepEqual(seen.gateway[0].endpoint, { kind: "runtime", runtimeId: laptop.runtimeId })
    assert.match(seen.gateway[0].data, /界/, "the frame as it was on the wire")
    assert.deepEqual(said(seen.lan), [
      ["sent", "host.live-read", false], ["received", "host.live-read", false],
      ["sent", "host.slow", false], ["received", "host.slow", false],
      ["received", "live", false],
    ])
    assert.ok(seen.lan.every((frame) => frame.runtimeId === laptop.runtimeId))
  })

  test("the full UTF-8 frame decides the path before dispatch, and a large reply stays direct", async (t) => {
    const [near, peer] = socketPair()
    const { session, first, gateway } = await start(t, () => near)
    const limit = DIRECT_FRAME_BYTES
    assert.equal(limit, 4 * 1024 * 1024, "installed listeners accept up to 4 MiB")
    const sizes = []
    peer.addEventListener("message", ({ data }) => {
      sizes.push(Buffer.byteLength(data))
      const { operation } = decodeClientFrame(data)
      peer.send(encodeGatewayClientFrame({ type: "reply", reply: answer(operation, "x".repeat(limit)) }))
    })
    peer.send(PONG)
    await turn()
    const bytes = (operation) => Buffer.byteLength(encodeClientFrame({ type: "call", operation }))
    const make = (extra) => {
      const operation = call(laptop, "", { op: "host.control-remote" })
      const text = "界".repeat(1_000_000)
      operation.input = Payload.of(text + "x".repeat(limit + extra - bytes(operation) - Buffer.byteLength(text)))
      return operation
    }
    const over = make(1)
    assert.equal(bytes(over), limit + 1)
    await session.call(over)
    await session.call({ ...over, attempt: 2 })
    const batch = call(laptop, { args: [{}, { action: "xfer-put", pieces: [["0".repeat(64), "A".repeat(limit)]] }] })
    await session.call(batch)
    assert.deepEqual(gateway, [first.id, over.id, over.id, batch.id])
    const reply = await session.call(make(0))
    assert.equal(reply.value.text.length, limit + 2)
    assert.deepEqual(sizes, [limit])
    assert.equal(session.routeOf(laptop.runtimeId).kind, "lan")
  })

  test("a silent LAN yields to the tailnet and only the winning socket carries new calls", async (t) => {
    const [local, silent] = socketPair()
    const [remote, peer] = socketPair()
    const received = []
    peer.addEventListener("message", ({ data }) => received.push(data))
    const { session, first, gateway, opened } = await start(t, (route) => route === lan ? local : remote)
    assert.deepEqual(opened, [lan])
    session.wake()
    t.mock.timers.tick(500)
    await turn()
    assert.deepEqual(opened, [lan, tail])
    assert.deepEqual(received, [PING])
    peer.send(PONG)
    silent.send(PONG)
    await turn()
    assert.equal(silent.readyState, 3)
    t.mock.timers.tick(3_000)
    const next = call(laptop, {})
    const lost = session.call(next)
    await turn()
    assert.deepEqual(opened, [lan, tail])
    assert.deepEqual(received, [PING, encodeClientFrame({ type: "call", operation: next })])
    peer.close()
    assert.equal((await lost).problem.outcome, "unknown")
    assert.deepEqual(gateway, [first.id], "a disconnect never replays the new operation")
  })

  test("shared discovery carries the initiating measurement but each lane chooses its own socket", async () => {
    const id = laptop.runtimeId
    for (const first of [0, 1]) {
      for (const gatewayMs of [4, 140, undefined]) {
        for (const directOnly of [false, true]) {
          const group = new DirectRouteGroup()
          let lookups = 0
          const probes = [0, 0]
          const relayed = []
          const lanes = probes.map((_, index) => {
            let now = 0
            return group.connect({
              close() {},
              async call(operation) {
                relayed.push(operation.id)
                return answer(operation, "gateway")
              },
            }, {
              directOnly: directOnly && index === 1,
              now: () => now,
              learn: async runtimeId => {
                lookups++
                return { runtimeId, routes: [lan], gatewayMs }
              },
              usable: () => true,
              open() {
                const [local, remote] = socketPair()
                remote.addEventListener("message", ({ data }) => {
                  assert.equal(data, PING)
                  probes[index]++
                  now += 45
                  remote.send(PONG)
                })
                return local
              },
            })
          })
          try {
            if (directOnly) {
              await assert.rejects(lanes[1].call(call(laptop, {})), { name: "LinkClosedError" })
              assert.deepEqual(relayed, [])
            }
            lanes[first].directRoute(id)
            lanes[1 - first].directRoute(id)
            await turn()
            assert.equal(lookups, 1)
            assert.deepEqual(lanes.map(lane => lane.routeOf(id).via), [
              gatewayMs === 4 ? "gateway" : "direct",
              gatewayMs === 4 && !directOnly ? "gateway" : "direct",
            ])
            assert.deepEqual(probes, [gatewayMs === 140 ? 2 : 1, gatewayMs === 140 && !directOnly ? 2 : 1])
          } finally {
            for (const lane of lanes) lane.close()
          }
        }
      }
    }
  })

  async function measured(t, gatewayMs) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
    // Round trips are read on the monotonic clock, which the mock timers don't move.
    t.mock.method(performance, "now", () => Date.now())
    const tick = async (ms) => {
      t.mock.timers.tick(ms)
      await turn()
    }
    const [relay, owner] = socketPair()
    const [local, peer] = socketPair()
    const calls = []
    const direct = []
    const auth = Promise.withResolvers()
    let measuredMs
    const gateway = clientSessionOverSockets(() => auth.promise)
    owner.addEventListener("message", ({ data }) => {
      if (data === PING) return owner.send(PONG)
      const { operation } = decodeClientFrame(data)
      calls.push(operation.op)
      const reply = answer(operation, "gateway")
      setTimeout(() => owner.send(encodeGatewayClientFrame({ type: "reply", reply })), gatewayMs)
    })
    peer.addEventListener("message", ({ data }) => direct.push(data))
    const session = directRoutedSession(gateway, {
      async learn(runtimeId) {
        const lookup = call(laptop, {}, { op: "host.direct-routes", passive: true })
        const timing = {}
        if ((await gateway.call(lookup, undefined, timing)).ok) {
          measuredMs = timing.gatewayMs
          return { runtimeId, routes: [lan], ...timing }
        }
      },
      usable: () => true,
      open: () => local,
    })
    t.after(() => session.close())
    const first = session.call(call(laptop, {}))
    await tick(700)
    auth.resolve(relay)
    await turn()
    assert.deepEqual(calls, ["host.direct-routes", "files.read"], "the first call does not wait for discovery")
    await tick(gatewayMs)
    assert.equal((await first).ok, true)
    assert.equal(measuredMs, gatewayMs, "exclude credential refresh")
    const pong = async (ms) => {
      await turn()
      await tick(ms)
      peer.send(PONG)
      await turn()
    }
    return { session, tick, pong, local, peer, calls, direct }
  }

  test("a fast gateway keeps serving without idle retries when the second direct ping loses the margin", async (t) => {
    const { session, pong, tick, calls, direct, peer } = await measured(t, 100)
    await pong(10)
    assert.equal(session.routeOf(laptop.runtimeId).via, "gateway")
    await pong(81)
    await tick(600_000)
    assert.deepEqual(session.routeOf(laptop.runtimeId), { via: "gateway", why: "preferred", failures: 0 })
    assert.equal(peer.readyState, 3)
    assert.deepEqual(calls, ["host.direct-routes", "files.read"])
    assert.deepEqual(direct, [PING, PING])
  })

  test("a changed network needs two slow wake pongs and a fresh gateway reply, with no replay", async (t) => {
    const { session, tick, calls, direct, peer, pong } = await measured(t, 40)
    await pong(3)
    await pong(4)
    const old = call(laptop, {})
    const pending = session.call(old)
    await turn()
    session.wake()
    session.wake()
    await pong(100)
    await pong(4)
    assert.equal(calls.length, 2, "a transient spike needs no discovery")
    session.wake()
    await pong(90)
    await pong(95)
    assert.equal(session.routeOf(laptop.runtimeId).kind, "lan")
    await tick(40)
    assert.equal(session.routeOf(laptop.runtimeId).why, "preferred")
    const fresh = session.call(call(laptop, {}))
    await turn()
    await tick(40)
    assert.equal((await fresh).ok, true)
    assert.deepEqual(calls, ["host.direct-routes", "files.read", "host.direct-routes", "files.read"])
    assert.deepEqual(direct, [PING, PING, encodeClientFrame({ type: "call", operation: old }), PING, PING, PING, PING])
    peer.send(encodeGatewayClientFrame({ type: "reply", reply: answer(old, "done") }))
    assert.deepEqual(await pending, answer(old, "done"))
    await turn()
    assert.equal(peer.readyState, 3)
  })

  test("a late quality lookup cannot undo a disconnect or cancel the retry", async (t) => {
    const { session, tick, calls, peer, pong } = await measured(t, 40)
    await pong(3)
    await pong(4)
    const pending = session.call(call(laptop, {}))
    await turn()
    session.wake()
    await pong(90)
    await pong(95)
    assert.equal(calls.length, 3)
    peer.close()
    assert.equal((await pending).problem.outcome, "unknown")
    await tick(40)
    assert.equal(session.routeOf(laptop.runtimeId).why, "unreachable")
    await tick(1_960)
    assert.deepEqual(calls, ["host.direct-routes", "files.read", "host.direct-routes", "host.direct-routes"])
  })

  test("silence changes route before a delayed close and the lost operation stays unknown", async (t) => {
    const { session, tick, calls, local, peer, pong } = await measured(t, 40)
    await pong(3)
    await pong(4)
    const operation = call(laptop, {})
    const pending = session.call(operation)
    await turn()
    t.mock.method(local, "close", () => {})
    session.wake()
    await turn()
    // The wake's 3 s run past the round trip the route's two probes measured on its socket, answered in 3 and 4 ms:
    // smoothed 3.125 ms, varying by 1.375 ms (RFC 6298), so 8.625 ms.
    await tick(3_000 + 8.6)
    assert.notEqual(session.routeOf(laptop.runtimeId).why, "unreachable")
    await tick(0.05)
    assert.equal(session.routeOf(laptop.runtimeId).why, "unreachable")
    assert.equal((await pending).problem.outcome, "unknown")
    peer.send(encodeGatewayClientFrame({ type: "reply", reply: answer(operation, "late") }))
    peer.close()
    await turn()
    assert.equal(session.routeOf(laptop.runtimeId).failures, 1)
    assert.deepEqual(calls, ["host.direct-routes", "files.read"])
  })

  async function tailFirst(t, connecting = true) {
    const [local, lanPeer] = socketPair()
    const [remote, tailPeer] = socketPair()
    const result = await start(t, (route) => {
      if (route !== lan) return remote
      if (connecting) local.readyState = 0
      return local
    })
    t.mock.timers.tick(100)
    await turn()
    t.mock.timers.tick(16)
    tailPeer.send(PONG)
    await turn()
    assert.equal(result.session.routeOf(laptop.runtimeId).kind, "tailnet")
    async function finishLan(ms, confirmation = ms) {
      t.mock.timers.tick(484)
      if (connecting) {
        local.readyState = 1
        local.emit("open")
      } else lanPeer.send(PONG)
      await turn()
      t.mock.timers.tick(ms)
      lanPeer.send(PONG)
      await turn()
      if (lanPeer.readyState === 1) {
        assert.equal(result.session.routeOf(laptop.runtimeId).kind, "tailnet", "one quick pong is not enough")
        t.mock.timers.tick(confirmation)
        lanPeer.send(PONG)
        await turn()
      }
    }
    return { ...result, lanPeer, tailPeer, finishLan }
  }

  test("one quick LAN ping or a marginal win leaves the tailnet in place", async (t) => {
    const { session, lanPeer, finishLan } = await tailFirst(t)
    await finishLan(4, 10)
    assert.equal(session.routeOf(laptop.runtimeId).kind, "tailnet")
    assert.equal(lanPeer.readyState, 3)
  })

  test("a faster LAN moves followers but pending calls and repeats finish on the tailnet", async (t) => {
    const { session, tailPeer, lanPeer, finishLan } = await tailFirst(t)
    const frames = []
    for (const peer of [tailPeer, lanPeer]) {
      peer.addEventListener("message", ({ data }) => {
        const frame = decodeClientFrame(data)
        frames.push([peer === lanPeer ? "lan" : "tail", frame.type, frame.operation?.id])
      })
    }
    const id = sessionStream(laptop.runtimeId, "one")
    const stream = session.subscribe({ stream: id, after: 0 })
    const old = call(laptop, {})
    const pending = session.call(old)
    await turn()
    // An event queued before the handover must not advance the follower's cursor afterwards.
    tailPeer.send(encodeGatewayClientFrame({ type: "event", event: { v: 1, stream: id, seq: 1, at: new Date().toISOString(), event: Payload.of({}) } }))
    await finishLan(4)
    assert.equal(session.routeOf(laptop.runtimeId).kind, "lan")
    await assert.rejects(stream.next(), { name: "RouteMovedError" }, "moved, which its follower counts as no failure")
    const moved = session.subscribe({ stream: id, after: 0 })
    stream.close()
    const fresh = call(laptop, {})
    const next = session.call(fresh)
    await turn()
    const repeat = session.call({ ...old, attempt: 2 })
    await turn()
    assert.deepEqual(frames, [
      ["tail", "subscribe", undefined], ["tail", "call", old.id], ["lan", "ping", undefined],
      ["lan", "ping", undefined], ["tail", "unsubscribe", undefined], ["lan", "subscribe", undefined],
      ["lan", "call", fresh.id], ["tail", "call", old.id],
    ])
    const event = { v: 1, stream: id, seq: 2, at: new Date().toISOString(), event: Payload.of({}) }
    tailPeer.send(encodeGatewayClientFrame({ type: "event", event }))
    lanPeer.send(encodeGatewayClientFrame({ type: "event", event: { ...event, seq: 3 } }))
    assert.equal((await moved.next()).seq, 3)
    moved.close()
    assert.equal(tailPeer.readyState, 1)
    tailPeer.send(encodeGatewayClientFrame({ type: "reply", reply: answer(old, "old") }))
    lanPeer.send(encodeGatewayClientFrame({ type: "reply", reply: answer(fresh, "new") }))
    assert.deepEqual(await Promise.all([pending, repeat, next]), [answer(old, "old"), answer(old, "old"), answer(fresh, "new")])
    assert.equal(tailPeer.readyState, 3)
  })

  test("a follower on a device's direct route is told when that route is heard, not the gateway, and not the route it moved from", async (t) => {
    const { session, tailPeer, lanPeer, finishLan } = await tailFirst(t)
    const id = sessionStream(laptop.runtimeId, "one")
    const stream = session.subscribe({ stream: id, after: 0 })
    await turn()
    let heard = 0
    session.heardOn(id, () => heard++)
    tailPeer.send(PONG)
    await turn()
    assert.equal(heard, 1, "the tailnet carrying it was heard")
    session.heardOn(id, () => heard++)
    // A call still on its way keeps the tailnet open after the move.
    const old = call(laptop, {})
    const pending = session.call(old)
    await turn()
    await finishLan(4)
    assert.equal(session.routeOf(laptop.runtimeId).kind, "lan")
    await assert.rejects(stream.next(), { name: "RouteMovedError" })
    const before = heard
    assert.equal(tailPeer.readyState, 1)
    tailPeer.send(PONG)
    lanPeer.send(PONG)
    await turn()
    assert.equal(heard, before, "the route it moved from says nothing of the one it's on, nor the one it's on of a stream it no longer carries")
    tailPeer.send(encodeGatewayClientFrame({ type: "reply", reply: answer(old, "old") }))
    assert.deepEqual(await pending, answer(old, "old"))
    stream.close()
  })

  test("a delayed first pong gets warm samples, and a dropped LAN leaves a busy tailnet intact", async (t) => {
    const { session, tailPeer, lanPeer, finishLan, gateway, first } = await tailFirst(t, false)
    const old = call(laptop, {})
    const pending = session.call(old)
    await finishLan(4)
    assert.equal(session.routeOf(laptop.runtimeId).kind, "lan")
    const lost = session.call(call(laptop, {}))
    await turn()
    lanPeer.close()
    assert.equal((await lost).problem.outcome, "unknown")
    assert.equal(session.routeOf(laptop.runtimeId).kind, "tailnet")
    assert.equal(tailPeer.readyState, 1)
    assert.deepEqual(gateway, [first.id])
    tailPeer.send(encodeGatewayClientFrame({ type: "reply", reply: answer(old, "finished") }))
    assert.deepEqual(await pending, answer(old, "finished"))
  })

  test("a silent handshake has only its original deadline and the tailnet stays up", async (t) => {
    const { session, opened, lanPeer, tailPeer } = await tailFirst(t)
    t.mock.timers.tick(2_384)
    assert.equal(lanPeer.readyState, 3)
    assert.equal(tailPeer.readyState, 1)
    assert.deepEqual(opened, [lan, tail])
    assert.equal(session.routeOf(laptop.runtimeId).kind, "tailnet")
  })

  test("a slower LAN is closed without starting any more probes", async (t) => {
    const { session, opened, lanPeer, finishLan } = await tailFirst(t)
    await finishLan(35)
    t.mock.timers.tick(3_000)
    assert.equal(lanPeer.readyState, 3)
    assert.deepEqual(opened, [lan, tail])
    assert.equal(session.routeOf(laptop.runtimeId).kind, "tailnet")
  })

  for (const stop of ["device removal", "session close"]) {
    test(`a late discovery after ${stop} cannot open, publish a failure or retry`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const discovery = Promise.withResolvers()
      const states = []
      const open = t.mock.fn(() => { throw new Error("unexpected open") })
      const learn = t.mock.fn(() => discovery.promise)
      const session = directRoutedSession({ call: async (op) => answer(op, "gateway"), close() {} }, {
        learn, open, usable: () => true, changed: (_, state) => states.push(state.why),
      })
      await session.call(call(laptop, {}))
      if (stop === "device removal") session.removed(laptop.runtimeId)
      else session.close()
      discovery.resolve({ runtimeId: laptop.runtimeId, routes: [lan] })
      await turn()
      t.mock.timers.tick(600_000)
      await turn()
      assert.deepEqual(states, stop === "device removal" ? ["asking", "removed"] : ["asking"])
      assert.equal(learn.mock.callCount(), 1)
      assert.equal(open.mock.callCount(), 0)
      session.close()
    })

    test(`expired probes and ${stop} prevent socket construction after shared authorization`, async (t) => {
      const routes = Array.from({ length: 6 }, (_, i) => ({ ...lan, url: `wss://172.16.0.${i + 1}:1234` }))
      const auth = Promise.withResolvers()
      const signals = []
      const constructed = []
      const { session, first, gateway } = await start(t, async (route, _, signal) => {
        signals.push(signal)
        await auth.promise
        signal.throwIfAborted()
        constructed.push(route)
        return socketPair()[0]
      }, routes)
      for (let i = 0; i < 55; i++) {
        t.mock.timers.tick(100)
        await turn()
      }
      assert.deepEqual(signals.map((signal) => signal.aborted), [true, true, true, true, false, false])
      if (stop === "device removal") session.removed(laptop.runtimeId)
      else session.close()
      auth.resolve()
      await turn()
      assert.ok(signals.every((signal) => signal.aborted))
      assert.deepEqual(constructed, [])
      assert.deepEqual(gateway, [first.id])
    })
  }

  test("the winner cancels another probe still loading its socket implementation", async (t) => {
    const loading = Promise.withResolvers()
    const [near, peer] = socketPair()
    const constructed = []
    const { session } = await start(t, async (route, _, signal) => {
      if (route === lan) await loading.promise
      signal.throwIfAborted()
      constructed.push(route)
      return near
    })
    t.mock.timers.tick(100)
    await turn()
    peer.send(PONG)
    await turn()
    loading.resolve()
    await turn()
    assert.deepEqual(constructed, [tail])
    assert.equal(session.routeOf(laptop.runtimeId).kind, "tailnet")
    assert.equal(peer.readyState, 1)
  })

  test("removal cancels both probes and closes a late socket without pinging it", async (t) => {
    const [local] = socketPair()
    const [late, peer] = socketPair()
    const pending = Promise.withResolvers()
    const sent = t.mock.method(late, "send")
    const { session, opened } = await start(t, (route) => route === lan ? local : pending.promise)
    t.mock.timers.tick(500)
    assert.deepEqual(opened, [lan, tail])
    session.removed(laptop.runtimeId)
    assert.equal(local.readyState, 3)
    pending.resolve(late)
    await turn()
    assert.equal(sent.mock.callCount(), 0)
    assert.equal(peer.readyState, 3)
    session.wake()
    t.mock.timers.tick(10_000)
    assert.deepEqual(opened, [lan, tail])
    assert.equal(session.routeOf(laptop.runtimeId).why, "removed")
  })

  test("a failure frees its place immediately and a pending open cannot hold up backoff", async (t) => {
    const pending = Promise.withResolvers()
    const { session, opened } = await start(t, (route) => {
      if (route === tail) return pending.promise
      throw new Error("unreachable")
    })
    assert.deepEqual(opened, [lan, tail])
    t.mock.timers.tick(3_000)
    assert.deepEqual(opened, [lan, tail, other], "each address was tried once")
    const state = session.routeOf(laptop.runtimeId)
    assert.equal(state.why, "unreachable")
    assert.equal(state.failures, 1)
    const [late] = socketPair()
    pending.resolve(late)
    await turn()
    assert.equal(late.readyState, 3)
  })
})

/** Serves a gateway's runtime links and client sessions over the far ends of socket pairs. */
function servedOverSockets(gateway) {
  return gatewayOverSockets({
    async runtime() {
      const [near, far] = socketPair()
      const link = await gateway.connectRuntime()
      link.receiveMedia((message) => far.readyState === 1 && far.send(message))
      far.addEventListener("message", (event) =>
        event.data instanceof Uint8Array ? link.sendMedia(event.data) : link.sendUnchecked(event.data)
      )
      far.addEventListener("close", () => link.close())
      void (async () => {
        for await (const frame of link.frames()) if (far.readyState === 1) far.send(encodeGatewayFrame(frame))
        if (far.readyState === 1) far.close()
      })()
      return near
    },
    async client(actor, endpoint, connection) {
      const [near, far] = socketPair()
      const session = await gateway.connectClient(actor, connection)
      const subscriptions = new Map()
      const watches = new Map()
      const sshes = new Map()
      far.addEventListener("message", async (event) => {
        if (event.data instanceof Uint8Array) {
          const { stream, data } = decodeMediaMessage(event.data)
          const ssh = sshes.get(stream)
          if (!ssh) return
          // The client hears it took its bytes once they went on to the runtime, so it sends no more than a window ahead.
          ssh.passing += data.byteLength
          ssh.stream.send(data)
          return void ssh.stream.drained().then(() => {
            ssh.taken.took(ssh.passing)
            ssh.passing = 0
          })
        }
        let frame
        try {
          frame = decodeClientFrame(event.data)
        } catch (error) {
          return far.send(encodeGatewayClientFrame(answerUnreadable(event.data, error.message)))
        }
        if (frame.type === "call") {
          const reply = await session.call(frame.operation)
          if (far.readyState === 1) far.send(encodeGatewayClientFrame({ type: "reply", reply }))
        } else if (frame.type === "subscribe") {
          const subscription = session.subscribe({ stream: frame.stream, after: frame.after })
          subscriptions.set(frame.stream, subscription)
          void (async () => {
            for (;;) {
              const next = await subscription.next().catch(() => undefined)
              if (!next || far.readyState !== 1) return
              if (next.ephemeral) {
                const { seq: _seq, ephemeral: _ephemeral, ...passing } = next
                far.send(encodeGatewayClientFrame({ type: "ephemeral", event: passing }))
              } else far.send(encodeGatewayClientFrame({ type: "event", event: next }))
            }
          })()
        } else if (frame.type === "unsubscribe") subscriptions.get(frame.stream)?.close()
        else if (frame.type === "media-watch") {
          const watching = watches.get(frame.stream)
          if (watching) return watching.update(frame.request)
          const watch = session.watch({ threadId: endpoint.threadId, stream: frame.stream, request: frame.request })
          watches.set(frame.stream, watch)
          void (async () => {
            for (;;) {
              const delivery = await watch.next().catch(() => undefined)
              if (!delivery || far.readyState !== 1) return
              if (delivery.kind === "data") far.send(encodeMediaMessage(frame.stream, delivery.data))
              else {
                watches.delete(frame.stream)
                return far.send(encodeGatewayClientFrame({ type: "media-ended", stream: frame.stream, problem: delivery.problem }))
              }
            }
          })()
        } else if (frame.type === "ssh-open") {
          const stream = session.ssh({ threadId: endpoint.threadId, stream: frame.stream })
          const ssh = {
            stream,
            passing: 0,
            received: 0,
            taken: new SshIncoming((received) => far.readyState === 1 && far.send(encodeGatewayClientFrame({ type: "media-ack", stream: frame.stream, received }))),
          }
          sshes.set(frame.stream, ssh)
          void stream.opened.then(() => far.readyState === 1 && far.send(encodeGatewayClientFrame({ type: "ssh-opened", stream: frame.stream })), () => undefined)
          void (async () => {
            for (;;) {
              const delivery = await stream.next().catch(() => undefined)
              if (!delivery || far.readyState !== 1) return
              if (delivery.kind === "data") far.send(encodeMediaMessage(frame.stream, delivery.data))
              else {
                sshes.delete(frame.stream)
                return far.send(encodeGatewayClientFrame({ type: "media-ended", stream: frame.stream, problem: delivery.problem }))
              }
            }
          })()
        } else if (frame.type === "media-ack" && sshes.has(frame.stream)) {
          const ssh = sshes.get(frame.stream)
          ssh.stream.took(frame.received - ssh.received)
          ssh.received = Math.max(ssh.received, frame.received)
        } else if (frame.type === "media-ack") watches.get(frame.stream)?.ack(frame.received)
        else if (frame.type === "media-unwatch" && sshes.has(frame.stream)) {
          sshes.get(frame.stream).stream.close()
          sshes.delete(frame.stream)
        } else if (frame.type === "media-unwatch") {
          watches.get(frame.stream)?.close()
          watches.delete(frame.stream)
        }
      })
      return near
    },
    assign: (threadId, runtimeId) => gateway.assign(threadId, runtimeId),
    close: () => gateway.close(),
  })
}

describe("conformance over sockets", () => {
  runGatewayConformance(async () => servedOverSockets(createFakeGateway()), test)
})

/** The media suite's view of any gateway the conformance suite drives: a Thread is a runtime that enrolled and was assigned it. */
function mediaGateway(gateway) {
  return {
    async thread(versions = SUPPORTED_VERSIONS) {
      const runtimeId = `rt-${crypto.randomUUID()}`
      const threadId = `th-${crypto.randomUUID()}`
      const runtime = await gateway.connectRuntime()
      runtime.send({ type: "enroll", runtimeId, versions, build: "media-conformance", threads: [] })
      assert.equal((await runtime.next()).type, "enrolled")
      await gateway.assign(threadId, runtimeId)
      assert.equal((await runtime.next()).type, "assign")
      return { threadId, runtime }
    },
    client: () => gateway.connectClient({ kind: "client", client: "desktop", deviceId: "media-conformance" }),
    close: () => gateway.close(),
  }
}

describe("media conformance", () => {
  runMediaConformance(async () => mediaGateway(createFakeGateway()), test)
})

describe("media conformance over sockets", () => {
  runMediaConformance(async () => mediaGateway(servedOverSockets(createFakeGateway())), test)
})

describe("SSH conformance", () => {
  runSshConformance(async () => mediaGateway(createFakeGateway()), test)
})

describe("SSH conformance over sockets", () => {
  runSshConformance(async () => mediaGateway(servedOverSockets(createFakeGateway())), test)
})

describe("media messages", () => {
  test("carry the stream's name and its bytes, and a hop reads the name from the header alone", () => {
    const data = Uint8Array.of(0, 1, 2, 255)
    const message = encodeMediaMessage("stream-1", data)
    assert.deepEqual([...message.subarray(0, 3)], [0x6d, 1, 8])
    assert.equal(mediaStreamOf(message), "stream-1")
    const decoded = decodeMediaMessage(message)
    assert.equal(decoded.stream, "stream-1")
    assert.deepEqual(decoded.data, data)
    assert.equal(decoded.data.buffer, message.buffer, "a view, not a copy")
  })

  test("hold at most the limit, header included", () => {
    const header = 3 + "stream-1".length
    assert.equal(encodeMediaMessage("stream-1", new Uint8Array(MEDIA_MESSAGE_LIMIT - header)).byteLength, MEDIA_MESSAGE_LIMIT)
    assert.throws(() => encodeMediaMessage("stream-1", new Uint8Array(MEDIA_MESSAGE_LIMIT - header + 1)), MediaTooLargeError)
    assert.throws(() => mediaStreamOf(new Uint8Array(MEDIA_MESSAGE_LIMIT + 1).fill(0x6d)), WireError)
  })

  test("that aren't one, or name no valid stream, are refused as unreadable", () => {
    const valid = encodeMediaMessage("stream-1", Uint8Array.of(9))
    const broken = [
      new Uint8Array(),
      Uint8Array.of(0x6d, 1),
      Uint8Array.of(0x7b, 1, 8, ...valid.subarray(3)),
      Uint8Array.of(0x6d, 2, 8, ...valid.subarray(3)),
      Uint8Array.of(0x6d, 1, 20, ...valid.subarray(3)),
      Uint8Array.of(0x6d, 1, 3, 0x61, 0x62, 0x63),
      Uint8Array.of(0x6d, 1, 8, ...new TextEncoder().encode("stream/1")),
    ]
    for (const message of broken) assert.throws(() => mediaStreamOf(message), WireError)
    assert.throws(() => encodeMediaMessage("short", Uint8Array.of(1)))
  })

  test("a watch's request crosses the client frames unread", () => {
    const request = Payload.encoded('{"box": {"width": 640,  "height": 400}}')
    const frame = decodeClientFrame(encodeClientFrame({ type: "media-watch", stream: "stream-1", request }))
    assert.equal(frame.type, "media-watch")
    assert.equal(frame.request.text, request.text)
    const gateway = decodeGatewayFrame(encodeGatewayFrame({ type: "media-watch", threadId: "th-1", stream: "stream-1", request }))
    assert.equal(gateway.request.text, request.text)
  })
})

describe("a runtime's media", () => {
  /** A runtime serving media on the fake gateway, running th-1, and a client of it. */
  async function served(options = {}) {
    const gateway = createFakeGateway()
    const calls = []
    const senders = new Map()
    const media = {
      watch: (stream, threadId, request, sender) => {
        calls.push(["watch", stream, threadId, request.decode()])
        senders.set(stream, sender)
      },
      acked: (stream, received) => calls.push(["acked", stream, received]),
      unwatched: (stream) => calls.push(["unwatched", stream]),
    }
    const runtime = await serveRuntime(await gateway.connectRuntime(), {
      runtimeId: "machine",
      build: "test",
      handle: async (operation) => answer(operation, null),
      media: options.noMedia ? undefined : media,
      versions: options.versions,
    })
    await gateway.assign("th-1", "machine")
    while (runtime.generation("th-1") === undefined) await settle()
    return { gateway, runtime, calls, senders, session: await gateway.connectClient(client) }
  }
  const until = async (check) => {
    while (!check()) await settle()
  }

  test("a viewer's watch reaches the handler with its request and a sender whose messages reach the viewer", async () => {
    const { gateway, runtime, calls, senders, session } = await served()
    const watch = session.watch({ threadId: "th-1", stream: "stream-1", request: Payload.of({ width: 640 }) })
    await until(() => calls.length)
    assert.deepEqual(calls, [["watch", "stream-1", "th-1", { width: 640 }]])
    const sender = senders.get("stream-1")
    assert.equal(sender.send(Uint8Array.of(1, 2, 3)), true)
    assert.deepEqual(await watch.next(), { kind: "data", data: Uint8Array.of(1, 2, 3) })
    watch.ack(3)
    watch.update(Payload.of({ width: 1280 }))
    await until(() => calls.length === 3)
    assert.deepEqual(calls.slice(1), [["acked", "stream-1", 3], ["watch", "stream-1", "th-1", { width: 1280 }]])
    assert.equal(senders.get("stream-1"), sender, "the same stream, asked again")
    watch.close()
    await until(() => calls.length === 4)
    assert.deepEqual(calls[3], ["unwatched", "stream-1"])
    assert.equal(sender.send(Uint8Array.of(4)), false, "nothing is sent for a stream nobody watches")
    runtime.close()
    await runtime.done
    await gateway.close()
  })

  test("a runtime ends its stream for the viewer, with its reason, and hears nothing more of it", async () => {
    const { gateway, runtime, calls, senders, session } = await served()
    const watch = session.watch({ threadId: "th-1", stream: "stream-1", request: Payload.of({}) })
    await until(() => senders.has("stream-1"))
    const reason = problem("failed", "The tab closed", "c-1", "not-applied")
    senders.get("stream-1").end(reason)
    assert.deepEqual(await watch.next(), { kind: "ended", problem: reason })
    assert.equal(senders.get("stream-1").send(Uint8Array.of(1)), false)
    runtime.close()
    await runtime.done
    assert.deepEqual(calls.map(([kind]) => kind), ["watch"], "a stream the runtime ended isn't unwatched")
    await gateway.close()
  })

  test("a Thread taken from the runtime, or its link closing, ends its streams for both sides", async () => {
    const { gateway, runtime, calls, senders, session } = await served()
    const taken = session.watch({ threadId: "th-1", stream: "stream-1", request: Payload.of({}) })
    await until(() => senders.has("stream-1"))
    await gateway.assign("th-1", "elsewhere")
    assert.equal((await taken.next()).kind, "ended")
    await until(() => calls.some(([kind]) => kind === "unwatched"))
    assert.equal(senders.get("stream-1").send(Uint8Array.of(1)), false)
    await gateway.assign("th-1", "machine")
    while (runtime.generation("th-1") === undefined) await settle()
    const left = session.watch({ threadId: "th-1", stream: "stream-2", request: Payload.of({}) })
    await until(() => senders.has("stream-2"))
    runtime.close()
    await runtime.done
    assert.deepEqual(calls.at(-1), ["unwatched", "stream-2"])
    assert.equal(problemType((await left.next()).problem), "unavailable")
    await gateway.close()
  })

  test("a runtime without a handler, or that agreed a version before media, never serves a watch", async () => {
    for (const options of [{ noMedia: true }, { versions: { min: 1, max: 2 } }]) {
      const { gateway, runtime, calls, session } = await served(options)
      const watch = session.watch({ threadId: "th-1", stream: "stream-1", request: Payload.of({}) })
      const end = await watch.next()
      assert.equal(end.kind, "ended")
      assert.equal(problemType(end.problem), "unsupported-version")
      assert.deepEqual(calls, [])
      runtime.close()
      await runtime.done
      await gateway.close()
    }
  })
})

describe("a runtime's port requests", () => {
  /** A runtime on a link the test plays the gateway's side of, agreed at `version`, with a port handler that records. */
  async function served(version, options = {}) {
    const link = { ...scriptedLink(), media: [] }
    link.sendMedia = (message) => link.media.push(decodeMediaMessage(message))
    const calls = []
    const senders = new Map()
    const ports = {
      open: (stream, request, sender) => {
        calls.push(["open", stream, request])
        senders.set(stream, sender)
      },
      acked: (stream, received) => calls.push(["acked", stream, received]),
      closed: (stream) => calls.push(["closed", stream]),
      ...(options.sockets && {
        socket: (stream, request, sender) => {
          calls.push(["socket", stream, request])
          senders.set(stream, sender)
        },
        message: (stream, data) => calls.push(["message", stream, [...data]]),
      }),
    }
    link.receiveMedia = (listener) => (link.mediaListener = listener)
    link.push({ ...enrolled, version })
    const runtime = await serveRuntime(link, { runtimeId: "d-laptop", build: "test", handle: async (operation) => answer(operation, null), ports: options.noPorts ? undefined : ports })
    return { link, runtime, calls, senders }
  }
  const request = { to: { kind: "port", port: 3000 }, method: "GET", path: "/assets/app.js?v=2", headers: [["accept", "*/*"]] }

  test("a request reaches the handler, its answer goes back on its stream, paced by the gateway and stopped by it", async () => {
    const { link, runtime, calls, senders } = await served(PORTS_VERSION)
    link.push(decodeGatewayFrame(encodeGatewayFrame({ type: "port-open", stream: "port-req-1", ...request })))
    while (!calls.length) await settle()
    assert.deepEqual(calls, [["open", "port-req-1", request]])
    const sender = senders.get("port-req-1")
    assert.equal(sender.send(encodePortHead({ status: 200, headers: [["content-type", "text/javascript"]] })), true)
    assert.equal(sender.send(Uint8Array.of(1, 2, 3)), true)
    assert.deepEqual(decodePortHead(link.media[0].data), { status: 200, headers: [["content-type", "text/javascript"]] })
    assert.deepEqual([link.media[1].stream, [...link.media[1].data]], ["port-req-1", [1, 2, 3]])
    link.push({ type: "media-ack", stream: "port-req-1", received: 3 })
    link.push({ type: "media-unwatch", stream: "port-req-1" })
    while (calls.length < 3) await settle()
    assert.deepEqual(calls.slice(1), [["acked", "port-req-1", 3], ["closed", "port-req-1"]])
    assert.equal(sender.send(Uint8Array.of(4)), false, "nothing more once the gateway stopped it")
    runtime.close()
    await runtime.done
  })

  test("a runtime with no handler, or on a link before ports, ends the request at once; a body crosses in its frame", async () => {
    for (const [version, options] of [[PORTS_VERSION, { noPorts: true }], [PORTS_VERSION - 1, {}]]) {
      const { link, runtime, calls } = await served(version, options)
      link.push({ type: "port-open", stream: "port-req-1", ...request })
      while (!link.sent.some((frame) => frame.type === "media-end")) await settle()
      assert.equal(problemType(link.sent.find((frame) => frame.type === "media-end").problem), "unsupported-version")
      assert.deepEqual(calls, [])
      runtime.close()
      await runtime.done
    }
    const posted = { ...request, method: "POST", body: Buffer.from("{}").toString("base64") }
    assert.deepEqual(decodeGatewayFrame(encodeGatewayFrame({ type: "port-open", stream: "port-req-2", ...posted })), { type: "port-open", stream: "port-req-2", ...posted })
    assert.throws(() => GatewayFrameEnvelopeSchema.parse({ type: "port-open", stream: "port-req-3", ...request, body: "x".repeat(PORT_BODY_LIMIT * 2) }))
    const files = { to: { kind: "files" }, method: "GET", path: "/file/asset/abc/def/shot.png", headers: [["range", "bytes=0-"]] }
    assert.deepEqual(decodeGatewayFrame(encodeGatewayFrame({ type: "port-open", stream: "port-req-4", ...files })), { type: "port-open", stream: "port-req-4", ...files })
  })

  test("a WebSocket to a port reaches the handler, and its messages cross whole each way with their kinds", async () => {
    const { link, runtime, calls, senders } = await served(PORT_SOCKET_LINK_VERSION, { sockets: true })
    const asked = { port: 5173, path: "/?token=abc", headers: [["origin", "https://p-x.example"]], protocols: ["vite-hmr"] }
    link.push(decodeGatewayFrame(encodeGatewayFrame({ type: "port-socket", stream: "port-sock-1", ...asked })))
    while (!calls.length) await settle()
    assert.deepEqual(calls, [["socket", "port-sock-1", asked]])
    const sender = senders.get("port-sock-1")
    sender.send(encodePortHead({ status: 101, headers: [["sec-websocket-protocol", "vite-hmr"]] }))
    sender.send(encodePortSocketMessage({ text: true, data: new TextEncoder().encode('{"type":"connected"}') }))
    assert.equal(decodePortHead(link.media[0].data).status, 101)
    assert.deepEqual(decodePortSocketMessage(link.media[1].data), { text: true, data: new TextEncoder().encode('{"type":"connected"}') })
    link.mediaListener(encodeMediaMessage("port-sock-1", encodePortSocketMessage({ text: false, data: Uint8Array.of(9) })))
    assert.deepEqual(calls[1], ["message", "port-sock-1", [0, 9]])
    link.push({ type: "media-ack", stream: "port-sock-1", received: 21 })
    link.push({ type: "media-unwatch", stream: "port-sock-1" })
    while (calls.length < 4) await settle()
    assert.deepEqual(calls.slice(2), [["acked", "port-sock-1", 21], ["closed", "port-sock-1"]])
    runtime.close()
    await runtime.done
  })

  test("a runtime on a link before port sockets, or that opens none, ends a WebSocket at once", async () => {
    for (const [version, options] of [[PORT_SOCKET_LINK_VERSION - 1, { sockets: true }], [PORT_SOCKET_LINK_VERSION, {}]]) {
      const { link, runtime, calls } = await served(version, options)
      link.push({ type: "port-socket", stream: "port-sock-2", port: 5173, path: "/", headers: [], protocols: [] })
      while (!link.sent.some((frame) => frame.type === "media-end")) await settle()
      assert.equal(problemType(link.sent.find((frame) => frame.type === "media-end").problem), "unsupported-version")
      assert.deepEqual(calls, [])
      runtime.close()
      await runtime.done
    }
  })
})

describe("a runtime's SSH streams", () => {
  /** A runtime serving SSH on the fake gateway, running th-1, with a handler that records, and a client of it. */
  async function served(options = {}) {
    const gateway = createFakeGateway()
    const calls = []
    const senders = new Map()
    const ssh = {
      open: (stream, threadId, sender) => {
        calls.push(["open", stream, threadId])
        senders.set(stream, sender)
      },
      data: (stream, data) => calls.push(["data", stream, data]),
      acked: (stream, received) => calls.push(["acked", stream, received]),
      closed: (stream) => calls.push(["closed", stream]),
    }
    const runtime = await serveRuntime(await gateway.connectRuntime(), {
      runtimeId: "machine",
      build: "test",
      handle: async (operation) => answer(operation, null),
      ssh: options.noSsh ? undefined : ssh,
      versions: options.versions,
    })
    await gateway.assign("th-1", "machine")
    while (runtime.generation("th-1") === undefined) await settle()
    return { gateway, runtime, calls, senders, session: await gateway.connectClient(client) }
  }
  const until = async (check) => {
    while (!check()) await settle()
  }

  test("an open reaches the handler, and once it says so each side's bytes and taking reach the other", async () => {
    const { gateway, runtime, calls, senders, session } = await served()
    const ssh = session.ssh({ threadId: "th-1", stream: "ssh-stream-1" })
    ssh.send(Uint8Array.of(1, 2))
    await until(() => senders.has("ssh-stream-1"))
    assert.deepEqual(calls, [["open", "ssh-stream-1", "th-1"]])
    const sender = senders.get("ssh-stream-1")
    sender.opened()
    await ssh.opened
    await until(() => calls.length === 2)
    assert.deepEqual([calls[1][0], calls[1][1], [...calls[1][2]]], ["data", "ssh-stream-1", [1, 2]])
    assert.equal(sender.send(Uint8Array.of(3)), true)
    assert.deepEqual(await ssh.next(), { kind: "data", data: Uint8Array.of(3) })
    ssh.took(SSH_ACK_EVERY_BYTES)
    await until(() => calls.length === 3)
    assert.deepEqual(calls[2], ["acked", "ssh-stream-1", SSH_ACK_EVERY_BYTES])
    ssh.close()
    await until(() => calls.length === 4)
    assert.deepEqual(calls[3], ["closed", "ssh-stream-1"])
    assert.equal(sender.send(Uint8Array.of(4)), false, "nothing is sent on a stream its client closed")
    runtime.close()
    await runtime.done
    await gateway.close()
  })

  test("a client sends past its window only once the runtime says it took the bytes", async () => {
    const { gateway, runtime, calls, senders, session } = await served()
    const ssh = session.ssh({ threadId: "th-1", stream: "ssh-stream-1" })
    await until(() => senders.has("ssh-stream-1"))
    const sender = senders.get("ssh-stream-1")
    sender.opened()
    await ssh.opened
    const arrived = () => calls.filter(([kind]) => kind === "data").reduce((sum, [, , data]) => sum + data.byteLength, 0)
    let drained = false
    ssh.send(new Uint8Array(SSH_WINDOW_BYTES + 1))
    void ssh.drained().then(() => (drained = true))
    await until(() => arrived() === SSH_WINDOW_BYTES)
    for (let turn = 0; turn < 20; turn++) await settle()
    assert.equal(arrived(), SSH_WINDOW_BYTES)
    assert.equal(drained, false)
    sender.took(SSH_ACK_EVERY_BYTES - 1)
    for (let turn = 0; turn < 20; turn++) await settle()
    assert.equal(arrived(), SSH_WINDOW_BYTES, "under a quarter window isn't said")
    sender.took(1)
    await until(() => arrived() === SSH_WINDOW_BYTES + 1)
    await ssh.drained()
    runtime.close()
    await runtime.done
    await gateway.close()
  })

  test("a runtime ending a stream ends it for its client with its reason, and hears nothing more of it", async () => {
    const { gateway, runtime, calls, senders, session } = await served()
    const ssh = session.ssh({ threadId: "th-1", stream: "ssh-stream-1" })
    await until(() => senders.has("ssh-stream-1"))
    const reason = problem("unavailable", "The machine's SSH server isn't running", "c-1", "not-applied", { status: 503 })
    senders.get("ssh-stream-1").end(reason)
    await assert.rejects(ssh.opened, (error) => error instanceof SshRefusedError && error.problem.title === reason.title)
    assert.deepEqual(await ssh.next(), { kind: "ended", problem: reason })
    runtime.close()
    await runtime.done
    assert.deepEqual(calls.map(([kind]) => kind), ["open"], "a stream the runtime ended isn't closed again")
    await gateway.close()
  })

  test("a Thread taken from the runtime, or a fence, ends its SSH streams for both sides", async () => {
    const { gateway, runtime, calls, senders, session } = await served()
    const ssh = session.ssh({ threadId: "th-1", stream: "ssh-stream-1" })
    await until(() => senders.has("ssh-stream-1"))
    senders.get("ssh-stream-1").opened()
    await ssh.opened
    await gateway.assign("th-1", "elsewhere")
    assert.equal((await ssh.next()).kind, "ended")
    await until(() => calls.some(([kind]) => kind === "closed"))
    assert.equal(senders.get("ssh-stream-1").send(Uint8Array.of(1)), false)
    runtime.close()
    await runtime.done
    await gateway.close()
  })

  test("a runtime without a handler, or that agreed a version before SSH, never serves one", async () => {
    for (const options of [{ noSsh: true }, { versions: { min: 1, max: SSH_VERSION - 1 } }]) {
      const { gateway, runtime, calls, session } = await served(options)
      const ssh = session.ssh({ threadId: "th-1", stream: "ssh-stream-1" })
      await assert.rejects(ssh.opened, SshRefusedError)
      const end = await ssh.next()
      assert.equal(end.kind, "ended")
      assert.equal(problemType(end.problem), "unsupported-version")
      assert.deepEqual(calls, [])
      runtime.close()
      await runtime.done
      await gateway.close()
    }
  })

  test("SSH frames cross the wire as they were sent", () => {
    assert.deepEqual(decodeClientFrame(encodeClientFrame({ type: "ssh-open", stream: "ssh-stream-1" })), { type: "ssh-open", stream: "ssh-stream-1" })
    assert.deepEqual(decodeGatewayClientFrame(encodeGatewayClientFrame({ type: "ssh-opened", stream: "ssh-stream-1" })), { type: "ssh-opened", stream: "ssh-stream-1" })
    assert.deepEqual(decodeGatewayClientFrame(encodeGatewayClientFrame({ type: "media-ack", stream: "ssh-stream-1", received: 9 })), { type: "media-ack", stream: "ssh-stream-1", received: 9 })
    assert.deepEqual(decodeGatewayFrame(encodeGatewayFrame({ type: "ssh-open", threadId: "th-1", stream: "ssh-stream-1" })), { type: "ssh-open", threadId: "th-1", stream: "ssh-stream-1" })
    assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "ssh-opened", stream: "ssh-stream-1" })), { type: "ssh-opened", stream: "ssh-stream-1" })
    assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "media-ack", stream: "ssh-stream-1", received: 9 })), { type: "media-ack", stream: "ssh-stream-1", received: 9 })
  })
})

describe("SSH pacing", () => {
  test("sends nothing until released, then pieces of at most a chunk while under a window not taken", () => {
    const sent = []
    const outgoing = new SshOutgoing((piece) => (sent.push(piece.byteLength), true))
    outgoing.write(new Uint8Array(SSH_WINDOW_BYTES + SSH_CHUNK_BYTES + 3))
    assert.deepEqual(sent, [])
    outgoing.release()
    assert.equal(sent.length, SSH_WINDOW_BYTES / SSH_CHUNK_BYTES)
    assert.ok(sent.every((bytes) => bytes === SSH_CHUNK_BYTES))
    assert.equal(outgoing.queued, SSH_CHUNK_BYTES + 3)
    outgoing.acked(10)
    assert.equal(sent.at(-1), 10, "only as much as was taken")
    outgoing.acked(SSH_WINDOW_BYTES + 10)
    assert.equal(outgoing.queued, 0)
    assert.equal(sent.reduce((sum, bytes) => sum + bytes, 0), SSH_WINDOW_BYTES + SSH_CHUNK_BYTES + 3)
  })

  test("closes once it can't transmit, and settles whoever waits for it to drain", async () => {
    let open = true
    const outgoing = new SshOutgoing(() => open)
    outgoing.release()
    outgoing.write(new Uint8Array(SSH_WINDOW_BYTES * 2))
    const drained = outgoing.drained()
    open = false
    outgoing.acked(SSH_WINDOW_BYTES)
    await drained
    assert.equal(outgoing.queued, 0)
    outgoing.write(Uint8Array.of(1))
    assert.equal(outgoing.queued, 0, "nothing more is taken once closed")
  })

  test("says what it took once a quarter window more, and not for every keystroke", () => {
    const said = []
    const incoming = new SshIncoming((received) => said.push(received))
    for (let index = 0; index < 100; index++) incoming.took(1)
    assert.deepEqual(said, [])
    incoming.took(SSH_ACK_EVERY_BYTES)
    assert.deepEqual(said, [SSH_ACK_EVERY_BYTES + 100])
  })
})

describe("client frames", () => {
  test("a call carries its input after the envelope, unread, and decodes to the same operation", () => {
    const input = Payload.encoded('{"text": "hi",\n "n": 1.50}')
    const text = encodeClientFrame({ type: "call", operation: { ...operation, input } })
    const decoded = decodeClientFrame(text)
    assert.equal(decoded.type, "call")
    assert.equal(decoded.operation.input.text, input.text)
    assert.deepEqual({ ...decoded.operation, input: undefined }, { ...operation, input: undefined })
  })
  test("a reply and an event cross with their payloads as their producers wrote them", () => {
    const value = Payload.encoded("not even JSON to the gateway")
    const reply = decodeGatewayClientFrame(encodeGatewayClientFrame({ type: "reply", reply: { v: PROTOCOL_VERSION, id: operation.id, ok: true, value } }))
    assert.equal(reply.reply.value.text, value.text)
    const event = Payload.encoded('{"type":"delta","text":"caf\\u00e9"}')
    const framed = decodeGatewayClientFrame(
      encodeGatewayClientFrame({ type: "event", event: { v: PROTOCOL_VERSION, stream: "thread:th-1", seq: 3, at: new Date(0).toISOString(), event } })
    )
    assert.equal(framed.event.event.text, event.text)
    assert.equal(framed.event.seq, 3)
  })
  test("the heartbeat is fixed text, the same for runtimes and clients, so a gateway can answer it without reading it", () => {
    assert.deepEqual(decodeClientFrame(PING), { type: "ping" })
    assert.deepEqual(decodeGatewayClientFrame(PONG), { type: "pong" })
    assert.equal(encodeRuntimeFrame({ type: "ping" }), PING)
    assert.deepEqual(decodeGatewayFrame(PONG), { type: "pong" })
  })
  test("a runtime's link passes no pong on, and ends at a refusal", async () => {
    const [near, far] = socketPair()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const link = runtimeLinkOverSocket(near)
    far.send(PONG)
    far.send(encodeGatewayFrame({ type: "refused", problem: problem("unauthorized", "No", "c-1", "not-applied") }))
    assert.equal((await link.next()).type, "refused")
    assert.equal(link.closed, true)
  })
  test("a frame that isn't one, or a payload where none goes, is refused", () => {
    assert.throws(() => decodeClientFrame('{"type":"call"}'), WireError)
    assert.throws(() => decodeClientFrame('{"type":"ping"}\nextra'), WireError)
    assert.throws(() => decodeClientFrame(encodeClientFrame({ type: "call", operation: { ...operation, input: Payload.of(1) } }).split("\n")[0]), WireError)
  })
  test("a renewal crosses as frames: a token in, its expiry back, and a closing that says why", () => {
    assert.deepEqual(decodeClientFrame(encodeClientFrame({ type: "renew", token: "t-2" })), { type: "renew", token: "t-2" })
    assert.deepEqual(decodeGatewayClientFrame(encodeGatewayClientFrame({ type: "renewed", expiresAt: 1_800_000_000 })), { type: "renewed", expiresAt: 1_800_000_000 })
    const closing = { type: "closing", problem: problem("unauthorized", "The credential expired", "c-1", "not-applied", { status: 401 }) }
    assert.deepEqual(decodeGatewayClientFrame(encodeGatewayClientFrame(closing)), closing)
    assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "renew", token: "t-2" })), { type: "renew", token: "t-2" })
    assert.deepEqual(decodeGatewayFrame(encodeGatewayFrame({ type: "renewed", expiresAt: 1_800_000_000 })), { type: "renewed", expiresAt: 1_800_000_000 })
    assert.equal(CLOSE_CODES.credentialExpired, 4001)
    assert.equal(CLOSE_CODES.credentialRevoked, 4003)
  })
  test("a session renews each connection's token in the socket when it's due, and again after each renewal", async () => {
    let far
    const tokens = ["t-2", "t-3"]
    const session = clientSessionOverSockets(
      () => {
        const [near, other] = socketPair()
        far = other
        return near
      },
      { credential: { token: async () => tokens.shift(), renewInMs: () => 0 } }
    )
    const renews = []
    void session.call({ ...operation, input: Payload.of({}) })
    await new Promise((resolve) => setTimeout(resolve, 10))
    far.addEventListener("message", (event) => {
      const frame = decodeClientFrame(event.data)
      if (frame.type !== "renew") return
      renews.push(frame.token)
      far.send(encodeGatewayClientFrame({ type: "renewed", expiresAt: 1_800_000_000 }))
    })
    await new Promise((resolve) => setTimeout(resolve, 2_150))
    assert.deepEqual(renews, ["t-2", "t-3"])
    session.close()
  })
  test("a closing ends the connection at once: what was pending is unknown, and the session hears why", async () => {
    let far
    const heard = []
    const session = clientSessionOverSockets(
      () => {
        const [near, other] = socketPair()
        far = other
        return near
      },
      { onClosing: (endpoint, reason) => heard.push([endpoint.kind, reason.type]) }
    )
    const replied = session.call({ ...operation, input: Payload.of({}) })
    await new Promise((resolve) => setTimeout(resolve, 10))
    far.send(encodeGatewayClientFrame({ type: "closing", problem: problem("forbidden", "This device was removed", "c-1", "not-applied", { status: 403 }) }))
    const reply = await replied
    assert.equal(reply.problem.outcome, "unknown")
    assert.deepEqual(heard, [["thread", "urn:mako:problem:forbidden"]])
  })
  test("asking whether the gateway is heard pings each connection, counts anything that comes, and ends none that stays silent", async () => {
    const [near, far] = socketPair()
    const session = clientSessionOverSockets(() => near)
    const received = []
    far.addEventListener("message", ({ data }) => received.push(data))
    try {
      assert.equal(await session.heard(50), false, "no connection open: nothing to hear")
      void session.call({ ...operation, input: Payload.of({}) })
      await new Promise((resolve) => setImmediate(resolve))
      // A data frame first, not a pong: anything heard says the network is up.
      const answered = session.heard(1_000)
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(received.at(-1), PING)
      far.send(encodeGatewayClientFrame({ type: "reply", reply: { v: PROTOCOL_VERSION, id: crypto.randomUUID(), ok: true } }))
      assert.equal(await answered, true)
      // Silent past the deadline: not heard, and the connection is left as it was.
      assert.equal(await session.heard(50), false)
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(near.readyState, 1, "still open")
    } finally {
      session.close()
    }
  })
  test("a follower is told the next time the connection carrying its stream is heard, once, and not after it stops asking", async () => {
    const [near, far] = socketPair()
    const session = clientSessionOverSockets(() => near)
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    try {
      const stream = sessionStream("d-mac", "c-1")
      const subscription = session.subscribe({ stream, after: 0 })
      await settle()
      let heard = 0
      session.heardOn(stream, () => heard++)
      far.send(PONG)
      await settle()
      far.send(PONG)
      await settle()
      assert.equal(heard, 1, "once, at the next thing heard")
      session.heardOn(stream, () => heard++)()
      far.send(PONG)
      await settle()
      assert.equal(heard, 1, "not once it stopped asking")
      session.heardOn(sessionStream("d-other", "c-2"), () => heard++)
      far.send(PONG)
      await settle()
      assert.equal(heard, 1, "nor for a stream no connection carries")
      subscription.close()
    } finally {
      session.close()
    }
  })
  test("a follower is told only of its own stream's connection: a pong on another Thread's or the account's says nothing of it", async () => {
    const pairs = []
    const session = clientSessionOverSockets(() => {
      const pair = socketPair()
      pairs.push(pair)
      return pair[0]
    })
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    try {
      const stream = sessionStream("d-mac", "c-1")
      const subscription = session.subscribe({ stream, after: 0 })
      void session.call({ ...operation, id: crypto.randomUUID(), target: { kind: "thread", threadId: "th-2" }, input: Payload.of({}) })
      await settle()
      assert.equal(pairs.length, 2)
      let heard = 0
      session.heardOn(stream, () => heard++)
      pairs[1][1].send(PONG)
      await settle()
      assert.equal(heard, 0, "another connection's pong")
      pairs[0][1].send(PONG)
      await settle()
      assert.equal(heard, 1, "its own connection's")
      subscription.close()
    } finally {
      session.close()
    }
  })
  for (const [name, ending] of [
    ["a refusal of the stream", (stream) => ({ type: "refused", stream, problem: problem("unauthorized", "No", "c-1", "not-applied") })],
    ["the connection closing", () => ({ type: "closing", problem: problem("unauthorized", "The credential expired", "c-1", "not-applied", { status: 401 }) })],
  ]) test(`a frame that ends a follower's stream (${name}) isn't its link heard`, async () => {
    const [near, far] = socketPair()
    const session = clientSessionOverSockets(() => near)
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    try {
      const stream = sessionStream("d-mac", "c-1")
      const subscription = session.subscribe({ stream, after: 0 })
      await settle()
      let heard = 0
      session.heardOn(stream, () => heard++)
      far.send(encodeGatewayClientFrame(ending(stream)))
      await settle()
      await assert.rejects(subscription.next(100), { name: "LinkClosedError" }, "the stream ended")
      assert.equal(heard, 0, "so nothing showed its link sound")
    } finally {
      session.close()
    }
  })
  test("asking whether the gateway is heard counts only the connections open when it asked, not one opened since", async () => {
    const pairs = []
    const session = clientSessionOverSockets(() => {
      const pair = socketPair()
      pairs.push(pair)
      return pair[0]
    })
    try {
      void session.call({ ...operation, id: crypto.randomUUID(), input: Payload.of({}) })
      await new Promise((resolve) => setImmediate(resolve))
      const answered = session.heard(100)
      // Another Thread's connection, opened after the ask, answers; the one asked stays silent.
      void session.call({ ...operation, id: crypto.randomUUID(), target: { kind: "thread", threadId: "th-2" }, input: Payload.of({}) })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(pairs.length, 2)
      pairs[1][1].send(PONG)
      assert.equal(await answered, false, "a connection opened since says nothing of the ones that were")
    } finally {
      session.close()
    }
  })
  test("a wait to hear the gateway again is told of anything that comes on a connection, a later one included, until it stops", async () => {
    const [near, far] = socketPair()
    const session = clientSessionOverSockets(() => near)
    let heard = 0
    const stop = session.onHeard(() => void (heard += 1))
    try {
      // Nothing open yet: it waits, with nothing sent.
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(heard, 0)
      void session.call({ ...operation, input: Payload.of({}) })
      await new Promise((resolve) => setImmediate(resolve))
      far.send(PONG)
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(heard, 1, "told when the gateway is heard")
      stop()
      far.send(PONG)
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(heard, 1, "and not once it stopped")
    } finally {
      session.close()
    }
  })
  test("ending one wait leaves the socket and the other calls alive, including a repeat of the same id", async () => {
    const [near, far] = socketPair()
    const session = clientSessionOverSockets(() => near)
    const asked = { ...operation, input: Payload.of({}) }
    const received = []
    far.addEventListener("message", ({ data }) => received.push(decodeClientFrame(data).operation.id))
    try {
      const beforeOpen = new AbortController()
      const early = session.call(asked, beforeOpen.signal)
      beforeOpen.abort()
      await assert.rejects(early, { name: "AbortError" })
      const stop = new AbortController()
      const lost = session.call(asked, stop.signal)
      const repeat = session.call({ ...asked, attempt: 2 })
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(received, [asked.id, asked.id], "no dispatch after the first caller gave up")
      far.send(PONG)
      stop.abort()
      await assert.rejects(lost, { name: "AbortError" })
      const answer = (id) => far.send(encodeGatewayClientFrame({ type: "reply", reply: { v: PROTOCOL_VERSION, id, ok: true } }))
      answer(asked.id)
      assert.equal((await repeat).ok, true)
      const id = crypto.randomUUID()
      const restored = session.call({ ...asked, id })
      answer(asked.id)
      answer(id)
      assert.equal((await restored).id, id, "a late reply never satisfies the next read")
      assert.equal(near.readyState, 1)
    } finally {
      session.close()
    }
  })
  test("closing after an expired read handles both a late socket and a failed opening", async (t) => {
    for (const fails of [false, true]) {
      const opening = Promise.withResolvers()
      const session = clientSessionOverSockets(() => opening.promise)
      const subscription = session.subscribe({ stream: "thread:th-1", after: 0 })
      const stop = new AbortController()
      const read = session.call({ ...operation, input: Payload.of({}) }, stop.signal)
      stop.abort()
      await assert.rejects(read, { name: "AbortError" })
      subscription.close()
      session.close()
      if (fails) {
        opening.reject(new Error("The socket failed to open"))
        // A second rejection from either cleanup callback would escape the caller at this turn.
        await new Promise((resolve) => setImmediate(resolve))
      } else {
        const [near] = socketPair()
        const sent = t.mock.method(near, "send")
        opening.resolve(near)
        await new Promise((resolve) => setImmediate(resolve))
        assert.equal(near.readyState, 3)
        assert.ok(sent.mock.calls.every(({ arguments: [data] }) => decodeClientFrame(data).type !== "call"))
      }
    }
  })
  test("a connection that goes silent, as after a sleep on a network the wake didn't keep, ends at the next heartbeat", async () => {
    let far
    const session = clientSessionOverSockets(
      () => {
        const [near, other] = socketPair()
        far = other
        return near
      },
      { heartbeatMs: 100, silentMs: 2_000 }
    )
    let answering = true
    let pinged = 0
    const replied = session.call({ ...operation, input: Payload.of({}) })
    const subscription = session.subscribe({ stream: "thread:th-1", after: 0 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    far.addEventListener("message", (event) => {
      if (event.data !== PING) return
      pinged++
      if (answering) far.send(PONG)
    })
    while (pinged < 4) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(far.readyState, 1, "answered pongs keep it open")
    // The far end stops answering and never closes: a socket the client would otherwise wait on for minutes. The next
    // heartbeat past the silent window ends it; the wait on that is a hang guard thirty windows long.
    answering = false
    const pingedBefore = pinged
    let guard
    const hung = new Promise((_, reject) => {
      guard = setTimeout(() => reject(new Error("still open 60 s after the far end went silent")), 60_000)
    })
    try {
      const reply = await Promise.race([replied, hung])
      assert.equal(reply.problem.outcome, "unknown", "the call in flight is answered unknown, to be repeated under its id")
      await assert.rejects(Promise.race([subscription.next(), hung]), (error) => !/still open/.test(error.message), "the subscription ends, for its reader to follow again")
      // Told in heartbeats, not the clock: a stalled runner sends fewer, and a window that ran long sends more.
      assert.ok(pinged - pingedBefore <= 22, `ended within a heartbeat of the 20 the silent window holds (${pinged - pingedBefore})`)
    } finally {
      clearTimeout(guard)
    }
  })
  test("a connection gone quiet is probed at once, and ended when the probe goes unanswered, long before it's silent", async () => {
    let answering = true
    let pinged = 0
    const session = clientSessionOverSockets(
      () => {
        const [near, far] = socketPair()
        far.addEventListener("message", (event) => {
          if (event.data !== PING) return
          pinged++
          if (answering) far.send(PONG)
        })
        return near
      },
      { heartbeatMs: 200, silentMs: 60_000, quietMs: 300, quietCheckMs: 50, quietProbeMs: 400 }
    )
    const subscription = session.subscribe({ stream: "thread:th-1", after: 0 })
    while (pinged < 2) await new Promise((resolve) => setTimeout(resolve, 10))
    // Half-open: the far end still holds the socket and never closes it, but nothing comes back.
    answering = false
    const stopped = Date.now()
    await assert.rejects(Promise.race([subscription.next(), new Promise((_, reject) => setTimeout(() => reject(new Error("still open")), 5_000))]), (error) => !/still open/.test(error.message), "ended by its unanswered probe")
    const after = Date.now() - stopped
    assert.ok(after < 2_000, `ended about quiet + probe after the far end went quiet, not at the silent window (${after} ms)`)
    session.close()
  })
  test("a slow link that answers its probe late, within the probe's time, is never ended for being quiet", async () => {
    let pinged = 0
    let far
    const session = clientSessionOverSockets(
      () => {
        const [near, other] = socketPair()
        far = other
        // Every answer takes 350 ms: past the quiet window's check, inside the probe's time.
        far.addEventListener("message", (event) => {
          if (event.data !== PING) return
          pinged++
          setTimeout(() => far.readyState === 1 && far.send(PONG), 350)
        })
        return near
      },
      { heartbeatMs: 200, silentMs: 60_000, quietMs: 250, quietCheckMs: 50, quietProbeMs: 600 }
    )
    const subscription = session.subscribe({ stream: "thread:th-1", after: 0 })
    const live = await Promise.race([subscription.next().then(() => "frame", () => "ended"), new Promise((resolve) => setTimeout(() => resolve("open"), 3_000))])
    assert.equal(live, "open", "three seconds of late answers, never ended")
    assert.ok(pinged >= 10, `probed and beaten throughout (${pinged} pings)`)
    assert.equal(far.readyState, 1)
    session.close()
  })
  test("waking ends a connection not heard from within a heartbeat at once, and one that doesn't answer a ping soon", async () => {
    let answering = true
    const session = clientSessionOverSockets(
      () => {
        const [near, far] = socketPair()
        far.addEventListener("message", (event) => event.data === PING && answering && far.send(PONG))
        return near
      },
      { heartbeatMs: 25_000, wakeProbeMs: 1_000 }
    )
    const quiet = session.subscribe({ stream: "thread:th-1", after: 0 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    session.wake()
    const live = await Promise.race([quiet.next(), new Promise((resolve) => setTimeout(() => resolve("open"), 1_500))])
    assert.equal(live, "open", "it answered the wake's ping: kept")
    // A short sleep on a network the wake didn't keep: heard moments ago, and nothing comes back now.
    answering = false
    session.wake()
    await assert.rejects(quiet.next(), "unanswered, it ends within the probe")
    const again = session.subscribe({ stream: "thread:th-1", after: 0 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const realNow = Date.now
    // The wall clock moves on while the machine sleeps; nothing was heard in that time.
    Date.now = () => realNow() + 10 * 60_000
    try {
      session.wake()
    } finally {
      Date.now = realNow
    }
    await assert.rejects(again.next(), "quiet for the length of the sleep: ended without waiting for a ping")
    session.close()
  })
  test("a call whose connection closes before its reply is answered unavailable, with an unknown outcome", async () => {
    let far
    const session = clientSessionOverSockets(() => {
      const [near, other] = socketPair()
      far = other
      return near
    })
    const replied = session.call({ ...operation, input: Payload.of({}) })
    await new Promise((resolve) => setTimeout(resolve, 0))
    far.close()
    const reply = await replied
    assert.equal(reply.ok, false)
    assert.equal(reply.problem.type, "urn:mako:problem:unavailable")
    assert.equal(reply.problem.outcome, "unknown")
    assert.equal(reply.problem.correlationId, operation.correlationId)
  })
})

describe("records crossing between stores", () => {
  const hash = (byte) => byte.toString(16).padStart(2, "0").repeat(32)
  const version = (seq, chunks, kind = "append") => ({ seq, kind, at: 1, size: 4, digest: null, tail: null, chunks: chunks.join(""), detail: null, writer: null, writerSource: null })
  const bundle = (versions) => RecordBundleSchema.parse({ harness: "codex", nativeId: "s1", layout: { home: "/h", roots: {}, paths: {} }, marks: {}, units: [{ key: "k", role: "file", path: "codex:s1.jsonl", places: null, versions }] })
  const holding = (versions) => () => ({ head: versions.length - 1, version: (seq) => versions[seq] && { kind: versions[seq].kind, chunks: versions[seq].chunks } })

  test("a pack carries each chunk's header and body, and a pack that isn't whole is refused", () => {
    const chunks = [{ hash: hash(1), codec: 1, size: 9, body: new Uint8Array([1, 2, 3]) }, { hash: hash(2), codec: 0, size: 2, body: new Uint8Array([4, 5]) }]
    const pack = encodeChunkPack(chunks)
    assert.equal(pack.length, 2 * CHUNK_HEADER_BYTES + 5)
    assert.deepEqual(decodeChunkPack(pack).map(({ hash, codec, size, body, offset }) => ({ hash, codec, size, body: [...body], offset })), [
      { hash: hash(1), codec: 1, size: 9, body: [1, 2, 3], offset: CHUNK_HEADER_BYTES },
      { hash: hash(2), codec: 0, size: 2, body: [4, 5], offset: 2 * CHUNK_HEADER_BYTES + 3 },
    ])
    assert.throws(() => decodeChunkPack(pack.subarray(0, pack.length - 1)), /runs past its pack/)
    assert.throws(() => decodeChunkPack(new Uint8Array(CHUNK_HEADER_BYTES)), /Not a chunk pack/)
  })

  test("one rule takes a bundle: what's held must match, what's new must follow, and each chunk is named once", () => {
    const held = [version(0, [hash(1)]), version(1, [hash(2)])]
    const arriving = bundle([...held, version(2, [hash(3), hash(1)])])
    const planned = planRecordImport(arriving, holding(held))
    assert.equal(planned.held, 2)
    assert.deepEqual(planned.taking.map(({ version }) => version.seq), [2])
    assert.deepEqual(recordChunks(arriving.units[0].versions), [hash(1), hash(2), hash(3)])
    assert.deepEqual(planRecordImport(arriving, () => undefined).taking.length, 3, "a store that holds nothing takes it all")
    const diverged = bundle([version(0, [hash(1)]), version(1, [hash(9)])])
    assert.throws(() => planRecordImport(diverged, holding(held)), (error) => error instanceof RecordConflictError && error.conflict === "diverged" && error.seq === 1)
    assert.throws(() => planRecordImport(bundle([version(3, [hash(4)])]), holding(held)), (error) => error instanceof RecordConflictError && error.conflict === "gap" && error.head === 1)
    assert.throws(() => planRecordImport(bundle([version(0, [hash(1)], "replace")]), holding(held)), /went on in two places/, "a version held with another kind")
    assert.equal(RecordBundleSchema.safeParse({ ...arriving, units: [{ ...arriving.units[0], versions: [{ ...arriving.units[0].versions[0], chunks: "abc" }] }] }).success, false, "chunks are whole hashes")
  })

  test("a database's schema two stores each captured is kept as each store's own; a session's own records still refuse", () => {
    const held = [version(0, [hash(1)], "replace"), version(1, [hash(2)], "replace")]
    const schema = (versions, rows = []) => RecordBundleSchema.parse({ harness: "opencode", nativeId: "s2", layout: { home: "/h", roots: {}, paths: {} }, marks: {}, units: [
      { key: "opencode.db\tschema", role: "schema", path: null, places: null, versions },
      ...rows,
    ] })
    const row = { key: "opencode.db\trow", role: "row", path: null, places: null, versions: [version(0, [hash(5)], "replace")] }
    // The machine's OpenCode made its database before any session of this one's arrived: its own history of the schema.
    const elsewhere = planRecordImport(schema([version(0, [hash(7)], "replace")], [row]), (key) => (key.endsWith("schema") ? holding(held)() : undefined))
    assert.deepEqual(elsewhere.kept, ["opencode.db\tschema"], "the store keeps its own description of the database")
    assert.deepEqual(elsewhere.taking.map(({ unit }) => unit.key), ["opencode.db\trow"], "the session's rows still come")
    // One that follows on from what's held is taken, as any unit's is.
    const following = planRecordImport(schema([...held, version(2, [hash(3)], "replace")]), holding(held))
    assert.deepEqual([following.kept, following.taking.map(({ version }) => version.seq)], [[], [2]])
    // A store that holds none takes it whole.
    assert.equal(planRecordImport(schema([version(0, [hash(7)], "replace")]), () => undefined).taking.length, 1)
    // A harness says which rows describe its store (its migration list): those are kept the same way; without it, refused.
    const migration = { key: "opencode.db\trow\tmigration\t{}", role: "row", path: null, places: null, versions: [version(0, [hash(8)], "replace")] }
    const heldMigration = (key) => (key.endsWith("{}") ? holding([version(0, [hash(9)], "replace")])() : undefined)
    const describes = (unit) => unit.role === "schema" || unit.key.includes("\trow\tmigration\t")
    assert.deepEqual(planRecordImport(schema([], [migration]), heldMigration, describes).kept, [migration.key])
    assert.throws(() => planRecordImport(schema([], [migration]), heldMigration), /went on in two places/, "by default only a schema is the store's")
    // A session's own rows that went on in two places are refused, as ever.
    assert.throws(() => planRecordImport(schema([], [row]), (key) => (key.endsWith("row") ? holding([version(0, [hash(6)], "replace")])() : undefined)), /went on in two places/)
  })
})

describe("a call to a gateway over HTTP", () => {
  test("every try carries the call's one correlation ID, and its trace says it was sent again and what ended each try", async () => {
    const sent = []
    const answers = [
      () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) }) },
      () => new Response("{}", { status: 503 }),
      () => new Response(JSON.stringify({ ok: true, versions: 1, held: 0, through: 1 }), { status: 200 }),
    ]
    const fetch = async (_url, init) => {
      sent.push(init.headers.get(CORRELATION_HEADER))
      return answers.shift()()
    }
    const trace = { tries: 0, failures: [] }
    const remote = recordsOverHttp({ id: "t", base: "https://gw/v1/threads/t-1/records", authorization: () => "Bearer t", fetch, backoff: [1, 1] })
    assert.equal((await remote.pushWith({ harness: "claude", nativeId: "s", units: [] }, [], trace)).ok, true)
    assert.equal(sent.length, 3)
    assert.ok(sent.every((id) => id === trace.correlationId), "the gateway logs every try under the one ID")
    assert.equal(trace.tries, 3)
    assert.equal(trace.failures.length, 2)
    assert.match(trace.failures[0], /^ECONNRESET after \d+ ms$/)
    assert.match(trace.failures[1], /^503 after \d+ ms$/)
  })

  test("a busy gateway's Retry-After is waited out before the call goes again, never past the most", async () => {
    const answers = [
      () => new Response(JSON.stringify({ title: "Busy: try again in a few seconds" }), { status: 429, headers: { "retry-after": "0.3" } }),
      () => new Response("{}", { status: 503, headers: { "retry-after": "nonsense" } }),
      () => new Response(JSON.stringify({ missing: [] }), { status: 200 }),
    ]
    const fetch = async () => answers.shift()()
    const trace = { tries: 0, failures: [] }
    const remote = recordsOverHttp({ id: "t", base: "https://gw/v1/devices/d/originals", authorization: () => "Bearer t", fetch, backoff: [1, 1] })
    // The waits it asks for between tries, counted rather than timed.
    const timer = globalThis.setTimeout
    const waits = []
    globalThis.setTimeout = (run, ms, ...rest) => {
      waits.push(ms)
      return timer(run, ms, ...rest)
    }
    try {
      assert.deepEqual(await remote.missing(["a".repeat(64)], trace), [])
    } finally {
      globalThis.setTimeout = timer
    }
    assert.equal(trace.tries, 3)
    assert.deepEqual(waits, [300, 1], "the 300 ms the gateway asked, then for one it can't read the client's own backoff")
    assert.equal(retryAfterMs("2"), 2_000)
    assert.equal(retryAfterMs(new Date(Date.now() + 5_000).toUTCString()) > 3_000, true)
    assert.equal(retryAfterMs("3600"), RETRY_AFTER_MOST_MS)
    assert.equal(retryAfterMs(null), 0)
  })

  test("a refusal names the call's own correlation ID when the gateway's answer names none", async () => {
    let sent
    const fetch = async (_url, init) => {
      sent = init.headers.get(CORRELATION_HEADER)
      return new Response(JSON.stringify({ title: "No such Thread" }), { status: 404 })
    }
    const call = gatewayCalls({ id: "t", base: "https://gw", authorization: () => "t", fetch })
    await assert.rejects(call("/sessions"), (error) => error instanceof GatewayHttpError && error.call?.correlationId === sent && error.described.includes(`correlation ${sent}`))
  })

  test("a call refused with a 401 renews its token once and goes again with the renewed one; refused again, it fails", async () => {
    const tokens = []
    let current = "Bearer stale"
    let renewals = 0
    const fetch = async (_url, init) => {
      tokens.push(init.headers.get("authorization"))
      return init.headers.get("authorization") === "Bearer fresh"
        ? new Response(JSON.stringify({ ok: true }), { status: 200 })
        : new Response(JSON.stringify({ title: "The connection token has expired" }), { status: 401 })
    }
    const renew = async () => {
      renewals += 1
      current = renewals === 1 ? "Bearer fresh" : current
    }
    const call = gatewayCalls({ id: "t", base: "https://gw", authorization: () => current, renew, fetch })
    assert.equal((await call("/sessions/with-chunks", { method: "POST" })).status, 200)
    assert.deepEqual([tokens, renewals], [["Bearer stale", "Bearer fresh"], 1])
    current = "Bearer revoked"
    tokens.length = 0
    await assert.rejects(call("/sessions/with-chunks", { method: "POST" }), (error) => error instanceof GatewayHttpError && error.status === 401)
    assert.deepEqual([tokens, renewals], [["Bearer revoked", "Bearer revoked"], 2], "renewed once a call, then the refusal is the call's")
  })

  test("a refusal keeps its problem's detail, so its log line says why", async () => {
    const fetch = async () => new Response(JSON.stringify({ title: "The pack was refused", detail: "The chunk 9032b81c isn't the chunk its hash names", correlationId: "c-1" }), { status: 400 })
    const call = gatewayCalls({ id: "t", base: "https://gw", authorization: () => "t", fetch })
    await assert.rejects(call("/chunks", { method: "PUT" }), (error) => error instanceof GatewayHttpError && error.message === "The pack was refused" && error.detail === "The chunk 9032b81c isn't the chunk its hash names" &&
      error.described === "The pack was refused: The chunk 9032b81c isn't the chunk its hash names (PUT /chunks answered 400, correlation c-1)")
  })
})

describe("a project's recipe authority over HTTP", () => {
  const record = (version, extra = {}) => ({ version, state: "draft", savedAt: 1, recipe: { values: { A: "1" } }, ...extra })
  const served = (answers) => {
    const asked = []
    const fetch = async (url, init) => {
      asked.push({ url: String(url), method: init.method, authorization: init.headers.get("authorization"), body: init.body ? JSON.parse(init.body) : undefined })
      const [status, body] = answers.shift()
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
    }
    return { asked, fetch }
  }

  test("a device's names its repository on every route; a machine's names none; answers are read by their schemas", async () => {
    const device = served([[200, { change: 3, published: 1, versions: [record(1, { state: "published" })], more: false }], [200, record(2, { parent: 1 })], [200, { ok: false, published: record(3, { state: "published" }), reason: "Version 3 was published after this draft was made from version 1." }]])
    const authority = recipesOverHttp({ id: "a", base: "https://gw/v1/recipes", authorization: () => "Bearer t", fetch: device.fetch, repository: "https://github.com/acme/app" })
    assert.equal((await authority.changes(0)).published, 1)
    const save = { id: crypto.randomUUID(), parent: 1, savedAt: 2, recipe: { values: { A: "2" } } }
    assert.equal((await authority.save(save)).version, 2)
    const refused = await authority.publish({ version: 2, proof: { at: 3, on: "this Mac", place: "local", checkout: "/p", steps: [] }, publishedAt: 3 })
    assert.equal(refused.ok, false)
    assert.equal(refused.ok === false && refused.published?.version, 3)
    assert.deepEqual(device.asked.map((call) => [call.method, call.url]), [
      ["GET", "https://gw/v1/recipes/changes?after=0&repository=https%3A%2F%2Fgithub.com%2Facme%2Fapp"],
      ["POST", "https://gw/v1/recipes/save?repository=https%3A%2F%2Fgithub.com%2Facme%2Fapp"],
      ["POST", "https://gw/v1/recipes/publish?repository=https%3A%2F%2Fgithub.com%2Facme%2Fapp"],
    ])
    assert.deepEqual(device.asked[1].body, save, "the save carries its own id, so a repeat makes no second version")
    assert.ok(device.asked.every((call) => call.authorization === "Bearer t"))

    const machine = served([[200, { change: 0, published: null, versions: [], more: false }]])
    await recipesOverHttp({ id: "m", base: "https://gw/v1/machines/m1/recipes", authorization: () => "Bearer m", fetch: machine.fetch }).changes(0)
    assert.equal(machine.asked[0].url, "https://gw/v1/machines/m1/recipes/changes?after=0")
  })

  test("a busy gateway is asked again; a refusal is thrown with its title, once", async () => {
    const busy = served([[503, {}], [200, record(4)]])
    const authority = recipesOverHttp({ id: "a", base: "https://gw", authorization: () => "t", fetch: busy.fetch, backoff: [1, 1] })
    assert.equal((await authority.prove({ version: 4, proof: { at: 1, on: "a cloud machine", place: "cloud", checkout: "/w", steps: [] } })).version, 4)
    assert.equal(busy.asked.length, 2)
    const refusing = served([[409, { title: "Version 9 isn't a published version of this project's recipe" }]])
    await assert.rejects(recipesOverHttp({ id: "a", base: "https://gw", authorization: () => "t", fetch: refusing.fetch, backoff: [1] }).save({ id: crypto.randomUUID(), parent: 9, savedAt: 1, recipe: {} }), (error) => error instanceof GatewayHttpError && error.status === 409 && /isn't a published version/.test(error.message))
    assert.equal(refusing.asked.length, 1)
  })

  test("a recipe fits while its JSON is within the wire's bound", () => {
    assert.ok(recipeFits(JSON.stringify({ values: { A: "x".repeat(RECIPE_WIRE_BYTES - 100) } })))
    assert.ok(!recipeFits(JSON.stringify({ values: { A: "x".repeat(RECIPE_WIRE_BYTES) } })))
  })
})

describe("a Thread moving between a device and the cloud", () => {
  const sha = (char) => char.repeat(40)
  const checkpoint = { version: 1, sha256: "a".repeat(64), bytes: 1_000, head: sha("1"), branch: "mako/fix", index: sha("2"), work: sha("3") }

  test("a checkpoint names its bundle and its three commits, within the limit", () => {
    assert.deepEqual(MoveCheckpointSchema.parse(checkpoint), checkpoint)
    assert.ok(MoveCheckpointSchema.safeParse({ ...checkpoint, branch: undefined }).success, "a detached HEAD has no branch")
    assert.ok(!MoveCheckpointSchema.safeParse({ ...checkpoint, bytes: MOVE_CHECKPOINT_MAX_BYTES + 1 }).success)
    assert.ok(!MoveCheckpointSchema.safeParse({ ...checkpoint, sha256: "A".repeat(64) }).success)
    assert.ok(!MoveCheckpointSchema.safeParse({ ...checkpoint, extra: true }).success, "nothing else rides along")
  })

  test("a claim carries the Sessions released, and the answer is a claim or a refusal", () => {
    const session = { id: crypto.randomUUID(), generation: 3 }
    assert.ok(MoveClaimRequestSchema.safeParse({ thread: crypto.randomUUID(), sessions: [session], handoff: { any: ["json"] } }).success)
    assert.ok(!MoveClaimRequestSchema.safeParse({ thread: crypto.randomUUID(), sessions: [], handoff: {} }).success, "a move carries a Session")
    assert.ok(!MoveClaimRequestSchema.safeParse({ thread: crypto.randomUUID(), sessions: [{ ...session, generation: 0 }], handoff: {} }).success)
    const move = crypto.randomUUID()
    assert.equal(MoveAnswerSchema.parse({ kind: "claimed", move, at: 1, sessions: [{ ...session, generation: 4 }] }).kind, "claimed")
    assert.equal(MoveAnswerSchema.parse({ kind: "refused", move, at: 1, reason: "the checkout didn't arrive" }).kind, "refused")
  })

  test("a return to the archive says so and who asked, and only an archive is archived", () => {
    const move = crypto.randomUUID()
    const by = crypto.randomUUID()
    const departure = { checkpoint, sessions: [{ harness: "claude", nativeId: "n-1", holdings: { "a.jsonl": 3 } }] }
    assert.deepEqual(ReturnBeginRequestSchema.parse({}), {}, "to its device, as before")
    assert.deepEqual(ReturnBeginRequestSchema.parse({ to: "archive" }), { to: "archive" })
    assert.ok(!ReturnBeginRequestSchema.safeParse({ to: "elsewhere" }).success)
    assert.equal(ReturnStateSchema.parse({ phase: "returning", move, at: 1, to: "archive", by }).to, "archive")
    assert.equal(ReturnStateSchema.parse({ phase: "returning", move, at: 1 }).to, undefined, "a record from before archiving reads as it was")
    assert.equal(ReturnStateSchema.parse({ phase: "archived", move, at: 2, departure, to: "archive", by }).phase, "archived")
    assert.ok(!ReturnStateSchema.safeParse({ phase: "archived", move, at: 2, departure }).success, "an archived record is an archive's")
    assert.ok(ReturnStateSchema.safeParse({ phase: "archived", move, at: 2, to: "archive" }).success, "archived with nothing packed: its machine ran nothing, or couldn't start")
    assert.equal(ReturnStateSchema.parse({ phase: "returned", move, at: 3, departure, to: "archive", by }).phase, "returned", "taken back from the archive, it ends as any return does")
  })
})

describe("an account's list of Threads, one row per Session", () => {
  const session = { session: "0b8f3e1a-7c2d-4f6a-9e5b-1d3c8a7f2e60", thread: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40", threadTitle: "Webhooks", conversation: "c-1", harness: "claude", title: "Retry the webhooks", state: "waiting", waitingOn: "Approve: npm test", folder: "/Users/ana/api", createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:05:00.000Z", generation: 1 }
  const mac = { kind: "device", deviceId: "9c1f4a2e-5b6d-4e8f-a1b2-c3d4e5f60718" }
  const cloud = { kind: "cloud", threadId: "t-0123456789abcdef" }
  const listed = { ...session, runsOn: mac, listedAt: "2026-10-24T20:05:01.000Z" }

  test("a late refresh fills a stream gap without undoing newer changes or withdrawals", () => {
    const reader = new AccountSessions()
    const peer = crypto.randomUUID()
    const missed = { ...listed, session: crypto.randomUUID(), conversation: "missing" }
    const stale = { ...listed, session: crypto.randomUUID(), conversation: "gone" }
    const waiting = { id: crypto.randomUUID(), from: peer, conversation: listed.conversation, session: listed.session, at: listed.listedAt, text: "Old" }
    const archived = { thread: cloud.threadId, archivedAt: listed.listedAt, move: crypto.randomUUID(), sessions: [{ ...listed, runsOn: cloud }] }
    const returned = { ...archived, thread: "t-1123456789abcdef" }
    reader.listed({ seq: 1, sessions: [listed] })
    // Snapshot 3 includes a missed row, and older values for keys changed while it was in flight.
    const snapshot = { seq: 3, sessions: [stale, listed, missed], waiting: [waiting, { ...waiting, session: stale.session }],
      quiet: [{ deviceId: peer, since: listed.listedAt }], archived: [returned] }
    const next = { ...listed, title: "Latest" }
    reader.heard({ seq: 4, event: { type: "sessions-listed", sessions: [next] } })
    reader.heard({ seq: 5, event: { type: "sessions-unlisted", sessions: [stale.session] } })
    reader.heard({ seq: 6, event: { type: "messages-waiting", session: listed.session, messages: [{ ...waiting, text: "New" }] } })
    reader.heard({ seq: 7, event: { type: "messages-waiting", session: stale.session, messages: [] } })
    reader.heard({ seq: 8, event: { type: "device-quiet", deviceId: mac.deviceId, since: listed.listedAt, why: "sleep", continues: true } })
    reader.heard({ seq: 9, event: { type: "device-quiet", deviceId: peer, since: null } })
    reader.heard({ seq: 10, event: { type: "thread-archived", thread: archived } })
    reader.heard({ seq: 11, event: { type: "thread-unarchived", thread: returned.thread } })
    assert.equal(reader.listed(snapshot), true)
    assert.equal(reader.seq, 11)
    assert.deepEqual(reader.sessions(), new Map([[listed.session, next], [missed.session, missed]]))
    assert.deepEqual(reader.allWaiting(), new Map([[listed.session, [{ ...waiting, text: "New" }]]]))
    assert.deepEqual(reader.quiet(), [{ deviceId: mac.deviceId, since: listed.listedAt, why: "sleep", continues: true }])
    assert.deepEqual([...reader.archived().values()], [archived])
    assert.equal(reader.listed(snapshot), false, "a second late read preserves the same changes")
    assert.equal(reader.listed({ seq: 2, sessions: [] }), false, "an older snapshot cannot undo the repair")
    assert.equal(reader.listed({ ...snapshot, seq: 11 }), true, "a snapshot at the stream head can correct every key")
    assert.equal(reader.sessions().get(listed.session).title, listed.title)
    assert.deepEqual(reader.waiting(stale.session), snapshot.waiting.slice(1))
    assert.deepEqual(reader.quiet(), snapshot.quiet)
    assert.deepEqual([...reader.archived().values()], [returned])
    assert.equal(reader.listed({ ...snapshot, seq: 11, archived: [{ ...returned, sessions: [] }] }), true, "the same archive ID with different contents is a change")
  })

  test("early changes survive repeated reads until covered, and end at the account boundary", () => {
    const reader = new AccountSessions()
    const event = { type: "sessions-listed", sessions: [listed] }
    reader.heard({ seq: 9, event })
    reader.heard({ seq: 7, event: { type: "sessions-unlisted", sessions: [listed.session] } })
    assert.equal(reader.listed({ seq: 6, sessions: [] }), true)
    assert.equal(reader.listed({ seq: 8, sessions: [] }), false)
    assert.equal(reader.seq, 9)
    assert.equal(reader.sessions().size, 1)
    assert.equal(reader.heard({ seq: 9, event: { type: "sessions-unlisted", sessions: [listed.session] } }), false)
    reader.clear()
    reader.heard({ seq: 3, event })
    reader.clear()
    assert.equal(reader.listed({ seq: 1, sessions: [] }), false)
    assert.equal(reader.seq, 1)
    assert.equal(reader.sessions().size, 0)
  })

  test("a Session's owner changing its order is news, including gaining or losing the field", () => {
    const ordered = { ...listed, order: 0 }
    assert.equal(sameListed(ordered, { ...ordered, order: 1 }), false)
    assert.equal(sameListed(listed, ordered), false)
    assert.equal(sameListed(ordered, listed), false)
    assert.equal(sameListed(ordered, { ...ordered, listedAt: "2026-10-25T00:00:00.000Z" }), true)
    assert.equal(sameListed(listed, { ...listed }), true, "older owners without order still compare as before")
  })

  test("a row holds what a list shows and says where it runs; a report holds nothing else, and a list read passes over what a newer build adds", () => {
    assert.deepEqual(ListedSessionSchema.parse(listed), listed)
    assert.throws(() => ReportedSessionSchema.parse({ ...session, transcript: "…" }), "a report holds no field it doesn't define")
    assert.deepEqual(ListedSessionSchema.parse({ ...listed, transcript: "…" }), listed, "a list read drops it and lists the rest")
    const terminal = { ...session, nativeId: "0b7e", capture: { path: "/Users/ana/.claude/projects/-Users-ana-api/0b7e.jsonl" } }
    assert.deepEqual(ReportedSessionSchema.parse(terminal), terminal, "a session Mako hasn't opened, with how its owner opens it")
    assert.throws(() => ReportedSessionSchema.parse({ ...terminal, capture: { path: "" } }))
    const proposal = { thread: session.thread, id: "2430d513-430a-437c-b940-0352585bd123", activity: 10, createdAt: 11, reason: "The requested answer was delivered." }
    const offered = ReportedSessionSchema.parse({ ...session, tidy: proposal })
    assert.deepEqual(rowsForLink([offered], 45), [session])
    assert.deepEqual(rowsForLink([offered], 46)[0].tidy, proposal)
    assert.equal(sameListed(listed, { ...listed, tidy: proposal }), false)
    assert.throws(() => ReportedSessionSchema.parse({ ...session, tidy: { ...proposal, reason: "Free text" } }))
    assert.deepEqual(rowsForLink([session, terminal], 5), [session], "a link older than 6 hears neither")
    assert.deepEqual(rowsForLink([session, terminal], 6), [session, terminal])
    const asking = { ...session, waitingFor: "approval" }
    assert.deepEqual(ReportedSessionSchema.parse(asking), asking)
    assert.throws(() => ReportedSessionSchema.parse({ ...session, waitingFor: "a nudge" }), "what a Session waits on is one of three")
    assert.equal(rowsForLink([asking], WAITING_FOR_VERSION)[0].waitingFor, "approval")
    assert.equal(rowsForLink([asking], WAITING_FOR_VERSION - 1)[0].waitingFor, undefined, "a gateway before 10 refuses it, so it goes without")
    assert.equal(rowsForLink([asking], WAITING_FOR_VERSION - 1)[0].waitingOn, "Approve: npm test", "and reads the words it always did")
    const going = { ...session, state: "working", move: { to: "cloud", step: "packing", since: "2026-10-24T20:06:00.000Z" } }
    assert.deepEqual(ReportedSessionSchema.parse(going), going, "a Thread on its way says where to and how far, from its first step")
    assert.throws(() => ReportedSessionSchema.parse({ ...going, move: { ...going.move, to: "phone" } }), "a move goes to a device or the cloud")
    assert.throws(() => ReportedSessionSchema.parse({ ...going, move: { ...going.move, step: "Packing it up" } }), "a step is the owner's word, not a sentence")
    assert.deepEqual(rowsForLink([going], MOVES_VERSION)[0].move, going.move)
    const placed = { ...session, order: 1 }
    assert.deepEqual(ReportedSessionSchema.parse(placed), placed, "a row says its Session's place in its Thread")
    assert.throws(() => ReportedSessionSchema.parse({ ...session, order: -1 }), "a place is never negative")
    assert.equal(rowsForLink([placed], SESSION_ORDER_VERSION)[0].order, 1)
    assert.equal(rowsForLink([placed], SESSION_ORDER_VERSION - 1)[0].order, undefined, "a gateway before 22 refuses it, so it goes without")
    // A peer that agreed 21 (the borrowing link) hears borrow frames and rows without `order`; one at 22 hears both.
    assert.equal(negotiate({ min: 1, max: LINK_VERSION }, { min: 1, max: BORROW_LINK_VERSION }), BORROW_LINK_VERSION, "with a peer at 21, 21 is agreed")
    assert.equal(negotiate({ min: 1, max: LINK_VERSION }, { min: 1, max: SESSION_ORDER_VERSION }), SESSION_ORDER_VERSION, "with a peer at 22, 22")
    const borrowFrame = { type: "borrow", threadId: "t-0123456789abcdef", seq: 1, push: BorrowPushSchema.parse({ push: "ended", lease: "l1", why: "revoked" }) }
    assert.equal(GatewayFrameEnvelopeSchema.parse(borrowFrame).type, "borrow", "a borrow frame, the gateway's to the runtime, reads at 21 and after")
    assert.equal(rowsForLink([placed], BORROW_LINK_VERSION)[0].order, undefined, "at 21 the rows say no order")
    assert.equal(rowsForLink([placed], SESSION_ORDER_VERSION)[0].order, 1, "at 22 they do, and borrow frames read the same")
    assert.deepEqual(rowsForLink([placed], SESSION_ORDER_VERSION - 1)[0].fins, placed.fins, "and the rest as 20 had it")
    assert.equal(rowsForLink([going], MOVES_VERSION - 1)[0].move, undefined, "a gateway before 11 refuses it, so it goes without")
    assert.equal(rowsForLink([going], MOVES_VERSION - 1)[0].waitingFor, undefined)
    assert.equal(rowsForLink([{ ...going, ...asking, move: going.move }], WAITING_FOR_VERSION)[0].waitingFor, "approval", "and at 10 keeps what 10 knows")
    const listedGoing = { ...going, runsOn: mac, listedAt: listed.listedAt }
    assert.equal(sameListed(listedGoing, { ...listedGoing, move: { ...going.move, step: "handing-over" } }), false, "a move's next step is news")
    assert.equal(sameListed(listedGoing, { ...listedGoing, move: { ...going.move, since: "2026-10-24T20:07:00.000Z" } }), true, "its clock alone isn't")
    const railed = { ...session, state: "working", project: { folder: "/Users/ana/api", head: { kind: "rebasing", name: "pricing-table" } }, worktree: { branch: "mako/retry-webhooks" }, lineage: ["devin", "codex"], background: 25 }
    assert.deepEqual(ReportedSessionSchema.parse(railed), railed, "a row says what its owner's rail shows: its project and its checkout, its worktree, its earlier agents, its background work")
    assert.deepEqual(ReportedSessionSchema.parse({ ...railed, project: { folder: "/Users/ana/api", head: { kind: "detached", commit: "4f2a9c1" } } }).project.head, { kind: "detached", commit: "4f2a9c1" })
    assert.throws(() => ReportedSessionSchema.parse({ ...railed, project: { folder: "/Users/ana/api", head: { kind: "merging", name: "main" } } }), "a head is a branch, a rebase or a commit")
    assert.throws(() => ReportedSessionSchema.parse({ ...railed, lineage: [] }), "no earlier agents is no lineage at all")
    assert.throws(() => ReportedSessionSchema.parse({ ...railed, background: 0 }), "no background work is no count at all")
    assert.deepEqual(rowsForLink([railed], RAIL_VERSION), [railed])
    const older = rowsForLink([railed], RAIL_VERSION - 1)[0]
    assert.deepEqual([older.project, older.worktree, older.lineage, older.background], [undefined, undefined, undefined, undefined], "a gateway before 12 refuses them, so they go without")
    assert.equal(older.state, "working", "and the row still reads as at work")
    assert.deepEqual(rowsForLink([{ ...railed, move: going.move }], MOVES_VERSION)[0].move, going.move, "at 11 it keeps what 11 knows")
    const listedRailed = { ...railed, runsOn: mac, listedAt: listed.listedAt }
    assert.equal(sameListed(listedRailed, { ...listedRailed }), true)
    assert.equal(sameListed(listedRailed, { ...listedRailed, project: { folder: "/Users/ana/api", head: { kind: "branch", name: "pricing-table" } } }), false, "a rebase that finished is news")
    assert.equal(sameListed(listedRailed, { ...listedRailed, background: 24 }), false, "so is a background task that settled")
    assert.equal(sameListed(listedRailed, { ...listedRailed, lineage: ["codex"] }), false)
    const prompted = { ...railed, promptedAt: "2026-10-30T18:04:00.000Z" }
    assert.deepEqual(ReportedSessionSchema.parse(prompted), prompted, "a row says when the person last sent its Session a message")
    assert.throws(() => ReportedSessionSchema.parse({ ...prompted, promptedAt: 1793 }), "as a time, like the row's others")
    assert.deepEqual(rowsForLink([prompted], PROMPTED_VERSION), [prompted])
    const beforePrompted = rowsForLink([prompted], PROMPTED_VERSION - 1)[0]
    assert.equal(beforePrompted.promptedAt, undefined, "a gateway before 14 refuses it, so it goes without")
    assert.deepEqual(beforePrompted.project, prompted.project, "and keeps what 12 knows")
    assert.equal(rowsForLink([prompted], RAIL_VERSION - 1)[0].project, undefined)
    const ringed = { ...terminal, state: "idle", openElsewhere: true }
    delete ringed.waitingOn
    assert.deepEqual(ReportedSessionSchema.parse(ringed), ringed, "a terminal's session its own app has open says so")
    assert.throws(() => ReportedSessionSchema.parse({ ...ringed, openElsewhere: false }), "said only when it is")
    assert.equal(rowsForLink([ringed], PROMPTED_VERSION)[0].openElsewhere, true)
    assert.equal(rowsForLink([ringed], PROMPTED_VERSION - 1)[0].openElsewhere, undefined, "a gateway before 14 hears an idle row")
    assert.equal(sameListed({ ...ringed, runsOn: mac, listedAt: listed.listedAt }, { ...ringed, openElsewhere: undefined, runsOn: mac, listedAt: listed.listedAt }), false, "its app closing it is news")
    const listedPrompted = { ...prompted, runsOn: mac, listedAt: listed.listedAt }
    assert.equal(sameListed(listedPrompted, { ...listedPrompted, promptedAt: "2026-10-30T18:09:00.000Z" }), false, "a message the person sent is news: every rail moves its project")
    assert.equal(sameListed(listedGoing, { ...listedGoing, move: undefined }), false, "nor is its end")
    assert.throws(() => ListedSessionSchema.parse({ ...listed, state: "thinking" }), "a state is one of five")
    assert.throws(() => ListedSessionSchema.parse({ ...listed, title: "x".repeat(201) }), "a title is a row's, not a message's")
    assert.throws(() => SessionsReportSchema.parse({ listed: Array.from({ length: 201 }, () => session), gone: [] }), "at most 200 rows a report")
    assert.deepEqual(SessionListingsSchema.parse({ sessions: [listed], seq: 12 }), { sessions: [listed], seq: 12 })
  })

  test("a message waiting for a Session's owner: what a device sends, what the account keeps, said whole on the stream", () => {
    const input = { conversation: "c-1", text: "Run the tests again" }
    assert.deepEqual(WaitingInputSchema.parse(input), input)
    assert.throws(() => WaitingInputSchema.parse({ ...input, attachments: [] }), "text only: a file stays where it was sent from")
    assert.throws(() => WaitingInputSchema.parse({ ...input, text: "" }))
    const kept = { ...input, id: "0f8e2b6a-4c1d-4e7a-9b3c-5d2e1f0a9b8c", session: session.session, from: mac.deviceId, at: "2026-10-25T09:00:00.000Z" }
    assert.deepEqual(WaitingMessageSchema.parse({ ...kept, later: true }), kept, "read leniently")
    assert.equal(sameWaiting(input, { ...input }), true)
    assert.equal(sameWaiting(input, { ...input, text: "Run them once" }), false, "the same ID with other words is another message")
    assert.deepEqual(AccountEventSchema.parse({ type: "messages-waiting", session: session.session, messages: [kept] }).type, "messages-waiting")
    assert.deepEqual(AccountEventSchema.parse({ type: "messages-waiting", session: session.session, messages: [] }).messages, [], "none waiting: each was taken, or taken back")
    assert.deepEqual(SessionListingsSchema.parse({ sessions: [], seq: 3, waiting: [kept] }).waiting, [kept])
  })

  test("the one-owner rule: a higher generation replaces a row, the same one only from the same owner, a lower one never", () => {
    assert.equal(mayReplace(undefined, { generation: 1, runsOn: mac }), true)
    assert.equal(mayReplace(listed, { generation: 1, runsOn: mac }), true, "its owner, again")
    assert.equal(mayReplace(listed, { generation: 1, runsOn: cloud }), false, "another owner at the same generation: refused")
    assert.equal(mayReplace(listed, { generation: 3, runsOn: cloud }), true, "moved: claimed where it went")
    assert.equal(mayReplace({ ...listed, generation: 3, runsOn: cloud }, { generation: 1, runsOn: mac }), false, "the old owner's late word")
  })

  test("two rows are the same when a list would show them alike; when they were heard isn't compared", () => {
    assert.equal(sameListed(listed, { ...listed, listedAt: "2026-10-25T00:00:00.000Z" }), true)
    assert.equal(sameListed(listed, { ...listed, state: "idle", waitingOn: undefined }), false)
    assert.equal(sameListed(listed, { ...listed, runsOn: cloud }), false)
    assert.equal(sameListed(undefined, listed), false)
  })

  test("the account's stream says Sessions listed, each whole, and Sessions unlisted, by ID", () => {
    assert.deepEqual(AccountEventSchema.parse({ type: "sessions-listed", sessions: [listed] }), { type: "sessions-listed", sessions: [listed] })
    assert.deepEqual(AccountEventSchema.parse({ type: "sessions-unlisted", sessions: [session.session] }), { type: "sessions-unlisted", sessions: [session.session] })
    assert.equal(AccountEventSchema.safeParse({ type: "sessions-unlisted", sessions: [] }).success, false, "an event says something")
  })

  test("a quiet device is said once, not on each of its rows: on the list read, then each change on the stream", () => {
    const quiet = { deviceId: mac.deviceId, since: "2026-10-27T08:00:00.000Z" }
    assert.deepEqual(SessionListingsSchema.parse({ sessions: [listed], seq: 4, quiet: [quiet] }).quiet, [quiet])
    assert.equal(SessionListingsSchema.parse({ sessions: [], seq: 4 }).quiet, undefined, "a gateway that says none")
    assert.deepEqual(AccountEventSchema.parse({ type: "device-quiet", ...quiet }), { type: "device-quiet", ...quiet })
    assert.deepEqual(AccountEventSchema.parse({ type: "device-quiet", deviceId: mac.deviceId, since: null }).since, null, "heard from again")
    assert.equal(AccountEventSchema.safeParse({ type: "device-quiet", deviceId: mac.deviceId }).success, false, "quiet since when, or back, always said")
    assert.equal(AccountEventSchema.safeParse({ type: "device-quiet", deviceId: "laptop", since: null }).success, false)
  })

  test("an archived cloud Thread keeps its Sessions as they were listed; the list and the stream say it, and its taking back", () => {
    const archived = { thread: cloud.threadId, move: "5b1e7c3a-9d2f-4a6b-8c1d-2e3f4a5b6c7d", archivedAt: "2026-10-27T10:00:00.000Z", by: mac.deviceId, sessions: [{ ...listed, runsOn: cloud }] }
    assert.deepEqual(ArchivedThreadSchema.parse({ ...archived, later: true }), archived, "read leniently")
    assert.ok(!ArchivedThreadSchema.safeParse({ ...archived, thread: "not a thread id!" }).success)
    assert.deepEqual(SessionListingsSchema.parse({ sessions: [], seq: 4, archived: [archived] }).archived, [archived])
    assert.equal(SessionListingsSchema.parse({ sessions: [], seq: 4 }).archived, undefined, "a gateway from before archiving says none")
    assert.deepEqual(AccountEventSchema.parse({ type: "thread-archived", thread: archived }), { type: "thread-archived", thread: archived })
    assert.deepEqual(AccountEventSchema.parse({ type: "thread-unarchived", thread: cloud.threadId }), { type: "thread-unarchived", thread: cloud.threadId })
  })
})

describe("what tells the person a Session needs them, the same on every surface", () => {
  const at = "2026-10-28T18:00:00.000Z"
  const row = (state, fields = {}) => ({ state, generation: 1, activityAt: at, ...fields })

  test("five kinds; three of them ask the person, and are withdrawn once answered", () => {
    assert.deepEqual(AttentionKindSchema.options, ["needs-you", "question", "approval", "failed", "finished"])
    assert.deepEqual(AttentionKindSchema.options.filter(asks), ["needs-you", "question", "approval"])
  })

  test("a row's change says one fact, by one rule, under one key", () => {
    assert.equal(attentionFact(row("working"), row("waiting", { waitingFor: "approval", waitingOn: "Approve: npm test" }))?.kind, "approval")
    assert.equal(attentionFact(row("working"), row("waiting", { waitingFor: "question", waitingOn: "A question: which branch?" }))?.kind, "question")
    assert.equal(attentionFact(row("working"), row("waiting", { waitingFor: "needs-you" }))?.kind, "needs-you")
    assert.equal(attentionFact(row("working"), row("failed"))?.kind, "failed")
    assert.equal(attentionFact(row("working"), row("idle"))?.kind, "finished")
    assert.equal(attentionFact(row("waiting", { waitingFor: "approval", waitingOn: "Approve: a" }), row("idle"))?.kind, "finished", "an approval refused that ends the turn")
    assert.equal(attentionFact(row("waiting", { waitingFor: "approval", waitingOn: "Approve: a" }), row("waiting", { waitingFor: "approval", waitingOn: "Approve: b" }))?.kind, "approval", "a second approval in one turn is a new fact")
    assert.equal(attentionFact(row("waiting", { waitingFor: "approval", waitingOn: "Approve: a" }), row("waiting", { waitingFor: "approval", waitingOn: "Approve: a", activityAt: "2026-10-28T18:01:00.000Z" })), undefined, "the same ask moving on the clock is no new fact")
    const fin = (under, fields = {}) => row("waiting", { waitingFor: "question", waitingOn: "release: Which branch?", asking: { under }, ...fields })
    assert.equal(attentionFact(row("idle"), fin("idle"))?.kind, "question", "a Fin's ask its Apex's row waits on is the person's")
    assert.equal(attentionFact(fin("idle"), row("idle")), undefined, "answered, the Apex's row is back at rest, and no turn of its finished")
    assert.equal(attentionFact(fin("working"), row("working")), undefined)
    assert.equal(attentionFact(fin("working"), row("idle"))?.kind, "finished", "the Apex's own turn ended under the ask")
    assert.equal(attentionFact(fin("failed"), row("failed")), undefined, "a failure said once")
    assert.equal(attentionFact(fin("idle"), fin("idle", { waitingOn: "docs: Which tone?" }))?.kind, "question", "the next Fin's ask is a new fact")
    assert.equal(attentionFact(row("waiting", { waitingFor: "approval", waitingOn: "Approve: a" }), fin("idle"))?.kind, "question", "its own approval answered, a Fin's ask behind it")
    assert.equal(attentionFact(undefined, row("idle")), undefined, "a Session first heard at rest says nothing")
    assert.equal(attentionFact(row("idle"), row("idle")), undefined)
    assert.equal(attentionFact(row("failed"), row("failed")), undefined)
    assert.equal(attentionFact(row("working"), row("moving")), undefined, "a move isn't the person's to hear")
    const waiting = row("waiting", { waitingFor: "approval", waitingOn: "Approve: npm test" })
    const asked = attentionFact(row("working"), waiting)
    assert.deepEqual(asked, { kind: "approval", key: attentionKey(waiting), generation: 1, waitingOn: "Approve: npm test" })
    assert.equal(factStands(asked, waiting), true)
    assert.equal(factStands(asked, { ...waiting, activityAt: "2026-10-28T18:02:00.000Z" }), true, "still waiting on the same thing")
    assert.equal(factStands(asked, row("working")), false, "answered: the notice goes from every device")
    assert.equal(factStands(asked, row("waiting", { waitingFor: "approval", waitingOn: "Approve: rm" })), false, "a new ask is its own notice")
    assert.equal(factStands(asked, { ...waiting, generation: 2 }), false, "another owner's word")
    assert.equal(factStands(asked, undefined), false, "a Session off the list says nothing")
    const done = attentionFact(row("working"), row("idle"))
    assert.equal(factStands(done, row("idle", { activityAt: "2026-10-28T18:03:00.000Z" })), true)
    assert.equal(factStands(done, row("working")), false, "the person replied: what it said is retired, as on the desktop")
  })

  test("a push says a notice, or takes notices back; anything else is not ours", () => {
    const base = "/app/"
    const notice = { type: "notice", kind: "approval", title: "Webhooks", body: "Approve: npm test", tag: noticeTag("t1"), url: "/app/t/t1", at: 1 }
    assert.deepEqual(readNotice(JSON.stringify(notice), base), notice)
    const { type: _type, ...older } = notice
    assert.deepEqual(readNotice(JSON.stringify(older), base), notice, "a payload from before `type` is a notice")
    assert.deepEqual(readNotice(JSON.stringify({ type: "withdraw", tags: [noticeTag("t1")], at: 2 }), base), { type: "withdraw", tags: ["thread:t1"], at: 2 })
    assert.equal(readNotice(JSON.stringify({ ...notice, url: "https://elsewhere.example/" }), base), undefined, "a tap only opens the app")
    assert.equal(readNotice(JSON.stringify({ ...notice, kind: "nudge" }), base), undefined)
    assert.equal(readNotice("{", base), undefined)
    assert.equal(readNotice(undefined, base), undefined)
  })

  test("an owner from before waitingFor is read from its words, once, here", () => {
    assert.equal(rowWaitingFor({ waitingOn: "Approve: npm test" }), "approval")
    assert.equal(rowWaitingFor({ waitingOn: "A question: which branch?" }), "question")
    assert.equal(rowWaitingFor({ waitingOn: "Input needed" }), "needs-you")
    assert.equal(rowWaitingFor({ waitingOn: "Approve: x", waitingFor: "question" }), "question", "the owner's word wins")
  })

  test("what a request says: a question is a question, even inside an approval; anything else is an approval", () => {
    assert.deepEqual(requestWaiting({ title: "Bash", questions: [{ question: "Which branch?" }] }), { for: "question", line: "A question: Which branch?" })
    assert.deepEqual(requestWaiting({ title: "/bin/zsh -lc 'npm test'" }, () => "npm test"), { for: "approval", line: "Approve: npm test" })
    assert.deepEqual(questionWaiting("Ship it?"), { for: "question", line: "A question: Ship it?" })
    assert.deepEqual(needsYouWaiting(undefined), { for: "needs-you", line: "Waiting for you" })
    assert.equal(requestWaiting({ title: "x".repeat(400) }).line.length, 200, "a line is a line")
  })

  test("one wording: the headline, the line, a summary, and a body for a platform with no subtitle", () => {
    assert.equal(attentionHeadline("approval", "Codex"), "Codex needs your approval")
    assert.equal(attentionHeadline("finished"), "Finished")
    assert.equal(attentionLine("failed"), ATTENTION_WORDS.failed.line)
    assert.equal(attentionLine("finished", "  Done.  "), "Done.")
    assert.deepEqual(attentionSummary([{ kind: "finished", title: "A" }, { kind: "finished", title: "B" }, { kind: "finished", title: "C" }]), { title: "3 Threads finished", body: "A, B, C" })
    assert.deepEqual(attentionSummary(["A", "B", "C", "D", "E"].map((title, index) => ({ kind: index ? "finished" : "question", title }))), { title: "5 Threads need you", body: "A, B, C, D and 1 more" })
    assert.equal(ATTENTION_SUMMARY_FROM, 3)
    assert.equal(foldedBody({ subtitle: "Codex finished", body: "Done." }), "Codex finished\nDone.")
    assert.equal(foldedBody({ body: "Done." }), "Done.")
  })

  test("the person's access choices: one per harness, made or filled, said whole on the stream at a revision", () => {
    const kept = { claude: { mode: "bypassPermissions", access: "full" } }
    assert.deepEqual(applyAccessChoosing(kept, { choices: { codex: { mode: "access:full", access: "full" } } }), { ...kept, codex: { mode: "access:full", access: "full" } })
    assert.deepEqual(applyAccessChoosing(kept, { choices: { claude: { mode: "default" } } }).claude, { mode: "default" }, "a choice replaces the one before")
    assert.deepEqual(applyAccessChoosing(kept, { choices: { claude: { mode: "default" }, grok: { mode: "access:ask" } }, fill: true }), { ...kept, grok: { mode: "access:ask" } }, "filling takes only where none is made")
    assert.ok(sameAccessChoices(kept, { claude: { mode: "bypassPermissions", access: "full" } }))
    assert.ok(!sameAccessChoices(kept, { claude: { mode: "bypassPermissions" } }))
    assert.throws(() => AccessChoosingSchema.parse({ choices: { Claude: { mode: "x" } } }), "a harness is named by its ID")
    assert.throws(() => AccessChoosingSchema.parse({ choices: { claude: { mode: "" } } }))
    assert.throws(() => AccessChoicesAnswerSchema.parse({ choices: Object.fromEntries(Array.from({ length: 33 }, (_, n) => [`h${n}`, { mode: "x" }])), revision: 1 }))
    const event = { type: "access-chosen", choices: kept, revision: 3 }
    assert.deepEqual(AccountEventSchema.parse(event), event)
  })
})

describe("a Session continued in the cloud while its device is off", () => {
  const mac = "9c1f4a2e-5b6d-4e8f-a1b2-c3d4e5f60718"
  const phone = "4d2e6f80-1a3b-4c5d-8e9f-0a1b2c3d4e5f"
  const thread = "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40"
  const row = {
    session: "0b8f3e1a-7c2d-4f6a-9e5b-1d3c8a7f2e60", thread, conversation: "5a0e2c4d-6b8f-4a1c-9d3e-7f5b1a2c4e60", harness: "codex", state: "idle",
    folder: "/Users/ana/api/.worktrees/webhooks", createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:05:00.000Z", generation: 3,
    nativeId: "019a2b3c", worktree: { branch: "webhooks" }, repository: { url: "https://github.com/ana/api", branch: "webhooks" },
    runsOn: { kind: "device", deviceId: mac }, listedAt: "2026-10-24T20:05:01.000Z",
  }
  const quiet = [{ deviceId: mac, since: "2026-10-24T20:06:00.000Z", continues: true }]

  test("a row says its repository from link 16, and the account's continue beside it; an older link and an older reader go without", () => {
    assert.equal(CONTINUE_VERSION, 16)
    const { runsOn: _runsOn, listedAt: _listedAt, ...reported } = row
    assert.deepEqual(ReportedSessionSchema.parse(reported), reported)
    assert.deepEqual(rowsForLink([reported], CONTINUE_VERSION), [reported])
    assert.equal(rowsForLink([reported], CONTINUE_VERSION - 1)[0].repository, undefined, "a gateway before 16 refuses it, so it goes without")
    assert.equal(rowsForLink([reported], CONTINUE_VERSION - 1)[0].nativeId, "019a2b3c", "and keeps what 15 knows")
    assert.throws(() => ReportedSessionSchema.parse({ ...reported, continued: { phase: "making" } }), "no owner reports a continue: the account says it")
    const continued = { ...row, continued: { op: "11111111-2222-4333-8444-555555555555", phase: "arriving", from: mac, by: phone, cloudThread: "t-0123456789abcdef", at: "2026-10-24T20:10:00.000Z" } }
    assert.deepEqual(ListedSessionSchema.parse(continued), continued)
    assert.ok(!sameListed(row, continued), "a continue's step is a change every list shows")
    assert.ok(!sameListed(continued, { ...continued, continued: { ...continued.continued, phase: "continued" } }))
    assert.deepEqual(QuietDeviceSchema.parse(quiet[0]), quiet[0])
    assert.deepEqual(QuietDeviceSchema.parse({ deviceId: mac, since: quiet[0].since }), { deviceId: mac, since: quiet[0].since }, "a gateway before 16 says nothing of it")
  })

  test("a fork says the Session it came from from link 17; an older link goes without and keeps the rest", () => {
    assert.equal(FORKS_VERSION, 17)
    const { runsOn: _runsOn, listedAt: _listedAt, ...reported } = row
    const fork = { ...reported, forkOf: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f" }
    assert.deepEqual(ReportedSessionSchema.parse(fork), fork)
    assert.deepEqual(rowsForLink([fork], FORKS_VERSION), [fork])
    const older = rowsForLink([fork], FORKS_VERSION - 1)[0]
    assert.equal(older.forkOf, undefined, "a gateway before 17 refuses it")
    assert.deepEqual(older.repository, reported.repository, "and keeps what 16 knows")
    assert.throws(() => ReportedSessionSchema.parse({ ...reported, forkOf: "not-a-session" }))
    assert.ok(!sameListed({ ...row, forkOf: fork.forkOf }, row), "a row that becomes known as a fork is a change every list shows")
  })

  test("an Apex's row waits on its Fin's ask from link 18; an older link hears where the Apex stands under it", () => {
    assert.equal(ASKING_VERSION, 18)
    const { runsOn: _runsOn, listedAt: _listedAt, ...reported } = row
    const asking = {
      ...reported, state: "waiting", waitingFor: "question", waitingOn: "release: Which branch?",
      asking: { fin: "2b3c4d5e-6f70-4182-9a3b-4c5d6e7f8091", name: "release", ask: "report:2b3c4d5e:q", options: ["main", "release-6"], recommended: 1, under: "idle" },
    }
    assert.deepEqual(ReportedSessionSchema.parse(asking), asking)
    assert.deepEqual(rowsForLink([asking], ASKING_VERSION), [asking])
    const older = rowsForLink([asking], ASKING_VERSION - 1)[0]
    assert.deepEqual([older.state, older.waitingOn, older.waitingFor, older.asking], ["idle", undefined, undefined, undefined], "a gateway before 18 refuses it, and hears the row as it stands under the ask")
    assert.deepEqual(older.forkOf, reported.forkOf, "and keeps what 17 knows")
    assert.equal(rowsForLink([{ ...asking, asking: { ...asking.asking, under: "working" } }], CONTINUE_VERSION)[0].state, "working")
    assert.throws(() => ReportedSessionSchema.parse({ ...asking, asking: { ...asking.asking, options: Array.from({ length: 7 }, (_, index) => `option ${index}`) } }), "a row carries six options at most")
    assert.throws(() => ReportedSessionSchema.parse({ ...asking, asking: { ...asking.asking, under: "waiting" } }), "under an ask, the Apex works, rests or failed")
    assert.ok(!sameListed({ ...row, ...asking }, { ...row, ...asking, asking: { ...asking.asking, ask: "report:2b3c4d5e:r" } }), "a new ask is news")
    assert.ok(sameListed({ ...row, ...asking }, { ...row, ...asking, asking: { ...asking.asking } }))
  })

  test("an Apex's row says its Fins from link 19, names and states only; an older link goes without; a reader passes over Fins it can't read, never the row", () => {
    assert.equal(FINS_VERSION, 19)
    assert.equal(FIN_STATES_VERSION, 20)
    assert.ok(LINK_VERSION >= FIN_STATES_VERSION)
    assert.equal(BORROW_LINK_VERSION, 21)
    assert.equal(SESSION_ORDER_VERSION, 22)
    assert.ok(LINK_VERSION >= SESSION_ORDER_VERSION)
    const { runsOn: _runsOn, listedAt: _listedAt, ...reported } = row
    const fin = (name, state) => ({ thread: "2b3c4d5e-6f70-4182-9a3b-4c5d6e7f8091", name, harness: "cursor", state, startedAt: "2026-11-04T21:46:08.000Z" })
    const apex = { ...reported, fins: [fin("li-openoutreach", { kind: "queued", reason: "place-full", ahead: 2 }), fin("li-protocol", { kind: "working", step: "Reading README.md" }), fin("li-flage", { kind: "ended", outcome: "done" })] }
    assert.deepEqual(ReportedSessionSchema.parse(apex), apex)
    assert.deepEqual(rowsForLink([apex], FINS_VERSION), [apex])
    const older = rowsForLink([apex], FINS_VERSION - 1)[0]
    assert.equal(older.fins, undefined, "a gateway before 19 refuses it")
    assert.deepEqual(older.forkOf, reported.forkOf, "and keeps what 18 knows")
    assert.equal(rowsForLink([apex], ASKING_VERSION - 1)[0].fins, undefined)
    assert.throws(() => ReportedSessionSchema.parse({ ...apex, fins: [] }), "a row with no Fins says none")
    assert.throws(() => ReportedSessionSchema.parse({ ...apex, fins: Array.from({ length: LISTED_FINS + 1 }, (_, index) => fin(`f${index}`, { kind: "idle" })) }), "at most a tree's started budget")
    assert.throws(() => ReportedSessionSchema.parse({ ...apex, fins: [{ ...apex.fins[0], brief: "the whole brief" }] }), "names and states only")
    assert.throws(() => ReportedSessionSchema.parse({ ...apex, fins: [fin("x", { kind: "blocked", question: "Which?", on: "person", ask: { id: "a" } })] }), "a blocked Fin's ask is the row's asking, not its Fin's")
    const ordered = { ...apex, fins: [fin("after", { kind: "queued", reason: "tree-running", ahead: 0, after: ["li-protocol"] }), fin("held", { kind: "queued", reason: "tree-running", ahead: 0, after: ["li-flage"], held: "li-flage" }), fin("merge", { kind: "ended", outcome: "done", decision: { question: "Merge #371?", on: "person" } })] }
    assert.deepEqual(ReportedSessionSchema.parse(ordered), ordered, "what a queued Fin starts after, the one that held it, and the decision a done one leaves")
    assert.throws(() => ReportedSessionSchema.parse({ ...apex, fins: [fin("merge", { kind: "ended", outcome: "done", decision: { question: "Merge?", on: "person", ask: { id: "a" } } })] }), "a done Fin's decision comes without its ask, which the row's asking says")
    assert.throws(() => ReportedSessionSchema.parse({ ...apex, fins: [fin("x", { kind: "ended", outcome: "done", decision: { question: "Merge?", on: "approval" } })] }), "a decision is its Apex's or the person's")
    const whole = { ...apex, fins: [fin("refused", { kind: "queued", reason: "place-full", ahead: 0, refused: "It didn't start: no room" }), fin("waits", { kind: "queued", reason: "tree-running", ahead: 0, apexStopped: true }), fin("answered", { kind: "working", answered: { by: "person", answer: "Merge" } }), fin("idle", { kind: "idle", waitingOn: [{ kind: "pull-request", ref: "#386", until: "checks" }, { kind: "person", what: "merge" }, { kind: "other", text: "the deploy" }], since: 1 }), fin("cut", { kind: "ended", outcome: "stopped", unfinished: true })] }
    assert.deepEqual(ReportedSessionSchema.parse(whole), whole, "all that the selectors read of a Fin's state")
    assert.throws(() => ReportedSessionSchema.parse({ ...apex, fins: [fin("x", { kind: "ended", outcome: "done", waitingOn: [{ kind: "person", what: "merge" }] })] }), "what an ended Fin waits on stays with its owner")
    assert.deepEqual(rowsForLink([whole], FIN_STATES_VERSION), [whole], "from 20 a row's Fins are whole")
    // What a gateway on 19 takes of a Fin's state, each kind strict: a row with any other field is refused.
    const known19 = { queued: ["kind", "reason", "ahead", "after", "held"], starting: ["kind", "step"], working: ["kind", "step", "phase"], idle: ["kind"], blocked: ["kind", "question", "on"], ended: ["kind", "outcome", "reason", "decision"] }
    const at19 = rowsForLink([{ ...whole, fins: [...whole.fins, ...ordered.fins] }], FINS_VERSION)[0]
    for (const each of at19.fins) assert.deepEqual(Object.keys(each.state).filter((key) => !known19[each.state.kind].includes(key)), [], `${each.name}: a gateway on 19 refuses a field it doesn't know`)
    assert.deepEqual(at19.fins.map((each) => each.state), [{ kind: "queued", reason: "place-full", ahead: 0 }, { kind: "queued", reason: "tree-running", ahead: 0 }, { kind: "working" }, { kind: "idle" }, { kind: "ended", outcome: "stopped" }, ...ordered.fins.map((each) => each.state)], "and it keeps all 19 knows")
    assert.equal(whole.fins[4].state.unfinished, true, "the row itself is left whole")
    assert.deepEqual(ReportedSessionSchema.parse(at19), at19)
    const listed = { ...row, fins: apex.fins }
    assert.deepEqual(ListedSessionSchema.parse(listed).fins, apex.fins)
    const newer = ListedSessionSchema.parse({ ...row, fins: [fin("x", { kind: "hibernating" })] })
    assert.equal(newer.fins, undefined, "Fins said in a way this build can't read are passed over")
    assert.equal(newer.session, row.session, "and the row is read all the same")
    assert.ok(!sameListed(listed, { ...listed, fins: [apex.fins[1], apex.fins[0], apex.fins[2]] }), "a Fin moving in the order is news")
    assert.ok(!sameListed(listed, { ...listed, fins: [{ ...apex.fins[0], state: { kind: "queued", reason: "place-full", ahead: 1 } }, ...apex.fins.slice(1)] }), "so is a Fin moving up the line")
    assert.ok(sameListed(listed, { ...listed, fins: apex.fins.map((each) => ({ ...each })) }))
  })

  test("the offer: only a quiet device's Thread, every row of it ready, in its own pushed worktree, from a Mako that takes it back", () => {
    assert.equal(continueRefusal(row, [row], quiet), undefined)
    assert.equal(continueRefusal({ ...row, state: "failed" }, [{ ...row, state: "failed" }], quiet), undefined, "a failed turn continues too")
    assert.equal(continueRefusal(row, [row], []), "reachable")
    assert.equal(continueRefusal({ ...row, state: "working" }, [{ ...row, state: "working" }], quiet), "working")
    const tab = { ...row, session: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918", state: "waiting" }
    assert.equal(continueRefusal(row, [row, tab], quiet), "waiting", "every row of its Thread is weighed")
    assert.equal(continueRefusal(row, [row, { ...tab, state: "idle", runsOn: { kind: "cloud", threadId: "t-1" } }], quiet), "moving")
    assert.equal(continueRefusal({ ...row, worktree: undefined }, [{ ...row, worktree: undefined }], quiet), "no-worktree")
    assert.equal(continueRefusal({ ...row, repository: { url: row.repository.url } }, [{ ...row, repository: { url: row.repository.url } }], quiet), "no-repository", "a branch the origin hasn't got can't be cloned")
    assert.equal(continueRefusal({ ...row, capture: { path: "/x.jsonl" } }, [{ ...row, capture: { path: "/x.jsonl" } }], quiet), "not-mako")
    assert.equal(continueRefusal(row, [row], [{ deviceId: mac, since: quiet[0].since }]), "older-device")
    const going = { ...row, continued: { op: "11111111-2222-4333-8444-555555555555", phase: "making", from: mac, by: phone, cloudThread: "t-1", at: "2026-10-24T20:10:00.000Z" } }
    assert.equal(continueRefusal(going, [going], quiet), "continuing")
    assert.equal(continueRefusal({ ...going, continued: { ...going.continued, phase: "failed" } }, [{ ...going, continued: { ...going.continued, phase: "failed" } }], quiet), undefined, "a failed one may be pressed again")
    assert.equal(continueRefusal({ ...row, runsOn: { kind: "cloud", threadId: "t-1" } }, [], quiet), "cloud")
    assert.match(continueRefusalText("working", "Ana's MacBook"), /Ana's MacBook says the turn ended/)
    assert.equal(ContinueOfferSchema.parse({ offer: false, why: "working", detail: "x" }).why, "working")
  })

  test("a cloud checkpoint lifts working, no-worktree and no-repository, and nothing else", () => {
    const kept = { at: "2026-10-24T20:09:20.000Z", heardAt: "2026-10-24T20:09:21.000Z" }
    const at = (changes) => { const each = { ...row, ...changes, checkpoint: kept }; return continueRefusal(each, [each], quiet) }
    assert.equal(at({ state: "working" }), undefined, "a Thread at work goes on from it, its turn continued as uncertain")
    assert.equal(at({ worktree: undefined }), undefined, "one in the project folder goes on on its own branch")
    assert.equal(at({ repository: { url: row.repository.url } }), undefined, "one whose branch the origin lacks goes on over its default, the commits in the bundle")
    assert.equal(at({ repository: undefined }), "no-repository", "with no remote at all there's nothing to clone")
    assert.equal(at({ state: "waiting" }), "waiting", "a question only its device can answer still keeps it")
    assert.equal(at({ capture: { path: "/x.jsonl" } }), "not-mako")
    const tab = { ...row, session: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918", state: "working" }
    assert.equal(continueRefusal({ ...row, checkpoint: kept }, [{ ...row, checkpoint: kept }, tab], quiet), undefined, "any row of its Thread saying the account keeps one is enough")
    assert.equal(ListedSessionSchema.parse({ ...row, checkpoint: { at: "soon" } }).checkpoint, undefined, "a mark this build can't read is passed over, never the row")
    const offered = ContinueOfferSchema.parse({ offer: true, thread: row.thread, from: mac, since: quiet[0].since, folder: "/w", repository: row.repository, sessions: [{ session: row.session, harness: "codex", freshness: { behind: false } }], checkpoint: { ...kept, changed: 3, unpushed: 2, left: 1, leftWhy: ["too-large"], running: true } })
    assert.equal(offered.offer && offered.checkpoint?.unpushed, 2)
  })

  test("a checkpoint never carries a file named like a secret", () => {
    for (const path of [".env", "app/.env.local", "certs/server.pem", "id_ed25519", "deploy.key", ".npmrc", "credentials.json", "service-account-prod.json"]) assert.equal(namedLikeSecret(path), true, path)
    for (const path of [".env.example", "id_ed25519.pub", "src/key.ts", "keys.json", "README.md", "env.ts"]) assert.equal(namedLikeSecret(path), false, path)
    assert.deepEqual(checkpointBundles({ checkpoint: { sha256: "a".repeat(64) }, others: [{ checkpoint: { sha256: "b".repeat(64) } }] }), ["a".repeat(64), "b".repeat(64)])
  })

  test("a Thread in a tree of agents moves only when that wouldn't cut the tree: an Apex stays with its Fins that haven't ended, a Fin with its Apex", () => {
    const fin = (name, state) => ({ thread: `0a0a0a0a-0000-4000-8000-${name.padEnd(12, "0").slice(0, 12).replace(/[^0-9a-f]/g, "a")}`, name, harness: "claude", state, startedAt: "2026-10-24T20:00:00.000Z" })
    // The rule itself, for whoever weighs a move: the device that holds the tree, and the account for a quiet one.
    assert.equal(treeCut({}), undefined, "a Thread in no tree moves")
    assert.equal(treeCut({ fins: [{ state: { kind: "ended" } }, { state: { kind: "ended" } }] }), undefined, "an Apex whose Fins all ended moves")
    assert.deepEqual(treeCut({ fins: [{ state: { kind: "idle" } }, { state: { kind: "queued" } }, { state: { kind: "starting" } }, { state: { kind: "working" } }, { state: { kind: "blocked" } }, { state: { kind: "ended" } }] }), { kind: "open-fins", open: 5 }, "a Fin holds it until it has ended, idle or at work")
    assert.deepEqual(treeCut({ apex: { title: "Ship the importer" }, fins: [{ state: { kind: "working" } }] }), { kind: "fin", apex: "Ship the importer" }, "a Fin that leads Fins of its own is a Fin first")
    assert.deepEqual(treeCut({ apex: { away: true } }), { kind: "fin", away: true })
    // Moving with its tree (link 36): Fins that report through the account go with their Apex; one here still keeps it.
    const away = [{ state: { kind: "working" }, reports: "account" }, { state: { kind: "idle" }, reports: "account" }]
    assert.deepEqual(treeCut({ fins: away }), { kind: "open-fins", open: 2 }, "a move that can't carry its tree is kept by every open Fin")
    assert.equal(treeCut({ fins: away }, true), undefined, "one that can carries the Fins that report through the account")
    assert.deepEqual(treeCut({ fins: [...away, { state: { kind: "working" } }] }, true), { kind: "open-fins", open: 1, elsewhere: 2 }, "a Fin on this device still keeps it, and the cut says how many would go")
    assert.equal(treeCutWords({ kind: "open-fins", open: 1, elsewhere: 2 }), "This Thread leads a Fin that hasn't ended, and its reports reach it only on this Mac. It can move once that Fin finishes or is stopped. Its 2 Fins elsewhere would go with it.")
    assert.deepEqual(MoveCarrySchema.parse({ version: 1, folder: "/work/app", repositories: [{ path: "/work/app", checkpoint: { version: 1, sha256: "a".repeat(64), bytes: 1, head: "b".repeat(40), index: "c".repeat(40), work: "d".repeat(40) } }], outside: [], history: false, tree: true }).tree, true, "a carry says it has its tree")
    assert.equal(MoveCarrySchema.safeParse({ version: 1, folder: "/work/app", repositories: [{ path: "/work/app", checkpoint: { version: 1, sha256: "a".repeat(64), bytes: 1, head: "b".repeat(40), index: "c".repeat(40), work: "d".repeat(40) } }], outside: [], history: false }).data?.tree, undefined, "and a carry from before says nothing of one")
    assert.equal(MoveTreeSchema.safeParse({ fins: Array.from({ length: 873 }, () => ({})) }).success, false, "a tree carries at most as many Fins as one has open")
    assert.equal(treeCutWords({ kind: "open-fins", open: 2 }), "This Thread leads 2 Fins that haven't ended, and their reports reach it only on this Mac. It can move once they finish or are stopped.")
    assert.equal(treeCutWords({ kind: "open-fins", open: 1 }), "This Thread leads a Fin that hasn't ended, and its reports reach it only on this Mac. It can move once that Fin finishes or is stopped.")
    assert.equal(treeCutWords({ kind: "fin", apex: "Ship the importer" }), 'This Thread is one of "Ship the importer"\'s Fins. It reports to the Thread that started it on this Mac, so it stays where that Thread is.')
    assert.equal(treeCutWords({ kind: "fin" }), "This Thread is a Fin. It reports to the Thread that started it on this Mac, so it stays where that Thread is.")
    assert.equal(treeCutWords({ kind: "fin", away: true }), "This Thread is a Fin of a Thread on another device. Its reports reach that Thread from this Mac, so it stays here.")
    // Said of a Mac from another device, by its name.
    assert.equal(treeCutWords({ kind: "open-fins", open: 2 }, "Ana's MacBook"), "This Thread leads 2 Fins that haven't ended, and their reports reach it only on Ana's MacBook. It can move once they finish or are stopped.")
    assert.equal(treeCutWords({ kind: "fin", apex: "Ship the importer" }, "Ana's MacBook"), 'This Thread is one of "Ship the importer"\'s Fins. It reports to the Thread that started it on Ana\'s MacBook, so it stays where that Thread is.')
    assert.equal(treeCutWords({ kind: "fin", away: true }, "Ana's MacBook"), "This Thread is a Fin of a Thread on another device. Its reports reach that Thread from Ana's MacBook, so it stays there.")

    // Continue in the cloud, by the account's list alone: an Apex's row says its Fins, and names its Fins' Threads.
    const idle = fin("idle", { kind: "idle" })
    const done = fin("done", { kind: "ended", outcome: "done" })
    const stopped = fin("stopped", { kind: "ended", outcome: "stopped" })
    const apex = { ...row, threadTitle: "Ship the importer", fins: [idle, done] }
    assert.equal(continueRefusal(apex, [apex], quiet), "open-fins", "an idle Apex with a Fin that hasn't ended doesn't continue away from it")
    assert.deepEqual(continueTreeCut(apex, [apex]), { kind: "open-fins", open: 1 })
    const tab = { ...row, session: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918" }
    assert.equal(continueRefusal(tab, [tab, apex], quiet), "open-fins", "whichever of its Sessions is asked about")
    const ended = { ...row, fins: [done, stopped] }
    assert.equal(continueRefusal(ended, [ended], quiet), undefined, "an Apex whose Fins all ended may continue")
    assert.equal(continueRefusal(apex, [apex], []), "reachable", "a device that's on is said first: it runs there")
    assert.equal(continueRefusal({ ...apex, state: "working" }, [{ ...apex, state: "working" }], quiet), "open-fins", "the tree is said before a turn that will end")
    const finRow = { ...row, session: "6d5c4b3a-2918-4070-8f6e-5d4c3b2a1908", thread: idle.thread, conversation: "9c8b7a69-5847-4362-9150-4f3e2d1c0b9a" }
    assert.equal(continueRefusal(finRow, [finRow, apex], quiet), "fin", "a Fin doesn't continue apart from its Apex")
    assert.deepEqual(continueTreeCut(finRow, [finRow, apex]), { kind: "fin", apex: "Ship the importer" })
    const doneRow = { ...finRow, thread: done.thread }
    assert.equal(continueRefusal(doneRow, [doneRow, apex], quiet), "fin", "nor one that ended: its next message opens it again under its Apex")
    const elsewhere = { ...apex, runsOn: { kind: "device", deviceId: phone } }
    assert.equal(continueRefusal(finRow, [finRow, elsewhere], quiet), "fin", "a Fin placed apart from its Apex has a row of its own, and its Apex's row on another device names it")
    assert.equal(continueRefusal(finRow, [finRow], quiet), undefined, "a row no Apex's row names stands on its own")
    assert.equal(continueRefusalText("open-fins", "Ana's MacBook", { kind: "open-fins", open: 1 }), "It leads a Fin that hasn't ended, and its reports reach it only on Ana's MacBook. It can continue in the cloud once that Fin finishes or is stopped.")
    assert.equal(continueRefusalText("open-fins", "Ana's MacBook", { kind: "open-fins", open: 3 }), "It leads 3 Fins that haven't ended, and their reports reach it only on Ana's MacBook. It can continue in the cloud once they finish or are stopped.")
    assert.equal(continueRefusalText("open-fins", "Ana's MacBook"), "It leads Fins that haven't ended, and their reports reach it only on Ana's MacBook. It can continue in the cloud once they finish or are stopped.", "said without the count by a caller that has only the reason")
    assert.equal(continueRefusalText("fin", "Ana's MacBook", { kind: "fin", apex: "Ship the importer" }), 'It\'s one of "Ship the importer"\'s Fins, and its reports reach the Thread that started it from Ana\'s MacBook, so it continues only there.')
    assert.equal(continueRefusalText("fin", "Ana's MacBook"), "It's a Fin of another Thread, and its reports reach the Thread that started it from Ana's MacBook, so it continues only there.")
    // On the wire only in the account's offer: this build reads both reasons there.
    assert.equal(ContinueOfferSchema.parse({ offer: false, why: "open-fins", detail: "x" }).why, "open-fins")
    assert.equal(ContinueOfferSchema.parse({ offer: false, why: "fin", detail: "x" }).why, "fin")
  })

  test("the hand-over is the device's own move, composed by the account: one Thread, IDs of the op, the arrival first", async () => {
    const op = "11111111-2222-4333-8444-555555555555"
    const cloudThread = await continueCloudThread(op)
    assert.match(cloudThread, /^t-[0-9a-f]{16}$/)
    assert.equal(cloudThread, await continueCloudThread(op), "a press repeated makes the one Thread")
    assert.match(await continueUuid("x"), /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    const state = ContinueStateSchema.parse({
      op, thread, from: mac, by: phone, cloudThread, folder: row.folder, repository: row.repository, phase: "making", waiting: [],
      sessions: [{ session: row.session, conversation: row.conversation, harness: "codex", nativeId: "019a2b3c", generation: 3, folder: row.folder, holdings: { rollout: 41 } }],
      at: "2026-10-24T20:10:00.000Z", changedAt: "2026-10-24T20:10:00.000Z",
    })
    assert.equal(state.applied, undefined, "made, nothing applied yet")
    const applied = ["a".repeat(64), "b".repeat(64)]
    assert.deepEqual(ContinueStateSchema.parse({ ...state, phase: "continued", applied }).applied, applied, "continued: the checkpoints its arrival applied, by SHA-256")
    assert.throws(() => ContinueStateSchema.parse({ ...state, applied: ["not-a-sha"] }), "only SHA-256s")
    assert.throws(() => ContinueStateSchema.parse({ ...state, applied: Array.from({ length: CONTINUE_APPLIED_MAX + 1 }, () => "c".repeat(64)) }), "at most a project's repositories")
    const waiting = [{ id: "22222222-3333-4444-8555-666666666666", conversation: row.conversation, text: "and the retries" }]
    const actor = { kind: "client", client: "phone", deviceId: phone }
    const request = await continueHandOver(state, { account: "33333333-4444-4555-8666-777777777777", actor, waiting, releasedAt: 1_000 })
    assert.deepEqual(request.claim.sessions, [{ id: row.session, generation: 4 }], "released at one more; the machine claims at one more again")
    assert.equal(request.claim.handoff.target.runtime, await cloudRuntimeOf(cloudThread))
    const operations = request.operations.map((text) => decodeOperation(text))
    assert.deepEqual(operations.map((each) => each.op), ["host.move-arrive", "host.live-start", "host.live-prompt"])
    assert.ok(operations.every((each) => each.target.threadId === cloudThread && each.actor.deviceId === phone && each.repeatable))
    const arrival = operations[0].input.decode().args[0].value
    assert.equal(arrival.checkpoint, undefined, "it continues from the machine's clone of the branch")
    assert.deepEqual(arrival.sessions[0], { harness: "codex", nativeId: "019a2b3c", holdings: { rollout: 41 }, open: { conversationId: row.conversation } })
    assert.deepEqual(operations[2].input.decode().args.map((arg) => arg.kind), ["value", "value", "value", "value", "absent"])
    const again = await continueHandOver(state, { account: "33333333-4444-4555-8666-777777777777", actor, waiting, releasedAt: 1_000 })
    assert.deepEqual(again.operations.map((text) => decodeOperation(text).id), operations.map((each) => each.id), "the same IDs each time")
  })
})

test("copy watches bind a Session and disclose only the newer version", async () => {
  const { copyBinding, copyPlacementText } = await import("../dist/records.js")
  const watch = crypto.randomUUID()
  const binding = { session: crypto.randomUUID(), tag: "c".repeat(64) }
  const row = { session: binding.session, thread: crypto.randomUUID(), generation: 1, harness: "h", nativeId: "n", conversation: "c" }
  const identity = copyPlacementText("a", "d", row)
  for (const key of Object.keys(row)) assert.notEqual(identity, copyPlacementText("a", "d", { ...row, [key]: 2 }))
  assert.notEqual(identity, copyPlacementText("b", "d", row))
  assert.notEqual(identity, copyPlacementText("a", "e", row))
  assert.deepEqual(copyBinding(JSON.stringify({ path: "file", display: binding })), binding)
  for (const detail of [null, "{", '{"path":"file"}']) assert.equal(copyBinding(detail), undefined)
  for (const frame of [{ type: "copy-watch", watch, binding, after: 0 }, { type: "copy-unwatch", watch }])
    assert.deepEqual(decodeClientFrame(encodeClientFrame(frame)), frame)
  const change = { type: "copy-changed", watch, through: 2 }
  for (const frame of [change, { type: "copy-ready", version: 1 }])
    assert.deepEqual(decodeGatewayClientFrame(encodeGatewayClientFrame(frame)), frame)
  assert.throws(() => decodeGatewayClientFrame(encodeGatewayClientFrame({ ...change, binding })))
  assert.throws(() => decodeClientFrame(encodeClientFrame({ type: "copy-watch", watch, after: 1 })))
})
