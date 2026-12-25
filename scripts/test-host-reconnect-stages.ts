import assert from "node:assert/strict"
import { join } from "node:path"
import { mock } from "node:test"
import pkg from "../package.json" with { type: "json" }

// The window's words for a lost host link, by stage, on a mocked clock: quiet, then Try now, then Restart Mako.
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
const { hostConnectionStore, hostDisconnected } = await import("../src/state/host-connection.ts")
const { RECONNECT_QUIET_MS, RESTART_AFTER_MS } = await import("../src/lib/reconnect-stages.ts")
const stage = () => {
  const held = hostConnectionStore.get()
  return held.kind === "disconnected" ? held.stage : "connected"
}

hostDisconnected("lost")
assert.equal(stage(), "quiet", "a drop starts quiet: the title bar alone")
mock.timers.tick(RECONNECT_QUIET_MS - 1)
hostDisconnected("lost again")
assert.equal(stage(), "quiet", "a second word while lost doesn't restart the wait or move it on")
mock.timers.tick(1)
assert.equal(stage(), "long", "past the quiet time: the notice, with Try now")
mock.timers.tick(RESTART_AFTER_MS - RECONNECT_QUIET_MS)
assert.equal(stage(), "restart", "past the second bound: Restart Mako")

hostConnectionStore.set({ kind: "connected" })
hostDisconnected("lost")
mock.timers.tick(RECONNECT_QUIET_MS)
hostDisconnected("no host", true)
assert.equal(stage(), "restart", "the client found no host to reach: Restart Mako at once")

hostConnectionStore.set({ kind: "connected" })
hostDisconnected("lost")
hostConnectionStore.set({ kind: "connected" })
hostDisconnected("lost later")
mock.timers.tick(RECONNECT_QUIET_MS)
assert.equal(stage(), "long", "an earlier loss's timers never move a later one on")
mock.timers.tick(RESTART_AFTER_MS - RECONNECT_QUIET_MS - 1)
assert.equal(stage(), "long")
hostConnectionStore.set({ kind: "connected" })
mock.timers.tick(10 * RESTART_AFTER_MS)
assert.equal(stage(), "connected", "back: nothing more is said")
mock.timers.reset()
console.log("host reconnect stages: quiet at first, Try now past 10 s, Restart Mako past 60 s or when no host is found, each loss on its own clock")

