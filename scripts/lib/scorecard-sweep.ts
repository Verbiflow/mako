import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { boundedCommand, PortTaken, type Tunnel } from "./scorecard-command.ts"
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
  /**
   * Runs one of whose processes is there: a tunnel's session, a runner, a device, or anything still in or naming its
   * folder (whose name holds its run's), in its command line or program path.
   */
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
  /** The shell its ssh server runs commands in (OpenSSH's DefaultShell), or "" for its default, cmd.exe. */
  shell: z.string(),
  /**
   * Folders named `MakoScorecard-*` where a run's folder goes (the temp folder, and each of `$v.roots`), each with the
   * start of the mark a device leaves in its own (`FOLDER_MARK`), and whether it's a link.
   */
  homes: z.array(z.object({ path: z.string(), link: z.boolean(), mark: z.string() })),
})
export type RemoteRuns = z.infer<typeof RemoteRunsSchema>

/** What to remove: tasks by name (in the root task folder), and files and folders by full path. */
export type Sweep = { tasks: string[]; paths: string[] }

/**
 * The mark a device leaves in its folder, which is how a later run's sweep tells a folder it may take: its run's, and
 * whether it was kept. A folder something outlasted stays when its device ends, and its task, runner and log may all go
 * before it can; this is what's left to say whose it is.
 */
