import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock, test } from "node:test"
import { Git } from "@mako/git"
import { DeviceCheckpointSchema, type DeviceCheckpoint } from "@mako/protocol/device-checkpoints"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { checkpointAge, continueFromWords } from "@mako/host/contracts/cloud-continues"
import type { PowerReading } from "@mako/host/base/power"
import { parseNetworkCost, type NetworkCost } from "@mako/host/base/network-cost"
import { blobId, SecretScan, checkoutWork, checkpointAccount, CloudCheckpoints, crowdedFolders, heavyFolderOf, spacing, type CheckpointAccount, type CheckpointThread } from "@mako/host/conversations/cloud-checkpoints"
import type { ReadyPlan } from "@mako/host/conversations/cloud-readiness"
import { CloudHandOffs } from "@mako/host/conversations/cloud-handoffs"

/*
 * A cloud checkpoint of every Thread with work its remote lacks (`CloudCheckpoints`), idle ones included: none of a
 * clean or fully pushed checkout, one of uncommitted changes, untracked files and unpushed commits; never a file named
 * like a secret or an untracked one past 8 MB, each named as left; the same checkout not sent twice; uploads spaced by
 * their size but for a turn's end; nothing in Low Power Mode but the flush; a Thread whose work is pushed lets its
 * record go; a project the person opted out keeps none. And the words a continue says of it.
 *
 * What never leaves, past what Git ignores: a file whose text looks like a secret, each blob read once however many
 * captures it's in; dependency and build folders and folders crowded with untracked files, named once each and never
 * read; and a Thread whose unpushed commits hold a secret keeps nothing at all, said, until the commit drops it.
 */

const git = new Git()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()

/** `off`: why this Mac keeps none, as core asks it of the hand-off settings; on unless given. */
function world(off: () => Promise<string | undefined> = async () => undefined, hourlyBytes?: number) {
  const dir = mkdtempSync(join(tmpdir(), "mako-device-checkpoints-"))
  const remote = join(dir, "remote.git")
  const work = join(dir, "work")
  sh(dir, "init", "--bare", remote)
  sh(dir, "clone", remote, work)
  writeFileSync(join(work, "README.md"), "hello\n")
  sh(work, "add", ".")
  sh(work, "commit", "-m", "first")
  sh(work, "push", "origin", "main")
  const sent: Array<{ sha256: string; bytes: number }> = []
  const records: DeviceCheckpoint[] = []
  const dropped: string[] = []
  const account: CheckpointAccount = {
    async sendCloudCheckpointBundle(checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string) {
      const held = sent.some((each) => each.sha256 === checkpoint.sha256)
      if (!held) sent.push({ sha256: checkpoint.sha256, bytes: checkpoint.bytes })
      mkdirSync(join(dir, "bundles"), { recursive: true })
      if (!held) copyFileSync(file, join(dir, "bundles", checkpoint.sha256))
      return { sent: !held }
    },
    async keepCloudCheckpoint(record) {
      records.push(record)
      return { kept: true }
    },
    async dropCloudCheckpoint(thread) {
      dropped.push(thread)
    },
    async listCloudCheckpoints() {
      const newest = new Map(records.filter((each) => !dropped.includes(each.thread)).map((each) => [each.thread, each]))
      return { threads: [...newest.values()].map((each) => ({ thread: each.thread, at: each.at, heardAt: each.at, bytes: each.checkpoint.bytes, changed: each.changed, unpushed: each.unpushed, left: each.left ?? [] })) }
    },
  }
  const told = { changed: 0 }
  const clock = { now: 10_000_000 }
  const power: PowerReading = { lowPower: false, onBattery: false, percent: 100 }
  const optedOut = new Set<string>()
  const network: NetworkCost = { up: true, expensive: false, constrained: false }
  const thread: CheckpointThread = { thread: "3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", conversation: "5e1f8a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b", sessions: [{ session: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", generation: 2 }], running: [], activityAt: clock.now, project: work }
  const plan: ReadyPlan = { thread: thread.thread, folder: work, repository: { url: "https://github.com/ada/api" }, paths: [], harness: "codex" }
  const checkpoints = new CloudCheckpoints({
    file: join(dir, "data", "checkpoints.json"),
    git,
    scratch: join(dir, "scratch"),
    account: () => account,
    off,
    threads: () => [thread],
    threadOf: () => thread.thread,
    plan: async () => plan,
    optedOut: (folder) => optedOut.has(folder),
    power: async () => power,
    network: async () => network,
    now: () => clock.now,
    afterWriteMs: 5, hourlyBytes,
    changed: () => void told.changed++,
  })
  return { dir, work, account, sent, records, dropped, clock, power, network, optedOut, thread, plan, checkpoints, told, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test("sweeps retain actual activity order across clock ticks and make room for urgent turns", async () => {
  const w = world()
  try {
    const now = w.clock.now
    const week = 7 * 24 * 60 * 60_000
    const rows = Array.from({ length: 56 }, (_, rank) => ({
      ...w.thread, conversation: String(rank), thread: String(rank), activityAt: now - rank * 60_000,
    }))
    let listed = [...rows].reverse()
    const order: number[] = []
    const queue = new CloudCheckpoints({
      git, account: () => w.account, off: async () => undefined, file: join(w.dir, "queue.json"), scratch: w.dir,
      threads: () => listed, threadOf: id => id, now: () => w.clock.now++,
      plan: async id => {
        order.push(Number(id))
        if (id === "0") {
          queue.ended("55")
          queue.ended("55")
        }
        throw new Error("Stop after selection")
      },
    })
    await queue.sweep()
    assert.deepEqual(order, [0, 55, ...Array.from({ length: 49 }, (_, i) => i + 1)])
    order.length = 0
    listed = rows.slice(1, 4).map((row, i) => ({ ...row, activityAt: w.clock.now - week - Math.floor(i / 2) }))
    await queue.sweep()
    assert.deepEqual(order, [1, 2], "ties are stable and the seven-day boundary is inclusive")
  } finally {
    w.done()
  }
})

test("a bundle must fit the remaining hourly allowance, but a turn end can still send", async () => {
  const w = world(undefined, 1)
  try {
    writeFileSync(join(w.work, "new.txt"), "local")
    await w.checkpoints.sweep()
    assert.equal(w.sent.length, 0)
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1)
    w.clock.now += spacing(0) + 1
    writeFileSync(join(w.work, "new.txt"), "more")
    await w.checkpoints.sweep()
    assert.equal(w.sent.length, 1)
  } finally {
    w.done()
  }
})

test("a missing bundle preserves the previous checkpoint until another capture is acknowledged", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "new.txt"), "local")
    await w.checkpoints.sweep()
    w.clock.now += spacing(0) + 1
    const keep = w.account.keepCloudCheckpoint
    w.account.keepCloudCheckpoint = async record => ({ kept: false, missing: [record.checkpoint.sha256] })
    writeFileSync(join(w.work, "new.txt"), "more")
    await w.checkpoints.sweep()
    assert.ok(await w.checkpoints.anyKept())
    assert.deepEqual(w.dropped, [])
    w.account.keepCloudCheckpoint = keep
    const send = mock.method(w.account, "sendCloudCheckpointBundle")
    writeFileSync(join(w.work, "new.txt"), "local")
    await w.checkpoints.sweep()
    assert.equal(send.mock.callCount(), 1)
    assert.equal(w.records.length, 2)
  } finally {
    w.done()
  }
})

