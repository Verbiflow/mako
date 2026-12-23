import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { Git, type RunOptions } from "@mako/git"
import { followHostLog } from "@mako/host/base/host-log"
import { ConversationControlSchema } from "@mako/host/contracts/conversation-control"
import type { LiveRequest, LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { REWIND_POINT_GONE, type RewindPlan, type RunSnapshots, type WorkspaceSnapshot } from "@mako/host/contracts/workspace-snapshots"
import { LiveJournal, SnapshotSettlementReader } from "@mako/host/conversations/live-journal"
import { WorkspaceSnapshots } from "@mako/host/workspaces/snapshots"
import { auditSnapshot } from "./performance-audit-fixtures"

/*
 * What rewind eviction removes and what it never does, on real checkpoints of real repositories: a store shaped like a
 * heavy user's comes under its budget oldest first, and each point left is rewound to. Then each guard alone.
 */
const MB = 1024 ** 2
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-rewind-eviction-")))

/** Git that can stop one command of a capture until it's let go. */
class GatedGit extends Git {
  gate?: { command: string; entered: () => void; resume: Promise<void> }
  override async run(options: RunOptions) {
    const { gate } = this
    if (gate && options.env && options.args.includes(gate.command)) {
      this.gate = undefined
      gate.entered()
      await gate.resume
    }
    return super.run(options)
  }
}

interface Point { id: string; at: number; folder: string; files: Record<string, string> }

/** A store, its conversations' journals and the repositories they work in, in a folder of their own. */
class World {
  readonly home: string
  readonly storage: string
  readonly journals: string
  readonly git = new GatedGit()
  readonly points: Point[] = []
  readonly elsewhere = new Set<string>()
  /** How often the conversations were read: once a pass. */
  reads = 0
  store: WorkspaceSnapshots
  retention: { previewTtlMs?: number; maxSnapshots?: number }

  constructor(name: string, retention: { previewTtlMs?: number } = {}) {
    this.home = join(root, name, "home")
    this.storage = join(root, name, "workspace-snapshots")
    this.journals = join(root, name, "conversations")
    this.retention = retention
    mkdirSync(this.home, { recursive: true })
    this.store = this.open()
  }

  private open(): WorkspaceSnapshots {
    const store = new WorkspaceSnapshots(this.git, this.storage, this.retention)
    const reader = new SnapshotSettlementReader(this.journals, (id) => this.elsewhere.has(id))
    store.followSettlement(() => { this.reads++; return reader.read() })
    return store
  }

  /** As the next host finds it, what this one took no longer its own; `between` changes its database meanwhile. */
  reopen(between?: (db: DatabaseSync) => void): void {
    this.store.close()
    if (between) {
      const db = new DatabaseSync(join(this.storage, "snapshots.sqlite"))
      between(db)
      db.close()
    }
    this.store = this.open()
  }

  repository(...path: string[]): string {
    const cwd = join(this.home, ...path)
    mkdirSync(cwd, { recursive: true })
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd })
    git("init", "-q", "-b", "main")
    writeFileSync(join(cwd, "payload"), "first")
    git("add", ".")
    git("commit", "-qm", "first")
    return cwd
  }

  /** The folder's files as they are now, about 200 KB of each repository's no other checkpoint has. */
  private write(folder: string, repositories: readonly string[]): Record<string, string> {
    return Object.fromEntries(repositories.map((name) => {
      const text = randomBytes(100 * 1024).toString("hex")
      writeFileSync(join(folder, name, "payload"), text)
      return [join(folder, name, "payload"), text]
    }))
  }

  /** A turn in `folder`, its checkpoints before and after as its journal keeps them. */
  async turn(folder: string, repositories: readonly string[] = ["."], more: Partial<LiveRequest> = {}): Promise<LiveRequest> {
    const id = randomUUID(), first = this.write(folder, repositories), at = Date.now()
    const before = await this.store.beginRun(id, folder)
    const second = this.write(folder, repositories), after = await this.store.endRun(id)
    this.points.push({ id: before.id, at, folder, files: first }, { id: after.id, at, folder, files: second })
    return { id, createdAt: at, dispatchedAt: at, status: "completed", text: "a turn", attachments: [], snapshots: ready(before, after), ...more }
  }

  journal(cwd: string, requests: LiveRequest[], more: { status?: LiveSnapshot["session"]["status"]; asking?: boolean } = {}): string {
    const id = randomUUID(), base = auditSnapshot(0, "fixture", 0, 0), written = new LiveJournal(this.journals, id)
    written.commit({ ...base, session: { ...base.session, id, cwd, status: more.status ?? "closed", connection: "disconnected" }, requests, ...more.asking && { control: question() } })
    void written.close()
    return id
  }

  /** The records and groups on the disk, each group by its parts. */
  rows() {
    const db = new DatabaseSync(join(this.storage, "snapshots.sqlite"), { readOnly: true })
    try {
      const records = new Set(db.prepare("SELECT id FROM snapshots").all().map((row) => String(row["id"])))
      const groups = new Map(db.prepare("SELECT id, (SELECT group_concat(json_extract(part.value, '$.id')) FROM json_each(groups.value, '$.parts') AS part) AS parts FROM groups").all()
        .map((row) => [String(row["id"]), String(row["parts"]).split(",")]))
      return { records, groups }
    } finally { db.close() }
  }

  /** Whether every checkpoint of a point is there. */
  has(id: string): boolean {
    const { records, groups } = this.rows()
    return (groups.get(id) ?? [id]).every((part) => records.has(part))
  }

  /** Every pass there is to run at this budget. */
  async evict(maxBytes: number): Promise<void> {
    await this.store.budget.configure({ mode: "evict", maxBytes })
    while ((await this.store.budget.run()).entries.some((entry) => entry.removed));
  }

  /** Everything that may go goes: files the store doesn't know, which it counts and never removes, fill the budget alone. */
  async evictAll(): Promise<void> {
    const ballast = join(this.storage, "ballast")
    mkdirSync(ballast, { recursive: true })
    writeFileSync(join(ballast, "file"), Buffer.alloc(2 * MB))
    await this.evict(MB)
    rmSync(ballast, { recursive: true })
    await this.store.budget.configure({ mode: "evict", maxBytes: 100 * MB })
  }

  plan(targetId: string, expectedId: string): RewindPlan {
    return { sourceId: randomUUID(), targetId, expectedId, fork: { id: randomUUID(), provider: "test", point: { kind: "run", requestId: randomUUID() } } }
  }

  /** Rewinds to a point for real; its files are back as they were. */
  async rewind(point: Point): Promise<void> {
    const preview = await this.store.preview(point.id)
    let completed = 0
    await this.store.restore(this.plan(point.id, preview.current.id), () => { completed++ })
    assert.equal(completed, 1)
    for (const [path, text] of Object.entries(point.files)) assert.ok(readFileSync(path, "utf8") === text, `${path} is as the point saved it`)
  }
}

