/**
 * Moves to the cloud and back as the core wires them (`openCloudMoves`), where the other suites give their own: a
 * Thread whose folder the cloud makes at another path moves only once the account says the image opens its harness from
 * there, said before it leaves the project folder; one that went before its folder could be named is asked for it as it
 * comes back or follows; one that was in the project folder has its worktree made and its conversation go on there; and a
 * Session that came back is filed by its own harness under the folder it goes on in here.
 *
 *   npx tsx scripts/test-core-cloud-moves.ts
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { MoveIdSchema } from "../packages/host/src/contracts/thread-execution.ts"
import { cloudRuntimeOf } from "../packages/host/src/conversations/cloud-moves.ts"
import { openCloudMoves } from "../packages/host/src/core-cloud-moves.ts"
import { ThreadStore } from "../packages/host/src/threads/store.ts"
import { captureMoveCheckpoint } from "../packages/host/src/workspaces/move-checkpoint.ts"
import type { CloudAccount } from "../packages/host/src/usage/index.ts"
import { partOf, partsOf } from "./lib/stand-in-parts.ts"

type Parts = Parameters<typeof openCloudMoves>[0]
type Live = Parts["live"]
type Driver = NonNullable<ReturnType<Parts["providerHost"]["liveDrivers"]["get"]>>

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-core-cloud-moves-")))
const git = new Git()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()
const REPOSITORY = "https://github.com/octocat/hello-world"
let clock = Date.parse("2026-12-01T09:00:00.000Z")

try {
  // A worktree in a folder no cloud machine makes at its own path, as a Windows one or one on another disk is.
  const project = join(root, "project")
  const checkout = join(root, "worktrees", "fix")
  mkdirSync(project)
  sh(project, "init", "--quiet")
  writeFileSync(join(project, "a.txt"), "one\n")
  sh(project, "add", ".")
  sh(project, "commit", "--quiet", "-m", "base")
  sh(project, "remote", "add", "origin", REPOSITORY)
  sh(project, "worktree", "add", "--quiet", "-b", "mako/fix", checkout)
  const store = new ThreadStore(join(root, "threads.sqlite"), { now: () => clock++, realPath: (path) => path })
  const conversation = randomUUID()
  const placed = store.registerJournal({ conversationId: conversation, createdAt: clock++, harness: "grok", bindings: [{ provider: "grok", nativeId: "g-1", path: "/grok/there/g-1" }] }, store.person())
  store.attachWorktree({ path: checkout, thread: placed.thread, repoRoot: project, project, branch: "mako/fix", base: sh(project, "rev-parse", "HEAD") })

  /** What the account says the cloud's image opens from a folder of another path. */
  let foreignFolder: string[] | undefined
  const finished: string[] = []
  const account = (): CloudAccount => partOf<CloudAccount>({
    id: async () => "account",
    // Whether the repository can be cloned is another suite's, and would ask GitHub.
    githubAccess: undefined,
    cloudHarnesses: async () => ({ revision: "1".repeat(40), image: "image", harnesses: {}, ...foreignFolder && { foreignFolder } }),
    deviceId: async () => randomUUID(),
    finishReturn: async (_thread, move) => {
      finished.push(move)
      return { move, phase: "returning", at: clock++ }
    },
  })
  const late = partOf<Parts["late"]>({ cloud: account(), conversations: undefined, sessions: undefined, movers: undefined, attribution: undefined, readiness: undefined, cloudFollow: undefined })
  const refiled: unknown[] = []
  const driver = partOf<Driver>({
    provider: "grok",
    resume: partOf<Driver["resume"]>({ kind: "native", refile: async (session) => {
      refiled.push(session)
      return join("/grok/here", session.nativeId)
    } }),
  })
  /** Whether the Thread works in the project folder still, with no worktree and none that can be named. */
  let inMain = true
  const dataRoot = join(root, "data")
  const session = { id: conversation, harness: "grok", nativeId: "g-1", nativePath: "/grok/there/g-1", currentMode: "access:auto", settings: undefined, title: undefined, cwd: checkout }
  const { cloudMoves, cloudReturns } = openCloudMoves(partsOf<Parts>({
    late,
    git,
    config: partOf<Parts["config"]>({ machineAgentFd: undefined }),
    fixtureDesk: false,
    checkpointsFile: join(dataRoot, "checkpoints.json"),
    environment: partOf<Parts["environment"]>({ dataRoot }),
    threads: partOf<Parts["threads"]>({ store, memory: undefined }),
    providerHost: partOf<Parts["providerHost"]>({ liveDrivers: partOf<Parts["providerHost"]["liveDrivers"]>({ get: (harness) => harness === "grok" ? driver : undefined }) }),
    workspaces: partOf<Parts["workspaces"]>({ worktrees: partOf<NonNullable<Parts["workspaces"]["worktrees"]>>({ root: join(root, "worktrees"), threadCheckout: () => inMain ? undefined : ({ project, branch: "mako/fix", path: checkout, worktrees: store.worktrees() }) }) }),
    live: partOf<Live>({
      session: () => partOf<NonNullable<ReturnType<Live["session"]>>>(session),
      snapshot: () => null,
      relocation: () => ({ kind: "now" }),
      relocate: async (id, to) => {
        assert.deepEqual([id, store.execution(placed.session)?.state], [conversation, "elsewhere"], "before anything of it can run here")
        const from = session.cwd
        session.cwd = to
        return from
      },
      moves: partOf<Live["moves"]>({ settledBlockers: async () => [], claim: (input) => store.claim(input) }),
      pinnedAccount: () => undefined,
    }),
  }))
  assert.ok(cloudMoves && cloudReturns)

  // In the project folder, with its worktree's name not known yet: where worktrees go here says the cloud makes it elsewhere.
  await assert.rejects(cloudMoves.readyPlan(conversation), /can’t open .* from this Thread’s folder yet/)
  inMain = false
  // The image is asked of the account: naming other harnesses, or none, it keeps the Thread here.
  await assert.rejects(cloudMoves.readyPlan(conversation), /can’t open .* from this Thread’s folder yet/)
  foreignFolder = ["codex"]
  late.cloud = account()
  await assert.rejects(cloudMoves.readyPlan(conversation), /can’t open .* from this Thread’s folder yet/)
  foreignFolder = ["codex", "grok"]
  late.cloud = account()
  assert.equal((await cloudMoves.readyPlan(conversation)).cloudRoot, "/home/mako/repos/octocat/hello-world", "it moves once the account says the cloud opens it")

  // It went, and its records are back here, filed under the machine's folder: the host that finishes the return has its
  // own harness file them under this one before the Thread runs here again.
  const cloudThread = "t-0123456789abcdef"
  const there = MoveIdSchema.parse(randomUUID())
  const runtime = { kind: "cloud", runtime: cloudRuntimeOf(cloudThread) } as const
  store.beginMove({ move: there, thread: placed.thread, target: runtime, actor: store.person() })
  const forward = store.release({ operationId: randomUUID(), move: there, actor: store.person() })
  store.confirm({ operationId: randomUUID(), receipt: { move: there, owner: runtime, sessions: forward.sessions.map(({ id, generation }) => ({ id, generation: generation + 1 })) }, actor: store.person() })
  // A continue took it while its folder here couldn't be named: the way back and the follow both ask the move for it.
  const moved = join(dataRoot, "cloud", "moves", `${there}.json`)
  const machine = "/home/mako/repos/octocat/hello-world"
  mkdirSync(join(moved, ".."), { recursive: true })
  writeFileSync(moved, JSON.stringify({
    move: there, thread: placed.thread, asked: conversation, cloudThread, folder: machine, unplaced: true, repository: { url: REPOSITORY }, phase: "started", handoff: forward, began: 1,
    sessions: [{ session: placed.session, conversationId: conversation, harness: "grok", nativeId: "g-1", path: "/grok/there/g-1" }],
  }))
  inMain = true
  const back = await cloudReturns.bringBack(conversation, randomUUID())
  assert.ok(back.kind === "stayed", JSON.stringify(back))
  assert.match(back.reason, /can't find the Thread's project folder/)
  await assert.rejects(async () => late.cloudFollow!.follow(cloudThread), /can't find the Thread's project folder/)
  inMain = false
  const named = await cloudMoves.placed(there)
  assert.deepEqual([named.folder, named.cloudRoot, named.unplaced], [checkout, machine, undefined])
  // The project's folder, when the person says it moved, and the worktree of one that was in the main checkout, are asked
  // of the move too, before the cloud is asked for the Thread.
  const { placed: place, home } = cloudMoves
  const asks: unknown[] = []
  cloudMoves.placed = async (...given) => (asks.push(given), { ...named, continued: { by: "phone", at: "now", behind: false, waiting: [], sent: [], whole: true, home: { branch: "mako/fix", from: project } } })
  cloudMoves.home = async (...given) => (asks.push(given), Promise.reject(new Error("no room for its worktree")))
  writeFileSync(moved, JSON.stringify({ ...named, unplaced: true }))
  assert.deepEqual(await cloudReturns.bringBack(conversation, randomUUID(), { project: "/moved" }), { kind: "stayed", reason: "no room for its worktree" })
  assert.deepEqual(asks, [[there, "/moved"], [there, "/moved"]])
  Object.assign(cloudMoves, { placed: place, home })
  writeFileSync(moved, JSON.stringify(named))

  const move = MoveIdSchema.parse(randomUUID())
  const { file, checkpoint } = await captureMoveCheckpoint(git, checkout, root)
  const plan = join(dataRoot, "cloud", "returns", `${move}.json`)
  mkdirSync(join(plan, ".."), { recursive: true })
  writeFileSync(plan, JSON.stringify({
    move, thread: placed.thread, asked: conversation, cloudThread, folder: checkout, forward, phase: "applied", device: randomUUID(), began: 1,
    sessions: [{ session: placed.session, conversationId: conversation, harness: "grok", nativeId: "g-1", generation: forward.sessions[0]!.generation, path: "/grok/there/g-1" }],
    continued: { apart: [], home: { from: project, to: checkout } },
    kept: { checkpoint, file, repoRoot: project, origin: REPOSITORY },
  }))
  mkdirSync(join(checkout, "src"))
  session.cwd = join(project, "src")
  await cloudReturns.settle()
  assert.equal(session.cwd, join(checkout, "src"), "its conversation goes on in the worktree, where it was in the project folder")
  assert.deepEqual(refiled, [{ nativeId: "g-1", path: "/grok/there/g-1", cwd: checkout }], "its own harness files it, once, under this folder")
  const kept = JSON.parse(readFileSync(plan, "utf8"))
  assert.deepEqual([kept.phase, kept.sessions[0].path], ["done", "/grok/here/g-1"], "and it goes on from where that put it")
  assert.equal(store.execution(placed.session)?.state, "here")
  assert.deepEqual(finished, [move])

  // Its project is the home folder, say, so Mako's worktrees are inside it too: a conversation in its worktree already
  // stays where it is, and one elsewhere in the project goes to its folder in the worktree, or the worktree itself.
  for (const [at, goesOnIn] of [[checkout, checkout], [join(checkout, "src"), join(checkout, "src")], [join(root, "src"), join(checkout, "src")], [join(root, "ignored"), checkout]] as const) {
    const again = MoveIdSchema.parse(randomUUID())
    store.beginMove({ move: again, thread: placed.thread, target: runtime, actor: store.person() })
    const left = store.release({ operationId: randomUUID(), move: again, actor: store.person() })
    store.confirm({ operationId: randomUUID(), receipt: { move: again, owner: runtime, sessions: left.sessions.map(({ id, generation }) => ({ id, generation: generation + 1 })) }, actor: store.person() })
    writeFileSync(moved, JSON.stringify({ ...named, move: again, handoff: left }))
    const comesBack = MoveIdSchema.parse(randomUUID())
    const returning = join(dataRoot, "cloud", "returns", `${comesBack}.json`)
    writeFileSync(returning, JSON.stringify({ ...kept, move: comesBack, phase: "applied", forward: left, continued: { apart: [], home: { from: root, to: checkout } }, sessions: [{ ...kept.sessions[0], generation: left.sessions[0]!.generation }] }))
    session.cwd = at
    await cloudReturns.settle()
    assert.deepEqual([JSON.parse(readFileSync(returning, "utf8")).phase, session.cwd], ["done", goesOnIn], at)
  }
  store.close()
  console.log("PASS: as the core wires them, a Thread in a folder the cloud makes elsewhere moves only once the account's image opens its harness from there, and a returned session is filed by its own harness under its folder here before it runs")
} finally {
  await git.close()
  rmSync(root, { recursive: true, force: true })
}
