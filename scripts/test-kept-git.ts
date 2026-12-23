import "./lib/scratch-git.mjs"
// A folder another device reads keeps its repositories watched between reads (`KeptGit`), so a Changes refresh is
// answered from the kept status and rereads only what a watcher reported. Before, every peer read ran a full
// `git status` in every repository of the folder.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { WorkspaceGit } from "@mako/host/git/index"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"
import { ConversationFiles } from "@mako/host/workspaces/files"

const scratch = await realpath(await mkdtemp(join(tmpdir(), "kept-git-")))
const statuses: string[] = []
const git = new Git({ trace: run => { if (run.command === "status") statuses.push(run.cwd) } })

type Heard = { root: string; changed: (paths: string[]) => void; gone: () => void; dropped: () => void; closed: boolean }
const watches: Heard[] = []
const gitDirs: (() => void)[] = []
const files = new ConversationFiles(git, new ArtifactPreviews(() => []), (root, changed, gone, dropped) => {
  const heard: Heard = { root, changed, gone, dropped, closed: false }
  watches.push(heard)
  return { ready: Promise.resolve(), close: () => { heard.closed = true } }
}, (_folder, changed) => {
  gitDirs.push(changed)
  return { ready: Promise.resolve(), close: async () => {} }
})

function init(folder: string) {
  execFileSync("git", ["init", "-q", "-b", "main", folder])
  execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first"])
}

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(done(), "the folder's repositories are kept")
}

/** Git processes a fresh read of the folder ran, as a peer read makes one for each call. */
async function read(folder: string) {
  statuses.length = 0
  const status = await new WorkspaceGit(git, folder).status()
  return { status, runs: statuses.splice(0) }
}

try {
  const one = join(scratch, "one")
  await mkdir(one)
  init(one)
  await writeFile(join(one, "a.txt"), "a\n")

  // Unkept, each read scans the repository again.
  assert.equal((await read(one)).runs.length, 1)
  assert.equal((await read(one)).runs.length, 1)

  files.keepGit(one)
  await until(() => files.keptRoots(one).length === 1)
  assert.equal((await read(one)).runs.length, 1, "the first read after the watch starts is a full one")
  const kept = await read(one)
  assert.equal(kept.runs.length, 0, "a second read with nothing heard runs no Git")
  assert.deepEqual(kept.status.files.map(file => file.path), ["a.txt"])

  await writeFile(join(one, "b.txt"), "b\n")
  watches[0]!.changed(["b.txt"])
  const heard = await read(one)
  assert.equal(heard.runs.length, 1, "a reported path is read again")
  assert.deepEqual(heard.status.files.map(file => file.path).sort(), ["a.txt", "b.txt"])
  assert.equal((await read(one)).runs.length, 0)

  // A commit moves only the Git folder: its markers' watch makes the next read a full one.
  execFileSync("git", ["-C", one, "add", "a.txt"])
  gitDirs[0]!()
  assert.deepEqual((await read(one)).status.files.find(file => file.path === "a.txt")?.staged, true)
  assert.equal((await read(one)).runs.length, 0)

  // The Files index of the same folder hears it through the same watch: one per folder, every listener told.
  const listed = async () => JSON.stringify(await files.index(one).folders([""]))
  assert.match(await listed(), /a\.txt/)
  assert.equal(watches.filter(heard => heard.root === one).length, 1, "the index and the kept Git share one watch")
  await writeFile(join(one, "c.txt"), "c\n")
  watches[0]!.changed(["c.txt"])
  for (let i = 0; i < 100 && !(await listed()).includes("c.txt"); i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.match(await listed(), /c\.txt/, "the index heard the shared watch")
  assert.ok((await read(one)).status.files.some(file => file.path === "c.txt"), "the kept Git heard it too")

  watches[0]!.dropped()
  assert.equal((await read(one)).runs.length, 1, "dropped events make the next read a full one")

  // A lost watch forgets the folder: reads scan again until the next read keeps it anew.
  watches[0]!.gone()
  assert.equal(watches[0]!.closed, true)
  assert.deepEqual(files.keptRoots(one), [])
  assert.equal((await read(one)).runs.length, 1)
  assert.equal((await read(one)).runs.length, 1)

  // A project folder of two repositories: both are kept, and a change in one rereads only that one.
  const project = join(scratch, "project")
  for (const name of ["app", "site"]) {
    await mkdir(join(project, name), { recursive: true })
    init(join(project, name))
  }
  files.keepGit(project)
  const watch = watches.at(-1)!
  await until(() => files.keptRoots(project).length === 2)
  assert.equal((await read(project)).runs.length, 2)
  assert.equal((await read(project)).runs.length, 0, "two kept repositories, nothing heard, no Git")
  await writeFile(join(project, "site", "page.html"), "<p>\n")
  watch.changed([join("site", "page.html")])
  const one_changed = await read(project)
  assert.deepEqual(one_changed.runs, [join(project, "site")], "only the repository the path is in is read again")
  assert.equal(one_changed.status.repositories?.find(row => row.root === join(project, "site"))?.changes, 1)

  files.close()
  assert.equal(watch.closed, true, "closing the host's files lets every watch go")
  assert.deepEqual(files.keptRoots(project), [])
  console.log("kept Git: repeated peer reads answered from the watched status")
} finally {
  files.close()
  await rm(scratch, { recursive: true, force: true })
}
