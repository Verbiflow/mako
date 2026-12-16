import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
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
  override async run(options: RunOptions) {
    assert.ok(!options.args.some(arg => ["fetch", "clone", "push", "ls-remote"].includes(arg)))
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
  localGit(cwd, "remote", "add", "origin", `git@github.com:Example/${path}.git`)
  return cwd
}

try {
  // Even a matching remote cannot give a generic caller permission to use desktop Git.
  assert.equal(hostCallReplay("mako:project-here"), "never")
  const held = new PlacedCheckouts({ git, projects: join(scratch, "projects"), known: () => [destination] })
  const device = async () => "here"
  const read = () => projectOrigins(git, request.folder)
  const here = (approved?: ProjectPreview) => projectHere(git, held, request, approved, device, read)
  await assert.rejects(withHostClient("gateway:desktop:there", () => here()), /project changed/)
  mkdirSync(request.folder)
  await assert.rejects(here(), /GitHub origin/)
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
  assert.equal(localGit(local, "show", ":work"), "staged")
  assert.equal(readFileSync(join(local, "work"), "utf8"), "dirty")
  assert.equal(readFileSync(join(local, "new"), "utf8"), "untracked")
  console.log(`Two local repositories. Preview ${Math.round(reviewed - start)} ms, revalidate and reuse ${Math.round(opened - reviewed)} ms.`)

  const approved: string[][] = []
  const access = { read: async () => false }
  const checked: Parameters<typeof projectHere>[1] = {
    explicit(remotes: readonly string[]) { approved.push([...remotes]); return access },
    find: async () => assert.fail("the first repository cannot stand in for a whole folder"),
    findProject: async (_name, _members, context) => {
      assert.equal(context, access)
      return { folder: destination }
    },
  }
  const check = (expected?: ProjectPreview) => projectHere(git, checked, request, expected, device, read)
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
  for (const path of ["../escape", "C:/folder", "aux", "WEB", "web/repo"]) {
    await assert.rejects(projectHere(git, checked, request, undefined, device, async () =>
      [{ ...expected.repositories[0]!, path }, expected.repositories[1]!]), /project changed/)
  }
  assert.equal(approved.length, 0)
  assert.deepEqual(await check(expected), { folder: destination })
  localGit(web, "remote", "set-url", "origin", "https://github.com/example/changed")
  await assert.rejects(check(expected), /project changed/)
  assert.deepEqual(approved, [expected.repositories.map(row => row.remote)])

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