test("shared repositories require stable per-Thread attribution even when their Git heads stay put", async () => {
  if (process.platform === "win32") return
  const w = world()
  try {
    const project = join(w.dir, "planned")
    const roots = [w.work, join(w.dir, "other")]
    sh(w.dir, "clone", join(w.dir, "remote.git"), roots[1]!)
    sh(w.work, "commit", "--allow-empty", "-m", "local")
    const repositories = roots.map((root, i) => ({
      root, folder: join(project, String(i)), branch: "topic", url: "https://github.com/example/repo" + i,
    }))
    const head = (root: string) => sh(root, "rev-parse", "HEAD")
    let revision = 0
    let changed = false
    const checkpoints = new CloudCheckpoints({
      git, now: () => w.clock.now, account: () => w.account, off: async () => undefined, file: join(w.dir, "planned.json"), scratch: join(w.dir, "scratch"),
      threads: () => [w.thread], threadOf: () => w.thread.thread,
      plan: async () => ({ thread: w.thread.thread, planned: true, project, repositories, folder: repositories[0]!.folder,
        repository: { url: repositories[0]!.url }, paths: [], harness: "codex" }),
      ledger: () => ({
        heard: async () => true, settled: async () => {}, track: async () => {}, head,
        fingerprint: async (root, thread) => {
          assert.equal(thread, w.thread.thread)
          return root === w.work ? String(revision) : "stable"
        },
        partition: (checkout, thread) => {
          if (checkout !== w.work && !changed) {
            revision++
            changed = true
          }
          return { checkout, thread, roots: [], files: [], whole: [], uncertain: [], unattributed: [], ms: 0 }
        },
      }),
    })
    await checkpoints.sweep()
    assert.ok(changed)
    assert.equal(w.sent.length, 0)
    await checkpoints.sweep()
    assert.equal(w.records.length, 1)
    assert.equal(w.records[0]?.unpushed, 1)
  } finally {
    w.done()
  }
})

