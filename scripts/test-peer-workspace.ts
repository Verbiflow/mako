import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Git, Repository } from "@mako/git"
import { followHostLog } from "@mako/host/base/host-log"
import { withHostClient } from "@mako/host/base/host-client"
import { readPeerWorkspace } from "@mako/host/conversations/peer-workspace"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"
import { ConversationFiles } from "@mako/host/workspaces/files"
import type { JsonValue } from "@mako/host/contracts/json"
import { dirtyCheckout, init, localGit, source } from "./lib/synced-project.js"

const windows = process.platform === "win32"
const child = windows && process.argv[2] === "--fixture"
const scratch = child ? process.argv[3]! : await realpath(await mkdtemp(join(tmpdir(), "peer-workspace-")))
try {
  // Windows can keep the index's directory handles open until the reader exits.
  if (windows && !child) {
    execFileSync(process.execPath, [...process.execArgv, import.meta.filename, "--fixture", scratch], { stdio: "inherit" })
  } else await verifyWorkspace(scratch)
} finally {
  if (!child) await rm(scratch, { recursive: true, force: true })
}

async function verifyWorkspace(scratch: string) {
  const commands: string[] = []
  const git = new Git({ trace: trace => commands.push(trace.command) })
  // The folder's watch is a fake that hears nothing: a read with nothing heard must not run Git status again.
  const files = new ConversationFiles(git, new ArtifactPreviews(() => []),
    () => ({ ready: Promise.resolve(), close: () => {} }), () => ({ ready: Promise.resolve(), close: async () => {} }))
  try {
    const folder = join(scratch, "project")
    const first = join(scratch, "one")
    const cwd = join(scratch, "two")
    const rows = ["app", "web site"].flatMap(name => {
      const repoRoot = init(folder, name)
      return [first, cwd].map((path, i) => {
        localGit(repoRoot, "worktree", "add", "-qb", "branch-" + i, join(path, name))
        return { thread: i ? "owner" : "other", project: folder, repoRoot, path: join(path, name) }
      })
    })
    const second = join(cwd, "web site")
    const verify = dirtyCheckout(second)
    await writeFile(join(first, "outside.txt"), "only in first")
    await symlink(first, join(second, "other"), windows ? "junction" : "dir")
    let linkedFile = "link"
    try {
      await symlink(join(first, "outside.txt"), join(cwd, "link"))
    } catch (error) {
      if (!windows || !(error instanceof Error && "code" in error && error.code === "EPERM")) throw error
      linkedFile = "web site/other/outside.txt"
    }
    const published = { threads: new Set([source.thread]), sessions: new Set([source.session]), conversations: new Set([source.conversation]), natives: new Map() }
    let listed = true
    let actual = cwd
    let allowed = true
    let checks = 0
    let revoke: (() => void) | undefined
    const store = {
      journalPlacement: () => source, execution: () => ({ state: "here", generation: source.generation }),
      worktrees: () => rows, placeOf: () => "owner",
    }
    const request = { folder, cwd, source }
    const read = (channel: string, args: JsonValue[] = [], change: Partial<typeof request & { root: string }> = {}) =>
      readPeerWorkspace({ ...request, channel, args, ...change }, undefined, {
        git, files,
        // SAFETY: this fixture supplies the placement, worktree and execution queries used by the reader.
        store: store as never,
        // SAFETY: the synthetic Session has its live folder, publication and placement and no native ID.
        access: () => ({ store, published, enrollment: "live", hidden: new Set(), summary: () => ({ session: { cwd: actual } }) }) as never,
        current: async () => listed,
        permission: async (device, thread) => {
          assert.equal(device, "viewer")
          assert.equal(thread, source.thread)
          return async () => {
            if (++checks === 2) revoke?.()
            return allowed
          }
        },
      })
    await assert.rejects(read("mako:git-status"))
    await withHostClient("gateway:desktop:viewer", async () => {
      const start = performance.now()
      const report = (operation: string, began: number, scans?: number) => {
        const runs = commands.splice(0)
        const statuses = runs.filter(command => command === "status").length
        if (scans !== undefined) assert.equal(statuses, scans, operation)
        console.log(operation, { ms: Math.round(performance.now() - began), git: runs.length, statuses })
      }
      assert.match(JSON.stringify(await read("mako:files-folders", [["", "web site"]])), /web site/)
      report("Files", start)
      // Reading the folder keeps both repositories watched until nobody reads them for three minutes.
      for (let i = 0; i < 200 && files.keptRoots(cwd).length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(files.keptRoots(cwd).length, 2)
      // The first read after the watch starts scans each repository once (the Files index's marks may have already).
      let scans: number | undefined
      assert.match(JSON.stringify(await read("mako:read-file", ["web site/work"])), /dirty/)
      const select = async (root: string) => {
        commands.length = 0
        const began = performance.now()
        const selected = await read("mako:git-select-repository", [cwd, root], { root })
        assert.partialDeepStrictEqual(selected, { root })
        report("Select", began, scans)
        scans = 0
        const refresh = performance.now()
        assert.partialDeepStrictEqual(await read("mako:git-status", [], { root }), { root })
        report("Status", refresh, 0)
        return selected
      }
      await select(join(cwd, "app"))
      const selected = await select(second)
      assert.match(JSON.stringify(selected), /branch-1/)
      assert.match(JSON.stringify(selected), /"path":"new"/)
      assert.match(JSON.stringify(await read("mako:git-diff", ["work"], { root: second })), /dirty/)
      // Counting lines past the desk's 120 ms wait: the desk hears them in a later push, a peer never does.
      const lineCounts = Repository.prototype.lineCounts
      Repository.prototype.lineCounts = async function (status) {
        await new Promise(resolve => setTimeout(resolve, 300))
        return lineCounts.call(this, status)
      }
      try {
        const counted = JSON.stringify(await read("mako:git-status", [], { root: second }))
        assert.match(counted, /"path":"work"[^}]*"insertions":1/, "a slow count still reaches the other device")
      } finally {
        Repository.prototype.lineCounts = lineCounts
      }
      // A read checks each registered worktree against its main checkout. With a slow Git, those checks run together.
      const run = git.run.bind(git)
      const mains = new Set(rows.map(row => row.repoRoot))
      const spans: Array<[number, number]> = []
      git.run = async options => {
        if (!mains.has(options.cwd) || options.args[0] !== "rev-parse") return run(options)
        const began = performance.now()
        await new Promise(resolve => setTimeout(resolve, 100))
        return run(options).finally(() => spans.push([began, performance.now()]))
      }
      try {
        const checked = performance.now()
        await read("mako:git-status")
        console.log("Status with slow worktree checks", { ms: Math.round(performance.now() - checked) })
      } finally {
        git.run = run
      }
      assert.equal(spans.length, 2)
      assert.ok(spans[0]![0] < spans[1]![1] && spans[1]![0] < spans[0]![1], "the repositories' checks overlap")
      console.log("two worktrees, two repositories, tree, file, selection and diff", Math.round(performance.now() - start), "ms")
      assert.doesNotMatch(JSON.stringify(await read("mako:read-file", [linkedFile]).catch(() => null)), /only in first/)
      await assert.rejects(read("mako:read-file", ["../one/outside.txt"]))
      assert.doesNotMatch(JSON.stringify(await read("mako:git-diff", ["other/outside.txt"], { root: second })), /only in first/)
      await rm(join(second, "other"))
      await assert.rejects(read("mako:git-status", [], { cwd: first }))
      await assert.rejects(read("mako:git-status", [], { root: join(first, "app") }))
      await assert.rejects(read("mako:git-status", [], { source: { ...source, generation: 1 } }))
      await assert.rejects(read("mako:git-stage", [["new"]]))
      const refused: string[] = []
      const stop = followHostLog(line => { if (line.scope === "peer-workspace") refused.push(String(line.fields?.reason)) })
      listed = false
      commands.length = 0
      for (const channel of ["mako:git-status", "mako:list-files"]) await assert.rejects(read(channel), /workspace changed/)
      assert.equal(commands.length, 0, "a listing mismatch stops before any Git process")
      listed = true
      const member = rows.find(row => row.path === second)!
      const original = member.repoRoot
      member.repoRoot = join(folder, "app")
      await assert.rejects(read("mako:git-status"), /workspace changed/)
      stop()
      assert.deepEqual(refused, ["listing", "listing", "worktree-placement"])
      member.repoRoot = original
      const plain = join(scratch, "notes")
      await mkdir(plain)
      await writeFile(join(plain, "note.txt"), "hello")
      actual = plain
      assert.match(JSON.stringify(await read("mako:files-folders", [[""]], { folder: plain, cwd: plain })), /note.txt/)
      const status = await read("mako:git-status", [], { folder: plain, cwd: plain })
      assert.deepEqual(status, { cwd: plain, ahead: 0, behind: 0, files: [], repositories: [], discoveryLimited: false })
      actual = first
      await assert.rejects(read("mako:git-status", [], { cwd: first }))
      actual = cwd
      for (revoke of [() => { actual = first }, () => { allowed = false }, () => { published.sessions.clear() }]) {
        checks = 0
        await assert.rejects(read("mako:read-file", ["web site/work"]))
        assert.equal(checks, 2)
        actual = cwd
        allowed = true
      }
      verify()
    })
  } finally {
    files.close()
  }
}