function ready(before: WorkspaceSnapshot, after: WorkspaceSnapshot): RunSnapshots {
  return { before: { kind: "ready", snapshot: before }, after: { kind: "ready", snapshot: after } }
}

function question() {
  const bindingId = randomUUID()
  return ConversationControlSchema.parse({ activeBindingId: bindingId, bindings: [], transfers: [], questions: [{
    id: randomUUID(), bindingId, native: { sessionId: "fixture", turnId: "fixture", itemId: "fixture", questions: [{ id: "choice", header: "Fixture", question: "Continue?", isSecret: false, allowOther: false, options: [] }] },
  }] })
}

/** The points a request names. */
const named = ({ snapshots }: LiveRequest) => [snapshots?.before, snapshots?.after].flatMap((boundary) => (boundary?.kind === "ready" ? [boundary.snapshot.id] : []))

async function heavyStore(): Promise<void> {
  const world = new World("heavy")
  const project = join(world.home, "project"), tool = world.repository("tool"), both = ["app", "api"]
  for (const name of both) world.repository("project", name)
  // Oldest first: turns nobody works on, points no turn names, an old open question, a request nobody can say arrived,
  // a conversation that went on elsewhere, and newer turns.
  const old = [await world.turn(project, both), await world.turn(project, both)]
  world.journal(project, old)
  const stray = [(await world.store.capture(tool)).id, (await world.store.capture(project)).id]
  const asked = [await world.turn(project, both), await world.turn(project, both)]
  world.journal(project, asked, { asking: true })
  const unsure = [await world.turn(tool), await world.turn(tool, undefined, { status: "uncertain" })]
  world.journal(tool, unsure)
  const moved = [await world.turn(tool), await world.turn(tool)]
  world.elsewhere.add(world.journal(tool, moved))
  const newer = [await world.turn(project, both), await world.turn(tool), await world.turn(project, both)]
  world.journal(world.home, newer)
  // As a store from before kept them: groups with nothing left.
  const dead = Array.from({ length: 40 }, () => randomUUID())
  world.reopen((db) => {
    for (const id of dead) db.prepare("INSERT INTO groups VALUES (?, ?)").run(id, JSON.stringify({ id, scope: project, createdAt: 1, files: 2, parts: both.map((path) => ({ path, id: randomUUID() })) }))
  })
  // A conversation at work in the folder above every repository, and a turn running in one of them.
  world.journal(world.home, [{ id: randomUUID(), createdAt: Date.now(), status: "dispatching", text: "at work", attachments: [] }], { status: "running" })
  const running = randomUUID(), started = await world.store.beginRun(running, tool)

  const maxBytes = 2.5 * MB, full = await world.store.budget.preview()
  assert.ok(full.payloadBytes > maxBytes * 1.5, `the store starts well over its budget: ${full.payloadBytes}`)
  await world.evict(maxBytes)
  const report = await world.store.budget.preview()
  assert.ok(report.payloadBytes <= maxBytes, `under its budget with a conversation at work above every folder: ${report.payloadBytes}`)
  assert.ok(report.payloadBytes > maxBytes / 2, "and no further than it had to go")

  const held = new Set([started.id, ...named(asked[1]!), ...named(unsure[1]!), ...named(moved[1]!)])
  for (const id of held) assert.ok(world.has(id), "what a running turn, an open question, an uncertain request or a move still needs is there")
  const loose = world.points.filter((point) => !held.has(point.id))
  const gone = loose.filter((point) => !world.has(point.id)), left = loose.filter((point) => world.has(point.id))
  assert.ok(gone.length && left.length)
  assert.ok(Math.max(...gone.map((point) => point.at)) <= Math.min(...left.map((point) => point.at)), "the oldest turns went first, whatever folder or conversation they were in")
  assert.ok(named(old[0]!).every((id) => !world.has(id)) && named(newer[2]!).every((id) => world.has(id)))
  assert.ok(named(asked[0]!).every((id) => !world.has(id)), "an old open question keeps none of its conversation's settled turns before it")
  assert.ok(stray.every((id) => !world.has(id)), "and points no turn names, once every conversation says so")
  const { records, groups } = world.rows()
  for (const parts of groups.values()) assert.ok(parts.every((part) => records.has(part)), "a project's point is there whole or not at all, and its row goes with it")
  assert.equal(dead.some((id) => groups.has(id)), false, "group rows with nothing left are gone")

  await world.store.endRun(running)
  const remaining = world.points.filter((point) => world.has(point.id))
  for (const point of remaining) await world.rewind(point)
  for (const point of gone.slice(0, 2)) await assert.rejects(world.store.preview(point.id), new RegExp(REWIND_POINT_GONE), "a point that went says it's gone")
  world.store.close()
  console.log(`PASS: a store at ${(full.payloadBytes / MB).toFixed(1)} MB comes under ${maxBytes / MB} MB oldest first; ${gone.length} points went, and all ${remaining.length} left were rewound to`)
}

