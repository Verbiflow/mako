import { openConfined } from "@mako/host/workspaces/confined-read"
import { promptFingerprint } from "@mako/host/conversations/live-assets"
import { withHostClient } from "@mako/host/base/host-client"
import { writeMessage } from "@mako/sessions/context-wire"
import { registeredHarnessIds } from "./registered-harnesses.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { threadHistoryTools } from "@mako/host/conversations/thread-history"
import { ThreadStore } from "@mako/host/threads/store"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal, LiveRequestSchema, promptFile } from "@mako/host/conversations/live-journal"
import {
  advancePromptDelivery,
  type PromptDeliveryEvidence,
} from "@mako/host/contracts/prompt-delivery"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import {
  preparePrompt,
  type PromptDispatch,
} from "@mako/host/harnesses/prompt-dispatch"
import type { LiveDriverEvent, LiveBatch } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A stopped owner has joined its checkpoint worker before its root is reopened or removed. */
async function stopped(owner: LiveConversations): Promise<void> {
  const primer = owner["records"]["primer"]
  const thread = primer["generation"]?.thread
  await owner.stop()
  if (thread) assert.equal(thread.threadId, -1, "the checkpoint worker exited before stop completed")
  assert.equal(primer["generation"], undefined)
  assert.equal(primer["leases"].size, 0)
  assert.equal(primer["waiting"].size, 0)
  assert.equal(primer["retiring"].size, 0)
}

