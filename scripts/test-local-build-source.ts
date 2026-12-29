import "./lib/scratch-git.mjs"
import { Git } from "@mako/git"
import assert from "node:assert/strict"
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { uninstalledPackages } from "@mako/host/application/local-update-dependencies"
import { copyBuildSource, syncBuildCheckout, LocalUpdates, ensureBuildSpace, buildCopyBytes, PACKAGED_APP_BYTES, DISK_MARGIN_BYTES } from "@mako/host/application/local-updates"
import { testScratch } from "./lib/test-scratch.mjs"

const gitRunner = new Git()

const root = testScratch("mako-source-copy-")
try {
  const source = join(root, "source")
  const isolated = join(root, "isolated")
  await mkdir(join(source, "node_modules/@mako"), { recursive: true })
  await mkdir(join(source, "packages/sessions"), { recursive: true })
  await mkdir(join(source, "ignore"))
  await mkdir(join(source, "release"))
  await mkdir(isolated)
  await writeFile(join(source, "packages/sessions/value.txt"), "source")
  await writeFile(join(source, ".npmrc"), "minimum-release-age=10080\n")
  await writeFile(join(source, ".env"), "fixture=not-for-build\n")
  await symlink(
    "../../packages/sessions",
    join(source, "node_modules/@mako/sessions")
  )
  await copyBuildSource(source, isolated)
  assert.equal(
    await realpath(join(isolated, "node_modules/@mako/sessions")),
    await realpath(join(isolated, "packages/sessions"))
  )
  await writeFile(
    join(isolated, "node_modules/@mako/sessions/value.txt"),
    "isolated"
  )
  assert.equal(
    await readFile(join(source, "packages/sessions/value.txt"), "utf8"),
    "source"
  )
  assert.equal(
    await readFile(join(isolated, ".npmrc"), "utf8"),
    "minimum-release-age=10080\n"
  )
  for (const name of [".env", "ignore", "release"])
    await assert.rejects(realpath(join(isolated, name)), { code: "ENOENT" })

  const invalid = join(root, "invalid")
  await mkdir(invalid)
  const invalidModules = join(invalid, "node_modules")
  await symlink(join(source, "packages"), invalidModules)
  for (const copy of [copyBuildSource, syncBuildCheckout])
    await assert.rejects(copy(invalid, isolated), /node_modules must be a directory/)
  await rm(invalidModules)
  await writeFile(invalidModules, "file")
  for (const copy of [copyBuildSource, syncBuildCheckout])
    await assert.rejects(copy(invalid, isolated), /node_modules must be a directory/)
  assert.equal(await readFile(join(isolated, "node_modules/@mako/sessions/value.txt"), "utf8"), "isolated")

  // A → rejected B → A must never reuse B, even when A's sentinel matches.
  const retry = join(root, "retry")
  const target = join(root, "target")
  const readOnly = join(retry, "node_modules/locked")
  const saved = join(target, "node_modules/locked/tool")
  const escape = join(retry, "node_modules/escape")
  const projectLock = join(retry, "package-lock.json")
  await mkdir(readOnly, { recursive: true })
  await writeFile(join(retry, "node_modules/.package-lock.json"), "{}")
  await writeFile(join(readOnly, "tool"), "A")
  const sourceRoot = join(retry, "node_modules")
  const installedRoot = join(target, "node_modules")
  await chmod(readOnly, 0o555)
  await chmod(sourceRoot, 0o555)
  const rootMode = (await stat(sourceRoot)).mode
  try {
    const first = await syncBuildCheckout(retry, target)
    assert.equal((await stat(installedRoot)).mode, rootMode)
    const inode = (await stat(saved)).ino
    await writeFile(projectLock, "B")
    await chmod(sourceRoot, 0o755)
    await symlink(source, escape)
    await chmod(sourceRoot, 0o555)
    await assert.rejects(syncBuildCheckout(retry, target), /leaves the private/)
    assert.equal((await stat(saved)).ino, inode)
    assert.equal(await readFile(saved, "utf8"), "A")
    assert.deepEqual((await readdir(target)).sort(), ["node_modules", "package-lock.json"])
    assert.equal((await stat(installedRoot)).mode, rootMode)
    await chmod(sourceRoot, 0o755)
    await rm(escape)
    await chmod(sourceRoot, 0o555)
    await rm(projectLock)
    assert.equal(await syncBuildCheckout(retry, target), first)
    await assert.rejects(lstat(join(target, "node_modules/escape")), { code: "ENOENT" })
    await writeFile(projectLock, "C")
    await writeFile(join(readOnly, "tool"), "C")
    await syncBuildCheckout(retry, target)
    assert.equal((await stat(installedRoot)).mode, rootMode)
    assert.equal(await readFile(saved, "utf8"), "C")
    assert.equal((await stat(join(target, "node_modules/locked"))).mode, (await stat(readOnly)).mode)
    assert.ok(!(await readdir(target)).some(name => name.startsWith(".deps-")))
  } finally {
    await chmod(sourceRoot, 0o755)
    await chmod(installedRoot, 0o755).catch(() => undefined)
    await chmod(readOnly, 0o755)
    await chmod(join(target, "node_modules/locked"), 0o755).catch(() => undefined)
  }

  // A workspace can be added after npm wrote its hidden lockfile. The
  // project's lockfile must invalidate the cached dependency copy too.
  const syncSource = join(root, "sync-source")
  const syncCheckout = join(root, "sync-checkout")
  await mkdir(join(syncSource, "node_modules/@mako"), { recursive: true })
  await writeFile(join(syncSource, "node_modules/.package-lock.json"), "{}")
  const lockfile = join(syncSource, "package-lock.json")
  await writeFile(lockfile, JSON.stringify({ packages: {} }))
  const beforeWorkspace = await syncBuildCheckout(syncSource, syncCheckout)
  assert.equal(await syncBuildCheckout(syncSource, syncCheckout), beforeWorkspace)
  await mkdir(join(syncSource, "packages/git"), { recursive: true })
  await writeFile(join(syncSource, "packages/git/package.json"), JSON.stringify({
    name: "@mako/git", type: "module", exports: "./index.js",
  }))
  await writeFile(join(syncSource, "packages/git/index.js"), "export const copied = true\n")
  await symlink("../../packages/git", join(syncSource, "node_modules/@mako/git"))
  await writeFile(lockfile, JSON.stringify({ packages: {
    "node_modules/@mako/git": { resolved: "packages/git", link: true },
    "node_modules/@esbuild/linux-x64": { version: "0.28.2", optional: true },
  } }))
  // Pulled, but npm install hasn't run since: the copy is taken anyway and says what it lacks, so the build installs
  // that there, never in the person's checkout.
  await syncBuildCheckout(syncSource, syncCheckout)
  assert.deepEqual(await uninstalledPackages(syncCheckout), ["@mako/git"])
  await writeFile(join(syncSource, "node_modules/.package-lock.json"), JSON.stringify({ packages: {
    "node_modules/@mako/git": { resolved: "packages/git", link: true },
  } }))
  const afterWorkspace = await syncBuildCheckout(syncSource, syncCheckout)
  assert.notEqual(afterWorkspace, beforeWorkspace)
  assert.equal(
    await realpath(join(syncCheckout, "node_modules/@mako/git")),
    await realpath(join(syncCheckout, "packages/git"))
  )
  execFileSync(process.execPath, ["--input-type=module", "--eval",
    "import assert from 'node:assert/strict'; assert.equal((await import('@mako/git')).copied, true)"],
    { cwd: syncCheckout })
  assert.equal(await syncBuildCheckout(syncSource, syncCheckout), afterWorkspace)

  // A missing tree forces a fresh copy even with matching lockfiles.
  // Repeated failures must never turn an escaping link into a cached hit.
  const modules = join(syncSource, "node_modules")
  const installed = join(syncCheckout, "node_modules")
  await rm(installed, { recursive: true })
  await symlink(source, join(modules, "escape"))
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(syncBuildCheckout(syncSource, syncCheckout), /leaves the private/)
  await rm(join(modules, "escape"))
  const tool = process.platform === "win32" ? "@mako/tool name" : "@mako/tool\nname"
  await writeFile(join(modules, tool), "original", { mode: 0o751 })
  await utimes(join(modules, tool), 1, 1)
  const omitted = [".env.local", ".cache", ".git", "build.tsbuildinfo"]
  for (const name of omitted) await writeFile(join(modules, "@mako", name), "omit")
  await syncBuildCheckout(syncSource, syncCheckout)
  for (const name of omitted)
    await assert.rejects(stat(join(installed, "@mako", name)), { code: "ENOENT" })
  const copiedTool = await stat(join(installed, tool))
  assert.equal(copiedTool.mode, (await stat(join(modules, tool))).mode)
  assert.ok(copiedTool.mtimeMs > 1000)
  await writeFile(join(installed, tool), "private")
  assert.equal(await readFile(join(modules, tool), "utf8"), "original")
  await syncBuildCheckout(syncSource, syncCheckout)
  assert.equal(await readFile(join(installed, tool), "utf8"), "private")
  assert.ok(!(await readdir(syncCheckout)).some(name => name.startsWith(".deps-")))

  await symlink(
    join(source, "packages/sessions"),
    join(source, "node_modules/escape")
  )
  const second = join(root, "second")
  await mkdir(second)
  await assert.rejects(copyBuildSource(source, second), /leaves the private/)
  const updatesRoot = join(root, "updates")
  await mkdir(updatesRoot)
  await writeFile(join(updatesRoot, "source.json"), JSON.stringify(join(root, "missing-checkout")))
  // Build directories an earlier host left behind go on the first load; the
  // receipt, the source selection, and anything not ours stay.
  await mkdir(join(updatesRoot, "build-Old1/output/mac-arm64/Mako.app"), { recursive: true })
  await writeFile(join(updatesRoot, "build-Old1/output/mac-arm64/Mako.app/stale"), "x")
  await mkdir(join(updatesRoot, "build-Old2"))
  await mkdir(join(updatesRoot, "not-a-build"))
  await symlink(join(root, "source"), join(updatesRoot, "build-Link"))
  await writeFile(join(updatesRoot, "install-result.json"), JSON.stringify({ ok: true }))
  let complete = () => {}
  const completed = new Promise<void>((resolve) => { complete = resolve })
  const updates = new LocalUpdates(gitRunner, updatesRoot, "A".repeat(40), () => { if (!updates.building && updates.snapshot().local.kind === "error") complete() })
  await updates.load()
  for (const name of ["build-Old1", "build-Old2"])
    await assert.rejects(realpath(join(updatesRoot, name)), { code: "ENOENT" })
  for (const name of ["not-a-build", "build-Link", "install-result.json", "source.json"])
    assert.ok(await realpath(join(updatesRoot, name)))
  assert.ok(await realpath(join(root, "source/packages/sessions/value.txt")), "a linked target is never followed")
  updates.start()
  await completed
  const failed = updates.snapshot().local
  assert.equal(failed.kind, "error")
  if (failed.kind === "error") assert.match(failed.message, /missing-checkout|Node.js and npm/)

  // Exercise the Settings build runner with real subprocess output, including
  // a failure after enough stdout to exceed the retained diagnostic budget.
  const checkingSource = join(root, "checking-source")
  await mkdir(checkingSource)
  await writeFile(join(checkingSource, "package.json"), JSON.stringify({
    name: "mako",
    scripts: {
      build: "node fail.cjs",
      "package:mac:local": "node pass.cjs",
    },
  }))
  await writeFile(join(checkingSource, "pass.cjs"), "process.exit(0)")
  await writeFile(join(checkingSource, "fail.cjs"), "process.stdout.write('x'.repeat(100000)); process.stderr.write('\\nBUILD_FIXTURE_FAILURE: compilation stopped\\n'); process.exitCode = 1")
  execFileSync("git", ["init", "-q", checkingSource])
  execFileSync("git", ["-C", checkingSource, "add", "."])
  execFileSync("git", ["-C", checkingSource, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Build fixture"])
  let finishCheck = () => {}
  const checkFinished = new Promise<void>(resolve => { finishCheck = resolve })
  const checking = new LocalUpdates(gitRunner, join(root, "checking-updates"), "A".repeat(40), () => {
    if (!checking.building && checking.snapshot().local.kind === "error") finishCheck()
  })
  await checking.select(checkingSource)
  checking.start()
  await checkFinished
  const checkFailure = checking.snapshot().local
  assert.equal(checkFailure.kind, "error")
  if (checkFailure.kind === "error") {
    assert.match(checkFailure.message, /^Compiling \(build\) failed on the checkout at [0-9a-f]{8}\. Fix the checkout, then build again\./)
    assert.equal(checkFailure.failure?.blame, "code")
    assert.match(checkFailure.failure?.details ?? "", /BUILD_FIXTURE_FAILURE: compilation stopped/)
    assert.ok((checkFailure.failure?.details ?? "").length <= 2000, "Build diagnostics remain bounded")
  }

  // A checkout needs only build and package scripts, even when the updater has never built it before.
  await writeFile(join(checkingSource, "package.json"), JSON.stringify({
    name: "mako",
    scripts: { build: "node pass.cjs", "package:mac:local": "node pass.cjs" },
  }))
  const candidate = {
    async package(_checkout: string, output: string) {
      await mkdir(join(output, "mac-arm64/Mako.app"), { recursive: true })
    },
    async verify() {
      return { id: "c".repeat(16), builtAt: new Date().toISOString(), revision: null, dirty: false }
    },
  }
  const buildRoot = join(root, "package-updates")
  // An updater from before the private copy was named for Spotlight to skip.
  await mkdir(join(buildRoot, "checkout"), { recursive: true })
  const seen: string[] = []
  const done = Promise.withResolvers<void>()
  const packaging: LocalUpdates = new LocalUpdates(gitRunner, buildRoot, "A".repeat(40), () => {
    const local = packaging.snapshot().local
    if (local.kind === "building" && seen.at(-1) !== local.phase) seen.push(local.phase)
    if (!packaging.building && (local.kind === "ready" || local.kind === "error")) done.resolve()
  }, null, { candidate })
  await packaging.select(checkingSource)
  packaging.start()
  await done.promise
  assert.ok(packaging.ready, JSON.stringify(packaging.snapshot().local))
  assert.deepEqual(seen, ["copying", "compiling", "packaging", "verifying"])
  const names = await readdir(buildRoot)
  assert.ok(names.includes("checkout.noindex") && !names.includes("checkout"), `the private copy moves to a folder Spotlight skips: ${names.join(", ")}`)
  // The disk guard refuses below what the copy, a packaged app and the margin
  // need, says both numbers, and runs before anything is copied.
  const disk = (free: number) => async () => ({ bavail: free, bsize: 1 })
  const copied = 3e9
  const needed = copied + PACKAGED_APP_BYTES + DISK_MARGIN_BYTES
  assert.deepEqual(await ensureBuildSpace(root, copied, disk(needed)), { needed, free: needed })
  await assert.rejects(ensureBuildSpace(root, copied, disk(needed - 1)), (error: Error) => {
    assert.match(error.message, /needs about 9\.0 GB free on the disk holding .* and 9\.0 GB is free\. Nothing was copied or built/)
    return true
  })
  await assert.rejects(ensureBuildSpace(root, 0, disk(2e9)), /needs about 6\.0 GB free .* and 2\.0 GB is free/)
  const sizes = await Promise.all(["package.json", "pass.cjs", "fail.cjs"].map(async (name) => (await stat(join(checkingSource, name))).size))
  assert.equal(await buildCopyBytes(checkingSource), sizes.reduce((sum, size) => sum + size, 0), "the copy estimate counts what the sync copies, not .git")
  const fullRoot = join(root, "full-disk-updates")
  let finishFull = () => {}
  const fullFinished = new Promise<void>(resolve => { finishFull = resolve })
  const full = new LocalUpdates(gitRunner, fullRoot, "A".repeat(40), () => {
    if (!full.building && full.snapshot().local.kind === "error") finishFull()
  }, null, { statfs: disk(1e9) })
  await full.select(checkingSource)
  full.start()
  await fullFinished
  const refused = full.snapshot().local
  assert.equal(refused.kind, "error")
  if (refused.kind === "error") assert.match(refused.message, /Not enough free disk space to build Mako: it needs about .* and 1\.0 GB is free/)
  for (const name of await readdir(fullRoot)) assert.ok(!/^(checkout|build-)/.test(name), `nothing was copied before the refusal: ${name}`)

  // A failed in-app install followed by a newer build installed elsewhere
  // (the CLI never writes this receipt) must not keep reporting the old failure.
  const receipts = join(root, "receipt-updates")
  await mkdir(receipts)
  await writeFile(join(receipts, "install-result.json"), JSON.stringify({ ok: false, message: "Mako processes are still running" }))
  const failedAt = new Date(Date.now() - 60_000)
  await utimes(join(receipts, "install-result.json"), failedAt, failedAt)
  const build = (builtAt: Date) => ({ id: "a".repeat(16), builtAt: builtAt.toISOString(), revision: null, dirty: false })
  const newer = new LocalUpdates(gitRunner, receipts, "A".repeat(40), () => {}, build(new Date(failedAt.getTime() + 1000)))
  await newer.load()
  assert.equal(newer.snapshot().local.kind, "idle", "A receipt older than the running build is superseded")
  const same = new LocalUpdates(gitRunner, receipts, "A".repeat(40), () => {}, build(new Date(failedAt.getTime() - 1000)))
  await same.load()
  assert.equal(same.snapshot().local.kind, "error", "A failure after the running build was built still applies")
  console.log("Local build copies preserve workspace links and security configuration, isolate writes, exclude generated data, reject escaping links, prune earlier build directories, package directly after compiling, refuse a build the disk can't hold, report the real preparation error and ignore superseded install receipts")
} finally {
  await rm(root, { recursive: true, force: true })
}
