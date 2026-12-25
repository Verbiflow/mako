import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { mock } from "node:test"
import { z } from "zod"
import type { ThreadPage } from "@mako/sessions"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { copiedBaseBytes, LiveJournal } from "@mako/host/conversations/live-journal"
import { JournalReclaims } from "@mako/host/conversations/journal-reclaim"
import { baseFromSource, storedBase } from "@mako/host/conversations/base-source"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { longestHold } from "./lib/loop-hold.ts"

// A journal keeps the source of a fully covered history instead of a copy of
// it once the record store holds the session; it reads the history back on
// load, and nothing reaches the harness until it has.

const harness = "test-provider"
const waitFor = async (predicate: () => boolean, message: string) => {
  const timeout = Date.now() + 3_000
  while (!predicate()) {
    if (Date.now() >= timeout) throw new Error(message)
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}
function deferred<Value>() {
  let resolve!: (value: Value) => void
  const promise = new Promise<Value>((yes) => { resolve = yes })
  return { promise, resolve }
}

function pageOf(path: string, texts: string[], translator = "build-2"): ThreadPage {
  return {
    ref: { harness, nativeId: "native-1", path, bytes: texts.length * 100, title: "Fix the rail", cwd: "/tmp" },
    entries: texts.map((text, index) => index % 2 === 0
      ? { type: "user" as const, id: `entry-${index}`, text }
      : { type: "text" as const, id: `entry-${index}`, text }),
    start: 0, total: texts.length, hasEarlier: false, translator,
  }
}

interface Native {
  /** Where the harness keeps the session now. */
  at: string
  page: ThreadPage | null
  stale: ThreadPage | null
  gate: ReturnType<typeof deferred<void>> | null
  reads: number
  holds: string[]
  hold: boolean
  /** What Mako's record store had captured of the session, by when it captured it. */
  captured: { at: number; page: ThreadPage }[]
}

function fixture(options: { memory?: { bytes: number; recent: number; sweepMs: number; idleMs?: number } } = {}) {
  const root = mkdtempSync(join(tmpdir(), "mako-base-source-"))
  const path = join(root, "native-session.jsonl")
  const native: Native = { at: path, page: pageOf(path, ["first ask", "first answer", "second ask", "second answer"]), stale: null, gate: null, reads: 0, holds: [], hold: true, captured: [] }
  const starts: string[] = []
  const sent: string[] = []
  const events: HostEvent[] = []
  const state = (id: string): LiveSessionState => ({
    id, nativeId: "native-1", nativePath: path, harness, cwd: "/tmp", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [],
  })
  writeFileSync(path, "")
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    approvalEvidence: { kind: "submission-only", reason: "fixture" },
    launchEnvironment: { kind: "unavailable", reason: "fixture" },
    nativeIdentity: { kind: "unavailable", reason: "fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "fixture", feedback: { kind: "next-message", reason: "fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "fixture" },
    turnRecovery: { kind: "manual", reason: "fixture" },
    resume: fixtureResume(),
    provider: harness,
    available: () => true,
    start: async (bindingId) => { starts.push(bindingId); return state(bindingId) },
    prompt: async (_id, text) => { sent.push(text); await new Promise<void>(() => {}) },
    permission: async () => {},
    cancel: async () => {},
    close: () => {},
    setMode: async () => {},
  }
  const journals = join(root, "conversations")
  /** Conversations a window shows, which the host keeps in memory (`historyShown`). */
  const shown = new Set<string>()
  const owners = new Set<LiveConversations>()
  const host = () => {
    const owner = new LiveConversations({
    appPath: root,
    root: journals,
    driver: () => driver,
    emit: (event) => events.push(event),
    history: async (at) => {
      native.reads++
      if (native.gate) await native.gate.promise
      return at === native.at ? native.page : null
    },
    staleHistory: async (at) => at === native.at ? native.stale : null,
    holdHistory: async (at) => {
      native.holds.push(at)
      if (native.hold && native.page) native.captured.push({ at: Date.now(), page: native.page })
      return native.hold
    },
    historyAsOf: async (at, asOf) => at === native.at ? native.captured.findLast((capture) => capture.at <= asOf)?.page ?? null : null,
    nativePath: (identity) => identity.harness === harness && identity.nativeId === "native-1" ? native.at : undefined,
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
    historyShown: (id) => shown.has(id),
    ...(options.memory && { conversationMemory: options.memory }),
    })
    owners.add(owner)
    return owner
  }
  return { shown, root, path, journals, native, starts, sent, events, host, cleanup: async () => {
    for (const owner of owners) await owner.stop()
    rmSync(root, { recursive: true, force: true })
  } }
}

