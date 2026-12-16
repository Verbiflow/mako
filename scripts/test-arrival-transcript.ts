import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import type { ReceivedRecords } from "@mako/sessions/record-sync"
import type { ThreadRef } from "@mako/sessions"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { openArrivedSessions, openArriving, type MoveArrivalDeps } from "@mako/host/conversations/move-arrival"
import { restoringResume } from "@mako/host/conversations/kept-resume"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { registeredHarnessIds } from "./registered-harnesses.ts"

/**
 * A moved session the build where it arrives may not read (written by a newer build of its harness, outside the span
 * either side's Mako measured) never dead-ends the Thread. The arrival keeps its records and takes its conversation
 * hibernated over them; the hand-over's start, sent after it, finds that conversation; and the first message goes on in
 * a new session of the same harness handed Mako's transcript, the line above it saying which build wrote the session.
 * The native session is never asked for: its harness here doesn't hold it, and before this fix the hand-over's start
 * resumed it anyway, so the start and every message after failed ("The OpenCode native session could not be resolved
 * in the configured stores", the Linux device proof on staging, 2026-12-06). The same for every registered harness:
 * nothing here knows which harness it is.
 */

const NATIVE = "device-native"

async function until(test: () => boolean, reason: string) {
  const deadline = Date.now() + 3_000
  while (!test()) {
    assert.ok(Date.now() < deadline, reason)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function check(harness: string) {
  const root = mkdtempSync(join(tmpdir(), "mako-arrival-transcript-"))
  const folder = join(root, "work")
  mkdirSync(folder)
  // The catalog's row of the session's kept records: its harness here lists no such session.
  const kept = join(root, "kept", NATIVE)
  const id = randomUUID()
  const starts: Array<string | undefined> = []
  const prompts: string[] = []
  const sessions = new Map<string, LiveSessionState>()
  const emits = new Map<string, NonNullable<Parameters<ProviderLiveDriver["start"]>[1]["emit"]>>()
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
    provider: harness,
    available: () => true,
    async start(cwd, options) {
      starts.push(options.resume)
      // As a harness answers for a session its store doesn't hold.
      if (options.resume === NATIVE) throw new Error("The native session could not be resolved in the configured stores.")
      const session: LiveSessionState = { id: options.conversationId, nativeId: options.resume ?? `fresh-${options.conversationId}`, nativePath: join(root, options.conversationId), harness, cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
      sessions.set(session.id, session)
      if (options.emit) emits.set(session.id, options.emit)
      return session
    },
    async prompt(binding, text, _attachments, _settings, dispatch) {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      prompts.push(text)
      const session = sessions.get(binding)!
      emits.get(binding)?.({ type: "live-session", session: { ...session, status: "running" } })
      emits.get(binding)?.({ type: "live-session", session })
    },
    async cancel() {}, async permission() {}, async setMode() {}, async close() {},
  }
  const keptRef: ThreadRef = { harness, nativeId: NATIVE, path: kept, cwd: folder, title: "Moved conversation", archived: true }
  // The host's one rule for every resume (`restoringResume`), over a catalog that keeps the session's records and a
  // harness here older than the build that wrote them: Mako's own pinned build, which nothing here updates.
  const resumeVerdict = restoringResume({
    assess: async (binding) => binding.nativeId === NATIVE ? { kind: "unavailable", reason: "Its harness here doesn't hold this session." } : { kind: "resumable", record: "same" },
    ref: (path) => (path === kept ? keptRef : undefined),
    heldElsewhere: () => null,
    installed: () => ({ version: "1.0.0", offer: { kind: "owner", owner: "Mako" } }),
    restore: async () => ({ kind: "outdated", wrote: { version: "1.1.0", source: "record" }, installed: "1.0.0" }),
    writers: () => ({ record: ["1.1.0"], observed: [] }),
    foreign: async () => null,
    label: (name) => name,
  })
  const live = new LiveConversations({
    root: join(root, "journals"), appPath: root, driver: () => driver, emit: () => {},
    history: async (path) => path === kept
      ? { ref: keptRef, entries: [{ type: "user", id: "old-user", text: "Remember KESTREL" }, { type: "text", id: "old-answer", text: "Keep the parser recursive" }], start: 0, total: 2, hasEarlier: false }
      : null,
    resumeVerdict,
  })
  const link = { id: "https://gateway.test/v1/threads/t-1", base: "https://gateway.test/v1/threads/t-1/records", authorization: "Bearer test" }
  const deps: MoveArrivalDeps = {
    git: new Git(),
    records: () => link,
    workspace: () => folder,
    workspaceProblem: () => undefined,
    workspaceSettled: async () => ({ path: folder }),
    warm: async () => {},
    stage: async () => [],
    receive: async (_link, arriving) => arriving.map((session): ReceivedRecords => ({
      harness: session.harness, nativeId: session.nativeId,
      pulled: { versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 },
      restored: { kind: "outdated", wrote: { version: "1.1.0", source: "record" }, installed: "1.0.0" },
      kept,
    })),
    installed: () => ({ version: "1.0.0" }),
    // As both hosts open an arriving session (`core.ts`).
    open: (session) => openArriving(live, async (_harness, _folder, tuning) => tuning, session),
    take: () => {},
    signedIn: () => undefined,
    label: (name) => name,
    scratch: join(root, "scratch"),
  }
  try {
    const arrived = await openArrivedSessions(deps, { folder, sessions: [{ harness, nativeId: NATIVE, open: { conversationId: id, tuning: { model: "fixture-model" } } }] }, link)
    assert.deepEqual(arrived.sessions.map((session) => [session.restored, session.path]), [["transcript", kept]], `${harness}: kept, at its records' row`)
    assert.ok(arrived.sessions[0]!.opened, `${harness}: its conversation was taken, so the hand-over's start finds it`)
    assert.equal(live.snapshot(id)?.session.connection, "hibernated", `${harness}: no process opened as it arrived`)
    // The hand-over's start, as the cloud sends it after the arrival: the conversation as it stands.
    await live.start(harness, folder, { conversationId: id, resume: NATIVE })
    await live.opened(id)
    const first = randomUUID()
    live.submit(id, first, "Write the parser")
    await until(() => live.snapshot(id)?.requests.find((request) => request.id === first)?.status === "completed", `${harness}: the first message after the move never went on (${live.snapshot(id)?.session.error ?? live.snapshot(id)?.requests.find((request) => request.id === first)?.error ?? "no error"})`)
    assert.deepEqual(starts, [undefined], `${harness}: one new session, the native one never asked for`)
    const snapshot = live.snapshot(id)!
    const transfer = snapshot.control?.transfers.find((move) => move.state.kind === "accepted")
    assert.ok(transfer?.state.kind === "accepted", `${harness}: it went on through the session's own reconnect`)
    const transcript = readFileSync(transfer.state.manifest.file, "utf8")
    assert.match(transcript, /Remember KESTREL/)
    assert.match(transcript, /Keep the parser recursive/)
    assert.ok(prompts[0]?.includes(transfer.state.manifest.file), `${harness}: the message carries Mako's transcript`)
    assert.match(prompts[0] ?? "", /Write the parser/)
    assert.match(prompts[0] ?? "", /Turn origin is unknown.*Scratch may be gone/)
    assert.ok(!transcript.includes(folder), "the destination folder cannot place the imported turns")
    // The line above the reply says it went on from Mako's record, and which build wrote the session.
    assert.deepEqual(transfer.state.manifest.outdated, { harness, wrote: { version: "1.1.0", source: "record" }, installed: "1.0.0", offer: { kind: "owner", owner: "Mako" } })
    const second = randomUUID()
    live.submit(id, second, "Then explain its grammar")
    await until(() => live.snapshot(id)?.requests.find((request) => request.id === second)?.status === "completed", `${harness}: the next message stalled`)
    assert.deepEqual(starts, [undefined], `${harness}: the next message runs in the same new session`)
    assert.doesNotMatch(prompts[1] ?? "", /Remember KESTREL|<mako_transcript>/)
  } finally {
    await live.stop()
    rmSync(root, { recursive: true, force: true })
  }
}

for (const harness of registeredHarnessIds()) await check(harness)
console.log(`PASS: a moved session the build here may not read goes on from Mako's transcript on ${registeredHarnessIds().length} harnesses; its native session is never asked for`)
