import "./lib/scratch-git.mjs"
import { dirtyCheckout, init, linkedProject, localGit, LocalGit, source } from "./lib/synced-project.js"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, win32 } from "node:path"
import { z } from "zod"
import { Git, type RunOptions } from "@mako/git"
import type { ProjectPreview } from "@mako/host/contracts/synced-project"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { worktreeCheckout } from "@mako/host/contracts/thread-worktrees"
import { returningProject } from "@mako/host/conversations/device-moves"
import { PlacedCheckouts, projectMembers } from "@mako/host/conversations/placed-checkouts"
import { projectHere, projectOrigins } from "@mako/host/conversations/synced-project"
import { ClaimReceiptSchema, DeviceIdSchema, HandoffSchema, MoveIdSchema, type ExecutionOwner } from "@mako/host/contracts/thread-execution"
import type { ThreadId } from "@mako/host/contracts/thread-identity"
import { ThreadStore } from "@mako/host/threads/store"
import { applyMoveCheckpoint, captureMoveCheckpoint } from "@mako/host/workspaces/move-checkpoint"
import { MoveCheckpointSchema } from "@mako/protocol/moves"

// A second Mac job reopens the first Mac's store to test the return after the sender has gone offline.
const leg = z.enum(["out", "back", "home"]).parse(process.argv[2])
if (process.env.GITHUB_ACTIONS) assert.equal(process.platform, leg === "back" ? "win32" : "darwin")
const exchange = resolve(z.string().min(1).parse(process.argv[3]))
const PacketSchema = z.object({
  checkpoint: MoveCheckpointSchema,
  handoff: HandoffSchema,
  hash: z.string().length(64),
  receipt: ClaimReceiptSchema.optional(),
})
const actor = { kind: "service", name: "handoff" } as const
const root = mkdtempSync(join(tmpdir(), "mako device trip "))
const git = new Git()
const run = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
const hash = () => createHash("sha256").update(readFileSync(join(root, "payload.bin"))).digest("hex")
const outbound = join(exchange, "out")
const returning = join(exchange, "back")
const database = join(exchange, "original.sqlite")
const start = performance.now()

