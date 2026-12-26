/**
 * A message whose harness sign-in can't be read from this Mac's keychain waits, and goes by itself once the keychain
 * reads again; a keychain that refused the read fails the message with the one action that fixes it. On 2026-12-11 a
 * "Chromium Safe Storage" dialog stood unanswered on the login keychain from 08:06:28 to 08:27:06 UTC: every read of
 * Claude Code's sign-in ran out its two minutes, and a Fin's queued wake failed for good ("Could not read macOS
 * Keychain") until its lead sent it again by hand. Real conversation owner, journal, dispatch and held-wakes timer; only
 * the provider is scripted, and the keychain is what its sign-in read answers (`keychainReadError`), as the harnesses'
 * account reads throw it. On macOS the real `readKeychain` is also asked through a stand-in `security`.
 */
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { classifyStartFailure, failureEvidenceOf } from "@mako/host/contracts/provider-failure"
import { GIVE_UP_MS, nextRetry, retryWords, transientCause } from "@mako/host/contracts/delivery-retry"
import { exactReadable, olderReadable } from "@mako/host/contracts/provider-failure-evidence"
import { RequestRetrySchema } from "@mako/host/contracts/conversation-control"
import { hostCommand } from "@mako/host/base/host-command"
import { SecurityFailureSchema, securityReadFailure, type KeychainRead } from "@mako/host/base/keychain"
import { keychainReadError, readKeychain } from "@mako/host/harnesses/accounts-common"
import { preparePromptAsync } from "@mako/host/harnesses/prompt-dispatch"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { requestRecovery } from "@/state/request-recovery"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const LOCKED: Extract<KeychainRead, { kind: "failed" }> = { kind: "failed", reason: "security didn't answer within 120 s", unavailable: true }
const DENIED: Extract<KeychainRead, { kind: "failed" }> = { kind: "failed", reason: "security exited 51" }

async function until(check: () => boolean, what: string, ms = 10_000) {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.ok(check(), what)
}

// What `security` says, classified: a read that ran out of time (a dialog open, or a locked keychain asking to be
// unlocked) and a locked keychain no dialog may unlock are unavailable; a refusal is not.
{
  const timedOut = await hostCommand("sleep", ["5"], { timeout: 50 }).then(() => assert.fail("sleep ran past its timeout"), (error) => SecurityFailureSchema.parse(error))
  const read = securityReadFailure(timedOut)
  assert.equal(read.kind === "failed" && read.unavailable, true, "a read that ran out of time is unavailable, not refused")
  const exit = (code: number) => securityReadFailure(SecurityFailureSchema.parse(Object.assign(new Error("Command failed"), { code, killed: false })))
  assert.deepEqual(exit(44), { kind: "missing" })
  const locked = exit(36)
  assert.equal(locked.kind === "failed" && locked.unavailable, true, "errSecInteractionNotAllowed: locked, no dialog allowed")
  for (const code of [51, 128, 1]) {
    const refused = exit(code)
    assert.equal(refused.kind === "failed" && refused.unavailable, undefined, `exit ${code} is a refusal`)
  }
}

// The failure kinds and what they wait for.
{
  const locked = keychainReadError(LOCKED)
  const evidence = failureEvidenceOf({ error: locked })
  assert.deepEqual(evidence, { kind: "keychain-locked", source: "host" })
  const kind = classifyStartFailure(locked.message, true, evidence)
  assert.equal(kind, "keychain-locked", "a host fact, never read as a resume failure")
  assert.equal(transientCause(locked.message, kind, false, evidence), "keychain")
  const denied = keychainReadError(DENIED)
  const deniedEvidence = failureEvidenceOf({ error: denied })
  assert.equal(transientCause(denied.message, classifyStartFailure(denied.message, true, deniedEvidence), false, deniedEvidence), undefined, "a refusal isn't waited out")
  assert.match(denied.message, /Always Allow/)

  // Polled at most a minute apart, and never given up: a Mac locked overnight goes on in the morning.
  const now = 1_000_000
  let retry = nextRetry(undefined, "keychain", locked.message, now)
  const waits: number[] = []
  let at = now
  for (let attempt = 0; attempt < 5; attempt++) {
    waits.push(retry!.at - at)
    at = retry!.at
    retry = nextRetry(retry, "keychain", locked.message, at)
  }
  assert.deepEqual(waits, [10_000, 30_000, 60_000, 60_000, 60_000])
  assert.equal(GIVE_UP_MS.keychain, Number.POSITIVE_INFINITY)
  assert.ok(nextRetry(retry, "keychain", locked.message, now + 12 * 3_600_000), "still waiting twelve hours on")
  assert.match(retryWords({ cause: "keychain" }, "Claude Code"), /keychain is locked or showing a dialog/)

  // Another device's older build reads the cause as one it knows; this build reads it back exactly.
  const sent = olderReadable(JSON.stringify({ requests: [{ id: "r", retry: { ...retry, cause: "keychain" } }] }))
  const older = z.object({ requests: z.array(z.object({ retry: z.object({ cause: z.enum(["rate-limited", "provider-unavailable", "network", "launch-stalled", "busy"]), exactCause: z.string() }) })) }).parse(JSON.parse(sent))
  assert.deepEqual(older.requests[0]!.retry, { cause: "launch-stalled", exactCause: "keychain" })
  const back = z.object({ requests: z.array(z.object({ retry: RequestRetrySchema })) }).parse(JSON.parse(exactReadable(sent)!))
  assert.equal(back.requests[0]!.retry.cause, "keychain")
  assert.equal("exactCause" in back.requests[0]!.retry, false)
}

