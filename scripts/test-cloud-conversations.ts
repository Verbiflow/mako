import "./lib/scratch-git.mjs"
import { DoneRetirement } from "@mako/host/workspaces/done-retirement"
import { attentionKey } from "@mako/protocol/attention"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { EventEmitter, once } from "node:events"
import { existsSync, readFileSync } from "node:fs"
import { link, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createServer, connect, type AddressInfo, type Socket } from "node:net"
import { dirname, join } from "node:path"
import { after, mock, test, type TestContext } from "node:test"
import { WebSocketServer } from "ws"
import {
  PING,
  PONG,
  LinkClosedError,
  RouteMovedError,
  PROTOCOL_VERSION,
  Payload,
  RuntimeThreads,
  problem,
  sessionStream,
  streamNoticeText,
  clientSessionOverSockets,
  decodeClientFrame,
  encodeGatewayClientFrame,
  type ClientSession,
  type EventFrame,
  type Operation,
  type Reply,
  type SshClient,
  type ClientSessionOverSockets,
  type Subscription,
} from "@mako/protocol"
import { DIRECT_LIVE_FORM, DIRECT_SEQ_BASE, directRoutedSession, type DirectRoute, type DirectRoutedSession } from "@mako/protocol/direct-routes"
import { createFakeGateway, type FakeGatewayOptions } from "@mako/protocol/fake-gateway"
import { Git } from "@mako/git"
import { hostCallSchema, type HostChannel } from "@mako/host/contracts/host-call-inputs"
import type { FolderSource, PlaceCheckout } from "@mako/host/contracts/place-checkout"
import { changedFloor, CloudConversations, folderRepository, type CloudConversationsOptions, type CloudCopies } from "@mako/host/conversations/cloud-conversations"
import { readMessage, writeMessage } from "@mako/sessions/context-wire"
import { stageBytes } from "@mako/host/workspaces/staging"
import { localStageRead, openStaged } from "@mako/host/base/staged-attachments"
import { LiveAssets } from "@mako/host/conversations/live-assets"
import { DesktopPeerReading } from "@mako/host/conversations/desktop-peer-reading"
import { KEPT_BYTES, KeptAnswers } from "@mako/host/conversations/kept-answers"
import { bindAttachments } from "@mako/host/conversations/prompt-chips"
import { CopyHistory, copySnapshot } from "@mako/host/contracts/copy-history"
import { DIRECT_TAIL_MS, askDirectRoutes } from "@mako/host/contracts/direct-routes"
import { HostCallInputs } from "@mako/host/contracts/host-call-inputs"
import { AdmissionRefusedError, CloudRecoveryError, HostCallTimeoutError, OwnerUnavailableError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { CLOUD_REPEAT_MS, sendWithRepeats } from "@mako/host/contracts/gateway-host-calls"
import { SyncRecorder, type ListRead } from "@mako/host/contracts/sync-readings"
import { SyncAreas } from "@mako/host/base/sync-areas"
import { followThreadList } from "@mako/host/base/thread-list-area"
import { CloudAccountError, SignedOut } from "@mako/host/usage/cloud-failure"
import { verifyFilePreview } from "@mako/host/workspaces/file-previews"
import type { WaitingMessage } from "@mako/protocol/waiting"
import { cloudRuntimeOf, namedUuid } from "@mako/host/conversations/cloud-moves"
import { DeviceIdSchema, MoveIdSchema, type RuntimeId } from "@mako/host/contracts/thread-execution"
import { SessionIdSchema, ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadArchives } from "@mako/host/threads/archives"
import { ThreadLifecycle } from "@mako/host/threads/lifecycle"
import { declareThreadLifecycleMethods } from "@mako/host/threads/lifecycle-methods"
import { tidyDecisions } from "@mako/host/threads/tidy"
import type { CloudPrepareLaunch, CloudRepository } from "@mako/host/contracts/cloud-threads"
import { folderUnmade, githubRepositoryUrl, startFailure } from "@mako/host/contracts/cloud-threads"
import { decodeRuntimeEvent, decodeRuntimeValue, encodeRuntimeEvent, encodeRuntimeValue, runtimeEventLine, type EncodedValue, type RuntimeEvent } from "@mako/host/contracts/runtime-value"
import { takeResent, type ResentArgument } from "@mako/host/contracts/live-resend"
import { HeldWrites } from "@mako/host/conversations/held-writes"
import type { JsonValue } from "@mako/host/contracts/json"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { ThreadAppView } from "@mako/host/contracts/thread-app"
import { finLocation } from "@mako/host/conversations/fin-location"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import { type LiveHistorySnapshot, LiveHistoryChunkSchema, LiveHistoryReadSchema, readHistoryParts } from "@mako/host/contracts/live-history"
import { listedSummary } from "@mako/host/contracts/listed-conversations"
import { finsAsChildren, THREAD_WATCHED_LEASE_MS } from "@mako/host/contracts/children"
import { declareConversationMethods } from "@mako/host/conversations/index"
import type { LiveBatch, LiveSummary, LiveSnapshot, LiveStartOptions } from "@mako/host/contracts/live-conversations"
import { TURN_CHANGES_VERSION } from "@mako/host/contracts/turn-changes"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { HostMethods } from "@mako/host/transport/methods"
import { decodeRuntimeArgs, runtimeArgs } from "@mako/host/contracts/runtime"
import { withHostClient } from "@mako/host/base/host-client"
import { hostOperationHandler, serveHostThroughGateway } from "@mako/host/transport/gateway"
import type { AccountListNotice, CloudAccount } from "@mako/host/usage/cloud-account-methods"
import type { WaitingClaim } from "@mako/host/usage/cloud-account"
import type { AccountListHeard } from "@mako/protocol/account-sessions"
import type { ListedSession, ListedState, SessionListings } from "@mako/protocol/thread-listing"
import { z } from "zod"
import { ranOut } from "./lib/ran-out.ts"
import { testScratch } from "./lib/test-scratch.mjs"
import { machineNoticeText, type ThreadMachineNotice } from "@mako/protocol/saves"
import { FIX_CHECKS } from "@mako/host/workspaces/automation-defaults"
import { PullChecks } from "@mako/host/workspaces/pull-checks"
import { personNow } from "../src/state/screen-origin"

const AppAnswer = z.custom<ThreadAppView>()

/** A move's calls and its way back's, which these conversations never make (`test-cloud-moves.ts` covers them). */
const unused = () => Promise.reject(new Error("no move in this test"))
/** A URL as a cloud machine's host signs one, with a secret this process doesn't have. */
const MACHINE_SIGNED = `mako-file://asset/${Buffer.from(JSON.stringify(["/tmp/mako-control-artifacts/shot.png", Date.now() + 60_000, 1, 2, 4, 5, 0])).toString("base64url")}/${"a".repeat(64)}/shot.png`
const movesUnused: Pick<CloudAccount, "sendCheckpoint" | "handOverMove" | "refuseMove" | "moveAnswer" | "threadRecords" | "deviceRecords" | "deviceOriginals" | "readCheckpoint" | "beginReturn" | "releaseReturn" | "cancelReturn" | "giveBackReturn" | "finishReturn" | "archiveReturn" | "returnState"> = {
  sendCheckpoint: unused,
  handOverMove: unused,
  refuseMove: unused,
  moveAnswer: unused,
  threadRecords: unused,
  deviceRecords: unused,
  deviceOriginals: unused,
  readCheckpoint: unused,
  beginReturn: unused,
  releaseReturn: unused,
  cancelReturn: unused,
  giveBackReturn: unused,
  finishReturn: unused,
  archiveReturn: unused,
  returnState: unused,
}

const CLONE = "/home/node/work/octocat/Hello-World"
const REPOSITORY: CloudRepository = { url: "https://github.com/octocat/Hello-World" }
const scratch = testScratch("mako-conversations-")
after(() => rm(scratch, { recursive: true, force: true }))

/** How this Mac reaches the cloud: in memory, or over real sockets that can go silent as a sleeping Mac's do. */
type Reach = { sockets?: { heartbeatMs: number; silentMs?: number; wakeProbeMs?: number } }

/** One Thread the cloud was asked to make. */
interface Ask {
  threadId: string
  prepare: boolean
  harness?: string
  desktop?: true
}

/**
 * Where the stand-in machine's store files the next forks: in the Session the device named, as a current host does;
 * or, as a host on an older image did, ignoring it, in `into` or a Session of its own.
 */
type ForkFiling = { into: string | undefined; older: boolean }

/** What a stand-in machine's host answers a look at its folder's app. */
interface MachineApp {
  view: ThreadAppView
}

/** The machine agent's words when it couldn't clone the Thread's repository: its boot fails with them, as a machine's host does. */
interface MachineFolder {
  unmade?: string
}

/** A cloud machine's host behind the fake gateway: what it was asked, and its Thread's event outbox. */
/** A stream nobody watches goes at once here unless a test says otherwise, as the runtime's watch set is checked as it changes. */
async function cloudMachine(reach: Reach = {}, gatewayOptions: FakeGatewayOptions = { lingerMs: 0 }) {
  const gateway = createFakeGateway(gatewayOptions)
  const runtimeId = "m-0123456789abcdef.g1"
  const threads = new RuntimeThreads()
  const calls: Array<{ channel: string; args: unknown[] }> = []
  const uploads = new LiveAssets(join(scratch, randomUUID(), "assets"))
  /** By fork: the Session the machine's store put it in. */
  const forkSessions = new Map<string, string>()
  /** Set to make the machine's store file the next forks into this Session, as one was seen to (its parent's). */
  const filing: ForkFiling = { into: undefined, older: false }
  const app: MachineApp = { view: { kind: "ready", project: "Hello-World", phase: "running", address: { host: "t.thread.localhost", port: 20000 }, processes: [], checks: [] } }
  const folder: MachineFolder = {}
  const host: Parameters<typeof serveHostThroughGateway>[1] = {
    runtimeId,
    build: "test",
    threads,
    invoke: async (channel, args, client) => {
      calls.push({ channel, args })
      if (channel === "mako:prompt-upload" && client) {
        const [input] = new HostCallInputs().of(channel).parse(args)
        return withHostClient(client, async () => JSON.stringify(await uploads.upload(input)))
      }
      if (channel === "mako:boot") {
        if (folder.unmade) throw new Error(folderUnmade(folder.unmade))
        return JSON.stringify({ activeTabId: "tab-1", tabs: [{ id: "tab-1", session: { meta: { cwd: CLONE } } }] })
      }
      if (channel === "mako:thread-app") return JSON.stringify(app.view)
      // A screenshot its agent took, as the machine's host reads it: signed with the machine's own secret.
      if (channel === "mako:read-live-file" || channel === "mako:read-file")
        return JSON.stringify({ path: String(args[1] ?? args[0]), size: 4, binary: true, truncated: false, media: "image", mimeType: "image/png", previewUrl: MACHINE_SIGNED, thumbnailUrl: `${MACHINE_SIGNED}?rendition=thumbnail` })
      if (channel === "mako:live-start") {
        const [harness, cwd, options] = z.tuple([z.string(), z.string(), z.object({ conversationId: z.string(), session: z.string().optional() }).loose()]).parse(args)
        return JSON.stringify({ session: { id: options.conversationId, harness, cwd, status: "running", connection: "connected", modes: [], currentMode: null, configOptions: [] }, revision: 1, createdAt: 1, blocks: [], base: null, permissions: [], requests: [], ...options.session && { sessionId: options.session } })
      }
      // The machine's store takes a `+` tab's Session under the device's ID, and puts a fork in one of its own.
      if (channel === "mako:thread-create-session") return JSON.stringify({ thread: args[1], session: args[2] })
      if (channel === "mako:live-fork") {
        const input = z.object({ id: z.string(), provider: z.string(), session: z.string().optional() }).loose().parse(args[1])
        const session = (!filing.older && input.session) || (filing.into ?? randomUUID())
        forkSessions.set(input.id, session)
        return JSON.stringify({ session: { id: input.id, harness: input.provider, cwd: CLONE, status: "ready" }, revision: 1, createdAt: 1, requests: [], sessionId: session })
      }
      return JSON.stringify({ channel })
    },
  }
  const served = await serveHostThroughGateway(await gateway.connectRuntime(), host)
  after(() => served.close())
  /** The machine woken from its pause: its host serves the Thread again. */
  const wake = async () => {
    const again = await serveHostThroughGateway(await gateway.connectRuntime(), host)
    after(() => again.close())
    return again
  }
  const deviceId = randomUUID()
  const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId })
  const network = reach.sockets ? await sleepyNetwork(gateway, deviceId) : undefined
  const created: string[] = []
  /** Each ask to make a Thread, made ahead or not; and whether one made ahead answers that its machine is ready. */
  const asked: Ask[] = []
  const machineState = { ready: true }
  /** Repositories asked for project bases. */
  const bases: CloudRepository[] = []
  const account: CloudAccount = {
    token: async () => "token",
    gateway: () => new URL("http://gateway.invalid"),
    id: async () => "account",
    deviceId: async () => deviceId,
    session: () =>
      network && reach.sockets
        ? clientSessionOverSockets(() => new WebSocket(network.url), reach.sockets)
        : sessionOf(client),
    createThread: async (threadId, repository, options) => {
      assert.deepEqual(repository, REPOSITORY)
      const ask: Ask = { threadId, prepare: options?.prepare === true }
      if (options?.harness) ask.harness = options.harness
      if (options?.desktop) ask.desktop = options.desktop
      asked.push(ask)
      if (!created.includes(threadId)) {
        created.push(threadId)
        await gateway.assign(threadId, runtimeId)
      }
      return { ready: options?.prepare ? machineState.ready : false }
    },
    askBases: async (repositories) => void bases.push(...repositories),
    ...movesUnused,
    wake: () => {},
    stop: () => {},
  }
  /** One of the machine host's live batches, on its Thread's stream as the machine sends it. */
  const batch = (threadId: string, conversation: string, revision: number, status: string, more: Pick<LiveBatch, "requests" | "requestChanges" | "trace"> = {}) => {
    // SAFETY: a batch as the machine's live driver sends it, filled only as far as the router and summary read it.
    const event = encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision, updates: [], sessionChanges: { status }, ...more } } as never)
    return threads.emit(threadId, Payload.encoded(runtimeEventLine("event", event).slice(0, -1)))
  }
  /** The Thread's object's word on its machine, written into its stream as the gateway writes it (`machineNoticeText`). */
  const notice = (threadId: string, state: ThreadMachineNotice["state"]) => threads.emit(threadId, Payload.encoded(machineNoticeText({ at: Date.now(), state })))
  /** Any other line of the machine host's on its Thread's stream. */
  const line = (threadId: string, text: string) => threads.emit(threadId, Payload.encoded(text))
  return { account, calls, uploads, created, asked, machineState, bases, batch, notice, line, network, served, wake, app, forkSessions, filing, gateway, folder }
}

/**
 * The fake gateway's client sessions served over WebSockets, as the cloud serves them, behind a TCP proxy. `sleep`
 * stops every open connection's bytes both ways without closing it: a Mac woken on a network the sleep didn't keep
 * holds sockets that look open and never hear another byte. Connections opened after it pass.
 */
async function sleepyNetwork(gateway: ReturnType<typeof createFakeGateway>, deviceId: string) {
  const status = { hold: false, asked: 0, received: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" })
  await once(wss, "listening")
  wss.on("connection", (ws) => {
    const session = gateway.connectClient({ kind: "client", client: "desktop", deviceId })
    const subscriptions = new Map<string, Subscription>()
    ws.on("message", async (data) => {
      const text = String(data)
      // Answered by the edge, as the cloud's is.
      if (text === PING) return ws.send(PONG)
      const frame = decodeClientFrame(text)
      const client = await session
      if (frame.type === "call") {
        if (frame.operation.op === "host.git-status" && status.hold) {
          status.asked++
          status.received.resolve()
          await status.release.promise
        }
        ws.send(encodeGatewayClientFrame({ type: "reply", reply: await client.call(frame.operation) }))
      }
      else if (frame.type === "subscribe") {
        const subscription = client.subscribe({ stream: frame.stream, after: frame.after })
        subscriptions.set(frame.stream, subscription)
        void (async () => {
          for (;;) {
            const event = await subscription.next().catch(() => undefined)
            if (!event) return
            if (ws.readyState === ws.OPEN) ws.send(encodeGatewayClientFrame({ type: "event", event }))
          }
        })()
      } else if (frame.type === "unsubscribe") subscriptions.get(frame.stream)?.close()
    })
    ws.on("close", () => {
      for (const subscription of subscriptions.values()) subscription.close()
    })
  })
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  const upstreamPort = (wss.address() as AddressInfo).port
  const pairs = new Set<{ near: Socket; far: Socket; asleep: boolean }>()
  const proxy = createServer((near) => {
    const pair = { near, far: connect(upstreamPort, "127.0.0.1"), asleep: false }
    pairs.add(pair)
    near.on("data", (chunk) => pair.asleep || pair.far.write(chunk))
    pair.far.on("data", (chunk) => pair.asleep || near.write(chunk))
    const end = () => {
      pairs.delete(pair)
      near.destroy()
      pair.far.destroy()
    }
    for (const socket of [near, pair.far]) {
      socket.on("close", end)
      socket.on("error", end)
    }
  })
  proxy.listen(0, "127.0.0.1")
  await once(proxy, "listening")
  after(() => {
    for (const pair of pairs) {
      pair.near.destroy()
      pair.far.destroy()
    }
    proxy.close()
    wss.close()
  })
  // SAFETY: as above.
  const url = `ws://127.0.0.1:${(proxy.address() as AddressInfo).port}/`
  return {
    url,
    status,
    sleep: () => {
      for (const pair of pairs) pair.asleep = true
    },
    /** Every open connection reset, as a network change drops them: connections opened after it pass. */
    cut: () => {
      for (const pair of pairs) {
        pair.near.resetAndDestroy()
        pair.far.destroy()
      }
    },
    open: () => [...pairs].filter((pair) => !pair.asleep).length,
  }
}

/** The fake gateway's client session as the account's session is: opened at once, used as it opens. */
function sessionOf(client: ClientSession & SshClient): ClientSessionOverSockets {
  return {
    call: (operation) => client.call(operation),
    subscribe: (request): Subscription => client.subscribe(request),
    watch: (request) => client.watch(request),
    ssh: (request) => client.ssh(request),
    close: () => {},
    wake: () => {},
    probe: () => {},
  }
}

/** The router, the conversations' events it relays, and apart from them, what it tells windows of each start. */
function conversations(account: CloudAccount, file: string, copies?: CloudCopies, asleepMs?: number, readings?: SyncRecorder, more: Partial<CloudConversationsOptions> = {}) {
  const events: RuntimeEvent[] = []
  /** The archived cloud Threads each time the host was told of them, by their IDs. */
  const archived: string[][] = []
  const starts: RuntimeEvent[] = []
  /** Each conversation a window on its folder was told changed, in order. */
  const changed: string[] = []
  /** Each turn end heard, as `<conversation> <Thread>`. */
  const ended: string[] = []
  const options: CloudConversationsOptions = { heardAwake: () => {}, account: () => account, file, emit: (event) => (event.type === "cloud-start-step" ? starts : events).push(event), repositoryOf: async () => REPOSITORY, changed: (id) => changed.push(id), turnEnded: (conversation, thread) => ended.push(`${conversation} ${thread}`) }
  if (copies) options.copies = copies
  if (asleepMs) options.asleepMs = asleepMs
  if (readings) options.readings = readings
  options.archivedChanged = (_account, threads) => archived.push([...threads.keys()])
  const router = new CloudConversations({ ...options, ...more })
  after(() => router.dispose())
  return { router, events, starts, changed, archived, ended }
}

/** A hang guard: a link the probe or a wake replaced is back well before the 25 s heartbeat would have found it dead. */
const BEFORE_HEARTBEAT_MS = 20_000
/** The most a connection's round trip on loopback adds to a probe's answer time, on a loaded runner. */
const LOOPBACK_MS = 100

/** A call to the cloud as the account tells of it ending (`onCloudRequest`). */
type CloudCall = Parameters<Parameters<NonNullable<CloudAccount["onCloudRequest"]>>[0]>[0]

async function until(what: string, check: () => boolean | Promise<boolean>, ms = 3_000) {
  // Its own clock: a test may stand Date.now still.
  const deadline = performance.now() + ms
  while (!(await check())) {
    if (performance.now() > deadline) assert.fail(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test("another device's conversation keeps where it runs through its live batches: a window that lists after one still names the machine or the Mac and its kind, never the cloud", async () => {
  const machine = await cloudMachine()
  const box = "9e2f4a6c-1b3d-4f5a-8c7e-0d1f2a3b4c5d"
  const studio = "4d2b8c1e-7a3f-4e5d-9b6c-0a1f2e3d4c5b"
  const onBox = randomUUID()
  const onStudio = randomUUID()
  const watched: string[][] = []
  const app = { kind: "ready", phase: "running", processes: [], checks: [] } as const
  const runtimes = new Map<string, Awaited<ReturnType<typeof serveHostThroughGateway>>>()
  for (const device of [box, studio]) {
    const runtime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
      runtimeId: `d-${device}`, build: "test",
      invoke: async (channel, args) => JSON.stringify(channel === "mako:live-turn-media"
        ? { device, args }
        : channel === "mako:thread-app"
        ? { ...app, project: device, address: { host: "app.thread.localhost", port: 20000 } }
        : { channel }),
      watch: (conversations) => watched.push([...conversations]),
    })
    after(() => runtime.close())
    runtimes.set(device, runtime)
  }
  const row = (conversation: string, deviceId: string, title: string): ListedSession => ({ session: randomUUIDFor(conversation), thread: randomUUID(), conversation, harness: "codex", title, state: "working", folder: CLONE, createdAt: "2026-11-06T18:00:00.000Z", activityAt: "2026-11-06T18:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId }, listedAt: "2026-11-06T18:00:00.000Z" })
  const folder = "/Users/someone/.mako/worktrees/suite-1234/retry"
  const rail = { project: { folder: "/Users/someone/suite" }, worktree: { branch: "fix/retry" } }
  const mac = { ...row(onStudio, studio, "Bisect the upload timeout"), folder, ...rail }
  machine.account.sessionListings = async () => ({ sessions: [row(onBox, box, "Rebuild the search index"), mac], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: box, name: "build-box", kind: "runtime" }, { id: studio, name: "Studio", kind: "desktop" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = () => () => {}
  const file = join(scratch, "placed", "conversations.json")
  const { router } = conversations(machine.account, file)
  await router.start()
  // What a window lists when it opens: the router's summaries, as the host hands them to it at boot.
  const placed = (conversation: string) => {
    const summary = router.summaries().find((each) => each.session.id === conversation)
    return summary && { where: summary.elsewhere, kind: summary.elsewhereKind, revision: summary.revision }
  }
  await until("both conversations listed", () => placed(onBox) !== undefined && placed(onStudio) !== undefined)
  assert.deepEqual(placed(onBox), { where: "build-box", kind: "runtime", revision: 0 })
  assert.deepEqual(placed(onStudio), { where: "Studio", kind: "desktop", revision: 0 })

  // A window watches each, and each device sends a batch of its turn, through the gateway and the router.
  for (const [conversation, device] of [[onBox, box], [onStudio, studio]] as const) {
    const folder = await router.folder(conversation)
    assert.ok(folder)
    const reply = await folder.call("mako:thread-app", [CLONE])
    assert.ok(reply !== "here")
    // The device's own address (app.thread.localhost:20000) is a loopback there; here it's this computer's stand-in.
    const answered = AppAnswer.parse(decodeRuntimeValue(reply.value))
    assert.ok(answered.kind === "ready", "the device's app is ready")
    const { address, ...rest } = answered
    assert.deepEqual(rest, { ...app, project: device }, "the device's app as it answered")
    assert.ok(address && address.host.endsWith(".device.localhost") && address.port !== 20000, `the device's address is replaced by one served here: ${JSON.stringify(address)}`)
    assert.equal(folder.where, placed(conversation)?.where)
    assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
    await until("its device told it's watched", () => watched.some((conversations) => conversations.includes(conversation)))
    // SAFETY: a batch as the device's live driver sends it, filled only as far as the router and summary read it.
    runtimes.get(device)!.live(conversation, Payload.encoded(runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision: 2, updates: [], sessionChanges: { status: "running" } } } as never)).slice(0, -1)), { n: 1 })
    await until("its batch read", () => placed(conversation)?.revision === 2)
  }
  // Enrich the answer on the device that owns it, even with another conversation in front.
  const spellings = ["tracker.ts", "src/notes.md:9", `${folder}/shot.png`]
  const checks = [onStudio, [{ path: spellings[2], callId: "show", evidence: "shown" }]]
  const media = await router.route("mako:live-turn-media", new HostCallInputs().of("mako:live-turn-media").parse(checks))
  assert.ok(media.handled)
  assert.deepEqual(decodeRuntimeValue(media.value), { device: studio, args: checks })
  const references = await router.route("mako:resolve-file-references", [{ liveId: onStudio, asOf: 123 }, spellings])
  assert.ok(references.handled)
  assert.equal(decodeRuntimeValue(references.value), null, "rendering a peer transcript never searches the owner's journal")
  assert.equal((await router.route("mako:resolve-file-references", [{ threadPath: folder }, spellings])).handled, false)
  assert.equal((await router.route("mako:choose-file-reference", [{ liveId: onStudio }, "tracker.ts", folder])).handled, false)
  // Another window opens after the batches: its first list still says the machine and the Mac, with their kinds.
  assert.deepEqual(placed(onBox), { where: "build-box", kind: "runtime", revision: 2 }, "a machine's conversation stays the machine's after its batch")
  assert.deepEqual(placed(onStudio), { where: "Studio", kind: "desktop", revision: 2 }, "and a Mac's the Mac's")
  const listed = (host: CloudConversations) => host.summaries().find((each) => each.session.id === onStudio)
  const expected = { ...rail, source: { account: "account", device: studio, generation: mac.generation, thread: mac.thread, session: mac.session, conversation: onStudio } }
  assert.deepEqual([listed(router)?.session.cwd, listed(router)?.rail], [folder, expected], "another window still sees both the checkout and its project")
  await router.dispose()
  const restarted = conversations(machine.account, file).router
  await restarted.start()
  await until("the single Session listed again", () => listed(restarted) !== undefined)
  assert.deepEqual([listed(restarted)?.session.cwd, listed(restarted)?.rail], [folder, expected], "a fresh host reads the same project from the account")
})

/** A device's host reading a start, and what a start on it answers and was sent, as `#startOn`'s test reads them. */
const DeviceStartSchema = z.tuple([z.string(), z.string(), z.object({ conversationId: z.string() }).loose()])
const StartedThereSchema = z.object({ session: z.object({ id: z.string(), cwd: z.string() }).loose(), elsewhere: z.string(), elsewhereKind: z.string() }).loose()
const SentStartSchema = z.tuple([z.string(), z.string(), z.record(z.string(), z.unknown())])

test("remote prompts carry staged bytes to either owner and leave local paths on the sender", async () => {
  const machine = await cloudMachine()
  const staged = join(scratch, "sender", "attachments")
  const assets = new LiveAssets(join(scratch, "receiver", "assets"))
  const device = randomUUID()
  const id = randomUUID()
  const cloud = randomUUID()
  const inputs = new HostCallInputs()
  let fault: Error | undefined
  const parts: number[] = []
  let onStored: (() => Promise<void>) | undefined
  let calls = 0
  const runtime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${device}`, build: "test",
    invoke: async (channel, args, client) => {
      assert.ok(!JSON.stringify(args).includes(staged))
      if (channel === "mako:prompt-upload" && client) {
        const [input] = inputs.of(channel).parse(args)
        const result = await withHostClient(client, () => assets.upload(input))
        if (input.kind === "part") {
          parts.push(input.offset)
          await onStored?.()
        }
        return JSON.stringify(result)
      }
      if (channel === "mako:place-checkout") return JSON.stringify({ folder: CLONE })
      if (channel === "mako:live-start") return JSON.stringify({ session: { id, harness: "codex", cwd: CLONE, status: "ready" }, revision: 1, createdAt: 1, requests: [] })
      assert.equal(channel, "mako:live-prompt")
      calls++
      if (fault) throw fault
      const [, key, text, files] = inputs.of("mako:live-prompt").parse(args)
      assert.ok(files && files.every(file => file.path === undefined))
      assert.ok(client && client.startsWith("gateway:"))
      return withHostClient(client, async () => {
        await assets.hold(key, files)
        const request = { text, attachments: assets.retainPrompt(files, key) }
        if (files.length > 1) {
          await checkReceived(request.attachments)
          return JSON.stringify({ id: key })
        }
        bindAttachments(request)
        const path = request.attachments[0]!.path!
        assert.equal(readMessage(request.text).items[0]?.attrs.path, path)
        assert.equal(readMessage(request.text).items[0]?.body, `Saved at ${path}`)
        assert.equal((await readFile(path)).toString("base64"), data)
        return JSON.stringify({ id: key })
      })
    },
  })
  after(() => runtime.close())
  machine.account.sessionListings = async () => ({ sessions: [], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: device, name: "Studio", kind: "desktop" }], current: (await machine.account.deviceId())! })
  const { router } = conversations(machine.account, join(scratch, "remote-prompt.json"), undefined, undefined, undefined,
    { staged, folderSource: async () => ({ kind: "repository", remote: REPOSITORY.url }) })
  const data = Buffer.from("small synthetic image").toString("base64")
  const name = "Pasted image 08:34 AM.png"
  const fresh = await stageBytes(staged, name, data)
  assert.ok(!fresh.name.includes(":"))
  const path = join(staged, `abc-123-${name}`)
  await writeFile(path, data, "base64")
  const file = { path, size: fresh.size, name, mimeType: "image/png" }
  const text = writeMessage({ body: "Inspect", items: [{ n: 1, kind: "file", attrs: { path, name }, body: `Saved at ${path}` }] })
  const initialRequest = { id: randomUUID(), text, attachments: [file] }
  await router.route("mako:live-start", ["codex", CLONE, { conversationId: cloud, cloud: { repository: REPOSITORY }, initialRequest }])
  await router.route("mako:live-start", ["codex", CLONE, { conversationId: id, device }])
  await router.route("mako:live-continue", [cloud, "binding", randomUUID(), text, [file]])
  await router.route("mako:live-action", [cloud, { kind: "steer", id: randomUUID(), requestId: initialRequest.id, text, attachments: [file] }])
  for (const call of machine.calls.filter(call => call.channel.startsWith("mako:live-"))) {
    assert.ok(!JSON.stringify(call.args).includes(staged))
    assert.ok(JSON.stringify(call.args).includes(data), call.channel)
  }
  assert.equal(initialRequest.attachments[0]!.path, path, "the caller keeps the durable reference")
  assert.equal(localStageRead(staged, "mako:read-live-file", [id, path]), path)
  assert.equal(localStageRead(staged, "mako:read-file", [path]), path)
  const held = await openStaged(staged, path)
  try { assert.equal(await held.readFile("base64"), data) } finally { await held.close() }
  const send = (source = file) => router.route("mako:live-prompt", [id, randomUUID(), source === file ? text : "Inspect", [source]])
  await send()
  await withHostClient("gateway:desktop:another", async () => {
    assert.equal(localStageRead(staged, "mako:read-file", [path]), undefined)
    await assert.rejects(send(), AdmissionRefusedError)
  })
  const outside = join(scratch, "abc-123-private")
  await writeFile(outside, data, "base64")
  const linked = join(staged, "abc-123-link")
  const hard = join(staged, "abc-123-hard")
  await symlink(outside, linked)
  await link(outside, hard)
  for (const bad of [outside, linked, hard, join(staged, "abc-123-missing"), join(staged, "abc-123-any:stream")])
    await assert.rejects(send({ ...file, path: bad }), AdmissionRefusedError)
  await assert.rejects(send({ ...file, size: 1 }), AdmissionRefusedError)
  await assert.rejects(router.route("mako:live-prompt", [id, randomUUID(), "界".repeat(240_000), [file]]), /too large/)
  assert.equal(calls, 1, "no rejected source reached the owner")
  fault = new AdmissionRefusedError("Refused")
  await assert.rejects(send(), AdmissionRefusedError)
  fault = new Error("Refused")
  await assert.rejects(send(), error => error instanceof RuntimeDisconnectedError && error.unconfirmed)
  assert.equal(calls, 3, "an unknown outcome isn't retried")
  fault = undefined
  const pair = []
  for (const value of [7, 8]) {
    const stagedFile = await stageBytes(staged, "chunk.png", Buffer.alloc(360_000, value).toString("base64"))
    pair.push({ ...stagedFile, mimeType: "image/png" })
  }
  async function checkReceived(files: readonly { path?: string; data?: string }[]) {
    assert.equal(files.length, 2)
    for (const [index, received] of files.entries()) {
      assert.ok(received.path && !received.data)
      assert.deepEqual(await readFile(received.path), Buffer.alloc(360_000, 7 + index))
    }
  }
  for (const conversation of [id, cloud]) {
    const result = await router.route("mako:prepare-prompt-files", [conversation, pair, randomUUID()])
    assert.ok(result.handled)
    const prepared = decodeRuntimeValue(result.value)
    assert.ok(JSON.stringify(prepared).includes(staged), "local chip paths stay local until the final call")
    await router.route("mako:live-prompt", [conversation, randomUUID(), "Both", prepared])
  }
  assert.equal(calls, 4)
  const attempt = randomUUID()
  const same = await Promise.all([1, 2].map(async () => ({
    ...await stageBytes(staged, "same.bin", Buffer.alloc(800_000, 31).toString("base64")),
    mimeType: "application/octet-stream",
  })))
  parts.length = 0
  // Abort after the first range lands. The other request resumes it even when the first reply was lost.
  const stored = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  onStored = async () => {
    stored.resolve()
    await release.promise
  }
  const first = router.route("mako:prepare-prompt-files", [id, [same[0]], attempt])
  await Promise.race([stored.promise, first.then(() => assert.fail("Expected a staged part"))])
  onStored = undefined
  const unrelated = await router.route("mako:prepare-prompt-files", [id, pair, randomUUID()])
  assert.ok(unrelated.handled, "a held acknowledgement cannot block unrelated files")
  const other = router.route("mako:prepare-prompt-files", [id, [same[1]], randomUUID()])
  const stopped = assert.rejects(first, AdmissionRefusedError)
  await router.route("mako:cancel-prompt-files", [attempt])
  release.resolve()
  await stopped
  assert.ok((await other).handled)
  assert.equal(parts.length, 3)
  assert.equal(new Set(parts).size, 3, "no verified offset went over the gateway twice")
  assert.equal(calls, 4, "transferring bytes did not admit a message")
  const call = machine.calls.findLast(item => item.channel === "mako:live-prompt")
  const [, key, , uploaded] = inputs.of("mako:live-prompt").parse(call?.args)
  assert.ok(uploaded && uploaded.every(file => file.upload))
  await withHostClient(`gateway:desktop:${await machine.account.deviceId()}`, async () => {
    await machine.uploads.hold(key, uploaded)
    await checkReceived(machine.uploads.retainPrompt(uploaded, key))
  })
})

test("a new Thread started here on another device starts in that device's checkout of the folder's remote, and is followed as that device's from its first batch", async () => {
  const machine = await cloudMachine()
  const box = "7c1e3a5b-2d4f-4a6b-8c0d-1e2f3a4b5c6d"
  const calls: Array<{ channel: string; args: unknown[] }> = []
  const watched: string[][] = []
  const listeners = new Set<(heard: AccountListHeard | "account-changed") => void>()
  let onWorkspace: (() => Promise<void>) | undefined
  let duringStart: ((snapshot: LiveSnapshot) => Promise<void>) | undefined
  type OwnerStart = (harness: string, cwd: string, options: LiveStartOptions) => Promise<LiveSnapshot>
  let startOnOwner: OwnerStart
  const table = { handle(channel: string, handler: OwnerStart) {
    if (channel === "mako:live-start") startOnOwner = handler
  } }
  let snapshot: LiveSnapshot | undefined
  const live = {
    startFolder: (_harness: string, folder: string) => folder,
    snapshot: (id: string) => snapshot?.session.id === id ? snapshot : null,
    start: async (harness: string, cwd: string, options: LiveStartOptions) => {
      snapshot = {
        session: { id: options.conversationId, harness, cwd, status: "running", connection: "connected", modes: [], currentMode: null, configOptions: [] },
        threadId: randomUUID(), sessionId: randomUUID(), epoch: "owner", revision: 1, createdAt: 1,
        requests: [], permissions: [], base: null, blocks: [],
      }
    },
  }
  const worktrees = {
    prepare: async () => ({ cwd: "/home/ana/worktrees/second", branch: "retry" }),
    unlessSkipped: (_id: string, made: Promise<unknown>) => made,
    attach: async () => {},
  }
  // SAFETY: this fixture calls only the owner's fresh live-start handler, using a disposable worktree and driver.
  declareConversationMethods(table as never, {
    conversations: { live, native: {}, runs: {}, history: {}, continuation: {} }, profiles: { resolveLaunch: async () => undefined },
    threads: { catalog: {} }, workspaces: { worktrees }, movers: {}, lifecycle: {}, telemetry: { threadCreated() {} }, files: {}, emit() {},
  } as never)
  let checkoutAnswer: PlaceCheckout = { folder: "/home/ana/projects/app" }
  let rejectCheckout: Error | undefined
  const runtime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${box}`,
    build: "test",
    invoke: async (channel, args) => {
      calls.push({ channel, args })
      if (channel === "mako:peer-workspace") {
        await onWorkspace?.()
        const { cwd, root } = hostCallSchema(channel).parse(args)[0]
        return JSON.stringify({ cwd, root: root ?? cwd + "/api", repositories: [{ root: cwd + "/api" }, { root: cwd + "/web" }] })
      }
      if (channel === "mako:place-checkout") {
        if (rejectCheckout) throw rejectCheckout
        return JSON.stringify(checkoutAnswer)
      }
      if (channel === "mako:live-start") {
        const [harness, cwd, options] = DeviceStartSchema.parse(args)
        if (cwd === listed.project?.folder) {
          const answer = await withHostClient("gateway:desktop:viewer", () => startOnOwner(harness, cwd, {
            conversationId: options.conversationId, worktree: options.worktree === true,
          }))
          await duringStart?.(answer)
          return JSON.stringify(answer)
        }
        return JSON.stringify({ session: { id: options.conversationId, harness, cwd, status: "running" }, revision: 1, createdAt: 1, requests: [] })
      }
      return JSON.stringify({ channel })
    },
    watch: (conversations) => watched.push([...conversations]),
  })
  after(() => runtime.close())
  const listed: ListedSession = {
    thread: randomUUID(), conversation: randomUUID(), session: randomUUID(), harness: "codex", state: "idle",
    createdAt: "2026-12-01T00:00:00Z", activityAt: "2026-12-01T00:00:00Z", listedAt: "2026-12-01T00:00:00Z",
    generation: 2, runsOn: { kind: "device", deviceId: box }, folder: "/home/ana/worktrees/first",
    project: { folder: "/home/ana/notes" }, worktree: { branch: "first" },
  }
  machine.account.cloudBlocked = async () => "no-cloud"
  machine.account.sessionListings = async () => ({ sessions: [listed], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: box, name: "build-box", kind: "runtime" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = listener => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  // What each folder here holds: a repository, a project folder of three (one of them, in `/Users/ana/half`, with no
  // remote), and a repository with none.
  const sources = new Map<string, FolderSource>([
    ["/Users/ana/app", { kind: "repository", remote: "git@github.com:ana/app.git" }],
    ["/Users/ana/notes", { kind: "none", why: "no-remote" }],
    ["/Users/ana/mono", { kind: "project", name: "mono", members: [{ path: "api", remote: "https://github.com/ana/api.git" }, { path: "web", remote: "git@github.com:ana/web.git" }, { path: "libs/ui", remote: "https://github.com/ana/ui.git" }] }],
    ["/Users/ana/half", { kind: "project", name: "half", members: [{ path: "api", remote: "https://github.com/ana/api.git" }, { path: "scratch" }] }],
  ])
  const { router, events } = conversations(machine.account, join(scratch, "started-on", "conversations.json"), undefined, undefined, undefined, {
    folderSource: async (folder) => sources.get(folder) ?? { kind: "none", why: "not-git" },
    projectIdentity: async (folder) => folder === "/Users/ana/mono" ? "github.com/ana/api/.." : undefined,
  })
  await router.start()
  // Cold viewer on Free. No earlier launch, local project or active workspace is required.
  await until("the project is published", () => router.summaries().some(each => each.session.id === listed.conversation && !!each.rail?.source))
  const source = router.summaries().find(each => each.session.id === listed.conversation)?.rail?.source
  assert.ok(source)
  const workspace = await router.folder(listed.conversation)
  assert.ok(workspace)
  const workspaceId = randomUUID()
  const lines: HostLogLine[] = []
  const detach = followHostLog(line => { if (line.fields?.correlationId === workspaceId) lines.push(line) })
  await withHostClient("app", () => workspace.call("mako:files-folders", [[""]]), false, workspaceId)
  detach()
  assert.deepEqual(lines.map(line => line.fields?.stage), ["sign", "send", "receive", "handle", "reply"])
  assert.equal(lines[0]?.fields?.outcome, "unsigned")
  for (const privateValue of [box, listed.thread, listed.session, listed.folder!]) assert.ok(!JSON.stringify(lines).includes(privateValue))
  assert.equal(calls[0]?.channel, "mako:peer-workspace", "a peer read never targets its gateway client's default folder")
  assert.deepEqual(calls[0]?.args[0], { source, folder: listed.project!.folder, cwd: listed.folder, channel: "mako:files-folders", args: [[""]] })
  calls.length = 0
  await assert.rejects(workspace.call("mako:git-stage", [["work"]]))
  onWorkspace = async () => { throw new Error("This host has no such call: host.peer-workspace") }
  await assert.rejects(workspace.call("mako:git-status", []), /Update Mako/)
  assert.deepEqual(calls.splice(0).map(call => call.channel), ["mako:peer-workspace"], "older peers never fall through")
  onWorkspace = undefined
  await workspace.call("mako:git-status", [])
  await workspace.call("mako:git-diff", ["file"])
  assert.deepEqual(calls.at(-1)?.args[0], { source, folder: listed.project!.folder, cwd: listed.folder, root: listed.folder + "/api", channel: "mako:git-diff", args: ["file"] })
  const pause = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  onWorkspace = () => { arrived.resolve(); return pause.promise }
  const stale = workspace.call("mako:git-status", [])
  await arrived.promise
  onWorkspace = undefined
  await workspace.call("mako:git-select-repository", [listed.folder, listed.folder + "/web"])
  pause.resolve()
  await assert.rejects(stale, /workspace changed/)
  await workspace.call("mako:git-diff", ["file"])
  assert.deepEqual(calls.at(-1)?.args[0], { source, folder: listed.project!.folder, cwd: listed.folder, root: listed.folder + "/web", channel: "mako:git-diff", args: ["file"] })
  calls.length = 0

  const start = (conversationId: string, folder = "/Users/ana/app") =>
    router.route("mako:live-start", ["codex", folder, { conversationId, device: box, worktree: true, title: "Fix the flaky upload", threadPath: "/Users/ana/.mako/threads/x", worktreeStart: { kind: "newest" }, initialRequest: { id: randomUUID(), text: "Fix the flaky upload", attachments: [] } }])
  const id = randomUUID()
  const startId = randomUUID()
  const startedOps: string[] = []
  const stop = followHostLog(line => {
    if (line.fields?.correlationId === startId && line.fields.stage === "handle") startedOps.push(String(line.fields.op))
  })
  const answer = await withHostClient("app", () => start(id), false, startId)
  stop()
  assert.deepEqual(startedOps, ["host.place-checkout", "host.live-start"])
  assert.ok(answer.handled)
  const started = StartedThereSchema.parse(decodeRuntimeValue(answer.value!))
  assert.deepEqual([started.session.id, started.session.cwd, started.elsewhere, started.elsewhereKind], [id, "/home/ana/projects/app", "build-box", "runtime"], "its folder there, named as the machine's")
  assert.deepEqual(calls.map((call) => call.channel), ["mako:place-checkout", "mako:live-start"], "the checkout first, then the start")
  assert.deepEqual(calls[0]!.args, [{ remote: "git@github.com:ana/app.git" }], "the folder's own remote, which the device clones")
  const sent = SentStartSchema.parse(calls[1]!.args)
  assert.equal(sent[1], "/home/ana/projects/app")
  assert.equal(sent[2].worktree, true, "in a worktree of its checkout, as asked")
  for (const key of ["device", "threadPath", "worktreeStart", "cloud"]) assert.equal(key in sent[2], false, `${key} is this Mac's, never sent there`)
  // Followed as that device's: watched there, its batches relayed here, and a list that doesn't name it yet keeps it.
  await until("its device told it's watched", () => watched.some((each) => each.includes(id)))
  // SAFETY: a batch as the device's live driver sends it, filled only as far as the router reads it.
  runtime.live(id, Payload.encoded(runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id, revision: 2, updates: [], sessionChanges: { status: "ready" } } } as never)).slice(0, -1)), { n: 1 })
  await until("its batch relayed", () => events.some((event) => event.type === "live-batch" && event.conversation === id))
  router.wake()
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(router.summaries().find((each) => each.session.id === id)?.elsewhere, "build-box", "a list read before its row reaches it leaves it")
  assert.equal(events.filter((event) => event.type === "live-unlisted").length, 0, "nothing unlisted")

  // A clone the device couldn't make starts nothing there, and says why in its words.
  calls.length = 0
  checkoutAnswer = { refused: "git clone failed (Permission denied). Clone it on this device, or give this device access to the remote." }
  await assert.rejects(start(randomUUID()), /git clone failed \(Permission denied\)/)
  assert.deepEqual(calls.map((call) => call.channel), ["mako:place-checkout"])
  // A folder with no remote can't start elsewhere: said before the device is asked anything, never as the device away.
  calls.length = 0
  await assert.rejects(start(randomUUID(), "/Users/ana/notes"), /^Error: build-box doesn't have this project yet, and its repository has no remote build-box can clone\.$/)
  await assert.rejects(start(randomUUID(), "/Users/ana/loose"), /^Error: build-box doesn't have this folder, and it isn't a Git repository build-box can clone\.$/)
  assert.equal(calls.length, 0)

  // A project folder of several repositories, which is no repository itself: the device is asked for its own folder of
  // the project by the identity the account records, else every repository cloned into a folder named for it.
  calls.length = 0
  checkoutAnswer = { folder: "/home/ana/monorepo" }
  const routed = await start(randomUUID(), "/Users/ana/mono")
  assert.ok(routed.handled)
  const whole = StartedThereSchema.parse(decodeRuntimeValue(routed.value))
  assert.equal(whole.session.cwd, "/home/ana/monorepo", "its own folder of the project there")
  assert.deepEqual(calls.map((call) => call.channel), ["mako:place-checkout", "mako:live-start"])
  assert.deepEqual(calls[0]!.args, [{ project: { name: "mono", identity: "github.com/ana/api/..", members: [
    { path: "api", remote: "https://github.com/ana/api.git" }, { path: "web", remote: "git@github.com:ana/web.git" }, { path: "libs/ui", remote: "https://github.com/ana/ui.git" },
  ] } }], "each repository at its folder, with the project's identity")
  // One repository with no remote: nothing there is asked, and the line names it.
  calls.length = 0
  await assert.rejects(start(randomUUID(), "/Users/ana/half"), /^Error: build-box doesn't have this project yet, and scratch has no remote build-box can clone\.$/)
  assert.equal(calls.length, 0)
  // A device on a build before this refuses the project's input itself: it needs Mako's update, never "offline".
  calls.length = 0
  rejectCheckout = new Error("Invalid input: expected string, received undefined")
  await assert.rejects(start(randomUUID(), "/Users/ana/mono"), /^Error: build-box needs Mako's update before it can set up a project of several repositories\./)
  rejectCheckout = undefined
  checkoutAnswer = { folder: "/home/ana/projects/app" }
  calls.length = 0

  // A remote-only project starts directly on its owner, with no local folder, clone or compute plan.
  const there = (folder: string, changes: Partial<typeof source> = {}) => router.route("mako:live-start", [
    "codex", folder, { conversationId: randomUUID(), device: box, listedProject: { ...source, ...changes } },
  ])
  const root = listed.project!.folder
  await assert.rejects(there(listed.folder!), /project or its device changed/)
  for (const changed of [{ generation: 1 }, { session: randomUUID() }, { thread: randomUUID() }, { device: randomUUID() }, { account: "previous" }])
    await assert.rejects(there(root, changed), /project or its device changed/)
  assert.equal(calls.length, 0)
  const direct = await there(root)
  assert.ok(direct.handled)
  assert.equal(StartedThereSchema.parse(decodeRuntimeValue(direct.value)).session.cwd, root, "a listed project already names the folder on its owner")
  assert.deepEqual(calls.map(call => call.channel), ["mako:live-start"])
  assert.equal(calls[0]!.args[1], root)
  assert.equal("listedProject" in SentStartSchema.parse(calls[0]!.args)[2], false)
  const startWorktree = async () => {
    const conversationId = randomUUID()
    const started = await router.route("mako:live-start", ["codex", root, { conversationId, device: box, worktree: true, listedProject: source }])
    assert.ok(started.handled)
    const shown = router.summaries().find(row => row.session.id === conversationId)!
    assert.equal(shown.session.cwd, "/home/ana/worktrees/second")
    const reply = StartedThereSchema.parse(decodeRuntimeValue(started.value))
    assert.deepEqual(reply.rail, shown.rail)
    assert.equal(reply.threadTitle, shown.threadTitle)
    return shown
  }
  const fresh = await startWorktree()
  assert.deepEqual(fresh.rail, { project: { folder: root }, worktree: { branch: "retry" } }, "the owner names the worktree project before the first listing")
  duringStart = async reply => {
    const row = { ...listed, conversation: reply.session.id, thread: reply.threadId!, session: reply.sessionId!, folder: reply.session.cwd,
      threadTitle: "Check the upload", project: { folder: "/home/ana/renamed" }, worktree: { branch: "updated" } }
    for (const listener of listeners) listener({ seq: 2, event: { type: "sessions-listed", sessions: [row] } })
    await until("the account listing before the start answer", () => router.summaries().some(item => item.session.id === row.conversation && !!item.rail?.source))
    const batch = { id: row.conversation, epoch: reply.epoch, revision: reply.revision + 1, updates: [], sessionChanges: { status: "ready" as const } }
    runtime.live(row.conversation, Payload.encoded(runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch })).slice(0, -1)), { n: 1 })
    await until("a newer batch before the start answer", () => router.summaries().some(item => item.session.id === row.conversation && item.revision === batch.revision))
  }
  const corrected = await startWorktree()
  assert.equal(corrected.threadTitle, "Check the upload")
  assert.equal(corrected.session.status, "ready", "the older start answer cannot rewind the stream")
  assert.equal(corrected.rail?.project?.folder, "/home/ana/renamed")
  assert.equal(corrected.rail?.source?.conversation, corrected.session.id)
  assert.deepEqual(calls.map(call => call.channel), Array(3).fill("mako:live-start"))

  // The same folders on another desktop cannot lend their Files or Changes to this Session.
  const other = { ...listed, session: randomUUID(), thread: randomUUID(), runsOn: { kind: "device" as const, deviceId: randomUUID() } }
  for (const listener of listeners) listener({ seq: 3, event: { type: "sessions-listed", sessions: [other] } })
  await assert.rejects(workspace.call("mako:git-status", []), AdmissionRefusedError)
  const view = router.summaries().find(item => item.sessionId === listed.session)
  assert.ok(view && view.session.id !== listed.conversation)
  const resolved = await router.folder(view.session.id)
  assert.ok(resolved)
  calls.length = 0
  await resolved.call("mako:files-folders", [[""]])
  await resolved.call("mako:git-status", [])
  assert.deepEqual(calls.map(item => hostCallSchema("mako:peer-workspace").parse(item.args)[0].source), [source, source])
  for (const listener of listeners) listener({ seq: 4, event: { type: "sessions-unlisted", sessions: [listed.session] } })
  await assert.rejects(resolved.call("mako:git-status", []), AdmissionRefusedError)
  assert.equal(calls.length, 2)
})

for (const matches of [true, false])
  test(`gateway activity prompts one passive check while the viewer stays linked, owner answer matches: ${matches}`, async (t) => {
    const { account, gateway } = await cloudMachine({}, {})
    const deviceId = randomUUID()
    const row = (): ListedSession => ({
      thread: randomUUID(), conversation: randomUUID(), session: randomUUID(), harness: "codex", state: "idle",
      createdAt: "2026-12-01T00:00:00Z", activityAt: "2026-12-01T00:00:00Z", listedAt: "2026-12-01T00:00:00Z",
      runsOn: { kind: "device", deviceId }, generation: 1,
    })
    const first = row(), other = row()
    account.cloudBlocked = async () => "no-cloud"
    account.sessionListings = async () => ({ sessions: [first, other], seq: 1 })
    account.onThreadListings = () => () => {}
    const open = account.session
    const calls: Operation[] = []
    let skip = false
    let delayed: Promise<void> | undefined
    account.session = () => {
      const client = open()
      return {
        ...client,
        call: (operation, signal) => {
          calls.push(operation)
          return client.call(operation, signal)
        },
        subscribe: (request) => {
          const stream = client.subscribe(request)
          return { ...stream, next: async (ms) => {
            const frame = await stream.next(ms)
            if (delayed) await delayed
            if (!skip) return frame
            skip = false
            return stream.next(ms)
          } }
        },
      }
    }
    const proof = Promise.withResolvers<void>()
    const history = new LiveHistoryReader()
    const serve = async () => serveHostThroughGateway(await gateway.connectRuntime(), {
      runtimeId: `d-${deviceId}`, build: "test",
      invoke: async (channel, args) => {
        if (channel === "mako:live-state") {
          await proof.promise
          return encodeRuntimeValue({ id: matches ? args[0] : other.conversation })
        }
        const listed = args[0] === first.conversation ? first : other
        const live: LiveSnapshot = { ...listedSummary(listed, "Studio", undefined), epoch: "owner", revision: 1, base: null, blocks: [], requests: [], permissions: [] }
        return encodeRuntimeValue(await history.read(listed.conversation, LiveHistoryReadSchema.parse(args[1]), async () => live))
      },
    })
    let owner = await serve()
    after(() => owner.close())
    const { router, events } = conversations(account, join(scratch, randomUUID(), "gateway.json"))
    await router.start()
    await until("both listed", () => router.summaries().length === 2)
    const read = (id = first.conversation) => readHistoryParts<LiveSnapshot | null>({ kind: "snapshot" }, async (part) => {
      const answer = await router.route("mako:live-read", [id, part])
      assert.ok(answer.handled)
      return LiveHistoryChunkSchema.parse(decodeRuntimeValue(answer.value))
    })
    const drain = () => new Promise<void>((resolve) => setImmediate(resolve))
    let n = 0
    const send = (revision: number, id = first.conversation, emittedAt?: number) => {
      const event = encodeRuntimeEvent({ type: "live-batch", batch: { id, epoch: "owner", revision, updates: [], emittedAt } })
      owner.live(id, Payload.encoded(runtimeEventLine("event", event).slice(0, -1)), { n: ++n })
    }
    assert.equal((await read())?.epoch, "owner")
    assert.equal((await read(other.conversation))?.epoch, "owner")
    events.length = 0
    calls.length = 0
    send(2)
    await drain()
    assert.equal(events.filter((event) => event.type === "live-batch").length, 1)
    assert.equal(calls.length, 0, "healthy streams need no checks")

    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
    const buffer = Promise.withResolvers<void>()
    delayed = buffer.promise
    send(3)
    await drain()
    t.mock.timers.tick(1)
    owner.close()
    await drain()
    assert.equal(await read(), null)
    assert.deepEqual(calls.map((call) => call.op), ["host.live-read"])
    calls.length = 0
    const refused = Date.now()
    t.mock.timers.tick(4_000)
    owner = await serve()
    delayed = undefined
    buffer.resolve()
    send(2, other.conversation)
    send(3)
    send(4, first.conversation, refused - 1)
    await drain()
    // Drop one update so the next one forces a subscription from the last number heard.
    skip = true
    send(5)
    send(6)
    await drain()
    assert.equal(events.filter((event) => event.type === "live-batch").length, 6, "the repeated revision isn't relayed again")
    assert.equal(calls.length, 0, "buffered frame, another reader, repeated revision, old sample and replay are not new activity")
    const relists = () => events.filter((event) => event.type === "live-listed").length
    for (let revision = 7; revision < 47; revision++) send(revision)
    await drain()
    assert.deepEqual(calls.map((call) => [call.op, call.passive]), [["host.live-state", true]])
    assert.equal(relists(), 0, "traffic alone cannot restore live reads")
    assert.equal(await read(), null)
    proof.resolve()
    await drain()
    send(47)
    await drain()
    assert.equal(calls.length, 1, "a burst cannot keep asking even after a mismatched answer")
    assert.equal(relists(), matches ? 1 : 0)
    assert.equal((await read())?.epoch, matches ? "owner" : undefined)
    if (!matches) {
      t.mock.timers.tick(11_000)
      await drain()
      assert.deepEqual(calls.map((call) => call.op), ["host.live-state", "host.live-state"], "the periodic fallback remains")
    }
  })

test("another device's conversation followed here picks up where it was: a dropped link resumes from what the gateway kept, each batch once, and windows read it again only past that; a stall while it works is found in seconds", async () => {
  // A gateway whose streams linger, as the cloud's do, reached over sockets this test can cut or stall.
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const studio = "4d2b8c1e-7a3f-4e5d-9b6c-0a1f2e3d4c5b"
  const conversation = randomUUID()
  const watched: string[][] = []
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), { runtimeId: `d-${studio}`, build: "test", invoke: async (channel) => JSON.stringify({ channel }), watch: (conversations) => watched.push([...conversations]) })
  after(() => studioRuntime.close())
  const row: ListedSession = { session: randomUUIDFor(conversation), thread: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40", conversation, harness: "claude", title: "Retry the webhooks", state: "working", folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z" }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = () => () => {}
  const readings = new SyncRecorder()
  const { router, events } = conversations(machine.account, join(scratch, "resumed", "conversations.json"), undefined, undefined, readings)
  await router.start()
  await until("the Studio's conversation listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  // Its place picker here moves it by asking the Studio, whose own moves take it wherever it goes, here included.
  const check = await router.route("mako:thread-move-check", [conversation, { device: randomUUID(), name: "build-box" }])
  assert.ok(check.handled, "a move of the Studio's Thread is asked of the Studio")
  assert.deepEqual(decodeRuntimeValue(check.value), { channel: "mako:thread-move-check" })
  assert.equal((await router.route("mako:thread-move", [randomUUID(), randomUUID()])).handled, false, "one of this device's own moves here")
  await until("the Studio told it's watched", () => watched.at(-1)?.includes(conversation) === true)
  let n = 0
  // SAFETY: a batch as the Studio's live driver sends it, filled only as far as the router and summary read it.
  const send = (revision: number) => studioRuntime.live(conversation, Payload.encoded(runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision, updates: [], sessionChanges: { status: "running" } } } as never)).slice(0, -1)), { n: ++n })
  const revisions = () => events.filter((event) => event.conversation === conversation)
    .map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "live-batch" }>>(event.payload).batch.revision)
  const rereads = () => events.filter((event) => event.type === "live-stream-gap" &&
    decodeRuntimeEvent<Extract<HostEvent, { type: "live-stream-gap" }>>(event.payload).id === conversation).length
  for (const revision of [2, 3, 4]) send(revision)
  await until("its batches relayed", () => revisions().length === 3)

  // The link drops; two batches go by meanwhile. Followed again at once, from what the gateway kept: each once, none read again.
  // Current at once, by what it waited for rather than the runner's clock: a wait of a second or more is a backoff.
  const { waits: cutWaits } = await ranOut(async () => {
    machine.network!.cut()
    send(5)
    send(6)
    await until("what went by while the link was down", () => revisions().includes(6), 10_000)
  })
  assert.ok(cutWaits.every((ms) => ms < 1_000), `current at once, after no backoff: ${cutWaits.join(", ")}`)
  assert.deepEqual(revisions(), [2, 3, 4, 5, 6], "every batch, once, in order")
  assert.equal(rereads(), 0, "no window reads it again")

  // Down while more went by than the gateway keeps: windows read it again, once.
  machine.network!.cut()
  for (let revision = 7; revision < 7 + 600; revision++) send(revision)
  await until("windows told to read it again", () => rereads() === 1, 2_000)
  assert.deepEqual(revisions(), [2, 3, 4, 5, 6], "a stream gap cannot invent an owner revision")
  // Stalled while it works: nothing moves on the link and nothing closes it. Silent for a few seconds, its connection
  // is asked whether it's alive, and replaced: the next batch arrives on the new one.
  const { waits: stallWaits } = await ranOut(async () => {
    send(700)
    await until("live again after", () => revisions().includes(700))
    machine.network!.sleep()
    send(701)
    await until("the stalled link replaced, and the batch from during the stall heard", () => revisions().includes(701), BEFORE_HEARTBEAT_MS)
  })
  // Found by the probe, not by the heartbeat. These are the design's numbers, written out: read from the product, a longer
  // wait there would lengthen what's allowed here. The probe's runs past its connection's round trip, here on loopback.
  assert.ok(stallWaits.includes(3_000) && stallWaits.some((ms) => ms >= 1_500 && ms < 1_500 + LOOPBACK_MS), `the stream's 3 s of silence, then the probe's 1.5 s past the round trip, ran out: ${stallWaits.filter((ms) => ms >= 1_000).join(", ")} ms`)
  assert.equal(rereads(), 1, "picked up from what the gateway kept")
  // Diagnostics' readings of it: what went by, what was read again, and why it was followed again each time.
  const reading = readings.readings().follows.find((follow) => follow.stream.endsWith(conversation))
  assert.ok(reading)
  assert.equal(reading.rereads, 1)
  assert.ok(reading.probes >= 1, "a probe while it was silent")
  assert.deepEqual([...new Set(reading.reconnects.map((reconnect) => reconnect.why))].sort(), ["closed", "silent"], "a dropped link and a silent one, told apart")
})

test("a batch a route sends again, as a follower resumed on the other route hears what it heard meanwhile, reaches its windows once", async () => {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const studio = "8c4e1a7b-2d9f-4b3e-a5c6-7d8e9f0a1b2c"
  const conversation = randomUUID()
  const watched: string[][] = []
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), { runtimeId: `d-${studio}`, build: "test", invoke: async (channel) => JSON.stringify({ channel }), watch: (conversations) => watched.push([...conversations]) })
  after(() => studioRuntime.close())
  const row: ListedSession = { session: randomUUIDFor(conversation), thread: "9d3f2b84-3e6a-4c1d-b7e8-5f4a3b2c1d0e", conversation, harness: "claude", title: "Trim the logs", state: "working", folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z" }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = () => () => {}
  const { router, events, ended } = conversations(machine.account, join(scratch, "relayed-once", "conversations.json"))
  await router.start()
  await until("the Studio's conversation listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  await until("the Studio told it's watched", () => watched.at(-1)?.includes(conversation) === true)
  let n = 0
  // SAFETY: a batch as the Studio's live driver sends it, filled only as far as the router and summary read it.
  const send = (revision: number, status: string) => studioRuntime.live(conversation, Payload.encoded(runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision, epoch: "e-1", updates: [], sessionChanges: { status } } } as never)).slice(0, -1)), { n: ++n })
  const revisions = () => events.filter((event) => event.conversation === conversation)
    .map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "live-batch" }>>(event.payload).batch.revision)
  send(2, "running")
  send(3, "idle")
  await until("its batches relayed", () => revisions().length === 2)
  assert.equal(ended.length, 1, "its turn ended")
  // The same two again, as a route resumed from its place there sends them, then the next.
  send(2, "running")
  send(3, "idle")
  send(4, "running")
  await until("the next relayed", () => revisions().includes(4))
  assert.deepEqual(revisions(), [2, 3, 4], "each once: its windows hold them already")
  assert.equal(ended.length, 1, "and its turn's end is said once")
  assert.equal(router.summaries().find((summary) => summary.session.id === conversation)?.session.status, "running", "where it stands is the newest batch's")
})

for (const [said, answer] of [
  ["resumes from what the device's direct route sent since, read again by no window", "tail"],
  ["reads it again once where the device's direct route kept nothing so far back", "gone"],
  ["reads it again once where the device is a build from before the call", "older"],
  ["reads it again once where the device doesn't answer in time", "silent"],
  ["relays nothing of the answer where the conversation went while it was asked", "forgotten"],
  ["reads nothing again where the conversation went while it was asked and the device kept nothing", "forgotten-gone"],
] as const) test(`a follower that drops from a device's direct route to the gateway, which numbers the stream its own way, ${said}`, async () => {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const studio = "3b7e1d9a-6c2f-4a8e-9d1b-5f0e4c3a2b18"
  const conversation = randomUUID()
  const stream = sessionStream(`d-${studio}`, conversation)
  // SAFETY: a batch as the Studio's live driver sends it, filled only as far as the router and summary read it.
  const line = (revision: number) => runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision, epoch: "e-1", updates: [], sessionChanges: { status: "running" } } } as never)).slice(0, -1)
  // What the agent did on the Studio's screen, which has no revision: only when it was says which came first.
  const acted = (updatedAt: number) => runtimeEventLine("event", encodeRuntimeEvent({ type: "control-activity", activity: { conversationId: conversation, kind: "browser", operation: "click", target: "Save", status: "running", updatedAt } })).slice(0, -1)
  // The Studio's direct route numbers the stream from its own base: a follower that heard up to `place` there.
  const opened = DIRECT_SEQ_BASE + 1_000
  const place = opened + 1
  const asked: unknown[][] = []
  const watched: string[][] = []
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${studio}`, build: "test", watch: (conversations) => watched.push([...conversations]),
    invoke: async (channel, args) => {
      if (channel !== "mako:direct-tail") return JSON.stringify({ channel })
      asked.push(args)
      if (answer === "older") throw new Error("Unknown Mako host method")
      if (answer === "silent") return new Promise<string>(() => {})
      if (answer === "forgotten" || answer === "forgotten-gone") {
        // Unlisted while the Studio answers: no longer followed here, so nothing of the answer goes to a window.
        for (const listener of listeners) listener({ seq: 2, event: { type: "sessions-unlisted", sessions: [row.session] } })
        await until("the conversation gone", () => !router.summaries().some((summary) => summary.session.id === conversation))
      }
      return JSON.stringify(answer === "gone" || answer === "forgotten-gone" ? null : { head: place + 4, lines: [line(3), acted(1), line(4), acted(2)] })
    },
  })
  after(() => studioRuntime.close())
  const row: ListedSession = { session: randomUUIDFor(conversation), thread: "2c8f4e1a-9b3d-4f7e-a6c5-8d1e0b2f3a49", conversation, harness: "claude", title: "Tidy the routes", state: "working", folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z" }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: (await machine.account.deviceId())! })
  const listeners = new Set<(heard: AccountListHeard | "account-changed") => void>()
  machine.account.onThreadListings = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  // Its first subscription is the Studio's direct route: opened at its head, one batch, and then the route's lost.
  const gatewaySession = machine.account.session
  let direct = true
  // Where it says it stands on each route, each time it subscribes.
  const placed: Array<Parameters<ClientSession["subscribe"]>[1]> = []
  machine.account.session = (...args) => {
    const inner = gatewaySession(...args)
    const subscribe = (request: Parameters<ClientSession["subscribe"]>[0], places?: Parameters<ClientSession["subscribe"]>[1]): Subscription => {
      if (request.stream === stream) placed.push(places)
      if (!direct || request.stream !== stream) return inner.subscribe(request, places)
      direct = false
      const frames = [{ seq: opened, text: streamNoticeText({ streamNotice: "head", head: opened }) }, { seq: place, text: line(2) }]
        .map(({ seq, text }): EventFrame => ({ v: PROTOCOL_VERSION, stream, seq, at: new Date().toISOString(), event: Payload.encoded(text) }))
      return { next: async () => frames.shift() ?? Promise.reject(new LinkClosedError()), close: () => {} }
    }
    return { ...inner, subscribe }
  }
  const { router, events } = conversations(machine.account, join(scratch, `direct-tail-${answer}`, "conversations.json"))
  await router.start()
  await until("the Studio's conversation listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  const revisions = () => events.filter((event) => event.conversation === conversation)
    .map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "live-batch" }>>(event.payload).batch.revision)
  const rereads = () => events.filter((event) => event.type === "live-stream-gap" &&
    decodeRuntimeEvent<Extract<HostEvent, { type: "live-stream-gap" }>>(event.payload).id === conversation).length
  // On the gateway now, which watches the conversation before it says it can't resume from a number of the direct route.
  await until("the Studio told it's watched through the gateway", () => watched.at(-1)?.includes(conversation) === true)
  if (answer === "forgotten" || answer === "forgotten-gone") {
    await until("the Studio asked", () => asked.length === 1)
    await until("the conversation gone", () => !router.summaries().some((summary) => summary.session.id === conversation))
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.deepEqual(revisions(), [2], "nothing of the answer relayed")
    assert.equal(rereads(), 0, "nor is it read again")
    return
  }
  // The gateway relays what the direct route sent last too, as both routes carried it while it moved.
  studioRuntime.live(conversation, Payload.encoded(acted(1)), { n: 1 })
  studioRuntime.live(conversation, Payload.encoded(line(4)), { n: 2 })
  studioRuntime.live(conversation, Payload.encoded(line(5)), { n: 3 })
  await until("the gateway's next batch relayed", () => revisions().includes(5), DIRECT_TAIL_MS + 3_000)
  const activities = events.filter((event) => event.type === "control-activity")
    .map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "control-activity" }>>(event.payload).activity.updatedAt)
  if (answer === "tail") {
    assert.deepEqual(revisions(), [2, 3, 4, 5], "what went by while it moved, then the gateway's, each once and in order")
    assert.deepEqual(activities, [1, 2], "what the agent did, never going back to what it did before")
    assert.equal(rereads(), 0, "no window reads it again")
  } else {
    assert.deepEqual(revisions(), [2, 4, 5], "nothing invented in between")
    assert.equal(rereads(), 1, "its windows read it again, once")
  }
  assert.deepEqual(asked, [[conversation, place, DIRECT_LIVE_FORM]], "the Studio asked once, after the last heard there, in the form a host reads")
  // Followed again: its place on the direct route is where what it was told of that route left it, to go back to.
  const subscribed = placed.length
  machine.network!.cut()
  await until("followed again", () => placed.length > subscribed)
  assert.equal(placed.at(-1)?.direct, answer === "tail" ? place + 4 : place, "its direct place")
})

test("an answer held for a device goes again once the device's lines come through where the gateway picks up from its direct route", async (t) => {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const studio = "3b7e1d9a-6c2f-4a8e-9d1b-5f0e4c3a2b77"
  const conversation = randomUUID()
  const stream = sessionStream(`d-${studio}`, conversation)
  // SAFETY: a batch as the Studio's live driver sends it, filled only as far as the router and summary read it.
  const line = (revision: number) => runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision, epoch: "e-1", updates: [], sessionChanges: { status: "running" } } } as never)).slice(0, -1)
  const opened = DIRECT_SEQ_BASE + 1_000
  const place = opened + 1
  let taken = 0
  let tails = 0
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${studio}`, build: "test", watch: () => {},
    invoke: async (channel) => {
      if (channel === "mako:live-permission") {
        taken++
        return JSON.stringify(true)
      }
      if (channel !== "mako:direct-tail") return JSON.stringify({ channel })
      tails++
      return JSON.stringify({ head: place + 2, lines: [line(3), line(4)] })
    },
  })
  after(() => studioRuntime.close())
  const row: ListedSession = { session: randomUUIDFor(conversation), thread: "2c8f4e1a-9b3d-4f7e-a6c5-8d1e0b2f3a77", conversation, harness: "claude", title: "Wait on approval", state: "working", folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z" }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = () => () => {}
  const gatewaySession = machine.account.session
  // The first subscription stands for the Studio's direct route: it brings line 2, then drops once the test says so.
  let direct = true
  let drop!: () => void
  const dropped = new Promise<void>((resolve) => (drop = resolve))
  let linkDown = false
  const calls: string[] = []
  machine.account.session = (...args) => {
    const inner = gatewaySession(...args)
    const subscribe = (request: Parameters<ClientSession["subscribe"]>[0], places?: Parameters<ClientSession["subscribe"]>[1]): Subscription => {
      if (!direct || request.stream !== stream) return inner.subscribe(request, places)
      direct = false
      const frames = [{ seq: opened, text: streamNoticeText({ streamNotice: "head", head: opened }) }, { seq: place, text: line(2) }]
        .map(({ seq, text }): EventFrame => ({ v: PROTOCOL_VERSION, stream, seq, at: new Date().toISOString(), event: Payload.encoded(text) }))
      return { next: async () => frames.shift() ?? dropped.then(() => Promise.reject(new LinkClosedError())), close: () => {} }
    }
    const call = async (operation: Parameters<ClientSession["call"]>[0], signal?: AbortSignal) => {
      calls.push(operation.op)
      if (linkDown && operation.op === "host.live-permission") throw new Error("The link closed")
      return inner.call(operation, signal)
    }
    return { ...inner, subscribe, call }
  }
  const { router, events } = conversations(machine.account, join(scratch, "caught-up-wakes", "conversations.json"))
  await router.start()
  await until("listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  const revisions = () => events.filter((event) => event.conversation === conversation && event.type === "live-batch")
    .map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "live-batch" }>>(event.payload).batch.revision)
  await until("the direct route's line", () => revisions().includes(2))
  // The link to the Studio drops with the answer on its way: it's held.
  linkDown = true
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const sent = router.route("mako:live-permission", [conversation, "approval", { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("tried", () => calls.includes("host.live-permission"))
  await outlastRepeats(t)
  t.mock.timers.reset()
  const waiting = async () => (await router.heldWrites()).some((held) => held.waiting)
  for (let turn = 0; turn < 300 && !(await waiting()); turn++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(await waiting(), "held")
  // The Studio is reachable again. Its direct route drops, and the gateway picks up where it left off, bringing lines 3
  // and 4 from the Studio: the answer waiting for it goes, and once.
  linkDown = false
  drop()
  await until("picked up from the direct route", () => tails === 1 && revisions().includes(4))
  await until("taken", () => taken === 1)
  // Its reply on its way back, the hold ends a moment after the owner took it.
  for (let turn = 0; turn < 300 && (await router.heldWrites()).length; turn++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(await router.heldWrites(), [])
  assert.equal(taken, 1)
})

/**
 * An idle conversation's follower whose every subscription opens, on the device's direct route and the gateway in
 * turn (or always the direct route, `alternate` false), and ends `ends` after with `error`, nothing applied in between.
 * `heard`: the connection carrying it is heard while it's open, as its heartbeat answering. Says when each subscription
 * was made, the follower's warnings, and its rereads.
 */
test("a Mac whose first subscription to another device's conversation went through the gateway resumes the device's direct route by its owner's numbers, reading nothing again", async () => {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const studio = "5a2c8e1f-7b3d-4f6a-9c0e-1d4b7a2f8e53"
  const conversation = randomUUID()
  const stream = sessionStream(`d-${studio}`, conversation)
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), { runtimeId: `d-${studio}`, build: "test", watch: () => {}, invoke: async (channel) => JSON.stringify({ channel }) })
  after(() => studioRuntime.close())
  const row: ListedSession = { session: randomUUIDFor(conversation), thread: "6b3d9f2a-8c4e-4a7b-8d1f-2e5c9a3b7f14", conversation, harness: "claude", title: "Read the logs", state: "working", folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z" }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = () => () => {}
  // SAFETY: a batch as the Studio's live driver sends it, filled only as far as the router and summary read it.
  const batch = runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision: 2, epoch: "e-1", updates: [], sessionChanges: { status: "running" } } } as never)).slice(0, -1)
  const frame = (seq: number, text: string, n: number): EventFrame => ({ v: PROTOCOL_VERSION, stream, seq, at: new Date().toISOString(), n, event: Payload.encoded(text) })
  // The gateway numbers the stream by its clock, the Studio's direct route by its owner's numbers; both say those.
  const routes = [
    [frame(5_000, streamNoticeText({ streamNotice: "head", head: 5_000, n: 7 }), 7), frame(5_001, batch, 8)],
    [frame(DIRECT_SEQ_BASE + 9, streamNoticeText({ streamNotice: "head", head: DIRECT_SEQ_BASE + 9, n: 9 }), 9)],
  ]
  const asked: number[] = []
  const gatewaySession = machine.account.session
  machine.account.session = (...args) => {
    const inner = gatewaySession(...args)
    const subscribe = (request: Parameters<ClientSession["subscribe"]>[0], places?: Parameters<ClientSession["subscribe"]>[1]): Subscription => {
      if (request.stream !== stream) return inner.subscribe(request, places)
      asked.push(request.after)
      const frames = routes.shift()
      // Past the two routes it moves between: nothing more, until it's closed.
      if (!frames) return { next: () => new Promise<EventFrame>(() => {}), close: () => {} }
      return { next: async () => frames.shift() ?? Promise.reject(new RouteMovedError()), close: () => {} }
    }
    return { ...inner, subscribe }
  }
  const { router } = conversations(machine.account, join(scratch, "owner-numbers", "conversations.json"))
  await router.start()
  await until("the Studio's conversation listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  await until("asked a third time", () => asked.length >= 3)
  assert.deepEqual(asked.slice(0, 3), [0, 5_001, DIRECT_SEQ_BASE + 8], "on the direct route it's asked again after the owner's number it last heard, not read again")
})

async function idleFollower(name: string, ends: { error: () => Error; heard: boolean; alternate: boolean }) {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const studio = "8d4f2a6b-3c1e-4b9d-a7f0-2e5c8b1d4a63"
  const conversation = randomUUID()
  const stream = sessionStream(`d-${studio}`, conversation)
  // The Studio's direct route numbers the stream from its own base; nothing goes by on it, as nothing goes by at all.
  const opened = DIRECT_SEQ_BASE + 1_000
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${studio}`, build: "test", watch: () => {},
    // Nothing went by on the direct route since its place.
    invoke: async (channel) => JSON.stringify(channel === "mako:direct-tail" ? { head: opened, lines: [] } : { channel }),
  })
  after(() => studioRuntime.close())
  const row: ListedSession = { session: randomUUIDFor(conversation), thread: "4e9b1c7d-2a8f-4d3e-b6c5-0f1a7e2d9c84", conversation, harness: "claude", title: "Wait for review", state: "idle", folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z" }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = () => () => {}
  const subscribedAt: number[] = []
  // Each time the follower asked to hear of its link: how many frames its subscription had handed it by then, and how
  // many times it stopped asking.
  const hearings: Array<{ handed: number; stops: number }> = []
  let handed = 0
  const ending = (subscription: Subscription): Subscription => {
    let opening = true
    return {
      next: async (ms) => {
        if (opening) {
          opening = false
          const frame = await subscription.next(ms)
          handed++
          return frame
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
        subscription.close()
        throw ends.error()
      },
      close: () => subscription.close(),
    }
  }
  const gatewaySession = machine.account.session
  machine.account.session = (...args) => {
    const inner = gatewaySession(...args)
    const subscribe = (request: Parameters<ClientSession["subscribe"]>[0], places?: Parameters<ClientSession["subscribe"]>[1]): Subscription => {
      if (request.stream !== stream) return inner.subscribe(request, places)
      subscribedAt.push(performance.now())
      handed = 0
      if (ends.alternate && subscribedAt.length % 2 === 0) return ending(inner.subscribe(request, places))
      const frames = [{ seq: opened, text: streamNoticeText({ streamNotice: "head", head: opened }) }]
        .map(({ seq, text }): EventFrame => ({ v: PROTOCOL_VERSION, stream, seq, at: new Date().toISOString(), event: Payload.encoded(text) }))
      return ending({ next: async () => frames.shift() ?? Promise.reject(new LinkClosedError()), close: () => {} })
    }
    const heardOn = (heardStream: string, heard: () => void): (() => void) => {
      if (heardStream !== stream) return inner.heardOn?.(heardStream, heard) ?? (() => {})
      const hearing = { handed, stops: 0 }
      hearings.push(hearing)
      const timer = ends.heard ? setTimeout(heard, 5) : undefined
      return () => {
        hearing.stops++
        clearTimeout(timer)
      }
    }
    return { ...inner, subscribe, heardOn }
  }
  const warned: string[] = []
  const stopHearing = followHostLog((line) => line.message === "a cloud Thread's events stopped; following again" && warned.push(line.message))
  after(stopHearing)
  const { router, events } = conversations(machine.account, join(scratch, name, "conversations.json"))
  await router.start()
  await until("the Studio's conversation listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  const rereads = () => events.filter((event) => event.type === "live-stream-gap").length
  const waits = () => subscribedAt.slice(1).map((at, index) => Math.round(at - subscribedAt[index]!))
  const until7 = async (ms: number) => {
    const deadline = performance.now() + ms
    while (subscribedAt.length < 7 && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const stop = async () => {
    stopHearing()
    await router.dispose()
  }
  return { subscribedAt, hearings, warned, rereads, waits, until7, stop }
}

test("an idle conversation's follower moved from route to route subscribes again promptly each time, its backoff never growing", async () => {
  // Each ends as its route moves (the device's direct route came up or went down), which is no failure.
  const follower = await idleFollower("idle-moves", { error: () => new RouteMovedError(), heard: false, alternate: true })
  // Seven openings, three of them back on the direct route: a follower whose failures grew would wait 1, 2 and 5 s.
  await follower.until7(3_000)
  const waits = follower.waits()
  assert.ok(follower.subscribedAt.length >= 7 && Math.max(...waits) < 600, `each move followed again at once, not after a growing backoff: ${waits.join(", ")} ms`)
  assert.equal(follower.rereads(), 0, "and none of them read it again")
  assert.equal(follower.warned.length, 0, "a move is no failure to warn of")
  await follower.stop()
})

test("a peer that ends every subscription right after it opens is followed again on the backoff, warned of once", async () => {
  // Each opens, then its link closes before anything more is heard on it: opening says the route is up, not that it stays up.
  const follower = await idleFollower("flapping", { error: () => new LinkClosedError(), heard: false, alternate: false })
  await new Promise((resolve) => setTimeout(resolve, 5_000))
  assert.ok(follower.subscribedAt.length <= 5, `subscribed ${follower.subscribedAt.length} times in 5 s: ${follower.waits().join(", ")} ms`)
  assert.equal(follower.warned.length, 1, "one warning for the whole episode")
  await follower.stop()
  await new Promise((resolve) => setTimeout(resolve, 100))
  // It asks to hear of its link once per subscription, only after the opening notice (opening alone proves nothing), and
  // stops asking once that subscription ends, however it ends.
  const { hearings, subscribedAt } = follower
  assert.ok(hearings.length >= subscribedAt.length - 1 && hearings.length <= subscribedAt.length, `${hearings.length} asks for ${subscribedAt.length} subscriptions`)
  assert.deepEqual(hearings.filter((hearing) => hearing.handed < 1), [], "none before its subscription's opening notice")
  assert.deepEqual(hearings.filter((hearing) => hearing.stops !== 1), [], "each stopped once")
})

test("a follower whose link is heard while its subscription is open starts its backoff over, and warns again of the next drop", async () => {
  // Each opens, its link answers, and later it closes: each drop is a new episode after a sound link.
  const follower = await idleFollower("heard-between", { error: () => new LinkClosedError(), heard: true, alternate: false })
  await follower.until7(3_000)
  const waits = follower.waits()
  assert.ok(follower.subscribedAt.length >= 7 && Math.max(...waits) < 600, `followed again at once after each sound link: ${waits.join(", ")} ms`)
  assert.ok(follower.warned.length >= 6, `each drop after a sound link warned of: ${follower.warned.length}`)
  await follower.stop()
})

test("a conversation moved to another device shows what its agent does there, whatever the last device's clock said", async () => {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const [studio, laptop] = ["2a6c9e1f-4b8d-4e3a-9c7f-1d5b3e8a6f20", "7f3b1d9e-5c2a-4f6e-8b1d-3e9a7c5f2b41"]
  const conversation = randomUUID()
  const acted = (updatedAt: number) => runtimeEventLine("event", encodeRuntimeEvent({ type: "control-activity", activity: { conversationId: conversation, kind: "browser", operation: "click", target: "Save", status: "running", updatedAt } })).slice(0, -1)
  const runtimes = await Promise.all([studio, laptop].map(async (device) => serveHostThroughGateway(await machine.gateway.connectRuntime(), { runtimeId: `d-${device}`, build: "test", watch: () => {}, invoke: async (channel) => JSON.stringify({ channel }) })))
  after(() => { for (const runtime of runtimes) runtime.close() })
  const row = (device: string, generation: number): ListedSession => ({ session: randomUUIDFor(conversation), thread: "5d8e2b7a-1c4f-4a9e-b3d6-7f0c2e9a1b58", conversation, harness: "claude", title: "Click through the form", state: "working", folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation, runsOn: { kind: "device", deviceId: device }, listedAt: "2026-10-24T20:00:01.000Z" })
  machine.account.sessionListings = async () => ({ sessions: [row(studio, 1)], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }, { id: laptop, name: "Laptop" }], current: (await machine.account.deviceId())! })
  const listeners = new Set<(heard: AccountListHeard | "account-changed") => void>()
  machine.account.onThreadListings = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const { router, events } = conversations(machine.account, join(scratch, "owner-moved", "conversations.json"))
  await router.start()
  const shown = () => router.summaries().find((summary) => summary.session.id === conversation)
  await until("the Studio's conversation listed", () => shown() !== undefined)
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  const activities = () => events.filter((event) => event.type === "control-activity")
    .map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "control-activity" }>>(event.payload).activity.updatedAt)
  // Sent again until it's relayed: its follower may not have subscribed yet.
  const sending = async (what: string, send: () => void, ms: number) => {
    const deadline = Date.now() + ms
    while (!activities().includes(Number(what))) {
      if (Date.now() > deadline) assert.fail(`timed out waiting for the activity at ${what}`)
      send()
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  // The Studio's clock runs ahead.
  await sending("5000", () => runtimes[0]!.live(conversation, Payload.encoded(acted(5_000)), { n: 1 }), 3_000)
  // The conversation moves to the Laptop, whose clock is behind the Studio's.
  for (const listener of listeners) listener({ seq: 2, event: { type: "sessions-listed", sessions: [row(laptop, 2)] } })
  // Its window reads it again from there, and follows it on the Laptop.
  await sending("1000", () => {
    void router.route("mako:live-snapshot", [conversation])
    runtimes[1]!.live(conversation, Payload.encoded(acted(1_000)), { n: 1 })
  }, 6_000)
  assert.deepEqual([...new Set(activities())], [5_000, 1_000], "its new machine's, though its clock is behind the last one's")
})

/** One control activity of a device's conversation: its time by the device's clock, its status, and its preview source. */
type Acted = { at: number; status?: "running" | "observed"; source?: string; ended?: true }

/**
 * A device's conversation followed through the gateway, its first activity relayed, and each relayed after as a window
 * hears it ("5000 running", "1000 ended"). `act` sends the next under the owner's next number.
 */
async function deviceActivity(name: string, first: Acted) {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const studio = "4c2e8a1f-7b3d-4e9a-8f1c-2d6b9e3a5f71"
  const conversation = randomUUID()
  const line = ({ at, status = "running", source, ended }: Acted) => runtimeEventLine("event", encodeRuntimeEvent({ type: "control-activity",
    activity: { conversationId: conversation, kind: "browser", operation: "click", target: "Save", status, updatedAt: at, ...(source && { sourceId: source }), ...(ended && { sourceEnded: ended }) } })).slice(0, -1)
  const runtime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), { runtimeId: `d-${studio}`, build: "test", watch: () => {}, invoke: async (channel) => JSON.stringify({ channel }) })
  after(() => runtime.close())
  const row: ListedSession = { session: randomUUIDFor(conversation), thread: "8e1d3c5a-2f7b-4a9e-b6d1-0c4f8a2e7b93", conversation, harness: "claude", title: "Click through the form", state: "working", folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z" }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = () => () => {}
  const { router, events } = conversations(machine.account, join(scratch, name, "conversations.json"))
  await router.start()
  await until("the Studio's conversation listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  const relayed = () => events.filter((event) => event.type === "control-activity").map((event) => {
    const { activity } = decodeRuntimeEvent<Extract<HostEvent, { type: "control-activity" }>>(event.payload)
    return `${activity.updatedAt} ${activity.sourceEnded ? "ended" : activity.status}`
  })
  const said = `${first.at} ${first.ended ? "ended" : first.status ?? "running"}`
  // Sent again until it's relayed: its follower may not have subscribed yet. The gateway relays a number once.
  for (const deadline = Date.now() + 3_000; !relayed().includes(said);) {
    assert.ok(Date.now() < deadline, "timed out waiting for the first activity")
    runtime.live(conversation, Payload.encoded(line(first)), { n: 1 })
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  let n = 1
  return {
    act: (acted: Acted) => runtime.live(conversation, Payload.encoded(line(acted)), { n: ++n }),
    /** What was relayed, once `last` was: the first activity once, however often it was sent before it was heard. */
    relayed: async (last: string) => {
      await until(`${last} relayed`, () => relayed().includes(last))
      return relayed().filter((each, at, all) => all.indexOf(each) === at || each !== said)
    },
  }
}

test("a device's preview ends on its card even after its clock steps back, and what it did in the same millisecond shows", async () => {
  const [a, b, c, d] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  const device = await deviceActivity("activity-ends", { at: 5_000, source: a })
  // The Studio's clock steps back (an NTP correction), and the preview ends. The next preview's activity older than
  // the last shown still isn't shown: the end didn't lower the last time shown.
  device.act({ at: 1_000, source: a, ended: true })
  device.act({ at: 3_000, source: b })
  // Its clock right again: an activity and its result in the same millisecond, then the preview's end, and the next
  // preview's activity stamped before it, which the end leaves behind it.
  device.act({ at: 7_000, source: c })
  device.act({ at: 7_000, status: "observed", source: c })
  device.act({ at: 8_000, source: c, ended: true })
  device.act({ at: 7_500, source: d })
  device.act({ at: 9_000, source: d })
  assert.deepEqual(await device.relayed("9000 running"), ["5000 running", "1000 ended", "7000 running", "7000 observed", "8000 ended", "9000 running"])
})

test("what a device's preview did again after its end, in the millisecond of the last shown, isn't shown again", async () => {
  const [a, b] = [randomUUID(), randomUUID()]
  const device = await deviceActivity("activity-repeat", { at: 5_000, source: a })
  device.act({ at: 5_000, status: "observed", source: a })
  // Its clock steps back and the preview ends; a direct tail then repeats its last result.
  device.act({ at: 1_000, source: a, ended: true })
  device.act({ at: 5_000, status: "observed", source: a })
  device.act({ at: 6_000, source: b })
  assert.deepEqual(await device.relayed("6000 running"), ["5000 running", "5000 observed", "1000 ended", "6000 running"])
})

test("a window with no preview held isn't told of an older preview's end, nor of an end again", async () => {
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()]
  const device = await deviceActivity("activity-older-end", { at: 5_000, source: a })
  device.act({ at: 6_000, source: b })
  // The first preview's end comes late, on the other route, after the next began: it's older than what's shown.
  device.act({ at: 5_500, source: a, ended: true })
  device.act({ at: 6_500, source: b, ended: true })
  // A direct tail repeats the end.
  device.act({ at: 6_500, source: b, ended: true })
  device.act({ at: 7_000, source: c })
  assert.deepEqual(await device.relayed("7000 running"), ["5000 running", "6000 running", "6500 ended", "7000 running"])
})

test("the last 8 of a device's previews to end stay ended, though all of them ended in one millisecond", async () => {
  const sources = Array.from({ length: 9 }, () => randomUUID())
  const device = await deviceActivity("activity-ended-kept", { at: 4_000, source: randomUUID() })
  for (const source of sources) {
    device.act({ at: 5_000, source })
    device.act({ at: 5_000, source, ended: true })
  }
  // A direct tail repeats a result of the second, which is among the last 8 ended, then of the first, which isn't
  // remembered any more: only the first is shown again, in the millisecond of the last shown.
  device.act({ at: 5_000, status: "observed", source: sources[1] })
  device.act({ at: 5_000, status: "observed", source: sources[0] })
  device.act({ at: 6_000, source: randomUUID() })
  const ended = sources.flatMap(() => ["5000 running", "5000 ended"])
  assert.deepEqual(await device.relayed("6000 running"), ["4000 running", ...ended, "5000 observed", "6000 running"])
})

test("a device build whose previews have no source ids has its preview ended only by an end newer than what's shown", async () => {
  const device = await deviceActivity("activity-no-source", { at: 5_000 })
  // An end older than what's shown, as a direct tail brings it after the gateway brought newer: it isn't this preview's.
  device.act({ at: 3_000, ended: true })
  device.act({ at: 5_500, status: "observed" })
  device.act({ at: 6_000, ended: true })
  assert.deepEqual(await device.relayed("6000 ended"), ["5000 running", "5500 observed", "6000 ended"])
})

test("a device's routes asked for through the gateway are none only where its build refuses the call", async () => {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const older = "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b"
  const olderRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${older}`, build: "test", watch: () => {},
    invoke: async () => { throw new Error("Unknown Mako host method") },
  })
  after(() => olderRuntime.close())
  const session = machine.account.session()
  after(() => session.close())
  const actor = { kind: "client", client: "desktop", deviceId: (await machine.account.deviceId())! } as const
  assert.equal(await askDirectRoutes(session, `d-${older}`, actor), undefined, "a build from before direct routes has none to say")
  // A device whose runtime is off (asleep, or its link stalled) says nothing of its routes: asked again on the backoff.
  await assert.rejects(askDirectRoutes(session, "d-7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d", actor), (error: Error) => error instanceof RuntimeDisconnectedError)
})

test("a followed conversation whose stream lost what it can't replay takes where it stands from the account's row until its next batch", async () => {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } }, {})
  const studio = "5e3c9d2f-8b4a-4f6e-8c7d-1b2a3f4e5d6c"
  const conversation = randomUUID()
  const watched: string[][] = []
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), { runtimeId: `d-${studio}`, build: "test", invoke: async (channel) => JSON.stringify({ channel }), watch: (conversations) => watched.push([...conversations]) })
  after(() => studioRuntime.close())
  const row = (state: ListedState): ListedSession => ({ session: randomUUIDFor(conversation), thread: "7a2d0b63-1e5f-4c9f-8b62-4e3d8f2a9c51", conversation, harness: "claude", title: "Sweep the fixtures", state, folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z" })
  const listeners = new Set<(heard: AccountListHeard | "account-changed") => void>()
  machine.account.sessionListings = async () => ({ sessions: [row("working")], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: (await machine.account.deviceId())! })
  machine.account.onThreadListings = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const say = (heard: AccountListHeard) => { for (const listener of listeners) listener(heard) }
  const { router, events } = conversations(machine.account, join(scratch, "list-leads", "conversations.json"))
  await router.start()
  const shown = () => router.summaries().find((summary) => summary.session.id === conversation)
  await until("the Studio's conversation listed", () => shown() !== undefined)
  assert.ok((await router.route("mako:live-snapshot", [conversation])).handled)
  await until("the Studio told it's watched", () => watched.at(-1)?.includes(conversation) === true)
  let n = 0
  // SAFETY: a batch as the Studio's live driver sends it, filled only as far as the router and summary read it.
  const send = (revision: number, status: string) => studioRuntime.live(conversation, Payload.encoded(runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision, updates: [], sessionChanges: { status } } } as never)).slice(0, -1)), { n: ++n })
  const relayed = () => events.filter((event) => event.conversation === conversation).length
  send(2, "running")
  await until("its turn heard running", () => shown()?.session.status === "running")

  // While the stream is whole its batches say more and sooner than the list: a list behind them changes nothing.
  say({ seq: 2, event: { type: "sessions-listed", sessions: [row("idle")] } })
  assert.equal(shown()?.session.status, "running", "a followed conversation's batches stand over the list")

  // Down while more went by than the gateway keeps, and its turn ended in what was lost.
  machine.network!.cut()
  for (let revision = 3; revision < 3 + 600; revision++) send(revision, "running")
  const listedBefore = events.filter((event) => event.type === "live-listed").length
  await until("its windows told to read it again", () => events.some((event) => event.type === "live-stream-gap"), 2_000)
  assert.equal(shown()?.session.status, "ready", "the list's idle row says the turn ended")
  const told = events.filter((event) => event.type === "live-listed").slice(listedBefore)
    .flatMap((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).summaries)
  assert.equal(told.find((summary) => summary.session.id === conversation)?.session.status, "ready", "and its windows' rails hear it")

  // The owner's next batch is its word again.
  const before = relayed()
  send(700, "running")
  await until("the next batch relayed", () => relayed() > before)
  assert.equal(shown()?.session.status, "running")
  say({ seq: 3, event: { type: "sessions-listed", sessions: [row("idle")] } })
  assert.equal(shown()?.session.status, "running", "a whole stream's batches stand over the list again")
})

test("a cloud start makes the Thread once, starts on the machine in its clone, and relays the conversation's events", async () => {
  const machine = await cloudMachine()
  const file = join(scratch, "start", "conversations.json")
  const { router, events } = conversations(machine.account, file)
  const conversationId = randomUUID()
  const options = { conversationId, cloud: { repository: REPOSITORY }, worktree: true, threadPath: "/Users/me/x.jsonl", initialRequest: { id: "r-1", text: "hi", attachments: [] } }
  const started = await router.route("mako:live-start", ["claude", "/Users/me/project", options])
  assert.ok(started.handled)
  assert.equal(z.object({ session: z.object({ id: z.string() }) }).parse(decodeRuntimeValue(started.value)).session.id, conversationId)
  const start = machine.calls.find((call) => call.channel === "mako:live-start")
  assert.equal(start?.args[1], CLONE, "the turn runs in the machine's clone, not this Mac's folder")
  const sent = z.object({ initialRequest: z.unknown() }).loose().parse(start?.args[2])
  for (const key of ["cloud", "worktree", "threadPath"]) assert.equal(key in sent, false, `${key} stays on this Mac`)
  assert.deepEqual(sent.initialRequest, options.initialRequest)
  assert.equal(machine.asked[0]?.harness, "claude", "the Thread is made naming its harness, whose start its machine runs ahead as it boots")

  await router.route("mako:live-start", ["claude", "/Users/me/project", options])
  assert.equal(machine.created.length, 1, "a repeated start makes no second Thread")

  const [threadId] = machine.created
  machine.batch(threadId!, conversationId, 2, "ready")
  machine.batch(threadId!, "another-conversation", 1, "ready")
  await until("the batch relayed", () => events.length === 1)
  assert.equal(events[0]?.conversation, conversationId)
  assert.equal(JSON.parse(events[0]!.payload).batch.revision, 2)
  await until("the summary updated", () => router.summaries()[0]?.session.status === "ready")
  assert.equal(router.summaries()[0]?.revision, 2)

  const prompted = await router.route("mako:live-prompt", [conversationId, "r-2", "again", [], undefined])
  assert.ok(prompted.handled)
  assert.ok(machine.calls.some((call) => call.channel === "mako:live-prompt" && call.args[0] === conversationId))
  assert.equal((await router.route("mako:live-prompt", ["not-a-cloud-one", "r-3", "x", [], undefined])).handled, false)
  assert.equal((await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: randomUUID() }])).handled, false, "a start without cloud is this Mac's")
})

test("a machine that couldn't clone the Thread's repository starts nothing: the start fails with the agent's words, and the page that gives Mako's GitHub App access, ahead or at the send", async () => {
  const install = "https://github.com/apps/mako/installations/new"
  const reason = `Mako can't read octocat/Hello-World on GitHub yet: give Mako's GitHub App access to it for octocat at ${install}.`
  const machine = await cloudMachine()
  machine.folder.unmade = reason
  const { router } = conversations(machine.account, join(scratch, "unmade", "conversations.json"))
  assert.equal(await prepare(router, 0, { harness: "claude" }), "ready")
  await until("the boot asked ahead", () => machine.calls.some((call) => call.channel === "mako:boot"))
  const options = { conversationId: randomUUID(), cloud: { repository: REPOSITORY }, initialRequest: { id: "r-1", text: "hi", attachments: [] } }
  const failed = await router.route("mako:live-start", ["claude", "/Users/me/project", options]).then(() => assert.fail("the start went on"), (error: Error) => error.message)
  assert.equal(machine.calls.some((call) => call.channel === "mako:live-start"), false, "no harness started, ahead or at the send, outside the repository")
  assert.match(failed, /repository couldn't be set up in the cloud, so nothing was started/)
  const read = startFailure(failed)
  assert.equal(read.install, install, "the window offers the page that gives access")
  assert.match(read.said, /give Mako's GitHub App access to it for octocat\.$/, "and says the rest in words, the page apart")

  // A clone that failed for something else says Git's words, with nothing to press.
  machine.folder.unmade = "fatal: unable to access 'https://github.com/octocat/Hello-World/': Could not resolve host: github.com"
  const again = await router.route("mako:live-start", ["claude", "/Users/me/project", { ...options, conversationId: randomUUID() }]).then(() => assert.fail("the start went on"), (error: Error) => error.message)
  assert.deepEqual(startFailure(again), { said: again })
  // Mako knows no GitHub account of the person's to check the repository against: Connect GitHub is what's offered,
  // in the machine's words of now and of an older image alike.
  for (const words of ["Connect GitHub in Mako.", "sign in to Mako with GitHub."]) {
    const unknown = startFailure(`This repository couldn't be set up in the cloud, so nothing was started. Mako doesn't know your GitHub account, so it can't read octocat/Hello-World: ${words}`)
    assert.equal(unknown.connect, true)
    assert.match(unknown.said, /can't read octocat\/Hello-World\.$/)
    assert.equal(unknown.install, undefined)
  }
  assert.match(again, /nothing was started\. Unable to access .*Could not resolve host: github\.com\.$/)

  // Given access since, its next start goes into the clone.
  delete machine.folder.unmade
  await router.route("mako:live-start", ["claude", "/Users/me/project", { ...options, conversationId: randomUUID() }])
  assert.equal(machine.calls.find((call) => call.channel === "mako:live-start")?.args[1], CLONE)
})

test("a picture a cloud Thread's agent made loads in a window here: the machine's signed URLs come back signed here, for the machine, and nothing else is changed", async () => {
  const machine = await cloudMachine()
  const { router } = conversations(machine.account, join(scratch, "file-reads", "conversations.json"))
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
  const [threadId] = machine.created
  const path = "/tmp/mako-control-artifacts/shot.png"
  const read = await router.route("mako:read-live-file", [conversationId, path, "preview"])
  assert.ok(read.handled)
  const file = z.object({ path: z.string(), mimeType: z.string(), previewUrl: z.string(), thumbnailUrl: z.string() }).parse(decodeRuntimeValue(read.value))
  assert.equal(file.path, path)
  assert.equal(file.mimeType, "image/png")
  assert.notEqual(file.previewUrl, MACHINE_SIGNED, "the machine's own URL would be one this Mac's host can't verify")
  assert.equal((await verifyFilePreview(MACHINE_SIGNED)).kind, "invalid", "as it is, this host refuses another host's URL: the broken picture")
  assert.deepEqual(await verifyFilePreview(file.previewUrl), { kind: "owned", owner: { kind: "thread", threadId }, url: MACHINE_SIGNED, entry: true })
  assert.deepEqual(await verifyFilePreview(file.thumbnailUrl), { kind: "owned", owner: { kind: "thread", threadId }, url: `${MACHINE_SIGNED}?rendition=thumbnail`, entry: true })
  // A tab whose folder is the conversation's on its machine reads the same way.
  const folder = await router.folder(conversationId)
  const answered = await folder!.call("mako:read-file", [path])
  assert.notEqual(answered, "here")
  const tabRead = z.object({ previewUrl: z.string() }).parse(decodeRuntimeValue(answered === "here" ? undefined : answered.value))
  assert.deepEqual(await verifyFilePreview(tabRead.previewUrl), { kind: "owned", owner: { kind: "thread", threadId }, url: MACHINE_SIGNED, entry: true })
  // Any other call's answer crosses as the machine encoded it.
  const other = await router.route("mako:live-state", [conversationId])
  assert.ok(other.handled)
  assert.deepEqual(decodeRuntimeValue(other.value), { channel: "mako:live-state" })
})

test("a cloud turn's end is heard once however its batches fell: the session stopping, a request ending in a batch of its own, never a list restated", async () => {
  const machine = await cloudMachine()
  const { router, events, ended } = conversations(machine.account, join(scratch, "turn-ends", "conversations.json"))
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY }, initialRequest: { id: "r-1", text: "hi", attachments: [] } }])
  const [threadId] = machine.created
  const heard = `${conversationId} ${threadId}`
  machine.batch(threadId!, conversationId, 2, "running")
  machine.batch(threadId!, conversationId, 3, "ready")
  await until("both batches relayed", () => events.length === 2)
  assert.deepEqual(ended, [heard], "the session stopped running: its turn ended")
  // A turn begun and ended between two batches this Mac heard: only its request says so.
  machine.batch(threadId!, conversationId, 4, "ready", { requestChanges: [{ id: "r-2", text: "again", attachments: [], status: "completed" }] })
  await until("the request's end relayed", () => events.length === 3)
  assert.deepEqual(ended, [heard, heard], "a request that ended is a turn that ended")
  machine.batch(threadId!, conversationId, 5, "ready", { requestChanges: [{ id: "r-3", text: "more", attachments: [], status: "dispatching" }] })
  machine.batch(threadId!, conversationId, 6, "ready", { requests: [{ id: "r-2", text: "again", attachments: [], status: "completed" }] })
  await until("both relayed", () => events.length === 5)
  assert.deepEqual(ended, [heard, heard], "a request still at work, or a list restating one that ended long ago, ends nothing")
  // A turn as most fall: running, its request ended, then the session stops: one end, not two.
  machine.batch(threadId!, conversationId, 7, "running")
  machine.batch(threadId!, conversationId, 8, "running", { requestChanges: [{ id: "r-3", text: "more", attachments: [], status: "completed" }] })
  machine.batch(threadId!, conversationId, 9, "ready")
  await until("the turn relayed", () => events.length === 8)
  assert.deepEqual(ended, [heard, heard, heard], "the session stopping after its request's end says nothing more")
  // Its request changed again after its end (what its turn changed, counted then): the same end, not another.
  machine.batch(threadId!, conversationId, 10, "ready", { requestChanges: [{ id: "r-3", text: "more", attachments: [], status: "completed", changes: { version: TURN_CHANGES_VERSION, state: "pending" } }] })
  await until("the change relayed", () => events.length === 9)
  assert.deepEqual(ended, [heard, heard, heard], "a request already ended, changed again, ends nothing")
})

test("work starting on a cloud Thread is heard once a turn, with the message that carries it, and at the person's message into a turn running", async () => {
  const machine = await cloudMachine()
  /** Each start of work heard, as who carries it: an actor's kind or service, `person` for no actor, `harness` for none. */
  const started: string[] = []
  const { router, events } = conversations(machine.account, join(scratch, "work-starts", "conversations.json"), undefined, undefined, undefined, {
    workStarted: (_conversation, _thread, carrier) => started.push(carrier ? carrier.actor ? (carrier.actor.kind === "service" ? carrier.actor.name : carrier.actor.kind) : "person" : "harness"),
  })
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY }, initialRequest: { id: "r-1", text: "hi", attachments: [] } }])
  const [threadId] = machine.created
  // Its first turn, from the start, ends.
  machine.batch(threadId!, conversationId, 2, "ready")
  // Mako's note of a merge carries the next: heard as its, so a Done that merge set stays (`doneEndsAtWork`).
  machine.batch(threadId!, conversationId, 3, "running", { requestChanges: [{ id: "r-2", text: "Mako: PR acme/app#7 merged", attachments: [], status: "dispatching", actor: { kind: "service", name: "pull-watch" } }] })
  machine.batch(threadId!, conversationId, 4, "running")
  machine.batch(threadId!, conversationId, 5, "ready", { requestChanges: [{ id: "r-2", text: "Mako: PR acme/app#7 merged", attachments: [], status: "completed", actor: { kind: "service", name: "pull-watch" } }] })
  await until("the turn relayed", () => events.length === 4)
  assert.deepEqual(started, ["pull-watch"], "once a turn, carried by Mako's note")
  // A turn its harness began by itself carries no message.
  machine.batch(threadId!, conversationId, 6, "running")
  machine.batch(threadId!, conversationId, 7, "ready")
  // The person's message carries the next, and their message sent into it while it runs is their work too.
  machine.batch(threadId!, conversationId, 8, "running", { requestChanges: [{ id: "r-3", text: "Pick it back up", attachments: [], status: "dispatching", createdAt: 1_000 }] })
  machine.batch(threadId!, conversationId, 9, "running", { requestChanges: [{ id: "r-4", text: "And the docs", attachments: [], status: "queued", createdAt: 2_000 }] })
  await until("the turns relayed", () => events.length === 8)
  assert.deepEqual(started, ["pull-watch", "harness", "person", "person"])
})

/** The steps a new cloud conversation's window was told, in order. */
function steps(starts: RuntimeEvent[], conversationId: string) {
  return starts
    .map((event) => z.object({ conversationId: z.string(), step: z.string(), project: z.string() }).parse(JSON.parse(event.payload)))
    .filter((step) => step.conversationId === conversationId)
    .map((step) => `${step.step} ${step.project}`)
}

async function prepare(router: CloudConversations, composingMs = 0, launch?: CloudPrepareLaunch) {
  const routed = await router.route("mako:cloud-prepare", ["/Users/me/project", composingMs, launch])
  assert.ok(routed.handled, "the cloud router answers every prepare")
  return decodeRuntimeValue(routed.value)
}

test("writing a new cloud conversation makes its Thread ahead, once, asked again as the person writes; the first message takes it up and starts the harness at once", async () => {
  const machine = await cloudMachine()
  const { router, starts } = conversations(machine.account, join(scratch, "ahead", "conversations.json"))
  assert.equal(await prepare(router), "ready")
  assert.equal(await prepare(router), "ready")
  assert.equal(machine.created.length, 1, "one Thread for the draft, however often it's asked")
  assert.deepEqual(machine.asked.map((ask) => ask.prepare), [true, true])
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: {} }])
  assert.equal(machine.created.length, 1, "the message starts in the Thread made ahead")
  assert.equal(machine.asked.length, 2, "and asks the cloud for nothing more before it goes to the machine")
  assert.deepEqual(steps(starts, conversationId), ["starting Hello-World"], "ready: straight to the harness starting")
  // Taken up, the next draft makes a Thread of its own.
  await prepare(router)
  assert.equal(machine.created.length, 2)
})

test("a start that asks for a desktop makes its own Thread asking for one, never taking up one made ahead without", async () => {
  const machine = await cloudMachine()
  const { router } = conversations(machine.account, join(scratch, "desktop", "conversations.json"))
  assert.equal(await prepare(router), "ready")
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { desktop: true } }])
  assert.equal(machine.created.length, 2, "a Thread of its own, beside the one made ahead")
  assert.deepEqual(machine.asked.at(-1), { threadId: machine.created[1], prepare: false, harness: "claude", desktop: true })
  assert.equal(machine.asked[0]?.desktop, undefined, "the one made ahead asked for none")
})

test("a start whose machine isn't ready says its project is being got ready, then that the harness starts; with nothing made ahead, it makes its Thread then", async () => {
  const machine = await cloudMachine()
  machine.machineState.ready = false
  const { router, starts } = conversations(machine.account, join(scratch, "not-ready", "conversations.json"))
  assert.equal(await prepare(router), "preparing")
  const ahead = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: ahead, cloud: {} }])
  assert.deepEqual(steps(starts, ahead), ["preparing Hello-World", "starting Hello-World"])
  const cold = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: cold, cloud: {} }])
  assert.deepEqual(steps(starts, cold), ["preparing Hello-World", "starting Hello-World"])
  assert.deepEqual(machine.asked.map((ask) => ask.prepare), [true, false], "the second made its Thread as it started")
})

test("a Thread made ahead and left alone isn't taken up; after three in a row go unused, the next waits for ten seconds of writing", async (t) => {
  const machine = await cloudMachine()
  const { router } = conversations(machine.account, join(scratch, "unused", "conversations.json"))
  let now = Date.parse("2026-10-20T06:00:00.000Z")
  t.mock.method(Date, "now", () => now)
  const threadOf = () => machine.asked.at(-1)!.threadId
  await prepare(router)
  const first = threadOf()
  for (let unused = 1; unused < 3; unused++) {
    now += 26 * 60_000
    await prepare(router)
  }
  assert.equal(new Set(machine.asked.map((ask) => ask.threadId)).size, 3, "each left past the cloud's half hour is replaced")
  assert.notEqual(threadOf(), first)
  now += 26 * 60_000
  assert.equal(await prepare(router, 2_000), "later", "three unused: a few seconds of writing isn't enough")
  assert.equal(await prepare(router, 12_000), "ready")
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: {} }])
  assert.equal(await prepare(router, 0), "ready", "one taken up, the first keystroke is enough again")
})

/** Each operation this Mac sent its cloud Thread, by name, and whether it was made ahead of a person's message. */
function recordOperations(machine: Awaited<ReturnType<typeof cloudMachine>>, hold?: (op: string) => Promise<void> | undefined) {
  const sent: Array<{ op: string; ahead: boolean }> = []
  const session = machine.account.session
  machine.account.session = () => {
    const opened = session()
    return { ...opened, call: async (operation) => {
      sent.push({ op: operation.op, ahead: operation.ahead === true })
      const reply = await opened.call(operation)
      if (operation.ahead && hold) await hold(operation.op)
      return reply
    } }
  }
  return sent
}

test("the desktop composer hands one draft to the cloud through Send", async (t) => {
  const { chooseRunPlace } = await import("@/state/place-choice")
  const { noteComposing } = await import("@/state/prewarm")
  const { startNewThread } = await import("@/state/new-thread-start")
  const { acpStore } = await import("@/state/acp")
  const { store } = await import("@/state/session")
  const { threadsStore } = await import("@/state/thread-store")
  const { fixtureHarnesses } = await import("@/dev/harness-fixtures")
  const { admitProfile } = await import("@/state/providers")
  const { setPendingPlan } = await import("@/state/plan-choice")
  const { accessChoicesStore } = await import("@/state/access-choices")
  const { chooseStartAccount } = await import("@/state/start-account")
  const { putSessionDraft, leaveSessionDraft } = await import("@/state/thread-groups")
  const { pendingMessages } = await import("@/state/message-outbox")
  const { createMakoBridge } = await import("@mako/host/contracts/renderer-bridge")
  const saved = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    get length() { return saved.size },
    key: (i: number) => [...saved.keys()][i] ?? null,
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    if (previous) Object.defineProperty(globalThis, "localStorage", previous)
    else Reflect.deleteProperty(globalThis, "localStorage")
  })

  const harness = fixtureHarnesses.find(row => row.cloud?.kind !== "unavailable")!.provider
  threadsStore.set({ composerHarness: harness, descriptors: fixtureHarnesses })
  const warm = ["boot ahead", "live-start ahead", "live-start"]
  const changed = ["boot ahead", "live-start ahead", "live-close ahead", "live-start"]
  const cases = {
    cold: ["boot", "live-start"], prepared: warm, next: warm, creating: ["boot", "live-start"],
    booting: ["boot ahead", "live-start"], starting: warm, changed, model: changed, plan: warm, account: changed,
    pinned: ["boot", "live-start"], launchMode: ["boot", "live-start"], abandoned: ["boot ahead", "live-start ahead"], failed: ["boot ahead", "boot", "live-start"],
  }
  for (const [which, expected] of Object.entries(cases)) {
    // Two different drafts started within the same half minute in one folder.
    const cwd = "/Users/someone/" + (which === "next" ? "prepared" : which)
    // SAFETY: only the workspace folder is read for a new draft.
    store.set({ meta: { cwd } as NonNullable<ReturnType<typeof store.get>["meta"]> })
    acpStore.set({ activeKey: null, conversations: {} })
    accessChoicesStore.set({ modes: { [harness]: "default" } })
    const pick = (model: string) => admitProfile({ id: harness, label: harness, available: true, transport: "acp",
      models: [{ id: model, label: model, options: [] }], settings: { model } }, cwd)
    pick("one")
    const machine = await cloudMachine()
    const resume = Promise.withResolvers<void>()
    const held = which === "booting" ? "host.boot" : which === "starting" ? "host.live-start" : undefined
    const sent = recordOperations(machine, op => op === held ? resume.promise : undefined)
    // Hold exactly one reply until the host has taken the Thread, independent of runner speed.
    const create = machine.account.createThread
    machine.account.createThread = async (...args) => {
      const made = await create(...args)
      if (which === "creating") await resume.promise
      return made
    }
    const { router } = conversations(machine.account, join(scratch, "composer", which, "conversations.json"))
    let prepares = 0
    const mako = createMakoBridge({
      invoke: async (channel, ...args) => {
        if (channel === "mako:harness-descriptors") return JSON.parse(JSON.stringify(fixtureHarnesses))
        if (channel !== "mako:cloud-prepare" && channel !== "mako:live-start") throw new Error("Unexpected call " + channel)
        if (channel === "mako:cloud-prepare") prepares++
        const result = await router.route(channel, hostCallSchema(channel).parse(args))
        assert.ok(result.handled)
        return JSON.parse(JSON.stringify(decodeRuntimeValue(result.value)))
      },
      onEvent: () => () => {},
      pathForFile: () => null, resolveFileUrl: url => url,
    })
    Object.assign(globalThis, { window: Object.assign(new EventTarget(), { mako }) })
    chooseRunPlace("cloud")
    putSessionDraft({ id: randomUUID(), thread: randomUUID(), cwd, title: "Existing" }, true)
    noteComposing("A new tab in an existing Thread", 10)
    leaveSessionDraft()
    noteComposing("short", 100)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(prepares, 0, "selection, a tab, and a stray key make nothing")
    if (which === "pinned") chooseStartAccount(harness, { name: "work", label: "Work" })
    if (which === "launchMode") setPendingPlan({ kind: "new", cwd, harness }, { kind: "mode", mode: "plan" })
    if (which === "plan") setPendingPlan({ kind: "new", cwd, harness }, { kind: "setting", option: "plan" })
    const text = "Find the cause"
    if (which !== "cold") {
      if (which === "failed") machine.folder.unmade = "unavailable"
      noteComposing(text, 500)
      noteComposing(text + "!", 600)
      await until("the composer asked for " + which, () => machine.asked.length > 0)
      if (which === "booting" || which === "failed") await until("boot", () => machine.calls.length === 1)
      else if (expected.includes("live-start ahead")) await until("empty start", () => machine.calls.length === 2)
      assert.equal(prepares, 1)
      assert.ok(!JSON.stringify(machine.calls).includes(text))
      assert.equal(machine.asked.length, 1)
      if (which === "failed") delete machine.folder.unmade
    }
    if (which === "model") pick("two")
    if (which === "changed") accessChoicesStore.set({ modes: { [harness]: "other" } })
    if (which === "account") chooseStartAccount(harness, { name: "work", label: "Work" })
    if (which !== "abandoned") {
      const sending = startNewThread(personNow(), harness, cwd, text, [])
      if (held || which === "creating") await until("Send took the Thread", () => !router.preparedMachine(REPOSITORY))
      resume.resolve()
      assert.equal(await sending, true, which)
      assert.equal(pendingMessages().length, 0)
      assert.equal(machine.created.length, 1)
      const starts = machine.calls.filter(call => call.channel === "mako:live-start").map(call => hostCallSchema("mako:live-start").parse(call.args)[2])
      assert.deepEqual(starts.flatMap(start => start.initialRequest ? [start.initialRequest.text] : []), [text])
      const start = starts.at(-1)!
      assert.equal(start.conversationId, acpStore.get().activeKey)
      if (which === "account" || which === "pinned") assert.equal(start.account, "work")
      if (which === "launchMode") assert.equal(start.launchModeId, "default")
      if (which === "plan") assert.equal(start.tuning?.options?.plan, true)
      if (which === "changed") assert.equal(start.modeId, "other")
      if (which === "model") assert.equal(start.tuning?.model, "two")
      if (starts.length === 2) assert.equal(start.conversationId === starts[0]!.conversationId, expected === warm, which)
    }
    const operations = sent.map(call => call.op.slice(5) + (call.ahead ? " ahead" : ""))
    assert.deepEqual(operations, expected, which)
    t.diagnostic(which + " · " + operations.join(" → "))
  }
})

test("Send overtakes a slow folder check without leaving a second machine, and a new sign-in takes nothing from the old one", async () => {
  const machine = await cloudMachine()
  let first = true
  const slow = Promise.withResolvers<void>()
  const checking = Promise.withResolvers<void>()
  const { router } = conversations(machine.account, join(scratch, "overtaken", "conversations.json"), undefined, undefined, undefined, {
    carried: async () => {
      if (!first) return
      first = false
      checking.resolve()
      await slow.promise
    },
  })
  const start = () => router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: randomUUID(), cloud: {} }])
  const late = prepare(router)
  await checking.promise
  await start()
  slow.resolve()
  assert.equal(await late, "none")
  assert.deepEqual(machine.asked.map(ask => ask.prepare), [false])

  assert.equal(await prepare(router), "ready")
  machine.account.id = async () => "another"
  await start()
  assert.deepEqual(machine.asked.map(ask => ask.prepare), [false, true, false])
})

test("typing while a refresh is in flight shares it, and Send needs only the original creation", async () => {
  const machine = await cloudMachine()
  const { router } = conversations(machine.account, join(scratch, "refresh", "conversations.json"))
  assert.equal(await prepare(router), "ready")
  const refresh = Promise.withResolvers<{ ready: boolean }>()
  let asks = 0
  machine.account.createThread = () => {
    asks++
    return refresh.promise
  }
  const first = prepare(router, 30_000)
  await until("refresh asked", () => asks === 1)
  const second = prepare(router, 60_000)
  await new Promise<void>(resolve => setImmediate(resolve))
  const sending = router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: randomUUID(), cloud: {} }])
  try {
    await until("Send reached the machine before the refresh", () => machine.calls.some(call => call.channel === "mako:live-start"))
    assert.equal(asks, 1)
  } finally {
    refresh.resolve({ ready: true })
  }
  assert.ok((await sending).handled)
  assert.deepEqual(await Promise.all([first, second]), ["none", "none"])
})

test("once its machine is ready, the composer's harness is started ahead with no message; the send brings the message to it, and the window takes it up", async () => {
  const machine = await cloudMachine()
  const sent = recordOperations(machine)
  const { router, starts } = conversations(machine.account, join(scratch, "harness-ahead", "conversations.json"))
  const launch = { harness: "claude", modeId: "default", tuning: { model: "opus" } }
  assert.equal(await prepare(router, 0, launch), "ready")
  assert.equal(machine.asked[0]?.harness, "claude", "a Thread made ahead names the composer's harness too")
  await until("the harness started ahead", () => machine.calls.some((call) => call.channel === "mako:live-start"))
  const ahead = z.tuple([z.string(), z.string(), z.object({ conversationId: z.string(), modeId: z.string(), tuning: z.unknown() }).strict()]).parse(machine.calls.find((call) => call.channel === "mako:live-start")?.args)
  assert.equal(ahead[1], CLONE)
  assert.deepEqual(sent.map((call) => `${call.op}${call.ahead ? " ahead" : ""}`), ["host.boot ahead", "host.live-start ahead"], "made ahead: the Thread stays so until the message")
  await prepare(router, 30_000, launch)
  assert.equal(machine.calls.filter((call) => call.channel === "mako:live-start").length, 1, "asked again with the same choice, it isn't started again")

  const key = randomUUID()
  const first = { id: "r-1", text: "the first message", attachments: [] }
  const started = await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: key, cloud: {}, modeId: "default", tuning: { model: "opus" }, initialRequest: first }])
  assert.ok(started.handled)
  const answered = z.object({ session: z.object({ id: z.string() }) }).parse(decodeRuntimeValue(started.value))
  assert.equal(answered.session.id, ahead[2].conversationId, "the window takes up the conversation started ahead")
  const brought = machine.calls.filter((call) => call.channel === "mako:live-start").at(-1)
  assert.equal(z.object({ conversationId: z.string(), initialRequest: z.unknown() }).loose().parse(brought?.args[2]).conversationId, ahead[2].conversationId)
  assert.equal(machine.calls.filter((call) => call.channel === "mako:boot").length, 1, "the send asks nothing more of the machine first")
  assert.deepEqual(sent.slice(2).map((call) => `${call.op}${call.ahead ? " ahead" : ""}`), ["host.live-start"], "the send's own start takes the Thread up")
  assert.deepEqual(steps(starts, key), ["starting Hello-World"])
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: key, cloud: {}, modeId: "default", tuning: { model: "opus" }, initialRequest: first }])
  assert.equal(machine.created.length, 1, "a repeated start finds it by the window's own ID")
})

test("a Thread made ahead whose machine is still coming up is asked again until it's ready, and its harness starts then, not at the composer's next ask", async () => {
  const machine = await cloudMachine()
  machine.machineState.ready = false
  const { router } = conversations(machine.account, join(scratch, "watch-ready", "conversations.json"))
  assert.equal(await prepare(router, 0, { harness: "claude" }), "preparing")
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  assert.equal(machine.calls.some((call) => call.channel === "mako:live-start"), false, "not ready: nothing started")
  assert.ok(machine.asked.length >= 2, "asked again while it comes up")
  machine.machineState.ready = true
  await until("the harness started once the machine was ready", () => machine.calls.some((call) => call.channel === "mako:live-start"), 5_000)
})

test("a send whose harness changed since one was started ahead closes that one and starts its own, on the machine already ready", async () => {
  const machine = await cloudMachine()
  const { router } = conversations(machine.account, join(scratch, "harness-changed", "conversations.json"))
  await prepare(router, 0, { harness: "claude" })
  await until("the harness started ahead", () => machine.calls.some((call) => call.channel === "mako:live-start"))
  const aheadId = z.object({ conversationId: z.string() }).loose().parse(machine.calls.find((call) => call.channel === "mako:live-start")?.args[2]).conversationId
  const key = randomUUID()
  const started = await router.route("mako:live-start", ["codex", "/Users/me/project", { conversationId: key, cloud: {}, initialRequest: { id: "r-1", text: "hi", attachments: [] } }])
  assert.ok(started.handled)
  assert.equal(z.object({ session: z.object({ id: z.string(), harness: z.string() }) }).parse(decodeRuntimeValue(started.value)).session.id, key)
  await until("the one started ahead closed", () => machine.calls.some((call) => call.channel === "mako:live-close" && call.args[0] === aheadId))
  assert.equal(machine.created.length, 1, "in the same Thread")
})

test("onboarding offers this Mac's recent projects for project bases once per account, each repository once", async () => {
  const machine = await cloudMachine()
  const file = join(scratch, "onboarding", "conversations.json")
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => machine.account,
    file,
    emit: () => {},
    repositoryOf: async (folder) => (folder.includes("not-github") ? Promise.reject(new Error("not GitHub")) : folder.endsWith("mako") ? REPOSITORY : { url: "https://github.com/octocat/Spoon-Knife" }),
  })
  after(() => router.dispose())
  const offer = async (folders: string[]) => {
    const routed = await router.route("mako:cloud-offer-projects", [folders])
    assert.ok(routed.handled)
    return decodeRuntimeValue(routed.value)
  }
  assert.equal(await offer(["/Users/me/mako", "/Users/me/worktree-of-mako", "/Users/me/not-github", "/Users/me/spoon"]), "asked")
  assert.deepEqual(machine.bases, [REPOSITORY, { url: "https://github.com/octocat/Spoon-Knife" }], "each repository once, newest first; a folder off GitHub is left out")
  assert.equal(await offer(["/Users/me/mako"]), "already", "once per account on this Mac")
  assert.equal(machine.bases.length, 2)
  const accountId = await machine.account.id()
  assert.ok(accountId)
  assert.deepEqual(await router.offeredProjects(accountId), [
    { folder: "/Users/me/mako", repository: REPOSITORY },
    { folder: "/Users/me/spoon", repository: { url: "https://github.com/octocat/Spoon-Knife" } },
  ], "which projects were offered, for turning the cloud on to follow")
  // Offered by a build that didn't keep which: they're noted at the next offer, without asking again.
  await writeFile(join(scratch, "onboarding", "projects-offered.json"), `${JSON.stringify({ accounts: [accountId] })}\n`)
  assert.equal(await router.offeredProjects(accountId), undefined, "not known yet, rather than none")
  assert.equal(await offer(["/Users/me/spoon"]), "already")
  assert.deepEqual(await router.offeredProjects(accountId), [{ folder: "/Users/me/spoon", repository: { url: "https://github.com/octocat/Spoon-Knife" } }])
  assert.equal(machine.bases.length, 2, "nothing asked again")
})

test("a Mac that isn't signed in makes nothing ahead", async () => {
  const router = new CloudConversations({ heardAwake: () => {}, account: () => undefined, file: join(scratch, "signed-out", "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY })
  after(() => router.dispose())
  assert.equal(await prepare(router), "none")
})

test("a message the gateway knows did not reach the machine is repeated under its one id, and runs once", async () => {
  const machine = await cloudMachine()
  // The first send of a message is lost between the gateway and the machine: its link changed under it, as a machine
  // that woke from a pause replaces a connection that didn't survive.
  const session = machine.account.session
  let lost = 0
  machine.account.session = () => {
    const opened = session()
    return {
      ...opened,
      call: async (operation) =>
        operation.op === "host.live-prompt" && lost++ === 0
          ? { v: PROTOCOL_VERSION, id: operation.id, ok: false as const, problem: problem("owner-unavailable", "The runtime was unavailable before the operation was sent", operation.correlationId, "not-applied", { status: 503 }) }
          : opened.call(operation),
    }
  }
  const { router } = conversations(machine.account, join(scratch, "lost", "conversations.json"))
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
  const prompted = await router.route("mako:live-prompt", [conversationId, "r-lost", "after a pause", [], undefined])
  assert.ok(prompted.handled, "the window never heard of the loss")
  assert.equal(lost, 2, "sent twice: lost once, then delivered")
  assert.equal(machine.calls.filter((call) => call.channel === "mako:live-prompt").length, 1, "and run once")
})

test("a close is taken at once while nothing runs the Thread, and reaches the machine when it's back", async () => {
  const gateway = createFakeGateway()
  const runtimeId = "m-0123456789abcdef.g1"
  const calls: string[] = []
  const serve = async () =>
    serveHostThroughGateway(await gateway.connectRuntime(), {
      runtimeId,
      build: "test",
      threads: new RuntimeThreads(),
      invoke: async (channel, args) => {
        calls.push(channel)
        if (channel === "mako:boot") return JSON.stringify({ activeTabId: "tab-1", tabs: [{ id: "tab-1", session: { meta: { cwd: CLONE } } }] })
        if (channel === "mako:live-start") return JSON.stringify({ session: { id: z.object({ conversationId: z.string() }).loose().parse(args[2]).conversationId, harness: "claude", cwd: CLONE, status: "running" }, revision: 1, createdAt: 1, requests: [] })
        return JSON.stringify(null)
      },
    })
  let served = await serve()
  const deviceId = randomUUID()
  const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId })
  const created: string[] = []
  const account: CloudAccount = {
    token: async () => "token",
    gateway: () => new URL("http://gateway.invalid"),
    id: async () => "account",
    deviceId: async () => deviceId,
    session: () => sessionOf(client),
    createThread: async (threadId) => {
      created.push(threadId)
      await gateway.assign(threadId, runtimeId)
      return { ready: false }
    },
    askBases: async () => {},
    ...movesUnused,
    wake: () => {},
    stop: () => {},
  }
  const { router } = conversations(account, join(scratch, "deferred", "conversations.json"))
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
  // The machine sleeps: nothing runs the Thread.
  served.close()
  await until("the runtime gone", () => gateway.deferred(created[0]!).length === 0)
  const closing = await router.route("mako:live-close", [conversationId])
  assert.ok(closing.handled, "answered at once, without waiting on a machine")
  assert.equal(calls.includes("mako:live-close"), false)
  assert.equal(gateway.deferred(created[0]!).length, 1)
  served = await serve()
  after(() => served.close())
  await until("the close delivered once the machine is back", () => calls.includes("mako:live-close"))
  assert.equal(calls.filter((call) => call === "mako:live-close").length, 1)
})

test("a Mac that restarts lists its cloud conversations and follows each from the last event it relayed", async () => {
  const machine = await cloudMachine()
  const file = join(scratch, "restart", "conversations.json")
  const first = conversations(machine.account, file)
  const conversationId = randomUUID()
  await first.router.route("mako:live-start", ["codex", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
  const [threadId] = machine.created
  machine.batch(threadId!, conversationId, 2, "running")
  await until("the first batch", () => first.events.length === 1)
  // Stopping at once, as a host can within its save's second: what it relayed is written as it stops.
  await first.router.dispose()

  // While this Mac was away, the turn finished on the machine.
  machine.batch(threadId!, conversationId, 3, "ready")
  const second = conversations(machine.account, file)
  await second.router.start()
  assert.equal(second.router.summaries()[0]?.session.id, conversationId)
  await until("the missed batch", () => second.events.length === 1)
  assert.equal(JSON.parse(second.events[0]!.payload).batch.revision, 3, "only what it hadn't relayed")
  await until("the summary caught up", () => second.router.summaries()[0]?.session.status === "ready")
})

/** Starts a cloud conversation over sockets and relays its first batch: a Mac in the middle of a cloud turn. */
async function midTurn(reach: Reach, name: string) {
  const machine = await cloudMachine(reach)
  const { router, events } = conversations(machine.account, join(scratch, name, "conversations.json"))
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
  const [threadId] = machine.created
  machine.batch(threadId!, conversationId, 2, "running")
  await until("the first batch", () => events.length === 1)
  const revisions = () => events.map((event) => z.object({ batch: z.object({ revision: z.number() }) }).parse(JSON.parse(event.payload)).batch.revision)
  return { machine, router, events, conversationId, threadId: threadId!, revisions }
}

const MISSED = 400

test("a Mac woken on a network the sleep didn't keep follows on at once: every event the machine sent meanwhile, once and in order", async () => {
  // A heartbeat as the app's: on its own it would find the dead socket only after a minute.
  const { machine, router, events, conversationId, threadId, revisions } = await midTurn({ sockets: { heartbeatMs: 25_000, wakeProbeMs: 100 } }, "slept")
  machine.network!.sleep()
  for (let revision = 3; revision < 3 + MISSED; revision++) machine.batch(threadId, conversationId, revision, revision % 2 ? "running" : "ready")
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(events.length, 1, "nothing arrives on the dead socket")
  const woke = performance.now()
  const { waits: wakeWaits } = await ranOut(async () => {
    router.wake()
    await until("every missed event", () => events.length === 1 + MISSED, BEFORE_HEARTBEAT_MS)
  })
  const ms = performance.now() - woke
  assert.deepEqual(revisions(), Array.from({ length: 1 + MISSED }, (_, index) => index + 2), "each event once, in order")
  console.log(`  woke to ${MISSED} missed events relayed: ${ms.toFixed(0)} ms`)
  // Without the wake's 100 ms probe (past its connection's round trip, here on loopback), the stream's own silence would
  // find the dead socket.
  assert.ok(wakeWaits.some((ms) => ms >= 100 && ms < 100 + LOOPBACK_MS) && wakeWaits.every((ms) => ms < 3_000),
    `caught up by the wake's probe, before the working stream's 3 s of silence could: ${ms.toFixed(0)} ms; ran out: ${wakeWaits.join(", ")}`)
  // Following on: the next event comes on the new connection.
  machine.batch(threadId, conversationId, 3 + MISSED, "ready")
  await until("the next event", () => events.length === 2 + MISSED)
  await until("the summary", () => router.summaries()[0]?.revision === 3 + MISSED)
})

test("without a wake to say so, the heartbeat finds the dead socket and the Mac follows on", async () => {
  const { machine, events, conversationId, threadId, revisions } = await midTurn({ sockets: { heartbeatMs: 100, silentMs: 300 } }, "silent")
  machine.network!.sleep()
  const slept = performance.now()
  for (let revision = 3; revision < 13; revision++) machine.batch(threadId, conversationId, revision, "running")
  await until("the missed events", () => events.length === 11, 5_000)
  console.log(`  dead socket found and followed on by the heartbeat alone: ${(performance.now() - slept).toFixed(0)} ms (silence allowed: 300 ms)`)
  assert.deepEqual(revisions(), Array.from({ length: 11 }, (_, index) => index + 2))
})

test("a wake while the connection is healthy keeps it: nothing is followed twice", async () => {
  const { machine, router, events, conversationId, threadId, revisions } = await midTurn({ sockets: { heartbeatMs: 25_000, wakeProbeMs: 300 } }, "awake")
  const open = machine.network!.open()
  router.wake()
  await new Promise((resolve) => setTimeout(resolve, 500))
  machine.batch(threadId, conversationId, 3, "ready")
  await until("the next event", () => events.length === 2)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual(revisions(), [2, 3])
  assert.equal(machine.network!.open(), open, "no new connection")
})

test("a repository the cloud wouldn't take is refused before anything is made", async () => {
  const machine = await cloudMachine()
  const { router } = conversations(machine.account, join(scratch, "refused", "conversations.json"))
  await assert.rejects(router.route("mako:live-start", ["claude", "/x", { conversationId: randomUUID(), cloud: { repository: { url: "https://gitlab.com/a/b" } } }]))
  assert.equal(machine.created.length, 0)
})

test("a start that names no repository works in the folder's origin, on its upstream branch", async () => {
  const machine = await cloudMachine()
  const { router } = conversations(machine.account, join(scratch, "folder", "conversations.json"))
  await router.route("mako:live-start", ["grok", "/Users/me/project", { conversationId: randomUUID(), cloud: {} }])
  assert.equal(machine.created.length, 1)

  const git = new Git()
  const folder = join(scratch, "folder", "project")
  await mkdir(folder, { recursive: true })
  const output = (args: string[]) => git.output(folder, args)
  await output(["init", "--quiet", "--initial-branch", "main"])
  await assert.rejects(folderRepository(git, folder), /GitHub repository/)
  await output(["remote", "add", "origin", "git@github.com:octocat/Hello-World.git"])
  assert.deepEqual(await folderRepository(git, folder), REPOSITORY, "no upstream: the repository's default branch")
  await output(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "one"])
  await output(["update-ref", "refs/remotes/origin/feature", "HEAD"])
  await output(["branch", "--quiet", "--set-upstream-to", "origin/feature"])
  assert.deepEqual(await folderRepository(git, folder), { ...REPOSITORY, branch: "feature" })
})

test("a Git remote names its GitHub repository as the cloud takes it", () => {
  assert.equal(githubRepositoryUrl("git@github.com:Verbiflow/mako.git"), "https://github.com/Verbiflow/mako")
  assert.equal(githubRepositoryUrl("https://github.com/octocat/Hello-World.git"), "https://github.com/octocat/Hello-World")
  assert.equal(githubRepositoryUrl("ssh://git@github.com/octocat/Hello-World"), "https://github.com/octocat/Hello-World")
  assert.equal(githubRepositoryUrl("https://user@github.com/octocat/Hello-World/"), "https://github.com/octocat/Hello-World")
  assert.equal(githubRepositoryUrl("git@gitlab.com:a/b.git"), undefined)
})

test("a cloud conversation's folder is read on its machine, by its conversation: two Threads of one repository each read their own, and a burst of work tells a window once", async () => {
  const machine = await cloudMachine()
  const targets: string[] = []
  const session = machine.account.session
  machine.account.session = () => {
    const opened = session()
    return { ...opened, call: (operation) => (targets.push(`${operation.op} ${JSON.stringify(operation.target)}`), opened.call(operation)) }
  }
  const { router, changed } = conversations(machine.account, join(scratch, "folders", "conversations.json"))
  const [first, second] = [randomUUID(), randomUUID()]
  for (const conversationId of [first, second]) {
    const started = await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
    assert.ok(started.handled)
    assert.equal(z.object({ elsewhere: z.string() }).loose().parse(decodeRuntimeValue(started.value)).elsewhere, "a cloud machine", "the window hears from the start that its folder is on the machine")
  }
  const [firstThread, secondThread] = machine.created
  assert.ok(firstThread && secondThread && firstThread !== secondThread)
  assert.deepEqual(router.summaries().map((summary) => [summary.session.cwd, summary.elsewhere]), [[CLONE, "a cloud machine"], [CLONE, "a cloud machine"]], "one path on both machines")

  assert.equal(await router.folder("not-a-cloud-one"), undefined)
  for (const [conversationId, threadId] of [[first, firstThread], [second, secondThread]] as const) {
    const folder = await router.folder(conversationId)
    assert.equal(folder?.where, "a cloud machine")
    targets.length = 0
    const status = await folder!.call("mako:git-status", [])
    assert.ok(status !== "here")
    assert.deepEqual(decodeRuntimeValue(status.value), { channel: "mako:git-status" }, "the machine's host answered")
    assert.equal(targets.length, 1)
    assert.match(targets[0]!, new RegExp(`^host\\.git-status .*${threadId}`), "the call went to this conversation's Thread")
  }
  assert.ok(machine.calls.some((call) => call.channel === "mako:git-status"))

  // A burst of the agent's work on the first: the window reads its folder again once, a moment after.
  for (let revision = 2; revision <= 6; revision++) machine.batch(firstThread, first, revision, "running")
  await until("the first's change told", () => changed.length === 1, 3_000)
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  assert.deepEqual(changed, [first], "five batches, one change, and none for the other conversation")
})

test("a conversation whose agent never stops working tells a window on its folder once in ten seconds, not once a second", async (t) => {
  const machine = await cloudMachine()
  const { router, changed, events } = conversations(machine.account, join(scratch, "busy-folder", "conversations.json"))
  const conversationId = randomUUID()
  const started = await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
  assert.ok(started.handled)
  const threadId = machine.created.at(-1)!
  const drain = () => new Promise<void>((resolve) => setImmediate(resolve))
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  let revision = 1
  const work = async (ms: number) => {
    for (let at = 0; at < ms; at += 250) {
      await machine.batch(threadId, conversationId, ++revision, "running")
      await drain()
      t.mock.timers.tick(250)
      await drain()
    }
  }
  // A minute of streaming, four batches a second: each one says its agent worked.
  await work(60_000)
  assert.ok(events.filter((event) => event.type === "live-batch").length >= 240, "every batch reached the window")
  assert.ok(changed.length >= 5 && changed.length <= 7, `a minute of work read the folder ${changed.length} times`)
  // The minute's last change is told, then quiet past the floor: the next work is read again a second after it began.
  t.mock.timers.tick(10_000)
  changed.length = 0
  t.mock.timers.tick(30_000)
  assert.deepEqual(changed, [], "quiet tells nothing")
  await machine.batch(threadId, conversationId, ++revision, "running")
  await drain()
  t.mock.timers.tick(999)
  assert.equal(changed.length, 0)
  t.mock.timers.tick(1)
  assert.deepEqual(changed, [conversationId])
})

test("a desktop that answers a status in tens of milliseconds is read again within three seconds of its agent's work; a slow or unread one keeps ten", () => {
  assert.equal(changedFloor(undefined), 10_000, "a folder never read keeps the floor a full rescan needs")
  assert.equal(changedFloor(12), 3_000, "a kept folder's owner")
  assert.equal(changedFloor(450), 4_500)
  assert.equal(changedFloor(1_500), 10_000, "an owner that rescans every repository for each read")
})

test("a cloud Thread whose machine was replaced shows what its agent does on the next one, whatever the last machine's clock said", async () => {
  const machine = await cloudMachine()
  const { router, events } = conversations(machine.account, join(scratch, "machine-replaced-activity", "conversations.json"))
  const conversationId = randomUUID()
  const options = { conversationId, cloud: { repository: REPOSITORY }, initialRequest: { id: "r-1", text: "hi", attachments: [] } }
  assert.ok((await router.route("mako:live-start", ["claude", "/Users/me/project", options])).handled)
  const [threadId] = machine.created
  const acted = (updatedAt: number) => machine.line(threadId!, runtimeEventLine("event", encodeRuntimeEvent({ type: "control-activity", activity: { conversationId, kind: "browser", operation: "click", target: "Save", status: "running", updatedAt } })).slice(0, -1))
  const activities = () => events.filter((event) => event.type === "control-activity")
    .map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "control-activity" }>>(event.payload).activity.updatedAt)
  acted(5_000)
  await until("the first machine's activity shown", () => activities().length === 1)
  // Replaced as a matter of course, which the cloud doesn't announce: the next machine's clock is behind the last one's.
  acted(1_000)
  await until("the next machine's activity shown", () => activities().includes(1_000))
  // And where the last one was lost, which it does announce.
  machine.notice(threadId!, "changes-lost")
  acted(500)
  await until("the third machine's activity shown", () => activities().includes(500))
  assert.deepEqual(activities(), [5_000, 1_000, 500])
})

test("a cloud Thread is followed as its own work: what it logs hours on names no call, not even the one that started it", async () => {
  const machine = await cloudMachine()
  const heard: HostLogLine[] = []
  const stopHearing = followHostLog((line) => line.message === "traced update heard" && heard.push(line))
  after(stopHearing)
  const { router } = conversations(machine.account, join(scratch, "follow-correlation", "conversations.json"))
  const conversationId = randomUUID()
  await withHostClient("app", () => router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }]), false, randomUUID())
  machine.batch(machine.created[0]!, conversationId, 2, "running", { trace: "st-private-marker" })
  const trace = "st-" + randomUUID().slice(0, 13)
  machine.batch(machine.created[0]!, conversationId, 3, "running", { trace })
  await until("the traced batch heard", () => heard.length === 1)
  assert.equal(heard[0]!.fields?.trace, trace)
  assert.ok(!JSON.stringify(heard).includes(conversationId))
  assert.equal(heard[0]!.fields?.correlationId, undefined, "the start's correlation ID stays with the start")
})

test("a cloud app's view is asked passively at this Mac's preview of its port; asleep, it's said from what this Mac kept, the same after a restart, and a call waking the machine is told as it wakes", async () => {
  const machine = await cloudMachine()
  machine.app.view = { kind: "ready", project: "Hello-World", phase: "running", startedAt: 5, address: { host: "t.thread.localhost", port: 20000 }, processes: [{ name: "web", state: "running", port: 20000, memoryBytes: 1024 }], checks: [] }
  const passive: boolean[] = []
  const session = machine.account.session
  machine.account.session = () => {
    const opened = session()
    return { ...opened, call: (operation) => (operation.op === "host.thread-app" && passive.push(operation.passive === true), opened.call(operation)) }
  }
  const warned: string[] = []
  const stopHearing = followHostLog((line) => line.level !== "info" && warned.push(`${line.scope} ${line.message}`))
  after(stopHearing)
  const file = join(scratch, "app-view", "conversations.json")
  /** The Threads this host told its Fins' Apexes it heard awake (`Agents.cloudThreadAwake`). */
  const heardAwake: string[] = []
  const { router, events } = conversations(machine.account, file, undefined, undefined, undefined, { heardAwake: (thread) => heardAwake.push(thread) })
  const machineEvents = () => events.filter((event) => event.type === "cloud-machine").map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "cloud-machine" }>>(event.payload))
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
  const folder = (await router.folder(conversationId))!
  const look = async (from = folder) => {
    const answered = await from.call("mako:thread-app", [CLONE])
    assert.ok(answered !== "here")
    return AppAnswer.parse(decodeRuntimeValue(answered.value))
  }
  const view = await look()
  assert.ok(view.kind === "ready" && view.address)
  assert.equal(view.address.host, `${machine.created[0]}.cloud.localhost`, "the app at this Mac's preview of its port")
  assert.notEqual(view.address.port, 20000)
  assert.deepEqual(passive, [true], "a window's look, never a person's call")
  assert.deepEqual(machineEvents(), [], "an awake machine is never told of: nothing changed")

  // The machine goes to sleep: the look says so at once, from what this Mac kept, and wakes nothing.
  await machine.served.close()
  const wakesBeforeSleep = heardAwake.length
  const { result: asleep, waits: lookWaits } = await ranOut(() => look())
  assert.deepEqual(lookWaits, [], "answered at once, never waited out")
  const expected: ThreadAppView = {
    kind: "asleep",
    project: "Hello-World",
    where: "a cloud machine",
    last: { phase: "running", startedAt: 5, address: view.address, processes: [{ name: "web", state: "running", port: 20000 }] },
  }
  assert.deepEqual(asleep, expected, "its processes as they paused, without the memory a pause holds still, at the same preview")
  assert.deepEqual(passive, [true, true])
  assert.deepEqual(machineEvents().map((event) => [event.machine, event.conversations]), [["asleep", [conversationId]]], "windows hear it fell asleep once")
  await look()
  assert.equal(machineEvents().length, 1, "a look finding it still asleep says nothing new")
  assert.equal(warned.length, 0, `a look the cloud passed over as designed is no warning: ${warned.join("; ")}`)
  assert.equal(heardAwake.length, wakesBeforeSleep, "a machine found asleep is never heard awake")

  // A host that restarts meanwhile knows nothing in memory, and says the same from what was kept with the conversation.
  await until("the kept app written", () => existsSync(file) && readFileSync(file, "utf8").includes('"app"'))
  const restarted = conversations(machine.account, file)
  const again = (await restarted.router.folder(conversationId))!
  // Each host serves its own preview of the port, at a port of its own.
  const afterRestart = await look(again)
  assert.ok(afterRestart.kind === "asleep" && afterRestart.last?.address)
  assert.deepEqual(afterRestart, { ...expected, last: { ...expected.last, address: { host: view.address.host, port: afterRestart.last.address.port } } }, "live and after a restart, the same")

  // A call that needs the machine wakes it: windows hear it's waking, the look says so, and once it answered, it's awake.
  const reading = folder.call("mako:git-status", [])
  await until("waking told", () => machineEvents().at(-1)?.machine === "waking")
  assert.deepEqual(await look(), { ...expected, waking: true })
  await machine.wake()
  await reading
  await until("awake told", () => machineEvents().at(-1)?.machine === "awake")
  assert.deepEqual(machineEvents().map((event) => event.machine), ["asleep", "waking", "awake"])
  assert.ok(heardAwake.length > wakesBeforeSleep, "and its Fins' Apexes here hear that Thread awake, to ask a Fin there whose machine was found asleep")
  assert.equal(new Set(heardAwake).size, 1, "only that Thread")
  const awake = await look()
  assert.equal(awake.kind, "ready")
  // The stand-in gateway refuses what the cloud's would hold for the wake: a person's call refused is still a warning.
  assert.ok(warned.includes("gateway-client operation failed"), "only a passive look's refusal is quiet")
})


test("read retry is bounded, passive looks never retry, and a later refusal cannot make an uncertain write safe", async () => {
  for (const [channel, passive, count] of [
    ["mako:git-status", false, 2], ["mako:thread-watched", true, 1],
    ["mako:live-cancel", false, 1], ["mako:live-cancel-request", false, 1], ["mako:live-stop-agent", false, 1],
    ["mako:live-prompt", false, 1], ["mako:live-action", false, 1], ["mako:live-continue", false, 1],
  ] as const) {
    const attempts: number[] = []
    const send = async (attempt: number) => {
      attempts.push(attempt)
      throw new RuntimeDisconnectedError(true)
    }
    await assert.rejects(sendWithRepeats(channel, send, { conversationId: "cloud", passive }), (error: Error) =>
      error instanceof RuntimeDisconnectedError && error.conversationId === "cloud" && !(error instanceof OwnerUnavailableError))
    assert.equal(attempts.length, count, channel)
  }
  const send = async (attempt: number) => {
    if (attempt === 1) throw new RuntimeDisconnectedError(true)
    throw new OwnerUnavailableError(false)
  }
  await assert.rejects(sendWithRepeats("mako:live-prompt", send, { runtime: "other" }), (error: Error) =>
    error instanceof RuntimeDisconnectedError && error.unconfirmed && !(error instanceof OwnerUnavailableError))
})

test("a held cloud owner never retries or appears asleep, even on a passive read", async () => {
  const machine = await cloudMachine()
  const session = machine.account.session
  const attempts: string[] = []
  let outcome: "not-applied" | "unknown" = "not-applied"
  machine.account.session = () => {
    const opened = session()
    return { ...opened, call: async (operation, signal) => {
      if (operation.op === "host.live-start" || operation.op === "host.boot") return opened.call(operation, signal)
      attempts.push(operation.op)
      return { v: PROTOCOL_VERSION, id: operation.id, ok: false as const,
        problem: problem("owner-unavailable", "Any title", operation.correlationId, outcome, { status: 409 }) }
    } }
  }
  const { router } = conversations(machine.account, join(scratch, "held-owner", "conversations.json"))
  const id = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/someone/project", { conversationId: id, cloud: { repository: REPOSITORY } }])
  const folder = (await router.folder(id))!
  for (outcome of ["not-applied", "unknown"] as const) {
    const held = (error: Error) => error instanceof CloudRecoveryError && error.unconfirmed === (outcome === "unknown")
    await assert.rejects(folder.call("mako:thread-app", [CLONE]), held)
    await assert.rejects(folder.call("mako:git-status", []), held)
    await assert.rejects(router.route("mako:live-prompt", [id, randomUUID(), "fixture", [], undefined]), held)
    await assert.rejects(router.route("mako:live-cancel", [id]), held)
    await assert.rejects(router.route("mako:live-cancel-request", [id, randomUUID()]), held)
  }
  assert.equal(attempts.length, 10, "one attempt per explicit call")
})

test("overlapping cloud lookups share only identical current reads, and watching never wakes a Thread", async () => {
  const machine = await cloudMachine()
  const open = machine.account.session
  const calls: Array<{ op: string; passive: boolean }> = []
  const blocked = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let holdNext = false
  machine.account.session = () => {
    const session = open()
    return { ...session, call: async (operation, signal) => {
      calls.push({ op: operation.op, passive: !!operation.passive })
      if (holdNext) {
        holdNext = false
        blocked.resolve()
        await release.promise
      }
      return session.call(operation, signal)
    } }
  }
  const { router } = conversations(machine.account, join(scratch, "read-burst", "conversations.json"))
  const id = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/someone/project", { conversationId: id, cloud: { repository: REPOSITORY } }])
  const folder = (await router.folder(id))!
  calls.length = 0
  const git = () => folder.call("mako:git-status", [])
  const pull = () => folder.call("mako:pull-request", [])
  const read = () => router.route("mako:live-read", [id, { kind: "snapshot" }])
  const burst = () => Promise.all(Array.from({ length: 32 }, () => Promise.all([git(), pull(), read()])))
  const began = performance.now()
  const replies = await burst()
  console.log("96 overlapping cloud reads", calls.length, "gateway calls in", (performance.now() - began).toFixed(2), "ms")
  assert.equal(calls.length, 3)
  for (const reply of replies) assert.deepEqual(reply, replies[0])
  await burst()
  assert.equal(calls.length, 6, "no completed answer is cached")
  await Promise.all([git(), folder.call("mako:git-status", [], { passive: true }),
    router.route("mako:live-read", [id, { kind: "snapshot", epoch: "a" }]), read()])
  assert.equal(calls.length, 10, "different freshness and wake permissions are separate")
  for (const watching of [true, true, false]) await router.route("mako:thread-watched", [id, watching])
  assert.deepEqual(calls.slice(10).map(call => call.passive), [true, true, true], "renewals and releases are independent passive looks")
  holdNext = true
  const late = git()
  await blocked.promise
  await folder.call("mako:git-stage", [[]])
  await git()
  release.resolve()
  await late
  assert.equal(calls.slice(13).length, 3, "a read after a write cannot join the read before it")
})

test("a missing wake reply ends one read while the same socket keeps serving the Thread", async (t) => {
  const machine = await cloudMachine({ sockets: { heartbeatMs: 25_000 } })
  const { router, events } = conversations(machine.account, join(scratch, "held-read", "conversations.json"))
  const id = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/someone/project", { conversationId: id, cloud: { repository: REPOSITORY } }])
  const folder = (await router.folder(id))!
  await machine.served.close()
  const look = () => folder.call("mako:thread-app", [CLONE])
  await look()
  const network = machine.network!
  const opened = network.open()
  network.status.hold = true
  t.mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const read = folder.call("mako:git-status", [])
    await network.status.received.promise
    await look()
    const expired = assert.rejects(read, HostCallTimeoutError)
    t.mock.timers.tick(CLOUD_REPEAT_MS)
    await expired
    assert.equal(network.status.asked, 1)
    const states = events.filter(event => event.type === "cloud-machine")
      .map(event => decodeRuntimeEvent<Extract<HostEvent, { type: "cloud-machine" }>>(event.payload).machine)
    assert.deepEqual(states, ["asleep", "waking", "asleep"], "no stuck wake and no false confirmation")
  } finally {
    t.mock.timers.reset()
    network.status.hold = false
    network.status.release.resolve()
  }
  await machine.wake()
  const fresh = await folder.call("mako:git-status", [])
  assert.ok(fresh !== "here")
  assert.deepEqual(decodeRuntimeValue(fresh.value), { channel: "mako:git-status" })
  assert.equal(network.open(), opened)
})

test("a cloud machine woken by something this Mac didn't ask (another device, its own work) is heard awake from its Thread's events", async () => {
  const machine = await cloudMachine()
  const { router, events } = conversations(machine.account, join(scratch, "app-woken", "conversations.json"))
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId, cloud: { repository: REPOSITORY } }])
  const folder = (await router.folder(conversationId))!
  const threadId = machine.created[0]!
  await machine.served.close()
  const answered = await folder.call("mako:thread-app", [CLONE])
  assert.ok(answered !== "here")
  assert.equal(z.object({ kind: z.string() }).loose().parse(decodeRuntimeValue(answered.value)).kind, "asleep", "never seen awake here: asleep, with nothing kept")
  const told = () => events.filter((event) => event.type === "cloud-machine").map((event) => decodeRuntimeEvent<Extract<HostEvent, { type: "cloud-machine" }>>(event.payload).machine)
  assert.deepEqual(told(), ["asleep"])
  await machine.wake()
  machine.batch(threadId, conversationId, 2, "running")
  await until("awake told from its events", () => told().at(-1) === "awake")
})

test("in a Thread that moved to the cloud, a new tab and a fork start on its machine under the same Session IDs in both stores, so the way back carries them", async () => {
  const machine = await cloudMachine()
  const folder = join(scratch, "moved")
  await mkdir(folder, { recursive: true })
  let clock = 1_000
  const store = new ThreadStore(join(folder, "threads.sqlite"), { now: () => clock++, realPath: (path) => path })
  after(() => store.close())
  // A Thread of this Mac's, moved to a cloud Thread as `CloudMoves` leaves it: released here, the cloud's, followed.
  const moved = randomUUID()
  const placed = store.registerJournal({ conversationId: moved, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-0", path: "/codex/n-0.jsonl" }] }, store.person())
  const cloudThread = "t-00000000000000aa"
  await machine.account.createThread(cloudThread, REPOSITORY)
  const runtime = cloudRuntimeOf(cloudThread)
  const move = MoveIdSchema.parse(randomUUID())
  store.beginMove({ move, thread: placed.thread, target: { kind: "cloud", runtime }, actor: store.person() })
  const handoff = store.release({ operationId: randomUUID(), move, actor: store.person() })
  store.confirm({ operationId: randomUUID(), receipt: { move, owner: { kind: "cloud", runtime }, sessions: handoff.sessions.map((session) => ({ id: session.id, generation: session.generation + 1 })) }, actor: store.person() })
  let returning: Promise<void> | undefined
  const router = new CloudConversations({ heardAwake: () => {}, account: () => machine.account, file: join(folder, "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY, threads: () => store, returning: () => returning })
  after(() => router.dispose())
  await router.adopt({ conversationId: moved, threadId: cloudThread, harness: "codex", repository: REPOSITORY })
  router.started(moved, encodeRuntimeValue({ session: { id: moved, harness: "codex", cwd: CLONE, status: "ready", nativeId: "n-0" }, revision: 1, createdAt: 1 }))

  // A `+` tab: the Session the window made here is the cloud's, as its Thread is; its first send starts on the machine.
  const tab = store.createSession({ operationId: randomUUID(), thread: placed.thread, actor: store.person() })
  const execution = store.execution(tab.session)
  assert.deepEqual(execution?.state === "elsewhere" && execution.owner, { kind: "cloud", runtime })
  const conversation = randomUUID()
  const options = { conversationId: conversation, session: tab.session, worktree: true, threadPath: "/Users/me/x.jsonl", initialRequest: { id: "r-1", text: "hi", attachments: [] } }
  const started = await router.route("mako:live-start", ["claude", "/Users/me/project", options])
  assert.ok(started.handled, "a start in a Session of the cloud's goes to its machine")
  assert.equal(z.object({ elsewhere: z.string() }).loose().parse(decodeRuntimeValue(started.value)).elsewhere, "a cloud machine")
  const made = machine.calls.find((call) => call.channel === "mako:thread-create-session")
  assert.deepEqual(made?.args.slice(1), [placed.thread, tab.session], "the machine's store takes the tab's Session under the same ID")
  const start = machine.calls.findLast((call) => call.channel === "mako:live-start")
  assert.equal(start?.args[1], CLONE, "in the Thread's checkout there")
  const sent = z.object({ session: z.string() }).loose().parse(start?.args[2])
  assert.equal(sent.session, tab.session)
  for (const key of ["worktree", "threadPath", "cloud"]) assert.equal(key in sent, false, `${key} stays on this Mac`)
  assert.deepEqual(store.journalPlacement(conversation), { thread: placed.thread, session: tab.session }, "recorded here in its tab's Session")
  assert.ok(router.has(conversation))
  await router.route("mako:live-start", ["claude", "/Users/me/project", options])
  assert.deepEqual(store.journalPlacement(conversation), { thread: placed.thread, session: tab.session }, "a repeated start changes nothing")
  assert.equal(router.threadConversations(cloudThread).length, 2)

  // A fork: made on the machine, recorded here in the Session the machine's store gave it, beside its parent's.
  const forkId = randomUUID()
  const point = { kind: "run", requestId: randomUUID() }
  const forked = await router.route("mako:live-fork", [moved, { id: forkId, provider: "codex", point }])
  assert.ok(forked.handled)
  const forkSession = machine.forkSessions.get(forkId)
  assert.equal(forkSession, namedUuid(`mako cloud fork session\0${forkId}`), "the fork goes into a Session this Mac named, from the fork's ID")
  assert.deepEqual(store.journalPlacement(forkId), { thread: placed.thread, session: forkSession }, "the same Session ID in both stores")
  assert.equal(store.execution(SessionIdSchema.parse(forkSession))?.state, "elsewhere")
  assert.ok(router.has(forkId), "followed with the Thread's other conversations")
  // A machine on an older image names the Session itself: one of its own is filed as it says, and one the Thread already
  // has (its parent tab's, as was seen) is filed the same here, so the two stores agree and it comes back with the Thread.
  machine.filing.older = true
  const ownSession = randomUUID()
  assert.ok((await router.route("mako:live-fork", [moved, { id: ownSession, provider: "codex", point }])).handled)
  assert.deepEqual(store.journalPlacement(ownSession), { thread: placed.thread, session: machine.forkSessions.get(ownSession) }, "an older machine's own Session is filed as it says")
  machine.filing.into = tab.session
  const intoParent = randomUUID()
  assert.ok((await router.route("mako:live-fork", [conversation, { id: intoParent, provider: "claude", point }])).handled)
  assert.deepEqual(store.journalPlacement(intoParent), { thread: placed.thread, session: tab.session }, "in the Session the machine gave it")
  assert.ok(router.has(intoParent), "followed with the Thread's other conversations")
  machine.filing.into = undefined
  machine.filing.older = false
  await assert.rejects(router.route("mako:live-fork", [moved, { id: randomUUID(), provider: "codex", point, thread: "new" }]), /forks within its Thread there/)
  await assert.rejects(router.route("mako:live-fork", [moved, { id: randomUUID(), provider: "codex", point, worktree: true }]), /works in its machine's checkout/)

  // On its way back nothing runs the Thread, so it begins nothing more there: a start in it and a fork wait for the
  // return, then go where it runs after, here once it's back, never to the machine that gave it up.
  let back = () => {}
  returning = new Promise<void>((resolve) => (back = resolve))
  const late = store.createSession({ operationId: randomUUID(), thread: placed.thread, actor: store.person() })
  const sentBefore = machine.calls.length
  const lateStart = router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: randomUUID(), session: late.session }])
  const lateFork = router.route("mako:live-fork", [moved, { id: randomUUID(), provider: "codex", point }])

  // A Session that runs here is this Mac's to start, whatever else is coming back.
  const local = store.registerJournal({ conversationId: randomUUID(), createdAt: clock++, harness: "codex", bindings: [] }, store.person())
  assert.equal((await router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: randomUUID(), session: local.session }])).handled, false)
  // Back, as `CloudReturns` brings it: this Mac's store claims it, each conversation is answered here again, and the return is over.
  claimBack(store, placed.thread, runtime, clock++)
  assert.deepEqual(await router.releaseThread(cloudThread), [moved, conversation, forkId, ownSession, intoParent], "coming back, each is answered here again")
  returning = undefined
  back()
  assert.deepEqual([(await lateStart).handled, (await lateFork).handled], [false, false], "both answered here, where the Thread runs now")
  assert.equal(machine.calls.length, sentBefore, "nothing went to the machine on the way back")
  assert.equal(router.has(conversation), false)

  // A store takes a Session under the ID its Thread's other place gave it (as the machine's does), once.
  const given = SessionIdSchema.parse(randomUUID())
  const operationId = randomUUID()
  assert.equal(store.createSession({ operationId, thread: placed.thread, actor: store.person(), session: given }).session, given)
  assert.equal(store.createSession({ operationId, thread: placed.thread, actor: store.person(), session: given }).session, given, "asked again, the same")
  assert.throws(() => store.createSession({ operationId: randomUUID(), thread: placed.thread, actor: store.person(), session: given }), /exists here already/)
})

test("every Session the account lists is listed here, unopened and waking nothing: another device's cloud conversations and its own; each changes and leaves as the list does, and opened it's answered and followed where it runs", async () => {
  const machine = await cloudMachine()
  const theirs = "t-00000000000000aa"
  await machine.account.createThread(theirs, REPOSITORY)
  const myDevice = await machine.account.deviceId()
  const studio = "9c1f4a2e-5b6d-4e8f-a1b2-c3d4e5f60718"
  // The Studio's own runtime, as the cloud reaches it: its calls answered there, its conversations streamed while watched.
  const studioCalls: string[] = []
  const captures: unknown[][] = []
  const watched: string[][] = []
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${studio}`,
    build: "test",
    invoke: async (channel, args) => {
      studioCalls.push(channel)
      if (channel === "mako:live-capture") {
        captures.push([...args])
        // A capture takes the Studio a moment: a second open meanwhile waits for it.
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return JSON.stringify({ channel })
    },
    watch: (conversations) => watched.push([...conversations]),
  })
  after(() => studioRuntime.close())
  const cloudConversation = randomUUID()
  const studioConversation = randomUUID()
  const row = (conversation: string, runsOn: ListedSession["runsOn"], state: ListedState, extra: Partial<ListedSession> = {}): ListedSession => ({
    session: randomUUIDFor(conversation),
    thread: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40",
    conversation,
    harness: "claude",
    title: "Retry the webhooks",
    state,
    folder: CLONE,
    createdAt: "2026-10-24T20:00:00.000Z",
    activityAt: "2026-10-24T20:00:00.000Z",
    generation: 1,
    runsOn,
    listedAt: "2026-10-24T20:00:01.000Z",
    ...extra,
  })
  const inCloud = (state: ListedState, extra: Partial<ListedSession> = {}) => row(cloudConversation, { kind: "cloud", threadId: theirs }, state, extra)
  const onStudio = (state: ListedState, extra: Partial<ListedSession> = {}) => row(studioConversation, { kind: "device", deviceId: studio }, state, { thread: studioConversation, ...extra })
  const mine = row(randomUUID(), { kind: "device", deviceId: myDevice! }, "working")
  const listeners = new Set<(heard: AccountListHeard | "account-changed") => void>()
  const oldTab = row(randomUUID(), mine.runsOn, "idle", { thread: studioConversation, activityAt: "2026-10-20T20:00:00.000Z" })
  let answer: SessionListings = { sessions: [inCloud("working"), onStudio("waiting", { waitingOn: "Approve: npm test", workStatus: "done", workStatusAt: 123 }), mine, oldTab], seq: 4 }
  let reads = 0
  machine.account.sessionListings = async () => (reads++, answer)
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
  machine.account.onThreadListings = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const say = (heard: AccountListHeard | "account-changed") => {
    for (const listener of listeners) listener(heard)
  }
  const file = join(scratch, "listed", "conversations.json")
  const { router, events, archived } = conversations(machine.account, file)
  await router.start()
  const shown = (id: string) => router.summaries().find((summary) => summary.session.id === id)
  await until("the list read and listed here", () => shown(cloudConversation) !== undefined && shown(studioConversation) !== undefined)
  // Which cloud Thread a row's archive is the cloud's to keep, and which the Studio's: never this Mac's.
  assert.equal(await router.cloudThreadOf({ conversationId: cloudConversation }), theirs)
  assert.equal(await router.cloudThreadOf({ sessionId: inCloud("idle").session }), theirs, "by its Session too")
  assert.equal(await router.cloudThreadOf({ conversationId: studioConversation }), undefined)
  assert.equal(await router.archiveOnOwner(cloudConversation, { id: randomUUID(), archived: true }), false, "a cloud Thread's archive isn't a device's")
  assert.equal(await router.archiveOnOwner(studioConversation, { id: randomUUID(), archived: true }), true)
  assert.deepEqual(studioCalls, ["mako:thread-archive"], "the Studio's Session is archived by the Studio, its owner")
  studioCalls.length = 0
  assert.equal(shown(mine.conversation), undefined, "this Mac's own Sessions are its own")
  assert.deepEqual([shown(cloudConversation)?.session.status, shown(cloudConversation)?.elsewhere], ["running", "a cloud machine"])
  assert.deepEqual([shown(studioConversation)?.elsewhere, shown(studioConversation)?.waitingOn], ["Studio", "Approve: npm test"], "where it runs, by name, and what it waits on")
  assert.equal(shown(studioConversation)?.sessionId, onStudio("idle").session, "filed under its own Session")
  const told = (type: string) => events.filter((event) => event.type === type).map((event) => JSON.parse(event.payload))
  assert.equal(told("live-listed").length, 1, "windows list them as they list one at boot")
  assert.equal(told("live-listed")[0].summaries.some((summary: LiveSummary) => summary.attention), false, "the first listing is where things stand: nothing is announced")
  assert.equal(shown(studioConversation)?.waitingFor, "approval", "what it waits for, read once by the account's rule")
  assert.deepEqual([machine.calls.length, studioCalls.length], [0, 0], "listing them called nothing anywhere")

  await assert.rejects(router.route("mako:thread-mark", [randomUUID(), mine.thread, { status: "done" }]), /current computer/, "a local and cloud Session cannot choose an owner by activity")
  await assert.rejects(router.route("mako:thread-mark", [randomUUID(), studioConversation, { status: "done" }]), /current computer/, "an older local tab must not silently take a Studio Thread")
  assert.equal(router.listedMarks().length, 0, "conflicting ownership masks both reports")
  say({ seq: 5, event: { type: "sessions-unlisted", sessions: [oldTab.session] } })
  assert.equal(router.listedMarks().find(mark => mark.thread === studioConversation)?.status, "done")
  assert.equal(told("thread-marks").at(-1).marks[0].status, "done", "open windows hear the same mark")
  const change = [randomUUID(), studioConversation, { status: null }]
  assert.ok((await router.route("mako:thread-mark", change)).handled)
  assert.deepEqual(studioCalls, ["mako:thread-mark"], "Reopen goes to the owner without opening a Session")
  studioCalls.length = 0
  assert.equal((await router.route("mako:thread-mark", change, true)).handled, false, "a local-only call stays local")

  // A rail menu can ask the owner about a Session before anyone opens its transcript.
  assert.ok((await router.route("mako:thread-controls", [{ kind: "live", id: studioConversation }])).handled)
  assert.deepEqual(studioCalls, ["mako:thread-controls"])
  studioCalls.length = 0
  assert.equal(watched.flat().includes(studioConversation), false, "opening the menu leaves updates and attention to the list")

  say({ seq: 5, event: { type: "sessions-listed", sessions: [inCloud("idle")] } })
  assert.equal(shown(cloudConversation)?.session.status, "running", "a change from before the list read changes nothing")
  say({ seq: 6, event: { type: "sessions-listed", sessions: [onStudio("idle", { title: "Retry the webhooks with backoff" })] } })
  assert.deepEqual([shown(studioConversation)?.session.status, shown(studioConversation)?.waitingOn, shown(studioConversation)?.session.title], ["ready", undefined, "Retry the webhooks with backoff"])
  assert.deepEqual(router.listedMarks([{ thread: studioConversation, status: "done", statusAt: 1, by: "person", unreadAt: null }]), [], "an owner clear masks an old local Done on reload")
  assert.equal(router.listedMarks().length, 0)
  assert.equal(told("thread-marks").at(-1).marks[0].status, null, "the owner cleared Done")
  const finished = told("live-listed").at(-1).summaries.find((summary: LiveSummary) => summary.session.id === studioConversation)
  assert.deepEqual(finished?.attention, { kind: "finished", key: attentionKey(onStudio("idle")) }, "the Studio's turn ended: what the account would tell the phone, under its key")
  assert.equal(shown(studioConversation)?.attention, undefined, "said on that listing alone, so a window reloaded since never hears it again")
  const before = told("live-listed").length
  const tidy = { thread: studioConversation, id: randomUUID(), activity: 100, createdAt: 200, reason: "The requested answer was delivered." } as const
  say({ seq: 7, event: { type: "sessions-listed", sessions: [onStudio("idle", { tidy, title: "Retry the webhooks with backoff", listedAt: "2026-10-24T21:00:00.000Z" })] } })
  assert.deepEqual(router.listedMarks()[0]?.tidy, tidy)
  assert.deepEqual(told("thread-marks").at(-1).marks[0].tidy, tidy)
  const review = { review: { id: tidy.id, action: "approve" } }
  assert.ok((await router.route("mako:thread-mark", [randomUUID(), studioConversation, review])).handled)
  assert.deepEqual(studioCalls, ["mako:thread-mark"])
  studioCalls.length = 0
  assert.equal(told("live-listed").length, before, "a proposal updates the marks alone")
  const remembered = await readFile(file, "utf8").catch(() => "{\"conversations\":[]}")
  assert.equal(JSON.parse(remembered).conversations.length, 0, "listed ones aren't remembered; the list says them again")

  // Opened on the Studio: answered there, and its live updates arrive while it's watched, and stop after.
  const opened = await router.route("mako:live-snapshot", [studioConversation])
  assert.ok(opened.handled)
  assert.deepEqual(studioCalls, ["mako:live-snapshot"], "answered by the Studio, where it runs")
  await until("the Studio told it's watched", () => watched.at(-1)?.includes(studioConversation) === true)
  // SAFETY: a batch as the Studio's live driver sends it, filled only as far as the router and summary read it.
  studioRuntime.live(studioConversation, Payload.encoded(runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: studioConversation, revision: 3, updates: [] } } as never)).slice(0, -1)))
  await until("its batch relayed", () => events.some((event) => event.conversation === studioConversation))

  // A session the Studio's terminal runs, which Mako there hasn't opened: listed like the rest, opened there first.
  const terminalConversation = randomUUID()
  const terminalPath = "/Users/ana/.claude/projects/-Users-ana-api/0b7e.jsonl"
  const inTerminal = row(terminalConversation, { kind: "device", deviceId: studio }, "waiting", { waitingOn: "Approve: rm -rf dist", nativeId: "0b7e", capture: { path: terminalPath } })
  say({ seq: 8, event: { type: "sessions-listed", sessions: [inTerminal, onStudio("idle", { project: { folder: "/Users/someone/renamed" } })] } })
  assert.equal(shown(studioConversation)?.rail?.project?.folder, "/Users/someone/renamed", "a correction from the account reaches an open Session even when its title stays put")
  await until("the terminal's session listed", () => shown(terminalConversation) !== undefined)
  assert.deepEqual([shown(terminalConversation)?.elsewhere, shown(terminalConversation)?.waitingOn], ["Studio", "Approve: rm -rf dist"])
  assert.equal(captures.length, 0, "listing it opens nothing on the Studio")
  studioCalls.length = 0
  const [first, second] = await Promise.all([router.route("mako:live-snapshot", [terminalConversation]), router.route("mako:live-read", [terminalConversation])])
  assert.ok(first.handled && second.handled)
  assert.deepEqual(captures, [[terminalConversation, terminalPath]], "opened on the Studio once, as the conversation the list named, by the path the Studio reads it at")
  assert.equal(studioCalls[0], "mako:live-capture", "before anything else is asked of it")
  await router.route("mako:live-snapshot", [terminalConversation])
  assert.equal(captures.length, 1, "and not again")

  // Opened in the cloud: answered on its machine, followed from the stream's head.
  machine.batch(theirs, cloudConversation, 1, "running")
  assert.ok((await router.route("mako:live-snapshot", [cloudConversation])).handled)
  assert.ok(machine.calls.some((call) => call.channel === "mako:live-snapshot"))
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(events.filter((event) => event.conversation === cloudConversation).length, 0, "the batch from before it was opened isn't replayed")
  machine.batch(theirs, cloudConversation, 2, "ready")
  await until("its next batch relayed", () => events.some((event) => event.conversation === cloudConversation))

  // The Thread is renamed on the Studio while a window here follows its conversation: the batches never carry the
  // Thread's name, so the list's word on it reaches the window, the rest of what it shows left as the batches said it.
  const followedBefore = shown(studioConversation)
  say({ seq: 9, event: { type: "sessions-listed", sessions: [onStudio("idle", { title: "Retry the webhooks with backoff", threadTitle: "Webhook retries" })] } })
  assert.equal(shown(studioConversation)?.threadTitle, "Webhook retries", "a followed conversation's Thread is named as the list says")
  assert.deepEqual(told("live-listed").at(-1)?.summaries.map((summary: { session: { id: string }; threadTitle?: string }) => [summary.session.id, summary.threadTitle]), [[studioConversation, "Webhook retries"]], "and windows are told")
  assert.deepEqual(shown(studioConversation)?.session, followedBefore?.session, "what its batches said stands")
  assert.equal(told("live-listed").at(-1)?.summaries[0]?.railOnly, true, "only this event updates the rail")
  assert.equal(Object.hasOwn(shown(studioConversation)!, "railOnly"), false, "another window still needs a full listing")

  // The Studio's Session moved to the cloud: it leaves the Studio, and is listed where it runs now.
  say({ seq: 10, event: { type: "sessions-listed", sessions: [row(studioConversation, { kind: "cloud", threadId: theirs }, "idle", { generation: 3, session: onStudio("idle").session })] } })
  assert.equal(told("live-unlisted").length, 0, "a move is never told as leaving")
  assert.equal(shown(studioConversation)?.elsewhere, "a cloud machine", "it's listed where it runs now")
  assert.equal(told("live-listed").at(-1)?.summaries[0]?.elsewhere, "a cloud machine")
  await until("the Studio no longer watched for it", () => watched.at(-1)?.includes(studioConversation) === false)
  assert.deepEqual(watched.at(-1), [terminalConversation], "the terminal's, opened, still is")

  // Archived by its person on another device: its Sessions leave the list, and it's kept with the archived ones, at rest,
  // still named by its cloud Thread, and the host is told so (what every window shows as archived).
  say({ seq: 11, event: { type: "sessions-unlisted", sessions: [inCloud("idle").session] } })
  say({ seq: 12, event: { type: "thread-archived", thread: { thread: theirs, move: randomUUID(), archivedAt: "2026-10-27T10:00:00.000Z", sessions: [inCloud("working")] } } })
  await until("the host told it's archived", () => archived.at(-1)?.includes(theirs) === true)
  assert.deepEqual([shown(cloudConversation)?.session.status, shown(cloudConversation)?.elsewhere], ["ready", "a cloud machine"], "with the archived ones, at rest")
  assert.equal(await router.cloudThreadOf({ conversationId: cloudConversation }), theirs, "restoring it finds its cloud Thread")
  assert.equal(router.archiveOf(theirs)?.thread, theirs)
  say({ seq: 13, event: { type: "thread-unarchived", thread: theirs } })
  await until("the host told it's back", () => archived.at(-1)?.includes(theirs) === false)
  assert.equal(shown(cloudConversation), undefined, "taken back by its Mac, which lists it as its own")
  assert.equal((await router.route("mako:live-snapshot", [cloudConversation])).handled, false, "no longer answered here")

  // An open window had a local Done. Its new owner has never listed any mark for it.
  const local = row(randomUUID(), mine.runsOn, "idle", { thread: randomUUID() })
  say({ seq: 14, event: { type: "sessions-listed", sessions: [local] } })
  const previous = { thread: local.thread, status: "done" as const, statusAt: 12, by: "person" as const, unreadAt: null }
  assert.ok(router.listedMarks([previous]).includes(previous))
  const count = told("thread-marks").length
  const transferred = { ...local, runsOn: onStudio("idle").runsOn, generation: 3 }
  say({ seq: 15, event: { type: "sessions-listed", sessions: [transferred] } })
  assert.deepEqual(told("thread-marks").slice(count).flatMap(event => event.marks), [
    { thread: local.thread, status: null, statusAt: null, by: null, unreadAt: null },
  ], "the first remote clear reaches an already open window")
  assert.deepEqual(router.listedMarks([previous]), [], "a new window agrees")
  const early = row(randomUUID(), transferred.runsOn, "idle", { thread: randomUUID() })
  const bootMark = { ...previous, thread: early.thread }
  assert.ok(router.listedMarks([bootMark]).includes(bootMark))
  say({ seq: 16, event: { type: "sessions-listed", sessions: [early] } })
  assert.equal(told("thread-marks").at(-1).marks[0].thread, early.thread, "the local snapshot preceded the listing")
  assert.equal(told("thread-marks").at(-1).marks[0].status, null)

  // Another account: whatever the last one listed is gone, and the new account's list is read.
  answer = { sessions: [inCloud("idle")], seq: 1 }
  const reading = reads
  say("account-changed")
  await until("the new account's list read", () => reads > reading && shown(cloudConversation) !== undefined && shown(studioConversation) === undefined)
})

test("an open window follows persisted marks across listing gaps, cancelled moves and late remote removals", async () => {
  const { account } = await cloudMachine()
  const current = randomUUID()
  const other = randomUUID()
  const store = new ThreadStore(join(scratch, current + ".sqlite"), { now: Date.now, realPath: path => path })
  after(() => store.close())
  const conversation = randomUUID()
  const actor = store.person()
  const placed = store.registerJournal({ conversationId: conversation, createdAt: Date.now(), harness: "codex",
    bindings: [{ provider: "codex", nativeId: conversation, path: CLONE + "/" + conversation }] }, actor)
  const now = new Date().toISOString()
  const local: ListedSession = { ...placed, conversation, harness: "codex", state: "idle", generation: 1,
    runsOn: { kind: "device", deviceId: current }, createdAt: now, activityAt: now, listedAt: now }
  const remote: ListedSession = { ...local, conversation: randomUUID(), session: randomUUID(), runsOn: { kind: "device", deviceId: other } }
  let say: ((heard: AccountListHeard) => void) | undefined
  let seq = 1
  const { router, events } = conversations({
    ...account, deviceId: async () => current, cloudBlocked: async () => "no-cloud",
    devices: async () => ({ current, devices: [current, other].map(id => ({ id, name: "Desktop", kind: "desktop" })) }),
    sessionListings: async () => ({ sessions: [local], seq }),
    onThreadListings: listener => { say = listener; return () => {} },
  }, join(scratch, current, "conversations.json"), undefined, undefined, undefined, { threads: () => store })
  await router.start()
  await until("local placement listed", () => [...router.listedRows()].length === 1)
  const fresh = () => router.listedMarks(store.marks()).find(mark => mark.thread === placed.thread)?.status ?? null
  const mark = (status: "done" | "in-review") => store.markThread({ operationId: randomUUID(), thread: placed.thread, change: { status }, actor }).status
  let shown = mark("done")
  const delta = (event: AccountListHeard["event"], reason: string) => {
    const start = events.length
    say!({ seq: ++seq, event })
    for (const heard of events.slice(start)) if (heard.type === "thread-marks") {
      for (const entry of JSON.parse(heard.payload).marks) if (entry.thread === placed.thread) shown = entry.status
    }
    // Reading a new window during the gap itself would tell the router about an unplaced mark.
    assert.equal(shown, event.type === "sessions-unlisted" ? store.markEntry(placed.thread)?.status ?? null : fresh(), reason)
  }
  delta({ type: "sessions-unlisted", sessions: [local.session] }, "the local mark survives a gap")
  delta({ type: "sessions-listed", sessions: [remote] }, "an unmarked remote owner clears it after the gap")
  assert.equal(shown, null)
  delta({ type: "sessions-listed", sessions: [{ ...remote, workStatus: "done", workStatusAt: 42 }] }, "the remote mark arrives")
  assert.equal(shown, "done")
  shown = mark("in-review")
  delta({ type: "sessions-unlisted", sessions: [remote.session] }, "late removal cannot erase a newer local mark")
  assert.equal(shown, "in-review")
  delta({ type: "sessions-listed", sessions: [local] }, "local placement restored")
  shown = mark("done")
  for (const split of [false, true]) {
    const move = MoveIdSchema.parse(randomUUID())
    store.beginMove({ move, thread: placed.thread, target: { kind: "cloud", runtime: cloudRuntimeOf("t-00000000000000ac") }, actor })
    delta({ type: "sessions-listed", sessions: [{ ...local, state: "moving" }] }, "a moving Thread hides its mark")
    assert.equal(shown, null)
    if (split) delta({ type: "sessions-unlisted", sessions: [local.session] }, "a withdrawal during the move still hides the mark")
    store.cancelMove({ move, operationId: randomUUID(), actor })
    delta({ type: "sessions-listed", sessions: [local] }, "cancel restores the existing mark without another edit")
    assert.equal(shown, "done")
  }
})

test("a Thread this Mac moved to the cloud that another device took from there: its store records it as that device's, once, and it's listed as that device's", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const studio = "8e4b1f20-6a7c-4d9e-b0f1-2c3d4e5f6a7c"
  const folder = join(scratch, "taken")
  await mkdir(folder, { recursive: true })
  let clock = 1_000
  const store = new ThreadStore(join(folder, "threads.sqlite"), { now: () => clock++, realPath: (path) => path })
  after(() => store.close())
  // This Mac's Thread, moved to a cloud Thread as `CloudMoves` leaves it, and followed here as this Mac's own there.
  const moved = randomUUID()
  const placed = store.registerJournal({ conversationId: moved, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-0", path: "/codex/n-0.jsonl" }] }, store.person())
  const cloudThread = "t-00000000000000ac"
  await machine.account.createThread(cloudThread, REPOSITORY)
  const runtime = cloudRuntimeOf(cloudThread)
  const move = MoveIdSchema.parse(randomUUID())
  store.beginMove({ move, thread: placed.thread, target: { kind: "cloud", runtime }, actor: store.person() })
  const handoff = store.release({ operationId: randomUUID(), move, actor: store.person() })
  store.confirm({ operationId: randomUUID(), receipt: { move, owner: { kind: "cloud", runtime }, sessions: handoff.sessions.map((session) => ({ id: session.id, generation: session.generation + 1 })) }, actor: store.person() })
  const before = store.execution(placed.session)!.generation
  // The Studio took it from the cloud while this Mac slept: the account lists it there, past what this Mac knew.
  const row: ListedSession = {
    session: placed.session, thread: placed.thread, conversation: moved, harness: "codex", title: "Fix the greeting", state: "idle", folder: CLONE,
    createdAt: "2026-12-06T07:20:00.000Z", activityAt: "2026-12-06T07:20:00.000Z", generation: before + 3, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-12-06T07:20:01.000Z",
  }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
  machine.account.onThreadListings = () => () => {}
  const router = new CloudConversations({ heardAwake: () => {}, account: () => machine.account, file: join(folder, "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY, threads: () => store })
  after(() => router.dispose())
  await router.adopt({ conversationId: moved, threadId: cloudThread, harness: "codex", repository: REPOSITORY })
  await router.start()
  const shown = () => router.summaries().find((summary) => summary.session.id === moved)
  await until("listed as the Studio's", () => shown()?.elsewhere === "Studio")
  const execution = store.execution(placed.session)
  assert.deepEqual(execution?.state === "elsewhere" && [execution.owner, execution.generation], [{ kind: "device", device: studio }, before + 3], "its store follows it as the Studio's")
  assert.equal(await router.cloudThreadOf({ conversationId: moved }), undefined, "no longer this Mac's in the cloud")
  assert.equal(store.movedOn({ from: { kind: "cloud", runtime }, to: { kind: "device", device: DeviceIdSchema.parse(studio) }, sessions: [{ id: placed.session, generation: before + 3 }], actor: store.person() }), 0, "recorded once")
})

test("a second Mako on this Mac, which lists this Mac's own sessions as its own, adds no rows here; another device's rows say its name once it's heard of, and their Thread's name", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  // Another profile on this Mac, reading the same harness stores, and the Studio, a Mac enrolled after the list was read.
  const profile = "2d7c5e10-4f3a-4b6e-9c8d-1a2b3c4d5e6f"
  const studio = "8e4b1f20-6a7c-4d9e-b0f1-2c3d4e5f6a7b"
  const folder = "/Users/ana/api"
  const row = (runsOn: ListedSession["runsOn"], extra: Partial<ListedSession> = {}): ListedSession => ({
    session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness: "claude", title: "Retry the webhooks", state: "idle", folder,
    createdAt: "2026-10-27T07:20:00.000Z", activityAt: "2026-10-27T07:20:00.000Z", generation: 1, runsOn, listedAt: "2026-10-27T07:20:01.000Z", ...extra,
  })
  // The profile's catalog found a terminal's session in the stores this Mac reads too, and a conversation it opened
  // wrote its session there as well: this Mac keeps both, in the same folder, under Sessions of its own.
  const terminal = row({ kind: "device", deviceId: profile }, { nativeId: "0b7e", capture: { path: "/Users/ana/.claude/projects/-Users-ana-api/0b7e.jsonl" } })
  const opened = row({ kind: "device", deviceId: profile }, { harness: "cursor", nativeId: "4c1d" })
  // A session of the same harness and ID in another folder is another computer's own.
  const same = row({ kind: "device", deviceId: profile }, { nativeId: "0b7e", folder: "/Users/bo/api" })
  // The Studio's Thread, two Sessions under the name it was given there.
  const studioThread = randomUUID()
  const onStudio = [row({ kind: "device", deviceId: studio }, { thread: studioThread, threadTitle: "Webhook retries", nativeId: "9f2a" }), row({ kind: "device", deviceId: studio }, { thread: studioThread, threadTitle: "Webhook retries", harness: "codex" })]
  // A Session that moved to a cloud machine runs there, whatever copy of its session is left on this Mac.
  const inCloud = row({ kind: "cloud", threadId: "t-00000000000000ab" }, { nativeId: "0b7e" })
  const kept = new Set([`claude\n0b7e\n${folder}`, `cursor\n4c1d\n${folder}`])
  machine.account.sessionListings = async () => ({ sessions: [terminal, opened, same, ...onStudio, inCloud], seq: 1 })
  let deviceReads = 0
  machine.account.devices = async () => ({ devices: [{ id: profile, name: "Ana's MacBook Pro (2)" }, ...(deviceReads++ ? [{ id: studio, name: "Studio" }] : [])], current: myDevice! })
  machine.account.onThreadListings = () => () => {}
  const events: RuntimeEvent[] = []
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => machine.account, file: join(testScratch("mako-listed-here-"), "conversations.json"), emit: (event) => events.push(event), repositoryOf: async () => REPOSITORY,
    keepsNative: (harness, nativeId, at) => kept.has(`${harness}\n${nativeId}\n${at}`),
    nativeChangedMs: 0,
  })
  after(() => router.dispose())
  await router.start()
  const shown = (id: string) => router.summaries().find((summary) => summary.session.id === id)
  await until("the list read and listed here", () => shown(inCloud.conversation) !== undefined)
  assert.equal(shown(terminal.conversation), undefined, "a session this Mac keeps is listed once, as this Mac's")
  assert.equal(shown(opened.conversation), undefined, "a conversation the other profile opened too")
  assert.equal(shown(same.conversation)?.elsewhere, "Ana's MacBook Pro (2)", "the same ID in another folder is that computer's own")
  assert.equal(shown(inCloud.conversation)?.elsewhere, "a cloud machine")
  await until("the Studio named, its devices read again", () => shown(onStudio[0]!.conversation)?.elsewhere === "Studio")
  assert.equal(deviceReads, 2, "read again once, for the device it hadn't heard of")
  assert.deepEqual(onStudio.map((each) => [shown(each.conversation)?.elsewhere, shown(each.conversation)?.threadId, shown(each.conversation)?.threadTitle]), [["Studio", studioThread, "Webhook retries"], ["Studio", studioThread, "Webhook retries"]], "both filed under the Studio's Thread, by its name")

  // The session leaves this Mac's stores (its harness deleted it here): the other profile's row is listed.
  kept.delete(`cursor\n4c1d\n${folder}`)
  router.nativeChanged()
  await until("looked at again", () => shown(opened.conversation)?.elsewhere === "Ana's MacBook Pro (2)")
  assert.equal(shown(terminal.conversation), undefined)
})

test("the account's rows for sessions this Mac may keep wait for its catalog, a lost catalog takes none away, and a burst of its writes is one look at the rows they name", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const profile = "2d7c5e10-4f3a-4b6e-9c8d-1a2b3c4d5e6f"
  const folder = "/Users/ana/api"
  const row = (runsOn: ListedSession["runsOn"], extra: Partial<ListedSession> = {}): ListedSession => ({
    session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness: "claude", title: "Retry the webhooks", state: "idle", folder,
    createdAt: "2026-10-27T07:20:00.000Z", activityAt: "2026-10-27T07:20:00.000Z", generation: 1, runsOn, listedAt: "2026-10-27T07:20:01.000Z", ...extra,
  })
  // The other profile's rows: one for a session this Mac's stores keep, one for a session they don't; and a cloud row.
  const terminal = row({ kind: "device", deviceId: profile }, { nativeId: "0b7e" })
  const theirs = row({ kind: "device", deviceId: profile }, { nativeId: "9f2a" })
  const inCloud = row({ kind: "cloud", threadId: "t-00000000000000ad" })
  machine.account.sessionListings = async () => ({ sessions: [terminal, theirs, inCloud], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: profile, name: "Ana's MacBook Pro (2)" }], current: myDevice! })
  machine.account.onThreadListings = () => () => {}
  // This Mac's catalog, not read yet: it can't say what the stores keep.
  let ready = false
  const kept = new Set([`claude\n0b7e\n${folder}`])
  let asked = 0
  const events: RuntimeEvent[] = []
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => machine.account, file: join(testScratch("mako-keeps-"), "conversations.json"), emit: (event) => events.push(event), repositoryOf: async () => REPOSITORY,
    keepsNative: (harness, nativeId, at) => {
      asked += 1
      return ready ? kept.has(`${harness}\n${nativeId}\n${at}`) : undefined
    },
    nativeChangedMs: 20,
  })
  after(() => router.dispose())
  await router.start()
  const shown = (each: ListedSession) => router.summaries().find((summary) => summary.session.id === each.conversation)
  await until("the list read", () => shown(inCloud) !== undefined)
  assert.equal(shown(terminal), undefined, "a row this Mac may keep isn't listed while its catalog can't say")
  assert.equal(shown(theirs), undefined, "nor one it may not: it isn't listed and then taken away")

  ready = true
  router.nativeChanged()
  await until("the catalog read, the rows looked at", () => shown(theirs) !== undefined)
  assert.equal(shown(terminal), undefined, "the session this Mac keeps is listed once, as this Mac's")

  // A session at work writes over and over: a hundred writes are one look, at the rows that name its session alone.
  const listedBefore = events.filter((event) => event.type === "live-listed").length
  asked = 0
  for (let write = 0; write < 100; write++) router.nativeChanged([{ harness: "codex", nativeId: "a-session-no-row-names" }])
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(asked, 0, "no row names it: nothing is looked at")
  kept.delete(`claude\n0b7e\n${folder}`)
  for (let write = 0; write < 100; write++) router.nativeChanged([{ harness: "claude", nativeId: "0b7e" }])
  await until("the session left this Mac's stores: the other profile's row is listed", () => shown(terminal) !== undefined)
  assert.equal(asked, 1, "one look, at the one row that names it")
  assert.equal(events.filter((event) => event.type === "live-listed").length, listedBefore + 1)

  // The catalog's reader is lost and read again: until it's back, the rows stay as they are.
  ready = false
  router.nativeChanged()
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.ok(shown(terminal) && shown(theirs), "a catalog being read again says nothing of what the stores keep")
  assert.equal(events.filter((event) => event.type === "live-unlisted").length, 0, "nothing unlisted")
})

test("an account event is looked at for the rows it names alone: one Session's change among many asks of that row only, a Session that left goes, and a device going quiet looks at every row", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const studio = "8e4b1f20-6a7c-4d9e-b0f1-2c3d4e5f6a7b"
  const row = (n: number, extra: Partial<ListedSession> = {}): ListedSession => ({
    session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness: "claude", title: `Session ${n}`, state: "idle", folder: "/Users/ana/api", nativeId: `n-${n}`,
    createdAt: "2026-10-27T07:20:00.000Z", activityAt: "2026-10-27T07:20:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-27T07:20:01.000Z", ...extra,
  })
  const rows = Array.from({ length: 20 }, (_, n) => row(n))
  machine.account.sessionListings = async () => ({ sessions: rows, seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
  let say: ((heard: AccountListHeard | "account-changed") => void) | undefined
  machine.account.onThreadListings = (listener) => {
    say = listener
    return () => {}
  }
  // Each row of another device is asked whether this Mac keeps its session: what a look at a row costs.
  let asked = 0
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => machine.account, file: join(testScratch("mako-named-"), "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY,
    keepsNative: () => (asked++, false),
    nativeChangedMs: 0,
  })
  after(() => router.dispose())
  await router.start()
  const shown = (each: ListedSession) => router.summaries().find((summary) => summary.session.id === each.conversation)
  await until("the list read and listed here", () => rows.every((each) => shown(each) !== undefined))
  asked = 0
  say?.({ seq: 2, event: { type: "sessions-listed", sessions: [{ ...rows[3]!, state: "working" }] } })
  assert.equal(shown(rows[3]!)?.session.status, "running", "the change is listed at once")
  assert.equal(asked, 1, "one row named, one row looked at")
  say?.({ seq: 3, event: { type: "sessions-unlisted", sessions: [rows[5]!.session] } })
  assert.equal(shown(rows[5]!), undefined, "a Session that left the list goes")
  assert.equal(asked, 1, "and nothing else is looked at for it")
  say?.({ seq: 4, event: { type: "device-quiet", deviceId: studio, since: "2026-10-27T07:25:00.000Z" } })
  assert.equal(asked, 1 + rows.length - 1, "a device going quiet may change any of its rows: every one is looked at")
  assert.equal(shown(rows[3]!)?.session.status, "ready", "and none of a quiet device's is at work")
})

test("a quiet device's conversation a window has open stops working there too, and says it's back when it is", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const studio = "6a1f0c3e-2b4d-4e8f-9a7c-5d3e1b0f2c4a"
  const listed: ListedSession = {
    session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness: "claude", title: "Retry the webhooks", state: "working", folder: "/Users/ana/api",
    createdAt: "2026-10-27T07:20:00.000Z", activityAt: "2026-10-27T07:20:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-27T07:20:01.000Z",
  }
  machine.account.sessionListings = async () => ({ sessions: [listed], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
  const listeners = new Set<(heard: AccountListHeard | "account-changed") => void>()
  machine.account.onThreadListings = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const say = (heard: AccountListHeard) => {
    for (const listener of listeners) listener(heard)
  }
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${studio}`,
    build: "test",
    invoke: async () => JSON.stringify({ session: { id: listed.conversation } }),
  })
  after(() => studioRuntime.close())
  const events: RuntimeEvent[] = []
  const router = new CloudConversations({ heardAwake: () => {}, account: () => machine.account, file: join(testScratch("mako-quiet-open-"), "conversations.json"), emit: (event) => events.push(event), repositoryOf: async () => REPOSITORY })
  after(() => router.dispose())
  await router.start()
  await until("listed", () => router.summaries().some((summary) => summary.session.id === listed.conversation))
  // A window opens it: from now its batches come here from its stream, and the list's rows for it aren't listed again.
  assert.ok((await router.route("mako:live-state", [listed.conversation])).handled)
  const told = () => events.flatMap((event) => event.type === "live-listed" ? decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).summaries : [])
    .filter((summary) => summary.session.id === listed.conversation)
  const before = told().length
  // The Studio goes quiet mid-turn: it sends nothing more, so nothing but the list can say its turn isn't going on.
  const since = "2026-10-27T08:00:00.000Z"
  say({ seq: 2, event: { type: "device-quiet", deviceId: studio, since } })
  assert.equal(told().length, before + 1, "the window is told")
  assert.deepEqual([told().at(-1)?.session.status, told().at(-1)?.quietSince], ["ready", Date.parse(since)], "not at work, and since when it's been quiet")
  say({ seq: 3, event: { type: "device-quiet", deviceId: studio, since: null } })
  assert.equal(told().length, before + 2, "and told it's back, so it reads it there again")
  assert.equal(told().at(-1)?.quietSince, undefined)
  // Anything else the list says of it is the window's own batches' to say.
  say({ seq: 4, event: { type: "sessions-listed", sessions: [{ ...listed, state: "idle", listedAt: "2026-10-27T08:01:00.000Z" }] } })
  assert.equal(told().length, before + 2)
})

test("a cloud conversation this Mac started is ranked here by its machine's word on when the person last wrote to it, from any device, and remembers it", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const conversation = randomUUID()
  const threadId = "t-00000000000000c1"
  const createdAt = Date.parse("2026-10-27T07:00:00.000Z")
  const file = join(testScratch("mako-prompted-here-"), "conversations.json")
  // Remembered from an earlier start, its turn over; nothing follows its stream.
  const summary: LiveSummary = { session: { id: conversation, harness: "claude", cwd: "/workspace/api", status: "closed", connection: "hibernated", modes: [], currentMode: null, configOptions: [] }, revision: 3, createdAt, elsewhere: "a cloud machine" }
  await writeFile(file, JSON.stringify({ conversations: [{ conversationId: conversation, threadId, harness: "claude", createdAt, created: true, seq: 0, summary }] }))
  const row: ListedSession = {
    session: randomUUID(), thread: randomUUID(), conversation, harness: "claude", title: "Retry the webhooks", state: "idle", folder: "/workspace/api", createdAt: new Date(createdAt).toISOString(),
    activityAt: "2026-10-27T08:00:00.000Z", promptedAt: "2026-10-27T08:00:00.000Z", generation: 1, runsOn: { kind: "cloud", threadId }, listedAt: "2026-10-27T08:00:01.000Z",
  }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  const listeners = new Set<(heard: AccountListHeard | "account-changed") => void>()
  machine.account.onThreadListings = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const say = (heard: AccountListHeard) => {
    for (const listener of listeners) listener(heard)
  }
  const events: RuntimeEvent[] = []
  const router = new CloudConversations({ heardAwake: () => {}, account: () => machine.account, file, emit: (event) => events.push(event), repositoryOf: async () => REPOSITORY })
  after(() => router.dispose())
  await router.start()
  const promptedAt = () => router.summaries().find((each) => each.session.id === conversation)?.promptedAt
  const told = () => events.flatMap((event) => event.type === "live-listed" ? decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).summaries : [])
    .filter((each) => each.session.id === conversation)
  await until("the machine's word on it", () => promptedAt() === Date.parse("2026-10-27T08:00:00.000Z"))
  assert.equal(told().at(-1)?.promptedAt, Date.parse("2026-10-27T08:00:00.000Z"), "its windows are told")
  assert.equal(told().at(-1)?.elsewhere, "a cloud machine", "as the conversation this Mac started, not a listed one")
  // A message from the phone reaches its machine, whose row says so.
  say({ seq: 2, event: { type: "sessions-listed", sessions: [{ ...row, promptedAt: "2026-10-27T09:00:00.000Z", listedAt: "2026-10-27T09:00:01.000Z" }] } })
  assert.equal(promptedAt(), Date.parse("2026-10-27T09:00:00.000Z"))
  const heard = told().length
  say({ seq: 3, event: { type: "sessions-listed", sessions: [{ ...row, title: "Retry the webhooks again", listedAt: "2026-10-27T09:01:00.000Z" }] } })
  assert.equal(promptedAt(), Date.parse("2026-10-27T09:00:00.000Z"), "an older word never takes it back")
  assert.equal(told().length, heard, "nor tells its windows anything")
  await until("remembered for the next start", () => existsSync(file) && readFileSync(file, "utf8").includes(String(Date.parse("2026-10-27T09:00:00.000Z"))))
})

test("the account's archived cloud Threads are said only from a list it answered, never as none at a sign-out or before the list is read", async () => {
  const machine = await cloudMachine()
  const archivedThread = { thread: "t-00000000000000ae", move: randomUUID(), archivedAt: "2026-10-27T09:00:00.000Z", sessions: [] }
  let listings: SessionListings = { sessions: [], seq: 1, archived: [archivedThread] }
  machine.account.sessionListings = async () => listings
  machine.account.devices = async () => ({ devices: [], current: (await machine.account.deviceId())! })
  let tell: ((heard: AccountListHeard | "account-changed") => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const heard: [string, string[]][] = []
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => machine.account, file: join(testScratch("mako-archived-"), "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY,
    archivedChanged: (account, archived) => heard.push([account, [...archived.keys()]]),
  })
  after(() => router.dispose())
  await router.start()
  const account = await machine.account.id()
  await until("the list read", () => heard.length > 0)
  assert.deepEqual(heard, [[account, [archivedThread.thread]]])
  // Signed out, or another account: the list is forgotten, but that says nothing of what's archived.
  listings = { sessions: [], seq: 1 }
  let answer: () => void = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  machine.account.sessionListings = async () => (await answered, listings)
  tell?.("account-changed")
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(heard, [[account, [archivedThread.thread]]], "the archived Threads stand until a list says otherwise")
  answer()
  await until("the new list read", () => heard.length > 1)
  assert.deepEqual(heard.at(-1), [account, []], "a list read says it, even when it's the same as before but for what's archived")
})

test("a quiet device's rows are listed as it left them, but none at work or waiting on the person; heard from again, each says its state again", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const studio = "8e4b1f20-6a7c-4d9e-b0f1-2c3d4e5f6a7b"
  const row = (state: ListedState, extra: Partial<ListedSession> = {}): ListedSession => ({
    session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness: "claude", title: "Retry the webhooks", state, folder: "/Users/ana/api",
    createdAt: "2026-10-27T07:20:00.000Z", activityAt: "2026-10-27T07:20:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-27T07:20:01.000Z", ...extra,
  })
  const working = row("working")
  const waiting = row("waiting", { waitingOn: "Approve: npm test" })
  const failed = row("failed")
  const inCloud = row("working", { runsOn: { kind: "cloud", threadId: "t-00000000000000ac" } })
  const since = "2026-10-27T08:00:00.000Z"
  machine.account.sessionListings = async () => ({ sessions: [working, waiting, failed, inCloud], seq: 3, quiet: [{ deviceId: studio, since }] })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
  const listeners = new Set<(heard: AccountListHeard | "account-changed") => void>()
  machine.account.onThreadListings = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const say = (heard: AccountListHeard) => {
    for (const listener of listeners) listener(heard)
  }
  const router = new CloudConversations({ heardAwake: () => {}, account: () => machine.account, file: join(testScratch("mako-quiet-"), "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY })
  after(() => router.dispose())
  await router.start()
  const shown = (each: ListedSession) => router.summaries().find((summary) => summary.session.id === each.conversation)
  const states = () => [working, waiting, failed, inCloud].map((each) => [shown(each)?.session.status, shown(each)?.waitingOn])
  await until("the list read and listed here", () => shown(working)?.elsewhere === "Studio")
  const review = { review: { id: randomUUID(), action: "approve" } }
  await assert.rejects(router.route("mako:thread-mark", [randomUUID(), working.thread, review]), /online/)
  await assert.rejects(router.route("mako:thread-mark", [randomUUID(), inCloud.thread, review]), /own device/)
  assert.deepEqual(states(), [["ready", undefined], ["ready", undefined], ["failed", undefined], ["running", undefined]], "nothing on the quiet Studio shown at work or asking; the cloud machine's is")
  assert.deepEqual([working, failed, inCloud].map((each) => shown(each)?.quietSince), [Date.parse(since), Date.parse(since), undefined], "and when the Studio was last heard from, for the rail to say")

  say({ seq: 4, event: { type: "device-quiet", deviceId: studio, since: null } })
  assert.deepEqual(states(), [["running", undefined], ["running", "Approve: npm test"], ["failed", undefined], ["running", undefined]], "back: each as it last said")
  assert.equal(shown(working)?.quietSince, undefined)
  say({ seq: 5, event: { type: "device-quiet", deviceId: studio, since } })
  assert.deepEqual(states().slice(0, 2), [["ready", undefined], ["ready", undefined]], "and quiet again")
})

for (const harness of ["codex", "claude"])
  test(`three desktops can open each independent journal with one ID, second harness ${harness}`, async () => {
    const { gateway, account } = await cloudMachine()
    const id = randomUUID()
    const now = Date.now() - 8 * 86400_000
    const at = new Date(now).toISOString()
    const device = () => ({ id: randomUUID(), name: "Desktop", kind: "desktop" })
    const devices = [device(), device(), device()]
    const owners = devices.slice(0, 2).map(({ id: deviceId }, i) => {
      const store = new ThreadStore(join(scratch, deviceId + ".sqlite"), { now: Date.now, realPath: path => path })
      after(() => store.close())
      const provider = i ? harness : "codex"
      const placement = store.registerJournal({ conversationId: id, createdAt: now, harness: provider, bindings: [] }, store.person())
      const row: ListedSession = {
        ...placement, conversation: id, harness: provider, state: "idle", generation: 1,
        runsOn: { kind: "device", deviceId }, createdAt: at, activityAt: at, listedAt: at,
      }
      const snapshot: LiveSnapshot = {
        session: { id, harness: provider, cwd: CLONE, status: "closed", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
        threadId: row.thread, sessionId: row.session, revision: 1, createdAt: now, base: null, requests: [], permissions: [],
        blocks: [{ type: "text", id: "answer", text: "Report " + i }],
      }
      return { store, row, snapshot }
    })
    const sessions = owners.map(owner => owner.row)
    const desks = await Promise.all(devices.map(async ({ id: current }, i) => {
      const owner = owners[i]
      const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId: current })
      const { router } = conversations({
        ...account, deviceId: async () => current, cloudBlocked: async () => "no-cloud",
        sessionEnrollment: () => current, currentDevice: () => ({ account: "account", device: current, origin: "https://example.com", revision: 1 }),
        devices: async () => ({ current, devices }), session: () => sessionOf(client),
        sessionListings: async () => ({ sessions: i % 2 ? sessions.slice().reverse() : sessions, seq: 1 }),
        onThreadListings: () => () => {},
      }, join(scratch, current, "routes.json"), undefined, undefined, undefined, {
        threads: () => owner?.store, peerFolder: join(scratch, current),
        peerHistory: () => owner && {
          enrollment: current, store: owner.store, hidden: new Set(), summary: key => key === id ? owner.snapshot : undefined,
          published: { threads: new Set([owner.row.thread]), sessions: new Set([owner.row.session]), conversations: new Set([id]), natives: new Map(), review: false },
        },
      })
      await router.start()
      const list = () => router.summaries(owner && [owner.snapshot])
      await until("both journals", () => list().length === 2)
      const dispatched: unknown[][] = []
      if (owner) {
        const runtime = await serveHostThroughGateway(await gateway.connectRuntime(), {
          runtimeId: "d-" + current, build: "test",
          invoke: (channel, args, caller = "web") => withHostClient(caller, async () => {
            assert.ok(channel === "mako:live-snapshot" || channel === "mako:live-prompt")
            const parsed = hostCallSchema(channel).parse(args)
            assert.deepEqual(await router.route(channel, parsed), { handled: false, local: true })
            assert.equal(parsed[0], id)
            dispatched.push(parsed)
            return encodeRuntimeValue(channel === "mako:live-snapshot" ? owner.snapshot : undefined)
          }),
        })
        after(() => runtime.close())
      }
      return { router, list, dispatched }
    }))
    await Promise.all(desks.flatMap(({ router, list }) => list().filter(item => item.elsewhere).map(async item => {
      const key = item.session.id
      const target = owners.find(owner => owner.row.session === item.sessionId)!
      const result = await router.route("mako:live-snapshot", [key])
      assert.ok(result.handled)
      assert.deepEqual(decodeRuntimeValue(result.value), { ...target.snapshot, session: { ...target.snapshot.session, id: key } })
    })))
    const viewer = desks[2]!
    assert.equal(new Set(viewer.list().map(row => row.session.id)).size, 2)
    for (const [i, owner] of owners.entries()) {
      const key = viewer.list().find(row => row.sessionId === owner.row.session)!.session.id
      const request = randomUUID()
      await viewer.router.route("mako:live-prompt", [key, request, "Continue", []])
      assert.deepEqual(desks[i]!.dispatched.map(args => args.slice(0, 2)), [[id], [id], [id, request]])
      await assert.rejects(withHostClient("gateway:desktop:" + devices[2]!.id, () =>
        desks[1 - i]!.router.route("mako:live-prompt", [key, request, "Wrong owner", []])), AdmissionRefusedError)
    }
  })

test("two owners keep unrelated journals with one conversation ID and a third desktop never guesses", async () => {
  const { account } = await cloudMachine()
  const id = randomUUID()
  const now = new Date().toISOString()
  const owner = (harness: string, nativeId: string) => {
    const device = randomUUID()
    const store = new ThreadStore(join(scratch, device + ".sqlite"), { now: Date.now, realPath: path => path })
    after(() => store.close())
    const placed = store.registerJournal({ conversationId: id, createdAt: Date.now(), harness,
      bindings: [{ provider: harness, nativeId, path: CLONE + "/" + nativeId }] }, store.person())
    const row: ListedSession = {
      ...placed, conversation: id, harness, nativeId, state: "idle", generation: 1,
      runsOn: { kind: "device", deviceId: device }, createdAt: now, activityAt: now, listedAt: now,
    }
    return { device, store, row }
  }
  const a = owner("antigravity", randomUUID())
  const b = owner("claude", id)
  assert.notEqual(a.row.session, b.row.session)
  assert.notEqual(a.row.thread, b.row.thread)
  const marker = { ...b.row, session: randomUUID(), conversation: randomUUID(), thread: randomUUID(), nativeId: randomUUID(),
    runsOn: { kind: "device" as const, deviceId: randomUUID() } }
  const devices = [a.device, b.device, marker.runsOn.deviceId].map(id => ({ id, name: "Desktop", kind: "desktop" }))
  const open = async (sessions: ListedSession[], local?: typeof a) => {
    const current = local?.device ?? randomUUID()
    let say: ((heard: AccountListHeard) => void) | undefined
    const sent: string[] = []
    const { router, events } = conversations({
      ...account, deviceId: async () => current, cloudBlocked: async () => "no-cloud",
      devices: async () => ({ current, devices }),
      sessionListings: async () => ({ sessions: [...sessions, marker], seq: 1 }),
      onThreadListings: listener => { say = listener; return () => {} },
      session: () => ({ ...account.session(), call: async operation => {
        sent.push(operation.op)
        throw new Error("unexpected forwarding")
      } }),
    }, join(scratch, current, "conversations.json"), undefined, undefined, undefined, { threads: () => local?.store })
    await router.start()
    await until("initial account list applied", () => router.has(marker.conversation))
    return { router, events, sent, change: (heard: AccountListHeard) => say!(heard) }
  }
  const calls: [string, unknown[]][] = [
    ["mako:live-read", [id, { kind: "snapshot" }]], ["mako:live-prompt-versions", [id]],
    ["mako:thread-watched", [id, true]], ["mako:live-state", [id]], ["mako:read-live-file", [id, CLONE]],
    ["mako:live-prompt", [id, randomUUID(), "test", []]], ["mako:live-cancel", [id]],
  ]
  for (const rows of [[b.row, a.row], [a.row, b.row]]) for (const [mine, other] of [[a, b], [b, a]] as const) {
    const { router, change, sent } = await open(rows, mine)
    const local: LiveSummary = {
      session: { id, harness: mine.row.harness, nativeId: mine.row.nativeId, cwd: CLONE, status: "closed",
        connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
      threadId: mine.row.thread, sessionId: mine.row.session, revision: 1, createdAt: Date.parse(now),
    }
    assert.deepEqual(router.summaries([local]).filter(summary => summary.session.id === id), [{ ...local, separateDraft: true }])
    const remote = router.summaries([local]).find(item => item.sessionId === other.row.session)
    assert.ok(remote?.elsewhere && remote.session.id !== id, "the other owner's Session has a separate address")
    assert.equal(router.listedRow(remote.session.id)?.conversation, id)
    assert.equal(router.has(id), false, "a remote row would replace the local journal at boot")
    assert.equal(router.listedRow(id)?.session, mine.row.session)
    await assert.rejects(router.cloudThreadOf({ conversationId: id, sessionId: other.row.session }), AdmissionRefusedError)
    assert.equal(await router.folder(id, CLONE), undefined)
    await Promise.all(calls.map(async ([name, args]) => {
      assert.deepEqual(await router.route(name, args), { handled: false })
      await assert.rejects(withHostClient(`gateway:desktop:${other.device}`, () => router.route(name, args)), AdmissionRefusedError)
    }))
    assert.deepEqual(await withHostClient(`gateway:desktop:${marker.runsOn.deviceId}`, () =>
      router.route("mako:live-read", [id, { kind: "snapshot" }])), { handled: false }, "a separate reader still reaches owner authorization")
    change({ seq: 2, event: { type: "sessions-unlisted", sessions: [mine.row.session] } })
    assert.equal(router.has(id), false, "the local journal survives even when its account row ages out")
    assert.equal(router.listedRow(id), undefined)
    change({ seq: 3, event: { type: "sessions-listed", sessions: [{ ...other.row, state: "working" }] } })
    assert.equal(router.has(id), false)
    assert.deepEqual(sent, [])
    if (rows[0] === b.row) continue
    // A matching move may route this same journal elsewhere despite the unrelated row.
    const target = { kind: "device" as const, device: DeviceIdSchema.parse(marker.runsOn.deviceId) }
    const move = MoveIdSchema.parse(randomUUID())
    mine.store.beginMove({ move, thread: ThreadIdSchema.parse(mine.row.thread), target, actor: mine.store.person() })
    const handoff = mine.store.release({ operationId: randomUUID(), move, actor: mine.store.person() })
    mine.store.confirm({ operationId: randomUUID(), actor: mine.store.person(), receipt: { move, owner: target,
      sessions: handoff.sessions.map(item => ({ id: item.id, generation: item.generation + 1 })) } })
    const moved = { ...mine.row, generation: 2, runsOn: marker.runsOn }
    change({ seq: 4, event: { type: "sessions-listed", sessions: [moved, other.row] } })
    const [away] = router.summaries([local]).filter(summary => summary.session.id === id)
    assert.ok(away?.elsewhere && away.sessionId === mine.row.session)
    assert.equal(router.listedRow(id)?.session, mine.row.session)
  }
  const addresses = new Map<string, string>()
  for (const rows of [[a.row, b.row], [b.row, a.row]]) {
    const { router, sent } = await open(rows)
    for (const row of rows) {
      const target = router.summaries().find(item => item.sessionId === row.session)
      assert.ok(target && target.session.id !== id)
      assert.equal(router.listedRow(target.session.id)?.session, row.session)
      assert.equal(target.session.id, addresses.get(row.session) ?? target.session.id)
      addresses.set(row.session, target.session.id)
    }
    assert.equal(new Set(addresses.values()).size, 2)
    assert.equal(router.has(id), false)
    assert.equal(router.listedRow(id), undefined)
    await assert.rejects(router.cloudThreadOf({ conversationId: id }), AdmissionRefusedError)
    await assert.rejects(router.archiveOnOwner(id, { id: randomUUID(), archived: true }), AdmissionRefusedError)
    for (const [name, args] of calls) await assert.rejects(router.route(name, args), AdmissionRefusedError)
    await assert.rejects(router.folder(id, CLONE), AdmissionRefusedError)
    assert.deepEqual(sent, [])
  }
  const { router, change, events, sent } = await open([a.row])
  const folder = await router.folder(id, CLONE)
  assert.ok(folder)
  change({ seq: 2, event: { type: "sessions-listed", sessions: [b.row] } })
  assert.equal(router.has(id), false)
  assert.ok(events.some(event => event.type === "live-unlisted" && JSON.parse(event.payload).ids.includes(id)))
  change({ seq: 3, event: { type: "sessions-unlisted", sessions: [a.row.session] } })
  await assert.rejects(router.route("mako:live-prompt", [id, randomUUID(), "old draft", []]), AdmissionRefusedError)
  await assert.rejects(folder.call("mako:git-status", []))
  assert.deepEqual(sent, [])
  change({ seq: 4, event: { type: "sessions-listed", sessions: [a.row] } })
  change({ seq: 5, event: { type: "sessions-unlisted", sessions: [b.row.session] } })
  assert.equal(router.summaries().find(row => row.sessionId === a.row.session)?.session.id, addresses.get(a.row.session))
  assert.equal(router.has(id), false, "never give the old address to either survivor")
  await assert.rejects(router.route("mako:live-state", [addresses.get(b.row.session)]), AdmissionRefusedError)
})

for (const via of ["gateway", "direct"]) {
  test(`conflicting device listings cannot bounce transcript reads or presence over the ${via} route`, async t => {
    const { account, gateway } = await cloudMachine()
    const first = randomUUID(), second = randomUUID(), third = randomUUID()
    const both = randomUUID(), owned = randomUUID()
    const sent: Operation[] = []
    const served: string[] = []
    const direct = new Map<string, ReturnType<typeof hostOperationHandler>>()
    const edit = randomUUID()
    const versions = (id: string) => ({ original: { conversations: [id, edit], at: 0 } })
    const versionsCall = "mako:live-prompt-versions"
    const readCall = "mako:live-read"
    async function device(deviceId: string, other: string, listed: string[]) {
      const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId })
      const sessions: ListedSession[] = listed.map(conversation => ({
        thread: randomUUID(), session: randomUUID(), conversation, harness: "codex", state: "idle",
        createdAt: "2026-12-01T00:00:00Z", activityAt: "2026-12-01T00:00:00Z", listedAt: "2026-12-01T00:00:00Z",
        runsOn: { kind: "device", deviceId: other }, generation: 1,
      }))
      const { router } = conversations({
        ...account, deviceId: async () => deviceId, cloudBlocked: async () => "no-cloud",
        devices: async () => ({ devices: [{ id: other, name: "Studio" }], current: deviceId }),
        sessionListings: async () => ({ sessions, seq: 1 }), onThreadListings: () => () => {},
        session: () => ({
          ...sessionOf(client),
          call: async operation => {
            sent.push(operation)
            assert.ok(sent.length <= 48, "a forwarded lookup returned to its caller")
            if (via === "gateway") return client.call(operation)
            assert.equal(operation.target.kind, "runtime")
            assert.equal(operation.actor.kind, "client")
            assert.equal(operation.actor.deviceId, deviceId)
            return direct.get(operation.target.runtimeId)!(operation)
          },
        }),
      }, join(scratch, deviceId, "conversations.json"))
      const methods = new HostMethods({
        fixtureDesk: false, route: (name, args) => router.route(name, args), work: unwatchedWork,
        presentHistory: value => value, breadcrumb: () => {}, declaring: async () => {},
      })
      methods.handle(versionsCall, id => { served.push(id); return versions(id) })
      methods.handle(readCall, id => { served.push(id); return { id } })
      methods.handle("mako:thread-watched", id => { served.push(id) })
      methods.handle("mako:live-state", id => { served.push(id); return null })
      methods.handle("mako:live-close", id => { served.push(id) })
      const host = { runtimeId: `d-${deviceId}`, build: "test", invoke: methods.invoke.bind(methods) }
      direct.set(host.runtimeId, hostOperationHandler(host))
      const runtime = await serveHostThroughGateway(await gateway.connectRuntime(), host)
      after(() => runtime.close())
      await router.start()
      await until("the other device's conversations", () => router.summaries().length === listed.length)
      return { methods, router }
    }
    const { methods: sender } = await device(first, second, [both, owned])
    const middle = await device(second, first, [both])
    const snapshot = { kind: "snapshot" }
    await assert.rejects(sender.invoke(readCall, [both, snapshot]), AdmissionRefusedError)
    await assert.rejects(sender.invoke(versionsCall, [both]), AdmissionRefusedError)
    assert.deepEqual(sent.map(operation => operation.op), ["host.live-read", "host.live-prompt-versions"])
    assert.deepEqual(served, [], "neither side invents a local answer")
    sent.length = 0
    for (const [name, args] of [["mako:thread-watched", [both, true]], ["mako:thread-watched", [both, false]], ["mako:live-state", [both]]] as const) {
      await assert.rejects(sender.invoke(name, [...args]), AdmissionRefusedError)
      assert.equal(sent.length, 1, "one call to the listed owner, no return trip")
      assert.deepEqual(served, [])
      sent.length = 0
    }
    // The previous owner forwards to a third desktop, whose listing points back to the first.
    const last = await device(third, first, [both])
    await middle.router.adoptAway({ conversationId: both, device: third, harness: "codex" })
    await Promise.all([sender, middle.methods, last.methods].flatMap(methods => [
      assert.rejects(methods.invoke(readCall, [both, snapshot]), AdmissionRefusedError),
      assert.rejects(methods.invoke(versionsCall, [both]), AdmissionRefusedError),
      assert.rejects(methods.invoke("mako:thread-watched", [both, true]), AdmissionRefusedError),
      assert.rejects(methods.invoke("mako:live-state", [both]), AdmissionRefusedError),
    ]))
    assert.deepEqual(served, [])
    const reads = Map.groupBy(sent, operation => operation.correlationId)
    assert.equal(reads.size, 12, "each origin and channel has its own read")
    for (const hops of reads.values()) {
      assert.equal(hops.length, 4, "three devices plus the first repeated edge")
      assert.equal(new Set(hops.map(hop => hop.id)).size, 4, "a forward is a separate operation")
      assert.equal(new Set(hops.map(hop => hop.op)).size, 1)
      assert.deepEqual(hops[3]?.actor, hops[0]?.actor)
      assert.deepEqual(hops[3]?.target, hops[0]?.target)
    }
    t.diagnostic(`${reads.size} simultaneous reads refused after ${sent.length} sends`)
    // Reuse the same provenance once the new owner has accepted the move. No relist or wake is needed.
    const original = sent.find(hop => hop.actor.kind === "client" && hop.actor.deviceId === first && hop.op === "host.live-read")
    assert.ok(original)
    sent.length = 0
    await last.router.arrived([both])
    assert.deepEqual(decodeRuntimeValue(await middle.methods.invoke(readCall, [both, snapshot],
      `gateway:desktop:${first}`, false, original.correlationId)), { id: both })
    assert.deepEqual(decodeRuntimeValue(await sender.invoke(versionsCall, [both])), versions(both))
    assert.equal(sent.length, 3)
    assert.deepEqual(served, [both, both])
    sent.length = 0
    served.length = 0
    // A correlation ID is not a caller identity. Independent senders may use the same one.
    const shared = randomUUID()
    const parallel = await Promise.all([third, randomUUID()].map(id =>
      sender.invoke(readCall, [owned, snapshot], `gateway:desktop:${id}`, false, shared)))
    for (const answer of parallel) assert.deepEqual(decodeRuntimeValue(answer), { id: owned })
    assert.deepEqual(sent.map(hop => hop.correlationId), [shared, shared])
    assert.deepEqual(served, [owned, owned])
    sent.length = 0
    served.length = 0
    const answers = await Promise.all(Array.from({ length: 100 }, () => sender.invoke(versionsCall, [owned])))
    assert.equal(sent.length, 1, "overlapping reads share the owner lookup")
    for (const answer of answers) assert.deepEqual(decodeRuntimeValue(answer), versions(owned))
    const other = `gateway:desktop:${second}0`
    assert.deepEqual(decodeRuntimeValue(await sender.invoke(readCall, [owned, snapshot], other)), { id: owned })
    assert.deepEqual(decodeRuntimeValue(await sender.invoke(versionsCall, [owned], other)), versions(owned))
    for (const name of ["mako:thread-watched", "mako:live-close"]) {
      const args = name === "mako:thread-watched" ? [owned, true] : [owned]
      await Promise.all([sender.invoke(name, args), sender.invoke(name, args)])
    }
    assert.deepEqual(served, Array(7).fill(owned), "the peer remains online and both leases and both closes reach it")
  })
}

/** A message's conversation, request id and words, as a fake owner reads them. */
const PromptHeadSchema = z.tuple([z.string(), z.string(), z.string()]).rest(z.unknown())
/** A steer's own id, as a fake owner reads it. */
const SteerIdSchema = z.looseObject({ id: z.string() })

/** Holds the next resend on its way until `resend` settles: a slow link for that one call. */
type SlowResend = { resend?: Promise<void> }

/**
 * The real route picker over an in-memory socket. The gateway can lose the owner while its direct ping is in flight.
 * `elsewhere`: a second device, with a conversation of its own, listed beside the first. `gatewayOptions`: the test
 * gateway's, such as how long it keeps a call for the owner's next link.
 */
async function peerRoutes(kind: "lan" | "tailnet", copies?: CloudCopies, elsewhere?: "elsewhere", gatewayOptions: FakeGatewayOptions = {}, more: Partial<CloudConversationsOptions> = {}) {
  const { account, gateway } = await cloudMachine({}, { lingerMs: 0, ...gatewayOptions })
  const deviceId = randomUUID()
  const runtimeId = `d-${deviceId}`
  const row = (): ListedSession => ({
    thread: randomUUID(), conversation: randomUUID(), session: randomUUID(), nativeId: randomUUID(), harness: "codex", state: "idle",
    createdAt: "2026-12-01T00:00:00Z", activityAt: "2026-12-01T00:00:00Z", listedAt: "2026-12-01T00:00:00Z",
    runsOn: { kind: "device", deviceId }, generation: 1,
  })
  const first = row(), second = row(), unopened = row()
  const otherId = randomUUID()
  const other: ListedSession = { ...row(), runsOn: { kind: "device", deviceId: otherId } }
  const sessions = elsewhere ? [first, second, unopened, other] : [first, second, unopened]
  account.cloudBlocked = async () => "no-cloud"
  account.sessionListings = async () => ({ sessions, seq: 1 })
  account.devices = async () => ({ devices: [{ id: deviceId, name: "Studio" }, ...elsewhere ? [{ id: otherId, name: "Laptop" }] : []], current: (await account.deviceId())! })
  let notify: ((change: AccountListHeard | "account-changed" | "linked") => void) | undefined
  account.onThreadListings = (listener) => ((notify = listener), () => {})
  const control = { holdRefusal: false, holdProof: false, unknown: false, online: false, wrongId: false, loseReply: false, linkDown: false, ownerStalls: false,
    /** The gateway refuses every call before sending it on, as one that's starting again does. */
    gatewayClosing: false,
    /** The owner's host process (`LiveConversations.epoch`); `older`: a build before `mako:live-resend`. */
    epoch: "owner", older: false,
    /** The owner is rewinding its workspace: it refuses every message, one it took included. */
    rewinding: false,
    /**
     * The owner takes the next call, and the gateway answers it unknown with the owner already back: as the hosted one
     * does a call it couldn't keep across the owner's relink (past what it keeps, or one a repeat could do twice).
     */
    unknownAtRelink: false,
    /** The gateway answers the next call unknown without the owner taking it: one it couldn't keep, never delivered. */
    unknownUntaken: false,
    /** An approval answered already, as a harness refuses a second answer to it. */
    refuseAgain: false }
  const slow: SlowResend = {}
  /** The message ids resends asked the owner about, in the order they reached it. */
  const resent: string[] = []
  /** The messages the owner's harness got, in order: what a duplicate would show twice. */
  const prompts: string[] = []
  /** The message ids this owner process holds receipts for: a restored one starts with none. */
  const receipts = new Set<string>()
  const history = new LiveHistoryReader()
  const ownerCalls: string[] = []
  /** The answers the owner took, as a harness's approval takes one: each approval once, and one that's gone refused. */
  const answers: string[] = []
  const checks: string[] = []
  const missing = new Set<string>()
  const ownerInvoke = async (channel: string, args: unknown[]): Promise<EncodedValue> => {
      ownerCalls.push(channel)
      const listed = sessions.find((session) => session.conversation === args[0])
      assert.ok(listed)
      const summary = listedSummary(listed, "Studio", undefined)
      if (channel === "mako:live-permission") {
        const approval = String(args[1])
        if (approval === "gone") throw new Error("That approval is no longer pending on this connection")
        // The owner has it, and its link drops before it takes it.
        if (control.ownerStalls) await new Promise(() => {})
        // An approval answered already, as a harness refuses a second answer to it.
        if (control.refuseAgain && answers.includes(approval)) throw new Error("That approval is no longer pending on this connection")
        answers.push(approval)
        return encodeRuntimeValue(null)
      }
      if (channel === "mako:live-prompt") {
        const [, request, text] = PromptHeadSchema.parse(args)
        if (text === "refuse me") throw new AdmissionRefusedError("A provider switch is pending. Wait for it to settle before sending another message.")
        // `LiveConversations.submit` refuses any message while a rewind is under way, before it looks for its id.
        if (control.rewinding) throw new AdmissionRefusedError("Wait for the workspace rewind to finish before sending")
        // `LiveConversations.submit`: a repeat of an id it took answers as the first did.
        // The owner has it, and its link drops before it takes it.
        if (control.ownerStalls) await new Promise(() => {})
        if (!receipts.has(request)) {
          receipts.add(request)
          prompts.push(request)
        }
        return encodeRuntimeValue({ id: request, text, status: "queued" })
      }
      if (channel === "mako:live-action") {
        // `LiveActions.submit`: a steer is taken once by its id, and a repeat answers as the first did.
        const { id } = SteerIdSchema.parse(args[1])
        if (!receipts.has(id)) {
          receipts.add(id)
          prompts.push(id)
        }
        return encodeRuntimeValue({ id, status: "steered" })
      }
      if (channel === "mako:live-resend") {
        if (control.older) throw new Error("Unknown Mako host method")
        const [id, epoch, inner, carried] = hostCallSchema("mako:live-resend").parse(args)
        resent.push(String(decodeRuntimeArgs(carried)[1]))
        return encodeRuntimeValue(await takeResent(control.epoch, id, epoch, carried, (call) => ownerInvoke(inner, call), (request) => receipts.has(request)))
      }
      if (channel === "mako:live-state") {
        checks.push(listed.conversation)
        if (missing.has(listed.conversation)) return encodeRuntimeValue(null)
        return encodeRuntimeValue(control.wrongId ? { id: unopened.conversation } : summary.session)
      }
      const live: LiveSnapshot = { ...summary, epoch: control.epoch, revision: 1, base: null, blocks: [], requests: [], permissions: [] }
      if (channel === "mako:live-read") return encodeRuntimeValue(await history.read(listed.conversation, LiveHistoryReadSchema.parse(args[1]), async () => live))
      return encodeRuntimeValue(live)
  }
  let owner = await serveHostThroughGateway(await gateway.connectRuntime(), { runtimeId, build: "test", invoke: ownerInvoke })
  after(() => owner.close())
  const laptop = elsewhere ? await serveHostThroughGateway(await gateway.connectRuntime(), { runtimeId: `d-${otherId}`, build: "test", invoke: ownerInvoke }) : undefined
  after(() => laptop?.close())
  let batches = 0
  /** A device's events for a conversation of its own, which say the process it runs in: the first's, or the other device's (`elsewhere`). */
  const batch = (from = owner, conversation = first.conversation) => from.live(conversation, Payload.encoded(runtimeEventLine("event",
    encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, epoch: control.epoch, revision: 2 + batches, updates: [] } })).slice(0, -1)), { n: ++batches })
  const gatewayCalls: string[] = []
  const gatewayIds: string[] = []
  const direct: Operation[] = []
  const refused = Promise.withResolvers<void>()
  const proof = Promise.withResolvers<void>()
  const ping = Promise.withResolvers<void>()
  const socket = new EventEmitter()
  const route: DirectRoute = kind === "lan" ? { kind, url: "wss://192.168.1.2:47443", cert: "test" } : { kind, url: "wss://studio.example.ts.net:47443" }
  const open = account.session
  let routed: DirectRoutedSession | undefined
  account.session = (changed) => {
    const client = open()
    routed = directRoutedSession({
      ...client,
      call: async (operation) => {
        gatewayCalls.push(operation.op)
        gatewayIds.push(operation.id)
        // This Mac's own link is down: nothing reaches the gateway.
        if (control.linkDown) throw new Error("The link closed")
        if (control.gatewayClosing) return { v: PROTOCOL_VERSION, id: operation.id, ok: false, problem: problem("unavailable", "Unavailable", operation.correlationId, "not-applied", { status: 503 }) }
        if (operation.op === "host.live-resend" && slow.resend) {
          const resend = slow.resend
          slow.resend = undefined
          await resend
        }
        if (control.online && control.unknownUntaken) {
          control.unknownUntaken = false
          return { v: PROTOCOL_VERSION, id: operation.id, ok: false, problem: problem("owner-unavailable", "Unavailable", operation.correlationId, "unknown", { status: 503 }) }
        }
        if (control.online && control.unknownAtRelink) {
          await client.call(operation)
          control.unknownAtRelink = false
          return { v: PROTOCOL_VERSION, id: operation.id, ok: false, problem: problem("owner-unavailable", "Unavailable", operation.correlationId, "unknown", { status: 503 }) }
        }
        if (control.online && control.loseReply) {
          // The owner took it, and the link went down before its answer came back.
          await client.call(operation)
          control.online = control.loseReply = false
          throw new Error("The link closed")
        }
        if (control.online) return client.call(operation)
        if (control.holdRefusal) await refused.promise
        return { v: PROTOCOL_VERSION, id: operation.id, ok: false,
          problem: problem("owner-unavailable", "Unavailable", operation.correlationId, control.unknown ? "unknown" : "not-applied", { status: 503 }) }
      },
    }, {
      changed, learn: async () => ({ runtimeId, routes: [route] }), usable: () => true,
      open: () => ({
        readyState: 1,
        addEventListener(type, listener) { socket.on(type, listener) },
        close() { socket.emit("close") },
        send(data) {
          if (data === PING) return ping.resolve()
          const frame = decodeClientFrame(String(data))
          if (frame.type !== "call") return
          direct.push(frame.operation)
          void client.call(frame.operation).then(async (reply) => {
            if (control.holdProof && frame.operation.op === "host.live-state") await proof.promise
            socket.emit("message", { data: encodeGatewayClientFrame({ type: "reply", reply }) })
          })
        },
      }),
    })
    return routed
  }
  const file = join(scratch, randomUUID(), "peer.json")
  const { router, events } = conversations(account, file, copies, undefined, undefined, more)
  await router.start()
  await until("peer listed", () => router.summaries().length === sessions.length)
  events.length = 0
  let current = router
  /** This Mac's host stops (a quit, an update, a crash) and starts again on the same files; `between`, while it's stopped. */
  const restart = async (between?: () => Promise<void>) => {
    await current.dispose()
    await between?.()
    const next = conversations(account, file, copies, undefined, undefined, more)
    current = next.router
    await next.router.start()
    await until("peer listed again", () => next.router.summaries().length === sessions.length)
    return next
  }
  const read = (id = first.conversation) => readHistoryParts<LiveSnapshot | null>({ kind: "snapshot" }, async (part) => {
    const answer = await router.route("mako:live-read", [id, part])
    assert.ok(answer.handled)
    return LiveHistoryChunkSchema.parse(decodeRuntimeValue(answer.value))
  })
  const connect = async () => {
    await ping.promise
    socket.emit("message", { data: PONG })
    assert.equal(routed?.routeOf(runtimeId)?.via, "direct")
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const listings = () => events.filter((event) => event.type === "live-listed").map((event) =>
    decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).summaries)
  return { router, account, first, second, control, read, connect, listings, checks, missing, ownerCalls, answers, prompts, receipts, resent, slow, batch, events, gatewayCalls, gatewayIds, direct, proof, refused,
    other: laptop && { conversation: other.conversation, batch: () => batch(laptop, other.conversation) },
    relocate: () => notify?.({ seq: 2, event: { type: "sessions-listed", sessions: [{ ...first, generation: 2 }] } }),
    hear: (seq: number, messages: WaitingMessage[]) => notify?.({ seq, event: { type: "messages-waiting", session: first.session, messages } }),
    link: () => notify?.("linked"), remove: () => routed?.removed(runtimeId), change: () => notify?.("account-changed"), drop: () => socket.emit("close"),
    unlist: () => notify?.({ seq: 2, event: { type: "sessions-unlisted", sessions: [first.session] } }),
    /** The owner's link to the gateway drops, as a network change or a deploy drops it. */
    ownerDrops: async () => {
      owner.close()
      await owner.done
    },
    /** The owner links to the gateway again. */
    ownerLinks: async () => {
      owner = await serveHostThroughGateway(await gateway.connectRuntime(), { runtimeId, build: "test", invoke: ownerInvoke })
    },
    /** The account says the owner went quiet, as past its threshold, and later woke (`device-quiet`, `since: null`). */
    quiet: (seq: number) => notify?.({ seq, event: { type: "device-quiet", deviceId, since: new Date().toISOString(), why: "sleep" } }),
    wake: (seq: number) => notify?.({ seq, event: { type: "device-quiet", deviceId, since: null } }),
    /** The first conversation runs in a cloud Thread now. */
    move: () => notify?.({ seq: 2, event: { type: "sessions-listed", sessions: [{ ...first, generation: 2, runsOn: { kind: "cloud", threadId: "t-00000000000000ad" } }] } }),
    restart, dispose: () => current.dispose(), file,
    /** What the host keeps of the answers on its way, as on disk now. */
    kept: async () => {
      const text = await readFile(join(dirname(file), "kept-answers.json"), "utf8").catch(() => undefined)
      // SAFETY: the host writes this file as KeptAnswers' schema says; a test that edits it keeps that shape.
      return text === undefined ? [] : (JSON.parse(text) as { answers: { operationId: string; args: unknown[] }[] }).answers
    },
    /** The account lists the first conversation as running on another device now. */
    moveListed: () => (sessions[0] = { ...first, generation: 2, runsOn: { kind: "device", deviceId: randomUUID() } }) }
}

/** Waits for `check` without a timer, for a test whose timers are mocked. */
async function soon(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let turn = 0; !(await check()); turn++) {
    if (turn > 10_000) assert.fail(`never ${what}`)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/** `promise` once it settles, waited for in time with real timers, failing rather than hanging when nothing ends it. */
async function within<T>(what: string, promise: Promise<T>): Promise<T> {
  let done = false
  const watched = promise.finally(() => { done = true })
  watched.catch(() => undefined)
  await until(what, () => done)
  return watched
}

/** `promise` once it settles, failing in turns rather than hanging when nothing ends it: timers may be mocked. */
async function settles<T>(what: string, promise: Promise<T>): Promise<T> {
  let done = false
  const watched = promise.finally(() => { done = true })
  watched.catch(() => undefined)
  await soon(what, () => done)
  return watched
}

/** Runs the repeats of a call whose link is down (`sendWithRepeats`, about 29 s of them) at once. */
async function outlastRepeats(t: TestContext): Promise<void> {
  for (let step = 0; step < 12; step++) {
    t.mock.timers.tick(10_000)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

for (const lost of ["before the owner took it", "after the owner took it"] as const)
  test(`an answer given while the link to its owner is down, ${lost}, is kept and taken once when the link is back`, async (t) => {
    const peer = await peerRoutes("lan")
    t.mock.timers.enable({ apis: ["setTimeout"] })
    // This Mac's link down for longer than a call's repeats last, or the owner's dropping with the answer taken.
    if (lost === "after the owner took it") peer.control.online = peer.control.loseReply = true
    else peer.control.linkDown = true
    const answer = [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }]
    let settled = false
    const sent = peer.router.route("mako:live-permission", answer).finally(() => (settled = true))
    // The same answer from another window, or the card after a reload, joins the one held.
    const again = peer.router.route("mako:live-permission", answer)
    await soon("tried", () => peer.gatewayCalls.length > 0)
    await outlastRepeats(t)
    const answered = () => peer.gatewayIds.filter((_, at) => peer.gatewayCalls[at] === "host.live-permission")
    const tries = answered().length
    await outlastRepeats(t)
    assert.equal(settled, false, "the answer is held, not refused as a call to check")
    // Nothing asks after its owner meanwhile: the link coming back is what sends it.
    assert.equal(answered().length, tries, "the answer doesn't go again until the link is back")
    assert.deepEqual(new Set(peer.gatewayCalls), new Set(["host.live-permission"]), "nothing polls while the answer waits")
    peer.control.online = true
    peer.control.linkDown = false
    peer.link()
    assert.ok((await settles("the answer's call ends", sent)).handled)
    assert.ok((await settles("the call made again ends", again)).handled)
    assert.deepEqual(peer.answers, ["approval"], "the owner takes it once")
    assert.equal(answered().length, tries + 1, "it went again once")
    assert.equal(new Set(answered()).size, 1, "every try was the same operation")
  })

test("an answer held while the link was down says the owner's refusal once it's back", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "gone", { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  peer.control.online = true
  peer.control.linkDown = false
  peer.link()
  await assert.rejects(settles("the call ends", sent), /no longer pending/)
  assert.deepEqual(peer.answers, [])
})

test("an answer held as its host stops goes again as that host starts, once and as the same operation", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  const operation = peer.gatewayIds.at(-1)
  t.mock.timers.reset()
  // The person quits Mako (or it updates, or crashes) while the answer waits for its device: the window's call ends.
  const stopping = peer.restart()
  await assert.rejects(within("the call ends", sent), RuntimeDisconnectedError)
  assert.deepEqual(peer.answers, [])
  const started = await stopping
  // From its start until it's taken, every window of the new host shows it on its way: no card asks again.
  assert.deepEqual((await started.router.heldWrites()).map((held) => held.requestId), [answer.requestId])
  assert.deepEqual(heldTold(started.events).at(-1)?.held.map((held) => held.requestId), [answer.requestId])
  peer.control.online = true
  peer.control.linkDown = false
  started.router.wake()
  await until("sent again", () => peer.answers.length > 0, 30_000)
  assert.deepEqual(peer.answers, ["approval"], "taken once")
  assert.equal(peer.gatewayIds.at(-1), operation, "as the operation the window's call was, which its owner settles by its id")
  await until("said as taken", () => heldTold(started.events).some((told) => told.ended?.outcome === "taken"))
  assert.deepEqual((await started.router.heldWrites()), [])
  // Settled, it's no longer kept: the next start sends nothing.
  const calls = peer.gatewayCalls.length
  await peer.restart()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(peer.answers, ["approval"])
  assert.equal(peer.gatewayCalls.filter((op, at) => at >= calls && op === "host.live-permission").length, 0)
})

test("an answer waiting for an asleep device as its host stops still goes once the device wakes, taken once", async () => {
  const peer = await peerRoutes("lan")
  await asleep(peer, 2)
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await until("held for the device", async () => (await peer.router.heldWrites()).some((held) => held.waiting))
  // The person quits Mako on this Mac (or it updates) while the device sleeps, perhaps for hours.
  const started = await peer.restart()
  await assert.rejects(within("the call ends", sent))
  assert.deepEqual((await started.router.heldWrites()).map((held) => held.requestId), ["approval"], "the card still shows it on its way")
  await until("sent again and held for the device", async () => (await started.router.heldWrites()).some((held) => held.waiting) && peer.gatewayCalls.filter((op) => op === "host.live-permission").length > 1)
  assert.deepEqual(peer.answers, [])
  peer.control.online = true
  peer.wake(3)
  await until("taken once it woke", () => peer.answers.length > 0)
  assert.deepEqual(peer.answers, ["approval"])
})

test("an answer taken back isn't sent after the host starts again, while one still held is", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const taken = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const back = peer.router.route("mako:live-permission", [taken.conversationId, taken.requestId, { kind: "choice", optionId: "allow" }])
  back.catch(() => undefined)
  const other = peer.router.route("mako:live-permission", [peer.second.conversation, "approval-2", { kind: "choice", optionId: "allow" }])
  other.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 1)
  await outlastRepeats(t)
  assert.deepEqual((await settles("the take-back ends", peer.router.heldWrites(taken))).map((held) => held.requestId), ["approval-2"])
  await assert.rejects(settles("the answer taken back ends", back), /took your answer back/)
  t.mock.timers.reset()
  const stopping = peer.restart()
  await assert.rejects(within("the other call ends", other), RuntimeDisconnectedError)
  peer.control.online = true
  peer.control.linkDown = false
  await stopping
  await until("the one still held goes", () => peer.answers.length > 0)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(peer.answers, ["approval-2"], "the one taken back never goes")
})

/** What the host keeps on disk once it's `count` answers, as its writes land; real timers. */
async function keptSoon(peer: Awaited<ReturnType<typeof peerRoutes>>, count: number) {
  for (let turn = 0; turn < 200 && (await peer.kept()).length !== count; turn++) await new Promise((resolve) => setTimeout(resolve, 10))
  return peer.kept()
}

/** Holds an answer to the first conversation while this Mac's link is down, through its call's repeats; timers mocked. */
async function heldThroughRepeats(peer: Awaited<ReturnType<typeof peerRoutes>>, t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  t.mock.timers.reset()
  return { answer, sent }
}

/** Holds the restarted host's resend of what it kept on its way to being held, as any of `route`'s awaits can. */
function holdResend(peer: Awaited<ReturnType<typeof peerRoutes>>) {
  const gate = Promise.withResolvers<void>()
  const state = { held: false }
  const deviceId = peer.account.deviceId.bind(peer.account)
  peer.account.deviceId = async () => {
    if (new Error("where").stack?.includes("#resendKept")) {
      state.held = true
      await gate.promise
    }
    return deviceId()
  }
  return { state, release: () => gate.resolve() }
}

test("a kept answer taken back while the restarted host is sending it again never goes, and is no longer kept", async (t) => {
  const peer = await peerRoutes("lan")
  const { answer, sent } = await heldThroughRepeats(peer, t)
  const resend = holdResend(peer)
  peer.control.linkDown = false
  peer.control.online = true
  const stopping = peer.restart()
  await assert.rejects(within("the call ends", sent))
  const started = await stopping
  await until("the resend is on its way", () => resend.state.held)
  assert.deepEqual((await started.router.heldWrites()).map((held) => [held.requestId, held.waiting]), [["approval", true]], "listed as waiting: Take back shows")
  await within("the take-back ends", started.router.heldWrites(answer))
  const told = heldTold(started.events).at(-1)
  assert.equal(told?.ended?.outcome, "cancelled", "said as taken back")
  resend.release()
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.deepEqual(peer.answers, [], "taken back and said so, so never applied")
  assert.deepEqual(heldTold(started.events).filter((heard) => heard.ended).length, 1, "said once")
  assert.deepEqual(await keptSoon(peer, 0), [], "no longer kept on disk")
  await peer.restart()
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.deepEqual(peer.answers, [], "nor sent at the next start")
})

test("a kept answer whose earlier try may have landed is said as perhaps taken when it's taken back", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  // The owner takes it, and the link drops before its answer comes back: the try's outcome is unknown.
  peer.control.online = peer.control.loseReply = true
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("taken by the owner", () => peer.answers.length > 0)
  peer.control.linkDown = true
  await outlastRepeats(t)
  t.mock.timers.reset()
  const resend = holdResend(peer)
  const stopping = peer.restart()
  await assert.rejects(within("the call ends", sent))
  const started = await stopping
  await until("the resend is on its way", () => resend.state.held)
  await within("the take-back ends", started.router.heldWrites(answer))
  const ended = heldTold(started.events).find((told) => told.ended?.requestId === "approval")?.ended
  assert.deepEqual(peer.answers, ["approval"], "it was applied before the restart")
  assert.ok(ended && ended.outcome === "cancelled" && ended.perhapsTaken, `said ${JSON.stringify(ended)}: as perhaps taken, so the window reads it back`)
  resend.release()
})

test("a kept answer sent again to an owner the cloud finds off waits for it, as perhaps taken by the host that stopped", async (t) => {
  const peer = await peerRoutes("lan")
  const { answer, sent } = await heldThroughRepeats(peer, t)
  // This Mac's link is back, and the gateway says the owner is off: nothing reached it now, but the try before may have.
  peer.control.linkDown = false
  const stopping = peer.restart()
  await assert.rejects(within("the call ends", sent))
  const started = await stopping
  for (let turn = 0; !heldTold(started.events).some((told) => told.held.some((held) => !held.waiting)); turn++) {
    if (turn > 300) assert.fail("never sent again")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  for (let turn = 0; !(await started.router.heldWrites()).some((held) => held.waiting) && !heldTold(started.events).some((told) => told.ended); turn++) {
    if (turn > 300) assert.fail("never held")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(heldTold(started.events).find((told) => told.ended)?.ended, undefined, "not refused as off")
  await within("the take-back ends", started.router.heldWrites(answer))
  await until("said as ended", () => heldTold(started.events).some((told) => told.ended))
  const ended = heldTold(started.events).find((told) => told.ended)?.ended
  assert.ok(ended && ended.outcome === "cancelled" && ended.perhapsTaken, `said ${JSON.stringify(ended)}`)
})

for (const change of ["another device", "another account", "a Thread that runs elsewhere now"] as const)
  test(`an answer kept by a host that stopped isn't sent again as ${change}, and is said as perhaps taken`, async (t) => {
    const peer = await peerRoutes("lan")
    const { sent } = await heldThroughRepeats(peer, t)
    const stopping = peer.restart(async () => {
      // Stopped, the host keeps what it was sending, though its answers end as it stops.
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal((await peer.kept()).length, 1, "kept as the host stopped")
      if (change === "another device") peer.account.deviceId = async () => "6b1e2f3a-4c5d-4e6f-8a7b-9c0d1e2f3a4b"
      else if (change === "another account") peer.account.id = async () => "another-account"
      else peer.moveListed()
    })
    await assert.rejects(within("the call ends", sent))
    peer.control.linkDown = false
    peer.control.online = true
    const started = await stopping
    await until("let go", () => heldTold(started.events).some((told) => told.ended))
    const ended = heldTold(started.events).find((told) => told.ended)?.ended
    assert.ok(ended && ended.outcome === "dropped" && ended.perhapsTaken, `said ${JSON.stringify(ended)}`)
    assert.deepEqual(await started.router.heldWrites(), [])
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.deepEqual(peer.answers, [], "not sent")
    assert.deepEqual(await keptSoon(peer, 0), [], "no longer kept")
  })

test("the same answer given again in another window while it's held is kept as the one operation that went", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const args = [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }]
  const first = peer.router.route("mako:live-permission", args)
  first.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  // Another window, or the card after a reload, gives it again: it joins the one held.
  const second = peer.router.route("mako:live-permission", args)
  second.catch(() => undefined)
  await outlastRepeats(t)
  t.mock.timers.reset()
  await keptSoon(peer, 1)
  // Every write made so far lands well within this.
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.deepEqual((await peer.kept()).map((kept) => kept.operationId), [peer.gatewayIds[0]], "kept as the operation its owner may hold")
  assert.equal(new Set(peer.gatewayIds).size, 1)
})

test("an answer whose gateway try may have landed, refused over a direct route as answered already, is said as perhaps taken", async () => {
  const peer = await peerRoutes("lan")
  peer.control.refuseAgain = true
  // The owner takes it over the gateway, and the reply is lost as the link drops.
  peer.control.online = peer.control.loseReply = true
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  for (let turn = 0; !(await peer.router.heldWrites()).some((held) => held.waiting); turn++) {
    if (turn > 3_000) assert.fail("never held for its device")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.deepEqual(peer.answers, ["approval"])
  // A direct route opens: the answer goes over it as an operation of its own, which the owner refuses as answered.
  await peer.connect()
  await assert.rejects(within("the call ends", sent), /no longer pending/)
  const ended = heldTold(peer.events).find((told) => told.ended)?.ended
  assert.ok(ended && ended.outcome === "unconfirmed", `said ${JSON.stringify(ended)}: read back, not as unsent`)
  assert.deepEqual(peer.answers, ["approval"], "applied once")
})

test("a kept answer that isn't a call this host makes is let go at start, not sent", async (t) => {
  const peer = await peerRoutes("lan")
  const { sent } = await heldThroughRepeats(peer, t)
  const stopping = peer.restart(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const file = join(dirname(peer.file), "kept-answers.json")
    // SAFETY: the host that stopped wrote this file as KeptAnswers' schema says.
    const kept = JSON.parse(await readFile(file, "utf8")) as { answers: { args: unknown[] }[] }
    // Edited in place: an answer no approval or question takes.
    for (const answer of kept.answers) answer.args = [answer.args[0], "approval", { kind: "anything", run: "rm -rf ~" }]
    await writeFile(file, JSON.stringify(kept))
  })
  await assert.rejects(within("the call ends", sent))
  peer.control.linkDown = false
  peer.control.online = true
  const started = await stopping
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual(await started.router.heldWrites(), [], "not listed as on its way")
  assert.deepEqual(peer.answers, [], "not sent")
  assert.deepEqual(await keptSoon(peer, 0), [], "no longer kept")
})

// A kept file whose parts disagree, damaged or not this host's, is let go: never sent where its checks didn't look, nor
// under an id a take-back meanwhile can't find (review-f5-delta2's F1: P1 applied an answer taken back, P2 sent one to
// another Thread).
for (const damage of ["its correlation id isn't one", "its first argument names another conversation", "it shares its correlation id"] as const)
  test(`a kept answer is let go at start, not sent, when ${damage}`, async (t) => {
    const peer = await peerRoutes("lan")
    t.mock.timers.enable({ apis: ["setTimeout"] })
    peer.control.linkDown = true
    const given = ["approval", "approval-2"].map((requestId) =>
      peer.router.route("mako:live-permission", [peer.first.conversation, requestId, { kind: "choice", optionId: "allow" }]))
    for (const sent of given) sent.catch(() => undefined)
    await soon("tried", () => peer.gatewayCalls.length > 1)
    await outlastRepeats(t)
    t.mock.timers.reset()
    await keptSoon(peer, 2)
    const stopping = peer.restart(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const file = join(dirname(peer.file), "kept-answers.json")
      // SAFETY: the host that stopped wrote this file as KeptAnswers' schema says.
      const kept = JSON.parse(await readFile(file, "utf8")) as { answers: { args: unknown[]; correlationId: string }[] }
      const [one, two] = kept.answers
      if (damage === "its correlation id isn't one") one.correlationId = "not-a-uuid"
      else if (damage === "its first argument names another conversation") one.args = [peer.second.conversation, ...one.args.slice(1)]
      else two.correlationId = one.correlationId
      await writeFile(file, JSON.stringify(kept))
    })
    for (const sent of given) await assert.rejects(within("the call ends", sent))
    peer.control.linkDown = false
    peer.control.online = true
    const started = await stopping
    await until("the other sent", () => peer.answers.length > 0 || damage === "it shares its correlation id")
    await new Promise((resolve) => setTimeout(resolve, 200))
    const one = damage === "it shares its correlation id" ? "approval-2" : "approval"
    assert.ok(!peer.answers.includes(one), `the damaged one isn't sent: ${JSON.stringify(peer.answers)}`)
    assert.equal(peer.ownerCalls.filter((channel) => channel === "mako:live-permission").length, peer.answers.length, "nor sent anywhere else")
    assert.ok(!(await started.router.heldWrites()).some((held) => held.requestId === one), "nor listed as on its way")
    assert.ok(!(await keptSoon(peer, 1)).some((kept) => kept.args[1] === one), "and no longer kept")
  })

test("an answer taken back is off the disk as the take-back returns, so a host that crashes then doesn't send it again", async (t) => {
  const peer = await peerRoutes("lan")
  const { answer, sent } = await heldThroughRepeats(peer, t)
  assert.equal((await keptSoon(peer, 1)).length, 1)
  await within("the take-back ends", peer.router.heldWrites(answer))
  assert.deepEqual(await peer.kept(), [], "no longer on disk when the window hears it's taken back")
  await assert.rejects(within("the call ends", sent))
})

test("an answer a try may have landed for, refused by its owner, is said as perhaps taken, whatever path it went", async () => {
  const told: unknown[] = []
  const held = new HeldWrites<EncodedValue>(() => {}, (_held, ended) => void (ended && told.push(ended)))
  const refuse = async (): Promise<EncodedValue> => { throw new Error("That approval is no longer pending on this connection") }
  const of = { kind: "answer" as const, conversationId: "conversation", requestId: "approval" }
  // A host that stopped tried it (review-f5-delta2's P5: said as refused).
  await assert.rejects(within("the tried answer ends", held.deliver("tried", { ...of, owner: "d-owner" }, refuse, { lost: new RuntimeDisconnectedError(true) })))
  await assert.rejects(within("the fresh answer ends", held.deliver("fresh", { ...of, owner: "d-owner", requestId: "fresh" }, refuse)))
  assert.deepEqual(told, [
    { ...of, outcome: "unconfirmed", reason: "That approval is no longer pending on this connection It may have reached its device before the link dropped." },
    { ...of, requestId: "fresh", outcome: "refused", reason: "That approval is no longer pending on this connection" },
  ], "read back after a try that may have landed; refused as that when none can have")
})

test("an answer none of whose tries reached its owner, refused over a direct route that opened, is said as refused", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.gatewayClosing = true
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "gone", { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  // A direct route opens while its first try still repeats over the gateway, which says it didn't deliver it: the next try,
  // once it's held, goes over the route as an operation of its own, and the owner refuses it.
  await peer.connect()
  await outlastRepeats(t)
  t.mock.timers.reset()
  await assert.rejects(within("the call ends", sent), /no longer pending/)
  const ended = heldTold(peer.events).find((told) => told.ended)?.ended
  assert.ok(ended && ended.outcome === "refused", `said ${JSON.stringify(ended)}: refused, as nothing reached it before`)
  assert.equal(peer.direct.length, 1, "over the direct route")
})

test("the kept answers' file holds each answer's words once and never grows past its bound", async () => {
  const file = join(scratch, randomUUID(), "kept-answers.json")
  const kept = new KeptAnswers(file, () => {})
  const answer = (requestId: string, feedback: string) => ({ owner: "d-owner", account: "account", device: "device", conversationId: "conversation",
    channel: "mako:live-permission" as const, args: ["conversation", requestId, { kind: "choice", optionId: "allow", feedback }], correlationId: randomUUID(), operationId: randomUUID() })
  const words = "x".repeat(1000)
  await kept.keep(answer("first", words))
  const text = await readFile(file, "utf8")
  assert.equal(text.split(words).length - 1, 1, "the person's words, once")
  await kept.keep(answer("large", "y".repeat(KEPT_BYTES)))
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).answers.map((held: { args: unknown[] }) => held.args[1]), ["first"], "one past the bound isn't kept")
  assert.ok((await readFile(file)).byteLength <= KEPT_BYTES)
  // Counted in the bytes the file takes (review-f5-delta2's F2: CJK words took the file to 1,200,335 B).
  await kept.keep(answer("wide", "語".repeat(400_000)))
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).answers.map((held: { args: unknown[] }) => held.args[1]), ["first"], "three bytes a character: past the bound")
  const room = Math.floor((KEPT_BYTES - (await readFile(file)).byteLength - 400) / 3)
  await kept.keep(answer("fits", "語".repeat(room)))
  await kept.keep(answer("one more", "語".repeat(200)))
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).answers.map((held: { args: unknown[] }) => held.args[1]), ["first", "fits"], "up to the bound and no further")
  assert.ok((await readFile(file)).byteLength <= KEPT_BYTES, `${(await readFile(file)).byteLength} B`)
  // A file larger than this host keeps isn't one of its own, and isn't read.
  const large = join(scratch, randomUUID(), "kept-answers.json")
  await mkdir(dirname(large), { recursive: true })
  await writeFile(large, JSON.stringify({ version: 1, answers: [answer("foreign", "z".repeat(KEPT_BYTES))] }))
  assert.deepEqual(await new KeptAnswers(large, () => {}).left(), [], "not sent again")
})

test("the kept answers' bound counts the file's wrapper and the comma between two answers, to the byte", async () => {
  const file = join(scratch, randomUUID(), "kept-answers.json")
  const kept = new KeptAnswers(file, () => {})
  const ids = { correlationId: randomUUID(), operationId: randomUUID() }
  const answer = (requestId: string, feedback: string) => ({ owner: "d-owner", account: "account", device: "device", conversationId: "conversation",
    channel: "mako:live-permission" as const, args: ["conversation", requestId, { kind: "choice", optionId: "allow", feedback }], ...ids })
  await kept.keep(answer("first", "x".repeat(1000)))
  const first = (await readFile(file)).byteLength
  // The second answer's own bytes, its words aside; with the comma before it, the file is then exactly the bound.
  const bare = Buffer.byteLength(JSON.stringify(answer("second", "")))
  const fill = KEPT_BYTES - first - 1 - bare
  await kept.keep(answer("second", "y".repeat(fill + 1)))
  assert.equal((await readFile(file)).byteLength, first, "a byte past the bound isn't kept")
  await kept.keep(answer("second", "y".repeat(fill)))
  assert.equal((await readFile(file)).byteLength, KEPT_BYTES, "kept up to the bound's last byte")
})

/** What the host told its windows of the writes it's sending (`held-writes`). */
function heldTold(events: RuntimeEvent[]) {
  return events.filter((event) => event.type === "held-writes").map((event) =>
    decodeRuntimeEvent<Extract<HostEvent, { type: "held-writes" }>>(event.payload))
}

test("a held answer goes again only when its own device may be back, never at another device's events", async (t) => {
  const peer = await peerRoutes("lan", undefined, "elsewhere")
  peer.control.online = true
  await peer.read(peer.other!.conversation)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  // The owner takes the answer and its link drops with the reply on its way: it's held until the owner is heard again.
  peer.control.loseReply = true
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }])
  await soon("tried", () => peer.gatewayCalls.includes("host.live-permission"))
  await outlastRepeats(t)
  const tries = peer.gatewayCalls.filter((op) => op === "host.live-permission").length
  // The other device streams on: twenty of its events reach this Mac.
  const heard = peer.events.filter((event) => event.type === "live-batch").length
  for (let n = 0; n < 20; n++) peer.other!.batch()
  await soon("the other device's events", () => peer.events.filter((event) => event.type === "live-batch").length >= heard + 20)
  await outlastRepeats(t)
  assert.equal(peer.gatewayCalls.filter((op) => op === "host.live-permission").length, tries, "another device's events send nothing again")
  // The owner's own events say it's there: the answer goes once more, and its first reply is the answer.
  peer.control.online = true
  peer.batch()
  assert.ok((await settles("the answer's call ends", sent)).handled)
  assert.equal(peer.gatewayCalls.filter((op) => op === "host.live-permission").length, tries + 1)
  assert.deepEqual(peer.answers, ["approval"])
})

test("the host tells every window which answers it's sending, and how a held one ended", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
  await soon("tried", () => peer.gatewayCalls.length > 0)
  assert.deepEqual(heldTold(peer.events).at(-1), { type: "held-writes", held: [answer] }, "said as on its way at once")
  await outlastRepeats(t)
  assert.deepEqual((await peer.router.heldWrites()), [{ ...answer, waiting: true }], "a window that comes back reads it, waiting for its device")
  peer.control.online = true
  peer.control.linkDown = false
  peer.link()
  assert.ok((await settles("the answer's call ends", sent)).handled)
  assert.deepEqual(heldTold(peer.events).at(-1), { type: "held-writes", held: [], ended: { ...answer, outcome: "taken" } })
  assert.deepEqual((await peer.router.heldWrites()), [])
})

test("a held answer the person takes back is never sent again, and the card hears so", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  const tries = peer.gatewayCalls.length
  assert.deepEqual((await settles("the take-back ends", peer.router.heldWrites(answer))), [])
  await assert.rejects(settles("the call ends", sent), /took your answer back/)
  peer.control.online = true
  peer.control.linkDown = false
  peer.link()
  await soon("back", () => true)
  assert.equal(peer.gatewayCalls.length, tries, "nothing goes once it's taken back")
  assert.deepEqual(peer.answers, [])
  assert.partialDeepStrictEqual(heldTold(peer.events).at(-1), { held: [], ended: { ...answer, outcome: "cancelled" } })
})

test("an answer held for a Thread the account no longer lists here is let go, and the card hears why", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  t.mock.timers.reset()
  peer.unlist()
  await assert.rejects(within("the call ends", sent), /no longer listed/)
  assert.partialDeepStrictEqual(heldTold(peer.events).at(-1), { held: [], ended: { ...answer, outcome: "dropped" } })
})

// A device whose link blips for less than the account's quiet threshold is never said quiet, and one whose agent waits
// for this very answer sends no events: the gateway keeps the call for its next link, so nothing here waits or asks.
test("an answer to a device whose link blips is kept by the gateway for its next link, and taken once, with nothing polling", async () => {
  const peer = await peerRoutes("lan", undefined, undefined, { nextLinkWaitMs: 60_000 })
  peer.control.online = true
  await peer.read()
  await peer.ownerDrops()
  const calls = peer.gatewayCalls.length
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }])
  await until("sent", () => peer.gatewayCalls.length > calls)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(peer.answers, [])
  await peer.ownerLinks()
  assert.ok((await within("the answer's call ends", sent)).handled)
  assert.deepEqual(peer.answers, ["approval"], "taken once, on its next link")
  assert.deepEqual(peer.gatewayCalls.slice(calls), ["host.live-permission"], "sent once from here, and nothing asked whether the device is back")
})

test("an answer on its way as its device's link drops is carried to its next link, and taken once, with nothing polling", async () => {
  const peer = await peerRoutes("lan", undefined, undefined, { nextLinkWaitMs: 60_000 })
  peer.control.online = true
  await peer.read()
  peer.control.ownerStalls = true
  const calls = peer.gatewayCalls.length
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }])
  await until("on its way", () => peer.ownerCalls.includes("mako:live-permission"))
  await peer.ownerDrops()
  peer.control.ownerStalls = false
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual((await peer.router.heldWrites()), [{ kind: "answer", conversationId: peer.first.conversation, requestId: "approval" }], "on its way, not held waiting here")
  await peer.ownerLinks()
  assert.ok((await within("the answer's call ends", sent)).handled)
  assert.deepEqual(peer.answers, ["approval"], "taken once, on its next link")
  assert.deepEqual(peer.gatewayCalls.slice(calls), ["host.live-permission"], "sent once from here, and nothing asked whether the device is back")
})

test("an answer whose device stayed away past the quiet threshold with it on its way waits here, and goes once the account says it woke", async (t) => {
  const peer = await peerRoutes("lan", undefined, undefined, { nextLinkWaitMs: 50 })
  peer.control.online = true
  await peer.read()
  peer.control.ownerStalls = true
  // Every timer is mocked from before the answer goes, so one armed as it starts to wait would show below.
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const calls = peer.gatewayCalls.length
  const answer = { conversationId: peer.first.conversation, requestId: "approval" }
  let settled = false
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }]).finally(() => (settled = true))
  await soon("on its way", () => peer.ownerCalls.includes("mako:live-permission"))
  await peer.ownerDrops()
  peer.control.ownerStalls = false
  // The gateway's wait ends: whether the device took it is unknown, so it's held here for the device.
  for (let step = 0; step < 400 && !(await peer.router.heldWrites()).some((held) => held.waiting); step++) {
    t.mock.timers.tick(250)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  assert.ok((await peer.router.heldWrites()).some((held) => held.waiting), "held for its device")
  const waiting = peer.gatewayCalls.length
  peer.quiet(2)
  // A minute away: nothing here is timed to ask.
  for (let step = 0; step < 12; step++) {
    t.mock.timers.tick(5_000)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  t.mock.timers.reset()
  assert.equal(settled, false)
  assert.equal(peer.gatewayCalls.length, waiting, "nothing goes, and nothing asks whether it's back, while it waits")
  assert.deepEqual(new Set(peer.gatewayCalls.slice(calls)), new Set(["host.live-permission"]))
  await peer.ownerLinks()
  peer.wake(3)
  assert.ok((await settles("the answer's call ends", sent)).handled)
  assert.deepEqual(peer.answers, ["approval"], "taken once, once it woke")
  assert.equal(peer.gatewayCalls.length, waiting + 1, "sent once more as it woke")
  assert.equal(new Set(peer.gatewayIds.slice(calls)).size, 1, "every try the same operation")
})

test("an answer taken back while a try is on its way stays on its way until that try ends, and given again goes after it", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.holdRefusal = true
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const args = [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }]
  const sent = peer.router.route("mako:live-permission", args)
  sent.catch(() => undefined)
  await soon("on its way", () => peer.gatewayCalls.length > 0)
  assert.deepEqual((await settles("the take-back ends", peer.router.heldWrites(answer))), [answer], "it may still land, so it isn't free to answer again yet")
  assert.deepEqual(heldTold(peer.events).at(-1), { type: "held-writes", held: [answer] }, "every window hears it's no longer waiting")
  // Given again while that try is out: it doesn't join the one taken back, and goes once that try ends.
  const again = peer.router.route("mako:live-permission", args)
  peer.control.online = true
  peer.control.holdRefusal = false
  peer.refused.resolve()
  await assert.rejects(settles("the call ends", sent), /took your answer back/)
  assert.ok((await settles("the call made again ends", again)).handled, "the answer given again went")
  assert.deepEqual(peer.answers, ["approval"], "once")
})

test("an answer taken back after a try may have reached its device ends said as perhaps taken", async (t) => {
  const peer = await peerRoutes("lan")
  peer.control.online = true
  await peer.read()
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.loseReply = true
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  assert.deepEqual((await settles("the take-back ends", peer.router.heldWrites(answer))), [])
  await assert.rejects(settles("the call ends", sent), /may have reached its device/)
  assert.deepEqual(heldTold(peer.events).at(-1)?.ended, { ...answer, outcome: "cancelled", reason: "You took your answer back before it was sent.", perhapsTaken: true })
})

for (const why of ["moved to a cloud Thread", "under another account"] as const)
  test(`an answer held for a Thread ${why} is let go, and the card hears why`, async (t) => {
    const peer = await peerRoutes("lan")
    t.mock.timers.enable({ apis: ["setTimeout"] })
    peer.control.linkDown = true
    const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
    const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
    sent.catch(() => undefined)
    await soon("tried", () => peer.gatewayCalls.length > 0)
    await outlastRepeats(t)
    t.mock.timers.reset()
    if (why === "moved to a cloud Thread") peer.move()
    else peer.change()
    await assert.rejects(within("the call ends", sent), why === "moved to a cloud Thread" ? /This Thread moved, so/ : /another account/)
    assert.partialDeepStrictEqual(heldTold(peer.events).at(-1), { held: [], ended: { ...answer, outcome: "dropped" } })
  })

// A held answer never marks its device off: this Mac's own link was down, not the device, so another answer to it is
// held too rather than refused as off, and the next one after it was taken goes live.
test("a second answer to the same device while the first is held is held too, not refused as off", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const first = peer.router.route("mako:live-permission", [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }])
  first.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  let outcome = "pending"
  const second = peer.router.route("mako:live-permission", [peer.second.conversation, "approval-2", { kind: "choice", optionId: "allow" }])
  second.then(() => (outcome = "handled"), (error: Error) => (outcome = error.message))
  await soon("settled or tried", () => outcome !== "pending" || peer.gatewayCalls.filter((op) => op === "host.live-permission").length > 1)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(outcome, "pending", "held, not refused as off")
  await outlastRepeats(t)
  assert.deepEqual((await peer.router.heldWrites()).map((held) => [held.requestId, held.waiting]), [["approval", true], ["approval-2", true]])
  peer.control.online = true
  peer.control.linkDown = false
  peer.link()
  assert.ok((await settles("the first call ends", first)).handled)
  assert.ok((await settles("the second call ends", second)).handled)
  assert.deepEqual(peer.answers.toSorted(), ["approval", "approval-2"])
})

test("once a held answer is taken, the next answer to that device goes live, not refused as off", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  peer.control.linkDown = true
  const first = peer.router.route("mako:live-permission", [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }])
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  peer.control.online = true
  peer.control.linkDown = false
  peer.link()
  assert.ok((await settles("the first call ends", first)).handled)
  const next = await settles("the next call ends", peer.router.route("mako:live-permission", [peer.first.conversation, "approval-2", { kind: "choice", optionId: "allow" }])).then(() => "handled", (error: Error) => error.message)
  assert.equal(next, "handled")
  assert.deepEqual(peer.answers, ["approval", "approval-2"])
})

/** The account says the device is asleep, as it does once its link has been down 30 seconds. */
async function asleep(peer: Awaited<ReturnType<typeof peerRoutes>>, seq: number) {
  peer.quiet(seq)
  await until("the account says it's asleep", () => peer.router.summaries().some((summary) => summary.quietSince !== undefined))
}

// The gateway refuses a call to a device only once its link has been down as long as it keeps one (`nextLinkWaitMs`), as
// the account says it's asleep; it says it woke (`device-quiet`, `since: null`) once its link is back.
for (const found of ["the account said so first", "the gateway refused it first", "a read found it off first"] as const)
  test(`an answer to a device that's asleep (${found}) waits for it to wake, and is taken there once`, async () => {
    const peer = await peerRoutes("lan")
    if (found === "a read found it off first") {
      peer.control.online = true
      await peer.read()
      peer.control.online = false
      assert.equal(await peer.read(), null, "read from its copy while it's off")
    }
    if (found !== "the gateway refused it first") await asleep(peer, 2)
    const answer = [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }]
    let settled = false
    const sent = peer.router.route("mako:live-permission", answer).finally(() => (settled = true))
    // The same answer from another window, or the card after a reload, joins the one waiting.
    const again = peer.router.route("mako:live-permission", answer)
    await until("refused as off", () => peer.gatewayCalls.includes("host.live-permission"))
    if (found === "the gateway refused it first") await asleep(peer, 2)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(settled, false, "it waits, not refused as off")
    assert.deepEqual(peer.answers, [])
    peer.control.online = true
    peer.wake(3)
    assert.ok((await within("the answer's call ends", sent)).handled)
    assert.ok((await within("the call made again ends", again)).handled)
    assert.deepEqual(peer.answers, ["approval"], "the device takes it once")
    const ids = peer.gatewayIds.filter((_, index) => peer.gatewayCalls[index] === "host.live-permission")
    assert.equal(new Set(ids).size, 1, "every try was the same operation")
  })

test("an answer refused as off while the account doesn't call its device quiet goes once the account says it linked, with nothing looking meanwhile", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  // The gateway couldn't keep the call while the device was only relinking: refused as off, while the account never
  // saw it away long enough to call it quiet.
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "approval", { kind: "choice", optionId: "allow" }])
  let settled = false
  void sent.finally(() => (settled = true)).catch(() => undefined)
  await soon("refused as off", () => peer.gatewayCalls.includes("host.live-permission"))
  peer.control.online = true
  const calls = peer.gatewayCalls.length
  // A minute passes: nothing here looks for the device, so nothing is sent or asked.
  for (let step = 0; step < 4; step++) {
    t.mock.timers.tick(15_000)
    for (let turn = 0; turn < 20; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
  }
  assert.equal(settled, false, "it waits for the account's word")
  assert.deepEqual(peer.gatewayCalls.slice(calls), [], "no look, no try")
  // The device links again: the account says so, though it never called it quiet (`device-quiet` with no `since`).
  peer.wake(2)
  // Nothing else wakes it: no peer is marked off, so no check of the device answers first.
  await soon("taken on the account's word alone", () => peer.answers.length > 0)
  assert.ok((await settles("the answer's call ends", sent)).handled)
  assert.deepEqual(peer.answers, ["approval"], "taken once")
})

test("the account saying again that a device linked starts its reads again only when this Mac had it away", async (t) => {
  const peer = await peerRoutes("lan", undefined, undefined, {}, { peerFolder: join(scratch, randomUUID()) })
  // Each time this Mac's reads of a device start again: any read on its way there is cut off and sent again.
  const restarted: string[] = []
  const reconnect = DesktopPeerReading.prototype.reconnect
  t.mock.method(DesktopPeerReading.prototype, "reconnect", function (this: DesktopPeerReading, device?: string) {
    if (device) restarted.push(device)
    return reconnect.call(this, device)
  })
  const device = peer.first.runsOn.kind === "device" ? peer.first.runsOn.deviceId : ""
  // The device is up: the account says it linked again after each call the gateway refused as off.
  for (const seq of [2, 3, 4]) peer.wake(seq)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.deepEqual(restarted, [], "a read on its way to a device that's up is left alone")
  // Away long enough to be called quiet, then linked: its reads start again, once.
  peer.quiet(5)
  await until("held quiet", () => peer.router.summaries().some((summary) => summary.quietSince !== undefined))
  peer.wake(6)
  await until("its reads start again", () => restarted.length > 0)
  assert.deepEqual(restarted, [device])
})

test("the account saying a device linked starts its reads again when they paused as its link dropped, though the list never held it quiet", async (t) => {
  const peer = await peerRoutes("lan", undefined, undefined, {}, { peerFolder: join(scratch, randomUUID()) })
  const restarted: string[] = []
  const reconnect = DesktopPeerReading.prototype.reconnect
  t.mock.method(DesktopPeerReading.prototype, "reconnect", function (this: DesktopPeerReading, device?: string) {
    if (device) restarted.push(device)
    return reconnect.call(this, device)
  })
  const device = peer.first.runsOn.kind === "device" ? peer.first.runsOn.deviceId : ""
  // Its last read failed as its link dropped (`PeerReadingWindow`'s own tests drive that): reads of it wait for a word.
  t.mock.method(DesktopPeerReading.prototype, "paused", (paused: string) => paused === device)
  // And each word reaches the reads, so one out as it came, that then fails, is read again rather than paused.
  const linked: string[] = []
  const link = DesktopPeerReading.prototype.linked
  t.mock.method(DesktopPeerReading.prototype, "linked", function (this: DesktopPeerReading, heard: string) {
    linked.push(heard)
    return link.call(this, heard)
  })
  peer.wake(2)
  await until("its reads start again", () => restarted.includes(device))
  assert.deepEqual(linked, [device])
})

test("the account saying a device linked starts its reads again when this Mac found it off, though the list never held it quiet", async (t) => {
  const peer = await peerRoutes("lan", undefined, undefined, {}, { peerFolder: join(scratch, randomUUID()) })
  const restarted: string[] = []
  const reconnect = DesktopPeerReading.prototype.reconnect
  t.mock.method(DesktopPeerReading.prototype, "reconnect", function (this: DesktopPeerReading, device?: string) {
    if (device) restarted.push(device)
    return reconnect.call(this, device)
  })
  const device = peer.first.runsOn.kind === "device" ? peer.first.runsOn.deviceId : ""
  // Its reads aren't paused: only this Mac's finding it off says it was away.
  t.mock.method(DesktopPeerReading.prototype, "paused", () => false)
  // The device is the account's: these peer routes never hand their reads the account's list.
  t.mock.method(DesktopPeerReading.prototype, "member", (member: string) => member === device)
  peer.control.online = true
  await until("listed", () => peer.router.summaries().some((summary) => summary.session.id === peer.first.conversation))
  let opened = false
  for (let turn = 0; turn < 50 && !opened; turn++) opened = await peer.read().then(() => true, async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    return false
  })
  assert.ok(opened, "read while it's up")
  // A blip shorter than quiet: a read the gateway refuses as off finds the device off here, while the list never
  // calls it quiet.
  peer.control.online = false
  await assert.rejects(peer.read(), /is off/, "found off")
  // This Mac's own check of it gets no answer (the gateway still refuses it): only the account's word that it linked
  // starts its reads again.
  const before = restarted.length
  peer.wake(2)
  await until("its reads start again", () => restarted.slice(before).includes(device))
})

test("an answer held for a device the gateway can't reach goes over a direct route to it as that route opens", async () => {
  const peer = await peerRoutes("lan")
  // The device lost its internet but this Mac shares its network: the gateway refuses the answer as off, and holds it.
  const answer = { kind: "answer" as const, conversationId: peer.first.conversation, requestId: "approval" }
  const sent = peer.router.route("mako:live-permission", [answer.conversationId, answer.requestId, { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await until("held for its device", async () => (await peer.router.heldWrites()).some((held) => held.waiting))
  assert.deepEqual(peer.answers, [])
  // The direct route opening is the only sign: the account says nothing, and the device sends no events.
  await peer.connect()
  await until("taken over the direct route", () => peer.answers.length > 0)
  assert.ok((await within("the answer's call ends", sent)).handled)
  assert.deepEqual(peer.answers, ["approval"], "taken once")
  assert.ok(peer.direct.some((op) => op.op === "host.live-permission"), "over the direct route")
})

test("an answer that waited for its device says the device's refusal once it wakes, as one answered there already", async () => {
  const peer = await peerRoutes("lan")
  const sent = peer.router.route("mako:live-permission", [peer.first.conversation, "gone", { kind: "choice", optionId: "allow" }])
  sent.catch(() => undefined)
  await until("refused as off", () => peer.gatewayCalls.includes("host.live-permission"))
  await asleep(peer, 2)
  peer.control.online = true
  peer.wake(3)
  await assert.rejects(within("the call ends", sent), /no longer pending/)
  assert.deepEqual(peer.answers, [])
})

/** A device whose owner this Mac has heard (its epoch), with its link to it about to go down. */
async function heardPeer(t: TestContext) {
  const peer = await peerRoutes("lan")
  peer.control.online = true
  assert.equal((await peer.read())?.epoch, "owner")
  peer.batch()
  await until("the owner's events heard", () => peer.events.some((event) => event.type === "live-batch"))
  peer.gatewayCalls.length = peer.gatewayIds.length = 0
  t.mock.timers.enable({ apis: ["setTimeout"] })
  return peer
}

/** The ids of the resends that went: each try of one is the same operation. */
function resends(peer: { gatewayCalls: string[]; gatewayIds: string[] }): string[] {
  return peer.gatewayIds.filter((_, at) => peer.gatewayCalls[at] === "host.live-resend")
}

/** Holds a message sent while the link is down through the call's repeats and more, then brings the link back. */
async function heldThenBack(t: TestContext, peer: Awaited<ReturnType<typeof heardPeer>>, sent: Promise<unknown>, back = () => {}) {
  let settled = false
  void sent.finally(() => (settled = true)).catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  await outlastRepeats(t)
  assert.equal(settled, false, "the message is held, not failed as one to check")
  // It went again once at once, as its owner might have been back: still away, it refused it unapplied, and nothing
  // more goes until the link is back.
  assert.equal(resends(peer).length, 1, "once at once, then nothing until the link is back")
  assert.ok(!peer.gatewayCalls.includes("host.live-state"), "nothing asks whether its owner is back")
  back()
  peer.control.online = true
  peer.control.linkDown = false
  peer.link()
}

test("a message lost before its owner took it goes back to its outbox at once, and is never held to go again", async (t) => {
  const peer = await heardPeer(t)
  peer.control.gatewayClosing = true
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []])
  void sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  await assert.rejects(settles("the call ends", sent), (error) => error instanceof RuntimeDisconnectedError && !error.unconfirmed, "known unsent: its outbox sends it again, in order")
  assert.deepEqual((await peer.router.heldWrites()), [])
  assert.deepEqual(heldTold(peer.events), [], "never shown as held")
  peer.control.gatewayClosing = false
  peer.link()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.ok(!peer.gatewayCalls.includes("host.live-resend"), "nothing goes again from here")
  assert.deepEqual(peer.prompts, [])
})

test("a message whose answer was lost after its owner took it is held, goes again once when the link is back, and is taken once", async (t) => {
  const peer = await heardPeer(t)
  peer.control.loseReply = true
  const message = [peer.first.conversation, "request", "hello", []]
  const sent = peer.router.route("mako:live-prompt", message)
  // The same message from another window, or the outbox after a reload, joins the one held.
  const again = peer.router.route("mako:live-prompt", message)
  await heldThenBack(t, peer, sent)
  const answer = await settles("the call ends", sent)
  assert.ok(answer.handled)
  assert.deepEqual(decodeRuntimeValue(answer.value), { id: "request", text: "hello", status: "queued" }, "the owner's receipt, as the first would have had it")
  assert.ok((await settles("the call made again ends", again)).handled)
  assert.deepEqual(peer.prompts, ["request"], "the harness gets it once")
  assert.equal(new Set(resends(peer)).size, 1, "it went again as one operation, checked by its owner")
  const held = { kind: "message", conversationId: peer.first.conversation, requestId: "request" }
  assert.deepEqual(heldTold(peer.events), [
    { type: "held-writes", held: [{ ...held, waiting: true }] },
    { type: "held-writes", held: [held] },
    { type: "held-writes", held: [], ended: { ...held, outcome: "taken" } },
  ], "shown once it was held, never as it first went, as waiting until it went again, and said as taken")
})

test("a resend whose own reply is lost is held again, goes again as the same operation, and is taken once", async (t) => {
  const peer = await heardPeer(t)
  peer.control.loseReply = true
  let settled = false
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []])
  void sent.finally(() => (settled = true)).catch(() => undefined)
  // As the link comes back, the resend reaches the owner and its reply is lost too.
  await heldThenBack(t, peer, sent, () => (peer.control.loseReply = true))
  await soon("the resend tried", () => resends(peer).length > 1)
  await outlastRepeats(t)
  await outlastRepeats(t)
  assert.equal(settled, false, "held again, not ended as one its owner can't say")
  peer.control.online = true
  peer.link()
  const answer = await settles("the call ends", sent)
  assert.ok(answer.handled)
  assert.deepEqual(decodeRuntimeValue(answer.value), { id: "request", text: "hello", status: "queued" })
  assert.deepEqual(peer.prompts, ["request"], "the harness gets it once")
  assert.equal(new Set(resends(peer)).size, 1, "every resend the same operation")
})

test("a steer whose answer was lost goes again once through its owner's check, and its turn gets it once", async (t) => {
  const peer = await heardPeer(t)
  peer.control.loseReply = true
  const steer = { kind: "steer", id: randomUUID(), requestId: randomUUID(), text: "this way instead", attachments: [] }
  const sent = peer.router.route("mako:live-action", [peer.first.conversation, steer])
  // Made again under its id (another window, a reload): it joins the one held.
  const again = peer.router.route("mako:live-action", [peer.first.conversation, { ...steer }])
  await heldThenBack(t, peer, sent)
  const answer = await settles("the call ends", sent)
  assert.ok(answer.handled)
  assert.deepEqual(decodeRuntimeValue(answer.value), { id: steer.id, status: "steered" })
  assert.ok((await settles("the call made again ends", again)).handled)
  assert.deepEqual(peer.prompts, [steer.id], "the turn gets it once")
  assert.equal(new Set(resends(peer)).size, 1, "as one operation")
})

for (const owner of ["restored without its receipt", "a build before the resend"] as const)
  test(`a message whose answer was lost is never taken again by an owner ${owner}`, async (t) => {
    const peer = await heardPeer(t)
    peer.control.loseReply = true
    const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []])
    await heldThenBack(t, peer, sent, () => {
      if (owner === "a build before the resend") return void (peer.control.older = true)
      // A cloud machine made again from the Thread's save, taken before the message: a new process with no receipt.
      peer.control.epoch = "restored"
      peer.receipts.clear()
      // Its events reach this Mac first: what the message's first went to stays what it goes again to.
      peer.batch()
    })
    await assert.rejects(settles("the call ends", sent), (error) => error instanceof RuntimeDisconnectedError && error.unconfirmed, "it ends as a message to follow by its receipt")
    assert.deepEqual(peer.prompts, ["request"], "the harness got it once, from the first")
    assert.equal(peer.ownerCalls.filter((call) => call === "mako:live-prompt").length, 1, "the owner never took it again")
    assert.equal(heldTold(peer.events).at(-1)?.ended?.outcome, "unconfirmed", "its row hears to follow it by its receipt")
  })

// A message settles by its request id on its owner (`LiveConversations.submit`), so the gateway carries one on its way
// to the owner's next link as it does an answer: nothing here holds it, sends it again or asks after its owner.
test("a message on its way as its device's link blips is carried to its next link, and taken once, with nothing polling", async (t) => {
  const peer = await peerRoutes("lan", undefined, undefined, { nextLinkWaitMs: 60_000 })
  peer.control.online = true
  await peer.read()
  peer.control.ownerStalls = true
  const calls = peer.gatewayCalls.length
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []])
  await until("on its way", () => peer.ownerCalls.includes("mako:live-prompt"))
  // Nothing here is timed while the link is down: a timer that ran would wait forever.
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  await peer.ownerDrops()
  peer.control.ownerStalls = false
  await soon("the owner gone", () => true)
  await peer.ownerLinks()
  const answer = await settles("the call ends", sent)
  t.mock.timers.reset()
  assert.ok(answer.handled)
  assert.deepEqual(decodeRuntimeValue(answer.value), { id: "request", text: "hello", status: "queued" }, "the owner's receipt")
  assert.deepEqual(peer.prompts, ["request"], "the harness gets it once")
  assert.deepEqual(peer.gatewayCalls.slice(calls), ["host.live-prompt"], "sent once from here: never again, never checked, never asked after its owner")
  assert.deepEqual((await peer.router.heldWrites()), [])
  assert.deepEqual(heldTold(peer.events), [], "never held here")
})

// The gateway answers a message it couldn't carry across its owner's relink as unknown once the owner is back, and
// nothing else may follow: the owner's quiet moment never came, and its agent may have nothing to say. That answer
// is the word, so the message goes again once at once, through its owner's check.
test("a message the gateway answers unknown as its owner relinks goes again at once, and is taken once, with nothing else to wake it", async (t) => {
  const peer = await heardPeer(t)
  peer.control.unknownAtRelink = true
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []])
  const answer = await settles("the call ends", sent)
  assert.ok(answer.handled)
  assert.deepEqual(decodeRuntimeValue(answer.value), { id: "request", text: "hello", status: "queued" }, "the owner's receipt")
  assert.deepEqual(peer.prompts, ["request"], "the harness gets it once")
  assert.deepEqual(peer.gatewayCalls, ["host.live-prompt", "host.live-resend"], "once more, checked by its owner, and nothing else")
})

test("a message the gateway answers unknown waits behind an older one of its conversation still held, and goes after it", async (t) => {
  const peer = await heardPeer(t)
  // The first is answered unknown with its owner away: held, perhaps taken.
  peer.control.online = false
  peer.control.unknown = true
  const first = peer.router.route("mako:live-prompt", [peer.first.conversation, "first", "first", []])
  first.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  await outlastRepeats(t)
  await soon("the first held", async () => (await peer.router.heldWrites()).some((held) => held.requestId === "first" && held.waiting))
  // Its owner is back, and the gateway answers the second unknown too, never having delivered it.
  peer.control.unknown = false
  peer.control.online = peer.control.unknownUntaken = true
  const second = peer.router.route("mako:live-prompt", [peer.first.conversation, "second", "second", []])
  second.catch(() => undefined)
  await outlastRepeats(t)
  await soon("the second held", async () => (await peer.router.heldWrites()).some((held) => held.requestId === "second" && held.waiting))
  assert.deepEqual(peer.prompts, [], "not sent again at once past the first")
  peer.link()
  assert.ok((await settles("the first call ends", first)).handled)
  assert.ok((await settles("the second call ends", second)).handled)
  assert.deepEqual(peer.prompts, ["first", "second"], "in the order they were made")
})

test("a write whose try is out as its owner is back goes on first; the ones made after it wait for its answer", async () => {
  const writes = new HeldWrites<string>(() => {}, () => {})
  const order: string[] = []
  // An answer, its first try out and slow, and its next slow too.
  const answerTry = Promise.withResolvers<string>()
  const answerAgain = Promise.withResolvers<string>()
  let answerTries = 0
  const answer = writes.deliver("answer", { kind: "answer", conversationId: "c", requestId: "answer", owner: "o" }, () => {
    if (answerTries++ === 0) return answerTry.promise
    return answerAgain.promise.then((value) => (order.push(value), value))
  })
  // A message made after it, lost after it may have reached its owner: held.
  const message = writes.deliver("message", { kind: "message", conversationId: "c", requestId: "message", owner: "o" },
    () => Promise.reject(new RuntimeDisconnectedError(true)), { again: async () => { order.push("message"); return { value: "message" } } })
  await until("the message held", () => writes.held().some((held) => held.requestId === "message" && held.waiting))
  // The owner is back as the answer's try is still out.
  writes.back("o")
  for (let turn = 0; turn < 20; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(order, [], "the message waits for the answer's try")
  // That try fails before reaching the owner: the answer is held, and goes again before the message.
  answerTry.reject(new RuntimeDisconnectedError(false))
  await until("the answer tried again", () => answerTries === 2)
  for (let turn = 0; turn < 20; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(order, [], "the message waits for the answer's next try too")
  answerAgain.resolve("answer")
  assert.equal(await within("the answer ends", answer), "answer")
  assert.equal(await within("the message ends", message), "message")
  assert.deepEqual(order, ["answer", "message"])
})

/**
 * A message lost after it may have reached its owner (`RuntimeDisconnectedError`, unconfirmed), whose first `away`
 * resends find the owner away (held), and whose later ones are taken, or answered by `later`.
 */
function lostMessage(writes: HeldWrites<string>, conversationId: string, requestId: string, owner: string, resent: string[], later?: () => Promise<{ value: string } | undefined>, away = 1) {
  let resends = 0
  return writes.deliver(requestId, { kind: "message", conversationId, requestId, owner }, () => Promise.reject(new RuntimeDisconnectedError(true)), {
    again: async () => {
      if (resends++ < away) throw new OwnerUnavailableError(false)
      if (later) return later()
      resent.push(requestId)
      return { value: requestId }
    },
  })
}

test("a message held only behind an older write goes once that write ends, however it ended", async () => {
  const writes = new HeldWrites<string>(() => {}, () => {})
  const resent: string[] = []
  // The older one's owner can't say it never took it: held, waiting for a sign.
  const older = lostMessage(writes, "c", "older", "o", resent, async () => undefined)
  older.catch(() => undefined)
  await until("the older held", () => writes.held().some((held) => held.requestId === "older" && held.waiting))
  // The newer one, its owner back, waits only for the older one: it doesn't go at once.
  const newer = lostMessage(writes, "c", "newer", "o", resent, undefined, 0)
  await until("the newer held behind it", () => writes.held().some((held) => held.requestId === "newer" && held.waiting))
  assert.deepEqual(resent, [], "not past the older one")
  // The person dismisses the older one: nothing else will come, and the newer one goes.
  assert.ok(writes.cancel({ kind: "message", conversationId: "c", requestId: "older" }))
  await assert.rejects(within("the older write ends", older))
  assert.equal(await within("the newer write ends", newer), "newer")
  assert.deepEqual(resent, ["newer"])
})

test("an owner that takes a write gets what's held for it, in other conversations too", async () => {
  const writes = new HeldWrites<string>(() => {}, () => {})
  const resent: string[] = []
  const held = lostMessage(writes, "c1", "held", "o", resent)
  await until("held", () => writes.held().some((each) => each.requestId === "held" && each.waiting))
  // A write to another of that owner's conversations is taken: the owner is back.
  assert.equal(await within("the other write ends", writes.deliver("other", { kind: "answer", conversationId: "c2", requestId: "other", owner: "o" }, async () => "other")), "other")
  assert.equal(await within("the held write ends", held), "held")
  assert.deepEqual(resent, ["held"])
})

test("a held write taken back just as it's woken doesn't go", async () => {
  const writes = new HeldWrites<string>(() => {}, () => {})
  const resent: string[] = []
  const held = lostMessage(writes, "c", "held", "o", resent)
  held.catch(() => undefined)
  await until("held", () => writes.held().some((each) => each.requestId === "held" && each.waiting))
  writes.back("o")
  assert.ok(writes.cancel({ kind: "message", conversationId: "c", requestId: "held" }))
  await assert.rejects(within("the held write ends", held))
  assert.deepEqual(resent, [], "never sent again")
})

test("a message whose resend its owner refuses after taking the first ends as a lost reply, never as refused", async (t) => {
  const peer = await heardPeer(t)
  peer.control.loseReply = true
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []])
  sent.catch(() => undefined)
  // The owner took it; as the link comes back it's rewinding its workspace, and refuses every message for now.
  await heldThenBack(t, peer, sent, () => (peer.control.rewinding = true))
  await assert.rejects(settles("the call ends", sent), (error) => error instanceof RuntimeDisconnectedError && error.unconfirmed, "followed by its receipt, which says it was taken")
  assert.deepEqual(peer.prompts, ["request"], "the harness got it once")
  assert.partialDeepStrictEqual(heldTold(peer.events).at(-1), { held: [], ended: { kind: "message", requestId: "request", outcome: "unconfirmed" } })
})

test("a resend refused where its owner holds nothing under its id says the refusal; where it holds the id, it's unproven", async () => {
  const refuse = async (): Promise<EncodedValue> => { throw new AdmissionRefusedError("Wait for the workspace rewind to finish before sending") }
  const resentArgs = (args: JsonValue[]): ResentArgument[] => args.map((value) => ({ kind: "value", value }))
  const carried = resentArgs(["conversation", "request", "hello", []])
  assert.deepEqual(await takeResent("e", "conversation", "e", carried, refuse, () => false), { kind: "refused", reason: "Wait for the workspace rewind to finish before sending" })
  assert.deepEqual(await takeResent("e", "conversation", "e", carried, refuse, (id) => id === "request"), { kind: "unproven" })
  // A steer is kept under its own id, and under the message id it goes as when its turn is over.
  const steer = resentArgs(["conversation", { kind: "steer", id: "steer", requestId: "as-message", text: "this way" }])
  assert.deepEqual(await takeResent("e", "conversation", "e", steer, refuse, (id) => id === "as-message"), { kind: "unproven" })
})

test("a message held after its answer was lost says the owner's refusal once it's back", async (t) => {
  const peer = await heardPeer(t)
  peer.control.loseReply = true
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "refuse me", []])
  await heldThenBack(t, peer, sent)
  await assert.rejects(settles("the call ends", sent), (error) => error instanceof AdmissionRefusedError && /provider switch is pending/.test(error.message))
  assert.deepEqual(peer.prompts, [])
  assert.equal(heldTold(peer.events).at(-1)?.ended?.outcome, "refused", "its row says it wasn't sent, and can send it again")
})

test("a held message let go as its Thread moves is never sent again, and is said as perhaps taken", async (t) => {
  const peer = await heardPeer(t)
  peer.control.loseReply = true
  const held = { kind: "message" as const, conversationId: peer.first.conversation, requestId: "request" }
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []])
  void sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  assert.deepEqual((await peer.router.heldWrites()), [{ ...held, waiting: true }])
  const tried = resends(peer).length
  t.mock.timers.reset()
  peer.move()
  await assert.rejects(within("the call ends", sent), (error) => error instanceof RuntimeDisconnectedError && error.unconfirmed && /This Thread moved/.test(error.message))
  assert.deepEqual(heldTold(peer.events).at(-1)?.ended, { ...held, outcome: "dropped", reason: "This Thread moved, so your message wasn't sent again. Send it where it runs now.", perhapsTaken: true },
    "its row follows it by its receipt")
  assert.equal(resends(peer).length, tried, "never sent again")
})

test("a held message dismissed from its row is never sent again, and is said as perhaps taken", async (t) => {
  const peer = await heardPeer(t)
  peer.control.loseReply = true
  const held = { kind: "message" as const, conversationId: peer.first.conversation, requestId: "request" }
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []])
  void sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  assert.deepEqual((await peer.router.heldWrites()), [{ ...held, waiting: true }])
  const tried = resends(peer).length
  assert.deepEqual((await settles("the take-back ends", peer.router.heldWrites(held))), [], "dismissed")
  await assert.rejects(settles("the call ends", sent), (error) => error instanceof RuntimeDisconnectedError && error.unconfirmed && /may have reached its device/.test(error.message))
  assert.deepEqual(heldTold(peer.events).at(-1), { type: "held-writes", held: [], ended: { ...held, outcome: "cancelled", reason: "You dismissed your message before it was sent again.", perhapsTaken: true } })
  peer.control.online = true
  peer.control.linkDown = false
  peer.link()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(resends(peer).length, tried, "never sent again")
})

// Another window, or a web client, may make the same message again while one dismissed is still on its way: it goes
// after it, and through its owner's check as the one it follows would have, never as itself.
test("a message made again behind one dismissed while its resend was out goes through its owner's check, never as itself", async (t) => {
  const peer = await heardPeer(t)
  peer.control.loseReply = true
  const held = { kind: "message" as const, conversationId: peer.first.conversation, requestId: "request" }
  const message = [peer.first.conversation, "request", "hello", []]
  const sent = peer.router.route("mako:live-prompt", message)
  void sent.catch(() => undefined)
  await soon("tried", () => peer.gatewayCalls.length > 0)
  await outlastRepeats(t)
  const tried = resends(peer).length
  // The link is back but slow: the resend is on its way when the person dismisses the message.
  peer.control.holdRefusal = true
  peer.link()
  await soon("the resend on its way", () => resends(peer).length > tried)
  assert.deepEqual((await settles("the take-back ends", peer.router.heldWrites(held))), [held], "on its way: it may still land")
  const again = peer.router.route("mako:live-prompt", message)
  peer.control.holdRefusal = false
  peer.control.online = true
  peer.refused.resolve()
  await assert.rejects(settles("the call ends", sent), /may have reached its device/)
  assert.ok((await settles("the call made again ends", again)).handled, "the one made again went")
  assert.deepEqual(peer.prompts, ["request"], "the harness gets it once")
  assert.equal(peer.gatewayCalls.filter((call) => call === "host.live-prompt").length, 1, "never as itself again")
})

test("held messages for one conversation go again in the order they were made, each after the one before it", async (t) => {
  const peer = await heardPeer(t)
  const sent: Array<ReturnType<typeof peer.router.route>> = []
  for (const request of ["first", "second"]) {
    // Each reaches the owner and its answer is lost: each is held to go again.
    peer.control.online = peer.control.loseReply = true
    const message = peer.router.route("mako:live-prompt", [peer.first.conversation, request, request, []])
    void message.catch(() => undefined)
    sent.push(message)
    await soon("tried", () => peer.gatewayIds.length > 0 && !peer.control.loseReply)
    await outlastRepeats(t)
    await outlastRepeats(t)
  }
  assert.deepEqual((await peer.router.heldWrites()).map((held) => held.requestId), ["first", "second"])
  const before = peer.resent.length
  // The link is back, and the first one's resend is slow on its way.
  const slow = Promise.withResolvers<void>()
  peer.slow.resend = slow.promise
  peer.control.online = true
  peer.link()
  await soon("the first one's resend on its way", () => peer.slow.resend === undefined)
  for (let turn = 0; turn < 50; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(peer.resent.slice(before), [], "the second waits for the first")
  slow.resolve()
  for (const each of sent) assert.ok((await settles("each call ends", each)).handled)
  assert.deepEqual(peer.resent.slice(before), ["first", "second"], "in the order they were made")
  assert.deepEqual(peer.prompts, ["first", "second"])
})

test("a resend for a conversation that moved away from the process it named is unproven where it's routed, never sent on to its new owner", async () => {
  const conversation = randomUUID()
  /** Where calls about the conversation go: here, or the device it moved to, which may lack the first's receipt. */
  let movedAway = false
  const sentOn: string[] = []
  const methods = new HostMethods({ fixtureDesk: false, presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork,
    // As the host's router does: one about a conversation another host owns goes there, unless it's to be answered here.
    route: async (channel, args, here) => {
      if (!movedAway || args[0] !== conversation || channel === "mako:live-resend") return { handled: false }
      if (here) return { handled: false, elsewhere: true }
      sentOn.push(channel)
      return { handled: true, value: encodeRuntimeValue({ id: "request", status: "queued" }) }
    } })
  // SAFETY: only the resend handler runs; the message it carries is routed away before its own handler would.
  declareConversationMethods(methods, {
    conversations: { live: { epoch: "owner" }, native: {}, runs: {}, history: {}, continuation: {} }, profiles: {},
    threads: { catalog: {} }, workspaces: {}, movers: {}, lifecycle: {}, telemetry: {}, files: {}, emit() {},
    invoke: (channel: string, args: unknown[], client: string) => methods.invoke(channel, args, client),
    invokeHere: (channel: HostChannel, args: unknown[], client: string) => methods.invokeHere(channel, args, client),
  } as never)
  // The same process the first went to, its epoch unchanged: the Thread moved to another device while the link was down.
  movedAway = true
  const resent = await methods.invoke("mako:live-resend", [conversation, "owner", "mako:live-prompt", runtimeArgs([conversation, "request", "hello", []])], "gateway:desktop:viewer")
  assert.deepEqual(decodeRuntimeValue(resent), { kind: "unproven" }, "its sender follows the first by its receipt")
  assert.deepEqual(sentOn, [], "the message never went on as itself to the conversation's new owner")
})

test("a call to be answered here alone, about a conversation another device runs, is said elsewhere and goes nowhere", async () => {
  const peer = await peerRoutes("lan")
  peer.control.online = true
  const routed = await within("the call ends", peer.router.route("mako:live-prompt", [peer.first.conversation, "request", "hello", []], true))
  assert.deepEqual(routed, { handled: false, elsewhere: true })
  assert.deepEqual(peer.gatewayCalls, [], "nothing went to the device")
  assert.deepEqual(peer.prompts, [])
})

for (const resume of ["wake", "linked"] as const)
  test(`an unchanged list after ${resume} checks open offline readers once through the gateway`, async () => {
    const peer = await peerRoutes("lan")
    assert.equal(await peer.read(), null)
    assert.equal(await peer.read(peer.second.conversation), null)
    assert.deepEqual(peer.gatewayCalls, ["host.live-read"])
    peer.control.online = true
    if (resume === "wake") peer.router.wake()
    else peer.link()
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(peer.gatewayCalls, ["host.live-read", "host.live-state"])
    assert.deepEqual(peer.listings().flat().map(item => item.session.id), [peer.first.conversation, peer.second.conversation])
    assert.equal((await peer.read())?.epoch, "owner")
    assert.deepEqual(peer.ownerCalls, ["mako:live-state", "mako:live-read"])
  })

test("a verified LAN route restores open Threads without an account copy, with one passive owner read", async () => {
  const peer = await peerRoutes("lan")
  peer.control.holdProof = true
  assert.equal(await peer.read(), null)
  assert.equal(await peer.read(peer.second.conversation), null)
  assert.deepEqual(peer.gatewayCalls, ["host.live-read"])
  await peer.connect()
  assert.deepEqual(peer.listings(), [], "the authenticated pong alone cannot confirm a conversation")
  assert.deepEqual(peer.direct.map((op) => [op.op, op.passive]), [["host.live-state", true]])
  peer.proof.resolve()
  await until("the owner confirmed the open Threads", () => !!peer.listings().length)
  assert.deepEqual(peer.listings().map((list) => list.map((item) => item.session.id)), [[peer.first.conversation, peer.second.conversation]])
  assert.equal((await peer.read())?.epoch, "owner")
  assert.deepEqual(peer.ownerCalls, ["mako:live-state", "mako:live-read"])
})

for (const path of ["LAN", "gateway", "reconnected gateway"] as const)
  test(`a missing first Session cannot strand its sibling on the ${path}`, async (t) => {
    const peer = await peerRoutes("lan")
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100_000 })
    peer.missing.add(peer.first.conversation)
    assert.equal(await peer.read(), null)
    assert.equal(await peer.read(peer.second.conversation), null)
    if (path === "LAN") await peer.connect()
    else {
      peer.control.online = true
      if (path === "reconnected gateway") {
        peer.router.wake()
        peer.link()
      } else t.mock.timers.tick(15_000)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    assert.deepEqual(peer.checks, [peer.first.conversation, peer.second.conversation])
    assert.equal(peer.listings().length, 1)
    assert.ok(peer.listings()[0]?.some((row) => row.session.id === peer.second.conversation))
    assert.equal((await peer.read(peer.second.conversation))?.epoch, "owner")
  })

test("closing the reader under check leaves its sibling one fresh check", async () => {
  const peer = await peerRoutes("lan")
  peer.control.holdProof = true
  assert.equal(await peer.read(), null)
  assert.equal(await peer.read(peer.second.conversation), null)
  await peer.connect()
  await assert.rejects(peer.router.route("mako:live-close", [peer.first.conversation]), /off/)
  assert.deepEqual(peer.checks, [peer.first.conversation], "only one check in flight")
  assert.deepEqual(peer.listings(), [])
  peer.proof.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(peer.checks, [peer.first.conversation, peer.second.conversation])
  assert.deepEqual(peer.listings().map((list) => list.map((row) => row.session.id)), [[peer.second.conversation]])
  assert.equal((await peer.read(peer.second.conversation))?.epoch, "owner")
})

test("a down runtime gets one check and missing siblings take turns within a fixed budget", async (t) => {
  const peer = await peerRoutes("lan")
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100_000 })
  const ids = peer.router.summaries().map((row) => row.session.id)
  for (const id of ids) assert.equal(await peer.read(id), null)
  const tick = async () => {
    t.mock.timers.tick(15_000)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  await tick()
  assert.deepEqual(peer.gatewayCalls, ["host.live-read", "host.live-state"], "a runtime refusal ends this round")
  peer.control.online = true
  peer.missing.add(ids[0]!)
  peer.missing.add(ids[1]!)
  await tick()
  assert.deepEqual(peer.checks, ids.slice(0, 2), "at most two passive reads per round")
  assert.deepEqual(peer.listings(), [], "null never proves recovery")
  await tick()
  assert.deepEqual(peer.checks, ids, "the next round starts at the untried reader")
  assert.equal(peer.listings().length, 1)
})

test("a cancelled null answer cannot start a sibling check on another route", async () => {
  const peer = await peerRoutes("lan")
  peer.control.holdProof = true
  peer.missing.add(peer.first.conversation)
  assert.equal(await peer.read(), null)
  assert.equal(await peer.read(peer.second.conversation), null)
  await peer.connect()
  peer.drop()
  peer.proof.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(peer.checks, [peer.first.conversation])
  assert.deepEqual(peer.gatewayCalls, ["host.live-read"])
  assert.deepEqual(peer.listings(), [])
})

test("a peer route opens no checks or conversations for a closed reader", async () => {
  const peer = await peerRoutes("lan")
  assert.equal(await peer.read(), null)
  await assert.rejects(peer.router.route("mako:live-close", [peer.first.conversation]), /off/)
  await peer.connect()
  assert.deepEqual(peer.ownerCalls, [])
  assert.deepEqual(peer.listings(), [])
})

test("a verified LAN socket still needs evidence for the requested conversation", async () => {
  const peer = await peerRoutes("lan")
  peer.control.wrongId = true
  assert.equal(await peer.read(), null)
  await peer.connect()
  assert.deepEqual(peer.ownerCalls, ["mako:live-state"])
  assert.deepEqual(peer.listings(), [])
  assert.equal(await peer.read(), null)
  assert.deepEqual(peer.gatewayCalls, ["host.live-read"])
})

test("explicit reads share the new peer route without waiting on an old lookup or a slow proof", async () => {
  const peer = await peerRoutes("tailnet")
  peer.control.holdProof = true
  assert.equal(await peer.read(), null)
  await peer.connect()
  const live = await Promise.all([peer.read(), peer.read()])
  assert.deepEqual(live.map((item) => item?.epoch), ["owner", "owner"])
  peer.proof.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(peer.ownerCalls, ["mako:live-state", "mako:live-read"])
  assert.equal(peer.listings().length, 1)
})

test("a late gateway refusal cannot hide a newer successful owner read", async () => {
  const peer = await peerRoutes("tailnet")
  peer.control.holdRefusal = true
  const old = peer.read()
  await until("read at gateway", () => peer.gatewayCalls.length === 1)
  await peer.connect()
  assert.equal((await peer.read(peer.second.conversation))?.epoch, "owner")
  peer.refused.resolve()
  assert.equal((await old)?.epoch, "owner")
  assert.equal((await peer.read())?.epoch, "owner")
  assert.deepEqual(peer.gatewayCalls, ["host.live-read"])
})

test("a tailnet route returns during a copy read and relists only its reader", async () => {
  const held = Promise.withResolvers<void>()
  const copying = Promise.withResolvers<void>()
  const peer = await peerRoutes("tailnet", {
    page: async (_device, harness, nativeId) => {
      copying.resolve()
      await held.promise
      return { header: { copy: 1, harness, nativeId, translator: "test", stamp: "old", total: 0, at: 1000 }, entries: [], start: 0, total: 0 }
    },
  })
  const copy = peer.read()
  await copying.promise
  await peer.connect()
  await until("one relist while the copy is still out", () => peer.listings().length === 1)
  assert.deepEqual(peer.listings()[0]?.map((row) => row.session.id), [peer.first.conversation])
  held.resolve()
  assert.deepEqual((await copy)?.copy, { at: 1000 })
  assert.equal((await peer.read())?.epoch, "owner")
  assert.deepEqual(peer.ownerCalls, ["mako:live-state", "mako:live-read"])
})

for (const loss of ["drop", "remove", "change", "unlist", "dispose"] as const)
  test(`a late route proof after ${loss} cannot relist the old owner`, async () => {
    const peer = await peerRoutes("lan")
    peer.control.holdProof = true
    assert.equal(await peer.read(), null)
    await peer.connect()
    assert.deepEqual(peer.ownerCalls, ["mako:live-state"])
    await peer[loss]()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const before = peer.listings().length
    peer.proof.resolve()
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(peer.listings().length, before)
    if (loss === "drop" || loss === "remove") {
      assert.equal(await peer.read(), null)
      assert.deepEqual(peer.gatewayCalls, ["host.live-read"])
    }
    if (loss === "change") {
      peer.control.online = true
      assert.equal((await peer.read())?.epoch, "owner", "the next account inherits no offline state")
    }
  })

test("a listed Session without history shows only its own waiting messages and preserves edits", async () => {
  const { first, second } = await peerRoutes("lan")
  const conversation = first.conversation
  const message = { conversation, session: first.session, text: "Review", id: randomUUID(), from: randomUUID(), at: new Date().toISOString() }
  const listed = listedSummary(first, "Studio", undefined)
  const messages = [message, { ...message, session: second.session }, { ...message, conversation: second.conversation }]
  let changes = 0
  const snapshot = () => copySnapshot({ conversationId: conversation, listed, harness: first.harness, createdAt: listed.createdAt, waiting: messages, waitingChanges: changes }, null)
  const history = new CopyHistory()
  const call = {
    conversationId: conversation, where: "Studio",
    capture: async () => ({ snapshot: snapshot(), source: { page: async () => null } }),
    waiting: {
      wait: async () => assert.fail("no write to a different conversation"),
      edit: async (id: string, expected: string, text: string) => {
        assert.equal(id, message.id)
        assert.equal(expected, message.text)
        message.text = text
      },
      remove: async (id: string) => { assert.equal(id, message.id); messages.shift() },
    },
    retold: () => { changes++ },
  }
  const opened = snapshot()
  assert.equal(opened.base, null)
  assert.deepEqual(opened.requests.map(each => each.id), [message.id])
  await assert.rejects(history.call("mako:live-prompt", [second.conversation, randomUUID(), "Review", []], call), /is off/)
  await assert.rejects(history.call("mako:live-prompt", [conversation, randomUUID(), "x".repeat(100_001), []], call), /Shorten/)
  const edit = (change: { kind: "remove" } | { kind: "edit"; text: string }) =>
    history.call("mako:live-edit-queued", [conversation, { requestId: message.id, expectedText: message.text, change }], call)
  const changed = await edit({ kind: "edit", text: "Review again" })
  assert.ok("requests" in changed && changed.requests[0]?.text === "Review again" && changed.revision > opened.revision)
  const removed = await edit({ kind: "remove" })
  assert.ok("requests" in removed && !removed.requests.length)
})

for (const mixed of [false, true]) test(`account reads skip hashing tool output ${mixed ? "outside the page" : "behind a preview"}`, async () => {
  const id = randomUUID()
  const history = new CopyHistory()
  const tool = { type: "tool" as const, id: "tool", title: "Read", status: "completed" as const, output: "x".repeat(100_000) }
  const entries = mixed ? [
    ...Array.from({ length: 10 }, (_, i) => ({ ...tool, id: `tool-${i}` })),
    ...Array.from({ length: 80 }, (_, i) => ({ type: "text" as const, id: `text-${i}`, text: "x" })),
  ] : [tool]
  let digests = 0
  const capture = async () => ({
    snapshot: copySnapshot({ conversationId: id, harness: "fixture", waiting: [], waitingChanges: 0, createdAt: 1 }, {
      ref: { path: "/copy", harness: "fixture", nativeId: id, revision: "one", updatedAt: new Date(100).toISOString() },
      entries, start: 0, total: entries.length, hasEarlier: false,
    }),
    source: { page: async () => null },
    proof: { client: "one", version: "one", current: () => true, sameHead: () => true,
      digest: () => { digests++; return tool.output } },
  })
  const read = (why: string, confirmCopy?: string) => readHistoryParts<LiveHistorySnapshot>(
    { kind: "snapshot", epoch: "copy-50", why, confirmCopy },
    part => history.read(id, part, { conversationId: id, where: "Studio", capture, retold: () => {} }))
  const ordinary = await read("asked")
  assert.ok(ordinary && !("kind" in ordinary) && JSON.stringify(ordinary).length < 5000)
  assert.equal(digests, 0)
  const pending = await read("copy-changed")
  assert.ok(pending && !("kind" in pending) && pending.history)
  assert.equal(pending.base?.start, mixed ? 10 : 0)
  assert.equal(digests, 0)
  const first = entries[0]!
  assert.ok(first.type === "tool")
  first.output = first.output.slice(0, -1) + "y"
  const changed = await read("unplaced", pending.history.token)
  assert.ok(changed && !("kind" in changed), "a change beyond the preview cannot confirm the pending view")
  assert.equal(digests, 0)
})

test("an offline copy only accepts a new message for its own conversation and Session", async () => {
  const peer = await peerRoutes("lan")
  const calls: string[] = []
  peer.account.waitMessage = async (_session, id) => { calls.push(id); return [] }
  peer.account.unwaitMessage = peer.account.editWaiting = async () => []
  const id = peer.first.conversation
  for (const extra of [[{ actor: { kind: "service", name: "turn-wait" } }], [undefined, { hold: "stop" }], [undefined, { displayText: "Other" }]]) {
    await assert.rejects(peer.router.route("mako:live-prompt", [id, randomUUID(), "Review", [], undefined, ...extra]), /is off/)
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(peer.gatewayCalls, ["host.live-prompt"])
})

for (const replacement of [false, true]) test(`a Free desktop can edit and remove without a copy, replacement ID ${replacement}`, async () => {
  const peer = await peerRoutes("lan")
  const { conversation, session } = peer.first
  const from = (await peer.account.deviceId())!
  const at = new Date().toISOString()
  const first = randomUUID(), second = randomUUID()
  let messages: WaitingMessage[] = []
  peer.account.waitMessage = async (held, id, input) => {
    assert.equal(held, session)
    messages = [...messages, { ...input, id, session, from, at }]
    return messages
  }
  const edited = replacement ? randomUUID() : first
  peer.account.editWaiting = async (_, id, expected, text) => {
    assert.equal(id, first)
    assert.equal(expected, "Review")
    messages = messages.map(item => item.id === id ? { ...item, id: edited, text } : item)
    return messages
  }
  peer.account.unwaitMessage = async (_, id) => {
    assert.equal(id, edited)
    messages = messages.filter(item => item.id !== id)
    return messages
  }
  const read = async () => (await peer.read())?.requests.map(item => [item.id, item.text])
  assert.deepEqual(await read(), [])
  for (const id of [first, second]) await peer.router.route("mako:live-prompt", [conversation, id, "Review", []])
  assert.deepEqual(await read(), [[first, "Review"], [second, "Review"]])
  const edit = (requestId: string, expectedText: string, change: { kind: "edit"; text: string } | { kind: "remove" }) =>
    peer.router.route("mako:live-edit-queued", [conversation, { requestId, expectedText, change }])
  await peer.router.route("mako:live-edit-queued", [conversation, { requestId: first, expectedText: "Review", change: { kind: "pause" } }])
  assert.deepEqual(await read(), [[first, "Review"], [second, "Review"]])
  await edit(first, "Review", { kind: "edit", text: "Updated" })
  assert.deepEqual(await read(), [[edited, "Updated"], [second, "Review"]])
  await edit(edited, "Updated", { kind: "remove" })
  assert.deepEqual(await read(), [[second, "Review"]])
  assert.deepEqual(peer.gatewayCalls, ["host.live-read"])
  peer.remove()
  await assert.rejects(peer.router.route("mako:live-prompt", [conversation, randomUUID(), "Withdrawn", []]))
  assert.equal(messages.length, 1)
})

test("a delayed HTTP edit cannot resurrect a message already gone on the account stream", async () => {
  const peer = await peerRoutes("lan")
  const { conversation, session } = peer.first
  const id = randomUUID()
  const message = { conversation, session, id, from: randomUUID(), text: "Draft", at: new Date().toISOString() }
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<WaitingMessage[]>()
  peer.account.waitMessage = async () => [message]
  peer.account.editWaiting = async () => { entered.resolve(); return release.promise }
  peer.account.unwaitMessage = async () => []
  await peer.read()
  peer.hear(2, [message])
  const editing = peer.router.route("mako:live-edit-queued", [conversation, { requestId: id, expectedText: message.text, change: { kind: "edit", text: "Updated" } }])
  await entered.promise
  const updated = { ...message, id: randomUUID(), text: "Updated" }
  peer.hear(3, [updated])
  peer.hear(4, [])
  release.resolve([updated])
  await editing
  assert.deepEqual((await peer.read())?.requests, [])
})

for (const changed of ["account", "unlisted", "generation"]) test(`a delayed refusal cannot queue after a change of ${changed}`, async () => {
  const peer = await peerRoutes("lan")
  const written: string[] = []
  peer.account.waitMessage = async (_, id) => { written.push(id); return [] }
  peer.account.unwaitMessage = peer.account.editWaiting = async () => []
  peer.control.holdRefusal = true
  const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, randomUUID(), "Review", []])
  await until("gateway send", () => peer.gatewayCalls.length === 1)
  if (changed === "account") peer.change()
  else if (changed === "unlisted") peer.unlist()
  else peer.relocate()
  peer.refused.resolve()
  await assert.rejects(sent)
  assert.deepEqual(written, [])
  assert.deepEqual(peer.gatewayCalls, ["host.live-prompt"])
})

test("a peer route cannot duplicate a queued prompt or redirect a send whose outcome is unknown", async () => {
  for (const unknown of [false, true]) {
    const peer = await peerRoutes("lan")
    // Counted where `assert.deepEqual(peer.direct, [])` below can't narrow it to nothing.
    const sentDirect = () => peer.direct.filter((operation) => operation.op === "host.live-prompt").length
    const queued: string[] = []
    peer.account.waitMessage = async (_session, id) => { queued.push(id); return [] }
    peer.account.unwaitMessage = peer.account.editWaiting = async () => []
    peer.control.unknown = unknown
    peer.control.holdRefusal = true
    const request = randomUUID()
    const sent = peer.router.route("mako:live-prompt", [peer.first.conversation, request, "Review", []])
    await until("one gateway send", () => peer.gatewayCalls.length === 1)
    await peer.connect()
    assert.deepEqual(peer.direct, [], "a new route alone sends nothing")
    peer.refused.resolve()
    if (unknown) await assert.rejects(within("the call ends", sent), (error) => error instanceof RuntimeDisconnectedError && error.unconfirmed)
    else {
      // Sent again only after the relink's real wait (`RELINK_ASK_MS`): waited for in time, not turns.
      assert.ok((await within("the prompt's call ends", sent)).handled)
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    // Refused unapplied, the gateway having waited for the owner's link as long as it would (`nextLinkWaitMs`), it waits
    // in the account by its id, sent nowhere else; one whose outcome is unknown is neither sent again nor queued.
    assert.deepEqual(queued, unknown ? [] : [request])
    assert.deepEqual(peer.gatewayCalls, ["host.live-prompt"])
    assert.deepEqual(peer.ownerCalls, unknown ? [] : ["mako:live-state"])
    assert.equal(sentDirect(), 0)
    assert.equal((await peer.read())?.epoch, "owner")
  }
})

// A device whose link went quiet, or that woke, links again; the gateway keeps what's sent to it meanwhile
// (`nextLinkWaitMs`), so it's never found off for that. Found off, a message waits in the account at once: nothing asks
// the device again and again whether it's back.
test("a message to a device the gateway found off waits in the account at once, asking the device nothing first", async () => {
  const peer = await peerRoutes("lan")
  const queued: string[] = []
  peer.account.waitMessage = async (_session, id) => { queued.push(id); return [] }
  peer.account.unwaitMessage = peer.account.editWaiting = async () => []
  const request = randomUUID()
  assert.ok((await within("the call ends", peer.router.route("mako:live-prompt", [peer.first.conversation, request, "Review", []]))).handled)
  assert.deepEqual(queued, [request])
  assert.deepEqual(peer.gatewayCalls, ["host.live-prompt"], "it asked whether the device is back nowhere")
})

for (const signal of ["account", "move check"]) test(`a returning owner heard through the ${signal} restores live controls before the next wake probe`, async () => {
  const machine = await cloudMachine()
  const owner = randomUUID()
  const conversation = randomUUID()
  const row: ListedSession = {
    session: randomUUIDFor(conversation), thread: randomUUID(), conversation, harness: "codex", title: "Review", state: "working",
    folder: "/Users/someone/worktrees/review", createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z",
    generation: 1, nativeId: "review", runsOn: { kind: "device", deviceId: owner }, listedAt: "2026-10-24T20:00:01.000Z",
  }
  machine.account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: owner, name: "Studio", kind: "desktop" }], current: (await machine.account.deviceId())! })
  let tell: ((heard: AccountListHeard) => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const at = Date.parse(row.activityAt)
  const { router, events } = conversations(machine.account, join(scratch, `owner-back-${signal}`, "conversations.json"), {
    page: async () => ({
      header: { copy: 1, harness: "codex", nativeId: "review", title: "Review", cwd: CLONE, translator: "t-1", total: 0, stamp: "n:1", at },
      entries: [], start: 0, total: 0,
    }),
  })
  await router.start()
  await until("listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  if (signal === "account") tell?.({ seq: 2, event: { type: "device-quiet", deviceId: owner, since: row.activityAt } })
  const offline = await router.route("mako:live-snapshot", [conversation])
  assert.ok(offline.handled)
  assert.partialDeepStrictEqual(decodeRuntimeValue(offline.value), { copy: { at } })
  const target = { device: await machine.account.deviceId(), name: "Desktop" }
  const check = () => router.route("mako:thread-move-check", [conversation, target])
  if (signal === "move check") await assert.rejects(check(), OwnerUnavailableError)
  const before = events.filter((event) => event.type === "live-listed").length
  const calls: { channel: string; args: unknown[] }[] = []
  const runtime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${owner}`, build: "test",
    invoke: async (channel, args) => {
      calls.push({ channel, args })
      return JSON.stringify(channel === "mako:thread-move-check" ? { kind: "kept", reason: "A Fin is starting" } : { session: { id: conversation } })
    },
  })
  after(() => runtime.close())
  if (signal === "account") tell?.({ seq: 3, event: { type: "device-quiet", deviceId: owner, since: null } })
  else assert.ok((await check()).handled)
  assert.equal(events.filter((event) => event.type === "live-listed").length, before + 1)
  await router.route("mako:live-snapshot", [conversation])
  const steer = { kind: "steer", id: randomUUID(), requestId: randomUUID(), text: "Check the tests", attachments: [] }
  assert.ok((await router.route("mako:live-action", [conversation, steer])).handled)
  const next = randomUUID()
  assert.ok((await router.route("mako:live-prompt", [conversation, next, "Then review", []])).handled)
  const checked = signal === "move check" ? ["mako:thread-move-check"] : []
  assert.deepEqual(calls.map((call) => call.channel), [...checked, "mako:live-snapshot", "mako:live-action", "mako:live-prompt"])
  assert.deepEqual(calls.at(-2)?.args, [conversation, steer])
  assert.equal(calls.at(-1)?.args[1], next)
})

for (const destination of ["device", "cloud"] as const) test(`a desk opens a Fin on its parent's ${destination} from a roster alone`, async (t) => {
  const { account, gateway, created } = await cloudMachine()
  const mac = randomUUID()
  const machine = "t-00000000000000af"
  const runtimeId = destination === "device" ? `d-${mac}` : "m-fedcba9876543210.g1"
  const parent = randomUUID()
  const conversation = randomUUID()
  const thread = randomUUID()
  const session = randomUUID()
  const at = new Date().toISOString()
  const row: ListedSession = {
    thread: randomUUID(), session: randomUUID(), conversation: parent, harness: "claude", state: "idle",
    createdAt: at, activityAt: at, listedAt: at, generation: 1,
    runsOn: destination === "device" ? { kind: "device", deviceId: mac } : { kind: "cloud", threadId: machine },
    fins: [{ thread, name: "reader", harness: "codex", startedAt: at, state: { kind: "idle" } }],
  }
  const where = destination === "device" ? "Studio Mac" : "a cloud machine"
  const owner = { ...listedSummary(row, where, undefined), accountListed: undefined, elsewhere: undefined, elsewhereKind: undefined, fins: undefined }
  const agent = finsAsChildren(row.fins)[0]!
  const roster = { ...agent, child: { ...agent.child!, conversation, session, nativeId: "native-fin", path: "/Users/someone/fin.jsonl" } }
  const agents = [...Array.from({ length: 94 }, () => ({ ...agent, child: { ...agent.child!, thread: randomUUID() } })), roster]
  const requests: LiveSnapshot["requests"] = Array.from({ length: 512 }, (_, i) => ({
    id: String(i), text: "x".repeat(8192), status: "completed", attachments: [], createdAt: i,
  }))
  const snapshot: LiveSnapshot = { ...owner, nativeAgents: { agents, limited: false }, requests, permissions: [], blocks: [], base: null }
  const fin: LiveSnapshot = {
    ...owner, threadId: thread, sessionId: session, parent: { thread: row.thread, session: row.session },
    session: { ...owner.session, harness: "codex", id: conversation }, requests: [], permissions: [],
    blocks: [{ id: "reply", type: "text", text: "Only this Fin" }], base: null,
  }
  const next = { ...roster, child: { ...roster.child, session: randomUUID(), conversation: randomUUID(), nativeId: "next" } }
  const second: LiveSnapshot = {
    ...fin, requests: requests.slice(0, 48), sessionId: next.child.session, session: { ...fin.session, id: next.child.conversation },
    blocks: [{ id: "new", type: "text", text: "Second Session" }],
  }
  const calls: string[] = []
  const passive: boolean[] = []
  let response: "awake" | "asleep" | "legacy" | "refused" | "unknown" = "awake"
  const open = account.session
  account.session = () => {
    const opened = open()
    return { ...opened, call: async (operation, signal) => {
      if (operation.op === "host.live-fin") {
        passive.push(operation.passive === true)
        if (response === "refused") return { v: PROTOCOL_VERSION, id: operation.id, ok: false as const,
          problem: problem("forbidden", "No access", operation.correlationId, "not-applied", { status: 403 }) }
        if (response === "legacy") return { v: PROTOCOL_VERSION, id: operation.id, ok: false as const,
          problem: problem("not-found", "This host has no such call", operation.correlationId, "not-applied", { status: 404, detail: operation.op }) }
        if ((response === "asleep" || response === "unknown") && operation.passive) return { v: PROTOCOL_VERSION, id: operation.id, ok: false as const,
          problem: problem("owner-unavailable", "Unavailable", operation.correlationId, response === "unknown" ? "unknown" : "not-applied", { status: 503 }) }
      }
      return opened.call(operation, signal)
    } }
  }
  const asking = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let changing = false
  const bytes: number[] = []
  const reader = new LiveHistoryReader()
  const serve = async () => serveHostThroughGateway(await gateway.connectRuntime(), {
    runtimeId, build: "test", threads: new RuntimeThreads(),
    invoke: async (channel, args) => {
      const id = String(args[0])
      calls.push(`${channel} ${id}`)
      if (channel === "mako:live-fin") {
        assert.equal(id, parent)
        const location = finLocation(row, agents, String(args[1]))
        const encoded = encodeRuntimeValue(location)
        if (changing) {
          asking.resolve()
          await release.promise
        }
        bytes.push(Buffer.byteLength(encoded!))
        return encoded
      }
      if (channel === "mako:live-read") {
        const chunk = await reader.read(id, LiveHistoryReadSchema.parse(args[1]), async () =>
          [snapshot, fin, second].find((item) => item.session.id === id) ?? null)
        bytes.push(Buffer.byteLength(chunk.data))
        return encodeRuntimeValue(chunk)
      }
      return encodeRuntimeValue({ id })
    },
  })
  let served = await serve()
  t.after(() => served.close())
  if (destination === "cloud") await gateway.assign(machine, runtimeId)
  const windows = await account.deviceId()
  account.devices = async () => ({ devices: [{ id: mac, name: "Studio Mac" }], current: windows! })
  account.cloudBlocked = async () => destination === "device" ? "no-cloud" : undefined
  let change: ((event: "account-changed" | "linked") => void) | undefined
  account.sessionListings = async () => ({ sessions: [row], seq: 1 })
  account.onThreadListings = (listener) => ((change = listener), () => {})
  const pages: number[] = []
  let copied = false
  const { router, events } = conversations(account, join(scratch, destination, "remote-fin.json"), {
    page: async (device, harness, nativeId, before, limit) => {
      assert.deepEqual([device, harness, nativeId], [mac, "codex", "native-fin"])
      if (!copied) return null
      pages.push(limit)
      const end = before ?? 101
      const start = Math.max(0, end - limit)
      return { header: { copy: 1, harness, nativeId, translator: "t-1", stamp: "old", total: 101, at: 1000 },
        entries: Array.from({ length: end - start }, (_, i) => ({ id: String(start + i), type: "text", text: "Saved reply" })), start, total: 101 }
    },
  }, 100)
  await router.start()
  await until("the parent listed", () => router.summaries().length === 1)
  const { acpStore, removeAcpConversation } = await import("../src/state/acp-state")
  const { childConversation, finOpening, openFinInApex, threadChildren, apexViewStore, backToApex } = await import("../src/state/apex-fins")
  const { listLive, applyLiveSnapshot, loadEarlierLive } = await import("../src/state/live-recovery")
  const held = Promise.withResolvers<void>()
  const decided = Promise.withResolvers<void>()
  let hold = false
  const bridge = createMakoBridge({
    async invoke<Result>(channel: string, ...args: unknown[]) {
      const result = await router.route(channel, args)
      assert.ok(result.handled)
      if (channel === "mako:remote-fin" && hold) {
        held.resolve()
        await decided.promise
      }
      // SAFETY: the same router and bridge pair these results in the desktop.
      return decodeRuntimeValue(result.value) as Result
    },
    onEvent: () => () => {}, pathForFile: () => null, resolveFileUrl: (url) => url,
  })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: bridge } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    acpStore.set({ activeKey: null, conversations: {} })
    apexViewStore.set({ open: null })
  })
  listLive(router.summaries())
  const child = threadChildren(acpStore.get(), row.thread)[0]!
  assert.deepEqual(finOpening(acpStore.get(), child), { kind: "remote", parent })
  assert.deepEqual([calls, created, pages], [[], [], []], "listing reads no histories and starts no machine")
  openFinInApex(row.thread, "Parent", child)
  await until("the selected Fin hydrated", () => !!acpStore.get().conversations[conversation]?.hydrated)
  assert.equal(acpStore.get().activeKey, conversation)
  const opened = acpStore.get().conversations[conversation]!
  assert.equal(opened.elsewhere, where)
  assert.equal(opened.parent?.thread, row.thread)
  assert.deepEqual(opened.blocks, fin.blocks)
  assert.deepEqual(calls, [`mako:live-fin ${parent}`, `mako:live-read ${conversation}`])
  assert.deepEqual(passive, [true])
  assert.ok(bytes[0]! < 1024)
  t.diagnostic(`95 agents, ${requests.length} requests: ${bytes[0]} bytes in one passive lookup + ${bytes[1]} bytes for the selected Fin`)
  assert.equal(await bridge.remoteFin(parent, randomUUID()), null, "unknown child has no route")
  change?.("linked")
  assert.ok((await router.route("mako:live-continue", [conversation, "binding", randomUUID(), "Next"])).handled)
  assert.equal(calls.at(-1), `mako:live-continue ${conversation}`)
  if (destination === "device") {
    served.close()
    await bridge.liveRead(conversation, { kind: "snapshot" })
    await assert.rejects(bridge.livePrompt(conversation, randomUUID(), "Review", []), /is off/)
    copied = true
    acpStore.set({ activeKey: null })
    openFinInApex(row.thread, "Parent", threadChildren(acpStore.get(), row.thread)[0]!)
    await until("an explicit offline reopen reads the saved copy", () => !!acpStore.get().conversations[conversation]?.copy)
    assert.equal(acpStore.get().activeKey, conversation)
    assert.equal(acpStore.get().conversations[conversation]?.copy?.at, 1000)
    await loadEarlierLive(conversation)
    await loadEarlierLive(conversation)
    assert.equal(acpStore.get().conversations[conversation]?.base?.entries[0]?.id, "0")
    assert.deepEqual(pages, [100, 100])
    const before = events.length
    served = await serve()
    const returned = () => events.slice(before).find((event) => event.type === "live-listed")
    await until("the returning owner relisted the Fin", () => !!returned())
    const { summaries } = decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(returned()!.payload)
    assert.ok(summaries.some((summary) => summary.session.id === conversation))
    listLive(summaries)
    await until("the desk replaced the copy", () => !acpStore.get().conversations[conversation]?.copy)
    assert.deepEqual(acpStore.get().conversations[conversation]?.blocks, fin.blocks)
    assert.equal(calls.at(-1), `mako:live-read ${conversation}`)
    assert.deepEqual(created, [])
  }
  agents[agents.length - 1] = next
  // Return to the listing without opening the parent. Its compact roster has no Session or conversation.
  acpStore.set({ activeKey: null })
  apexViewStore.set({ open: null })
  // Only the account list can grant an independent row. A later snapshot can update its owner, never restore
  // that row after withdrawal, even if the snapshot was made while the row was still listed.
  listLive([{ ...fin, elsewhere: "previous device", elsewhereKind: "runtime", accountListed: true }])
  const current = { ...fin, elsewhere: where, elsewhereKind: destination === "device" ? "desktop" : undefined }
  applyLiveSnapshot(current)
  const independent = acpStore.get().conversations[conversation]!
  assert.deepEqual([independent.accountListed, independent.elsewhere, independent.elsewhereKind], [true, where, current.elsewhereKind])
  listLive([current])
  applyLiveSnapshot({ ...current, accountListed: true })
  assert.equal(acpStore.get().conversations[conversation]?.accountListed, undefined)
  const start = calls.length
  const lookups = passive.length
  listLive(router.summaries().filter((summary) => summary.session.id === parent))
  assert.ok(!acpStore.get().conversations[parent]?.hydrated)
  assert.ok(acpStore.get().conversations[conversation]?.hydrated)
  const listed = threadChildren(acpStore.get(), row.thread)[0]!
  assert.equal(listed.child?.conversation, undefined, "a prior visit is not a separately placed row")
  assert.deepEqual(finOpening(acpStore.get(), listed), { kind: "remote", parent })
  assert.equal(calls.length, start, "returning to the listing reads nothing")
  assert.equal(passive.length, lookups)
  openFinInApex(row.thread, "Parent", listed)
  await until("the current Session hydrated", () => !!acpStore.get().conversations[next.child.conversation]?.hydrated)
  assert.equal(acpStore.get().activeKey, next.child.conversation)
  assert.equal(childConversation(acpStore.get(), thread)?.key, next.child.conversation)
  assert.deepEqual(acpStore.get().conversations[next.child.conversation]?.blocks, second.blocks)
  assert.deepEqual(acpStore.get().conversations[next.child.conversation]?.requests, second.requests)
  assert.deepEqual(calls.slice(start), [`mako:live-fin ${parent}`, `mako:live-read ${next.child.conversation}`],
    "a Fin with 384 KiB of receipts opens in one lookup and one history round trip")
  assert.ok((await router.route("mako:live-continue", [acpStore.get().activeKey, "binding", randomUUID(), "Continue"])).handled)
  assert.deepEqual(passive.slice(lookups), [true])
  t.diagnostic(`Unopened parent, cached A → B: ${calls.slice(start).map((call) => call.split(" ")[0]).join(", ")}. B alone was read and continued.`)
  assert.deepEqual(calls.slice(start), [`mako:live-fin ${parent}`, `mako:live-read ${next.child.conversation}`, `mako:live-continue ${next.child.conversation}`])

  response = "refused"
  await assert.rejects(bridge.remoteFin(parent, thread), /No access/)
  assert.equal(calls.includes(`mako:live-read ${parent}`), false, "no fallback after a refusal")
  if (destination === "device") {
    response = "asleep"
    await assert.rejects(bridge.remoteFin(parent, thread), "a refusal invalidated the previous route for offline opens")
  }
  response = "awake"

  // With the parent open, a late answer for B must not override a newer roster.
  removeAcpConversation(next.child.conversation)
  snapshot.requests = []
  snapshot.revision++
  backToApex()
  await until("back at the updated parent", () => threadChildren(acpStore.get(), row.thread).at(-1)?.child?.session === next.child.session)
  assert.equal(acpStore.get().activeKey, parent)
  const fromOwner = threadChildren(acpStore.get(), row.thread).at(-1)!
  assert.equal(fromOwner.child?.path, roster.child.path)
  assert.deepEqual(finOpening(acpStore.get(), fromOwner), { kind: "remote", parent }, "the owner's path stays there")
  hold = true
  openFinInApex(row.thread, "Parent", fromOwner)
  await held.promise
  applyLiveSnapshot({ ...snapshot, revision: snapshot.revision + 1, nativeAgents: { agents: [roster], limited: false } })
  decided.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(acpStore.get().activeKey, parent)
  assert.equal(acpStore.get().conversations[next.child.conversation], undefined)
  hold = false
  const sessionOnly = { ...next, child: { ...next.child, conversation: undefined } }
  applyLiveSnapshot({ ...snapshot, revision: snapshot.revision + 2, nativeAgents: { agents: [sessionOnly], limited: false } })
  assert.equal(threadChildren(acpStore.get(), row.thread)[0]?.child?.conversation, undefined, "the old conversation cannot fill the new Session")
  assert.deepEqual(finOpening(acpStore.get(), sessionOnly), { kind: "remote", parent })
  agents.pop()
  assert.equal(await bridge.remoteFin(parent, thread), null, "a withdrawn Fin cannot reopen a cached conversation")
  agents.push(next)
  if (destination === "cloud") {
    response = "asleep"
    assert.equal((await bridge.remoteFin(parent, thread))?.session.id, next.child.conversation)
    assert.deepEqual(passive.slice(-2), [true, false], "an explicit open can wake an asleep sandbox")
  }
  response = "legacy"
  assert.equal((await bridge.remoteFin(parent, thread))?.session.id, next.child.conversation)
  assert.equal(calls.at(-1), `mako:live-read ${parent}`)
  response = "unknown"
  const attempts = passive.length
  await assert.rejects(bridge.remoteFin(parent, thread))
  assert.deepEqual(passive.slice(attempts), [true], "an uncertain answer neither opens a cached Fin nor wakes the owner")
  response = "awake"
  changing = true
  const pending = bridge.remoteFin(parent, thread)
  await asking.promise
  const oldList = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  const newList = Promise.withResolvers<void>()
  account.sessionListings = async () => {
    requested.resolve()
    await oldList.promise
    return { sessions: [row], seq: 2 }
  }
  change?.("linked")
  await requested.promise
  account.sessionListings = async () => {
    newList.resolve()
    return { sessions: [], seq: 1 }
  }
  change?.("account-changed")
  const removed = events.length
  oldList.resolve()
  release.resolve()
  assert.equal(await pending, null, "a lookup that outlives its account cannot return a route")
  await newList.promise
  assert.equal(events.slice(removed).some((event) => event.type === "live-listed"), false, "a late listing cannot restore old routes")
  assert.equal((await router.route("mako:live-read", [conversation, { kind: "snapshot" }])).handled, false)
  assert.deepEqual(router.summaries(), [])
})

test("a device whose Mako quits keeps every Thread listed here, marked quiet since it went, and one opened reads from its copy in the account", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const studio = "5c2e8a10-7d3b-4f6a-9e1c-0b4d2f8a6c3e"
  const row = (title: string): ListedSession => {
    const conversation = randomUUID()
    return {
      session: randomUUIDFor(conversation), thread: randomUUID(), conversation, harness: "claude", title, state: "idle", folder: CLONE, nativeId: `n-${title.length}`,
      createdAt: "2026-12-19T03:00:00.000Z", activityAt: "2026-12-19T03:30:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-12-19T03:30:01.000Z",
      project: { folder: CLONE },
    }
  }
  const rows = [row("Fix the key sync"), row("Pick the import back up"), row("Free up disk space")]
  machine.account.sessionListings = async () => ({ sessions: rows, seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio", kind: "desktop" }], current: myDevice! })
  const account = await machine.account.id()
  machine.account.sessionEnrollment = () => myDevice!
  machine.account.currentDevice = () => ({ account: account!, device: myDevice!, origin: "https://example.com", revision: 1 })
  let tell: ((heard: AccountListHeard | "account-changed") => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const at = Date.parse("2026-12-19T03:39:00.000Z")
  const watches: Parameters<NonNullable<CloudAccount["watchDisplay"]>>[0][] = []
  let stopped = 0
  machine.account.watchDisplay = request => {
    watches.push(request)
    return () => { stopped++ }
  }
  const demands: (number | undefined)[] = []
  let through = 1
  let updated = "New text."
  const pendingPage = Promise.withResolvers<void>()
  const askedPage = Promise.withResolvers<void>()
  const copies: CloudCopies = {
    page: async (_device, harness, nativeId, before, limit, demand) => {
      demands.push(demand?.minimum)
      if (demand?.minimum === 4) {
        askedPage.resolve()
        await pendingPage.promise
      }
      through = demand?.minimum ?? through
      const entries = [{ id: "e-0", type: "text" as const, text: through > 1 ? updated : "The key now syncs." }]
      return { through, header: { display: watches.at(-1)?.binding, copy: 1, harness, nativeId, title: "Fix the key sync", cwd: CLONE, translator: "t-1", total: 1, stamp: "n:" + through, at: at + through - 1 }, entries: entries.slice(0, before ?? limit), start: 0, total: 1 }
    },
  }
  // The Studio's link to the account hasn't dropped yet: any call this device made it would answer, and is counted.
  const studioCalls: string[] = []
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${studio}`, build: "test",
    invoke: async (channel) => (studioCalls.push(channel), JSON.stringify({ session: { id: rows[2]!.conversation } })),
  })
  after(() => studioRuntime.close())
  // As a desktop opens it (`core.ts`): with the folder its reading copies of other devices' Threads are kept in.
  const folder = join(scratch, "quit-keeps")
  const { router, events } = conversations(machine.account, join(folder, "conversations.json"), copies, 200, undefined, { peerFolder: folder })
  await router.start()
  const shown = () => rows.map((each) => router.summaries().find((summary) => summary.session.id === each.conversation))
  await until("listed", () => shown().every(Boolean))

  // While it's there, a Thread of its opened here is read on it.
  assert.ok((await router.route("mako:live-snapshot", [rows[2]!.conversation])).handled)
  assert.ok(studioCalls.includes("mako:live-snapshot"), "read on the Studio while it's there")

  // The Studio's Mako quits: the account says so at once, and why.
  const since = "2026-12-19T03:39:59.000Z"
  tell?.({ seq: 2, event: { type: "device-quiet", deviceId: studio, since, why: "quit" } })
  assert.deepEqual(shown().map((each) => [each?.elsewhere, each?.quietSince, each?.quietWhy]), rows.map(() => ["Studio", Date.parse(since), "quit"]),
    "every one still listed, as the Studio's, quiet since it went and why")
  assert.equal(events.filter((event) => event.type === "live-unlisted").length, 0, "and none taken off any window's rail")

  // Opened while it's away: its copy in the account answers, its transcript and all, without asking the Studio first.
  studioCalls.length = 0
  const opened = await router.route("mako:live-snapshot", [rows[0]!.conversation])
  assert.ok(opened.handled)
  const snapshot = z.object({
    copy: z.object({ at: z.number() }).optional(), elsewhere: z.string().optional(),
    base: z.object({ entries: z.array(z.object({ text: z.string() }).loose()) }).loose().nullable(),
  }).loose().parse(decodeRuntimeValue(opened.value))
  assert.deepEqual([snapshot.copy, snapshot.elsewhere], [{ at }, "Studio"], "read from the copy the Studio keeps in the account")
  assert.deepEqual(snapshot.base?.entries.map((entry) => entry.text), ["The key now syncs."], "with its transcript")
  assert.deepEqual(studioCalls, [], "no call to the Studio first, nor one that waits for it")
  assert.equal(watches.length, 0, "reading in the background does not subscribe")
  const id = rows[0]!.conversation
  const focus = (client: string, shown: boolean) => withHostClient(client, () => router.route("mako:thread-watched", [id, shown]))
  await focus("one", true)
  await focus("two", true)
  assert.equal(watches.length, 1)
  const first = watches[0]!
  assert.equal(first.after(), 1)
  const hints = () => events.filter(event => event.type === "live-listed" && "copyChanged" in decodeRuntimeEvent(event.payload))
  first.changed(2)
  first.changed(2)
  first.changed(1)
  assert.equal(hints().length, 1)
  await focus("one", false)
  assert.equal(stopped, 0)
  const refreshed = await withHostClient("two", () => router.route("mako:live-snapshot", [id]))
  assert.ok(refreshed.handled)
  assert.match(String(refreshed.value), /New text/)
  assert.deepEqual(demands, [undefined, 2])
  const read = (client: string, confirmCopy?: string, base = 0) => withHostClient(client, () =>
    readHistoryParts<LiveHistorySnapshot>({ kind: "snapshot", epoch: "copy-" + at, from: { blocks: 0, base },
      why: confirmCopy ? "unplaced" : "copy-changed", ...confirmCopy && { confirmCopy } }, async part => {
      const answer = await router.route("mako:live-read", hostCallSchema("mako:live-read").parse([id, part]))
      assert.ok(answer.handled)
      return LiveHistoryChunkSchema.parse(decodeRuntimeValue(answer.value))
    }))
  const pending = await read("two")
  assert.ok(pending && !("kind" in pending) && pending.history)
  const token = pending.history.token
  assert.deepEqual(await read("two", token), { kind: "unchanged", token, epoch: pending.epoch, revision: pending.revision })
  assert.equal(demands.length, 4, "confirmation read the account copy again")
  await read("two")
  assert.match(JSON.stringify(await read("one", token)), /New text/, "another window reads its own page")
  await read("two")
  assert.match(JSON.stringify(await read("two", token, 1)), /New text/, "another range gets a page")
  await read("two")
  updated = "Same stamp, different text."
  assert.match(JSON.stringify(await read("two", token)), /different text/, "neither timestamp nor stamp proves equality")
  updated = "New text."
  await read("two")
  machine.account.sessionEnrollment = () => studio
  await assert.rejects(read("two", token), /changed/, "a changed enrollment cannot confirm a pending page")
  machine.account.sessionEnrollment = () => myDevice!
  assert.deepEqual(studioCalls, [])
  router.disconnected("two")
  assert.equal(stopped, 1)
  first.changed(3)
  assert.equal(hints().length, 1)
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    await focus("one", true)
    await focus("two", true)
    assert.equal(watches.length, 2, "refocus resumes without a new read")
    mock.timers.tick(THREAD_WATCHED_LEASE_MS)
    assert.equal(stopped, 2)
  } finally {
    mock.timers.reset()
  }
  await focus("one", true)
  assert.equal(watches.length, 3)
  assert.equal(watches[2]!.after(), 2)
  watches[1]!.changed(4)
  assert.equal(hints().length, 1, "expired watch")
  await withHostClient("one", () => router.route("mako:live-snapshot", [id]))
  watches[2]!.changed(4)
  const obsolete = withHostClient("one", () => router.route("mako:live-snapshot", [id]))
  await askedPage.promise
  tell?.({ seq: 3, event: { type: "device-quiet", deviceId: studio, since: null } })
  pendingPage.resolve()
  await assert.rejects(obsolete, /changed/)
  assert.equal(stopped, 3)
  watches[2]!.changed(5)
  assert.equal(hints().length, 2, "a late notice cannot reclaim a live owner")
})

test("another Mac's conversation while that Mac is off reads from the copy it keeps in the account, saying so, a page at a time; anything else is refused, saying why", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const studio = "3d0f6c2a-8b1e-4f7a-9c5d-2e1b0a9f8d7c"
  const conversation = randomUUID()
  const listed: ListedSession = {
    session: randomUUIDFor(conversation), thread: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40", conversation, harness: "claude", title: "Retry the webhooks", state: "idle",
    folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, nativeId: "0b7e", runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z",
  }
  machine.account.sessionListings = async () => ({ sessions: [listed], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
  let tell: ((heard: AccountListHeard | "account-changed") => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  // The Studio's copy: 250 entries, written at 21:10.
  const at = Date.parse("2026-10-24T21:10:00.000Z")
  const entries = Array.from({ length: 250 }, (_, n) => ({ id: `e-${n}`, type: "text" as const, text: `answer ${n}` }))
  const asked: string[] = []
  const copies: CloudCopies = {
    page: async (device, harness, nativeId, before, limit) => {
      asked.push(`${device} ${harness} ${nativeId} ${before ?? "newest"}`)
      const end = before ?? entries.length
      const start = Math.max(0, end - limit)
      return { header: { copy: 1, harness, nativeId, title: "Retry the webhooks", cwd: CLONE, translator: "t-1", total: entries.length, stamp: "n:7", at }, entries: entries.slice(start, end), start, total: entries.length }
    },
  }
  const { router, events } = conversations(machine.account, join(scratch, "copies", "conversations.json"), copies, 200)
  await router.start()
  await until("listed", () => router.summaries().some((summary) => summary.session.id === conversation))

  // The Studio isn't connected: the cloud refuses the call unapplied, and the copy answers.
  const opened = await router.route("mako:live-snapshot", [conversation])
  assert.ok(opened.handled)
  const cursor = z.object({ blocks: z.number(), base: z.number() })
  const snapshot = z.object({
    copy: z.object({ at: z.number() }).optional(),
    elsewhere: z.string().optional(),
    session: z.object({ status: z.string(), connection: z.string() }).loose(),
    requests: z.array(z.unknown()),
    blocks: z.array(z.unknown()),
    base: z.object({ start: z.number(), hasEarlier: z.boolean(), entries: z.array(z.object({ id: z.string() }).loose()) }).loose().nullable(),
    history: z.object({ token: z.string(), before: cursor.nullable() }).loose().optional(),
  }).loose().parse(decodeRuntimeValue(opened.value))
  assert.deepEqual(snapshot.copy, { at }, "read from the account's copy, as the Studio wrote it at 21:10")
  assert.equal(snapshot.elsewhere, "Studio")
  assert.deepEqual([snapshot.session.status, snapshot.session.connection, snapshot.requests.length, snapshot.blocks.length], ["ready", "hibernated", 0, 0], "nothing runs while its Mac is off")
  assert.equal(snapshot.base?.entries.at(-1)?.id, "e-249", "its newest entries")
  assert.equal(snapshot.base?.hasEarlier, true)
  assert.ok(snapshot.history, "a window pages it as it pages any conversation's history")
  assert.deepEqual(asked, [`${studio} claude 0b7e newest`], "by its device and native session")

  // An earlier page, through the same history reads a window makes.
  const earlier = await router.route("mako:live-read", [conversation, { kind: "earlier", token: snapshot.history!.token, before: snapshot.history!.before! }])
  assert.ok(earlier.handled)
  const chunk = z.object({ data: z.string(), next: z.number().nullable() }).loose().parse(decodeRuntimeValue(earlier.value))
  assert.equal(chunk.next, null, "a page in one part")
  const page = z.object({ base: z.object({ start: z.number(), entries: z.array(z.object({ id: z.string() }).loose()) }).loose() }).loose().parse(JSON.parse(chunk.data))
  assert.equal(page.base.entries.at(-1)?.id, `e-${snapshot.base!.start - 1}`, "the page before what it holds")

  // A message for it waits in the account under its own ID, at once (a Mac isn't woken by being called), and windows
  // read the conversation again, its message queued for the Studio.
  const waited: unknown[][] = []
  let held: WaitingMessage[] = []
  machine.account.waitMessage = async (session, id, input) => {
    waited.push(["wait", session, id, input])
    held = [...held.filter((each) => each.id !== id), { ...input, id, session, from: myDevice!, at: new Date().toISOString() }]
    return held
  }
  machine.account.editWaiting = async (session, id, expectedText, text) => (waited.push(["edit", session, id, expectedText, text]), held)
  machine.account.unwaitMessage = async (session, id) => (waited.push(["unwait", session, id]), (held = held.filter((each) => each.id !== id)))
  const requestId = randomUUID()
  const listedBeforeWait = events.filter((event) => event.type === "live-listed").length
  const { result: sent, waits: promptWaits } = await ranOut(() => router.route("mako:live-prompt", [conversation, requestId, "Merge it once CI is green", [], undefined]))
  assert.ok(sent.handled)
  assert.deepEqual(promptWaits, [], "at once: a Mac isn't woken by being called")
  assert.deepEqual(z.object({ id: z.string(), status: z.string() }).loose().parse(decodeRuntimeValue(sent.value)), { id: requestId, text: "Merge it once CI is green", attachments: [], status: "queued" })
  assert.deepEqual(waited, [["wait", listed.session, requestId, { conversation, text: "Merge it once CI is green" }]], "kept by the account, for the Session, by the conversation the list named")
  assert.ok(events.filter((event) => event.type === "live-listed").length > listedBeforeWait, "windows read it again")
  await assert.rejects(router.route("mako:live-prompt", [conversation, randomUUID(), "look", [{ name: "shot.png", mimeType: "image/png", data: "AA==" }], undefined]), /A message with files can't wait for it/)
  await assert.rejects(router.route("mako:live-edit-queued", [conversation, {
    requestId, expectedText: "Merge it once CI is green", change: { kind: "edit", text: "Look", attachments: [{ name: "shot.png", mimeType: "image/png", path: "local" }] },
  }]), /A message with files can't wait for it/)
  // The account's stream says it waits: the copy's snapshot has it queued. Then it's edited and taken back on the account's.
  tell?.({ seq: 2, event: { type: "messages-waiting", session: listed.session, messages: held } })
  const queued = await router.route("mako:live-snapshot", [conversation])
  assert.ok(queued.handled)
  const withWaiting = z.object({ requests: z.array(z.object({ id: z.string(), status: z.string() }).loose()) }).loose().parse(decodeRuntimeValue(queued.value))
  assert.deepEqual(withWaiting.requests.map((each) => [each.id, each.status]), [[requestId, "queued"]])
  await router.route("mako:live-edit-queued", [conversation, { requestId, expectedText: "Merge it once CI is green", change: { kind: "edit", text: "Merge it once CI is green, then tag it" } }])
  await router.route("mako:live-edit-queued", [conversation, { requestId, expectedText: "Merge it once CI is green, then tag it", change: { kind: "remove" } }])
  assert.deepEqual(waited.slice(1), [["edit", listed.session, requestId, "Merge it once CI is green", "Merge it once CI is green, then tag it"], ["unwait", listed.session, requestId]])

  // The Studio comes back: a window with its conversation open is told, and reads it there again, live.
  const studioCalls: string[] = []
  const studioRuntime = await serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${studio}`,
    build: "test",
    invoke: async (channel) => (studioCalls.push(channel), JSON.stringify(channel === "mako:live-state" ? { id: conversation } : { session: { id: conversation } })),
  })
  after(() => studioRuntime.close())
  const listedBefore = events.filter((event) => event.type === "live-listed").length
  await until("the window told the Studio is back", () => events.filter((event) => event.type === "live-listed").length > listedBefore, 5_000)
  assert.ok(studioCalls.includes("mako:live-state"), "asked with the smallest read there is")
  studioCalls.length = 0
  await router.route("mako:live-snapshot", [conversation])
  assert.deepEqual(studioCalls, ["mako:live-snapshot"], "and read on the Studio, not from its copy")
})

test("another device's app, looked at from here while that device is off, is said as away with what it last ran, never gone; back, it's read there again", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const studio = "8c2e4a1f-5b3d-4e6a-9f0c-1d2e3f4a5b6c"
  const conversation = randomUUID()
  const listed: ListedSession = {
    session: randomUUIDFor(conversation), thread: randomUUID(), conversation, harness: "claude", title: "Ship the webhooks", state: "idle",
    folder: CLONE, createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, nativeId: "0b7e", runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-10-24T20:00:01.000Z",
  }
  machine.account.sessionListings = async () => ({ sessions: [listed], seq: 1 })
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
  machine.account.onThreadListings = () => () => {}
  const running: ThreadAppView = { kind: "ready", project: "Hello-World", phase: "running", startedAt: 5, address: { host: "127.0.0.1", port: 21000 }, processes: [{ name: "web", state: "running", port: 21000 }], checks: [] }
  const serve = async () => serveHostThroughGateway(await machine.gateway.connectRuntime(), {
    runtimeId: `d-${studio}`,
    build: "test",
    invoke: async (channel) => JSON.stringify(channel === "mako:thread-app" ? running : channel === "mako:live-state" ? { id: conversation } : { session: { id: conversation } }),
  })
  let studioRuntime = await serve()
  after(() => studioRuntime.close())
  const { router } = conversations(machine.account, join(scratch, "device-app-away", "conversations.json"))
  await router.start()
  await until("listed", () => router.summaries().some((summary) => summary.session.id === conversation))
  const folder = (await router.folder(conversation))!
  const look = async () => {
    const answered = await folder.call("mako:thread-app", [CLONE])
    assert.ok(answered !== "here")
    return AppAnswer.parse(decodeRuntimeValue(answered.value))
  }
  const awake = await look()
  assert.ok(awake.kind === "ready" && awake.phase === "running")
  // Its loopback address points at the wrong computer here: it's replaced by this computer's own for the Thread and port.
  assert.ok(awake.address?.host.endsWith(".device.localhost") && awake.address.port !== 21000, `the device's address is replaced by one served here: ${JSON.stringify(awake.address)}`)

  await studioRuntime.close()
  const away = await look()
  assert.deepEqual(away, {
    kind: "asleep", away: true, project: "Hello-World", where: "Studio",
    last: { phase: "running", processes: [{ name: "web", state: "running", port: 21000 }], startedAt: 5 },
  }, "away, with what it last ran there, and no address here")

  studioRuntime = await serve()
  assert.equal((await look()).kind, "ready", "read on the Studio again once it's back")
})

/**
 * One of this Mac's conversations in a Thread its store has, a router that routes it, the cloud Threads it may move to,
 * and the account's list, which hears of each move from the cloud a moment after it: moved and brought back as
 * `CloudMoves` and `CloudReturns` leave this Mac's store, with each call's cloud Thread recorded.
 */
async function movingThread(name: string, threadIds: string[]) {
  const machine = await cloudMachine()
  const targets: string[] = []
  const session = machine.account.session
  machine.account.session = () => {
    const opened = session()
    return { ...opened, call: (operation) => (targets.push(operation.target.kind === "thread" ? operation.target.threadId : operation.target.runtimeId), opened.call(operation)) }
  }
  const folder = join(scratch, name)
  await mkdir(folder, { recursive: true })
  let clock = 1_000
  const store = new ThreadStore(join(folder, "threads.sqlite"), { now: () => clock++, realPath: (path) => path })
  after(() => store.close())
  const conversation = randomUUID()
  const placed = store.registerJournal({ conversationId: conversation, createdAt: clock++, harness: "opencode", bindings: [{ provider: "opencode", nativeId: "ses-0", path: "/opencode/ses-0.json" }] }, store.person())
  for (const threadId of threadIds) await machine.account.createThread(threadId, REPOSITORY)

  const myDevice = await machine.account.deviceId()
  let tell: ((heard: AccountListHeard | "account-changed") => void) | undefined
  let seq = 1
  machine.account.sessionListings = async () => ({ sessions: [], seq })
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const returning = new Map<string, Promise<void>>()
  const events: RuntimeEvent[] = []
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => machine.account, file: join(folder, "conversations.json"), emit: (event) => events.push(event), repositoryOf: async () => REPOSITORY,
    threads: () => store, returning: (threadId) => returning.get(threadId),
  })
  after(() => router.dispose())
  await router.start()
  await until("the list read", () => tell !== undefined)

  return {
    store, conversation, router, targets, events,
    /** The account's list says the conversation's Session runs on `threadId`, under `generation`. */
    listed: (threadId: string, generation: number, title = "Carry .env") => tell?.({ seq: ++seq, event: { type: "sessions-listed", sessions: [{
      session: placed.session, thread: placed.thread, conversation, harness: "opencode", title, state: "idle", folder: CLONE,
      createdAt: "2026-10-27T07:20:00.000Z", activityAt: "2026-10-27T07:20:00.000Z", generation, runsOn: { kind: "cloud", threadId }, listedAt: "2026-10-27T07:20:01.000Z",
    }] } }),
    /** A move up to the cloud's claim: released here, then the cloud's. The generation the claim gave it. */
    moveTo: (threadId: string) => {
      const runtime = cloudRuntimeOf(threadId)
      const move = MoveIdSchema.parse(randomUUID())
      store.beginMove({ move, thread: placed.thread, target: { kind: "cloud", runtime }, actor: store.person() })
      const handoff = store.release({ operationId: randomUUID(), move, actor: store.person() })
      store.confirm({ operationId: randomUUID(), receipt: { move, owner: { kind: "cloud", runtime }, sessions: handoff.sessions.map((each) => ({ id: each.id, generation: each.generation + 1 })) }, actor: store.person() })
      return store.execution(placed.session)!.generation
    },
    /** The move answers: this Mac follows the conversation on `threadId`, as the machine started it. */
    moved: async (threadId: string) => {
      await router.adopt({ conversationId: conversation, threadId, harness: "opencode", repository: REPOSITORY })
      router.started(conversation, encodeRuntimeValue({ session: { id: conversation, harness: "opencode", cwd: CLONE, status: "ready", nativeId: "ses-0" }, revision: 1, createdAt: 1 }))
    },
    /** A return of `threadId` begins: until `over`, nothing runs it. */
    returnFrom: (threadId: string) => {
      let over = () => {}
      returning.set(threadId, new Promise<void>((resolve) => (over = resolve)))
      return () => {
        returning.delete(threadId)
        over()
      }
    },
    /** The return brought it back: this Mac's store claims it, and each conversation is answered here again. */
    back: async (threadId: string) => {
      claimBack(store, placed.thread, cloudRuntimeOf(threadId), clock++)
      assert.deepEqual(await router.releaseThread(threadId), [conversation])
    },
    /** The cloud Threads a call went to. */
    sentTo: async (call: Promise<unknown>) => {
      targets.length = 0
      await call
      return [...targets]
    },
    read: () => router.route("mako:live-read", [conversation, { kind: "snapshot" }]),
    /** What windows heard listed or unlisted. */
    heard: () => events.filter((event) => event.type === "live-listed" || event.type === "live-unlisted").length,
  }
}

test("a Thread moved to the cloud, brought back and moved again: from each move's answer every call goes to the cloud Thread it named, from the return's every call is this Mac's, and the account's list, a moment behind, changes neither", async () => {
  const [first, second] = ["t-00000000000000b1", "t-00000000000000b2"]
  const thread = await movingThread("again", [first, second])
  const { router, conversation, read, sentTo } = thread

  // First move. The cloud's claim reaches the list before the move's answer reaches this Mac, as it did on production.
  const firstGeneration = thread.moveTo(first)
  thread.listed(first, firstGeneration)
  await thread.moved(first)
  assert.deepEqual(await sentTo(read()), [first])
  const remembered = z.object({ conversations: z.array(z.object({ conversationId: z.string(), threadId: z.string() }).loose()) }).parse(JSON.parse(await readFile(join(scratch, "again", "conversations.json"), "utf8")))
  assert.deepEqual(remembered.conversations.map((entry) => [entry.conversationId, entry.threadId]), [[conversation, first]], "the move's, remembered, not a row of the list's")
  // A window opens its folder there, and keeps it until it hears the conversation moved.
  const kept = await router.folder(conversation)
  assert.ok(kept)
  assert.deepEqual(await sentTo(kept.call("mako:git-status", [])), [first])
  const heardOfFirst = thread.heard()

  // Brought back. The list still says the cloud Thread runs it: it trails the return, and whatever else it says is heard.
  await thread.back(first)
  thread.listed(first, firstGeneration, "Carry .env, changed here")
  assert.equal(router.has(conversation), false, "its journal here is the one windows list")
  assert.deepEqual(await sentTo(read()), [], "answered here")
  assert.deepEqual(await read(), { handled: false })
  assert.equal(await kept.call("mako:git-status", []), "here", "its folder too")
  assert.equal(thread.heard(), heardOfFirst, "nothing listed it where it no longer runs")

  // Changed here, moved again, to a new cloud Thread, while the list still names the first: the calls the window makes
  // as the move answers (its folder's Git, the transcript, the app) go to the second, as does every one after.
  const secondGeneration = thread.moveTo(second)
  await thread.moved(second)
  const opened = await router.folder(conversation)
  assert.ok(opened)
  assert.deepEqual(await sentTo(Promise.all([opened.call("mako:git-status", []), read(), opened.call("mako:thread-app-start", [CLONE])])), [second, second, second])
  assert.deepEqual(await sentTo(kept.call("mako:git-status", [])), [second], "a window that kept its folder from the first move reads the second's")
  thread.listed(first, firstGeneration, "Carry .env, changed again")
  assert.deepEqual(await sentTo(read()), [second], "a row from before the return changes nothing")
  thread.listed(second, secondGeneration)
  assert.deepEqual(await sentTo(read()), [second], "nor the list catching up")
  assert.equal(thread.heard(), heardOfFirst, "nor did windows hear of it from the list")
})

test("a call made while a Thread comes back waits for the return, then goes where the Thread runs after: still the cloud if it stayed, here once it's back", async () => {
  const cloudThread = "t-00000000000000c1"
  const thread = await movingThread("meanwhile", [cloudThread])
  const { router, conversation, read, targets } = thread
  thread.moveTo(cloudThread)
  await thread.moved(cloudThread)
  const folder = await router.folder(conversation)
  assert.ok(folder)
  const calls = () => [read(), folder.call("mako:git-status", []), folder.call("mako:thread-app-start", [CLONE])] as const
  const settled = async (pending: readonly Promise<unknown>[]) => {
    let done = 0
    for (const each of pending) void each.then(() => done++, () => done++)
    await new Promise((resolve) => setTimeout(resolve, 50))
    return done
  }

  // A return the cloud refused: the Thread stayed, and what waited goes to it there.
  targets.length = 0
  let over = thread.returnFrom(cloudThread)
  let pending = calls()
  assert.equal(await settled(pending), 0, "each waits while nothing runs the Thread")
  assert.deepEqual(targets, [], "and nothing reaches the cloud Thread, which refuses work on the way back")
  over()
  const [stayedRead, stayedStatus, stayedApp] = await Promise.all(pending)
  assert.ok(stayedRead.handled && stayedStatus !== "here" && stayedApp !== "here", "answered in the cloud")
  assert.deepEqual(targets, [cloudThread, cloudThread, cloudThread])

  // A return that brings it back: what waited is answered here, and nothing goes to the machine that gave it up.
  targets.length = 0
  over = thread.returnFrom(cloudThread)
  pending = calls()
  assert.equal(await settled(pending), 0)
  await thread.back(cloudThread)
  over()
  assert.deepEqual(await Promise.all(pending), [{ handled: false }, "here", "here"], "each answered here")
  assert.deepEqual(targets, [])
})

test("a message that waited in the account for this Mac's own Session is claimed from the account, then taken here once, under its own ID; one for a Session this Mac no longer owns is left for its owner", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const mine = randomUUID()
  const moved = randomUUID()
  const row = (session: string, conversation: string): ListedSession => ({
    session, thread: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40", conversation, harness: "claude", title: "Retry the webhooks", state: "idle",
    createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: myDevice! }, listedAt: "2026-10-24T20:00:01.000Z",
  })
  const message = (session: string, conversation: string, text: string): WaitingMessage => ({ id: randomUUID(), session, conversation, text, from: "3d0f6c2a-8b1e-4f7a-9c5d-2e1b0a9f8d7c", at: "2026-10-25T09:00:00.000Z" })
  const first = message(mine, "c-mine", "Merge it once CI is green")
  const elsewhere = message(moved, "c-moved", "Tag the release")
  let tell: ((heard: AccountListHeard | "account-changed") => void) | undefined
  machine.account.sessionListings = async () => ({ sessions: [row(mine, "c-mine"), row(moved, "c-moved")], seq: 1, waiting: [first, elsewhere] })
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const acked: string[] = []
  machine.account.claimWaiting = async (_session, id) => (acked.push(id), { granted: true })
  const taken: string[] = []
  let release: (() => void) | undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  const options: CloudConversationsOptions = { heardAwake: () => {},
    account: () => machine.account, file: join(scratch, "taking", "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY,
    takeWaiting: async (waiting, claim) => {
      if (waiting.session === moved) return "not-mine"
      if (!(await claim())) return "refused"
      taken.push(waiting.id)
      await held
      return "taken"
    },
  }
  const router = new CloudConversations(options)
  after(() => router.dispose())
  await router.start()
  await until("taken here", () => taken.length === 1)
  // Heard again while it's being taken (the stream said it too): taken once.
  tell?.({ seq: 2, event: { type: "messages-waiting", session: mine, messages: [first] } })
  release?.()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual([acked, taken], [[first.id], [first.id]], "claimed once, then taken once under its own ID")
  assert.ok(!acked.includes(elsewhere.id), "a Session this Mac no longer owns: its owner takes it")
  tell?.({ seq: 3, event: { type: "messages-waiting", session: mine, messages: [] } })
  assert.equal(taken.length, 1)
})

test("a message on a list heard late, which went to the cloud with a continue, is refused to this Mac and never runs here; a lost claim is checked locally without replay", async (t) => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const session = randomUUID()
  const row: ListedSession = {
    session, thread: "6f1c9a52-0d4e-4b8e-9a51-3f2c7d1e8b40", conversation: "c-late", harness: "claude", title: "Retry the webhooks", state: "idle",
    createdAt: "2026-10-24T20:00:00.000Z", activityAt: "2026-10-24T20:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: myDevice! }, listedAt: "2026-10-24T20:00:01.000Z",
  }
  const message = (text: string): WaitingMessage => ({ id: randomUUID(), session, conversation: "c-late", text, from: "3d0f6c2a-8b1e-4f7a-9c5d-2e1b0a9f8d7c", at: "2026-10-25T09:00:00.000Z" })
  const gone = message("Merge it once CI is green")
  let tell: ((heard: AccountListHeard | "account-changed") => void) | undefined
  // This Mac comes back while the account's continue is under way: the first event it hears again still lists the
  // message under this Mac's Session; the continue that took it to the cloud comes after.
  let listed = false
  machine.account.sessionListings = async () => ((listed = true), { sessions: [row], seq: 1, waiting: [] })
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const claims: string[] = []
  let answer: (id: string) => Promise<WaitingClaim> = async () => ({ granted: false, status: 409, why: "That message isn't waiting any more" })
  machine.account.claimWaiting = async (_session, id) => (claims.push(id), answer(id))
  const ran: string[] = []
  const uncertain: string[] = []
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => machine.account, file: join(scratch, "taking-late", "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY,
    takeWaiting: async (waiting, claim, guard) => {
      if (guard.recovering) {
        assert.equal(await claim(), false)
        uncertain.push(waiting.id)
        return "recorded"
      }
      if (!(await claim())) return "refused"
      ran.push(waiting.id)
      return "taken"
    },
  })
  after(() => router.dispose())
  await router.start()
  await until("listed", () => listed)
  await new Promise((resolve) => setTimeout(resolve, 20))
  tell?.({ seq: 2, event: { type: "messages-waiting", session, messages: [gone] } })
  tell?.({ seq: 3, event: { type: "sessions-listed", sessions: [{ ...row, runsOn: { kind: "cloud", threadId: row.thread }, generation: 2 }] } })
  tell?.({ seq: 4, event: { type: "messages-waiting", session, messages: [] } })
  await until("claimed", () => claims.length === 1)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual([claims, ran], [[gone.id], []], "asked once, refused, and nothing ran here")

  // Losing the claim reply leaves the outcome unknown, even if the list no longer names it.
  tell?.({ seq: 5, event: { type: "sessions-listed", sessions: [{ ...row, generation: 3 }] } })
  const turn = () => new Promise<void>((done) => setImmediate(done))
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const lost = message("Tag the release")
  answer = async () => { throw new Error("fetch failed") }
  tell?.({ seq: 6, event: { type: "messages-waiting", session, messages: [lost] } })
  await turn()
  assert.equal(claims.length, 2)
  answer = async () => ({ granted: true })
  // The account took it off its list when it granted the lost claim: the list no longer says it waits.
  tell?.({ seq: 7, event: { type: "messages-waiting", session, messages: [] } })
  await turn()
  tell?.({ seq: 8, event: { type: "messages-waiting", session, messages: [] } })
  await turn()
  assert.deepEqual([claims, ran, uncertain], [[gone.id, lost.id], [], [lost.id]], "one receipt check, no replay")

  // A lost answer can outlive the listing, including when the claim already removed the message.
  const missing = message("Wait until this Session returns")
  const queued = message("Still in the queue")
  answer = async () => { throw new Error("Unavailable") }
  tell?.({ seq: 9, event: { type: "messages-waiting", session, messages: [missing] } })
  await turn()
  tell?.({ seq: 10, event: { type: "sessions-unlisted", sessions: [session] } })
  tell?.({ seq: 11, event: { type: "messages-waiting", session, messages: [queued] } })
  let seq = 11
  const unrelated = { ...row, session: randomUUID(), conversation: "elsewhere" }
  for (let i = 0; i < 30; i++) {
    await turn()
    t.mock.timers.tick(60_000)
    tell?.({ seq: ++seq, event: { type: "sessions-listed", sessions: [unrelated] } })
  }
  await turn()
  tell?.({ seq: ++seq, event: { type: "sessions-listed", sessions: [{ ...row, runsOn: { kind: "cloud", threadId: row.thread }, generation: 4 }] } })
  await turn()
  assert.equal(claims.length, 3, "neither the queue nor an unsettled claim retries while ownership is away")
  answer = async () => ({ granted: true })
  tell?.({ seq: ++seq, event: { type: "sessions-listed", sessions: [{ ...row, generation: 5 }] } })
  await turn()
  tell?.({ seq: ++seq, event: { type: "sessions-listed", sessions: [unrelated] } })
  await turn()
  tell?.({ seq: ++seq, event: { type: "messages-waiting", session, messages: [] } })
  await turn()
  assert.deepEqual(claims.slice(3), [queued.id])
  assert.deepEqual(ran, [queued.id], "only a fresh message reaches admission")
  assert.deepEqual(uncertain, [lost.id, missing.id])

  const hanging = message("Answer overtaken by a re-list")
  const pending = Promise.withResolvers<WaitingClaim>()
  answer = () => pending.promise
  tell?.({ seq: ++seq, event: { type: "messages-waiting", session, messages: [hanging] } })
  await turn()
  tell?.({ seq: ++seq, event: { type: "sessions-unlisted", sessions: [session] } })
  tell?.({ seq: ++seq, event: { type: "messages-waiting", session, messages: [] } })
  tell?.({ seq: ++seq, event: { type: "sessions-listed", sessions: [row] } })
  answer = async () => ({ granted: true })
  pending.reject(new Error("Answer lost"))
  await turn()
  assert.deepEqual(claims.slice(4), [hanging.id])
  assert.deepEqual(uncertain, [lost.id, missing.id], "the wrong generation cannot read the pending intake")
  assert.deepEqual(ran, [queued.id])

  const previous = message("Previous account")
  const old = Promise.withResolvers<WaitingClaim>()
  answer = () => old.promise
  tell?.({ seq: ++seq, event: { type: "messages-waiting", session, messages: [previous] } })
  await turn()
  tell?.("account-changed")
  old.resolve({ granted: true })
  await turn()
  assert.deepEqual(claims.slice(5), [previous.id])
  assert.ok(!ran.includes(previous.id), "a former account's grant cannot run here")
})

for (const change of ["unchanged", "withdrawn", "moved", "account-changed"]) test(`a burst beyond intake capacity drains once as slots open without polling the account (${change})`, async () => {
  const machine = await cloudMachine()
  const deviceId = (await machine.account.deviceId())!
  const at = new Date().toISOString()
  const sessions: ListedSession[] = Array.from({ length: 7 }, () => ({
    session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness: "claude", title: "Waiting", state: "idle",
    createdAt: at, activityAt: at, generation: 1, runsOn: { kind: "device", deviceId }, listedAt: at,
  }))
  const waiting: WaitingMessage[] = sessions.flatMap(({ session, conversation }) => Array.from({ length: 20 }, () => ({
    session, conversation, id: randomUUID(), text: "Queue this", from: randomUUID(), at,
  })))
  let reads = 0
  let tell: ((heard: AccountListHeard | "account-changed") => void) | undefined
  machine.account.onThreadListings = listener => ((tell = listener), () => {})
  machine.account.sessionListings = async () => ({ sessions, seq: ++reads, waiting })
  machine.account.devices = async () => ({ devices: [], current: deviceId })
  const first = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const claims: string[] = []
  machine.account.claimWaiting = async (_session, id) => {
    claims.push(id)
    await (claims.length === 1 ? first : gate).promise
    return { granted: true }
  }
  const ran: string[] = []
  let checks = 0
  const router = new CloudConversations({ heardAwake: () => {},
    account: () => machine.account, file: join(scratch, "taking-burst-" + change, "conversations.json"), emit: () => {}, repositoryOf: async () => REPOSITORY,
    takeWaiting: async (message, claim) => {
      checks++
      if (!(await claim())) return "refused"
      ran.push(message.id)
      return "taken"
    },
  })
  after(() => router.dispose())
  await router.start()
  await until("full", () => checks >= 140)
  assert.equal(claims.length, 128)
  const turn = () => new Promise<void>(done => setImmediate(done))
  const last = sessions[6]
  let seq = 1
  for (let i = 0; i < 20; i++) tell?.({ seq: ++seq, event: { type: "messages-waiting", session: last.session, messages: waiting.slice(120) } })
  first.resolve()
  await turn()
  await turn()
  assert.equal(claims.length, 129)
  assert.equal(checks, 141, "one released slot wakes just one local refusal")
  if (change === "withdrawn") tell?.({ seq: ++seq, event: { type: "messages-waiting", session: last.session, messages: waiting.slice(120, 129) } })
  if (change === "moved") tell?.({ seq: ++seq, event: { type: "sessions-listed", sessions: [{ ...last, generation: 2 }] } })
  if (change === "account-changed") {
    machine.account.id = async () => "another"
    machine.account.sessionListings = async () => ({ sessions: [], seq: ++reads, waiting: [] })
    tell?.("account-changed")
  }
  gate.resolve()
  await turn()
  await turn()
  assert.equal(ran.length, change === "unchanged" ? 140 : change === "moved" ? 120 : change === "withdrawn" ? 129 : 1)
  assert.deepEqual(claims, waiting.slice(0, change === "unchanged" ? 140 : 129).map(message => message.id))
  assert.equal(reads, change === "account-changed" ? 2 : 1)
  assert.equal(checks, change === "unchanged" ? 152 : 141)
})

/** This Mac's store takes back a Thread that ran on the cloud runtime `runtime`, as a return's claim does (`CloudReturns`). */
function claimBack(store: ThreadStore, thread: ThreadId, runtime: RuntimeId, releasedAt: number): void {
  const here = store.threadHandoff(thread)
  const handoff = { move: MoveIdSchema.parse(randomUUID()), source: { kind: "cloud" as const, runtime }, target: store.self, releasedAt, thread: here.thread, sessions: here.sessions.map((each) => ({ ...each, generation: each.generation + 1 })) }
  store.claim({ operationId: randomUUID(), handoff, actor: store.person() })
}

/** A Session ID for a conversation, the same each time it's asked. */
function randomUUIDFor(conversation: string): string {
  const known = sessionIds.get(conversation) ?? randomUUID()
  sessionIds.set(conversation, known)
  return known
}
const sessionIds = new Map<string, string>()

test("cloud starts verify approved files on send and leave stale machines unused", async () => {
  const machine = await cloudMachine()
  let revision = "one"
  const { router } = conversations(machine.account, join(scratch, "carry", "conversations.json"), undefined, undefined, undefined, {
    carried: async (_folder, _why, repository) => {
      assert.equal(repository, REPOSITORY.url)
      if (!revision) throw new Error("private detail")
      return revision
    },
  })
  const start = () => router.route("mako:live-start", ["claude", "/Users/me/project", { conversationId: randomUUID(), cloud: {} }])
  assert.equal(await prepare(router), "ready")
  revision = "two"
  await start()
  assert.equal(machine.created.length, 2, "the edited setup needs a fresh machine")
  assert.equal(await prepare(router), "ready")
  await start()
  assert.equal(machine.created.length, 3, "the unchanged setup uses the warm machine")
  assert.equal(await prepare(router), "ready")
  revision = ""
  await assert.rejects(start(), /Projects & Git/)
  assert.equal(router.preparedMachine(REPOSITORY), undefined)
  assert.equal(await prepare(router), "none")
  await assert.rejects(start(), /Projects & Git/)
  assert.equal(machine.created.length, 4)
  assert.equal(machine.calls.filter((call) => call.channel === "mako:live-start").length, 2)
})

/** The gateway's answer to a call while a cloud Thread's move to a new machine has failed: not applied, until the person writes. */
const moveFailed = (operation: Operation): Reply => ({ v: PROTOCOL_VERSION, id: operation.id, ok: false,
  problem: problem("owner-unavailable", "This Thread couldn't start again", operation.correlationId, "not-applied", { status: 409, detail: "Send a new message to try again." }) })

/**
 * A cloud Thread whose move failed, with Fix failing checks watching a pull request it opened, every tick of its watch
 * for an hour: what reaches the gateway. Production, 2026-12-13 to 12-17: its message to the Thread went again every 8
 * minutes (`READ_MAX_MS`), each time as a new call.
 */
async function failedMove(heardFirst: boolean) {
  const machine = await cloudMachine()
  const session = machine.account.session
  const failing = { on: false }
  /** Mako's own sends and the person's messages the gateway took while the move had failed. */
  const sends: string[] = []
  machine.account.session = () => {
    const opened = session()
    return { ...opened, call: async (operation, signal) => {
      if (!failing.on) return opened.call(operation, signal)
      if (operation.op === "host.live-prompt" || operation.op === "host.live-continue-turn") sends.push(operation.op)
      return moveFailed(operation)
    } }
  }
  const { router, events } = conversations(machine.account, join(scratch, `move-failed-${heardFirst}`, "conversations.json"))
  const conversationId = randomUUID()
  await router.route("mako:live-start", ["codex", "/Users/someone/project", { conversationId, cloud: { repository: REPOSITORY } }])
  const [threadId] = machine.created
  machine.batch(threadId!, conversationId, 2, "ready")
  await until("its first batch", () => events.some((event) => event.type === "live-batch"))
  failing.on = true
  if (heardFirst) {
    machine.notice(threadId!, "failed")
    await until("the failed move heard", () => events.some((event) => event.type === "cloud-machine-notice"))
  }
  const clock = { now: Date.parse("2026-12-17T12:00:00Z") }
  const HEAD = "b".repeat(40)
  const told: string[] = []
  const checks = new PullChecks({
    pulls: () => [{ thread: "thread-1", worktree: "/Users/someone/.mako/worktrees/app/fix", repoRoot: "/Users/someone/app", pull: { number: 12, title: "Fix", url: "https://github.com/acme/app/pull/12", branch: "mako/fix", state: "open", head: HEAD, checks: "failed" } }],
    refresh: () => {},
    read: async () => ({ state: "open", url: "https://github.com/acme/app/pull/12", head: HEAD, checks: [{ name: "lint", state: "failed" }, { name: "test", state: "passed" }], reviews: [] }),
    automation: async () => FIX_CHECKS.definition({ salt: "salt-salt", timezone: "UTC" }),
    thread: () => ({ kind: "idle", conversation: conversationId }),
    conversation: () => conversationId,
    checkout: async () => undefined,
    account: () => undefined,
    readFolder: "/Users/someone/data/automations",
    // As this device tells a Thread that runs elsewhere (`core-automations.ts`): Mako's line there, a turn wait's.
    tell: async (conversation, request, text) => {
      told.push(request)
      const routed = await router.route("mako:live-prompt", [conversation, request, text, [], undefined, { actor: { kind: "service", name: "turn-wait" } }])
      if (!routed.handled) throw new Error("The Thread's place couldn't take the message.")
    },
    run: async () => { throw new Error("its Thread is here") },
    exists: async () => true,
    requestId: (key) => namedUuid(`pull-checks\n${key}`),
    path: join(scratch, `move-failed-${heardFirst}`, "pull-checks.json"),
    now: () => clock.now,
  })
  for (let minute = 0; minute <= 60; minute += 2) {
    clock.now = Date.parse("2026-12-17T12:00:00Z") + minute * 60_000
    await checks.tick()
  }
  return { machine, router, events, failing, sends, told, conversationId, threadId: threadId!, checks, clock }
}

test("after a cloud Thread's move failed, Fix failing checks' message goes to the gateway at most once, however often its watch tries it", async () => {
  const heard = await failedMove(true)
  assert.ok(heard.told.length > 3, "the watch keeps trying the message, as it does a Thread it couldn't tell")
  assert.deepEqual(heard.sends, [], "the failed move was heard: none of Mako's own sends goes")
  const unheard = await failedMove(false)
  assert.deepEqual(unheard.sends, ["host.live-prompt"], "with no word heard yet, the first send learns it, and nothing after it goes")
})

test("after a cloud Thread's move failed, the person's message still goes, Mako's continuation doesn't, and both go again once the Thread is heard at work", async () => {
  const { machine, router, failing, sends, conversationId, threadId, checks, clock, events } = await failedMove(true)
  // Mako's continuation of a cut turn (a move's, `CloudMoves`) is refused here, unapplied, as the gateway would.
  await assert.rejects(router.callThread(threadId, "mako:live-continue-turn", [conversationId, randomUUID(), { reason: "handed-off", continues: "r-1" }], conversationId),
    (error: Error) => error instanceof CloudRecoveryError && !error.unconfirmed)
  assert.deepEqual(sends, [])
  // The person's own message is the one call that tries the move again: it goes, and the gateway answers it.
  await assert.rejects(router.route("mako:live-prompt", [conversationId, randomUUID(), "Try again", [], undefined]), CloudRecoveryError)
  assert.deepEqual(sends, ["host.live-prompt"])
  // Its machine is back: its events say so, and Mako's own sends go again.
  failing.on = false
  const before = events.length
  machine.batch(threadId, conversationId, 3, "ready")
  await until("the machine heard again", () => events.length > before)
  clock.now += 10 * 60_000
  await checks.tick()
  assert.ok(machine.calls.some((call) => call.channel === "mako:live-prompt"), "Fix failing checks' message reached the machine")
})

/**
 * A window opening a cloud Thread whose machine can't start, and keeping it open, with nobody writing: what the gateway
 * would keep waiting in the Thread's queue for the machine. Anything kept there keeps the Thread from being archived
 * ("A message is on its way"), up to half an hour. In production a Thread opened on the desk this way couldn't be
 * archived for 30 minutes.
 */
test("viewing a cloud Thread whose machine can't start queues nothing at the gateway, so nothing keeps it from being archived", async () => {
  const machine = await cloudMachine()
  const open = machine.account.session
  const stuck = { on: false }
  const asked: Array<{ op: string; how: "passive" | "refused if unstarted" | "queued" }> = []
  machine.account.session = () => {
    const session = open()
    return { ...session, call: async (operation, signal) => {
      if (!stuck.on) return session.call(operation, signal)
      // As the gateway does: a passive look is answered at once, a read that won't wait out a failed wake is refused at
      // once, and anything else is kept until the machine takes it (here answered, so the test needn't wait it out).
      const how = operation.passive ? "passive" : operation.whenUnstarted === "refuse" ? "refused if unstarted" : "queued"
      asked.push({ op: operation.op, how })
      return { v: PROTOCOL_VERSION, id: operation.id, ok: false as const,
        problem: problem("owner-unavailable", "This Thread's machine couldn't start", operation.correlationId, "not-applied", { status: 503 }) }
    } }
  }
  const { router } = conversations(machine.account, join(scratch, "viewing-stuck", "conversations.json"))
  const id = randomUUID()
  await router.route("mako:live-start", ["claude", "/Users/someone/project", { conversationId: id, cloud: { repository: REPOSITORY } }])
  const folder = (await router.folder(id))!
  stuck.on = true
  // What a window asks as it opens the Thread and keeps showing it (seen in a desk's host log, in this order).
  await Promise.allSettled([
    router.route("mako:thread-watched", [id, true]),
    router.route("mako:live-read", [id, { kind: "snapshot" }]),
    router.route("mako:agents-back-place", [id]),
    folder.call("mako:git-status", []),
    router.route("mako:resolve-file-references", [{ liveId: id, asOf: 123 }, ["src/app.ts"]]),
    folder.call("mako:checkout-refresh", [CLONE]),
    folder.call("mako:thread-app", [CLONE]),
  ])
  const ops = asked.map((each) => each.op)
  for (const op of ["host.thread-watched", "host.live-read", "host.agents-back-place", "host.git-status", "host.resolve-file-references", "host.checkout-refresh", "host.thread-app"])
    assert.ok(ops.includes(op), `${op} reached the gateway: ${ops.join(", ")}`)
  assert.deepEqual(asked.filter((each) => each.how === "queued"), [], "nothing a window asks by itself waits in the Thread's queue")
  assert.deepEqual([...new Set(asked.filter((each) => each.how === "refused if unstarted").map((each) => each.op))].sort(), ["host.git-status", "host.live-read"],
    "the transcript and changes still wake the machine, but give up when its wake fails")
})

test("a list read that failed is read again on each sign the cloud answers, once each, and only then", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const studio = "3b7d9f1a-2c4e-4a6b-8d0f-1e3a5c7e9b2d"
  const row = (conversation: string, title: string): ListedSession => ({ session: randomUUIDFor(conversation), thread: randomUUID(), conversation, harness: "codex", title, state: "working",
    folder: CLONE, createdAt: "2026-12-24T09:00:00.000Z", activityAt: "2026-12-24T09:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-12-24T09:00:01.000Z" })
  const missed = row(randomUUID(), "Listed while the link was down")
  const later = row(randomUUID(), "Listed after")
  const answers: Array<SessionListings | Error> = [{ sessions: [], seq: 1 }, new Error("fetch failed"), new Error("fetch failed"), { sessions: [missed, later], seq: 3 }]
  let reads = 0
  machine.account.sessionListings = async () => {
    const answer = answers[Math.min(reads++, answers.length - 1)]
    if (answer instanceof Error) throw answer
    return answer
  }
  machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
  let tell: ((heard: AccountListNotice) => void) | undefined
  let answered: (() => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  let letGo = false
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => { letGo = true })
  // Only the signs the test gives: the machine's own calls to the fake cloud aren't the cloud answering again.
  machine.account.onCloudRequest = () => () => {}
  const { router } = conversations(machine.account, join(testScratch("mako-list-owed-"), "conversations.json"))
  const shown = (id: string) => router.summaries().some((summary) => summary.session.id === id)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
  await router.start()
  await until("the first list read", () => reads === 1)
  // A heartbeat with nothing owed reads nothing.
  answered?.()
  await settle()
  assert.equal(reads, 1, "a list read whole stays in step from the stream")
  // The account's link opens again: the list is read again, and that read fails.
  tell?.("linked")
  await until("the read on the new link", () => reads === 2)
  await settle()
  assert.equal(shown(missed.conversation), false)
  // The stream's next word is taken as it is, and the account relaying it reads the list once more; that read fails too.
  tell?.({ seq: 3, event: { type: "sessions-listed", sessions: [later] } })
  await until("the account's next word taken", () => shown(later.conversation), 1_000)
  await until("the list read again on the stream's word", () => reads === 3)
  // A read failing again and again isn't repeated on every word.
  for (let seq = 4; seq < 24; seq++) tell?.({ seq, event: { type: "sessions-listed", sessions: [later] } })
  await settle()
  assert.equal(reads, 3, "a word reads it once, not each word")
  assert.equal(shown(missed.conversation), false)
  // The cloud answering the link's heartbeat is a sign of its own: it reads it again.
  answered?.()
  await until("the list read again on the link's heartbeat", () => shown(missed.conversation), 1_000)
  assert.equal(reads, 4, "read once more, on that heartbeat")
  // Read whole again, it's owed no longer: the next heartbeat reads nothing.
  answered?.()
  tell?.({ seq: 24, event: { type: "sessions-listed", sessions: [later] } })
  await settle()
  assert.equal(reads, 4, "nothing owed once a read succeeded")
  await router.dispose()
  assert.ok(letGo, "a closed router stops hearing the link's heartbeat")
})

test("a list read that keeps failing is read again only on what can cure it, and stands as failing while it does", async () => {
  const kinds = [
    // No answer: the cloud answering the link's heartbeat may cure it, once.
    { kind: "unreachable", fails: () => new Error("fetch failed"), onPong: 1 },
    // A timeout's words change with how long it waited; how it failed doesn't.
    { kind: "unreachable", fails: (read: number) => new CloudAccountError(`The Mako cloud didn't answer within ${30 + read} seconds.`, "unreachable"), onPong: 1 },
    // The link answering cures none of these: only the cloud, or this build, changing.
    { kind: "failed", fails: () => new CloudAccountError("The Mako cloud refused that.", "failed"), onPong: 0 },
    { kind: "refused", fails: () => new CloudAccountError("Not this account's.", "refused"), onPong: 0 },
    { kind: "unreadable", fails: () => new CloudAccountError("This version of Mako can't read the Mako cloud's answer.", "unreadable"), onPong: 0 },
  ] as const
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  for (const { kind, fails, onPong } of kinds) {
    const machine = await cloudMachine()
    const myDevice = await machine.account.deviceId()
    let reads = 0, failing = true
    machine.account.sessionListings = async () => {
      reads += 1
      if (failing) throw fails(reads)
      return { sessions: [], seq: 1 }
    }
    machine.account.devices = async () => ({ devices: [], current: myDevice! })
    let tell: ((heard: AccountListNotice) => void) | undefined
    let answered: (() => void) | undefined
    machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
    machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
    // Only the signs the test gives: the machine's own calls to the fake cloud aren't the cloud answering again.
    machine.account.onCloudRequest = () => () => {}
    const readings = new SyncRecorder()
    const areas = new SyncAreas()
    const stopKeeping = areas.follow()
    followThreadList(readings)
    const lines: HostLogLine[] = []
    const stopHearing = followHostLog((line) => { if (line.scope === "thread-list") lines.push(line) })
    const area = () => areas.readings().areas.find((each) => each.area === "thread-list")
    try {
      const { router } = conversations(machine.account, join(testScratch("mako-list-failing-"), "conversations.json"), undefined, undefined, readings)
      await router.start()
      await until(`${kind}: the first list read`, () => reads === 1)
      // An hour of the link's heartbeats while ownership waits, a pong each 5 s.
      for (let pong = 0; pong < 720; pong++) {
        answered?.()
        await flush()
      }
      await until(`${kind}: the reads a pong cures`, () => reads === 1 + onPong)
      assert.equal(reads, 1 + onPong, `${kind}: read ${reads} times in an hour of pongs`)
      // A new link may be a cure for any of them: read once more, and not again on the pongs after it.
      tell?.("linked")
      await until(`${kind}: the read on the new link`, () => reads === 2 + onPong)
      for (let pong = 0; pong < 100; pong++) {
        answered?.()
        await flush()
      }
      assert.equal(reads, 2 + onPong, `${kind}: a new link's failed read isn't repeated on pongs`)
      assert.equal(area()?.state, "failing", `${kind}: the list stands as failing`)
      assert.deepEqual({ reason: area()?.failing?.reason, count: area()?.failing?.count }, { reason: kind, count: 2 + onPong })
      // The cloud is back: the next new link reads it, and it's said.
      failing = false
      tell?.("linked")
      await until(`${kind}: the list read once it's answered`, () => area()?.state === "ok")
      for (let pong = 0; pong < 100; pong++) {
        answered?.()
        await flush()
      }
      assert.equal(reads, 3 + onPong, `${kind}: nothing read on pongs once it's read`)
      assert.deepEqual(lines.map((line) => [line.message, line.fields?.outcome, line.fields?.reason]), [["read list", "failed", kind], ["read list", "ok", undefined]],
        `${kind}: a line when it began failing and one when it was read again, however often it failed between`)
      assert.equal(lines[1]?.fields?.failedReads, 2 + onPong, `${kind}: the line that it's read says how often it failed`)
    } finally {
      stopHearing()
      stopKeeping()
    }
  }
})

test("a list read that failed is read once the cloud answers again, for every kind, and never in a loop", async () => {
  // `down`: how the cloud fails another call the same way it fails the list, where it can. A refusal, or an answer this
  // build can't read, is the list's own: another call's recovery says nothing of it.
  const kinds = [
    { name: "no answer", kind: "unreachable", fails: () => new Error("fetch failed"), pong: 1, down: { outcome: "unreachable", ms: 15_000 } },
    // The slow link: the link's small frames get through, but the list's answer takes longer than a call waits.
    { name: "the slow link", kind: "unreachable", fails: () => new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable"), pong: 1, down: { outcome: "unreachable", ms: 15_000 } },
    { name: "busy", kind: "busy", fails: () => new CloudAccountError("The Mako cloud is busy just now.", "busy"), pong: 1, down: { outcome: "failed", status: 503, ms: 0 } },
    { name: "a server's failure", kind: "failed", fails: () => new CloudAccountError("The Mako cloud couldn't do that just now.", "failed"), pong: 0, down: { outcome: "failed", status: 500, ms: 0 } },
    { name: "a refusal", kind: "refused", fails: () => new CloudAccountError("Not this account's.", "refused"), pong: 0, down: undefined },
    { name: "an answer this build can't read", kind: "unreadable", fails: () => new CloudAccountError("This version of Mako can't read the Mako cloud's answer.", "unreadable"), pong: 0, down: undefined },
  ] as const
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  for (const { name, kind, fails, pong, down } of kinds) {
    const machine = await cloudMachine()
    const myDevice = await machine.account.deviceId()
    const studio = "3b7d9f1a-2c4e-4a6b-8d0f-1e3a5c7e9b2d"
    const missed: ListedSession = { session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), harness: "codex", title: "Listed while it failed", state: "working",
      folder: CLONE, createdAt: "2026-12-24T09:00:00.000Z", activityAt: "2026-12-24T09:00:00.000Z", generation: 1, runsOn: { kind: "device", deviceId: studio }, listedAt: "2026-12-24T09:00:01.000Z" }
    let reads = 0, failing = true
    machine.account.sessionListings = async () => {
      reads += 1
      if (failing) throw fails()
      return { sessions: [missed], seq: 1 }
    }
    machine.account.devices = async () => ({ devices: [{ id: studio, name: "Studio" }], current: myDevice! })
    let tell: ((heard: AccountListNotice) => void) | undefined
    let answered: (() => void) | undefined
    let requested: ((call: CloudCall) => void) | undefined
    let stoppedRequests = false
    machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
    machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
    machine.account.onCloudRequest = (listener) => ((requested = listener), () => { stoppedRequests = true })
    const readings = new SyncRecorder()
    const areas = new SyncAreas()
    const stopKeeping = areas.follow()
    followThreadList(readings)
    const area = () => areas.readings().areas.find((each) => each.area === "thread-list")
    // A day's worth of what a quiet host hears while the list fails, shortened: the link's heartbeats, the account's
    // words, and the cloud answering its other calls.
    let seq = 100
    const quietSpell = async (answering = true) => {
      for (let round = 0; round < 200; round++) {
        answered?.()
        if (round % 10 === 0) tell?.({ seq: seq++, event: { type: "device-quiet", deviceId: studio, since: "2026-12-24T09:00:00.000Z" } })
        if (answering && round % 20 === 0) requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
        await flush()
      }
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    try {
      const { router } = conversations(machine.account, join(testScratch("mako-list-cured-"), "conversations.json"), undefined, undefined, readings)
      const shown = () => router.summaries().some((summary) => summary.session.id === missed.conversation)
      await router.start()
      await until(`${name}: the first list read`, () => reads === 1)
      // Failing, each sign that may cure it reads once, and a read it gave that fails the same way spends it.
      await quietSpell()
      const signs = 1 + pong + 2
      assert.equal(reads, signs, `${name}: read once for each sign while it fails (${reads})`)
      await quietSpell()
      assert.equal(reads, signs, `${name}: not read again on the same signs: no loop`)
      assert.deepEqual({ state: area()?.state, fix: area()?.failing?.fix }, { state: "failing", fix: kind === "unreadable" ? "update" : kind === "refused" ? undefined : "read-again" },
        `${name}: with no sign left, the area offers the one fix, and none the cloud would refuse again`)
      assert.equal(shown(), false)
      // Another route failing and answering again, as one polled every 45 s may, says nothing of a list that failed while
      // the rest answered: however often it flaps, nothing reads the list.
      for (let flap = 0; flap < 20; flap++) {
        requested?.({ route: "rules.read", outcome: "failed", status: 500, ms: 0 })
        requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
      }
      await quietSpell(false)
      assert.equal(reads, signs, `${name}: an unrelated route's flaps read nothing`)
      if (down) {
        // The cloud fails another call the way it fails the list, and the list's next read fails while it does: the
        // cloud answering again is the list's cure too, once.
        requested?.({ route: "rules.read", ...down })
        tell?.("linked")
        await until(`${name}: the new link's read`, () => reads === signs + 1)
        await quietSpell(false)
        assert.equal(reads, signs + 1, `${name}: the cloud still down is no cure`)
        failing = false
        requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
        await until(`${name}: the list read once the cloud answers again`, () => shown() && area()?.state === "ok")
        assert.equal(reads, signs + 2, `${name}: read once, as the cloud answered`)
      } else {
        // A refusal or an answer this build can't read: another call failing and answering again re-arms nothing.
        requested?.({ route: "rules.read", outcome: "unreachable", ms: 15_000 })
        requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
        await quietSpell(false)
        assert.equal(reads, signs, `${name}: the cloud's recovery is no cure for the list's own failure`)
        failing = false
        await router.relist()
        assert.ok(shown() && area()?.state === "ok", `${name}: the person reading it again reads it`)
        assert.equal(reads, signs + 1)
      }
      const read = reads
      await quietSpell()
      assert.equal(reads, read, `${name}: nothing read on what it hears once it's read whole`)
      await router.dispose()
      assert.ok(stoppedRequests, `${name}: a closed router stops hearing the cloud's calls`)
    } finally {
      stopKeeping()
    }
  }
})

test("only a call that fails the way the list did counts as the cloud down: another kind, or a refusal, re-arms nothing", async () => {
  // M10, M11: a 5xx counts as down for a list that failed so, and another call's refusal never does.
  const cases = [
    { name: "a server's failure, then its recovery", list: "failed", fail: { outcome: "failed", status: 500, ms: 0 }, again: true },
    { name: "no answer, for a server's failure", list: "failed", fail: { outcome: "unreachable", ms: 15_000 }, again: false },
    { name: "a refusal, for a server's failure", list: "failed", fail: { outcome: "refused", status: 403, ms: 0 }, again: false },
    { name: "a refusal, for a refused list", list: "refused", fail: { outcome: "refused", status: 403, ms: 0 }, again: false },
  ] as const
  for (const { name, list, fail, again } of cases) {
    const machine = await cloudMachine()
    const myDevice = await machine.account.deviceId()
    let reads = 0
    machine.account.sessionListings = async () => {
      reads += 1
      throw new CloudAccountError("The Mako cloud couldn't do that just now.", list)
    }
    machine.account.devices = async () => ({ devices: [], current: myDevice! })
    let tell: ((heard: AccountListNotice) => void) | undefined
    let requested: ((call: CloudCall) => void) | undefined
    machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
    machine.account.onAccountAnswered = () => () => {}
    machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
    const { router } = conversations(machine.account, join(testScratch("mako-list-down-"), "conversations.json"))
    await router.start()
    await until(`${name}: the first read`, () => reads === 1)
    await new Promise((resolve) => setTimeout(resolve, 5))
    // Spend the answer and the word: two reads.
    requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    await until(`${name}: the answer's read`, () => reads === 2)
    tell?.({ seq: 2, event: { type: "device-quiet", deviceId: "3b7d9f1a-2c4e-4a6b-8d0f-1e3a5c7e9b2d", since: "2026-12-24T09:00:00.000Z" } })
    await until(`${name}: the word's read`, () => reads === 3)
    // Another call fails, and the list's next read fails while it does.
    requested?.({ route: "rules.read", ...fail })
    tell?.("linked")
    await until(`${name}: the new link's read`, () => reads === 4)
    await new Promise((resolve) => setTimeout(resolve, 5))
    requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(reads, again ? 5 : 4, `${name}: ${again ? "read again as the cloud answered" : "nothing read"}`)
    // Once re-armed, the cloud answering again without failing in between doesn't re-arm it again (M12).
    requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(reads, again ? 5 : 4, `${name}: no read on an answer that follows an answer`)
    await router.dispose()
  }
})

test("the read's own devices call answering as the list fails spends no sign", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.sessionListings = async () => {
    reads += 1
    // The devices' read beside the list's answers first, as it did on a slow link, then the list fails.
    requested?.({ route: "devices.list", outcome: "ok", status: 200, ms: 0 })
    await new Promise((resolve) => setTimeout(resolve, 5))
    throw new Error("fetch failed")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let answered: (() => void) | undefined
  machine.account.onThreadListings = () => () => {}
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const { router } = conversations(machine.account, join(testScratch("mako-list-own-call-"), "conversations.json"))
  await router.start()
  await until("the first read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(reads, 1, "its own devices call is no sign")
  answered?.()
  await until("the pong's read", () => reads === 2)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(reads, 2, "one pong, one read: the read's devices call answering didn't read it back to back")
  // A call of another route begun after the read failed is the cloud answering: its sign wasn't spent.
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
  await until("the answer's read", () => reads === 3)
  await router.dispose()
})

test("a call whose answer began and then stalled is the cloud down, so the call that answers after it reads a list that failed with it", async () => {
  // The commonest slow-link failure: another call's answer begins, and is heard answering, then its body stops. The list's
  // own calls stall with it and say nothing of the rest of the cloud.
  // A body that broke off is as much no answer as one that stalled.
  for (const [route, outcome, again] of [["rules.read", "stalled", true], ["rules.read", "failed", true], ["devices.list", "stalled", false]] as const) {
    const machine = await cloudMachine()
    const myDevice = await machine.account.deviceId()
    let reads = 0
    machine.account.sessionListings = async () => {
      reads += 1
      throw new CloudAccountError("The Mako cloud's answer stopped arriving.", "unreachable")
    }
    machine.account.devices = async () => ({ devices: [], current: myDevice! })
    let tell: ((heard: AccountListNotice) => void) | undefined
    let requested: ((call: CloudCall) => void) | undefined
    let stalled: ((body: Parameters<Parameters<NonNullable<CloudAccount["onCloudAnswer"]>>[0]>[0]) => void) | undefined
    machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
    machine.account.onAccountAnswered = () => () => {}
    machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
    let stoppedAnswers = false
    machine.account.onCloudAnswer = (listener) => ((stalled = listener), () => { stoppedAnswers = true })
    const { router } = conversations(machine.account, join(testScratch("mako-list-stalled-"), "conversations.json"))
    await router.start()
    await until(`${route} ${outcome}: the first read`, () => reads === 1)
    await new Promise((resolve) => setTimeout(resolve, 5))
    // Spend the answer and the word: two reads.
    requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    await until(`${route} ${outcome}: the answer's read`, () => reads === 2)
    tell?.({ seq: 2, event: { type: "device-quiet", deviceId: "3b7d9f1a-2c4e-4a6b-8d0f-1e3a5c7e9b2d", since: "2026-12-24T09:00:00.000Z" } })
    await until(`${route} ${outcome}: the word's read`, () => reads === 3)
    // A call answers as its answer begins, then its body stalls; the list's next read fails while it does.
    requested?.({ route, outcome: "ok", status: 200, ms: 0 })
    stalled?.({ route, outcome })
    tell?.("linked")
    await until(`${route} ${outcome}: the new link's read`, () => reads === 4)
    await new Promise((resolve) => setTimeout(resolve, 5))
    requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(reads, again ? 5 : 4, `${route} ${outcome}: ${again ? "read again as the cloud answered after it" : "the list's own stall says nothing"}`)
    await router.dispose()
    assert.ok(stoppedAnswers, "it stops hearing the account's answers once disposed")
  }
})

test("a call heard while a read is out counts only if it began after that read did", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  let release: (() => void) | undefined
  // Called through this, so the read's own setting of it, in its callback, is seen here.
  const releaseRead = () => release?.()
  machine.account.sessionListings = async () => {
    reads += 1
    // The new link's read hangs until the test lets it fail.
    if (reads === 2) await new Promise<void>((resolve) => { release = resolve })
    throw new CloudAccountError("The Mako cloud couldn't do that just now.", "failed")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice) => void) | undefined
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  machine.account.onAccountAnswered = () => () => {}
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const { router } = conversations(machine.account, join(testScratch("mako-list-mid-read-"), "conversations.json"))
  await router.start()
  await until("the first read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  tell?.("linked")
  await until("the new link's read under way", () => release !== undefined)
  await new Promise((resolve) => setTimeout(resolve, 20))
  // Begun a minute ago, before this read: it answers as the read is out, and says nothing the read won't.
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 60_000 })
  release?.()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(reads, 2, "a call begun before the read is no sign of it")
  // Begun after a read under way began: news, tried once that read fails.
  release = undefined
  reads = 1
  tell?.("linked")
  await until("another read under way", () => release !== undefined)
  await new Promise((resolve) => setTimeout(resolve, 20))
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
  releaseRead()
  await until("the answer's read after it", () => reads === 3)
  await router.dispose()
})

test("a busy cloud's Retry-After reads the list again then, and a list no sign is left for says so and offers its fix", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  const answers: Array<Error | SessionListings> = [
    new CloudAccountError("The Mako cloud is busy just now.", "busy", 40), // the first read: ask again in 40 ms
    new CloudAccountError("The Mako cloud is busy just now.", "busy"), // the Retry-After's read: no time given
    new CloudAccountError("The Mako cloud is busy just now.", "busy"), // the pong's
    new CloudAccountError("The Mako cloud is busy just now.", "busy"), // the answer's
    new CloudAccountError("The Mako cloud is busy just now.", "busy"), // the word's
    { sessions: [], seq: 1 }, // read again by the person
  ]
  machine.account.sessionListings = async () => {
    const answer = answers[Math.min(reads++, answers.length - 1)]
    if (answer instanceof Error) throw answer
    return answer
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice) => void) | undefined
  let answered: (() => void) | undefined
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const readings = new SyncRecorder()
  const areas = new SyncAreas()
  const stopKeeping = areas.follow()
  followThreadList(readings)
  const area = () => areas.readings().areas.find((each) => each.area === "thread-list")
  const failed = (count: number) => area()?.failing?.count === count
  try {
    const { router } = conversations(machine.account, join(testScratch("mako-list-retry-after-"), "conversations.json"), undefined, undefined, readings)
    await router.start()
    await until("the first read failed", () => failed(1))
    assert.match(area()?.failing?.said ?? "", /asked to be asked again/, "the area says the cloud's own time")
    assert.equal(area()?.failing?.fix, undefined, "and offers nothing: it reads itself")
    await until("read again at the cloud's time, with no sign", () => failed(2))
    // Each sign spends its one read.
    answered?.()
    await until("the pong's read failed", () => failed(3))
    assert.equal(area()?.failing?.fix, undefined, "a sign still to come: nothing to press")
    requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    await until("the answer's read failed", () => failed(4))
    tell?.({ seq: 2, event: { type: "device-quiet", deviceId: "3b7d9f1a-2c4e-4a6b-8d0f-1e3a5c7e9b2d", since: "2026-12-24T09:00:00.000Z" } })
    await until("the word's read failed", () => failed(5))
    assert.equal(reads, 5)
    assert.deepEqual({ fix: area()?.failing?.fix, said: area()?.failing?.said }, {
      fix: "read-again", said: "The Mako cloud is still too busy to list your other devices' Threads, though it answers other calls.",
    }, "it says what's true, and offers the one fix, never a re-read that won't come")
    await router.relist()
    assert.equal(area()?.state, "ok", "the person's read reads it")
    await router.dispose()
  } finally {
    stopKeeping()
  }
})

test("the list read's own devices call answering is no cloud answering again, so spent signs stay spent on a slow link", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.sessionListings = async () => {
    reads += 1
    // The read's own devices call answers, small; another call on the same slow link goes unanswered, then the list does.
    requested?.({ route: "devices.list", outcome: "ok", status: 200, ms: 0 })
    requested?.({ route: "rules.read", outcome: "unreachable", ms: 15_000 })
    await new Promise((resolve) => setTimeout(resolve, 2))
    throw new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let answered: (() => void) | undefined
  machine.account.onThreadListings = () => () => {}
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const { router } = conversations(machine.account, join(testScratch("mako-list-own-route-"), "conversations.json"))
  await router.start()
  await until("the first read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  for (let pong = 0; pong < 10; pong++) {
    answered?.()
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  assert.equal(reads, 2, "the pong spends its one read; the read's own devices call gives it no other")
  await router.dispose()
})

test("the cloud answering again gives the list's signs their reads back once for each failed read, not on each answer after", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.sessionListings = async () => {
    reads += 1
    await new Promise((resolve) => setTimeout(resolve, 5))
    // The first read fails as another call does; the second, given by the cloud answering again, sees the cloud go
    // and come back once more while it's out: that's no new failure of the list's, and gives nothing back.
    requested?.({ route: "rules.read", outcome: "unreachable", ms: 15_000 })
    if (reads === 2) requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    throw new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  machine.account.onThreadListings = () => () => {}
  machine.account.onAccountAnswered = () => () => {}
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const { router } = conversations(machine.account, join(testScratch("mako-list-rearm-once-"), "conversations.json"))
  await router.start()
  await until("the first read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
  await until("the cloud answering again reads it", () => reads === 2)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(reads, 2, "the signs had their reads back once; the answer under that read is spent with it")
  await router.dispose()
})

test("a list read whole forgets the cloud failing other calls before it, so a later failure of its own gives nothing back", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.sessionListings = async () => {
    reads += 1
    // The first read is whole, though another call went unanswered while it was out; the rest fail the list's own way.
    if (reads === 1) {
      requested?.({ route: "rules.read", outcome: "unreachable", ms: 15_000 })
      return { sessions: [], seq: 1 }
    }
    throw new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice | "linked") => void) | undefined
  let answered: (() => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const { router } = conversations(machine.account, join(testScratch("mako-list-down-forgotten-"), "conversations.json"))
  await router.start()
  await until("the whole read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  tell?.("linked")
  await until("the new link's read failed", () => reads === 2)
  await new Promise((resolve) => setTimeout(resolve, 20))
  answered?.()
  await until("the pong's read failed", () => reads === 3)
  await new Promise((resolve) => setTimeout(resolve, 20))
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
  await until("the answer's read failed", () => reads === 4)
  await new Promise((resolve) => setTimeout(resolve, 20))
  answered?.()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(reads, 4, "the call that failed before the whole read is no outage the list failed in: the pong stays spent")
  await router.dispose()
})

test("signed out, a failing list's run ends: signed in again, it starts afresh with every sign", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    throw new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice | "linked") => void) | undefined
  let answered: (() => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = () => () => {}
  const heard: ListRead[] = []
  const readings = new SyncRecorder()
  readings.listFollowed((event) => { if ("read" in event) heard.push(event.read) })
  const { router } = conversations(machine.account, join(testScratch("mako-list-signed-out-run-"), "conversations.json"), undefined, undefined, readings)
  await router.start()
  await until("the first read failed", () => heard.length === 1)
  answered?.()
  await until("the pong's read failed", () => heard.length === 2)
  const id = machine.account.id
  machine.account.id = async () => undefined
  tell?.("linked")
  await until("signed out", () => heard.length === 3)
  machine.account.id = id
  tell?.("linked")
  await until("signed in again, its read failed", () => heard.length === 4)
  answered?.()
  await until("the pong's read, its own again", () => heard.length === 5 && reads === 4)
  assert.deepEqual(heard.map((read) => "failed" in read ? [read.failed, read.reads] : "signedOut" in read ? ["signed out"] : ["ok"]), [
    ["unreachable", 1], ["unreachable", 2], ["signed out"], ["unreachable", 1], ["unreachable", 2],
  ], "the run signed out in isn't the one signed back into")
  await router.dispose()
})

for (const own of ["devices.list", "devices.token"] as const)
test(`the list read's own ${own} call failing with it is no outage of the cloud's, so other calls answering give nothing back`, async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.sessionListings = async () => {
    reads += 1
    await new Promise((resolve) => setTimeout(resolve, 2))
    // A call of the read's own beside the list goes unanswered with it, as one fault takes both.
    requested?.({ route: own, outcome: "unreachable", ms: 15_000 })
    throw new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let answered: (() => void) | undefined
  machine.account.onThreadListings = () => () => {}
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const { router } = conversations(machine.account, join(testScratch("mako-list-own-down-"), "conversations.json"))
  await router.start()
  await until("the first read", () => reads === 1)
  for (let round = 0; round < 10; round++) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    answered?.()
  }
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(reads, 3, "the first read, then the answer's and the pong's once each: never on each answer")
  await router.dispose()
})

test("the list read's own devices call answering doesn't end an outage another call is still in", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.sessionListings = async () => {
    reads += 1
    // The first read fails while another call goes unanswered; the pong's read hears its own devices call answer, then
    // that other call, begun after it, answer: the cloud is back, and the signs have their reads again.
    if (reads === 1) requested?.({ route: "rules.read", outcome: "unreachable", ms: 15_000 })
    if (reads === 2) {
      requested?.({ route: "devices.list", outcome: "ok", status: 200, ms: 0 })
      await new Promise((resolve) => setTimeout(resolve, 5))
      requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
    throw new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let answered: (() => void) | undefined
  machine.account.onThreadListings = () => () => {}
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const { router } = conversations(machine.account, join(testScratch("mako-list-own-ok-"), "conversations.json"))
  await router.start()
  await until("the first read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  answered?.()
  await until("the pong's read, and the answer's held under it", () => reads === 3)
  await new Promise((resolve) => setTimeout(resolve, 30))
  answered?.()
  await until("the pong given back by the cloud answering again", () => reads === 4)
  await router.dispose()
})

for (const [name, retryMs] of [["now", 0], ["in a day", 86_400_000]] as const)
  test(`a busy cloud that keeps saying to ask again ${name} has its time read once, never back to back`, async () => {
    const machine = await cloudMachine()
    const myDevice = await machine.account.deviceId()
    let reads = 0
    machine.account.sessionListings = async () => {
      reads += 1
      throw new CloudAccountError("The Mako cloud is busy just now.", "busy", retryMs)
    }
    machine.account.devices = async () => ({ devices: [], current: myDevice! })
    machine.account.onThreadListings = () => () => {}
    machine.account.onAccountAnswered = () => () => {}
    machine.account.onCloudRequest = () => () => {}
    const readings = new SyncRecorder()
    const areas = new SyncAreas()
    const stopKeeping = areas.follow()
    followThreadList(readings)
    try {
      const { router } = conversations(machine.account, join(testScratch("mako-list-retry-storm-"), "conversations.json"), undefined, undefined, readings)
      await router.start()
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.equal(reads, retryMs === 0 ? 2 : 1, "its time is one sign: the read it gave failing busy again doesn't wait on the next")
      // Its time spent, the words promise no read at a time the cloud said: none is coming.
      const said = areas.readings().areas.find((each) => each.area === "thread-list")?.failing?.said ?? ""
      // A day is past the longest wait the list holds to: no time is said either.
      assert.equal(said, "The Mako cloud is busy, so your other devices' Threads aren't listed yet. Mako reads the list again once it answers.")
      await router.dispose()
    } finally {
      stopKeeping()
    }
  })

for (const [wait, waitMs] of [["of five minutes", 300_000], ["of ten minutes to the millisecond", 600_000], ["a millisecond past ten minutes", 600_001], ["of an hour", 3_600_000]] as const)
test(`a busy cloud's wait ${wait}, asked for once every other sign is spent, is read then within ten minutes, and past them is no wait`, async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    // The last sign's read says when to ask again.
    throw new CloudAccountError("The Mako cloud is busy just now.", "busy", reads === 4 ? waitMs : undefined)
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice) => void) | undefined
  let answered: (() => void) | undefined
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const readings = new SyncRecorder()
  const areas = new SyncAreas()
  const stopKeeping = areas.follow()
  followThreadList(readings)
  const area = () => areas.readings().areas.find((each) => each.area === "thread-list")
  const failed = (count: number) => area()?.failing?.count === count
  try {
    const { router } = conversations(machine.account, join(testScratch("mako-list-long-wait-"), "conversations.json"), undefined, undefined, readings)
    await router.start()
    await until("the first read failed", () => failed(1))
    answered?.()
    await until("the pong's read failed", () => failed(2))
    requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
    await until("the answer's read failed", () => failed(3))
    tell?.({ seq: 2, event: { type: "device-quiet", deviceId: "3b7d9f1a-2c4e-4a6b-8d0f-1e3a5c7e9b2d", since: "2026-12-24T09:00:00.000Z" } })
    await until("the word's read failed, saying when to ask again", () => failed(4))
    if (waitMs <= 600_000) {
      assert.deepEqual({ fix: area()?.failing?.fix, said: area()?.failing?.said }, {
        fix: undefined, said: "The Mako cloud is busy, so your other devices' Threads aren't listed yet. It asked to be asked again later, and Mako reads the list then.",
      }, "it reads itself soon: nothing to press, which would ask a busy cloud inside the wait it asked for")
    } else {
      assert.deepEqual({ fix: area()?.failing?.fix, said: area()?.failing?.said }, {
        fix: "read-again", said: "The Mako cloud is still too busy to list your other devices' Threads, though it answers other calls.",
      }, "a wait no one sits through is none: the row offers the read now, and promises no read at that time")
    }
    await router.dispose()
  } finally {
    stopKeeping()
  }
})

test("a read asked for now that fails busy again with no time keeps the read the cloud's time promised, and its row says so", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    // The first read asks for 300 ms; the person's read inside them is busy again and says no time.
    throw new CloudAccountError("The Mako cloud is busy just now.", "busy", reads === 1 ? 300 : undefined)
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  machine.account.onThreadListings = () => () => {}
  machine.account.onAccountAnswered = () => () => {}
  machine.account.onCloudRequest = () => () => {}
  const readings = new SyncRecorder()
  const areas = new SyncAreas()
  const stopKeeping = areas.follow()
  followThreadList(readings)
  try {
    const { router } = conversations(machine.account, join(testScratch("mako-list-promise-kept-"), "conversations.json"), undefined, undefined, readings)
    await router.start()
    await until("the first read failed", () => reads === 1)
    await router.relist()
    assert.equal(reads, 2, "the person's read")
    const row = areas.readings().areas.find((each) => each.area === "thread-list")?.failing
    assert.deepEqual({ fix: row?.fix, said: row?.said }, {
      fix: undefined, said: "The Mako cloud is busy, so your other devices' Threads aren't listed yet. It asked to be asked again later, and Mako reads the list then.",
    }, "the row still promises the cloud's time, and offers nothing beside it")
    await until("the read at the cloud's time, still promised", () => reads === 3)
    await router.dispose()
  } finally {
    stopKeeping()
  }
})

test("a held cloud time whose read names a new time leaves no timer behind to read a later run", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    // The pong's read is out as the first read's 50 ms come, and names 250 ms of its own.
    if (reads === 2) await new Promise((resolve) => setTimeout(resolve, 80))
    if (reads === 4) throw new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable")
    throw new CloudAccountError("The Mako cloud is busy just now.", "busy", reads === 1 ? 50 : reads === 2 ? 250 : undefined)
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let answered: (() => void) | undefined
  machine.account.onThreadListings = () => () => {}
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = () => () => {}
  const { router } = conversations(machine.account, join(testScratch("mako-list-time-moved-"), "conversations.json"))
  await router.start()
  await until("the first read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  answered?.()
  await until("the pong's read", () => reads === 2)
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(reads, 2, "the newer time replaces the one that came while its read was out: no read straight after it")
  await until("the read at the newer time", () => reads === 3)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await router.relist() // no answer: another run
  await router.relist() // busy with no time: another run, with signs of its own
  assert.equal(reads, 5)
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(reads, 5, "no read at a time an older run's read named")
  await router.dispose()
})

for (const [name, plan] of [
  ["a newer, longer time from the person's read moves the promised read: none at the older time", [100, 400]],
  ["a new run takes back the older run's promised read", [300, "unreachable", "busy"]],
] as const)
  test(name, async () => {
    const machine = await cloudMachine()
    const myDevice = await machine.account.deviceId()
    let reads = 0
    machine.account.sessionListings = async () => {
      reads += 1
      // Each read's answer: no answer, busy with no time, or busy saying when to ask again.
      const step = plan[reads - 1] ?? "busy"
      if (step === "unreachable") throw new CloudAccountError("The Mako cloud didn't answer within 15 seconds.", "unreachable")
      throw new CloudAccountError("The Mako cloud is busy just now.", "busy", step === "busy" ? undefined : step)
    }
    machine.account.devices = async () => ({ devices: [], current: myDevice! })
    machine.account.onThreadListings = () => () => {}
    machine.account.onAccountAnswered = () => () => {}
    machine.account.onCloudRequest = () => () => {}
    const { router } = conversations(machine.account, join(testScratch("mako-list-time-taken-"), "conversations.json"))
    await router.start()
    await until("the first read", () => reads === 1)
    for (let more = 1; more < plan.length; more++) await router.relist()
    assert.equal(reads, plan.length, "the person's reads")
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(reads, plan.length, "no read at the older time")
    if (plan[1] === 400) await until("the read at the newer time", () => reads === plan.length + 1)
    else {
      await new Promise((resolve) => setTimeout(resolve, 250))
      assert.equal(reads, plan.length, "no read for an older run's time")
    }
    await router.dispose()
  })

test("a cloud time that comes while a read is out, which fails busy with no time, is still read, at once", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    // The person's read is out as the 50 ms come, and is busy again with no time.
    if (reads === 2) await new Promise((resolve) => setTimeout(resolve, 80))
    throw new CloudAccountError("The Mako cloud is busy just now.", "busy", reads === 1 ? 50 : undefined)
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  machine.account.onThreadListings = () => () => {}
  machine.account.onAccountAnswered = () => () => {}
  machine.account.onCloudRequest = () => () => {}
  const { router } = conversations(machine.account, join(testScratch("mako-list-time-held-"), "conversations.json"))
  await router.start()
  await until("the first read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await router.relist()
  await until("the promised read, held while the person's was out, then read", () => reads === 3)
  await router.dispose()
})

test("another account's list starts afresh: the old account's spent signs and failures go with it", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    throw new Error("fetch failed")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice | "account-changed") => void) | undefined
  let answered: (() => void) | undefined
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const heard: ListRead[] = []
  const readings = new SyncRecorder()
  readings.listFollowed((event) => { if ("read" in event) heard.push(event.read) })
  const { router } = conversations(machine.account, join(testScratch("mako-list-switch-"), "conversations.json"), undefined, undefined, readings)
  await router.start()
  await until("the first read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 5))
  answered?.()
  await until("the pong's read", () => reads === 2)
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
  await until("the answer's read", () => reads === 3)
  tell?.({ seq: 2, event: { type: "device-quiet", deviceId: "3b7d9f1a-2c4e-4a6b-8d0f-1e3a5c7e9b2d", since: "2026-12-24T09:00:00.000Z" } })
  await until("the word's read", () => reads === 4)
  machine.account.id = async () => "another"
  tell?.("account-changed")
  await until("the new account's read", () => reads === 5)
  const first = heard.at(-1)
  assert.ok(first && "failed" in first && first.reads === 1, "the new account's failures are counted from one")
  await new Promise((resolve) => setTimeout(resolve, 5))
  answered?.()
  await until("the new account's pong read", () => reads === 6)
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 0 })
  await until("the new account's answer read", () => reads === 7)
  await router.dispose()
})

test("signed out, a list that was failing waits on a sign-in instead", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    throw new Error("fetch failed")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice | "account-changed") => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const readings = new SyncRecorder()
  const areas = new SyncAreas()
  const stopKeeping = areas.follow()
  followThreadList(readings)
  const area = () => areas.readings().areas.find((each) => each.area === "thread-list")
  try {
    const { router } = conversations(machine.account, join(testScratch("mako-list-signed-out-failing-"), "conversations.json"), undefined, undefined, readings)
    await router.start()
    await until("the failing read", () => area()?.state === "failing")
    machine.account.id = async () => undefined
    tell?.("account-changed")
    await until("signed out", () => area()?.state === "held")
    assert.equal(area()?.held?.reason, "a sign-in", "it waits on a sign-in, not on the cloud")
    await router.dispose()
  } finally {
    stopKeeping()
  }
})

test("a call already under way as the list read failed isn't the cloud answering again", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    throw new CloudAccountError("The Mako cloud couldn't do that just now.", "failed")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let requested: ((call: CloudCall) => void) | undefined
  machine.account.onThreadListings = () => () => {}
  machine.account.onCloudRequest = (listener) => ((requested = listener), () => {})
  const { router } = conversations(machine.account, join(testScratch("mako-list-beside-"), "conversations.json"))
  await router.start()
  await until("the first list read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  // Another call went out before the list's read failed and answered after: it says nothing new.
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 5_000 })
  // The list read's own routes are never its cure, whenever they began.
  requested?.({ route: "sessions.list", outcome: "ok", status: 200, ms: 0 })
  requested?.({ route: "devices.list", outcome: "ok", status: 200, ms: 0 })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(reads, 1, "not read again on a call begun before it failed, nor on the read's own routes")
  requested?.({ route: "rules.read", outcome: "ok", status: 200, ms: 1 })
  await until("read again on a call begun after", () => reads === 2)
  await router.dispose()
})

test("a sign heard while a read is under way is tried once that read fails", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  let release: (() => void) | undefined
  machine.account.sessionListings = async () => {
    reads += 1
    // The pong's read hangs until the test lets it fail.
    if (reads === 2) await new Promise<void>((resolve) => { release = resolve })
    throw new Error("fetch failed")
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice) => void) | undefined
  let answered: (() => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  machine.account.onCloudRequest = () => () => {}
  const { router } = conversations(machine.account, join(testScratch("mako-list-held-"), "conversations.json"))
  await router.start()
  await until("the first list read", () => reads === 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  answered?.()
  await until("the pong's read under way", () => release !== undefined)
  // The account relays a change once, while that read is out: it began before the word, so the word is tried after it.
  tell?.({ seq: 2, event: { type: "device-quiet", deviceId: "3b7d9f1a-2c4e-4a6b-8d0f-1e3a5c7e9b2d", since: "2026-12-24T09:00:00.000Z" } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(reads, 2, "joined to nothing: no read begins while one is out")
  release?.()
  await until("the word's own read", () => reads === 3)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(reads, 3, "once")
  await router.dispose()
})

test("a sign-out under a list read is no failure of the list's", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  let reads = 0
  machine.account.sessionListings = async () => {
    reads += 1
    throw new SignedOut()
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  machine.account.onThreadListings = () => () => {}
  const readings = new SyncRecorder()
  const areas = new SyncAreas()
  const stopKeeping = areas.follow()
  followThreadList(readings)
  try {
    const { router } = conversations(machine.account, join(testScratch("mako-list-signed-out-"), "conversations.json"), undefined, undefined, readings)
    await router.start()
    await until("the list read", () => reads === 1)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(areas.readings().areas.find((each) => each.area === "thread-list")?.state ?? "idle", "idle", "nothing failing to show")
    await router.dispose()
  } finally {
    stopKeeping()
  }
})

test("a list failing one way, then another, then the first again gets the first's cure again, and says how long it failed", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const answers: Array<Error | SessionListings> = [
    new Error("fetch failed"), // the first read
    new Error("fetch failed"), // the pong's
    new CloudAccountError("The Mako cloud couldn't do that just now.", "failed"), // a new link's
    new Error("fetch failed"), // the next new link's: no answer again
    { sessions: [], seq: 1 }, // the pong's again, a new run's
  ]
  let reads = 0
  machine.account.sessionListings = async () => {
    const answer = answers[Math.min(reads++, answers.length - 1)]
    if (answer instanceof Error) throw answer
    return answer
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice) => void) | undefined
  let answered: (() => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  machine.account.onAccountAnswered = (listener) => ((answered = listener), () => {})
  // Only the signs the test gives: the machine's own calls to the fake cloud aren't the cloud answering again.
  machine.account.onCloudRequest = () => () => {}
  const heard: ListRead[] = []
  const readings = new SyncRecorder()
  readings.listFollowed((event) => { if ("read" in event) heard.push(event.read) })
  // The clock the failure's length is read from, moved a minute at each read.
  let clock = Date.parse("2026-12-24T09:00:00.000Z")
  const now = mock.method(Date, "now", () => clock)
  try {
    const { router } = conversations(machine.account, join(testScratch("mako-list-runs-"), "conversations.json"), undefined, undefined, readings)
    await router.start()
    await until("the first read", () => heard.length === 1)
    clock += 60_000
    answered?.()
    await until("the pong's read", () => heard.length === 2)
    clock += 60_000
    tell?.("linked")
    await until("the new link's read", () => heard.length === 3)
    answered?.()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(heard.length, 3, "the link's heartbeat is no cure for the cloud's own failure")
    clock += 60_000
    tell?.("linked")
    await until("no answer again", () => heard.length === 4)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(heard.length, 4, "nothing reads it again but the pong")
    clock += 60_000
    answered?.()
    await until("the pong's read, in the new run of no answer", () => heard.length === 5)
    assert.deepEqual(heard.map((read) => "failed" in read ? [read.failed, read.reads, read.failingMs] : "ok" in read ? ["ok", read.failedReads, read.failingMs] : ["signed out"]), [
      ["unreachable", 1, 0], ["unreachable", 2, 60_000], ["failed", 3, 120_000], ["unreachable", 4, 180_000], ["ok", 4, 240_000],
    ], "each read says how long the list has failed, since its first failure whatever the kind")
    await router.dispose()
  } finally {
    now.mock.restore()
  }
})

test("a snapshot older than a gap's repair isn't the list read whole, so the area doesn't say it is", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const answers: SessionListings[] = [{ sessions: [], seq: 1 }, { sessions: [], seq: 3 }]
  let reads = 0
  machine.account.sessionListings = async () => answers[Math.min(reads++, answers.length - 1)]!
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice) => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const readings = new SyncRecorder()
  const areas = new SyncAreas()
  const stopKeeping = areas.follow()
  followThreadList(readings)
  const area = () => areas.readings().areas.find((each) => each.area === "thread-list")
  try {
    // A peer reading is what keeps views paused until the missing range comes.
    const folder = testScratch("mako-list-stale-")
    const { router } = conversations(machine.account, join(folder, "conversations.json"), undefined, undefined, readings, { peerFolder: folder })
    await router.start()
    await until("the list read", () => area()?.state === "ok")
    // The stream skipped to 5: the snapshot read for it says 3, older than the repair needs.
    tell?.({ gap: { after: 1, seq: 5, why: "skipped" } })
    await until("the gap's read", () => reads === 2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual({ state: area()?.state, last: area()?.last?.op }, { state: "pending", last: "follow list" }, "still waiting on the missing range")
    await router.dispose()
  } finally {
    stopKeeping()
  }
})

test("a list failing one way and then another says each", async () => {
  const machine = await cloudMachine()
  const myDevice = await machine.account.deviceId()
  const answers: Array<Error | SessionListings> = [new Error("fetch failed"), new Error("fetch failed"), new CloudAccountError("The Mako cloud refused that.", "failed"), { sessions: [], seq: 1 }]
  let reads = 0
  machine.account.sessionListings = async () => {
    const answer = answers[Math.min(reads++, answers.length - 1)]
    if (answer instanceof Error) throw answer
    return answer
  }
  machine.account.devices = async () => ({ devices: [], current: myDevice! })
  let tell: ((heard: AccountListNotice) => void) | undefined
  machine.account.onThreadListings = (listener) => ((tell = listener), () => {})
  const readings = new SyncRecorder()
  const areas = new SyncAreas()
  const stopKeeping = areas.follow()
  followThreadList(readings)
  const lines: HostLogLine[] = []
  const stopHearing = followHostLog((line) => { if (line.scope === "thread-list") lines.push(line) })
  try {
    const { router } = conversations(machine.account, join(testScratch("mako-list-kinds-"), "conversations.json"), undefined, undefined, readings)
    await router.start()
    for (const read of [2, 3, 4]) {
      await until(`read ${read - 1}`, () => reads === read - 1)
      tell?.("linked")
    }
    await until("the list read", () => reads === 4 && areas.readings().areas.some((each) => each.area === "thread-list" && each.state === "ok"))
    assert.deepEqual(lines.map((line) => [line.fields?.outcome, line.fields?.reason, line.fields?.reads ?? line.fields?.failedReads]),
      [["failed", "unreachable", 1], ["failed", "failed", 3], ["ok", undefined, 3]], "a line as it began failing, as how changed, and as it was read")
  } finally {
    stopHearing()
    stopKeeping()
  }
})

test("retirement waits for a complete owner listing on each link and rejects stale copies", async () => {
  const { account, gateway } = await cloudMachine()
  const current = randomUUID()
  const other = DeviceIdSchema.parse(randomUUID())
  const home = testScratch("tidy-authority-")
  const owner = new ThreadStore(join(home, "threads.sqlite"))
  const archives = new ThreadArchives(join(home, "archives.sqlite"))
  after(() => { owner.close(); archives.close() })
  const conversation = randomUUID()
  let activity = Date.now() - 100
  const { thread, session } = owner.registerJournal({ conversationId: conversation, harness: "codex", createdAt: activity, bindings: [] }, owner.person())
  const grant = owner.markThread({ thread, change: { status: "done" }, humanDone: true, actor: owner.person(), operationId: randomUUID() })
  const now = new Date(activity).toISOString()
  const row: ListedSession = {
    thread, session, conversation, harness: "codex", generation: 1, state: "idle",
    runsOn: { kind: "device", deviceId: other }, createdAt: now, activityAt: now, listedAt: now,
    workStatus: "done", doneRequest: grant.doneRequest, workStatusAt: grant.statusAt!,
  }
  const summary: LiveSummary = { threadId: thread, sessionId: session, createdAt: activity, revision: 1,
    session: { id: conversation, harness: "codex", status: "ready", connection: "connected", cwd: "/project", modes: [], configOptions: [], currentMode: null } }
  const live = {
    summaries: () => [summary], lastMoved: () => activity, requests: () => [], coldSettled: () => false,
    blocksArchive: () => false, activeRequest: () => null, setArchived: () => {}, stopRequest: async () => false,
  }
  const native = { list: () => [], editQueued: () => [] }
  const tidy = tidyDecisions({ threads: { store: owner, archives, catalog: { activity: () => ({}) } }, live, native,
    automationStore: { runByConversation: () => undefined }, emit: () => {} })
  const lifecycle = new ThreadLifecycle({ live, archives, native, threads: () => [], nativeToken: () => null, abortNative: () => {}, external: () => false })
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: value => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareThreadLifecycleMethods(methods, lifecycle, archives, () => {}, tidy.proof)
  const runtime = await serveHostThroughGateway(await gateway.connectRuntime(), {
    runtimeId: "d-" + other, build: "test", invoke: (channel, args, client) => methods.invoke(channel, args, client), watch: () => {},
  })
  after(() => runtime.close())
  const store = new ThreadStore(join(testScratch("tidy-owner-"), "threads.sqlite"))
  after(() => store.close())
  store.execution = () => ({ state: "elsewhere", generation: 1, owner: { kind: "device", device: other } })
  let say: ((message: AccountListNotice) => void) | undefined
  let heard = true
  let member = true
  let fail = false
  let seq = 0
  let sessions = [row]
  const { router } = conversations({
    ...account, deviceId: async () => current,
    currentDevice: () => ({ account: "account", device: current, origin: "https://example.com", revision: 1 }),
    accountHeard: () => heard,
    devices: async () => ({ current, devices: (member ? [current, other] : [current]).map(id => ({ id, name: "Desktop", kind: "desktop" })) }),
    sessionListings: async () => {
      if (fail) throw new Error("Unavailable")
      return { sessions, seq: ++seq }
    },
    onThreadListings: listener => { say = listener; return () => {} },
  }, join(scratch, current, "conversations.json"), undefined, undefined, undefined, { threads: () => store })
  const mark = async () => (await router.confirmRetirement(thread, row.doneRequest!, [session]))?.()
  await router.start()
  await router.relist()
  assert.equal((await mark())?.doneRequest, row.doneRequest)
  heard = false
  assert.equal(await mark(), undefined)
  heard = true
  sessions = []
  say!("linked")
  assert.equal(await mark(), undefined, "the old link cannot authorize work before the new snapshot")
  await router.relist()
  assert.equal(await mark(), undefined)
  sessions = [row, { ...row, session: randomUUID(), conversation: randomUUID(), state: "working" }]
  await router.relist()
  assert.equal(await mark(), undefined, "an additional unverified Session vetoes retirement")
  sessions = [row]
  member = false
  await router.relist()
  assert.equal(await mark(), undefined)
  member = true
  await router.relist()
  assert.equal((await mark())?.doneRequest, row.doneRequest)
  assert.equal(router.retirementMark(thread, undefined, [session]), undefined, "a cached listing alone is never consent")
  activity++
  assert.equal(await mark(), undefined, "the owner's activity changed")
  activity--
  say!({ seq: ++seq, event: { type: "device-quiet", deviceId: other, since: now } })
  assert.equal(await mark(), undefined)
  owner.markThread({ thread, actor: owner.person(), change: { status: null }, operationId: randomUUID() })
  const root = testScratch("done-replay-")
  let replayed = 0
  let inspections = 0
  let retirements = 0
  const done = new DoneRetirement({
    root,
    current: id => router.retirementMark(id, store.markEntry(id), [session]),
    confirm: (id, request) => router.confirmRetirement(id, request, [session]),
    inspect: async () => {
      inspections++
      return {
        path: root, allocatedBytes: 0,
        retire: async (check, renew) => {
          await renew?.()
          check()
          retirements++
        },
      }
    },
  })
  router.replayDone = () => {
    const marks = router.listedMarks(store.doneRequests())
    if (marks.some(mark => mark.doneRequest === row.doneRequest)) replayed++
    void done.heard(marks)
  }
  say!({ seq: ++seq, event: { type: "device-quiet", deviceId: other, since: null } })
  await router.relist()
  assert.equal(await mark(), undefined, "a full list still showing Done cannot override Undo while away")
  await done.heard([])
  assert.ok(replayed > 0, "presence returned before the owner's report")
  assert.equal(inspections, 0, "a retained Done cannot reach inspection after Undo")
  assert.equal(retirements, 0)
  const renewed = owner.markThread({ thread, actor: owner.person(), change: { status: "done" }, humanDone: true, operationId: randomUUID() })
  sessions = [{ ...row, doneRequest: renewed.doneRequest, workStatusAt: renewed.statusAt! }]
  await router.relist()
  await done.heard([])
  await done.close()
  router.replayDone = undefined
  assert.equal(retirements, 1, "the new owner-confirmed click reaches the checkout once")
  const local = { thread, status: "done" as const, by: "person" as const, statusAt: Date.now(), doneRequest: randomUUID(), unreadAt: null }
  const localMark = () => router.retirementMark(thread, local, [session])
  const here = { kind: "device" as const, deviceId: current }
  let generation = 1
  store.execution = () => ({ state: "here", generation, owner: { kind: "device", device: DeviceIdSchema.parse(current) } })
  sessions = [{ ...row, runsOn: here, generation: 3 }]
  await router.relist()
  assert.equal(localMark(), undefined, "an older local generation cannot retire")
  sessions = [{ ...row, runsOn: here }, { ...row, runsOn: here, session: randomUUID(), conversation: randomUUID(), state: "working" }]
  await router.relist()
  assert.equal(localMark(), undefined, "a working Session outside the local store still counts")
  sessions = [{ ...row, runsOn: here }]
  await router.relist()
  assert.equal(localMark()?.doneRequest, local.doneRequest, "the current local owner can act on a new click")
  sessions = []
  generation = 2
  await router.relist()
  assert.equal(localMark(), undefined, "a missing transferred owner cannot act")
  generation = 1
  assert.equal(localMark()?.doneRequest, local.doneRequest, "a genuine local-only Thread remains eligible")
  fail = true
  await router.relist()
  assert.equal(localMark(), undefined)
})
