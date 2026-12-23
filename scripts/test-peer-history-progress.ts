// Run with npx tsx --tsconfig tsconfig.scripts.json scripts/test-peer-history-progress.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import type { ClientSession } from "@mako/protocol"
import { LISTED_FINS, ListedSessionSchema, type ListedSession } from "@mako/protocol/thread-listing"
import type { Entry } from "@mako/sessions/entries"
import { changedEntryStart, reduceLiveUpdates } from "@mako/sessions/live-content"
import { withHostClient } from "@mako/host/base/host-client"
import { followHostLog } from "@mako/host/base/host-log"
import { finsAsChildren } from "@mako/host/contracts/children"
import { CopyHistory } from "@mako/host/contracts/copy-history"
import { readHistoryParts, type LiveHistoryPage } from "@mako/host/contracts/live-history"
import { PAGE_CHARS } from "@mako/host/contracts/history-pages"
import { opensQuestion, PROMPT_HEAD, type PromptIndex, type PromptWords } from "@mako/host/contracts/prompt-index"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { fromHostOperation, hostFailure, hostSuccess } from "@mako/host/contracts/host-operations"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { runtimeFailure } from "@mako/host/contracts/runtime"
import { encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { DesktopPeerReading } from "@mako/host/conversations/desktop-peer-reading"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { LiveRecords } from "@mako/host/conversations/live-records"
import { residentOf, type Resident } from "@mako/host/conversations/live-runtime"
import { isPaged } from "@mako/host/conversations/paged-entries"
import { PeerFinIndex, SavedFinRoutes } from "@mako/host/conversations/peer-fin-index"
import { advancePrefix } from "@mako/host/conversations/peer-history-prefix"
import { readingId } from "@mako/host/conversations/peer-reading-store"

// Keep four ordinary older reads in contention after each wave of short Fin heads.
// Compare the same listings with and without live batches, then delay the listing
// long enough to save an earlier page before the first head refresh.
const deepFins = 4, workingFins = 13
const start = 1_800_000_000_000
const epoch = "one"
const account = "fixture"
const owner = randomUUID()
const viewer = randomUUID()
const unexpected = (): never => { throw new Error("Unexpected client call") }
const iso = () => new Date().toISOString()

function snapshot(length: number): LiveSnapshot {
  return {
    session: { id: randomUUID(), harness: "fixture", cwd: "", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
    revision: 1, epoch, threadId: randomUUID(), sessionId: randomUUID(), createdAt: start,
    blocks: Array.from({ length }, (_, i) => ({ type: "text", text: "Line " + i })),
    requests: [], permissions: [], base: null,
  }
}

function next(old: LiveSnapshot, offset = 1, entry?: Entry, resident?: Resident) {
  const revision = old.revision + 1
  const blocks = old.blocks.with(-offset, entry ?? { type: "text", text: "Update " + revision })
  const updated = { ...old, blocks, revision }
  if (resident) {
    resident.journal.commit(updated, old)
    resident.snapshot = resident.journalSnapshot = updated
  }
  advancePrefix(old, updated, changedEntryStart(old.blocks, blocks))
  return updated
}

function unevenHistory() {
  const parent = snapshot(23_910)
  parent.base = { ref: { harness: "fixture", path: "base", nativeId: "base" }, entries: [], start: 1076, total: 1076, hasEarlier: true }
  // Fill the character budget exactly at these page boundaries.
  for (const [tail, count] of [[240, 2], [642, 65], [707, 63]] as const) {
    const width = Math.floor(PAGE_CHARS / count)
    for (let i = 0; i < count; i++) {
      const entry = { type: "text" as const, text: "" }
      entry.text = "x".repeat(width - JSON.stringify(entry).length + (i ? 0 : PAGE_CHARS % count))
      parent.blocks[parent.blocks.length - tail - i - 1] = entry
    }
  }
  return parent
}

interface Load {
  quiet: number
  working: number
  rtt: number
  nativePage?: ConstructorParameters<typeof LiveHistoryReader>[0]
}

interface Restart {
  folder: string
  fins: LiveSnapshot[]
  listing: ListedSession
  routes: Parameters<PeerFinIndex["restore"]>[0]
  offline: boolean
}

function replay(t: TestContext, cleanup: DisposableStack, parent: LiveSnapshot, resident?: Resident, load?: Load, restart?: Restart) {
  if (!restart) t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start })
  const folder = restart?.folder ?? mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "peer-progress-"))
  if (!restart) t.after(() => rmSync(folder, { recursive: true, force: true }))
  const id = parent.session.id
  const quiet = load?.quiet ?? deepFins
  const fins = restart?.fins ?? Array.from({ length: quiet + (load?.working ?? workingFins) }, (_, i) =>
    snapshot(i < Math.min(quiet, deepFins) ? 4_000 : i < quiet && i % 3 === 0 ? 161 : 1))
  const rows = fins.map((fin, i) => ({
    thread: fin.threadId!, name: "Worker " + i, harness: fin.session.harness, startedAt: new Date(start).toISOString(),
    state: i < quiet ? { kind: "idle" as const } : { kind: "working" as const },
  }))
  if (!restart) parent.nativeAgents = { limited: false, agents: finsAsChildren(rows).map(agent => {
    const fin = fins.find(f => f.threadId === agent.child?.thread)!
    return { ...agent, child: { ...agent.child!, conversation: fin.session.id, session: fin.sessionId } }
  }) }
  const listing = (): ListedSession => ListedSessionSchema.parse({
    thread: parent.threadId!, session: parent.sessionId!, conversation: id, harness: parent.session.harness,
    activityAt: iso(), createdAt: new Date(start).toISOString(), listedAt: iso(), displayRevision: parent.revision,
    generation: 1, runsOn: { kind: "device", deviceId: owner }, state: "working", fins: rows.slice(-LISTED_FINS),
  })
  let row = restart?.listing ?? listing()
  const reader = new LiveHistoryReader(load?.nativePage, undefined, undefined, target => target === id ? resident?.snapshot ?? parent : undefined)
  let heads = 0, earlier = 0, foreground = 0, live = 0
  let queued = 0, missed = 0, saved = 0, reset = 0, expired = 0
  let asked = 0, covered = 0, replaced = 0
  let streamSeen = false, superseded = 0, noProof = 0, certified = false
  let residentProof: unknown
  let nativeRetained = 0, nativeClipped = 0
  let headCall: string | undefined, missedCall: string | undefined, resetCall: string | undefined
  let earlierCall: string | undefined
  const expirations: Record<string, number> = {}
  const expiredQueue: number[] = [], recheckWait: number[] = []
  let rechecking: { at: number; finReads: number } | undefined
  let duringRecheck = 0
  let storageOnly = false
  let proofMiss = "-", proofFrom = "-", resetCause = "-"
  cleanup.defer(followHostLog(({ scope, fields }) => {
    if (scope === "history" && fields?.stage === "owner.read" && fields.outcome === "expired") {
      const reason = String(fields.reason)
      expirations[reason] = (expirations[reason] ?? 0) + 1
    }
    if (scope === "history" && headCall && fields?.correlationId === headCall && fields.storageOnly === true) storageOnly = true
    if (scope === "history" && fields?.proofFrom) proofFrom = String(fields.proofFrom)
    if (scope === "history" && fields?.proofMiss && fields.stage === "owner.read" && fields.source === "resident") {
      proofMiss = String(fields.proofMiss)
      missedCall = String(fields.correlationId)
    }
    if (scope === "peer-reading" && fields?.resetCause) {
      resetCause = String(fields.resetCause)
      resetCall = String(fields.correlationId)
    }
    if (scope === "peer-reading" && fields?.outcome === "expired" && fields.page === "earlier") {
      expiredQueue.push(Number(fields.queueMs))
      if (earlierCall && fields.reason === "recheck" && fields.correlationId === earlierCall)
        rechecking = { at: Date.now(), finReads: traffic.finHeads + traffic.finEarlier }
    }
    if (scope === "peer-reading" && fields?.stage === "window" && load) {
      traffic.rechecks += Number(fields.recheck ?? 0)
      traffic.priority += Number(fields.priorityDispatch ?? 0)
      traffic.chargeMs += Number(fields.byteMs ?? 0)
      traffic.overdue += Number(fields.overdueHeads ?? 0)
    }
    if (scope !== "peer-reading" || fields?.stage !== "progress") return
    nativeRetained += Number(fields.nativeRetained ?? 0)
    nativeClipped += Number(fields.nativeClipped ?? 0)
    queued += Number(fields.queuedEarlier)
    missed += Number(fields.missed)
    saved += Number(fields.savedEarlier)
    superseded += Number(fields.supersededHead)
    noProof += Number(fields.noProof ?? 0)
    asked += Number(fields.priorAsked)
    covered += Number(fields.priorCovered)
    replaced += Number(fields.replaced)
    reset += Number(fields.reset)
    expired += Number(fields.expired)
    streamSeen ||= fields.streamSeen === true
  }))
  // The operation, page, owner capture and prefix evidence are real. Only the
  // connection, grants and round trip are fixtures. All calls share one device.
  const traffic = { calls: 0, rechecks: 0, bytes: 0, requestBytes: 0, openBytes: 0, finHeads: 0, finEarlier: 0, priority: 0, chargeMs: 0, overdue: 0 }
  const finWaits: number[] = []
  const pending = new Map<string, { at: number; version: number }>()
  const received = new Map<string, number>()
  let observed: { target: string; revision: number } | undefined
  const firstFin = new Map<string, number>()
  const coveredPulse = new Map<string, number>()
  const pulses: number[] = [], waits: number[] = []
  const listedAt = Date.now()
  const session: ClientSession = {
    subscribe: unexpected, watch: unexpected,
    async call(operation) {
      if (!operation.passive) foreground++
      assert.equal(operation.op, "host.live-read")
      const request = fromHostOperation(operation)
      assert.equal(request.kind, "call")
      const [target, input] = hostCallSchema("mako:live-read").parse(request.args)
      assert.notEqual(input.kind, "original", "a passive viewer never requests original bytes")
      const source = target === id ? parent : fins.find(f => f.session.id === target)
      assert.ok(source)
      if (target === id && input.kind === "snapshot") {
        heads++
        headCall = operation.correlationId
        if (rechecking) {
          recheckWait.push(Date.now() - rechecking.at)
          duringRecheck += traffic.finHeads + traffic.finEarlier - rechecking.finReads
          rechecking = undefined
        }
      }
      if (target === id && input.kind === "earlier") {
        earlier++
        earlierCall = operation.correlationId
      }
      // A refused or expired read is still a reply. Throwing here would
      // simulate the device disconnecting when a competing Fin loses a view.
      const reply = await withHostClient("gateway:desktop:" + viewer, () =>
        reader.read(target, input, async () => source, undefined, undefined, undefined, undefined, "fixture"), true, operation.correlationId)
        .then(chunk => {
          if (target === id && input.kind === "snapshot") {
            residentProof = "resident" in chunk ? chunk.resident : undefined
            certified = !!input.prefix && (input.prefix === chunk.prefix?.prior || input.prefix === chunk.shift?.[0])
          }
          return hostSuccess(operation.id, encodeRuntimeValue(chunk))
        }, error => hostFailure(operation.id, operation.correlationId, runtimeFailure(error)))
      if (load) {
        traffic.calls++
        traffic.requestBytes += Buffer.byteLength(JSON.stringify(operation))
        traffic.bytes += Buffer.byteLength(JSON.stringify(reply))
        if (target !== id && input.kind === "snapshot") traffic.finHeads++
        if (target !== id && input.kind === "earlier") traffic.finEarlier++
      }
      await new Promise<void>(resolve => setTimeout(resolve, load?.rtt ?? 400))
      if (load && target !== id && input.kind === "snapshot") received.set(target, source.revision)
      return reply
    },
  }
  let offlineAttempts = 0
  // Busy heads every ten seconds, as these cases were written for (`BUSY_REFRESH_MS` is a minute).
  const desktop = new DesktopPeerReading({
    folder, busyRefreshMs: 10_000, connected: async () => {
      if (restart?.offline) {
        offlineAttempts++
        return unexpected()
      }
      return { deviceId: viewer, session }
    },
    account: () => ({
      currentDevice: () => ({ account, device: viewer, origin: "https://example.com", revision: 1 }),
      sessionEnrollment: () => "fixture", session: unexpected, token: unexpected, gateway: unexpected, id: unexpected,
      deviceId: unexpected, createThread: unexpected, askBases: unexpected, sendCheckpoint: unexpected,
      handOverMove: unexpected, refuseMove: unexpected, moveAnswer: unexpected, threadRecords: unexpected,
      deviceRecords: unexpected, deviceOriginals: unexpected, readCheckpoint: unexpected, beginReturn: unexpected,
      releaseReturn: unexpected, cancelReturn: unexpected, giveBackReturn: unexpected, finishReturn: unexpected,
      archiveReturn: unexpected, returnState: unexpected, wake: unexpected, stop: unexpected,
    }),
    authorized: key => key.device === owner && (key.conversation === id || key.parent?.conversation === id),
    roster: (_, locations) => index.record(account, row, locations, true),
    released() {}, accessChanged() {},
  })
  cleanup.defer(() => desktop.close())
  const index = new PeerFinIndex(() => {}, () => {}, desktop)
  desktop.account(account, viewer)
  desktop.devices({ current: viewer, devices: [viewer, owner].map(device => ({ id: device, kind: "desktop" })) })
  if (restart) index.restore(restart.routes)
  function relist(pending = listing()) {
    row = pending
    desktop.listed([row], undefined, () => !!restart?.offline)
    index.reconcile(account, () => row, () => !restart?.offline)
  }
  relist(row)
  desktop.restored([row], true, index.suspended())
  const disk = new DatabaseSync(join(folder, "peer-reading.db"), { readOnly: true })
  cleanup.defer(() => disk.close())
  const key = readingId(desktop.current(id)!)
  const copy = disk.prepare("SELECT pages,total,blocks,version,bounded,base,complete,bytes FROM copies WHERE id=? AND retired=0")
  const bodies = disk.prepare("SELECT sum(json_array_length(body)) AS entries FROM pages WHERE id=?")
  const children = disk.prepare("SELECT count(*) AS n,sum(pages) AS pages FROM copies WHERE id<>? AND retired=0")
  function savedVersion(target: string) {
    const current = desktop.current(target)
    return Number(current && copy.get(readingId(current))?.version)
  }
  // A saved Fin can go the entire replay without another snapshot. Count its
  // first page at reopen, before the clock advances or the first reply arrives.
  if (restart && !restart.offline) {
    for (const fin of fins) if (savedVersion(fin.session.id)) firstFin.set(fin.session.id, 0)
  }
  const missingAtStart = fins.filter(fin => !firstFin.has(fin.session.id))
  // Every working Fin starts at version one and advances once per pulse.
  // A foreground save can cover several pulses without a passive response.
  function measureFin(target: string) {
    const version = savedVersion(target)
    if (!version) return 0
    if (!firstFin.has(target)) firstFin.set(target, Date.now() - listedAt)
    const previous = coveredPulse.get(target) ?? 0
    for (let i = previous; i < version - 1; i++) waits.push(Date.now() - pulses[i]!)
    coveredPulse.set(target, version - 1)
    return version
  }
  return {
    reader, listing, relist, key, copy, bodies, children, disk, desktop, traffic, finWaits, pending, fins, expirations,
    restart(offline = false): Restart {
      const routes = index.stored()
      return { folder, fins, listing: row, routes: routes && SavedFinRoutes.parse(routes), offline }
    },
    diskWaits() {
      const unfinished: number[] = []
      for (const [i, fin] of fins.entries()) {
        const version = measureFin(fin.session.id)
        if (i >= quiet) for (const pulse of pulses.slice(Math.max(0, version - 1))) unfinished.push(Date.now() - pulse)
      }
      const elapsed = Date.now() - listedAt
      const age = (fin: LiveSnapshot) => firstFin.get(fin.session.id) ?? elapsed
      const missing = missingAtStart.map(age)
      return { firstFinP95: p95(fins.map(age)), firstFinPending: fins.length - firstFin.size,
        restoredFins: fins.length - missing.length, missingFinP95: p95(missing), missingFinMax: Math.max(0, ...missing),
        expiredSamples: expiredQueue.length, expiredQueueP95: p95(expiredQueue), duringRecheck,
        recheckSamples: recheckWait.length, recheckP95: p95(recheckWait), recheckPendingMs: rechecking ? Date.now() - rechecking.at : 0,
        finInclusiveP95: p95([...waits, ...unfinished]), pulsesPending: unfinished.length, oldestFin: Math.max(0, ...unfinished) }
    },
    checkReplies() {
      // Foreground observations are saved on a later scheduler turn.
      if (observed && measureFin(observed.target) >= observed.revision) observed = undefined
      for (const [target, version] of received) {
        const change = pending.get(target)
        if (measureFin(target) < version) continue
        if (change && version >= change.version) {
          finWaits.push(Date.now() - change.at)
          pending.delete(target)
        }
      }
      received.clear()
    },
    // A foreground open runs outside the passive queue. Exercise the actual
    // observer and owner on another busy conversation while the parent fills.
    async openFin() {
      const fin = fins.at(-1)!
      const input = { kind: "snapshot" as const }
      const target = fin.session.id
      const started = Date.now()
      const observation = desktop.foreground(target, "mako:live-read", [target, input])
      assert.ok(observation)
      try {
        const chunk = await withHostClient("gateway:desktop:" + viewer, () =>
          reader.read(target, input, async () => fin, undefined, undefined, undefined, undefined, "fixture"), true, randomUUID())
        assert.equal(chunk.next, null)
        await new Promise<void>(resolve => setTimeout(resolve, load!.rtt))
        const encoded = encodeRuntimeValue(chunk)
        traffic.openBytes += Buffer.byteLength(JSON.stringify(encoded))
        observation.observe(encoded)
        observed = { target, revision: fin.revision }
        return Date.now() - started
      } finally { observation.resume?.() }
    },
    async until(ready: () => boolean) {
      for (let step = 0; step < 1000; step++) {
        t.mock.timers.tick(100)
        await turn()
        if (ready()) return
      }
      assert.fail("No progress within 100 simulated seconds")
    },
    get offlineAttempts() { return offlineAttempts },
    get parent() { return parent },
    get heads() { return heads },
    get residentProof() { return residentProof },
    get certified() { return certified },
    get resetCause() { return resetCause },
    get earlier() { return earlier },
    commit(offset = 1, streaming = false, entry?: Entry) {
      parent = next(parent, offset, entry, resident)
      if (streaming) {
        live++
        desktop.live(id, epoch, parent.revision)
      }
    },
    append() {
      const old = parent
      parent = { ...old, revision: old.revision + 1, blocks: [...old.blocks, { type: "text", text: "More" }] }
      advancePrefix(old, parent, old.blocks.length)
    },
    replaceBase(base: LiveSnapshot["base"]) {
      const old = parent
      parent = { ...old, base, revision: old.revision + 1 }
      advancePrefix(old, parent, old.blocks.length)
    },
    pulse() {
      pulses.push(Date.now())
      for (let i = quiet; i < fins.length; i++) {
        const fin = fins[i] = next(fins[i]!)
        if (load && !pending.has(fin.session.id)) pending.set(fin.session.id, { at: Date.now(), version: fin.revision })
        desktop.live(fin.session.id, epoch, fin.revision)
      }
    },
    finish() {
      cleanup.dispose() // Close the desktop and flush the last progress window.
      const joined = !!headCall && headCall === missedCall && headCall === resetCall
      return { joined, storageOnly, live, foreground, queued, missed, earlier, saved, asked, covered, replaced, nativeRetained, nativeClipped,
        reset, expired, streamSeen, superseded, noProof, certified, proofFrom, proofMiss, resetCause }
    },
  }
}