test("a folder no machine can make is kept by where the machine holds it, once its account takes that", async () => {
  if (process.platform === "win32") return
  const volume = "/home/mako/repos/ada/api"
  // Its own worktree outside home, and the main checkout's changes by the worktree its own branch would have, there and on Windows.
  for (const [name, extra, today] of [
    ["worktree", () => ({}), (work: string) => ({ folder: work })],
    ["planned", (work: string) => ({ planned: true, folder: "/Volumes/trees/api", repositories: [{ root: work, folder: "/Volumes/trees/api", branch: "topic", url: "https://github.com/ada/api" }] }),
      (work: string) => ({ folder: "/Volumes/trees/api", project: "/Volumes/trees/api", projectFrom: work })],
    ["planned-windows", (work: string) => ({ planned: true, folder: "D:\\trees\\api", repositories: [{ root: work, folder: "D:\\trees\\api", branch: "topic", url: "https://github.com/ada/api" }] }), undefined],
  ] as const) {
    const w = world()
    try {
      let takes = false
      let read = 0
      const [first] = w.thread.sessions
      const plan: ReadyPlan = { ...w.plan, cloudRoot: volume, sessionFolders: { [first!.session]: `${volume}/Src` }, ...extra(w.work) }
      const opens = () => w.records.at(-1)!.sessions
      const checkpoints = new CloudCheckpoints({
        git, now: () => w.clock.now, account: () => ({ ...w.account, takesCloudPlace: () => takes }), off: async () => undefined, file: join(w.dir, "place.json"), scratch: join(w.dir, "scratch"),
        threads: () => [w.thread], threadOf: () => w.thread.thread, plan: async () => plan,
        ledger: () => ({
          heard: async () => true, settled: async () => {}, track: async () => {}, head: (root) => sh(root, "rev-parse", "HEAD"), fingerprint: async () => "stable",
          partition: (checkout, thread) => {
            read += 1
            return { checkout, thread, roots: [], files: [], whole: [], uncertain: [], unattributed: [], ms: 0 }
          },
        }),
      })
      const places = () => w.records.map(({ folder, project, projectFrom }) => ({ folder, ...project && { project, projectFrom } }))
      writeFileSync(join(w.work, "new.txt"), "local\n")
      sh(w.work, "commit", "--allow-empty", "-m", "local")
      const sweep = async () => { w.clock.now += 24 * 60 * 60_000; w.thread.activityAt = w.clock.now; await checkpoints.sweep() }
      await sweep()
      const before = today ? [today(w.work)] : []
      assert.deepEqual(places(), before, `${name}: an account before it gets what it can read, or nothing`)
      if (!today) assert.equal(read, 0, "and nothing is captured for it")
      else assert.deepEqual(opens(), w.thread.sessions, "nor is a Session's folder there said to it")
      const sent = w.sent.length
      takes = true
      await sweep()
      const there = { folder: volume, project: volume, projectFrom: w.work }
      assert.deepEqual(places(), [...before, there], name)
      assert.deepEqual(opens(), [{ ...first, folder: `${volume}/Src` }], `${name}: each Session by where the machine opens it`)
      assert.equal(w.sent.length, Math.max(sent, 1), "said again with no bundle sent twice")
      assert.ok(DeviceCheckpointSchema.safeParse(w.records.at(-1)).success)
      // A turn's start sends the kept record again, its places with it; to an account rolled back since, nothing. A Session
      // opened since its capture is named with no folder, which the next capture says.
      const second = { session: randomUUID(), generation: 1 }
      w.thread.sessions.push(second)
      w.thread.running = [{ conversation: w.thread.conversation, request: randomUUID() }]
      checkpoints.started(w.thread.conversation)
      await checkpoints.sweep()
      assert.deepEqual(places(), [...before, there, there], `${name}: a turn's start`)
      assert.deepEqual(opens(), [{ ...first, folder: `${volume}/Src` }, second], `${name}: a turn's start keeps each Session's folder`)
      takes = false
      w.thread.running = [{ conversation: w.thread.conversation, request: randomUUID() }]
      checkpoints.started(w.thread.conversation)
      await checkpoints.sweep()
      assert.deepEqual(places(), [...before, there, there], `${name}: rolled back`)
    } finally {
      w.done()
    }
  }
})

