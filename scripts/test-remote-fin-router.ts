import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { test, type TestContext } from "node:test"
import { withHostClient } from "@mako/host/base/host-client"
import { Payload } from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import type { AccountListHeard } from "@mako/protocol/account-sessions"
import { LISTED_FINS, type ListedSession } from "@mako/protocol/thread-listing"
import { finsAsChildren, listedFins } from "@mako/host/contracts/children"
import { listedSummary } from "@mako/host/contracts/listed-conversations"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { LiveHistoryReadSchema } from "@mako/host/contracts/live-history"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import { decodeRuntimeEvent, decodeRuntimeValue, encodeRuntimeEvent, encodeRuntimeValue, runtimeEventLine, type RuntimeEvent } from "@mako/host/contracts/runtime-value"
import { CloudConversations } from "@mako/host/conversations/cloud-conversations"
import { finLocation } from "@mako/host/conversations/fin-location"
import { PeerFinIndex, SavedFinRoutes, type FinWindow } from "@mako/host/conversations/peer-fin-index"
import { SYNC_WINDOW_MS } from "@mako/host/conversations/sync-window"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { serveHostThroughGateway } from "@mako/host/transport/gateway"
import type { CloudAccount } from "@mako/host/usage/cloud-account-methods"

const unexpected = async () => assert.fail("A passive read tried to change something")

async function desk(t: TestContext, independent = false) {
  const root = await mkdtemp(join(tmpdir(), "remote-fin-"))
  const mac = randomUUID()
  const windows = randomUUID()
  const at = new Date().toISOString()
  const gateway = createFakeGateway({ lingerMs: 0 })
  const client = await gateway.connectClient({ kind: "client", client: "desktop", deviceId: windows })
  const agents = finsAsChildren(Array.from({ length: 127 }, (_, i) => ({
    thread: randomUUID(), name: "Reader " + i, harness: "claude", startedAt: at, state: { kind: "idle" as const },
  }))).map((agent, i) => ({
    ...agent, child: { ...agent.child!, conversation: randomUUID(), session: randomUUID(), nativeId: "native-" + i,
      ...(i % 5 === 1 && { place: "cloud" }) },
  }))
  const row: ListedSession = {
    thread: randomUUID(), session: randomUUID(), conversation: randomUUID(), harness: "codex", state: "idle",
    createdAt: at, activityAt: at, listedAt: at, generation: 1, runsOn: { kind: "device", deviceId: mac }, fins: listedFins(agents),
  }
  const rows = [row]
  const first = agents[0]!.child
  const childRow = ({ thread, session, conversation, nativeId }: typeof first): ListedSession =>
    ({ ...row, thread, session, conversation, nativeId, harness: "claude", fins: undefined })
  const own = childRow(first)
  const parent = row.conversation
  const calls: string[] = []
  const operations: { op: string; passive: boolean }[] = []
  const updates: Parameters<FinWindow["update"]>[0][] = []
  const removed: string[] = []
  const state = { origin: row.session, wrongSession: false, missing: false, afterLookup: async () => {}, beforeRead: async () => {}, beforeLookup: async () => {}, beforeAnswer: async () => {} }
  const events: RuntimeEvent[] = []
  const listeners = new Set<(event: HostEvent) => void>()
  const notify = (event: HostEvent) => { for (const listener of listeners) listener(event) }
  const lookups: string[] = []
  /** The answers the owner took, by conversation and approval. */
  const permissions: string[] = []
  const page = (listed: ListedSession): LiveSnapshot => ({
    ...listedSummary(listed, "Studio", undefined), accountListed: undefined, elsewhere: undefined, fins: undefined,
    requests: [], permissions: [], base: null, blocks: [{ type: "text", text: "Live history", id: "answer" }],
  })
  const snapshot = { ...page(row), nativeAgents: { agents, limited: false } }
  const reader = new LiveHistoryReader()
  const watched = new Set<string>()
  const serve = async () => serveHostThroughGateway(await gateway.connectRuntime(), {
    runtimeId: "d-" + mac, build: "test", watch: (ids) => { for (const id of ids) watched.add(id) },
    invoke: async (channel, args) => {
      const id = String(args[0])
      calls.push(channel)
      if (channel === "mako:live-fin") {
        await state.beforeLookup()
        return encodeRuntimeValue(finLocation(row, agents, String(args[1])))
      }
      if (channel === "mako:live-permission") {
        await state.beforeAnswer()
        permissions.push(`${id} ${String(args[1])}`)
        return encodeRuntimeValue(null)
      }
      const agent = agents.find((agent) => agent.child.conversation === id)
      const value = id === parent ? snapshot : agent && { ...page(childRow(agent.child)), revision: state.wrongSession ? 1 : 2, ...(state.wrongSession && { sessionId: randomUUID() }), parent: { thread: row.thread, session: state.origin } }
      if (channel === "mako:live-read") return encodeRuntimeValue(await reader.read(id, LiveHistoryReadSchema.parse(args[1]), async () => value ?? null))
      if (channel === "mako:live-state") return encodeRuntimeValue(value?.session)
      if (channel === "mako:live-snapshot") return encodeRuntimeValue(value)
      return unexpected()
    },
  })
  let owner = await serve()
  t.after(() => owner.close())
  let hear: (notice: AccountListHeard | "linked" | "account-changed") => void = unexpected
  let seq = 1
  const account: CloudAccount = {
    token: async () => undefined, gateway: () => new URL("https://example.com"), id: async () => "account",
    deviceId: async () => windows, cloudBlocked: async () => "no-cloud",
    session: () => ({
      call: (operation) => {
        operations.push({ op: operation.op, passive: !!operation.passive })
        return client.call(operation)
      }, subscribe: (request) => client.subscribe(request),
      watch: (request) => client.watch(request), ssh: (request) => client.ssh(request), close() {}, wake() {}, probe() {},
    }),
    devices: async () => ({ devices: [{ id: mac, name: "Studio" }], current: windows }),
    sessionListings: async () => ({ sessions: independent ? [...rows, own] : rows, seq }),
    onThreadListings: (listen) => { hear = listen; return () => {} },
    createThread: unexpected, askBases: unexpected, sendCheckpoint: unexpected, handOverMove: unexpected,
    refuseMove: unexpected, moveAnswer: unexpected, threadRecords: unexpected, deviceRecords: unexpected, deviceOriginals: unexpected,
    readCheckpoint: unexpected, beginReturn: unexpected, releaseReturn: unexpected, cancelReturn: unexpected, giveBackReturn: unexpected,
    finishReturn: unexpected, archiveReturn: unexpected, returnState: unexpected, wake() {}, stop() {},
  }
  const copies: string[] = []
  const launch = async () => {
    const router = new CloudConversations({ heardAwake: () => {},
      account: () => account, file: join(root, "conversations.json"), emit: (event) => {
        events.push(event)
        if (event.type === "live-listed") notify(decodeRuntimeEvent<HostEvent>(event.payload))
      }, repositoryOf: unexpected,
      peerWindow: { update: (key) => updates.push(key), remove: (key) => removed.push(key.thread) },
      copies: { page: async (device, harness, nativeId) => {
        assert.deepEqual([device, harness], [mac, "claude"])
        copies.push(nativeId)
        await state.beforeRead()
        if (state.missing) return null
        return { header: { copy: 1, nativeId, harness, translator: "t-1", stamp: "saved", total: 1, at: 1234 },
          entries: [{ type: "text", text: nativeId, id: "saved" }], start: 0, total: 1 }
      } },
    })
    await router.start()
    await t.waitFor(() => assert.ok(router.has(parent)))
    return router
  }
  let router = await launch()
  t.after(async () => { await router.dispose(); await rm(root, { recursive: true, force: true }) })
  const bridge = createMakoBridge({
    async invoke<Result>(channel: string, ...args: unknown[]) {
      if (channel === "mako:remote-fin") lookups.push(String(args[1]))
      const result = await router.route(channel, args)
      if (channel === "mako:remote-fin") await state.afterLookup()
      assert.ok(result.handled, channel)
      // SAFETY: the renderer and router pair every call in the desktop through this same bridge.
      return decodeRuntimeValue(result.value) as Result
    },
    onEvent: (listen) => { listeners.add(listen); return () => { listeners.delete(listen) } }, pathForFile: () => null, resolveFileUrl: (url) => url,
  })
  const key = { account: "account", device: mac, generation: 1, thread: row.thread, session: row.session, conversation: parent, harness: row.harness }
  const locations = agents.flatMap(({ child }) => finLocation(row, agents, child.thread) ?? [])
  return { listeners, notify, lookups, permissions, windows, root, rows, key, locations, operations, updates, removed, state, row, own, agents, parent, first, events, copies, calls, bridge, watched, mac, get router() { return router },
    change(event: AccountListHeard["event"]) { hear({ seq: ++seq, event }) },
    /** `meanwhile` is what another build does to the files between the two hosts. */
    restart: async (meanwhile?: (folder: string) => Promise<void>) => { await router.dispose(); await meanwhile?.(root); router = await launch() },
    off: () => owner.close(),
    back: async () => { owner = await serve(); hear("linked") },
    batch(revision: number) {
      const event = encodeRuntimeEvent({ type: "live-batch", batch: { id: parent, epoch: "live-owner", revision, updates: [], sessionChanges: { status: "running" } } })
      owner.live(parent, Payload.encoded(runtimeEventLine("event", event).slice(0, -1)), { n: revision })
    },
  }
}

