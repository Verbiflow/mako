import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import type { AccountListHeard } from "@mako/protocol/account-sessions"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { finsAsChildren, listedFins } from "@mako/host/contracts/children"
import { listedSummary } from "@mako/host/contracts/listed-conversations"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { LiveHistoryReadSchema } from "@mako/host/contracts/live-history"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import { decodeRuntimeValue, encodeRuntimeValue, type RuntimeEvent } from "@mako/host/contracts/runtime-value"
import { CloudConversations } from "@mako/host/conversations/cloud-conversations"
import { finLocation } from "@mako/host/conversations/fin-location"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import type { AccountListNotice, CloudAccount } from "@mako/host/usage/cloud-account-methods"

const unexpected = async () => assert.fail("unexpected write, hosted copy or machine route")

async function pair(t: TestContext, count = 1) {
  const root = await mkdtemp(join(tmpdir(), "desktop-reading-"))
  const mac = randomUUID()
  const windows = randomUUID()
  const now = Date.now()
  const at = new Date(now - 1000).toISOString()
  const gateway = createFakeGateway({ lingerMs: 0 })
  const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId: windows })
  const agents = finsAsChildren(Array.from({ length: count }, (_, i) => ({
    thread: randomUUID(), name: "Reader " + i, harness: "claude", startedAt: at, state: { kind: "idle" as const },
  }))).map((agent, i) => ({
    ...agent, child: { ...agent.child!, conversation: randomUUID(), session: randomUUID(), nativeId: "native-" + i },
  }))
  const row: ListedSession = {
    thread: randomUUID(), session: randomUUID(), conversation: randomUUID(), harness: "codex", state: "idle",
    createdAt: at, activityAt: at, listedAt: at, generation: 1, runsOn: { kind: "device", deviceId: mac }, fins: listedFins(agents),
  }
  const sibling = { ...row, session: randomUUID(), conversation: randomUUID(), fins: undefined, order: 0 }
  const state = {
    seq: 1, rows: [row, sibling], quiet: false, enrolled: true, allowed: true, text: "first",
    before: async (_id: string) => {}, bytes: 0, failures: 0,
  }
  const calls: string[] = []
  const events: RuntimeEvent[] = []
  const operations: { op: string; passive: boolean }[] = []
  const eventsFor = new Map<string, (notice: AccountListNotice) => void>()
  const page = (listed: ListedSession): LiveSnapshot => ({
    ...listedSummary(listed, "Studio", undefined), accountListed: undefined, elsewhere: undefined, fins: undefined,
    epoch: "owner", revision: 1, requests: [], permissions: [], base: null,
    blocks: [{ type: "text", text: state.text + listed.conversation, id: "answer" }],
  })
  const reader = new LiveHistoryReader()
  const watched = new Set<string>()
  const account = (local: string): CloudAccount => ({
    token: async () => undefined, gateway: () => new URL("https://example.com"), id: async () => state.enrolled ? "a" : undefined,
    accountId: () => state.enrolled ? "a" : undefined, sessionEnrollment: () => state.enrolled ? local : undefined,
    currentDevice: () => state.enrolled ? { account: "a", device: local, origin: "https://example.com", revision: 1 } : undefined,
    deviceId: async () => state.enrolled ? local : undefined, cloudBlocked: async () => "no-cloud",
    session: () => ({
      call: async (operation, signal) => {
        assert.equal(local, windows)
        assert.deepEqual(operation.target, { kind: "runtime", runtimeId: "d-" + mac })
        operations.push({ op: operation.op, passive: !!operation.passive })
        const response = await client.call(operation, signal)
        if (!response.ok) state.failures++
        state.bytes += Buffer.byteLength(JSON.stringify(response))
        return response
      }, subscribe: (request) => client.subscribe(request),
      watch: (request) => client.watch(request), ssh: (request) => client.ssh(request), close() {}, wake() {}, probe() {},
    }),
    devices: async () => ({ devices: state.allowed ? [{ id: mac, name: "Studio", kind: "desktop" }] : [], current: local }),
    sessionListings: async () => ({ sessions: state.rows, seq: state.seq, quiet: state.quiet ? [{ deviceId: mac, since: at }] : [] }),
    onThreadListings: (listen) => { eventsFor.set(local, listen); return () => { eventsFor.delete(local) } },
    createThread: unexpected, askBases: unexpected, sendCheckpoint: unexpected, handOverMove: unexpected,
    refuseMove: unexpected, moveAnswer: unexpected, threadRecords: unexpected, deviceRecords: unexpected, deviceOriginals: unexpected,
    readCheckpoint: unexpected, beginReturn: unexpected, releaseReturn: unexpected, cancelReturn: unexpected, giveBackReturn: unexpected,
    finishReturn: unexpected, archiveReturn: unexpected, returnState: unexpected, wake() {}, stop() {},
  })
  const launch = async (local: string) => {
    const cloud = account(local)
    const router = new CloudConversations({
      account: () => cloud, file: join(root, local, "conversations.json"), emit: (event) => events.push(event),
      repositoryOf: unexpected, peerFolder: join(root, local), copies: { page: unexpected },
    })
    await router.start()
    return router
  }
  const home = await launch(mac)
  const serve = async () => serveHostThroughGateway(await gateway.connectRuntime(), {
    runtimeId: "d-" + mac, build: "test", watch: (ids) => { for (const id of ids) watched.add(id) },
    invoke: async (channel, args) => {
      const id = String(args[0])
      calls.push(channel)
      if (channel === "mako:live-fin") return encodeRuntimeValue(finLocation(row, agents, String(args[1])))
      assert.equal((await home.route(channel, args)).handled, false, "the owner reads its own journal")
      const agent = agents.find((agent) => agent.child.conversation === id)
      const value = id === row.conversation ? { ...page(row), nativeAgents: { agents, limited: false } }
        : id === sibling.conversation ? page(sibling)
        : agent && { ...page({ ...row, ...agent.child, harness: "claude" }), parent: { thread: row.thread, session: row.session } }
      if (channel === "mako:live-state") return encodeRuntimeValue(value?.session)
      if (channel === "mako:live-read") {
        const chunk = await reader.read(id, LiveHistoryReadSchema.parse(args[1]), async () => value ?? null)
        await state.before(id)
        return encodeRuntimeValue(chunk)
      }
      return unexpected()
    },
  })
  let owner = await serve()
  let router = await launch(windows)
  t.after(async () => {
    owner.close()
    client.close()
    await Promise.all([home.dispose(), router.dispose()])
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
    onEvent: () => () => {}, onTerminalEvent: () => () => {}, pathForFile: () => null, resolveFileUrl: (url) => url,
  })
  const notice = (notice: AccountListNotice) => eventsFor.get(windows)!(notice)
  const change = (event: AccountListHeard["event"]) => notice({ seq: ++state.seq, event })
  return { state, row, sibling, mac, agents, calls, watched, operations, events, bridge, now, notice, change, get router() { return router },
    offline: async () => {
      owner.close()
      state.quiet = true
      await router.dispose()
      router = await launch(windows)
      await t.waitFor(() => assert.ok(router.has(row.conversation)))
    },
    online: async () => {
      owner = await serve()
      state.quiet = false
      change({ type: "device-quiet", deviceId: mac, since: null })
    },
  }
}

