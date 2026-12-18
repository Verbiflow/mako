import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { z } from "zod"
import { Git } from "@mako/git"
import { LocalUpdates } from "@mako/host/application/local-updates"
import { UPDATE_CHECKS } from "@mako/host/application/local-update-checks"
import type { LocalBuildState } from "@mako/host/contracts/app-lifecycle"
import { updateSourceText } from "@mako/host/contracts/update-source-text"

// Neither a clean upstream build nor a dirty checkout build should run the fixture’s tests.
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-behind-dirty-")))
const globalConfig = join(root, "gitconfig")
await writeFile(globalConfig, "")
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: globalConfig,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
})
const git = new Git()
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const log = join(root, "checks.jsonl")
const roomy = { statfs: async () => ({ bavail: 1e12, bsize: 1 }) }
const candidate = {
  async package(_checkout: string, output: string) {
    await mkdir(join(output, "mac-arm64/Mako.app"), { recursive: true })
  },
  async verify() {
    return { id: "c".repeat(16), builtAt: new Date().toISOString(), revision: null, dirty: false }
  },
}

/** Each check records where it ran, what it saw of the tree, and the updater's variables. */
const recorder = `const fs = require("fs"), path = require("path")
const script = process.argv[2]
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  script, cwd: process.cwd(),
  app: fs.readFileSync("app.txt", "utf8").trim(),
  draft: fs.existsSync("draft.md"),
  verdict: process.env.MAKO_PERFORMANCE_VERDICT ?? null,
  allowed: process.env.MAKO_PERFORMANCE_ALLOWED ?? null,
  revision: process.env.MAKO_BUILD_REVISION ?? null,
  dirty: process.env.MAKO_BUILD_DIRTY ?? null,
  source: process.env.MAKO_BUILD_SOURCE ?? null,
  changed: process.env.MAKO_UPDATE_CHANGED ? fs.readFileSync(process.env.MAKO_UPDATE_CHANGED, "utf8").split("\\n").filter(Boolean) : null,
}) + "\\n")
if (fs.existsSync(${JSON.stringify(join(root, "emfile"))}) && fs.readFileSync(${JSON.stringify(join(root, "emfile"))}, "utf8") === script) { process.stderr.write("Error: EMFILE: too many open files, open 'dist/index.js'\\n"); process.exit(1) }
`
/** The bug: the performance check's own test, which fails whenever the updater's verdict file is named. */
const oldPerformance = `require("./record.cjs")
if (process.env.MAKO_PERFORMANCE_VERDICT) {
  process.stderr.write("AssertionError [ERR_ASSERTION]: with nobody to choose, unsure fails\\n    at scripts/test-perf-reference.ts:141\\n")
  process.exit(1)
}
`
const scripts = (performance: Record<string, string>) => JSON.stringify({
  name: "mako",
  scripts: {
    build: "node record.cjs build",
    "test:application": "node record.cjs test:application",
    "test:renderer-assets": "node record.cjs test:renderer-assets",
    "package:mac:local": "node -e 0",
    "test:performance": "node performance.cjs test:performance",
    ...performance,
  },
}, null, 2)

/** Everything in the checkout a build could touch: every file's bytes and times, and Git's view of it. */
function snapshot(checkout: string) {
  const files: string[] = []
  const visit = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name)
      if (name === ".git") continue
      const info = statSync(path)
      if (info.isDirectory()) visit(path)
      else files.push(`${relative(checkout, path)} ${info.size} ${info.mtimeMs} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`)
    }
  }
  visit(checkout)
  const index = statSync(join(checkout, ".git/index"))
  return {
    files: files.sort(),
    head: run(checkout, "rev-parse", "HEAD"),
    branch: run(checkout, "symbolic-ref", "--short", "HEAD"),
    // Read without refreshing the index, as the updater reads it: a plain status rewrites the index's stat cache.
    status: run(checkout, "--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all"),
    index: `${index.size} ${index.mtimeMs} ${createHash("sha256").update(readFileSync(join(checkout, ".git/index"))).digest("hex")}`,
    stash: run(checkout, "stash", "list"),
    worktrees: run(checkout, "worktree", "list", "--porcelain"),
  }
}

const settled = async (updates: LocalUpdates): Promise<LocalBuildState> => {
  const deadline = Date.now() + 60_000
  while (updates.building) {
    if (Date.now() > deadline) throw new Error("the build never finished")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return updates.snapshot().local
}
const CheckSchema = z.object({
  script: z.string(),
  cwd: z.string(),
  app: z.string(),
  draft: z.boolean(),
  verdict: z.string().nullable(),
  allowed: z.string().nullable(),
  revision: z.string().nullable(),
  dirty: z.string().nullable(),
  source: z.string().nullable(),
  changed: z.array(z.string()).nullable(),
})
const checksRun = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => CheckSchema.parse(JSON.parse(line)))

