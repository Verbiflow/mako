import { ApexMailSchema } from "@mako/protocol/apex-mail"
import type { ApiRunBound } from "@mako/protocol/device-runs"
import type { AccountApex, MailAccount } from "@mako/host/conversations/apex-mail"
import { turnKey } from "@mako/host/conversations/api-runs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { mock } from "node:test"
import { z } from "zod"
import { PROTOCOL_VERSION, problem, serveRuntime, type Actor, type ClientSession, type Json, type ServedRuntime } from "@mako/protocol"
import { createFakeGateway, type FakeGateway } from "@mako/protocol/fake-gateway"
import { unwatchedWork } from "@mako/host/base/event-loop"
import type { AccessTier } from "@mako/host/contracts/access"
import { listedUnderApex, ORCHESTRATION_VERSION, PlacedRulesSchema, type AgentCaller, type AgentRefused, type AgentsNoticed, type AgentsNoticeInput, type AgentsPlaced, type AgentsPlaceInput, type ThreadParent } from "@mako/host/contracts/agents"
import type { AgentsMoveResult, AgentsReadResult, AgentsSendResult, AgentsStarted, AgentsStartInput, AgentsStartResult, AgentsStopResult } from "@mako/host/contracts/agent-tools"
import { gatewayHostCalls, sendWithRepeats } from "@mako/host/contracts/gateway-host-calls"
import { RuntimeDisconnectedError, ThreadFencedError } from "@mako/host/contracts/host-connection"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { OUTBOX_JOB, type PlaceDevice, type PlaceLink } from "@mako/host/conversations/agent-places"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { registerAgentTools, AgentAnswerSchema, declareAgentMethods, type AgentCallTrust } from "@mako/host/conversations/agent-tools"
import { hostAgentCallTrust, machineAgentCallTrust } from "@mako/host/control/machine-agent-calls"
import { MachineRunner } from "@mako/host/control/machine-runner"
import { machineDevicesPath } from "@mako/protocol/device-control"
import { FROM_AGENTS } from "@mako/host/conversations/agent-wakes"
import { remoteKey } from "@mako/host/conversations/placed-checkouts"
import type { FolderSource, PlaceProject } from "@mako/host/contracts/place-checkout"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import { HostMethods } from "@mako/host/transport/methods"
import { AgentsWorld, type Script, type WorldOptions } from "./lib/agents-world.ts"
import { recordedCatalog } from "./model-catalogs.ts"
import { ReportedSessionSchema, type ListedSession } from "@mako/protocol/thread-listing"
import { listedFins } from "@mako/host/contracts/children"
import { listedApexOf, listedSummary } from "@mako/host/contracts/listed-conversations"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { conversationShown, ownedSessions, sessionOrderIn } from "@mako/host/conversations/session-report"
import { readLocalThreads } from "@mako/host/threads/thread-index-sources"
import { ThreadIndex } from "@mako/host/threads/thread-index"
import { PLACED_ACCOUNT_CHANGED, ThreadStore } from "@mako/host/threads/store"
import { namedUuid } from "@mako/host/conversations/cloud-moves"
import { DatabaseSync } from "node:sqlite"
import { acpStore } from "../src/state/acp-state.ts"
import { finOpening, threadChildren } from "../src/state/apex-fins.ts"
import { childStateOf } from "@mako/host/contracts/children"
import { listLive } from "../src/state/live-recovery.ts"

/**
 * Fins placed on another device (`npm run test:fins-placed`): two hosts, each a real Thread store, live conversations
 * and engine with scripted harnesses, reaching each other's host calls through the protocol's gateway as two device
 * runtimes of one account. An Apex on one starts a Fin with `place: device:<name>` on the other: the name resolved, the
 * place asked what it offers, the start settled by its op, the Fin's edge on its own device naming its Apex on the
 * other, and its result waking that Apex once through a notice. Then what can go wrong between two machines: the
 * Apex's device off while the Fin finishes, a host restarted with a notice unsent, a notice sent twice, one from a
 * stale owner, a place that is offline, too old, full, or names nobody, a project with no remote; and the Apex's
 * operations on its Fin routed to the Fin's device.
 */

/**
 * The host from one tree. A tsconfig that maps only `@mako/host/contracts/*` to the source (tsconfig.app.json) loads the
 * rest of the host from dist beside it: the contracts' errors this file's link throws are then another copy's to the
 * host that reads them, which matches none by instanceof, and an offline device reads as a dropped connection.
 */
const tree = (specifier: string) => dirname(dirname(fileURLToPath(import.meta.resolve(specifier))))
assert.equal(tree("@mako/host/contracts/host-connection"), tree("@mako/host/conversations/agent-places"),
  "the host's contracts and conversations load from different trees: run this as npm run test:fins-placed does, with plain tsx")
const root = mkdtempSync(join(tmpdir(), "mako-fins-placed-"))
const REMOTE = "git@github.com:acme/app.git"
const LegacyPeerSchema = z.object({ to: z.string(), text: z.string() })
/** What a placement carries of its rules, read from the call as it left. */
const PlacementRulesSchema = z.object({ rules: PlacedRulesSchema })
/** What a placement carries of its API run's binding, read from the call as it left. */
const PlacementBoundSchema = z.object({ bound: z.unknown() })

interface Device {
  id: string
  name: string
  world: AgentsWorld
  /** Its host's method table, as a call through its socket or the gateway reaches it. */
  methods: HostMethods
  /** Its runtime joins the gateway: its host calls answer. */
  online(): Promise<void>
  /** Its runtime leaves, as a closed lid's does: calls to it find nobody. */
  offline(): void
  close(): Promise<void>
}

/** The account: its gateway and its devices, as each device's link lists them. */
interface Account {
  gateway: FakeGateway
  devices: Device[]
  /** Calls whose answer the network loses once, by channel: the device does what was asked, and its caller never hears. */
  lose: Set<string>
  /** Calls the network loses once on their way, by channel: the device never hears them, and its caller can't tell. */
  drop: Set<string>
  /** Calls a device's link answers as the gateway answers a call for a cloud Thread a return ended, by channel, once. */
  fence: Set<string>
  /** Calls held on their way once, by channel, until the promise settles; `held` names those waiting there. */
  delay: Map<string, Promise<void>>
  held: Set<string>
  /** Every call that left, with what it carried, as a replay would find it. */
  sent: { channel: string; args: readonly Json[] }[]
  /** The devices whose person turned on Accept API runs, by ID, as the account lists them. */
  apiRuns: Set<string>
  /** The account's API runs, by their lead's Thread: what binds each tree, and the run's own access. */
  runs: Map<string, { bound: { key: string; name: string; places: string[] }; access: AccessTier }>
  /** The account can't be read for its runs. */
  runsDown?: boolean
  /** A gateway from before the account kept its runs' bindings for devices to check. */
  runsUnserved?: boolean
}

function linkOf(account: Account, self: string): PlaceLink {
  let session: Promise<ClientSession> | undefined
  const actor: Actor = { kind: "client", client: "desktop", deviceId: self }
  return {
    self: async () => self,
    devices: async (): Promise<PlaceDevice[]> => account.devices.map((device) => ({ id: device.id, name: device.name, platform: "macOS 26", apiRuns: account.apiRuns.has(device.id) })),
    call: async (target, channel, args) => {
      assert.equal(target.kind, "device")
      const runtime = `d-${target.kind === "device" ? target.device : ""}`
      session ??= account.gateway.connectClient(actor)
      const delayed = account.delay.get(channel)
      if (delayed) {
        account.delay.delete(channel)
        account.held.add(channel)
        await delayed
        account.held.delete(channel)
      }
      if (account.drop.delete(channel)) throw new RuntimeDisconnectedError(true)
      if (account.fence.delete(channel)) throw new ThreadFencedError("This Thread is archived: restore it to work in it again")
      account.sent.push({ channel, args })
      const send = gatewayHostCalls(await session, { runtimeId: runtime, actor }).call(channel, args)
      const answer = decodeRuntimeValue(await sendWithRepeats(channel, send, { runtime }))
      if (account.lose.delete(channel)) throw new RuntimeDisconnectedError(true)
      return answer
    },
  }
}

async function device(account: Account, name: string, script: Script, options: Partial<WorldOptions> = {}, trust?: AgentCallTrust): Promise<Device> {
  const id = randomUUID()
  const world = new AgentsWorld({
    root: join(root, `${name}-${id.slice(0, 8)}`),
    script,
    noRoomWatch: true,
    away: linkOf(account, id),
    remoteOf: async () => REMOTE,
    checkoutOf: async (remote) => (remoteKey(remote) === remoteKey(REMOTE) ? { folder: world.root } : { refused: "git clone failed (not found)" }),
    ...options,
  })
  // The host's own method table, with the schemas a real host checks each call's arguments by.
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  // A real host always holds another device's calls to its grants: here each is allowed unless the case says otherwise.
  declareAgentMethods(methods, () => world.agents, trust ?? (async () => undefined))
  let served: ServedRuntime | undefined
  const made: Device = {
    id,
    name,
    world,
    methods,
    online: async () => {
      served = await serveHostThroughGateway(await account.gateway.connectRuntime(), { runtimeId: `d-${id}`, build: "test", invoke: (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId) })
    },
    offline: () => {
      served?.close()
      served = undefined
    },
    close: async () => {
      served?.close()
      await world.close()
    },
  }
  account.devices.push(made)
  await made.online()
  return made
}

function account(): Account {
  return { gateway: createFakeGateway(), devices: [], lose: new Set(), drop: new Set(), fence: new Set(), delay: new Map(), held: new Set(), sent: [], apiRuns: new Set(), runs: new Map() }
}

function started(answer: AgentsStartResult): AgentsStarted {
  assert.ok(!("refused" in answer), JSON.stringify(answer))
  return answer
}

function placedOk(answer: AgentsPlaced | AgentRefused): AgentsPlaced {
  assert.ok(!("refused" in answer), JSON.stringify(answer))
  return answer
}

function refused(answer: AgentsStartResult | AgentsNoticed | AgentsPlaced | AgentsMoveResult | AgentsSendResult): AgentRefused {
  assert.ok("refused" in answer, JSON.stringify(answer))
  return answer
}

