import assert from "node:assert/strict"
import { mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { REQUEST_SKEW_MS } from "@mako/protocol/device-trust"
import { recentWorktree, worktreeActivity } from "@mako/host/contracts/sync-window"
import { Git } from "@mako/git"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { PEER_COPY_REFUSED, PEER_WORKSPACE_CHANGED } from "@mako/host/contracts/host-connection"
import { SharedMovePlaceError } from "@mako/host/threads"
import { withHostClient } from "@mako/host/base/host-client"
import type { PeerWorkspaceRead } from "@mako/host/contracts/synced-project"
import { ProjectLinks } from "@mako/host/conversations/project-links"
import { projectOrigins } from "@mako/host/conversations/synced-project"
import { readPeerWorkspace } from "@mako/host/conversations/peer-workspace"
import { WorktreeCopies, type WorktreeTarget } from "@mako/host/conversations/worktree-copies"
import { snapshotChannel, snapshotReply, snapshotWindow } from "@mako/host/conversations/worktree-snapshot"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"
import { ConversationFiles } from "@mako/host/workspaces/files"
import { dirtyCheckout, init, linkedProject, localGit, source } from "./lib/synced-project.js"

const scratch = await realpath(await mkdtemp(join(tmpdir(), "worktree-copies-")))
const commands: string[] = []
const git = new Git({ trace: trace => commands.push(trace.command) })
const files = new ConversationFiles(git, new ArtifactPreviews(() => []))
const folder = join(scratch, "project")
const cwd = join(scratch, "checkout")
const local = "viewer"
const branch = "topic"
const grant = "fixture"
const now = Date.now()
const target = { source, folder, cwd, local, branch, grant, expires: now + 60_000, activity: now - 100 }
const destination = join(scratch, "destination")
const online = () => true
const offline = () => false
const runs: { ms: number; git: number; bytes: number; requestBytes: number; blobs: number; payload: number }[] = []
let allowed = true
let change: (() => Promise<void>) | undefined
let truncate = false
let cache: WorktreeCopies | undefined
const lines: HostLogLine[] = []
const correlationId = "0f968456-e1d4-4376-99f7-823ff75c39aa"
const stop = followHostLog(line => { if (line.message === "workspace decision") lines.push(line) })
const observed = (op: string, stage: string, outcome: string, reason?: string) => {
  const match = lines.find(({ fields }) => fields?.op === op && fields.stage === stage && fields.outcome === outcome && fields.reason === reason)
  assert.ok(match?.fields, [op, stage, outcome, reason].join("/"))
  return match.fields
}

try {
  const rows = ["engine", "web site"].map(name => {
    const repoRoot = init(folder, name, name === "engine" ? "engine" : "web")
    const path = join(cwd, name)
    localGit(repoRoot, "worktree", "add", "-qb", branch, path)
    return { repoRoot, path, branch, project: folder, thread: source.thread }
  })
  const first = rows[0]!.path
  for (const { path } of rows) {
    await writeFile(join(path, "base"), "unpublished\n".repeat(8192))
    await writeFile(join(path, "deleted"), "remove")
    await writeFile(join(path, ".gitignore"), "ignored\n")
    localGit(path, "add", ".")
    localGit(path, "-c", "user.name=Example", "-c", "user.email=fixture@example.com", "commit", "-qm", "unpushed")
    await rm(join(path, "deleted"))
    await writeFile(join(path, "ignored"), "not for transfer")
    await writeFile(join(path, ".env"), "not for transfer")
    await writeFile(join(path, "held"), "withheld by the host")
    await writeFile(join(path, "binary"), Buffer.from([0, 1]))
    dirtyCheckout(path)
  }
  const published = { threads: new Set([source.thread]), sessions: new Set([source.session]), conversations: new Set([source.conversation]), natives: new Map() }
  let shared = false
  const fetch = async (request: PeerWorkspaceRead) => {
    const start = performance.now()
    commands.length = 0
    const store = {
      journalPlacement: () => source, execution: () => ({ state: "here", generation: source.generation }),
      worktrees: () => rows.slice(), placeOf: () => source.thread,
      assertMovePlace: (thread: string, paths: string[]) => {
        if (shared) throw new SharedMovePlaceError()
        assert.equal(thread, source.thread)
        assert.deepEqual(paths, rows.map(row => row.path))
      },
    }
    let checks = 0
    const reply = await withHostClient("gateway:desktop:" + local, () => readPeerWorkspace(request, undefined, {
      git, files,
      // SAFETY: the synthetic owner implements exactly the placement, worktree and publication reads under test.
      store: store as never,
      // SAFETY: only this synthetic Session is published in this fixture.
      access: () => ({ store, published, enrollment: "live", hidden: new Set(), summary: () => ({ session: { cwd: request.cwd } }) }) as never,
      current: async () => true,
      permission: async (device, thread, _digest, _proof, permit) => {
        assert.equal(device, local)
        assert.equal(thread, source.thread)
        assert.equal(permit?.grant, grant)
        return Object.assign(async () => {
          if (++checks === 3) await change?.()
          return allowed
        }, { holds: (bytes: Buffer) => bytes.toString() === "withheld by the host" })
      },
    }), false, correlationId)
    const wire = JSON.stringify(reply)
    assert.doesNotMatch(wire, /"ignored"|"\.env"|"held"|"binary"/)
    const parsed = snapshotReply.parse(JSON.parse(wire))
    runs.push({ ms: Math.round(performance.now() - start), git: commands.length, bytes: Buffer.byteLength(wire), requestBytes: Buffer.byteLength(JSON.stringify(request)),
      blobs: parsed.blobs.length, payload: parsed.blobs.reduce((sum, blob) => sum + Buffer.byteLength(blob.content, "base64"), 0) })
    if (truncate) parsed.blobs.length = 0
    return parsed
  }
  const signed = { source, folder, cwd, channel: snapshotChannel, args: [grant, branch, target.activity, [], "full"] }
  shared = true
  // A shared worktree is refused in words the asking device keeps until the placement changes.
  await assert.rejects(fetch(signed), { message: PEER_COPY_REFUSED })
  shared = false
  published.sessions.clear()
  await assert.rejects(fetch(signed))
  published.sessions.add(source.session)
  await assert.rejects(fetch({ ...signed, source: { ...source, generation: 3 } }))
  allowed = false
  for (let i = 0; i < 200; i++) await assert.rejects(fetch(signed))
  allowed = true
  assert.equal(lines.length, 4, "an identical refusal storm does not flood the log")
  for (const reason of ["shared-place", "ineligible-journal", "stale-placement"])
    assert.equal(observed("worktree-snapshot", "placement", "refused", reason).correlationId, correlationId)
  observed("worktree-snapshot", "permission", "refused", "missing-permission")
  change = async () => {
    change = undefined
    await assert.rejects(fetch(signed))
  }
  const open = () => new WorktreeCopies({ folder: destination, allowed: () => allowed, now: () => now, fetch })
  cache = open()
  await cache.listed([target, target], true, online)
  observed("worktree-snapshot", "capture", "deferred", "busy")
  assert.equal(observed("worktree-snapshot", "capture", "ok", "withheld").withheld, 6)
  assert.equal(observed("worktree-copy", "install", "ok", "withheld").repositories, 2)
  const cold = cache.open(target)
  assert.ok(cold)
  assert.deepEqual(cold.members.map(row => row.slot), ["engine", "web site"])
  assert.equal(cold.members[0]!.head, localGit(first, "rev-parse", "HEAD").trim())
  assert.equal(cold.read("engine", "work", "index")?.bytes.toString(), "staged")
  assert.equal(cold.read("engine", "work", "work")?.bytes.toString(), "dirty")
  assert.equal(cold.read("engine", "work", "head"), null)
  assert.equal(cold.read("engine", "deleted", "work"), null)
  assert.equal(cold.read("engine", "deleted", "head")?.bytes.toString(), "remove")
  assert.equal(cold.read("web site", "new", "work")?.bytes.toString(), "untracked")
  assert.equal(cold.members[0]?.withheld, 3)
  assert.throws(() => cold.read("engine", ".env", "work"))
  assert.throws(() => cold.read("engine", "ignored", "work"))
  cold.close()
  await cache.listed([target], true, online)
  assert.equal(runs.length, 1)
  const newer = { ...target, activity: now - 90 }
  await writeFile(join(first, "work"), "edited")
  await cache.listed([newer], true, online)
  assert.equal(runs[1]?.blobs, 1)
  assert.ok(runs[1]!.bytes < runs[0]!.bytes / 10)
  cache.close()
  const before = performance.now()
  cache = open()
  await cache.listed([newer], true, offline)
  const saved = cache.open(newer)
  assert.equal(saved?.read("engine", "work", "work")?.bytes.toString(), "edited")
  assert.equal(runs.length, 2)
  const disk = await stat(join(destination, "worktree-copies.sqlite"))
  console.log({ runs, reopenMs: Math.round(performance.now() - before), allocated: disk.blocks * 512, logical: disk.size })
  saved?.close()
  for (const changed of [{ local: "another" }, { branch: "other" }, { folder: cwd }, { grant: "other" },
    { source: { ...source, generation: 4 } }, { source: { ...source, thread: "other" } }]) assert.equal(cache.open({ ...newer, ...changed }), undefined)

  const update = async (activity: number) => {
    const attempt = { ...target, activity }
    await cache!.listed([attempt], true, online)
    assert.equal(cache!.open(attempt), undefined)
    await cache!.listed([newer], true, offline)
    const previous = cache!.open(newer)
    assert.equal(previous?.read("engine", "work", "work")?.bytes.toString(), "edited")
    previous?.close()
  }
  change = async () => writeFile(join(first, "work"), "raced")
  await update(now - 80)
  change = undefined
  truncate = true
  await update(now - 70)
  truncate = false
  await writeFile(join(first, "too-big"), "x".repeat(300_000))
  await update(now - 60)
  await rm(join(first, "too-big"))
  await symlink(folder, join(first, "outside"), process.platform === "win32" ? "junction" : "dir")
  await update(now - 50)
  await rm(join(first, "outside"))
  const pinned = cache.open(newer)!
  allowed = false
  await cache.listed([newer], true, online)
  assert.throws(() => pinned.read("engine", "work", "work"))
  pinned.close()
  allowed = true
  await cache.listed([newer], true, offline)
  assert.equal(cache.open(newer), undefined)
  change = async () => { allowed = false }
  await cache.listed([target], true, online)
  allowed = true
  change = undefined
  assert.equal(cache.open(target), undefined)
  const linked = linkedProject(scratch)
  const member = linked.worktrees[0]!
  rows.splice(0, rows.length, { ...member, thread: source.thread, branch: "owner" })
  dirtyCheckout(member.path)
  const nested = { ...target, cwd: member.path, folder: linked.linked, branch: "owner" }
  await cache.listed([nested], true, online)
  const later = cache.open(nested)
  assert.equal(later?.read("", "work", "work")?.bytes.toString(), "dirty")
  later?.close()
  linked.keep()
  const commit = () => localGit(member.path, "-c", "user.name=Example", "-c", "user.email=fixture@example.com", "commit", "-qm", "fixture")
  await writeFile(join(member.path, "large"), "project base".repeat(12000))
  await rm(join(member.path, "new"))
  localGit(member.path, "add", "large", "work")
  commit()
  const nearby = join(scratch, "nearby")
  localGit(scratch, "clone", "--no-local", "--quiet", member.path, nearby)
  localGit(nearby, "remote", "set-url", "origin", "git@github.com:Example/engine.git")
  await writeFile(join(nearby, "large"), "local edits")
  const keepLocal = dirtyCheckout(nearby)
  const refs = localGit(nearby, "show-ref")
  const index = await readFile(join(nearby, ".git", "index"))
  const localCalls: string[] = []
  const localObjects = new Git({ trace: trace => localCalls.push(trace.command) })
  const policy = new ProjectLinks(join(scratch, "policy"))
  const request = { source, folder: linked.linked }
  const preview = { device: local, github: false, repositories: await projectOrigins(git, nearby, "destination") }
  await policy.remember(request, preview, nearby)
  const scope = { account: source.account, device: local, roots: [{ device: local, folder: nearby }] }
  const lookup = new ProjectLinks(join(scratch, "policy")).worktreeProject(git, local)
  assert.deepEqual(await lookup(request, () => true, policy.signal()), { folder: nearby, repositories: preview.repositories })
  await assert.rejects(lookup(request, () => false, policy.signal()))
  await assert.rejects(lookup(request, () => true, AbortSignal.abort()))
  const measurements: { step: string; ms: number; bytes: number; requests: number; payload: number; blobs: number; ownerGit: number; localGit: number }[] = []
  let revision = 0
  let reuse = new WorktreeCopies({ folder: join(scratch, "reuse"), now: () => now, fetch, allowed: () => true })
  reuse.register(localObjects, policy)
  const measure = async (step: string, objects: number, stale = false) => {
    const started = performance.now()
    const before = runs.length
    localCalls.length = 0
    const item = { ...nested, activity: now - 40 + revision }
    await reuse.listed([item], true, online)
    const wire = runs.slice(before)
    const blobs = wire.reduce((n, run) => n + run.blobs, 0)
    measurements.push({ step, ms: Math.round(performance.now() - started), bytes: wire.reduce((n, run) => n + run.bytes, 0),
      requests: wire.reduce((sum, run) => sum + run.requestBytes, 0), payload: wire.reduce((sum, run) => sum + run.payload, 0),
      blobs, ownerGit: wire.reduce((n, run) => n + run.git, 0), localGit: localCalls.length })
    assert.equal(blobs, objects)
    assert.ok(!localCalls.some(op => ["fetch", "update-ref", "checkout", "switch", "reset", "add"].includes(op)))
    const view = reuse.open(item)
    if (stale) assert.equal(view, undefined)
    else {
      assert.equal((await view?.readFile("", "large", "work"))?.bytes.length, 144000)
      assert.equal(view?.members[0]?.head, localGit(member.path, "rev-parse", "HEAD").trim())
    }
    view?.close()
    return item
  }
  await measure("clean shared commit", 0)
  await measure("unchanged", 0)
  await writeFile(join(member.path, "local-only"), "new commit")
  localGit(member.path, "add", "local-only")
  commit()
  revision++
  await measure("unpublished", 1)
  reuse.close()
  reuse = new WorktreeCopies({ folder: join(scratch, "cold-unpublished"), now: () => now, fetch, allowed: () => true })
  reuse.register(localObjects, policy)
  await measure("cold unpublished", 1)
  await writeFile(join(member.path, "work"), "changed in index")
  localGit(member.path, "add", "work")
  revision++
  await measure("staged", 1)
  await writeFile(join(member.path, "work"), "changed in workspace")
  revision++
  const item = await measure("unstaged", 1)
  assert.equal(localGit(nearby, "show-ref"), refs)
  assert.deepEqual(await readFile(join(nearby, ".git", "index")), index)
  assert.equal(await readFile(join(nearby, "large"), "utf8"), "local edits")
  keepLocal()
  const held = reuse.open(item)!
  assert.ok(held)
  assert.equal(held.read("", "work", "index")?.bytes.toString(), "changed in index")
  assert.equal(held.read("", "work", "work")?.bytes.toString(), "changed in workspace")
  const saving = policy.sync(scope, false)
  assert.throws(() => held.read("", "large", "work"))
  held.close()
  await saving
  revision++
  await measure("opted out", 0, true)
  reuse.close()
  await policy.sync(scope, true)
  const interrupted = new WorktreeCopies({
    folder: join(scratch, "race"), now: () => now, allowed: () => true,
    fetch: async request => {
      const output = await fetch(request)
      if (request.args[4] === "git:0") await writeFile(join(member.path, "work"), "concurrent edit")
      return output
    },
  })
  interrupted.register(localObjects, policy)
  await interrupted.listed([item], true, online)
  assert.equal(interrupted.open(item), undefined, "a changed second capture cannot be paired with an earlier inventory")
  interrupted.close()
  // A promisor checkout cannot prove an offline base. A small snapshot can still
  // be kept in full, using any verified local blobs without a lazy fetch.
  localGit(nearby, "config", "remote.origin.promisor", "true")
  const full = new WorktreeCopies({ folder: join(scratch, "promisor"), now: () => now, fetch, allowed: () => true })
  full.register(localObjects, policy)
  await full.listed([item], true, online)
  const standalone = full.open(item)
  assert.ok(standalone)
  assert.equal(standalone.members[0]?.base, undefined)
  assert.equal(standalone.read("", "large", "work")?.bytes.length, 144000)
  standalone.close()
  full.close()
  localGit(nearby, "config", "--unset", "remote.origin.promisor")
  localGit(nearby, "remote", "set-url", "origin", "https://github.com/example/other")
  await assert.rejects(lookup(request, () => true, policy.signal()))
  localGit(nearby, "remote", "set-url", "origin", "git@github.com:Example/engine.git")
  await policy.remember({ ...request, folder }, preview, nearby)
  await assert.rejects(lookup(request, () => true, policy.signal()))
  console.log(measurements)
  const promptedAt = new Date(now + REQUEST_SKEW_MS).toISOString()
  const prompt = worktreeActivity({ activityAt: new Date(now - snapshotWindow - 1).toISOString(), promptedAt })
  assert.equal(prompt, now + REQUEST_SKEW_MS)
  assert.ok(recentWorktree(prompt, now))
  assert.ok(recentWorktree(now - snapshotWindow, now))
  assert.ok(!recentWorktree(now - snapshotWindow - 1, now))
  assert.ok(!recentWorktree(prompt + 1, now))
  const order: number[] = []
  let clock = now
  const budget = new WorktreeCopies({
    folder: join(scratch, "budget"), allowed: () => true, now: () => clock,
    fetch: async request => { order.push(Number(request.args[2])); throw new Error("synthetic-detail " + request.cwd) },
  })
  const targets: WorktreeTarget[] = Array.from({ length: 25 }, (_, i) => ({ ...target, cwd: "checkout-" + i, activity: now - i }))
  await budget.listed([...targets.reverse(), { ...target, activity: now - snapshotWindow }, { ...target, activity: prompt + 1 }], true, online)
  assert.deepEqual(order, Array.from({ length: 16 }, (_, i) => now - i))
  const waiting = { ...target, cwd: "waiting", activity: now - 42, expires: now + 7_200_000 }
  const attempted = { ...waiting, cwd: "checkout-0", activity: now }
  await budget.listed([waiting, attempted], true, online)
  assert.equal(order.length, 16)
  clock += 3_600_000
  await budget.listed([waiting, attempted], true, online)
  assert.equal(order.length, 17, "admit the deferred worktree once without repeating a failed fetch")
  assert.equal(order.at(-1), waiting.activity)
  await budget.listed([waiting, attempted], true, online)
  assert.equal(order.length, 17)
  budget.close()
  // A placement the owner refuses for good is asked once, not again with each new activity, until it changes or an
  // hour passes. A refusal that can pass is asked again with the next activity.
  const asked: string[] = []
  let refusal = PEER_COPY_REFUSED
  const refusing = new WorktreeCopies({
    folder: join(scratch, "held"), allowed: () => true, now: () => clock,
    fetch: async request => {
      asked.push(request.cwd)
      throw new Error("Remote read failed: " + refusal)
    },
  })
  const ask = (place: string, step: number) =>
    refusing.listed([{ ...target, cwd: place, activity: clock - 100 + step, expires: clock + 60_000 }], true, online)
  for (const step of [0, 1, 2]) await ask("shared", step)
  assert.deepEqual(asked, ["shared"], "new activity doesn't ask a refused placement again")
  await ask("own", 3)
  assert.deepEqual(asked, ["shared", "own"], "a new placement is asked")
  clock += 3_600_000
  await ask("own", 0)
  assert.deepEqual(asked, ["shared", "own", "own"], "an hour later it is asked once more")
  refusal = PEER_WORKSPACE_CHANGED
  for (const step of [0, 1, 2]) await ask("busy", step)
  assert.deepEqual(asked.slice(3), ["busy", "busy", "busy"], "a refusal that can pass is asked with each new activity")
  refusing.close()
  observed("worktree-snapshot", "capture", "refused", "unsupported-checkout")
  observed("worktree-snapshot", "capture", "refused", "changed")
  observed("worktree-copy", "verification", "failed", "incomplete")
  observed("worktree-copy", "queue", "deferred", "budget")
  observed("worktree-copy", "queue", "deferred", "owner-offline")
  observed("worktree-copy", "permission", "refused", "opt-out")
  observed("worktree-copy", "inventory", "ok")
  observed("worktree-copy", "reuse", "ok")
  observed("worktree-copy", "install", "ok")
  const output = JSON.stringify(lines)
  assert.ok(!output.includes(scratch))
  assert.doesNotMatch(output, /synthetic-detail|checkout-|web site|engine|viewer|person|fixture|topic|unpublished|dirty|untracked|[0-9a-f]{40}/i)
} finally {
  stop()
  cache?.close()
  files.close()
  await rm(scratch, { recursive: true, force: true })
}
