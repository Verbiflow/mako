/**
 * A record merge lands when its read ends, whatever frames flushed meanwhile into blocks it covers. A call still
 * running after its turn streams its output, and each frame flushes what it sent into the call's block, under what the
 * merge covers: the merge takes that block from the record, so the flush changes nothing it keeps, as the same update
 * still waiting for its frame doesn't (`scripts/test-record-merge-pending.ts`). Thrown away for it, a merge whose read
 * outlasted a frame never landed while the call streamed. The merge lands on the conversation as it is then, never as
 * it was when the read began: the call's block keeps its newest output, and the conversation shows the record's copy
 * of it, as of every block the merge covers, until the next merge. A block added past what the merge covers is still a
 * change: the record may hold it, and it would show twice.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import type { LiveUpdate } from "@mako/sessions/live-content"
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

/** What the harness sends while each read is under way, as its record gains it, and the entries of it a reader looks for. */
interface During {
  updates(read: number): LiveUpdate[]
  recorded(entries: Entry[], read: number): Entry[]
  is(entry: Entry): boolean
  /** The harness starts a turn of its own as it writes, and says what it wrote only once the read is done. */
  turn?: LiveUpdate[]
  request?: "checkpoint" | "dispatch"
  scenario?: "completion" | "reload"
}

const output = (read: number) => `first line${Array.from({ length: read }, (_, line) => `\nline ${line + 2}`).join("")}`
/** What the stream says of the call ahead of its record, which gains it only at the next read. */
const ahead = "\nstill streaming"
/** More output of the turn's call, still running: a block the merge covers. The stream says a line more than the record. */
const moreOutput: During = {
  updates: (read) => [{ kind: "tool-update", id: "watch", output: output(read) + ahead }],
  recorded: (entries, read) => entries.map((entry) => entry.type === "tool" && entry.id === "watch" ? { ...entry, output: output(read) } : entry),
  is: (entry) => entry.type === "tool" && entry.id === "watch",
}
/** A call the turn didn't make, sent during the first read only: a block past what the merge covers. */
const lateCall: During = {
  updates: (read) => read === 1 ? [{ kind: "tool", id: "call-late", title: "Note", name: "Note", status: "completed", output: "noted" }] : [],
  recorded: (entries, read) => read === 1 ? [...entries, { type: "tool", id: "call-late", name: "Note", status: "completed", input: "" }] : entries,
  is: (entry) => entry.type === "tool" && entry.id === "call-late",
}

/**
 * The turn's answer withdrawn and another said in its place in one batch, during the first read, before the record
 * catches up: the batch takes what the merge covers down with the answer, and the new answer stands past it.
 */
const answerSwapped: During = {
  updates: (read) => read === 1 ? [{ kind: "retract", ids: ["a0"] }, { kind: "text", id: "a1", text: "Answer 1 instead" }] : [],
  recorded: (entries) => entries,
  is: (entry) => entry.type === "text" && entry.text === "Answer 1 instead",
}
/** A turn the harness starts of its own during the read: its record goes on past the blocks before it says so. */
const ownTurn: During = {
  updates: () => [],
  recorded: (entries) => [...entries, { type: "text", id: "own", text: "Something it started on its own." }],
  is: (entry) => entry.type === "text" && entry.text === "Something it started on its own.",
  turn: [{ kind: "text", id: "own", text: "Something it started on its own." }],
}

/** What a window read leaves: whether the merge landed on the record as read, and how the conversation holds `is`. */
interface Read { landed: boolean; shown: number; base: number; covered: number; blocks: number; output?: string; seen?: string }

/**
 * One turn, merged; then `reads` window reads, during each of which the harness sends `during` and its record gains
 * it, and the read ends only once that update's frame has flushed it into the blocks.
 */
