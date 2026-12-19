import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { WorktreeOrigins } from "@mako/host/threads/worktree-origins"
import { PROJECT_CHECKOUT_FILE } from "@mako/host/contracts/thread-worktrees"

/**
 * Which worktree a session's folder is in, against real repositories:
 * worktrees made by `git worktree add` where Claude, Codex and Cursor put
 * theirs, a submodule-style `.git` file, removal, and the memory two hosts
 * share.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-origins-")))
const repo = join(root, "app")
const other = join(root, "other")
const plain = join(root, "plain")
const memory = join(root, "home", ".mako", "worktree-origins.json")

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

function init(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, "init", "-q", "-b", "main")
  writeFileSync(join(dir, "a.txt"), "one\n")
  git(dir, "add", "a.txt")
  git(dir, "-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-q", "-m", "first")
}

try {
  init(repo)
  init(other)
  mkdirSync(join(repo, "web"))
  mkdirSync(plain)
  const claude = join(repo, ".claude", "worktrees", "fix-login")
  const codex = join(root, "home", ".codex", "worktrees", "a1b2", "app")
  const cursor = join(root, "home", ".cursor", "worktrees", "other", "tidy")
  git(repo, "worktree", "add", "-q", "-b", "worktree-fix-login", claude)
  git(repo, "worktree", "add", "-q", "--detach", codex)
  git(other, "worktree", "add", "-q", "-b", "tidy", cursor)
  mkdirSync(join(claude, "web"))

  const origins = new WorktreeOrigins(memory)
  assert.equal(origins.of(repo), undefined, "a main checkout is no worktree")
  assert.equal(origins.of(join(repo, "web")), undefined, "nor is a folder inside it")
  assert.equal(origins.of(plain), undefined, "nor a folder in no repository")
  assert.deepEqual(origins.of(claude), { path: claude, repoRoot: repo }, "Claude's worktree, inside the repository")
  assert.deepEqual(origins.of(join(claude, "web")), { path: claude, repoRoot: repo }, "a folder inside a worktree names the worktree")
  assert.deepEqual(origins.of(codex), { path: codex, repoRoot: repo }, "Codex's detached worktree, outside the repository")
  assert.deepEqual(origins.of(cursor), { path: cursor, repoRoot: other }, "Cursor's, of another repository")
  if (root.startsWith("/private/")) {
    const spelled = codex.slice("/private".length)
    assert.deepEqual(origins.of(spelled), { path: spelled, repoRoot: repo.slice("/private".length) },
      "asked without /private, the worktree and its repository are named that way too")
  }

  const submodule = join(root, "vendored")
  mkdirSync(join(submodule), { recursive: true })
  mkdirSync(join(repo, ".git", "modules", "vendored"), { recursive: true })
  writeFileSync(join(submodule, ".git"), `gitdir: ${join(repo, ".git", "modules", "vendored")}\n`)
  assert.equal(origins.of(submodule), undefined, "a submodule's .git file points without a commondir, so it's no worktree")

  // A Thread's checkout of a project folder holding several repositories is filed under the project, marked as no worktree.
  const suite = join(root, "suite")
  mkdirSync(suite)
  const mirror = join(root, "home", ".mako", "worktrees", "suite-1", "rename")
  mkdirSync(mirror, { recursive: true })
  writeFileSync(join(mirror, PROJECT_CHECKOUT_FILE), JSON.stringify({ project: suite }))
  git(repo, "worktree", "add", "-q", "-b", "mako/rename", join(mirror, "app"))
  assert.deepEqual(origins.of(mirror), { path: mirror, repoRoot: suite, mirrors: true }, "the checkout itself mirrors the project")
  assert.deepEqual(origins.of(join(mirror, "app")), { path: join(mirror, "app"), repoRoot: repo }, "a repository's worktree inside it is a worktree of its own")
  await origins.flush()
  rmSync(mirror, { recursive: true, force: true })
  git(repo, "worktree", "prune")
  assert.deepEqual(new WorktreeOrigins(memory).of(mirror), { path: mirror, repoRoot: suite, mirrors: true }, "and stays filed there once removed")
  assert.equal(new WorktreeOrigins(memory).projectFolderOfRemoved(mirror), suite, "a new Session for its folder starts in the project")
  assert.equal(new WorktreeOrigins(memory).projectFolderOfRemoved(join(mirror, "gone")), undefined, "unless that folder isn't in the project")
  assert.equal(origins.projectFolderOfRemoved(suite), undefined, "a folder that's there stays as it is")

  // A checkout made from another Thread's checkout (a Fin's from its Apex's) names that one, as builds before this
  // wrote it; it's filed under the project that one is of, however many back, not under a checkout.
  const made = (name: string, from: string) => {
    const path = join(root, "home", ".mako", "worktrees", name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, PROJECT_CHECKOUT_FILE), JSON.stringify({ project: from }))
    return path
  }
  const apex = made("suite-1/apex", suite)
  const fin = made("apex-2/fin", apex)
  const finOfFin = made("fin-3/fin-of-fin", fin)
  mkdirSync(join(finOfFin, "notes"))
  assert.deepEqual(origins.of(fin), { path: fin, repoRoot: suite, mirrors: true }, "a checkout made from a checkout mirrors the project")
  assert.deepEqual(origins.of(join(finOfFin, "notes")), { path: finOfFin, repoRoot: suite, mirrors: true }, "three deep")
  assert.equal(origins.projectFolder(join(finOfFin, "notes")), join(suite, "notes"), "the same folder of the project")
  assert.equal(origins.projectFolder(suite), undefined, "a project is in no worktree")
  git(repo, "worktree", "add", "-q", "-b", "mako/fin", join(fin, "app"))
  assert.deepEqual(origins.of(join(fin, "app")), { path: join(fin, "app"), repoRoot: repo }, "a repository's worktree inside one is still its own repository's")
  const left = made("loop-1/left", join(root, "home", ".mako", "worktrees", "loop-2", "right"))
  const right = made("loop-2/right", left)
  assert.deepEqual(origins.of(left), { path: left, repoRoot: right, mirrors: true }, "checkouts that name each other are each left as written")
  assert.deepEqual(origins.of(right), { path: right, repoRoot: left, mirrors: true })
  // The checkout between is removed first, as an Apex's is while its Fins' stay: the file still says what it mirrored.
  await origins.flush()
  assert.deepEqual(z.object({ worktrees: z.record(z.string(), z.object({ repoRoot: z.string() })) }).parse(JSON.parse(readFileSync(memory, "utf8"))).worktrees[fin], { repoRoot: apex },
    "the file keeps what each was made from, as every build reads it")
  rmSync(apex, { recursive: true, force: true })
  const later = new WorktreeOrigins(memory)
  assert.deepEqual(later.of(fin), { path: fin, repoRoot: suite, mirrors: true }, "a checkout whose own is gone is filed by what hosts remember of that one")
  assert.deepEqual(later.of(finOfFin), { path: finOfFin, repoRoot: suite, mirrors: true })
  git(repo, "worktree", "remove", "--force", join(fin, "app"))
  rmSync(fin, { recursive: true, force: true })
  rmSync(finOfFin, { recursive: true, force: true })
  const gone = new WorktreeOrigins(memory)
  assert.deepEqual(gone.of(join(finOfFin, "notes")), { path: finOfFin, repoRoot: suite, mirrors: true }, "and with every one of them gone, from the file alone")
  assert.deepEqual(gone.of(join(fin, "app", "web")), { path: join(fin, "app"), repoRoot: repo }, "the removed member still takes precedence over its enclosing project")
  const windowsFile = join(root, "windows.json")
  const drive = process.platform === "win32" ? join(root, "Removed") : "C:\\checkouts\\Removed"
  writeFileSync(windowsFile, JSON.stringify({ worktrees: { [drive]: { repoRoot: repo, seenAt: Date.now() } } }))
  const windows = new WorktreeOrigins(windowsFile)
  assert.deepEqual(windows.of(drive + "\\src\\child"), { path: drive, repoRoot: repo })
  assert.equal(windows.projectFolder(drive.toLowerCase().replaceAll("\\", "/") + "/Web"), repo + "/Web")
  assert.equal(windows.of(drive + "-sibling\\src"), undefined)
  if (process.platform !== "win32") assert.equal(windows.of("D" + drive.slice(1) + "\\src"), undefined)
  if (process.platform !== "win32") {
    // Windows gives some folders in their extended spelling (`\\?\C:\…`), and a file from before kept those beside
    // their plain one. Read as one entry, its newest sighting, answered in either spelling and written back once; a name
    // Win32 reads differently with the prefix keeps it.
    const twice = join(root, "twice.json")
    const app = "C:\\checkouts\\app"
    const odd = "\\\\?\\C:\\checkouts\\trailing."
    writeFileSync(twice, JSON.stringify({ worktrees: {
      [drive]: { repoRoot: repo, seenAt: 1 },
      [`\\\\?\\${drive}`]: { repoRoot: `\\\\?\\${app}`, seenAt: 2 },
      [odd]: { repoRoot: app, seenAt: 3 },
    } }))
    const both = new WorktreeOrigins(twice)
    assert.deepEqual(both.of(`\\\\?\\${drive}\\src`), { path: drive, repoRoot: app })
    assert.deepEqual(both.of(`${drive}\\src`), { path: drive, repoRoot: app })
    both.of(claude)
    await both.flush()
    const written = z.object({ worktrees: z.record(z.string(), z.object({ repoRoot: z.string(), seenAt: z.number() })) }).parse(JSON.parse(readFileSync(twice, "utf8"))).worktrees
    assert.deepEqual(Object.keys(written).filter((path) => path.startsWith("\\\\?\\")), [odd], "one spelling of each folder")
    assert.deepEqual(written[drive], { repoRoot: app, seenAt: 2 })
  }
  mkdirSync(join(suite, "notes"))
  assert.equal(gone.projectFolderOfRemoved(join(finOfFin, "notes")), join(suite, "notes"), "a new Session for its folder starts in the project, not in a checkout that's gone")
  rmSync(join(suite, "notes"), { recursive: true })

  // Every folder a catalog could hold, twice: the first pass reads the disk, the second only memory.
  const folders = Array.from({ length: 400 }, (_, index) => join([repo, claude, codex, plain][index % 4] ?? repo, `deep/${index}`))
  for (const folder of folders) mkdirSync(folder, { recursive: true })
  const fresh = new WorktreeOrigins(join(root, "unused.json"))
  let started = performance.now()
  for (const folder of folders) fresh.of(folder)
  const cold = performance.now() - started
  started = performance.now()
  for (const folder of folders) fresh.of(folder)
  const warm = performance.now() - started
  assert.deepEqual(fresh.of(join(codex, "deep/2")), { path: codex, repoRoot: repo })

  await origins.flush()
  git(repo, "worktree", "remove", "--force", codex)
  git(repo, "worktree", "remove", "--force", claude)
  assert.deepEqual(origins.of(codex), { path: codex, repoRoot: repo }, "a worktree removed while the host runs keeps its sessions under the project")
  const restarted = new WorktreeOrigins(memory)
  assert.deepEqual(restarted.of(codex), { path: codex, repoRoot: repo }, "and after a restart, from the remembered file")
  assert.deepEqual(restarted.of(join(codex, "web")), { path: codex, repoRoot: repo }, "so does a folder that was inside it")
  assert.equal(restarted.projectFolderOfRemoved(codex), repo, "and a new Session for it starts in the repository")
  if (root.startsWith("/private/")) {
    // Hosts remember whichever spelling they saw; a recalled worktree is named the way it's asked about.
    const unprivate = (path: string) => path.slice("/private".length)
    const recall = (spelling: string, asked: string) => {
      const file = join(root, `recall-${randomUUID()}.json`)
      writeFileSync(file, JSON.stringify({ worktrees: { [spelling === "private" ? codex : unprivate(codex)]: { repoRoot: spelling === "private" ? repo : unprivate(repo), seenAt: Date.now() } } }))
      return new WorktreeOrigins(file).of(asked)
    }
    assert.deepEqual(recall("plain", codex), { path: codex, repoRoot: repo }, "remembered without /private, asked with it")
    assert.deepEqual(recall("private", unprivate(codex)), { path: unprivate(codex), repoRoot: unprivate(repo) }, "remembered with /private, asked without it")
  }
  const neverSeen = new WorktreeOrigins(join(root, "empty.json"))
  assert.deepEqual(neverSeen.of(join(repo, ".claude", "worktrees", "gone", "web")), { path: join(repo, ".claude", "worktrees", "gone"), repoRoot: repo },
    "a Claude worktree removed before any host saw it is named by its path")
  assert.equal(neverSeen.of(join(root, "home", ".codex", "worktrees", "ffff", "app")), undefined, "a removed Codex worktree nobody saw stays unknown")

  // Hosts that each found a worktree and save at the same moment keep them all.
  const SavedSchema = z.object({ worktrees: z.record(z.string(), z.object({ repoRoot: z.string() })) })
  const second = join(root, "second")
  git(other, "worktree", "add", "-q", "-b", "second", second)
  const hostA = new WorktreeOrigins(memory)
  const hostB = new WorktreeOrigins(memory)
  hostA.of(cursor)
  hostB.of(second)
  await Promise.all([hostA.flush(), hostB.flush()])
  const saved = SavedSchema.parse(JSON.parse(readFileSync(memory, "utf8")))
  assert.equal(saved.worktrees[cursor]?.repoRoot, other, "the first host's worktree")
  assert.equal(saved.worktrees[second]?.repoRoot, other, "the second host's, merged rather than overwritten")
  assert.equal(saved.worktrees[codex]?.repoRoot, repo, "and the one removed earlier")
  const together = join(root, "together.json")
  const theirs = Array.from({ length: 6 }, (_, index) => join(root, `together-${index}`))
  for (const worktree of theirs) git(other, "worktree", "add", "-q", "--detach", worktree)
  const hosts = theirs.map((worktree) => {
    const host = new WorktreeOrigins(together)
    host.of(worktree)
    return host
  })
  await Promise.all(hosts.map((host) => host.flush()))
  const savedTogether = SavedSchema.parse(JSON.parse(readFileSync(together, "utf8"))).worktrees
  assert.deepEqual(theirs.filter((worktree) => !savedTogether[worktree]), [], "six hosts saving at once keep every host's worktree")
  assert.equal(existsSync(`${memory}.lock`) || existsSync(`${together}.lock`), false, "no save leaves its lock behind")

  // A host that died mid-save doesn't stop the others saving.
  const third = join(root, "third")
  git(other, "worktree", "add", "-q", "-b", "third", third)
  writeFileSync(`${memory}.lock`, "")
  const died = new Date(Date.now() - 60_000)
  utimesSync(`${memory}.lock`, died, died)
  const hostC = new WorktreeOrigins(memory)
  hostC.of(third)
  await hostC.flush()
  assert.equal(SavedSchema.parse(JSON.parse(readFileSync(memory, "utf8"))).worktrees[third]?.repoRoot, other, "saved past a lock left by a host that died")

  // Shared with other builds: what a newer Mako added to a sighting or beside them survives this build's save, and a newer Mako's format isn't rewritten.
  const shared = JSON.parse(readFileSync(memory, "utf8"))
  shared.addedByNewerMako = { kept: true }
  shared.worktrees[third] = { ...shared.worktrees[third], branch: "third" }
  shared.worktrees["/elsewhere/kept"] = { repoRoot: "/elsewhere", seenAt: "a newer shape" }
  writeFileSync(memory, JSON.stringify(shared))
  const fourth = join(root, "fourth")
  git(other, "worktree", "add", "-q", "-b", "fourth", fourth)
  const hostD = new WorktreeOrigins(memory)
  hostD.of(fourth)
  hostD.of(third)
  await hostD.flush()
  const merged = JSON.parse(readFileSync(memory, "utf8"))
  assert.deepEqual(merged.addedByNewerMako, { kept: true }, "a field beside the sightings survives")
  assert.equal(merged.worktrees[third].branch, "third", "so does one inside a sighting this build rewrote")
  assert.deepEqual(merged.worktrees["/elsewhere/kept"], { repoRoot: "/elsewhere", seenAt: "a newer shape" }, "and a sighting this build can't read")
  assert.equal(merged.worktrees[fourth]?.repoRoot, other, "beside what this build saw")
  const newerFile = JSON.stringify({ version: 2, sightings: [{ path: third }] })
  writeFileSync(memory, newerFile)
  const fifth = join(root, "fifth")
  git(other, "worktree", "add", "-q", "-b", "fifth", fifth)
  const hostE = new WorktreeOrigins(memory)
  assert.deepEqual(hostE.of(fifth), { path: fifth, repoRoot: other }, "a host beside a newer Mako's file still finds worktrees")
  await hostE.flush()
  assert.equal(readFileSync(memory, "utf8"), newerFile, "and leaves that file to it")

  writeFileSync(memory, "{\"worktrees\": {\"torn")
  assert.equal(new WorktreeOrigins(memory).of(join(root, "home", ".codex", "worktrees", "a1b2", "app", "x")), undefined,
    "a torn file starts the memory over without failing")

  console.log("worktree origins: main checkout, subfolder, no repository, Claude/Codex/Cursor worktrees, a project checkout of several repositories (and after removal), /private spelling, submodule, removed while running, after restart, recalled in the asked spelling, removed unseen, hosts saving at once, a dead host's lock, a newer Mako's fields and format, torn file")
  console.log(`${folders.length} folders: ${cold.toFixed(1)} ms first, ${warm.toFixed(2)} ms again`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