// The real read, through a stand-in `security` that answers as a locked keychain, then a refusing one.
if (process.platform === "darwin") {
  const bin = mkdtempSync(join(tmpdir(), "mako-keychain-locked-"))
  const path = process.env.PATH
  try {
    process.env.PATH = `${bin}:${path ?? ""}`
    const security = (code: number) => writeFileSync(join(bin, "security"), `#!/bin/sh\nexit ${code}\n`, { mode: 0o700 })
    security(36)
    await assert.rejects(readKeychain("mako-fixture", "someone", "required"), (error) => {
      assert.deepEqual(failureEvidenceOf({ error }), { kind: "keychain-locked", source: "host" })
      return true
    })
    security(51)
    await assert.rejects(readKeychain("mako-fixture", "someone", "required"), (error) => {
      assert.deepEqual(failureEvidenceOf({ error }), { kind: "keychain-denied", source: "host" })
      return true
    })
  } finally {
    process.env.PATH = path
    rmSync(bin, { recursive: true, force: true })
  }
}

/** What the scripted harness's sign-in read answers, and the prompts that reached it. */
interface KeychainWorld {
  keychain: KeychainRead
  sent: string[]
}

/**
 * A conversation on a scripted harness whose sign-in read answers `keychain`: at its start (`where: "start"`, as a
 * launch reads the account) or before each prompt (`"prompt"`, as execution admission reads it again).
 */
