import { Git } from "@mako/git"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { mock } from "node:test"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { WorkspaceMoves } from "@mako/host/workspaces/moves"
import { moveSource } from "@mako/host/workspaces/thread-worktree-moves"
import { ThreadStore } from "@mako/host/threads/store"
import { MoveIdSchema, RuntimeIdSchema } from "@mako/host/contracts/thread-execution"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { WorkspaceSnapshots } from "@mako/host/workspaces/snapshots"
import type { ProviderLiveDriver, ProviderStartOptions } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ResumeVerdict } from "@mako/host/contracts/conversation-control"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const gitRunner = new Git()

/**
 * A conversation moves to another folder under its own native session when
 * its harness declares it goes on there: the provider sleeps, the folder
 * changes, and the next message resumes the same session in the new folder.
 * Mid-turn, or while Mako still checkpoints the turn that ended, it waits;
 * without the declaration nothing changes and the caller forks.
 */

async function until(check: () => boolean) {
  const deadline = Date.now() + 5000
  while (!check() && Date.now() < deadline) await delay(5)
  assert.ok(check(), "Expected lifecycle transition")
}

const root = mkdtempSync(join(tmpdir(), "mako-conversation-relocate-"))
const main = join(root, "main")
const worktree = join(root, "worktree")
mkdirSync(main)
mkdirSync(worktree)

/** Snapshots whose end-of-turn checkpoint waits until `release`, as a large workspace's does. */
class HeldSnapshots extends WorkspaceSnapshots {
  private held = Promise.withResolvers<void>()
  release(): void { this.held.resolve() }
  override async endRun(requestId: string) {
    await this.held.promise
    return super.endRun(requestId)
  }
}

/** The Fins a move of their Apex carries (`Agents.carried`): they report through the account, so they go with it. */
const carriedFins = new Set<string>()

function fixture(provider: string, elsewhere: boolean, refuses?: string, projectFolderOfRemoved?: (cwd: string) => string | undefined, workspaceSnapshots?: WorkspaceSnapshots, hooks: { saveAgainMs?: number; children?: () => readonly NativeAgent[]; settled?: (id: string) => void; threads?: ThreadStore; backgroundStop?: ProviderLiveDriver["backgroundStop"]; verdict?: () => ResumeVerdict } = {}) {
  const settled: string[] = []
  const starts: { cwd: string; options: ProviderStartOptions }[] = []
  let closes = 0
  let owner: LiveConversations | undefined
  let running = false
  const state = (cwd: string, id: string): LiveSessionState => ({ id, nativeId: `native-${provider}`, nativePath: join(root, `${provider}.jsonl`), harness: provider, cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] })
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    resume: fixtureResume(elsewhere ? { elsewhere: { via: "fixture", verified: "fixture" } } : {}),
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: hooks.backgroundStop ?? { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider, available: () => true,
    start: async (cwd, options) => {
      starts.push({ cwd, options })
      if (cwd === refuses && options.resume) throw new Error(`Path not found: ${cwd}`)
      if (!existsSync(cwd)) throw new Error(`The folder ${cwd} no longer exists. Open this in a folder that exists.`)
      return state(cwd, options.conversationId)
    },
    prompt: async (id, _text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      const cwd = starts.at(-1)!.cwd
      owner!.observe({ type: "live-session", session: { ...state(cwd, id), status: "running" } })
      if (!running) owner!.observe({ type: "live-session", session: state(cwd, id) })
    },
    permission: async () => {}, cancel: async () => {}, setMode: async () => {},
    close: async () => { closes += 1 },
  }
  owner = new LiveConversations({
    root: join(root, `journals-${provider}`), appPath: root, driver: () => driver,
    history: async () => null, emit() {}, providerIdleMs: 60_000, providerWarmLimit: 10,
    checkpoint: async () => "checkpoint",
    resumeVerdict: async () => hooks.verdict?.() ?? { kind: "resumable", record: "same" },
    projectFolderOfRemoved, workspaceSnapshots,
    threads: hooks.threads, saveAgainMs: hooks.saveAgainMs,
    agents: hooks.children ? () => ({
      roster: hooks.children!, stopChild: async () => false, settled() {}, leadsFins: () => true, carried: (child: string) => carriedFins.has(child),
      frontDoor: () => [], ruleLines: () => ({}),
    }) : undefined,
    settled: (id) => { settled.push(id); hooks.settled?.(id) },
  })
  return { owner, starts, settled, closes: () => closes, hold: (value: boolean) => { running = value } }
}

