import { z } from "zod"
import { DRIVER_GONE } from "./scorecard-peer.ts"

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

/**
 * The runner of a device's task: `call`, so it goes on once the device ends however it ended. It removes the device's
 * log if its driver had gone, and its folder (a device killed with its process tree can't), and then deletes itself,
 * which is what says its device has ended. (The task can't delete itself: it runs without the right to.) Paths are
 * quoted, and `%` doubled, which a batch file would read as a variable.
 */
export function runnerScript({ dir, args, log, home }: { dir: string; args: string[]; log: string; home: string | undefined }): string {
  const quoted = (text: string) => `"${text}"`
  const arg = (text: string) => (/^[\w.:\\/-]+$/.test(text) ? text : quoted(text))
  const batch = (line: string) => line.replaceAll("%", "%%")
  return [
    "@echo off",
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
 * What a scorecard run that ended without its cleanup left, and only what it provably made: a task named as the
 * scorecard names one, whose action is a headless console running the runner of that very name in the folder runners
 * go to; a runner of that name holding that run's device command; that runner's own folder; a log of that name the
 * device wrote. Nothing of a run whose tunnel is up, nor of a task running or not yet run.
 */
export function sweep(runs: RemoteRuns): Sweep {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const at = (name: string) => `${runs.folder}\\${name}`
  const live = (run: string) => runs.live.includes(run)
  const file = (name: string) => runs.files.find((each) => same(each.name, name))
  const found: Sweep = { tasks: [], paths: [] }
  /** A runner's path, its log's and its folder's, once the runner is shown to be run `run`'s. */
  const runnerAndFolder = (task: string, run: string): string[] | undefined => {
    const text = file(`${task}.cmd`)?.text
    if (text === undefined) return []
    if (!runnerOf(text, run)) return undefined
    const home = HOME.exec(text)?.[1]?.replaceAll("%%", "%")
    return [at(`${task}.cmd`), ...(home && same(home.split("\\").at(-1) ?? "", task) ? [home] : [])]
  }
  for (const task of runs.tasks) {
    const run = TASK.exec(task.name)?.[1]
    const runner = /^--headless\s+"?([^"]+?)"?\s*$/.exec(task.arguments)?.[1]
    const program = task.execute.split("\\").at(-1) ?? ""
    if (!run || live(run) || !same(program, "conhost.exe") || !runner || !same(runner, at(`${task.name}.cmd`))) continue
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
