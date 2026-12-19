import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { CloudThreadIndex, searchThreadIndex } from "@mako/host/conversations/cloud-thread-index"
import { journalWords } from "@mako/host/conversations/journal-words"
import type { ArchiveSource } from "@mako/host/conversations/session-report"
import { describeThreadIndex } from "@mako/host/contracts/sync-status"
import { JOURNAL_RECORDS } from "@mako/sessions/journal-records"
import { SyncAreas, type SyncAreaReporter, type SyncOutcome } from "@mako/host/base/sync-areas"
import { describeSyncArea } from "@mako/host/contracts/sync-areas"
import { SYNC_WINDOW_MS } from "@mako/host/conversations/sync-window"
import { ThreadIndexWriteSchema, type ThreadIndexItem, type ThreadIndexQuery, type ThreadIndexRow, type ThreadIndexWrite } from "@mako/protocol/thread-index"

const account = randomUUID()
const harness = "test-alpha"

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "mako-thread-index-"))
  return { root, done: () => rmSync(root, { recursive: true, force: true }) }
}

/** A journal as the host writes one: its blocks, the turn index when it has one, and a streamed reply's appends. */
function journal(path: string, turns: { prompt: string; reply: string; tail?: string }[], indexed = true) {
  const db = new DatabaseSync(path)
  db.exec("CREATE TABLE blocks (id INTEGER PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE block_appends (block_id INTEGER NOT NULL, sequence INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (block_id, sequence))")
  if (indexed) db.exec("CREATE TABLE turn_index (id INTEGER PRIMARY KEY, type TEXT NOT NULL, steering INTEGER NOT NULL, request TEXT, message TEXT)")
  let id = 0
  for (const { prompt, reply, tail } of turns) {
    db.prepare("INSERT INTO blocks VALUES (?, ?)").run(id, JSON.stringify({ type: "user", text: prompt, id: String(id) }))
    if (indexed) db.prepare("INSERT INTO turn_index VALUES (?, 'user', 0, NULL, NULL)").run(id)
    id++
    db.prepare("INSERT INTO blocks VALUES (?, ?)").run(id++, JSON.stringify({ type: "tool", id: "t", output: "x".repeat(2000) }))
    db.prepare("INSERT INTO blocks VALUES (?, ?)").run(id++, JSON.stringify({ type: "text", text: "a first thought" }))
    db.prepare("INSERT INTO blocks VALUES (?, ?)").run(id, JSON.stringify({ type: "text", text: reply }))
    if (tail) db.prepare("INSERT INTO block_appends VALUES (?, 0, ?)").run(id, JSON.stringify(tail))
    id++
  }
  db.close()
}

test("a journal's words are its prompts and final replies, newest first, read off the host's thread and masked", async () => {
  const { root, done } = scratch()
  try {
    const indexed = join(root, "a.sqlite")
    const legacy = join(root, "b.sqlite")
    journal(indexed, [
      { prompt: "Survey the connection token paths", reply: "The token is read in two places" },
      { prompt: "Use the key sk-ant-abcdefghijklmnopqrstuvwxyz0123 from /Users/someone/secrets/key.txt", reply: "Pushed backend work at", tail: " the gateway" },
    ])
    journal(legacy, [{ prompt: "An older journal without a turn index", reply: "Still found" }], false)
    const [words, older, missing] = await journalWords([indexed, legacy, join(root, "missing.sqlite")], 8_000)
    assert.ok(words)
    const lines = words.split("\n")
    assert.match(lines[0]!, /^Use the key/, "the newest turn comes first")
    assert.equal(lines[1], "Pushed backend work at the gateway", "a streamed reply includes what was appended to it")
    assert.deepEqual(lines.slice(2), ["Survey the connection token paths", "The token is read in two places"])
    assert.doesNotMatch(words, /sk-ant-abcdef|\/Users\/someone|a first thought|xxxx/, "no key, no home folder, no tool output, only the last reply")
    assert.equal(older, "An older journal without a turn index\nStill found")
    assert.equal(missing, undefined)
    assert.ok(((await journalWords([indexed], 40))[0]?.length ?? 99) <= 40, "words are cut to the row's limit")
  } finally {
    done()
  }
})

