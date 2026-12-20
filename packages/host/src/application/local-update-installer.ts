import { execFile, spawn } from "node:child_process"
import { closeSync, openSync } from "node:fs"
import {
  lstat,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises"
import { basename, dirname, isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

const execute = promisify(execFile)
const unregisterRun: Run = (command, args) => execute(command, args, { timeout: 30_000 })

// A quitting host deletes its whole runtime directory, so the marker sits beside
// it. Hosts built before September 29 only read the one inside.
const replacementFile = (socket: string) => `${dirname(socket)}.replacing`
const insideReplacementFile = (socket: string) => join(dirname(socket), "replacing")
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const markerOwner = (file: string) =>
  readFile(file, "utf8").then((text) => Number(text), () => NaN)

/** An installer quits the host at `socket` to replace the app. While the
 * installer lives, automatic wakes from other profiles must not reopen the app
 * being replaced, including after that host has quit and removed its
 * directory. A crashed installer's marker lapses with its process, and an
 * ordinary launch never consults it. */
export async function reserveHostReplacement(socket: string, pid = process.pid) {
  await writeFile(replacementFile(socket), String(pid), { mode: 0o600 })
  // No host directory means no host has run there, so an older reader has
  // nothing to wake.
  const inside = await writeFile(insideReplacementFile(socket), String(pid), { mode: 0o600 }).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw error
    }
  )
  return async () => {
    for (const file of inside ? [insideReplacementFile(socket), replacementFile(socket)] : [replacementFile(socket)])
      if ((await markerOwner(file)) === pid) await rm(file, { force: true })
  }
}

export async function hostReplacementPending(socket: string): Promise<boolean> {
  for (const file of [replacementFile(socket), insideReplacementFile(socket)]) {
    const pid = await markerOwner(file)
    if (Number.isSafeInteger(pid) && pid > 0 && alive(pid)) return true
  }
  return false
}

interface PreparedApplication {
  staging: string
  target: string
  verify(path: string): Promise<void>
  ready(): Promise<void>
}

async function appStat(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
}

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

/**
 * Every staged, retained or failed bundle is a real `dev.mako.app`
 * application, and LaunchServices registers whatever it finds under
 * /Applications or whatever was ever opened. A record left pointing at a
 * moved or deleted copy makes `open -a` and the Dock resolve to it instead
 * of the installed app, which macOS then reports as "not open anymore".
 * Best-effort: a bundle that was never scanned has nothing to drop.
 */
export async function unregisterBundle(app: string, run: Run): Promise<void> {
  await run(LSREGISTER, ["-u", app]).catch(
    () => undefined
  )
}

/**
 * For programs that run outside a host (update:local, packaging, rehearsals):
 * no stop scope owns them, so they use this installer's own runner. Host code
 * passes its runner to `unregisterBundle` instead.
 */
export function unregisterOutsideHost(app: string): Promise<void> {
  return unregisterBundle(app, unregisterRun)
}

export async function replacePreparedApplication(
  input: PreparedApplication
): Promise<string | null> {
  const lockPath = `${input.target}.update-lock`
  const lock = await open(lockPath, "wx", 0o600).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST")
        throw new Error(
          `Another installer owns ${lockPath}. No application files were changed. If a previous installer crashed, verify that it has stopped before removing its lock.`
        )
      throw error
    }
  )
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid }))
    const candidate = join(input.staging, "Mako.app")
    const backup = join(input.staging, "Previous Mako.app")
    const current = await appStat(input.target)
    if (current && (!current.isDirectory() || current.isSymbolicLink()))
      throw new Error(
        "The installed app is not a regular application directory"
      )
    if (await appStat(backup))
      throw new Error(
        "This installation already has a backup. Use a new staging directory."
      )
    await input.verify(candidate)
    await input.ready()
    const latest = await appStat(input.target)
    if (current?.dev !== latest?.dev || current?.ino !== latest?.ino)
      throw new Error(
        "The installed application changed during preparation. Nothing was replaced."
      )
    if (current) await rename(input.target, backup)
    try {
      await rename(candidate, input.target)
      await input.verify(input.target)
      if (current) await unregisterBundle(backup, unregisterRun)
    } catch (error) {
      try {
        if (await appStat(input.target)) {
          const failed = await mkdtemp(join(input.staging, "failed-"))
          const rejected = join(failed, "Mako.app")
          await rename(input.target, rejected)
          await unregisterBundle(rejected, unregisterRun)
        }
        if (current) await rename(backup, input.target)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `Installation and rollback failed. The previous application is retained at ${backup}; do not remove that directory.`,
          { cause: rollbackError }
        )
      }
      throw error
    }
    return current ? backup : null
  } finally {
    await lock.close()
    await unlink(lockPath)
  }
}

