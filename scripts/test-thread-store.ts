import assert from "node:assert/strict"
import { userRootFor } from "@mako/host/base/host-environment"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SessionIdSchema, ThreadIdSchema, type Actor } from "@mako/host/contracts/thread-identity"
import { MoveIdSchema, RuntimeIdSchema } from "@mako/host/contracts/thread-execution"
import {
  THREAD_STORE_READS,
  THREAD_STORE_SCHEMA,
  ThreadOperationConflictError,
  ThreadStore,
  ThreadStoreVersionError,
  threadStorePath,
  type JournalFacts,
  type SourceRef,
} from "@mako/host/threads/store"

const root = mkdtempSync(join(tmpdir(), "mako-thread-store-"))
const migration: Actor = { kind: "service", name: "migration" }
const catalog: Actor = { kind: "service", name: "catalog" }
let clock = 1_000
const now = () => clock++

function store(name: string): ThreadStore {
  return new ThreadStore(join(root, `${name}.sqlite`), { now })
}

function journal(input: Partial<JournalFacts> & Pick<JournalFacts, "harness">): JournalFacts {
  return { conversationId: randomUUID(), createdAt: clock++, bindings: [], ...input }
}

function row(harness: string, nativeId: string, path: string, identity?: string): SourceRef {
  const ref: SourceRef = { harness, nativeId, path }
  if (identity) ref.identity = identity
  return ref
}

function count(path: string, sql: string): number {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return Number(Object.values(db.prepare(sql).get() ?? {})[0])
  } finally {
    db.close()
  }
}

function identityAndVersion(): void {
  const path = join(root, "identity.sqlite")
  const first = new ThreadStore(path, { now })
  const device = first.deviceId
  const principal = first.localPrincipal
  first.close()
  const reopened = new ThreadStore(path, { now })
  assert.equal(reopened.deviceId, device, "the device ID is minted once per store")
  assert.equal(reopened.localPrincipal, principal, "the local person is minted once per store")
  reopened.close()

  const db = new DatabaseSync(path)
  assert.equal(db.prepare("SELECT value FROM store_meta WHERE key = 'reads'").get()?.value, String(THREAD_STORE_READS), "a store says the oldest format that reads it")
  // A newer format that says nothing of `reads` is read by its own format only (`scripts/test-store-formats.ts` covers one this build reads).
  db.prepare("UPDATE store_meta SET value = ? WHERE key = 'schema'").run(String(THREAD_STORE_SCHEMA + 1))
  db.prepare("DELETE FROM store_meta WHERE key = 'reads'").run()
  db.close()
  const before = readFileSync(path)
  assert.throws(() => new ThreadStore(path, { now }), ThreadStoreVersionError, "a newer format no build of this one's reads is refused")
  assert.deepEqual(readFileSync(path), before, "a refused store is not written")

  assert.equal(threadStorePath(userRootFor({ dataRoot: "/tmp/fixture", appData: "/Users/me/Library/Application Support", home: "/Users/me" })), "/tmp/fixture/threads.sqlite", "a fixture root keeps its own store")
  // In the person's own home, only the Mako they keep shares the per-user store.
  const mine = { appData: "/Users/me/Library/Application Support", home: "/Users/me", person: "/Users/me" }
  assert.equal(threadStorePath(userRootFor({ ...mine, dataRoot: "/Users/me/Library/Application Support/mako-dev" })), "/Users/me/.mako/threads.sqlite", "the dev profile shares the per-user store")
  assert.equal(threadStorePath(userRootFor({ ...mine, dataRoot: "/Users/me/Library/Application Support/Mako" })), "/Users/me/.mako/threads.sqlite", "so does the installed app")
  assert.equal(threadStorePath(userRootFor({ ...mine, dataRoot: "/Users/me/Library/Application Support/mako-fixture-1a2b3c4d" })), "/Users/me/.mako/threads.sqlite", "and a fixture desk, which opens it read-only")
  assert.equal(threadStorePath(userRootFor({ ...mine, dataRoot: "/Users/me/Library/Application Support/mako-sandbox-1a2b3c4d" })), "/Users/me/Library/Application Support/mako-sandbox-1a2b3c4d/threads.sqlite", "a sandbox desk keeps its own")
  assert.equal(threadStorePath(userRootFor({ ...mine, dataRoot: "/Users/me/Library/Application Support/mako-review-proof/profile" })), "/Users/me/Library/Application Support/mako-review-proof/profile/threads.sqlite", "and so does a proof's profile")
  // In a home a test or proof made, every profile is that stand-in person's.
  assert.equal(threadStorePath(userRootFor({ ...mine, person: "/Users/someone", dataRoot: "/Users/me/Library/Application Support/mako-sync-proof/profile" })), "/Users/me/.mako/threads.sqlite", "a proof's home shares its own store")
}

function startedJournals(): void {
  const threads = store("started")
  const started = journal({ harness: "codex", bindings: [{ provider: "codex", nativeId: "codex-1", path: "/codex/rollout-1.jsonl" }] })
  const placed = threads.registerJournal(started, migration)
  assert.deepEqual(threads.registerJournal(started, migration), placed, "registering a journal again changes nothing")
  const thread = threads.thread(placed.thread)
  assert.equal(thread?.owner, threads.localPrincipal, "a migrated Thread is owned by the local person")
  assert.deepEqual(thread?.sessions, [placed.session], "a migrated Session is the only member of its Thread")
  assert.notEqual(placed.session, started.conversationId, "a Session ID is not a conversation ID")
  const other = threads.registerJournal(journal({ harness: "codex" }), migration)
  assert.notEqual(other.session, placed.session, "a journal with nothing in common gets its own Session")
  assert.notEqual(other.thread, placed.thread)
  threads.close()
}

