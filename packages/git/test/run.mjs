import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdir, mkdtemp, realpath, readFile, rm, unlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const scratch = await realpath(await mkdtemp(join(tmpdir(), "mako-git-test-")))
// Tests read no person's Git config (signing, hooks, aliases) and name their own author.
await writeFile(join(scratch, "gitconfig"), "[init]\n\tdefaultBranch = main\n")
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(scratch, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
})

const git = await import("../dist/index.js")
const { Git, parseStatus, remote, push, log, commitFiles, listFiles, grep, draftCommit, commitDraft, draftPullRequest, GitError, COMMIT_STYLE, sensitivePath, writesShared, commonDirOf } = git

/** What a test hears of each finished Git process; none by default. */
let heard = () => {}
const runner = new Git({ trace: (trace) => heard(trace) })

let passed = 0
async function test(name, body) {
  await body()
  passed += 1
  console.log(`PASS: ${name}`)
}

await test("readOutput shares the six read slots and keeps a command's failure", async () => {
  const traces = []
  const reads = new Git({ trace: (trace) => traces.push(trace) })
  const jobs = Array.from({ length: 24 }, () => reads.readOutput(scratch, ["version"]))
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(reads.activity().running.length <= 6)
  const answers = await Promise.all(jobs)
  assert.ok(answers.every((answer) => answer.startsWith("git version ")))
  assert.ok(traces.some((trace) => trace.queuedMs > 0))
  await assert.rejects(reads.readOutput(scratch, ["rev-parse", "--verify", "refs/heads/missing"]), GitError)
  reads.close()
})

await test("an idle read leaves two slots to reads someone waits on, and never goes ahead of one", async () => {
  const { PassThrough } = await import("node:stream")
  const reads = new Git()
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
  // A read that holds its slot until its stdin ends.
  const held = (idle) => {
    const input = new PassThrough()
    const done = reads.run({ cwd: scratch, args: ["hash-object", "--stdin"], input, read: true, idle })
    return { done, end: () => input.end("x") }
  }
  // A pass of summaries: many idle reads at once take four slots, no more.
  const pass = Array.from({ length: 10 }, () => held(true))
  await settle()
  assert.equal(reads.activity().running.length, 4)
  // A send's checkpoint reads at once, past the whole pass.
  const began = performance.now()
  assert.match(await reads.readOutput(scratch, ["version"]), /^git version /)
  assert.ok(performance.now() - began < 5_000)
  // With every slot full, a read someone waits on takes the next free slot before any idle one.
  const busy = [held(false), held(false)]
  await settle()
  assert.equal(reads.activity().running.length, 6)
  const waiting = held(false)
  await settle()
  pass[0].end()
  await pass[0].done
  await settle()
  assert.equal(reads.activity().running.length, 6, "the waiting read took the freed slot")
  assert.equal(reads.activity().queued, 6, "the six idle reads that waited still wait")
  for (const read of [...pass.slice(1), ...busy, waiting]) read.end()
  await Promise.all([...pass, ...busy, waiting].map((read) => read.done))
  assert.equal(reads.activity().queued, 0)
  reads.close()
})

await test("an urgent read (a turn's checkpoint) takes the next free slot ahead of every read already waiting", async () => {
  const { PassThrough } = await import("node:stream")
  const reads = new Git()
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
  const held = (options) => {
    const input = new PassThrough()
    const done = reads.run({ cwd: scratch, args: ["hash-object", "--stdin"], input, read: true, ...options })
    return { done, end: () => input.end("x") }
  }
  const full = Array.from({ length: 6 }, () => held({}))
  await settle()
  // Windows' statuses waiting, then a turn's checkpoint, then more of them.
  const waiting = [held({}), held({}), held({ idle: true })]
  await settle()
  const urgent = [held({ urgent: true }), held({ urgent: true })]
  const later = held({})
  await settle()
  assert.equal(reads.activity().queued, 6)
  const order = []
  for (const [name, read] of [["waiting0", waiting[0]], ["waiting1", waiting[1]], ["idle", waiting[2]], ["urgent0", urgent[0]], ["urgent1", urgent[1]], ["later", later]])
    void read.done.then(() => order.push(name))
  full[0].end()
  full[1].end()
  await settle()
  assert.equal(reads.activity().running.length, 6)
  assert.equal(reads.activity().queued, 4, "both urgent reads took the two freed slots")
  urgent[0].end()
  urgent[1].end()
  await Promise.all(urgent.map((read) => read.done))
  // The two run side by side, so either may finish first; what matters is that both finished before any read that waited.
  assert.deepEqual([...order].sort(), ["urgent0", "urgent1"], "the urgent reads ran before every read that waited longer")
  for (const read of [...full.slice(2), ...waiting, later]) read.end()
  await Promise.all([...full, ...waiting, later].map((read) => read.done))
  assert.equal(reads.activity().queued, 0)
  reads.close()
})

await test("an idle read that waited too long takes a slot kept for the others, one at a time and never ahead of a waiting read", async () => {
  const { PassThrough } = await import("node:stream")
  // The test says when each idle read's wait has run out, in the order they began waiting: no clock decides it.
  const waits = []
  const reads = new Git({
    idleReadWait: (ms, overdue) => {
      const wait = { ms, overdue, cancelled: false }
      waits.push(wait)
      return () => { wait.cancelled = true }
    },
  })
  // A turn of the loop: every read that may start has taken its slot by the end of one (a slot is taken in promise
  // continuations, which all run before the loop moves on).
  const turn = () => new Promise((resolve) => setImmediate(resolve))
  // A read that holds its slot until its stdin ends.
  const held = (idle) => {
    const input = new PassThrough()
    const done = reads.run({ cwd: scratch, args: ["hash-object", "--stdin"], input, read: true, idle })
    return { done, end: () => input.end("x") }
  }
  const pass = Array.from({ length: 7 }, () => held(true))
  await turn()
  assert.equal(reads.activity().running.length, 4, "idle reads take four slots")
  assert.equal(reads.activity().queued, 3)
  assert.deepEqual(waits.map((wait) => wait.ms), [5_000, 5_000, 5_000], "each one waiting has its own wait, of the bound")
  // Nothing ends: without the bound the other three wait for as long as that lasts. The newest one's wait running out
  // first changes nothing, since the oldest goes first and its wait hasn't.
  waits[2].overdue()
  await turn()
  assert.equal(reads.activity().running.length, 4)
  waits[0].overdue()
  await turn()
  assert.equal(reads.activity().running.length, 5, "the oldest one waiting took a kept slot once its wait ran out")
  assert.equal(waits[0].cancelled, true)
  waits[1].overdue()
  await turn()
  assert.equal(reads.activity().running.length, 5, "one at a time: a slot is still kept for a read someone waits on")
  // Which starts at once.
  assert.match(await reads.readOutput(scratch, ["version"]), /^git version /)
  // With every slot full and a read someone waits on waiting, a slot coming free is that read's, not an overdue idle one's.
  const busy = held(false)
  await turn()
  assert.equal(reads.activity().running.length, 6)
  const waiting = held(false)
  await turn()
  assert.equal(reads.activity().queued, 3)
  // The fifth of the pass is the one in the kept slot.
  pass[4].end()
  await pass[4].done
  await turn()
  assert.equal(reads.activity().running.length, 6, "the waiting read took the slot")
  assert.equal(reads.activity().queued, 2, "the two idle reads still wait, however long they have")
  // Once nobody waits and a kept slot is free again, the next overdue one has it, with no timer left to say so.
  busy.end()
  await busy.done
  await turn()
  assert.equal(reads.activity().running.length, 6)
  assert.equal(reads.activity().queued, 1)
  for (const read of [...pass, waiting]) read.end()
  await Promise.all([...pass, waiting].map((read) => read.done))
  assert.equal(reads.activity().queued, 0)
  assert.equal(reads.activity().running.length, 0)
  reads.close()
})

await test("an idle read's own timer admits it when its wait runs out, with nothing else ending", async () => {
  const { PassThrough } = await import("node:stream")
  // The real timer, at a bound of 1 ms, heard as it fires: the read is admitted in that same call, whatever a clock says then.
  const fired = Promise.withResolvers()
  const reads = new Git({
    idleReadWait: (_ms, overdue) => {
      const timer = setTimeout(() => { overdue(); fired.resolve() }, 1)
      return () => clearTimeout(timer)
    },
  })
  const held = () => {
    const input = new PassThrough()
    const done = reads.run({ cwd: scratch, args: ["hash-object", "--stdin"], input, read: true, idle: true })
    return { done, end: () => input.end("x") }
  }
  const pass = Array.from({ length: 5 }, held)
  await fired.promise
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reads.activity().running.length, 5, "the timer's firing is itself what admits the read")
  for (const read of pass) read.end()
  await Promise.all(pass.map((read) => read.done))
  reads.close()
})