function source(thread: string, activity: number, fields: Partial<ArchiveSource> = {}): ArchiveSource {
  return { session: randomUUID(), thread, conversation: randomUUID(), harness, nativeId: randomUUID(), generation: 1,
    activityAt: new Date(activity).toISOString(), kind: "journal", ...fields }
}

/** An account's index as the gateway keeps it, in memory: what device B reads while device A is off. */
function fakeAccount() {
  const rows = new Map<string, ThreadIndexRow & { device: string }>()
  const writes: ThreadIndexWrite[] = []
  const refuse = new Set<string>()
  return {
    rows, writes, refuse, supported: true,
    publish(page: ThreadIndexWrite) {
      writes.push(ThreadIndexWriteSchema.parse(page))
      const refused = page.rows.filter(row => refuse.has(row.thread)).map(row => row.thread)
      for (const row of page.rows) if (!refuse.has(row.thread)) rows.set(row.thread, { ...row, device: page.device })
      for (const thread of page.withdrawn ?? []) rows.delete(thread)
      const held = [...rows.values()].filter(row => row.device === page.device).length
      return { taken: page.rows.map(row => row.thread).filter(id => !refuse.has(id)), refused, held }
    },
    page(query: ThreadIndexQuery) {
      const words = query.text?.toLowerCase().split(/\s+/) ?? []
      const found = [...rows.values()].filter(row => words.every(word => `${row.title ?? ""} ${row.text ?? ""}`.toLowerCase().includes(word)))
        .sort((a, b) => b.activity - a.activity)
      return { rows: found.map(({ text: _text, ...item }) => item satisfies ThreadIndexItem) }
    },
  }
}

/** A sync area that keeps nothing but what the test asks for. */
function quietArea(reports: Partial<Pick<SyncAreaReporter, "outcome" | "stands">> = {}): SyncAreaReporter {
  return { outcome: () => {}, stands: () => {}, heard: () => {}, op: () => ({ end: () => {} }), ...reports }
}

function device(cloud: ReturnType<typeof fakeAccount>, file: string, journals: string, words?: (paths: readonly string[]) => Promise<(string | undefined)[]>) {
  const id = randomUUID()
  const lines: ({ kind: "outcome" | "stands" } & SyncOutcome)[] = []
  const later: (() => void)[] = []
  let clock = 1_000_000
  const index = new CloudThreadIndex({
    account: () => ({ accountId: () => account, deviceId: async () => id,
      publishThreadIndex: async page => cloud.supported ? cloud.publish(page) : undefined }),
    project: async folder => folder === "/Users/someone/tools" ? "github.com/example/tools" : undefined,
    cold: (_harness, nativeId) => nativeId.startsWith("cold-"),
    journals, file, now: () => (clock += 10_000),
    ...words && { words: paths => words(paths) },
    area: quietArea({ outcome: report => lines.push({ kind: "outcome", ...report }), stands: report => lines.push({ kind: "stands", ...report }) }),
    later: run => later.push(run),
  })
  const step = async () => {
    const run = later.shift()
    assert.ok(run, "a later batch was scheduled")
    run()
    await new Promise(resolve => setImmediate(resolve))
    await index.update(latest)
  }
  let latest: ArchiveSource[] = []
  return { id, index, lines, later, step, update: (archive: ArchiveSource[]) => index.update(latest = archive) }
}

