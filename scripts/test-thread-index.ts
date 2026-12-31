import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { ThreadRef } from "@mako/sessions"
import type { Entry } from "@mako/sessions"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { ThreadIndexAnswer } from "@mako/host/contracts/thread-index"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadIndex } from "@mako/host/threads/thread-index"
import { ftsQuery, ThreadIndexStore } from "@mako/host/threads/thread-index-store"
import { journalExcerpt } from "@mako/host/threads/thread-index-text"
import { serveReader, type ReaderPost } from "@mako/host/threads/thread-index-reader-worker"

/**
 * The Thread index (`docs/thread-index.md`): a Thread of any age is found by its name and by a phrase of its replies,
 * from the journals and the Thread store as they are on disk; the backfill resumes where it stopped and skips what it
 * read; the index outlives its host; a rename and a deletion reach it.
 */
const root = mkdtempSync(join(tmpdir(), "mako-thread-index-"))
const journals = join(root, "conversations")
const storePath = join(root, "threads.sqlite")
const indexPath = join(root, "thread-index.sqlite")
const actor = { kind: "service", name: "migration" } as const
const DAY = 24 * 60 * 60 * 1000
const now = Date.now()

function snapshot(conversation: string, title: string, blocks: Entry[], at: number): LiveSnapshot {
  return {
    session: { id: conversation, harness: "codex", nativeId: `native-${conversation}`, cwd: "/Users/someone/project", title, status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
    revision: 1, createdAt: at, base: null, blocks, permissions: [], requests: [],
  }
}

async function journal(conversation: string, title: string, blocks: Entry[], at: number): Promise<void> {
  const saved = new LiveJournal(journals, conversation)
  saved.commit(snapshot(conversation, title, blocks, at))
  await saved.close()
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 15_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await sleep(50)
  }
}

