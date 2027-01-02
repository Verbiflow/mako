import "./test-usage-provenance.ts"
import { randomUUID } from "node:crypto"
import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { AccountUsageAnswerSchema, latestLimits, placePeriods, placeTotals, USAGE_DIGEST_ROWS, usageWindowSince, type AccountUsageAnswer, type UsageDigest } from "@mako/protocol/account-usage"
import { claudeUsageHistory } from "@mako/host/harnesses/claude/usage-history"
import { ThreadStore, threadStorePath } from "@mako/host/threads/store"
import { MoveIdSchema, RuntimeIdSchema } from "@mako/host/contracts/thread-execution"
import { UsageLedger } from "@mako/host/usage/ledger"
import { usageSummary } from "@mako/host/usage/summary"
import { usageWindow } from "@mako/host/contracts/automations-usage-updates"
import { DIGEST_EVERY_MS, DIGEST_SETTLE_MS, digestOf, fitted, LOOKED_EVERY_MS, LOOKED_SETTLE_MS, UsageDigestUpload } from "@mako/host/usage/account-digest"
import { UsageViewers } from "@mako/host/harnesses/usage-viewers"

/**
 * Account-wide usage: a place's summary says its hours, its digest is what the account keeps, and every viewer cuts
 * every place's hours into the same rows: a cloud machine's turn shows beside the Mac's, on the desk and the phone.
 */
