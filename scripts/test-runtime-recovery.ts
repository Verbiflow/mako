import assert from "node:assert/strict"
import { isHostChannel } from "@mako/host/contracts/host-call-inputs"
import { CLOUD_RECONNECTING_MESSAGE, CLOUD_CALL_UNCONFIRMED_MESSAGE, HostCallTimeoutError, OwnerUnavailableError, RuntimeDisconnectedError, hostInterruption } from "@mako/host/contracts/host-connection"
import { invokeWithRecovery, type RecoveryLink } from "@mako/host/contracts/host-call-recovery"
import { hostCallReplay, readOnlyHostCalls, replayableHostCalls } from "@mako/host/contracts/host-call-policy"
import { RuntimeCallSchema, runtimeFailure, runtimeFailureError } from "@mako/host/contracts/runtime"
import { HOST_CALL_UNCONFIRMED_MESSAGE, HOST_RECONNECTING_MESSAGE, isHostReconnectingError } from "@mako/host/contracts/host-connection"
import { daemonIsForeign } from "@mako/host/threads/daemon-vintage"
import { PROTOCOL_VERSION } from "@mako/sessions"

async function rejection<T>(promise: Promise<T>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    if (error instanceof Error) return error
    throw new Error("Rejected with something other than an Error")
  }
  throw new Error("Expected a rejection")
}

// Every recoverable channel is a real handler. Reads repeat freely; the
// mutations that repeat are exactly those the host settles by a caller-minted
// id or whose repeat reaches the same end state; anything else is never
// repeated blindly.
for (const channel of readOnlyHostCalls) assert.ok(isHostChannel(channel), `${channel} is not a host channel`)
for (const channel of replayableHostCalls) assert.ok(isHostChannel(channel), `${channel} is not a host channel`)
for (const mutation of ["mako:preference-set", "mako:preference-offer", "mako:harness-order", "mako:fin-default-choose", "mako:fin-policy-save", "mako:fin-role-rules-save", "mako:fin-ceiling-set", "mako:fin-on-run-out", "mako:git-stage", "mako:git-commit", "mako:git-push", "mako:prompt", "mako:set-cwd", "mako:lifecycle-command", "mako:install-update", "mako:thread-run", "mako:terminal-write", "mako:live-cancel", "mako:live-cancel-request", "mako:live-stop-agent"]) {
  assert.ok(!readOnlyHostCalls.has(mutation), `${mutation} must never be repeated blindly`)
  assert.equal(hostCallReplay(mutation), "never")
}
for (const settled of ["mako:live-prompt", "mako:live-start", "mako:live-transfer", "mako:live-fork", "mako:native-submit", "mako:thread-remember-mode"])
  assert.equal(hostCallReplay(settled), "replay", `${settled} is settled by its id`)
assert.equal(hostCallReplay("mako:git-status"), "read")
assert.ok(readOnlyHostCalls.has("mako:git-status"))
assert.ok(!readOnlyHostCalls.has("mako:live-prompt"))

// An id-settled mutation that drops mid-call is re-issued as attempt 2 once
// the host is back; the host answers the repeated id with its first acceptance.
{
  const { value, calls } = link(10)
  const attempts: number[] = []
  const result = await invokeWithRecovery("mako:live-fork", async (attempt) => {
    attempts.push(attempt)
    if (attempt === 1) throw new RuntimeDisconnectedError(true)
    return { accepted: true }
  }, value, 500)
  assert.deepEqual(result, { accepted: true })
  assert.deepEqual(attempts, [1, 2])
  assert.deepEqual(calls, ["dropped:500"])
}
// The wire carries the attempt only on a repeat, and bounds it.
assert.equal(RuntimeCallSchema.parse({ channel: "mako:live-prompt", args: [] }).attempt, undefined)
assert.equal(RuntimeCallSchema.parse({ channel: "mako:live-prompt", args: [], attempt: 2 }).attempt, 2)
assert.throws(() => RuntimeCallSchema.parse({ channel: "mako:live-prompt", args: [], attempt: 0 }))
assert.throws(() => RuntimeCallSchema.parse({ channel: "mako:live-prompt", args: [], attempt: 9 }))

