import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { after, test } from "node:test"
import { CursorProvider, homePlace, SAVED_HISTORY_READERS, SessionCatalog, type ThreadRef } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { createContinuationPlanner } from "@mako/host/conversations/continuation"
import { restoringResume } from "@mako/host/conversations/kept-resume"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { storageLowBytes, type StorageCollection } from "@mako/host/contracts/storage"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { sessionRetentionDays } from "@mako/host/workspaces/worktree-retention"
import { CursorCheckpointCollector } from "@mako/host/harnesses/cursor/sdk/checkpoint-collector"
import { followHostLog } from "@mako/host/base/host-log"
import { MakoStorage, type HarnessStorage, type StorageReclaimer } from "@mako/host/usage/storage"
import { LeftoverFiles, RecordRepacks } from "@mako/host/usage/storage-collectors"

/**
 * Settings › Maintenance (`usage/storage.ts`): each folder at the top of Mako's roots, the small ones counted together; a
 * disk under the line warned about once, collected at once, and warned about again only after it had room. The Cursor
 * collector (`checkpoint-collector.ts`) sweeps in a worker, never a store a session holds, and skips a store it
 * already collected that hasn't moved. An ended Thread's Cursor agent leaves the SDK's store once Mako's records hold
 * it, never a running one or one the records lag, and its next message restores it through the kept-session resume.
 */
const scratch = await mkdtemp(join(tmpdir(), "mako-storage-"))
after(() => rm(scratch, { recursive: true, force: true }))
const GB = 1024 ** 3
/** The low line of the fixture's 926 GB disk: 5% of it, at most 30 GB. */
const STORAGE_LOW_BYTES = storageLowBytes(926 * GB)

test("parts, the warning and the collectors", async () => {
  const events: HostEvent[] = []
  const triggers: StorageCollection["trigger"][] = []
  const collector: HarnessStorage = {
    provider: "cursor",
    part: "cursor-sdk",
    collecting: () => false,
    last: () => undefined,
    async collect(trigger) {
      triggers.push(trigger)
      return { part: "cursor-sdk", at: new Date().toISOString(), trigger, freedBytes: 0, collected: 0, skipped: 0, ms: 0 }
    },
  }
  let free = 60 * GB
  const storage = new MakoStorage({
    roots: ["/user", "/data"],
    collectors: () => [collector],
    emit: (event) => events.push(event),
    measure: async (root) => root === "/user"
      ? new Map([["/user/cursor-sdk", 30 * GB], ["/user/records", 23 * GB], ["/user/views", 10 * 1024 ** 2]])
      : new Map([["/data/conversations", 2 * GB], ["/data/settings.json", 4096]]),
    disk: async () => ({ freeBytes: free, totalBytes: 926 * GB }),
  })
  const report = await storage.measure()
  assert.deepEqual(report.parts.map((part) => [part.id, part.label, part.collected]), [
    ["cursor-sdk", "Cursor agents", true],
    ["records", "Session records", false],
    ["conversations", "Conversation journals", false],
    ["rest", "Everything else", false],
  ], "the biggest first, each named, the small ones together")
  assert.equal(report.parts.at(-1)?.bytes, 10 * 1024 ** 2 + 4096)
  assert.equal(report.disk?.freeBytes, 60 * GB)

  await storage.watch()
  assert.equal(events.length, 0, "a disk with room says nothing")
  free = STORAGE_LOW_BYTES - GB
  await storage.watch()
  await storage.watch()
  assert.equal(events.length, 1, "under the line, Mako says so once")
  assert.deepEqual(events[0], { type: "notice", level: "error", message: "This Mac has 29.0 GB free.", action: { label: "Free 1.0 GB", does: "open-storage" } }, "with the one thing that fixes it: what's left to free, in Settings › Maintenance")
  assert.deepEqual(triggers, ["low disk"], "and collects without waiting for the schedule")
  free = STORAGE_LOW_BYTES + GB
  await storage.watch()
  free = STORAGE_LOW_BYTES - GB
  await storage.watch()
  assert.equal(events.length, 1, "climbing just over the line doesn't warn again")
  free = STORAGE_LOW_BYTES + 3 * GB
  await storage.watch()
  free = STORAGE_LOW_BYTES - GB
  await storage.watch()
  assert.equal(events.length, 2, "once the disk had room, running low warns again")

  await storage.free()
  assert.deepEqual(triggers.at(-1), "person")
})

