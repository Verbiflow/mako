import assert from "node:assert/strict"
import sharp from "sharp"
import { createHash, randomUUID } from "node:crypto"
import { chmodSync, existsSync } from "node:fs"
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import { LINK_VERSION, Payload, PROTOCOL_VERSION, problem, type Subscription } from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import type { AccountListHeard } from "@mako/protocol/account-sessions"
import type { WaitingMessage } from "@mako/protocol/waiting"
import { LISTED_PER_OWNER, mayReplace, sameListed, SessionsReportSchema, type ListedSession } from "@mako/protocol/thread-listing"
import { finsAsChildren } from "@mako/host/contracts/children"
import { listedSummary } from "@mako/host/contracts/listed-conversations"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { UnlistedProjectSigner } from "@mako/host/base/project-clone"
import { followHostLog, type HostLogFields } from "@mako/host/base/host-log"
import { withHostClient } from "@mako/host/base/host-client"
import { compactLiveBatch, isCompactBatch, type LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { LiveHistoryReadSchema, readHistoryParts, type LiveHistoryPage } from "@mako/host/contracts/live-history"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import { CopyHistory } from "@mako/host/contracts/copy-history"
import { decodeRuntimeEvent, decodeRuntimeValue, encodeRuntimeEvent, encodeRuntimeValue, runtimeEventLine, type RuntimeEvent } from "@mako/host/contracts/runtime-value"
import { Git } from "@mako/git"
import { readSignedFile } from "@mako/host/workspaces/file-readers"
import { MediaRenditions } from "@mako/host/workspaces/media-renditions"
import { AgentHost } from "@mako/host/workspaces/agent-host"
import { childBackend } from "@mako/host/workspaces/watch-backend"
import { ArtifactPreviews, ConversationFiles, OwnedFiles } from "@mako/host/workspaces/index"
import { ConversationMedia, NOT_THIS_CONVERSATIONS, TurnMedia } from "@mako/host/media/index"
import { mergedBase } from "@mako/host/conversations/stream-merging"
import { turnMedia } from "@mako/sessions/turn-media"
import { LiveAssets } from "@mako/host/conversations/live-assets"
import { imageReference, retainedPreview, toolImageMime } from "@mako/host/conversations/tool-images"
import { assetDigest } from "@mako/host/contracts/retained-image"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { PeerArtifacts } from "@mako/host/conversations/peer-artifacts"
import { verifyFilePreview } from "@mako/host/workspaces/file-previews"
import { localGit } from "./lib/synced-project.js"
import { placeLink, deviceCallArgs } from "@mako/host/conversations/place-link"
import { desktopProjectSource, ProjectSync, publishedProject } from "@mako/host/conversations/project-sync"
import { PlacedCheckouts } from "@mako/host/conversations/placed-checkouts"
import { CloudConversations } from "@mako/host/conversations/cloud-conversations"
import { DesktopPeerReading } from "@mako/host/conversations/desktop-peer-reading"
import { peerLocation, readPeerChunk, type PeerHistoryAccess } from "@mako/host/conversations/peer-history-access"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { AdmissionRefusedError, OwnerUnavailableError, PEER_FILES_DENIED, PEER_REFUSALS, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { QueuedPromptEditSchema } from "@mako/host/contracts/live-queue"
import { threadArchiveKey } from "@mako/host/contracts/thread-lifecycle"
import { finLocation } from "@mako/host/conversations/fin-location"
import { ACTIVITY_REPORT_MS, ownedSessions, SessionPublisher, SessionReporter, withThreadNames, type SessionLink } from "@mako/host/conversations/session-report"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { ThreadStore } from "@mako/host/threads/store"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { noCapabilities } from "./fixtures/driver-capabilities"
import { SYNC_WINDOW_MS } from "@mako/host/conversations/sync-window"
import { SessionIdSchema, ThreadIdSchema, type SessionId } from "@mako/host/contracts/thread-identity"
import { ColdJournal, LiveJournal } from "@mako/host/conversations/live-journal"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import type { AccountListNotice, CloudAccount } from "@mako/host/usage/cloud-account-methods"
import { NO_TRANSCRIPT_COPY, withheldFile } from "@mako/host/contracts/git-workspace-search"
import { viewer, viewerStore } from "../src/state/viewer"
import { personNow } from "../src/state/screen-origin"
import { readTranscriptFile, readTranscriptMedia, forgetTranscriptFiles, imageReadPoint, whenImageAvailable } from "../src/state/transcript-media"
import { readAgain, readAgainCount, readBeganAt, transcriptOwner } from "../src/state/transcript-owner"
import { acpStore } from "../src/state/acp-state"
import { continueNoticeChoice } from "../src/state/cloud-continues"
import { overviewChildren } from "../src/state/apex-overview"
import { apexViewStore, openFinInApex } from "../src/state/apex-fins"
import { apexOnScreen, overviewSource } from "../src/state/agents-offered"
import { applyLiveBatch, applyLiveSnapshot, hydrateLive, hydrateLiveSummaries, refreshOnOpen, listLive, unlistLive, unloadLive } from "../src/state/live-recovery"
import { registeredHarnessIds } from "./registered-harnesses"

const unexpected = async () => assert.fail("unexpected write, hosted copy or machine route")

async function pair(t: TestContext, count = 1, options: {
  correlation?(id: string): void
  /** Missing owner publication before or after a passive reader learned the refusal. */
  unpublished?: "cold" | "known"
  live?: LiveConversations
  snapshot?: true | "base" | "project"
  projectPublisher?: () => SessionPublisher | undefined
  checkout?: string
  members?: string[]
  harness?: string
  olderRoster?: boolean
  largeTree?: boolean
  largeRequests?: boolean
  smallTree?: boolean
  giantEntry?: boolean
  includeChildren?: boolean
  publishOutputs?: (media: TurnMedia, row: ListedSession, root: string, blocks: LiveSnapshot["blocks"], snapshot: LiveSnapshot) => Promise<void>
  mixed?: boolean; old?: boolean; busy?: boolean | "waiting"; oldChildren?: boolean; native?: boolean; long?: boolean; queue?: boolean
} = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "desktop-reading-"))
  const mac = randomUUID()
  const windows = randomUUID()
  const now = Date.now()
  const at = new Date(now - 1000).toISOString()
  const gateway = createFakeGateway({ lingerMs: 0 })
  const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId: windows })
  const last = Date.parse(at)
  const created = last - 2 * SYNC_WINDOW_MS
  const children = (length: number, old = false) => finsAsChildren(Array.from({ length }, (_, i) => ({
    thread: randomUUID(), name: "Reader " + i, harness: "claude", startedAt: old ? new Date(created).toISOString() : at,
    state: old && i === 0 ? { kind: "working" as const }
      : old && i === 1 ? { kind: "blocked" as const, on: "person" as const, question: "Keep going?" }
      : { kind: "idle" as const },
  }))).map((agent, i) => ({
    ...agent, child: { ...agent.child!, conversation: randomUUID(), session: randomUUID(), nativeId: "native-" + i },
  }))
  const agents = children(count, options.oldChildren)
  const nested = children(options.largeTree ? 45 : options.smallTree ? 1 : 0)
  const third = children(nested.length ? 2 : 0)
  if (nested.length) for (const { child } of [...agents, ...nested, ...third]) child.nativeId = randomUUID()
  const parent = randomUUID()
  const older = randomUUID()
  const thread = ThreadIdSchema.parse(randomUUID())
  const sessions = new Map<string, SessionId>([parent, older].map(id => [id, SessionIdSchema.parse(randomUUID())]))
  const owned = (clock: number, working: boolean | "waiting" = false, activity = last, revision = 1) => ownedSessions({
    summaries: () => [parent, older].map(id => ({
      session: { id, ...options.native && id === parent && { nativeId: "listed-parent" }, status: id === parent && working ? "running" : "ready", harness: options.harness ?? "codex", cwd: "",
        connection: "connected", modes: [], currentMode: null, configOptions: [] },
      createdAt: created, revision: id === parent ? revision : 1,
    })),
    roster: id => id === parent ? agents : undefined,
    work: () => working === "waiting" ? [{
      id: parent, token: "ask", title: "Review", provider: "codex", cwd: "", status: "waiting", stoppable: true,
    }] : [],
    native: () => [], activity: () => undefined, waitingOn: () => undefined, hidden: () => new Set(),
    placement: id => ({ thread, session: sessions.get(id)! }), titles: () => new Map(), executions: () => new Map(),
    lastMoved: id => id === parent && !options.old ? activity : created, sessionOrder: p => p.session === sessions.get(parent) ? 1 : 0, now: () => clock,
  })
  const publish = (clock: number, working?: boolean | "waiting") => withThreadNames(owned(clock, working), harness => harness).map((report): ListedSession => ({
    ...report, listedAt: at, runsOn: { kind: "device", deviceId: mac },
  }))
  const rows = publish(now, options.busy)
  if (options.olderRoster) {
    const waiting = agents.at(-2)!
    waiting.child.state = { kind: "blocked", question: "Private decision", on: "approval" }
    waiting.title = "Private report"
    waiting.child.path = "/private/journal"
    delete agents.at(-1)!.child.state
  }
  const row = rows.find(item => item.conversation === parent)!
  const sibling = rows.find(item => item.conversation === older)!
  assert.ok(row && sibling)
  if (options.checkout) {
    row.project = { folder: "/home/example/store" }
    row.folder = options.checkout
  }
  const snapshot = options.snapshot && await (await import("./lib/paired-worktree.js")).pairedWorktree(root, row, mac, windows, options.snapshot === "base")
  const catalog = new Map([["listed-parent", false]])
  const state = {
    requestBytes: 0, offeredBytes: 0, proofs: 0, catalog, seq: 1, rows, waiting: new Array<WaitingMessage>(), quiet: false,
    account: "a", unreachable: false, enrolled: true, allowed: true, devicesUnavailable: false, text: "first",
    published: !options.unpublished, beforeReply: async () => {},
    /** Whether an operation's reply is lost on this desktop's link, after its owner answered it. */
    replyLost: (_operation: { op: string }) => false,
    before: async (_id: string) => {}, beforeList: async () => {}, bytes: 0, failures: 0, epoch: "owner", revision: 1, mixed: options.mixed, cold: false, coldReads: 0,
  }
  const hidden = new Set<string>()
  const calls: string[] = []
  const ids: string[] = []
  const events: RuntimeEvent[] = []
  /** Told of each event as a router emits it (`until`). */
  const heard = new Set<() => void>()
  const operations: { op: string; passive: boolean }[] = []
  const eventsFor = new Map<string, (notice: AccountListNotice) => void>()
  const queued: LiveSnapshot["requests"] = []
  const page = (listed: ListedSession): LiveSnapshot => ({
    ...listedSummary(listed, "Studio", undefined), accountListed: undefined, elsewhere: undefined, fins: undefined,
    epoch: state.epoch, revision: state.revision, requests: options.largeTree && listed.conversation !== parent ? [] : queued, permissions: [], base: null,
    blocks: listed.conversation === parent && options.giantEntry
      ? [{ type: "text", text: "界".repeat(710_000), id: "giant" }]
      : listed.conversation === parent && (options.long || options.largeTree)
        ? Array.from({ length: options.long ? 161 : 5 }, (_, index) => ({ type: "text", text: "part-" + index, id: "reply-" + index }))
        : [{ type: "text", text: state.text + listed.conversation, id: "answer" }],
  })
  if (options.largeTree) {
    state.cold = true
    for (const agent of agents) {
      agent.child.origin = "linked"
      agent.detail = "Check the history of this work. ".repeat(120)
    }
  }
  if (options.largeTree || options.largeRequests) {
    for (let i = 0; i < 220; i++) queued.push({ id: randomUUID(), status: "completed", attachments: [],
      text: "Previous request " + i + " " + "Review the earlier conversation and verify delivery. ".repeat(140) })
  }
  const reader = new LiveHistoryReader()
  const prompts: unknown[][] = []
  const watched = new Set<string>()
  /** The streams this desktop follows now, by name, for a test to end one as a dropped link would. */
  const follows = new Map<string, Subscription>()
  /** What this desktop's session is told of a direct route to a runtime, for a test to send as a route coming back. */
  let routeChanged: Parameters<CloudAccount["session"]>[0]
  const account = (local: string): CloudAccount => ({
    token: async () => undefined, gateway: () => new URL("https://example.com"), id: async () => state.enrolled ? state.account : undefined,
    accountId: () => state.enrolled ? state.account : undefined, sessionEnrollment: () => state.enrolled ? local : undefined,
    currentDevice: () => state.enrolled ? { account: state.account, device: local, origin: "https://example.com", revision: 1 } : undefined,
    deviceId: async () => state.enrolled ? local : undefined, cloudBlocked: async () => "no-cloud",
    session: (changed) => (routeChanged = changed, {
      call: async (operation, signal) => {
        assert.equal(local, windows)
        assert.deepEqual(operation.target, { kind: "runtime", runtimeId: "d-" + mac })
        state.requestBytes += Buffer.byteLength(operation.input.text)
        options.correlation?.(operation.correlationId)
        operations.push({ op: operation.op, passive: !!operation.passive })
        if ((state.unreachable || (operation.passive && options.unpublished === "cold" && !state.published)) && operation.op === "host.live-read")
          return { v: PROTOCOL_VERSION, id: operation.id, ok: false as const,
            problem: problem("unavailable", "Reconnecting", operation.correlationId, "not-applied", { status: 503 }) }
        const response = await client.call(operation, signal)
        if (state.replyLost(operation)) throw new Error("The link dropped before the reply came")
        if (!response.ok) state.failures++
        if (options.unpublished && !operation.passive && operation.op === "host.live-read") await state.beforeReply()
        state.bytes += Buffer.byteLength(JSON.stringify(response))
        return response
      }, subscribe: (request) => {
        const subscription = client.subscribe(request)
        follows.set(request.stream, subscription)
        return subscription
      },
      watch: (request) => client.watch(request), ssh: (request) => client.ssh(request), close() {}, wake() {}, probe() {},
    }),
    devices: async () => {
      if (state.devicesUnavailable) throw new Error("Membership unknown")
      return { devices: state.allowed ? [{ id: mac, name: "Studio", kind: "desktop" }, { id: windows, name: "Viewer", kind: "desktop" }] : [], current: local }
    },
    ...options.queue && {
      waitMessage: async (session, id, input) => {
        assert.equal(local, windows)
        state.waiting = [...state.waiting, { ...input, id, session, from: windows, at }]
        return state.waiting
      },
      editWaiting: async (session, id, expected, text) => {
        assert.ok(state.waiting.some(item => item.session === session && item.id === id && item.text === expected))
        state.waiting = state.waiting.map(item => item.id === id ? { ...item, id: randomUUID(), text } : item)
        return state.waiting
      },
      unwaitMessage: async (session, id) => {
        state.waiting = state.waiting.filter(item => item.session !== session || item.id !== id)
        return state.waiting
      },
    },
    sessionListings: async () => {
      const snapshot = { sessions: state.rows, waiting: state.waiting, seq: state.seq, quiet: state.quiet ? [{ deviceId: mac, since: at }] : [] }
      await state.beforeList()
      return snapshot
    },
    onThreadListings: (listen) => { eventsFor.set(local, listen); return () => { eventsFor.delete(local) } },
    createThread: unexpected, askBases: unexpected, sendCheckpoint: unexpected, handOverMove: unexpected,
    refuseMove: unexpected, moveAnswer: unexpected, threadRecords: unexpected, deviceRecords: unexpected, deviceOriginals: unexpected,
    readCheckpoint: unexpected, beginReturn: unexpected, releaseReturn: unexpected, cancelReturn: unexpected, giveBackReturn: unexpected,
    finishReturn: unexpected, archiveReturn: unexpected, returnState: unexpected, wake() {}, stop() {},
  })
  const launch = async (local: string) => {
    const cloud = account(local)
    const router = new CloudConversations({ heardAwake: () => {},
      // Project setup works without a Files grant. Keep the separate snapshot worker off its mocked clock.
      ...snapshot && options.snapshot !== "project" && snapshot.options,
      account: () => cloud, file: join(root, local, "conversations.json"), emit: (event) => {
        events.push(event)
        for (const listener of heard) listener()
      },
      keepsNative: (_harness, id) => catalog.get(id), nativeChangedMs: 0,
      peerHistory: () => local === mac && state.enrolled ? {
        enrollment: mac, hidden, summary: id => id === parent ? page(row) : undefined,
        store: { journalPlacement: id => id === parent ? { thread, session: sessions.get(parent)! } : undefined, execution: () => undefined },
        published: { conversations: new Set(state.published ? [parent] : []), threads: new Set([thread]),
          sessions: new Set([row.session]), natives: new Map(), review: false },
      } : undefined,
      repositoryOf: unexpected, peerFolder: join(root, local), copies: { page: unexpected },
    })
    if (snapshot && options.snapshot === "base") router.registerWorktreeProjects(snapshot.git, local === mac ? snapshot.ownerLinks : snapshot.links)
    await router.start()
    return router
  }
  const home = await launch(mac)
  let readOutput: (id: string, path: string, purpose?: "preview") => ReturnType<ConversationFiles["read"]> = unexpected
  const outputs = new DisposableStack()
  let outputArtifacts: PeerArtifacts | undefined
  const output = async (beforeSnapshot?: () => Promise<void>) => {
    const cwd = join(root, "project")
    const data = (thread: string) => join(root, ".mako", "thread-data", "owned", thread, "data")
    const scratch = (thread: string) => join(root, ".mako", "thread-data", thread, "scratch")
    await mkdir(cwd)
    let at = Date.now()
    const media = new TurnMedia(join(root, "media"), () => at++)
    outputs.defer(() => media.close())
    const files = new ConversationFiles(new Git(), new ArtifactPreviews(() => []))
    outputs.defer(() => files.close())
    const snapshot = page(row)
    snapshot.nativeAgents = { agents: [...agents], limited: false }
    const child = agents[0]!.child
    const summary = page({ ...row, thread: child.thread, session: child.session, conversation: child.conversation, harness: "claude" })
    summary.session.nativeId = child.nativeId
    const checked: string[] = []
    const access = (): PeerHistoryAccess | undefined => state.enrolled ? {
      enrollment: mac, hidden, summary: target => target === parent ? snapshot : summary,
      store: {
        journalPlacement: target => target === parent ? { thread, session: sessions.get(parent)! }
          : { thread: ThreadIdSchema.parse(child.thread), session: SessionIdSchema.parse(child.session) },
        execution: () => undefined,
      },
      published: {
        conversations: new Set([parent, child.conversation]), threads: new Set([thread, child.thread]),
        sessions: new Set([row.session, child.session]), natives: new Map([["claude\n" + child.nativeId, child.session]]), review: false,
      },
    } : undefined
    const artifacts = new PeerArtifacts({
      access, fin: (id, thread) => peerLocation(access, id, finLocation(row, agents, thread)),
      toolImage: (id, path) => id === parent ? toolImageMime(join(root, "conversations"), id, path, reader.imageRow(id, path),
        state.cold ? undefined : snapshot.blocks) : undefined,
      shown: (id, path) => { checked.push(path); return media.shownFile(id, path) },
      data, scratch, parent: child => agents.some(agent => agent.child.thread === child) ? ThreadIdSchema.parse(row.thread) : undefined,
      hide: value => value.replaceAll("private marker", "masked"), snapshot: async id => { await beforeSnapshot?.(); return id === parent ? snapshot : undefined },
    })
    const read = async (id: string, path: string, purpose?: "preview") =>
      files.read(cwd, path, undefined, purpose, "transcript", undefined, artifacts.lookup(id, path, purpose))
    outputArtifacts = artifacts
    readOutput = read
    return { snapshot, media, data, scratch, read, root, artifacts, checked }
  }
  const publishing = options.publishOutputs && await output()
  const published = new Map<string, LiveSnapshot>()
  const parents = new Map<string, { parent: string; parentSession: string }>()
  const rosters = new Map<string, typeof agents>()
  const tree = new Map<string, LiveSnapshot>()
  if (nested.length) {
    // Only the root and its sibling have independent listings. The owner knows each local edge.
    tree.set(parent, page(row))
    for (const [owner, roster] of [[row, agents], [agents.at(-1)!.child, nested], [nested.at(-1)!.child, third]] as const) {
      rosters.set(owner.thread, roster)
      for (const { child, provider } of roster) {
        parents.set(child.thread, { parent: owner.thread, parentSession: owner.session })
        const view = page({ ...row, thread: child.thread, session: child.session, conversation: child.conversation, harness: provider })
        view.session.nativeId = child.nativeId
        published.set(child.conversation, view)
        tree.set(child.conversation, view)
      }
    }
    for (const view of tree.values()) view.nativeAgents = { agents: rosters.get(view.threadId!) ?? [], limited: false }
  }
  const treePublication = {
    conversations: new Set(tree.keys()), sessions: new Set([...tree.values()].map(view => view.sessionId!)),
    threads: new Set([...tree.values()].map(view => view.threadId!)),
    natives: new Map([...tree.values()].filter(view => view.session.nativeId).map(view =>
      [view.session.harness + "\n" + view.session.nativeId, view.sessionId!])), review: false,
  }
  if (publishing && options.publishOutputs) {
    await options.publishOutputs(publishing.media, row, root, publishing.snapshot.blocks, publishing.snapshot)
    if (options.includeChildren) for (const { child } of agents) {
      const listed = { ...row, thread: child.thread, session: child.session, conversation: child.conversation, harness: "claude" }
      const view = page(listed)
      await options.publishOutputs(publishing.media, listed, root, view.blocks, view)
      published.set(child.conversation, view)
    }
  }
  // Closing the transport drops the viewer’s reply but an admitted snapshot can still
  // be reading Git on the owner. Join those calls before releasing their checkout.
  const workspaceReads = new Set<Promise<unknown>>()
  function trackWorkspace<T>(task: Promise<T>) {
    workspaceReads.add(task)
    return task.finally(() => workspaceReads.delete(task))
  }
  const serve = async () => serveHostThroughGateway(await gateway.connectRuntime(), {
    runtimeId: "d-" + mac, build: "test", watch: (ids) => { for (const id of ids) watched.add(id) },
    invoke: async (channel, args, caller = "web", history, correlationId) => withHostClient(caller, async () => {
      if (channel !== "mako:live-fin") assert.equal((await home.route(channel, args)).handled, false, "the owner reads its own journal")
      const id = String(args[0])
      calls.push(channel)
      ids.push(id)
      if (options.live && channel === "mako:live-start") {
        const [harness, cwd, start] = hostCallSchema(channel).parse(args)
        await options.live.start(harness, cwd, start)
        return encodeRuntimeValue(options.live.snapshot(start.conversationId))
      }
      if (options.live && channel === "mako:live-prompt") {
        const [conversation, request, text, attachments] = hostCallSchema(channel).parse(args)
        return encodeRuntimeValue(options.live.submit(conversation, request, text, attachments))
      }
      if (channel === "mako:live-fin") {
        const location = finLocation(row, agents, String(args[1]))
        const child = location?.agent.child
        if (!child?.session || !child.conversation) return encodeRuntimeValue(null)
        const summary = page({ ...row, thread: child.thread, session: child.session, conversation: child.conversation, harness: "claude" })
        summary.session.nativeId = child.nativeId
        const access = (): PeerHistoryAccess | undefined => state.enrolled ? {
          enrollment: mac, hidden, summary: target => target === id ? page(row) : summary,
          store: {
            journalPlacement: target => target === id ? { thread, session: sessions.get(parent)! }
              : { thread: ThreadIdSchema.parse(child.thread), session: SessionIdSchema.parse(child.session) },
            execution: () => undefined,
          },
          published: {
            conversations: new Set([id, summary.session.id]), threads: new Set([thread, child.thread]),
            sessions: new Set([row.session, summary.sessionId!]),
            natives: new Map([["claude\n" + child.nativeId, summary.sessionId!]]), review: false,
          },
        } : undefined
        return encodeRuntimeValue(peerLocation(access, id, location))
      }
      const listed = state.rows.find(item => item.conversation === id)
      const agent = agents.find((agent) => agent.child.conversation === id)
      const value = id === row.conversation ? { ...(publishing?.snapshot ?? page(row)), nativeAgents: { agents: [...agents], limited: false } }
        : listed ? page(listed)
        : published.has(id) ? published.get(id)
        : agent && { ...page({ ...row, thread: agent.child.thread, session: agent.child.session, conversation: id, harness: "claude" }), parent: { thread: row.thread, session: row.session } }
      if (channel === "mako:read-live-file") {
        const file = await readOutput(id, String(args[1]), args[2] === "preview" ? "preview" : undefined)
        await state.before(id)
        return encodeRuntimeValue(file)
      }
      if (channel === "mako:project-source" && snapshot) {
        const [request, mode] = hostCallSchema(channel).parse(args)
        return encodeRuntimeValue(await trackWorkspace(desktopProjectSource({
          git: snapshot.git,
          current: async target => publishedProject(target, state.account, mac, options.projectPublisher?.()?.listed()),
        }, snapshot.ownerLinks, snapshot.access, snapshot.store, request, mode)))
      }
      if (channel === "mako:peer-workspace") {
        const [request, proof] = hostCallSchema(channel).parse(args)
        if (snapshot) return encodeRuntimeValue(await trackWorkspace(snapshot.read(request, proof, outputArtifacts)))
        const listing = state.rows.find(item => item.session === request.source.session)
        assert.ok(listing)
        assert.equal(request.source.thread, listing.thread)
        assert.equal(request.cwd, listing.folder)
        await state.before(channel)
        const repositories = options.members?.map(root => ({ root }))
        return encodeRuntimeValue({ cwd: listing.folder, ahead: 0, behind: 0, files: [],
          ...repositories && { repositories, root: request.root ?? repositories[0]!.root } })
      }
      if (channel === "mako:live-edit-queued") {
        if (hidden.has(threadArchiveKey({ kind: "live", id }))) throw new AdmissionRefusedError(PEER_REFUSALS.sharing)
        const edit = QueuedPromptEditSchema.parse(args[1])
        const request = queued.find(item => item.id === edit.requestId)
        assert.ok(request && request.text === edit.expectedText && edit.change.kind === "edit")
        request.text = edit.change.text
        return encodeRuntimeValue(value)
      }
      if (channel === "mako:live-prompt") {
        prompts.push(args)
        return encodeRuntimeValue(undefined)
      }
      if (channel === "mako:thread-watched" || channel === "mako:live-close") return encodeRuntimeValue(undefined)
      if (channel === "mako:live-state") {
        await state.before(id)
        return encodeRuntimeValue(value?.session)
      }
      if (channel === "mako:live-read") {
        if (state.mixed) return encodeRuntimeValue({ old: true })
        const access = (): PeerHistoryAccess | undefined => value && state.enrolled ? tree.has(id) ? {
          enrollment: mac, hidden, summary: target => tree.get(target), published: treePublication,
          store: {
            edges: () => ({ of: child => parents.get(child), children: owner => (rosters.get(owner) ?? []).map(({ child }) => ({ child: child.thread, parentSession: parents.get(child.thread)!.parentSession })) }),
            journalPlacement: target => {
              const view = tree.get(target)
              return view && { thread: ThreadIdSchema.parse(view.threadId), session: SessionIdSchema.parse(view.sessionId) }
            },
            execution: () => undefined,
          },
        } : {
          enrollment: mac, hidden, summary: () => value,
          store: { journalPlacement: () => ({ thread: ThreadIdSchema.parse(value.threadId), session: SessionIdSchema.parse(value.sessionId) }),
            execution: () => undefined },
          published: { conversations: new Set(state.published ? [id] : []), sessions: new Set([value.sessionId!]),
            threads: new Set([value.threadId!, ...value.nativeAgents?.agents.flatMap(agent => agent.child ? [agent.child.thread] : []) ?? []]),
            natives: new Map(), review: false },
        } : undefined
        const cold = async () => {
          if (!state.cold || !value || id !== parent) return
          const folder = join(root, mac)
          let journal = ColdJournal.open(folder, id)
          if (!journal && !state.coldReads) {
            const writer = new LiveJournal(folder, id)
            try { writer.commit(value) } finally { writer.close() }
            journal = ColdJournal.open(folder, id)
          }
          state.coldReads++
          assert.ok(journal)
          return { journal, snapshot: { ...value, blocks: [] }, still: () => true }
        }
        const input = LiveHistoryReadSchema.parse(args[1])
        return encodeRuntimeValue(await readPeerChunk(access, id, input, async (publication, grant) => {
          const chunk = await reader.read(id, input, async () => value ?? null, cold,
            publishing && ((view, known) => publishing.artifacts.offer(id, view, known)), publication, grant)
          for (const file of chunk.outputs ?? []) {
            state.proofs++
            if (file.data) state.offeredBytes += Buffer.byteLength(file.data, "base64")
          }
          await state.before(id)
          return chunk
        }))
      }
      return unexpected()
    }, history, correlationId),
  })
  let owner = await serve()
  let router = await launch(windows)
  t.after(async () => {
    owner.close()
    reader.released(parent)
    await Promise.all([home.dispose(), router.dispose()])
    await Promise.allSettled(workspaceReads)
    outputs.dispose()
    snapshot?.close()
    await rm(root, { recursive: true, force: true })
  })
  await t.waitFor(() => assert.ok(router.has(row.conversation)))
  const bridge = createMakoBridge({
    async invoke<Result>(channel: string, ...args: unknown[]) {
      const result = await router.route(channel, args)
      assert.ok(result.handled, channel)
      // SAFETY: the same renderer bridge decodes each routed desktop call.
      return decodeRuntimeValue(result.value) as Result
    },
    onEvent: () => () => {}, pathForFile: () => null, resolveFileUrl: (url) => url,
  })
  const notice = (notice: AccountListNotice) => eventsFor.get(windows)!(notice)
  const change = (event: AccountListHeard["event"]) => notice({ seq: ++state.seq, event })
  const saved = () => {
    const db = new DatabaseSync(join(root, windows, "peer-reading.db"), { readOnly: true })
    try { return db.prepare("SELECT body FROM pages JOIN copies USING(id) WHERE retired=0").all().map(row => String(row.body)) }
    finally { db.close() }
  }
  const filled = (total = count + 2) => t.waitFor(() => assert.equal(saved().length, total), { timeout: 5000 + total * 350 })
  return { account, snapshot, home, reader, nested, third, parents, treePublication, published, prompts, queued, eventsFor, owned, page, output, root, windows, state, row, sibling, mac, agents, hidden, publish, calls, ids, saved, filled, watched, follows, operations, events, heard, bridge, now, notice, change, get router() { return router },
    route: (...args: Parameters<NonNullable<typeof routeChanged>>) => { assert.ok(routeChanged, "a session listens for routes"); routeChanged(...args) },
    batch: (epoch?: string, compact = false) => {
      const batch = { id: parent, epoch, revision: state.revision, updates: [] }
      const line = compact
        ? JSON.stringify({ type: "live-batch", batch: compactLiveBatch({ ...batch, sessionChanges: { status: "ready" } }, { blocks: [], requests: [] }) })
        : runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch })).slice(0, -1)
      owner.live(parent, Payload.encoded(line), { n: 1 })
    },
    listedFins: () => events.flatMap(event => event.type === "live-listed" ?
      decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).summaries : [])
      .filter(item => item.session.id === row.conversation).at(-1)?.fins?.length,
    routes: async () => (await Promise.all(["conversations.json", "fin-routes.json"].map((name) => readFile(join(root, windows, name), "utf8").catch(() => "")))).join("\n"),
    restart: async () => {
      await router.dispose()
      router = await launch(windows)
      await t.waitFor(() => assert.ok(router.has(row.conversation)))
    },
    offline: async (ready?: string, beforeLaunch?: () => void) => {
      owner.close()
      state.quiet = true
      await router.dispose()
      beforeLaunch?.()
      router = await launch(windows)
      await t.waitFor(() => assert.ok(router.has(ready ?? (catalog.has("listed-parent") ? row.conversation : sibling.conversation))))
    },
    /** The owner goes off, as a computer put to sleep: its host gone and the account saying so, with this desktop running on. */
    asleep: () => {
      owner.close()
      state.quiet = true
      change({ type: "device-quiet", deviceId: mac, since: new Date().toISOString(), why: "sleep" })
    },
    online: async (listed = true) => {
      owner = await serve()
      if (!listed) return
      state.quiet = false
      change({ type: "device-quiet", deviceId: mac, since: null })
    },
  }
}