test("a turn's start says no Session's folder on the machine to an account that stopped taking them", async () => {
  const w = world()
  try {
    // From a checkout a machine can make, whose worktree would be on another disk: only the Session's folder is a place of the machine's.
    const [first] = w.thread.sessions
    const root = "/home/ada/api"
    let takes = true
    const checkpoints = new CloudCheckpoints({
      git, now: () => w.clock.now, account: () => ({ ...w.account, takesCloudPlace: () => takes }), off: async () => undefined, file: join(w.dir, "place.json"), scratch: join(w.dir, "scratch"),
      threads: () => [w.thread], threadOf: () => w.thread.thread, plan: async () => ({ ...w.plan, cloudRoot: root, sessionFolders: { [first!.session]: `${root}/Src` } }),
    })
    writeFileSync(join(w.work, "new.txt"), "local\n")
    await checkpoints.sweep()
    assert.deepEqual(w.records.at(-1)?.sessions, [{ ...first, folder: `${root}/Src` }])
    takes = false
    w.thread.running = [{ conversation: w.thread.conversation, request: randomUUID() }]
    checkpoints.started(w.thread.conversation)
    await checkpoints.sweep()
    assert.equal(w.records.length, 2, "the turn's start is said")
    assert.deepEqual(w.records.at(-1)?.sessions, [first], "with no folder")
  } finally {
    w.done()
  }
})

test("a relay passes on whether the account takes a folder's place on a machine", () => {
  const w = world()
  try {
    assert.equal(checkpointAccount({ ...w.account, takesCloudPlace: () => true })?.takesCloudPlace?.(), true)
    assert.equal(checkpointAccount(w.account)?.takesCloudPlace, undefined)
  } finally {
    w.done()
  }
})

test("a clean, pushed checkout keeps none; uncommitted, untracked and unpushed work does, secrets and large files left", async () => {
  const w = world()
  try {
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 0, "nothing the remote lacks: nothing kept")
    writeFileSync(join(w.work, "README.md"), "hello, changed\n")
    writeFileSync(join(w.work, "notes.md"), "new file\n")
    writeFileSync(join(w.work, ".env.local"), "TOKEN=secret\n")
    writeFileSync(join(w.work, "big.bin"), Buffer.alloc(9 * 1024 * 1024, 1))
    sh(w.work, "checkout", "-b", "retry-webhooks")
    sh(w.work, "add", "notes.md")
    sh(w.work, "commit", "-m", "notes, not pushed")
    const work = await checkoutWork(git, w.work)
    assert.equal(work.unpushed, 1)
    assert.deepEqual(work.left.map((each) => [each.relative, each.why]).sort(), [[".env.local", "secret"], ["big.bin", "too-large"]])
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    const [record] = w.records
    assert.ok(record, "a checkpoint kept")
    assert.equal(record.unpushed, 1)
    assert.equal(record.checkpoint.branch, "retry-webhooks")
    assert.deepEqual(record.left?.map((each) => each.why).sort(), ["secret", "too-large"])
    // What the bundle holds, read as a machine reads it: into a clone of the remote.
    const machine = join(w.dir, "machine")
    sh(w.dir, "clone", "--quiet", join(w.dir, "remote.git"), machine)
    sh(machine, "fetch", "--quiet", join(w.dir, "bundles", record.checkpoint.sha256), "refs/*:refs/bundle/*")
    const files = sh(machine, "ls-tree", "-r", "--name-only", record.checkpoint.work).split("\n")
    assert.ok(files.includes("notes.md") && files.includes("README.md"), "the commit and the change are in it")
    assert.ok(!files.includes(".env.local") && !files.includes("big.bin"), "neither the secret nor the large file is")
  } finally {
    w.done()
  }
})

test("the same checkout isn't sent twice, uploads are spaced by size but for a turn's end, and Low Power Mode holds all but the flush", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "a.txt"), "a\n")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1, "unchanged: no new record, no bundle")
    writeFileSync(join(w.work, "a.txt"), "a, again\n")
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1, "within its spacing, a sweep waits")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 2, "a turn's end goes whatever its spacing")
    w.clock.now += spacing(0) + 1
    writeFileSync(join(w.work, "a.txt"), "a, a third time\n")
    w.power.lowPower = true
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 2, "Low Power Mode: nothing")
    w.thread.activityAt = w.clock.now
    await w.checkpoints.flush(w.clock.now + 30_000)
    assert.equal(w.records.length, 3, "the flush goes all the same")
    assert.equal(spacing(15 * 1024 * 1024), 480_000, "a 15 MB delta waits eight minutes")
  } finally {
    w.done()
  }
})

test("a turn's start reaches the account at once, as the record alone, and its end clears it", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "a.txt"), "a\n")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1)
    const bundles = w.sent.length
    // A turn that reads, thinks or runs tests: it writes nothing before this Mac dies.
    const turn = { conversation: w.thread.conversation, request: "2c0f5d8e-3b4a-4f6c-9d7e-8f9a0b1c2d3e" }
    w.thread.running = [turn]
    w.checkpoints.started(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 2, "the record goes again as the turn starts, whatever the spacing")
    assert.deepEqual(w.records[1]!.running, [turn], "saying the turn runs")
    assert.equal(w.records[1]!.checkpoint.sha256, w.records[0]!.checkpoint.sha256, "on the same checkpoint")
    assert.equal(w.sent.length, bundles, "with no bundle: nothing was captured")
    w.thread.running = []
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.at(-1)!.running, undefined, "the turn's end clears it")
  } finally {
    w.done()
  }
})

