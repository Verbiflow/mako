// TSX_TSCONFIG_PATH=tsconfig.scripts.json node --import tsx --test scripts/test-peer-reading-backlog.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import { followHostLog, type HostLogFields } from "@mako/host/base/host-log"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { HISTORY_VIEW_EXPIRED } from "@mako/host/contracts/live-history"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { advancePrefix } from "@mako/host/conversations/peer-history-prefix"
import { PeerReadingStore, readingId } from "@mako/host/conversations/peer-reading-store"
import { PeerReadingWindow, type PeerReadingOptions, type PeerReadingRow } from "@mako/host/conversations/peer-reading-window"

function row(): PeerReadingRow {
  return { account: "fixture", device: "owner", generation: 1, thread: randomUUID(), session: randomUUID(),
    conversation: randomUUID(), harness: "fixture", activity: 1_800_000_000_000, revision: "one", online: true }
}

function source(key: PeerReadingRow, length: number): LiveSnapshot {
  return {
    session: { id: key.conversation, harness: key.harness, cwd: "", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
    revision: 1, epoch: "initial", threadId: key.thread, sessionId: key.session, createdAt: key.activity,
    blocks: Array.from({ length }, (_, index) => ({ type: "text", text: "Line " + index })),
    requests: [], permissions: [], base: null,
  }
}

function setup(t: TestContext, read: PeerReadingOptions["read"], enrollment = () => "fixture") {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 })
  const folder = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "peer-backlog-"))
  const logs: HostLogFields[] = []
  const stop = followHostLog(({ scope, fields }) => {
    if (scope === "peer-reading" && fields) logs.push(fields)
  })
  // Busy heads every ten seconds, as these cases were written for (`BUSY_REFRESH_MS` is a minute).
  const window = new PeerReadingWindow({ folder, read, authorized: () => true, enrollment, busyRefreshMs: 10_000 })
  window.account("fixture")
  const db = new DatabaseSync(join(folder, "peer-reading.db"), { readOnly: true })
  t.after(() => {
    db.close()
    window.close()
    stop()
    rmSync(folder, { recursive: true, force: true })
  })
  async function tick(ms: number) {
    t.mock.timers.tick(ms)
    await turn()
  }
  return { window, db, logs, tick }
}

// Exceed the owner's measured view budget without allocating 128 MiB of
// distinct strings. The owner still runs its real eviction and mark logic.
function pressureSnapshot() {
  const pressure = source(row(), 0)
  const text = "x".repeat(8192)
  pressure.blocks = Array.from({ length: 8500 }, () => ({ type: "text", text }))
  return pressure
}

