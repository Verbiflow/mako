import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { Git } from "@mako/git"
import type { ContinueState } from "@mako/protocol/continues"
import type { MoveCheckpoint, ReturnState } from "@mako/protocol/moves"
import { MoveIdSchema } from "@mako/host/contracts/thread-execution"
import type { ThreadReturnOptions } from "@mako/host/contracts/cloud-threads"
import type { ContinuedGave } from "@mako/host/conversations/continued-checkout"
import { encodeRuntimeValue, type EncodedValue } from "@mako/host/contracts/runtime-value"
import { CloudFollow } from "@mako/host/conversations/cloud-follow"
import { CloudMoves, MovePlanSchema, type CloudMovesOptions } from "@mako/host/conversations/cloud-moves"
import { CloudReturns, type CloudReturnsOptions } from "@mako/host/conversations/cloud-returns"
import { CloudWorktrees } from "@mako/host/conversations/cloud-worktrees"
import { ThreadStore } from "@mako/host/threads/store"
import { applyMoveCheckpoint, captureMoveCheckpoint } from "@mako/host/workspaces/index"
import { captureCarry } from "@mako/host/workspaces/move-carry"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { z } from "zod"

/**
 * A Thread the account continued in the cloud while this Mac was off, followed and brought back with every repository it
 * works in: real checkouts, the real Thread store and worktrees, and the real join, follow and way back, with the
 * account and the machine as stand-ins. A project of several repositories in the Thread's own worktrees, and one, or a
 * lone repository, the Thread worked on in the main checkout, whose worktrees are made as it comes back: each gets the
 * cloud's commits and uncommitted work, merged with what the person changed here since, and nothing the cloud never had
 * is touched. What fails leaves the Thread in the cloud with everything here as it was, and goes the next time.
 *
 *   npx tsx scripts/test-continued-projects.ts [words in a case's name] [0/3, 1/3, … for a share of them, run side by side]
 */
// Every remote here is a folder: nothing it does may ask for the addresses they're known by.
process.env.GIT_ALLOW_PROTOCOL = "file"
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-continued-projects-")))
const git = new Git()
/** What a case does as Git is about to run: write a file at that moment, fail, or stop this host there. */
let asGitRuns: ((args: readonly string[], cwd: string) => void) | undefined
const output = git.output.bind(git)
git.output = async (cwd: string, args: string[], ...rest) => {
  asGitRuns?.(args, cwd)
  return output(cwd, args, ...rest)
}
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const text = (...path: string[]) => readFileSync(join(...path), "utf8")
const unasked = () => Promise.reject(new Error("not in this test"))
let clock = Date.parse("2026-12-01T09:00:00.000Z")
const url = (place: string) => `https://github.com/octocat/${basename(place)}`

const DepartSchema = z.object({ carry: z.boolean().optional() })

type Layout = {
  /** The project's repositories, each at its place in the project folder; one alone is the project itself. */
  repositories: string[]
  /** Whether the Thread has its own worktrees, rather than working in the main checkout. */
  own: boolean
  /** What the cloud began from: this Mac's checkpoints, or a clone of what was pushed. */
  began: "checkpoints" | "clone"
  /** The account never says which, and this Mac recorded none of it. */
  unsaid?: true
  /** The account lost its machine's answer, so only this Mac's own record of the note says which. */
  lost?: true
  /** This Mac recorded nothing of its note, so only the account says which. */
  unrecorded?: true
  /** Where the cloud's machine holds the project, when it can't be at this Mac's path. */
  there?: string
  /** A file was staged as it left. */
  staged?: true
}

/** What the account and the machine answer, which a case may change. */
type Said = { down: boolean; unread: Set<string>; working: boolean; arriving: boolean; names: string[] | undefined; goesOn: () => boolean }