/** Imported, held, and opened again by the next host: the history comes from the session, the journal holds none of it. */
async function dropsAndReadsBack() {
  const f = fixture()
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => Boolean(first.snapshot(id)?.baseSource), "the journal names its source once the session is held")
    assert.deepEqual(f.native.holds, [f.path], "the session is held once")
    assert.equal(copiedBaseBytes(f.journals, id), 0, "the journal keeps no copy of the history")
    const kept = first.snapshot(id)!
    assert.ok(baseFromSource(kept), "a fully covered import is read from its source")
    await first.stop()

    // A rebuild: the next host's decoder reads the session again.
    f.native.page = pageOf(f.path, ["first ask", "first answer", "second ask", "second answer"], "build-3")
    f.native.gate = deferred<void>()
    const second = f.host()
    const unread = second.snapshot(id)!
    assert.equal(unread.base, null, "the base is unread until the session answers")
    assert.deepEqual(unread.baseSource, { harness, nativeId: "native-1", path: f.path })
    second.submit(id, randomUUID(), "third ask")
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(f.sent, [], "no message reaches the harness while the history it continues is unread; its process may start meanwhile")
    f.native.gate.resolve()
    f.native.gate = null
    await waitFor(() => second.snapshot(id)?.base !== null, "the base is read from its session")
    assert.deepEqual(second.snapshot(id)!.base!.entries, f.native.page.entries, "the history read is the session's")
    assert.equal(second.snapshot(id)!.base!.translator, "build-3", "read by this build's decoder")
    await waitFor(() => f.sent.length === 1, "the queued message goes once the history is read").catch((error) => {
      const now = second.snapshot(id)!
      console.error({ starts: f.starts, status: now.session.status, connection: now.session.connection, requests: now.requests.map((request) => [request.status, request.error]), notices: f.events.filter((event) => event.type === "notice") })
      throw error
    })
    assert.match(f.sent[0]!, /third ask/)
    await second.stop()
    console.log("PASS: dropped on hold, read back on load, drain waits for it")
  } finally {
    await f.cleanup()
  }
}