test("a followed parent retains its compact roster through 661 batches, relisting and withdrawal", async (t) => {
  const d = await desk(t)
  const parent = () => d.router.summaries().find((item) => item.session.id === d.parent)!
  assert.equal(parent().fins?.length, LISTED_FINS)
  await d.bridge.liveSnapshot(d.parent)
  await t.waitFor(() => assert.ok(d.watched.has(d.parent)))
  for (let i = 1; i <= 661; i++) d.batch(i)
  await t.waitFor(() => assert.equal(parent().revision, 661))
  assert.equal(parent().children?.total, LISTED_FINS)
  assert.deepEqual(parent().fins, d.row.fins)
  const changed = { ...d.row, fins: d.row.fins!.slice(5) }
  const before = d.events.length
  d.change({ type: "sessions-listed", sessions: [changed] })
  assert.deepEqual(parent().fins, changed.fins)
  assert.equal(parent().session.status, "running")
  assert.equal(parent().revision, 661)
  assert.equal(parent().epoch, "live-owner")
  d.change({ type: "sessions-listed", sessions: [changed] })
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, fins: undefined }] })
  assert.equal(parent().children, undefined)
  assert.equal(parent().fins, undefined)
  assert.equal(d.events.slice(before).filter((event) => event.type === "live-listed").length, 2)
  assert.deepEqual(d.calls, ["mako:live-snapshot"])
})

test("only a matching independent owner can answer the same Fin lookup", async (t) => {
  const d = await desk(t, true)
  assert.equal((await d.bridge.remoteFin(d.parent, d.first.thread))?.session.id, d.first.conversation)
  d.change({ type: "sessions-listed", sessions: [{ ...d.own, runsOn: { kind: "device", deviceId: randomUUID() } }] })
  assert.equal(await d.bridge.remoteFin(d.parent, d.first.thread), null)
})

