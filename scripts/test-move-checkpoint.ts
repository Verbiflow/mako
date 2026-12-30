import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { Git } from "@mako/git"
import { applyMoveCheckpoint, captureMoveCheckpoint, MoveCheckpointError, createMoveWorktree, prepareMoveCheckpoint, verifyMoveCheckpoint } from "@mako/host/workspaces/move-checkpoint"
import { eachEntry } from "@mako/host/workspaces/shared-names"

/**
 * A checkout carried to another computer (`move-checkpoint.ts`), on real repositories: a Mac's checkout with commits
 * the remote lacks, staged and unstaged edits to one file, a staged and an unstaged deletion, a rename, an untracked
 * file, an executable bit, a symlink and a binary file, and an ignored file that must stay behind. A partial clone of
 * the remote takes the checkpoint and reads back the same: HEAD, the branch, the index, every file and its mode.
 * Capture writes nothing into the checkout's repository and makes the same bundle twice; a detached HEAD, a clone
 * missing the base, conflicts and a bundle past the limit each say so. A repository whose names this disk takes for one
 * leaves and comes back as Git has it here, and a tree of any size is read to its end.
 */
const root = await mkdtemp(join(tmpdir(), "mako-move-checkpoint-"))
const git = new class extends Git {
  before?: (options: Parameters<Git["run"]>[0]) => Promise<void>
  override async run(options: Parameters<Git["run"]>[0]) {
    await this.before?.(options)
    return super.run(options)
  }
}()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()

/** Every file Git doesn't ignore, with its mode and bytes, and the index and HEAD, as one comparable value. */
type Reading = { files: Record<string, string>; head: string; branch: string; index: string; status: string }
async function reading(checkout: string): Promise<Reading> {
  const files: Record<string, string> = {}
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const name = relative(checkout, path)
      if (name === ".git") continue
      if (entry.isDirectory()) await walk(path)
      else if (entry.isSymbolicLink()) files[name] = `link:${await readlink(path)}`
      else files[name] = `${((await stat(path)).mode & 0o111) ? "x" : "-"}:${(await readFile(path)).toString("base64")}`
    }
  }
  await walk(checkout)
  for (const name of sh(checkout, "ls-files", "--others", "--ignored", "--exclude-standard").split("\n").filter(Boolean)) delete files[name]
  return {
    files,
    head: sh(checkout, "rev-parse", "HEAD"),
    branch: sh(checkout, "rev-parse", "--abbrev-ref", "HEAD"),
    index: sh(checkout, "ls-files", "--stage"),
    status: sh(checkout, "status", "--porcelain=v1", "--untracked-files=all"),
  }
}

