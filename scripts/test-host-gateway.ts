import assert from "node:assert/strict"
import { GATEWAY_ALLOWED } from "@mako/host/contracts/gateway-allowed"
import { GATEWAY_REFUSED } from "@mako/host/contracts/host-operations"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { JsonSchema, OperationEnvelopeSchema, OperationNameSchema, decodeReply, encodeReply, type Actor, type ClientSession, type Json, type ServedRuntime } from "@mako/protocol"
import { createFakeGateway, type GatewayLogLine } from "@mako/protocol/fake-gateway"
import { hostCallSchema, hostChannels } from "@mako/host/contracts/host-call-inputs"
import { hostCallReplay, receiptOnlyOnLoss } from "@mako/host/contracts/host-call-policy"
import { CLIENT_CALLS, gatewayCalls, HOST_SCREEN_CALLS, isClientCall, isHostScreenCall, socketCalls } from "@mako/host/contracts/client-calls"
import { AdmissionRefusedError, CloudRecoveryError, HOST_CALL_UNCONFIRMED_MESSAGE, HOST_RECONNECTING_MESSAGE, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { FixtureDeskRefusedError } from "@mako/host/contracts/fixture-desk-policy"
import { fromHostOperation, hostCallInput, hostFailure, hostOperationName, hostOperations, hostReplyValue, hostSuccess, toHostOperation, toRuntimeFailure, type HostChannel } from "@mako/host/contracts/host-operations"
import { runtimeFailure, runtimeFailureError, type RuntimeFailure } from "@mako/host/contracts/runtime"
import { decodeRuntimeValue, type EncodedValue } from "@mako/host/contracts/runtime-value"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import { gatewayHostCalls } from "@mako/host/transport/gateway-client"
import { OperationLog } from "@mako/host/transport/operation-log"
import { HostMethods } from "@mako/host/transport/methods"
import { placeLink } from "@mako/host/conversations/place-link"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { gatewayClientId, hostOperationHandler, serveHostThroughGateway } from "@mako/host/transport/gateway"
import { hostCorrelation, withHostClient } from "@mako/host/base/host-client"
import { followHostLog, hostLog, installHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { invokeRuntime, invokeRuntimeEncoded } from "@mako/host/transport/connection"
import { invokeWithRecovery, type RecoveryLink } from "@mako/host/contracts/host-call-recovery"
import { onWindows } from "@mako/host/base/platform"
import { drawHostPipe, publishedHostPipe, publishHostPipe, retractHostPipe, runtimeIdentity, windowsRuntimeDirectory } from "@mako/host/transport/pipe"
import { startWebHost, type HostInvoke } from "@mako/host/transport/server"

/** Strings tried in order for a string slot, until the slot's schema takes one. */
const STRING_SAMPLES = ["text", "/text", "/tmp/text", "0".repeat(64), "3f6c2a1e-8b4d-4c7a-9e21-5d0b7f9a6c13"]
/** Numbers tried in order for a number slot. */
const NUMBER_SAMPLES = [7, 1, 0]

const channels = gatewayCalls(hostChannels)
/** What the host answers on its own socket: the gateway's calls and those acting on the host's screen. */
const answered = socketCalls(hostChannels)

// 1. Every host call is an operation, and nothing else is: a client call is answered by the client, and a remote client never acts on the host's screen.
{
  assert.equal(hostOperations.size, channels.length)
  for (const call of CLIENT_CALLS) assert.equal(hostOperations.has(hostOperationName(call)), false, `${call} is the client's, not an operation`)
  for (const call of HOST_SCREEN_CALLS) assert.equal(hostOperations.has(hostOperationName(call)), false, `${call} acts on the host's screen, so the gateway doesn't carry it`)
  for (const channel of channels) {
    const name = hostOperationName(channel)
    assert.ok(OperationNameSchema.safeParse(name).success, `${name} is a valid operation name`)
    assert.deepEqual(hostOperations.get(name), { channel, replay: hostCallReplay(channel) })
    const operation = toHostOperation(channel, hostCallInput([], false), { id: randomUUID(), target: { kind: "runtime", runtimeId: "laptop" }, actor: actor("policy"), correlationId: "c-1", attempt: 1 })
    assert.equal(operation.repeatable, hostCallReplay(channel) === "never" ? undefined : true, `${channel} is repeatable exactly when its repeat reaches the same end`)
    const { input: _input, ...envelope } = operation
    assert.ok(OperationEnvelopeSchema.safeParse(envelope).success, `${channel}'s envelope is one the protocol takes`)
  }
  const never = channels.filter((channel) => hostCallReplay(channel) === "never")
  assert.ok(never.includes("mako:git-commit") && never.includes("mako:git-push"), "a commit and a push wait for the disk")
  const stray = toHostOperation("mako:not-a-call", hostCallInput([], false), { id: randomUUID(), target: { kind: "runtime", runtimeId: "laptop" }, actor: actor("stray"), correlationId: "c-1", attempt: 1 })
  const refused = fromHostOperation(stray)
  assert.equal(refused.kind === "refused" && refused.problem.type, "urn:mako:problem:not-found")
  console.log(`Host operations: all ${channels.length} host calls are operations, named host.<call>, with the host's replay class; ${channels.length - never.length} say they're repeatable, ${never.length} wait for the disk`)
}

// 2. A host's answer survives the trip through a protocol reply, across the wire, exactly: a value byte for byte.
{
  const crossed = (reply: ReturnType<typeof hostSuccess>) => decodeReply(encodeReply(reply))
  const values: EncodedValue[] = [undefined, "null", '{"nested":[1,"two",false,null]}', '{ "spaced" : 1.50,\n "e": "\\u00e9" }']
  for (const value of values) assert.equal(hostReplyValue(crossed(hostSuccess(randomUUID(), value))), value, String(value))
  const failures: RuntimeFailure[] = [
    { ok: false, error: "nothing to commit" },
    { ok: false, error: "" },
    { ok: false, error: "x".repeat(15_999) },
    runtimeFailure(new AdmissionRefusedError("Declined before admission")),
    runtimeFailure(new RuntimeDisconnectedError(true)),
    runtimeFailure(new RuntimeDisconnectedError(false)),
    runtimeFailure(new RuntimeDisconnectedError(true, "conversation-1")),
    runtimeFailure(new RuntimeDisconnectedError(false, "conversation-1")),
    runtimeFailure(new FixtureDeskRefusedError("A fixture desk only reads")),
  ]
  for (const failure of failures) {
    const carried = crossed(hostFailure(randomUUID(), "c-1", failure))
    assert.ok(!carried.ok)
    assert.deepEqual(JSON.parse(JSON.stringify(toRuntimeFailure(carried))), JSON.parse(JSON.stringify(failure)), JSON.stringify(failure).slice(0, 200))
  }
  // Equal words prove that only the rejecting admission rule can promise nothing went through.
  for (const cause of [new AdmissionRefusedError("Declined"), new Error("Declined")]) {
    const answer = crossed(hostFailure(randomUUID(), "c-1", runtimeFailure(cause)))
    assert.ok(!answer.ok)
    assert.equal(answer.problem.outcome, cause instanceof AdmissionRefusedError ? "not-applied" : "unknown")
    assert.equal(runtimeFailureError(toRuntimeFailure(answer)) instanceof AdmissionRefusedError, cause instanceof AdmissionRefusedError)
  }
  const owner = hostFailure(randomUUID(), "c-1", runtimeFailure(new RuntimeDisconnectedError(false, "conversation-1")))
  assert.equal(!owner.ok && owner.problem.outcome, "not-applied", "a refused owner never ran the call")
  console.log(`Host replies: ${values.length + failures.length} kinds of answer, from values byte for byte to typed disconnects, come back exactly as the host gave them`)
}

/** What the host's handler saw, the way `registerIpc` hands it over. */
type Received = { channel: string; args: Json[]; client: string; history: boolean; correlationId: string | undefined }
const received: Received[] = []
const behaviours = new Map<string, () => Promise<Json>>()
const invoke: HostInvoke = async (channel, args, client = "web", history = false, correlationId) =>
  withHostClient(client, async () => {
    if (!answered.some((known) => known === channel)) throw new Error("Unknown Mako host method")
    const parsed = z.array(JsonSchema.optional()).parse(hostCallSchema(z.enum(answered).parse(channel)).parse(args))
    const seen = parsed.map((arg) => arg ?? null)
    received.push({ channel, args: seen, client, history, correlationId: hostCorrelation() })
    hostLog("fixture", "handled", { channel })
    const behaviour = behaviours.get(channel)
    const value = behaviour ? await behaviour() : { channel, args: seen }
    return JSON.stringify(value)
  }, history, correlationId)

const cleanup = new AsyncDisposableStack()
const scratch = await mkdtemp(join(tmpdir(), "mako-host-gateway-"))
cleanup.defer(() => rm(scratch, { recursive: true, force: true }))

// Each Windows listener publishes its own authenticated pipe only after it starts.
async function listen(name: string, handler: HostInvoke, runtime?: Parameters<typeof startWebHost>[4]) {
  const path = join(scratch, name + ".sock")
  const identity = runtimeIdentity(path)
  const pipe = onWindows() ? drawHostPipe(identity) : undefined
  const host = await startWebHost(pipe?.pipe ?? path, handler, async () => new Response(""), undefined, runtime,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, pipe?.proof)
  cleanup.defer(() => host.close())
  if (!pipe) return path
  const directory = windowsRuntimeDirectory(identity)
  publishHostPipe(directory, pipe)
  cleanup.defer(() => retractHostPipe(directory, identity, pipe))
  assert.equal(publishedHostPipe(directory, identity), pipe.pipe)
  return pipe.pipe
}

try {
  if (onWindows()) {
    const previous = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = scratch
    cleanup.defer(() => {
      if (previous === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = previous
    })
  }
  const logPath = join(scratch, "host.log")
  const kept = installHostLog(logPath)
  cleanup.defer(() => kept.flush())
  const socket = await listen("host", invoke, { protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: [...answered] })
  const gatewayLog: GatewayLogLine[] = []
  const gateway = createFakeGateway({ log: (line) => gatewayLog.push(line) })
  cleanup.defer(() => gateway.close())
  const laptop = { runtimeId: "laptop", build: "test", invoke }
  let served: ServedRuntime = await serveHostThroughGateway(await gateway.connectRuntime(), laptop)
  cleanup.defer(() => served.close())
  const desktop = actor("desktop-1")
  const remote = gatewayHostCalls(await gateway.connectClient(desktop), { runtimeId: "laptop", actor: desktop, history: true })
  const windowId = randomUUID()
  const steady: RecoveryLink = { dropped: () => assert.fail("nothing dropped") }

  /** A call's value as each transport hands it on, the way the desktop's main process forwards it. */
  const overSocket = (channel: string, args: readonly unknown[]) => {
    const correlationId = randomUUID()
    return invokeWithRecovery(channel, (attempt) => invokeRuntimeEncoded(socket, windowId, channel, args, attempt, { history: true, correlationId }), steady)
  }
  const overGateway = (channel: string, args: readonly unknown[], link: RecoveryLink = steady) => invokeWithRecovery(channel, remote.call(channel, args), link)

  // 3. Every host call, with every optional argument and with none, arrives the same both ways.
  {
    let calls = 0
    for (const channel of channels)
      for (const mode of ["full", "minimal"] as const) {
        const tuple = hostCallSchema(channel)
        const args = tuple.def.items.map((item) => sample(item, mode, true))
        const viaSocket = await overSocket(channel, args)
        const atHostBySocket = received.at(-1)
        const viaGateway = await overGateway(channel, args)
        const atHostByGateway = received.at(-1)
        assert.ok(atHostBySocket && atHostByGateway && atHostBySocket !== atHostByGateway, `${channel} reached the host twice`)
        assert.deepEqual(atHostByGateway.args, atHostBySocket.args, `${channel} (${mode}) arguments`)
        assert.equal(viaGateway, viaSocket, `${channel} (${mode}) answer, byte for byte`)
        assert.equal(atHostByGateway.client, gatewayClientId(desktop))
        assert.equal(atHostByGateway.history, true)
        assert.match(atHostByGateway.correlationId ?? "", /^[0-9a-f-]{36}$/)
        calls += 2
      }
    console.log(`Every host call: ${channels.length} calls, each with all optional arguments and with none, reached the host with the same arguments and gave the same bytes over the socket and the gateway (${calls} calls)`)
  }

  // 4. The desktop's own bridge, unchanged, over either transport.
  {
    const bridgeOver = (run: (channel: string, args: readonly unknown[]) => Promise<EncodedValue>, seen: string[]) => createMakoBridge({
      invoke: async <Result,>(channel: string, ...args: unknown[]) => {
        seen.push(channel)
        // SAFETY: as with the desktop's preload, the answer is the channel handler's own result, decoded once, and createMakoBridge names its type per channel.
        return decodeRuntimeValue(await run(channel, args)) as Result
      },
      onEvent: () => () => {}, onTerminalEvent: () => () => {},
      pathForFile: () => null, resolveFileUrl: (url) => url,
    })
    const socketChannels: string[] = []
    const gatewayChannels: string[] = []
    const viaSocket = bridgeOver(overSocket, socketChannels)
    const viaGateway = bridgeOver((channel, args) => overGateway(channel, args), gatewayChannels)
    const outcome = async (method: Function) => {
      try { return { value: JSON.parse(JSON.stringify((await method()) ?? null)) } }
      catch (error) { return { error: error instanceof Error ? `${error.name}: ${error.message}` : "thrown" } }
    }
    const cancel = "mako:live-cancel-request"
    assert.ok(GATEWAY_ALLOWED.has(cancel))
    assert.equal(hostCallReplay(cancel), "never")
    assert.equal(hostCallSchema(cancel).safeParse(["conversation"]).success, false)
    behaviours.set(cancel, async () => true)
    for (const bridge of [viaSocket, viaGateway]) {
      const before = received.length
      assert.equal(await bridge.liveCancelRequest("conversation", "request"), true)
      assert.equal(received.length, before + 1, "one targeted call without a prior read")
      assert.deepEqual(received.at(-1)?.args, ["conversation", "request"])
      assert.equal(await bridge.liveCancelRequest("conversation", null), true)
      assert.deepEqual(received.at(-1)?.args, ["conversation", null])
      assert.equal(await bridge.liveCancelRequest("conversation", "  "), false)
      assert.equal(received.length, before + 2, "a blank request is not an idle Stop")
    }
    behaviours.delete(cancel)
    const legacyCalls: string[] = []
    const legacy = bridgeOver(async () => { throw new Error("Unknown Mako host method") }, legacyCalls)
    await assert.rejects(legacy.liveCancelRequest("conversation", "request"), /Unknown Mako host method/)
    assert.deepEqual(legacyCalls, [cancel], "a mixed build cannot fall back to an unguarded Stop")
    const checks = [{ callId: "show", path: "/Users/someone/project/shot.png", evidence: "shown" }] as const
    await assert.rejects(legacy.liveTurnMedia("studio", [...checks]), /Unknown Mako host method/)
    assert.deepEqual(legacyCalls.slice(1), ["mako:live-turn-media"], "an older owner never causes a local media lookup")
    await assert.rejects(legacy.resolveTurnMedia([...checks]), /Unknown Mako host method/)
    assert.equal(legacyCalls.at(-1), "mako:resolve-turn-media")
    let methods = 0
    let screen = 0
    let kept = 0
    for (const [name, method] of Object.entries(viaSocket)) {
      const twin = Object.entries(viaGateway).find(([other]) => other === name)?.[1]
      if (!(method instanceof Function) || !(twin instanceof Function)) continue
      socketChannels.length = 0
      gatewayChannels.length = 0
      const socketOutcome = await outcome(method)
      const gatewayOutcome = await outcome(twin)
      assert.deepEqual(gatewayChannels, socketChannels, `${name} calls the same host methods`)
      // A real client answers these before either transport (`test-client-calls.ts`).
      if (!socketChannels.length || socketChannels.some(isClientCall)) continue
      if (socketChannels.some(isHostScreenCall)) {
        assert.doesNotMatch(socketOutcome.error ?? "", /no such call|Unknown Mako host method/, `${name} reaches the host on its own socket`)
        assert.match(gatewayOutcome.error ?? "", new RegExp(GATEWAY_REFUSED), `${name} acts on the host's screen, so the gateway refuses it`)
        screen++
        continue
      }
      // A call only this host's own windows make: another device is refused it by name, and nothing runs.
      if (socketChannels.some((channel) => !GATEWAY_ALLOWED.has(channel))) {
        assert.match(gatewayOutcome.error ?? "", new RegExp(GATEWAY_REFUSED), `${name} is this host's windows' alone, so the gateway refuses it`)
        kept++
        continue
      }
      // These zero-argument calls deliberately fail schema validation. A remote handler reports failed/unknown,
      // so a delivery client cannot assume the request was refused from the text of the error alone.
      if (socketOutcome.error && socketChannels.some(channel => receiptOnlyOnLoss.has(channel) || channel === "mako:live-cancel" || channel === "mako:live-cancel-request" || channel === "mako:live-stop-agent")) {
        assert.match(socketOutcome.error, /Invalid input/)
        assert.equal(gatewayOutcome.error, `RuntimeDisconnectedError: ${HOST_CALL_UNCONFIRMED_MESSAGE}`)
      } else assert.deepEqual(gatewayOutcome, socketOutcome, `${name} answers the same`)
      methods++
    }
    assert.equal(screen, HOST_SCREEN_CALLS.length, "every host-screen call has a bridge method")
    assert.ok(methods > 80, `${methods} bridge methods reach the host through the gateway`)
    assert.ok(kept > 100, `${kept} bridge methods are this host's windows' alone`)
    console.log(`Desktop bridge: the ${methods} createMakoBridge methods another device may make give the same answer or the same error over the gateway as over the socket; the other ${kept} are refused to it by name`)
  }

  // 5. Failures keep their meaning: the same error, and the same delivery state for retries.
  {
    const failures: Array<[string, Error]> = [
      ["a handler's own error", new Error("nothing to commit")],
      ["a refused owner", new RuntimeDisconnectedError(false, "conversation-1")],
      ["an owner lost mid-call", new RuntimeDisconnectedError(true, "conversation-1")],
      ["a held owner that received nothing", new CloudRecoveryError(false, "conversation-1")],
      ["a held owner after a possible send", new CloudRecoveryError(true, "conversation-1")],
      ["a fixture refusal", new FixtureDeskRefusedError("A fixture desk only reads")],
    ]
    for (const [what, error] of failures) {
      behaviours.set("mako:git-commit", async () => { throw error })
      const bySocket = await rejection(overSocket("mako:git-commit", ["message"]))
      const byGateway = await rejection(overGateway("mako:git-commit", ["message"]))
      if (error instanceof CloudRecoveryError) {
        for (const failure of [bySocket, byGateway]) {
          assert.ok(failure instanceof CloudRecoveryError)
          assert.equal(failure.unconfirmed, error.unconfirmed)
        }
      }
      assert.deepEqual(describe(byGateway), describe(bySocket), what)
    }
    behaviours.delete("mako:git-commit")
    // A call another device may make, with arguments its schema refuses.
    const invalid = [42]
    assert.deepEqual(describe(await rejection(overGateway("mako:live-state", invalid))), describe(await rejection(overSocket("mako:live-state", invalid))), "a schema refusal")
    await assert.rejects(overGateway("mako:git-commit", [1n]), TypeError, "a BigInt can't be sent")
    console.log("Host failures: a handler's error, refused and lost owners, a fixture refusal and a schema refusal read the same over both transports")
  }

  // 6. A runtime that drops mid-call: reads and id-settled calls are repeated once it's back, the rest are left to the person.
  {
    const dropMidCall = async (channel: HostChannel, args: readonly unknown[]) => {
      let release = () => {}
      behaviours.set(channel, () => new Promise((resolve) => { release = () => resolve("first attempt") }))
      let lost = 0
      const link: RecoveryLink = {
        dropped: async () => {
          lost++
          behaviours.set(channel, async () => "second attempt")
          served = await serveHostThroughGateway(await gateway.connectRuntime(), laptop)
          return true
        },
      }
      const before = received.length
      const result = overGateway(channel, args, link)
      while (received.length === before) await new Promise((resolve) => setImmediate(resolve))
      served.close()
      const outcome = await result.then((value) => ({ value: decodeRuntimeValue(value) }), (error: Error) => ({ error }))
      release()
      behaviours.delete(channel)
      return { outcome, lost, runs: received.length - before }
    }
    const read = await dropMidCall("mako:git-status", [])
    assert.deepEqual(read.outcome, { value: "second attempt" }, "a read repeats once the runtime is back")
    assert.equal(read.lost, 1)
    assert.equal(read.runs, 2)
    for (const [channel, input] of [
      ["mako:agents-respond", { request: randomUUID(), fin: randomUUID(), ask: "reviewed:v1:report:test", staged: true, option: 0 }],
      ["mako:agents-direct", { request: randomUUID(), to: randomUUID(), text: "Ship", exchange: { group: randomUUID() } }],
    ] as const) {
      const lost = await dropMidCall(channel, ["conversation", input])
      assert.ok("error" in lost.outcome && lost.outcome.error instanceof RuntimeDisconnectedError && lost.outcome.error.unconfirmed)
      assert.equal(lost.runs, 1, channel)
      assert.equal(lost.lost, 0)
      served = await serveHostThroughGateway(await gateway.connectRuntime(), laptop)
    }
    const commit = await dropMidCall("mako:git-commit", ["message"])
    assert.ok("error" in commit.outcome && commit.outcome.error instanceof RuntimeDisconnectedError && commit.outcome.error.unconfirmed)
    assert.equal(commit.outcome.error.message, HOST_CALL_UNCONFIRMED_MESSAGE)
    assert.equal(commit.runs, 1, "a commit whose answer was lost is never repeated")
    assert.equal(commit.lost, 0, "nor does it wait for a runtime to repeat it on")
    const repeats = gatewayLog.filter((line) => line.event === "operation" && line.attempt === 2)
    assert.deepEqual(repeats.map((line) => [line.op, line.outcome, line.answeredBy]), [["host.git-status", "ok", "runtime"]])
    for (const repeat of repeats)
      assert.ok(gatewayLog.some((line) => line.operationId === repeat.operationId && line.correlationId === repeat.correlationId && line.attempt === 1), `${repeat.op} is repeated as the same operation`)

    served.close()
    const offline = await rejection(overGateway("mako:git-commit", ["message"], { dropped: async () => false }))
    assert.ok(offline instanceof RuntimeDisconnectedError && !offline.unconfirmed, "a call no runtime received is known not to have run")
    assert.equal(offline.message, HOST_RECONNECTING_MESSAGE)
    served = await serveHostThroughGateway(await gateway.connectRuntime(), laptop)

    for (const [channel, args] of [
      ["mako:agents-respond", ["conversation", { request: randomUUID(), fin: randomUUID(), ask: "report:test", option: 0 }]],
      ["mako:agents-direct", ["conversation", { request: randomUUID(), to: randomUUID(), text: "Check the result" }]],
      ["mako:live-prompt", ["conversation", randomUUID(), "hello"]],
      ["mako:live-transfer", hostCallSchema("mako:live-transfer").def.items.map(item => sample(item, "minimal", true))],
      ["mako:live-continue-turn", ["conversation", randomUUID(), { reason: "handed-off", continues: randomUUID() }]],
    ] as const) {
      const delivery = await dropMidCall(channel, args)
      assert.ok("error" in delivery.outcome && delivery.outcome.error instanceof RuntimeDisconnectedError && delivery.outcome.error.unconfirmed)
      assert.equal(delivery.runs, 1, channel)
      assert.equal(delivery.lost, 0, channel + " must not wait for a reconnect to resend")
      served = await serveHostThroughGateway(await gateway.connectRuntime(), laptop)
    }

    const session = await gateway.connectClient(desktop)
    let drops = 0
    const dropping: ClientSession = {
      subscribe: (request) => session.subscribe(request),
      watch: (request) => session.watch(request),
      call: (operation) => drops-- > 0 ? Promise.reject(new Error("The link to the gateway closed")) : session.call(operation),
    }
    const overDropping = gatewayHostCalls(dropping, { runtimeId: "laptop", actor: desktop })
    drops = 1
    const unsent = await rejection(invokeWithRecovery("mako:git-commit", overDropping.call("mako:git-commit", ["message"]), { dropped: async () => assert.fail("a commit is never repeated") }))
    assert.ok(unsent instanceof RuntimeDisconnectedError && unsent.unconfirmed, "a commit whose link dropped may have reached the gateway")
    drops = 1
    assert.deepEqual(decodeRuntimeValue(await invokeWithRecovery("mako:git-status", overDropping.call("mako:git-status", []), { dropped: async () => true })), { channel: "mako:git-status", args: [] })
    console.log("Runtime loss: a read repeats after reconnect. A transfer, prompt or commit whose runtime or link dropped is reported unconfirmed and never repeated; a call nobody received is known not to have run")
  }

  // 7. One call is findable by its correlation ID at every hop.
  {
    const traced = gatewayHostCalls(await gateway.connectClient(desktop), { runtimeId: "laptop", actor: desktop, trace: true })
    served.close()
    served = await serveHostThroughGateway(await gateway.connectRuntime(), { ...laptop, trace: true })
    await invokeWithRecovery("mako:git-status", traced.call("mako:git-status", []), steady)
    const line = gatewayLog.findLast((entry) => entry.event === "operation" && entry.op === "host.git-status")
    const correlationId = line?.correlationId
    assert.ok(correlationId, "the gateway logged the operation with its correlation ID")
    assert.equal(received.at(-1)?.correlationId, correlationId, "the host ran it under the same ID")
    const socketId = randomUUID()
    await invokeRuntime(socket, windowId, "mako:git-status", [], 1, { correlationId: socketId })
    assert.equal(received.at(-1)?.correlationId, socketId, "the socket carries the caller's ID too")
    await kept.flush()
    const lines = (await readFile(logPath, "utf8")).split("\n")
    const hops = (id: string) => lines.filter((entry) => entry.includes(`correlationId=${id}`)).map((entry) => /^\S+ \S+ +(\S+ \S+)/.exec(entry)?.[1])
    assert.deepEqual(hops(correlationId), ["gateway-client sending", "gateway received", "fixture handled", "gateway operation", "gateway-client operation"])
    assert.deepEqual(hops(socketId), ["fixture handled"])
    console.log("Correlation: one ID in the gateway's line, the runtime's, the client's and the line the host's handler wrote, and over the socket in the handler's line")
  }

  // 8. No hop re-encodes a value: the bytes the host wrote, spacing and escapes and all, reach the caller as it wrote them.
  {
    const verbatim = '{ "spaced" : 1.50,\n  "e": "\\u00e9", "nested": [ {} ] }'
    const own: HostInvoke = async () => verbatim
    const ownSocket = await listen("verbatim", own, { protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: ["mako:git-status"] })
    const runtime = await serveHostThroughGateway(await gateway.connectRuntime(), { runtimeId: "verbatim", build: "test", invoke: own })
    const caller = gatewayHostCalls(await gateway.connectClient(desktop), { runtimeId: "verbatim", actor: desktop })
    try {
      assert.equal(await invokeRuntimeEncoded(ownSocket, windowId, "mako:git-status", []), verbatim, "over the socket")
      assert.equal(await caller.call("mako:git-status", [])(1), verbatim, "through the gateway")
      assert.deepEqual(await invokeRuntime(ownSocket, windowId, "mako:git-status", []), JSON.parse(verbatim), "decoded once, by the caller")
    } finally {
      runtime.close()
    }
    console.log("Verbatim: the host's own bytes for a value reach the caller unchanged over the socket and through the gateway, and the caller decodes them once")
  }
  // Socket to forwarding host to gateway to owner and back, through real method tables.
  {
    const marker = "private-marker"
    const device = randomUUID()
    const viewer = randomUUID()
    const rows: HostLogLine[] = []
    const stop = followHostLog(line => rows.push(line))
    const table = () => new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }),
      presentHistory: value => value, work: unwatchedWork, breadcrumb() {}, async declaring() {} })
    const owner = table()
    const seen: Array<string | undefined> = []
    let refused = false
    owner.handle("mako:live-read", () => {
      seen.push(hostCorrelation())
      if (refused) throw new AdmissionRefusedError(marker)
      return { ok: true }
    })
    const runtime = await serveHostThroughGateway(await gateway.connectRuntime(), {
      runtimeId: "d-" + device, build: "test", invoke: owner.invoke.bind(owner), trace: false,
    })
    const session = await gateway.connectClient(actor(viewer))
    const operationLog = new OperationLog("gateway-client", false)
    const link = placeLink(() => ({
      deviceId: async () => viewer,
      session: () => ({ ...session, operationLog, wake() {}, probe() {}, close() {}, ssh: () => assert.fail("no SSH") }),
    }))
    const origin = table()
    const read = () => link.call({ kind: "device", device, name: marker }, "mako:live-read", [marker, { kind: "snapshot" }], { passive: true })
    origin.handle("mako:live-read", read)
    try {
      const path = await listen("forward", origin.invoke.bind(origin))
      const correlationId = randomUUID()
      const ask = (id: string) => invokeRuntime(path, viewer, "mako:live-read", [marker, { kind: "snapshot" }], 1, { correlationId: id })
      assert.deepEqual(await ask(correlationId), { ok: true })
      assert.equal(seen[0], correlationId)
      const stages = rows.filter(row => row.fields?.correlationId === correlationId)
      assert.deepEqual(stages.map(row => row.fields?.stage), ["send", "receive", "handle", "reply"])
      assert.ok(stages.every(row => row.fields?.route === "gateway" && row.fields.op === "host.live-read"))
      assert.deepEqual(stages.map(row => row.fields?.passive), [1, undefined, undefined, 1], "the gateway consumes the passive flag")
      assert.deepEqual(await ask(marker), { ok: true })
      assert.ok(z.uuid().safeParse(seen[1]).success, "legacy labels never forwarded")
      for (let n = 0; n < 128; n++) await read()
      refused = true
      const denied = randomUUID()
      await assert.rejects(ask(denied), /private-marker/)
      for (let n = 0; n < 128; n++) await assert.rejects(read(), AdmissionRefusedError)
      for (const stage of ["handle", "reply"])
        assert.ok(rows.some(row => row.fields?.stage === stage && row.fields.correlationId === denied && row.fields.delivery === "not-applied"))
      assert.ok(rows.length < 16, "distinct correlations cannot defeat folding")
      const invalid = toHostOperation("mako:" + marker, hostCallInput([marker], false), { id: randomUUID(),
        target: { kind: "runtime", runtimeId: marker }, actor: actor(viewer), correlationId: marker, attempt: 1 })
      const handle = hostOperationHandler({ invoke: owner.invoke.bind(owner), route: "direct" })
      assert.equal((await handle(invalid)).ok, false)
      assert.equal(rows.at(-1)?.fields?.op, "unknown")
      const lost = gatewayHostCalls({ ...session, call: async () => { throw new Error(marker) } }, { threadId: marker, actor: actor(viewer) })
      await assert.rejects(lost.call("mako:live-start", [marker], marker)(1), RuntimeDisconnectedError)
      assert.equal(rows.at(-1)?.fields?.delivery, "unconfirmed")
      assert.equal(rows.at(-1)?.fields?.target, "cloud")
      for (const value of [marker, viewer, device]) assert.ok(!JSON.stringify(rows).includes(value))
      console.log("Route diagnostics: a socket read keeps one UUID through its owner and back. Repeats fold, refusals and losses stay distinct, and private inputs stay out.")
    } finally {
      stop()
      link.close()
      runtime.close()
    }
  }
} finally {
  await cleanup.disposeAsync()
}