function reopenedJournals(): void {
  const threads = store("reopen")
  const first = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "claude-1", path: "/claude/a/claude-1.jsonl" }] })
  const second = journal({ harness: "claude", threadPath: "/claude/a/claude-1.jsonl", bindings: [{ provider: "claude", nativeId: "claude-1", path: "/claude/a/claude-1.jsonl" }] })
  const third = journal({ harness: "claude", threadPath: "/claude/a/claude-1.jsonl", bindings: [{ provider: "claude", nativeId: "claude-1" }] })
  const placed = threads.registerJournals([third, second, first], migration)
  assert.equal(placed.get(second.conversationId)?.session, placed.get(first.conversationId)?.session, "a reopened journal joins the Session it resumed")
  assert.equal(placed.get(third.conversationId)?.session, placed.get(first.conversationId)?.session)

  const pathless = journal({ harness: "devin", bindings: [{ provider: "devin", nativeId: "devin-1" }] })
  const again = journal({ harness: "devin", bindings: [{ provider: "devin", nativeId: "devin-1" }] })
  const devin = threads.registerJournals([pathless, again], migration)
  assert.equal(devin.get(again.conversationId)?.session, devin.get(pathless.conversationId)?.session, "pathless bindings of one native session share a Session")

  const unplaced = journal({ harness: "opencode", bindings: [{ provider: "opencode", nativeId: "oc-9" }] })
  const reopenedWithPath = journal({ harness: "opencode", threadPath: "/opencode/db#oc-9", bindings: [{ provider: "opencode", nativeId: "oc-9", path: "/opencode/db#oc-9" }] })
  threads.registerJournals([unplaced, reopenedWithPath], migration)
  threads.resolveRefs([row("opencode", "oc-9", "/opencode/db#oc-9")], catalog)
  assert.equal(threads.journalPlacement(reopenedWithPath.conversationId)?.session, threads.journalPlacement(unplaced.conversationId)?.session, "a pathless journal and a reopen with the path join once the catalog names the row")
  threads.close()
}

function distinctStores(): void {
  const threads = store("collision")
  const acp = journal({ harness: "cursor", threadPath: "/cursor/chats/w/agent-1/store.db", bindings: [{ provider: "cursor", nativeId: "agent-1", path: "/cursor/chats/w/agent-1/store.db" }] })
  const copy = journal({ harness: "cursor", threadPath: "/cursor/projects/p/agent-1.jsonl", bindings: [{ provider: "cursor", nativeId: "agent-1", path: "/cursor/projects/p/agent-1.jsonl" }] })
  const placed = threads.registerJournals([acp, copy], migration)
  assert.notEqual(placed.get(acp.conversationId)?.session, placed.get(copy.conversationId)?.session, "two stores with one native ID stay two Sessions")
  const rows = threads.resolveRefs([
    row("cursor", "agent-1", "/cursor/projects/p/agent-1.jsonl", "chats:agent-1"),
    row("cursor", "agent-1", "/cursor/chats/w/agent-1/store.db"),
  ], catalog)
  assert.equal(rows.get("/cursor/chats/w/agent-1/store.db")?.session, placed.get(acp.conversationId)?.session)
  assert.equal(rows.get("/cursor/projects/p/agent-1.jsonl")?.session, placed.get(copy.conversationId)?.session)
  assert.equal(threads.conflicts.length, 0)

  const fresh = store("collision-catalog")
  const catalogOnly = fresh.resolveRefs([
    row("cursor", "agent-2", "/cursor/chats/w/agent-2/store.db"),
    row("cursor", "agent-2", "/cursor/projects/p/agent-2.jsonl", "chats:agent-2"),
  ], catalog)
  assert.notEqual(catalogOnly.get("/cursor/chats/w/agent-2/store.db")?.session, catalogOnly.get("/cursor/projects/p/agent-2.jsonl")?.session, "catalog rows with different identities are different Sessions")
  fresh.close()
  threads.close()
}

function claudeAliases(): void {
  for (const order of ["account first", "alias first"] as const) {
    const threads = store(`aliases-${order.replace(" ", "-")}`)
    const owner = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "claude-2", path: "/claude/account/claude-2.jsonl" }] })
    const placed = threads.registerJournal(owner, migration)
    const account = row("claude", "claude-2", "/claude/account/claude-2.jsonl")
    const alias = row("claude", "claude-2", "/claude/default/claude-2.jsonl")
    const refs = order === "account first" ? [account, alias] : [alias, account]
    for (const ref of refs) threads.place(ref, catalog)
    assert.equal(threads.place(alias, catalog).session, placed.session, `${order}: an account alias is the journal's Session`)
    assert.equal(threads.place(account, catalog).session, placed.session)
    assert.equal(threads.conflicts.length, 0)
    threads.close()
  }

  const threads = store("aliases-reopen")
  const first = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "claude-3", path: "/claude/account/claude-3.jsonl" }] })
  const reopened = journal({ harness: "claude", threadPath: "/claude/default/claude-3.jsonl", bindings: [{ provider: "claude", nativeId: "claude-3", path: "/claude/default/claude-3.jsonl" }] })
  const placed = threads.registerJournals([first, reopened], migration)
  assert.notEqual(placed.get(first.conversationId)?.session, placed.get(reopened.conversationId)?.session, "before the catalog, different paths are not assumed to be one session")
  threads.resolveRefs([
    row("claude", "claude-3", "/claude/default/claude-3.jsonl"),
    row("claude", "claude-3", "/claude/account/claude-3.jsonl"),
  ], catalog)
  assert.equal(threads.journalPlacement(reopened.conversationId)?.session, threads.journalPlacement(first.conversationId)?.session, "the catalog identity joins a reopen through an alias")
  const merged = placed.get(reopened.conversationId)?.session
  assert.ok(merged)
  assert.deepEqual(threads.sessionPlacement(merged), threads.journalPlacement(first.conversationId), "a merged Session's ID still resolves")
  threads.close()
}

function symlinkedRoots(): void {
  const real = join(root, "native", "claude", "projects")
  const profile = join(root, "native", "account-home")
  mkdirSync(join(real, "repo"), { recursive: true })
  mkdirSync(profile, { recursive: true })
  symlinkSync(real, join(profile, "projects"))
  writeFileSync(join(real, "repo", "claude-7.jsonl"), "{}\n")
  const devin = join(root, "native", "devin")
  mkdirSync(devin, { recursive: true })
  writeFileSync(join(devin, "sessions.db"), "")
  symlinkSync(devin, join(root, "native", "devin-link"))

  const threads = store("symlinks")
  const opened = journal({ harness: "claude", threadPath: join(profile, "projects", "repo", "claude-7.jsonl"), bindings: [{ provider: "claude", nativeId: "claude-7", path: join(profile, "projects", "repo", "claude-7.jsonl") }] })
  const placed = threads.registerJournal(opened, migration)
  const listed = realpathSync(join(real, "repo", "claude-7.jsonl"))
  assert.equal(threads.resolveRefs([row("claude", "claude-7", listed)], catalog).get(listed)?.session, placed.session, "a path through a symlinked root is the file the catalog lists")
  const child = journal({ harness: "devin", bindings: [{ provider: "devin", nativeId: "devin-7", path: `${join(root, "native", "devin-link", "sessions.db")}#devin-7` }] })
  const devinPlace = threads.registerJournal(child, migration)
  const devinRow = `${realpathSync(join(devin, "sessions.db"))}#devin-7`
  assert.equal(threads.resolveRefs([row("devin", "devin-7", devinRow)], catalog).get(devinRow)?.session, devinPlace.session, "a session inside a database keeps its suffix")
  assert.equal(threads.conflicts.length, 0)
  threads.close()
}