async function world(where: "start" | "prompt") {
  const root = mkdtempSync(join(tmpdir(), "mako-keychain-turns-"))
  const id = randomUUID()
  const state: KeychainWorld = { keychain: { kind: "found", value: "sign-in" }, sent: [] }
  const signIn = async () => {
    if (state.keychain.kind === "failed") throw keychainReadError(state.keychain)
  }
  const emits = new Map<string, (event: LiveDriverEvent) => void>()
  const sessionOf = (binding: string, cwd: string): LiveSessionState => ({ id: binding, harness: "fixture", cwd, nativeId: `native-${binding}`, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] })
  const driver: ProviderLiveDriver = {
    ...noCapabilities, provider: "fixture", resume: fixtureResume(),
    nativeExclusion: NO_NATIVE_EXCLUSION, nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    launchEnvironment: { kind: "unavailable", reason: "Scripted provider" },
    nativeIdentity: { kind: "unavailable", reason: "Scripted provider" },
    approvalEvidence: { kind: "submission-only", reason: "Scripted provider" },
    planning: { via: "setting", option: "plan", proposal: "Scripted provider", feedback: { kind: "next-message", reason: "Scripted provider" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Scripted provider" }, turnRecovery: { kind: "manual", reason: "Scripted provider" },
    available: () => true,
    async start(cwd, options) {
      if (where === "start") await signIn()
      emits.set(options.conversationId, options.emit)
      return sessionOf(options.conversationId, cwd)
    },
    async prompt(binding, text, _attachments, _settings, dispatch) {
      if (where === "prompt") await preparePromptAsync(dispatch, signIn)
      dispatch.report({ kind: "submitted", source: "transport-call" })
      state.sent.push(text)
      const emit = emits.get(binding)!
      emit({ type: "live-session", session: { ...sessionOf(binding, root), status: "running" } })
      emit({ type: "live-session", session: sessionOf(binding, root) })
    },
    async permission() {}, async cancel() {}, async setMode() {}, close() {},
  }
  const owner = new LiveConversations({ root, appPath: root, driver: () => driver, history: async () => null, emit() {} })
  const request = (requestId: string) => owner.snapshot(id)?.requests.find((item) => item.id === requestId)
  return { root, id, state, owner, request, async stop() { await owner.stop(); rmSync(root, { recursive: true, force: true }) } }
}

for (const where of ["start", "prompt"] as const) {
  const w = await world(where)
  try {
    if (where === "prompt") {
      await w.owner.start("fixture", w.root, { conversationId: w.id })
      const warm = randomUUID()
      w.owner.submit(w.id, warm, "Before the keychain locked")
      await until(() => w.state.sent.length === 1 && w.request(warm)?.status === "completed", "a message goes while the keychain reads")
    }
    w.state.keychain = LOCKED
    if (where === "start") await w.owner.start("fixture", w.root, { conversationId: w.id }).catch(() => undefined)
    const requestId = randomUUID()
    w.owner.submit(w.id, requestId, "The wait is over")
    await until(() => w.request(requestId)?.status === "held" || w.request(requestId)?.status === "failed", `${where}: the message settles while the keychain is locked`)
    const held = w.request(requestId)!
    assert.equal(held.status, "held", `${where}: a locked keychain holds the message, never fails it`)
    assert.equal(held.retry?.cause, "keychain")
    assert.equal(held.error, undefined)
    assert.notEqual(w.owner.snapshot(w.id)?.session.status, "failed", `${where}: the conversation isn't failed either`)
    assert.equal(w.state.sent.filter((text) => text === "The wait is over").length, 0, "nothing reached the harness")
    const recovery = requestRecovery({ ...held, status: "failed" }, { provider: "Claude Code", now: held.retry!.at - 1 })
    assert.match(recovery.guidance ?? "", /keychain is locked or showing a dialog/, "said calmly, as a wait")

    // The journal keeps the exact cause, and a row an older build can read.
    const journal = new LiveJournal(w.root, w.id)
    assert.equal(journal.read()?.requests.find((item) => item.id === requestId)?.retry?.cause, "keychain")
    journal.close()
    const db = new DatabaseSync(join(w.root, `${w.id}.sqlite`), { readOnly: true })
    try {
      const rows = z.array(z.object({ value: z.string() })).parse(db.prepare("SELECT value FROM requests").all())
      const row = rows.map((item) => JSON.parse(item.value)).find((value) => value.id === requestId)
      assert.deepEqual({ cause: row.retry.cause, exactCause: row.retry.exactCause }, { cause: "launch-stalled", exactCause: "keychain" })
    } finally { db.close() }

    // Still locked at its time: it waits again, longer.
    w.owner.wakeDue(held.retry!.at)
    await until(() => (w.request(requestId)?.retry?.attempt ?? 0) >= 2, `${where}: still locked, it waits again`)
    assert.equal(w.request(requestId)?.status, "held")

    // The keychain reads again: at its next time it goes by itself, once.
    w.state.keychain = { kind: "found", value: "sign-in" }
    w.owner.wakeDue(w.request(requestId)!.retry!.at)
    await until(() => w.request(requestId)?.status === "completed", `${where}: it goes once the keychain reads`)
    assert.equal(w.state.sent.filter((text) => text === "The wait is over").length, 1)
    console.log(`PASS: ${where === "start" ? "a start" : "a prompt to a running session"} on a locked keychain waits, then goes by itself when it reads`)
  } finally {
    await w.stop()
  }
}

// A refusal fails the message, with Send again and the words that make the next ask succeed.
{
  const w = await world("prompt")
  try {
    await w.owner.start("fixture", w.root, { conversationId: w.id })
    w.state.keychain = DENIED
    const requestId = randomUUID()
    w.owner.submit(w.id, requestId, "Refused")
    await until(() => w.request(requestId)?.status === "failed", "a refused read fails the message")
    const failed = w.request(requestId)!
    assert.equal(failed.failure, "keychain-denied")
    assert.equal(failed.retry, undefined)
    const recovery = requestRecovery(failed, { provider: "Claude Code" })
    assert.deepEqual(recovery.primary, { kind: "resend", label: "Send again" })
    assert.match(recovery.guidance ?? "", /Always Allow/)
    assert.equal(recovery.more.some((action) => action.kind === "fresh"), false, "a new thread reads the same keychain")
    w.state.keychain = { kind: "found", value: "sign-in" }
    console.log("PASS: a refused keychain read fails the message with Send again and what to choose when macOS asks")
  } finally {
    await w.stop()
  }
}
console.log("Keychain-locked turns: unavailable reads wait and resume by themselves, refusals surface with their fix, and both stay readable by older builds")
