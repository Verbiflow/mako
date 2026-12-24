/**
 * A record merge is fenced on what it read, not on the whole snapshot. A turn's conversation moves just after its
 * session settles (its run named, its request's checkpoint saved), as the read that merges the turn's record copy is
 * out. A fence on the whole snapshot threw that merge away, so the page stayed without the turn, and the next read
 * merged it again and moved the page for every reader. A block added meanwhile still fences it, since the record may have gone on with it
 * (`test-base-source.ts`).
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

const root = mkdtempSync(join(tmpdir(), "mako-record-merge-fence-"))
const waitFor = async (check: () => boolean, message: string) => {
  for (let i = 0; i < 200 && !check(); i++) await delay(5)
  assert.ok(check(), message)
}
try {
  const id = randomUUID()
  const nativePath = join(root, "native-session")
  let emit: ((event: LiveDriverEvent) => void) | undefined
  let binding = ""
  // The harness's record: it holds each turn by the time the turn ends.
  let record: ThreadPage["entries"] = []
  let reads = 0
  let whileRead: (() => void) | undefined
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
      binding = options.conversationId
      return session(options.conversationId)
    },
    prompt: async (bindingId, text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      const index = record.length / 2
      emit?.({ type: "live-session", session: session(bindingId, "running") })
      emit?.({ type: "live-update", id: bindingId, update: { kind: "text", text: `Answer ${index}` } })
      record = [...record, { type: "user", id: `u${index}`, text }, { type: "text", id: `a${index}`, text: `Answer ${index}` }]
      emit?.({ type: "live-session", session: session(bindingId) })
    },
    permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
  }
  const events: HostEvent[] = []
  const host = new LiveConversations({
    appPath: root, root: join(root, "journals"), driver: () => driver, emit: (event) => events.push(event),
    checkpoint: async () => `checkpoint-${record.length}`,
    history: async () => {
      reads++
      const during = whileRead
      whileRead = undefined
      if (during) {
        during()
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
  try {
    await host.start("test-provider", root, { conversationId: id })
    host.submit(id, randomUUID(), "Question 0")
    await waitFor(() => host.snapshot(id)?.requests[0]?.status === "completed", "the turn did not complete")
    assert.notEqual(host.snapshot(id)?.base?.entries.length, record.length, "the turn's record copy is still to merge")

    // A read merges it. While it reads the record, the conversation moves under it: its harness names the turn's run.
    whileRead = () => emit?.({ type: "live-session", session: session(binding, "ready", "run-0") })
    const before = host.snapshot(id)!
    const from = events.length
    const readsBefore = reads
    await host.windowSnapshot(id)
    assert.equal(reads, readsBefore + 1)
    const merged = host.snapshot(id)!
    assert.equal(merged.session.nativeRunId, "run-0", "the conversation moved while the record was read, and keeps that move")
    assert.ok(merged.revision > before.revision)
    assert.deepEqual(merged.base?.entries.map((entry) => entry.id), ["u0", "a0"], "the merge lands though the conversation moved under it")
    assert.equal(merged.baseCoveredBlocks, merged.blocks.length, "the page covers every block of the turn")
    assert.equal(pageMoves(from).length, 1, "the page moved once")

    // The next read finds nothing to merge: it moves the page for no reader.
    const after = events.length
    await host.windowSnapshot(id)
    assert.deepEqual(pageMoves(after), [], "a read after the merge moves nothing")
  } finally {
    await host.close(id)
    await host.stop()
  }
  console.log("Record merge fence: a turn's record copy lands though the conversation moves while the record is read, and the next read moves nothing")
} finally {
  rmSync(root, { recursive: true, force: true })
}
