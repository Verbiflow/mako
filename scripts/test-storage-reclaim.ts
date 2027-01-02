import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { access, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { AppKeySchema } from "@mako/host/contracts/thread-environments"
import { storageLowBytes, type ReclaimItem, type ReclaimStore } from "@mako/host/contracts/storage"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import type { ThreadWorktree } from "@mako/host/contracts/thread-worktrees"
import { MakoStorage, type StorageReclaimer } from "@mako/host/usage/storage"
import { AppDataRetention } from "@mako/host/workspaces/app-data-retention"
import { LocalUpdates } from "@mako/host/application/local-updates"
import { UpdateBuildCopies } from "@mako/host/usage/storage-collectors"
import { Git } from "@mako/git"
import { TreeWalks } from "@mako/host/workspaces/tree-walks"
import { ThreadScratch } from "@mako/host/workspaces/thread-scratch"
import { ColdWorktrees } from "./lib/cold-worktrees.ts"
import { WorktreeRetention } from "@mako/host/workspaces/worktree-retention"

/**
 * Retention per store and the disk budget (Settings › Maintenance): scratch, once the person turns removal on, goes once
 * its Thread is archived, is a Fin that finished, or finished and stayed quiet; old `thread-data/<app key>` folders go once their Thread is
 * archived; an archived Thread's worktree is retired like a finished Fin's. Whatever a running turn, a process or an
 * open file uses, whatever holds uncommitted or unpushed work, and whatever is kept stays, whoever asks. Under the low
 * line the expendable goes oldest first until the disk has room, and the person is told what went.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-storage-reclaim-")))
after(() => rm(root, { recursive: true, force: true }))
const DAY = 86_400_000
const GB = 1024 ** 3
const exists = (path: string) => access(path).then(() => true, () => false)
const thread = () => ThreadIdSchema.parse(randomUUID())

test("scratch, turned on: removed once archived, a finished Fin's, or quiet; never while in use", async () => {
  const base = join(root, "scratch")
  let now = 10 * DAY
  const owners = new Map<ThreadId, { quietAt: number; finishedAt?: number } | undefined>()
  const archived = new Set<ThreadId>(), fins = new Set<ThreadId>()
  let open: string[] = [], users: string[] = []
  const scratch = new ThreadScratch({
    root: join(base, "thread-data"), registry: join(base, "owners"), settings: join(base, "settings.json"), now: () => now,
    owner: (id) => owners.get(id), archived: (id) => archived.has(id), fin: (id) => fins.has(id),
    using: async () => users, openFiles: async () => open, privateBytes: async () => null,
  })
  const settings = await scratch.settings()
  assert.deepEqual([settings.mode, settings.idleDays], ["preview", 3], "nothing goes by itself until the person turns it on")
  await scratch.configure({ ...settings, mode: "remove" })

  const personal = thread(), fin = thread(), gone = thread(), running = thread(), busy = thread()
  for (const id of [personal, fin, gone, running, busy]) await writeFile(join(await scratch.ensure(id), "bench"), "x")
  // Every turn of a personal Thread "finishes": a day later it isn't scratch to remove by itself.
  owners.set(personal, { quietAt: now + 1, finishedAt: now + 1 })
  owners.set(fin, { quietAt: now + 1, finishedAt: now + 1 }); fins.add(fin)
  owners.set(gone, { quietAt: now + 1, finishedAt: now + 1 }); archived.add(gone)
  owners.set(running, undefined)
  owners.set(busy, { quietAt: now + 1, finishedAt: now + 1 }); archived.add(busy)
  open = [join(scratch.path(busy), "bench")]
  now += DAY

  const classes = Object.fromEntries((await scratch.items()).map((item) => [item.thread, item.class]))
  assert.deepEqual([classes[personal], classes[fin], classes[gone], classes[running], classes[busy]], ["approve", "now", "now", "keep", "keep"])

  await scratch.run()
  assert.equal(await exists(scratch.path(fin)), false, "a finished Fin's scratch went")
  assert.equal(await exists(scratch.path(gone)), false, "an archived Thread's scratch went")
  assert.equal(await exists(scratch.path(personal)), true, "a personal Thread's stays through its quiet days")
  assert.equal(await exists(scratch.path(running)), true, "a running turn's stays")
  assert.equal(await exists(scratch.path(busy)), true, "an open file's stays")

  const reviewed = await scratch.items()
  const item = (id: ThreadId) => reviewed.find(row => row.thread === id)!
  assert.notEqual((await scratch.reclaim([item(personal)], "now")).get(item(personal).id), true, "Mako's own pass never takes what needs the person's OK")
  assert.equal((await scratch.reclaim([item(running), item(busy)], "approve")).get(item(running).id) === true, false, "the person's OK never takes a running turn's scratch")
  assert.equal(await exists(scratch.path(busy)), true, "nor one a process has open")
  assert.equal((await scratch.reclaim([item(personal)], "approve")).get(item(personal).id), true, "with the OK, a quiet personal Thread's goes")
  assert.equal(await exists(scratch.path(personal)), false)

  users = ["an open terminal"]; open = []
  const later = thread()
  await scratch.ensure(later)
  owners.set(later, { quietAt: now, finishedAt: now }); archived.add(later)
  now += 4 * DAY
  await scratch.run()
  assert.equal(await exists(scratch.path(later)), true, "a terminal in it keeps it, archived and quiet or not")
  scratch.close()
})

test("scratch approval covers the reviewed generation and files, including every hard link", async () => {
  const base = join(root, "links"), id = thread()
  const walks = new TreeWalks()
  const scratch = new ThreadScratch({
    root: join(base, "data"), registry: join(base, "owners"), settings: join(base, "settings.json"), walks,
    owner: () => ({ quietAt: 0 }), archived: () => true, using: async () => [], openFiles: async () => [], privateBytes: async () => null,
  })
  const offer = async () => (await scratch.items())[0]!
  const approve = async (item: ReclaimItem) => (await scratch.reclaim([item], "approve")).get(item.id)
  try {
    const path = await scratch.ensure(id), file = join(path, "first"), other = join(path, "sub", "second")
    await mkdir(join(path, "sub"))
    await writeFile(file, "one")
    await link(file, other)
    for (let i = 1; i < 28; i++) {
      const source = join(path, String(i))
      await writeFile(source, "pair")
      await link(source, join(path, "sub", String(i)))
    }
    const pair = await offer()
    if (!constants.O_NOFOLLOW) {
      assert.equal(pair.class, "keep")
      return
    }
    assert.equal(pair.class, "approve")
    assert.equal(await approve(pair), true)
    assert.equal(await exists(path), false)
    await scratch.ensure(id)
    await writeFile(file, "one")
    assert.notEqual(await approve(pair), true)
    const single = await offer()
    const note = join(base, "owners", id + ".json")
    const record = JSON.parse(await readFile(note, "utf8"))
    await writeFile(note, JSON.stringify({ ...record, generation: randomUUID() }))
    assert.notEqual(await approve(single), true, "even an identical tree needs its own generation's approval")
    const current = await offer()
    await writeFile(file, "two")
    assert.notEqual(await approve(current), true)
    assert.notEqual(await approve({ ...single, id: "scratch:" + path }), true)
    const fresh = await offer()
    await link(file, join(base, "outside"))
    assert.equal((await offer()).class, "keep")
    assert.notEqual(await approve(fresh), true)
    await scratch.configure({ mode: "remove", idleDays: 3, kept: [] })
    await scratch.run()
    assert.equal(await readFile(file, "utf8"), "two")
    assert.equal(JSON.parse(await readFile(join(base, "owners", id + ".json"), "utf8")).retiring, undefined)
    await rm(join(base, "outside"))
    await truncate(file, 4 * GB + 1)
    assert.equal((await offer()).class, "keep", "an oversized sparse file is never hashed")
    await writeFile(file, "two")
    await link(file, join(path, "second"))
    await scratch.run()
    assert.equal(await exists(path), false)
  } finally { scratch.close(); await walks.close() }
})

test("default settings: no scratch folder is removed by itself, not by quiet days, the budget or a low disk", async () => {
  const base = join(root, "default-off")
  const now = 100 * DAY
  const archived = thread(), fin = thread(), quiet = thread(), oldApp = thread()
  const scratch = new ThreadScratch({
    root: join(base, "thread-data"), registry: join(base, "owners"), settings: join(base, "never-saved.json"), now: () => now,
    owner: () => ({ quietAt: now - 30 * DAY, finishedAt: now - 30 * DAY }), archived: (id) => id === archived, fin: (id) => id === fin,
    using: async () => [], openFiles: async () => [], privateBytes: async () => GB,
    // Far over its budget, every root a GB, all quiet a month: anything that could go by itself would.
    budget: async () => 1, allocated: async () => GB,
  })
  for (const id of [archived, fin, quiet]) await writeFile(join(await scratch.ensure(id), "render.exr"), "x")
  const appData = join(base, "thread-data")
  const old = new Date(now - 30 * DAY)
  await mkdir(join(appData, oldApp, "renders"), { recursive: true })
  await writeFile(join(appData, oldApp, "renders", "frame"), "x")
  await utimes(join(appData, oldApp, "renders", "frame"), old, old); await utimes(join(appData, oldApp, "renders"), old, old)
  const legacy = new AppDataRetention({
    root: appData, title: () => undefined, known: () => true, owner: () => ({ quietAt: now - 30 * DAY, finishedAt: now - 30 * DAY }),
    archived: () => true, fin: () => false, ancestorsClosed: () => true, whose: () => undefined, runningApps: async () => [],
    using: async () => [], openFiles: async () => [], idleDays: async () => 3, registered: async () => true,
    removing: async () => (await scratch.settings()).mode === "remove",
  })
  try {
    assert.deepEqual([(await scratch.settings()).mode, (await scratch.settings()).dataMode], ["preview", "preview"], "a profile that never chose is off")
    const pass = await scratch.run()
    assert.equal(pass.budget, undefined, "off, the budget removes nothing either")
    await legacy.run()
    for (const id of [archived, fin, quiet]) assert.equal(await exists(join(scratch.path(id), "render.exr")), true, `${id}'s scratch stays`)
    assert.equal(await exists(join(appData, oldApp, "renders", "frame")), true, "an archived Thread's old data folder stays")

    const items = [...await scratch.items(), ...await legacy.items()]
    assert.deepEqual(items.filter((item) => item.class === "now"), [], "nothing is `now`, so the low-disk pass takes none of it")
    const unasked = await scratch.reclaim(items.filter((item) => item.store === "scratch"), "now")
    assert.ok([...unasked.values()].every((result) => result !== true), "a `now` request without the person removes nothing")
    for (const id of [archived, fin, quiet]) assert.equal(await exists(scratch.path(id)), true)

    const asked = items.find((item) => item.thread === archived && item.store === "scratch")!
    assert.equal((await scratch.reclaim([asked], "approve")).get(asked.id), true, "the person's own choice still removes it")
    assert.equal(await exists(scratch.path(archived)), false)
  } finally { scratch.close() }
})

test("old app data: an archived Thread's goes, its registered scratch and anything in use stay", async () => {
  const data = join(root, "app-data")
  const archivedThread = thread(), openThread = thread(), finThread = thread(), fresh = thread(), runningApp = thread(), kept = thread()
  const folder = "folder-0123456789abcdef"
  const old = new Date(Date.now() - 10 * DAY)
  const make = async (path: string) => {
    await mkdir(path, { recursive: true })
    await writeFile(join(path, "payload"), "x".repeat(4096))
    await utimes(join(path, "payload"), old, old)
    await utimes(path, old, old)
  }
  for (const id of [archivedThread, openThread, finThread, fresh, runningApp, kept]) {
    await make(join(data, id, "t3bench"))
    await make(join(data, id, "scratch"))
  }
  const recovery = join(data, archivedThread, ".dist.mako-removing-" + randomUUID())
  await make(recovery)
  await writeFile(join(data, fresh, "t3bench", "new"), "written today")
  await writeFile(join(data, kept, ".keep"), "")
  await make(join(data, folder, "pool"))
  let open: string[] = [join(data, openThread, "t3bench", "payload")]
  const retention = new AppDataRetention({
    root: data, title: (id) => `Thread ${id.slice(0, 4)}`, known: () => true,
    owner: (id) => ({ quietAt: Date.now() - 10 * DAY, ...(id !== openThread && { finishedAt: Date.now() - 10 * DAY }) }),
    archived: (id) => id !== finThread, fin: (id) => id === finThread, ancestorsClosed: () => false,
    whose: () => "makomono", runningApps: async () => [AppKeySchema.parse(runningApp)], using: async () => [], openFiles: async () => open, idleDays: async () => 3,
  })
  const items = await retention.items()
  const by = (path: string) => items.find((item) => item.path === path)!
  assert.deepEqual(
    [archivedThread, openThread, finThread, fresh, runningApp, kept].map((id) => by(join(data, id)).class),
    ["now", "keep", "approve", "keep", "keep", "keep"],
    "archived: now; open file, written today, running app, .keep: kept; a Fin under an open Apex: the person's OK",
  )
  assert.equal(by(join(data, folder, "pool")).class, "approve", "a folder's shared app data needs the person's OK")
  assert.deepEqual(by(join(data, archivedThread)).parts, [join(data, archivedThread, "t3bench")], "registered scratch is never part of it")

  const asked = [archivedThread, openThread, fresh, runningApp, kept].map((id) => by(join(data, id)))
  const outcome = await retention.reclaim([...asked, by(join(data, folder, "pool"))], "now")
  assert.equal(outcome.get(by(join(data, archivedThread)).id), true)
  assert.equal(await exists(join(recovery, "payload")), true, "a previous removal is held for recovery")
  assert.equal(await exists(join(data, archivedThread, "t3bench")), false, "the archived Thread's old folder went")
  assert.equal(await exists(join(data, archivedThread, "scratch")), true, "its registered scratch is the scratch store's")
  for (const id of [openThread, fresh, runningApp, kept]) assert.equal(await exists(join(data, id, "t3bench")), true, `${id}'s stays`)
  assert.equal(await exists(join(data, folder, "pool")), true, "Mako's own pass never takes what needs the OK")

  open = []
  const approved = await retention.reclaim([by(join(data, folder, "pool")), by(join(data, kept)), by(join(data, fresh))], "approve")
  assert.equal(approved.get(by(join(data, folder, "pool")).id), true, "with the person's OK the shared folder goes")
  assert.equal(await exists(join(data, kept, "t3bench")), true, "a .keep holds even with the OK")
  assert.equal(await exists(join(data, fresh, "t3bench", "new")), true, "so does a write from today")
})

test("old app data: archive cannot waive an unknown owner, even after an earlier clean preview", async () => {
  const data = join(root, "archived-unknown")
  const folder = join(data, thread(), "build")
  const old = new Date(Date.now() - 10 * DAY)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "payload"), "sole copy")
  await utimes(join(folder, "payload"), old, old)
  await utimes(folder, old, old)
  let settled = true
  const retention = new AppDataRetention({
    root: data, title: () => undefined, known: () => true, owner: () => settled ? { quietAt: 1 } : undefined,
    archived: () => true, fin: () => false, ancestorsClosed: () => true, whose: () => undefined,
    runningApps: async () => [], using: async () => [], idleDays: async () => 3, openFiles: async () => [],
  })
  const items = await retention.items()
  assert.equal(items[0]?.class, "now")
  settled = false
  const [held] = await retention.items()
  assert.equal(held?.class, "keep")
  assert.match(held!.reason, /unknown/)
  assert.equal((await retention.run()).removed, 0)
  for (const consent of ["now", "approve"] as const)
    assert.equal((await retention.reclaim(items, consent)).get(items[0]!.id), held!.reason)
  assert.equal(await readFile(join(folder, "payload"), "utf8"), "sole copy")
})

test("old app data: replacing a part or opening its moved folder cancels removal", async () => {
  const data = join(root, "app-race")
  const folder = join(data, thread()), part = join(folder, "build")
  const old = new Date(Date.now() - 10 * DAY)
  await mkdir(part, { recursive: true })
  await writeFile(join(part, "payload"), "original")
  await utimes(join(part, "payload"), old, old)
  await utimes(part, old, old)
  let replace = false
  const retention = new AppDataRetention({
    root: data, title: () => undefined, known: () => true, owner: () => ({ quietAt: 1 }),
    archived: () => true, fin: () => false, ancestorsClosed: () => true, whose: () => undefined,
    runningApps: async () => [], using: async () => [], idleDays: async () => 3,
    openFiles: async () => (await readdir(folder)).filter(name => name.startsWith(".app-data-retiring-")).map(name => join(folder, name, "payload")),
    removing: async () => {
      if (replace) {
        replace = false
        await rename(part, join(folder, "previous"))
        await mkdir(part)
        await writeFile(join(part, "only"), "replacement")
        await writeFile(join(folder, ".keep"), "")
      }
      return true
    },
  })
  const items = await retention.items()
  assert.equal(items[0]?.class, "now")
  replace = true
  assert.notEqual((await retention.reclaim(items, "now")).get(items[0]!.id), true)
  assert.equal(await readFile(join(part, "only"), "utf8"), "replacement")
  await rm(join(folder, ".keep"))
  await rm(part, { recursive: true })
  await rename(join(folder, "previous"), part)
  const fresh = await retention.items()
  assert.notEqual((await retention.reclaim(fresh, "now")).get(fresh[0]!.id), true)
  const aside = (await readdir(folder)).find(name => name.startsWith(".app-data-retiring-"))
  assert.ok(aside)
  assert.equal(await readFile(join(folder, aside, "payload"), "utf8"), "original")
})

test("app data: a scratch folder an agent made itself, never registered, goes with the Thread's data", async () => {
  const data = join(root, "unregistered", "thread-data")
  const registeredThread = thread(), madeThread = thread()
  const old = new Date(Date.now() - 10 * DAY)
  for (const id of [registeredThread, madeThread]) {
    await mkdir(join(data, id, "scratch", "build"), { recursive: true })
    await writeFile(join(data, id, "scratch", "build", "out.o"), "x".repeat(4096))
    for (const path of [join(data, id, "scratch", "build", "out.o"), join(data, id, "scratch", "build"), join(data, id, "scratch")]) await utimes(path, old, old)
  }
  const retention = new AppDataRetention({
    root: data, title: (id) => `Thread ${id.slice(0, 4)}`, known: () => true,
    owner: () => ({ quietAt: Date.now() - 10 * DAY, finishedAt: Date.now() - 10 * DAY }),
    archived: () => true, fin: () => false, ancestorsClosed: () => true,
    whose: () => undefined, runningApps: async () => [], using: async () => [], openFiles: async () => [], idleDays: async () => 3,
    registered: (id) => id === registeredThread,
  })
  const items = await retention.items()
  assert.equal(items.some((item) => item.path === join(data, registeredThread)), false, "a registered scratch is the scratch store's alone")
  const made = items.find((item) => item.path === join(data, madeThread))
  assert.deepEqual(made && [made.class, made.parts], ["now", [join(data, madeThread, "scratch")]], "an unregistered one is the archived Thread's data")
  assert.equal((await retention.reclaim([made!], "now")).get(made!.id), true)
  assert.equal(await exists(join(data, madeThread, "scratch")), false)
  assert.equal(await exists(join(data, registeredThread, "scratch")), true)
})

test("old app data: its own pass removes what goes now, logs what went, and leaves what needs the OK", async () => {
  // The store had no pass: an archived Thread's folder classed `now` went only when the disk ran low or the person chose.
  const data = join(root, "app-data-pass")
  const archivedThread = thread(), finishedThread = thread(), openThread = thread()
  const old = new Date(Date.now() - 10 * DAY)
  for (const id of [archivedThread, finishedThread, openThread]) {
    const path = join(data, id, "bench")
    await mkdir(path, { recursive: true })
    await writeFile(join(path, "payload"), Buffer.alloc(256 * 1024, 1))
    await utimes(join(path, "payload"), old, old)
    await utimes(path, old, old)
  }
  let open = [join(data, openThread, "bench", "payload")]
  const retention = new AppDataRetention({
    root: data, title: (id) => `Thread ${id.slice(0, 4)}`, known: () => true,
    owner: () => ({ quietAt: Date.now() - 10 * DAY, finishedAt: Date.now() - 10 * DAY }),
    archived: (id) => id !== finishedThread, fin: () => false, ancestorsClosed: () => true,
    whose: () => undefined, runningApps: async () => [], using: async () => [], openFiles: async () => open, idleDays: async () => 3,
  })
  const lines: HostLogLine[] = []
  const stop = followHostLog((line) => lines.push(line))
  try {
    const pass = await retention.run()
    assert.deepEqual([pass.removed, pass.kept], [1, 0], "only the archived Thread's folder is expendable now")
    assert.ok(pass.freedBytes >= 256 * 1024, "what went is measured")
    assert.equal(await exists(join(data, archivedThread, "bench")), false, "it went by itself")
    assert.equal(await exists(join(data, finishedThread, "bench")), true, "a finished personal Thread's waits for the person")
    assert.equal(await exists(join(data, openThread, "bench")), true, "an open file holds its Thread's")
    const line = lines.find((row) => row.scope === "thread-data")
    assert.equal(line?.fields?.["removed"], 1)
    assert.equal(line?.fields?.["freed"], pass.freedBytes, "the log says what went and how much")
    open = []
    assert.equal((await retention.run()).removed, 1, "once nothing has it open, the next pass takes it")
    assert.equal(await exists(join(data, openThread, "bench")), false)
  } finally { stop() }
})

test("worktrees: archived and finished checkouts require selection; uncommitted or unpushed work never is", async () => {
  const base = join(root, "worktrees")
  const checkouts = join(base, "checkouts")
  const ids = { clean: thread(), dirty: thread(), unpushed: thread(), personal: thread() }
  const rows: ThreadWorktree[] = []
  for (const [name, id] of Object.entries(ids)) {
    const path = join(checkouts, name)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, "file"), "x")
    await utimes(join(path, "file"), new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY))
    rows.push({ path, thread: id, repoRoot: join(base, "repo"), project: join(base, "repo"), branch: name, base: "0".repeat(40), createdAt: Date.now() - 30 * DAY })
  }
  const removed: string[] = []
  const retention = new WorktreeRetention({
    file: join(base, "settings.json"), root: checkouts, worktrees: () => rows, finished: () => Date.now() - 20 * DAY,
    archived: (id) => id !== ids.personal, title: (id) => `Thread ${id.slice(0, 4)}`,
    using: async () => [], openFiles: async () => [],
    repository: async (row) => ({
      head: "1".repeat(40),
      blocked: row.thread === ids.dirty ? "The checkout has uncommitted changes." : null,
      remote: row.thread !== ids.unpushed,
      ignored: [],
    }),
    fetch: async () => {},
    remove: async (path, check) => { await check(); removed.push(path) },
  })
  const items = await retention.items()
  const classOf = (name: string) => items.find((item) => item.path === join(checkouts, name))?.class
  assert.deepEqual(["clean", "dirty", "unpushed", "personal"].map(classOf), ["approve", "keep", "keep", "approve"])

  await retention.reclaim(items, "now")
  assert.deepEqual(removed, [])
  const outcome = await retention.reclaim(items.map((item) => ({ ...item, class: "approve" })), "approve")
  assert.deepEqual(removed, [join(checkouts, "clean"), join(checkouts, "personal")], "with the OK only the clean, pushed one goes")
  assert.match(String(outcome.get(items.find(item => item.thread === ids.dirty)!.id)), /uncommitted/)
  assert.match(String(outcome.get(items.find(item => item.thread === ids.unpushed)!.id)), /remote/)
  retention.close()
})

test("one checkout gets one inspection result and Keep all survives queued and low-disk requests", async () => {
  const base = join(root, "policy")
  const checkouts = join(base, "checkouts")
  const rows: ThreadWorktree[] = []
  const now = Date.now() + 20 * DAY
  for (const branch of ["personal", "archived", "finished", "open", "ignored", "dirty", "active", "linked"]) {
    const path = join(checkouts, branch)
    await mkdir(path, { recursive: true })
    rows.push({ path, thread: thread(), repoRoot: base, project: base, branch, base: "a".repeat(40), createdAt: 1 })
  }
  await mkdir(join(checkouts, "linked", "node_modules"))
  await mkdir(join(base, "package"))
  await symlink(join(base, "package"), join(checkouts, "linked", "node_modules", "pkg"), "junction")
  const owner = (id: ThreadId) => rows.find(row => row.thread === id)?.branch
  const removed: string[] = []
  let captures = 0, sends = 0, fetches = 0, changeAtDelete = false
  const shared = {
    root: checkouts, worktrees: () => rows, now: () => now, openFiles: async () => [],
    using: async (path: string) => path === join(checkouts, "active") ? ["busy"] : [],
  }
  const retention = new WorktreeRetention({
    ...shared, file: join(base, "settings.json"), finished: () => 1,
    archived: id => owner(id) === "archived", closedFinished: id => owner(id) === "finished",
    repository: async (row, refresh) => {
      await refresh("common")
      return {
        head: "a".repeat(40), remote: true, blocked: row.branch === "dirty" ? "Uncommitted work." : null,
        ignored: row.branch === "ignored" ? ["private"] : [],
      }
    },
    fetch: async () => { fetches++ },
    remove: async (path, check) => {
      if (changeAtDelete) await retention.configure({ kind: "mode", mode: "preview", finishedFins: false })
      await check()
      removed.push(path)
    },
  })
  const cold = new ColdWorktrees({
    ...shared, scratch: join(base, "scratch"), settings: () => retention.settings(),
    quietAt: () => 1, leadsOpenFins: () => false, title: () => undefined,
    account: () => ({ unavailable: async () => undefined, send: async () => { sends++ }, heldBytes: async () => null }),
    capture: async () => { captures++; throw new Error("Unexpected capture") },
    retire: async () => assert.fail(),
  })
  const storage = new MakoStorage({
    roots: [base], collectors: () => [], emit: () => {}, reclaimers: () => [cold, retention], measureFolder: async () => 2048,
    disk: async () => ({ freeBytes: GB, totalBytes: 256 * GB }), measure: async () => new Map(),
  })
  const plan = await storage.plan()
  assert.equal(plan.items.length, rows.length)
  assert.equal(plan.items.reduce((sum, item) => sum + (item.bytes ?? 0), 0), rows.length * 2048)
  assert.deepEqual(rows.map(row => plan.items.find(item => item.path === row.path)?.class),
    ["approve", "approve", "approve", "approve", "keep", "keep", "keep", "keep"])
  const stale = await cold.items()
  const legacyOnly = new MakoStorage({
    roots: [], collectors: () => [], emit: () => {}, reclaimers: () => [cold],
  })
  assert.deepEqual((await legacyOnly.plan()).items, [], "no upload fallback when ordinary review is unavailable")
  assert.equal((await legacyOnly.reclaim("approve", stale.map(item => item.id))).removed.length, 0)
  assert.equal(stale.filter(item => item.class === "approve").length, rows.length - 1)
  assert.equal((await storage.reclaim("now", stale.map(item => item.id))).unmatched, rows.length)
  const ids = plan.items.filter(item => item.class === "approve").map(item => item.id)
  await storage.watch()
  assert.equal((await storage.reclaim("now", ids)).removed.length, 0)
  assert.equal((await storage.reclaim("approve", ids, "low disk")).removed.length, 0)
  assert.deepEqual(removed, [])
  assert.deepEqual([captures, sends, fetches], [0, 0, 0], "age, old statuses and low disk cannot capture, upload or fetch")
  changeAtDelete = true
  assert.equal((await storage.reclaim("approve", ids)).removed.length, 0)
  assert.equal((await retention.settings()).finishedFins, false)
  assert.equal(fetches, 1, "only explicit Maintenance confirmation refreshes Git")
  changeAtDelete = false
  // An interrupted two-file save may leave the earlier checkout mode beside the new keep flag.
  await writeFile(join(base, "settings.json"), JSON.stringify({ mode: "checkout", days: 7, kept: [] }))
  const oldPersonal = plan.items.find(item => item.path === join(checkouts, "personal"))!
  assert.equal((await storage.reclaim("approve", [oldPersonal.id])).removed.length, 0, "an earlier review cannot override Keep all")
  await storage.watch()
  assert.equal(captures, 0)
  assert.deepEqual(removed, [])
  const kept = await storage.plan()
  assert.equal(kept.items.some(item => item.class === "now"), false)
  const personal = kept.items.find(item => item.path === join(checkouts, "personal"))!
  assert.equal(personal.class, "approve")
  assert.notEqual(personal.id, oldPersonal.id)
  assert.equal((await storage.reclaim("approve", ids)).removed.length, 0, "a refreshed plan rejects earlier IDs")
  await storage.reclaim("approve", [personal.id])
  assert.deepEqual(removed, [personal.path], "a fresh explicit choice still works")
  retention.close()
})

/** A store whose items stand still and whose removal frees `bytes` of the fake disk. */
function fakeStore(store: ReclaimStore, items: ReclaimItem[], disk: { free: number }, refuse = new Set<string>()): StorageReclaimer & { asked: string[] } {
  const asked: string[] = []
  return {
    store, asked,
    items: async () => items.map((item) => ({ ...item })),
    reclaim: async (chosen, consent) => new Map(chosen.map((item): [string, true | string] => {
      asked.push(item.id)
      if (refuse.has(item.id)) return [item.id, "A provider, terminal or process has it open."]
      if (item.class === "keep" || (item.class === "approve" && consent === "now")) return [item.id, "Not within consent."]
      disk.free += item.bytes ?? 0
      items.splice(items.findIndex((row) => row.id === item.id), 1)
      return [item.id, true]
    })),
  }
}

const row = (store: ReclaimStore, name: string, gb: number, kind: ReclaimItem["class"], usedDaysAgo: number): ReclaimItem => ({
  id: `${store === "cold" ? "cold-records" : store}:/${name}`, store, path: `/${name}`, label: name, bytes: gb * GB, usedAt: Date.now() - usedDaysAgo * DAY, class: kind, reason: kind,
})

test("persistent disk pressure revisits a failed backup check without repeating the warning", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  const total = 926 * GB
  const disk = { free: 2 * GB }
  const events: HostEvent[] = []
  const blocked = new Set(["cold-records:/history"])
  const store = fakeStore("cold", [
    row("cold", "history", 5, "now", 20),
    row("cold", "active", 10, "keep", 30),
    row("cold", "personal", 10, "approve", 25),
  ], disk, blocked)
  const storage = new MakoStorage({
    roots: ["/user"], collectors: () => [], reclaimers: () => [store], emit: (event) => events.push(event),
    disk: async () => ({ freeBytes: disk.free, totalBytes: total }),
  })
  await storage.watch()
  assert.deepEqual(store.asked, ["cold-records:/history"])
  blocked.clear()
  t.mock.timers.tick(10 * 60_000)
  await storage.watch()
  assert.equal(store.asked.length, 1, "the disk check is cheaper than another full preview")
  t.mock.timers.tick(50 * 60_000)
  await storage.watch()
  assert.deepEqual(store.asked, ["cold-records:/history", "cold-records:/history"])
  assert.equal(disk.free, 7 * GB)
  assert.equal(storage.report().reclaims[0]?.removed[0]?.label, "history")
  assert.equal(events.length, 1, "the warning stays quiet while the disk is still low")
})

