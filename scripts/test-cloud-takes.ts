import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Git } from "@mako/git"
import type { ReturnDeparture, ReturnState } from "@mako/protocol/moves"
import type { ThreadTaking } from "@mako/protocol/thread-taking"
import type { ListedSession } from "@mako/protocol/thread-listing"
import type { ReceivedRecords } from "@mako/sessions/record-sync"
import { CloudReturns, type CloudReturnsOptions } from "@mako/host/conversations/cloud-returns"
import { CloudWorktrees } from "@mako/host/conversations/cloud-worktrees"
import { cloudRuntimeOf } from "@mako/host/conversations/cloud-moves"
import type { ThreadReturnStep } from "@mako/host/contracts/cloud-threads"
import { encodeRuntimeValue, type EncodedValue } from "@mako/host/contracts/runtime-value"
import { DeviceIdSchema, MoveIdSchema, type MoveId } from "@mako/host/contracts/thread-execution"
import { ThreadStore } from "@mako/host/threads/store"
import { captureMoveCheckpoint } from "@mako/host/workspaces/index"
import { ThreadFileHistorySchema, type PathMap, type ThreadFileHistory } from "@mako/protocol/attribution"
import { captureCarry } from "@mako/host/workspaces/move-carry"
import { worktreeCheckout } from "@mako/host/contracts/thread-worktrees"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"

/**
 * A cloud Thread taken by a device that didn't move it there (`CloudReturns`' take, docs/device-network.md), with the
 * device it came from absent throughout: B builds what it needs from the account (the cloud Thread's rows, the moving
 * device's handoff the cloud kept, `ThreadTaking`), clones the repository, asks the machine to release toward itself,
 * lays the machine's checkout in a worktree of its own, takes the records and claims the Thread in its store past every
 * generation the cloud knew. Device A, the one it came from, then hears the account list it on B and records it so
 * (`ThreadStore.movedOn`), once. A failed take gives it back and keeps local edits. One
 * begun in the cloud comes the same way from the list alone.
 */
const root = mkdtempSync(join(tmpdir(), "mako-takes-"))
const git = new class extends Git {
  before?: (args: readonly string[]) => void
  override async run(options: Parameters<Git["run"]>[0]) {
    this.before?.(options.args)
    return super.run(options)
  }
}()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()
let clock = 1_000
const REPOSITORY = "https://github.com/octocat/Hello-World"