for (const label of ["passive", "stream", "late"] as const) test(`unopened history under Fin pressure (${label})`, async t => {
  const streaming = label !== "passive"
  const arrival = label === "late" ? 9500 : 5000
  const began = performance.now()
  using cleanup = new DisposableStack()
  const run = replay(t, cleanup, snapshot(6_400))
  const { key, copy, bodies, children } = run
  let pending = run.listing()
  let finPages = 0, advances = 0
  let previousLeft = run.parent.blocks.length
  for (let ms = 0; ms < 240_000; ms += 100) {
    // Like CloudConversations, apply each batch version even for an unopened
    // conversation. A listing arrives independently after sampling.
    if (ms && ms % 4000 === 0) run.commit(1, streaming)
    if (ms % 10_000 === 4000) pending = run.listing()
    if (ms % 10_000 === arrival) run.relist(pending)
    if (ms && ms % 10_000 === 0) run.pulse()
    t.mock.timers.tick(100)
    await turn() // Let the reader and gateway settle without advancing virtual time.
    if ((ms + 100) % 60_000 === 0) {
      const { parent, heads } = run
      const result = copy.get(key)
      assert.ok(result)
      const child = children.get(key)!
      console.log(`${label} ${(ms + 100) / 1000}s version=${result.version}/${parent.revision} pages=${result.pages}`,
        `entries=${result.total} left=${result.blocks} heads=${heads} earlier=${run.earlier} fins=${child.n} finPages=${child.pages}`)
      assert.equal(result.complete, Number(result.blocks === 0))
      assert.equal(result.bounded, 0)
      assert.equal(result.total, Number(result.pages) * 80)
      assert.equal(result.total, bodies.get(key)?.entries)
      assert.equal(Number(result.blocks) + Number(result.total), parent.blocks.length)
      assert.ok(parent.revision - Number(result.version) <= 5, "new head is falling behind")
      assert.equal(child.n, deepFins + workingFins)
      assert.ok(Number(child.pages) > finPages, "competing Fin history stopped")
      finPages = Number(child.pages)
      const left = Number(result.blocks)
      assert.ok(left <= previousLeft, "outstanding history grew after a refresh")
      if (previousLeft < parent.blocks.length && left < previousLeft) advances++
      previousLeft = left
    }
  }
  const { live, foreground, queued, missed, earlier, saved, asked, covered, replaced, reset, expired, streamSeen } = run.finish()
  console.log(`${label} live=${live} foreground=${foreground} queued=${queued} missed=${missed} earlier=${earlier} saved=${saved}`,
    `priorCovered=${covered}/${asked} replaced=${replaced} resets=${reset} expired=${expired} elapsedMs=${Math.round(performance.now() - began)}`)
  assert.equal(foreground, 0)
  assert.equal(streamSeen, streaming)
  assert.ok(covered > 0, "owner never proved an unchanged prefix across revisions")
  assert.equal(reset, 0, "a refreshed head lost previously saved pages")
  assert.ok(earlier > 0 && saved > 0, "older history stalled before a page could be saved")
  assert.ok(advances >= 2, "older history did not make sustained progress")
})