test("the disk budget frees what is expendable now, oldest first, until the disk has room, and says so", async () => {
  const total = 926 * GB, low = storageLowBytes(total)
  assert.equal(low, 30 * GB, "5% of the disk, at most 30 GB")
  assert.equal(storageLowBytes(256 * GB), 15 * GB, "at least 15 GB")
  const disk = { free: low - 10 * GB }
  const scratch = fakeStore("scratch", [row("scratch", "old", 4, "now", 30), row("scratch", "newer", 20, "now", 5), row("scratch", "newest", 20, "now", 1)], disk)
  const worktrees = fakeStore("worktrees", [row("worktrees", "oldest", 3, "now", 60), row("worktrees", "personal", 40, "approve", 90), row("worktrees", "dirty", 50, "keep", 99)], disk)
  const events: HostEvent[] = []
  const storage = new MakoStorage({
    roots: ["/user"], collectors: () => [], reclaimers: () => [scratch, worktrees], emit: (event) => events.push(event),
    measure: async () => new Map(), measureFolder: async () => 0, disk: async () => ({ freeBytes: disk.free, totalBytes: total }),
  })
  await storage.watch()
  assert.deepEqual([...worktrees.asked, ...scratch.asked], ["scratch:/old", "scratch:/newer"], "oldest first, and only until over the line with room")
  assert.ok(disk.free >= low, "the disk is back over the line")
  assert.equal(events.length, 1)
  const notice = events[0]
  assert.ok(notice?.type === "notice" && notice.level === "info", "told, not warned")
  assert.match(notice.message, /Free space increased by 24\.0 GB after Mako removed 2 Threads' scratch/)
  assert.deepEqual(notice.action, { label: "See what went", does: "open-storage" })
  const report = storage.report()
  assert.equal(report.reclaims[0]?.trigger, "low disk")
  assert.equal(report.reclaims[0]?.removed.length, 2, "Settings › Maintenance lists the pass as one")

  // Nothing expendable left that frees enough: what needs the OK and what's kept stay, and the person is warned.
  disk.free = low + 5 * GB
  await storage.watch()
  disk.free = low - 30 * GB
  await storage.watch()
  assert.ok(!worktrees.asked.includes("worktrees:/personal") && !worktrees.asked.includes("worktrees:/dirty"), "never what needs the OK or is kept")
  assert.ok(events.some((event) => event.type === "notice" && event.level === "error"), "still under the line: warned, with Settings › Maintenance to choose the rest")
})

test("the disk budget never takes what a fresh look finds in use, and stays off when the person turns it off", async () => {
  const total = 926 * GB, low = storageLowBytes(total)
  const disk = { free: low - 5 * GB }
  const busy = row("scratch", "busy", 9, "now", 40)
  const scratch = fakeStore("scratch", [busy, row("scratch", "idle", 9, "now", 20)], disk, new Set([busy.id]))
  const events: HostEvent[] = []
  const storage = new MakoStorage({
    roots: ["/user"], collectors: () => [], reclaimers: () => [scratch], emit: (event) => events.push(event), budgetFile: join(root, "budget.json"),
    measure: async () => new Map(), measureFolder: async () => 0, disk: async () => ({ freeBytes: disk.free, totalBytes: total }),
  })
  await storage.watch()
  const pass = storage.report().reclaims[0]!
  assert.deepEqual(pass.removed.map((item) => item.label), ["idle"])
  assert.deepEqual(pass.kept.map((item) => [item.label, item.reason]), [["busy", "A provider, terminal or process has it open."]], "a turn's scratch looked at again stays")

  await storage.configureBudget({ autoFree: false })
  const off = fakeStore("scratch", [row("scratch", "another", 9, "now", 40)], disk)
  const again = new MakoStorage({
    roots: ["/user"], collectors: () => [], reclaimers: () => [off], emit: () => {}, budgetFile: join(root, "budget.json"),
    measure: async () => new Map(), measureFolder: async () => 0, disk: async () => ({ freeBytes: low - 5 * GB, totalBytes: total }),
  })
  await again.watch()
  assert.deepEqual(off.asked, [], "with the switch off nothing goes by itself")
  assert.equal((await again.budget()).autoFree, false, "the switch is kept for the next host")
  assert.ok(await readdir(root).then((names) => names.includes("budget.json")))
})

test("the person's removal goes within what they agreed to", async () => {
  const disk = { free: 100 * GB }
  const store = fakeStore("worktrees", [row("worktrees", "now", 1, "now", 9), row("worktrees", "ok", 2, "approve", 9), row("worktrees", "kept", 3, "keep", 9)], disk)
  const storage = new MakoStorage({
    roots: ["/user"], collectors: () => [], reclaimers: () => [store], emit: () => {},
    measure: async () => new Map(), measureFolder: async () => 0, disk: async () => ({ freeBytes: disk.free, totalBytes: 926 * GB }),
  })
  const plan = await storage.plan()
  const ids = plan.items.map((item) => item.id)
  await storage.reclaim("now", ids)
  assert.deepEqual(store.asked, [], "even an old worktree verdict needs approval")
  // Tear seed 3456. A low-disk attempt cannot take the selection, and repeated approval consumes it once.
  await storage.reclaim("now", ids, "low disk")
  await Promise.all([storage.reclaim("approve", ids), storage.reclaim("approve", ids)])
  assert.deepEqual(store.asked, ["worktrees:/ok"], "Needs your OK adds those; Kept never goes")
  assert.deepEqual((await storage.plan()).items.map((item) => item.label).sort(), ["kept", "now"])
})

test("update builds: a build copy no build has used for two weeks goes, the one in use stays", async () => {
  const updates = join(root, "updates")
  const old = new Date(Date.now() - 20 * DAY)
  for (const name of ["checkout.noindex", "upstream.noindex"]) {
    await mkdir(join(updates, name, "node_modules", "pkg"), { recursive: true })
    await writeFile(join(updates, name, "package.json"), "{}")
  }
  for (const path of ["node_modules/pkg", "node_modules", "package.json", ""]) await utimes(join(updates, "checkout.noindex", path), old, old)
  const local = new LocalUpdates(new Git(), updates, "identity", () => {})
  const pruned = await local.pruneIdleCopies(14 * DAY)
  assert.deepEqual(pruned.removed, [join(updates, "checkout.noindex")])
  assert.equal(pruned.kept, 1)
  assert.equal(await exists(join(updates, "checkout.noindex")), false)
  assert.equal(await exists(join(updates, "upstream.noindex", "package.json")), true, "the copy builds use stays")
  const collector = new UpdateBuildCopies((idleMs) => local.pruneIdleCopies(idleMs))
  assert.deepEqual((await collector.collect("scheduled")).collected, 0, "nothing more to go")
})


test("Settings › Maintenance measures each folder and file at the top of Mako's folders with the system's du", { skip: process.platform === "win32" && "Windows walks instead" }, async () => {
  const measured = join(root, "measured")
  await mkdir(join(measured, "big"), { recursive: true })
  await mkdir(join(measured, ".hidden"))
  const chunk = Buffer.alloc(51 * 1024 ** 2, 1)
  await writeFile(join(measured, "big", "data"), chunk)
  await writeFile(join(measured, "loose.bin"), chunk)
  await writeFile(join(measured, ".hidden", "small"), "x")
  const storage = new MakoStorage({ roots: [measured], collectors: () => [], emit: () => {}, disk: async () => ({ freeBytes: 100 * GB, totalBytes: 926 * GB }) })
  const { parts } = await storage.measure()
  const shown = new Map(parts.map((part) => [part.id, part.bytes]))
  assert.deepEqual([...shown.keys()].sort(), ["big", "loose.bin", "rest"], "a folder and a file over 50 MB each, and what's smaller")
  assert.ok(shown.get("big")! >= chunk.length && shown.get("loose.bin")! >= chunk.length, "each counted in full")
  assert.ok(shown.get("rest")! > 0, "a hidden folder counts too")
})

test("Rewind uses only an unambiguous registered checkout for display and never books estimates as free space", async () => {
  const snapshots = fakeStore("snapshots", [row("snapshots", "owned", 2, "now", 10), row("snapshots", "shared", 1, "keep", 5)], { free: 0 })
  const storage = new MakoStorage({
    roots: [], collectors: () => [], reclaimers: () => [snapshots], emit: () => {},
    relationships: () => ({
      checkout: path => path === "/owned" ? "child" : undefined,
      title: id => id, parent: id => id === "child" ? "parent" : undefined,
    }),
  })
  const { items } = await storage.plan()
  assert.equal(items[0]?.family?.thread, "parent")
  assert.equal(items[1]?.thread, undefined)
  const outcome = await storage.reclaim("now", items.map(item => item.id))
  assert.equal(outcome.removed.length, 1)
  assert.equal(outcome.removed[0]?.bytes, 2 * GB)
  assert.equal(outcome.measuredFreeSpace, false)
  assert.equal(outcome.freedBytes, 0)
})
