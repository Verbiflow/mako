/**
 * The host as a cloud machine's runtime, against a fake gateway over a real WebSocket, with the test playing the
 * machine's agent on the other end of its channel: linking with a credential, operations for the Thread answered
 * through the host's dispatcher, the host's events delivered as the Thread's in order and once across a dropped
 * connection, an oversized live batch sent as the notice to read it, a clock jump reported, an unlink silencing it,
 * and a restarted host numbering after what it reserved.
 */
import type { MachineGatewayLink } from "@mako/host/usage/machine-runtime"
import { MACHINE_RESTORE_TRIES, type MachineRestoreFailure } from "@mako/protocol/saves"
import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { duplexPair } from "node:stream"
import { after, test } from "node:test"
import { WebSocketServer, type WebSocket as ServerSocket } from "ws"
import { z } from "zod"
import { BASE_PATCH_LIVE_FORM, COMPACT_LIVE_FORM, PING, clientEndpointPath, declaredLiveForm, PONG, SUBPROTOCOL, WHOLE_LIVE_FORM, decodeReply, decodeRuntimeFrame, encodeGatewayFrame, encodeOperation, offeredCredential, sessionStream, threadStream, type Actor, type GatewayFrame, type LiveForm, type MediaHandler, type Subscription } from "@mako/protocol"
import { createFakeGateway, type FakeGatewayOptions, type GatewayLogLine } from "@mako/protocol/fake-gateway"
import { basePatchedLiveBatch, compactLiveBatch, expandLiveBatch, type CompactLiveBatch, type LiveBatch } from "@mako/host/contracts/live-conversations"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { BORROW_HOLD_MS, MachineRuntime, PASSING_EVENTS, type MachineRuntimeOptions } from "@mako/host/usage/machine-runtime"
import { hostLog, hostWarn } from "@mako/host/base/host-log"
import type { AgentMessage, ArtifactCapState, HostMessage, MachineRuntimeState, MachineRefresh } from "@mako/host/contracts/machine-agent"
import { hostCallInput, hostOperations, hostReplyValue, toHostOperation } from "@mako/host/contracts/host-operations"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { SessionPublisher } from "@mako/host/conversations/session-report"
import type { LifecycleWork } from "@mako/host/contracts/app-lifecycle"
import { batchPayloadForm, encodeRuntimeEvent, readEventLine, type RuntimeEvent } from "@mako/host/contracts/runtime-value"
import { cpuBetween, type CpuSample } from "@mako/host/usage/process-cpu"
import { HostProfiler } from "@mako/host/usage/host-profile"
import { ranOut, ticksSet } from "./lib/ran-out.ts"
import { testScratch } from "./lib/test-scratch.mjs"
import { PreferenceStore } from "@mako/host/harnesses/preferences"
import type { AccountPreferences } from "@mako/host/contracts/preferences"

const scratch = testScratch("mako-machine-runtime-")
after(() => rm(scratch, { recursive: true, force: true }))

const RUNTIME = "m-0123456789abcdef.g1"
const CREDENTIAL = `mmc_${"k".repeat(43)}`
const desktop: Actor = { kind: "client", client: "desktop", deviceId: "d-1" }

/** The gateway's runtime route over a fake gateway: the machine credential checked at the upgrade, then frames carried both ways. */
async function machineGateway(runtimeId = RUNTIME, options: FakeGatewayOptions = {}, beforeEnroll?: () => Promise<void>) {
  const gateway = createFakeGateway(options)
  /** The credentials the Machine object takes now. */
  const accepted = new Set([CREDENTIAL])
  const sockets = new Set<ServerSocket>()
  let upgrades = 0
  /** Connections that answer nothing, as one dead across a pause looks before its close arrives. */
  const silent = new Set<ServerSocket>()
  const started = Date.now()
  /** When each upgrade came, less those within 100 ms of the one before. */
  const attempts: number[] = []
  const server = createServer((_request, response) => response.writeHead(404).end())
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false) })
  server.on("upgrade", (request, socket, head) => {
    upgrades += 1
    const at = Date.now() - started
    if (!attempts.length || at - attempts.at(-1)! > 100) attempts.push(at)
    const path = new URL(request.url ?? "/", "http://gateway").pathname
    if (path !== `/v1/runtimes/${runtimeId}/connect` || !accepted.has(offeredCredential(request.headers["sec-websocket-protocol"]) ?? "")) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n")
      return
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      sockets.add(ws)
      void gateway.connectRuntime().then((link) => {
        ws.on("message", (data) => {
          if (silent.has(ws)) return
          const text = String(data)
          if (text === PING) return ws.send(PONG)
          const frame = decodeRuntimeFrame(text)
          if (frame.type === "enroll" && beforeEnroll) {
            void beforeEnroll().then(() => { if (ws.readyState === ws.OPEN) link.sendUnchecked(text) })
          } else link.sendUnchecked(text)
        })
        ws.on("close", () => {
          sockets.delete(ws)
          link.close()
        })
        void (async () => {
          for await (const frame of link.frames()) if (ws.readyState === ws.OPEN) ws.send(encodeGatewayFrame(frame))
        })()
      })
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  after(() => {
    for (const socket of sockets) socket.terminate()
    server.close()
  })
  // SAFETY: a server listening on a TCP port, not a pipe, has an AddressInfo address.
  const { port } = server.address() as AddressInfo
  return {
    gateway,
    accepted,
    url: `http://127.0.0.1:${port}`,
    upgrades: () => upgrades,
    attempts: () => attempts,
    connected: () => sockets.size,
    /** The connections open now answer nothing from here on; a new one is answered. */
    silence: () => {
      for (const socket of sockets) silent.add(socket)
    },
    /** The connection drops as a network change would drop it, with no close frame. */
    drop: () => {
      for (const socket of sockets) socket.terminate()
    },
    /** A frame of the gateway's own on every connection open now, as the gateway's objects send theirs. */
    send: (frame: GatewayFrame) => {
      for (const socket of sockets) socket.send(encodeGatewayFrame(frame))
    },
  }
}

/** The machine's agent: its end of the host's channel, and every message the host sent on it. */
function machineAgent(options: { dataRoot: string; now?: () => number; work?: () => LifecycleWork[]; sessions?: SessionPublisher; media?: () => MediaHandler | undefined; sampleCpu?: () => Promise<CpuSample | undefined>; restore?: MachineRuntimeOptions["restore"]; restoreFailed?: MachineRuntimeOptions["restoreFailed"]; restoreBackoffMs?: readonly number[]; saves?: MachineRuntimeOptions["saves"]; artifacts?: MachineRuntimeOptions["artifacts"]; resumed?: MachineRuntimeOptions["resumed"] }) {
  const [agentEnd, hostEnd] = duplexPair()
  const messages: HostMessage[] = []
  // SAFETY: the host under test writes only HostMessage lines on its channel; the assertions read what it said.
  createInterface({ input: agentEnd }).on("line", (line) => messages.push(JSON.parse(line) as HostMessage))
  const calls: string[] = []
  const workspaces: string[] = []
  const prepared: string[] = []
  const refreshed: string[] = []
  const prefetched: string[] = []
  const signedIn: string[] = []
  const installs: Array<{ harnesses: string[]; secrets: string; accounts?: string[] }> = []
  const links: Array<MachineGatewayLink | null> = []
  const carried: string[][] = []
  const runtime = new MachineRuntime({
    agent: hostEnd,
    invoke: async (channel, args, client, _history, correlationId) => {
      calls.push(channel)
      return JSON.stringify({ channel, args, client, correlationId })
    },
    openWorkspace: async (path) => {
      workspaces.push(path)
      if (path.endsWith("/missing")) throw new Error("no such folder")
      if (path.endsWith("/slow")) await new Promise((resolve) => setTimeout(resolve, 300))
    },
    prepareFolder: async (path, setup) => {
      prepared.push(path)
      if (path.endsWith("/missing")) throw new Error("no such folder")
      if (setup?.version) return { source: "account" as const, version: setup.version, ok: true, ms: 5, steps: [{ name: "setup 1", ok: true, code: 0, ms: 5 }], log: "$ setup 1: npm install\n" }
    },
    refresh: async (path, why) => {
      refreshed.push(`${path} ${why}`)
      const ran: MachineRefresh = { at: new Date().toISOString(), why, ok: !path.endsWith("/broken"), ms: 3 }
      if (path.endsWith("/broken")) ran.failed = "migrate exited with 1"
      return ran
    },
    prefetchStart: async (harness) => {
      prefetched.push(harness)
      return harness === "none" ? undefined : { answered: true, stopped: false, ms: 12, readMiB: 230, readMs: 800 }
    },
    prefetchSignedIn: async (harness) => {
      signedIn.push(harness)
      return { ms: 7 }
    },
    version: "0.0.0-test",
    build: "test",
    dataRoot: options.dataRoot,
    work: options.work ?? (() => []),
    sessions: options.sessions,
    media: options.media ?? (() => undefined),
    sampleCpu: options.sampleCpu ?? (async () => undefined),
    profileHost: false,
    now: options.now ?? Date.now,
    linked: async (link) => void links.push(link),
    ...options.restore && { restore: options.restore },
    ...options.restoreFailed && { restoreFailed: options.restoreFailed },
    ...options.restoreBackoffMs && { restoreBackoffMs: options.restoreBackoffMs },
    ...options.saves && { saves: options.saves },
    ...options.artifacts && { artifacts: options.artifacts },
    ...options.resumed && { resumed: options.resumed },
    carriedFiles: (files) => void carried.push(files.flatMap((file) => file.names)),
    installSignIns: async (signIns, secrets, accounts, wanted) => {
      installs.push({ harnesses: signIns.map((signIn) => signIn.harness), secrets, ...(accounts && { accounts: accounts.map((one) => `${one.harness}:${one.account}:${"missing" in one ? "missing" : "given"}`) }) })
      // As the host does once a launch is pinned to an account: it asks the agent for that account's sign-in.
      if (accounts?.some((one) => "missing" in one)) wanted([{ harness: "claude", account: "work" }])
      await new Promise((resolve) => setTimeout(resolve, 20))
      return signIns.map((signIn) =>
        signIn.harness === "grok"
          ? { harness: signIn.harness, status: "failed" as const, at: new Date().toISOString(), reason: "no key" }
          : { harness: signIn.harness, status: "installed" as const, at: new Date().toISOString(), expiresAt: signIn.expiresAt },
      )
    },
  })
  runtime.start()
  after(() => runtime.stop())
  const state = (): MachineRuntimeState | undefined => messages.findLast((message) => message.type === "state")?.state
  /** A hang guard: what the host says comes within a tick or two of a second, or never. */
  const until = async (what: string, check: () => boolean, ms = 30_000) => {
    for (const deadline = Date.now() + ms; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 10))) if (check()) return
    assert.fail(`${what} within ${ms} ms; the host said ${JSON.stringify(state())}`)
  }
  return {
    runtime,
    messages,
    calls,
    workspaces,
    prepared,
    refreshed,
    prefetched,
    signedIn,
    installs,
    links,
    carried,
    state,
    tell: (message: AgentMessage) => agentEnd.write(`${JSON.stringify(message)}\n`),
    /** A line no agent of this version sends. */
    tellRaw: (line: string) => agentEnd.write(`${line}\n`),
    until,
    // A fresh fixture must finish its first handshake before the gateway can push frames to it.
    enrolled: () => until("enrolled", () => state()?.link === "connected" && state()?.enrolls === 1),
  }
}