test("over a phone's hotspot or in Low Data Mode no bundle goes, but a turn's start still says it runs", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "a.txt"), "a\n")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1)
    w.network.expensive = true
    writeFileSync(join(w.work, "a.txt"), "a, changed on the hotspot\n")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.flush(w.clock.now + 30_000)
    assert.equal(w.records.length, 1, "neither a turn's end nor the flush sends a bundle over an expensive network")
    w.thread.running = [{ conversation: w.thread.conversation, request: "2c0f5d8e-3b4a-4f6c-9d7e-8f9a0b1c2d3e" }]
    w.checkpoints.started(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 2, "a turn's start is a record, no bigger than a message: it goes")
    w.network.expensive = false
    w.network.constrained = true
    w.thread.running = []
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 2, "Low Data Mode holds it too")
    assert.deepEqual(parseNetworkCost("network up expensive=1 constrained=0\n"), { up: true, expensive: true, constrained: false })
    assert.equal(parseNetworkCost("network unknown"), undefined)
  } finally {
    w.done()
  }
})

test("work pushed lets the record go, and so does a project opted out", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "a.txt"), "a\n")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1)
    sh(w.work, "add", "a.txt")
    sh(w.work, "commit", "-m", "a")
    sh(w.work, "push", "origin", "main")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.deepEqual(w.dropped, [w.thread.thread], "pushed: nothing left to keep")
    writeFileSync(join(w.work, "b.txt"), "b\n")
    w.optedOut.add(w.work)
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1, "opted out: none kept")
  } finally {
    w.done()
  }
})

test("a continue says its checkpoint's age against when the Mac went quiet, what it holds and what stayed", () => {
  const since = "2026-11-01T10:06:00.000Z"
  const checkpoint = { at: "2026-11-01T10:05:19.000Z", heardAt: "2026-11-01T10:05:20.000Z", changed: 3, unpushed: 2, left: 0, running: false }
  assert.deepEqual(continueFromWords("Ada's MacBook", checkpoint, since), { from: "From its checkpoint 40 s before Ada's MacBook went quiet: 3 changed files and 2 commits not pushed." })
  const older = continueFromWords("Ada's MacBook", { ...checkpoint, heardAt: "2026-11-01T09:54:00.000Z", left: 2, leftWhy: ["secret", "too-large"] }, since)
  assert.equal(older.from, "From its checkpoint 12 min before Ada's MacBook went quiet: 3 changed files and 2 commits not pushed.")
  assert.equal(older.after, "What changed on Ada's MacBook after that stays there, and is kept when it's back.")
  assert.equal(older.left, "2 files stay on Ada's MacBook: secrets, over 8 MB.")
  assert.equal(continueFromWords("Ada's MacBook", { ...checkpoint, left: 3, leftWhy: ["folder", "secret"] }, since).left, "3 files and folders stay on Ada's MacBook: dependency or build folders, secrets.")
  assert.equal(continueFromWords("Ada's MacBook", { ...checkpoint, heardAt: "2026-11-01T10:05:52.000Z", running: true }, since).from, "It was working when Ada's MacBook went quiet. It goes on from its checkpoint 8 s before that, and its agent checks the last step, which may not have finished.")
  assert.equal(continueFromWords("Ada's MacBook", undefined, since).from, "As pushed to GitHub. Changes on Ada's MacBook that weren't pushed stay there.")
  assert.equal(continueFromWords("Ada's MacBook", { ...checkpoint, heardAt: "2026-11-01T10:03:00.000Z" }, since, true).from, "It was working when Ada's MacBook went quiet, on a turn its checkpoint 3 min before that doesn't hold. It goes on from that checkpoint, and the turn doesn't go on by itself: send it again in the cloud.", "a checkpoint from before the turn the list says ran says what becomes of that turn")
  assert.deepEqual([checkpointAge(400), checkpointAge(89_000), checkpointAge(3 * 3_600_000), checkpointAge(50 * 3_600_000)], ["1 s", "89 s", "3 h", "2 days"])
})

/** The files a kept record's bundle holds in its files' tree, read as a machine reads them: into a clone of the remote. */
function bundleFiles(w: ReturnType<typeof world>, record: DeviceCheckpoint, tree: "work" | "index" = "work"): string[] {
  const machine = mkdtempSync(join(w.dir, "machine-"))
  sh(w.dir, "clone", "--quiet", join(w.dir, "remote.git"), machine)
  sh(machine, "fetch", "--quiet", join(w.dir, "bundles", record.checkpoint.sha256), "refs/*:refs/bundle/*")
  return sh(machine, "ls-tree", "-r", "--name-only", record.checkpoint[tree]).split("\n")
}