export const FOLDER_MARK = "MakoScorecard.json"
const FolderMarkSchema = z.object({ run: z.string(), kept: z.boolean() })
export const folderMark = (mark: z.infer<typeof FolderMarkSchema>) => JSON.stringify(mark)
const readFolderMark = (text: string) => {
  try {
    return FolderMarkSchema.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** What `LIST_RUNS` answered, read and checked: a remote computer whose ssh server can't carry the tunnels is refused. */
export function readRemoteRuns(text: string): RemoteRuns {
  const runs = RemoteRunsSchema.parse(JSON.parse(text))
  const unfit = shellProblem(runs.shell)
  if (unfit) throw new Error(`${unfit}: set it back (Remove-ItemProperty HKLM:\\SOFTWARE\\OpenSSH -Name DefaultShell) or use another computer`)
  return runs
}

/**
 * What a run reads of earlier runs on the remote computer, through `list` (`LIST_RUNS`, with its checkout `dir`): its
 * listing, of the folders under its temp folder and `root` (`--remote-root`), where a device's folder goes, and what of
 * it to remove (`sweep`), taken from under those same folders.
 */
export async function readEarlierRuns({ dir, root, list }: { dir: string; root: string | undefined; list: (input: { dir: string; roots: string[] }) => Promise<string> }): Promise<{ runs: RemoteRuns; swept: Sweep }> {
  const roots = root ? [root] : []
  const runs = readRemoteRuns(await list({ dir, roots }))
  return { runs, swept: sweep(runs, { homes: [runs.temp, ...roots] }) }
}

/** PowerShell that lists what `RemoteRunsSchema` reads, for the checkout at `$v.dir` and the run folders under `$v.roots`. */
export const LIST_RUNS = `$folder = (Resolve-Path -LiteralPath (Join-Path $v.dir '..')).Path
$homes = @()
foreach ($root in @(@([string]$env:TEMP) + @($v.roots) | Where-Object { $_ })) {
  foreach ($item in @(Get-ChildItem -LiteralPath $root -Directory -Force -Filter "MakoScorecard-*" -ErrorAction SilentlyContinue)) {
    $mark = ""
    try { $reader = [IO.StreamReader]::new((Join-Path $item.FullName '${FOLDER_MARK}')); try { $buffer = [char[]]::new(1024); $mark = [string]::new($buffer, 0, $reader.Read($buffer, 0, 1024)) } finally { $reader.Close() } } catch { }
    $homes += [ordered]@{ path = [string]$item.FullName; link = [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint); mark = $mark }
  }
}
$shell = [string](Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\OpenSSH' -ErrorAction SilentlyContinue).DefaultShell
$tasks = @(Get-ScheduledTask -TaskName "MakoScorecard-*" -ErrorAction SilentlyContinue | ForEach-Object { $action = @($_.Actions)[0]; $info = $_ | Get-ScheduledTaskInfo -ErrorAction SilentlyContinue; [ordered]@{ name = [string]$_.TaskName; path = [string]$_.TaskPath; state = [string]$_.State; execute = [string]$action.Execute; arguments = [string]$action.Arguments; lastResult = [int64]$info.LastTaskResult } })
$files = @(Get-ChildItem -LiteralPath $folder -File -Filter "MakoScorecard-*" -ErrorAction SilentlyContinue | ForEach-Object { $text = ""; try { $reader = [IO.StreamReader]::new($_.FullName); try { $buffer = [char[]]::new(4096); $text = [string]::new($buffer, 0, $reader.Read($buffer, 0, 4096)) } finally { $reader.Close() } } catch { }; [ordered]@{ name = [string]$_.Name; text = $text } })
# What could be an earlier run's is listed first, and its processes last: a run that starts in between is then seen live.
$liveKnown = $true
$live = @()
$processes = @{}
$runOf = @{}
try {
  foreach ($process in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
    $processes[[int64]$process.ProcessId] = $process
    foreach ($match in [regex]::Matches([string]$process.CommandLine + ' ' + [string]$process.ExecutablePath, 'MakoScorecard-([0-9a-f]{8})', 'IgnoreCase')) { $run = $match.Groups[1].Value.ToLowerInvariant(); $live += $run; $runOf[[int64]$process.ParentProcessId] = $run }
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
[ordered]@{ folder = $folder; temp = [string]$env:TEMP; liveKnown = $liveKnown; live = @($live | Sort-Object -Unique); tasks = $tasks; files = $files; listenersKnown = $listenersKnown; ports = @($ports | Sort-Object -Unique); listeners = $listeners; shell = $shell; homes = $homes } | ConvertTo-Json -Depth 4 -Compress`

/**
 * Why the remote computer's ssh server can't carry the scorecard's tunnels: it runs commands in a shell other than
 * cmd.exe, which their command is written for (`openTunnel`). PowerShell and pwsh fail it before it's up; another
 * shell would end it once up. Nothing when it's cmd.exe, OpenSSH's default.
 */
export function shellProblem(shell: string): string | undefined {
  const program = lastPart(shell.trim().replace(/^"(.*)"$/, "$1").trim()).toLowerCase()
  if (!program || program === "cmd.exe" || program === "cmd") return undefined
  return `the remote computer's ssh server runs commands in ${shell} (OpenSSH's DefaultShell), and the scorecard's tunnels need cmd.exe, its default`
}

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
export type PortOwners = z.infer<typeof PortOwnersSchema>

/**
 * Why a tunnel's `-R` port on the remote computer, just set up, is no use: another process listens on it too, which
 * Windows allows a second listener beside, so the run's device could reach a stale tunnel and never its own link. Nothing
 * when it's the tunnel's alone, or when that can't be told.
 */
export function portShared(port: number, { known, owners }: PortOwners): string | undefined {
  if (!known || owners.length < 2) return undefined
  return `port ${port} on the remote computer is taken: processes ${owners.join(", ")} all listen on it`
}

/** Where the run draws the ports it uses on the remote computer: below what Windows reserves for Hyper-V and WSL. */
export const PORTS = { device: { from: 47_000, span: 900 }, link: { from: 48_000, span: 900 }, direct: { from: 46_000, span: 900 } }

/** A port `draw` gives that isn't `apart`: one drawn once another's probe has let its port go can be that one again. */
export async function drawApart(draw: () => Promise<number>, apart: number): Promise<number> {
  for (;;) {
    const port = await draw()
    if (port !== apart) return port
  }
}

/**
 * The ports a run uses on the remote computer, each away from what listens there and from each other (`taken`): a
 * device's, which it listens on itself, and the ones a tunnel has the remote computer listen on (`forwardPort`), a
 * device's link and the direct route's.
 */
export function remotePorts(taken: Set<number>, { owners, say }: { owners: (port: number) => Promise<PortOwners>; say: (line: string) => void }) {
  return {
    device: () => drawPort(taken, PORTS.device),
    direct: () => drawPort(taken, PORTS.direct),
    forwardLink: <T extends { up: Promise<void>; child: { kill: () => boolean } }>(open: (port: number) => T) => forwardPort({ taken, range: PORTS.link, open, owners, say }),
    forwardDirect: <T extends { up: Promise<void>; child: { kill: () => boolean } }>(open: (port: number) => T) => forwardPort({ taken, range: PORTS.direct, open, owners, say }),
  }
}

/** A port drawn for the run on the remote computer: in `from` to `from + span - 1`, none of `taken`, which it then joins. */
export function drawPort(taken: Set<number>, { from, span }: { from: number; span: number }, random = Math.random): number {
  const free = Array.from({ length: span }, (_, at) => from + at).filter((port) => !taken.has(port))
  const port = free[Math.floor(random() * free.length)]
  if (port === undefined) throw new Error(`no port from ${from} to ${from + span - 1} is free on the remote computer`)
  taken.add(port)
  return port
}

/**
 * A tunnel that has the remote computer listen on a port of the run's own (`-R`): the port drawn (`drawPort`, away from
 * what listens there), the tunnel opened (`open`), and once it's up, the port checked to have no other listener there
 * (`owners`, `portShared`). A port taken, or shared, is given up for another, its ssh ended, up to `attempts` times;
 * anything else fails at once, as what it is. A port whose listeners can't be told is used, and said to be.
 */
export async function forwardPort<T extends { up: Promise<void>; child: { kill: () => boolean } } = Tunnel>({ taken, range, open, owners, say, attempts = 3, random }: {
  taken: Set<number>; range: { from: number; span: number }
  open: (port: number) => T
  owners: (port: number) => Promise<PortOwners>
  say: (line: string) => void; attempts?: number; random?: () => number
}): Promise<{ port: number; tunnel: T }> {
  // Whether any port tried was taken or refused there, which the remote's ssh server may be why of.
  let there = false
  for (let attempt = 1; ; attempt++) {
    const port = drawPort(taken, range, random)
    const tunnel = open(port)
    try {
      await tunnel.up
      const held = await owners(port)
      if (!held.known) say(`couldn't tell whether anything else listens on port ${port} on the remote computer; using it`)
      const shared = portShared(port, held)
      if (shared) throw new PortTaken(shared)
      return { port, tunnel }
    } catch (error) {
      tunnel.child.kill()
      if (!(error instanceof PortTaken)) throw error
      there ||= !error.here
      if (attempt >= attempts) throw new Error(`${error.message}; ${attempts} ports tried, ${there ? "each taken or refused: its ssh server may not allow remote forwarding (AllowTcpForwarding, PermitListen)" : "each taken on this computer"}`)
      say(`${error.message}; trying another port there`)
    }
  }
}

/**
 * PowerShell that removes each of `$v.tasks` from the root task folder and each of `$v.paths`, and writes what's still
 * there, a line each. A link (a junction, a symbolic link) is removed itself, never what it points to, inside a folder as
 * at the top. It ends no process of its own accord: `Stop-ScheduledTask` ends a task's instance still running, which
 * the sweep never takes (it skips a running task) and the cleanup reaches only once its device has ended
 * (`cleanUpDevice`); a device still running is ended first, by its own processes (`END_PROCESSES`).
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

/**
 * A process on the remote computer, as `LIST_PROCESSES` writes it: `created` in microseconds since 1970, and `path` its
 * program's.
 */
const ProcessSchema = z.object({ pid: z.number(), name: z.string(), created: z.number(), line: z.string(), path: z.string() })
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
    $processes += [ordered]@{ pid = [int64]$process.ProcessId; name = [string]$process.Name; created = [int64]${MICROSECONDS}; line = [string]$process.CommandLine; path = [string]$process.ExecutablePath }
  }
} catch { $known = $false; $processes = @() }
[ordered]@{ known = $known; processes = $processes } | ConvertTo-Json -Depth 3 -Compress`

/**
 * How far apart, in microseconds, two readings of one process's start may be: Win32_Process's and the process's own
 * (`Process.StartTime`), which may round where the other truncates. A process given a pid since started after the one
 * listed had ended, after the listing: milliseconds later at the least, never this close.
 */
export const START_SKEW_US = 10

/** What `END_PROCESSES` is given to end `targets`: they, and how far apart a start may be read. */
export const endProcessesInput = (targets: { pid: number; created: number }[]) => ({ targets, skew: START_SKEW_US })

/** Whether `process` is the one listed as `target`: the same id, started at the same time. */
const isTarget = (process: { pid: number; created: number }, target: { pid: number; created: number }) =>
  process.pid === target.pid && Math.abs(process.created - target.created) <= START_SKEW_US

/**
 * PowerShell that ends each of `$v.targets` (`{ pid, created }`), and only a process that is still that one: each is
 * held open first (which keeps its id from being given to another process), checked to have started when it was listed
 * as starting (within `$v.skew` microseconds, `START_SKEW_US`), and only then ended. Nothing else is ended: not a tree,
 * not a child.
 */
export const END_PROCESSES = `foreach ($target in @($v.targets)) {
  try {
    $process = [Diagnostics.Process]::GetProcessById([int]$target.pid)
    [void]$process.Handle
    $at = $process.StartTime
    if ([Math]::Abs([int64]${MICROSECONDS} - [int64]$target.created) -le [int64]$v.skew) { $process.Kill(); [void]$process.WaitForExit(5000) }
    $process.Dispose()
  } catch { }
}`

/** A remote device's command, as its runner runs it: its port, its run and its folder (`--root`), which it's known by. */
export function deviceCommand({ port, run, home, codex, keep }: { port: number; run: string; home: string; codex: string | undefined; keep: boolean }): string[] {
  return ["scripts/scorecard-sync.ts", "--role", "device", "--listen", String(port), "--run", run, "--root", home, ...(codex ? ["--codex", codex] : []), ...(keep ? ["--keep"] : [])]
}

/**
 * The processes of device `task` still on the remote computer that this may end: the device's own node processes, and
 * nothing else. Each is node.exe (in any case), and its command line ends with the device's own command (`deviceArgs`,
 * as its runner wrote it), which names its run, its port and its folder. Ending them ends its host, which Node put in a
 * job closed when its parent ends, and then its runner goes on to delete itself. Not everything its host
 * started: Node's job lets a child's own children (what a `.cmd` shim runs, codex's commands and MCP servers) start
 * outside it, and a child started detached is in none, so those may outlive it (`lingering`). Its console and runner are
 * left to end once it has. Nothing for a name the scorecard doesn't give.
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
    // This proves only these are gone. Their host ends with their job, a moment later, and what it started may not:
    // the cleanup waits for the runner and then looks for what still names the device's folder (`cleanUpDevice`).
    const alive = targets.filter((target) => after.processes.some((process) => isTarget(process, target)))
    if (alive.length) return { ended: false, why: `${alive.map(named).join(", ")} still running` }
    return { ended: true, what: targets.map(named) }
  } catch (error) {
    return { ended: false, why: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Processes that name folder `mark` (its path, or a remote device's folder by its name, its task's) in their command
 * line or program path, in any case: what its host started that outlived it. Only the folder itself, or a path in it:
 * `mark` followed by anything but more of a name (a letter, a digit, `_` or `-`, after any dots), so a separator, a
 * quote, a space, `&`, `;`, `,`, `>`, `)`, trailing dots, which Windows drops from a name, or nothing. Not the device's
 * runner and log, named `<task>.cmd` and `<task>.log` beside the checkout, which its task's console and the runner's
 * cmd.exe name for as long as it runs, nor a longer name. Its task's name, not its run's, which the run's tunnels and its
 * other device name too. Its limits, none of which a path its host is given takes: Win32_Process doesn't give a process's
 * working folder, so one that only works in the folder, naming it nowhere, isn't seen; nor is one that names it by its
 * 8.3 alias (`MAKOSC~1`), which only the computer it's on could resolve, nor by a spelling a shell would undo, such as a
 * space escaped with `\` in a Mac path. Two spellings it takes for its folder that aren't, which only keep more: a name
 * going on in a letter beyond ASCII (`\w` is ASCII's), and on a Mac, which keeps trailing dots, `<mark>./…`.
 */
export function lingering(processes: RemoteProcess[], mark: string): RemoteProcess[] {
  const named = new RegExp(`${mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\.*[\\w-])`, "i")
  return processes.filter((process) => named.test(process.line) || named.test(process.path))
}

/**
 * The processes that still name `mark` (a folder, a device's task: `lingering`), but those `besides`, once given up to
 * `withinMs` to end, looked for each second; or undefined when they couldn't be listed. A folder goes only when this is
 * empty, whoever removes it: the device itself, the driver's cleanup, or a later run's sweep (whose run is alive while
 * any process names it).
 */
export async function outlasting({ list, mark, besides = [], sleep, now, withinMs = 10_000 }: {
  list: () => Promise<RemoteProcesses>; mark: string; besides?: number[]
  sleep: (ms: number) => Promise<void>; now: () => number; withinMs?: number
}): Promise<RemoteProcess[] | undefined> {
  // Never a look after `withinMs`: a caller with a deadline of its own counts on that.
  for (const deadline = now() + withinMs; ; await sleep(Math.max(0, Math.min(1_000, deadline - now())))) {
    const listed = await list().catch(() => undefined)
    if (!listed?.known) return undefined
    const still = lingering(listed.processes, mark).filter((process) => !besides.includes(process.pid))
    if (!still.length || now() >= deadline) return still
  }
}

/** This computer's processes: through `LIST_PROCESSES` on Windows, `ps` elsewhere (with no start time or program path). */
export async function listProcessesHere(withinMs = 60_000): Promise<RemoteProcesses> {
  const what = "listing this computer's processes"
  if (process.platform === "win32") {
    const [program = "powershell", ...args] = REMOTE_BOOT
    return ProcessesSchema.parse(JSON.parse(await boundedCommand(program, args, { what, input: remoteInput(LIST_PROCESSES, {}), withinMs })))
  }
  const text = await boundedCommand("ps", ["-axww", "-o", "pid=,args="], { what, input: "", withinMs })
  const processes = text.split("\n").flatMap((row) => {
    const [, pid, line = ""] = /^\s*(\d+)\s+(.*)$/.exec(row) ?? []
    return pid ? [{ pid: Number(pid), name: line.split(" ")[0]?.split("/").at(-1) ?? "", created: 0, line, path: "" }] : []
  })
  return { known: true, processes }
}

/** A folder a device removes, and what names it in a process's command line or program path (`lingering`). */
export type OwnFolder = { path: string; mark: string }

/** The last part of a path, by either separator. */
const lastPart = (path: string) => path.split(/[\\/]/).at(-1) ?? ""

/**
 * Whether `path` is a run's folder on the remote computer: named exactly as run `run`'s device task is
 * (`MakoScorecard-<run>-owner|watcher`), which is all a device or a cleanup there ever removes.
 */
export const isRunFolder = (path: string, run: string) => TASK.exec(lastPart(path))?.[1]?.toLowerCase() === run.toLowerCase()

/**
 * Makes a device's own folder: for a remote device (`run` given), exactly the one its driver named for it (named as its
 * run's, or refused), marked as its run's and whether it's kept (`FOLDER_MARK`), so a later run's sweep can tell it;
 * here, a new one inside the folder asked for (`root`), or inside `temp`.
 */
export function makeDeviceRoot({ root, run, kept, temp }: { root: string | undefined; run: string | undefined; kept: boolean; temp: string }): string {
  if (root && run) {
    if (!isRunFolder(root, run)) throw new Error(`a remote device's folder is named as its run's device task (MakoScorecard-${run}-owner or -watcher), not ${root}`)
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, FOLDER_MARK), folderMark({ run, kept }))
    return root
  }
  if (root) return (mkdirSync(root, { recursive: true }), mkdtempSync(join(root, "run-")))
  return mkdtempSync(join(temp, "mako-scorecard-"))
}

/** The folders a device removes, and why any of its own it won't. */
export type DeviceFolders = { folders: OwnFolder[]; refused: string[] }

/**
 * The folders a device removes once it has stopped: its own (`root`) and, off Windows, its host's runtime folder. A
 * remote device's own is the one its driver named for it, which it removes only if it's named as its run's, and looks
 * for by that name, not its path, which Windows may spell another way (`C:\Users\RUNNER~1` for the same folder). What
 * it won't remove is said.
 */
export function deviceFolders({ root, hostFolder, remote, run }: { root: string; hostFolder: string | undefined; remote: boolean; run: string | undefined }): DeviceFolders {
  const host = hostFolder ? [{ path: hostFolder, mark: hostFolder }] : []
  if (!remote) return { folders: [{ path: root, mark: root }, ...host], refused: [] }
  if (!run || !isRunFolder(root, run)) return { folders: host, refused: [`its folder ${root} stays: it isn't named as run ${run ?? "(none)"}'s`] }
  return { folders: [{ path: root, mark: lastPart(root) }, ...host], refused: [] }
}

/**
 * Removes each of `folders` once nothing but `besides` names it (`outlasting`), every look started by 1 s before
 * `deadline` and bounded by it, and says why each that stays does: something still names it, what's there couldn't be
 * listed, or no time was left to look. Its removal itself has no bound: its caller leaves room for it. It returns those
 * it removed.
 */
export async function removeUnnamed<F extends OwnFolder>({ folders, list, besides = [], remove, stays, sleep, now, deadline }: {
  folders: F[]; list: (withinMs: number) => Promise<RemoteProcesses>; besides?: number[]
  remove: (path: string) => void; stays: (what: string) => void
  sleep: (ms: number) => Promise<void>; now: () => number; deadline: number
}): Promise<F[]> {
  const removed: F[] = []
  for (const folder of folders) {
    const { path, mark } = folder
    const left = deadline - now()
    if (left < 1_000) {
      stays(`its folder ${path} stays: no time was left to look for what still names it`)
      continue
    }
    const still = await outlasting({ list: () => list(Math.max(1_000, deadline - now())), mark, besides, sleep, now, withinMs: Math.min(10_000, left - 1_000) })
    if (!still) stays(`its folder ${path} stays: what its host started couldn't be listed`)
    else if (still.length) stays(`its folder ${path} stays: ${still.map((each) => `${each.name} ${each.pid}`).join(", ")} outlived its host and still name it`)
    else
      try {
        remove(path)
        removed.push(folder)
      } catch (error) {
        stays(`its folder ${path} stays: ${error instanceof Error ? error.message : String(error)}`)
      }
  }
  return removed
}

