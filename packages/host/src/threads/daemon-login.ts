import { hostCommand } from "../base/host-command.js"
/**
 * Start the sync daemon at login by default, unless explicitly disabled.
 *
 * A LaunchAgent plist under the user's own ~/Library/LaunchAgents, running
 * the app's binary in Node mode against the daemon script. Nothing is
 * installed system-wide, nothing needs privileges, and removing the toggle
 * removes the file and unloads the job. `KeepAlive` restarts it if it dies;
 * the daemon's own single-instance check makes that safe alongside the app
 * spawning it too — whoever starts first wins, everyone else exits quietly.
 *
 * The plist pins the binary path and Node flags. Startup compares the desired
 * definition with the installed one and refreshes it only when an update moved
 * the app or changed the daemon runtime contract.
 */

import { existsSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { DAEMON_NODE_ARGS } from "./daemon-command.js"
import { buildTag } from "../base/build-identity.js"
import { storeWriter } from "@mako/sessions/store-format"
import { headlessNodeExecutable } from "../base/headless-node.js"
import type { HostEnvironment } from "../base/host-environment.js"
import { hostLog } from "../base/host-log.js"
import { onMac } from "../base/platform.js"

const run = hostCommand

const LABEL = "com.mako.syncd"

function plistPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`)
}

/** The app whose sync daemon this is: where its script is, whether it's installed, and which build it is. */
export type DaemonApp = Pick<HostEnvironment, "appRoot" | "packaged" | "version" | "build" | "isolated">

export function daemonScript({ appRoot }: Pick<DaemonApp, "appRoot">): string {
  return join(appRoot, "node_modules", "@mako", "sessions", "dist", "daemon-main.js")
}

/**
 * Only the installed app may own the login job. A checkout that wrote one would
 * pin the user's always-on sync to a working tree that changes under it and
 * outlives every window the checkout ever opened. So would a packaged build
 * isolated in a data root of its own (a proof's, a test's), whose bundle is
 * deleted after: one such build's daemon still ran the person's login sync
 * days later, from a scratch folder, with its plist gone.
 */
export function daemonLoginOwner({ packaged, isolated }: Pick<DaemonApp, "packaged" | "isolated">): boolean {
  return packaged && !isolated
}

function daemonPlist(app: DaemonApp, script = daemonScript(app)): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${headlessNodeExecutable()}</string>
${DAEMON_NODE_ARGS.map((argument) => `    <string>${argument}</string>`).join("\n")}
    <string>${script}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ELECTRON_RUN_AS_NODE</key><string>1</string>
    <key>MAKO_DAEMON_VERSION</key><string>${buildTag(app)}</string>
    <key>MAKO_STORE_WRITER</key><string>${storeWriter({ version: app.version, development: !app.packaged })}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
  </dict>
</dict>
</plist>
`
}

/** The user said no, once, explicitly. Recorded so the default stays off. */
function optOutPath(): string {
  return join(homedir(), ".mako", "syncd-login-optout")
}

/**
 * Install the default login job on first packaged launch; preserve explicit
 * opt-outs and refresh existing jobs when their command changes. First, a
 * job another build left loaded (a program, script or build that isn't this
 * app's) is unloaded: launchd keeps it alive and starts it again whenever
 * this app retires its daemon, so the app could never take the socket back.
 * An older scratch build once ran the person's login sync for five days
 * from a folder since deleted. Its plist, where it sits at this app's path,
 * goes too, or the next login would load it again.
 */
export async function refreshDaemonLoginJob(app: DaemonApp): Promise<void> {
  if (!onMac() || !daemonLoginOwner(app)) return
  try {
    const job = await daemonLoginJob()
    const differs = job.loaded ? foreignDaemonJob(job, app) : []
    if (differs.length) {
      hostLog("threads", "another build's login sync was unloaded", { differs: differs.join(","), program: job.program ?? null, version: job.version ?? null })
      await stopDaemonLoginJob()
      const left = await readFile(plistPath(), "utf8").catch(() => null)
      if (left !== null && left !== daemonPlist(app)) await rm(plistPath(), { force: true })
    }
    if (existsSync(optOutPath())) return
    const current = await readFile(plistPath(), "utf8").catch(() => null)
    if (current === daemonPlist(app) && (await daemonLoginJob()).loaded) return
    await setDaemonLogin(app, true)
  } catch {
    // A failed install stays quiet; the settings toggle still works.
  }
}

/**
 * What of a loaded job isn't this app's: its program, the daemon script it
 * runs, or the build it says it is (`MAKO_DAEMON_VERSION`). A field launchd
 * didn't show proves nothing, so a job is never taken for another's on what
 * can't be read.
 */
export function foreignDaemonJob(job: DaemonLoginJob, app: DaemonApp): ("program" | "script" | "version")[] {
  const differs: ("program" | "script" | "version")[] = []
  if (job.program !== undefined && job.program !== headlessNodeExecutable()) differs.push("program")
  if (job.arguments !== undefined && !job.arguments.includes(daemonScript(app))) differs.push("script")
  if (job.version !== undefined && job.version !== buildTag(app)) differs.push("version")
  return differs
}

