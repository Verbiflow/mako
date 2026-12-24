/**
 * Closing a Codex session resolves once its app-server is gone, however the app-server behaves on the way out, and
 * rejects only while it may still be running. The real Codex engine (`createCodexEngine`) and the real Codex live
 * driver under execution admission, over a fake app-server (`fixtures/fake-codex-app-server.mjs`) that runs turns and
 * misbehaves on shutdown as each scenario asks. Before #2188, a cancel not confirmed within the shutdown grace, or a
 * transport that ended mid-close, failed a close whose process was killed, and the binding refused input.
 *
 * "Outlived" needs a process Mako's signals can't reach: while `unkillable`, the app-server's handle drops every signal,
 * as test-close-again.ts does, and the process leaves only when the test kills it by its pid.
 */
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import type { ChildProcess, SpawnOptions } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { mock } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { processRunner } from "@mako/git/process-runner"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { LiveUpdate } from "@mako/sessions/live-content"
import { createCodexEngine } from "@mako/host/harnesses/codex-app"
import { createCodexLiveDriver } from "@mako/host/harnesses/codex/live-driver"
import { createCodexProcessProbe } from "@mako/host/harnesses/codex/process-probe"
import { withExecutionAdmission, type AccountAdmission } from "@mako/host/harnesses/execution-admission"
import { SHUTDOWN_GRACE_MS } from "@mako/host/harnesses/live-driver"
import { ProviderProcessOutlivedError, providerProcessGone } from "@mako/host/harnesses/provider-process"
import { admitted } from "./fixtures/admitted-start.ts"

const FIXTURE = resolve("scripts/fixtures/fake-codex-app-server.mjs")
const UNCONFIRMED = "a session closed without its turn's cleanup confirmed; ending its process ends that work"

type Knobs = { interrupt?: "confirm" | "unconfirmed" | "exit"; sigterm?: "exit" | "ignore" }
type Spawned = { child: ChildProcess; signals: string[]; aliveAtSpawn: ChildProcess[] }

const root = mkdtempSync(join(tmpdir(), "mako-codex-shutdown-"))
const log = join(root, "fake-codex.jsonl")
const spawned: Spawned[] = []
/** While set, a signal never reaches an app-server: it outlives SIGKILL, as one under a held loop seems to. */
let unkillable = false

// Only the app-server's executable is replaced; the engine still spawns it through the host's runner and speaks to it
// over its stdin and stdout.
const originalSpawn = processRunner.spawn
const spawnMock = mock.method(processRunner, "spawn", (command: string, args: readonly string[], settings: SpawnOptions) => {
  if (args[0] !== "app-server") return originalSpawn(command, args, settings)
  const child = originalSpawn(process.execPath, [FIXTURE], settings)
  const entry: Spawned = { child, signals: [], aliveAtSpawn: spawned.filter((each) => !providerProcessGone(each.child)).map((each) => each.child) }
  const kill = child.kill.bind(child)
  child.kill = (signal?: NodeJS.Signals | number) => {
    entry.signals.push(String(signal ?? "SIGTERM"))
    return unkillable ? false : kill(signal)
  }
  spawned.push(entry)
  return child
})

const warnings: HostLogLine[] = []
const stopFollowing = followHostLog((line) => { if (line.level === "warn") warnings.push(line) })
const unconfirmedWarnings = (id: string) => warnings.filter((line) => line.message === UNCONFIRMED && line.fields?.session === id)

const events: LiveDriverEvent[] = []
const emit = (event: LiveDriverEvent) => { events.push(event) }
const session = (id: string): LiveSessionState | undefined =>
  events.findLast((event): event is Extract<LiveDriverEvent, { type: "live-session" }> => event.type === "live-session" && event.session.id === id)?.session
const texts = (id: string) => events.flatMap((event): LiveUpdate[] => {
  if (event.type === "live-update" && event.id === id) return [event.update]
  if (event.type === "live-updates" && event.id === id) return event.updates
  return []
}).flatMap((update) => update.kind === "text" ? [update.text] : [])
/** What the fake app-server `pid` was asked, and the signals it ignored (`MAKO_FAKE_CODEX_LOG`). */
const FakeLogSchema = z.object({ pid: z.number(), method: z.string().optional(), signal: z.string().optional() })
const methods = (pid: number | undefined) => readFileSync(log, "utf8").trim().split("\n").map((line) => FakeLogSchema.parse(JSON.parse(line))).filter((entry) => entry.pid === pid)