async function read(during: During, reads: number): Promise<Read[]> {
  const root = mkdtempSync(join(tmpdir(), "mako-record-merge-read-ends-"))
  try {
    const id = randomUUID()
    const nativePath = join(root, "native-session")
    let entries: Entry[] = []
    let version = 0
    const record = (next: Entry[]) => { entries = next; version++ }
    let emit: ((event: LiveDriverEvent) => void) | undefined
    let binding: string | undefined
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
        emit?.({ type: "live-update", id: bindingId, update: { kind: "tool", id: "watch", title: "Watch", name: "Watch", status: "in_progress", output: output(0) } })
        emit?.({ type: "live-update", id: bindingId, update: { kind: "text", id: "a0", text: "Answer 0" } })
        record([...entries, { type: "user", id: "u0", text }, { type: "tool", id: "watch", name: "Watch", status: "in_progress", input: "", output: output(0) },
          { type: "text", id: "a0", text: "Answer 0" }])
        emit?.({ type: "live-session", session: session(bindingId) })
      },
      permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
    }
    let underRead: (() => Promise<void>) | undefined
    const host = new LiveConversations({
      appPath: root, root: join(root, "journals"), driver: () => driver, emit: () => {},
      checkpoint: async () => "checkpoint-0",
      history: async (path, before): Promise<ThreadPage> => {
        const sending = underRead
        underRead = undefined
        await sending?.()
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
      const results: Read[] = []
      for (let at = 1; at <= reads; at++) {
        // The harness writes, then says it, and its frame flushes it before the read ends: the read outlasted a frame.
        underRead = async () => {
          const started = host.snapshot(id)!
          const updates = during.updates(at)
          record(during.recorded(entries, at))
          if (during.turn) {
            emit?.({ type: "live-session", session: session(binding!, "running", "run-own") })
            await waitFor(() => host.snapshot(id)!.revision > started.revision, "the harness's turn was not flushed during the read")
          }
          if (during.scenario === "reload") host["records"].get(id)!.generation++
          if (during.request) {
            const resident = host["records"].get(id)!
            resident.snapshot = {
              ...resident.snapshot,
              requests: resident.snapshot.requests.map(request => during.request === "dispatch"
                ? { ...request, status: "dispatching" }
                : { ...request, snapshots: { before: { kind: "unavailable", reason: "before" }, after: { kind: "unavailable", reason: "after" } } }),
            }
          }
          if (!updates.length) return
          emit?.({ type: "live-updates", id: binding!, updates })
          await waitFor(() => host.snapshot(id)!.revision > started.revision, "the update was not flushed during the read")
        }
        if (during.scenario === "completion") {
          const resident = host["records"].get(id)!
          const bindingId = resident.snapshot.control!.bindings[0]!.id
          resident.snapshot = {
            ...resident.snapshot,
            requests: resident.snapshot.requests.map(request => ({
              ...request, status: "interrupted", interruption: { reason: "host-crashed", at: 1 }, nativeRun: { bindingId, runId: "run-0" },
            })),
          }
          const applied = await host["sources"].refreshCompletedCut(id, resident.snapshot.requests[0]!)
          assert.equal(applied, !during.request, "completion requires the same interrupted request throughout the read")
        } else {
          await host.windowSnapshot(id)
        }
        if (during.scenario) assert.equal(underRead, undefined, "the record was read")
        if (during.turn) {
          const read = host.snapshot(id)!
          emit?.({ type: "live-updates", id: binding!, updates: during.turn })
          emit?.({ type: "live-session", session: session(binding!) })
          await waitFor(() => host.snapshot(id)!.revision > read.revision && host.snapshot(id)!.session.status === "ready", "the harness's turn did not end")
        }
        const snapshot = host.snapshot(id)!
        if (during.request === "checkpoint") assert.deepEqual(snapshot.requests[0]?.snapshots?.after, { kind: "unavailable", reason: "after" })
        const call = snapshot.blocks.find((block) => block.type === "tool" && block.id === "watch")
        const seen = capturedThread(snapshot, 0, true).entries.find((entry) => entry.type === "tool" && entry.id === "watch")
        results.push({
          landed: snapshot.base?.ref.bytes === version,
          shown: capturedThread(snapshot, 0, true).entries.filter(during.is).length,
          base: snapshot.base?.entries.filter(during.is).length ?? 0,
          covered: snapshot.baseCoveredBlocks ?? 0, blocks: snapshot.blocks.length,
          ...call?.type === "tool" && { output: call.output },
          ...seen?.type === "tool" && { seen: seen.output },
        })
      }
      return results
    } finally {
      await host.close(id)
      await host.stop()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

for (const request of ["dispatch", "checkpoint"] as const) {
  const [result] = await read({ ...moreOutput, updates: () => [], request }, 1)
  assert.equal(result!.landed, request === "checkpoint", "a checkpoint survives the merge, a dispatch fences it off")
}

// A checkpoint can move under an ordinary merge, but crash recovery completes the exact request it read.
for (const request of [undefined, "checkpoint"] as const) {
  const [result] = await read({ ...moreOutput, updates: () => [], scenario: "completion", request }, 1)
  assert.equal(result!.landed, !request, "a stale completion must also leave the page alone")
}

const [reloaded] = await read({ ...moreOutput, updates: () => [], scenario: "reload" }, 1)
assert.ok(!reloaded!.landed, "a read from the previous generation cannot replace the reloaded page")

const streamed = await read(moreOutput, 3)
for (const [at, each] of streamed.entries()) {
  assert.ok(each.landed && each.base === 1 && each.shown === 1,
    `a read during which more output of a covered call flushed lands when it ends, read ${at + 1} of ${streamed.length} (${JSON.stringify(streamed)})`)
  assert.equal(each.output, output(at + 1) + ahead, `and the call's block keeps its newest output, read ${at + 1} (${JSON.stringify(each)})`)
  assert.equal(each.seen, output(at + 1), `while the conversation shows the record's copy, as the read found it, read ${at + 1} (${JSON.stringify(each)})`)
}
const [late, after] = await read(lateCall, 2)
assert.ok(!late!.landed && late!.shown === 1, `a read during which a call past what the merge covers flushed doesn't land (${JSON.stringify(late)})`)
assert.equal(after!.shown, 1, `and the call stays in the conversation once after the next read (${JSON.stringify(after)})`)
const [swapped] = await read(answerSwapped, 1)
assert.ok(!swapped!.landed && swapped!.covered === 2 && swapped!.shown === 1,
  `a read during which the answer was withdrawn and another said in its place doesn't land, and the new answer stays past what the merge covers (${JSON.stringify(swapped)})`)
const [own] = await read(ownTurn, 1)
assert.ok(!own!.landed && own!.shown === 1, `a read during which the harness started a turn of its own doesn't land, and what it said is in the conversation once (${JSON.stringify(own)})`)
console.log(`Record merge read ends: a merge whose read outlasts a frame lands when it ends, over flushed output of a covered call (${JSON.stringify(streamed.at(-1))})`)
