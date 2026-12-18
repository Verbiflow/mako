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
import { ListedSessionSchema, type ListedSession } from "@mako/protocol/thread-listing"
import { withHostClient } from "@mako/host/base/host-client"
import { followHostLog } from "@mako/host/base/host-log"
import { finsAsChildren } from "@mako/host/contracts/children"
import { PAGE_CHARS } from "@mako/host/contracts/history-pages"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { fromHostOperation, hostSuccess } from "@mako/host/contracts/host-operations"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { DesktopPeerReading } from "@mako/host/conversations/desktop-peer-reading"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { PeerFinIndex } from "@mako/host/conversations/peer-fin-index"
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

function next(old: LiveSnapshot, offset = 1) {
  const revision = old.revision + 1
  const blocks = old.blocks.with(-offset, { type: "text", text: "Update " + revision })
  const updated = { ...old, blocks, revision }
  advancePrefix(old, updated, blocks.length - offset)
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

function replay(t: TestContext, cleanup: DisposableStack, parent: LiveSnapshot) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start })
  const folder = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "peer-progress-"))
  cleanup.defer(() => rmSync(folder, { recursive: true, force: true }))
  const id = parent.session.id
  const fins = Array.from({ length: deepFins + workingFins }, (_, i) => snapshot(i < deepFins ? 4_000 : 1))
  const rows = fins.map((fin, i) => ({
    thread: fin.threadId!, name: "Worker " + i, harness: fin.session.harness, startedAt: iso(),
    state: i < deepFins ? { kind: "idle" as const } : { kind: "working" as const },
  }))
  parent.nativeAgents = { limited: false, agents: finsAsChildren(rows).map(agent => {
    const fin = fins.find(f => f.threadId === agent.child?.thread)!
    return { ...agent, child: { ...agent.child!, conversation: fin.session.id, session: fin.sessionId } }
  }) }
  const listing = (): ListedSession => ListedSessionSchema.parse({
    thread: parent.threadId!, session: parent.sessionId!, conversation: id, harness: parent.session.harness,
    activityAt: iso(), createdAt: new Date(start).toISOString(), listedAt: iso(), displayRevision: parent.revision,
    generation: 1, runsOn: { kind: "device", deviceId: owner }, state: "working", fins: rows,
  })
  let row = listing()
  const reader = new LiveHistoryReader(undefined, undefined, undefined, target => target === id ? parent : undefined)
  let heads = 0, earlier = 0, foreground = 0, live = 0
  let queued = 0, missed = 0, saved = 0, reset = 0, expired = 0
  let asked = 0, covered = 0, replaced = 0
  let streamSeen = false, superseded = 0, noProof = 0, certified = false
  let proofMiss = "-", proofFrom = "-", resetCause = "-"
  cleanup.defer(followHostLog(({ scope, fields }) => {
    if (scope === "history" && fields?.proofFrom) proofFrom = String(fields.proofFrom)
    if (scope === "history" && fields?.proofMiss) proofMiss = String(fields.proofMiss)
    if (scope === "peer-reading" && fields?.resetCause) resetCause = String(fields.resetCause)
    if (scope !== "peer-reading" || fields?.stage !== "progress") return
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
  const session: ClientSession = {
    subscribe: unexpected, watch: unexpected,
    async call(operation) {
      if (!operation.passive) foreground++
      assert.equal(operation.op, "host.live-read")
      const request = fromHostOperation(operation)
      assert.equal(request.kind, "call")
      const [target, input] = hostCallSchema("mako:live-read").parse(request.args)
      const source = target === id ? parent : fins.find(f => f.session.id === target)
      assert.ok(source)
      if (target === id && input.kind === "snapshot") heads++
      if (target === id && input.kind === "earlier") earlier++
      const chunk = await withHostClient("gateway:desktop:" + viewer, () =>
        reader.read(target, input, async () => source, undefined, undefined, undefined, undefined, "fixture"), true, operation.correlationId)
      if (target === id && input.kind === "snapshot")
        certified = !!input.prefix && input.prefix === chunk.prefix?.prior
      await new Promise<void>(resolve => setTimeout(resolve, 400))
      return hostSuccess(operation.id, encodeRuntimeValue(chunk))
    },
  }
  const desktop = new DesktopPeerReading({
    folder, connected: async () => ({ deviceId: viewer, session }),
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
  function relist(pending = listing()) {
    row = pending
    desktop.listed([row], undefined, () => false)
    index.reconcile(account, () => row, () => true)
  }
  relist()
  desktop.restored([row], true, [])
  const disk = new DatabaseSync(join(folder, "peer-reading.db"), { readOnly: true })
  cleanup.defer(() => disk.close())
  const key = readingId(desktop.current(id)!)
  const copy = disk.prepare("SELECT pages,total,blocks,version,bounded,base FROM copies WHERE id=? AND retired=0")
  const bodies = disk.prepare("SELECT sum(json_array_length(body)) AS entries FROM page_bodies WHERE id=?")
  const children = disk.prepare("SELECT count(*) AS n,sum(pages) AS pages FROM copies WHERE id<>? AND retired=0")
  return {
    reader, listing, relist, key, copy, bodies, children, disk,
    get parent() { return parent },
    get heads() { return heads },
    get earlier() { return earlier },
    commit(offset = 1, streaming = false) {
      parent = next(parent, offset)
      if (streaming) {
        live++
        desktop.live(id, epoch, parent.revision)
      }
    },
    pulse() {
      for (let i = deepFins; i < fins.length; i++) {
        const fin = fins[i] = next(fins[i]!)
        desktop.live(fin.session.id, epoch, fin.revision)
      }
    },
    finish() {
      cleanup.dispose() // Close the desktop and flush the last progress window.
      return { live, foreground, queued, missed, earlier, saved, asked, covered, replaced,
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
      assert.equal(result.bounded, 0)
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
  async function until(ready: () => boolean) {
    for (let step = 0; step < 1000; step++) {
      t.mock.timers.tick(100)
      await turn()
      if (ready()) return
    }
    assert.fail("No progress within 100 simulated seconds")
  }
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
    if (revision <= captures) run.reader.capture(run.parent)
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
      const fresh = run.disk.prepare("SELECT json_extract(body, '$[40]') AS entry FROM page_bodies WHERE id=? ORDER BY tail DESC LIMIT 1")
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
