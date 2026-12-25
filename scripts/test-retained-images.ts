import assert from "node:assert/strict"
import crypto, { createHash, randomUUID } from "node:crypto"
import fs, { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { syncBuiltinESMExports } from "node:module"
import { basename, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { BASE_PATCH_LIVE_FORM, COMPACT_LIVE_FORM, LINK_VERSION, ROSTER_LIVE_FORM, serveRuntime, sessionStream, WHOLE_LIVE_FORM, type LiveForm, type Subscription } from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import type { ThreadPage } from "@mako/sessions"
import type { AttachmentContent } from "@mako/sessions"
import { EntrySchema, type Entry, type RecordRef } from "@mako/sessions/entries"
import { z } from "zod"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { withHostClient } from "@mako/host/base/host-client"
import { basePatchedLiveBatch, rosteredLiveBatch, type CompactLiveBatch, type LiveBatch, type LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { NativeAgentSchema, type NativeAgentRoster } from "@mako/host/contracts/native-agents"
import { readHistoryParts, type LiveHistoryPage } from "@mako/host/contracts/live-history"
import { PAGE_ITEMS } from "@mako/host/contracts/history-pages"
import { LiveAssets } from "@mako/host/conversations/live-assets"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { storedBase } from "@mako/host/conversations/base-source"
import { SessionPublisher } from "@mako/host/conversations/session-report"
import { mergedBase, readInlinedBase } from "@mako/host/conversations/stream-merging"
import { retainedPreview } from "@mako/host/conversations/tool-images"
import { declareConversationMethods } from "@mako/host/conversations/index"
import { HostMethods } from "@mako/host/transport/methods"
import { DirectWatchers } from "@mako/host/transport/direct-server"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { decodeRuntimeValue, readEventLine } from "@mako/host/contracts/runtime-value"

// An image a tool viewed streams as a file Mako retains (`LiveAssets`); the turn's record holds the same bytes inline.
// Once the record covers the turn, every reading on the person's devices holds the retained file: what a batch carries,
// what a page read by another of their devices holds, and what this computer's windows read. A shared page's viewer,
// which reads no file of this computer, is shown the record's bytes inline, as it always was.

const harness = "codex"
const path = "/tmp/rollout-retained.jsonl"
/** What the test reads of a snapshot its method returns: its base page's entries. */
const SnapshotEntriesSchema = z.object({ base: z.object({ entries: z.array(EntrySchema) }) })
const frames = (from: number, to: number): RecordRef => ({ file: "mako-streams:codex/rollout-retained.jsonl", ranges: [[from, to]] })
const scratch = mkdtempSync(join(tmpdir(), "mako-retained-images-"))
const root = join(scratch, "conversations")
const bytes = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(40_000, 7)])
const inline: AttachmentContent = { type: "attachment", name: "image", mimeType: "image/png", source: { kind: "inline", data: bytes.toString("base64") } }

const [viewed] = reduceLiveUpdates([], new LiveAssets(join(root, "assets")).prepare({
  kind: "tool", id: "call_img", title: "view_image", status: "completed", attachments: [inline],
}))
assert.ok(viewed?.type === "tool" && viewed.attachments?.[0]?.source.kind === "file", "the stream keeps the image as a file")
const retained = viewed.attachments[0]!
const blocks: Entry[] = [
  { type: "user", requestId: "r1", text: "Look at the image", stream: frames(0, 100) },
  { ...viewed, name: "view_image", input: "{\"path\":\"card/a.png\"}", stream: frames(100, 200) },
  { type: "text", id: "msg_1", text: "Done image.", stream: frames(200, 300) },
  // A long turn after it: the image's row is older than the newest page of blocks.
  { type: "user", requestId: "r2", text: "Keep going", stream: frames(300, 400) },
  ...Array.from({ length: PAGE_ITEMS * 2 }, (_, n): Entry => ({ type: "tool", id: `later_${n}`, name: "exec", status: "completed", input: `step ${n}`, output: "ok", stream: frames(400 + n * 10, 410 + n * 10) })),
]
const covered = blocks.length
const record: Entry[] = [
  { type: "user", id: "@0", text: "<environment_context>…</environment_context>\n\nLook at the image", record: { ranges: [[0, 90]] } },
  { type: "tool", id: "call_img", name: "view_image", status: "completed", input: "{\"path\":\"card/a.png\"}", attachments: [inline], record: { ranges: [[90, 180]] } },
  { type: "text", id: "@180", text: "Done image.", record: { ranges: [[180, 300]] } },
  { type: "user", id: "@300", text: "Keep going", record: { ranges: [[300, 400]] } },
  ...Array.from({ length: PAGE_ITEMS * 2 }, (_, n): Entry => ({ type: "tool", id: `later_${n}`, name: "exec", status: "completed", input: `step ${n}`, output: "ok", record: { ranges: [[400 + n * 10, 410 + n * 10]] } })),
]
const page = (): ThreadPage => ({ ref: { harness, nativeId: "native-1", path, bytes: 4000 }, entries: record, start: 0, total: record.length, hasEarlier: false, checkpoint: 1 })
const id = randomUUID()
const journal = new LiveJournal(root, id)
journal.commit({
  session: { id, harness, nativeId: "native-1", cwd: scratch, connection: "disconnected", status: "ready", modes: [], currentMode: null, configOptions: [] },
  revision: 0, createdAt: 1, base: null, permissions: [], requests: [], blocks,
  control: { activeBindingId: id, transfers: [], actions: [], merges: [], bindings: [{ id, provider: harness, nativeId: "native-1", path, includesBase: true, coveredBlocks: covered }] },
})
journal.close()

const batches: LiveBatch[] = []
/** A conversation's batch as its host emits it, in each form it has. */
type BatchEvent = Extract<HostEvent, { type: "live-batch" }>
const emitted: BatchEvent[] = []
// The owner's batches go out as its host sends them (`SessionPublisher`): through the gateway, which relays one line to
// every watcher alike, the person's devices and a shared page's viewer among them, and over direct routes to the
// person's own devices.
let publisher: SessionPublisher | undefined
const owner = new LiveConversations({
  root, appPath: root, driver: () => undefined,
  emit: (event) => {
    if (event.type === "live-batch") {
      batches.push(event.batch)
      emitted.push(event)
    }
    publisher?.own(event)
  },
  history: async (at) => (at === path ? page() : null),
})
publisher = new SessionPublisher({ rows: () => [], now: () => 10_000, schedule: () => {} })
const gateway = createFakeGateway()
const link = await gateway.connectRuntime()
const runtimeId = `d-${randomUUID()}`
const served = await serveRuntime(link, {
  runtimeId, build: "retained-images", handle: async () => { throw new Error("This proof makes no host calls") },
  watch: (ids, after, forms) => publisher!.watch(link, ids, after, forms),
})
publisher.linked({ link, served })
const directLines: string[] = []
const direct = new DirectWatchers<string>("direct-test", (_watcher, frame) => void (frame.type === "event" && directLines.push(frame.event.event.text)), () => ({ form: WHOLE_LIVE_FORM, numbered: false }), () => 1_000)
direct.watch(id, "watcher", 0)
publisher.direct(direct)
const viewer: Subscription = (await gateway.connectClient({ kind: "client", client: "web", deviceId: randomUUID() })).subscribe({ stream: sessionStream(runtimeId, id), after: 0 })
await viewer.next(5_000)
for (const end = Date.now() + 5_000; publisher.readings().watched === 0;) {
  assert.ok(Date.now() < end, "the gateway says the viewer watches the conversation")
  await new Promise((resolve) => setTimeout(resolve, 10))
}
/** A line as a shared page's viewer follows it (`followShare`): the batch it applies. */
const heard = (line: string) => {
  const head = readEventLine(line)
  assert.ok(head?.type === "live-batch")
  // SAFETY: the owner's host encoded this line from its own `live-batch` event, whole.
  return (JSON.parse(head.payload) as { batch: LiveBatch }).batch
}
/** The page the viewer was carried, by the first batch that carries one. */
const followedPage = async () => {
  for (;;) {
    const batch = heard((await viewer.next(5_000)).event.text)
    if (batch.base || batch.historyChanged) return batch
  }
}
const reader = new LiveHistoryReader()
/** An attachment as a desk loads it: its name and type, and its file or the hash of its inline bytes. */
const shown = (attachment: AttachmentContent | undefined) => {
  if (!attachment) return undefined
  const { name, mimeType, source } = attachment
  return { name, mimeType, ...source.kind === "inline" ? { inline: createHash("sha512").update(source.data).digest("hex") } : { source } }
}
/** How many times `work` hashes bytes to find what a retained file is named by. */
const hashed = async (work: () => void | Promise<void>) => {
  const real = crypto.createHash
  let count = 0
  crypto.createHash = (algorithm, options) => {
    if (algorithm === "sha256") count++
    return real(algorithm, options)
  }
  syncBuiltinESMExports()
  try {
    await work()
  } finally {
    crypto.createHash = real
    syncBuiltinESMExports()
  }
  return count
}
const call = (entries: readonly Entry[] | undefined) =>
  entries?.find((entry): entry is Extract<Entry, { type: "tool" }> => entry.type === "tool" && entry.id === "call_img")
const image = (entries: readonly Entry[] | undefined) => shown(call(entries)?.attachments?.[0])
/**
 * The record's copy of the image as `client` reads the conversation: its newest page, then earlier ones back to the
 * image's call, as the page shows it and as its row opens (a page leaves out an inline image over its size, and the
 * desk reads the call whole when the row opens).
 */
const read = (client: string) => withHostClient(client, async () => {
  const snapshot = () => owner.windowSnapshot(id)
  const first = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, (part) => reader.read(id, part, snapshot))
  const token = first.history!.token
  let found = call(first.base?.entries)
  for (let before = first.history?.before; !found && before;) {
    const page = await readHistoryParts<LiveHistoryPage>({ kind: "earlier", token, before }, (part) => reader.read(id, part, snapshot))
    found = call(page.base?.entries)
    before = page.history.before
  }
  assert.ok(found, `${client} pages back to the image's call`)
  const opened = await readHistoryParts<Entry>({ kind: "detail", token, at: { kind: "base", id: "call_img" } }, (part) => reader.read(id, part, snapshot))
  return { page: found.attachmentsOmitted ? "left out" : shown(found.attachments?.[0]), opened: opened.type === "tool" ? shown(opened.attachments?.[0]) : undefined }
})

