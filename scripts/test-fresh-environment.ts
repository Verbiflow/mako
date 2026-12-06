/**
 * A value the person gives an agent's Thread (`VariableAsks.provided`) reaches the agent's own shell before its next
 * message: the provider, idle and kept warm with the values it started on, closes and starts again on the Thread's
 * values as they are now (`LiveConversations.refreshEnvironment`), never on the ones its last start kept for a quick
 * wake. A provider that can't reopen its session keeps running, and says so (`next-start`). Real conversation owner,
 * residency and dispatch; only the provider is scripted.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000
  while (!check() && Date.now() < deadline) await delay(5)
  assert.ok(check(), what)
}

const root = mkdtempSync(join(tmpdir(), "mako-fresh-environment-"))
const nativePath = join(root, "native-session.jsonl")
writeFileSync(nativePath, "fixture native session")

const randomThread = randomUUID()
/** What the Thread's processes get now, as the account last gave this host: changed when the person provides a value. */
let variables: ThreadEnvironment["variables"] = {}
const environment = (): ThreadEnvironment => ({ thread: ThreadIdSchema.parse(randomThread), app: AppKeySchema.parse(randomThread), host: "thread-1.localhost", port: 41000, ports: 10, dataDir: root, variables: { ...variables } })

function fixture(provider: string, resumes: boolean) {
  const id = randomUUID()
  const session: LiveSessionState = { id, nativeId: `native-${provider}`, nativePath, harness: provider, cwd: root, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
  /** Each start's values, in order: what that process's shell had. */
  const starts: Array<Record<string, string>> = []
  let closes = 0
  let owner: LiveConversations | undefined
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    ...(resumes && { resume: fixtureResume({ checkpoint: async () => "checkpoint", inspect: async () => ({ kind: "available", checkpoint: "checkpoint", strategy: "same-session" }) }) }),
    approvalEvidence: { kind: "submission-only", reason: "Scripted provider" },
    launchEnvironment: { kind: "unavailable", reason: "Scripted provider" },
    nativeIdentity: { kind: "unavailable", reason: "Scripted provider" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Scripted provider", feedback: { kind: "next-message", reason: "Scripted provider" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Scripted provider" },
    turnRecovery: { kind: "manual", reason: "Scripted provider" },
    provider,
    available: () => true,
    start: async (_cwd, options) => {
      starts.push({ ...options.threadEnvironment?.variables })
      return session
    },
    prompt: async (_id, _text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      owner!.observe({ type: "live-session", session: { ...session, status: "running" } })
      owner!.observe({ type: "live-session", session })
    },
    permission: async () => {}, cancel: async () => {}, setMode: async () => {},
    close: async () => { closes += 1 },
  }
  owner = new LiveConversations({
    root: join(root, `journals-${provider}`), appPath: root, driver: () => driver,
    history: async () => null, emit() {}, providerIdleMs: 60_000, providerWarmLimit: 10,
    threadEnvironment: async () => environment(),
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
    checkpoint: async () => "checkpoint",
  })
  const send = async (text: string) => {
    const request = randomUUID()
    owner!.submit(id, request, text)
    await until(() => owner!.snapshot(id)?.requests.find((each) => each.id === request)?.status === "completed" && owner!.lifecycleWork().length === 0, `"${text}" answered`)
  }
  return { id, owner, starts, closes: () => closes, send }
}

const resuming = fixture("fresh-fixture", true)
const fixed = fixture("fixed-fixture", false)
try {
  await resuming.owner.start("fresh-fixture", root, { conversationId: resuming.id })
  await resuming.send("first")
  assert.deepEqual(resuming.starts, [{}], "it started with none")

  // The person provides a value: the warm process still has what it started with.
  variables = { STRIPE_KEY: "sk_test_fresh_0001" }
  assert.equal(resuming.owner.refreshEnvironment(resuming.id), "next-message", "an idle provider that reopens takes them before its next message")
  await resuming.send("Provided STRIPE_KEY.")
  assert.equal(resuming.closes(), 1, "the warm provider closed once, before the message")
  assert.deepEqual(resuming.starts, [{}, { STRIPE_KEY: "sk_test_fresh_0001" }], "and started again on the Thread's values as they are now")

  // Nothing new: the next message goes to the same process.
  await resuming.send("again")
  assert.equal(resuming.starts.length, 2, "a message with no new values doesn't restart it")
  assert.equal(resuming.closes(), 1)

  // A conversation not loaded here reads its values at its next start anyway.
  assert.equal(resuming.owner.refreshEnvironment(randomUUID()), "next-message")

  // A harness that can't reopen its session keeps its process, and the agent is told its shell waits for the next start.
  variables = {}
  await fixed.owner.start("fixed-fixture", root, { conversationId: fixed.id })
  await fixed.send("first")
  variables = { STRIPE_KEY: "sk_test_fresh_0002" }
  assert.equal(fixed.owner.refreshEnvironment(fixed.id), "next-start")
  await fixed.send("Provided STRIPE_KEY.")
  assert.equal(fixed.closes(), 0, "its process is never closed for it")
  assert.equal(fixed.starts.length, 1)
} finally {
  await resuming.owner.stop()
  await fixed.owner.stop()
  rmSync(root, { recursive: true, force: true })
}
console.log("Fresh environment: a provided value reaches the agent's shell before its next message; a harness that can't reopen waits for its next start")