/**
 * A Fin's session file named before its folder exists: a harness writes its sessions into a dated folder it makes on
 * the day's first session, and a Fin's journal names the file as its run starts. Under a home reached through a symlink
 * (macOS's /tmp is /private/tmp), the journal's path resolved nothing while the catalog, listing the file once it was
 * written, read the real one, so it filed the Fin's own session as a Thread of its own, titled with Mako's brief.
 */
function sessionFolderMadeLater(): void {
  const real = join(root, "native", "real-home")
  mkdirSync(join(real, ".codex", "sessions"), { recursive: true })
  const home = join(root, "native", "linked-home")
  symlinkSync(real, home)
  const file = join(home, ".codex", "sessions", "2026", "11", "30", "rollout-fin-1.jsonl")
  const threads = store("folder-made-later")
  const fin = threads.registerJournal(journal({ harness: "codex", bindings: [{ provider: "codex", nativeId: "fin-1", path: file }] }), migration)
  mkdirSync(join(real, ".codex", "sessions", "2026", "11", "30"), { recursive: true })
  writeFileSync(join(real, ".codex", "sessions", "2026", "11", "30", "rollout-fin-1.jsonl"), "{}\n")
  const listed = realpathSync(file)
  assert.equal(threads.resolveRefs([row("codex", "fin-1", listed)], catalog).get(listed)?.session, fin.session, "the catalog's row is the Fin's own session, not a Thread of its own")
  // Every harness alike: a per-project folder made on the first session there, and a session inside a database.
  const claudeFile = join(home, ".claude", "projects", "-work-site", "fin-2.jsonl")
  const claudeFin = threads.registerJournal(journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "fin-2", path: claudeFile }] }), migration)
  mkdirSync(join(real, ".claude", "projects", "-work-site"), { recursive: true })
  writeFileSync(join(real, ".claude", "projects", "-work-site", "fin-2.jsonl"), "{}\n")
  const claudeRow = realpathSync(claudeFile)
  assert.equal(threads.resolveRefs([row("claude", "fin-2", claudeRow)], catalog).get(claudeRow)?.session, claudeFin.session)
  const database = join(home, ".local", "share", "opencode", "opencode.db")
  const dbFin = threads.registerJournal(journal({ harness: "opencode", bindings: [{ provider: "opencode", nativeId: "fin-3", path: `${database}#fin-3` }] }), migration)
  mkdirSync(join(real, ".local", "share", "opencode"), { recursive: true })
  writeFileSync(join(real, ".local", "share", "opencode", "opencode.db"), "")
  const dbRow = `${realpathSync(database)}#fin-3`
  assert.equal(threads.resolveRefs([row("opencode", "fin-3", dbRow)], catalog).get(dbRow)?.session, dbFin.session)
  assert.equal(threads.conflicts.length, 0)
  threads.close()
}

function ancestry(): void {
  const threads = store("ancestry")
  const parent = journal({ harness: "claude", threadPath: "/claude/a/parent.jsonl", bindings: [{ provider: "claude", nativeId: "parent", path: "/claude/a/parent.jsonl" }] })
  const fork = journal({ harness: "claude", threadPath: "/claude/a/parent.jsonl", ancestry: { parentId: parent.conversationId } })
  const child = journal({ harness: "codex", ancestry: { parentId: parent.conversationId }, bindings: [{ provider: "codex", nativeId: "child", path: "/codex/child.jsonl" }] })
  const placed = threads.registerJournals([child, fork, parent], migration)
  const parentSession = placed.get(parent.conversationId)?.session
  assert.notEqual(placed.get(fork.conversationId)?.session, parentSession, "a fork is its own Session")
  assert.notEqual(placed.get(fork.conversationId)?.thread, placed.get(parent.conversationId)?.thread, "an existing fork keeps its own Thread")
  assert.notEqual(placed.get(child.conversationId)?.session, parentSession, "a fork into another harness is its own Session")
  assert.equal(threads.resolveRefs([row("claude", "parent", "/claude/a/parent.jsonl")], catalog).get("/claude/a/parent.jsonl")?.session, parentSession, "the parent's native row stays the parent's")

  const forkNative = { ...fork, bindings: [{ provider: "claude", nativeId: "parent", path: "/claude/a/parent.jsonl" }] }
  assert.equal(threads.registerJournal(forkNative, migration).session, placed.get(fork.conversationId)?.session, "a fork binding that names its parent's store is not merged")
  assert.equal(threads.journalPlacement(parent.conversationId)?.session, parentSession)
  assert.equal(threads.conflicts.length, 1, "the disagreement is reported")

  const childRow = threads.resolveRefs([row("codex", "child", "/codex/child.jsonl")], catalog)
  assert.equal(childRow.get("/codex/child.jsonl")?.session, placed.get(child.conversationId)?.session, "that fork's own native row is its Session")
  threads.close()
}

/** Delegate, retired, recorded its children as `delegation` Sessions; the store opens them as forks. */
function retiredDelegation(): void {
  const path = join(root, "delegation.sqlite")
  let threads = new ThreadStore(path, { now })
  const parent = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "parent", path: "/claude/d/parent.jsonl" }] })
  threads.registerJournal(parent, migration)
  const child = threads.registerJournal(journal({ harness: "codex", ancestry: { parentId: parent.conversationId }, bindings: [{ provider: "codex", nativeId: "child", path: "/codex/d/child.jsonl" }] }), migration)
  threads.close()
  const origin = () => {
    const db = new DatabaseSync(path)
    try {
      return db.prepare("SELECT origin FROM sessions WHERE id = ?").get(child.session)?.origin
    } finally {
      db.close()
    }
  }
  // A store made before Delegate was retired allows the value; this one's CHECK doesn't.
  const db = new DatabaseSync(path)
  db.exec("PRAGMA ignore_check_constraints = ON")
  db.prepare("UPDATE sessions SET origin = 'delegation' WHERE id = ?").run(child.session)
  db.close()
  assert.equal(origin(), "delegation")
  threads = new ThreadStore(path, { now })
  assert.equal(origin(), "fork", "a Delegate child's Session is a fork once the store opens")
  threads.close()
}