test("a cold first click after restart can read the owner's verified roster without live lookup", async (t) => {
  const d = await desk(t)
  d.router.finRoster(d.key, d.locations, { revision: 1 })
  assert.deepEqual(d.calls, [])
  assert.deepEqual(d.copies, [])
  assert.equal(d.router.summaries().length, 1)
  await d.restart()
  d.off()
  d.change({ type: "device-quiet", deviceId: d.mac, since: d.row.activityAt })
  for (const { child } of [d.agents[0]!, d.agents[124]!]) {
    const opened = await d.bridge.remoteFin(d.parent, child.thread)
    assert.equal(opened?.session.id, child.conversation)
    assert.equal(opened?.sessionId, child.session)
    assert.equal((await d.bridge.liveSnapshot(child.conversation))?.copy?.at, 1234)
  }
  assert.deepEqual(d.copies, ["native-0", "native-124"])
  const saved = d.router.finKey(d.first.conversation)!
  assert.ok(d.router.finAuthorized(saved))
  assert.equal(d.router.finAuthorized({ ...saved, nativeId: "another" }), false)
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, fins: d.row.fins!.slice(1) }] })
  assert.equal(d.router.finAuthorized(saved), false)
  assert.equal(d.router.has(d.first.conversation), false)
  assert.equal(d.router.has(d.agents[124]!.child.conversation), false)
})

test("Fin routes are kept apart from the conversations, and what an older build wrote since is what counts", async (t) => {
  const d = await desk(t)
  const Kept = z.looseObject({ finRoutes: SavedFinRoutes.optional(), finRoutesApart: z.boolean().optional() })
  const conversations = async (folder: string) => Kept.parse(JSON.parse(await readFile(join(folder, "conversations.json"), "utf8")))
  d.router.finRoster(d.key, d.locations, { revision: 1 })
  let routes: z.infer<typeof SavedFinRoutes> | undefined
  await d.restart(async (folder) => {
    routes = SavedFinRoutes.parse(JSON.parse(await readFile(join(folder, "fin-routes.json"), "utf8")))
    const kept = await conversations(folder)
    assert.equal(kept.finRoutes, undefined, "the conversations aren't written again with every route")
    // As an older build leaves them: in the conversations, and nothing beside it that counts.
    await writeFile(join(folder, "conversations.json"), JSON.stringify({ ...kept, finRoutesApart: undefined, finRoutes: routes }))
    await writeFile(join(folder, "fin-routes.json"), JSON.stringify({ version: 1, routes: [] }))
  })
  d.off()
  d.change({ type: "device-quiet", deviceId: d.mac, since: d.row.activityAt })
  assert.equal((await d.bridge.remoteFin(d.parent, d.first.thread))?.session.id, d.first.conversation, "an older build's routes are read where it kept them")
  await d.restart(async (folder) => {
    const kept = await conversations(folder)
    await writeFile(join(folder, "conversations.json"), JSON.stringify({ ...kept, finRoutesApart: undefined, finRoutes: undefined }))
    await writeFile(join(folder, "fin-routes.json"), JSON.stringify(routes))
  })
  assert.equal((await d.bridge.remoteFin(d.parent, d.first.thread).catch(() => undefined))?.session.id, undefined, "routes an older build has since let go don't come back")
})

