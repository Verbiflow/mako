import assert from "node:assert/strict"
import { mock } from "node:test"
import { processRunner } from "@mako/git/process-runner"
import { HostStopping } from "@mako/host/base/host-stopping"
import { WINDOWS_TABLE_SCRIPT } from "@mako/host/base/process-table"
import { hostSpawn } from "@mako/host/base/host-command"
import { withHostClient } from "@mako/host/base/host-client"
import type { HostLogLine } from "@mako/host/base/host-log"
import { topic } from "@mako/host/base/topic"
import { heldLoopSlices, loopSlices, type CpuProfile } from "@mako/host/base/loop-profile"

/**
 * What the held-loop profile names (`npm run test:loop-profile`): the host's own functions, in a checkout and in the
 * installed app, where they're bundled into `dist-electron/host` or under `node_modules/@mako` and it once named
 * none, and never a dependency's.
 */
const frame = (id: number, functionName: string, url: string, children?: number[]): CpuProfile["nodes"][number] => ({ id, callFrame: { functionName, url, lineNumber: 9 }, ...(children && { children }) })
const framesAt = (url: string) => {
  const profile: CpuProfile = {
    nodes: [frame(1, "(root)", "", [2]), frame(2, "hold", url)],
    startTime: 0,
    samples: [2, 2, 2, 2],
    timeDeltas: [10_000, 10_000, 10_000, 10_000],
  }
  return loopSlices(profile, 1).flatMap((slice) => slice.frames.map(({ frame: name }) => name))
}

assert.deepEqual(framesAt("file:///work/mako/packages/host/dist/conversations/agents.js"), ["hold host/conversations/agents.js:10"], "a checkout's build")
assert.deepEqual(framesAt("file:///work/mako/packages/host/src/conversations/agents.ts"), ["hold host/conversations/agents.ts:10"], "a checkout's source")
assert.deepEqual(framesAt("file:///Applications/Mako.app/Contents/Resources/app.asar/node_modules/@mako/host/dist/conversations/agents.js"), ["hold host/conversations/agents.js:10"], "the installed app's")
assert.deepEqual(framesAt("file:///Applications/Mako.app/Contents/Resources/app.asar/dist-electron/host/chunk-63VOYIZZ.js"), ["hold host/chunk-63VOYIZZ.js:10"], "the installed app's bundled host, which named nothing")
assert.deepEqual(framesAt("file:///work/mako/dist-electron/main/entry.js"), ["hold main/entry.js:10"], "a checkout's bundled main process")
assert.deepEqual(framesAt("file:///Applications/Mako.app/Contents/Resources/app.asar/dist-electron/host/vendor/x.js"), [], "nothing below a bundle's own chunks")
assert.deepEqual(framesAt("file:///Applications/Mako.app/Contents/Resources/app.asar/node_modules/zod/index.js"), [], "a dependency's isn't ours")
assert.deepEqual(framesAt("file:///work/mako/packages/host/node_modules/zod/index.js"), [], "nor one inside a package")
assert.deepEqual(framesAt("file:///Applications/Mako.app/Contents/Resources/app.asar/node_modules/@mako/host/node_modules/zod/index.js"), [], "nor one inside an installed package")
assert.deepEqual(framesAt("node:internal/timers"), [], "nor Node's")

// What held the loop with none of the host's functions on its stack is named by its innermost frame.
const outsideOf = (nodes: CpuProfile["nodes"], samples: number[]) =>
  loopSlices({ nodes, startTime: 0, samples, timeDeltas: samples.map(() => 10_000) }, 1).flatMap((slice) => slice.outside.map(({ frame: name }) => name))