// A passive viewer can go several revisions between successful heads. Isolate
// losing a capture from a real edit beneath the head, even with identical counts.
const gaps = [
  { label: "quiet", captures: 0 },
  { label: "superseded", captures: 0, supersede: true },
  { label: "three newer views", captures: 3 },
  { label: "four newer views", captures: 4 },
  { label: "hidden edit", captures: 0, edit: true },
  { label: "hidden edit after rotation", captures: 4, edit: true },
]
for (const { label, captures, supersede, edit } of gaps) test(`passive depth after a gap (${label})`, async t => {
  using cleanup = new DisposableStack()
  const run = replay(t, cleanup, unevenHistory())
  const saved = () => run.copy.get(run.key)
  const { until } = run
  await until(() => saved()?.pages === 13)
  run.commit()
  run.relist()
  await until(() => saved()?.version === run.parent.revision)
  const before = saved()!
  assert.deepEqual([before.total, before.pages, before.blocks, before.base], [930, 13, 22980, 1076])

  // Move the owner's clock without dispatching viewer timers between listings.
  const at = Date.now()
  for (let revision = 1; revision <= 12; revision++) {
    t.mock.timers.setTime(at + revision * 2800)
    run.commit(edit && revision === 5 ? 120 : 1)
    // Another copy's captures: a window's leave a copy's views alone (`COPY_VIEWS`).
    if (revision <= captures) run.reader.capture(run.parent, undefined, undefined, true)
    if (supersede && revision === 4) {
      const count = run.heads
      run.relist()
      await until(() => run.heads > count)
      run.commit()
      run.relist()
      revision++
      await turn()
      t.mock.timers.tick(500)
    }
    await turn()
  }
  const retained = run.reader.viewsOf(run.parent.session.id).some(view => view.revision === before.version)
  run.relist()
  await until(() => saved()?.version === run.parent.revision)
  const after = saved()!
  const elapsed = Date.now() - at
  assert.equal(after.total, run.bodies.get(run.key)?.entries)
  // A discarded page can come back only from the new capture.
  if (after.total === 80) {
    await until(() => saved()?.total === 160)
    if (edit) {
      const fresh = run.disk.prepare("SELECT json_extract(body, '$[40]') AS entry FROM pages WHERE id=? ORDER BY tail DESC LIMIT 1")
      assert.equal(fresh.get(run.key)?.entry, JSON.stringify(run.parent.blocks.at(-120)), "the new page must include the hidden edit")
    }
  }
  const { asked, covered, noProof, superseded, reset, expired, streamSeen, foreground, certified, proofFrom, proofMiss, resetCause } = run.finish()
  console.log(`${label} gapMs=${elapsed} captures=${captures} retained=${retained} certified=${certified} entries=${before.total}→${after.total}`,
    `left=${before.blocks}→${after.blocks} priorCovered=${covered}/${asked} noProof=${noProof} superseded=${superseded}`,
    `resets=${reset} expired=${expired} proofFrom=${proofFrom} proofMiss=${proofMiss} resetCause=${resetCause}`)
  assert.equal(streamSeen, false)
  assert.equal(foreground, 0)
  assert.equal(expired, 0)
  assert.equal(superseded, Number(!!supersede))
  assert.equal(Number(after.version) - Number(before.version), 12)
  // A passing depth check must actually exercise eviction at the fourth capture.
  assert.equal(retained, captures < 4)
  if (edit) {
    assert.equal(certified, false)
    assert.equal(proofMiss, "changed")
    assert.equal(resetCause, "resetUnconfirmed")
    assert.equal(reset, 1)
    assert.deepEqual([after.pages, after.total, after.blocks], [1, 80, 23830], "discard stale history after a hidden edit")
  } else {
    assert.ok(certified, "owner must prove the unchanged prefix again before carrying depth")
    if (!retained) assert.equal(proofFrom, "replaced")
    assert.equal(reset, 0)
    assert.deepEqual([after.pages, after.total, after.blocks, after.base], [13, 930, 22980, 1076])
  }
})