async function world(name: string, { repositories, own, began, unsaid, lost, unrecorded, there, staged }: Layout) {
  const folder = join(root, name)
  const project = join(folder, "Users", "ada", "shop")
  const several = repositories.length > 1
  const inside = (base: string, repository: string) => several || repository.startsWith("..") ? join(base, repository) : base
  const cloned = (repository: string) => {
    const remote = join(folder, `${repository.replace("/", "-")}.git`)
    sh(root, "init", "--bare", "--quiet", remote)
    const main = inside(project, repository)
    sh(root, "clone", "--quiet", remote, main)
    writeFileSync(join(main, "a.txt"), "one\ntwo\nthree\nfour\nfive\n")
    writeFileSync(join(main, "name.txt"), `${repository}\n`)
    sh(main, "add", ".")
    sh(main, "commit", "--quiet", "-m", "base")
    sh(main, "push", "--quiet", "origin", "main")
    sh(main, "remote", "set-url", "origin", url(repository))
  }
  repositories.forEach(cloned)
  const threads = new ThreadStore(join(folder, "threads.sqlite"), { now: () => clock++, realPath: (path) => path })
  const conversation = randomUUID()
  const placed = threads.registerJournal({ conversationId: conversation, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }] }, threads.person())
  const worktrees = new ThreadWorktreeService({ git, root: join(folder, "Users", "ada", "worktrees"), threads })
  const fix = join(folder, "Users", "ada", "worktrees", "shop", "fix")
  if (own) {
    const members = repositories.map((repository) => ({ path: inside(fix, repository), repoRoot: inside(project, repository), base: sh(inside(project, repository), "rev-parse", "HEAD") }))
    for (const { path, repoRoot } of members) {
      mkdirSync(dirname(path), { recursive: true })
      sh(repoRoot, "worktree", "add", "--quiet", "-b", "mako/fix", path)
    }
    threads.attachWorktree({ path: fix, thread: placed.thread, repoRoot: project, project, branch: "mako/fix", base: members[0]!.base }, several ? members : [])
  }
  let cwd = own ? fix : project
  const planned = (_conversation?: string, moved?: string) => worktrees.plannedCheckout(conversation, moved ?? cwd, "Fix the shop")
  const goesTo = own ? undefined : await planned()
  const here = own ? fix : goesTo?.project ?? goesTo!.folder
  const branch = own ? "mako/fix" : goesTo!.branch
  /** The repositories by folder, as this Mac's note names them: the first is the one the machine is made for. */
  const ordered = [...repositories].sort((left, right) => inside(here, left).localeCompare(inside(here, right)))
  /** What this Mac recorded of its note as it went (`CloudReadiness.gave`): a Thread in worktrees of its own of several repositories sends none. */
  const gave = async (): Promise<ContinuedGave | undefined> => unsaid || unrecorded || began === "clone" || own && several ? undefined : {
    ...several && { project: here }, from: own ? here : project, branch,
    repositories: applied.map(({ checkpoint }, at) => ({ sha256: checkpoint.sha256, path: inside(here, ordered[at]!), root: inside(project, ordered[at]!), url: url(ordered[at]!) })),
  }

  // The Thread's work as it was when this Mac went off: a commit nothing pushed, and a file in no commit.
  const bundles = new Map<string, string>()
  const applied: Array<{ checkpoint: MoveCheckpoint; file: string }> = []
  const machine = join(folder, "machine")
  for (const repository of ordered) {
    const at = inside(own ? fix : project, repository)
    const clone = inside(machine, repository)
    mkdirSync(dirname(clone), { recursive: true })
    sh(root, "clone", "--quiet", join(folder, `${repository.replace("/", "-")}.git`), clone)
    if (began === "clone") continue
    writeFileSync(join(at, "mine.txt"), "committed here\n")
    sh(at, "add", ".")
    sh(at, "commit", "--quiet", "-m", "unpushed")
    writeFileSync(join(at, "draft.txt"), "a draft\n")
    if (staged) {
      writeFileSync(join(at, "staged.txt"), "staged\n")
      sh(at, "add", "staged.txt")
    }
    const { checkpoint, file } = await captureMoveCheckpoint(git, at, mkdtempSync(join(folder, "sent-")))
    applied.push({ checkpoint: { ...checkpoint, branch }, file })
    bundles.set(checkpoint.sha256, file)
    await applyMoveCheckpoint(git, clone, file, { ...checkpoint, branch })
  }
  const capture = async (repository: string) => {
    const { checkpoint, file } = await captureMoveCheckpoint(git, inside(machine, repository), mkdtempSync(join(folder, "there-")))
    bundles.set(checkpoint.sha256, file)
    return checkpoint
  }
  // On a clone, the machine has the one repository it was made for.
  const taken = began === "clone" ? ordered.slice(0, 1) : ordered
  const start = began === "clone" ? await capture(ordered[0]!) : undefined
  const thereRoot = there ?? here
  /** What the agent did there: a commit and an edit left in no commit, in each repository the machine has. */
  const works = (say: string) => {
    for (const repository of taken) {
      const clone = inside(machine, repository)
      writeFileSync(join(clone, "a.txt"), `one\ntwo\nthree\nfour\nfive, ${say}\n`)
      sh(clone, "commit", "--quiet", "-am", say)
      writeFileSync(join(clone, "cloud.txt"), `${say}\n`)
    }
  }
  works("in the cloud")

  const op = MoveIdSchema.parse(randomUUID())
  const cloudThread = "t-0123456789abcdef"
  const generation = threads.execution(placed.session)!.generation
  const mac = randomUUID()
  const first = inside(thereRoot, ordered[0]!)
  /** What the account and the machine answer once it's joined, which a case may change; `goesOn`, whether its conversation moves. */
  const said: Said = { down: false, unread: new Set(), working: false, arriving: false, names: undefined, goesOn: () => true }
  const state = (): ContinueState => ({
    op, thread: placed.thread, from: mac, by: randomUUID(), cloudThread, folder: first, repository: { url: url(ordered[0]!), ...began === "clone" && { branch: "main" } },
    sessions: [{ session: placed.session, conversation, harness: "codex", nativeId: "n-1", generation, folder: thereRoot }],
    phase: "continued", waiting: [], at: new Date(clock).toISOString(), changedAt: new Date(clock).toISOString(),
    ...!unsaid && start && { start }, ...!unsaid && !lost && began === "checkpoints" && { applied: applied.map(({ checkpoint }) => checkpoint.sha256) },
  })
  const records = new Map<string, ReturnState>()
  const step = (move: string, next: (was: ReturnState | undefined) => ReturnState) => {
    const now = next(records.get(move))
    records.set(move, now)
    return now
  }
  const account: ReturnType<CloudMovesOptions["account"]> & ReturnType<CloudReturnsOptions["account"]> = {
    token: async () => "made-up", gateway: () => new URL("https://gateway.test"), id: async () => "account", session: () => { throw new Error("no session in this test") }, deviceId: async () => mac,
    createThread: unasked, askBases: unasked, sendCheckpoint: unasked, handOverMove: unasked, refuseMove: unasked,
    moveAnswer: async () => ({ kind: "claimed", move: op, at: clock, sessions: [{ id: placed.session, generation: generation + 2 }] }),
    continueState: async (_session, _op, how) => {
      if (said.down && !how?.carryOn) throw new Error("the account is out of reach")
      return said.arriving ? { ...state(), applied: undefined, start: undefined, phase: "arriving" } : state()
    },
    threadRecords: async (id) => ({ id, base: "https://gateway.test", authorization: "Bearer made-up" }), deviceRecords: unasked, deviceOriginals: unasked,
    readCheckpoint: async (_thread, sha256, file) => {
      if (said.unread.has(sha256)) throw new Error("the checkpoint can't be read now")
      copyFileSync(bundles.get(sha256) ?? "/missing", file)
    },
    beginReturn: async (_thread, move) => step(move, (was) => was ?? { phase: "returning", move, at: clock++ }),
    releaseReturn: async (_thread, move, departure) => step(move, () => ({ phase: "released", move, at: clock++, departure })),
    cancelReturn: async (_thread, move, reason) => step(move, () => ({ phase: "cancelled", move, at: clock++, reason })),
    giveBackReturn: async (_thread, move, reason) => step(move, (was) => was?.phase === "released" ? { phase: "given-back", move, at: clock++, reason, departure: was.departure } : assert.fail("only a released return is given back")),
    finishReturn: async (_thread, move) => step(move, (was) => was?.phase === "released" ? { phase: "returned", move, at: clock++, departure: was.departure } : assert.fail("only a released return is finished")),
    archiveReturn: unasked, returnState: async (_thread, move) => records.get(move), wake: () => undefined, stop: () => undefined,
  }
  const ask = async (_thread: string, channel: string, args: readonly unknown[]): Promise<EncodedValue> => {
    const each = await Promise.all((said.names ?? taken).map(async (repository) => ({ path: inside(thereRoot, repository), url: url(repository), checkpoint: await capture(repository) })))
    if (channel === "mako:move-follow") return encodeRuntimeValue({ repositories: each.map(({ path, checkpoint }) => ({ path, checkpoint })), ...!said.names && { all: true } })
    if (channel === "mako:move-stay") return encodeRuntimeValue({ stayed: true })
    if (said.working) throw new Error("a turn runs there")
    assert.equal(channel, "mako:move-depart")
    const asked = DepartSchema.parse(args[0])
    assert.ok(asked.carry, "a machine names its repositories only to a device that asks for a carry")
    const carry = await captureCarry(git, { folder: thereRoot, repositories: each, outside: [], left: [], gone: [] }, mkdtempSync(join(folder, "carry-")))
    bundles.set(carry.ref.sha256, carry.file)
    return encodeRuntimeValue({ checkpoint: each[0]!.checkpoint, carry: carry.ref, sessions: [{ harness: "codex", nativeId: "n-1", holdings: { "codex:n-1": 1 } }] })
  }
  let ended = false
  const opened = () => new CloudMoves({
    folder: join(folder, "moves"), git, account: () => account, threads: () => threads, ...!there && { cloudRoot: ({ folder: at, project: around }) => around ?? at },
    moves: {
      settledBlockers: async () => [], begin: (input) => threads.beginMove(input), cancel: (input) => threads.cancelMove(input), release: async (input) => threads.release(input),
      confirm: (input) => threads.confirm(input), reclaim: (input) => threads.reclaim(input),
    },
    session: () => ({ harness: "codex", nativeId: "n-1", nativePath: "/codex/n-1.jsonl", cwd, currentMode: null }),
    checkout: (id) => worktrees.threadCheckout(id), planned, gave,
    repositoryOf: async (at) => ({ url: sh(at, "config", "--get", "remote.origin.url") }),
    sendRecords: unasked, cloud: { adopt: async () => undefined, callThread: ask },
    live: { handOff: async () => undefined, continueTurn: () => undefined, waitingPrompts: () => [], carried: () => undefined },
    remembered: () => null, step: () => undefined, ended: () => { ended = true }, newCloudThread: () => "t-unused",
  })
  let moves = opened()
  const owner = new CloudWorktrees(() => threads.worktrees())
  const parts = { folder: join(folder, "follow"), moves: join(folder, "moves"), git, worktrees: owner, placed: (move: string, moved?: string) => moves.placed(move, moved), ...!there && { cloudRoot: ({ folder: at, project: around }: { folder: string; project?: string }) => around ?? at } }
  const stopped: string[][] = []
  const follow = new CloudFollow({ ...parts, readCheckpoint: account.readCheckpoint, callThread: ask, returning: () => false, stopped: (_thread, now) => void stopped.push(now.edited?.folders ?? []) })
  const wentOn: string[] = []
  const returns = new CloudReturns({
    ...parts, folder: join(folder, "returns"), account: () => account, threads: () => threads, home: (move, moved) => moves.home(move, moved),
    goOn: async (_conversation, from, to) => {
      assert.equal(threads.execution(placed.session)?.state, "elsewhere", "before anything can run here")
      if (cwd !== from && !cwd.startsWith(`${from}/`)) return true
      if (!said.goesOn()) return false
      wentOn.push(from, to)
      cwd = to
      return true
    },
    claim: (input) => threads.claim(input), ready: (input) => worktrees.readyForReturn(input), stageRecords: async () => [],
    receiveRecords: async (_link, sessions) => sessions.map((session) => ({ harness: session.harness, nativeId: session.nativeId, pulled: { versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 }, restored: { kind: "present", path: "/codex/n-1.jsonl" } })),
    cloud: { callThread: ask, releaseThread: async () => [conversation], threadConversations: () => [{ conversationId: conversation, harness: "codex", nativeId: "n-1" }] },
    capture: async () => undefined, step: () => undefined,
    followed: { laid: (thread, path) => follow.laid(thread, path), relaid: (thread, path, now) => follow.relaid(thread, path, now), forget: (thread) => follow.forget(thread) },
  })
  const plan = () => MovePlanSchema.parse(JSON.parse(text(folder, "moves", `${op}.json`)))
  /** Where its worktrees are now: one made as it comes back is named after the project's folder as it is then. */
  const landed = () => !own && threads.worktrees().some((row) => row.thread === placed.thread) ? plan().project ?? plan().folder : here
  return {
    folder, project, here, fix, branch, ordered, machine, said, works, plan, follow, returns, cloned, moves: () => moves, stopped, wentOn, threads, applied, start, cloudThread,
    conversation,
    /** Runs `during` while Mako's folder of worktrees is a link to a disk that isn't connected. */
    unplugged: async (during: () => Promise<void>) => {
      const kept = join(folder, "Users", "ada", "worktrees")
      const disk = join(folder, "disk")
      renameSync(kept, `${kept}-away`)
      symlinkSync(disk, kept)
      await during()
      assert.ok(!existsSync(disk), "nothing is made where it was")
      rmSync(kept)
      renameSync(`${kept}-away`, kept)
    },
    /** The words its agent is told as it's back (`ReturnPlan.note`). */
    told: () => readdirSync(join(folder, "returns")).filter((name) => name.endsWith(".json")).map((name) => text(folder, "returns", name)).join("\n"),
    /** This host stops, whatever it was at, and starts again: it settles what it left. */
    restart: async () => {
      moves = opened()
      await moves.settle()
    },
    home: landed,
    at: (repository: string) => inside(landed(), repository), main: (repository: string) => inside(project, repository), there: (repository: string) => inside(machine, repository),
    /** This Mac is back: it hears the continue and joins it, as the account's list says. */
    join: async (settled = true) => {
      moves.joinContinue(placed.session, { op, phase: "continued", from: mac, by: mac, cloudThread, at: new Date(clock).toISOString() })
      while (!ended) await new Promise((resolve) => setTimeout(resolve, 5))
      assert.equal(threads.execution(placed.session)?.state, "elsewhere", "given up here")
      // What the join asks once it's over settles before a case changes what the account says.
      if (settled) await moves.placed(op).catch(() => undefined)
    },
    back: (options?: ThreadReturnOptions) => returns.bringBack(conversation, MoveIdSchema.parse(randomUUID()), options),
    follows: () => follow.follow(cloudThread),
    isHere: () => threads.execution(placed.session)?.state === "here",
    /** How many returns the cloud was asked to begin. */
    asked: () => records.size,
    rows: () => threads.worktrees().filter((row) => row.thread === placed.thread).map(({ path, repoRoot, branch }) => ({ path, repoRoot, branch })),
    /** A repository of the Thread's here: its last commit's words, its branch, what's in no commit, and its two files. */
    reads: (repository: string) => {
      const at = inside(landed(), repository)
      return [sh(at, "log", "-1", "--format=%s"), sh(at, "branch", "--show-current"), sh(at, "status", "--short"), text(at, "a.txt").trimEnd().split("\n").at(-1)]
    },
  }
}