test("a peer start keeps its active Session between a driver's first report and binding admission", async t => {
  const root = await mkdtemp(join(tmpdir(), "peer-start-"))
  const store = new ThreadStore(join(root, "threads.sqlite"), { oneConversation: true })
  const id = randomUUID()
  const sent: string[] = []
  let reportTurn: () => void = () => assert.fail("prompt before launch")
  const observe = Promise.withResolvers<() => void>()
  let modeApplied = false
  const admitted = Promise.withResolvers<void>()
  const driver: ProviderLiveDriver = {
    ...noCapabilities, provider: "codex", available: () => true,
    launchEnvironment: { kind: "unavailable", reason: "Fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION, nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    approvalEvidence: { kind: "submission-only", reason: "Fixture" },
    planning: { via: "setting", option: "plan", proposal: "Fixture", feedback: { kind: "next-message", reason: "Fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Fixture" },
    turnRecovery: { kind: "manual", reason: "Fixture" },
    async start(cwd, options) {
      const session = { id, harness: driver.provider, cwd, nativeId: id, status: "ready" as const, connection: "connected" as const,
        modes: [{ id: "ask", name: "Ask", access: "ask" as const }], currentMode: null, configOptions: [] }
      observe.resolve(() => options.emit({ type: "live-session", session }))
      reportTurn = () => {
        options.emit({ type: "live-session", session: { ...session, status: "running" } })
        options.emit({ type: "live-session", session: { ...session, lastStop: "completed" } })
      }
      await admitted.promise
      return session
    },
    async prompt(_id, text, _attachments, _settings, dispatch) {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      sent.push(text)
      reportTurn()
    },
    async permission() {}, async cancel() {}, close() {},
    async setMode() {
      report()
      modeApplied = true
    },
  }
  const live = new LiveConversations({ root: join(root, "journals"), appPath: root, threads: store,
    driver: () => driver, history: async () => null, publicationOwner: () => "a", emit() {} })
  t.after(async () => {
    admitted.resolve()
    await live.stop()
    store.close()
    await rm(root, { recursive: true, force: true })
    acpStore.set({ activeKey: null })
    unlistLive([id])
  })
  const d = await pair(t, 0, { live, checkout: root })
  const source = d.router.summaries().find(summary => summary.session.id === d.row.conversation)!.rail!.source!
  const start = await d.bridge.liveStart(driver.provider, d.row.project!.folder, {
    conversationId: id, device: d.mac, listedProject: source, modeId: "ask", initialRequest: { id: randomUUID(), text: "First", attachments: [] },
  })
  applyLiveSnapshot(start)
  acpStore.set({ activeKey: id })
  const link = await createFakeGateway().connectRuntime()
  const reporter = new SessionReporter()
  const hidden = new Set<string>()
  const report = () => {
    const rows = ownedSessions({
      summaries: () => live.summaries(), publication: store.publication("a"), hidden: () => hidden,
      placement: key => store.journalPlacement(key), executions: ids => store.executionsOf(ids), titles: ids => store.titlesOf(ids),
      work: () => [], native: () => [], activity: () => undefined, waitingOn: () => undefined, lastMoved: () => undefined, now: Date.now,
    })
    for (const frame of reporter.reports(link, rows)) {
      const sessions = frame.listed.map(row => ({ ...row, listedAt: new Date().toISOString(), runsOn: d.row.runsOn }))
      const gone = frame.gone.map(row => row.session)
      d.state.rows = [...d.state.rows.filter(row => !gone.includes(row.session) && !sessions.some(next => next.session === row.session)), ...sessions]
      if (gone.length) d.change({ type: "sessions-unlisted", sessions: gone })
      if (sessions.length) d.change({ type: "sessions-listed", sessions })
    }
    reporter.sent(rows)
    for (const event of d.events.splice(0)) {
      if (event.type === "live-unlisted") unlistLive(decodeRuntimeEvent<Extract<HostEvent, { type: "live-unlisted" }>>(event.payload).ids)
      if (event.type === "live-listed") listLive(decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).summaries.filter(item => item.session.id === id))
    }
    return rows
  }
  assert.equal(report()[0]?.session, start.sessionId)
  const announce = await observe.promise
  announce()
  assert.equal(store.publication("a").natives.size, 0)
  const opening = report()
  assert.equal(acpStore.get().activeKey, id, "an observation cannot withdraw the selected journal")
  assert.equal(opening[0]?.session, start.sessionId)
  assert.equal(opening[0]?.nativeId, undefined)
  admitted.resolve()
  await live.opened(id)
  assert.ok(modeApplied)
  const listed = report()[0]!
  assert.equal(listed.nativeId, id)
  const current = acpStore.get().conversations[id]
  assert.ok(current)
  assert.deepEqual([acpStore.get().activeKey, current.threadId, current.sessionId], [id, start.threadId, start.sessionId])
  await d.bridge.livePrompt(id, randomUUID(), "Next", [])
  await t.waitFor(() => assert.deepEqual(sent, ["First", "Next"]))
  assert.equal(d.calls.filter(channel => channel === "mako:live-start").length, 1)
  hidden.add(threadArchiveKey({ kind: "live", id }))
  assert.deepEqual(report(), [])
  assert.equal(acpStore.get().activeKey, null)
  assert.ok(!d.router.has(id))
  assert.ok(!acpStore.get().conversations[id])
  d.notice({ seq: d.state.seq - 1, event: { type: "sessions-listed", sessions: [{ ...listed, runsOn: d.row.runsOn, listedAt: d.row.listedAt }] } })
  assert.ok(!d.router.has(id), "an older listing cannot restore a withdrawn route")
  assert.equal(sent.length, 2)
})

for (const scenario of ["after a bare reconnect", "at the same timestamp across owner restart", "after a lost listing on an open link"]) test(`an unopened desktop gets the last owner edit ${scenario}`, async t => {
  const sameTime = scenario === "at the same timestamp across owner restart"
  const drop = scenario === "after a lost listing on an open link"
  const sizes: number[] = []
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  const start = Date.parse(d.row.activityAt)
  t.mock.timers.enable({ apis: ["Date"], now: start })
  const folder = join(d.root, d.mac)
  // Close the current owner before pair's earlier teardown hook removes its directory.
  await using owner = new AsyncDisposableStack()
  let journal = new LiveJournal(folder, id)
  owner.defer(() => journal.close())
  const initial = { ...d.page(d.row), activityAt: start }
  journal.commit(initial)
  const rows = () => d.owned(Date.now(), false, journal.lastMoved, journal.summary()!.revision)
  const startPublisher = () => new SessionPublisher({
    enrollment: () => d.mac,
    behind: row => d.home.listingBehind(row),
    rows, rowsOf: () => ({ rows: rows(), threads: new Set([d.row.thread]) }),
  })
  let publisher = startPublisher()
  owner.defer(() => publisher.close())
  const current: SessionLink = {
    link: await createFakeGateway().connectRuntime(),
    served: { version: LINK_VERSION, live: () => true, ephemeral: () => true, sessions: report => {
      sizes.push(Buffer.byteLength(JSON.stringify(report)))
      if (drop && sizes.length === 2) return true
      const changed: ListedSession[] = []
      for (const row of SessionsReportSchema.parse(report).listed) {
        const next = { ...row, listedAt: new Date().toISOString(), runsOn: d.row.runsOn }
        const previous = d.state.rows.find(each => each.session === row.session)
        assert.ok(previous && mayReplace(previous, next))
        if (!sameListed(previous, next)) changed.push(next)
      }
      if (changed.length) {
        d.state.rows = d.state.rows.map(row => changed.find(each => each.session === row.session) ?? row)
        const event = { type: "sessions-listed" as const, sessions: changed }
        d.change(event)
        d.eventsFor.get(d.mac)!({ seq: d.state.seq, event })
      }
      return true
    } },
  }
  publisher.report(current)
  assert.equal(d.state.seq, 1)
  const reads = d.calls.length
  t.mock.timers.setTime(start + 2_000)
  d.state.text = "edited"
  d.state.revision++
  const edited = { ...d.page(d.row), activityAt: sameTime ? start : Date.now() }
  journal.commit(edited, initial)
  publisher.own({ type: "live-batch", batch: { id, revision: d.state.revision, updates: [] } })
  publisher.report(current)
  assert.equal(d.state.seq, 1, "an activity change alone waits")
  d.state.cold = true
  d.state.text = "only the journal has the edit"
  await d.restart()
  d.notice("linked")
  assert.equal(d.calls.length, reads)
  assert.ok(d.saved().some(body => body.includes("first" + id)))
  t.mock.timers.setTime(start + ACTIVITY_REPORT_MS)
  publisher.report(current)
  if (drop) {
    assert.equal(d.state.seq, 1, "the socket accepted a report that never reached the account")
    assert.equal(sizes.length, 2)
    t.mock.timers.setTime(start + ACTIVITY_REPORT_MS + 5_000)
    publisher.report(current)
    assert.equal(sizes.length, 3)
    t.mock.timers.setTime(start + ACTIVITY_REPORT_MS + 65_000)
    publisher.report(current)
    assert.equal(sizes.length, 3, "the owner heard its own change and stopped")
  }
  assert.equal(d.state.seq, 2, "the account learns the final edit even without another batch")
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("edited" + id))))
  assert.deepEqual(d.ids.slice(reads), [id])
  assert.equal(d.state.coldReads, 1)
  assert.ok(d.operations.every(op => op.passive))
  assert.equal(d.watched.size, 0)
  if (sameTime) {
    // A second committed edit at the same clock value survives losing every in-memory hint.
    d.state.revision++
    d.state.text = "replacement"
    journal.commit({ ...d.page(d.row), activityAt: start }, edited)
    d.state.text = "only the journal has the replacement"
    publisher.close()
    await journal.close()
    journal = new LiveJournal(folder, id)
    assert.equal(journal.lastMoved, start)
    t.mock.timers.setTime(start + ACTIVITY_REPORT_MS * 2)
    publisher = startPublisher()
    current.link = await createFakeGateway().connectRuntime()
    publisher.report(current)
    assert.equal(d.state.seq, 3)
    await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("replacement" + id))))
    assert.deepEqual(d.ids.slice(reads), [id, id])
    assert.equal(d.state.rows.find(row => row.conversation === id)?.activityAt, d.row.activityAt)
    assert.equal(d.watched.size, 0)
    assert.ok(d.operations.every(op => op.passive))
  }
  t.diagnostic(JSON.stringify({ sizes, reads: d.calls.length - reads }))
  await d.offline()
  assert.ok(JSON.stringify((await d.bridge.liveSnapshot(id))?.base).includes((sameTime ? "replacement" : "edited") + id))
})

test("only an older account echo from the same owner and placement can call for repair", async t => {
  const d = await pair(t, 0)
  await d.filled()
  const report = { ...d.row, displayRevision: 2 }
  const announce = (row: ListedSession) => d.eventsFor.get(d.mac)!({
    seq: ++d.state.seq, event: { type: "sessions-listed", sessions: [row] },
  })
  assert.equal(d.home.listingBehind(report), true)
  for (const other of [
    report, { ...report, displayRevision: 3 }, { ...d.row, generation: 2 },
    { ...d.row, state: "moving" as const }, { ...d.row, nativeId: "replacement" },
    { ...d.row, runsOn: { kind: "device" as const, deviceId: d.windows } },
    { ...d.row, conversation: randomUUID() },
  ]) {
    announce(other)
    assert.equal(d.home.listingBehind(report), false)
  }
  d.eventsFor.get(d.mac)!({ seq: ++d.state.seq, event: { type: "sessions-unlisted", sessions: [report.session] } })
  assert.equal(d.home.listingBehind(report), false)
  announce(d.row)
  d.state.enrolled = false
  assert.equal(d.home.listingBehind(report), undefined)
})

function toolImage(root: string, bytes: Buffer) {
  const assets = new LiveAssets(join(root, "conversations", "assets"))
  const [entry] = reduceLiveUpdates([], assets.prepare({
    kind: "tool", title: "Take a screenshot", id: randomUUID(), status: "completed",
    attachments: [{ type: "attachment", name: "image", mimeType: "image/jpeg", source: { kind: "inline", data: bytes.toString("base64") } }],
  }))
  assert.ok(entry?.type === "tool")
  const attachment = entry.attachments?.[0]
  assert.ok(attachment?.source.kind === "file")
  return { assets, entry, attachment, path: attachment.source.path }
}

test("desktop tool images survive an old journal and an offline restart without an owner path in the copy", async t => {
  const jpeg = await sharp({ create: { width: 480, height: 300, channels: 3, background: "#347890" } }).jpeg().toBuffer()
  const images = [63000, 77000, 96000, 112000, 134000].map(size => Buffer.concat([jpeg], size))
  const paths: string[] = []
  const d = await pair(t, 1, { publishOutputs: async (_, row, root, blocks) => {
    for (const bytes of images) {
      const { entry, path } = toolImage(root, bytes)
      blocks.push(entry)
      paths.push(path)
    }
    const writer = new LiveJournal(join(root, "conversations"), row.conversation)
    try { writer.commit({ ...listedSummary(row, "Studio", undefined), requests: [], base: null, permissions: [], blocks }) }
    finally { writer.close() }
  } })
  const id = d.row.conversation
  await d.filled()
  assert.ok(!JSON.stringify(d.saved()).includes("conversations"))
  const before = d.state.bytes
  const start = performance.now()
  const previews = await Promise.all(paths.flatMap(path => Array.from({ length: 3 }, () => d.bridge.readLiveFile(id, path, "preview"))))
  const liveMs = performance.now() - start
  const wire = d.state.bytes - before
  assert.equal(d.calls.filter(channel => channel === "mako:read-live-file").length, 5)
  for (const [i, bytes] of images.entries()) {
    const expected = createHash("sha256").update(bytes).digest("hex")
    assert.equal(assetDigest(paths[i]!.replaceAll("/", "\\")), expected)
    assert.equal(previews[3 * i]?.generatedSha256, expected)
    assert.equal(previews[3 * i]?.previewUrl, "data:image/jpeg;base64," + bytes.toString("base64"))
  }
  d.state.cold = true
  const reopened = performance.now()
  for (const [i, path] of paths.entries()) assert.equal((await d.bridge.readLiveFile(id, path, i ? "preview" : undefined)).previewUrl, previews[3 * i]?.previewUrl)
  const coldMs = performance.now() - reopened
  await d.offline()
  const calls = d.calls.length
  const offline = await d.bridge.liveSnapshot(id)
  const references = offline?.base?.entries.flatMap(entry => entry.type === "tool" ? entry.attachments ?? [] : [])
  assert.equal(references?.length, 5)
  const began = performance.now()
  for (const [i, path] of paths.entries()) {
    assert.deepEqual(references?.[i]?.source, { kind: "file", path: imageReference(path) })
    assert.equal((await d.bridge.readLiveFile(id, imageReference(path), "preview")).previewUrl, previews[3 * i]?.previewUrl)
    assert.equal((await d.bridge.readLiveFile(id, path)).previewUrl, previews[3 * i]?.previewUrl)
  }
  t.diagnostic(JSON.stringify({ liveMs, wire, coldMs, offlineMs: performance.now() - began, additionalCalls: d.calls.length - calls }))
  assert.equal(d.calls.length, calls)
  await assert.rejects(d.bridge.readLiveFile(d.sibling.conversation, imageReference(paths[0]!)))
  await assert.rejects(d.bridge.readLiveFile(id, imageReference(paths[0]! + "x")))
  const db = new DatabaseSync(join(d.root, d.windows, "peer-reading.db"))
  try { db.prepare("UPDATE output_bytes SET content=zeroblob(length(content)) WHERE sha=?").run(assetDigest(paths[0]!)!) }
  finally { db.close() }
  await assert.rejects(d.bridge.readLiveFile(id, imageReference(paths[0]!)), /isn’t saved/)
  d.state.enrolled = false
  await assert.rejects(d.bridge.readLiveFile(id, imageReference(paths[0]!)))
})

/** A desktop reading a peer's Thread that holds one tool image, and a way to hold the owner's answer to the next read. */
async function heldImage(t: TestContext) {
  const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#5a7d3c" } }).jpeg().toBuffer()
  let path = ""
  const d = await pair(t, 1, { publishOutputs: async (_, row, root, blocks) => {
    const image = toolImage(root, jpeg)
    blocks.push(image.entry)
    path = image.path
    const writer = new LiveJournal(join(root, "conversations"), row.conversation)
    try { writer.commit({ ...listedSummary(row, "Studio", undefined), requests: [], base: null, permissions: [], blocks }) }
    finally { writer.close() }
  } })
  const id = d.row.conversation
  await d.filled()
  await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  await t.waitFor(() => assert.ok(d.watched.has(id)))
  const expected = "data:image/jpeg;base64," + jpeg.toString("base64")
  /** Reads the image, holding the owner's answer until `meanwhile` is done. */
  const read = async (meanwhile: () => Promise<void> | void, purpose?: "preview") => {
    const asked = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    d.state.before = async () => {
      asked.resolve()
      await release.promise
    }
    const answer = d.bridge.readLiveFile(id, path, purpose)
    await asked.promise
    await meanwhile()
    release.resolve()
    return answer
  }
  return { d, path, expected, read }
}

test("a tool image read while the owner's next batch arrives still loads", async t => {
  const { d, expected, read } = await heldImage(t)
  // As a watcher catching up after its link came back hears it.
  const answer = await read(async () => {
    const cursor = d.events.length
    d.state.revision++
    d.batch(d.state.epoch)
    await t.waitFor(() => assert.ok(d.events.slice(cursor).some(event => event.type === "live-batch")))
  }, "preview")
  assert.equal(answer.previewUrl, expected)
})

test("a tool image read while its Session is relisted still loads", async t => {
  const { d, expected, read } = await heldImage(t)
  // With nothing disturbed, a turn's end relists its Session once its record is saved, while the picture is still read.
  const answer = await read(() => {
    const ended = new Date().toISOString()
    d.change({ type: "sessions-listed", sessions: [{ ...d.row, activityAt: ended, changedAt: ended }] })
  }, "preview")
  assert.equal(answer.previewUrl, expected)
})

test("a tool image read as its Session is placed again is refused, though its Thread stays open", async t => {
  const { d, read } = await heldImage(t)
  // The same Session at a newer generation: the conversation stays open here, but what the owner answered was
  // answered for the placement it replaced.
  await assert.rejects(read(() => d.change({ type: "sessions-listed", sessions: [{ ...d.row, generation: d.row.generation + 1 }] })), /This Session has changed/)
})

test("a tool image answered before the owner refused the reading is refused", async t => {
  const { d, path } = await heldImage(t)
  const asked = Promise.withResolvers<void>()
  const answered = Promise.withResolvers<void>()
  let reads = 0
  d.state.before = async () => {
    // The first is the picture, held; the next, a read of the conversation the owner refuses meanwhile.
    if (reads++) throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
    asked.resolve()
    await answered.promise
  }
  const answer = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  await asked.promise
  await assert.rejects(d.bridge.liveRead(d.row.conversation, { kind: "snapshot" }), /no longer shared/)
  answered.resolve()
  await assert.rejects(answer, /This Session has changed/)
})

/**
 * Starts a repair of the account's listing (a skipped number) and holds its reread until `release` resolves; with
 * `fails`, the reread then fails, as one does while the account can't be reached.
 */
async function repairing(d: Awaited<ReturnType<typeof heldImage>>["d"], fails = false) {
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.beforeList = async () => {
    reading.resolve()
    await release.promise
    if (fails) throw new Error("The account can't be reached.")
  }
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await reading.promise
  return release
}

test("a tool image asked for while the listing is repaired loads once the repair lists its Session", async t => {
  const { d, path, expected } = await heldImage(t)
  const repaired = await repairing(d)
  const answer = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  repaired.resolve()
  assert.equal((await answer).previewUrl, expected)
})

test("a tool image answered as the listing's repair begins loads once the repair lists its Session", async t => {
  const lines: HostLogFields[] = []
  t.after(followHostLog(line => {
    if (line.fields) lines.push(line.fields)
  }))
  const { d, path, expected } = await heldImage(t)
  const asked = Promise.withResolvers<void>()
  const answered = Promise.withResolvers<void>()
  d.state.before = async () => {
    asked.resolve()
    await answered.promise
  }
  const answer = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  await asked.promise
  const repaired = await repairing(d)
  answered.resolve()
  // The owner's answer is back on this desktop while the listing is still being read again.
  await t.waitFor(() => assert.ok(lines.some(fields => fields.op === "host.read-live-file" && fields.stage === "reply")))
  repaired.resolve()
  assert.equal((await answer).previewUrl, expected)
})

test("a tool image asked for while the listing is repaired is refused when the repaired listing withdrew its Session", async t => {
  const { d, path } = await heldImage(t)
  d.state.rows = d.state.rows.filter(row => row.session !== d.row.session)
  const repaired = await repairing(d)
  const answer = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  repaired.resolve()
  await assert.rejects(answer, /This Session has changed/)
})

test("a tool image asked for while the listing is repaired loads from where the repaired listing places its Session", async t => {
  const { d, path, expected } = await heldImage(t)
  // Asked during the repair, the read goes out after it: to the placement the repaired listing names, which answers it.
  d.state.rows = d.state.rows.map(row => row.session === d.row.session ? { ...row, generation: row.generation + 1 } : row)
  const repaired = await repairing(d)
  const answer = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  repaired.resolve()
  assert.equal((await answer).previewUrl, expected)
})

test("a tool image asked for while the listing's repair fails is refused saying so, not left waiting", async t => {
  const { d, path } = await heldImage(t)
  const repaired = await repairing(d, true)
  const answer = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  repaired.resolve()
  await assert.rejects(answer, /couldn't read the account's Threads again/)
  // With the list read over and still unrepaired, a new read reads the list again, and is refused when that fails too.
  const failing = d.state.beforeList
  let lists = 0
  d.state.beforeList = async () => {
    lists++
    await failing()
  }
  await assert.rejects(d.bridge.readLiveFile(d.row.conversation, path, "preview"), /couldn't read the account's Threads again/)
  assert.equal(lists, 1, "the read read the list again, once")
})

/** Whether the host said its listing's repair stalled, in order (`live-repair`). */
function stalls(events: RuntimeEvent[]): boolean[] {
  return events.flatMap(event => event.type === "live-repair" ? [decodeRuntimeEvent<Extract<HostEvent, { type: "live-repair" }>>(event.payload).stalled] : [])
}

test("a repair whose read of the list fails says it stalled, and a read then reads the list again, which completes it", async t => {
  const { d, path, expected } = await heldImage(t)
  const cursor = d.events.length
  const repaired = await repairing(d, true)
  const refused = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  repaired.resolve()
  await assert.rejects(refused, /couldn't read the account's Threads again/)
  assert.deepEqual(stalls(d.events.slice(cursor)), [true], "windows are told the repair stalled, once")
  assert.deepEqual(returnedReaders(d.events.slice(cursor)), [], "and nothing is named")
  // The account can be read again: the next read reads the list again, which completes the repair, and is answered.
  // Windows hear the repair is under way again as that read of the list begins, not once it ends.
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.beforeList = async () => {
    reading.resolve()
    await release.promise
  }
  const after = d.events.length
  const answer = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  await reading.promise
  assert.deepEqual(stalls(d.events.slice(after)), [false], "windows are told the list is read again as it begins")
  release.resolve()
  assert.equal((await answer).previewUrl, expected)
  assert.deepEqual(stalls(d.events.slice(after)), [false], "and nothing more once it completes the repair")
  assert.deepEqual(returnedReaders(d.events.slice(after)), [d.row.conversation], "what it refused is named, once")
})

test("a page of a peer's history asked for while the listing is repaired loads once the repair lists its Session", async t => {
  const { d } = await heldImage(t)
  const repaired = await repairing(d)
  const page = readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(d.row.conversation, part))
  repaired.resolve()
  assert.equal((await page)?.session.id, d.row.conversation)
})

test("an owner's refusal answered while the listing is repaired is kept, so its image isn't served from the copy once it's off", async t => {
  const { d, path, expected } = await heldImage(t)
  const id = d.row.conversation
  assert.equal((await d.bridge.readLiveFile(id, path, "preview")).previewUrl, expected)
  // A read of the conversation is out when a repair begins, and the owner answers it with a refusal meanwhile.
  const asked = Promise.withResolvers<void>()
  const refuse = Promise.withResolvers<void>()
  d.state.before = async () => {
    asked.resolve()
    await refuse.promise
    throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
  }
  const read = d.bridge.liveRead(id, { kind: "snapshot" })
  await asked.promise
  const repaired = await repairing(d)
  refuse.resolve()
  await assert.rejects(read, /no longer shared/)
  d.state.before = async () => {}
  // The repair leaves the listing as it was; then the owner goes off, and the image is asked for from the copy.
  await repairCompletes(t, repaired)
  await d.offline()
  await assert.rejects(d.bridge.readLiveFile(id, imageReference(path), "preview"), /no longer shared/)
})

test("a tool image of an owner that's off, asked for while the listing is repaired, loads once the repair completes", async t => {
  const { d, path, expected } = await heldImage(t)
  const id = d.row.conversation
  assert.equal((await d.bridge.readLiveFile(id, path, "preview")).previewUrl, expected)
  await d.offline()
  // Answered from this desktop's copy, the read waits for the repair and is judged by what it left: the same reading.
  const repaired = await repairing(d)
  const answer = d.bridge.readLiveFile(id, imageReference(path), "preview")
  repaired.resolve()
  assert.equal((await answer).previewUrl, expected)
})

test("a tool image of an owner that's off, asked for while the listing's repair fails, is refused saying so", async t => {
  const { d, path, expected } = await heldImage(t)
  assert.equal((await d.bridge.readLiveFile(d.row.conversation, path, "preview")).previewUrl, expected)
  await d.offline()
  // Answered from this desktop's copy, the read still waits for the repair and is judged by what it left.
  const repaired = await repairing(d, true)
  const answer = d.bridge.readLiveFile(d.row.conversation, imageReference(path), "preview")
  repaired.resolve()
  await assert.rejects(answer, /couldn't read the account's Threads again/)
})

test("a newest page whose reply is lost while the listing is repaired isn't answered from the copy", async t => {
  const { d } = await heldImage(t)
  const id = d.row.conversation
  // The page is out to its owner when a repair begins, and its reply is lost on this desktop's link meanwhile.
  const asked = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  d.state.before = async () => {
    asked.resolve()
    await answer.promise
  }
  d.state.replyLost = operation => operation.op === "host.live-read"
  let settled: unknown
  const page = d.bridge.liveRead(id, { kind: "snapshot" }).then(() => "answered", (error: Error) => error)
  void page.then(outcome => (settled = outcome))
  await asked.promise
  const repaired = await repairing(d)
  answer.resolve()
  // Whether the person may still read this Session is what the repair decides: until it has, the window hears the
  // loss as it came, rather than wait on the repair for the copy (`authorized`, not only `refusable`).
  await t.waitFor(() => assert.ok(settled !== undefined, "the page settles while the listing is repaired"), { timeout: 3_000 })
  assert.ok(settled instanceof RuntimeDisconnectedError && !(settled instanceof OwnerUnavailableError), `the loss reaches the window, not ${String(settled)}`)
  d.state.replyLost = () => false
  await repairCompletes(t, repaired)
})

/**
 * Resolves once `check` holds, looked at as the host logs each line and as `d`'s routers emit each event: a wait on
 * what happens, not on a clock. The test's own timeout bounds it.
 */
function until(d: Awaited<ReturnType<typeof pair>>, check: () => boolean): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  const look = () => {
    if (!check()) return
    stop()
    d.heard.delete(look)
    resolve()
  }
  const stop = followHostLog(look)
  d.heard.add(look)
  look()
  return promise
}

/** Whether a router told windows the owner refused reading `id` since `cursor`, for no longer sharing it. */
const refusedSince = (d: Awaited<ReturnType<typeof pair>>, cursor: number, id: string) =>
  accessNotices(d.events.slice(cursor)).some(item => item.session.id === id && item.readRefusal === "sharing")

// Both wait out the window's refresh after each read (10 s), so each runs for some 20 s; what they wait on is the read
// and the refusal themselves, so a slow computer only makes them slower.
test("a background read a repair interrupts runs again once the repair completes, and keeps the owner's refusal then", { timeout: 120_000 }, async t => {
  const { d, path, expected } = await heldImage(t)
  const id = d.row.conversation
  assert.equal((await d.bridge.readLiveFile(id, path, "preview")).previewUrl, expected)
  // The owner stops sharing: the window's next read is held, then refused, as every read after it is.
  const asked = Promise.withResolvers<void>()
  const refuse = Promise.withResolvers<void>()
  let held = false
  d.state.before = async key => {
    if (key === id && !held) {
      held = true
      asked.resolve()
      await refuse.promise
    }
    throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
  }
  // The listing never moves, so the window holds this revision's page: only a repair's new revision (its id) has it
  // check the copy again. A first repair completes unchanged, and the window's background read of it goes out.
  await repairCompletes(t, await repairing(d))
  await asked.promise
  // A second repair begins while that read is out: its start puts every row offline, which lets the read go, and the
  // owner's refusal of it is answered meanwhile, unheard.
  const cursor = d.events.length
  const repaired = await repairing(d)
  refuse.resolve()
  // The repair completing puts the rows online again, which runs the read it interrupted once more; that read keeps
  // what the owner says.
  await repairCompletes(t, repaired)
  await until(d, () => refusedSince(d, cursor, id))
  d.state.before = async () => {}
  await d.offline()
  await assert.rejects(d.bridge.readLiveFile(id, imageReference(path), "preview"), /no longer shared/)
})

test("each repair that completes has the window check its copy again, with no read out as it began", { timeout: 120_000 }, async t => {
  const { d, path, expected } = await heldImage(t)
  const id = d.row.conversation
  assert.equal((await d.bridge.readLiveFile(id, path, "preview")).previewUrl, expected)
  let lines = 0
  t.after(followHostLog(line => {
    if (line.scope === "peer-reading" && line.message.endsWith(" page")) lines++
  }))
  let refusing = false
  let reads = 0
  let answered = Infinity
  d.state.before = async key => {
    if (key !== id) return
    reads++
    if (refusing) throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
    answered = lines
  }
  // The listing never moves, so the window holds this revision's page. A first repair completes unchanged, and its new
  // revision has the window check the copy, which the owner answers; reads of one owner go one at a time, so the next
  // page the window settles is this one, and nothing of it is out after.
  await repairCompletes(t, await repairing(d))
  await until(d, () => reads === 1 && lines > answered)
  // The owner stops sharing, and a second repair begins and completes with nothing out. Only its own new revision can
  // have the window read again: one that kept the first repair's would leave the copy as checked.
  refusing = true
  const cursor = d.events.length
  await repairCompletes(t, await repairing(d))
  await until(d, () => refusedSince(d, cursor, id))
  assert.equal(reads, 2, "the second repair had the window read it once more")
  d.state.before = async () => {}
  await d.offline()
  await assert.rejects(d.bridge.readLiveFile(id, imageReference(path), "preview"), /no longer shared/)
})

/**
 * An owner that's off, and a page of its history read from this desktop's copy, held as the copy is read until
 * `release` resolves.
 */
async function heldCopy(t: TestContext) {
  const { d } = await heldImage(t)
  await d.offline()
  const capture = DesktopPeerReading.prototype.capture
  t.after(() => { DesktopPeerReading.prototype.capture = capture })
  const asked = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  DesktopPeerReading.prototype.capture = async function (...args) {
    DesktopPeerReading.prototype.capture = capture
    asked.resolve()
    await release.promise
    return capture.apply(this, args)
  }
  const page = d.bridge.liveSnapshot(d.row.conversation)
  await asked.promise
  return { d, page, release }
}

test("a page of an off owner's copy read as the listing's repair begins loads once the repair lists its Session", async t => {
  const { d, page, release } = await heldCopy(t)
  const repaired = await repairing(d)
  release.resolve()
  repaired.resolve()
  assert.equal((await page)?.session.id, d.row.conversation)
})

test("a page of an off owner's copy read as its Session is relisted still loads", async t => {
  const { d, page, release } = await heldCopy(t)
  // The owner coming back after a stall is relisted as it was, at a later time, while the page is read.
  const ended = new Date().toISOString()
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, activityAt: ended, changedAt: ended }] })
  release.resolve()
  assert.equal((await page)?.session.id, d.row.conversation)
})