async function repository(name) {
  const root = join(scratch, name)
  await mkdir(root, { recursive: true })
  await runner.text({ cwd: root, args: ["init", "-q", "-b", "main"] })
  return root
}

const sh = (cwd, ...args) => runner.text({ cwd, args })

/** The entries a fresh full read gives, for comparing with what a kept status says. */
async function fullEntries(root) {
  const result = await runner.run({ cwd: root, args: ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--no-renames"] })
  return parseStatus(result.stdout).entries
}

/** A separate host holding the same repository coordinator, with explicit ready/release handshakes. */
async function lockHost(gitDir) {
  const child = spawn(process.execPath, ["--input-type=module", "--eval", `
    import { withIndexWriteLock } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
    await withIndexWriteLock(process.argv[1], async () => {
      process.send("ready");
      await new Promise(resolve => process.once("message", resolve));
    });
    process.disconnect();
  `, gitDir], { stdio: ["ignore", "ignore", "pipe", "ipc"] })
  let stderr = ""
  child.stderr.on("data", data => { stderr += data })
  const exited = once(child, "exit")
  await Promise.race([
    once(child, "message").then(([message]) => assert.equal(message, "ready")),
    exited.then(() => { throw new Error(`Lock host exited before ready: ${stderr}`) }),
  ])
  return { child, exited }
}

async function stopHost({ child, exited }) {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  await exited
}

try {
  await test("a write to what a repository's checkouts share is told from a read", () => {
    const writes = [
      ["worktree", "add", "--detach", "--no-checkout", "/x", "HEAD"], ["worktree", "remove", "-f", "-f", "/x"], ["worktree", "prune"], ["worktree", "lock", "--reason", "spare", "/x"],
      ["branch", "-D", "mako/x"], ["branch", "--no-track", "mako/x", "abc"], ["branch", "-f", "mako/x", "HEAD"], ["branch", "--set-upstream-to=origin/main"],
      ["update-ref", "--no-deref", "HEAD", "abc"], ["update-ref", "-d", "refs/x"], ["symbolic-ref", "HEAD", "refs/heads/main"],
      ["checkout", "-q", "-b", "mako/x"], ["switch", "-c", "x"], ["checkout", "--orphan", "x"], ["tag", "v1"],
      ["config", "branch.x.merge", "refs/heads/x"], ["config", "--unset", "branch.x.merge"], ["remote", "add", "origin", "url"],
    ]
    const reads = [
      ["worktree", "list", "--porcelain"], ["branch", "--list", "mako/x"], ["branch", "--show-current"], ["branch"], ["branch", "-a", "--contains", "abc"],
      ["symbolic-ref", "-q", "--short", "HEAD"], ["stash", "list"], ["tag", "-l", "v*"], ["config", "--get", "branch.x.merge"], ["config", "branch.x.merge"],
      ["remote", "get-url", "origin"], ["rev-list", "--count", "a..b"], ["status", "--porcelain"],
      // A checkout's own index, files and branch, hooks and all, and the network: they never take the repository's turn.
      ["reset", "--hard", "-q", "abc"], ["read-tree", "abc"], ["update-index", "-q", "--refresh"], ["commit", "-m", "x"], ["merge", "x"], ["fetch", "origin"], ["push", "origin", "x"],
      // A worktree added with its files checks them out for as long as that takes: Mako adds it `--no-checkout`.
      ["worktree", "add", "/x", "mako/x"], ["-c", "checkout.workers=4", "checkout", "-q", "mako/x"], ["switch", "main"], ["stash", "push", "-u"], ["stash", "pop"],
    ]
    for (const args of writes) assert.equal(writesShared(args), true, args.join(" "))
    for (const args of reads) assert.equal(writesShared(args), false, args.join(" "))
  })

  await test("a linked worktree's writes share its repository's turn", async () => {
    const root = await repository("common-dir")
    await sh(root, "commit", "--allow-empty", "-q", "-m", "first")
    const linked = join(scratch, "common-dir-linked")
    await sh(root, "worktree", "add", "-q", "--detach", linked)
    await mkdir(join(linked, "deep", "er"), { recursive: true })
    assert.equal(commonDirOf(root), join(root, ".git"))
    assert.equal(commonDirOf(join(linked, "deep", "er")), join(root, ".git"), "a folder inside a linked worktree")
    assert.equal(commonDirOf(scratch), scratch, "outside a repository, the folder itself")
    // A worktree Git is still adding: its .git file is written, its commondir not yet.
    const adding = join(scratch, "common-dir-adding")
    await mkdir(join(root, ".git", "worktrees", "adding"), { recursive: true })
    await mkdir(adding, { recursive: true })
    await writeFile(join(adding, ".git"), `gitdir: ${join(root, ".git", "worktrees", "adding")}\n`)
    assert.equal(commonDirOf(adding), join(root, ".git"), "a worktree being added is its repository's before its commondir is written")
    const { symlink } = await import("node:fs/promises")
    await symlink(root, join(scratch, "common-dir-link"))
    assert.equal(commonDirOf(join(scratch, "common-dir-link")), join(root, ".git"), "a repository reached through a link is the same repository")
  })

  await test("writes in one repository run one at a time, in the order asked; reads and other repositories don't wait", async () => {
    const { PassThrough } = await import("node:stream")
    const settle = () => new Promise((resolve) => setTimeout(resolve, 100))
    const one = await repository("turns-one")
    const other = await repository("turns-other")
    for (const root of [one, other]) await sh(root, "commit", "--allow-empty", "-q", "-m", "first")
    const linked = join(scratch, "turns-one-linked")
    await sh(one, "worktree", "add", "-q", "--detach", linked)
    const traces = []
    const writes = new Git({ trace: (trace) => traces.push({ ...trace, end: performance.now() }) })
    // `update-ref --stdin` holds the repository's turn until its input ends.
    const input = new PassThrough()
    const holding = writes.run({ cwd: one, args: ["update-ref", "--stdin"], input })
    await settle()
    const order = []
    const behind = [
      writes.output(linked, ["branch", "--no-track", "from-linked", "HEAD"]).then(() => order.push("from-linked")),
      writes.output(one, ["branch", "--no-track", "from-main", "HEAD"]).then(() => order.push("from-main")),
    ]
    await settle()
    assert.deepEqual(order, [], "a write from the main checkout or a linked worktree waits for the one under way")
    assert.equal(writes.activity().writesQueued, 2)
    assert.match(await writes.readOutput(one, ["rev-parse", "HEAD"]), /^[0-9a-f]{40}$/, "a read doesn't wait")
    await writes.output(other, ["branch", "--no-track", "elsewhere", "HEAD"])
    assert.equal(await writes.readOutput(other, ["branch", "--list", "elsewhere"]), "elsewhere", "another repository's write doesn't wait")
    input.end("create refs/heads/held HEAD\n")
    await holding
    await Promise.all(behind)
    assert.deepEqual(order, ["from-linked", "from-main"], "they go in the order asked")
    assert.equal(writes.activity().writesQueued, 0)
    // In the repository's own turn: each write began after the last one ended.
    const own = traces.filter((trace) => trace.write && trace.cwd !== other).sort((a, b) => a.end - b.end)
    assert.equal(own.length, 3)
    for (let at = 1; at < own.length; at += 1) assert.ok(own[at].end - own[at].ms >= own[at - 1].end, `${own[at].args.join(" ")} began before ${own[at - 1].args.join(" ")} ended`)
    writes.close()
  })

  await test("a write that waits too long for its repository fails, naming what held it, and the line goes on", async () => {
    const { PassThrough } = await import("node:stream")
    const root = await repository("turn-wait")
    await sh(root, "commit", "--allow-empty", "-q", "-m", "first")
    // The test says when a write's wait has run out, in the order they began waiting: no clock decides it. With a real
    // 0.3 s bound, the write behind ran out too whenever update-ref took longer to exit than the gap between the two.
    const waits = []
    const writes = new Git({
      writeTurnWait: (ms, waited) => {
        const wait = { ms, waited, cancelled: false }
        waits.push(wait)
        return () => { wait.cancelled = true }
      },
    })
    const input = new PassThrough()
    const holding = writes.run({ cwd: root, args: ["update-ref", "--stdin"], input })
    const gaveUp = writes.output(root, ["branch", "--no-track", "gave-up", "HEAD"])
    // Asked for behind the one that gives up: it waits only for the write under way.
    const behind = writes.output(root, ["branch", "--no-track", "behind", "HEAD"])
    assert.deepEqual(waits.map((wait) => wait.ms), [60_000, 60_000], "each write behind another waits, for a minute at most")
    waits[0].waited()
    await assert.rejects(gaveUp, (error) => error instanceof GitError && error.kind === "timeout" && /waited 60 s for the repository's earlier writes, behind git update-ref/.test(error.message))
    assert.ok(waits[0].cancelled, "the wait that ran out is called off")
    assert.ok(!waits[1].cancelled, "the write behind it still waits for update-ref")
    input.end("create refs/heads/held HEAD\n")
    await holding
    await behind
    assert.ok(waits[1].cancelled, "its turn came, and its wait was called off")
    assert.equal(await writes.readOutput(root, ["branch", "--list", "behind"]), "behind")
    assert.equal(await writes.readOutput(root, ["branch", "--list", "gave-up"]), "", "the write that gave up never ran")
    writes.close()
  })

  await test("a write waits out a ref lock another program holds, and names it when it stays", async () => {
    const root = await repository("held-lock")
    await sh(root, "commit", "--allow-empty", "-q", "-m", "first")
    await sh(root, "branch", "held")
    const lock = join(root, ".git", "refs", "heads", "held.lock")
    // An agent's own Git, holding the branch for half a second: Git's default 100 ms wait failed this delete.
    await writeFile(lock, "")
    setTimeout(() => { void unlink(lock) }, 500)
    await sh(root, "branch", "-D", "held")
    assert.equal(await sh(root, "branch", "--list", "held"), "")
    await sh(root, "branch", "stuck")
    await writeFile(join(root, ".git", "refs", "heads", "stuck.lock"), "")
    const began = performance.now()
    await assert.rejects(sh(root, "branch", "-D", "stuck"), (error) => error instanceof GitError && /stuck\.lock/.test(error.stderr))
    assert.ok(performance.now() - began >= 2_500, "it waited before giving up")
  })

  await test("staging recovers only confirmed dead Mako owners, including interrupted recovery", async () => {
    const root = await repository("dead-owner")
    const repo = await runner.openRepository(root)
    await writeFile(join(root, "file"), "contents")
    const host = await lockHost(repo.gitDir)
    const pid = host.child.pid
    await stopHost(host)
    const owner = () => ({ owner: "mako-snapshots", pid, token: randomUUID() })
    const abandoned = owner()
    await writeFile(join(repo.gitDir, "index.lock"), JSON.stringify(abandoned))
    await writeFile(join(repo.gitDir, "mako-snapshots.lock"), JSON.stringify(owner()))
    const guards = []
    let previous = abandoned
    for (let depth = 0; depth < 6; depth++) {
      const guard = `mako-index-recover-${previous.token}.lock`
      guards.push(guard)
      const interrupted = owner()
      await writeFile(join(repo.gitDir, guard), JSON.stringify(interrupted))
      previous = interrupted
    }
    await repo.stage(["file"])
    assert.equal(await sh(root, "show", ":file"), "contents")
    for (const name of ["index.lock", "mako-snapshots.lock", "mako-index-write.lock", ...guards]) {
      await assert.rejects(readFile(join(repo.gitDir, name)), { code: "ENOENT" })
    }
  })

  await test("foreign, malformed, remote-host and live owners remain untouched; a failed action runs once", async () => {
    const root = await repository("foreign-lock")
    const repo = await runner.openRepository(root)
    await writeFile(join(root, "file"), "contents")
    const path = join(repo.gitDir, "index.lock")
    for (const bytes of ["external git lock", "{", JSON.stringify({ owner: "someone-else", pid: process.pid, token: randomUUID() })]) {
      await writeFile(path, bytes)
      await assert.rejects(repo.stage(["file"]))
      assert.equal(await readFile(path, "utf8"), bytes)
    }
    await unlink(path)
    const elsewhere = await lockHost(repo.gitDir)
    await stopHost(elsewhere)
    for (const owner of [
      { owner: "mako-snapshots", pid: process.pid, token: randomUUID() },
      { owner: "mako-snapshots", pid: elsewhere.child.pid, token: randomUUID(), host: "another-machine.invalid" },
    ]) {
      const bytes = JSON.stringify(owner)
      await writeFile(path, bytes)
      let calls = 0
      await assert.rejects(git.withIndexWriteLock(repo.gitDir, async () => { calls++ }, 50), /workspace is busy/)
      assert.equal(calls, 0)
      assert.equal(await readFile(path, "utf8"), bytes)
      await unlink(path)
    }
    const foreign = join(repo.gitDir, "mako-index-write.lock")
    await writeFile(foreign, "unrecognized owner")
    await assert.rejects(git.withIndexWriteLock(repo.gitDir, async () => assert.fail("foreign coordination cannot be bypassed"), 50), /workspace is busy/)
    assert.equal(await readFile(foreign, "utf8"), "unrecognized owner")
    await unlink(foreign)
    let calls = 0
    await assert.rejects(git.withIndexWriteLock(repo.gitDir, async () => { calls++; throw new Error("mutation failed") }), /mutation failed/)
    assert.equal(calls, 1)
    await repo.stage(["file"])
  })

  await test("a checkpoint reserves the real index against external Git and releases it even on failure", async () => {
    const root = await repository("reserved-index")
    const repo = await runner.openRepository(root)
    await writeFile(join(root, "file"), "contents")
    await assert.rejects(repo.withLockedIndex(async () => {
      const owner = JSON.parse(await readFile(join(repo.gitDir, "index.lock"), "utf8"))
      assert.equal(owner.owner, "mako-git-index")
      assert.equal(owner.pid, process.pid)
      await assert.rejects(sh(root, "add", "file"), /index.lock/)
      throw new Error("checkpoint failed")
    }), /checkpoint failed/)
    await assert.rejects(readFile(join(repo.gitDir, "index.lock")), { code: "ENOENT" })
    await repo.stage(["file"])
    assert.equal(await sh(root, "show", ":file"), "contents")
  })

  await test("another host waits before staging and resumes after release; a crashed host is reclaimed", async () => {
    const root = await repository("cross-host")
    const repo = await runner.openRepository(root)
    await writeFile(join(root, "file"), "contents")
    const host = await lockHost(repo.gitDir)
    try {
      let calls = 0
      await assert.rejects(git.withIndexWriteLock(repo.gitDir, async () => { calls++ }, 50), /workspace is busy/)
      assert.equal(calls, 0)
      const staging = repo.stage(["file"])
      host.child.send("release")
      assert.equal((await host.exited)[0], 0)
      await staging
      assert.equal(await sh(root, "show", ":file"), "contents")
    } finally { await stopHost(host) }
    const crashed = await lockHost(repo.gitDir)
    await stopHost(crashed)
    await writeFile(join(root, "file"), "after crash")
    await repo.stage(["file"])
    assert.equal(await sh(root, "show", ":file"), "after crash")
  })

  await test("simultaneous reclaimers never remove the next host's lock", async () => {
    const root = await repository("recovery-race")
    const repo = await runner.openRepository(root)
    const deadHost = await lockHost(repo.gitDir)
    await stopHost(deadHost)
    const results = await Promise.allSettled(Array.from({ length: 8 }, async () => {
      const host = await lockHost(repo.gitDir)
      try {
        const owner = JSON.parse(await readFile(join(repo.gitDir, "mako-index-write.lock"), "utf8"))
        assert.equal(owner.pid, host.child.pid, "the current host still owns its lock")
        host.child.send("release")
        assert.equal((await host.exited)[0], 0)
      } finally { await stopHost(host) }
    }))
    for (const result of results) if (result.status === "rejected") throw result.reason
  })

  await test("porcelain v2 parses headers, changes, conflicts, untracked files and non-UTF-8 names", () => {
    const records = [
      "# branch.oid 0123456789012345678901234567890123456789",
      "# branch.head feature",
      "# branch.upstream origin/feature",
      "# branch.ab +2 -3",
      "1 .M N... 100644 100644 100644 aaaa aaaa src/a b.ts",
      "1 A. N... 000000 100644 100644 0000 bbbb new.ts",
      "1 D. S..M 160000 000000 000000 cccc 0000 vendor/sub",
      "u UU N... 100644 100644 100644 100644 a b c conflicted.ts",
      "? notes.md",
    ]
    const bytes = Buffer.concat([Buffer.from(records.join("\0") + "\0"), Buffer.from("? caf"), Buffer.from([0xe9, 0]), Buffer.from("")])
    const { head, entries } = parseStatus(bytes)
    assert.deepEqual(head, { oid: "0123456789012345678901234567890123456789", branch: "feature", upstream: "origin/feature", ahead: 2, behind: 3 })
    assert.deepEqual(entries.map((entry) => [entry.path, entry.index, entry.worktree, entry.untracked, entry.conflicted, entry.submodule]), [
      ["src/a b.ts", null, "modified", false, false, false],
      ["new.ts", "added", null, false, false, false],
      ["vendor/sub", "deleted", null, false, false, true],
      ["conflicted.ts", "modified", "modified", false, true, false],
      ["notes.md", null, "added", true, false, false],
      ["caf\ufffd", null, "added", true, false, false],
    ])
    assert.deepEqual(entries.at(-1).raw, Buffer.from([0x63, 0x61, 0x66, 0xe9]), "a name that isn't UTF-8 keeps its bytes")
    assert.deepEqual(parseStatus(Buffer.from("# branch.oid (initial)\0# branch.head (detached)\0")).head, { oid: null, branch: null, upstream: null, ahead: 0, behind: 0 })
  })

  await test("only full status reads on macOS disable parallel index preloading", async () => {
    const root = await repository("preload")
    await mkdir(join(root, "nested"))
    await writeFile(join(root, ".gitignore"), "*.log\n")
    await writeFile(join(root, "old"), "before\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "base")
    await sh(root, "config", "core.preloadIndex", "true")
    await sh(root, "mv", "old", "nested/moved")
    await writeFile(join(root, "nested/moved"), "after\n")
    await writeFile(join(root, "nested/new"), "new\n")
    await writeFile(join(root, "nested/ignored.log"), "ignored\n")
    const { processRunner } = await import("../dist/process-runner.js")
    const launches = []
    const reads = new Git({ processes: {
      spawn(command, args, options) {
        launches.push(args)
        return processRunner.spawn(command, args, options)
      },
      close: processRunner.close,
    } })
    const args = ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--no-renames"]
    const before = await readFile(join(root, ".git/index"))
    const full = await reads.run({ cwd: root, args, read: true })
    const reference = await reads.run({ cwd: root, args: ["-c", "core.preloadIndex=true", ...args], read: true })
    assert.deepEqual(full.stdout, reference.stdout)
    assert.deepEqual(await readFile(join(root, ".git/index")), before)
    await reads.run({ cwd: root, args: [...args, "--", "nested"], read: true })
    await reads.run({ cwd: root, args })
    assert.deepEqual(launches.map(words => words.includes("core.preloadIndex=false")), [process.platform === "darwin", false, false, false])
    assert.equal(await sh(root, "config", "core.preloadIndex"), "true")
    reads.close()
  })

  await test("a watched repository reads only changed paths, and always agrees with a full read", async () => {
    const root = await repository("incremental")
    await writeFile(join(root, "keep.txt"), "keep\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    const repo = await runner.openRepository(root)
    assert.equal(repo.root, root)
    const release = repo.watch()
    let seed = 7
    const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    const names = ["a.txt", "b.txt", "dir/c.txt", "dir/deep/d.txt", "keep.txt", "ignored.log", "e f.txt"]
    let partial = 0
    const counted = []
    heard = (trace) => { if (trace.command === "status") counted.push(trace.args.includes("--") ? "partial" : "full") }
    for (let step = 0; step < 120; step += 1) {
      const name = names[random(names.length)]
      const path = join(root, name)
      const touched = [name]
      switch (random(7)) {
        case 0:
        case 1:
          await mkdir(join(path, ".."), { recursive: true })
          await writeFile(path, `step ${step}\n`)
          break
        case 2:
          await unlink(path).catch(() => {})
          break
        case 3:
          await sh(root, "add", "-A", "--", name).catch(() => {})
          touched.push(".git/index")
          break
        case 4:
          await sh(root, "reset", "-q", "--", name).catch(() => {})
          touched.push(".git/index")
          break
        case 5:
          await writeFile(join(root, ".gitignore"), random(2) ? "*.log\n" : "")
          touched.splice(0, 1, ".gitignore")
          break
        case 6:
          await sh(root, "commit", "-qam", `step ${step}`).catch(() => {})
          touched.push(".git/index", ".git/refs/heads/main")
          break
      }
      repo.changed(touched)
      const kept = (await repo.status()).entries.map(({ raw: _raw, ...entry }) => entry)
      const fresh = (await fullEntries(root)).map(({ raw: _raw, ...entry }) => entry)
      assert.deepEqual(kept, fresh, `step ${step}: kept status matches a full read`)
    }
    partial = counted.filter((kind) => kind === "partial").length
    assert.ok(partial > 30, `most reads were limited to the changed paths (${partial} of ${counted.length})`)
    const before = counted.length
    await repo.status()
    await repo.status()
    assert.equal(counted.length, before, "with no change, status is answered from memory")
    heard = () => {}
    release()
  })

  await test("Git's own folder: objects and locks are noise, the index and HEAD are not", async () => {
    const repo = await runner.openRepository(join(scratch, "incremental"))
    const release = repo.watch()
    await repo.status()
    assert.equal(repo.changed([".git/objects/ab/cdef", ".git/index.lock", ".git/mako-index-1", ".git/FETCH_HEAD"]), false)
    assert.equal(repo.changed([".git/index"]), true)
    assert.equal(repo.changed([".git/refs/remotes/origin/main"]), true)
    release()
  })

  await test("a folder the watcher never hears is re-read on every status while Git sees files there", async () => {
    const root = await repository("unheard")
    await writeFile(join(root, "a.txt"), "a\n")
    await mkdir(join(root, "dist"))
    await writeFile(join(root, "dist", "out.js"), "1\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    const repo = await runner.openRepository(root)
    const release = repo.watch(["dist", "node_modules"])
    await repo.status()
    await writeFile(join(root, "dist", "out.js"), "2\n")
    assert.deepEqual((await repo.status()).entries.map((entry) => entry.path), ["dist/out.js"], "a tracked file in dist is read though nothing reported it")
    await sh(root, "rm", "-rq", "--cached", "dist")
    await writeFile(join(root, ".gitignore"), "dist/\n")
    await sh(root, "add", ".gitignore")
    await sh(root, "commit", "-qm", "ignore dist")
    repo.changed([".git/index"])
    await repo.status()
    await writeFile(join(root, "dist", "out.js"), "3\n")
    await writeFile(join(root, "a.txt"), "unreported\n")
    assert.deepEqual((await repo.status()).entries, [], "with dist ignored and untracked, the kept status is trusted again")
    release()
  })

  await test("a tracked build folder is re-read alone; the rest stays incremental", async () => {
    const root = await repository("tracked-build")
    await mkdir(join(root, "build"))
    await mkdir(join(root, "src"))
    await writeFile(join(root, "build", "icon.txt"), "1\n")
    await writeFile(join(root, "src", "a.ts"), "a\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    const repo = await runner.openRepository(root)
    const release = repo.watch(["build", "node_modules"])
    await repo.status()
    const reads = []
    heard = (trace) => { if (trace.command === "status") reads.push(trace.args.includes("--") ? trace.args.slice(trace.args.indexOf("--") + 1).join(" ") : "full") }
    await writeFile(join(root, "build", "icon.txt"), "2\n")
    assert.deepEqual((await repo.status()).entries.map((entry) => entry.path), ["build/icon.txt"], "an unreported change in build is found")
    await writeFile(join(root, "src", "a.ts"), "b\n")
    repo.changed(["src/a.ts"])
    assert.deepEqual((await repo.status()).entries.map((entry) => entry.path), ["build/icon.txt", "src/a.ts"])
    assert.deepEqual(reads, [":(literal)build", ":(literal)src/a.ts :(literal)build"], "no full reads")
    assert.deepEqual((await repo.diagnose()).rereads, ["build"])
    heard = () => {}
    release()
  })

  await test("diagnose shows a change no watcher reported, and nothing once it is", async () => {
    const root = await repository("doctor")
    await writeFile(join(root, "a.txt"), "a\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    const repo = await runner.openRepository(root)
    const release = repo.watch()
    await repo.status()
    await writeFile(join(root, "a.txt"), "changed\n")
    await writeFile(join(root, "new.txt"), "new\n")
    const drifted = await repo.diagnose()
    assert.equal(drifted.watchers, 1)
    assert.equal(drifted.pending, 0)
    assert.equal(drifted.heardAgoMs, null)
    assert.deepEqual(drifted.mismatches, [{ path: "a.txt", held: null, fresh: ".M" }, { path: "new.txt", held: null, fresh: "??" }])
    const told = Date.now()
    repo.changed(["a.txt", "new.txt"])
    const healed = await repo.diagnose()
    assert.equal(healed.pending, 2)
    // Heard when it was told, so no longer ago than that, however long the runner took since.
    assert.ok(healed.heardAgoMs !== null && healed.heardAgoMs <= Date.now() - told, `heard ${healed.heardAgoMs} ms ago`)
    assert.deepEqual(healed.mismatches, [])
    assert.equal(healed.held.head, healed.fresh.head)
    release()
  })

  await test("staging a staged deletion changes nothing; a path Git never knew still fails", async () => {
    const root = await repository("deletions")
    await writeFile(join(root, "gone.txt"), "x\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await sh(root, "rm", "-q", "gone.txt")
    const repo = await runner.openRepository(root)
    await repo.stage(["gone.txt"])
    assert.equal(await sh(root, "diff", "--cached", "--name-status"), "D\tgone.txt")
    await assert.rejects(repo.stage(["never.txt"]), /did not match/)
  })

  await test("a repository is found once per folder, by any name for it, and a caller's abort is its own", async () => {
    const root = await repository("lookup")
    await mkdir(join(root, "sub"))
    const alias = join(scratch, "lookup-link")
    await (await import("node:fs/promises")).symlink(root, alias)
    const spawned = []
    heard = (trace) => spawned.push(trace.command)
    const [aborted, ...found] = await Promise.allSettled([runner.openRepository(join(alias, "sub"), AbortSignal.abort()), ...Array.from({ length: 10 }, () => runner.openRepository(join(alias, "sub")))])
    assert.equal(aborted.status, "rejected")
    assert.ok(found.every((result) => result.status === "fulfilled" && result.value?.root === root))
    assert.equal(runner.knownRepository(join(alias, "sub")), found[0].value, "once found, a folder resolves without waiting")
    assert.equal(runner.knownRepository(alias), undefined, "another folder is looked up on its own")
    assert.equal(spawned.filter((command) => command === "rev-parse").length, 1, "ten callers share one lookup")
    heard = () => {}
  })

  await test("a folder in no repository is asked about once, and again only once a .git is above it", async () => {
    const folder = join(scratch, "outside", "inner")
    await mkdir(folder, { recursive: true })
    const asked = []
    heard = (trace) => { if (trace.command === "rev-parse") asked.push(trace.cwd) }
    assert.equal(await runner.openRepository(folder), null)
    assert.equal(asked.length, 1)
    for (let again = 0; again < 5; again += 1) assert.equal(await runner.openRepository(folder), null)
    assert.equal(asked.length, 1, "asking again started no Git")
    // A folder that isn't there fails the same way, and is asked about once too.
    const missing = join(scratch, "outside", "missing")
    assert.equal(await runner.openRepository(missing), null)
    const tried = asked.length
    for (let again = 0; again < 3; again += 1) assert.equal(await runner.openRepository(missing), null)
    assert.equal(asked.length, tried, "nor is one that isn't there tried again")
    await runner.text({ cwd: join(scratch, "outside"), args: ["init", "-q", "-b", "main"] })
    const repo = await runner.openRepository(folder)
    assert.equal(repo?.root, join(scratch, "outside"), "a repository made above it since is found")
    heard = () => {}
  })

  await test("previews: whole small files, patches for long ones, binary, untracked and commits", async () => {
    const root = await repository("previews")
    await writeFile(join(root, "small.txt"), "one\ntwo\n")
    await writeFile(join(root, "long.txt"), Array.from({ length: 3_000 }, (_, i) => `line ${i}`).join("\n") + "\n")
    await writeFile(join(root, "image.bin"), Buffer.from([0, 1, 2, 3]))
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await writeFile(join(root, "small.txt"), "one\nTWO\n")
    await writeFile(join(root, "long.txt"), Array.from({ length: 3_000 }, (_, i) => (i === 1500 ? "changed" : `line ${i}`)).join("\n") + "\n")
    await writeFile(join(root, "image.bin"), Buffer.from([0, 9, 9]))
    await writeFile(join(root, "untracked.txt"), Array.from({ length: 2_500 }, (_, i) => `u ${i}`).join("\n"))
    const repo = await runner.openRepository(root)
    assert.deepEqual(await repo.preview("small.txt", { kind: "worktree" }), { kind: "files", before: "one\ntwo\n", after: "one\nTWO\n" })
    const long = await repo.preview("long.txt", { kind: "worktree" })
    assert.equal(long.kind, "patch")
    assert.match(long.patch, /^-line 1500\n\+changed$/m)
    assert.equal(long.limited, false)
    assert.deepEqual(await repo.preview("image.bin", { kind: "worktree" }), { kind: "binary", mime: null, before: { bytes: 4 }, after: { bytes: 3 } }, "a binary file shows each side's size")
    const untracked = await repo.preview("untracked.txt", { kind: "worktree" })
    assert.equal(untracked.kind, "patch")
    assert.equal(untracked.limited, true, "a patch past 1,000 lines is cut and says so")
    assert.equal(untracked.patch.split("\n").length - 1, 1_000)
    const [head] = await log(runner, root, 1)
    assert.deepEqual(await repo.preview("small.txt", { kind: "commit", oid: head.oid }), { kind: "files", before: null, after: "one\ntwo\n" })
    assert.deepEqual(await commitFiles(runner, root, head.oid), [{ path: "image.bin", change: "added", lines: null }, { path: "long.txt", change: "added", lines: { insertions: 3_000, deletions: 0 } }, { path: "small.txt", change: "added", lines: { insertions: 2, deletions: 0 } }])
    const many = await Promise.all(Array.from({ length: 40 }, () => repo.preview("small.txt", { kind: "commit", oid: head.oid })))
    assert.ok(many.every((preview) => preview.kind === "files"), "one object reader answers concurrent previews")
    assert.throws(() => repo.path("../outside"), GitError)
    assert.deepEqual((await listFiles(runner, root)).sort(), ["image.bin", "long.txt", "small.txt", "untracked.txt"])
    assert.ok((await grep(runner, root, "TWO", { caseSensitive: true })).includes("small.txt:2:TWO"))
  })

  await test("images carry both sides to show; a scope compares any commit with the working tree", async () => {
    const root = await repository("images")
    const pixel = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex")
    await writeFile(join(root, "logo.png"), pixel)
    await writeFile(join(root, "notes.txt"), "first\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "first")
    const [first] = await log(runner, root, 1)
    await writeFile(join(root, "notes.txt"), "second\n")
    await sh(root, "commit", "-qam", "second")
    await writeFile(join(root, "notes.txt"), "third\n")
    await writeFile(join(root, "logo.png"), Buffer.concat([pixel, Buffer.from([1])]))
    await writeFile(join(root, "big.png"), Buffer.alloc(5 * 1024 * 1024, 1))
    const repo = await runner.openRepository(root)
    const logo = await repo.preview("logo.png", { kind: "worktree" })
    assert.equal(logo.kind, "binary")
    assert.equal(logo.mime, "image/png")
    assert.deepEqual([logo.before.bytes, logo.after.bytes], [pixel.length, pixel.length + 1])
    assert.ok(logo.before.image.equals(pixel) && logo.after.image.length === pixel.length + 1, "both images are read whole")
    assert.deepEqual(await repo.preview("big.png", { kind: "worktree" }), { kind: "binary", mime: "image/png", before: null, after: { bytes: 5 * 1024 * 1024 } }, "an image past 4 MB shows its size alone")
    assert.deepEqual(await repo.preview("notes.txt", { kind: "worktree" }), { kind: "files", before: "second\n", after: "third\n" })
    assert.deepEqual(await repo.preview("notes.txt", { kind: "since", oid: first.oid }), { kind: "files", before: "first\n", after: "third\n" }, "since a commit spans every commit after it and what isn't committed")
  })

  await test("a renamed file reads its earlier side where it was, whole or as one patch", async () => {
    const root = await repository("renamed")
    const long = Array.from({ length: 3_000 }, (_, line) => `line ${line}`).join("\n") + "\n"
    await writeFile(join(root, "old.txt"), "kept\n")
    await writeFile(join(root, "old-long.txt"), long)
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "first")
    const [first] = await log(runner, root, 1)
    await sh(root, "mv", "old.txt", "new.txt")
    await sh(root, "mv", "old-long.txt", "new-long.txt")
    await writeFile(join(root, "new.txt"), "kept\nmoved\n")
    await writeFile(join(root, "new-long.txt"), long.replace("line 1500\n", "line 1500 moved\n"))
    const repo = await runner.openRepository(root)
    const since = { kind: "since", oid: first.oid }
    assert.deepEqual(await repo.preview("new.txt", since), { kind: "files", before: null, after: "kept\nmoved\n" }, "without its old path a rename reads as new")
    assert.deepEqual(await repo.preview("new.txt", since, "old.txt"), { kind: "files", before: "kept\n", after: "kept\nmoved\n" })
    const patch = await repo.preview("new-long.txt", since, "old-long.txt")
    assert.equal(patch.kind, "patch")
    assert.match(patch.patch, /^rename from old-long\.txt$/m)
    assert.match(patch.patch, /^\+line 1500 moved$/m)
    assert.doesNotMatch(patch.patch, /^\+line 0$/m, "a large rename patches only what changed")
    await assert.rejects(repo.preview("new.txt", since, "../outside"), GitError)
  })

  await test("previews share one cache; a repository nobody uses is closed", async () => {
    const root = await repository("idle")
    await writeFile(join(root, "a.txt"), "a\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "a")
    const before = runner.repositories().open
    const repo = await runner.openRepository(root)
    assert.equal(runner.repositories().open, before + 1)
    const [head] = await log(runner, root, 1)
    await repo.preview("a.txt", { kind: "commit", oid: head.oid })
    const diagnosis = await repo.diagnose()
    assert.equal(diagnosis.previews.count, 1)
    assert.ok(diagnosis.previews.allBytes >= diagnosis.previews.bytes, "the shared budget counts every repository")
    const release = repo.watch()
    runner.sweep(Date.now() + 10 * 60_000)
    assert.equal(await runner.openRepository(root), repo, "a watched repository stays open")
    release()
    runner.sweep(Date.now() + 10 * 60_000)
    const reopened = await runner.openRepository(root)
    assert.notEqual(reopened, repo, "an idle one is closed and opened afresh")
    assert.equal((await reopened.diagnose()).previews.count, 0, "with nothing cached")
  })

  await test("discard puts files back as HEAD has them and keeps what it took in the stash", async () => {
    const root = await repository("discard")
    await writeFile(join(root, "edited.txt"), "original\n")
    await writeFile(join(root, "kept.txt"), "original\n")
    await writeFile(join(root, "removed.txt"), "original\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    const repo = await runner.openRepository(root)
    await assert.rejects(repo.discard(["edited.txt"], "Mako discarded edited.txt"), /no changes/, "a clean file has nothing to discard")
    await writeFile(join(root, "edited.txt"), "edited\n")
    await writeFile(join(root, "kept.txt"), "kept edit\n")
    await unlink(join(root, "removed.txt"))
    await writeFile(join(root, "staged.txt"), "staged new\n")
    await sh(root, "add", "staged.txt")
    await writeFile(join(root, "untracked.txt"), "untracked\n")
    const { stash } = await repo.discard(["edited.txt", "removed.txt", "staged.txt", "untracked.txt"], "Mako discarded 4 files")
    assert.match(stash, /^[0-9a-f]{40}$/)
    assert.deepEqual((await repo.status()).entries.map((entry) => entry.path), ["kept.txt"], "only the file left alone still shows a change")
    assert.equal(await sh(root, "show", ":edited.txt"), "original")
    assert.match(await sh(root, "stash", "list"), /Mako discarded 4 files/)
    await writeFile(join(root, "other.txt"), "made after\n")
    await sh(root, "stash", "push", "--quiet", "--include-untracked", "--", "other.txt")
    await repo.restoreDiscarded(stash)
    assert.equal(await sh(root, "stash", "list"), "stash@{0}: WIP on main: " + (await sh(root, "log", "-1", "--format=%h %s")), "undo pops its own entry, not the newest")
    assert.equal(await sh(root, "diff", "--cached", "--name-only"), "staged.txt", "and what was staged is staged again")
    assert.deepEqual((await repo.status()).entries.map((entry) => entry.path).sort(), ["edited.txt", "kept.txt", "removed.txt", "staged.txt", "untracked.txt"], "popping the stash brings every change back")
  })

  await test("changed since a branch: commits after it, uncommitted and untracked files", async () => {
    const root = await repository("since")
    await writeFile(join(root, "base.txt"), "base\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "base")
    await sh(root, "checkout", "-qb", "feature")
    await writeFile(join(root, "committed.txt"), "committed\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "feature")
    await writeFile(join(root, "base.txt"), "edited\n")
    await writeFile(join(root, "new.txt"), "new\n")
    const since = await git.changedSince(runner, root, "main")
    assert.deepEqual(since.files, [
      { path: "base.txt", change: "modified", lines: { insertions: 1, deletions: 1 } },
      { path: "committed.txt", change: "added", lines: { insertions: 1, deletions: 0 } },
      { path: "new.txt", change: "added", lines: { insertions: 1, deletions: 0 } },
    ])
    assert.equal(since.base, (await sh(root, "rev-parse", "main")).trim())
    assert.equal(await git.changedSince(runner, root, "no-such-branch"), null)
    assert.equal(await git.changedSince(runner, root, "--output=x"), null, "a ref can't be an option")
  })

  await test("staging, unstaging and committing, before and after the first commit", async () => {
    const root = await repository("staging")
    const repo = await runner.openRepository(root)
    await writeFile(join(root, "a.txt"), "a\n")
    await writeFile(join(root, "b.txt"), "b\n")
    await repo.stage(["a.txt"])
    assert.deepEqual((await repo.status()).entries.map((entry) => [entry.path, entry.index]), [["a.txt", "added"], ["b.txt", null]])
    await repo.unstage(["a.txt"])
    assert.ok((await repo.status()).entries.every((entry) => entry.untracked), "unstaging before the first commit leaves the file untracked")
    await repo.commit({ message: "Add both files\n" })
    assert.equal((await repo.status()).entries.length, 0, "a commit with nothing staged commits everything")
    await writeFile(join(root, "a.txt"), "a2\n")
    await repo.stageAll()
    await repo.unstageAll()
    assert.deepEqual((await repo.status()).entries.map((entry) => [entry.index, entry.worktree]), [[null, "modified"]])
    await repo.stage(["a.txt"])
    await repo.commit({ message: "Amend", amend: true })
    assert.equal((await log(runner, root, 5)).length, 1, "amend rewrites the last commit")
    await assert.rejects(repo.commit({ message: "  " }), /Write a commit message/)
    await assert.rejects(repo.commit({ message: "bad\u0007" }), /control characters/)
    let finished = false
    const slow = repo.write(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); finished = true })
    await repo.settled()
    assert.ok(finished, "settled waits for queued writes")
    await slow
  })

  await test("remotes: fetch, fast-forward pull, publishing and pushing", async () => {
    const origin = join(scratch, "origin.git")
    await runner.text({ cwd: scratch, args: ["init", "-q", "--bare", "-b", "main", origin] })
    const root = await repository("local")
    await writeFile(join(root, "a.txt"), "a\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await sh(root, "remote", "add", "origin", origin)
    const repo = await runner.openRepository(root)
    await push(repo, "main")
    assert.equal((await repo.status()).head.upstream, "origin/main", "publishing sets the upstream")
    const peer = join(scratch, "peer")
    await runner.text({ cwd: scratch, args: ["clone", "-q", origin, peer] })
    await writeFile(join(peer, "b.txt"), "b\n")
    await sh(peer, "add", ".")
    await sh(peer, "commit", "-qm", "peer")
    await sh(peer, "push", "-q")
    await remote(repo, "fetch", null)
    const status = await repo.status()
    assert.equal(status.head.behind, 1)
    await assert.rejects(remote(repo, "pull", { branch: "main", head: "0".repeat(40) }), /HEAD or branch changed/)
    await remote(repo, "pull", { branch: "main", head: status.head.oid })
    assert.equal((await repo.status()).head.behind, 0)
    await writeFile(join(root, "c.txt"), "c\n")
    await repo.commit({ message: "Add c" })
    await push(repo, "main")
    assert.equal((await repo.status()).head.ahead, 0)
    await assert.rejects(remote(repo, "abort", { branch: "main", head: (await repo.head()).oid }), /no operation to abort/)
  })

  /** A model that answers from the request, as a real one would, counting what it was asked. */
  function fakeModel(options = {}) {
    const calls = []
    return {
      calls,
      identity: options.identity ?? "fake",
      contextTokens: options.contextTokens ?? 16_000,
      async complete(request) {
        calls.push(request)
        if (options.tooLong && request.prompt.length > options.tooLong) throw Object.assign(new Error("too long"), { tooLong: true })
        const schema = JSON.stringify(request.schema)
        if (schema.includes('"summary"')) return JSON.stringify({ summary: `summary of ${request.prompt.length} bytes` })
        if (options.inspect && schema.includes('"inspect"') && !calls.some((call) => call.prompt.includes('"id":"inventory"'))) {
          return JSON.stringify({ action: "inspect", result: null, requests: [{ kind: "inventory", offset: 0, limit: 200 }], notes: "read the file list" })
        }
        if (schema.includes('"title"')) return JSON.stringify({ action: "finish", result: { title: "Add the greeting\nextra", body: "## Summary\n- Says hello" }, requests: [], notes: "" })
        return JSON.stringify({ action: "finish", result: { message: "Add the greeting" }, requests: [], notes: "" })
      },
    }
  }
  const tooLong = (error) => Boolean(error?.tooLong)

  await test("a commit draft describes exactly what is staged, and committing it commits that", async () => {
    const root = await repository("draft-staged")
    await writeFile(join(root, "base.txt"), "base\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await writeFile(join(root, "hello.txt"), "hello\n")
    await writeFile(join(root, "other.txt"), "not staged\n")
    await writeFile(join(root, ".env"), "SECRET=1\n")
    await sh(root, "add", "hello.txt", ".env")
    const repo = await runner.openRepository(root)
    const model = fakeModel()
    const draft = await draftCommit(repo, { model, signal: AbortSignal.timeout(30_000) })
    assert.equal(draft.snapshot.scope, "staged")
    assert.equal(draft.message, "Add the greeting")
    assert.equal(draft.files, 2)
    assert.deepEqual(draft.warnings, ["1 sensitive file: metadata included, content withheld."])
    assert.equal(model.calls.length, 1, "evidence that fits one request takes one request")
    assert.ok(!model.calls[0].prompt.includes("SECRET"), "a sensitive file's content never reaches the model")
    assert.ok(model.calls[0].instructions.includes(COMMIT_STYLE), "the default style is the text Settings shows")
    const styled = fakeModel()
    await draftCommit(repo, { model: styled, style: "Use the past tense.", signal: AbortSignal.timeout(30_000) })
    assert.ok(styled.calls[0].instructions.includes("Use the past tense.") && !styled.calls[0].instructions.includes(COMMIT_STYLE), "a person's style replaces the default")
    await writeFile(join(root, "hello.txt"), "edited after the draft\n")
    await sh(root, "add", "hello.txt")
    await assert.rejects(commitDraft(repo, draft, "Add the greeting"), /Staged changes changed since this draft/)
    assert.equal((await log(runner, root, 5)).length, 1, "nothing was committed")
    await writeFile(join(root, "hello.txt"), "hello\n")
    await sh(root, "add", "hello.txt")
    const fresh = await draftCommit(repo, { model: fakeModel(), signal: AbortSignal.timeout(30_000) })
    const oid = await commitDraft(repo, fresh, "Add the greeting")
    assert.equal(await sh(root, "show", "-s", "--format=%s", oid), "Add the greeting")
    assert.deepEqual((await repo.status()).entries.map((entry) => entry.path), ["other.txt"], "what wasn't staged stays out")
  })

  await test("a working-tree draft commits the files as drafted, or nothing once they change", async () => {
    const root = await repository("draft-worktree")
    await writeFile(join(root, "base.txt"), "base\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await writeFile(join(root, "base.txt"), "base 2\n")
    await writeFile(join(root, "new.txt"), "new\n")
    const repo = await runner.openRepository(root)
    const draft = await draftCommit(repo, { model: fakeModel(), signal: AbortSignal.timeout(30_000) })
    assert.equal(draft.snapshot.scope, "working-tree")
    assert.equal((await repo.status()).entries.filter((entry) => entry.index).length, 0, "drafting stages nothing")
    await writeFile(join(root, "new.txt"), "changed since\n")
    await assert.rejects(commitDraft(repo, draft, "Update"), /changed since this draft/)
    assert.equal((await log(runner, root, 5)).length, 1, "nothing was committed")
    const again = await draftCommit(repo, { model: fakeModel(), signal: AbortSignal.timeout(30_000) })
    await commitDraft(repo, again, "Update base and add new")
    assert.equal((await repo.status()).entries.length, 0)
    assert.equal((await log(runner, root, 5))[0].subject, "Update base and add new")
  })

  await test("large evidence is summarized in pieces, retried smaller when too long, and inspected when deep", async () => {
    const root = await repository("draft-large")
    await writeFile(join(root, "seed.txt"), "seed\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    for (let file = 0; file < 30; file += 1) await writeFile(join(root, `file-${file}.txt`), Array.from({ length: 200 }, (_, line) => `file ${file} line ${line} ${"x".repeat(40)}`).join("\n"))
    await sh(root, "add", ".")
    const repo = await runner.openRepository(root)
    const model = fakeModel({ contextTokens: 16_000 })
    const kept = new git.DraftSummaries()
    const draft = await draftCommit(repo, { model, summaries: kept, signal: AbortSignal.timeout(60_000) })
    const summaries = model.calls.filter((call) => JSON.stringify(call.schema).includes('"summary"')).length
    assert.ok(summaries > 1, `the evidence was summarized in ${summaries} requests`)
    assert.equal(draft.calls, model.calls.length)
    const cached = fakeModel({ contextTokens: 16_000 })
    await draftCommit(repo, { model: cached, summaries: kept, signal: AbortSignal.timeout(60_000) })
    assert.equal(cached.calls.length, 1, "a second draft of the same evidence reuses every summary it was given")
    const alone = fakeModel({ contextTokens: 16_000 })
    await draftCommit(repo, { model: alone, signal: AbortSignal.timeout(60_000) })
    assert.ok(alone.calls.length > 1, "a draft given no summaries makes its own")
    const shrinking = fakeModel({ contextTokens: 16_000, identity: "shrinking", tooLong: 20_000 })
    await draftCommit(repo, { model: shrinking, tooLong, signal: AbortSignal.timeout(60_000) })
    assert.ok(shrinking.calls.some((call) => call.prompt.length > 20_000) && shrinking.calls.at(-1).prompt.length <= 20_000, "a too-long request halves the pieces and starts again")
    const deep = fakeModel({ identity: "deep", inspect: true })
    await draftCommit(repo, { model: deep, mode: "deep", signal: AbortSignal.timeout(60_000) })
    assert.ok(deep.calls.some((call) => call.prompt.includes('"id":"inventory"')), "a deep draft reads the inventory it asked for")
    assert.equal(deep.calls.at(-1).reasoning, "high")
  })

  await test("a pull request draft describes the branch's commits since its base", async () => {
    const root = await repository("draft-pull")
    await writeFile(join(root, "base.txt"), "base\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await sh(root, "switch", "-q", "-c", "feature")
    await writeFile(join(root, "hello.txt"), "hello\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "Add hello")
    await writeFile(join(root, "uncommitted.txt"), "not in the pull request\n")
    const repo = await runner.openRepository(root)
    const model = fakeModel()
    const draft = await draftPullRequest(repo, "main", { model, style: "Use the template.", signal: AbortSignal.timeout(30_000) })
    assert.deepEqual([draft.title, draft.body, draft.commits, draft.files], ["Add the greeting", "## Summary\n- Says hello", 1, 1])
    assert.ok(model.calls[0].prompt.includes("Add hello") && !model.calls[0].prompt.includes("uncommitted"))
    assert.ok(model.calls[0].instructions.includes("Use the template."))
    await assert.rejects(draftPullRequest(repo, "nowhere", { model, signal: AbortSignal.timeout(30_000) }), /nowhere isn't here/)
    await sh(root, "switch", "-q", "main")
    await assert.rejects(draftPullRequest(repo, "main", { model, signal: AbortSignal.timeout(30_000) }), /no commits beyond main/)
  })

  await test("unwatched readers share queued scans and counts but see edits after either starts", async () => {
    const root = await repository("shared-reads")
    const file = join(root, "tracked")
    await writeFile(file, "base\n")
    await writeFile(join(root, ".gitignore"), "ignored\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await writeFile(file, "base\nextra\n")
    await writeFile(join(root, "ignored"), "quiet\n")

    const commands = []
    let afterRead
    class Reads extends Git {
      async run(options) {
        const result = await super.run(options)
        if (options.args.includes("status") || options.args.includes("diff")) {
          commands.push(options.args.includes("status") ? "status" : "diff")
          const edit = afterRead
          afterRead = undefined
          await edit?.()
        }
        return result
      }
    }
    const repo = await new Reads().openRepository(root)
    const statuses = await Promise.all(Array.from({ length: 10 }, () => repo.status()))
    const counts = await Promise.all(statuses.map(status => repo.lineCounts(status)))
    assert.deepEqual(commands, ["status", "diff"])
    for (const count of counts) assert.equal(count.get("tracked").insertions, 1)

    // Request the next read while Git's first answer is still on its way back.
    let next
    afterRead = async () => {
      await writeFile(join(root, "new"), "new\n")
      next = repo.status()
    }
    const before = await repo.status()
    assert.deepEqual(before.entries.map(entry => entry.path), ["tracked"])
    const after = await next
    assert.deepEqual(after.entries.map(entry => entry.path).sort(), ["new", "tracked"])
    afterRead = async () => {
      await writeFile(file, "base\nextra\nmore\n")
      next = repo.lineCounts(after)
    }
    assert.equal((await repo.lineCounts(after)).get("tracked").insertions, 1)
    assert.equal((await next).get("tracked").insertions, 2)
    assert.deepEqual(commands.slice(2), ["status", "status", "diff", "diff"])
  })

  await test("a status and a count of lines never rewrite the index", async () => {
    const root = await repository("no-refresh")
    await writeFile(join(root, "a.txt"), "one\n")
    await writeFile(join(root, "b.txt"), "b\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await writeFile(join(root, "b.txt"), "b\nmore\n")
    // A file whose stat no longer matches the index, its contents the same: what Git rewrites the index to refresh.
    await utimes(join(root, "a.txt"), 1_000_000, 1_000_000)
    const index = join(root, ".git", "index")
    const before = await readFile(index)
    const repo = await runner.openRepository(root)
    const status = await repo.status()
    assert.deepEqual(status.entries.map((entry) => entry.path), ["b.txt"])
    assert.deepEqual(Object.fromEntries(await repo.lineCounts(status)), { "b.txt": { insertions: 1, deletions: 0 } })
    assert.deepEqual(await readFile(index), before, "neither read took the index's lock or wrote it")
    // `git diff` refreshes the index unasked, whatever `--no-optional-locks` says: the same count without the option.
    await runner.run({ cwd: root, args: ["diff", "--numstat", "HEAD", "--"], read: true })
    assert.notDeepEqual(await readFile(index), before)
  })

  await test("line counts cover staged, unstaged and untracked files, and count again only what changed", async () => {
    const root = await repository("lines")
    await writeFile(join(root, "a.txt"), "one\ntwo\nthree\n")
    await writeFile(join(root, "gone.txt"), "x\ny\n")
    await writeFile(join(root, "logo.bin"), Buffer.from([1, 0, 2]))
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    const repo = await runner.openRepository(root)
    const release = repo.watch()
    await writeFile(join(root, "a.txt"), "one\n2\nthree\nfour\n")
    await sh(root, "add", "a.txt")
    await writeFile(join(root, "a.txt"), "one\n2\nthree\nfour\nfive")
    await unlink(join(root, "gone.txt"))
    await writeFile(join(root, "logo.bin"), Buffer.from([1, 0, 3]))
    await writeFile(join(root, "new.md"), "# Title\n\nbody")
    repo.changed(["a.txt", "gone.txt", "logo.bin", "new.md", ".git/index"])
    const counted = []
    heard = (trace) => { if (trace.command === "diff") counted.push(trace.args.filter((arg) => arg.startsWith(":(literal)"))) }
    let counts = await repo.lineCounts(await repo.status())
    assert.deepEqual(Object.fromEntries(counts), {
      "a.txt": { insertions: 3, deletions: 1 },
      "gone.txt": { insertions: 0, deletions: 2 },
      "logo.bin": null,
      "new.md": { insertions: 3, deletions: 0 },
    })
    await sh(root, "add", "-A")
    repo.changed([".git/index"])
    counts = await repo.lineCounts(await repo.status())
    assert.equal(counted.length, 1, "staging changes no file, so nothing is counted again")
    assert.deepEqual(counts.get("new.md"), { insertions: 3, deletions: 0 })
    await writeFile(join(root, "new.md"), "# Title\n")
    repo.changed(["new.md"])
    counts = await repo.lineCounts(await repo.status())
    assert.deepEqual(counted.at(-1), [":(literal)new.md"], "only the changed file is counted again")
    assert.deepEqual(counts.get("new.md"), { insertions: 1, deletions: 0 })
    await sh(root, "commit", "-qam", "next")
    repo.changed([".git/HEAD", ".git/index"])
    counts = await repo.lineCounts(await repo.status())
    assert.equal(counts.size, 0, "a new HEAD counts against itself")
    const files = await commitFiles(runner, root, "HEAD")
    assert.deepEqual(files.map((file) => [file.path, file.lines]), [["a.txt", { insertions: 3, deletions: 1 }], ["gone.txt", { insertions: 0, deletions: 2 }], ["logo.bin", null], ["new.md", { insertions: 1, deletions: 0 }]])
    heard = () => {}
    release()
  })

  await test("two trees compare through object stores outside the repository", async () => {
    const root = await repository("trees")
    await writeFile(join(root, "a.txt"), "one\n")
    await writeFile(join(root, "gone.txt"), "x\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    const from = await sh(root, "rev-parse", "HEAD^{tree}")
    // A tree written only to a private store, as a checkpoint is.
    const store = join(scratch, "trees-store")
    await mkdir(store, { recursive: true })
    const env = { GIT_OBJECT_DIRECTORY: store, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(root, ".git/objects"), GIT_INDEX_FILE: join(scratch, "trees-index") }
    await writeFile(join(root, "a.txt"), "one\ntwo\n")
    await writeFile(join(root, "new.md"), "# New\n")
    await unlink(join(root, "gone.txt"))
    await runner.text({ cwd: root, args: ["read-tree", "HEAD"], env })
    await runner.text({ cwd: root, args: ["add", "-A"], env })
    const to = await runner.text({ cwd: root, args: ["write-tree"], env })
    await assert.rejects(new git.TreeComparison(runner, { root, from, to }).files(), "without the store, the tree isn't there")
    const compared = new git.TreeComparison(runner, { root, from, to, stores: [store] })
    assert.deepEqual(await compared.files(), [
      { path: "a.txt", change: "modified", lines: { insertions: 1, deletions: 0 } },
      { path: "gone.txt", change: "deleted", lines: { insertions: 0, deletions: 1 } },
      { path: "new.md", change: "added", lines: { insertions: 1, deletions: 0 } },
    ])
    assert.deepEqual(await compared.preview("a.txt"), { kind: "files", before: "one\n", after: "one\ntwo\n" })
    assert.deepEqual(await compared.preview("new.md"), { kind: "files", before: null, after: "# New\n" })
    assert.throws(() => compared.preview("../outside"), GitError)
    compared.close()
  })

  await test("the default branch is read from the repository when no host names it", async () => {
    const root = await repository("default-branch")
    await writeFile(join(root, "a.txt"), "a\n")
    await sh(root, "add", ".")
    await sh(root, "commit", "-qm", "init")
    await sh(root, "branch", "-M", "trunk")
    assert.equal(await git.defaultBranch(runner, root), null, "trunk is no name Git suggests")
    await sh(root, "config", "init.defaultBranch", "trunk")
    assert.equal(await git.defaultBranch(runner, root), "trunk")
    await sh(root, "branch", "main")
    await sh(root, "config", "--unset", "init.defaultBranch")
    assert.equal(await git.defaultBranch(runner, root), "main")
    await sh(root, "update-ref", "refs/remotes/origin/develop", "HEAD")
    await sh(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop")
    assert.equal(await git.defaultBranch(runner, root), "develop", "origin's HEAD wins")
  })

  await test("sensitive names", () => {
    for (const path of [".env", "app/.env.local", "id_rsa", "keys/server.pem", "tls.key", "credentials.json"]) assert.ok(sensitivePath(path), path)
    for (const path of ["env.ts", "src/key.ts", "docs/secrets.md"]) assert.ok(!sensitivePath(path), path)
  })
} finally {
  runner.close()
  await rm(scratch, { recursive: true, force: true })
}
console.log(`${passed} @mako/git tests passed`)