/** What a remote device's cleanup works through: the remote computer, the device's own stop, and time. */
export type DeviceCleanup = {
  task: string; runner: string; log: string; home: string; keep: boolean; deviceArgs: string[]
  /** Stops the device through its own stop, when it was made: it answers once its host has stopped. */
  stop: (() => Promise<void>) | undefined
  /** Done once the device has had its time to end and before anything is ended or removed (its log copied), told whether it ended. */
  afterStop: (ended: boolean) => Promise<void>
  has: (path: string) => Promise<boolean>
  list: () => Promise<RemoteProcesses>
  end: (targets: { pid: number; created: number }[]) => Promise<void>
  remove: (what: Sweep) => Promise<string[]>
  /** What stays, or had to be ended, said as it's found. */
  leftBehind: (what: string) => void
  sleep: (ms: number) => Promise<void>
  now: () => number
}

/**
 * A remote device's cleanup: stopped through its own stop, and its runner, which deletes itself once the device has
 * ended, given 30 s to go. A device whose runner is still there is ended by its own processes (`endDevice`) and its runner
 * given 30 s more: unless both are certain, nothing of it is removed, since it may still be writing there (none of its
 * processes recognised, with its runner still there, is no proof it ended). Then its task, runner and log go, and its
 * folder by the one rule every removal of it keeps (`outlasting`): only once nothing names it, given 10 s while its
 * host's job closes. Anything still there is named and never ended (it may be anyone's). A device that ended through its
 * own stop removed its folder itself by that rule, or kept it and said why; one ended here or killed outright couldn't,
 * and its runner never removes it (`runnerScript`).
 */
