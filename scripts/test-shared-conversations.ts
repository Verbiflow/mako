import { registeredHarnessIds } from "./registered-harnesses.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { existsSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { testScratch } from "./lib/test-scratch.mjs"
import { z } from "zod"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { SessionMemory } from "@mako/host/threads/session-memory"
import { withHostClient } from "@mako/host/base/host-client"
import { SharedConversations } from "@mako/host/conversations/shared-conversations"
import { startWebHost } from "@mako/host/transport/server"
import { invokeRuntime, subscribeRuntime, probeRuntime } from "@mako/host/transport/connection"
import { RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { runtimeLocation } from "@mako/host/transport/service"
import { reserveHostReplacement } from "@mako/host/application/local-update-installer"
import { hostCallSchema, hostChannels } from "@mako/host/contracts/host-call-inputs"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { LIVE_FORM } from "@mako/protocol/live-form"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const root = testScratch("mako-peers-")
const directory = testScratch("mako-discovery-bound-")
// A hold is repaired by scanning the temporary folder's hosts, the first 128 of them: on a Mac whose other hosts fill it, this one's may be past them.
process.env.TMPDIR = root
const ownerSocket = join(root, "owner.sock")
const desktopSocket = join(root, "desktop.sock")
const db = join(root, "memory.sqlite")
const ownerMemory = new SessionMemory(db, { pid: 101, startedAt: 1, label: "Mako's dev3 host", socket: ownerSocket }, { alive: () => true })
const desktopMemory = new SessionMemory(db, { pid: 102, startedAt: 2, label: "the installed Mako app", socket: desktopSocket }, { alive: () => true })
const wireSnapshot = z.object({ session: z.object({ id: z.string(), nativeId: z.string().optional() }), requests: z.array(z.object({ id: z.string(), status: z.string() })) })
const events: z.infer<ReturnType<typeof z.json>>[] = []
const prompts: string[] = []
const starts: string[] = []
const approvals: string[] = []
const cancellations: string[] = []
const finishes = new Map<string, () => void>()
const sessions = new Map<string, LiveSessionState>()
const emitters = new Map<string, (event: LiveDriverEvent) => void>()
const providers = registeredHarnessIds()
const drivers = new Map(providers.map((provider) => [provider, {
  ...noCapabilities,
  resume: fixtureResume({ checkpoint: async () => "checkpoint" }),
  approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
  nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
  turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
  provider, available: () => true,
  start: async (cwd, options) => {
    starts.push(provider)
    if (options.emit) emitters.set(options.conversationId, options.emit)
    // As every real driver does: a resumed session names the source it reopened.
    const session: LiveSessionState = { id: options.conversationId, nativeId: `${provider}-native`, nativePath: options.resume ? options.threadPath : undefined, harness: provider, cwd, connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] }
    sessions.set(session.id, session)
    return session
  },
  prompt: async (id, text, _attachments, _settings, dispatch) => {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    prompts.push(text)
    const session = sessions.get(id)!
    emitters.get(id)?.({ type: "live-session", session: { ...session, status: "running" } })
    emitters.get(id)?.({ type: "live-update", id, update: { kind: "text", text: `${text} streamed` } })
    await new Promise<void>((resolve) => { finishes.set(id, resolve) })
    emitters.get(id)?.({ type: "live-session", session: { ...session, status: "ready", lastStop: "cancelled" } })
  },
  permission: async (_id, requestId, _response, dispatch) => { approvals.push(requestId); dispatch.report({ kind: "submitted", source: "callback" }) },
  cancel: async (id) => { cancellations.push(id); finishes.get(id)?.() },
  close: async (id) => { finishes.get(id)?.() },
  setMode: async () => {},
} satisfies ProviderLiveDriver]))
let ownerHost: Awaited<ReturnType<typeof startWebHost>> | undefined
const owner = new LiveConversations({ appPath: root, root: join(root, "owner"), memory: ownerMemory, driver: (provider) => drivers.get(provider), history: async () => null, nativePath: (session) => join(root, `${session.harness}.jsonl`), checkpoint: async () => "checkpoint", resumeVerdict: async () => ({ kind: "resumable", record: "same" }), emit: (event: HostEvent) => ownerHost?.event(event), providerWarmLimit: 10 })
const router = new SharedConversations(desktopMemory, (event) => { events.push(JSON.parse(event.payload)); desktopHost?.conversationEvent(event) })
let desktopHost: Awaited<ReturnType<typeof startWebHost>> | undefined
const info = (pid: number) => ({ protocol: 1 as const, instanceId: randomUUID(), pid, version: "fixture", methods: [...hostChannels] })
const absentFile = async () => new Response(null, { status: 404 })
let snapshotIdentityCase: "normal" | "missing" | "conflicting" | "inactive" | "transient" = "normal"
async function ownerCall(channel: string, args: unknown[]) {
  let value
  switch (channel) {
    case "mako:live-snapshot": {
      const [id] = hostCallSchema(channel).parse(args)
      const snapshot = await owner.refreshedSnapshot(id)
      const observedCase = snapshotIdentityCase
      if (snapshotIdentityCase === "transient") snapshotIdentityCase = "normal"
      value = snapshot && observedCase !== "normal" ? {
        ...snapshot,
        session: { ...snapshot.session, nativeId: (observedCase === "conflicting" || observedCase === "transient") ? "different-native" : undefined },
        control: snapshot.control && { ...snapshot.control, activeBindingId: observedCase === "inactive" ? "different-binding" : snapshot.control.activeBindingId },
      } : snapshot
      break
    }
    case "mako:live-continue": { const [id, bindingId, requestId, text, attachments, tuning] = hostCallSchema(channel).parse(args); value = owner.continueBinding(id, bindingId, requestId, text, attachments, tuning); break }
    case "mako:live-prompt": { const [id, requestId, text, attachments, tuning] = hostCallSchema(channel).parse(args); value = owner.submit(id, requestId, text, attachments, tuning); break }
    case "mako:live-steer-queued": { const [id, input] = hostCallSchema(channel).parse(args); value = await owner.act(id, input); break }
    case "mako:live-permission": { const [id, requestId, response] = hostCallSchema(channel).parse(args); value = await owner.permission(id, requestId, response); break }
    case "mako:live-cancel-request": { const [id, request] = hostCallSchema(channel).parse(args); value = await owner.cancelCurrent(id, request); break }
    case "mako:live-cancel": { const [id] = hostCallSchema(channel).parse(args); value = await owner.cancel(id); break }
    case "mako:live-close": { const [id] = hostCallSchema(channel).parse(args); value = await owner.close(id); break }
    case "mako:live-fork": { const [id, input] = hostCallSchema(channel).parse(args); value = owner.fork(id, input); break }
    default: throw new Error(`Unexpected method ${channel}`)
  }
  return JSON.stringify(value)
}
async function attach(router: SharedConversations, provider: string, nativeId: string) {
  const resolved = await router.resolve(provider, nativeId)
  assert.equal(resolved.kind, "attached")
  if (resolved.kind !== "attached") throw new Error("Owner did not attach")
  return resolved.snapshot
}
async function until(predicate: () => boolean, reason: string) {
  const deadline = Date.now() + 5_000
  while (!predicate()) {
    assert.ok(Date.now() < deadline, reason)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
let closeClient: (() => void) | undefined
try {
  ownerHost = await startWebHost(ownerSocket, ownerCall, absentFile, undefined, info(101))
  desktopHost = await startWebHost(desktopSocket, async (channel, args) => {
    const routed = await router.route(channel, args)
    assert.equal(routed.handled, true, "desktop must never start a second driver")
    return routed.handled ? routed.value : "null"
  }, absentFile, undefined, info(102))
  const client = randomUUID()
  const received: z.infer<ReturnType<typeof z.json>>[] = []
  closeClient = subscribeRuntime(desktopSocket, client, (packet) => {
    if (packet.channel === "event") received.push(JSON.parse(packet.payload))
  }, () => {}, { live: LIVE_FORM })
  for (const provider of providers) {
    const id = randomUUID()
    await owner.start(provider, root, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.connection === "connected", `${provider} connects`)
    assert.equal(owner.connectedSession(provider, `${provider}-native`), id)
    assert.equal((await router.resolve(provider, `${provider}-native`)).kind, "attached")
    assert.deepEqual(await withHostClient("gateway:web:phone", () => router.route("mako:read-live-file", [id, "notes.md"])),
      { handled: false }, "a remote request cannot reach the owner as a local socket read")
    const [a, b] = await Promise.all([attach(router, provider, `${provider}-native`), attach(router, provider, `${provider}-native`)])
    assert.equal(wireSnapshot.parse(a).session.id, id)
    assert.equal(wireSnapshot.parse(b).session.id, id, "two windows attach to the same conversation")
    snapshotIdentityCase = "transient"
    assert.equal(wireSnapshot.parse(await attach(router, provider, `${provider}-native`)).session.id, id, "one stale attachment snapshot is refreshed without a new executor")
    snapshotIdentityCase = "missing"
    assert.equal(wireSnapshot.parse(await attach(router, provider, `${provider}-native`)).session.id, id, "durable active binding identifies a disconnected summary")
    snapshotIdentityCase = "conflicting"
    assert.equal((await router.resolve(provider, `${provider}-native`)).kind, "attached", "durable bindings remain addressable after another native session becomes current")
    snapshotIdentityCase = "inactive"
    assert.equal((await router.resolve(provider, `${provider}-native`)).kind, "attached", "historical bindings resolve to the original journal")
    snapshotIdentityCase = "normal"

    assert.equal(desktopMemory.heldBy(provider, `${provider}-native`)?.conversationId, id)
    const requestId = randomUUID()
    await Promise.all([
      invokeRuntime(desktopSocket, client, "mako:live-prompt", [id, requestId, `${provider} reply`]),
      invokeRuntime(desktopSocket, client, "mako:live-prompt", [id, requestId, `${provider} reply`]),
    ])
    await until(() => prompts.includes(`${provider} reply`), "owner receives the reply")
    assert.equal(prompts.filter((text) => text === `${provider} reply`).length, 1, "duplicate delivery executes once")
    assert.equal(starts.filter((name) => name === provider).length, 1, "no extra provider process")
    await assert.rejects(invokeRuntime(desktopSocket, client, "mako:live-prompt", [id, requestId, "different input"]), /different content/)
    const queuedId = randomUUID()
    await invokeRuntime(desktopSocket, client, "mako:live-prompt", [id, queuedId, `${provider} next`])
    assert.equal(owner.snapshot(id)?.requests.find((request) => request.id === queuedId)?.status, "queued")
    await assert.rejects(invokeRuntime(desktopSocket, client, "mako:live-steer-queued", [id, {
      kind: "steer-queued", id: randomUUID(), requestId, queuedRequestId: queuedId, text: `${provider} next`, attachments: [],
    }]), /can't steer an active turn: Injected driver fixture/, "queued steering reaches the owning host's provider check through either client")
    assert.equal(owner.snapshot(id)?.requests.find((request) => request.id === queuedId)?.status, "queued", "a provider refusal preserves the queue")
    const binding = owner.snapshot(id)?.control?.activeBindingId ?? id
    emitters.get(binding)?.({ type: "live-permission", request: { id: "approval", sessionId: binding, title: "Fixture approval", options: [{ optionId: "allow", name: "Allow" }] } })
    owner.snapshot(id)
    await until(() => received.some((event) => JSON.stringify(event).includes('"approval"')), "permission streams through desktop")
    const approvalId = owner.snapshot(id)?.permissions[0]?.id
    assert.ok(approvalId)
    assert.notEqual(approvalId, "approval")
    await invokeRuntime(desktopSocket, client, "mako:live-permission", [id, approvalId, { kind: "choice", optionId: "allow" }])
    assert.equal(owner.snapshot(id)?.permissions.length, 0)
    const stop = (target: string | null) => invokeRuntime(desktopSocket, client, "mako:live-cancel-request", [id, target])
    const mark = owner.stopMark(id)
    const beforeStop = owner.snapshot(id)
    for (const stale of [null, "", queuedId]) assert.equal(await stop(stale), false)
    assert.deepEqual(owner.snapshot(id)?.requests, beforeStop?.requests, "a stale Stop cannot hold queued messages")
    assert.deepEqual(owner.snapshot(id)?.control?.actions, beforeStop?.control?.actions, "a stale Stop cannot retire an action")
    assert.equal(owner.stopMark(id), mark)
    assert.equal(await stop(requestId), true)
    assert.equal(cancellations.filter(key => key === binding).length, 1)
    await until(() => owner.snapshot(id)?.session.status !== "running", "stop reaches owner")
    assert.ok(received.some((event) => JSON.stringify(event).includes(requestId)), "request updates reach the desktop client")
    assert.equal(desktopMemory.heldBy(provider, `${provider}-native`)?.hostLabel, "Mako's dev3 host", "desktop never steals the lease")
    owner.clearQueue(id)
    const nextId = randomUUID()
    await invokeRuntime(desktopSocket, client, "mako:live-prompt", [id, nextId, `${provider} replacement`])
    await until(() => prompts.includes(`${provider} replacement`), "same owner, same link, next request")
    assert.equal(await stop(requestId), false, "a late repeat cannot follow the active turn")
    assert.equal(owner.activeRequest(id), nextId)
    assert.equal(cancellations.filter(key => key === binding).length, 1)
    assert.equal(await stop(nextId), true)
    await until(() => owner.snapshot(id)?.session.status !== "running", "replacement stopped on request")
    assert.equal(owner.hibernateIfIdle(id), true)
    await until(() => owner.snapshot(id)?.session.connection === "hibernated", "owner hibernates")
    assert.equal(desktopMemory.heldBy(provider, `${provider}-native`), null)
    const sleeping = await router.resolve(provider, `${provider}-native`)
    assert.equal(sleeping.kind, "attached", "hibernation keeps the journal reachable")
    assert.equal(sleeping.kind === "attached" && sleeping.ended, false, "a sleeping conversation's live session goes on")
    const reloadedRouter = new SharedConversations(desktopMemory, () => {})
    assert.equal(wireSnapshot.parse(await attach(reloadedRouter, provider, `${provider}-native`)).session.id, id, "a new desktop connection finds the sleeping owner")
    reloadedRouter.dispose()
    const wakingId = randomUUID()
    await invokeRuntime(desktopSocket, client, "mako:live-prompt", [id, wakingId, `${provider} wake`])
    await until(() => prompts.includes(`${provider} wake`), "the original owner wakes its provider")
    assert.equal(starts.filter((name) => name === provider).length, 2, "one wake on the original host")
    await invokeRuntime(desktopSocket, client, "mako:live-cancel", [id])
    await until(() => owner.snapshot(id)?.session.status !== "running", "woken turn stopped")
    await invokeRuntime(desktopSocket, client, "mako:live-close", [id])
    assert.equal(desktopMemory.heldBy(provider, `${provider}-native`), null)
    assert.ok(desktopMemory.routeForConversation(id), "journal route survives provider close")
    const ended = await router.resolve(provider, `${provider}-native`)
    assert.ok(ended.kind === "attached" && ended.ended, "a closed conversation still owns its session, with its live session ended")
    if (provider === "codex") {
      const forkId = randomUUID()
      const fork = wireSnapshot.parse(await invokeRuntime(desktopSocket, client, "mako:live-fork", [id, {
        id: forkId, provider, point: { kind: "before-run", requestId },
      }]))
      assert.equal(fork.session.nativeId, undefined, "a new fork has no provider session yet")
      const reopened = new SharedConversations(desktopMemory, () => {})
      try {
        const result = await reopened.route("mako:live-snapshot", [forkId])
        assert.ok(result.handled, "an unsent fork remains routable after the receiving host reloads")
        await reopened.route("mako:live-prompt", [forkId, randomUUID(), "fork first reply"])
        await until(() => prompts.some((text) => text.includes("fork first reply")), "the fork's first send reaches its journal owner")
        await reopened.route("mako:live-cancel", [forkId])
        await reopened.route("mako:live-close", [forkId])
      } finally { reopened.dispose() }
    }
  }
  assert.equal(approvals.length, providers.length)
  assert.deepEqual(ownerHost.clients(), [], "peer subscriptions are observers, never shutdown-acknowledging windows")
  assert.deepEqual(await router.route("mako:boot", []), { handled: false }, "workspace and lifecycle calls stay local")
  assert.deepEqual(await router.route("mako:live-start", []), { handled: false }, "new conversations stay local")

  const missingLocation = runtimeLocation(join(root, "missing-ledger"))
  mkdirSync(missingLocation.directory, { recursive: true, mode: 0o700 })
  const missingMemory = new SessionMemory(db, { pid: 505, startedAt: 5, label: "Mako with a missed ledger write", socket: missingLocation.socket, launch: { dataRoot: join(root, "missing-ledger"), executable: process.execPath, cwd: root, profile: "fixture", args: [] } }, { alive: () => true })
  const missingId = randomUUID()
  const missingHost = await startWebHost(missingLocation.socket, async (channel, args) => {
    if (channel === "mako:live-locate") {
      const [provider, nativeId] = hostCallSchema(channel).parse(args)
      if (provider !== "fixture" || nativeId !== "missing-native") return JSON.stringify(null)
      missingMemory.hold(provider, nativeId, missingId)
      return JSON.stringify(missingId)
    }
    assert.equal(channel, "mako:live-snapshot")
    return JSON.stringify({ session: { id: missingId, harness: "fixture", nativeId: "missing-native", status: "ready" }, requests: [] })
  }, absentFile, undefined, info(505))
  try {
    assert.equal(desktopMemory.heldBy("fixture", "missing-native"), null)
    assert.equal(wireSnapshot.parse(await attach(router, "fixture", "missing-native")).session.id, missingId, "discovery repairs a missing ledger entry through the connected owner")
    assert.equal(desktopMemory.heldBy("fixture", "missing-native")?.conversationId, missingId)
  } finally {
    missingHost.close()
    missingMemory.close()
    rmSync(missingLocation.directory, { recursive: true, force: true })
  }

  // Losing the event transport must announce an outage and resubscribe before
  // a UI reconciles an uncertain request. No mutation is replayed by the router.
  // An already-running build can be attached without a migration or restart.
  const legacyLocation = runtimeLocation(join(root, "legacy"))
  mkdirSync(legacyLocation.directory, { recursive: true, mode: 0o700 })
  const legacyMemory = new SessionMemory(db, { pid: 303, startedAt: 3, label: "Mako's older dev host" }, { alive: () => true })
  const legacyId = randomUUID()
  const legacyHistorical = randomUUID()
  legacyMemory.hold("fixture", "legacy-native", legacyId)
  let legacyAcknowledgments = 0
  const legacyShutdownId = randomUUID()
  const legacyHost = await startWebHost(legacyLocation.socket, async (channel, args) => {
    if (channel === "mako:live-fork") {
      const [source, input] = hostCallSchema(channel).parse(args)
      return JSON.stringify({ session: { id: input.move ? source : input.id, harness: input.provider, status: "ready" }, requests: [] })
    }
    if (channel === "mako:workspace-move-hold") {
      const [target] = hostCallSchema(channel).parse(args)
      return JSON.stringify({ companions: [], held: `asked about ${target.conversation}` })
    }
    if (channel === "mako:shutdown-ack") {
      assert.deepEqual(args, [legacyShutdownId])
      legacyAcknowledgments++
      return undefined
    }
    return JSON.stringify({
    session: { id: legacyId, harness: "fixture", nativeId: "legacy-native", status: "ready" }, requests: [],
    control: { activeBindingId: legacyId, bindings: [
      { id: legacyId, provider: "fixture", nativeId: "legacy-native" },
      { id: legacyHistorical, provider: "fixture", nativeId: "legacy-historical" },
    ] },
  })
  }, absentFile, undefined, { ...info(303), methods: ["mako:live-snapshot", "mako:shutdown-ack"] })
  try {
    const legacyWithoutHint = await router.resolve("fixture", "legacy-native", false)
    assert.equal(legacyWithoutHint.kind, "attached", "a live ledger hold repairs its route even before the catalog annotation catches up")
    assert.equal(wireSnapshot.parse(await attach(router, "fixture", "legacy-native")).session.id, legacyId)
    const legacyResolution = await router.resolve("fixture", "legacy-native")
    assert.ok(legacyResolution.kind === "attached")
    assert.equal(legacyResolution.bindingId, undefined, "active older owners use their existing prompt method")
    legacyMemory.hold("fixture", "legacy-historical", legacyId)
    assert.equal((await router.resolve("fixture", "legacy-historical")).kind, "unavailable", "older owners cannot silently redirect an exact historical send")
    legacyMemory.release("fixture", "legacy-historical", legacyId)
    assert.equal(desktopMemory.routeForConversation(legacyId)?.socket, legacyLocation.socket)
    const legacyForkId = randomUUID()
    await router.route("mako:live-fork", [legacyId, { id: legacyForkId, provider: "fixture", point: { kind: "before-run", requestId: randomUUID() } }])
    assert.equal(desktopMemory.routeForConversation(legacyForkId)?.socket, legacyLocation.socket, "an older owner's unsent fork keeps its endpoint")
    const relocated = await router.route("mako:live-fork", [legacyId, { id: randomUUID(), provider: "fixture", point: { kind: "run", requestId: randomUUID() }, thread: "parent", worktree: true, move: true }])
    assert.equal(relocated.handled && wireSnapshot.parse(decodeRuntimeValue(relocated.value)).session.id, legacyId, "a move its owner resumed in the worktree comes back as the same conversation")
    assert.deepEqual(await router.route("mako:workspace-move-hold", [{ thread: "thread", cwd: "/project", conversation: legacyId }]),
      { handled: true, value: JSON.stringify({ companions: [], held: `asked about ${legacyId}` }) }, "the host running the Session on screen says what would hold its Thread's move, as that host encoded it")
    assert.deepEqual(await router.route("mako:workspace-move-hold", [{ thread: "thread", cwd: "/project" }]), { handled: false }, "a Thread in the viewer is asked about here")
    legacyHost.event({ type: "app-shutdown", requestId: legacyShutdownId, action: "restart" })
    await until(() => legacyAcknowledgments === 1, "legacy host shutdown is not blocked by its observer")
    assert.ok(legacyMemory.heldBy("fixture", "legacy-native") === null, "discovery never takes the hold")
  } finally {
    legacyHost.close()
    legacyMemory.close()
    rmSync(legacyLocation.directory, { recursive: true, force: true })
  }

  // A dev profile can exit while idle. Wake that same profile and journal,
  // using a real detached fixture host process through ensureRuntime.
  const restartRoot = join(root, "restart-owner")
  mkdirSync(restartRoot, { recursive: true })
  const restartLocation = runtimeLocation(restartRoot)
  const restartId = randomUUID()
  writeFileSync(join(restartRoot, "fixture.json"), JSON.stringify({ id: restartId, ledger: db }))
  // A host starts as its app's dist-electron/entry.js; this app's entry is the fixture host.
  const restartApp = join(restartRoot, "app")
  mkdirSync(join(restartApp, "dist-electron"), { recursive: true })
  writeFileSync(join(restartApp, "dist-electron", "entry.js"), `import { register } from ${JSON.stringify(import.meta.resolve("tsx/esm/api"))}
register()
await import(${JSON.stringify(import.meta.resolve("./fixtures/shared-conversation-owner.mjs"))})
`)
  // The woken fixture checks this host's liveness for real, so its PID must
  // belong to a process that has exited, not a number some daemon may hold.
  const gonePid = spawnSync(process.execPath, ["-e", ""]).pid
  assert.ok(gonePid > 0)
  const registration = new SessionMemory(db, { pid: gonePid, startedAt: 4, label: "dev3", socket: restartLocation.socket, launch: {
    dataRoot: restartRoot, executable: process.execPath, cwd: process.cwd(), profile: "dev3",
    args: [restartApp],
  } }, { alive: () => false })
  registration.hold("fixture", "restart-native", restartId)
  registration.close()
  let restartedPid: number | undefined
  try {
    // An installer that quit this host to replace its app must not see it reopened.
    mkdirSync(restartLocation.directory, { recursive: true, mode: 0o700 })
    const releaseReplacement = await reserveHostReplacement(restartLocation.socket)
    assert.equal((await router.resolve("fixture", "restart-native")).kind, "unavailable")
    assert.equal((await probeRuntime(restartLocation.socket)).state, "absent", "a live installer reservation blocks automatic wake")
    // The host being replaced removes its runtime directory as it quits.
    rmSync(restartLocation.directory, { recursive: true, force: true })
    assert.equal((await router.resolve("fixture", "restart-native")).kind, "unavailable")
    assert.equal((await probeRuntime(restartLocation.socket)).state, "absent", "the reservation outlives the quit host's cleanup")
    await releaseReplacement()
    assert.ok(!existsSync(`${restartLocation.directory}.replacing`), "release removes the marker")
    assert.equal(wireSnapshot.parse(await attach(router, "fixture", "restart-native")).session.id, restartId)
    const probe = await probeRuntime(restartLocation.socket)
    assert.equal(probe.state, "ready")
    if (probe.state === "ready") restartedPid = probe.info.pid
    assert.ok(restartedPid && restartedPid !== process.pid, "the original profile runs in its own process")
    const requestId = randomUUID()
    await Promise.all([router.route("mako:live-prompt", [restartId, requestId, "wake and continue"]), router.route("mako:live-prompt", [restartId, requestId, "wake and continue"])])
    const saved = z.array(z.object({ id: z.string() })).parse(JSON.parse(readFileSync(join(restartRoot, "requests.json"), "utf8")))
    assert.deepEqual(saved, [{ id: requestId }], "wake preserves command identity across both hosts")
  } finally {
    if (restartedPid) {
      process.kill(restartedPid, "SIGTERM")
      await until(() => { try { process.kill(restartedPid!, 0); return false } catch { return true } }, "restarted fixture exits")
    }
    rmSync(restartLocation.directory, { recursive: true, force: true })
  }

  const before = prompts.length
  ownerHost.close()
  await until(() => events.some((event) => JSON.stringify(event).includes('"connected":false')), "peer disconnect reported")
  const lastRoute = desktopMemory.routeForSession("opencode", "opencode-native")!
  await assert.rejects(router.route("mako:live-prompt", [lastRoute.conversationId, randomUUID(), "not dispatched"]), error =>
    error instanceof RuntimeDisconnectedError && error.conversationId === lastRoute.conversationId)
  await new Promise((resolve) => setTimeout(resolve, 300))
  rmSync(ownerSocket, { force: true })
  ownerHost = await startWebHost(ownerSocket, ownerCall, absentFile, undefined, info(101))
  await until(() => events.some((event) => JSON.stringify(event).includes('"connected":true')), "peer reconnect reported")
  assert.equal(prompts.length, before, "a reconnect itself never resends prompts")
  console.log(`Shared conversations: ${providers.length} providers, same owner, concurrent attach, duplicate sends, queued replies, approvals, stop, close, hibernation, old-host discovery, installer-reserved wake refusal, real-process host wake, event forwarding and reconnect`)
} finally {
  closeClient?.()
  router.dispose()
  desktopHost?.close()
  ownerHost?.close()
  await owner.stop()
  ownerMemory.close()
  desktopMemory.close()
  rmSync(root, { recursive: true, force: true })
}

// Accumulated unresponsive registrations must not make discovery wait per host forever.
{
  const memory = new SessionMemory(join(directory, "memory.sqlite"), { pid: process.pid, startedAt: 1, label: "fixture", socket: join(directory, "self.sock") })
  const servers: ReturnType<typeof createServer>[] = []
  const sockets: string[] = []
  const discovery = new SharedConversations(memory, () => {})
  let probes = 0
  try {
    for (let index = 0; index < 48; index++) {
      const socket = join(directory, `${index}.sock`)
      const server = createServer(() => { probes++ })
      servers.push(server)
      sockets.push(socket)
      await new Promise<void>((resolve) => server.listen(socket, resolve))
    }
    memory.hostSockets = () => sockets
    const began = Date.now()
    const result = await discovery.resolve("codex", "missing-owner")
    assert.equal(result.kind, "unavailable", "an incomplete scan never authorizes another writer")
    assert.ok(Date.now() - began < 5_000, "discovery has a total budget, not a budget per registered host")
    assert.ok(probes < sockets.length, "stop before probing the entire slow registry")
    console.log("Owner discovery: bounded total wait and no false unowned result after deadline")
  } finally {
    discovery.dispose()
    for (const server of servers) { server.closeAllConnections(); server.close() }
    memory.close()
    rmSync(directory, { recursive: true, force: true })
  }
}