assert.deepEqual(outsideOf([frame(1, "(root)", "", [2]), frame(2, "(garbage collector)", "")], [2, 2, 2]), ["(gc)"], "garbage collection")
assert.deepEqual(outsideOf([frame(1, "(root)", "", [2]), frame(2, "statSync", "")], [2, 2, 2]), ["statSync (native)"], "a native call")
assert.deepEqual(outsideOf([frame(1, "(root)", "", [2]), frame(2, "onStreamRead", "node:internal/stream_base_commons")], [2, 2]), ["onStreamRead node:internal/stream_base_commons"], "Node's")
assert.deepEqual(outsideOf([frame(1, "(root)", "", [2]), frame(2, "emit", "file:///A/app.asar/node_modules/@scope/watch/lib/index.js")], [2, 2]), ["emit @scope/watch"], "a dependency's, by its package")
assert.deepEqual(outsideOf([frame(1, "(root)", "", [2]), frame(2, "hold", "file:///work/mako/packages/host/dist/a.js", [3]), frame(3, "all", "")], [3, 3]), [], "a native call under the host's own is the host's, named by its caller")

// The caller survives four shared wrappers, even with recursion. Inclusive times overlap.
const stack = ["belowOf", "belowOf", "hostCommand", "hostExecFile", "hostSpawn", "spawnOwned"]
const holds = heldLoopSlices({
  nodes: stack.map((name, i) => frame(i + 1, name, "file:///work/packages/host/dist/launch.js", i + 1 < stack.length ? [i + 2] : [])),
  startTime: 0, samples: [6, 6, 6], timeDeltas: [0, 125_000, 175_000],
})
assert.equal(holds.length, 1)
assert.equal(holds[0]!.ms, 300)
assert.deepEqual(holds[0]!.frames.filter(({ frame }) => frame.startsWith("belowOf ")), [{ frame: "belowOf host/launch.js:10", ms: 300 }])

// Intercept the runner itself. Even a slow throw keeps the original error and never prints the command.
const owner = new HostStopping()
const lines: HostLogLine[] = []
const unsubscribe = topic<HostLogLine>("mako:host-log").subscribe(line => lines.push(line))
let now = 0
let cpu = 0
let supported = true
let duration = 249
const failure = new Error("private error")
const clock = mock.method(performance, "now", () => now)
const thread = mock.method(process, "threadCpuUsage", () => {
  if (!supported) throw new Error("Unavailable")
  return { user: cpu, system: 0 }
})
const runner = mock.method(processRunner, "spawn", () => {
  now += duration
  cpu += 7000
  throw failure
})
try {
  const launch = (file: string, ...args: string[]) => owner.run(() => withHostClient("test", () => {
    assert.throws(() => hostSpawn("C:\\private\\" + file, [...args, "private argument"]), error => error === failure)
  }, false, "12345678-1234-4234-8234-123456789abc"))
  launch("git.exe", "ls-files")
  assert.equal(lines.length, 0)
  duration = 250
  launch("git.exe", "ls-files")
  launch("git.exe", "ls-files")
  launch("git.exe", "check-ignore")
  launch("PowerShell.exe", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_TABLE_SCRIPT)
  launch("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Get-NetTCPConnection -State Listen")
  assert.deepEqual(lines, [["git", "ls-files"], ["git", "check-ignore"], ["powershell", "processes"], ["powershell", "listeners"]]
    .map(([family, operation]) => ({ level: "warn", scope: "loop", message: "slow synchronous spawn", fields: { family, operation, elapsedMs: 250, threadCpuMs: 7 } })))
  supported = false
  launch("private.exe")
  assert.deepEqual(lines.at(-1)?.fields, { family: "other", operation: "other", elapsedMs: 250 })
  now += 10_000
  launch("git.exe", "ls-files")
  assert.equal(lines.length, 6)
  const other = new HostStopping()
  other.run(() => assert.throws(() => hostSpawn("C:\\private\\git.exe", ["ls-files"]), error => error === failure))
  assert.equal(lines.length, 7, "the second host has its own warning budget")
} finally {
  runner.mock.restore()
  thread.mock.restore()
  clock.mock.restore()
  unsubscribe()
}

console.log("loop profile: callers survive shared wrappers and slow spawns report bounded timings without command data")
