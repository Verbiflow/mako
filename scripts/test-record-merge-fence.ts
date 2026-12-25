/**
 * A record merge is fenced on what it read, not on the whole snapshot. A turn's conversation moves just after its
 * session settles (its run named, its request's checkpoint saved), as the read that merges the turn's record copy is
 * out. A fence on the whole snapshot threw that merge away, so the page stayed without the turn, and the next read
 * merged it again and moved the page for every reader.
 *
 * What it is fenced on still throws it away when it moves: the page, where the page came from, the bindings, the turns
 * cut off, a block, what the page covers, its live start, what a fork's parent supplied, the ancestry, or a turn
 * starting or dispatching (the record may go on past the blocks then), whether during the read or the write ahead of
 * the merge; so does a change of who holds the conversation (loaded again, opening, transferring, Mako closing). A
 * block paged in place is the same block, and a turn running when a read would begin keeps it from going out. Any
 * other move is kept: the merge lands on the conversation as it is after the write, never as it was before it, control
 * the fence doesn't read included. A completion of a turn cut off by a crash is of the very requests it read, so
 * anything moving throws it away.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { ThreadPage } from "@mako/sessions"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import type { LiveDriverEvent, LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const waitFor = async (check: () => boolean, message: string) => {
  for (let i = 0; i < 200 && !check(); i++) await delay(5)
  assert.ok(check(), message)
}

interface World {
  host: LiveConversations
  id: string
  events: HostEvent[]
  /** What the harness's record holds; it holds each turn by the time the turn ends. */
  record: ThreadPage["entries"]
  reads: number
  /** Run once, while the next read of the record is out. */
  whileRead?: () => void
  emit(event: LiveDriverEvent): void
  session(status?: LiveSessionState["status"], nativeRunId?: string): LiveSessionState
  submit(text: string): Promise<void>
  /** Moves the conversation as host code would, by replacing its snapshot. */
  move(change: (snapshot: LiveSnapshot) => LiveSnapshot): void
  /** What holds the conversation on the host. */
  resident(): NonNullable<ReturnType<LiveConversations["records"]["get"]>>
  /** Puts back what a case replaced, before the conversation closes. */
  restore?: () => void
  /** The batches since `from` that moved the page: each one every reader of the conversation takes. */
  pageMoves(from: number): HostEvent[]
}

/** A conversation of `turns` turns. With `held`, the record store holds its record, as a record-backed conversation's is. */
async function world(root: string, held: boolean, turns: number, body: (world: World) => Promise<void>): Promise<void> {
  const id = randomUUID()
  const nativePath = join(root, "native-session")
  let emit: ((event: LiveDriverEvent) => void) | undefined
  let binding = ""
  const session = (status: LiveSessionState["status"] = "ready", nativeRunId?: string): LiveSessionState => ({
    id: binding, nativeId: "native-session", nativePath, harness: "test-provider", cwd: root,
    status, connection: "connected", modes: [], currentMode: null, configOptions: [], nativeRunId,
  })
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
    provider: "test-provider", available: () => true,
    start: async (_cwd, options) => {
      emit = options.emit
      binding = options.conversationId
      return session()
    },
    prompt: async (_bindingId, text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      const index = state.record.length / 2
      emit?.({ type: "live-session", session: session("running") })
      emit?.({ type: "live-update", id: binding, update: { kind: "text", text: `Answer ${index}` } })
      state.record = [...state.record, { type: "user", id: `u${index}`, text }, { type: "text", id: `a${index}`, text: `Answer ${index}` }]
      emit?.({ type: "live-session", session: session() })
    },
    permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
  }
  const events: HostEvent[] = []
  const host = new LiveConversations({
    appPath: root, root: join(root, "journals"), driver: () => driver, emit: (event) => events.push(event),
    checkpoint: async () => `checkpoint-${state.record.length}`,
    ...(held && { holdHistory: async () => true }),
    history: async () => {
      state.reads++
      const during = state.whileRead
      state.whileRead = undefined
      if (during) {
        during()
        await delay(20)
      }
      return {
        ref: { harness: "test-provider", nativeId: "native-session", path: nativePath, bytes: state.record.length },
        entries: state.record, start: 0, total: state.record.length, hasEarlier: false, checkpoint: state.record.length,
      }
    },
  })
  const state: World = {
    host, id, events, record: [], reads: 0,
    emit: (event) => emit?.(event),
    session,
    submit: async (text) => {
      const turn = host.snapshot(id)?.requests.length ?? 0
      host.submit(id, randomUUID(), text)
      await waitFor(() => host.snapshot(id)?.requests[turn]?.status === "completed", `turn ${turn} did not complete`)
    },
    move: (change) => {
      const resident = state.resident()
      resident.snapshot = change(resident.snapshot)
    },
    resident: () => {
      const resident = host["records"].get(id)
      assert.ok(resident, "the conversation is resident")
      return resident
    },
    pageMoves: (from) => events.slice(from).filter((event) => event.type === "live-batch" && event.batch.id === id &&
      (event.batch.base !== undefined || event.batch.historyChanged === true)),
  }
  try {
    await host.start("test-provider", root, { conversationId: id })
    for (let turn = 0; turn < turns; turn++) {
      await state.submit(`Question ${turn}`)
      if (turn === turns - 1) break
      await host.windowSnapshot(id)
      if (held) await waitFor(() => host.snapshot(id)?.baseSource !== undefined, `turn ${turn}'s base was never held by its record`)
    }
    assert.notEqual(host.snapshot(id)?.base?.entries.length, state.record.length, "the last turn's record copy is still to merge")
    await body(state)
  } finally {
    await host.close(id)
    await host.stop()
  }
}