async function until(check: () => boolean, what: string, ms = 10_000) {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await delay(5)
  assert.ok(check(), what)
}
const env = (knobs: Knobs): NodeJS.ProcessEnv => ({
  CODEX_EXECUTABLE: process.execPath,
  PATH: process.env.PATH,
  MAKO_FAKE_CODEX_LOG: log,
  MAKO_FAKE_CODEX_THREAD: `fake-thread-${randomUUID()}`,
  ...knobs.interrupt && { MAKO_FAKE_CODEX_INTERRUPT: knobs.interrupt },
  ...knobs.sigterm && { MAKO_FAKE_CODEX_SIGTERM: knobs.sigterm },
})
const dispatch = () => ({ operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
const mcpSnapshot = async () => ({ cwd: root, generatedAt: Date.now(), servers: [], providers: [] })
const latest = () => spawned.at(-1)!
const elapsed = async (work: Promise<unknown>) => {
  const started = performance.now()
  await work
  return performance.now() - started
}

const codex = createCodexEngine({ dataRoot: root })

/** A session on a new app-server, answered once; `resume` opens that thread instead of a new one. */
async function open(knobs: Knobs = {}, reuse?: { id: string; resume: string }) {
  const id = reuse?.id ?? randomUUID()
  await codex.start(root, admitted("codex", { conversationId: id, emit, mcpSnapshot, resume: reuse?.resume }, { env: env(knobs) }))
  const process = latest()
  const prompt = (text: string) => codex.prompt(id, text, [], undefined, dispatch())
  return { id, process, prompt, thread: session(id)!.nativeId! }
}
/** A turn still running, as a model at work leaves it. */
async function holding(conversation: Awaited<ReturnType<typeof open>>) {
  await conversation.prompt("hold")
  await until(() => texts(conversation.id).includes("holding") && session(conversation.id)?.status === "running", "the held turn runs")
}

try {
  {
    // Stop alone has no subsequent Close to tell the host that the turn ended.
    const first = await open({ interrupt: "exit" })
    await holding(first)
    await assert.rejects(codex.cancel(first.id))
    assert.ok(providerProcessGone(first.process.child))
    assert.equal(session(first.id)?.connection, "disconnected")
    assert.equal(session(first.id)?.status, "failed")
    const second = await open({}, { id: first.id, resume: first.thread })
    assert.equal(second.thread, first.thread)
    await second.prompt("next")
    await until(() => session(second.id)?.status === "ready", "the new turn finishes")
    assert.deepEqual(texts(first.id), ["holding", "answered next"])
    await codex.close(second.id)
    console.log("PASS: exit during Stop disconnects the session and the next message resumes without replay")
  }

  {
    // (1) A graceful end, idle: one SIGTERM and the process is gone.
    const idle = await open()
    await idle.prompt("hello")
    await until(() => texts(idle.id).includes("answered hello") && session(idle.id)?.status === "ready", "the turn is answered")
    await codex.close(idle.id)
    assert.ok(providerProcessGone(idle.process.child), "the app-server is gone once the close resolves")
    assert.deepEqual(idle.process.signals, ["SIGTERM"], "one SIGTERM ended it")
    assert.equal(session(idle.id)?.status, "closed")
    assert.deepEqual(unconfirmedWarnings(idle.id), [], "nothing is warned of")
    assert.ok(await elapsed(codex.close(idle.id)) < 100, "closing it again finds nothing left to close")
    await assert.rejects(idle.prompt("after"), /not running/, "and it takes no more input")

    // (1) A graceful end mid-turn: the interrupt is confirmed, then the process ends.
    const turning = await open()
    await holding(turning)
    await codex.close(turning.id)
    assert.ok(methods(turning.process.child.pid).some((entry) => entry.method === "turn/interrupt"), "the running turn was interrupted")
    assert.ok(providerProcessGone(turning.process.child))
    assert.deepEqual(turning.process.signals, ["SIGTERM"])
    assert.deepEqual(unconfirmedWarnings(turning.id), [])
    console.log("PASS: a close, idle or mid-turn with its interrupt confirmed, resolves with its app-server gone")
  }

  {
    // (2) An interrupt never confirmed: the close waits out the grace, warns, ends the process and resolves.
    const unconfirmed = await open({ interrupt: "unconfirmed" })
    await holding(unconfirmed)
    const took = await elapsed(codex.close(unconfirmed.id))
    assert.ok(took >= SHUTDOWN_GRACE_MS - 50, `the close waited for the interrupt's confirmation (${Math.round(took)} ms)`)
    assert.equal(unconfirmedWarnings(unconfirmed.id).length, 1, "the unconfirmed cleanup is warned of")
    assert.ok(providerProcessGone(unconfirmed.process.child), "and the app-server is gone")
    assert.equal(session(unconfirmed.id)?.status, "closed")

    // (2) The transport ends mid-close: the app-server exits as it's asked to interrupt.
    const exiting = await open({ interrupt: "exit" })
    await holding(exiting)
    await codex.close(exiting.id)
    assert.equal(exiting.process.child.exitCode, 0, "the app-server left by itself")
    assert.equal(unconfirmedWarnings(exiting.id).length, 1, "the cleanup it never confirmed is warned of")
    assert.equal(session(exiting.id)?.status, "closed")
    console.log("PASS: an interrupt never confirmed, or a transport that ends mid-close, is warned of and the close resolves once the app-server is gone")
  }

  {
    // (3) SIGTERM ignored: SIGKILL follows, and the close resolves.
    const stubborn = await open({ sigterm: "ignore" })
    await codex.close(stubborn.id)
    assert.deepEqual(stubborn.process.signals, ["SIGTERM", "SIGKILL"])
    assert.equal(stubborn.process.child.signalCode, "SIGKILL")
    assert.ok(methods(stubborn.process.child.pid).some((entry) => entry.signal === "SIGTERM"), "the app-server heard SIGTERM and stayed")
    console.log("PASS: an app-server that ignores SIGTERM is killed, and the close resolves")
  }

  {
    // (4) Outlived: the close rejects and keeps the session; the next close ends it and resolves.
    const outliving = await open({ sigterm: "ignore" })
    unkillable = true
    await assert.rejects(codex.close(outliving.id), ProviderProcessOutlivedError, "a close that can't prove its process gone rejects")
    assert.ok(!providerProcessGone(outliving.process.child), "the app-server still runs")
    assert.equal(session(outliving.id)?.status, "closed", "and takes no input")
    unkillable = false
    const signalsBefore = outliving.process.signals.length
    await codex.close(outliving.id)
    assert.ok(outliving.process.signals.length > signalsBefore, "the next close found the session kept, and signalled its process again")
    assert.ok(providerProcessGone(outliving.process.child), "and resolved once it was gone")
    assert.ok(await elapsed(codex.close(outliving.id)) < 100, "then the session is gone too")
    console.log("PASS: a close whose app-server outlives it rejects and keeps the session; the next close ends the app-server and resolves")
  }

  {
    // (5) A restart mid-turn: a Close whose interrupt Codex never confirmed, then the same thread on a fresh process.
    const first = await open({ interrupt: "unconfirmed" })
    await holding(first)
    await codex.close(first.id)
    const second = await open({}, { id: first.id, resume: first.thread })
    assert.notEqual(second.process.child.pid, first.process.child.pid, "the thread opens on a fresh app-server")
    assert.ok(!second.process.aliveAtSpawn.includes(first.process.child), "started once the old one was gone")
    assert.ok(methods(second.process.child.pid).some((entry) => entry.method === "thread/resume"), "resuming the same thread")
    assert.equal(second.thread, first.thread)
    await second.prompt("next")
    await until(() => texts(first.id).includes("answered next") && session(first.id)?.status === "ready", "the next message is answered")
    await codex.close(first.id)
    console.log("PASS: a session closed mid-turn resumes its thread on a fresh app-server, and the next message is answered")
  }

  {
    // (5) The same through execution admission, whose close outlives its app-server: a start of the same binding waits,
    // starts nothing beside the old app-server, and opens the thread on a fresh one once the old one has exited.
    let knobs: Knobs = { sigterm: "ignore" }
    const admission: AccountAdmission = {
      resolve: async () => ({ env: env(knobs), account: { name: "fixture", dir: root }, selection: { kind: "unavailable" } }),
      assertCurrent: async () => {},
      principal: async () => undefined,
      mismatch: (principal, expected) => new Error(`signed in as ${principal}, not ${expected}`),
      observeUsage: () => {},
    }
    const driver = withExecutionAdmission(createCodexLiveDriver(createCodexProcessProbe(), { dataRoot: root }), admission)
    const id = randomUUID()
    await driver.start(root, { conversationId: id, emit, mcpSnapshot })
    const old = latest()
    const thread = session(id)!.nativeId!
    await driver.prompt(id, "hold", [], undefined, dispatch())
    await until(() => texts(id).includes("holding") && session(id)?.status === "running", "the held turn runs")
    unkillable = true
    await assert.rejects(async () => driver.close(id), ProviderProcessOutlivedError)
    assert.ok(driver.lingering?.(id), "admission keeps the app-server that may still be running")
    knobs = {}
    const spawnsBefore = spawned.length
    const restarting = driver.start(root, { conversationId: id, emit, mcpSnapshot, resume: thread })
    await delay(500)
    assert.equal(spawned.length, spawnsBefore, "the start waits: nothing starts beside the old app-server")
    unkillable = false
    process.kill(old.child.pid!, "SIGKILL")
    await restarting
    const fresh = latest()
    assert.ok(providerProcessGone(old.child))
    assert.deepEqual(fresh.aliveAtSpawn, [], "the fresh app-server started once the old one was gone")
    assert.ok(methods(fresh.child.pid).some((entry) => entry.method === "thread/resume"), "and resumed the same thread")
    await driver.prompt(id, "next", [], undefined, dispatch())
    await until(() => texts(id).includes("answered next") && session(id)?.status === "ready", "the next message is answered")
    await driver.close(id)
    assert.ok(providerProcessGone(fresh.child))
    console.log("PASS: under admission, a start behind an app-server that outlived its close waits for it, then resumes the thread on a fresh one")
  }
} finally {
  unkillable = false
  stopFollowing()
  for (const { child } of spawned) if (!providerProcessGone(child)) child.kill("SIGKILL")
  spawnMock.mock.restore()
  rmSync(root, { recursive: true, force: true })
}
console.log("Codex shutdown: a close resolves once its app-server is gone, whatever it does on the way out, and rejects only while it may still run")
