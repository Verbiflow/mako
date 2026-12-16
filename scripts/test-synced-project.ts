import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git, type RunOptions } from "@mako/git"
import { withHostClient } from "@mako/host/base/host-client"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import type { ProjectPreview } from "@mako/host/contracts/synced-project"
import { PlacedCheckouts } from "@mako/host/conversations/placed-checkouts"
import { projectHere, projectOrigins, readProjectSource } from "@mako/host/conversations/synced-project"

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "project-here-")))
class LocalGit extends Git {
  calls = 0
  override async run(options: RunOptions) {
    this.calls += 1
    if (options.args[0] === "clone") throw new Error("Git is offline")
    assert.ok(!options.args.some(arg => ["fetch", "push", "ls-remote"].includes(arg)))
    return super.run(options)
  }
}
const git = new LocalGit()
const source = { account: "person", device: "source", conversation: "conversation", thread: "thread", session: "session", generation: 2 }
const request = { source, folder: join(scratch, "source") }
const destination = join(scratch, "different-name")
const localGit = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" })
const init = (folder: string, path: string) => {
  const cwd = join(folder, path)
  mkdirSync(cwd, { recursive: true })
  localGit(cwd, "init", "-q")
  localGit(cwd, "-c", "user.name=Example", "-c", "user.email=fixture@example.com", "commit", "-q", "--allow-empty", "-m", "base")
  localGit(cwd, "remote", "add", "origin", `git@github.com:Example/${path}.git`)
  return cwd
}

