import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ViewCache } from "../dist/view-cache.js"
import { ZstdFrames } from "../dist/zstd-frames.js"
import { entryChars } from "../dist/format.js"

/**
 * A continued view keeps its earlier entries in the files they were written to (`ViewMeta.parts`) and writes only
 * what changed. Whatever the continuations change, early or late, it reads as one view holding what a whole decode
 * would; it stays a handful of files; a reader of an earlier view keeps reading that one; and its parts go with it.
 */
const root = await mkdtemp(join(tmpdir(), "mako-view-parts-"))
let seed = 7
const random = (below) => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed % below
}
/** Mostly what the person said, now and then a record the decoder couldn't read. */
const entry = (id, text = randomBytes(600 + random(1200)).toString("base64")) => random(9) === 0
  ? { type: "unread", kind: "fixture", reason: "unknown", raw: text, ...(id ? { id } : {}) }
  : { type: "user", ...(id ? { id } : {}), text }
const edited = (one) => one.type === "user" ? { ...one, text: `${one.text}!` } : { ...one, raw: `${one.raw}!` }
const resume = (at) => ({ byte: 0, entry: at, seal: { identity: "", from: 0, to: 0, sha256: "" } })
const chars = (entries) => entries.reduce((sum, one) => sum + entryChars(one), 0)
const filesIn = async (folder) => (await readdir(folder)).filter((name) => name.endsWith(".db"))