test("a page of an off owner's copy read as its Session is placed again is refused", async t => {
  const { d, page, release } = await heldCopy(t)
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, generation: d.row.generation + 1 }] })
  release.resolve()
  await assert.rejects(page, /This Session has changed/)
})

test("a page of an off owner's copy answered as the listing's repair begins loads once the repair lists its Session", async t => {
  const { d } = await heldImage(t)
  await d.offline()
  // The copy answers, and only then does a repair begin, before the answer is judged.
  const call = CopyHistory.prototype.call
  t.after(() => { CopyHistory.prototype.call = call })
  let repaired: PromiseWithResolvers<void> | undefined
  const begun = Promise.withResolvers<void>()
  CopyHistory.prototype.call = async function (...args) {
    CopyHistory.prototype.call = call
    const answer = await call.apply(this, args)
    repaired = await repairing(d)
    begun.resolve()
    return answer
  }
  const page = d.bridge.liveSnapshot(d.row.conversation)
  await begun.promise
  repaired!.resolve()
  assert.equal((await page)?.session.id, d.row.conversation)
})

test("a tool image asked for during a repair is judged by the list read it waited for, not each one a flapping link begins", async t => {
  const { d, path } = await heldImage(t)
  // The account's first two reads of the list, each held from when it begins until released.
  const passes = [0, 1].map(() => ({ began: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }))
  const pass = (n: number) => passes[n]!
  let reads = 0
  d.state.beforeList = async () => {
    const held = passes[reads++]
    if (!held) return
    held.began.resolve()
    await held.release.promise
  }
  const waiting = Promise.withResolvers<void>()
  t.after(followHostLog(line => {
    if (line.fields?.stage === "repair" && line.fields.outcome === "waiting") waiting.resolve()
  }))
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await pass(0).began.promise
  const answer = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  let settled = false
  void answer.catch(() => undefined).finally(() => { settled = true })
  await waiting.promise
  // The link drops and opens again during the repair, which begins another read of the list.
  d.notice("linked")
  pass(0).release.resolve()
  await pass(1).began.promise
  await t.waitFor(() => assert.ok(settled), { timeout: 5_000 })
  await assert.rejects(answer, /couldn't read the account's Threads again/)
  pass(1).release.resolve()
})

test("an image and a page refused while a flapping link kept the listing unrepaired load by themselves once a repair completes", async t => {
  const { d, path, expected } = await heldImage(t)
  const id = d.row.conversation
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    forgetTranscriptFiles()
    unlistLive([id, d.sibling.conversation])
  })
  listLive(d.router.summaries())
  acpStore.set({ activeKey: id })
  const passes = [0, 1, 2].map(() => ({ began: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }))
  const pass = (n: number) => passes[n]!
  let reads = 0
  d.state.beforeList = async () => {
    const held = passes[reads++]
    if (!held) return
    held.began.resolve()
    await held.release.promise
  }
  // Said once for each pass that reads wait on.
  let waiting = 0
  t.after(followHostLog(line => {
    if (line.fields?.stage === "repair" && line.fields.outcome === "waiting") waiting++
  }))
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await pass(0).began.promise
  // The desk's preview, asked while the listing is repaired; the link drops and opens again before the repair ends.
  const askedAt = readAgainCount(id)
  const image = readTranscriptMedia({ path, liveId: id, settled: true })
  await t.waitFor(() => assert.equal(waiting, 1))
  d.notice("linked")
  pass(0).release.resolve()
  await pass(1).began.promise
  await assert.rejects(image, /couldn't read the account's Threads again/)
  // Its newest page, asked during the next pass, which the link interrupts the same way.
  const page = hydrateLive(id)
  await t.waitFor(() => assert.equal(waiting, 2))
  d.notice("linked")
  pass(1).release.resolve()
  await pass(2).began.promise
  await page
  assert.equal(acpStore.get().conversations[id]?.hydrated, false)
  // The repair the link began completes. The window is told once, as the session tells it, and nothing else asks.
  const cursor = d.events.length
  pass(2).release.resolve()
  await t.waitFor(() => assert.ok(returnedReaders(d.events.slice(cursor)).includes(id)))
  for (const event of d.events.slice(cursor)) if (event.type === "live-listed") {
    const listing = decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload)
    listLive(listing.summaries, listing.ownerBack)
  }
  await t.waitFor(() => assert.ok(acpStore.get().conversations[id]?.hydrated))
  // What the preview does when the count moves past the one its failed read began at.
  assert.notEqual(readAgainCount(id), askedAt)
  assert.equal((await readTranscriptMedia({ path, liveId: id, settled: true }, { fresh: true })).previewUrl, expected)
  assert.equal(returnedReaders(d.events.slice(cursor)).filter(each => each === id).length, 1)
  // A later read of the list that completes names it no more: it was named for the repair it was refused during.
  let reconnected = false
  t.after(followHostLog(line => {
    if (line.scope === "peer-reading" && line.fields?.outcome === "reconnect") reconnected = true
  }))
  const later = d.events.length
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await t.waitFor(() => assert.ok(reconnected))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(returnedReaders(d.events.slice(later)).filter(each => each === id), [])
})

test("a page of an off owner's copy read as the listing's repair begins, before its copy is read, loads once the repair lists its Session", async t => {
  const { d } = await heldImage(t)
  await d.offline()
  // The call has waited out no repair and found its reading authorized; a repair begins before its copy is read.
  const call = CopyHistory.prototype.call
  t.after(() => { CopyHistory.prototype.call = call })
  let repaired: PromiseWithResolvers<void> | undefined
  const begun = Promise.withResolvers<void>()
  CopyHistory.prototype.call = async function (...args) {
    CopyHistory.prototype.call = call
    repaired = await repairing(d)
    begun.resolve()
    return call.apply(this, args)
  }
  const page = d.bridge.liveSnapshot(d.row.conversation)
  await begun.promise
  repaired!.resolve()
  assert.equal((await page)?.session.id, d.row.conversation)
})

/**
 * Reads of the account's list, each held from when it begins until released, and a tool image refused while a link
 * that dropped and opened again during the first kept the listing unrepaired: the second read is under way, held.
 */
async function refusedUnrepaired(t: TestContext, d: Awaited<ReturnType<typeof heldImage>>["d"], path: string, count = 2) {
  const passes = Array.from({ length: count }, () => ({ began: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }))
  let reads = 0
  d.state.beforeList = async () => {
    const held = passes[reads++]
    if (!held) return
    held.began.resolve()
    await held.release.promise
  }
  let waiting = 0
  t.after(followHostLog(line => {
    if (line.fields?.stage === "repair" && line.fields.outcome === "waiting") waiting++
  }))
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await passes[0]!.began.promise
  const image = d.bridge.readLiveFile(d.row.conversation, path, "preview")
  await t.waitFor(() => assert.equal(waiting, 1))
  d.notice("linked")
  passes[0]!.release.resolve()
  await passes[1]!.began.promise
  await assert.rejects(image, /couldn't read the account's Threads again/)
  return { passes, waiting: () => waiting }
}

/** Waits for the next read of the list to complete, and for what it tells windows. */
async function repairCompletes(t: TestContext, release: PromiseWithResolvers<void>) {
  let reconnected = false
  t.after(followHostLog(line => {
    if (line.scope === "peer-reading" && line.fields?.outcome === "reconnect") reconnected = true
  }))
  release.resolve()
  await t.waitFor(() => assert.ok(reconnected))
  await new Promise(resolve => setImmediate(resolve))
}

test("reads that wait on a later read of the list than reads still waiting are said once more", async t => {
  const { d, path } = await heldImage(t)
  const passes = [0, 1].map(() => ({ began: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }))
  let reads = 0
  d.state.beforeList = async () => {
    const held = passes[reads++]
    if (!held) return
    held.began.resolve()
    await held.release.promise
  }
  let waiting = 0
  t.after(followHostLog(line => {
    if (line.fields?.stage === "repair" && line.fields.outcome === "waiting") waiting++
  }))
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await passes[0]!.began.promise
  const first = [d.bridge.readLiveFile(d.row.conversation, path, "preview"), d.bridge.readLiveFile(d.row.conversation, path)]
  for (const read of first) void read.catch(() => undefined)
  await t.waitFor(() => assert.equal(waiting, 1))
  // The link drops and opens again: what's asked now waits for the read of the list that begins next, while the first
  // reads still wait on the one under way.
  d.notice("linked")
  const later = readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(d.row.conversation, part))
  void later.catch(() => undefined)
  await t.waitFor(() => assert.equal(waiting, 2))
  passes[0]!.release.resolve()
  await passes[1]!.began.promise
  passes[1]!.release.resolve()
  await Promise.allSettled([...first, later])
  assert.equal(waiting, 2)
})

test("an owner back while the listing is repaired has its windows told once the repair completes, not before", async t => {
  const { d, path } = await heldImage(t)
  assert.ok((await d.bridge.readLiveFile(d.row.conversation, path, "preview")).previewUrl)
  await d.offline()
  const { passes } = await refusedUnrepaired(t, d, imageReference(path))
  // A window reads another of the owner's conversations from this desktop while the owner is off, and waits for the repair.
  const id = d.sibling.conversation
  const page = d.bridge.liveSnapshot(id)
  void page.catch(() => undefined)
  const cursor = d.events.length
  let back = false
  t.after(followHostLog(line => {
    if (line.fields?.stage === "route" && line.fields.outcome === "recovered") back = true
  }))
  await d.online()
  await t.waitFor(() => assert.ok(back), { timeout: 10_000 })
  // No read of theirs is answered until the repair completes: telling them now would only be refused.
  assert.deepEqual(returnedReaders(d.events.slice(cursor)).filter(each => each === id), [])
  await repairCompletes(t, passes[1]!.release)
  assert.deepEqual(returnedReaders(d.events.slice(cursor)).filter(each => each === id), [id])
})

test("a conversation refused while the listing was repaired isn't told to read again once its window closed it", async t => {
  const { d, path } = await heldImage(t)
  const id = d.row.conversation
  const { passes } = await refusedUnrepaired(t, d, path)
  assert.ok((await d.router.route("mako:live-close", [id])).handled)
  // Opened again: its newest page waits for the repair and loads once it completes, as any read asked now does.
  const page = readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  const cursor = d.events.length
  await repairCompletes(t, passes[1]!.release)
  assert.equal((await page).session.id, id)
  assert.deepEqual(returnedReaders(d.events.slice(cursor)).filter(each => each === id), [])
})

test("a conversation refused while the listing was repaired isn't told to read again once it's forgotten here", async t => {
  const { d, path } = await heldImage(t)
  const id = d.row.conversation
  const { passes } = await refusedUnrepaired(t, d, path)
  await d.router.arrived([id])
  const cursor = d.events.length
  await repairCompletes(t, passes[1]!.release)
  // The repaired listing places it here again, as a conversation this window never asked for.
  await t.waitFor(() => assert.ok(d.router.has(id)))
  assert.deepEqual(returnedReaders(d.events.slice(cursor)).filter(each => each === id), [])
})

test("a conversation refused while the listing was repaired isn't told to read again after its account signed out and in", async t => {
  const { d, path } = await heldImage(t)
  const id = d.row.conversation
  const { passes } = await refusedUnrepaired(t, d, path, 3)
  d.state.enrolled = false
  d.notice("account-changed")
  passes[1]!.release.resolve()
  d.state.enrolled = true
  d.notice("account-changed")
  await passes[2]!.began.promise
  const cursor = d.events.length
  await repairCompletes(t, passes[2]!.release)
  assert.deepEqual(returnedReaders(d.events.slice(cursor)).filter(each => each === id), [])
})

test("a direct route back after a pass found the account signed out names no conversation refused during the repair", async t => {
  const { d, path } = await heldImage(t)
  const id = d.row.conversation
  const repaired = await repairing(d, true)
  const refused = d.bridge.readLiveFile(id, path, "preview")
  repaired.resolve()
  await assert.rejects(refused, /couldn't read the account's Threads again/)
  // Signed out with no account notice yet: the next pass finds no account and resets the reading, which keeps what it
  // refused (only a pass for another account forgets it) while its session still hears routes.
  d.state.beforeList = async () => {}
  d.state.enrolled = false
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await new Promise(resolve => setTimeout(resolve, 300))
  const cursor = d.events.length
  d.route("d-" + d.mac, { via: "direct", kind: "lan", since: Date.now() })
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.deepEqual(returnedReaders(d.events.slice(cursor)).filter(each => each === id), [], "a route names nothing for an account it can't confirm")
})

test("a read that joins one already out is asked again past the count that one began at", async t => {
  const id = randomUUID()
  const answered = Promise.withResolvers<never>()
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: { readLiveFile: () => answered.promise } } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    forgetTranscriptFiles()
  })
  const first = readTranscriptFile({ path: "chart.png", liveId: id })
  void first.catch(() => undefined)
  const began = readAgainCount(id)
  // The window is told the conversation can be read again while the first read is out; a second preview mounts then.
  readAgain([id])
  const joined = readTranscriptFile({ path: "chart.png", liveId: id })
  assert.equal(joined, first)
  assert.equal(readBeganAt(id, joined), began)
  assert.notEqual(readAgainCount(id), began)
})

/**
 * A desktop that read an owner's tool image, with the owner then off and the account's list read again whole after it
 * skipped a number (or, with `repair`, another repair of this desktop's): nothing the owner said changed, only this
 * desktop's bookkeeping did.
 */
async function offlineAfterRepair(t: TestContext, repair?: (d: Awaited<ReturnType<typeof pair>>, id: string) => Promise<void>) {
  const { d, id, path, expected } = await toolImageRead(t)
  await d.offline()
  /** The images the saved history page shows. */
  const shown = async () => {
    const page = await d.bridge.liveSnapshot(id)
    return page?.base?.entries.flatMap(entry => entry.type === "tool" ? entry.attachments ?? [] : []).map(attachment => attachment.source)
  }
  const image = [{ kind: "file", path: imageReference(path) }]
  assert.deepEqual(await shown(), image)
  await (repair ? repair(d, id) : repaired(t, d))
  return { d, id, path, expected, shown, image }
}

/** A desktop that read an owner's tool image while the owner was on. */
async function toolImageRead(t: TestContext) {
  const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#3c5a7d" } }).jpeg().toBuffer()
  let path = ""
  const d = await pair(t, 1, { publishOutputs: async (_, row, root, blocks) => {
    const image = toolImage(root, jpeg)
    blocks.push(image.entry)
    path = image.path
    const writer = new LiveJournal(join(root, "conversations"), row.conversation)
    try { writer.commit({ ...listedSummary(row, "Studio", undefined), requests: [], base: null, permissions: [], blocks }) }
    finally { writer.close() }
  } })
  const id = d.row.conversation
  const expected = "data:image/jpeg;base64," + jpeg.toString("base64")
  await d.filled()
  assert.equal((await d.bridge.readLiveFile(id, path, "preview")).previewUrl, expected)
  return { d, id, path, expected }
}

/** Reads the account's list again whole, as after it skipped a number, and returns once the repair is over. */
async function repaired(t: TestContext, d: Awaited<ReturnType<typeof pair>>) {
  let over = false
  t.after(followHostLog(line => {
    if (line.scope === "peer-reading" && line.fields?.outcome === "reconnect") over = true
  }))
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await t.waitFor(() => assert.ok(over))
}

test("an owner that's off still opens its saved tool image after the listing is repaired", async t => {
  const { d, id, path, expected } = await offlineAfterRepair(t)
  assert.equal((await d.bridge.readLiveFile(id, imageReference(path), "preview")).previewUrl, expected)
})

/**
 * Ends this desktop's follow of `id`'s stream as a dropped link would, once the gateway has let go of what went by: taken
 * up again, the stream says to read the conversation again, and the host does (`#reread`).
 */
async function rereadStream(t: TestContext, d: Awaited<ReturnType<typeof pair>>, id: string) {
  const stream = `session:d-${d.mac}:${id}`
  await t.waitFor(() => assert.ok(d.follows.has(stream)))
  const from = d.events.length
  d.follows.get(stream)!.close()
  await t.waitFor(() => assert.ok(d.events.slice(from).some(event => event.type === "live-stream-gap" &&
    decodeRuntimeEvent<Extract<HostEvent, { type: "live-stream-gap" }>>(event.payload).id === id)), { timeout: 10_000 })
}

test("an owner that's off still opens its saved tool image after its conversation's own stream was read again, and has its copy checked once it wakes", async t => {
  const { d, id, path, expected } = await toolImageRead(t)
  d.asleep()
  await t.waitFor(() => assert.ok(d.router.summaries().find(row => row.session.id === id)?.quietSince))
  // Its stream was read again meanwhile: what this desktop holds may have missed something the owner said.
  await rereadStream(t, d, id)
  // Only this desktop's bookkeeping changed, not what the owner said: what it answered before still opens.
  assert.equal((await d.bridge.readLiveFile(id, imageReference(path), "preview")).previewUrl, expected)
  const from = d.calls.length
  // The owner waking is a change of the listing's own, which keeps that mark until the copy is checked.
  await d.online()
  await t.waitFor(() => assert.ok(d.calls.slice(from).some((channel, index) => channel === "mako:live-read" && d.ids[from + index] === id)), { timeout: 30_000 })
})

test("a conversation's repair mark goes once its owner says something new, so a restart doesn't read its copy again", async t => {
  // A window opened it, which follows its stream.
  const { d, id } = await toolImageRead(t)
  /** What the owner was asked for this conversation since `from`. */
  const reads = (from: number) => d.calls.slice(from).filter((channel, index) => channel === "mako:live-read" && d.ids[from + index] === id).length
  let from = d.calls.length
  // Each step past the next refresh (an injected clock), so the head it asks for goes at once.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 11_000 })
  await rereadStream(t, d, id)
  await t.waitFor(() => assert.ok(reads(from) >= 1), { timeout: 10_000 })
  // The owner says something new: the copy is read for it, and what this desktop marked has nothing left to check.
  from = d.calls.length
  t.mock.timers.setTime(Date.now() + 11_000)
  const later = new Date().toISOString()
  const changed = { ...d.row, activityAt: later, changedAt: later }
  d.state.rows = d.state.rows.map(row => row.conversation === id ? changed : row)
  d.change({ type: "sessions-listed", sessions: [changed] })
  await t.waitFor(() => assert.ok(reads(from) >= 1), { timeout: 10_000 })
  await new Promise(resolve => setTimeout(resolve, 500))
  from = d.calls.length
  await d.restart()
  await new Promise(resolve => setTimeout(resolve, 3_000))
  assert.equal(reads(from), 0)
})

test("an owner that's off still opens and shows its saved tool image after a rollback to a build that kept no listed revision", async t => {
  for (const listed of [null, "an owner revision from before"]) {
    // An older build saved or updated the copy without the owner's revision kept apart; this one opened it again after.
    const { id, path, expected, shown, image, d } = await offlineAfterRepair(t, async d => {
      const db = new DatabaseSync(join(d.root, d.windows, "peer-reading.db"))
      try { db.prepare("UPDATE copies SET listed=?").run(listed) }
      finally { db.close() }
      // Opened again by this build, which captures its newest page afresh.
      await d.offline()
      // A copy saved with none is taken as the owner's at once, so a repair while it's off leaves its files too. One an
      // older build updated past its listed revision holds only while nothing is repaired, until the owner's next read.
      if (listed === null) await repaired(t, d)
    })
    assert.deepEqual(await shown(), image, `the saved page shows the image (listed ${listed})`)
    assert.equal((await d.bridge.readLiveFile(id, imageReference(path), "preview")).previewUrl, expected)
  }
})

for (const unwritable of ["its copies", "its copies or its withdrawals"]) test(`a reading store that can't write ${unwritable} still lets the account's Threads be listed`, async t => {
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  const disabled: HostLogFields[] = []
  t.after(followHostLog(line => {
    if (line.message.startsWith("Disabled the local reading cache")) disabled.push(line.fields ?? {})
  }))
  const folder = join(d.root, d.windows)
  const files = ["peer-reading.db", ...unwritable.includes("withdrawals") ? ["peer-withdrawals.db"] : []]
    .flatMap(name => ["", "-wal", "-shm", "-journal"].map(end => join(folder, name + end)))
  // The owner goes off and this desktop starts again with files it can only read; `offline` waits for the listing.
  await d.offline(undefined, () => { for (const file of files) if (existsSync(file)) chmodSync(file, 0o444) })
  // The listing's account and its Threads ask nothing to be withdrawn, so neither file is written, and maintenance
  // waits for the file: its copies still open.
  assert.deepEqual(disabled, [])
  assert.ok((await d.bridge.liveSnapshot(id))?.copy, "its saved copy still opens")
})

for (const held of ["read-only", "busy"] as const) test(`a reading store an older build wrote that's ${held} on the first open after an upgrade leaves the desktop listing with its cache closed, saying why`, async t => {
  const d = await pair(t, 0)
  await d.filled()
  const opens: Array<HostLogFields & { level: string }> = []
  t.after(followHostLog(line => {
    if (line.message.startsWith("Could not open the local reading cache")) opens.push({ ...line.fields, level: line.level })
  }))
  const file = join(d.root, d.windows, "peer-reading.db")
  let holder: DatabaseSync | undefined
  t.after(() => holder?.close())
  // An older build kept no owner's revision, which this one must add before it reads a copy.
  await d.offline(undefined, () => {
    const db = new DatabaseSync(file)
    try { db.exec("DROP INDEX unlisted; ALTER TABLE copies DROP COLUMN listed; PRAGMA wal_checkpoint(TRUNCATE)") }
    finally { db.close() }
    if (held === "read-only") for (const each of [file, `${file}-wal`, `${file}-shm`]) { if (existsSync(each)) chmodSync(each, 0o444) }
    else {
      holder = new DatabaseSync(file)
      holder.exec("BEGIN IMMEDIATE")
    }
  })
  // It waits for the file, so it's said as information, not as a warning.
  assert.deepEqual(opens.map(({ level, outcome, why }) => ({ level, outcome, why })), [{ level: "info", outcome: "held", why: held }])
})

test("an owner back after the listing was repaired while it was off has its copy checked again, once", async t => {
  const { d, id } = await offlineAfterRepair(t)
  // What the owner was asked for this conversation since `from`.
  const reads = (from: number) => d.calls.slice(from).filter((channel, index) => channel === "mako:live-read" && d.ids[from + index] === id).length
  const from = d.calls.length
  await d.online()
  // The repair may have missed what the owner said: its copy is checked with it, as one newest read.
  await t.waitFor(() => assert.ok(reads(from) >= 1), { timeout: 10_000 })
  // Past the next refresh (an injected clock), the owner sleeps and wakes again, which asks for its head: the copy it
  // has now stands for what the owner said, so it isn't read again.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 11_000 })
  d.change({ type: "device-quiet", deviceId: d.mac, since: new Date().toISOString(), why: "sleep" })
  await t.waitFor(() => assert.ok(d.router.summaries().find(row => row.session.id === id)?.quietSince))
  d.change({ type: "device-quiet", deviceId: d.mac, since: null })
  await t.waitFor(() => assert.ok(!d.router.summaries().find(row => row.session.id === id)?.quietSince))
  await new Promise(resolve => setTimeout(resolve, 1_500))
  assert.equal(reads(from), 1)
})

test("an owner that's off no longer opens its saved tool image once the listing says its conversation changed", async t => {
  const { d, id, path } = await offlineAfterRepair(t)
  // What the owner said changed (a later turn, as the account lists it) can rule out the file it answered before.
  const later = new Date().toISOString()
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, activityAt: later, changedAt: later }] })
  await t.waitFor(() => assert.rejects(d.bridge.readLiveFile(id, imageReference(path), "preview"), /isn’t saved here/))
})

test("an owner that's off still shows its saved tool images on older history pages after the listing is repaired", async t => {
  const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#7d3c5a" } }).jpeg().toBuffer()
  const paths: string[] = []
  const d = await pair(t, 1, { harness: "claude", publishOutputs: async (_, row, root, blocks, snapshot) => {
    blocks.length = 0
    const entries: LiveSnapshot["blocks"] = []
    for (let i = 0; i < 583; i++) {
      if (i >= 370 && i < 373) {
        const bytes = Buffer.concat([jpeg], 4000 + i)
        const { entry, attachment, path } = toolImage(root, bytes)
        paths.push(path)
        blocks.push(entry)
        entries.push({ ...entry, attachments: [{ ...attachment, source: { kind: "inline", data: bytes.toString("base64") } }] })
      } else {
        const event = { type: "event" as const, id: String(i), label: "Step " + i }
        entries.push(event)
        blocks.push(event)
      }
    }
    snapshot.baseCoveredBlocks = blocks.length
    snapshot.baseLiveStart = 0
    snapshot.base = mergedBase({ ref: { harness: "claude", nativeId: "session", path: "fixture" },
      start: 0, total: entries.length, hasEarlier: false, entries }, blocks, blocks.length, 0).base
    const writer = new LiveJournal(join(root, "conversations"), row.conversation)
    try { writer.commit(snapshot) } finally { writer.close() }
  } })
  const id = d.row.conversation
  /** Every page of the history, newest first then each older one, as a window scrolls back through it. */
  const read = async () => {
    const first = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
    assert.ok(first.history)
    const all = [...first.base?.entries ?? []]
    for (let before = first.history.before; before;) {
      const page = await readHistoryParts<LiveHistoryPage>({ kind: "earlier", token: first.history.token, before }, part => d.bridge.liveRead(id, part))
      all.unshift(...page.base?.entries ?? [])
      before = page.history.before
    }
    return turnMedia(all, "claude").map(item => item.path)
  }
  await read()
  await d.filled(10)
  for (const path of paths) assert.equal((await d.bridge.readLiveFile(id, path, "preview")).generatedSha256, assetDigest(path))
  await d.offline()
  assert.deepEqual(await read(), paths.map(imageReference))
  // Once the repair is over, the pages must still show the images they showed.
  await repaired(t, d)
  assert.deepEqual(await read(), paths.map(imageReference))
})

test("a desktop sees journal images inside a refreshed native history and its offline pages", async t => {
  const jpeg = await sharp({ create: { width: 480, height: 300, channels: 3, background: "#326678" } }).jpeg().toBuffer()
  const paths: string[] = []
  const entries: LiveSnapshot["blocks"] = []
  const d = await pair(t, 1, { harness: "claude", publishOutputs: async (_, row, root, blocks, snapshot) => {
    blocks.length = 0
    for (let i = 0; i < 583; i++) {
      if (i % 3 === 0 || i < 15) blocks.push({ type: "event", label: "Progress" })
      if (i >= 370 && i < 375) {
        const bytes = Buffer.concat([jpeg], 63000 + (i - 370) * 17000)
        const { entry, attachment, path } = toolImage(root, bytes)
        paths.push(path)
        blocks.push(entry)
        entries.push({ ...entry, attachments: [{ ...attachment, source: { kind: "inline", data: bytes.toString("base64") } }] })
      } else {
        const event = { type: "event" as const, id: String(i), label: "Step " + i }
        entries.push(event)
        blocks.push(event)
      }
    }
    assert.equal(blocks.length, 788)
    snapshot.baseCoveredBlocks = blocks.length
    snapshot.baseLiveStart = 0
    snapshot.base = mergedBase({ ref: { harness: "claude", nativeId: "session", path: "fixture" },
      start: 0, total: entries.length, hasEarlier: false, entries }, blocks, blocks.length, 0).base
    const writer = new LiveJournal(join(root, "conversations"), row.conversation)
    try { writer.commit(snapshot) } finally { writer.close() }
  } })
  const id = d.row.conversation
  const read = async () => {
    const first = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
    assert.ok(first.history)
    const token = first.history.token
    let before = first.history.before
    const all = [...first.base?.entries ?? []]
    while (before) {
      const input = { kind: "earlier" as const, token, before }
      const page = await readHistoryParts<LiveHistoryPage>(input, part => d.bridge.liveRead(id, part))
      all.unshift(...page.base?.entries ?? [])
      before = page.history.before
    }
    return all
  }
  const began = performance.now()
  const live = await read()
  const ms = performance.now() - began
  const media = turnMedia(live, "claude")
  assert.equal(live.length, 583)
  assert.deepEqual(media.map(item => item.path), paths)
  assert.ok(!JSON.stringify(live).includes(jpeg.toString("base64").slice(0, 128)))
  assert.ok(entries.some(entry => entry.type === "tool" && entry.attachments?.[0]?.source.kind === "inline"))
  await d.filled(10)
  d.state.cold = true
  for (const path of paths) {
    assert.ok(d.reader.imageRow(id, path)! > 400)
    assert.equal((await d.bridge.readLiveFile(id, path, "preview")).generatedSha256, assetDigest(path))
  }
  await d.offline()
  const calls = d.calls.length
  const saved = turnMedia(await read(), "claude")
  assert.deepEqual(saved.map(item => item.path), paths.map(imageReference))
  for (const item of saved) assert.ok((await d.bridge.readLiveFile(id, item.path!)).previewUrl)
  assert.equal(d.calls.length, calls)
  t.diagnostic(JSON.stringify({ ms, saved: saved.length, calls: d.calls.length - calls }))
})

test("a previously paged tool image rechecks one old journal row, never treating its position as a grant", async t => {
  const d = await pair(t)
  const { root, snapshot, read } = await d.output()
  const id = d.row.conversation
  const folder = join(root, "conversations")
  const { entry, path } = toolImage(root, Buffer.from("ffd8ffe000104a464946", "hex"))
  snapshot.blocks = [entry, ...Array.from({ length: 160 }, (_, i) => ({ type: "text" as const, text: String(i) }))]
  const writer = new LiveJournal(folder, id)
  try { writer.commit(snapshot) } finally { writer.close() }
  d.state.cold = true
  const lookup = () => withHostClient("gateway:desktop:fixture", () => read(id, path, "preview"))
  assert.ok((await lookup()).withheld, "no walk back to a row the peer hasn't seen")
  const journal = ColdJournal.open(folder, id)
  assert.ok(journal)
  const reader = d.reader
  reader.released(id)
  try {
    const first = withHostClient("gateway:desktop:fixture", () =>
      reader.capture(journal.snapshot, undefined, { journal, snapshot: journal.snapshot, still: () => true }))
    assert.ok(first.history)
    const token = first.history.token
    assert.equal(reader.imageRow(id, path), undefined)
    await withHostClient("gateway:desktop:fixture", () => reader.read(id, {
      kind: "range", token, from: { blocks: 0, base: 0 }, to: { blocks: 1, base: 0 },
    }, unexpected))
    const index = reader.imageRow(id, path)
    assert.equal(index, 0)
    assert.ok((await lookup()).previewUrl)
    assert.equal(toolImageMime(folder, id, path, index, [{ type: "text", text: path }]), undefined)
  } finally {
    reader.released(id)
  }
})

test("the person's browser or phone reads a page's tool picture and answer picture as a desktop does; a shared page's viewer reads neither", async t => {
  const d = await pair(t)
  const { root, snapshot, read } = await d.output()
  const id = d.row.conversation
  const folder = join(root, "conversations")
  const { entry, path } = toolImage(root, Buffer.from("ffd8ffe000104a464946", "hex"))
  const shot = join(root, "shots", "web.png")
  await mkdir(dirname(shot), { recursive: true })
  await writeFile(shot, await sharp({ create: { width: 32, height: 24, channels: 3, background: "#aa6633" } }).png().toBuffer())
  const answer = { type: "text" as const, id: "web-answer", text: `Here: ![shot](${shot})`, at: Date.now() }
  snapshot.blocks = [entry, answer, ...Array.from({ length: 160 }, (_, i) => ({ type: "text" as const, text: String(i) }))]
  const writer = new LiveJournal(folder, id)
  try { writer.commit(snapshot) } finally { writer.close() }
  d.state.cold = true
  const phone = `gateway:web:${randomUUID()}`
  const viewer = "gateway:web:share-0123456789abcdef"
  const lookup = (client: string) => withHostClient(client, () => read(id, path, "preview"))
  assert.ok((await lookup(phone)).withheld, "no picture before a page names it")
  const journal = ColdJournal.open(folder, id)
  assert.ok(journal)
  const reader = d.reader
  reader.released(id)
  // Closed before the pair's folder goes: Windows won't remove an open database.
  const media = new TurnMedia(join(root, "web-media"), () => Date.now())
  const conversations = new ConversationMedia(media, async () => ({ harness: "claude", entries: snapshot.blocks.slice(100) }), (conversation) => reader.servedAnswers(conversation))
  const page = (client: string, token: string) => withHostClient(client, () => reader.read(id, {
    kind: "range", token, from: { blocks: 0, base: 0 }, to: { blocks: 2, base: 0 },
  }, unexpected))
  try {
    const first = withHostClient(phone, () => reader.capture(journal.snapshot, undefined, { journal, snapshot: journal.snapshot, still: () => true }))
    assert.ok(first.history)
    // A shared page's viewer reads the page, and it names nothing: whoever has the link isn't the person.
    await page(viewer, first.history.token)
    assert.equal(reader.imageRow(id, path), undefined)
    assert.deepEqual(reader.servedAnswers(id), [])
    await page(phone, first.history.token)
    assert.equal(reader.imageRow(id, path), 0, "the phone's page names the tool's picture")
    const drawn = await lookup(phone)
    assert.ok(drawn.previewUrl && !drawn.withheld, "and the phone reads it, checked against its bytes")
    assert.ok((await lookup(viewer)).withheld, "a shared page's viewer doesn't, though the page named it")
    assert.ok((await withHostClient(phone, () => read(id, join(root, "project", "notes.md")))).withheld, "nor does the phone reach anything else a desktop's grant does")
    const [kept] = await conversations.confirm(id, [{ callId: "answer:web-answer", path: shot }])
    assert.ok(kept?.kind === "kept", "the answer's picture on that page is kept for it")
    assert.equal(await conversations.kept(id, kept.media.file), true)
  } finally {
    reader.released(id)
    media.close()
  }
})

