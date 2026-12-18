import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { ApprovalDispatch, ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * An answer's way to the harness has an end (`LiveApprovals.respond`): a harness that never takes it leaves the answer
 * uncertain after `approvalDeliveryMs`, not "sending" until its process dies; one whose request ended before anything
 * was sent says not sent (`not-submitted`), not "did not confirm"; and an answer left uncertain no longer keeps the
 * process from its idle release once the turn is over (`idleHeld`), which held it warm for as long as it stayed open.
 *
 *   npx tsx scripts/test-approval-delivery.ts
 */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const root = mkdtempSync(join(tmpdir(), "mako-approval-delivery-"))
writeFileSync(join(root, "native-history"), "fixture native session")
const id = randomUUID()
let emit: (event: LiveDriverEvent) => void = () => {}
let state: LiveSessionState
let permission: (dispatch: ApprovalDispatch) => Promise<void> = async () => {}
const driver: ProviderLiveDriver = {
  ...noCapabilities,
  resume: fixtureResume(),
  launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: { kind: "accepted-message-id", evidence: "Injected driver fixture" },
  approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
  planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
  turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
  provider: "approval-delivery-fixture",
  available: () => true,
  async start(cwd, options) {
    emit = options.emit ?? (() => {})
    state = {
      id: options.conversationId, nativeId: "fixture-native", nativePath: join(root, "native-history"), harness: "approval-delivery-fixture", cwd,
      status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [],
    }
    return state
  },
  async prompt(_id, _text, _attachments, _settings, dispatch) {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    state = { ...state, status: "running", nativeRunId: randomUUID() }
    emit({ type: "live-session", session: state })
  },
  async permission(_binding, _request, _response, dispatch) { await permission(dispatch) },
  async cancel() {},
  close() {},
  async setMode() {},
}

async function settle(until: () => boolean, what: string): Promise<void> {
  for (const deadline = Date.now() + 5_000; !until(); await tick())
    if (Date.now() > deadline) throw new Error(`${what} never happened`)
}
const snapshot = () => owner.snapshot(id)!
const receipt = (card: string) => snapshot().control?.approvalResponses?.find((answer) => answer.id === card)
/** A card the running turn raises. */
function ask(nativeId: string): string {
  emit({ type: "live-permission", request: { id: nativeId, observationId: nativeId, sessionId: id, title: "Run it?", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } })
  const card = snapshot().permissions.at(-1)?.id
  assert.ok(card)
  return card
}
function endTurn(): void {
  state = { ...state, status: "ready", lastStop: "completed" }
  emit({ type: "live-session", session: state })
}

const owner = new LiveConversations({
  root: join(root, "journals"), appPath: root, driver: () => driver, history: async () => null, emit: () => {},
  checkpoint: async () => "fixture-checkpoint", resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  approvalDeliveryMs: 50,
})
try {
  await owner.start("approval-delivery-fixture", root, { conversationId: id })
  owner.submit(id, randomUUID(), "go")
  await settle(() => snapshot().session.status === "running", "the turn")

  // A harness that never takes the answer: uncertain after the bound, and the card says so rather than "sending".
  permission = () => new Promise(() => {})
  const hung = ask("native-hung")
  const started = Date.now()
  await assert.rejects(owner.permission(id, hung, { kind: "choice", optionId: "allow" }), /didn't take this approval answer in time/)
  assert.ok(Date.now() - started < 2_000, "the bound, not the process's life")
  assert.equal(receipt(hung)?.state.kind, "uncertain")

  // A request that ended before the driver sent anything: not sent, said as such, and no error for the person.
  permission = async (dispatch) => {
    emit({ type: "live-permission-ended", id, requestId: "native-ended", observationId: "native-ended", source: "request-aborted" })
    dispatch.assertCurrent()
    dispatch.report({ kind: "submitted", source: "callback" })
  }
  const ended = ask("native-ended")
  await owner.permission(id, ended, { kind: "choice", optionId: "allow" })
  assert.deepEqual(receipt(ended)?.state, { kind: "not-submitted", pending: false, reason: "request-ended" })

  // The turn ends with an answer still uncertain: the process is still released when idle.
  owner.observe({ type: "live-permission-ended", id, requestId: "native-hung", observationId: "native-hung", source: "request-aborted" })
  endTurn()
  await settle(() => snapshot().session.status === "ready" && !snapshot().permissions.length, "the turn's end")
  assert.equal(receipt(hung)?.state.kind, "uncertain")
  assert.equal(owner.hibernateIfIdle(id), true, "an uncertain answer from an ended turn doesn't hold the process")
  await settle(() => snapshot().session.connection === "hibernated", "hibernation")
  console.log("PASS: an answer's delivery is bounded, an ended request is not-submitted, and an uncertain answer doesn't hold its process")
} finally {
  await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
