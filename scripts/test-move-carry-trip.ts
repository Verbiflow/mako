import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { z } from "zod"
import { Git } from "@mako/git"
import { ThreadFileHistorySchema, type ThreadFileHistory } from "@mako/protocol"
import type { ReceivedRecords, SentRecords } from "@mako/sessions/record-sync"
import { ARRIVED_CARRY, arriveMove, readyForMove, type MoveArrivalDeps } from "@mako/host/conversations/move-arrival"
import { departMove, followMove, stayMove, type MoveDepartureDeps } from "@mako/host/conversations/move-departure"
import { captureMoveCheckpoint } from "@mako/host/workspaces/move-checkpoint"
import { captureCarry, cloneRepository, openCarry, readOutside } from "@mako/host/workspaces/move-carry"
import { MoveIdSchema, RuntimeIdSchema } from "@mako/host/contracts/thread-execution"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"

/**
 * A move's carry on the machine's side, end to end on real repositories, with the cloud's checkpoint route as a
 * stand-in. A project of two repositories, at the same paths on the Mac and the machine as a move keeps them: getting
 * ready clones the second beside the first (the agent's), and one it can't clone says which; the arrival applies both
 * checkouts, places the files outside the project at their own paths and takes the file history before any session
 * opens, and keeps the carry's manifest; asked again, it does none of it twice. Then in the cloud the Thread changes
 * the second repository and an outside file and removes another it carried; its departure, asked for a carry, packs
 * both checkouts, only the outside file it changed, the one it removed, and its history. A departure not asked for one
 * packs none, as for a device from before carries. A continue's other repositories come without a carry, and are as much
 * the Thread's: followed, and packed for the way back.
 */
const root = mkdtempSync(join(tmpdir(), "mako-move-carry-trip-"))
const outsideRoot = mkdtempSync("/tmp/mako-move-carry-trip-")
const git = new Git()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()
let clock = 1_000

/** The cloud's checkpoints and carries, by hash. */
const bundles = new Map<string, Buffer>()
const server = createServer((request, response) => {
  if (request.url?.endsWith("/records/sessions")) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ sessions: [] }))
  const sha = request.url?.split("/").at(-1) ?? ""
  if (request.method === "HEAD") return void response.writeHead(bundles.has(sha) ? 200 : 404).end()
  if (request.method === "GET") {
    const body = bundles.get(sha)
    return void (body ? response.writeHead(200).end(body) : response.writeHead(404).end())
  }
  const chunks: Buffer[] = []
  request.on("data", (chunk: Buffer) => chunks.push(chunk))
  request.on("end", () => {
    bundles.set(sha, Buffer.concat(chunks))
    response.writeHead(201).end()
  })
})
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
const { port } = z.object({ port: z.number() }).parse(server.address())
const link = { id: "t-1", base: `http://127.0.0.1:${port}/v1/threads/t-1/records`, authorization: "Bearer test" }
const keep = (sha256: string, file: string) => bundles.set(sha256, readFileSync(file))
const opened = async (sha256: string) => {
  const scratch = await mkdtemp(join(root, "open-"))
  const file = join(scratch, "carry.bundle")
  writeFileSync(file, bundles.get(sha256) ?? Buffer.alloc(0))
  return openCarry(git, file, { sha256, bytes: bundles.get(sha256)?.length ?? 1 }, scratch)
}

