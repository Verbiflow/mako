import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { NativeRequests } from "@mako/host/conversations/native-requests"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ThreadRef } from "@mako/sessions"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const root = mkdtempSync(join(tmpdir(), "mako-message-queue-"))
const sent: string[] = []
let session: LiveSessionState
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
  async start(cwd, options) {
    session = {
      id: options.conversationId,
      harness: "test",
      cwd,
      status: "ready",
      connection: "connected",
      modes: [],
      currentMode: null,
      configOptions: [],
    }
    return session
  },
  async prompt(_id, text, _attachments, _settings, dispatch) {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    sent.push(text)
    session = { ...session, status: "running" }
    owner.observe({ type: "live-session", session })
  },
  permission: async () => {},
  cancel: async () => {},
  setMode: async () => {},
  close: () => {},
}
const owner = new LiveConversations({
  root: join(root, "live"),
  appPath: root,
  driver: () => driver,
  history: async () => null,
  emit: () => {},
})
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
try {
  const started = await owner.start("test", root, {
    conversationId: randomUUID(),
  })
  const id = started.id
  const first = randomUUID()
  const second = randomUUID()
  const third = randomUUID()
  owner.submit(id, first, "First")
  await tick()
  owner.submit(id, second, "Original follow-up")
  owner.submit(id, third, "Third")
  assert.equal(
    owner.snapshot(id)?.requests.find((request) => request.id === second)
      ?.status,
    "queued"
  )
  owner.editQueued(id, {
    requestId: second,
    expectedText: "Original follow-up",
    change: { kind: "pause" },
  })
  session = { ...session!, status: "ready" }
  owner.observe({ type: "live-session", session })
  await tick()
  assert.deepEqual(
    sent,
    ["First"],
    "Editing holds the queue even after the active answer completes"
  )
  owner.editQueued(id, {
    requestId: second,
    expectedText: "Original follow-up",
    change: { kind: "edit", text: "Edited follow-up" },
  })
  await tick()
  assert.deepEqual(sent, ["First", "Edited follow-up"])
  assert.throws(
    () =>
      owner.editQueued(id, {
        requestId: second,
        expectedText: "Edited follow-up",
        change: { kind: "remove" },
      }),
    /already started/
  )
  const thirdInput = {
    requestId: third,
    expectedText: "Third",
    change: { kind: "remove" as const },
  }
  const failure = mock.method(LiveJournal.prototype, "commit", () => {
    throw new Error("disk full")
  })
  assert.throws(() => owner.editQueued(id, thirdInput), /disk full/)
  failure.mock.restore()
  assert.equal(
    owner.snapshot(id)?.requests.find((request) => request.id === third)
      ?.status,
    "queued",
    "Rejected removal leaves the queued message intact"
  )
  owner.editQueued(id, thirdInput)
  owner.editQueued(id, thirdInput)
  assert.equal(
    owner.snapshot(id)?.requests.find((request) => request.id === third)
      ?.status,
    "canceled"
  )
  const fourth = randomUUID()
  owner.submit(id, fourth, "Fourth")
  owner.editQueued(id, {
    requestId: fourth,
    expectedText: "Fourth",
    change: { kind: "edit", text: "Fourth revised" },
  })
  assert.throws(
    () =>
      owner.editQueued(id, {
        requestId: fourth,
        expectedText: "Fourth",
        change: { kind: "edit", text: "Stale edit" },
      }),
    /changed/
  )
  owner.submit(id, fourth, "Fourth")
  assert.equal(
    owner.snapshot(id)?.requests.find((request) => request.id === fourth)?.text,
    "Fourth revised",
    "An original submission retry cannot overwrite a queued edit"
  )
  owner.editQueued(id, {
    requestId: fourth,
    expectedText: "Fourth revised",
    change: { kind: "pause" },
  })
  const journal = new LiveJournal(join(root, "live"), id)
  assert.equal(
    journal.read()?.requests.find((request) => request.id === fourth)?.status,
    "held"
  )
  journal.close()
  // An edit made in the composer carries its files: kept here as a new message's are; an edit of the words alone keeps
  // the files the message had.
  const fifth = randomUUID()
  const bytes = (words: string) => Buffer.from(words).toString("base64")
  owner.submit(id, fifth, "Fifth", [{ name: "before.txt", mimeType: "text/plain", data: bytes("before") }])
  const fifthNow = () => owner.snapshot(id)?.requests.find((request) => request.id === fifth)
  owner.editQueued(id, { requestId: fifth, expectedText: "Fifth", change: { kind: "pause" } })
  owner.editQueued(id, { requestId: fifth, expectedText: "Fifth", change: { kind: "edit", text: "Fifth, with the new file", attachments: [{ name: "after.txt", mimeType: "text/plain", data: bytes("after") }] } })
  assert.deepEqual(fifthNow()?.attachments.map((attachment) => attachment.name), ["after.txt"], "the edit's files replace the message's")
  assert.ok(fifthNow()?.attachments[0]?.path, "kept as a file of the conversation's, as a new message's are")
  assert.equal(fifthNow()?.editing, undefined)
  owner.editQueued(id, { requestId: fifth, expectedText: "Fifth, with the new file", change: { kind: "edit", text: "Fifth, words only" } })
  assert.deepEqual(fifthNow()?.attachments.map((attachment) => attachment.name), ["after.txt"], "words alone keep the files")
  assert.throws(
    () => owner.editQueued(id, { requestId: fifth, expectedText: "Fifth, words only", change: { kind: "edit", text: " ", attachments: [] } }),
    /cannot be empty/,
    "no words and no files is no message"
  )
  console.log(
    "Live queue: pause across completion, edited dispatch, stale-edit and dispatch races, durable removal, journal rollback and an edit's files passed"
  )
} finally {
  await owner.stop()
}

let externallyBusy = true
const nativeSent: string[] = []
const ref: ThreadRef = {
  harness: "test",
  path: join(root, "native-thread"),
  nativeId: "test-thread",
  cwd: root,
  updatedAt: new Date(0).toISOString(),
  bytes: 0,
}
const native = new NativeRequests(join(root, "native"), {
  read: async () => ref,
  running: () => externallyBusy,
  execute: async (_ref, text) => {
    nativeSent.push(text)
  },
  changed: () => {},
  failed: (message) => assert.fail(message),
})
try {
  const id = randomUUID()
  await native.submit({
    id,
    path: ref.path,
    text: "Native original",
    attachments: [],
  })
  native.editQueued({
    requestId: id,
    expectedText: "Native original",
    change: { kind: "pause" },
  })
  externallyBusy = false
  native.ready(ref.path)
  await tick()
  assert.equal(nativeSent.length, 0)
  native.editQueued({
    requestId: id,
    expectedText: "Native original",
    change: { kind: "edit", text: "Native revised" },
  })
  await tick()
  assert.equal(nativeSent.length, 1)
  assert.ok(nativeSent[0]?.startsWith("Native revised"))
  assert.throws(
    () =>
      native.editQueued({
        requestId: id,
        expectedText: "Native revised",
        change: { kind: "pause" },
      }),
    /already started/
  )
  console.log(
    "Native queue: same paused editing and single dispatch semantics passed"
  )
} finally {
  native.stop()
  rmSync(root, { recursive: true, force: true })
}