test("on Windows each folder is measured by a walk on a worker, not `du`, and a link or junction is not followed", async () => {
  const root = join(scratch, "windows-root"), outside = join(scratch, "windows-outside"), nested = join(root, "nested")
  await mkdir(join(nested, "deeper"), { recursive: true })
  await mkdir(outside, { recursive: true })
  // Sparse files: a part is shown from 50 MB, and the walk counts a file's length as Windows reports it.
  await writeFile(join(nested, "deeper", "big.bin"), "")
  await truncate(join(nested, "deeper", "big.bin"), 64 * 1024 ** 2)
  await writeFile(join(nested, "beside.txt"), "x".repeat(500))
  // A second name for the same file, as Mako links a shared file on Windows: it counts once.
  await link(join(nested, "deeper", "big.bin"), join(nested, "twin.bin"))
  await writeFile(join(root, "top.txt"), "x".repeat(1234))
  await writeFile(join(outside, "elsewhere.bin"), "")
  await truncate(join(outside, "elsewhere.bin"), 80 * 1024 ** 2)
  // A junction on Windows (made without the right to make symlinks), a symlink elsewhere.
  await symlink(outside, join(root, "linked"), "junction")
  await symlink(outside, join(nested, "linked"), "junction")
  const store: StorageReclaimer = {
    store: "scratch",
    items: async () => [nested, root, join(root, "gone")].map((path) => ({ id: `scratch:${path}`, store: "scratch", path, label: path.slice(root.length) || "root", bytes: null, class: "now", reason: "" })),
    reclaim: async () => new Map(),
  }
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!
  // The process reads as Windows too, so a host that still spawned `du` fails as it does there: `nice` has no drive.
  Object.defineProperty(process, "platform", { ...platform, value: "win32" })
  try {
    const storage = new MakoStorage({ roots: [root], platform: "win32", collectors: () => [], reclaimers: () => [store], emit: () => {}, disk: async () => ({ freeBytes: 400 * GB, totalBytes: 926 * GB }) })
    const report = await storage.measure()
    assert.deepEqual(report.parts.map((part) => [part.id, part.path, part.bytes]), [["nested", nested, 64 * 1024 ** 2 + 500], ["rest", "", 1234]],
      "each top-level entry by its files' bytes, a hard-linked file once; the links count nothing and what they point at isn't walked")
    const plan = await storage.plan()
    assert.equal(plan.items[0]?.measurement?.kind, "logical")
    assert.deepEqual(plan.items.map((item) => [item.label, item.bytes]), [["root", 64 * 1024 ** 2 + 1734], ["/nested", 64 * 1024 ** 2 + 500], ["/gone", null]],
      "a reclaim item's whole folder, and none for one that isn't there")
  } finally {
    Object.defineProperty(process, "platform", platform)
  }
})

test("the low-disk notices name a Windows PC as a computer", async () => {
  const events: HostEvent[] = []
  let free = 40 * GB
  const storage = new MakoStorage({ roots: ["/user"], platform: "win32", collectors: () => [], emit: (event) => events.push(event), measure: async () => new Map(), disk: async () => ({ freeBytes: free, totalBytes: 926 * GB }) })
  // Under its line first (the step's calm notice), then under the low line (the warning).
  await storage.watch()
  free = STORAGE_LOW_BYTES - GB
  await storage.watch()
  const messages = events.flatMap((event) => event.type === "notice" ? [event.message] : [])
  assert.deepEqual(messages, ["This computer has 40.0 GB free.", "This computer has 29.0 GB free."], "each notice says \"This computer\", never \"Mac\"")
})

