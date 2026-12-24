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
})
export type RemoteRuns = z.infer<typeof RemoteRunsSchema>

/** What to remove: tasks by name (in the root task folder), and files and folders by full path. */
export type Sweep = { tasks: string[]; paths: string[] }

/** PowerShell that lists what `RemoteRunsSchema` reads, for the checkout at `$v.dir`. */
export const LIST_RUNS = `$folder = (Resolve-Path -LiteralPath (Join-Path $v.dir '..')).Path
$liveKnown = $true
$live = @()
try { foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction Stop)) { foreach ($match in [regex]::Matches([string]$process.CommandLine, 'MakoScorecard-([0-9a-f]{8})')) { $live += $match.Groups[1].Value } } } catch { $liveKnown = $false }
$tasks = @(Get-ScheduledTask -TaskName "MakoScorecard-*" -ErrorAction SilentlyContinue | ForEach-Object { $action = @($_.Actions)[0]; $info = $_ | Get-ScheduledTaskInfo -ErrorAction SilentlyContinue; [ordered]@{ name = [string]$_.TaskName; path = [string]$_.TaskPath; state = [string]$_.State; execute = [string]$action.Execute; arguments = [string]$action.Arguments; lastResult = [int64]$info.LastTaskResult } })
$files = @(Get-ChildItem -LiteralPath $folder -File -Filter "MakoScorecard-*" -ErrorAction SilentlyContinue | ForEach-Object { $text = ""; try { $reader = [IO.StreamReader]::new($_.FullName); $buffer = [char[]]::new(4096); $text = [string]::new($buffer, 0, $reader.Read($buffer, 0, 4096)); $reader.Close() } catch { }; [ordered]@{ name = [string]$_.Name; text = $text } })
[ordered]@{ folder = $folder; temp = [string]$env:TEMP; liveKnown = $liveKnown; live = @($live | Sort-Object -Unique); tasks = $tasks; files = $files } | ConvertTo-Json -Depth 4 -Compress`

/**
 * PowerShell that ends the processes whose command line names each of `$v.ending` (a device's task: its runner, the
 * device and all they started, by tree), then removes each of `$v.tasks` from the root task folder and each of
 * `$v.paths`, and writes what's still there, a line each. A link (a junction, a symbolic link) is removed itself, never
 * what it points to, inside a folder as at the top.
 */
export const REMOVE = `$left = @()
foreach ($name in @($v.ending)) {
  foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) { if (([string]$process.CommandLine).IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) { taskkill /F /T /PID $process.ProcessId 2>&1 | Out-Null } }
  Start-Sleep -Seconds 1
  foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) { if (([string]$process.CommandLine).IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $left += "its process $($process.ProcessId) ($($process.Name))" } }
}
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

/** PowerShell that writes out `$v.path`, a device's log, though its device may still be writing it. */
export const COPY_LOG = `$stream = [IO.FileStream]::new($v.path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
[Console]::Out.Write([IO.StreamReader]::new($stream).ReadToEnd())
$stream.Close()`

/**
 * PowerShell that writes a device's runner (`$v.text` to `$v.runner`, UTF-8) and makes its task (`$v.task`, in the root
 * task folder) and runs it. The task can start only within a minute of being made, and Windows deletes it once that
 * minute is past, so it goes even if no run comes back to remove it. Whether Windows waits for its device to end first
 * doesn't matter: what tells a run is alive (`LIST_RUNS`) and what ends a device (`REMOVE`) go by its processes.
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

/**
 * The runner of a device's task: `call`, so it goes on once the device ends however it ended. It removes the device's
 * log if its driver had gone, and its folder (a device killed with its process tree can't), and then deletes itself,
 * which is what says its device has ended. (The task can't delete itself: it runs without the right to.) Paths are
 * quoted, and `%` doubled, which a batch file would read as a variable. It's UTF-8, which `chcp` has cmd.exe read the
 * rest of it in, so a path outside the console's code page holds.
 */
export function runnerScript({ dir, args, log, home }: { dir: string; args: string[]; log: string; home: string | undefined }): string {
  const quoted = (text: string) => `"${text}"`
  const arg = (text: string) => (/^[\w.:\\/-]+$/.test(text) ? text : quoted(text))
  const batch = (line: string) => line.replaceAll("%", "%%")
  return [
    "@echo off",
    "chcp 65001 >nul",
    batch(`cd /d ${quoted(dir)} && call node_modules\\.bin\\tsx.cmd ${args.map(arg).join(" ")} > ${quoted(log)} 2>&1`),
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