// The client's way back (`HostReconnect`): a host still leaving keeps it quiet; only a host that couldn't be had says so.
{
  const { HostReconnect } = await import("../electron/host-reconnect.ts")
  const { endHungHost, holdsAny, elapsedMs, HUNG_HOST_GRACE_MS, ABSENT_RECHECK_MS } = await import("../electron/hung-host.ts")
  const { HostLaunchFailedError, HostLeavingError } = await import("@mako/host/transport/service")
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = []
  const runNext = async () => {
    const next = timers.find((timer) => !timer.cancelled)
    assert.ok(next, "a try is scheduled")
    next.cancelled = true
    next.run()
    await new Promise((resolve) => setImmediate(resolve))
  }
  let attaches = 0
  let gone = 0
  let outcome: (() => Promise<void>)[] = []
  const reconnect = new HostReconnect({
    attach: () => { attaches += 1; return (outcome.shift() ?? (() => Promise.resolve()))() },
    gone: () => { gone += 1 },
    later: (run, ms) => { const timer = { run, ms, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true } },
    wanted: () => true,
  })
  // A slow restart: the old host is still leaving (`settleRuntime`'s 10 s passed), then it's gone and a new one answers.
  const leaving = () => Promise.reject(new HostLeavingError("The shared Mako host is still shutting down and owns this profile."))
  outcome = [leaving, leaving, leaving]
  reconnect.lost()
  for (let at = 0; at < 3; at++) await runNext()
  assert.equal(gone, 0, "a host still leaving never says there's no host: the window stays quiet, its stages say the rest")
  assert.equal(timers.filter((timer) => !timer.cancelled).length, 1, "and it tries again")
  await runNext()
  assert.equal(attaches, 4, "until the new host answers")
  // A launch that failed is the one failure that says there's no host to reach, once per outage.
  const failed = () => Promise.reject(new HostLaunchFailedError("The shared Mako host (pid 1) quit during startup (exit 1)."))
  outcome = [failed, failed]
  reconnect.lost()
  await runNext()
  await runNext()
  assert.equal(gone, 1, "a host that couldn't be started says so once")
  reconnect.reconnected()
  outcome = [failed]
  reconnect.lost()
  await runNext()
  assert.equal(gone, 2, "and again in a later outage")
  // Try now while a try runs waits on it: it does nothing else, and the window says "Trying…" until it settles.
  let settle!: () => void
  outcome = [() => new Promise<void>((resolve) => { settle = resolve })]
  reconnect.lost()
  const first = reconnect.now()
  const again = reconnect.now()
  assert.equal(first, again, "Try now during a try is that try")
  const before = attaches
  settle()
  await first
  assert.equal(attaches, before, "no second attach")
  reconnect.lost()
  let fail!: (error: Error) => void
  outcome = [() => new Promise<void>((_, reject) => { fail = reject })]
  const abandoned = reconnect.now()
  reconnect.dispose()
  fail(new HostLaunchFailedError("closed"))
  await abandoned
  assert.ok(timers.every(timer => timer.cancelled), "closing during a failed launch leaves no retry")
  // A close of Mako's that didn't finish (a Restart whose relaunch couldn't happen): a link lost while the window didn't
  // want its host, heard then or by a try that came then, tries again once it does, and Try now always tries.
  let wanted = true
  let closingAttaches = 0
  const closing = new HostReconnect({
    attach: () => { closingAttaches += 1; return Promise.resolve() },
    gone: () => {},
    later: (run, ms) => { const timer = { run, ms, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true } },
    wanted: () => wanted,
  })
  const none = () => timers.every((timer) => timer.cancelled)
  closing.resume()
  assert.ok(none(), "a link that wasn't lost has nothing to resume")
  closing.lost()
  await runNext()
  closing.reconnected()
  closing.resume()
  assert.ok(none(), "nor one that came back")
  wanted = false
  closing.lost()
  assert.ok(none(), "a loss heard while closing waits")
  wanted = true
  closing.resume()
  await runNext()
  assert.equal(closingAttaches, 2, "and tries once the window wants its host again")
  closing.reconnected()
  closing.lost()
  wanted = false
  await runNext()
  assert.equal(closingAttaches, 2, "a try that comes while closing doesn't attach")
  wanted = true
  await closing.now()
  assert.equal(closingAttaches, 3, "Try now tries though nothing was scheduled")
  closing.reconnected()
  closing.lost()
  const scheduled = timers.at(-1)
  await closing.now()
  assert.ok(scheduled?.cancelled, "Try now takes the place of the try that was scheduled")
  assert.ok(none(), "so nothing is left to try")
  assert.equal(closingAttaches, 4, "and only it attaches")
  closing.dispose()

  // Restart Mako with a host that answers nothing ends it, and only a Mako host.
  const world = (over: Partial<Parameters<typeof endHungHost>[0]> & { quits?: "term" | "kill" | "never" }) => {
    const signals: string[] = []
    let alive = true
    const deps: Parameters<typeof endHungHost>[0] = {
      answers: async () => "silent",
      holder: async () => 4242,
      commandOf: async () => "/Applications/Mako.app/Contents/MacOS/Mako /Applications/Mako.app/Contents/Resources/app.asar/dist-electron/host/entry.js",
      entry: "/Applications/Mako.app/Contents/Resources/app.asar/dist-electron/host/entry.js",
      holds: async () => true,
      ranFor: async () => 5 * 60_000,
      signal: (_pid, signal) => { signals.push(signal); if ((over.quits ?? "kill") === "term" || (signal === "SIGKILL" && over.quits !== "never")) alive = false },
      alive: () => alive,
      wait: async () => { mock.timers.tick(200) },
      log: () => {},
      ...over,
    }
    return { deps, signals }
  }
  mock.timers.enable({ apis: ["Date"], now: 2_000_000 })
  const answering = world({ answers: async () => "ready" })
  assert.equal(await endHungHost(answering.deps), "answering")
  assert.deepEqual(answering.signals, [], "a host that answers is left as it is")
  const polite = world({ quits: "term" })
  assert.equal(await endHungHost(polite.deps), "ended")
  assert.deepEqual(polite.signals, ["SIGTERM"], "a hung host asked to quit, which does, isn't killed")
  const hung = world({})
  assert.equal(await endHungHost(hung.deps), "ended")
  assert.deepEqual(hung.signals, ["SIGTERM", "SIGKILL"], `a hung host that doesn't quit within ${HUNG_HOST_GRACE_MS} ms is ended`)
  const stranger = world({ commandOf: async () => "/usr/bin/some-other-program" })
  assert.equal(await endHungHost(stranger.deps), "not-mako")
  assert.deepEqual(stranger.signals, [], "a pid that isn't this profile's Mako host is never signalled")
  // The lock file names a pid the kernel gave another process since: it neither runs the host nor holds the lock.
  const stale = world({ commandOf: async () => "/usr/sbin/cfprefsd agent", holds: async () => false })
  assert.equal(await endHungHost(stale.deps), "not-mako")
  assert.deepEqual(stale.signals, [], "a stale lock-file pid is never signalled")
  // Another profile's host runs the same entry, but holds its own lock, not this profile's.
  const otherProfile = world({ holds: async () => false })
  assert.equal(await endHungHost(otherProfile.deps), "not-mako")
  assert.deepEqual(otherProfile.signals, [], "another profile's host is never signalled, however its command line reads")
  // The host left during the grace and the kernel gave its pid to another process: proved again before SIGKILL.
  let reused = false
  const reuseSignals: string[] = []
  const reuse = world({ quits: "never", holds: async () => !reused, signal: (_pid, signal) => { reuseSignals.push(signal); if (signal === "SIGTERM") reused = true } })
  assert.equal(await endHungHost(reuse.deps), "ended")
  assert.deepEqual(reuseSignals, ["SIGTERM"], "the process now on that pid is never killed")
  const nobody = world({ holder: async () => null })
  assert.equal(await endHungHost(nobody.deps), "none")
  assert.deepEqual(nobody.signals, [])
  // Hung after it closed its socket, still holding its lock: nothing answers there (`absent`), and it's ended all the same.
  const socketless = world({ answers: async () => "absent" })
  assert.equal(await endHungHost(socketless.deps), "ended")
  assert.deepEqual(socketless.signals, ["SIGTERM", "SIGKILL"], "a host holding only its lock is ended")
  // With no socket, a stale pid and another profile's host are still left alone.
  for (const [what, over] of [["a stale lock-file pid", { commandOf: async () => "/usr/sbin/cfprefsd agent", holds: async () => false }], ["another profile's host", { holds: async () => false }]] as const) {
    const left = world({ answers: async () => "absent", ...over })
    assert.equal(await endHungHost(left.deps), "not-mako")
    assert.deepEqual(left.signals, [], `${what} is never signalled, its socket gone or not`)
  }
  const nobodyAbsent = world({ answers: async () => "absent", holder: async () => null })
  assert.equal(await endHungHost(nobodyAbsent.deps), "none", "no socket and no lock holder: nothing to end")
  // A host takes its lock before it binds its socket: one still starting has no socket either, and is left to start.
  const young = world({ answers: async () => "absent", ranFor: async () => 4_000 })
  assert.equal(await endHungHost(young.deps), "starting")
  assert.deepEqual(young.signals, [], "a host 4 s into its start, no socket yet, is never signalled")
  const pastWindow = world({ answers: async () => "absent", ranFor: async () => 31_000 })
  assert.equal(await endHungHost(pastWindow.deps), "ended", "past the 30 s a start has, no socket is hung")
  // Its age unreadable: the socket is asked again a few seconds later; one that binds meanwhile was starting.
  let asked = 0
  const waits: number[] = []
  const binds = world({ answers: async () => (asked++ === 0 ? "absent" : "ready"), ranFor: async () => undefined, wait: async (ms) => { waits.push(ms); mock.timers.tick(ms) } })
  assert.equal(await endHungHost(binds.deps), "starting")
  assert.deepEqual([binds.signals, waits], [[], [ABSENT_RECHECK_MS]], "it binds within the recheck: left alone")
  const staysAbsent = world({ answers: async () => "absent", ranFor: async () => undefined })
  assert.equal(await endHungHost(staysAbsent.deps), "ended", "still no socket at the second check: hung")
  // A silent host answers on a socket it bound, so it's past its start whatever its age.
  const silentYoung = world({ ranFor: async () => 2_000 })
  assert.equal(await endHungHost(silentYoung.deps), "ended", "a socket that holds a connection and answers nothing is hung at any age")
  assert.deepEqual(["00:04", "01:02", "1:00:00", "2-03:04:05", "", "abc"].map(elapsedMs), [4_000, 62_000, 3_600_000, ((2 * 24 + 3) * 60 + 4) * 60_000 + 5_000, undefined, undefined])
  // The hold is asked path by path: lsof exits 1 when any path named isn't open, which read a held lock as not held.
  const lockOnly = async (_pid: number, path: string) => { if (path.endsWith(".sock")) throw new Error("lsof exited 1"); return path.endsWith("host.lock") }
  assert.equal(await holdsAny(7, ["/data/host.lock", "/run/mako.sock"], lockOnly), true, "its lock open, its socket closed: it holds")
  assert.equal(await holdsAny(7, ["/data/host.lock", "/run/mako.sock"], async () => false), false, "neither open: it doesn't")
  mock.timers.reset()
  console.log("host reconnect: quiet while the host leaves, gone only when one couldn't be started, Try now waits on its try, Restart ends only this profile's hung host, proved before each signal")
}

