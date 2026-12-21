import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileEventsHelper, MacFileEvents, quietOf, type FolderListener } from "@mako/host/workspaces/mac-file-events"
import type { WatchEvent } from "@mako/host/contracts/watcher-child"
import { QUIET_FOLDERS } from "@mako/host/base/quiet-folders"

// What the helper takes, and what is left to parcel instead of being read wrong.
assert.deepEqual(quietOf(["/w/node_modules", "**/{node_modules,.venv}", "**/{node_modules,.venv}/**", "**/dist/**"]), { folders: ["/w/node_modules"], names: ["node_modules", ".venv", "dist"] })
assert.deepEqual(quietOf([]), { folders: [], names: [] })
for (const other of ["**/*.log", "src/**", "**/a/b/**", "/w/*/dist"]) assert.equal(quietOf([other]), undefined, `${other} isn't a folder's name or path`)
assert.equal(quietOf(Array.from({ length: 9 }, (_, index) => `/w/${index}`)), undefined, "nor more folders than the system leaves out")

const helper = fileEventsHelper()
if (!helper) {
  assert.notEqual(process.env.CI && process.platform, "darwin", "a Mac's CI builds the helper")
  console.log("mac file events: no helper here, so only the ignore lists were checked")
  process.exit(0)
}

const base = realpathSync(mkdtempSync(join(tmpdir(), "mako-mac-file-events-")))
class Heard implements FolderListener {
  readonly all: WatchEvent[] = []
  readonly drops: (string | undefined)[] = []
  ended = false
  events(events: WatchEvent[]): void { this.all.push(...events) }
  dropped(reason?: string): void { this.drops.push(reason) }
  gone(): void { this.ended = true }
  has(path: string, type?: WatchEvent["type"]): boolean { return this.all.some((event) => event.path === path && (!type || event.type === type)) }
}
async function until(what: string, holds: () => boolean): Promise<void> {
  for (let waited = 0; !holds(); waited += 20) {
    assert.ok(waited < 60_000, what)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

let stopped = 0
const events = new MacFileEvents(helper, () => { stopped += 1 })
try {
  await assert.rejects(events.subscribe(join(base, "missing"), new Heard(), { folders: [], names: [] }), /No such file/, "a missing root is refused, saying why")

  const root = join(base, "wörk tree")
  mkdirSync(join(root, "src"), { recursive: true })
  const quiet = quietOf([join(root, "node_modules"), `**/{${QUIET_FOLDERS.join(",")}}/**`])
  assert.ok(quiet)
  const from = await events.mark()
  const first = new Heard()
  const second = new Heard()
  const [one, two] = await Promise.all([events.subscribe(root, first, quiet), events.subscribe(root, second, quiet)])

  // A folder excluded before it exists is never delivered, and one that isn't excluded says only that it came.
  mkdirSync(join(root, "node_modules", "left-pad"), { recursive: true })
  mkdirSync(join(root, "packages", "a", "node_modules", "left-pad"), { recursive: true })
  for (let index = 0; index < 300; index++) {
    writeFileSync(join(root, "node_modules", "left-pad", `${index}.js`), "")
    writeFileSync(join(root, "packages", "a", "node_modules", "left-pad", `${index}.js`), "")
  }
  writeFileSync(join(root, "src", "kept.ts"), "1")
  writeFileSync(join(root, "src", "brief.ts"), "1")
  rmSync(join(root, "src", "brief.ts"))
  await until("the burst is heard", () => [first, second].every((heard) => heard.has(join(root, "src", "brief.ts"))))
  assert.ok(first.has(join(root, "src", "kept.ts"), "create") && second.has(join(root, "src", "kept.ts"), "create"), "watches of one folder share what it hears")
  assert.ok(first.has(join(root, "src", "brief.ts"), "delete"), "a file already gone is said to be gone")
  assert.ok(first.has(join(root, "packages", "a", "node_modules"), "create"), "a quiet folder's own coming is heard, so a watch can exclude it")
  assert.deepEqual(first.all.filter((event) => event.path.includes("node_modules/") || event.path === join(root, "node_modules")), [], "nothing inside a quiet folder is, nor an excluded one itself")

  two.unsubscribe()
  const before = second.all.length
  writeFileSync(join(root, "src", "later.ts"), "1")
  await until("the watch left goes on", () => first.has(join(root, "src", "later.ts")))
  assert.equal(second.all.length, before, "one that left hears nothing more")

  // More paths than a frame or a pipe holds come whole.
  for (let index = 0; index < 5_000; index++) writeFileSync(join(root, "src", `many-${index}.ts`), "")
  await until("5,000 new files are all heard", () => new Set(first.all.filter((event) => event.path.includes("/many-")).map((event) => event.path)).size === 5_000)
  assert.deepEqual(first.drops, [])

  // The history names the same paths, leaves out what it's told to, and says it's complete.
  let past = await events.since(root, from, [join(root, "node_modules")], 60_000)
  for (let waited = 0; !past.paths.includes(join(root, "src", "many-4999.ts")) && waited < 60_000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    past = await events.since(root, from, [join(root, "node_modules")], 60_000)
  }
  assert.ok(past.complete)
  assert.ok(past.paths.includes(join(root, "src", "kept.ts")) && past.paths.includes(join(root, "src", "brief.ts")), "a file made and deleted since is named too")
  assert.equal(past.paths.some((path) => path.startsWith(join(root, "node_modules"))), false)
  assert.equal(new Set(past.paths).size, past.paths.length, "each path once")

  // A read of everything the disk remembers is ended when it's told to be, and the next is read as usual.
  const asked = performance.now()
  assert.equal((await events.since(root, "1", [], 50)).complete, false, "a read cut short is no whole one")
  assert.ok(performance.now() - asked < 5_000, "and answers then, not when the system is through")
  assert.ok((await events.since(root, from, [], 60_000)).complete)

  // Replaced by another folder of its name, the root is heard from then on; what changed at the swap isn't known.
  mkdirSync(join(base, "next"))
  renameSync(root, join(base, "previous"))
  renameSync(join(base, "next"), root)
  await until("the swap is said as a drop", () => first.drops.length > 0)
  assert.equal(first.drops[0], undefined, "with no reason of the system's")
  assert.equal(first.ended, false)
  writeFileSync(join(root, "after.ts"), "1")
  await until("the folder in its place is heard", () => first.has(join(root, "after.ts")))

  rmSync(root, { recursive: true, force: true })
  await until("a root deleted ends its watch", () => first.ended)
  one.unsubscribe()
  assert.equal(stopped, 0)
} finally {
  rmSync(base, { recursive: true, force: true })
}

// A helper that dies fails what waited on it, once, and everything asked after.
const broken = join(mkdtempSync(join(tmpdir(), "mako-mac-file-events-broken-")), "helper")
writeFileSync(broken, "#!/bin/sh\nsleep 0.2\nexit 3\n")
chmodSync(broken, 0o755)
let ends = 0
const dead = new MacFileEvents(broken, () => { ends += 1 })
await assert.rejects(dead.subscribe("/", new Heard(), { folders: [], names: [] }), /stopped \(3\)/)
await assert.rejects(dead.mark(), /stopped \(3\)/)
assert.equal(ends, 1)
rmSync(join(broken, ".."), { recursive: true, force: true })
assert.ok(existsSync(helper))
console.log("mac file events: ignore lists read or refused; one stream shared by watches of one folder; a folder excluded before it exists is never delivered; 5,000 files at once arrive whole; history names each path once; a replaced root is heard again after a drop, a deleted one ends; a dead helper fails what waited on it")
process.exit(0)