try {
  const folder = join(root, "views")
  const path = join(root, "session.jsonl")
  const cache = new ViewCache(folder, () => "build")
  const ref = { harness: "fixture", nativeId: "one", path, bytes: 1, mtimeMs: 1 }
  let entries = Array.from({ length: 600 }, (_, index) => entry(`e${index}`))
  let bytes = 1
  let named = entries.length
  await cache.write(path, { bytes, mtimeMs: 1 }, { ref, entries, resume: resume(entries.length - 5) }, 50)
  const frames = new ZstdFrames()

  const check = async (view, expected, why) => {
    assert.equal(view.total, expected.length, why)
    assert.equal(view.chars, chars(expected), `${why}: its characters`)
    assert.deepEqual(view.entries(), expected, why)
    for (let probe = 0; probe < 5; probe++) {
      const index = random(expected.length)
      assert.deepEqual(view.at(index), expected[index], `${why}: the entry at ${index}`)
      if (expected[index].id) assert.deepEqual(view.entry(expected[index].id), expected[index], `${why}: the entry ${expected[index].id}`)
      const end = 1 + random(expected.length)
      const page = view.page(end, 50, {})
      assert.deepEqual(page.entries, expected.slice(page.start, end), `${why}: a page`)
      const json = await view.json(page.start, end, frames)
      assert.deepEqual(json.map((line) => JSON.parse(Buffer.from(line).toString("utf8"))), expected.slice(page.start, end), `${why}: its JSON`)
    }
    const sized = view.page(expected.length, 200, { maxChars: 20_000 })
    assert.deepEqual(sized.entries, expected.slice(sized.start), `${why}: a page by size`)
    assert.ok(sized.entries.length < 200 && sized.entries.length > 0, `${why}: which the size cut`)
    assert.deepEqual(view.unreadEntries(), expected.filter((one) => one.type === "unread"), `${why}: what it couldn't read`)
    assert.equal(view.entry("nobody"), null)
    assert.equal(view.holdsBefore([expected[0]], 1), Boolean(expected[0].id), `${why}: the first entry is held before the second`)
  }

  /** Continues the view to `next`, decoding again from `point`. */
  const grow = async (next, point, why) => {
    bytes += 1
    const view = await cache.continued(path, { bytes, mtimeMs: 1 }, async (from) => ({ ref, entries: next.slice(from.entry), resume: resume(point) }))
    assert.ok(view, why)
    await check(view, next, why)
    entries = next
    return view
  }

  // A long turn, then many: entries added, the last one growing, one changed far back, fewer entries.
  let earlier
  let earlierEntries
  let release
  // Where the next decode starts again: a continuation reads from there on, so only entries from there can change.
  let at = entries.length - 5
  for (let step = 0; step < 300; step++) {
    const kind = random(10)
    let next
    if (kind < 6) next = [...entries, ...Array.from({ length: 1 + random(3) }, () => entry(`e${named++}`))]
    else if (kind < 8) next = [...entries.slice(0, -1), edited(entries.at(-1))]
    else if (kind < 9) {
      const changed = at + random(entries.length - at)
      next = entries.map((one, index) => index === changed ? edited(one) : one)
    } else next = entries.slice(0, Math.max(at, entries.length - 1 - random(3)))
    // Mostly the turn in progress, now and then one far back, in an earlier file.
    const point = random(8) === 0 ? random(next.length) : Math.max(0, next.length - 1 - random(6))
    const view = await grow(next, point, `step ${step}`)
    at = point
    if (step === 40) {
      earlier = view
      earlierEntries = next
      release = earlier.retain()
    }
    assert.ok((await filesIn(folder)).length <= 8, `step ${step}: a view stays a handful of files (${(await filesIn(folder)).length})`)
  }
  await check(earlier, earlierEntries, "a reader of an earlier view reads it as it was")
  release()
  console.log("PASS: a view continued 300 times reads as a whole decode would, in a handful of files")

  // Its parts weigh in its size, and go with it.
  const stats = await cache.stats()
  const sizes = await Promise.all((await filesIn(folder)).map(async (name) => (await stat(join(folder, name))).size))
  assert.equal(stats.views, 1)
  assert.equal(stats.bytes, sizes.reduce((sum, size) => sum + size, 0), "a view weighs its parts")
  assert.ok((await filesIn(folder)).some((name) => name.endsWith(".part.db")), "the view has parts")
  const listed = await cache.list()
  assert.equal(listed[0].size, stats.bytes)

  // A whole decode written in its place takes its parts.
  bytes += 1
  await cache.write(path, { bytes, mtimeMs: 1 }, { ref, entries, resume: resume(entries.length - 5) }, 50)
  assert.deepEqual((await filesIn(folder)).filter((name) => name.endsWith(".part.db")), [], "a view written whole has no parts left")
  await check(await cache.view(path, { bytes, mtimeMs: 1 }), entries, "the view written whole")
  console.log("PASS: a view written whole takes its parts")

  // A view whose part is gone isn't read: it's decoded and written again.
  for (let step = 0; step < 3; step++) await grow([...entries, entry(`e${named++}`)], entries.length - 1, `again ${step}`)
  const part = (await filesIn(folder)).find((name) => name.endsWith(".part.db"))
  assert.ok(part)
  const other = new ViewCache(folder, () => "build")
  await rm(join(folder, part))
  assert.equal(await other.view(path, { bytes, mtimeMs: 1 }), null, "a view missing a part isn't read")
  other.close()
  console.log("PASS: a view missing a part is decoded again")

  // Removing a view removes its parts.
  await cache.remove(path)
  assert.deepEqual(await filesIn(folder), [], "removed with its parts")

  // Eviction takes a view with its parts.
  const small = new ViewCache(join(root, "small"), () => "build", 3 * 1024 * 1024)
  const big = (name) => Array.from({ length: 1000 }, (_, index) => ({ type: "user", id: `${name}${index}`, text: randomBytes(1500).toString("base64") }))
  const first = big("a")
  await small.write("/a", { bytes: 1, mtimeMs: 1 }, { ref: { ...ref, path: "/a" }, entries: first, resume: resume(990) }, 50)
  for (let grown = 2; grown < 6; grown++) {
    first.push({ type: "user", id: `a-${grown}`, text: "more" })
    assert.ok(await small.continued("/a", { bytes: grown, mtimeMs: 1 }, async (from) => ({ ref, entries: first.slice(from.entry), resume: resume(first.length - 2) })))
  }
  assert.ok((await filesIn(join(root, "small"))).some((name) => name.endsWith(".part.db")))
  await utimes(join(root, "small", (await filesIn(join(root, "small"))).find((name) => name.endsWith(".view.db"))), 1, 1)
  await small.write("/b", { bytes: 1, mtimeMs: 1 }, { ref: { ...ref, path: "/b" }, entries: big("b") }, 50)
  const left = await filesIn(join(root, "small"))
  assert.equal(left.length, 1, `the view used longest ago went with its parts: ${left}`)
  small.close()
  console.log("PASS: eviction takes a view with its parts")

  // A part no view names goes once it has settled; a new one stays, as another process can be about to name it.
  const loose = join(root, "loose")
  const sweeper = new ViewCache(loose, () => "build")
  await sweeper.write("/c", { bytes: 1, mtimeMs: 1 }, { ref: { ...ref, path: "/c" }, entries: big("c") }, 50)
  await writeFile(join(loose, `${"f".repeat(40)}.old.part.db`), "x")
  await utimes(join(loose, `${"f".repeat(40)}.old.part.db`), 1, 1)
  await writeFile(join(loose, `${"f".repeat(40)}.new.part.db`), "x")
  await sweeper.stats()
  assert.deepEqual((await filesIn(loose)).filter((name) => name.endsWith(".part.db")), [`${"f".repeat(40)}.new.part.db`])
  sweeper.close()
  console.log("PASS: a part no view names goes once it has settled")
  cache.close()
  // Checked once the cache is closed: a Windows reader's snapshot is a temporary of its own while it's open.
  assert.deepEqual((await readdir(folder)).filter((name) => name.endsWith(".tmp")), [], "no temporary is left")
} finally {
  await rm(root, { recursive: true, force: true })
}