test("the staged tree is screened even when the working copy replaced that content", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "config.ts"), "-----BEGIN PRIVATE KEY-----")
    writeFileSync(join(w.work, ".env.local"), "fixture")
    writeFileSync(join(w.work, "safe"), "stage")
    sh(w.work, "add", ".")
    writeFileSync(join(w.work, "config.ts"), "plain")
    writeFileSync(join(w.work, "safe"), "later")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    const [record] = w.records
    assert.ok(record)
    for (const tree of ["index", "work"] as const)
      assert.deepEqual(bundleFiles(w, record, tree).sort(), ["README.md", "safe"], tree)
    assert.deepEqual(sh(w.work, "diff", "--cached", "--name-only").split("\n"), [".env.local", "config.ts", "safe"])
  } finally {
    w.done()
  }
})

test("Git reads bounded batches and a short answer cannot publish a checkpoint", async () => {
  const w = world()
  const run = git.run.bind(git)
  let reads = 0
  const reading = mock.method(git, "run", async (input: Parameters<Git["run"]>[0]) => {
    const result = await run(input)
    if (!input.args.includes("--batch")) return result
    assert.ok(result.stdout.length <= 8 * 1024 ** 2 + 3 * 128)
    if (++reads === 2) return { ...result, stdout: result.stdout.subarray(0, -1) }
    return result
  })
  try {
    for (let i = 0; i < 3; i++) writeFileSync(join(w.work, "source-" + i), Buffer.alloc(4 * 1024 ** 2, i))
    await w.checkpoints.sweep()
    assert.equal(reads, 2)
    assert.equal(w.sent.length, 0)
    assert.equal(w.records.length, 0)
    await w.checkpoints.sweep()
    assert.equal(reads, 3, "only the unread blob is missing")
    assert.equal(w.records.length, 1)
  } finally {
    reading.mock.restore()
    w.done()
  }
})

test("an answer survives cache eviction within a single scan", async () => {
  const scan = new SecretScan()
  const first = Buffer.from("-----BEGIN PRIVATE KEY-----")
  const id = blobId(first)
  assert.equal(scan.holds(first), true)
  const others = Array.from({ length: SecretScan.KEPT }, (_, i) => String(i))
  const found = await scan.secrets([id, ...others], async function* (ids) { for (const key of ids) yield [key, Buffer.from(key)] })
  assert.ok(found.has(id))
})

test("an opt-out while Git packs a checkpoint prevents its upload", async () => {
  const w = world()
  const run = git.run.bind(git)
  const packing = mock.method(git, "run", async (input: Parameters<Git["run"]>[0]) => {
    if (input.args.includes("bundle")) w.optedOut.add(w.work)
    return run(input)
  })
  try {
    writeFileSync(join(w.work, "notes.md"), "local")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.ok(w.optedOut.has(w.work))
    assert.equal(w.sent.length, 0)
    assert.equal(w.records.length, 0)
  } finally {
    packing.mock.restore()
    w.done()
  }
})

test("a file whose text looks like a secret stays, named, and each blob is read once however many captures it's in", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "config.ts"), "export const api_key = 'abcdefghijklmnopqrstuvwxyz012345'\n")
    writeFileSync(join(w.work, "notes.md"), "plain notes\n")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    const [record] = w.records
    assert.ok(record, "a checkpoint kept")
    assert.deepEqual(record.left?.map((each) => [each.path.slice(w.work.length + 1), each.why]), [["config.ts", "secret"]])
    assert.equal(record.changed, 1, "the secret isn't counted among what it holds")
    const files = bundleFiles(w, record)
    assert.ok(files.includes("notes.md") && !files.includes("config.ts"), "the secret's file isn't in the bundle")
    const read = w.checkpoints.scan.read
    assert.equal(read, 2, "both changed blobs read once")
    // Nothing changed: no blob is read again. One more file changed: only its blob is.
    w.clock.now += 120_000
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.checkpoints.scan.read, read, "an unchanged blob is never read again")
    writeFileSync(join(w.work, "more.md"), "more\n")
    w.clock.now += 120_000
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.checkpoints.scan.read, read + 1, "only the new blob is read")
    assert.equal(w.checkpoints.scan.holds(Buffer.from("export const api_key = 'abcdefghijklmnopqrstuvwxyz012345'\n")), true, "known by its blob ID")
    assert.equal(w.checkpoints.scan.read, read + 1, "answered from memory")
    assert.equal(blobId(Buffer.from("hi\n")), execFileSync("git", ["hash-object", "--stdin"], { input: "hi\n", encoding: "utf8" }).trim(), "a blob's ID is Git's")
  } finally {
    w.done()
  }
})