/** The page is written back the moment the live blocks move past what the session covered. */
async function materializesWhenPartial() {
  const f = fixture()
  const id = randomUUID()
  try {
    const page = f.native.page!
    const snapshot: LiveSnapshot = {
      session: { id, harness, nativeId: "native-1", cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
      revision: 1, createdAt: Date.now(), threadPath: f.path, base: page, baseCoveredBlocks: 0,
      baseSource: { harness, nativeId: "native-1", path: f.path },
      blocks: [], permissions: [], requests: [],
      control: { merges: [], activeBindingId: id, transfers: [], bindings: [{ id, provider: harness, nativeId: "native-1", path: f.path, coveredBlocks: 0, includesBase: true }] },
    }
    const journal = new LiveJournal(f.journals, id)
    journal.commit(snapshot)
    assert.equal(storedBase(snapshot), null)
    assert.equal(copiedBaseBytes(f.journals, id), 0, "fully covered: no copy")
    const running: LiveSnapshot = { ...snapshot, revision: 2, blocks: [{ type: "text", text: "a live answer" }] }
    assert.ok(!baseFromSource(running), "a block past the covered prefix needs the exact reading")
    journal.commit(running, snapshot)
    assert.ok(copiedBaseBytes(f.journals, id) > 0, "the page is written back")
    const reread = journal.read()!
    assert.deepEqual(reread.base, page, "a crash now reads the exact page back")
    const covered: LiveSnapshot = {
      ...running, revision: 3, baseCoveredBlocks: 1,
      control: { ...running.control!, bindings: [{ ...running.control!.bindings[0]!, coveredBlocks: 1 }] },
    }
    journal.commit(covered, running)
    assert.equal(copiedBaseBytes(f.journals, id), 0, "covered again: the copy goes")
    const seeded: LiveSnapshot = { ...covered, revision: 4, control: { ...covered.control!, bindings: [{ ...covered.control!.bindings[0]!, seeded: { native: 2, entries: 2, digest: "seeded" } }] } }
    journal.commit(seeded, covered)
    assert.ok(copiedBaseBytes(f.journals, id) > 0, "a seeded store's base is only in the journal")
    journal.close()
    console.log("PASS: written back when coverage goes partial or seeded, dropped when covered again")
  } finally {
    await f.cleanup()
  }
}

/**
 * The copy is kept an entry a row: a turn writes the rows of what changed, the rows stay while the journal keeps no
 * copy so the next turn writes none, and they go when it closes. A copy an earlier build kept whole reads as before and
 * is written as rows at the next commit.
 */
async function keepsRows() {
  const f = fixture()
  const id = randomUUID()
  const rows = () => {
    const db = new DatabaseSync(join(f.journals, `${id}.sqlite`), { readOnly: true })
    try {
      return z.object({ count: z.number() }).parse(db.prepare("SELECT count(*) AS count FROM base_entries").get()).count
    } finally {
      db.close()
    }
  }
  try {
    const page = f.native.page!
    const binding = { id, provider: harness, nativeId: "native-1", path: f.path, coveredBlocks: 0, includesBase: true }
    const kept: LiveSnapshot = {
      session: { id, harness, nativeId: "native-1", cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
      revision: 1, createdAt: Date.now(), threadPath: f.path, base: page, baseCoveredBlocks: 0,
      blocks: [], permissions: [], requests: [],
      control: { merges: [], activeBindingId: id, transfers: [], bindings: [binding] },
    }
    const journal = new LiveJournal(f.journals, id)
    journal.commit(kept)
    assert.equal(rows(), page.entries.length, "an entry a row")
    const kept2 = copiedBaseBytes(f.journals, id)
    assert.ok(kept2 > 0)

    // The session gains a turn: the entries it held keep their objects, and the journal reads back the whole.
    const grown = { ...page, total: page.total + 1, entries: [...page.entries, { type: "text" as const, id: "entry-4", text: "third answer" }] }
    const longer: LiveSnapshot = { ...kept, revision: 2, base: grown }
    journal.commit(longer, kept)
    assert.ok(copiedBaseBytes(f.journals, id) > kept2, "the new entry's row is counted")
    assert.deepEqual(new LiveJournal(f.journals, id).read()!.base, grown, "a crash now reads the history the turn grew")

    // Held: the base row names no copy; the rows stay for the next turn, and go with the journal.
    const held: LiveSnapshot = { ...longer, revision: 3, baseSource: { harness, nativeId: "native-1", path: f.path } }
    journal.commit(held, longer)
    assert.equal(copiedBaseBytes(f.journals, id), 0, "no copy once the record store holds the session")
    assert.equal(rows(), grown.entries.length, "the rows stay while the journal is open")
    const running: LiveSnapshot = { ...held, revision: 4, blocks: [{ type: "text", text: "a live answer" }] }
    journal.commit(running, held)
    assert.ok(copiedBaseBytes(f.journals, id) > 0, "a turn keeps the copy again")
    assert.deepEqual(new LiveJournal(f.journals, id).read()!.base, grown, "from the rows it kept")
    const covered: LiveSnapshot = { ...running, revision: 5, baseCoveredBlocks: 1, control: { ...running.control!, bindings: [{ ...binding, coveredBlocks: 1 }] } }
    journal.commit(covered, running)
    assert.equal(copiedBaseBytes(f.journals, id), 0)
    journal.close()
    assert.equal(rows(), 0, "closed with no copy, the journal drops the rows")

    // Restoring the view needs no copy. A queued turn still gets the rows before dispatch.
    const reopened = new LiveJournal(f.journals, id)
    const read = reopened.read()!
    assert.equal(read.base, null, "the base is read from its session")
    const fromSession = { ...covered, base: grown, revision: 6 }
    reopened.commit(fromSession, { ...covered, base: null })
    assert.equal(reopened.writtenAhead(), undefined)
    assert.equal(rows(), 0, "a read leaves no rows for compaction")
    const queued: LiveSnapshot = { ...fromSession, revision: 7, requests: [{ id: randomUUID(), status: "queued", text: "continue", attachments: [] }] }
    reopened.commit(queued, fromSession)
    const ready = reopened.writtenAhead()
    assert.ok(ready, "dispatch waits for the sliced write")
    await ready
    assert.equal(rows(), grown.entries.length, "the rows are written ahead")
    // Let go by the host, the compaction drops them off its thread.
    const reclaims = new JournalReclaims()
    await reopened.close((path) => reclaims.reclaim(path))
    await reclaims.settled()
    assert.equal(rows(), 0, "the compaction drops rows the base row doesn't name")

    // An earlier build kept the copy whole in the base row.
    const whole = new LiveJournal(f.journals, id)
    whole.commit(longer)
    whole.close()
    const db = new DatabaseSync(join(f.journals, `${id}.sqlite`))
    db.prepare("INSERT OR REPLACE INTO base VALUES (1, ?)").run(JSON.stringify(grown))
    db.exec("DELETE FROM base_entries")
    db.close()
    assert.ok(copiedBaseBytes(f.journals, id) > 0, "a whole copy is a copy")
    const legacy = new LiveJournal(f.journals, id)
    const old = legacy.read()!
    assert.deepEqual(old.base, grown, "a whole copy reads as it was")
    const unchanged = { ...old, revision: old.revision + 1 }
    legacy.commit(unchanged, old)
    await waitFor(() => rows() === grown.entries.length, "its rows are written ahead")
    assert.deepEqual(new LiveJournal(f.journals, id).read()!.base, grown, "the whole copy still reads while it hasn't changed")
    const longest = { ...grown, total: grown.total + 1, entries: [...old.base!.entries, { type: "user" as const, id: "entry-5", text: "fourth ask" }] }
    legacy.commit({ ...unchanged, revision: unchanged.revision + 1, base: longest }, unchanged)
    assert.equal(rows(), longest.entries.length, "changed, it is kept as rows")
    legacy.close()
    assert.deepEqual(new LiveJournal(f.journals, id).read()!.base, longest, "and reads back the same")
    console.log("PASS: the copy is kept an entry a row, written as it changes, ahead of a turn, and read from a whole copy too")
  } finally {
    await f.cleanup()
  }
}

/** A build that changed the decoder shows the view the last build made at once, then reads the session again. */
async function staleViewThenRefresh() {
  const f = fixture()
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => Boolean(first.snapshot(id)?.baseSource), "held")
    await first.stop()
    f.native.stale = pageOf(f.path, ["first ask", "first answer", "second ask", "second answer"], "build-1")
    f.native.page = pageOf(f.path, ["first ask", "first answer", "second ask", "second answer"], "build-3")
    f.native.gate = deferred<void>()
    const second = f.host()
    second.snapshot(id)
    await waitFor(() => second.snapshot(id)?.base?.translator === "build-1", "the stale view answers first")
    assert.equal(second.snapshot(id)!.historyFailure, undefined)
    const refreshed = second.refreshedSnapshot(id)
    f.native.gate.resolve()
    f.native.gate = null
    await refreshed
    await waitFor(() => second.snapshot(id)?.base?.translator === "build-3" && Boolean(second.snapshot(id)?.baseSource), "refresh reads this build's translation and holds it")
    assert.equal(copiedBaseBytes(f.journals, id), 0)
    await second.stop()
    console.log("PASS: stale view first, this build's read after")
  } finally {
    await f.cleanup()
  }
}