try {
  const remote = join(root, "remote.git")
  const writer = join(root, "writer")
  const person = join(root, "person")
  run(root, "init", "-q", "--bare", "-b", "main", remote)
  run(root, "clone", "-q", remote, writer)
  run(writer, "checkout", "-q", "-b", "main")
  await writeFile(join(writer, "record.cjs"), recorder)
  await writeFile(join(writer, "performance.cjs"), oldPerformance)
  await writeFile(join(writer, "app.txt"), "old\n")
  await writeFile(join(writer, "package.json"), scripts({}))
  run(writer, "add", ".")
  run(writer, "commit", "-qm", "Busy Macs no longer fail an update (#304)")
  run(writer, "push", "-q", "origin", "main")
  run(root, "clone", "-q", remote, person)
  const old = run(person, "rev-parse", "HEAD")

  // Upstream moves on: the test is fixed and the update gets its own performance check.
  await writeFile(join(writer, "performance.cjs"), `require("./record.cjs")\n`)
  run(writer, "commit", "-qam", "The performance check passes its own test (#363)")
  await writeFile(join(writer, "app.txt"), "new\n")
  await writeFile(join(writer, "package.json"), scripts({ [UPDATE_CHECKS.performance]: `node performance.cjs ${UPDATE_CHECKS.performance}` }))
  run(writer, "commit", "-qam", "An update checks only what protects the install (#364)")
  run(writer, "push", "-q", "origin", "main")
  const upstream = run(writer, "rev-parse", "HEAD")

  // Another session's work in the person's checkout: an edit and a new file.
  await writeFile(join(person, "app.txt"), "half-done edit\n")
  await writeFile(join(person, "draft.md"), "notes\n")
  const before = snapshot(person)

  const updatesRoot = join(root, "updates")
  const writers = (paths: string[]) => Object.fromEntries(paths.map((path) => [path, path.endsWith("app.txt") ? ["Speed up the Git runner"] : ["you"]]))
  const installed = { id: "a".repeat(16), builtAt: new Date(Date.now() - 86_400_000).toISOString(), revision: old, dirty: false }
  const updates = new LocalUpdates(git, updatesRoot, "A".repeat(40), () => {}, installed, { ...roomy, candidate, writers })
  await updates.load()
  await updates.select(person)
  const reading = await updates.check({ fetch: true, force: true })

  // What it will build, said before it builds.
  assert.ok(reading?.kind === "checkout")
  assert.deepEqual(reading.plan, { recommended: "upstream", upstream: { installed: false }, checkout: { standing: "behind", installed: false } })
  assert.equal(reading.behind, 2)
  assert.equal(reading.target, upstream)
  assert.deepEqual(reading.uncommitted, { count: 2, files: [{ path: "app.txt", change: "edited", by: ["Speed up the Git runner"] }, { path: "draft.md", change: "untracked", by: ["you"] }] })
  const text = updateSourceText(reading)
  assert.equal(text.title, "2 new changes on origin/main")
  assert.equal(text.action, `Update to origin/main ${upstream.slice(0, 8)} (2 new changes)`)
  assert.equal(text.from, "upstream")
  assert.deepEqual(text.alternative, { label: `Build main ${old.slice(0, 8)} with 2 uncommitted changes`, from: "checkout" })
  assert.equal(text.standing, `main at ${old.slice(0, 8)} · origin/main at ${upstream.slice(0, 8)}`)
  assert.equal(text.detail, `Mako builds origin/main at ${upstream.slice(0, 8)} in a clean copy of its own and leaves your checkout exactly as it is. main is 2 commits behind origin/main, and it has uncommitted changes in 1 file and 1 untracked file, changed by “Speed up the Git runner” and you, that this build leaves out.`)

  // Build, unchosen: the upstream, clean, and the person's checkout untouched.
  updates.start()
  const ready = await settled(updates)
  assert.equal(ready.kind, "ready", JSON.stringify(ready))
  if (ready.kind !== "ready") throw new Error("unreachable")
  assert.equal(ready.from, "upstream")
  assert.ok(ready.took && ready.took.ms >= 0, "the build is timed")
  assert.deepEqual(Object.keys(ready.took.steps).sort(), ["compiling", "copying", "packaging", "verifying"], "and each step")
  const after = snapshot(person)
  assert.deepEqual(after, before, "the person's checkout is exactly as it was")
  const ran = await checksRun()
  assert.deepEqual(ran.map((check) => check.script), [UPDATE_CHECKS.compile])
  const copy = join(updatesRoot, "upstream.noindex")
  for (const check of ran) {
    assert.equal(check.cwd, copy, "every check ran in Mako's clean copy")
    assert.equal(check.app, "new", "on the upstream's code")
    assert.equal(check.draft, false, "with none of the checkout's uncommitted files")
    assert.equal(check.revision, upstream)
    assert.equal(check.dirty, "0")
    assert.equal(check.source, person, "the build knows the source checkout")
    assert.equal(check.changed, null)
    assert.equal(check.verdict, null)
    assert.equal(check.allowed, null)
  }
  assert.ok(!existsSync(join(copy, "draft.md")))

  // Even an older checkout with a failing performance test can build.
  await rm(log, { force: true })
  updates.start("checkout")
  const local = await settled(updates)
  assert.equal(local.kind, "ready", JSON.stringify(local))
  if (local.kind === "ready") assert.equal(local.from, "checkout")
  const asIs = await checksRun()
  assert.deepEqual(asIs.map((check) => check.script), [UPDATE_CHECKS.compile])
  assert.ok(asIs.every((check) => check.app === "half-done edit" && check.draft === true), "the checkout as it is carries its uncommitted files")
  assert.deepEqual(snapshot(person), before, "and is still exactly as it was")

  // The Mac, not the code: a compile that runs out of file handles.
  await writeFile(join(root, "emfile"), UPDATE_CHECKS.compile)
  updates.start()
  const machine = await settled(updates)
  await rm(join(root, "emfile"))
  assert.equal(machine.kind, "error")
  if (machine.kind === "error") {
    assert.equal(machine.failure?.blame, "machine")
    assert.equal(machine.failure?.what, "Compiling failed: the Mac ran out of open files.")
    assert.equal(machine.failure?.next, "This is the Mac, not the code. Wait for agents and builds to finish, then build again.")
  }
  assert.deepEqual(snapshot(person), before)

  console.log("Both update sources compile without running tests, preserve the checkout and report machine failures.")
} finally {
  await git.close()
  await rm(root, { recursive: true, force: true })
}
