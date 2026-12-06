// How an ACP turn its agent's store decides is carried on, through Mako's real ACP engine against a stand-in agent
// (`fixtures/acp-recovery-agent.mjs`) that plays agy 1.5.24's part, with the store's decisions scripted:
// - a session whose agent signs in as the launch's account (`accountSignIn`) and needs a sign-in as it opens fails the
//   start as `auth`, whose card offers Sign in, and as `network` where the agent only couldn't check it;
// - the failure the agent says as its reply waits for the turn's end: never drawn when Mako carries the turn on, drawn
//   when the turn fails;
// - a process Mako ended to carry its turn on hands the cause to the next launch of its session, whose first turn gets
//   no second restart for it and fails as itself;
// - a launch whose account stops working in a process that runs on (`lifetime`) says when to let it go between turns,
//   and a turn still running at its cut is carried on in a new process.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { createAcpEngine } from "@mako/host/harnesses/acp"
import type { AcpLaunch, AcpTurnEnd, AcpTurnWatchInput, ProviderAcpSource } from "@mako/host/harnesses/acp-source"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { classifyProviderFailure, failureEvidenceOf } from "@mako/host/contracts/provider-failure"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { LiveUpdate } from "@mako/sessions/live-content"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { MODEL_REQUEST_FAILED } from "@mako/sessions/events"
import { admitted } from "./fixtures/admitted-start.ts"
import { noAcpCapabilities } from "./fixtures/driver-capabilities.ts"

const root = mkdtempSync(join(tmpdir(), "mako-acp-recovery-"))
const prompts = join(root, "prompts")
const FIXTURE = "Injected driver fixture"

// What the store says as each turn ends, scripted per test, and what each turn's watch was handed.
let decide: (input: AcpTurnWatchInput) => AcpTurnEnd | undefined = () => undefined
const watched: AcpTurnWatchInput[] = []
let unchecked: string | undefined
let lifetime: AcpLaunch["lifetime"]
const renewals: [string, number | undefined][] = []

const source: ProviderAcpSource = {
  ...antigravityAcp,
  ...noAcpCapabilities,
  provider: "recovery-fixture",
  // Nothing of agy's own store is read: the stand-in keeps none.
  providerTurns: undefined, liveFiles: undefined, observeBackground: undefined, commandGroups: undefined, stallRecovery: undefined, access: undefined,
  resume: { kind: "native", via: FIXTURE, wake: FIXTURE, checkpoint: async () => undefined, inspect: async () => ({ kind: "unavailable", reason: FIXTURE }), locate: ({ nativeId }) => join(root, nativeId) },
  available: () => true,
  watchTurn: (input) => {
    watched.push(input)
    return { ended: () => decide(input), stalled: () => undefined }
  },
  accountSignIn: { unchecked: () => unchecked },
  launch: async () => ({
    command: process.execPath,
    args: [resolve("scripts/fixtures/acp-recovery-agent.mjs")],
    configureEnvironment(env) { env.FIXTURE_PROMPTS = prompts },
    ...lifetime && { lifetime },
  }),
}
const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
const engine = createAcpEngine(source, {
  processes: host.discovery, servesMcp: () => false, appRoot: resolve("."), approvalRoot: join(root, "approvals"),
  renewBy: (id, at) => void renewals.push([id, at]),
})

async function until(what: string, done: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await delay(10)
  }
}

