import assert from "node:assert/strict"
import type { SpawnOptions } from "node:child_process"
import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { mock } from "node:test"
import { processRunner } from "@mako/git/process-runner"
import { macPublicationHelper, publishStaged } from "@mako/host/base/rename-exclusive"

if (process.platform === "darwin") {
  const root = await mkdtemp(join(tmpdir(), "publication-"))
  const stage = join(root, "stage")
  const to = join(root, "-output")
  const helper = resolve(import.meta.dirname, "../build/mako-publish")
  const app = join(root, "Mako.app/Contents")
  assert.equal(macPublicationHelper(join(app, "Resources/app.asar/node_modules/@mako/host/dist/base/rename-exclusive.js")), join(app, "MacOS/mako-publish"))
  assert.equal(macPublicationHelper(join(root, "unrelated/rename-exclusive.js")), undefined)
  const spawn = processRunner.spawn
  const calls: string[] = []
  let interrupt = ""
  const hook = mock.method(processRunner, "spawn", (file: string, args: string[], options: SpawnOptions) => {
    calls.push(file)
    if (interrupt) return spawn("/bin/sh", ["-c", interrupt, "interrupt", file, ...args], options)
    return spawn(file, args, options)
  })
  try {
    await mkdir(stage)
    const expected = await lstat(stage, { bigint: true })
    assert(await publishStaged(stage, to, expected))
    assert.deepEqual(calls.splice(0), [helper], "build the native helper before this test")
    await rm(to, { recursive: true })
    await mkdir(stage)
    const second = await lstat(stage, { bigint: true })
    // A partial success line isn't an acknowledgement. No other process gets a second chance.
    interrupt = "printf 0"
    await assert.rejects(publishStaged(stage, to, second), { code: "EIO" })
    assert.deepEqual(calls.splice(0), [helper])
    assert.equal((await lstat(stage, { bigint: true })).ino, second.ino)
    interrupt = '"$@" >/dev/null && exit 9'
    assert(await publishStaged(stage, to, second))
    assert.deepEqual(calls, [helper])
    assert.equal((await lstat(to, { bigint: true })).ino, second.ino)
    await assert.rejects(lstat(stage), { code: "ENOENT" })
  } finally {
    hook.mock.restore()
    await rm(root, { recursive: true, force: true })
  }
}
