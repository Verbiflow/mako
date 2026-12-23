import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { ViewCache } from "../dist/view-cache.js"

// A view continued as its session grows holds what a whole decode would, whichever of the turn's entries changed, and
// writes only from the first that did, into a file of its own: the files before it stay as they are. A reader of the
// view before keeps reading that one.
const root = await mkdtemp(join(tmpdir(), "mako-view-continued-"))
try {
  const path = join(root, "session.jsonl")
  const cache = new ViewCache(join(root, "views"), () => "build")
  const ref = { harness: "fixture", nativeId: "one", path, bytes: 1, mtimeMs: 1 }
  const entry = (id, text = randomBytes(3000).toString("base64")) => ({ type: "user", ...(id ? { id } : {}), text })
  let entries = Array.from({ length: 400 }, (_, index) => entry(`e${index}`))
  let bytes = 1000
  const resume = (at) => ({ byte: 0, entry: at, seal: { identity: "", from: 0, to: 0, sha256: "" } })
  const point = 390
  await cache.write(path, { bytes, mtimeMs: 1 }, { ref, entries, resume: resume(point) }, 50)

  const views = join(root, "views")
  const head = async () => join(views, (await readdir(views)).find((name) => name.endsWith(".view.db")))
  /** The rows the view's files hold in the runs its meta gives each, in order. */
  const rowsOf = async () => {
    const file = await head()
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const meta = JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'view'").get().value)
      const runs = [...(meta.parts ?? []).map((part) => ({ file: join(views, part.file), from: part.from, to: part.to })), { file, from: meta.parts?.at(-1)?.to ?? 0, to: meta.total }]
      return runs.flatMap((run) => {
        const part = new DatabaseSync(run.file, { readOnly: true })
        try {
          return part.prepare("SELECT seq, id, body FROM entries WHERE seq >= ? AND seq < ? ORDER BY seq").all(run.from, run.to)
        } finally {
          part.close()
        }
      })
    } finally {
      db.close()
    }
  }
  const grow = async (next, why) => {
    const before = await cache.view(path, { bytes, mtimeMs: 1 })
    const was = before.entries()
    bytes += 100
    const stamp = { bytes, mtimeMs: 1 }
    const view = await cache.continued(path, stamp, async (from) => ({ ref, entries: next.slice(from.entry), resume: resume(point) }))
    assert.ok(view, why)
    assert.deepEqual(view.entries(), next, why)
    assert.equal(view.total, next.length, why)
    assert.equal(view.chars, next.reduce((sum, { text }) => sum + text.length, 0), `${why}: the characters it says it holds`)
    assert.deepEqual(before.entries(), was, `${why}: the view before reads as it did`)
    entries = next
  }

  await grow([...entries, entry("new")], "an entry more")
  await grow([...entries.slice(0, -1), entry("new", `${entries.at(-1).text}grown`)], "the last entry grew")
  await grow([...entries.slice(0, 395), entry("e395", "changed"), ...entries.slice(396)], "one in the middle changed")
  await grow(entries.slice(0, 393), "fewer entries")
  await grow([...entries, entry(undefined), entry(undefined)], "entries without an id")
  await grow([...entries, entry("last")], "and one after them")
  await grow(entries, "nothing but the stamp")
  assert.deepEqual((await rowsOf()).map((row) => row.seq), entries.map((_, index) => index), "the files hold each entry once, in order")
  const sizes = await Promise.all((await readdir(views)).filter((name) => name.endsWith(".db")).map(async (name) => (await stat(join(views, name))).size))
  assert.ok(Math.max(...sizes) > 1024 * 1024, "the view is large enough that copying it would show")
  assert.ok((await stat(await head())).size < 256 * 1024, "a continuation writes what changed, not the view again")

  // An id again within the turn is kept unnamed, whether the first is held already or written now.
  bytes += 100
  const twice = [...entries, entry("last", "again")]
  const view = await cache.continued(path, { bytes, mtimeMs: 1 }, async (from) => ({ ref, entries: twice.slice(from.entry), resume: resume(point) }))
  assert.equal(view.total, twice.length)
  assert.deepEqual((await rowsOf()).slice(-2).map((row) => row.id), ["last", null])
  cache.close()
  // Checked once the cache is closed: a Windows reader's snapshot is a temporary of its own while it's open.
  assert.deepEqual((await readdir(join(root, "views"))).filter((name) => name.endsWith(".tmp")), [], "no temporary is left")
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("view-continued: ok")