// Shared-policy conformance labels; real native adapter evidence is tested separately.
for (const provider of [...registeredHarnessIds(), "seventh-fixture"]) {
  const root = mkdtempSync(join(tmpdir(), "mako-delivery-"))
  const threads = new ThreadStore(join(root, "threads.sqlite"))
  const id = randomUUID()
  let system: "macOS" | "Windows" = "macOS"
  let emit: (event: LiveDriverEvent) => void = () => {}
  let state: LiveSessionState
  const calls: PromptDispatch[] = []
  let fail = false
  let failStart = false
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    resume: fixtureResume(),
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: { kind: "accepted-message-id", evidence: "Injected shared-policy fixture; not native adapter acceptance" },
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider,
    available: () => true,
    async start(cwd, options) {
      if (failStart) throw new Error("Fixture refuses the requested mode before dispatch")
      emit = options.emit ?? (() => {})
      state = {
        id: options.conversationId,
        nativeId: "fixture-native",
        nativePath: join(root, "native-history"),
        harness: provider,
        cwd,
        status: "ready",
        connection: "connected",
        modes: [],
        currentMode: null,
        configOptions: [],
      }
      return state
    },
    async prompt(_id, _text, _attachments, _settings, dispatch) {
      calls.push(dispatch)
      // Inspect the real journal independently before the synthetic native action.
      const journal = new LiveJournal(root, id)
      const saved = journal
        .read()
        ?.requests.find((item) => item.id === dispatch.operationId)
      journal.close()
      assert.equal(saved?.nativeDelivery?.attemptId, dispatch.attemptId)
      assert.equal(saved?.nativeDelivery?.evidence.kind, "prepared")
      assert.equal(saved?.nativeDelivery?.origin, undefined)
      system = "Windows"
      dispatch.report({ kind: "submitted", source: "transport-call" })
      system = "macOS"
      const handed = new LiveJournal(root, id)
      const submitted = handed.read()?.requests.find((item) => item.id === dispatch.operationId)?.nativeDelivery
      handed.close()
      assert.equal(submitted?.ownerGeneration, 1)
      assert.deepEqual(submitted?.origin, { session: threads.journalPlacement(id)?.session, system: "Windows", kind: "device" })
      emit({
        type: "live-session",
        session: {
          ...state,
          status: "running",
          nativeRunId: "local-correlation",
        },
      })
      if (fail) throw new Error("Reply lost after native write")
    },
    async permission() {},
    async cancel() {},
    close() {},
    async setMode() {},
  }
  const batches: LiveBatch[] = []
  const deps = {
    threads,
    dispatchHost: () => ({ kind: "device" as const, system }),
    root,
    appPath: root,
    driver: () => driver,
    history: async () => null,
    emit(event: { type: string; batch?: LiveBatch }) {
      if (event.type === "live-batch" && event.batch) batches.push(event.batch)
    },
  }
  const owner = new LiveConversations(deps)
  const history = threadHistoryTools({
    conversations: () => owner.summaries(),
    snapshot: (conversation) => owner.historySnapshot(conversation),
    store: () => threads,
    catalog: { list: () => [], ref: () => undefined, open: async () => null, entry: async () => null },
  })
  try {
    await owner.start(provider, root, { conversationId: id })
    await tick()
    const first = randomUUID()
    owner.submit(id, first, "first")
    assert.equal(calls.length, 1)
    assert.equal(calls[0].operationId, first)
    assert.equal(
      owner.snapshot(id)?.requests[0].nativeDelivery?.evidence.kind,
      "submitted",
      "running/local run ID is not receipt"
    )
    owner.submit(id, first, "first")
    assert.equal(calls.length, 1, "same accepted operation is not resent")
    calls[0].report({
      kind: "accepted",
      source: "native-response",
      referenceId: "native-first",
    })
    calls[0].report({ kind: "uncertain", reason: "late transport error" })
    assert.equal(owner.snapshot(id)?.requests[0].nativeDelivery?.origin?.system, "Windows", "acceptance preserves the host at handoff")
    assert.match(await history.answer(id, { action: "read", turns: "1" }), /dispatch on Windows device \(generation 1, accepted\)/)
    const firstReference = owner.snapshot(id)?.requests[0].nativePrompt
    assert.equal(firstReference?.messageId, "native-first")
    assert.equal(firstReference?.attemptId, calls[0].attemptId)
    assert.equal(firstReference?.provider, provider)
    assert.equal(firstReference?.path, join(root, "native-history"))
    const receiptJournal = new LiveJournal(root, id)
    assert.deepEqual(receiptJournal.read()?.requests[0].nativePrompt, firstReference,
      "native correspondence is durable before completion/history takeover")
    receiptJournal.close()
    assert.equal(
      owner.snapshot(id)?.requests[0].nativeDelivery?.evidence.kind,
      "accepted"
    )
    assert.equal(
      owner.snapshot(id)?.requests[0].status,
      "dispatching",
      "receipt is not completion"
    )
    emit({ type: "live-session", session: { ...state!, status: "ready" } })
    const second = randomUUID()
    owner.submit(id, second, "second")
    assert.equal(calls.length, 2)
    assert.notEqual(calls[0].attemptId, calls[1].attemptId)
    calls[0].report({
      kind: "accepted",
      source: "native-response",
      referenceId: "late-old-reply",
    })
    assert.deepEqual(owner.snapshot(id)?.requests[0].nativePrompt, firstReference,
      "late accepted replies cannot replace the original receipt")
    assert.equal(owner.snapshot(id)?.requests[1].nativePrompt, undefined,
      "an older reply cannot link a new native turn")
    assert.equal(
      owner.snapshot(id)?.requests[1].nativeDelivery?.evidence.kind,
      "submitted",
      "old reply cannot acknowledge new run"
    )
    calls[1].report({ kind: "uncertain", reason: "lost reply" })
    calls[1].report({
      kind: "accepted",
      source: "native-echo",
      referenceId: "native-second",
    })
    emit({
      type: "live-session",
      session: {
        ...state!,
        status: "failed",
        error: "native execution failed",
      },
    })
    assert.equal(owner.snapshot(id)?.requests[1].status, "failed")
    assert.equal(
      owner.snapshot(id)?.requests[1].nativeDelivery?.evidence.kind,
      "accepted",
      "execution failure does not undo delivery"
    )
    fail = true
    const third = randomUUID()
    owner.submit(id, third, "third")
    await tick()
    assert.equal(
      owner.snapshot(id)?.requests[2].nativeDelivery?.evidence.kind,
      "uncertain"
    )
    owner.submit(id, third, "third")
    assert.equal(calls.length, 3)
    const journal = new LiveJournal(root, id)
    assert.equal(
      journal.read()?.requests[2].nativeDelivery?.evidence.kind,
      "uncertain"
    )
    journal.close()
    await owner.close(id)
    calls[2].report({
      kind: "accepted",
      source: "native-response",
      referenceId: "after-close",
    })
    assert.equal(
      owner.snapshot(id)?.requests[2].nativeDelivery?.evidence.kind,
      "uncertain",
      "retired controller callback ignored"
    )
    failStart = true
    const refusedId = randomUUID()
    const initialRequest = { id: randomUUID(), text: "never dispatched", attachments: [], nativeDelivery: owner.snapshot(id)?.requests[0]?.nativeDelivery }
    await owner.start(provider, root, { conversationId: refusedId, initialRequest })
    for (let i = 0; i < 100 && owner.snapshot(refusedId)?.session.status !== "failed"; i++) await tick()
    assert.equal(owner.snapshot(refusedId)?.requests[0]?.nativeDelivery?.evidence.kind, "not-accepted",
      "verified startup refusal records not sent for every harness")
    assert.equal(owner.snapshot(refusedId)?.requests[0]?.nativeDelivery?.origin, undefined)
    assert.equal(calls.length, 3, "startup refusal cannot reach native prompt dispatch")
    const marks = { pause: "stop" as const, nativeDelivery: initialRequest.nativeDelivery }
    const held = owner.submit(refusedId, randomUUID(), "held", [], undefined, undefined, undefined, undefined, marks)
    assert.equal(held.nativeDelivery, undefined, "marks cannot supply dispatch evidence")
    await owner.close(refusedId)
    // Renderers draw no stand-in for a dispatched prompt; the batch that
    // dispatches it must carry its user turn.
    const dispatched = new Set<string>()
    for (const batch of batches) {
      for (const request of batch.requests ?? batch.requestChanges ?? []) {
        if (request.status !== "dispatching" || dispatched.has(request.id)) continue
        dispatched.add(request.id)
        assert.ok(
          batch.updates.some((update) => update.kind === "user" && update.requestId === request.id && !update.steeringFor),
          `${provider}: dispatching ${request.text} ships with its user turn`
        )
      }
    }
    assert.equal(dispatched.size, 3, `${provider}: every dispatched prompt was checked`)
    if (provider === "seventh-fixture") {
      await stopped(owner)
      const legacyJournal = new LiveJournal(root, id)
      const saved = legacyJournal.read()
      assert.ok(saved)
      const legacySchema = LiveRequestSchema.omit({ nativeDelivery: true, nativePrompt: true })
      legacyJournal.commit({
        ...saved,
        requests: saved.requests.map((request) => legacySchema.parse(request)),
      })
      legacyJournal.close()
      const reopened = new LiveConversations(deps)
      try {
        assert.equal(reopened.snapshot(id)?.requests.length, 3)
        assert.ok(
          reopened
            .snapshot(id)
            ?.requests.every((request) => request.nativeDelivery === undefined)
        )
        reopened.submit(id, third, "third")
        await tick()
        assert.equal(calls.length, 3, "legacy same-ID submission cannot resend")
      } finally {
        await reopened.stop()
      }
    }
  } finally {
    await stopped(owner)
    threads.close()
    rmSync(root, { recursive: true, force: true })
  }
}