function handoffAndCatalogFirst(): void {
  const threads = store("handoff")
  const imported = threads.resolveRefs([row("codex", "codex-9", "/codex/rollout-9.jsonl")], catalog).get("/codex/rollout-9.jsonl")
  const captured = journal({ harness: "codex", threadPath: "/codex/rollout-9.jsonl", bindings: [{ provider: "codex", nativeId: "codex-9", path: "/codex/rollout-9.jsonl" }] })
  assert.deepEqual(threads.registerJournal(captured, catalog), imported, "capturing a row keeps its identity")

  const handoff = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "claude-9", path: "/claude/a/claude-9.jsonl" }] })
  const placed = threads.registerJournal(handoff, migration)
  const early = threads.resolveRefs([row("grok", "grok-9", "/grok/grok-9")], catalog).get("/grok/grok-9")
  assert.ok(early)
  const extended = { ...handoff, bindings: [...handoff.bindings, { provider: "grok", nativeId: "grok-9", path: "/grok/grok-9" }] }
  assert.deepEqual(threads.registerJournal(extended, migration), placed, "a handoff stays in its Session")
  assert.deepEqual(threads.sessionPlacement(early.session), placed, "a Session the catalog minted first joins the handoff's")
  assert.equal(threads.thread(early.thread)?.id, placed.thread, "its Thread resolves to the handoff's Thread")
  threads.close()
}

function conflicts(): void {
  const threads = store("conflicts")
  const named = threads.resolveRefs([row("opencode", "oc-1", "/opencode/oc-1")], catalog).get("/opencode/oc-1")
  assert.ok(named)
  threads.renameThread({ operationId: randomUUID(), thread: named.thread, title: "Release notes", actor: threads.person() })
  const grouped = journal({ harness: "opencode", bindings: [{ provider: "opencode", nativeId: "oc-2", path: "/opencode/oc-2" }] })
  const groupedPlace = threads.registerJournal(grouped, migration)
  threads.createSession({ operationId: randomUUID(), thread: groupedPlace.thread, actor: threads.person() })
  const extended = { ...grouped, bindings: [...grouped.bindings, { provider: "opencode", nativeId: "oc-1", path: "/opencode/oc-1" }] }
  assert.deepEqual(threads.registerJournal(extended, migration), groupedPlace)
  assert.equal(threads.resolveRefs([row("opencode", "oc-1", "/opencode/oc-1")], catalog).get("/opencode/oc-1")?.session, named.session, "a titled Thread is never merged away")
  assert.equal(threads.conflicts.length, 1)
  threads.close()
}

/** A title Mako generated is no name of the Thread's own: a Session alone in such a Thread joins the one its native session belongs to, as an untitled one does. */
function generatedTitleMerges(): void {
  const threads = store("generated-merge")
  const handoff = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "claude-7", path: "/claude/a/claude-7.jsonl" }] })
  const placed = threads.registerJournal(handoff, migration)
  const early = threads.resolveRefs([row("grok", "grok-7", "/grok/grok-7")], catalog).get("/grok/grok-7")
  assert.ok(early)
  assert.equal(threads.claimGeneratedTitle({ thread: early.thread, conversation: handoff.conversationId, holder: "host" }), true)
  assert.equal(threads.writeGeneratedTitle({ thread: early.thread, holder: "host", title: "Release notes" })?.source, "auto")
  const extended = { ...handoff, bindings: [...handoff.bindings, { provider: "grok", nativeId: "grok-7", path: "/grok/grok-7" }] }
  assert.deepEqual(threads.registerJournal(extended, migration), placed, "the handoff stays in its Session")
  assert.deepEqual(threads.sessionPlacement(early.session), placed, "the Session with only a generated title joins it")
  assert.equal(threads.conflicts.length, 0)
  threads.close()
}

function receipts(): void {
  const threads = store("receipts")
  const placed = threads.registerJournal(journal({ harness: "grok", bindings: [{ provider: "grok", nativeId: "g", path: "/grok/g" }] }), migration)
  const operationId = randomUUID()
  const created = threads.createSession({ operationId, thread: placed.thread, actor: threads.person() })
  assert.deepEqual(threads.createSession({ operationId, thread: placed.thread, actor: threads.person() }), created, "a repeated operation returns its first result")
  assert.deepEqual(threads.thread(placed.thread)?.sessions, [placed.session, created.session], "the new Session is the Thread's next tab")
  const other = threads.registerJournal(journal({ harness: "grok" }), migration)
  assert.throws(() => threads.createSession({ operationId, thread: other.thread, actor: threads.person() }), ThreadOperationConflictError, "a reused operation ID with other content is refused")
  const tab = journal({ harness: "cursor", session: created.session, bindings: [{ provider: "cursor", nativeId: "tab", path: "/cursor/tab" }] })
  assert.deepEqual(threads.registerJournal(tab, threads.person()), created, "a journal started in a + tab registers into it")
  const renamed = threads.renameThread({ operationId: randomUUID(), thread: placed.thread, title: "  Parser  ", actor: threads.person() })
  assert.equal(renamed.title, "Parser")
  assert.equal(renamed.titleSource, "user")
  threads.close()
}

/** A reader of placed rows keeps them while `placementVersion` holds: another write leaves it, a placement moves it. */
function placementVersion(): void {
  const threads = store("placement-version")
  const placed = threads.resolveRefs([row("opencode", "pv-1", "/opencode/pv-1")], catalog).get("/opencode/pv-1")
  assert.ok(placed)
  const settled = threads.placementVersion()
  const written = threads.version()
  threads.renameThread({ operationId: randomUUID(), thread: placed.thread, title: "Parser", actor: threads.person() })
  assert.notEqual(threads.version(), written, "a rename is a write")
  assert.equal(threads.placementVersion(), settled, "but places nothing")
  threads.resolveRefs([row("opencode", "pv-1", "/opencode/pv-1")], catalog)
  assert.equal(threads.placementVersion(), settled, "a row placed already is the same placement")
  threads.resolveRefs([row("opencode", "pv-2", "/opencode/pv-2")], catalog)
  assert.notEqual(threads.placementVersion(), settled, "a new row's placement moves it")
  threads.close()
}

