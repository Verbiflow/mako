import "./lib/scratch-git.mjs"
import { Git, type RunOptions } from "@mako/git"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { mock } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { followHostLog } from "@mako/host/base/host-log"
import { WorkspaceSnapshots } from "@mako/host/workspaces/snapshots"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { z } from "zod"

const gitRunner = new Git()

const root = mkdtempSync(join(tmpdir(), "mako-live-snapshots-"))
const cwd = join(root, "workspace")
mkdirSync(cwd)
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
git("init", "-q")
git("config", "user.name", "Test")
git("config", "user.email", "test@localhost")
const file = join(cwd, "answer")
writeFileSync(file, "initial")
git("add", ".")
git("commit", "-qm", "initial")
const snapshots = new WorkspaceSnapshots(gitRunner, join(root, "snapshots"))
// A failed assertion can release a held pack while its capture is still publishing: join it before removing files.
const captures = new Set<Promise<unknown>>()
function tracked<T>(pending: Promise<T>): Promise<T> {
  captures.add(pending)
  void pending.then(() => captures.delete(pending), () => captures.delete(pending))
  return pending
}
const begin = snapshots.beginRun.bind(snapshots), end = snapshots.endRun.bind(snapshots)
mock.method(snapshots, "beginRun", (...args: Parameters<WorkspaceSnapshots["beginRun"]>) => tracked(begin(...args)))
mock.method(snapshots, "endRun", (...args: Parameters<WorkspaceSnapshots["endRun"]>) => tracked(end(...args)))
const states = new Map<string, LiveSessionState>()
const sent: string[] = []
const steered: string[] = []
const driver: ProviderLiveDriver = {
  ...noCapabilities,
  // Heard at once, into the turn it runs: what the person sends while a turn runs goes as a steer.
  steering: { kind: "supported", hears: "at its next step", lands: "interrupt", via: "Injected driver fixture", steer: async (_id, input) => {
    steered.push(input.text)
    return { kind: "accepted" }
  } },
  resume: fixtureResume(),
  approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
  nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
  turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
  provider: "test",
  available: () => true,
  async start(directory, options) {
    const state: LiveSessionState = {
      id: options.conversationId,
      // As every real driver does: a resumed session names the source it reopened.
      nativePath: options.resume ? options.threadPath : undefined,
      harness: "test",
      cwd: directory,
      status: "ready",
      connection: "connected",
      modes: [],
      currentMode: null,
      configOptions: [],
    }
    states.set(state.id, state)
    return state
  },
  async prompt(id, text, _attachments, _settings, dispatch) {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    const state = states.get(id)
    assert.ok(state)
    sent.push(text)
    // As a real driver says its turn's run, which a steer names.
    const running: LiveSessionState = { ...state, status: "running", nativeRunId: randomUUID() }
    states.set(id, running)
    owner.observe({ type: "live-session", session: running })
  },
  permission: async () => {},
  cancel: async () => {},
  setMode: async () => {},
  close: () => {},
}
const asked: { paths: string[]; since: number }[] = []
const dependencies = {
  root: join(root, "conversations"),
  appPath: root,
  workspaceSnapshots: snapshots,
  // The journal's answer for whose each file is: the person and another Thread both wrote the checkout's file.
  rewindWriters: (paths: readonly string[], since: number) => {
    asked.push({ paths: [...paths], since })
    return Object.fromEntries(paths.map((path) => [path, [{ kind: "thread" as const, thread: "other-thread", sure: true }, { kind: "person" as const }]]))
  },
  driver: () => driver,
  history: async () => null,
  emit: () => {},
}
let owner = new LiveConversations(dependencies)
/** Whether a checkpoint says no turn will name it. */
function unnamed(id: string | undefined): boolean {
  const db = new DatabaseSync(join(root, "snapshots", "snapshots.sqlite"), { readOnly: true })
  try {
    return db.prepare("SELECT json_extract(value, '$.unnamed') AS unnamed FROM snapshots WHERE id = ?").get(id ?? "")?.["unnamed"] === 1
  } finally {
    db.close()
  }
}
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 15_000
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "timed out waiting for run/checkpoint")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
function finish(id: string, answer: string) {
  const state = states.get(id)
  assert.ok(state)
  owner.observe({
    type: "live-update",
    id,
    update: { kind: "text", text: answer },
  })
  const ready: LiveSessionState = { ...state, status: "ready" }
  states.set(id, ready)
  owner.observe({ type: "live-session", session: ready })
}
try {
  const id = randomUUID(),
    first = randomUUID(),
    second = randomUUID()
  await owner.start("test", cwd, { conversationId: id })
  // A fast turn can finish while its baseline is still packing. Its closing files must be read now,
  // while the next prompt dispatches before baseline publication, and neither side of the record is lost.
  const baselinePacking = Promise.withResolvers<void>(), releaseBaseline = Promise.withResolvers<void>()
  const closingPacking = Promise.withResolvers<void>(), releaseClosing = Promise.withResolvers<void>()
  const run = gitRunner.run.bind(gitRunner)
  let packs = 0
  const packing = mock.method(gitRunner, "run", async (input: RunOptions) => {
    if (input.args.includes("pack-objects")) {
      packs++
      if (packs === 1) { baselinePacking.resolve(); await releaseBaseline.promise }
      if (packs === 2) { closingPacking.resolve(); await releaseClosing.promise }
    }
    return run(input)
  })
  owner.submit(id, first, "first question")
  await until(() => sent.length === 1)
  await baselinePacking.promise
  writeFileSync(file, "first answer files")
  owner.submit(id, second, "second question")
  finish(id, "first answer")
  assert.equal(
    sent.length,
    1,
    "the queued provider still waits for its own before-point's read"
  )
  try {
    await closingPacking.promise
    await until(() => sent.length === 2)
    assert.equal(owner.snapshot(id)?.requests[0].snapshots, undefined, "the next prompt dispatches while both the baseline and a later pack are still held")
  } finally {
    releaseClosing.resolve()
    releaseBaseline.resolve()
    packing.mock.restore()
  }
  await until(() => owner.snapshot(id)?.requests[0].snapshots?.after?.kind === "ready")
  const firstRequest = owner.snapshot(id)?.requests[0]
  assert.equal(firstRequest?.snapshots?.before.kind, "ready")
  assert.equal(firstRequest?.snapshots?.after?.kind, "ready")
  writeFileSync(file, "second answer files")
  finish(id, "second answer")
  await until(
    () => owner.snapshot(id)?.requests[1].snapshots?.after?.kind === "ready"
  )
  const preview = await owner.previewRewind(id, first)
  assert.deepEqual(preview.changedFiles, [basename(file)])
  assert.deepEqual(asked.at(-1)?.paths, [join(realpathSync(cwd), basename(file))], "the journal is asked about the files the rewind changes")
  assert.equal(asked.at(-1)?.since, preview.target.createdAt)
  assert.deepEqual(preview.writers?.[basename(file)], [{ kind: "thread", thread: "other-thread", sure: true }, { kind: "person" }], "the preview says whose each file is")
  const rewindId = randomUUID()
  const rewound = await owner.rewind(id, {
    id: rewindId,
    requestId: first,
    expectedId: preview.current.id,
  })
  assert.equal(readFileSync(file, "utf8"), "first answer files")
  assert.equal(
    rewound.session.connection,
    "disconnected",
    "rewind cannot spend a prompt or require provider startup"
  )
  assert.equal(rewound.control?.ancestry?.parentId, id)
  assert.equal(rewound.base?.entries.length, 2)
  assert.equal(rewound.base?.entries[1].type, "text")
  assert.equal(
    owner.snapshot(id)?.requests.length,
    2,
    "original conversation remains intact"
  )
  assert.equal(sent.length, 2)
  console.log(
    "PASS: automatic before/after checkpoints, sends do not wait for closing packs, coordinated idle fork, original history retained"
  )

  writeFileSync(file, "user edit after successful rewind")
  await owner.rewind(id, {
    id: rewindId,
    requestId: first,
    expectedId: preview.current.id,
  })
  assert.equal(readFileSync(file, "utf8"), "user edit after successful rewind")
  const failurePreview = await owner.previewRewind(id, first)
  const failureId = randomUUID()
  const originalCommit = LiveJournal.prototype.commit
  const failure = mock.method(
    LiveJournal.prototype,
    "commit",
    function (this: LiveJournal, next: LiveSnapshot, previous?: LiveSnapshot) {
      if (next.session.id === failureId)
        throw new Error("simulated fork journal failure")
      return originalCommit.call(this, next, previous)
    }
  )
  await assert.rejects(
    owner.rewind(id, {
      id: failureId,
      requestId: first,
      expectedId: failurePreview.current.id,
    }),
    /simulated fork journal failure/
  )
  failure.mock.restore()
  assert.equal(readFileSync(file, "utf8"), "user edit after successful rewind")
  assert.equal(owner.snapshot(failureId), null)
  console.log(
    "PASS: repeated command receipt and real fork-journal failure preserve current files"
  )

  await owner.stop()
  owner = new LiveConversations(dependencies)
  assert.equal(
    owner.snapshot(id)?.requests[0].snapshots?.after?.kind,
    "ready",
    "checkpoints survive journal reload"
  )
  const restartPreview = await owner.previewRewind(id, first)
  await owner.rewind(id, {
    id: randomUUID(),
    requestId: first,
    expectedId: restartPreview.current.id,
  })
  assert.equal(readFileSync(file, "utf8"), "first answer files")
  console.log("PASS: rewind after host restart without any provider connection")
  const initialPreview = await owner.previewRewind(id, first, "before")
  const initialFork = await owner.rewind(id, {
    id: randomUUID(),
    requestId: first,
    position: "before",
    expectedId: initialPreview.current.id,
  })
  assert.equal(readFileSync(file, "utf8"), "initial")
  assert.equal(initialFork.base?.entries.length, 0)
  assert.equal(initialFork.control?.ancestry?.nativeFork, undefined)
  console.log(
    "PASS: rewind before the first prompt restores the true baseline and excludes the prompt from history"
  )

  const startingId = randomUUID(),
    startingRequest = randomUUID()
  await owner.start("test", cwd, { conversationId: startingId })
  owner.submit(startingId, startingRequest, "never send this")
  assert.equal(owner.snapshot(startingId)?.session.status, "starting")
  await owner.cancelRequest(startingId, startingRequest)
  await until(() => owner.snapshot(startingId)?.session.status === "ready")
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(sent.length, 2)
  assert.equal(owner.snapshot(startingId)?.requests[0].status, "interrupted")
  assert.equal(owner.snapshot(startingId)?.requests[0].snapshots, undefined)
  console.log(
    "PASS: cancellation while the provider starts never captures or dispatches"
  )

  const canceledId = randomUUID(),
    canceledRequest = randomUUID()
  await owner.start("test", cwd, { conversationId: canceledId })
  await until(() => owner.snapshot(canceledId)?.session.status === "ready")
  owner.submit(canceledId, canceledRequest, "never send this")
  assert.equal(
    owner.snapshot(canceledId)?.requests[0].status,
    "dispatching",
    "the cancel lands while the workspace is checked for a rewind left unfinished"
  )
  assert.equal(owner.snapshot(canceledId)?.requests[0].snapshots, undefined)
  await owner.cancelRequest(canceledId, canceledRequest)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(sent.length, 2)
  assert.equal(owner.snapshot(canceledId)?.requests[0].status, "interrupted")
  assert.equal(owner.snapshot(canceledId)?.requests[0].snapshots, undefined, "a turn canceled before its message went takes no checkpoint")
  console.log(
    "PASS: cancellation before the message goes never dispatches it nor starts its capture"
  )

  // The follow-up turn runs while the previous turn's closing checkpoint still publishes: it reads as running, the
  // person can stop it, and what they send into it goes as a steer, as the composer sends it (queued, then steered).
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    const conversation = randomUUID(), previous = randomUUID(), next = randomUUID()
    await owner.start("test", cwd, { conversationId: conversation })
    const sentBefore = sent.length
    owner.submit(conversation, previous, "previous turn")
    await until(() => sent.length === sentBefore + 1 && owner.snapshot(conversation)?.requests[0].snapshots?.before.kind === "ready")
    writeFileSync(file, "the previous turn's edit")
    const packing = Promise.withResolvers<void>(), releasePack = Promise.withResolvers<void>()
    const original = gitRunner.run.bind(gitRunner)
    let held = false
    const pack = mock.method(gitRunner, "run", async (input: RunOptions) => {
      if (!held && input.args.includes("pack-objects")) {
        held = true
        packing.resolve()
        await releasePack.promise
      }
      return original(input)
    })
    try {
      owner.submit(conversation, next, "follow up")
      finish(conversation, "previous answer")
      await packing.promise
      await until(() => sent.length === sentBefore + 2 && owner.snapshot(conversation)?.requests[1].nativeRun !== undefined)
      assert.equal(owner.snapshot(conversation)?.requests[0].snapshots?.after, undefined, "the previous turn's closing checkpoint is still publishing")
      const work = owner.lifecycleWork().find((item) => item.id === conversation)
      assert.equal(work?.status, "running", "a turn beside a closing publication is running, not finishing")
      assert.equal(work?.stoppable, true, "and the person can stop it")
      const steer = randomUUID(), words = "keep the old parser too"
      owner.submit(conversation, steer, words)
      const receipt = await owner.act(conversation, { kind: "steer-queued", id: randomUUID(), requestId: next, queuedRequestId: steer, text: words, attachments: [] })
      assert.equal(receipt.state.kind, "accepted", "a steer into the follow-up turn is accepted while the previous closing checkpoint publishes")
      assert.equal(steered.at(-1), words, "the agent hears it as a steer")
      assert.equal(owner.snapshot(conversation)?.requests[0].snapshots?.after, undefined, "the closing publication was still held when the steer went")
    } finally {
      releasePack.resolve()
      pack.mock.restore()
    }
    await until(() => owner.snapshot(conversation)?.requests[0].snapshots?.after?.kind === "ready")
    finish(conversation, "next answer")
    await until(() => owner.snapshot(conversation)?.requests[1].snapshots?.after !== undefined)
    console.log("PASS: a turn beside a closing publication reads as running and takes the person's steer")
  }

  // A closing read may be wedged: the next turn's message goes at once all the same (no harness here holds writes), and
  // once its agent reports a tool while that read still runs, the old after-point is unsafe, and so is its own before.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    const conversation = randomUUID(), previous = randomUUID(), next = randomUUID()
    // Opened before anything that can throw, so the capture is always restored for the blocks after.
    const reading = Promise.withResolvers<void>(), releaseRead = Promise.withResolvers<void>()
    let restoreCapture = () => {}
    try {
      await owner.start("test", cwd, { conversationId: conversation })
      const sentBefore = sent.length
      owner.submit(conversation, previous, "previous turn")
      await until(() => sent.length === sentBefore + 1 && owner.snapshot(conversation)?.requests[0].snapshots?.before.kind === "ready")
      writeFileSync(file, "the previous turn's last edit")
      const original = gitRunner.run.bind(gitRunner)
      let paused = false
      const capture = mock.method(gitRunner, "run", async (input: RunOptions) => {
        if (!paused && input.args.includes("add") && input.args.includes("-A")) {
          paused = true
          reading.resolve()
          await releaseRead.promise
        }
        return original(input)
      })
      restoreCapture = () => capture.mock.restore()
      finish(conversation, "previous answer")
      await reading.promise
      await assert.rejects(owner.previewRewind(conversation, previous, "before"), /pending work/, "rewind still waits for the closing capture")
      owner.submit(conversation, next, "follow up")
      await until(() => sent.length === sentBefore + 2 && owner.snapshot(conversation)?.requests[1].nativeRun !== undefined)
      assert.equal(owner.snapshot(conversation)?.requests[1].snapshots?.before, undefined, "the next turn went before its own capture, queued behind the closing read")
      // The next turn runs while the previous closing capture still reads the live files: what the person sends into
      // it is held by the host while that read runs (`LiveActions.turnAt`), and goes into the turn natively, once,
      // when the read is fixed. Before, it was refused and the person had to send it again.
      const steer = randomUUID(), words = "and keep the old parser"
      owner.submit(conversation, steer, words)
      const steeredBefore = steered.length, sentBefore2 = sent.length
      let settled = false
      const steering = owner.act(conversation, { kind: "steer-queued", id: randomUUID(), requestId: next, queuedRequestId: steer, text: words, attachments: [] })
        .finally(() => { settled = true })
      await delay(600)
      assert.equal(settled, false, "the steer waits while a capture still reads the live files")
      assert.equal(steered.length, steeredBefore, "the agent hears nothing while the read runs")
      assert.equal(sent.slice(sentBefore2).includes(words), false, "nor do its words go as a message of their own")
      owner.observe({ type: "live-update", id: conversation, update: { kind: "tool", id: randomUUID(), title: "Edit", name: "Edit", status: "in_progress", input: "{}" } })
      writeFileSync(file, "the next agent wrote while the previous closing read was held")
      releaseRead.resolve()
      const receipt = await steering
      assert.equal(receipt.state.kind, "accepted", "once the read is fixed, the steer goes into the running turn")
      assert.deepEqual(steered.slice(steeredBefore), [words], "natively, once")
      assert.equal(sent.slice(sentBefore2).includes(words), false, "and never also as a message of its own")
      assert.equal(owner.snapshot(conversation)?.requests.some((request) => request.id === steer && request.status === "queued"), false, "its queued message is gone")
      // Both reads are fixed: the closing one, and the next turn's own before-capture queued behind it.
      const next1 = () => owner.snapshot(conversation)?.requests[1].snapshots?.before
      await until(() => owner.snapshot(conversation)?.requests[0].snapshots?.after !== undefined && next1()?.kind === "unavailable" && captures.size === 0)
      assert.equal(steered.filter((text) => text === words).length, 1, "the steer never goes twice")
      const after = owner.snapshot(conversation)?.requests[0].snapshots?.after
      assert.ok(after?.kind === "unavailable" && /next turn/.test(after.reason), "a late closing read cannot publish the next agent's edits as the previous turn's after-point")
      const before = next1()
      assert.ok(before?.kind === "unavailable" && /started a tool/.test(before.reason), "nor can the next turn's own capture be its before")
      finish(conversation, "next answer")
      await until(() => owner.snapshot(conversation)?.requests[1].snapshots?.after !== undefined)
    } finally {
      releaseRead.resolve()
      restoreCapture()
    }
    console.log("PASS: the next turn goes beside a wedged closing read; a steer into it waits for the read and lands once; once its agent acts, that read's after-point and its own before are unavailable")
  }

  // A closing read that fails lets go of the steer it held as surely as one that's fixed: the steer goes in, once.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    const conversation = randomUUID(), previous = randomUUID(), next = randomUUID()
    const reading = Promise.withResolvers<void>(), failRead = Promise.withResolvers<void>()
    let restoreCapture = () => {}
    try {
      await owner.start("test", cwd, { conversationId: conversation })
      const sentBefore = sent.length
      owner.submit(conversation, previous, "previous turn")
      await until(() => sent.length === sentBefore + 1 && owner.snapshot(conversation)?.requests[0].snapshots?.before.kind === "ready")
      writeFileSync(file, "the previous turn's edit before a read that fails")
      const original = gitRunner.run.bind(gitRunner)
      let paused = false
      const capture = mock.method(gitRunner, "run", async (input: RunOptions) => {
        if (!paused && input.args.includes("add") && input.args.includes("-A")) {
          paused = true
          reading.resolve()
          await failRead.promise
          throw new Error("the index is locked")
        }
        return original(input)
      })
      restoreCapture = () => capture.mock.restore()
      finish(conversation, "previous answer")
      await reading.promise
      owner.submit(conversation, next, "follow up")
      await until(() => sent.length === sentBefore + 2 && owner.snapshot(conversation)?.requests[1].nativeRun !== undefined)
      const steer = randomUUID(), words = "and log the failure"
      owner.submit(conversation, steer, words)
      const steeredBefore = steered.length, sentBefore2 = sent.length
      let settled = false
      const steering = owner.act(conversation, { kind: "steer-queued", id: randomUUID(), requestId: next, queuedRequestId: steer, text: words, attachments: [] })
        .finally(() => { settled = true })
      await delay(600)
      assert.equal(settled, false, "the steer waits while the read runs")
      assert.equal(steered.length, steeredBefore)
      failRead.resolve()
      const receipt = await steering
      assert.equal(receipt.state.kind, "accepted", "the read failed: the steer goes into the running turn")
      assert.deepEqual(steered.slice(steeredBefore), [words], "natively, once")
      assert.equal(sent.slice(sentBefore2).includes(words), false, "and never also as a message of its own")
      await until(() => owner.snapshot(conversation)?.requests[0].snapshots?.after?.kind === "unavailable" && captures.size === 0)
      finish(conversation, "next answer")
      await until(() => owner.snapshot(conversation)?.requests[1].snapshots?.after !== undefined)
    } finally {
      failRead.resolve()
      restoreCapture()
    }
    console.log("PASS: a steer held by a closing read that fails goes into the turn once the read lets go")
  }

  // A turn goes at once beside a capture that holds nothing yet; its agent acts before the capture holds the workspace:
  // one diagnostic, the same as the host's warning, even when telemetry throws; the capture is never the turn's before.
  for (const failure of [false, true]) {
    await owner.stop()
    const timeouts: number[] = []
    owner = new LiveConversations({ ...dependencies, checkpointTimedOut: (waitedMs) => {
      timeouts.push(waitedMs)
      if (failure) throw new Error("telemetry unavailable")
    } })
    const lateId = randomUUID(), lateRequest = randomUUID()
    await owner.start("test", cwd, { conversationId: lateId })
    await until(() => owner.snapshot(lateId)?.session.status === "ready")
    let release = () => {}
    const holding = new Promise<void>((resolve) => (release = resolve))
    const warned: unknown[] = []
    const unlog = followHostLog((line) => {
      if (line.scope === "checkpoints" && line.message === "a turn's agent used a tool before its checkpoint surely held the workspace" && line.fields?.conversation === lateId) warned.push(line.fields.afterMs)
    })
    let capturing = false, captured: ReturnType<typeof snapshots.beginRun> | undefined
    const original = snapshots.beginRun.bind(snapshots)
    const beginRun = mock.method(snapshots, "beginRun", async (id: string, folder: string, frozen?: () => void) => {
      capturing = true
      await holding
      if (failure) throw new Error("late checkpoint failed")
      captured = original(id, folder, frozen)
      return captured
    })
    try {
      const sentBefore: number = sent.length
      owner.submit(lateId, lateRequest, "late checkpoint")
      await until(() => capturing && sent.length === sentBefore + 1)
      assert.equal(owner.snapshot(lateId)?.requests[0].snapshots?.before, undefined, "the message goes while the capture holds nothing")
      assert.deepEqual(timeouts, [], "no diagnostic while the agent hasn't acted")
      for (const tool of ["Edit", "Bash"])
        owner.observe({ type: "live-update", id: lateId, update: { kind: "tool", id: randomUUID(), title: tool, name: tool, status: "in_progress", input: "{}" } })
      const missed = owner.snapshot(lateId)?.requests[0].snapshots?.before
      assert.ok(missed?.kind === "unavailable" && missed.timedOut === true, "the turn says at once that it has no checkpoint before it")
      assert.equal(timeouts.length, 1, "one diagnostic per turn, even when telemetry throws")
      assert.ok(Number.isFinite(timeouts[0]) && timeouts[0]! >= 0, "the diagnostic measures elapsed time")
      assert.deepEqual(timeouts, warned, "telemetry receives the same measured elapsed time as the host warning")
      writeFileSync(file, "the agent wrote before the delayed capture held the workspace")
      release()
      const reasonOf = () => { const before = owner.snapshot(lateId)?.requests[0].snapshots?.before; return before?.kind === "unavailable" ? before.reason : "" }
      await until(() => (failure ? reasonOf() === "late checkpoint failed" : /started a tool/.test(reasonOf())) && captures.size === 0)
      const late = owner.snapshot(lateId)?.requests[0].snapshots?.before
      assert.ok(late?.kind === "unavailable")
      assert.equal(late.timedOut, failure ? undefined : true, "a real capture failure keeps its own reason, while an unsafe late point retains the notice")
      finish(lateId, "late answer")
      await until(() => owner.snapshot(lateId)?.requests[0].snapshots?.after?.kind === (failure ? "unavailable" : "ready"))
      if (!failure) {
        // What was captured for it is no turn's, and says so: nothing could tell later that none will name it.
        const run = (await captured)?.id
        await until(() => unnamed(run))
        const after = owner.snapshot(lateId)?.requests[0].snapshots?.after
        assert.ok(after?.kind === "ready" && !unnamed(after.snapshot.id), "the checkpoint the turn did take is its own")
      }
      await assert.rejects(owner.previewRewind(lateId, lateRequest, "before"), failure ? /late checkpoint failed/ : /no workspace checkpoint at that point: The agent started a tool before the checkpoint/, "a rewind to before it refuses, and says why")
    } finally {
      unlog()
      beginRun.mock.restore()
      release()
    }
    console.log(failure ? "PASS: a failed late checkpoint replaces the notice with its actual stored failure reason" : "PASS: a turn goes beside its capture; an agent that acts before the capture holds the workspace leaves no before, and a rewind to it refuses")
  }
  // Each send says in the host log how long it waited at each step, whether or not anyone measures: one line, with no
  // wait on the capture, which goes beside it.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    const id = randomUUID(), request = randomUUID()
    /** The send's line, as `SendTiming.done` writes it. */
    const SendLine = z.object({
      conversation: z.string(), harness: z.string(), outcome: z.enum(["accepted", "submitted", "unsent"]),
      queuedMs: z.number(), checkpointMs: z.number(), submittedMs: z.number(), acceptedMs: z.null(),
    }).loose()
    const lines: z.infer<typeof SendLine>[] = []
    const unlog = followHostLog((line) => {
      if (line.scope === "live" && line.message === "a message's send ended" && line.fields?.request === request) lines.push(SendLine.parse(line.fields))
    })
    let release = () => {}
    const holding = new Promise<void>((resolve) => (release = resolve))
    const original = snapshots.beginRun.bind(snapshots)
    const beginRun = mock.method(snapshots, "beginRun", async (runId: string, folder: string, frozen?: () => void) => {
      await holding
      return original(runId, folder, frozen)
    })
    try {
      await owner.start("test", cwd, { conversationId: id })
      await until(() => owner.snapshot(id)?.session.status === "ready")
      owner.submit(id, request, "timed")
      await until(() => lines.length === 1)
      const [line] = lines
      assert.equal(line?.conversation, id)
      assert.equal(line?.harness, "test")
      assert.equal(line?.outcome, "submitted", "this driver hands its prompt over and says no more, so no harness said it took it")
      assert.ok(line.queuedMs >= 0 && line.checkpointMs >= 0 && line.submittedMs >= line.checkpointMs, "each step is said, in order")
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before, undefined, "the send ended while its capture still held nothing")
      release()
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.before !== undefined)
      finish(id, "timed")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after !== undefined && captures.size === 0)
      assert.equal(lines.length, 1, "one line per send")
    } finally {
      unlog()
      release()
      beginRun.mock.restore()
    }
    console.log("PASS: each send logs one line of its steps' waits, and none waits on its capture")
  }
} finally {
  await owner.stop()
  while (captures.size) await Promise.allSettled(captures)
  snapshots.close()
  await gitRunner.close()
  rmSync(root, { recursive: true, force: true })
}