// A driver that keeps its turn running after a throw still owns that turn,
// and one that refuses because the provider was running a turn it had lost
// shows that turn: neither message fails, and neither is shown twice.
{
  // Confined reads resolve the file first. Use the same root even when the system temp folder is a symlink.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "mako-delivery-running-")))
  const root = join(home, "conversations")
  const id = randomUUID()
  let emit: (event: LiveDriverEvent) => void = () => {}
  let state: LiveSessionState
  const calls: PromptDispatch[] = []
  const received: string[] = []
  let image = Promise.withResolvers<void>()
  let behaviour: "throw-running" | "refuse-running" | "accept" = "throw-running"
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
    provider: "cursor",
    available: () => true,
    async start(cwd, options) {
      emit = options.emit ?? (() => {})
      state = {
        id: options.conversationId,
        nativeId: "fixture-native",
        harness: "cursor",
        cwd,
        status: "ready",
        connection: "connected",
        modes: [],
        currentMode: null,
        configOptions: [],
      }
      return state
    },
    async prompt(_id, _text, attachments, _settings, dispatch) {
      calls.push(dispatch)
      if (attachments.length) {
        received.push(attachments[0]?.data ?? "")
        image.resolve()
      }
      const running = () => emit({ type: "live-session", session: { ...state, status: "running" } })
      if (behaviour === "refuse-running") {
        preparePrompt(dispatch, () => {
          running()
          throw new Error("The provider was still running an earlier turn")
        })
      }
      dispatch.report({ kind: "submitted", source: "transport-call" })
      running()
      if (behaviour === "throw-running") throw new Error("The reply was lost; the turn runs on")
    },
    async permission() {},
    async cancel() {},
    close() {},
    async setMode() {},
  }
  const batches: LiveBatch[] = []
  const threads = new ThreadStore(join(root, "threads.sqlite"))
  const owner = new LiveConversations({
    threads,
    dispatchHost: () => ({ kind: "slot", system: "Linux" }),
    root,
    appPath: root,
    driver: () => driver,
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
    history: async () => null,
    emit(event: { type: string; batch?: LiveBatch }) {
      if (event.type === "live-batch" && event.batch) batches.push(event.batch)
    },
  })
  const request = (requestId: string) => owner.snapshot(id)?.requests.find((item) => item.id === requestId)
  const bubbles = (requestId: string) => batches.flatMap((batch) => batch.updates)
    .filter((update) => update.kind === "user" && update.requestId === requestId && !update.steeringFor).length
  try {
    await owner.start("cursor", root, { conversationId: id })
    await tick()

    const lost = randomUUID()
    owner.submit(id, lost, "lost reply")
    await tick()
    assert.equal(request(lost)?.status, "dispatching", "a throw while the turn runs is not a failed message")
    assert.equal(request(lost)?.nativeDelivery?.evidence.kind, "uncertain")
    assert.equal(owner.snapshot(id)?.session.status, "running", "the session keeps showing the turn")
    emit({ type: "live-session", session: { ...state!, status: "ready" } })
    await tick()
    assert.equal(request(lost)?.status, "completed", "the message settles when its turn ends")
    assert.equal(calls.length, 1, "an unknown outcome is never sent again")

    behaviour = "refuse-running"
    const waiting = randomUUID()
    owner.submit(id, waiting, "what happened?")
    await tick()
    assert.equal(request(waiting)?.status, "queued", "a refusal behind a running turn waits for it")
    assert.equal(request(waiting)?.nativeDelivery?.evidence.kind, "not-accepted")
    assert.equal(request(waiting)?.nativeDelivery?.origin, undefined)
    assert.equal(owner.snapshot(id)?.session.status, "running")
    assert.equal(bubbles(waiting), 1)

    behaviour = "accept"
    emit({ type: "live-session", session: { ...state!, status: "ready" } })
    await tick()
    assert.equal(calls.length, 3, "the waiting message is sent once the turn ends")
    assert.notEqual(calls[2].attemptId, calls[1].attemptId)
    assert.equal(request(waiting)?.nativeDelivery?.origin?.kind, "slot", "only the successful retry crossed the send gate")
    assert.equal(request(waiting)?.status, "dispatching")
    assert.equal(bubbles(waiting), 1, "the waiting message is not shown twice")
    emit({ type: "live-session", session: { ...state!, status: "ready" } })
    await tick()
    assert.equal(request(waiting)?.status, "completed")

    const data = Buffer.alloc(8192, 12).toString("base64")
    const files = [{ name: "image.png", mimeType: "image/png", data }]
    const text = writeMessage({ body: "Look", items: [{ n: 1, kind: "file", attrs: { name: "image.png", path: "mako:attachment:1" }, body: "Saved at mako:attachment:1" }] })
    for (const resumed of [false, true]) {
      if (resumed) await owner.close(id)
      const remote = randomUUID()
      image = Promise.withResolvers<void>()
      const accepted = await withHostClient("gateway:desktop:fixture", async () => {
        await owner.holdAttachments(remote, files)
        return owner.submit(id, remote, text, files)
      })
      assert.equal(accepted.inputDigest, promptFingerprint(text, files))
      const path = accepted.attachments[0]?.path
      assert.ok(path && accepted.text.includes(path) && !JSON.stringify(accepted).includes(data))
      await image.promise
      assert.equal(received.at(-1), data, "the harness sees the image in the original form")
      const receipt = owner.submit(id, remote, text, files)
      assert.equal(receipt.inputDigest, accepted.inputDigest)
      assert.equal(received.length, resumed ? 2 : 1, "the original portable input matches its receipt")
      const journal = new LiveJournal(root, id)
      const saved = journal.read()
      journal.close()
      assert.ok(saved?.requests.find(item => item.id === remote)?.attachments[0]?.inlineImage)
      if (resumed) {
        const transfer = saved.control?.transfers.find(item => item.input.id === remote)
        assert.equal(transfer?.requestDigest, accepted.inputDigest, "a reconnect keeps the original identity before binding its file")
        assert.equal(transfer?.input.attachments[0]?.path, path)
      }
      assert.ok(!JSON.stringify([owner.snapshot(id), batches, saved, receipt]).includes(data))
      assert.equal(promptFile(root, id, path)?.path, path, "a cold preview reads only request and control rows")
      const preview = await openConfined(path, [], async real => owner.keptPrompt(id, real) ?? false)
      assert.ok(preview)
      try { assert.equal(preview.bytes?.toString("base64"), data) } finally { await preview.handle.close() }
      assert.equal(owner.keptPrompt(id, join(root, "other.png")), undefined)
      assert.equal(owner.keptPrompt(randomUUID(), path), false)
      emit({ type: "live-session", session: { ...state!, status: "ready" } })
      await tick()
    }
    emit({ type: "live-update", id, update: { kind: "tool", id: "capture", title: "Capture", status: "completed",
      attachments: [{ type: "attachment", name: "image", mimeType: "image/jpeg", source: { kind: "inline", data: "/9j/4A==" } }] } })
    const last = owner.snapshot(id)?.blocks.at(-1)
    const source = last?.type === "tool" && last.attachments?.[0]?.source
    assert.ok(source && source.kind === "file")
    assert.equal(owner.keptPrompt(id, source.path), false)
    assert.equal(owner.toolImage(id, source.path), "image/jpeg")
    assert.equal(owner.toolImage(randomUUID(), source.path), undefined)
    console.log("Prompt delivery: fresh and resumed images reach the harness once and stay out of receipts, batches and journal rows")
  } finally {
    await stopped(owner)
    threads.close()
    rmSync(home, { recursive: true, force: true })
  }
  console.log("Prompt delivery: a lost reply during a running turn settles with it; a refusal behind a running turn waits and is shown once")
}