/** Turns the harness recorded outside Mako are part of the history read back. */
async function readsGrowth() {
  const f = fixture()
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => Boolean(first.snapshot(id)?.baseSource), "held")
    await first.stop()
    f.native.page = pageOf(f.path, ["first ask", "first answer", "second ask", "second answer", "asked in the CLI", "answered there"])
    const second = f.host()
    second.snapshot(id)
    await waitFor(() => second.snapshot(id)?.base?.entries.length === 6, "the session's newer turns are read")
    const original = second.snapshot(id)!.base!
    f.native.page = pageOf(f.path, ["one more ask", "one more answer"])
    const writeAhead = LiveJournal.prototype.writeAhead
    const stage = mock.method(LiveJournal.prototype, "writeAhead", async function (this: LiveJournal, page: ThreadPage) {
      await writeAhead.call(this, page)
      assert.ok(second.recordNote(id, "A local change", "while the refreshed copy was being prepared"))
    })
    try {
      const newer = await second.refreshedSnapshot(id)
      assert.equal(stage.mock.callCount(), 1, "a changed native record prepares its copy in slices")
      assert.deepEqual(newer?.base, original, "a refresh can't replace the history continued by a concurrent change")
      assert.equal(newer?.blocks.at(-1)?.type, "event")
    } finally {
      stage.mock.restore()
    }
    await second.stop()
    const third = f.host()
    assert.deepEqual(third.snapshot(id)?.base, original, "the journal kept the exact history the edit continued")
    await third.stop()
    console.log("PASS: growth outside Mako is read back")
  } finally {
    await f.cleanup()
  }
}

/** A block said as a changed record's copy is prepared waits for its batch, not in the blocks: the copy waits for it too. */
async function waitsForASaidBlock() {
  const f = fixture()
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => Boolean(first.snapshot(id)?.baseSource), "held")
    await first.stop()
    f.native.page = pageOf(f.path, ["first ask", "first answer", "second ask", "second answer", "asked in the CLI", "answered there"])
    const second = f.host()
    second.snapshot(id)
    await waitFor(() => second.snapshot(id)?.base?.entries.length === 6, "the session's newer turns are read")
    const original = second.snapshot(id)!.base!
    f.native.page = pageOf(f.path, ["one more ask", "one more answer"])
    const writeAhead = LiveJournal.prototype.writeAhead
    const stage = mock.method(LiveJournal.prototype, "writeAhead", async function (this: LiveJournal, page: ThreadPage) {
      await writeAhead.call(this, page)
      second["records"].get(id)!.updates.push({ kind: "text", id: "said", text: "Said while the copy was prepared" })
    })
    try {
      const newer = await second.refreshedSnapshot(id)
      assert.equal(stage.mock.callCount(), 1, "a changed native record prepares its copy in slices")
      assert.deepEqual(newer?.base, original, "a refresh can't replace the history a block said meanwhile would land after")
    } finally {
      stage.mock.restore()
    }
    await second.stop()
    console.log("PASS: a block said as the copy is prepared holds the copy back")
  } finally {
    await f.cleanup()
  }
}

/** Codex compresses an idle rollout in place: the session is found by its identity, its history read with no new copy or hold. */
async function followsMovedSession() {
  const f = fixture()
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => Boolean(first.snapshot(id)?.baseSource), "held")
    await first.stop()
    f.native.at = `${f.path}.zst`
    renameSync(f.path, f.native.at)
    f.native.page = { ...pageOf(f.native.at, ["first ask", "first answer", "second ask", "second answer"]), ref: { ...pageOf(f.native.at, []).ref, bytes: 120 } }
    const second = f.host()
    second.snapshot(id)
    await waitFor(() => second.snapshot(id)?.base !== null, "the moved session is read")
    assert.equal(second.snapshot(id)!.historyFailure, undefined)
    assert.deepEqual(second.snapshot(id)!.base!.entries, f.native.page.entries)
    await second.refreshedSnapshot(id)
    assert.ok(second.snapshot(id)!.baseSource, "the same history stays held")
    assert.deepEqual(f.native.holds, [f.path], "nothing is held again")
    assert.equal(copiedBaseBytes(f.journals, id), 0, "and nothing copied")
    second.submit(id, randomUUID(), "third ask")
    await waitFor(() => f.sent.length === 1, "the conversation goes on")
    await second.stop()
    console.log("PASS: a session its harness moved is read where it is now")
  } finally {
    await f.cleanup()
  }
}

/** A journal from before base sources whose session moved since: the sweep finds it and drops the copy. */
async function settlesMovedCopy() {
  const f = fixture()
  f.native.hold = false
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => f.native.holds.length === 1, "asked")
    await first.stop()
    assert.ok(copiedBaseBytes(f.journals, id) > 0)
    f.native.at = `${f.path}.zst`
    renameSync(f.path, f.native.at)
    f.native.page = pageOf(f.native.at, ["first ask", "first answer", "second ask", "second answer"])
    f.native.hold = true
    const second = f.host()
    const settled = await second.settleHistoryCopies(0)
    await second.journalsCompacted()
    assert.equal(settled.moved, 1, JSON.stringify(settled))
    assert.equal(f.native.holds.at(-1), f.native.at, "the session is held where it is now")
    assert.equal(copiedBaseBytes(f.journals, id), 0)
    await second.stop()
    const third = f.host()
    assert.deepEqual(third.snapshot(id)!.baseSource?.path, f.native.at)
    await waitFor(() => third.snapshot(id)?.base !== null, "read back")
    await third.stop()
    console.log("PASS: the sweep drops a copy whose session moved")
  } finally {
    await f.cleanup()
  }
}