/** `bornThere`: the Thread began in the cloud, so the cloud kept no device's handoff of it and says nothing of a move. */
/** `project`: the Thread works in a project folder of two repositories, the second of which the carry brings. `history`: its file history comes too, as a project's does. */
function setup(name: string, options: { bornThere?: boolean; oldCloud?: boolean; project?: boolean; nested?: boolean; collision?: boolean; history?: boolean } = {}) {
  const folder = join(root, name)
  const remote = join(folder, "remote.git")
  const seed = join(folder, "seed")
  sh(root, "init", "--bare", "--quiet", remote)
  sh(root, "clone", "--quiet", remote, seed)
  writeFileSync(join(seed, "a.txt"), "one\n")
  writeFileSync(join(seed, ".gitignore"), "build/\n")
  sh(seed, "add", ".")
  sh(seed, "commit", "--quiet", "-m", "base")
  sh(seed, "push", "--quiet", "origin", "main")
  // The machine's clone, at device A's folder: a commit of the agent's it never pushed, and a file it left.
  const project = "/Users/ada/.mako/worktrees/shop-1234abcd"
  const services = options.nested ? project + "/services" : project
  const aFolder = options.project ? services + "/api" : "/Users/ada/.mako/worktrees/hello-1234abcd/fix-greeting"
  // The project's second repository, its own remote, and the machine's clone of it with a commit of the agent's.
  const webRemote = join(folder, "web.git")
  const webMachine = join(folder, "machine-web")
  const WEB = "https://github.com/octocat/web"
  if (options.project) {
    const webSeed = join(folder, "web-seed")
    sh(root, "init", "--bare", "--quiet", webRemote)
    sh(root, "clone", "--quiet", webRemote, webSeed)
    writeFileSync(join(webSeed, "index.html"), "<p>hi</p>\n")
    sh(webSeed, "add", ".")
    sh(webSeed, "commit", "--quiet", "-m", "base")
    sh(webSeed, "push", "--quiet", "origin", "main")
    sh(root, "clone", "--quiet", webRemote, webMachine)
    // A project's repositories are on the Thread's one branch.
    sh(webMachine, "checkout", "--quiet", "-b", "mako/fix-greeting")
    writeFileSync(join(webMachine, "index.html"), "<p>hi, from the cloud</p>\n")
    sh(webMachine, "commit", "--quiet", "-am", "web in the cloud")
  }
  const machine = join(folder, "machine")
  sh(root, "clone", "--quiet", remote, machine)
  sh(machine, "checkout", "--quiet", "-b", "mako/fix-greeting")
  writeFileSync(join(machine, "a.txt"), "one, changed in the cloud\n")
  sh(machine, "commit", "--quiet", "-am", "in the cloud")
  writeFileSync(join(machine, "b.txt"), "left by the agent\n")

  const cloudThread = `t-${name.padEnd(16, "0").slice(0, 16).replace(/[^0-9a-f]/g, "a")}`
  const runtime = cloudRuntimeOf(cloudThread)
  const conversation = randomUUID()
  const deviceA = DeviceIdSchema.parse(randomUUID())
  const deviceB = DeviceIdSchema.parse(randomUUID())

  // Device A: its Thread moved to the cloud, as `CloudMoves` leaves it. A takes no part in what follows.
  const a = new ThreadStore(join(folder, "a.sqlite"), { now: () => clock++, realPath: (path) => path })
  const placed = a.registerJournal({ conversationId: conversation, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }] }, a.person())
  a.renameThread({ operationId: randomUUID(), thread: placed.thread, title: "Fix the greeting", actor: a.person() })
  const forwardMove = MoveIdSchema.parse(randomUUID())
  a.beginMove({ move: forwardMove, thread: placed.thread, target: { kind: "cloud", runtime }, actor: a.person() })
  const handoff = a.release({ operationId: randomUUID(), move: forwardMove, actor: a.person() })
  a.confirm({ operationId: randomUUID(), receipt: { move: forwardMove, owner: { kind: "cloud", runtime }, sessions: handoff.sessions.map((session) => ({ id: session.id, generation: session.generation + 1 })) }, actor: a.person() })
  const there = a.execution(placed.session)
  assert.ok(there?.state === "elsewhere")
  // The machine's store claimed it one past, as the cloud lists it.
  const row: ListedSession = {
    session: placed.session, thread: placed.thread, threadTitle: "Fix the greeting", conversation, harness: "codex", title: "Fix the greeting",
    state: "idle", folder: aFolder, createdAt: "2026-12-06T10:00:00.000Z", activityAt: "2026-12-06T10:00:00.000Z",
    generation: there.generation + 1, nativeId: "n-1", runsOn: { kind: "cloud", threadId: cloudThread }, listedAt: "2026-12-06T10:00:01.000Z",
    ...options.bornThere && { repository: { url: REPOSITORY } },
  }
  const rows: ListedSession[] = [row]

  // The cloud's returns, by the gateway's rule (one record per return, only forward), and the machine's departure.
  const records = new Map<string, ReturnState>()
  const checkpoints = new Map<string, string>()
  const calls: Array<{ channel: string; args: readonly unknown[] }> = []
  const step = (move: string, next: (record: ReturnState | undefined) => ReturnState | "past"): ReturnState => {
    const record = records.get(move)
    const after = next(record)
    if (after === "past") {
      if (!record) throw new Error("This return wasn't begun")
      return record
    }
    records.set(move, after)
    return after
  }
  const depart = async (): Promise<ReturnDeparture> => {
    const { checkpoint, file } = await captureMoveCheckpoint(git, machine, mkdtempSync(join(folder, "pack-")))
    checkpoints.set(checkpoint.sha256, file)
    const sessions = [{ harness: "codex", nativeId: "n-1", holdings: { "codex:n-1.jsonl": 5 } }]
    // What the machine's journal kept of its files, at its own paths.
    const history = ThreadFileHistorySchema.parse({ format: 1, thread: placed.thread, from: randomUUID(), parts: [], choices: [{ spelling: "a.txt", path: join(aFolder, "a.txt"), at: 1 }] })
    if (!options.project) {
      if (!options.history) return { checkpoint, sessions }
      const carry = await captureCarry(git, { folder: aFolder, repositories: [{ path: aFolder, checkpoint }], outside: [], left: [], gone: [], history }, mkdtempSync(join(folder, "carry-")))
      checkpoints.set(carry.ref.sha256, carry.file)
      return { checkpoint, sessions, carry: carry.ref }
    }
    // The project's other repository rides in the carry, by its own checkpoint, at the machine's path for it.
    const web = await captureMoveCheckpoint(git, webMachine, mkdtempSync(join(folder, "pack-web-")))
    checkpoints.set(web.checkpoint.sha256, web.file)
    const carry = await captureCarry(git, {
      folder: options.nested ? project : aFolder,
      repositories: [{ path: aFolder, checkpoint }, { path: services + "/web", url: WEB, checkpoint: web.checkpoint }],
      outside: [], left: [], gone: [], history,
    }, mkdtempSync(join(folder, "carry-")))
    checkpoints.set(carry.ref.sha256, carry.file)
    return { checkpoint, sessions, carry: carry.ref }
  }
  const callThread = async (_threadId: string, channel: string, args: readonly unknown[]): Promise<EncodedValue> => {
    calls.push({ channel, args })
    if (channel === "mako:move-depart") return encodeRuntimeValue(await depart())
    if (channel === "mako:move-stay") return encodeRuntimeValue({ stayed: true })
    throw new Error(`no ${channel} in this test`)
  }
  const taking: ThreadTaking | undefined = options.oldCloud ? undefined : {
    home: "cloud", repository: { url: REPOSITORY },
    ...!options.bornThere && { folder: aFolder, moved: { move: forwardMove, at: 5, handoff } },
  }
  const unused = () => Promise.reject(new Error("not in this test"))
  const account: ReturnType<CloudReturnsOptions["account"]> = {
    token: async () => "token", gateway: () => new URL("https://gateway.test"), id: async () => "acct",
    session: () => { throw new Error("no session in this test") },
    deviceId: async () => deviceB,
    createThread: unused, askBases: unused, sendCheckpoint: unused, handOverMove: unused, refuseMove: unused, moveAnswer: unused,
    threadRecords: async (threadId) => ({ id: threadId, base: `https://gateway.test/v1/threads/${threadId}/records`, authorization: "Bearer token" }),
    deviceRecords: async (deviceId) => ({ id: deviceId, base: `https://gateway.test/v1/devices/${deviceId}/records`, authorization: "Bearer token" }),
    deviceOriginals: async (deviceId) => ({ id: deviceId, base: `https://gateway.test/v1/devices/${deviceId}/originals`, authorization: "Bearer token" }),
    readCheckpoint: async (_threadId, sha256, file) => copyFileSync(checkpoints.get(sha256) ?? "/missing", file),
    beginReturn: async (_threadId, move) => step(move, (record) => record ?? { phase: "returning", move, at: clock++ }),
    releaseReturn: async (_threadId, move, departure) => step(move, (record) => record?.phase === "returning" ? { phase: "released", move, at: clock++, departure } : "past"),
    cancelReturn: async (_threadId, move, reason) => step(move, (record) => record?.phase === "returning" ? { phase: "cancelled", move, at: clock++, reason } : "past"),
    giveBackReturn: async (_threadId, move, reason) => step(move, (record) => record?.phase === "released" ? { phase: "given-back", move, at: clock++, reason, departure: record.departure } : "past"),
    finishReturn: async (_threadId, move) => step(move, (record) => record?.phase === "released" ? { phase: "returned", move, at: clock++, departure: record.departure } : "past"),
    archiveReturn: unused,
    returnState: async (_threadId, move) => records.get(move),
    // A cloud from before the read answers nothing, and the list stands in.
    ...!options.oldCloud && { threadTaking: async () => taking },
    wake: () => undefined, stop: () => undefined,
  }

  // Device B: its own store, worktrees and checkouts; it never held this Thread.
  const b = new ThreadStore(join(folder, "b.sqlite"), { now: () => clock++, realPath: (path) => path })
  const worktrees = new ThreadWorktreeService({ git, root: join(folder, "b-home", "mako-worktrees"), threads: b })
  const clones: string[] = []
  const captured: Array<[string, string, string]> = []
  const refiled: Array<[string, string, string]> = []
  const histories: Array<{ history: ThreadFileHistory; map: PathMap | undefined }> = []
  const arrived: string[][] = []
  const steps: ThreadReturnStep[] = []
  let restored: ReceivedRecords["restored"] | undefined
  let receiving: (() => void) | undefined
  const fresh = () => new CloudReturns({
    folder: join(folder, "b-returns"),
    moves: join(folder, "b-moves"),
    git,
    account: () => account,
    threads: () => b,
    claim: (input) => b.claim(input),
    ready: () => Promise.reject(new Error("a take never readies a worktree of its own")),
    stageRecords: async () => [],
    receiveRecords: async (_link, sessions) => {
      receiving?.()
      return sessions.map((session) => ({ harness: session.harness, nativeId: session.nativeId, pulled: { versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 }, restored: restored ?? { kind: "restored", path: `/b/${session.harness}/${session.nativeId}.jsonl`, files: 1, rows: 0, ms: 1 } }))
    },
    cloud: { callThread, releaseThread: async () => [], threadConversations: () => [] },
    capture: async (conversationId, path, within) => void captured.push([conversationId, path, within]),
    refile: async (session, within) => {
      refiled.push([session.conversationId, session.path, within])
      return session.path
    },
    carryHistory: async (history, map) => (histories.push({ history, map }), true),
    step: (_conversationId, _move, next) => steps.push(next),
    worktrees: new CloudWorktrees(() => b.worktrees()),
    take: {
      cloudThreadOf: async (conversationId) => rows.find((each) => each.conversation === conversationId)?.runsOn.kind === "cloud" ? cloudThread : undefined,
      rows: (threadId) => rows.filter((each) => each.runsOn.kind === "cloud" && each.runsOn.threadId === threadId),
      checkout: async (url) => {
        assert.equal(url, REPOSITORY)
        const at = join(folder, "b-home", "code", "Hello-World")
        if (!existsSync(at)) {
          mkdirSync(join(folder, "b-home", "code"), { recursive: true })
          sh(root, "clone", "--quiet", remote, at)
          sh(at, "remote", "set-url", "origin", REPOSITORY)
          sh(at, "config", `url.${remote}.insteadOf`, REPOSITORY)
          if (options.collision) {
            sh(at, "checkout", "-qb", "mako/fix-greeting")
            sh(at, "commit", "--allow-empty", "-qm", "independent local commit")
            sh(at, "checkout", "-q", "main")
          }
          clones.push(at)
        }
        return { folder: at }
      },
      arrivalFolder: (repoRoot, name) => worktrees.arrivalFolder(repoRoot, name),
      attachWorktree: (input, members) => b.attachWorktree(input, members),
      arrived: async (ids) => void arrived.push([...ids]),
      // The whole project, cloned into one folder, each repository at its path inside.
      projectCheckout: async (projectName, members) => {
        const at = join(folder, "b-home", "code", projectName)
        for (const member of members) {
          if (existsSync(join(at, member.path))) continue
          mkdirSync(at, { recursive: true })
          const from = member.remote === WEB ? webRemote : remote
          sh(root, "clone", "--quiet", from, join(at, member.path))
          sh(join(at, member.path), "remote", "set-url", "origin", member.remote)
          sh(join(at, member.path), "config", `url.${from}.insteadOf`, member.remote)
          clones.push(join(at, member.path))
        }
        return { folder: at }
      },
    },
  })
  return { a, b, returns: fresh(), fresh, account, onReceive: (action: () => void) => { receiving = action }, row, rows, records, calls, captured, refiled, histories, arrived, steps, clones, conversation, placed, cloudThread, runtime, deviceA, deviceB, aFolder, handoff, setRestored: (next: ReceivedRecords["restored"]) => (restored = next) }
}