async function runningTurn(): Promise<void> {
  const world = new World("running"), cwd = world.repository("app")
  world.journal(cwd, [await world.turn(cwd)])
  const run = randomUUID(), before = await world.store.beginRun(run, cwd)
  await world.evictAll()
  assert.ok(world.has(before.id), "a running turn's own checkpoint stays before any journal names it")
  assert.equal(world.rows().records.size, 1, "and holds none of the folder's others")
  const after = await world.store.endRun(run)
  assert.ok(world.has(before.id) && world.store.trees(before.id, after.id))
  world.store.close()
  console.log("PASS: a running turn keeps its own checkpoint and no other")
}

async function rewindInProgress(): Promise<void> {
  const world = new World("rewinding"), folder = join(world.home, "project"), both = ["app", "api"]
  for (const name of both) world.repository("project", name)
  const turns = [await world.turn(folder, both), await world.turn(folder, both)]
  world.journal(folder, turns)
  const [target] = world.points
  assert.ok(target)
  // Eviction as hard as it can go beside the rewind: its hold covers the second repository before the first is done.
  const preview = await world.store.preview(target.id)
  let restoring = true
  const evicting = (async () => { while (restoring) { await world.evictAll(); await delay(1) } })()
  await world.store.restore(world.plan(target.id, preview.current.id), () => {}).finally(() => { restoring = false })
  await evicting
  for (const [path, text] of Object.entries(target.files)) assert.ok(readFileSync(path, "utf8") === text)
  assert.ok(named(turns[1]!).every((id) => !world.has(id)), "what the rewind doesn't need went meanwhile")

  // A crash after the first repository's part: only its operation is written, and it names the whole.
  const again = await world.turn(folder, both)
  world.journal(folder, [again])
  const point = world.points.at(-2)!, next = await world.store.preview(point.id), whole = world.plan(point.id, next.current.id)
  const parts = [point.id, next.current.id].map((id) => world.rows().groups.get(id)!)
  const first = randomUUID()
  world.reopen((db) => {
    db.prepare("INSERT INTO restores VALUES (?, ?)").run(first, JSON.stringify({ state: "applying", backupId: parts[1]![0], plan: {
      ...whole, fork: { ...whole.fork, id: first }, targetId: parts[0]![0], expectedId: parts[1]![0], whole: { targetId: whole.targetId, expectedId: whole.expectedId, forkId: whole.fork.id } } }))
    db.prepare("UPDATE snapshots SET value = json_remove(value, '$.retainUntil')").run()
  })
  await world.evictAll()
  // A folder's own pruning knows nothing of projects: the second repository's is held by the rewind's name for the whole.
  world.retention = { maxSnapshots: 1 }
  world.reopen()
  for (const name of both) await world.store.prune(join(folder, name))
  for (const id of parts.flat()) assert.ok(world.rows().records.has(id), "an unfinished rewind keeps every repository's checkpoints, not only the part it reached")
  assert.equal(world.has(named(again)[1]!), false)
  world.store.close()
  console.log("PASS: a rewind keeps what it goes to and from, every repository's, while it runs and after a crash")
}

