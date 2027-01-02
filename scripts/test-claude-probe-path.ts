import assert from "node:assert/strict"
import fs from "node:fs"
import disk, { mkdir, mkdtemp, rm } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { claudeProcessProbeFor } from "@mako/host/harnesses/claude/process-probe"

// A Windows host without a sessions registry asks the terminal CLI. Keep the disk synthetic so
// this also exercises a machine with no CLI on other platforms and never launches a real one.
const root = await mkdtemp(join(tmpdir(), "probe-path-"))
const platform = Object.getOwnPropertyDescriptor(process, "platform")!
const sync = mock.method(fs, "statSync", () => { throw new Error("missing") })
const controller = new AbortController()
let abort = false
const checks = mock.method(disk, "stat", async () => {
  if (abort) controller.abort()
  throw new Error("missing")
})
try {
  Object.defineProperty(process, "platform", { ...platform, value: "win32" })
  syncBuiltinESMExports()
  const probe = claudeProcessProbeFor(root)
  assert.deepEqual(await probe.probe(controller.signal), { kind: "unavailable", reason: "unsupported" })
  assert.equal(sync.mock.callCount(), 0, "looking for a CLI must not walk PATH on the host thread")
  assert.ok(checks.mock.callCount() > 0)
  checks.mock.resetCalls()
  abort = true
  assert.deepEqual(await probe.probe(controller.signal), { kind: "unavailable", reason: "timeout" })
  assert.ok(checks.mock.callCount() === 1, "a cancelled probe stops searching")
  checks.mock.resetCalls()
  await mkdir(join(root, ".claude", "sessions"), { recursive: true })
  assert.deepEqual(await probe.probe(new AbortController().signal), { kind: "available", sessions: [] })
  assert.equal(checks.mock.callCount(), 0, "a registry still takes precedence")
} finally {
  Object.defineProperty(process, "platform", platform)
  mock.restoreAll()
  syncBuiltinESMExports()
  await rm(root, { recursive: true, force: true })
}