/**
 * Mako's own detached daemons, by the title each sets for itself. They are
 * spawned from the bundle's executable and outlive the host on purpose, so the
 * OS executable name counts them as the app; an installer waiting for "Mako to
 * close" would then wait for a daemon that never closes. The next host
 * replaces any daemon from another build on first contact, so leaving them
 * running across an install is safe. The title is trusted only to *exclude* a
 * process; nothing that renames itself can evade the executable-name check.
 * `mako-terminal-daemon` is an earlier build's terminal daemon: Mako has no
 * terminal now, and the next host removes its state, which ends it.
 */
export const MAKO_DAEMON_TITLES: ReadonlySet<string> = new Set([
  "mako-terminal-daemon",
  "mako-syncd",
  "mako-cursor-sdk",
])

function processLines(output: string): Array<{ pid: number; command: string }> {
  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)
    return match ? [{ pid: Number(match[1]), command: match[2]!.trim() }] : []
  })
}

export function bundleProcessIds(output: string, bundle: string): number[] {
  const name = basename(bundle, ".app")
  return processLines(output).flatMap(({ pid, command }) =>
    command.startsWith(`${bundle}/Contents/`) ||
    command === name ||
    command.startsWith(`${name} Helper`)
      ? [pid]
      : []
  )
}

/** Pids whose displayed command is one of Mako's daemon titles. */
export function daemonProcessIds(output: string): number[] {
  return processLines(output).flatMap(({ pid, command }) =>
    MAKO_DAEMON_TITLES.has(command) ? [pid] : []
  )
}

export async function runningBundleProcesses(
  bundle: string,
  run: Run = (command, args) => execute(command, args, { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })
): Promise<number[]> {
  const [byTitle, byExecutable] = await Promise.all(
    ["comm=", "ucomm="].map(async (field) => {
      const { stdout } = await run("ps", ["-axo", "pid=", "-o", field])
      return stdout
    })
  )
  const daemons = new Set(daemonProcessIds(byTitle!))
  const titles = new Map(processLines(byTitle!).map(({ pid, command }) => [pid, command]))
  const candidates = [
    ...new Set([
      ...bundleProcessIds(byTitle!, bundle),
      ...bundleProcessIds(byExecutable!, bundle),
    ]),
  ].filter((pid) => !daemons.has(pid))
  // A proof's scratch app (`MAKO_LOCAL_INSTALL_TARGET`) shares its processes' names with the person's own Mako: one
  // matched by name alone counts only when its executable is in the scratch bundle, so the proof's install never waits
  // for, or ends, a process of the person's.
  const scratch = bundle !== APPLICATIONS_TARGET && bundle === localInstallTarget()
  const byPath = new Set(processLines(byTitle!).flatMap(({ pid, command }) => command.startsWith(`${bundle}/Contents/`) ? [pid] : []))
  const excluded = await Promise.all(candidates.map(async (pid) => {
    if (scratch && !byPath.has(pid)) {
      const files = await run("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"]).catch(() => null)
      if (!files?.stdout.split("\n").some((line) => line.startsWith(`n${bundle}/Contents/MacOS/`) || line.startsWith(`n${bundle}/Contents/Frameworks/`))) return true
    }
    if (titles.get(pid) !== "mako-browser-host") return false
    const files = await run("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"]).catch(() => null)
    const helpers = files?.stdout.split("\n").filter(line => line.startsWith("n/") &&
      line.endsWith("/Contents/Frameworks/Mako Helper.app/Contents/MacOS/Mako Helper")) ?? []
    // The browser bridge runs from a retained bundle so replacing /Applications
    // cannot affect it. Its OS executable name is still "Mako Helper".
    return helpers.length > 0 && helpers.every(line => !line.startsWith(`n${bundle}/Contents/`))
  }))
  return candidates.filter((_pid, index) => !excluded[index])
}

