import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { DRIVER_GONE } from "./scorecard-peer.ts"

/**
 * What the scorecard (`scripts/scorecard-sync.ts`) leaves on a remote Windows computer when a run ends without its
 * cleanup, and how the next run finds it: the remote computer lists what might be a run's, and this decides what to take.
 * Each PowerShell script here takes what it works on as data (`$v`, see `REMOTE_BOOT`), never spliced into its text.
 */

/**
 * The command line that runs a PowerShell script on the remote computer: it reads from its input the script and its
 * values as base64 of UTF-8 JSON (`remoteInput`), and answers in UTF-8. So no value is ever read as PowerShell, whatever
 * quotes it holds (PowerShell takes ‘ ’ ‚ ‛ for ' too), any character survives both ways, and the command line stays
 * short however much is carried (cmd.exe, which runs it, takes 8191 characters).
 */
export const REMOTE_BOOT = ["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$carried = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json
$v = $carried.values
. ([ScriptBlock]::Create($carried.script))`, "utf16le").toString("base64")]
export const remoteInput = (script: string, values: JsonObject) => Buffer.from(JSON.stringify({ script, values })).toString("base64")

/** What the remote computer has that might be a scorecard run's, as `LIST_RUNS` writes it. */
export const RemoteRunsSchema = z.object({
  /** The folder runners are written to, resolved. */
  folder: z.string(),
  /** The remote account's temp folder. */
  temp: z.string(),
  /** Whether its processes could be listed: if not, no run can be told to be over. */
  liveKnown: z.boolean(),
  /** Runs one of whose processes is there: a tunnel's session, a runner, a device or its host's parent names its run. */
  live: z.array(z.string()),
  tasks: z.array(z.object({ name: z.string(), path: z.string(), state: z.string(), execute: z.string(), arguments: z.string(), lastResult: z.number() })),
  /** Files in `folder` named `MakoScorecard-*`, with the start of each. */
  files: z.array(z.object({ name: z.string(), text: z.string() })),
  /** Whether its listening ports could be listed. */
  listenersKnown: z.boolean(),
  /** Every TCP port something there listens on, which a run draws its own around. */
  ports: z.array(z.number()),
  /**
   * Loopback ports an ssh session holds there (a tunnel's `-R`), not the ssh service's own: the session, and the run its
   * command names (`openTunnel`), or "" for a session that runs none.
   */
  listeners: z.array(z.object({ port: z.number(), pid: z.number(), run: z.string() })),
})
export type RemoteRuns = z.infer<typeof RemoteRunsSchema>

/** What to remove: tasks by name (in the root task folder), and files and folders by full path. */
export type Sweep = { tasks: string[]; paths: string[] }

/** PowerShell that lists what `RemoteRunsSchema` reads, for the checkout at `$v.dir`. */
export const LIST_RUNS = `$folder = (Resolve-Path -LiteralPath (Join-Path $v.dir '..')).Path
$liveKnown = $true
$live = @()
$processes = @{}
$runOf = @{}
try {
  foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
    $processes[[int64]$process.ProcessId] = $process
    foreach ($match in [regex]::Matches([string]$process.CommandLine, 'MakoScorecard-([0-9a-f]{8})')) { $live += $match.Groups[1].Value; $runOf[[int64]$process.ParentProcessId] = $match.Groups[1].Value }
  }
} catch { $liveKnown = $false }
$listenersKnown = $liveKnown
$ports = @()
$listeners = @()
try {
  foreach ($socket in @(Get-NetTCPConnection -ErrorAction Stop | Where-Object { [string]$_.State -eq 'Listen' })) {
    $ports += [int64]$socket.LocalPort
    $owner = $processes[[int64]$socket.OwningProcess]
    if (-not $owner -or [string]$owner.Name -notlike 'sshd*' -or @('127.0.0.1', '::1') -notcontains [string]$socket.LocalAddress) { continue }
    if ([string]$processes[[int64]$owner.ParentProcessId].Name -eq 'services.exe') { continue }
    $listeners += [ordered]@{ port = [int64]$socket.LocalPort; pid = [int64]$owner.ProcessId; run = [string]$runOf[[int64]$owner.ProcessId] }
  }
} catch { $listenersKnown = $false; $ports = @(); $listeners = @() }
$tasks = @(Get-ScheduledTask -TaskName "MakoScorecard-*" -ErrorAction SilentlyContinue | ForEach-Object { $action = @($_.Actions)[0]; $info = $_ | Get-ScheduledTaskInfo -ErrorAction SilentlyContinue; [ordered]@{ name = [string]$_.TaskName; path = [string]$_.TaskPath; state = [string]$_.State; execute = [string]$action.Execute; arguments = [string]$action.Arguments; lastResult = [int64]$info.LastTaskResult } })
$files = @(Get-ChildItem -LiteralPath $folder -File -Filter "MakoScorecard-*" -ErrorAction SilentlyContinue | ForEach-Object { $text = ""; try { $reader = [IO.StreamReader]::new($_.FullName); $buffer = [char[]]::new(4096); $text = [string]::new($buffer, 0, $reader.Read($buffer, 0, 4096)); $reader.Close() } catch { }; [ordered]@{ name = [string]$_.Name; text = $text } })
[ordered]@{ folder = $folder; temp = [string]$env:TEMP; liveKnown = $liveKnown; live = @($live | Sort-Object -Unique); tasks = $tasks; files = $files; listenersKnown = $listenersKnown; ports = @($ports | Sort-Object -Unique); listeners = $listeners } | ConvertTo-Json -Depth 4 -Compress`

/**
 * Loopback ports on the remote computer an ssh session holds that runs no scorecard tunnel's command, a line for each
 * session. A driver whose tunnel ran none (`-N`) and was killed leaves one, which can hold a port a later run draws:
 * said so it can be ended, never ended here, since it may be someone's own.
 */
export function strayListeners(runs: RemoteRuns): string[] {
  if (!runs.listenersKnown) return ["its listening ports couldn't be listed, so a port a stale tunnel holds there can't be told"]
  const bySession = new Map<number, Set<number>>()
  for (const { port, pid, run } of runs.listeners) if (!run) bySession.set(pid, (bySession.get(pid) ?? new Set()).add(port))
  return [...bySession].map(([pid, held]) => `ssh session ${pid} holds ${held.size === 1 ? "port" : "ports"} ${[...held].join(", ")} on the remote computer and runs no scorecard tunnel: a stale tunnel's, left by a killed driver whose tunnel ran no command, or someone's own`)
}

/** PowerShell that lists the processes listening on TCP port `$v.port`, for `PortOwnersSchema`. */
export const PORT_OWNERS = `$known = $true
$owners = @()
try { $owners = @(Get-NetTCPConnection -ErrorAction Stop | Where-Object { [string]$_.State -eq 'Listen' -and [int64]$_.LocalPort -eq [int64]$v.port } | ForEach-Object { [int64]$_.OwningProcess } | Sort-Object -Unique) } catch { $known = $false }
[ordered]@{ known = $known; owners = $owners } | ConvertTo-Json -Compress`
export const PortOwnersSchema = z.object({ known: z.boolean(), owners: z.array(z.number()) })

/**
 * Why a tunnel's `-R` port on the remote computer, just set up, is no use: another process listens on it too, which
 * Windows allows a second listener beside, so the run's device could reach a stale tunnel and never its own link. Nothing
 * when it's the tunnel's alone, or when that can't be told.
 */
export function portShared(port: number, { known, owners }: z.infer<typeof PortOwnersSchema>): string | undefined {
  if (!known || owners.length < 2) return undefined
  return `port ${port} on the remote computer is taken: processes ${owners.join(", ")} all listen on it`
}

/**
 * PowerShell that removes each of `$v.tasks` from the root task folder and each of `$v.paths`, and writes what's still
 * there, a line each. A link (a junction, a symbolic link) is removed itself, never what it points to, inside a folder as
 * at the top. It ends no process: a device still running is ended first, by `END_PROCESSES`.
 */
export const REMOVE = `$left = @()
foreach ($task in @($v.tasks)) {
  if (Get-ScheduledTask -TaskPath '\\' -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskPath '\\' -TaskName $task -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskPath '\\' -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue }
  if (Get-ScheduledTask -TaskPath '\\' -TaskName $task -ErrorAction SilentlyContinue) { $left += "its task $task" }
}
function Remove-Tree([string]$path) {
  $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  if (-not $item) { return }
  try {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { if ($item.PSIsContainer) { [IO.Directory]::Delete($path) } else { [IO.File]::Delete($path) }; return }
    if ($item.PSIsContainer) {
      foreach ($child in @(Get-ChildItem -LiteralPath $path -Force -ErrorAction SilentlyContinue)) { Remove-Tree $child.FullName }
      $item.Attributes = [IO.FileAttributes]::Directory
      [IO.Directory]::Delete($path)
    } else {
      $item.Attributes = [IO.FileAttributes]::Normal
      [IO.File]::Delete($path)
    }
  } catch { }
}
foreach ($path in @($v.paths)) { Remove-Tree $path; if (Test-Path -LiteralPath $path) { $left += $path } }
$left -join [Environment]::NewLine`

/** A process on the remote computer, as `LIST_PROCESSES` writes it: `created` in microseconds since 1970. */
const ProcessSchema = z.object({ pid: z.number(), name: z.string(), created: z.number(), line: z.string() })
export type RemoteProcess = z.infer<typeof ProcessSchema>
/** Its processes, or `known: false` when they couldn't be listed. */
export const ProcessesSchema = z.object({ known: z.boolean(), processes: z.array(ProcessSchema) })
export type RemoteProcesses = z.infer<typeof ProcessesSchema>

/** `$at`, a time, in whole microseconds since 1970: integer arithmetic throughout, which a double would round. */
const MICROSECONDS = "$($ticks = $at.ToUniversalTime().Ticks - 621355968000000000; ($ticks - $ticks % 10) / 10)"

/** PowerShell that lists the remote computer's processes, for `ProcessesSchema`. */
export const LIST_PROCESSES = `$known = $true
$processes = @()
try {
  foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
    $at = $process.CreationDate
    if (-not $at) { continue }
    $processes += [ordered]@{ pid = [int64]$process.ProcessId; name = [string]$process.Name; created = [int64]${MICROSECONDS}; line = [string]$process.CommandLine }
  }
} catch { $known = $false; $processes = @() }
[ordered]@{ known = $known; processes = $processes } | ConvertTo-Json -Depth 3 -Compress`

/**
 * PowerShell that ends each of `$v.targets` (`{ pid, created }`), and only a process that is still that one: each is
 * held open first (which keeps its id from being given to another process), checked to have started when it was listed
 * as starting, and only then ended. Nothing else is ended: not a tree, not a child.
 */
export const END_PROCESSES = `foreach ($target in @($v.targets)) {
  try {
    $process = [Diagnostics.Process]::GetProcessById([int]$target.pid)
    [void]$process.Handle
    $at = $process.StartTime
    if ([int64]${MICROSECONDS} -eq [int64]$target.created) { $process.Kill(); [void]$process.WaitForExit(5000) }
    $process.Dispose()
  } catch { }
}`

/**
 * The processes of device `task` still on the remote computer that this may end: the device's own node processes, and
 * nothing else. Each is node.exe, and its command line ends with the device's own command (`deviceArgs`, as its runner
 * wrote it), which names its run, its port and its folder. Its host and what that started end with it, since Node puts
 * each child it starts on Windows in a job that's closed when it ends; the runner then goes on to remove its folder and
 * itself. Its console and runner are left to end once it has. Nothing for a name the scorecard doesn't give.
 */
export function deviceRoots(processes: RemoteProcess[], { task, deviceArgs }: { task: string; deviceArgs: string[] }): RemoteProcess[] {
  const run = TASK.exec(task)?.[1]
  if (!run || !commandLine(deviceArgs).includes(` --run ${run} `)) return []
  const command = ` ${commandLine(deviceArgs)}`
  return processes.filter((process) => process.name.toLowerCase() === "node.exe" && process.line.trimEnd().endsWith(command))
}

/** How ending a remote device went: what it ended, or why nothing of it may be removed. */
export type Ending = { ended: true; what: string[] } | { ended: false; why: string }

/**
 * Ends a remote device that didn't end when stopped (`deviceRoots`), and makes sure it did: listed, ended, and listed
 * again. Anything short of that (a listing that failed or couldn't be read, an ending that failed, one of them still
 * there) says why, and nothing of the device may then be removed: it may still be writing there.
 */
export async function endDevice({ list, end, task, deviceArgs }: { list: () => Promise<RemoteProcesses>; end: (targets: { pid: number; created: number }[]) => Promise<void>; task: string; deviceArgs: string[] }): Promise<Ending> {
  const named = (process: RemoteProcess) => `${process.name} ${process.pid}`
  try {
    const before = await list()
    if (!before.known) return { ended: false, why: "its processes couldn't be listed" }
    const targets = deviceRoots(before.processes, { task, deviceArgs })
    if (!targets.length) return { ended: true, what: [] }
    await end(targets.map(({ pid, created }) => ({ pid, created })))
    const after = await list()
    if (!after.known) return { ended: false, why: "its processes couldn't be listed once ended" }
    const alive = targets.filter((target) => after.processes.some((process) => process.pid === target.pid && process.created === target.created))
    if (alive.length) return { ended: false, why: `${alive.map(named).join(", ")} still running` }
    return { ended: true, what: targets.map(named) }
  } catch (error) {
    return { ended: false, why: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * A remote device's cleanup once its stop has had its time: a device still running (`ended`: whether its runner has
 * deleted itself) is ended first, and its runner given its time to finish; then its task, runner, log and, unless kept,
 * its folder are removed. When it couldn't be ended for certain, nothing is removed. What stays, said.
 */
export async function cleanUpDevice({ task, runner, log, home, keep, ended, endIt, runnerGone, remove }: {
  task: string; runner: string; log: string; home: string; keep: boolean; ended: boolean
  endIt: () => Promise<Ending>; runnerGone: () => Promise<void>; remove: (what: Sweep) => Promise<string[]>
}): Promise<string[]> {
  if (!ended) {
    const ending = await endIt()
    if (!ending.ended) return [`${task}'s device may still be running (${ending.why}), so its task, runner, log and folder stay`]
    await runnerGone()
  }
  const left = await remove({ tasks: [task], paths: [runner, log, ...(keep ? [] : [home])] })
  return left.map((what) => `${what} stays on the remote computer`)
}

