/**
 * A turn's record copy lands on the host that owns the conversation as the turn ends, once, whether anyone reads it or
 * not; a read moves nothing. When every read merged the record, a turn nobody read left the page without its record's
 * copy, and the first read after each turn's end (another device's offline copy taking its newest page, a window
 * opening it) moved the page for every reader on every device: a long conversation's watcher on a route that can't
 * carry what changed read its whole window again for each such read.
 *
 * A record moved outside Mako (its CLI continuing the session) lands as its store says so, and a conversation a read
 * loads from disk is merged as it loads, since no event of its own could land a move made meanwhile.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { ThreadPage } from "@mako/sessions"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const root = mkdtempSync(join(tmpdir(), "mako-record-copy-"))
const waitFor = async (check: () => boolean, message: string) => {
  for (let i = 0; i < 200 && !check(); i++) await delay(5)
  assert.ok(check(), message)
}
try {
  const id = randomUUID()
  const nativePath = join(root, "native-session")
  let emit: ((event: LiveDriverEvent) => void) | undefined
  const turn = (index: number): ThreadPage["entries"] => [
    { type: "user", id: `u${index}`, text: `Question ${index}` },
    { type: "text", id: `a${index}`, text: `Answer ${index}` },
  ]
  // The harness's record: it holds each turn by the time the turn ends.
  let record: ThreadPage["entries"] = []
  let reads = 0
  let requestMoves: (() => void) | undefined
  const session = (bindingId: string, status: LiveSessionState["status"] = "ready", nativeRunId?: string): LiveSessionState => ({
    id: bindingId, nativeId: "native-session", nativePath, harness: "test-provider", cwd: root,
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
      return session(options.conversationId)
    },
    prompt: async (bindingId, text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      const index = record.length / 2
      emit?.({ type: "live-session", session: session(bindingId, "running") })
      emit?.({ type: "live-update", id: bindingId, update: { kind: "text", text: `Answer ${index}` } })
      record = [...record, { type: "user", id: `u${index}`, text }, { type: "text", id: `a${index}`, text: `Answer ${index}` }]
      emit?.({ type: "live-session", session: session(bindingId) })
      // Its request moves a moment after the session says the turn ended (a harness names the turn's run as its prompt
      // call returns; the host saves the turn's checkpoint into it): while the turn's record copy is read.
      await new Promise<void>((resolve) => { requestMoves = resolve })
      emit?.({ type: "live-session", session: session(bindingId, "ready", `run-${index}`) })
    },
    permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
  }
  const events: HostEvent[] = []
  const owner = (journals: string) => new LiveConversations({
    appPath: root, root: journals, driver: () => driver, emit: (event) => events.push(event),
    checkpoint: async () => `checkpoint-${record.length}`,
    history: async () => {
      reads++
      const moves = requestMoves
      requestMoves = undefined
      if (moves) {
        moves()
        await delay(20)
      }
      return {
        ref: { harness: "test-provider", nativeId: "native-session", path: nativePath, bytes: record.length },
        entries: record, start: 0, total: record.length, hasEarlier: false, checkpoint: record.length,
      }
    },
  })
  /** The batches since `from` that moved the page: each one every reader of the conversation takes. */
  const pageMoves = (from: number) => events.slice(from).filter((event) => event.type === "live-batch" && event.batch.id === id &&
    (event.batch.base !== undefined || event.batch.historyChanged === true))
  const journals = join(root, "journals")
  const host = owner(journals)
  try {
    await host.start("test-provider", root, { conversationId: id })
    for (const index of [0, 1]) {
      const from = events.length
      host.submit(id, randomUUID(), `Question ${index}`)
      await waitFor(() => host.snapshot(id)?.requests[index]?.status === "completed", `turn ${index} did not complete`)
      // Nobody reads the conversation: the page holds the turn's record copy all the same.
      await waitFor(() => host.snapshot(id)?.base?.entries.length === record.length, `turn ${index}'s record copy did not land as it ended`)
      const landed = host.snapshot(id)!
      assert.deepEqual(landed.base?.entries.map((entry) => entry.id), ["u0", "a0", "u1", "a1"].slice(0, 2 * (index + 1)))
      assert.equal(landed.baseCoveredBlocks, landed.blocks.length, "the page covers every block of the turn")
      assert.equal(pageMoves(from).length, 1, `turn ${index}'s copy moved the page once`)

      // A read after it moves nothing, and reads no record: what it answers with is what the turn's end left.
      const readsBefore = reads
      const afterTurn = events.length
      const read = await host.windowSnapshot(id)
      assert.equal(read?.base, landed.base, "a read answers with the page the turn's end left")
      assert.equal(host.snapshot(id)?.revision, landed.revision, "a read moves no revision")
      assert.deepEqual(pageMoves(afterTurn), [], "a read moves the page for no reader")
      assert.equal(reads, readsBefore, "a read reads no record")
      await host.readSnapshot(id)
      assert.equal(reads, readsBefore, "nor does another device's read of the conversation")
    }

    // The session continued in its CLI: a read alone takes nothing of it, and it lands as its store says it moved.
    record = [...record, ...turn(2)]
    await host.windowSnapshot(id)
    assert.equal(host.snapshot(id)?.base?.entries.length, 4, "a read doesn't merge a record moved outside Mako")
    const moved = events.length
    host.discoverNativePaths({ harness: "test-provider", nativeId: "native-session" })
    await waitFor(() => host.snapshot(id)?.base?.entries.length === 6, "the moved record did not land as its store said so")
    assert.equal(pageMoves(moved).length, 1)
  } finally {
    await host.close(id)
    await host.stop()
  }

  // Moved again while the conversation is on disk: the read that loads it merges it, as nothing else could have.
  record = [...record, ...turn(3)]
  const later = owner(journals)
  try {
    const read = await later.windowSnapshot(id)
    assert.equal(read?.base?.entries.length, 8, "a conversation loaded from disk is merged as it loads")
    const readsBefore = reads
    await later.windowSnapshot(id)
    assert.equal(reads, readsBefore, "and once held, a read reads no record")
  } finally {
    await later.stop()
  }
  console.log("Record copy at turn end: a turn's record copy lands as it ends with nobody reading, once; a read moves nothing; a record moved outside Mako lands as its store says so, or as a read loads it from disk")
} finally {
  rmSync(root, { recursive: true, force: true })
}
