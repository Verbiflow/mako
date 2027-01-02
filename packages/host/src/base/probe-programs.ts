import { basename, win32 } from "node:path"
import { windowsPowerShell } from "./system-tools.js"

/**
 * The commands the host's probe child runs for it (`HostProbes`), so a spawn never holds the host's loop: those that
 * only read the machine. The host routes by this list (`hostProbe`) and the child refuses anything off it
 * (`watcher-child-main.ts`), so both read the one list here, which imports nothing heavy for the child to load.
 */

/** Programs that only read the machine. */
const PROBES = new Set(["ps", "pgrep", "lsof", "sysctl", "footprint", "vm_stat", "pmset", "notifyutil"])

/**
 * The JavaScript for Automation program `physicalFootprints` runs with `osascript -l JavaScript -e`, its pids after it:
 * `proc_pid_rusage(pid, RUSAGE_INFO_V4)` for each, the record printed as `<pid> <base64>`. A pid it can't read (gone,
 * or another user's) prints nothing.
 */
export const FOOTPRINT_SCRIPT = [
  "function run(argv) {",
  'ObjC.import("Foundation")',
  'ObjC.bindFunction("proc_pid_rusage", ["int", ["int", "int", "void *"]])',
  'ObjC.bindFunction("malloc", ["void *", ["int"]])',
  "const buffer = $.malloc(512)",
  "const lines = []",
  "for (const pid of argv) {",
  "if ($.proc_pid_rusage(Number(pid), 4, buffer) !== 0) continue",
  'lines.push(pid + " " + $.NSData.dataWithBytesLength(buffer, 296).base64EncodedStringWithOptions(0).js)',
  "}",
  'return lines.join("\\n")',
  "}",
].join("\n")

/**
 * Programs that can write, of which one reading command is a probe: `docker context inspect`, which the app sampler
 * asks each time its answer is a minute old, and whose spawn from the host's own process once stalled its loop 140 ms;
 * `osascript` running `FOOTPRINT_SCRIPT`, asked each time the Fins at work are measured.
 */
const READING_COMMANDS: readonly (readonly [string, readonly string[]])[] = [
  ["docker", ["context", "inspect"]],
  ["osascript", ["-l", "JavaScript", "-e", FOOTPRINT_SCRIPT]],
]

/** Whether `file args` is a probe, itself or lowered with `nice -n <n>` (`belowAgents`). */
export function isProbe(file: string, args: readonly string[]): boolean {
  if (basename(file) === "nice" && args[0] === "-n" && args[2] !== undefined) return isProbe(args[2], args.slice(3))
  return PROBES.has(basename(file)) || READING_COMMANDS.some(([program, reads]) => program === basename(file) && reads.every((word, at) => args[at] === word))
}

/**
 * Windows' table, which has no `ps`: one CIM query of `Win32_Process` through Windows PowerShell, a line a process as
 * `pid|parent|working set KB|started ms|command line`. Windows has no process groups, so each process is its own
 * (`pgid` is its pid) and a run's members are its leader and its descendants by parent; a parent that ended stays its
 * children's parent there, so none is lost to a reparenting.
 */
const WINDOWS_TABLE_SCRIPT = [
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,CreationDate,CommandLine,Name | ForEach-Object {",
  "  if ($_.CreationDate) {",
  "    $line = if ($_.CommandLine) { $_.CommandLine } else { $_.Name }",
  "    [Console]::Out.WriteLine(('{0}|{1}|{2}|{3}|{4}' -f $_.ProcessId, $_.ParentProcessId, [int64]($_.WorkingSetSize / 1024), ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), ($line -replace '[\\r\\n]', ' ')))",
  "  }",
  "}",
].join("\n")

const WINDOWS_LISTENERS = "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [Console]::Out.WriteLine(('{0}|{1}' -f $_.LocalPort, $_.OwningProcess)) }"

export function windowsTableArgs(table: "processes" | "listeners"): string[] {
  return ["-NoProfile", "-NonInteractive", "-Command", table === "processes" ? WINDOWS_TABLE_SCRIPT : WINDOWS_LISTENERS]
}

/** No extra arguments, alternate executable, or script supplied by the caller. */
export function isWindowsTableProbe(file: string, args: readonly string[]): boolean {
  if (!win32.isAbsolute(file) || file !== windowsPowerShell()) return false
  return [windowsTableArgs("processes"), windowsTableArgs("listeners")].some((expected) =>
    expected.length === args.length && expected.every((word, index) => word === args[index]))
}