/** A Mako process that keeps the app from being replaced, as the person is told of it: what it is, and what ends it. */
export interface InstallBlocker {
  pid: number
  what: string
  fix: string
}

interface ProcessRow {
  pid: number
  ppid: number
  uid: number
  zombie: boolean
  ageMs: number
  /** The OS executable name, which a process can't rename. */
  executable: string
}

/** `ps`'s elapsed time, `[[dd-]hh:]mm:ss`, in milliseconds. */
function elapsedMs(text: string): number {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text)
  if (!match) return 0
  const [, days = "0", hours = "0", minutes, seconds] = match
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes!)) * 60 + Number(seconds!)) * 1000
}

async function processRows(pids: readonly number[], run: Run): Promise<ProcessRow[]> {
  if (!pids.length) return []
  // ps exits 1 when some pid has gone since it was listed, and still prints the rest.
  const output = await run("ps", ["-o", "pid=,ppid=,uid=,stat=,etime=,ucomm=", "-p", pids.join(",")]).then(
    ({ stdout }) => stdout,
    (error: { stdout?: string }) => error.stdout ?? ""
  )
  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line)
    return match
      ? [{ pid: Number(match[1]), ppid: Number(match[2]), uid: Number(match[3]), zombie: match[4]!.startsWith("Z"), ageMs: elapsedMs(match[5]!), executable: match[6]!.trim() }]
      : []
  })
}

/** The data roots whose host lock the process holds open; a host keeps it from its start to its stop's last step. */
async function heldHostLocks(pid: number, run: Run): Promise<string[] | null> {
  const files = await run("lsof", ["-a", "-p", String(pid), "-Fn"]).catch(() => null)
  if (!files) return null
  return files.stdout.split("\n").flatMap((line) => (line.startsWith("n/") && line.endsWith("/host.lock") ? [dirname(line.slice(1))] : []))
}

/**
 * A Mako process the install is free to end, because nothing can be using it: a helper (the host, or anything a host
 * or the app started) that launchd adopted when whatever started it went, that was running before this install
 * began, and that holds no data root's host lock. A host lets go of its lock as the last step of its stop, so one
 * without it has nothing left to do but exit; one whose exit never finished (a debugger left attached held one
 * forever, 2026-11-29) is still listed, and would block every install. The app itself, a zombie and Mako's daemons
 * are never this.
 */
async function stale(row: ProcessRow, installAgeMs: number, uid: number, run: Run): Promise<boolean> {
  if (row.zombie || row.ppid !== 1 || row.uid !== uid || row.ageMs <= installAgeMs) return false
  if (!row.executable.startsWith("Mako Helper")) return false
  const locks = await heldHostLocks(row.pid, run)
  return locks !== null && locks.length === 0
}

export interface StaleProcessOptions {
  /** When this install began: only a process older than it can be left over from before it. */
  since: number
  run?: Run
  signal?: (pid: number, signal: "SIGTERM" | "SIGKILL") => void
  /** How long each signal gets to end a process. */
  graceMs?: number
  uid?: number
  now?: () => number
}

/**
 * Ends the Mako processes left over from before this install (`stale`), TERM and then KILL once its grace has passed,
 * and says what's still running once they're gone: those are in use, and the person is told which and how to end each.
 * A zombie goes with its parent, so it is neither ended nor counted.
 */