// A new Thread reuses a local project by repository and relative path. Send only the
// Mac's repository list, independently of the moved Thread's checkout and receipt.
async function syncedProject() {
  const file = join(outbound, "project.json")
  const web = "apps/web client"
  const local = new LocalGit()
  if (leg === "out") {
    const folder = join(root, "Trip Project")
    init(folder, web, "web")
    init(folder, "api")
    writeFileSync(file, JSON.stringify(await projectOrigins(local, folder)))
    return
  }

  const request = { source, folder: "/Users/someone/Trip Project" }
  const wrong = join(root, "Trip Project")
  init(wrong, web, "api")
  init(wrong, "api", "web")
  const destination = join(realpathSync(root), "Local Copy")
  const verifyWeb = dirtyCheckout(init(destination, web, "web"))
  const verifyApi = dirtyCheckout(init(destination, "api"))
  const projects = join(root, "clones")
  const held = new PlacedCheckouts({ git: local, projects, known: () => [wrong, destination] })
  const read = async () => JSON.parse(readFileSync(file, "utf8"))
  const here = (approved?: ProjectPreview) => projectHere(local, held, request, approved, async () => "here", read)
  const review = await here()
  assert.ok("preview" in review)
  const { preview } = review
  assert.deepEqual(preview.repositories.map(row => row.path), ["api", web])
  assert.equal(preview.github, false)
  const swapped = preview.repositories.map(({ path }, i, rows) => ({ path, remote: rows[1 - i]!.remote }))
  await assert.rejects(here({ ...preview, repositories: swapped }), /project changed/)
  assert.equal(local.calls, 0)
  const began = performance.now()
  assert.deepEqual(await here(preview), { folder: destination })
  console.log("Synced project reuse", { gitCalls: local.calls, ms: Math.round(performance.now() - began) })
  assert.ok(local.calls <= 20, "two candidates should need only local repository checks")
  assert.deepEqual(local.blocked, [])
  assert.ok(!existsSync(projects))
  // Exercise both sides of a later return. The native Windows leg also uses real linked worktrees.
  const work = join(realpathSync(root), "Trip Worktrees")
  const store = new ThreadStore(join(root, "trip-worktrees.sqlite"))
  try {
    const service = new ThreadWorktreeService({ git, root: work, threads: store })
    const members = projectMembers(request.folder, preview.repositories.map(row => ({ path: request.folder + "/" + row.path, url: row.remote })))
    for (const project of [destination, String.raw`D:\Projects\shop`, String.raw`\\studio\projects\shop`]) {
      const native = project === destination
      const at = native ? join : win32.join
      const here = native ? work : at(project, "..", "worktrees", "trip")
      const conversationId = randomUUID()
      const { thread } = store.registerJournal({ harness: "codex", conversationId, createdAt: Date.now(), bindings: [] }, store.person())
      const rows = members.map(({ path: slot }) => {
        const path = at(here, slot)
        const repoRoot = at(project, slot)
        if (native) run("-C", repoRoot, "worktree", "add", "--quiet", "-b", "trip-return", path)
        return { path, repoRoot, base: native ? run("-C", path, "rev-parse", "HEAD") : "1".repeat(40) }
      })
      store.attachWorktree({ thread, project, path: here, repoRoot: project, branch: "trip-return", base: rows[0]!.base }, rows)
      const grouped = service.threadCheckout(conversationId)
      assert.ok(grouped)
      assert.equal(grouped.path, here)
      assert.equal(grouped.project, project)
      assert.equal(grouped.worktrees.length, 2)
      if (native) {
        // After a restart the project itself may no longer be open. The store returns one row per slot.
        const reopened = new PlacedCheckouts({ git: local, projects, known: () => [work], worktrees: () => store.worktrees() })
        const again = await projectHere(local, reopened, request, preview, async () => "here", read)
        assert.deepEqual(again, { folder: destination })
        assert.deepEqual(local.blocked, [], "reuse the registered project without network access")
      }
      const back = returningProject(grouped.worktrees.toReversed(), members)
      assert.equal(back.here, here)
      assert.equal(back.project.folder, rows[0]!.path)
      assert.deepEqual(back.project.members, rows.map(({ path, repoRoot }) => ({ path, repoRoot })))
    }
    const literal = { path: "/work/shop\\api", repoRoot: "/projects/shop\\api", project: "/projects/shop" }
    assert.equal(worktreeCheckout(literal), literal.path)
  } finally {
    store.close()
  }
  verifyWeb()
  verifyApi()
}

