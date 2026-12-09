/**
 * A provider whose close failed is closed again by itself, and its Thread takes messages again: never a dead end until
 * the host restarts. On 2026-12-09 an idle provider's hibernation judged its process still running (the loop had been
 * held while it exited), its execution owner then refused every message ("The agent execution owner changed or is
 * closing"), and the message waiting for it kept every later hibernation, the only thing that closed again, from
 * running. Real conversation owner, residency, dispatch and execution admission; only the provider is scripted, its
 * process a real child that ignores SIGTERM until the test lets it go.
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
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { withExecutionAdmission, type AccountAdmission } from "@mako/host/harnesses/execution-admission"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { closeProviderProcess, providerProcessGone } from "@mako/host/harnesses/provider-process"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

async function until(check: () => boolean, what: string, ms = 5_000) {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await delay(5)
  assert.ok(check(), what)
}

const root = mkdtempSync(join(tmpdir(), "mako-close-again-"))
const nativePath = join(root, "native-session.jsonl")
writeFileSync(nativePath, "fixture native session")

const id = randomUUID()
const session: LiveSessionState = { id, nativeId: "native-close-again", nativePath, harness: "close-again-fixture", cwd: root, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
/** Each process the provider started, in order. */
const processes: ChildProcess[] = []
const prompts: string[] = []
let owner: LiveConversations | undefined
/** While set, a signal never reaches the process: it outlives SIGKILL as one stuck in the kernel would. */
let unkillable = false
const grace = 20

const spawnProvider = async () => {
  // It leaves when asked by a line on its input, and ignores SIGTERM.
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); process.stdin.on('data', () => process.exit(0)); setInterval(() => {}, 1000); process.stdout.write('ready')"], { stdio: ["pipe", "pipe", "ignore"] })
  await new Promise((resolve) => child.stdout!.once("data", resolve))
  processes.push(child)
  return child
}
const current = () => processes.at(-1)!

const driver: ProviderLiveDriver = {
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
  provider: "close-again-fixture",
  available: () => true,
  start: async () => {
    // Nothing starts while a process before it may still write the session.
    assert.ok(processes.every(providerProcessGone), "a provider starts only once the one before it is gone")
    await spawnProvider()
    return session
  },
  prompt: async (_id, text, _attachments, _settings, dispatch) => {
    assert.ok(!providerProcessGone(current()), "a prompt goes to a running process")
    prompts.push(text)
    dispatch.report({ kind: "submitted", source: "transport-call" })
    owner!.observe({ type: "live-session", session: { ...session, status: "running" } })
    owner!.observe({ type: "live-session", session })
  },
  permission: async () => {}, cancel: async () => {}, setMode: async () => {},
  close: async () => {
    const child = current()
    const kill = child.kill
    if (unkillable) child.kill = () => false
    try {
      await closeProviderProcess(child, "SIGTERM", grace)
    } finally {
      child.kill = kill
    }
  },
}
const admission: AccountAdmission = {
  resolve: async () => ({ env: {}, account: { name: "fixture", dir: root }, selection: { kind: "unavailable" } }),
  assertCurrent: async () => {},
  principal: async () => undefined,
  mismatch: (principal, expected) => new Error(`signed in as ${principal}, not ${expected}`),
  observeUsage: () => {},
}
owner = new LiveConversations({
  root: join(root, "journals"), appPath: root, driver: () => withExecutionAdmission(driver, admission),
  history: async () => null, emit() {}, providerIdleMs: 60_000, providerWarmLimit: 10,
  resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  checkpoint: async () => "checkpoint",
})
const status = (request: string) => owner!.snapshot(id)?.requests.find((each) => each.id === request)?.status
const connection = () => owner!.snapshot(id)?.session.connection
const send = (text: string) => {
  const request = randomUUID()
  owner!.submit(id, request, text)
  return request
}

try {
  await owner.start("close-again-fixture", root, { conversationId: id })
  const first = send("first")
  await until(() => status(first) === "completed" && owner!.lifecycleWork().length === 0, "the first message is answered")

  // The idle provider's close can't prove its process gone: the hibernation fails, and the provider stays put.
  unkillable = true
  const stuck = current()
  assert.ok(owner.hibernateIfIdle(id))
  await until(() => !owner!.lifecycleWork().length && connection() === "connected" && stuck.listenerCount("exit") > 0, "the hibernation failed and its provider stayed")
  await delay(grace * 6)
  assert.equal(connection(), "connected", "a close that failed leaves the provider where it was")

  // A message comes while the process still runs: it closes again, which fails again, and the message waits for it
  // rather than going to an owner that refuses it or to a second process beside the first.
  const waiting = send("sent while the close had failed")
  await delay(grace * 10)
  assert.equal(status(waiting), "queued", "the message waits")
  assert.deepEqual(prompts, ["first"], "nothing was sent to the provider whose close failed")
  assert.equal(processes.length, 1, "and nothing started in its place")
  assert.ok(!providerProcessGone(stuck))

  // Its process exits: the close goes again by itself, the provider hibernates, wakes on a new process, and the
  // message that waited is delivered.
  unkillable = false
  stuck.stdin!.write("leave\n")
  await until(() => status(waiting) === "completed", "the waiting message is delivered once the process has exited")
  assert.deepEqual(prompts, ["first", "sent while the close had failed"])
  assert.equal(processes.length, 2, "on one new process")
  assert.equal(connection(), "connected")

  // And the Thread goes on as usual.
  const after = send("after")
  await until(() => status(after) === "completed", "the next message is answered")

  // A failed close with nothing waiting still recovers by itself once its process is gone: the next message wakes it.
  unkillable = true
  const again = current()
  assert.ok(owner.hibernateIfIdle(id))
  await until(() => !owner!.lifecycleWork().length && again.listenerCount("exit") > 0, "the second hibernation failed")
  await delay(grace * 6)
  unkillable = false
  again.stdin!.write("leave\n")
  await until(() => connection() === "hibernated", "with its process gone, the close goes again and the provider hibernates")
  const later = send("later")
  await until(() => status(later) === "completed", "and the next message wakes it")
  assert.equal(processes.length, 3)
} finally {
  await owner.stop()
  for (const child of processes) if (!providerProcessGone(child)) child.kill("SIGKILL")
  rmSync(root, { recursive: true, force: true })
}
console.log("Close again: a provider whose close failed takes nothing and has nothing started beside it; once its process exits it closes again by itself, and the message that waited is delivered")
