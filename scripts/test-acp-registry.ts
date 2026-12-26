import assert from "node:assert/strict"
import { createAcpLiveDriver } from "@mako/host/harnesses/acp-live-driver"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type {
  HostEvent,
  LiveSessionState,
  LiveStartOptions,
  PromptAttachment,
} from "../src/lib/types.ts"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { PlanningCapability, ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { elicitationContent, elicitationForm, elicitationQuestion } from "@mako/host/harnesses/acp-elicitation"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noAcpCapabilities, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { createProviderHost } from "@mako/host/harnesses/host"
import { detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { personNow } from "../src/state/screen-origin"

const nativeStores = new NativeStores(false)

const context = detachedHarnessContext(nativeStores)
const host = createProviderHost(context)

// Native enum titles may be blank. Display the value without changing its wire identity.
for (const type of ["string", "array"] as const) {
  const options = [{ const: "first", title: "" }, { const: "second", title: "  " }, { const: "third", title: "Third choice" }]
  const question = elicitationQuestion("choice", type === "string"
    ? { type, oneOf: options }
    : { type, items: { anyOf: options } }, true)
  assert.ok(question)
  assert.deepEqual(question.options.map(option => option.label), ["first", "second", "Third choice"])
  assert.deepEqual(elicitationContent([question], {choice: ["second"]}), {choice: type === "string" ? "second" : ["second"]})
  const repeated = options.map(option => ({ ...option, title: " Select this choice ", description: "Native explanation" }))
  const distinguishable = elicitationQuestion("choice", type === "string"
    ? { type, oneOf: repeated }
    : { type, items: { anyOf: repeated } }, true)
  assert.ok(distinguishable)
  assert.deepEqual(distinguishable.options.map(option => option.label), ["Select this choice (first)", "Select this choice (second)", "Select this choice (third)"])
  assert.ok(distinguishable.options.every(option => option.description === "Native explanation"))
  assert.deepEqual(elicitationContent([distinguishable], {choice: ["second"]}), {choice: type === "string" ? "second" : ["second"]}, "display disambiguation must not change the native answer")
}

// agy 1.5.22's ask_question: a choice and its optional free-form answer (`q1_other`) are one question that takes Other.
{
  const form = elicitationForm({
    q1: { type: "string", title: "Which greeting style?", oneOf: [{ const: "1", title: "(Recommended) Friendly" }, { const: "2", title: "Formal" }] },
    q1_other: { type: "string", title: "Other", description: "Optional free-form answer to: Which greeting style?" },
  }, new Set())
  assert.ok(form)
  assert.deepEqual(form.questions.map((question) => [question.id, question.header, question.allowOther, question.options.length]), [["q1", "Which greeting style?", true, 2]])
  assert.deepEqual(elicitationContent(form.questions, { q1: ["2"] }, form.others), { q1: "2" }, "a choice goes back as the choice")
  assert.deepEqual(elicitationContent(form.questions, { q1: ["Casual, with an emoji"] }, form.others), { q1_other: "Casual, with an emoji" }, "words of the person's own go back in the free-form field")
  // Fields that merely end in _other stay their own questions: a required one, one with choices, one with no choice before it.
  const apart = elicitationForm({
    name_other: { type: "string", title: "Other name" },
    q2: { type: "string", oneOf: [{ const: "a", title: "A" }] },
    q2_other: { type: "string", enum: ["x", "y"] },
    q3: { type: "string", oneOf: [{ const: "a", title: "A" }] },
    q3_other: { type: "string", title: "Other" },
  }, new Set(["q3_other"]))
  assert.deepEqual(apart?.questions.map((question) => question.id), ["name_other", "q2", "q2_other", "q3", "q3_other"])
  assert.equal(elicitationForm({ q1: { type: "array", items: { type: "string", enum: [] } } }, new Set()), null, "a property no question can ask cancels the form")
}

// agy 1.5.22's ask_question with a pick of several: its `q1_other` makes it take Other too, and the person's own words go
// back there beside the choices picked. Ten or more questions come as keys sorted as text (q1, q10, q2) and are asked in
// their numbers' order.
{
  const other = (words: string) => ({ type: "string" as const, title: "Other", description: `Optional free-form answer to: ${words}` })
  const choice = (words: string) => ({ type: "string" as const, title: words, oneOf: [{ const: "1", title: "Yes" }, { const: "2", title: "No" }] })
  const checks = { type: "array" as const, title: "Which checks should run?", items: { anyOf: [{ const: "1", title: "Types" }, { const: "2", title: "Unit tests" }, { const: "3", title: "Fuzzing" }] } }
  const properties: Record<string, Parameters<typeof elicitationForm>[0][string]> = {}
  for (const n of [1, 10, 11, 2, 3, 4, 5, 6, 7, 8, 9]) {
    const words = `Question ${n}?`
    properties[`q${n}`] = n === 2 ? checks : choice(words)
    properties[`q${n}_other`] = other(n === 2 ? checks.title : words)
  }
  const form = elicitationForm(properties, new Set())
  assert.ok(form)
  assert.deepEqual(form.questions.map((question) => question.id), ["q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8", "q9", "q10", "q11"], "asked in their numbers' order")
  const picks = form.questions.find((question) => question.id === "q2")
  assert.deepEqual(picks && [picks.valueType, picks.allowOther, picks.options.length], ["string-array", true, 3], "a pick of several takes Other")
  assert.equal(form.others.get("q2"), "q2_other")
  assert.deepEqual(elicitationContent(form.questions, { q2: ["1", "3"] }, form.others), { q2: ["1", "3"] }, "choices alone go back as the choices")
  assert.deepEqual(elicitationContent(form.questions, { q2: ["1", "Only the integration suite"] }, form.others), { q2: ["1"], q2_other: "Only the integration suite" }, "the person's own words go beside the choices, in the free-form field")
  assert.deepEqual(elicitationContent(form.questions, { q2: ["Nothing yet"] }, form.others), { q2_other: "Nothing yet" }, "words alone go back in the free-form field alone")
  // Ids that don't all number their questions keep the order the form gave.
  const named = elicitationForm({ name: { type: "string", title: "Name" }, q2: choice("Two?"), q1: choice("One?") }, new Set())
  assert.deepEqual(named?.questions.map((question) => question.id), ["name", "q2", "q1"])
}

// An ACP provider contributes encoding through the same capability as a direct SDK driver.
const nativeEncoding = () => "a".repeat(64)
const nativePromptIdentity = { kind: "accepted-message-id", evidence: "Future ACP fixture with a proven message receipt" } as const
const planning: PlanningCapability = { via: "setting", option: "plan", proposal: "Fixture", feedback: { kind: "next-message", reason: "Fixture" } }
assert.equal(createAcpLiveDriver({
  ...noAcpCapabilities,
  nativePromptIdentity, planning,
  provider: "future", approvalEvidence: { kind: "submission-only", reason: "Fixture" },
  backgroundStop: { kind: "ends-with-turn", evidence: "Fixture" },
  approvalAnswerDigest: nativeEncoding, available: () => true, launch: async () => null,
}, host, context).approvalAnswerDigest, nativeEncoding)
assert.equal(createAcpLiveDriver({
  ...noAcpCapabilities,
  provider: "future", nativePromptIdentity, planning, approvalEvidence: { kind: "submission-only", reason: "Fixture" },
  backgroundStop: { kind: "ends-with-turn", evidence: "Fixture" },
  available: () => true, launch: async () => null,
}, host, context).nativePromptIdentity, nativePromptIdentity, "a future ACP source contributes identity without changing shared transport")

const root = mkdtempSync(join(tmpdir(), "mako-live-registry-"))
const sent: Array<{ id: string; text: string }> = []
const sessions = new Map<string, LiveSessionState>()
let receive: (event: HostEvent) => void = () => {}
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
  provider: "test",
  available: () => true,
  start: async (cwd, options) => {
    const state: LiveSessionState = {
      id: options.conversationId,
      harness: "test",
      cwd,
      status: "ready",
      connection: "connected",
      modes: [],
      currentMode: null,
      configOptions: [],
    }
    sessions.set(state.id, state)
    return state
  },
  prompt: async (id, text, _attachments, _settings, dispatch) => {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    sent.push({ id, text })
    const session = sessions.get(id)
    if (!session) throw new Error("Missing test session")
    owner.observe({
      type: "live-session",
      session: { ...session, status: "running" },
    })
  },
  cancel: async () => {},
  close: () => {},
  permission: async () => {},
  setMode: async () => {},
}
const owner = new LiveConversations({
  appPath: root,
  root,
  driver: () => driver,
  history: async () => null,
  emit: (event) => receive(event),
})
let loseStartReply = false
let refuseStart = false
const storage = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: {
    get length() { return storage.size },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  },
  window: {
    mako: {
      onEvent: (callback: (event: HostEvent) => void) => {
        receive = callback
        return () => {}
      },
      daemonStatus: async () => null,
      harnessProfiles: async () => [],
      harnessUpdates: async () => ({}),
      harnessTuning: async (id: string) => ({ id, label: id, available: true, transport: "acp", models: [], capabilities: [] }),
      boot: async () => {
        throw new Error("Fixture stops boot after subscribing")
      },
      liveStart: async (
        provider: string,
        cwd: string,
        options: LiveStartOptions
      ) => {
        if (refuseStart) throw new Error("Fixture refused the start")
        const session = await owner.start(provider, cwd, options)
        if (loseStartReply)
          throw new Error("Start reply lost after durable acceptance")
        return owner.snapshot(session.id)
      },
      livePrompt: async (
        id: string,
        requestId: string,
        text: string,
        attachments: PromptAttachment[]
      ) => owner.submit(id, requestId, text, attachments),
      liveContinue: async (id: string, bindingId: string, requestId: string, text: string, attachments: PromptAttachment[]) =>
        owner.continueBinding(id, bindingId, requestId, text, attachments),
      liveSnapshot: async (id: string) => owner.snapshot(id),
      liveClose: async (id: string) => owner.close(id),
      liveCancel: async (id: string) => owner.cancel(id),
    },
  },
})
const { actions } = await import("../src/state/session.ts")
const { acp, acpStore, activeLiveAcp } = await import("../src/state/acp.ts")
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
try {
  await actions.boot()
  assert.equal(
    await acp.startFresh(personNow(), "test", "/a", "first A", [], "first A"),
    true
  )
  await tick()
  const a = activeLiveAcp(acpStore.get())!
  assert.equal(
    await acp.startFresh(personNow(), "test", "/b", "first B", [], "first B"),
    true
  )
  await tick()
  const b = activeLiveAcp(acpStore.get())!
  assert.notEqual(a.key, b.key)
  assert.deepEqual(
    sent.map((request) => request.text),
    ["first A", "first B"]
  )
  const stableB = acpStore.get().conversations[b.key]
  owner.observe({
    type: "live-update",
    id: a.key,
    update: { kind: "text", text: "background A" },
  })
  owner.snapshot(a.key)
  assert.equal(acpStore.get().conversations[b.key], stableB)
  assert.equal(acpStore.get().conversations[a.key]?.blocks.at(-1)?.type, "text")
  owner.observe({
    type: "live-permission",
    request: {
      id: "permission-a",
      sessionId: a.key,
      title: "Read a file",
      options: [{ optionId: "allow", name: "Allow" }],
    },
  })
  const permitted = acpStore.get().conversations[a.key]
  assert.ok(permitted?.kind === "live")
  assert.equal(permitted.permission?.origin?.nativeRequestId, "permission-a")
  assert.equal(await acp.send(personNow(), "queued B"), true)
  assert.equal(activeLiveAcp(acpStore.get())?.queued[0]?.text, "queued B")
  assert.equal(sent.length, 2)
  owner.observe({ type: "live-session", session: sessions.get(b.key)! })
  await tick()
  assert.equal(sent.at(-1)?.text, "queued B")
  assert.equal(activeLiveAcp(acpStore.get())?.queued.length, 0)
  acpStore.set({
    conversations: {
      ...acpStore.get().conversations,
      [b.key]: {
        ...activeLiveAcp(acpStore.get())!,
        sending: true,
        canceling: true,
        stop: { phase: "requested", background: false, expected: "previous-request" },
      },
    },
  })
  owner.observe({ type: "live-session", session: sessions.get(b.key)! })
  assert.equal(activeLiveAcp(acpStore.get())?.sending, false)
  assert.equal(activeLiveAcp(acpStore.get())?.canceling, false)
  const { identifyMessage } = await import("../src/state/message-outbox.ts")
  const { preserveSendingDraft, sendRecoveryStore, settleSendingDraft } = await import("../src/state/send-recovery.ts")
  const { draftText, projectDraftKey } = await import("../src/state/drafts.ts")
  const key = projectDraftKey("/refused")
  const request = preserveSendingDraft({ key, text: "Draft with a chip", attachments: [{
    id: "attachment", index: 1, kind: "text", mimeType: "text/plain", name: "note",
    feedback: { kind: "diff", id: "note", owner: { folder: "/refused" } },
    detail: { kind: "comment", path: "a.ts", side: "new", startLine: 1, endLine: 1, source: "diff", code: "a", comment: "Review" },
  }] })
  assert.ok(request)
  const files: PromptAttachment[] = []
  identifyMessage(files, request)
  refuseStart = true
  assert.equal(await acp.startFresh(personNow(), "test", "/refused", "Expanded prompt", files), false)
  assert.equal(draftText(key), "", "the expanded prompt must not compete with the composer's original draft")
  assert.equal(sendRecoveryStore.get().pending.get(request)?.attachments[0]?.feedback?.id, "note")
  settleSendingDraft(request)
  refuseStart = false
  loseStartReply = true
  assert.equal(
    await acp.startFresh(personNow(), "test", "/c", "accepted C", [], "accepted C"),
    true
  )
  await tick()
  assert.equal(
    sent.filter((request) => request.text === "accepted C").length,
    1
  )
  assert.equal(activeLiveAcp(acpStore.get())?.requests?.[0]?.text, "accepted C")
  console.log(
    "Live bridge delivery, concurrent isolation, host queueing, permissions, lifecycle, and lost-start-reply recovery passed"
  )
} finally {
  await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