// A provider whose process goes away after it was handed a prompt but before
// its turn showed as running: the message must not stay "Sending". It
// settles from the delivery evidence, and is never sent again.
for (const provider of [...registeredHarnessIds(), "seventh-fixture"]) {
  const root = mkdtempSync(join(tmpdir(), "mako-delivery-gone-"))
  const emits = new Map<string, (event: LiveDriverEvent) => void>()
  const states = new Map<string, LiveSessionState>()
  const calls: PromptDispatch[] = []
  let evidence: Exclude<PromptDeliveryEvidence, { kind: "prepared" }> = { kind: "submitted", source: "transport-call" }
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
    provider,
    available: () => true,
    async start(cwd, options) {
      emits.set(options.conversationId, options.emit ?? (() => {}))
      const state: LiveSessionState = { id: options.conversationId, nativeId: `native-${options.conversationId}`, harness: provider, cwd,
        status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
      states.set(options.conversationId, state)
      return state
    },
    async prompt(_id, _text, _attachments, _settings, dispatch) {
      calls.push(dispatch)
      dispatch.report(evidence)
    },
    async permission() {},
    async cancel() {},
    close() {},
    async setMode() {},
  }
  const owner = new LiveConversations({ root, appPath: root, driver: () => driver, history: async () => null, emit() {} })
  const handOff = async (given: typeof evidence, exit: Partial<LiveSessionState>) => {
    evidence = given
    const id = randomUUID()
    await owner.start(provider, root, { conversationId: id })
    await tick()
    const requestId = randomUUID()
    owner.submit(id, requestId, "handed over")
    await tick()
    assert.equal(owner.snapshot(id)?.requests[0]?.status, "dispatching")
    emits.get(id)!({ type: "live-session", session: { ...states.get(id)!, ...exit } })
    await tick()
    owner.submit(id, requestId, "handed over")
    await tick()
    return owner.snapshot(id)!.requests[0]!
  }
  try {
    const died = await handOff({ kind: "submitted", source: "transport-call" }, { status: "failed", connection: "disconnected", error: "exited with code 1" })
    assert.equal(died.status, "failed", `${provider}: a submitted prompt whose process died fails`)
    assert.equal(died.nativeDelivery?.evidence.kind, "uncertain", `${provider}: and its delivery is unknown`)
    const quiet = await handOff({ kind: "submitted", source: "transport-call" }, { status: "ready", connection: "disconnected" })
    assert.equal(quiet.status, "failed", `${provider}: an exit reported as ready is not a completed message`)
    assert.match(quiet.error ?? "", /before the turn started/)
    const accepted = await handOff({ kind: "accepted", source: "native-response" }, { status: "failed", connection: "disconnected", error: "exited with code 1" })
    assert.equal(accepted.status, "interrupted", `${provider}: an accepted prompt whose process died is continuable`)
    assert.equal(accepted.interruption?.reason, "provider-exited")
    assert.equal(calls.length, 3, `${provider}: no handed-over prompt is sent again`)
  } finally {
    await stopped(owner)
    rmSync(root, { recursive: true, force: true })
  }
}
console.log("Prompt delivery: a process gone before its turn ran settles the message (failed, unknown or continuable) for six providers plus a seventh, never resent")

const preflight: PromptDeliveryEvidence[] = []
assert.throws(
  () =>
    preparePrompt(
      {
        operationId: randomUUID(),
        attemptId: randomUUID(),
        report: (e) => preflight.push(e),
      },
      () => {
        throw new Error("Unsupported settings; no prompt sent")
      }
    ),
  /Unsupported settings/
)
assert.equal(preflight[0]?.kind, "not-accepted")
assert.equal(
  advancePromptDelivery(preflight[0], {
    kind: "accepted",
    source: "native-response",
  }).kind,
  "not-accepted"
)
const old = LiveRequestSchema.parse({
  id: randomUUID(),
  text: "old saved request",
  attachments: [],
  status: "completed",
})
assert.equal(
  old.nativeDelivery,
  undefined,
  "old completion is not backfilled as a native receipt"
)
console.log(
  "Prompt delivery: six shared-policy profiles plus a seventh provider, pre-dispatch journal, duplicate IDs, correlation versus receipt, failure after acceptance, lost reply, old-run/retired-controller callbacks and legacy requests passed"
)