const NOW = Date.parse("2026-11-29T18:30:00Z")
const HOUR = 3_600_000
const scratch = await mkdtemp(join(tmpdir(), "mako-account-usage-"))
try {
  // A place's own records: two calls an hour apart, one with the harness's cost, one priced by nothing (an unknown model).
  const user = join(scratch, "user")
  await mkdir(join(user, "sessions"), { recursive: true })
  const message = (id: string, at: number, input: number, output: number, cost?: number) =>
    JSON.stringify({ type: "message", id, timestamp: new Date(at).toISOString(), message: { role: "assistant", model: "a-model-without-a-price", usage: { input, output, cacheRead: 0, cacheWrite: 0, ...cost !== undefined && { cost: { total: cost } } } } })
  await writeFile(join(user, "sessions", "s.jsonl"), [
    JSON.stringify({ type: "session", id: "s", cwd: "/work" }),
    message("a", NOW - 2 * HOUR, 1_000, 200, 0.5),
    message("b", NOW - HOUR + 60_000, 3_000, 100),
  ].join("\n") + "\n")
  const summary = await usageSummary([], user, join(scratch, "home"), undefined, { now: NOW, env: {} })
  assert.deepEqual(summary.hourSources, ["Mako"])
  const hour = Math.floor(NOW / HOUR)
  assert.deepEqual(summary.hours, [[hour - 2, 0, 1_200, 0.5, 0, 1], [hour - 1, 0, 3_100, 0, 0, 1]], "each hour, by source, priced as the windows price it")
  assert.equal(usageWindow(summary, "month").total.messages, 2)

  // The digest the account keeps: its hours, its limits, its name.
  const limits = [{ harness: "claude", account: "you@example.com", plan: "max", readAt: NOW - 60_000, windows: [{ usedPercent: 42, windowMinutes: 10_080, resetsAt: NOW + 86_400_000 }] }]
  const mac = digestOf(summary, limits, "Studio Mac", NOW)
  assert.equal(mac.hours.length, 2)
  const old = digestOf({ ...summary, hours: [[hour - 100 * 24, 0, 9, 0, 0, 1], [hour - 60 * 24, 0, 7, 0, 0, 1], ...summary.hours ?? []] }, [], "Studio Mac", NOW)
  assert.equal(old.hours.length, 3, "rows past the longest window (USAGE_DIGEST_DAYS) aren't sent; a day row within it is")
  // A busy place: seven sources every hour for 40 days is past the cap; its oldest days are summed by the day, nothing lost.
  const busy = Array.from({ length: 40 * 24 * 7 }, (_, index): [number, number, number, number, number, number] => [hour - 40 * 24 + Math.floor(index / 7), index % 7, 10, 0.01, 0.005, 1])
  const fit = fitted(busy, USAGE_DIGEST_ROWS)
  assert.ok(fit.length <= USAGE_DIGEST_ROWS && fit.length > USAGE_DIGEST_ROWS - 7 * 24, "folded a day at a time, only as far as needed")
  assert.equal(fit.reduce((sum, row) => sum + row[2], 0), busy.length * 10, "every token stays in")
  assert.equal(fit.reduce((sum, row) => sum + row[5], 0), busy.length)
  assert.deepEqual(fit.at(-1), busy.at(-1), "the newest hours stay hours")
  assert.ok(fit[0]![0] <= busy[0]![0], "the oldest day is still said")
  assert.deepEqual(fitted(busy.slice(-100), USAGE_DIGEST_ROWS), busy.slice(-100), "rows that fit are as they were")

  // A cloud machine's turn, told on its own credential, and a phone's read of both: the same rows as the desk's.
  const machine: UsageDigest = { name: "Cloud machine", at: NOW, sources: ["Claude Code"], hours: [[hour - 1, 0, 50_000, 0.75, 0.75, 4]], limits: [{ ...limits[0]!, readAt: NOW - 1_000, windows: [{ usedPercent: 47, windowMinutes: 10_080, resetsAt: NOW + 86_400_000 }] }] }
  const answer: AccountUsageAnswer = AccountUsageAnswerSchema.parse({ places: [
    { id: "device-1", kind: "device", digest: mac },
    { id: "machine:m-0000000000000001", kind: "machine", digest: machine },
    { id: "machine:m-0000000000000002", kind: "machine", digest: { ...machine, hours: [[hour - 3, 0, 10_000, 0.25, 0, 1]], limits: [] } },
  ] })
  const rows = placeTotals(answer, usageWindowSince("day", NOW), NOW + 1)
  assert.deepEqual(rows.map((row) => [row.name, row.tokens, row.calls, Number(row.cost.toFixed(2))]), [["Cloud machines", 60_000, 5, 1], ["Studio Mac", 4_300, 2, 0.5]], "every cloud machine as one row, beside the Mac")
  assert.equal(rows[0]!.estimated, 0.75)
  assert.deepEqual(latestLimits(answer).map((reading) => reading.windows[0]!.usedPercent), [47], "each account's latest reading, wherever it was read")
  assert.deepEqual(placeTotals(answer, NOW - HOUR / 2, NOW + 1), [], "a span with nothing spent has no rows")
  // The phone's chart of the same hours: every period of the span, oldest first, whole and by source, summing to the rows.
  const day = placePeriods(answer, "day", NOW)
  assert.deepEqual([day.id, day.resolution, day.periods.length], ["day", "hour", 24], "the last 24 hours by the hour, the empty ones included")
  assert.equal(day.periods[0]!.start, usageWindowSince("day", NOW))
  const summed = day.periods.reduce((sum, period) => sum + period.total.tokens, 0)
  assert.equal(summed, rows.reduce((sum, row) => sum + row.tokens, 0), "the chart and the rows read the same hours")
  const last = day.periods.find((period) => period.start === (hour - 1) * HOUR)!
  assert.deepEqual(Object.keys(last.sources).sort(), ["Claude Code", "Mako"], "each source's part of an hour")
  assert.equal(last.total.estimatedCost, 0.75, "an estimate stays one, so the chart's readout marks it")
  const month = placePeriods(answer, "month", NOW)
  assert.deepEqual([month.resolution, month.periods.length], ["day", 30], "the last 30 days by the viewer's days")
  assert.equal(month.periods.reduce((sum, period) => sum + period.total.tokens, 0), summed, "every hour in one of the month's days")

  // One Thread moves to a second device and returns. Each harness has the entire prefix after a move.
  let at = NOW - 60_000
  const nativeId = crypto.randomUUID()
  const facts = { conversationId: crypto.randomUUID(), createdAt: at, harness: "claude", bindings: [{ provider: "claude", nativeId }] }
  const device = async (name: string) => {
    const root = join(scratch, name)
    const folder = join(root, ".claude", "projects")
    await mkdir(folder, { recursive: true })
    const store = new ThreadStore(threadStorePath(root), { now: () => at })
    const ledger = new UsageLedger(join(root, "usage.sqlite"))
    const harness = { provider: "claude", label: "Claude Code", history: claudeUsageHistory }
    const read = (digestSince = 0, now = NOW) => usageSummary([harness], root, root, undefined, { ledger, digestSince, now, env: {} })
    const file = join(folder, nativeId + ".jsonl")
    return { store, read, file, ledger, close: () => { store.close(); ledger.close() } }
  }
  const a = await device("a")
  let b = await device("b")
  try {
    const { thread } = a.store.registerJournal(facts, a.store.person())
    const move = (from: ThreadStore, to: ThreadStore) => {
      at += 1_000
      const move = MoveIdSchema.parse(crypto.randomUUID())
      from.beginMove({ move, thread, actor: from.person(), target: to.self })
      const handoff = from.release({ move, actor: from.person(), operationId: crypto.randomUUID() })
      const receipt = to.claim({ operationId: crypto.randomUUID(), actor: to.person(), handoff })
      from.confirm({ receipt, actor: from.person(), operationId: crypto.randomUUID() })
      assert.equal(to.registerJournal(facts, to.person()).thread, thread)
    }
    const call = (input: number) => {
      at += 1_000
      return JSON.stringify({ type: "assistant", sessionId: nativeId, timestamp: new Date(at).toISOString(), message: { id: crypto.randomUUID(), model: "claude-opus-5-5", usage: { input_tokens: input, output_tokens: 0 } } }) + "\n"
    }
    const first = call(100)
    await writeFile(a.file, first)
    move(a.store, b.store)
    await writeFile(b.file, first)
    assert.equal(usageWindow(await b.read(), "day").sessions, 0, "opening the transferred prefix spent nothing here")
    const second = call(200)
    await appendFile(b.file, second + first + second)
    const writes = mock.method(b.ledger, "advance")
    const before = await b.read()
    await b.read()
    assert.equal(writes.mock.callCount(), 1, "only the appended tail advances the ledger")
    assert.equal(usageWindow(before, "day").total.messages, 1, "a late copy and a repeated call add nothing")
    move(b.store, a.store)
    const third = call(300)
    await appendFile(a.file, second + third)
    await rm(b.file)
    b.close()
    b = await device("b")
    assert.deepEqual((await b.read()).hours, before.hours, "offline restart after the harness pruned its file")
    const across: AccountUsageAnswer = { places: [
      { id: "a", kind: "device", digest: digestOf(await a.read(), [], "A", NOW) },
      { id: "b", kind: "device", digest: digestOf(before, [], "B", NOW) },
    ] }
    assert.deepEqual(placeTotals(across, NOW - HOUR, NOW + 1).map(({ id, tokens, calls }) => [id, tokens, calls]), [["a", 400, 2], ["b", 200, 1]])
    assert.equal(placePeriods(across, "day", NOW).periods.at(-1)?.total.tokens, 600)

    // A new Mako account enrolls this same device within that hour. Only new work follows it.
    const enrolled = at + 1
    const fourth = call(400)
    await appendFile(a.file, fourth)
    const switched = await a.read(enrolled)
    assert.equal(usageWindow(switched, "day").total.messages, 3, "the local view still counts all local calls")
    assert.equal(switched.hours?.[0]?.[2], 400)
    // A machine can discover the files before it claims the arriving Thread. Its next read must correct
    // the ledger even without another file write. The binding here has a path, unlike the device claims.
    const machine = await device("machine")
    try {
      const move = MoveIdSchema.parse(crypto.randomUUID())
      a.store.beginMove({ move, thread, actor: a.store.person(), target: { kind: "cloud", runtime: RuntimeIdSchema.parse(crypto.randomUUID()) } })
      const handoff = a.store.release({ move, actor: a.store.person(), operationId: crypto.randomUUID() })
      await writeFile(machine.file, first + second + third + fourth)
      assert.equal(usageWindow(await machine.read(), "day").total.messages, 4)
      machine.store.takeArrival({ operationId: crypto.randomUUID(), actor: machine.store.person(), handoff })
      machine.store.registerJournal({ ...facts, bindings: [{ provider: "claude", nativeId, path: machine.file }] }, machine.store.person())
      assert.deepEqual((await machine.read()).hours, [])
      await appendFile(machine.file, call(500))
      assert.equal((await machine.read()).hours?.[0]?.[2], 500)
    } finally {
      machine.close()
    }
    assert.deepEqual((await b.read(0, NOW + 94 * 24 * HOUR)).hours, [], "expired calls leave the ledger")
  } finally {
    a.close()
    b.close()
  }

  // Sending: once a spend settles, at most every ten minutes, and nothing to a cloud without the route for an hour.
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW })
  try {
    const sent: UsageDigest[] = []
    let served = true
    const upload = new UsageDigestUpload({
      read: async () => summary, limits: () => limits,
      destination: () => ({ name: "Studio Mac", since: 0, send: async (digest) => { sent.push(digest); return served ? "sent" : "unserved" } }),
    })
    for (let turn = 0; turn < 5; turn += 1) upload.spent()
    mock.timers.tick(DIGEST_SETTLE_MS - 1)
    assert.equal(sent.length, 0, "a run of turns waits to settle")
    mock.timers.tick(1)
    await upload.sendNow()
    assert.equal(sent.length, 1, "and sends once")
    upload.spent()
    mock.timers.tick(DIGEST_SETTLE_MS)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(sent.length, 1, "not again inside ten minutes")
    mock.timers.tick(DIGEST_EVERY_MS)
    await upload.sendNow()
    assert.equal(sent.length, 2)
    served = false
    upload.spent()
    mock.timers.tick(DIGEST_EVERY_MS)
    await upload.sendNow()
    const asked = sent.length
    upload.spent()
    mock.timers.tick(DIGEST_EVERY_MS)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(sent.length, asked, "a cloud without the route isn't asked again within the hour")
    upload.close()
  } finally {
    mock.timers.reset()
  }

  // A withdrawn publication drops out while the token is being obtained. Spend still goes through.
  const scoped = [{ harness: "example", readAt: NOW, windows: limits[0]!.windows,
    binding: { owner: "device", generation: randomUUID(), publication: randomUUID(), index: 0 } }]
  const delivered: UsageDigest[] = []
  const withdrawing = new UsageDigestUpload({
    now: () => NOW, limits: () => [], scopedLimits: () => scoped, read: async () => summary,
    destination: () => ({
      name: "Device", since: NOW,
      send: async (digest, dispatch) => {
        if (delivered.length) scoped.length = 0
        dispatch?.()
        delivered.push(digest)
        return "sent"
      },
    }),
  })
  await withdrawing.sendNow()
  await withdrawing.sendNow()
  withdrawing.close()
  assert.equal(delivered[0]?.scopedLimits?.length, 1)
  assert.deepEqual(delivered[0]?.limits, [])
  assert.equal(delivered[1]?.scopedLimits, undefined)
  assert.deepEqual(delivered[1]?.hours, mac.hours)

  // A failed send needs one fresh snapshot on reconnect, even with no further turns. Changing enrollment
  // during a ledger read discards it, including limits that would identify the previous account.
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW })
  try {
    let since = 0
    let reads = 0
    let puts = 0
    const sent: UsageDigest[] = []
    const upload = new UsageDigestUpload({
      read: async (from) => {
        reads++
        assert.equal(from, since)
        return summary
      },
      limits: () => [...limits, { ...limits[0]!, account: "next@example.com", readAt: NOW }],
      destination: () => ({
        name: "Laptop", since,
        send: async (digest) => {
          if (++puts === 1) throw new Error("offline")
          sent.push(digest)
          return "sent"
        },
      }),
    })
    await upload.sendNow()
    upload.linked()
    upload.linked()
    mock.timers.tick(LOOKED_SETTLE_MS)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual([reads, puts, sent.length], [2, 2, 1])
    upload.linked()
    mock.timers.tick(DIGEST_EVERY_MS)
    assert.equal(reads, 2, "an idle reconnect does no work")
    const pending = upload.sendNow()
    since = NOW
    upload.changed()
    await pending
    assert.equal(puts, 2, "a racing switch sends neither account the pending digest")
    await upload.sendNow()
    assert.deepEqual(sent.at(-1)?.limits.map((limit) => limit.account), ["next@example.com"])
    upload.close()
  } finally {
    mock.timers.reset()
  }

  // Another device shows the account's usage: its word reaches the host through the gateway, and what the host reads
  // then reaches the account within seconds, not at the next spend's ten minutes.
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW })
  try {
    const demand: boolean[] = []
    const viewers = new UsageViewers({ set: (on: boolean) => demand.push(on) })
    let looks = 0
    viewers.onRemoteLook(() => looks++)
    viewers.set("web:desk", true)
    assert.equal(viewers.remote(), false, "this Mac's own window reads its host, not the account")
    assert.equal(looks, 0)
    viewers.set("gateway:client:phone", true)
    assert.equal(viewers.remote(), true, "the phone's look, through the gateway")
    assert.equal(looks, 1, "heard as it's said")
    mock.timers.tick(150_000)
    assert.equal(viewers.remote(), false, "and let go once its word lapses")
    assert.equal(demand.at(-1), false)

    const sent: UsageDigest[] = []
    const upload = new UsageDigestUpload({
      read: async () => summary, limits: () => limits,
      destination: () => ({ name: "Studio Mac", since: 0, send: async (digest) => { sent.push(digest); return "sent" } }),
    })
    upload.spent()
    upload.soon()
    mock.timers.tick(LOOKED_SETTLE_MS - 1)
    assert.equal(sent.length, 0, "a round of readings settles first")
    mock.timers.tick(1)
    await upload.sendNow()
    assert.equal(sent.length, 1, "seconds after a look, not the spend's minute")
    upload.soon()
    mock.timers.tick(LOOKED_SETTLE_MS)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(sent.length, 1, "at most each half minute while it looks")
    mock.timers.tick(LOOKED_EVERY_MS)
    await upload.sendNow()
    assert.equal(sent.length, 2)
    upload.close()
  } finally {
    mock.timers.reset()
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}

console.log("Account usage: a place's hours by source, its digest, every place's rows as the desk and the phone show them, and a digest sent once a spend settles")