export async function endStaleProcesses(
  bundle: string,
  options: StaleProcessOptions
): Promise<{ ended: number[]; blockers: InstallBlocker[] }> {
  const run = options.run ?? defaultRun
  const now = options.now ?? Date.now
  const signal = options.signal ?? ((pid, name) => { process.kill(pid, name) })
  const grace = options.graceMs ?? 5_000
  const uid = options.uid ?? process.getuid?.()
  const ended: number[] = []
  if (uid !== undefined) {
    const rows = await processRows(await runningBundleProcesses(bundle, run), run)
    const leftOver: number[] = []
    for (const row of rows) if (await stale(row, now() - options.since, uid, run)) leftOver.push(row.pid)
    let remaining = leftOver
    for (const name of ["SIGTERM", "SIGKILL"] as const) {
      if (!remaining.length) break
      // Each is checked again right before its signal, so a pid that has since gone to another process is left alone.
      const still = await processRows(remaining, run)
      for (const row of still) {
        if (!(await stale(row, now() - options.since, uid, run))) continue
        try { signal(row.pid, name) } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
        }
      }
      const until = now() + grace
      for (;;) {
        remaining = (await processRows(remaining, run)).filter((row) => !row.zombie).map((row) => row.pid)
        if (!remaining.length || now() >= until) break
        await new Promise((done) => setTimeout(done, 100))
      }
    }
    ended.push(...leftOver.filter((pid) => !remaining.includes(pid)))
  }
  return { ended, blockers: await installBlockers(bundle, run) }
}

/** What still runs from the bundle and isn't a zombie, each said as the person can act on it. */
export async function installBlockers(bundle: string, run: Run = defaultRun): Promise<InstallBlocker[]> {
  const rows = (await processRows(await runningBundleProcesses(bundle, run), run)).filter((row) => !row.zombie)
  const parents = await processRows([...new Set(rows.map((row) => row.ppid).filter((pid) => pid > 1))], run)
  // The root of what's running comes first, as the message names only the first: the app, then a host, then a session
  // outside Mako using its tools, then what any of those started.
  const described = await Promise.all(rows.map(async (row): Promise<[number, InstallBlocker]> => {
    if (row.executable === "Mako")
      return [0, { pid: row.pid, what: `Mako (pid ${row.pid}) is open`, fix: "Quit Mako, then update again." }]
    const locks = await heldHostLocks(row.pid, run)
    if (locks?.length)
      return [1, { pid: row.pid, what: `a Mako host (pid ${row.pid}) is still running for ${locks[0]}`, fix: "Quit the Mako that uses it, then update again." }]
    const parent = parents.find((candidate) => candidate.pid === row.ppid)
    if (parent && !parent.executable.startsWith("Mako")) {
      const name = basename(parent.executable)
      return [2, { pid: row.pid, what: `${name} (pid ${parent.pid}) is using Mako's tools (pid ${row.pid})`, fix: `Close ${name}, or end its session, then update again.` }]
    }
    return [3, { pid: row.pid, what: `a Mako process (pid ${row.pid}) is still running`, fix: "Quit Mako, then update again." }]
  }))
  return described.sort(([a], [b]) => a - b).map(([, blocker]) => blocker)
}

/** The receipt's words for what's still running: the first one, what ends it, and how many more there are. */
export function blockersMessage(blockers: readonly InstallBlocker[]): string {
  const [first, ...rest] = blockers
  if (!first) return "The update wasn't installed: Mako is still running. Quit Mako, then update again."
  const others = rest.length ? ` ${rest.length} other Mako ${rest.length === 1 ? "process is" : "processes are"} running too (pid ${rest.map((blocker) => blocker.pid).join(", ")}).` : ""
  return `The update wasn't installed: ${first.what}. ${first.fix}${others}`
}

/** Browser-owned native messaging survives host Quit. Its extension reconnects. */
export async function stopBundleBrowserHosts(
  bundle: string,
  run: Run = defaultRun,
  signal: (pid: number) => void = (pid) => { process.kill(pid, "SIGTERM") }
): Promise<void> {
  const { stdout } = await run("ps", ["-axo", "pid=,comm="])
  for (const process of processLines(stdout)) {
    if (process.command !== "mako-browser-host") continue
    const executable = join(bundle, "Contents/Frameworks/Mako Helper.app/Contents/MacOS/Mako Helper")
    const files = await run("lsof", ["-a", "-p", String(process.pid), "-d", "txt", "-Fn"]).catch(() => null)
    if (!files?.stdout.split("\n").includes(`n${executable}`)) continue
    // Recheck the title after inspecting the executable, before signalling.
    const current = await run("ps", ["-p", String(process.pid), "-o", "comm="]).catch(() => null)
    if (current?.stdout.trim() !== "mako-browser-host") continue
    try { signal(process.pid) } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
    }
  }
}

