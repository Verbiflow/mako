// Run with npx tsx --tsconfig tsconfig.scripts.json scripts/test-peer-history-progress.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import type { ClientSession } from "@mako/protocol"
import { ListedSessionSchema, type ListedSession } from "@mako/protocol/thread-listing"
import { followHostLog } from "@mako/host/base/host-log"
import { finsAsChildren } from "@mako/host/contracts/children"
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

function next(old: LiveSnapshot) {
  const revision = old.revision + 1
  const blocks = old.blocks.with(-1, { type: "text", text: "Update " + revision })
  const updated = { ...old, blocks, revision }
  advancePrefix(old, updated, blocks.length - 1)
  return updated
}

for (const label of ["passive", "stream", "late"] as const) test(`unopened history under Fin pressure (${label})`, async t => {
  const streaming = label !== "passive"
  const arrival = label === "late" ? 9500 : 5000
  const began = performance.now()
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start })
  const folder = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "peer-progress-"))
  using cleanup = new DisposableStack()
  cleanup.defer(() => rmSync(folder, { recursive: true, force: true }))
  let parent = snapshot(6_400)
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
  let pending = row
  const reader = new LiveHistoryReader()
  let heads = 0, earlier = 0, foreground = 0, live = 0
  let queued = 0, missed = 0, saved = 0, reset = 0, expired = 0
  let asked = 0, covered = 0, replaced = 0
  let streamSeen = false
  cleanup.defer(followHostLog(({ scope, fields }) => {
    if (scope !== "peer-reading" || fields?.stage !== "progress") return
    queued += Number(fields.queuedEarlier)
    missed += Number(fields.missed)
    saved += Number(fields.savedEarlier)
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
      const chunk = await reader.read(target, input, async () => source, undefined, undefined, undefined, undefined, "fixture")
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
  function relist() {
    row = pending
    desktop.listed([row], undefined, () => false)
    index.reconcile(account, () => row, () => true)
  }
  relist()
  desktop.restored([row], true, [])
  const disk = new DatabaseSync(join(folder, "peer-reading.db"), { readOnly: true })
  cleanup.defer(() => disk.close())
  const key = readingId(desktop.current(id)!)
  const copy = disk.prepare("SELECT pages,total,blocks,version,bounded FROM copies WHERE id=? AND retired=0")
  const bodies = disk.prepare("SELECT sum(json_array_length(body)) AS entries FROM page_bodies WHERE id=?")
  const children = disk.prepare("SELECT count(*) AS n,sum(pages) AS pages FROM copies WHERE id<>? AND retired=0")
  let finPages = 0, advances = 0
  let previousLeft = parent.blocks.length
  for (let ms = 0; ms < 240_000; ms += 100) {
    // Like CloudConversations, apply each batch version even for an unopened
    // conversation. A listing arrives independently after sampling.
    if (ms && ms % 4000 === 0) {
      parent = next(parent)
      if (streaming) {
        live++
        desktop.live(id, epoch, parent.revision)
      }
    }
    if (ms % 10_000 === 4000) pending = listing()
    if (ms % 10_000 === arrival) relist()
    if (ms && ms % 10_000 === 0) for (let i = deepFins; i < fins.length; i++) {
      const fin = fins[i] = next(fins[i]!)
      desktop.live(fin.session.id, epoch, fin.revision)
    }
    t.mock.timers.tick(100)
    await turn() // Let the reader and gateway settle without advancing virtual time.
    if ((ms + 100) % 60_000 === 0) {
      const result = copy.get(key)
      assert.ok(result)
      const child = children.get(key)!
      console.log(`${label} ${(ms + 100) / 1000}s version=${result.version}/${parent.revision} pages=${result.pages}`,
        `entries=${result.total} left=${result.blocks} heads=${heads} earlier=${earlier} fins=${child.n} finPages=${child.pages}`)
      assert.equal(result.bounded, 0)
      assert.equal(result.total, bodies.get(key)?.entries)
      assert.equal(Number(result.blocks) + Number(result.total), parent.blocks.length)
      assert.ok(parent.revision - Number(result.version) <= 5, "new head is falling behind")
      assert.equal(child.n, fins.length)
      assert.ok(Number(child.pages) > finPages, "competing Fin history stopped")
      finPages = Number(child.pages)
      const left = Number(result.blocks)
      assert.ok(left <= previousLeft, "outstanding history grew after a refresh")
      if (previousLeft < parent.blocks.length && left < previousLeft) advances++
      previousLeft = left
    }
  }
  cleanup.dispose() // Close the desktop and flush the last progress window before checking totals.
  console.log(`${label} live=${live} foreground=${foreground} queued=${queued} missed=${missed} earlier=${earlier} saved=${saved}`,
    `priorCovered=${covered}/${asked} replaced=${replaced} resets=${reset} expired=${expired} elapsedMs=${Math.round(performance.now() - began)}`)
  assert.equal(foreground, 0)
  assert.equal(streamSeen, streaming)
  assert.ok(covered > 0, "owner never proved an unchanged prefix across revisions")
  assert.equal(reset, 0, "a refreshed head lost previously saved pages")
  assert.ok(earlier > 0 && saved > 0, "older history stalled before a page could be saved")
  assert.ok(advances >= 2, "older history did not make sustained progress")
})