/** PowerShell that writes out `$v.path`, a device's log, though its device may still be writing it. */
export const COPY_LOG = `$stream = [IO.FileStream]::new($v.path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
[Console]::Out.Write([IO.StreamReader]::new($stream).ReadToEnd())
$stream.Close()`

/**
 * PowerShell that writes a device's runner (`$v.text` to `$v.runner`, UTF-8) and makes its task (`$v.task`, in the root
 * task folder) and runs it. The task can start only within a minute of being made, and Windows deletes it once that
 * minute is past, so it goes even if no run comes back to remove it. Whether Windows waits for its device to end first
 * doesn't matter: what tells a run is alive (`LIST_RUNS`) and what ends a device (`endDevice`) go by its processes.
 */
export const MAKE_TASK = `$ErrorActionPreference = "Stop"
[IO.File]::WriteAllText($v.runner, $v.text, (New-Object Text.UTF8Encoding $false))
$now = Get-Date
$trigger = New-ScheduledTaskTrigger -Once -At $now.AddMinutes(-1)
$trigger.EndBoundary = $now.AddMinutes(1).ToString("s")
$action = New-ScheduledTaskAction -Execute "conhost.exe" -Argument ('--headless "' + $v.runner + '"')
$settings = New-ScheduledTaskSettingsSet -DeleteExpiredTaskAfter ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
Register-ScheduledTask -TaskPath '\\' -TaskName $v.task -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskPath '\\' -TaskName $v.task`