// Keep the third page behind a warm turn. A real residency sweep replaces
// both the long reply and tool payload with accessors into the journal.
const sweeps = [
  "warm", "blocks", "base", "both", "rotate first", "rotate last", "memory", "memory edit",
  "before", "during", "overlap", "after", "payload", "original", "append", "release",
] as const
for (const mode of sweeps) test(`passive history during a journal sweep (${mode})`, async t => {
  const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "sweep-"))
  await using storage = new AsyncDisposableStack()
  storage.defer(() => rmSync(root, { recursive: true, force: true }))
  using cleanup = new DisposableStack()
  const parent = snapshot(320)
  const id = parent.session.id
  const blocks = mode !== "base"
  const overlap = mode === "during" || mode === "overlap"
  const base = mode === "base" || mode === "both" || overlap
  const tool = { type: "tool", id: "call", status: "completed", name: "fixture", output: "fixture output ".repeat(500) } satisfies Entry
  const original = { type: "unread", kind: "sample", reason: "undrawn", raw: "fixture raw ".repeat(100),
    record: { file: "sample", ranges: [[0, 5]] } } satisfies Entry
  parent.blocks[118] = original
  parent.blocks[119] = tool
  parent.blocks[120] = { type: "text", text: "large reply ".repeat(5000) }
  if (blocks) for (let i = 160; i < 320; i++) parent.blocks[i] = { type: "text", text: `${i} ` + "x".repeat(1700) }
  if (base) parent.base = {
    ref: { harness: "fixture", nativeId: "saved", path: "saved" }, start: 0, total: 2, hasEarlier: false,
    entries: [{ type: "text", text: "historical ".repeat(100) }, { type: "text", text: "warm ".repeat(54000) }],
  }
  const journal = new LiveJournal(root, id)
  // Appends must reconstruct even the original ranges behind the text.
  // They still do not qualify for a plain-row proof.
  let previous: LiveSnapshot | undefined
  if (mode === "append") {
    parent.session = { ...parent.session, status: "running" }
    parent.blocks[150] = { type: "user", text: "Following turn" }
    const first = reduceLiveUpdates(parent.blocks.slice(0, 120), [
      { kind: "text", id: "reply", text: "first", stream: { file: "sample", ranges: [[0, 5]] } },
    ])
    const started = { ...parent, blocks: first }
    journal.commit(started)
    const ranges = Array.from({ length: 30 }, (_, i): [number, number] => [10 + i * 10, 15 + i * 10])
    const grown = reduceLiveUpdates(first, [{ kind: "text", id: "reply", text: "more ".repeat(3000), stream: { file: "sample", ranges } }])
    previous = { ...started, revision: 2, blocks: grown }
    journal.commit(previous, started)
    parent.blocks[120] = grown[120]!
    parent.revision = 3
  }
  const resident = residentOf(parent, journal)
  const run = replay(t, cleanup, parent, resident)
  let swept = false
  const records = new LiveRecords({
    root, appPath: root, driver: unexpected, emit: unexpected, history: unexpected,
    conversationMemory: { bytes: 128 * 1024 * 1024, recent: 2, sweepMs: 1 },
  }, {
    busy: () => false, loaded: unexpected, storageFailed: unexpected, compact() {}, flush() {},
    paged(...args) {
      run.reader.paged(...args)
      swept = true
    },
  })
  storage.defer(async () => {
    await records.stop()
    await records.closeWrites()
    journal.close()
    await records.stopCheckpoints()
  })
  journal.commit(parent, previous)
  records.add(resident)
  const saved = () => run.copy.get(run.key)!
  const pages = run.disk.prepare("SELECT body FROM pages WHERE id=? ORDER BY tail DESC")
  function verify(count = 3) {
    const rows = pages.all(run.key)
    assert.equal(rows.length, count)
    const display = run.parent.blocks.slice(-80 * count).map(entry => {
      if (entry.type === "text" && entry.stream) return { type: entry.type, id: entry.id, text: entry.text }
      if (entry.type === "tool") return { type: entry.type, id: entry.id, name: entry.name, status: entry.status, contentOmitted: true }
      if (entry.type === "unread") return { type: entry.type, reason: entry.reason, kind: entry.kind, rawOmitted: true }
      return entry
    })
    for (const [i, row] of rows.entries())
      assert.ok(row.body === JSON.stringify(display.slice(i * 80, (i + 1) * 80)), "saved display matches every entry")
  }
  await run.until(() => saved()?.pages === 3)
  verify()
  if (mode !== "append") run.commit()
  async function rotate() {
    // Another copy's captures push out this copy's first view; a window's would leave it (`COPY_VIEWS`).
    for (let i = 0; i < 4; i++) {
      run.commit()
      run.reader.capture(run.parent, undefined, undefined, true)
      await turn()
    }
    assert.ok(!run.reader.viewsOf(id).some(view => view.revision === 1))
  }
  const pressure = mode === "memory" || mode === "memory edit"
  if (pressure) {
    // Share a string to exceed the reader's estimated byte budget cheaply.
    run.reader.capture(run.parent)
    const other = snapshot(0)
    const text = "x".repeat(8192)
    other.blocks = Array.from({ length: 8500 }, () => ({ type: "text", text }))
    run.reader.capture(other)
    await turn()
    run.reader.released(other.session.id)
    assert.ok(!run.reader.viewsOf(id).some(view => view.revision === 1))
  }
  if (mode === "rotate first") await rotate()
  if (mode === "before") {
    run.commit(200, false, { type: "text", text: "new content ".repeat(5000) })
    run.reader.capture(run.parent)
  }
  let equivalent = true
  if (mode !== "warm") {
    const warm = JSON.stringify(run.parent)
    records.scheduleSweep()
    t.mock.timers.tick(1)
    // pageOut yields after each slice. Commit an edit or a tail update before the hook runs.
    if (overlap) {
      for (let step = 0; !isPaged(run.parent.blocks[120]!) && step < 100; step++) await turn()
      assert.ok(!swept && isPaged(run.parent.blocks[120]!))
      assert.ok(JSON.stringify(run.parent) === warm)
      run.commit(mode === "during" ? 200 : 1)
    }
    for (let step = 0; !swept && step < 100; step++) await turn()
    assert.ok(swept)
    assert.equal(isPaged(run.parent.blocks[120]!), blocks && mode !== "during")
    assert.equal(isPaged(run.parent.blocks[118]!), blocks)
    assert.equal(isPaged(run.parent.blocks[119]!), blocks)
    if (base) assert.ok(isPaged(run.parent.base!.entries[0]!))
    equivalent = JSON.stringify(run.parent) === warm
    if (!overlap) assert.ok(equivalent, "paging preserves all fields, including omitted tool content")
  }
  if (mode === "after" || mode === "memory edit") run.commit(200)
  if (mode === "payload") run.commit(201, false, { ...tool, output: tool.output + "changed" })
  if (mode === "original") run.commit(202, false, { ...original, record: { file: "sample", ranges: [[0, 6]] } })
  if (mode === "rotate last") await rotate()
  if (mode === "release") run.reader.released(id)
  // Reuse a foreground capture of the latest revision, including when a
  // known edit predates the sweep. Other cases advance once more.
  if (mode === "rotate first" || mode === "before")
    assert.ok(run.reader.viewsOf(id).some(view => view.revision === run.parent.revision))
  else run.commit()
  run.relist()
  await run.until(() => saved().version === run.parent.revision)
  const after = saved()
  assert.equal(after.total, run.bodies.get(run.key)?.entries)
  verify(Number(after.pages))
  if (after.pages === 1) {
    await run.until(() => saved().pages === 3)
    verify()
  }
  const { certified, reset, proofFrom, proofMiss, resetCause, joined, storageOnly, foreground, streamSeen } = run.finish()
  console.log(`sweep=${mode} entries=240→${after.total} left=80→${after.blocks} certified=${certified}`,
    `equivalent=${equivalent} storageOnly=${storageOnly} resets=${reset} proofFrom=${proofFrom} proofMiss=${proofMiss} resetCause=${resetCause} joined=${joined}`)
  assert.equal(foreground, 0)
  assert.equal(streamSeen, false)
  if (reset) {
    assert.equal(joined, true)
    assert.equal(resetCause, "resetUnconfirmed")
  }
  const edit = ["before", "after", "memory edit", "payload", "original"].includes(mode)
  const invalidate = edit || overlap || mode === "append" || mode === "release"
  assert.equal(certified, !invalidate)
  if (edit) assert.equal(proofMiss, "changed")
  if (overlap || mode === "append") assert.equal(proofMiss, "paged")
  if (mode === "memory") assert.equal(proofFrom, "memory")
  assert.equal(storageOnly, !invalidate && mode !== "warm")
  assert.deepEqual([reset, after.pages, after.total, after.blocks], invalidate ? [1, 1, 80, 240] : [0, 3, 240, 80])
})