test("free space under its line (50 GB, or 5% of a big disk) is noticed once per step, naming the Threads keeping the most, and not again after a restart", async () => {
  const events: HostEvent[] = []
  const noticesFile = join(scratch, "storage-notices.json")
  const threads = [
    { title: "Render the trailer", bytes: 41 * GB },
    { title: "Rust port", bytes: 17.2 * GB },
    { title: "Audio stems", bytes: 9.8 * GB },
    { title: "Small one", bytes: 1 * GB },
  ].map((footprint) => ({ ...footprint, thread: ThreadIdSchema.parse(randomUUID()), parts: { scratch: footprint.bytes, data: 0, worktree: 0 }, largest: [], measuredAt: 0, step: 0 }))
  let free = 120 * GB, total = 1880 * GB
  const make = () => new MakoStorage({ roots: ["/user"], collectors: () => [], emit: (event) => events.push(event), noticesFile, threads: async () => threads, disk: async () => ({ freeBytes: free, totalBytes: total }) })
  const storage = make()
  const notices = () => events.filter((event) => event.type === "notice")
  await storage.watch()
  assert.equal(notices().length, 0, "120 GB free on a 1.88 TB disk: nothing (its line is 5%, 94 GB)")
  free = 93 * GB
  await storage.watch()
  assert.deepEqual(notices(), [{
    type: "notice", level: "info",
    message: "This Mac has 93.0 GB free. Largest Threads by estimated size: Render the trailer 41.0 GB, Rust port 17.2 GB, Audio stems 9.8 GB.",
    action: { label: "Review storage", does: "open-storage" },
  }], "under the line: one calm notice naming the three biggest Threads, with the one place that frees space")
  for (const left of [90, 80, 60, 48]) {
    free = left * GB
    await storage.watch()
  }
  assert.equal(notices().length, 1, "falling further within the step says nothing more")
  free = 46 * GB
  await make().watch()
  assert.equal(notices().length, 2, "the next step, half the line, is noticed, after a restart too")
  free = 45 * GB
  await make().watch()
  assert.equal(notices().length, 2, "and a restart doesn't notice it again")
  free = storageLowBytes(total) - GB
  const low = make()
  await low.watch()
  assert.equal(notices().length, 3, "under the low line, the low-disk pass says it, once")
  assert.equal(notices()[2]!.type === "notice" && notices()[2]!.level, "error")
  assert.match(notices()[2]!.type === "notice" ? notices()[2]!.message : "", /^This Mac has 29\.0 GB free\. Largest Threads by estimated size: Render the trailer 41\.0 GB/, "naming the biggest Threads too")
  free = 130 * GB
  await low.watch()
  free = 93 * GB
  await low.watch()
  assert.equal(notices().length, 4, "once the disk had room again, falling under the line is news again")
  assert.equal(JSON.parse(await readFile(noticesFile, "utf8")).step, Math.round(total * 0.05), "the step is kept on disk")
})

test("low disk asks for storage review without offering a bulk Done removal", async () => {
  const events: HostEvent[] = []
  const storage = new MakoStorage({ roots: ["/user"], collectors: () => [], emit: (event) => events.push(event), measure: async () => new Map(), disk: async () => ({ freeBytes: STORAGE_LOW_BYTES - GB, totalBytes: 926 * GB }) })
  await storage.watch()
  const notice = events.find((event) => event.type === "notice")
  assert.ok(notice?.type === "notice")
  assert.equal(notice.action?.does, "open-storage")
})

