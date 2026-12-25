// CI starts this with Node directly, past the .npmrc that loads the guard into what npm starts: it seals itself first.
import "./lib/harness-launch-guard.mjs?seal-only"
import assert from "node:assert/strict"
import { once } from "node:events"
import { access, appendFile, cp, mkdir, mkdtemp, realpath, rm, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { ControlSessions } from "@mako/host/control/sessions"
import { ControlResidency } from "@mako/host/control/residency"
import { hostSpawn } from "@mako/host/base/host-command"
import { windowsComSpec } from "@mako/host/base/system-tools"
import { hostProcesses } from "./lib/host-processes.mjs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { ControlWorkers, readControlSession, requestControlSession, startDesktopControlSession } from "../packages/control-runtime/dist/session.js"

/**
 * A task's Local Control session starts its worker at the first call, not at
 * launch: concurrent first calls share one worker; a loaded spare makes the
 * next task's first call fast and is refilled, then stopped when quiet; a
 * worker that can't start, or loaded newer code than its host, refuses every
 * waiting call as not dispatched; a session closed unused never starts one.
 */

// An owned root keeps the proof out of other sessions' cleanup. Exercise a path with spaces.
const windows = process.platform === "win32"
const temp = windows || Buffer.byteLength(tmpdir()) <= 24 ? tmpdir() : "/tmp"
const root = await mkdtemp(join(temp, "control ! "))
const cleanup = { scope: "owned", root }
async function cli(session, args, input = "") {
  // A shell with delayed expansion enabled would strip the ! in the session path.
  const options = { stdio: ["pipe", "pipe", "inherit"], windowsHide: true }
  const child = windows
    ? hostSpawn(windowsComSpec(), ["/d", "/v:on", "/s", "/c", "mako-control.cmd", ...args], { ...options, cwd: session.launch.bin })
    : hostSpawn(session.launch.command, args, options)
  let stdout = ""
  child.stdout.setEncoding("utf8").on("data", (text) => { stdout += text })
  child.stdin.end(input)
  const [code] = await once(child, "close")
  assert.equal(code, 0)
  return JSON.parse(stdout)
}
const status = { method: "status" }
const signal = () => AbortSignal.timeout(20_000)
async function until(check, what, ms = 10_000) {
  const deadline = Date.now() + ms
  while (!check()) {
    assert.ok(Date.now() < deadline, what)
    await delay(20)
  }
}
const gone = (path) => access(path).then(() => false, () => true)
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function timed(work) {
  const started = performance.now()
  await work
  return performance.now() - started
}

// A stopped launch can finish after its successor has taken the same binding.
{
  const first = Promise.withResolvers()
  let launches = 0
  let releases = 0
  const workers = new ControlWorkers({ cleanup })
  const sessions = new ControlSessions(async () => undefined,
    (...args) => launches++ ? startDesktopControlSession(...args) : first.promise,
    workers, () => { releases++ })
  const old = sessions.startOptional("same")
  const stopped = sessions.stop("same")
  const replacement = await sessions.start("same")
  first.reject(new Error("old launch failed"))
  await Promise.all([old, stopped])
  assert.equal(sessions.get("same"), replacement)
  assert.equal(releases, 1, "late launch failure cannot revoke its successor")
  await sessions.close()
  assert.equal(releases, 2)
}

// An expired session disappears from get() before the browser has released its leases.
// A wake during that gap waits for the release, and a stop can still cancel the wake.
{
  const released = Promise.withResolvers()
  let launches = 0
  const sessions = new ControlSessions(async () => undefined, (...args) => {
    launches++
    return startDesktopControlSession(...args)
  }, new ControlWorkers({ cleanup }))
  await sessions.start("expired", undefined, () => released.promise)
  const expired = sessions.stop("expired")
  assert.equal(sessions.get("expired"), undefined)
  const cancelled = assert.rejects(sessions.start("expired"), { name: "AbortError" })
  const stopped = sessions.stop("expired")
  const waking = sessions.start("expired")
  assert.equal(sessions.running("expired"), true)
  assert.equal(launches, 1, "neither wake can overlap the old browser release")
  released.resolve()
  await Promise.all([expired, cancelled, stopped])
  const replacement = await waking
  assert.equal(sessions.get("expired"), replacement)
  assert.equal(launches, 2, "only the current wake launched")
  await sessions.close()
}

// Pause each kind of grant at its last await. Ending the launch must invalidate the
// acquisition itself, even when the same binding has already been reused.
for (const phase of ["native", "browser"]) for (const end of ["revoke", "suspend", "close"]) {
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  let issued = 0
  let revoked = 0
  const sessions = new ControlSessions(async (_id, signal) => {
    if (phase === "native") {
      entered.resolve()
      await gate.promise
      if (!signal?.aborted) issued++
    }
  }, undefined, new ControlWorkers({ cleanup }))
  const residency = new ControlResidency({
    sessions,
    grants: () => ({ mint: () => ({}), revoke() {} }),
    browser: () => undefined,
    browserAtFirstUse: () => {
      entered.resolve()
      return gate.promise
    },
    journal: () => undefined,
    notice() {},
  })
  await residency.tools("same", "fixture")
  const request = sessions.request("same", status, signal())
  const settled = Promise.allSettled([request])
  await entered.promise
  if (end === "close") await sessions.close()
  else {
    await residency[end]("same", "fixture")
    await residency.tools("same", "fixture")
  }
  gate.resolve({ mint() { issued++ }, async revoke() { revoked++ } })
  await gate.promise
  const [outcome] = await settled
  assert.equal(issued, 0, `${phase} access was minted after ${end}`)
  assert.equal(outcome.status, "rejected")
  assert.equal(outcome.reason.outcome, "not-dispatched")
  assert.equal(revoked, 0)
  if (end !== "close") {
    await sessions.request("same", status, signal())
    assert.equal(issued, phase === "native" ? 2 : 1, "the new launch acquired its own grants")
  }
  await sessions.close()
  assert.equal(revoked, end === "close" ? 0 : 1, "only the browser owner releases its grant")
}

// A worker exiting while browser access is still loading releases its exact session.
{
  const loading = Promise.withResolvers()
  const ready = Promise.withResolvers()
  let issued = 0
  const failure = Promise.withResolvers()
  const workers = new ControlWorkers({ cleanup })
  workers.take = () => ({ exited: failure.promise, stop() {} })
  const sessions = new ControlSessions(async () => undefined, undefined, workers)
  const exited = Promise.withResolvers()
  await sessions.start("broken", async (access) => {
    loading.resolve()
    await ready.promise
    if (!access.aborted) issued++
  }, exited.resolve)
  const rejected = assert.rejects(sessions.request("broken", status, signal()), { outcome: "not-dispatched" })
  await loading.promise
  failure.resolve("failed")
  await rejected
  assert.equal(await exited.promise, "failed")
  ready.resolve()
  await ready.promise
  assert.equal(issued, 0)
  await sessions.close()
}

// A bound worker keeps its program on suspend. An earlier on-demand request cannot
// take access from the next wake, even though both use this same worker.
{
  let ask
  let loads = 0
  const gate = Promise.withResolvers()
  const sessions = new ControlSessions(async () => undefined, (input, options) => {
    ask = options.wantNative
    return startDesktopControlSession(input, options)
  }, new ControlWorkers({ cleanup }), undefined, async (_id, access) => {
    await gate.promise
    access.throwIfAborted()
    loads++
    return { refused: "fixture" }
  })
  const residency = new ControlResidency({
    sessions,
    grants: () => ({ mint: () => ({}), revoke() {} }),
    browser: () => undefined,
    journal: () => undefined,
    notice() {},
  })
  const first = await residency.tools("kept", "fixture")
  await sessions.request("kept", { method: "js", code: "state.value = 42" }, signal())
  const interrupted = assert.rejects(ask(), { name: "AbortError" })
  await residency.suspend("kept", "fixture")
  assert.ok(residency.asleep("kept"))
  await assert.rejects(sessions.request("kept", status, signal()), { outcome: "not-dispatched" })
  const next = await residency.tools("kept", "fixture")
  assert.equal(next.control, first.control)
  gate.resolve()
  await interrupted
  await ask()
  assert.equal(loads, 1)
  const output = await cli({ launch: next.control }, ["exec", "--source-file", "-"], "return state.value")
  assert.equal(output.at(-1).value, 42)
  await residency.revoke("kept", "fixture")
  await sessions.close()
}

// Hold the handoff open. Neither teardown nor another session needs a ready reply from this worker.
for (const failure of ["none", "worker", "listener"]) {
  const entered = Promise.withResolvers()
  const bound = Promise.withResolvers()
  let stopped = 0
  const workers = new ControlWorkers({ cleanup, spare: false })
  const take = workers.take.bind(workers)
  workers.take = () => {
    workers.take = take
    return {
      exited: bound.promise.then(() => "stopped"),
      bind(_config, _descriptor, _directory, listener) {
        if (failure === "listener") {
          const close = listener.close.bind(listener)
          listener.close = (...args) => {
            close(...args)
            throw new Error("fixture listener close failed")
          }
        }
        entered.resolve()
        return bound.promise
      },
      stop() {
        stopped++
        if (failure === "worker") throw new Error("fixture worker stop failed")
      },
    }
  }
  const blocked = await startDesktopControlSession({ taskId: "blocked" }, { workers })
  const descriptor = await readControlSession(blocked.launch.sessionFile)
  const refused = assert.rejects(blocked.request(status, signal()), { code: "session-closed", outcome: "not-dispatched" })
  await entered.promise
  const closing = blocked.close()
  const cleanupDone = failure === "none" ? closing : assert.rejects(closing)
  await refused
  assert.equal(stopped, 1, "a bind waiting for ready cannot hold the worker open")
  await cleanupDone
  assert.equal(await blocked.exited, failure === "none" ? "stopped" : "failed")
  assert.ok(await gone(blocked.launch.bin))
  await assert.rejects(requestControlSession(descriptor, status, signal()), { outcome: "not-dispatched" })
  const healthy = await startDesktopControlSession({ taskId: "healthy" }, { workers })
  await healthy.request(status, signal())
  bound.resolve()
  await healthy.request(status, signal())
  await healthy.close()
  await workers.close()
}

// End the session while the first native grant is pending. No browser grant or bind may follow.
{
  let browserCalls = 0
  let child
  const entered = Promise.withResolvers()
  const grant = Promise.withResolvers()
  const workers = new ControlWorkers({ cleanup, onSpawn: (spawned) => { child = spawned } })
  const session = await startDesktopControlSession({ taskId: "cancel" }, {
    workers,
    native: () => { entered.resolve(); return grant.promise },
    browser: async () => { browserCalls++ },
  })
  const descriptor = await readControlSession(session.launch.sessionFile)
  assert.equal(Boolean(descriptor.proof), windows)
  const refused = assert.rejects(session.request(status, signal()), { code: "session-closed", outcome: "not-dispatched" })
  await entered.promise
  await Promise.all([refused, session.close(), session.close()])
  grant.resolve()
  await grant.promise
  assert.equal(browserCalls, 0, "closing during native startup must not request browser access")
  assert.equal(child.exitCode, 0)
  assert.equal(await session.exited, "stopped")
  assert.ok(await gone(session.launch.bin))
  await assert.rejects(requestControlSession(descriptor, status, signal()), { outcome: "not-dispatched" })
  await workers.close()
}

// Concurrent first calls, from this process and from the CLI: one worker.
{
  let spawned = 0
  const workers = new ControlWorkers({ cleanup, spare: false, onSpawn: () => spawned++ })
  const session = await startDesktopControlSession({ taskId: "concurrent" }, { workers })
  assert.equal(spawned, 0, "a launch starts no worker")
  assert.equal(session.pid, undefined)
  const replies = await Promise.all([
    session.request(status, signal()),
    session.request(status, signal()),
    cli(session, ["status"]),
    cli(session, ["status"]),
  ])
  for (const reply of replies) assert.equal(reply.browser.configured, false)
  assert.equal(spawned, 1, "the calls waiting on the first start share its worker")
  assert.ok(session.pid)
  await session.request({ method: "js", code: "state.kept = 7", timeout_ms: 5000 }, signal())
  const output = await cli(session, ["exec", "--source-file", "-"], "return state.kept")
  assert.equal(output.at(-1).value, 7, "the CLI and this process reach the same program")
  await session.close()
  assert.ok(await gone(session.launch.bin))
  await workers.close()
}

// The spare: loaded after the first task's start, taken by the next, refilled, stopped when quiet.
const numbers = { platform: process.platform }
{
  const workers = new ControlWorkers({ cleanup, quietMs: 1500 })
  const first = await startDesktopControlSession({ taskId: "cold" }, { workers })
  numbers.coldFirstCallMs = await timed(first.request(status, signal()))
  assert.equal(workers.sparePid, undefined, "a single session needs no spare")
  const second = await startDesktopControlSession({ taskId: "warm" }, { workers })
  await until(() => workers.sparePid, "a spare is started for another listening task")
  const spare = workers.sparePid
  await workers.spareLoaded()
  numbers.warmFirstCallMs = await timed(second.request(status, signal()))
  assert.equal(second.pid, spare, "the next task takes the spare")
  assert.ok(numbers.warmFirstCallMs < numbers.coldFirstCallMs / 2, JSON.stringify(numbers))
  assert.equal(workers.sparePid, undefined, "no spare remains when every task has a worker")
  const [measured] = await hostProcesses(first.pid, { measured: true })
  numbers.workerMiB = measured?.mb ?? null
  numbers.memory = windows ? "private working set" : process.platform === "darwin" ? "footprint" : "PSS"
  const unused = await startDesktopControlSession({ taskId: "unused" }, { workers })
  await workers.spareLoaded()
  const retired = workers.sparePid
  assert.ok(retired)
  await unused.close()
  assert.equal(workers.sparePid, undefined)
  await until(() => !alive(retired), "a spare exits when the last waiting task closes")
  const quiet = await startDesktopControlSession({ taskId: "quiet" }, { workers })
  await until(() => workers.sparePid && workers.sparePid !== spare, "a later waiting task gets its own spare")
  const refilled = workers.sparePid
  await until(() => workers.sparePid === undefined, "a quiet host stops its spare", 5000)
  await until(() => !alive(refilled), "the stopped spare's process exits")
  await quiet.close()
  const waiting = await startDesktopControlSession({ taskId: "waiting" }, { workers })
  await workers.spareLoaded()
  const last = workers.sparePid
  assert.ok(last)
  await first.close()
  assert.equal(workers.sparePid, last, "one active and one waiting session can still share the pool")
  await second.close()
  assert.equal(workers.sparePid, undefined)
  await until(() => !alive(last), "the last active session retires the spare even with a waiting session")
  await waiting.close()
  await workers.close()
}

// A worker that can't start: every waiting call is refused as not dispatched.
{
  const workers = new ControlWorkers({ cleanup, spare: false, executable: join(root, "missing-node") })
  const session = await startDesktopControlSession({ taskId: "broken" }, { workers })
  const outcomes = await Promise.allSettled([session.request(status, signal()), session.request(status, signal())])
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected")
    assert.ok(["session-start-failed", "session-closed"].includes(outcome.reason.code), outcome.reason.code)
    assert.equal(outcome.reason.outcome, "not-dispatched", "a call that waited on the start, or came after it failed, is refused, never left unknown")
  }
  assert.ok(outcomes.some((outcome) => outcome.reason.code === "session-start-failed"), "the call that started it learns why")
  assert.equal(await session.exited, "failed")
  assert.ok(await gone(session.launch.bin))
}

