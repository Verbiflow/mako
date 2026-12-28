import "./lib/harness-launch-guard.mjs"
// What Mako does to an Antigravity conversation that goes on in another folder. Its own stores, as agy 1.5.22 wrote
// them (scripts/fixtures/native-decoding/antigravity/{subagents,workflow}), name the new folder in place of the first,
// its subagents' and its workflow's agents' too, on whichever system either folder was. All of them move or none does,
// and a move that can't be made forks the Thread. A Thread moving into its worktree goes on as the same conversation,
// where it forked before. The model's side of it is `test-antigravity-relocate-live.ts`, against the real agy.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { FailureBoundary } from "@mako/host/contracts/error-message"
import { ProviderFailureError } from "@mako/host/contracts/provider-failure"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { moveIntoWorktree } from "@mako/host/workspaces/conversation-move"
import { AGY_RUNS, agyFolder, agyMadeIn, agySubagentsFolder, AntigravityProvider } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const PARENT = "6b97e514-d43d-4ca7-9ad8-b03c4d898f18", CHILD = "cc31372c-7c10-44d1-b2cb-5f52efa2c59b"
const WORKFLOW = "758a1d6b-5577-459e-9100-47d592ec3318", AGENT = "c841993e-31bc-4a86-aac8-7d9b6e972bd7"
/** The folder agy recorded each pair in, which macOS names twice. */
const RECORDED = "/tmp/agy-pscratch-all/work", RECORDED_WORKFLOW = "/tmp/agy-pscratch-wf/work"
const Row = z.object({ data: z.instanceof(Uint8Array) })
assert.ok(antigravityAcp.resume.kind === "native")
const { elsewhere, beforeLoad: loads } = antigravityAcp.resume
assert.ok(elsewhere && loads)
const beforeLoad = loads
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-agy-move-")))