test("a picture an earlier page's answer links is named once a peer reads that page, and is kept for it then", async t => {
  const d = await pair(t)
  const { root, snapshot } = await d.output()
  const id = d.row.conversation
  const folder = join(root, "conversations")
  const shot = join(root, "shots", "old.png")
  await mkdir(dirname(shot), { recursive: true })
  await writeFile(shot, await sharp({ create: { width: 64, height: 48, channels: 3, background: "#3366aa" } }).png().toBuffer())
  const linked = shot.replaceAll("\\", "/")
  const answer = { type: "text" as const, id: "old-answer", text: `The close-up is at ${linked}, as before.`, at: Date.now() }
  snapshot.blocks = [answer, ...Array.from({ length: 160 }, (_, i) => ({ type: "text" as const, text: String(i) }))]
  const writer = new LiveJournal(folder, id)
  try { writer.commit(snapshot) } finally { writer.close() }
  const journal = ColdJournal.open(folder, id)
  assert.ok(journal)
  const reader = d.reader
  reader.released(id)
  // Closed before the pair's folder goes: Windows won't remove an open database.
  const media = new TurnMedia(join(root, "answer-media"), () => Date.now())
  // The history in memory holds only the newest page: the answer is there only as a peer reads its page.
  const conversations = new ConversationMedia(media, async () => ({ harness: "claude", entries: snapshot.blocks.slice(100) }), (conversation) => reader.servedAnswers(conversation))
  const asked = [{ callId: "answer:old-answer", path: shot }]
  try {
    const first = withHostClient("gateway:desktop:fixture", () =>
      reader.capture(journal.snapshot, undefined, { journal, snapshot: journal.snapshot, still: () => true }))
    assert.ok(first.history)
    const token = first.history.token
    assert.deepEqual(reader.servedAnswers(id), [], "nothing is named ahead of the page")
    assert.deepEqual(await conversations.confirm(id, asked), [{ kind: "dropped", reason: NOT_THIS_CONVERSATIONS }])
    // This Mac's own window reading the page names nothing for another device.
    await withHostClient("window", () => reader.read(id, { kind: "range", token, from: { blocks: 0, base: 0 }, to: { blocks: 1, base: 0 } }, unexpected))
    assert.deepEqual(reader.servedAnswers(id), [])
    await withHostClient("gateway:desktop:fixture", () => reader.read(id, {
      kind: "range", token, from: { blocks: 0, base: 0 }, to: { blocks: 1, base: 0 },
    }, unexpected))
    assert.deepEqual(reader.servedAnswers(id).map(({ id, paths }) => ({ id, paths })), [{ id: "old-answer", paths: [linked] }])
    const [kept] = await conversations.confirm(id, asked)
    assert.ok(kept?.kind === "kept" && kept.media.file !== shot, "kept as Mako's copy once its page is read")
    assert.equal(await conversations.kept(id, kept.media.file), true, "and that copy is the conversation's to read")
    assert.deepEqual(await conversations.confirm("another", asked), [{ kind: "dropped", reason: NOT_THIS_CONVERSATIONS }], "never another conversation's")
  } finally {
    reader.released(id)
    media.close()
  }
})

// Keep the exact recorded path and bytes. Windows allows a directory junction without Developer Mode.
async function withLinkedEvidence(path: string, check: () => Promise<void>) {
  const windows = process.platform === "win32"
  const original = windows ? dirname(path) : path
  const saved = original + "-saved"
  await rename(original, saved)
  await symlink(saved, original, windows ? "junction" : "file")
  try {
    assert.notEqual(await realpath(path), path)
    await check()
  } finally {
    await unlink(original)
    await rename(saved, original)
  }
}

test("only verified inline tool results can leave their conversation", async t => {
  const d = await pair(t)
  const { root, snapshot, read, artifacts } = await d.output()
  const id = d.row.conversation
  const bytes = Buffer.from("ffd8ffe000104a464946", "hex")
  const { assets, entry, path, attachment } = toolImage(root, bytes)
  const native = { ...entry, attachments: [{ ...attachment, source: { kind: "inline" as const, data: bytes.toString("base64") } }] }
  for (const unrelated of [
    { ...entry, id: "other" }, { ...entry, status: "failed" }, { ...entry, unfinished: true as const },
    { ...entry, attachments: [{ ...attachment, mimeType: "image/png" }] },
    { ...entry, attachments: [{ ...attachment, source: { kind: "file" as const, path, originalPath: path } }] },
    { ...entry, attachments: [attachment, attachment] },
    { ...toolImage(root, Buffer.concat([bytes, bytes])).entry, id: entry.id },
  ]) assert.equal(retainedPreview(native, unrelated), native)
  const lookup = (file = path) => withHostClient("gateway:desktop:fixture", () => read(id, file, "preview"))
  snapshot.blocks.push({ type: "text", text: `![](${path})` }, { type: "tool", status: "completed", id: "guess", input: path, output: path })
  assert.ok((await lookup()).withheld)
  snapshot.blocks.push(...reduceLiveUpdates([], assets.prepare({ kind: "tool", title: "By name", id: "guess2", status: "completed", attachments: [attachment] })))
  assert.ok((await lookup()).withheld)
  snapshot.blocks.push({ ...entry, status: "refused" }, { ...entry, attachments: [{ ...attachment, mimeType: "image/png" }] })
  assert.ok((await lookup()).withheld)
  snapshot.blocks.pop()
  snapshot.blocks.push(entry)
  assert.ok((await lookup()).previewUrl)
  // The person's browser reads it as a desktop does; a shared page's viewer, whoever has the link, doesn't.
  assert.ok((await withHostClient("gateway:web:fixture", () => read(id, path, "preview"))).previewUrl)
  assert.ok((await withHostClient("gateway:web:share-fixture", () => read(id, path))).withheld)
  assert.ok((await lookup(path.replace("assets", "assets/../assets"))).withheld)
  const large = toolImage(root, Buffer.concat([bytes, Buffer.alloc(256 * 1024)]))
  snapshot.blocks.push(large.entry)
  assert.ok((await lookup(large.path)).withheld)
  const other = join(root, "unrelated")
  await link(path, other)
  assert.ok((await lookup()).withheld)
  await unlink(other)
  await withLinkedEvidence(path, async () => assert.ok((await lookup()).withheld))
  await writeFile(path, Buffer.concat([bytes, bytes]))
  assert.ok((await lookup()).withheld)
  await writeFile(path, bytes)
  const reading = withHostClient("gateway:desktop:fixture", () => artifacts.lookup(id, path, "preview")!())
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  await assert.rejects(reading, /no longer shared/)
  await assert.rejects(lookup(), /no longer shared/)
})

test("free desktop opens unread parent, second Session and overflow Fin offline after restart", async (t) => {
  const d = await pair(t, 132)
  const end = d.agents.at(-1)!.child
  await d.filled()
  assert.ok(d.operations.every(op => op.passive))
  assert.deepEqual([...new Set(d.calls)], ["mako:live-read"])
  assert.equal(d.watched.size, 0)
  t.diagnostic(JSON.stringify({ elapsed: Date.now() - d.now, calls: d.calls.length, bytes: d.state.bytes, failures: d.state.failures }))
  await d.offline()
  const id = d.row.conversation
  const thread = d.row.thread
  const source = () => overviewSource(acpStore.get(), thread, id)
  listLive(d.router.summaries())
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    apexViewStore.set({ open: null })
    unlistLive([id, d.sibling.conversation, end.conversation])
  })
  assert.equal(apexOnScreen(acpStore.get(), id), thread)
  assert.deepEqual(source(), { remote: true, rows: 132, action: undefined, capped: false })
  const parent = acpStore.get().conversations[id]!
  assert.deepEqual(continueNoticeChoice(parent.cloudContinue!, parent.fins, parent.children?.total),
    { refusal: "open-fins", tree: { kind: "open-fins", open: 132 } })
  assert.equal(continueNoticeChoice(parent.cloudContinue!, d.row.fins, 100).tree, undefined)
  const offered = overviewChildren(acpStore.get(), thread)
  const last = offered.at(-1)!
  assert.equal(last.child?.name, "Reader 131")
  assert.equal(last.child?.conversation, undefined)
  assert.ok(!last.stoppable)
  openFinInApex(thread, "Parent", last)
  await t.waitFor(() => assert.ok(acpStore.get().conversations[end.conversation]?.copy))
  assert.equal(acpStore.get().activeKey, end.conversation)
  assert.equal(acpStore.get().conversations[end.conversation]?.sessionId, end.session)
  apexViewStore.set({ open: null })
  for (const id of [d.row.conversation, d.sibling.conversation, end.conversation]) {
    const snapshot = await d.bridge.liveSnapshot(id)
    assert.ok(snapshot?.copy)
    if (id === end.conversation) assert.deepEqual(snapshot.parent, { thread: d.row.thread, session: d.row.session })
    if (id === d.sibling.conversation) assert.equal(snapshot.order, 0)
    if (id === d.row.conversation) {
      assert.deepEqual(snapshot.fins?.slice(0, 100), d.row.fins)
      assert.equal(snapshot.children?.total, 132)
      assert.equal(snapshot.session.cwd, "")
      applyLiveSnapshot(snapshot, undefined, undefined, true)
      assert.equal(apexOnScreen(acpStore.get(), id), thread)
      assert.deepEqual(source(), { remote: true, rows: 132, action: undefined, capped: false })
    }
    assert.equal(snapshot.base?.entries[0]?.id, "answer")
    assert.ok(JSON.stringify(snapshot.base?.entries).includes("first" + id))
  }
  assert.equal(d.operations.length, 134)
  const samples = []
  for (let i = 0; i < 100; i++) {
    const begin = performance.now()
    const child = d.agents[i % 2 ? 0 : 131]!.child
    assert.equal((await d.bridge.remoteFin(d.row.conversation, child.thread))?.sessionId, child.session)
    assert.ok((await d.bridge.liveSnapshot(child.conversation))?.copy)
    samples.push(performance.now() - begin)
  }
  samples.sort((a, b) => a - b)
  t.diagnostic(JSON.stringify({ switches: samples.length, p50: samples[49], p95: samples[94], additionalCalls: d.operations.length - 134 }))
  assert.equal(d.operations.length, 134)
  assert.equal(d.state.failures, 0)
  await d.online()
  const live = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  assert.equal(live.nativeAgents?.agents.length, 132)
  applyLiveSnapshot(live, undefined, undefined, true)
  assert.deepEqual(source(), { remote: true, rows: 132, action: id, capped: false })
  assert.equal(d.calls.filter(channel => channel === "mako:live-fin").length, 0)
})

test("a nested copy requires every ancestor and never accepts a send", async t => {
  const d = await pair(t, 1, { smallTree: true })
  await d.filled(6)
  const direct = d.agents[0].child
  const nested = d.nested[0].child
  assert.equal((await d.bridge.remoteFin(d.row.conversation, direct.thread))?.sessionId, direct.session)
  assert.equal((await d.bridge.remoteFin(direct.conversation, nested.thread))?.sessionId, nested.session)
  assert.ok((await d.bridge.liveSnapshot(nested.conversation))?.copy)
  await assert.rejects(d.bridge.livePrompt(nested.conversation, randomUUID(), "unsent", []), /no longer shared/)
  assert.equal(d.prompts.length, 0)
})

test("a recent nested Fin survives an expired ancestor without renewing its transcript", async t => {
  const d = await pair(t, 3, { smallTree: true, oldChildren: true })
  const ancestor = d.agents.at(-1)!.child
  assert.equal(ancestor.state?.kind, "idle")
  await d.filled(7)
  assert.ok(!d.saved().some(body => body.includes(ancestor.conversation)))
  const nested = d.nested[0].child
  assert.equal(d.ids.length, 8)
  const view = d.published.get(nested.conversation)!
  d.published.set(nested.conversation, { ...view, revision: view.revision + 1, blocks: [{ type: "text", text: "edited nested reply" }] })
  d.state.rows = [{ ...d.row, listedAt: new Date(d.now).toISOString() }, d.sibling]
  await d.restart()
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("edited nested reply"))), { timeout: 4000 })
  await d.filled(7)
  assert.ok(!d.saved().some(body => body.includes(ancestor.conversation)))
  const calls = d.ids.length
  await d.offline()
  assert.equal((await d.bridge.remoteFin(d.row.conversation, ancestor.thread))?.sessionId, ancestor.session)
  assert.equal((await d.bridge.remoteFin(ancestor.conversation, nested.thread))?.sessionId, nested.session)
  const latest = await d.bridge.liveSnapshot(nested.conversation)
  assert.ok(latest?.copy)
  assert.ok(JSON.stringify(latest.base?.entries).includes("edited nested reply"))
  assert.equal(d.ids.length, calls)
  d.state.account = "other"
  await d.restart()
  assert.deepEqual(d.saved(), [])
  assert.equal(d.router.has(nested.conversation), false)
})

for (const reason of ["denied", "moved"] as const) test(`a ${reason} ancestor retires its subtree during an owner read`, async t => {
  const d = await pair(t, 1, { smallTree: true })
  const direct = d.agents[0].child
  const middle = d.nested[0].child
  const leaf = d.third[0].child
  d.state.before = async id => {
    if (id !== leaf.conversation) return
    if (reason === "denied") d.treePublication.sessions.delete(direct.session)
    else d.parents.get(middle.thread)!.parentSession = randomUUID()
  }
  await t.waitFor(() => assert.equal(d.state.failures, 1), { timeout: 4000 })
  await d.filled(2)
  await d.offline()
  assert.deepEqual(d.ids.filter(id => id === leaf.conversation), [leaf.conversation])
  assert.ok(!d.saved().some(body => body.includes(direct.conversation) || body.includes(middle.conversation)))
  assert.equal(d.router.has(leaf.conversation), false)
})

test("an independently listed ancestor retires open descendants and saved routes under a pinned reader", async t => {
  const d = await pair(t, 1, { smallTree: true })
  await d.filled(6)
  await d.offline()
  const direct = d.agents[0].child
  const middle = d.nested[0].child
  const leaf = d.third[0].child
  await d.bridge.remoteFin(d.row.conversation, direct.thread)
  await d.bridge.remoteFin(direct.conversation, middle.thread)
  await d.bridge.remoteFin(middle.conversation, leaf.thread)
  assert.ok((await d.bridge.liveSnapshot(leaf.conversation))?.copy)
  const collision: ListedSession = { ...d.row, session: randomUUID(), thread: randomUUID(),
    conversation: middle.conversation, fins: undefined, runsOn: { kind: "device", deviceId: randomUUID() } }
  d.state.rows = [...d.state.rows, collision]
  const reader = new DatabaseSync(join(d.root, d.windows, "peer-reading.db"), { readOnly: true })
  try {
    reader.exec("PRAGMA query_only=ON; BEGIN; SELECT * FROM copies LIMIT 1")
    d.change({ type: "sessions-listed", sessions: [collision] })
    assert.equal(d.router.has(leaf.conversation), false)
  } finally { reader.close() }
  assert.ok(!d.saved().some(body => body.includes(leaf.conversation)))
  assert.equal(await d.bridge.remoteFin(direct.conversation, middle.thread), null)
  await d.restart()
  assert.ok(!(await d.routes()).includes(leaf.conversation))
})

test("a large cold parent proves direct and nested Fins through depth three", async t => {
  const d = await pair(t, 158, { largeTree: true })
  const parent = d.row.conversation
  const overflow = d.agents.at(-1)!.child
  assert.equal(new Set(d.row.fins?.map(fin => fin.thread)).size, 100)
  const bytes = Buffer.byteLength(JSON.stringify({ ...d.page(d.row), nativeAgents: { agents: d.agents, limited: false } }))
  assert.ok(bytes > 2 * 1024 * 1024)
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("part-4"))))
  const start = performance.now()
  const preview = await readHistoryParts<LiveSnapshot>({ kind: "snapshot", opening: true }, part => d.bridge.liveRead(parent, part))
  const previewMs = performance.now() - start
  assert.ok(preview.copy?.preview)
  assert.equal(preview.base?.entries.length, 5)
  assert.equal(d.ids.filter(id => id === parent).length, 1)
  await d.filled(207)
  t.diagnostic(JSON.stringify({ bytes, previewMs, wireBytes: d.state.bytes, saved: d.saved().length, failures: d.state.failures }))
  assert.equal(d.state.failures, 0)
  assert.equal(d.state.coldReads, 1)
  assert.equal(d.ids.length, 207)
  assert.ok(d.operations.every(op => op.passive && op.op === "host.live-read"))
  await d.offline()
  const routes = await d.routes()
  assert.equal(d.listedFins(), 158)
  const offline = await d.bridge.liveSnapshot(parent)
  assert.ok(offline?.copy)
  assert.equal(offline.base?.entries.length, 5)
  assert.equal((await d.bridge.remoteFin(parent, overflow.thread))?.sessionId, overflow.session)
  const branch = await d.bridge.liveSnapshot(overflow.conversation)
  assert.ok(branch?.copy)
  assert.equal(branch.fins?.length, 45)
  for (const { child } of d.agents) assert.ok(routes.includes(child.conversation))
  for (const { child } of [...d.nested, ...d.third]) assert.ok(routes.includes(child.conversation))
  const middle = d.nested.at(-1)!.child
  const leaf = d.third.at(-1)!.child
  for (let i = 0; i < 10; i++) {
    assert.equal((await d.bridge.remoteFin(overflow.conversation, middle.thread))?.sessionId, middle.session)
    const saved = await d.bridge.liveSnapshot(middle.conversation)
    assert.ok(saved?.copy)
    assert.equal(saved.fins?.length, 2)
    assert.equal((await d.bridge.remoteFin(middle.conversation, leaf.thread))?.sessionId, leaf.session)
    assert.ok((await d.bridge.liveSnapshot(leaf.conversation))?.copy)
  }
  assert.equal(await d.bridge.remoteFin(overflow.conversation, leaf.thread), null)
  assert.equal(new Set(d.ids).size, 207)
  assert.equal(d.ids.length, 207)
  d.state.allowed = false
  await d.restart()
  assert.deepEqual(d.saved(), [])
  await assert.rejects(d.bridge.liveSnapshot(parent), /left the account/)
  assert.equal(await d.bridge.remoteFin(parent, overflow.thread), null)
  await t.waitFor(async () => assert.ok(!(await d.routes()).includes(overflow.conversation)), { timeout: 3000 })
})

test("an uncacheable parent entry still fills its direct Fins without saving an empty transcript", async t => {
  const d = await pair(t, 3, { giantEntry: true })
  await d.filled(4)
  await d.offline()
  const parent = d.row.conversation
  await assert.rejects(d.bridge.liveSnapshot(parent), /no copy/)
  for (const { child } of d.agents) {
    assert.equal((await d.bridge.remoteFin(parent, child.thread))?.sessionId, child.session)
    assert.ok((await d.bridge.liveSnapshot(child.conversation))?.copy)
  }
  assert.equal(d.ids.length, 5)
})

test("a mixed roster counts proven missing details without publishing a question, report, path or action", async t => {
  const d = await pair(t, 102, { olderRoster: true })
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes(d.row.conversation))))
  await d.offline()
  const summary = d.router.summaries().find(item => item.session.id === d.row.conversation)!
  assert.equal(summary.fins?.length, 101)
  assert.equal(summary.children?.total, 102)
  assert.deepEqual(continueNoticeChoice(summary.cloudContinue!, summary.fins, summary.children?.total),
    { refusal: "open-fins", tree: undefined })
  assert.deepEqual(summary.fins?.at(-1)?.state, { kind: "blocked", on: "approval", question: "Waiting for approval" })
  assert.doesNotMatch(JSON.stringify(summary) + await d.routes(), /Private decision|Private report|private\/journal/)
  const offered = () => overviewSource(acpStore.get(), d.row.thread, d.row.conversation)
  listLive([summary])
  t.after(() => unlistLive([d.row.conversation]))
  assert.deepEqual(offered(), { remote: true, rows: 101, action: undefined, capped: false })
  assert.equal(d.calls.includes("mako:live-fin"), false)
})

test("the quiet Overview retires overflow on a gap and same-clock replacement", async t => {
  const d = await pair(t, 103)
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes(d.row.conversation))))
  await d.offline()
  const rows = () => d.router.summaries().find(item => item.session.id === d.row.conversation)?.fins?.length
  const listed = d.listedFins
  assert.equal(rows(), 103)
  assert.equal(listed(), 103)
  const pause = Promise.withResolvers<void>()
  d.state.beforeList = () => pause.promise
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  try {
    assert.equal(rows(), 100)
    assert.equal(listed(), 100)
  } finally { pause.resolve() }
  await t.waitFor(() => assert.equal(listed(), 103))
  const changed = { ...d.row, fins: d.row.fins!.map((fin, i) => i ? fin : { ...fin, thread: ThreadIdSchema.parse(randomUUID()) }) }
  d.change({ type: "sessions-listed", sessions: [changed] })
  assert.equal(rows(), 100)
  assert.equal(listed(), 100)
  d.change({ type: "sessions-listed", sessions: [d.row] })
  assert.equal(rows(), 100)
  assert.equal(d.calls.includes("mako:live-fin"), false)
})

test("a cold missing grant withholds overflow until membership returns and revocation removes it again", async t => {
  const d = await pair(t, 101)
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes(d.row.conversation))))
  d.state.devicesUnavailable = true
  await d.offline()
  const calls = d.calls.length
  const last = d.listedFins
  assert.equal(last(), 100)
  d.state.devicesUnavailable = false
  d.notice("linked")
  await t.waitFor(() => assert.equal(last(), 101))
  d.router.revoked(d.mac)
  assert.equal(last(), 100)
  assert.equal(d.calls.length, calls)
})

test("route age hides offline overflow on the quiet desktop even without another listing", async t => {
  const d = await pair(t, 102)
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes(d.row.conversation))))
  // Let the online router cancel its real save timer before installing the offline clock.
  await d.offline(d.row.conversation, () => t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() }))
  const rows = () => d.router.summaries().find(item => item.session.id === d.row.conversation)?.fins?.length
  assert.equal(rows(), 102)
  t.mock.timers.tick(SYNC_WINDOW_MS + 1)
  assert.equal(d.listedFins(), 100)
  assert.equal(rows(), 100)
  await d.offline()
  assert.equal(rows(), 100)
})

test("a restarted owner can refresh a streamed Session before another batch, even with a lower revision", async t => {
  const d = await pair(t, 0)
  const id = d.row.conversation
  const read = () => readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  await d.filled()
  d.state.epoch = "g1.testhost.one"
  d.state.revision = 7
  await read()
  await t.waitFor(() => assert.ok(d.watched.has(id)))
  d.batch(d.state.epoch)
  await t.waitFor(() => assert.ok(d.events.some(event => event.type === "live-batch")))
  d.state.epoch = "g2.testhost.two"
  d.state.revision = 1
  d.state.text = "recovered"
  assert.equal((await read())?.revision, 1)
  await t.waitFor(() => assert.ok(d.saved().some(page => page.includes("recovered"))))
  await d.offline()
  const reopened = await d.bridge.liveSnapshot(id)
  assert.ok(reopened?.copy)
  assert.ok(JSON.stringify(reopened.base?.entries).includes("recovered"))
})

test("a passive head joins the viewer result to the actual gateway operation and owner delivery without a foreground open", async t => {
  const lines: HostLogFields[] = []
  t.after(followHostLog(line => {
    if ((line.scope === "peer-reading" || line.scope === "history") && line.fields) lines.push(line.fields)
  }))
  const calls: string[] = []
  const d = await pair(t, 1, { correlation: id => calls.push(id) })
  await t.waitFor(() => assert.ok(lines.some(line => line.outcome === "saved")))
  assert.equal(d.operations[0]?.passive, true)
  const result = lines.find(line => line.outcome === "saved")!
  assert.equal(result.correlationId, calls[0])
  assert.deepEqual(lines.filter(line => line.correlationId === calls[0]).map(line => line.stage),
    ["dispatched", "owner.read", "owner.delivery", "stored"])
  assert.equal(result.op, d.operations[0]?.op)
  assert.equal(result.trace, lines.find(line => line.stage === "dispatched")?.trace)
  assert.equal(result.pages, 1)
})

test("a lost multipart older page does not block the first selection of its verified head", async t => {
  const d = await pair(t, 1, { largeRequests: true, publishOutputs: async (_, _row, _root, blocks) => {
    blocks.unshift({ type: "text", id: "earlier", text: "x".repeat(300_000) })
  } })
  const id = d.row.conversation
  let interrupted = false
  d.state.before = async key => {
    if (key !== id || interrupted || d.ids.filter(value => value === id).length !== 2) return
    interrupted = true
    // Unfinished pages from other readers evict the pending older part before it arrives.
    const other = d.page(d.sibling)
    other.requests = []
    other.blocks = [{ type: "text", text: "x".repeat(300_000) }]
    other.revision++
    for (let n = 0; n < 8; n++)
      await d.reader.read(other.session.id, { kind: "snapshot", passive: "project" }, async () => other)
  }
  await d.filled()
  await t.waitFor(() => assert.equal(d.state.failures, 1))
  assert.ok(interrupted)
  const start = performance.now()
  const count = d.operations.length
  const bytes = d.state.bytes + d.state.requestBytes
  const first = await readHistoryParts<LiveSnapshot>({ kind: "snapshot", opening: true }, part => d.bridge.liveRead(id, part))
  t.diagnostic(JSON.stringify({ ms: performance.now() - start, calls: d.operations.length - count,
    bytes: d.state.bytes + d.state.requestBytes - bytes, preview: !!first.copy?.preview }))
  assert.ok(first.copy?.preview && first.copy.recovering && first.copy.partial)
  assert.equal(first.base?.entries.length, 1)
  assert.equal(d.operations.length, count)
  await assert.rejects(d.bridge.livePrompt(id, randomUUID(), "Draft", []), /refresh/i)
  assert.equal(d.prompts.length, 0)
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  await assert.rejects(d.bridge.liveRead(id, { kind: "snapshot" }), /shared/)
  await assert.rejects(d.bridge.liveRead(id, { kind: "snapshot", opening: true }), /shared/)
})

test("a foreground selection and joined callers bypass backfill, and the head is reused", async t => {
  const d = await pair(t, 132)
  const selected = d.agents.at(-1)!.child
  const blocked = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const selectedRead = Promise.withResolvers<void>()
  const foreground = Promise.withResolvers<void>()
  d.state.before = async id => {
    if (id === d.sibling.conversation) {
      blocked.resolve()
      await resume.promise
    } else if (id === selected.conversation) {
      selectedRead.resolve()
      await foreground.promise
    }
  }
  await blocked.promise
  const start = performance.now()
  try {
    assert.equal((await d.bridge.remoteFin(d.row.conversation, selected.thread))?.sessionId, selected.session)
    const open = () => d.bridge.liveRead(selected.conversation, { kind: "snapshot" })
    const joined = Promise.all([open(), open()])
    await selectedRead.promise
    foreground.resolve()
    const [one, two] = await joined

    assert.deepEqual(one, two)
    assert.equal(d.ids.filter(id => id === selected.conversation).length, 1)
    t.diagnostic(JSON.stringify({ foregroundMs: performance.now() - start, calls: d.calls.length }))
    await t.waitFor(() => assert.ok(d.saved().some(body => body.includes(selected.conversation))))
    assert.deepEqual(d.calls, ["mako:live-read", "mako:live-read", "mako:live-fin", "mako:live-read"])
  } finally {
    resume.resolve()
    foreground.resolve()
  }
})

function accessNotices(events: RuntimeEvent[]) {
  return events.flatMap(event => event.type === "live-listed"
    ? decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).summaries
        .filter(summary => "readRefusal" in summary)
    : [])
}

for (const harness of registeredHarnessIds()) test(`reading ${harness} online and from disk needs no harness on the viewing desktop`, async t => {
  const d = await pair(t, 0, { harness })
  const { conversation: id, session, thread } = d.row
  const read = () => readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  await d.filled()
  for (const offline of [false, true]) {
    if (offline) await d.offline()
    const listed = d.router.summaries().find(summary => summary.session.id === id)
    assert.ok(listed?.elsewhere && listed.accountListed)
    assert.deepEqual([listed.session.harness, listed.sessionId, listed.threadId], [harness, session, thread])
    const before = d.operations.length
    const opened = await read()
    assert.equal(opened.session.harness, harness)
    assert.equal(!!opened.copy, offline)
    assert.ok(JSON.stringify(offline ? opened.base?.entries : opened.blocks).includes("first" + id))
    assert.deepEqual(d.operations.slice(before).map(call => call.op), offline ? [] : ["host.live-read"])
  }
  assert.deepEqual(d.state.waiting, [])
})

for (const unpublished of ["cold", "known"] as const) test(`a status frame before the first desktop history answer cannot hide a sharing refusal (${unpublished})`, async t => {
  const d = await pair(t, 100, { unpublished })
  const id = d.row.conversation
  assert.equal(d.row.fins?.length, 100)
  assert.equal(d.row.nativeId, undefined)
  const reads = () => d.operations.filter(op => !op.passive).map(op => op.op)
  using disk = new DatabaseSync(join(d.root, d.windows, "peer-reading.db"), { readOnly: true })
  const refusals = () => disk.prepare("SELECT count(*) AS n FROM refusals").get()?.n
  if (unpublished === "known") await t.waitFor(() => assert.equal(refusals(), 2))
  else assert.equal(refusals(), 0)
  const arrived = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.beforeReply = async () => { arrived.resolve(); await release.promise }
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    release.resolve()
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    unlistLive([id, d.sibling.conversation])
  })
  listLive(d.router.summaries())
  acpStore.set({ activeKey: id })
  const cursor = d.events.length
  const result = hydrateLive(id)
  await arrived.promise
  await t.waitFor(() => assert.ok(d.watched.has(id)))
  d.batch(d.state.epoch, true)
  await t.waitFor(() => assert.ok(d.events.some(event => event.type === "live-batch")))
  const event = d.events.find(event => event.type === "live-batch")!
  const { batch } = decodeRuntimeEvent<Extract<HostEvent, { type: "live-batch" }>>(event.payload)
  assert.ok(isCompactBatch(batch))
  applyLiveBatch(batch)
  release.resolve()
  assert.equal(await result, false)
  const held = acpStore.get().conversations[id]
  assert.equal(held?.kind === "live" && held.readRefusal, "sharing")
  assert.equal(held?.hydrated, false)
  assert.equal(d.saved().length, 0)
  assert.deepEqual(accessNotices(d.events.slice(cursor)).map(s => s.readRefusal), unpublished === "cold" ? ["sharing"] : [])
  assert.equal(refusals(), unpublished === "cold" ? 1 : 2)
  applyLiveBatch({ id, epoch: d.state.epoch, revision: d.state.revision, updates: [] })
  assert.deepEqual(reads(), ["host.live-read"])
  d.state.published = true
  const start = d.events.length
  if (unpublished === "cold") {
    d.notice("linked")
    await t.waitFor(() => assert.deepEqual(returnedReaders(d.events.slice(start)), [id]))
  } else {
    d.change({ type: "sessions-listed", sessions: [{ ...d.row, changedAt: new Date().toISOString() }] })
    await t.waitFor(() => assert.ok(accessNotices(d.events.slice(start)).some(item => item.readRefusal === null)), { timeout: 15_000 })
  }
  for (const event of d.events.slice(start)) if (event.type === "live-listed") {
    const listing = decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload)
    listLive(listing.summaries, listing.ownerBack)
  }
  applyLiveBatch(batch)
  await t.waitFor(() => assert.ok(acpStore.get().conversations[id]?.hydrated))
  assert.deepEqual(reads(), ["host.live-read", "host.live-read"])
  const current = acpStore.get().conversations[id]
  assert.ok(current?.kind === "live" && current.hydrated && current.blocks.length)
  assert.equal(current.revision, batch.revision)
  assert.equal(current.readRefusal, undefined)
})