function threadGroups(): void {
  const path = join(root, "groups.sqlite")
  const threads = new ThreadStore(path, { now })
  const parent = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "p", path: "/claude/a/p.jsonl" }] })
  const home = threads.registerJournal(parent, migration)
  assert.deepEqual(threads.groups(), [], "a Thread with one Session is no group")

  const fork = journal({ harness: "codex", ancestry: { parentId: parent.conversationId, placement: "parent-thread" } })
  const forked = threads.registerJournal(fork, migration)
  assert.equal(forked.thread, home.thread, "a fork asked into its parent's Thread joins it")
  assert.notEqual(forked.session, home.session, "as its own Session")
  assert.deepEqual(threads.group(home.thread)?.sessions.map((session) => [session.id, session.started]), [[home.session, true], [forked.session, true]])
  // A fork's tab names the Session it was forked from, read alike one Thread at a time and all at once.
  assert.deepEqual(threads.group(home.thread)?.sessions.map((session) => session.forkOf), [undefined, home.session])
  assert.deepEqual(threads.groups(), [threads.group(home.thread)])

  const tab = threads.createSession({ operationId: randomUUID(), thread: home.thread, actor: threads.person() })
  assert.deepEqual(threads.group(home.thread)?.sessions.at(-1), { id: tab.session, origin: "new", started: false }, "an unsent tab's Session is empty")
  const started = journal({ harness: "opencode", session: tab.session })
  assert.deepEqual(threads.registerJournal(started, threads.person()), tab)
  assert.equal(threads.group(home.thread)?.sessions.at(-1)?.started, true, "its first journal starts it")
  assert.deepEqual(threads.groups().map((group) => group.id), [home.thread])

  const stray = journal({ harness: "grok", session: SessionIdSchema.parse(randomUUID()) })
  assert.notEqual(threads.registerJournal(stray, migration).thread, home.thread, "a journal naming an unknown Session starts its own Thread")
  threads.close()

  const reopened = new ThreadStore(path, { now })
  assert.deepEqual(reopened.registerJournals([started, fork, parent], migration).get(started.conversationId), tab, "a restart places a tab's journal in its Session again")
  assert.deepEqual(reopened.journalPlacement(fork.conversationId), forked)
  const leaving = reopened.beginMove({ move: MoveIdSchema.parse(randomUUID()), thread: home.thread, target: { kind: "cloud", runtime: RuntimeIdSchema.parse(randomUUID()) }, actor: reopened.person() })
  assert.equal(leaving.sessions.length, 3)
  const late = journal({ harness: "devin", ancestry: { parentId: parent.conversationId, placement: "parent-thread" } })
  assert.notEqual(reopened.registerJournal(late, migration).thread, home.thread, "a fork of a moving Thread gets its own Thread")
  reopened.close()
}

/**
 * What a report of every Session in the sync window reads of the store, many at once: each read once, then answered from
 * memory until any commit, this host's or another's; the same as reading each alone.
 */
function manyAtOnce(): void {
  const path = join(root, "many.sqlite")
  const first = new ThreadStore(path, { now })
  const parent = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "m-p", path: "/claude/m/p.jsonl" }] })
  const home = first.registerJournal(parent, migration)
  const forked = first.registerJournal(journal({ harness: "codex", ancestry: { parentId: parent.conversationId, placement: "parent-thread" } }), migration)
  const alone = first.registerJournal(journal({ harness: "grok" }), migration)
  const other = first.registerJournal(journal({ harness: "cursor" }), migration)
  const tab = first.createSession({ operationId: randomUUID(), thread: other.thread, actor: first.person() })
  first.renameThread({ operationId: randomUUID(), thread: home.thread, title: "Parser", actor: first.person() })
  const unknown = SessionIdSchema.parse(randomUUID())
  const sessions = [home.session, forked.session, alone.session, tab.session, unknown]
  const executions = first.executionsOf(sessions)
  assert.deepEqual([...executions.keys()], [home.session, forked.session, alone.session, tab.session], "a Session the store never saw is left out")
  for (const session of sessions) assert.deepEqual(executions.get(session), first.execution(session), "as each reads alone")
  const titles = first.titlesOf([home.thread, alone.thread])
  assert.deepEqual(titles.get(home.thread), { title: "Parser", titleSource: "user" })
  assert.deepEqual(titles.get(alone.thread), {})

  const listing = first.listingMemberships([home.thread, alone.thread, home.thread, other.thread])
  assert.equal(listing.size, 3)
  for (const [id, entry] of listing) assert.deepEqual(entry, { sessions: first.thread(id)?.sessions, apex: false })
  assert.equal(first.listingMemberships([alone.thread]).get(alone.thread), listing.get(alone.thread))
  assert.deepEqual(listing.get(other.thread)?.sessions, [other.session, tab.session], "an unstarted tab keeps its place")

  // The groups, as reading each Thread alone gives them, in the order of each one's first Session.
  const expected = () => {
    const db = new DatabaseSync(path, { readOnly: true })
    const ids = db.prepare("SELECT thread_id FROM memberships GROUP BY thread_id HAVING count(*) > 1 ORDER BY min(added_at), thread_id").all().map((each) => String(each.thread_id))
    db.close()
    return ids.flatMap((id) => first.group(ThreadIdSchema.parse(id)) ?? [])
  }
  const groups = first.groups()
  assert.deepEqual(groups, expected())
  assert.deepEqual(groups.map((group) => group.id), [home.thread, other.thread])

  // Nothing committed since: answered from memory.
  assert.equal(first.groups(), groups, "the groups again, not read again")
  assert.equal(first.executionsOf([home.session]).get(home.session), executions.get(home.session), "an execution again, not read again")

  // Another host's commit: read again, and what it changed is said.
  const second = new ThreadStore(path, { now })
  second.renameThread({ operationId: randomUUID(), thread: alone.thread, title: "Lexer", actor: second.person() })
  assert.deepEqual(first.titlesOf([alone.thread]).get(alone.thread), { title: "Lexer", titleSource: "user" }, "another host's rename")
  assert.notEqual(first.groups(), groups, "read again after another host's commit")
  second.createSession({ operationId: randomUUID(), thread: alone.thread, actor: second.person() })
  assert.deepEqual(first.groups(), expected(), "a Session another host added to a Thread")
  assert.equal(first.groups().length, 3)
  assert.deepEqual(first.listingMemberships([alone.thread]).get(alone.thread)?.sessions, second.thread(alone.thread)?.sessions)
  second.keepApex({ thread: alone.thread, name: "Work", createdAt: now(), changedAt: now(), from: "thread", by: "person", owner: { kind: "person", id: second.localPrincipal } })
  assert.equal(first.listingMemberships([alone.thread]).get(alone.thread)?.apex, true, "another host promoted the Thread")
  first.dropApex(alone.thread)
  assert.equal(first.listingMemberships([alone.thread]).get(alone.thread)?.apex, false, "local demotion invalidates the listing")
  second.close()

  // This host's own write: read again too.
  const before = first.executionsOf([home.session]).get(home.session)
  first.beginMove({ move: MoveIdSchema.parse(randomUUID()), thread: home.thread, target: { kind: "cloud", runtime: RuntimeIdSchema.parse(randomUUID()) }, actor: first.person() })
  assert.equal(before?.state, "here")
  assert.equal(first.executionsOf([home.session]).get(home.session)?.state, "leaving", "a move begun here")
  assert.deepEqual(first.executionsOf([forked.session]).get(forked.session), first.execution(forked.session))
  first.close()
}