/** Reap only orphaned crash reporters after the authorized host has exited. */
export async function stopOrphanedBundleCrashReporters(
  bundle: string,
  run: Run = defaultRun,
  signal: (pid: number) => void = (pid) => { process.kill(pid, "SIGTERM") },
  uid = process.getuid?.()
): Promise<void> {
  if (uid === undefined) return
  const executable = join(bundle, "Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler")
  const resolvedExecutable = await realpath(executable).catch(() => executable)
  const parse = (output: string) => output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    return match && Number(match[2]) === 1 && Number(match[3]) === uid && match[4]!.trim() === executable
      ? [Number(match[1])] : []
  })
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,uid=,comm="])
  for (const pid of parse(stdout)) {
    const files = await run("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"]).catch(() => null)
    if (!files?.stdout.split("\n").some(line => line === `n${executable}` || line === `n${resolvedExecutable}`)) continue
    const current = await run("ps", ["-p", String(pid), "-o", "pid=,ppid=,uid=,comm="]).catch(() => null)
    if (!current || !parse(current.stdout).includes(pid)) continue
    try { signal(pid) } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
    }
  }
}

/** Only an exited, authorized host permits retiring its installation helpers. */
export async function stopExitedHostHelpers(
  bundle: string,
  hostPid: number,
  probe: (pid: number) => void = (pid) => { process.kill(pid, 0) },
  run: Run = defaultRun,
  signal: (pid: number) => void = (pid) => { process.kill(pid, "SIGTERM") }
): Promise<boolean> {
  try {
    probe(hostPid)
    return false
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
      throw error
  }
  await stopBundleBrowserHosts(bundle, run, signal)
  await stopOrphanedBundleCrashReporters(bundle, run, signal)
  return true
}

const RETAINED_STAGING = /^\.mako-(update|local-install)-[A-Za-z0-9]+$/
const RETAINED_CONTENTS = new Set(["Previous Mako.app", "installer.mjs", "local-update-startup.mjs"])

/**
 * Remove older retained applications once a new install has been verified
 * and launched. Every install keeps the app it replaced beside the target;
 * four of those were found holding 3.4 GB with nothing ever reclaiming them.
 *
 * Only the newest backup survives. A staging directory is removed only when
 * it holds nothing but a retained app and its installer script: one that
 * still contains a candidate, or a `failed-*` directory from a rollback, is
 * evidence and stays. So does a backup a process still runs from: a daemon
 * outlives an install until the next host replaces it, and needs the bundle
 * it started from meanwhile. The install lock is held throughout so no
 * concurrent installer is between renames with a backup it may still need.
 */
export async function pruneRetainedApplications(
  target: string,
  keep: string | null,
  run: Run = (command, args) => execute(command, args, { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 })
): Promise<string[]> {
  const applications = dirname(target)
  const kept = keep ? dirname(keep) : null
  const lockPath = `${target}.update-lock`
  const lock = await open(lockPath, "wx", 0o600).catch(() => null)
  if (!lock) return []
  const removed: string[] = []
  try {
    const uid = process.getuid?.()
    for (const name of await readdir(applications)) {
      if (!RETAINED_STAGING.test(name)) continue
      const staging = join(applications, name)
      if (staging === kept) continue
      const info = await lstat(staging).catch(() => null)
      if (!info || !info.isDirectory() || info.isSymbolicLink()) continue
      if (uid !== undefined && info.uid !== uid) continue
      const contents = await readdir(staging).catch(() => null)
      if (!contents || contents.some((entry) => !RETAINED_CONTENTS.has(entry))) continue
      if (await directoryInUse(staging, run)) continue
      await unregisterBundle(join(staging, "Previous Mako.app"), unregisterRun)
      await rm(staging, { recursive: true, force: true })
      removed.push(staging)
    }
  } finally {
    await lock.close()
    await unlink(lockPath).catch(() => undefined)
  }
  return removed
}

/**
 * Whether any process runs an executable or library from `directory`. lsof
 * names a file by its current path, so a bundle moved aside by an install is
 * found where it now is. A failed listing counts as in use.
 */
