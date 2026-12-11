import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { NativeRuns } from "@mako/host/conversations/native-runs"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { SessionMemory } from "@mako/host/threads/session-memory"
import type { ThreadRef } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

const root = await mkdtemp(join(tmpdir(), "mako-native-shutdown-"))
const memory = new SessionMemory(join(root, "memory.sqlite"), { pid: process.pid, startedAt: Date.now(), label: "shutdown fixture" })
const unregister: (() => void)[] = []
const releases: string[] = []
/** Claims released while their child still ran: none may be, at any moment of the shutdown. */
const releasedLive: string[] = []
const directories: string[] = []
const pending: Promise<void>[] = []
const gates: (() => void)[] = []
const refs: ThreadRef[] = []
const assessments = new Map<string, () => Promise<void>>()
let failReleaseOnce = true
let claimed = 0
let built = 0
async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = performance.now() + 5_000
  while (!await predicate()) {
    assert.ok(performance.now() < deadline, "Owned work did not reach its expected boundary")
    await delay(5)
  }
}
/** Whether the fixture child a running ref started is still alive (its pid is the `ready` file it wrote). */
function childAlive(ref: ThreadRef): boolean {
  let pid: number
  try { pid = Number(readFileSync(join(dirname(ref.path), "ready"), "utf8")) } catch { return false }
  try { process.kill(pid, 0); return true } catch { return false }
}
const runs = new NativeRuns(providerHost, () => {}, {
  assessResume: async ref => {
    await assessments.get(ref.path)?.()
    return { kind: "resumable", record: "unknown" }
  },
  claimSession: ref => {
    const token = randomUUID()
    memory.hold(ref.harness, ref.nativeId, token)
    claimed++
    return () => {
      if (ref.nativeId === "release-retry" && failReleaseOnce) {
        failReleaseOnce = false
        throw new Error("Fixture ledger temporarily busy")
      }
      memory.release(ref.harness, ref.nativeId, token)
      releases.push(ref.path)
      if (childAlive(ref)) releasedLive.push(ref.path)
    }
  },
})
try {
  // Exercise the shared owner for every declared family and a future adapter,
  // without dispatching through any installed provider CLI.
  const families = [...providerHost.liveDrivers.list().map(driver => driver.provider), "future-harness"]
  for (const family of families) {
    const provider = `shutdown-fixture-${family}`
    const directory = join(root, family)
    await mkdir(directory)
    directories.push(directory)
    const phases = new Map<string, { entered: boolean; promise: Promise<void> }>()
    for (const phase of ["credential", "prepare", "build", "assessment"]) {
      const gate = Promise.withResolvers<void>()
      phases.set(phase, { entered: false, promise: gate.promise })
      gates.push(() => gate.resolve())
    }
    const block = async (phase: string) => {
      const entry = phases.get(phase)!
      entry.entered = true
      await entry.promise
    }
    // Credentials run first: use a distinct fixture runner per preparation
    // boundary so no global mutable selection can alter the admitted request.
    for (const phase of ["running", "credential", "prepare", "build", "assessment"]) {
      const id = `${provider}-${phase}`
      unregister.push(providerHost.nativeRunners.register({
        provider: id, transport: "fixture-headless", available: () => true, carries: [], fastMode: "unsupported",
        launchCredentials: { kind: "resolved", resolve: async env => {
          if (phase === "credential") await block(phase)
          return { env, credential: { kind: "unavailable", reason: "Test fixture has no native account" } }
        } },
        prepare: async options => {
          if (phase === "prepare") await block(phase)
          return { options, dropped: [] }
        },
        resume: async () => {
          if (phase === "build") await block(phase)
          built++
          return { command: process.execPath, args: [fileURLToPath(new URL("./fixtures/native-shutdown-child.mjs", import.meta.url)), directory] }
        },
        fresh: () => { throw new Error("Shutdown must not fall back to fresh dispatch") }, describe: () => ({}),
      }))
      const ref: ThreadRef = { harness: id, nativeId: family === families[0] && phase === "running" ? "release-retry" : phase, path: join(directory, phase), cwd: root }
      if (phase === "assessment") assessments.set(ref.path, () => block(phase))
      refs.push(ref)
      if (phase === "running") {
        await runs.resume(ref, "owned fixture", { captureOutput: false })
        await until(async () => { try { return Number(await readFile(join(directory, "ready"), "utf8")) > 0 } catch { return false } })
      } else {
        const request = runs.resume(ref, "must not be dispatched")
        pending.push(assert.rejects(request, /shutting down/))
        await until(() => phases.get(phase)!.entered)
      }
    }
  }
  assert.equal(claimed, families.length)
  // The drain times out while every child still runs. Its timeout is 1 ms, shorter than any step of the runner's own
  // stop (process-runner's stopGroup re-checks a group every 20 ms and sends SIGKILL 100 ms after SIGTERM), and what it
  // left is read as it rejects, before any later timer or child's close can run. Read after the children's `stopping`
  // files instead, a starved runner (CI's 2-vCPU gate) had already killed them by then and released their claims.
  const drain = runs.stop(1)
  let leftAtTimeout: { releases: number; work: number } | undefined
  // Registered first, so it runs first when the drain rejects.
  void drain.catch(() => { leftAtTimeout = { releases: releases.length, work: runs.lifecycleWork().length } })
  const failedDrain = assert.rejects(drain, /ownership was retained/)
  assert.equal(runs.stop(100), drain, "Concurrent shutdown callers join the exact drain")
  await assert.rejects(runs.resume({ ...refs[0]!, path: join(root, "late") }, "late resume"), /shutting down/)
  await failedDrain
  assert.equal(leftAtTimeout?.releases, 0, "SIGTERM and drain timeout cannot release a live child claim")
  assert.equal(leftAtTimeout?.work, families.length * 5, "A timed-out drain leaves every owned run and preparation visible")
  // Every child heard SIGTERM, or was already gone: one a loaded runner hadn't scheduled within the runner's 100 ms got
  // its SIGKILL before it could write that it heard it.
  const running = refs.filter(ref => ref.nativeId === "running" || ref.nativeId === "release-retry")
  await Promise.all(running.map(ref => until(async () => {
    try { await readFile(join(dirname(ref.path), "stopping")); return true } catch { return !childAlive(ref) }
  })))
  for (const release of gates) release()
  await Promise.all(pending)
  assert.equal(built, families.length * 3, "Late command construction may finish; admission still forbids its spawn")
  assert.equal(claimed, families.length, "No late preparation can claim a session after shutdown")
  await Promise.all(directories.map(directory => writeFile(join(directory, "release"), "release")))
  await until(() => refs.filter(ref => ref.nativeId === "running" || ref.nativeId === "release-retry").every(ref => runs.state(ref.path)?.status !== "running"))
  assert.equal(releases.length, families.length - 1)
  const retained = runs.lifecycleWork()
  assert.equal(retained.length, 1, "A failed ledger release remains visible and prevents host closure")
  assert.equal(retained[0]!.status, "finishing")
  assert.equal(retained[0]!.stoppable, false)
  await assert.rejects(runs.resume(refs[0]!, "cannot replace retained owner"), /retained ownership/)
  await runs.stop()
  assert.equal(releases.length, families.length, "Retry releases only the failed exact claim")
  assert.equal(runs.lifecycleWork().length, 0)
  await runs.stop()
  assert.equal(releases.length, families.length, "Repeated settled shutdown cannot release twice")
  assert.deepEqual(releasedLive, [], "No claim was released while its child still ran")
  console.log(`Native shutdown: ${families.length} shared families; uncaptured children, delayed close, timeout retention, late preparation fences and exact failed-release retry verified`)
} finally {
  for (const release of gates) release()
  await Promise.all(directories.map(directory => writeFile(join(directory, "release"), "release")))
  await Promise.allSettled(pending)
  await runs.stop().catch(() => {})
  for (const remove of unregister) remove()
  memory.close()
  await rm(root, { recursive: true, force: true })
}
