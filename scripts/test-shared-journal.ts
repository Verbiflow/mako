import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { connect, createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { Git } from "@mako/git"
import type { ActivityMark, ReportedCall } from "@mako/protocol"
import { acquireHostLock } from "@mako/host/base/host-lock"
import { HostJobs } from "@mako/host/base/host-jobs"
import type { LiveBatch } from "@mako/host/contracts/live-conversations"
import { openAttribution, type Attribution, type TreeWatcher } from "@mako/host/attribution/index"
import { SHARED_FORMAT, WIRE_FORMAT, SharedJournal, ownerAddress, sharedJournalFolder, type JournalWrites, type OwnedJournal } from "@mako/host/attribution/shared-journal"
import { JournalStore } from "@mako/host/attribution/journal-store"
import { hunks, storedView } from "@mako/host/attribution/queries"
import { ranOut } from "./lib/ran-out.ts"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * One record of changes per device: two hosts on one Mac (the installed app
 * and a dev profile) share one journal. The first to start owns it and runs
 * the watching; the other sends it its agents' work and reads the file. When
 * the owner exits, however it exits, the other takes over without losing a
 * turn that was running. Scratch repositories only.
 */

const git = new Git()

/** A scratch repository with one commit. */
function repository(): string {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "mako-shared-journal-repo-")))
  const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" })
  run("init", "-q", "-b", "main")
  run("config", "user.email", "test@example.com")
  run("config", "user.name", "Test")
  writeFileSync(join(repo, "a.ts"), "export const a = 1\n")
  writeFileSync(join(repo, "b.ts"), "export const b = 1\n")
  writeFileSync(join(repo, "c.ts"), "export const c = 1\n")
  run("add", "-A")
  run("commit", "-q", "-m", "base")
  return repo
}

/** A watcher this process drives by hand: only the owner's tracker listens, as only it watches. */
function handWatcher() {
  const listeners = new Map<string, Set<(paths: string[]) => void>>()
  const watch: TreeWatcher = (root, changed) => {
    const set = listeners.get(root) ?? new Set()
    listeners.set(root, set)
    set.add(changed)
    return { ready: Promise.resolve(), close: () => set.delete(changed) }
  }
  const emit = (path: string) => {
    for (const [root, set] of listeners) if (path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)) for (const changed of set) changed([path])
  }
  return { watch, emit }
}

/** A host: its own data folder, the shared user root, and the Thread its one conversation belongs to. */
function host(userRoot: string, repo: string, thread: string, watch: TreeWatcher, label: string) {
  const dataRoot = mkdtempSync(join(tmpdir(), `mako-shared-journal-${label}-`))
  const conversation = `${thread}-conversation`
  return openAttribution({
    dataRoot,
    userRoot,
    label,
    git,
    watch,
    jobs: new HostJobs(),
    stores: () => [],
    placement: (id) => (id === conversation ? { thread, session: `${thread}-session` } : undefined),
    session: (id) => (id === conversation ? { cwd: repo, harness: "claude", record: join(dataRoot, `${thread}.jsonl`) } : undefined),
  })
}

let revision = 0
const batch = (thread: string, fields: Partial<LiveBatch>): LiveBatch => ({ id: `${thread}-conversation`, revision: ++revision, updates: [], ...fields })