/**
 * A preview's hold in this test: long enough to outlast the preview and the eviction pass after it on a loaded runner,
 * where the two took past 1.5 s beside the other cases. The product's is 30 minutes.
 */
const PREVIEW_HOLD_MS = 10_000

async function previewHold(): Promise<void> {
  const world = new World("preview", { previewTtlMs: PREVIEW_HOLD_MS }), cwd = world.repository("app")
  world.journal(cwd, [await world.turn(cwd), await world.turn(cwd)])
  const target = world.points[0]!, preview = await world.store.preview(target.id)
  await world.evictAll()
  assert.ok(world.has(target.id) && world.has(preview.current.id), "what the person is looking at stays while they decide")
  assert.equal(world.rows().records.size, 2)
  await delay(PREVIEW_HOLD_MS + 100)
  await world.store.budget.maintain()
  assert.equal(world.has(preview.current.id), false, "the preview's own capture is no turn's: it goes once the hold is over, within the budget or not")
  assert.ok(world.has(target.id), "and nothing else does within the budget")
  await assert.rejects(world.store.restore(world.plan(target.id, preview.current.id), () => assert.fail("nothing to complete")), /Review a new preview/)
  world.store.close()
  console.log("PASS: a preview holds its target and its own capture until it expires, and the capture goes after")
}

async function captureBorrowing(): Promise<void> {
  const world = new World("borrowing"), cwd = world.repository("app")
  world.journal(cwd, [await world.turn(cwd)])
  const [first, second] = world.points
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  world.git.gate = { command: "pack-objects", entered: entered.resolve, resume: resume.promise }
  const capture = world.store.capture(cwd)
  await entered.promise
  await world.evictAll()
  assert.ok(world.has(second!.id), "the store a capture reads objects from stays until they're its own")
  assert.equal(world.has(first!.id), false, "one it doesn't read from goes")
  resume.resolve()
  const taken = await capture
  await world.evictAll()
  assert.equal(world.has(second!.id), false, "and it goes once the capture is sealed")
  writeFileSync(join(cwd, "payload"), "something else")
  await world.rewind({ id: taken.id, at: 0, folder: cwd, files: second!.files })
  world.store.close()
  console.log("PASS: a capture's borrowed store stays while it's read, and the capture is whole without it")
}