const move = (): MoveId => MoveIdSchema.parse(randomUUID())

try {
  // Device A's Thread in the cloud, taken by device B with A's host absent; A then lists it as B's.
  {
    const s = setup("taken", { history: true })
    const id = move()
    assert.equal(s.b.journalPlacement(s.conversation), undefined, "B never held it")
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.deepEqual(outcome, { kind: "back" })
    assert.deepEqual(s.steps.map((each) => each.kind), ["packing", "bringing", "back"])
    // The machine released it toward B, at the machine's own folder, with what it carries.
    const depart = s.calls.find((call) => call.channel === "mako:move-depart")
    assert.deepEqual(depart?.args, [{ move: id, folder: s.aFolder, conversations: [s.conversation], device: s.deviceB, carry: true }], "released toward B")
    assert.equal(s.records.get(id)?.phase, "returned", "the cloud ends the machine")
    // B claimed the Thread as A released it, one past every generation the cloud knew, under the same IDs.
    assert.deepEqual(s.b.journalPlacement(s.conversation), { thread: s.placed.thread, session: s.placed.session }, "the same Thread and Session")
    const here = s.b.execution(s.placed.session)
    assert.deepEqual([here?.state, here?.generation], ["here", s.row.generation + 2], "claimed past the cloud's generation")
    // Its worktree here: cloned, the machine's commit and the agent's file laid in it, kept as the Thread's own.
    assert.equal(s.clones.length, 1, "cloned once")
    const kept = s.b.worktrees().find((worktree) => worktree.thread === s.placed.thread)
    assert.ok(kept, "the worktree is the Thread's")
    assert.equal(readFileSync(join(kept.path, "a.txt"), "utf8"), "one, changed in the cloud\n")
    assert.equal(readFileSync(join(kept.path, "b.txt"), "utf8"), "left by the agent\n")
    assert.equal(kept.branch, "mako/fix-greeting", "on the machine's branch")
    assert.deepEqual(s.captured, [[s.conversation, `/b/codex/n-1.jsonl`, kept.path]], "its journal made here from its records, in B's folder")
    assert.deepEqual(s.refiled, s.captured, "and filed under it, for a harness that finds a session by its folder")
    assert.deepEqual(s.histories.map((each) => [each.history.choices[0]?.path, each.map]), [[join(s.aFolder, "a.txt"), [{ from: s.aFolder, to: kept.path }]]], "its file history names B's folder")
    assert.deepEqual(s.arrived, [[s.conversation]], "answered on B from now")
    assert.deepEqual(await s.returns.bringBack(s.conversation, id), { kind: "back" }, "asked again, the same")

    // A hears the account list it on B: recorded as B's, once, past what it knew; an older word changes nothing.
    const listed = s.b.execution(s.placed.session)!.generation
    const word = { from: { kind: "cloud" as const, runtime: s.runtime }, to: { kind: "device" as const, device: s.deviceB }, sessions: [{ id: s.placed.session, generation: listed }], actor: s.a.person() }
    assert.equal(s.a.movedOn(word), 1)
    const onB = s.a.execution(s.placed.session)
    assert.deepEqual(onB?.state === "elsewhere" && [onB.owner, onB.generation], [{ kind: "device", device: s.deviceB }, listed], "A follows it as B's")
    assert.equal(s.a.movedOn(word), 0, "heard again, nothing changes")
    assert.equal(s.a.movedOn({ ...word, from: { kind: "device", device: s.deviceA }, sessions: [{ id: s.placed.session, generation: listed + 3 }] }), 0, "only a Session still on the place it names")
  }

  // Taking fails after the release (records B can't take): given back to the cloud, B keeps nothing of it.
  {
    const s = setup("given-back")
    s.setRestored({ kind: "refused", reason: "the records were cut short" })
    const id = move()
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.equal(outcome.kind, "stayed")
    assert.equal(s.records.get(id)?.phase, "given-back")
    assert.ok(s.calls.some((call) => call.channel === "mako:move-stay"), "the machine takes it back")
    assert.equal(s.b.journalPlacement(s.conversation), undefined, "nothing claimed here")
    assert.equal(s.b.worktrees().length, 0)
    const made = join(root, "given-back", "b-home", "mako-worktrees")
    assert.ok(!existsSync(made) || execFileSync("find", [made, "-name", "a.txt"], { encoding: "utf8" }).trim() === "", "the worktree made for it is gone")
  }

  // A detached arrival must never repoint an unopened local branch, even if
  // taking the session records would subsequently have failed.
  {
    const s = setup("collision", { collision: true })
    const id = move()
    let received = false
    s.onReceive(() => { received = true })
    const outcome = await s.returns.bringBack(s.conversation, id)
    assert.match(outcome.kind === "stayed" ? outcome.reason : "", /branch already exists/)
    assert.equal(received, false)
    assert.equal(sh(s.clones[0]!, "log", "-1", "--format=%s", "mako/fix-greeting"), "independent local commit")
    assert.equal(s.records.get(id)?.phase, "given-back")
    assert.equal(s.b.worktrees().length, 0)
  }

  // Changes during record receipt, at isolation and after a lost answer
  // belong to the person even though the Thread itself goes back to the cloud.
  for (const change of ["new", "tracked", "ignored", "stage", "project", "late", "recreated", "restart"]) {
    const name = "keep-" + change
    const s = setup(name, { project: change === "project" })
    const id = move()
    const plan = () => JSON.parse(readFileSync(join(root, name, "b-returns", id + ".json"), "utf8"))
    let path = "", file = "", received = 0
    s.setRestored({ kind: "refused", reason: "the records were cut short" })
    s.onReceive(() => {
      received++
      const { take } = plan()
      path = change === "project" ? take.project.members[1].path : take.here
      file = join(path, change === "tracked" || change === "stage" ? "a.txt" : change === "ignored" ? "build/local.txt" : "new-local.txt")
      if (change === "ignored") mkdirSync(join(path, "build"))
      if (change === "late" || change === "recreated") {
        git.before = (args) => {
          if (!args.includes("worktree") || !args.includes(change === "late" ? "move" : "remove")) return
          git.before = undefined
          if (change === "recreated") mkdirSync(path)
          writeFileSync(file, "independent")
        }
      } else if (change !== "restart") {
        writeFileSync(file, "independent")
        if (change === "stage") {
          sh(path, "add", "a.txt")
          writeFileSync(file, "one, changed in the cloud\n")
        }
      }
    })
    if (change === "restart") {
      const giveBack = s.account.giveBackReturn
      s.account.giveBackReturn = async (...args) => {
        await giveBack(...args)
        throw new Error("lost answer")
      }
      assert.equal((await s.returns.bringBack(s.conversation, id)).kind, "unsettled")
      writeFileSync(file, "independent")
      await s.fresh().settle()
    } else {
      const result = await s.returns.bringBack(s.conversation, id)
      assert.equal(result.kind, "stayed")
      if (change !== "recreated") assert.ok(result.kind === "stayed" && result.reason.includes(path))
    }
    git.before = undefined
    assert.equal(received, 1, "never replay the checkout or receipt")
    assert.equal(s.records.get(id)?.phase, "given-back")
    assert.equal(s.b.worktrees().length, 0)
    if (change === "stage") assert.equal(sh(path, "show", ":a.txt"), "independent")
    else assert.equal(readFileSync(file, "utf8"), "independent", change)
    if (change !== "recreated") assert.equal(sh(path, "branch", "--show-current"), "mako/fix-greeting")
  }

  // Begun in the cloud, from a cloud before the taking read: the list alone names its repository and folder.
  {
    const s = setup("born-there", { bornThere: true, oldCloud: true })
    const id = move()
    assert.deepEqual(await s.returns.bringBack(s.conversation, id), { kind: "back" })
    assert.equal(s.b.execution(s.placed.session)?.state, "here")
    assert.ok(s.b.worktrees().some((worktree) => worktree.thread === s.placed.thread))
  }

  // Nothing tells which repository it works in: refused before the cloud is asked anything.
  {
    const s = setup("no-repository", { oldCloud: true })
    const outcome = await s.returns.bringBack(s.conversation, move())
    assert.equal(outcome.kind, "stayed")
    assert.match(outcome.kind === "stayed" ? outcome.reason : "", /which repository/)
    assert.equal(s.records.size, 0, "the cloud wasn't asked")
  }

  // A project of two repositories: the carry names the second, so B makes the project here, cloned whole, each
  // repository's worktree at its place in a folder mirroring the machine's, and keeps them as one.
  for (const nested of [false, true]) {
    const s = setup(nested ? "nested" : "project", { project: true, nested })
    assert.deepEqual(await s.returns.bringBack(s.conversation, move()), { kind: "back" })
    const members = s.b.worktrees().filter(worktree => worktree.thread === s.placed.thread)
    assert.equal(members.length, 2)
    const checkout = worktreeCheckout(members[0]!)
    const services = nested ? join(checkout, "services") : checkout
    assert.deepEqual(members.map(member => member.path), [join(services, "api"), join(services, "web")])
    assert.equal(readFileSync(join(services, "api", "a.txt"), "utf8"), "one, changed in the cloud\n")
    assert.equal(readFileSync(join(services, "api", "b.txt"), "utf8"), "left by the agent\n")
    assert.equal(readFileSync(join(services, "web", "index.html"), "utf8"), "<p>hi, from the cloud</p>\n", "the second repository came too")
    assert.deepEqual(s.captured.map(each => each[2]), [join(services, "api")], "its journal goes on in the first repository's worktree")
    const there = dirname(s.aFolder)
    assert.deepEqual(s.histories.map((each) => each.map), [[...nested ? [{ from: dirname(there), to: checkout }] : [], ...["api", "web"].map((name) => ({ from: join(there, name), to: join(services, name) }))]], "each repository's file history names its folder here")
    assert.equal(s.b.execution(s.placed.session)?.state, "here")
    assert.equal(s.clones.filter((path) => path.includes(join("code", "Hello-World"))).length, 1, "the one worktree planned before the carry was read goes")
    assert.equal(sh(s.clones[0]!, "worktree", "list").split("\n").length, 1, "and its worktree with it")
  }

  console.log("PASS: a cloud Thread is taken by a device that didn't move it there, its own device absent: cloned, released toward it, laid in a worktree of its own and claimed past the cloud's generation under the same IDs; the device it came from then follows it as that device's, once; a take that fails after the release gives it back and keeps local edits; one begun in the cloud comes from the list alone; one of a project of several repositories comes as one project folder; and one whose repository nothing names is refused before the cloud is asked")
} finally {
  await git.close()
  rmSync(root, { recursive: true, force: true })
}