const owners: LiveConversations[] = []
try {
  const moving = fixture("goes-elsewhere", true)
  owners.push(moving.owner)
  const id = randomUUID()
  await moving.owner.start("goes-elsewhere", main, { conversationId: id })
  moving.hold(true)
  moving.owner.submit(id, randomUUID(), "a turn still running")
  await until(() => moving.owner.snapshot(id)?.session.status === "running")
  assert.deepEqual(moving.owner.relocation(id), { kind: "wait", reason: "is running a turn" }, "a running turn doesn't move yet")
  assert.equal(await moving.owner.relocate(id, worktree), undefined)
  moving.owner.observe({ type: "live-session", session: { ...moving.owner.session(id)!, status: "ready" } })
  moving.hold(false)
  await until(() => moving.owner.snapshot(id)?.requests[0]?.status === "completed" && moving.owner.lifecycleWork().length === 0)
  await delay(10)

  assert.deepEqual(moving.owner.relocation(id), { kind: "now" })
  const nowhere = join(root, "nowhere")
  assert.deepEqual([await moving.owner.relocate(id, nowhere), moving.owner.session(id)?.cwd, moving.closes()], [undefined, main, 0], "a folder that isn't there is no place to go on in, so it stays as it is")
  assert.equal(await moving.owner.relocate(id, worktree), main, "it returns the folder it left")
  assert.equal(moving.closes(), 1, "the provider sleeps before the folder changes")
  assert.equal(moving.owner.session(id)?.cwd, worktree)
  assert.equal(moving.owner.session(id)?.connection, "hibernated")
  assert.equal(await moving.owner.relocate(id, worktree), worktree, "moving it again where it is changes nothing")
  assert.equal(moving.closes(), 1)

  assert.equal(await moving.owner.resumeMoved(id, main), undefined, "the move is proved before anyone writes")
  const woke = moving.starts.at(-1)!
  assert.equal(moving.starts.length, 2)
  assert.equal(woke.cwd, worktree, "the session resumes in the new folder")
  assert.equal(woke.options.resume, "native-goes-elsewhere", "under the same native session")
  assert.equal(woke.options.conversationId, moving.owner.snapshot(id)?.control?.activeBindingId)
  assert.equal(moving.owner.session(id)?.connection, "connected")
  assert.equal(moving.owner.snapshot(id)?.requests.length, 1, "proving it sends nothing")
  moving.owner.submit(id, randomUUID(), "the next message")
  await until(() => moving.owner.snapshot(id)?.requests[1]?.status === "completed")
  assert.equal(moving.starts.length, 2, "the next message goes to the session already resumed there")

  // Independent Fins own their providers and folders. Pausing this provider for a local checkout move must not stop them.
  const store = new ThreadStore(join(root, "local-move-children.sqlite"))
  let pending: WorkspaceMoves | undefined
  let children: readonly NativeAgent[] = []
  const withFins = fixture("apex-with-fins", true, undefined, undefined, undefined, {
    threads: store, children: () => children, settled: (id) => pending?.settled(id),
    backgroundStop: { kind: "ends-on-stop", how: "Injected provider work can outlive its turn" },
  })
  owners.push(withFins.owner)
  try {
    const apex = randomUUID()
    await withFins.owner.start("apex-with-fins", main, { conversationId: apex })
    withFins.owner.submit(apex, randomUUID(), "seed the provider's resume record")
    await until(() => withFins.owner.snapshot(apex)?.requests[0]?.status === "completed" && withFins.owner.lifecycleWork().length === 0)
    const thread = store.journalPlacement(apex)!.thread
    const child: NativeAgent = {
      nativeId: "independent-fin", title: "Independent Fin", bindingId: "children", provider: "mako", observedAt: Date.now(),
      child: { thread: randomUUID(), origin: "started" }, state: { kind: "working" },
    }
    children = [child]
    withFins.owner.childrenChanged(apex)
    assert.deepEqual(withFins.owner.relocation(apex), { kind: "now" }, "an independent working Fin cannot pin its Apex to the main checkout")
    assert.match(withFins.owner.moves.blockers(thread).join("; "), /leads Fins that haven't ended, which a move would leave behind/, "cloud departure keeps the wider child barrier")
    children = [{ ...child, state: { kind: "waiting" } }]
    withFins.owner.childrenChanged(apex)
    assert.deepEqual(withFins.owner.relocation(apex), { kind: "now" }, "an independent Fin waiting for input also outlives its Apex's provider")

    const failures: string[] = []
    let moves = 0, finished = false
    pending = new WorkspaceMoves({
      file: join(root, "approved-move-policy.json"), source: (id) => moveSource(withFins.owner, id), companions: () => [],
      place: async () => ({ project: main, changed: 0 }), announce() {}, failed: (_id, message) => void failures.push(message),
      move: async (id) => {
        moves++
        assert.equal(await withFins.owner.relocate(id, worktree), main)
        assert.equal(await withFins.owner.resumeMoved(id, main), undefined)
        finished = true
        return id
      }, follow: async () => {},
    })
    withFins.hold(true)
    withFins.owner.submit(apex, randomUUID(), "ask to move during this turn")
    await until(() => withFins.owner.session(apex)?.status === "running")
    const binding = withFins.owner.snapshot(apex)!.control!.activeBindingId!
    withFins.owner.observe({ type: "live-agent", id: binding, agent: { nativeId: "owned-subagent", title: "Provider subagent", state: { kind: "working" } } })
    assert.ok(withFins.owner.snapshot(apex)!.nativeAgents!.agents.some((agent) => agent.nativeId === "owned-subagent" && agent.state.kind === "working"), "the genuine provider-owned blocker was observed")
    await pending.ask(apex)
    const request = pending.state().requests[0]!.id
    pending.answer(request, "allow")
    assert.equal(moves, 0, "approval does not move a running turn")
    withFins.owner.observe({ type: "live-session", session: { ...withFins.owner.session(apex)!, status: "ready" } })
    withFins.hold(false)
    await until(() => {
      const held = withFins.owner.relocation(apex)
      return held.kind === "wait" && held.reason === "has subagents running"
    })
    assert.deepEqual(withFins.owner.relocation(apex), { kind: "wait", reason: "has subagents running" }, "provider-owned work still prevents a local move")
    assert.match(pending.state().requests[0]!.waiting ?? "", /has subagents running/)
    pending.answer(request, "allow")
    assert.equal(moves, 0, "reconsidering the same allowed request does not bypass its provider hold")
    withFins.owner.observe({ type: "live-agent", id: binding, agent: { nativeId: "owned-subagent", title: "Provider subagent", state: { kind: "completed" } } })
    await until(() => finished)
    pending.answer(request, "allow")
    pending.settled(apex)
    assert.equal(moves, 1, "the original approval executes once after the actual service's settling callback")
    assert.equal(pending.state().requests.length, 0)
    assert.deepEqual(failures, [])
    assert.equal(withFins.owner.session(apex)?.cwd, worktree)
    assert.equal(withFins.starts.at(-1)!.options.resume, "native-apex-with-fins")
    assert.equal(children[0]!.state.kind, "waiting", "the independent Fin is neither canceled nor resumed by the Apex's local move")
    assert.match(withFins.owner.moves.blockers(thread).join("; "), /leads Fins that haven't ended, which a move would leave behind/, "local relocation did not weaken cloud release")
    // A Thread its account already continued elsewhere is given up with its own work alone weighed: a Fin that sits
    // open never goes quiet by itself, and waited for, it held that release for ever. A move asked here still waits.
    assert.deepEqual(withFins.owner.moves.blockers(thread, "provider"), [], "an open Fin is no work of its Apex's own provider")
    assert.deepEqual(await withFins.owner.moves.settledBlockers(thread, { waitMs: 0 }, "provider"), [])
    const actor = store.person()
    const target = { kind: "cloud" as const, runtime: RuntimeIdSchema.parse(randomUUID()) }
    const asked = MoveIdSchema.parse(randomUUID())
    withFins.owner.moves.begin({ move: asked, thread, target, actor })
    await assert.rejects(withFins.owner.moves.release({ operationId: randomUUID(), move: asked, actor }), /leads Fins that haven't ended/, "a move asked here isn't released over an open Fin")
    withFins.owner.moves.cancel({ operationId: randomUUID(), move: asked, actor })
    const joined = MoveIdSchema.parse(randomUUID())
    withFins.owner.moves.begin({ move: joined, thread, target, actor })
    const handoff = await withFins.owner.moves.release({ operationId: randomUUID(), move: joined, actor }, "provider")
    assert.equal(handoff.move, joined, "a continue joined is released with the Fin still open")
    assert.equal(store.execution(store.journalPlacement(apex)!.session)?.state, "in-transit", "nothing runs it here from then")
    assert.equal(children[0]!.state.kind, "waiting", "and the Fin it left is as it was")
    // Coming back, one that was in the main checkout goes on in its new worktree before the Thread is claimed here.
    const beside = `${worktree}-beside`
    mkdirSync(beside)
    assert.deepEqual([await withFins.owner.relocate(apex, beside), withFins.owner.session(apex)?.cwd], [worktree, beside], "its folder here changes while it's away, starting nothing")
    assert.equal(await withFins.owner.relocate(apex, worktree), beside)
    withFins.owner.moves.reclaim({ operationId: randomUUID(), refusal: { move: joined, by: target, reason: "taken back for the rest of this check" }, actor })
    // The barrier reads the Fins from their engine, never the roster this conversation holds: only a Thread's newest
    // Session hears its Fins move, so a copy can keep one that ended long ago at work.
    children = [{ ...child, state: { kind: "completed" } }]
    assert.equal(withFins.owner.snapshot(apex)!.nativeAgents!.agents.find((agent) => agent.child)?.state.kind, "waiting", "this conversation wasn't told its Fin ended")
    assert.deepEqual(withFins.owner.moves.blockers(thread), [], "the Fin ended, as its engine says: nothing holds the Thread")
    children = [{ ...child, state: { kind: "waiting" } }]
    assert.match(withFins.owner.moves.blockers(thread).join("; "), /leads Fins that haven't ended/)
    // A Fin whose reports reach its Apex through the account goes with the move (`carriedTree`), at work or not: it
    // holds nothing. Before, the plan let such an Apex go and this barrier kept it all the same.
    children = [{ ...child, state: { kind: "working" } }]
    carriedFins.add(child.child!.thread)
    assert.deepEqual(withFins.owner.moves.blockers(thread), [], "a Fin the move carries, at work, holds nothing")
    carriedFins.clear()
    assert.match(withFins.owner.moves.blockers(thread).join("; "), /leads Fins that haven't ended/, "one it doesn't carry still holds the Thread")
    console.log("Conversation relocate: independent working/waiting Fins survive one approved after-turn local move; genuine provider subagents still hold it, and cloud release still waits")
  } finally {
    await withFins.owner.stop()
    owners.splice(owners.indexOf(withFins.owner), 1)
    store.close()
  }

  const refusing = fixture("refuses-elsewhere", true, worktree)
  owners.push(refusing.owner)
  const refused = randomUUID()
  await refusing.owner.start("refuses-elsewhere", main, { conversationId: refused })
  refusing.owner.submit(refused, randomUUID(), "seed")
  await until(() => refusing.owner.snapshot(refused)?.requests[0]?.status === "completed" && refusing.owner.lifecycleWork().length === 0)
  await delay(10)
  assert.equal(await refusing.owner.relocate(refused, worktree), main)
  assert.match(await refusing.owner.resumeMoved(refused, main) ?? "", /Path not found/, "a harness that no longer goes on there is found out during the move")
  const restored = refusing.owner.session(refused)!
  assert.deepEqual([restored.cwd, restored.connection, restored.status, restored.error], [main, "hibernated", "ready", undefined], "it goes back to its own folder, asleep as it was")
  assert.equal(refusing.owner.snapshot(refused)?.requests.every((request) => request.status === "completed"), true, "no request fails with it")
  refusing.owner.submit(refused, randomUUID(), "still usable where it was")
  await until(() => refusing.owner.snapshot(refused)?.requests[1]?.status === "completed")
  assert.equal(refusing.starts.at(-1)!.cwd, main, "and resumes in its own folder")

  // Whether another process has the session open couldn't be checked yet (Windows before it could ask): that says
  // nothing against the new folder, so the move stands and the next message checks again, with no fork.
  let checked = false
  const waiting = fixture("checks-later", true, undefined, undefined, undefined, {
    verdict: () => checked ? { kind: "resumable", record: "same" } : { kind: "unavailable", retry: true, reason: "Whether another process has this session open could not be checked." },
  })
  owners.push(waiting.owner)
  const checkLater = randomUUID()
  await waiting.owner.start("checks-later", main, { conversationId: checkLater })
  waiting.owner.submit(checkLater, randomUUID(), "seed")
  await until(() => waiting.owner.snapshot(checkLater)?.requests[0]?.status === "completed" && waiting.owner.lifecycleWork().length === 0)
  await delay(10)
  assert.equal(await waiting.owner.relocate(checkLater, worktree), main)
  assert.equal(await waiting.owner.resumeMoved(checkLater, main), undefined, "a check that couldn't finish yet doesn't refuse the move")
  const moved = waiting.owner.session(checkLater)!
  assert.deepEqual([moved.cwd, moved.connection, moved.status, moved.error], [worktree, "hibernated", "ready", undefined], "it stays in its new folder, asleep, with nothing shown against it")
  checked = true
  waiting.owner.submit(checkLater, randomUUID(), "goes on once the check can finish")
  await until(() => waiting.owner.snapshot(checkLater)?.requests[1]?.status === "completed")
  assert.equal(waiting.starts.at(-1)!.cwd, worktree, "and its next message resumes it there")

  const staying = fixture("stays-put", false)
  owners.push(staying.owner)
  const other = randomUUID()
  await staying.owner.start("stays-put", main, { conversationId: other })
  staying.owner.submit(other, randomUUID(), "seed")
  await until(() => staying.owner.snapshot(other)?.requests[0]?.status === "completed" && staying.owner.lifecycleWork().length === 0)
  assert.equal(staying.owner.relocation(other).kind, "never", "a harness that doesn't declare it forks instead")
  assert.equal(await staying.owner.relocate(other, worktree), undefined)
  assert.equal(staying.owner.session(other)?.cwd, main)
  assert.equal(staying.owner.session(other)?.connection, "connected")
  assert.equal(staying.closes(), 0)

  // One the person closed doesn't move by itself; a Thread coming back from the cloud takes it along, so it opens there.
  for (const [host, id, goes] of [[waiting, checkLater, true], [staying, other, false]] as const) {
    await host.owner.close(id)
    const from = host.owner.session(id)?.cwd
    const beside = join(root, "beside-closed")
    mkdirSync(beside, { recursive: true })
    assert.equal(await host.owner.relocate(id, beside), undefined)
    assert.equal(await host.owner.relocate(id, beside, { closed: true }), goes ? from : undefined)
    assert.deepEqual([host.owner.session(id)?.cwd, host.owner.session(id)?.status], [goes ? beside : from, "closed"])
  }

  // The move is asked for as the turn ends, while Mako still checkpoints the workspace.
  const held = new HeldSnapshots(gitRunner, join(root, "held-snapshots"))
  const saving = new ThreadStore(join(root, "saving.sqlite"))
  const finishing = fixture("finishing", true, undefined, undefined, held, { threads: saving })
  owners.push(finishing.owner)
  const ending = randomUUID()
  await finishing.owner.start("finishing", main, { conversationId: ending })
  finishing.owner.submit(ending, randomUUID(), "a turn whose checkpoint is slow")
  await until(() => finishing.owner.snapshot(ending)?.requests[0]?.status === "completed")
  assert.deepEqual(finishing.owner.relocation(ending), { kind: "wait", reason: "is saving or rewinding its workspace" }, "the turn ended but its checkpoint hasn't")
  assert.equal(await finishing.owner.relocate(ending, worktree), undefined, "so it doesn't move yet")
  const waited = finishing.owner.relocationWithin(ending, 5000)
  const leaving = saving.journalPlacement(ending)!.thread
  assert.match((await finishing.owner.moves.settledBlockers(leaving, { waitMs: 0, pauseBy: Date.now() })).join(), /saving/, "a shutdown deadline still wins")
  const draining = finishing.owner.moves.settledBlockers(leaving, { waitMs: 0, pauseBy: Date.now() + 5000 })
  const told = finishing.settled.length
  held.release()
  assert.deepEqual(await draining, [], "the save can complete after the provider grace expires")
  assert.deepEqual(await waited, { kind: "now" }, "a move waiting on it goes ahead once the checkpoint lands")
  assert.ok(finishing.settled.length > told && finishing.settled.every((settled) => settled === ending), "and the host hears the conversation settled, so an agent's move can go")
  assert.deepEqual(await finishing.owner.relocationWithin(ending, 0), { kind: "now" })

  // A quick turn ends before its frozen baseline is published. Even a failed closing pack must be
  // recorded against that baseline before a move can release the journal.
  class PackingBaseline extends WorkspaceSnapshots {
    readonly pack = Promise.withResolvers<void>()
    readonly ended = Promise.withResolvers<void>()
    override async beginRun(_id: string, cwd: string, frozen?: () => void) {
      frozen?.()
      await this.pack.promise
      return { id: randomUUID(), scope: cwd, createdAt: Date.now(), files: 1 }
    }
    override async endRun(): Promise<never> {
      this.ended.resolve()
      throw new Error("Closing pack failed")
    }
  }
  const baseline = new PackingBaseline(gitRunner, join(root, "baseline"))
  const quick = fixture("quick", true, undefined, undefined, baseline, { threads: saving })
  owners.push(quick.owner)
  const fast = randomUUID()
  await quick.owner.start("quick", main, { conversationId: fast })
  quick.owner.submit(fast, randomUUID(), "a turn with a slow baseline")
  await baseline.ended.promise
  await new Promise<void>((resolve) => setImmediate(resolve))
  const thread = saving.journalPlacement(fast)!.thread
  try {
    assert.match(quick.owner.moves.blockers(thread).join(), /saving/, "the frozen baseline still has to land")
    const moves = quick.owner.moves.settledBlockers(thread, { waitMs: 0, pauseBy: Date.now() + 5000 })
    baseline.pack.resolve()
    assert.deepEqual(await moves, [])
    const boundaries = quick.owner.snapshot(fast)?.requests[0]?.snapshots
    assert.equal(boundaries?.before.kind, "ready")
    assert.deepEqual(boundaries?.after, { kind: "unavailable", reason: "Closing pack failed" })
  } finally {
    baseline.pack.resolve()
    baseline.close()
  }
  // Stop can interrupt the provider after the workspace froze. It cannot let a move take the journal
  // before both boundaries, including a failed pack, have survived a storage fault.
  const stoppedPack = new PackingBaseline(gitRunner, join(root, "stopped-pack"))
  const stopped = fixture("stopped-pack", true, undefined, undefined, stoppedPack, { threads: saving, saveAgainMs: 1 })
  owners.push(stopped.owner)
  const conversation = randomUUID()
  const requestId = randomUUID()
  const commit = LiveJournal.prototype.commit
  let full = true
  let openingFailed = false
  let saveFailed = false
  let blockedAtCommit = false
  let recovered: Parameters<LiveJournal["commit"]>[0] | undefined
  const fault = mock.method(LiveJournal.prototype, "commit", function (this: LiveJournal, ...args: Parameters<LiveJournal["commit"]>) {
    const snapshot = args[0]
    const boundaries = snapshot.requests.find(item => item.id === requestId)?.snapshots
    if (boundaries?.before.kind === "ready" && !boundaries.after && full) {
      openingFailed = true
      throw new Error("Cannot write the opening checkpoint")
    }
    if (boundaries?.after) {
      if (full) {
        if (!saveFailed) blockedAtCommit = stopped.owner.relocation(conversation)?.kind === "wait"
        saveFailed = true
        throw new Error("Cannot write the closing checkpoint")
      }
      const result = commit.apply(this, args)
      recovered = snapshot
      return result
    }
    return commit.apply(this, args)
  })
  try {
    stopped.hold(true)
    await stopped.owner.start("stopped-pack", main, { conversationId: conversation })
    stopped.owner.submit(conversation, requestId, "stop during packing")
    await until(() => stopped.owner.snapshot(conversation)?.session.status === "running")
    const placement = saving.journalPlacement(conversation)!.thread
    assert.equal(await stopped.owner.stopRequest(conversation, requestId), true)
    stopped.owner.observe({ type: "live-session", session: { ...stopped.owner.session(conversation)!, status: "ready", lastStop: "cancelled" } })
    await stoppedPack.ended.promise
    assert.match(stopped.owner.moves.blockers(placement).join(), /saving/)
    stoppedPack.pack.resolve()
    await until(() => saveFailed)
    assert.equal(openingFailed, true)
    assert.equal(blockedAtCommit, true, "the move is still blocked inside the journal commit")
    assert.match(stopped.owner.moves.blockers(placement).join(), /saving/)
    assert.equal(await stopped.owner.relocate(conversation, worktree), undefined)
    full = false
    await until(() => Boolean(recovered))
    const recorded = recovered?.requests.find(item => item.id === requestId)
    assert.equal(recorded?.snapshots?.before.kind, "ready")
    assert.deepEqual(recorded?.snapshots?.after, { kind: "unavailable", reason: "Closing pack failed" })
    assert.equal(recorded?.interruption?.reason, "stopped")
    assert.deepEqual(stopped.owner.moves.blockers(placement), [])
    assert.equal(stopped.owner.snapshot(conversation)?.requests[0]?.status, "interrupted")
  } finally {
    fault.mock.restore()
    stoppedPack.pack.resolve()
    stoppedPack.close()
  }
  saving.close()
  const slow = fixture("finishing-slowly", true, undefined, undefined, new HeldSnapshots(gitRunner, join(root, "never-released")))
  owners.push(slow.owner)
  const stuck = randomUUID()
  await slow.owner.start("finishing-slowly", main, { conversationId: stuck })
  slow.owner.submit(stuck, randomUUID(), "a checkpoint that never lands")
  await until(() => slow.owner.snapshot(stuck)?.requests[0]?.status === "completed")
  assert.deepEqual(await slow.owner.relocationWithin(stuck, 50), { kind: "wait", reason: "is saving or rewinding its workspace" }, "a wait that runs out says what it waited on")

  // The Thread's worktree is merged and removed while its conversation sleeps there.
  const removedTree = join(root, "removed-worktree")
  mkdirSync(removedTree)
  const returning = fixture("returns", true, undefined, (cwd) => cwd === removedTree && !existsSync(cwd) ? main : undefined)
  owners.push(returning.owner)
  const back = randomUUID()
  await returning.owner.start("returns", removedTree, { conversationId: back })
  returning.owner.submit(back, randomUUID(), "work in the worktree")
  await until(() => returning.owner.snapshot(back)?.requests[0]?.status === "completed" && returning.owner.lifecycleWork().length === 0)
  await delay(10)
  assert.equal(returning.owner.hibernateIfIdle(back), true)
  await until(() => returning.owner.session(back)?.connection === "hibernated")
  rmSync(removedTree, { recursive: true })
  returning.owner.submit(back, randomUUID(), "after the merge")
  await until(() => returning.owner.snapshot(back)?.requests[1]?.status === "completed")
  assert.equal(returning.starts.at(-1)!.cwd, main, "it goes on in the project folder the worktree was made from")
  assert.equal(returning.starts.at(-1)!.options.resume, "native-returns", "under the same native session")
  assert.equal(returning.owner.session(back)?.cwd, main)

  const leftTree = join(root, "left-worktree")
  mkdirSync(leftTree)
  const left = fixture("stays-in-removed", false, undefined, (cwd) => cwd === leftTree && !existsSync(cwd) ? main : undefined)
  owners.push(left.owner)
  const kept = randomUUID()
  await left.owner.start("stays-in-removed", leftTree, { conversationId: kept })
  left.owner.submit(kept, randomUUID(), "work in the worktree")
  await until(() => left.owner.snapshot(kept)?.requests[0]?.status === "completed" && left.owner.lifecycleWork().length === 0)
  await delay(10)
  assert.equal(left.owner.hibernateIfIdle(kept), true)
  await until(() => left.owner.session(kept)?.connection === "hibernated")
  rmSync(leftTree, { recursive: true })
  left.owner.submit(kept, randomUUID(), "after the merge")
  await until(() => left.starts.length === 2)
  assert.equal(left.starts.at(-1)!.cwd, leftTree, "a harness that can't resume elsewhere isn't moved under its native session")

  // The worktree is removed outside Mako while its provider is still connected there.
  const goneTree = join(root, "gone-worktree")
  mkdirSync(goneTree)
  const stranded = fixture("stranded", true, undefined, (cwd) => cwd === goneTree && !existsSync(cwd) ? main : undefined, new WorkspaceSnapshots(gitRunner, join(root, "stranded-snapshots")))
  owners.push(stranded.owner)
  const live = randomUUID()
  await stranded.owner.start("stranded", goneTree, { conversationId: live })
  stranded.owner.submit(live, randomUUID(), "work in the worktree")
  await until(() => stranded.owner.snapshot(live)?.requests[0]?.status === "completed" && stranded.owner.lifecycleWork().length === 0)
  await delay(10)
  rmSync(goneTree, { recursive: true })
  stranded.owner.submit(live, randomUUID(), "after it was removed")
  await until(() => ["completed", "failed"].includes(stranded.owner.snapshot(live)?.requests[1]?.status ?? ""))
  assert.equal(stranded.owner.snapshot(live)?.requests[1]?.error, undefined, "the message isn't lost to the missing folder")
  assert.equal(stranded.owner.snapshot(live)?.requests[1]?.status, "completed")
  assert.equal(stranded.closes(), 1, "the provider in the removed folder sleeps")
  assert.deepEqual([stranded.starts.at(-1)!.cwd, stranded.starts.at(-1)!.options.resume], [main, "native-stranded"], "and resumes in the project folder under the same native session")
  assert.deepEqual([stranded.owner.session(live)?.cwd, stranded.owner.session(live)?.status], [main, "ready"])

  // One that failed against the missing folder before: the next message carries on all the same.
  const failedTree = join(root, "failed-worktree")
  mkdirSync(failedTree)
  const failing = fixture("failed-there", true, undefined, (cwd) => cwd === failedTree && !existsSync(cwd) ? main : undefined, new WorkspaceSnapshots(gitRunner, join(root, "failed-snapshots")))
  owners.push(failing.owner)
  const failed = randomUUID()
  await failing.owner.start("failed-there", failedTree, { conversationId: failed })
  failing.owner.submit(failed, randomUUID(), "work in the worktree")
  await until(() => failing.owner.snapshot(failed)?.requests[0]?.status === "completed" && failing.owner.lifecycleWork().length === 0)
  await delay(10)
  rmSync(failedTree, { recursive: true })
  failing.owner.observe({ type: "live-session", session: { ...failing.owner.session(failed)!, status: "failed", error: `ENOENT: no such file or directory, realpath '${failedTree}'` } })
  assert.equal(failing.owner.session(failed)?.status, "failed")
  failing.owner.submit(failed, randomUUID(), "try again")
  await until(() => failing.owner.snapshot(failed)?.requests[1]?.status === "completed")
  assert.deepEqual([failing.starts.at(-1)!.cwd, failing.owner.session(failed)?.status, failing.owner.session(failed)?.error], [main, "ready", undefined])

  // A harness that can't resume elsewhere is left to say its folder is gone.
  const pinnedTree = join(root, "pinned-worktree")
  mkdirSync(pinnedTree)
  const pinned = fixture("pinned-there", false, undefined, (cwd) => cwd === pinnedTree && !existsSync(cwd) ? main : undefined, new WorkspaceSnapshots(gitRunner, join(root, "pinned-snapshots")))
  owners.push(pinned.owner)
  const stays = randomUUID()
  await pinned.owner.start("pinned-there", pinnedTree, { conversationId: stays })
  pinned.owner.submit(stays, randomUUID(), "work in the worktree")
  await until(() => pinned.owner.snapshot(stays)?.requests[0]?.status === "completed" && pinned.owner.lifecycleWork().length === 0)
  await delay(10)
  rmSync(pinnedTree, { recursive: true })
  pinned.owner.submit(stays, randomUUID(), "after it was removed")
  await until(() => pinned.owner.snapshot(stays)?.requests[1]?.status === "failed")
  assert.deepEqual([pinned.closes(), pinned.starts.length, pinned.owner.session(stays)?.cwd], [0, 1, pinnedTree], "nothing restarts it")

  // A conversation closed in its worktree, reopened after the worktree was removed: its native session resumes in the project folder.
  const closedTree = join(root, "closed-worktree")
  mkdirSync(closedTree)
  const reopening = fixture("reopens", true, undefined, (cwd) => cwd === closedTree && !existsSync(cwd) ? main : undefined)
  owners.push(reopening.owner)
  const closed = randomUUID()
  await reopening.owner.start("reopens", closedTree, { conversationId: closed })
  reopening.owner.submit(closed, randomUUID(), "work in the worktree")
  await until(() => reopening.owner.snapshot(closed)?.requests[0]?.status === "completed" && reopening.owner.lifecycleWork().length === 0)
  await reopening.owner.close(closed)
  rmSync(closedTree, { recursive: true })
  const reopened = randomUUID()
  await reopening.owner.start("reopens", closedTree, { conversationId: reopened, resume: "native-reopens" })
  assert.equal(reopening.owner.session(reopened)?.cwd, main)
  reopening.owner.submit(reopened, randomUUID(), "after the worktree went")
  await until(() => ["completed", "failed"].includes(reopening.owner.snapshot(reopened)?.requests[0]?.status ?? ""))
  assert.equal(reopening.owner.snapshot(reopened)?.requests[0]?.error, undefined)
  assert.deepEqual([reopening.starts.at(-1)!.cwd, reopening.starts.at(-1)!.options.resume], [main, "native-reopens"])
  assert.deepEqual([reopening.owner.session(reopened)?.cwd, reopening.owner.session(reopened)?.status], [main, "ready"])
  // Closed in its worktree and written to again as it is, after the worktree went: the message reopens it in the project folder.
  const writtenTree = join(root, "written-worktree")
  mkdirSync(writtenTree)
  const writing = fixture("written-closed", true, undefined, (cwd) => cwd === writtenTree && !existsSync(cwd) ? main : undefined)
  owners.push(writing.owner)
  const written = randomUUID()
  await writing.owner.start("written-closed", writtenTree, { conversationId: written })
  writing.owner.submit(written, randomUUID(), "work in the worktree")
  await until(() => writing.owner.snapshot(written)?.requests[0]?.status === "completed" && writing.owner.lifecycleWork().length === 0)
  await writing.owner.close(written)
  rmSync(writtenTree, { recursive: true })
  writing.owner.submit(written, randomUUID(), "carry on")
  await until(() => ["completed", "failed"].includes(writing.owner.snapshot(written)?.requests[1]?.status ?? ""))
  assert.equal(writing.owner.snapshot(written)?.requests[1]?.error, undefined, "a message to a closed conversation isn't left queued")
  assert.deepEqual([writing.starts.at(-1)!.cwd, writing.starts.at(-1)!.options.resume], [main, "native-written-closed"], "it reopens under the same native session in the project folder")
  assert.deepEqual([writing.owner.session(written)?.status, writing.owner.session(written)?.connection], ["ready", "connected"])

  // Closed where its folder still is: the next message reopens it there.
  const plain = fixture("closed-plainly", true)
  owners.push(plain.owner)
  const closedPlainly = randomUUID()
  await plain.owner.start("closed-plainly", main, { conversationId: closedPlainly })
  plain.owner.submit(closedPlainly, randomUUID(), "seed")
  await until(() => plain.owner.snapshot(closedPlainly)?.requests[0]?.status === "completed" && plain.owner.lifecycleWork().length === 0)
  await plain.owner.close(closedPlainly)
  plain.owner.submit(closedPlainly, randomUUID(), "again")
  await until(() => plain.owner.snapshot(closedPlainly)?.requests[1]?.status === "completed")
  assert.deepEqual([plain.starts.length, plain.starts.at(-1)!.cwd, plain.starts.at(-1)!.options.resume], [2, main, "native-closed-plainly"])

  // One with no native session to resume refuses the message instead of holding it.
  const fresh = fixture("closed-unlaunched", true)
  owners.push(fresh.owner)
  const unlaunched = randomUUID()
  await fresh.owner.start("closed-unlaunched", main, { conversationId: unlaunched })
  await fresh.owner.close(unlaunched)
  assert.throws(() => fresh.owner.submit(unlaunched, randomUUID(), "hello"), /was closed before it started/)

  const pinnedClosedTree = join(root, "pinned-closed-worktree")
  mkdirSync(pinnedClosedTree)
  const pinnedReopen = fixture("pinned-reopens", false, undefined, (cwd) => cwd === pinnedClosedTree && !existsSync(cwd) ? main : undefined)
  owners.push(pinnedReopen.owner)
  rmSync(pinnedClosedTree, { recursive: true })
  const stillPinned = randomUUID()
  await pinnedReopen.owner.start("pinned-reopens", pinnedClosedTree, { conversationId: stillPinned, resume: "native-pinned-reopens" })
  assert.equal(pinnedReopen.owner.session(stillPinned)?.cwd, pinnedClosedTree, "a harness that can't resume elsewhere isn't moved")
  console.log("Conversation relocate: an idle session sleeps, moves and is resumed in the new folder under its native ID before anyone writes; one that doesn't resume goes back to its folder, asleep and usable; mid-turn or mid-checkpoint it waits, then goes; undeclared, nothing changes; one whose worktree was removed goes on in the project folder, asleep or still connected there, failed there before or not")
} finally {
  for (const owner of owners) await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
