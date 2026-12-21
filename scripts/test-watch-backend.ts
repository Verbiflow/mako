import assert from "node:assert/strict"
import { ChildProcess, execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HISTORY_EVENTS_MAX, type WatchEvent } from "@mako/host/contracts/watcher-child"
import { childBackend, childHistory, childProcessReader, probeDelivery, SharedWatcherChild, type FileHistory, type WatchListener } from "@mako/host/workspaces/watch-backend"
import { WatchReadings } from "@mako/host/workspaces/watch-readings"
import { FileEventsServiceWatch } from "@mako/host/workspaces/file-events-service"
import { runCases } from "./lib/cases.ts"
import { ranOut } from "./lib/ran-out.ts"
import { HostStopping } from "@mako/host/base/host-stopping"

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-watch-backend-")))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean, ms = 90_000): Promise<void> {
  for (const deadline = Date.now() + ms; !done(); await wait(25)) assert.ok(Date.now() < deadline, what)
}

function recorder() {
  const heard: string[] = []
  const mutes: boolean[] = []
  const lates: boolean[] = []
  let dropped = 0
  let gone = 0
  const listener: WatchListener = {
    events: (events: readonly WatchEvent[]) => heard.push(...events.map((event) => event.path)),
    dropped: () => { dropped += 1 },
    gone: () => { gone += 1 },
    muted: (muted) => { mutes.push(muted) },
    late: (late) => { lates.push(late) },
  }
  return { listener, heard, mutes, lates, dropped: () => dropped, gone: () => gone }
}

/** Children of this process running the watcher, by pid. */
function watcherChildren(): number[] {
  try {
    return execFileSync("pgrep", ["-P", String(process.pid), "-f", "watcher-child-main"], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number)
  } catch {
    return []
  }
}

// FSEvents can deliver seconds late on a busy Mac, but in order: a marker
// written after a change arriving means the change has arrived too. A watch
// that says `dropped` meanwhile (its child restarted, as a silence on a loaded
// runner restarts it) has said what came before may be lost, which its
// consumers answer with a rescan: a fresh marker is then the barrier. A watch
// that goes quiet without saying so still fails, with what it did say.
let markers = 0
/** What a watch said while a drain waited, for a failure to name. */
const whatItSaid = (watch: ReturnType<typeof recorder>) =>
  `${watch.dropped()} dropped, muted ${JSON.stringify(watch.mutes)}, late ${JSON.stringify(watch.lates)}, watcher children ${JSON.stringify(watcherChildren())}`
/** Resolves once the watch is drained, saying whether it dropped events meanwhile: then what was written before may be lost. */
async function drained(folder: string, watch: ReturnType<typeof recorder>): Promise<boolean> {
  const deadline = Date.now() + 90_000
  const before = watch.dropped()
  let drops = before
  let marker = join(folder, `marker-${++markers}`)
  writeFileSync(marker, "")
  while (!watch.heard.includes(marker)) {
    assert.ok(Date.now() < deadline, `file events arrive (${marker}); the watch said ${whatItSaid(watch)}`)
    if (watch.dropped() > drops) {
      drops = watch.dropped()
      marker = join(folder, `marker-${++markers}`)
      writeFileSync(marker, "")
    }
    await wait(25)
  }
  return watch.dropped() > before
}

/** A folder of a case's own under this run's root. */
function caseFolder(name: string): string {
  const folder = join(root, name)
  mkdirSync(folder)
  return folder
}

