import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { JsonSchema } from "@mako/protocol"
import type { CarriedAuth } from "@mako/protocol/device-trust"
import { TraceService, type TraceAccountDevice, type TraceDependencies } from "@mako/host/application/index"
import { withHostClient } from "@mako/host/base/host-client"
import { formatLogLine } from "@mako/sessions/process-log"
import { followHostLog, hostLog, keepHostLog, logOutcome, openHostLog, traceOp, type HostLogLine } from "@mako/host/base/host-log"
import { LogBudget, SUMMARIZED_LOGGERS } from "@mako/host/base/log-budget"
import { formatTrace, mergeTraces, readTrace, traceRefusal } from "@mako/host/base/log-trace"
import { SyncAreas, syncArea } from "@mako/host/base/sync-areas"
import { TraceQuerySchema, type TraceLines } from "@mako/host/contracts/log-trace"
import { describeSyncArea, type SyncAreasReading } from "@mako/host/contracts/sync-areas"
import { SyncRecorder } from "@mako/host/contracts/sync-readings"
import { followThreadList } from "@mako/host/base/thread-list-area"
import { callChanges } from "@mako/host/transport/callers"

/**
 * Tracing (`docs/tracing.md`): one line per outcome in one shape, chatty info loggers summarized with nothing that went
 * wrong lost, a trace that follows an id across this device's logs and its paired devices', and one registry that says
 * how each sync area stands.
 */