/** The fields agy writes: a folder's entry holds its URI, its Git root's, its repository and its branch. */
const field = (number: number, value: string | Buffer) => {
  const bytes = Buffer.from(value), head: number[] = []
  for (let each of [(number << 3) | 2, bytes.length]) {
    for (; each > 127; each >>>= 7) head.push((each & 127) | 128)
    head.push(each)
  }
  return Buffer.concat([Buffer.from(head), bytes])
}
const nested = ([number = 0, ...rest]: readonly number[], value: string | Buffer): Buffer => field(number, rest.length ? nested(rest, value) : value)
const entry = (folder: string, gitRoot?: string, branch = true) => field(1, Buffer.concat([field(1, folder), ...gitRoot ? [field(2, gitRoot), field(3, field(1, "acme/app")), ...branch ? [field(4, "main")] : []] : [field(3, "")]]))
const ID = field(3, randomUUID())
/** A conversation's metadata listing `folders`, the first with what `first` says of it. */
const workspace = (folders: string[], first = entry(folders[0]!)) => Buffer.concat([first, ...folders.slice(1).map((each) => entry(each)), ID, ...folders.map((each) => field(7, each))])
const uri = (path: string) => pathToFileURL(path).href
/** A folder's URI as agy writes it, which leaves `~` and encodes `! ' ( ) *`, where Node does the opposite. */
const agyUri = (path: string) => uri(path).replaceAll("%7E", "~").replace(/[!'()*]/g, (each) => `%${each.charCodeAt(0).toString(16).toUpperCase()}`)

/** agy's own store of a conversation and what it started, on a machine of its own, and three folders there. */
function world(fixture: "subagents" | "workflow" = "subagents") {
  const at = mkdtempSync(join(root, "world-")), home = join(at, "home"), data = join(home, ".gemini", "antigravity-cli")
  cpSync(join(import.meta.dirname, "fixtures/native-decoding/antigravity", fixture, "home"), home, { recursive: true })
  if (existsSync(join(home, ".gemini", "antigravity-acp"))) renameSync(join(home, ".gemini", "antigravity-acp"), data)
  const [one, two, three] = [join(at, "Größe 1", "app"), join(at, "two"), join(at, "three")]
  for (const folder of [one, two, three]) mkdirSync(folder, { recursive: true })
  const path = (id: string) => join(data, "conversations", `${id}.db`)
  const metadata = (id: string, now?: Uint8Array): Buffer => {
    const db = new DatabaseSync(path(id))
    try {
      if (now) db.prepare("UPDATE trajectory_metadata_blob SET data = ? WHERE id = 'main'").run(now)
      return Buffer.from(Row.parse(db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get()).data)
    } finally {
      db.close()
    }
  }
  const move = async (cwd: string, id = fixture === "workflow" ? WORKFLOW : PARENT, homeNow = home) => { await beforeLoad({ nativeId: id, cwd, env: { HOME: homeNow } }) }
  /** A subagent `parent` starts, as the fixture's child, with `now` for its metadata. */
  const started = (parent: string, now: Uint8Array): string => {
    const id = randomUUID(), records = agySubagentsFolder(data, parent)
    mkdirSync(records, { recursive: true })
    copyFileSync(path(CHILD), path(id))
    writeFileSync(join(records, `${id}.json`), "{}")
    metadata(id, now)
    return id
  }
  return { at, home, data, one, two, three, path, metadata, move, started, made: (id: string) => agyFolder(agyMadeIn(metadata(id))!) }
}
type World = ReturnType<typeof world>

/** Holds the database at `path` as another writer does, until what it gives is called. */
function held(path: string, how: "IMMEDIATE" | "EXCLUSIVE") {
  const db = new DatabaseSync(path)
  db.exec(`BEGIN ${how}`)
  return () => { db.exec("ROLLBACK"); db.close() }
}
/** Whether a move was refused as of a session agy no longer has, which goes on in a new one. */
const lost = ({ error }: FailureBoundary) => error instanceof ProviderFailureError && error.failureEvidence.kind === "session-lost" && error.message.includes("couldn't be moved")
/** Whether a move was refused with the session kept, to go again. */
const onlyRefused = ({ error }: FailureBoundary) => error instanceof Error && !(error instanceof ProviderFailureError) && error.message.includes("couldn't be moved")
/** Runs `work` with `meets` called as each statement is prepared, with the database's path: one it throws for fails so. */
const watching = new Set<(sql: string, path: string | null) => void>()
const prepare = DatabaseSync.prototype.prepare
DatabaseSync.prototype.prepare = function (sql, ...rest) {
  for (const meets of watching) meets(sql, this.location())
  return prepare.call(this, sql, ...rest)
}
async function withPrepared(meets: (sql: string, path: string | null) => void, work: () => Promise<void>): Promise<void> {
  watching.add(meets)
  try { await work() } finally { watching.delete(meets) }
}
/** The lock one move at a time is made under (`moveAgyConversation`). */
const moveLock = ({ home }: World) => join(home, ".gemini", AGY_RUNS, ".moves", "lock")
/** What a move of the conversation at `path` writes beside it before it writes any. */
const note = (path: string, writes: { id: string; was: Uint8Array; now: Uint8Array }[]) =>
  writeFileSync(`${path}.mako-move`, JSON.stringify(writes.map(({ id, was, now }) => ({ name: `${id}.db`, was: Buffer.from(was).toString("base64"), now: Buffer.from(now).toString("base64") }))))
/** The longest this process's event loop stood still during `work`. */
async function longestStop(work: () => Promise<void>): Promise<number> {
  let longest = 0, last = performance.now()
  const beat = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }
  const timer = setInterval(beat, 5)
  try { await work() } finally { beat(); clearInterval(timer) }
  return longest
}

const cases = {
  async "a conversation and its subagent move, both spellings of their folder and what the subagent may read there"() {
    const { at, one, metadata, move } = world()
    assert.ok(metadata(PARENT).includes(`file://${RECORDED}`) && metadata(CHILD).includes(`read_file(${RECORDED})`), "agy recorded both in one folder")
    await move(one)
    for (const id of [PARENT, CHILD]) {
      assert.equal(agyMadeIn(metadata(id)), uri(one))
      assert.ok(!metadata(id).includes(RECORDED), `${id} names the folder it left nowhere`)
    }
    assert.ok(metadata(CHILD).includes(`read_file(${one})`), "the subagent reads in the new folder unasked, as it did in the first")
    // Opened again where it is, however that's spelled, it is only read.
    const settled = metadata(PARENT), linked = join(at, "linked")
    symlinkSync(one, linked, process.platform === "win32" ? "junction" : "dir")
    for (const same of [one, linked]) await move(same)
    assert.deepEqual(metadata(PARENT), settled)
  },

  async "the new folder is listed once, whether the first was listed twice or the new one was added before"() {
    const { one, two, metadata, move } = world()
    metadata(PARENT, workspace(["file:///private/tmp/mako-gone/app", "file:///tmp/mako-gone/app"]))
    await move(one)
    assert.deepEqual(metadata(PARENT), workspace([uri(one)]))
    metadata(PARENT, workspace([one, two].map(uri)))
    await move(two)
    assert.deepEqual(listed(metadata(PARENT)), [two], "agy is told the new folder once")
    await move(one)
    assert.deepEqual(metadata(PARENT), workspace([one, two].map(uri)), "and going back lists the one added again")
  },

  async "a subagent made after a move goes with the next one, as agy spells its folder"() {
    for (const name of ["Dropbox (Acme)", "app's !x", "[x]*~$", "ünï #1 100%"]) {
      const { at, one, two, metadata, move, started, made } = world()
      const folder = join(at, name, "app")
      mkdirSync(folder, { recursive: true })
      for (const cwd of [folder, two, folder]) await move(cwd)
      const later = started(PARENT, workspace([agyUri(folder)]))
      await move(one)
      for (const id of [PARENT, CHILD, later]) assert.equal(made(id), one, `from ${name}`)
      assert.deepEqual(metadata(later), workspace([uri(one)]))
    }
  },

  async "one Windows folder is one, however its drive is written"() {
    const spelled = ["file:///c:/Users/ana/app", "file:///C:/Users/ana/app", "file:///c%3A/Users/ana/app", "file:///C:/Users/Ana/App"]
    for (const windows of spelled) {
      assert.match(agyFolder(windows)!, /^C:\\Users\\ana\\app$/i, "its drive a capital, as Mako writes it")
      const { two, metadata, move, started } = world()
      metadata(PARENT, workspace([windows], entry(windows, windows)))
      const children = spelled.map((each) => started(PARENT, workspace([each])))
      await move(two)
      assert.deepEqual(metadata(PARENT), workspace([uri(two)], entry(uri(two), uri(two), false)))
      for (const child of children) assert.deepEqual(metadata(child), workspace([uri(two)]))
    }
    assert.equal(agyFolder("file:///home/mako/repos/acme/app"), "/home/mako/repos/acme/app", "a Linux folder reads the same on Windows")
    assert.equal(agyFolder("file://server/share/app"), "\\\\server\\share\\app")
  },

  async "saved history lists a conversation from Windows in its Windows folder"() {
    const { home, data, path } = world()
    const summaries = new DatabaseSync(join(data, "conversation_summaries.db"))
    summaries.prepare("UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?").run(JSON.stringify(["file:///c%3A/Users/ana/my%20app"]), PARENT)
    summaries.close()
    const provider = new AntigravityProvider(new NativeStores(false), join(home, ".gemini"))
    const file = (await provider.discover()).find((each) => each.path === path(PARENT))
    assert.equal((await provider.peek(file!))?.cwd, "C:\\Users\\ana\\my app")
  },

  async "a subagent with a folder of its own keeps it, here or not"() {
    const { at, one, two, metadata, move, started } = world()
    await move(one)
    const own = join(at, "own")
    mkdirSync(own)
    const kept = [[own], [two], [two, own], ["/Users/someone/elsewhere"], [`${one}@2`]].map((folders) => workspace(folders.map(uri)))
    const children = kept.map((each) => started(PARENT, each))
    await move(two)
    for (const [index, child] of children.entries()) assert.deepEqual(metadata(child), kept[index])
  },

  async "a subagent's subagent moves, and records that go round end"() {
    const { one, metadata, move, started, data, made } = world()
    const second = started(CHILD, metadata(CHILD)), third = started(second, metadata(CHILD))
    writeFileSync(join(agySubagentsFolder(data, third).replace(third, second), `${CHILD}.json`), "{}")
    await move(one)
    for (const id of [PARENT, CHILD, second, third]) assert.equal(made(id), one)
  },

  async "a workflow's agent moves, though agy keeps no record of it"() {
    const { one, metadata, move } = world("workflow")
    assert.ok(metadata(AGENT).includes(RECORDED_WORKFLOW))
    await move(one)
    for (const id of [WORKFLOW, AGENT]) assert.ok(!metadata(id).includes(RECORDED_WORKFLOW) && metadata(id).includes(uri(one)), `${id} names the new folder alone`)
  },

  async "the folders of a subagent's run, and what it may read there, each at its place"() {
    const { at, one, two, metadata, move, started } = world()
    const run = (folder: string, places: readonly string[]) => Buffer.concat([
      workspace([uri(folder)]),
      ...[[4, 7], [10]].flatMap((start) => [
        nested([...start, 18, 3, 12], uri(folder)),
        ...[[11], [18, 3]].flatMap((list) => [2, 3].map((kind) => nested([...start, ...list, 1, 13, 42, kind], Buffer.concat(places.map((place) => field(1, place)))))),
      ]),
    ])
    const beside = [`read_file(${one}@2)`, `read_file(${one} copy)`, `read_file(${one}+x/a)`, `read_file(${at})`, "command(npm test)", "read_file(app)"]
    const reads = (folder: string) => [`read_file(${folder})`, `read_file(${folder}/a (b).ts)`, ...beside]
    await move(one)
    const child = started(PARENT, run(one, reads(one)))
    await move(two)
    assert.deepEqual(metadata(child), run(two, reads(two)))
  },

  async "an added folder stays; one inside the first is at the same place in the new; the Git root moves, and the branch isn't guessed"() {
    const { at, one, two, metadata, move } = world()
    const added = join(at, "added"), beside = `${one}-2`, app = join(two, "app")
    for (const folder of [added, beside, join(one, "inside"), join(one, "gone"), join(app, "inside")]) mkdirSync(folder, { recursive: true })
    const before = workspace([one, join(one, "inside"), added, beside].map(uri), entry(uri(one), uri(join(one, ".."))))
    metadata(PARENT, before)
    await move(app)
    assert.deepEqual(metadata(PARENT), workspace([app, join(app, "inside"), added, beside].map(uri), entry(uri(app), uri(two), false)))
    // One the new folder doesn't have isn't listed there, nor is the one in the folder it left.
    metadata(PARENT, workspace([one, join(one, "gone")].map(uri)))
    for (const cwd of [two, app]) {
      await move(cwd)
      assert.deepEqual(listed(metadata(PARENT)), [cwd])
    }
    await move(one)
    assert.deepEqual(metadata(PARENT), workspace([one, join(one, "gone")].map(uri)))
  },

  async "an added folder comes back after a trip to a machine without it"() {
    const { at, one, two, three, metadata, move, started } = world()
    const added = join(at, "added"), away = join(at, "away")
    mkdirSync(added)
    const before = workspace([one, added, "/Users/someone/never-here"].map(uri))
    metadata(PARENT, before)
    const child = started(PARENT, before)
    renameSync(added, away)
    await move(two)
    for (const id of [PARENT, child]) assert.deepEqual(listed(metadata(id)), [two], "agy isn't told of a folder that isn't there")
    renameSync(away, added)
    await move(one)
    for (const id of [PARENT, child]) assert.deepEqual(listed(metadata(id)), [one, added], "in its place again")
    mkdirSync(join(at, "never"))
    metadata(PARENT, workspace([one, join(at, "never"), added].map(uri)))
    const settled = metadata(PARENT)
    renameSync(added, away)
    for (const cwd of [two, three]) await move(cwd)
    renameSync(away, added)
    await move(one)
    assert.deepEqual(metadata(PARENT), settled, "byte for byte")
  },

  async "a conversation that names no folder opens as it is"() {
    const { one, metadata, move } = world()
    metadata(PARENT, ID)
    await move(one)
    assert.deepEqual(metadata(PARENT), ID)
  },

  async "one that can't be read refuses the move, and nothing is written"() {
    const broken: [string, (world: World) => void][] = [
      ["the conversation's metadata is damaged", ({ metadata }) => metadata(PARENT, Buffer.from([0xff, 0xff]))],
      ["a subagent's metadata is damaged", ({ metadata }) => metadata(CHILD, Buffer.from([0xff, 0xff]))],
      ["a subagent's database is empty", ({ path }) => writeFileSync(path(CHILD), "")],
      ["a subagent has no metadata", ({ path }) => { const db = new DatabaseSync(path(CHILD)); db.exec("DELETE FROM trajectory_metadata_blob"); db.close() }],
    ]
    for (const [why, breaks] of broken) {
      const now = world()
      const other = now.started(PARENT, now.metadata(PARENT))
      breaks(now)
      const before = files(now)
      await assert.rejects(now.move(now.one), (error) => lost({ error }), why)
      assert.deepEqual(files(now), before, why)
      assert.ok(now.metadata(other).includes(RECORDED))
    }
  },

  async "a conversation locked for a moment moves, and one locked for longer refuses, with the event loop never held"() {
    for (const how of ["IMMEDIATE", "EXCLUSIVE"] as const) {
      const { one, two, path, move, metadata, made } = world()
      let release = held(path(PARENT), how)
      const timer = setTimeout(() => release(), 300)
      const waited = await longestStop(() => move(one))
      clearTimeout(timer)
      for (const id of [PARENT, CHILD]) assert.equal(made(id), one)
      const before = [PARENT, CHILD].map((id) => metadata(id))
      release = held(path(PARENT), how)
      const refused = await longestStop(() => assert.rejects(move(two), (error) => onlyRefused({ error })))
      release()
      assert.deepEqual([PARENT, CHILD].map((id) => metadata(id)), before, "the subagent, written first, is put back")
      assert.ok(Math.max(waited, refused) < 1_000, `the event loop stood still for ${Math.round(Math.max(waited, refused))} ms`)
      await move(two)
      for (const id of [PARENT, CHILD]) assert.equal(made(id), two)
    }
  },

  async "a move cut short is put back as the conversation next opens, in either folder"() {
    const now = world()
    await now.move(now.one)
    const before = [PARENT, CHILD].map((id) => now.metadata(id))
    const release = held(now.path(PARENT), "IMMEDIATE")
    const cut = now.move(now.two).then(() => "moved", () => "refused")
    // The subagent is written and the conversation waits: what a host that ends here leaves.
    for (let left = 100; left && now.made(CHILD) !== now.two; left--) await delay(10)
    assert.equal(now.made(CHILD), now.two)
    const left = ["back", "on"].map((name) => { const home = join(now.at, name); cpSync(now.home, home, { recursive: true }); return home })
    await cut
    release()
    const metadata = (home: string, id: string) => {
      const db = new DatabaseSync(join(home, ".gemini", "antigravity-cli", "conversations", `${id}.db`))
      try { return Buffer.from(Row.parse(db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get()).data) } finally { db.close() }
    }
    for (const home of left) for (const suffix of ["-journal", "-wal", "-shm"]) rmSync(join(home, ".gemini", "antigravity-cli", "conversations", `${PARENT}.db${suffix}`), { force: true })
    await now.move(now.one, PARENT, left[0])
    assert.deepEqual([PARENT, CHILD].map((id) => metadata(left[0]!, id)), before)
    await now.move(now.two, PARENT, left[1])
    for (const id of [PARENT, CHILD]) assert.equal(agyFolder(agyMadeIn(metadata(left[1]!, id))!), now.two)
    for (const home of left) assert.deepEqual(readdirSync(join(home, ".gemini", "antigravity-cli", "conversations")).filter((name) => !name.endsWith(".db")), [], "nothing of the move is left")
  },

  async "nothing that may pass is a lost session: the move is refused, all is as it was, and it goes again"() {
    // One of each kind SQLite has, met as the subagent is read and as it's written, after which the rest is put back.
    for (const [why, errcode] of [["out of memory", 7], ["read-only", 8], ["an I/O error", 10], ["a short read", 522], ["a full disk", 13], ["can't open", 14], ["not permitted", 23]] as const)
      for (const at of ["SELECT data", "UPDATE"]) {
        const now = world()
        await now.move(now.one)
        const before = files(now)
        let met = false
        await withPrepared((sql, path) => {
          if (met || !sql.startsWith(at) || path !== now.path(CHILD)) return
          met = true
          throw Object.assign(new Error(why), { errcode })
        }, () => assert.rejects(now.move(now.two), (error) => onlyRefused({ error }), `${why} at ${at}`))
        assert.deepEqual(files(now), before, `${why} at ${at}`)
        await now.move(now.two)
        assert.deepEqual([PARENT, CHILD].map((id) => now.made(id)), [now.two, now.two])
      }
    // A folder in the database's place is a real one that can't be opened.
    const now = world(), away = join(now.at, "away.db")
    renameSync(now.path(CHILD), away)
    mkdirSync(now.path(CHILD))
    await assert.rejects(now.move(now.one), (error) => onlyRefused({ error }))
    rmSync(now.path(CHILD), { recursive: true })
    renameSync(away, now.path(CHILD))
    await now.move(now.one)
    assert.equal(now.made(CHILD), now.one)
  },

  async "a conversation another writer changed during the move isn't a lost session"() {
    const now = world(), own = workspace([uri(now.three)])
    await now.move(now.one)
    const was = now.metadata(PARENT)
    let changed = false
    await withPrepared((sql, path) => {
      if (changed || !sql.startsWith("UPDATE") || path !== now.path(CHILD)) return
      changed = true
      now.metadata(CHILD, own)
    }, () => assert.rejects(now.move(now.two), (error) => onlyRefused({ error })))
    assert.deepEqual([now.metadata(PARENT), now.metadata(CHILD)], [was, own])
  },

  async "a host that holds the move's lock for half a minute refuses the next, alone, and loses no session"() {
    const now = world()
    await now.move(now.one)
    const release = held(moveLock(now), "EXCLUSIVE")
    const real = Date.now
    let ahead = 0
    Date.now = () => real() + ahead
    const refusal = assert.rejects(now.move(now.two), (error) => onlyRefused({ error }))
    await delay(100)
    ahead = 31_000
    try { await refusal } finally { Date.now = real; release() }
    await now.move(now.two)
    assert.equal(now.made(PARENT), now.two)
  },

  async "a damaged lock of the move's own is mended, and costs no session"() {
    const now = world()
    await now.move(now.one)
    writeFileSync(moveLock(now), "not a database, though as long as the header of one is".repeat(100))
    await now.move(now.two)
    for (const id of [PARENT, CHILD]) assert.equal(now.made(id), now.two)
    assert.equal(readFileSync(moveLock(now), "utf8"), "")
  },

  async "a lock met between two reads of one conversation is waited out too"() {
    const { one, path, made, move } = world()
    let locked = 0
    await withPrepared((sql, at) => {
      if (locked || !sql.includes("FROM steps") || at !== path(PARENT)) return
      locked++
      throw Object.assign(new Error("database is locked"), { errcode: 5 })
    }, () => move(one))
    assert.deepEqual([locked, made(PARENT), made(CHILD)], [1, one, one])
  },

  async "what a move left behind changes nothing in a conversation that has gone on since"() {
    const { one, two, three, path, metadata, move } = world()
    await move(one)
    const before = [PARENT, CHILD].map((id) => metadata(id))
    note(path(PARENT), [PARENT, CHILD].map((id) => ({ id, was: workspace([uri(three)]), now: workspace([uri(two)]) })))
    await move(one)
    assert.deepEqual([PARENT, CHILD].map((id) => metadata(id)), before)
    assert.ok(!existsSync(`${path(PARENT)}.mako-move`))
  },

  async "a move cut short is put back though one it wrote was damaged or deleted since"() {
    for (const breaks of [(path: string) => writeFileSync(path, "not a database, though as long as one's header is"), (path: string) => writeFileSync(path, ""), (path: string) => rmSync(path)]) {
      const { one, two, path, metadata, move } = world()
      await move(one)
      const was = metadata(PARENT), cut = workspace([uri(two)])
      note(path(PARENT), [{ id: CHILD, was: metadata(CHILD), now: cut }, { id: PARENT, was, now: cut }])
      metadata(PARENT, cut)
      breaks(path(CHILD))
      const left = existsSync(path(CHILD))
      await move(one)
      assert.deepEqual([metadata(PARENT), existsSync(path(CHILD))], [was, left])
      assert.ok(!existsSync(`${path(PARENT)}.mako-move`))
    }
  },

  async "what a host that ended had half written of its note goes as the conversation next opens, and a live one's stays"() {
    const { one, path, move } = world()
    await move(one)
    const half = (pid: number, id = PARENT) => `${path(id)}.mako-move.mako-${pid}-0123abcd.tmp`
    const gone = spawnSync(process.execPath, ["-e", ""]).pid
    for (const file of [half(gone), half(process.ppid), half(gone, CHILD)]) writeFileSync(file, "[")
    await move(one)
    assert.deepEqual([half(gone), half(process.ppid), half(gone, CHILD)].map((file) => existsSync(file)), [false, true, true])
  },

  async "two hosts that open a conversation at once leave it whole in one folder"() {
    for (const second of ["three", "one"] as const) {
      const now = world()
      await now.move(now.one)
      const release = held(now.path(PARENT), "IMMEDIATE")
      const first = now.move(now.two)
      for (let left = 100; left && now.made(CHILD) !== now.two; left--) await delay(10)
      const other = now.move(now[second])
      setTimeout(release, 300)
      await Promise.all([first, other])
      assert.deepEqual([PARENT, CHILD].map((id) => now.made(id)), [now[second], now[second]], `the second in ${second}`)
      assert.deepEqual(readdirSync(join(now.data, "conversations")).filter((name) => !name.endsWith(".db")), [], "with nothing left among agy's files")
    }
  },

  async "a Thread whose worktree is gone goes on in its session, and in a new one when the saved one is damaged"() {
    const whole = world()
    assert.deepEqual(await worktreeGone(whole), { statuses: ["completed", "completed"], starts: [{ cwd: whole.two, resume: PARENT }], lost: false })
    const damages: [string, (world: World) => void][] = [
      ["a subagent's database is empty", ({ path }) => writeFileSync(path(CHILD), "")],
      ["the note of a move is torn", ({ path }) => writeFileSync(`${path(PARENT)}.mako-move`, '[{"name":"')],
      ["the note of a move is empty", ({ path }) => writeFileSync(`${path(PARENT)}.mako-move`, "")],
      ["the note of a move is a later Mako's", ({ path }) => writeFileSync(`${path(PARENT)}.mako-move`, '{"version":2}')],
    ]
    for (const [why, breaks] of damages) {
      const now = world()
      breaks(now)
      assert.deepEqual(await worktreeGone(now), { statuses: ["completed", "completed"], starts: [{ cwd: now.two, resume: undefined }], lost: true }, why)
    }
  },

  async "a Thread whose worktree is gone keeps its session when another writer holds it"() {
    const now = world()
    const release = held(now.path(CHILD), "EXCLUSIVE")
    const { statuses, starts, lost } = await worktreeGone(now, release)
    assert.deepEqual({ first: statuses[0] !== "completed", starts, lost }, { first: true, starts: [{ cwd: now.two, resume: PARENT }], lost: false })
  },

  "a Thread moving into its worktree goes on as the same conversation": () => intoWorktree(world(), true),
  async "one whose subagent can't be moved forks there, and its session isn't opened"() {
    const now = world()
    writeFileSync(now.path(CHILD), "")
    await intoWorktree(now, false)
  },
} satisfies Record<string, () => Promise<void>>

/** The folders agy is told of: its entries', as it reads them, each also in field 7. */
function listed(metadata: Buffer): string[] {
  const read = (number: number) => {
    const found: Buffer[] = []
    for (let at = 0; at < metadata.length;) {
      const varint = () => { let value = 0; for (let shift = 0; ; shift += 7) { const byte = metadata[at++]!; value |= (byte & 127) << shift; if (byte < 128) return value } }
      const tag = varint(), length = varint()
      if (tag >> 3 === number) found.push(metadata.subarray(at, at + length))
      at += length
    }
    return found
  }
  const again = read(7).map((each) => agyFolder(each.toString())!)
  assert.deepEqual(read(1).map((each) => agyFolder(each.subarray(2, 2 + each[1]!).toString())!), again)
  return again
}

/** Each conversation's database as it is on disk, and nothing else beside them. */
const files = ({ data }: World) => Object.fromEntries(readdirSync(join(data, "conversations")).map((name) => [name, readFileSync(join(data, "conversations", name)).toString("base64")]))

/** A Thread on the conversation in `one`, one turn in, with what Mako does before agy loads a session; `work` goes on from there. */
async function withThread(now: World, work: (owner: LiveConversations, conversation: string, answer: string, starts: { cwd: string; resume?: string }[]) => Promise<void>): Promise<void> {
  const { one, two, home, at } = now
  const starts: { cwd: string; resume?: string }[] = []
  const state = (cwd: string, session: string): LiveSessionState => ({ id: session, nativeId: PARENT, nativePath: now.path(PARENT), harness: "antigravity", cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] })
  const unavailable = { kind: "unavailable", reason: "Injected driver fixture" } as const
  const driver: ProviderLiveDriver = {
    ...noCapabilities, provider: "antigravity", available: () => true,
    // What Antigravity itself declares; the rest stands in for its process.
    resume: fixtureResume({ elsewhere }), fork: antigravityAcp.fork.kind === "native" ? noCapabilities.fork : antigravityAcp.fork,
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" }, launchEnvironment: unavailable, nativeIdentity: unavailable,
    nativeExclusion: NO_NATIVE_EXCLUSION, nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" }, turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    start: async (cwd, options) => {
      // As `acp.ts` does, before it asks agy to load the session.
      if (options.resume) await beforeLoad({ nativeId: options.resume, cwd, env: { HOME: home } })
      starts.push({ cwd, resume: options.resume })
      return state(cwd, options.conversationId)
    },
    prompt: async (session, _text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      for (const status of ["running", "ready"] as const) owner.observe({ type: "live-session", session: { ...state(starts.at(-1)!.cwd, session), status } })
    },
    permission: async () => {}, cancel: async () => {}, setMode: async () => {}, close: async () => {},
  }
  const owner: LiveConversations = new LiveConversations({
    root: join(at, "journals"), appPath: at, driver: () => driver, history: async () => null, emit() {},
    providerIdleMs: 60_000, providerWarmLimit: 10, checkpoint: async () => "checkpoint",
    resumeVerdict: async ({ lost }) => lost ? { kind: "unavailable", reason: "agy no longer has it", lost } : { kind: "resumable", record: "same" },
    projectFolderOfRemoved: (cwd) => cwd === one && !existsSync(cwd) ? two : undefined,
  })
  try {
    const conversation = randomUUID()
    await owner.start("antigravity", one, { conversationId: conversation })
    const answer = randomUUID()
    owner.submit(conversation, answer, "a turn to go on from")
    for (let left = 500; left && !(owner.snapshot(conversation)?.requests[0]?.status === "completed" && !owner.lifecycleWork().length); left--) await delay(10)
    await work(owner, conversation, answer, starts)
  } finally {
    await owner.stop()
  }
}