const ids = (snapshot: LiveSnapshot | null | undefined) => snapshot?.base?.entries.map((entry) => entry.id)

/** Reads the window while the merge's copy is written ahead, `change` moving the conversation as the write yields; how many writes. */
async function whileWritten(w: World, change: () => void): Promise<number> {
  const original = LiveJournal.prototype.writeAhead
  let wrote = 0
  LiveJournal.prototype.writeAhead = async function (this: LiveJournal, base) {
    wrote++
    await original.call(this, base)
    // A staged write yields its slices to other work: the conversation moves then.
    await delay(5)
    change()
    await delay(5)
  }
  try {
    await w.host.windowSnapshot(w.id)
  } finally {
    LiveJournal.prototype.writeAhead = original
  }
  return wrote
}
let kept = 0
let thrownAway = 0

const root = mkdtempSync(join(tmpdir(), "mako-record-merge-fence-"))
try {
  // A read merges the turn's copy. While it reads the record, the conversation moves under it: its harness names the turn's run.
  await world(join(root, "read"), false, 1, async (w) => {
    w.whileRead = () => w.emit({ type: "live-session", session: w.session("ready", "run-0") })
    const before = w.host.snapshot(w.id)!
    const from = w.events.length
    const readsBefore = w.reads
    await w.host.windowSnapshot(w.id)
    assert.equal(w.reads, readsBefore + 1)
    const merged = w.host.snapshot(w.id)!
    assert.equal(merged.session.nativeRunId, "run-0", "the conversation moved while the record was read, and keeps that move")
    assert.ok(merged.revision > before.revision)
    assert.deepEqual(ids(merged), ["u0", "a0"], "the merge lands though the conversation moved under it")
    assert.equal(merged.baseCoveredBlocks, merged.blocks.length, "the page covers every block of the turn")
    assert.equal(w.pageMoves(from).length, 1, "the page moved once")
    kept++

    // The next read finds nothing to merge: it moves the page for no reader.
    const after = w.events.length
    await w.host.windowSnapshot(w.id)
    assert.deepEqual(w.pageMoves(after), [], "a read after the merge moves nothing")
  })

  // The same while the merge's copy is written ahead (a record-backed conversation's, whose journal stages it): the run
  // is named and the turn's after-snapshot lands, as `live-checkpoints` writes it. The merge keeps both.
  await world(join(root, "write"), true, 2, async (w) => {
    const wrote = await whileWritten(w, () => {
      w.emit({ type: "live-session", session: w.session("ready", "run-1") })
      w.move((snapshot) => ({
        ...snapshot,
        // Control the fence doesn't read moves too, as `noteHeard` is set once the model answers a prompt that carried it.
        control: snapshot.control && { ...snapshot.control, rosterForgotten: true },
        requests: snapshot.requests.map((request, index) => index === 1
          ? {
            ...request,
            snapshots: { before: request.snapshots?.before ?? { kind: "unavailable", reason: "No files in this fixture" }, after: { kind: "unavailable", reason: "Moved during the write" } },
          }
          : request),
      }))
    })
    assert.equal(wrote, 1, "the merge's copy was written ahead")
    const merged = w.host.snapshot(w.id)!
    assert.deepEqual(ids(merged), ["u0", "a0", "u1", "a1"], "the merge lands")
    assert.equal(merged.session.nativeRunId, "run-1", "the run named during the write is kept")
    assert.deepEqual(merged.requests[1]?.snapshots?.after, { kind: "unavailable", reason: "Moved during the write" },
      "the turn's after-snapshot, saved during the write, is kept")
    assert.equal(merged.control?.rosterForgotten, true, "control the fence doesn't read, moved during the write, is kept")
    kept++
  })

  // A sweep pages the turn's blocks while the record is read: each paged block is the one it was, so the merge is kept.
  await world(join(root, "paged"), true, 2, async (w) => {
    let paged = 0
    w.whileRead = () => {
      const { journal, snapshot } = w.resident()
      const blocks = [...snapshot.blocks]
      journal.pageBlocks(blocks, 0, blocks.length, Infinity, 0)
      paged = blocks.filter((block, index) => block !== snapshot.blocks[index]).length
      w.move((now) => ({ ...now, blocks }))
    }
    await w.host.windowSnapshot(w.id)
    assert.ok(paged > 0, "the sweep paged the turn's blocks")
    assert.deepEqual(ids(w.host.snapshot(w.id)), ["u0", "a0", "u1", "a1"], "the merge lands over the paged blocks")
    kept++
  })

  // A turn that starts during the write throws the merge away there, as one that starts during the read does.
  await world(join(root, "write-fenced"), true, 2, async (w) => {
    const wrote = await whileWritten(w, () => w.emit({ type: "live-session", session: w.session("running") }))
    assert.equal(wrote, 1, "the merge's copy was written ahead")
    assert.deepEqual(ids(w.host.snapshot(w.id)), ["u0", "a0"], "the merge is thrown away after the write")
    thrownAway++
  })

  // A completion of a turn cut off by a crash is of the very requests it read: anything moving throws it away.
  for (const moves of [false, true]) {
    await world(join(root, `completion-${moves}`), false, 1, async (w) => {
      const bindingId = w.host.snapshot(w.id)?.control?.bindings[0]?.id
      assert.ok(bindingId, "the conversation has its binding")
      w.move((snapshot) => ({
        ...snapshot,
        requests: snapshot.requests.map((request) => ({
          ...request, status: "interrupted", interruption: { reason: "host-crashed", at: 1 }, nativeRun: { bindingId, runId: "run-0" },
        })),
      }))
      if (moves) w.whileRead = () => w.emit({ type: "live-session", session: w.session("ready", "run-0") })
      const applied = await w.host["sources"].refreshCompletedCut(w.id, w.host.snapshot(w.id)!.requests[0]!)
      assert.equal(applied, !moves, moves ? "a completion is thrown away when anything moves" : "a completion nothing moved under lands")
      assert.deepEqual(ids(w.host.snapshot(w.id)), moves ? undefined : ["u0", "a0"])
      if (moves) thrownAway++
      else kept++
    })
  }

  // What the merge read moves while the record is read: the merge is thrown away, and the page stays as it was.
  // `before` sets the conversation up first; `after` puts back what would stop it closing.
  interface Fenced { name: string; during(w: World): void; before?(w: World): void; after?(w: World): void }
  const statusOf = (w: World, statuses: Record<number, LiveSnapshot["requests"][number]["status"]>) => w.move((snapshot) => ({
    ...snapshot, requests: snapshot.requests.map((request, index) => statuses[index] ? { ...request, status: statuses[index] } : request),
  }))
  const fenced: Fenced[] = [
    { name: "a turn starts in the harness, no block drawn yet", during: (w) => {
      w.emit({ type: "live-session", session: w.session("running") })
      w.record = [...w.record, { type: "user", id: "u2", text: "Typed in the harness" }]
    } },
    { name: "a request goes out", during: (w) => statusOf(w, { 1: "dispatching" }) },
    { name: "the page is read again", during: (w) => w.move((snapshot) => ({ ...snapshot, base: snapshot.base && { ...snapshot.base } })) },
    { name: "the page's source is held again", during: (w) => w.move((snapshot) => ({ ...snapshot, baseSource: snapshot.baseSource && { ...snapshot.baseSource } })) },
    { name: "the bindings change", during: (w) => w.move((snapshot) => ({
      ...snapshot, control: snapshot.control && { ...snapshot.control, bindings: [...snapshot.control.bindings] },
    })) },
    { name: "a turn is cut off", during: (w) => statusOf(w, { 0: "interrupted" }) },
    // The same count cut off, other turns: turn 0 failed before the read; during it, turn 0 completes and turn 1 fails.
    { name: "the turns cut off swap", before: (w) => statusOf(w, { 0: "failed" }), during: (w) => statusOf(w, { 0: "completed", 1: "failed" }) },
    { name: "a block is added", during: (w) => w.move((snapshot) => ({ ...snapshot, blocks: [...snapshot.blocks, { type: "text", text: "More" }] })) },
    { name: "the turn's block is replaced", during: (w) => w.move((snapshot) => ({ ...snapshot, blocks: [...snapshot.blocks.slice(0, -1), { ...snapshot.blocks.at(-1)! }] })) },
    { name: "what the page covers changes", during: (w) => w.move((snapshot) => ({ ...snapshot, baseCoveredBlocks: (snapshot.baseCoveredBlocks ?? 0) - 1 })) },
    { name: "the live start changes", during: (w) => w.move((snapshot) => ({ ...snapshot, baseLiveStart: undefined })) },
    { name: "what a fork's parent supplied changes", during: (w) => w.move((snapshot) => ({ ...snapshot, baseSupplied: 1 })) },
    // As a relocation does at rest, dropping the native fork the conversation began from (`live-relocations.ts`).
    { name: "the ancestry changes", during: (w) => w.move((snapshot) => ({
      ...snapshot, control: snapshot.control && { ...snapshot.control,
        ancestry: { kind: "fork", parentId: "00000000-0000-4000-8000-000000000a00", sourceRevision: 1, point: "after-run" } },
    })) },
    // Who holds the conversation moves: what the merge read is another's to merge, or nobody's.
    { name: "the conversation is loaded again", during: (w) => { w.resident().generation++ } },
    { name: "a session opens on it", during: (w) => { w.resident().opening = true }, after: (w) => { w.resident().opening = false } },
    { name: "it goes on in another harness", during: (w) => { w.resident().transferring = true }, after: (w) => { w.resident().transferring = false } },
    { name: "Mako begins to close", during: (w) => w.host["admission"].follow(() => true), after: (w) => w.host["admission"].follow(() => false) },
    { name: "another resident holds it", during: (w) => {
      const held = w.resident()
      w.host["records"]["residents"].set(w.id, { ...held })
      w.restore = () => w.host["records"]["residents"].set(w.id, held)
    }, after: (w) => w.restore?.() },
  ]
  for (const { name, before: setUp, during, after } of fenced) {
    await world(join(root, `fenced-${thrownAway}`), true, 2, async (w) => {
      const before = ids(w.host.snapshot(w.id))
      assert.deepEqual(before, ["u0", "a0"], `${name}: the first turn is merged`)
      setUp?.(w)
      w.whileRead = () => during(w)
      await w.host.windowSnapshot(w.id)
      after?.(w)
      assert.deepEqual(ids(w.host.snapshot(w.id)), before, `${name}: the merge is thrown away`)
      thrownAway++
    })
  }

  // A turn running when a read would begin: no read goes out, so nothing is merged.
  await world(join(root, "running"), true, 2, async (w) => {
    const reads = w.reads
    w.move((snapshot) => ({ ...snapshot, session: { ...snapshot.session, status: "running" } }))
    await w.host.windowSnapshot(w.id)
    assert.equal(w.reads, reads, "a turn running: the record isn't read")
    assert.deepEqual(ids(w.host.snapshot(w.id)), ["u0", "a0"], "a turn running: nothing is merged")
    w.move((snapshot) => ({ ...snapshot, session: { ...snapshot.session, status: "ready" } }))
    thrownAway++
  })
  assert.equal(kept, 4)
  assert.equal(thrownAway, fenced.length + 3)
  console.log(`Record merge fence: ${kept} merges kept (three though the conversation moved while the record was read or written ahead, the moves kept too); ${thrownAway} thrown away where what they read moved, a turn ran, its holder changed, or anything moved under a completion`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