const HostEventLineSchema = z.object({ channel: z.string(), type: z.string().optional(), payload: z.looseObject({ n: z.number().optional() }) })
const AnsweredSchema = z.object({ channel: z.string(), args: z.array(z.string()), client: z.string(), correlationId: z.string() })

const hostEvent = (n: number): RuntimeEvent => ({ type: "machine-test", payload: JSON.stringify({ type: "machine-test", n }) })

/** The Thread's events from its stream that came from the host, decoded as a socket client decodes its lines. */
async function hostEvents(gateway: ReturnType<typeof createFakeGateway>, count: number) {
  const stream = (await gateway.connectClient(desktop)).subscribe({ stream: threadStream("th-1"), after: 0 })
  const seen: Array<z.infer<typeof HostEventLineSchema>> = []
  while (seen.length < count) {
    const line = HostEventLineSchema.safeParse((await stream.next(5_000)).event.decode())
    if (line.success) seen.push(line.data)
  }
  stream.close()
  return seen
}

test("the agent's link makes the host the machine's runtime: the Thread's operations reach its dispatcher, and its events reach the Thread in order, once, across a drop", async () => {
  const cloud = await machineGateway()
  const agent = machineAgent({ dataRoot: join(scratch, "one") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected" && agent.state()?.enrolls === 1)
  assert.deepEqual(agent.links, [{ gatewayUrl: cloud.url, machine: "m-0123456789abcdef", credential: CREDENTIAL }], "the gateway's link given to what keeps its records and recipes in step")
  const generation = await cloud.gateway.assign("th-1", RUNTIME)
  agent.tell({ type: "inspect" })
  await agent.until("running the Thread", () => agent.state()?.threads[0]?.generation === generation)

  const [name, known] = [...hostOperations].find(([, call]) => call.replay === "read")!
  const session = await cloud.gateway.connectClient(desktop)
  const operation = toHostOperation(known.channel, hostCallInput(["a"], false), { id: crypto.randomUUID(), target: { kind: "thread", threadId: "th-1" }, actor: desktop, correlationId: "corr-machine-1", attempt: 1 })
  const answered = AnsweredSchema.parse(JSON.parse(hostReplyValue(await session.call(operation)) ?? "null"))
  assert.deepEqual(answered, { channel: known.channel, args: ["a"], client: "gateway:desktop:d-1", correlationId: "corr-machine-1" }, `${name} ran through the host's dispatcher`)

  agent.runtime.event("event", hostEvent(1))
  await agent.until("the first event acknowledged", () => agent.state()?.threads[0]?.waiting === 0 && agent.state()?.threads[0]?.acked === 1)
  cloud.drop()
  await agent.until("the drop noticed", () => agent.state()?.link !== "connected" || (agent.state()?.enrolls ?? 0) > 1, 30_000)
  agent.runtime.event("event", hostEvent(2))
  agent.runtime.event("event", hostEvent(3))
  await agent.until("enrolled again, and everything acknowledged", () => agent.state()?.enrolls === 2 && agent.state()?.threads[0]?.waiting === 0, 15_000)
  const events = await hostEvents(cloud.gateway, 3)
  assert.deepEqual(events.map((event) => [event.channel, event.payload.n]), [["event", 1], ["event", 2], ["event", 3]])
  assert.equal(agent.state()?.threads[0]?.lost, 0)

  // Too large for a gateway message: a live batch becomes the notice that its history changed; anything else is dropped and counted.
  const huge = "x".repeat(900_000)
  agent.runtime.event("event", { type: "live-batch", conversation: "c-1", payload: JSON.stringify({ type: "live-batch", batch: { id: "c-1", revision: 7, updates: [huge] } }) })
  agent.runtime.event("event", { type: "other", payload: JSON.stringify({ type: "other", huge }) })
  await agent.until("the notice acknowledged", () => agent.state()?.threads[0]?.acked === 4)
  const [notice] = (await hostEvents(cloud.gateway, 4)).slice(3)
  assert.deepEqual(notice?.payload, { type: "live-batch", batch: { id: "c-1", revision: 7, updates: [], historyChanged: true } })
  assert.deepEqual(agent.state()?.events, { emitted: 4, invalidated: 1, dropped: 1 })

  // A sampled batch's trace rides as its event's correlation ID, which the Thread logs and gives every reader.
  const reader = (await cloud.gateway.connectClient(desktop)).subscribe({ stream: threadStream("th-1"), after: 6 })
  // SAFETY: a batch as a live driver emits one, filled only as far as the machine runtime reads it (its trace).
  agent.runtime.event("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: "c-1", revision: 25, updates: [], emittedAt: Date.now(), trace: "st-0f3a9c2e-71b4" } } as never))
  assert.equal((await reader.next(5_000)).correlationId, "st-0f3a9c2e-71b4")
  reader.close()

  // Silenced: the link closes and stays closed, and nothing more is sent for the Thread.
  agent.tell({ type: "unlink", reason: "this machine is a copy of another" })
  await agent.until("silent", () => agent.state()?.link === "silent")
  await agent.until("the connection closed", () => cloud.connected() === 0)
  const upgrades = cloud.upgrades()
  agent.runtime.event("event", hostEvent(5))
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  assert.equal(cloud.upgrades(), upgrades, "no connection attempted while silent")
  assert.equal(agent.state()?.unlinked, "this machine is a copy of another")
  assert.equal(agent.links.at(-1), null, "and taken back once silenced")
})

test("the machine tells its Thread when it works and when it stops, a silent turn included; host-wide readings stay off the Thread's stream", async () => {
  const cloud = await machineGateway()
  let work: LifecycleWork[] = []
  const item = (status: LifecycleWork["status"], title: string): LifecycleWork => ({ id: title, token: title, title, provider: "claude", cwd: "/w", status, stoppable: true })
  const { result: agent, ticks } = await ticksSet(async () => {
    const started = machineAgent({ dataRoot: join(scratch, "activity"), work: () => work })
    await started.until("the host's hello", () => started.messages.some((message) => message.type === "hello"))
    return started
  })
  assert.ok(ticks.includes(1_000), `it looks each second: ${ticks.join(", ")} ms`)
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  await cloud.gateway.assign("th-1", RUNTIME)
  // Assigned, it says at once that nothing runs.
  await agent.until("idle said", () => cloud.gateway.activity("th-1")?.busy === false)
  // A turn starts and streams nothing: busy all the same, at the next tick. Without one it would never be said; the
  // wait is a hang guard thirty ticks long.
  work = [item("running", "a long build")]
  await agent.until("busy said of a turn that streams nothing", () => cloud.gateway.activity("th-1")?.busy === true)
  assert.deepEqual(cloud.gateway.activity("th-1")?.work, ["claude running: a long build"])
  // Waiting on a person isn't work: a question survives a pause.
  work = [item("waiting", "an approval")]
  await agent.until("idle again", () => cloud.gateway.activity("th-1")?.busy === false)
  // Readings about the machine's own harnesses never reach the Thread; the conversation's do.
  for (const type of ["account-usage", "account-catalog", "account-cooldown", "account-usage-spent", "harness-profile", "runtime-updates"]) agent.runtime.event("event", { type, payload: JSON.stringify({ type }) })
  agent.runtime.event("event", hostEvent(1))
  const [only] = await hostEvents(cloud.gateway, 1)
  assert.equal(only?.payload.n, 1)
  agent.tell({ type: "inspect" })
  await agent.until("one event counted, the readings not", () => agent.state()?.events.emitted === 1)
  // Passing state never goes into the Thread's log (numbered, kept in its object's storage): a running call's steps, a
  // view's hint, a viewer's file changing. Each as the host emits it, then one event that does belong there.
  assert.ok(["tool-steps", "view-hint", "file-changed"].every((type) => PASSING_EVENTS.has(type)), "steps, hints and file pings are passing state")
  const passing: HostEvent[] = [
    { type: "tool-steps", conversationId: "c-1", steps: { steps: [{ call: "screenshot", phase: "running" }], total: 1 } },
    { type: "tool-steps", conversationId: "c-1", steps: null },
    { type: "view-hint", hint: { epoch: "e-1", revision: 7, domain: "apps", fields: ["state"] } },
    { type: "file-changed", path: "/w/README.md" },
  ]
  for (const event of passing) agent.runtime.event("event", encodeRuntimeEvent(event))
  for (const type of PASSING_EVENTS) agent.runtime.event("event", { type, payload: JSON.stringify({ type }) })
  agent.runtime.event("event", hostEvent(2))
  const after = await hostEvents(cloud.gateway, 2)
  assert.deepEqual(after.map((line) => line.payload.n), [1, 2], "only the events that belong in the log reach it")
  agent.tell({ type: "inspect" })
  await agent.until("still only the two counted", () => agent.state()?.events.emitted === 2)
})

test("the machine reports the Sessions it owns on its link: everything at first, then what changed, never as a heartbeat, and everything again on a new link", async (t) => {
  const cloud = await machineGateway()
  const row = (state: ReportedSession["state"]): ReportedSession => ({ session: "0b8f3e1a-7c2d-4f6a-9e5b-1d3c8a7f2e60", thread: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40", conversation: "c-1", harness: "claude", title: "Retry the webhooks", state, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1 })
  let rows: ReportedSession[] | undefined
  let runtime: MachineRuntime | undefined
  const sessions = new SessionPublisher({ rows: () => rows, reportNow: () => runtime?.reportSessions() })
  const reports = t.mock.method(sessions, "report")
  const agent = machineAgent({ dataRoot: join(scratch, "sessions"), sessions })
  runtime = agent.runtime
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  // Before the host's core has loaded there's nothing to say.
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  assert.equal(cloud.gateway.reports(RUNTIME).length, 0)
  rows = [row("working")]
  await agent.until("everything said", () => cloud.gateway.reports(RUNTIME).length === 1)
  assert.deepEqual(cloud.gateway.reports(RUNTIME)[0]?.owned, [{ session: row("working").session, generation: 1 }])
  // The machine's activity heartbeat continues, but an unchanged list owns no one-second report tick.
  const beforeIdle = reports.mock.callCount()
  await new Promise((resolve) => setTimeout(resolve, 2_200))
  assert.equal(reports.mock.callCount(), beforeIdle, "idle activity heartbeats never ask the publisher to report")
  assert.equal(cloud.gateway.reports(RUNTIME).length, 1, "nothing again while nothing changed")
  rows = [row("idle")]
  sessions.changed()
  await agent.until("the change said", () => cloud.gateway.reports(RUNTIME).length === 2)
  assert.equal(cloud.gateway.reports(RUNTIME)[1]?.listed[0]?.state, "idle")
  assert.equal(cloud.gateway.reports(RUNTIME)[1]?.owned, undefined, "a change, not everything")
  // A new link: everything again, since the gateway it reaches may not have heard it.
  cloud.drop()
  await agent.until("linked again and everything said again", () => cloud.gateway.reports(RUNTIME).at(-1)?.owned !== undefined && cloud.gateway.reports(RUNTIME).length === 3)
})

/** A conversation's batch as its host emits it: whole, and compact against the answer it goes on with. */
function liveBatch(revision: number): Extract<HostEvent, { type: "live-batch" }> {
  const batch: LiveBatch = { id: "c-1", revision, updates: [{ kind: "text", id: "a", text: ` w${revision}` }] }
  return { type: "live-batch", batch, compact: compactLiveBatch(batch, { blocks: [{ type: "text", id: "a", text: "w" }], requests: [] }) }
}

const NoticeSchema = z.object({ streamNotice: z.string() }).loose()
const RevisionSchema = z.object({ batch: z.object({ revision: z.number() }).loose() }).loose()
/** The next batch a reader hears, by revision and the live form it came in, or the notice to read again in its place. */
async function nextBatch(reader: Subscription): Promise<{ revision: number; form: LiveForm } | { notice: string }> {
  for (;;) {
    const { text } = (await reader.next(5_000)).event
    const line = readEventLine(text)
    if (line?.type === "live-batch") return { revision: RevisionSchema.parse(JSON.parse(line.payload)).batch.revision, form: line.form }
    const notice = NoticeSchema.safeParse(JSON.parse(text))
    if (notice.success && notice.data.streamNotice === "reread") return { notice: "reread" }
  }
}

/** A relayed `tool-steps` event, by its total. */
const StepsHeardSchema = z.object({ steps: z.object({ total: z.number() }).nullable() })
const AppHintHeardSchema = z.looseObject({ conversationId: z.string(), revision: z.number() })

/** What the gateway said each time the form every reader reads changed. */
const formsSaid = (lines: GatewayLogLine[]) => lines.filter((line) => line.event === "live-form").map(({ form, readers, whole }) => ({ form, readers, whole }))

test("a Thread's batches go compact while every reader reads that form, and whole from the next one on while one doesn't", async () => {
  const lines: GatewayLogLine[] = []
  const cloud = await machineGateway(RUNTIME, { log: (line) => void lines.push(line) })
  const agent = machineAgent({ dataRoot: join(scratch, "forms") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  const generation = await cloud.gateway.assign("th-1", RUNTIME)
  const reads = (form: LiveForm) => agent.until(`the Thread's readers read form ${form}`, () => {
    agent.tell({ type: "inspect" })
    return agent.state()?.threads[0]?.generation === generation && agent.state()?.threads[0]?.form === form
  })
  const reader = (live?: LiveForm) => cloud.gateway.connectClient(desktop, live ? { live } : {}).then((session) => session.subscribe({ stream: threadStream("th-1"), after: Number.MAX_SAFE_INTEGER }))

  const compact = await reader(COMPACT_LIVE_FORM)
  await reads(COMPACT_LIVE_FORM)
  agent.runtime.event("event", encodeRuntimeEvent(liveBatch(1)))
  assert.deepEqual(await nextBatch(compact), { revision: 1, form: COMPACT_LIVE_FORM }, "compact while its one reader reads it")
  // A reader of an older build comes: from the next batch on, whole for both.
  const whole = await reader()
  await reads(WHOLE_LIVE_FORM)
  agent.runtime.event("event", encodeRuntimeEvent(liveBatch(2)))
  assert.deepEqual(await nextBatch(compact), { revision: 2, form: WHOLE_LIVE_FORM })
  assert.deepEqual(await nextBatch(whole), { revision: 2, form: WHOLE_LIVE_FORM })
  // And goes: compact again, with nothing missed or heard twice by the reader that stayed.
  whole.close()
  await reads(COMPACT_LIVE_FORM)
  agent.runtime.event("event", encodeRuntimeEvent(liveBatch(3)))
  assert.deepEqual(await nextBatch(compact), { revision: 3, form: COMPACT_LIVE_FORM })
  // Read by nobody, it goes whole: whoever reads it next may read no other.
  compact.close()
  assert.deepEqual(formsSaid(lines), [{ form: 2, readers: 1, whole: 0 }, { form: 1, readers: 2, whole: 1 }, { form: 2, readers: 1, whole: 0 }, { form: 1, readers: 0, whole: 0 }], "each change logged with its readers")
  agent.tell({ type: "inspect" })
  await agent.until("the compact frames counted", () => agent.state()?.threads[0]?.compact === 2)
})

test("a watched conversation's updates go compact while every watcher reads that form, and whole from the next one on while one doesn't", async () => {
  const lines: GatewayLogLine[] = []
  const cloud = await machineGateway(RUNTIME, { log: (line) => void lines.push(line) })
  const sessions = new SessionPublisher({ rows: () => undefined })
  const agent = machineAgent({ dataRoot: join(scratch, "watch-forms"), sessions })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  const watcher = (live?: LiveForm) => cloud.gateway.connectClient(desktop, live ? { live } : {}).then((session) => session.subscribe({ stream: sessionStream(RUNTIME, "c-1"), after: 0 }))
  const reads = (compact: number) => agent.until(`${compact} conversation watched compact`, () => sessions.readings().watched === 1 && sessions.readings().compact === compact)

  const compact = await watcher(COMPACT_LIVE_FORM)
  await reads(1)
  assert.equal(sessions.readings().negotiated, true)
  sessions.own(liveBatch(1))
  assert.deepEqual(await nextBatch(compact), { revision: 1, form: COMPACT_LIVE_FORM }, "compact while its one watcher reads it")
  const whole = await watcher()
  await reads(0)
  sessions.own(liveBatch(2))
  assert.deepEqual(await nextBatch(compact), { revision: 2, form: WHOLE_LIVE_FORM })
  assert.deepEqual(await nextBatch(whole), { revision: 2, form: WHOLE_LIVE_FORM })
  whole.close()
  await reads(1)
  sessions.own(liveBatch(3))
  assert.deepEqual(await nextBatch(compact), { revision: 3, form: COMPACT_LIVE_FORM })
  compact.close()
  assert.deepEqual(formsSaid(lines), [{ form: 2, readers: 1, whole: 0 }, { form: 1, readers: 2, whole: 1 }, { form: 2, readers: 1, whole: 0 }], "each change logged with its watchers")
})

/** A conversation's history page of `turns` turns, as a turn's end reads it back. */
function historyPage(turns: number): ThreadPage {
  const entries: Entry[] = Array.from({ length: turns }, (_, at) => [
    { type: "user" as const, id: `user-${at}`, text: `Turn ${at}: say what's left of the plan.` },
    { type: "text" as const, id: `answer-${at}`, text: `Turn ${at}: ${"what's left is written out here. ".repeat(6)}` },
  ]).flat()
  return { ref: { harness: "codex", nativeId: "native-1", path: "/records/rollout.jsonl", bytes: turns * 1_000, updatedAt: "2026-12-24T00:00:00Z" }, entries, start: 0, total: entries.length, hasEarlier: false }
}

/** A turn's end that adds its entries to the page: the batch, its compact form, and the page as what changed of `before`'s. */
function pageBatch(revision: number, before: ThreadPage, after: ThreadPage): Extract<HostEvent, { type: "live-batch" }> {
  const batch: LiveBatch = { id: "c-1", revision, updates: [], base: after, baseCoveredBlocks: 0 }
  const compact = compactLiveBatch(batch, { blocks: [], requests: [] })
  return { type: "live-batch", batch, compact, patched: basePatchedLiveBatch(compact, before) }
}

const PageHeardSchema = z.object({ batch: z.looseObject({ revision: z.number(), base: z.unknown().optional(), basePatch: z.unknown().optional() }) })
/** The next batch a watcher hears: its revision, the live form it came in, whether it carried its page whole or as what changed, and its size. */
async function heardPage(reader: Subscription) {
  let text = (await reader.next(5_000)).event.text
  // A subscription's first frame says the stream's head; anything after it here is a batch.
  if (NoticeSchema.safeParse(JSON.parse(text)).data?.streamNotice === "head") text = (await reader.next(5_000)).event.text
  const line = readEventLine(text)
  if (line?.type !== "live-batch") throw new Error(`not a batch: ${text.slice(0, 200)}`)
  const { batch: fields } = PageHeardSchema.parse(JSON.parse(line.payload))
  // SAFETY: the same batch, as the owner's host wrote it and a window reads it (`CompactLiveBatch`).
  const batch = (JSON.parse(line.payload) as { batch: CompactLiveBatch }).batch
  const page = fields.basePatch !== undefined ? "patch" : fields.base !== undefined ? "whole" : "none"
  return { revision: fields.revision, form: batchPayloadForm(line.payload), page, batch, chars: text.length }
}

test("a watched conversation whose watchers all read page patches is sent its history page as what changed through the gateway, and whole again while a compact watcher watches", async () => {
  const cloud = await machineGateway()
  const sessions = new SessionPublisher({ rows: () => undefined })
  const agent = machineAgent({ dataRoot: join(scratch, "watch-pages"), sessions })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  // Each says its form on its connection's URL, read as the gateway reads it (`declaredLiveForm`).
  const said = (live: LiveForm) => declaredLiveForm(new URL(clientEndpointPath({ kind: "runtime", runtimeId: RUNTIME }, live), "wss://gateway.example"))
  const watcher = (live: LiveForm) => cloud.gateway.connectClient(desktop, { live: said(live) }).then((session) => session.subscribe({ stream: sessionStream(RUNTIME, "c-1"), after: 0 }))
  const reads = (compact: number, patched: number) => agent.until(`${patched} of ${compact} compact conversations watched as page patches`,
    () => sessions.readings().watched === 1 && sessions.readings().compact === compact && sessions.readings().patched === patched)
  const pages = [historyPage(40), historyPage(41), historyPage(42), historyPage(43)]

  const patches = await watcher(BASE_PATCH_LIVE_FORM)
  await agent.until("the conversation watched", () => sessions.readings().watched === 1 && sessions.readings().compact === 1)
  sessions.own(pageBatch(1, pages[0]!, pages[1]!))
  const first = await heardPage(patches)
  assert.deepEqual([first.revision, first.form, first.page], [1, BASE_PATCH_LIVE_FORM, "patch"], "the page as what changed while its one watcher reads that")
  assert.deepEqual(expandLiveBatch(first.batch, { blocks: [], base: pages[0]! }).batch.base, pages[1], "which, read against the page it holds, is the page after")
  assert.ok(first.chars * 10 < JSON.stringify(pages[1]).length, `far fewer characters (${first.chars}) than the page whole`)

  // A watcher of an older build comes: from the next batch on, the page goes whole, compact, to both.
  const compact = await watcher(COMPACT_LIVE_FORM)
  await reads(1, 0)
  sessions.own(pageBatch(2, pages[1]!, pages[2]!))
  for (const reader of [patches, compact]) {
    const heard = await heardPage(reader)
    assert.deepEqual([heard.revision, heard.form, heard.page], [2, COMPACT_LIVE_FORM, "whole"])
  }
  compact.close()
  await reads(1, 1)
  sessions.own(pageBatch(3, pages[2]!, pages[3]!))
  const back = await heardPage(patches)
  assert.deepEqual([back.revision, back.form, back.page], [3, BASE_PATCH_LIVE_FORM, "patch"], "page patches again once it's gone")
  patches.close()
})

test("a watched conversation's running js steps reach the watchers that read passing state at most once a second, unnumbered, the newest each time, and its end at once", async () => {
  const cloud = await machineGateway()
  let clock = 1_000_000
  const timers: Array<() => void> = []
  const sessions = new SessionPublisher({ rows: () => undefined, now: () => clock, schedule: (run) => void timers.push(run) })
  const agent = machineAgent({ dataRoot: join(scratch, "watch-steps"), sessions })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  const watcher = await cloud.gateway.connectClient(desktop, { ephemeral: true }).then((session) => session.subscribe({ stream: sessionStream(RUNTIME, "c-1"), after: 0 }))
  // A watcher whose client doesn't read passing state: it hears the batches and never a step.
  const plain = await cloud.gateway.connectClient(desktop, {}).then((session) => session.subscribe({ stream: sessionStream(RUNTIME, "c-1"), after: 0 }))
  await agent.until("watched", () => sessions.readings().watched === 1)
  const steps = (total: number) => ({ steps: [{ call: total % 2 ? "status" : "help", phase: "running" as const }], total })
  const heard = async (): Promise<{ type: string; total: number | null }> => {
    for (;;) {
      const frame = await watcher.next(5_000)
      const line = readEventLine(frame.event.text)
      if (line?.type === "tool-steps") {
        assert.deepEqual([frame.ephemeral, frame.seq], [true, 0], "steps are passing state, with no place in the stream")
        return { type: line.type, total: StepsHeardSchema.parse(JSON.parse(line.payload)).steps?.total ?? null }
      }
      if (line?.type === "live-batch") return { type: line.type, total: RevisionSchema.parse(JSON.parse(line.payload)).batch.revision }
    }
  }
  sessions.own({ type: "tool-steps", conversationId: "c-1", steps: steps(1) })
  assert.deepEqual(await heard(), { type: "tool-steps", total: 1 }, "the first goes at once")
  clock += 100
  sessions.own({ type: "tool-steps", conversationId: "c-1", steps: steps(2) })
  clock += 100
  sessions.own({ type: "tool-steps", conversationId: "c-1", steps: steps(3) })
  sessions.own(liveBatch(1))
  assert.deepEqual(await heard(), { type: "live-batch", total: 1 }, "a batch isn't held behind the steps waiting")
  assert.equal(timers.length, 1, "one send waits, however many came")
  clock += 800
  timers.shift()!()
  assert.deepEqual(await heard(), { type: "tool-steps", total: 3 }, "the newest goes when its second is up; the one between never does")
  clock += 100
  sessions.own({ type: "tool-steps", conversationId: "c-1", steps: steps(4) })
  sessions.own({ type: "tool-steps", conversationId: "c-1", steps: null })
  assert.deepEqual(await heard(), { type: "tool-steps", total: null }, "the call's end goes at once")
  clock += 1_000
  for (const run of timers.splice(0)) run()
  sessions.own(liveBatch(2))
  assert.deepEqual(await heard(), { type: "live-batch", total: 2 }, "the steps waiting when the call ended never go after its end")
  sessions.own({ type: "tool-steps", conversationId: "c-2", steps: steps(1) })
  sessions.own(liveBatch(3))
  assert.deepEqual(await heard(), { type: "live-batch", total: 3 }, "an unwatched conversation's steps go nowhere")
  const plainHeard: string[] = []
  for (;;) {
    const line = readEventLine((await plain.next(5_000)).event.text)
    if (line?.type) plainHeard.push(line.type)
    if (plainHeard.filter((type) => type === "live-batch").length === 3) break
  }
  assert.deepEqual(plainHeard, ["live-batch", "live-batch", "live-batch"], "a watcher that doesn't read passing state hears the batches alone")
  watcher.close()
  plain.close()
})

test("a cloud Thread's running js steps and its app's hints reach its readers that read passing state, routed by conversation, unnumbered and never in its log", async () => {
  const cloud = await machineGateway()
  let clock = 1_000_000
  const timers: Array<() => void> = []
  let machine: MachineRuntime | undefined
  // As the host composes it on a machine (`machinePassing`): the publisher's passing state goes to the Threads it runs.
  const sessions = new SessionPublisher({ rows: () => undefined, now: () => clock, schedule: (run) => void timers.push(run), appsFollowing: () => new Set(["c-1"]), threadPassing: (event) => machine?.passing(event) })
  const agent = machineAgent({ dataRoot: join(scratch, "thread-passing"), sessions })
  machine = agent.runtime
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  await cloud.gateway.assign("th-1", RUNTIME)
  await agent.until("assigned", () => cloud.gateway.activity("th-1") !== undefined)
  // A phone following the Thread, as every reader of a cloud Thread follows it; and a client that doesn't read passing state.
  const phone = await cloud.gateway.connectClient(desktop, { ephemeral: true }).then((session) => session.subscribe({ stream: threadStream("th-1"), after: Number.MAX_SAFE_INTEGER }))
  const plain = await cloud.gateway.connectClient(desktop, {}).then((session) => session.subscribe({ stream: threadStream("th-1"), after: Number.MAX_SAFE_INTEGER }))
  const heard = async (reader: Subscription, type: string) => {
    for (;;) {
      const frame = await reader.next(5_000)
      const line = readEventLine(frame.event.text)
      if (line?.type === type) return { frame, line }
    }
  }
  const steps = (total: number) => ({ steps: [{ call: "screenshot", phase: "running" as const }], total })
  sessions.own({ type: "tool-steps", conversationId: "c-1", steps: steps(1) })
  const first = await heard(phone, "tool-steps")
  assert.deepEqual([first.frame.ephemeral, first.frame.seq, first.line.conversation], [true, 0, "c-1"], "steps are passing state, routed by their conversation")
  assert.equal(StepsHeardSchema.parse(JSON.parse(first.line.payload)).steps?.total, 1)
  // Throttled as a watcher's: the newest when its second is up.
  clock += 100
  sessions.own({ type: "tool-steps", conversationId: "c-1", steps: steps(2) })
  sessions.own({ type: "tool-steps", conversationId: "c-1", steps: steps(3) })
  assert.equal(timers.length, 1, "one send waits, however many came")
  clock += 900
  timers.shift()!()
  assert.equal(StepsHeardSchema.parse(JSON.parse((await heard(phone, "tool-steps")).line.payload)).steps?.total, 3)
  sessions.own({ type: "view-hint", hint: { epoch: "e-1", revision: 7, domain: "apps", fields: ["state"] } })
  const hint = await heard(phone, "conversation-app-hint")
  assert.deepEqual([hint.frame.ephemeral, hint.frame.seq, hint.line.conversation], [true, 0, "c-1"])
  assert.deepEqual(AppHintHeardSchema.parse(JSON.parse(hint.line.payload)), { type: "conversation-app-hint", conversationId: "c-1", epoch: "e-1", revision: 7, fields: ["state"] })
  // A kept event after it all: the client that doesn't read passing state hears it first, and the log holds it alone.
  agent.runtime.event("event", hostEvent(1))
  const kept = await plain.next(5_000)
  assert.deepEqual([kept.ephemeral, HostEventLineSchema.parse(kept.event.decode()).payload.n], [undefined, 1], "nothing passing reached the plain reader before the kept event")
  const log = await hostEvents(cloud.gateway, 1)
  assert.deepEqual(log.map((line) => line.payload.n), [1])
  agent.tell({ type: "inspect" })
  await agent.until("only the kept event took a number", () => agent.state()?.threads?.[0]?.localSeq === 1 && agent.state()?.events.emitted === 1)
  phone.close()
  plain.close()
})

test("a change a list shows on the machine goes out at once, not at its next tick", async () => {
  const cloud = await machineGateway()
  const row = (state: ReportedSession["state"]): ReportedSession => ({ session: "0b8f3e1a-7c2d-4f6a-9e5b-1d3c8a7f2e60", thread: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40", conversation: "c-1", harness: "claude", state, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1 })
  let rows: ReportedSession[] | undefined
  let shown: ReportedSession["state"] = "working"
  // As composition makes it on a cloud machine: the early report goes on the machine's own link.
  let runtime: MachineRuntime | undefined
  // The publisher's clock stands still, so after its first report normal pacing never admits another one: only an
  // urgent change is said at all.
  const frozen = Date.now()
  const sessions = new SessionPublisher({ rows: () => rows, shown: () => ({ state: shown }), reportNow: () => runtime?.reportSessions(), now: () => frozen })
  const agent = machineAgent({ dataRoot: join(scratch, "sessions-early"), sessions })
  runtime = agent.runtime
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  rows = [row("working")]
  await agent.until("everything said on its own ready deadline", () => cloud.gateway.reports(RUNTIME).length === 1)
  // SAFETY: a host event as a live driver emits one, filled only as far as the publisher reads it.
  sessions.own({ type: "live-batch", batch: { id: "c-1", revision: 2, updates: [] } } as never)
  // The turn ends just after that tick: the next is a second away.
  rows = [row("idle")]
  shown = "idle"
  // SAFETY: as above, a host event filled only as far as the publisher reads it.
  sessions.own({ type: "live-batch", batch: { id: "c-1", revision: 3, updates: [] } } as never)
  await agent.until("the change said at once, which the tick never would", () => cloud.gateway.reports(RUNTIME).length === 2, 10_000)
  assert.equal(cloud.gateway.reports(RUNTIME)[1]?.listed[0]?.state, "idle")
})

test("a machine that woke keeps a connection that survived its pause, and replaces one that didn't once its probe runs out", async () => {
  const cloud = await machineGateway()
  const agent = machineAgent({ dataRoot: join(scratch, "woke") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected" && agent.state()?.enrolls === 1)
  // It survived: the ping is answered, and the connection the gateway may be sending on stays. The successor opened
  // beside the probe (if the answer didn't come first) never enrols, and closes unused.
  const upgrades = cloud.upgrades()
  agent.tell({ type: "wake" })
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  assert.ok(cloud.upgrades() <= upgrades + 1, "at most the successor opened beside the probe")
  assert.equal(agent.state()?.enrolls, 1, "nothing enrolled in place of one that answered")
  assert.equal(agent.state()?.lastWake?.how, "kept", "the agent hears the link is back, and lets the wake's chores go")
  // It didn't: nothing answers, and the successor opened at the wake replaces it once the 1.5 s probe runs out, long
  // before the 25 s heartbeat would have found it dead.
  cloud.silence()
  const woke = Date.now()
  const before = cloud.upgrades()
  const { waits } = await ranOut(async () => {
    agent.tell({ type: "wake" })
    await agent.until("its successor opened beside the probe", () => cloud.upgrades() === before + 1, 1_000)
    assert.equal(agent.state()?.enrolls, 1, "and not enrolled while the probe waits")
    await agent.until("enrolled on it, before the heartbeat", () => agent.state()?.link === "connected" && agent.state()?.enrolls === 2, 20_000)
  })
  const replacedMs = Date.now() - woke
  assert.ok(replacedMs >= 1_400, `replaced only once the probe went unanswered (${replacedMs} ms)`)
  // Its 1.5 s run past the connection's round trip, a few milliseconds on loopback.
  assert.ok(waits.some((ms) => ms >= 1_500 && ms < 1_600), `the probe that ran out was its 1.5 s past the round trip: ${waits.filter((ms) => ms >= 1_000).join(", ")} ms`)
  assert.equal(cloud.upgrades(), before + 1, "by the successor opened at the wake, with no connection opened after the probe")
  await agent.until("the agent told the link is back", () => agent.state()?.lastWake?.how === "replaced")
})

test("an operation carried by the agent as the machine woke runs as the link's would, fenced by generation, and once when the link brings it too", async () => {
  const cloud = await machineGateway()
  const agent = machineAgent({ dataRoot: join(scratch, "carried-operations") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  const hello = agent.messages.find((message) => message.type === "hello")
  assert.ok(hello?.type === "hello" && hello.protocol >= 16, "the host says it takes carried operations")
  const [, known] = [...hostOperations].find(([, call]) => call.replay === "replay")!
  const operation = toHostOperation(known.channel, hostCallInput(["carried"], false), { id: crypto.randomUUID(), target: { kind: "thread", threadId: "th-1" }, actor: desktop, correlationId: "corr-carried", attempt: 1 })
  const carriedReply = async (id: string) => {
    await agent.until(`the carried reply to ${id}`, () => agent.messages.some((message) => message.type === "carried-reply" && message.id === id))
    const said = agent.messages.find((message) => message.type === "carried-reply" && message.id === id)
    assert.ok(said?.type === "carried-reply")
    return decodeReply(said.reply)
  }
  // Before its first link the host runs no Thread: refused as not applied, and the link brings it.
  agent.tell({ type: "carried", id: "early", threadId: "th-1", generation: 1, operation: encodeOperation(operation) })
  const early = await carriedReply("early")
  assert.ok(!early.ok && early.problem.outcome === "not-applied" && early.problem.type.endsWith("fenced"))
  assert.equal(agent.calls.length, 0)

  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  const generation = await cloud.gateway.assign("th-1", RUNTIME)
  agent.tell({ type: "inspect" })
  await agent.until("running the Thread", () => agent.state()?.threads[0]?.generation === generation)

  // Another generation is fenced, as the link's would be.
  agent.tell({ type: "carried", id: "stale", threadId: "th-1", generation: generation + 1, operation: encodeOperation(operation) })
  const stale = await carriedReply("stale")
  assert.ok(!stale.ok && stale.problem.outcome === "not-applied")
  assert.equal(agent.calls.length, 0, "a fenced operation never reaches the dispatcher")

  // Its own generation runs through the dispatcher, answered on the agent's channel.
  agent.tell({ type: "carried", id: "woke", threadId: "th-1", generation, operation: encodeOperation(operation) })
  const ran = await carriedReply("woke")
  assert.ok(ran.ok, "ran")
  assert.deepEqual(agent.calls, [known.channel])
  // The link brings the same operation (its carried answer was lost): it takes that answer, and runs nothing again.
  const session = await cloud.gateway.connectClient(desktop)
  const linked = await session.call(operation)
  assert.equal(hostReplyValue(linked), hostReplyValue(ran), "the link's answer is the carried run's")
  assert.deepEqual(agent.calls, [known.channel], "run once")
  // An operation the link brings that no agent carried runs as it always has.
  const other = toHostOperation(known.channel, hostCallInput(["other"], false), { id: crypto.randomUUID(), target: { kind: "thread", threadId: "th-1" }, actor: desktop, correlationId: "corr-other", attempt: 1 })
  assert.ok((await session.call(other)).ok)
  assert.deepEqual(agent.calls, [known.channel, known.channel])
})

test("a credential the agent renewed keeps the connection, and the next connection and the records carry it", async () => {
  const cloud = await machineGateway()
  const agent = machineAgent({ dataRoot: join(scratch, "renewed") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  const link = { type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 } as const
  agent.tell(link)
  await agent.until("enrolled", () => agent.state()?.link === "connected" && agent.state()?.enrolls === 1)
  const renewed = `mmc_${"r".repeat(43)}`
  cloud.accepted.add(renewed)
  const upgrades = cloud.upgrades()
  agent.tell({ ...link, credential: renewed })
  await agent.until("the records given the renewed credential", () => agent.links.at(-1)?.credential === renewed)
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(cloud.upgrades(), upgrades, "the connection goes on")
  assert.equal(agent.state()?.enrolls, 1)
  // The old credential is retired: the next connection must carry the renewed one.
  cloud.accepted.delete(CREDENTIAL)
  cloud.drop()
  await agent.until("enrolled again on the renewed credential", () => agent.state()?.link === "connected" && agent.state()?.enrolls === 2, 15_000)
})

test("a wake that renewed nothing lets a move's preferences check go on past a read the pause lost", async () => {
  const cloud = await machineGateway()
  // The account's preferences as a cloud machine keeps them. A read made as the machine pauses is never answered.
  const answer = { account: "ana", preferences: {}, revision: 0 }
  const lost: Array<PromiseWithResolvers<AccountPreferences>> = []
  let losing = false
  const preferences = new PreferenceStore({
    file: join(scratch, "bare-wake-preferences.json"),
    account: { account: "ana", origin: "https://example.com", read: async () => {
      if (!losing) return answer
      losing = false
      const read = Promise.withResolvers<AccountPreferences>()
      lost.push(read)
      return read.promise
    }, write: async () => undefined },
    announce: () => {},
  })
  const agent = machineAgent({ dataRoot: join(scratch, "bare-wake"), resumed: () => preferences.resumed() })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  const link = { type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 } as const
  agent.tell(link)
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  const pausedOn = async () => {
    losing = true
    const count = lost.length
    const pending = preferences.sync()
    await agent.until("a read on the wire as the machine pauses", () => lost.length > count)
    return { pending }
  }
  // A move's check asked after the wake: not told of it, the preferences wait behind the lost read until it times out
  // (20 s), and the move is refused meanwhile.
  const checked = async (what: string) => {
    const outcome = await Promise.race([preferences.syncForMove().then(() => "checked"), new Promise((resolve) => setTimeout(resolve, 1_000, "still waiting"))])
    assert.equal(outcome, "checked", what)
  }
  const first = await pausedOn()
  agent.tell({ type: "wake" })
  await checked("after the agent says the machine woke")
  // The agent's same link again, a wake that renewed no credential, says the same.
  const second = await pausedOn()
  agent.tell(link)
  await checked("after the agent's same link again")
  for (const read of lost) read.resolve(answer)
  await Promise.all([first.pending, second.pending])
})

test("a borrow push waits for runtime enrolment, not just an open socket", async () => {
  const admission = Promise.withResolvers<void>()
  let received = false
  const cloud = await machineGateway(RUNTIME, {}, () => {
    received = true
    return admission.promise
  })
  const agent = machineAgent({ dataRoot: join(scratch, "borrow-enrolment") })
  try {
    agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
    await agent.until("the enrolment request held by the gateway", () => received)
    await agent.until("the socket open while enrolment waits", () => agent.state()?.link === "connected")
    assert.equal(agent.state()?.enrolls, 0)
    let ready = false
    const waiting = agent.enrolled().then(() => { ready = true })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(ready, false, "socket-open must not permit a gateway push before the enrolment reply")
    admission.resolve()
    await waiting
    const push = { push: "ended", lease: "l-1", why: "revoked" } as const
    cloud.send({ type: "borrow", threadId: "th-1", seq: 4, push })
    await agent.until("the push passed on after enrolment", () => agent.messages.some((message) => message.type === "borrow"))
    assert.deepEqual(agent.messages.find((message) => message.type === "borrow"), { type: "borrow", threadId: "th-1", seq: 4, push })
    assert.equal(agent.state()?.lastEnding, undefined, "there was no enrolment rejection and reconnect")
  } finally { admission.resolve() }
})

test("what the machine's Thread borrows reaches the agent as the gateway pushes it, unchanged", async () => {
  const cloud = await machineGateway()
  const agent = machineAgent({ dataRoot: join(scratch, "borrow") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello" && message.protocol >= 10))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.enrolled()
  const push = { push: "ended", lease: "l-1", why: "revoked" } as const
  cloud.send({ type: "borrow", threadId: "th-1", seq: 4, push })
  await agent.until("the push passed on", () => agent.messages.some((message) => message.type === "borrow"))
  assert.deepEqual(agent.messages.find((message) => message.type === "borrow"), { type: "borrow", threadId: "th-1", seq: 4, push })
})

test("the sign-ins the agent gives are installed one set at a time, the newest last, and what became of each is in the runtime's state", async () => {
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-sign-ins-") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello" && message.protocol >= 2))
  const signIn = (harness: "claude" | "codex" | "grok") => ({ harness, label: null, expiresAt: null, payload: { key: harness } })
  agent.tell({ type: "sign-ins", secrets: "/run/mako/secrets/host", signIns: [signIn("claude")] })
  agent.tell({ type: "sign-ins", secrets: "/run/mako/secrets/host", signIns: [signIn("codex")] })
  agent.tell({ type: "sign-ins", secrets: "/run/mako/secrets/host", signIns: [signIn("claude"), signIn("codex"), signIn("grok")] })
  await agent.until("the newest set installed", () => agent.state()?.signIns.length === 3)
  assert.deepEqual(agent.installs.map((install) => install.harnesses.join(",")), ["claude", "claude,codex,grok"], "a set replaced before its turn is never installed")
  assert.deepEqual(agent.state()?.signIns.map((install) => `${install.harness}:${install.status}`), ["claude:installed", "codex:installed", "grok:failed"])
  agent.tellRaw(JSON.stringify({ type: "sign-ins", secrets: "relative", signIns: [] }))
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(agent.installs.length, 2, "a folder that isn't absolute is refused")

  // Protocol 14: the accounts the Thread is pinned to come beside the set, and the host asks for them by name.
  assert.ok(agent.messages.some((message) => message.type === "hello" && message.protocol >= 14))
  agent.tell({ type: "sign-ins", secrets: "/run/mako/secrets/host", signIns: [signIn("claude")], accounts: [{ harness: "claude", account: "work", missing: true, away: false }] })
  await agent.until("the host asks for the pinned account", () => agent.messages.some((message) => message.type === "sign-ins-wanted"))
  assert.deepEqual(agent.installs.at(-1)?.accounts, ["claude:work:missing"])
  assert.deepEqual(agent.messages.find((message) => message.type === "sign-ins-wanted"), { type: "sign-ins-wanted", accounts: [{ harness: "claude", account: "work" }] })
})

test("the workspace the agent gives opens once however often it's given, and one that failed is tried again", async () => {
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-workspace-") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello" && message.protocol >= 3))
  const opens = () => agent.workspaces.length
  agent.tell({ type: "workspace", path: "/home/node/work/missing" })
  await agent.until("the failure reported", () => agent.state()?.workspace?.status === "failed")
  assert.equal(agent.state()?.workspace?.reason, "no such folder")
  agent.tell({ type: "workspace", path: "/home/node/work/missing" })
  await agent.until("tried again", () => opens() === 2)
  agent.tell({ type: "workspace", path: "/home/node/work/repo" })
  agent.tell({ type: "workspace", path: "/home/node/work/repo" })
  await agent.until("the workspace opened", () => agent.state()?.workspace?.status === "opened" && agent.state()?.workspace?.path === "/home/node/work/repo")
  agent.tell({ type: "workspace", path: "/home/node/work/repo" })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(opens(), 3, "the workspace already open isn't opened again")
  agent.tellRaw(JSON.stringify({ type: "workspace", path: "relative" }))
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(opens(), 3, "a folder that isn't absolute is refused")
})

test("the carried files the agent placed reach the host by name, and a move's arrival asks for them again and waits for the answer", async () => {
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-carried-") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello" && message.protocol >= 7))
  agent.tell({ type: "carried-files", files: [{ path: ".env", names: ["SHOP_TOKEN"] }] })
  await agent.until("the names given to the host", () => agent.carried.length === 1)
  assert.deepEqual(agent.carried[0], ["SHOP_TOKEN"])

  const asked = agent.runtime.refreshCarried()
  await agent.until("the agent asked", () => agent.messages.some((message) => message.type === "carried-files-refresh"))
  const request = agent.messages.findLast((message) => message.type === "carried-files-refresh")
  assert.ok(request?.type === "carried-files-refresh")
  // Another placing's answer isn't this one's.
  agent.tell({ type: "carried-files", files: [], answers: "someone-else" })
  agent.tell({ type: "carried-files", files: [{ path: ".env", names: ["SHOP_TOKEN", "NEW_KEY"] }], answers: request.id })
  assert.deepEqual(await asked, { files: [{ path: ".env", names: ["SHOP_TOKEN", "NEW_KEY"] }] })
  assert.deepEqual(agent.carried.at(-1), ["SHOP_TOKEN", "NEW_KEY"])
  await agent.until("the state says what's placed", () => {
    agent.tell({ type: "inspect" })
    return agent.state()?.carried?.files.length === 1
  })

  const failing = agent.runtime.refreshCarried()
  await agent.until("asked again", () => agent.messages.filter((message) => message.type === "carried-files-refresh").length === 2)
  const second = agent.messages.findLast((message) => message.type === "carried-files-refresh")
  assert.ok(second?.type === "carried-files-refresh")
  agent.tell({ type: "carried-files", files: [], problem: "the gateway answered 503", answers: second.id })
  assert.deepEqual(await failing, { files: [], problem: "the gateway answered 503" })
})

test("before a pull request the host asks the agent whether it goes as the person, and an unanswered ask is unknown, never off", async () => {
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-person-") })
  const asked = agent.runtime.githubPerson()
  await agent.until("the agent asked", () => agent.messages.some((message) => message.type === "github-person-refresh"))
  const request = agent.messages.findLast((message) => message.type === "github-person-refresh")
  assert.ok(request?.type === "github-person-refresh")
  agent.tell({ type: "github-person", answers: "someone-else", person: { state: "off" } })
  agent.tell({ type: "github-person", answers: request.id, person: { state: "on", login: "ada", expiresAt: null } })
  assert.deepEqual(await asked, { state: "on", login: "ada", expiresAt: null })
  // A token in the answer isn't the protocol's: the message is refused whole, so the ask isn't answered by it.
  const again = agent.runtime.githubPerson()
  await agent.until("asked again", () => agent.messages.filter((message) => message.type === "github-person-refresh").length === 2)
  const second = agent.messages.findLast((message) => message.type === "github-person-refresh")
  assert.ok(second?.type === "github-person-refresh")
  agent.tellRaw(JSON.stringify({ type: "github-person", answers: second.id, person: { state: "on", login: "ada", expiresAt: null, token: "github_pat_madeUpForTests0123456789" } }))
  agent.tell({ type: "github-person", answers: second.id, person: { state: "unusable", problem: "Mako Cloud couldn't open your GitHub token." } })
  assert.deepEqual(await again, { state: "unusable", problem: "Mako Cloud couldn't open your GitHub token." })
  agent.runtime.stop()
  assert.equal((await agent.runtime.githubPerson()).state, "unknown", "a runtime that can't ask says unknown")
})

test("at its agents' first computer use the host asks the agent for the desktop, which an older agent can't give, and the Desktop switch can refuse", async () => {
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-desktop-") })
  const { DESKTOP_AGENT_OLDER, DESKTOP_OFF } = await import("@mako/host/contracts/machine-agent")
  // An agent that never said how its desktop stands predates desktops: refused at once, nothing asked.
  assert.deepEqual(await agent.runtime.desktop(), { refused: DESKTOP_AGENT_OLDER })
  assert.equal(agent.messages.some((message) => message.type === "desktop-start"), false)
  agent.tell({ type: "desktop", state: "none" })
  const started = agent.runtime.desktop()
  await agent.until("the agent asked", () => agent.messages.some((message) => message.type === "desktop-start"))
  const ask = agent.messages.findLast((message) => message.type === "desktop-start")
  assert.ok(ask?.type === "desktop-start")
  agent.tell({ type: "desktop", answers: ask.id, state: "running", display: ":0", bus: "unix:path=/run/mako-desktop/bus", ms: 2435 })
  assert.deepEqual(await started, { env: { DISPLAY: ":0", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/mako-desktop/bus" }, started: true, ms: 2435 })
  // Running already: the same environment, started by nobody this time.
  const again = agent.runtime.desktop()
  await agent.until("asked again", () => agent.messages.filter((message) => message.type === "desktop-start").length === 2)
  const second = agent.messages.findLast((message) => message.type === "desktop-start")
  assert.ok(second?.type === "desktop-start")
  agent.tell({ type: "desktop", answers: second.id, state: "running", display: ":0" })
  assert.deepEqual(await again, { env: { DISPLAY: ":0" }, started: false, ms: 0 })
  // The Thread's person turned Desktop off: the one line that says how to turn it on.
  const off = agent.runtime.desktop()
  await agent.until("asked a third time", () => agent.messages.filter((message) => message.type === "desktop-start").length === 3)
  const third = agent.messages.findLast((message) => message.type === "desktop-start")
  assert.ok(third?.type === "desktop-start")
  agent.tell({ type: "desktop", answers: third.id, state: "off" })
  assert.deepEqual(await off, { refused: DESKTOP_OFF })
  const none = agent.runtime.desktop()
  await agent.until("asked a fourth time", () => agent.messages.filter((message) => message.type === "desktop-start").length === 4)
  const fourth = agent.messages.findLast((message) => message.type === "desktop-start")
  assert.ok(fourth?.type === "desktop-start")
  agent.tell({ type: "desktop", answers: fourth.id, state: "unavailable", reason: "this machine's image has no desktop" })
  assert.deepEqual(await none, { refused: "This cloud machine has no desktop: this machine's image has no desktop." })
  agent.runtime.stop()
})

test("a base's folder is prepared when the agent asks, and the host says so either way", async () => {
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-prepare-") })
  agent.tell({ type: "prepare", path: "/home/node/work/repo" })
  await agent.until("prepared", () => agent.messages.some((message) => message.type === "prepared" && message.path === "/home/node/work/repo"))
  const done = agent.messages.find((message) => message.type === "prepared" && message.path === "/home/node/work/repo")
  assert.equal(done?.type === "prepared" && done.ok, true)
  agent.tell({ type: "prepare", path: "/home/node/work/missing" })
  await agent.until("the failure answered", () => agent.messages.some((message) => message.type === "prepared" && message.path === "/home/node/work/missing"))
  const failed = agent.messages.find((message) => message.type === "prepared" && message.path === "/home/node/work/missing")
  assert.equal(failed?.type === "prepared" && failed.ok, false, "a folder that failed is answered, so the base isn't held")
  assert.deepEqual(agent.prepared, ["/home/node/work/repo", "/home/node/work/missing"])
  // The setup the gateway gave (protocol 13): run, and said back with the answer.
  agent.tell({ type: "prepare", path: "/home/node/work/with-setup", setup: { version: 4, recipe: { processes: {} } } })
  await agent.until("the setup answered", () => agent.messages.some((message) => message.type === "prepared" && message.path === "/home/node/work/with-setup"))
  const setup = agent.messages.find((message) => message.type === "prepared" && message.path === "/home/node/work/with-setup")
  assert.equal(setup?.type === "prepared" && setup.setup?.version, 4, "the version the snapshot was built with is said")
  assert.equal(setup?.type === "prepared" && setup.setup?.source, "account")
  assert.equal(agent.workspaces.length, 0, "preparing a folder opens no workspace")
})

test("the recipe's refresh runs as the workspace opens and as the machine wakes, and the state says how it went", async () => {
  let at = Date.now()
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-refresh-"), now: () => at })
  agent.tell({ type: "workspace", path: "/home/node/work/broken" })
  await agent.until("the refresh said", () => agent.state()?.refresh !== undefined)
  assert.deepEqual(agent.refreshed, ["/home/node/work/broken the workspace opened"])
  assert.equal(agent.state()?.refresh?.ok, false)
  assert.equal(agent.state()?.refresh?.failed, "migrate exited with 1", "a failure is said, never retried here")
  // A clock that jumped: the machine woke from a pause, and its checkout is brought current again.
  at += 10 * 60_000
  await agent.until("the refresh after the wake", () => agent.refreshed.length === 2, 10_000)
  assert.equal(agent.refreshed[1], "/home/node/work/broken the machine woke")
})

test("the harness a machine boots for has its start run ahead, said in the host's own log", async () => {
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-prefetch-") })
  agent.tell({ type: "prefetch", harness: "codex" })
  await agent.until("the start run ahead", () => agent.messages.some((message) => message.type === "log" && message.message === "a start was run ahead"))
  const said = agent.messages.find((message) => message.type === "log" && message.message === "a start was run ahead")
  assert.deepEqual(said?.type === "log" && said.fields, { harness: "codex", ms: 12, answered: true, stopped: false, readMiB: 230, readMs: 800 })
  agent.tellRaw(JSON.stringify({ type: "prefetch", harness: "Not A Harness" }))
  agent.tell({ type: "prefetch", harness: "none" })
  await agent.until("the second asked", () => agent.prefetched.length === 2)
  assert.deepEqual(agent.prefetched, ["codex", "none"], "a name no harness could have is refused before it's asked")
})

test("the start run ahead goes on to its signed-in stage once that harness's sign-in is installed, whichever comes first", async () => {
  const signIn = (harness: "claude" | "codex" | "grok") => ({ harness, label: null, expiresAt: null, payload: { key: harness } })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60))
  const first = machineAgent({ dataRoot: testScratch("mako-machine-signed-in-") })
  first.tell({ type: "prefetch", harness: "codex" })
  await first.until("the start run ahead", () => first.prefetched.length === 1)
  await settle()
  assert.deepEqual(first.signedIn, [], "nothing signed in is asked before the sign-in is there")
  first.tell({ type: "sign-ins", secrets: "/run/mako/secrets/host", signIns: [signIn("claude"), signIn("codex")] })
  await first.until("the signed-in stage asked", () => first.signedIn.length === 1)
  assert.deepEqual(first.signedIn, ["codex"])
  await first.until("its line", () => first.messages.some((message) => message.type === "log" && message.message === "a start's sign-in stage was run ahead"))
  first.tell({ type: "sign-ins", secrets: "/run/mako/secrets/host", signIns: [signIn("codex")] })
  await first.until("the stage asked again for the new sign-in", () => first.signedIn.length === 2)

  const second = machineAgent({ dataRoot: testScratch("mako-machine-signed-in-") })
  second.tell({ type: "sign-ins", secrets: "/run/mako/secrets/host", signIns: [signIn("grok"), signIn("claude")] })
  await second.until("installed", () => second.state()?.signIns.length === 2)
  second.tell({ type: "prefetch", harness: "grok" })
  await second.until("the start run ahead", () => second.prefetched.length === 1)
  await settle()
  assert.deepEqual(second.signedIn, [], "a sign-in that failed to install isn't asked with")
  second.tell({ type: "prefetch", harness: "claude" })
  await second.until("the signed-in stage asked", () => second.signedIn.length === 1)
  assert.deepEqual(second.signedIn, ["claude"], "a sign-in installed before the hint is asked with at the hint")
})

test("each harness launch says what used the machine's CPU while it ran, the busiest first", async () => {
  const samples: CpuSample[] = [
    { at: 0, busy: 1_000, byName: new Map([["devin", 50], ["node:host-main.js", 400], ["git", 10]]), threads: new Map([["MainThread", 300], ["V8Worker", 100]]) },
    { at: 1_200, busy: 1_190, byName: new Map([["devin", 111], ["node:host-main.js", 440], ["git", 32], ["sleep", 1]]), threads: new Map([["MainThread", 330], ["V8Worker", 110]]) },
  ]
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-cpu-"), sampleCpu: async () => samples.shift() })
  hostLog("provider-startup", "phase", { provider: "devin", conversation: "0123456789abcdef", attempt: "a1", phase: "launch", state: "started" })
  hostLog("provider-startup", "phase", { provider: "devin", conversation: "0123456789abcdef", attempt: "a1", phase: "launch", state: "done", durationMs: 1200 })
  await agent.until("the launch's CPU", () => agent.messages.some((message) => message.type === "log" && message.message === "cpu while a harness started"))
  const said = agent.messages.find((message) => message.type === "log" && message.message === "cpu while a harness started")
  assert.deepEqual(said?.type === "log" && said.fields, { harness: "devin", conversation: "01234567", cpu: "1.90 s busy in 1.20 s: devin 0.61 s, node:host-main.js 0.40 s, git 0.22 s, sleep 0.01 s, ended or kernel 0.66 s", threads: "MainThread 0.30 s, V8Worker 0.10 s" })
  assert.equal(cpuBetween(samples[0] ?? { at: 0, busy: 0, byName: new Map(), threads: new Map() }, { at: 10, busy: 0, byName: new Map(), threads: new Map() }).busy, 0, "a counter that went back counts nothing")
})

test("the host's own CPU over a window is taken apart by the file that spent it", async () => {
  const profiler = new HostProfiler()
  assert.equal(await profiler.start(), true)
  assert.equal(await profiler.start(), false, "one window at a time")
  const until = performance.now() + 300
  let spun = 0
  while (performance.now() < until) spun += Math.sqrt(spun + 1)
  const files = await profiler.stop()
  assert.ok(spun > 0)
  assert.ok(files?.some((entry) => entry.file.endsWith("test-machine-runtime.ts") && entry.seconds >= 0.15), `the busy file first: ${JSON.stringify(files)}`)
  assert.equal(await profiler.stop(), undefined, "a window stops once")
})

test("a start's lines go to the agent for its timeline: phases as they end, the machine's own, warnings; nothing else", async () => {
  const agent = machineAgent({ dataRoot: testScratch("mako-machine-timeline-") })
  hostLog("provider-startup", "phase", { provider: "codex", phase: "handshake", state: "started" })
  hostLog("provider-startup", "phase", { provider: "codex", phase: "handshake", state: "done", durationMs: 812 })
  hostLog("threads", "catalog placed in Threads", { rows: 0 })
  hostWarn("discovery", "a model was refused", { model: "x".repeat(400) })
  hostLog("machine", "the clock jumped", { gapMs: 1000 })
  const emitted = new Set(["phase", "catalog placed in Threads", "a model was refused", "the clock jumped"])
  const ours = () => agent.messages.filter((message) => message.type === "log" && emitted.has(message.message))
  await agent.until("three lines", () => ours().length >= 3)
  await new Promise((resolve) => setTimeout(resolve, 20))
  const lines = ours().flatMap((message) => message.type === "log" ? [`${message.level} ${message.scope} ${message.message} ${message.fields?.state ?? ""}`.trim()] : [])
  assert.deepEqual(lines, ["info provider-startup phase done", "warn discovery a model was refused", "info machine the clock jumped"])
  const warned = agent.messages.find((message) => message.type === "log" && message.level === "warn")
  assert.equal(warned?.type === "log" && String(warned.fields?.model).length, 301, "a long field is cut for the agent's log")
})

test("a link given while the workspace opens waits for it, so the Thread's first call runs in the workspace", async () => {
  const cloud = await machineGateway()
  const agent = machineAgent({ dataRoot: join(scratch, "workspace-first") })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "workspace", path: "/home/node/work/slow" })
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(cloud.upgrades(), 0, "no connection while the workspace opens")
  await agent.until("connected", () => agent.state()?.link === "connected")
  const states = agent.messages.flatMap((message) => (message.type === "state" ? [message.state] : []))
  const opened = states.findIndex((state) => state.workspace?.status === "opened")
  const linking = states.findIndex((state) => state.link !== "none")
  assert.ok(opened >= 0 && opened < linking, `the workspace opened (state ${opened}) before the link began (state ${linking})`)
})

test("a clock that jumps is told to the agent within a second, and counted in the runtime's state", async () => {
  let offset = 0
  const agent = machineAgent({ dataRoot: join(scratch, "two"), now: () => Date.now() + offset })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  offset += 30_000
  await agent.until("the jump reported", () => agent.messages.some((message) => message.type === "resumed"))
  const resumed = agent.messages.find((message) => message.type === "resumed")
  assert.ok(resumed?.type === "resumed" && resumed.gapMs >= 29_000, JSON.stringify(resumed))
  await agent.until("counted in its state", () => agent.state()?.resumes === 1)
})

test("the machine's recordings and artifacts against their caps are in the state the agent shows", async () => {
  const swept: ArtifactCapState = { at: "2026-10-30T20:00:00.000Z", kinds: [{ kind: "recordings", bytes: 2_000, items: 2, capBytes: 4_000, removed: 3, removedBytes: 9_000 }] }
  let current: ArtifactCapState | undefined
  const agent = machineAgent({ dataRoot: join(scratch, "artifacts"), artifacts: () => current })
  agent.tell({ type: "inspect" })
  await agent.until("a state before any sweep", () => agent.state() !== undefined)
  assert.equal(agent.state()?.artifacts, undefined, "nothing said before the first sweep")
  current = swept
  agent.tell({ type: "inspect" })
  await agent.until("the sweep in its state", () => agent.state()?.artifacts !== undefined)
  assert.deepEqual(agent.state()?.artifacts, swept)
})

test("a host that restarts numbers its Thread's events after what it reserved, so none is taken for a repeat", async () => {
  const cloud = await machineGateway()
  const dataRoot = join(scratch, "three")
  const first = machineAgent({ dataRoot })
  first.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await first.until("enrolled", () => first.state()?.link === "connected")
  const generation = await cloud.gateway.assign("th-1", RUNTIME)
  first.tell({ type: "inspect" })
  await first.until("running the Thread", () => first.state()?.threads[0]?.generation === generation)
  first.runtime.event("event", hostEvent(1))
  await first.until("acknowledged", () => first.state()?.threads[0]?.acked === 1)
  first.runtime.stop()
  cloud.drop()

  // The same machine's host, started again: it claims nothing, and the gateway gives it the Thread under the same generation.
  const second = machineAgent({ dataRoot })
  second.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await second.until("enrolled", () => second.state()?.link === "connected")
  second.tell({ type: "inspect" })
  await second.until("running the Thread again", () => second.state()?.threads[0]?.generation === generation)
  second.runtime.event("event", hostEvent(2))
  await second.until("acknowledged", () => second.state()?.threads[0]?.acked === 1)
  assert.ok((second.state()?.threads[0]?.localSeq ?? 0) > 1_000, `numbered ${second.state()?.threads[0]?.localSeq}, after the reserved block`)
  const events = await hostEvents(cloud.gateway, 2)
  assert.deepEqual(events.map((event) => event.payload.n), [1, 2], "the restarted host's event is recorded, not taken for the first")
})

test("an unknown or malformed message from the agent is ignored, and a credential that's refused isn't retried in a hot loop", async () => {
  const cloud = await machineGateway()
  const agent = machineAgent({ dataRoot: join(scratch, "four") })
  agent.tellRaw(JSON.stringify({ type: "launch-missiles" }))
  agent.tellRaw(JSON.stringify({ type: "link", gatewayUrl: "ftp://nope", runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m", generation: 1 }))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: `mmc_${"w".repeat(43)}`, machine: "m-0123456789abcdef", generation: 1 })
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  // Node's WebSocket asks twice for an upgrade the server refuses, so attempts are counted by the requests' spacing.
  const attempts = cloud.attempts()
  assert.ok(attempts.length >= 2 && attempts.length <= 4, `${attempts.length} attempts in 2.5 s, with backoff: ${attempts.join(", ")} ms`)
  // The backoff's first step is a quarter second, jittered down to a fifth at least; the next a second.
  assert.ok(attempts.every((at, index) => index === 0 || at - attempts[index - 1]! >= 190), `spaced by the backoff: ${attempts.join(", ")} ms`)
  assert.notEqual(agent.state()?.link, "connected")
})

test("a machine made for a lost one restores its Thread's save before its runtime speaks, trying again until it has; a Thread's first machine asks nothing", async () => {
  const replacement = "m-0123456789abcdef.g2"
  const cloud = await machineGateway(replacement)
  let tries = 0
  let release: (() => void) | undefined
  let resumes = 0
  const asked: Array<{ machine: string; generation: number }> = []
  const agent = machineAgent({
    dataRoot: join(scratch, "restore"),
    resumed: () => void resumes++,
    restore: async (link, generation) => {
      asked.push({ machine: link.machine, generation })
      tries += 1
      if (tries === 1) throw new Error("the checkpoint couldn't be read")
      await new Promise<void>((resolve) => (release = resolve))
      return { from: 1, ms: 1_234 }
    },
  })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  const link = { type: "link", gatewayUrl: cloud.url, runtimeId: replacement, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 2 } as const
  agent.tell(link)
  await agent.until("restoring, once tried again", () => tries === 2 && release !== undefined)
  // A pause while it restores: the wake, and the agent's same link again, each let the account's preferences go on
  // past a read the restore's link made and the pause lost, and nothing more.
  agent.tell({ type: "wake" })
  agent.tell(link)
  await agent.until("both said to the preferences while restoring", () => resumes === 2)
  assert.equal(agent.links.length, 1, "the records' link given first, which the restore reads")
  agent.tell({ type: "inspect" })
  await agent.until("restoring said", () => agent.state()?.restore?.state === "restoring" && agent.state()?.restore?.attempts === 2)
  assert.match(agent.state()?.restore?.failed ?? "", /checkpoint couldn't be read/)
  assert.equal(cloud.upgrades(), 0, "silent while it restores: the Thread's first message would find nothing as it was")
  release?.()
  await agent.until("connected once restored", () => agent.state()?.link === "connected")
  assert.deepEqual(agent.state()?.restore && { state: agent.state()?.restore?.state, from: agent.state()?.restore?.from }, { state: "restored", from: 1 })
  assert.deepEqual(asked, [{ machine: "m-0123456789abcdef", generation: 2 }, { machine: "m-0123456789abcdef", generation: 2 }])
  assert.equal(agent.links.length, 1, "given once, not again as it connects")

  // A Thread's first machine has nothing before it to restore: it connects at once, asking nothing.
  const first = await machineGateway()
  let firstAsked = 0
  const fresh = machineAgent({ dataRoot: join(scratch, "restore-first"), restore: async () => ((firstAsked += 1), undefined) })
  await fresh.until("the host's hello", () => fresh.messages.some((message) => message.type === "hello"))
  fresh.tell({ type: "link", gatewayUrl: first.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await fresh.until("connected", () => fresh.state()?.link === "connected")
  assert.equal(firstAsked, 0)
})

test("a machine whose Thread's save fails every try gives up after MACHINE_RESTORE_TRIES, tells the Thread's object once with the error, and never connects", async () => {
  const replacement = "m-0123456789abcdef.g7"
  const cloud = await machineGateway(replacement)
  let tries = 0
  const told: Array<{ link: MachineGatewayLink; failure: MachineRestoreFailure }> = []
  let reachable = false
  const agent = machineAgent({
    dataRoot: join(scratch, "restore-bounded"),
    restoreBackoffMs: [5],
    restore: async () => {
      tries += 1
      throw Object.assign(new Error("reading the saved Fin: The saved Fin does not match the Thread and start being restored."), { step: "fin" })
    },
    // The first tell finds the cloud unreachable: told again, once it answers.
    restoreFailed: async (link, failure) => {
      told.push({ link, failure })
      if (!reachable) {
        reachable = true
        throw new Error("fetch failed")
      }
      return true
    },
  })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: replacement, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 7 })
  await agent.until("told the Thread's object", () => told.length === 2)
  agent.tell({ type: "inspect" })
  await agent.until("said it gave up", () => agent.state()?.restore?.state === "failed" && agent.state()?.restore?.told === true)
  assert.equal(tries, MACHINE_RESTORE_TRIES, "tried a bounded number of times, never again")
  assert.deepEqual(told.map(({ failure }) => failure), [1, 2].map(() => ({ generation: 7, tries: MACHINE_RESTORE_TRIES, error: "reading the saved Fin: The saved Fin does not match the Thread and start being restored.", step: "fin" })))
  assert.equal(told[1]?.link.machine, "m-0123456789abcdef")
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(tries, MACHINE_RESTORE_TRIES, "no try after it gave up")
  assert.equal(told.length, 2, "told once it was heard, never again")
  assert.equal(cloud.upgrades(), 0, "never spoke for a Thread whose save it couldn't restore")
  assert.notEqual(agent.state()?.link, "connected")
})

test("a machine whose gateway doesn't take a failed restore tells it once and stays silent", async () => {
  const replacement = "m-0123456789abcdef.g3"
  const cloud = await machineGateway(replacement)
  let told = 0
  const agent = machineAgent({
    dataRoot: join(scratch, "restore-old-gateway"),
    restoreBackoffMs: [5],
    restore: async () => {
      throw new Error("the records couldn't be pulled")
    },
    restoreFailed: async () => ((told += 1), false),
  })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: replacement, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 3 })
  await agent.until("told", () => told === 1)
  agent.tell({ type: "inspect" })
  await agent.until("said it gave up", () => agent.state()?.restore?.state === "failed")
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(told, 1)
  assert.equal(agent.state()?.restore?.told, undefined, "not heard")
  assert.equal(cloud.upgrades(), 0)
})

test("a machine says it's idle only once its turn's save has landed, so idle means saved", async () => {
  const cloud = await machineGateway()
  let work: LifecycleWork[] = [{ id: "t", token: "t", title: "a turn", provider: "claude", cwd: "/w", status: "running", stoppable: true }]
  const busy: boolean[] = []
  let land: (() => void) | undefined
  const settles: string[] = []
  const agent = machineAgent({
    dataRoot: join(scratch, "idle-saved"),
    work: () => work,
    saves: {
      working: (now) => void busy.push(now),
      settle: (why) => {
        settles.push(why)
        return new Promise<void>((resolve) => (land = resolve))
      },
    },
  })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello"))
  agent.tell({ type: "link", gatewayUrl: cloud.url, runtimeId: RUNTIME, credential: CREDENTIAL, machine: "m-0123456789abcdef", generation: 1 })
  await agent.until("enrolled", () => agent.state()?.link === "connected")
  await cloud.gateway.assign("th-1", RUNTIME)
  await agent.until("busy said", () => cloud.gateway.activity("th-1")?.busy === true)
  assert.ok(busy.includes(true), "the tracker hears it works")
  work = []
  await agent.until("the turn's save asked for", () => settles.length === 1)
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  assert.equal(cloud.gateway.activity("th-1")?.busy, true, "still busy while the save is on its way")
  land?.()
  await agent.until("idle once saved", () => cloud.gateway.activity("th-1")?.busy === false)
  assert.deepEqual(settles, ["a turn ended"], "one save per turn's end")
})

test("linked while files are placed, the checkout waits alongside turns while reads and readiness go on", async (t) => {
  const agent = machineAgent({ dataRoot: await mkdtemp(join(scratch, "placing-")) })
  await agent.until("the host's hello", () => agent.messages.some((message) => message.type === "hello" && message.protocol >= 12))
  const reads = new Set(["mako:live-snapshot"])
  const checkout = ["mako:move-stage", "mako:move-arrive"]
  const prompt = ["c-1", "r-1", "hi", []]
  assert.equal(agent.runtime.held("mako:live-prompt", prompt, reads), undefined)
  for (const channel of checkout) assert.equal(agent.runtime.held(channel, [{}], reads), undefined)

  const placing = async (active: boolean) => {
    const before = agent.messages.length
    agent.tell(active ? { type: "borrow-placing" } : { type: "borrow-placed" })
    // The agent's channel is ordered. Wait for the next answer so the placement message has been read.
    agent.tell({ type: "inspect" })
    await agent.until("placement message read", () => agent.messages.slice(before).some((message) => message.type === "state"))
  }
  await placing(true)
  for (const [channel, args] of [["mako:move-ready", [{ folder: "/w" }]], ["mako:move-depart", [{}]], ["mako:live-snapshot", ["c-1"]], ["mako:live-start", ["claude", "/w", { conversationId: "c-1", resume: "n-1" }]]] as const)
    assert.equal(agent.runtime.held(channel, [...args], reads), undefined, `${channel} goes on`)

  const released: string[] = []
  const waiting = [...checkout.map((channel) => [channel, [{}]] as const), ["mako:live-prompt", prompt] as const, ["mako:live-start", ["claude", "/w", { conversationId: "c-2", initialRequest: { id: "r-2", text: "go" } }]] as const]
  for (const [channel, args] of waiting) {
    const held = agent.runtime.held(channel, [...args], reads)
    assert.ok(held, `${channel} must wait for placement`)
    void held.then(() => released.push(channel))
  }
  await placing(true)
  assert.deepEqual(released, [], "a repeated announcement cannot release waiting calls")
  await placing(false)
  await agent.until("all calls released", () => released.length === waiting.length)
  assert.deepEqual(released.sort(), waiting.map(([channel]) => channel).sort())
  for (const channel of checkout) assert.equal(agent.runtime.held(channel, [{}], reads), undefined)

  await placing(true)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const late = checkout.map((channel) => {
    const held = agent.runtime.held(channel, [{}], reads)
    assert.ok(held)
    return assert.rejects(held, /still placing/)
  })
  t.mock.timers.tick(BORROW_HOLD_MS)
  await Promise.all(late)
})