test("copies a process died before renaming go once it's gone and they're an hour old; nothing else does", async () => {
  const root = join(scratch, "leftovers")
  await mkdir(join(root, "folder.41.tmp"), { recursive: true })
  const hourAgo = new Date(Date.now() - 61 * 60_000)
  const write = async (name: string, old: boolean) => {
    await writeFile(join(root, name), "x".repeat(1000))
    if (old) await utimes(join(root, name), hourAgo, hourAgo)
  }
  await write("provider-profiles.json.41.tmp", true)
  await write("runtime-updates.json.42.tmp", true)
  await write("provider-profiles.json.43.tmp", false)
  await write("settings.json.tmp", true)
  await write("settings.json", true)
  const collector = new LeftoverFiles([root, join(scratch, "no-such-root")], (pid) => pid === 42)
  const pass = await collector.collect("scheduled")
  assert.deepEqual(await readdir(root).then((names) => names.sort()), ["folder.41.tmp", "provider-profiles.json.43.tmp", "runtime-updates.json.42.tmp", "settings.json", "settings.json.tmp"],
    "the dead writer's old copy went; a live writer's, a recent one, a folder and files not named for a pid stayed")
  assert.deepEqual([pass.part, pass.collected, pass.skipped, pass.freedBytes], ["rest", 1, 2, 1000])
  assert.equal(collector.last(), pass)

  const measured = await new MakoStorage({ roots: [root], collectors: () => [collector], emit: () => {}, measure: async () => new Map([[join(root, "settings.json"), 1000]]), disk: async () => ({ freeBytes: 40 * GB, totalBytes: 926 * GB }) }).measure()
  assert.deepEqual(measured.parts.map((part) => [part.id, part.collected]), [["rest", true]], "Settings › Maintenance says Mako collects the rest")
})

test("the records' repack shows as the daemon's last pass wrote it", async () => {
  const folder = join(scratch, "records")
  await mkdir(folder, { recursive: true })
  const collector = new RecordRepacks(folder)
  assert.equal((await collector.collect("person")).freedBytes, 0)
  assert.equal(collector.last(), undefined, "nothing until a pass has repacked")
  const pass = { reason: "again", pid: 1, startedAt: Date.parse("2026-11-02T10:00:00.000Z"), endedAt: Date.parse("2026-11-02T10:04:00.000Z"), sessions: 10, done: 10, held: 10, captured: 0, live: 0, gone: 0, refused: 0, failed: 0, newBytes: 0, storedBytes: 0, ms: 1, yieldedMs: 0, longestMs: 0, longestReadMs: 0 }
  const repack = { dropped: 9, droppedBytes: 3 * GB, scrubbedBytes: 0, grouped: 0, alreadyGrouped: 0, copied: 4, copiedBytes: 2 * GB, packsWritten: 2, packsRemoved: 3, packBytesBefore: 20 * GB, packBytesAfter: 19 * GB, ms: 118_000, longestTurnMs: 20, skipped: { group: true, compact: false } }
  await writeFile(join(folder, "backfill.json"), JSON.stringify({ ...pass, repack }))
  const last = await collector.collect("person")
  assert.deepEqual(last, { part: "records", at: "2026-11-02T10:04:00.000Z", trigger: "scheduled", freedBytes: GB, collected: 1, skipped: 0, ms: 118_000 }, "on the daemon's schedule, whoever asked")
  assert.equal(collector.last(), last)
  await writeFile(join(folder, "backfill.json"), JSON.stringify({ ...pass, endedAt: undefined, repack: undefined }))
  assert.equal(await collector.collect("scheduled"), last, "a pass under way leaves the last one shown")
})

const sha = (text: string) => createHash("sha256").update(text).digest("hex")
const field = (number: number, data: Buffer) => Buffer.concat([Buffer.from([(number << 3) | 2, data.length]), data])
const checkpoint = (blobId: string) => JSON.stringify({ blobId, storeKind: "local-agent-store" })

