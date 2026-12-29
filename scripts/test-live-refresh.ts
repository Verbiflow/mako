import type { PullRequest } from "@/lib/types"
import { registeredHarnessIds } from "./registered-harnesses.ts"
import assert from "node:assert/strict"
import { mock } from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { toast } from "sonner"
import { auditId, auditSnapshot } from "./performance-audit-fixtures"
import { isHostReadTimeout } from "../src/lib/quiet-retry"
import { HostCallTimeoutError, interruptionWords, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import type { LiveSnapshot, LiveStartOptions } from "@mako/host/contracts/live-conversations"
import { personNow } from "../src/state/screen-origin"

Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore, updateAcpConversation } = await import("../src/state/acp-state")
// What the window's own code writes of a conversation goes through the door (`receiveLive`), or the suite fails.
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive: receivingThroughTheDoor, readingLive: readingThroughTheDoor } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingThroughTheDoor, readingThroughTheDoor)
const { stagePrompt } = await import("../src/state/acp-pending")
const { applyLiveSnapshot, applyLiveBatch, hydrateLive, readLive, retryLiveRead, listLive, unlistLive, hydrateLiveSummaries } = await import("../src/state/live-recovery")
installMockBridge()
const notices = mock.method(toast, "error", () => "fixture")
const dismissed = mock.method(toast, "dismiss", () => "fixture")
const sends = mock.method(getMako(), "livePrompt", async () => { throw new Error("Unexpected send") })
const providers = registeredHarnessIds()
try {
  for (const [index, harness] of providers.entries()) {
    const snapshot = auditSnapshot(1, harness)
    snapshot.session.id = auditId(index + 100)
    const id = snapshot.session.id
    applyLiveSnapshot(snapshot)
    const reading = mock.method(getMako(), "liveSnapshot", async () => {
      throw new RuntimeDisconnectedError(true)
    })
    applyLiveBatch({ id, revision: 3, updates: [] })
    await tick()
    for (let i = 0; i < 100; i++) applyLiveBatch({ id, revision: 4 + i, updates: [] })
    await tick()
    assert.equal(reading.mock.callCount(), 2, `${harness}: each burst coalesces into one transient read`)
    assert.equal(notices.mock.callCount(), 0, `${harness}: shared outage has no per-thread toast`)
    assert.equal(acpStore.get().conversations[id]!.blocks.length, snapshot.blocks.length)
    reading.mock.restore()
    const restored = mock.method(getMako(), "liveSnapshot", async () => ({ ...snapshot, revision: 200 }))
    applyLiveBatch({ id, revision: 150, updates: [] })
    await tick()
    assert.equal(acpStore.get().conversations[id]!.revision, 200)
    assert.equal(restored.mock.callCount(), 1, `${harness}: a later batch recovers without an event-stream reconnect`)
    assert.equal(await hydrateLive(id), true, `${harness}: explicit reconnect also retries`)
    restored.mock.restore()
  }
  // Electron hands the renderer an ordinary Error after the preload strips the invoke prefix.
  const slow = new Error(String(new HostCallTimeoutError(false)))
  assert.ok(isHostReadTimeout(slow))
  assert.ok(!isHostReadTimeout(new Error(String(new HostCallTimeoutError(true)))))
  assert.ok(!isHostReadTimeout(new Error("Another read failed: " + slow.message)))
  const held = auditSnapshot(1, providers[0]!)
  held.session.id = auditId(500)
  const target = held.session.id
  listLive([held])
  const stalled = mock.method(getMako(), "liveSnapshot", async () => { throw slow })
  await Promise.all([hydrateLive(target), hydrateLive(target)])
  assert.equal(stalled.mock.callCount(), 1)
  assert.equal(acpStore.get().conversations[target]?.hydrated, false)
  assert.equal(notices.mock.callCount(), 0)
  stalled.mock.restore()
  const restored = mock.method(getMako(), "liveSnapshot", async () => held)
  retryLiveRead(target)
  retryLiveRead(target)
  await tick()
  assert.equal(acpStore.get().conversations[target]?.hydrated, true)
  retryLiveRead(target)
  assert.equal(restored.mock.callCount(), 1, "a wake and the button share one read, and recovery retires the button")
  restored.mock.restore()

  // Switching back while the first open still waits shares its read. Only the visible Thread needs a
  // replacement if that read fails, and an uninterrupted stream can prove it has already caught up.
  const { acp } = await import("../src/state/acp")
  for (const remote of [false, true]) {
    const first = { ...auditSnapshot(1, providers[0]!), ...(remote && { elsewhere: "Studio" }) }
    const second = auditSnapshot(1, providers[1]!)
    const id = auditId(remote ? 512 : 510)
    const other = auditId(remote ? 513 : 511)
    first.session.id = id
    second.session.id = other
    applyLiveSnapshot(first)
    applyLiveSnapshot(second)
    const original = acpStore.get().conversations[id]!.blocks
    const opening = Promise.withResolvers<typeof first>()
    const away = Promise.withResolvers<typeof second>()
    let reads = 0
    const requests = mock.method(getMako(), "liveSnapshot", async (key: string) => {
      if (key === other) return away.promise
      assert.equal(key, id)
      if (++reads === 1) return opening.promise
      return { ...first, revision: 2 }
    })
    acp.activate(personNow(), id)
    for (let i = 0; i < 32; i++) {
      acp.activate(personNow(), other)
      acp.activate(personNow(), id)
    }
    assert.equal(requests.mock.callCount(), 2, "repeated switches share both outstanding reads")
    assert.equal(acpStore.get().conversations[id]?.blocks, original)
    away.reject(slow)
    opening.reject(remote ? new RuntimeDisconnectedError(false, id) : slow)
    await tick()
    assert.equal(requests.mock.callCount(), 3, "only the Thread reopened on screen replaces its failed read")
    assert.equal(acpStore.get().conversations[id]?.revision, 2)
    retryLiveRead(id)
    assert.equal(reads, 2, "a successful replacement retires the retry")
    requests.mock.restore()

    const failure = mock.method(getMako(), "liveSnapshot", async () => { throw slow })
    acp.activate(personNow(), other, false)
    acp.activate(personNow(), id)
    acp.activate(personNow(), other, false)
    acp.activate(personNow(), id)
    await tick()
    assert.equal(failure.mock.callCount(), 2, "a persistent outage stops after the replacement")
    retryLiveRead(id)
    await tick()
    assert.equal(failure.mock.callCount(), 3, "the person can retry the persistent failure")
    applyLiveBatch({ id, revision: 3, updates: [{ kind: "text", text: "next" }] })
    retryLiveRead(id)
    assert.equal(failure.mock.callCount(), 3, "the next contiguous update made the cached transcript current")
    failure.mock.restore()

    const current = mock.method(getMako(), "liveSnapshot", async () => ({ ...first, revision: 4 }))
    acp.activate(personNow(), id)
    acp.activate(personNow(), other, false)
    acp.activate(personNow(), id)
    await tick()
    assert.equal(current.mock.callCount(), 1, "a successful read also answers the return")
    current.mock.restore()
    acp.deactivate(personNow())
  }

  // A move can withdraw the row and list the same conversation ID on a new device before the old read fails.
  for (const visible of [true, false]) {
    const id = auditId(visible ? 516 : 517)
    const first = { ...auditSnapshot(1, providers[0]!), epoch: "first", elsewhere: "First" }
    first.session.id = id
    const second = { ...first, epoch: "second", elsewhere: "Second", revision: 2 }
    const old = Promise.withResolvers<typeof first>()
    const requests = mock.method(getMako(), "liveSnapshot", async () => second)
    requests.mock.mockImplementationOnce(() => old.promise)
    listLive([first])
    acp.activate(personNow(), id)
    const retired = hydrateLive(id)
    unlistLive([id])
    listLive([second])
    acp.activate(personNow(), id)
    if (!visible) acp.deactivate(personNow())
    old.reject(new Error("The previous owner no longer holds this conversation"))
    assert.equal(await retired, false, "a caller of the retired read cannot act on a new owner's answer")
    await tick()
    assert.equal(requests.mock.callCount(), visible ? 2 : 1, "only an open re-listed Session needs a new snapshot")
    assert.equal(acpStore.get().conversations[id]?.hydrated, visible)
    requests.mock.restore()
    acp.deactivate(personNow())
  }

  // The device came back while its copy was still being checked. The old connection's refusal
  // reaches Electron after the account lists the live owner again, or our host reconnects without
  // the remote conversation in its boot list.
  for (const listed of [true, false]) {
    const id = auditId(listed ? 514 : 515)
    const owner = { ...auditSnapshot(1, providers[0]!), epoch: "device", elsewhere: "Studio" }
    owner.session.id = id
    applyLiveSnapshot({ ...owner, revision: 10_000, epoch: "copy-10000", copy: { at: 10_000 } })
    const offline = Promise.withResolvers<typeof owner>()
    const requests = mock.method(getMako(), "liveSnapshot", async () => owner)
    requests.mock.mockImplementationOnce(() => offline.promise)
    acp.activate(personNow(), id)
    if (listed) listLive([owner])
    else hydrateLiveSummaries([], "reconnect")
    const reconnect = hydrateLive(id)
    offline.reject(new Error(interruptionWords({ interruption: "device", unconfirmed: false })))
    assert.ok(await reconnect, "a remote conversation survives reconnect even outside the local boot list")
    retryLiveRead(id)
    assert.equal(requests.mock.callCount(), 2, "reconnect replaces the failed copy read exactly once")
    const current = acpStore.get().conversations[id]
    assert.ok(current?.hydrated && !current.copy)
    assert.equal(current.revision, owner.revision, "the live owner's revision supersedes the copy's timestamp")
    requests.mock.restore()
    acp.deactivate(personNow())
  }

  const { store, actions } = await import("../src/state/session")
  const status = await getMako().gitStatus()
  const { session } = await getMako().setCwd(status.cwd)
  store.set({ meta: session.meta })
  const pending = Promise.withResolvers<typeof status>()
  const waiting = mock.method(getMako(), "gitStatus", () => pending.promise)
  const { transcriptOwner } = await import("../src/state/transcript-owner")
  const bind = (elsewhere: string) => store.set({ elsewhere, workspaceOwner: transcriptOwner(elsewhere).generation })
  bind("first")
  const old = actions.refreshGit()
  await actions.refreshGit("focus")
  assert.equal(waiting.mock.callCount(), 1, "focus during opening leaves its read alone")
  bind("second")
  pending.resolve(status)
  await old
  assert.equal(store.get().git, undefined, "a late answer for a different cloud clone at the same path is ignored")
  waiting.mock.restore()
  const blocked = mock.method(getMako(), "gitStatus", async () => { throw slow })
  await actions.refreshGit()
  const stale = store.get().gitFailure
  assert.equal(stale?.label, "Refresh changes")
  assert.equal(notices.mock.callCount(), 0, "a slow Git read offers recovery in Changes")
  bind("third")
  stale?.run()
  assert.equal(blocked.mock.callCount(), 1, "a stale action cannot read a different machine")
  await actions.refreshGit()
  blocked.mock.restore()
  const back = mock.method(getMako(), "gitStatus", async () => status)
  const retry = store.get().gitFailure
  retry?.run()
  retry?.run()
  await tick()
  assert.equal(back.mock.callCount(), 1)
  assert.equal(store.get().git, status)
  assert.equal(store.get().gitFailure, undefined)
  back.mock.restore()

  const peer = { ...auditSnapshot(1, providers[0]!), elsewhere: "Studio", epoch: "peer" }
  peer.session.id = auditId(541)
  peer.session.cwd = status.cwd
  applyLiveSnapshot(peer)
  acpStore.set({ activeKey: peer.session.id })
  bind(peer.session.id)
  const invalid = mock.method(getMako(), "gitStatus", async () => {
    throw new Error("Error invoking remote method 'mako:git-status': Error: The remote workspace changed. Reopen the Thread from the sidebar.")
  })
  await actions.refreshGit()
  const reopen = store.get().gitFailure
  assert.match(reopen!.line, /remote workspace changed/)
  await actions.refreshGit("focus")
  assert.equal(invalid.mock.callCount(), 1)
  invalid.mock.restore()
  const rebind = mock.method(getMako(), "setCwd")
  reopen!.run()
  await tick()
  assert.deepEqual(rebind.mock.calls.map(call => call.arguments), [[status.cwd, peer.session.id]])
  assert.equal(store.get().git?.cwd, status.cwd)
  rebind.mock.restore()

  const accessRefused = mock.method(getMako(), "gitStatus", async () => {
    throw new Error("This conversation is no longer shared by this device.")
  })
  await actions.refreshGit()
  assert.equal(store.get().gitFailure?.label, "Refresh Thread")
  for (let i = 0; i < 50; i++) await actions.refreshGit("focus")
  assert.equal(accessRefused.mock.callCount(), 1, "window focus cannot lift a refusal")
  assert.equal(store.get().git, undefined)
  accessRefused.mock.restore()
  const confirm = mock.method(getMako(), "liveSnapshot", async () => peer)
  const verifyOwner = store.get().gitFailure!
  verifyOwner.run()
  verifyOwner.run()
  await tick()
  assert.equal(confirm.mock.callCount(), 1)
  assert.equal(store.get().git?.cwd, status.cwd, "explicit refresh checks the same owner and reopens its folder")
  confirm.mock.restore()

  // A second focus effect must not replace the host folder while the first status travels.
  const opened = await getMako().setCwd(status.cwd)
  const opening = Promise.withResolvers<typeof opened>()
  const setCwd = mock.method(getMako(), "setCwd", () => opening.promise)
  const localOpens = [actions.openWorkspace(status.cwd), actions.openWorkspace(status.cwd)]
  assert.equal(setCwd.mock.callCount(), 1, "simultaneous local focus effects share a bind too")
  const firstOpen = actions.openWorkspace(status.cwd, peer.session.id)
  const duplicate = actions.openWorkspace(status.cwd, peer.session.id)
  opening.resolve(opened)
  await Promise.all([...localOpens, firstOpen, duplicate])
  assert.equal(setCwd.mock.callCount(), 2, "a remote owner sharing the path needs a separate bind")
  setCwd.mock.restore()
  const behind = Promise.withResolvers<typeof opened>()
  const switching = mock.method(getMako(), "setCwd", async (_path: string, id?: string) =>
    id === "fin" ? behind.promise : opened)
  const fin = actions.openWorkspace(status.cwd, "fin")
  await actions.openWorkspace(status.cwd, peer.session.id)
  behind.reject(new Error("The active project changed."))
  await fin
  assert.equal(switching.mock.callCount(), 2)
  assert.equal(store.get().elsewhere, peer.session.id)
  assert.equal(store.get().workspaceOwner, transcriptOwner(peer.session.id).generation)
  assert.equal(store.get().gitFailure, undefined)
  switching.mock.restore()
  const { tabsStore, writeCache } = await import("../src/state/tabs")
  const savedTabs = tabsStore.get()
  Object.assign(window, { dispatchEvent: () => true })
  tabsStore.set({ activeId: "viewer" })
  writeCache("local", { meta: store.get().meta, git: status })
  await actions.switchTab("local")
  assert.equal(store.get().elsewhere, undefined)
  assert.equal(store.get().git, status)
  await actions.switchTab("viewer")
  assert.equal(store.get().elsewhere, peer.session.id)
  assert.equal(store.get().workspaceOwner, undefined)
  assert.equal(store.get().git, undefined, "a reselected peer tab checks its grant again even at the same path")
  tabsStore.set(savedTabs)
  acp.deactivate(personNow())
  const { github, githubStore } = await import("../src/state/github")
  const root = "/same"
  const repository = await getMako().githubStatus()
  const info = mock.method(getMako(), "githubStatus", async () => repository)
  const before = Promise.withResolvers<PullRequest | null>()
  const pull = mock.method(getMako(), "pullRequest", () => before.promise)
  const first = github.refresh(root, "branch")
  await tick()
  bind("fourth")
  const after = Promise.withResolvers<PullRequest | null>()
  pull.mock.mockImplementation(() => after.promise)
  const second = github.refresh(root, "branch")
  await tick()
  assert.equal(info.mock.callCount(), 2)
  assert.equal(pull.mock.callCount(), 2, "same-path clones cannot share a pull request")
  before.resolve(null)
  await first
  assert.ok(githubStore.get().loading, "a stale answer cannot finish a newer request")
  const joined = github.refresh(root, "branch")
  assert.equal(pull.mock.callCount(), 2)
  after.resolve(null)
  await Promise.all([second, joined])
  info.mock.restore()
  pull.mock.restore()
  // Different surfaces, repeated presses and a refresh all see the same outstanding Stop.
  const { checkStop, retryStop } = await import("../src/state/live-stop")
  const { activeLiveAcp } = await import("../src/state/acp-state")
  const { CLOUD_CALL_UNCONFIRMED_MESSAGE } = await import("@mako/host/contracts/host-connection")
  const run = auditSnapshot(1, providers[0]!)
  run.session.id = auditId(600)
  const owner = run.session.id
  const live = () => activeLiveAcp(acpStore.get())!
  acpStore.set({ activeKey: owner })
  applyLiveSnapshot(run)
  const joining = Promise.withResolvers<boolean>()
  const bridge = getMako()
  const legacyCancel = mock.method(bridge, "liveCancel", async () => assert.fail("never cancel a conversation by accident"))
  const guarded = bridge.liveCancelRequest
  assert.ok(guarded)
  const stops = mock.fn<typeof guarded>(() => joining.promise)
  bridge.liveCancelRequest = stops
  const press = acp.cancel()
  applyLiveSnapshot({ ...run, revision: 2 })
  const repeated = Array.from({ length: 32 }, () => acp.cancelConversation(owner))
  assert.equal(stops.mock.callCount(), 1)
  assert.deepEqual(stops.mock.calls[0]!.arguments, [owner, auditId(1)])
  assert.equal(live().stop?.expected, auditId(1))
  assert.equal(live().canceling, true)
  acpStore.set({ activeKey: target })
  joining.reject(new Error(CLOUD_CALL_UNCONFIRMED_MESSAGE))
  assert.ok((await Promise.all([press, ...repeated])).every(value => !value))
  assert.equal(live().stop, undefined, "a background failure cannot take over the active conversation")
  acpStore.set({ activeKey: owner })
  const unknown = live().stop!
  assert.equal(unknown.phase, "unknown")
  assert.equal(await acp.cancel(), false)
  const checked = mock.method(getMako(), "liveSnapshot", async () => ({ ...run, revision: 3 }))
  await Promise.all([checkStop(owner, unknown), checkStop(owner, unknown)])
  assert.equal(checked.mock.callCount(), 1)
  assert.equal(stops.mock.callCount(), 1, "checking does not resend Stop")
  assert.equal(live().canceling, false)
  checked.mock.restore()
  const detail = "Check which turn is running and try Stop again."
  stops.mock.mockImplementation(async () => { throw new Error(detail) })
  await acp.cancel()
  const refused = live().stop!
  assert.equal(refused.phase, "refused")
  assert.equal(refused.reason, detail)
  assert.equal(live().canceling, false)
  const late = Promise.withResolvers<boolean>()
  stops.mock.mockImplementation(() => late.promise)
  retryStop(owner, refused)
  retryStop(owner, refused)
  assert.equal(stops.mock.callCount(), 3)
  const successor = auditSnapshot(2, providers[0]!)
  successor.session.id = owner
  applyLiveSnapshot({ ...successor, revision: 4 })
  assert.equal(live().canceling, false, "a new dispatching request has its own Stop even without an idle frame")
  const newer = Promise.withResolvers<boolean>()
  stops.mock.mockImplementation(() => newer.promise)
  retryStop(owner, refused)
  assert.equal(stops.mock.callCount(), 3, "a stale action cannot retry against a successor")
  const current = acp.cancel()
  assert.deepEqual(stops.mock.calls[3]!.arguments, [owner, auditId(2)])
  late.reject(new Error(CLOUD_CALL_UNCONFIRMED_MESSAGE))
  await tick()
  assert.equal(live().stop?.phase, "pending", "the late rejection does not undo a newer Stop")
  newer.resolve(true)
  await current
  assert.equal(live().stop?.phase, "requested")
  assert.equal(live().session.status, "running", "an RPC answer cannot end a turn")
  const idle = { ...successor, requests: successor.requests.map(row => ({ ...row, status: "completed" as const })) }
  applyLiveSnapshot({ ...idle, revision: 5, session: { ...successor.session, status: "ready", backgroundTasks: 1 } })
  const background = Promise.withResolvers<boolean>()
  stops.mock.mockImplementation(() => background.promise)
  const both = Promise.all([acp.stopBackground(owner), acp.stopBackground(owner)])
  assert.equal(stops.mock.callCount(), 5)
  assert.deepEqual(stops.mock.calls[4]!.arguments, [owner, null])
  background.resolve(true)
  await both
  applyLiveSnapshot({ ...successor, revision: 6 })
  assert.equal(live().stop, undefined, "background work cannot hold the next turn")
  const task = mock.method(getMako(), "liveStopAgent", async () => true)
  await Promise.all([acp.stopAgent(owner, { nativeId: "same" }), acp.stopAgent(owner, { nativeId: "same" }), acp.stopAgent(owner, { nativeId: "different" })])
  assert.equal(task.mock.callCount(), 2)
  task.mock.restore()
  const { checkCloudStatus } = await import("../src/state/live-recovery")
  const { cloudHold, holdCloud, releaseCloud } = await import("../src/state/cloud-recovery")
  const readHeld = mock.method(getMako(), "liveSnapshot", async () => ({ ...successor, revision: 7 }))
  for (const unconfirmed of [false, true]) {
    const count = stops.mock.callCount()
    const reads = readHeld.mock.callCount()
    stops.mock.mockImplementation(async () => { throw { interruption: "held", unconfirmed, message: "Any words" } })
    assert.equal(await acp.cancel(), false)
    assert.equal(cloudHold(owner), unconfirmed ? "unknown" : "not-applied")
    assert.equal(live().stop, undefined)
    assert.equal(live().canceling, false)
    assert.equal(live().session.status, "running")
    assert.equal(await acp.cancel(), false)
    await hydrateLive(owner)
    assert.equal(readHeld.mock.callCount(), reads, "a hold prevents even a reconnect read")
    await checkCloudStatus(owner)
    assert.equal(readHeld.mock.callCount(), reads + 1)
    assert.equal(cloudHold(owner), undefined)
    assert.equal(stops.mock.callCount(), count + 1)
  }
  const pause = Promise.withResolvers<typeof successor>()
  readHeld.mock.mockImplementation(() => pause.promise)
  const holdFailure = { error: { interruption: "held", unconfirmed: false } }
  holdCloud(owner, holdFailure)
  const check = checkCloudStatus(owner)
  holdCloud(owner, holdFailure)
  pause.resolve({ ...successor, revision: 8 })
  await check
  assert.equal(cloudHold(owner), "held", "an older status read cannot clear a later hold")
  releaseCloud(owner)
  readHeld.mock.restore()
  const calls = stops.mock.callCount()
  const permission = { id: "permission", sessionId: owner, title: "Continue?", options: [] }
  applyLiveSnapshot({ ...successor, permissions: [permission], revision: 9 })
  stops.mock.mockImplementation(async () => false)
  assert.equal(await acp.cancel(), false)
  assert.deepEqual(stops.mock.calls[calls]!.arguments, [owner, auditId(2)])
  const staleStop = live().stop!
  assert.equal(staleStop.phase, "unknown")
  retryStop(owner, staleStop)
  assert.equal(stops.mock.callCount(), calls + 1)
  const ready = { ...idle, session: { ...idle.session, status: "ready" as const }, permissions: [permission] }
  applyLiveSnapshot({ ...ready, revision: 10 })
  stops.mock.mockImplementation(async () => true)
  assert.equal(await acp.cancel(), true)
  assert.deepEqual(stops.mock.calls[calls + 1]!.arguments, [owner, null])
  applyLiveSnapshot({ ...ready, permissions: [{ ...permission, id: "next" }], revision: 11 })
  assert.equal(live().stop, undefined)
  applyLiveSnapshot({ ...ready, revision: 12, session: { ...ready.session, status: "failed", connection: "disconnected" },
    permissions: [{ ...permission, gone: true }] })
  assert.equal(await acp.cancel(), true, "a disconnected process can leave a permission to dismiss between turns")
  assert.deepEqual(stops.mock.calls[calls + 2]!.arguments, [owner, null])
  let revision = 13
  for (const requests of [[], [...run.requests, ...successor.requests.slice(-1)], [{ ...run.requests[0]!, id: " " }]]) {
    applyLiveSnapshot({ ...successor, requests, revision: revision++ })
    assert.equal(await acp.cancel(), false)
    assert.equal(live().stop?.phase, "unknown")
    assert.equal(stops.mock.callCount(), calls + 3, "never infer an idle target while running")
    applyLiveSnapshot({ ...ready, revision: revision++ })
  }
  applyLiveSnapshot({ ...run, revision: revision++ })
  stops.mock.mockImplementation(async () => { throw new Error("Unknown Mako host method") })
  assert.equal(await acp.cancel(), false)
  assert.equal(live().stop?.phase, "unknown")
  // Publishing pending can synchronously admit the next snapshot before the bridge is called.
  applyLiveSnapshot({ ...successor, revision: revision++ })
  const unsubscribe = acpStore.subscribe(() => {
    if (live().stop?.phase !== "pending") return
    unsubscribe()
    applyLiveSnapshot({ ...run, revision: revision++ })
  })
  stops.mock.mockImplementation(async () => false)
  assert.equal(await acp.cancel(), false)
  assert.deepEqual(stops.mock.calls.at(-1)?.arguments, [owner, auditId(2)], "the press captured the original dispatch")
  assert.equal(live().requests?.at(-1)?.id, auditId(1))
  assert.equal(live().stop, undefined, "the refused earlier Stop cannot block the new turn")
  delete bridge.liveCancelRequest
  applyLiveSnapshot({ ...successor, revision: revision++ })
  assert.equal(await acp.cancel(), false)
  assert.equal(live().stop?.phase, "unknown", "older desks can only check status")
  bridge.liveCancelRequest = guarded
  assert.equal(legacyCancel.mock.callCount(), 0)
  legacyCancel.mock.restore()
  assert.equal(notices.mock.callCount(), 0, "Stop recovery stays with its conversation")
  const id = auditId(100)
  const failure = "Mako could not read the host response: response exceeded its wire limit"
  const reading = mock.method(getMako(), "liveSnapshot", async () => { throw new Error(failure) })
  await hydrateLive(id, true)
  assert.equal(notices.mock.callCount(), 0, "Quiet probe has no visible error")
  await Promise.all([hydrateLive(id), hydrateLive(id)])
  assert.equal(notices.mock.callCount(), 1, "Quiet probe does not consume the first visible failure")
  toast.dismiss(`live-restore:${id}`)
  await hydrateLive(id)
  assert.equal(notices.mock.callCount(), 1, "Dismissed unchanged failure cannot reappear on retry")
  for (let i = 0; i < 100; i++) applyLiveBatch({ id, revision: 202 + i, updates: [] })
  await tick()
  assert.equal(reading.mock.callCount(), 3, "Concurrent callers coalesce and background batches stop retrying")
  const recovered = { ...auditSnapshot(1, "claude"), revision: 500 }
  recovered.session.id = id
  applyLiveSnapshot(recovered)
  assert.ok(dismissed.mock.calls.some((call) => call.arguments[0] === `live-restore:${id}`))
  await hydrateLive(id)
  assert.equal(notices.mock.callCount(), 2, "A new failure after recovery is reported")
  reading.mock.restore()
  const legacy = mock.method(getMako(), "liveSnapshot", async () => {
    throw new Error("Error invoking remote method: Mako's shared host is restarting. This window reconnects on its own.")
  })
  await hydrateLive(auditId(101))
  assert.equal(notices.mock.callCount(), 2, "Older host/IPC disconnect wording is recognized")
  legacy.mock.restore()
  for (const [index, harness] of providers.entries()) {
    const quiet = { ...auditSnapshot(1, harness), activityAt: 1_000 }
    quiet.session.id = auditId(index + 300)
    const held = () => acpStore.get().conversations[quiet.session.id]
    applyLiveSnapshot(quiet)
    assert.equal(held()?.activityAt, 1_000, `${harness}: a snapshot says when the provider last worked`)
    applyLiveBatch({ id: quiet.session.id, epoch: quiet.epoch, revision: quiet.revision + 1, updates: [{ kind: "text", text: "more" }], activityAt: 4_000 })
    assert.equal(held()?.activityAt, 4_000, `${harness}: new output moves it`)
    applyLiveBatch({ id: quiet.session.id, epoch: quiet.epoch, revision: quiet.revision + 2, updates: [] })
    assert.equal(held()?.activityAt, 4_000, `${harness}: a batch without output keeps it`)
    applyLiveBatch({ id: quiet.session.id, epoch: quiet.epoch, revision: quiet.revision + 3, updates: [], nativeActivity: { kind: "compacting", since: 5_000 } })
    assert.deepEqual(held()?.nativeActivity, { kind: "compacting", since: 5_000 }, `${harness}: the batch says what the provider is doing`)
    applyLiveBatch({ id: quiet.session.id, epoch: quiet.epoch, revision: quiet.revision + 4, updates: [{ kind: "text", text: "more" }] })
    assert.deepEqual(held()?.nativeActivity, { kind: "compacting", since: 5_000 }, `${harness}: a batch that does not mention it keeps it`)
    applyLiveBatch({ id: quiet.session.id, epoch: quiet.epoch, revision: quiet.revision + 5, updates: [], nativeActivity: null })
    assert.equal(held()?.nativeActivity, undefined, `${harness}: and it ends when the host says so`)
  }
  // A read the stream moved past while it was out: the batches after its answer wait on it here, so the answer is taken
  // with them, not read again whole. Where one of them never came, it can't be: that read goes again.
  for (const missing of [false, true]) {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(missing ? 701 : 700)
    watched.session.id = id
    applyLiveSnapshot(watched)
    const answers: Array<PromiseWithResolvers<typeof watched>> = []
    const reads = mock.method(getMako(), "liveSnapshot", async () => {
      const answer = Promise.withResolvers<typeof watched>()
      answers.push(answer)
      return answer.promise
    })
    // The owner's page changed under a turn: the window reads the conversation again.
    applyLiveBatch({ id, epoch: "start-1", revision: 11, updates: [], historyChanged: true })
    await tick()
    assert.equal(reads.mock.callCount(), 1, "a changed history is read again")
    // The next turn's words come while that read is out.
    if (!missing) applyLiveBatch({ id, epoch: "start-1", revision: 12, updates: [{ kind: "text", text: "said after the read went out" }] })
    applyLiveBatch({ id, epoch: "start-1", revision: 13, updates: [{ kind: "text", text: " and more" }] })
    await tick()
    answers[0]!.resolve({ ...watched, revision: 11 })
    for (let i = 0; i < 5; i++) await tick()
    const held = acpStore.get().conversations[id]
    if (missing) {
      assert.equal(reads.mock.callCount(), 2, "an answer behind a batch the window never got is read again")
      assert.equal(acpStore.get().conversations[id]?.revision, 10, "and isn't taken: what the window holds stays as it was")
      answers[1]!.resolve({ ...watched, revision: 13 })
      for (let i = 0; i < 5; i++) await tick()
      assert.equal(acpStore.get().conversations[id]?.revision, 13)
    } else {
      assert.equal(reads.mock.callCount(), 1, "an answer the stream moved past is taken with the batches that waited on it, not read again")
      assert.equal(held?.revision, 13, "the batches that waited on the answer are taken after it")
      assert.match(JSON.stringify(held?.blocks), /said after the read went out and more/)
    }
    reads.mock.restore()
  }
  // The batch just before the newest heard is of another start: none of this start's batches is missing by revision
  // alone, but the answer's start never sent the one between it and the newest, so it can't be taken.
  {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(702)
    watched.session.id = id
    applyLiveSnapshot(watched)
    const answers: Array<PromiseWithResolvers<typeof watched>> = []
    const reads = mock.method(getMako(), "liveSnapshot", async () => {
      const answer = Promise.withResolvers<typeof watched>()
      answers.push(answer)
      return answer.promise
    })
    applyLiveBatch({ id, epoch: "start-1", revision: 11, updates: [], historyChanged: true })
    await tick()
    applyLiveBatch({ id, epoch: "start-0", revision: 12, updates: [{ kind: "text", text: "from a start before" }] })
    applyLiveBatch({ id, epoch: "start-1", revision: 13, updates: [{ kind: "text", text: "said after the read went out" }] })
    await tick()
    answers[0]!.resolve({ ...watched, revision: 11 })
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(acpStore.get().conversations[id]?.revision, 10, "a batch of another start doesn't stand for one of this start's")
    assert.equal(reads.mock.callCount(), 2, "the conversation is read again")
    answers[1]!.resolve({ ...watched, revision: 13 })
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(acpStore.get().conversations[id]?.revision, 13)
    reads.mock.restore()
  }
  // A batch the window took while the read was out (it came in order), then one that waits on a read: the answer is
  // behind the batch it took, so it isn't taken whatever waits on it, and the window keeps what it took and reads again.
  {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(703)
    watched.session.id = id
    applyLiveSnapshot(watched)
    const answers: Array<PromiseWithResolvers<typeof watched>> = []
    const reads = mock.method(getMako(), "liveSnapshot", async () => {
      const answer = Promise.withResolvers<typeof watched>()
      answers.push(answer)
      return answer.promise
    })
    const hydrating = hydrateLive(id)
    // A read with a take of its own, out as long: what it's offered is what its verdict takes.
    const spied = Promise.withResolvers<typeof watched | null>()
    let offered = 0
    const spying = readLive(id, () => spied.promise, () => { offered++ })
    await tick()
    assert.equal(reads.mock.callCount(), 1)
    applyLiveBatch({ id, epoch: "start-1", revision: 11, updates: [{ kind: "text", text: "taken while the read was out" }] })
    assert.equal(acpStore.get().conversations[id]?.revision, 11, "a batch in order is taken while a read is out")
    applyLiveBatch({ id, epoch: "start-1", revision: 12, updates: [], historyChanged: true })
    await tick()
    answers[0]!.resolve({ ...watched, revision: 10 })
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(acpStore.get().conversations[id]?.revision, 11, "the answer behind a batch the window took isn't taken")
    assert.match(JSON.stringify(acpStore.get().conversations[id]?.blocks), /taken while the read was out/)
    assert.equal(reads.mock.callCount(), 2, "the conversation is read again")
    spied.resolve({ ...watched, revision: 10 })
    await spying
    assert.equal(offered, 0, "an answer behind a batch the window took isn't offered to the read's take")
    assert.equal(acpStore.get().conversations[id]?.revision, 11)
    answers[1]!.resolve({ ...watched, revision: 12 })
    await hydrating
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(acpStore.get().conversations[id]?.revision, 12)
    reads.mock.restore()
  }
  // With a permanent failure on record, a batch that waits on a read starts none. A read's answer the stream moved
  // past, which its own take declines (a transfer's recovery read that doesn't hold the transfer), still moves the
  // window with the batches that waited on it, as the door did with an answer behind them: nothing else reads again.
  {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(704)
    watched.session.id = id
    applyLiveSnapshot(watched)
    const failing = mock.method(getMako(), "liveSnapshot", async () => { throw new Error("The conversation's record is unreadable") })
    await hydrateLive(id).catch(() => undefined)
    failing.mock.restore()
    const reads = mock.method(getMako(), "liveSnapshot", async () => Promise.withResolvers<LiveSnapshot | null>().promise)
    const answer = Promise.withResolvers<LiveSnapshot | null>()
    let offered = 0
    const reading = readLive(id, () => answer.promise, () => { offered++ })
    applyLiveBatch({ id, epoch: "start-1", revision: 11, updates: [], historyChanged: true })
    applyLiveBatch({ id, epoch: "start-1", revision: 12, updates: [{ kind: "text", text: "said after the read went out" }] })
    await tick()
    assert.equal(reads.mock.callCount(), 0, "a permanent failure on record: the batches that wait start no read")
    answer.resolve({ ...watched, revision: 11 })
    await reading
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(offered, 1, "the read's own take is offered the answer")
    const held = acpStore.get().conversations[id]
    assert.equal(held?.revision, 12, "a declined answer the batches waited on still brings the window to where the stream is")
    assert.match(JSON.stringify(held?.blocks), /said after the read went out/)
    reads.mock.restore()
  }
  /**
   * With a permanent failure on record, a read of conversation `id` whose own take declines its answer, out while
   * `batches` come: they start no read. `hold` puts what the window holds of it in place first. Resolves with what the
   * window holds once the answer is in.
   */
  const declinedRead = async (id: string, hold: () => void, answer: LiveSnapshot, batches: Parameters<typeof applyLiveBatch>[0][]) => {
    hold()
    const failing = mock.method(getMako(), "liveSnapshot", async () => { throw new Error("The conversation's record is unreadable") })
    await hydrateLive(id).catch(() => undefined)
    failing.mock.restore()
    const reads = mock.method(getMako(), "liveSnapshot", async () => Promise.withResolvers<LiveSnapshot | null>().promise)
    const answered = Promise.withResolvers<LiveSnapshot | null>()
    let offered = 0
    const reading = readLive(id, () => answered.promise, () => { offered++ })
    for (const batch of batches) applyLiveBatch(batch)
    await tick()
    assert.equal(reads.mock.callCount(), 0, "a permanent failure on record: the batches that wait start no read")
    answered.resolve(answer)
    await reading
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(offered, 1, "the read's own take is offered the answer")
    reads.mock.restore()
    return acpStore.get().conversations[id]
  }
  // The same, its answer and the batches after it from a newer start of its host than the window holds (one that
  // restarted on the same data root, as a transfer that failed with it does: its epoch names its generation there),
  // or from a start the window can't place against the one it holds: the door takes it, and the batches with it.
  for (const [n, from, to] of [
    [705, "g1.rootAAAA.x", "g2.rootAAAA.y"], [709, "start-1", "start-2"],
    // Two data roots (another device's, or a record lost): the order can't be told, whatever their generations.
    [711, "g1.rootAAAA.x", "g1.rootBBBB.y"], [712, "g5.rootAAAA.x", "g1.rootBBBB.y"],
  ] as const) {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: from, revision: 10 }
    const id = auditId(n)
    watched.session.id = id
    const held = await declinedRead(id, () => applyLiveSnapshot(watched), { ...watched, epoch: to, revision: 1 }, [
      { id, epoch: to, revision: 1, updates: [], historyChanged: true },
      { id, epoch: to, revision: 2, updates: [{ kind: "text", text: "said by the new start" }] },
      { id, epoch: to, revision: 3, updates: [{ kind: "text", text: " and more" }] },
    ])
    assert.equal(held?.epoch, to, `${from} to ${to}: a declined answer of another start still brings the window to it`)
    assert.equal(held?.revision, 3, "and the batches that waited on it are taken after it")
    assert.match(JSON.stringify(held?.blocks), /said by the new start/)
  }
  // A window that holds the conversation at no revision (it was listed before listings said one): the door takes the
  // answer over it, and the batches after it.
  {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(710)
    watched.session.id = id
    const held = await declinedRead(id, () => {
      applyLiveSnapshot(watched)
      updateAcpConversation(id, (current) => ({ ...current, revision: undefined }))
    }, { ...watched, revision: 11 }, [
      { id, epoch: "start-1", revision: 11, updates: [], historyChanged: true },
      { id, epoch: "start-1", revision: 12, updates: [{ kind: "text", text: "said past a window of no revision" }] },
    ])
    assert.equal(held?.revision, 12, "a declined answer over a window of no revision still brings it to where the stream is")
    assert.match(JSON.stringify(held?.blocks), /said past a window of no revision/)
  }
  // A window still starting the conversation: its start's call is cut off, so `attemptStart` reads the conversation
  // instead. That read is answered behind the start's own first batches, and its take declines (the start's request
  // isn't in the answer yet). The door takes it, as it does any answer over a start, and the batches after it, which
  // carry the start. Before, the window stayed starting until the start's retry read it again, 2 s on, and for good if
  // every retry's answer also lacked the request.
  {
    const { beginStart, launch } = await import("../src/state/acp-start")
    const { removeAcpConversation } = await import("../src/state/acp-state")
    const kept = new Map<string, string>()
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      get length() { return kept.size },
      key: (index: number) => [...kept.keys()][index] ?? null,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    } })
    let asked: LiveStartOptions | undefined
    const starts = mock.method(getMako(), "liveStart", async (_harness: string, _cwd: string, options: LiveStartOptions) => {
      asked = options
      throw new RuntimeDisconnectedError(true)
    })
    const answered = Promise.withResolvers<LiveSnapshot | null>()
    let calls = 0
    // The start's read of the conversation, then the read the first batch starts, which fails for good.
    const reads = mock.method(getMako(), "liveSnapshot", async () => {
      calls++
      if (calls === 1) return answered.promise
      if (calls === 2) throw new Error("The conversation's record is unreadable")
      return Promise.withResolvers<LiveSnapshot | null>().promise
    })
    const starting = beginStart(personNow(), { cwd: "/fixture", harness: providers[0]!, blocks: [{ type: "user", text: "Start here" }], hiddenUserPrompt: null })
    const id = starting.key
    const launched = launch(starting, {}, "Start here")
    for (let i = 0; i < 400 && calls < 1; i++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(asked?.initialRequest, "the start went out with its first message")
    const epoch = "g1.rootAAAA.x"
    applyLiveBatch({ id, epoch, revision: 1, updates: [], historyChanged: true })
    for (let i = 0; i < 5; i++) await tick()
    applyLiveBatch({ id, epoch, revision: 2, updates: [{ kind: "text", text: "the start's first words" }],
      requests: [{ ...asked.initialRequest, status: "dispatching" }] })
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(calls, 2, "a permanent failure on record: the batch the start's request came in starts no read")
    assert.equal(acpStore.get().conversations[id]?.kind, "starting")
    const started = auditSnapshot(1, providers[0]!)
    answered.resolve({ ...started, session: { ...started.session, id }, epoch, revision: 1, requests: [], blocks: [] })
    assert.equal(await launched, true)
    for (let i = 0; i < 10; i++) await tick()
    const held = acpStore.get().conversations[id]
    assert.equal(held?.kind, "live", "a declined answer over a start still brings the window to the conversation")
    assert.equal(held?.revision, 2, "and the batches that waited on it are taken after it")
    assert.match(JSON.stringify(held?.blocks), /the start's first words/)
    // The start's retry, 2 s on, finds no conversation to start again.
    removeAcpConversation(id)
    reads.mock.restore()
    starts.mock.restore()
    Reflect.deleteProperty(globalThis, "localStorage")
  }
  // A read of a conversation the window doesn't hold (a capture's, which only wants what the answer says), answered
  // behind batches of it that waited, its take declining: the door doesn't take it, so the window doesn't gain it.
  {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(713)
    watched.session.id = id
    const held = await declinedRead(id, () => {}, { ...watched, revision: 11 }, [
      { id, epoch: "start-1", revision: 11, updates: [], historyChanged: true },
      { id, epoch: "start-1", revision: 12, updates: [{ kind: "text", text: "said of a conversation the window doesn't hold" }] },
    ])
    assert.equal(held, undefined, "a declined answer of a conversation the window doesn't hold doesn't add it")
  }
  // The window holds the account's copy of the conversation, its device off; the device comes back. Its own answer
  // replaces the copy whatever its revision, and the batches that waited on it are taken after it.
  {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(706)
    watched.session.id = id
    // A copy counts its own revisions, under an epoch that names no start: this one's is past the device's answer.
    const held = await declinedRead(id, () => applyLiveSnapshot({ ...watched, epoch: "copy-50", revision: 50, copy: { at: 50 } }), { ...watched, revision: 11 }, [
      { id, epoch: "start-1", revision: 11, updates: [], historyChanged: true },
      { id, epoch: "start-1", revision: 12, updates: [{ kind: "text", text: "said once the device came back" }] },
    ])
    assert.equal(held?.copy, undefined, "the device's own answer replaces the account's copy")
    assert.equal(held?.revision, 12)
    assert.match(JSON.stringify(held?.blocks), /said once the device came back/)
  }
  // An answer the batches waited on, which the read's own take applied: the window is at its revision, and the batch
  // after it, which waits on a read of its own, stays until one. The door doesn't take the same answer a second time.
  {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(707)
    watched.session.id = id
    applyLiveSnapshot(watched)
    const failing = mock.method(getMako(), "liveSnapshot", async () => { throw new Error("The conversation's record is unreadable") })
    await hydrateLive(id).catch(() => undefined)
    failing.mock.restore()
    const reads = mock.method(getMako(), "liveSnapshot", async () => Promise.withResolvers<LiveSnapshot | null>().promise)
    const answered = Promise.withResolvers<LiveSnapshot | null>()
    const reading = readLive(id, () => answered.promise)
    applyLiveBatch({ id, epoch: "start-1", revision: 11, updates: [], historyChanged: true })
    applyLiveBatch({ id, epoch: "start-1", revision: 12, updates: [], historyChanged: true })
    await tick()
    // Each time the door takes a snapshot, the window holds a conversation of its own for it.
    const taken = new Set<unknown>()
    const unsubscribe = acpStore.subscribe(() => {
      const now = acpStore.get().conversations[id]
      if (now?.revision === 11) taken.add(now)
    })
    answered.resolve({ ...watched, revision: 11, blocks: [...watched.blocks, { type: "text", text: "the answer" }] })
    await reading
    for (let i = 0; i < 5; i++) await tick()
    unsubscribe()
    assert.equal(acpStore.get().conversations[id]?.revision, 11, "the take brings the window to the answer")
    assert.equal(taken.size, 1, "and the door doesn't take the same answer again")
    reads.mock.restore()
  }
  // A prompt the host took as a transfer, which a snapshot carries as the transfer's input, isn't staged again beside it.
  {
    const watched = { ...auditSnapshot(1, providers[0]!), epoch: "start-1", revision: 10 }
    const id = auditId(708)
    watched.session.id = id
    applyLiveSnapshot(watched)
    const transferId = "00000000-0000-4000-8000-0000000007a8"
    stagePrompt(id, { id: transferId, text: "Go on in the other harness", attachments: [] })
    assert.deepEqual(acpStore.get().conversations[id]?.pendingPrompts?.map((prompt) => prompt.id), [transferId])
    const bindingId = "00000000-0000-4000-8000-000000000001"
    applyLiveSnapshot({ ...watched, revision: 11, control: {
      activeBindingId: bindingId, bindings: [], merges: [], actions: [],
      transfers: [{ input: { id: transferId, provider: "fixture", bindingId, text: "Go on in the other harness", attachments: [] }, createdAt: 1, state: { kind: "uncertain", error: "Reply lost" } }],
    } })
    assert.deepEqual(acpStore.get().conversations[id]?.pendingPrompts?.map((prompt) => prompt.id) ?? [], [], "a prompt the host holds as a transfer isn't staged again")
  }
  // A start whose answer comes behind its own first batches, which waited on it: the start takes it as its own
  // (`adoptStart`: the binding it replies on), the batches after it replayed. A prompt the start held that a replayed
  // batch carries as a request is the request's alone, not staged again beside it.
  {
    const { beginStart, launch } = await import("../src/state/acp-start")
    // The start is kept in the window's outbox until its receipt, as a window keeps it in its storage.
    const kept = new Map<string, string>()
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      get length() { return kept.size },
      key: (index: number) => [...kept.keys()][index] ?? null,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    } })
    const harness = providers[0]!
    const answer = Promise.withResolvers<LiveSnapshot>()
    let asked: LiveStartOptions | undefined
    const starts = mock.method(getMako(), "liveStart", async (_harness: string, _cwd: string, options: LiveStartOptions) => {
      asked = options
      return answer.promise
    })
    const starting = beginStart(personNow(), { cwd: "/fixture", harness, blocks: [{ type: "user", text: "Start here" }], hiddenUserPrompt: null })
    const id = starting.key
    stagePrompt(id, { id: "follow-up", text: "And then this", attachments: [] })
    const launched = launch(starting, {}, "Start here")
    let done: boolean | undefined
    void launched.then((value) => { done = value })
    for (let i = 0; i < 200 && !asked && done === undefined; i++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(asked?.initialRequest, `the start goes out with its first message (launched: ${done})`)
    const first = { ...asked.initialRequest, status: "completed" as const }
    const followUp = { id: "follow-up", text: "And then this", attachments: [], status: "dispatching" as const }
    // The batches that come before the start's answer read the conversation too: that read is still out.
    const rereads: Array<PromiseWithResolvers<LiveSnapshot | null>> = []
    const reads = mock.method(getMako(), "liveSnapshot", async () => {
      const reread = Promise.withResolvers<LiveSnapshot | null>()
      rereads.push(reread)
      return reread.promise
    })
    applyLiveBatch({ id, epoch: "start-9", revision: 2, updates: [{ kind: "text", text: "Started" }] })
    applyLiveBatch({ id, epoch: "start-9", revision: 3, updates: [{ kind: "text", text: " and going on" }], requests: [first, followUp] })
    await tick()
    const started = auditSnapshot(1, harness)
    answer.resolve({ ...started, session: { ...started.session, id }, epoch: "start-9", revision: 1, requests: [first], blocks: [{ type: "user", requestId: first.id, text: "Start here" }] })
    assert.equal(await launched, true, "the start is delivered")
    for (let i = 0; i < 5; i++) await tick()
    const held = acpStore.get().conversations[id]
    assert.equal(held?.kind, "live")
    assert.equal(held?.revision, 3, "the batches that waited on the answer are taken after it")
    assert.match(JSON.stringify(held?.blocks), /Started and going on/)
    assert.equal(held?.replyBindingId, id, "the start took its answer as its own")
    assert.deepEqual(held?.requests?.map((request) => request.id), [first.id, "follow-up"])
    assert.deepEqual(held?.pendingPrompts?.map((prompt) => prompt.id) ?? [], [], "a prompt a replayed batch carries isn't staged again")
    assert.equal(starts.mock.callCount(), 1)
    for (const reread of rereads) reread.resolve(null)
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(acpStore.get().conversations[id]?.revision, 3)
    reads.mock.restore()
    starts.mock.restore()
    Reflect.deleteProperty(globalThis, "localStorage")
  }
  {
    // A held prompt the host took as a steer comes back as a steer action, not a request: it isn't staged again either.
    const { beginStart, launch } = await import("../src/state/acp-start")
    const kept = new Map<string, string>()
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      get length() { return kept.size },
      key: (index: number) => [...kept.keys()][index] ?? null,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    } })
    const harness = providers[0]!
    const answer = Promise.withResolvers<LiveSnapshot>()
    let asked: LiveStartOptions | undefined
    const starts = mock.method(getMako(), "liveStart", async (_harness: string, _cwd: string, options: LiveStartOptions) => {
      asked = options
      return answer.promise
    })
    const starting = beginStart(personNow(), { cwd: "/fixture", harness, blocks: [{ type: "user", text: "Steer here" }], hiddenUserPrompt: null })
    const id = starting.key
    const steerId = "00000000-0000-4000-8000-00000000057e"
    stagePrompt(id, { id: steerId, text: "Steer it this way", attachments: [] })
    const launched = launch(starting, {}, "Steer here")
    for (let i = 0; i < 200 && !asked; i++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(asked?.initialRequest, "the start goes out with its first message")
    const first = { ...asked.initialRequest, status: "completed" as const }
    const reads = mock.method(getMako(), "liveSnapshot", async () => Promise.withResolvers<LiveSnapshot | null>().promise)
    const started = auditSnapshot(1, harness)
    const bindingId = "00000000-0000-4000-8000-000000000001"
    const control: NonNullable<LiveSnapshot["control"]> = {
      activeBindingId: bindingId, bindings: [], merges: [], transfers: [],
      actions: [{
        input: { kind: "steer", id: steerId, requestId: first.id, text: "Steer it this way", attachments: [] },
        digest: "fixture", bindingId, createdAt: 1, state: { kind: "accepted" },
      }],
    }
    applyLiveBatch({ id, epoch: "steer-9", revision: 2, updates: [{ kind: "text", text: "Steered" }], control })
    await tick()
    answer.resolve({ ...started, session: { ...started.session, id }, epoch: "steer-9", revision: 1, requests: [first], blocks: [{ type: "user", requestId: first.id, text: "Steer here" }] })
    assert.equal(await launched, true, "the start is delivered")
    for (let i = 0; i < 5; i++) await tick()
    const held = acpStore.get().conversations[id]
    assert.equal(held?.revision, 2, "the batch that waited on the answer is taken after it")
    assert.equal(held?.control?.actions?.[0]?.input.id, steerId)
    assert.deepEqual(held?.pendingPrompts?.map((prompt) => prompt.id) ?? [], [], "a prompt the host took as a steer isn't staged again")
    reads.mock.restore()
    starts.mock.restore()
    Reflect.deleteProperty(globalThis, "localStorage")
  }
  assert.equal(sends.mock.callCount(), 0, "Hydration never resends prompts")
  console.log("PASS: all-six refresh outage, bounded retries, retained content, reconnect, genuine errors, dismissal and legacy IPC")
} finally {
  mock.restoreAll()
  Reflect.deleteProperty(globalThis, "window")
}