try {
  // The remote, and the Mac's checkout of it.
  const remote = join(root, "remote.git")
  sh(root, "init", "--bare", "--quiet", remote)
  sh(remote, "config", "uploadpack.allowFilter", "true")
  const mac = join(root, "mac")
  sh(root, "clone", "--quiet", remote, mac)
  await writeFile(join(mac, ".gitignore"), "ignored.env\nbuild/\n")
  await writeFile(join(mac, "a.txt"), "one\ntwo\nthree\n")
  await writeFile(join(mac, "gone-staged.txt"), "x\n")
  await writeFile(join(mac, "gone-unstaged.txt"), "y\n")
  await writeFile(join(mac, "renamed-from.txt"), "moving\n")
  await writeFile(join(mac, "run.sh"), "#!/bin/sh\necho hi\n")
  sh(mac, "add", ".")
  sh(mac, "commit", "--quiet", "-m", "base")
  sh(mac, "push", "--quiet", "origin", "main")

  // The Thread's branch: two commits the remote doesn't have, then work in progress of every kind.
  sh(mac, "checkout", "--quiet", "-b", "mako/thread")
  await writeFile(join(mac, "b.txt"), "local commit\n")
  sh(mac, "add", "b.txt")
  sh(mac, "commit", "--quiet", "-m", "local one")
  await writeFile(join(mac, "b.txt"), "local commit, again\n")
  sh(mac, "commit", "--quiet", "-am", "local two")
  await writeFile(join(mac, "a.txt"), "one\nTWO staged\nthree\n")
  sh(mac, "add", "a.txt")
  await writeFile(join(mac, "a.txt"), "one\nTWO staged\nthree, then edited\n")
  sh(mac, "rm", "--quiet", "gone-staged.txt")
  await rm(join(mac, "gone-unstaged.txt"))
  sh(mac, "mv", "renamed-from.txt", "renamed-to.txt")
  await chmod(join(mac, "run.sh"), 0o644)
  await symlink("a.txt", join(mac, "link-to-a"))
  await writeFile(join(mac, "image.bin"), Buffer.from([0, 255, 1, 254, 0, 0, 7]))
  await mkdir(join(mac, "new-dir"))
  await writeFile(join(mac, "new-dir", "untracked.txt"), "untracked\n")
  await writeFile(join(mac, "ignored.env"), "SECRET=never-carried\n")
  await mkdir(join(mac, "build"))
  await writeFile(join(mac, "build", "out.o"), "build output\n")

  const objectsBefore = sh(mac, "count-objects", "-v")
  const refsBefore = sh(mac, "for-each-ref")
  // Read first: its `git status` may refresh the index's stat data (files changed within the second it was written),
  // which is Git's write, not capture's.
  const macReading = await reading(mac)
  const indexBefore = await readFile(join(mac, ".git", "index"))

  const out = await mkdtemp(join(root, "out-"))
  const { checkpoint, file } = await captureMoveCheckpoint(git, mac, out)
  assert.equal(checkpoint.branch, "mako/thread")
  assert.equal(sh(mac, "count-objects", "-v"), objectsBefore, "capture adds no objects to the checkout's repository")
  assert.equal(sh(mac, "for-each-ref"), refsBefore, "nor refs")
  assert.deepEqual(await readFile(join(mac, ".git", "index")), indexBefore, "nor touches its index")
  assert.deepEqual(await reading(mac), macReading, "nor its files")
  assert.ok(!sh(root, "bundle", "list-heads", file).includes("main"), "only Mako's three refs")
  const bundleText = await readFile(file, "latin1")
  assert.ok(!bundleText.includes("never-carried"), "an ignored file stays behind")

  const again = await mkdtemp(join(root, "out-"))
  assert.equal((await captureMoveCheckpoint(git, mac, again)).checkpoint.sha256, checkpoint.sha256, "the same checkout, the same bundle")

  // The machine: a partial clone of the remote, then the checkpoint.
  const machine = join(root, "machine", "Users", "someone", "project")
  await mkdir(join(machine, ".."), { recursive: true })
  sh(root, "clone", "--quiet", "--filter=blob:none", `file://${remote}`, machine)
  await applyMoveCheckpoint(git, machine, file, checkpoint)
  const arrived = await reading(machine)
  assert.deepEqual(arrived, macReading, "the clone reads as the Mac's checkout")
  assert.equal(sh(machine, "for-each-ref", "refs/mako"), "", "no Mako refs left behind")
  await verifyMoveCheckpoint(git, machine, checkpoint)
  // The Thread's branch, new on the machine, tracks the remote's default as the Mac's does: its two commits are commits
  // not yet pushed there, with their messages, not only files.
  assert.equal(sh(machine, "rev-parse", "--abbrev-ref", "mako/thread@{upstream}"), "origin/main")
  assert.equal(sh(machine, "rev-list", "--count", "origin/main..HEAD"), "2", "two commits ahead")
  assert.equal(sh(machine, "log", "-1", "--format=%s", "HEAD"), "local two")

  // Something changes after arrival: it no longer reads as the checkpoint.
  await writeFile(join(machine, "a.txt"), "changed on the machine\n")
  await assert.rejects(verifyMoveCheckpoint(git, machine, checkpoint), { name: "MoveCheckpointError", kind: "mismatch", message: /the files/ })

  // The way back: the machine goes on (a commit, a staged file, an untracked file made and one removed) on top of a
  // remote that moved meanwhile, and its checkout replaces the Mac's own, which is kept first and can be put back.
  {
    const other = join(root, "other")
    sh(root, "clone", "--quiet", remote, other)
    await writeFile(join(other, "upstream.txt"), "pushed by someone else\n")
    sh(other, "add", "upstream.txt")
    sh(other, "commit", "--quiet", "-m", "upstream")
    sh(other, "push", "--quiet", "origin", "main")
    sh(machine, "fetch", "--quiet", "origin")
    // Its branch takes the remote's new commit, which the Mac has never fetched.
    sh(machine, "stash", "--quiet", "--include-untracked")
    sh(machine, "merge", "--quiet", "--no-edit", "origin/main")
    sh(machine, "stash", "pop", "--quiet", "--index")
    await writeFile(join(machine, "cloud.txt"), "committed in the cloud\n")
    sh(machine, "add", "cloud.txt")
    sh(machine, "commit", "--quiet", "-m", "cloud commit")
    await writeFile(join(machine, "staged-in-cloud.txt"), "staged\n")
    sh(machine, "add", "staged-in-cloud.txt")
    await rm(join(machine, "new-dir"), { recursive: true })
    await writeFile(join(machine, "cloud-untracked.txt"), "left untracked\n")
    const cloudReading = await reading(machine)
    const backOut = await mkdtemp(join(root, "out-"))
    const back = await captureMoveCheckpoint(git, machine, backOut)

    const keptOut = await mkdtemp(join(root, "out-"))
    const kept = await captureMoveCheckpoint(git, mac, keptOut)
    // A plain apply refuses the Mac's checkout: its base is newer than anything the Mac has fetched.
    await assert.rejects(applyMoveCheckpoint(git, mac, back.file, back.checkpoint), { kind: "missing-base" })
    await applyMoveCheckpoint(git, mac, back.file, back.checkpoint, { replace: true })
    assert.deepEqual(await reading(mac), cloudReading, "the Mac's worktree reads as the machine's: the commit, what's staged, the untracked file made and the one removed")
    assert.equal(await readFile(join(mac, "ignored.env"), "utf8"), "SECRET=never-carried\n", "ignored files on the Mac stay")
    assert.equal(sh(mac, "for-each-ref", "refs/mako"), "", "no Mako refs left behind")
    // And put back as it was, from the copy kept first.
    await applyMoveCheckpoint(git, mac, kept.file, kept.checkpoint, { replace: true })
    assert.deepEqual(await reading(mac), macReading, "the Mac's own checkout, exactly as kept")
  }

  // An ignored file is invisible to both departure checks. Even a HEAD or index path
  // absent from the final worktree must not take ownership of it.
  for (const change of ["rules", "tracked", "head", "index", "work", "directory", "parent", "link", "cold", "late", "control"]) {
    const dest = await mkdtemp(join(root, "local-"))
    sh(dest, "init", "--quiet")
    await writeFile(join(dest, ".gitignore"), "local.txt\nbuild/\n")
    await writeFile(join(dest, "main.txt"), "base")
    sh(dest, "add", ".")
    sh(dest, "commit", "-qm", "base")
    const source = await mkdtemp(join(root, "source-"))
    sh(root, "clone", "--quiet", dest, source)
    const before = await captureMoveCheckpoint(git, dest, await mkdtemp(join(root, "before-")))
    const local = join(dest, "local.txt")
    const nested = join(dest, "build", "nested", "file.txt")
    if (change === "link") await symlink("main.txt", local)
    else if (change !== "cold" && change !== "late") await writeFile(local, "independent-local")
    if (change === "directory") {
      await mkdir(join(dest, "build", "nested"), { recursive: true })
      await writeFile(nested, "independent-local")
    }
    await writeFile(join(source, "main.txt"), "incoming")
    if (change === "rules") sh(source, "rm", "-q", ".gitignore")
    if (["tracked", "head", "index", "cold", "late"].includes(change)) {
      await writeFile(join(source, "local.txt"), "incoming")
      if (change === "tracked" || change === "head") sh(source, "add", "-f", "local.txt")
    }
    if (change === "directory") await writeFile(join(source, "build"), "incoming")
    if (change === "parent" || change === "link") {
      await mkdir(join(source, "local.txt"))
      await writeFile(join(source, "local.txt", "child"), "incoming")
      sh(source, "add", "-f", "local.txt/child")
    }
    sh(source, "commit", "-qam", "incoming")
    if (change === "head") sh(source, "rm", "-q", "local.txt")
    if (change === "index") {
      sh(source, "add", "-f", "local.txt")
      await rm(join(source, "local.txt"))
    }
    const ignored = ["cold", "late", "work"].includes(change) ? ["local.txt"] : []
    if (change === "work") await writeFile(join(source, "local.txt"), "incoming")
    const incoming = await captureMoveCheckpoint(git, source, again, undefined, undefined, undefined, ignored)
    const verify = () => captureMoveCheckpoint(git, dest, out, undefined, undefined, { ...before, verifyOnly: true })
    const original = await reading(dest)
    const replace = async () => {
      await verify()
      const apply = await prepareMoveCheckpoint(git, dest, incoming.file, incoming.checkpoint, { replace: change !== "cold" })
      if (change === "late") await writeFile(local, "independent-local")
      await verify()
      await apply()
    }
    if (change === "cold" || change === "control") {
      await replace()
      assert.equal(await readFile(join(dest, "main.txt"), "utf8"), "incoming")
      assert.equal(await readFile(local, "utf8"), change === "cold" ? "incoming" : "independent-local")
    } else {
      await assert.rejects(replace(), { kind: "mismatch", message: /local files/ }, change)
      assert.deepEqual(await reading(dest), original, change)
      if (change === "link") assert.equal(await readlink(local), "main.txt")
      else assert.equal(await readFile(local, "utf8"), "independent-local", change)
      if (change === "directory") assert.equal(await readFile(nested, "utf8"), "independent-local")
    }
  }

  // Only the staging area changes. A successful git add must survive. A writer
  // after the last comparison must see Git's own lock until the new index is live.
  for (const race of ["before-lock", "publication"]) {
    const dest = await mkdtemp(join(root, "stage-"))
    sh(root, "clone", "--quiet", remote, dest)
    const before = await captureMoveCheckpoint(git, dest, again)
    const apply = await prepareMoveCheckpoint(git, dest, file, checkpoint, { replace: true, before })
    const path = join(dest, ".gitignore")
    const original = await readFile(path)
    let attempted = false
    git.before = async ({ cwd, args, env }) => {
      if (cwd !== dest) return
      const preparing = args.includes("read-tree") && args.includes("--reset")
      if (preparing) assert.ok(env?.GIT_INDEX_FILE, "no unconditional real-index reset")
      const publishing = args.includes("symbolic-ref") && args.includes("refs/heads/mako/thread")
      if (attempted || !(race === "before-lock" ? preparing : publishing)) return
      attempted = true
      await writeFile(path, "staged only")
      const result = spawnSync("git", ["add", ".gitignore"], { cwd: dest, encoding: "utf8" })
      await writeFile(path, original)
      if (race === "before-lock") assert.equal(result.status, 0)
      else {
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /index\.lock/)
      }
    }
    if (race === "before-lock") {
      await assert.rejects(apply(), { kind: "mismatch", message: /staging area/ })
      assert.equal(sh(dest, "show", ":.gitignore"), "staged only")
      assert.equal(sh(dest, "rev-parse", "HEAD"), before.checkpoint.head)
      assert.equal(await readFile(join(dest, "a.txt"), "utf8"), "one\ntwo\nthree\n")
    } else {
      await apply()
      assert.deepEqual(await reading(dest), macReading)
    }
    git.before = undefined
    assert.ok(attempted)
    sh(dest, "add", ".gitignore")
    assert.equal(sh(dest, "show", ":.gitignore"), original.toString().trim(), "lock released")
  }

  // A writer can beat the last inspection. Git must still refuse instead of
  // forcing the incoming checkout over a new file.
  {
    const dest = await mkdtemp(join(root, "racing-"))
    sh(root, "clone", "--quiet", remote, dest)
    const path = join(dest, "b.txt")
    await writeFile(join(dest, ".git", "info", "exclude"), "b.txt\n")
    const apply = await prepareMoveCheckpoint(git, dest, file, checkpoint, { replace: true })
    git.before = async ({ args }) => { if (args.includes("checkout")) await writeFile(path, "independent") }
    await assert.rejects(apply())
    git.before = undefined
    assert.equal(await readFile(path, "utf8"), "independent")
    assert.equal(sh(dest, "rev-parse", "--abbrev-ref", "HEAD"), "main")
    assert.equal(await readFile(join(dest, "a.txt"), "utf8"), "one\ntwo\nthree\n")
  }

  // A device rule changes after preparation. A file that just became visible
  // must not join the set of old files that the replacement can remove.
  {
    const dest = await mkdtemp(join(root, "rule-"))
    sh(root, "clone", "--quiet", remote, dest)
    const rule = join(dest, ".git", "info", "exclude")
    await writeFile(rule, "local.txt\n")
    await writeFile(join(dest, "local.txt"), "independent")
    const apply = await prepareMoveCheckpoint(git, dest, file, checkpoint, { replace: true })
    await writeFile(rule, "")
    await assert.rejects(apply(), { kind: "mismatch", message: /checkout changed/ })
    assert.equal(await readFile(join(dest, "local.txt"), "utf8"), "independent")
    assert.equal(sh(dest, "rev-parse", "--abbrev-ref", "HEAD"), "main")
  }

  // A checkout in a Windows folder refuses a tree its disk can't hold, naming the file, before anything is written. A
  // folder of that name stands in for one: Git and Node take it as any other here.
  {
    const windows = await mkdtemp(join(root, "windows-"))
    process.chdir(windows)
    const dest = "C:\\app"
    sh(windows, "clone", "--quiet", remote, dest)
    const before = await reading(dest)
    const main = sh(dest, "rev-parse", "HEAD")
    /** `work` with these files more, as a machine's checkpoint brings them: made in the index alone, which any disk holds. */
    const incoming = async (staged: readonly string[], names: readonly string[]) => {
      const machine = join(await mkdtemp(join(root, "machine-")), "app")
      sh(root, "clone", "--quiet", remote, machine)
      const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: machine, input: "one\n", encoding: "utf8" }).trim()
      const commit = (paths: readonly string[]) => {
        sh(machine, "read-tree", main)
        for (const path of paths) sh(machine, "-c", "core.protectNTFS=false", "-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", `100644,${blob},${path}`)
        return sh(machine, "commit-tree", sh(machine, "write-tree"), "-p", main, "-m", "x")
      }
      const index = commit(staged)
      const work = commit(names)
      sh(machine, "update-ref", "refs/mako/index", index)
      sh(machine, "update-ref", "refs/mako/work", work)
      const bundle = join(machine, "..", "incoming.bundle")
      sh(machine, "bundle", "create", "--quiet", bundle, "refs/mako/index", "refs/mako/work", `^${main}`)
      const bytes = await readFile(bundle)
      return { file: bundle, checkpoint: { version: 1 as const, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, head: main, index, work, branch: "main" } }
    }
    for (const [names, words, paths] of [
      [["docs/README", "docs/Readme"], /both docs\/README and docs\/Readme.*differ only by case/],
      [["Größe/a", "größe/b"], /both Größe and größe/, ["Größe", "größe"]],
      [["src/aux.ts"], /"aux\.ts" \(src\/aux\.ts\)/],
      [["NUL"], /"NUL"/],
      [["dir./a"], /"dir\." \(dir\.\)/, ["dir."]],
      [["end "], /"end "/],
      [["a:b"], /"a:b"/],
      [["back\\slash"], /back/],
      [["n".repeat(256)], /can't hold a file/],
    ] as const) for (const [staged, work] of [[[], names], [names, names], [names, []]] as const) {
      const { file, checkpoint } = await incoming(staged, work)
      await assert.rejects(prepareMoveCheckpoint(git, dest, file, checkpoint, { replace: true }), { kind: "mismatch", message: words, fix: { kind: "rename", there: paths ?? names } }, `${names.join(", ")}: refused wherever it's held, staged or on disk`)
      assert.deepEqual(await reading(dest), before, "nothing written")
    }
    // What Windows does hold: a long name of its own letters, one that only starts as a reserved one does, a submodule.
    const { file, checkpoint } = await incoming([], ["名".repeat(120), "auxiliary.ts", ".hidden"])
    // Two files on Windows, though not on a Mac, so it's only prepared.
    const letters = await incoming([], ["Straße", "STRASSE", "ı", "I"])
    await prepareMoveCheckpoint(git, dest, letters.file, letters.checkpoint, { replace: true })
    // Off Windows this folder's name reads as a relative one, which Git takes from the checkout it's in.
    git.before = async ({ env }) => { if (env?.GIT_WORK_TREE === dest) Object.assign(env, { GIT_WORK_TREE: join(windows, dest) }) }
    await applyMoveCheckpoint(git, dest, file, checkpoint, { replace: true })
    git.before = undefined
    assert.equal(await readFile(join(dest, "auxiliary.ts"), "utf8"), "one\n")
    // A name it lives with already lets that very name in, staged here or only a file, and no other.
    git.before = async ({ env }) => { if (env?.GIT_WORK_TREE === dest) Object.assign(env, { GIT_WORK_TREE: join(windows, dest) }) }
    const [aux, con] = [await incoming([], ["aux.ts"]), await incoming([], ["con.ts"])]
    for (const [held, hold] of [
      ["staged", () => { sh(dest, "update-index", "--add", "--cacheinfo", `100644,${sh(dest, "rev-parse", "HEAD:a.txt")},aux.ts`) }],
      ["a file", async () => { sh(dest, "rm", "--quiet", "--cached", "--ignore-unmatch", "aux.ts"); await writeFile(join(dest, "aux.ts"), "mine\n") }],
    ] as const) {
      await hold()
      await prepareMoveCheckpoint(git, dest, aux.file, aux.checkpoint, { replace: true })
      await assert.rejects(prepareMoveCheckpoint(git, dest, con.file, con.checkpoint, { replace: true }), { message: /"con\.ts"/, fix: { kind: "rename", there: ["con.ts"] } }, held)
    }
    git.before = undefined
    process.chdir(root)
  }

  // A repository can hold names this disk takes for one, `A.txt` and `a.txt`: Git keeps both in its index and the last it
  // wrote on disk, and a checkout lives with that. So it leaves as its commit has it, and takes back whatever the cloud
  // did to either, or to a file beside them, and reads as the cloud left it. Only a disk that holds one of the two shows it.
  if (await readdir(join(root, "MAC")).then(() => true, () => false)) {
    const shared = join(root, "shared")
    sh(root, "init", "--quiet", shared)
    const input = (cwd: string, args: readonly string[], text: string, env: NodeJS.ProcessEnv = {}) =>
      execFileSync("git", [...args], { cwd, input: text, encoding: "utf8", env: { ...process.env, ...env } }).trim()
    const row = (cwd: string, path: string, text: string | null) =>
      text === null ? `0 ${"0".repeat(40)}\t${path}\n` : `${text.startsWith("-> ") ? "120000" : "100644"} ${input(cwd, ["hash-object", "-w", "--stdin"], text)}\t${path}\n`
    const both = { "A.txt": "upper", "a.txt": "lower", "b.txt": "beside", "Src/one": "1", "src/two": "2" }
    const enter = ["-c", "core.ignorecase=false", "update-index", "--add", "--index-info"]
    input(shared, enter, Object.entries(both).map(([path, text]) => row(shared, path, text)).join(""))
    sh(shared, "commit", "--quiet", "-m", "base")
    type Change = { [path: string]: string | null }
    /** Pairs in a commit, more than Git is asked of at once, and an edit of one of each. */
    const pairs = (upper: string): Change => Object.fromEntries(Array.from({ length: 70 }, (_, at) => [`N${at}.txt`, `${upper} ${at}`]))
    const many = { ...pairs("upper"), ...Object.fromEntries(Array.from({ length: 70 }, (_, at) => [`n${at}.txt`, `lower ${at}`])) }
    /** `committed`: what the cloud committed of it before the rest, and `staged` staged after. `held`: `a.txt` on disk after, or what's to be committed there first. */
    const changes: Array<[string, Change, "edited" | "staged" | "committed", held: string | undefined | string[] | { rename: string[] }, committed?: Change, staged?: Change]> = [
      ["a file beside them", { "b.txt": "x" }, "edited", "lower"],
      ["a file beside them, committed", { "b.txt": "x" }, "committed", "lower"],
      ["the one the disk doesn't hold", { "A.txt": "new upper" }, "edited", "new upper"],
      ["the one it holds", { "a.txt": "new lower" }, "edited", "new lower"],
      ["one, staged", { "A.txt": "new upper" }, "staged", "new upper"],
      ["one, committed", { "a.txt": "new lower" }, "committed", "new lower"],
      ["both, committed", { "A.txt": "new upper", "a.txt": "new lower" }, "committed", "new lower"],
      ["both, staged", { "A.txt": "new upper", "a.txt": "new lower" }, "staged", "new lower"],
      // One text fits on the disk: the one that's nowhere else, and with two such none is written.
      ["both, in no commit", { "A.txt": "new upper", "a.txt": "new lower" }, "edited", ["A.txt", "a.txt"]],
      ["both, only the first in no commit", { "A.txt": "new upper" }, "edited", "new upper", { "a.txt": "new lower" }],
      ["both, only the last in no commit", { "a.txt": "new lower" }, "edited", "new lower", { "A.txt": "new upper" }],
      ["one again after its commit, the other committed", { "A.txt": "newer upper" }, "edited", "newer upper", { "A.txt": "new upper", "a.txt": "new lower" }],
      ["both, the same text in no commit", { "A.txt": "new", "a.txt": "new" }, "edited", "new"],
      ["one back to its commit over what's staged, the other in no commit", { "A.txt": "upper", "a.txt": "new lower" }, "edited", "new lower", undefined, { "A.txt": "staged upper" }],
      ["one of each of many pairs, in no commit", pairs("new"), "edited", "lower", many],
      ["one deleted, the other in no commit", { "a.txt": null, "A.txt": "new upper" }, "edited", "new upper"],
      ["a new pair, in no commit", { "New.txt": "one", "new.txt": "two" }, "edited", ["New.txt", "new.txt"]],
      ["a new pair, one in no commit", { "New.txt": "one" }, "edited", "lower", { "new.txt": "two" }],
      ["a link beside a file, in no commit", { "New.txt": "one", "new.txt": "-> a.txt" }, "edited", ["New.txt", "new.txt"]],
      ["a link in place of one, in no commit", { "A.txt": "-> b.txt" }, "edited", ["A.txt"]],
      ["one renamed, which ends it", { "A.txt": null, "upper.txt": "upper" }, "committed", "lower"],
      ["one deleted", { "a.txt": null }, "edited", "upper"],
      ["both deleted", { "a.txt": null, "A.txt": null }, "committed", undefined],
      ["a file new in one of two folders held as one", { "src/new": "n" }, "edited", "lower"],
      ["one staged there", { "Src/new": "n" }, "staged", "lower"],
      ["one in each, committed", { "src/new": "n", "Src/other": "o" }, "committed", "lower"],
      ["an edit there", { "src/two": "22" }, "edited", "lower"],
      // Git here can't read a checkout that tracks three names for one file, so it's never written.
      ["a third name, committed", { "a.TXT": "third" }, "committed", { rename: ["A.txt", "a.TXT", "a.txt"] }],
      ["a third name, staged", { "a.TXT": "third" }, "staged", { rename: ["A.txt", "a.TXT", "a.txt"] }],
      ["a third name, committed, then deleted in no commit", { "a.TXT": null }, "edited", { rename: ["A.txt", "a.TXT", "a.txt"] }, { "a.TXT": "third" }],
      ["a third name, in no commit", { "a.TXT": "third" }, "edited", "third"],
      ["a third name and another of the three, in no commit", { "a.TXT": "third", "A.txt": "new upper" }, "edited", { rename: ["A.txt", "a.TXT", "a.txt"] }],
      ["a third name in the commit, no longer staged", { "b.txt": "x" }, "edited", { rename: ["A.txt", "a.TXT", "a.txt"] }, { "a.TXT": "third" }, { "a.TXT": null }],
      // Committing those two, the way out were they alone, would leave three tracked: renamed once is the one thing asked.
      ["a third name and an edit, the other deleted, in no commit", { "a.TXT": "third", "A.txt": "new upper", "a.txt": null }, "edited", { rename: ["A.txt", "a.TXT", "a.txt"] }],
      ["one of two alike deleted", { "a.txt": null }, "edited", "alike", { "A.txt": "alike", "a.txt": "alike" }],
      ["a second name for one, in no commit", { "B.txt": "new" }, "edited", "lower"],
    ]
    /** Where what's typed in the one file on disk goes afterwards: the name whose text it holds. */
    const typed = new Map(Object.entries({
      "a file beside them, committed": ["a.txt"],
      "the one the disk doesn't hold": ["A.txt"], "the one it holds": ["a.txt"], "one, staged": ["A.txt"], "one, committed": ["a.txt"], "both, committed": ["a.txt"],
      "both, only the first in no commit": ["A.txt"], "both, only the last in no commit": ["a.txt"], "both, the same text in no commit": ["A.txt", "a.txt"],
      "one deleted, the other in no commit": ["A.txt"], "one deleted": ["A.txt"], "a third name, in no commit": ["a.TXT"],
    }))
    /** What the machine's disk, which holds both, made of the checkout at `dest`, as it comes back. */
    const fromCloud = async (dest: string, scratch: string, { change, how = "edited", committed, staged }: { change: Change; how?: "edited" | "staged" | "committed"; committed?: Change; staged?: Change }) => {
      const index = { GIT_INDEX_FILE: join(scratch, "machine.index") }
      const stage = (files: Change = {}) => {
        if (Object.keys(files).length) input(dest, enter, Object.entries(files).map(([path, text]) => row(dest, path, text)).join(""), index)
        return input(dest, ["write-tree"], "", index)
      }
      let base = sh(dest, "rev-parse", "HEAD")
      input(dest, ["read-tree", base], "", index)
      if (committed) base = sh(dest, "commit-tree", stage(committed), "-p", base, "-m", "there first")
      const before = stage(staged)
      const after = stage(change)
      const head = how === "committed" ? sh(dest, "commit-tree", after, "-p", base, "-m", "there") : base
      const made = { head, index: sh(dest, "commit-tree", how === "edited" ? before : after, "-p", head, "-m", "x"), work: sh(dest, "commit-tree", after, "-p", head, "-m", "x") }
      for (const [ref, commit] of Object.entries(made)) sh(dest, "update-ref", `refs/mako/${ref}`, commit)
      const bundle = join(scratch, "back.bundle")
      sh(dest, "bundle", "create", "--quiet", bundle, "refs/mako/head", "refs/mako/index", "refs/mako/work")
      for (const ref of Object.keys(made)) sh(dest, "update-ref", "-d", `refs/mako/${ref}`)
      const bytes = await readFile(bundle)
      return { index, after, bundle, back: { version: 1 as const, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, ...made, branch: sh(dest, "rev-parse", "--abbrev-ref", "HEAD") } }
    }
    await Promise.all(changes.map(async ([name, change, how, held, committed, staged], at) => {
      const dest = join(root, `shared-${at}`)
      execFileSync("git", ["clone", "--quiet", shared, dest], { stdio: "ignore" })
      const scratch = await mkdtemp(join(root, "shared-out-"))
      const out = await captureMoveCheckpoint(git, dest, scratch)
      assert.equal(out.trees.work, sh(dest, "rev-parse", "HEAD^{tree}"), `${name}: nothing was changed here`)
      const { index, after, bundle, back } = await fromCloud(dest, scratch, { change, how, committed, staged })
      if (held instanceof Object) {
        const fix = Array.isArray(held) ? { kind: "commit", there: held } : { kind: "rename", there: held.rename }
        const found = async () => [sh(dest, "rev-parse", "HEAD"), sh(dest, "status", "--porcelain"), await readFile(join(dest, "a.txt"), "utf8"), await readdir(dest)]
        const was = await found()
        // Said as it's prepared: a project's other repositories aren't written first.
        await assert.rejects(prepareMoveCheckpoint(git, dest, bundle, back, { replace: true }), (error: Error) => {
          assert.ok(error instanceof MoveCheckpointError, `${name}: ${error.message}`)
          assert.deepEqual(error.fix, fix, name)
          assert.match(error.message, Array.isArray(held) ? /as one file, and more than one of them has changes in no commit/ : /keeps A\.txt, a\.TXT and a\.txt as one file, and Git here can't read more than two/)
          return true
        })
        assert.deepEqual(await found(), was, `${name}: nothing was written`)
        return
      }
      await applyMoveCheckpoint(git, dest, bundle, back, { replace: true })
      assert.equal(await readFile(join(dest, "a.txt"), "utf8").catch(() => undefined), held, `${name}: the file on disk`)
      await verifyMoveCheckpoint(git, dest, back)
      const again = await captureMoveCheckpoint(git, dest, await mkdtemp(join(root, "shared-again-")), undefined, back)
      assert.equal(again.trees.work, after, `${name}: reads as the cloud left it`)
      // So does a later move out, which is weighed against nothing.
      const leaves = async () => (await captureMoveCheckpoint(git, dest, await mkdtemp(join(root, "shared-leaves-")))).trees.work
      assert.equal(await leaves(), after, `${name}: leaves as the cloud left it`)
      if (name === "one renamed, which ends it") {
        // Laid again with no name shared any more, nothing is kept.
        await applyMoveCheckpoint(git, dest, bundle, back, { replace: true })
        assert.ok(!(await readdir(join(dest, ".git"))).includes("mako-shared-names.json"), name)
      }
      const types = typed.get(name)
      if (types) {
        await writeFile(join(dest, "a.txt"), "typed here")
        input(dest, enter, types.map((path) => row(dest, path, "typed here")).join(""), index)
        const expected = input(dest, ["write-tree"], "", index)
        assert.equal(await leaves(), expected, `${name}: what's typed since is under the name the disk holds`)
        assert.equal((await captureMoveCheckpoint(git, dest, await mkdtemp(join(root, "shared-typed-")), undefined, back)).trees.work, expected, `${name}: weighed against the cloud's too`)
        // The index's own text put back is the index's, and a name staged since is read by Git alone.
        const staged = sh(dest, "write-tree")
        execFileSync("git", ["checkout-index", "--force", "--", "A.txt"], { cwd: dest, stdio: "ignore" })
        if (sh(dest, "ls-files", "--", "A.txt")) assert.equal(await leaves(), name === "one deleted" ? after : staged, `${name}: put back as the index has it`)
        await writeFile(join(dest, "a.txt"), "committed here")
        sh(dest, "add", "a.txt")
        const own = sh(dest, "write-tree")
        assert.equal(await leaves(), own, `${name}: read by Git once it's staged here`)
        await writeFile(join(dest, "a.txt"), held ?? "")
      }
      // Someone's lay of the other one since would leave this one's text nowhere: that's no longer the checkpoint.
      if (committed && change["A.txt"]) {
        await writeFile(join(dest, "a.txt"), "new lower")
        await assert.rejects(verifyMoveCheckpoint(git, dest, back), { kind: "mismatch", message: /the files differ/ })
      }
    }))
    // What the lay kept decides only while the checkout is still what it describes. Once the file was put back, however
    // that was done and whether or not anything looked meanwhile, what's typed next is of the file put there.
    const one = { "a.txt": "lower" }, pair = { "A.txt": "upper", ...one }, folders = { "Src/one": "1", "src/two": "2" }
    const oneFolder = { "src/two": null, "Src/two": "2" }
    const lay = async (dest: string, there: Parameters<typeof fromCloud>[2]) => {
      const { bundle, back } = await fromCloud(dest, await mkdtemp(join(root, "since-out-")), there)
      await applyMoveCheckpoint(git, dest, bundle, back, { replace: true })
      return back
    }
    const stage = (dest: string, files: Change) => input(dest, enter, Object.entries(files).map(([path, text]) => row(dest, path, text)).join(""))
    const record = (dest: string) => join(dest, ".git", "mako-shared-names.json")
    const added = { change: { "A.txt": "cloud" } }, gone = { change: { "a.txt": null } }
    type Since = { name: string; base: Change; first?: (dest: string) => Promise<void>; there: Parameters<typeof fromCloud>[2]; here: (dest: string) => string | void | Promise<void>; types?: string; leaves: Change; runs?: string }
    const since: Since[] = [
      { name: "nothing", base: one, there: added, here: () => undefined, leaves: { "A.txt": "cloud" } },
      { name: "only typed over", base: one, there: added, here: () => undefined, types: "a.txt", leaves: { "A.txt": "typed" } },
      { name: "restored", base: one, there: added, here: (dest) => sh(dest, "restore", "a.txt"), types: "a.txt", leaves: { "a.txt": "typed" } },
      { name: "restored, the other deleted there", base: pair, there: gone, here: (dest) => sh(dest, "restore", "a.txt"), types: "a.txt", leaves: { "a.txt": "typed" } },
      { name: "restored, the other edited there", base: pair, there: added, here: (dest) => sh(dest, "restore", "."), types: "a.txt", leaves: { "a.txt": "typed" } },
      // The file here held the cloud's text already, under the name it isn't for, so only Git's index shows this one.
      { name: "restored under the name the disk kept", base: pair, first: (dest) => writeFile(join(dest, "a.txt"), "cloud"), there: added, here: (dest) => sh(dest, "restore", "a.txt"), types: "a.txt", leaves: { "a.txt": "typed" } },
      { name: "read by Git, the other deleted there", base: pair, there: gone, here: (dest) => { sh(dest, "status") }, leaves: { "a.txt": null } },
      { name: "staged anew, the other deleted there", base: pair, there: gone, here: async (dest) => { await writeFile(join(dest, "A.txt"), "staged here"); stage(dest, { "A.txt": "staged here" }) }, leaves: { "A.txt": "staged here" } },
      { name: "reset", base: one, there: added, here: (dest) => sh(dest, "reset", "--quiet", "--hard"), types: "a.txt", leaves: { "a.txt": "typed" } },
      { name: "stashed, then another branch", base: one, there: added, here: (dest) => { sh(dest, "stash", "--quiet", "--include-untracked"); sh(dest, "switch", "--quiet", "--create", "other") }, types: "a.txt", leaves: { "a.txt": "typed" } },
      { name: "restored after a commit of another file", base: one, there: added, here: async (dest) => { await writeFile(join(dest, "b.txt"), "b"); sh(dest, "add", "b.txt"); sh(dest, "commit", "--quiet", "-m", "b"); sh(dest, "restore", "a.txt") }, types: "a.txt", leaves: { "a.txt": "typed" } },
      { name: "deleted, then restored", base: one, there: added, here: async (dest) => { await rm(join(dest, "a.txt")); sh(dest, "restore", "a.txt") }, types: "a.txt", leaves: { "a.txt": "typed" } },
      { name: "renamed on disk", base: one, there: added, here: async (dest) => { await rename(join(dest, "A.txt"), join(dest, "t")); await rename(join(dest, "t"), join(dest, "a.txt")) }, types: "a.txt", leaves: { "a.txt": "typed" } },
      { name: "carried to another branch", base: pair, there: added, here: (dest) => sh(dest, "switch", "--quiet", "--create", "other"), types: "a.txt", leaves: { "A.txt": "typed" } },
      { name: "made runnable", base: pair, there: added, here: (dest) => chmod(join(dest, "a.txt"), 0o755), leaves: { "A.txt": "cloud" }, runs: "A.txt" },
      { name: "made runnable and typed over", base: pair, there: added, here: (dest) => chmod(join(dest, "a.txt"), 0o755), types: "a.txt", leaves: { "A.txt": "typed" }, runs: "A.txt" },
      { name: "made runnable, neither edited", base: pair, there: { change: { "b.txt": "b" } }, here: async (dest) => { await rm(record(dest), { force: true }); await chmod(join(dest, "a.txt"), 0o755) }, leaves: { "b.txt": "b", "a.txt": "lower" }, runs: "a.txt" },
      { name: "its folder and the other made one", base: folders, there: { change: { "src/new": "n" } }, here: (dest) => { stage(dest, oneFolder); sh(dest, "commit", "--quiet", "-m", "one folder") }, leaves: { "Src/new": "n" } },
      { name: "a branch with one of the two folders", base: folders, there: { change: { "src/new": "n" } }, here: (dest) => { const tree = input(dest, ["write-tree"], ""); stage(dest, oneFolder); const only = sh(dest, "commit-tree", sh(dest, "write-tree"), "-p", "HEAD", "-m", "one"); input(dest, ["read-tree", tree], ""); sh(dest, "branch", "only", only); sh(dest, "switch", "--quiet", "only") }, leaves: { "Src/new": "n" } },
      { name: "laid again by an older Mako", base: pair, there: added, here: async (dest) => { const was = await readFile(record(dest)).catch(() => undefined); await lay(dest, { change: { "a.txt": "second" } }); if (was) await writeFile(record(dest), was) }, leaves: { "a.txt": "second" } },
      // The commit's own text, which the cloud put back over what it staged, is in no commit here once that's amended.
      { name: "its commit amended and cleaned away", base: pair, there: { change: { "A.txt": "upper" }, staged: { "A.txt": "staged" } }, here: (dest) => cleaned(dest), leaves: { "A.txt": "upper" } },
      { name: "its commit amended and cleaned away, unheld", base: pair, there: { change: { "A.txt": "upper" }, staged: { "A.txt": "staged" } }, here: (dest) => { sh(dest, "update-ref", "-d", "refs/worktree/mako/shared-names"); cleaned(dest) }, leaves: {} },
    ]
    function cleaned(dest: string) {
      sh(dest, "commit", "--quiet", "--amend", "-m", "amended")
      sh(dest, "reflog", "expire", "--expire=now", "--all")
      sh(dest, "gc", "--prune=now", "--quiet")
    }
    await Promise.all(since.flatMap((each) => [false, true].map(async (looked) => {
      const said = `${each.name}${looked ? ", looked at meanwhile" : ""}`
      const dest = await mkdtemp(join(root, "since-"))
      sh(root, "init", "--quiet", dest)
      sh(dest, "config", "user.name", "T")
      sh(dest, "config", "user.email", "t@t")
      stage(dest, { ...each.base, "z.txt": "z" })
      sh(dest, "commit", "--quiet", "-m", "base")
      sh(dest, "reset", "--quiet", "--hard")
      const capture = async () => captureMoveCheckpoint(git, dest, await mkdtemp(join(root, "since-leaves-")))
      await each.first?.(dest)
      await lay(dest, each.there)
      await each.here(dest)
      if (looked) await capture()
      if (each.types) await writeFile(join(dest, each.types), "typed")
      const { file, trees } = await capture()
      sh(dest, "bundle", "unbundle", file)
      const left = sh(dest, "diff-tree", "-r", "--no-renames", "HEAD", trees.work).split("\n").filter(Boolean).map((line) => {
        const [about = "", path = ""] = line.split("\t")
        const [, mode, , object = "", how] = about.split(" ")
        return [path, how === "D" ? null : `${mode === "100755" ? "x " : ""}${sh(dest, "cat-file", "-p", object)}`]
      })
      assert.deepEqual(Object.fromEntries(left), Object.fromEntries(Object.entries(each.leaves).map(([path, text]) => [path, each.runs === path ? `x ${text}` : text])), said)
    })))
    // Put back by hand, which Git never sees, and looked at while it was: over for good all the same, for that name alone.
    {
      const dest = await mkdtemp(join(root, "since-"))
      execFileSync("git", ["clone", "--quiet", shared, dest], { stdio: "ignore" })
      stage(dest, { "c.txt": "c" })
      sh(dest, "-c", "user.name=T", "commit", "--quiet", "-m", "c")
      sh(dest, "reset", "--quiet", "--hard")
      await lay(dest, { change: { "A.txt": "cloud", "C.txt": "cloud c" } })
      const leaves = async () => { const { trees, file } = await captureMoveCheckpoint(git, dest, await mkdtemp(join(root, "since-leaves-"))); sh(dest, "bundle", "unbundle", file); return sh(dest, "diff-tree", "-r", "--no-renames", "--name-status", "HEAD", trees.work).replaceAll("\t", " ") }
      assert.equal(await leaves(), "M A.txt\nA C.txt")
      await writeFile(join(dest, "C.txt"), "c")
      assert.equal(await leaves(), "M A.txt", "as the index has it")
      await writeFile(join(dest, "C.txt"), "typed")
      assert.equal(await leaves(), "M A.txt\nM c.txt", "what's typed next is of the file put back")
      await writeFile(join(dest, "C.txt"), "cloud c")
      assert.equal(await leaves(), "M A.txt\nM c.txt", "and stays its own, whatever it holds")
      const over = join(dest, ".git", "mako-shared-names-retired.json")
      const was = await readFile(over)
      await lay(dest, { change: { "C.txt": "cloud again" } })
      assert.equal(await leaves(), "A C.txt", "until the cloud's work is laid again")
      // A capture that looked before that lay may say so only after it: that was of the record before.
      await writeFile(over, was)
      assert.equal(await leaves(), "A C.txt", "whatever was over of the one before")
    }
    // Git refusing to write the files leaves the record of what's still there.
    {
      const dest = await mkdtemp(join(root, "since-"))
      execFileSync("git", ["clone", "--quiet", shared, dest], { stdio: "ignore" })
      await lay(dest, added)
      const was = await readFile(record(dest), "utf8")
      const { bundle, back } = await fromCloud(dest, await mkdtemp(join(root, "since-out-")), { change: { "a.txt": "other" } })
      git.before = async ({ cwd, args }) => { if (cwd === dest && args.includes("checkout")) throw new Error("Git refused") }
      await assert.rejects(applyMoveCheckpoint(git, dest, bundle, back, { replace: true }), /Git refused/)
      git.before = undefined
      assert.equal(await readFile(record(dest), "utf8"), was)
    }
    // A worktree made for a Thread is taken away again while it's as Git laid it, though Git calls one of the two changed.
    const fresh = join(root, "shared-fresh")
    const created = await createMoveWorktree(git, shared, fresh)
    const laid = { head: created.head, index: created.head, work: created.head }
    assert.notEqual(sh(fresh, "status", "--porcelain"), "")
    await verifyMoveCheckpoint(git, fresh, laid, created)
    await writeFile(join(fresh, "a.txt"), "someone's")
    await assert.rejects(verifyMoveCheckpoint(git, fresh, laid, created), { kind: "mismatch", message: /local files/ })
  }

  // A tree of any size is read to its end: this one's list is longer than Git's output is ever kept.
  {
    const from = join(root, "large")
    sh(root, "clone", "--quiet", remote, from)
    const blob = sh(from, "rev-parse", "HEAD:a.txt")
    const long = "n".repeat(200)
    execFileSync("git", ["update-index", "--add", "--index-info"], { cwd: from, input: Array.from({ length: 36_000 }, (_, at) => `100644 ${blob}\t${at % 300}-${long}/${at}-${long}\n`).join("") })
    sh(from, "commit", "--quiet", "-m", "large")
    const list = execFileSync("git", ["ls-tree", "-rtz", "HEAD"], { cwd: from, maxBuffer: 1 << 26 })
    assert.ok(list.length > 16 * 1024 * 1024)
    const paths: string[] = []
    await eachEntry(git, from, "HEAD", undefined, ({ path }) => paths.push(path))
    assert.deepEqual(paths, list.toString("utf8").split("\0").filter(Boolean).map((row) => row.slice(row.indexOf("\t") + 1)), "each file once, by its whole name")
    const few = (checkout: string) => sh(checkout, "sparse-checkout", "set", "--no-cone", "/a.txt")
    few(from)
    const windows = await mkdtemp(join(root, "large-windows-"))
    process.chdir(windows)
    const dest = "C:\\large"
    sh(windows, "clone", "--quiet", "--no-checkout", from, dest)
    few(dest)
    sh(dest, "checkout", "--quiet", "main")
    await writeFile(join(from, "a.txt"), "changed\n")
    const { file, checkpoint } = await captureMoveCheckpoint(git, from, await mkdtemp(join(root, "out-")))
    git.before = async ({ env }) => { if (env?.GIT_WORK_TREE === dest) Object.assign(env, { GIT_WORK_TREE: join(windows, dest) }) }
    await applyMoveCheckpoint(git, dest, file, checkpoint, { replace: true })
    git.before = undefined
    assert.equal(await readFile(join(dest, "a.txt"), "utf8"), "changed\n")
    process.chdir(root)
  }

  // A detached HEAD arrives detached.
  const detached = join(root, "detached")
  sh(root, "clone", "--quiet", remote, detached)
  sh(detached, "checkout", "--quiet", "--detach", "HEAD")
  await writeFile(join(detached, "a.txt"), "detached edit\n")
  const detachedOut = await mkdtemp(join(root, "out-"))
  const detachedCheckpoint = await captureMoveCheckpoint(git, detached, detachedOut)
  assert.equal(detachedCheckpoint.checkpoint.branch, undefined)
  const detachedMachine = join(root, "detached-machine")
  sh(root, "clone", "--quiet", remote, detachedMachine)
  await applyMoveCheckpoint(git, detachedMachine, detachedCheckpoint.file, detachedCheckpoint.checkpoint)
  assert.deepEqual(await reading(detachedMachine), await reading(detached))

  // A base the remote lost: refused before the clone changes.
  sh(mac, "stash", "push", "--quiet", "--include-untracked")
  sh(mac, "checkout", "--quiet", "main")
  await writeFile(join(mac, "c.txt"), "pushed, then deleted from the remote\n")
  sh(mac, "add", "c.txt")
  sh(mac, "commit", "--quiet", "-m", "lost")
  sh(mac, "push", "--quiet", "origin", "main:lost")
  sh(remote, "update-ref", "-d", "refs/heads/lost")
  const lostOut = await mkdtemp(join(root, "out-"))
  const lost = await captureMoveCheckpoint(git, mac, lostOut)
  const lostMachine = join(root, "lost-machine")
  sh(root, "clone", "--quiet", `file://${remote}`, lostMachine)
  const lostBefore = await reading(lostMachine)
  await assert.rejects(applyMoveCheckpoint(git, lostMachine, lost.file, lost.checkpoint), { name: "MoveCheckpointError", kind: "missing-base" })
  assert.deepEqual(await reading(lostMachine), lostBefore, "nothing changed")

  // Bytes that aren't the ones named.
  await assert.rejects(applyMoveCheckpoint(git, lostMachine, file, { ...checkpoint, sha256: "0".repeat(64) }), { name: "MoveCheckpointError", kind: "mismatch" })

  // Conflicts, and a bundle past the limit.
  sh(mac, "checkout", "--quiet", "-b", "conflicted", "HEAD~1")
  await writeFile(join(mac, "c.txt"), "the other side\n")
  sh(mac, "add", "c.txt")
  sh(mac, "commit", "--quiet", "-m", "other side")
  try {
    sh(mac, "merge", "--quiet", "main")
  } catch {
    // The conflict is what this case is for.
  }
  await assert.rejects(captureMoveCheckpoint(git, mac, await mkdtemp(join(root, "out-"))), { name: "MoveCheckpointError", kind: "conflicts" })
  sh(mac, "merge", "--abort")
  await assert.rejects(captureMoveCheckpoint(git, mac, await mkdtemp(join(root, "out-")), 64), { name: "MoveCheckpointError", kind: "too-large", message: /past the 0 MB/ })

  // A repository with no commits.
  const empty = join(root, "empty")
  sh(root, "init", "--quiet", empty)
  await assert.rejects(captureMoveCheckpoint(git, empty, await mkdtemp(join(root, "out-"))), { name: "MoveCheckpointError", kind: "no-commits" })
  console.log(`PASS: a checkout carried to a partial clone reads back the same (HEAD, branch, index, ${Object.keys(arrived.files).length} files with modes and links; ignored files stay behind) in a ${checkpoint.bytes}-byte bundle; capture writes nothing into the repository and repeats byte for byte; detached HEAD, a lost base, wrong bytes, conflicts, the limit and no commits each say so; the way back replaces a person's worktree over a remote that moved, and the copy kept first puts it back exactly`)
} finally {
  await git.close()
  await rm(root, { recursive: true, force: true })
}