for (const source of ["passive", "another window"]) test(`a refusal from ${source} retires the visible copy without another read`, async t => {
  const d = await pair(t, 0, { queue: true })
  await d.filled()
  const { conversation: id, session } = d.row
  const sibling = d.sibling.conversation
  const waiting = { id: randomUUID(), session, conversation: id, from: randomUUID(), at: d.row.listedAt, text: "Queued" }
  d.state.waiting.push(waiting)
  d.row.project = { folder: "/home/example/store" }
  await d.restart()
  const listed = d.router.summaries().find(item => item.session.id === id)?.rail?.source
  assert.ok(listed)
  const project = () => d.router.projectDevice({ source: listed, folder: "/home/example/store" })
  assert.equal(await project(), d.windows)
  d.state.unreachable = true
  const read = (key: string, client: string) => withHostClient(client, () =>
    readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(key, part)))
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    unlistLive([id, sibling])
  })
  listLive(d.router.summaries())
  for (const key of [id, sibling]) {
    applyLiveSnapshot(await read(key, "reader-a"), undefined, undefined, true)
    assert.ok(acpStore.get().conversations[key]?.base)
  }
  const start = d.events.length
  const notices = () => accessNotices(d.events.slice(start))
  d.state.unreachable = false
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  if (source === "passive") {
    d.change({ type: "sessions-listed", sessions: [{ ...d.row, changedAt: new Date().toISOString() }] })
    await t.waitFor(() => assert.equal(d.saved().length, 1))
  } else await assert.rejects(read(id, "reader-b"), /no longer shared/)
  const calls = d.operations.length
  listLive(notices())
  const held = acpStore.get().conversations[id]
  assert.equal(held?.base, undefined, "window A must release the visible page")
  assert.equal(held?.projection, undefined)
  assert.equal(held?.kind === "live" && held.readRefusal, "sharing")
  await assert.rejects(project(), /no longer shared/)
  assert.ok(acpStore.get().conversations[sibling]?.base)
  assert.equal(d.operations.length, calls)
  assert.deepEqual(d.state.waiting, [waiting])
  await assert.rejects(read(id, "reader-b"), /no longer shared/)
  assert.equal(notices().length, 1, "repeat refusals do not trigger more notices")
  d.hidden.clear()
  await read(id, "reader-b")
  await t.waitFor(() => assert.equal(notices().length, 2))
  assert.equal(await project(), d.windows)
  assert.equal(notices()[1]?.readRefusal, null, "a verified head restores access at the same revision")
  await d.filled()
  assert.deepEqual(d.state.waiting, [waiting])
})


test("a late refusal shared by two windows cannot close a newer successful view", async t => {
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.before = async () => {
    sent.resolve()
    await release.promise
    throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
  }
  const read = (client: string, wide?: true) => withHostClient(client, () => d.bridge.liveRead(id, { kind: "snapshot", wide }))
  const cursor = d.events.length
  const old = Promise.allSettled([read("a"), read("b")])
  await sent.promise
  await t.waitFor(() => assert.ok(d.watched.has(id)))
  d.batch(d.state.epoch, true)
  await t.waitFor(() => assert.ok(d.events.slice(cursor).some(event => event.type === "live-batch")))
  d.state.before = async () => {}
  d.state.text = "newer"
  d.state.revision++
  assert.ok((await read("b", true)).data.includes("newer"))
  release.resolve()
  const replies = await old
  for (const reply of replies) {
    assert.equal(reply.status, "rejected")
    assert.doesNotMatch(String(reply.reason), /no longer shared/)
  }
  assert.equal(accessNotices(d.events.slice(cursor)).length, 0)
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("newer"))))
})

test("idle passive refusals stay silent and an unlisted placement leaves no refusal on disk", async t => {
  const d = await pair(t, 0)
  await d.filled()
  await d.restart()
  const id = d.row.conversation
  const cursor = d.events.length
  using disk = new DatabaseSync(join(d.root, d.windows, "peer-reading.db"), { readOnly: true })
  const count = () => disk.prepare("SELECT count(*) AS n FROM refusals").get()?.n
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  const before = d.operations.length
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, changedAt: new Date().toISOString() }] })
  await t.waitFor(() => assert.equal(count(), 1))
  assert.deepEqual(d.operations.slice(before), [{ op: "host.live-read", passive: true }])
  assert.equal(accessNotices(d.events.slice(cursor)).length, 0)
  assert.equal(d.router.summaries().find(item => item.session.id === id)?.listedRefusal, "sharing")
  d.change({ type: "sessions-unlisted", sessions: [d.row.session] })
  assert.equal(count(), 0)
  d.hidden.clear()
  d.change({ type: "sessions-listed", sessions: [d.row] })
  const relisted = d.router.summaries().find(item => item.session.id === id)
  assert.ok(relisted && !relisted.listedRefusal, "a withdrawn refusal does not survive relisting")
})

test("a later window and a restarted desktop see the exact refusal until a confirmed read", async t => {
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  const read = () => d.bridge.liveRead(id, { kind: "snapshot" })
  const listed = () => d.router.summaries().find(item => item.session.id === id)!
  assert.equal(listed().listedRefusal, undefined)
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  await assert.rejects(read(), /no longer shared/)
  assert.equal(listed().listedRefusal, "sharing")
  assert.equal(d.router.summaries().find(item => item.session.id === d.sibling.conversation)?.listedRefusal, undefined)
  await d.restart()
  const before = d.operations.length
  const first = listed()
  assert.equal(first.listedRefusal, "sharing")
  const activeKey = acpStore.get().activeKey
  acpStore.set({ activeKey: d.sibling.conversation })
  t.after(() => {
    acpStore.set({ activeKey })
    unlistLive([id])
  })
  hydrateLiveSummaries([first], { restore: personNow() })
  const held = () => acpStore.get().conversations[id]
  const closed = held()
  assert.ok(closed?.kind === "live" && closed.readRefusal === "sharing" && !closed.hydrated)
  assert.equal(d.operations.length, before)
  const cursor = d.events.length
  d.hidden.clear()
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, changedAt: new Date().toISOString() }] })
  await t.waitFor(() => assert.equal(accessNotices(d.events.slice(cursor))[0]?.readRefusal, null), { timeout: 15_000 })
  listLive(accessNotices(d.events.slice(cursor)))
  assert.ok(d.operations.slice(before).every(call => call.passive), "an inactive row needs no foreground read")
  assert.equal(listed().listedRefusal, undefined)
  const reopened = held()
  assert.ok(reopened?.kind === "live" && !reopened.readRefusal && !reopened.hydrated)
})

test("a fresh foreground head can clear an old Session's refusal without renewing its history", async t => {
  const d = await pair(t, 0)
  await d.filled()
  t.mock.timers.enable({ apis: ["Date"], now: d.now + SYNC_WINDOW_MS + 60_000 })
  await d.restart()
  await t.waitFor(() => assert.deepEqual(d.saved(), []))
  const id = d.row.conversation
  const start = d.events.length
  const read = () => d.bridge.liveRead(id, { kind: "snapshot" })
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  await assert.rejects(read(), /no longer shared/)
  d.hidden.clear()
  assert.ok((await read()).data.includes("first"))
  assert.deepEqual(accessNotices(d.events.slice(start)).map(s => s.readRefusal), ["sharing", null])
  assert.deepEqual(d.saved(), [])
})

function returnedReaders(events: RuntimeEvent[]) {
  return events.flatMap(event => {
    if (event.type !== "live-listed") return []
    const result = decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload)
    return result.ownerBack ? result.summaries.map(s => s.session.id) : []
  })
}

test("a cold reader keeps only authorized pages on a broken link and rejoins several Threads without sending", async t => {
  const d = await pair(t, 0, { queue: true })
  const many = Array.from({ length: 10 }, () => ({
    ...d.row, conversation: randomUUID(), session: randomUUID(), thread: randomUUID(),
  }))
  d.state.rows.push(...many)
  d.change({ type: "sessions-listed", sessions: d.state.rows })
  await d.filled(12)
  const { conversation: id, session } = d.row
  const message = { id: randomUUID(), session, conversation: id, from: randomUUID(), at: d.row.listedAt, text: "Queued" }
  d.state.waiting.push(message)
  d.state.unreachable = true
  await d.restart()
  const read = (key: string) => readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(key, part))
  const selected = [id, d.sibling.conversation, many[9]!.conversation]
  const saved = await Promise.all(selected.map(read))
  assert.deepEqual(saved.map(s => s.session.id), selected)
  for (const view of saved) {
    assert.ok(view.copy?.recovering)
    assert.ok(JSON.stringify(view.base).includes(view.session.id))
  }
  assert.equal(saved[0]?.requests[0]?.id, message.id)
  const before = d.operations.length
  const part = await d.bridge.liveRead(id, { kind: "detail", token: saved[0]!.history!.token, at: { kind: "base", id: "answer" } })
  assert.ok(part.data.includes("first"))
  assert.equal((await d.bridge.liveRead(id, { kind: "part", record: part.record, offset: 0 })).data, part.data)
  await assert.rejects(d.bridge.livePrompt(id, randomUUID(), "Draft", []), /refresh/i)
  assert.equal(d.operations.length, before, "no owner calls for local details and no live send")
  assert.deepEqual(d.state.waiting, [message])
  d.state.revision++
  d.state.text = "returned"
  d.state.unreachable = false
  const cursor = d.events.length
  d.notice("linked")
  const returned = () => returnedReaders(d.events.slice(cursor))
  await t.waitFor(() => assert.deepEqual(new Set(returned()), new Set(selected)))
  for (const key of selected) {
    const fresh = await read(key)
    assert.equal(fresh.copy, undefined)
    assert.ok(JSON.stringify(fresh.blocks).includes("returned" + key))
  }
  assert.equal(returned().length, selected.length)
  assert.ok(d.operations.every(op => op.op === "host.live-read"))
  assert.deepEqual(d.state.waiting, [message])
})

test("live desktop files use signed reads only after transcript evidence falls short", async t => {
  const d = await pair(t, 1, { snapshot: true })
  const { snapshot } = d
  assert.ok(snapshot)
  await d.filled()
  const output = await d.output()
  const id = d.row.conversation
  const path = join(d.row.folder!, "work")
  const reads = () => d.calls.filter(channel => channel === "mako:peer-workspace").length
  const unsigned = { ...snapshot.project, cwd: d.row.folder!, channel: "mako:read-file", args: ["work"] }
  await withHostClient("gateway:desktop:" + d.windows, () => assert.rejects(snapshot.read(unsigned), /File access denied/))
  await withHostClient("gateway:desktop:", () => assert.rejects(snapshot.read(unsigned), /Check file access/))
  const before = reads()
  assert.match((await d.bridge.readLiveFile(id, path, "preview")).withheld ?? "", /saved copy/)
  const shown = join(d.row.folder!, "shown.png")
  await writeFile(shown, await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer())
  await output.media.show(shown, { conversation: id })
  await rm(shown)
  assert.ok((await d.bridge.readLiveFile(id, shown)).previewUrl)
  assert.equal(reads(), before, "no file access prompt for a preview or a retained gallery image")
  assert.equal((await d.bridge.readLiveFile(id, path)).contents, "dirty")
  assert.equal((await d.bridge.readLiveFile(id, "work")).contents, "dirty")
  assert.match(JSON.stringify(await d.bridge.liveFilesFolders(id, [""])), /work/)
  assert.match(JSON.stringify(await d.bridge.liveFilesFind(id, "work")), /work/)
  assert.ok((await d.bridge.liveFilesGrep(id, "dirty")).total)
  assert.equal(reads(), before + 5)
  // Folders returns while Git is still reading this checkout. The full list waits for status and untracked files.
  const workspace = await d.router.folder(id, d.row.folder!)
  assert.ok(workspace)
  const listing = await workspace.call("mako:list-files", [])
  assert.ok(listing !== "here")
  assert.deepEqual(decodeRuntimeValue(listing.value), [{ path: "new", changed: true }, { path: "work", changed: true }])
  assert.equal(reads(), before + 6)
  snapshot.unpair()
  await assert.rejects(d.bridge.readLiveFile(id, path), /File access denied/)
  await assert.rejects(d.bridge.liveFilesFind(id, "work"), /File access denied/)
  assert.ok((await d.bridge.readLiveFile(id, shown)).previewUrl, "the shared gallery survives unpairing")
})

test("an older owner’s successful Settings reply is a transcript miss on either path style", async t => {
  const cwd = "/Users/someone/Project"
  const d = await pair(t, 1, { checkout: cwd })
  const { artifacts } = await d.output()
  const id = d.row.conversation
  await d.filled()
  t.mock.method(artifacts, "lookup", (_id: string, path: string) => async () => withheldFile(path, PEER_FILES_DENIED))
  const reads = () => d.calls.filter(channel => channel === "mako:peer-workspace").length
  const before = reads()
  for (const path of ["C:\\Users\\someone\\Project\\work", cwd + "-other/work", cwd + "/../work", "~/work"]) {
    assert.match((await d.bridge.readLiveFile(id, path)).withheld ?? "", /outside this Thread’s folders/)
  }
  assert.match((await d.bridge.readLiveFile(id, cwd + "/work", "preview")).withheld ?? "", /saved copy/)
  assert.equal(reads(), before)
  await d.bridge.readLiveFile(id, cwd + "/work")
  assert.equal(reads(), before + 1)
})

test("a scroll cancels queued previews, joined retries survive and an old revision cannot replace the new one", async t => {
  const d = await pair(t)
  const id = d.row.conversation
  listLive(d.router.summaries())
  const started: string[] = []
  const gate = Promise.withResolvers<void>()
  const stale = Promise.withResolvers<void>()
  const mako = {
    readLiveFile: async (_id: string, path: string, purpose: string) => {
      assert.equal(purpose, "preview")
      started.push(path)
      const attempt = started.length
      if (attempt <= 4) await gate.promise
      if (attempt === 6) await stale.promise
      return { path, contents: String(attempt), size: 1, truncated: false, binary: false }
    },
  }
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako } })
  t.after(() => {
    gate.resolve()
    stale.resolve()
    Reflect.deleteProperty(globalThis, "window")
    forgetTranscriptFiles()
    unlistLive([id, d.sibling.conversation])
  })
  const load = (path: string, signal?: AbortSignal) => readTranscriptFile({ liveId: id, path }, { fresh: true, signal })
  const visible = ["one", "two", "three", "four"].map(path => load(path))
  const gone = new AbortController()
  const cancelled = assert.rejects(load("gone.png", gone.signal), { name: "AbortError" })
  const first = load("joined.png", gone.signal)
  gone.abort()
  const joined = load("joined.png")
  assert.equal(joined, first)
  assert.equal(started.length, 4)
  gate.resolve()
  await Promise.all([...visible, cancelled, joined])
  assert.deepEqual(started, ["one", "two", "three", "four", "joined.png"])
  const before = imageReadPoint(id)
  const previous = load("old.png")
  const live = acpStore.get().conversations[id]!
  acpStore.set({ conversations: { ...acpStore.get().conversations, [id]: { ...live, revision: (live.revision ?? 0) + 1 } } })
  let retries = 0
  const stop = whenImageAvailable(id, before, () => retries++)
  readAgain([id])
  const latest = load("old.png")
  assert.notEqual(latest, previous)
  assert.equal((await latest).contents, "7")
  stale.resolve()
  await assert.rejects(previous, { name: "AbortError" })
  assert.equal(await readTranscriptFile({ liveId: id, path: "old.png" }), await latest)
  assert.equal(retries, 1)
  stop()
})

test("an open image tab recovers only by preview and a later click beats that reply", async t => {
  const d = await pair(t)
  const id = d.row.conversation
  const path = "chart.png"
  const before = viewerStore.get()
  listLive(d.router.summaries())
  const purposes: Array<string | undefined> = []
  const gate = Promise.withResolvers<void>()
  const mako = {
    readLiveFile: async (_id: string, file: string, purpose?: string) => {
      purposes.push(purpose)
      const call = purposes.length
      if (call === 1 || call === 3) return withheldFile(file, NO_TRANSCRIPT_COPY)
      if (call === 4) await gate.promise
      return { path: file, media: "image", mimeType: "image/png", binary: true, contents: "", previewUrl: "image-" + call }
    },
    unwatchFile: async () => {},
    resolveFileUrl: (url: string) => url,
  }
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako } })
  t.after(() => {
    gate.resolve()
    Reflect.deleteProperty(globalThis, "window")
    viewerStore.set(before)
    forgetTranscriptFiles()
    unlistLive([id, d.sibling.conversation])
  })
  const click = () => viewer.open(personNow(), path, undefined, undefined, id)
  const tab = () => Object.values(viewerStore.get().documents).find(doc => doc.liveId === id)!
  await click()
  assert.ok(tab().missingImage)
  await viewer.recoverImage(tab())
  assert.equal(tab().file?.previewUrl, "image-2")
  await click()
  const late = viewer.recoverImage(tab())
  await click()
  gate.resolve()
  await late
  assert.equal(tab().file?.previewUrl, "image-5")
  assert.deepEqual(purposes, [undefined, "preview", undefined, "preview", undefined])
})

test("shown raster previews use the retained bytes after a miss and across windows", async t => {
  const d = await pair(t, 1, { snapshot: true })
  await d.filled()
  const { media, root } = await d.output()
  const id = d.row.conversation
  const path = join(root, "comparison.png")
  listLive(d.router.summaries())
  const mako = { ...d.bridge, resolveFileUrl: (url: string) => url, unwatchFile: async () => {} }
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    forgetTranscriptFiles()
    unlistLive([id, d.sibling.conversation])
  })
  const workspace = () => d.calls.filter(channel => channel === "mako:peer-workspace").length
  const initial = workspace()
  const read = { liveId: id, path, purpose: "preview" as const }
  assert.ok((await readTranscriptFile(read)).withheld)
  // Wide enough for both previews, but one cache block so no background join outlives the fixture.
  const png = await sharp({ create: { width: 2240, height: 112, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png({ compressionLevel: 0 }).toBuffer()
  await writeFile(path, png)
  const kept = await media.show(path, { conversation: id })
  await rm(path)
  const before = d.state.bytes
  const calls = () => d.calls.filter(channel => channel === "mako:read-live-file").length
  const count = calls()
  const start = performance.now()
  const files = await Promise.all(Array.from({ length: 8 }, () => readTranscriptFile(read)))
  assert.equal(calls() - count, 1)
  const file = files[0]!
  assert.equal(file.generatedSha256, kept.digest)
  assert.ok(file.previewUrl && !file.previewUrl.startsWith("data:"))
  assert.equal((await verifyFilePreview(file.previewUrl)).kind, "owned")
  const renditions = new MediaRenditions({ folder: join(root, "renders"), helper: async () => undefined })
  let fetched = 0
  const owned = new OwnedFiles({ folder: join(root, "cache"), fetch: async (_, url, { range }) => {
    fetched++
    return readSignedFile(new Request(url, { headers: range ? { range } : {} }), renditions)
  } })
  assert.ok(file.thumbnailUrl)
  assert.deepEqual([file.width, file.height], [2240, 112])
  for (const [url, width] of [[file.thumbnailUrl, 640], [file.thumbnailUrl.replace("rendition=thumbnail", "rendition=inline"), 1440]] as const) {
    const beforePreview = fetched
    const response = await readSignedFile(new Request(url), renditions, owned)
    const picture = Buffer.from(await response.arrayBuffer())
    const info = await sharp(picture).metadata()
    assert.deepEqual([info.width, info.height, info.hasAlpha], [width, width / 20, true])
    assert.ok(picture.length < png.length)
    const again = await readSignedFile(new Request(url), renditions, owned)
    assert.deepEqual(Buffer.from(await again.arrayBuffer()), picture)
    assert.equal(fetched, beforePreview + 1)
  }
  const previews = fetched
  const load = async () => {
    const response = await readSignedFile(new Request(file.previewUrl!), renditions, owned)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png)
  }
  await Promise.all([load(), load()])
  const cold = performance.now()
  const requests = fetched
  assert.ok(requests > previews)
  for (let i = 0; i < 8; i++) assert.equal(await readTranscriptFile(read), file)
  await load()
  assert.equal(fetched, requests)
  assert.equal(calls() - count, 1)
  assert.ok(d.state.bytes - before < 4096)
  assert.equal(workspace(), initial)
  t.diagnostic(JSON.stringify({ coldMs: cold - start, warmMs: performance.now() - cold, requests, bytes: png.length, metadata: d.state.bytes - before }))
  await writeFile(kept.file, Buffer.alloc(png.length))
  assert.ok((await readTranscriptFile(read, { fresh: true })).withheld)
  assert.ok((await readTranscriptFile(read)).withheld)
})

test("the viewer requests workspace access for a click, never an inline load or automatic refresh", async t => {
  const d = await pair(t, 1, { snapshot: true })
  await d.filled()
  const { snapshot } = await d.output()
  const id = d.row.conversation
  const path = join(d.row.folder!, "work")
  const before = viewerStore.get()
  listLive(d.router.summaries())
  const mako = { ...d.bridge, unwatchFile: async () => {} }
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    viewerStore.set(before)
    forgetTranscriptFiles()
    unlistLive([id, d.sibling.conversation])
  })
  const reads = () => d.calls.filter(channel => channel === "mako:peer-workspace").length
  const count = reads()
  assert.ok((await readTranscriptFile({ liveId: id, path })).withheld)
  assert.equal(reads(), count)
  await viewer.open(personNow(), path, 7, undefined, id)
  assert.equal(viewerStore.get().file?.contents, "dirty")
  assert.equal(viewerStore.get().line, 7)
  await viewer.refresh(path)
  assert.equal(reads(), count + 1)
  const recorded = join(d.row.folder!, "note.md")
  snapshot.blocks.push({ type: "tool", id: "record", status: "completed", effects: [{ kind: "write", path: recorded, content: "original" }] })
  await viewer.open(personNow(), recorded, undefined, undefined, id)
  assert.equal(viewerStore.get().file?.contents, "original")
  assert.equal(reads(), count + 1)
  const nested = join(d.row.folder!, "nested")
  await mkdir(nested)
  try {
    await writeFile(join(nested, "absent"), "a different file")
    await viewer.open(personNow(), join(d.row.folder!, "absent"), undefined, undefined, id)
    assert.match(viewerStore.get().file?.withheld ?? "", /not found/)
  } finally {
    await rm(nested, { recursive: true })
  }
  await viewer.open(personNow(), path, undefined, undefined, id)
  d.state.before = async () => { throw new Error(PEER_FILES_DENIED) }
  await viewer.open(personNow(), path, undefined, undefined, id)
  assert.equal(viewerStore.get().file?.withheld, PEER_FILES_DENIED)
  d.state.before = async () => {}
  await d.offline()
  await viewer.open(personNow(), path, undefined, undefined, id)
  assert.match(viewerStore.get().file?.withheld ?? "", /online/)
})

test("a file in the data or scratch folder of this Thread or its Fin opens through a signed read once the records name it", async t => {
  const d = await pair(t, 1, { snapshot: true })
  const { snapshot, data, scratch, root } = await d.output()
  const id = d.row.conversation
  const folder = data(d.row.thread)
  const fin = d.agents[0]!.child.thread
  for (const each of [folder, data(fin), scratch(d.row.thread)]) await mkdir(each, { recursive: true })
  const path = join(folder, "review.md")
  const sibling = join(folder, "other.md")
  const unnamed = join(folder, "unnamed.md")
  const missing = join(folder, "gone.md")
  const external = join(root, "external.md")
  const child = join(data(fin), "report.md")
  const picture = join(data(fin), "template", "whole.png")
  const scratched = join(scratch(d.row.thread), "notes.md")
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aL8AAAAASUVORK5CYII=", "base64")
  const large = Buffer.concat([PNG, Buffer.alloc(300 * 1024)])
  await mkdir(dirname(picture), { recursive: true })
  await writeFile(path, "review")
  await writeFile(sibling, "named in prose")
  await writeFile(unnamed, "never named")
  await writeFile(external, "outside")
  await writeFile(child, "the Fin's")
  await writeFile(picture, large)
  await writeFile(scratched, "scratch")
  // A link, a name in prose, and a Fin's brief naming its picture with `/`, as a Windows agent writes it.
  snapshot.blocks.push({ type: "text", text: `[Review](${path}) [Missing](${missing}) [Outside](${external}) [Child](${child}) ${sibling} ${scratched}` })
  snapshot.blocks.push({ type: "tool", id: "brief", name: "agents_start", status: "completed", input: JSON.stringify({ brief: `I viewed ${picture.replaceAll("\\", "/")}` }) })
  await d.filled()
  const reads = () => d.calls.filter(channel => channel === "mako:peer-workspace").length
  const before = reads()
  assert.ok((await d.bridge.readLiveFile(id, path, "preview")).withheld, "an inline load never reads live")
  assert.equal(reads(), before)
  for (const [file, contents] of [[path, "review"], [sibling, "named in prose"], [child, "the Fin's"], [scratched, "scratch"]] as const) {
    const opened = await d.bridge.readLiveFile(id, file)
    assert.equal(opened.contents, contents, file)
    assert.equal(opened.generatedSha256, undefined)
  }
  const shown = await d.bridge.readLiveFile(id, picture.replaceAll("\\", "/"))
  assert.ok(shown.previewUrl && !shown.previewUrl.startsWith("data:"), "a picture past the inline size goes by its own URL")
  assert.equal(shown.media, "image")
  const grant = await verifyFilePreview(shown.previewUrl)
  assert.equal(grant.kind, "owned")
  for (const file of [unnamed, external]) {
    const reply = await d.bridge.readLiveFile(id, file)
    assert.match(reply.withheld ?? "", /outside|saved copy/i, file)
    assert.equal(reply.contents, "")
  }
  const workspace = await d.router.folder(id)
  assert.ok(workspace)
  const signed = await workspace.call("mako:read-file", [unnamed])
  assert.ok(signed !== "here")
  assert.partialDeepStrictEqual(decodeRuntimeValue(signed.value), { contents: "" }, "the owner independently checks that its records name it")
  assert.match((await d.bridge.readLiveFile(id, missing)).withheld ?? "", /no longer|not found/i)
  await withLinkedEvidence(path, async () => assert.ok((await d.bridge.readLiveFile(id, path)).withheld))
  await writeFile(path, "private marker")
  assert.ok((await d.bridge.readLiveFile(id, path)).withheld)
  await writeFile(path, "x".repeat(256 * 1024 + 1))
  assert.ok((await d.bridge.readLiveFile(id, path)).withheld)
  await writeFile(path, "edited")
  // A Fin no longer on the Thread's roster keeps its folder to itself.
  const removed = d.agents.shift()!
  assert.ok((await d.bridge.readLiveFile(id, child)).withheld, "a stale roster grants nothing")
  d.agents.unshift(removed)
  d.snapshot!.unpair()
  await assert.rejects(d.bridge.readLiveFile(id, path), /File access denied/)
  await d.offline()
  await assert.rejects(d.bridge.readLiveFile(id, path), /isn’t saved/)
})

test("concurrent peer status reads agree on the first member and respect explicit selection", async t => {
  const cwd = "/home/example/project"
  const members = [cwd + "/api", cwd + "/web"]
  const d = await pair(t, 0, { checkout: cwd, members })
  await d.filled()
  const workspace = await d.router.folder(d.row.conversation, cwd)
  assert.ok(workspace)
  const status = () => workspace.call("mako:git-status", [])
  const count = () => d.calls.filter(call => call === "mako:peer-workspace").length
  const sent = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<void>()
  d.state.before = async channel => {
    if (channel !== "mako:peer-workspace" || count() !== 1) return
    sent.resolve()
    await reply.promise
  }
  const first = withHostClient("window", status)
  await sent.promise
  const burst = Promise.allSettled([first, ...Array.from({ length: 11 }, (_, i) => i % 2 ? withHostClient("window", status) : status())])
  await new Promise<void>(resolve => setImmediate(resolve))
  reply.resolve()
  const answers = await burst
  const failures = answers.filter(answer => answer.status === "rejected")
  console.log("Concurrent first status", { calls: count(), failures: failures.length })
  assert.equal(failures.length, 0, failures[0]?.reason?.message)
  assert.equal(count(), 2, "window and host keep independent grants, concurrent calls within one scope join")
  await status()
  assert.equal(count(), 3, "settled results are never reused")

  const tab = new AgentHost("viewer", () => {}, {
    git: new Git(), previews: new ArtifactPreviews(() => []), watch: childBackend(), attachments: d.root,
  })
  t.after(() => tab.dispose())
  await tab.setCwd(cwd, workspace)
  for (const change of ["activity", "select", "reopen"]) {
    const before = count()
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    d.state.before = async channel => {
      if (channel !== "mako:peer-workspace" || count() !== before + 1) return
      held.resolve()
      await release.promise
    }
    const late = tab.gitStatus()
    await held.promise
    for (let n = 0; n < 100; n++) tab.elsewhereChanged(d.row.conversation)
    if (change === "select") {
      const chosen = await tab.elsewhere!.call("mako:git-select-repository", [cwd, members[1]])
      assert.ok(chosen !== "here")
      assert.partialDeepStrictEqual(decodeRuntimeValue(chosen.value), { root: members[1] })
    }
    if (change === "reopen") {
      const next = await d.router.folder(d.row.conversation, cwd)
      assert.ok(next)
      await tab.setCwd(cwd, next)
      await tab.pushGit()
    }
    release.resolve()
    if (change === "select") {
      await assert.rejects(late, /workspace changed/)
      assert.equal(tab.elsewhere?.gitRefused?.(), false, "the late failure belongs to the previous selection")
    } else await late
    if (change === "activity") await t.waitFor(() => assert.equal(count(), before + 2))
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(count(), before + 2, change)
  }
})

test("an active peer keeps its selected repository across listings and stops automatic reads on a changed workspace", async t => {
  const cwd = "/home/example/project"
  const members = [cwd + "/api", cwd + "/web"]
  const d = await pair(t, 0, { checkout: cwd, members, busy: true })
  await d.filled()
  const id = d.row.conversation
  const events: HostEvent[] = []
  const tab = new AgentHost("viewer", event => events.push(event), {
    git: new Git(), previews: new ArtifactPreviews(() => []), watch: childBackend(), attachments: d.root,
  })
  t.after(() => tab.dispose())
  const open = async () => {
    const folder = await d.router.folder(id, cwd)
    assert.ok(folder)
    await tab.setCwd(cwd, folder)
  }
  await open()
  const count = () => d.calls.filter(channel => channel === "mako:peer-workspace").length
  const select = () => tab.elsewhere!.call("mako:git-select-repository", [cwd, members[1]])
  await select()
  const listed = (n: number) => d.change({ type: "sessions-listed", sessions: [{ ...d.row, changedAt: new Date(d.now + n).toISOString() }] })
  d.state.before = async channel => { if (channel === "mako:peer-workspace") listed(1) }
  await tab.pushGit()
  assert.partialDeepStrictEqual(events.at(-1), { type: "git", git: { root: members[1] } })
  const before = count()
  // An older owner returns only the sentence, with no structured error code.
  d.state.before = async channel => {
    if (channel === "mako:peer-workspace") throw new Error("The remote workspace changed. Reopen the Thread from the sidebar.")
  }
  await tab.pushGit()
  for (let n = 2; n <= 67; n++) {
    listed(n)
    tab.elsewhereChanged(id)
    await new Promise<void>(resolve => setImmediate(resolve))
    await tab.elsewhere!.gitPending?.()?.catch(() => {})
  }
  console.log("67 separated changes with an invalid workspace", { calls: count() - before })
  assert.equal(count() - before, 1)
  await assert.rejects(tab.gitStatus(), /remote workspace changed/, "explicit reads still report the refusal")
  d.state.before = async () => {}
  await select()
  await tab.pushGit()
  assert.equal(count() - before, 4, "a fresh selection checks the owner and restores status")
  d.state.before = async () => { throw new Error("The remote workspace changed. Reopen the Thread from the sidebar.") }
  await assert.rejects(tab.elsewhere!.call("mako:git-status", []), /remote workspace changed/)
  await tab.pushGit()
  assert.equal(count() - before, 5, "a window's initial status also stops background reads")
  await open()
  d.state.before = async () => { throw new Error("temporary failure") }
  await tab.pushGit()
  d.state.before = async () => {}
  await tab.pushGit()
  assert.equal(count() - before, 7, "a new opening starts fresh and a transient error can recover")
  assert.partialDeepStrictEqual(events.at(-1), { type: "git", git: { root: members[0] } })
})

