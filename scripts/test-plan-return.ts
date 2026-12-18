import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { carriedPlanReturn } from "@mako/host/contracts/access"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionMode, LiveSessionState } from "@mako/host/contracts/providers-acp"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * The mode Plan replaced is the host's to keep (`LiveSessionState.planReturn`, `carriedPlanReturn`): a driver that
 * forgets it when its process ends, as Claude's did, still hears it at the next launch as `launchModeId`, so approving
 * the plan after a hibernation returns to Full access, not Ask.
 *
 *   npx tsx scripts/test-plan-return.ts
 */
const MODES: LiveSessionMode[] = [
  { id: "default", name: "Default", access: "ask" },
  { id: "plan", name: "Plan", access: "plan" },
  { id: "bypassPermissions", name: "Bypass", access: "full" },
]

// The rule alone: kept while planning, taken from the mode left, dropped once out of Plan, kept by a report that names
// no mode yet, and a driver's own word wins.
const at = (currentMode: string | null, planReturn?: string) => ({ modes: MODES, currentMode, ...(planReturn && { planReturn }) })
assert.equal(carriedPlanReturn(at("bypassPermissions"), at("plan")), "bypassPermissions")
assert.equal(carriedPlanReturn(at("plan", "bypassPermissions"), at("plan")), "bypassPermissions")
assert.equal(carriedPlanReturn(at("plan", "bypassPermissions"), at("default")), undefined)
assert.equal(carriedPlanReturn(at("plan", "bypassPermissions"), { modes: [], currentMode: null }), "bypassPermissions")
assert.equal(carriedPlanReturn(at("plan", "bypassPermissions"), at("plan", "default")), "default")
assert.equal(carriedPlanReturn({ modes: [], currentMode: null, planReturn: "default" }, at("plan")), "default", "a start in Plan names the level beside it")

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const root = mkdtempSync(join(tmpdir(), "mako-plan-return-"))
writeFileSync(join(root, "native-history"), "fixture native session")
const id = randomUUID()
const starts: { modeId?: string; launchModeId?: string; resume?: string }[] = []
let emit: (event: LiveDriverEvent) => void = () => {}
let state: LiveSessionState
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
  provider: "plan-return-fixture",
  available: () => true,
  async start(cwd, options) {
    starts.push({ modeId: options.modeId, launchModeId: options.launchModeId, resume: options.resume })
    emit = options.emit ?? (() => {})
    // Like Claude's driver, it reports no `planReturn`: it knows only what its own process saw.
    state = {
      id: options.conversationId, nativeId: "fixture-native", nativePath: join(root, "native-history"), harness: "plan-return-fixture", cwd,
      status: "ready", connection: "connected", modes: MODES, currentMode: options.modeId ?? "default", configOptions: [],
    }
    return state
  },
  async prompt(_id, _text, _attachments, _settings, dispatch) {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    state = { ...state, status: "running", nativeRunId: randomUUID() }
    emit({ type: "live-session", session: state })
    state = { ...state, status: "ready", lastStop: "completed" }
    emit({ type: "live-session", session: state })
  },
  async permission() {},
  async cancel() {},
  close() {},
  async setMode(_id, mode) {
    state = { ...state, currentMode: mode }
    emit({ type: "live-session", session: state })
  },
}

async function settle(until: () => boolean, what: string): Promise<void> {
  for (const deadline = Date.now() + 5_000; !until(); await tick())
    if (Date.now() > deadline) throw new Error(`${what} never happened`)
}

const owner = new LiveConversations({
  root: join(root, "journals"), appPath: root, driver: () => driver, history: async () => null, emit: () => {},
  checkpoint: async () => "fixture-checkpoint", resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
})
try {
  await owner.start("plan-return-fixture", root, { conversationId: id, modeId: "bypassPermissions" })
  await tick()
  // A turn, so the session has a record to open again from.
  owner.submit(id, randomUUID(), "first")
  await settle(() => owner.snapshot(id)?.requests.at(-1)?.status === "completed", "the first turn")

  await owner.setMode(id, "plan")
  await tick()
  assert.equal(owner.snapshot(id)?.session.planReturn, "bypassPermissions", "entering Plan keeps the mode it replaced")

  assert.equal(owner.hibernateIfIdle(id), true)
  await settle(() => owner.snapshot(id)?.session.connection === "hibernated", "hibernation")
  assert.equal(owner.snapshot(id)?.session.planReturn, "bypassPermissions", "kept while the session sleeps")

  owner.submit(id, randomUUID(), "after the sleep")
  await settle(() => starts.length === 2, "the wake")
  assert.deepEqual(starts[1], { modeId: "plan", launchModeId: "bypassPermissions", resume: "fixture-native" },
    "the wake tells the driver the mode Plan returns to")
  await settle(() => owner.snapshot(id)?.requests.at(-1)?.status === "completed", "the turn after the wake")
  assert.equal(owner.snapshot(id)?.session.planReturn, "bypassPermissions", "the woken driver's report keeps it")

  await owner.setMode(id, "bypassPermissions")
  await tick()
  assert.equal(owner.snapshot(id)?.session.planReturn, undefined, "out of Plan, nothing to return to")

  // A start in Plan with the level beside it keeps that level from the first report.
  const fresh = randomUUID()
  await owner.start("plan-return-fixture", root, { conversationId: fresh, modeId: "plan", launchModeId: "default" })
  await settle(() => owner.snapshot(fresh)?.session.status === "ready", "the start in Plan")
  assert.equal(owner.snapshot(fresh)?.session.planReturn, "default")
  console.log("PASS: the mode Plan replaced survives a hibernation and reaches the next launch")
} finally {
  await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
