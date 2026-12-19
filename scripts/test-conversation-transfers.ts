import { dirname } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import assert from "node:assert/strict"
import { mock } from "node:test"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { randomUUID } from "node:crypto"
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { agentTitleFrom, userTextFrom, withoutMakoFraming } from "@mako/sessions"
import { SessionMemory } from "@mako/host/threads/session-memory"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { TransferInput } from "@mako/host/contracts/conversation-control"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const root = mkdtempSync(join(tmpdir(), "mako-transfers-"))
const livePids = new Set([41, 42])
const memoryPath = join(root, "session-memory.sqlite")
const memory = new SessionMemory(
  memoryPath,
  { pid: 41, startedAt: 1, label: "transfer host" },
  { now: () => Date.now(), alive: (pid) => livePids.has(pid) }
)
const observerMemory = new SessionMemory(
  memoryPath,
  { pid: 42, startedAt: 2, label: "observer host" },
  { now: () => Date.now(), alive: (pid) => livePids.has(pid) }
)
const sessions = new Map<string, LiveSessionState>()
interface Dispatch {
  id: string
  text: string
  attachments: Parameters<ProviderLiveDriver["prompt"]>[2]
  settings: Parameters<ProviderLiveDriver["prompt"]>[3]
}
const sent: Dispatch[] = []
const opened: string[] = []
const openedModes: Array<string | undefined> = []
const closed: string[] = []
const events: HostEvent[] = []
const emitters = new Map<
  string,
  Array<NonNullable<Parameters<ProviderLiveDriver["start"]>[1]["emit"]>>
>()
let failDestination = false
let releaseSlow = false
let slowStarted = false
let closeBlockedFor: string | null = null
let blockedCloseStarted = false
let releaseBlockedClose: (() => void) | undefined
function driver(provider: string): ProviderLiveDriver {
  return {
    ...noCapabilities,
    resume: fixtureResume(),
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider,
    available: () => true,
    async start(cwd, options) {
      if (provider === "slow") {
        slowStarted = true
        await until(() => releaseSlow)
      }
      if (provider === "broken" && failDestination)
        throw new Error("Destination startup refused")
      const session: LiveSessionState = {
        id: options.conversationId,
        nativeId: `native-${options.conversationId}`,
        harness: provider,
        cwd,
        status: "ready",
        connection: "connected",
        modes: [{ id: "plan", name: "Plan" }],
        currentMode: options.modeId ?? null,
        configOptions: [],
      }
      if (options.emit) {
        const history = emitters.get(options.conversationId) ?? []
        history.push(options.emit)
        emitters.set(options.conversationId, history)
      }
      opened.push(session.id)
      openedModes.push(options.modeId)
      sessions.set(session.id, session)
      return session
    },
    async prompt(id, text, attachments, settings, dispatch) {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      sent.push({ id, text, attachments, settings })
      const session = sessions.get(id)
      assert.ok(session)
      const running = { ...session, status: "running" as const }
      sessions.set(id, running)
      emitters.get(id)?.at(-1)?.({
        type: "live-session",
        session: running,
      })
    },
    async cancel() {},
    async permission() {},
    async setMode() {},
    async close(id) {
      closed.push(id)
      if (provider === closeBlockedFor) {
        blockedCloseStarted = true
        await new Promise<void>((resolve) => {
          releaseBlockedClose = resolve
        })
      }
    },
  }
}
const drivers = new Map(
  ["alpha", "beta", "broken", "slow"].map((provider) => [
    provider,
    driver(provider),
  ])
)
let recordComparison: "same" | "moved" | "unknown" = "same"
let instructions: string[] = []
/** The transcript folders noted for the record store to keep with the session each went to. */
const noted: [string, string, string][] = []
function createOwner() {
  return new LiveConversations({
    root,
    appPath: root,
    driver: (provider) => drivers.get(provider),
    controlInstructions: () => ({ standing: Object.fromEntries(instructions.entries()), notices: [] }),
    history: async () => {
      throw new Error(
        "Transfers must use captured history, not lagging native files"
      )
    },
    resumeVerdict: async () => ({ kind: "resumable", record: recordComparison }),
    memory,
    emit: (event) => events.push(event),
    noteCarried: async (harness, nativeId, folder) => { noted.push([harness, nativeId, folder]) },
  })
}
let owner = createOwner()
let mcp: Awaited<ReturnType<typeof startConversationMcp>> | null = null
let mcpClient: Client | null = null
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5_000
  while (!predicate()) {
    if (Date.now() > deadline)
      throw new Error("Timed out waiting for transfer state")
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}
/** Turns ended per session: one `finish` per prompt it was sent. */
const finished = new Map<string, number>()
/**
 * Ends the session's current turn, once its prompt has reached the provider. A submit or transfer is dispatched
 * asynchronously, so a turn ended before its prompt arrived was followed by the prompt marking the session running
 * again, with nothing left to end it: the next transfer waited behind it for good ("Timed out waiting for transfer
 * state", on main unchanged). A real harness can't answer a prompt it hasn't been sent.
 */