/** The sweep asks the record store again for a session it refused, and skips a journal kept for a reason of its own until it changes. */
async function sweepsAgain() {
  const f = fixture()
  f.native.hold = false
  const refused = randomUUID()
  const twoSessions = randomUUID()
  const second = randomUUID()
  try {
    const first = f.host()
    await first.capture(refused, f.path)
    await waitFor(() => f.native.holds.length === 1, "asked")
    await first.stop()
    const page = f.native.page!
    const journal = new LiveJournal(f.journals, twoSessions)
    journal.commit({
      session: { id: twoSessions, harness, nativeId: "native-1", cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
      revision: 1, createdAt: Date.now(), threadPath: f.path, base: page, baseCoveredBlocks: 1,
      blocks: [{ type: "text", text: "an answer from the second session" }], permissions: [], requests: [],
      control: { merges: [], activeBindingId: second, transfers: [], bindings: [
        { id: twoSessions, provider: harness, nativeId: "native-1", path: f.path, coveredBlocks: 0, includesBase: true },
        { id: second, provider: harness, nativeId: "native-2", path: `${f.path}.second`, coveredBlocks: 1, includesBase: false },
      ] },
    })
    journal.close()
    // Gone on in two sessions, neither of them the one its history came from: a reason of its own.
    const elsewhere = randomUUID()
    const elsewhereJournal = new LiveJournal(f.journals, elsewhere)
    elsewhereJournal.commit({
      session: { id: elsewhere, harness, nativeId: "native-2", cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
      revision: 1, createdAt: Date.now(), threadPath: f.path, base: page,
      blocks: [{ type: "text", text: "an answer from another session" }], permissions: [], requests: [],
      control: { merges: [], activeBindingId: second, transfers: [], bindings: [
        { id: elsewhere, provider: harness, nativeId: "native-2", path: `${f.path}.second`, coveredBlocks: 0, includesBase: false },
        { id: second, provider: harness, nativeId: "native-3", path: `${f.path}.third`, coveredBlocks: 1, includesBase: false },
      ] },
    })
    elsewhereJournal.close()
    const host = f.host()
    const once = await host.settleHistoryCopies(0)
    assert.equal(once.copies, 3, JSON.stringify(once))
    assert.equal(once.journals.find((entry) => entry.id === twoSessions)?.keptBecause, "the record store doesn't hold its session",
      "gone on in two sessions, it waits only for the store to hold the first")
    assert.equal(once.journals.find((entry) => entry.id === elsewhere)?.keptBecause, "the conversation went on in 2 sessions, none of them the one its history came from")
    assert.equal(once.journals.find((entry) => entry.id === refused)?.keptBecause, "the record store doesn't hold its session")
    f.native.hold = true
    const again = await host.settleHistoryCopies(0)
    assert.deepEqual(again.journals.map((entry) => entry.id).sort(), [refused, twoSessions].sort(), "the refused holds are asked again; the journal kept for its own reason is skipped")
    assert.equal(again.moved, 2)
    assert.equal(copiedBaseBytes(f.journals, refused), 0)
    assert.equal(copiedBaseBytes(f.journals, twoSessions), 0, "the two-session journal names a span of its first session")
    assert.ok(copiedBaseBytes(f.journals, elsewhere) > 0)
    await host.stop()
    console.log("PASS: the sweep retries a refused hold, moves a conversation that went on in two sessions, and skips what keeps its copy for its own reason")
  } finally {
    await f.cleanup()
  }
}

/**
 * A session its harness deleted before the record store took it, which the
 * catalog serves only as Mako's archive copy (`copyOnly`), keeps the journal's
 * copy as all there is, and the sweep doesn't ask again until the journal or
 * the session changes.
 */
async function remembersCopyOnly() {
  const f = fixture()
  f.native.hold = false
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => f.native.holds.length === 1, "asked")
    await first.stop()
    const page = f.native.page!
    f.native.page = { ...page, ref: { ...page.ref, archived: true, copyOnly: true } }
    const host = f.host()
    const once = await host.settleHistoryCopies(0)
    assert.equal(once.journals.find((entry) => entry.id === id)?.keptBecause,
      "its session is gone from its harness, and Mako's records never held it: the copy is all there is", JSON.stringify(once))
    const holds = f.native.holds.length
    const reads = f.native.reads
    const again = await host.settleHistoryCopies(0)
    assert.equal(again.copies, 0, "an unchanged journal of an unchanged copy-only session isn't opened again")
    assert.equal(f.native.holds.length, holds, "nor is its session held again")
    assert.equal(f.native.reads, reads, "nor read again")
    // Its harness has it again: the session's file changed, so the sweep asks, and the store takes it.
    writeFileSync(f.path, "given back")
    f.native.page = page
    f.native.hold = true
    const back = await host.settleHistoryCopies(0)
    assert.equal(back.moved, 1, JSON.stringify(back))
    assert.equal(copiedBaseBytes(f.journals, id), 0)
    await host.stop()
    console.log("PASS: a copy-only session keeps its copy, and the sweep asks again only once its session changes")
  } finally {
    await f.cleanup()
  }
}

/**
 * A conversation that went on in two sessions moves onto its first though a
 * newer decoder words an event of it otherwise (Codex's "Interrupted" lost its
 * "interrupted" detail); one whose session holds other turns keeps its copy,
 * and isn't read again while neither it nor its session changes.
 */
