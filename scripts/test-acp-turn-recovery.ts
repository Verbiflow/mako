import "./lib/harness-launch-guard.mjs"
import { ToolDelivery } from "@mako/host/harnesses/tool-delivery"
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
import { MODEL_REQUEST_FAILED, MODEL_STALLED } from "@mako/sessions/events"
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

async function open(options: { env?: NodeJS.ProcessEnv; resume?: string; on?: typeof engine } = {}) {
  const on = options.on ?? engine
  const id = randomUUID()
  const events: LiveDriverEvent[] = []
  const started = await on.start(root, admitted("recovery-fixture", {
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
      await on.prompt(id, text, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    },
    steer: (text: string) => on.steer(id, { id: randomUUID(), expectedRunId: session().nativeRunId ?? "", text, attachments: [] }),
    close: () => on.close(id),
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
  // The fixture supports load but has no HTTP MCP transport. Its system slot must never claim a missing tool.
  for (const via of ["session", "launch"] as const) {
    const grant = { token: "", makoUrl: "http://localhost/mako", computerUrl: "http://localhost/computer" }
    const tools = new Map<string, ToolDelivery>()
    const openings = join(root, "openings-" + via)
    const connection = createAcpEngine({
      ...source,
      systemPrompt: antigravityAcp.systemPrompt,
      launch: async options => ({
        ...(await source.launch(options))!,
        ...via === "launch" && { prepareMcp: async () => async () => {} },
      }),
    }, {
      processes: host.discovery, servesMcp: () => false, appRoot: resolve("."), approvalRoot: join(root, "approvals"),
      toolDelivery: tools, serversVia: via,
    })
    const id = randomUUID()
    let resume: string | undefined
    for (const attempt of [1, 2]) {
      const delivery = new ToolDelivery(grant)
      tools.set(id, delivery)
      try {
        const session = await connection.start(root, admitted(source.provider, {
          conversationId: id, emit: () => {}, conversationTools: grant, resume,
          projectInstructions: { paths: [], fallbackNames: [], block: { id: "project-files", text: attempt === 1 ? "Project A" : "Project B" } },
        }, { env: { PATH: process.env.PATH, HOME: root, FIXTURE_OPENINGS: openings } }))
        assert.ok(session.nativeId)
        resume = session.nativeId
        const seen = readFileSync(openings, "utf8").trim().split("\n")
        assert.equal(seen.length, attempt)
        assert.equal(seen.at(-1), [attempt === 1 ? "new" : "load", attempt === 1 ? "A" : "B", via === "launch" ? "routes" : "no-tools"].join(" "), "the receiving ACP agent sees current metadata and only granted routes")
        assert.equal(delivery.thread, via === "launch" ? "offered" : "unavailable")
        assert.equal(delivery.computer, delivery.thread)
      } finally {
        await connection.close(id)
      }
    }
  }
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

  // ── A model that stops answering after a long command, as Gemini did under agy on 2026-12-07: a `modal run` said
  // nothing for 2m 44s while it ran, and once it returned agy's model answered nothing for 20 minutes. The command is
  // no stall however long it runs; the silence after it is; and a message the person sends into the stalled turn gets
  // the whole window before Mako cancels the request carrying it (that day it got 107 s, and the turn failed).
  {
    const AFTER_MS = 600
    const stalling = createAcpEngine({
      ...source,
      steering: antigravityAcp.steering,
      stallRecovery: { ...antigravityAcp.stallRecovery!, afterMs: AFTER_MS },
      watchTurn: () => ({ ended: () => undefined, stalled: () => undefined }),
    }, { processes: host.discovery, servesMcp: () => false, appRoot: resolve("."), approvalRoot: join(root, "approvals") })
    try {
      const conversation = await open({ on: stalling, env: { FIXTURE_SILENT_MODEL: "1" } })
      const stalls: number[] = []
      let doneAt = 0
      const watching = setInterval(() => {
        const count = conversation.labels().filter((label) => label === MODEL_STALLED).length
        while (stalls.length < count) stalls.push(Date.now())
        if (!doneAt && conversation.updates().some((update) => (update.kind === "tool" || update.kind === "tool-update") && update.status === "completed")) doneAt = Date.now()
      }, 10)
      try {
        const began = Date.now()
        await conversation.prompt(`LONG ${3 * AFTER_MS}`)
        await until("the command to return", () => doneAt > 0)
        assert.ok(doneAt - began >= 3 * AFTER_MS, "the command ran its whole time")
        assert.deepEqual(stalls, [], "a command silent for three stall windows is no stall")
        await until("the stall after it", () => stalls.length === 1)
        assert.ok(stalls[0]! - doneAt >= AFTER_MS, `the silence counts from the command's end (${stalls[0]! - doneAt} ms)`)
        await delay(AFTER_MS / 2)
        const steered = Date.now()
        assert.deepEqual(await conversation.steer("What happened?"), { kind: "accepted" })
        await until("the stall after the steer", () => stalls.length === 2)
        assert.ok(stalls[1]! - steered >= AFTER_MS, `the steer had the whole window (${stalls[1]! - steered} ms of ${AFTER_MS})`)
        assert.ok(sent().some((line) => line.endsWith("What happened?")), "and reached the agent")
      } finally {
        clearInterval(watching)
        await conversation.close()
      }
    } finally {
      stalling.stop()
    }
    console.log("PASS: a long silent command is never a stall, the silence after it is, and a steer into the stall gets the whole window")
  }
} finally {
  engine.stop()
  rmSync(root, { recursive: true, force: true })
}