function launchdUid(): number {
  return process.getuid?.() ?? 501
}

/** What launchd holds for the job: whether it's loaded, its pid while it runs, and what it runs, as `launchctl print` shows it. */
export interface DaemonLoginJob {
  loaded: boolean
  pid: number | null
  program?: string
  arguments?: string[]
  /** The build the job says its daemon is (`MAKO_DAEMON_VERSION` in its environment). */
  version?: string
}

/**
 * Whether launchd currently holds the job, under which pid if it runs, and
 * the program, arguments and environment it runs with. `launchctl print` is
 * the only honest source: `bootstrap` and `bootout` report errors for jobs
 * they did in fact load or unload, which once left a job running for days
 * with its plist deleted and no host able to see it.
 */
export async function daemonLoginJob(): Promise<DaemonLoginJob> {
  if (!onMac()) return { loaded: false, pid: null }
  try {
    const { stdout } = await run("launchctl", ["print", `gui/${launchdUid()}/${LABEL}`])
    return { loaded: true, ...printedJob(stdout) }
  } catch {
    return { loaded: false, pid: null }
  }
}

/** The pid, program, arguments and daemon build in `launchctl print`'s output; what it doesn't show stays unknown. */
export function printedJob(stdout: string): Omit<DaemonLoginJob, "loaded"> {
  const pid = /\bpid = (\d+)/.exec(stdout)
  const program = /^\tprogram = (.+)$/m.exec(stdout)?.[1]
  const block = (name: string) => new RegExp(`^\\t${name} = \\{\\n((?:\\t\\t.*\\n)*)\\t\\}`, "m").exec(stdout)?.[1]?.split("\n").filter(Boolean).map((line) => line.slice(2))
  const args = block("arguments")
  const VERSION = "MAKO_DAEMON_VERSION => "
  const version = block("environment")?.find((line) => line.startsWith(VERSION))?.slice(VERSION.length)
  return {
    pid: pid ? Number(pid[1]) : null,
    ...program !== undefined && { program },
    ...args && { arguments: args },
    ...version !== undefined && { version },
  }
}

export async function daemonLoginProcess(): Promise<number | null> {
  return (await daemonLoginJob()).pid
}

/** Unload the job and wait until launchd agrees it is gone. */
export async function stopDaemonLoginJob(): Promise<void> {
  if (!onMac()) return
  await run("launchctl", ["bootout", `gui/${launchdUid()}/${LABEL}`]).catch(() => {})
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!(await daemonLoginJob()).loaded) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/**
 * Whether this host can offer the login sync at all: only on a Mac, where launchd runs it, and only for a host
 * that shares the person's data. Null otherwise, so a window draws no switch that could only fail.
 */
export async function daemonLoginChoice(app: DaemonApp): Promise<boolean | null> {
  if (!onMac() || app.isolated) return null
  return daemonLoginEnabled()
}

export async function daemonLoginEnabled(): Promise<boolean> {
  if (!onMac()) return false
  try {
    return (await readFile(plistPath(), "utf8")).includes(LABEL)
  } catch {
    return false
  }
}

export async function setDaemonLogin(app: DaemonApp, enabled: boolean): Promise<void> {
  if (app.isolated) throw new Error("This Mako keeps its data apart from yours, so it doesn't change your login sync.")
  const { mkdir: makeDir, rm: remove, writeFile: write } = await import("node:fs/promises")
  if (enabled) {
    await remove(optOutPath(), { force: true }).catch(() => {})
  } else {
    await makeDir(join(homedir(), ".mako"), { recursive: true }).catch(() => {})
    await write(optOutPath(), "").catch(() => {})
  }
  if (!onMac()) {
    throw new Error("Login start is only wired up for macOS so far")
  }
  if (enabled && !daemonLoginOwner(app))
    throw new Error("Login sync is installed from the installed Mako app, not from a development checkout.")
  if (!enabled) {
    await stopDaemonLoginJob()
    await rm(plistPath(), { force: true })
    return
  }

  const script = daemonScript(app)
  if (!existsSync(script)) throw new Error("The daemon script is missing from this build")

  const plist = daemonPlist(app, script)
  await mkdir(join(homedir(), "Library", "LaunchAgents"), { recursive: true })
  await writeFile(plistPath(), plist, "utf8")
  // Re-bootstrap so a re-save (after an app update moved the binary) takes.
  // The old job must be fully gone first: bootstrapping over a job still
  // unloading fails with "already loaded" even though the new definition
  // never took.
  await stopDaemonLoginJob()
  let failure: Error | null = null
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await run("launchctl", ["bootstrap", `gui/${launchdUid()}`, plistPath()])
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error))
    }
    // The job's presence decides, not the exit code: launchctl has returned an
    // I/O error for a bootstrap that loaded the job. Deleting the plist on that
    // verdict is what strands a job with no definition behind it.
    if ((await daemonLoginJob()).loaded) return
    await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)))
  }
  // A plist launchd will not load should not stay on disk claiming otherwise.
  await rm(plistPath(), { force: true })
  throw new Error(`launchctl refused the job: ${failure?.message ?? "unknown error"}`)
}