for (const shocks of [0, 1, 3]) test("backlog under owner memory pressure " + shocks, async t => {
  const parent = { ...row(), busy: true as const, displayRevision: 1 }
  const sources = new Map<string, LiveSnapshot>()
  const reader = new LiveHistoryReader(undefined, undefined, undefined, id => id === parent.conversation ? sources.get(id) : undefined)
  const first = new Map<string, number>()
  const last = new Map<string, number>()
  const totals = new Map<string, number>()
  let beforeRefresh = 0
  let bytes = 0, calls = 0, expired = 0, heads = 0, longest = 0, oldest = 0, firstLong = 0
  const { window, db, tick, logs } = setup(t, async (key, input) => {
    const snapshot = sources.get(key.conversation)!
    calls++
    if (input.kind === "snapshot") {
      heads++
      if (!first.has(key.conversation)) first.set(key.conversation, Date.now() - start)
    }
    if (input.kind === "earlier" && snapshot.blocks.length > 1000 && key.parent) firstLong ||= Date.now() - start
    try {
      const frame = await reader.read(key.conversation, input, async () => snapshot, undefined, undefined, undefined, undefined, "fixture")
      bytes += Buffer.byteLength(frame.data)
      return frame
    } catch (error) {
      if (error instanceof Error && error.message === HISTORY_VIEW_EXPIRED) expired++
      throw error
    }
  })
  const start = Date.now()
  sources.set(parent.conversation, source(parent, 26000))
  window.update(parent)
  const members = Array.from({ length: 96 }, (_, i) => {
    const fin = { ...row(), parent }
    sources.set(fin.conversation, source(fin, i < 12 ? 2400 : 161))
    window.update(fin)
    return fin
  })
  const pressure = pressureSnapshot()
  const at = [80, 240, 400].slice(0, shocks)
  const saved = db.prepare("SELECT id, total, complete FROM copies WHERE retired=0")
  const id = readingId(parent)
  const cpu = process.cpuUsage()
  const depth: number[] = [], complete: number[] = []
  for (let step = 0; step < 1200; step++) {
    if (step && step % 40 === 0) {
      const old = sources.get(parent.conversation)!
      const revision = old.revision + 1
      const snapshot = { ...old, revision, blocks: old.blocks.with(-1, { type: "text", text: String(revision) }) }
      advancePrefix(old, snapshot, old.blocks.length - 1)
      sources.set(parent.conversation, snapshot)
      window.update({ ...parent, revision: String(revision), displayRevision: revision })
    }
    if (at.includes(step)) {
      reader.capture(pressure)
      await turn()
      reader.released(pressure.session.id)
    }
    if (step === 960) {
      beforeRefresh = oldest
      // A new authorized listing may let stalled copies continue after two
      // consecutive losses. Never repeat an unconfirmed operation.
      for (const fin of members) window.update({ ...fin, revision: "updated" })
    }
    await tick(250)
    if (step % 4 === 3) {
      const rows = saved.all()
      const active = rows.filter(r => r.id !== id && !r.complete)
      const now = Date.now()
      for (const r of active) {
        const key = String(r.id)
        if (Number(r.total) !== totals.get(key)) last.set(key, now)
        totals.set(key, Number(r.total))
        longest = Math.max(longest, now - last.get(key)!)
      }
      if (step % 240 === 239) {
        depth.push(Number(rows.find(r => r.id === id)?.total))
        complete.push(rows.filter(r => r.complete && r.id !== id).length)
      }
      oldest = Math.max(0, ...active.map(r => now - last.get(String(r.id))!))
    }
  }
  window.diagnostics.flush()
  const windows = logs.filter(line => line.stage === "window")
  const metric = (key: string) => windows.reduce((sum, line) => sum + Number(line[key] ?? 0), 0)
  const maximum = (key: string) => Math.max(...windows.map(line => Number(line[key] ?? 0)))
  const used = process.cpuUsage(cpu)
  console.log("backlog " + JSON.stringify({ shocks, depth, complete, firstLong, oldest, longest, maxFirst: Math.max(...first.values()),
    beforeRefresh, maxWaitMs: maximum("maxEarlierWaitMs"), maxPendingMs: maximum("oldestEarlierMs"),
    calls, heads, bytes, expired, exhausted: metric("expiredAgain"), renewed: metric("renewed"), resets: metric("reset"),
    cpuMs: Math.round((used.user + used.system) / 1000) }))
  assert.equal(first.size, sources.size)
  assert.equal(metric("reset"), 0)
  assert.ok(depth.every((count, i) => count >= (depth[i - 1] ?? 0)))
  assert.equal(metric("expiredView"), expired)
  assert.ok(metric("renewed") <= 4 * expired)
  if (shocks === 1) {
    // Count competing service, not elapsed seconds. A store that keeps
    // more of the busy parent can still be filling it at two minutes.
    assert.ok(metric("renewalAdvanced") > 0)
    assert.ok(metric("renewed") < 3 * expired)
  }
  // A larger store can still have work at five minutes. Let the current
  // authorized queue drain without another relist or forced retry.
  const finished = () => Number(db.prepare("SELECT count(*) AS n FROM copies WHERE retired=0 AND complete=1 AND id<>?").get(id)?.n)
  for (let step = 0; step < 600 && finished() < members.length; step++) await tick(250)
  assert.equal(finished(), members.length)
})