test("a confirmed peer head rebinds a workspace opened under a persisted refusal", async t => {
  const cwd = "/home/example/checkouts/fix"
  const d = await pair(t, 1, { checkout: cwd, busy: true })
  await d.filled()
  const id = d.row.conversation
  const child = d.agents[0]!.child
  const fin = { ...d.row, harness: "claude", thread: child.thread, session: child.session, conversation: child.conversation,
    fins: undefined, folder: cwd + "-fin" }
  d.state.rows.push(fin)
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  await assert.rejects(d.bridge.liveRead(id, { kind: "snapshot" }), /no longer shared/)
  d.state.unreachable = true
  await d.restart()
  const summary = d.router.summaries().find(s => s.session.id === id)!
  assert.ok(summary.rail?.source)
  listLive([summary])
  t.after(() => unlistLive([id]))
  const workspace = await d.router.folder(id, cwd)
  assert.ok(workspace)
  let attempts = 0
  const tab = new AgentHost("viewer", () => {}, {
    git: new Git(), previews: new ArtifactPreviews(() => []), watch: childBackend(), attachments: d.root,
  })
  t.after(() => tab.dispose())
  await tab.setCwd(cwd, { ...workspace, call: (...args) => { attempts++; return workspace.call(...args) } })
  const read = (channel: string) => tab.elsewhere!.call(channel, [])
  for (const channel of ["mako:git-status", "mako:list-files"]) await assert.rejects(read(channel), /no longer shared/)
  for (let n = 0; n < 422; n++) tab.elsewhereChanged(id)
  assert.equal(attempts, 2, "a refused workspace must not read Git again on every burst")
  assert.ok(!d.calls.includes("mako:peer-workspace"))
  const other = await d.router.folder(fin.conversation, fin.folder)
  assert.ok(other)
  await other.call("mako:git-status", [])
  const wrong = await d.router.folder(fin.conversation, cwd)
  assert.ok(wrong)
  await assert.rejects(wrong.call("mako:list-files", []), /workspace changed/)
  assert.equal(workspace.gitRefused?.(), true, "a Fin's successful read cannot renew its parent's access")
  const cursor = d.events.length
  d.hidden.clear()
  d.state.unreachable = false
  const snapshot = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  applyLiveSnapshot(snapshot, undefined, undefined, true)
  assert.ok(acpStore.get().conversations[id]?.hydrated)
  const before = transcriptOwner(id)
  await t.waitFor(() => assert.ok(accessNotices(d.events.slice(cursor)).some(s => s.readRefusal === null)))
  const notice = accessNotices(d.events.slice(cursor)).find(s => s.readRefusal === null)!
  assert.equal(acpStore.get().conversations[id]?.cwd, cwd)
  const source = notice.rail!.source!
  for (const changed of [{ device: randomUUID() }, { account: "other" }, { generation: source.generation + 1 }]) {
    listLive([{ ...notice, rail: { ...notice.rail, source: { ...source, ...changed } } }])
  }
  listLive([{ ...notice, session: { ...notice.session, cwd: cwd + "-other" } }])
  assert.equal(transcriptOwner(id), before, "a different placement cannot renew an open workspace")
  listLive([notice])
  assert.notEqual(transcriptOwner(id), before, "the live transcript must not retain a refused workspace")
  await tab.pushGit()
  await read("mako:list-files")
  assert.equal(d.calls.filter(call => call === "mako:peer-workspace").length, 3)

  // A Git result already on the wire cannot undo either kind of withdrawal.
  for (const denial of ["files", "history"]) {
    const sent = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    d.state.before = async channel => {
      if (channel !== "mako:peer-workspace") return
      sent.resolve()
      await reply.promise
    }
    const late = read("mako:git-status")
    await sent.promise
    if (denial === "files") {
      d.state.before = async () => { throw new Error(PEER_FILES_DENIED) }
      await assert.rejects(read("mako:list-files"), /Check file access/)
      d.state.before = async () => {}
    } else {
      d.hidden.add(threadArchiveKey({ kind: "live", id }))
      await assert.rejects(d.bridge.liveRead(id, { kind: "snapshot" }), /no longer shared/)
      assert.equal(workspace.gitRefused?.(), true)
      d.hidden.clear()
      await d.bridge.liveRead(id, { kind: "snapshot" })
      await t.waitFor(() => assert.equal(workspace.gitRefused?.(), false))
    }
    reply.resolve()
    await assert.rejects(late, denial === "files" ? /Check file access/ : /workspace changed/)
    if (denial === "files") {
      assert.equal(workspace.gitRefused?.(), true)
      await read("mako:git-status")
      assert.equal(workspace.gitRefused?.(), false, "explicit status can confirm restored file access")
    }
  }
})

test("an explicit owner refusal closes one saved view until fresh authority returns", async t => {
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  d.state.unreachable = true
  const copy = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  d.state.unreachable = false
  const key = threadArchiveKey({ kind: "live", id })
  d.hidden.add(key)
  await assert.rejects(d.bridge.liveRead(id, { kind: "snapshot" }), /no longer shared/)
  await assert.rejects(d.bridge.liveRead(id, { kind: "detail", token: copy.history!.token, at: { kind: "base", id: "answer" } }))
  d.state.unreachable = true
  await assert.rejects(d.bridge.liveRead(id, { kind: "snapshot" }))
  assert.ok((await d.bridge.liveRead(d.sibling.conversation, { kind: "snapshot" })).data.includes("recovering"))
  d.hidden.clear()
  d.state.unreachable = false
  d.state.text = "approved"
  d.state.revision++
  assert.ok((await d.bridge.liveRead(id, { kind: "snapshot" })).data.includes("approved"))
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("approved"))))
  await d.offline()
  assert.ok(JSON.stringify((await d.bridge.liveSnapshot(id))?.base).includes("approved"))
})

test("reopening an unloaded peer shows its saved page before the owner answers", async t => {
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    release.resolve()
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    unlistLive([id, d.sibling.conversation])
  })
  acpStore.set({ activeKey: null })
  listLive(d.router.summaries())
  assert.ok(await hydrateLive(id))
  assert.ok(unloadLive(id))
  const unloaded = acpStore.get().conversations[id]
  assert.ok(unloaded?.kind === "live" && unloaded.epoch && !unloaded.history)
  d.state.before = async key => {
    if (key !== id) return
    requested.resolve()
    await release.promise
  }
  acpStore.set({ activeKey: id })
  refreshOnOpen(id)
  const confirmed = hydrateLive(id)
  await requested.promise
  const shown = acpStore.get().conversations[id]
  release.resolve()
  assert.ok(await confirmed)
  assert.ok(shown?.kind === "live" && shown.copy?.preview && !shown.hydrated)
  assert.ok(JSON.stringify(shown.base?.entries).includes("first" + id))
  const live = acpStore.get().conversations[id]
  assert.ok(live?.kind === "live" && live.hydrated && !live.copy)
})

test("only an uninterrupted owner view can answer repeated desktop selections locally", async t => {
  const d = await pair(t, 1)
  await d.filled()
  await d.restart()
  const parent = d.row.conversation
  const child = d.agents[0]!.child
  const ids = [parent, child.conversation]
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    unlistLive([...ids, d.sibling.conversation])
  })
  const open = async (id: string) => {
    if (id !== parent) {
      const summary = await d.bridge.remoteFin(parent, child.thread)
      assert.equal(summary?.session.id, id)
      if (summary && !acpStore.get().conversations[id]) listLive([summary])
    }
    acpStore.set({ activeKey: id })
    refreshOnOpen(id)
    return hydrateLive(id)
  }
  const arrivals = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.before = async () => { arrivals.resolve(); await release.promise }
  const at = performance.now()
  acpStore.set({ activeKey: null })
  hydrateLiveSummaries(d.router.summaries().filter(row => row.session.id === parent), { restore: personNow() })
  assert.equal(acpStore.get().activeKey, parent)
  const first = hydrateLive(parent)
  await arrivals.promise
  const readableBy = performance.now() - at
  const preview = acpStore.get().conversations[parent]
  await assert.rejects(d.bridge.livePrompt(parent, randomUUID(), "Unsent draft", []), /refresh/i)
  assert.equal(d.prompts.length, 0)
  release.resolve()
  assert.ok(await first)
  assert.ok(await open(child.conversation))
  await d.bridge.threadWatched(parent, false)
  await d.bridge.threadWatched(child.conversation, true)
  // A parent's deferred observation catches up after its Fin was selected.
  d.router.finRoster({ ...d.row, account: "a", device: d.mac }, [finLocation(d.row, d.agents, child.thread)!],
    { epoch: d.state.epoch, revision: d.state.revision, read: 100 })
  const start = d.calls.length
  const bytes = d.state.requestBytes + d.state.bytes
  const ms: number[] = []
  for (let i = 0; i < 30; ++i) {
    const at = performance.now()
    assert.ok(await open(ids[i % 2]!))
    ms.push(performance.now() - at)
  }
  ms.sort((a, b) => a - b)
  t.diagnostic(JSON.stringify({ readableBy, switches: ms.length, bytes: d.state.requestBytes + d.state.bytes - bytes, p50: ms[14], p95: ms[28], calls: d.calls.length - start,
    heads: d.calls.slice(start).filter(call => call === "mako:live-read").length }))
  assert.equal(d.calls.length, start)
  assert.ok(preview?.kind === "live" && preview.copy?.recovering)
  assert.ok(JSON.stringify(preview.base?.entries).includes("first" + parent))
  assert.ok(await hydrateLive(parent))
  assert.deepEqual(d.calls.slice(start), ["mako:live-read"], "an explicit refresh still consults the owner")
  assert.ok(await open(parent))
  assert.equal(d.calls.length, start + 1, "the owner confirmed the same view")
  const relisted = { ...d.row, listedAt: new Date(d.now).toISOString() }
  d.change({ type: "sessions-listed", sessions: [relisted] })
  assert.ok(await open(parent))
  const relistedAt = d.calls.length
  assert.ok(await open(parent))
  assert.equal(d.calls.length, relistedAt, "one confirmation suffices after an identical relist")
  const newest = { ...relisted, displayRevision: ++d.state.revision }
  d.state.text = "edited"
  d.change({ type: "sessions-listed", sessions: [newest] })
  assert.ok(await open(parent))
  const held = acpStore.get().conversations[parent]
  assert.ok(held?.kind === "live" && JSON.stringify(held.blocks).includes("edited"))
  const lookups = () => d.calls.filter(call => call === "mako:live-fin").length
  const before = lookups()
  d.state.revision = 1 // The child itself did not change.
  assert.ok(await open(child.conversation))
  assert.equal(lookups(), before + 1, "a new parent requires a fresh route")
  const verified = d.calls.length
  assert.ok(await open(child.conversation))
  assert.equal(d.calls.length, verified, "the owner reconfirmed this Fin under the new parent listing")
  d.state.published = false
  assert.equal(await hydrateLive(parent), false)
  assert.equal(await open(parent), false)
  const denied = acpStore.get().conversations[parent]
  assert.ok(denied?.kind === "live" && denied.readRefusal && !denied.base && !denied.blocks.length)
  d.router.revoked(d.mac)
  await assert.rejects(d.bridge.liveRead(child.conversation, { kind: "snapshot", opening: true }))
  assert.equal(d.prompts.length, 0)
})

test("a selected Session rekeys its watch, history and continuation without forwarding the other journal", async t => {
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  await d.bridge.liveRead(id, { kind: "snapshot" })
  await t.waitFor(() => assert.ok(d.watched.has(id)))
  const other: ListedSession = { ...d.row, thread: randomUUID(), session: randomUUID(), nativeId: id,
    runsOn: { kind: "device", deviceId: d.windows } }
  d.change({ type: "sessions-listed", sessions: [other] })
  const view = d.router.summaries().find(item => item.sessionId === d.row.session)?.session.id
  assert.ok(view && view !== id)
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    unlistLive([id, view, d.sibling.conversation])
  })
  listLive([d.page(other)])
  assert.equal(acpStore.get().conversations[id]?.draftKey, id)
  listLive(d.router.summaries())
  const local = acpStore.get().conversations[id]
  assert.ok(local && local.draftKey !== id && local.draftKey !== view)
  acpStore.set({ activeKey: view })
  assert.ok(await hydrateLive(view))
  assert.equal(acpStore.get().conversations[view]?.sessionId, d.row.session)
  assert.equal(acpStore.get().conversations[view]?.draftKey, view)
  assert.equal(acpStore.get().conversations[id]?.sessionId, other.session)
  const request = randomUUID()
  await d.bridge.livePrompt(view, request, "Continue here", [])
  assert.deepEqual(d.prompts.map(args => args.slice(0, 2)), [[id, request]])
  const cursor = d.events.length
  d.state.revision++
  d.batch(d.state.epoch, true)
  const heard = () => d.events.slice(cursor).find(event => event.type === "live-batch")
  await t.waitFor(() => assert.ok(heard()))
  const { batch } = decodeRuntimeEvent<Extract<HostEvent, { type: "live-batch" }>>(heard()!.payload)
  assert.equal(batch.id, view)
  applyLiveBatch(batch)
  assert.equal(acpStore.get().conversations[id], local)
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  await assert.rejects(d.bridge.liveRead(view, { kind: "snapshot" }), /no longer shared/)
  await assert.rejects(d.bridge.livePrompt(view, randomUUID(), "Held", []))
  d.hidden.clear()
  await d.bridge.liveRead(view, { kind: "snapshot" })
  d.router.revoked(d.mac)
  assert.equal(d.router.has(view), false)
  await assert.rejects(d.bridge.liveRead(view, { kind: "snapshot" }))
  assert.equal(d.prompts.length, 1)
})

test("a second listed Session with the same conversation ID retires bare reads and keeps the exact saved page and queue", async t => {
  const d = await pair(t, 0, { queue: true })
  await d.filled()
  const id = d.row.conversation
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.before = async key => {
    if (key === id) {
      started.resolve()
      await release.promise
    }
  }
  const reading = d.bridge.liveRead(id, { kind: "snapshot" })
  await started.promise
  const other: ListedSession = { ...d.row, thread: randomUUID(), session: randomUUID(), nativeId: id, harness: "claude",
    runsOn: { kind: "device", deviceId: randomUUID() } }
  d.change({ type: "sessions-listed", sessions: [other] })
  release.resolve()
  await assert.rejects(reading)
  const view = d.router.summaries().find(item => item.sessionId === d.row.session)?.session.id
  assert.ok(view && view !== id)
  assert.ok(d.saved().some(body => body.includes(id)))
  d.state.rows = [...d.state.rows, other]
  await d.offline(d.sibling.conversation)
  const calls = d.operations.length
  await assert.rejects(d.bridge.liveSnapshot(id), /devices disagree/)
  await assert.rejects(d.bridge.livePrompt(id, randomUUID(), "Do not send", []), /devices disagree/)
  assert.equal(d.operations.length, calls)
  assert.equal(d.state.waiting.length, 0)
  const saved = await d.bridge.liveSnapshot(view)
  assert.equal(saved?.session.id, view)
  assert.equal(saved?.sessionId, d.row.session)
  assert.ok(JSON.stringify(saved?.base?.entries).includes("first" + id))
  assert.equal(d.operations.length, calls)
  const request = randomUUID()
  await d.bridge.livePrompt(view, request, "For the original owner", [])
  assert.deepEqual(d.state.waiting.map(item => [item.session, item.conversation, item.id]), [[d.row.session, id, request]])
  assert.ok((await d.bridge.liveSnapshot(d.sibling.conversation))?.base)
  d.state.rows = d.state.rows.filter(row => row !== other)
  d.change({ type: "sessions-unlisted", sessions: [other.session] })
  d.state.text = "fresh after resolution"
  d.state.revision++
  await d.online()
  assert.equal(d.router.summaries().find(item => item.sessionId === d.row.session)?.session.id, view)
  const answer = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, input => d.bridge.liveRead(view, input))
  assert.equal(answer.session.id, id, "the owner keeps its journal ID")
  assert.equal(answer.sessionId, d.row.session)
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("fresh after resolution" + id))))
  // A single surviving row after a cold boot must never reclaim the ambiguous selector.
  await d.offline(d.sibling.conversation)
  await assert.rejects(d.bridge.liveSnapshot(id), /devices disagree/)
  const restored = await d.bridge.liveSnapshot(view)
  assert.equal(restored?.session.id, view)
  assert.ok(JSON.stringify(restored?.base?.entries).includes("fresh after resolution" + id))
  assert.equal(d.state.waiting.length, 1)
  assert.equal(d.prompts.length, 0)
})

test("a gap between withdrawal and ID reuse cannot redirect an open desktop or its draft", async t => {
  const d = await pair(t, 0, { queue: true })
  await d.filled()
  const id = d.row.conversation
  await d.bridge.liveRead(id, { kind: "snapshot" })
  d.change({ type: "sessions-unlisted", sessions: [d.row.session] })
  const before = d.operations.length
  const other = { ...d.row, thread: randomUUID(), session: randomUUID() }
  d.change({ type: "sessions-listed", sessions: [other] })
  assert.equal(d.router.has(id), false)
  await assert.rejects(d.bridge.livePrompt(id, randomUUID(), "Old draft", []), /devices disagree/)
  assert.deepEqual(d.state.waiting, [])
  assert.equal(d.operations.length, before)
})

test("a conflicting owner cannot fall back to an older head or its queue on restart", async t => {
  const d = await pair(t, 0, { queue: true })
  await d.filled()
  const id = d.row.conversation
  d.state.before = async key => {
    if (key === id) throw new AdmissionRefusedError("The devices disagree about where this conversation runs.")
  }
  await assert.rejects(d.bridge.liveRead(id, { kind: "snapshot" }), /devices disagree/)
  await d.offline()
  await assert.rejects(d.bridge.liveSnapshot(id), /devices disagree/)
  await assert.rejects(d.bridge.livePrompt(id, randomUUID(), "Draft", []), /devices disagree/)
  assert.ok((await d.bridge.liveSnapshot(d.sibling.conversation))?.base)
  assert.deepEqual(d.state.waiting, [])
})

test("a cold viewer with idle listings revalidates only open refusals on the next link", async t => {
  const d = await pair(t, 0, { queue: true })
  await d.filled()
  const id = d.row.conversation
  const sibling = d.sibling.conversation
  for (const key of [id, sibling]) d.hidden.add(threadArchiveKey({ kind: "live", id: key }))
  await d.restart()
  const cursor = d.events.length
  d.notice("linked")
  const read = (key: string) => d.bridge.liveRead(key, { kind: "snapshot" })
  for (const key of [id, sibling]) await assert.rejects(read(key), /no longer shared/)
  assert.deepEqual(returnedReaders(d.events.slice(cursor)), [], "a cold link cannot start a foreground read by itself")
  assert.equal(d.saved().length, 0)
  const start = d.operations.length
  await assert.rejects(d.bridge.livePrompt(id, randomUUID(), "Draft", []), /refresh/i)
  assert.deepEqual(d.state.waiting, [])
  assert.equal(d.operations.length, start)
  await d.bridge.threadWatched(sibling, false)
  d.hidden.delete(threadArchiveKey({ kind: "live", id }))
  d.state.text = "permitted"
  d.state.revision++
  d.notice("linked")
  await t.waitFor(() => assert.deepEqual(returnedReaders(d.events.slice(cursor)), [id]))
  assert.ok((await read(id)).data.includes("permitted"))
  await assert.rejects(read(sibling), /no longer shared/)
  await t.waitFor(() => assert.equal(d.saved().length, 1))
  await d.offline()
  assert.ok(JSON.stringify((await d.bridge.liveSnapshot(id))?.base).includes("permitted"))
  await assert.rejects(d.bridge.liveSnapshot(sibling), /no longer shared/)
  await assert.rejects(d.bridge.livePrompt(sibling, randomUUID(), "Draft", []), /no longer shared/)
  assert.deepEqual(d.state.waiting, [])
})

test("a verified owner read replaces a selected copy while the account still says quiet", async t => {
  const d = await pair(t, 3, { queue: true })
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  const start = d.operations.length
  const copy = await d.bridge.liveSnapshot(id)
  assert.ok(copy?.copy)
  assert.equal(d.operations.length, start, "opening a quiet desktop never waits for a round trip")
  d.state.text = "returned"
  d.state.revision++
  await d.online(false)
  const cursor = d.events.length
  d.notice("linked")
  await t.waitFor(() => assert.ok(d.events.slice(cursor).some(event => event.type === "live-listed" &&
    decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).ownerBack)))
  assert.deepEqual(d.operations.slice(start), [{ op: "host.live-state", passive: true }])
  const restored = d.events.slice(cursor).flatMap(event => event.type === "live-listed" ?
    decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).summaries : [])
  assert.deepEqual(restored.map(row => [row.session.id, row.quietSince, row.quietWhy]), [[id, undefined, undefined]])
  // A status frame at the same revision can arrive while the first page is still on the wire.
  d.state.before = async () => {
    await t.waitFor(() => assert.ok(d.watched.has(id)))
    d.batch(d.state.epoch, true)
    await t.waitFor(() => assert.ok(d.events.slice(cursor).some(event => event.type === "live-batch")))
  }
  const read = await d.bridge.liveRead(id, { kind: "snapshot", epoch: copy.epoch })
  assert.ok(read.data.includes("returned"))
  assert.ok(!read.data.includes('"copy":'))
  const request = randomUUID()
  await d.bridge.livePrompt(id, request, "New live message", [])
  assert.deepEqual(d.prompts.map(args => args[1]), [request])
  assert.deepEqual(d.state.waiting, [])
  d.change({ type: "device-quiet", deviceId: d.mac, since: new Date().toISOString(), why: "sleep" })
  const before = d.operations.length
  assert.ok((await d.bridge.liveSnapshot(id))?.copy)
  assert.equal(d.operations.length, before, "a later sleep retires the proof")
})

test("an active copy follows a returning owner across another reconnect without upgrading queued text", async t => {
  const d = await pair(t, 0, { queue: true })
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    unlistLive([id, d.sibling.conversation])
  })
  listLive(d.router.summaries())
  acpStore.set({ activeKey: id })
  assert.ok(await hydrateLive(id))
  const copy = acpStore.get().conversations[id]
  assert.ok(copy?.kind === "live" && copy.copy)
  await d.online(false)
  for (const text of ["rejoined", "still here"]) {
    d.state.text = text
    d.state.revision++
    const cursor = d.events.length
    d.notice("linked")
    await t.waitFor(() => assert.deepEqual(returnedReaders(d.events.slice(cursor)), [id]))
    for (const event of d.events.slice(cursor)) if (event.type === "live-listed") {
      const listing = decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload)
      listLive(listing.summaries, listing.ownerBack)
    }
    await t.waitFor(() => {
      const current = acpStore.get().conversations[id]
      assert.ok(current?.kind === "live" && current.hydrated && !current.copy && !current.readRefusal)
      assert.equal(current.quietSince, undefined)
      assert.ok(JSON.stringify(current.blocks).includes(text))
    })
    assert.equal(d.router.summaries().find(row => row.session.id === id)?.quietSince, undefined)
    assert.ok(d.router.summaries().find(row => row.session.id === d.sibling.conversation)?.quietSince)
  }
  const waiting = randomUUID()
  await withHostClient("other", () => d.bridge.livePrompt(id, waiting, "Wait", [], undefined, "queue"))
  const edit = await withHostClient("other", () => d.bridge.liveEditQueued(id,
    { requestId: waiting, expectedText: "Wait", change: { kind: "edit", text: "Still waiting" } }, "queue"))
  assert.equal(edit.requests[0]?.text, "Still waiting")
  assert.notEqual(edit.requests[0]?.id, waiting)
  assert.ok(!d.calls.includes("mako:live-edit-queued"))
  const live = randomUUID()
  await d.bridge.livePrompt(id, live, "Send", [])
  assert.deepEqual(d.state.waiting.map(item => item.id), [edit.requests[0]?.id])
  assert.deepEqual(d.prompts.map(args => args[1]), [live])
  d.change({ type: "device-quiet", deviceId: d.mac, since: null })
  await assert.rejects(d.bridge.livePrompt(id, randomUUID(), "Late", [], undefined, "queue"), /reconnected/)
  assert.equal(d.prompts.length, 1)
})

test("a passive proof while still listed as quiet never turns a queue request into a live send", async t => {
  const d = await pair(t, 0, { queue: true })
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  assert.ok((await d.bridge.liveSnapshot(id))?.copy)
  await d.online(false)
  d.notice("linked")
  await t.waitFor(() => assert.ok(d.events.some(event => event.type === "live-listed" &&
    decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).ownerBack)))
  const before = d.operations.length
  const requestId = randomUUID()
  const receipt = await d.bridge.livePrompt(id, requestId, "Review", [])
  assert.equal(receipt.status, "queued")
  assert.deepEqual(d.state.waiting.map(item => item.id), [requestId])
  assert.equal(d.operations.length, before)
  const queued = randomUUID()
  d.queued.push({ id: queued, text: "Original", attachments: [], status: "queued" })
  await d.bridge.liveRead(id, { kind: "snapshot" })
  const change = (text: string) => d.bridge.liveEditQueued(id, { requestId: queued, expectedText: "Original", change: { kind: "edit", text } })
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  await assert.rejects(change("Denied"), /no longer shared/)
  await assert.rejects(withHostClient("other", () => change("Second window")), /no longer shared/)
  await assert.rejects(d.bridge.livePrompt(id, randomUUID(), "Draft", []), /refresh|no longer shared/i)
  assert.equal(d.queued[0]?.text, "Original")
  assert.equal(d.calls.filter(channel => channel === "mako:live-edit-queued").length, 1)
  d.hidden.clear()
  const page = await d.bridge.liveRead(id, { kind: "snapshot" })
  assert.ok(page.data.includes("first"))
  const live = randomUUID()
  assert.equal((await change("Revised")).requests[0]?.text, "Revised")
  assert.equal(d.calls.filter(channel => channel === "mako:live-edit-queued").length, 2)
  await d.bridge.livePrompt(id, live, "Shared again", [])
  assert.deepEqual(d.prompts.map(args => args[1]), [live])
  assert.deepEqual(d.state.waiting.map(item => item.id), [requestId])
})

test("a later sleep announcement wins over an in-flight owner check", async t => {
  const d = await pair(t)
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  assert.ok((await d.bridge.liveSnapshot(id))?.copy)
  await d.online(false)
  const checking = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.before = async () => { checking.resolve(); await release.promise }
  d.notice("linked")
  try {
    await checking.promise
    d.change({ type: "device-quiet", deviceId: d.mac, since: new Date().toISOString(), why: "sleep" })
  } finally {
    release.resolve()
  }
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.ok((await d.bridge.liveSnapshot(id))?.copy)
  assert.ok(!d.events.some(event => event.type === "live-listed" &&
    decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).ownerBack))
})

test("owner return refreshes an offline Fin even when the parent has never been opened", async t => {
  const d = await pair(t)
  await d.filled()
  await d.offline()
  const child = d.agents[0]!.child
  const older = { ...d.sibling, thread: child.thread, session: randomUUID(), conversation: randomUUID(), harness: "claude" }
  d.change({ type: "sessions-listed", sessions: [older] })
  assert.equal((await d.bridge.remoteFin(d.row.conversation, child.thread))?.sessionId, child.session)
  const first = await d.bridge.liveSnapshot(child.conversation)
  assert.ok(first?.copy)
  d.state.revision++
  d.state.text = "online"
  const start = d.events.length
  await d.online()
  const returned = d.events.slice(start).flatMap(event => {
    if (event.type !== "live-listed") return []
    const listed = decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload)
    return listed.ownerBack ? listed.summaries.map(item => item.session.id) : []
  })
  assert.deepEqual(returned, [child.conversation])
  assert.ok((await d.bridge.liveRead(child.conversation, { kind: "snapshot" })).data.includes("online"))
})

test("the last window releases copy details and revocation closes even a retained view", async t => {
  const d = await pair(t)
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  const one = await withHostClient("one", () => d.bridge.liveSnapshot(id))
  const two = await withHostClient("two", () => d.bridge.liveSnapshot(id))
  assert.ok(one?.history && two?.history)
  const token = one.history.token
  const detail = () => d.bridge.liveRead(id, { kind: "detail", token, at: { kind: "base", id: "answer" } })
  d.router.disconnected("one")
  const part = await detail()
  assert.ok(part.data.includes("first"))
  await withHostClient("two", () => d.bridge.threadWatched(id, false))
  await assert.rejects(detail(), /expired/)
  await assert.rejects(d.bridge.liveRead(id, { kind: "part", record: part.record, offset: 0 }), /expired/)
  const child = d.agents[0]!.child
  await d.bridge.remoteFin(id, child.thread)
  assert.ok((await d.bridge.liveSnapshot(child.conversation))?.copy)
  assert.ok((await d.bridge.liveSnapshot(id))?.copy)
  d.router.revoked(d.mac)
  assert.equal(d.router.has(child.conversation), false)
  await assert.rejects(d.bridge.liveSnapshot(id), /left the account/)
  await assert.rejects(detail(), /left the account/)
  assert.deepEqual(d.saved(), [])
})

test("withdrawal and sign-out retire open copies on disk and in memory", async t => {
  const d = await pair(t)
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  const child = d.agents[0]!.child
  await d.bridge.remoteFin(id, child.thread)
  assert.ok((await d.bridge.liveSnapshot(child.conversation))?.copy)
  d.change({ type: "sessions-unlisted", sessions: [d.row.session] })
  assert.equal(d.router.has(id), false)
  assert.equal(d.router.has(child.conversation), false)
  assert.equal(d.saved().length, 1)
  d.state.enrolled = false
  d.notice("account-changed")
  assert.equal(d.router.has(d.sibling.conversation), false)
  assert.deepEqual(d.saved(), [])
})

test("a full repair applies missed rows without restoring a later withdrawal", async t => {
  const d = await pair(t)
  await d.filled()
  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const restored = { ...d.sibling, activityAt: d.row.activityAt, session: randomUUID(), conversation: randomUUID() }
  d.state.rows = [d.row, d.sibling, restored]
  d.state.beforeList = async () => { sent.resolve(); await release.promise }
  d.notice({ gap: { after: 1, seq: ++d.state.seq, why: "skipped" } })
  await sent.promise
  d.change({ type: "sessions-unlisted", sessions: [d.row.session] })
  release.resolve()
  await t.waitFor(() => assert.ok(d.router.has(restored.conversation)))
  assert.equal(d.router.has(d.row.conversation), false)
  await d.filled(2)
  assert.equal(d.saved().some(body => body.includes(d.row.conversation)), false)
})

test("a shared foreground reply cannot restore a withdrawn and reinstated route", async t => {
  const d = await pair(t)
  await d.filled()
  const id = d.row.conversation
  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.before = async () => { sent.resolve(); await release.promise }
  d.state.text = "withdrawn"
  d.state.revision++
  const read = () => d.bridge.liveRead(id, { kind: "snapshot" })
  const pending = Promise.allSettled([read(), read()])
  await sent.promise
  d.change({ type: "sessions-unlisted", sessions: [d.row.session] })
  d.change({ type: "sessions-listed", sessions: [d.row] })
  d.state.before = async () => {}
  d.state.text = "reinstated"
  d.state.revision++
  assert.ok((await read()).data.includes("reinstated"))
  release.resolve()
  assert.ok((await pending).every(result => result.status === "rejected"))
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("reinstated"))))
  assert.ok(d.saved().every(body => !body.includes("withdrawn")))
})