// The clock advances in 100 ms steps. Measure age from the first unseen update
// until a newer copy lands. Keep unfinished work visible alongside percentiles.
function p95(samples: number[]) {
  return samples.sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1] ?? 0
}

for (const load of [
  { mode: "idle", quiet: 0, working: 0, rtt: 100 },
  { mode: "heavy", quiet: 0, working: 0, rtt: 100 },
  { mode: "mixed", quiet: 173, working: 13, rtt: 400 },
  { mode: "stream", quiet: 173, working: 13, rtt: 400 },
  { mode: "saturated", quiet: 162, working: 24, rtt: 400 },
  { mode: "slow", quiet: 170, working: 16, rtt: 1000 },
  { mode: "interrupt", quiet: 30, working: 4, rtt: 400 },
]) test("history capacity " + load.mode, async t => {
  using cleanup = new DisposableStack()
  const parent = snapshot(25_414)
  // Most entries are short. Periodic heavy pages expose the byte budget.
  for (let i = parent.blocks.length - 5200; i < parent.blocks.length; i++)
    if (load.mode === "heavy" || i % 320 < 80) parent.blocks[i] = { type: "text", text: "w".repeat(1500) }
  const run = replay(t, cleanup, parent, undefined, load)
  const { copy, key, traffic, desktop } = run
  const cpu = process.cpuUsage()
  const foreground: Promise<number>[] = []
  let peakHeap = 0
  const changes = [0, 0], ages: number[] = [], depth: number[] = []
  let version = 0, offline = false, atGap = 0, falls = 0, last = 0
  let first800 = 0, first2400 = 0, capped = 0, firstMinute = 0
  for (let ms = 0; ms < 240_000; ms += 100) {
    if (load.mode === "interrupt") {
      if (ms === 60_000) {
        desktop.gap()
        offline = true
        atGap = traffic.calls
      }
      if (ms === 80_000) {
        assert.equal(traffic.calls, atGap)
        desktop.reconnect()
        offline = false
        run.relist()
      }
      if (ms === 120_000) {
        run.commit(120)
        changes.push(ms)
        run.relist()
      }
    }
    if (ms && !offline && load.working) {
      if (ms % 4000 === 0) {
        if (load.mode === "mixed" && ms % 12_000 === 0) run.append()
        else run.commit(1, load.mode === "stream")
        changes.push(ms)
      }
      if (ms % 14_000 === 5000) run.relist()
      if (ms % 10_000 === 0) run.pulse()
    }
    if (load.working && !offline && ms % 20_000 === 7800) foreground.push(run.openFin())
    for (let step = 0; step < 10; step++) {
      t.mock.timers.tick(10)
      await turn()
      run.checkReplies()
    }
    if (ms % 1000 === 0) peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed)
    const row = copy.get(key)
    if (!row) continue
    const total = Number(row.total)
    if (total < last) falls++
    last = total
    const now = ms + 100
    if (Number(row.version) > version) {
      ages.push(now - changes[version + 1]!)
      version = Number(row.version)
    }
    if (total >= 800 && !first800) first800 = now
    if (total >= 2400 && !first2400) first2400 = now
    if (row.bounded && !capped) capped = now
    if (now === 60_000) firstMinute = run.earlier
    if (now % 60_000 === 0) depth.push(total)
  }
  const delays = run.diskWaits()
  const headPendingMs = version < run.parent.revision ? Date.now() - start - changes[version + 1]! : 0
  const used = process.cpuUsage(cpu)
  const row = copy.get(key)!
  const fins = run.children.get(key)!
  assert.equal(row.total, run.bodies.get(key)?.entries)
  assert.equal(Number(row.blocks) + Number(row.total), run.parent.blocks.length)
  assert.equal(row.complete, Number(row.blocks === 0))
  assert.ok(Number(fins.n) >= load.working)
  const openP95 = p95(await Promise.all(foreground))
  assert.ok(openP95 <= load.rtt + 100)
  const { missed, saved, reset, expired, superseded } = run.finish()
  console.log("capacity " + JSON.stringify({ ...load, depth, firstMinute, first800, first2400, capped, falls, reset, expired, superseded,
    missed, saved, heads: run.heads, earlier: run.earlier, pages: row.pages, left: row.blocks, retained: row.bytes,
    ...traffic, fins: fins.n, finPages: fins.pages, finPending: run.pending.size, finP95: p95(run.finWaits),
    ...delays, headPendingMs,
    expirations: run.expirations, openP95, headP95: p95(ages), behind: run.parent.revision - version,
    cpuMs: Math.round((used.user + used.system) / 1000), peakHeapMiB: Math.ceil(peakHeap / 1024 ** 2) }))
  assert.equal(row.bounded, 0, "a display copy hit a storage limit despite ample shared space")
  if (!load.working) {
    assert.equal(row.complete, 1, "an idle history must reach its first entry")
    assert.ok(Number(row.pages) > 64)
    if (load.mode === "heavy") assert.ok(Number(row.bytes) > 4 * 1024 * 1024)
  }
  if (load.mode === "interrupt") assert.equal(reset, 2, "the gap and the hidden edit must invalidate the old proof")
  else assert.equal(falls, 0)
  if (load.quiet) {
    assert.ok(first800 > 0 && first800 < 90_000 && first2400 > 0, "active history lost its share")
    assert.ok(Number(fins.n) > load.working && traffic.finEarlier > 0, "quiet Fins stalled")
    assert.ok(traffic.priority && traffic.chargeMs)
    assert.ok(run.finWaits.length && Math.max(p95(run.finWaits), delays.finInclusiveP95) <= (load.rtt > 400 ? 26_000 : 15_000))
    if (load.mode !== "interrupt") assert.ok(p95(ages) <= 16_000)
  }
})