// Windows login settings are synthetic. Never write the machine's registry to test sign-in.
{
  const { desktopLaunch, installedDesktop, needsLoginItem, restartArgs, menuRecovery, windowsTaskbar } = await import("../electron/desktop-launch.ts")
  const exe = "C:\\Program Files\\Mako\\Mako.exe"
  const taskbar = windowsTaskbar("app.asar", exe, true, {})
  assert.equal(taskbar.processAppId, pkg.build.appId)
  assert.equal(taskbar.icon, join("app.asar", pkg.build.win.icon))
  assert.deepEqual(taskbar.details, {
    appId: pkg.build.appId, appIconPath: exe, appIconIndex: 0,
    relaunchCommand: `"${exe}"`, relaunchDisplayName: pkg.build.productName,
  }, "pinning a window starts Mako without a login switch or link")
  const root = "C:\\Local Apps\\Mako"
  const electron = root + "\\node_modules\\electron\\dist\\electron.exe"
  const checkout = (env: NodeJS.ProcessEnv) => windowsTaskbar(root, electron, false, env)
  const local = checkout({ MAKO_PROD: "1" })
  assert.equal(local.icon, join(root, pkg.build.win.icon))
  assert.notEqual(local.processAppId, pkg.build.appId, "Electron.lnk must not claim the installed app")
  assert.notEqual(local.details.appId, local.processAppId, "Explorer must not resolve the group to Electron.lnk")
  assert.notEqual(local.details.appId, pkg.build.appId, "an old Electron.lnk can still have the installed ID")
  assert.equal(local.details.appIconPath, local.icon)
  assert.equal(local.details.appIconIndex, 0)
  assert.equal(local.details.relaunchDisplayName, "Mako")
  assert.equal(local.details.relaunchCommand, `"${electron}" "${root}" --mako-prod`)
  const isolated = ["MAKO_PROFILE", "MAKO_CLIENT_ID", "MAKO_DATA_ROOT"].map(key => ({ MAKO_PROD: "1", [key]: "test" }))
  for (const env of [{}, ...isolated]) {
    const dev = checkout(env)
    assert.notEqual(dev.details.appId, dev.processAppId)
    assert.notEqual(dev.details.appId, local.details.appId)
    assert.equal(dev.details.appIconPath, dev.icon)
    assert.equal(dev.details.relaunchCommand, undefined, "a dev or test desk must not pin a default profile launch")
    assert.equal(dev.details.relaunchDisplayName, undefined)
  }
  assert.ok(installedDesktop(true, false, {}))
  assert.ok(!installedDesktop(false, false, {}))
  assert.ok(!installedDesktop(true, true, {}))
  for (const key of ["MAKO_PROFILE", "MAKO_CLIENT_ID", "MAKO_DATA_ROOT"]) assert.ok(!installedDesktop(true, false, { [key]: "test" }))
  const absent = { openAtLogin: false, executableWillLaunchAtLogin: false, launchItems: [] }
  const login = ["Mako.exe", "--at-login"]
  assert.equal(needsLoginItem(absent), true)
  assert.equal(needsLoginItem({ ...absent, executableWillLaunchAtLogin: true }), false)
  const disabled = { scope: "user" as const, name: "Mako", path: login[0], args: login.slice(1), enabled: false }
  assert.equal(needsLoginItem({ ...absent, launchItems: [disabled] }), false, "keep an opt-out")
  assert.ok(desktopLaunch(login, true).hidden, "duplicate login leaves the window hidden")
  assert.ok(!desktopLaunch(["Mako.exe"], true).hidden, "an interactive launch wins during startup")
  assert.ok(!desktopLaunch(["Mako.exe", "--", "--at-login"], true).hidden)
  assert.ok(!desktopLaunch(login, false).hidden)
  assert.deepEqual(desktopLaunch([...login, "--", "mako://thread/example"], true), { hidden: false, link: { kind: "open-thread", subject: "example" } })
  assert.deepEqual(restartArgs([...login, "--background"]), ["--background"])
  assert.deepEqual(restartArgs(["Mako.exe", "--", "mako://thread/example"]), ["--"], "a restart cannot replay a launch link")

  const idle = { kind: "idle" as const }
  assert.equal(menuRecovery(undefined, idle, false), "wait", "one slow read cannot quit a live desktop")
  assert.equal(menuRecovery(undefined, undefined, false), "wait")
  assert.equal(menuRecovery("lost", idle, false), "recover")
  assert.equal(menuRecovery("lost", idle, true), "quit", "an idle profile may stop")
  assert.equal(menuRecovery("ended", idle, false), "quit", "an orderly external stop between reads stands")
  assert.equal(menuRecovery("ended", { kind: "applying", action: "restart" }, false), "restart")
  assert.equal(menuRecovery("lost", { kind: "stopping", action: "install" }, false), "quit")
  assert.equal(menuRecovery("lost", { kind: "waiting", action: "quit" }, false), "quit")
  assert.equal(menuRecovery("lost", { kind: "error", action: "restart", message: "failed" }, false), "recover")
  console.log("desktop launch: opt-out, duplicate sign-in, restart, menu-only drop, idle profile and explicit shutdown")
}