test("a mixed owner with no paged answer never produces an empty complete offline conversation", async t => {
  const d = await pair(t, 2, { mixed: true })
  await t.waitFor(() => assert.equal(d.calls.length, 2))
  await d.offline()
  assert.deepEqual(d.saved(), [])
  await assert.rejects(d.bridge.liveRead(d.row.conversation, { kind: "snapshot" }), /no copy/)
  await assert.rejects(d.bridge.remoteFin(d.row.conversation, d.agents[0]!.child.thread), /is off/)
  assert.deepEqual(d.calls, ["mako:live-read", "mako:live-read"])
})

test("the offline parent updates its compact listing even when the conditional transcript revision matches", async t => {
  const d = await pair(t, 2)
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  const snapshot = await d.bridge.liveSnapshot(id)
  assert.equal(snapshot?.children?.total, 2)
  assert.ok(snapshot?.history)
  const { epoch, history, revision } = snapshot
  const { token } = history
  const input = { kind: "snapshot" as const, epoch, ifCurrent: { token, revision } }
  assert.match((await d.bridge.liveRead(id, input)).data, /"unchanged"/)
  const changed = { ...d.row, fins: d.row.fins!.slice(1), order: 0 }
  d.change({ type: "sessions-listed", sessions: [changed] })
  const result = await readHistoryParts<LiveSnapshot>(input, part => d.bridge.liveRead(id, part))
  assert.deepEqual(result.fins, changed.fins)
  assert.equal(result.children?.total, 1)
  assert.equal(result.order, 0)
})

test("the real owner keeps an old sibling through exactly 168 hours and the selected copy expires on release", async t => {
  const d = await pair(t, 0)
  await d.filled()
  await d.offline()
  const cutoff = Date.parse(d.row.activityAt) + SYNC_WINDOW_MS
  assert.equal(d.publish(cutoff).length, 2)
  assert.equal(d.publish(cutoff + 1).length, 0)
  t.mock.timers.enable({ apis: ["Date"], now: cutoff })
  const id = d.sibling.conversation
  const kept = await d.bridge.liveSnapshot(id)
  assert.equal(kept?.order, 0)
  assert.ok(kept?.copy)
  t.mock.timers.tick(1)
  await assert.rejects(d.bridge.liveRead(d.row.conversation, { kind: "snapshot" }), /no copy/)
  assert.ok((await d.bridge.liveSnapshot(id))?.copy)
  await d.bridge.threadWatched(id, false)
  await assert.rejects(d.bridge.liveRead(id, { kind: "snapshot" }), /no copy/)
})

for (const cold of [false, true]) test(`a ${cold ? "cold" : "warm"} owner's changed roster wins over joined older answers at the same revision`, async t => {
  const d = await pair(t, 2)
  d.state.cold = cold
  await d.filled()
  const id = d.row.conversation
  const open = () => d.bridge.liveRead(id, { kind: "snapshot" })
  const snapshot = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  assert.ok(snapshot.history)
  const { epoch, revision, history: { token } } = snapshot
  const check = { kind: "snapshot" as const, epoch, ifCurrent: { token, revision } }
  assert.match((await d.bridge.liveRead(id, check)).data, /"unchanged"/)

  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const start = d.calls.length
  d.state.before = async () => { sent.resolve(); await release.promise }
  const pending = Promise.all([open(), open()])
  try {
    await sent.promise
    d.state.before = async () => {}
    const removed = d.agents.pop()!.child
    const next = await readHistoryParts<LiveSnapshot>(check, part => d.bridge.liveRead(id, part))
    assert.equal(next.nativeAgents?.agents.length, 1)
    assert.equal(next.revision, revision)
    assert.equal(d.calls.length - start, 2)
    release.resolve()
    const [one, two] = await pending
    assert.deepEqual(one, two)
    assert.ok(one.data.includes(removed.conversation))
    if (cold) assert.ok(d.state.coldReads >= 4)
    await d.filled(3)
    assert.ok(!d.saved().some(body => body.includes(removed.conversation)))
    await d.offline()
    await assert.rejects(d.bridge.remoteFin(id, removed.thread), /is off/)
    assert.equal((await d.bridge.remoteFin(id, d.agents[0]!.child.thread))?.sessionId, d.agents[0]!.child.session)
  } finally {
    release.resolve()
    await pending
  }
})

test("a compute entitlement change preserves offline access and owner sign-out withdraws it", async t => {
  const d = await pair(t)
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  const kept = await d.bridge.liveSnapshot(id)
  assert.ok(kept?.history)
  const refreshed = Promise.withResolvers<void>()
  d.state.beforeList = async () => refreshed.resolve()
  d.notice("account-changed")
  await refreshed.promise
  assert.ok((await d.bridge.liveSnapshot(id))?.copy)
  assert.equal(d.saved().length, 3)
  d.change({ type: "device-quiet", deviceId: d.mac, since: new Date().toISOString(), why: "sign-out" })
  assert.deepEqual(d.saved(), [])
  await assert.rejects(d.bridge.liveRead(id, { kind: "detail", token: kept.history.token, at: { kind: "base", id: "answer" } }))
})

test("repair refuses stale detail handles while offline and revokes an owner missing from the device list", async t => {
  const d = await pair(t)
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  const kept = await d.bridge.liveSnapshot(id)
  assert.ok(kept?.history)
  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.allowed = false
  d.state.beforeList = async () => { sent.resolve(); await release.promise }
  d.notice({ gap: { after: d.state.seq, seq: ++d.state.seq, why: "skipped" } })
  await sent.promise
  const token = kept.history.token
  const detail = () => d.bridge.liveRead(id, { kind: "detail", token, at: { kind: "base", id: "answer" } })
  // A read asked during the repair waits for it, and the repaired listing, which no longer has the owner, refuses it.
  const during = detail()
  release.resolve()
  await assert.rejects(during, /Session has changed/)
  await t.waitFor(() => assert.deepEqual(d.saved(), []))
  await assert.rejects(detail(), /left the account/)
})

test("cold restore retires withdrawn Sessions and rejects a device removed while the viewer was closed", async t => {
  const d = await pair(t)
  await d.filled()
  const id = d.row.conversation
  d.state.rows = [d.row]
  await d.offline()
  assert.ok(!d.router.has(d.sibling.conversation))
  assert.ok(!d.saved().some(body => body.includes(d.sibling.conversation)))
  const child = d.agents[0]!.child
  assert.equal((await d.bridge.remoteFin(id, child.thread))?.sessionId, child.session)
  assert.ok((await d.bridge.liveSnapshot(child.conversation))?.base)
  d.state.allowed = false
  await d.offline()
  assert.deepEqual(d.saved(), [])
  await assert.rejects(d.bridge.liveSnapshot(id), /left the account/)
  assert.equal(await d.bridge.remoteFin(id, child.thread), null)
  assert.equal(d.calls.length, 3)
})

test("partial device authority preserves dormant pages and restores Fin access only after a complete listing", async t => {
  const d = await pair(t)
  await d.filled()
  d.state.devicesUnavailable = true
  await d.offline()
  const id = d.row.conversation
  const child = d.agents[0]!.child
  assert.equal(d.saved().length, 3)
  await assert.rejects(d.bridge.liveSnapshot(id), /device list/)
  assert.equal(await d.bridge.remoteFin(id, child.thread), null)
  d.state.devicesUnavailable = false
  d.notice("linked")
  await t.waitFor(() => assert.equal(d.router.summaries().find(row => row.session.id === id)?.elsewhere, "Studio"))
  assert.equal((await d.bridge.remoteFin(id, child.thread))?.sessionId, child.session)
  assert.ok((await d.bridge.liveSnapshot(child.conversation))?.base)
  assert.equal(d.calls.length, 3)
})

for (const outcome of ["remote", "local", "withdrawn", "replaced", "revoked"] as const)
  test(`cold Fin routes stay dormant while the catalog is undecided, then resolve as ${outcome}`, async t => {
    const d = await pair(t, 1, { native: true })
    await d.filled()
    const id = d.row.conversation
    const child = d.agents[0]!.child
    d.state.catalog.delete("listed-parent")
    await d.offline()
    assert.equal(d.router.has(id), false)
    assert.equal(d.router.has(child.conversation), false)
    assert.equal(d.saved().length, 3)
    if (outcome === "withdrawn") d.change({ type: "sessions-unlisted", sessions: [d.row.session] })
    if (outcome === "replaced") d.change({ type: "sessions-listed", sessions: [{ ...d.row, generation: 2 }] })
    if (outcome === "revoked") d.router.revoked(d.mac)
    if (outcome === "withdrawn" || outcome === "replaced" || outcome === "revoked")
      assert.ok(!d.saved().some(body => body.includes(child.conversation)))
    d.state.catalog.set("listed-parent", outcome === "local")
    d.router.nativeChanged()
    if (outcome === "remote") {
      await t.waitFor(() => assert.ok(d.router.has(id)))
      assert.equal((await d.bridge.remoteFin(id, child.thread))?.sessionId, child.session)
      assert.ok((await d.bridge.liveSnapshot(child.conversation))?.base)
    } else {
      await t.waitFor(() => assert.ok(!d.saved().some(body => body.includes(child.conversation) || body.includes(id))))
      assert.equal(d.router.has(child.conversation), false)
    }
    assert.equal(d.calls.length, 3)
  })

test("a partial cold listing waits for the catalog before retiring an unrelated withdrawn page", async t => {
  const d = await pair(t, 1, { native: true })
  await d.filled()
  const replacement = { ...d.sibling, conversation: randomUUID(), session: randomUUID() }
  d.state.rows = [d.row, replacement]
  d.state.catalog.delete("listed-parent")
  await d.offline(replacement.conversation)
  assert.equal(d.saved().length, 3)
  d.state.catalog.set("listed-parent", false)
  d.router.nativeChanged([{ harness: d.row.harness, nativeId: d.row.nativeId! }])
  await t.waitFor(() => assert.ok(d.router.has(d.row.conversation)))
  assert.equal(d.saved().length, 2)
  assert.ok(!d.saved().some(body => body.includes(d.sibling.conversation)))
  assert.equal(d.calls.length, 3)
})

test("a capped owner report cannot withdraw dormant pages before an uncapped refresh", async t => {
  const d = await pair(t, 0)
  await d.filled()
  d.state.rows = [d.row, ...Array.from({ length: LISTED_PER_OWNER - 1 }, () => ({
    ...d.sibling, conversation: randomUUID(), thread: randomUUID(), session: randomUUID(),
  }))]
  await d.offline()
  assert.equal(d.saved().length, 2)
  assert.ok(!d.router.has(d.sibling.conversation))
  d.state.rows = [d.row]
  d.state.seq++
  d.notice("linked")
  await t.waitFor(() => assert.equal(d.saved().length, 1))
  assert.ok(d.saved()[0]?.includes(d.row.conversation))
  assert.equal(d.calls.length, 2)
})

test("a full answer behind a reported gap cannot remove a copy or resume reading", async t => {
  const d = await pair(t)
  await d.filled()
  await d.offline()
  const id = d.row.conversation
  const fetched = Promise.withResolvers<void>()
  d.state.beforeList = async () => fetched.resolve()
  d.state.rows = [d.sibling]
  d.notice({ gap: { after: 1, seq: 3, why: "skipped" } })
  await fetched.promise
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.ok(d.router.has(id))
  assert.equal(d.saved().length, 3)
  // The list answered from before the gap: nothing repaired it, and the read is refused saying so.
  await assert.rejects(d.bridge.liveSnapshot(id), /couldn't read the account's Threads again/)
  d.state.seq = 3
  d.state.rows = [d.row]
  d.notice("linked")
  await t.waitFor(() => assert.ok(!d.router.has(d.sibling.conversation)))
  assert.ok((await d.bridge.liveSnapshot(id))?.base)
  assert.equal(d.saved().length, 2)
})

test("a joined multipart foreground edit replaces the saved page without another owner read", async t => {
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  d.state.revision++
  d.state.text = "edited-" + "x".repeat(300_000)
  const start = d.operations.length
  const first = await d.bridge.liveRead(id, { kind: "snapshot" })
  assert.ok(first.next)
  const part = { kind: "part" as const, record: first.record, offset: first.next }
  const [one, two] = await Promise.all([d.bridge.liveRead(id, part), d.bridge.liveRead(id, part)])
  assert.deepEqual(one, two)
  assert.equal(one.next, null)
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes("edited-"))))
  await d.offline()
  const snapshot = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, part => d.bridge.liveRead(id, part))
  assert.ok(snapshot.copy)
  assert.ok(JSON.stringify(snapshot.base).includes(d.state.text))
  assert.equal(d.operations.length - start, 2)
})

test("a narrow desktop lookup cannot reopen a hidden child or its hidden parent", async t => {
  const d = await pair(t)
  await d.filled()
  const id = d.row.conversation
  const child = d.agents[0]!.child
  for (const target of [child.conversation, id]) {
    d.hidden.add(threadArchiveKey({ kind: "live", id: target }))
    assert.equal(await d.bridge.remoteFin(id, child.thread), null)
    d.hidden.clear()
  }
  assert.equal((await d.bridge.remoteFin(id, child.thread))?.sessionId, child.session)
})

test("a hidden owner journal cannot finish a foreground read or serve the next part", async t => {
  const d = await pair(t, 0)
  await d.filled()
  const id = d.row.conversation
  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.text = "private"
  d.state.revision++
  d.state.before = async () => { sent.resolve(); await release.promise }
  const read = d.bridge.liveRead(id, { kind: "snapshot" })
  await sent.promise
  d.hidden.add(threadArchiveKey({ kind: "live", id }))
  release.resolve()
  await assert.rejects(read, /no longer shared/)
  await assert.rejects(d.bridge.liveRead(id, { kind: "part", record: randomUUID(), offset: 0 }), /no longer shared/)
  assert.ok(d.saved().every(body => !body.includes("private")))
  d.change({ type: "sessions-unlisted", sessions: [d.row.session] })
  assert.ok(d.saved().every(body => !body.includes(id)))
})

test("a quiet week expires unread pages without consuming queued work or losing the listing on restart", async t => {
  const d = await pair(t, 1)
  await d.filled()
  await d.offline()
  const { session, conversation } = d.row
  const message = { id: randomUUID(), session, conversation, from: randomUUID(), at: d.row.listedAt, text: "keep waiting" }
  d.state.waiting.push(message)
  d.change({ type: "messages-waiting", session, messages: [message] })
  const calls = d.calls.length
  t.mock.timers.enable({ apis: ["Date"], now: d.now + SYNC_WINDOW_MS + 60_000 })
  await assert.rejects(d.bridge.liveRead(conversation, { kind: "snapshot" }), /no copy/)
  assert.equal(d.router.listedWaiting(session), 1)
  assert.ok(d.router.has(conversation))
  assert.ok(d.router.has(d.sibling.conversation))
  await d.offline()
  await t.waitFor(() => assert.deepEqual(d.saved(), []))
  assert.equal(d.router.listedWaiting(session), 1)
  assert.ok(d.router.has(conversation))
  await assert.rejects(d.bridge.liveRead(conversation, { kind: "snapshot" }), /no copy/)
  await assert.rejects(d.bridge.remoteFin(conversation, d.agents[0]!.child.thread), /is off/)
  assert.equal(d.calls.length, calls)
})

test("a recently active Fin can be discovered through an old parent without dating its transcript anew", async t => {
  const d = await pair(t, 1, { old: true })
  assert.ok(Date.parse(d.row.activityAt) < d.now - SYNC_WINDOW_MS)
  const child = d.agents[0]!.child
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes(child.conversation))))
  assert.equal(d.saved().length, 1)
  assert.deepEqual(d.ids, [d.row.conversation, child.conversation])
  const linked = Promise.withResolvers<void>()
  d.state.beforeList = async () => linked.resolve()
  d.router.wake()
  await linked.promise
  const added = { ...d.sibling, thread: randomUUID(), session: randomUUID(), conversation: randomUUID(), activityAt: d.row.listedAt, fins: undefined }
  d.state.rows = [...d.state.rows, added]
  d.change({ type: "sessions-listed", sessions: d.state.rows })
  await d.filled(2)
  assert.deepEqual(d.ids, [d.row.conversation, child.conversation, added.conversation])
  await d.offline()
  assert.equal((await d.bridge.remoteFin(d.row.conversation, child.thread))?.sessionId, child.session)
  assert.ok((await d.bridge.liveSnapshot(child.conversation))?.copy)
  await assert.rejects(d.bridge.liveSnapshot(d.row.conversation), /no copy/)
})

test("long-running work can refresh an older Session without extending its quiet sibling", async t => {
  const d = await pair(t, 1, { old: true, busy: true })
  const id = d.row.conversation
  assert.equal(d.row.state, "working")
  assert.ok(Date.parse(d.row.activityAt) < d.now - SYNC_WINDOW_MS)
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes(id))))
  assert.ok(!d.saved().some(body => body.includes(d.sibling.conversation)))
  const settled = d.publish(d.now).find(row => row.conversation === id)!
  assert.equal(settled.activityAt, d.row.activityAt)
  d.change({ type: "sessions-listed", sessions: [settled] })
  await t.waitFor(() => assert.ok(!d.saved().some(body => body.includes(id))))
})

test("settlement downgrades an open waiting parent to roster only, invalidating its retained handles", async t => {
  const d = await pair(t, 1, { old: true, busy: "waiting" })
  assert.equal(d.row.state, "waiting")
  await d.filled(2)
  await d.offline()
  const id = d.row.conversation
  const snapshot = await d.bridge.liveSnapshot(id)
  assert.ok(snapshot?.history && snapshot.copy)
  const token = snapshot.history.token
  const detail = () => d.bridge.liveRead(id, { kind: "detail", token, at: { kind: "base", id: "answer" } })
  const part = await detail()
  const settled = d.publish(d.now)
  d.state.rows = settled
  d.change({ type: "sessions-listed", sessions: settled })
  await assert.rejects(detail(), /expired/)
  await assert.rejects(d.bridge.liveRead(id, { kind: "part", record: part.record, offset: 0 }), /expired/)
  await assert.rejects(d.bridge.liveSnapshot(id), /no copy/)
  await d.filled(1)
  const child = d.agents[0]!.child
  assert.ok(d.saved()[0]?.includes(child.conversation))
  await d.offline()
  await assert.rejects(d.bridge.liveSnapshot(id), /no copy/)
  assert.equal((await d.bridge.remoteFin(id, child.thread))?.sessionId, child.session)
  assert.ok((await d.bridge.liveSnapshot(child.conversation))?.copy)
  assert.equal(d.calls.length, 2)
})

test("old working and waiting Fins survive a cold open until settlement without renewing their idle sibling", async t => {
  const d = await pair(t, 3, { oldChildren: true })
  await d.filled(4)
  const id = d.row.conversation
  const busy = d.agents.filter(agent => agent.child.state?.kind !== "idle")
  assert.equal(busy.length, 2)
  assert.ok(busy.every(agent => d.saved().some(body => body.includes(agent.child.conversation))))
  await d.offline()
  for (const { child } of busy) {
    assert.equal((await d.bridge.remoteFin(id, child.thread))?.sessionId, child.session)
    assert.ok((await d.bridge.liveSnapshot(child.conversation))?.copy)
    await d.bridge.threadWatched(child.conversation, false)
  }
  d.state.rows = d.state.rows.map(row => ({ ...row, fins: row.fins?.map(fin => ({ ...fin, state: { kind: "idle" as const } })) }))
  d.change({ type: "sessions-listed", sessions: d.state.rows })
  await d.filled(2)
  await d.offline()
  for (const { child } of busy) {
    assert.equal((await d.bridge.remoteFin(id, child.thread))?.sessionId, child.session)
    const snapshot = await d.bridge.liveSnapshot(child.conversation)
    assert.equal(snapshot?.base, null)
    assert.deepEqual(snapshot?.blocks, [])
    assert.match(snapshot?.epoch ?? "", /^waiting-/)
  }
  assert.equal(d.calls.length, 4)
})

test("an unchanged listing after wake does not generate more reads for completed pages", async t => {
  const d = await pair(t, 3)
  await d.filled()
  const linked = Promise.withResolvers<void>()
  d.state.beforeList = async () => linked.resolve()
  d.router.wake()
  await linked.promise
  const added = { ...d.sibling, activityAt: d.row.activityAt, thread: randomUUID(), session: randomUUID(), conversation: randomUUID() }
  d.state.rows = [...d.state.rows, added]
  d.change({ type: "sessions-listed", sessions: [...d.state.rows] })
  await d.filled(6)
  assert.equal(d.calls.length, 6)
  assert.equal(d.ids.at(-1), added.conversation)
  assert.equal(d.watched.size, 0)
})

test("a cold Free sender can queue, edit by replacement ID and withdraw without history or a live send", async t => {
  const d = await pair(t, 0, { queue: true, mixed: true })
  await d.offline()
  const { conversation: id, session } = d.row
  const start = d.calls.length
  const requestId = randomUUID()
  const receipt = await d.bridge.livePrompt(id, requestId, "Review", [])
  assert.equal(receipt.status, "queued")
  assert.equal(d.state.waiting[0]?.session, session)
  const waiting = await d.bridge.liveSnapshot(id)
  assert.ok(waiting?.copy)
  assert.equal(waiting.base, null)
  assert.match(waiting.epoch!, /^waiting-/)
  assert.equal(waiting.requests[0]?.id, requestId)
  const edited = await d.bridge.liveEditQueued(id, { requestId, expectedText: "Review", change: { kind: "edit", text: "Revise" } })
  const replacement = edited.requests[0]!
  assert.notEqual(replacement.id, requestId)
  assert.equal(replacement.text, "Revise")
  const removed = await d.bridge.liveEditQueued(id, { requestId: replacement.id, expectedText: "Revise", change: { kind: "remove" } })
  assert.deepEqual(removed.requests, [])
  assert.deepEqual(d.state.waiting, [])
  assert.equal(d.calls.length, start)
})

test("a partial local suffix stays marked and a roster-only Fin can only hold a draft", async t => {
  const d = await pair(t, 1, { queue: true, long: true })
  const id = d.row.conversation
  const child = d.agents[0]!.child
  await d.filled()
  await d.offline()
  const partial = await d.bridge.liveSnapshot(id)
  assert.ok(partial?.copy?.partial)
  assert.ok(JSON.stringify(partial.base).includes("part-160"))
  assert.equal((await d.bridge.remoteFin(id, child.thread))?.sessionId, child.session)
  const start = d.calls.length
  await assert.rejects(d.bridge.livePrompt(child.conversation, randomUUID(), "Draft", []), /is off/)
  assert.deepEqual(d.state.waiting, [])
  assert.equal(d.calls.length, start)
})

test("free desktop opens the exact published output, then reopens small copies offline after a restart", async t => {
  const d = await pair(t)
  const { media, root, snapshot, checked, read } = await d.output()
  const id = d.row.conversation
  const path = join(root, "report.md")
  const doc = "# Results\n\n" + "Example data. ".repeat(4096)
  snapshot.blocks.push({ type: "tool", id: "write", status: "completed", effects: [{ kind: "create", path, content: doc }] })
  await writeFile(path, "unrelated replacement")
  await d.filled()
  assert.equal(checked.length, 0)
  const start = d.state.bytes
  const opened = performance.now()
  const concurrent = await Promise.all(Array.from({ length: 8 }, () => d.bridge.readLiveFile(id, path)))
  assert.ok(concurrent.every(file => file.contents === doc))
  assert.equal(d.calls.filter(channel => channel === "mako:read-live-file").length, 1)
  t.diagnostic(JSON.stringify({ coldMs: performance.now() - opened, payload: Buffer.byteLength(doc), wireBytes: d.state.bytes - start, checks: checked.length }))
  assert.equal(checked.length, 1)
  assert.ok((await d.bridge.readLiveFile(id, path, "preview")).withheld)
  assert.ok((await read(id, path)).withheld)
  for (const caller of ["gateway:web:browser", "gateway:runtime:machine"]) {
    assert.ok((await withHostClient(caller, () => read(id, path))).withheld)
  }
  const examples = [
    ["image.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aL8AAAAASUVORK5CYII=", "base64")],
    ["report.pdf", Buffer.from("%PDF-1.4\n%%EOF")],
    ["page.html", Buffer.from("<h1>Sales</h1>")],
  ] as const
  for (const [name, data] of examples) {
    const link = join(root, name)
    await writeFile(link, data)
    await media.show(link, { conversation: id })
    await rm(link)
    const file = await d.bridge.readLiveFile(id, link)
    assert.equal(file.generatedSha256, createHash("sha256").update(data).digest("hex"))
    if (name === "page.html") assert.equal(file.contents, data.toString())
    else assert.ok(file.previewUrl?.endsWith(data.toString("base64")))
  }
  const movie = join(root, "capture.mp4")
  const recording = Buffer.alloc(1024 * 1024, 5)
  Buffer.from("000000186674797069736f6d0000020069736f6d6d703431", "hex").copy(recording)
  await writeFile(movie, recording)
  const kept = await media.show(movie, { conversation: id })
  await rm(movie)
  const before = d.state.bytes
  const video = await d.bridge.readLiveFile(id, movie)
  assert.ok(video.previewUrl)
  const grant = await verifyFilePreview(video.previewUrl)
  assert.equal(grant.kind, "owned")
  assert.equal((await verifyFilePreview(grant.url)).kind, "file")
  assert.ok(d.state.bytes - before < 4096)
  t.diagnostic(JSON.stringify({ video: kept.bytes, openBytes: d.state.bytes - before }))
  const renditions = new MediaRenditions({ folder: join(root, "renders"), helper: async () => undefined })
  let fetched = 0
  const owned = new OwnedFiles({ folder: join(root, "cache"), fetch: async (owner, url) => {
    assert.deepEqual(owner, { kind: "device", deviceId: d.mac })
    fetched++
    return readSignedFile(new Request(url), renditions)
  } })
  const load = () => readSignedFile(new Request(video.previewUrl!, { headers: { range: "bytes=0-31" } }), renditions, owned)
  for (const response of await Promise.all([load(), load()])) {
    assert.equal(response.status, 206)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), recording.subarray(0, 32))
  }
  assert.equal(fetched, 1)
  assert.equal((await load()).status, 206)
  assert.equal(fetched, 1)
  recording[1024] = 6
  await writeFile(kept.file, recording)
  assert.ok((await d.bridge.readLiveFile(id, movie)).withheld)
  const other = join(root, "other.md")
  snapshot.blocks.push({ type: "text", id: "link", text: other })
  await writeFile(other, "not shared")
  assert.ok((await d.bridge.readLiveFile(id, other)).withheld)
  const calls = d.calls.length
  await d.offline()
  const samples = []
  for (let i = 0; i < 50; i++) {
    const start = performance.now()
    assert.equal((await d.bridge.readLiveFile(id, path)).contents, doc)
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  t.diagnostic(JSON.stringify({ offlineP50: samples[24], offlineP95: samples[47], additionalReads: d.calls.length - calls }))
  for (const [name, data] of examples) {
    const file = await d.bridge.readLiveFile(id, join(root, name))
    assert.equal(file.generatedSha256, createHash("sha256").update(data).digest("hex"))
  }
  for (const link of [movie, other]) await assert.rejects(d.bridge.readLiveFile(id, link), /isn’t saved/)
  await assert.rejects(d.bridge.readLiveFile(d.sibling.conversation, path), /isn’t saved/)
  assert.equal(d.calls.length, calls)
  d.state.enrolled = false
  await assert.rejects(d.bridge.readLiveFile(id, path))
})

async function reported(t: TestContext) {
  const d = await pair(t)
  const { snapshot, root, data } = await d.output()
  const child = d.agents[0]!.child
  const id = d.row.conversation
  const path = join(data(child.thread), "report.md")
  await mkdir(data(child.thread), { recursive: true })
  await writeFile(path, "first")
  const sha256 = createHash("sha256").update("first").digest("hex")
  const artifact = { kind: "file" as const, ref: path, sha256 }
  snapshot.requests.push({ id: "wake", text: "", attachments: [], status: "completed", digest: { notices: [{
    id: "notice", label: "Reader", fin: { name: "Reader", harness: "claude" }, from: child.session,
    report: { child: ThreadIdSchema.parse(child.thread), summary: "Report", ownerGeneration: 1, id: "report", at: Date.now(), status: "done", artifacts: [artifact] },
  }] } })
  await d.filled()
  return { d, child, id, path, data, root, snapshot, artifact }
}

test("a late parent file reply cannot cross a producer withdrawal and re-admission", async t => {
  const { d, id, path } = await reported(t)
  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.before = async () => { sent.resolve(); await release.promise }
  const pending = Promise.allSettled([d.bridge.readLiveFile(id, path)])
  try {
    await sent.promise
    d.state.before = async () => {}
    const removed = d.agents.pop()!
    await d.bridge.liveRead(id, { kind: "snapshot" })
    await d.filled(2)
    d.agents.push(removed)
    await d.bridge.liveRead(id, { kind: "snapshot" })
    await d.filled()
  } finally { release.resolve() }
  assert.equal((await pending)[0]!.status, "rejected")
  await d.offline()
  await assert.rejects(d.bridge.readLiveFile(id, path), /isn’t saved/)
})

test("a reported document requires the exact local Fin, both grants, its data root and the original bytes", async t => {
  const { d, child, id, path, data, root, snapshot, artifact } = await reported(t)
  const picture = join(data(child.thread), "proof.png")
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aL8AAAAASUVORK5CYII=", "base64")
  await writeFile(picture, bytes)
  snapshot.requests[0]!.digest!.notices[0]!.report.artifacts!.push({
    kind: "screenshot", ref: picture, sha256: createHash("sha256").update(bytes).digest("hex"),
  })
  assert.ok((await d.bridge.readLiveFile(id, picture)).previewUrl?.endsWith(bytes.toString("base64")))
  const nested = join(data(child.thread), "nested")
  const outside = join(root, "outside")
  await mkdir(outside)
  await symlink(outside, nested, process.platform === "win32" ? "junction" : "dir")
  await writeFile(join(outside, "report.md"), "first")
  artifact.ref = join(nested, "report.md")
  assert.ok((await d.bridge.readLiveFile(id, artifact.ref)).withheld)
  artifact.ref = path
  const file = await d.bridge.readLiveFile(id, path)
  assert.equal(file.contents, "first")
  assert.equal(file.reportedBy?.conversation, child.conversation)
  const removed = d.agents.shift()!
  assert.ok((await d.bridge.readLiveFile(id, path)).withheld, "a stale journal roster cannot grant access")
  d.agents.unshift(removed)
  await writeFile(path, "later")
  assert.ok((await d.bridge.readLiveFile(id, path)).withheld)
  const target = join(root, "other.md")
  await writeFile(target, "first")
  await writeFile(path, "first")
  await withLinkedEvidence(path, async () => assert.ok((await d.bridge.readLiveFile(id, path)).withheld))
  artifact.ref = target
  assert.ok((await d.bridge.readLiveFile(id, target)).withheld)
  artifact.ref = path
  assert.equal((await d.bridge.readLiveFile(id, path)).contents, "first")
  await d.offline()
  assert.equal((await d.bridge.readLiveFile(id, path)).contents, "first")
  assert.ok((await d.bridge.readLiveFile(id, picture)).previewUrl?.endsWith(bytes.toString("base64")))
  d.state.rows = d.state.rows.map(row => ({ ...row, fins: [] }))
  await d.offline()
  await assert.rejects(d.bridge.readLiveFile(id, path), /isn’t saved/)
})

test("output grants reject ambiguous paths, observed edits, hidden values and an account change during delivery", async t => {
  const d = await pair(t)
  const { snapshot, root, media } = await d.output()
  const id = d.row.conversation
  const path = join(root, "note.md")
  await d.filled()
  const rejected = async () => {
    const file = await d.bridge.readLiveFile(id, path)
    assert.ok(file.withheld && !file.contents && !file.previewUrl && !file.generatedSha256)
  }
  snapshot.blocks.push({ type: "tool", id: "observed", status: "completed", effects: [
    { kind: "command", command: "read", named: [path] }, { kind: "create", path, content: "observed", seen: true },
  ] })
  await rejected()
  const effect = { kind: "write" as const, path, content: "private marker" }
  snapshot.blocks.push({ type: "tool", id: "written", status: "completed", effects: [effect] })
  await rejected()
  effect.content = "x".repeat(256 * 1024 + 1)
  await rejected()
  effect.content = "earlier"
  snapshot.blocks.push({ type: "tool", id: "other", status: "completed", effects: [{ ...effect, content: "later" }] })
  await rejected()
  snapshot.blocks.pop()
  const page = join(root, "reused.html")
  snapshot.blocks.push({ type: "tool", id: "page", status: "completed", effects: [{ kind: "write", path: page, content: "first" }] })
  for (const content of ["first", "second"]) {
    await writeFile(page, content)
    await media.show(page, { conversation: id })
  }
  assert.ok((await d.bridge.readLiveFile(id, page)).withheld)
  const bogus = join(root, "image.png")
  await writeFile(bogus, "plain text")
  await media.show(bogus, { conversation: id })
  assert.ok((await d.bridge.readLiveFile(id, bogus)).withheld)
  d.state.before = async () => { d.state.enrolled = false }
  await assert.rejects(d.bridge.readLiveFile(id, path), /Session has changed/)
})

