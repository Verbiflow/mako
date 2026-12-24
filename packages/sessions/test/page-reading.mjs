import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, stat, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ViewCache } from "../dist/view-cache.js"
import { ClaudeProvider } from "../dist/providers/claude.js"
import { SessionCatalog } from "../dist/catalog.js"
import { parseDaemonRequest, parseDaemonResponse } from "../dist/daemon-wire.js"

// A page names the decode it was read from, and how many of its first entries are an earlier decode's, entry for entry
// (`ThreadPage.reading`): a reader that holds that decode's entries then reads only the pages after them. A view
// continued from its last turn keeps the first entries it held, so it knows; a record that shrank is decoded whole and
// names no earlier decode, nor does a decode more than `LINEAGE` continuations back.

const root = await mkdtemp(join(tmpdir(), "mako-page-reading-"))
const folder = join(root, ".claude", "projects", "-work-app")
await mkdir(folder, { recursive: true })
const path = join(folder, "4f6c1d2e-0000-4000-8000-0000000000bb.jsonl")
const provider = new ClaudeProvider(root)
let second = 0
const at = () => new Date(Date.UTC(2026, 11, 24, 1, 0, 0) + second++ * 1000).toISOString()
const base = (uuid, parentUuid) => ({ uuid, parentUuid, timestamp: at(), sessionId: "4f6c1d2e-0000-4000-8000-0000000000bb", cwd: "/work/app", version: "2.1.330" })
/** Turn `turn` as Claude Code writes it: a prompt, a call and its result, then the answer. */
const turn = (turn) => [
  { type: "user", ...base(`u${turn}`, turn ? `a${turn - 1}` : undefined), message: { role: "user", content: `Turn ${turn}: check the tree.` } },
  { type: "assistant", ...base(`c${turn}`, `u${turn}`), requestId: `req_${turn}`, message: { id: `msg_${turn}`, role: "assistant", model: "claude-model", content: [{ type: "tool_use", id: `toolu_${turn}`, name: "Read", input: { file_path: `/work/app/f${turn}.ts` } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: "user", ...base(`r${turn}`, `c${turn}`), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${turn}`, content: `contents of f${turn}\n`.repeat(5) }] } },
  { type: "assistant", ...base(`a${turn}`, `r${turn}`), requestId: `req_${turn}b`, message: { id: `msg_${turn}b`, role: "assistant", model: "claude-model", content: [{ type: "text", text: `Turn ${turn} is fine.` }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } },
].map((row) => `${JSON.stringify(row)}\n`).join("")
const turns = (from, to) => Array.from({ length: to - from }, (_, index) => turn(from + index)).join("")
const stampOf = async () => {
  const info = await stat(path)
  return { bytes: info.size, mtimeMs: info.mtimeMs }
}
/** Entries as plain values, whatever order a reader wrote their fields in. */
const json = (entries) => JSON.parse(JSON.stringify(entries))

try {
  const views = new ViewCache(join(root, "views"), () => "t-1")
  await writeFile(path, turns(0, 10))
  const read = await provider.read(path)
  await views.write(path, await stampOf(), read, 50)
  const first = await views.view(path, await stampOf())
  assert.ok(first?.reading, "a decode written whole is named")
  assert.equal(first.unchangedSince(first.reading), first.total, "a decode holds all of its own entries")
  assert.equal(first.unchangedSince("another"), undefined, "and says nothing of a decode it never went on from")

  /** The view continued once the record grew by `more`, checked against a whole decode of the record. */
  const grow = async (more) => {
    await appendFile(path, more)
    const view = await views.continued(path, await stampOf(), (from, after) => provider.readFrom(path, from, after))
    assert.ok(view, "a record that grew continues its view")
    assert.deepEqual(json(view.entries()), json((await provider.read(path)).entries), "a continued view holds what a whole decode does")
    return view
  }
  const second = await grow(turns(10, 14))
  assert.notEqual(second.reading, first.reading, "a continuation is a decode of its own")
  const kept = second.unchangedSince(first.reading)
  assert.ok(kept !== undefined && kept > 0 && kept <= first.total, `the continued view knows how much of the first it kept (${kept} of ${first.total})`)
  assert.ok(kept >= first.resume.entry, "at least the entries before the point its decode started again from")
  assert.deepEqual(json(second.entries().slice(0, kept)), json(first.entries().slice(0, kept)), "and those entries are the first decode's, entry for entry")

  const third = await grow(turns(14, 15))
  const keptSecond = third.unchangedSince(second.reading)
  assert.ok(keptSecond !== undefined && keptSecond <= second.total)
  assert.equal(third.unchangedSince(first.reading), Math.min(kept, keptSecond), "a decode further back keeps the fewest any continuation since kept")
  assert.deepEqual(json(third.entries().slice(0, keptSecond)), json(second.entries().slice(0, keptSecond)))

  // Rewound: the record shrank, so it can't be continued, and its whole decode names no decode before it.
  await truncate(path, Buffer.byteLength(turns(0, 12)))
  assert.equal(await views.continued(path, await stampOf(), (from, after) => provider.readFrom(path, from, after)), null, "a record that shrank is decoded whole")
  await views.write(path, await stampOf(), await provider.read(path), 50)
  const rewound = await views.view(path, await stampOf())
  for (const earlier of [first, second, third]) assert.equal(rewound.unchangedSince(earlier.reading), undefined, "a whole decode keeps nothing it can vouch for")

  // Past `LINEAGE` continuations, the oldest is no longer named.
  let latest = rewound
  for (let index = 0; index < 17; index++) latest = await grow(turn(100 + index))
  assert.equal(latest.unchangedSince(rewound.reading), undefined, "a decode more continuations back than it names reads whole")
  assert.ok(latest.unchangedSince(latest.reading) === latest.total)

  // The catalog answers a page with its decode's name only when asked, and with what an earlier one still holds.
  const catalog = new SessionCatalog([provider], { cachePath: join(root, "cache.json"), viewsPath: join(root, "catalog-views") })
  await catalog.scan()
  assert.equal((await catalog.page(path)).reading, undefined, "a page not asked for its decode names none")
  const named = await catalog.page(path, undefined, 100, { reading: {} })
  assert.ok(named.reading?.id && named.reading.unchanged === undefined, "asked, a page names its decode")
  const again = await catalog.page(path, undefined, 100, { reading: { since: named.reading.id } })
  assert.deepEqual(again.reading, { id: named.reading.id, unchanged: named.total }, "an unchanged record's page is the same decode, all of it unchanged")

  // Across the catalog daemon's wire, both ways.
  const asked = parseDaemonRequest(JSON.stringify({ id: 1, op: "page", path, reading: true, since: named.reading.id }))
  assert.equal(asked?.reading, true)
  assert.equal(asked?.since, named.reading.id)
  assert.equal(parseDaemonRequest(JSON.stringify({ id: 1, op: "page", path })).reading, undefined, "a request that doesn't ask names nothing")
  const answered = parseDaemonResponse(JSON.parse(JSON.stringify({ id: 1, ok: true, result: again })), { kind: "page" })
  assert.deepEqual(answered?.result.reading, again.reading, "a page's decode crosses the wire")
  await catalog.stop()
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("page reading: a continued view vouches for the entries it kept; a rewound or whole decode, and one too far back, for none")