/** Native history can stay in libuv's threadpool even after SIGTERM asks Node to exit. */
async function historyReaderTermination() {
  if (process.platform === "win32") return // Windows does not deliver a catchable SIGTERM.
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  assert.ok(platform)
  const asMac = <T>(operation: () => T): T => {
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" })
    try { return operation() } finally { Object.defineProperty(process, "platform", platform) }
  }
  const gone = (pid: number) => {
    try { process.kill(pid, 0); return false }
    catch (error) { if (error instanceof Error && "code" in error && error.code === "ESRCH") return true; throw error }
  }
  for (const path of ["deadline", "recovery", "idle"] as const) {
    const folder = caseFolder(`history-${path}`), script = join(folder, "reader.mjs")
    writeFileSync(script, `import {writeFileSync} from "node:fs";
process.on("SIGTERM",()=>{});setInterval(()=>{},1000);
process.on("message",request=>{
  if(request.t==="mark") process.send({t:"marked",id:request.id,mark:{id:String(process.pid),at:"1"}});
  if(request.t==="since") writeFileSync(${JSON.stringify(join(folder, "reading"))},String(process.pid));
});\n`)
    const scope = new HostStopping(), readings = new WatchReadings(), history = childHistory(script, readings)
    const signals: { pid: number | undefined; signal: NodeJS.Signals | number }[] = []
    const originalKill = ChildProcess.prototype.kill
    const killing = mock.method(ChildProcess.prototype, "kill", function (this: ChildProcess, signal?: NodeJS.Signals | number) {
      signals.push({ pid: this.pid, signal: signal ?? "SIGTERM" })
      return originalKill.call(this, signal)
    })
    const realTimer = globalThis.setTimeout
    let deadline: () => void = () => assert.fail("the history deadline was not armed")
    let idle: () => void = () => assert.fail("the reader's idle retirement was not armed")
    const forces: (() => void)[] = []
    const observing = (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      // Fire the real deadline/idle action after the child's receipt, rather than wait 120/30 seconds.
      if (ms === 120_000) deadline = () => run(...args)
      if (ms === 30_000) idle = () => run(...args)
      if (ms === 500) forces.push(() => run(...args))
      return realTimer(run, ms, ...args)
    }
    // SAFETY: forward every timer and its arguments unchanged; keep Node's promisified overload.
    globalThis.setTimeout = Object.assign(observing, realTimer) as typeof setTimeout
    try {
      await scope.run(async () => {
        const mark = await asMac(() => history.mark()), first = Number(mark.id)
        assert.equal(readings.reading().historyChild?.pid, first)
        if (path === "idle") idle()
        else {
          const read = asMac(() => history.since(mark, [folder]))
          const failed = assert.rejects(read, path === "deadline" ? /history didn't answer/ : /started over/)
          await until("the child received the history read", () => existsSync(join(folder, "reading")), 5_000)
          if (path === "deadline") deadline()
          else history.recover?.()
          await failed
        }
        const replacement = await asMac(() => history.mark()), second = Number(replacement.id)
        assert.notEqual(first, second)
        await until(`the ${path} reader ignoring SIGTERM was reaped`, () => gone(first), 5_000)
        assert.deepEqual(signals.filter((call) => call.pid === first).map((call) => call.signal), ["SIGTERM", "SIGKILL"])
        const staleForce = forces[0]
        assert.ok(staleForce, "retirement arms one bounded escalation")
        const previous = signals.length
        staleForce() // An already-queued escalation must not signal an exited/replaced generation.
        assert.equal(signals.length, previous)
        assert.equal(readings.reading().historyChild?.pid, second, "an old exit does not clear the replacement's reading")
        assert.equal((await asMac(() => history.mark())).id, replacement.id, "old retirement leaves the replacement alive")
        history.recover?.()
        await until("the replacement ignoring SIGTERM was reaped", () => gone(second), 5_000)
        assert.equal(readings.reading().historyChild, undefined)
      })
    } finally {
      globalThis.setTimeout = realTimer
      await scope.stop() // Joins only this case's children even when its assertion fails on the original source.
      killing.mock.restore()
    }
  }
}

/**
 * The checkpoints' history child stays between turns only while a turn may come soon (a window subscribed, agents at
 * work): it then waits its long while, and once nobody may ask soon it goes after the short one, as a child started
 * then does. It was 25 MB held a quarter of an hour after a turn on a host nobody was at.
 */
async function historyKeptBetweenTurns(): Promise<void> {
  if (process.platform === "win32") return
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  assert.ok(platform)
  const asMac = <T>(operation: () => T): T => {
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" })
    try { return operation() } finally { Object.defineProperty(process, "platform", platform) }
  }
  const gone = (pid: number) => {
    try { process.kill(pid, 0); return false }
    catch (error) { if (error instanceof Error && "code" in error && error.code === "ESRCH") return true; throw error }
  }
  const folder = caseFolder("history-kept"), script = join(folder, "reader.mjs")
  writeFileSync(script, `setInterval(()=>{},1000);
process.on("message",request=>{ if(request.t==="mark") process.send({t:"marked",id:request.id,mark:{id:String(process.pid),at:"1"}}) });\n`)
  const listeners = new Set<(on: boolean) => void>()
  const near = { on: true, onChange: (listener: (on: boolean) => void) => { listeners.add(listener); return () => listeners.delete(listener) } }
  const turn = (on: boolean) => { near.on = on; for (const listener of listeners) listener(on) }
  const scope = new HostStopping()
  try {
    await scope.run(async () => {
      const history = childHistory(script, new WatchReadings(), undefined, 150, { kept: { idleMs: 60_000, while: near }, role: "checkpoints" })
      const first = Number((await asMac(() => history.mark())).id)
      await wait(600)
      assert.equal(gone(first), false, "while a turn may come soon the child waits its long while")
      assert.equal(Number((await asMac(() => history.mark())).id), first, "and the next turn's mark is the same child's")
      turn(false)
      await until("the child goes after the short wait once no turn may come soon", () => gone(first), 5_000)
      const second = Number((await asMac(() => history.mark())).id)
      assert.notEqual(second, first, "a mark then starts one")
      await until("which goes after the short wait too", () => gone(second), 5_000)
      turn(true)
      const third = Number((await asMac(() => history.mark())).id)
      await wait(600)
      assert.equal(gone(third), false, "and one started once a turn may come again is kept")
      history.recover?.()
      await until("the last child is ended", () => gone(third), 5_000)
    })
  } finally {
    await scope.stop()
  }
}

/**
 * A turn's checkpoint waits on a mark for half a second, so a mark never waits on the look at fseventsd: on a busy Mac
 * that look's `ps` took seconds and every send captured afresh. A restart the look finds only after the mark is dated
 * when it was found, so a read from that mark still reports its roots lost.
 */
async function markBesideDaemonLook(): Promise<void> {
  if (process.platform === "win32") return
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  assert.ok(platform)
  const asMac = <T>(operation: () => T): T => {
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" })
    try { return operation() } finally { Object.defineProperty(process, "platform", platform) }
  }
  const folder = caseFolder("mark-beside-look"), script = join(folder, "reader.mjs")
  writeFileSync(script, `process.on("message",request=>{
  if(request.t==="mark") process.send({t:"marked",id:request.id,mark:{id:"1",at:String(BigInt(Date.now())*1000000n)}});
  if(request.t==="since") process.send({t:"history",id:request.id,paths:[],lost:[],ignored:[]});
});\n`)
  const restarts: number[] = []
  let look: (() => void) | undefined
  const daemon = {
    restartedSince: async (ms: number) => {
      // The first look hangs as a `ps` on a loaded Mac does, then finds that fseventsd started over.
      if (!look) await new Promise<void>((resolve) => { look = resolve })
      return restarts.some((at) => at > ms)
    },
  }
  const scope = new HostStopping()
  try {
    await scope.run(async () => {
      const history = childHistory(script, new WatchReadings(), daemon)
      const mark = await Promise.race([asMac(() => history.mark()), wait(5_000).then(() => assert.fail("the mark waited on the look at fseventsd"))])
      assert.ok(look, "the look at fseventsd still went")
      await wait(5)
      restarts.push(Date.now())
      look()
      assert.deepEqual((await asMac(() => history.since(mark, [folder]))).lost, [folder], "a restart found after the mark reads lost")
      history.recover?.()
    })
  } finally {
    await scope.stop()
  }
}

/** One child for every watch, ignores applied there, a crash restarts it, unsubscribe is final, a missing root is refused, a dying child is given up. */
async function sharedChildAndCrash(): Promise<void> {
  const home = caseFolder("crash")
  const kept = join(home, "kept")
  const removed = join(home, "removed")
  mkdirSync(kept)
  mkdirSync(removed)
  const backend = childBackend()
  const a = recorder()
  const b = recorder()
  const subscription = await backend(kept, ["**/node_modules/**"], a.listener)
  await backend(removed, [], b.listener)
  assert.equal(watcherChildren().length, 1, "every watch shares one child")
  await drained(kept, a)
  // A drop during the drain may have taken these writes with it, as a consumer's rescan would find: they're made
  // again, and drained again, until a drain passes without one.
  // Three drains at most: a watch that drops every time is broken, and says so here rather than at the step's limit.
  for (let attempt = 1, lost = true; lost; attempt += 1) {
    assert.ok(attempt <= 3, `file events arrive (index.ts): each of 3 drains saw a drop; the watch said ${whatItSaid(a)}`)
    mkdirSync(join(kept, "node_modules", "pkg"), { recursive: true })
    writeFileSync(join(kept, "node_modules", "pkg", "index.js"), "")
    writeFileSync(join(kept, "index.ts"), "")
    lost = await drained(kept, a)
  }
  assert.ok(a.heard.includes(join(kept, "index.ts")))
  assert.equal(a.heard.some((path) => path.includes("node_modules/pkg/")), false, "ignored folders stay in the child")

  // A crash in the watcher costs a restart, not the host.
  const [first] = watcherChildren()
  assert.ok(first)
  rmSync(removed, { recursive: true })
  process.kill(first, "SIGKILL")
  await until("the watch comes back after a crash and says events may be missed", () => a.dropped() === 1, 15_000)
  await until("a root gone meanwhile is given up", () => b.gone() === 1, 15_000)
  const [second] = watcherChildren()
  assert.ok(second && second !== first, "in a new child")
  await drained(kept, a)

  await subscription.unsubscribe()
  const after = a.heard.length
  writeFileSync(join(kept, "late.ts"), "")
  await wait(1500)
  assert.equal(a.heard.length, after, "nothing arrives after unsubscribing")

  await assert.rejects(backend(join(home, "missing"), [], recorder().listener), "a root that doesn't exist is refused")

  // A child that dies every time is given up after five tries.
  const dying = join(home, "dying.mjs")
  writeFileSync(dying, "process.on('message', () => process.exit(1))\n")
  // Within the backoff, by the waits it took rather than the runner's clock: each restart twice the last, then given up.
  const { waits } = await ranOut(() => assert.rejects(childBackend(dying)(kept, [], recorder().listener), /keeps stopping/))
  assert.deepEqual(waits.filter((ms) => ms >= 250), [250, 500, 1_000, 2_000], "within the backoff, not forever")

}

/**
 * A child started ahead of its first watch (`warm`, as the host starts beside its core's load) is the one that watch
 * takes, not a second; one no watch came for holds nothing open.
 */
async function warmedChild(): Promise<void> {
  const home = caseFolder("warm")
  const kept = join(home, "kept")
  mkdirSync(kept)
  const readings = new WatchReadings()
  const backend = childBackend(undefined, readings)
  // An earlier case's child may still be letting go.
  const earlier = new Set(watcherChildren())
  const own = () => watcherChildren().filter((pid) => !earlier.has(pid))
  backend.warm()
  await until("the child starts ahead of any watch", () => own().length === 1, 15_000)
  const [ahead] = own()
  backend.warm()
  const watch = recorder()
  const subscription = await backend(kept, [], watch.listener)
  assert.deepEqual(own(), [ahead], "the first watch takes the child started ahead")
  assert.equal(readings.reading().starts.first, 1, "started once")
  await drained(kept, watch)
  await subscription.unsubscribe()
}

/** A canary heard late mutes nothing and restarts nothing, and the watch is told it's late. */
async function lateCanary(): Promise<void> {
  // Late isn't silent: a canary heard 8 s late, as a degraded fseventsd
  // delivers, mutes nothing and restarts nothing, and its lag is read and
  // logged. The watch is told it's late.
  const home = caseFolder("late")
  const kept = join(home, "kept")
  mkdirSync(kept)
  const deaf = join(home, "deaf")
  process.env.MAKO_WATCHER_CANARY_TEST = JSON.stringify({ everyMs: 1200, deafWhile: deaf })
  const lines: string[] = []
  const lateReadings = new WatchReadings((message) => lines.push(message))
  const late = recorder()
  const lateWatch = await childBackend(undefined, lateReadings)(kept, [], late.listener)
  await wait(3000)
  writeFileSync(deaf, "")
  await wait(8000)
  rmSync(deaf)
  await until("the late canary's lag is read", () => (lateReadings.reading().delivery.lagMs ?? 0) >= 6000, 15_000)
  await wait(2000)
  assert.deepEqual(late.mutes, [], "a canary heard late doesn't mute the watch")
  assert.equal(late.dropped(), 0, "or restart the child")
  assert.deepEqual(lateReadings.reading().starts, { first: 1, crash: 0, silence: 0, recovery: 0 })
  assert.ok(lines.includes("file events arrive late"), lines.join(", "))
  assert.equal(late.lates[0], true, "the watch hears it's late")
  await lateWatch.unsubscribe()
  delete process.env.MAKO_WATCHER_CANARY_TEST
}

/** A canary unheard mutes every watch and restarts the child once; a silence soon after doesn't restart it again. */
async function silentCanary(): Promise<void> {
  // A child whose own canary goes unheard: every watch is told, the child is
  // restarted once, and the watches hear delivery come back. The window is
  // longer than a degraded fseventsd was seen taking to deliver at all, 15 s.
  const home = caseFolder("silent")
  const kept = join(home, "kept")
  mkdirSync(kept)
  const deaf = join(home, "deaf")
  // Children of the cases before this one, when they run in one process: only this case's are counted.
  const earlier = watcherChildren()
  process.env.MAKO_WATCHER_CANARY_TEST = JSON.stringify({ everyMs: 1200, withinMs: 20_000, deafWhile: deaf })
  const readings = new WatchReadings()
  const canaried = childBackend(undefined, readings)
  const c = recorder()
  const quiet = await canaried(kept, [], c.listener)
  const [healthy] = watcherChildren().filter((pid) => !earlier.includes(pid))
  assert.ok(healthy)
  await wait(3000)
  assert.deepEqual(c.mutes, [], "a canary that's heard says nothing")
  const deafAt = Date.now()
  writeFileSync(deaf, "")
  await until("an unheard canary mutes the watch", () => c.mutes.length === 1, 60_000)
  const detected = Date.now() - deafAt
  assert.equal(c.mutes[0], true)
  await until("and restarts the child once, which re-reads", () => c.dropped() === 1, 60_000)
  // The watch hears `dropped` once the new child is ready, and the stuck one, sent SIGTERM, may not have exited by then:
  // nothing orders the two. So the test waits for the end state, one child and a new one, rather than reading it once.
  const own = () => watcherChildren().filter((pid) => !earlier.includes(pid))
  await until("in a new child, the stuck one gone", () => own().length === 1 && own()[0] !== healthy, 60_000)
  const [recycled] = own()
  await wait(5000)
  assert.deepEqual(watcherChildren().filter((pid) => !earlier.includes(pid)), [recycled], "a restart that doesn't help isn't repeated")
  assert.deepEqual(c.mutes, [true])
  rmSync(deaf)
  await until("a canary heard again unmutes it", () => c.mutes.length === 2, 60_000)
  assert.equal(c.mutes[1], false)
  // A silence soon after is fseventsd's, not a stuck child: no second restart.
  writeFileSync(deaf, "")
  await until("a second silence mutes the watch again", () => c.mutes.length === 3, 60_000)
  await wait(3000)
  assert.equal(c.dropped(), 1, "without restarting the child again")
  assert.deepEqual(watcherChildren().filter((pid) => !earlier.includes(pid)), [recycled])
  assert.deepEqual(readings.reading().starts, { first: 1, crash: 0, silence: 1, recovery: 0 })
  rmSync(deaf)
  await until("and unmutes once heard", () => c.mutes.length === 4, 60_000)
  await quiet.unsubscribe()
  delete process.env.MAKO_WATCHER_CANARY_TEST
  console.log(`watch backend canary: silence detected in ${detected} ms at a 1.2 s beat and a 20 s window`)

}

/** A degraded fseventsd, simulated, is read and restarted over, and every watch hears dropped and rescans. */
async function degradedFseventsd(): Promise<void> {
  // A degraded fseventsd, simulated: every beat heard 1.2 s late, short of the
  // 5 s that makes watches poll. The host's read of the daemon says so once
  // 18 beats are in; the restart, through a stand-in for the privileged step (nothing
  // here touches the real daemon), starts the watcher child over, so every watch
  // hears dropped and rescans; delivery is measured again, and a read of history
  // from before the restart says every root is lost.
  const home = caseFolder("degraded")
  const kept = join(home, "kept")
  mkdirSync(kept)
  process.env.MAKO_WATCHER_CANARY_TEST = JSON.stringify({ everyMs: 1_500, lagMs: 1_200 })
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mako-watch-restart-")))
  const daemon = { pid: 338, residentBytes: 9 * 1024 ** 2 }
  const healthReadings = new WatchReadings()
  const healthBackend = childBackend(undefined, healthReadings)
  let healthHistory: FileHistory | undefined
  const service = new FileEventsServiceWatch({
    mac: true,
    readDaemon: async () => ({ ...daemon }),
    privileged: async () => {
      const made = mkdtempSync(join(scratch, "root-made."))
      writeFileSync(join(made, "sample.txt"), "    2 Thread_11: com.apple.fseventsd.client.645\n")
      daemon.pid = 19_513
      return { kind: "done", stdout: made }
    },
    probe: () => probeDelivery(),
    recover: () => {
      healthBackend.recover()
      healthHistory?.recover?.()
    },
    activity: () => ({ ...healthReadings.totals(), turnsRunning: 0 }),
    emit: () => {},
    log: () => {},
    evidenceRoot: join(scratch, "crashes"),
    evidenceTemporary: join(scratch, "root-made."),
    history: () => healthHistory,
    uid: process.getuid?.() ?? 0,
  })
  healthReadings.follow(service)
  healthHistory = process.platform === "darwin" ? childHistory(undefined, healthReadings, service) : undefined
  await service.tick()
  const d = recorder()
  const degrading = await healthBackend(kept, [], d.listener)
  const degradingAt = Date.now()
  await until("a canary 1.2 s late reads fseventsd degraded", () => service.snapshot().state === "degraded", 90_000)
  const degradedIn = Date.now() - degradingAt
  assert.ok((service.snapshot().lagMs ?? 0) >= 1_200, `the median beat is as late as it's heard (${service.snapshot().lagMs} ms)`)
  assert.deepEqual(d.mutes, [], "degraded is said, not polled around")
  const before = healthHistory ? await healthHistory.mark() : undefined
  process.env.MAKO_WATCHER_CANARY_TEST = JSON.stringify({ everyMs: 1_500 })
  const restarted = await service.restart()
  assert.equal(restarted.restart?.outcome, "restarted")
  // Measured again, not the late beats carried over: well under the lag it restarted from, whatever the runner's pace.
  assert.ok((restarted.restart?.after?.lagMs ?? Infinity) < (restarted.restart?.before.lagMs ?? 0) / 2, `delivery measured again after: ${restarted.restart?.after?.lagMs} ms, from ${restarted.restart?.before.lagMs} ms`)
  assert.ok((restarted.restart?.before.lagMs ?? 0) >= 1_200)
  assert.equal(restarted.state, "healthy", "and the notice goes")
  await until("every watch hears its events may have been dropped, and rescans", () => d.dropped() === 1, 30_000)
  assert.equal(healthReadings.reading().starts.recovery, 1, "the watcher child started over once")
  await drained(kept, d)
  if (healthHistory && before) {
    const across = await healthHistory.since(before, [kept])
    assert.deepEqual(across.lost, [kept], "a read from before the restart is reported lost, not returned as if complete")
    const after = await healthHistory.mark()
    writeFileSync(join(kept, "after-restart.ts"), "")
    assert.deepEqual((await healthHistory.since(after, [kept])).lost, [], "one from after it reads as usual")
  }
  await degrading.unsubscribe()
  delete process.env.MAKO_WATCHER_CANARY_TEST
  rmSync(scratch, { recursive: true, force: true })
  console.log(`watch backend fseventsd: a canary 1.2 s late read degraded in ${degradedIn} ms at a 1.5 s beat; the restart rescanned every watch and measured ${restarted.restart?.after?.lagMs} ms after`)

}

/**
 * A root that can't be watched beside one that can, subscribed at once, as a restarted child subscribes every watch:
 * the live one keeps hearing. On Linux parcel's shared inotify backend lost the live root's next write in 5 of 200
 * such pairs, with no error, until the child took subscribes one at a time (`subscribeInTurn`).
 */
async function deadRootBeside(): Promise<void> {
  const home = caseFolder("dead-beside")
  const backend = childBackend()
  const rounds = 100
  const deaf: number[] = []
  for (let round = 1; round <= rounds; round += 1) {
    const live = join(home, `live-${round}`)
    mkdirSync(live)
    const watch = recorder()
    const [subscribed, missing] = await Promise.allSettled([
      backend(live, [], watch.listener),
      backend(join(home, `missing-${round}`), [], recorder().listener),
    ])
    assert.equal(subscribed.status, "fulfilled", "the live root is watched")
    assert.equal(missing.status, "rejected", "the missing root is refused")
    const marker = join(live, "marker")
    writeFileSync(marker, "")
    for (const deadline = Date.now() + 5_000; !watch.heard.includes(marker) && Date.now() < deadline;) await wait(10)
    if (!watch.heard.includes(marker)) deaf.push(round)
    if (subscribed.status === "fulfilled") await subscribed.value.unsubscribe()
  }
  assert.deepEqual(deaf, [], `a live root heard its write beside a missing one in every round of ${rounds}`)
}

/**
 * The probes ride in the watches' child (`SharedWatcherChild`): one process for both, where each kept one. A probe
 * that runs out of time fails alone while a watch holds the child, which runs on and keeps hearing; the child ends
 * only once neither holds it. `ps` here is a wrapper first on PATH that sleeps in place of answering while `slow` is
 * there.
 */
async function probesShareTheChild(): Promise<void> {
  const folder = caseFolder("probes-share")
  const bin = caseFolder("probes-share-bin")
  const slow = join(bin, "slow")
  writeFileSync(join(bin, "ps"), `#!/bin/sh\nif [ -e '${slow}' ]; then exec /bin/sleep 30; fi\nexec /bin/ps "$@"\n`)
  chmodSync(join(bin, "ps"), 0o755)
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path ?? ""}`
  const before = new Set(watcherChildren())
  const ours = () => watcherChildren().filter((pid) => !before.has(pid))
  const shared = new SharedWatcherChild()
  try {
    const backend = childBackend(shared)
    const reader = childProcessReader(shared, 3_000)
    const watch = recorder()
    const subscription = await backend(folder, [], watch.listener)
    // A child starting under load (tsx compiling it) can miss the short deadline; a later ask answers within it.
    let read = false
    for (let tries = 0; !read; tries += 1) {
      assert.ok(tries < 5, "the reader reads the table once the child is up")
      read = await reader.table().then(() => true, () => false)
    }
    const pid = shared.current?.pid
    await until("one child serves the watch and the probes", () => ours().length === 1 && ours()[0] === pid, 5_000)
    writeFileSync(slow, "")
    await assert.rejects(reader.table(), /didn't answer/, "a table that doesn't come in time fails")
    rmSync(slow)
    assert.equal(shared.current?.pid, pid, "and doesn't end the child the watch shares")
    await drained(folder, watch)
    assert.match(await reader.table(), /\d/, "which still reads the table")
    await subscription.unsubscribe()

    // Held by two, a child outlives either letting go, and ends once both have.
    const lone = new SharedWatcherChild()
    const first = Symbol("first"), second = Symbol("second")
    const one = lone.hold(first)
    assert.equal(lone.hold(second), one, "a second holder takes the child that runs")
    lone.release(first)
    assert.equal(lone.current, one, "one letting go leaves it to the other")
    lone.release(second)
    assert.equal(lone.current, undefined, "and the last ends it")
    assert.ok(one.killed, "its process told to end")
  } finally {
    process.env.PATH = path
  }
}

/**
 * A read costs fseventsd every event on the disk since its mark: on 2026-12-21 nine checkouts asleep for days asked as
 * Mako started, and each read ran for 8 to 10 minutes. One from too far back, or of another history, isn't made.
 */
async function historyTooFarBack() {
  if (process.platform !== "darwin") return
  const folder = realpathSync(caseFolder("too-far-back")), history = childHistory()
  const now = await history.mark()
  const back = (events: bigint) => ({ ...now, id: String(BigInt(now.id) - events) })
  const asked = performance.now()
  for (const mark of [{ ...now, id: "1" }, back(HISTORY_EVENTS_MAX + 1n), back(-1_000_000_000n)])
    assert.deepEqual((await history.since(mark, [folder, join(folder, "gone")])).lost, [folder], "the folder there is left to a rescan")
  assert.ok(performance.now() - asked < 5_000, "at once")
  writeFileSync(join(folder, "a.ts"), "")
  const reads = await Promise.all(Array.from({ length: 6 }, () => history.since(now, [folder])))
  for (const read of reads) assert.deepEqual([read.paths.includes(join(folder, "a.ts")), read.lost], [true, []], "reads that take turns all answer")
}

// Each case on its own folders and children, so CI can run them on separate shards (`CASES`, scripts/lib/cases.ts).
try {
  await runCases([historyReaderTermination, historyKeptBetweenTurns, markBesideDaemonLook, sharedChildAndCrash, probesShareTheChild, warmedChild, lateCanary, silentCanary, degradedFseventsd, deadRootBeside, historyTooFarBack])
  // Only something else holding this process open lets an unref'd timer fire.
  setTimeout(() => {
    console.error("the watcher child still holds the process open with no watch left")
    process.exit(1)
  }, 5000).unref()
  console.log("watch backend: one child for every watch, ignores applied there, a killed child comes back with dropped events, a vanished root is given up, unsubscribe is final, a missing root is refused, a child that keeps dying is given up, and nothing holds the process open after")
} finally {
  rmSync(root, { recursive: true, force: true })
}