/** Arguments as cmd.exe and Node quote them on a command line: one holding more than a word in quotes. */
export const commandLine = (args: string[]) => args.map((text) => (/^[\w.:\\/-]+$/.test(text) ? text : `"${text}"`)).join(" ")

/**
 * The runner of a device's task: `call`, so it goes on once the device ends however it ended. It removes the device's
 * log if its driver had gone, and its folder (a device killed with its process tree can't), and then deletes itself,
 * which is what says its device has ended. (The task can't delete itself: it runs without the right to.) Paths are
 * quoted, and `%` doubled, which a batch file would read as a variable. It's UTF-8, which `chcp` has cmd.exe read the
 * rest of it in, so a path outside the console's code page holds.
 */
export function runnerScript({ dir, args, log, home }: { dir: string; args: string[]; log: string; home: string | undefined }): string {
  const quoted = (text: string) => `"${text}"`
  const batch = (line: string) => line.replaceAll("%", "%%")
  return [
    "@echo off",
    "chcp 65001 >nul",
    batch(`cd /d ${quoted(dir)} && call node_modules\\.bin\\tsx.cmd ${commandLine(args)} > ${quoted(log)} 2>&1`),
    batch(`if errorlevel ${DRIVER_GONE} if not errorlevel ${DRIVER_GONE + 1} del ${quoted(log)}`),
    ...(home ? [batch(`rmdir /s /q ${quoted(home)} 2>nul`)] : []),
    `(goto) 2>nul & del "%~f0"`,
    "",
  ].join("\r\n")
}