// A Fin's conversation isn't kept by the host, which knows it again only once something opens it through its parent:
// what a stopped host was sending to it goes as the host starts, opened as a window would, with its device up or off
// (review-f5-delta2: such an answer was let go as "no longer listed here").
for (const device of ["up", "off"] as const)
  test(`an answer a stopped host was sending to a Fin goes again as the host starts, with the Fin's device ${device}, though nothing opened the Fin`, async (t) => {
    const d = await desk(t)
    d.router.finRoster(d.key, d.locations, { revision: 1 })
    const fin = d.first
    let asked = false
    const taking = Promise.withResolvers<void>()
    d.state.beforeAnswer = () => ((asked = true), taking.promise)
    await d.restart(async (folder) => {
      if (device === "off") d.off()
      await writeFile(join(folder, "kept-answers.json"), JSON.stringify({ version: 1, answers: [{
        owner: "d-" + d.mac, account: "account", device: d.windows, conversationId: fin.conversation, channel: "mako:live-permission",
        args: [fin.conversation, "approval", { kind: "choice", optionId: "allow" }], correlationId: randomUUID(), operationId: randomUUID(),
        fin: { parent: d.parent, thread: fin.thread },
      }] }))
    })
    if (device === "off") {
      await t.waitFor(() => assert.ok(d.router.has(fin.conversation)), { timeout: 3_000 })
      assert.deepEqual(d.permissions, [], "its device is off")
      await d.back()
    }
    // Held as it goes again, it's kept as the Fin's, so a host that stops again opens it the same way.
    await t.waitFor(() => assert.ok(asked, "the Fin's owner is asked"), { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.deepEqual(JSON.parse(await readFile(join(d.root, "kept-answers.json"), "utf8")).answers.map((kept: { fin?: unknown }) => kept.fin),
      [{ parent: d.parent, thread: fin.thread }])
    taking.resolve()
    await t.waitFor(() => assert.deepEqual(d.permissions, [`${fin.conversation} approval`]), { timeout: 3_000 })
    await t.waitFor(async () => assert.deepEqual(JSON.parse(await readFile(join(d.root, "kept-answers.json"), "utf8")).answers, []), { timeout: 3_000 })
  })

// A Fin the starting host can't open (its device off, no routes saved for it) while its parent is listed: the answer
// waits for it, and goes once something opens the Fin (`#registerFin`).
test("an answer a stopped host was sending to a Fin it can't open yet waits, and goes once a window opens the Fin", async (t) => {
  const d = await desk(t)
  const fin = d.first
  const kept = async () => JSON.parse(await readFile(join(d.root, "kept-answers.json"), "utf8")).answers
  await d.restart(async (folder) => {
    d.off()
    await writeFile(join(folder, "kept-answers.json"), JSON.stringify({ version: 1, answers: [{
      owner: "d-" + d.mac, account: "account", device: d.windows, conversationId: fin.conversation, channel: "mako:live-permission",
      args: [fin.conversation, "approval", { kind: "choice", optionId: "allow" }], correlationId: randomUUID(), operationId: randomUUID(),
      fin: { parent: d.parent, thread: fin.thread },
    }] }))
  })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(d.router.has(fin.conversation), false, "the Fin couldn't be opened")
  assert.equal((await kept()).length, 1, "the answer waits for its Fin, not let go")
  assert.deepEqual(d.permissions, [])
  await d.back()
  // A window opens the Fin once its device is back.
  await t.waitFor(async () => assert.equal((await d.bridge.remoteFin(d.parent, fin.thread).catch(() => null))?.session.id, fin.conversation), { timeout: 3_000 })
  await t.waitFor(() => assert.deepEqual(d.permissions, [`${fin.conversation} approval`]), { timeout: 3_000 })
  await t.waitFor(async () => assert.deepEqual(await kept(), []), { timeout: 3_000 })
})

test("an answer a stopped host was sending to a Fin it can't open yet is let go once the Fin's parent is no longer listed", async (t) => {
  const d = await desk(t)
  const fin = d.first
  const kept = async () => JSON.parse(await readFile(join(d.root, "kept-answers.json"), "utf8")).answers
  await d.restart(async (folder) => {
    d.off()
    await writeFile(join(folder, "kept-answers.json"), JSON.stringify({ version: 1, answers: [{
      owner: "d-" + d.mac, account: "account", device: d.windows, conversationId: fin.conversation, channel: "mako:live-permission",
      args: [fin.conversation, "approval", { kind: "choice", optionId: "allow" }], correlationId: randomUUID(), operationId: randomUUID(),
      fin: { parent: d.parent, thread: fin.thread },
    }] }))
  })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal((await kept()).length, 1, "it waits for its Fin while the parent is listed")
  // The parent leaves the list: nothing can open its Fin here now, so the answer goes with it, and off the disk.
  d.rows.length = 0
  d.change({ type: "sessions-unlisted", sessions: [d.row.session] })
  await t.waitFor(async () => assert.deepEqual(await kept(), []), { timeout: 3_000 })
  assert.deepEqual(d.permissions, [])
})

test("a confirmed live lookup persists independently of whether its native copy has arrived", async (t) => {
  const d = await desk(t)
  assert.equal((await d.bridge.remoteFin(d.parent, d.first.thread))?.session.id, d.first.conversation)
  await d.restart()
  d.off()
  assert.equal((await d.bridge.remoteFin(d.parent, d.first.thread))?.session.id, d.first.conversation)
  assert.equal((await d.bridge.liveSnapshot(d.first.conversation))?.copy?.at, 1234)
})

test("recent work refreshes exactly the changed Fins, even beyond the compact roster", async (t) => {
  const d = await desk(t)
  const old = Date.now() - SYNC_WINDOW_MS - 86_400_000
  const recent = old + SYNC_WINDOW_MS
  const startedAt = new Date(old).toISOString()
  const fins = d.row.fins!.map((fin) => ({ ...fin, startedAt }))
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, fins }] })
  const roster = d.locations.map(({ parent, agent }) => ({ parent, agent: { ...agent, startedAt: old, observedAt: old } }))
  const record = (revision: number) => d.router.finRoster(d.key, roster, { epoch: "one", revision })
  record(1)
  assert.equal(d.updates.length, roster.length)
  assert.ok(d.updates.every((entry) => entry.activity === old))
  const first = roster[0]!.agent
  const overflow = roster.at(-1)!.agent
  first.observedAt = recent
  overflow.settledAt = recent
  const count = d.updates.length
  record(3)
  assert.deepEqual(d.updates.slice(count).map((entry) => entry.activity), [recent, recent])
  first.observedAt++
  record(4)
  assert.equal(d.updates.length, count + 3)
  assert.notEqual(d.updates.at(-1)?.revision, d.updates[count]?.revision)
  d.router.finRoster(d.key, [], { epoch: "one", revision: 2 })
  assert.deepEqual(d.removed, [])
  d.router.finRoster(d.key, [], { epoch: "one", revision: 5 })
  record(4)
  assert.equal(d.removed.length, count)
  assert.equal(d.updates.length, count + 3)
  assert.deepEqual(d.operations, [])
})

test("a withdrawn child cannot finish an outstanding owner lookup", async (t) => {
  const d = await desk(t)
  const asked = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  d.state.beforeLookup = () => { asked.resolve(); return answer.promise }
  const open = d.bridge.remoteFin(d.parent, d.first.thread)
  await asked.promise
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, fins: undefined }] })
  answer.resolve()
  assert.equal(await open, null)
  assert.equal(d.router.has(d.first.conversation), false)
  assert.deepEqual(d.updates, [])
})