export async function cleanUpDevice(device: DeviceCleanup): Promise<void> {
  const { task, runner, log, home, keep, deviceArgs, stop, afterStop, has, list, end, remove, leftBehind, sleep, now } = device
  const runnerGone = async () => {
    for (const deadline = now() + 30_000; ; await sleep(2_000)) {
      if (!(await has(runner).catch(() => true))) return true
      if (now() >= deadline) return false
    }
  }
  if (stop) await stop()
  const ended = await runnerGone()
  if (!ended) leftBehind(`${task}'s device was still running; ending its processes`)
  await afterStop(ended)
  if (!ended) {
    const ending = await endDevice({ list, end, task, deviceArgs })
    if (!ending.ended) return leftBehind(`${task}'s device may still be running (${ending.why}), so its task, runner, log and folder stay`)
    if (!(await runnerGone())) {
      const how = ending.what.length ? `${ending.what.join(", ")} ended, but its runner is still there` : "none of its processes was recognised, and its runner is still there"
      return leftBehind(`${task}'s device may still be running (${how}), so its task, runner, log and folder stay`)
    }
  }
  // Only a folder named as its task is, which the driver gives it, is ever removed.
  const named = lastPart(home).toLowerCase() === task.toLowerCase()
  const still = named ? await outlasting({ list, mark: task, sleep, now }) : undefined
  if (!named) leftBehind(`${home} isn't named as ${task}'s folder, so it stays`)
  else if (!still) leftBehind(`what ${task}'s device started couldn't be listed, so its folder ${home} stays`)
  else if (still.length) leftBehind(`${still.map((process) => `${process.name} ${process.pid}`).join(", ")} outlived ${task}'s device and still name its folder, so ${home} stays; never ended here`)
  const left = await remove({ tasks: [task], paths: [runner, log, ...(keep || !still || still.length ? [] : [home])] })
  for (const what of left) leftBehind(`${what} stays on the remote computer`)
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

/**
 * Arguments as a device's runner writes them for cmd.exe: one holding anything but letters, digits and `_.:\/-` in
 * quotes, which cmd would otherwise read (`&`, `(`, `@`, a space). cmd hands that text to the tsx CLI's node as it is
 * (`%*`), so the outer node.exe's command line always ends with it. The node tsx starts is quoted by Node, which quotes
 * an argument only when it holds a space, a tab or a quote: an argument with `~` (an 8.3 temp folder such as
 * `C:\Users\RUNNER~1`), a letter outside ASCII, `(`, `&` or `@` but no space is quoted here and bare there, so that inner
 * node's line doesn't end with this. Ending the outer one is enough: the inner one, in its job, ends with it.
 */
export const commandLine = (args: string[]) => args.map((text) => (/^[\w.:\\/-]+$/.test(text) ? text : `"${text}"`)).join(" ")

/**
 * The runner of a device's task: `call`, so it goes on once the device ends however it ended. It removes the device's
 * log if its driver had gone, and then deletes itself, which is what says its device has ended. It never removes the
 * device's folder, which goes only once nothing names it (`outlasting`): the device removes it, or the driver's cleanup,
 * or a later run's sweep, by the mark in it (`FOLDER_MARK`). (The task can't delete itself: it runs without the right to.) Paths are
 * quoted, and `%` doubled, which a batch file would read as a variable. It's UTF-8, which `chcp` has cmd.exe read the
 * rest of it in, so a path outside the console's code page holds.
 */
export function runnerScript({ dir, args, log }: { dir: string; args: string[]; log: string }): string {
  const quoted = (text: string) => `"${text}"`
  const batch = (line: string) => line.replaceAll("%", "%%")
  return [
    "@echo off",
    "chcp 65001 >nul",
    batch(`cd /d ${quoted(dir)} && call node_modules\\.bin\\tsx.cmd ${commandLine(args)} > ${quoted(log)} 2>&1`),
    batch(`if errorlevel ${DRIVER_GONE} if not errorlevel ${DRIVER_GONE + 1} del ${quoted(log)}`),
    `(goto) 2>nul & del "%~f0"`,
    "",
  ].join("\r\n")
}

/** A task that has never run: one being set up. */
const NEVER_RAN = 267011
/** The names the scorecard gives a device's task, runner and log: its run, and the device's role. */
const NAME = /^(MakoScorecard-([0-9a-f]{8})-(?:owner|watcher))\.(cmd|log)$/
const TASK = /^MakoScorecard-([0-9a-f]{8})-(?:owner|watcher)$/i
/** A runner's folder, which it removes once its device has ended: the run's own, named after its task. */
/** The folder an older runner removed, and named in doing so. */
const HOME = /^rmdir \/s \/q "?([^"\r\n]+?)"?(?: 2>nul)?\s*$/m

