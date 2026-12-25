/**
 * A turn's record merge never keeps a base over a live block still waiting for its batch. An update the harness sends
 * while the record is read waits in the conversation's queue for its frame, not in its blocks, so a merge that checks
 * only the snapshot can't see it. Past what the record covers, a block from a turn means the record may already hold
 * it: the merge would keep a base with it, and the queued block would then land after that base, twice in the
 * conversation. Sent before the read, the same update makes the merge wait, and the conversation holds it once.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { capturedThread } from "@mako/host/conversations/live-context"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const waitFor = async (check: () => boolean, message: string) => {
  for (let i = 0; i < 400 && !check(); i++) await delay(5)
  assert.ok(check(), message)
}

/** The harness's late tool call: it streams one block and its record gains the entry. */
const LATE = "call-late"
const late = { kind: "tool", id: LATE, title: "Note", name: "Note", status: "completed", output: "noted" } as const
const lateEntry: Entry = { type: "tool", id: LATE, name: "Note", status: "completed", input: "" }

/**
 * One turn, merged; then the harness sends a late block and its record gains it, `during` the merge's read of the
 * record or before it. Says how many times the conversation holds the block once every batch has gone out.
 */
async function lateBlock(during: boolean): Promise<{ shown: number; base: number; covered: number; blocks: number }> {
  const root = mkdtempSync(join(tmpdir(), "mako-record-merge-pending-"))
  try {
    const id = randomUUID()
    const nativePath = join(root, "native-session")
    let entries: Entry[] = []
    let version = 0
    const record = (next: Entry[]) => { entries = next; version++ }
    let emit: ((event: LiveDriverEvent) => void) | undefined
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
        binding = bindingId
        emit?.({ type: "live-session", session: session(bindingId, "running", "run-0") })
        emit?.({ type: "live-update", id: bindingId, update: { kind: "text", text: "Answer 0" } })
        record([...entries, { type: "user", id: "u0", text }, { type: "text", id: "a0", text: "Answer 0" }])
        emit?.({ type: "live-session", session: session(bindingId) })
      },
      permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
    }
    let binding: string | undefined
    let underRead: (() => void) | undefined
    const host = new LiveConversations({
      appPath: root, root: join(root, "journals"), driver: () => driver, emit: () => {},
      checkpoint: async () => "checkpoint-0",
      history: async (path, before): Promise<ThreadPage> => {
        // The late block comes as the merge reads the record: the harness wrote it, then said it.
        const sending = underRead
        underRead = undefined
        sending?.()
        const end = before ?? entries.length
        return {
          ref: { harness: "test-provider", nativeId: "native-session", path, bytes: version },
          entries: entries.slice(0, end), start: 0, total: entries.length, hasEarlier: false, checkpoint: version, translator: "t-1",
        }
      },
    })
    try {
      await host.start("test-provider", root, { conversationId: id })
      host.submit(id, "00000000-0000-4000-8000-000000000000", "Question 0")
      await waitFor(() => host.snapshot(id)?.requests[0]?.status === "completed", "the turn did not complete")
      await host.windowSnapshot(id)
      assert.equal(host.snapshot(id)!.baseCoveredBlocks, host.snapshot(id)!.blocks.length, "the turn's merge covers its blocks")
      const send = () => {
        record([...entries, lateEntry])
        emit?.({ type: "live-update", id: binding!, update: late })
      }
      if (during) underRead = send
      else {
        send()
        await waitFor(() => host.snapshot(id)!.blocks.some((block) => block.type === "tool" && block.id === LATE), "the late block was not flushed")
      }
      await host.windowSnapshot(id)
      // Every batch out: the frame, and the long answer's pace, are well past.
      await delay(300)
      const snapshot = host.snapshot(id)!
      const shown = capturedThread(snapshot, 0, true).entries.filter((entry) => entry.type === "tool" && entry.id === LATE).length
      const base = snapshot.base?.entries.filter((entry) => entry.type === "tool" && entry.id === LATE).length ?? 0
      return { shown, base, covered: snapshot.baseCoveredBlocks ?? 0, blocks: snapshot.blocks.length }
    } finally {
      await host.close(id)
      await host.stop()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const before = await lateBlock(false)
assert.equal(before.shown, 1, `a late block sent before the read is in the conversation once (${JSON.stringify(before)})`)
const during = await lateBlock(true)
assert.equal(during.shown, 1, `a late block sent while the record is read is in the conversation once, as one sent before it (${JSON.stringify(during)})`)
console.log(`Record merge pending: a block waiting for its batch as the record is read is in the conversation once (before ${JSON.stringify(before)}, during ${JSON.stringify(during)})`)