async function directoryInUse(directory: string, run: Run): Promise<boolean> {
  const listing = await run("lsof", ["-d", "txt", "-Fn"]).catch(() => null)
  return !listing || listing.stdout.split("\n").some((line) => line.startsWith(`n${directory}/`))
}

export function desktopLaunchEnvironment(
  env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const clean = { ...env }
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "NODE_OPTIONS",
    "MAKO_DATA_ROOT",
    "MAKO_PROFILE",
    "MAKO_WEB_SOCKET",
    "MAKO_HOST_EXECUTABLE",
    "MAKO_AGENT_VIEWS",
    "MAKO_CLIENT_ID",
    "MAKO_PROD",
    "VITE_DEV_SERVER_URL",
  ])
    delete clean[key]
  return clean
}

export type LocalInstallReceipt =
  | { ok: true; backup: string | null; message?: string; startup?: "pending" | "verified" | "failed" }
  | { ok: false; message: string }

export const MAKO_BUNDLE_ID = "dev.mako.app"

/** Where a local install puts Mako. */
export const APPLICATIONS_TARGET = "/Applications/Mako.app"

/**
 * The bundle a local install replaces: `/Applications/Mako.app`, unless a proof's scratch app names its own
 * (`MAKO_LOCAL_INSTALL_TARGET`, a `Mako.app` by absolute path), so a scratch app's install never touches the person's.
 */
export function localInstallTarget(env: NodeJS.ProcessEnv = process.env): string {
  const named = env.MAKO_LOCAL_INSTALL_TARGET
  return named && isAbsolute(named) && basename(named) === "Mako.app" ? named : APPLICATIONS_TARGET
}

/**
 * What a proof's scratch app reopens with after its install: the host's own environment, its scratch home and data
 * root kept (`open` would start it in the person's), only what makes a process a host's taken out.
 */
export function proofLaunchEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = { ...env }
  for (const key of ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "MAKO_WEB_SOCKET", "MAKO_HOST_EXECUTABLE", "MAKO_AGENT_VIEWS", "MAKO_PROD", "VITE_DEV_SERVER_URL"]) delete kept[key]
  return kept
}

/**
 * Opens the installed app. In /Applications through LaunchServices, as a person would, with what the host handed
 * this installer (`desktopLaunchEnvironment`). A proof's scratch bundle is started directly, with the proof's
 * environment (`proofLaunchEnvironment`), a mock keychain so it never reads the person's login keychain, and a
 * DevTools port of its own on loopback, written to its profile's `DevToolsActivePort`, for the proof to drive.
 */
async function launchInstalled(target: string): Promise<void> {
  const env = process.env
  if (target === APPLICATIONS_TARGET) {
    // `-n` matters: the bundle was just swapped under a path LaunchServices
    // still associates with the killed instance, and a plain `open` can be
    // routed as an activation of that dead registration — macOS then shows
    // "The application "Mako" is not open anymore." Forcing a new instance
    // never takes the activate-existing path.
    await execute("open", ["-n", target], { timeout: 10_000, env: desktopLaunchEnvironment(env) })
    return
  }
  // What the scratch app prints goes beside it, so a proof that doesn't see it reopen can read why.
  const log = openSync(join(dirname(target), ".mako-launch.log"), "a", 0o600)
  // Electron's fork, which started this installer, set ELECTRON_RUN_AS_NODE again: left in, the app starts as Node.
  const child = spawn(join(target, "Contents/MacOS/Mako"), ["--use-mock-keychain", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"], { detached: true, stdio: ["ignore", log, log], env: proofLaunchEnvironment(env) })
  closeSync(log)
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve)
    child.once("error", reject)
  })
  child.unref()
}
export const MAKO_GRANT_SERVICES = ["Accessibility", "ScreenCapture"] as const
export const GRANTS_RESET_MESSAGE =
  "Mako's signing identity changed, so macOS no longer honours its Accessibility and Screen Recording grants. Grant both again in Settings > Integrations."

type Run = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>
const defaultRun: Run = (command, args) =>
  execute(command, args, { timeout: 60_000, maxBuffer: 1024 * 1024 })