// Local bundles stand in for the three pushed default branches. Nothing from the linked
// source's unpublished branch, staged files or Thread worktrees goes into them.
async function freshStarts(base: string) {
  const origins = join(outbound, "engine.json")
  const deep = join(...Array<string>(3).fill("component-".repeat(9)))
  const bundle = (repo: string) => join(outbound, repo + ".bundle")
  if (leg === "out") {
    const { main, linked, keep } = linkedProject(base)
    for (const [name, cwd] of [["engine", main], ["api", join(root, "Trip Project", "api")], ["web", join(root, "Trip Project", "apps/web client")]] as const) {
      localGit(cwd, "branch", "-m", "main")
      mkdirSync(join(cwd, deep), { recursive: true })
      writeFileSync(join(cwd, deep, "member"), name)
      localGit(cwd, "add", join(deep, "member"))
      localGit(cwd, "-c", "user.name=Example", "-c", "user.email=fixture@example.com", "commit", "-qm", "Published")
      localGit(cwd, "bundle", "create", bundle(name), "HEAD", "refs/heads/main")
    }
    writeFileSync(origins, JSON.stringify(await projectOrigins(git, linked)))
    assert.equal(localGit(linked, "branch", "--show-current").trim(), "design")
    keep()
    return
  }
  const projects = join(base, "Projects")
  const cloned: string[] = []
  const offline = new class extends Git {
    override async run(options: RunOptions) {
      const [command] = options.args
      if (command !== "clone") {
        assert.ok(command === "rev-parse" || command === "remote")
        return super.run(options)
      }
      const url = options.args.at(-2)!
      const to = options.args.at(-1)!
      const name = /^https:\/\/github\.com\/example\/(api|web|engine)$/.exec(url)?.[1]
      assert.ok(name)
      cloned.push(name)
      const result = await super.run({ ...options, args: [...options.args.slice(0, -2), bundle(name), to] })
      localGit(to, "remote", "set-url", "origin", url)
      return result
    }
  }()
  const placed = new PlacedCheckouts({ git: offline, projects, known: () => [] })
  const store = new ThreadStore(join(base, "fresh.sqlite"))
  const service = new ThreadWorktreeService({ git, root: join(base, "Threads"), threads: store })
  try {
    for (const [folder, file, target] of [["Trip Project", "project.json", "Trip-Project"], ["Engine Project", "engine.json", "engine"]] as const) {
      const request = { source: { ...source, thread: target, session: target, conversation: target }, folder: "/Users/someone/" + folder }
      const open = (approval?: ProjectPreview) => projectHere(offline, placed, request, approval, async () => "here", async () => JSON.parse(readFileSync(join(outbound, file), "utf8")))
      const before = cloned.length
      const review = await open()
      assert.ok("preview" in review)
      assert.equal(cloned.length, before)
      const cwd = join(projects, target)
      const approved = () => open(review.preview)
      assert.deepEqual(await Promise.all([approved(), approved()]), [{ folder: cwd }, { folder: cwd }])
      assert.deepEqual(await approved(), { folder: cwd })
      assert.equal(cloned.length - before, review.preview.repositories.length)
      const thread = await service.prepare(randomUUID(), cwd, "Start " + target)
      assert.notEqual(thread.cwd, cwd)
      for (const { path, remote } of review.preview.repositories) {
        const repo = join(cwd, path)
        const checkout = join(thread.cwd, path)
        assert.equal(localGit(repo, "remote", "get-url", "origin").trim(), remote)
        assert.equal(localGit(repo, "branch", "--show-current").trim(), "main")
        for (const path of [repo, checkout]) {
          const member = join(path, deep, "member")
          assert.ok(member.length > 260)
          assert.equal(readFileSync(member, "utf8"), remote.split("/").at(-1))
          if (process.platform === "win32") assert.equal(localGit(path, "config", "--local", "--get", "core.longpaths").trim(), "true")
        }
        assert.equal(localGit(checkout, "branch", "--show-current").trim(), thread.branch)
        assert.equal(localGit(checkout, "rev-parse", "HEAD"), localGit(repo, "rev-parse", "origin/main"))
        assert.equal(localGit(repo, "branch", "--list", "design", "owner", "second"), "")
        assert.equal(localGit(checkout, "status", "--porcelain"), "")
      }
      // The checkout is now behind its recorded upstream, with independent edits.
      // Start from the known newer commit without pulling or switching the local branch.
      const stale = join(cwd, review.preview.repositories[0]!.path)
      localGit(stale, "checkout", "-qb", "older", "HEAD^")
      localGit(stale, "branch", "--set-upstream-to", "origin/main")
      const prior = localGit(stale, "rev-parse", "HEAD")
      const keep = dirtyCheckout(stale)
      assert.deepEqual(await approved(), { folder: cwd })
      const fresh = await service.prepare(randomUUID(), cwd, "Another " + target)
      for (const { path } of review.preview.repositories)
        assert.equal(localGit(join(fresh.cwd, path), "rev-parse", "HEAD"), localGit(join(cwd, path), "rev-parse", "origin/main"))
      assert.equal(localGit(stale, "rev-parse", "HEAD"), prior)
      assert.equal(localGit(stale, "branch", "--show-current").trim(), "older")
      keep()
    }
    assert.deepEqual(cloned, ["api", "web", "engine"])
  } finally {
    await service.closeSummaries()
    store.close()
  }
}

async function send(store: ThreadStore, thread: ThreadId, target: ExecutionOwner, to: string, receipt?: z.infer<typeof ClaimReceiptSchema>) {
  mkdirSync(to)
  const { checkpoint } = await captureMoveCheckpoint(git, root, to)
  const move = MoveIdSchema.parse(randomUUID())
  store.beginMove({ move, thread, target, actor })
  const handoff = store.release({ operationId: randomUUID(), move, actor })
  assert.equal(handoff.sessions.length, 1)
  for (const session of handoff.sessions) assert.equal(store.execution(session.id)?.state, "in-transit")
  const packet = PacketSchema.parse({ checkpoint, handoff, hash: hash(), receipt })
  writeFileSync(join(to, "packet.json"), JSON.stringify(packet))
}