test("every Thread goes, at any age, newest first, a batch at a time; a restart sends only what changed", async () => {
  const { root, done } = scratch()
  try {
    const cloud = fakeAccount()
    const file = join(root, "sent.json")
    const now = Date.now()
    const threads = Array.from({ length: 130 }, () => randomUUID())
    const archive = threads.flatMap((thread, n) => {
      const at = now - n * SYNC_WINDOW_MS
      return n === 0
        ? [source(thread, at, { threadTitle: "Hybrid ML-DSA device trust", project: { folder: "/Users/someone/tools" } }), source(thread, at - 5, { kind: "native", createdAt: new Date(at - 99).toISOString() })]
        : [source(thread, at, { nativeId: n % 2 ? `cold-${n}` : randomUUID() })]
    })
    const a = device(cloud, file, root, async paths => paths.map(() => "words from the journal"))
    await a.update(archive)
    assert.equal(cloud.writes.length, 4, "a hundred Threads in pages of 25")
    assert.deepEqual(a.index.status(), { total: 130, held: 100, waiting: 30 })
    assert.equal(describeThreadIndex(a.index.status()), "In the account: 100 of 130 Threads, 30 waiting")
    await a.step()
    assert.deepEqual(a.index.status(), { total: 130, held: 130, waiting: 0 })
    assert.equal(describeThreadIndex(a.index.status()), "In the account: 130 of 130 Threads")
    assert.equal(a.later.length, 0, "nothing more is scheduled")
    const sent = cloud.writes.flatMap(write => write.rows)
    assert.deepEqual(sent.map(row => row.thread), threads, "newest first, each once")
    const first = cloud.rows.get(threads[0]!)!
    assert.equal(first.title, "Hybrid ML-DSA device trust")
    assert.equal(first.project, "github.com/example/tools")
    assert.equal(first.sessions.length, 2)
    assert.equal(first.created, now - 99)
    assert.equal(first.text, undefined, "the journal files don't exist here, so nothing was read")
    assert.equal(cloud.rows.get(threads[1]!)?.state, "cold")
    assert.equal(cloud.rows.get(threads[2]!)?.state, "hot")
    assert.deepEqual(a.lines.filter(line => line.kind === "outcome").map(line => [line.outcome, line.fields?.sent, line.pending, line.said]),
      [["pending", 100, 30, "In the account: 100 of 130 Threads, 30 waiting"], ["ok", 30, 0, "In the account: 130 of 130 Threads"]],
      "each publication is one line, and Diagnostics' line says how many of this Mac's Threads the account holds")

    const before = cloud.writes.length
    let clock = Date.now()
    const again = new CloudThreadIndex({
      account: () => ({ accountId: () => account, deviceId: async () => a.id, publishThreadIndex: async page => cloud.publish(page) }),
      project: async folder => folder === "/Users/someone/tools" ? "github.com/example/tools" : undefined,
      cold: (_harness, nativeId) => nativeId.startsWith("cold-"), journals: root, file, now: () => (clock += 10_000), area: quietArea(), later: () => {},
    })
    await again.update(archive)
    assert.equal(cloud.writes.length, before, "a restart remembers what the account took")
    const renamed = archive.map(row => row.thread === threads[5] ? { ...row, threadTitle: "Renamed" } : row)
    await again.update(renamed)
    assert.deepEqual(cloud.writes.at(-1)?.rows.map(row => row.title), ["Renamed"], "only the changed Thread goes again")
  } finally {
    done()
  }
})

test("a Thread is withdrawn only after two full reports without it, never on an empty one, and a refusal isn't repeated", async () => {
  const { root, done } = scratch()
  try {
    const cloud = fakeAccount()
    const [kept, leaving, moved] = [randomUUID(), randomUUID(), randomUUID()]
    cloud.refuse.add(moved)
    const a = device(cloud, join(root, "sent.json"), root)
    const all = [source(kept, Date.now()), source(leaving, Date.now() - 1), source(moved, Date.now() - 2)]
    await a.update(all)
    assert.equal(cloud.rows.size, 2)
    await a.update([])
    assert.equal(cloud.writes.at(-1)?.withdrawn, undefined, "a report with no Threads (the catalog not ready) withdraws nothing")
    const without = all.filter(row => row.thread !== leaving)
    const writes = cloud.writes.length
    await a.update(without)
    assert.equal(cloud.writes.length, writes, "one report short of a Thread doesn't withdraw it, and the refused row isn't sent again")
    await a.update(without)
    assert.deepEqual(cloud.writes.at(-1)?.withdrawn, [leaving])
    assert.deepEqual([...cloud.rows.keys()], [kept])
  } finally {
    done()
  }
})

