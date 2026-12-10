/**
 * A provider process whose close failed never leaves its conversation refusing input: whatever asked for the close (a
 * hibernation, a wake or first start that failed, the person's Close, a switch retiring its source), the conversation
 * lets go of the process, execution admission closes it again by itself, a message sent meanwhile waits rather than
 * failing, and it is delivered on one new process once the old one has exited. Nothing starts beside a process that may
 * still write its binding's session. On 2026-12-09 and 12-10 a close judged a process still running while the host's
 * loop was held, and its Thread refused every message ("The agent execution owner changed or is closing") until the
 * host restarted. Real conversation owner, residency, dispatch, switches and execution admission; only the provider is
 * scripted, its processes real children that ignore SIGTERM, and that Mako's signals don't reach while `unkillable`.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { HostFailureError } from "@mako/host/contracts/provider-failure"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { withExecutionAdmission, type AccountAdmission } from "@mako/host/harnesses/execution-admission"
import type { AdmittedLiveDriver, ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { closeProviderProcess, providerProcessGone } from "@mako/host/harnesses/provider-process"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

async function until(check: () => boolean, what: string, ms = 5_000) {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await delay(5)
  assert.ok(check(), what)
}

const root = mkdtempSync(join(tmpdir(), "mako-close-again-"))
const HARNESS = "close-again-fixture"
const OTHER = "close-again-other"
/** Each process the provider started, in order, with the binding it ran. */
const processes: { binding: string; child: ChildProcess }[] = []
/** What each prompt carried, and the harness it reached. */
const prompts: { text: string; harness: string }[] = []
const emits = new Map<string, (event: LiveDriverEvent) => void>()
/** While set, a signal never reaches a process: it outlives SIGKILL, as one under a held loop seems to. */
let unkillable = false
/** The next start's process is spawned, then the start fails with this, as a dropped connection: a cause that clears by itself. */
let startFails: string | undefined
const grace = 20