for (const newer of ["refusal", "replacement"]) test(`a late output cannot undo a newer ${newer} after a batch`, async t => {
  const d = await pair(t)
  const { snapshot, root } = await d.output()
  const id = d.row.conversation
  const path = join(root, "one.md")
  const write = { kind: "write" as const, path, content: "first" }
  snapshot.blocks.push({ type: "tool", id: "write", status: "completed", effects: [write] })
  await d.filled()
  const open = () => d.bridge.readLiveFile(id, path)
  assert.equal((await open()).contents, "first")
  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.before = async () => { sent.resolve(); await release.promise }
  const older = open()
  try {
    await sent.promise
    d.state.before = async () => {}
    await t.waitFor(() => assert.ok(d.watched.has(id)))
    // A compact batch can retire joined reads without changing the listing or its revision.
    d.batch()
    await t.waitFor(() => assert.ok(d.events.some(event => event.type === "live-batch")))
    if (newer === "refusal") snapshot.blocks.pop()
    else write.content = "second"
    const current = await open()
    if (newer === "refusal") assert.ok(current.withheld)
    else assert.equal(current.contents, "second")
  } finally {
    release.resolve()
    await older
  }
  await d.offline()
  if (newer === "refusal") await assert.rejects(open(), /isn’t saved/)
  else assert.equal((await open()).contents, "second")
})

test("foreground output opens queue ahead of previews without running more than two reads", async t => {
  const d = await pair(t)
  const release = Promise.withResolvers<void>()
  const { snapshot, root, artifacts, checked } = await d.output(() => release.promise)
  const paths = ["first", "second", "third"].map(name => join(root, name + ".md"))
  snapshot.blocks.push({ type: "tool", id: "write", status: "completed",
    effects: paths.map(path => ({ kind: "create", path, content: path })) })
  await withHostClient("gateway:desktop:reader", async () => {
    const open = (path: string, purpose?: "preview") => artifacts.lookup(d.row.conversation, path, purpose)!()
    const one = open(paths[0]!)
    const two = open(paths[1]!)
    const preview = open(join(root, "page.png"), "preview")
    const waiting = Array.from({ length: 3 }, (_, i) => open(join(root, i + ".png"), "preview"))
    await assert.rejects(open(join(root, "overflow.png"), "preview"), /reading several files/)
    const three = open(paths[2]!)
    assert.equal(checked.length, 2)
    release.resolve()
    const files = await Promise.all([one, two, three])
    assert.deepEqual(files.map(file => file?.contents), paths)
    assert.equal(await preview, undefined)
    await Promise.all(waiting)
    assert.deepEqual(checked.slice(0, 3), paths)
  })
})

test("first offline open reuses a whole write and a verified show without a foreground read", async t => {
  const document = "# Delivery\n" + "x".repeat(1024)
  const html = "<h1>Delivered</h1>"
  const d = await pair(t, 1, { publishOutputs: async (media, row, root, blocks) => {
    const path = join(root, "chart.html")
    await writeFile(path, html)
    const shown = await media.show(path, { conversation: row.conversation })
    await rm(path)
    blocks.push(
      { type: "tool", id: "write", status: "completed", at: Date.now(),
        effects: [{ kind: "write", path: join(root, "report.md"), content: document }] },
      { type: "tool", id: "shown", status: "completed", at: Date.now(),
        details: [{ type: "media", via: "show", files: [{ path, digest: shown.digest }] }] },
    )
  } })
  await d.filled()
  assert.equal(d.calls.length, 3)
  assert.equal(d.state.proofs, 2)
  assert.equal(d.state.offeredBytes, Buffer.byteLength(html))
  assert.ok(d.calls.every(call => call === "mako:live-read"))
  assert.ok(d.operations.every(call => call.passive))
  assert.ok(d.saved().every(page => !page.includes("Delivery") && !page.includes("chart.html")))
  const start = performance.now()
  await d.offline()
  const opened = performance.now()
  for (const [name, content] of [["report.md", document], ["chart.html", html]] as const) {
    const file = await d.bridge.readLiveFile(d.row.conversation, join(d.root, name))
    assert.equal(file.contents, content)
    assert.equal(file.generatedSha256, createHash("sha256").update(content).digest("hex"))
  }
  assert.equal(d.calls.length, 3)
  t.diagnostic(JSON.stringify({ calls: d.calls.length, requests: d.state.requestBytes, replies: d.state.bytes,
    addedBodies: d.state.offeredBytes, restartMs: opened - start, firstTwoMs: performance.now() - opened }))
  await assert.rejects(d.bridge.readLiveFile(d.sibling.conversation, join(d.root, "report.md")), /isn’t saved/)
})

test("passive pages skip large files, missing proofs, expired or partial writes and withheld text", async t => {
  const d = await pair(t, 1, { publishOutputs: async (media, row, root, blocks) => {
    const path = join(root, "page.html")
    await writeFile(path, "a".repeat(16 * 1024 + 1))
    const shown = await media.show(path, { conversation: row.conversation })
    const at = Date.now()
    blocks.push(
      { type: "tool", id: "shown", status: "completed", at,
        details: [{ type: "media", via: "show", files: [{ path, digest: shown.digest }, { path: join(root, "other.png") }] }] },
      { type: "tool", id: "old", status: "completed", at: at - SYNC_WINDOW_MS - 1, effects: [{ kind: "write", path: join(root, "old.md"), content: "old" }] },
      { type: "tool", id: "masked", status: "completed", at, effects: [{ kind: "write", path: join(root, "private.md"), content: "private marker" }] },
      { type: "tool", id: "partial", status: "completed", at, input: "z".repeat(4096), effects: [{ kind: "write", path: join(root, "partial.md"), content: "partial" }] },
      { type: "text", text: path },
    )
  } })
  await d.filled()
  assert.equal(d.state.proofs, 0)
  assert.equal(d.state.offeredBytes, 0)
  await d.offline()
  await assert.rejects(d.bridge.readLiveFile(d.row.conversation, join(d.root, "page.html")), /isn’t saved/)
  assert.equal(d.calls.length, 3)
})

test("duplicate shows reuse one body across Threads without giving sibling Sessions a reference", async t => {
  const html = "<h1>Chart</h1>".padEnd(16 * 1024)
  const d = await pair(t, 12, { includeChildren: true, publishOutputs: async (media, row, root, blocks) => {
    const path = join(root, row.thread + ".html")
    await writeFile(path, html)
    const shown = await media.show(path, { conversation: row.conversation })
    await rm(path)
    blocks.push({ type: "tool", id: "shown", status: "completed", at: Date.now(),
      details: [{ type: "media", via: "show", files: [{ path, digest: shown.digest }] }] })
  } })
  await d.filled()
  const requests = d.calls.length
  assert.equal(requests, 14)
  assert.equal(d.state.proofs, 13)
  assert.equal(d.state.offeredBytes, html.length)
  const db = new DatabaseSync(join(d.root, d.windows, "peer-reading.db"), { readOnly: true })
  try {
    const stored = db.prepare("SELECT count(*) AS refs,(SELECT sum(length(content)) FROM output_bytes) AS bytes FROM outputs").get()
    assert.deepEqual({ ...stored }, { refs: 13, bytes: html.length })
    t.diagnostic(JSON.stringify({ requests, replies: d.state.bytes, ...stored }))
  } finally { db.close() }
  await d.offline()
  const id = d.row.conversation
  const fin = await d.bridge.remoteFin(id, d.agents.at(-1)!.child.thread)
  assert.ok(fin)
  const path = join(d.root, d.agents.at(-1)!.child.thread + ".html")
  assert.equal((await d.bridge.readLiveFile(d.agents.at(-1)!.child.conversation, path)).contents, html)
  await assert.rejects(d.bridge.readLiveFile(id, path), /isn’t saved/)
  await assert.rejects(d.bridge.readLiveFile(d.sibling.conversation, join(d.root, d.row.thread + ".html")), /isn’t saved/)
  assert.equal(d.calls.length, requests)
})

test("a shown page already delivered as a whole write does not travel a second time", async t => {
  const content = "<h1>Delivered in history</h1>"
  const d = await pair(t, 1, { publishOutputs: async (media, row, root, blocks) => {
    const path = join(root, "chart.html")
    await writeFile(path, content)
    const shown = await media.show(path, { conversation: row.conversation })
    await rm(path)
    blocks.push(
      { type: "tool", id: "write", status: "completed", at: Date.now(), effects: [{ kind: "write", path, content }] },
      { type: "tool", id: "shown", status: "completed", at: Date.now(),
        details: [{ type: "media", via: "show", files: [{ path, digest: shown.digest }] }] },
    )
  } })
  await d.filled()
  assert.equal(d.state.proofs, 1)
  assert.equal(d.state.offeredBytes, 0)
  await d.offline()
  assert.equal((await d.bridge.readLiveFile(d.row.conversation, join(d.root, "chart.html"))).contents, content)
})

test("36 Threads with two whole reports each open all 72 offline without requesting a file", async t => {
  const reports: Array<{ conversation: string; thread: string; path: string; content: string }> = []
  let count = 0
  const d = await pair(t, 37, { includeChildren: true, publishOutputs: async (_, row, root, blocks) => {
    if (++count <= 2) return
    for (const suffix of ["a", "b"]) {
      const path = join(root, row.thread + suffix + ".md")
      const content = (row.thread + suffix).padEnd(8192)
      blocks.push({ type: "tool", id: suffix, at: Date.now(), status: "completed", effects: [{ kind: "write", path, content }] })
      reports.push({ conversation: row.conversation, thread: row.thread, path, content })
    }
  } })
  await d.filled()
  assert.equal(reports.length, 72)
  assert.equal(d.calls.length, 39)
  assert.equal(d.state.proofs, 72)
  assert.equal(d.state.offeredBytes, 0)
  const db = new DatabaseSync(join(d.root, d.windows, "peer-reading.db"), { readOnly: true })
  try {
    const stored = db.prepare("SELECT count(*) AS refs,(SELECT sum(length(content)) FROM output_bytes) AS bytes FROM outputs").get()
    assert.deepEqual({ ...stored }, { refs: 72, bytes: 72 * 8192 })
    t.diagnostic(JSON.stringify({ calls: d.calls.length, replies: d.state.bytes, ...stored }))
  } finally { db.close() }
  await d.offline()
  const warm = []
  for (const [i, report] of reports.entries()) {
    if (i % 2 === 0) await d.bridge.remoteFin(d.row.conversation, report.thread)
    const open = () => d.bridge.readLiveFile(report.conversation, report.path)
    assert.equal((await open()).contents, report.content)
    const start = performance.now()
    assert.equal((await open()).contents, report.content)
    warm.push(performance.now() - start)
  }
  for (const report of reports) assert.equal((await d.bridge.readLiveFile(report.conversation, report.path)).contents, report.content)
  warm.sort((a, b) => a - b)
  assert.equal(d.calls.length, 39)
  t.diagnostic(JSON.stringify({ warmP50: warm[35], warmP95: warm[68] }))
})

test("an owner resends a lost show until the recipient acknowledges the verified bytes", async t => {
  const d = await pair(t)
  await d.filled()
  const { root, snapshot, media, artifacts } = await d.output()
  const id = d.row.conversation
  const path = join(root, "shown.html")
  const page = "<h1>test</h1>"
  await writeFile(path, page)
  const shown = await media.show(path, { conversation: id })
  assert.ok(shown.digest)
  snapshot.blocks.push({ type: "tool", id: "shown", status: "completed", at: Date.now(),
    details: [{ type: "media", via: "show", files: [{ path, digest: shown.digest }] }] })
  const view = new LiveHistoryReader().capture(snapshot)
  const offer = (known: string[]) => withHostClient("gateway:desktop:reader", () => artifacts.offer(id, view, known))
  const body = Buffer.from(page).toString("base64")
  assert.equal((await offer([]))?.[0]?.data, body)
  assert.equal((await offer([]))?.[0]?.data, body)
  const duplicate = await offer([shown.digest])
  assert.equal(duplicate?.[0]?.sha256, shown.digest)
  assert.equal(duplicate?.[0]?.data, undefined)
  assert.equal((await offer([]))?.[0]?.data, body)
})

test("partial output evidence never revives a prior write at the same path", async t => {
  const d = await pair(t)
  const { snapshot, root } = await d.output()
  const id = d.row.conversation
  const path = join(root, "prior.md")
  const write = { kind: "write" as const, path, content: "first" }
  snapshot.blocks.push({ type: "tool", id: "write", status: "completed", effects: [write] })
  await d.filled()
  for (const effect of [
    { kind: "modify", path }, { kind: "rename", from: path, to: path + ".old" }, { kind: "rename", from: path + ".old", to: path },
    { kind: "delete", path }, { kind: "create", path, seen: true }, { kind: "write", path },
  ] as const) {
    snapshot.blocks.push({ type: "tool", id: "later", status: "completed", effects: [effect] })
    assert.ok((await d.bridge.readLiveFile(id, path)).withheld, effect.kind)
    snapshot.blocks.pop()
  }
  for (const incomplete of [{ unfinished: true }, { contentOmitted: true }, { historyRest: { index: 0, length: 6 } }] as const) {
    snapshot.blocks.push({ type: "tool", id: "partial", status: "completed", effects: [write], ...incomplete })
    assert.ok((await d.bridge.readLiveFile(id, path)).withheld)
    snapshot.blocks.pop()
  }
})

// The branch is a listed Fin of one parent and lies beyond the listed hundred of the other.
for (const count of [1, 101]) test(`a working parent with ${count} ${count === 1 ? "Fin" : "Fins"} checks only its branches again, never the Fins beneath them`, async t => {
  const d = await pair(t, count, { smallTree: true })
  await d.filled(count + 5)
  const branch = d.agents.at(-1)!.child
  const middle = d.nested[0]!.child
  const leaves = d.third.map(({ child }) => child.conversation)
  const calls = d.ids.length
  const list = (step: number) => {
    const at = new Date().toISOString()
    const row = { ...d.row, listedAt: at, activityAt: at, changedAt: at, title: "Step " + step, displayRevision: ++d.state.revision }
    d.state.rows = [row, d.sibling]
    d.change({ type: "sessions-listed", sessions: [row] })
    return row
  }
  list(1)
  // Nothing beneath the changed listing opens until each ancestor has answered.
  assert.equal(d.router.has(middle.conversation), false)
  for (const id of [middle.conversation, ...leaves]) assert.ok(d.saved().some(body => body.includes(id)))
  const next = list(2)
  await t.waitFor(() => assert.equal(new Set(d.ids.slice(calls)).size, 3), { timeout: 20_000 })
  await t.waitFor(async () => assert.ok((await d.routes()).split(next.listedAt).length > leaves.length + 1), { timeout: 5000 })
  assert.deepEqual(new Set(d.ids.slice(calls)), new Set([d.row.conversation, branch.conversation, middle.conversation]))
  await d.offline()
  assert.equal((await d.bridge.remoteFin(d.row.conversation, branch.thread))?.sessionId, branch.session)
  assert.equal((await d.bridge.remoteFin(branch.conversation, middle.thread))?.sessionId, middle.session)
  assert.equal((await d.bridge.remoteFin(middle.conversation, d.third[0]!.child.thread))?.sessionId, d.third[0]!.child.session)
  assert.ok((await d.bridge.liveSnapshot(leaves[0]!))?.copy)
})

for (const change of ["clock", "display revision"]) test(`a new listing ${change} suspends open overflow Fins until one matching parent page returns`, async t => {
  const d = await pair(t, 102)
  await d.filled()
  await d.offline()
  const parent = d.row.conversation
  const child = d.agents.at(-1)!.child
  const id = child.conversation
  const open = () => d.bridge.remoteFin(parent, child.thread)
  await open()
  const other = d.agents.at(-2)!.child
  await d.bridge.remoteFin(parent, other.thread)
  const before = await d.bridge.liveSnapshot(id)
  assert.ok(before?.copy)
  const count = d.ids.length
  const next = { ...d.row, listedAt: new Date().toISOString(), ...change === "display revision" && { displayRevision: ++d.state.revision } }
  d.state.rows = [next, d.sibling]
  const emitted = d.events.length
  d.change({ type: "sessions-listed", sessions: [next] })
  assert.equal(d.router.has(id), false)
  assert.equal(d.router.has(other.conversation), false)
  const removals = d.events.slice(emitted).filter(event => event.type === "live-unlisted")
  assert.equal(removals.length, 1)
  const removed = decodeRuntimeEvent<Extract<HostEvent, { type: "live-unlisted" }>>(removals[0]!.payload)
  assert.deepEqual(new Set(removed.ids), new Set([id, other.conversation]))
  assert.equal(d.listedFins(), 100)
  await assert.rejects(open())
  assert.ok(d.saved().some(body => body.includes(id)))
  await d.offline()
  assert.equal(d.listedFins(), 100)
  await assert.rejects(open())
  assert.equal(d.ids.length, count)
  assert.ok(d.saved().some(body => body.includes(id)))
  await d.online()
  await t.waitFor(() => assert.equal(d.ids.length, count + 1))
  // The router coalesces writes for a full second, exactly the default waitFor deadline.
  // Allow the atomic write to finish before checking the persisted proof.
  await t.waitFor(async () => assert.ok((await d.routes()).includes(next.listedAt)), { timeout: 3000 })
  // Keep the owner online past the refresh interval. A later head on this same device
  // cannot finish until the scheduler has examined both reactivated Fins.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  t.mock.timers.tick(11_000)
  const later = { ...d.row, thread: randomUUID(), session: randomUUID(), conversation: randomUUID(), fins: undefined }
  d.state.rows.push(later)
  d.change({ type: "sessions-listed", sessions: [later] })
  await t.waitFor(() => assert.ok(d.saved().some(body => body.includes(later.conversation))))
  assert.deepEqual(d.ids.slice(count), [parent, later.conversation])
  await d.offline()
  assert.equal(d.listedFins(), 102)
  await open()
  assert.deepEqual((await d.bridge.liveSnapshot(id))?.copy, before.copy)
})

for (const stored of [true, false]) test(`paired project setup skips a ${stored ? "remembered" : "new"} refusal and waits for publication`, async t => {
  let publisher: SessionPublisher | undefined
  const d = await pair(t, 0, { snapshot: "project", busy: true, projectPublisher: () => publisher })
  const fixture = d.snapshot!
  await d.filled()
  const { project, links, git } = fixture
  // The newest row is still listed, but its owner has withheld that journal.
  const newest = { ...d.sibling, thread: ThreadIdSchema.parse(randomUUID()), folder: d.row.folder, project: d.row.project, worktree: d.row.worktree,
    activityAt: new Date(d.now).toISOString(), changedAt: new Date(d.now).toISOString() }
  const denied = { folder: project.folder, source: { ...project.source, thread: newest.thread, conversation: newest.conversation, session: newest.session } }
  // A viewer-owned empty Session still carries the other platform's project path.
  const stale: ListedSession = { ...newest, thread: ThreadIdSchema.parse(randomUUID()), session: SessionIdSchema.parse(randomUUID()),
    conversation: randomUUID(), runsOn: { kind: "device", deviceId: d.windows }, folder: project.folder, worktree: undefined }
  d.state.rows = [stale, newest, d.row]
  d.change({ type: "sessions-listed", sessions: [stale, newest] })
  // A newer event lands while the snapshot is in flight on the receiving desktop.
  d.state.beforeList = async () => d.change({ type: "messages-waiting", session: stale.session, messages: [] })
  if (stored) {
    d.hidden.add(threadArchiveKey({ kind: "live", id: newest.conversation }))
    await assert.rejects(d.bridge.liveRead(newest.conversation, { kind: "snapshot" }), /no longer shared/)
  }
  await d.restart()
  if (stored) {
    await assert.rejects(d.router.projectDevice(denied), /no longer shared/)
  }
  publisher = new SessionPublisher({
    enrollment: () => d.mac,
    rows: () => [d.row],
    schedule: () => {},
  })
  t.after(() => publisher?.close())
  assert.equal(publishedProject(project, "a", d.mac, []), false, "an empty inventory is a refusal")
  assert.equal(publishedProject(project, "a", d.windows, undefined), false)
  assert.equal(publishedProject(project, "another", d.mac, undefined), false)
  assert.equal(publishedProject(project, "a", d.mac, [{ ...d.row, generation: project.source.generation + 1 }]), false)
  const channel = placeLink(() => d.account(d.windows))
  t.after(() => channel.close())
  const send = (mode?: "candidate" | "paired" | "sync", request = project) =>
    channel.call({ kind: "device", device: d.mac, name: "Owner" }, "mako:project-source", deviceCallArgs(mode ? [request, mode] : [request]))
  const local = join(d.root, "viewer-links", "projects")
  let clones = 0
  let privateReads = 0
  let listed = false
  // A linked desktop can have a live installation grant without a GitHub sign-in ID.
  const desktop = {
    deviceId: async () => d.windows, accountId: () => "a",
    desktopGitRead: async ({ remote, folder, confirm }: { remote: string; folder: string; confirm?(id: string): boolean }, current: () => Promise<boolean>) => {
      assert.equal(remote, "https://github.com/example/engine")
      assert.ok(confirm?.("123"))
      assert.ok(await current())
      if (!listed) throw new UnlistedProjectSigner("123", () => listed)
      privateReads++
      localGit(d.root, "clone", "-q", fixture.main, folder)
      localGit(folder, "remote", "set-url", "origin", remote)
      return true
    },
  }
  const run = git.run.bind(git)
  git.run = async options => {
    if (options.args[0] !== "clone") return run(options)
    const remote = options.args.at(-2)!
    assert.equal(remote, "https://github.com/example/engine")
    const folder = options.args.at(-1)!
    clones++
    if (!stored) throw new Error("Private repository")
    const result = await run({ ...options, args: [...options.args.slice(0, -2), fixture.main, folder],
      env: { ...options.env, GIT_ALLOW_PROTOCOL: "file" } })
    localGit(folder, "remote", "set-url", "origin", remote)
    return result
  }
  let changed = 0
  let completed = 0
  const destination = () => d.router.projectDevice(project)
  const start = () => {
    const sync = new ProjectSync({
      git, destination: request => d.router.projectDevice(request), current: async () => false, folders: () => [],
      // SAFETY: only the enrolled desktop fields consumed during project preparation.
      account: () => ({ status: "signed-in", connection: "connected", account: { id: "a" }, device: { id: d.windows } }) as never,
      watch: recent => d.router.watchRecentProjects(recent),
      read: async (request, mode) => {
        assert.deepEqual(request, stored || request.source.session === project.source.session ? project : denied)
        return send(mode, request)
      },
      changed: id => { assert.equal(id, project.source.conversation); changed++ },
    }, links, new PlacedCheckouts({ git, projects: local, known: () => ["/Users/someone/old/project"], desktop: () => desktop }))
    const prepare = sync.prepare.bind(sync)
    sync.prepare = async (...args) => {
      try { return await prepare(...args) } finally { completed++ }
    }
    sync.refresh()
    t.after(() => sync.close())
    return sync
  }
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() })
  const first = start()
  t.mock.timers.tick(1)
  await t.waitFor(() => assert.equal(completed, 1))
  assert.equal(clones, 0)
  assert.equal(changed, 0)
  assert.equal(d.calls.filter(name => name === "mako:project-source").length, 1)
  assert.equal(publisher.listed(), undefined)
  publisher.report({ link: await createFakeGateway().connectRuntime(), served: {
    version: LINK_VERSION, live: () => true, ephemeral: () => true, sessions: () => true,
  } })
  assert.equal(publisher.listed()?.length, 1)
  if (stored) {
    const preview = await first.here(denied)
    assert.ok("preview" in preview)
    assert.deepEqual(preview.preview.repositories, [{ path: "", remote: "https://github.com/example/engine" }])
    assert.equal(clones, 0, "Start here checked a different published Session without preparing the checkout")
    await assert.rejects(first.here({ ...denied, folder: "/other" }), /changed/)
    await assert.rejects(first.here({ ...denied, source: { ...denied.source, generation: denied.source.generation + 1 } }), /changed/)
    await assert.rejects(first.here(denied, { ...preview.preview, repositories: [] }), /project changed/)
    assert.equal(clones, 0)
  }
  t.mock.timers.tick(30_000)
  if (!stored) {
    // No foreground action or existing mapping can help this first automatic checkout.
    await t.waitFor(() => assert.equal(completed, 2))
    t.mock.timers.tick(500)
  }
  await t.waitFor(() => assert.equal(completed, 3), { timeout: 4000 })
  if (!stored) {
    assert.equal(changed, 0)
    assert.equal(privateReads, 0)
    for (let i = 0; i < 20; i++) first.recent.signerChanged()
    t.mock.timers.tick(300_000)
    assert.equal(clones, 1, "neither time nor unrelated trust refreshes retry Git")
    listed = true
    for (let i = 0; i < 20; i++) first.recent.signerChanged()
    t.mock.timers.tick(500)
    await t.waitFor(() => assert.equal(changed, 1), { timeout: 2000 })
  }
  assert.equal(privateReads, stored ? 0 : 1)
  assert.equal(changed, 1)
  assert.equal(clones, stored ? 1 : 2)
  const found = () => links.resolve(git, "", project, destination, send, () => [])
  assert.equal(await found(), join(local, "engine"))
  const receipts = join(d.root, "viewer-links", "project-links")
  const stamps = async () => Promise.all((await readdir(receipts, { recursive: true })).sort().map(async path =>
    (await stat(join(receipts, path), { bigint: true })).mtimeNs))
  const before = await stamps()
  assert.ok(before.length)
  first.close()
  const restarted = start()
  t.mock.timers.tick(1)
  if (!stored) {
    await t.waitFor(() => assert.equal(completed, 5))
    t.mock.timers.tick(500)
  }
  await t.waitFor(() => assert.equal(changed, 2))
  assert.equal(await found(), join(local, "engine"))
  assert.equal(clones, stored ? 1 : 2)
  assert.deepEqual(await stamps(), before, "restart revalidates without rewriting the receipt")
  assert.equal(privateReads, stored ? 0 : 1)
  assert.deepEqual(await restarted.source(denied), project)
  assert.deepEqual(await restarted.here(denied), { folder: join(local, "engine") })
  assert.equal(clones, stored ? 1 : 2)
  if (stored) {
    await assert.rejects(d.router.projectDevice(denied), /no longer shared/, "the refused Thread remains refused")
  }
})

test("a paired desktop prepares a signed worktree before opening and can read it after the owner goes offline", async t => {
  const d = await pair(t, 0, { snapshot: true })
  const open = () => d.router.savedWorktree(d.row.session)
  await t.waitFor(() => {
    const held = open()
    assert.ok(held)
    held.close()
  }, { timeout: 10_000 })
  const reads = () => d.operations.filter(op => op.op === "host.peer-workspace")
  assert.deepEqual(reads(), [{ op: "host.peer-workspace", passive: true }])
  await d.offline()
  const held = open()
  assert.ok(held)
  assert.equal(held.read("", "work", "work")?.bytes.toString(), "dirty")
  assert.equal(held.read("", "work", "index")?.bytes.toString(), "staged")
  assert.equal(held.read("", "new", "work")?.bytes.toString(), "untracked")
  assert.equal(reads().length, 1)
  assert.ok(d.snapshot)
  d.snapshot.revoke()
  d.router.refreshWorktrees()
  assert.throws(() => held.read("", "work", "work"))
  held.close()
  assert.equal(open(), undefined)
})

test("a signed Git inventory reopens offline against the exact local receipt", async t => {
  const d = await pair(t, 0, { snapshot: "base" })
  assert.ok(d.snapshot)
  const { links, destination, project, ownerLinks } = d.snapshot
  const open = () => d.router.savedWorktree(d.row.session)
  const ready = () => t.waitFor(() => {
    const view = open()
    assert.ok(view?.members[0]?.base)
    view.close()
  }, { timeout: 10_000 })
  await ready()
  const reads = () => d.operations.filter(op => op.op === "host.peer-workspace")
  assert.deepEqual(reads(), Array.from({ length: 2 }, () => ({ op: "host.peer-workspace", passive: true })))
  await d.filled()
  const viewRequest = { ...project, id: d.row.conversation, branch: "owner" }
  const catalog = () => d.router.readSavedWorktree(viewRequest)
  assert.equal(await catalog(), null, "a connected owner always takes precedence")
  const allowed = await d.home.worktreePermission(project)
  assert.ok(allowed())
  const pause = ownerLinks.sync({ account: "a", device: d.mac, roots: [{ device: d.mac, folder: project.folder }] }, false)
  assert.ok(!allowed())
  await pause
  assert.ok(!(await d.home.worktreePermission(project))())
  await ownerLinks.sync({ account: "a", device: d.mac, roots: [{ device: d.mac, folder: project.folder }] }, true)
  assert.ok(!allowed(), "re-enabling cannot revive the earlier permission")
  await d.offline()
  await ready()
  const transcript = await d.bridge.liveSnapshot(viewRequest.id)
  assert.ok(transcript?.copy)
  assert.equal(transcript.threadId, project.source.thread)
  assert.equal(transcript.sessionId, project.source.session)
  const summary = d.router.summaries().find(item => item.session.id === viewRequest.id)
  assert.deepEqual(summary?.rail?.source, project.source)
  assert.equal(summary?.rail?.worktree?.branch, viewRequest.branch)
  const listed = await catalog()
  assert.ok(listed?.kind === "catalog")
  assert.ok(listed.members[0]?.base)
  assert.deepEqual(listed.members[0]?.files, [
    { path: "new", staged: false, unstaged: false, untracked: true, deleted: false },
    { path: "work", staged: true, unstaged: true, untracked: false, deleted: false },
  ])
  const file = (path: string, layer: "head" | "index" | "work" = "work", revision = listed.revision) =>
    d.router.readSavedWorktree({ ...viewRequest, file: { path, slot: "", layer, revision } })
  const source = project.source
  for (const change of [{ account: "other" }, { device: "other" }, { thread: "other" }, { session: "other" }, { conversation: "other" }, { generation: source.generation + 1 }])
    assert.equal(await d.router.readSavedWorktree({ ...viewRequest, source: { ...source, ...change } }), null)
  assert.equal(await d.router.readSavedWorktree({ ...viewRequest, branch: "other" }), null)
  assert.equal(await d.router.readSavedWorktree({ ...viewRequest, folder: "other" }), null)
  assert.equal(await file("work", "work", "outdated"), null)
  for (const path of ["../unchanged", ".git/config", ".env", "unknown"]) assert.equal(await file(path), null)
  assert.deepEqual(await file("unchanged"), { kind: "file", from: "base", text: "shared", mode: "100644" })
  assert.deepEqual(await file("work"), { kind: "file", from: "snapshot", text: "dirty", mode: "100644" })
  assert.deepEqual(await file("work", "index"), { kind: "file", from: "snapshot", text: "staged", mode: "100644" })
  assert.deepEqual(await file("new", "head"), { kind: "file", from: "snapshot", text: null, mode: undefined })
  const view = open()!
  assert.equal((await view.readFile("", "unchanged", "work"))?.bytes.toString(), "shared")
  assert.equal(view.read("", "work", "index")?.bytes.toString(), "staged")
  assert.equal(view.read("", "work", "work")?.bytes.toString(), "dirty")
  assert.equal(await readFile(join(destination, "unchanged"), "utf8"), "local edits")
  assert.equal(reads().length, 2)
  const disabled = links.sync({ account: "a", device: d.windows, roots: [{ device: d.windows, folder: destination }] }, false)
  assert.equal(await file("work"), null)
  assert.equal(await catalog(), null)
  await assert.rejects(view.readFile("", "unchanged", "work"))
  view.close()
  await disabled
  assert.equal(open(), undefined)
})