test("a journal's backup record never makes a row or a Session of one", async () => {
  const { root, done } = scratch()
  try {
    const cloud = fakeAccount()
    const [thread, backupOnly] = [randomUUID(), randomUUID()]
    const backup = (of: string) => source(of, Date.now(), { harness: JOURNAL_RECORDS, nativeId: randomUUID() })
    const a = device(cloud, join(root, "sent.json"), root)
    await a.update([source(thread, Date.now() - 1), backup(thread), backup(backupOnly)])
    assert.deepEqual([...cloud.rows.keys()], [thread], "a Thread with only a backup has no row")
    assert.deepEqual(cloud.rows.get(thread)?.sessions.map(session => session.harness), [harness], "and a row names only its Sessions")
    assert.equal(cloud.rows.get(thread)?.harness, harness, "even when the backup is newer")
  } finally {
    done()
  }
})

test("a cloud without the index, or no sign-in, sends nothing and says why", async () => {
  const { root, done } = scratch()
  try {
    const cloud = fakeAccount()
    cloud.supported = false
    const a = device(cloud, join(root, "sent.json"), root)
    await a.update([source(randomUUID(), Date.now())])
    assert.equal(a.index.status().off, "unsupported")
    assert.equal(describeThreadIndex(a.index.status()), "This Mac's Threads go to the account once its service is updated.")
    const signedOut = new CloudThreadIndex({ account: () => undefined, project: async () => undefined, cold: () => false, journals: root, file: join(root, "x.json") })
    await signedOut.update([source(randomUUID(), Date.now())])
    assert.equal(signedOut.status().off, "signed-out")
  } finally {
    done()
  }
})

test("a Thread made on device A, older than the window, is found by its words from device B while A is off", async () => {
  const { root, done } = scratch()
  try {
    const cloud = fakeAccount()
    const conversation = randomUUID()
    journal(join(root, `${conversation}.sqlite`), [{ prompt: "Keep the job object so the pid survives", reply: "Done: the Windows job holds it" }])
    const thread = randomUUID()
    const a = device(cloud, join(root, "sent.json"), root)
    await a.update([source(thread, Date.now() - 30 * 86_400_000, { conversation, threadTitle: "Windows startup check" })])
    // Device A is off from here: device B reads the account alone.
    const b = { accountId: () => account, threadIndexPage: async (query: ThreadIndexQuery) => cloud.page(query) }
    const found = await searchThreadIndex(b, { text: "job object" })
    assert.deepEqual(found?.rows.map(row => [row.thread, row.title, row.device]), [[thread, "Windows startup check", a.id]])
    assert.deepEqual(found?.rows[0]?.sessions.map(item => item.conversation), [conversation], "the coordinates its reading copy opens by")
  } finally {
    done()
  }
})

test("Diagnostics › Sync says how many of this Mac's Threads the account holds, in the area's own words", async () => {
  const areas = new SyncAreas()
  const stop = areas.follow()
  try {
    const { root, done } = scratch()
    try {
      const cloud = fakeAccount()
      const index = new CloudThreadIndex({
        account: () => ({ accountId: () => account, deviceId: async () => randomUUID(), publishThreadIndex: async page => cloud.publish(page) }),
        project: async () => undefined, cold: () => false, journals: root, file: join(root, "sent.json"), later: () => {},
      })
      await index.update([source(randomUUID(), Date.now() - 1000)])
      const reading = areas.readings().areas.find(area => area.area === "thread-index")
      assert.ok(reading)
      assert.equal(describeSyncArea(reading, areas.readings().at), "In the account: 1 of 1 Thread · last done just now")
    } finally {
      done()
    }
  } finally {
    stop()
  }
})
