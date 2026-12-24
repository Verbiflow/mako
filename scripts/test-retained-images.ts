import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadPage } from "@mako/sessions"
import type { AttachmentContent } from "@mako/sessions"
import type { Entry, RecordRef } from "@mako/sessions/entries"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { withHostClient } from "@mako/host/base/host-client"
import type { LiveBatch, LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { readHistoryParts, type LiveHistoryPage } from "@mako/host/contracts/live-history"
import { PAGE_ITEMS } from "@mako/host/contracts/history-pages"
import { LiveAssets } from "@mako/host/conversations/live-assets"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { LiveJournal } from "@mako/host/conversations/live-journal"

// An image a tool viewed streams as a file Mako retains (`LiveAssets`); the turn's record holds the same bytes inline.
// Once the record covers the turn, every reading on the person's devices holds the retained file: what a batch carries,
// what a page read by another of their devices holds, and what this computer's windows read. A shared page's viewer,
// which reads no file of this computer, is shown the record's bytes inline, as it always was.

const harness = "codex"
const path = "/tmp/rollout-retained.jsonl"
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
const owner = new LiveConversations({
  root, appPath: root, driver: () => undefined,
  emit: (event) => { if (event.type === "live-batch") batches.push(event.batch) },
  history: async (at) => (at === path ? page() : null),
})
const reader = new LiveHistoryReader()
/** An attachment as a desk loads it: its name and type, and its file or the hash of its inline bytes. */
const shown = (attachment: AttachmentContent | undefined) => {
  if (!attachment) return undefined
  const { name, mimeType, source } = attachment
  return { name, mimeType, ...source.kind === "inline" ? { inline: createHash("sha256").update(source.data).digest("hex") } : { source } }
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
  assert.deepEqual(await read("gateway:web:share-0123456789abcdef"), { page: "left out", opened: shown(inline) }, "a shared page's viewer reads the image inline")
  const { inlinedBase } = await import("@mako/host/conversations/stream-merging")
  assert.deepEqual(image(inlinedBase(merged.base!, (row) => merged.blocks[row]).entries), shown(inline), "so does its whole snapshot")
  console.log("PASS: a shared page's viewer is shown the record's inline copy")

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
  assert.deepEqual(await opened("gateway:web:share-0123456789abcdef"), { block, liveId: "ses_1:call_img", reply: 1, image: shown(inline) }, "and opens inline for a shared page's viewer")
  console.log("PASS: a row read again from the record opens with the page's source and keeps the place it merged with")

  // A watcher that drew the image from a batch, and never paged it, loads it: the merge says which row holds it.
  assert.ok(retained.source.kind === "file")
  assert.equal(owner.toolImage(id, retained.source.path), "image/png", "an image older than the newest page loads from its row")
  console.log("PASS: an image a batch carried loads on the watcher however old its row")
} finally {
  await owner.stop()
  rmSync(scratch, { recursive: true, force: true })
}