async function sharedPart(): Promise<void> {
  const world = new World("shared"), folder = join(world.home, "project"), both = ["app", "api"]
  for (const name of both) world.repository("project", name)
  const older = await world.turn(folder, both), newer = await world.turn(folder, both)
  world.journal(folder, [older])
  // A turn that started where an old one ended took one repository's checkpoint again (`api`, listed first).
  const [, oldAfter] = named(older), [newBefore] = named(newer), { groups } = world.rows()
  const shared = groups.get(oldAfter!)![0]!, own = groups.get(oldAfter!)![1]!, replaced = groups.get(newBefore!)![0]!
  world.journal(folder, [{ ...newer, status: "uncertain" }])
  world.reopen((db) => { db.prepare("UPDATE groups SET value = replace(value, ?, ?) WHERE id = ?").run(replaced, shared, newBefore!) })
  await world.evictAll()
  const left = world.rows()
  assert.ok(left.records.has(shared) && world.has(newBefore!), "a checkpoint two points use goes with neither while one stays")
  assert.equal(left.records.has(own), false, "the older point's own part goes")
  assert.equal(left.groups.has(oldAfter!), false, "and the older point with it, never left as half of itself")
  const point = world.points.find(({ id }) => id === newBefore)!
  const oldFiles = world.points.find(({ id }) => id === oldAfter)!.files, first = join(folder, "api", "payload")
  await world.rewind({ ...point, files: { ...point.files, [first]: oldFiles[first]! } })
  world.store.close()
  console.log("PASS: a project's point goes whole, and a part another point uses stays for it")
}

async function unreadAndUnknown(): Promise<void> {
  const world = new World("unknown"), broken = world.repository("broken"), quiet = world.repository("quiet"), away = world.repository("away")
  const unreadable = world.journal(broken, [await world.turn(broken)])
  world.journal(quiet, [await world.turn(quiet)])
  const elsewhere = world.journal(away, [await world.turn(away), await world.turn(away)])
  world.elsewhere.add(elsewhere)
  const stray = await world.store.capture(quiet)
  const [brokenBefore, , quietBefore, , awayOld, , awayLast] = world.points.map(({ id }) => id)
  // Named once while every journal was there: which conversations have points here is known from then on.
  await world.store.budget.preview()
  await world.evict(100 * MB)
  assert.ok(world.has(stray.id), "one this host took may be about to be named")
  world.reopen()

  const path = join(world.journals, `${unreadable}.sqlite`)
  rmSync(`${path}-wal`, { force: true })
  rmSync(`${path}-shm`, { force: true })
  const bytes = readFileSync(path)
  writeFileSync(path, "not a database, but still the person's")
  await world.evictAll()
  assert.ok(world.has(brokenBefore!), "a journal that can't be read keeps its points")
  assert.ok(world.has(stray.id), "and every point no other names, wherever it is")
  assert.equal(world.has(quietBefore!), false, "but none another conversation is known to be done with")
  assert.ok(world.has(awayLast!), "a conversation that went on elsewhere keeps its last turn here")
  assert.equal(world.has(awayOld!), false)

  // Gone altogether: the store remembers a conversation that named a checkpoint, and nobody can ask it now.
  renameSync(path, `${path}.aside`)
  world.reopen()
  await world.evictAll()
  assert.ok(world.has(stray.id) && world.has(brokenBefore!), "a missing journal is no proof that nothing names a point")
  rmSync(`${path}.aside`)
  writeFileSync(path, bytes)
  world.reopen()
  await world.evictAll()
  assert.equal(world.has(stray.id), false, "every conversation read, and none names it: it goes")
  assert.equal(world.has(brokenBefore!), false)
  world.store.close()
  console.log("PASS: a journal that can't be read or is missing keeps its points and every unnamed one; nothing goes without every conversation's word")
}

