import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { BUSY_STEPS_MS } from "@mako/host/contracts/delivery-retry"
import type { ResumeVerdict } from "@mako/host/contracts/conversation-control"
import { SessionBusyError } from "@mako/host/contracts/session-hold"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * A wake after Mako hibernated a session (`LiveHibernation.wakeNow`):
 * - it waits for Mako's own process for the session to be gone before anything asks who has it open;
 * - the ownership verdict and the launch's tools are read side by side, not one after the other;
 * - the probe is skipped only when Mako closed the session itself, nothing wrote it since, and the harness refuses a
 *   second writer on its own, and runs otherwise;
 * - the harness's own refusal of a second writer holds the message as busy, asked again in two seconds;
 * - Send now on a held message goes once, keeping its retry's count rather than starting the steps again;
 * - Send now on a message behind a reconnect waiting to go again sends the reconnect now too, keeping its count;
 * - a restart reads a held message again at once when it waited on the last host's reading of a session, rather than
 *   at the time that host gave it; a reconnect waiting so keeps no time across a restart, and its message goes on Resume.
 */

async function until(test: () => boolean, message: string) {
  const deadline = performance.now() + 4_000
  while (!test()) {
    assert.ok(performance.now() < deadline, message)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

interface Fixture {
  owner: LiveConversations
  id: string
  order: string[]
  verdicts: () => number
  sent: string[]
  record: { checkpoint: string }
  busy: { left: number }
  /** Verdicts to answer, in order, before answering resumable. */
  plan: ResumeVerdict[]
  /** A new host on the same journals, as a restart leaves them; the old one stopped. */
  restart: () => Promise<void>
  close: () => Promise<void>
}

async function fixture(options: { refusesSecondWriter: boolean; toolsWaitForVerdict: boolean }): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "mako-wake-ownership-"))
  const id = randomUUID()
  const path = join(root, "native-record")
  const order: string[] = []
  const sent: string[] = []
  const record = { checkpoint: "v2:closed" }
  const busy = { left: 0 }
  const plan: ResumeVerdict[] = []
  let verdicts = 0
  let emit: NonNullable<Parameters<ProviderLiveDriver["start"]>[1]["emit"]> | undefined
  let session: LiveSessionState
  // The tools wait for the verdict to have begun: read one after the other, a wake would never get past them.
  let verdictBegun!: () => void
  let begun = new Promise<void>((resolve) => { verdictBegun = resolve })
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    resume: fixtureResume({
      checkpoint: async () => record.checkpoint,
      inspect: async () => ({ kind: "available", checkpoint: record.checkpoint, strategy: "same-session" }),
      ...options.refusesSecondWriter && { refusesSecondWriter: { via: "Fixture", verified: "Fixture" } },
    }),
    launchEnvironment: { kind: "unavailable", reason: "Fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    approvalEvidence: { kind: "submission-only", reason: "Fixture" },
    planning: { via: "setting", option: "plan", proposal: "Fixture", feedback: { kind: "next-message", reason: "Fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Fixture" },
    turnRecovery: { kind: "manual", reason: "Fixture" },
    provider: "codex", available: () => true,
    async start(cwd, startOptions) {
      order.push("start")
      if (startOptions.resume && busy.left > 0) {
        busy.left -= 1
        throw new SessionBusyError("another Codex process")
      }
      emit = startOptions.emit
      session = { id: startOptions.conversationId, nativeId: "native-saved", nativePath: path, harness: "codex", cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
      return session
    },
    async prompt(_binding, text, _attachments, _tuning, dispatch) {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      sent.push(text)
      emit?.({ type: "live-session", session: { ...session, status: "running" } })
      emit?.({ type: "live-session", session: { ...session, lastStop: "end_turn" } })
    },
    async close() {}, async cancel() {}, async permission() {}, async setMode() {},
  }
  const host = () => new LiveConversations({
    root: join(root, "journals"), appPath: root, driver: () => driver, history: async () => null, emit: () => {},
    checkpoint: async () => record.checkpoint,
    ownProcessesClosed: async () => {
      order.push("own processes closed")
      return true
    },
    tools: async () => {
      if (options.toolsWaitForVerdict) await begun
      order.push("tools")
      return undefined
    },
    resumeVerdict: async (): Promise<ResumeVerdict> => {
      verdicts += 1
      order.push("verdict")
      verdictBegun()
      return plan.shift() ?? { kind: "resumable", record: "same" }
    },
  })
  const f = { owner: host() }
  await f.owner.start("codex", root, { conversationId: id })
  // The first start had no verdict to wait for.
  verdictBegun()
  f.owner.submit(id, randomUUID(), "Seed")
  await until(() => f.owner.snapshot(id)?.requests[0]?.status === "completed", "the seed turn did not complete")
  begun = new Promise<void>((resolve) => { verdictBegun = resolve })
  return Object.assign(f, {
    id, order, sent, record, busy, plan, verdicts: () => verdicts,
    restart: async () => {
      await f.owner.stop()
      f.owner = host()
    },
    close: async () => {
      await f.owner.stop()
      rmSync(root, { recursive: true, force: true })
    },
  })
}

async function hibernated(f: Fixture): Promise<void> {
  assert.equal(f.owner.hibernateIfIdle(f.id), true)
  await until(() => f.owner.snapshot(f.id)?.session.connection === "hibernated", "the session did not hibernate")
  f.order.length = 0
}

async function sendAndWait(f: Fixture, text: string): Promise<void> {
  const reply = randomUUID()
  f.owner.submit(f.id, reply, text)
  await until(() => f.owner.snapshot(f.id)!.requests.find((row) => row.id === reply)?.status === "completed", `${text} did not go`)
}

// Without the harness's own refusal, the probe runs after Mako's own process is gone, beside the tools' grant.
{
  const f = await fixture({ refusesSecondWriter: false, toolsWaitForVerdict: true })
  try {
    await hibernated(f)
    await sendAndWait(f, "Without a refusal")
    assert.deepEqual(f.order, ["own processes closed", "verdict", "tools", "start"], "own process first, then the verdict and the tools side by side")
    assert.equal(f.verdicts(), 1)
  } finally { await f.close() }
}

// With it, a session Mako closed and nothing wrote since skips the probe; one written since is probed.
{
  const f = await fixture({ refusesSecondWriter: true, toolsWaitForVerdict: false })
  try {
    await hibernated(f)
    const before = f.verdicts()
    await sendAndWait(f, "Unchanged since Mako closed it")
    assert.equal(f.verdicts(), before, "Mako closed it, nothing wrote it since, and the harness refuses a second writer: no probe")
    assert.deepEqual([...f.order].sort(), ["own processes closed", "start", "tools"], "Mako's own process and the tools, side by side, then the start")
    assert.equal(f.order.at(-1), "start")
    await hibernated(f)
    f.record.checkpoint = "v2:written-by-someone-else"
    await sendAndWait(f, "Written since")
    assert.equal(f.verdicts(), before + 1, "a record written since Mako closed it is probed")
  } finally { await f.close() }
}

// The harness's own refusal holds the message as busy, asked again in two seconds; Send now goes once, keeping its count.
{
  const f = await fixture({ refusesSecondWriter: false, toolsWaitForVerdict: false })
  try {
    await hibernated(f)
    f.busy.left = 2
    const reply = randomUUID()
    f.owner.submit(f.id, reply, "Held by another program")
    const request = () => f.owner.snapshot(f.id)!.requests.find((row) => row.id === reply)!
    await until(() => request().status === "held" && request().retry !== undefined, "the refusal did not hold the message")
    const first = request().retry!
    assert.equal(first.cause, "busy")
    assert.equal(first.at - first.since, BUSY_STEPS_MS[0], "a holder seen is asked about again in two seconds")
    f.owner.editQueued(f.id, { requestId: reply, expectedText: "Held by another program", change: { kind: "resume" } })
    await until(() => request().status === "held" && request().retry?.attempt === 2, "Send now did not go once")
    assert.equal(request().retry!.since, first.since, "Send now keeps the retry's start, so Mako gives up when it would have")
    f.owner.editQueued(f.id, { requestId: reply, expectedText: "Held by another program", change: { kind: "resume" } })
    await until(() => request().status === "completed", "the message did not go once the holder let go")
    assert.deepEqual(f.sent, ["Seed", "Held by another program"])
  } finally { await f.close() }
}

// A message held as busy, then a restart: the new host reads it again at once, not at the old host's time.
{
  const f = await fixture({ refusesSecondWriter: false, toolsWaitForVerdict: false })
  try {
    await hibernated(f)
    f.busy.left = 1
    const reply = randomUUID()
    f.owner.submit(f.id, reply, "Held, then a restart")
    const request = () => f.owner.snapshot(f.id)!.requests.find((row) => row.id === reply)!
    await until(() => request().status === "held" && request().retry?.cause === "busy", "the refusal did not hold the message")
    const due = request().retry!.at
    await f.restart()
    const moved = await f.owner.readAgainAfterRestart()
    assert.deepEqual(moved, [f.id], "the restart brought the held message forward")
    await until(() => request().status === "completed", "the message did not go after the restart")
    assert.ok(Date.now() < due, "it went before the time the last host gave it")
    assert.deepEqual(f.sent, ["Seed", "Held, then a restart"])
  } finally { await f.close() }
}

// A reconnect held as busy, as a Windows PC's was: Send now sends it now. A restart keeps no time of its: the reconnect
// carried no message of its own and goes, its message waits for Resume, and Resume sends it at once.
{
  const f = await fixture({ refusesSecondWriter: false, toolsWaitForVerdict: false })
  try {
    await hibernated(f)
    // The wake reads the record as closed and hands the queue to the session's own reconnect, which finds it held.
    f.plan.push({ kind: "closed", reason: "Fixture" }, { kind: "held", by: "another Codex process" }, { kind: "held", by: "another Codex process" })
    const reply = randomUUID()
    f.owner.submit(f.id, reply, "Behind a reconnect")
    const transfer = () => f.owner.snapshot(f.id)!.control?.transfers.find((row) => row.retry)
    await until(() => transfer()?.retry?.cause === "busy", "the reconnect did not wait as busy")
    const first = transfer()!.retry!
    assert.equal(first.at - first.since, BUSY_STEPS_MS[0])
    const asked = f.verdicts()
    f.owner.editQueued(f.id, { requestId: reply, expectedText: "Behind a reconnect", change: { kind: "resume" } })
    await until(() => f.verdicts() > asked, "Send now didn't send the reconnect")
    assert.ok(Date.now() < first.at, "Send now went before the reconnect's own time")
    await until(() => transfer()?.retry?.attempt === 2, "the reconnect did not wait again, keeping its count")
    assert.equal(transfer()!.retry!.since, first.since)
    const due = transfer()!.retry!.at
    await f.restart()
    const request = () => f.owner.snapshot(f.id)!.requests.find((row) => row.id === reply)!
    assert.equal(transfer(), undefined, "no reconnect waits for the last host's time")
    assert.deepEqual(await f.owner.readAgainAfterRestart(), [], "nothing else waited for a time")
    assert.equal(request().status, "held")
    f.owner.editQueued(f.id, { requestId: reply, expectedText: "Behind a reconnect", change: { kind: "resume" } })
    await until(() => request().status === "completed", "Resume did not send the message after the restart")
    assert.ok(Date.now() < due, "it went before the time the last host gave the reconnect")
    assert.deepEqual(f.sent, ["Seed", "Behind a reconnect"])
  } finally { await f.close() }
}

console.log("Wake ownership: Mako's own process goes first; the verdict and the tools are read side by side; the probe is skipped only after Mako's own clean close with the record untouched and the harness refusing a second writer; its refusal holds as busy for two seconds; Send now goes once and keeps its count, a reconnect's too; a restart reads a held message again at once and leaves no reconnect waiting on its old time")
