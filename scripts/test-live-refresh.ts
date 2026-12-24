import type { PullRequest } from "@/lib/types"
import { registeredHarnessIds } from "./registered-harnesses.ts"
import assert from "node:assert/strict"
import { mock } from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { toast } from "sonner"
import { auditId, auditSnapshot } from "./performance-audit-fixtures"
import { isHostReadTimeout } from "../src/lib/quiet-retry"
import { HostCallTimeoutError, interruptionWords, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"

Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
// What the window's own code writes of a conversation goes through the door (`receiveLive`), or the suite fails.
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive: receivingThroughTheDoor, readingLive: readingThroughTheDoor } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingThroughTheDoor, readingThroughTheDoor)
const { applyLiveSnapshot, applyLiveBatch, hydrateLive, retryLiveRead, listLive, unlistLive, hydrateLiveSummaries } = await import("../src/state/live-recovery")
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
    acp.activate(id)
    for (let i = 0; i < 32; i++) {
      acp.activate(other)
      acp.activate(id)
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
    acp.activate(other, false)
    acp.activate(id)
    acp.activate(other, false)
    acp.activate(id)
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
    acp.activate(id)
    acp.activate(other, false)
    acp.activate(id)
    await tick()
    assert.equal(current.mock.callCount(), 1, "a successful read also answers the return")
    current.mock.restore()
    acp.deactivate()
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
    acp.activate(id)
    const retired = hydrateLive(id)
    unlistLive([id])
    listLive([second])
    acp.activate(id)
    if (!visible) acp.deactivate()
    old.reject(new Error("The previous owner no longer holds this conversation"))
    assert.equal(await retired, false, "a caller of the retired read cannot act on a new owner's answer")
    await tick()
    assert.equal(requests.mock.callCount(), visible ? 2 : 1, "only an open re-listed Session needs a new snapshot")
    assert.equal(acpStore.get().conversations[id]?.hydrated, visible)
    requests.mock.restore()
    acp.deactivate()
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
    acp.activate(id)
    if (listed) listLive([owner])
    else hydrateLiveSummaries([], true)
    const reconnect = hydrateLive(id)
    offline.reject(new Error(interruptionWords({ interruption: "device", unconfirmed: false })))
    assert.ok(await reconnect, "a remote conversation survives reconnect even outside the local boot list")
    retryLiveRead(id)
    assert.equal(requests.mock.callCount(), 2, "reconnect replaces the failed copy read exactly once")
    const current = acpStore.get().conversations[id]
    assert.ok(current?.hydrated && !current.copy)
    assert.equal(current.revision, owner.revision, "the live owner's revision supersedes the copy's timestamp")
    requests.mock.restore()
    acp.deactivate()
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
  const firstOpen = actions.openWorkspace(status.cwd, peer.session.id)
  const duplicate = actions.openWorkspace(status.cwd, peer.session.id)
  opening.resolve(opened)
  await Promise.all([firstOpen, duplicate])
  assert.equal(setCwd.mock.callCount(), 1, "bind one folder per simultaneous focus")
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
  acp.deactivate()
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
  assert.equal(sends.mock.callCount(), 0, "Hydration never resends prompts")
  console.log("PASS: all-six refresh outage, bounded retries, retained content, reconnect, genuine errors, dismissal and legacy IPC")
} finally {
  mock.restoreAll()
  Reflect.deleteProperty(globalThis, "window")
}
