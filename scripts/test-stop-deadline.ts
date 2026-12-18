// Stop is bounded on every harness (`STOP_DEADLINE_MS`): a harness that never answers its Stop (Codex waiting on a turn's
// end it never reports, after `turn/interrupt`) no longer holds the turn, or every message queued behind it, with no
// limit. Past the deadline Mako ends the turn as stopped, closes the binding's process, and the next message opens the
// session again and goes. A harness that answers in time keeps its process.
//
//   npx tsx --tsconfig tsconfig.app.json scripts/test-stop-deadline.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { LiveConversations, STOP_DEADLINE_MS } from "@mako/host/conversations/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const root = mkdtempSync(join(tmpdir(), "mako-stop-deadline-"))
const DEADLINE_MS = 300

async function world(name: string, cancel: "never" | "at once") {
  const id = randomUUID(), first = randomUUID()
  const prompts: string[] = []
  let starts = 0, closes = 0, cancels = 0
  let state: LiveSessionState
  let owner: LiveConversations
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    resume: fixtureResume(),
    steering: { kind: "unavailable", reason: "Injected driver fixture" },
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider: "codex", available: () => true,
    async start(cwd, options) {
      starts++
      state = { id: options.conversationId, harness: "codex", cwd, nativeId: "fixture", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
      return state
    },
    async prompt(_id, text, _attachments, _settings, dispatch) {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      prompts.push(text)
      state = { ...state, status: "running", nativeRunId: randomUUID() }
      owner.observe({ type: "live-session", session: state })
    },
    async cancel() {
      cancels++
      // Interrupted, the harness never says the turn ended.
      if (cancel === "never") return new Promise<void>(() => {})
      state = { ...state, status: "ready", lastStop: "interrupted" }
      owner.observe({ type: "live-session", session: state })
    },
    async permission() {}, async setMode() {},
    async close() { closes++ },
  }
  owner = new LiveConversations({ root: join(root, name), appPath: root, driver: () => driver, history: async () => null, emit: () => {}, stopDeadlineMs: DEADLINE_MS, resumeVerdict: async () => ({ kind: "resumable", record: "same" }) })
  await owner.start("codex", root, { conversationId: id })
  for (let i = 0; owner.snapshot(id)?.session.connection !== "connected" && i < 100; i++) await delay(5)
  owner.submit(id, first, "build the importer")
  for (let i = 0; owner.snapshot(id)?.requests.find((request) => request.id === first)?.nativeRun === undefined && i < 200; i++) await delay(5)
  return { owner, id, first, prompts, get starts() { return starts }, get closes() { return closes }, get cancels() { return cancels } }
}

async function until(what: string, test: () => boolean, ms = 5_000): Promise<void> {
  const by = performance.now() + ms
  while (!test()) {
    if (performance.now() > by) throw new Error(`${what}: still waiting after ${ms} ms`)
    await delay(5)
  }
}

try {
  assert.equal(STOP_DEADLINE_MS, 10_000, "Stop waits ten seconds for a harness at most")
  {
    const w = await world("never", "never")
    try {
      const began = performance.now()
      const stopped = await w.owner.cancelCurrent(w.id, w.first)
      const took = performance.now() - began
      assert.equal(stopped, true, "the Stop answers")
      assert.ok(took >= DEADLINE_MS - 5 && took < DEADLINE_MS + 2_000, `it answered at its deadline (${Math.round(took)} ms)`)
      const snapshot = w.owner.snapshot(w.id)!
      const request = snapshot.requests.find((each) => each.id === w.first)
      assert.notEqual(request?.status, "dispatching", "the turn is over")
      assert.equal(request?.interruption?.reason, "stopped", "it reads as the person's Stop")
      assert.notEqual(snapshot.session.status, "running")
      await until("its process to be closed", () => w.closes === 1)
      // The queue goes on: the next message opens the session again and goes.
      const next = randomUUID()
      w.owner.submit(w.id, next, "now the tests")
      await until("the next message to reach the agent", () => w.prompts.length === 2)
      assert.equal(w.prompts[1], "now the tests")
      assert.equal(w.starts, 2, "on a process started again")
    } finally { await w.owner.stop() }
  }
  console.log("PASS: a Stop the harness never answers ends the turn at its deadline, closes the process, and the next message goes")

  {
    const w = await world("answers", "at once")
    try {
      const began = performance.now()
      assert.equal(await w.owner.cancelCurrent(w.id, w.first), true)
      assert.ok(performance.now() - began < DEADLINE_MS, "a Stop the harness answers doesn't wait for the deadline")
      await delay(DEADLINE_MS + 100)
      assert.equal(w.closes, 0, "and keeps the process")
      assert.equal(w.owner.snapshot(w.id)!.session.connection, "connected")
      const next = randomUUID()
      w.owner.submit(w.id, next, "now the tests")
      await until("the next message to reach the agent", () => w.prompts.length === 2)
      assert.equal(w.starts, 1, "on the same process")
    } finally { await w.owner.stop() }
  }
  console.log("PASS: a Stop the harness answers in time keeps its process")
} finally {
  rmSync(root, { recursive: true, force: true })
}
