import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { createConnection } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { IntentOwner, intentStanding, processScope, takingPath } from "../dist/record-intents.js"
import { lockName, LockUnavailableError, probeLock, processStart, takeLock } from "../dist/record-locks.js"
import { claimStreamWriter, streamWriterGone } from "../dist/record-streams.js"

/**
 * The record store's background locks and a stream writer's liveness, on
 * whatever platform this runs: one holder at a time across processes, freed
 * when the holder dies however it dies, two data roots never sharing a
 * lock, and a writer gone once its process is (on Linux, also when its pid
 * was given to another process). On Linux the lock is an abstract socket:
 * no file, listed by the kernel while held. `MAKO_LOCKS_WITHOUT` says what
 * the system running it lacks, as `scripts/test-linux-locks.mjs` runs it:
 * `proc` (no /proc: no start times, locks as before) or `socket` (no
 * `AF_UNIX`: no lock can be had, and that is said, never guessed around).
 */

const without = process.env.MAKO_LOCKS_WITHOUT ?? ""
const folder = await mkdtemp(join(tmpdir(), "mako-record-locks-"))
const said = []
try {
  const path = join(folder, "backfill.lock")
  if (without === "socket") {
    await assert.rejects(takeLock(path), LockUnavailableError, "with no socket, a lock is refused by name, never taken")
    assert.equal(await probeLock(path), "unknown", "and whether another holds one can't be told")
    const owner = new IntentOwner(folder)
    assert.equal(await owner.locked(), false, "an intent's owner holds no lock, and says so")
    const intent = { id: 1, owner: owner.id, scope: processScope(), pid: process.pid, start: processStart(process.pid), locked: 0, session: "s", began: Date.now(), ended: null }
    assert.notEqual((await intentStanding(folder, intent)).state, "gone", "an owner with no lock whose pid runs isn't gone")
    const exited = spawn(process.execPath, ["-e", ""])
    await once(exited, "exit")
    assert.equal((await intentStanding(folder, { ...intent, pid: exited.pid, start: null })).state, "gone", "one whose pid has exited is")
    const writer = claimStreamWriter(join(folder, "streams"))
    assert.ok(writer && !streamWriterGone(join(folder, "streams"), writer), "stream writers need no socket")
    console.log("record locks (linux, no AF_UNIX): every take refused as LockUnavailableError; owners judged by their pid")
    await rm(folder, { recursive: true, force: true })
    process.exit(0)
  }

  const held = await takeLock(path)
  assert.ok(held, "a free lock is taken")
  assert.equal(await takeLock(path), null, "a second take in the same process is refused")
  assert.equal(await probeLock(path), "held", "a probe sees it held")
  await held.release()
  assert.equal(await probeLock(path), "free", "and free once released")

  // Two data roots, two locks: the name is the root's path, so neither shuts the other out.
  const other = join(folder, "other-root", "backfill.lock")
  assert.notEqual(lockName(path), lockName(other))
  const [first, second] = [await takeLock(path), await takeLock(other)]
  assert.ok(first && second, "two data roots' locks are held at once")
  await first.release()
  await second.release()

  if (process.platform === "linux") {
    const abstract = await takeLock(path)
    assert.equal(existsSync(path), false, "on Linux the lock makes no file")
    if (without !== "proc") {
      const name = `@${lockName(path).slice(1)}`
      assert.ok(readFileSync("/proc/net/unix", "utf8").includes(name), `the kernel lists ${name} while it's held`)
      await abstract.release()
      assert.ok(!readFileSync("/proc/net/unix", "utf8").includes(name), "and not once it's released")
    } else await abstract.release()
  }

  // Another process holds it until it's killed: no clock, no stale file.
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    const { takeLock } = await import(${JSON.stringify(new URL("../dist/record-locks.js", import.meta.url).href)})
    const lock = await takeLock(${JSON.stringify(path)})
    process.stdout.write(lock ? "held\\n" : "refused\\n")
    setInterval(() => {}, 1000)
  `], { stdio: ["ignore", "pipe", "inherit"] })
  const [answer] = await once(child.stdout, "data")
  assert.equal(String(answer).trim(), "held")
  assert.equal(await takeLock(path), null, "another process's lock is refused")
  assert.equal(await probeLock(path), "held")
  child.kill("SIGKILL")
  await once(child, "exit")
  assert.equal(await probeLock(path), "free", "a killed holder's lock is free at once")
  const after = await takeLock(path)
  assert.ok(after, "and can be taken")
  await after.release()

  // A probe never refuses an owner its lock: probes asking about the owner's lock all the while it's taken, one of
  // them under way as the take begins.
  {
    let refused = 0
    let asked = 0
    for (let each = 0; each < 100; each++) {
      const owner = new IntentOwner(folder)
      const lock = join(folder, "owners", `${owner.id}.lock`)
      let probing = true
      // Each probe gives the loop its turn: one on macOS answers at once, and would keep the take from its own.
      const loop = async () => {
        while (probing) {
          await probeLock(lock)
          asked += 1
          await new Promise((resolve) => setImmediate(resolve))
        }
      }
      const probes = [loop(), loop()]
      const asking = probeLock(lock)
      if (!(await owner.locked())) refused += 1
      probing = false
      await Promise.all([...probes, asking])
      await owner.release()
    }
    assert.ok(asked >= 100, `probed ${asked} times`)
    assert.equal(refused, 0, `owners refused their lock while it was probed: ${refused} of 100`)
  }

  // macOS: a probe that opened an owner's lock file in the instant between its making and its locking holds it as
  // the owner tries, as one holding the file at the lock's name does here; the owner takes its lock all the same.
  if (process.platform === "darwin") {
    const owner = new IntentOwner(folder)
    const lock = join(folder, "owners", `${owner.id}.lock`)
    const probe = await takeLock(lock)
    assert.ok(probe)
    assert.equal(await owner.locked(), true, "the owner holds its lock though a probe held the file at its name")
    await probe.release()
    assert.equal(await probeLock(lock), "held", "and a probe now finds it held")
    assert.deepEqual(readdirSync(join(folder, "owners")).filter((name) => name.startsWith(owner.id)), [`${owner.id}.lock`], "under its own name only")
    await owner.release()
    assert.equal(await probeLock(lock), "free")
  }

  // macOS: an owner whose taking file can't be given its lock's name (a folder is there) holds no lock, and leaves
  // neither the taking file nor its lock behind. A second name for the taking file shows its lock let go.
  if (process.platform === "darwin") {
    const owner = new IntentOwner(folder)
    const lock = join(folder, "owners", `${owner.id}.lock`)
    mkdirSync(lock, { recursive: true })
    const taking = takingPath(folder, owner.id)
    writeFileSync(taking, "")
    const other = join(folder, "taking-other-name")
    linkSync(taking, other)
    assert.equal(await owner.locked(), false, "an owner whose lock can't be named holds none")
    assert.deepEqual(readdirSync(join(folder, "owners")).filter((name) => name.startsWith(owner.id)), [`${owner.id}.lock`], "its taking file is gone")
    assert.equal(await probeLock(other), "free", "and its lock let go")
    rmSync(lock, { recursive: true })
    rmSync(other)
    await owner.release()
  }

  // Linux: a holder too busy to take connections, its backlog full, refuses a probe's with EAGAIN; it's held all the
  // same. The holder is stopped once listening, so none of its connections is taken.
  if (process.platform === "linux") {
    const path = join(folder, "backlogged.lock")
    const listening = `require("node:net").createServer().listen({ path: ${JSON.stringify(lockName(path))}, backlog: 1 }, () => process.stdout.write("listening"))`
    const holder = spawn(process.execPath, ["-e", listening], { stdio: ["ignore", "pipe", "inherit"] })
    const exited = once(holder, "exit")
    const queued = []
    // Killed however the block ends: a stopped holder outlives this process, and stays stopped where no container ends with it.
    try {
      await once(holder.stdout, "data")
      holder.kill("SIGSTOP")
      let answer = "connect"
      while (answer === "connect" && queued.length < 16) {
        const socket = createConnection(lockName(path))
        queued.push(socket)
        answer = await new Promise((resolve) => {
          socket.once("connect", () => resolve("connect"))
          socket.once("error", (error) => resolve(error.code))
        })
      }
      assert.equal(answer, "EAGAIN", `the holder's backlog fills after ${queued.length} connections`)
      assert.equal(await probeLock(path), "held", "a holder whose backlog is full holds its lock")
    } finally {
      for (const socket of queued) socket.destroy()
      holder.kill("SIGKILL")
      await exited
    }
  }

  // An intent's owner: running while its process holds its lock, gone once that process is killed.
  {
    const owner = new IntentOwner(folder)
    assert.equal(await owner.locked(), true)
    const intent = { id: 1, owner: owner.id, scope: owner.scope, pid: owner.pid, start: owner.start, locked: 1, session: "s", began: Date.now(), ended: null }
    assert.equal((await intentStanding(folder, intent)).state, "running", "this process's own intent runs")
    assert.equal((await intentStanding(folder, { ...intent, scope: `${owner.scope} elsewhere` })).state, "unknown", "one from another namespace can't be judged here")
    assert.equal((await intentStanding(folder, { ...intent, scope: "elsewhere", began: 0 })).state, "gone", "unless it's over a week old")
    await owner.release()
    const holder = spawn(process.execPath, ["--input-type=module", "-e", `
      const { IntentOwner } = await import(${JSON.stringify(new URL("../dist/record-intents.js", import.meta.url).href)})
      const owner = new IntentOwner(${JSON.stringify(folder)})
      await owner.locked()
      process.stdout.write(JSON.stringify({ id: owner.id, scope: owner.scope, pid: owner.pid, start: owner.start }) + "\\n")
      setInterval(() => {}, 1000)
    `], { stdio: ["ignore", "pipe", "inherit"] })
    const [line] = await once(holder.stdout, "data")
    const theirs = JSON.parse(String(line))
    const row = { id: 2, owner: theirs.id, scope: theirs.scope, pid: theirs.pid, start: theirs.start, locked: 1, session: "s", began: Date.now(), ended: null }
    assert.equal((await intentStanding(folder, row)).state, "running", "another process's intent runs while it holds its lock")
    holder.kill("SIGKILL")
    await once(holder, "exit")
    const gone = await intentStanding(folder, row)
    assert.equal(gone.state, "gone", "and is gone once that process is killed")
    said.push(gone.reason)
  }

  // A stream writer: this process is alive; a pid no process has is gone.
  const streams = join(folder, "streams")
  const writer = claimStreamWriter(streams)
  assert.ok(writer)
  assert.equal(streamWriterGone(streams, writer), false, "this process's writer isn't gone")
  if (process.platform === "linux" && without !== "proc") {
    assert.equal(writer.start, processStart(process.pid), "on Linux the writer names its start")
    assert.equal(streamWriterGone(streams, { ...writer, start: writer.start - 10_000 }), true, "a pid held by a process that started at another time isn't the writer")
  }
  if (without === "proc") {
    assert.equal(processStart(process.pid), null, "with no /proc, no start time")
    assert.equal(writer.start, undefined, "and a writer names none: its pid alone answers")
    assert.equal(processScope(), (await import("node:os")).hostname(), "and the scope is the machine's name alone")
  }
  const exited = spawn(process.execPath, ["-e", ""])
  await once(exited, "exit")
  if (process.platform !== "darwin") assert.equal(streamWriterGone(streams, { id: "gone-1", pid: exited.pid }), true, "an exited process's writer is gone")
  console.log(`record locks (${process.platform}${without ? `, without ${without}` : ""}): one holder across processes, freed when it dies; two roots apart; owners running and gone ("${said[0]}"); writers alive and gone`)
} finally {
  await rm(folder, { recursive: true, force: true })
}