function twoHosts(): void {
  const path = join(root, "shared.sqlite")
  const first = new ThreadStore(path, { now })
  const second = new ThreadStore(path, { now })
  const ref = row("codex", "shared", "/codex/shared.jsonl")
  const fromFirst = first.place(ref, catalog)
  assert.deepEqual(second.place(ref, catalog), fromFirst, "a second host reads the first host's answer")
  const alias = row("claude", "c", "/claude/default/c.jsonl")
  const early = second.place(alias, catalog)
  first.registerJournal(journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "c", path: "/claude/account/c.jsonl" }] }), migration)
  const joined = first.place(row("claude", "c", "/claude/account/c.jsonl"), catalog)
  assert.notEqual(joined.session, early.session, "the first host merged the catalog-only Session")
  assert.deepEqual(second.place(alias, catalog), joined, "another host's merge clears the second host's memory")
  assert.equal(count(path, "SELECT count(*) FROM sources"), 2)
  first.close()
  second.close()
}

/**
 * A host starting places every row of its catalog again, each one placed by the host before: read, never written, so
 * the store's caches (its Threads' groups, read again after every write) stand. `placeAll` places the same rows a
 * slice at a time, as `placeMany` does at once.
 */
async function settledRowsAtStart(): Promise<void> {
  const path = join(root, "settled.sqlite")
  const before = new ThreadStore(path, { now })
  const rows = Array.from({ length: 300 }, (_, index) => row(index % 2 ? "codex" : "claude", `settled-${index}`, `/settled/${index}.jsonl`))
  const placed = before.placeMany(rows, catalog)
  const forked = before.place(row("codex", "settled-fork", "/settled/fork.jsonl"), catalog)
  before.close()

  const starting = new ThreadStore(path, { now })
  const version = starting.version()
  const groups = starting.groups()
  assert.deepEqual(starting.placeMany(rows, catalog), placed, "each row in the Thread the host before placed it in")
  assert.equal(starting.version(), version, "nothing written for rows already placed")
  assert.equal(starting.groups(), groups, "the groups held, not read again")
  // A row the store never saw is still written, beside them.
  const fresh = row("claude", "settled-new", "/settled/new.jsonl")
  const mixed = starting.placeMany([...rows.slice(0, 5), fresh], catalog)
  assert.notEqual(starting.version(), version, "a new row is written")
  assert.equal(mixed.size, 6)
  assert.ok(mixed.get(fresh.path)?.thread && !placed.has(fresh.path))
  // A harness fork's row goes through the write, which joins it to its parent's Thread as before.
  const fork = { ...row("codex", "settled-fork", "/settled/fork.jsonl"), parentNativeId: "settled-1" }
  assert.equal(starting.place(fork, catalog).session, forked.session)
  starting.close()

  const sliced = new ThreadStore(path, { now })
  const many = [...rows, ...Array.from({ length: 700 }, (_, index) => row("grok", `sliced-${index}`, `/sliced/${index}.jsonl`))]
  assert.equal(await sliced.placeAll(many, catalog), 1_000, "every row placed, slice by slice")
  const again = sliced.placedAlready(many)
  assert.equal(again.size, 1_000, "and held in memory")
  for (const ref of rows) assert.deepEqual(again.get(ref.path), placed.get(ref.path))
  assert.equal(await sliced.placeAll(many, catalog), 0, "none placed twice")
  sliced.close()
}

function placementLog(): void {
  const path = join(root, "placement-log.sqlite")
  const first = new ThreadStore(path, { now })
  const second = new ThreadStore(path, { now })
  const a = row("codex", "a", "/codex/a.jsonl")
  const b = row("codex", "b", "/codex/b.jsonl")
  const c = row("codex", "c", "/codex/c.jsonl")
  const [placedA, placedB, placedC] = [a, b, c].map((ref) => first.place(ref, catalog))
  assert.ok(placedA && placedB && placedC)

  // An older build writes through the triggers the store installed, not through this class.
  const raw = new DatabaseSync(path)
  const moveRaw = (session: string, thread: string) => raw.prepare("UPDATE memberships SET thread_id = ? WHERE session_id = ?").run(thread, session)
  raw.exec("DROP TRIGGER placement_member_moved")
  moveRaw(placedB.session, placedC.thread)
  first.close()
  const reopened = new ThreadStore(path, { now })
  moveRaw(placedB.session, placedB.thread)
  assert.deepEqual(reopened.place(b, catalog), placedB, "opening a store puts its triggers back")
  moveRaw(placedA.session, placedC.thread)
  assert.equal(reopened.place(a, catalog).thread, placedC.thread, "a Session another writer moved is read again")

  const moveUnlogged = (session: string, thread: string) => {
    raw.exec("DROP TRIGGER placement_member_moved")
    moveRaw(session, thread)
    raw.exec("CREATE TRIGGER placement_member_moved AFTER UPDATE OF thread_id ON memberships WHEN OLD.thread_id IS NOT NEW.thread_id BEGIN INSERT INTO placement_changes (session_id) VALUES (NEW.session_id); END")
  }
  moveUnlogged(placedB.session, placedC.thread)
  moveRaw(placedA.session, placedA.thread)
  assert.equal(reopened.place(a, catalog).thread, placedA.thread)
  assert.equal(reopened.place(b, catalog).thread, placedB.thread, "a foreign commit evicts only the Sessions it logged")

  raw.prepare("INSERT INTO placement_changes (seq, session_id) VALUES ((SELECT max(seq) FROM placement_changes) + 50, 'pruned')").run()
  second.place(row("codex", "d", "/codex/d.jsonl"), catalog)
  assert.equal(reopened.place(b, catalog).thread, placedC.thread, "a gap in the log forgets every placement")

  // Timed against placing the same rows in this process, so a loaded Mac slows both.
  const refs = Array.from({ length: 5_000 }, (_, index) => row("claude", `bulk-${index}`, `/claude/bulk-${index}.jsonl`))
  let started = performance.now()
  const bulk = reopened.placeMany(refs, catalog)
  const placing = performance.now() - started
  const sample = refs[0]?.path ?? ""
  const kept = bulk.get(sample)
  assert.ok(kept)
  moveUnlogged(kept.session, placedC.thread)
  moveRaw(placedA.session, placedC.thread)
  raw.close()
  second.place(row("codex", "e", "/codex/e.jsonl"), catalog)
  started = performance.now()
  const served = reopened.placeMany(refs, catalog)
  const ms = performance.now() - started
  assert.equal(served.size, refs.length)
  assert.deepEqual(served.get(sample), kept, "5,000 placed rows are served from memory after another host moved one Session")
  assert.equal(reopened.place(a, catalog).thread, placedC.thread, "while the moved Session is read again")
  assert.ok(ms < placing / 10, `serving 5,000 placed rows after another host's commit took ${ms.toFixed(1)} ms; placing them took ${placing.toFixed(1)} ms`)
  reopened.close()
  second.close()
}