function link(reconnectAfterMs: number | null) {
  const calls: string[] = []
  const value: RecoveryLink = {
    dropped: (timeoutMs) => new Promise((resolve) => {
      calls.push(`dropped:${timeoutMs}`)
      if (reconnectAfterMs === null) { setTimeout(() => resolve(false), timeoutMs); return }
      setTimeout(() => resolve(true), reconnectAfterMs)
    }),
  }
  return { value, calls }
}

// A read that drops mid-call runs again once the stream reattaches.
{
  const { value, calls } = link(10)
  let attempts = 0
  const result = await invokeWithRecovery("mako:git-status", async () => {
    attempts += 1
    if (attempts === 1) throw new RuntimeDisconnectedError(true)
    return { files: [] }
  }, value, 500)
  assert.deepEqual(result, { files: [] })
  assert.equal(attempts, 2)
  assert.deepEqual(calls, ["dropped:500"])
}

// A lost reply leaves these writes uncertain. Repeating one could reach a different account or owner.
for (const channel of [
  "mako:project-variables-write", "mako:variables-put", "mako:project-variables-remove", "mako:project-variables-here",
  "mako:preference-set", "mako:preference-offer", "mako:live-transfer", "mako:live-edit-queued", "mako:git-commit", "mako:agents-respond", "mako:agents-direct",
]) {
  const { value, calls } = link(10)
  let attempts = 0
  const failure = await rejection(invokeWithRecovery(channel, async () => {
    attempts += 1
    throw new RuntimeDisconnectedError(true)
  }, value, 500))
  assert.ok(failure instanceof RuntimeDisconnectedError && failure.unconfirmed)
  assert.equal(failure.message, HOST_CALL_UNCONFIRMED_MESSAGE)
  assert.equal(attempts, 1)
  assert.deepEqual(calls, [], "nothing waits on the link: whether the host is gone is the event stream's to say")
}

// A call the host is only slow to answer is no drop: it passes straight through, is never repeated, and asks
// nothing of the link, so no outage is announced. A slow mutation says its outcome is unknown, not that the host left.
for (const [channel, unconfirmed] of [["mako:git-status", false], ["mako:live-prompt", true], ["mako:git-commit", true]] as const) {
  const { value, calls } = link(10)
  let attempts = 0
  const failure = await rejection(invokeWithRecovery(channel, async () => {
    attempts += 1
    throw new HostCallTimeoutError(unconfirmed)
  }, value, 500))
  assert.ok(failure instanceof HostCallTimeoutError && failure.unconfirmed === unconfirmed, `${channel} keeps its timeout`)
  assert.ok(!isHostReconnectingError(failure), `${channel}: a slow call doesn't read as the host reconnecting`)
  assert.equal(attempts, 1)
  assert.deepEqual(calls, [])
}

// A refused connection never dispatched anything, so the plain wording is used.
assert.equal(new RuntimeDisconnectedError(false).message, HOST_RECONNECTING_MESSAGE)
assert.ok(isHostReconnectingError(new Error(`Error invoking remote method 'mako:git-status': Error: ${HOST_CALL_UNCONFIRMED_MESSAGE}`)))
assert.ok(!isHostReconnectingError(new Error("socket hang up")), "raw socket errors are not the host's own wording")

// No reconnect within the deadline: the original error surfaces, once.
{
  const { value } = link(null)
  let attempts = 0
  await assert.rejects(invokeWithRecovery("mako:git-status", async () => {
    attempts += 1
    throw new RuntimeDisconnectedError(false)
  }, value, 20), RuntimeDisconnectedError)
  assert.equal(attempts, 1)
}