test("an in-flight offline read cannot survive a new generation", async (t) => {
  const d = await desk(t)
  d.router.finRoster(d.key, d.locations, { revision: 1 })
  d.off()
  d.change({ type: "device-quiet", deviceId: d.mac, since: d.row.activityAt })
  await d.bridge.remoteFin(d.parent, d.first.thread)
  const asked = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  d.state.beforeRead = () => { asked.resolve(); return answer.promise }
  const read = d.bridge.liveSnapshot(d.first.conversation)
  await asked.promise
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, generation: 2 }] })
  answer.resolve()
  await assert.rejects(read, /Session has changed/)
  assert.equal(d.router.finAuthorized(d.updates[0]!), false)
  assert.equal(d.router.has(d.first.conversation), false)
})

async function renderer(t: TestContext, d: Awaited<ReturnType<typeof desk>>) {
  const { acpStore } = await import("../src/state/acp-state")
  const { openFinInApex, apexViewStore, threadChildren } = await import("../src/state/apex-fins")
  const { listLive } = await import("../src/state/live-recovery")
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => run() })
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: d.bridge } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "requestAnimationFrame")
    acpStore.set({ activeKey: null, conversations: {} })
    apexViewStore.set({ open: null })
  })
  const open = () => openFinInApex(d.row.thread, "Parent", threadChildren(acpStore.get(), d.row.thread)[0]!)
  return { acpStore, openFinInApex, listLive, threadChildren, open }
}

test("switching among retained Fins in a mixed roster reuses verified copies without owner calls", async (t) => {
  const d = await desk(t)
  const { acpStore, openFinInApex, threadChildren, listLive } = await renderer(t, d)
  d.router.finRoster(d.key, d.locations, { revision: 1 })
  d.off()
  d.change({ type: "device-quiet", deviceId: d.mac, since: d.row.activityAt })
  listLive(d.router.summaries())
  const offered = threadChildren(acpStore.get(), d.row.thread)
  const choices = d.locations.slice(0, 16).map(({ agent }) => ({
    agent: offered.find((item) => item.child?.thread === agent.child!.thread)!,
    id: agent.child!.conversation!,
  }))
  const times: number[] = []
  for (let i = 0; i < choices.length + 128; i++) {
    const { agent, id } = choices[i % choices.length]!
    const start = performance.now()
    openFinInApex(d.row.thread, "Parent", agent)
    await new Promise<void>((done) => setImmediate(done))
    const state = acpStore.get()
    assert.equal(state.activeKey, id)
    assert.equal(state.conversations[id]?.copy?.at, 1234)
    if (i >= choices.length) times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  t.diagnostic(`128 retained selections, p50 ${times[63]!.toFixed(2)} ms, p95 ${times[121]!.toFixed(2)} ms, ${d.operations.length} owner calls, ${d.copies.length - choices.length} repeat copy reads`)
  assert.deepEqual(d.operations, [])
  assert.equal(d.copies.length, choices.length)
})

test("Session order survives a cold restart, stream updates and order-only relisting", async (t) => {
  const d = await desk(t)
  const other = { ...d.row, order: 1, session: randomUUID(), conversation: randomUUID() }
  d.row.order = 0
  d.rows.push(other)
  await d.restart()
  const parent = () => d.router.summaries().find((summary) => summary.session.id === d.parent)!
  assert.deepEqual(d.router.summaries().map((summary) => summary.order).sort(), [0, 1])
  await d.bridge.liveSnapshot(d.parent)
  await t.waitFor(() => assert.ok(d.watched.has(d.parent)))
  d.batch(1)
  await t.waitFor(() => assert.equal(parent().revision, 1))
  assert.equal(parent().order, 0)
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, order: 2 }] })
  assert.equal(parent().order, 2)
  assert.equal(parent().epoch, "live-owner")
  assert.equal(parent().revision, 1)
  d.change({ type: "sessions-listed", sessions: [d.row] })
  assert.equal(parent().order, 0)
  d.batch(2)
  await t.waitFor(() => assert.equal(parent().revision, 2))
  assert.equal(parent().order, 0)
})

test("equal parent revisions follow read order through overflow changes and withdrawal", async (t) => {
  const d = await desk(t)
  const stamp = { revision: 3, epoch: "one" }
  const record = (read?: number) => d.router.finRoster(d.key, d.locations, { ...stamp, read })
  record(1)
  const count = d.updates.length
  const last = d.locations.at(-1)!.agent
  last.observedAt = last.startedAt! + 10
  record(3)
  assert.equal(d.updates.length, count + 1)
  assert.equal(d.updates.at(-1)?.activity, last.observedAt)
  d.router.finRoster(d.key, [], { ...stamp, read: 2 })
  assert.equal(d.removed.length, 0)
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, listedAt: new Date(Date.now() + 1000).toISOString() }] })
  const lost = d.removed.length
  assert.ok(lost > 0 && lost < count)
  record(4)
  assert.equal(d.updates.length, count + 1 + lost)
  d.router.finRoster(d.key, [], { ...stamp, read: 6 })
  record(5)
  record()
  assert.equal(d.updates.length, count + 1 + lost)
  assert.equal(d.removed.length, count + lost)
})

