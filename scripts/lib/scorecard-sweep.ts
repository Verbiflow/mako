import { z } from "zod"

/**
 * What the scorecard (`scripts/scorecard-sync.ts`) leaves on a remote Windows computer when a run ends without its
 * cleanup, and how the next run finds it: the remote computer lists what might be a run's, and this decides what to take.
 */

/** What the remote computer has that might be a scorecard run's, as `LIST_RUNS` writes it. */
export const RemoteRunsSchema = z.object({
  /** The folder runners are written to, resolved. */
  folder: z.string(),
  /** The remote account's temp folder. */
  temp: z.string(),
  /** Runs whose tunnel session is up there: their session's command names them. */
  live: z.array(z.string()),
  tasks: z.array(z.object({ name: z.string(), state: z.string(), execute: z.string(), arguments: z.string(), lastResult: z.number() })),
  /** Files in `folder` named `MakoScorecard-*`, with the start of each. */
  files: z.array(z.object({ name: z.string(), text: z.string() })),
})
export type RemoteRuns = z.infer<typeof RemoteRunsSchema>

/** What to remove: tasks by name, and files and folders by full path. */
export type Sweep = { tasks: string[]; paths: string[] }

/** PowerShell that lists what `RemoteRunsSchema` reads, for the checkout at `dir` (quoted for PowerShell). */
export const LIST_RUNS = (dir: string) => `$folder = (Resolve-Path -LiteralPath (Join-Path ${dir} '..')).Path
$live = @(Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" -ErrorAction SilentlyContinue | ForEach-Object { if ($_.CommandLine -match 'rem MakoScorecard-([0-9a-f]{8})') { $Matches[1] } })
$tasks = @(Get-ScheduledTask -TaskName "MakoScorecard-*" -ErrorAction SilentlyContinue | ForEach-Object { $action = @($_.Actions)[0]; $info = $_ | Get-ScheduledTaskInfo -ErrorAction SilentlyContinue; [ordered]@{ name = [string]$_.TaskName; state = [string]$_.State; execute = [string]$action.Execute; arguments = [string]$action.Arguments; lastResult = [int64]$info.LastTaskResult } })
$files = @(Get-ChildItem -LiteralPath $folder -File -Filter "MakoScorecard-*" -ErrorAction SilentlyContinue | ForEach-Object { $text = ""; try { $reader = [IO.StreamReader]::new($_.FullName); $buffer = [char[]]::new(4096); $text = [string]::new($buffer, 0, $reader.Read($buffer, 0, 4096)); $reader.Close() } catch { }; [ordered]@{ name = [string]$_.Name; text = $text } })
[ordered]@{ folder = $folder; temp = [string]$env:TEMP; live = $live; tasks = $tasks; files = $files } | ConvertTo-Json -Depth 4 -Compress`

/** A task that has never run: one being set up. */
const NEVER_RAN = 267011

/** What a run that ended without its cleanup left, and nothing of a live run's. */
export function sweep(runs: RemoteRuns): Sweep {
  const ended = (name: string) => {
    const run = /^MakoScorecard-([0-9a-f]{8})-/.exec(name)?.[1]
    return !(run && runs.live.includes(run))
  }
  const exists = (path: string) => runs.files.some((file) => `${runs.folder}\\${file.name}`.toLowerCase() === path.toLowerCase())
  const found: Sweep = { tasks: [], paths: [] }
  for (const task of runs.tasks) {
    const runner = task.arguments.replace(/^--headless\s+/, "")
    if (task.state === "Running" || !ended(task.name) || (exists(runner) && task.lastResult === NEVER_RAN)) continue
    found.tasks.push(task.name)
    found.paths.push(runner, runner.replace(/\.cmd$/, ".log"))
  }
  for (const file of runs.files) {
    const name = file.name.replace(/\.cmd$/, "")
    if (!file.name.endsWith(".cmd") || !ended(name) || runs.tasks.some((task) => task.name === name)) continue
    found.paths.push(`${runs.folder}\\${file.name}`, `${runs.folder}\\${name}.log`)
  }
  return found
}
