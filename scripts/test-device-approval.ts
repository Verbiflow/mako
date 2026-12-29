import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { DeviceAccess } from "@mako/host/control/device-access"
import { DeviceKeys } from "@mako/host/control/device-key"
import { RemoteCallerSchema, RemoteControl, RemoteControlHost, type AccountDevice, type RemoteCaller, type RemoteSessions } from "@mako/host/control/remote-control"
import { DeviceTrustHost } from "@mako/host/control/device-trust"

/**
 * A Thread below full access acting on another of the person's devices (`DeviceTrustHost.approve`): each call that acts
 * asks the person there with the call as it is and the agent's reason; they allow it once, for its Thread, always, or
 * not. Unanswered in time, the call says it waits with the ask's ID, its Thread's wait reads the answer
 * (`RemoteControl.watchAsk`), and the same call made again goes ahead once. Looking never asks; a call's steps ask
 * nothing more and go on only with what their own Thread opened; at full access nothing asks and no reason crosses.
 * The sender has passed desktop verification. Exercise the real per-call approval path independently.
 * test-device-grants.ts covers signed desktop requests in each protection mode.
 */

const root = mkdtempSync(join(tmpdir(), "mako-device-approval-"))
const Answer = z.record(z.string(), z.json())
// The host's waits don't hold a process open (their timers are unref'd); this one does, while the test runs.
const alive = setInterval(() => undefined, 1_000)
/** The calls waiting on the person's answer, each ended only when the test says (`endWaits`). */
const waits = new Set<() => void>()
const endWaits = () => {
  for (const end of waits) end()
  waits.clear()
}
try {
  const folder = join(root, "studio")
  const access = new DeviceAccess(folder)
  await access.setProtection("off")
  const trust = new DeviceTrustHost({
    userRoot: folder,
    keys: new DeviceKeys({ userRoot: folder }),
    account: { facts: async () => ({ env: "test", account: "acct", device: "studio-id", name: "studio" }), read: async () => null, post: async () => ({ ok: true, revision: 1 }), devices: async () => [] },
    platform: () => [],
    mode: () => access.protection(),
    setMode: async (mode) => void await access.setProtection(mode),
    actsAlways: () => access.actsAlways(),
    setActAlways: async (on) => void await access.setActAlways(on),
    // The test ends a call's wait itself (`endWaits`): a 300 ms wait on the clock ran out before the test's answer on a
    // busy gate runner (2026-12-08), and the call it had answered said it was still waiting.
    askWaitEnds: () => new Promise<void>((resolve) => void waits.add(resolve)),
  })
  const ran: JsonObject[] = []
  const sessions: RemoteSessions = {
    start: async () => undefined,
    running: () => true,
    call: async (_binding, command): Promise<JsonValue> => {
      ran.push(command)
      return { ok: true, action: String(command.action) }
    },
    stop: async () => undefined,
  }
  const studio = new RemoteControlHost(sessions, () => "studio", { access, trust: {
    check: async () => ({ run: true, trust: "free" }),
    approve: call => trust.approve(call),
    asked: id => trust.asked(id),
    operationIdentity: () => trust.operationIdentity(),
  } })
  let tier: RemoteCaller["tier"] = "ask"
  const now = Date.now()
  const devices: AccountDevice[] = [
    { id: "here-id", name: "Kitchen Mac", kind: "desktop", platform: "mac", lastSeenAt: new Date(now).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
    { id: "studio-id", name: "studio", kind: "desktop", platform: "mac", lastSeenAt: new Date(now).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
  ]
  const sent: JsonObject[] = []
  const caller = new RemoteControl({
    devices: async () => ({ devices, current: "here-id" }),
    call: async (_device, _channel, args) => {
      const who = RemoteCallerSchema.parse(args[0])
      const command = Answer.parse(args[1])
      sent.push(command)
      return studio.run("desktop:here-id", who, command, AbortSignal.timeout(10_000))
    },
    caller: () => ({ thread: "t-1", label: "Checkout flow", tier }),
    dataDir: () => join(root, "data"),
  })
  const signal = AbortSignal.timeout(30_000)
  const asks = async () => (await trust.view()).asks.filter((ask) => ask.call)
  const answerNext = async (answer: "once" | "thread" | "always" | "deny") => {
    for (let tries = 0; tries < 200; tries += 1) {
      const [ask] = await asks()
      if (ask) return trust.act({ kind: "answer", ask: ask.id, answer })
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error("no call was asked")
  }
  const shell = (source: string, reason?: string): JsonObject => ({ action: "dispatch", operation: { kind: "command", language: "shell", source, cwd: "~/shop" }, ...(reason && { reason }) })

  // Looking never asks.
  assert.deepEqual(await caller.call("c1", "studio", { action: "observe" }, signal), { ok: true, action: "observe" })
  assert.equal((await asks()).length, 0)

  // A command says why: without a reason it's refused before anyone is asked, saying how.
  await assert.rejects(caller.call("c1", "studio", { action: "exec", cmd: "npm test" }, signal), /say it in reason, as d\.run\(\{cmd, reason/)
  assert.equal((await asks()).length, 0, "nobody was asked")

  // Allow once: the card shows the call as it is, its folder and the reason; it runs, and its reason doesn't.
  const once = caller.call("c1", "studio", shell("npm run seed -- --token=sk-ant-abcdefghijklmnopqrstuvwxyz", "Seed products for the checkout test"), signal)
  const [shown] = await (async () => {
    for (;;) {
      const waiting = await asks()
      if (waiting.length) return waiting
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  })()
  assert.equal(shown!.call!.cwd, "~/shop")
  assert.equal(shown!.call!.reason, "Seed products for the checkout test")
  assert.match(shown!.call!.what, /^shell: npm run seed -- --token=/)
  assert.doesNotMatch(shown!.call!.what, /sk-ant-/, "secrets are masked on the card")
  await trust.act({ kind: "answer", ask: shown!.id, answer: "once" })
  assert.deepEqual(await once, { ok: true, action: "dispatch" })
  assert.equal(ran.at(-1)!.reason, undefined, "what runs carries no reason")
  console.log("ok  each call that acts asks with the call as it is (secrets masked), its folder and reason; once runs that call")

  // Once is once: the same call asks again, and a no refuses it.
  const again = caller.call("c1", "studio", shell("npm run seed", "Seed again"), signal)
  await answerNext("deny")
  await assert.rejects(again, /The person didn't allow it\. Nothing ran on the device\./)
  console.log("ok  once allows one call; don't allow refuses it, and nothing runs")

  // Unanswered in time: it says it waits, with the ask; the wait hears the answer, and the same call then goes once.
  const waited = shell("npm run build", "Build the app to test checkout")
  const saying = caller.call("c1", "studio", waited, signal).then(() => "", (error: Error) => error.message)
  for (let tries = 0; tries < 200 && !(await asks()).length; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  endWaits()
  const said = await saying
  const ask = /ask: "([^"]+)"/.exec(said)?.[1]
  assert.ok(ask, said)
  assert.match(said, /^Waiting for the person on studio to allow it: .*Call wait with on: \[\{device: "studio", ask: "[^"]+"\}\] and end your turn; once they allow it, make the same call again\.$/)
  const heard: string[] = []
  assert.equal(await caller.watchAsk("c1", "studio", "no-such-ask", (words) => heard.push(words)), false, "no such ask: nothing to wait on")
  const retired = new AbortController()
  assert.equal(await caller.watchAsk("c1", "studio", ask!, (words) => heard.push(words), retired.signal), true)
  await trust.act({ kind: "answer", ask: ask!, answer: "once" })
  const replacement: string[] = []
  assert.equal(await caller.watchAsk("c1", "studio", ask!, (words) => replacement.push(words)), true)
  retired.abort()
  assert.match(replacement[0]!, /allowed it/, "a second subscriber hears the answer even before the first polls")
  assert.deepEqual(await caller.call("c1", "studio", waited, signal), { ok: true, action: "dispatch" }, "the same call goes, once")
  // The poll reads it on its next round: read here directly as the wait does.
  assert.deepEqual(Answer.parse(await caller.call("c1", "studio", { action: "approval", ask: ask! }, signal)), { ask: ask!, state: "allowed" })
  const repeat = caller.call("c1", "studio", waited, signal)
  await answerNext("deny")
  await assert.rejects(repeat, /didn't allow/, "and only once")
  console.log("ok  unanswered, the call says what to wait on; allowed later, the same call goes once")

  // For this Thread: its later calls go without asking; Ask again ends it.
  const thread = caller.call("c1", "studio", { action: "click", ref: "e12" }, signal)
  await answerNext("thread")
  await thread
  assert.equal((await trust.view()).allowed.length, 1)
  assert.deepEqual(await caller.call("c1", "studio", { action: "click", ref: "e13" }, signal), { ok: true, action: "click" })
  assert.equal((await asks()).length, 0, "not asked again")
  const audit = await access.recent(3)
  assert.deepEqual(audit.map((entry) => entry.approval), ["thread", "thread", "denied"], "the audit names how each was answered")
  await trust.act({ kind: "ask-again", key: (await trust.view()).allowed[0]!.key })
  const asking = caller.call("c1", "studio", { action: "click", ref: "e14" }, signal)
  await answerNext("always")
  await asking
  console.log("ok  for this Thread its calls go without asking until the person asks again")

  // Always: every call from elsewhere goes, until they turn it off in Settings.
  assert.equal((await trust.view()).actAlways, true)
  assert.deepEqual(await caller.call("c1", "studio", shell("ls", "List the shop"), signal), { ok: true, action: "dispatch" })
  await trust.act({ kind: "act-always", on: false })
  const off = caller.call("c1", "studio", shell("ls", "List the shop"), signal)
  await answerNext("deny")
  await assert.rejects(off)
  console.log("ok  always lets every call go until it's turned off")

  // A step goes on only with its own Thread's work: a transfer's commit by another Thread is refused.
  await assert.rejects(studio.run("desktop:here-id", { thread: "t-2", label: "Other", tier: "ask" }, { action: "xfer-commit", id: "not-theirs" }, signal), /isn't one Other started here/)

  // At full access nothing asks, and the reason never crosses (a device before reasons reads the call as ever).
  tier = "full"
  const before = sent.length
  await caller.call("c1", "studio", shell("npm test", "Run the tests"), signal)
  assert.equal(sent[before]!.reason, undefined)
  assert.equal((await asks()).length, 0)
  console.log("ok  at full access nothing asks, and no reason is sent")
  console.log("device approval: ok")
} finally {
  clearInterval(alive)
  rmSync(root, { recursive: true, force: true })
}