/** A task that has never run: one being set up. */
const NEVER_RAN = 267011
/** The names the scorecard gives a device's task, runner and log: its run, and the device's role. */
const NAME = /^(MakoScorecard-([0-9a-f]{8})-(?:owner|watcher))\.(cmd|log)$/
const TASK = /^MakoScorecard-([0-9a-f]{8})-(?:owner|watcher)$/
/** A runner's folder, which it removes once its device has ended: the run's own, named after its task. */
const HOME = /^rmdir \/s \/q "?([^"\r\n]+?)"?(?: 2>nul)?\s*$/m

/** Whether `text` is the runner the scorecard writes for run `run`: its device command, for that run. */
function runnerOf(text: string, run: string): boolean {
  return text.includes("call node_modules\\.bin\\tsx.cmd") && text.includes("scripts/scorecard-sync.ts --role device") && text.includes(`--run ${run}`)
}

/**
 * What a scorecard run that ended without its cleanup left, and only what it provably made: a task in the root task
 * folder named as the scorecard names one, whose action is a headless console running the runner of that very name in
 * the folder runners go to; a runner of that name holding that run's device command; the folder that runner names,
 * only where a run's folder goes (`homes`: the temp folder, or the `--remote-root` asked for), named after its task; a
 * log of that name the device wrote. Nothing of a run one of whose processes is still there, nor of a task running or
 * not yet run, and nothing at all when the processes couldn't be listed.
 */