const drafts = "?? cloud.txt\n?? draft.txt"
const cases: Array<[string, () => Promise<void>]> = []
const check = (name: string, run: () => Promise<void>) => void cases.push([name, run])

// The Thread's own worktrees, one a repository: what the cloud began each from is known as it's joined, so each follows
// it at its turns' ends, and comes back with the last of its work.
for (const there of [undefined, "/home/mako/projects/octocat/api"]) check(`a project's own worktrees${there ? " the cloud holds elsewhere" : ""}`, async () => {
  const w = await world(`own-${there ? "elsewhere" : "same"}`, { repositories: ["web", "api"], own: true, began: "checkpoints", ...there && { there } })
  await w.join(false)
  // The join itself asks what the cloud began from, while the account surely has it.
  for (let tries = 0; !w.plan().continued?.whole; tries += 1) {
    assert.ok(tries < 1_000, "asked once the cloud has the Thread")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const plan = w.plan()
  assert.deepEqual([plan.folder, plan.project, plan.others.map(({ path, url: of, checkpoint }) => [path, of, checkpoint?.sha256])], [w.at("api"), w.fix, [[w.at("web"), url("web"), w.applied[1]!.checkpoint.sha256]]])
  assert.deepEqual([plan.checkpoint?.sha256, plan.continued?.apart, plan.continued?.whole], [w.applied[0]!.checkpoint.sha256, [], true])
  assert.equal(await w.follows(), "followed")
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", "mako/fix", drafts, "five, in the cloud"], `${repository} follows`)
  w.works("the last turn")
  assert.deepEqual(await w.back(), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["the last turn", "mako/fix", drafts, "five, the last turn"], `${repository} came back`)
  assert.ok(w.isHere())
})

// What the person changed here while the Thread was away, in either repository, is merged with the cloud's.
check("the person's changes in each repository", async () => {
  const w = await world("edited", { repositories: ["web", "api"], own: true, began: "checkpoints" })
  await w.join()
  for (const repository of w.ordered) writeFileSync(join(w.at(repository), "a.txt"), "one, the person's\ntwo\nthree\nfour\nfive\n")
  assert.equal(await w.follows(), "stopped")
  const outcome = await w.back()
  assert.deepEqual(outcome.kind === "back" && [outcome.landed?.merged, outcome.landed?.conflicts], [["a.txt", `${w.at("web")}: a.txt`], []])
  for (const repository of w.ordered) assert.equal(text(w.at(repository), "a.txt"), "one, the person's\ntwo\nthree\nfour\nfive, in the cloud\n")
})

// The main checkout: nothing follows there, and what's in it stays. As the Thread comes back its worktrees are made, on
// its own branch, with the cloud's work in each, and its conversation goes on in them.
for (const repositories of [["shop"], ["web", "packages/api"]]) for (const there of [undefined, `/home/mako/${repositories.length > 1 ? "projects" : "repos"}/octocat/shop`])
  check(`the main checkout of ${repositories.length > 1 ? "a project" : "one repository"}${there ? " the cloud holds elsewhere" : ""}`, async () => {
    const w = await world(`main-${repositories.length}-${there ? "elsewhere" : "same"}`, { repositories, own: false, began: "checkpoints", ...there && { there } })
    await w.join()
    const before = w.ordered.map((repository) => [sh(w.main(repository), "rev-parse", "HEAD"), sh(w.main(repository), "status", "--short"), sh(w.main(repository), "branch", "--show-current")])
    assert.equal(await w.follows(), "not-followed")
    assert.ok(!existsSync(w.here), "nothing is made before it comes back")
    assert.deepEqual(await w.back(), { kind: "back" })
    for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"], `${repository} came back`)
    assert.deepEqual(w.ordered.map((repository) => [sh(w.main(repository), "rev-parse", "HEAD"), sh(w.main(repository), "status", "--short"), sh(w.main(repository), "branch", "--show-current")]), before, "the main checkout is as it was")
    assert.deepEqual(w.wentOn, [w.project, w.here])
    assert.deepEqual(w.rows().map(({ path, repoRoot, branch }) => [path, repoRoot, branch]).sort(), w.ordered.map((repository) => [w.at(repository), w.main(repository), w.branch]).sort(), "kept as its own")
    assert.ok(w.isHere())
  })

// The name its worktree would have was taken while it was away: it comes back beside, on a branch of its own.
for (const unsaid of [undefined, true] as const) check(`its folder and branch taken meanwhile${unsaid ? ", nothing said of its beginning" : ""}`, async () => {
  const w = await world(`taken-${!!unsaid}`, { repositories: ["web", "api"], own: false, began: "checkpoints", ...unsaid && { unsaid } })
  await w.join()
  mkdirSync(w.here, { recursive: true })
  writeFileSync(join(w.here, "theirs.txt"), "another's\n")
  sh(w.main("web"), "branch", w.branch)
  const others = sh(w.main("web"), "rev-parse", w.branch)
  w.said.working = true
  assert.deepEqual(await w.back(), { kind: "stayed", reason: "a turn runs there" })
  const { project, branch } = w.plan()
  assert.ok(project && project !== w.here && branch && branch !== w.branch)
  assert.equal(await w.follows(), "followed")
  assert.equal(sh(join(project, "web"), "branch", "--show-current"), branch, "followed on its own branch")
  w.said.working = false
  w.works("the last turn")
  assert.deepEqual(await w.back(), { kind: "back" })
  for (const repository of w.ordered) {
    const at = join(project, repository)
    assert.deepEqual([sh(at, "branch", "--show-current"), text(at, "a.txt").trimEnd().split("\n").at(-1), text(at, "draft.txt")], [branch, "five, the last turn", "a draft\n"])
  }
  assert.deepEqual([text(w.here, "theirs.txt"), sh(w.main("web"), "rev-parse", w.branch)], ["another's\n", others], "what took the name is as it was")
})

// On a clone of what was pushed, the machine has the first repository alone: the others stay as they are here.
for (const own of [true, false]) check(`a clone, ${own ? "its own worktrees" : "the main checkout"}`, async () => {
  const w = await world(`clone-${own}`, { repositories: ["web", "api"], own, began: "clone" })
  if (own) writeFileSync(join(w.at("web"), "draft.txt"), "only here\n")
  await w.join()
  assert.deepEqual([w.plan().others, w.plan().continued?.apart, w.plan().checkpoint], [[], [w.at("web")], w.start])
  assert.equal(await w.follows(), own ? "followed" : "not-followed")
  assert.deepEqual(await w.back(), { kind: "back" })
  assert.deepEqual(w.reads("api"), ["in the cloud", w.branch, "?? cloud.txt", "five, in the cloud"])
  assert.deepEqual(w.reads("web"), ["base", w.branch, own ? "?? draft.txt" : "", "five"], "never the cloud's")
})

// The account never said what the cloud began from: its machine's own word says what it has, and the person's changes
// here are weighed from the last commit both have.
for (const own of [true, false]) check(`nothing said of its beginning, ${own ? "its own worktrees" : "the main checkout"}`, async () => {
  const w = await world(`unsaid-${own}`, { repositories: ["web", "api"], own, began: "checkpoints", unsaid: true })
  await w.join()
  if (own) writeFileSync(join(w.at("web"), "a.txt"), "one, the person's\ntwo\nthree\nfour\nfive\n")
  assert.equal(await w.follows(), "not-followed")
  const outcome = await w.back()
  assert.equal(outcome.kind, "back", JSON.stringify(outcome))
  assert.deepEqual(w.reads("api"), ["in the cloud", w.branch, drafts, "five, in the cloud"])
  assert.equal(text(w.at("web"), "a.txt"), `${own ? "one, the person's" : "one"}\ntwo\nthree\nfour\nfive, in the cloud\n`)
})

for (const own of [true, false]) check(`nothing said of a clone, ${own ? "its own worktrees" : "the main checkout"}`, async () => {
  const w = await world(`unsaid-clone-${own}`, { repositories: ["web", "api"], own, began: "clone", unsaid: true })
  await w.join()
  const outcome = await w.back()
  assert.deepEqual([outcome.kind, outcome.kind === "back" && outcome.landed?.guessed], ["back", own || undefined], "a worktree made for it holds nothing of the person's to weigh")
  assert.deepEqual([w.reads("api").at(-1), w.reads("web")], ["five, in the cloud", ["base", w.branch, "", "five"]], "the machine never had the other")
})

// Its machine couldn't pack it: the worktrees made for it stay, follow it from then, and take it the next time, with
// what the person changed in them meanwhile.
check("made, then not brought back", async () => {
  const w = await world("busy", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  w.said.working = true
  assert.deepEqual(await w.back(), { kind: "stayed", reason: "a turn runs there" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["unpushed", w.branch, "?? draft.txt", "five"], "as the cloud began it")
  assert.deepEqual(w.wentOn, [], "its conversation is where it was")
  assert.equal(await w.follows(), "followed")
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
  writeFileSync(join(w.at("web"), "draft.txt"), "the person's draft\n")
  w.said.working = false
  w.works("the last turn")
  assert.equal((await w.back()).kind, "back")
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["the last turn", w.branch, drafts, "five, the last turn"])
  assert.deepEqual([text(w.at("web"), "draft.txt"), w.wentOn], ["the person's draft\n", [w.project, w.here]])
})

check("nothing said of its beginning, changed here before it came back", async () => {
  const w = await world("unsaid-edited", { repositories: ["web", "api"], own: false, began: "checkpoints", unsaid: true })
  await w.join()
  w.said.working = true
  assert.equal((await w.back()).kind, "stayed")
  writeFileSync(join(w.at("web"), "a.txt"), "one, the person's\ntwo\nthree\nfour\nfive\n")
  w.said.working = false
  assert.equal((await w.back()).kind, "back")
  assert.equal(text(w.at("web"), "a.txt"), "one, the person's\ntwo\nthree\nfour\nfive, in the cloud\n")
})

// Joined while its machine still arrives, the account can't say yet: it's asked again, never taken as not knowing.
check("asked before its machine arrived", async () => {
  const w = await world("arriving", { repositories: ["web", "api"], own: true, began: "checkpoints" })
  w.said.arriving = true
  await w.join()
  assert.equal(await w.follows(), "not-followed")
  w.said.arriving = false
  assert.equal(await w.follows(), "followed")
})

// Its second worktree can't be made: the first goes again, with its branch, and the Thread stays with why.
check("a worktree that can't be made", async () => {
  const w = await world("unmade", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  sh(w.main("web"), "branch", `${w.branch}/in-the-way`)
  assert.equal((await w.back()).kind, "stayed")
  assert.deepEqual([w.rows(), existsSync(w.here)], [[], false])
  for (const repository of w.ordered) assert.deepEqual([sh(w.main(repository), "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, sh(w.main(repository), "branch", "--list", w.branch)], [1, ""], `${repository} has nothing left over`)
  sh(w.main("web"), "branch", "-D", `${w.branch}/in-the-way`)
  assert.deepEqual(await w.back(), { kind: "back" })
})

// Neither the account nor a checkpoint can be read: the Thread stays with why, nothing here is changed or left behind,
// and once they can it comes. A plan a Mako from before this wrote says less, and is asked the same way.
check("what it began from out of reach, then not", async () => {
  const w = await world("unread", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  w.said.down = true
  await w.join()
  const file = join(w.folder, "moves", `${w.plan().move}.json`)
  writeFileSync(file, JSON.stringify({ ...w.plan(), project: undefined, continued: { ...w.plan().continued, members: undefined, home: undefined } }))
  const reason = async () => { const outcome = await w.back(); return outcome.kind === "stayed" ? outcome.reason : outcome.kind }
  assert.match(await reason(), /out of reach/)
  w.said.down = false
  w.said.unread.add(w.applied[1]!.checkpoint.sha256)
  assert.match(await reason(), /can't be read now/)
  // Known by now, and unread again as its worktrees would be made: none is.
  w.said.unread.clear()
  await w.moves().placed(w.plan().move)
  w.said.unread.add(w.applied[1]!.checkpoint.sha256)
  assert.match(await reason(), /can't be read now/)
  assert.deepEqual([w.rows(), existsSync(w.here)], [[], false])
  w.said.unread.clear()
  assert.deepEqual(await w.back(), { kind: "back" })
  const { project = "" } = w.plan()
  for (const repository of w.ordered) assert.equal(text(project, repository, "a.txt").trimEnd().split("\n").at(-1), "five, in the cloud")
})

// Its project moved on this Mac while the Thread was away: asked for the folder, it comes back to a worktree of that one.
// Known or not by then what the cloud began from, and with this Mac's own record of it or without.
for (const repositories of [["shop"], ["web", "api"]]) for (const when of ["before anything is known of it", "once it's all known"]) check(`${repositories.length > 1 ? "a project" : "a repository"} moved meanwhile, ${when}`, async () => {
  const w = await world(`moved-${repositories.length}-${when.length}`, { repositories, own: false, began: "checkpoints" })
  w.said.down = when.startsWith("before")
  await w.join()
  assert.equal(w.plan().continued?.whole, w.said.down ? undefined : true)
  w.said.down = false
  const now = join(w.folder, "Users", "ada", "renamed")
  renameSync(w.project, now)
  const outcome = await w.back()
  assert.deepEqual(outcome.kind === "stayed" && outcome.missing?.project, w.project, "the folder it asks for is the project's")
  assert.ok(!existsSync(dirname(w.here)), "nothing is left of the try")
  w.cloned("../elsewhere")
  const wrong = await w.back({ project: join(dirname(w.project), "elsewhere") })
  assert.ok(wrong.kind === "stayed" && wrong.missing && /isn't the project of/.test(wrong.reason), JSON.stringify(wrong))
  assert.deepEqual(await w.back({ project: now }), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
  assert.deepEqual(w.wentOn, [w.project, w.home()], "from the folder its conversation knew")
  assert.deepEqual(w.threads.worktrees().map(({ project }) => project), w.ordered.map(() => now))
})

// Its worktrees are here already, its own or made by a try that didn't bring it back, as the project is renamed. Whichever
// folder of it the person chooses, the project's or one repository's, every one of its worktrees goes with it.
for (const repositories of [["shop"], ["web", "api"]]) for (const own of [true, false]) for (const choice of repositories.length > 1 ? ["", "web", "api"] : [""])
  check(`${own ? "its own worktrees" : "worktrees made for it"} of ${repositories.join(" and ")}, then the project renamed, ${choice || "its folder"} chosen`, async () => {
    const w = await world(`renamed-${repositories.length}-${own}-${choice}`, { repositories, own, began: "checkpoints" })
    await w.join()
    if (!own) {
      w.said.working = true
      assert.equal((await w.back()).kind, "stayed")
      w.said.working = false
    }
    const before = w.threads.worktrees()
    const now = join(dirname(w.project), "renamed")
    renameSync(w.project, now)
    const asked = await w.back()
    assert.deepEqual(asked.kind === "stayed" && asked.missing?.project, w.project, "it asks where the project is")
    w.cloned("../elsewhere")
    const wrong = await w.back({ project: join(dirname(w.project), "elsewhere") })
    assert.ok(wrong.kind === "stayed" && wrong.missing && /isn't a clone of/.test(wrong.reason), JSON.stringify(wrong))
    assert.deepEqual(w.threads.worktrees(), before, "a wrong choice changes nothing")
    const outcome = await w.back({ project: join(now, choice) })
    assert.deepEqual(outcome, { kind: "back" })
    for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
    assert.deepEqual(w.threads.worktrees().map(({ project, repoRoot }) => [project, repoRoot]), w.ordered.map((repository) => [now, repositories.length > 1 ? join(now, repository) : now]), "each is its repository's there")
  })

// The rename undone, before the person chose anything or after its worktrees followed it.
for (const repositories of [["shop"], ["web", "api"]]) for (const own of [true, false]) for (const chosen of [false, true]) check(`${own ? "its own worktrees" : "worktrees made for it"} of ${repositories.join(" and ")}, the project renamed and back${chosen ? ", its worktrees moved with it" : ""}`, async () => {
  const w = await world(`undone-${repositories.length}-${own}-${chosen}`, { repositories, own, began: "checkpoints" })
  await w.join()
  w.said.working = true
  assert.equal((await w.back()).kind, "stayed")
  const now = join(dirname(w.project), "renamed")
  renameSync(w.project, now)
  assert.equal((await w.back(chosen ? { project: now } : undefined)).kind, "stayed")
  if (chosen) assert.ok(w.threads.worktrees().every(({ project }) => project === now))
  renameSync(now, w.project)
  w.said.working = false
  assert.deepEqual(await w.back(), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
  assert.ok(w.threads.worktrees().every(({ project }) => project === w.project))
})

// Its worktrees are whole and not yet recorded as its own as this host stops, then their folder goes: deleted, it comes
// back whole all the same; on a disk that's away, nothing is made in its place.
for (const what of ["deleted", "away"]) for (const restarts of [true, false]) check(`stopped with its worktrees whole, then ${what}${restarts ? "" : ", asked again without a restart"}`, async () => {
  const w = await world(`whole-${what}-${restarts}`, { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  const attach = w.threads.attachWorktree.bind(w.threads)
  w.threads.attachWorktree = () => { throw new Error("this host stopped") }
  assert.equal((await w.back()).kind, "stayed")
  w.threads.attachWorktree = attach
  if (what === "deleted") rmSync(w.here, { recursive: true })
  else await w.unplugged(async () => {
    if (restarts) await w.restart()
    assert.equal((await w.back()).kind, "stayed")
  })
  if (restarts) await w.restart()
  assert.deepEqual(await w.back(), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
})

// A choice an earlier Mako made half of: Git's link of one worktree goes to the renamed project, the record doesn't.
for (const undone of [true, false]) check(`half moved by an earlier Mako, the rename ${undone ? "undone" : "kept"}`, async () => {
  const w = await world(`half-${undone}`, { repositories: ["web", "api"], own: true, began: "checkpoints" })
  await w.join()
  const now = join(dirname(w.project), "renamed")
  renameSync(w.project, now)
  sh(join(now, "api"), "worktree", "repair", w.at("api"))
  if (undone) renameSync(now, w.project)
  assert.deepEqual(await w.back(undone ? undefined : { project: now }), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
})

// One of its repositories isn't in the folder chosen: nothing moves, and it says which.
check("a project renamed without one of its repositories", async () => {
  const w = await world("partly", { repositories: ["web", "api"], own: true, began: "checkpoints" })
  await w.join()
  const now = join(dirname(w.project), "renamed")
  renameSync(w.project, now)
  renameSync(join(now, "web"), join(w.folder, "web"))
  const before = w.threads.worktrees()
  for (const project of [now, join(now, "api")]) {
    const outcome = await w.back({ project })
    assert.ok(outcome.kind === "stayed" && outcome.missing && /github\.com\/octocat\/web isn't there/.test(outcome.reason), JSON.stringify(outcome))
  }
  assert.deepEqual(w.threads.worktrees(), before)
  renameSync(join(w.folder, "web"), join(now, "web"))
  assert.deepEqual(await w.back({ project: now }), { kind: "back" })
})

// A worktree's folder deleted while the Thread was away: what it had in no commit went with the folder, and that's never
// read as the person deleting each of those files there. The cloud's work comes back whole, whether or not it was
// followed here before, or a first try stopped after making it.
for (const repositories of [["shop"], ["web", "api"]]) for (const own of [true, false]) for (const follows of [true, false]) check(`${own ? "its own" : "a made"} worktree of ${repositories.join(" and ")} deleted${follows ? " once it had followed" : ""}`, async () => {
  const w = await world(`deleted-${repositories.length}-${own}-${follows}`, { repositories, own, began: "checkpoints" })
  await w.join()
  if (!own) {
    w.said.working = true
    assert.equal((await w.back()).kind, "stayed")
    w.said.working = false
  }
  if (follows) assert.equal(await w.follows(), "followed")
  rmSync(w.at(w.ordered[0]!), { recursive: true })
  // Made again by a try that doesn't bring it back, it's still not the person's doing.
  w.said.working = true
  assert.equal((await w.back()).kind, "stayed")
  w.said.working = false
  assert.deepEqual(await w.back(), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"], `${repository} is whole`)
})

check("a deleted worktree follows again once a try made it", async () => {
  const w = await world("deleted-follows", { repositories: ["web", "api"], own: true, began: "checkpoints" })
  await w.join()
  assert.equal(await w.follows(), "followed")
  writeFileSync(join(w.at("api"), "draft.txt"), "the person's\n")
  assert.equal(await w.follows(), "stopped")
  rmSync(w.at("api"), { recursive: true })
  w.said.working = true
  assert.equal((await w.back()).kind, "stayed")
  assert.equal(await w.follows(), "followed", "the edit that stopped it went with the folder")
  assert.deepEqual(w.reads("api"), ["in the cloud", w.branch, drafts, "five, in the cloud"])
})

// The index a deleted worktree left has what was staged as the cloud began: the cloud's later version of it is laid. What
// the person staged since is still theirs.
for (const since of ["", "another staged", "unstaged"]) check(`a deleted worktree with a file staged as it left${since && `, ${since} since`}`, async () => {
  const w = await world(`deleted-staged-${since.length}`, { repositories: ["shop"], own: true, began: "checkpoints", staged: true })
  await w.join()
  writeFileSync(join(w.there("shop"), "staged.txt"), "staged, then changed in the cloud\n")
  if (since === "another staged") {
    writeFileSync(join(w.at("shop"), "theirs.txt"), "the person's\n")
    sh(w.at("shop"), "add", "theirs.txt")
  }
  if (since === "unstaged") sh(w.at("shop"), "reset", "--quiet", "staged.txt")
  rmSync(w.at("shop"), { recursive: true })
  const outcome = await w.back()
  assert.equal(outcome.kind, "back")
  assert.equal(text(w.at("shop"), "draft.txt"), "a draft\n")
  if (since === "another staged") assert.equal(text(w.at("shop"), "theirs.txt"), "the person's\n")
  else {
    assert.deepEqual(outcome, { kind: "back" })
    assert.equal(text(w.at("shop"), "staged.txt"), "staged, then changed in the cloud\n")
  }
})

// The folder Mako keeps worktrees in is on a disk that's away: nothing is made in its place, and it comes back once it's
// connected, with what's in it.
for (const own of [true, false]) check(`its ${own ? "own " : "made "}worktrees on a disk that's away`, async () => {
  const w = await world(`worktrees-away-${own}`, { repositories: ["web", "api"], own, began: "checkpoints" })
  await w.join()
  if (!own) {
    w.said.working = true
    assert.equal((await w.back()).kind, "stayed")
    w.said.working = false
  }
  await w.unplugged(async () => {
    const outcome = await w.back()
    assert.ok(outcome.kind === "stayed" && /isn't on this Mac now\. Connect the disk it's on, then bring the Thread back again\./.test(outcome.reason), JSON.stringify(outcome))
  })
  assert.deepEqual(await w.back(), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
})

// That folder itself was deleted, and no disk is away: it's made again, as Mako makes it for any other work.
for (const repositories of [["shop"], ["web", "api"]]) for (const own of [true, false]) check(`${own ? "its own" : "a made"} worktree of ${repositories.join(" and ")}, Mako's folder of worktrees deleted whole`, async () => {
  const w = await world(`worktrees-deleted-${repositories.length}-${own}`, { repositories, own, began: "checkpoints" })
  await w.join()
  if (!own) {
    w.said.working = true
    assert.equal((await w.back()).kind, "stayed")
    w.said.working = false
  }
  rmSync(join(w.folder, "Users", "ada", "worktrees"), { recursive: true })
  assert.deepEqual(await w.back(), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
})

// Its disk was away as the Thread was given up here, and as it was first asked back; connected again, it comes.
for (const repositories of [["shop"], ["web", "api"]]) for (const lost of [undefined, true] as const) check(`${repositories.length > 1 ? "a project" : "a repository"} on a disk that was away${lost ? ", known by this Mac's record" : ""}`, async () => {
  const w = await world(`disk-${repositories.length}-${!!lost}`, { repositories, own: false, began: "checkpoints", ...lost && { lost } })
  const away = join(w.folder, "away")
  renameSync(w.project, away)
  await w.join()
  assert.equal(w.plan().continued?.whole, undefined)
  const outcome = await w.back()
  assert.ok(outcome.kind === "stayed" && outcome.missing?.project === w.project, JSON.stringify(outcome))
  renameSync(away, w.project)
  assert.deepEqual(await w.back(), { kind: "back" })
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
  assert.deepEqual([w.at(w.ordered[0]!), w.wentOn[0]], [repositories.length > 1 ? join(w.here, "api") : w.here, w.project])
})

// The project's repositories changed since this Mac left: what the cloud has is matched to each by what it is, whether
// by this Mac's record of what it gave, by what a checkpoint builds on, or by the machine's own word.
for (const known of ["said", "unrecorded", "lost", "unsaid"] as const) {
  const changed = (name: string, repositories: string[]) => world(`${name}-${known}`, { repositories, own: false, began: "checkpoints", ...known === "said" ? undefined : { [known]: true } })
  for (const [where, added] of [["first", "aaa"], ["in the middle", "docs"], ["last", "zeta"]] as const) check(`a repository added ${where}, ${known}`, async () => {
    const w = await changed(`added-${added}`, ["web", "api"])
    w.cloned(added)
    await w.join()
    const outcome = await w.back()
    assert.equal(outcome.kind, "back", JSON.stringify(outcome))
    for (const repository of w.ordered) assert.deepEqual([w.reads(repository), text(w.at(repository), "name.txt")], [["in the cloud", w.branch, drafts, "five, in the cloud"], `${repository}\n`])
    assert.deepEqual([w.reads(added), text(w.at(added), "name.txt")], [["base", w.branch, "", "five"], `${added}\n`], "never the cloud's")
  })
  for (const instead of known === "said" || known === "unrecorded" ? [undefined, "docs"] : [undefined]) for (const gone of ["api", "lib", "web"]) check(`${gone} taken away${instead ? ` and ${instead} added` : ""}, then put back, ${known}`, async () => {
    const w = await changed(`gone-${gone}-${instead ?? "none"}`, ["web", "api", "lib"])
    const aside = join(w.folder, "aside")
    renameSync(w.main(gone), aside)
    if (instead) w.cloned(instead)
    await w.join()
    const outcome = await w.back()
    assert.ok(outcome.kind === "stayed" && /Put it back there, then bring the Thread back again|isn't on this Mac now|wasn't given/.test(outcome.reason), JSON.stringify(outcome))
    assert.deepEqual([w.rows(), w.isHere()], [[], false])
    renameSync(aside, w.main(gone))
    if (instead) rmSync(w.main(instead), { recursive: true })
    assert.equal((await w.back()).kind, "back")
    for (const repository of w.ordered) assert.deepEqual([w.reads(repository), text(w.at(repository), "name.txt")], [["in the cloud", w.branch, drafts, "five, in the cloud"], `${repository}\n`])
  })
}

/** The worktrees of `repository`'s main checkout besides itself, and the branches of the Thread's name there. */
const leftIn = (w: Awaited<ReturnType<typeof world>>, repository: string) =>
  [sh(w.main(repository), "worktree", "list", "--porcelain").match(/^worktree .*/gm)!.length - 1, sh(w.main(repository), "branch", "--list", `${w.branch}*`)]

// Something writes in a worktree as it's being taken away again, after Mako checked it: it's kept, never deleted.
for (const repositories of [["shop"], ["web", "api"]]) for (const by of ["this host", "the next"]) check(`a file written as ${by} takes an unfinished worktree away, ${repositories.length}`, async () => {
  const w = await world(`written-${repositories.length}-${by.length}`, { repositories, own: false, began: "checkpoints" })
  await w.join()
  const [first] = w.ordered
  const at = w.at(first!)
  const last = w.at(w.ordered.at(-1)!)
  let stopped = false
  let wrote = false
  asGitRuns = (args, cwd) => {
    if (args[0] === "checkout" && cwd === last && !wrote || stopped) {
      stopped = by === "the next"
      throw new Error("no room left")
    }
    if (args[0] !== "worktree" || !["move", "remove"].includes(args[1]!) || !args.includes(at) || wrote) return
    wrote = true
    writeFileSync(join(at, "typed.txt"), "the person's\n")
  }
  const outcome = await w.back()
  assert.equal(outcome.kind, "stayed")
  if (stopped) {
    stopped = false
    await w.restart()
  } else assert.ok(outcome.kind === "stayed" && outcome.reason.includes(`kept in ${at}`), `it's said where: ${JSON.stringify(outcome)}`)
  asGitRuns = undefined
  assert.deepEqual([wrote, text(at, "typed.txt")], [true, "the person's\n"])
  assert.equal((await w.back()).kind, "back")
  assert.equal(text(at, "typed.txt"), "the person's\n", "still there")
  for (const repository of w.ordered) assert.deepEqual([w.reads(repository)[0], w.reads(repository)[3]], ["in the cloud", "five, in the cloud"])
})

// One written in before that is never moved, even for a moment.
check("a file already in an unfinished worktree", async () => {
  const w = await world("already", { repositories: ["shop"], own: false, began: "checkpoints" })
  await w.join()
  let moved = false
  asGitRuns = (args, cwd) => {
    moved ||= args[0] === "worktree" && args[1] === "move"
    if (args[0] !== "checkout" || cwd !== w.here) return
    writeFileSync(join(w.here, "typed.txt"), "the person's\n")
    throw new Error("no room left")
  }
  assert.equal((await w.back()).kind, "stayed")
  assert.deepEqual([moved, text(w.here, "typed.txt")], [false, "the person's\n"])
})

// The account lost its machine's answer: this Mac's record of what it gave is what the cloud began from, never a guess,
// so a file deleted here since stays deleted.
check("known by this Mac's record alone, its own worktree", async () => {
  const w = await world("recorded", { repositories: ["shop"], own: true, began: "checkpoints", lost: true })
  await w.join()
  assert.equal(await w.follows(), "followed")
  rmSync(join(w.here, "draft.txt"))
  const outcome = await w.back()
  assert.ok(outcome.kind === "back" && !outcome.landed?.guessed, JSON.stringify(outcome))
  assert.deepEqual(w.reads("shop"), ["in the cloud", w.branch, "?? cloud.txt", "five, in the cloud"])
})

// This host stops while it makes the worktrees, at any step: started again it takes away what isn't whole and keeps what
// is, so one worktree of each repository is there once it's back, and nothing stray.
for (const [step, whole] of [["add", false], ["add-done", false], ["checkout", false], ["attach", true], ["unlock", true]] as const) for (const restarts of [true, false]) check(`stopped at ${step} while its worktrees are made${restarts ? "" : ", asked again without a restart"}`, async () => {
  const w = await world(`stopped-${step}-${restarts}`, { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  let stopped = false
  const attach = w.threads.attachWorktree.bind(w.threads)
  asGitRuns = (args, cwd) => {
    const second = args.includes(w.at("web")) || cwd === w.at("web")
    if (step === "add" && args[0] === "worktree" && args[1] === "add" && second) stopped = true
    if (step === "add-done" && args[0] === "rev-parse" && args[1] === "--absolute-git-dir" && second) stopped = true
    if (step === "checkout" && args[0] === "checkout" && second) stopped = true
    if (step === "unlock" && args[1] === "unlock") stopped = true
    if (stopped) throw new Error("this host stopped")
  }
  if (step === "attach") w.threads.attachWorktree = () => { stopped = true; throw new Error("this host stopped") }
  assert.equal((await w.back()).kind, "stayed")
  assert.ok(stopped)
  asGitRuns = undefined
  w.threads.attachWorktree = attach
  if (restarts) {
    await w.restart()
    assert.deepEqual(w.ordered.map((repository) => Number(leftIn(w, repository)[0])), whole ? [1, 1] : [0, 0], "settled as it starts")
    assert.deepEqual([w.rows().length, existsSync(w.here)], whole ? [2, true] : [0, false])
    assert.equal(w.plan().continued?.home?.making, undefined)
  }
  assert.deepEqual(await w.back(), { kind: "back" })
  assert.equal(w.home(), w.here, "at the name it was to have")
  for (const repository of w.ordered) assert.deepEqual([w.reads(repository), leftIn(w, repository)], [["in the cloud", w.branch, drafts, "five, in the cloud"], [1, `+ ${w.branch}`]])
  assert.ok(!sh(w.main("web"), "worktree", "list", "--porcelain").includes("locked"))
})

for (const all of [false, true]) check(`stopped while its worktrees are made, then ${all ? "Mako's folder of worktrees" : "their folder"} deleted`, async () => {
  const w = await world(`stopped-deleted-${all}`, { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  let stopped = false
  asGitRuns = (args, cwd) => {
    stopped ||= args[0] === "checkout" && cwd === w.at("web")
    if (stopped) throw new Error("this host stopped")
  }
  assert.equal((await w.back()).kind, "stayed")
  asGitRuns = undefined
  rmSync(all ? dirname(dirname(w.here)) : w.here, { recursive: true })
  await w.restart()
  assert.deepEqual(w.ordered.map((repository) => leftIn(w, repository)), [[0, ""], [0, ""]])
  assert.deepEqual(await w.back(), { kind: "back" })
  assert.equal(w.home(), w.here)
})

// A folder that can't be found because its disk is away may hold the person's files: it's asked about again later.
check("stopped while its worktrees are made, then their disk away", async () => {
  const w = await world("stopped-away", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  let stopped = false
  asGitRuns = (args, cwd) => {
    stopped ||= args[0] === "checkout" && cwd === w.at("web")
    if (stopped) throw new Error("this host stopped")
  }
  assert.equal((await w.back()).kind, "stayed")
  asGitRuns = undefined
  const marks = () => w.ordered.map((repository) => Number(leftIn(w, repository)[0]))
  const before = marks()
  assert.ok(before.some((each) => each > 0), "something was left")
  await w.unplugged(async () => {
    await w.restart()
    assert.deepEqual(marks(), before)
  })
  await w.restart()
  assert.deepEqual(w.ordered.map((repository) => leftIn(w, repository)), [[0, ""], [0, ""]])
  assert.deepEqual(await w.back(), { kind: "back" })
})

/**
 * A host that finishes what a stopped one left of `plan` and is killed as Git is about to run `step` of taking its first
 * worktree away, or once it has: a process of its own, so its locks are a dead one's. What it wrote down of it by then
 * is in `file`.
 */
function killedFinishing(file: string, step: "move" | "remove", when: "before" | "after"): void {
  const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync, writeFileSync } from "node:fs"
    import { Git } from "@mako/git"
    import { finishHome } from "@mako/host/conversations/continued-checkout"
    const git = new Git()
    const output = git.output.bind(git)
    git.output = async (cwd, args, ...rest) => {
      const now = args[0] === "worktree" && args[1] === ${JSON.stringify(step)}
      if (now && ${when === "before"}) process.kill(process.pid, "SIGKILL")
      const answer = await output(cwd, args, ...rest)
      if (now) process.kill(process.pid, "SIGKILL")
      return answer
    }
    const file = ${JSON.stringify(file)}
    await finishHome(JSON.parse(readFileSync(file, "utf8")), { git, threads: { worktrees: () => [] }, write: async (plan) => writeFileSync(file, JSON.stringify(plan)) })
  `], { cwd: process.cwd(), encoding: "utf8" })
  assert.equal(run.signal, "SIGKILL", run.stderr)
}

// The host is killed as it takes away what it couldn't finish, holding the worktree's index: the lock is a dead host's, so
// the next one takes it and nothing of the try is left.
for (const [step, when] of [["move", "before"], ["move", "after"], ["remove", "before"]] as const) check(`killed ${when} the ${step} as its unfinished worktrees are taken away`, async () => {
  const w = await world(`killed-${step}-${when}`, { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  let stopped = false
  asGitRuns = (args, cwd) => {
    stopped ||= args[0] === "checkout" && cwd === w.at("web")
    if (stopped) throw new Error("this host stopped")
  }
  assert.equal((await w.back()).kind, "stayed")
  asGitRuns = undefined
  killedFinishing(join(w.folder, "moves", `${w.plan().move}.json`), step, when)
  assert.ok(existsSync(join(w.main("api"), ".git", "worktrees", "api", "index.lock")), "it was holding the index")
  await w.restart()
  assert.deepEqual(readdirSync(dirname(w.here)), [], "nothing of it is left")
  for (const repository of w.ordered) assert.deepEqual([sh(w.main(repository), "branch", "--list", "mako/*"), sh(w.main(repository), "worktree", "list", "--porcelain").match(/^worktree /gm)?.length], ["", 1], repository)
  assert.equal(w.plan().continued?.home?.making, undefined)
  assert.deepEqual(await w.back(), { kind: "back" })
  assert.deepEqual([w.home(), w.reads("api")], [w.here, ["in the cloud", w.branch, drafts, "five, in the cloud"]], "under its own name")
})

// Something else holds a worktree's index as it's taken away, and nothing can say it's dead: the lock is left alone, the
// Thread comes back under another name, and the next host that finds it free takes it away.
check("an unfinished worktree something else holds", async () => {
  const w = await world("held", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  const lock = join(w.main("api"), ".git", "worktrees", "api", "index.lock")
  let stopped = false
  asGitRuns = (args, cwd) => {
    stopped ||= args[0] === "checkout" && cwd === w.at("web")
    if (stopped) throw new Error("this host stopped")
  }
  assert.equal((await w.back()).kind, "stayed")
  asGitRuns = undefined
  const project = w.plan().project!
  writeFileSync(lock, "")
  await w.restart()
  assert.equal(text(lock), "", "the lock is left alone")
  assert.ok(existsSync(join(project, "api", "draft.txt")))
  assert.deepEqual(await w.back(), { kind: "back" })
  assert.deepEqual(w.reads("api"), ["in the cloud", w.plan().branch, drafts, "five, in the cloud"])
  assert.notEqual(w.home(), project, "beside it")
  rmSync(lock)
  await w.restart()
  assert.deepEqual(readdirSync(dirname(project)), [basename(w.home())], "what was held is gone, and what came back stays")
  assert.deepEqual([sh(w.main("api"), "branch", "--list", "mako/*", "--format=%(refname:short)"), w.plan().continued?.home?.busy], [w.plan().branch, undefined])
})

/** A Thread whose return came back beside an unfinished worktree of it, whose index something held until a second try, if there is one, failed. Answers that worktree's folder, the lock, and why each of the `tries` before stayed. */
async function besideHeld(w: Awaited<ReturnType<typeof world>>, tries = 1): Promise<{ held: string; lock: string; why: string[] }> {
  await w.join()
  const lock = join(w.main("api"), ".git", "worktrees", "api", "index.lock")
  const held = join(w.here, "api")
  const why: string[] = []
  asGitRuns = (args, cwd) => {
    if (args[0] !== "checkout" || basename(cwd) !== "web") return
    if (why.length) rmSync(lock)
    else writeFileSync(lock, "")
    throw new Error("no room left")
  }
  for (let at = 0; at < tries; at += 1) {
    const outcome = await w.back()
    assert.equal(outcome.kind, "stayed")
    if (outcome.kind === "stayed") why.push(outcome.reason)
  }
  asGitRuns = undefined
  assert.deepEqual(await w.back(), { kind: "back" })
  if (tries === 1) assert.ok(existsSync(held) && w.at("api") !== held)
  return { held, lock, why }
}

check("an unfinished worktree something held while another try failed", async () => {
  const w = await world("held-twice", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  const { why } = await besideHeld(w, 2)
  assert.deepEqual(why, ["no room left", "no room left"], "nothing changed in it, and Mako takes it away")
  assert.deepEqual([readdirSync(dirname(w.home())), sh(w.main("api"), "branch", "--list", "mako/*", "--format=%(refname:short)")], [[basename(w.home())], w.plan().branch], "one is left, the Thread's")
})

// The person made it their own before it could be taken away: another branch in it is never Mako's to delete.
check("an unfinished worktree something held, then put on the person's branch", async () => {
  const w = await world("held-theirs", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  const { held, lock } = await besideHeld(w)
  rmSync(lock)
  sh(held, "checkout", "--quiet", "-b", "theirs")
  await w.restart()
  assert.deepEqual([existsSync(join(held, "draft.txt")), sh(w.main("api"), "branch", "--list", "theirs", "--format=%(refname:short)"), sh(held, "branch", "--show-current")], [true, "theirs", "theirs"])
  assert.ok(!sh(w.main("api"), "worktree", "list", "--porcelain").includes("locked"), "it's theirs now, without Mako's mark")
  assert.equal(w.plan().continued?.home?.busy, undefined)
})

// It's remembered while it can't be found, its disk or its project's away: once it's back, it goes.
for (const away of ["its disk", "its project"]) check(`an unfinished worktree something held, ${away} away as a host starts`, async () => {
  const w = await world(`held-away-${away.length}`, { repositories: ["web", "api"], own: false, began: "checkpoints" })
  const { held, lock } = await besideHeld(w)
  rmSync(lock)
  if (away === "its disk") await w.unplugged(w.restart)
  else {
    renameSync(w.project, `${w.project}-away`)
    await w.restart()
    renameSync(`${w.project}-away`, w.project)
  }
  assert.ok(existsSync(held))
  await w.restart()
  assert.deepEqual([existsSync(dirname(held)), sh(w.main("api"), "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, w.plan().continued?.home?.busy], [false, 2, undefined])
  assert.equal(sh(w.main("api"), "branch", "--list", "mako/*", "--format=%(refname:short)"), w.plan().branch)
})

// Deleted by the person instead, Git's record of it and its branch go all the same.
check("an unfinished worktree something held, then deleted", async () => {
  const w = await world("held-deleted", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  const { held } = await besideHeld(w)
  rmSync(dirname(held), { recursive: true })
  await w.restart()
  assert.deepEqual([sh(w.main("api"), "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, sh(w.main("api"), "branch", "--list", "mako/*", "--format=%(refname:short)"), w.plan().continued?.home?.busy], [2, w.plan().branch, undefined])
})

// What holds it is a program that runs still: no start waits for that, and a later one takes it away.
check("an unfinished worktree a program that runs still holds", async () => {
  const w = await world("held-live", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  const { held, lock } = await besideHeld(w)
  const owner = JSON.stringify({ owner: "mako-git-index", pid: process.ppid, token: randomUUID() })
  writeFileSync(lock, owner)
  const began = performance.now()
  await w.restart()
  assert.ok(performance.now() - began < 20_000, "the lock's own wait is 30 seconds")
  assert.deepEqual([text(lock), existsSync(held)], [owner, true])
  rmSync(lock)
  await w.restart()
  assert.ok(!existsSync(held))
})

// It stopped with its project then renamed: what it left is found by its mark, wherever the project is.
check("stopped while its worktrees are made, then its project moved", async () => {
  const w = await world("stopped-moved", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  let stopped = false
  asGitRuns = (args, cwd) => {
    stopped ||= args[0] === "checkout" && cwd === w.at("web")
    if (stopped) throw new Error("this host stopped")
  }
  assert.equal((await w.back()).kind, "stayed")
  asGitRuns = undefined
  const now = join(dirname(w.project), "renamed")
  renameSync(w.project, now)
  await w.restart()
  const outcome = await w.back()
  assert.ok(outcome.kind === "stayed" && outcome.missing, JSON.stringify(outcome))
  assert.deepEqual(await w.back({ project: now }), { kind: "back" })
  for (const repository of w.ordered) {
    assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
    assert.equal(sh(join(now, repository), "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 2)
  }
  assert.ok(!existsSync(w.here), "nothing of the first try is left")
})

// A hook of the repository's fails each `git worktree add`, which leaves its worktree made: each try takes it away.
check("a hook that fails as each worktree is made", async () => {
  const w = await world("hook", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  const hook = join(w.main("web"), ".git", "hooks", "post-checkout")
  mkdirSync(dirname(hook), { recursive: true })
  writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  for (let tries = 0; tries < 2; tries += 1) {
    assert.equal((await w.back()).kind, "stayed")
    assert.deepEqual([w.ordered.map((repository) => leftIn(w, repository)), readdirSync(dirname(w.here))], [[[0, ""], [0, ""]], []])
  }
  rmSync(hook)
  assert.deepEqual(await w.back(), { kind: "back" })
  assert.equal(w.home(), w.here)
})

// Only its folder, or only its branch, was taken meanwhile: what took it stays, and the Thread comes back beside it.
for (const took of ["folder", "branch"] as const) check(`its ${took} alone taken meanwhile`, async () => {
  const w = await world(`taken-${took}`, { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  if (took === "folder") {
    mkdirSync(w.here, { recursive: true })
    writeFileSync(join(w.here, "theirs.txt"), "another's\n")
  } else sh(w.main("web"), "branch", w.branch)
  const was = took === "branch" && sh(w.main("web"), "rev-parse", w.branch)
  assert.deepEqual(await w.back(), { kind: "back" })
  const { branch } = w.plan()
  assert.ok(w.home() !== w.here && branch)
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", branch, drafts, "five, in the cloud"])
  if (took === "folder") assert.deepEqual(readdirSync(w.here), ["theirs.txt"])
  else assert.deepEqual([branch !== w.branch, sh(w.main("web"), "rev-parse", w.branch)], [true, was])
})

// Nothing says what the cloud began from, so which side deleted a file can't be told: nothing written is lost, what was
// here is kept whole on a branch, and the person is told to check. The person's own commit here since counts as theirs.
for (const change of ["deleted in the cloud", "deleted here", "committed here"] as const) check(`a guess at its beginning, ${change}`, async () => {
  const w = await world(`guess-${change.replaceAll(" ", "-")}`, { repositories: ["web", "api"], own: true, began: "checkpoints", unsaid: true })
  await w.join()
  const at = w.at("web")
  if (change === "deleted in the cloud") rmSync(join(w.there("web"), "draft.txt"))
  if (change === "deleted here") rmSync(join(at, "draft.txt"))
  if (change === "committed here") {
    writeFileSync(join(at, "a.txt"), "one, the person's\ntwo\nthree\nfour\nfive\n")
    sh(at, "commit", "--quiet", "-am", "the person's commit")
  }
  const head = sh(at, "rev-parse", "HEAD")
  const outcome = await w.back()
  assert.ok(outcome.kind === "back" && outcome.landed?.guessed && outcome.landed.mine, JSON.stringify(outcome))
  assert.equal(text(at, "a.txt"), `one${change === "committed here" ? ", the person's" : ""}\ntwo\nthree\nfour\nfive, in the cloud\n`)
  assert.equal(text(at, "draft.txt"), "a draft\n")
  const kept = outcome.landed.mine
  sh(at, "merge-base", "--is-ancestor", head, kept)
  assert.equal(sh(at, "ls-tree", "--name-only", kept).split("\n").includes("draft.txt"), change !== "deleted here", "as it was here, uncommitted files too")
})

// The conversation can't go on in the worktree its work came back to: it's told, never left there without a word. Only
// busy, the return waits for it.
check("a conversation that can't move to its worktree", async () => {
  const w = await world("apart", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  w.said.goesOn = () => false
  const outcome = await w.back()
  assert.deepEqual(outcome.kind === "back" && outcome.landed?.apart, { folder: w.here, conversations: [w.conversation] })
  assert.match(w.told(), /Your work from the cloud is in the worktree .*fix-shop, on its own branch\. This conversation still works in the project's own folder/)
})
check("a conversation too busy to move to its worktree yet", async () => {
  const w = await world("busy-here", { repositories: ["web", "api"], own: false, began: "checkpoints" })
  await w.join()
  w.said.goesOn = () => { throw new Error("One of its conversations is still busy here.") }
  const outcome = await w.back()
  assert.ok(outcome.kind === "unsettled" && /still busy here/.test(outcome.reason), JSON.stringify(outcome))
  assert.ok(!w.isHere())
  w.said.goesOn = () => true
  await w.returns.settle()
  assert.ok(w.isHere())
  assert.deepEqual(w.wentOn, [w.project, w.here])
})

// What the machine sends isn't what this Mac can put together: the Thread stays there, with all of it.
check("a machine that sends only the first repository", async () => {
  const w = await world("only-first", { repositories: ["web", "api"], own: true, began: "checkpoints" })
  await w.join()
  w.said.names = ["api"]
  const outcome = await w.back()
  assert.ok(outcome.kind === "stayed" && /older Mako, which can send back only the first/.test(outcome.reason), JSON.stringify(outcome))
  assert.ok(!w.isHere())
  w.said.names = undefined
  assert.deepEqual(await w.back(), { kind: "back" })
})
// Nothing says what the cloud began from, and its machine names the first repository only, as an older Mako's does
// whatever it has: its work in the other would go with it. It isn't asked to let anything go, and here nothing is made.
for (const own of [true, false]) for (const extra of [{ unsaid: true }, { lost: true, unrecorded: true }] as const) check(`an older machine, nothing said of its beginning, ${own ? "its own worktrees" : "the main checkout"}${"lost" in extra ? ", its answer lost" : ""}`, async () => {
  const w = await world(`older-${own}-${"lost" in extra}`, { repositories: ["web", "api"], own, began: "checkpoints", ...extra })
  await w.join()
  w.said.names = ["api"]
  const before = own ? w.ordered.map(w.reads) : []
  const outcome = await w.back()
  assert.ok(outcome.kind === "stayed" && /older Mako, which can send back only the first/.test(outcome.reason), JSON.stringify(outcome))
  assert.equal(w.asked(), 0, "the cloud was asked to begin no return")
  assert.ok(!w.isHere())
  if (own) assert.deepEqual(w.ordered.map(w.reads), before)
  else assert.ok(!existsSync(dirname(w.here)), "nothing is made for it")
  // Started again on a Mako that says every one it has.
  w.said.names = undefined
  assert.equal((await w.back()).kind, "back")
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
})
check("a machine with a repository it wasn't given", async () => {
  const w = await world("not-given", { repositories: ["web", "api"], own: true, began: "clone" })
  await w.join()
  w.said.names = ["api", "web"]
  const outcome = await w.back()
  assert.ok(outcome.kind === "stayed" && /wasn't given/.test(outcome.reason), JSON.stringify(outcome))
  assert.deepEqual(w.reads("web"), ["base", w.branch, "", "five"], "nothing of it is written here")
})
check("a machine with a repository this project hasn't, once its worktrees are made", async () => {
  const w = await world("unknown", { repositories: ["web", "api"], own: true, began: "checkpoints", unsaid: true })
  const lib = w.there("lib")
  sh(root, "clone", "--quiet", w.there("web"), lib)
  await w.join()
  w.said.names = ["api", "web", "lib"]
  const outcome = await w.back()
  assert.ok(outcome.kind === "stayed" && /The cloud has work in .*lib, which isn't in/.test(outcome.reason), JSON.stringify(outcome))
})

// An older Mako rewrote the move's plan once its worktrees were made, and dropped what it doesn't know.
for (const unsaid of [undefined, true] as const) check(`its plan rewritten by an older Mako${unsaid ? ", nothing said of its beginning" : ""}`, async () => {
  const w = await world(`rewritten-${!!unsaid}`, { repositories: ["web", "api"], own: false, began: "checkpoints", ...unsaid && { unsaid } })
  await w.join()
  w.said.working = true
  assert.equal((await w.back()).kind, "stayed")
  w.said.working = false
  writeFileSync(join(w.folder, "moves", `${w.plan().move}.json`), JSON.stringify({ ...w.plan(), continued: { ...w.plan().continued, members: undefined, home: undefined, apart: undefined, whole: undefined, gave: undefined } }))
  // Its conversation still works in the main checkout, which the plan no longer says: it goes on in the worktree, or the
  // person hears that it doesn't.
  w.said.goesOn = () => !unsaid
  const outcome = await w.back()
  assert.ok(outcome.kind === "back")
  for (const repository of w.ordered) assert.deepEqual(w.reads(repository), ["in the cloud", w.branch, drafts, "five, in the cloud"])
  if (!unsaid) return assert.deepEqual(w.wentOn, [w.project, w.home()])
  assert.deepEqual(outcome.landed?.apart, { folder: w.home(), conversations: [w.conversation] })
  assert.match(w.told(), /This conversation still works in the project's own folder/)
})

const failed: string[] = []
const [only, share] = process.argv.slice(2)
const [part = 0, parts = 1] = share?.split("/").map(Number) ?? []
for (const [at, [name, run]] of cases.entries()) {
  if (only && !name.includes(only) || at % parts !== part) continue
  await run().finally(() => { asGitRuns = undefined }).then(() => console.log(`ok ${name}`), (error: Error) => {
    failed.push(name)
    console.error(`not ok ${name}\n${error.stack}`)
  })
}
await git.close()
rmSync(root, { recursive: true, force: true })
if (failed.length) process.exit(1)
console.log("PASS: a Thread continued in the cloud while this Mac was off follows and comes back with every repository it works in, from its own worktrees and from the main checkout")