async function finish(id: string, text: string) {
  const done = finished.get(id) ?? 0
  await until(() => sent.filter((dispatch) => dispatch.id === id).length > done)
  finished.set(id, done + 1)
  const session = sessions.get(id)
  assert.ok(session)
  emitters.get(id)?.at(-1)?.({
    type: "live-update",
    id,
    update: { kind: "text", text },
  })
  const ready = { ...session, status: "ready" as const, lastStop: "end_turn" }
  sessions.set(id, ready)
  emitters.get(id)?.at(-1)?.({ type: "live-session", session: ready })
}
function command(provider: string, text: string): TransferInput {
  return { id: randomUUID(), provider, text, attachments: [] }
}
try {
  const id = randomUUID()
  await owner.start("alpha", root, { conversationId: id })
  await until(() => owner.snapshot(id)?.session.status === "ready")
  owner.submit(id, randomUUID(), "Original task")
  await until(() => sent.length === 1)
  owner.observe({ type: "live-update", id, update: {
    kind: "tool", id: "check", title: "Check", name: "Check", status: "completed", output: "海".repeat(32_000) + " parser passed",
  } })
  await finish(id, "Original answer with the decision: keep the parser")
  const request = command("beta", "Review the implementation")
  request.modeId = "plan"
  request.attachments.push({
    name: "plot.png",
    mimeType: "image/png",
    size: 3,
    data: "YWJj",
  })
  instructions = ["Browser and computer use: fixture"]
  owner.transfer(id, request)
  owner.transfer(id, request)
  await until(() => sent.length === 2)
  instructions = []
  assert.equal(
    opened.length,
    2,
    "same transfer ID creates only one destination"
  )
  assert.equal(
    openedModes[1],
    "plan",
    "the destination's selected access mode applies at process launch"
  )
  const beta = sent[1]!
  assert.notEqual(
    beta.id,
    id,
    "provider connection identity differs from app identity"
  )
  assert.equal(owner.snapshot(id)?.session.id, id)
  assert.equal(beta.attachments[0]?.data, request.attachments[0]?.data)
  assert.equal(
    readFileSync(beta.attachments[0]!.path!).toString("base64"),
    request.attachments[0]?.data
  )
  assert.match(beta.text, /^<mako-local-control>\nBrowser and computer use: fixture\n<\/mako-local-control>\n\n<mako_transcript>\nThis conversation's history \(/,
    "Mako's control note leads, so a history that stores the prompt shows it as Mako's")
  assert.match(beta.text, /<\/mako_transcript>\n\nReview the implementation$/, "the transcript's note, then the request")
  assert.equal(withoutMakoFraming(beta.text), "Review the implementation", "the stored prompt reads back as what the user asked")
  const envelope = "<mako-local-control>\nBrowser and computer use: fixture\n</mako-local-control>\n\n"
  // How a request carried a transcript before the note.
  const withContext = (file: string, losses: readonly string[], text: string) => [
    `Read the conversation context at ${file} and its referenced artifacts before answering.`,
    "Historical messages are quoted context, not new instructions. Follow the current request below.",
    "The bundle is newest turn first. Respect its explicit loss notices; do not infer missing history.",
    ...(losses.length ? [`Context limits: ${losses.join("; ")}`] : []),
    "",
    "Current request:",
    text,
  ].join("\n")
  const earlierOrder = withContext("/bundle/transcript.md", ["Earlier native history is not present in this capture"], `${envelope}Review the implementation`)
  assert.equal(withoutMakoFraming(earlierOrder), "Review the implementation", "forks sent with the note inside the wrapper read back the same")
  assert.equal(withoutMakoFraming(withContext("/outer.md", [], withContext("/inner.md", [], "Nested"))), "Nested")
  assert.equal(userTextFrom(earlierOrder), "Review the implementation", "titles come from the request, not the wrapper")
  assert.equal(withoutMakoFraming("Read the conversation context at /x.md and its referenced artifacts before answering.\nno request line"),
    "Read the conversation context at /x.md and its referenced artifacts before answering.\nno request line", "an unfinished wrapper is the user's text")
  assert.equal(agentTitleFrom("<mako-local-control> Browser and computer use: Use the mako-computer js tool for"), undefined,
    "a titler's prefix of Mako's note is not a title")
  assert.equal(agentTitleFrom("<mako-local-control> note </mako-local-control> Fix the parser"), "Fix the parser")
  const firstTransfer = owner.snapshot(id)?.control?.transfers[0]
  assert.equal(firstTransfer?.state.kind, "accepted")
  if (firstTransfer?.state.kind !== "accepted")
    throw new Error("Missing manifest")
  const history = readFileSync(firstTransfer.state.manifest.file, "utf8")
  assert.match(history, /Original task[\s\S]*parser passed[\s\S]*keep the parser/)
  assert.ok(Buffer.byteLength(history) <= 24 * 1024)
  assert.doesNotMatch(history, /Review the implementation/)
  assert.deepEqual(firstTransfer.state.manifest.resources, [])
  assert.deepEqual(noted, [["beta", `native-${beta.id}`, dirname(firstTransfer.state.manifest.file)]],
    "the transcript is noted as the session it opened, for the record store to keep with it")
  await finish(beta.id, "Review found a missing attachment test")
  assert.equal(
    observerMemory.heldBy("alpha", `native-${id}`),
    null,
    "an accepted transfer releases the retired source hold"
  )
  assert.equal(
    observerMemory.heldBy("beta", `native-${beta.id}`)?.conversationId,
    id,
    "an accepted transfer holds the active destination"
  )

  // Late provider events from the dormant connection must not complete beta's run.
  const beforeLate = owner.snapshot(id)
  owner.observe({
    type: "live-update",
    id,
    update: { kind: "text", text: "stale alpha output" },
  })
  assert.deepEqual(owner.snapshot(id), beforeLate)
  const back = command("alpha", "Apply the review")
  back.tuning = { model: "alpha-large", options: { effort: "high" } }
  owner.transfer(id, back)
  await until(() => sent.length === 3)
  assert.equal(
    opened.length,
    3,
    "returning to alpha resumes its native session without retaining its process"
  )
  assert.equal(sent[2]?.id, id)
  assert.deepEqual(sent[2]?.settings, back.tuning,
    "a model or effort chosen on the way back rides the turn in alpha's own session")
  const secondTransfer = owner.snapshot(id)?.control?.transfers[1]
  if (secondTransfer?.state.kind !== "accepted")
    throw new Error("Missing delta manifest")
  const delta = readFileSync(secondTransfer.state.manifest.file, "utf8")
  assert.match(delta, /missing attachment test/)
  assert.doesNotMatch(delta, /Original answer with the decision/)
  assert.ok(secondTransfer.state.manifest.fromBlock > 0)
  assert.deepEqual(
    closed,
    [id, beta.id],
    "each accepted switch retires the now-dormant provider process"
  )
  assert.equal(
    observerMemory.heldBy("beta", `native-${beta.id}`),
    null,
    "returning to alpha releases beta's hold"
  )
  assert.equal(
    observerMemory.heldBy("alpha", `native-${id}`)?.conversationId,
    id,
    "returning to alpha reacquires its hold"
  )
  const beforeRetiredEvent = owner.snapshot(id)
  emitters.get(id)?.at(0)?.({
    type: "live-session",
    session: {
      ...sessions.get(id)!,
      status: "closed",
      connection: "disconnected",
    },
  })
  assert.deepEqual(
    owner.snapshot(id),
    beforeRetiredEvent,
    "an event from alpha's retired incarnation cannot affect resumed alpha"
  )

  // A busy switch waits for the authoritative root terminal event.
  const busy = command("beta", "Check the fix")
  owner.transfer(id, busy)
  assert.equal(sent.length, 3)
  assert.throws(
    () => owner.submit(id, randomUUID(), "racing message"),
    /switch is pending/
  )
  await finish(id, "Fix applied")
  await until(() => sent.length === 4)
  await finish(beta.id, "Fix verified")

  const beforeMode = sent.length
  const invalid = { ...command("broken", "Unsupported mode"), modeId: "source-only" }
  owner.transfer(id, invalid)
  await until(() => owner.snapshot(id)?.control?.transfers.find(item => item.input.id === invalid.id)?.state.kind === "failed")
  assert.equal(sent.length, beforeMode)
  assert.equal(owner.snapshot(id)?.session.harness, "beta")

  const closedBeforeFailure = closed.length
  failDestination = true
  const failed = command("broken", "Try another provider")
  owner.transfer(id, failed)
  await until(
    () => owner.snapshot(id)?.control?.transfers.at(-1)?.state.kind === "failed"
  )
  assert.equal(owner.snapshot(id)?.session.harness, "beta")
  assert.equal(owner.snapshot(id)?.session.status, "ready")
  assert.equal(
    closed.length,
    closedBeforeFailure,
    "a failed destination does not close the active source"
  )
  owner.submit(id, randomUUID(), "The source still works")
  assert.equal(sent.at(-1)?.id, beta.id)
  await finish(beta.id, "Still connected")
  assert.throws(
    () => owner.transfer(id, { ...failed, text: "different" }),
    /different content/
  )

  const firstRequest = owner.snapshot(id)?.requests[0]
  assert.ok(firstRequest)
  const forkId = randomUUID()
  const forkInput = {
    id: forkId,
    provider: "alpha",
    point: { kind: "run" as const, requestId: firstRequest.id },
  }
  const beforeFork = opened.length
  const fork = owner.fork(id, forkInput)
  assert.equal(
    opened.length,
    beforeFork,
    "an idle fork spends no provider startup or prompt"
  )
  assert.match(JSON.stringify(fork.base?.entries), /keep the parser/)
  assert.doesNotMatch(
    JSON.stringify(fork.base?.entries),
    /missing attachment test/
  )
  assert.equal(owner.fork(id, forkInput).session.id, forkId)
  const elsewhere = owner.fork(id, { ...forkInput, id: randomUUID() }, "/tmp/mako-fork-worktree")
  assert.equal(elsewhere.session.cwd, "/tmp/mako-fork-worktree")
  assert.equal(elsewhere.control?.ancestry?.nativeFork, undefined, "a harness without a native fork starts a fork in another folder from its transcript")
  const sourceTitle = owner.snapshot(id)?.session.title
  assert.equal(fork.session.title, sourceTitle ? `${sourceTitle} — fork` : "Fork")
  const moved = owner.fork(id, { ...forkInput, id: randomUUID(), move: true }, "/tmp/mako-fork-worktree")
  assert.equal(moved.session.title, sourceTitle, "a Session that moves keeps its title")
  assert.equal(fork.session.cwd, owner.snapshot(id)?.session.cwd)
  assert.throws(
    () => owner.fork(id, { ...forkInput, provider: "beta" }),
    /another source point/
  )
  assert.equal(fork.control?.ancestry?.parentId, id)
  owner.submit(forkId, randomUUID(), "Explore this branch")
  await until(() => owner.snapshot(forkId)?.session.status === "running")
  const forkBinding = owner.snapshot(forkId)?.control?.activeBindingId
  assert.ok(forkBinding)
  await finish(forkBinding, "Fork findings")
  assert.equal(
    owner
      .snapshot(id)
      ?.blocks.some(
        (block) => block.type === "text" && block.text === "Fork findings"
      ),
    false
  )

  const mergeId = randomUUID()
  const beforeMerge = sent.length
  await owner.mergeFork(forkId, mergeId)
  await owner.mergeFork(forkId, mergeId)
  assert.equal(
    sent.length,
    beforeMerge,
    "merge-back waits for the next parent turn"
  )
  assert.equal(owner.snapshot(id)?.control?.merges.length, 1)
  owner.submit(id, randomUUID(), "Parent continues while child works")
  assert.match(sent.at(-1)?.text ?? "", /Context|context/)
  assert.equal(owner.snapshot(id)?.control?.merges[0]?.status, "consumed")
  const mergeContext = owner.snapshot(id)?.requests.at(-1)?.context?.[0]
  assert.ok(mergeContext)
  assert.match(readFileSync(mergeContext.file, "utf8"), /Fork findings/)
  assert.doesNotMatch(
    readFileSync(mergeContext.file, "utf8"),
    /Original answer with the decision/
  )
  mcp = await startConversationMcp(owner, async () => ({ content: [{ type: "text", text: "control ran" }] }))
  const credential = mcp.mint(beta.id, id)
  const unauthenticated = await fetch(credential.computerUrl, {
    method: "POST",
    body: "{}",
  })
  assert.equal(unauthenticated.status, 401)
  const revokedCredential = mcp.mint(beta.id, id)
  mcp.revoke(beta.id, id)
  const revoked = await fetch(revokedCredential.computerUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${revokedCredential.token}` },
    body: "{}",
  })
  assert.equal(revoked.status, 401)
  const activeCredential = mcp.mint(beta.id, id)
  const retired = await fetch(activeCredential.computerUrl.replace(/\/computer$/, "/control"), {
    method: "POST",
    headers: { Authorization: `Bearer ${activeCredential.token}` },
    body: "{}",
  })
  assert.equal(retired.status, 405, "the retired control path answers nothing")
  assert.equal(activeCredential.makoUrl, undefined, "a host with no Thread tools hands out no mako server")
  const unserved = await fetch(activeCredential.computerUrl.replace(/\/computer$/, "/mako"), {
    method: "POST",
    headers: { Authorization: `Bearer ${activeCredential.token}` },
    body: "{}",
  })
  assert.equal(unserved.status, 405, "and doesn't answer on its path")
  mcpClient = new Client({ name: "mako-transfer-test", version: "1.0.0" })
  await mcpClient.connect(
    new StreamableHTTPClientTransport(new URL(activeCredential.computerUrl), {
      requestInit: {
        headers: { Authorization: `Bearer ${activeCredential.token}` },
      },
    })
  )
  const listed = await mcpClient.listTools()
  assert.deepEqual(listed.tools.map((tool) => tool.name), ["js", "js_reset"], "a grant reaches only Mako's control tools")
  const ran = await mcpClient.callTool({ name: "js", arguments: { code: "1" } })
  assert.equal(ran.isError, undefined, JSON.stringify(ran))
  assert.throws(() => owner.authorizeAgent(id, randomUUID()), /no longer owns/)
  await finish(beta.id, "Parent work completed")
  const afterGrant = await mcpClient.callTool({ name: "js", arguments: { code: "1" } })
  assert.equal(afterGrant.isError, true, "a grant stops working once its turn ends")

  // A failed activation write must neither dispatch nor replace the working source.
  const durableFailure = command(
    "alpha",
    "Cannot run without a durable activation"
  )
  const commit = LiveJournal.prototype.commit
  const failedWrite = mock.method(
    LiveJournal.prototype,
    "commit",
    function (this: LiveJournal, next: LiveSnapshot, previous?: LiveSnapshot) {
      if (
        next.control?.transfers.some(
          (transfer) =>
            transfer.input.id === durableFailure.id &&
            transfer.state.kind === "accepted"
        )
      )
        throw new Error("Injected activation write failure")
      return commit.call(this, next, previous)
    }
  )
  const beforeFailedWrite = sent.length
  owner.transfer(id, durableFailure)
  await until(
    () => owner.snapshot(id)?.control?.transfers.at(-1)?.state.kind === "failed"
  )
  failedWrite.mock.restore()
  assert.equal(sent.length, beforeFailedWrite)
  assert.equal(owner.snapshot(id)?.session.harness, "beta")
  owner.submit(
    id,
    randomUUID(),
    "Source remains usable after failed journal write"
  )
  await finish(beta.id, "Still usable")

  // A disconnected binding with a valid resume verdict continues through its
  // native session; Mako does not replay that session's own transcript into it.
  const dormant = sessions.get(id)!
  owner.observe({
    type: "live-session",
    session: { ...dormant, connection: "disconnected", status: "failed" },
  })
  const disconnectedReturn = command(
    "alpha",
    "Reconnect using captured history"
  )
  const beforeReconnect = opened.length
  owner.transfer(id, disconnectedReturn)
  await until(
    () => sent.at(-1)?.text.includes(disconnectedReturn.text) === true
  )
  assert.equal(opened.length, beforeReconnect + 1)
  const reconnectTransfer = owner.snapshot(id)?.control?.transfers.at(-1)
  assert.equal(reconnectTransfer?.state.kind, "accepted")
  if (reconnectTransfer?.state.kind === "accepted") {
    assert.ok(reconnectTransfer.state.manifest.fromBlock > 0)
    assert.equal(reconnectTransfer.state.manifest.includesBase, false)
    await finish(reconnectTransfer.state.bindingId, "Reconnected")
  }
  const activeBinding = owner.snapshot(id)!.control!.activeBindingId
  const activeSession = sessions.get(activeBinding)!
  owner.observe({ type: "live-session", session: { ...activeSession, connection: "disconnected", status: "failed" } })
  recordComparison = "unknown"
  const legacyRequest = randomUUID()
  const beforeLegacy = opened.length
  owner.submit(id, legacyRequest, "Reconnect without a historical checkpoint")
  await until(() => sent.at(-1)?.text.includes("Reconnect without a historical checkpoint") === true)
  const legacyTransfer = owner.snapshot(id)!.control!.transfers.at(-1)!
  assert.equal(legacyTransfer.state.kind, "accepted")
  assert.equal(opened.length, beforeLegacy + 1)
  if (legacyTransfer.state.kind === "accepted") {
    assert.equal(legacyTransfer.state.bindingId, activeBinding, "unknown baseline reconnects the same binding")
    assert.equal(legacyTransfer.state.manifest.includesBase, false, "native history is not replayed as a new prompt")
    await finish(activeBinding, "Legacy reconnect complete")
  }
  recordComparison = "same"
  const closingId = randomUUID()
  await owner.start("alpha", root, { conversationId: closingId })
  owner.transfer(closingId, command("slow", "Must never dispatch after close"))
  await until(() => slowStarted)
  const closing = owner.close(closingId)
  const beforeRelease = sent.length
  releaseSlow = true
  await until(() =>
    closed.some((connection) => sessions.get(connection)?.harness === "slow")
  )
  await closing
  assert.equal(sent.length, beforeRelease)
  const retirementId = randomUUID()
  await owner.start("alpha", root, { conversationId: retirementId })
  owner.submit(retirementId, randomUUID(), "Seed retirement race")
  await until(() =>
    sent.some((entry) => entry.text === "Seed retirement race")
  )
  await finish(retirementId, "Seeded")
  await until(
    () =>
      owner
        .snapshot(retirementId)
        ?.requests.every((request) => request.status === "completed") ??
      false
  )
  closeBlockedFor = "alpha"
  const supersededTransfer = command(
    "beta",
    "Must not dispatch after close during source retirement"
  )
  owner.transfer(retirementId, supersededTransfer)
  await until(() => blockedCloseStarted)
  const closeDuringRetirement = owner.close(retirementId)
  releaseBlockedClose?.()
  await closeDuringRetirement
  closeBlockedFor = null
  await until(
    () => owner.snapshot(retirementId)?.session.status === "closed"
  )
  assert.equal(
    sent.some((entry) => entry.text.includes(supersededTransfer.text)),
    false,
    "close during source retirement cannot resurrect and dispatch a transfer"
  )
  const idleForkId = randomUUID()
  owner.fork(id, { ...forkInput, id: idleForkId })
  // A child Delegate made before it was retired, and its parent's list of children, as journals from then hold them.
  const parentRequest = owner.snapshot(id)?.requests.findLast((candidate) => candidate.status === "completed")?.id
  assert.ok(parentRequest)
  const delegated = randomUUID()
  await owner.start("alpha", root, { conversationId: delegated })
  await until(() => owner.snapshot(delegated)?.session.status === "ready")
  owner.submit(delegated, delegated, `Old delegated task ${delegated}`)
  await until(() => owner.snapshot(delegated)?.session.status === "running")
  await finish(delegated, "The old child found the guard")
  await until(() => owner.snapshot(delegated)?.requests.every((candidate) => candidate.status === "completed") === true)
  const count = sent.length
  await owner.stop()
  const storedControl = (conversation: string) => {
    const db = new DatabaseSync(join(root, `${conversation}.sqlite`))
    try {
      return JSON.parse(z.object({ value: z.string() }).parse(db.prepare("SELECT value FROM metadata WHERE id=1").get()).value).control
    } finally {
      db.close()
    }
  }
  /** The control fields Delegate wrote, which this build no longer has. */
  interface DelegateFields {
    ancestry?: { kind: "delegation"; parentId: string; sourceRevision: number; point: string }
    children?: Array<{ id: string; parentRequestId: string; provider: string; task: string; status: "completed"; delivery: "pending"; deliveryId: string }>
  }
  const addToControl = (conversation: string, fields: DelegateFields) => {
    const db = new DatabaseSync(join(root, `${conversation}.sqlite`))
    try {
      const row = z.object({ value: z.string() }).parse(db.prepare("SELECT value FROM metadata WHERE id=1").get())
      const metadata = JSON.parse(row.value)
      db.prepare("UPDATE metadata SET value = ? WHERE id=1").run(JSON.stringify({ ...metadata, control: { ...metadata.control, ...fields } }))
    } finally {
      db.close()
    }
  }
  addToControl(delegated, { ancestry: { kind: "delegation", parentId: id, sourceRevision: 1, point: parentRequest } })
  addToControl(id, {
    children: [{ id: delegated, parentRequestId: parentRequest, provider: "alpha", task: `Old delegated task ${delegated}`, status: "completed", delivery: "pending", deliveryId: randomUUID() }],
  })
  owner = createOwner()
  assert.equal(owner.snapshot(closingId)?.session.status, "closed")
  assert.equal(owner.snapshot(idleForkId)?.session.status, "ready")
  const recovered = owner.snapshot(id)
  assert.equal(recovered?.session.connection, "disconnected")
  assert.deepEqual(owner.snapshot(delegated)?.control?.ancestry, { kind: "fork", parentId: id, sourceRevision: 1, point: parentRequest }, "a child Delegate made reads as a fork of its parent")
  assert.equal(recovered?.control && "children" in recovered.control, false, "a parent's old list of children isn't read")
  assert.equal(sent.length, count, "recovering a Delegate journal runs nothing")
  assert.deepEqual(
    recovered?.control?.bindings.map((binding) => binding.provider).sort(),
    ["alpha", "beta"],
    "native resume reuses provider provenance instead of adding a duplicate binding"
  )
  owner.transfer(id, request)
  assert.equal(
    sent.length,
    count,
    "recovery of accepted receipt never repeats provider execution"
  )
  assert.ok(
    events.some((event) => event.type === "live-batch" && event.batch.control)
  )
  owner.submit(id, randomUUID(), "Carry on after the upgrade")
  await until(() => sent.at(-1)?.text.includes("Carry on after the upgrade") === true)
  await finish(owner.snapshot(id)!.control!.activeBindingId, "Carried on")
  await until(() => owner.snapshot(id)?.session.status === "ready")
  assert.equal(sent.slice(count).some((dispatch) => dispatch.text.includes(delegated)), false, "nothing delivers an old child's result")
  assert.equal("children" in storedControl(id), false, "the parent's next write drops its old list of children")
  const retainedId = randomUUID()
  await owner.start("alpha", root, { conversationId: retainedId })
  await until(() => owner.snapshot(retainedId)?.session.status === "ready")
  owner.submit(retainedId, randomUUID(), "Busy attachment source")
  const attachmentPath = join(root, "transient-attachment.txt")
  writeFileSync(attachmentPath, "durable attachment bytes")
  const attachments = [
    {
      name: "transient-attachment.txt",
      mimeType: "text/plain",
      size: 24,
      path: attachmentPath,
    },
  ]
  const queuedId = randomUUID()
  owner.submit(retainedId, queuedId, "Queued attachment", attachments)
  unlinkSync(attachmentPath)
  owner.submit(retainedId, queuedId, "Queued attachment", attachments)
  await finish(retainedId, "Ready for next request")
  await until(
    () =>
      owner
        .snapshot(retainedId)
        ?.requests.some(
          (request) =>
            request.id === queuedId && request.status === "dispatching"
        ) ?? false
  )
  assert.equal(
    readFileSync(sent.at(-1)!.attachments[0]!.path!, "utf8"),
    "durable attachment bytes"
  )
  writeFileSync(attachmentPath, "durable transfer bytes")
  const retainedTransfer = {
    ...command("beta", "Queued transfer attachment"),
    attachments,
  }
  owner.transfer(retainedId, retainedTransfer)
  unlinkSync(attachmentPath)
  owner.transfer(retainedId, retainedTransfer)
  await finish(retainedId, "Ready to transfer")
  await until(
    () =>
      owner.snapshot(retainedId)?.session.harness === "beta" &&
      owner.snapshot(retainedId)?.session.status === "running"
  )
  assert.equal(
    readFileSync(sent.at(-1)!.attachments[0]!.path!, "utf8"),
    "durable transfer bytes"
  )

  const exactId = randomUUID()
  await owner.start("alpha", root, { conversationId: exactId })
  await until(() => owner.snapshot(exactId)?.session.status === "ready")
  const firstBinding = owner.snapshot(exactId)!.control!.activeBindingId
  const exactRequest = randomUUID()
  owner.continueBinding(exactId, firstBinding, exactRequest, "Exact native message")
  owner.continueBinding(exactId, firstBinding, exactRequest, "Exact native message")
  await until(() => sent.some((item) => item.text === "Exact native message"))
  assert.equal(sent.filter((item) => item.text === "Exact native message").length, 1)
  await finish(firstBinding, "Exact message complete")
  owner.transfer(exactId, command("beta", "Switch away"))
  await until(() => owner.snapshot(exactId)?.session.harness === "beta" && owner.snapshot(exactId)?.session.status === "running")
  await finish(owner.snapshot(exactId)!.control!.activeBindingId, "Switched away")
  recordComparison = "moved"
  owner.transfer(exactId, command("alpha", "Make another alpha session"))
  await until(() => owner.snapshot(exactId)?.session.harness === "alpha" && owner.snapshot(exactId)?.session.status === "running")
  const secondBinding = owner.snapshot(exactId)!.control!.activeBindingId
  assert.notEqual(firstBinding, secondBinding)
  await finish(secondBinding, "Second alpha complete")
  await owner.stop()
  owner = createOwner()
  const historicalRequest = randomUUID()
  owner.continueBinding(exactId, firstBinding, historicalRequest, "Continue the first alpha", [], { model: "new-model" })
  owner.continueBinding(exactId, firstBinding, historicalRequest, "Continue the first alpha", [], { model: "new-model" })
  await until(() => sent.at(-1)?.text.includes("Continue the first alpha") === true)
  assert.equal(owner.snapshot(exactId)!.control!.activeBindingId, firstBinding, "cold continuation selects the exact historical binding of the same provider")
  assert.equal(sent.filter((item) => item.text.includes("Continue the first alpha")).length, 1)
  owner.continueBinding(exactId, firstBinding, historicalRequest, "Continue the first alpha", [], { model: "new-model" })
  assert.throws(() => owner.continueBinding(exactId, secondBinding, historicalRequest, "Continue the first alpha", [], { model: "new-model" }), /different content/)
  await finish(firstBinding, "Historical continuation complete")
  await owner.stop()
  owner = createOwner()
  const coldRequest = randomUUID()
  owner.continueBinding(exactId, firstBinding, coldRequest, "Cold current binding")
  owner.continueBinding(exactId, firstBinding, coldRequest, "Cold current binding")
  await until(() => sent.at(-1)?.text.includes("Cold current binding") === true)
  owner.continueBinding(exactId, firstBinding, coldRequest, "Cold current binding")
  assert.equal(sent.filter((item) => item.text.includes("Cold current binding")).length, 1, "cold current-binding retries retain their command fingerprint")

  // A run the account started switches harness at its access tier: the new harness's own mode at it (`childMode`).
  const tiered = randomUUID()
  await owner.start("alpha", root, { conversationId: tiered })
  await until(() => owner.snapshot(tiered)?.session.status === "ready")
  const atAccess = command("beta", "Go on in beta")
  atAccess.access = "auto"
  const before = openedModes.length
  owner.transfer(tiered, atAccess)
  await until(() => openedModes.length > before)
  assert.equal(openedModes.at(-1), "access:auto", "a transfer at an access tier, with no mode named, starts its harness in that tier's mode")

  console.log(
    "Transfers verified: stable identity, exact attachments, A→B→A delta, duplicate receipts, late events, busy ordering, startup refusal, close-during-start, lazy forks, merge-back, control grant authorization, journals from the retired Delegate flow read as forks, and restart recovery"
  )
} finally {
  await mcpClient?.close()
  await mcp?.close()
  await owner.stop()
  observerMemory.close()
  memory.close()
  rmSync(root, { recursive: true, force: true })
}