for (const reason of ["pressure", "hidden edit", "release", "idle", "enrollment", "account"] as const)
  test("an expired earlier read needs fresh owner proof after " + reason, async t => {
    const reader = new LiveHistoryReader()
    const key = { ...row(), busy: true as const, displayRevision: 1 }
    let current = source(key, 401)
    const calls: string[] = []
    let enrollment = "initial"
    let asked = false, confirmed = false
    const { window, db, tick, logs } = setup(t, async (key, input) => {
      calls.push(input.kind)
      const frame = await reader.read(key.conversation, input, async () => current, undefined, undefined, undefined, undefined, "fixture")
      if (calls.length > 1 && input.kind === "snapshot") {
        asked = input.prefix !== true && input.prefix !== undefined
        confirmed = asked && frame.prefix?.prior === input.prefix
      }
      return frame
    }, () => enrollment)
    const id = readingId(key)
    const stored = () => db.prepare("SELECT total FROM copies WHERE id=? AND retired=0").get(id)?.total
    window.update(key)
    for (let i = 0; i < 3; i++) await tick(500)
    assert.equal(stored(), 240)
    const pressure = pressureSnapshot()
    reader.capture(pressure)
    await turn()
    reader.released(pressure.session.id)
    assert.equal(reader.viewsOf(key.conversation).length, 0)
    await tick(500)
    assert.equal(stored(), 240)
    const old = current
    const index = current.blocks.length - (reason === "hidden edit" ? 120 : 1)
    current = { ...old, revision: 2, blocks: old.blocks.with(index, { type: "text", text: "changed" }) }
    advancePrefix(old, current, index)
    if (reason === "enrollment") enrollment = "changed"
    if (reason === "release") reader.released(key.conversation)
    if (reason === "account") window.account("other")
    await tick(reason === "idle" ? 610_000 : 10_000)
    if (reason === "account") {
      assert.equal(calls.length, 4)
      assert.equal(stored(), undefined)
      return
    }
    assert.deepEqual(calls, ["snapshot", "earlier", "earlier", "earlier", "snapshot"])
    assert.equal(asked, reason !== "enrollment")
    assert.equal(confirmed, reason === "pressure")
    assert.equal(stored(), confirmed ? 240 : 80)
    await tick(500)
    assert.equal(stored(), confirmed ? 320 : 160)
    window.diagnostics.flush()
    const totals = logs.filter(line => line.stage === "window")
    assert.equal(totals.some(line => line.resetRenewal === 1), !confirmed)
    assert.ok(totals.some(line => line.expiredView === 1 && Number(line.maxExpiredWaitMs) > 0))
  })

test("renewed work rotates after four pages and cannot consume all ordinary turns", async t => {
  const reader = new LiveHistoryReader()
  const long = row(), other = row()
  const copy = source(long, 6000)
  const calls: string[] = []
  const { window, tick, logs } = setup(t, async (key, input) => {
    const renewed = key.thread === long.thread
    calls.push(renewed ? input.kind : "other-" + input.kind)
    return reader.read(key.conversation, input, async () => renewed ? copy : source(other, 321))
  })
  window.update(long)
  await tick(250)
  reader.released(long.conversation)
  await tick(250)
  await tick(10_000)
  window.update(other)
  for (let i = 0; i < 6; i++) await tick(250)
  assert.deepEqual(calls, ["snapshot", "earlier", "snapshot", "other-snapshot",
    "earlier", "earlier", "earlier", "earlier", "other-earlier"])
  window.diagnostics.flush()
  const stats = logs.at(-1)!
  assert.equal(stats.renewed, 4)
  assert.equal(stats.expiredView, 1)
  assert.equal(stats.renewalAdvanced, 1)
  assert.equal(stats.pendingEarlier, 2)
  assert.equal(stats.pendingRenewed, 0)
  assert.ok(Number(stats.oldestEarlierMs) >= 250)
})

test("expiry recovery is spent until a durable page advances the same span", async t => {
  const key = row()
  const reader = new LiveHistoryReader()
  const current = source(key, 640)
  const calls: string[] = []
  const { window, db, tick, logs } = setup(t, async (key, input) => {
    calls.push(input.kind)
    return reader.read(key.conversation, input, async () => current)
  })
  window.update(key)
  await tick(250)
  reader.released(key.conversation)
  await tick(250)
  await tick(10_000)
  await tick(250)
  reader.released(key.conversation)
  await tick(250)
  await tick(10_000)
  reader.released(key.conversation)
  await tick(250)
  await tick(60_000)
  assert.deepEqual(calls, ["snapshot", "earlier", "snapshot", "earlier", "earlier", "snapshot", "earlier"])
  assert.equal(db.prepare("SELECT total FROM copies").get()?.total, 160)
  window.diagnostics.flush()
  assert.ok(logs.some(line => line.stage === "window" && line.expiredAgain === 1))
})