async function until(what: string, check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting: ${what}`)
    await new Promise((done) => setTimeout(done, 20))
  }
}

function readHunks(journal: Attribution, repo: string) {
  const store = JournalStore.open(journal.sharing().path, { device: "test", readOnly: true })
  try {
    return hunks(storedView(store), repo)
  } finally {
    store.close()
  }
}

function certainties(journal: Attribution) {
  const store = JournalStore.open(journal.sharing().path, { device: "test", readOnly: true })
  try {
    return store.certaintyMix()
  } finally {
    store.close()
  }
}

// Read from the journal's file, as a host that follows it does.
const authorOf = (journal: Attribution, repo: string, path: string) =>
  readHunks(journal, repo).find((hunk) => hunk.path === path)?.writers.map((writer) => `${writer.certainty}${"thread" in writer && writer.thread ? `:${writer.thread}` : ""}`)

// On Windows an owner listens on a pipe it draws and proves itself on, published under its family's name
// (`@mako/lazy/private-pipe`): a bare socket on the address itself, as this case's stand-in makes or opens, is nothing a
// host there would talk to. The owner and follower of that are checked by `test-windows-pipes.ts` and the cases above.
const rawSocket = process.platform === "win32" ? { skip: "its stand-in speaks on the bare address, which Windows hosts never use" } : {}

if (process.argv[2] === "owner-child") {
  // A host in its own process, to be killed outright.
  const [, , , userRoot, repo] = process.argv
  const journal = await host(userRoot!, repo!, "TC", handWatcher().watch, "child")
  process.stdout.write(`role:${journal.sharing().role}\n`)
  setInterval(() => undefined, 60_000)
} else {
  test("two hosts on one device keep one journal: a follower's agent is heard as its own, its Mako writes as Mako's, and the next owner keeps its running turn", async () => {
    const repo = repository()
    const userRoot = mkdtempSync(join(tmpdir(), "mako-shared-journal-user-"))
    const watcher = handWatcher()
    const owner = await host(userRoot, repo, "TA", watcher.watch, "installed")
    const follower = await host(userRoot, repo, "TB", watcher.watch, "dev")
    try {
      assert.equal(owner.sharing().role, "owner")
      assert.equal(follower.sharing().role, "follower")
      assert.equal(follower.sharing().owner?.label, "installed")
      await until("the owner hears its follower", () => owner.sharing().followers.some((one) => one.label === "dev"))

      // The follower's Thread edits a file; only the owner watches, so only the follower's word makes it TB's.
      const path = join(repo, "a.ts")
      follower.live(batch("TB", { sessionChanges: { status: "running" } }))
      await follower.track(repo)
      follower.live(batch("TB", { updates: [{ kind: "tool", id: "toolu_1", title: "Edit", name: "Edit", status: "in_progress", input: JSON.stringify({ file_path: path, old_string: "1", new_string: "2" }) }] }))
      writeFileSync(path, "export const a = 2\n")
      watcher.emit(path)
      follower.live(batch("TB", { updates: [{ kind: "tool-update", id: "toolu_1", status: "completed", output: "ok", effects: [{ kind: "modify", path, edits: [{ old: "1", new: "2" }] }] }] }))
      await follower.settled()
      assert.deepEqual(authorOf(owner, repo, "a.ts"), ["exact:TB"], "the owner's journal has TB's edit as TB's")
      assert.deepEqual(authorOf(follower, repo, "a.ts"), ["exact:TB"], "the follower reads the same from the file")
      assert.deepEqual((await follower.partitionOffLoop(repo, "TB")).files.map((file) => file.path), ["a.ts"], "a move of TB takes it")

      // A write of the follower's own Mako (a worktree move) is Mako's, not an agent's.
      const moved = join(repo, "b.ts")
      const writing = follower.mako({ kind: "move", operation: "worktree move", paths: [moved] })
      writeFileSync(moved, "export const b = 2\n")
      watcher.emit(moved)
      await follower.settled()
      writing.end()
      await follower.settled()
      assert.equal(certainties(owner).get("mako"), 1, "the follower's own write is Mako's")

      // The owner quits; the follower takes over, and TB's turn, still running, still counts.
      await owner.close()
      await until("the follower owns the journal", () => follower.sharing().role === "owner")
      const later = join(repo, "c.ts")
      writeFileSync(later, "export const c = 2\n")
      watcher.emit(later)
      await follower.settled()
      const reader = JournalStore.open(follower.sharing().path, { device: "reader", readOnly: true })
      try {
        assert.ok(reader.openActivity().some(row => row.thread === "TB" && row.kind === "turn"), "the successor stores the confirmed turn as open past the old owner's last sighting")
      } finally { reader.close() }
      assert.deepEqual(authorOf(follower, repo, "c.ts"), ["window:TB"], "the new owner knows TB's turn is running")
      assert.deepEqual(authorOf(follower, repo, "a.ts"), ["exact:TB"], "and keeps what the last owner journaled")
    } finally {
      await owner.close()
      await follower.close()
      removeScratch(repo)
      removeScratch(userRoot)
    }
  })

  test("an owner killed outright: the kernel frees its lock, a follower takes it over, and its running turn goes on counting", async () => {
    const repo = repository()
    const userRoot = mkdtempSync(join(tmpdir(), "mako-shared-journal-user-"))
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "owner-child", userRoot, repo], { stdio: ["ignore", "pipe", "inherit"] })
    const watcher = handWatcher()
    let follower: Attribution | undefined
    try {
      let output = ""
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => { output += chunk })
      await until("the child owns the journal", () => output.includes("role:owner"), 20_000)
      follower = await host(userRoot, repo, "TB", watcher.watch, "dev")
      assert.equal(follower.sharing().role, "follower")
      follower.live(batch("TB", { sessionChanges: { status: "running" } }))
      await follower.track(repo)
      await follower.settled()

      child.kill("SIGKILL")
      const journal = follower
      // A lock the kernel didn't free is waited on for 30 s (`unansweredMs`) and then left, the follower keeping a
      // journal of its own; so the follower owning it shows the lock went with the process.
      const { waits } = await ranOut(() => until("the follower owning the journal or keeping its own", () => ["owner", "private"].includes(journal.sharing().role), 40_000))
      assert.deepEqual(waits.filter((ms) => ms >= 1_000), [], "it looks again at once and again, with no long wait between")
      assert.equal(journal.sharing().role, "owner", "the follower took the lock the kernel freed, not its own journal after waiting out the dead owner's")

      const path = join(repo, "a.ts")
      writeFileSync(path, "export const a = 3\n")
      watcher.emit(path)
      await journal.settled()
      assert.deepEqual(authorOf(journal, repo, "a.ts"), ["window:TB"], "the turn the dead owner knew of is still TB's running turn")
    } finally {
      child.kill("SIGKILL")
      await follower?.close()
      removeScratch(repo)
      removeScratch(userRoot)
    }
  })

  test("the first shared journal starts from a host's own from before sharing, keeping what it knew under a new id", async () => {
    const repo = repository()
    const before = mkdtempSync(join(tmpdir(), "mako-shared-journal-user-"))
    const watcher = handWatcher()
    const old = await host(before, repo, "TA", watcher.watch, "installed")
    old.live(batch("TA", { sessionChanges: { status: "running" } }))
    await old.track(repo)
    const path = join(repo, "a.ts")
    old.live(batch("TA", { updates: [{ kind: "tool", id: "toolu_9", title: "Edit", name: "Edit", status: "in_progress", input: JSON.stringify({ file_path: path, old_string: "1", new_string: "9" }) }] }))
    writeFileSync(path, "export const a = 9\n")
    watcher.emit(path)
    old.live(batch("TA", { updates: [{ kind: "tool-update", id: "toolu_9", status: "completed", output: "ok", effects: [{ kind: "modify", path, edits: [{ old: "1", new: "9" }] }] }] }))
    await old.settled()
    await old.close()
    // That journal, where a host kept its own before journals were shared.
    const legacyRoot = mkdtempSync(join(tmpdir(), "mako-shared-journal-legacy-"))
    mkdirSync(join(legacyRoot, "attribution"))
    const shared = join(sharedJournalFolder(before), "journal.sqlite")
    // With Node's own SQLite: a Windows machine has no `sqlite3` to run.
    const journalId = (file: string) => {
      const database = new DatabaseSync(file, { readOnly: true })
      try {
        return String(database.prepare("SELECT value FROM meta WHERE key = 'journal'").get()?.value ?? "")
      } finally {
        database.close()
      }
    }
    const source = new DatabaseSync(shared)
    source.exec(`VACUUM INTO '${join(legacyRoot, "attribution", "journal.sqlite").replaceAll("'", "''")}'`)
    source.close()
    const oldId = journalId(shared)

    const userRoot = mkdtempSync(join(tmpdir(), "mako-shared-journal-user-"))
    const journal = await openAttribution({
      dataRoot: mkdtempSync(join(tmpdir(), "mako-shared-journal-dev-")),
      defaultDataRoot: legacyRoot,
      userRoot,
      label: "dev",
      git,
      watch: watcher.watch,
      jobs: new HostJobs(),
      stores: () => [],
      placement: () => undefined,
      session: () => undefined,
    })
    // A host isolated in a folder of its own (its user root is its data root) never starts from the installed app's.
    const isolatedRoot = mkdtempSync(join(tmpdir(), "mako-shared-journal-isolated-"))
    const isolated = await openAttribution({
      dataRoot: isolatedRoot,
      defaultDataRoot: legacyRoot,
      userRoot: isolatedRoot,
      label: "isolated",
      git,
      watch: watcher.watch,
      jobs: new HostJobs(),
      stores: () => [],
      placement: () => undefined,
      session: () => undefined,
    })
    try {
      await isolated.settled()
      assert.deepEqual(authorOf(isolated, repo, "a.ts") ?? [], [], "nothing of the person's journal")
    } finally {
      await isolated.close()
      removeScratch(isolatedRoot)
    }
    try {
      assert.equal(journal.sharing().role, "owner")
      // The journal opens before its roots catch up.
      await journal.settled()
      assert.deepEqual(authorOf(journal, repo, "a.ts"), ["exact:TA"], "what the old journal knew is kept")
      await journal.close()
      const newId = journalId(join(sharedJournalFolder(userRoot), "journal.sqlite"))
      assert.match(newId, /^[0-9a-f-]{36}$/)
      assert.notEqual(newId, oldId, "under a new id, so no peer mixes the two histories")
    } finally {
      await journal.close()
      for (const folder of [repo, before, legacyRoot, userRoot]) removeScratch(folder)
    }
  })

  /** A journal that only remembers what it was told. */
  function recorder() {
    const heard: string[] = []
    const writes: JournalWrites = {
      activity: (mark) => heard.push(`${mark.kind} ${mark.id} ${mark.edge}`),
      reported: (call) => heard.push(`reported ${call.call}`),
      makoStart: (id) => heard.push(`mako ${id} start`),
      makoEnd: (id) => heard.push(`mako ${id} end`),
      makoWrote: () => heard.push("mako wrote"),
      moved: (move) => heard.push(`moved ${move.kind}`),
      chose: (choice) => heard.push(`chose ${choice.spelling} ${choice.path}`),
      counted: (summary) => heard.push(`counted ${summary.turn}`),
      sessions: (sessions) => heard.push(`sessions ${sessions.length}`),
      track: async () => undefined,
      settled: async () => undefined,
      readBack: async () => undefined,
      lost: async () => [],
      restore: async () => ({ path: "/restored" }),
      carry: async (history) => {
        heard.push(`carry ${history.thread} ${history.parts.reduce((sum, part) => sum + part.activity.length, 0)}`)
        return { thread: history.thread, taken: history.parts.map((part) => part.journal), left: [], choices: history.choices.length }
      },
    }
    const owned: OwnedJournal = { writes, close: async () => undefined }
    return { heard, owned }
  }

  test("a bounded journal wait reports incomplete instead of pretending the inventory finished", async (t) => {
    const folder = mkdtempSync(join(tmpdir(), "mako-incomplete-journal-"))
    const first = recorder(), blocked = Promise.withResolvers<void>()
    first.owned.writes.settled = () => blocked.promise
    const owner = await SharedJournal.open({ folder, host: { pid: process.pid, dataRoot: "/a", label: "a" }, own: async () => first.owned, follow: quiet, alone: async () => first.owned, log: quiet })
    try {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const read = owner.writes.settled({ rescans: false, checkouts: ["/repo"] })
      t.mock.timers.tick(15_000)
      assert.equal(await read, false)
    } finally {
      blocked.resolve(); t.mock.timers.reset()
      await owner.close(); removeScratch(folder)
    }
  })

  test("a follower carries only its requested roots through the shared reconciliation barrier", async () => {
    const folder = mkdtempSync(join(tmpdir(), "mako-scoped-journal-"))
    const first = recorder(), second = recorder()
    const scopes: unknown[] = []
    const blocked = Promise.withResolvers<void>()
    first.owned.writes.settled = async (options) => {
      scopes.push(options)
      if (options?.checkouts?.includes("/incomplete")) return false
      if (options?.checkouts?.includes("/bad")) await blocked.promise
    }
    const owner = await SharedJournal.open({ folder, host: { pid: process.pid, dataRoot: "/a", label: "a" }, own: async () => first.owned, follow: quiet, alone: async () => first.owned, log: quiet })
    const follower = await SharedJournal.open({ folder, host: { pid: process.pid, dataRoot: "/b", label: "b" }, own: async () => second.owned, follow: quiet, alone: async () => second.owned, log: quiet })
    try {
      const bad = follower.writes.settled({ rescans: false, checkouts: ["/bad"] })
      await follower.writes.settled({ rescans: false, checkouts: ["/good"] })
      assert.deepEqual(scopes, [{ rescans: false, checkouts: ["/bad"] }, { rescans: false, checkouts: ["/good"] }])
      blocked.resolve(); await bad
      assert.equal(await follower.writes.settled({ rescans: false, checkouts: ["/incomplete"] }), false)
    } finally {
      blocked.resolve()
      await follower.close(); await owner.close()
      removeScratch(folder)
    }
  })

  test("a follower carries a Thread's history past a message's size to the owner through the journal's folder, and nothing else is read", rawSocket, async () => {
    const folder = mkdtempSync(join(tmpdir(), "mako-shared-journal-folder-"))
    const first = recorder()
    const second = recorder()
    const owner = await SharedJournal.open({ folder, host: { pid: process.pid, dataRoot: "/a", label: "a" }, own: async () => first.owned, follow: quiet, alone: async () => first.owned, log: quiet })
    const follower = await SharedJournal.open({ folder, host: { pid: process.pid, dataRoot: "/b", label: "b" }, own: async () => second.owned, follow: quiet, alone: async () => second.owned, log: quiet })
    try {
      assert.equal(follower.role().kind, "follower")
      const journal = "6f1c1f9e-3c9a-4d3e-9a43-0d6c0a1b2c3d"
      const activity = Array.from({ length: 120_000 }, (_, i) => ({
        session: "S1", kind: "call" as const, id: `call-${i}`, start: 1_800_000_000_000 + i, end: 1_800_000_000_100 + i,
        cwd: "/repo", named: [`/repo/src/module-${i % 997}/file-${i}.ts`],
      }))
      const history = { format: 1 as const, thread: "T1", from: journal, parts: [{ journal, device: "laptop", through: 9, at: 1_800_000_200_000, roots: [{ path: "/repo", repository: true }], activity, writes: [], names: [] }], choices: [{ spelling: "a.ts", path: "/repo/a.ts", at: 1 }] }
      assert.ok(JSON.stringify(history).length > 16 * 1024 * 1024, "more than one message may hold")
      const result = await follower.writes.carry(history, [])
      assert.deepEqual(result, { thread: "T1", taken: [journal], left: [], choices: 1 })
      assert.deepEqual(first.heard, ["carry T1 120000"], "the owner took it; the follower's own journal never did")
      assert.deepEqual(second.heard, [])
      assert.deepEqual(readdirSync(join(folder, "carry")), [], "and the file is gone once answered")

      // A request naming a file anywhere else is refused before anything is read.
      const outside = join(folder, "elsewhere.json")
      writeFileSync(outside, JSON.stringify({ history, map: [] }))
      const socket = await new Promise<Socket>((done, fail) => {
        const connection = connect(ownerAddress(folder), () => done(connection))
        connection.once("error", fail)
      })
      const replies: string[] = []
      socket.setEncoding("utf8")
      socket.on("data", (chunk: string) => replies.push(...chunk.split("\n").filter(Boolean)))
      socket.write(`${JSON.stringify({ t: "hello", format: WIRE_FORMAT, host: { pid: process.pid, dataRoot: "/c", label: "c" } })}\n`)
      await until("the owner welcomed the raw follower", () => replies.some((line) => line.includes('"welcome"')))
      socket.write(`${JSON.stringify({ t: "call", id: 1, m: { kind: "carry", file: outside } })}\n`)
      await until("the owner answered", () => replies.some((line) => line.includes('"reply"')))
      assert.match(replies.find((line) => line.includes('"reply"')) ?? "", /"ok":false.*own folder/)
      assert.deepEqual(first.heard, ["carry T1 120000"])
      socket.destroy()
    } finally {
      await follower.close()
      await owner.close()
      removeScratch(folder)
    }
  })

  const mark = (kind: ActivityMark["kind"], id: string, edge: ActivityMark["edge"]): ActivityMark => ({ kind, id, edge, at: Date.now(), thread: "T1", session: "T1-session" })
  const call = (id: string): ReportedCall => ({ thread: "T1", session: "T1-session", call: id, status: "completed", effects: [] })
  const quiet = () => undefined

  test("a resumed start can supersede only an estimated end for its own session", () => {
    const root = mkdtempSync(join(tmpdir(), "mako-estimated-end-"))
    const open = () => JournalStore.open(join(root, "journal.sqlite"), { device: "fixture" })
    let store = open()
    const turn = { kind: "turn" as const, id: "same", thread: "T1", session: "S1", start: 10, end: null, named: [] }
    try {
      store.saveActivity(turn)
      store.saveActivity({ ...turn, session: "S2" })
      store.saveActivity({ ...turn, session: "legacy" })
      store.closeOpenActivity(20)
      store.close()
      store = open()
      store.closeOpenActivity(25)
      const estimates = () => store["db"].prepare("SELECT count(*) AS n FROM estimated_activity_ends").get()?.n
      assert.equal(estimates(), 3)
      // An older writer has no knowledge of estimates. Its real end can equal the estimated time.
      const legacy = new DatabaseSync(join(root, "journal.sqlite"))
      try { legacy.prepare("UPDATE activity SET ended_at=? WHERE session=?").run(20, "legacy") }
      finally { legacy.close() }
      store.saveActivity({ ...turn, session: "legacy" })
      assert.equal(store.activity("legacy", "turn", "same")?.end, 20)
      assert.equal(estimates(), 2)
      assert.equal(store.activity("S1", "turn", "same")?.end, 20)
      store.saveActivity({ ...turn, end: 30 })
      store.saveActivity(turn)
      assert.equal(store.activity("S1", "turn", "same")?.end, 30)
      assert.equal(store.activity("S2", "turn", "same")?.end, 20)
      store.saveActivity({ ...turn, session: "S2" })
      assert.equal(store.activity("S2", "turn", "same")?.end, null)
      assert.equal(estimates(), 0)
      store["db"].exec("CREATE TRIGGER reject_estimate BEFORE INSERT ON estimated_activity_ends BEGIN SELECT RAISE(ABORT, 'refused estimate'); END")
      assert.throws(() => store.closeOpenActivity(40), /refused estimate/)
      assert.equal(store.activity("S2", "turn", "same")?.end, null)
      assert.equal(estimates(), 0)
    } finally {
      store.close()
      removeScratch(root)
    }
  })

  test("SQLITE_FULL rejects only the failed write and no later receipt clears the gap", async () => {
    const folder = mkdtempSync(join(tmpdir(), "mako-journal-full-"))
    const file = join(folder, "journal.sqlite")
    const store = JournalStore.open(file, { device: "fixture" })
    const db = store["db"]
    db.exec(`PRAGMA max_page_count=${Number(db.prepare("PRAGMA page_count").get()?.page_count) + 8}`)
    const first = recorder(), next = recorder()
    const errors: unknown[] = []
    first.owned.writes.activity = ({ id, session, thread, at, kind }) => {
      try {
        store.saveActivity({ id, session, thread, kind, named: [], start: at, end: null, label: id === "large" ? "x".repeat(500_000) : id })
      } catch (error) {
        if (error instanceof Error && "errcode" in error) errors.push(error.errcode)
        throw error
      }
    }
    first.owned.close = async () => store.close()
    const open = (label: string, owned: OwnedJournal) => SharedJournal.open({
      folder, host: { pid: process.pid, dataRoot: join(folder, label), label }, own: async () => owned, follow: quiet, alone: async () => owned, log: quiet,
    })
    const owner = await open("owner", first.owned)
    const follower = await open("follower", next.owned)
    const reader = new DatabaseSync(file, { readOnly: true })
    try {
      follower.writes.activity(mark("call", "first", "start"))
      const prefix = follower.applied()
      follower.writes.activity(mark("call", "large", "start"))
      follower.writes.activity(mark("call", "last", "start"))
      const all = assert.rejects(follower.applied(), /write 2 .*rejected/)
      assert.equal(await follower.writes.settled(), false)
      await Promise.all([prefix, all])
      assert.deepEqual(errors, [13])
      assert.equal(follower.status().unsent, 0)
      assert.match(follower.status().failure ?? "", /rejected/)
      assert.deepEqual(reader.prepare("SELECT id FROM activity ORDER BY id").all().map(row => row.id), ["first", "last"])
      db.exec("PRAGMA max_page_count=1000000")
      follower.writes.activity(mark("call", "later", "start"))
      await assert.rejects(follower.applied(), /write 2 .*rejected/)
      assert.equal(reader.prepare("SELECT count(*) AS n FROM activity").get()?.n, 3)
      await owner.applied()
      await owner.close()
      await until("handoff", () => follower.role().kind === "owner")
      assert.deepEqual(next.heard, ["call first start", "call last start", "call later start"])
      await assert.rejects(follower.applied(), /rejected/)
    } finally {
      reader.close()
      await follower.close()
      await owner.close()
      removeScratch(folder)
    }
  })

  for (const local of [true, false]) test(`handoff to a ${local ? "local" : "socket"} writer preserves offline ends and delivers a refused start once`, async () => {
    const folder = mkdtempSync(join(tmpdir(), "mako-handoff-"))
    const first = recorder(), next = recorder()
    next.owned.writes.activity = mark => {
      next.heard.push(mark.id)
      throw new Error("refused")
    }
    const options = { folder, host: { pid: process.pid, dataRoot: folder, label: "fixture" }, own: async () => next.owned, follow: quiet, alone: async () => next.owned, log: quiet }
    const owner = await SharedJournal.open({ ...options, own: async () => first.owned })
    let replacement: SharedJournal | undefined
    const client = await SharedJournal.open({ ...options, startOwner: local ? undefined : async () => {
      replacement = await SharedJournal.open(options)
      return ownerAddress(folder)
    } })
    try {
      client.writes.makoStart("save", { kind: "editor", operation: "save", paths: [folder] }, 1)
      await client.applied()
      client.onRole(role => {
        if (role.kind !== "starting") return
        client.writes.makoEnd("save", 2)
        client.writes.activity(mark("call", "offline", "start"))
      })
      await owner.close()
      await until("new writer", () => next.heard.includes("offline"))
      await assert.rejects(client.applied(), /rejected/)
      assert.deepEqual(next.heard, ["mako save start", "mako save end", "offline"])
    } finally {
      await client.close()
      await replacement?.close()
      await owner.close()
      removeScratch(folder)
    }
  })

  test("a lost receipt leaves writes uncertain and only offline writes reach the next owner", rawSocket, async () => {
    const folder = mkdtempSync(join(tmpdir(), "mako-shared-journal-folder-"))
    // An owner that welcomes and listens, but never applies anything.
    const lock = await acquireHostLock(folder, { purpose: "owner" })
    assert.equal(lock.kind, "held")
    const received: string[] = []
    const sockets = new Set<Socket>()
    const server = createServer((socket) => {
      sockets.add(socket)
      socket.setEncoding("utf8")
      socket.on("data", (chunk: string) => {
        for (const line of chunk.split("\n").filter(Boolean)) {
          const message = z.object({ t: z.string(), format: z.string().optional() }).parse(JSON.parse(line))
          if (message.t === "hello") socket.write(`${JSON.stringify({ t: "welcome", format: message.format, host: { pid: 1, dataRoot: "/stuck", label: "stuck" } })}\n`)
          else received.push(message.t)
        }
      })
    })
    await new Promise<void>((done) => server.listen(ownerAddress(folder), done))
    const next = recorder()
    const shared = await SharedJournal.open({
      folder,
      host: { pid: process.pid, dataRoot: "/follower", label: "follower" },
      own: async () => next.owned,
      follow: quiet,
      alone: async () => next.owned,
      log: quiet,
      timing: { retryMs: 5, maxRetryMs: 20 },
    })
    try {
      assert.equal(shared.role().kind, "follower")
      shared.writes.activity(mark("turn", "t1", "start"))
      shared.writes.activity(mark("call", "c1", "start"))
      shared.writes.reported(call("c1"))
      shared.writes.activity(mark("call", "c1", "end"))
      shared.writes.chose({ thread: "T1", spelling: "a.ts", path: "/repo/a.ts", at: Date.now() })
      shared.writes.makoStart("saving", { kind: "editor", operation: "save", paths: ["/repo/a.ts"] }, Date.now())
      const waiting = shared.writes.settled()
      const carry = assert.rejects(shared.writes.carry({
        format: 1, thread: "T1", from: "6f1c1f9e-3c9a-4d3e-9a43-0d6c0a1b2c3d", parts: [], choices: [],
      }, []), /uncertain/)
      await until("the stuck owner heard everything", () => received.length === 8)
      assert.equal(shared.status().unsent, 6, "all six await a receipt")

      const lost = assert.rejects(shared.applied(), /uncertain/)
      shared.onRole(role => {
        if (role.kind === "starting") shared.writes.activity(mark("turn", "offline", "start"))
      })
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((done) => server.close(() => done()))
      if (lock.kind === "held") await lock.release()
      await until("this host owns the journal", () => shared.role().kind === "owner")
      await Promise.all([lost, carry])
      assert.deepEqual(next.heard, ["turn offline start"])
      assert.equal(await waiting, false)
      await assert.rejects(shared.applied(), /uncertain/)
      assert.equal(shared.status().unsent, 0)
    } finally {
      await shared.close()
      removeScratch(folder)
    }
  })

  test("a legacy follower gets no cumulative success past a rejected write", rawSocket, async () => {
    const folder = mkdtempSync(join(tmpdir(), "mako-legacy-"))
    const first = recorder()
    first.owned.writes.activity = mark => {
      if (mark.id === "bad") throw new Error("refused")
      first.heard.push(mark.id)
    }
    const host = { pid: process.pid, dataRoot: folder, label: "legacy" }
    const owner = await SharedJournal.open({ folder, host, own: async () => first.owned, follow: quiet, alone: async () => first.owned, log: quiet })
    const socket = connect(ownerAddress(folder))
    let replies = ""
    socket.setEncoding("utf8")
    socket.on("data", chunk => { replies += chunk })
    type LegacyMessage =
      | { t: "hello"; format: string; host: typeof host }
      | { t: "send"; n: number; m: { kind: "activity"; mark: ActivityMark } }
      | { t: "call"; id: number; m: { kind: "settled" } }
    const send = (message: LegacyMessage) => socket.write(JSON.stringify(message) + "\n")
    try {
      send({ t: "hello", format: SHARED_FORMAT, host })
      await until("legacy welcome", () => replies.includes('"welcome"'))
      for (const [i, id] of ["first", "bad", "last"].entries())
        send({ t: "send", n: i + 1, m: { kind: "activity", mark: mark("call", id, "start") } })
      send({ t: "call", id: 1, m: { kind: "settled" } })
      await until("settled reply", () => replies.includes('"reply"'))
      assert.deepEqual(first.heard, ["first"])
      assert.deepEqual(replies.split("\n").filter(line => line.includes('"ack"')), [JSON.stringify({ t: "ack", n: 1 })])
      assert.match(replies, /"complete":false/)
    } finally {
      socket.destroy()
      await owner.close()
      removeScratch(folder)
    }
  })

  test("a current host queues writes behind a legacy owner and sees the same rows after restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "mako-journal-upgrade-"))
    const folder = sharedJournalFolder(root)
    const legacy = recorder()
    const owner = await SharedJournal.open({
      folder, format: SHARED_FORMAT, host: { pid: process.pid, dataRoot: root, label: "legacy" },
      own: async () => legacy.owned, follow: quiet, alone: async () => legacy.owned, log: quiet,
    })
    const start = (label: string) => openAttribution({
      dataRoot: join(root, label), userRoot: root, label, git, watch: handWatcher().watch, jobs: new HostJobs(),
      stores: () => [], placement: () => undefined, session: () => undefined,
    })
    const move = (client: Attribution, files: number) => client.moved({ thread: "T1", kind: "move", files, guessed: 0, offered: 0 })
    const first = await start("first")
    let second: Attribution | undefined, restarted: Attribution | undefined
    try {
      move(first, 11)
      assert.match(first.failure() ?? "", /older writing owner/)
      assert.ok(first.sharing().unsent > 0)
      assert.deepEqual(legacy.heard, [])
      await owner.close()
      second = await start("second")
      move(second, 12)
      move(first, 13)
      assert.equal(await second.heard([root]), true)
      assert.equal(await first.heard([root]), true)
      assert.equal(first.sharing().path, second.sharing().path)
      await first.close()
      restarted = await start("first")
      assert.equal(await restarted.heard([root]), true)
      const db = new DatabaseSync(restarted.sharing().path, { readOnly: true })
      try { assert.deepEqual(db.prepare("SELECT files FROM moves ORDER BY files").all().map(row => row.files), [11, 12, 13]) }
      finally { db.close() }
    } finally {
      await owner.close()
      await restarted?.close()
      await first.close()
      await second?.close()
      removeScratch(root)
    }
  })

  test("the shared journal's folder is named for its format, so another build keeps another", () => {
    const folder = sharedJournalFolder("/Users/someone/.mako")
    assert.match(folder.replaceAll("\\", "/"), /^\/Users\/someone\/\.mako\/attribution\/[0-9a-f]{16}$/)
    assert.ok(Buffer.byteLength(ownerAddress(folder, "darwin")) <= 100)
    assert.match(ownerAddress(folder, "linux"), /^\0mako-attribution-[0-9a-f]{24}$/)
    const deep = join("/private/tmp/xx/yyyyyyyyyyyyyyyyyyyyyyyyyyyy/T", "a".repeat(80), "attribution", "0123456789abcdef")
    assert.ok(Buffer.byteLength(ownerAddress(deep, "darwin")) <= 104, "a path too long for a socket falls back to a short one")
    mkdirSync(tmpdir(), { recursive: true })
  })
}