try {
  // A project folder's worktree of two repositories, each with its remote: the Mac's.
  const remotes = { app: join(root, "app.git"), api: join(root, "api.git") }
  const project = join(root, "Users", "ada", ".mako", "worktrees", "proj", "fix")
  const first = join(project, "app")
  const second = join(project, "api")
  for (const [name, remote] of Object.entries(remotes)) {
    sh(root, "init", "--bare", "--quiet", remote)
    sh(remote, "config", "uploadpack.allowFilter", "true")
    sh(root, "clone", "--quiet", remote, join(project, name))
    writeFileSync(join(project, name, "README.md"), `${name}\n`)
    sh(join(project, name), "add", ".")
    sh(join(project, name), "commit", "--quiet", "-m", "base")
    sh(join(project, name), "push", "--quiet", "origin", "main")
    sh(join(project, name), "checkout", "--quiet", "-b", "mako/fix")
    writeFileSync(join(project, name, "work.txt"), `${name}, the Thread's work on the Mac\n`)
  }
  const notes = join(outsideRoot, "notes.md")
  const script = join(outsideRoot, "scratch.sh")
  writeFileSync(notes, "notes from the Mac\n")
  writeFileSync(script, "#!/bin/sh\n", { mode: 0o755 })

  // The Mac's half: each checkout, then the carry naming both, its outside files and its history.
  const thread = randomUUID()
  const history = ThreadFileHistorySchema.parse({ format: 1, thread, from: randomUUID(), parts: [], choices: [] })
  const scratch = await mkdtemp(join(root, "mac-scratch-"))
  const app = await captureMoveCheckpoint(git, first, await mkdtemp(join(scratch, "c-")))
  const api = await captureMoveCheckpoint(git, second, await mkdtemp(join(scratch, "c-")))
  keep(app.checkpoint.sha256, app.file)
  keep(api.checkpoint.sha256, api.file)
  const outside = await readOutside([{ path: notes, access: "write" }, { path: script, access: "write" }], project)
  const tree = { fins: [{ child: randomUUID() }] }
  const sent = await captureCarry(git, {
    folder: project,
    repositories: [{ path: first, checkpoint: app.checkpoint }, { path: second, url: `file://${remotes.api}`, checkpoint: api.checkpoint }],
    outside: outside.read, left: outside.left, history, tree,
  }, scratch)
  keep(sent.ref.sha256, sent.file)

  // The machine, at the same paths: its agent cloned the first repository; nothing else is there.
  renameSync(project, `${project}.mac`)
  rmSync(notes)
  rmSync(script)
  sh(root, "clone", "--quiet", "--filter=blob:none", `file://${remotes.app}`, first)

  const carried: ThreadFileHistory[] = []
  const threads = new ThreadStore(join(root, "threads.sqlite"), { now: () => clock++, realPath: (path) => path })
  const conversation = randomUUID()
  const facts: JournalFacts = { conversationId: conversation, createdAt: clock++, harness: "codex", bindings: [{ provider: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }] }
  threads.registerJournal(facts, threads.person())
  const opens: string[] = []
  const arrival: MoveArrivalDeps = {
    git,
    records: () => link,
    workspace: () => first,
    workspaceProblem: () => undefined,
    workspaceSettled: async () => ({ path: first }),
    warm: async () => {},
    receive: async (_link, sessions) => sessions.map((session): ReceivedRecords => ({
      harness: session.harness, nativeId: session.nativeId,
      pulled: { versions: 1, held: 0, chunks: 1, bytes: 1, requests: 1, ms: 1 },
      restored: { kind: "restored", path: `/home/node/${session.nativeId}`, files: 1, rows: 0, ms: 1 },
    })),
    stage: async () => [],
    installed: () => null,
    open: async (session) => void opens.push(session.folder),
    take: () => {},
    signedIn: () => true,
    label: (harness) => harness,
    scratch: join(root, "machine-scratch"),
    carryHistory: async (taken) => (carried.push(taken), true),
    clone: (repository) => cloneRepository(git, repository),
  }

  // Getting ready: a repository the machine can't clone keeps the Thread on the Mac, saying which; then the real one.
  await assert.rejects(readyForMove(arrival, { folder: first, repositories: [{ path: join(project, "gone"), url: `file://${join(root, "gone.git")}` }] }), /couldn't clone .*gone\.git at .*\/gone:/)
  assert.ok(!existsSync(join(project, "gone")), "a clone that failed leaves nothing behind")
  assert.deepEqual(await readyForMove(arrival, { folder: first, repositories: [{ path: second, url: `file://${remotes.api}` }] }), { folder: first, carry: true, promptActor: true, promptHold: true, account: true })
  assert.ok(existsSync(join(second, ".git")), "cloned beside the first")

  // The arrival: both checkouts, the outside files, the history, before any session opens in its own folder.
  const move = MoveIdSchema.parse(randomUUID())
  const deviceStore = new ThreadStore(join(root, "device.sqlite"), { now: () => clock++, realPath: (path) => path })
  const placed = deviceStore.registerJournal(facts, deviceStore.person())
  deviceStore.beginMove({ move, thread: placed.thread, target: { kind: "cloud", runtime: RuntimeIdSchema.parse(randomUUID()) }, actor: deviceStore.person() })
  const handoff = deviceStore.release({ move, actor: deviceStore.person(), operationId: randomUUID() })
  deviceStore.close()
  let adopted = 0
  arrival.carryTree = (value, parent) => {
    assert.equal(parent, placed.thread)
    assert.deepEqual(value, tree)
    return ++adopted
  }
  arrival.take = (_handoff, adopt) => adopt?.()
  const input = { move, handoff, folder: first, checkpoint: app.checkpoint, sessions: [{ harness: "codex", nativeId: "n-1", open: { conversationId: conversation, cwd: project } }], carry: sent.ref }
  const arrived = await arriveMove(arrival, input)
  assert.equal(arrived.checkout, "applied")
  assert.deepEqual(arrived.carried, { repositories: 2, outside: 2, failed: [], history: true })
  assert.equal(readFileSync(join(first, "work.txt"), "utf8"), "app, the Thread's work on the Mac\n")
  assert.equal(readFileSync(join(second, "work.txt"), "utf8"), "api, the Thread's work on the Mac\n", "the second repository's checkout came too")
  assert.equal(sh(second, "rev-parse", "--abbrev-ref", "HEAD"), "mako/fix")
  assert.equal(readFileSync(notes, "utf8"), "notes from the Mac\n", "the outside file is at its own path")
  assert.equal(readFileSync(script, "utf8"), "#!/bin/sh\n")
  assert.deepEqual(carried, [history], "the file history was taken")
  assert.deepEqual(opens, [project], "the session opened in its own folder, the project's")
  assert.ok(existsSync(join(first, ".git", ARRIVED_CARRY)), "the carry's manifest is kept for the departure")
  // Asked again, nothing is done twice: the agent's work since stands.
  writeFileSync(notes, "the agent's work since\n")
  await arriveMove(arrival, input)
  assert.equal(readFileSync(notes, "utf8"), "the agent's work since\n")
  assert.equal(carried.length, 1)
  assert.equal(adopted, 2, "a retry after checkout but before claim recovers the tree without applying files twice")

  // In the cloud: the second repository changes, the outside file changes, the script it carried is removed.
  writeFileSync(join(second, "work.txt"), "api, changed in the cloud\n")
  writeFileSync(notes, "notes, changed in the cloud\n")
  rmSync(script)
  const departure: MoveDepartureDeps = {
    git,
    records: () => link,
    workspace: () => first,
    workspaceProblem: () => undefined,
    blockers: async () => [],
    threads: () => threads,
    moves: {
      begin: (moving) => threads.beginMove(moving),
      release: async (moving) => threads.release(moving),
      cancel: (moving) => threads.cancelMove(moving),
      reclaim: (moving) => threads.reclaim(moving),
    },
    native: () => ({ harness: "codex", nativeId: "n-1", path: "/codex/n-1.jsonl" }),
    send: async (): Promise<SentRecords[]> => [{ harness: "codex", nativeId: "n-1", holdings: { "codex:n-1.jsonl": 3 }, versions: 1, held: 0, chunks: 1, bytes: 10, requests: 1, ms: 1 }],
    scratch: join(root, "machine-scratch"),
    outside: () => [],
    history: async () => history,
    tree: () => tree,
  }
  const device = randomUUID()
  const leaving = randomUUID()
  const packed = await departMove(departure, { move: leaving, folder: first, conversations: [conversation], device, carry: true })
  assert.ok(packed.carry, "asked for a carry, it packs one")
  const back = await opened(packed.carry.sha256)
  assert.equal(back.carry.folder, project)
  assert.deepEqual(back.carry.repositories.map((repository) => repository.path), [first, second])
  assert.deepEqual(back.carry.repositories[0]?.checkpoint, packed.checkpoint, "the first is the departure's own checkout")
  assert.ok(bundles.has(back.carry.repositories[1]?.checkpoint.sha256 ?? ""), "the second's checkout went up")
  assert.notEqual(back.carry.repositories[1]?.checkpoint.sha256, api.checkpoint.sha256, "as it is now, changed in the cloud")
  assert.deepEqual(back.carry.outside.map((entry) => entry.path), [notes], "only the outside file it changed")
  assert.equal((await back.bytes(notes)).toString(), "notes, changed in the cloud\n")
  assert.deepEqual(back.carry.gone, [script], "and the one it removed")
  assert.deepEqual(back.history, history)
  assert.deepEqual(back.tree, tree)

  // Taken back, then packed for a device that asked for no carry: none.
  stayMove(departure, { move: leaving, device, reason: "the test goes on" })
  // It takes back the first repository alone, and its return ends this machine, so the other's work here holds it.
  const here = () => threads.execution(threads.journalPlacement(conversation)!.session)?.state
  assert.equal(here(), "here")
  await assert.rejects(departMove(departure, { move: randomUUID(), folder: first, conversations: [conversation], device }), /changed more than one repository[\s\S]*Update Mako there, then bring the Thread back/)
  assert.equal(here(), "here", "refused before anything is let go")
  writeFileSync(join(second, "work.txt"), "api, the Thread's work on the Mac\n")
  const again = randomUUID()
  const plain = await departMove(departure, { move: again, folder: first, conversations: [conversation], device })
  assert.equal(plain.carry, undefined, "a device that didn't ask for a carry gets none, once nothing would be left behind")

  // A continue made while the device was off brings the other repositories' checkouts and no carry. The machine still
  // knows them as the Thread's: what it did in each is there for a follow, and goes back.
  rmSync(project, { recursive: true })
  sh(root, "clone", "--quiet", `file://${remotes.app}`, first)
  const url = "https://github.com/acme/api"
  const quiet: MoveArrivalDeps = { ...arrival, clone: async ({ path }) => {
    sh(root, "clone", "--quiet", `file://${remotes.api}`, path)
    sh(path, "remote", "set-url", "origin", url)
  } }
  await readyForMove(quiet, { folder: first, repositories: [{ path: second, url }] })
  await arriveMove(quiet, { move: randomUUID(), folder: first, checkpoint: app.checkpoint, others: [{ path: second, url, checkpoint: api.checkpoint }], sessions: [{ harness: "codex", nativeId: "n-1", holdings: {}, open: { conversationId: conversation } }] })
  writeFileSync(join(second, "work.txt"), "api, continued in the cloud\n")
  const followed = await followMove(departure, { folder: first })
  assert.deepEqual([followed.repositories.map((repository) => repository.path), followed.all], [[first, second], true])
  stayMove(departure, { move: again, device, reason: "the test goes on" })

  // One that arrived by a Mako that kept no list, as machines still running had it, is followed and goes back the same:
  // the project's repositories are found where its conversations work, or around the first. One the agent cloned since
  // isn't the Thread's.
  const list = join(first, ".git", ARRIVED_CARRY)
  const kept = readFileSync(list)
  rmSync(list)
  const own = join(project, "agents-own")
  sh(root, "clone", "--quiet", `file://${remotes.api}`, own)
  const later = new Date(Date.now() + 60_000)
  utimesSync(join(own, ".git", "description"), later, later)
  for (const worksIn of [() => [project, first], () => [first], undefined]) {
    const unlisted = { ...departure, worksIn }
    assert.deepEqual((await followMove(unlisted, { folder: first })).repositories, followed.repositories)
    await assert.rejects(departMove(unlisted, { move: randomUUID(), folder: first, conversations: [conversation], device }), /changed more than one repository/)
    const leaves = randomUUID()
    const { carry } = await departMove(unlisted, { move: leaves, folder: first, conversations: [conversation], device, carry: true })
    const found = await opened(carry!.sha256)
    assert.deepEqual([found.carry.folder, found.carry.repositories.map(({ path, url: from }) => [path, from])], [project, [[first, undefined], [second, url]]])
    stayMove(unlisted, { move: leaves, device, reason: "the test goes on" })
  }
  rmSync(own, { recursive: true })
  // It brought another, which isn't where it was: what's named isn't all of it, and the device is told so by its silence.
  const home = process.env.HOME
  process.env.HOME = dirname(project)
  renameSync(second, join(root, "second-away"))
  const partly = await followMove(departure, { folder: first })
  assert.deepEqual([partly.repositories.map((repository) => repository.path), partly.all], [[first], undefined])
  renameSync(join(root, "second-away"), second)
  process.env.HOME = home
  writeFileSync(list, kept)

  const continued = await departMove(departure, { move: randomUUID(), folder: first, conversations: [conversation], device, carry: true })
  const whole = await opened(continued.carry!.sha256)
  assert.equal(whole.carry.folder, project)
  assert.deepEqual(whole.carry.repositories.map(({ path, url: from }) => [path, from]), [[first, undefined], [second, url]])
  assert.equal(whole.carry.repositories[1]?.checkpoint.sha256, followed.repositories[1]?.checkpoint.sha256)
  assert.notEqual(whole.carry.repositories[1]?.checkpoint.sha256, api.checkpoint.sha256, "with what the cloud did there")
  threads.close()
  console.log("move carry, on the machine: a project's other repository cloned as it gets ready (one it can't, said), both checkouts, outside files and history arrived once before any session opened in its folder; packed back, both checkouts, only what changed outside it, what it removed, its history; none for a device that didn't ask: ok")
} finally {
  server.close()
  await git.close()
  rmSync(root, { recursive: true, force: true })
  rmSync(outsideRoot, { recursive: true, force: true })
}