test("free desktop opens unread parent, second Session and overflow Fin offline after restart", async (t) => {
  const d = await pair(t, 132)
  const end = d.agents.at(-1)!.child
  await t.waitFor(() => assert.equal(d.calls.length, 134), { timeout: 50_000 })
  assert.ok(d.operations.every(op => op.passive))
  assert.deepEqual([...new Set(d.calls)], ["mako:live-read"])
  assert.equal(d.watched.size, 0)
  t.diagnostic(JSON.stringify({ elapsed: Date.now() - d.now, calls: d.calls.length, bytes: d.state.bytes, failures: d.state.failures }))
  await d.offline()
  const opened = await d.bridge.remoteFin(d.row.conversation, end.thread)
  assert.equal(opened?.sessionId, end.session)
  for (const id of [d.row.conversation, d.sibling.conversation, end.conversation]) {
    const snapshot = await d.bridge.liveSnapshot(id)
    assert.ok(snapshot?.copy)
    assert.equal(snapshot.base?.entries[0]?.id, "answer")
    assert.ok(JSON.stringify(snapshot.base?.entries).includes("first" + id))
  }
  assert.equal(d.operations.length, 134)
  assert.equal(d.state.failures, 0)
})

test("a desktop starts a passive head without a foreground open", async (t) => {
  const d = await pair(t)
  await t.waitFor(() => assert.equal(d.operations[0]?.passive, true))
})