// A zero cursor is complete. A new tail may keep the proved earlier span,
// but an edit outside the newest page must force a fresh generation.
for (const edit of [false, true]) test("complete history refresh " + (edit ? "hidden edit" : "tail only"), async t => {
  using cleanup = new DisposableStack()
  const run = replay(t, cleanup, snapshot(4800), undefined, { quiet: 6, working: 3, rtt: 100 })
  const saved = () => run.copy.get(run.key)
  await run.until(() => !!saved()?.complete)
  const before = saved()!
  assert.equal(before.total, 4800)
  const reads = run.earlier
  const startPages = run.children.get(run.key)!.pages
  run.commit(edit ? 120 : 1, true)
  await run.until(() => saved()?.version === run.parent.revision)
  const after = saved()!
  assert.equal(after.total, run.bodies.get(run.key)?.entries)
  const finPages = run.children.get(run.key)!.pages
  if (edit) await run.until(() => Number(saved()?.total) >= 160)
  const rows = run.disk.prepare("SELECT body FROM pages WHERE id=? ORDER BY tail LIMIT 2").all(run.key)
  const { certified, reset, resetCause, covered, asked, foreground } = run.finish()
  console.log(`complete edit=${edit} entries=${before.total}→${after.total} left=${after.blocks}`,
    `priorCovered=${covered}/${asked} reset=${reset} cause=${resetCause} finPages=${startPages}→${finPages}`)
  assert.equal(foreground, 0)
  assert.equal(certified, !edit)
  assert.equal(after.complete, Number(!edit))
  assert.equal(after.total, edit ? 80 : before.total)
  assert.equal(reset, Number(edit))
  if (!edit) assert.equal(run.earlier, reads)
  assert.deepEqual(rows.map(row => row.body), [
    JSON.stringify(run.parent.blocks.slice(-80)), JSON.stringify(run.parent.blocks.slice(-160, -80)),
  ])
})

// Read through the offline desktop and the same cursor interface as the window.
// Compare each page in place so the test never builds a second full transcript.
async function verifyOffline(t: TestContext, desktop: DesktopPeerReading, source: LiveSnapshot) {
  const id = source.session.id
  const row = desktop.current(id)!
  assert.equal(row.online, false)
  const history = new CopyHistory()
  const capture = () => desktop.capture(row, {
    conversationId: id, harness: row.harness, createdAt: row.activity, waiting: [], waitingChanges: 0,
  }, "fixture")
  const call = { conversationId: id, where: "Computer", capture, retold() {} }
  const began = performance.now()
  const head = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, input => history.read(id, input, call))
  const headMs = Math.round((performance.now() - began) * 10) / 10
  assert.ok(head.copy && !head.copy.partial)
  const base = source.base?.entries ?? []
  const covered = source.baseCoveredBlocks ?? 0
  let before = base.length + source.blocks.length - covered
  let page = head.base, cursor = head.history!.before
  for (;;) {
    assert.ok(page && page.entries.length > 0)
    assert.equal(page.start + page.entries.length, before)
    for (const [i, actual] of page.entries.entries()) {
      const at: number = i + page.start
      const expected: Entry | undefined = at < base.length ? base[at] : source.blocks[at - base.length + covered]
      assert.deepEqual(actual, expected, `offline entry ${at} changed`)
    }
    before = page.start
    if (!cursor) break
    const older = await readHistoryParts<LiveHistoryPage>({ kind: "earlier", token: head.history!.token, before: cursor },
      input => history.read(id, input, call))
    page = older.base
    cursor = older.history.before
  }
  assert.equal(before, 0)
  // Every question of the copy, as the navigator of a window reading it while its device is off draws them.
  const read = (input: Parameters<typeof history.read>[1]) => history.read(id, input, call)
  // The index yields the loop between the copy's pages with a timer, which this test's clock moves.
  const index = await ticked(t, readHistoryParts<PromptIndex>({ kind: "prompts", token: head.history!.token }, read))
  const asked = [...base, ...source.blocks.slice(covered)].filter(opensQuestion)
  assert.equal(index.complete, true)
  assert.deepEqual(index.prompts.map(prompt => prompt.text), asked.map(entry => entry.text.slice(0, PROMPT_HEAD)))
  const last = index.prompts.at(-1)
  if (last) assert.equal((await readHistoryParts<PromptWords>({ kind: "prompt", token: head.history!.token, at: last.place }, read)).text, asked.at(-1)!.text)
  history.released(id)
  desktop.release(id)
  return { headMs, allMs: Math.round(performance.now() - began) }
}

/** `promise`, with the mocked clock moved on until it settles. */
async function ticked<T>(t: TestContext, promise: Promise<T>): Promise<T> {
  let settled = false
  void promise.then(() => { settled = true }, () => { settled = true })
  while (!settled) {
    t.mock.timers.tick(1)
    await turn()
  }
  return promise
}

