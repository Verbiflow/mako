import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { mock } from "node:test"
import { FileLockBusyError, withFileLock, withQueuedFileLock } from "@mako/host/base/file-lock"
import { windowsAccountFile } from "@mako/host/harnesses/windows-account-files"

const root = await mkdtemp(join(tmpdir(), "account-files-"))
const source = join(root, "settings.json")
const first = join(root, "one", "settings.json")
const second = join(root, "two", "settings.json")
const lock = first + ".mako-shared.lock"
const inspect = () => windowsAccountFile(source, first, { inspect: true })
const launch = (at = first) => windowsAccountFile(source, at, {})
const original = '{"theme":"light"}'
const changed = '{"theme":"dark"}'
try {
  await mkdir(join(root, "one"))
  await writeFile(source, original)
  // Exit without closing the transaction. The next launch must take the same
  // file, even if the previous host died after moving its managed copy aside.
  await launch()
  const holder = spawn(process.execPath, ["-e", `
    const db = new (require("node:sqlite").DatabaseSync)(process.argv[1])
    db.exec("BEGIN EXCLUSIVE")
    require("node:fs").renameSync(process.argv[2], process.argv[2] + ".mako-previous-fixture")
    process.stdout.write("held")
    process.stdin.resume().on("end", () => process.exit(0))
  `, lock, first], { stdio: ["pipe", "pipe", "inherit"] })
  const exited = once(holder, "exit")
  let waiting: Promise<string | null>
  try {
    await Promise.race([once(holder.stdout, "data"), exited.then(() => assert.fail("holder exited before locking"))])
    waiting = inspect()
    assert.equal(await launch(second), original)
    await writeFile(source, changed)
  } finally {
    holder.stdin.end()
    assert.equal((await exited)[0], 0)
  }
  assert.equal(await waiting, changed)
  assert.equal(await launch(), changed)
  assert.equal(await readFile(first, "utf8"), changed)

  const order: number[] = []
  const exec = mock.method(DatabaseSync.prototype, "exec")
  try {
    await Promise.all(Array.from({ length: 48 }, async (_, index) => {
      const result = windowsAccountFile(source, first, {
        check() {
          order.push(index)
          if (index === 1) throw new Error("rejected settings")
        },
      })
      if (index === 1) await assert.rejects(result, /rejected settings/)
      else assert.equal(await result, changed)
    }))
    assert.equal(exec.mock.calls.filter(call => call.arguments[0] === "BEGIN EXCLUSIVE").length, 48,
      "local waiters never poll SQLite against each other")
  } finally {
    exec.mock.restore()
  }
  assert.deepEqual(order, Array.from({ length: 48 }, (_, index) => index))

  await withQueuedFileLock(lock, async () => {
    await assert.rejects(withFileLock(lock, inspect, { waitMs: -1 }), FileLockBusyError)
    await assert.rejects(withQueuedFileLock(lock, inspect, { waitMs: 1 }), FileLockBusyError)
  })
  await writeFile(first, '{"local":true}')
  await writeFile(source, original)
  assert.deepEqual(await Promise.all([inspect(), launch(), launch(second)]), ['{"local":true}', '{"local":true}', original])
  assert.equal(await readFile(source, "utf8"), original)
  console.log("Concurrent account launches and inspections respect writer order, interruption and local edits.")
} finally {
  await rm(root, { recursive: true, force: true })
}