const share = "gateway:web:share-0123456789abcdef"
try {
  const merged = (await owner.refreshedSnapshot(id))!
  assert.equal(merged.baseCoveredBlocks, covered, "the record covers the image's turn")
  const carried = batches.findLast((batch) => batch.base)?.base
  assert.ok(carried, "a batch carries the merged history")

  // The same image, from a batch and from a read by the person's other device, ends with one source on both desks.
  const fromBatch = image(carried.entries)
  assert.deepEqual(fromBatch, shown(retained), "a batch carries the file the stream retained")
  assert.deepEqual(await read("gateway:desktop:other-device"), { page: fromBatch, opened: fromBatch }, "a batch and a read carry the image the same way")
  assert.deepEqual(await read("app"), { page: fromBatch, opened: fromBatch }, "this computer's windows read the same file")
  assert.ok(!JSON.stringify(merged.base).includes(inline.source.kind === "inline" ? inline.source.data.slice(0, 64) : ""), "memory holds no base64 of it")
  console.log("PASS: a batch, another device's read and this computer's windows hold one retained file for a covered image")

  // A shared page's viewer reads no file here: it is shown the record's bytes, as before: its page leaves the image
  // out, and the row opens inline.
  assert.deepEqual(await read(share), { page: "left out", opened: shown(inline) }, "a shared page's viewer reads the image inline")
  console.log("PASS: a shared page's viewer is shown the record's inline copy")

  // Every watcher following the conversation live through the gateway hears one line: the person's other desktop or
  // phone, which reads the file, and a shared page's viewer, which can't. The batch that carried the merged page says
  // the history changed instead, and each reads it again with its own source (above). A direct watcher, one of the
  // person's devices, is carried the file.
  const followed = await followedPage()
  assert.equal(followed.base, undefined, "the gateway's watchers aren't carried a page that suits only some of them")
  assert.equal(followed.historyChanged, true, "and are told to read the history again")
  assert.deepEqual(await read("gateway:web:phone"), { page: fromBatch, opened: fromBatch }, "the person's phone reads it again with the file")
  assert.deepEqual(await read(share), { page: "left out", opened: shown(inline) }, "and a shared page's viewer with the record's bytes")
  assert.deepEqual(image(heard(directLines.findLast((line) => line.includes('"base"'))!).base?.entries), fromBatch, "a direct watcher is carried the file")
  console.log("PASS: a gateway watcher reads a covered image again with its own source, and a direct watcher is carried the file")

  // In every live form. A publisher of its own is sent the owner's batches: the one that carried the merged page, one
  // whose page changed after the image (its patch carries none of it), and one whose page went too large to go whole
  // and changed from the image on (its patch carries it). The gateway's watchers, whatever form they read, are carried
  // no file; a reader of page patches hears the one that holds no image as it is, so it reads nothing again for a
  // change the image isn't in. The direct watcher, one of the person's devices, is carried the file in each form.
  const imageEvent = emitted.findLast((event) => event.batch.base)
  assert.ok(imageEvent?.compact?.base, "the owner emitted the merged page in the compact form too")
  const imagePage = imageEvent.compact.base
  const at = imagePage.entries.findIndex((entry) => entry.id === "call_img")
  const patchedFrom = (held: number, changed?: true): CompactLiveBatch => {
    const heldPage = { ...imagePage, entries: imagePage.entries.slice(0, held) }
    const patched = changed
      ? basePatchedLiveBatch({ ...imageEvent.compact!, base: undefined, historyChanged: true }, heldPage, { page: imagePage, carried: { most: Infinity, carries: () => true } })
      : basePatchedLiveBatch(imageEvent.compact!, heldPage)
    assert.ok(patched?.basePatch, "a page patch is made")
    return patched
  }
  const afterImage: BatchEvent = { type: "live-batch", batch: imageEvent.batch, compact: imageEvent.compact, patched: patchedFrom(imagePage.entries.length - 1) }
  const tooLarge: BatchEvent = { type: "live-batch", batch: { ...imageEvent.batch, base: undefined, historyChanged: true },
    compact: { ...imageEvent.compact, base: undefined, historyChanged: true }, patched: patchedFrom(at, true) }
  const holdsFile = (line: string) => line.includes('"kind":"file"')
  /** Whether `line` is the notice to read the conversation again: a batch that carries no page and no patch. */
  const notice = (line: string) => {
    const batch = heard(line)
    return batch.historyChanged === true && batch.base === undefined && !line.includes('"basePatch"')
  }
  /** A publisher of the owner's batches, sending to the gateway on a link of its own and to one direct watcher reading `directForm`. */
  const publishing = async (directForm: LiveForm) => {
    const own = new SessionPublisher({ rows: () => [], now: () => 10_000, schedule: () => {} })
    const toGateway: string[] = []
    const toDirect: string[] = []
    const ownLink = await gateway.connectRuntime()
    own.linked({ link: ownLink, served: { version: LINK_VERSION, live: (_, payload) => toGateway.push(payload.text) > 0, ephemeral: () => true, sessions: () => true } })
    const watchers = new DirectWatchers<string>("direct-forms", (_watcher, frame) => void (frame.type === "event" && toDirect.push(frame.event.event.text)),
      () => ({ form: directForm, numbered: false }), () => 1_000)
    watchers.watch(id, "watcher", 0)
    own.direct(watchers)
    return { own, ownLink, toGateway, toDirect, close: () => {
      watchers.close()
      own.close()
      ownLink.close()
    } }
  }
  const forms: readonly LiveForm[] = [WHOLE_LIVE_FORM, COMPACT_LIVE_FORM, ROSTER_LIVE_FORM, BASE_PATCH_LIVE_FORM]
  const rereadsByForm: Partial<Record<LiveForm, number>> = {}
  for (const form of forms) {
    const sent = await publishing(form)
    try {
      sent.own.watch(sent.ownLink, [id], undefined, { [id]: form })
      sent.own.own(imageEvent)
      assert.deepEqual(sent.toGateway.map((line) => ({ file: holdsFile(line), notice: notice(line) })), [{ file: false, notice: true }], `form ${form}: the gateway's watchers are told to read the page again`)
      assert.ok(sent.toDirect.some(holdsFile), `form ${form}: the direct watcher is carried the file`)
      const changes = 5
      for (let change = 0; change < changes; change += 1) sent.own.own(afterImage)
      const later = sent.toGateway.slice(1)
      assert.equal(later.length, changes)
      assert.ok(!later.some(holdsFile), `form ${form}: a page change after the image carries no file to the gateway's watchers`)
      rereadsByForm[form] = later.filter(notice).length
      sent.toDirect.length = 0
      sent.toGateway.length = 0
      sent.own.own(tooLarge)
      assert.deepEqual(sent.toGateway.map((line) => ({ file: holdsFile(line), notice: notice(line) })), [{ file: false, notice: true }], `form ${form}: a patch that carries the image goes to the gateway's watchers as the notice`)
      if (form === BASE_PATCH_LIVE_FORM) assert.ok(sent.toDirect.some(holdsFile), "and to a direct watcher of patches, with the file")
    } finally {
      sent.close()
    }
  }
  assert.deepEqual(rereadsByForm, { [WHOLE_LIVE_FORM]: 5, [COMPACT_LIVE_FORM]: 5, [ROSTER_LIVE_FORM]: 5, [BASE_PATCH_LIVE_FORM]: 0 },
    "a reader of page patches reads the history again for no change the image isn't in; a reader of whole pages, for each")
  console.log(`PASS: in every live form the gateway's watchers are carried no file, and a page change after the image reads nothing again for a reader of patches (rereads by form ${JSON.stringify(rereadsByForm)})`)

  // The same page in a batch that also moves the roster (a Fin's row changed), whose roster line carries the page as
  // well: a reader of form 3, or of form 4 with no patch in the batch, would read that line. And the page as a long
  // conversation's is once a sweep passes, beginning past its first entry, the image's call first: its entries are
  // found by their place in the history, not in the page.
  const worker = (n: number, activity: string) => NativeAgentSchema.parse({
    bindingId: "binding", provider: harness, nativeId: `worker-${n}`, title: `Worker ${n}, with a title long enough to be worth leaving out of a change`, observedAt: 1,
    state: { kind: "working", activity }, child: { thread: `11111111-1111-4111-8111-00000000000${n}`, origin: "started", name: `worker-${n}`, state: { kind: "working", step: activity } },
  })
  const workers = [1, 2, 3, 4].map((n) => worker(n, "earlier"))
  const rosterBefore: NativeAgentRoster = { limited: false, agents: workers }
  const rosterAfter: NativeAgentRoster = { limited: false, agents: [worker(1, "later"), ...workers.slice(1)] }
  const rostered = rosteredLiveBatch({ ...imageEvent.compact, nativeAgents: rosterAfter }, rosterBefore)
  assert.ok(rostered?.rosterPatch && rostered.base, "the roster line carries the page")
  const movedRoster: BatchEvent = { type: "live-batch", batch: imageEvent.batch, compact: imageEvent.compact, rostered }
  assert.ok(at > 0, "the image's call isn't the page's first entry")
  const pagedPage = { ...imagePage, start: imagePage.start + at, hasEarlier: true, entries: imagePage.entries.slice(at) }
  const pagedEvent: BatchEvent = { type: "live-batch", batch: { ...imageEvent.batch, base: pagedPage }, compact: { ...imageEvent.compact, base: pagedPage } }
  for (const form of forms) {
    const sent = await publishing(form)
    try {
      sent.own.watch(sent.ownLink, [id], undefined, { [id]: form })
      sent.own.own(movedRoster)
      sent.own.own(pagedEvent)
      assert.deepEqual(sent.toGateway.map((line) => ({ file: holdsFile(line), notice: notice(line) })), [{ file: false, notice: true }, { file: false, notice: true }],
        `form ${form}: a batch that moves the roster too, and a page that begins past its first entry, go to the gateway's watchers as the notice`)
      assert.equal(sent.toDirect.filter(holdsFile).length, 2, `form ${form}: and to the direct watcher with the file`)
    } finally {
      sent.close()
    }
  }
  console.log("PASS: a batch's roster line, and a page that begins past its first entry, carry no file to the gateway's watchers")

  // The gateway watched none of it while the direct watcher did, then watches it again, saying it relayed up to an
  // update from before (a host that started again, a conversation published again): it's never sent what only the
  // direct watcher was, the file among it, but told to read the conversation again.
  for (const form of forms) {
    const sent = await publishing(WHOLE_LIVE_FORM)
    try {
      sent.own.watch(sent.ownLink, [], {})
      sent.own.own(imageEvent)
      sent.own.own(afterImage)
      assert.ok(sent.toDirect.some(holdsFile), "the direct watcher is carried the file")
      assert.deepEqual(sent.toGateway, [], "while the gateway watches nothing")
      sent.own.watch(sent.ownLink, [id], { [id]: 1 }, { [id]: form })
      assert.ok(sent.toGateway.length > 0, `form ${form}: the gateway is sent what it missed`)
      assert.ok(!sent.toGateway.some(holdsFile), `form ${form}: and no file the direct watcher was sent`)
      assert.ok(sent.toGateway.every(notice), `form ${form}: but the notice to read the conversation again`)
    } finally {
      sent.close()
    }
  }
  console.log("PASS: a gateway that watches again from an older update is never resent what only the direct watcher was sent")

  // The same re-watch, of updates that hold no retained image, as a host that started again sends while only direct
  // watchers have reconnected: what the direct watchers were sent is what the gateway's are, so the gateway's watchers
  // are resent those updates as they are, and read nothing again.
  const plain: BatchEvent = { type: "live-batch", batch: { ...imageEvent.batch, base: undefined }, compact: { ...imageEvent.compact, base: undefined } }
  for (const form of forms) {
    const sent = await publishing(WHOLE_LIVE_FORM)
    try {
      sent.own.watch(sent.ownLink, [], {})
      sent.own.own(plain)
      sent.own.own(plain)
      assert.equal(sent.toDirect.length, 2, "the direct watcher is sent both")
      sent.own.watch(sent.ownLink, [id], { [id]: 1 }, { [id]: form })
      assert.deepEqual(sent.toGateway, sent.toDirect, `form ${form}: the gateway's watchers are resent them as they are, and told to read nothing again`)
    } finally {
      sent.close()
    }
  }
  console.log("PASS: a gateway that watches again from an older update is resent the updates that hold no retained image as they are")

  // Its whole snapshot, read through the host's own method, as the gateway calls it for a viewer, a machine or another
  // device: inline for those that read no file here, published or not, and the file for the person's devices.
  const methods = new HostMethods({ cloudMachine: false, fixtureDesk: false, route: async () => ({ handled: false }),
    presentHistory: (value) => value, breadcrumb() {}, declaring: async () => {}, work: unwatchedWork })
  // SAFETY: only `mako:live-snapshot` runs, against this owner.
  declareConversationMethods(methods, { conversations: { live: owner }, threads: {}, workspaces: {} } as never)
  const snapshotOf = async (client: string, method = "mako:live-snapshot") => {
    const read = SnapshotEntriesSchema.parse(decodeRuntimeValue(await methods.invoke(method, [id], client)))
    return image(read.base.entries)
  }
  assert.deepEqual(await snapshotOf(share), shown(inline), "a viewer's whole snapshot holds the image inline")
  assert.deepEqual(await snapshotOf("app"), fromBatch, "this computer's windows read the file")
  // The whole history with its earlier pages read in, as an older reader asks for it.
  assert.deepEqual(await snapshotOf(share, "mako:live-earlier"), shown(inline), "a viewer's earlier history holds the image inline")
  assert.deepEqual(await snapshotOf("app", "mako:live-earlier"), fromBatch, "and this computer's windows' the file")
  console.log("PASS: a whole snapshot read through its method holds the image inline for a reader that reads no file here")

  // Only the block's own retained file is read, and only for the bytes its name says: a file that reads otherwise, or a
  // page that names a file elsewhere, keeps the reference and gives back nothing.
  assert.ok(retained.source.kind === "file")
  const held = readFileSync(retained.source.path)
  writeFileSync(retained.source.path, Buffer.alloc(held.length, 9))
  try {
    assert.deepEqual(image((await readInlinedBase(merged.base!, (row) => merged.blocks[row])).entries), fromBatch, "a file that reads otherwise stays a reference")
  } finally {
    writeFileSync(retained.source.path, held)
  }
  // Named as a retained file is, in another profile's folder.
  const elsewhere = join(scratch, "elsewhere", "conversations", "assets", basename(retained.source.path))
  mkdirSync(join(scratch, "elsewhere", "conversations", "assets"), { recursive: true })
  copyFileSync(retained.source.path, elsewhere)
  const moved = { ...merged.base!, entries: merged.base!.entries.map((entry) => entry.type === "tool" && entry.id === "call_img"
    ? { ...entry, attachments: entry.attachments!.map((attachment) => ({ ...attachment, source: { kind: "file" as const, path: elsewhere } })) } : entry) }
  assert.equal(call((await readInlinedBase(moved, (row) => merged.blocks[row])).entries)?.attachments?.[0]?.source.kind, "file", "a file the block doesn't hold is never read")
  assert.deepEqual(image((await readInlinedBase(merged.base!, (row) => merged.blocks[row])).entries), shown(inline), "the block's own file is")
  console.log("PASS: a mismatched file or one the block doesn't hold fails closed")

  // A journal moved or restored without its retained files: the record's inline copy stays, here and for every reader.
  const gone = join(scratch, "gone", "conversations", "assets", basename(retained.source.path))
  const lost = blocks.map((entry) => entry.type === "tool" && entry.id === "call_img"
    ? { ...entry, attachments: [{ ...retained, source: { kind: "file" as const, path: gone } }] } : entry)
  assert.deepEqual(image(mergedBase(page(), lost, covered, 0).base.entries), shown(inline), "a retained file that isn't here leaves the record's copy")
  assert.equal(retainedPreview(record[1]!, lost[1]), record[1], "the record's call stays as it is")
  assert.deepEqual(image([retainedPreview(record[1]!, blocks[1])]), fromBatch, "and takes the file where it is here")
  console.log("PASS: a merge keeps the record's inline copy where the retained file isn't on this computer")

  // Each merge reads the record afresh, and each page a shared page's viewer reads gives the file's bytes again: the
  // image is hashed once for each, not at every refresh or page.
  const reread = (): ThreadPage => ({ ...page(), entries: structuredClone(record) })
  assert.equal(await hashed(() => void mergedBase(reread(), blocks, covered, 0)), 1, "a merge finds the record's copy is the file's bytes")
  assert.equal(await hashed(() => assert.deepEqual(image(mergedBase(reread(), blocks, covered, 0).base.entries), fromBatch)), 0,
    "and a merge of the record read again finds it where it was, without hashing it again")
  const other = Buffer.concat([bytes, Buffer.alloc(3, 1)]).toString("base64")
  const changed = (): ThreadPage => ({ ...page(), entries: record.map((entry) => entry.type === "tool" && entry.id === "call_img"
    ? { ...entry, attachments: [{ ...inline, source: { kind: "inline" as const, data: other } }] } : entry) })
  assert.equal(await hashed(() => assert.equal(call(mergedBase(changed(), blocks, covered, 0).base.entries)?.attachments?.[0]?.source.kind, "inline")), 1,
    "a copy that differs where the record held it is hashed again, and keeps its bytes")
  await read(share)
  assert.equal(await hashed(async () => assert.deepEqual(await read(share), { page: "left out", opened: shown(inline) })), 0,
    "a shared page's viewer reading the image again is given the file's bytes without their hash taken again")
  console.log("PASS: each covered image is hashed once, not at each merge or page")

  // The record says the words after the call otherwise than the stream did: a later page beginning at the call pairs
  // nothing before the words that differ, and holds the image as the whole does, from the same call's live block.
  const reworded = record.map((entry) => entry.type === "text" && entry.id === "@180" ? { ...entry, text: "Done image, and more." } : entry)
  const rewordedPage = (start: number): ThreadPage => ({ ...page(), entries: reworded.slice(start), start, hasEarlier: start > 0 })
  for (const start of [0, 1])
    assert.deepEqual(image(mergedBase(rewordedPage(start), blocks, covered, 0).base.entries), fromBatch, `words said otherwise after the call: a page from ${start} holds the retained file`)
  console.log("PASS: a later page that leaves the call unpaired holds the retained file as the whole does")

  // A view that holds the call as a preview reads it again from the record when its row opens: the record's inline
  // copy, which still opens as the page showed it, and still named by the live block it merged with (its place, and
  // its live id where the record names the call otherwise).
  const base = merged.base!
  const preview = base.entries.map((entry) => entry.type === "tool" && entry.id === "call_img" ? { ...entry, attachments: [], attachmentsOmitted: 1, liveId: "ses_1:call_img", reply: 1 } : entry)
  const rereads = new LiveHistoryReader(async () => page(), async (_, entryId) => record.find((entry) => entry.id === entryId) ?? null)
  const previewed = async () => ({ ...merged, base: { ...base, entries: preview } })
  const opened = (client: string) => withHostClient(client, async () => {
    const first = await readHistoryParts<LiveSnapshot>({ kind: "snapshot" }, (part) => rereads.read(id, part, previewed))
    const entry = await readHistoryParts<Entry>({ kind: "detail", token: first.history!.token, at: { kind: "base", id: "call_img" } }, (part) => rereads.read(id, part, previewed))
    return { block: entry.block, liveId: entry.type === "tool" ? entry.liveId : undefined, reply: entry.type === "tool" ? entry.reply : undefined, image: entry.type === "tool" ? shown(entry.attachments?.[0]) : undefined }
  })
  const block = base.entries.find((entry) => entry.id === "call_img")?.block
  assert.equal(block, 1, "the merge stamps the call with its live block")
  assert.deepEqual(await opened("gateway:desktop:other-device"), { block, liveId: "ses_1:call_img", reply: 1, image: fromBatch }, "a reread row keeps its file and its names")
  assert.deepEqual(await opened(share), { block, liveId: "ses_1:call_img", reply: 1, image: shown(inline) }, "and opens inline for a shared page's viewer")
  console.log("PASS: a row read again from the record opens with the page's source and keeps the place it merged with")

  // A watcher that drew the image from a batch, and never paged it, loads it: the merge says which row holds it.
  assert.ok(retained.source.kind === "file")
  assert.equal(owner.toolImage(id, retained.source.path), "image/png", "an image older than the newest page loads from its row")
  console.log("PASS: an image a batch carried loads on the watcher however old its row")

  // The owner's host lets the conversation go from memory, and the merge with it: a watcher that drew the image from a
  // batch still loads it.
  await owner.stop()
  const later = new LiveConversations({ root, appPath: root, driver: () => undefined, emit: () => {}, history: async (at) => (at === path ? page() : null) })
  try {
    assert.equal(later.held(id), undefined, "nothing holds the conversation")
    assert.equal(await later.retainedToolImage(id, retained.source.path), "image/png", "an image a batch carried loads once the owner let it go")
    assert.equal(await later.retainedToolImage(id, join(root, "assets", `${"0".repeat(64)}-image`)), undefined, "one the conversation never held doesn't")
  } finally {
    await later.stop()
  }
  console.log("PASS: an image a batch carried loads after the owner let the conversation go")

  // A journal that keeps its own copy of the history (here, while its session doesn't hold a turn Mako began) keeps the
  // record's bytes of each image whole: a journal restored without its assets still shows it. Read in while the file
  // is here, it holds the file again, and its row isn't written again for that.
  assert.ok(retained.source.kind === "file")
  const retainedFile = retained.source.path
  const keeping = new LiveJournal(root, id)
  const before = keeping.read()!
  const turned: LiveSnapshot = { ...merged, revision: before.revision + 1, blocks: [...merged.blocks, { type: "user", requestId: "r3", text: "One more", stream: frames(9_000, 9_100) }] }
  assert.ok(storedBase(turned), "the journal keeps its own copy of the history")
  keeping.commit(turned)
  await keeping.close()
  const rows = new DatabaseSync(join(root, `${id}.sqlite`), { readOnly: true })
  const kept = z.object({ value: z.string() }).array().parse(rows.prepare("SELECT value FROM base_entries").all())
  rows.close()
  assert.deepEqual(image(kept.map(({ value }) => EntrySchema.parse(JSON.parse(value)))), shown(inline), "its row holds the record's inline copy")
  const reading = new LiveJournal(root, id)
  const readIn = reading.read()!
  assert.deepEqual(image(readIn.base?.entries), fromBatch, "read in, it holds the retained file")
  const paged = [...readIn.base!.entries]
  reading.pageBase(paged, 0, paged.length, Infinity, 0)
  assert.deepEqual(image(paged), fromBatch, "and still does once its history is paged")
  const opens: string[] = []
  const realOpen = fs.openSync
  fs.openSync = (file, ...rest) => {
    opens.push(String(file))
    return realOpen(file, ...rest)
  }
  syncBuiltinESMExports()
  try {
    // A later page of the same entries, as a refresh that changed nothing of them leaves it.
    reading.commit({ ...readIn, revision: readIn.revision + 1, base: { ...readIn.base!, entries: [...readIn.base!.entries] } }, readIn)
  } finally {
    fs.openSync = realOpen
    syncBuiltinESMExports()
  }
  // Its paged entries hold its rows open until they are collected, so its close settles only then.
  void reading.close()
  assert.deepEqual(opens.filter((file) => file === retainedFile), [], "and the next commit doesn't write its row again")
  const away = `${retainedFile}.away`
  renameSync(retainedFile, away)
  try {
    const restored = new LiveJournal(root, id)
    assert.deepEqual(image(restored.read()?.base?.entries), shown(inline), "restored without its assets, it shows the record's bytes")
    await restored.close()
  } finally {
    renameSync(away, retainedFile)
  }
  console.log("PASS: a journal that keeps its own history keeps the record's copy of an image whole")
} finally {
  viewer.close?.()
  direct.close()
  served.close()
  link.close()
  await owner.stop()
  rmSync(scratch, { recursive: true, force: true })
}