/** An idle agent from a month ago whose one run left `steps` roots behind; `updatedAt` moves its index rows' last write. */
async function agent(stateRoot: string, id: string, steps: number, { status = "IDLE", runStatus = "FINISHED", updatedAt = "2026-10-01T00:00:00.000Z" } = {}): Promise<{ path: string; directory: string }> {
  const directory = `agent-${sha(id)}`
  await mkdir(join(stateRoot, "agents", directory), { recursive: true })
  const path = join(stateRoot, "agents", directory, "store.db")
  const store = new DatabaseSync(path)
  store.exec("PRAGMA journal_mode = WAL; CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
  const put = (data: Buffer) => {
    const key = sha(data.toString("hex"))
    store.prepare("INSERT OR REPLACE INTO blobs VALUES (?, ?)").run(key, data)
    return key
  }
  const messages = Array.from({ length: 40 }, (_, at) => put(Buffer.from(JSON.stringify({ role: "user", content: `message ${at}` }))))
  const root = (count: number, step: number) => put(Buffer.concat([...messages.slice(0, count).map((key) => field(1, Buffer.from(key, "hex"))), field(9, Buffer.from(`step ${step}`))]))
  for (let step = 0; step < steps; step++) root(1 + (step % 38), step)
  const latest = root(40, steps)
  store.prepare("INSERT INTO meta VALUES ('0', ?)").run(JSON.stringify({ agentId: id, name: "Agent" }))
  store.close()
  // Last written a month ago, as the index says.
  const month = new Date("2026-10-01T00:00:00.000Z")
  await utimes(path, month, month)
  const index = new DatabaseSync(join(stateRoot, "index.db"))
  index.exec(
    "CREATE TABLE IF NOT EXISTS agents (agent_id TEXT PRIMARY KEY, workspace_ref TEXT NOT NULL, status TEXT NOT NULL, latest_checkpoint_ref_json TEXT, name TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, turn_number INTEGER NOT NULL, status TEXT NOT NULL, model TEXT, model_params_json TEXT, start_checkpoint_ref_json TEXT, latest_checkpoint_ref_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS run_events (run_id TEXT NOT NULL, seq INTEGER NOT NULL, offset TEXT NOT NULL, event_type TEXT NOT NULL, payload_json TEXT, payload_ref TEXT, idempotency_key TEXT, created_at TEXT NOT NULL, PRIMARY KEY (run_id, seq), UNIQUE(run_id, offset));"
  )
  index.prepare("INSERT INTO agents VALUES (?, '/tmp', ?, ?, 'Agent', '{}', '2026-10-01T00:00:00.000Z', ?)").run(id, status, checkpoint(latest), updatedAt)
  index.prepare("INSERT INTO runs VALUES (?, ?, 1, ?, 'auto', NULL, NULL, ?, '2026-10-01T00:00:00.000Z', ?)").run(`${id}-run`, id, runStatus, checkpoint(latest), updatedAt)
  const event = index.prepare("INSERT INTO run_events VALUES (?, ?, ?, 'run_status', '{}', NULL, NULL, '2026-10-01T00:00:00.000Z')")
  for (let seq = 0; seq < 20; seq++) event.run(`${id}-run`, seq, `o${seq}`)
  index.close()
  return { path, directory }
}

const rows = (path: string) => {
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    return Number(database.prepare("SELECT count(*) AS n FROM blobs").get()?.["n"])
  } finally {
    database.close()
  }
}

test("the Cursor collector leaves a held store alone and skips one that hasn't moved", async () => {
  const stateRoot = join(scratch, "cursor-sdk")
  const id = "44444444-4444-4444-8444-444444444444"
  const { path, directory } = await agent(stateRoot, id, 600)
  const stampsPath = join(scratch, "cursor-checkpoints.json")
  const collector = new CursorCheckpointCollector({ stateRoot, stampsPath })
  const all = rows(path)

  const release = await collector.hold([id])
  const held = await collector.collect("scheduled")
  assert.deepEqual([held.collected, held.skipped], [0, 1], "a store a session holds is skipped")
  assert.equal(rows(path), all, "and untouched")
  release()

  const pass = collector.collect("scheduled")
  assert.equal(collector.collecting(), true)
  assert.equal(collector.collect("person"), pass, "a pass asked for while one runs is that pass")
  const swept = await pass
  assert.deepEqual([swept.collected, swept.skipped], [1, 0])
  assert.equal(rows(path), all - 600, "every root no run names went, the messages and the run's root stayed")
  assert.ok(JSON.parse(await readFile(stampsPath, "utf8"))[directory], "the store's stamp is kept for the next pass")
  assert.equal(collector.last(), swept)

  const again = await collector.collect("scheduled")
  assert.deepEqual([again.collected, again.skipped], [0, 1], "a store that hasn't moved since is skipped")
})

