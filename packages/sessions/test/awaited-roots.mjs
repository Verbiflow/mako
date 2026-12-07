import assert from "node:assert/strict"
import fs from "node:fs"
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Every file event a watch the catalog makes delivers to it: a wake of its thread, heard or ignored.
let heard = 0
const watchFiles = fs.watch
fs.watch = function watch(...args) {
  const watcher = watchFiles.apply(this, args)
  watcher.on("change", () => { heard += 1 })
  return watcher
}
syncBuiltinESMExports()
const { SessionCatalog } = await import("../dist/catalog.js")

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-awaited-roots-")))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (!check()) {
    assert.ok(Date.now() < deadline, what)
    await sleep(20)
  }
}
const provider = (harness, folder) => ({
  harness, displayName: harness, roots: () => [folder],
  discover: async () => {
    const names = await readdir(folder).catch(() => [])
    return Promise.all(names.map(async (name) => { const path = join(folder, name), info = await stat(path); return { path, bytes: info.size, mtimeMs: info.mtimeMs } }))
  },
  peek: async (file) => ({ harness, nativeId: file.path, title: "a session", ...file }),
  read: async () => null,
})

const catalogs = []
try {
  const harnessFolder = join(root, "harness")
  const userRoot = join(root, "user")
  const readOnlyRoot = join(root, "read-only-user")
  for (const folder of [harnessFolder, join(root, "quiet"), userRoot, readOnlyRoot]) await mkdir(folder)
  // FSEvents delivers a folder's own making to a watch started just after it, which would rest that watch at once.
  if (process.platform === "darwin") await sleep(1000)

  // A harness's own folder, busy with its logs, before it has made the folder its sessions go in.
  const sessions = join(harnessFolder, "sessions")
  const waiting = new SessionCatalog([provider("waits", sessions)])
  catalogs.push(waiting)
  await waiting.scan()
  waiting.startWatching()
  assert.equal(waiting.watchers.size, 0)
  assert.ok(waiting.awaited.has(sessions), "a missing root is waited for in the folder it will appear in")
  if (process.platform === "darwin") await sleep(500)
  heard = 0
  for (let index = 0; index < 40; index++) {
    await writeFile(join(harnessFolder, "log.sqlite-wal"), `write ${index}`)
    await sleep(25)
  }
  await sleep(200)
  assert.ok(heard >= 1 && heard <= 3, `writes beside a missing root wake its watch once, then it rests: heard ${heard} of 40`)
  // The root appears while the watch rests: it's watched, and its session listed, once the rest ends.
  await mkdir(sessions)
  await writeFile(join(sessions, "first"), "a session")
  await until(() => waiting.watchers.has(sessions) && waiting.count === 1, "a root that appears while its wait rests is watched when the rest ends", 8_000)
  console.log(`A missing root beside 40 writes: ${heard} events heard; its appearance found when the watch's rest ended`)

  // The root appears with the folder quiet: heard at once.
  const other = join(root, "quiet", "sessions")
  const quiet = new SessionCatalog([provider("quiet", other)])
  catalogs.push(quiet)
  await quiet.scan()
  quiet.startWatching()
  if (process.platform === "darwin") await sleep(500)
  const appeared = performance.now()
  await mkdir(other)
  await until(() => quiet.watchers.has(other), "a root that appears in a quiet folder is watched at once", 2_000)
  console.log(`A root appearing in a quiet folder watched in ${Math.round(performance.now() - appeared)} ms`)

  // Mako's own folder (a store Mako places in its user root) is made, not waited for: the user root beside it holds
  // Mako's databases, and every write to them woke the catalog's thread.
  const placed = join(userRoot, "placed-store")
  const own = new SessionCatalog([provider("placed", placed)], { readBack: { readers: [], stores: { strict: true }, place: { home: root, userRoot, kept: join(userRoot, "kept") } } })
  catalogs.push(own)
  await own.scan()
  own.startWatching()
  assert.ok(fs.existsSync(placed) && own.watchers.has(placed), "a missing root in Mako's user root is made and watched")
  assert.equal(own.awaited.size, 0, "nothing waits on the user root")
  if (process.platform === "darwin") await sleep(500)
  heard = 0
  for (let index = 0; index < 20; index++) await writeFile(join(userRoot, "threads.sqlite-wal"), `write ${index}`)
  await sleep(300)
  assert.equal(heard, 0, "writes to the user root's own files wake nothing")

  // A read-only catalog makes nothing; it waits as for any other root.
  const readOnly = new SessionCatalog([provider("read-only", join(readOnlyRoot, "placed-store"))], { readOnly: true, readBack: { readers: [], stores: { strict: true }, place: { home: root, userRoot: readOnlyRoot, kept: join(readOnlyRoot, "kept") } } })
  catalogs.push(readOnly)
  await readOnly.scan()
  readOnly.startWatching()
  assert.equal(fs.existsSync(join(readOnlyRoot, "placed-store")), false, "a read-only catalog makes no folder")
  assert.ok(readOnly.awaited.has(join(readOnlyRoot, "placed-store")))
  console.log("Mako's own missing root made and watched, its user root's writes unheard; a read-only catalog waits instead")
} finally {
  for (const catalog of catalogs) await catalog.stop()
  await rm(root, { recursive: true, force: true })
}