async function spansThroughRewording() {
  const f = fixture()
  const reworded = randomUUID()
  const other = randomUUID()
  try {
    const stopped = (detail?: string) => ({ type: "event" as const, id: "#1:0", label: "Interrupted", ...detail && { detail } })
    const page = f.native.page!
    const kept = { ...page, entries: [...page.entries, stopped("interrupted")], total: page.entries.length + 1 }
    f.native.page = { ...page, entries: [...page.entries, stopped()], total: page.entries.length + 1 }
    for (const [id, base] of [[reworded, kept], [other, { ...kept, entries: kept.entries.map((entry, index) => index === 1 ? { ...entry, text: "another answer" } : entry) }]] as const) {
      const second = randomUUID()
      const journal = new LiveJournal(f.journals, id)
      journal.commit({
        session: { id, harness, nativeId: "native-2", cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
        revision: 1, createdAt: Date.now(), threadPath: f.path, base,
        blocks: [{ type: "text", text: "an answer from the second session" }], permissions: [], requests: [],
        control: { merges: [], activeBindingId: second, transfers: [], bindings: [
          { id, provider: harness, nativeId: "native-1", path: f.path, coveredBlocks: 0, includesBase: true },
          { id: second, provider: harness, nativeId: "native-2", path: `${f.path}.second`, coveredBlocks: 1, includesBase: false },
        ] },
      })
      journal.close()
    }
    const host = f.host()
    const once = await host.settleHistoryCopies(0)
    assert.equal(once.journals.find((entry) => entry.id === reworded)?.keptBecause, undefined, JSON.stringify(once))
    assert.equal(copiedBaseBytes(f.journals, reworded), 0, "an event worded otherwise is the same turn")
    assert.equal(once.journals.find((entry) => entry.id === other)?.keptBecause, "its session, read again, holds other turns than the history it keeps")
    const reads = f.native.reads
    const again = await host.settleHistoryCopies(0)
    assert.equal(again.copies, 0, "a copy kept for its session's turns isn't read again while neither changes")
    assert.equal(f.native.reads, reads)
    writeFileSync(f.path, "the harness went on")
    const changed = await host.settleHistoryCopies(0)
    assert.deepEqual(changed.journals.map((entry) => entry.id), [other], "its session changed: asked again")
    await host.stop()
    console.log("PASS: an event a newer decoder words otherwise doesn't keep a copy, and a copy kept for its session's turns is remembered until the session changes")
  } finally {
    await f.cleanup()
  }
}

/**
 * A journal the sweep couldn't let go, as a window showed it, stamps as what it wrote; let go later with nothing
 * written, it stamps by its files, and the next sweep doesn't read it in again. Kept as the open stamp, it was read
 * again (gate 24 on Linux, 2026-12-08: a journal pinned for a moment while the sweep released it, let go by the
 * memory's own sweep before the next).
 */
async function keptOpenThenLetGo() {
  const f = fixture({ memory: { bytes: 128 * 1024 * 1024, recent: 0, sweepMs: 20, idleMs: 0 } })
  const id = randomUUID()
  const next = randomUUID()
  try {
    const journal = new LiveJournal(f.journals, id)
    journal.commit({
      session: { id, harness, nativeId: "native-2", cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
      revision: 1, createdAt: Date.now(), threadPath: `${f.path}.second`, base: pageOf(f.path, ["an ask", "an answer"]),
      blocks: [{ type: "text", text: "an answer from another session" }], permissions: [], requests: [],
      control: { merges: [], activeBindingId: next, transfers: [], bindings: [
        { id, provider: harness, nativeId: "native-2", path: `${f.path}.second`, coveredBlocks: 0, includesBase: false },
        { id: next, provider: harness, nativeId: "native-3", path: `${f.path}.third`, coveredBlocks: 1, includesBase: false },
      ] },
    })
    await journal.close()
    const host = f.host()
    f.shown.add(id)
    const first = await host.settleHistoryCopies(0)
    assert.deepEqual(first.journals.map((entry) => entry.id), [id])
    assert.ok(host.residency().memory.held.some((held) => held.conversation === id), "a window shows it: it stays in memory")
    f.shown.delete(id)
    await waitFor(() => !host.residency().memory.held.some((held) => held.conversation === id), "the memory's sweep lets it go")
    await host.journalsCompacted()
    const second = await host.settleHistoryCopies(0)
    assert.deepEqual(second.journals.map((entry) => entry.id), [], "let go with nothing written: not read in again")
    await host.stop()
    console.log("PASS: a journal the sweep left open, let go later with nothing written, isn't read in again")
  } finally {
    await f.cleanup()
  }
}

/**
 * A store shaped like the person's of 2026-11-27: 328 journals, 24 of them keeping copies (20 to 4,000 entries) for
 * reasons of their own, one conversation running. The sweep waited for that turn to end before every journal and, its
 * turn waiting on an approval, stayed open 14 hours; then, bounded, it left every copy where it was while any turn ran,
 * which on a Mac whose Fins always run was every sweep. Now it moves each copy whose own conversation is quiet while
 * the turn works on, keeps the loop turning, and opens none of them again after a reader of every journal left their
 * logs touched and empty.
 */
async function sweepsAStoreLikeThePerson() {
  const f = fixture()
  const running = randomUUID()
  const kept: string[] = []
  try {
    const page = f.native.page!
    const sizes = [20, 40, 60, 110, 180, 240, 500, 520, 790, 850, 970, 1_340, 1_640, 1_930, 2_000, 2_200, 2_600, 2_900, 3_100, 3_300, 3_500, 3_700, 3_900, 4_000]
    for (const [index, size] of sizes.entries()) {
      const id = randomUUID()
      const next = randomUUID()
      kept.push(id)
      const base = pageOf(f.path, Array.from({ length: size }, (_, entry) => `turn ${entry} of journal ${index}: ${"words ".repeat(8)}`))
      const journal = new LiveJournal(f.journals, id)
      journal.commit({
        session: { id, harness, nativeId: "native-2", cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
        revision: 1, createdAt: Date.now() - index * 1_000, threadPath: `${f.path}.second`, base,
        blocks: [{ type: "text", text: "an answer from another session" }], permissions: [], requests: [],
        control: { merges: [], activeBindingId: next, transfers: [], bindings: [
          { id, provider: harness, nativeId: "native-2", path: `${f.path}.second`, coveredBlocks: 0, includesBase: false },
          { id: next, provider: harness, nativeId: "native-3", path: `${f.path}.third`, coveredBlocks: 1, includesBase: false },
        ] },
      })
      journal.close()
    }
    for (let index = 0; index < 303; index++) {
      const id = randomUUID()
      const journal = new LiveJournal(f.journals, id)
      journal.commit({
        session: { id, harness, nativeId: `native-plain-${index}`, cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
        revision: 1, createdAt: Date.now(), threadPath: `${f.path}.${index}`, base: null,
        blocks: [{ type: "text", text: "a conversation with no copy" }], permissions: [], requests: [],
      })
      journal.close()
    }
    const host = f.host()
    await host.capture(running, f.path)
    await waitFor(() => Boolean(host.snapshot(running)?.baseSource), "the running conversation's own copy goes at capture")
    host.submit(running, randomUUID(), "a long turn")
    await waitFor(() => f.sent.length === 1, "a turn runs")
    assert.ok(host.hasActiveWork(), JSON.stringify(host.lifecycleWork()))
    assert.equal(page.entries.length, 4)

    // A turn at work, as a Mac whose Fins always run has one: the sweep moves every other copy meanwhile, a pause
    // apart and with the loop turning, and leaves only the working conversation's own for a sweep that finds it quiet.
    // The loop is judged by the CPU its thread used in its busiest gap (`longestHold`), with a loose bound on the clock.
    // By the clock alone (`monitorEventLoopDelay`, under 500 ms) it failed twice on a Linux runner on 2026-12-06, at 503
    // and 512 ms, beside another lane, where a Mac reads 17 ms by the clock and 16 of CPU, beside two more copies of this
    // test as well. The holds this guards against were the loop's own work: a few hundred journals measured in one go
    // held it 136 ms, and a 150 MB copy measured at once 150 (`settleNow`), each over this budget.
    let busy!: Awaited<ReturnType<typeof host.settleHistoryCopies>>
    const hold = await longestHold(async () => { busy = await host.settleHistoryCopies(0, 300) })
    // The running conversation's own rows stay until its journal closes: it counts as a copy too.
    assert.equal(busy.copies, kept.length + 1, JSON.stringify({ ...busy, journals: busy.journals.length }))
    assert.equal(busy.deferred, 1, "only the conversation at work keeps its copy for now")
    assert.deepEqual(busy.journals.map((entry) => entry.id).sort(), [...kept].sort(), "every other copy is looked at while the turn works")
    for (const entry of busy.journals)
      assert.equal(entry.keptBecause, "the conversation went on in 2 sessions, none of them the one its history came from")
    const held = `its busiest gap used ${Math.round(hold.busiest.cpuMs)} ms of the loop's CPU, its longest ran ${Math.round(hold.ms)} ms by the clock`
    assert.ok(hold.busiest.cpuMs < 100, `the sweep left the loop free: ${held}`)
    assert.ok(hold.ms < 3_000, `the sweep left the loop free: ${held}`)
    assert.ok(host.workOf(running) && host.workOf(running)!.status !== "waiting", "the turn works on, undisturbed")
    assert.equal(f.sent.length, 1, "nothing more sent to it")
    const stillBusy = await host.settleHistoryCopies(0, 300)
    assert.deepEqual([stillBusy.deferred, stillBusy.journals.length], [1, 0], "the next sweep while it works: only it waits, nothing read again")

    // The turn waits on the person's approval: nothing runs in it, so its copy goes too.
    host.observe({ type: "live-permission", request: { id: "approve-1", observationId: "approve-1-0", sessionId: running, title: "Run the build", options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }] } })
    await waitFor(() => host.snapshot(running)?.permissions.length === 1, "the approval is asked")
    const swept = await host.settleHistoryCopies(0, 300)
    assert.equal(swept.deferred, 0, JSON.stringify({ ...swept, journals: swept.journals.length }))
    assert.deepEqual(swept.journals.map((entry) => entry.id), [running], "the conversation that worked, once quiet")
    // Its log moved into its file by a checkpoint, as the worker does a moment after a commit and again as the journal
    // gives up its place there: nothing in it changed. Landing after the sweep's stamp, it had the next sweep read the
    // conversation in again (gate 34 on Linux, 2026-12-03).
    const checkpoint = new DatabaseSync(join(f.journals, `${running}.sqlite`))
    checkpoint.exec("PRAGMA wal_checkpoint(PASSIVE)")
    checkpoint.close()

    // Every journal read once by another reader (the rewind budget reads them all, read-only): none is opened again.
    for (const name of readdirSync(f.journals).filter((file) => file.endsWith(".sqlite"))) {
      const db = new DatabaseSync(join(f.journals, name), { readOnly: true })
      db.prepare("SELECT count(*) FROM sqlite_master").get()
      db.close()
    }
    const reads = f.native.reads
    const again = await host.settleHistoryCopies(0, 300)
    assert.equal(again.copies, 0, `a journal only read since isn't measured or opened again: ${JSON.stringify(again.journals.map((entry) => entry.id))}`)
    assert.equal(f.native.reads, reads)
    await host.stop()
    console.log(`PASS: a sweep over 328 journals moves every copy but the working conversation's while a turn works on (${held}), that one once it waits on the person, and doesn't open its 24 kept copies again`)
  } finally {
    await f.cleanup()
  }
}

/** A session nobody has any more is shown as unreadable, and messages still go. */
async function unreadable() {
  const f = fixture()
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => Boolean(first.snapshot(id)?.baseSource), "held")
    await first.stop()
    f.native.page = null
    const second = f.host()
    second.snapshot(id)
    await waitFor(() => Boolean(second.snapshot(id)?.historyFailure), "the failure is shown")
    assert.equal(second.snapshot(id)!.base, null)
    const batch = f.events.find((event) => event.type === "live-batch" && event.batch.id === id && Boolean(event.batch.historyFailure))
    assert.ok(batch, "windows hear of the failure")
    second.submit(id, randomUUID(), "still there?")
    await waitFor(() => f.sent.length === 1, "a message goes without the history")
    await second.stop()
    console.log("PASS: unreadable history is shown and doesn't block messages")
  } finally {
    await f.cleanup()
  }
}