for (const mode of ["resume", "no room", "revoked", "write race"] as const)
  test("a disk wait needs real pruning and fresh authorization: " + mode, async t => {
    const key = row(), victim = row()
    const reader = new LiveHistoryReader()
    const current = source(key, 241)
    let available = false, checks = 0
    t.mock.method(PeerReadingStore.prototype, "room", (earlier: boolean) => {
      if (!earlier) return true
      checks++
      return available || mode === "write race" && checks === 1
    })
    const calls: string[] = []
    const { window, logs, tick, db } = setup(t, async (row, input) => {
      const target = row.thread === key.thread
      if (target) calls.push(input.kind)
      return reader.read(row.conversation, input, async () => target ? current : source(victim, 1))
    })
    window.update(victim)
    await tick(500)
    window.update(key)
    await tick(500)
    await tick(500)
    const blocked = calls.length
    assert.equal(blocked, mode === "write race" ? 2 : 1)
    const at = checks
    for (let i = 0; i < 4; i++) await tick(5000)
    assert.equal(checks, at)
    assert.equal(calls.length, blocked)
    window.diagnostics.flush()
    assert.equal(logs.at(-1)?.waitingDisk, 1)
    if (mode === "revoked") window.remove(key)
    reader.released(key.conversation)
    available = mode !== "no room"
    window.remove(victim)
    for (let i = 0; i < 10; i++) await tick(500)
    window.diagnostics.flush()
    if (mode === "no room" || mode === "revoked") {
      assert.equal(calls.length, blocked)
      assert.equal(logs.at(-1)?.waitingDisk, Number(mode === "no room"))
      assert.ok(checks <= at + 1)
    } else {
      assert.deepEqual(calls.slice(blocked), ["snapshot", "earlier", "earlier", "earlier"])
      assert.equal(logs.at(-1)?.diskResumed, 1)
      assert.equal(db.prepare("SELECT total FROM copies WHERE retired=0").get()?.total, 241)
    }
  })

test("a fresh roster preserves a quiet Fin's place among waiting first pages", async t => {
  const reader = new LiveHistoryReader()
  const parent = row()
  const busy = Array.from({ length: 40 }, () => ({ ...row(), parent, busy: true as const }))
  const quiet = Array.from({ length: 8 }, () => ({ ...row(), parent, proof: { compact: "a".repeat(64), total: 108 } }))
  const calls: number[] = []
  let time = 0
  const { window, tick, logs } = setup(t, async (key, input) => {
    const index = quiet.findIndex(fin => fin.thread === key.thread)
    if (index !== -1) calls.push(time)
    return reader.read(key.conversation, input, async () => source({ ...parent, ...key }, 1))
  })
  for (let step = 0; step < 384; step++) {
    time = (step + 1) * 500
    if (step % 10 === 0) {
      for (const fin of busy) window.update({ ...fin, revision: String(step) })
      for (const fin of quiet) {
        if (step) window.suspend(fin)
        window.update({ ...fin, proof: { ...fin.proof, listing: String(step).padStart(64, "0") } })
      }
    }
    await tick(500)
  }
  window.diagnostics.flush()
  console.log("roster " + JSON.stringify({ firstPages: calls.length, lastStartMs: calls.at(-1) }))
  assert.equal(calls.length, quiet.length)
  assert.ok(calls.at(-1)! <= 90_000)
  assert.ok(logs.some(line => line.stage === "window" && Number(line.oldestHeadMs) > 10_000))
})

test("a prune can make room for a smaller waiting copy behind a batch of larger ones", async t => {
  const large = Array.from({ length: 9 }, row), small = row(), victim = row(), second = row()
  const reader = new LiveHistoryReader()
  const snapshots = new Map([...large, small, victim, second].map(key => {
    const snapshot = source(key, key === victim || key === second ? 1 : 81)
    if (large.includes(key)) snapshot.blocks = snapshot.blocks.with(-1, { type: "text", text: "v".repeat(16_000) })
    return [key.thread, snapshot] as const
  }))
  let available = 0, checks = 0
  t.mock.method(PeerReadingStore.prototype, "room", (earlier: boolean, held?: { bytes: number }) => {
    if (!earlier) return true
    checks++
    return available > (held?.bytes ?? 0)
  })
  const calls: string[] = []
  const { window, logs, tick } = setup(t, async (key, input) => {
    if (large.some(item => item.thread === key.thread)) calls.push("large " + input.kind)
    if (key.thread === small.thread) calls.push("small " + input.kind)
    return reader.read(key.conversation, input, async () => snapshots.get(key.thread)!)
  })
  for (const key of [victim, second, ...large, small]) {
    window.update(key)
    await tick(500)
    await tick(500)
  }
  assert.deepEqual(calls, [...large.map(() => "large snapshot"), "small snapshot"])
  calls.length = 0
  available = 8192
  window.remove(victim)
  for (let i = 0; i < 15; i++) await tick(1000)
  window.diagnostics.flush()
  assert.deepEqual(calls, ["small snapshot", "small earlier"])
  assert.equal(logs.at(-1)?.waitingDisk, large.length)
  const at = checks
  await tick(60_000)
  assert.equal(checks, at)
  available = Infinity
  window.remove(second)
  for (let i = 0; i < 25; i++) await tick(1000)
  assert.equal(calls.filter(call => call === "large snapshot").length, large.length)
  assert.equal(calls.filter(call => call === "large earlier").length, large.length)
})
