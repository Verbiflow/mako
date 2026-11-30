import assert from "node:assert/strict"
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { existsSync, statSync } from "node:fs"
import { z } from "zod"
import { handOffPrompt } from "@mako/host/conversations/native-prompt"
import { randomUUID } from "node:crypto"
import { NativeRuns } from "@mako/host/conversations/native-runs"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { SessionMemory } from "@mako/host/threads/session-memory"
import type { ResumeVerdict } from "@mako/host/contracts/conversation-control"
import type { ThreadRef } from "@mako/sessions"
import { ExecutionContextSchema } from "@mako/host/contracts/execution-context"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

const root = await mkdtemp(join(tmpdir(), "mako-native-admission-"))
const provider = "native-admission-fixture"
const ref: ThreadRef = { harness: provider, nativeId: "native-fixture", path: join(root, "session"), cwd: root }
const memory = new SessionMemory(join(root, "memory.sqlite"), { pid: process.pid, startedAt: Date.now(), label: "native admission fixture" })
let prepareGate = Promise.resolve()
let preparations = 0
let claims = 0
let releases = 0
let verdict: ResumeVerdict = { kind: "held", by: "external executor" }
let pipeDescendant = false
let resolutions = 0
let credential = "admitted-fixture-credential"
let refuseCredential = false
let prepareStarted = () => {}
let dropping: string[] = []
/** The fixture as a CLI that takes its prompt from standard input, or from the file a flag names. */
let promptMode: "stdin" | "file" | undefined
const PROMPT_ECHO = "const fs = require('node:fs'); const at = process.argv.indexOf('--prompt-file'); const text = fs.readFileSync(at >= 0 ? process.argv[at + 1] : 0, 'utf8'); console.log(JSON.stringify({ text, argv: process.argv }))"
const unregister = providerHost.nativeRunners.register({
  provider, transport: "fixture-headless", available: () => true, fastMode: "unsupported", carries: [],
  launchCredentials: { kind: "resolved", resolve: async env => {
    resolutions++
    if (refuseCredential) throw new Error("Fixture credential unavailable")
    return { env: { ...env, NATIVE_FIXTURE_CREDENTIAL: credential }, credential: { kind: "configured", source: "fixture-record", revision: { kind: "reported", value: "fixture-revision", via: "fixture record" } } }
  } },
  prepare: async (options, env) => { preparations++; assert.equal(env.NATIVE_FIXTURE_CREDENTIAL, "admitted-fixture-credential"); prepareStarted(); await prepareGate; return { options, dropped: dropping } },
  resume: (_id, prompt, _options, env) => {
    assert.equal(env?.NATIVE_FIXTURE_CREDENTIAL, "admitted-fixture-credential", "command construction retains the prepared credential snapshot")
    if (promptMode) return { command: process.execPath, args: ["-e", PROMPT_ECHO, "--"], prompt: { text: prompt, ...promptMode === "file" && { fileFlag: "--prompt-file" } } }
    return { command: process.execPath, args: pipeDescendant
    ? [fileURLToPath(new URL("./fixtures/native-pipe-child.mjs", import.meta.url)), "leader", root]
    : ["-e", "if (process.env.NATIVE_FIXTURE_CREDENTIAL !== 'admitted-fixture-credential') process.exit(1); console.log('own-native-fixture'); setTimeout(() => {}, 40)"] }
  },
  fresh: () => { throw new Error("Recovery must not fall back to a fresh session") },
  describe: () => ({}),
})
const claim = () => {
  const id = randomUUID()
  memory.hold(provider, ref.nativeId, id)
  claims++
  return () => { releases++; memory.release(provider, ref.nativeId, id) }
}
try {
  const runs = new NativeRuns(providerHost, () => {}, { assessResume: async () => verdict, claimSession: claim })
  await assert.rejects(runs.resume(ref, "must not dispatch"), /external executor/)
  assert.equal(runs.state(ref.path), null)
  assert.equal(claims, 0, "an external owner refuses before a local claim or spawn")
  const unassessed = new NativeRuns(providerHost, () => {})
  await assert.rejects(unassessed.resume(ref, "missing assessment"), /cannot be resumed/)
  assert.equal(unassessed.lifecycleWork().length, 0, "refused preparation releases the reservation")

  verdict = { kind: "resumable", record: "unknown" }
  await assert.rejects(new NativeRuns(providerHost, () => {}, { assessResume: async () => verdict }).resume(ref, "missing claim"), /ownership is unavailable/)
  const gate = Promise.withResolvers<void>()
  prepareGate = gate.promise
  const before = preparations
  const first = runs.resume(ref, "one request", { captureOutput: true })
  await assert.rejects(runs.resume(ref, "concurrent request", { captureOutput: true }), /preparing writer/)
  credential = "later-fixture-selection"
  gate.resolve()
  const launched = await first
  const context = ExecutionContextSchema.parse(launched.executionContext)
  assert.equal(context.transport, "fixture-headless")
  assert.equal(context.identity.kind, "unavailable", "configured credentials do not prove a native identity")
  assert.equal(context.runtime.kind, "unavailable", "the host version is not the native runtime version")
  assert.equal(context.service?.kind, "unavailable")
  assert.equal(context.store.kind, "unavailable", "a requested session path is not a located native store")
  assert.equal(context.credential?.kind, "configured")
  assert.ok(!JSON.stringify(context).includes("admitted-fixture-credential"), "public state excludes private environment values")
  assert.equal(preparations, before + 1, "only the winning request prepares the native command")
  assert.equal(claims, 1)
  const output = await runs.wait(ref.path)
  assert.equal(output.state.status, "done")
  assert.deepEqual(output.state.executionContext, context, "settlement retains this launch's public facts")
  assert.equal(output.text.trim(), "own-native-fixture")
  assert.equal(releases, 1, "settlement releases the exact cooperating-host claim once")
  credential = "admitted-fixture-credential"
  const resolvedBefore = resolutions
  refuseCredential = true
  await assert.rejects(runs.resume(ref, "unreadable credential"), /Fixture credential unavailable/)
  assert.equal(resolutions, resolvedBefore + 1)
  assert.equal(claims, 1, "failed credential resolution cannot claim or spawn a different identity")
  assert.equal(runs.lifecycleWork().length, 0)
  refuseCredential = false

  const cancelled = Promise.withResolvers<void>()
  const preparing = Promise.withResolvers<void>()
  prepareGate = cancelled.promise
  prepareStarted = () => preparing.resolve()
  const cancelledStart = runs.resume(ref, "Stop during preparation", { captureOutput: true })
  const cancelledResult = assert.rejects(cancelledStart, /startup was cancelled/)
  await preparing.promise
  const oldToken = runs.stopToken(ref.path)
  assert.ok(oldToken)
  assert.equal(runs.lifecycleWork()[0]?.stoppable, true)
  assert.equal(runs.lifecycleWork()[0]?.id, `native:${ref.path}`, "application Stop routes preparation through the same native owner")
  runs.abort(ref.path, oldToken)
  cancelled.resolve()
  await cancelledResult
  assert.equal(claims, 1, "startup cancellation precedes ownership claim and native spawn")
  assert.equal(runs.lifecycleWork().length, 0, "cancelled preparation drains its reservation")
  const replacement = Promise.withResolvers<void>()
  const replacing = Promise.withResolvers<void>()
  prepareGate = replacement.promise
  prepareStarted = () => replacing.resolve()
  const replacementStart = runs.resume(ref, "replacement after Stop", { captureOutput: true })
  await replacing.promise
  assert.notEqual(runs.stopToken(ref.path), oldToken)
  runs.abort(ref.path, oldToken)
  replacement.resolve()
  await replacementStart
  const replacementOutput = await runs.wait(ref.path)
  assert.equal(replacementOutput.state.status, "done", "a stale Stop cannot cancel the next preparation")
  assert.equal(claims, 2)
  assert.equal(releases, 2)
  prepareGate = Promise.resolve()
  prepareStarted = () => {}

  const other = randomUUID()
  memory.hold(provider, ref.nativeId, other)
  await assert.rejects(runs.resume(ref, "competing hold"), /already open|held|fixture/i)
  assert.equal(claims, 2, "a racing claim cannot spawn another writer")
  memory.release(provider, ref.nativeId, other)
  assert.equal(runs.lifecycleWork().length, 0)
  pipeDescendant = true
  await runs.resume(ref, "retain until descendant drains", { captureOutput: true })
  const descendantResult = runs.wait(ref.path)
  let settled = false
  void descendantResult.then(() => { settled = true })
  const deadline = Date.now() + 5_000
  let leaderExited = false
  while (!leaderExited && Date.now() < deadline) {
    try {
      const pid = Number(await readFile(join(root, "leader-pid"), "utf8"))
      try { process.kill(pid, 0) } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ESRCH") leaderExited = true
        else throw error
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
    }
    if (!leaderExited) await delay(10)
  }
  assert.equal(leaderExited, true, "the independently spawned leader actually exited")
  assert.equal(settled, false, "leader exit cannot settle while its descendant holds output")
  assert.equal(releases, 2, "the claim remains held after leader exit")
  await assert.rejects(runs.resume(ref, "must not race descendant"), /active writer/)
  await writeFile(join(root, "release-pipes"), "release")
  const drained = await descendantResult
  assert.equal(drained.text, "leader\ndescendant:" + "🦉".repeat(16_384))
  assert.equal(releases, 3, "closed pipes release the claim exactly once")
  assert.equal(runs.lifecycleWork().length, 0)
  // After the leader exits, explicit Stop still owns the descendant's group.
  for (const file of ["leader-pid", "descendant-pid", "release-pipes"]) await rm(join(root, file), { force: true })
  await runs.resume(ref, "stop the descendant after leader exit", { captureOutput: true })
  let descendant = 0
  for (const deadline = Date.now() + 5_000; ; await delay(10)) {
    const leader = Number(await readFile(join(root, "leader-pid"), "utf8").catch(() => "0"))
    descendant = Number(await readFile(join(root, "descendant-pid"), "utf8").catch(() => "0"))
    if (leader && descendant) {
      try { process.kill(leader, 0) } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ESRCH") break
        throw error
      }
    }
    assert.ok(Date.now() < deadline, "the next leader exited with its descendant still holding output")
  }
  assert.equal(releases, 3, "the descendant still holds the exact writer claim")
  runs.abort(ref.path, runs.stopToken(ref.path)!)
  assert.equal((await runs.wait(ref.path, 5_000)).state.status, "stopped")
  assert.throws(() => process.kill(descendant, 0), { code: "ESRCH" })
  assert.equal(releases, 4, "explicit Stop reaps the tree before releasing its claim")
  // A setting the command line can't carry is said on the reply's run, for the line under that reply.
  pipeDescendant = false
  dropping = ["effort"]
  const told: HostEvent[] = []
  const saying = new NativeRuns(providerHost, (event) => told.push(event), { assessResume: async () => verdict, claimSession: claim })
  assert.deepEqual((await saying.resume(ref, "a setting it can't carry", { captureOutput: true })).dropped, ["effort"])
  assert.deepEqual((await saying.wait(ref.path)).state.dropped, ["effort"], "the settled run still says it")
  assert.ok(!told.some((event) => event.type === "notice"), "never as a toast")
  dropping = []
  assert.equal((await saying.resume(ref, "a reply that carries everything", { captureOutput: true })).dropped, undefined)
  await saying.wait(ref.path)
  // The prompt reaches the CLI, and never its command line, which every user of the machine can read.
  const Echo = z.object({ text: z.string(), argv: z.array(z.string()) })
  const words = "private words for the harness\nover two lines"
  for (const mode of ["stdin", "file"] as const) {
    promptMode = mode
    await runs.resume(ref, words, { captureOutput: true })
    const { state, text } = await runs.wait(ref.path)
    assert.equal(state.status, "done", `${mode}: ${state.error ?? ""}`)
    const echo = Echo.parse(JSON.parse(text))
    assert.equal(echo.text, words, `${mode}: the CLI reads the prompt`)
    assert.ok(!echo.argv.some((argument) => argument.includes("private words")), `${mode}: the command line carries no prompt`)
    if (mode === "file" && process.platform === "darwin") assert.deepEqual(echo.argv.slice(-2), ["--prompt-file", "/dev/stdin"], "a file-reading CLI is named its standard input")
    else if (mode === "file") assert.equal(existsSync(echo.argv.at(-1)!), false, "its prompt file is gone once the run ends")
  }
  promptMode = undefined
  // Off macOS, a file only this user reads, gone once the run ends.
  const handoff = handOffPrompt({ text: words, fileFlag: "--prompt-file" }, false, root)
  const file = handoff.args[1]!
  assert.equal(handoff.args[0], "--prompt-file")
  assert.equal(handoff.stdin, undefined)
  assert.equal(await readFile(file, "utf8"), words)
  assert.equal(statSync(file).mode & 0o777, 0o600, "only this user can read the prompt file")
  assert.equal(statSync(dirname(file)).mode & 0o777, 0o700, "nor list its folder")
  handoff.release()
  assert.equal(existsSync(dirname(file)), false, "the prompt file is removed when the run ends")
  console.log("Native admission: refusal, concurrent preparation, exact claims, leader exit with inherited pipes and lossless descendant output, prompts outside the command line verified")
} finally {
  await writeFile(join(root, "release-pipes"), "release").catch(() => {})
  unregister()
  memory.close()
  await rm(root, { recursive: true, force: true })
}