/** Without the record store's word, the journal keeps its copy. */
/**
 * A conversation that went on in two sessions keeps no copy of its history:
 * it names the span of its first session the history is, proven exact when
 * held, and reads it back from the session while the session still begins
 * so, else from what the record store had captured, else says why not.
 */
async function spansSessions() {
  const f = fixture()
  const id = randomUUID()
  const second = randomUUID()
  try {
    const page = f.native.page!
    const journal = new LiveJournal(f.journals, id)
    journal.commit({
      session: { id, harness, nativeId: "native-2", cwd: "/tmp", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
      revision: 1, createdAt: Date.now(), threadPath: f.path, base: page,
      blocks: [{ type: "user", requestId: randomUUID(), text: "asked the second session" }, { type: "text", text: "an answer from the second session" }],
      permissions: [], requests: [],
      control: { merges: [], activeBindingId: second, transfers: [], bindings: [
        { id, provider: harness, nativeId: "native-1", path: f.path, coveredBlocks: 0, includesBase: true },
        { id: second, provider: harness, nativeId: "native-2", path: `${f.path}.second`, coveredBlocks: 2, includesBase: false },
      ] },
    })
    journal.close()
    const first = f.host()
    const swept = await first.settleHistoryCopies(0)
    assert.equal(swept.moved, 1, JSON.stringify(swept))
    const source = first.snapshot(id)!.baseSource!
    assert.equal(source.span?.entries, page.entries.length, "the span is the history's record entries")
    assert.equal(copiedBaseBytes(f.journals, id), 0)
    await first.stop()

    // The first session went on outside Mako: the span is still how it begins.
    f.native.page = pageOf(f.path, ["first ask", "first answer", "second ask", "second answer", "asked in a terminal", "answered there"])
    const grown = f.host()
    await grown.refreshedSnapshot(id)
    assert.deepEqual(grown.snapshot(id)!.base!.entries, page.entries, "read back as the span it was, not the turns the session took since")
    await grown.stop()

    // Its harness rewrote it: the record store gives the span as it was captured.
    f.native.page = pageOf(f.path, ["rewound ask", "another answer"])
    const rewritten = f.host()
    await rewritten.refreshedSnapshot(id)
    assert.deepEqual(rewritten.snapshot(id)!.base!.entries, page.entries, "read from Mako's records as the conversation continued it")
    await rewritten.stop()

    // Neither holds it: the conversation says so, and keeps its live turns.
    f.native.captured = []
    const lost = f.host()
    await lost.refreshedSnapshot(id)
    assert.equal(lost.snapshot(id)!.base, null)
    assert.match(lost.snapshot(id)!.historyFailure ?? "", /rewritten since this conversation went on in another/)
    assert.equal(lost.snapshot(id)!.blocks.length, 2)
    await lost.stop()
    console.log("PASS: a conversation that went on in two sessions names a span of the first, proven when held, read back while the session begins so, else from Mako's records")
  } finally {
    await f.cleanup()
  }
}

async function keepsWithoutHold() {
  const f = fixture()
  f.native.hold = false
  const id = randomUUID()
  try {
    const first = f.host()
    await first.capture(id, f.path)
    await waitFor(() => f.native.holds.length === 1, "asked")
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(first.snapshot(id)!.baseSource, undefined)
    assert.ok(copiedBaseBytes(f.journals, id) > 0, "the copy stays")
    await first.stop()
    const second = f.host()
    assert.deepEqual(second.snapshot(id)!.base!.entries, f.native.page!.entries, "the copy reads as before")
    await second.stop()
    console.log("PASS: a session the record store doesn't hold keeps its copy")
  } finally {
    await f.cleanup()
  }
}

await dropsAndReadsBack()
await materializesWhenPartial()
await keepsRows()
await staleViewThenRefresh()
await readsGrowth()
await waitsForASaidBlock()
await followsMovedSession()
await settlesMovedCopy()
await sweepsAgain()
await remembersCopyOnly()
await spansThroughRewording()
await spansSessions()
await sweepsAStoreLikeThePerson()
await keptOpenThenLetGo()
await unreadable()
await keepsWithoutHold()