test("an ended Thread's Cursor agent leaves the SDK's store once Mako's records hold it, and comes back with its next message", async () => {
  const home = join(scratch, "home")
  const place = homePlace(home)
  const stateRoot = join(place.userRoot, "cursor-sdk")
  const stores = new NativeStores(false)
  const ended = "55555555-5555-4555-8555-555555555555"
  const running = "66666666-6666-4666-8666-666666666666"
  const lagging = "77777777-7777-4777-8777-777777777777"
  const moving = "88888888-8888-4888-8888-888888888888"
  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString()
  const endedAgent = await agent(stateRoot, ended, 200)
  const agents = [
    { nativeId: ended, path: endedAgent.path },
    { nativeId: running, path: (await agent(stateRoot, running, 4, { status: "RUNNING", runStatus: "RUNNING", updatedAt: hourAgo })).path },
    { nativeId: lagging, path: (await agent(stateRoot, lagging, 4)).path },
    { nativeId: moving, path: (await agent(stateRoot, moving, 4)).path },
  ]
  const pathOf = (id: string) => agents.find((each) => each.nativeId === id)?.path ?? ""
  const indexRows = (id: string) => {
    const index = new DatabaseSync(join(stateRoot, "index.db"), { readOnly: true })
    try {
      return [
        index.prepare("SELECT * FROM agents WHERE agent_id = ?").all(id),
        index.prepare("SELECT * FROM runs WHERE agent_id = ?").all(id),
        index.prepare("SELECT * FROM run_events WHERE run_id LIKE ? ORDER BY seq").all(`${id}%`),
      ]
    } finally {
      index.close()
    }
  }
  const catalog = new SessionCatalog(SAVED_HISTORY_READERS.map((reader) => reader(stores, place)), {
    recordsPath: join(scratch, "home-records"), recordsHome: home, cachePath: join(scratch, "home-cache.json"),
    readBack: { readers: SAVED_HISTORY_READERS, stores },
  })
  try {
    await catalog.scan()
    const read = async () => JSON.stringify((await new CursorProvider(stores, home, place.userRoot, join(scratch, `outputs-${Math.random()}.sqlite`)).read(endedAgent.path))?.entries)
    const before = await read()
    assert.match(before, /message 0/, "the agent reads its conversation")
    const rowsBefore = indexRows(ended)

    // Every one of them ended: the records lag one (they couldn't take it), and another moves while they take it.
    const collector = new CursorCheckpointCollector({ stateRoot, stampsPath: join(scratch, "home-checkpoints.json") })
    let readable = true
    const hotDays = sessionRetentionDays({
      settings: async () => {
        if (!readable) throw new SyntaxError("Unreadable policy")
        return { mode: "preview", days: 7, kept: [] }
      },
    })
    await collector.collect("scheduled", {
      ended: () => [agents[0]],
      hotDays,
      hold: async (path) => {
        const held = await catalog.hold(path)
        readable = false
        return held
      },
    })
    assert.equal(readable, false, "the policy became unreadable while capturing a real agent")
    assert.ok(existsSync(endedAgent.path), "a failed policy read blocks removal even after capture")
    readable = true
    const said: string[] = []
    const unfollow = followHostLog((line) => said.push(`${line.message} ${JSON.stringify(line.fields ?? {})}`))
    const pass = await collector.collect("scheduled", {
      ended: (provider) => provider === "cursor" ? agents : [],
      hotDays,
      hold: async (path) => {
        if (path === pathOf(lagging)) return false
        const held = await catalog.hold(path)
        if (path === pathOf(moving)) {
          const store = new DatabaseSync(path)
          store.prepare("INSERT INTO blobs VALUES (?, ?)").run(sha("step"), Buffer.from("step"))
          store.close()
        }
        return held
      },
    })
    unfollow()
    assert.ok(said.some((line) => line.startsWith("an ended Thread's agent was kept") && line.includes(lagging) && line.includes("Mako's records don't hold it")), "one the records lag is kept, and the log says why")
    assert.ok(said.some((line) => line.startsWith("an ended Thread's agent was kept") && line.includes(moving) && line.includes("it moved while Mako's records took it")), "so is one that moved as they took it")
    const rows = indexRows(ended)
    assert.equal(existsSync(dirname(endedAgent.path)), false, "the ended agent's folder went")
    assert.deepEqual(rows.map((table) => table.length), [0, 0, 0], "and its index rows, its runs' events with them")
    for (const id of [running, lagging, moving]) assert.ok(existsSync(pathOf(id)), `${id}: a running agent, one the records lag and one that moved as they took it stay`)
    assert.deepEqual(indexRows(running).map((table) => table.length), [1, 1, 20])
    assert.ok(pass.freedBytes > 0 && pass.collected >= 1, `the pass says what it freed: ${pass.freedBytes}`)

    // The catalog lists it from Mako's records, and a reply restores it into the SDK's store before the harness resumes it.
    await catalog.scan({ emitChanges: true })
    const kept = catalog.list().find((ref) => ref.path === endedAgent.path)
    assert.ok(kept?.archived && !kept.copyOnly, "listed from its records once it left the SDK's store")
    const resume = restoringResume({
      assess: async (binding) => existsSync(binding.path ?? "") ? { kind: "resumable", record: "unknown" } : { kind: "unavailable", reason: "The Cursor session store is missing or unreadable." },
      ref: (path) => catalog.list().find((ref) => ref.path === path),
      heldElsewhere: () => null,
      installed: () => ({ version: null, offer: { kind: "manual" } }),
      restore: (path, installed) => catalog.restoreKept(path, installed),
      writers: () => null,
      foreign: (path) => catalog.foreignWrites(path),
      label: () => "Cursor",
    })
    const plan = await createContinuationPlanner({
      ref: async (path) => catalog.list().find((ref) => ref.path === path),
      live: () => ({ available: true, canResume: true }),
      assessResume: (ref: ThreadRef) => resume({ id: ref.nativeId, provider: ref.harness, nativeId: ref.nativeId, path: ref.path, coveredBlocks: 0, includesBase: false }),
      nativeInstalled: () => true,
      running: () => false,
      external: () => null,
    }).resolve(endedAgent.path)
    assert.deepEqual(plan, { transport: "live", provider: "cursor", nativeId: ended }, "the next message resumes the same agent")
    assert.ok(existsSync(endedAgent.path), "its store is back")
    assert.deepEqual(indexRows(ended), rowsBefore, "its index rows are back as they were, its runs' events with them")
    assert.equal(await read(), before, "and it reads as it did")
  } finally {
    await catalog.stop()
  }
})

test("a preview distinguishes allocation, cached readings and unknown sizes without losing Thread families", async () => {
  const store: StorageReclaimer = {
    store: "scratch",
    items: async () => ["child", "parent", "missing"].map(thread => ({
      id: thread, thread, path: thread, store: "scratch", label: thread, bytes: null, class: "keep", reason: "In use.",
    })),
    reclaim: async () => new Map(),
  }
  const storage = new MakoStorage({
    roots: [], platform: "darwin", collectors: () => [], reclaimers: () => [store], emit: () => {},
    measureFolder: async path => path === "missing" ? null : 123,
    relationships: () => ({ parent: thread => thread === "child" ? "parent" : thread === "parent" ? "root" : undefined, title: () => "Release" }),
  })
  const plan = await storage.plan()
  assert.deepEqual(plan.items[0]?.family, { thread: "root", title: "Release" })
  assert.deepEqual(plan.items[1]?.family, plan.items[0]?.family)
  assert.equal(plan.items[0]?.measurement?.kind, "allocated")
  assert.equal(plan.items[2]?.measurement, undefined)
  assert.equal((await storage.plan()).items[0]?.measurement?.cached, true)
})