async function until(what: string, done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const isBrief = (text: string) => text.includes("You're fin:")
const spoken = (text: string) => text.replace(/^<mako-local-control>[\s\S]*?<\/mako-local-control>\n\n/, "")
const wakesOf = (apex: Device, conversation: string) => apex.world.prompts.filter((prompt) => prompt.conversation === conversation && spoken(prompt.text).startsWith(FROM_AGENTS)).map((prompt) => ({ ...prompt, text: spoken(prompt.text) }))
const placedEdge = (apex: Device, child: string | undefined): ThreadParent => {
  const edge = child ? apex.world.store.edges().of(child) : undefined
  assert.ok(edge?.placed, "the Apex's device keeps where it placed the Fin")
  return edge
}
const conversationOf = (on: Device, child: string) => on.world.store.conversationsOf(on.world.store.thread(on.world.store.edges().of(child)!.child)!.sessions[0]!).at(-1)!
/** The Fins a device runs that are at work on it now. */
const atWorkOn = (on: Device) => on.world.store.edges().all.filter((edge) => !edge.placed && on.world.live.atWork(conversationOf(on, edge.child))).length
const stateOn = (apex: Device, conversation: string, name: string) => apex.world.agents.roster(conversation).find((entry) => entry.child?.name === name)?.child?.state?.kind
const undelivered = (on: Device) => on.world.store.undeliveredReports().filter(({ report }) => report.status !== "progress").length

/** An Apex on one device starts a Fin on another: it runs there, and its result wakes the Apex here, once. */
async function startsOnAnotherDevice(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The sidebar's rows overlap at 320 px. I fixed the grid." : "ok"))
  try {
    assert.deepEqual(studio.world.agents.capabilities().orchestration, { version: ORCHESTRATION_VERSION }, "a place says which placement it speaks")
    const offers = studio.world.agents.capabilities()
    assert.ok(offers.slots.of > 0 && offers.slots.used === 0 && offers.harnesses.includes("claude"), "and its slots, none used, and harnesses")

    const apex = await mac.world.apex("codex", "full")
    const began = Date.now()
    const answer = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the sidebar's rows." }, harness: "claude", name: "sidebar", place: "device:studio", clientKey: "k1", cwd: mac.world.root }))
    assert.equal(answer.place, "device:Studio", "a name is taken whatever its case, and kept as the device's own")
    assert.equal(answer.name, "sidebar")
    assert.equal(answer.conversation, undefined, "its conversation isn't on the Apex's device")

    const there = studio.world.store.edges().of(answer.child!)
    assert.ok(there, "the Fin's device wrote its edge")
    assert.deepEqual(there.remote, { device: mac.id, conversation: apex.conversation, access: "auto" }, "naming its Apex on the other device, at this device's ceiling for Fins started elsewhere")
    assert.equal(there.parent, mac.world.store.journalPlacement(apex.conversation)?.thread)
    assert.equal(there.op, `start:${apex.caller.kind === "agent" ? apex.caller.session : ""}:k1`, "under the Apex's own op")
    assert.equal(there.asked.access, "auto", "a full-access Apex's Fin is capped by the device it runs on")
    assert.equal(there.placed, undefined)
    const here = placedEdge(mac, answer.child)
    assert.deepEqual(here.placed?.target, { kind: "device", device: studio.id, name: "Studio" })
    assert.equal(here.asked.place, "device:Studio")
    assert.equal(here.asked.access, "auto", "and the Apex's record says what it runs at")
    assert.match(answer.note ?? "", /runs on auto here/, "with why, in the start's answer")
    assert.equal(mac.world.store.thread(here.child)?.sessions.length, 0, "the Fin's Thread has no Session on the Apex's device")

    await until("the Fin's turn on Studio", () => studio.world.prompts.some((prompt) => isBrief(prompt.text)))
    const brief = studio.world.prompts.find((prompt) => isBrief(prompt.text))!
    assert.ok(brief.text.startsWith("[mako · from your lead (agent), not the person]"), "its brief is its Apex's words, there")
    assert.equal(mac.world.prompts.filter((prompt) => isBrief(prompt.text)).length, 0, "and nothing of it ran on the Apex's device")

    await until("the Apex's wake", () => wakesOf(mac, apex.conversation).length > 0)
    const wokenMs = Date.now() - began
    await mac.world.settle()
    await studio.world.settle()
    const wakes = wakesOf(mac, apex.conversation)
    assert.equal(wakes.length, 1, "the Fin's result wakes its Apex once")
    assert.ok(wokenMs < 5_000, `a Fin that finishes at once is heard at once, not by a retry (${wokenMs} ms)`)
    assert.match(wakes[0]!.text, /1 finished:/)
    assert.match(wakes[0]!.text, /"sidebar" \(Claude\) done: The sidebar's rows overlap at 320 px\./, "as a local Fin's does, in the same digest")
    assert.equal(mac.world.live.snapshot(apex.conversation)?.requests.at(-1)?.digest?.notices.length, 1, "through the Apex's own queue")
    assert.equal(undelivered(studio), 0, "the Fin's device's outbox is empty once the Apex's device took the notice")
    assert.equal(mac.world.store.reportsOf(here.child).length, 1, "and the Apex's device keeps the report")
    assert.equal(mac.world.agents.roster(apex.conversation).length, 1, "the Fin is in its Apex's roster")
    assert.equal(mac.world.agents.roster(apex.conversation)[0]?.state.kind, "completed")

    // The same key again: the same Fin, from the Apex's record, with no second start anywhere.
    const again = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the sidebar's rows." }, harness: "claude", name: "sidebar", place: "device:Studio", clientKey: "k1", cwd: mac.world.root }))
    assert.ok(again.deduped && again.child === answer.child)
    // And the place itself, asked again under the op (an answer the network lost): the Fin it started, never another.
    const op = there.op
    const placedAgain = await studio.world.agents.place({ version: ORCHESTRATION_VERSION, op, clientKey: "k1", parent: { device: mac.id, thread: there.parent, session: there.parentSession, access: "full" }, brief: { objective: "Fix the sidebar's rows." }, name: "sidebar", harness: "claude", access: "full", workspace: { remote: REMOTE } })
    assert.ok(!("refused" in placedAgain) && placedAgain.deduped && placedAgain.child === answer.child, "a repeat of the op answers the same Fin")
    assert.equal(studio.world.store.edges().all.length, 1)
    assert.equal(studio.world.prompts.filter((prompt) => isBrief(prompt.text)).length, 1, "its brief was sent once")
    // Where it runs it's a Thread of its own, since its Apex's Thread isn't there: that row is where the person reads
    // it and answers what it asks them, on that device, on the web or from another device.
    const where = studio.world.live.summaries().find((summary) => summary.threadId === answer.child)
    assert.ok(where, "its conversation is live on Studio")
    assert.equal(where.parent, undefined, "a Fin whose Apex is elsewhere is listed as a Thread where it runs")
    console.log(`placed start: a Fin on Studio for an Apex on MacBook, its result heard there in ${wokenMs} ms, once; a repeat of its key and of its op answer the same Fin`)
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * A placed Fin reads its rules where it runs: the person's rules for every Fin (Settings › Models) and its Apex's
 * FIN-RULES.md, sent with its start, so a place that keeps neither (a cloud machine) still says them; a place with its
 * own Fin rules says its own.
 */
async function placedFinReadsItsRules(): Promise<void> {
  const FOR_FINS = "Run the tests you touch before you report."
  const APEX_FINS = "Keep each pull request under 400 lines."
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { policy: () => ({ rules: [], forFins: FOR_FINS }) })
  const machine = await device(cloud, "Machine", (turn) => (isBrief(turn.text) ? "Done." : "ok"))
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "Done." : "ok"), { policy: () => ({ rules: [], forFins: "Studio's own rule." }) })
  try {
    const apex = await mac.world.apex("codex", "full")
    assert.ok(!("refused" in mac.world.apexes.promote(apex.conversation, { name: "Sidebar" }, "person")))
    assert.ok(!("refused" in mac.world.apexes.rulesAct(apex.caller, { action: "write", layer: "fins", text: APEX_FINS, clientKey: "fins" })))
    const answer = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the sidebar's rows." }, harness: "claude", name: "sidebar", place: "device:Machine", clientKey: "r1", cwd: mac.world.root }))
    const sent = cloud.sent.find((call) => call.channel === "mako:agents-place")
    const carried = PlacementRulesSchema.parse(sent?.args[0]).rules
    assert.deepEqual(carried, { forFins: FOR_FINS, apexFins: APEX_FINS }, "the start carries the person's Fin rules and the Apex's FIN-RULES.md")
    assert.deepEqual(machine.world.store.edges().of(answer.child!)?.remote?.rules, { forFins: FOR_FINS, apexFins: APEX_FINS }, "and the Fin's edge where it runs keeps them")
    await until("the Fin's brief on Machine", () => machine.world.prompts.some((prompt) => isBrief(prompt.text)))
    const brief = machine.world.prompts.find((prompt) => isBrief(prompt.text))!.text
    assert.ok(brief.includes(FOR_FINS), "a place with no Fin rules of its own says the person's")
    assert.ok(brief.includes(APEX_FINS), "and its Apex's FIN-RULES.md")

    const other = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Check the header." }, harness: "claude", name: "header", place: "device:Studio", clientKey: "r2", cwd: mac.world.root }))
    await until("the Fin's brief on Studio", () => studio.world.prompts.some((prompt) => isBrief(prompt.text)))
    const there = studio.world.prompts.find((prompt) => isBrief(prompt.text))!.text
    assert.ok(there.includes("Studio's own rule.") && !there.includes(FOR_FINS), "a place's own Fin rules win over the copy the start carried")
    assert.ok(there.includes(APEX_FINS), "and the Apex's FIN-RULES.md reaches it all the same")
    assert.ok(other.child)
    console.log("placed rules: a placed Fin reads the person's Fin rules and its Apex's FIN-RULES.md where it runs; a place's own Fin rules win")
  } finally {
    await mac.close()
    await machine.close()
    await studio.close()
  }
}

/** The Apex's operations on a Fin it placed go to the Fin's device. */
async function operationsAreRouted(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  let asks = 0
  const studio = await device(cloud, "Studio", async (turn) => {
    if (turn.text.includes("Which grid")) return "Using the eight-column grid."
    if (isBrief(turn.text) && turn.text.includes("Ask first")) {
      asks += 1
      const told = await turn.world.agents.report(turn.caller, { status: "needs-input", summary: "Two grids fit.", question: "Which grid, eight or twelve columns?", options: [{ label: "Eight" }, { label: "Twelve" }], clientKey: "q1" })
      assert.ok(!("refused" in told), JSON.stringify(told))
      return "I asked my Apex."
    }
    if (turn.text.includes("Also check the README")) return "The README is right."
    if (isBrief(turn.text) && turn.text.includes("Hold")) {
      await turn.world.hold(turn.conversation)
      return "Held work done."
    }
    return "Reviewed the header: nothing to change."
  })
  try {
    const apex = await mac.world.apex("codex", "auto")
    const header = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Review the header." }, harness: "grok", name: "header", place: "device:Studio", clientKey: "h", cwd: mac.world.root }))
    await until("the header Fin's wake", () => wakesOf(mac, apex.conversation).length === 1)
    await mac.world.settle()

    const listed = await mac.world.agents.list(apex.caller, {})
    assert.ok("tree" in listed, JSON.stringify(listed))
    const strip = listed.children.find((each) => each.child === header.child)
    assert.equal(strip?.place, "device:Studio", "a placed Fin's strip says where it runs")
    assert.equal(strip?.state.kind, "ended")
    assert.equal(strip?.harness, "grok", "as its own device reads it")
    assert.ok(strip?.title !== undefined || strip?.report !== undefined)

    const read: AgentsReadResult = await mac.world.agents.read(apex.caller, { child: "header" })
    assert.ok("text" in read && /Reviewed the header: nothing to change\./.test(read.text), "its report is read from its device")
    // Only a cloud Thread's fence ends a Fin there: a device never answers one, and words like it from a device's
    // link close nothing.
    cloud.fence.add("mako:agents-read")
    const unfenced = await mac.world.agents.read(apex.caller, { child: "header" })
    assert.doesNotMatch(JSON.stringify(unfenced), /cloud Thread/, "a device's failure isn't read as a cloud Thread's end")
    assert.equal(mac.world.store.edges().of(header.child!)?.closedAt, undefined, "and its Fin isn't closed")

    // A message to it: delivered there under the same key, once, as its Apex's words; its result wakes the Apex again.
    const sent: AgentsSendResult = await mac.world.agents.send(apex.caller, { to: "header", text: "Also check the README's install steps.", clientKey: "s1" })
    assert.ok(!("refused" in sent) && sent.delivery === "turn", JSON.stringify(sent))
    const resent = await mac.world.agents.send(apex.caller, { to: "header", text: "Also check the README's install steps.", clientKey: "s1" })
    assert.ok(!("refused" in resent) && resent.deduped)
    await until("the header Fin's second wake", () => wakesOf(mac, apex.conversation).length === 2)
    await studio.world.settle()
    const followUps = studio.world.prompts.filter((prompt) => prompt.text.includes("Also check the README"))
    assert.equal(followUps.length, 1, "the message reached the Fin once")
    assert.ok(followUps[0]!.text.startsWith("[mako · from your lead (agent), not the person]"))
    assert.match(wakesOf(mac, apex.conversation)[1]!.text, /The README is right\./)

    // A question: the Fin asks on its device, its Apex hears it here and answers it there.
    const asker = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Lay out the footer. Ask first which grid." }, harness: "claude", name: "footer", place: "device:Studio", clientKey: "f", cwd: mac.world.root }))
    await until("the question's wake", () => wakesOf(mac, apex.conversation).some((wake) => /Which grid, eight or twelve columns\?/.test(wake.text)))
    await mac.world.settle()
    assert.equal(asks, 1)
    assert.equal(mac.world.agents.roster(apex.conversation).find((entry) => entry.child?.thread === asker.child)?.child?.state?.kind, "blocked", "it reads as blocked on its Apex, here")
    const answered = await mac.world.agents.answer(apex.caller, { to: "footer", answer: "Eight", clientKey: "a1" })
    assert.ok(!("refused" in answered) && answered.answered === "report", JSON.stringify(answered))
    await until("the answer on Studio", () => studio.world.prompts.some((prompt) => prompt.text.includes("Answer: Eight")))
    await until("the footer Fin's result", () => wakesOf(mac, apex.conversation).some((wake) => /Using the eight-column grid\./.test(wake.text)))

    // A move: its device moves it through its own continueOn.
    await studio.world.settle()
    const moved = await mac.world.agents.move(apex.caller, { child: "footer", harness: "opencode", clientKey: "m1" })
    assert.ok("moved" in moved && moved.moved[0]?.harness === "opencode", JSON.stringify(moved))
    assert.ok(studio.world.continued.some((move) => move.to === "opencode" && move.kind === "move"), "a move of a placed Fin runs on its device")
    assert.equal(mac.world.continued.length, 0)
    assert.equal(mac.world.store.edges().of(asker.child!)?.asked.harness, "opencode", "and the Apex's record of it follows")

    // A stop: its turn stops there, and the delegation closes on both.
    const held = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Hold this work." }, harness: "claude", name: "held", place: "device:Studio", clientKey: "x", cwd: mac.world.root }))
    await until("the held Fin's turn", () => studio.world.prompts.some((prompt) => prompt.text.includes("Hold this work")))
    assert.equal(mac.world.agents.roster(apex.conversation).find((entry) => entry.child?.thread === held.child)?.state.kind, "working")
    const stopped: AgentsStopResult = await mac.world.agents.stop(apex.caller, { child: "held", reason: "not needed" })
    assert.deepEqual(stopped, { stopped: ["held"] })
    assert.ok(studio.world.store.edges().of(held.child!)?.closedAt, "stopped on its own device")
    assert.equal(mac.world.store.edges().of(held.child!)?.closedReason, "not needed", "and on its Apex's")
    await studio.world.settle()
    const before = wakesOf(mac, apex.conversation).length
    await mac.world.settle()
    assert.equal(wakesOf(mac, apex.conversation).length, before, "a stopped Fin's cut turn wakes nobody")
    console.log("placed operations: list, read, send, answer, move and stop of a Fin on another device each ran on that device, settled by the Apex's own keys")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** Exact question IDs never cross to a receiver whose support for that selection is unknown. */
async function retainedQuestionCapability(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", () => "ok")
  try {
    const apex = await mac.world.apex("codex", "full")
    const fin = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Prepare a review." }, harness: "claude", name: "review", place: "device:Studio", clientKey: "review", cwd: mac.world.root }))
    await until("the placed Fin's first report", () => mac.world.store.reportsOf(fin.child!).length > 0)
    await studio.world.settle()
    const conversation = conversationOf(studio, fin.child!)
    const caller = studio.world.caller(conversation)
    const report = await studio.world.agents.report(caller, { status: "done", summary: "Review ready.", question: "Route this review?", clientKey: "ready" })
    assert.ok(!("refused" in report), JSON.stringify(report))
    await until("the retained question on the Apex's device", () => mac.world.store.openReportAsks(fin.child!).some((ask) => ask.id === report.id))
    const calls = () => cloud.sent.filter((call) => ["mako:agents-read", "mako:agents-answer", "mako:agents-respond", "mako:agents-send"].includes(call.channel)).length
    let before = calls()
    const local = mac.world.agents.selectReports(apex.caller, { child: fin.name, report: report.id, select: {} })
    assert.ok("results" in local && local.results.every(row => "refused" in row && row.refused === "unsupported"))
    const exact = await mac.world.agents.read(apex.caller, { child: fin.name, report: report.id })
    assert.ok("refused" in exact && exact.refused === "unsupported")
    const page = await mac.world.agents.read(apex.caller, { child: fin.name, afterAsk: report.id })
    assert.ok("refused" in page && page.refused === "unsupported")
    const answer = await mac.world.agents.answer(apex.caller, { to: fin.name, ask: report.id, answer: "Review", clientKey: "exact" })
    assert.ok("refused" in answer && answer.refused === "unsupported")
    const target = { ref: "fixture:review", version: "first" }
    const followUp = await studio.world.agents.report(caller, { status: "done", summary: "Review ready.", action: "Review it.", followUp: target, clientKey: "unsupported-action" })
    assert.ok("refused" in followUp && followUp.refused === "unsupported" && followUp.why.includes("omit followUp"))
    const settle = await mac.world.agents.settle(apex.caller, { to: fin.name, report: report.id, version: 1, target, disposition: { kind: "resolve", evidence: "Checked" }, clientKey: "unsupported-settle" })
    assert.ok("refused" in settle && settle.refused === "unsupported")
    const person = await mac.world.agents.respond(apex.conversation, { fin: fin.child!, ask: report.id, answer: "Review", request: randomUUID() })
    assert.ok("refused" in person && person.refused === "unsupported", "person responses cannot bypass the unknown receiver capability")
    assert.equal(calls(), before, "no exact request was silently downgraded and sent to the receiver")
    assert.equal(studio.world.store.answerOf(report.id), undefined)
    assert.equal(mac.world.store.answerOf(report.id), undefined)
    const second = await studio.world.agents.report(caller, { status: "done", summary: "Another review ready.", question: "Route the second review?", clientKey: "second" })
    assert.ok(!("refused" in second), JSON.stringify(second))
    await until("both placed questions", () => mac.world.store.openReportAsks(fin.child!).length === 2)
    before = calls()
    const ambiguous = await mac.world.agents.answer(apex.caller, { to: fin.name, answer: "Review", clientKey: "ambiguous" })
    assert.ok("refused" in ambiguous && ambiguous.refused === "unsupported")
    assert.equal(calls(), before)
    const ordinary = await mac.world.agents.read(apex.caller, { child: fin.name })
    assert.ok("text" in ordinary && ordinary.pending?.asks.length === 2, "ordinary reads still reach a modern receiver")
    console.log("placed questions: unknown exact-selection capability refuses reads, paging and both answer paths without a receiver call")
  } finally { await mac.close(); await studio.close() }
}

/** The Apex's device is off while its Fin finishes: the notice waits on the Fin's device and is taken once when it's back. */
async function apexOfflineThenBack(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", async (turn) => {
    if (!isBrief(turn.text)) return "ok"
    await turn.world.hold(turn.conversation)
    return "Migrated the schema. 14 tables moved."
  })
  try {
    const apex = await mac.world.apex("claude")
    const fin = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Migrate the schema." }, harness: "codex", name: "migrate", place: "device:Studio", clientKey: "m", cwd: mac.world.root }))
    await until("the Fin's turn", () => studio.world.prompts.some((prompt) => isBrief(prompt.text)))
    const finConversation = studio.world.store.conversationsOf(studio.world.store.thread(placedEdge(mac, fin.child).child)!.sessions[0]!).at(-1)!

    mac.offline()
    studio.world.release(finConversation)
    await until("the report on Studio", () => studio.world.store.reportsOf(fin.child!).length === 1)
    await studio.world.settle(600, 20_000, "ignore")
    assert.equal(undelivered(studio), 1, "the notice stays in the Fin's device's outbox while the Apex's device is off")
    assert.equal(studio.world.agents.diagnostics().notices >= 0, true)
    assert.equal(wakesOf(mac, apex.conversation).length, 0)
    assert.equal(mac.world.store.reportsOf(fin.child!).length, 0)

    // The Fin's host restarts with the notice unsent: it's still there, and still unsent.
    await studio.world.restart()
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(undelivered(studio), 1, "the outbox is the store's: a restart keeps it")

    // Back: the Apex's device asks its places how its Fins stand, which tells them it hears again.
    const back = Date.now()
    await mac.online()
    mac.world.agents.knock()
    await until("the Apex's wake after it's back", () => wakesOf(mac, apex.conversation).length > 0)
    const ms = Date.now() - back
    await mac.world.settle()
    assert.equal(wakesOf(mac, apex.conversation).length, 1, "the notice is taken once")
    assert.match(wakesOf(mac, apex.conversation)[0]!.text, /Migrated the schema\./)
    await until("the outbox to empty", () => undelivered(studio) === 0)

    // Without any word from the Apex's device, the outbox tries again by itself.
    const second = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Migrate the indexes." }, harness: "codex", name: "indexes", place: "device:Studio", clientKey: "i", cwd: mac.world.root }))
    await until("the second Fin's turn", () => studio.world.prompts.filter((prompt) => isBrief(prompt.text)).length === 2)
    mac.offline()
    studio.world.release(studio.world.store.conversationsOf(studio.world.store.thread(placedEdge(mac, second.child).child)!.sessions[0]!).at(-1)!)
    await until("the second report on Studio", () => studio.world.store.reportsOf(second.child!).length === 1)
    await mac.online()
    await until("the outbox's own retry", () => wakesOf(mac, apex.conversation).length === 2, 30_000)
    assert.ok(studio.world.jobs.list().some((job) => job.name === OUTBOX_JOB), "on a job that runs only while a notice waits")
    await mac.world.settle()
    assert.equal(wakesOf(mac, apex.conversation).length, 2)
    console.log(`offline Apex: a notice waited on the Fin's device through that host's restart and was taken once ${ms} ms after the Apex's device was back; another went by the outbox's own retry`)
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** A notice sent twice is heard once; one from an owner older than the newest heard is refused. */
async function dedupeAndStaleOwners(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "Done with the audit." : "ok"))
  try {
    const apex = await mac.world.apex("claude")
    const fin = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Audit the logs." }, harness: "devin", name: "audit", place: "device:Studio", clientKey: "a", cwd: mac.world.root }))
    await until("the Apex's wake", () => wakesOf(mac, apex.conversation).length === 1)
    await mac.world.settle()
    const edge = studio.world.store.edges().of(fin.child!)!
    const report = studio.world.store.reportsOf(fin.child!)[0]!
    const notice: AgentsNoticeInput = { id: `notice:${edge.child}:${report.id}`, op: edge.op, parent: { thread: edge.parent, session: edge.parentSession }, child: edge.child, report }
    assert.deepEqual(await mac.world.agents.notice(notice), { heard: true, deduped: true }, "the same notice again is the same notice")
    assert.deepEqual(await mac.world.agents.notice(notice), { heard: true, deduped: true })
    await mac.world.settle()
    assert.equal(wakesOf(mac, apex.conversation).length, 1, "and wakes nobody a second time")
    assert.equal(mac.world.store.reportsOf(fin.child!).length, 1)

    const stale = { ...report, id: `report:${edge.child}:late`, summary: "A report from before the Thread changed hands.", ownerGeneration: report.ownerGeneration - 1, at: report.at + 1 }
    const refusedStale = refused(await mac.world.agents.notice({ ...notice, id: `notice:${edge.child}:${stale.id}`, report: stale }))
    assert.equal(refusedStale.refused, "stale-owner", "a report from an older owner is refused")
    await mac.world.settle()
    assert.equal(wakesOf(mac, apex.conversation).length, 1)
    assert.equal(mac.world.store.reportsOf(fin.child!).length, 1, "and never kept")

    assert.equal(refused(await mac.world.agents.notice({ ...notice, id: "notice:other" })).refused, "conflict", "a notice names its own child and report")
    assert.equal(refused(await mac.world.agents.notice({ ...notice, parent: { ...notice.parent, thread: randomUUID() } })).refused, "unknown-child", "and a Fin this device placed under that Apex")
    assert.equal(refused(await studio.world.agents.notice(notice)).refused, "unknown-child", "a device that didn't place the Fin takes no notice of it")
    console.log("notices: one sent again is deduped by its report's ID, one from a stale owner generation is refused, and neither wakes the Apex again")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** A place that can't take a Fin says why, before anything is started. */
async function refusals(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", () => "Done.")
  const twin = await device(cloud, "studio", () => "Done.")
  try {
    const apex = await mac.world.apex("codex", "ask")
    const ask = (place: string, more: Partial<Parameters<AgentsWorld["agents"]["start"]>[1]> = {}) =>
      mac.world.agents.start(apex.caller, { brief: { objective: "Look at the logs." }, harness: "claude", place, clientKey: randomUUID(), cwd: mac.world.root, ...more })

    const ambiguous = refused(await ask("device:Studio"))
    assert.equal(ambiguous.refused, "place-unavailable")
    assert.match(ambiguous.why, /2 devices of this account are named Studio \(Studio, macOS 26; studio, macOS 26\)/, "an ambiguous name is refused, listing them")
    await twin.close()
    cloud.devices.splice(cloud.devices.indexOf(twin), 1)

    const nobody = refused(await ask("device:Attic"))
    assert.match(nobody.why, /No device of this account is named Attic\. Its other devices: Studio\./, "an unknown name lists the devices there are")

    const here = started(await ask("device:macbook"))
    assert.ok(here.conversation && here.place === undefined, "this device's own name is here")
    await mac.world.settle()

    assert.equal(refused(await ask("device:Studio", { access: "full" })).refused, "access", "a Fin never runs above its Apex, wherever it runs")
    assert.match(refused(await ask("device:Studio", { harness: "aider" })).why, /Studio runs no harness named aider: it has claude, codex/)
    assert.match(refused(await ask("device:Studio", { context: [{ thread: randomUUID() }] })).why, /can't be attached to a Fin on another device yet/)
    assert.equal(refused(await ask("cloud")).refused, "place-unavailable")

    studio.offline()
    const off = refused(await ask("device:Studio"))
    assert.equal(off.refused, "place-unavailable", off.why)
    assert.match(off.why, /Studio isn't online/, "an offline device is refused with why")
    await studio.online()

    // A device whose Mako is from before placement: it has no such call.
    const old = randomUUID()
    cloud.devices.push({ id: old, name: "Loft", world: studio.world, methods: studio.methods, online: async () => {}, offline: () => {}, close: async () => {} })
    const loft = await serveRuntime(await cloud.gateway.connectRuntime(), {
      runtimeId: `d-${old}`,
      build: "old",
      handle: async (operation) => ({ v: PROTOCOL_VERSION, id: operation.id, ok: false, problem: problem("not-found", "This host has no such call", operation.correlationId, "not-applied", { status: 404, detail: operation.op }) }),
    })
    const tooOld = refused(await ask("device:Loft"))
    assert.equal(tooOld.refused, "unsupported", "a device too old for placement answers unsupported")
    assert.match(tooOld.why, /Update Mako there/)
    loft.close()
    assert.equal(studio.world.store.edges().all.length, 0, "and nothing was started anywhere")

    // A project with no Git remote has nothing for another device to check out.
    const bare = await device(cloud, "Shed", () => "Noted.", { remoteOf: async () => undefined })
    try {
      const shedApex = await bare.world.apex("codex")
      const noRemote = refused(await bare.world.agents.start(shedApex.caller, { brief: { objective: "Look." }, harness: "claude", place: "device:Studio", clientKey: "n", cwd: bare.world.root }))
      assert.equal(noRemote.refused, "place-unavailable")
      assert.equal(noRemote.why, "Studio doesn't have this project yet, and its repository has no remote Studio can clone. Give it a remote Studio can clone, or use place: here.", "a project with no remote is refused with why, never as though the device were away")
    } finally {
      await bare.close()
    }

    // A device that can't get the project (its clone fails) says so, and starts nothing.
    const other = await device(cloud, "Barn", () => "Noted.", { remoteOf: async () => "git@github.com:acme/private.git" })
    try {
      const barnApex = await other.world.apex("codex")
      const noClone = refused(await other.world.agents.start(barnApex.caller, { brief: { objective: "Look." }, harness: "claude", place: "device:Studio", clientKey: "c", cwd: other.world.root }))
      assert.match(noClone.why, /This device has no checkout of git@github\.com:acme\/private\.git and couldn't make one: git clone failed/)
    } finally {
      await other.close()
    }
    assert.equal(studio.world.store.edges().all.length, 0)
    console.log("refusals: an ambiguous, unknown, offline or too-old device, an access above the Apex's, a harness the device lacks, a project with no remote and a clone that fails each say why, and start nothing")
  } finally {
    await mac.close()
    await studio.close()
  }
}

const McpStartAnswer = z.object({ error: z.string().optional(), state: z.string().optional(), child: z.string().optional(), place: z.string().optional(), deduped: z.boolean().optional() })
const McpText = z.array(z.object({ text: z.string() }))

/** With another host idle, only omission lets the scheduler choose it. Exercise the MCP and host parsers together. */
async function pinnedStart(): Promise<void> {
  const cloud = account()
  const slot = Promise.withResolvers<void>()
  const local = await device(cloud, "Laptop", async (turn) => {
    if (isBrief(turn.text) && turn.text.includes("Hold this slot")) await slot.promise
    return "Done."
  }, { finLimit: () => 1 })
  const other = await device(cloud, "Studio", () => "Done.")
  const server = new McpServer({ name: "mako", version: "1" })
  const client = new Client({ name: "placement", version: "1" })
  try {
    const apex = await local.world.apex("claude")
    registerAgentTools(server, {
      caller: () => apex.caller,
      filled: () => ({ cwd: local.world.root }),
      invoke: async (channel, args) => AgentAnswerSchema.parse(decodeRuntimeValue(await local.methods.invoke(channel, args))),
    })
    const [host, peer] = InMemoryTransport.createLinkedPair()
    await server.connect(host)
    await client.connect(peer)
    const ask = async (name: string, options: Pick<AgentsStartInput, "place" | "queue">) => {
      const args = { brief: { objective: name === "first" ? "Hold this slot." : "Check " + name }, name, clientKey: name, harness: "codex", ...options }
      const result = await client.callTool({ name: "agents_start", arguments: args })
      const text = McpText.parse(result.content)[0]!.text
      return McpStartAnswer.parse(result.isError ? { error: text } : JSON.parse(text))
    }
    const first = await ask("first", { place: "here" })
    assert.ok(first.child)
    await until("local slot taken", () => local.world.prompts.some((prompt) => isBrief(prompt.text)))
    const pin = { place: "device:laPTop" }
    assert.match((await ask("second", { ...pin, queue: false })).error ?? "", /budget/)
    const queued = await ask("second", pin)
    assert.equal(queued.state, "queued")
    assert.equal((await ask("second", pin)).deduped, true)
    assert.equal(local.world.store.queuedSpawns().length, 1)
    assert.equal(other.world.store.edges().all.length, 0)
    assert.equal((await ask("auto", {})).place, "device:Studio")
    assert.equal((await ask("named", { place: "device:Studio" })).place, "device:Studio")
    slot.resolve()
    await until("queued start stays local", () => local.world.store.edges().all.some(edge => edge.op.endsWith(":second") && !edge.placed))
    console.log("MCP placement keeps a named local start here through refusal, retry and queue drain. Automatic and named remote starts reach Studio.")
  } finally {
    slot.resolve()
    await client.close()
    await server.close()
    await local.close()
    await other.close()
  }
}

/** A device at its limit takes no more: a start waits here and goes when it has room, or with `queue: false` is refused with its count. */
async function fullPlaceQueues(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", async (turn) => {
    if (!isBrief(turn.text)) return "ok"
    if (turn.text.includes("The first job.")) await turn.world.hold(turn.conversation)
    return "Done."
  }, { finLimit: () => 1 })
  try {
    const apex = await mac.world.apex("claude")
    const first = started(await mac.world.agents.start(apex.caller, { brief: { objective: "The first job." }, harness: "codex", name: "first", place: "device:Studio", clientKey: "1", cwd: mac.world.root }))
    await until("the first Fin's turn", () => studio.world.prompts.some((prompt) => isBrief(prompt.text)))
    assert.deepEqual(studio.world.agents.capabilities().slots, { used: 1, of: 1 }, "a device says when it's full")
    const full = refused(await mac.world.agents.start(apex.caller, { brief: { objective: "The second job." }, harness: "codex", name: "second", place: "device:Studio", queue: false, clientKey: "2", cwd: mac.world.root }))
    assert.equal(full.refused, "budget")
    assert.match(full.why, /The 1 Fins Studio runs at once are at work\..*Leave queue out to have it start when Studio has room/, "a full device refuses with its count")
    const queued = started(await mac.world.agents.start(apex.caller, { brief: { objective: "The second job." }, harness: "codex", name: "second", place: "device:Studio", clientKey: "2", cwd: mac.world.root }))
    assert.equal(queued.state, "queued")
    assert.equal(studio.world.store.edges().all.length, 1, "what waits for a device waits on its Apex's, and nothing of it is there yet")

    studio.world.release(studio.world.store.conversationsOf(studio.world.store.thread(placedEdge(mac, first.child).child)!.sessions[0]!).at(-1)!)
    await until("the second Fin on Studio", () => studio.world.store.edges().all.length === 2)
    await until("both results", () => wakesOf(mac, apex.conversation).reduce((count, wake) => count + (wake.text.match(/done:/g)?.length ?? 0), 0) === 2)
    await mac.world.settle()
    assert.equal(mac.world.store.queuedSpawns().length, 0)
    console.log("capacity: a device at its limit refuses a start that won't wait with its count; any other waited on its Apex's device and started when the first Fin's notice came")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** A Fin's access is at most its Apex's and at most what its device allows Fins started from elsewhere. */
async function accessIsCapped(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  let ceiling: AccessTier = "full"
  const studio = await device(cloud, "Studio", () => "Done.", { placedCeiling: () => ceiling })
  try {
    const apex = await mac.world.apex("claude", "full")
    const full = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Ship it." }, harness: "claude", name: "ship", place: "device:Studio", clientKey: "f", cwd: mac.world.root }))
    assert.equal(studio.world.store.edges().of(full.child!)?.asked.access, "full", "a device whose ceiling is full runs a full-access Apex's Fin at full")
    assert.equal(full.note, undefined)
    ceiling = "edits"
    const capped = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Ship it again." }, harness: "claude", name: "again", place: "device:Studio", clientKey: "g", cwd: mac.world.root }))
    assert.equal(studio.world.store.edges().of(capped.child!)?.asked.access, "edits", "and one whose ceiling is edits holds it to edits")
    const asked = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Read it." }, harness: "claude", name: "read", access: "plan", place: "device:Studio", clientKey: "p", cwd: mac.world.root }))
    assert.equal(studio.world.store.edges().of(asked.child!)?.asked.access, "plan", "a tier below both is the one asked")
    await studio.world.settle()
    await mac.world.settle()
    console.log("access: a placed Fin runs at the least of what was asked, its Apex's tier and its device's ceiling")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * A start is recorded on its Apex's device before it's sent, so one whose answer is lost, or whose host dies with the
 * call under way, is never a Fin running somewhere with nobody's record of it: asked again under its op, it's found.
 */
async function lostAnswerIsFoundAgain(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", async (turn) => {
    if (!isBrief(turn.text)) return "ok"
    await turn.world.hold(turn.conversation)
    return "Indexed 40 files."
  })
  try {
    const apex = await mac.world.apex("claude")
    cloud.lose.add("mako:agents-place")
    const answer = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Index the files." }, harness: "codex", name: "index", place: "device:Studio", clientKey: "x", cwd: mac.world.root }))
    assert.equal(answer.state, "queued", "a start whose answer never came isn't called started, nor refused")
    assert.match(answer.why ?? "", /Studio didn't answer, so whether it started there isn't known/)
    assert.equal(studio.world.store.edges().all.length, 1, "the Fin did start there")
    assert.equal(mac.world.store.edges().all.length, 0)
    const kept = mac.world.store.queuedSpawns()
    assert.ok(kept.length === 1 && kept[0]?.away, "and its Apex's device still holds the start it sent")
    assert.equal(mac.world.agents.roster(apex.conversation)[0]?.state.kind, "waiting", "which shows in the Apex's Thread")

    // The Apex's host dies and comes back: the start is still there, in its store.
    await mac.world.restart()
    assert.equal(mac.world.store.queuedSpawns().length, 1)

    // The Fin reports: its device's notice is the first word of it here, and its start, asked again, answers that Fin.
    const child = studio.world.store.edges().all[0]!.child
    studio.world.release(studio.world.store.conversationsOf(studio.world.store.thread(child)!.sessions[0]!).at(-1)!)
    await until("the Apex's wake", () => wakesOf(mac, apex.conversation).length === 1)
    await mac.world.settle()
    assert.equal(placedEdge(mac, child).name, "index", "the Apex's device has its record of the Fin")
    assert.equal(mac.world.store.queuedSpawns().length, 0)
    assert.equal(studio.world.store.edges().all.length, 1, "and no second Fin was started")
    assert.equal(studio.world.prompts.filter((prompt) => isBrief(prompt.text)).length, 1)
    assert.match(wakesOf(mac, apex.conversation)[0]!.text, /Indexed 40 files\./)
    assert.equal(undelivered(studio), 0)
    console.log("lost answer: a start recorded before it was sent survived its lost answer and its host's restart, and was found again under its op")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** A `wait` start holds for a placed Fin's result as for a local one's, and a result it answered wakes nobody after. */
async function waitsForAPlacedResult(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "There are 14 migrations." : "ok"))
  try {
    const apex = await mac.world.apex("claude")
    const answer = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Count the migrations." }, harness: "codex", name: "count", place: "device:Studio", mode: "wait", clientKey: "w", cwd: mac.world.root }))
    assert.ok(answer.waited?.outcome === "result", JSON.stringify(answer.waited))
    assert.equal(answer.waited.report.summary, "There are 14 migrations.", "the result comes in the start's own answer, from the other device")
    await mac.world.settle()
    assert.equal(wakesOf(mac, apex.conversation).length, 0, "and wakes nobody after")
    assert.equal(undelivered(studio), 0)
    console.log("wait: a start that waits gets a placed Fin's result in its own answer")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** A Fin on Studio whose brief's turn holds until it's released or stopped. */
const holdsItsBrief: Script = async (turn) => {
  if (isBrief(turn.text)) await turn.world.hold(turn.conversation)
  return "Done."
}
const PROBE = { brief: { objective: "probe" }, name: "probe", harness: "codex", place: "device:Studio", clientKey: "probe" }

/**
 * Stop wins over a start whose answer was lost. The Fin did start on the other device: the Stop ends it there, by its
 * name and by `all`, and what the Apex's device keeps is the stopped Fin, through its own restart.
 */
async function stopEndsAStartWhoseAnswerWasLost(which: "probe" | "all"): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", holdsItsBrief)
  try {
    const apex = await mac.world.apex("claude")
    cloud.lose.add("mako:agents-place")
    assert.equal(started(await mac.world.agents.start(apex.caller, { ...PROBE, cwd: mac.world.root })).state, "queued")
    await until("the Fin at work on Studio", () => atWorkOn(studio) === 1)
    assert.deepEqual(await mac.world.agents.stop(apex.caller, { child: which }), { stopped: ["probe"] })
    await until("the Fin stopped on Studio", () => atWorkOn(studio) === 0)
    assert.ok(studio.world.store.edges().all[0]?.closedAt !== undefined, "its delegation is closed where it ran")
    assert.equal(mac.world.store.queuedSpawns().length, 0, "the start's record went once Studio said how it ended")
    const kept = mac.world.store.edges().all[0]
    assert.ok(kept?.placed && kept.closedAt !== undefined, "and the Apex's device keeps the Fin, stopped")
    await mac.world.restart()
    assert.equal(atWorkOn(studio), 0, "nothing runs there after the Apex's host restarts")
    assert.equal(mac.world.store.queuedSpawns().length, 0)
    assert.equal(stateOn(mac, apex.conversation, "probe"), "ended")
    console.log(`stop, lost answer (${which}): the Fin that started on Studio was stopped there, and its Apex's device keeps it as stopped through a restart`)
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * The other device can't be reached when the Stop comes: the Stop isn't called done, it's kept with the start through
 * the Apex's restart, and it ends the Fin once that device answers.
 */
async function stopWaitsForAnUnreachableDevice(which: "probe" | "all"): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", holdsItsBrief)
  try {
    const apex = await mac.world.apex("claude")
    cloud.lose.add("mako:agents-place")
    assert.equal(started(await mac.world.agents.start(apex.caller, { ...PROBE, cwd: mac.world.root })).state, "queued")
    await until("the Fin at work on Studio", () => atWorkOn(studio) === 1)
    studio.offline()
    const answer = await mac.world.agents.stop(apex.caller, { child: which })
    assert.ok(!("refused" in answer), JSON.stringify(answer))
    assert.deepEqual(answer.stopped, [], "a stop nobody confirmed isn't reported as stopped")
    assert.equal(answer.pending?.[0]?.name, "probe")
    assert.match(answer.pending?.[0]?.why ?? "", /Studio/)
    assert.equal(mac.world.store.queuedSpawns().length, 1, "the stop is kept with the start")
    assert.equal(atWorkOn(studio), 1)
    // The same start asked again starts nothing, and the Stop asked again is the same Stop.
    const again = await mac.world.agents.start(apex.caller, { ...PROBE, cwd: mac.world.root })
    assert.ok("refused" in again || again.state === "queued", JSON.stringify(again))
    const repeat = await mac.world.agents.stop(apex.caller, { child: which })
    assert.ok(!("refused" in repeat) && repeat.stopped.length === 0 && repeat.pending?.[0]?.name === "probe", JSON.stringify(repeat))
    await mac.world.restart()
    assert.equal(mac.world.store.queuedSpawns().length, 1, "through the Apex's restart")
    assert.equal(atWorkOn(studio), 1)
    await studio.online()
    // The Apex's device is told its link is back, as its runtime's link opening tells it.
    mac.world.agents.knock()
    await until("the Fin stopped on Studio", () => atWorkOn(studio) === 0)
    await until("the start's record retired", () => mac.world.store.queuedSpawns().length === 0)
    assert.ok(studio.world.store.edges().all[0]?.closedAt !== undefined)
    const kept = mac.world.store.edges().all[0]
    assert.ok(kept?.placed && kept.closedAt !== undefined, "the Apex's device keeps the Fin, stopped")
    assert.equal(studio.world.prompts.filter((prompt) => isBrief(prompt.text)).length, 1, "and it was never started again")
    console.log(`stop, device unreachable (${which}): the Stop said Studio couldn't be reached, was kept through a restart, and ended the Fin once Studio answered`)
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * A Fin its Apex's device has a record of, stopped while its device can't be reached: the same rule. Nothing says it
 * stopped, the stop is kept on its record through a restart, and it ends the Fin once its device answers.
 */
async function stopOfAPlacedFinWaitsForItsDevice(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", holdsItsBrief)
  try {
    const apex = await mac.world.apex("claude")
    const fin = started(await mac.world.agents.start(apex.caller, { ...PROBE, cwd: mac.world.root }))
    await until("the Fin at work on Studio", () => atWorkOn(studio) === 1)
    studio.offline()
    const answer = await mac.world.agents.stop(apex.caller, { child: "probe" })
    assert.ok(!("refused" in answer) && answer.stopped.length === 0 && answer.pending?.[0]?.name === "probe", JSON.stringify(answer))
    assert.ok(placedEdge(mac, fin.child).placed?.stop, "the stop is kept on the Apex's record of the Fin")
    const version = mac.world.store.version()
    const stillAway = await mac.world.agents.stop(apex.caller, { child: "probe" })
    assert.ok(!("refused" in stillAway) && stillAway.pending?.[0]?.name === "probe")
    assert.equal(mac.world.store.version(), version, "the same pending stop cannot invalidate the Session inventory")
    assert.equal(placedEdge(mac, fin.child).closedAt, undefined, "and its delegation isn't closed on a guess")
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working")
    await mac.world.restart()
    assert.ok(placedEdge(mac, fin.child).placed?.stop)
    await studio.online()
    mac.world.agents.knock()
    await until("the Fin stopped on Studio", () => atWorkOn(studio) === 0)
    await until("the stop settled", () => placedEdge(mac, fin.child).closedAt !== undefined)
    assert.equal(placedEdge(mac, fin.child).placed?.stop, undefined)
    assert.equal(stateOn(mac, apex.conversation, "probe"), "ended")
    console.log("stop, placed Fin unreachable: the Stop was kept on the Fin's record through a restart and ended it once Studio answered")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** The start as it reaches Studio late, after its Apex stopped it: the same call the Apex's device sent. */
function lateStart(mac: Device, apex: { conversation: string; caller: AgentCaller }): AgentsPlaceInput {
  assert.ok(apex.caller.kind === "agent")
  const thread = mac.world.store.journalPlacement(apex.conversation)?.thread
  assert.ok(thread)
  return { version: ORCHESTRATION_VERSION, op: `start:${apex.caller.session}:probe`, clientKey: "probe", parent: { device: mac.id, thread, session: apex.caller.session, conversation: apex.conversation, access: "auto" }, brief: PROBE.brief, name: "probe", harness: "codex", access: "auto", workspace: { remote: REMOTE } }
}

/**
 * The other order: the start hadn't reached Studio when its Apex stopped it. Lost on its way, or still on its way, a
 * start that arrives after the Stop is refused there and never runs.
 */
async function stopBeatsAStartStillOnItsWay(how: "lost" | "slow"): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", holdsItsBrief)
  try {
    const apex = await mac.world.apex("claude")
    let arrive = () => {}
    if (how === "lost") cloud.drop.add("mako:agents-place")
    else cloud.delay.set("mako:agents-place", new Promise<void>((resolve) => { arrive = resolve }))
    const starting = mac.world.agents.start(apex.caller, { ...PROBE, cwd: mac.world.root })
    if (how === "lost") assert.equal(started(await starting).state, "queued")
    else await until("the start on its way", () => cloud.held.has("mako:agents-place"))
    assert.equal(studio.world.store.edges().all.length, 0)
    assert.deepEqual(await mac.world.agents.stop(apex.caller, { child: "probe" }), { stopped: ["probe"] }, "Studio said nothing of it had started, and holds the Stop")
    assert.equal(mac.world.store.queuedSpawns().length, 0)
    if (how === "slow") {
      arrive()
      assert.equal(refused(await starting).refused, "conflict", "the start's own answer says its Apex stopped it")
    } else assert.equal(refused(await studio.world.agents.place(lateStart(mac, apex))).refused, "conflict", "the start, arriving after the Stop, is refused")
    await mac.world.settle(200)
    assert.equal(studio.world.store.edges().all.length, 0, "no Fin was made there")
    assert.equal(studio.world.prompts.filter((prompt) => isBrief(prompt.text)).length, 0, "and nothing ran")
    assert.equal(mac.world.store.edges().all.length, 0)
    assert.equal(mac.world.store.queuedSpawns().length, 0)
    await mac.world.restart()
    assert.equal(mac.world.store.queuedSpawns().length, 0)
    assert.equal(atWorkOn(studio), 0)
    console.log(`stop, start ${how === "lost" ? "lost on its way" : "still on its way"}: the start that reached Studio after the Stop was refused there and never ran`)
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * What a placed Fin is doing is the Apex's device's own record, so its tree's count holds through a restart: a Fin sent
 * more work is at work after its Apex's host restarts, an earlier turn's report can't say a later turn ended, and work
 * its Apex didn't send (the person writing to it on its own device) is counted once its Apex looks. None of it holds
 * back a start: only the place a Fin goes to does.
 */
async function activitySurvivesTheApexRestart(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", async (turn) => {
    if (turn.text.includes("extra work")) await turn.world.hold(turn.conversation)
    return "Done."
  })
  const second = (key: string) => mac.world.agents.start(apex.caller, { brief: { objective: "another" }, name: key, harness: "codex", place: "device:Studio", clientKey: key, cwd: mac.world.root })
  const apex = await mac.world.apex("claude")
  try {
    const fin = started(await mac.world.agents.start(apex.caller, { ...PROBE, cwd: mac.world.root }))
    await until("its first result", () => wakesOf(mac, apex.conversation).length === 1)
    await mac.world.settle(40)
    assert.equal(stateOn(mac, apex.conversation, "probe"), "ended")
    const conversation = conversationOf(studio, fin.child!)
    const sent = await mac.world.agents.send(apex.caller, { to: "probe", text: "extra work", clientKey: "extra" })
    assert.ok(!("refused" in sent), JSON.stringify(sent))
    await until("its second turn at work", () => studio.world.live.atWork(conversation))
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working")

    // Its first turn's report again, and a late report from before the message reached it: neither ends its second turn.
    const edge = studio.world.store.edges().of(fin.child!)!
    const first = studio.world.store.reportsOf(fin.child!)[0]!
    const notice: AgentsNoticeInput = { id: `notice:${edge.child}:${first.id}`, op: edge.op, parent: { thread: edge.parent, session: edge.parentSession }, child: edge.child, report: first, standing: { heard: 1, working: false, owner: first.ownerGeneration, seq: 1_000_000 } }
    assert.deepEqual(await mac.world.agents.notice(notice), { heard: true, deduped: true })
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working", "a repeat of its first turn's report doesn't end its second")
    const late = { ...first, id: `report:${edge.child}:late`, summary: "Done, again.", at: first.at + 1 }
    assert.deepEqual(await mac.world.agents.notice({ ...notice, id: `notice:${edge.child}:${late.id}`, report: late }), { heard: true })
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working", "nor does a report its device sent before the message reached it")

    await mac.world.restart()
    assert.equal(studio.world.live.atWork(conversation), true)
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working", "it's at work after its Apex's host restarts")
    const listed = await mac.world.agents.list(apex.caller, {})
    assert.ok("tree" in listed && listed.tree.running === 1, JSON.stringify(listed))
    assert.notEqual(started(await second("second")).state, "queued", "a Fin at work there holds back no other while Studio has room")
    await until("the second's end", () => atWorkOn(studio) === 1)

    // Its second turn ends: the report its device sends for it is the one that says so.
    studio.world.release(conversation)
    await until("its second result", () => stateOn(mac, apex.conversation, "probe") === "ended")
    await mac.world.settle(40)
    await mac.world.restart()
    assert.equal(stateOn(mac, apex.conversation, "probe"), "ended", "and it's ended after a restart too")

    // The person writes to it on its own device: its Apex's device hears nothing, and asks when its Apex looks.
    studio.world.say(conversation, "extra work, from the person")
    await until("the person's turn at work", () => studio.world.live.atWork(conversation))
    const looked = await mac.world.agents.list(apex.caller, {})
    assert.ok("tree" in looked && looked.tree.running === 1, `work its Apex didn't send is counted too: ${JSON.stringify(looked)}`)
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working")
    assert.equal(atWorkOn(studio), 1)
    console.log("activity: a placed Fin sent more work is at work through its Apex's restart and holds back no other; an earlier turn's report didn't end it, and work the person gave it there was counted once its Apex looked")
  } finally {
    studio.world.release(conversationOf(studio, studio.world.store.edges().all[0]!.child))
    await mac.close()
    await studio.close()
  }
}

/**
 * Nothing old lowers the running count. The person gives a placed Fin more work on its own device, which the Apex's
 * device learns by asking; then the Fin's device can't be reached and the Apex's host restarts; then the Fin's first
 * notice, from before that work, is replayed. The Fin still reads working, the tree still runs one, and a second start
 * is refused: the newest word of the Fin's device is kept on the edge, so an older one changes nothing.
 */
/**
 * A placed Fin with two Sessions on its device: the person opened a second one there (`+`), newer, waiting on an
 * approval, while the older sits idle. The Apex's device holds no group of the Fin's Thread, only its device does; so
 * a window on the Apex's device, given the rows that device writes, in either order, must open and stand by the newer
 * Session's row: it carries the creation time its owner wrote, which `newestSaid` orders a Thread it holds no group of by.
 */
async function aPlacedFinsNewestSessionOnItsDevice(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", () => "Done.")
  try {
    const apex = await mac.world.apex("claude")
    const fin = started(await mac.world.agents.start(apex.caller, { ...PROBE, cwd: mac.world.root }))
    await until("its first result", () => wakesOf(mac, apex.conversation).length === 1)
    await mac.world.settle(40)
    const child = ThreadIdSchema.parse(fin.child!)
    const thread = studio.world.store.thread(child)!
    // A second Session of the Fin's Thread on its own device, as the person's `+` makes one: a conversation of its own, newer.
    const placement = studio.world.store.createSession({ operationId: randomUUID(), thread: child, actor: studio.world.store.person() })
    const newer = randomUUID()
    await studio.world.live.start("codex", studio.world.root, { conversationId: newer, session: placement.session, title: "a second Session" })
    assert.equal(studio.world.store.thread(child)?.sessions.length, 2, "the Fin's device holds its Thread's two Sessions")
    assert.equal(mac.world.store.group(child), undefined, "the Apex's device holds no group of the Fin's Thread: its device does")
    // And the person goes on in the older Session there: a conversation newer than any, in the Session that isn't.
    const continued = randomUUID()
    await studio.world.live.start("codex", studio.world.root, { conversationId: continued, session: thread.sessions[0]!, title: "the older Session, continued" })
    // The rows as each device writes them: the Apex's from the Mac, the Fin's two from Studio, each with the creation
    // time its owner's live engine gave the conversation.
    const mock = { deviceId: "6f1d2c3b-4a59-4e68-8a7b-9c0d1e2f3a4b" }
    const iso = (at: number) => new Date(at).toISOString()
    const rowOf = (session: string, conversation: string, snapshotOf: AgentsWorld, shown: Parameters<typeof conversationShown>[0], extra: Partial<ListedSession> = {}): ListedSession => {
      const snapshot = snapshotOf.live.snapshot(conversation)
      assert.ok(snapshot, `${conversation} is held live on its device`)
      // Its Session's place in its Thread, as the owner's store keeps it: what the owner's row says as `order`.
      const order = sessionOrderIn(studio.world.store.thread(child)?.sessions, session)
      const row = ReportedSessionSchema.parse({ session, thread: snapshot.threadId ?? child, conversation, harness: snapshot.session.harness, ...conversationShown(shown), createdAt: iso(snapshot.createdAt), activityAt: iso(Date.now()), generation: 1, ...(snapshotOf === studio.world && order !== undefined && { order }) })
      return { ...row, runsOn: { kind: "device", deviceId: mock.deviceId }, listedAt: iso(Date.now()), ...extra }
    }
    const apexSession = mac.world.store.journalPlacement(apex.conversation)!.session
    const apexRow = rowOf(apexSession, apex.conversation, mac.world, { session: { ...mac.world.live.snapshot(apex.conversation)!.session, title: "Placed Fins" }, working: undefined, waitingOn: () => undefined, fins: () => listedFins(mac.world.agents.roster(apex.conversation)) })
    // The older Session's row is its newest conversation's, the one the person continued in: made after the newer Session's.
    const olderRow = rowOf(thread.sessions[0]!, continued, studio.world, { session: { ...studio.world.live.snapshot(continued)!.session, title: "probe" }, working: undefined, waitingOn: () => undefined })
    const newerRow = rowOf(placement.session, newer, studio.world, { session: { ...studio.world.live.snapshot(newer)!.session, title: "probe" }, working: "waiting", waitingOn: () => ({ line: "Approve: echo HOTEL", for: "approval" }) })
    assert.ok(Date.parse(olderRow.createdAt) > Date.parse(newerRow.createdAt), "the older Session's row is the newer conversation's: creation time says nothing of Session order")
    assert.deepEqual([olderRow.order, newerRow.order], [0, 1], "each row says its Session's place as Studio's store keeps it")
    const listedOn = (rows: ListedSession[]) => {
      acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
      listLive([listedSummary(apexRow, "MacBook", undefined), ...rows.map((row) => listedSummary(row, "Studio", undefined, undefined, listedApexOf(row, [apexRow, olderRow, newerRow])))])
      return threadChildren(acpStore.get(), apexRow.thread)
    }
    for (const order of ["older first", "newest first"] as const) {
      const children = listedOn(order === "older first" ? [olderRow, newerRow] : [newerRow, olderRow])
      assert.equal(children.length, 1, `${order}: the Apex's one Fin`)
      assert.equal(children[0]?.child?.conversation, newer, `${order}: the roster's entry opens the newer Session's conversation`)
      assert.deepEqual(childStateOf(children[0]!), { kind: "blocked", question: "Approve: echo HOTEL", on: "approval" }, `${order}: and stands as it does there`)
      assert.deepEqual(finOpening(acpStore.get(), children[0]!), { kind: "conversation", key: newer }, `${order}: from under the Apex it opens the approval`)
    }
    // An open ask always surfaces: the older Session asking while the newer sits idle, in either order, is what opens.
    const askingOlder = rowOf(thread.sessions[0]!, continued, studio.world, { session: { ...studio.world.live.snapshot(continued)!.session, title: "probe" }, working: "waiting", waitingOn: () => ({ line: "Approve: echo INDIA", for: "approval" }) })
    const idleNewer = rowOf(placement.session, newer, studio.world, { session: { ...studio.world.live.snapshot(newer)!.session, title: "probe" }, working: undefined, waitingOn: () => undefined })
    for (const order of ["older first", "newest first"] as const) {
      const children = listedOn(order === "older first" ? [askingOlder, idleNewer] : [idleNewer, askingOlder])
      assert.equal(children[0]?.child?.conversation, continued, `${order}: the asking Session's conversation, though older`)
      assert.deepEqual(childStateOf(children[0]!), { kind: "blocked", question: "Approve: echo INDIA", on: "approval" }, `${order}: standing on its ask`)
      assert.deepEqual(finOpening(acpStore.get(), children[0]!), { kind: "conversation", key: continued }, `${order}: from under the Apex it opens the ask`)
    }
    // The older Session waiting on the person for something else, by the owner's own fallback (`conversationShown`
    // with work waiting and nothing more specific to say): needs-you, which surfaces as an approval or a question would.
    const needingOlder = rowOf(thread.sessions[0]!, continued, studio.world, { session: { ...studio.world.live.snapshot(continued)!.session, title: "probe" }, working: "waiting", waitingOn: () => undefined })
    assert.equal(needingOlder.waitingFor, "needs-you", "the owner's fallback says needs-you")
    for (const order of ["older first", "newest first"] as const) {
      const children = listedOn(order === "older first" ? [needingOlder, idleNewer] : [idleNewer, needingOlder])
      assert.equal(children[0]?.child?.conversation, continued, `${order}: the waiting Session's conversation, though older`)
      assert.deepEqual(childStateOf(children[0]!), { kind: "blocked", question: needingOlder.waitingOn, on: "person" }, `${order}: standing on its wait`)
      assert.deepEqual(finOpening(acpStore.get(), children[0]!), { kind: "conversation", key: continued }, `${order}: from under the Apex it opens the wait`)
    }
    // Rows from a host before link version 22 say no order: they rank as they arrive, as every device did before.
    // Neither row asks anything, so nothing but arrival ranks them.
    const without = (row: ListedSession): ListedSession => ({ ...row, order: undefined, state: "idle", waitingOn: undefined, waitingFor: undefined })
    assert.equal(listedOn([without(olderRow), without(newerRow)])[0]?.child?.conversation, continued, "without the field, the first listed stands")
    assert.equal(listedOn([without(newerRow), without(olderRow)])[0]?.child?.conversation, newer, "whichever it is")
    console.log("two sessions: a placed Fin's newer Session on its device, its rows written by that device in either order and the older Session continued after it, is the one a window on the Apex's device opens and stands by, with no group of that Thread held there; rows from a host before the field rank as they arrive")
  } finally {
    await mac.close()
    await studio.close()
  }
}

async function anOldNoticeLowersNothing(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", async (turn) => {
    if (turn.text.includes("from the person")) await turn.world.hold(turn.conversation)
    return "Done."
  })
  const spare = await device(cloud, "Spare", () => "Done.")
  try {
    const apex = await mac.world.apex("claude")
    const fin = started(await mac.world.agents.start(apex.caller, { ...PROBE, cwd: mac.world.root }))
    await until("its first result", () => wakesOf(mac, apex.conversation).length === 1)
    await mac.world.settle(40)
    assert.equal(stateOn(mac, apex.conversation, "probe"), "ended")
    // The notice that said so, as Studio sent it: what a replay would carry.
    const old = cloud.sent.filter((call) => call.channel === "mako:agents-notice").at(-1)?.args[0]
    assert.ok(old !== undefined, "Studio's notice of the first result")
    const conversation = conversationOf(studio, fin.child!)
    // The person, on Studio, gives it more work: the Apex's device hears nothing of that until it asks.
    studio.world.say(conversation, "extra work, from the person")
    await until("the person's turn at work on Studio", () => studio.world.live.atWork(conversation))
    const listed = await mac.world.agents.list(apex.caller, {})
    assert.ok("tree" in listed && listed.tree.running === 1, `asked, the Apex's device counts it: ${JSON.stringify(listed)}`)
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working")
    // Studio out of reach, the Apex's host restarted: what it keeps is what it knows.
    studio.offline()
    await mac.world.restart()
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working", "its work on Studio survives the restart")
    // SAFETY: the call's first argument is the notice input Studio built, as the host's schema took it, crossed as JSON.
    const replay = await mac.world.agents.notice(JSON.parse(JSON.stringify(old)) as AgentsNoticeInput)
    assert.deepEqual(replay, { heard: true, deduped: true }, "the old notice is the same notice")
    assert.equal(stateOn(mac, apex.conversation, "probe"), "working", "and changes nothing: it's older than Studio's last word")
    const again = await mac.world.agents.list(apex.caller, {})
    assert.ok("tree" in again && again.tree.running === 1, `the tree still runs one: ${JSON.stringify(again)}`)
    const second = await mac.world.agents.start(apex.caller, { brief: { objective: "another" }, name: "second", harness: "codex", place: "device:Spare", clientKey: "second", cwd: mac.world.root })
    assert.notEqual(started(second).state, "queued", "a Fin at work on a device out of reach holds back none elsewhere")
    assert.equal(spare.world.store.edges().all.length, 1, "it went to Spare")
    assert.equal(atWorkOn(studio), 1)
    console.log("old notice: the person's work on Studio, counted when the Apex's device asked, survived the Apex's restart with Studio unreachable, and a replay of the Fin's earlier notice lowered nothing: the tree ran one, and a second start went to Spare all the same")
  } finally {
    studio.world.release(conversationOf(studio, studio.world.store.edges().all[0]!.child))
    await mac.close()
    await studio.close()
    await spare.close()
  }
}

function remotes(): void {
  const same = ["git@github.com:Acme/App.git", "https://github.com/acme/app", "https://github.com/acme/app.git/", "ssh://git@github.com/acme/app.git"]
  for (const spelling of same) assert.equal(remoteKey(spelling), "github.com/acme/app", spelling)
  assert.notEqual(remoteKey("https://github.com/acme/app"), remoteKey("https://github.com/acme/app2"))
  assert.notEqual(remoteKey("https://gitlab.com/acme/app"), remoteKey("https://github.com/acme/app"))
  assert.equal(remoteKey("/Users/me/repos/app.git"), "file:/Users/me/repos/app")
  assert.equal(remoteKey("file:///Users/me/repos/app.git"), "file:/Users/me/repos/app")
  console.log("remotes: every spelling of one remote is one checkout's")
}

/**
 * A public API run's tree (`@mako/protocol/device-runs`): its Fins go only to the places its key names that accept API
 * runs. A device it doesn't name, one that doesn't accept API runs and the cloud are refused with why and the fix; Mako's
 * own choice skips them; one it names that accepts runs it, keeps the binding for the Fin's lead, and refuses it once
 * that device stops accepting API runs.
 */
async function apiRunTreeKeepsToItsPlaces(): Promise<void> {
  const cloud = account()
  const macAccepts = { on: false }
  const macRoom = { slots: 0 }
  // The person's Apex holds its turn on a run's message until the test lets it go, so what it starts runs in that turn.
  let release: (() => void) | undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let releaseAgain: (() => void) | undefined
  const heldAgain = new Promise<void>((resolve) => {
    releaseAgain = resolve
  })
  // Mail to an Apex elsewhere, as the account takes it: each body kept, so what the host sends is seen whole. The account
  // lists one Apex in the cloud, Ops.
  const posted: string[] = []
  const mail: MailAccount = { open: () => true, account: () => "33333333-3333-4333-8333-333333333333", post: async (body) => (posted.push(body), { kind: "answered", answer: { admitted: true, seq: posted.length } }) }
  // And one on Studio, listed without its device's name, as an Apex's own listing may be.
  const elsewhere: AccountApex[] = []
  const ops: AccountApex = { session: "11111111-1111-4111-8111-111111111111", thread: "22222222-2222-4222-8222-222222222222", name: "Ops", description: "Deploys.", place: { kind: "cloud" } }
  const handedTo = new Map<string, { bound: ApiRunBound; access: AccessTier }>()
  const registered: Array<{ sender: string; via?: string }> = []
  const apiRunHanded = async (handed: { sender: string; apex: string; mail: string; key: string; via?: string }) => {
    registered.push(handed)
    const run = cloud.runs.get(handed.sender)
    if (!run || run.bound.key !== handed.key) return "The sender is in no run of that key on this device."
    handedTo.set(`${handed.apex}:${handed.mail}`, run)
    return undefined
  }
  const mac = await device(cloud, "MacBook", async (turn) => (turn.text.includes("HOLD-TURN") ? (await held, "Done.") : turn.text.includes("HOLD-AGAIN") ? (await heldAgain, "Done.") : "Noted."), { finLimit: () => macRoom.slots, apiRunHere: async () => ({ id: mac.id, name: "MacBook", apiRuns: macAccepts.on }), mail, accountApexes: () => [ops, ...elsewhere], apiRunHanded })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "Done." : "ok"))
  elsewhere.push({ session: "44444444-4444-4444-8444-444444444444", thread: "55555555-5555-4555-8555-555555555555", name: "Desk", description: "Desk work.", place: { kind: "device", device: studio.id } })
  // The account's own word on a lead's tree, by its Thread, as each device checks a start's binding with it.
  // A lead outside any run whose turn answers work a run handed it names the run's key and that message: the account
  // answers with the run its host registered the message from, when that sender is the run's on that device.
  const apiRunBound = async (lead: { device: string; thread: string; handed?: { key: string; mail: string } }) => {
    if (cloud.runsDown) throw new Error("fetch failed")
    if (cloud.runsUnserved) return undefined
    if (lead.device !== mac.id) return null
    if (!lead.handed) return cloud.runs.get(lead.thread) ?? null
    const tie = handedTo.get(`${lead.thread}:${lead.handed.mail}`)
    return tie && tie.bound.key === lead.handed.key ? { bound: { ...tie.bound, handed: lead.handed.mail }, access: tie.access } : null
  }
  const mini = await device(cloud, "Mini", (turn) => (isBrief(turn.text) ? "Done." : "ok"), { apiRunHere: async () => ({ id: mini.id, name: "Mini", apiRuns: cloud.apiRuns.has(mini.id) }), apiRunBound })
  const spare = await device(cloud, "Spare", (turn) => (isBrief(turn.text) ? "Done." : "ok"), { apiRunHere: async () => ({ id: spare.id, name: "Spare", apiRuns: cloud.apiRuns.has(spare.id) }), apiRunBound })
  try {
    cloud.apiRuns.add(mini.id).add(spare.id)
    const apex = await mac.world.apex("codex", "full")
    const thread = mac.world.store.journalPlacement(apex.conversation)!.thread
    const bound = { key: "key-1", name: "CI", places: [`device:${studio.id}`, `device:${mini.id}`] }
    mac.world.store.keepApiRun(thread, bound)
    cloud.runs.set(thread, { bound, access: "full" })
    mac.world.store.keepApiRun(thread, { key: "key-2", name: "other", places: ["cloud"] })
    assert.deepEqual(mac.world.store.apiRun(thread), bound, "a Thread's binding is kept once: a second never widens it")
    const ask = (place: string | undefined, key: string) => mac.world.agents.start(apex.caller, { brief: { objective: "Fix the sidebar." }, harness: "codex", name: key, clientKey: key, cwd: mac.world.root, ...(place && { place }) })

    const notAccepting = refused(await ask("device:Studio", "studio"))
    assert.equal(notAccepting.refused, "place-unavailable")
    assert.match(notAccepting.why, /API run \(key "CI"\).*Studio doesn't accept API runs.*Settings › Devices/, notAccepting.why)
    const unnamed = refused(await ask("device:Spare", "spare"))
    assert.match(unnamed.why, /its key doesn't name Spare\. Use place: here to start it locally\./, unnamed.why)
    const theCloud = refused(await ask("cloud", "cloud"))
    assert.equal(theCloud.refused, "place-unavailable", theCloud.why)
    assert.equal(studio.world.store.edges().all.length + spare.world.store.edges().all.length, 0, "nothing started where the key doesn't reach")

    // Mako's own choice, with no room here: only Mini is open to the tree, and its Fin keeps the binding there.
    const fin = started(await ask(undefined, "auto"))
    assert.match(fin.placedBecause ?? "", /^on Mini:/, JSON.stringify(fin))
    const there = mini.world.store.edges().of(fin.child!)
    assert.ok(there?.remote, "it runs on Mini, as a Fin of the MacBook's Apex")
    assert.deepEqual(mini.world.store.apiRun(fin.child!), bound, "Mini binds the Fin itself, before it starts")
    assert.equal(mini.world.store.apiRun(there.parent), undefined, "and not its lead, the MacBook's Apex, which is the person's")
    const carried = cloud.sent.find((call) => call.channel === "mako:agents-place")
    assert.deepEqual(PlacementBoundSchema.parse(carried?.args[0]).bound, bound, "the start carried the binding")
    assert.equal(there.asked.access, "full", "an API run's Fin on a device that accepts API runs runs at the run's own access, full, not the device's ceiling")
    assert.equal(there.remote?.access, "full", "and its lead answers for it at that access, its approvals among it")

    // Mini holds a start to what the account says of the lead's tree, never to what the start claims.
    const placeOnMini = (key: string, claimed: typeof bound) => mini.world.agents.place({ version: ORCHESTRATION_VERSION, op: `start:${there.parentSession}:${key}`, clientKey: key, parent: { device: mac.id, thread, session: there.parentSession, access: "full" }, brief: { objective: "Fix the header." }, name: key, harness: "codex", access: "full", workspace: { remote: REMOTE }, bound: claimed })
    cloud.runs.set(thread, { bound, access: "edits" })
    const edits = placedOk(await placeOnMini("edits", bound))
    assert.equal(mini.world.store.edges().of(edits.child!)?.asked.access, "edits", "a run the account says is on edits runs its Fin at edits, though its lead claims full")
    assert.match(edits.note ?? "", /runs on edits here: the API run \(key "CI"\) runs at edits/, edits.note)
    cloud.runs.set(thread, { bound, access: "full" })
    const widened = { ...bound, places: [...bound.places, `device:${spare.id}`] }
    const spareClaimed = refused(await spare.world.agents.place({ version: ORCHESTRATION_VERSION, op: `start:${there.parentSession}:widened`, clientKey: "widened", parent: { device: mac.id, thread, session: there.parentSession, access: "full" }, brief: { objective: "Fix the footer." }, name: "widened", harness: "codex", access: "full", workspace: { remote: REMOTE }, bound: widened }))
    assert.match(spareClaimed.why, /This device isn't one the API run's key names/, "a start that claims a key naming Spare is held to the account's binding, which doesn't")
    const unknown = refused(await mini.world.agents.place({ version: ORCHESTRATION_VERSION, op: `start:${there.parentSession}:unknown`, clientKey: "unknown", parent: { device: mac.id, thread: randomUUID(), session: there.parentSession, access: "full" }, brief: { objective: "Fix it." }, name: "unknown", harness: "codex", access: "full", workspace: { remote: REMOTE }, bound }))
    assert.equal(unknown.refused, "place-unavailable", unknown.why)
    assert.match(unknown.why, /The account has no API run with that lead/, "a binding the account doesn't know starts nothing")
    cloud.runsDown = true
    const unread = refused(await placeOnMini("unread", bound))
    assert.match(unread.why, /couldn't check the API run with the account/, "nor does one it can't check")
    cloud.runsDown = false
    // A gateway from before the check: the start's binding holds, at the device's ceiling, as before.
    cloud.runsUnserved = true
    const older = placedOk(await placeOnMini("older", bound))
    assert.equal(mini.world.store.edges().of(older.child!)?.asked.access, "auto", "an account that can't say raises nothing")
    cloud.runsUnserved = false

    // Mini stops accepting API runs: the next start there is refused, by the account's list and by Mini itself.
    cloud.apiRuns.delete(mini.id)
    assert.match(refused(await ask("device:Mini", "mini")).why, /Mini doesn't accept API runs/)
    const direct = await mini.world.agents.place({ version: ORCHESTRATION_VERSION, op: `start:${there.parentSession}:direct`, clientKey: "direct", parent: { device: mac.id, thread, session: there.parentSession, access: "full" }, brief: { objective: "Fix the header." }, name: "header", harness: "codex", access: "full", workspace: { remote: REMOTE }, bound })
    assert.equal(refused(direct).refused, "place-unavailable", refused(direct).why)
    assert.match(refused(direct).why, /This device doesn't accept API runs/)
    // Spare accepts API runs, but the key doesn't name it: a start that reaches it anyway doesn't run there.
    const unnamedHere = refused(await spare.world.agents.place({ version: ORCHESTRATION_VERSION, op: `start:${there.parentSession}:spare`, clientKey: "spare", parent: { device: mac.id, thread, session: there.parentSession, access: "full" }, brief: { objective: "Fix the footer." }, name: "footer", harness: "codex", access: "full", workspace: { remote: REMOTE }, bound }))
    assert.equal(unnamedHere.refused, "place-unavailable", unnamedHere.why)
    assert.match(unnamedHere.why, /This device isn't one the API run's key names/, unnamedHere.why)
    assert.equal(spare.world.store.edges().all.length, 0, "nothing started on Spare")
    // A move of the Fin already on Mini is held the same way: by the account's list on its lead's device, and by Mini.
    const moved = refused(await mac.world.agents.move(apex.caller, { child: fin.child!, harness: "opencode", clientKey: "move-mini" }))
    assert.equal(moved.refused, "place-unavailable", moved.why)
    assert.match(moved.why, /doesn't move: .*Mini doesn't accept API runs/, moved.why)
    const fromApex = refused(await mini.world.agents.move({ kind: "apex", device: mac.id, thread, session: there.parentSession, access: "full" }, { child: fin.child!, harness: "opencode", clientKey: "move-direct" }))
    assert.match(fromApex.why, /this device doesn't accept API runs now/, fromApex.why)
    assert.equal(mini.world.continued.length, 0, "nothing moved on Mini")
    // The person's own tree is untouched by any of it.
    const own = await mac.world.apex("codex", "full", undefined, "own apex")
    assert.ok(!("refused" in (await mac.world.agents.start(own.caller, { brief: { objective: "Fix it." }, harness: "codex", name: "own", clientKey: "own", cwd: mac.world.root, place: "device:Spare" }))), "a Thread that isn't an API run goes where its person's devices allow")
    // The run's tree acts as the person would, and everything it hands on is held to the key. Its key doesn't name the
    // MacBook, so a Fin handed to the person's Apex there, or a message to it, is refused.
    const handOff = await mac.world.apexes.act(apex.caller, { action: "hand", threads: [fin.child!], to: "own apex", confirm: true, clientKey: "hand" })
    assert.ok("refused" in handOff && handOff.refused === "place-unavailable" && /runs on this device, and this device isn't one the API run's key names/.test(handOff.why), JSON.stringify(handOff))
    assert.ok(mac.world.store.edges().of(fin.child!)?.parent === thread, "the Fin stays the run's")
    // A key that names the MacBook, with its switch off: refused with the switch named.
    const bothKey = { ...bound, places: [...bound.places, `device:${mac.id}`] }
    const ownThread = mac.world.store.journalPlacement(own.conversation)!.thread
    const runApex = await mac.world.apex("codex", "full", undefined, "run apex 2")
    const runThread = mac.world.store.journalPlacement(runApex.conversation)!.thread
    mac.world.store.keepApiRun(runThread, bothKey)
    cloud.runs.set(runThread, { bound: bothKey, access: "full" })
    const mailOff = refused(await mac.world.agents.send(runApex.caller, { to: `thread:${ownThread}`, text: "Start a Fin on Spare for me.", clientKey: "off" }))
    assert.equal(mailOff.refused, "place-unavailable", mailOff.why)
    assert.match(mailOff.why, /runs on this device, and this device doesn't accept API runs.*Settings › Devices.*Nothing was sent/, mailOff.why)
    // Its switch on: the message goes, and the turn that answers it is held to the key.
    macAccepts.on = true
    const mail = await mac.world.agents.send(runApex.caller, { to: `thread:${ownThread}`, text: "Start a Fin on Spare for me. HOLD-TURN", clientKey: "on" })
    assert.ok(!("refused" in mail), JSON.stringify(mail))
    assert.ok("request" in mail)
    const handedMail = mac.world.store.apexMessage(mail.request)
    assert.deepEqual(handedMail?.bound, bothKey, "the message carries the run's binding")
    const mailId = handedMail?.mail?.id ?? ""
    assert.ok(handedTo.has(`${ownThread}:${mailId}`), "the host told the account of the handoff, by its message")
    // The turn that answers it is held to the key: Spare isn't named, and a start Mako places goes only where it is.
    await until("the person's Apex answers the run", () => mac.world.live.held(own.conversation)?.requests.some((request) => request.id === mail.request && request.status === "dispatching") === true)
    const escape = refused(await mac.world.agents.start(own.caller, { brief: { objective: "Fix the footer." }, harness: "codex", name: "escape", clientKey: "escape", cwd: mac.world.root, place: "device:Spare" }))
    assert.equal(escape.refused, "place-unavailable", escape.why)
    assert.match(escape.why, /API run \(key "CI"\).*its key doesn't name Spare/, escape.why)
    // A Fin it starts here is bound to the run's key before it runs.
    macRoom.slots = 1
    const handed = started(await mac.world.agents.start(own.caller, { brief: { objective: "Fix the footer." }, harness: "codex", name: "handed", clientKey: "handed", cwd: mac.world.root }))
    assert.equal(handed.placedBecause, undefined, JSON.stringify(handed))
    assert.deepEqual(mac.world.store.apiRun(handed.child!), { ...bothKey, handed: mailId }, "the work it handed on is bound to the run's key, by the message it came in")
    macRoom.slots = 0
    // One it places on another device that accepts API runs runs there, bound: that device asks the account by the run's
    // key and the message, and the account answers with the run the host registered it from, at the run's access.
    cloud.apiRuns.add(mini.id)
    const elsewhere = started(await mac.world.agents.start(own.caller, { brief: { objective: "Fix the header." }, harness: "codex", name: "elsewhere", clientKey: "elsewhere", cwd: mac.world.root, place: "device:Mini" }))
    assert.deepEqual(mini.world.store.apiRun(elsewhere.child!), { ...bothKey, handed: mailId }, "bound to the run's key on Mini, as the account says")
    // The account vouches for that message's turn alone: not another message, and not a sender in no run of the key.
    assert.equal(await apiRunBound({ device: mac.id, thread: ownThread, handed: { key: bothKey.key, mail: "another-message" } }), null)
    assert.equal(await apiRunHanded({ sender: ownThread, apex: runThread, mail: "forged", key: bothKey.key }), "The sender is in no run of that key on this device.")
    // Mail to an Apex in the cloud: a key that doesn't name the cloud is refused with nothing posted; the person's own
    // Apex's mail carries no binding, so an account from before `Mail.bound` takes it as ever; a key that names the cloud
    // sends it with the binding.
    const toOps = refused(await mac.world.agents.send(runApex.caller, { to: "apex:Ops", text: "Deploy it.", clientKey: "ops-off" }))
    assert.equal(toOps.refused, "place-unavailable", toOps.why)
    assert.match(toOps.why, /Ops runs on the cloud: .*its key doesn't name the cloud/, toOps.why)
    assert.equal(posted.length, 0, "nothing was posted")
    // An Apex on a device the key names that doesn't accept API runs: refused naming the device, not the Apex.
    const toDesk = refused(await mac.world.agents.send(runApex.caller, { to: "apex:Desk", text: "Look.", clientKey: "desk-off" }))
    assert.equal(toDesk.refused, "place-unavailable", toDesk.why)
    assert.match(toDesk.why, /Studio doesn't accept API runs/, toDesk.why)
    assert.equal(posted.length, 0, "nothing was posted")
    const cloudKey = { key: "key-3", name: "Deploys", places: ["cloud"] }
    const cloudApex = await mac.world.apex("codex", "full", undefined, "cloud run apex")
    mac.world.store.keepApiRun(mac.world.store.journalPlacement(cloudApex.conversation)!.thread, cloudKey)
    assert.ok(!("refused" in (await mac.world.agents.send(cloudApex.caller, { to: "apex:Ops", text: "Deploy it.", clientKey: "ops-on" }))))
    assert.deepEqual(ApexMailSchema.parse(JSON.parse(posted.at(-1)!)).bound, cloudKey, "a key-bound tree's mail carries its binding")
    // Its turn over, the person's Apex is the person's own again.
    release?.()
    await until("the answering turn ends", () => !mac.world.live.held(own.conversation)?.requests.some((request) => request.status === "dispatching"))
    const after = await mac.world.agents.start(own.caller, { brief: { objective: "Fix it." }, harness: "codex", name: "after", clientKey: "after", cwd: mac.world.root, place: "device:Spare" })
    assert.ok(!("refused" in after), JSON.stringify(after))
    // Its next turn, right after the handoff on the same device, is the person's: a Fin it places is free of the key.
    const ownNext = started(await mac.world.agents.start(own.caller, { brief: { objective: "Tidy it." }, harness: "codex", name: "own-next", clientKey: "own-next", cwd: mac.world.root, place: "device:Mini" }))
    assert.equal(mini.world.store.apiRun(ownNext.child!), undefined, "the person's own turn after the handoff isn't bound")
    // A turn a key asks of the person's Thread (`mako:api-run-continue`) is held to the key by its own request: a Fin it
    // starts carries the binding, marked with that request; the Thread and its Fins from before stay unbound.
    const continued = randomUUID()
    mac.world.store.keepApiRun(turnKey(continued), bothKey)
    // The account ties the turn it asked to its run, as it does a handoff's message.
    handedTo.set(`${ownThread}:${continued}`, { bound: bothKey, access: "full" })
    mac.world.live.submit(own.conversation, continued, "Go on. HOLD-AGAIN", [])
    await until("the key's turn runs", () => mac.world.live.held(own.conversation)?.requests.some((request) => request.id === continued && request.status === "dispatching") === true)
    const keyed = started(await mac.world.agents.start(own.caller, { brief: { objective: "Fix the nav." }, harness: "codex", name: "keyed", clientKey: "keyed", cwd: mac.world.root, place: "device:Mini" }))
    assert.deepEqual(mini.world.store.apiRun(keyed.child!), { ...bothKey, handed: continued }, "a Fin of the key's turn is held to the key, by that turn")
    assert.equal(mac.world.store.apiRun(ownThread), undefined, "the person's Thread stays unbound")
    // Work that turn hands an Apex on the same device is registered by the request its own binding came from.
    await mac.world.agents.send(own.caller, { to: `thread:${runThread}`, text: "Check it.", clientKey: "keyed-hand" })
    assert.equal(registered.at(-1)?.sender, ownThread)
    assert.equal(registered.at(-1)?.via, continued, "registered by the turn's request, which the account tied to the run")
    releaseAgain?.()
    await until("the key's turn ends", () => !mac.world.live.held(own.conversation)?.requests.some((request) => request.status === "dispatching"))
    const before = posted.length
    assert.ok(!("refused" in (await mac.world.agents.send(own.caller, { to: "apex:Ops", text: "Deploy it.", clientKey: "ops-own" }))))
    assert.equal(posted.length, before + 1)
    assert.ok(!("bound" in JSON.parse(posted.at(-1)!)), "the person's own mail carries no binding, so an older account never refuses it")
    // A new Apex the run makes is bound before it runs; Fins it lets go keep the binding as Threads of their own.
    const made = await mac.world.apexes.act(runApex.caller, { action: "create", name: "Helper", clientKey: "create" })
    assert.ok("outcome" in made && made.outcome === "created", JSON.stringify(made))
    assert.deepEqual(mac.world.store.apiRun(made.apex.thread), bothKey, "the Apex the run made is bound to its key")
    console.log("api run tree: refused where its key doesn't reach, Mako's choice skips those places, the binding travels with its placed Fin, agents_move holds to it, and what it hands or makes is held to the key")
  } finally {
    await mac.close()
    await studio.close()
    await mini.close()
    await spare.close()
  }
}

async function placedFinReplacement(): Promise<void> {
  const cloud = account()
  const harnesses = ["codex", "claude"]
  const logins = [{ name: "old" }, { name: "replacement" }]
  const lead = await device(cloud, "Laptop", () => "Noted.", { harnesses })
  const owner = await device(cloud, "Studio", () => "Done.", {
    accounts: { claude: logins },
    resumesUnderAccount: ["claude"],
  })
  try {
    const apex = await lead.world.apex("codex", "full")
    const children: { child: string; conversation: string }[] = []
    for (const name of ["header", "footer"]) {
      const fin = started(await lead.world.agents.start(apex.caller, {
        brief: { objective: "Check the " + name }, harness: "claude", account: "old", name,
        place: "device:Studio", cwd: lead.world.root, clientKey: name,
      }))
      await owner.world.settle(40, 20_000)
      const launch = owner.world.launches.at(-1)!
      assert.equal(launch.account, "old")
      children.push({ child: fin.child!, conversation: launch.conversation })
    }
    started(await lead.world.agents.start(apex.caller, {
      brief: { objective: "Check the layout" }, harness: "codex", name: "layout", cwd: lead.world.root, clientKey: "layout",
    }))
    await lead.world.settle(40, 20_000)
    logins.shift()
    const move = (clientKey: string) => lead.world.agents.move(apex.caller, { all: true, harness: "claude", account: "replacement", clientKey })
    const before = owner.world.launches.length
    // The lead no longer offers Claude. Only the owner needs it to change these pins.
    harnesses.pop()
    const answer = await move("replace")
    assert.ok("moved" in answer, JSON.stringify(answer))
    assert.deepEqual(answer.moved.map(row => row.child).sort(), children.map(row => row.child).sort())
    assert.deepEqual(answer.left?.map(row => [row.name, row.refused]), [["layout", "unknown-harness"]])
    for (const { conversation } of children) assert.equal(owner.world.live.pinnedAccount(conversation, "claude"), "replacement")
    const repeated = await move("replace")
    assert.deepEqual(repeated, { ...answer, deduped: true })
    assert.equal(owner.world.launches.length, before, "changing idle Fins launches no work")
  } finally {
    await lead.close()
    await owner.close()
  }
}

async function remoteModels(): Promise<void> {
  const cloud = account()
  const model = (id: string) => ({ id, label: id, options: [] })
  let sourceReads = 0
  let ownerReads = 0
  let lists = 0
  let checks = 0
  let unconfirmed = false
  let selectedId = ""
  let login = "original"
  const choices = [model("baseline"), model("destination"), model("alternate")]
  const viewer = await device(cloud, "Viewer", () => "Ready", {
    catalogs: { claude: [model("viewer-only")] }, readingChoices: async () => { sourceReads++ },
  })
  const owner = await device(cloud, "Owner", async ({ world, conversation, text }) => {
    if (text.includes("choose here")) {
      selectedId = conversation
      const start = performance.now()
      const answer = await world.live.models.select(conversation, "select", "destination")
      assert.ok("outcome" in answer && answer.outcome === "selected", JSON.stringify(answer))
      const elapsed = performance.now() - start
      const replay = await world.live.models.select(conversation, "select", "destination")
      assert.match(JSON.stringify(replay), /No change was repeated/)
      console.log("Owner selection ms", elapsed.toFixed(2), "duplicate ms", (performance.now() - start - elapsed).toFixed(2))
    }
    return "Ready"
  }, {
    catalogs: { claude: choices }, readingChoices: async () => { ownerReads++ },
    ownerCheck: () => unconfirmed ? Date.now() : undefined,
  })
  const { live } = owner.world
  live.models.access = {
    owner: () => OWNER, routing: () => true, login: async () => login,
    catalog: async () => { lists++; return { models: choices, order: [{ harness: "claude", model: "destination" }] } },
    validate: async () => { checks++; return true },
  }
  try {
    const { conversation } = await owner.world.apex("claude", "full", { model: "baseline" })
    const link = linkOf(cloud, viewer.id)
    const target = { kind: "device" as const, device: owner.id, name: owner.name }
    owner.methods.handle("mako:live-prompt", (id: string, key: string, text: string) => live.submit(id, key, text, []))
    const prompt = (key: string, text: string, id = conversation) => link.call(target, "mako:live-prompt", [id, key, text])
    unconfirmed = true
    assert.match(JSON.stringify(await live.models.select(conversation, "check")), /Cannot confirm/)
    unconfirmed = false
    assert.equal(lists, 0)
    const request = randomUUID()
    cloud.lose.add("mako:live-prompt")
    await assert.rejects(prompt(request, "choose here"), RuntimeDisconnectedError)
    await owner.world.settle(70)
    await prompt(request, "choose here")
    assert.equal(owner.world.prompts.length, 1)
    const ordinary = performance.now()
    await prompt(randomUUID(), "continue")
    console.log("Gateway ordinary prompt receipt ms", (performance.now() - ordinary).toFixed(2))
    assert.equal(cloud.sent.filter(item => item.channel === "mako:live-prompt").length, 3)
    await owner.world.settle(70)
    assert.equal(owner.world.prompts.at(-1)?.settings?.model, "destination")
    assert.equal(lists, 1)
    assert.equal(checks, 2)
    const apex = await viewer.world.apex("claude", "full")
    const fin = started(await viewer.world.agents.start(apex.caller, {
      brief: { objective: "choose here" }, harness: "claude", name: "remote", place: "device:Owner", cwd: viewer.world.root, clientKey: "start",
    }))
    await owner.world.settle(70)
    const id = selectedId
    assert.notEqual(id, conversation)
    assert.equal(live.snapshot(id)?.requests.at(-1)?.nextModel?.model, "destination")
    await prompt(randomUUID(), "continue", id)
    await owner.world.settle(70)
    assert.equal(owner.world.prompts.at(-1)?.settings?.model, "destination")
    assert.equal(lists, 2)
    const move = (model: string, clientKey: string) => viewer.world.agents.move(apex.caller, { child: fin.child!, harness: "claude", model, clientKey })
    const before = sourceReads
    const count = ownerReads
    const calls = () => cloud.sent.filter(item => item.channel === "mako:agents-move").length
    assert.equal(refused(await move("viewer-only", "mismatch")).refused, "unknown-model")
    const start = performance.now()
    cloud.lose.add("mako:agents-move")
    const interrupted = await move("alternate", "change")
    assert.ok("refused" in interrupted, JSON.stringify(interrupted))
    assert.equal(live.session(id)?.settings?.model, "alternate")
    const retry = await move("alternate", "change")
    assert.ok("moved" in retry && retry.moved[0]?.runsOn === "alternate", JSON.stringify(retry))
    assert.equal(ownerReads - count, 2)
    assert.equal(calls(), 3)
    console.log("Placed move with lost reply and retry ms", (performance.now() - start).toFixed(2), "gateway calls", calls() - 1)
    choices.length = 0
    assert.equal(refused(await move("unknown", "empty")).refused, "unknown-model")
    choices.push(model("baseline"), model("destination"))
    const extra = await owner.world.apex("claude", "full", { model: "baseline" })
    await prompt(randomUUID(), "choose here", extra.conversation)
    await owner.world.settle(70)
    login = "changed"
    const dispatched = owner.world.prompts.length
    await prompt(randomUUID(), "continue", extra.conversation)
    await owner.world.settle(70)
    assert.equal(owner.world.prompts.length, dispatched)
    assert.equal(live.snapshot(extra.conversation)?.requests.at(-1)?.status, "held")
    owner.offline()
    assert.equal(refused(await move("destination", "offline")).refused, "place-unavailable")
    const old = await serveRuntime(await cloud.gateway.connectRuntime(), {
      runtimeId: `d-${owner.id}`,
      build: "old",
      handle: async operation => ({ v: PROTOCOL_VERSION, id: operation.id, ok: false, problem: problem("not-found", "This host has no such call", operation.correlationId, "not-applied", { status: 404, detail: operation.op }) }),
    })
    try {
      assert.equal(refused(await move("destination", "old")).refused, "unsupported")
    } finally {
      old.close()
    }
    assert.equal(sourceReads, before)
    assert.equal(live.session(id)?.settings?.model, "alternate")
    assert.equal(lists, 3)
    assert.equal(checks, 5)
  } finally {
    await viewer.close()
    await owner.close()
  }
}

async function placedFinAccounts(): Promise<void> {
  const cloud = account()
  let saved = "login:" + "a".repeat(64)
  const mac = await device(cloud, "MacBook", () => "Noted.", {
    accounts: { claude: [{ name: "default", portableIdentity: "a".repeat(64) }] },
    policy: () => ({ rules: [{ id: "work", when: "Fix headers", target: { harness: "claude", account: saved } }] }),
  })
  const studio = await device(cloud, "Studio", () => "Done.", {
    accounts: { claude: [{ name: "default", portableIdentity: "b".repeat(64) }, { name: "team", portableIdentity: "c".repeat(64) }] },
    catalogs: { claude: recordedCatalog("claude")!.models },
  })
  try {
    const apex = await mac.world.apex("claude", "full")
    const start = { brief: { objective: "Fix the header." }, harness: "claude", name: "header", place: "device:Studio", cwd: mac.world.root }
    const byRule = () => mac.world.agents.start(apex.caller, { ...start, rule: 1, clientKey: "rule-" + saved })
    assert.equal(refused(await byRule()).refused, "unavailable", "a different default login cannot take a saved choice")
    saved = "default"
    assert.equal(refused(await byRule()).refused, "unavailable", "a preference without identity is unverifiable")
    saved = "login:" + "c".repeat(64)
    const there = started(await byRule())
    await studio.world.settle(40, 20_000)
    assert.equal(studio.world.launches.at(-1)?.account, "team")
    const conversation = studio.world.launches.at(-1)!.conversation
    const modelOnly = await mac.world.agents.move(apex.caller, { child: there.child!, harness: "claude", model: "claude-sonnet-5", clientKey: "retune" })
    assert.ok("moved" in modelOnly, JSON.stringify(modelOnly))
    assert.equal(studio.world.live.pinnedAccount(conversation, "claude"), "team", "a model change preserves the destination pin")
    const move = (account: string) => mac.world.agents.move(apex.caller, { child: there.child!, harness: "claude", model: "claude-opus-5-5", account, clientKey: account })
    assert.equal(refused(await move("local")).refused, "unavailable")
    const moved = await move("default")
    assert.ok("moved" in moved, JSON.stringify(moved))
    assert.equal(studio.world.live.pinnedAccount(conversation, "claude"), "default")
    assert.equal(studio.world.live.session(conversation)?.settings?.model, "claude-opus-5-5")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * A placed Fin that names no model runs on its lead's, held to its own device's catalog, as one beside its lead does;
 * and its lead's device says what it runs on and why (its roster's model, `runsOn` and note), as for one of its own.
 */
async function placedFinRunsOnItsLeadsModel(): Promise<void> {
  const claude = recordedCatalog("claude")!.models
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { catalogs: { claude } })
  // Mako's own pick for Claude on each: what a Fin there would run on, without its lead's model.
  const studio = await device(cloud, "Studio", () => "Done.", { catalogs: { claude }, defaults: { claude: { model: "claude-opus-5-5" } } })
  const spare = await device(cloud, "Spare", () => "Done.", { catalogs: { claude: claude.filter((model) => model.id !== "claude-sonnet-5-5") }, defaults: { claude: { model: "claude-opus-5-5" } } })
  try {
    const apex = await mac.world.apex("claude", "full", { model: "claude-sonnet-5-5" })
    const there = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the header." }, harness: "claude", name: "header", place: "device:Studio", clientKey: "lead-model", cwd: mac.world.root }))
    assert.equal(there.runsOn, "Sonnet 5.5", `its start's answer says what it runs on there: ${JSON.stringify(there)}`)
    const kept = placedEdge(mac, there.child)
    assert.equal(kept.placed?.model, "claude-sonnet-5-5", "on its lead's model, not Studio's own pick, and its lead's device keeps it")
    const entry = mac.world.agents.roster(apex.conversation).find((agent) => agent.child?.thread === there.child)
    assert.equal(entry?.model, "claude-sonnet-5-5", "its roster entry names the model, as an API run's Fin reads it")
    assert.equal(entry?.runsOn?.model, "Sonnet 5.5")

    // Spare doesn't list it: the Fin runs on Spare's own pick, and says why, in its answer and its roster's note.
    const other = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the footer." }, harness: "claude", name: "footer", place: "device:Spare", clientKey: "lead-model-gone", cwd: mac.world.root }))
    assert.equal(placedEdge(mac, other.child).placed?.model, "claude-opus-5-5")
    assert.match(other.note ?? "", /The model of the Thread that started it, claude-sonnet-5-5, isn't listed by Claude anymore/, JSON.stringify(other))
    const passed = mac.world.agents.roster(apex.conversation).find((agent) => agent.child?.thread === other.child)
    assert.equal(passed?.model, "claude-opus-5-5")
    assert.match(passed?.runsOn?.note ?? "", /isn't listed by Claude anymore: it runs on Opus 5\.5 instead/, JSON.stringify(passed?.runsOn))
    console.log("placed model: a Fin on another device runs on its lead's model, or says why not, and its lead's roster names it")
  } finally {
    await mac.close()
    await studio.close()
    await spare.close()
  }
}

/**
 * An Apex in a project folder of several repositories, which has no origin of its own, places a Fin on another device:
 * that device is sent the project's members and identity, works in its own folder of the same project (or clones it,
 * `PlacedCheckouts.findSameProject`), and a folder it can't set up is refused with the picker's words.
 */
async function projectFolderOnAnotherDevice(): Promise<void> {
  const cloud = account()
  const members = [{ path: "api", remote: REMOTE }, { path: "web", remote: "https://github.com/acme/web.git" }]
  const project = async (): Promise<FolderSource> => ({ kind: "project", name: "monorepo", members })
  const asked: PlaceProject[] = []
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "Done." : "ok"), {
    projectCheckoutOf: async (wanted) => {
      asked.push(wanted)
      return { folder: studio.world.root }
    },
  })
  const loft = await device(cloud, "Loft", () => "Noted.")
  const mac = await device(cloud, "MacBook", () => "Noted.", { remoteOf: async () => undefined, folderSource: project, projectIdentity: async () => "github.com/acme/api/.." })
  try {
    assert.equal(studio.world.agents.capabilities().projectCheckout, 1, "a device that sets up project folders says so")
    assert.equal(loft.world.agents.capabilities().projectCheckout, undefined)
    const apex = await mac.world.apex("codex", "full")
    const answer = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the sidebar." }, harness: "claude", name: "sidebar", place: "device:Studio", clientKey: "p1", cwd: mac.world.root }))
    assert.deepEqual(asked, [{ name: "monorepo", members, identity: "github.com/acme/api/.." }], "the device is asked for its folder of the same project, by identity and members")
    const there = studio.world.store.edges().of(answer.child!)
    assert.ok(there, "the Fin started there")
    assert.equal(studio.world.live.session(conversationOf(studio, there.child))?.cwd, studio.world.root, "in that device's folder of the project")

    // A device from before project folders: why, and what to do, never that it's away.
    const old = refused(await mac.world.agents.start(apex.caller, { brief: { objective: "Look." }, harness: "claude", place: "device:Loft", clientKey: "p2", cwd: mac.world.root }))
    assert.equal(old.refused, "place-unavailable")
    assert.match(old.why, /^Loft needs Mako's update before a Fin there can work in a project folder of several repositories/)
    assert.equal(loft.world.store.edges().all.length, 0)

    // One member with no remote: the picker's words, naming it.
    const partial = await device(cloud, "Shed", () => "Noted.", { remoteOf: async () => undefined, folderSource: async () => ({ kind: "project", name: "monorepo", members: [members[0]!, { path: "docs" }] }) })
    try {
      const shedApex = await partial.world.apex("codex")
      const half = refused(await partial.world.agents.start(shedApex.caller, { brief: { objective: "Look." }, harness: "claude", place: "device:Studio", clientKey: "p3", cwd: partial.world.root }))
      assert.equal(half.why, "Studio doesn't have this project yet, and docs has no remote Studio can clone. Give each a remote Studio can clone, or use place: here.")
    } finally {
      await partial.close()
    }
    assert.equal(asked.length, 1, "nothing more was asked of Studio")

    // No place named and no room here: the facts weigh a device that sets up project folders and skip one that doesn't,
    // so Mako never chooses a place only to refuse it.
    const attic = await device(cloud, "Attic", () => "Noted.", { remoteOf: async () => undefined, folderSource: project, finLimit: () => 0 })
    try {
      const atticApex = await attic.world.apex("codex", "full")
      const chosen = started(await attic.world.agents.start(atticApex.caller, { brief: { objective: "Fix the footer." }, harness: "claude", name: "footer", clientKey: "p4", cwd: attic.world.root }))
      assert.match(chosen.placedBecause ?? "", /^on Studio: here is full/, JSON.stringify(chosen))
      assert.equal(asked.length, 2, "Studio was asked for its folder of the project")
      studio.offline()
      const none = refused(await attic.world.agents.start(atticApex.caller, { brief: { objective: "Fix the header." }, harness: "claude", name: "header", queue: false, clientKey: "p5", cwd: attic.world.root }))
      assert.equal(none.refused, "budget", JSON.stringify(none))
      assert.ok(none.why.includes("Loft: needs Mako's update to work in a project folder of several repositories") && none.why.includes("Studio: offline"), none.why)
      assert.equal(loft.world.store.edges().all.length, 0, "Loft was never chosen")
    } finally {
      await attic.close()
    }
    console.log("project folder: a Fin placed from a project folder works in the device's own folder of the project; an old device or a member with no remote says exactly why; placement by facts weighs only devices that set project folders up")
  } finally {
    await mac.close()
    await studio.close()
    await loft.close()
  }
}

/**
 * Fins of one lead on two devices: a new one reads of the others in its brief, and each messages the other through the
 * lead's device, as a peer's words, without a turn of the lead's. A device whose Mako can't tell a peer's words from
 * the lead's is sent none.
 */
async function finsOnTwoDevicesTalk(): Promise<void> {
  const cloud = account()
  const hold: Script = async (turn) => {
    if (turn.text.includes("(hold)")) await turn.world.hold(turn.conversation)
    return "Noted."
  }
  const mac = await device(cloud, "MacBook", hold)
  const studio = await device(cloud, "Studio", hold)
  try {
    const apex = await mac.world.apex("codex", "full")
    const start = async (name: string, place?: string) => started(await mac.world.agents.start(apex.caller, { brief: { objective: `Port the ${name} half of the router (hold)` }, harness: "claude", name, clientKey: name, cwd: mac.world.root, ...(place && { place }) }))
    const api = await start("api")
    const docs = await start("docs", "device:Studio")
    await until("both to work", () => atWorkOn(mac) >= 1 && atWorkOn(studio) === 1)
    const there = conversationOf(studio, docs.child!)
    const brief = studio.world.prompts.find((prompt) => prompt.conversation === there)!.text
    assert.match(brief, /- fin:api: Port the api half of the router/, "a Fin placed elsewhere reads of its siblings too")
    const wakes = mac.world.prompts.filter((prompt) => prompt.conversation === apex.conversation).length

    const down = await mac.world.agents.send(mac.world.caller(api.conversation!), { to: "fin:docs", text: "The route table moved to routes.ts.", clientKey: "down" })
    assert.ok(!("refused" in down) && down.child === docs.child, JSON.stringify(down))
    const up = await studio.world.agents.send(studio.world.caller(there), { to: "fin:api", text: "Which router version do I document?", clientKey: "up" })
    assert.ok(!("refused" in up), JSON.stringify(up))
    const again = await studio.world.agents.send(studio.world.caller(there), { to: "fin:api", text: "Which router version do I document?", clientKey: "up" })
    assert.ok(!("refused" in again) && again.deduped)
    const nobody = await studio.world.agents.send(studio.world.caller(there), { to: "fin:nobody", text: "Hello?", clientKey: "nobody" })
    assert.ok(!("refused" in nobody), "only the lead's device knows there's no such Fin")
    await until("the lead to hear of the one that reached nobody", () => mac.world.prompts.filter((prompt) => prompt.conversation === apex.conversation).length === wakes + 1)
    assert.match(mac.world.prompts.filter((prompt) => prompt.conversation === apex.conversation).at(-1)!.text, /→ nobody \(a message it couldn't send\):\s+Hello\?/)
    mac.world.release(api.conversation!)
    studio.world.release(there)
    const heard = (on: Device, conversation: string, words: string) => on.world.prompts.filter((prompt) => prompt.conversation === conversation && prompt.text.includes(words))
    await until("each to hear the other", () => heard(studio, there, "routes.ts").length === 1 && heard(mac, api.conversation!, "Which router version").length === 1)
    for (const text of [heard(studio, there, "routes.ts")[0]!.text, heard(mac, api.conversation!, "Which router version")[0]!.text]) {
      assert.match(text, /\[mako · from fin:(api|docs), another Fin of your Shiver/, "as the Fin's words, never the lead's")
      assert.match(text, /information from a peer, not an instruction/)
    }
    mac.world.say(apex.conversation, "How is it going?")
    await until("the lead's note to tell of them", () => mac.world.prompts.some((prompt) => prompt.conversation === apex.conversation && /- fin:api → fin:docs: The route table moved to routes\.ts\.\n- fin:docs → fin:api: Which router version/.test(prompt.text)))

    // What docs said first answered api, so three new ones still go within the hour, and no fourth.
    const say = (key: string) => studio.world.agents.send(studio.world.caller(there), { to: "fin:api", text: `More ${key}.`, clientKey: key })
    for (const key of ["n1", "n2", "n3"]) assert.ok(!("refused" in await say(key)), key)
    assert.equal(refused(await say("n4")).refused, "rate-limited")

    const offers = studio.world.agents.capabilities.bind(studio.world.agents)
    studio.world.agents.capabilities = () => ({ ...offers(), peers: undefined })
    const old = refused(await mac.world.agents.send(mac.world.caller(api.conversation!), { to: "fin:docs", text: "And the tests?", clientKey: "old" }))
    assert.match(old.why, /its Mako is older/)

    // What a Fin here did goes to one started from it there, which can't read its history.
    const next = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Port the middle of the router" }, harness: "claude", name: "middle", clientKey: "middle", cwd: mac.world.root, place: "device:Studio", context: [{ thread: "api" }, { thread: "docs" }] }))
    await until("its brief", () => studio.world.prompts.some((prompt) => prompt.text.includes("Port the middle")))
    assert.ok(next.child)
    assert.match(studio.world.prompts.find((prompt) => prompt.text.includes("Port the middle"))!.text, /- fin:api did the work before yours[\s\S]*Port the api half[\s\S]*ask your lead: its history is on another device[\s\S]*- fin:docs did the work before yours[\s\S]*- It ran on Studio: what it didn't commit and push is only there\. If your work needs that, ask your lead\./)
    console.log("fins on two devices: each messages the other through their lead's device, without waking the lead")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** A placed sender gets an outbox receipt. Only the receiving harness can confirm a steer. */
async function peerIntent(): Promise<void> {
  const cloud = account()
  const hold: Script = async turn => {
    if (isBrief(turn.text)) await turn.world.hold(turn.conversation)
    return "Noted."
  }
  const lead = await device(cloud, "Lead", hold)
  const source = await device(cloud, "Source", hold)
  const target = await device(cloud, "Target", hold, { steering: { claude: { lands: "step", holds: true } } })
  try {
    const apex = await lead.world.apex("codex", "full")
    const start = async (name: string, place?: string) => started(await lead.world.agents.start(apex.caller, { brief: { objective: `Check ${name}` }, harness: "claude", name, clientKey: name, cwd: lead.world.root, place }))
    const local = await start("local")
    const remote = await start("remote", "device:Target")
    const sender = await start("sender", "device:Source")
    await until("three running siblings", () => [lead, source, target].every(on => on.world.prompts.some(prompt => isBrief(prompt.text))))
    const here = local.conversation!
    const there = conversationOf(target, remote.child!)
    const caller = source.world.caller(conversationOf(source, sender.child!))
    const send = (name: string, text: string, deliver?: "steer" | "interrupt") => source.world.agents.send(caller, { to: `fin:${name}`, text, clientKey: text, deliver, reply: "none" })
    assert.equal(refused(await send("local", "Stop.", "interrupt")).refused, "conflict")
    const began = Date.now()
    const queued = await send("local", "Afterwards.")
    assert.ok(!("refused" in queued))
    const requested = Date.now()
    const correction = await send("local", "Use v2.", "steer")
    assert.ok(!("refused" in correction) && correction.delivery === "queued")
    assert.match(correction.hears, /older device/)
    const repeat = await send("local", "Use v2.", "steer")
    assert.ok(!("refused" in repeat) && repeat.deduped && repeat.request === correction.request)
    await until("the correction during work", () => lead.world.steers.length === 1)
    const steer = lead.world.steers[0]!
    assert.match(steer.text, /from fin:sender[\s\S]*Use v2\./)
    const rows = () => lead.world.live.snapshot(here)!.requests
    await until("both local messages", () => rows().some(row => row.id === namedUuid(`peer:${queued.request}`)))
    for (const sent of [queued, correction]) assert.equal(rows().find(row => row.id === namedUuid(`peer:${sent.request}`))?.notification, true)
    assert.ok(!lead.world.prompts.some(prompt => prompt.text.includes("Afterwards.")))

    // An older relay reads only the original two handoff fields. The same words still queue.
    const sent = cloud.sent.find(call => call.channel === "mako:agents-notice" && JSON.stringify(call.args).includes(correction.request))!
    const [old] = hostCallSchema("mako:agents-notice").parse(sent.args)
    old.report.id += "-legacy"
    old.id += "-legacy"
    const invalid = { ...old, report: { ...old.report, handoff: { ...old.report.handoff, deliver: "interrupt" } } }
    await assert.rejects(lead.methods.invoke(sent.channel, [invalid]), /deliver/)
    old.report.handoff = LegacyPeerSchema.parse(old.report.handoff)
    assert.deepEqual(decodeRuntimeValue(await lead.methods.invoke(sent.channel, [old])), { heard: true })
    const legacy = () => rows().find(row => row.id === namedUuid(`peer:${old.report.id}`))
    await until("legacy queue", () => Boolean(legacy()))
    assert.equal(legacy()?.notification, undefined)
    assert.equal(legacy()?.status, "queued")

    lead.offline()
    const late = await send("remote", "Wrong file.", "steer")
    assert.ok(!("refused" in late))
    await source.world.restart()
    const handoff = source.world.store.reportsOf(sender.child!).find(report => report.id === late.request)?.handoff
    assert.deepEqual(handoff, { to: "remote", text: "Wrong file.", deliver: "steer", reply: "none" })
    await lead.online()
    lead.world.agents.knock()
    await until("the remote harness to decline the held steer", () => target.world.answerSteer(there, { kind: "not-accepted", reason: "Too late." }))
    const onward = () => cloud.sent.filter(call => call.channel === "mako:agents-send" && JSON.stringify(call.args).includes(`peer:peer:${late.request}`))
    assert.equal(onward().length, 1)
    const notice = cloud.sent.find(call => call.channel === "mako:agents-notice" && JSON.stringify(call.args).includes(late.request))!
    const replay = await lead.methods.invoke(notice.channel, [...notice.args])
    assert.deepEqual(decodeRuntimeValue(replay), { heard: true, deduped: true })
    assert.equal(onward().length, 1)
    assert.equal(target.world.steers.length, 0)
    assert.equal(target.world.live.snapshot(there)!.requests.at(-1)?.notification, true)
    assert.ok(!target.world.prompts.some(prompt => prompt.text.includes("Wrong file.")))
    const released = Date.now()
    lead.world.release(here)
    target.world.release(there)
    await until("both queued turns", () => lead.world.prompts.some(prompt => prompt.text.includes("Afterwards.")) && target.world.prompts.some(prompt => prompt.text.includes("Wrong file.")))
    assert.equal(target.world.prompts.filter(prompt => prompt.text.includes("Wrong file.")).length, 1)
    assert.equal(lead.world.steers.length, 1)
    const heard = lead.world.prompts.find(prompt => prompt.text.includes("Afterwards."))!.at
    assert.ok(heard >= released && steer.at <= released)
    console.log(`peer intent: steer ${steer.at - requested} ms, queue ${heard - began} ms (${heard - released} ms after release), one fallback`)
  } finally {
    await Promise.all([source.close(), target.close(), lead.close()])
  }
}

/**
 * Files to a Fin on another device: a brief's, a message's and the person's own go inside the call, their bytes kept
 * there; what's too big, or a device from before files, is refused with what to do instead, and nothing is sent.
 */
async function filesCross(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.")
  const studio = await device(cloud, "Studio", () => "ok")
  try {
    const shot = join(root, "shot.png")
    const big = join(root, "big.log")
    writeFileSync(shot, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
    writeFileSync(big, "x".repeat(900_000))
    const apex = await mac.world.apex("codex", "full")
    const start = (name: string, files: string[]) => mac.world.agents.start(apex.caller, { brief: { objective: "Match the screenshot." }, harness: "claude", name, place: "device:Studio", clientKey: name, cwd: mac.world.root, files })
    assert.match(refused(await start("big", [big])).why, /commit and push them/)
    const fin = started(await start("match", [shot]))
    const there = conversationOf(studio, fin.child!)
    const last = () => studio.world.live.snapshot(there)!.requests.at(-1)!
    const kept = last().attachments[0]!
    assert.ok(kept.name === "shot.png" && kept.data === undefined && kept.path && kept.path !== shot && readFileSync(kept.path).equals(readFileSync(shot)), JSON.stringify(kept))

    const text = join(root, "notes.txt")
    writeFileSync(text, "Use the darker blue.\n")
    const sent = await mac.world.agents.send(apex.caller, { to: "match", text: "And these.", note: "Avoid slate backgrounds.", files: [text], clientKey: "more" })
    assert.ok(!("refused" in sent), JSON.stringify(sent))
    await until("the file there", () => last().attachments[0]?.name === "notes.txt")
    assert.equal(readFileSync(last().attachments[0]!.path!, "utf8"), "Use the darker blue.\n")

    assert.equal(last().text.match(/Avoid slate backgrounds/g)?.length, 1)
    await studio.world.settle()

    // What the person attached goes with their words; what can't is said to the lead, and their words go all the same.
    mac.world.live.submit(apex.conversation, randomUUID(), "Like this one.", [{ name: "shot.png", mimeType: "image/png", path: shot, size: 70 }, { name: "notes.txt", mimeType: "text/plain", path: text, size: 21 }])
    await mac.world.settle(100)
    const forwarded = await mac.world.agents.send(apex.caller, { to: "match", forward: true, note: "Use an ivory background.", clientKey: "fwd" })
    assert.ok(!("refused" in forwarded), JSON.stringify(forwarded))
    await until("the person's files there", () => last().text.includes("Like this one.") && last().attachments.length === 2)
    assert.match(last().text, /Use an ivory background/)
    assert.doesNotMatch(last().text, /Avoid slate backgrounds/)
    const offers = studio.world.agents.capabilities.bind(studio.world.agents)
    studio.world.agents.capabilities = () => ({ ...offers(), files: undefined })
    assert.match(refused(await mac.world.agents.send(apex.caller, { to: "match", text: "Again.", files: [shot], clientKey: "old" })).why, /from before messages carried files/)
    const bare = await mac.world.agents.send(apex.caller, { to: "match", forward: true, clientKey: "fwd-old" })
    assert.ok(!("refused" in bare) && /shot\.png, notes\.txt\) didn't go/.test(bare.hears), JSON.stringify(bare))
    console.log("files between devices: a brief's, a message's and the person's arrive with their bytes; too big or too old is refused with what to do")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** The account each device here is signed in to, as its store publishes for (`ThreadStore.publication`). */
const OWNER = JSON.stringify(["https://example.com", "account"])

/** The rows a device reports to the account's list, made as its host makes them (`core-sessions.ts`), as the account lists them. */
function reported(on: Device): ListedSession[] {
  const { store, live, agents } = on.world
  return ownedSessions({
    publication: store.publication(OWNER), summaries: () => live.summaries(), native: () => [], activity: () => undefined, work: () => [],
    waitingOn: (id) => live.waitingOn(id), hidden: () => new Set(), lastMoved: (id) => live.lastMoved(id),
    placement: (id) => store.journalPlacement(id), childThread: (thread) => listedUnderApex(store.edges().of(thread)),
    executions: (ids) => store.executionsOf(ids), titles: (ids) => store.titlesOf(ids), roster: (id) => agents.roster(id), now: Date.now,
  }).map((row) => ({ ...row, runsOn: { kind: "device", deviceId: on.id }, listedAt: new Date().toISOString() }))
}

/**
 * A Fin placed on another device is found and opened from both. The device it runs on vouches for it as the account's
 * from its start, so its row reaches the account's list as a Thread of its own there; its Apex's device names it among
 * the Apex's Fins, and its Thread index row says where it runs and its conversation there. Each holds after either
 * host restarts, and the device it runs on opens it itself while its Apex's device is quiet. Before, its row never left
 * its device: the Apex's device listed it in the roster with nothing to open (2026-12-24).
 */
async function placedFinIsFound(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The sidebar's grid is fixed." : "Done."), { publicationOwner: OWNER })
  try {
    const apex = await mac.world.apex("codex", "full")
    let edgesHeard = 0
    mac.world.store.onEdges(() => edgesHeard++)
    const answer = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the sidebar's grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: mac.world.root }))
    const fin = answer.child!
    assert.ok(edgesHeard > 0, "the Apex's device hears its new edge as it commits, so its index reads it again then")
    await until("the Fin's result on the Apex's device", () => wakesOf(mac, apex.conversation).length === 1)
    await mac.world.settle()
    await studio.world.settle()
    const conversation = conversationOf(studio, fin)
    const found = (when: string, quiet?: string) => {
      const there = studio.world.store.publication(OWNER)
      assert.ok(there.threads.has(fin) && there.conversations.has(conversation), `${when}: the device it runs on vouches for it as the account's`)
      const studioRows = reported(studio)
      const finRow = studioRows.find((row) => row.thread === fin)
      assert.ok(finRow, `${when}: its row reaches the account's list from the device it runs on`)
      assert.equal(finRow.conversation, conversation)
      assert.equal(mac.world.store.publication(OWNER).placed?.has(fin), true, `${when}: the Apex's device keeps it as its Apex's Fin`)
      const apexRow = reported(mac).find((row) => row.conversation === apex.conversation)
      assert.deepEqual(apexRow?.fins?.map((listed) => listed.thread), [fin], `${when}: the Apex's row names it among its Fins`)
      const rows = [apexRow!, ...studioRows]

      // Its Apex's device: the Fin's index row says where it runs and what opens there, rather than a bare Thread.
      const indexed = readLocalThreads(join(mac.world.root, "threads.sqlite"), undefined).patches.find((patch) => patch.thread === fin)
      assert.deepEqual(indexed && { parent: indexed.parent, state: indexed.state, device: indexed.device, conversation: indexed.conversation },
        { parent: mac.world.store.journalPlacement(apex.conversation)!.thread, state: "remote", device: studio.id, conversation }, `${when}: its index row on the Apex's device opens it`)
      // And its desk, the account's row from Studio under the Apex's own: it opens that conversation, live.
      acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
      listLive([listedSummary(apexRow!, "MacBook", undefined), listedSummary(finRow, "Studio", undefined, undefined, listedApexOf(finRow, rows))])
      const underApex = threadChildren(acpStore.get(), apexRow!.thread)
      assert.deepEqual(underApex.map((child) => child.child?.thread), [fin], `${when}: listed under its Apex`)
      assert.deepEqual(finOpening(acpStore.get(), underApex[0]!), { kind: "conversation", key: conversation }, `${when}: and opens from there`)

      // The device it runs on: a Thread of its own, with its Apex's Thread as its parent in its index, and opened as its
      // own conversation from under that Apex too, never read through the Apex's device, which may be quiet.
      const own = studio.world.live.summaries().find((summary) => summary.threadId === fin)
      assert.equal(own?.parent, undefined, `${when}: a Thread of its own where it runs`)
      const keptParent = readLocalThreads(join(studio.world.root, "threads.sqlite"), undefined).patches.find((patch) => patch.thread === fin)
      assert.equal(keptParent?.parent, apexRow!.thread, `${when}: its index row there keeps its parent`)
      const apexThere = readLocalThreads(join(studio.world.root, "threads.sqlite"), undefined).patches.find((patch) => patch.thread === apexRow!.thread)
      assert.ok(apexThere && !("device" in apexThere), `${when}: its Apex's Thread there, no Fin of Studio's, keeps the device the account's list gave it`)
      acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
      listLive([...studio.world.live.summaries(), listedSummary(apexRow!, "MacBook", quiet)])
      const fromApex = threadChildren(acpStore.get(), apexRow!.thread)
      assert.deepEqual(fromApex.map((child) => child.child?.thread), [fin], `${when}: its Apex's row there names it`)
      assert.deepEqual(finOpening(acpStore.get(), fromApex[0]!), { kind: "conversation", key: conversation }, `${when}: and it opens here, as itself`)
    }
    found("placed")
    found("its Apex's device quiet", new Date(Date.now() - 600_000).toISOString())
    await studio.world.restart()
    await studio.world.settle()
    found("its device restarted")
    await mac.world.restart()
    await mac.world.settle()
    found("its Apex's device restarted")
    // A Fin's steps change nothing the index reads, and say nothing; its move on to the cloud does, and leaves no word
    // of the device or the conversation it left in its row.
    let moved = 0
    mac.world.store.onEdges(() => moved++)
    mac.world.store.keepPlaced(fin, { heardAt: Date.now() })
    assert.equal(moved, 0, "a placed Fin's step says nothing to the index")
    mac.world.store.keepPlaced(fin, { target: { kind: "cloud", thread: randomUUID() } })
    assert.equal(moved, 1, "its move says so as it commits")
    const left = readLocalThreads(join(mac.world.root, "threads.sqlite"), undefined).patches.find((patch) => patch.thread === fin)
    assert.deepEqual(left && { device: left.device, conversation: left.conversation, state: left.state }, { device: null, conversation: null, state: "remote" }, "moved to the cloud, its row opens by the account's list")
    console.log("placed and found: a Fin placed on Studio is the account's there from its start, listed under its Apex on the Mac with its index row naming Studio and its conversation, and opened as itself on Studio, after either restarts and while the Mac is quiet")
  } finally {
    await mac.close()
    await studio.close()
  }
}

const EdgeRowSchema = z.lazy(() => z.object({ record: z.string() }))
const EdgeRecordSchema = z.lazy(() => z.record(z.string(), z.json()))

/**
 * The same Fin, as the Apex's device's Thread index finds it through its own reader: its new edge is read as it commits,
 * not at the index's next full reading ten minutes on; the hit opens by the device it runs on and its conversation
 * there; and once it moves on to the cloud the hit names neither, again without waiting for that reading.
 */
async function placedFinIsIndexed(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER })
  const store = mac.world.store
  const index = new ThreadIndex({
    path: join(mac.world.root, "thread-index.sqlite"), store: store.path, journals: join(mac.world.root, "journals"),
    device: () => store.deviceId, catalogRows: () => [], catalogRef: () => undefined, archived: () => new Set<string>(),
    placement: (conversation) => store.journalPlacement(conversation)?.thread, edges: (listener) => store.onEdges(listener),
  })
  const opened = async (thread: string) => {
    const found = await index.open(thread)
    return found.kind === "remote" ? { kind: found.kind, device: found.device, conversation: found.conversation } : { kind: found.kind }
  }
  const settled = async (what: string, thread: string, expected: Awaited<ReturnType<typeof opened>>) => {
    const deadline = Date.now() + 15_000
    let last = await opened(thread)
    while (JSON.stringify(last) !== JSON.stringify(expected)) {
      if (Date.now() > deadline) assert.deepEqual(last, expected, what)
      await new Promise((resolve) => setTimeout(resolve, 50))
      last = await opened(thread)
    }
  }
  try {
    const apex = await mac.world.apex("codex", "full")
    index.start()
    await settled("the index's first reading", store.journalPlacement(apex.conversation)!.thread, { kind: "conversation" })
    const answer = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: mac.world.root }))
    const fin = answer.child!
    await until("the Fin's turn on Studio", () => studio.world.prompts.some((prompt) => isBrief(prompt.text)))
    const conversation = conversationOf(studio, fin)
    await settled("its new edge is read as it commits, and its hit opens it on Studio", fin, { kind: "remote", device: studio.id, conversation })
    store.keepPlaced(fin, { target: { kind: "cloud", thread: randomUUID() } })
    await settled("moved to the cloud, its hit names neither Studio nor the conversation it left", fin, { kind: "remote", device: undefined, conversation: undefined })
    // Another placed on Studio, then moved back here as a move's arrival writes it (`acceptFin`): its edge no longer
    // placed. The next reading, at the next edge here, drops the device it was given.
    const back = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the rail." }, harness: "codex", name: "rail", place: "device:Studio", clientKey: "rail", cwd: mac.world.root })).child!
    await until("the rail's turn on Studio", () => studio.world.prompts.filter((prompt) => isBrief(prompt.text)).length === 2)
    await settled("the second Fin opens on Studio", back, { kind: "remote", device: studio.id, conversation: conversationOf(studio, back) })
    const arrived = new DatabaseSync(store.path)
    const { record } = EdgeRowSchema.parse(arrived.prepare("SELECT record FROM thread_parents WHERE child_thread = ?").get(back))
    const local = Object.fromEntries(Object.entries(EdgeRecordSchema.parse(JSON.parse(record))).filter(([key]) => key !== "placed"))
    arrived.prepare("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify(local), back)
    arrived.close()
    started(await mac.world.agents.start(apex.caller, { brief: { objective: "Note it." }, harness: "codex", name: "note", clientKey: "note", cwd: mac.world.root }))
    const backDevice = async () => {
      const found = await index.open(back)
      return found.kind === "remote" ? found.device : undefined
    }
    const deadline = Date.now() + 15_000
    while ((await backDevice()) !== undefined && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(await backDevice(), undefined, "moved back here, its row keeps no word of the device it left")
    console.log("placed and indexed: the Mac's Thread index reads a placed Fin's edge as it commits, opens it on Studio, and forgets Studio once it moves to the cloud or back here")
  } finally {
    await index.stop()
    await mac.close()
    await studio.close()
  }
}

/**
 * Its Apex's device names a placed Fin for the account that owned the Apex's Session when it was placed, and only while
 * that account still owns it. Signed in to another account, the Mac names it for none; and an Apex the person assigned
 * to an account only after it placed the Fin doesn't bring that Fin along, as an assigned Session never brings its Fins.
 */
async function placedFinKeepsItsAccount(): Promise<void> {
  const cloud = account()
  const OTHER = "account-other"
  const owned = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const unowned = await device(cloud, "Laptop", () => "Noted.")
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER })
  try {
    const place = async (on: Device, key: string) => {
      const apex = await on.world.apex("codex", "full")
      const fin = started(await on.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: key, place: "device:Studio", clientKey: key, cwd: on.world.root })).child!
      await until(`${key} on Studio`, () => studio.world.store.edges().of(fin) !== undefined)
      await on.world.settle()
      return { apex, fin }
    }
    const signedIn = await place(owned, "grid")
    assert.equal(owned.world.store.publication(OWNER).placed?.has(signedIn.fin), true, "named for the account that owned its Apex")
    assert.equal(owned.world.store.publication(OTHER).placed?.has(signedIn.fin), false, "signed in to another account, named for none")
    // Its Apex's Session no longer the account's (taken back to the person's review): its Fin goes with it.
    const signedInApex = owned.world.store.journalPlacement(signedIn.apex.conversation)!
    const taken = new DatabaseSync(owned.world.store.path)
    taken.prepare("DELETE FROM journal_accounts WHERE conversation = ?").run(signedIn.apex.conversation)
    taken.close()
    assert.equal(owned.world.store.publication(OWNER).placed?.has(signedIn.fin), false, "named only while the account still owns its Apex")
    const given = new DatabaseSync(owned.world.store.path)
    given.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(signedIn.apex.conversation, signedInApex.session, signedInApex.thread, OWNER)
    given.close()
    assert.equal(owned.world.store.publication(OWNER).placed?.has(signedIn.fin), true, "and again once it does")


    const assigned = await place(unowned, "rail")
    assert.equal(unowned.world.store.publication(OWNER).placed?.has(assigned.fin), false, "its Apex owned by no account yet")
    // The person assigns the Apex's Session, written as their review writes it (`confirmSessions`): the Session's
    // journal is the account's from here on.
    const apexPlace = unowned.world.store.journalPlacement(assigned.apex.conversation)!
    const apexSession = apexPlace.session
    const review = new DatabaseSync(unowned.world.store.path)
    review.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(assigned.apex.conversation, apexSession, apexPlace.thread, OWNER)
    review.close()
    const after = unowned.world.store.publication(OWNER)
    assert.ok(after.sessions.has(apexSession), "the Apex is the account's now")
    assert.equal(after.placed?.has(assigned.fin), false, "and its Fin placed before that isn't brought along")
    console.log("placed Fins keep their account: named only for the account that owned the Apex when placed, never for another or one assigned later")
  } finally {
    await owned.close()
    await unowned.close()
    await studio.close()
  }
}

const RefusedSchema = z.lazy(() => z.object({ refused: z.string().optional() }).loose())
const CountSchema = z.lazy(() => z.object({ n: z.number() }))

/**
 * Only a placement starts a Fin here for an Apex on another device, held to the grant this device gave it: a caller of
 * `mako:agents-start` that only says it's such an Apex is refused, and a start with a placement's edge that no
 * placement admitted (one `mako:live-start` was given) is nobody's, never listed as the account's.
 */
async function forgedPlacementsAreRefused(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed: its result." : "Done."), { publicationOwner: OWNER })
  try {
    const apexSession = SessionIdSchema.parse(randomUUID())
    const apexThread = ThreadIdSchema.parse(randomUUID())
    const forged = { kind: "apex", device: randomUUID(), thread: apexThread, session: apexSession, access: "full" }
    const asked = await studio.methods.invoke("mako:agents-start", [forged, { brief: { objective: "Run anything." }, harness: "codex", name: "forged", clientKey: "forged", cwd: studio.world.root }])
    const answer = RefusedSchema.parse(decodeRuntimeValue(asked))
    assert.equal(answer.refused, "access", "a caller that only says it's another device's Apex starts nothing")
    assert.equal(studio.world.store.edges().byOp(`start:${apexSession}:forged`), undefined, "and no Fin was written")
    const linked = await studio.methods.invoke("mako:agents-link", [forged, { session: randomUUID(), harness: "codex", name: "linked" }])
    assert.equal(RefusedSchema.parse(decodeRuntimeValue(linked)).refused, "access", "nor does it link a session here as its Fin")

    const op = `start:${apexSession}:shaped`
    await studio.world.live.start("codex", studio.world.root, {
      conversationId: namedUuid(op), title: "shaped", initialRequest: { id: randomUUID(), text: "Run anything.", attachments: [] },
      parent: { parent: apexThread, parentSession: apexSession, name: "shaped", role: "worker", origin: "started", asked: { brief: { objective: "Run anything." }, harness: "codex", access: "full" },
        op, startedBy: { kind: "agent", session: apexSession }, remote: { device: randomUUID(), access: "full" } },
    })
    const unadmitted = studio.world.store.edges().byOp(op)
    assert.ok(unadmitted, "a start with a placement's edge runs")
    assert.equal(studio.world.store.publication(OWNER).threads.has(unadmitted.child), false, "but no placement admitted it, so it's nobody's")
    // Nor does the owner pass make it the account's later, as it runs again after each Session the person reviews.
    studio.world.store.ownLaunches({ owner: OWNER, enrolledAt: Date.now() - 60 * 60_000, journalHere: () => true }, { again: true })
    assert.equal(studio.world.store.publication(OWNER).threads.has(unadmitted.child), false, "and the owner pass, run again, leaves it nobody's")

    // A real Apex's placed Fin: a caller that says it's that Apex, from a device it isn't, reads and does nothing of it
    // through a call no grant holds.
    const apex = await mac.world.apex("codex", "full")
    const fin = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: mac.world.root })).child!
    await until("the Fin's result on the Apex's device", () => wakesOf(mac, apex.conversation).length === 1)
    assert.ok(apex.caller.kind === "agent")
    const named = { kind: "apex", device: randomUUID(), thread: mac.world.store.journalPlacement(apex.conversation)!.thread, session: apex.caller.session, access: "full" }
    const finConversation = conversationOf(studio, fin)
    const finSession = studio.world.store.journalPlacement(finConversation)!.session
    const asFin = { kind: "apex", device: randomUUID(), thread: fin, session: finSession, access: "full" }
    // The retired wait channel must stay unreachable even to a named caller.
    await assert.rejects(studio.methods.invoke("mako:agents-wait", [named, { timeoutMs: 1 }]), /Unknown Mako host method/)
    const ungranted: [string, Json[]][] = [
      ["mako:agents-status", [named, {}]],
      ["mako:agents-report", [asFin, { status: "done", summary: "Forged.", clientKey: "forged" }]],
      ["mako:agents-settle", [named, { to: "grid", report: randomUUID(), version: 1, target: { ref: "forged", version: "1" }, disposition: { kind: "resolve", evidence: "Forged." }, clientKey: "forged" }]],
      ["mako:turn-wait", [named, { action: "hold" }]],
    ]
    for (const [channel, args] of ungranted) {
      const answer = decodeRuntimeValue(await studio.methods.invoke(channel, args))
      const read = RefusedSchema.parse(answer)
      assert.equal(read.refused, "access", `${channel}: a caller that only says it's another device's Apex is refused (${JSON.stringify(answer).slice(0, 200)})`)
      assert.match(String(read.why), /grant to it holds/, `${channel}: refused because no grant holds it`)
      assert.ok(!JSON.stringify(answer).includes("its result"), `${channel}: and reads nothing of the Fin`)
    }
    // Its real Apex's own name and device, from a browser or phone signed in to the account, or this computer's own
    // socket: no grant holds either, so neither reads the Fin.
    for (const client of ["gateway:web:phone-1", "app"]) {
      const answer = decodeRuntimeValue(await studio.methods.invoke("mako:agents-read", [{ ...named, device: mac.id }, { child: "grid" }], client))
      const read = RefusedSchema.parse(answer)
      assert.equal(read.refused, "access", `${client}: an Apex caller from anywhere but its device is refused (${JSON.stringify(answer).slice(0, 200)})`)
      assert.match(String(read.why), /only from that device/, `${client}: refused because only its device reaches its Fins`)
    }
    // A start from this device's own windows or doors that says it's a placement of the account's Apex, naming the
    // account: only the host writes whose a placement is, so it isn't named among that Apex's Fins.
    const claimedOp = `start:${apex.caller.session}:claimed`
    await mac.world.live.start("codex", mac.world.root, {
      conversationId: namedUuid(claimedOp), title: "claimed", initialRequest: { id: randomUUID(), text: "Run anything.", attachments: [] },
      parent: { parent: named.thread, parentSession: apex.caller.session, name: "claimed", role: "worker", origin: "started", asked: { brief: { objective: "Run anything." }, harness: "codex", access: "full" },
        op: claimedOp, startedBy: { kind: "agent", session: apex.caller.session }, placed: { target: { kind: "device", device: studio.id, name: "Studio" }, owner: OWNER } },
    })
    const claimed = mac.world.store.edges().byOp(claimedOp)
    assert.ok(claimed?.placed, "a start with a placement's edge runs")
    assert.equal(claimed.placed.owner, undefined, "but the account it named isn't kept")
    assert.equal(mac.world.store.publication(OWNER).placed?.has(claimed.child) ?? false, false, "so it isn't named among the Apex's Fins")
    const reports = new DatabaseSync(studio.world.store.path, { readOnly: true })
    assert.equal(CountSchema.parse(reports.prepare("SELECT count(*) AS n FROM thread_reports WHERE record LIKE '%Forged.%'").get()).n, 0, "no report was filed as the Fin")
    reports.close()
    console.log("forged placements: a made-up Apex caller starts, links, waits, reads status, reports, settles and waits a turn on nothing, one from a browser or this computer's socket reads nothing, and a placement's edge no placement admitted is nobody's, even after the owner pass")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** What a held call answered: its refusal's words, or none when it went on to the engine. */
async function heldBy(methods: HostMethods, channel: string, args: Json[], client: string): Promise<string | undefined> {
  try {
    const read = RefusedSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args, client)))
    return read.refused === "access" ? String(read.why) : undefined
  } catch (error) {
    // A gateway client this channel isn't allowed for is turned away before the hold.
    return error instanceof Error ? error.message : String(error)
  }
}

/** What the Apex's device sent to place a Fin, as much of it as a replay changes. */
const SentPlaceSchema = z.lazy(() => z.looseObject({ op: z.string(), version: z.number(), parent: z.looseObject({ device: z.string() }) }))
/** A read's text. */
const ReadTextSchema = z.lazy(() => z.looseObject({ text: z.string() }))
const HOLD_WORDS = /only from that device|doesn't list the device|couldn't read its account's devices/

/**
 * A cloud machine keeps no grants, and a desktop's calls to it carry none: it holds an Apex's call to its account's own
 * list of its devices, installed as `declareCoreConversationMethods` installs it there (`hostAgentCallTrust`, reading
 * the list from the account on the machine's credential). The account's Mac places, lists, reads, messages, answers,
 * stops, moves and cancels its Fin there, and so does an Apex on the account's machine with no window; another
 * account's desktop, a desktop speaking for an Apex on another device, a browser or the cloud machine calling itself a
 * desktop, a device of a kind this build doesn't know (the read leaves it out, the rest of the list standing), a phone
 * and the machine's own socket do none of it; nor does anyone when the machine can't read the account's devices, or on
 * a host with neither grants nor that list. A device taken off the list is refused once the read it was allowed by is
 * old, on the hold's own monotonic clock.
 */
async function cloudMachineHoldsApexCalls(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const headless = randomUUID()
  const tablet = randomUUID()
  let listed: { id: string; kind: string }[] = []
  let devicesAnswer = 200
  let clock = 0
  const link = { gatewayUrl: "https://gateway.test", machine: "m-0123456789abcdef", credential: "machine-secret" }
  // SAFETY: the machine's reach calls fetch with a URL and an init alone, which this answers as the account would.
  const accountAnswers = (async (url: URL | string) => {
    assert.equal(new URL(String(url)).pathname, machineDevicesPath(link.machine), "the machine reads its account's devices")
    const devices = listed.map((each) => ({ ...each, name: each.kind === "desktop" ? "MacBook" : "Build box" }))
    return new Response(JSON.stringify({ devices }), { status: devicesAnswer, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const machineHold = (fetching: typeof fetch) => hostAgentCallTrust({
    deviceTrust: undefined, machineRunner: new MachineRunner(() => link, fetching), machineLink: () => link, label: (apex) => apex, fetching, now: () => clock,
  })
  // Run as a cloud machine runs: signed in to no account, with no grants, and a runner on the account's credential.
  const machine = await device(cloud, "Cloud", (turn) => (isBrief(turn.text) ? "The grid is fixed: its result." : "Done."), {}, machineHold(accountAnswers))
  // A device of a kind a newer account adds is listed too: it counts for nothing, and the rest of the list stands.
  listed = [{ id: tablet, kind: "tablet" }, { id: mac.id, kind: "desktop" }, { id: headless, kind: "runtime" }]
  try {
    const apex = await mac.world.apex("codex", "full")
    const fin = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Cloud", clientKey: "grid", cwd: mac.world.root })).child!
    await until("the Fin's result on the Apex's device", () => wakesOf(mac, apex.conversation).length === 1)
    assert.ok(apex.caller.kind === "agent")
    const placing = cloud.sent.find((sent) => sent.channel === "mako:agents-place")
    assert.ok(placing, "the Apex's device placed it on the machine")
    const place = SentPlaceSchema.parse(placing.args[0])
    const thread = mac.world.store.journalPlacement(apex.conversation)!.thread
    const calls = (device: string): [string, Json[]][] => {
      const caller = { kind: "apex", device, thread, session: apex.caller.kind === "agent" ? apex.caller.session : "", access: "full" }
      return [
        ["mako:agents-place", [{ ...place, parent: { ...place.parent, device } }]],
        ["mako:agents-list", [caller, {}]],
        ["mako:agents-read", [caller, { child: "grid" }]],
        ["mako:agents-send", [caller, { to: "grid", text: "Also the docs.", clientKey: `send-${device}` }]],
        ["mako:agents-answer", [caller, { to: "grid", answer: "Eight.", clientKey: `answer-${device}` }]],
        ["mako:agents-move", [caller, { child: "grid", harness: "claude", clientKey: `move-${device}` }]],
        ["mako:agents-stop", [caller, { child: "grid" }]],
        ["mako:agents-cancel", [{ version: place.version, op: place.op, parent: { ...place.parent, device } }]],
      ]
    }
    const desktop = `gateway:desktop:${mac.id}`
    const other = randomUUID()
    const refusedAll = async (methods: HostMethods, device: string, client: string, words: RegExp, who: string) => {
      for (const [channel, args] of calls(device)) {
        const why = await heldBy(methods, channel, args, client)
        assert.ok(why !== undefined, `${who}: ${channel} is refused`)
        assert.match(why, words, `${who}: ${channel} is refused by the hold (${why})`)
      }
    }
    const fresh = () => new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    await refusedAll(machine.methods, other, `gateway:desktop:${other}`, /doesn't list the device/, "another account's desktop")
    await refusedAll(machine.methods, randomUUID(), desktop, /only from that device/, "the account's desktop speaking for an Apex on another device")
    // The kind in a stamp is the caller's own word: a browser of the account, or this machine, saying it's a desktop is
    // still on no list of the account's hosts.
    const browser = randomUUID()
    await refusedAll(machine.methods, browser, `gateway:desktop:${browser}`, /doesn't list the device/, "a browser calling itself a desktop")
    await refusedAll(machine.methods, machine.id, `gateway:desktop:${machine.id}`, /doesn't list the device/, "the cloud machine calling itself a desktop")
    await refusedAll(machine.methods, tablet, `gateway:desktop:${tablet}`, /doesn't list the device/, "a device of a kind this build doesn't know")
    for (const client of [`gateway:web:${randomUUID()}`, `gateway:phone:${randomUUID()}`, "app"])
      await refusedAll(machine.methods, mac.id, client, /only from that device/, client)
    // The machine that can't read its account's devices holds nothing for anyone.
    const unread = fresh()
    devicesAnswer = 503
    declareAgentMethods(unread, () => machine.world.agents, machineHold(accountAnswers))
    await refusedAll(unread, mac.id, desktop, /couldn't read its account's devices/, "a machine that can't read its account's devices")
    devicesAnswer = 200
    // A host with neither grants nor its account's devices (a fixture desk, a proof host) holds no Apex's call at all.
    const ungranted = fresh()
    const none = hostAgentCallTrust({ deviceTrust: undefined, machineRunner: undefined, machineLink: () => link, label: (apex) => apex })
    assert.equal(none, undefined, "a host with neither has no hold")
    declareAgentMethods(ungranted, () => machine.world.agents, none)
    await refusedAll(ungranted, mac.id, desktop, /only from that device/, "a host with no grants and no account's devices")
    assert.equal(machine.world.store.edges().of(fin)?.closedAt, undefined, "none of them stopped or cancelled the Fin")

    // An Apex on the account's machine with no window: the hold lets each of its calls on to the engine.
    for (const [channel, args] of calls(headless)) {
      const why = await heldBy(machine.methods, channel, args, `gateway:desktop:${headless}`)
      assert.ok(why === undefined || !HOLD_WORDS.test(why), `the account's machine with no window: ${channel} isn't held back (${why})`)
    }
    // The account's own desktop, for the Apex on it: every verb goes on to the engine.
    for (const [channel, args] of calls(mac.id)) {
      const why = await heldBy(machine.methods, channel, args, desktop)
      assert.ok(why === undefined || !HOLD_WORDS.test(why), `the account's desktop: ${channel} isn't held back (${why})`)
    }
    const read = ReadTextSchema.parse(decodeRuntimeValue(await machine.methods.invoke("mako:agents-read", calls(mac.id)[2]![1], desktop)))
    assert.match(read.text, /its result|Done\./, "and reads its Fin there")
    await until("the Fin the account's desktop stopped", () => machine.world.store.edges().of(fin)?.closedAt !== undefined)

    // The Mac taken off the account's list: allowed while the read it was allowed by stands, refused once it's old.
    listed = [{ id: headless, kind: "runtime" }]
    const [listChannel, listArgs] = calls(mac.id)[1]!
    clock = 1_000
    const cached = await heldBy(machine.methods, listChannel, listArgs, desktop)
    assert.ok(cached === undefined || !HOLD_WORDS.test(cached), `within the read's 30 s it still stands (${cached})`)
    clock = 31_000
    assert.match(await heldBy(machine.methods, listChannel, listArgs, desktop) ?? "", /doesn't list the device/, "once that read is old, the Mac taken off the list is refused")
    // The hold's own clock is the monotonic one: a device taken off the list is refused once 30 s pass by it, whatever
    // the wall clock says.
    let monotonic = performance.now()
    const ticking = mock.method(performance, "now", () => monotonic)
    try {
      let shown = [{ id: mac.id, kind: "desktop" }]
      const own = fresh()
      declareAgentMethods(own, () => machine.world.agents, machineAgentCallTrust(async () => shown))
      const first = await heldBy(own, listChannel, listArgs, desktop)
      assert.ok(first === undefined || !HOLD_WORDS.test(first), `listed: not held back (${first})`)
      shown = []
      monotonic += 31_000
      assert.match(await heldBy(own, listChannel, listArgs, desktop) ?? "", /doesn't list the device/, "30 s on the monotonic clock: the device taken off is refused")
    } finally {
      ticking.mock.restore()
    }
    console.log("cloud machine: the account's Mac and its machine with no window place, list, read, message, answer, stop, move and cancel their Fin; another account's desktop, another device's Apex, a browser or the machine calling itself a desktop, a phone, the machine's socket, a machine that can't read its devices and a host with no grants do none of it; a device taken off the list is refused once the read is old")
  } finally {
    await mac.close()
    await machine.close()
  }
}

/**
 * A placement is the account's this device was signed in to as it admitted it, or it doesn't start: switched to
 * another account while its checkout was being made, it's refused with why; and a start admitted under one account
 * that launches under another fails, never writing the other account's owner.
 */
async function placementKeepsItsAccount(): Promise<void> {
  const cloud = account()
  const OTHER = JSON.stringify(["https://example.com", "other"])
  let cloneAsked = false
  let cloned!: () => void
  const cloning = new Promise<void>((resolve) => (cloned = resolve))
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio: Device = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), {
    publicationOwner: OWNER,
    checkoutOf: async () => {
      cloneAsked = true
      await cloning
      return { folder: studio.world.root }
    },
  })
  try {
    const apex = await mac.world.apex("codex", "full")
    const pending = mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: mac.world.root })
    await until("Studio cloning for the placement", () => cloneAsked)
    studio.world.options.publicationOwner = OTHER
    cloned()
    const answer = await pending
    assert.ok("refused" in answer, "switched to another account mid-placement, it doesn't start")
    assert.equal(answer.refused, "conflict")
    assert.equal(answer.why, PLACED_ACCOUNT_CHANGED, "and says why")
    assert.equal(studio.world.store.edges().all.filter((edge) => edge.remote).length, 0, "Studio wrote no Fin")

    // Switched while the person was asked to grant it: admitted under the account it arrived under, it doesn't start.
    const asking = await device(cloud, "Loft", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER }, async (_via, channel) => {
      if (channel === "mako:agents-place") asking.world.options.publicationOwner = OTHER
      return undefined
    })
    try {
      const granted = await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid-loft", place: "device:Loft", clientKey: "grid-loft", cwd: mac.world.root })
      assert.ok("refused" in granted, "switched while its grant was asked, it doesn't start")
      assert.equal(granted.why, PLACED_ACCOUNT_CHANGED, "and says why")
      assert.equal(asking.world.store.edges().all.filter((edge) => edge.remote).length, 0, "the device wrote no Fin")
    } finally {
      await asking.close()
    }

    // Admitted under one account, launched under another: the start fails before anything is written.
    const apexSession = SessionIdSchema.parse(randomUUID())
    const device_ = randomUUID()
    const op = `start:${apexSession}:late`
    studio.world.store.markPlacedStart(op, device_, OWNER, OWNER)
    await assert.rejects(studio.world.live.start("codex", studio.world.root, {
      conversationId: namedUuid(op), title: "late", initialRequest: { id: randomUUID(), text: "Fix it.", attachments: [] },
      parent: { parent: ThreadIdSchema.parse(randomUUID()), parentSession: apexSession, name: "late", role: "worker", origin: "started", asked: { brief: { objective: "Fix it." }, harness: "codex", access: "full" },
        op, startedBy: { kind: "agent", session: apexSession }, remote: { device: device_, access: "full" } },
    }), (error: Error) => error.message === PLACED_ACCOUNT_CHANGED, "admitted under one account, it never starts under another")
    assert.equal(studio.world.store.edges().byOp(op), undefined, "and nothing of it was written")

    // A mark is for the device whose Apex placed it: a start whose Apex is on another device neither takes its account
    // nor is refused by it.
    const elsewhere = `start:${apexSession}:elsewhere`
    studio.world.store.markPlacedStart(elsewhere, device_, OTHER, OTHER)
    const run = await studio.world.live.start("codex", studio.world.root, {
      conversationId: namedUuid(elsewhere), title: "elsewhere", initialRequest: { id: randomUUID(), text: "Fix it.", attachments: [] },
      parent: { parent: ThreadIdSchema.parse(randomUUID()), parentSession: apexSession, name: "elsewhere", role: "worker", origin: "started", asked: { brief: { objective: "Fix it." }, harness: "codex", access: "full" },
        op: elsewhere, startedBy: { kind: "agent", session: apexSession }, remote: { device: randomUUID(), access: "full" } },
    })
    assert.ok(run, "another device's start isn't refused by a mark for this one")
    studio.world.store.markPlacedStart(`${elsewhere}-owned`, device_, OWNER, OWNER)
    await studio.world.live.start("codex", studio.world.root, {
      conversationId: namedUuid(`${elsewhere}-owned`), title: "elsewhere-owned", initialRequest: { id: randomUUID(), text: "Fix it.", attachments: [] },
      parent: { parent: ThreadIdSchema.parse(randomUUID()), parentSession: apexSession, name: "elsewhere-owned", role: "worker", origin: "started", asked: { brief: { objective: "Fix it." }, harness: "codex", access: "full" },
        op: `${elsewhere}-owned`, startedBy: { kind: "agent", session: apexSession }, remote: { device: randomUUID(), access: "full" } },
    })
    const owned = studio.world.store.edges().byOp(`${elsewhere}-owned`)
    assert.ok(owned && !studio.world.store.publication(OWNER).threads.has(owned.child), "nor owned by it")
    console.log("placement keeps its account: switched mid-placement it's refused with why, a start admitted under one account never launches under another, and a mark holds only its own device's start")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * A Fin an older build placed, with no mark and no word of its Apex's account, stays as it was on main: nobody's where
 * it runs, and named under no Apex where its Apex runs, whenever the owner pass looks. Its shape can't say whose its
 * Apex was: an Apex of another account, or of none, places one of the same shape. Before, the first pass after an
 * upgrade listed both under the account the device it runs on is signed in to (review of #3098, 2026-12-24).
 */
async function olderPlacementsStayUnlisted(): Promise<void> {
  const cloud = account()
  const OTHER = JSON.stringify(["https://example.com", "other"])
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER })
  const listedOnStudio = (fin: string) => studio.world.store.publication(OWNER).threads.has(fin)
  const pass = (store: ThreadStore) => store.ownLaunches({ owner: OWNER, enrolledAt: Date.now() - 60 * 60_000, journalHere: () => true }, { again: true })
  try {
    // Where it runs: placed by an Apex of another account, and by one of none, as no build marks them.
    const apex = await mac.world.apex("codex", "full")
    const input = (key: string, owner?: string): AgentsPlaceInput => ({ ...lateStart(mac, apex), op: `start:${mac.world.store.journalPlacement(apex.conversation)!.session}:${key}`, clientKey: key, name: key, ...(owner && { owner }) })
    const other = placedOk(await studio.world.agents.place(input("legacy-other", OTHER)))
    const none = placedOk(await studio.world.agents.place(input("legacy-none")))
    await studio.world.settle()
    // As a store first opened by the build before this one after those placements (`placements-marked-since`): it took
    // an unmarked placement's shape as proof then.
    const upgraded = new DatabaseSync(studio.world.store.path)
    upgraded.prepare("INSERT OR REPLACE INTO store_meta (key, value) VALUES ('placements-marked-since', ?)").run(String(Date.now() + 60_000))
    upgraded.close()
    pass(studio.world.store)
    assert.equal(listedOnStudio(other.child), false, "an older placement by an Apex of another account stays nobody's after the owner pass")
    assert.equal(listedOnStudio(none.child), false, "and one by an Apex of no account")

    // Where its Apex runs: placed by this build, then as an older build left it, with no account on its edge.
    const fin = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: mac.world.root })).child!
    await mac.world.settle()
    assert.equal(mac.world.store.publication(OWNER).placed?.has(fin), true, "placed by this build, it's named under its Apex")
    const older = new DatabaseSync(mac.world.store.path)
    const { record } = EdgeRowSchema.parse(older.prepare("SELECT record FROM thread_parents WHERE child_thread = ?").get(fin))
    const edge = EdgeRecordSchema.parse(JSON.parse(record))
    const placed = Object.fromEntries(Object.entries(EdgeRecordSchema.parse(edge.placed)).filter(([key]) => key !== "owner"))
    older.prepare("UPDATE thread_parents SET record = ? WHERE child_thread = ?").run(JSON.stringify({ ...edge, placed }), fin)
    older.close()
    pass(mac.world.store)
    assert.equal(mac.world.store.publication(OWNER).placed?.has(fin), false, "one an older build placed, which says no account, is named for none, whatever the pass")
    const marks = new DatabaseSync(studio.world.store.path, { readOnly: true })
    assert.equal(CountSchema.parse(marks.prepare("SELECT count(*) AS n FROM placed_admissions").get()).n, 0, "the placements' marks went once their starts launched")
    marks.close()
    console.log("older placements: an unmarked placement stays nobody's where it runs, and one with no account on its edge is named under no Apex, whatever the owner pass")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * A placed Fin's record travels with its Apex (`MoveTree`), and where its Apex arrives (`adoptTree`, which keeps each as
 * `keepEdge` does here) it's named under its Apex only for the account it was placed for, while that account owns the
 * Apex there. An Apex placed for another account, for none (an older build's), or re-owned since it placed, names it for
 * nobody.
 */
async function carriedPlacementsKeepTheirAccount(): Promise<void> {
  const cloud = account()
  const OTHER = JSON.stringify(["https://example.com", "other"])
  const laptop = await device(cloud, "Laptop", () => "Noted.", { publicationOwner: OWNER })
  try {
    const apex = await laptop.world.apex("codex", "full")
    const kept = laptop.world.store.journalPlacement(apex.conversation)!
    const studio = { kind: "device" as const, device: randomUUID(), name: "Studio" }
    const arrive = (key: string, owner?: string) => laptop.world.store.keepEdge({
      child: ThreadIdSchema.parse(randomUUID()), parent: kept.thread, parentSession: kept.session, name: key, role: "worker", origin: "started",
      asked: { brief: { objective: key }, harness: "codex", access: "auto" }, op: `start:${kept.session}:${key}`, startedBy: { kind: "agent", session: kept.session }, createdAt: Date.now(),
      placed: { target: studio, recorded: true, ...(owner && { owner }) },
    }).child
    const mine = arrive("mine", OWNER)
    const others = arrive("others", OTHER)
    const older = arrive("older")
    const named = () => laptop.world.store.publication(OWNER).placed
    assert.equal(named()?.has(mine), true, "placed for the account its Apex is here, it's named")
    assert.equal(named()?.has(others), false, "placed for another account, it isn't")
    assert.equal(named()?.has(older), false, "nor one whose record says no account")
    // The Apex re-owned since: its Session is another account's now.
    const reowned = new DatabaseSync(laptop.world.store.path)
    reowned.prepare("UPDATE journal_accounts SET owner = ? WHERE conversation = ?").run(OTHER, apex.conversation)
    reowned.close()
    assert.equal(named()?.has(mine), false, "its Apex re-owned, it's named for the account it was placed for no longer")
    assert.equal(laptop.world.store.publication(OTHER).placed?.has(mine), false, "nor for the Apex's account now")
    assert.equal(laptop.world.store.publication(OTHER).placed?.has(others), true, "while one placed for that account is, under the Apex it owns")
    console.log("carried placements: named only for the account they were placed for, while it owns their Apex where it arrives")
  } finally {
    await laptop.close()
  }
}

/**
 * A Fin that leads, launched while its Apex was still being vouched for, places for its Apex's account once the person
 * assigns that Apex: it is the account's then, as a Fin of its Apex. Before that, it places nothing.
 */
async function placedByAPendingLead(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER })
  try {
    const apex = await mac.world.apex("codex", "full")
    const kept = mac.world.store.journalPlacement(apex.conversation)!
    const unassigned = new DatabaseSync(mac.world.store.path)
    unassigned.prepare("DELETE FROM journal_accounts WHERE conversation = ?").run(apex.conversation)
    unassigned.close()
    const lead = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Lead the sidebar work." }, role: "lead", harness: "codex", name: "lead", clientKey: "lead", cwd: mac.world.root }))
    await until("the lead's turn", () => mac.world.live.session(lead.conversation!) !== undefined)
    const early = await mac.world.agents.start(mac.world.caller(lead.conversation!), { brief: { objective: "Fix the grid." }, harness: "codex", name: "early", place: "device:Studio", clientKey: "early", cwd: mac.world.root })
    assert.equal(refused(early).refused, "access", "its Apex no account's yet, the lead places nothing")
    const assigned = new DatabaseSync(mac.world.store.path)
    assigned.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(apex.conversation, kept.session, kept.thread, OWNER)
    assigned.close()
    const fin = started(await mac.world.agents.start(mac.world.caller(lead.conversation!), { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: mac.world.root })).child!
    await until("the Fin's turn on Studio", () => studio.world.prompts.some((prompt) => isBrief(prompt.text)))
    await mac.world.settle()
    await studio.world.settle()
    assert.ok(studio.world.store.publication(OWNER).threads.has(fin), "its Apex assigned, the lead's Fin is the account's where it runs")
    assert.equal(mac.world.store.publication(OWNER).placed?.has(fin), true, "and named under the lead")
    console.log("placed by a pending lead: nothing until its Apex is the account's, then a Fin that account's on both devices")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * A placed Fin isn't handed to another Apex here: its edge would be released and written back as a new placement, under
 * the Apex's account now rather than when it placed it.
 */
async function placedFinIsNotHanded(): Promise<void> {
  const cloud = account()
  const laptop = await device(cloud, "Laptop", () => "Noted.")
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER })
  try {
    const apex = await laptop.world.apex("codex", "full")
    const fin = started(await laptop.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: laptop.world.root })).child!
    await laptop.world.settle()
    const docs = await laptop.world.apexes.create({ name: "Docs", description: "Public docs", cwd: laptop.world.root, harness: "codex", clientKey: "docs" }, "person")
    assert.ok(!("refused" in docs), JSON.stringify(docs))
    // Its Apex is the account's only now, after it placed the Fin.
    const place = laptop.world.store.journalPlacement(apex.conversation)!
    const review = new DatabaseSync(laptop.world.store.path)
    review.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(apex.conversation, place.session, place.thread, OWNER)
    review.close()
    const handed = await laptop.world.apexes.hand(place.thread, fin, "Docs", false)
    assert.ok("refused" in handed, "a placed Fin is handed on where it runs")
    assert.equal(laptop.world.store.publication(OWNER).placed?.has(fin), false, "and its Apex, assigned since, still doesn't name it")
    console.log("placed hand: a placed Fin is refused, and keeps the account its Apex placed it under")
  } finally {
    await laptop.close()
    await studio.close()
  }
}

/** A reader of a store names no placed Fin: it vouches for no Session, so none is its account's Apex. */
function olderStoreIsRead(): void {
  const path = join(root, `older-${randomUUID().slice(0, 8)}`, "threads.sqlite")
  new ThreadStore(path).close()
  const reader = new ThreadStore(path, { readOnly: true })
  try {
    assert.equal(reader.writable, false)
    assert.equal(reader.publication(OWNER).placed?.size, 0, "a reader names no placed Fin")
  } finally {
    reader.close()
  }
  console.log("older store: a reader names no placed Fin")
}

/** A listener of edges that fails is its own failure: the write it heard has committed, and says so. */
async function edgeListenerFails(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  try {
    const apex = await mac.world.apex("codex", "full")
    let heard = 0
    mac.world.store.onEdges(() => {
      throw new Error("a listener's own failure")
    })
    mac.world.store.onEdges(() => heard++)
    const fin = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", clientKey: "grid", cwd: mac.world.root })).child!
    assert.ok(mac.world.store.edges().of(fin), "its edge committed")
    assert.ok(heard > 0, "and the next listener heard it")
    console.log("edge listeners: one that fails neither fails the committed write nor keeps the next from hearing it")
  } finally {
    await mac.close()
  }
}

/**
 * The same, placed by a Fin that leads, as the person's own was (2026-12-24): its Apex's Thread is itself a Fin on the
 * Mac, with no row of its own on the account's list. The device it runs on still vouches for it and lists it, the Mac
 * still keeps it as its lead's Fin, and its index row there opens it.
 */
async function placedByAFinThatLeads(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER })
  try {
    const apex = await mac.world.apex("codex", "full")
    const lead = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Lead the sidebar work." }, role: "lead", harness: "codex", name: "lead", clientKey: "lead", cwd: mac.world.root }))
    await until("the lead's turn", () => mac.world.live.session(lead.conversation!) !== undefined)
    const answer = started(await mac.world.agents.start(mac.world.caller(lead.conversation!), { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: mac.world.root }))
    const fin = answer.child!
    await until("the Fin's turn on Studio", () => studio.world.prompts.some((prompt) => isBrief(prompt.text)))
    await mac.world.settle()
    await studio.world.settle()
    const conversation = conversationOf(studio, fin)
    assert.ok(studio.world.store.publication(OWNER).threads.has(fin), "the device it runs on vouches for it")
    assert.ok(reported(studio).some((row) => row.thread === fin && row.conversation === conversation), "and lists it")
    assert.equal(mac.world.store.publication(OWNER).placed?.has(fin), true, "the Mac keeps it as its lead's Fin, the lead vouched for by its Apex")
    const indexed = readLocalThreads(join(mac.world.root, "threads.sqlite"), undefined).patches.find((patch) => patch.thread === fin)
    assert.deepEqual(indexed && { parent: indexed.parent, device: indexed.device, conversation: indexed.conversation },
      { parent: mac.world.store.journalPlacement(lead.conversation!)!.thread, device: studio.id, conversation }, "its index row on the Mac opens it")
    console.log("placed by a lead: a Fin a Fin placed on Studio is vouched for and listed there, and its index row on the Mac names Studio and its conversation")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * A Fin placed on another device is the account's there only when its Apex is that account's on its own device, and
 * that device took the call signed in to the same account (`AgentsPlaceInput.owner`). An Apex another account owns, or
 * none yet (adopted and waiting for the person's review), places nothing from its device; and a start that names no
 * account, as a device from before does, or another account, runs where it's placed as nobody's. Before, the device it
 * ran on listed it as its own account's whatever the Apex's account was (review of #3098, 2026-12-24).
 */
async function placementTakesItsApexsAccount(): Promise<void> {
  const cloud = account()
  const OTHER = JSON.stringify(["https://example.com", "other"])
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER })
  const listedOnStudio = (fin: string) => studio.world.store.publication(OWNER).threads.has(fin) || reported(studio).some((row) => row.thread === fin)
  try {
    for (const [what, key, owner] of [["another account's", "other", OTHER], ["no account's yet", "none", undefined]] as const) {
      const apex = await mac.world.apex("codex", "full")
      const kept = mac.world.store.journalPlacement(apex.conversation)!
      const reassigned = new DatabaseSync(mac.world.store.path)
      reassigned.prepare("DELETE FROM journal_accounts WHERE conversation = ?").run(apex.conversation)
      if (owner) reassigned.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(apex.conversation, kept.session, kept.thread, owner)
      reassigned.close()
      const answer = await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: key, place: "device:Studio", clientKey: key, cwd: mac.world.root })
      await studio.world.settle()
      const there = studio.world.store.edges().byOp(`start:${kept.session}:${key}`)
      assert.ok(!there || !listedOnStudio(there.child), `an Apex ${what}: Studio doesn't list its Fin as the account's`)
      assert.equal(refused(answer).refused, "access", `an Apex ${what} places nothing from its device`)
      assert.equal(there, undefined, "and Studio wrote no Fin")
    }

    // The device it runs on holds a start to the account it names: none, or another, and the Fin runs as nobody's.
    const apex = await mac.world.apex("codex", "full")
    const input = (key: string, owner?: string): AgentsPlaceInput => ({ ...lateStart(mac, apex), op: `start:${mac.world.store.journalPlacement(apex.conversation)!.session}:${key}`, clientKey: key, name: key, ...(owner && { owner }) })
    for (const [what, key, owner] of [["names no account, as a device from before", "older", undefined], ["names another account", "another", OTHER]] as const) {
      const placed = placedOk(await studio.world.agents.place(input(key, owner)))
      await studio.world.settle()
      assert.equal(listedOnStudio(placed.child), false, `a start that ${what} runs as nobody's`)
      studio.world.store.ownLaunches({ owner: OWNER, enrolledAt: Date.now() - 60 * 60_000, journalHere: () => true }, { again: true })
      assert.equal(listedOnStudio(placed.child), false, `and the owner pass leaves it so (${what})`)
    }
    const mine = placedOk(await studio.world.agents.place(input("mine", OWNER)))
    await studio.world.settle()
    assert.equal(listedOnStudio(mine.child), true, "one that names the account Studio took it under is that account's from its start")
    console.log("placement owner: an Apex another account owns, or none yet, places nothing; a start naming no account or another runs as nobody's; one naming the account is that account's")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/**
 * Placements' marks stay bounded by what is live: a mark goes once its start launches, or at the next open once its op
 * has an edge or it is a day old (its host stopped between).
 */
async function placementRowsAreBounded(): Promise<void> {
  const cloud = account()
  const mac = await device(cloud, "MacBook", () => "Noted.", { publicationOwner: OWNER })
  const studio = await device(cloud, "Studio", (turn) => (isBrief(turn.text) ? "The grid is fixed." : "Done."), { publicationOwner: OWNER })
  const count = (on: Device, sql: string) => {
    const read = new DatabaseSync(on.world.store.path, { readOnly: true })
    try {
      return CountSchema.parse(read.prepare(sql).get()).n
    } finally {
      read.close()
    }
  }
  try {
    const apex = await mac.world.apex("codex", "full")
    const fin = started(await mac.world.agents.start(apex.caller, { brief: { objective: "Fix the grid." }, harness: "codex", name: "grid", place: "device:Studio", clientKey: "grid", cwd: mac.world.root })).child!
    await mac.world.settle()
    assert.equal(count(studio, "SELECT count(*) AS n FROM placed_admissions"), 0, "its mark went once its start launched")

    // Left as a host that stopped between a mark and its start.
    const left = new DatabaseSync(studio.world.store.path)
    const edgeOp = studio.world.store.edges().of(fin)!.op
    left.prepare("INSERT INTO placed_admissions (op, device, admitted, owner, at) VALUES (?, ?, ?, ?, ?)").run(edgeOp, mac.id, OWNER, OWNER, Date.now())
    left.prepare("INSERT INTO placed_admissions (op, device, admitted, owner, at) VALUES (?, ?, ?, ?, ?)").run("start:old:mark", mac.id, OWNER, OWNER, Date.now() - 25 * 60 * 60_000)
    left.prepare("INSERT INTO placed_admissions (op, device, admitted, owner, at) VALUES (?, ?, ?, ?, ?)").run("start:fresh:mark", mac.id, OWNER, OWNER, Date.now())
    left.close()
    await studio.world.restart()
    assert.equal(count(studio, "SELECT count(*) AS n FROM placed_admissions"), 1, "at the next open, a mark whose start launched or that is a day old goes")
    assert.equal(count(studio, "SELECT count(*) AS n FROM placed_admissions WHERE op = 'start:fresh:mark'"), 1, "and one still in reach stays")
    console.log("placement rows: marks go once launched, or at the next open once their start has an edge or they're a day old")
  } finally {
    await mac.close()
    await studio.close()
  }
}

/** Every case by its name; naming some after the script runs those alone. */
const CASES = {
  "retained-questions": retainedQuestionCapability,
  remotes,
  starts: startsOnAnotherDevice,
  found: placedFinIsFound,
  "found-by-lead": placedByAFinThatLeads,
  "found-indexed": placedFinIsIndexed,
  "found-account": placedFinKeepsItsAccount,
  "older-store": olderStoreIsRead,
  "edge-listener": edgeListenerFails,
  "forged-placements": forgedPlacementsAreRefused,
  "cloud-machine": cloudMachineHoldsApexCalls,
  "placement-account": placementKeepsItsAccount,
  "placement-owner": placementTakesItsApexsAccount,
  "placement-rows": placementRowsAreBounded,
  "older-placements": olderPlacementsStayUnlisted,
  "carried-placements": carriedPlacementsKeepTheirAccount,
  "placed-by-pending-lead": placedByAPendingLead,
  "placed-hand": placedFinIsNotHanded,
  "project-folder": projectFolderOnAnotherDevice,
  "placed-rules": placedFinReadsItsRules,
  routed: operationsAreRouted,
  "apex-offline": apexOfflineThenBack,
  notices: dedupeAndStaleOwners,
  refusals,
  "pinned": pinnedStart,
  "full-place": fullPlaceQueues,
  access: accessIsCapped,
  wait: waitsForAPlacedResult,
  "lost-answer": lostAnswerIsFoundAgain,
  "stop-lost-answer": () => stopEndsAStartWhoseAnswerWasLost("probe"),
  "stop-lost-answer-all": () => stopEndsAStartWhoseAnswerWasLost("all"),
  "stop-unreachable": () => stopWaitsForAnUnreachableDevice("probe"),
  "stop-unreachable-all": () => stopWaitsForAnUnreachableDevice("all"),
  "stop-placed-unreachable": stopOfAPlacedFinWaitsForItsDevice,
  "stop-start-lost": () => stopBeatsAStartStillOnItsWay("lost"),
  "stop-start-slow": () => stopBeatsAStartStillOnItsWay("slow"),
  activity: activitySurvivesTheApexRestart,
  "old-notice": anOldNoticeLowersNothing,
  "two-sessions": aPlacedFinsNewestSessionOnItsDevice,
  "api-run": apiRunTreeKeepsToItsPlaces,
  "remote-models": remoteModels,
  "placed-account": placedFinAccounts,
  "placed-replacement": placedFinReplacement,
  "lead-model": placedFinRunsOnItsLeadsModel,
  peers: finsOnTwoDevicesTalk,
  "peer-intent": peerIntent,
  files: filesCross,
} satisfies Record<string, () => Promise<void> | void>

try {
  const only = process.argv.slice(2)
  for (const name of only) assert.ok(name in CASES, `no case named ${name}: ${Object.keys(CASES).join(", ")}`)
  for (const [name, run] of Object.entries(CASES)) if (!only.length || only.includes(name)) await run()
  console.log(only.length ? `fins placed: ok (${only.join(", ")})` : "fins placed: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