try {
  // Journal versions can advance past the excerpt cap. Only new words
  // or a new owner need to change the full-text index.
  {
    const path = join(root, "excerpts.sqlite")
    const store = new ThreadIndexStore(path)
    store.upsert([{ thread: "one", origin: "local" }, { thread: "two", origin: "local" }])
    const changes = () => store.db.prepare("SELECT total_changes() AS n").get()!.n
    const key = "journal:source"
    store.setText(key, "one", "v1", "lighthouse 🌊")
    const before = Number(changes())
    store.setText(key, "one", "v1", "lighthouse 🌊")
    assert.equal(changes(), before, "an identical refresh writes nothing")
    store.setText(key, "one", "v2", "lighthouse 🌊")
    assert.equal(changes(), before + 1, "only the source version changes")
    assert.equal(store.textVersions("journal:").get(key), "v2")
    assert.throws(() => store.write(() => {
      store.setText(key, "one", "v3", "lighthouse 🌊")
      store.setText(key, "two", "v4", "rollback")
      throw new Error("abort batch")
    }), /abort batch/)
    assert.equal(store.textVersion(key), "v2")
    assert.equal(store.search({ query: "lighthouse" }).hits[0]?.thread, "one")
    assert.equal(store.search({ query: "rollback" }).total, 0)
    store.setText(key, "one", "v2", "seaside")
    assert.equal(store.search({ query: "lighthouse" }).total, 0, "a version alone cannot prove equality")
    store.setText(key, "two", "v2", "seaside")
    store.setText(key, "two", "v3", "seaside")
    store.close()

    const reopened = new ThreadIndexStore(path)
    assert.equal(reopened.textVersion(key), "v3")
    assert.deepEqual(reopened.search({ query: "seaside" }).hits.map((hit) => hit.thread), ["two"])
    reopened.forget(["two"])
    assert.equal(reopened.textVersion(key), undefined)
    assert.equal(reopened.search({ query: "seaside" }).total, 0)
    reopened.close()
  }

  // ── The excerpt: the opening prompt, the newest reply, then older turns; a steer is no turn of its own. ──
  const old = randomUUID()
  const blocks: Entry[] = [
    { type: "user", id: "u1", text: "Make the gateway's connection tokens post-quantum" },
    { type: "tool", id: "t1", name: "shell", status: "completed", output: "x".repeat(50_000) },
    { type: "text", id: "r1", text: "Survey first: the token paths and their sizes." },
    { type: "user", id: "s1", steeringFor: "u2", text: "[mako · from your Fins] noise that isn't a turn" },
    { type: "user", id: "u2", text: "Ship it" },
    { type: "tool", id: "t2", name: "shell", status: "completed", output: "y".repeat(50_000) },
    { type: "text", id: "r2", text: "Pushed backend work at `942202dd`; heavy-test lane released." },
  ]
  await journal(old, "ML-DSA gateway tokens", blocks, now - 15 * DAY)
  {
    const db = new DatabaseSync(join(journals, `${old}.sqlite`), { readOnly: true })
    const excerpt = journalExcerpt(db)
    db.close()
    assert.equal(excerpt.title, "ML-DSA gateway tokens")
    assert.equal(excerpt.turns, 2, "a steer begins no turn")
    assert.match(excerpt.text, /post-quantum/, "the opening prompt")
    assert.match(excerpt.text, /Pushed backend work at/, "the newest final reply")
    assert.match(excerpt.text, /Survey first/, "an older reply")
    assert.doesNotMatch(excerpt.text, /noise that isn't a turn|xxxxx/, "neither a steer nor a tool's output")
  }

  // A long Thread keeps a few KB: what's said last first.
  const long = randomUUID()
  const many: Entry[] = []
  for (let turn = 0; turn < 300; turn += 1) {
    many.push({ type: "user", id: `p${turn}`, text: `Prompt number ${turn} ${"words ".repeat(80)}` })
    many.push({ type: "text", id: `a${turn}`, text: `Answer number ${turn} ${"more ".repeat(150)}` })
  }
  await journal(long, "A long Thread", many, now - 40 * DAY)

  // ── The Thread store places both journals in Threads, one of them renamed by the person. ──
  const threads = new ThreadStore(storePath, { realPath: (path) => path })
  const oldThread = threads.registerJournal({ conversationId: old, createdAt: now - 15 * DAY, harness: "codex", bindings: [] }, actor).thread
  const longPlaced = threads.registerJournal({ conversationId: long, createdAt: now - 40 * DAY, harness: "codex", bindings: [] }, actor)
  const longThread = longPlaced.thread
  const deviceId = threads.deviceId
  threads.close()

  // ── The store: what a search finds, and how fast its query is built. ──
  assert.equal(ftsQuery("ML-DSA gateway"), '"ml dsa"* AND "gateway"*')
  assert.equal(ftsQuery('"pushed backend" work'), '"pushed backend"* AND "work"*')
  assert.equal(ftsQuery("  ** "), undefined)

  // ── The reader, as its worker runs it: a resumable backfill. ──
  const posts: ReaderPost[] = []
  const reader = serveReader((post) => posts.push(post))
  const done = () => posts.findLast((post): post is Extract<ReaderPost, { type: "journals-done" }> => post.type === "journals-done")
  reader({ type: "journals", batch: 1, root: journals, ids: [old], versions: {} })
  assert.equal(done()?.read, 1, "a backfill stopped after one journal")
  const read = posts.flatMap((post) => post.type === "journals" ? post.items : [])
  // What it read was kept: the next pass is given those versions and reads only the rest.
  reader({ type: "journals", batch: 2, root: journals, versions: Object.fromEntries(read.map((item) => [item.conversation, item.version])) })
  assert.deepEqual([done()?.read, done()?.skipped], [1, 1], "resumes with the journal it hadn't read")
  reader({ type: "journals", batch: 3, root: journals, versions: Object.fromEntries(posts.flatMap((post) => post.type === "journals" ? post.items : []).map((item) => [item.conversation, item.version])) })
  assert.deepEqual([done()?.read, done()?.skipped], [0, 2], "and reads nothing that didn't change")
  reader({ type: "local", store: storePath, device: deviceId })
  const local = posts.findLast((post) => post.type === "local")
  assert.ok(local?.type === "local" && local.patches.length === 2 && new Map(local.journals).get(old) === oldThread, "the Thread store's Threads and journals")
  reader({ type: "local", store: storePath, device: deviceId })
  const again = posts.findLast((post) => post.type === "local")
  assert.ok(again?.type === "local" && again.patches.length === 0 && again.gone.length === 0, "a second look sends only what changed")

  // ── The host's side, with both workers, over the files on disk. ──
  const nativePath = "/Users/someone/.claude/projects/p/unplaced.jsonl"
  const nativeRef: ThreadRef = { path: nativePath, harness: "claude", nativeId: "unplaced", title: "Rotate the signing keys", cwd: "/Users/someone/other", updatedAt: new Date(now - 90 * DAY).toISOString() }
  let refs: ThreadRef[] = [nativeRef]
  const cloudThread = randomUUID()
  const deps = {
    path: indexPath, store: storePath, journals, device: () => deviceId,
    catalogRows: () => refs, catalogRef: (path: string) => refs.find((ref) => ref.path === path),
    archived: () => new Set<string>(), placement: () => undefined, edges: () => () => undefined,
    // The account's index, as the cloud history publishes it: another device's Thread, found by its words.
    cloudSearch: async (text: string) => text === "launcher" ? [{
      thread: cloudThread, device: randomUUID(), harness: "codex", title: "Bo's launcher", project: "github.com/o/r", created: now - 60 * DAY,
      activity: now - 50 * DAY, state: "cold" as const, sessions: [], snippet: "the launcher keeps its job object",
    }] : [],
  }
  let index = new ThreadIndex(deps)
  index.start()
  const find = (query: string) => index.search({ query, archived: "include" })
  await until(async () => (await find("ML-DSA")).complete, "the first backfill")
  // Whole means whole: the backfill is said done only after its last excerpts are written.
  const written = new DatabaseSync(indexPath, { readOnly: true })
  assert.equal(Number(written.prepare("SELECT count(*) AS n FROM texts WHERE key LIKE 'journal:%'").get()?.n), 2, "every journal's excerpt, once complete")
  written.close()
  const has = (answer: ThreadIndexAnswer, thread: string) => answer.hits.some((hit) => hit.thread === thread)
  assert.ok(has(await find("ML-DSA gateway tokens"), oldThread), "a 15-day-old Thread by its name")
  const phrase = await find("Pushed backend work at")
  assert.ok(has(phrase, oldThread), "and by a phrase of its final reply")
  assert.match(phrase.hits.find((hit) => hit.thread === oldThread)?.snippet ?? "", /backend/, "with the words around it")
  assert.ok(has(await find("kens"), oldThread), "a part of a word in its name, as the rail's search always found it")
  assert.ok(has(await find(oldThread.slice(0, 8)), oldThread), "the head of its ID")
  assert.ok(has(await find("Answer number 299"), longThread), "a long Thread's newest reply")
  await until(async () => has(await find("signing keys"), "session:claude:unplaced"), "an unplaced native session from the catalog")
  assert.equal((await find("signing keys")).hits.find((hit) => hit.thread === "session:claude:unplaced")?.mention, "thread:claude:unplaced",
    "a hit the catalog lists carries what an @-mention writes for it")
  // Journals written just now were worked in just now; the native session three months ago.
  const older = await index.older({ before: now - 20 * DAY })
  assert.deepEqual([older.total, older.hits.map((hit) => hit.thread)], [1, ["session:claude:unplaced"]], "the rail's Older Threads: only those before what it lists")
  const every = await index.older({ before: Date.now() + DAY })
  assert.equal(every.hits.at(-1)?.thread, "session:claude:unplaced", "newest first")
  const opened = await index.open("session:claude:unplaced")
  assert.ok(opened.kind === "ref" && opened.ref.path === nativePath, "a hit opens by its native session's row")
  const openedJournal = await index.open(oldThread)
  assert.deepEqual(openedJournal, { kind: "conversation", conversation: old, thread: oldThread }, "or by its journal")
  const timed = await find("gateway tokens")
  assert.ok(timed.ms < 50, `a search answers in under 50 ms (${timed.ms.toFixed(1)})`)

  // Another device's Threads, as the account lists them, and never this device's own.
  await index.ingestRemote("cloud", [
    { thread: randomUUID(), device: randomUUID(), title: "Windows startup check", activityAt: now - 30 * DAY, text: "The launcher waits for the job object" },
    { thread: oldThread, device: deviceId, title: "Shadowed", activityAt: now },
  ])
  const remote = await find("job object")
  assert.equal(remote.hits[0]?.state, "remote", "a remote Thread by what was said in it")
  assert.ok(!(await find("Shadowed")).hits.length, "this device's own row isn't replaced by the account's")

  // The account's index answers behind the local one; what it found is here for the next search.
  await find("launcher")
  await until(async () => has(await find("launcher"), cloudThread), "the account's hit")
  assert.equal((await find("launcher")).hits.find((hit) => hit.thread === cloudThread)?.state, "remote")

  // A rename reaches the index at once.
  const renamed = new ThreadStore(storePath, { realPath: (path) => path })
  renamed.renameThread({ operationId: randomUUID(), thread: oldThread, title: "Post-quantum tokens", actor })
  renamed.close()
  index.titlesChanged([{ thread: oldThread, title: "Post-quantum tokens", source: "user" }])
  await until(async () => has(await find("Post-quantum"), oldThread), "the rename")

  // The index outlives its host: a new one answers at once, whole, and reads no journal again.
  await index.stop()
  index = new ThreadIndex(deps)
  index.start()
  const restarted = await find("Pushed backend")
  assert.ok(restarted.complete && has(restarted, oldThread), "after a restart, before any journal is read again")
  assert.ok(has(await find("Post-quantum"), oldThread), "with the name it was given")

  // A Thread back from the cloud: its session file still names the machine's folder until its harness opens it here. The
  // conversation's own folder is where the Thread works, and what a search shows.
  const folderOf = async () => (await find("Pushed backend")).hits.find((hit) => hit.thread === oldThread)?.folder
  const worksIn = await folderOf()
  assert.ok(worksIn, "a Thread's folder, as its journal has it")
  const back: ThreadRef = { path: "/Users/someone/.codex/sessions/back.jsonl", harness: "codex", nativeId: "back", threadId: oldThread, title: "Back from the cloud", cwd: "/home/mako/repos/octocat/hello-world", updatedAt: new Date(now + DAY).toISOString() }
  refs = [nativeRef, back]
  index.catalogChanged()
  const pathOf = () => {
    const db = new DatabaseSync(indexPath, { readOnly: true })
    const row = db.prepare("SELECT path FROM threads WHERE thread = ?").get(oldThread)
    db.close()
    return row?.path
  }
  await until(async () => pathOf() === back.path, "its session file's row")
  assert.equal(await folderOf(), worksIn, "still the folder here")
  // A conversation that moves to a worktree takes its Thread's folder with it.
  {
    const store = new ThreadIndexStore(join(root, "folders.sqlite"))
    const row = { thread: oldThread, origin: "local" as const }
    store.upsert([{ ...row, conversation: old, label: "Moved about", folder: "/Users/someone/project" }])
    store.upsert([{ ...row, path: back.path, folder: back.cwd }])
    store.upsert([{ ...row, conversation: old, folder: "/Users/someone/worktree" }])
    assert.equal(store.search({ query: "Moved about" }).hits[0]?.folder, "/Users/someone/worktree")
    store.close()
  }

  // A Thread the person filed under another, then took back out (Undo): the event every window hears of it reads its
  // row's parent again at once, both ways, with no restart and no wait for the store's slow resync.
  const parentOf = () => {
    const db = new DatabaseSync(indexPath, { readOnly: true })
    const row = db.prepare("SELECT parent FROM threads WHERE thread = ?").get(oldThread)
    db.close()
    return row?.parent ?? null
  }
  const filing = new ThreadStore(storePath, { realPath: (path) => path })
  filing.keepEdge({
    child: oldThread, parent: longThread, parentSession: longPlaced.session, name: "tokens", role: "worker", origin: "attached",
    asked: { brief: { objective: "A Thread the person moved in." } }, op: `gather:${longThread}:${oldThread}`, startedBy: filing.person(), createdAt: now,
  })
  index.heard({ type: "thread-parents", changes: [{ thread: oldThread, parent: { thread: longThread, session: longPlaced.session } }] })
  await until(async () => parentOf() === longThread, "the filed Thread's parent")
  assert.ok(filing.releaseEdge(oldThread), "Undo takes its edge back out")
  filing.close()
  index.heard({ type: "thread-parents", changes: [{ thread: oldThread, parent: null }] })
  await until(async () => parentOf() === null, "the parent to clear after Undo")

  // A Thread gone from the Thread store (merged into another) leaves the index.
  const merged = new DatabaseSync(storePath)
  merged.prepare("UPDATE threads SET merged_into = ? WHERE id = ?").run(oldThread, longThread)
  merged.close()
  index.threadsChanged()
  await until(async () => !has(await find("Answer number 299"), longThread), "the merged Thread to leave")

  // The catalog's row gone, its unplaced session goes too. (A catalog that lists nothing at all isn't trusted to
  // have lost everything: at a host's start it hasn't listed yet.)
  const otherRef: ThreadRef = { ...nativeRef, path: "/Users/someone/.claude/projects/p/other.jsonl", nativeId: "other", title: "Tune the parser" }
  refs = [otherRef]
  index.catalogChanged()
  await until(async () => !has(await find("signing keys"), "session:claude:unplaced"), "the native session to leave")

  // One removed while no host ran goes at the next start's first look at the catalog.
  refs = [nativeRef, otherRef]
  index.catalogChanged()
  await until(async () => has(await find("signing keys"), "session:claude:unplaced"), "the native session back")
  await index.stop()
  refs = [otherRef]
  index = new ThreadIndex(deps)
  index.start()
  await until(async () => !has(await find("signing keys"), "session:claude:unplaced") && has(await find("Tune the parser"), "session:claude:other"),
    "a session removed while no host ran to leave")
  await index.stop()

  // The file is the store's alone, and a reopened store reads it as it was left.
  const reopened = new ThreadIndexStore(indexPath)
  assert.ok(reopened.search({ query: "post-quantum" }).hits.some((hit) => hit.thread === oldThread))
  reopened.close()
  console.log("thread index: OK")
} finally {
  rmSync(root, { recursive: true, force: true })
}