async function transfer() {
  run("init", "--quiet", "--initial-branch=trip")
  run("config", "core.autocrlf", "false")
  const text = join(root, "work file.txt")
  const binary = join(root, "payload.bin")
  if (leg === "out") {
    mkdirSync(exchange, { recursive: true })
    assert.ok(!existsSync(database))
    writeFileSync(join(root, ".gitignore"), "local-only\n")
    writeFileSync(text, randomUUID())
    run("add", ".")
    run("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "Start the trip")
    writeFileSync(text, "staged")
    run("add", "work file.txt")
    writeFileSync(text, "outbound")
    writeFileSync(binary, randomBytes(1024 * 1024))
    writeFileSync(join(root, "local-only"), "ignored")
    const mac = new ThreadStore(database)
    try {
      const session = mac.registerJournal({ harness: "codex", conversationId: randomUUID(), createdAt: Date.now(), bindings: [] }, mac.person())
      await send(mac, session.thread, { kind: "device", device: DeviceIdSchema.parse(randomUUID()) }, outbound)
    } finally {
      mac.close()
    }
    return
  }

  const from = leg === "back" ? outbound : returning
  const { handoff, checkpoint, hash: expected, receipt } = PacketSchema.parse(JSON.parse(readFileSync(join(from, "packet.json"), "utf8")))
  const file = join(from, "checkpoint.bundle")
  const partial = join(from, "interrupted.bundle")
  writeFileSync(partial, readFileSync(file).subarray(0, 256))
  await assert.rejects(applyMoveCheckpoint(git, root, partial, checkpoint), { kind: "mismatch" })
  assert.ok(!existsSync(text))
  await applyMoveCheckpoint(git, root, file, checkpoint)
  assert.equal(hash(), expected)
  assert.equal(run("show", ":work file.txt"), "staged")
  assert.equal(readFileSync(text, "utf8"), leg === "back" ? "outbound" : "returning")
  assert.equal(run("ls-files", "--others", "--exclude-standard"), "payload.bin")
  assert.ok(!existsSync(join(root, "local-only")))
  const store = leg === "back" ? new ThreadStore(join(root, ".git", "receiver.sqlite"), { self: handoff.target }) : new ThreadStore(database)
  try {
    assert.deepEqual(store.self, handoff.target)
    const session = handoff.sessions[0]!
    if (leg === "home") {
      assert.ok(receipt)
      assert.equal(store.execution(session.id)?.state, "in-transit")
      store.confirm({ operationId: randomUUID(), receipt, actor })
      assert.equal(store.execution(session.id)?.state, "elsewhere")
    }
    const claim = () => store.claim({ operationId: randomUUID(), handoff, actor })
    const claimed = claim()
    assert.deepEqual(claim(), claimed, "a lost receipt cannot claim the same session twice")
    assert.equal(store.execution(session.id)?.generation, leg === "back" ? 3 : 5)
    assert.equal(store.execution(session.id)?.state, "here")
    assert.equal(store.journalPlacement(session.journals[0]!)?.thread, handoff.thread.id)
    if (leg === "back") {
      writeFileSync(text, "returning")
      writeFileSync(binary, randomBytes(1024 * 1024))
      await send(store, handoff.thread.id, handoff.source, returning, claimed)
    }
  } finally {
    store.close()
  }
}

try {
  await transfer()
  if (leg !== "home") {
    await syncedProject()
    const base = realpathSync(mkdtempSync(join(tmpdir(), "local starts ")))
    try { await freshStarts(base) } finally { rmSync(base, { recursive: true, force: true }) }
  }
  console.log({ leg, platform: process.platform, ms: Math.round(performance.now() - start), peakKiB: process.resourceUsage().maxRSS })
} finally {
  rmSync(root, { recursive: true, force: true })
}