test("dependency and build folders, and a folder crowded with untracked files, stay whole, named once each", async () => {
  const w = world()
  try {
    mkdirSync(join(w.work, "node_modules", "left-pad"), { recursive: true })
    writeFileSync(join(w.work, "node_modules", "left-pad", "index.js"), "module.exports = 1\n")
    mkdirSync(join(w.work, "web", "dist"), { recursive: true })
    writeFileSync(join(w.work, "web", "dist", "app.js"), "bundled\n")
    mkdirSync(join(w.work, "fixtures", "frames"), { recursive: true })
    for (let i = 0; i < 2_100; i++) writeFileSync(join(w.work, "fixtures", "frames", `${i}.txt`), `${i}\n`)
    writeFileSync(join(w.work, "src.ts"), "export {}\n")
    const work = await checkoutWork(git, w.work)
    assert.deepEqual(work.left.map((each) => [each.relative, each.why]).sort(), [["fixtures", "folder"], ["node_modules", "folder"], ["web/dist", "folder"]])
    assert.equal(work.changed, 1, "only the source file counts")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    const [record] = w.records
    assert.ok(record)
    const files = bundleFiles(w, record)
    assert.ok(files.includes("src.ts"), "the source file goes")
    assert.ok(!files.some((each) => each.startsWith("node_modules/") || each.startsWith("web/dist/") || each.startsWith("fixtures/")), "no heavy or crowded folder goes")
    assert.equal(heavyFolderOf("web/node_modules/x/y.js"), "web/node_modules")
    assert.equal(heavyFolderOf("src/build.ts"), undefined, "a file named like a folder isn't one")
    assert.deepEqual(crowdedFolders(Array.from({ length: 2_001 }, (_, i) => `a/b/${i}`)), ["a"], "the shallowest crowded folder, once")
  } finally {
    w.done()
  }
})

test("a secret in an unpushed commit keeps the Thread out whole, said once, until the commit drops it", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "notes.md"), "notes\n")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1, "kept before the commit")
    assert.equal(w.told.changed, 1, "the first checkpoint kept is said")
    writeFileSync(join(w.work, "deploy.sh"), "curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz' https://example.invalid\n")
    sh(w.work, "add", "deploy.sh")
    sh(w.work, "commit", "-m", "deploy script")
    w.clock.now += 120_000
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1, "nothing more kept")
    assert.deepEqual(w.dropped, [w.thread.thread], "its record goes")
    assert.deepEqual(w.checkpoints.held(), [{ thread: w.thread.thread, project: w.work, path: "deploy.sh" }])
    assert.equal(w.told.changed, 2, "the hold is said")
    // The commit drops it: kept again, the hold let go.
    sh(w.work, "reset", "--soft", "HEAD~1")
    sh(w.work, "rm", "--cached", "--quiet", "deploy.sh")
    rmSync(join(w.work, "deploy.sh"))
    w.clock.now += 120_000
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 2, "kept again")
    assert.deepEqual(w.checkpoints.held(), [])
    assert.equal(w.told.changed, 4, "the hold's end is said, and so is a checkpoint kept again where none was")
    // A commit adding a file named like a secret holds it too, whatever its text.
    writeFileSync(join(w.work, ".env.production"), "NAME=value\n")
    sh(w.work, "add", "-f", ".env.production")
    sh(w.work, "commit", "-m", "env")
    w.clock.now += 120_000
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.deepEqual(w.checkpoints.held().map((each) => each.path), [".env.production"])
  } finally {
    w.done()
  }
})

test("the list is the account's, and deleting them all reaches a record this Mac's file doesn't name", async () => {
  const w = world()
  try {
    writeFileSync(join(w.work, "notes.md"), "notes\n")
    w.checkpoints.ended(w.thread.conversation)
    await w.checkpoints.sweep()
    const listed = await w.checkpoints.list()
    assert.deepEqual(listed.threads.map((each) => each.thread), [w.thread.thread])
    await w.checkpoints.forgetAll()
    assert.deepEqual(w.dropped, [w.thread.thread])
    assert.deepEqual((await w.checkpoints.list()).threads, [])
  } finally {
    w.done()
  }
})