try {
  // Even a matching remote cannot give a generic caller permission to use desktop Git.
  assert.equal(hostCallReplay("mako:project-here"), "never")
  const candidates = Array.from({ length: 128 }, (_, i) => {
    const path = join(scratch, "candidate-" + i)
    mkdirSync(path)
    return path
  })
  const held = new PlacedCheckouts({ git, projects: join(scratch, "projects"), known: () => [...candidates, ...candidates, destination] })
  const device = async () => "here"
  const read = () => projectOrigins(git, request.folder)
  const here = (approved?: ProjectPreview) => projectHere(git, held, request, approved, device, read)
  await assert.rejects(withHostClient("gateway:desktop:there", () => here()), /project changed/)
  await assert.rejects(withHostClient("agent", () => here(), false, undefined, { sessionProof: "fixture" }), /project changed/)
  mkdirSync(request.folder)
  await assert.rejects(here(), /GitHub origin/)
  assert.equal(git.calls, 0)
  const web = init(request.folder, "web")
  const local = init(destination, "web")
  const single = { ...request, folder: web }
  const direct = new PlacedCheckouts({ git, projects: join(scratch, "projects"), known: () => [local] })
  const openOne = (approved?: ProjectPreview) => projectHere(git, direct, single, approved, device, () => projectOrigins(git, web))
  const one = await openOne()
  assert.ok("preview" in one)
  assert.deepEqual(one.preview, { device: "here", github: false, repositories: [{ path: "", remote: "https://github.com/example/web" }] })
  assert.deepEqual(await openOne(one.preview), { folder: local })
  init(request.folder, "api")
  init(destination, "api")
  writeFileSync(join(local, "work"), "staged")
  localGit(local, "add", "work")
  writeFileSync(join(local, "work"), "dirty")
  writeFileSync(join(local, "new"), "untracked")
  const start = performance.now()
  const review = await here()
  assert.ok("preview" in review)
  const { preview } = review
  const reviewed = performance.now()
  assert.deepEqual(preview.repositories.map(row => row.path), ["api", "web"])
  assert.deepEqual(await here(preview), { folder: destination })
  const opened = performance.now()
  git.calls = 0
  assert.deepEqual(await Promise.all([here(preview), here(preview)]), [{ folder: destination }, { folder: destination }])
  console.log("Warm duplicate opens across 128 candidate folders", { ms: Math.round(performance.now() - opened), gitCalls: git.calls, previewBytes: Buffer.byteLength(JSON.stringify(preview)) })
  assert.ok(git.calls < 20, "missing member folders must not start Git")
  assert.equal(localGit(local, "show", ":work"), "staged")
  assert.equal(readFileSync(join(local, "work"), "utf8"), "dirty")
  assert.equal(readFileSync(join(local, "new"), "utf8"), "untracked")
  console.log(`Two local repositories. Preview ${Math.round(reviewed - start)} ms, revalidate and reuse ${Math.round(opened - reviewed)} ms.`)

  // Losing placement after ordinary Git finishes must also discard the private checkout.
  let current = true
  const ordinary = new class extends Git {
    override async run(options: RunOptions) {
      if (options.args[0] !== "clone") return super.run(options)
      const member = preview.repositories.find(row => row.remote === options.args.at(-2))!
      if (member.path === "web") current = false
      return super.run({ ...options, args: ["clone", "-q", join(request.folder, member.path), options.args.at(-1)!] })
    }
  }()
  const staging = join(scratch, "ordinary")
  const alone = new PlacedCheckouts({ git: ordinary, projects: staging, known: () => [] })
  await assert.rejects(projectHere(git, alone, request, preview, async () => current ? "here" : "elsewhere", read), /Git couldn’t open/)
  assert.deepEqual(readdirSync(staging), [])

  const approved: string[] = []
  const projects = join(scratch, "approved")
  let account = source.account
  let placed = true
  let afterRead: (() => void) | undefined
  const desktop = {
    accountId: () => account,
    deviceId: device,
    desktopGitRead: async (input: { account: string; device: string; remote: string; operation: string; folder: string }) => {
      assert.equal(input.account, source.account)
      assert.equal(input.device, "here")
      assert.equal(input.operation, "clone")
      approved.push(input.remote)
      const member = preview.repositories.find(row => row.remote === input.remote)!
      localGit(scratch, "clone", "-q", join(request.folder, member.path), input.folder)
      localGit(input.folder, "remote", "set-url", "origin", input.remote)
      afterRead?.()
      return true
    },
  }
  const checked = new PlacedCheckouts({ git, projects, desktop: () => desktop, known: () => [] })
  const check = (expected?: ProjectPreview) => projectHere(git, checked, request, expected, async () => placed ? "here" : "elsewhere", read)
  const expected = { ...preview, github: true }
  assert.deepEqual(await check(), { preview: expected })
  await assert.rejects(check(preview), /project changed/)
  await assert.rejects(check({ ...expected, device: "other" }), /project changed/)
  let first = true
  await assert.rejects(projectHere(git, checked, request, expected, async () => {
    if (!first) return "switched"
    first = false
    return "here"
  }, read), /project changed/)
  for (const path of ["../escape", "C:/folder", "aux", "aux .txt", "x".repeat(256), "WEB", "web/repo"]) {
    await assert.rejects(projectHere(git, checked, request, undefined, device, async () =>
      [{ ...expected.repositories[0]!, path }, expected.repositories[1]!]), /project changed/)
  }
  assert.equal(approved.length, 0)
  for (const invalidate of [() => { account = "other" }, () => { placed = false }]) {
    afterRead = invalidate
    await assert.rejects(check(expected), /Git couldn’t open/)
    assert.deepEqual(readdirSync(projects), [])
    assert.deepEqual(approved.splice(0), [expected.repositories[0]!.remote])
    placed = true
    account = source.account
  }
  afterRead = undefined
  desktop.deviceId = async () => "changed"
  await assert.rejects(check(expected), /Git couldn’t open/)
  assert.deepEqual(approved, [])
  desktop.deviceId = device
  const copies = await Promise.all([check(expected), check(expected)])
  assert.deepEqual(copies, Array(2).fill({ folder: join(projects, "source") }))
  assert.deepEqual(readdirSync(projects), ["source"])
  assert.deepEqual(await check(expected), copies[0])
  assert.equal(localGit(join(projects, "source", "web"), "config", "--local", "--get-regexp", "^remote\\.origin\\.url").trim(), "remote.origin.url https://github.com/example/web")
  localGit(web, "remote", "set-url", "origin", "https://github.com/example/changed")
  await assert.rejects(check(expected), /project changed/)
  assert.deepEqual(approved, expected.repositories.map(row => row.remote))

  // A split's cwd belongs to the place owner, while its own Session must remain published here.
  const cwd = join(scratch, "tree")
  const store = {
    journalPlacement: () => source,
    execution: () => ({ state: "here", generation: source.generation }),
    placeOf: () => "owner",
    worktrees: () => [{ thread: "owner", path: cwd, repoRoot: request.folder }],
  }
  const published = { threads: new Set([source.thread]), sessions: new Set([source.session]), conversations: new Set([source.conversation]), natives: new Map() }
  const accessOnOwner = { store, published, enrollment: "source", hidden: new Set(), summary: () => ({ session: { id: source.conversation, cwd } }) }
  // SAFETY: this fixture supplies the store, placement and publication fields used by readPeerHistory and readProjectSource.
  const peer = () => readProjectSource(git, () => accessOnOwner as never, store as never, request)
  await assert.rejects(peer(), /project changed/)
  await withHostClient("gateway:desktop:destination", async () => {
    assert.deepEqual(await peer(), await read())
    store.placeOf = () => "unrelated"
    await assert.rejects(peer(), /project changed/)
    published.sessions.clear()
    await assert.rejects(peer(), /no longer shared/)
  })
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