test("only the owner returning can retry a pending selection, and leaving cancels it", async (t) => {
  const d = await desk(t)
  const { acpStore, listLive, open } = await renderer(t, d)
  listLive(d.router.summaries())
  d.off()
  open()
  await t.waitFor(() => assert.equal(d.listeners.size, 1))
  for (let i = 0; i < 40; i++) d.notify({ type: "live-listed", summaries: d.router.summaries() })
  assert.equal(d.lookups.length, 1)
  acpStore.set({ activeKey: d.parent })
  assert.equal(d.listeners.size, 0)
  open()
  await t.waitFor(() => assert.equal(d.listeners.size, 1))
  await d.back()
  await t.waitFor(() => assert.equal(acpStore.get().conversations[d.first.conversation]?.hydrated, true))
  assert.equal(d.listeners.size, 0)
  assert.equal(d.lookups.length, 3)
  assert.equal(acpStore.get().activeKey, d.first.conversation)
  assert.deepEqual(d.calls, ["mako:live-state", "mako:live-fin", "mako:live-read"])
  assert.ok(d.operations.every(({ passive }) => passive))
})

test("a reconnect during a selection replaces the retained copy", async (t) => {
  const d = await desk(t)
  const { acpStore, listLive, open } = await renderer(t, d)
  d.router.finRoster(d.key, d.locations, { revision: 1 })
  d.off()
  d.change({ type: "device-quiet", deviceId: d.mac, since: d.row.activityAt })
  listLive(d.router.summaries())
  open()
  await t.waitFor(() => assert.ok(acpStore.get().conversations[d.first.conversation]?.copy))
  acpStore.set({ activeKey: null })
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.afterLookup = () => { requested.resolve(); return release.promise }
  open()
  await requested.promise
  await d.back()
  await t.waitFor(() => assert.ok(d.router.summaries().some((summary) => summary.session.id === d.parent && summary.quietSince === undefined)))
  listLive(d.router.summaries().filter((summary) => summary.session.id === d.parent))
  release.resolve()
  await t.waitFor(() => assert.equal(acpStore.get().conversations[d.first.conversation]?.blocks[0]?.id, "answer"))
  assert.equal(d.copies.length, 1)
  assert.equal(acpStore.get().conversations[d.first.conversation]?.copy, undefined)
})

test("an older host's inconsistent Session cannot enter the selected transcript", async (t) => {
  const d = await desk(t)
  const { listLive, acpStore } = await renderer(t, d)
  const { readLiveSnapshot } = await import("../src/state/live-history")
  const selected = await d.bridge.remoteFin(d.parent, d.first.thread)
  assert.ok(selected)
  listLive([selected])
  d.state.wrongSession = true
  await assert.rejects(readLiveSnapshot(d.first.conversation), /Session changed/)
  assert.equal(acpStore.get().conversations[d.first.conversation]?.hydrated, false)
  d.state.wrongSession = false
  d.state.origin = randomUUID()
  const page = await readLiveSnapshot(d.first.conversation)
  assert.equal(page?.parent?.session, d.state.origin)
  assert.equal(page?.sessionId, selected.sessionId)
})

test("an incoming live-fin asks the local owner and never bounces through remote-fin", async (t) => {
  const d = await desk(t)
  d.off()
  d.change({ type: "device-quiet", deviceId: d.mac, since: d.row.activityAt })
  d.router.finRoster(d.key, d.locations, { revision: 1 })
  const result = await withHostClient("gateway:desktop:" + d.mac,
    () => d.router.route("mako:live-fin", [d.parent, d.first.thread]))
  assert.equal(result.handled, false)
  assert.deepEqual(d.operations, [])
  assert.deepEqual(d.copies, [])
})

test("missing copies recover when the owner returns and later flaps", async (t) => {
  const d = await desk(t)
  d.router.finRoster(d.key, d.locations, { revision: 1 })
  d.state.missing = true
  for (let i = 0; i < 2; i++) {
    d.off()
    const selected = await d.bridge.remoteFin(d.parent, d.first.thread)
    assert.equal(selected?.session.id, d.first.conversation)
    const missing = await d.bridge.liveSnapshot(d.first.conversation)
    assert.ok(missing?.copy)
    assert.equal(missing.base, null)
    assert.equal(missing.parent?.thread, d.row.thread)
    await assert.rejects(d.bridge.livePrompt(d.first.conversation, randomUUID(), "Draft", []), /is off/)
    const start = d.events.length
    await d.back()
    await t.waitFor(() => assert.ok(d.events.slice(start).some((event) => event.type === "live-listed" &&
      decodeRuntimeEvent<Extract<HostEvent, { type: "live-listed" }>>(event.payload).ownerBack)))
    assert.equal((await d.bridge.liveSnapshot(d.first.conversation))?.blocks[0]?.id, "answer")
  }
  assert.equal(d.copies.length, 2)
  assert.ok(d.operations.every(({ passive }) => passive))
})

test("a different Session on the same device does not mask the owner's current Fin", async (t) => {
  const d = await desk(t)
  const older = { ...d.own, conversation: randomUUID(), session: randomUUID(), nativeId: "older" }
  d.change({ type: "sessions-listed", sessions: [older] })
  const selected = await d.bridge.remoteFin(d.parent, d.first.thread)
  assert.equal(selected?.sessionId, d.first.session)
  const key = d.router.finKey(d.first.conversation)!
  assert.ok(d.router.finAuthorized(key))
  d.change({ type: "sessions-listed", sessions: [{ ...older, runsOn: { kind: "device", deviceId: randomUUID() } }] })
  assert.equal(d.router.finAuthorized(key), false)
  assert.equal(await d.bridge.remoteFin(d.parent, d.first.thread), null)
})

test("changing the parent's binding invalidates a saved route without a generation change", async (t) => {
  const d = await desk(t)
  d.router.finRoster(d.key, d.locations, { revision: 1 })
  const key = d.updates[0]!
  assert.ok(d.router.finAuthorized(key))
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, nativeId: "different-parent" }] })
  assert.equal(d.router.finAuthorized(key), false)
  d.router.finRoster(d.key, d.locations, { revision: 2 })
  assert.equal(d.router.finAuthorized(key), false)
})