async function open(options: { env?: NodeJS.ProcessEnv; resume?: string } = {}) {
  const id = randomUUID()
  const events: LiveDriverEvent[] = []
  const started = await engine.start(root, admitted("recovery-fixture", {
    conversationId: id,
    emit: (event) => void events.push(event),
    mcpSnapshot: async () => ({ cwd: root, generatedAt: Date.now(), servers: [], providers: [] }),
    ...options.resume && { resume: options.resume },
  }, { env: { ...process.env, ...options.env } }))
  const session = (): LiveSessionState => events.findLast((event) => event.type === "live-session")?.session ?? started
  const updates = (): LiveUpdate[] => events.flatMap((event) => event.type === "live-update" ? [event.update] : event.type === "live-updates" ? event.updates : [])
  return {
    id, session, updates,
    labels: () => updates().flatMap((update) => update.kind === "event" ? [update.label] : []),
    async prompt(text: string) {
      await engine.prompt(id, text, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    },
    close: () => engine.close(id),
  }
}

/** The error a start fails with. */
async function startError(options: { env?: NodeJS.ProcessEnv }): Promise<Error> {
  try {
    await open(options)
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error("The start went on")
}

const sent = () => {
  try { return readFileSync(prompts, "utf8").trim().split("\n") } catch { return [] }
}

try {
  // ── A sign-out found as the session opens: Sign in, not the agent's own methods.
  {
    const failed = await startError({ env: { FIXTURE_SIGNED_OUT: "1" } })
    assert.deepEqual(failureEvidenceOf({ error: failed }), { kind: "auth", source: "host" }, "as the account signed out")
    assert.equal(classifyProviderFailure(failed.message, undefined, failureEvidenceOf({ error: failed })).kind, "auth", "whose card offers Sign in")
    unchecked = "Antigravity couldn't reach Google to check this account's sign-in: its refresh timed out or failed on the way."
    const unreached = await startError({ env: { FIXTURE_SIGNED_OUT: "1" } })
    assert.deepEqual(failureEvidenceOf({ error: unreached }), { kind: "network", source: "host" }, "a sign-in the agent couldn't check is the network, which goes again by itself")
    assert.equal(unreached.message, unchecked)
    unchecked = undefined
    console.log("PASS: a sign-out found as the session opens fails it as auth, and a sign-in the agent couldn't check as the network")
  }

  // ── A failure the agent said as its reply waits for the turn's end: carried on, it's never drawn; failed, it is.
  {
    const conversation = await open()
    let ends = 0
    decide = () => ends++ === 0 ? { kind: "resume", error: "404 NOT_FOUND: Requested entity was not found." } : undefined
    await conversation.prompt("FAIL once")
    await until("the carried-on turn to end", () => conversation.session().status === "ready" && ends === 2)
    assert.ok(!conversation.labels().includes("Turn failed"), `a turn Mako carries on shows no failure: ${conversation.labels().join(", ")}`)
    assert.ok(conversation.labels().includes(MODEL_REQUEST_FAILED), "only the quiet line says it was carried on")
    decide = () => ({ kind: "failed", error: "502 UNAVAILABLE: Bad Gateway" })
    await conversation.prompt("FAIL for good")
    await until("the failed turn to end", () => conversation.session().status === "failed")
    assert.equal(conversation.labels().filter((label) => label === "Turn failed").length, 1, "a turn that fails draws the agent's failure")
    await conversation.close()
    console.log("PASS: the failure the agent says waits for the turn's end, drawn only when the turn fails")
  }

  // ── A restart's cause goes with the session to its next launch, whose first turn gets no second restart.
  {
    decide = () => ({ kind: "restart", error: "Antigravity's sign-in went stale in its process (401 UNAUTHENTICATED: Request had invalid authentication credentials.)" })
    const first = await open()
    await first.prompt("FAIL with a stale sign-in")
    await until("the process Mako ended to exit", () => first.session().connection === "disconnected")
    assert.equal(first.session().status, "failed")
    assert.deepEqual(first.session().failureEvidence, { kind: "network", source: "host" }, "its exit reads as a dropped connection, which continues the turn")
    assert.ok(!first.labels().includes("Turn failed"), "and the failure it said is never drawn")
    const nativeId = first.session().nativeId
    assert.ok(nativeId)
    watched.length = 0
    // The continuation reopens the session in a new process, and meets the same 401.
    const second = await open({ resume: nativeId })
    await second.prompt("FAIL again after the restart")
    await until("the continued turn to end", () => second.session().status !== "running" && second.session().status !== "starting" && sent().some((line) => line.endsWith("FAIL again after the restart")))
    await until("its turn to settle", () => second.session().status === "failed")
    assert.equal(watched[0]?.restarted, "Antigravity's sign-in went stale in its process (401 UNAUTHENTICATED: Request had invalid authentication credentials.)", "its first turn knows why it was started")
    assert.equal(second.session().connection, "connected", "no second restart: the process stays")
    // Whatever the store says, the turn fails as itself; agy's says a sign-in (`agyTurnWatch`, `test-antigravity-failures.ts`).
    assert.match(second.session().error ?? "", /401 UNAUTHENTICATED/, "it fails as itself")
    assert.equal(second.labels().filter((label) => label === "Turn failed").length, 1, "and draws the agent's failure")
    // A later turn in the same process is a first again.
    watched.length = 0
    decide = () => undefined
    await second.prompt("Hello")
    await until("a later turn", () => second.session().status === "ready")
    assert.equal(watched[0]?.restarted, undefined, "only the first turn carries the restart")
    await second.close()
    console.log("PASS: a restart's cause goes with its session to the next process, whose first turn fails as itself rather than restarting again")
  }

  // ── An account that stops working in a process that runs on: let go between turns from its time, a running turn cut.
  {
    decide = () => undefined
    lifetime = { renewAfterMs: 200, cutAfterMs: 1_500, reason: "The account's sign-in stops working in this process, so Mako carried the turn on in a new one" }
    renewals.length = 0
    const before = Date.now()
    const conversation = await open()
    const [renewed] = renewals
    assert.equal(renewed?.[0], conversation.id)
    assert.ok(renewed?.[1] !== undefined && renewed[1] >= before + 200 && renewed[1] <= Date.now() + 200, "the driver hears when to let the process go between turns")
    await conversation.prompt("SLOW until the cut")
    await until("the cut", () => conversation.session().connection === "disconnected", 10_000)
    assert.equal(conversation.session().error, lifetime.reason, "its exit says why")
    assert.deepEqual(conversation.session().failureEvidence, { kind: "network", source: "host" }, "a dropped connection, which continues the turn from the saved session")
    assert.deepEqual(renewals.at(-1), [conversation.id, undefined], "and the process gone, there's nothing to let go")
    lifetime = undefined
    console.log("PASS: a launch whose account stops working in its process says when to let it go between turns, and a turn still running then is carried on")
  }
} finally {
  engine.stop()
  rmSync(root, { recursive: true, force: true })
}
