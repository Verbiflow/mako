import assert from "node:assert/strict"
import { mock } from "node:test"
import { historyPage, HistoryVersions, PAGE_CHARS } from "@mako/host/contracts/history-pages"
import { readHistoryParts } from "@mako/host/contracts/live-history"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { JsonValue } from "@mako/host/contracts/json"
import type { Entry } from "@mako/sessions/entries"
import { auditSnapshot } from "./performance-audit-fixtures.ts"

const versions = new HistoryVersions()
function page(blocks: Entry[], entries: Entry[] = []) {
  const source = auditSnapshot(0)
  source.blocks = blocks
  source.base = { ref: { harness: "fixture", nativeId: "fixture", path: "/fixture" }, start: 0, total: entries.length, hasEarlier: false, entries }
  return historyPage("fixture", source, { blocks: blocks.length, base: entries.length }, versions)
}

// A page at the exact limit includes the older entry, even across the live/saved boundary.
const older: Entry = { type: "user", text: 'a\n"\\\b\f\t\r\u0000\ud800😀東京', at: undefined }
for (const extra of [-1, 0, 1]) {
  const last: Entry = { type: "text", text: "x".repeat(16_383) + "😀\udfff" }
  last.text += "x".repeat(PAGE_CHARS + extra - JSON.stringify(last).length - JSON.stringify(older).length)
  assert.equal(page([older, last]).blocks.length, extra > 0 ? 1 : 2)
  assert.equal(page([last], [older]).base?.entries.length, extra > 0 ? 0 : 1)
  assert.equal(page([], [older, last]).base?.entries.length, extra > 0 ? 1 : 2)
}

// Compare the preview boundary with the native encoder, including escaped keys, array
// punctuation and the null placeholder for absent attachments.
for (const extra of [-1, 0, 1]) {
  const detail = { type: "diff" as const, path: "file", oldText: null, newText: "\n\ud800😀" }
  detail.newText += "x".repeat(2048 + extra - JSON.stringify([[detail], null]).length)
  const tool: Entry = { type: "tool", id: "tool", details: [detail] }
  const raw = { ['"\n\\']: [null, true, false, -0, 1e-7], text: "" }
  raw.text = "x".repeat(2048 + extra - JSON.stringify(raw).length)
  const result = page([tool], [{ type: "unread", kind: "fixture", reason: "unknown", raw }])
  const live = result.blocks[0]
  const saved = result.base?.entries[0]
  assert.ok(live?.type === "tool" && saved?.type === "unread")
  assert.equal(Boolean(live.historyRest), extra > 0)
  assert.equal(Boolean(saved.rawOmitted), extra > 0)
}

// Empty arrays nested 1,024 deep fill the preview exactly. Stop descending when
// the brackets alone exceed the budget, even when the remainder is far deeper.
for (const depth of [1024, 1025, 20_000]) {
  let nested: JsonValue = []
  for (let i = 1; i < depth; i++) nested = [nested]
  const saved: Entry | undefined = page([], [{ type: "unread", kind: "nested", reason: "unknown", raw: nested }]).base?.entries[0]
  assert.ok(saved?.type === "unread")
  assert.equal(Boolean(saved.rawOmitted), depth > 1024)
}

const big = '😀\n"\\'.repeat(100_000)
const text: Entry = { type: "text", text: big }
const diff: Entry = { type: "tool", id: "diff", details: [{ type: "diff", path: "file", oldText: null, newText: big }] }
const unread: Entry = { type: "unread", kind: "unknown", reason: "unknown", raw: { body: big } }
const stringify = mock.method(JSON, "stringify")
try {
  const first = page([older, text])
  assert.deepEqual(first.blocks, [text])
  assert.equal(first.history.before?.blocks, 1)
  assert.deepEqual(page([], [older, text]).base?.entries, [text])
  const preview = page([diff], [unread])
  assert.ok(preview.blocks[0]?.type === "tool" && preview.blocks[0].historyRest && !preview.blocks[0].details)
  const saved = preview.base?.entries[0]
  assert.ok(saved?.type === "unread" && saved.rawOmitted && !saved.raw)
  assert.ok(stringify.mock.calls.every(call => (call.result?.length ?? 0) <= PAGE_CHARS), "page sizing encoded an oversized value in full")
} finally {
  stringify.mock.restore()
}
const source = auditSnapshot(0)
source.blocks = [diff]
const reader = new LiveHistoryReader()
const token = reader.capture(source).history!.token
const full = await readHistoryParts<Entry>({ kind: "detail", token, at: { kind: "live", index: 0 } },
  input => reader.read(source.session.id, input, async () => source))
assert.ok(full.type === "tool")
assert.deepEqual(full.details, diff.details)
console.log("History sizing preserves exact boundaries and avoids encoding oversized entries")