export function parseDesignatedRequirement(output: string): string | null {
  return /^designated => (.+)$/m.exec(output)?.[1]?.trim() ?? null
}

/** The app's designated requirement as codesign prints it, or null when unsigned. */
export async function designatedRequirement(
  app: string,
  run: Run = defaultRun
): Promise<string | null> {
  const result = await run("codesign", ["--display", "-r-", app]).catch(
    () => null
  )
  return result ? parseDesignatedRequirement(result.stdout + result.stderr) : null
}

/**
 * A TCC grant is bound to the designated requirement the app had when it was
 * written. Replacing the app with one whose requirement differs (an ad-hoc
 * cdhash, the move to a certificate, a new certificate) leaves the rows in
 * place: System Settings shows the toggles on while tccd denies every request
 * and never prompts again. Drop the rows so the next Grant gets a fresh
 * decision, and say so in the receipt. Returns true when rows were reset.
 */
export async function reconcileGrantIdentity(
  target: string,
  backup: string | null,
  run: Run = defaultRun
): Promise<boolean> {
  if (!backup) return false
  const [previous, next] = await Promise.all([
    designatedRequirement(backup, run),
    designatedRequirement(target, run),
  ])
  if (previous !== null && previous === next) return false
  let reset = false
  for (const service of MAKO_GRANT_SERVICES) {
    const outcome = await run("tccutil", ["reset", service, MAKO_BUNDLE_ID]).then(
      () => true,
      () => false
    )
    reset ||= outcome
  }
  return reset
}

interface InstallCompletion {
  replace(): Promise<string | null>
  save(receipt: LocalInstallReceipt): Promise<void>
  launch(): Promise<void>
  verifyStarted?(): Promise<void>
  /** Drops TCC rows a changed signing identity orphaned; true when it did. */
  grants?(backup: string | null): Promise<boolean>
  /** Housekeeping after a verified, launched install; never affects the receipt. */
  prune?(backup: string | null): Promise<void>
}

export async function completeLocalInstall(
  input: InstallCompletion
): Promise<void> {
  let backup: string | null
  try {
    backup = await input.replace()
  } catch (error) {
    await input.save({
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Installation failed. The previous application was retained.",
    })
    await input.launch().catch(() => {})
    throw error
  }
  const reset = await input.grants?.(backup).catch(() => false)
  const notice = reset ? { message: GRANTS_RESET_MESSAGE } : {}
  const installed: LocalInstallReceipt = { ok: true, backup, ...notice }
  if (input.verifyStarted) installed.startup = "pending"
  await input.save(installed)
  try {
    await input.launch()
    await input.verifyStarted?.()
  } catch (error) {
    await input.save({
      ok: true,
      backup,
      startup: "failed",
      message:
        `The update was installed, but Mako could not reopen or confirm startup. The previous app is retained${backup ? ` at ${backup}` : ""}. ${error instanceof Error ? error.message : "Open Mako from Applications."}`,
    })
    throw error
  }
  if (input.verifyStarted) await input.save({ ok: true, backup, ...notice, startup: "verified" })
  await input.prune?.(backup).catch(() => undefined)
}

export interface ApplicationClosedOptions {
  /** How long the app and the host that quit for the install get to go. */
  waitMs?: number
  run?: Run
  signal?: (pid: number, signal: "SIGTERM" | "SIGKILL") => void
  probe?: (pid: number) => void
  graceMs?: number
}

/**
 * Waits for the host that authorized the install, and everything else running from the bundle, to be gone. Throws the
 * receipt's words when something is still in use once `waitMs` has passed.
 */