const sessionOf = (binding: string, harness: string): LiveSessionState => {
  const nativePath = join(root, `${binding}.jsonl`)
  writeFileSync(nativePath, "fixture native session")
  return { id: binding, nativeId: `native-${binding}`, nativePath, harness, cwd: root, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
}
const alive = (binding?: string) => processes.filter((each) => (binding === undefined || each.binding === binding) && !providerProcessGone(each.child))
const latest = (binding: string) => processes.filter((each) => each.binding === binding).at(-1)?.child

const scripted = (harness: string): ProviderLiveDriver => ({
  ...noCapabilities,
  resume: fixtureResume({ checkpoint: async () => "checkpoint", inspect: async () => ({ kind: "available", checkpoint: "checkpoint", strategy: "same-session" }) }),
  approvalEvidence: { kind: "submission-only", reason: "Scripted provider" },
  launchEnvironment: { kind: "unavailable", reason: "Scripted provider" },
  nativeIdentity: { kind: "unavailable", reason: "Scripted provider" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "Scripted provider", feedback: { kind: "next-message", reason: "Scripted provider" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Scripted provider" },
  turnRecovery: { kind: "manual", reason: "Scripted provider" },
  provider: harness,
  available: () => true,
  start: async (_cwd, options) => {
    const binding = options.conversationId
    // Nothing starts while a process before it may still write the binding's session.
    assert.deepEqual(alive(binding), [], "a provider starts only once its binding's last process is gone")
    // It leaves when asked by a line on its input, and ignores SIGTERM.
    const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); process.stdin.on('data', () => process.exit(0)); setInterval(() => {}, 1000); process.stdout.write('ready')"], { stdio: ["pipe", "pipe", "ignore"] })
    await new Promise((resolve) => child.stdout!.once("data", resolve))
    processes.push({ binding, child })
    emits.set(binding, options.emit)
    const fails = startFails
    startFails = undefined
    if (fails) throw new HostFailureError("network", fails)
    return sessionOf(binding, harness)
  },
  prompt: async (id, text, _attachments, _settings, dispatch) => {
    assert.ok(alive(id).length, "a prompt goes to a running process")
    prompts.push({ text, harness })
    dispatch.report({ kind: "submitted", source: "transport-call" })
    const emit = emits.get(id)!
    emit({ type: "live-session", session: { ...sessionOf(id, harness), status: "running" } })
    emit({ type: "live-session", session: sessionOf(id, harness) })
  },
  permission: async () => {}, cancel: async () => {}, setMode: async () => {},
  close: async (id) => {
    const child = latest(id)
    if (!child) return
    const kill = child.kill
    if (unkillable) child.kill = () => false
    try {
      await closeProviderProcess(child, "SIGTERM", grace)
    } finally {
      child.kill = kill
    }
  },
})
const admission: AccountAdmission = {
  resolve: async () => ({ env: {}, account: { name: "fixture", dir: root }, selection: { kind: "unavailable" } }),
  assertCurrent: async () => {},
  principal: async () => undefined,
  mismatch: (principal, expected) => new Error(`signed in as ${principal}, not ${expected}`),
  observeUsage: () => {},
}
// One admission per harness, as the host's registry hands out: it alone knows which processes may still be alive.
const drivers = new Map<string, AdmittedLiveDriver>([HARNESS, OTHER].map((harness) => [harness, withExecutionAdmission(scripted(harness), admission)]))
const owner = new LiveConversations({
  root: join(root, "journals"), appPath: root, driver: (provider) => drivers.get(provider),
  history: async () => null, emit() {}, providerIdleMs: 60_000, providerWarmLimit: 10,
  resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  checkpoint: async () => "checkpoint",
})
const request = (id: string, requestId: string) => owner.snapshot(id)?.requests.find((each) => each.id === requestId)
const status = (id: string, requestId: string) => request(id, requestId)?.status
const session = (id: string) => owner.snapshot(id)!.session
const statuses = new Map<string, Set<string>>()
const conversations = new Set<string>()
const send = (id: string, text: string) => {
  conversations.add(id)
  const requestId = randomUUID()
  owner.submit(id, requestId, text)
  statuses.set(requestId, new Set())
  return requestId
}
/** Every status each message is seen in: none may be `failed`, whatever closes fail around it. */
const watch = setInterval(() => {
  for (const id of conversations)
    for (const each of owner.snapshot(id)?.requests ?? []) statuses.get(each.id)?.add(each.status)
}, 2)
const neverFailed = (requestId: string, what: string) => assert.ok(!statuses.get(requestId)?.has("failed"), `${what}: never marked failed`)
const delivered = (text: string) => prompts.filter((each) => each.text.includes(text))
/** Lets the stuck process go: it exits, as the real one did a quarter second after its close gave up on it. */
const exits = (child: ChildProcess) => {
  unkillable = false
  child.stdin!.write("leave\n")
}
const conversation = async (harness = HARNESS) => {
  const id = randomUUID()
  await owner.start(harness, root, { conversationId: id })
  const first = send(id, `first-${id}`)
  await until(() => status(id, first) === "completed" && owner.lifecycleWork().length === 0, "the first message is answered")
  return id
}

try {
  {
    // A hibernation whose close fails: the conversation lets go of the process and sleeps; a message waits, starts
    // nothing beside it, and is delivered on one new process once it exits. Typing ahead closes it again too.
    const id = await conversation()
    unkillable = true
    const stuck = latest(id)!
    assert.ok(owner.hibernateIfIdle(id))
    await until(() => !owner.lifecycleWork().length && session(id).connection === "hibernated", "the hibernation let go of the process")
    assert.ok(!providerProcessGone(stuck), "though it still runs")
    assert.equal(session(id).status, "ready")
    assert.equal(session(id).error, undefined, "no error is shown for it")
    assert.equal(owner.prewarm(id), "waking")
    const waiting = send(id, "sent while the close had failed")
    await delay(grace * 10)
    assert.equal(status(id, waiting), "queued", "the message waits")
    assert.equal(delivered("sent while the close had failed").length, 0, "nothing was sent to the process whose close failed")
    assert.equal(alive(id).length, 1, "and nothing started beside it")
    exits(stuck)
    await until(() => status(id, waiting) === "completed", "the waiting message is delivered once the process has exited")
    assert.equal(processes.filter((each) => each.binding === id).length, 2, "on one new process")
    neverFailed(waiting, "the message that waited")
    const after = send(id, "after")
    await until(() => status(id, after) === "completed", "the next message is answered")

    // With nothing waiting it heals by itself: once the process exits its binding is free, and the next message wakes.
    unkillable = true
    const again = latest(id)!
    assert.ok(owner.hibernateIfIdle(id))
    await until(() => !owner.lifecycleWork().length && session(id).connection === "hibernated", "the second hibernation let go")
    const binding = owner.snapshot(id)!.control!.activeBindingId
    assert.ok(drivers.get(HARNESS)!.lingering?.(binding), "admission keeps the process that may still be alive")
    exits(again)
    await until(() => drivers.get(HARNESS)!.lingering?.(binding) === undefined, "and frees the binding once it exits, unasked")
    const later = send(id, "later")
    await until(() => status(id, later) === "completed", "the next message wakes it")
    await owner.close(id)
  }

  {
    // A wake that fails, whose close fails too: before, the conversation stayed opening with that process for good, and
    // its held retry never went. Now the retry waits for the process, and goes once it's gone.
    const id = await conversation()
    assert.ok(owner.hibernateIfIdle(id))
    await until(() => session(id).connection === "hibernated", "it sleeps")
    unkillable = true
    startFails = "The connection to the service dropped"
    const retried = send(id, "a wake that fails")
    await until(() => request(id, retried)?.retry !== undefined && !owner.lifecycleWork().length, "the wake failed, and its message goes again by itself")
    const stuck = latest(id)!
    assert.ok(!providerProcessGone(stuck), "its process outlived the close")
    assert.notEqual(session(id).connection, "connected", "the conversation let go of it")
    owner.wakeDue(Date.now() + 3_600_000)
    await delay(grace * 10)
    assert.notEqual(status(id, retried), "completed", "its retry waits for the process")
    assert.equal(alive(id).length, 1, "starting nothing beside it")
    exits(stuck)
    await until(() => status(id, retried) === "completed", "the retry goes once the process is gone")
    neverFailed(retried, "the retried message")
    await owner.close(id)
  }

  {
    // A first start that fails, whose close fails: the same, for a conversation that never ran.
    const id = randomUUID()
    unkillable = true
    startFails = "The connection to the service dropped"
    await owner.start(HARNESS, root, { conversationId: id })
    const first = send(id, "a first message")
    await until(() => request(id, first)?.retry !== undefined && !owner.lifecycleWork().length, "the start failed, and the message goes again by itself")
    const stuck = latest(id)!
    assert.ok(!providerProcessGone(stuck))
    owner.wakeDue(Date.now() + 3_600_000)
    await delay(grace * 10)
    assert.notEqual(status(id, first), "completed")
    assert.equal(alive(id).length, 1, "nothing started beside it")
    exits(stuck)
    await until(() => status(id, first) === "completed", "the message goes once the process is gone")
    neverFailed(first, "the first message")
    await owner.close(id)
  }

  {
    // The person's Close, whose close fails: it doesn't fail, and a message to the closed conversation reopens it
    // rather than "This conversation is still closing. Send again in a moment." forever.
    const id = await conversation()
    unkillable = true
    const stuck = latest(id)!
    await owner.close(id)
    assert.equal(session(id).status, "closed")
    assert.equal(session(id).error, undefined, "no error is left on it")
    const reopening = send(id, "after a Close whose close failed")
    await delay(grace * 10)
    assert.equal(status(id, reopening), "queued", "the message waits")
    assert.equal(alive(id).length, 1)
    exits(stuck)
    await until(() => status(id, reopening) === "completed", "and reopens the conversation once the process is gone")
    neverFailed(reopening, "the message to the closed conversation")
    await owner.close(id)
  }

  {
    // A switch whose source won't close: it completes on its destination, which runs its own session. Before, it was
    // taken back onto a process that took no input, and the next message was refused.
    const id = await conversation()
    unkillable = true
    const stuck = latest(id)!
    const switching = randomUUID()
    owner.transfer(id, { id: switching, provider: OTHER, text: "goes on the destination", attachments: [] })
    conversations.add(id)
    statuses.set(switching, new Set())
    await until(() => status(id, switching) === "completed", "the switch's message is delivered on its destination")
    assert.deepEqual(delivered("goes on the destination").map((each) => each.harness), [OTHER])
    assert.equal(session(id).harness, OTHER)
    neverFailed(switching, "the switch's message")
    const next = send(id, "after the switch")
    await until(() => status(id, next) === "completed", "and the next message goes there too")
    exits(stuck)
    await until(() => providerProcessGone(stuck), "the source's process leaves")
    await until(() => drivers.get(HARNESS)!.lingering?.(id) === undefined, "and its binding is free again")
    await owner.close(id)
  }
} finally {
  clearInterval(watch)
  await owner.stop()
  for (const { child } of processes) if (!providerProcessGone(child)) child.kill("SIGKILL")
  rmSync(root, { recursive: true, force: true })
}
console.log("Close again: a close that fails (hibernating, waking, starting, closing, switching) lets go of the process; admission closes it again by itself, nothing starts beside it, and what waited is delivered once it has exited, never failed")
