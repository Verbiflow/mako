import { win32 } from "node:path"
import { hostCommand } from "./host-command.js"
import { windowsPowerShell } from "./system-tools.js"
import { windowsHelper, windowsHelperLines } from "./windows-helper.js"
import { windowsProcessRows } from "./windows-machine.js"

/** A process Windows runs, and when it started (0 where Windows doesn't say). */
interface WindowsProcess {
  pid: number
  startedMs: number
}

/**
 * The processes running as any of `names` (`codex.exe`), matched whole and without case as Windows matches them: from
 * the host's own reader, or without one by a CIM query of `Win32_Process`, which costs a PowerShell. Throws when the
 * answer isn't whole, so no caller reads part of it as all of it.
 */
export async function windowsProcessesNamed(names: readonly string[], signal: AbortSignal): Promise<WindowsProcess[]> {
  if (!names.length) return []
  if (names.some((name) => !/^[\w.-]+$/.test(name))) throw new Error("A process name the query can't hold")
  const rows = await windowsProcessRows()
  signal.throwIfAborted()
  if (rows) {
    const wanted = new Set(names.map((name) => name.toLowerCase()))
    return rows.flatMap(({ pid, startedMs, executable }) => wanted.has(win32.basename(executable).toLowerCase()) ? [{ pid, startedMs }] : [])
  }
  const filter = names.map((name) => `Name='${name}'`).join(" OR ")
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `Get-CimInstance Win32_Process -Filter "${filter}" -Property ProcessId,CreationDate | ForEach-Object {`,
    "  $started = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }",
    "  '{0}|{1}' -f $_.ProcessId, $started",
    "}",
  ].join("\n")
  const { stdout, stderr } = await hostCommand(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", script],
    { maxBuffer: 1024 * 1024, signal, windowsHide: true })
  if (stderr.trim() || signal.aborted) throw new Error("The Windows process list is incomplete")
  return stdout.split(/\r?\n/).flatMap((line) => {
    const match = /^(\d+)\|(\d+)$/.exec(line.trim())
    return match ? [{ pid: Number(match[1]), startedMs: Number(match[2]) }] : []
  })
}

type FileHolders = { kind: "known"; pids: number[] } | { kind: "unknown"; reason: "unsupported" | "failed" }

/**
 * Which processes have the file at `path` open: Windows' answer to `lsof <path>`, from the Restart Manager through
 * `mako-windows holders`. Unknown where the helper is missing (an install from before it could say) or its answer
 * wasn't whole.
 */
export async function windowsFileHolders(path: string, signal: AbortSignal): Promise<FileHolders> {
  if (!windowsHelper()) return { kind: "unknown", reason: "unsupported" }
  return parseFileHolders(await windowsHelperLines(["holders", path], undefined, signal))
}

/** `mako-windows holders` output: a `holder <pid>` line each, then `done`; anything else is no answer. */
export function parseFileHolders(lines: readonly string[] | undefined): FileHolders {
  if (lines?.at(-1) !== "done") return { kind: "unknown", reason: "failed" }
  const pids: number[] = []
  for (const line of lines.slice(0, -1)) {
    const match = /^holder (\d+)$/.exec(line)
    if (!match) return { kind: "unknown", reason: "failed" }
    pids.push(Number(match[1]))
  }
  return { kind: "known", pids }
}