test("a delayed lookup cannot reverse a complete roster withdrawal", async (t) => {
  const d = await desk(t)
  d.router.finRoster(d.key, d.locations, { revision: 1, read: 1 })
  const asked = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.beforeLookup = () => { asked.resolve(); return release.promise }
  const pending = d.bridge.remoteFin(d.parent, d.first.thread)
  await asked.promise
  d.router.finRoster(d.key, [], { revision: 1, read: 2 })
  release.resolve()
  assert.equal(await pending, null)
  assert.equal(d.router.finAuthorized(d.updates[0]!), false)
  assert.equal(d.router.has(d.first.conversation), false)
  const newAsk = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  d.state.beforeLookup = () => { newAsk.resolve(); return answer.promise }
  const matching = d.bridge.remoteFin(d.parent, d.first.thread)
  await newAsk.promise
  d.router.finRoster(d.key, d.locations, { revision: 2, read: 3 })
  answer.resolve()
  assert.equal((await matching)?.sessionId, d.first.session)
})

test("a delayed selection cannot open after another Session takes over the same parent roster", async (t) => {
  const d = await desk(t)
  const { acpStore, listLive, open } = await renderer(t, d)
  d.row.order = 0
  const original = listedSummary(d.row, "Studio", undefined)
  listLive([original])
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  d.state.afterLookup = () => { requested.resolve(); return release.promise }
  open()
  await requested.promise
  const newer = { ...d.row, order: 1, session: randomUUID(), conversation: randomUUID() }
  listLive([listedSummary(newer, "Studio", undefined)])
  release.resolve()
  await new Promise<void>((done) => setImmediate(done))
  assert.equal(acpStore.get().activeKey, null)
  assert.deepEqual(d.calls, ["mako:live-fin"])
})

test("verified work and waits survive a week without making old or settled Fins recent", async (t) => {
  const d = await desk(t)
  const old = Date.now() - SYNC_WINDOW_MS - 1000
  const startedAt = new Date(old).toISOString()
  const fins = d.row.fins!.map((fin, i) => ({ ...fin, startedAt, state: i ? fin.state : { kind: "working" as const } }))
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, fins }] })
  const roster = d.locations.map(({ parent, agent }) => ({ parent, agent: { ...agent, startedAt: old, observedAt: old } }))
  const child = d.agents[124]!
  const waiting = finLocation(d.row, [{ ...child, child: { ...child.child, state: {
    kind: "blocked", question: "Approve this change?", on: "person",
  } } }], child.child.thread)!
  assert.equal(waiting.agent.busy, true)
  assert.ok(!JSON.stringify(waiting).includes("Approve this change?"))
  const overflow = roster.find((item) => item.agent.child?.thread === child.child.thread)!
  overflow.agent.busy = waiting.agent.busy
  d.router.finRoster(d.key, roster, { revision: 1, read: 1 })
  assert.deepEqual(d.updates.filter((row) => row.busy).map((row) => row.thread), [d.first.thread, child.child.thread])
  const before = d.updates.length
  const settled = { ...fins[0]!, state: { kind: "ended" as const, outcome: "done" as const } }
  d.change({ type: "sessions-listed", sessions: [{ ...d.row, fins: [settled, ...fins.slice(1)] }] })
  overflow.agent.busy = false
  d.router.finRoster(d.key, roster, { revision: 1, read: 3 })
  assert.deepEqual(d.updates.slice(before).map((row) => row.busy), [undefined, undefined])
  overflow.agent.busy = true
  d.router.finRoster(d.key, roster, { revision: 1, read: 2 })
  d.router.finRoster({ ...d.key, device: randomUUID() }, roster, { revision: 2, read: 4 })
  assert.equal(d.updates.length, before + 2)
  assert.ok(d.updates.every((row) => row.activity === old))
})

test("a nested Fin's copy waits for its own parent and leaves with its chain, its work or its account", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 })
  const at = new Date().toISOString()
  const family = (length: number) => finsAsChildren(Array.from({ length }, (_, i) => ({
    thread: randomUUID(), name: "Reader " + i, harness: "claude", startedAt: at, state: { kind: "idle" as const },
  }))).map(agent => ({ ...agent, verified: { generation: 1, branch: false },
    child: { ...agent.child!, session: randomUUID(), conversation: randomUUID() } }))
  const [branch] = family(1)
  const nested = family(3)
  branch!.verified.branch = true
  const row: ListedSession = {
    thread: randomUUID(), session: randomUUID(), conversation: randomUUID(), harness: "codex", state: "working",
    createdAt: at, activityAt: at, listedAt: at, generation: 1, runsOn: { kind: "device", deviceId: randomUUID() }, fins: listedFins([branch!]),
  }
  const roster = (parent: { thread: string; session: string }, agents: typeof nested) =>
    agents.map(({ child }) => finLocation(parent, agents, child.thread)!)
  const paused: string[] = []
  const retired: string[] = []
  const index = new PeerFinIndex(() => {}, () => {}, {
    update() {}, suspend: key => paused.push(key.thread), remove: key => retired.push(key.thread),
  })
  const threads = nested.map(({ child }) => child.thread)
  const reach = (listing: ListedSession) => threads.map(thread => !!index.get("account", listing, thread))
  const confirm = (listing: ListedSession, agents = nested) => {
    index.record("account", listing, roster(row, [branch!]), true)
    index.record("account", listing, roster(branch!.child, agents), true, undefined, index.get("account", listing, branch!.child.thread))
  }
  let step = 0
  const relist = () => {
    const later = new Date(Date.now() + ++step).toISOString()
    const next = { ...row, listedAt: later, activityAt: later }
    index.reconcile("account", () => next, () => true)
    return next
  }
  confirm(row)
  assert.deepEqual(reach(row), [true, true, true])
  const next = relist()
  assert.deepEqual(new Set(paused), new Set(threads))
  assert.deepEqual([...reach(next), ...reach(row)], Array(6).fill(false))
  const saved = SavedFinRoutes.parse(index.stored())
  assert.deepEqual(new Set([...index.suspended()].map(key => key.thread)), new Set(threads))
  confirm(next)
  assert.deepEqual(reach(next), [true, true, true])
  assert.deepEqual(retired, [])
  // One worked meanwhile, one left the branch and one is just as it was.
  const last = relist()
  const [worked, gone] = threads
  confirm(last, [{ ...nested[0]!, observedAt: Date.now() + 5 }, nested[2]!])
  assert.deepEqual(new Set(retired), new Set([worked, gone]))
  assert.deepEqual(reach(last), [true, false, true])
  retired.length = 0
  // Without its branch, or without the account, nothing is left to ask.
  relist()
  index.forget(row.conversation, branch!.child.thread)
  assert.deepEqual(new Set(retired), new Set([branch!.child.thread, threads[0], threads[2]]))
  retired.length = 0
  index.restore(saved)
  assert.equal([...index.suspended()].length, 3)
  index.reconcile(undefined, () => undefined, () => true)
  assert.equal(retired.length, 4)
  assert.equal(index.stored(), undefined)
})