/** Moves a Thread on the conversation from `one` to `two`: the same conversation and the same session, or a fork. */
async function intoWorktree(now: World, goesOn: boolean): Promise<void> {
  const { one, two } = now
  const warned: string[] = []
  await withThread(now, async (owner, conversation, answer, starts) => {
    const moved = await moveIntoWorktree({
      conversations: owner,
      worktrees: {
        joinFolder: async () => undefined,
        prepareFork: async () => ({ cwd: two, path: two, branch: "mako/moved", copied: 0, tookMs: 0, spare: false }),
        moveChanges: async () => { const none = { files: 0, lines: 0, paths: [] }; return { came: none, stayed: { others: none, person: none, uncertain: none, unattributed: none }, split: [], brought: false, unstaged: [] } },
        attach: async () => {}, abandon: async () => {},
      },
      warn: (message, facts) => { warned.push(`${message}: ${facts.reason}`) },
    }, conversation, { id: randomUUID(), provider: "antigravity", point: { kind: "run", requestId: answer }, thread: "parent", worktree: true, move: true }, one)
    assert.equal(moved.relocated, goesOn)
    assert.equal(moved.conversation.session.id === conversation, goesOn)
    assert.equal(moved.conversation.session.cwd, two)
    if (goesOn) assert.deepEqual([warned, starts], [[], [{ cwd: one, resume: undefined }, { cwd: two, resume: PARENT }]], "its session reopens in the worktree")
    else {
      assert.match(moved.refused ?? "", /couldn't be moved/)
      assert.ok(starts.every((start) => start.resume === undefined), "agy never opens the session with the folder it left in place")
      assert.ok(now.metadata(PARENT).includes(RECORDED), "and the conversation is as it was, where it was")
    }
  })
}

/** Sends a Thread that slept in `one`, its worktree gone since, two messages; what became of each, and of its session. */
async function worktreeGone(now: World, between = () => {}): Promise<{ statuses: string[]; starts: { cwd: string; resume?: string }[]; lost: boolean }> {
  const statuses: string[] = []
  let found: Awaited<ReturnType<typeof worktreeGone>> = { statuses, starts: [], lost: false }
  await withThread(now, async (owner, conversation, _answer, starts) => {
    assert.equal(owner.hibernateIfIdle(conversation), true)
    for (let left = 200; left && owner.session(conversation)?.connection !== "hibernated"; left--) await delay(10)
    rmSync(now.one, { recursive: true })
    starts.length = 0
    for (const text of ["the first message after", "the next"]) {
      owner.submit(conversation, randomUUID(), text)
      const status = () => owner.snapshot(conversation)!.requests.at(-1)!.status
      for (let left = 600; left && !["failed", "completed", "held"].includes(status()); left--) await delay(10)
      statuses.push(status())
      if (statuses.length === 1) between()
    }
    found = { statuses, starts, lost: owner.snapshot(conversation)!.control!.bindings.some(({ lost }) => lost) }
  })
  return found
}

const failed: string[] = []
const check = async ([name, run]: [string, () => Promise<void>]) => {
  try {
    await run()
    console.log(`ok: ${name}`)
  } catch (error) {
    failed.push(name)
    console.error(`FAILED: ${name}\n${error instanceof Error ? error.stack : String(error)}`)
  }
}
try {
  // Each has a machine of its own, so they run together; those that time this process's event loop or move its clock run alone.
  const timed = ([name]: [string, unknown]) => /event loop|alone/.test(name)
  await Promise.all(Object.entries(cases).filter((each) => !timed(each)).map(check))
  for (const each of Object.entries(cases).filter(timed)) await check(each)
} finally {
  rmSync(root, { recursive: true, force: true })
}
assert.deepEqual(failed, [], `${failed.length} of ${Object.keys(cases).length} cases failed`)
console.log("PASS: an Antigravity conversation moves to another folder with all it started, or not at all")