// Closed before its first call: no worker, no files.
{
  let spawned = 0
  const workers = new ControlWorkers({ cleanup, spare: false, onSpawn: () => spawned++ })
  const session = await startDesktopControlSession({ taskId: "unused" }, { workers })
  await session.close()
  assert.equal(await session.exited, "stopped")
  assert.equal(spawned, 0)
  assert.ok(await gone(session.launch.bin))
  assert.throws(() => session.request(status, signal()), { code: "session-closed" })
}

// A host older than the code on disk: the worker loads the newer code, so it's refused.
{
  const root = resolve("node_modules/.cache")
  await mkdir(root, { recursive: true })
  const copy = await mkdtemp(join(root, "mako-control-stale-"))
  try {
    await cp(await realpath("packages/control-runtime/dist"), join(copy, "dist"), { recursive: true })
    await cp(resolve("packages/control-runtime/package.json"), join(copy, "package.json"))
    const stale = await import(pathToFileURL(join(copy, "dist/session.js")).href)
    const workers = new stale.ControlWorkers({ cleanup, spare: false })
    const session = await stale.startDesktopControlSession({ taskId: "stale" }, { workers })
    await appendFile(join(copy, "dist/json.js"), "\n// changed on disk after the host loaded\n")
    await assert.rejects(session.request(status, signal()), (error) =>
      error.code === "incompatible-session" && error.outcome === "not-dispatched" && /Restart Mako/.test(error.message))
    assert.equal(workers.stale, true, "the host knows new tasks can't use the code on disk")
    assert.equal(await session.exited, "failed")
    await workers.close()
  } finally {
    await rm(copy, { recursive: true, force: true })
  }
}

await rmdir(root)
console.log(JSON.stringify(numbers))
console.log("Control grants: pending native and browser access cancelled on stop, sleep and shutdown, active state kept on wake, late cleanup isolated")
console.log("Control activation: no worker until the first call, one for concurrent first calls; a spare taken, refilled and stopped when quiet; a failed or stale start refuses every waiting call as not dispatched; a session closed unused starts none and cancellation during startup refuses the call")
