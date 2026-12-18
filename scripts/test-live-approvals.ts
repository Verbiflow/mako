import { registeredHarnessIds } from "./registered-harnesses.ts"
import type { ApprovalSubmission } from "@mako/host/contracts/approval-response"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { approvalAnswerDigest } from "@mako/host/harnesses/approval-evidence"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import type { LivePermissionResponse, LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const root = mkdtempSync(join(tmpdir(), "mako-approval-receipts-"))
try {
  for (const provider of [...registeredHarnessIds(), "future"]) {
    let id = randomUUID()
    const journalRoot = join(root, provider)
    let calls = 0
    let answer = async () => {}
    let preflight: Promise<void> | undefined
    let submission: ApprovalSubmission | undefined = { kind: "submitted", source: "callback" }
    /** What a start does before its session opens: Grok's trust card waits on the person here. */
    let beforeOpen: (() => Promise<void>) | undefined
    let state: LiveSessionState = { id, harness: provider, cwd: root, status: "running", connection: "connected", nativeRunId: "run-1", modes: [], currentMode: null, configOptions: [] }
    const driver: ProviderLiveDriver = {
      ...noCapabilities,
      resume: fixtureResume(),
      approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
      launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeExclusion: NO_NATIVE_EXCLUSION,
      nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
      planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
      backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
      turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
      provider, available: () => true,
      start: async () => {
        await beforeOpen?.()
        return state
      },
      prompt: async () => {}, close() {}, cancel: async () => {}, setMode: async () => {},
      async permission(bindingId, nativeId, _response, dispatch) {
        if (preflight) await preflight
        dispatch.assertCurrent()
        calls++
        assert.equal(bindingId, id)
        assert.equal(nativeId, "native-request")
        const journal = new LiveJournal(journalRoot, id)
        try {
          const saved = journal.read()?.control?.approvalResponses?.at(-1)
          assert.equal(saved?.state.kind, "dispatching", "intent is durable before native call")
          assert.notEqual(saved?.id, nativeId, "public occurrence ID differs from native ID")
        } finally { journal.close() }
        await answer()
        if (submission) dispatch.report(submission)
      },
    }
    const dependencies = { root: journalRoot, appPath: root, driver: () => driver, history: async () => null, emit: () => {} }
    let owner = new LiveConversations(dependencies)
    try {
      await owner.start(provider, root, { conversationId: id })
      for (let i = 0; i < 100 && owner.snapshot(id)?.session.connection !== "connected"; i++) await delay(5)
      const ask = () => {
        owner.observe({ type: "live-permission", request: { id: "native-request", sessionId: id, title: `Allow operation in ${state.nativeRunId}?`, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } })
        return owner.snapshot(id)?.permissions.at(-1)?.id
      }
      const first = ask()
      assert.ok(first)
      assert.equal(ask(), first, "duplicate native observation keeps the same occurrence")
      const before = owner.snapshot(id)
      await assert.rejects(owner.permission(id, first, { kind: "choice", optionId: "invalid" }), /unavailable/)
      await assert.rejects(owner.permission(id, first, { kind: "choice", optionId: "deny", feedback: "Use async" }), /can't carry a message/,
        "a request with no feedback option takes no words")
      assert.equal(calls, 0)
      const response: LivePermissionResponse = { kind: "choice", optionId: "allow" }
      const gate = Promise.withResolvers<void>()
      answer = () => gate.promise
      const pending = owner.permission(id, first, response)
      await assert.rejects(owner.permission(id, first, response), /already saved/)
      await assert.rejects(owner.permission(id, first, { kind: "choice", optionId: "deny" }), /different saved answer/)
      assert.equal(calls, 1)
      // Native IDs may be reused by the next turn while the prior callback is pending.
      state = { ...state, nativeRunId: "run-2" }
      owner.observe({ type: "live-session", session: state })
      const newer = ask()
      assert.ok(newer && newer !== first)
      gate.resolve()
      await pending
      assert.deepEqual(owner.snapshot(id)?.permissions.map(request => request.id), [newer], "old reply cannot remove a newer approval")
      await owner.permission(id, first, response)
      assert.equal(calls, 1, "successful duplicate does not redispatch")
      if (process.env.MAKO_APPROVAL_FIXTURES) {
        mkdirSync(process.env.MAKO_APPROVAL_FIXTURES, { recursive: true })
        writeFileSync(join(process.env.MAKO_APPROVAL_FIXTURES, `${provider}.json`), JSON.stringify({ before, after: owner.snapshot(id), first, newer }))
      }
      const disk = mock.method(LiveJournal.prototype, "commit", () => { throw new Error("disk full") })
      await assert.rejects(owner.permission(id, newer, response), /disk full/)
      disk.mock.restore()
      assert.equal(calls, 1, "failed intent persistence cannot send an approval")
      await owner.stop()
      owner = new LiveConversations(dependencies)
      await owner.permission(id, first, response)
      assert.equal(calls, 1, "completed receipt remains idempotent after reopening")
      await assert.rejects(owner.permission(id, newer, response), /no longer pending/)
      id = randomUUID()
      state = { ...state, id }
      await owner.start(provider, root, { conversationId: id })
      for (let i = 0; i < 100 && owner.snapshot(id)?.session.connection !== "connected"; i++) await delay(5)
      const fresh = ask()
      assert.ok(fresh && fresh !== newer)
      answer = async () => { throw new Error("transport lost with secret answer text") }
      await assert.rejects(owner.permission(id, fresh, response), /did not confirm submission/)
      const lostCalls = calls
      await assert.rejects(owner.permission(id, fresh, response), /already saved/)
      assert.equal(calls, lostCalls, "unknown delivery is never replayed")
      const uncertain = owner.snapshot(id)?.control?.approvalResponses?.at(-1)
      assert.equal(uncertain?.state.kind, "uncertain")
      assert.ok(!JSON.stringify(uncertain).includes("secret answer text"))
      // An adapter await must recheck ownership immediately before the native write.
      state = { ...state, nativeRunId: "run-before-await" }
      owner.observe({ type: "live-session", session: state })
      const waiting = ask()
      assert.ok(waiting)
      const preflightGate = Promise.withResolvers<void>()
      preflight = preflightGate.promise
      const waitingResponse = owner.permission(id, waiting, response)
      state = { ...state, nativeRunId: "run-after-await" }
      owner.observe({ type: "live-session", session: state })
      ask()
      preflightGate.resolve()
      await waitingResponse
      assert.deepEqual(owner.snapshot(id)?.control?.approvalResponses?.find(receipt => receipt.id === waiting)?.state,
        { kind: "not-submitted", pending: false, reason: "request-ended" }, "a preflight that sent nothing says so, not that delivery is unknown")
      assert.equal(calls, lostCalls, "adapter preflight prevents a stale native write after its await")
      preflight = undefined
      // Retire this owner while its next approval response is in flight.
      state = { ...state, nativeRunId: "run-3" }
      owner.observe({ type: "live-session", session: state })
      const stranded = ask()
      assert.ok(stranded)
      const late = Promise.withResolvers<void>()
      answer = () => late.promise
      const oldOwnerResponse = owner.permission(id, stranded, response)
      await owner.stop()
      owner = new LiveConversations(dependencies)
      assert.equal(owner.snapshot(id)?.control?.approvalResponses?.at(-1)?.state.kind, "uncertain")
      late.resolve()
      await assert.rejects(oldOwnerResponse, /owner changed/)
      await assert.rejects(owner.permission(id, stranded, response), /already saved/)
      assert.equal(calls, lostCalls + 1)
      // A saved intent survives failure to commit the result, without storing answer text.
      id = randomUUID()
      state = { ...state, id, nativeRunId: "secret-question" }
      await owner.start(provider, root, { conversationId: id })
      for (let i = 0; i < 100 && owner.snapshot(id)?.session.connection !== "connected"; i++) await delay(5)
      owner.observe({ type: "live-permission", request: {
        id: "native-request", sessionId: id, title: "Secret fixture question", options: [],
        questions: [{ id: "secret", header: "Secret", question: "Fixture value", isSecret: true, allowOther: true, options: [] }],
      } })
      const secretId = owner.snapshot(id)?.permissions[0]?.id
      assert.ok(secretId)
      answer = async () => {}
      const originalCommit = LiveJournal.prototype.commit
      let commits = 0
      const failedReceipt = mock.method(LiveJournal.prototype, "commit", function(this: LiveJournal, ...args: Parameters<LiveJournal["commit"]>) {
        if (++commits === 2) throw new Error("receipt disk full")
        return originalCommit.apply(this, args)
      })
      const secretAnswer: LivePermissionResponse = { kind: "answers", answers: { secret: ["secret-fixture-answer"] } }
      await assert.rejects(owner.permission(id, secretId, secretAnswer), /receipt disk full/)
      failedReceipt.mock.restore()
      const afterFailure = owner.snapshot(id)?.control?.approvalResponses?.at(-1)
      assert.equal(afterFailure?.state.kind, "dispatching")
      assert.ok(!JSON.stringify(afterFailure).includes("secret-fixture-answer"))
      const afterFailureCalls = calls
      await owner.stop()
      owner = new LiveConversations(dependencies)
      assert.equal(owner.snapshot(id)?.control?.approvalResponses?.at(-1)?.state.kind, "uncertain")
      await assert.rejects(owner.permission(id, secretId, secretAnswer), /already saved/)
      assert.equal(calls, afterFailureCalls, "failed result persistence cannot authorize a replay")
      for (const result of [
        { kind: "not-submitted", pending: true, reason: "invalid-answer" },
        { kind: "not-submitted", pending: false, reason: "request-ended" },
        undefined,
      ] satisfies Array<ApprovalSubmission | undefined>) {
        id = randomUUID()
        state = { ...state, id, nativeRunId: "submission-evidence" }
        await owner.start(provider, root, { conversationId: id })
        for (let i = 0; i < 100 && owner.snapshot(id)?.session.connection !== "connected"; i++) await delay(5)
        const target = ask()
        assert.ok(target)
        submission = result
        if (result) await owner.permission(id, target, response)
        else await assert.rejects(owner.permission(id, target, response), /did not confirm submission/)
        assert.equal(owner.snapshot(id)?.control?.approvalResponses?.at(-1)?.state.kind, result?.kind ?? "uncertain")
        const after = owner.snapshot(id)?.permissions.at(-1)
        if (result?.kind === "not-submitted" && result.pending) {
          assert.ok(after && after.id !== target, "refusal preserves question with a fresh explicit answer occurrence")
          const callsBefore: number = calls
          await owner.permission(id, target, response)
          assert.equal(calls, callsBefore, "retry of the refused occurrence cannot silently dispatch a new answer")
          submission = { kind: "submitted", source: "callback" }
          await owner.permission(id, after.id, response)
          assert.equal(calls, callsBefore + 1)
          assert.equal(owner.snapshot(id)?.permissions.length, 0)
        } else if (result) assert.equal(after, undefined)
        else assert.equal(after?.id, target, "no evidence must remain unknown even if the adapter returns")
      }
      for (const ending of ["turn", "connection"]) {
        id = randomUUID()
        state = { ...state, id, status: "running", nativeRunId: "ending-approval" }
        await owner.start(provider, root, { conversationId: id })
        for (let i = 0; i < 100 && owner.snapshot(id)?.session.connection !== "connected"; i++) await delay(5)
        const target = ask()
        assert.ok(target)
        const endGate = Promise.withResolvers<void>()
        answer = () => endGate.promise
        submission = undefined
        const pendingEnd = owner.permission(id, target, response)
        if (ending === "turn") owner.observe({ type: "live-session", session: { ...state, status: "ready" } })
        else await owner.close(id)
        assert.equal(owner.snapshot(id)?.control?.approvalResponses?.at(-1)?.state.kind, "uncertain",
          "ending an unanswered turn/connection must settle its Sending status")
        endGate.resolve()
        await assert.rejects(pendingEnd, /owner changed|did not confirm submission/)
      }
      // Grok asks to trust the folder as its session opens, before any turn; the first turn starts while it waits.
      id = randomUUID()
      state = { ...state, id, status: "ready", nativeRunId: undefined }
      await owner.start(provider, root, { conversationId: id })
      for (let i = 0; i < 100 && owner.snapshot(id)?.session.connection !== "connected"; i++) await delay(5)
      const between = ask()
      assert.ok(between)
      state = { ...state, status: "running", nativeRunId: "first-turn" }
      owner.observe({ type: "live-session", session: state })
      answer = async () => {}
      submission = { kind: "submitted", source: "callback" }
      const answeredBefore = calls
      await owner.permission(id, between, response)
      assert.equal(calls, answeredBefore + 1, "an approval raised between turns is still answerable once the next turn starts")
      // Grok's trust card before its session opens (`askFolderTrust`): the start waits on it, and the person's answer,
      // from any window or device, reaches it while the conversation is still opening.
      id = randomUUID()
      state = { ...state, id, status: "ready", nativeRunId: undefined }
      const opened = Promise.withResolvers<void>()
      beforeOpen = async () => {
        ask()
        await opened.promise
      }
      const starting = owner.start(provider, root, { conversationId: id })
      for (let i = 0; i < 100 && !owner.snapshot(id)?.permissions.length; i++) await delay(5)
      const atOpen = owner.snapshot(id)?.permissions.at(-1)?.id
      assert.ok(atOpen, "the card is shown while the start waits on it")
      answer = async () => opened.resolve()
      submission = { kind: "submitted", source: "callback" }
      const answeredAtOpen = calls
      await owner.permission(id, atOpen, response)
      assert.equal(calls, answeredAtOpen + 1, "an approval raised before the session opens is answerable while it opens")
      await starting
      for (let i = 0; i < 100 && owner.snapshot(id)?.session.connection !== "connected"; i++) await delay(5)
      assert.equal(owner.snapshot(id)?.session.connection, "connected", "answered, the session opens")
      assert.equal(owner.snapshot(id)?.permissions.length, 0)
      beforeOpen = undefined
      console.log(`PASS ${provider}: durable intent, duplicate/conflicting answers, native-ID reuse, storage failure, lost reply, reopen, retired-owner fence, an approval raised between turns and one raised before the session opens`)
    } finally { await owner.stop() }
  }
} finally { rmSync(root, { recursive: true, force: true }) }

const permissionCall = hostCallSchema("mako:live-permission")
assert.deepEqual(permissionCall.parse(["live", "request", { kind: "choice", optionId: "keep", feedback: " Use async " }])[2],
  { kind: "choice", optionId: "keep", feedback: "Use async" }, "the window's words cross IPC instead of being stripped")
assert.throws(() => permissionCall.parse(["live", "request", { kind: "choice", optionId: "keep", feedback: "  " }]))
assert.equal(approvalAnswerDigest({ kind: "choice", optionId: "keep", feedback: "Use async" }), approvalAnswerDigest({ kind: "choice", optionId: "keep" }),
  "a receipt names the decision, never the words, so the native record of the same refusal matches it")
console.log("PASS: plan feedback crosses IPC, is refused on options that can't carry it, and stays out of receipts")