function membership(): void {
  const path = join(root, "membership.sqlite")
  const threads = new ThreadStore(path, { now })
  const person = threads.person()
  const home = threads.registerJournal(journal({ harness: "claude" }), migration)
  const tab = threads.createSession({ operationId: randomUUID(), thread: home.thread, actor: person })
  const later = threads.createSession({ operationId: randomUUID(), thread: home.thread, actor: person })
  const other = threads.registerJournal(journal({ harness: "grok" }), migration)
  assert.deepEqual(threads.thread(home.thread)?.sessions, [home.session, tab.session, later.session], "a new tab's Session is the last tab")
  threads.close()

  const reopened = new ThreadStore(path, { now })
  assert.deepEqual(reopened.thread(home.thread)?.sessions, [home.session, tab.session, later.session], "membership survives a restart")
  reopened.beginMove({ move: MoveIdSchema.parse(randomUUID()), thread: other.thread, target: { kind: "cloud", runtime: RuntimeIdSchema.parse(randomUUID()) }, actor: person })
  assert.throws(() => reopened.createSession({ operationId: randomUUID(), thread: other.thread, actor: person }), /moving/, "a moving Thread takes no new tab")
  assert.deepEqual(reopened.thread(other.thread)?.sessions, [other.session], "a refused tab changes nothing")
  reopened.close()
}

/** A Thread has one worktree per device, even where two Threads with one each became one. */
/** A worktree added, moved home or forgotten is heard (`onWorktrees`): the account's rows say the worktree they're in. */
function worktreesHeard(): void {
  const threads = new ThreadStore(join(root, "worktrees-heard.sqlite"), { now })
  const { thread } = threads.registerJournal(journal({ harness: "claude" }), migration)
  let heard = 0
  const stop = threads.onWorktrees(() => (heard += 1))
  const worktree = { path: "/repo/.worktrees/heard", thread, repoRoot: "/repo", project: "/repo", branch: "mako/heard", base: "main" }
  threads.attachWorktree(worktree)
  assert.equal(heard, 1, "an added worktree is heard")
  threads.attachWorktree(worktree)
  assert.equal(heard, 1, "one already there adds nothing, and isn't")
  threads.reanchorWorktree(worktree.path, "/moved", "/moved")
  assert.equal(heard, 2, "one moved home is heard")
  threads.detachWorktree(worktree.path)
  assert.equal(heard, 3, "one forgotten is heard")
  stop()
  threads.attachWorktree({ ...worktree, path: "/repo/.worktrees/unheard" })
  assert.equal(heard, 3, "and nothing once it stopped listening")
  threads.close()
}

/** Worktree reads depend on worktree rows and Thread aliases, not every report or title commit. */
function worktreeReadInputs(): void {
  const path = join(root, "worktree-inputs.sqlite")
  const threads = new ThreadStore(path, { now })
  let other: ThreadStore | undefined
  try {
    const primary = threads.registerJournal(journal({ harness: "codex", bindings: [{ provider: "codex", nativeId: "cache-parent", path: "/codex/cache-parent" }] }), migration)
    const worktree = { path: "/repo/tree", thread: primary.thread, repoRoot: "/repo", project: "/repo", branch: "mako/tree", base: "main" }
    assert.deepEqual(threads.worktrees(), [])
    threads.attachWorktree(worktree)
    const first = threads.worktrees()[0]
    assert.ok(first)
    for (let n = 0; n < 4; n++) {
      threads.renameThread({ operationId: randomUUID(), thread: primary.thread, title: `Title ${n}`, actor: threads.person() })
      assert.equal(threads.worktrees()[0], first, "an unrelated local commit retains the parsed worktree, not a full reread")
    }
    threads.reanchorWorktree(worktree.path, "/moved", "/moved")
    assert.equal(threads.worktrees()[0]?.repoRoot, "/moved", "own worktree changes invalidate immediately")
    other = new ThreadStore(path, { now })
    threads.worktrees()
    other.reanchorWorktree(worktree.path, "/elsewhere", "/elsewhere")
    assert.equal(threads.worktrees()[0]?.repoRoot, "/elsewhere", "a foreign commit invalidates conservatively")
    other.detachWorktree(worktree.path)
    assert.deepEqual(threads.worktrees(), [], "a foreign removal is not held")
    const childRef = row("codex", "cache-child", "/codex/cache-child")
    const child = threads.place(childRef, catalog)
    threads.attachWorktree({ ...worktree, thread: child.thread })
    assert.equal(threads.worktrees()[0]?.thread, child.thread)
    threads.resolveRefs([{ ...childRef, parentNativeId: "cache-parent" }], catalog)
    assert.equal(threads.worktrees()[0]?.thread, primary.thread, "a local alias change invalidates even if the worktree's row stays")
    threads.detachWorktree(worktree.path)
    assert.deepEqual(threads.worktrees(), [], "own removals invalidate too")
  } finally { other?.close(); threads.close() }
}

/** A held worktree follows local aliases made by both native-fork adoption and reconciliation. */
function worktreeLocalMerges(): void {
  for (const kind of ["fork", "reconcile"] as const) {
    const threads = store(`worktree-local-${kind}`)
    try {
      const ref = row("claude", "merge-worktree", "/claude/default/merge-worktree")
      const loser = threads.place(ref, catalog)
      threads.attachWorktree({ path: `/repo/${kind}`, thread: loser.thread, repoRoot: "/repo", project: "/repo", branch: `mako/${kind}`, base: "main" })
      assert.equal(threads.worktrees()[0]?.thread, loser.thread, "populate the cache before the merge")
      let winner: typeof loser.thread
      if (kind === "fork") {
        const parent = threads.place(row("claude", "merge-parent", "/claude/merge-parent"), catalog)
        winner = parent.thread
        threads.resolveRefs([{ ...ref, parentNativeId: "merge-parent" }], catalog)
      } else {
        const kept = threads.registerJournal(journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "merge-worktree", path: "/claude/account/merge-worktree" }] }), migration)
        winner = kept.thread
        threads.resolveRefs([row("claude", "merge-worktree", "/claude/account/merge-worktree")], catalog)
      }
      assert.notEqual(winner, loser.thread)
      assert.equal(threads.thread(loser.thread)?.id, winner, `${kind}: the alias points at the winner`)
      assert.equal(threads.worktrees()[0]?.thread, winner, `${kind}: a held worktree follows its winning Thread`)
    } finally { threads.close() }
  }
}