export async function awaitApplicationClosed(target: string, hostPid: number, options: ApplicationClosedOptions = {}): Promise<void> {
  const run = options.run ?? defaultRun
  const since = Date.now()
  const deadline = since + (options.waitMs ?? 60_000)
  for (;;) {
    const hostAlive = !(await stopExitedHostHelpers(target, hostPid, options.probe, run, options.signal && ((pid) => options.signal!(pid, "SIGTERM"))))
    // What was running before the install and holds nothing is ended here, the host that quit for it included once
    // it has let go of its data root; only what's in use is left to the person.
    const { blockers } = await endStaleProcesses(target, { since, run, signal: options.signal, graceMs: options.graceMs })
    if (!hostAlive && !blockers.length) return
    if (Date.now() >= deadline)
      throw new Error(blockersMessage(blockers.length ? blockers : [{ pid: hostPid, what: `Mako's host (pid ${hostPid}) is still finishing its work`, fix: "Wait for it to finish, then update again." }]))
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

async function runInstaller(): Promise<void> {
  const [staging, identity, pidText, receipt, build, socket, named] = process.argv.slice(2)
  const target = named ?? APPLICATIONS_TARGET
  if (
    !staging ||
    !isAbsolute(target) ||
    basename(target) !== "Mako.app" ||
    dirname(staging) !== dirname(target) ||
    !/^\.mako-update-[a-zA-Z0-9]+$/.test(basename(staging)) ||
    !identity ||
    !/^[a-fA-F0-9]{40}$/.test(identity) ||
    !pidText ||
    !/^\d+$/.test(pidText) ||
    !receipt || !build || !/^[a-f0-9]{12,64}$/.test(build) || !socket
  )
    throw new Error("Invalid local installer arguments")
  const hostPid = Number(pidText)
  let authorized = false
  let release: (() => Promise<void>) | undefined
  const verify = async (path: string) => {
    await execute(
      "codesign",
      [
        "--verify",
        "--deep",
        "--strict",
        "--test-requirement",
        `=identifier "dev.mako.app" and certificate leaf = H"${identity}"`,
        path,
      ],
      { timeout: 60_000, maxBuffer: 1024 * 1024 }
    )
  }
  try {
    const directory = await lstat(staging)
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      directory.uid !== process.getuid?.() ||
      directory.mode & 0o077
    )
      throw new Error("The install staging directory is not private")
    await verify(join(staging, "Mako.app"))
    process.send?.("ready")
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("The host did not authorize installation")),
        60_000
      )
      process.once("message", (message) => {
        clearTimeout(timer)
        if (message === "install") resolve()
        else reject(new Error("Invalid installation authorization"))
      })
      process.once("disconnect", () => {
        clearTimeout(timer)
        reject(
          new Error("The host disconnected without authorizing installation")
        )
      })
    })
    authorized = true
    release = await reserveHostReplacement(socket)
    process.disconnect?.()
    await awaitApplicationClosed(target, hostPid)
  } catch (error) {
    await unregisterBundle(join(staging, "Mako.app"), unregisterRun)
    if (authorized) {
      await writeFile(
        receipt,
        JSON.stringify({
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "The update could not be installed. The previous app was retained.",
        }),
        { mode: 0o600 }
      )
      await launchInstalled(target).catch(() => {})
    }
    await release?.()
    process.exitCode = 1
    if (process.connected) process.disconnect()
    return
  }
  await completeLocalInstall({
    replace: () =>
      replacePreparedApplication({
        staging,
        target,
        verify,
        ready: async () => {
          const blockers = await installBlockers(target)
          if (blockers.length)
            throw new Error(`${blockersMessage(blockers)} It started during verification; nothing was replaced.`)
        },
      }),
    save: async (result) => {
      await writeFile(receipt, JSON.stringify(result), { mode: 0o600 })
    },
    // A scratch bundle shares the bundle id, and so the TCC rows, of the person's app: its install leaves them alone.
    ...target === APPLICATIONS_TARGET && { grants: (backup: string | null) => reconcileGrantIdentity(target, backup) },
    verifyStarted: async () => {
      // SAFETY: preparation copies our bundled local-update-startup module into this private directory.
      const { verifyLocalStartup } = await import(pathToFileURL(join(staging, "local-update-startup.mjs")).href) as typeof import("./local-update-startup.js")
      await verifyLocalStartup({ socket, build, previousPid: hostPid })
    },
    launch: () => launchInstalled(target),
    prune: async (backup) => {
      await pruneRetainedApplications(target, backup)
    },
  }).finally(() => release?.())
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void runInstaller().catch(() => {
    process.exitCode = 1
    if (process.connected) process.disconnect()
  })