test("the staging proof's worktree: a turn's start keeps it, its secret and its dependency folder left, the rest carried", async () => {
  const w = world()
  try {
    // As continue-proof --checkpoint leaves it: a commit not pushed, a file not committed, the held turn's agent file,
    // a settings file whose text reads like a secret, and a dependency folder Git doesn't ignore.
    sh(w.work, "checkout", "-q", "-b", "continue-proof-zkqbr")
    writeFileSync(join(w.work, "unpushed-ZKQBR.md"), "committed on the Mac and never pushed\n")
    sh(w.work, "add", "unpushed-ZKQBR.md")
    sh(w.work, "commit", "-q", "-m", "A commit the Mac never pushed")
    writeFileSync(join(w.work, "uncommitted-ZKQBR.md"), "changed on the Mac and not committed\n")
    writeFileSync(join(w.work, "agent-HOLDZKQBR.md"), "written by the agent in HOLDZKQBR\n")
    writeFileSync(join(w.work, "settings-ZKQBR.ts"), 'export const settings = { api_key: "proof0123456789abcdef" }\n')
    mkdirSync(join(w.work, "node_modules", "proof-ZKQBR"), { recursive: true })
    writeFileSync(join(w.work, "node_modules", "proof-ZKQBR", "index.js"), "module.exports = 1\n")
    w.thread.running = [{ conversation: w.thread.conversation, request: "6f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f" }]
    w.checkpoints.started(w.thread.conversation)
    await w.checkpoints.sweep()
    const [record] = w.records
    assert.ok(record, "a turn's start keeps a Thread's first checkpoint")
    assert.equal(record.unpushed, 1)
    assert.deepEqual(record.running?.map((each) => each.request), ["6f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f"])
    assert.deepEqual(record.left?.map((each) => [each.path.slice(w.work.length + 1), each.why]).sort(), [["node_modules", "folder"], ["settings-ZKQBR.ts", "secret"]])
    const files = bundleFiles(w, record)
    for (const carried of ["unpushed-ZKQBR.md", "uncommitted-ZKQBR.md", "agent-HOLDZKQBR.md"]) assert.ok(files.includes(carried), `${carried} is in the bundle`)
    assert.ok(!files.includes("settings-ZKQBR.ts") && !files.some((each) => each.startsWith("node_modules/")), "neither the secret nor the dependency folder is")
  } finally {
    w.done()
  }
})

test("an account relay without the list still keeps checkpoints; one missing a call a checkpoint needs keeps none", () => {
  const calls = { sendCloudCheckpointBundle: async () => ({ sent: true }), keepCloudCheckpoint: async () => ({ kept: true as const }), dropCloudCheckpoint: async () => {} }
  assert.ok(checkpointAccount(calls), "the list is Settings' alone: nothing kept waits on it")
  assert.equal(checkpointAccount({ ...calls, dropCloudCheckpoint: undefined }), undefined)
})

test("on by the account's default: a read of it before this Mac signed in, or one that failed, turns nothing off", async () => {
  // As the host wires them (`core.ts`): the uploader asks the hand-off settings why it's off, and they ask the account.
  // On staging a window read the settings before its Mac had signed in: the failed read was kept as off for ten minutes,
  // and no checkpoint was attempted, nor any line said why.
  const signedIn = { now: false, failing: 0 }
  const policyReads: boolean[] = []
  const w = world(() => handOffs.checkpointsOffBecause())
  const handOffs = new CloudHandOffs({
    file: join(w.dir, "data", "handoff.json"),
    working: () => [],
    moves: { move: async () => ({ kind: "moved", cloudThread: "" }), refusal: async () => undefined, leaving: () => false, settled: async () => 0 },
    unavailable: async () => (signedIn.now ? undefined : "Sign in to Mako Cloud to hand agents to the cloud."),
    changed: () => {},
    account: () => ({
      async checkpointPolicy() {
        policyReads.push(signedIn.now)
        if (!signedIn.now || signedIn.failing-- > 0) throw new Error("This Mac isn't signed in to Mako.")
        return true
      },
      autoContinue: async () => false,
      setAutoContinue: async (on: boolean) => on,
    }),
  })
  try {
    // The window opens and reads the settings while the Mac signs in: the account isn't asked.
    assert.equal((await handOffs.settings()).checkpoints, false)
    assert.deepEqual(policyReads, [], "signed out, the account's default isn't read")
    sh(w.work, "checkout", "-q", "-b", "continue-proof")
    writeFileSync(join(w.work, "uncommitted.md"), "changed on the Mac\n")
    w.checkpoints.started(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 0, "signed out: none")
    assert.deepEqual(policyReads, [], "nor by the uploader")
    // Signed in, a read of the default that fails says so, and isn't kept as an answer: the next ask reads it again.
    signedIn.now = true
    signedIn.failing = 1
    assert.match((await handOffs.checkpointsOffBecause()) ?? "", /the account's default couldn't be read/)
    assert.equal(await handOffs.checkpointsOffBecause(), undefined, "read again, and on")
    assert.deepEqual(policyReads, [true, true])
    w.checkpoints.started(w.thread.conversation)
    await w.checkpoints.sweep()
    assert.equal(w.records.length, 1, "the Thread's checkpoint kept")
    assert.deepEqual(policyReads, [true, true], "the answer is kept: the turn and the sweep read nothing more")
  } finally {
    w.done()
  }
})