for (const change of ["clock", "display revision", "activity", "listed Fin"]) test(`a new ${change} suspends overflow identities until fresh proof of unchanged work and placement`, t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 })
  const at = new Date().toISOString()
  const agents = finsAsChildren(Array.from({ length: 103 }, (_, i) => ({
    thread: randomUUID(), name: "Reader " + i, harness: "claude", startedAt: at, state: { kind: "idle" as const },
  }))).map(agent => ({ ...agent, child: { ...agent.child!, session: randomUUID(), conversation: randomUUID() } }))
  const row: ListedSession = {
    thread: randomUUID(), session: randomUUID(), conversation: randomUUID(), harness: "codex", state: "idle",
    createdAt: at, activityAt: at, listedAt: at, generation: 1, runsOn: { kind: "device", deviceId: randomUUID() }, fins: listedFins(agents),
  }
  const later = new Date(Date.now() + 1).toISOString()
  const [head, ...others] = row.fins!
  const next: ListedSession = change === "clock" ? { ...row, listedAt: later } : change === "display revision" ? { ...row, displayRevision: 2 }
    : change === "activity" ? { ...row, listedAt: later, activityAt: later, changedAt: later, state: "working", displayRevision: 2 }
    // Work moves a Fin within the listed hundred.
    : { ...row, listedAt: later, fins: [...others, { ...head!, state: { kind: "working" } }] }
  const roster = agents.map(({ child }) => finLocation(row, agents, child.thread)!)
  const paused: string[] = []
  const retired: string[] = []
  const batches: number[] = []
  const make = () => new PeerFinIndex(() => {}, keys => batches.push(keys.length), {
    update() {}, suspend: key => paused.push(key.thread), remove: key => retired.push(key.thread),
  })
  const index = make()
  index.record("account", row, roster, true)
  const last = agents.at(-1)!.child.thread
  assert.ok(index.get("account", row, last))
  index.reconcile("account", () => next, () => false)
  index.reconcile("account", () => next, () => false)
  assert.equal(paused.length, 3)
  assert.deepEqual(batches, [3])
  assert.equal(index.get("account", row, last), undefined)
  const restore = () => {
    const again = make()
    again.restore(SavedFinRoutes.parse(index.stored()))
    again.reconcile("account", () => next, () => false)
    assert.equal(again.get("account", next, last), undefined)
    assert.equal([...again.suspended()].length, 3)
    return again
  }
  const confirmed = restore()
  confirmed.record("account", next, roster, true)
  assert.ok(confirmed.get("account", next, last))
  assert.deepEqual(retired, [])
  const changed = structuredClone(roster)
  changed.at(-1)!.agent.observedAt = Date.now() + 1
  changed.at(-2)!.agent.child!.session = randomUUID()
  const replaced = restore()
  replaced.record("account", next, changed, true)
  assert.deepEqual(new Set(retired), new Set([last, agents.at(-2)!.child.thread]))
  retired.length = 0
  const gone = restore()
  gone.record("account", next, roster.slice(0, -1), true)
  assert.equal(gone.get("account", next, last), undefined)
  assert.deepEqual(retired, [last])
  retired.length = 0
  // With room to spare the listing names every Fin, so the ones it omits have gone.
  const shorter = restore()
  shorter.reconcile("account", () => ({ ...next, fins: next.fins!.slice(0, -1) }), () => false)
  assert.equal([...shorter.suspended()].length, 0)
  const withdrawn = new Set<string>(retired)
  assert.ok(agents.slice(-3).every(agent => withdrawn.has(agent.child.thread)))
  retired.length = 0
  const revoked = restore()
  revoked.reconcile(undefined, () => undefined, () => false)
  assert.equal(retired.length, agents.length)
  retired.length = 0
  t.mock.timers.tick(SYNC_WINDOW_MS)
  const expired = restore()
  t.mock.timers.tick(1)
  expired.reconcile("account", () => next, () => true)
  assert.equal(retired.length, agents.length)
  assert.equal(expired.stored(), undefined)
})