// Count launch attempts during five simulated minutes of hosts that answer once and immediately die.
{
  const { HostReconnect, shareAttachment, later } = await import("../electron/host-reconnect.ts")
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 })
  const attempts: number[] = []
  let streams = 0
  const attach = shareAttachment(async () => { attempts.push(Date.now()) })
  const windows = Array.from({ length: 8 }, () => new HostReconnect({
    attach: async () => { await attach(); streams++ },
    gone: () => assert.fail("the host answered"),
    later,
    wanted: () => true,
  }))
  const drop = () => {
    for (const window of windows) {
      window.reconnected()
      window.lost()
      window.lost()
    }
  }
  drop()
  for (let ms = 0; ms < 300_000; ms += 500) {
    const count = attempts.length
    mock.timers.tick(500)
    if (count === attempts.length) continue
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(attempts.length, count + 1, "all windows share an attachment")
    assert.equal(streams, attempts.length * windows.length, "each window opens its own stream")
    drop()
  }
  assert.equal(attempts[0], 1_000_500)
  assert.deepEqual(attempts.slice(1, 7).map((time, i) => time - attempts[i]), [2000, 4000, 8000, 16000, 30000, 30000])
  assert.equal(attempts.length, 13)
  console.log(`host crash benchmark: ${windows.length} windows, 300 simulated seconds, ${attempts.length} shared attachment calls, ${streams} window streams`)
  for (const window of windows) window.reconnected()
  mock.timers.tick(60_000)
  assert.equal(attempts.length, 13, "ready cancels an outstanding retry")
  drop()
  mock.timers.tick(500)
  assert.equal(attempts.length, 14, "a stable host restores fast recovery")
  for (const window of windows) window.dispose()
  mock.timers.reset()
}
