import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LaunchAccessChange } from "@mako/host/contracts/access"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionMode, LiveSessionState } from "@mako/host/contracts/providers-acp"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * A level a harness reads only when it launches (Grok's `--permission-mode`, OpenCode's presets) applies to the session
 * it was chosen in (`LiveConversations.setMode`, `LaunchAccessChange`). Picked while the process is idle, it closes and
 * the next message launches it on the level; picked while a turn runs, the choice is answered once the turn ends and
 * the process has closed, and a message sent meanwhile waits and goes under the new level, never the old one. Before,
 * a warm process refused it with words promising the next conversation, and nothing was saved.
 *
 *   npx tsx scripts/test-launch-access.ts
 */
const MODES: LiveSessionMode[] = [
  { id: "plan", name: "Plan", access: "plan", enforcement: "provider" },
  { id: "access:ask", name: "Ask", access: "ask", enforcement: "launch" },
  { id: "access:full", name: "Full access", access: "full", enforcement: "launch" },
]
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const root = mkdtempSync(join(tmpdir(), "mako-launch-access-"))
writeFileSync(join(root, "native-history"), "fixture native session")
const id = randomUUID()
const asked: string[] = []
let emit: (event: LiveDriverEvent) => void = () => {}
let state: LiveSessionState
let launched = ""
let finishTurn: (() => void) | undefined
const driver: ProviderLiveDriver = {
  ...noCapabilities,
  resume: fixtureResume(),
  launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: { kind: "accepted-message-id", evidence: "Injected driver fixture" },
  approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
  planning: { via: "mode", mode: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
  turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
  provider: "launch-access-fixture",
  available: () => true,
  async start(cwd, options) {
    launched = options.modeId ?? "access:ask"
    asked.push(`launch ${launched}`)
    emit = options.emit ?? (() => {})
    state = {
      id: options.conversationId, nativeId: "fixture-native", nativePath: join(root, "native-history"), harness: "launch-access-fixture", cwd,
      status: "ready", connection: "connected", modes: MODES, currentMode: launched, launchMode: launched, configOptions: [],
    }
    return state
  },
  async prompt(_id, text, _attachments, _settings, dispatch) {
    asked.push(`prompt ${text} under ${launched}`)
    dispatch.report({ kind: "submitted", source: "transport-call" })
    state = { ...state, status: "running", nativeRunId: randomUUID() }
    emit({ type: "live-session", session: state })
    finishTurn = () => {
      finishTurn = undefined
      state = { ...state, status: "ready", lastStop: "completed" }
      emit({ type: "live-session", session: state })
    }
  },
  async permission() {},
  async cancel() {},
  close() { asked.push("close") },
  async setMode(_id, mode) {
    if (mode !== launched && mode.startsWith("access:")) throw new LaunchAccessChange(`The fixture reads ${mode} when its session starts`)
    state = { ...state, currentMode: mode }
    emit({ type: "live-session", session: state })
  },
}

async function settle(until: () => boolean, what: string): Promise<void> {
  for (const deadline = Date.now() + 5_000; !until(); await tick())
    if (Date.now() > deadline) throw new Error(`${what} never happened: ${asked.join(", ")}`)
}
const session = () => owner.snapshot(id)!.session

const owner = new LiveConversations({
  root: join(root, "journals"), appPath: root, driver: () => driver, history: async () => null, emit: () => {},
  checkpoint: async () => "fixture-checkpoint", resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
})
try {
  await owner.start("launch-access-fixture", root, { conversationId: id, modeId: "access:ask" })
  owner.submit(id, randomUUID(), "first")
  await settle(() => finishTurn !== undefined, "the first turn")
  finishTurn!()
  await settle(() => owner.snapshot(id)?.requests.at(-1)?.status === "completed", "the first turn's end")

  // Idle: the process closes and the level is recorded, so the choice is true when it's answered.
  asked.length = 0
  await owner.setMode(id, "access:full")
  assert.deepEqual([session().connection, session().currentMode], ["hibernated", "access:full"], "taken: the session sleeps in the new level")
  assert.deepEqual(asked, ["close"])
  owner.submit(id, randomUUID(), "after idle change")
  await settle(() => finishTurn !== undefined, "the turn on the new level")
  assert.deepEqual(asked, ["close", "launch access:full", "prompt after idle change under access:full"], "the next message launches on it")

  // Mid-turn: nothing is answered, and nothing goes, until the turn ends and the process has closed.
  asked.length = 0
  let answered = false
  const change = owner.setMode(id, "access:ask").then(() => { answered = true })
  owner.submit(id, randomUUID(), "behind the change")
  await tick()
  await tick()
  assert.equal(answered, false, "a running turn keeps the process: the choice waits")
  assert.equal(asked.length, 0, "and so does the message behind it")
  finishTurn!()
  await change
  await settle(() => asked.includes("prompt behind the change under access:ask"), "the message after the relaunch")
  assert.deepEqual(asked, ["close", "launch access:ask", "prompt behind the change under access:ask"], "it goes under the level chosen, never the one left")
  finishTurn!()
  await settle(() => session().status === "ready", "the last turn's end")

  // A native mode (Plan) still changes in place, with no relaunch.
  asked.length = 0
  await owner.setMode(id, "plan")
  assert.deepEqual([asked, session().connection, session().currentMode], [[], "connected", "plan"])
  console.log("PASS: a launch-only level applies to the session it was chosen in, at once when idle and after the turn when not")
} finally {
  await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
