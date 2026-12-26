/**
 * "Send now" on a queued message while a turn its harness started by itself runs a long command: the real Claude Code
 * in a sealed home against the scripted model (no account; nothing leaves this machine). Its first turn backgrounds a
 * short command and ends; when the command ends Claude Code wakes by itself and runs a 20 s command, a turn with no
 * Mako message of its own. A message queued then and sent now goes into that turn: taken at once, and heard at the
 * model's next step, with the command's own output, which runs to its end. Before, the window found no Mako turn to
 * steer, said in red that the message stayed queued, and sent nothing (2026-11-30); then Mako stopped the turn for it,
 * killing the command. As the window decides: the running message's ID, or `HARNESS_TURN` when the harness runs its
 * own turn.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/test-steer-harness-turn.ts
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { HARNESS_TURN } from "@mako/host/contracts/live-actions"
import { invokeRuntime } from "@mako/host/transport/connection"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const Snapshot = z.object({
  session: z.object({ status: z.string() }).loose(),
  requests: z.array(z.object({ id: z.string(), status: z.string(), text: z.string(), attachments: z.array(z.unknown()).optional() }).loose()),
  blocks: z.array(z.object({ type: z.string(), status: z.string().optional(), id: z.string().optional() }).loose()).optional(),
}).loose()
const Result = z.object({ state: z.object({ kind: z.string(), reason: z.string().optional() }).loose() }).loose()

const LONG_S = 20
/** Every status, error and failure a snapshot's JSON holds, its launch's own record left out: what a failed start or send says of itself. */
const failuresIn = (snapshot: string): string[] =>
  [...snapshot.matchAll(/"(status|error|failure|why|reason|message)":("(?:[^"\\]|\\.)*"|[a-z]+)/g)].map(([, key, value]) => `${key} = ${value!.slice(0, 400)}`)
let longStarted: number | undefined
let heardSteer: number | undefined
let makoStarted: number | undefined
let heardMako: number | undefined
/** Whether the request that carried each steer carried its command's output too: the command ran to its end. */
let steerWithOutput = false
let makoWithOutput = false
/** Requests heard since the background command started: the first is its own result, any after it the wake. */
let afterBackground = 0
/** What each request the model heard carried, in order: said when the test fails, with the host's last words. */
const requests: string[] = []
const model = await scriptedModel({
  reply: (heard): ScriptedReply => {
    requests.push(["call_bg", "bg-finished", "call_long", "long-done", "QUEUED-STEER", "MAKO-TURN", "QUEUED-MAKO"].filter((word) => heard.includes(word)).join("+") || "the first")
    // The second part: a Mako turn of its own, steered during its long command.
    if (heard.includes("QUEUED-MAKO")) {
      if (heardMako === undefined) makoWithOutput = heard.includes("long-done")
      heardMako ??= Date.now()
      return { text: "Steered again." }
    }
    if (heard.includes("call_mako_long")) return { text: "The second long command finished." }
    if (heard.includes("MAKO-TURN")) {
      makoStarted ??= Date.now()
      return { text: "Running another long command.", call: { id: "call_mako_long", name: "Bash", arguments: { command: `sleep ${LONG_S}; echo long-done` } } }
    }
    if (heard.includes("QUEUED-STEER")) {
      if (heardSteer === undefined) steerWithOutput = heard.includes("long-done")
      heardSteer ??= Date.now()
      return { text: "Steered." }
    }
    if (heard.includes("call_long")) return { text: "The long command finished." }
    // Woken by the background command's end, the turn after its first answered: the harness's own turn runs a long one.
    if (heard.includes("call_bg") && ++afterBackground > 1) {
      longStarted ??= Date.now()
      return { text: "Running the long command.", call: { id: "call_long", name: "Bash", arguments: { command: `sleep ${LONG_S}; echo long-done` } } }
    }
    if (heard.includes("call_bg")) return { text: "Started it in the background." }
    return { text: "Starting.", call: { id: "call_bg", name: "Bash", arguments: { command: "sleep 10; echo bg-finished", run_in_background: true } } }
  },
})
const folder = mkdtempSync(join(tmpdir(), "steer-harness-turn-"))
try {
  const home = seedScratchHome(folder, {})
  mkdirSync(join(folder, "tmp"), { recursive: true })
  home.env.TMPDIR = join(folder, "tmp")
  await pointAt("claude", { root: folder, home: home.home, project: folder, env: home.env, scrub: (text) => text }, model.url, home.env, "test-steer-harness-turn")
  assertScratchEnvironment(home.env, "test-steer-harness-turn")
  const project = join(folder, "project")
  mkdirSync(project)
  const host = startBenchHost({ dataRoot: join(folder, "data"), env: home.env })
  const client = randomUUID()
  const call = (channel: string, ...args: unknown[]) => invokeRuntime(host.socket, client, channel, args, 1, { timeoutMs: 120_000 })
  const id = randomUUID()
  try {
    await benchHostReady(host)
    const first = randomUUID()
    await call("mako:live-start", "claude", project, { conversationId: id, modeId: "bypassPermissions", title: "steer into the harness's own turn", initialRequest: { id: first, text: "START run it in the background", attachments: [] } })
    for (const deadline = Date.now() + 120_000; longStarted === undefined; await new Promise((resolve) => setTimeout(resolve, 1000))) {
      assert.ok(Date.now() < deadline, "Claude Code woke by itself when its background command ended")
    }
    let snapshot = Snapshot.parse(await call("mako:live-snapshot", id))
    for (const deadline = Date.now() + 15_000; !snapshot.blocks?.some((block) => block.type === "tool" && (block.status === "pending" || block.status === "running")); await new Promise((resolve) => setTimeout(resolve, 200))) {
      assert.ok(Date.now() < deadline, "the long command shows as running")
      snapshot = Snapshot.parse(await call("mako:live-snapshot", id))
    }
    assert.equal(snapshot.session.status, "running", "the harness's own turn runs")
    assert.ok(!snapshot.requests.some((request) => request.status === "dispatching"), "with no Mako message of its own")
    const queuedId = randomUUID()
    await call("mako:live-prompt", id, queuedId, "QUEUED-STEER hello", [])
    snapshot = Snapshot.parse(await call("mako:live-snapshot", id))
    const queued = snapshot.requests.find((request) => request.id === queuedId)
    assert.equal(queued?.status, "queued", "a message sent during it queues")
    const running = snapshot.requests.find((request) => request.status === "dispatching")
    const sent = Date.now()
    const result = Result.parse(await call("mako:live-action", id, { kind: "steer-queued", id: randomUUID(), requestId: running?.id ?? HARNESS_TURN, queuedRequestId: queuedId, text: queued!.text, attachments: queued!.attachments ?? [] }))
    assert.equal(result.state.kind, "accepted", `send now is taken: ${result.state.reason ?? ""}`)
    const taken = (Date.now() - sent) / 1000
    assert.ok(taken < 5, `taken ${taken.toFixed(1)} s after send now, not when the command ended`)
    for (const deadline = Date.now() + 60_000; heardSteer === undefined; await new Promise((resolve) => setTimeout(resolve, 200)))
      assert.ok(Date.now() < deadline, "the model hears the message")
    const after = (heardSteer - sent) / 1000
    assert.ok(steerWithOutput, "the model heard it at its next step, with the command's output: the command ran to its end")
    assert.equal(Snapshot.parse(await call("mako:live-snapshot", id)).requests.find((request) => request.id === queuedId)?.status, "canceled", "it went into the turn, not as a message of its own")
    console.log(`PASS: send now during the harness's own turn was taken in ${taken.toFixed(1)} s and heard ${after.toFixed(1)} s later, at the next step, its ${LONG_S} s command left to finish`)

    // The same during a Mako turn's long command, as it always went.
    for (const deadline = Date.now() + 60_000; Snapshot.parse(await call("mako:live-snapshot", id)).session.status === "running"; await new Promise((resolve) => setTimeout(resolve, 250)))
      assert.ok(Date.now() < deadline, "the steered turn ends")
    await call("mako:live-prompt", id, randomUUID(), "MAKO-TURN run it", [])
    for (const deadline = Date.now() + 60_000; makoStarted === undefined; await new Promise((resolve) => setTimeout(resolve, 250)))
      assert.ok(Date.now() < deadline, "the Mako turn starts its long command")
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    const again = randomUUID()
    await call("mako:live-prompt", id, again, "QUEUED-MAKO hello", [])
    snapshot = Snapshot.parse(await call("mako:live-snapshot", id))
    const turn = snapshot.requests.find((request) => request.status === "dispatching")
    const waiting = snapshot.requests.find((request) => request.id === again)
    assert.ok(turn && waiting?.status === "queued", "a Mako turn runs, and the message queues behind it")
    const steeredAt = Date.now()
    const steered = Result.parse(await call("mako:live-action", id, { kind: "steer-queued", id: randomUUID(), requestId: turn.id, queuedRequestId: again, text: waiting.text, attachments: waiting.attachments ?? [] }))
    assert.equal(steered.state.kind, "accepted", `send now during a Mako turn is taken: ${steered.state.reason ?? ""}`)
    const accepted = (Date.now() - steeredAt) / 1000
    assert.ok(accepted < 5, `taken ${accepted.toFixed(1)} s after send now`)
    for (const deadline = Date.now() + 60_000; heardMako === undefined; await new Promise((resolve) => setTimeout(resolve, 200)))
      assert.ok(Date.now() < deadline, "the model hears the second message")
    const second = (heardMako - steeredAt) / 1000
    assert.ok(makoWithOutput, "heard at the next step, with the command's output")
    const settled = Snapshot.parse(await call("mako:live-snapshot", id))
    assert.equal(settled.requests.find((request) => request.id === turn.id)?.interruption, undefined, "the Mako turn wasn't stopped for it")
    console.log(`PASS: send now during a Mako turn's ${LONG_S} s command was taken in ${accepted.toFixed(1)} s and heard ${second.toFixed(1)} s later, at the next step`)
  } catch (error) {
    // A launch the host refused or a harness that stopped says why on the host's standard error, not here.
    const state = await invokeRuntime(host.socket, client, "mako:live-snapshot", [id], 1, { timeoutMs: 5_000 }).then((snapshot) => failuresIn(JSON.stringify(snapshot, (key, value) => (key === "executionContext" ? undefined : value))).join("\n"), (failure: Error) => `none: ${failure.message}`)
    const log = (() => { try { return readFileSync(join(folder, "data", "logs", "host.log"), "utf8").trimEnd().split("\n") } catch { return [] } })()
    const logged = [...log.filter((line) => / (warn|error) /.test(line)).slice(-30), "…", ...log.slice(-40)].join("\n")
    console.error(`The model heard ${requests.length} requests: ${requests.join(", ") || "none"}\nThe conversation:\n${state}\nThe host said last: ${host.said()}\nIts log's warnings and errors, then its last lines:\n${logged}`)
    throw error
  } finally {
    host.child.kill("SIGTERM")
    await new Promise((resolve) => setTimeout(resolve, 1500))
    if (host.child.exitCode === null) host.child.kill("SIGKILL")
  }
} finally {
  await model.close()
  rmSync(folder, { recursive: true, force: true })
}
process.exit(0)