function actor(deviceId: string): Actor {
  return { kind: "client", client: "desktop", deviceId }
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try { await promise } catch (error) { if (error instanceof Error) return error; throw new Error("Rejected with something other than an Error", { cause: error }) }
  throw new Error("Expected a rejection")
}

function describe(error: Error) {
  return {
    name: error.name,
    message: error.message,
    unconfirmed: error instanceof RuntimeDisconnectedError ? error.unconfirmed : undefined,
    conversationId: error instanceof RuntimeDisconnectedError ? error.conversationId : undefined,
  }
}

/**
 * A value the schema accepts. `full` fills every optional field and takes a union's first choice;
 * `minimal` leaves optional fields and top-level slots out and takes its last choice.
 */
function sample(schema: z.core.$ZodType, mode: "full" | "minimal", slot = false): Json | undefined {
  if (schema instanceof z.ZodOptional) return mode === "minimal" && slot ? undefined : sample(schema.unwrap(), mode)
  // A string the schema takes: a call's absolute path refuses "text" (`mako:choose-file-reference`).
  if (schema instanceof z.ZodString) return STRING_SAMPLES.find((text) => schema.safeParse(text).success) ?? "text"
  // An op the caller makes, as `mako:thread-continue` takes one.
  if (schema instanceof z.ZodUUID) return "3f6c2a1e-8b4d-4c7a-9e21-5d0b7f9a6c13"
  if (schema instanceof z.ZodNumber) return NUMBER_SAMPLES.find((value) => schema.safeParse(value).success) ?? 7
  if (schema instanceof z.ZodBoolean) return mode === "full"
  if (schema instanceof z.ZodNull) return null
  if (schema instanceof z.ZodUndefined) return undefined
  if (schema instanceof z.ZodLiteral) return JsonSchema.parse([...schema.values][0])
  if (schema instanceof z.ZodEnum) return JsonSchema.parse(mode === "full" ? schema.options[0] : schema.options.at(-1))
  // `minimal` sends no items where the schema allows none, else the fewest it takes.
  if (schema instanceof z.ZodArray) {
    const item = sample(schema.element, mode) ?? null
    return mode === "full" || !schema.safeParse([]).success ? [item] : []
  }
  if (schema instanceof z.ZodTuple) return schema.def.items.map((item) => sample(item, "full") ?? null)
  if (schema instanceof z.ZodUnion) return sample((mode === "full" ? schema.options[0] : schema.options.at(-1)) ?? z.null(), mode, slot)
  if (schema instanceof z.ZodRecord) return mode === "full" ? { key: sample(schema.valueType, mode) ?? null } : {}
  if (schema instanceof z.ZodIntersection) {
    const object = z.record(z.string(), JsonSchema)
    return { ...object.parse(sample(schema.def.left, mode)), ...object.parse(sample(schema.def.right, mode)) }
  }
  if (schema instanceof z.ZodObject) {
    const value: Record<string, Json> = {}
    // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Zod schema introspection API.
    for (const [key, field] of Object.entries(schema.shape)) {
      const filled = sample(field, mode, true)
      if (filled !== undefined) value[key] = filled
    }
    return value
  }
  // Any JSON (`z.json()`, a preference's value): the first sample it takes.
  if (schema instanceof z.ZodLazy) return [mode === "full" ? "text" : null, 7, true].find((value) => schema.safeParse(value).success) ?? null
  throw new Error(`No sample for ${schema._zod.def.type}`)
}

