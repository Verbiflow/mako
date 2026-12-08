import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { Actor } from "@mako/host/contracts/thread-identity"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { doneEndsAtWork, turnCarrier } from "@mako/host/threads/mark-methods"
import { ThreadStore } from "@mako/host/threads/store"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { registeredHarnessIds } from "./registered-harnesses.ts"

/**
 * Work that starts in a Done Thread ends its Done, through a conversation's real turns as the host wires it
 * (`core.ts`'s `turnStarted` and `steered`): a Thread its pull request's merge marked Done stays Done through Mako's
 * note of that merge, and the person's next message, or their steer into that note's turn, takes it out of Done; the same merge read again marks nothing, a new one does.
 * The person's report, 2026-12-08: "ThreeJS to Isaac Migration" was resumed with a message and stayed under "1 done"
 * with its spinner going.
 */

const harness = registeredHarnessIds()[0]!
const root = mkdtempSync(join(tmpdir(), "mako-done-ends-at-work-"))
const folder = join(root, "work")
mkdirSync(folder)
const migration: Actor = { kind: "service", name: "migration" }
const pullWatch: Actor = { kind: "service", name: "pull-watch" }

async function until(test: () => boolean, reason: string) {
  const deadline = Date.now() + 5_000
  while (!test()) {
    assert.ok(Date.now() < deadline, reason)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** Whether the next turn runs until `finish`, so a steer can reach it. */
let holding = false
let finish = () => {}
const sessions = new Map<string, LiveSessionState>()
const emits = new Map<string, NonNullable<Parameters<ProviderLiveDriver["start"]>[1]["emit"]>>()
const driver: ProviderLiveDriver = {
  ...noCapabilities,
  resume: fixtureResume(),
  launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
  planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
  turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
  provider: harness,
  available: () => true,
  async start(cwd, options) {
    const session: LiveSessionState = { id: options.conversationId, nativeId: `fresh-${options.conversationId}`, nativePath: join(root, options.conversationId), harness, cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
    sessions.set(session.id, session)
    if (options.emit) emits.set(session.id, options.emit)
    return session
  },
  steering: { kind: "supported", hears: "at its next step", lands: "interrupt", landing: "native", via: "Injected driver fixture", steer: async () => ({ kind: "accepted" }) },
  async prompt(binding, _text, _attachments, _settings, dispatch) {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    const session = sessions.get(binding)!
    // A turn that runs, then ends: each its own batch, as a harness says them; a held one ends when the test says.
    emits.get(binding)?.({ type: "live-session", session: { ...session, status: "running", nativeRunId: randomUUID() } })
    if (holding) return void (finish = () => emits.get(binding)?.({ type: "live-session", session }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    emits.get(binding)?.({ type: "live-session", session })
  },
  async cancel() {}, async permission() {}, async setMode() {}, async close() {},
}

const store = new ThreadStore(join(root, "threads.sqlite"))
const told: HostEvent[] = []
const emit = (event: HostEvent) => void told.push(event)
const live: LiveConversations = new LiveConversations({
  root: join(root, "journals"), appPath: root, driver: () => driver, emit: () => {}, history: async () => null,
  // As the host does (`core.ts`): the Thread hears its turn begin, with the message that carries it, and each steer.
  turnStarted: (id) => doneEndsAtWork({ store, emit }, store.journalPlacement(id)?.thread, turnCarrier(live.held(id)?.requests)),
  steered: (id, steer) => doneEndsAtWork({ store, emit }, store.journalPlacement(id)?.thread, steer),
})
const id = randomUUID()
const { thread } = store.registerJournal({ conversationId: id, createdAt: Date.now(), harness, bindings: [{ provider: harness, nativeId: `fresh-${id}`, path: join(root, id) }] }, migration)

async function turn(text: string, actor?: Actor) {
  const request = randomUUID()
  live.submit(id, request, text, [], undefined, undefined, undefined, actor)
  await until(() => live.snapshot(id)?.requests.find((each) => each.id === request)?.status === "completed", `"${text}" never ran (${live.snapshot(id)?.session.error ?? "no error"})`)
}

try {
  await live.start(harness, folder, { conversationId: id })
  await live.opened(id)
  const merge = "https://github.com/acme/simulator/pull/192"
  assert.equal(store.markPullMerged(thread, merge)?.status, "done", "its pull request merged: Done")

  await turn("Mako: PR acme/simulator#192 merged", pullWatch)
  assert.equal(store.markEntry(thread)?.status, "done", "Mako's note of the merge is news, not new work: still Done")
  assert.equal(told.length, 0)

  await turn("Pick the Isaac migration back up")
  assert.equal(store.markEntry(thread)?.status, null, "the person's message ends the merge's Done")
  assert.deepEqual(told.flatMap((event) => (event.type === "thread-marks" ? event.marks.map((mark) => mark.status) : [])), [null], "and every window hears it")

  assert.equal(store.markPullMerged(thread, merge), undefined, "the same merge read again doesn't mark it Done again")
  await turn("And the next step")
  assert.equal(told.length, 1, "a turn in a Thread that isn't Done changes nothing")
  assert.equal(store.markPullMerged(thread, "https://github.com/acme/simulator/pull/193")?.status, "done", "a new pull request's merge marks it Done again")

  store.markThread({ operationId: randomUUID(), thread, change: { status: "done" }, actor: store.person() })
  await turn("One more thing")
  assert.equal(store.markEntry(thread)?.status, null, "a Done the person set ends at their next message")

  // The person steers into the turn Mako's note of a merge began: their words are their work, and end the Done.
  assert.equal(store.markPullMerged(thread, "https://github.com/acme/simulator/pull/194")?.status, "done")
  holding = true
  const note = randomUUID()
  live.submit(id, note, "Mako: PR acme/simulator#194 merged", [], undefined, undefined, undefined, pullWatch)
  await until(() => live.snapshot(id)?.session.status === "running" && live.snapshot(id)?.requests.find((each) => each.id === note)?.nativeRun !== undefined, "the note's turn never ran")
  assert.equal(store.markEntry(thread)?.status, "done", "the note's turn leaves it Done")
  const receipt = await live.act(id, { kind: "steer", id: randomUUID(), requestId: note, text: "Also port the sensors", attachments: [] })
  assert.equal(receipt.state.kind, "accepted", JSON.stringify(receipt.state))
  assert.equal(store.markEntry(thread)?.status, null, "the person's steer ends it")
  holding = false
  finish()
  console.log("PASS: work that starts in a Done Thread ends its Done, a steer of the person's included; Mako's note of its merge doesn't, nor does the merge read again")
} finally {
  await live.stop()
  store.close()
  rmSync(root, { recursive: true, force: true })
}