const stress = process.env.MAKO_PEER_STRESS === "1"
test("full offline history across upgrade and restart", async t => {
  const began = performance.now(), cpu = process.cpuUsage()
  const load = stress ? { quiet: 173, working: 13, rtt: 400 } : { quiet: 2, working: 2, rtt: 100 }
  const source = snapshot(25_545)
  source.blocks = source.blocks.map((_, i) => ({ type: "text", text: `Answer ${i} ` + "x".repeat(220) }))
  source.base = { ref: { harness: "fixture", path: "base", nativeId: "base" }, start: 0, total: 1076, hasEarlier: false,
    entries: Array.from({ length: 1076 }, (_, i) => ({ type: "user", text: "Prior " + i })) }

  // Reach the legacy boundary through real page writes. Simulate the old
  // database version and stop flag at rest. Keep the listing identical.
  using first = new DisposableStack()
  const old = replay(t, first, source, undefined, load)
  for (let i = 0; i < 4000 && Number(old.copy.get(old.key)?.pages ?? 0) < 64; i++) {
    t.mock.timers.tick(100)
    await turn()
  }
  const prior = old.copy.get(old.key)!
  assert.equal(prior.pages, 64)
  assert.equal(prior.complete, 0)
  const original = old.restart()
  old.finish()
  const db = new DatabaseSync(join(original.folder, "peer-reading.db"))
  try {
    db.exec("PRAGMA user_version=0")
    assert.equal(db.prepare("UPDATE copies SET bounded=1 WHERE id=?").run(old.key).changes, 1)
  } finally { db.close() }
  using second = new DisposableStack()
  const run = replay(t, second, source, undefined, load, original)
  const { key, copy } = run
  const restoredFins = Number(run.children.get(key)!.n)
  if (stress) assert.ok(restoredFins > 0 && restoredFins < run.fins.length, "exercise both restored and missing Fins")
  const held = copy.get(key)!
  console.log(`upgrade pages=${held.pages} entries=${held.total} bytes=${held.bytes} left=${held.blocks} base=${held.base} bounded=${held.bounded}`)
  assert.equal(held.total, prior.total)
  assert.equal(held.bounded, 0, "the prior limit must not strand an unfinished copy")

  const finished = run.disk.prepare("SELECT count(*) n FROM copies WHERE complete=1 AND bounded=0 AND retired=0")
  const probes: Promise<number>[] = []
  let resumed = 0, recovered = 0, edited = 0, resetAt = 0, peakHeap = 0
  for (let ms = 0; ms < (stress ? 1_200_000 : 300_000); ms += 50) {
    t.mock.timers.tick(50)
    await turn()
    run.checkReplies()
    if (ms % 1000 === 0) peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed)
    const head = copy.get(key)!
    if (!edited) assert.ok(Number(head.total) >= Number(prior.total), "lost depth on restart or expiration")
    if (!resumed && Number(head.pages) > 64) {
      resumed = ms
      run.reader.released(source.session.id)
    }
    if (resumed && !recovered && run.heads > 1 && Number(head.pages) > 66) {
      recovered = ms
      run.commit(4000)
      run.relist()
      edited = run.parent.revision
    }
    if (edited && !resetAt && Number(head.version) >= edited) {
      assert.equal(head.total, 80, "an edit under the saved pages must discard the old generation")
      resetAt = ms
    }
    if (resetAt && ms - resetAt < 120_000) {
      if (ms % 10_000 === 0) run.pulse()
      if (ms % 20_000 === 2500) probes.push(run.openFin())
    }
    if (ms % 1000 === 0 && resetAt && Number(finished.get()?.n) === run.fins.length + 1 && !run.diskWaits().pulsesPending) break
  }
  const saved = copy.get(key)!
  const offline = run.restart(true)
  const openP95 = p95(await Promise.all(probes))
  const dbBytes = Number(run.disk.prepare("SELECT page_count * page_size n FROM pragma_page_count, pragma_page_size").get()?.n)
  const delays = run.diskWaits()
  const progress = run.finish()
  console.log("saved " + JSON.stringify({ stress, resumed, recovered, resetAt, pages: saved.pages, entries: saved.total,
    bytes: saved.bytes, left: saved.blocks, base: saved.base, openP95, finP95: p95(run.finWaits),
    dbBytes, ...delays, pending: run.pending.size, elapsed: Date.now() - start, expired: progress.expired, reasons: run.expirations, reset: progress.resetCause,
    initial: old.traffic, resumedTraffic: run.traffic }))
  assert.ok(resumed && recovered && resetAt)
  assert.ok(progress.expired > 0 && progress.reset > 0)
  assert.ok(dbBytes > Number(saved.bytes) && dbBytes <= 512 * 1024 * 1024)
  assert.equal(delays.pulsesPending, 0)
  assert.equal(delays.firstFinPending, 0)
  assert.equal(delays.restoredFins, restoredFins, "only existing Fin copies count at reopen")
  assert.ok(delays.missingFinMax >= delays.missingFinP95 && delays.missingFinP95 >= delays.firstFinP95)
  if (stress) assert.ok(delays.missingFinP95 > 0, "missing Fins have to cross the simulated link")
  assert.equal(saved.complete, 1)
  assert.equal(saved.bounded, 0)
  assert.equal(saved.blocks, 0)
  assert.equal(saved.base, 0)
  assert.equal(saved.total, source.blocks.length + source.base.total)
  assert.ok(Number(saved.bytes) > 4 * 1024 * 1024 && Number(saved.pages) > 64)
  assert.ok(openP95 > 0 && openP95 <= load.rtt + 100)

  using last = new DisposableStack()
  globalThis.gc?.()
  const heap = process.memoryUsage().heapUsed
  const coldStart = performance.now()
  const local = replay(t, last, run.parent, undefined, load, offline)
  const reopenMs = Math.round((performance.now() - coldStart) * 10) / 10
  t.mock.timers.tick(1000)
  await turn()
  const cold = await verifyOffline(t, local.desktop, run.parent)
  const warm = await verifyOffline(t, local.desktop, run.parent)
  for (const fin of run.fins) await verifyOffline(t, local.desktop, fin)
  assert.equal(local.offlineAttempts, 0)
  assert.equal(local.traffic.calls, 0)
  local.finish()
  globalThis.gc?.()
  const retainedHeap = globalThis.gc ? process.memoryUsage().heapUsed - heap : null
  const used = process.cpuUsage(cpu)
  console.log("offline " + JSON.stringify({ reopenMs, cold, warm, retainedHeap, fins: run.fins.length, peakHeapMiB: Math.ceil(peakHeap / 1024 ** 2),
    offlineMs: Math.round(performance.now() - coldStart), durationMs: Math.round(performance.now() - began),
    cpuMs: Math.round((used.user + used.system) / 1000) }))
})