/** Whether `text` is the runner the scorecard writes for run `run`: its device command, for that run. */
function runnerOf(text: string, run: string): boolean {
  return text.includes("call node_modules\\.bin\\tsx.cmd") && text.includes("scripts/scorecard-sync.ts --role device") && text.includes(`--run ${run}`)
}

/**
 * What a scorecard run that ended without its cleanup left, and only what it provably made: a task in the root task
 * folder named as the scorecard names one, whose action is a headless console running the runner of that very name in
 * the folder runners go to; a runner of that name holding that run's device command; a log of that name the device
 * wrote; and a run's folder, only where one goes (`homes`: the temp folder, or the `--remote-root` asked for), named
 * after its task, holding its device's mark for that run, not kept (or one an older runner named, removing it). Nothing of a run one of whose processes is still there, nor of a task running or
 * not yet run, and nothing at all when the processes couldn't be listed.
 */
export function sweep(runs: RemoteRuns, { homes = [runs.temp] }: { homes?: string[] } = {}): Sweep {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const at = (name: string) => `${runs.folder}\\${name}`
  const live = (run: string) => runs.live.some((each) => same(each, run))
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
  // A run's folder, whatever else of it is gone: named as its task is, exactly where a run's folder goes, and holding
  // the mark its device left, for that run and not kept. Never a link, and never while its run is alive (which it is
  // while anything names its folder).
  for (const home of runs.homes) {
    const task = home.path.split("\\").at(-1) ?? ""
    // Named in any case, as Windows names are.
    const run = TASK.exec(task)?.[1]?.toLowerCase()
    const mark = readFolderMark(home.mark)
    if (!run || home.link || mark?.run !== run || mark.kept || live(run) || !homes.some((root) => same(home.path, `${root}\\${task}`))) continue
    if (!found.paths.some((path) => same(path, home.path))) found.paths.push(home.path)
  }
  return found
}
