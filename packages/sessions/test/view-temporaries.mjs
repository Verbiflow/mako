import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ViewCache } from "../dist/view-cache.js"

/**
 * A view is written to a temporary and renamed into place. A process stopped while writing one leaves the temporary
 * and what SQLite wrote beside it; the sweep of the views folder takes both once they're a minute old, and never one
 * being written now.
 */
const root = await mkdtemp(join(tmpdir(), "mako-view-temporaries-"))
try {
  const folder = join(root, "views")
  await mkdir(folder)
  const view = "0123456789abcdef0123456789abcdef01234567.view.db"
  const old = [`${view}.1.tmp`, `${view}.1.tmp-journal`, `${view}.2.tmp-wal`, `${view}.2.tmp-shm`]
  const fresh = `${view}.3.tmp-journal`
  for (const name of [...old, fresh]) await writeFile(join(folder, name), "x")
  for (const name of old) await utimes(join(folder, name), 1, 1)
  await writeFile(join(folder, "unread.sqlite-wal"), "x")
  await utimes(join(folder, "unread.sqlite-wal"), 1, 1)

  const cache = new ViewCache(folder, () => "build")
  assert.deepEqual(await cache.stats(), { views: 0, bytes: 0 })
  assert.deepEqual((await readdir(folder)).sort(), [fresh, "unread.sqlite-wal"].sort(), "old temporaries and their journals go; one being written and other files stay")
  console.log("View temporaries: a stopped write's temporary and its journal are swept")
} finally {
  await rm(root, { recursive: true, force: true })
}