// Ordinary handler errors pass straight through and never mark the host lost.
{
  const { value, calls } = link(10)
  await assert.rejects(invokeWithRecovery("mako:git-status", async () => { throw new Error("This folder is not a Git repository") }, value, 500), /not a Git repository/)
  assert.deepEqual(calls, [])
}

// Daemon vintage: same protocol and script is ours; anything else is foreign.
const script = "/Applications/Mako.app/Contents/Resources/app.asar/node_modules/@mako/sessions/dist/daemon-main.js"
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION, script }, script), false)
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION }, script), false, "a daemon too old to report its script is judged by protocol alone")
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION, script: "/Users/someone/pi-ui/node_modules/@mako/sessions/dist/daemon-main.js" }, script), true)
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION - 1, script }, script), true)
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION + 1, script }, script), true)
const catalogIdentity = "reader-and-roots-a"
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION, script: "/another/install/daemon.js", catalogIdentity }, script, catalogIdentity), false, "identical readers and roots may share across installation paths")
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION, script, catalogIdentity }, script, "reader-and-roots-b"), true, "same script path must not hide changed readers or account roots")
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION - 1, script, catalogIdentity }, script, catalogIdentity), true, "matching catalog identity never overrides wire compatibility")
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION, script: "/another/install/daemon.js" }, script, catalogIdentity), true, "missing identity never permits cross-install sharing")
assert.equal(daemonIsForeign({ version: PROTOCOL_VERSION, script }, script, catalogIdentity), true, "the same script path cannot replace missing scope evidence")

console.log("Runtime recovery: reads and id-settled mutations repeat after reconnect as attempt 2, other mutations never do, refused and dropped calls are told apart, and foreign daemons are recognised")

{
  const { value, calls } = link(10)
  const error = await rejection(invokeWithRecovery("mako:live-continue", async () => {
    throw new RuntimeDisconnectedError(true, "peer-conversation")
  }, value))
  assert.ok(error instanceof RuntimeDisconnectedError && error.conversationId === "peer-conversation")
  assert.deepEqual(calls, [], "a peer outage does not disconnect the receiving desktop host")
}

{
  const { value } = link(1)
  let attempts = 0
  const error = await rejection(invokeWithRecovery("mako:live-prompt", async () => {
    if (++attempts === 1) throw new RuntimeDisconnectedError(true)
    throw new Error("Owner lookup failed after reconnect")
  }, value))
  assert.ok(error instanceof RuntimeDisconnectedError && error.unconfirmed,
    "a lost delivery stays uncertain")
  assert.equal(attempts, 1)
}

for (const unconfirmed of [true, false]) {
  const cloud = new RuntimeDisconnectedError(unconfirmed, "thread", unconfirmed ? CLOUD_CALL_UNCONFIRMED_MESSAGE : CLOUD_RECONNECTING_MESSAGE)
  const failure = runtimeFailure(cloud)
  assert.notEqual(failure.code, "owner-unavailable")
  for (const error of [runtimeFailureError(failure), runtimeFailureError({ ...failure, code: "owner-unavailable" })]) {
    assert.ok(error instanceof RuntimeDisconnectedError && !(error instanceof OwnerUnavailableError))
    assert.deepEqual(hostInterruption(error), { interruption: "cloud", unconfirmed })
    const { value, calls } = link(1)
    const read = await rejection(invokeWithRecovery("mako:live-read", async () => { throw error }, value))
    assert.deepEqual(hostInterruption(read), { interruption: "cloud", unconfirmed: false })
    assert.deepEqual(calls, [])
  }
  const owner = runtimeFailureError(runtimeFailure(new OwnerUnavailableError(unconfirmed)))
  assert.ok(owner instanceof OwnerUnavailableError && owner.unconfirmed === unconfirmed)
  assert.equal(hostInterruption(new Error("a provider said " + cloud.message)), undefined)
}