const dir = await mkdtemp(join(tmpdir(), "mako-tracing-"))
try {
  // The convention: `<area> <op> outcome=… reason=… durationMs=… <ids> correlationId=… <fields>`, a failure a warning.
  {
    const heard: HostLogLine[] = []
    const stop = followHostLog((line) => heard.push(line))
    logOutcome({ area: "quiet-sessions", op: "publish inventory", outcome: "ok", ids: { device: "device-1" }, durationMs: 12.4, fields: { rows: 3, held: 1 } })
    let clock = 1_000
    const op = traceOp("settings-sync", "push", { thread: "thread-1" }, () => clock)
    clock += 250
    op.failed({ error: Object.assign(new Error("the account said no: token=abc123secret"), { code: "ECONNRESET" }) }, { attempt: 2 })
    op.ok()
    stop()
    assert.equal(heard.length, 2, "an operation ends once; a second ending is ignored")
    const [published, failed] = heard
    assert.deepEqual(published, { level: "info", scope: "quiet-sessions", message: "publish inventory", fields: { outcome: "ok", durationMs: 12, device: "device-1", rows: 3, held: 1 } })
    assert.equal(failed?.level, "warn")
    assert.deepEqual({ ...failed?.fields, error: undefined }, { outcome: "failed", reason: "ECONNRESET", durationMs: 250, thread: "thread-1", attempt: 2, error: undefined })
    const written = formatLogLine(new Date(0), failed!.level, failed!.scope, failed!.message, failed!.fields)
    assert.equal(written, '1970-01-01T00:00:00.000Z warn  settings-sync push outcome=failed reason=ECONNRESET durationMs=250 thread=thread-1 attempt=2 error="the account said no: token=…"\n')
    // A field named for a secret is never written, whatever it holds.
    assert.match(formatLogLine(new Date(0), "info", "a", "b", { apiKey: "sk-live-1", password: "hunter2", rows: 1 }), / apiKey=… password=… rows=1\n$/)
  }

  // The budget: only a listed periodic total is summarized, its first line a window whole and the rest counted; a line
  // naming a request, Thread or Session, a failure or a warning stays whole even there, and every other logger is whole.
  {
    let now = 0
    const budget = new LogBudget({ now: () => now, windowMs: 60_000 })
    const said = (fields?: HostLogLine["fields"], level: HostLogLine["level"] = "info", message = "Viewer totals") =>
      budget.admit({ level, scope: "peer-reading", message, ...fields && { fields } })
    const written = Array.from({ length: 50 }, (_, index) => said({ bytes: index, elapsedMs: index }).write).filter(Boolean).length
    assert.equal(written, 1, "one whole a window")
    assert.equal(said({ correlationId: "b38de0a2-9318-4fb5-945c-9d164675dc96" }).write, true, "a line naming a request is whole")
    assert.equal(said({ conversation: "c-1" }).write, true, "so is one naming a conversation")
    assert.equal(said({ outcome: "failed" }).write, true, "a failure is never summarized")
    assert.equal(said(undefined, "warn").write, true, "nor a warning")
    const page = Array.from({ length: 50 }, () => said({ bytes: 1 }, "info", "Viewer page").write).filter(Boolean).length
    assert.equal(page, 50, "a logger not on the list is never summarized, however chatty")
    for (const logger of SUMMARIZED_LOGGERS) assert.ok(!/correlation|thread|session/i.test(logger), logger)
    now = 60_000
    const next = said({ bytes: 1 })
    assert.equal(next.write, true, "a new window starts again")
    assert.deepEqual(next.before, { level: "info", scope: "peer-reading", message: "Viewer totals", fields: { summarized: 49, written: 1, windowMs: 60_000, maxMs: 49 } }, "with the last window's summary first")
    now = 120_000
    assert.equal(budget.due().length, 0, "a window with nothing summarized says nothing")
  }

  // Kept with a budget: a chatty logger off the list whole, a listed total summarized as keeping stops.
  {
    const log = openHostLog(join(dir, "budget.log"))
    const stop = keepHostLog(log, { budget: true })
    for (let index = 0; index < 40; index += 1) hostLog("history", "owner history", { op: "host.live-read", outcome: "returned", index })
    for (let index = 0; index < 12; index += 1) hostLog("borrowing", "advertised", { capabilities: 0, used: index, of: 64 })
    stop()
    await log.flush()
    const text = await readFile(log.path, "utf8")
    assert.equal(text.match(/owner history op=host\.live-read outcome=returned index=/g)?.length, 40, "every hop whole")
    assert.equal(text.match(/borrowing advertised capabilities=0/g)?.length, 1, "the first total whole")
    assert.match(text, /borrowing advertised summarized=11 written=1 windowMs=300000\n/, "the rest summarized as keeping stops")
  }

  // Read-only calls are reads: they leave no "call changed something" line, and are replayed as reads.
  for (const channel of ["mako:account-usage", "mako:account-cooldowns", "mako:agents-account-room", "mako:thread-app", "mako:harness-profiles", "mako:trace", "mako:sync-areas"])
    assert.equal(callChanges(channel), false, channel)
  assert.equal(callChanges("mako:agents-report"), true)

  // The trace: an id's lines from the current file, compressed rotations and memory, scrubbed again, in time order;
  // devices merged by their clocks.
  {
    const path = join(dir, "logs", "host.log")
    let clock = Date.parse("2026-12-18T10:00:00.000Z")
    const log = openHostLog(path, { maxBytes: 600, now: () => new Date(clock += 60_000) })
    const id = "b38de0a2-9318-4fb5-945c-9d164675dc96"
    log.write("info", "gateway", "received operation", { op: "host.live-action", correlationId: id })
    for (let index = 0; index < 10; index += 1) log.write("info", "noise", "unrelated", { index })
    log.write("warn", "checkpoints", "over budget", { correlationId: id, note: "Bearer abcdefghijklmnop" })
    log.write("info", "calls", "a call changed something", { method: "mako:live-action", correlationId: id })
    await log.flush()
    const now = clock + 1
    const files = await readTrace([{ path, source: "host" }], { id }, { now })
    const between = (files.lines[1]!.at + files.lines[2]!.at) / 2
    const read = await readTrace([{ path, source: "host" }], { id }, { now, recent: [{ at: between, level: "info", scope: "live", message: "a steer went", fields: { correlationId: id } }] })
    assert.deepEqual(read.lines.map((line) => line.scope), ["gateway", "checkpoints", "live", "calls"], "from rotations, the current file and memory, in time order")
    assert.ok(read.lines.every((line) => line.text.includes(id)))
    assert.doesNotMatch(JSON.stringify(read), /abcdefghijklmnop/, "scrubbed again as read")
    assert.equal(read.lines.find((line) => line.scope === "live")?.source, "memory")
    const noise = (await readTrace([{ path, source: "host" }], { area: "noise", since: 0 }, { now })).lines
    const window = await readTrace([{ path, source: "host" }], { area: "noise", since: noise[3]!.at, until: noise[5]!.at }, { now })
    assert.deepEqual(window.lines.map((line) => /index=(\d+)/.exec(line.text)?.[1]), ["3", "4", "5"], "an area's window")
    const limited = await readTrace([{ path, source: "host" }], { area: "noise", since: 0, limit: 2 }, { now })
    assert.equal(limited.truncated, true)
    assert.deepEqual(limited.lines.map((line) => /index=(\d+)/.exec(line.text)?.[1]), ["8", "9"], "the newest are kept")
    assert.equal(traceRefusal({ id: "abc" }), "An id to trace has 8 characters at least.")
    assert.ok(traceRefusal({}))
    const merged = mergeTraces([
      { device: "here", lines: read.lines.slice(0, 1) },
      { device: "Bo", lines: [{ at: read.lines[0]!.at + 5, level: "info", scope: "gateway-client", text: `${new Date(read.lines[0]!.at + 5).toISOString()} info  gateway-client sending operation correlationId=${id}`, source: "host" }] },
    ])
    assert.deepEqual(merged.map((line) => line.device), ["here", "Bo"])
    assert.match(formatTrace(merged, [{ name: "Studio", outcome: "offline" }]), /^\S+ here info {2}gateway received operation[^\n]*\n\S+ Bo {3}info {2}gateway-client sending operation[^\n]*\n# Studio: offline$/)
  }

  // The trace service: `mako:trace` asks each paired desktop that is online, says how each answered, and merges; a
  // call through the account is refused unless it carries a paired desktop's signature, checked as this very query's.
  {
    const path = join(dir, "here", "host.log")
    const here = openHostLog(path, { now: () => new Date(Date.parse("2026-12-18T22:18:24.064Z")) })
    const id = "6482850d-07f0-4f28-95ad-6354ec91b2e6"
    here.write("info", "gateway", "received operation", { op: "host.live-read", correlationId: id })
    await here.flush()
    const devices: TraceAccountDevice[] = [
      { id: "mac", name: "Mac", kind: "desktop", link: { up: true } },
      { id: "bo", name: "Bo", kind: "desktop", link: { up: true } },
      { id: "studio", name: "Studio", kind: "desktop", link: { up: false } },
      { id: "phone", name: "Phone", kind: "mobile", link: { up: true } },
      { id: "old", name: "Old", kind: "desktop", link: { up: true } },
      { id: "stranger", name: "Stranger", kind: "desktop", link: { up: true } },
    ]
    // The fake trust below never reads a signature's fields, only whether a call carried one.
    const signed: CarriedAuth = {}
    const FakeProofSchema = z.object({}).strict()
    const checks: string[] = []
    const asked: string[] = []
    const dependencies: TraceDependencies = {
      logs: [{ path, source: "host" }],
      devices: async () => ({ devices, current: "mac" }),
      call: async (device, channel, args) => {
        asked.push(`${device.name} ${channel}`)
        if (device.id === "old") throw new Error("This host has no such call")
        const asking = TraceQuerySchema.parse(args[0])
        const answer: TraceLines = { lines: [{ at: Date.parse("2026-12-18T22:18:24.559Z"), level: "info", scope: "gateway-client", source: "host", text: `2026-12-18T22:18:24.559Z info  gateway-client sending operation correlationId=${asking.id ?? ""}` }], truncated: false }
        return JsonSchema.parse(answer)
      },
      carried: (proof) => FakeProofSchema.safeParse(proof).success ? signed : undefined,
      trust: () => ({
        callerAuth: async (target) => target === "stranger" ? undefined : signed,
        refresh: async () => undefined,
        check: async (call) => {
          checks.push(`${call.via} ${call.action} ${await call.digest()}`)
          return call.via === "desktop:bo" ? { run: true, trust: "free" } : { run: false, why: "not paired" }
        },
      }),
      areas: new SyncAreas(),
    }
    const service = new TraceService(dependencies)
    const answer = await withHostClient("desk", () => service.trace({ id }))
    assert.deepEqual(answer.lines.map((line) => `${line.device} ${line.scope}`), ["here gateway", "Bo gateway-client"])
    assert.deepEqual(Object.fromEntries(answer.devices.map((device) => [device.name, device.outcome])), { here: "read", Bo: "read", Studio: "offline", Old: "unsupported", Stranger: "unpaired" }, "a phone isn't asked")
    assert.deepEqual(asked.sort(), ["Bo mako:trace-lines", "Old mako:trace-lines"])
    const hereOnly = await withHostClient("desk", () => service.trace({ id, devices: "here" }))
    assert.deepEqual(hereOnly.devices.map((device) => device.name), ["here"])

    const proof = {}
    assert.equal((await withHostClient("desk", () => service.lines({ id }))).lines.length, 1, "this device's windows read their own logs")
    await assert.rejects(withHostClient("gateway:web:phone", () => service.lines({ id })), /Only a paired desktop/, "the web or a phone through the account can't")
    await assert.rejects(withHostClient("gateway:desktop:stranger", () => service.lines({ id }, proof)), /not paired/)
    assert.equal((await withHostClient("gateway:desktop:bo", () => service.lines({ id }, proof))).lines.length, 1, "a paired desktop's signed call reads")
    assert.ok(checks.length === 2 && checks.every((check) => check.includes("mako:trace-lines")), "checked as a trace's read")

    // Lines said while the service holds them are traced from memory, once even when the log wrote them too.
    const stop = service.follow()
    hostLog("live", "a steer went", { correlationId: id })
    stop()
    const remembered = await withHostClient("desk", () => service.trace({ id, devices: "here" }))
    assert.deepEqual(remembered.lines.map((line) => `${line.scope} ${line.source}`), ["gateway host", "live memory"])
  }

  // The sync areas: each outcome is one line and where the area stands; a status followed writes only its changes.
  {
    let now = 1_000
    const areas = new SyncAreas(() => now)
    const heard: HostLogLine[] = []
    const stopHearing = followHostLog((line) => heard.push(line))
    const stopKeeping = areas.follow()
    const settings = syncArea("settings-sync", "Settings")
    const uploads = syncArea("session-uploads", "Sessions sent to the account")
    const list = syncArea("thread-list", "The account's list of Threads")
    settings.outcome({ op: "push", outcome: "ok", fields: { keys: 3 } })
    now = 2_000
    settings.outcome({ op: "push", outcome: "failed", reason: "signed-out", failure: { error: new Error("401 for token=abc123") } })
    now = 3_000
    settings.outcome({ op: "push", outcome: "failed", reason: "signed-out" })
    for (const sending of [3, 2, 1]) uploads.stands({ op: "send sessions", outcome: "pending", pending: sending })
    uploads.stands({ op: "send sessions", outcome: "ok", pending: 0 })
    list.heard({ seq: 41 })
    const pass = syncArea("cold-pass", "Cold storage").op("keep threads", { device: "mac" }, () => now)
    now = 3_500
    pass.end({ outcome: "skipped", reason: "nothing-due" })
    const reading: SyncAreasReading = areas.readings()
    const by = new Map(reading.areas.map((area) => [area.area, area]))
    assert.deepEqual(by.get("settings-sync"), { area: "settings-sync", label: "Settings", state: "failing", lastOkAt: 1_000, lastAt: 3_000, last: { op: "push", outcome: "failed", reason: "signed-out" }, failing: { since: 2_000, count: 2, reason: "signed-out", error: "401 for token=…" }, facts: { keys: 3 } })
    assert.equal(by.get("session-uploads")?.state, "ok")
    assert.equal(by.get("session-uploads")?.pending, 0)
    assert.deepEqual({ state: by.get("thread-list")?.state, lastOkAt: by.get("thread-list")?.lastOkAt, facts: by.get("thread-list")?.facts }, { state: "ok", lastOkAt: 3_000, facts: { seq: 41 } })
    assert.equal(by.get("cold-pass")?.last?.reason, "nothing-due")
    assert.deepEqual(heard.map((line) => `${line.scope} ${line.message} ${String(line.fields?.outcome)}`), [
      "settings-sync push ok", "settings-sync push failed", "settings-sync push failed",
      "session-uploads send sessions pending", "session-uploads send sessions ok",
      "cold-pass keep threads skipped",
    ], "a status followed writes a line when it changes, not at every count; a stream's frames none")
    assert.equal(heard.find((line) => line.scope === "cold-pass")?.fields?.durationMs, 500)
    settings.outcome({ op: "push", outcome: "ok" })
    assert.equal(areas.readings().areas.find((area) => area.area === "settings-sync")?.failing, undefined, "a success clears the failure")
    assert.match(describeSyncArea({ area: "a", label: "A", state: "failing", lastOkAt: 0, failing: { since: 60_000, count: 3, reason: "signed-out" } }, 25 * 60_000), /^failing for 24 min \(3 times\): signed-out · last done 25 min ago$/)

    // The account's list failing: said in the product's words for each kind, with its one fix where it doesn't fix
    // itself, and a frame heard while it fails isn't its work done.
    const recorder = new SyncRecorder(() => now)
    followThreadList(recorder)
    const threadList = () => areas.readings().areas.find((area) => area.area === "thread-list")
    now = 4_000
    recorder.listRead({ failed: "unreachable", error: "fetch failed", reads: 1, failingMs: 0, signsLeft: true })
    assert.equal(threadList()?.failing?.fix, undefined, "no answer fixes itself once the cloud answers")
    assert.match(describeSyncArea(threadList()!, 4_000), /^failing for under a minute: Can't reach the Mako cloud to list your other devices' Threads\. Mako reads the list again once the cloud answers\. · last done just now$/)
    // Every sign had its read: it says the cloud answers the rest, and offers the one fix rather than promise a read.
    recorder.listRead({ failed: "unreachable", error: "fetch failed", reads: 2, failingMs: 0, signsLeft: false })
    assert.deepEqual({ fix: threadList()?.failing?.fix, said: threadList()?.failing?.said }, { fix: "read-again", said: "The list of your other devices' Threads doesn't arrive, though the Mako cloud answers other calls." })
    // A busy cloud that said when: that's when it's read, and nothing is offered while another sign may come.
    recorder.listRead({ failed: "busy", error: "busy", reads: 2, failingMs: 0, signsLeft: true, retryMs: 30_000 })
    assert.deepEqual({ fix: threadList()?.failing?.fix, said: threadList()?.failing?.said },
      { fix: undefined, said: "The Mako cloud is busy, so your other devices' Threads aren't listed yet. It asked to be asked again later, and Mako reads the list then." })
    // Its time is all that's left: the person needn't wait for it.
    recorder.listRead({ failed: "busy", error: "busy", reads: 3, failingMs: 0, signsLeft: false, retryMs: 3_600_000 })
    assert.deepEqual({ fix: threadList()?.failing?.fix, said: threadList()?.failing?.said }, {
      fix: "read-again",
      said: "The Mako cloud is still too busy to list your other devices' Threads, though it answers other calls. It asked to be asked again later, and Mako reads the list then.",
    })
    // A wait under a second is said no differently: there's no time in the words to round.
    recorder.listRead({ failed: "busy", error: "busy", reads: 4, failingMs: 0, signsLeft: true, retryMs: 300 })
    assert.match(threadList()?.failing?.said ?? "", /asked to be asked again later, and Mako reads the list then\.$/)
    // A refusal says what reads it again, and offers nothing: the cloud would refuse a read the person asked for too.
    recorder.listRead({ failed: "refused", error: "Not this account's.", reads: 1, failingMs: 0, signsLeft: true })
    assert.deepEqual({ fix: threadList()?.failing?.fix, said: threadList()?.failing?.said }, {
      fix: undefined, said: "The Mako cloud refused to list your other devices' Threads. Mako reads the list again once the cloud answers another call or the list changes.",
    })
    recorder.listRead({ failed: "refused", error: "Not this account's.", reads: 2, failingMs: 0, signsLeft: false })
    assert.deepEqual({ fix: threadList()?.failing?.fix, said: threadList()?.failing?.said }, {
      fix: undefined, said: "The Mako cloud refused to list your other devices' Threads. Mako reads the list again when it changes, or when this Mac links to the cloud again.",
    })
    recorder.listRead({ failed: "unreadable", error: "This version of Mako can't read the Mako cloud's answer.", reads: 2, failingMs: 0, signsLeft: true })
    assert.equal(threadList()?.failing?.fix, "update", "an answer this build can't read is fixed by another build")
    assert.equal(threadList()?.failing?.said, "This version of Mako can't read your account's list of Threads.", "said plainly, promising no update")
    now = 600_000
    recorder.listHeard(43)
    assert.deepEqual({ lastOkAt: threadList()?.lastOkAt, state: threadList()?.state, facts: threadList()?.facts }, { lastOkAt: 3_000, state: "failing", facts: { reads: 2, failingMs: 0 } },
      "a word heard while the list fails moves neither its last done nor its facts")
    recorder.listRead({ ok: true, failedReads: 2, failingMs: 596_000 })
    assert.deepEqual({ state: threadList()?.state, lastOkAt: threadList()?.lastOkAt, said: threadList()?.said }, { state: "ok", lastOkAt: 600_000, said: undefined }, "read whole, its failure's words go with it")
    recorder.listRead({ signedOut: true })
    assert.deepEqual({ state: threadList()?.state, held: threadList()?.held?.reason }, { state: "held", held: "a sign-in" }, "signed out, it waits on a sign-in")
    stopKeeping()
    stopHearing()
    settings.outcome({ op: "push", outcome: "failed" })
    assert.equal(areas.readings().areas.find((area) => area.area === "settings-sync")?.state, "ok", "a registry no longer kept hears nothing")
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
console.log("Tracing: one line per outcome, only listed periodic totals summarized and every hop whole, reads not logged as changes, a trace merged across paired devices, and one registry of sync areas")
