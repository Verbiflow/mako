// A message the person sends into a running turn goes in through the harness's own steer on every harness, read at
// the agent's next step: the turn, its running command and any approval it waits on stay as they are. Its receipt
// says `accepted` only once the harness took it, a refusal comes back as one, and a harness that holds a steer (Cursor
// through a subagent) is never sent the words a second way. Stopping the turn for a message is the person's explicit
// "interrupt and send". A steer sent while the turn is still starting waits on its receipt and goes in once the run
// starts. Before, Claude Code, OpenCode, Grok and Devin stopped the turn for every person's steer (13 of 13 on Claude
// in three days), killing the command it ran, and Cursor stopped it after a second while its own steer was still
// pending, so the words could land twice.
import assert from "node:assert/strict"
import { withHostClient } from "@mako/host/base/host-client"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { LiveActionInput } from "@mako/host/contracts/live-actions"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver, ProviderSteerResult } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { RuntimeThreads } from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { gatewayHostCalls, sendWithRepeats } from "@mako/host/contracts/gateway-host-calls"
import { decodeRuntimeValue, encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import type { LiveAction } from "@mako/host/contracts/live-actions"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { installAntigravity } from "@mako/host/harnesses/antigravity/index"
import { installClaude } from "@mako/host/harnesses/claude/index"
import { installCodex } from "@mako/host/harnesses/codex/index"
import { installCursor } from "@mako/host/harnesses/cursor/index"
import { installDevin } from "@mako/host/harnesses/devin/index"
import { installGrok } from "@mako/host/harnesses/grok/index"
import { installOpenCode } from "@mako/host/harnesses/opencode/index"

const root = mkdtempSync(join(tmpdir(), "mako-steer-landing-"))

/** A fixture turn ends only when Mako stops it; this is the hang guard on a wait that should end long before. */
const HELD_MS = 5_000

interface World {
  owner: LiveConversations
  id: string
  first: string
  /** Each prompt the harness was sent. */
  prompts: { text: string }[]
  steers: string[]
  cancels: number
  /** What the harness's own steer answers, and when. */
  answer: PromiseWithResolvers<ProviderSteerResult>
  /** Lets the first turn's run start, for a world made with `starts: "held"`. */
  start(): void
  /** Ends the running turn as its harness would, by itself. */
  end(): void
  running(): Promise<void>
  close(): Promise<void>
}

async function world(provider: string, name: string, starts: "at once" | "held" = "at once"): Promise<World> {
  const id = randomUUID(), first = randomUUID()
  const prompts: World["prompts"] = []
  const steers: string[] = []
  const answer = Promise.withResolvers<ProviderSteerResult>()
  const gate = Promise.withResolvers<void>()
  if (starts === "at once") gate.resolve()
  let state: LiveSessionState
  let owner: LiveConversations
  let cancels = 0
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    resume: fixtureResume(),
    steering: { kind: "supported", hears: "at its next step", lands: "step", answersOnEnd: true, via: "Injected driver fixture", steer: async (_id, input) => {
      steers.push(input.text)
      return answer.promise
    } },
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider, available: () => true,
    async start(cwd, options) {
      state = { id: options.conversationId, harness: provider, cwd, nativeId: "fixture", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
      return state
    },
    async prompt(_id, text, _attachments, _settings, dispatch) {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      prompts.push({ text })
      // A turn whose run hasn't started: its harness hasn't taken the prompt yet (a checkpoint, a launch).
      await gate.promise
      state = { ...state, status: "running", nativeRunId: randomUUID() }
      owner.observe({ type: "live-session", session: state })
    },
    async cancel() {
      cancels++
      await delay(20)
      state = { ...state, status: "ready", lastStop: "cancelled" }
      owner.observe({ type: "live-session", session: state })
      // A harness that holds steers answers each when its run ends.
      answer.resolve({ kind: "not-accepted", reason: "Cursor didn't take it into this turn, so it goes as the next message." })
    },
    async permission() {}, async setMode() {}, close() {},
  }
  owner = new LiveConversations({ root: join(root, name), appPath: root, driver: () => driver, history: async () => null, emit: () => {} })
  await owner.start(provider, root, { conversationId: id })
  for (let i = 0; owner.snapshot(id)?.session.connection !== "connected" && i < 100; i++) await delay(5)
  owner.submit(id, first, "build the importer")
  return {
    owner, id, first, prompts, steers, answer,
    get cancels() { return cancels },
    start: () => gate.resolve(),
    end() {
      state = { ...state, status: "ready", lastStop: "end_turn" }
      owner.observe({ type: "live-session", session: state })
    },
    async running() {
      for (let i = 0; owner.snapshot(id)?.requests.find((request) => request.id === first)?.nativeRun === undefined && i < 200; i++) await delay(5)
      // The turn is in a command the agent won't see the end of before the steer.
      owner.observe({ type: "live-update", id, update: { kind: "tool", id: "build", title: "npm run build", status: "running" } })
    },
    async close() { gate.resolve(); answer.resolve({ kind: "accepted" }); await owner.stop() },
  }
}

async function until(what: string, test: () => boolean): Promise<void> {
  const by = performance.now() + HELD_MS
  while (!test()) {
    if (performance.now() > by) throw new Error(`${what}: still waiting after ${HELD_MS / 1_000} s`)
    await delay(5)
  }
}

/** Whether `work` is still unsettled after `ms`. */
async function pending(work: Promise<unknown>, ms = 100): Promise<boolean> {
  return Promise.race([work.then(() => false, () => false), delay(ms).then(() => true)])
}

try {
  // On every harness, by its real driver's declaration: the person's steer goes through the harness's own steer and
  // its receipt waits for the harness to take it. Nothing stops the turn.
  const declared = sealedDrivers([installAntigravity, installClaude, installCodex, installCursor, installDevin, installGrok, installOpenCode])
  assert.equal(declared.size, 7)
  for (const [provider, driver] of declared) {
    assert.equal(driver.steering.kind, "supported", `${provider} takes a message into its running turn`)
    assert.ok(driver.steering.kind === "supported" && !("landing" in driver.steering), `${provider} declares no landing that stops the turn`)
    const w = await world(provider, `native-${provider}`)
    try {
      await w.running()
      const queued = randomUUID()
      assert.equal(w.owner.submit(w.id, queued, "after this turn").status, "queued", `${provider}: a message mid-turn queues`)
      const receipt = w.owner.act(w.id, { kind: "steer", id: randomUUID(), requestId: w.first, text: "into this turn", attachments: [] })
      assert.ok(await pending(receipt), `${provider}: the receipt waits for the harness to take it`)
      assert.deepEqual(w.steers, ["into this turn"], `${provider}: the harness's own steer carries it`)
      w.answer.resolve({ kind: "accepted" })
      assert.equal((await receipt).state.kind, "accepted", `${provider}: taken`)
      assert.equal(w.cancels, 0, `${provider}: the turn and its command go on`)
      assert.equal(w.prompts.length, 1, `${provider}: nothing goes as a message of its own`)
      assert.equal(w.owner.snapshot(w.id)!.blocks.filter((block) => block.type === "user" && block.text === "into this turn").length, 1, `${provider}: the words show once, in the turn`)
    } finally { await w.close() }
  }
  console.log("PASS: native: on all seven harnesses the person's steer goes into the running turn, accepted once the harness takes it")

  {
    const w = await world("claude", "late-answer")
    try {
      await w.running()
      const input = { kind: "steer" as const, id: randomUUID(), requestId: w.first, text: "check the parser", attachments: [] }
      const pending = w.owner.act(w.id, input)
      await until("the steer reaching the driver", () => w.steers.length === 1)
      w.end()
      w.answer.reject(new Error("Turn ended without confirming delivery"))
      assert.equal((await pending).state.kind, "uncertain")
      assert.equal((await w.owner.act(w.id, input)).state.kind, "uncertain")
      assert.deepEqual(w.steers, [input.text], "reading the receipt never sends again")
      assert.equal(w.prompts.length, 1)
    } finally { await w.close() }
  }

  // The desk may still see the running turn after its end reached the host. Its saved run ID is history.
  {
    const w = await world("codex", "ended")
    try {
      await w.running()
      w.end()
      const input = { kind: "steer" as const, id: randomUUID(), requestId: w.first, text: "check the parser", attachments: [] }
      await assert.rejects(w.owner.act(w.id, input), /no longer running/)
      assert.deepEqual(w.steers, [], "no steer goes to a finished run")
    } finally { await w.close() }
  }

  console.log("PASS: no replay after an uncertain steer and no delivery to a finished turn")

  // A refusal comes back as one, and a queued message steered goes back in line, visibly.
  {
    const w = await world("grok", "refused")
    try {
      await w.running()
      const queued = randomUUID()
      w.owner.submit(w.id, queued, "use the parser")
      setTimeout(() => w.answer.resolve({ kind: "not-accepted", reason: "The agent did not take the message" }), 20)
      const receipt = await w.owner.act(w.id, { kind: "steer-queued", id: randomUUID(), requestId: w.first, queuedRequestId: queued, text: "use the parser", attachments: [] })
      assert.equal(receipt.state.kind, "not-accepted")
      assert.equal(w.owner.snapshot(w.id)!.requests.find((request) => request.id === queued)?.status, "queued", "the refused message is back in the queue")
      assert.equal(w.cancels, 0)
    } finally { await w.close() }
  }
  console.log("PASS: refused: the receipt says so and a queued message steered goes back in line")

  // The person's case: Cursor holds a steer while its agent is in a step it won't leave (a subagent). Nothing goes a
  // second way while it does; Stop ends the run, Cursor answers that it never took it, and the words go once, next.
  for (const kind of ["steer", "steer-queued"] as const) {
    const w = await world("cursor", `held-${kind}`)
    try {
      await w.running()
      const words = "the code is the truth"
      const queuedId = randomUUID()
      if (kind === "steer-queued") w.owner.submit(w.id, queuedId, words)
      const input: LiveActionInput = kind === "steer"
        ? { kind, id: randomUUID(), requestId: w.first, text: words, attachments: [] }
        : { kind, id: randomUUID(), requestId: w.first, queuedRequestId: queuedId, text: words, attachments: [] }
      const receipt = w.owner.act(w.id, input)
      assert.ok(await pending(receipt, 1_500), "the receipt waits for Cursor's own answer, well past the second that used to stop the turn")
      assert.equal(w.cancels, 0, "the turn isn't stopped for it")
      assert.equal(w.prompts.length, 1, "and the words aren't sent a second way while Cursor holds them")
      await w.owner.cancelCurrent(w.id, w.first)
      const settled = await receipt
      assert.equal(settled.state.kind, "not-accepted", "Cursor answered that the run ended before it took the words")
      // A queued message steered goes back in line and on as the next message; a fresh steer's refusal goes back to the
      // window, which sends it as the next message (`attemptSteer`).
      if (kind === "steer-queued") await until("the refused message to go next", () => w.prompts.length === 2)
      await delay(50)
      assert.deepEqual(w.prompts.slice(1).map((prompt) => prompt.text.endsWith(words)), kind === "steer-queued" ? [true] : [], "the words go once")
    } finally { await w.close() }
  }
  console.log("PASS: held: a steer Cursor holds is never sent twice; refused at the run's end, it goes once, next")

  // The person's explicit "interrupt and send": the turn stops and the words go next, ahead of what was queued, with
  // the stopped turn's account. The harness's own steer isn't used.
  {
    const w = await world("claude", "interrupt")
    try {
      await w.running()
      const later = randomUUID()
      w.owner.submit(w.id, later, "and then the tests")
      const words = "stop, use the existing parser"
      const input: LiveActionInput = { kind: "steer", id: randomUUID(), requestId: w.first, text: words, attachments: [{ name: "note.txt", mimeType: "text/plain", data: "bm90ZQ==" }], interrupt: true }
      const receipt = await withHostClient("gateway:desktop:fixture", () => w.owner.act(w.id, input))
      assert.ok(!JSON.stringify([receipt, w.owner.snapshot(w.id)]).includes("bm90ZQ=="), "the attachment's bytes stay in its file")
      assert.equal(receipt.state.kind, "accepted")
      assert.deepEqual(w.steers, [], "the harness's own steer isn't used")
      await until("the message reaching the agent", () => w.prompts.length === 2)
      assert.equal(w.cancels, 1, "it reached the agent through Mako's stop")
      const text = w.prompts[1]!.text
      assert.ok(text.endsWith(words), "the stopped turn's next message is the person's")
      assert.match(text, /Mako stopped your turn so you read it at once/)
      assert.match(text, /These calls never returned a result[^]*- npm run build/, "the account names the call the stop cut off")
      const requests = w.owner.snapshot(w.id)!.requests
      assert.equal(requests.find((request) => request.id === w.first)?.interruption?.reason, "steered")
      assert.deepEqual(requests.filter((request) => request.id !== w.first).map((request) => [request.id, request.status]), [[input.id, "dispatching"], [later, "queued"]],
        "it goes first; what was queued keeps its place after it")
      assert.equal((await w.owner.act(w.id, input)).state.kind, "accepted", "a retry finds the receipt")
      await delay(30)
      assert.equal(w.prompts.length, 2, "and sends nothing twice")
    } finally { await w.close() }
  }
  console.log("PASS: interrupt and send: the turn stops and the person's words go next, once")

  // A steer sent while the turn is still starting waits on its receipt and goes in as soon as the run starts.
  {
    const w = await world("codex", "parked", "held")
    try {
      await until("the first message to be dispatching", () => w.owner.snapshot(w.id)?.requests.find((request) => request.id === w.first)?.status === "dispatching")
      const receipt = w.owner.act(w.id, { kind: "steer", id: randomUUID(), requestId: w.first, text: "also the docs", attachments: [] })
      assert.ok(await pending(receipt), "it waits for the run")
      assert.deepEqual(w.steers, [], "nothing goes before the run starts")
      const later = randomUUID()
      assert.equal(w.owner.submit(w.id, later, "afterwards").status, "queued", "a parked steer holds nothing else back")
      w.start()
      await until("the parked steer to go in", () => w.steers.length === 1)
      w.answer.resolve({ kind: "accepted" })
      assert.equal((await receipt).state.kind, "accepted")
      assert.equal(w.prompts.length, 1, "it went into the turn, not as a message of its own")
    } finally { await w.close() }
  }
  {
    const w = await world("codex", "parked-ended", "held")
    try {
      await until("the first message to be dispatching", () => w.owner.snapshot(w.id)?.requests.find((request) => request.id === w.first)?.status === "dispatching")
      const receipt = w.owner.act(w.id, { kind: "steer", id: randomUUID(), requestId: w.first, text: "also the docs", attachments: [] })
      assert.ok(await pending(receipt))
      await w.owner.cancelCurrent(w.id, w.first)
      w.start()
      const settled = await receipt
      assert.equal(settled.state.kind, "not-accepted", "a turn stopped before it ran refuses the steer, which the window sends next")
      assert.deepEqual(w.steers, [])
    } finally { await w.close() }
  }
  console.log("PASS: starting: a steer sent before the run starts goes in once it does, and is refused if the turn ends first")

  // A steer sent while the agent waits on the person's approval waits too, and goes in once the card is answered: it
  // never cancels the card, whatever the harness would do with a message sent then.
  {
    const w = await world("devin", "approval")
    try {
      await w.running()
      const binding = w.owner.snapshot(w.id)!.control!.activeBindingId
      w.owner.observe({ type: "live-permission", request: { id: "card", observationId: "card-seen", sessionId: binding, title: "Allow npm run build?", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } })
      await until("the card to show", () => w.owner.snapshot(w.id)!.permissions.some((permission) => permission.title === "Allow npm run build?" && !permission.gone))
      const receipt = w.owner.act(w.id, { kind: "steer", id: randomUUID(), requestId: w.first, text: "use the existing parser", attachments: [] })
      assert.ok(await pending(receipt, 300), "it waits while the card is open")
      assert.deepEqual(w.steers, [], "nothing reaches the harness while it asks")
      assert.ok(w.owner.snapshot(w.id)!.permissions.some((permission) => permission.title === "Allow npm run build?" && !permission.gone), "the card is still open")
      w.owner.observe({ type: "live-permission-ended", id: binding, requestId: "card", observationId: "card-seen", source: "native-resolution" })
      await until("the steer to go in once the card is answered", () => w.steers.length === 1)
      w.answer.resolve({ kind: "accepted" })
      assert.equal((await receipt).state.kind, "accepted")
      assert.equal(w.cancels, 0)
    } finally { await w.close() }
  }
  console.log("PASS: approval: a steer sent while a card is open waits for its answer and never cancels it")

  // On a cloud Thread, as the Mac calls its machine: through the gateway to the machine's host.
  {
    const w = await world("cursor", "cloud")
    const gateway = createFakeGateway()
    const runtimeId = "m-0123456789abcdef.g1", threadId = "t-00000000000000c1"
    const served = await serveHostThroughGateway(await gateway.connectRuntime(), {
      runtimeId, build: "test", threads: new RuntimeThreads(),
      invoke: async (channel, args) => {
        if (channel !== "mako:live-steer-queued") return JSON.stringify(null)
        // SAFETY: the only `mako:live-steer-queued` call is this test's own below, which sends a conversation and a steer.
        const [id, input] = args as [string, LiveActionInput]
        return encodeRuntimeValue(await w.owner.act(id, input))
      },
    })
    try {
      await gateway.assign(threadId, runtimeId)
      await w.running()
      const queuedId = randomUUID()
      w.owner.submit(w.id, queuedId, "the code is the truth")
      const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId: randomUUID() })
      const input: LiveActionInput = { kind: "steer-queued", id: randomUUID(), requestId: w.first, queuedRequestId: queuedId, text: "the code is the truth", attachments: [] }
      setTimeout(() => w.answer.resolve({ kind: "accepted" }), 50)
      const call = gatewayHostCalls(client, { threadId, actor: { kind: "client", client: "desktop", deviceId: randomUUID() } }).call("mako:live-steer-queued", [w.id, input])
      // SAFETY: the machine's host answered `act`, a `LiveAction`, encoded as it encodes every value.
      const receipt = decodeRuntimeValue(await sendWithRepeats("mako:live-steer-queued", call, { threadId })) as LiveAction
      assert.equal(receipt.state.kind, "accepted")
      assert.deepEqual(w.steers, ["the code is the truth"])
      assert.equal(w.cancels, 0)
    } finally { served.close(); await w.close() }
  }
  console.log("PASS: cloud: the Mac's steer through the gateway goes into the machine's turn")

  // An agent's steer goes natively too, as it always did.
  {
    const w = await world("claude", "agent")
    try {
      await w.running()
      setTimeout(() => w.answer.resolve({ kind: "accepted" }), 10)
      const receipt = await w.owner.act(w.id, { kind: "steer", id: randomUUID(), requestId: w.first, text: "also the docs", attachments: [] }, "native")
      assert.equal(receipt.state.kind, "accepted")
      assert.deepEqual(w.steers, ["also the docs"])
      assert.equal(w.cancels, 0)
    } finally { await w.close() }
  }
  console.log("PASS: an agent's steer goes natively")
} finally {
  rmSync(root, { recursive: true, force: true })
}