// The oldest live entries are also in the native history. Their cursor
// stops above zero even when the first visible live entry has been saved.
for (const change of ["tail", "append", "complete", "live edit", "base edit", "loaded"] as const) test("native overlap " + change, async t => {
  const began = performance.now()
  const covered = stress ? 1237 : 43, mixed = 34
  const visible = (stress ? 304 : 4) * 80 + (80 - mixed)
  const source = snapshot(covered + visible)
  source.baseCoveredBlocks = covered
  const entries: Entry[] = Array.from({ length: stress ? 853 : 213 }, (_, i) => ({ type: "user", text: "Native " + i }))
  const start = change === "loaded" ? entries.length - mixed : 0
  source.base = { ref: { harness: "fixture", path: "base", nativeId: "base", revision: "one" },
    start, entries: entries.slice(start), total: entries.length, hasEarlier: start > 0 }
  let loads = 0
  const load: Load = { quiet: 0, working: 0, rtt: 50, nativePage: async (_, before) => {
    assert.ok(start > 0)
    assert.equal(before, start)
    loads++
    return { ...source.base!, start: 0, entries: entries.slice(0, start), hasEarlier: false }
  } }
  using cleanup = new DisposableStack()
  const run = replay(t, cleanup, source, undefined, load)
  const saved = () => run.copy.get(run.key)!
  const left = entries.length - mixed
  await run.until(() => saved()?.base === left)
  const boundary = saved()
  assert.deepEqual([boundary.blocks, boundary.total], [covered, visible + mixed])
  if (change === "complete") await run.until(() => !!saved().complete)
  if (change === "loaded") {
    await run.until(() => !!loads && Number(saved().base) < left)
    // The old capture fetched this row outside the resident base. A fresh
    // read now returns a correction with identical page coordinates.
    entries[start - 1] = { type: "user", text: "Revised earlier row" }
  }
  const before = saved()
  if (change === "base edit") {
    entries[entries.length - 2] = { type: "user", text: "Corrected" }
    run.replaceBase({ ...source.base, entries: entries.slice() })
  } else if (change === "append") run.append()
  else run.commit(change === "live edit" ? 125 : 1)
  run.relist()
  await run.until(() => saved().version === run.parent.revision)
  const after = saved()
  const retain = change === "tail" || change === "append" || change === "complete"
  const liveOnly = change === "loaded"
  const resetExpected = !retain && !liveOnly
  const raw = Number(before.blocks) + Number(before.base)
  const remaining = visible + entries.length - Number(before.total)
  assert.equal(raw, remaining + (before.complete ? 0 : covered))
  console.log(`overlap ${change} entries=${before.total}→${after.total} remaining=${remaining} raw=${raw}`,
    `certified=${run.certified} resident=${!!run.residentProof} reset=${run.resetCause}`)
  assert.equal(run.certified, !resetExpected)
  if (retain) {
    assert.equal(after.total, Number(before.total) + Number(change === "append"))
    assert.deepEqual([after.blocks, after.base], [before.blocks, before.base])
  } else if (liveOnly) {
    // Only live entries are certified. Even the mixed page must lose its
    // native rows before any reader can see the refreshed generation.
    assert.deepEqual([after.total, after.blocks, after.base], [visible, covered, entries.length])
  } else assert.equal(after.total, 80)
  assert.deepEqual(run.residentProof, retain ? [covered, 0] : undefined)
  assert.equal(after.complete, before.complete)
  // Inspect the suffix before any refill can repair a missing or stale page.
  const expected = [...entries, ...run.parent.blocks.slice(covered)]
  let seen = 0
  for (const row of run.disk.prepare("SELECT tail, body, json_array_length(body) n FROM pages WHERE id=? ORDER BY tail").iterate(run.key)) {
    assert.equal(row.tail, seen)
    const end = expected.length - seen
    assert.equal(row.body, JSON.stringify(expected.slice(end - Number(row.n), end)))
    seen += Number(row.n)
  }
  assert.equal(seen, after.total)
  await run.until(() => !!saved().complete)
  const complete = Number(saved().total)
  assert.equal(complete, entries.length + run.parent.blocks.length - covered)
  if (retain) {
    const reads = run.earlier
    run.commit()
    run.relist()
    await run.until(() => saved().version === run.parent.revision)
    assert.equal(saved().total, complete)
    run.append()
    run.relist()
    await run.until(() => saved().version === run.parent.revision)
    assert.equal(saved().total, complete + 1)
    assert.equal(run.earlier, reads)
  }
  const offline = run.restart(true)
  const { foreground, asked, covered: proved, reset, resetCause, nativeRetained, nativeClipped } = run.finish()
  assert.deepEqual([nativeRetained, nativeClipped], [retain ? 3 : 0, Number(liveOnly)])
  assert.equal(foreground, 0)
  assert.equal(reset, Number(resetExpected))
  assert.equal(resetCause, resetExpected ? "resetUnconfirmed" : "-")
  assert.equal(loads, start ? 2 : 0)
  assert.equal(proved, retain ? 3 : Number(liveOnly))
  assert.equal(asked, retain ? 3 : 1)
  using reopened = new DisposableStack()
  const local = replay(t, reopened, run.parent, undefined, load, offline)
  await verifyOffline(t, local.desktop, { ...run.parent, base: { ...source.base, entries, start: 0, hasEarlier: false } })
  assert.equal(local.offlineAttempts, 0)
  console.log(`verified ${change} proofs=${proved}/${asked} reset=${resetCause} loads=${loads} ms=${Math.round(performance.now() - began)}`)
})

// A resumed Thread's live part can be shorter than a page, so its newest page
// reaches into the native base and every older page is a base row. Following
// it must read each older page once, however many times the head changes.
for (const change of ["tail", "append", "backfill", "base edit"] as const) test("live head over a native base " + change, async t => {
  const covered = 43, visible = 30, heads = 5
  const source = snapshot(covered + visible)
  source.baseCoveredBlocks = covered
  const entries: Entry[] = Array.from({ length: change === "backfill" ? 4000 : 400 }, (_, i) => ({ type: "user", text: "Native " + i }))
  source.base = { ref: { harness: "fixture", path: "base", nativeId: "base", revision: "one" },
    start: 0, entries, total: entries.length, hasEarlier: false }
  using cleanup = new DisposableStack()
  const run = replay(t, cleanup, source, undefined, { quiet: 0, working: 0, rtt: 50 })
  const saved = () => run.copy.get(run.key)!
  const expected = () => [...(run.parent.base?.entries ?? []), ...run.parent.blocks.slice(covered)]
  function verify() {
    const all = expected()
    let seen = 0
    for (const row of run.disk.prepare("SELECT tail, body, json_array_length(body) n FROM pages WHERE id=? ORDER BY tail").iterate(run.key)) {
      assert.equal(row.tail, seen)
      const end = all.length - seen
      assert.equal(row.body, JSON.stringify(all.slice(end - Number(row.n), end)), `page at ${seen} differs from the owner`)
      seen += Number(row.n)
    }
    assert.equal(seen, Number(saved().total))
  }
  // Every older page lies below the newest page's base rows.
  const olderPages = Math.ceil((entries.length - (80 - visible)) / 80)
  if (change !== "backfill") {
    await run.until(() => !!saved()?.complete)
    assert.equal(run.earlier, olderPages)
  } else await run.until(() => Number(saved()?.pages) > 3)
  const reads = run.earlier
  let midway = 0
  for (let i = 0; i < heads; i++) {
    if (change === "append") run.append()
    else if (change === "base edit" && i === 2) {
      const edited = entries.slice()
      edited[10] = { type: "user", text: "Corrected" }
      run.replaceBase({ ...run.parent.base!, entries: edited })
    } else run.commit(1, true)
    run.relist()
    await run.until(() => saved().version === run.parent.revision)
    if (!saved().complete) midway++
    if (change !== "backfill") verify()
    // Give the copy one refresh interval between heads, like the owner's listing.
    if (change === "backfill") await run.until(() => Number(saved().pages) > 3 + i)
    else await run.until(() => !!saved().complete)
  }
  await run.until(() => !!saved().complete)
  verify()
  assert.equal(Number(saved().total), expected().length)
  const { asked, covered: proved, reset, resetCause } = run.finish()
  console.log(`over base ${change} heads=${heads} midway=${midway} olderPages=${olderPages} earlierReads=${run.earlier}`,
    `afterFirstCopy=${run.earlier - reads} proved=${proved}/${asked} reset=${reset} cause=${resetCause}`)
  if (change === "backfill") assert.ok(midway >= 2, "no head arrived while older pages were still loading")
  if (change === "base edit") {
    // A changed base row can sit under any page, so this one head starts over.
    assert.equal(reset, 1)
    assert.equal(run.earlier, 2 * olderPages)
  } else {
    assert.equal(reset, 0, "a changed head discarded proved older pages")
    assert.equal(run.earlier, olderPages, "older pages were read again")
    assert.ok(proved >= heads)
  }
})