function oneWorktreePerThread(): void {
  const path = join(root, "worktrees.sqlite")
  const threads = new ThreadStore(path, { now })
  const kept = threads.registerJournal(journal({ harness: "claude" }), migration)
  const merged = threads.registerJournal(journal({ harness: "codex" }), migration)
  const worktree = (thread: typeof kept.thread, name: string) => ({ path: `/repo/.worktrees/${name}`, thread, repoRoot: "/repo", project: "/repo", branch: `mako/${name}`, base: "main" })
  threads.attachWorktree(worktree(kept.thread, "first"))
  threads.attachWorktree(worktree(merged.thread, "second"))
  threads.close()
  const raw = new DatabaseSync(path)
  raw.prepare("UPDATE threads SET merged_into = ? WHERE id = ?").run(kept.thread, merged.thread)
  raw.close()

  const reopened = new ThreadStore(path, { now })
  assert.deepEqual(reopened.worktrees().map((found) => [found.path, found.thread]), [["/repo/.worktrees/first", kept.thread]], "the first worktree stays the merged Thread's own")
  reopened.close()
}

/** A fork its harness made lands in its parent's Thread, the way a Mako fork does. */
function harnessForks(): void {
  const threads = store("harness-forks")
  const fork = (harness: string, nativeId: string, parent: string): SourceRef => ({ ...row(harness, nativeId, `/${harness}/${nativeId}`), parentNativeId: parent })
  const parent = threads.resolveRefs([row("claude", "p", "/claude/p")], catalog).get("/claude/p")
  assert.ok(parent)
  const child = threads.resolveRefs([fork("claude", "f", "p")], catalog).get("/claude/f")
  assert.equal(child?.thread, parent.thread, "a harness fork joins its parent's Thread")
  assert.deepEqual(threads.thread(parent.thread)?.sessions, [parent.session, child?.session], "as the last tab")

  const batch = threads.resolveRefs([fork("codex", "cf2", "cf1"), fork("codex", "cf1", "c"), row("codex", "c", "/codex/c")], catalog)
  const lineage = batch.get("/codex/c")?.thread
  assert.ok(lineage)
  assert.equal(batch.get("/codex/cf1")?.thread, lineage, "a fork listed before its parent still finds it")
  assert.equal(batch.get("/codex/cf2")?.thread, lineage, "so does a fork of a fork")
  const lone = threads.resolveRefs([fork("grok", "g", "unknown")], catalog).get("/grok/g")
  assert.ok(lone)
  assert.deepEqual(threads.thread(lone.thread)?.sessions, [lone.session], "a fork of a session never seen stands alone")

  const moving = threads.resolveRefs([row("opencode", "m", "/opencode/m")], catalog).get("/opencode/m")
  assert.ok(moving)
  threads.beginMove({ move: MoveIdSchema.parse(randomUUID()), thread: moving.thread, target: { kind: "cloud", runtime: RuntimeIdSchema.parse(randomUUID()) }, actor: threads.person() })
  assert.notEqual(threads.resolveRefs([fork("opencode", "mf", "m")], catalog).get("/opencode/mf")?.thread, moving.thread, "a moving Thread takes no fork")

  // Mako forks the parent; the catalog lists the native fork before Mako records which native session it is.
  const owner = journal({ harness: "claude", bindings: [{ provider: "claude", nativeId: "q", path: "/claude/q" }] })
  const home = threads.registerJournal(owner, migration)
  const early = threads.resolveRefs([fork("claude", "qf", "q")], catalog).get("/claude/qf")
  assert.equal(early?.thread, home.thread)
  const made = journal({ harness: "claude", ancestry: { parentId: owner.conversationId, placement: "parent-thread" } })
  const placed = threads.registerJournal(made, migration)
  const bound = threads.registerJournal({ ...made, bindings: [{ provider: "claude", nativeId: "qf", path: "/claude/qf" }] }, migration)
  assert.deepEqual(bound, placed, "Mako's own fork keeps its Session")
  assert.equal(threads.thread(home.thread)?.id, home.thread, "the parent's Thread keeps its ID")
  assert.deepEqual(threads.thread(home.thread)?.sessions, [home.session, placed.session], "and shows the fork once")
  assert.deepEqual(threads.resolveRefs([fork("claude", "qf", "q")], catalog).get("/claude/qf"), placed, "the native row is Mako's fork")
  threads.close()

  // Imported before its row named a parent: adopted once on the next serve, then left alone.
  const earlier = store("harness-forks-earlier")
  const before = earlier.resolveRefs([row("codex", "a", "/codex/a"), row("codex", "af", "/codex/af")], catalog)
  earlier.close()
  const later = new ThreadStore(join(root, "harness-forks-earlier.sqlite"), { now })
  const adopted = later.resolveRefs([row("codex", "a", "/codex/a"), fork("codex", "af", "a")], catalog)
  const home2 = before.get("/codex/a")?.thread
  const oldThread = before.get("/codex/af")?.thread
  const adoptedFork = adopted.get("/codex/af")
  assert.ok(home2 && oldThread && adoptedFork)
  assert.equal(adoptedFork.thread, home2, "an earlier harness fork joins its parent's Thread")
  assert.equal(later.thread(oldThread)?.id, home2, "its old Thread follows")
  later.close()
}

try {
  identityAndVersion()
  startedJournals()
  reopenedJournals()
  distinctStores()
  claudeAliases()
  symlinkedRoots()
  sessionFolderMadeLater()
  ancestry()
  retiredDelegation()
  handoffAndCatalogFirst()
  conflicts()
  generatedTitleMerges()
  receipts()
  placementVersion()
  threadGroups()
  manyAtOnce()
  twoHosts()
  await settledRowsAtStart()
  placementLog()
  membership()
  oneWorktreePerThread()
  worktreesHeard()
  worktreeReadInputs()
  worktreeLocalMerges()
  harnessForks()
  console.log("thread store: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
