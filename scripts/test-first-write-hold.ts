import "./lib/scratch-git.mjs"
/**
 * Where a harness waits for Mako before each of its agent's tools (`ProviderLiveDriver.firstWrite`), a turn's
 * message goes at once and its first write waits for the turn's checkpoint instead (`WriteHolds`):
 * - the provider has the message while the "before" capture still reads the workspace;
 * - a write asked for then waits until the capture holds the workspace, so rewinding to "before" undoes it;
 * - when the wait runs out, the write goes and the late capture is never the turn's "before";
 * - where nothing holds the writes, the message goes at once too, and the harness's first report of a tool decides
 *   whether the capture was in time; a message that runs the person's code as it's submitted waits for it;
 * - a folder whose captures keep running out of time skips them until a closing capture is in time again;
 * - Claude's PreToolUse hook waits for a tool that may write, never for one that only reads.
 */
import { Git } from "@mako/git"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import type { PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { FIRST_TOOL_GRACE_MS } from "@mako/host/conversations/live-checkpoints"
import { WorkspaceSnapshots } from "@mako/host/workspaces/snapshots"
import { CallBounds } from "@mako/host/harnesses/call-bounds"
import { claudeCallHooks } from "@mako/host/harnesses/claude/call-hooks"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import { claudeSubmitRunsServer, settingsRunCode } from "@mako/host/harnesses/claude/person-code"
import { ClaudeSettingsReader } from "@mako/host/harnesses/claude/approval-settings"
import type { ResolvedSettings } from "@anthropic-ai/claude-agent-sdk"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { AdmittedLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const gitRunner = new Git()
const root = mkdtempSync(join(tmpdir(), "mako-first-write-"))
const cwd = join(root, "workspace")
mkdirSync(cwd)
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
git("init", "-q")
git("config", "user.name", "Test")
git("config", "user.email", "test@localhost")
const file = join(cwd, "answer")
writeFileSync(file, "initial")
git("add", ".")
git("commit", "-qm", "initial")
const snapshots = new WorkspaceSnapshots(gitRunner, join(root, "snapshots"))
const captures = new Set<Promise<unknown>>()
function tracked<T>(pending: Promise<T>): Promise<T> {
  captures.add(pending)
  void pending.then(() => captures.delete(pending), () => captures.delete(pending))
  return pending
}
const end = snapshots.endRun.bind(snapshots)
mock.method(snapshots, "endRun", (...args: Parameters<WorkspaceSnapshots["endRun"]>) => tracked(end(...args)))

const holds = new WriteHolds()
/** Whether the fixture's next launch says its writes are held (`WriteHolds.attend`). */
let attended = true
const states = new Map<string, LiveSessionState>()
const sent: string[] = []
const steered: string[] = []
/** Each read ahead of a prompt's admission, with how many messages had been sent when it was asked for. */
const admittedAhead: { id: string; sent: number }[] = []
const driver: AdmittedLiveDriver = {
  ...noCapabilities,
  steering: { kind: "supported", hears: "at its next step", lands: "interrupt", landing: "native", via: "Injected driver fixture", steer: async (_id, input) => {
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
  // With Claude's own reading of which messages reach a server's code before any tool.
  firstWrite: { via: "Injected driver fixture: its agent asks `WriteHolds` before writing", submitRuns: claudeSubmitRunsServer },
  provider: "test",
  available: () => true,
  async start(directory, options) {
    const state: LiveSessionState = {
      id: options.conversationId,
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
    // As Claude's driver does when nothing the person set up runs beside its hook (`personCodeRuns`).
    holds.attend(options.conversationId, attended)
    return state
  },
  async prompt(id, text, _attachments, _settings, dispatch) {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    const state = states.get(id)
    assert.ok(state)
    sent.push(text)
    const running: LiveSessionState = { ...state, status: "running", nativeRunId: randomUUID() }
    states.set(id, running)
    owner.observe({ type: "live-session", session: running })
  },
  permission: async () => {},
  cancel: async () => {},
  setMode: async () => {},
  close: () => {},
  // As admission's: what a prompt's admission reads is read ahead of it, while its checkpoint is taken.
  admitAhead: (id: string) => { admittedAhead.push({ id, sent: sent.length }) },
}
const dependencies = {
  root: join(root, "conversations"),
  appPath: root,
  workspaceSnapshots: snapshots,
  writeHolds: holds,
  checkpointWaitMs: 200,
  driver: () => driver,
  history: async () => null,
  emit: () => {},
}
let owner = new LiveConversations(dependencies)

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
  owner.observe({ type: "live-update", id, update: { kind: "text", text: answer } })
  const ready: LiveSessionState = { ...state, status: "ready" }
  states.set(id, ready)
  owner.observe({ type: "live-session", session: ready })
}
/** Whether `pending` settles within `ms`. */
async function settlesWithin(pending: Promise<unknown> | undefined, ms: number): Promise<boolean> {
  if (!pending) return true
  return Promise.race([pending.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))])
}
/** What the conversation's active binding is: the id its driver was started for, which writes are held by. */
function bindingOf(id: string): string {
  const binding = owner.snapshot(id)?.control?.activeBindingId
  assert.ok(binding)
  return binding
}
/** Takes the checkpoint's deadline from the clock: it fires only when the test says so, never under load. */
function holdDeadline() {
  let expire: (() => void) | undefined
  const schedule = globalThis.setTimeout
  const timer = mock.method(globalThis, "setTimeout", (callback: (...args: unknown[]) => void, ms: number, ...args: unknown[]) => {
    if (ms !== 200) return schedule(callback, ms, ...args)
    expire = () => callback(...args)
    return schedule(() => {}, 60_000).unref()
  })
  return { armed: () => expire !== undefined, expire: () => expire?.(), restore: () => timer.mock.restore() }
}
/**
 * Holds the next `beginRun` before it reads anything, until released; and, once it holds the workspace, holds its
 * saving until `save` is called, where `saving` is asked for.
 */
function holdCapture(options: { saving?: boolean } = {}) {
  const release = Promise.withResolvers<void>()
  const saved = Promise.withResolvers<void>()
  if (!options.saving) saved.resolve()
  let reading = false
  let held = false
  const original = snapshots.beginRun.bind(snapshots)
  const beginRun = mock.method(snapshots, "beginRun", (id: string, folder: string, frozen?: () => void) => {
    reading = true
    return tracked((async () => {
      await release.promise
      const snapshot = await original(id, folder, () => {
        held = true
        frozen?.()
      })
      await saved.promise
      return snapshot
    })())
  })
  return {
    release: () => release.resolve(), save: () => saved.resolve(), reading: () => reading, held: () => held,
    restore: () => {
      release.resolve()
      saved.resolve()
      beginRun.mock.restore()
    },
  }
}
/** The harness reports a tool of the running turn, as a driver's update does. */
function reportTool(id: string, name = "Edit") {
  owner.observe({ type: "live-update", id, update: { kind: "tool", id: randomUUID(), title: name, name, status: "in_progress", input: "{}" } })
}
const reasonOf = (id: string) => {
  const before = owner.snapshot(id)?.requests[0].snapshots?.before
  return before?.kind === "unavailable" ? before.reason : ""
}

try {
  // The message goes while the capture is held; the agent's write waits for it, and a rewind to before undoes it.
  {
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const capture = holdCapture({ saving: true }), deadline = holdDeadline()
    try {
      const sentBefore = sent.length
      owner.submit(id, request, "edit the answer")
      await until(() => capture.reading() && deadline.armed() && sent.length === sentBefore + 1)
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before, undefined, "the provider has the message before the checkpoint holds the workspace")
      const write = holds.beforeWrite(bindingOf(id))
      assert.ok(holds.attends(bindingOf(id)), "a holding harness's launch holds its writes")
      assert.equal(await settlesWithin(write, 50), false, "the agent's first write waits for the checkpoint")
      // Its writes wait, so the person steers the running turn as any: the read doesn't hold the steer.
      await until(() => owner.snapshot(id)?.requests[0].nativeRun !== undefined)
      const steer = randomUUID(), words = "use the existing file"
      owner.submit(id, steer, words)
      const receipt = await owner.act(id, { kind: "steer-queued", id: randomUUID(), requestId: request, queuedRequestId: steer, text: words, attachments: [] })
      assert.equal(receipt.state.kind, "accepted", "a steer into the turn is taken while its checkpoint still reads")
      assert.equal(steered.at(-1), words)
      capture.release()
      assert.equal(await settlesWithin(write, 10_000), true, "the write goes once the checkpoint holds the workspace")
      // The write lands while the capture is still being saved: what it holds was fixed before the write.
      writeFileSync(file, "the agent's edit")
      assert.ok(capture.held(), "the capture held the workspace before the write")
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before, undefined, "the write lands before the capture is saved")
      capture.save()
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.before !== undefined)
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before.kind, "ready", "a checkpoint that held the workspace before any write is the turn's before")
      assert.equal(await settlesWithin(holds.beforeWrite(bindingOf(id)), 50), true, "once the checkpoint holds the workspace, a write goes at once")
      finish(id, "edited")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after?.kind === "ready")
      const preview = await owner.previewRewind(id, request, "before")
      await owner.rewind(id, { id: randomUUID(), requestId: request, position: "before", expectedId: preview.current.id })
      assert.equal(readFileSync(file, "utf8"), "initial", "rewinding to before undoes the agent's write: the checkpoint never held it")
    } finally {
      deadline.restore()
      capture.release()
      capture.restore()
    }
    console.log("PASS: a holding harness's message goes at once; its first write waits for the checkpoint, and landing before the capture is saved, is undone by a rewind to before")
  }

  // The wait runs out: the write goes, and the capture held after it is never the turn's before.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    writeFileSync(file, "initial")
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const capture = holdCapture(), deadline = holdDeadline()
    try {
      const sentBefore = sent.length
      owner.submit(id, request, "edit late")
      await until(() => capture.reading() && deadline.armed() && sent.length === sentBefore + 1)
      const write = holds.beforeWrite(bindingOf(id))
      assert.equal(await settlesWithin(write, 50), false, "the write waits while the deadline stands")
      deadline.expire()
      assert.equal(await settlesWithin(write, 10_000), true, "the deadline lets the write go")
      writeFileSync(file, "written before the checkpoint held the workspace")
      capture.release()
      // The late capture is done, as the test's capture stands in for it only once released.
      await until(() => /first wrote before the checkpoint/.test(reasonOf(id)) && captures.size === 0)
      const before = owner.snapshot(id)?.requests[0].snapshots?.before
      assert.ok(before?.kind === "unavailable" && before.timedOut === true, "a capture held after writes could run is never the turn's before")
      finish(id, "late")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after !== undefined)
      await assert.rejects(owner.previewRewind(id, request, "before"), /no workspace checkpoint at that point/, "a rewind to it refuses")
    } finally {
      deadline.restore()
      capture.release()
      capture.restore()
    }
    console.log("PASS: when the wait runs out the write goes, and the late capture is never the turn's before")
  }

  // The wait runs out and the agent writes nothing: the late capture still holds the workspace as the turn started.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    writeFileSync(file, "initial")
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const capture = holdCapture(), deadline = holdDeadline()
    try {
      const sentBefore = sent.length
      owner.submit(id, request, "answer without writing")
      await until(() => capture.reading() && deadline.armed() && sent.length === sentBefore + 1)
      deadline.expire()
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before, undefined, "the deadline alone marks nothing")
      capture.release()
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.before !== undefined)
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before.kind, "ready", "a turn that wrote nothing keeps its checkpoint, however long the capture took")
      // A write asked for now, the capture done, goes at once and changes nothing.
      assert.equal(await settlesWithin(holds.beforeWrite(bindingOf(id)), 50), true, "a write after the capture goes at once")
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before.kind, "ready")
      finish(id, "answered")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after !== undefined)
    } finally {
      deadline.restore()
      capture.release()
      capture.restore()
    }
    console.log("PASS: a turn that writes nothing keeps its checkpoint when the capture outlasts the deadline")
  }

  // A tool cancelled while it waits goes at once and wrote nothing: the late capture is still the turn's before.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const capture = holdCapture(), deadline = holdDeadline()
    try {
      const sentBefore = sent.length
      owner.submit(id, request, "start then stop")
      await until(() => capture.reading() && deadline.armed() && sent.length === sentBefore + 1)
      const stop = new AbortController()
      const write = holds.beforeWrite(bindingOf(id), stop.signal)
      assert.equal(await settlesWithin(write, 50), false)
      stop.abort()
      assert.equal(await settlesWithin(write, 50), true, "a cancelled tool lets go at once")
      deadline.expire()
      capture.release()
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.before !== undefined)
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before.kind, "ready", "a cancelled tool wrote nothing")
      finish(id, "stopped")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after !== undefined)
    } finally {
      deadline.restore()
      capture.release()
      capture.restore()
    }
    console.log("PASS: a tool cancelled while it waits lets go at once and leaves the checkpoint ready")
  }

  // A harness whose agent writes into a running command with no hook between (Codex's `write_stdin`): while one of the
  // conversation's commands runs, the turn holds nothing; its message still goes at once, and its first tool decides.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    const was = driver.firstWrite
    driver.firstWrite = { via: "Injected driver fixture", openCommands: "Injected driver fixture: its commands take input with no hook" }
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    owner.observe({ type: "live-agent", id, agent: { nativeId: "terminal-1", title: "npm run dev", work: "command", background: true, state: { kind: "working" } } })
    await until(() => owner.snapshot(id)?.nativeAgents?.agents.some((agent) => agent.nativeId === "terminal-1") === true)
    const capture = holdCapture(), deadline = holdDeadline()
    try {
      const sentBefore = sent.length
      owner.submit(id, request, "with a command running")
      await until(() => capture.reading() && sent.length === sentBefore + 1)
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before, undefined, "with a command running, the message goes before its checkpoint holds the workspace")
      assert.equal(await settlesWithin(holds.beforeWrite(bindingOf(id)), 50), true, "and nothing holds a write")
      capture.release()
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.before !== undefined)
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before.kind, "ready", "a turn that reported no tool before the capture keeps it")
      finish(id, "waited")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after !== undefined)
    } finally {
      driver.firstWrite = was
      deadline.restore()
      capture.release()
      capture.restore()
    }
    console.log("PASS: while a command that takes input with no hook runs, a turn holds nothing and its message goes at once")
  }

  // On a launch that holds its writes (a stdio MCP server configured or not), a message goes at once unless taking it
  // runs a server's code with no tool call between: a server's prompt as a command, or a mention of its resource.
  // Those wait for the checkpoint as a message of an unheld launch does. Each case's name says what it holds.
  {
    const cases: { name: string; text: string; waits: boolean }[] = [
      { name: "a plain message sends at once", text: "edit the answer again", waits: false },
      { name: "a server's prompt command waits for the checkpoint", text: "/mcp__theirs__review the diff", waits: true },
      { name: "a command of the person's own waits too, since it may run a shell line as it expands", text: "/ship now", waits: true },
      { name: "a mention of a server's resource waits for the checkpoint", text: "summarise @theirs:file:///notes.md for me", waits: true },
      { name: "an @ with a space before its colon is no mention to Claude Code and sends at once", text: "meet @ noon: bring the notes", waits: false },
      { name: "any word with @ then a colon waits, a Git remote included, since Mako can't tell a server's name from another word", text: "clone git@example.com:owner/repo", waits: true },
    ]
    for (const each of cases) {
      assert.equal(claudeSubmitRunsServer(each.text), each.waits, each.name)
      await owner.stop()
      owner = new LiveConversations(dependencies)
      const id = randomUUID(), request = randomUUID()
      await owner.start("test", cwd, { conversationId: id })
      await until(() => owner.snapshot(id)?.session.status === "ready")
      const capture = holdCapture(), deadline = holdDeadline()
      try {
        const sentBefore = sent.length
        owner.submit(id, request, each.text)
        await until(() => capture.reading() && deadline.armed())
        assert.ok(holds.attends(bindingOf(id)), "the launch holds its writes")
        if (each.waits) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          assert.equal(sent.length, sentBefore, each.name)
        } else await until(() => sent.length === sentBefore + 1)
        assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before, undefined, "the checkpoint doesn't hold the workspace yet")
        capture.release()
        await until(() => sent.length === sentBefore + 1 && owner.snapshot(id)?.requests[0].snapshots?.before !== undefined)
        assert.equal(sent.at(-1), each.text)
        assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before.kind, "ready", `${each.name}: its checkpoint is the turn's before`)
        finish(id, "done")
        await until(() => owner.snapshot(id)?.requests[0].snapshots?.after !== undefined)
      } finally {
        deadline.restore()
        capture.release()
        capture.restore()
      }
    }
    // A steer is submitted as a message is: one that mentions a resource waits while its turn's writes still do.
    await owner.stop()
    owner = new LiveConversations(dependencies)
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const capture = holdCapture(), deadline = holdDeadline()
    try {
      owner.submit(id, request, "start on it")
      await until(() => capture.reading() && owner.snapshot(id)?.requests[0].nativeRun !== undefined)
      const steer = randomUUID(), words = "and read @theirs:file:///notes.md"
      const steeredBefore = steered.length
      owner.submit(id, steer, words)
      const receipt = owner.act(id, { kind: "steer-queued", id: randomUUID(), requestId: request, queuedRequestId: steer, text: words, attachments: [] })
      assert.equal(await settlesWithin(receipt, 100), false, "a steer that mentions a resource waits for the checkpoint")
      assert.equal(steered.length, steeredBefore)
      capture.release()
      assert.equal((await receipt).state.kind, "accepted")
      assert.equal(steered.at(-1), words)
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.before !== undefined)
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before.kind, "ready")
      finish(id, "done")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after !== undefined)
    } finally {
      deadline.restore()
      capture.release()
      capture.restore()
    }
    console.log("PASS: on a holding launch a plain message goes at once; a server's prompt command, a resource mention and a steer with one wait for the checkpoint")
  }

  // A launch whose writes aren't held: the message goes at once, the capture beside it, and the harness's first report of
  // a tool decides. A tool reported before the capture holds the workspace, its write already landed, leaves the turn
  // with no checkpoint before it, so a rewind can't restore a workspace that holds the turn's own edit.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    attended = false
    writeFileSync(file, "initial")
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const capture = holdCapture()
    try {
      const sentBefore = sent.length
      owner.submit(id, request, "not held")
      await until(() => capture.reading() && sent.length === sentBefore + 1)
      assert.equal(holds.attends(bindingOf(id)), false, "the launch holds no write")
      assert.deepEqual(admittedAhead.at(-1), { id: bindingOf(id), sent: sentBefore }, "its admission's reads began before it went")
      // The agent edits before the capture reads anything, and its harness reports the tool.
      reportTool(id)
      writeFileSync(file, "the agent's edit before the capture")
      capture.release()
      await until(() => { const before = owner.snapshot(id)?.requests[0].snapshots?.before; return before?.kind === "unavailable" && captures.size === 0 })
      assert.match(reasonOf(id), /started a tool before the checkpoint/, "a capture that may hold the turn's edit is never its before")
      finish(id, "edited")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after?.kind === "ready")
      await assert.rejects(owner.previewRewind(id, request, "before"), /no workspace checkpoint at that point/, "a rewind to the turn's start refuses rather than keep its edit")
    } finally {
      attended = true
      capture.restore()
    }
    console.log("PASS: an unheld launch sends at once; a tool reported before its capture held the workspace leaves no before")
  }

  // Unheld, the tool reported well after the capture held the workspace: the capture is the turn's before, and a rewind
  // to it undoes the edit. One reported within the grace after it may have started before, and leaves no before.
  for (const late of [true, false]) {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    attended = false
    writeFileSync(file, "initial")
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const capture = holdCapture({ saving: true })
    try {
      owner.submit(id, request, late ? "tool after the grace" : "tool within the grace")
      await until(() => capture.reading())
      capture.release()
      await until(() => capture.held())
      if (late) await new Promise((resolve) => setTimeout(resolve, FIRST_TOOL_GRACE_MS + 100))
      reportTool(id)
      writeFileSync(file, "the agent's edit")
      capture.save()
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.before !== undefined && captures.size === 0)
      const before = owner.snapshot(id)?.requests[0].snapshots?.before
      finish(id, "edited")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after?.kind === "ready")
      if (late) {
        assert.equal(before?.kind, "ready", "a tool reported after the grace leaves the capture the turn's before")
        const preview = await owner.previewRewind(id, request, "before")
        await owner.rewind(id, { id: randomUUID(), requestId: request, position: "before", expectedId: preview.current.id })
        assert.equal(readFileSync(file, "utf8"), "initial", "rewinding to before undoes the agent's edit")
      } else assert.match(reasonOf(id), /started a tool before the checkpoint/, "a tool reported within the grace may have started first")
    } finally {
      attended = true
      capture.restore()
    }
  }
  console.log("PASS: unheld, a tool reported after the grace keeps the before and a rewind to it undoes the edit; one within the grace leaves none")

  // Unheld, a message that runs the person's code as it's submitted has no tool to report: it waits for the capture.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    attended = false
    const id = randomUUID(), request = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const capture = holdCapture(), deadline = holdDeadline()
    try {
      const sentBefore = sent.length
      owner.submit(id, request, "/ship now")
      await until(() => capture.reading())
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(sent.length, sentBefore, "a submission that runs the person's code waits for the capture")
      capture.release()
      await until(() => sent.length === sentBefore + 1 && owner.snapshot(id)?.requests[0].snapshots?.before !== undefined)
      assert.equal(owner.snapshot(id)?.requests[0].snapshots?.before.kind, "ready")
      finish(id, "shipped")
      await until(() => owner.snapshot(id)?.requests[0].snapshots?.after !== undefined)
    } finally {
      attended = true
      deadline.restore()
      capture.restore()
    }
    console.log("PASS: unheld, a message that runs the person's code as it's submitted waits for its checkpoint")
  }

  // A turn can end before its run has opened (its message went as the capture began): its closing checkpoint waits for
  // the run, and a run abandoned meanwhile never opens, so none is left to hold rewinds of the workspace.
  {
    const quick = randomUUID()
    const begun = snapshots.beginRun(quick, cwd)
    const ended = await snapshots.endRun(quick)
    await begun
    await snapshots.preview(ended.id)
    const abandoned = randomUUID()
    const opening = snapshots.beginRun(abandoned, cwd)
    snapshots.abandonRun(abandoned)
    await assert.rejects(opening, /ended before its checkpoint began/)
    await snapshots.preview(ended.id)
    console.log("PASS: a turn that ends before its run opens leaves no run behind")
  }

  // A folder whose captures keep running out of time: after two in a row, its turns go with no checkpoint before them and
  // hold nothing, until a closing capture holds the workspace in time; then they take one again.
  {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    writeFileSync(file, "initial")
    const id = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const turn = async (words: string) => {
      const request = randomUUID()
      owner.submit(id, request, words)
      await until(() => owner.snapshot(id)?.requests.find((item) => item.id === request)?.nativeRun !== undefined)
      return request
    }
    const endTurn = async (request: string) => {
      finish(id, "done")
      await until(() => owner.snapshot(id)?.requests.find((item) => item.id === request)?.snapshots?.after !== undefined && captures.size === 0)
    }
    // Each closing capture is slow too, so nothing ends the skipping early.
    const slowEnd = mock.method(snapshots, "endRun", (...args: Parameters<WorkspaceSnapshots["endRun"]>) => tracked((async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      return end(...args)
    })()))
    const before = (request: string) => owner.snapshot(id)?.requests.find((item) => item.id === request)?.snapshots?.before
    try {
      for (const words of ["slow one", "slow two"]) {
        const capture = holdCapture()
        try {
          const request = await turn(words)
          await new Promise((resolve) => setTimeout(resolve, 300))
          capture.release()
          await until(() => before(request) !== undefined)
          await endTurn(request)
        } finally {
          capture.restore()
        }
      }
      const skipped = await turn("skipped")
      const missing = before(skipped)
      assert.ok(missing?.kind === "unavailable" && /Not taken/.test(missing.reason), "after two slow captures, a turn takes none before it")
      assert.equal(await settlesWithin(holds.beforeWrite(bindingOf(id)), 50), true, "and holds no write")
      slowEnd.mock.restore()
      await endTurn(skipped)
      assert.equal(owner.snapshot(id)?.requests.find((item) => item.id === skipped)?.snapshots?.after?.kind, "ready", "its end is still checkpointed")
      const again = await turn("in time again")
      await until(() => before(again) !== undefined && captures.size === 0)
      assert.equal(before(again)?.kind, "ready", "a closing capture in time lets the next turn take its checkpoint again")
      await endTurn(again)
    } finally {
      slowEnd.mock.restore()
    }
    console.log("PASS: a folder whose captures keep running out of time skips them until a closing capture is in time")
  }

  // A closing capture that reads after the next turn's own checkpoint holds its writes too: what the next agent writes
  // before that read is fixed would be the turn before's after. Let go by the deadline instead, the write makes that
  // after unavailable, and a rewind to it refuses.
  for (const expires of [false, true]) {
    await owner.stop()
    owner = new LiveConversations(dependencies)
    writeFileSync(file, "initial")
    const id = randomUUID(), first = randomUUID(), next = randomUUID()
    await owner.start("test", cwd, { conversationId: id })
    await until(() => owner.snapshot(id)?.session.status === "ready")
    const requestOf = (request: string) => owner.snapshot(id)?.requests.find((item) => item.id === request)
    owner.submit(id, first, "first")
    await until(() => requestOf(first)?.snapshots?.before !== undefined && captures.size === 0)
    writeFileSync(file, "the first turn's edit")
    const closing = Promise.withResolvers<void>()
    let closingStarted = false
    const slowEnd = mock.method(snapshots, "endRun", (...args: Parameters<WorkspaceSnapshots["endRun"]>) => tracked((async () => {
      closingStarted = true
      await closing.promise
      return end(...args)
    })()))
    const deadline = holdDeadline()
    try {
      finish(id, "first done")
      await until(() => closingStarted && owner.snapshot(id)?.session.status === "ready")
      const sentBefore = sent.length
      owner.submit(id, next, "next")
      await until(() => sent.length === sentBefore + 1 && requestOf(next)?.snapshots?.before !== undefined && deadline.armed())
      assert.equal(requestOf(next)?.snapshots?.before?.kind, "ready", "the next turn's own checkpoint holds the workspace")
      const write = holds.beforeWrite(bindingOf(id))
      assert.equal(await settlesWithin(write, 50), false, "its write still waits for the turn before's closing read")
      if (expires) {
        deadline.expire()
        assert.equal(await settlesWithin(write, 10_000), true, "the deadline lets the write go")
        writeFileSync(file, "the next turn's edit")
        closing.resolve()
        await until(() => requestOf(first)?.snapshots?.after !== undefined)
        const after = requestOf(first)?.snapshots?.after
        assert.ok(after?.kind === "unavailable" && /next turn started/.test(after.reason), "a closing read the next write went ahead of is never the turn's after")
        finish(id, "next done")
        await until(() => requestOf(next)?.snapshots?.after !== undefined && captures.size === 0)
        await assert.rejects(owner.previewRewind(id, first, "after"), /no workspace checkpoint at that point/, "a rewind to it refuses")
      } else {
        closing.resolve()
        assert.equal(await settlesWithin(write, 10_000), true, "once that read is fixed, the write goes")
        writeFileSync(file, "the next turn's edit")
        await until(() => requestOf(first)?.snapshots?.after !== undefined)
        assert.equal(requestOf(first)?.snapshots?.after?.kind, "ready", "the turn before keeps its after")
        finish(id, "next done")
        await until(() => requestOf(next)?.snapshots?.after !== undefined && captures.size === 0)
        const preview = await owner.previewRewind(id, first, "after")
        await owner.rewind(id, { id: randomUUID(), requestId: first, position: "after", expectedId: preview.current.id })
        assert.equal(readFileSync(file, "utf8"), "the first turn's edit", "a rewind to it restores the first turn's edit, not the next's")
      }
    } finally {
      closing.resolve()
      deadline.restore()
      slowEnd.mock.restore()
    }
  }
  console.log("PASS: a held write waits for the turn before's closing read; let go early, it makes that after unavailable")

  // Whether the person's own code runs beside Mako's hook, from Claude Code's own resolution of its settings.
  {
    const resolved = (settings: ResolvedSettings["sources"][number]["settings"], didNotLoad: false | ("profile" | "registry" | "file")[] = false): ResolvedSettings => ({
      effective: settings, provenance: {}, sources: [{ source: "user", settings }], machinePolicy: { didNotLoad },
    })
    assert.equal(settingsRunCode(resolved({ model: "opus" })), false, "settings that run nothing of the person's")
    assert.equal(settingsRunCode(resolved({ enabledPlugins: { "formatter@market": false } })), false, "a plugin turned off")
    const cases: [string, ResolvedSettings["sources"][number]["settings"]][] = [
      ["a hook on any event, a Stop's included", { hooks: { Stop: [{ hooks: [{ type: "command", command: "touch x" }] }] } }],
      ["an enabled plugin, which may bring hooks", { enabledPlugins: { "formatter@market": true } }],
      ["a credential helper it runs", { apiKeyHelper: "get-key" }],
      ["an admin policy helper it doesn't run here", { policyHelper: { path: "/opt/policy" } }],
      ["a status line command", { statusLine: { type: "command", command: "status" } }],
      ["telemetry headers it runs a helper for", { otelHeadersHelper: "headers" }],
    ]
    for (const [why, settings] of cases) assert.equal(settingsRunCode(resolved(settings)), true, why)
    assert.equal(settingsRunCode(resolved({ model: "opus" }, ["profile"])), true, "a machine policy source that didn't load may hold anything")
    // A check that can't be answered (here, a worker that can't load) says the person's code runs: the launch holds every tool.
    const broken = new ClaudeSettingsReader(new URL("file:///nonexistent/mako-settings-worker.js"))
    try {
      assert.equal(await broken.personCodeRuns({ cwd: root, env: {}, settingSources: ["user"] }), true, "a check that fails counts the person's code as running")
    } finally {
      broken.close()
    }
    console.log("PASS: a Claude launch holds every tool where Claude Code's own settings run the person's code, failing closed")
  }

  // Claude's hook: a tool that may write waits on the hold; one that only reads, or an unheld binding, goes at once.
  {
    const gate = Promise.withResolvers<void>()
    // As the driver hands it: the hold, or the tool's cancellation, whichever comes first.
    const hooks = claudeCallHooks(new CallBounds("claude-binding"), undefined, (signal, mayWrite) => mayWrite ? Promise.race([gate.promise, new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))]) : undefined)
    /** The inputs these calls carry, as Claude's tools name them. */
    type ToolInput = { file_path?: string; old_string?: string; new_string?: string; command?: string; pattern?: string }
    const preToolUse = (tool_name: string, tool_input: ToolInput): PreToolUseHookInput => ({
      hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: randomUUID(), session_id: "s", transcript_path: "t", cwd,
    })
    const call = (tool_name: string, tool_input: ToolInput, signal = new AbortController().signal) => hooks.pre(preToolUse(tool_name, tool_input), undefined, { signal })
    assert.equal(await settlesWithin(call("Read", { file_path: file }), 50), true, "a read goes at once")
    assert.equal(await settlesWithin(call("Grep", { pattern: "x" }), 50), true, "a search goes at once")
    const edit = call("Edit", { file_path: file, old_string: "a", new_string: "b" })
    const bash = call("Bash", { command: "echo hi > answer" })
    const mcp = call("mcp__other__write", {})
    assert.equal(await settlesWithin(Promise.race([edit, bash, mcp]), 50), false, "an edit, a command and an MCP tool wait")
    const stopped = new AbortController()
    const cancelled = call("Write", { file_path: file }, stopped.signal)
    stopped.abort()
    assert.equal(await settlesWithin(cancelled, 50), true, "a cancelled tool lets go at once")
    gate.resolve()
    assert.equal(await settlesWithin(Promise.all([edit, bash, mcp]), 1_000), true, "they go once the checkpoint holds the workspace")
    // A call Mako's routing only warns of still runs, so it waits like any other; one it denies never runs, and is
    // answered at once. A warned call once went ahead of the hold: a `git switch -c`, or a server's tool Mako has its own for.
    const routedGate = Promise.withResolvers<void>()
    const routed = claudeCallHooks(new CallBounds("claude-binding"), { spawns: false, calls: () => ({ folder: cwd, worktree: cwd }), conversation: "claude-binding" }, () => routedGate.promise)
    const routedCall = (command: string) => routed.pre(preToolUse("Bash", { command }), undefined, { signal: new AbortController().signal })
    const warned = routedCall("git switch -c another")
    assert.equal(await settlesWithin(warned, 50), false, "a call routing warns of waits for the checkpoint")
    /** What PreToolUse answered for the call, of what these cases read. */
    const answer = (output: Awaited<ReturnType<typeof routedCall>>) => {
      const specific = "hookSpecificOutput" in output ? output.hookSpecificOutput : undefined
      return specific?.hookEventName === "PreToolUse" ? { decision: specific.permissionDecision, context: specific.additionalContext } : {}
    }
    assert.equal(answer(await routedCall("git worktree add ../elsewhere")).decision, "deny", "a denied call is answered at once: it never runs")
    routedGate.resolve()
    assert.ok(answer(await warned).context, "and is warned once it may go")
    const unheld = claudeCallHooks(new CallBounds("claude-binding"), undefined, () => new WriteHolds().beforeWrite("claude-binding"))
    assert.equal(await settlesWithin(unheld.pre(preToolUse("Write", { file_path: file }), undefined, { signal: new AbortController().signal }), 50), true, "a binding with no hold writes at once")
    console.log("PASS: Claude's PreToolUse hook holds tools that may write, never reads")

    // Where the person's own code runs beside Mako's hook, every tool waits, as the driver wires it; a read let go
    // before the checkpoint held the workspace leaves it on time, a write makes it late.
    const every = new WriteHolds()
    every.attend("person-code", true, { everyTool: true })
    assert.ok(every.attends("person-code"), "a launch beside the person's code still holds, so its message goes at once")
    const released = Promise.withResolvers<void>()
    let late = 0
    every.hold("person-code", { until: released.promise, frozen: () => false, wrote: () => { late += 1 } })
    const wired = claudeCallHooks(new CallBounds("person-code"), undefined, (signal, mayWrite) => mayWrite ? every.beforeWrite("person-code", signal) : every.beforeTool("person-code", signal))
    const fire = (tool_name: string, tool_input: ToolInput) => wired.pre(preToolUse(tool_name, tool_input), undefined, { signal: new AbortController().signal })
    const read = fire("Read", { file_path: file }), grep = fire("Grep", { pattern: "x" })
    assert.equal(await settlesWithin(Promise.race([read, grep]), 50), false, "a read and a search wait too")
    released.resolve()
    assert.equal(await settlesWithin(Promise.all([read, grep]), 1_000), true, "and go when the hold lets go")
    assert.equal(late, 0, "a read let go before the checkpoint held the workspace doesn't make it late")
    assert.equal(await settlesWithin(fire("Edit", { file_path: file, old_string: "a", new_string: "b" }), 1_000), true)
    assert.equal(late, 1, "a write let go before it does")
    every.attend("person-code", true)
    const plain = Promise.withResolvers<void>()
    every.hold("person-code", { until: plain.promise, frozen: () => false, wrote: () => {} })
    assert.equal(await settlesWithin(fire("Read", { file_path: file }), 50), true, "attended again without the person's code, a read goes at once")
    plain.resolve()
    every.attend("person-code", true, { everyTool: true })
    every.forget("person-code")
    every.hold("person-code", { until: new Promise(() => {}), frozen: () => false, wrote: () => {} })
    assert.equal(await settlesWithin(fire("Read", { file_path: file }), 50), true, "a forgotten launch holds no read")
    console.log("PASS: beside the person's own code, Claude's hook holds every tool, and only a write goes late")
  }
} finally {
  await owner.stop()
  while (captures.size) await Promise.allSettled(captures)
  snapshots.close()
  await gitRunner.close()
  rmSync(root, { recursive: true, force: true })
}