export function sweep(runs: RemoteRuns, { homes = [runs.temp] }: { homes?: string[] } = {}): Sweep {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const at = (name: string) => `${runs.folder}\\${name}`
  const live = (run: string) => runs.live.includes(run)
  if (!runs.liveKnown) return { tasks: [], paths: [] }
  const file = (name: string) => runs.files.find((each) => same(each.name, name))
  const found: Sweep = { tasks: [], paths: [] }
  /** A runner's path, its log's and its folder's, once the runner is shown to be run `run`'s. */
  const runnerAndFolder = (task: string, run: string): string[] | undefined => {
    const text = file(`${task}.cmd`)?.text
    if (text === undefined) return []
    if (!runnerOf(text, run)) return undefined
    const home = HOME.exec(text)?.[1]?.replaceAll("%%", "%")
    return [at(`${task}.cmd`), ...(home && homes.some((root) => same(home, `${root}\\${task}`)) ? [home] : [])]
  }
  for (const task of runs.tasks) {
    const run = TASK.exec(task.name)?.[1]
    const runner = /^--headless\s+"?([^"]+?)"?\s*$/.exec(task.arguments)?.[1]
    const program = task.execute.split("\\").at(-1) ?? ""
    if (!run || task.path !== "\\" || live(run) || !same(program, "conhost.exe") || !runner || !same(runner, at(`${task.name}.cmd`))) continue
    if (task.state === "Running" || (file(`${task.name}.cmd`) && task.lastResult === NEVER_RAN)) continue
    const own = runnerAndFolder(task.name, run)
    if (!own) continue
    found.tasks.push(task.name)
    found.paths.push(...own.slice(0, 1), at(`${task.name}.log`), ...own.slice(1))
  }
  for (const each of runs.files) {
    const [, task = "", run = "", kind] = NAME.exec(each.name) ?? []
    if (!kind || live(run) || runs.tasks.some((other) => same(other.name, task)) || found.paths.includes(at(each.name))) continue
    if (kind === "cmd") {
      const own = runnerAndFolder(task, run)
      if (own) found.paths.push(...own.slice(0, 1), at(`${task}.log`), ...own.slice(1))
    } else if (!file(`${task}.cmd`) && each.text.includes("its folder is ") && !found.paths.includes(at(each.name))) found.paths.push(at(each.name))
  }
  return found
}