async function unnamed(): Promise<void> {
  const world = new World("unnamed"), cwd = world.repository("app"), folder = join(world.home, "project"), both = ["one", "two"]
  for (const name of both) world.repository("project", name)
  const kept = await world.turn(cwd)
  world.journal(cwd, [kept])
  await world.store.budget.configure({ mode: "evict", maxBytes: 100 * MB })
  // A message sent back to wait: its run closes with a checkpoint nobody will name.
  const run = randomUUID(), before = await world.store.beginRun(run, cwd)
  assert.equal(world.store.abandonRun(run), before.id)
  await world.store.unname(before.id)
  await world.store.unname(named(kept)[0]!)
  // A project's, group and parts.
  const project = await world.store.capture(folder), parts = world.rows().groups.get(project.id)!
  await world.store.unname(project.id)
  assert.equal(world.rows().groups.has(project.id), false)
  // One repository can't be taken: the other's checkpoint is of no project's.
  const conflicted = join(folder, "two"), git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], { cwd: conflicted, stdio: "pipe" })
  git("checkout", "-q", "-b", "other")
  writeFileSync(join(conflicted, "payload"), "theirs")
  git("commit", "-qam", "theirs")
  git("checkout", "-q", "main")
  writeFileSync(join(conflicted, "payload"), "ours")
  git("commit", "-qam", "ours")
  assert.throws(() => git("merge", "-q", "other"))
  const known = world.rows()
  const refused = randomUUID()
  await assert.rejects(world.store.beginRun(refused, folder), /merge conflicts/)
  world.store.abandonRun(refused)
  const half = [...world.rows().records].filter((id) => !known.records.has(id))
  assert.equal(half.length, 1, "the other repository's checkpoint was saved")
  assert.deepEqual([...world.rows().groups.keys()], [...known.groups.keys()], "with no group for half a project")
  await world.store.budget.maintain()
  const { records } = world.rows()
  for (const id of [before.id, ...parts, ...half]) assert.equal(records.has(id), false, "it goes at the next look, within the budget or not")
  assert.ok(named(kept).every((id) => records.has(id)), "but never one a turn names, whoever gave it up")
  world.store.close()
  console.log("PASS: a checkpoint its turn gave up, or of a project taken in part, goes at the next look")
}

async function restAndWords(): Promise<void> {
  const world = new World("rest"), cwd = world.repository("app"), words: string[] = []
  const unfollow = followHostLog((line) => { if (line.scope === "checkpoints" && /its budget/.test(line.message)) words.push(line.message) })
  try {
    await world.store.budget.configure({ mode: "evict", maxBytes: MB })
    // Every turn's end unknown: nothing can go, however far over the store is.
    const open: LiveRequest[] = []
    for (let index = 0; index < 5; index++) open.push(await world.turn(cwd, undefined, { status: "uncertain" }))
    const id = world.journal(cwd, open)
    assert.equal((await world.store.budget.run()).entries.some((entry) => entry.removed), false)
    assert.ok((await world.store.budget.preview()).payloadBytes > MB)
    const reads = world.reads
    for (let index = 0; index < 4; index++) {
      const run = randomUUID()
      await world.store.beginRun(run, cwd)
      world.store.abandonRun(run)
      world.store.budget.changed()
    }
    assert.equal(world.reads, reads, "a pass that found nothing to free isn't tried again by the turns after it")
    assert.deepEqual(words, ["rewind storage is over its budget; new checkpoints are still saved"], "said once as it goes over, not at each capture")
    rmSync(join(world.journals, `${id}.sqlite`))
    world.journal(cwd, open.map((request) => ({ ...request, status: "completed" })))
    await world.store.budget.maintain()
    await world.evictAll()
    await world.store.capture(cwd)
    assert.equal(words.length, 2)
    assert.match(words[1]!, /within its budget again/)
  } finally { unfollow() }
  world.store.close()
  console.log("PASS: nothing to free rests, and the log says when the store goes over its budget and when it's back")
}

async function besideCaptures(): Promise<void> {
  const world = new World("beside"), folders = ["a", "b", "c"].map((name) => world.repository(name))
  const failed: string[] = []
  const unfollow = followHostLog((line) => { if (/eviction is unavailable/i.test(line.message)) failed.push(String(line.fields?.error)) })
  let capturing = true
  // The store's folder is counted while captures write and drop files in theirs.
  const counting = (async () => { while (capturing) await world.store.budget.preview() })()
  try {
    for (let round = 0; round < 3; round++) await Promise.all(folders.map((folder) => world.turn(folder)))
  } finally {
    capturing = false
    unfollow()
  }
  await counting
  assert.deepEqual(failed, [])
  world.store.close()
  console.log("PASS: the store is counted beside captures whose files come and go")
}

const cases = { heavyStore, runningTurn, rewindInProgress, previewHold, captureBorrowing, sharedPart, unreadAndUnknown, unnamed, restAndWords, besideCaptures }
try {
  const only = process.argv.slice(2)
  const results = await Promise.allSettled(Object.entries(cases).filter(([name]) => !only.length || only.includes(name)).map(async ([name, run]) => {
    try { await run() } catch (error) { throw new Error(name, { cause: error }) }
  }))
  const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  if (failures.length) throw new AggregateError(failures, "rewind eviction")
} finally {
  rmSync(root, { recursive: true, force: true })
}
