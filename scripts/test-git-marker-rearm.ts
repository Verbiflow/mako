import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { pbkdf2 } from "node:crypto"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { promisify } from "node:util"
import { watchGitMarkers } from "@mako/host/workspaces/git-dir-watch"
import { childBackend } from "@mako/host/workspaces/watch-backend"

import { watchGitMarkersHere } from "@mako/host/workspaces/git-marker-native"

const pbkdf2Async = promisify(pbkdf2)
const root = fs.mkdtempSync(join(tmpdir(), "mako-ref-rearm-"))
let watching: { ready: Promise<void>; close(): void | Promise<void> } | undefined
try {
  // Markers below a folder the Git directory has (`refs`): one missing from the Git directory itself is polled instead.
  fs.mkdirSync(join(root, "refs"))
  const target = join(root, "refs", "prefix")
  const callbacks: (() => void)[] = []
  let appeared = false, changes = 0
  mock.method(fs, "watch", (_path: fs.PathLike, _options: fs.WatchOptions, listener: fs.WatchListener<string>) => {
    callbacks.push(() => listener("rename", "prefix"))
    return Object.assign(new EventEmitter(), {
      close() { if (!appeared) { appeared = true; fs.mkdirSync(target) } },
      ref() { return this }, unref() { return this }, [Symbol.dispose]() { this.close() },
    })
  })
  syncBuiltinESMExports()
  watching = watchGitMarkersHere(root, () => changes++, ["refs/prefix"])
  // The callback's stamp is still missing. Closing the parent watch makes it appear before arm's stamp.
  callbacks[0]!()
  assert.equal(changes, 1, "appearance between the callback and rearm stamps must be announced")
  callbacks[1]!()
  assert.equal(changes, 1, "the same unchanged path is not announced twice")
  await watching.close(); watching = undefined
  mock.restoreAll(); syncBuiltinESMExports()

  // A first push creates several missing parents. Their event may arrive before a replacement native handle exists.
  for (const gap of ["target", "ancestor", "close"] as const) {
    const directory = join(root, `registration-${gap}`), refs = join(directory, "refs")
    const parent = join(refs, "parent"), middle = join(parent, "middle"), marker = join(middle, "prefix")
    fs.mkdirSync(refs, { recursive: true })
    const armed: { path: string; notify(): void; closes: number }[] = []
    let heard = 0
    mock.method(fs, "watch", (path: fs.PathLike, _options: fs.WatchOptions, listener: fs.WatchListener<string>) => {
      // The new parent/target appears after the replacement arm's stamp, before its watch can hear an event.
      if (String(path) === parent) fs.mkdirSync(gap === "ancestor" ? middle : marker, { recursive: true })
      const handle = { path: String(path), notify: () => listener("rename", String(path) === refs ? "parent" : String(path) === middle ? "prefix" : "middle"), closes: 0 }
      armed.push(handle)
      return Object.assign(new EventEmitter(), { close() { handle.closes++ }, ref() { return this }, unref() { return this }, [Symbol.dispose]() { this.close() } })
    })
    syncBuiltinESMExports()
    watching = watchGitMarkersHere(directory, () => heard++, ["refs/parent/middle/prefix"])
    await watching.ready
    fs.mkdirSync(parent)
    armed[0]!.notify()
    assert.equal(armed.length, 2, "recovery yields instead of recursively arming while the file system changes")
    if (gap === "close") await watching.close()
    await new Promise(resolve => setImmediate(resolve))
    if (gap === "close") {
      assert.equal(armed.length, 2, "close cancels a queued registration repair")
      assert.equal(heard, 0, "a queued repair cannot announce after close")
    } else if (gap === "ancestor") {
      assert.equal(armed.at(-1)!.path, middle, "even while the target is still missing, follow its newly appeared nearest parent")
      assert.equal(heard, 0)
      fs.mkdirSync(marker)
      armed.at(-1)!.notify()
      assert.equal(heard, 1, "the deeper parent still hears the first ref")
    } else assert.equal(heard, 1, "a target created during replacement handle registration is announced")
    armed[0]!.notify()
    assert.equal(heard, gap === "close" ? 0 : 1, "retired handle events cannot notify again")
    await watching.close(); watching = undefined
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(armed.every(handle => handle.closes === 1), "every acquired handle closes exactly once")
    mock.restoreAll(); syncBuiltinESMExports()
  }

  // A marker missing from the Git directory itself (`FETCH_HEAD` before a first fetch) is polled: a watch of the Git
  // directory is a recursive FSEvents path that hears every object Git writes. Once it's there, it's watched itself.
  {
    const gitDir = join(root, "missing-top")
    fs.mkdirSync(gitDir)
    const watched: string[] = []
    const realWatch = fs.watch
    mock.method(fs, "watch", (path: fs.PathLike, _options: fs.WatchOptions, listener: fs.WatchListener<string>) => {
      watched.push(String(path))
      return realWatch(path, { persistent: false, encoding: "utf8" }, listener)
    })
    syncBuiltinESMExports()
    let heard = 0
    // The thread pool kept busy past the write: a poll whose first look is a stat queued there (`watchFile`'s) would take
    // the marker written just after the arm as where it began, and never report it. The poll compares its own stamp.
    const pool = Array.from({ length: 8 }, () => pbkdf2Async("busy", "pool", 200_000, 32, "sha256"))
    watching = watchGitMarkersHere(gitDir, () => heard++, ["FETCH_HEAD", join("logs", "HEAD")], 20)
    assert.equal(watched.length, 0, "nothing in the Git directory is watched while its markers are missing")
    fs.writeFileSync(join(gitDir, "FETCH_HEAD"), "fetched")
    await Promise.all(pool)
    for (const deadline = performance.now() + 5_000; !heard; await new Promise(resolve => setTimeout(resolve, 10))) {
      if (performance.now() > deadline) throw new Error("A marker that appeared in the Git directory was not heard")
    }
    assert.equal(watched.join("\n"), join(gitDir, "FETCH_HEAD"), "once there, the marker itself is watched")
    fs.mkdirSync(join(gitDir, "logs"))
    for (const deadline = performance.now() + 5_000; !watched.includes(join(gitDir, "logs")); await new Promise(resolve => setTimeout(resolve, 10))) {
      if (performance.now() > deadline) throw new Error("A missing marker's folder that appeared was not followed")
    }
    assert.ok(!watched.includes(gitDir), "the Git directory itself is never watched")
    await watching.close(); watching = undefined
    mock.restoreAll(); syncBuiltinESMExports()
  }

  // A missing marker deeper in, behind a folder watch that hears nothing (libuv's stream not started yet, or a busy
  // fseventsd that drops it): its first missing part is looked for, and a first push that makes them all is heard.
  {
    const gitDir = join(root, "deaf-parent"), refs = join(gitDir, "refs")
    fs.mkdirSync(refs, { recursive: true })
    const watched: string[] = []
    let closes = 0
    mock.method(fs, "watch", (path: fs.PathLike) => {
      watched.push(String(path))
      return Object.assign(new EventEmitter(), { close() { closes++ }, ref() { return this }, unref() { return this }, [Symbol.dispose]() { this.close() } })
    })
    syncBuiltinESMExports()
    let heard = 0
    const marker = join("refs", "remotes", "origin", "new", "prefix")
    watching = watchGitMarkersHere(gitDir, () => heard++, [marker], 20)
    assert.deepEqual(watched, [refs], "its nearest folder is watched")
    fs.mkdirSync(join(gitDir, marker, "fixture"), { recursive: true })
    for (const deadline = performance.now() + 5_000; !heard; await new Promise(resolve => setTimeout(resolve, 10))) {
      if (performance.now() > deadline) throw new Error("A first push behind a deaf folder watch was not heard")
    }
    assert.equal(heard, 1)
    assert.deepEqual(watched, [refs, join(gitDir, marker)], "once there, the marker itself is watched")
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(heard, 1, "and no longer looked for")
    await watching.close(); watching = undefined
    assert.equal(closes, 2)
    mock.restoreAll(); syncBuiltinESMExports()
  }

  // A folder marker keeps its watch across changes in it: each new watch is libuv's whole stream made again.
  {
    const gitDir = join(root, "folder-kept"), heads = join(gitDir, "refs", "heads")
    fs.mkdirSync(heads, { recursive: true })
    const listeners: fs.WatchListener<string>[] = []
    let closes = 0
    mock.method(fs, "watch", (_path: fs.PathLike, _options: fs.WatchOptions, listener: fs.WatchListener<string>) => {
      listeners.push(listener)
      return Object.assign(new EventEmitter(), { close() { closes++ }, ref() { return this }, unref() { return this }, [Symbol.dispose]() { this.close() } })
    })
    syncBuiltinESMExports()
    let heard = 0
    watching = watchGitMarkersHere(gitDir, () => heard++, [join("refs", "heads")])
    for (const branch of ["main", "feature"]) {
      fs.writeFileSync(join(heads, branch), "a".repeat(40))
      listeners.at(-1)!("rename", branch)
    }
    assert.equal(heard, 2, "each change in the folder is heard")
    assert.equal(listeners.length, 1, "on the one watch it began with")
    assert.equal(closes, 0)
    await watching.close(); watching = undefined
    assert.equal(closes, 1)
    mock.restoreAll(); syncBuiltinESMExports()
  }

  const run = promisify(execFile)
  const git = (...args: string[]) => run("git", args, { cwd: root })
  await git("init", "-q", "-b", "main")
  await git("-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-qm", "Fixture", "--allow-empty")
  await git("init", "-q", "--bare", join(root, "origin.git"))
  await git("remote", "add", "origin", join(root, "origin.git"))
  let pushes = 0
  watching = watchGitMarkers(join(root, ".git"), () => pushes++, ["refs/remotes/origin/new/prefix"], childBackend())
  await watching.ready
  await git("push", "-q", "origin", "HEAD:refs/heads/new/prefix/fixture")
  for (const deadline = performance.now() + 10_000; !pushes; await new Promise(resolve => setTimeout(resolve, 25))) {
    if (performance.now() > deadline) throw new Error("First push to a missing remote prefix was not heard")
  }
  await watching.close(); watching = undefined
  // Native Git watches were persistent:false: readiness is joined, then they never hold a reader CLI open.
  const probe = join(root, "nonpersistent.mts")
  const entry = new URL("../packages/host/src/workspaces/git-dir-watch.ts", import.meta.url).href
  fs.writeFileSync(probe, `import assert from "node:assert/strict";
import { watchGitMarkers } from ${JSON.stringify(entry)};
import { childBackend } from ${JSON.stringify(new URL("./watch-backend.ts", entry).href)};
const processes = () => process.getActiveResourcesInfo().filter(kind => kind === "ProcessWrap").length;
const before = processes();
const watch = watchGitMarkers(${JSON.stringify(join(root, ".git"))}, () => {}, ["HEAD"], childBackend());
await watch.ready;
assert.equal(processes(), before, "a non-persistent marker unrefs its child after readiness");
console.log("ready without a process hold");
`)
  const exited = await run(process.execPath, ["--import", "tsx", probe], { cwd: process.cwd(), timeout: 5_000 })
  assert.match(exited.stdout, /ready without a process hold/)
  const { Git } = await import("@mako/git")
  const { ThreadStore } = await import("@mako/host/threads/store")
  const { ThreadWorktreeService } = await import("@mako/host/workspaces/thread-worktrees")
  const runner = new Git(), store = new ThreadStore(join(root, "summary.sqlite"))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const opening = Promise.withResolvers<import("@mako/host/workspaces/watch-backend").WatchSubscription>()
  let starts = 0, releases = 0, closed = false
  const service = new ThreadWorktreeService({ git: runner, root: join(root, "summary-owner"), threads: store, watch: async () => { starts++; entered.resolve(); return opening.promise } })
  const thread = store.registerJournal({ conversationId: "a0000000-0000-4000-8000-000000000001", createdAt: Date.now(), harness: "codex", bindings: [] }, { kind: "service", name: "migration" }).thread
  const head = (await git("rev-parse", "HEAD")).stdout.trim()
  store.attachWorktree({ path: root, thread, repoRoot: root, project: root, branch: "main", base: head })
  const reading = service.summaries()
  try {
    await Promise.race([entered.promise, reading.then(() => { throw new Error("summary returned without subscribing") })])
    const beforeClose = starts
    const close = service.closeSummaries()
    assert.equal(service.closeSummaries(), close)
    void close.then(() => { closed = true })
    opening.resolve({ unsubscribe: () => { releases++; return release.promise } })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(releases, beforeClose); assert.equal(closed, false, "summary close joins its late subscription release")
    release.resolve(); await close; await reading
    assert.equal(starts, beforeClose, "closing while ready prevents every remaining marker watch from starting")
  } finally {
    opening.resolve({ unsubscribe: async () => {} }); release.resolve()
    await service.closeSummaries(); await reading.catch(() => {}); store.close(); await runner.close()
  }
  const { HostStopping } = await import("@mako/host/base/host-stopping")
  const wedge = join(root, "summary-wedge.ts")
  fs.writeFileSync(wedge, 'process.on("message", () => {}); process.on("disconnect", () => process.exit());\n')
  const scope = new HostStopping(), wedged = scope.run(() => childBackend(wedge))
  const secondRunner = new Git(), secondStore = new ThreadStore(join(root, "summary.sqlite"))
  let asked = 0, askedAtFirstSettlement: number | undefined, timedOutPulls = 0
  const port: import("@mako/host/workspaces/watch-backend").WatchBackend = (...args) => {
    asked++
    return scope.run(() => wedged(...args)).finally(() => { askedAtFirstSettlement ??= asked })
  }
  const bounded = new ThreadWorktreeService({ git: secondRunner, root: join(root, "summary-wedged-owner"), threads: secondStore, pullsChanged: async () => { timedOutPulls++ }, watch: port })
  try {
    const rows = await bounded.summaries()
    assert.equal(rows.length, 1, "a wedged watcher cannot prevent the actual summary API from answering")
    assert.equal(asked, 2, "both independent shared local and remote watches were asked for")
    assert.equal(askedAtFirstSettlement, undefined, "summary readiness stops waiting while the late subscriptions stay owned")
    assert.equal(timedOutPulls, 1, "the readiness timeout invalidates the unobserved remote-ref PR list")
    await scope.stop()
    assert.equal(askedAtFirstSettlement, 2, "both watches were armed before either subscription settled")
    await bounded.closeSummaries()
  } finally {
    await bounded.closeSummaries()
    await scope.stop()
    secondStore.close(); await secondRunner.close()
  }
  const thirdRunner = new Git(), thirdStore = new ThreadStore(join(root, "summary.sqlite"))
  const streams: { listener: import("@mako/host/workspaces/watch-backend").WatchListener; remote: boolean; releases: number }[] = []
  let invalidations = 0
  const terminal = new ThreadWorktreeService({ git: thirdRunner, root: join(root, "summary-terminal-owner"), threads: thirdStore, pullsChanged: async () => { invalidations++ }, watch: async (_root, _ignore, listener, native) => {
      const stream = { listener, remote: native?.kind === "git-markers" && native.markers.includes("FETCH_HEAD"), releases: 0 }
      streams.push(stream)
      return { unsubscribe: async () => { stream.releases++ } }
    } })
  try {
    await terminal.summaries()
    const remote = streams.find(stream => stream.remote)!
    const before = streams.length
    remote.listener.gone()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(remote.releases, 1, "a lost re-ready retires its dead proxy")
    assert.equal(invalidations, 1, "losing remote markers invalidates the PR list too")
    await terminal.summaries()
    assert.equal(streams.length, before + 1, "the next pass rearms only the lost subscription")
    const fresh = streams.at(-1)!
    remote.listener.gone(); remote.listener.events([])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(invalidations, 1, "late events from the lost proxy cannot invalidate its replacement")
    fresh.listener.events([])
    // Told at once a moment ago, so this one is told when that second is over.
    for (const deadline = performance.now() + 5_000; invalidations < 2 && performance.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(invalidations, 2, "the replacement still follows remote refs")
    await terminal.closeSummaries()
    assert.ok(streams.every(stream => stream.releases === 1), "every acquired proxy is released once")
  } finally {
    await terminal.closeSummaries(); await terminal.settled(); thirdStore.close(); await thirdRunner.close()
  }
  const fourthRunner = new Git(), fourthStore = new ThreadStore(join(root, "summary.sqlite"))
  let refusedStarts = 0, refusedPullInvalidations = 0
  const neverReady = new ThreadWorktreeService({ git: fourthRunner, root: join(root, "summary-refused-owner"), threads: fourthStore, pullsChanged: async () => { refusedPullInvalidations++ }, watch: async (_root, _ignore, _listener, native) => {
      if (native?.kind === "git-markers" && native.markers.includes("FETCH_HEAD")) {
        refusedStarts++
        throw new Error("fixture Git directory cannot be watched")
      }
      return { unsubscribe: async () => {} }
    } })
  try {
    for (let pass = 0; pass < 3; pass++) await neverReady.summaries()
    await neverReady.settled()
    assert.equal(refusedStarts, 3, "an initially unwatchable directory is retried on later passes")
    assert.equal(refusedPullInvalidations, 0, "an initial watch refusal must not defeat the PR list's cache on every pass")
  } finally {
    await neverReady.closeSummaries(); await neverReady.settled(); fourthStore.close(); await fourthRunner.close()
  }
  console.log("Git markers: rearm, remote push, non-persistent lifetime, late close and bounded parallel summaries passed")
} finally {
  await watching?.close(); mock.restoreAll(); syncBuiltinESMExports()
  fs.rmSync(root, { recursive: true, force: true })
}
