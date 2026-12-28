import type { BigIntStats } from "node:fs"
import { diskFiles } from "./physical-files.js"
import { hostCommand } from "./host-command.js"
import { basename, dirname, resolve, toNamespacedPath } from "node:path"
import { getSystemErrorName } from "node:util"
import { renameExclusiveMac } from "@mako/lazy/clone-file"
import { onLinux, onMac, onWindows } from "./platform.js"
import { windowsHelper } from "./windows-helper.js"
import { windowsPowerShell } from "./system-tools.js"

// AT_FDCWD and RENAME_NOREPLACE. Never fall back to mv, which can check then replace.
const linux = `import ctypes, os, sys
move = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
def identity(path):
    entry = os.lstat(path)
    return entry.st_dev, entry.st_ino
if identity(".") + identity(sys.argv[1]) != tuple(map(int, sys.argv[3:])):
    print(5)
elif move is None:
    print("ENOTSUP")
else:
    result = move(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 1)
    print(ctypes.get_errno() if result else 0)`

// Neither MOVEFILE_REPLACE_EXISTING nor MOVEFILE_COPY_ALLOWED. Keep path data out of the command.
const windows = `$ErrorActionPreference = 'Stop'
Add-Type -Name Native -Namespace Carry -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
private static extern bool MoveFileExW(string source, string destination, uint flags);
public static int Publish(string source, string destination) {
  return MoveFileExW(source, destination, 0) ? 0 : System.Runtime.InteropServices.Marshal.GetLastWin32Error();
}
'@
[Carry.Native]::Publish($env:MAKO_MOVE_FROM, $env:MAKO_MOVE_TO)`

// Only the old helper's explicit usage refusal proves it never attempted a move.
async function windowsMove(from: string, to: string): Promise<string> {
  const helper = windowsHelper()
  if (helper) {
    try {
      return (await hostCommand(helper, ["publish", from, to], { windowsHide: true })).stdout.trim()
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === 2 && "stderr" in error &&
        typeof error.stderr === "string" && error.stderr.startsWith("usage: mako-windows sid | machine | holders "))) throw error
    }
  }
  const { stdout } = await hostCommand(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", windows], {
    windowsHide: true,
    env: { ...process.env, MAKO_MOVE_FROM: from, MAKO_MOVE_TO: to },
  })
  return stdout.trim()
}

/** Move one staged entry on the same volume. Missing helpers or filesystem support leave it unpublished. */
export async function renameExclusive(from: string, to: string, source?: BigIntStats, checkedParent?: BigIntStats): Promise<void> {
  // The child's working directory pins the parent while the helper starts. Verify it before using a relative target.
  const cwd = dirname(resolve(to))
  const parent = checkedParent ?? await diskFiles.stat(cwd, { bigint: true })
  const expected = source ?? await diskFiles.lstat(from, { bigint: true })
  if (onMac()) return renameExclusiveMac(from, to, { parent, source: expected })
  let code = "ENOTSUP"
  if (onLinux()) {
    const { stdout } = await hostCommand("/usr/bin/python3", ["-IS", "-c", linux, resolve(from), basename(to), String(parent.dev), String(parent.ino), String(expected.dev), String(expected.ino)], { cwd })
    const result = stdout.trim()
    if (result === "0") return
    if (result !== "ENOTSUP") code = /^\d+$/.test(result) ? getSystemErrorName(-Number(result)) : "EIO"
  } else if (onWindows()) {
    const result = await windowsMove(toNamespacedPath(resolve(from)), toNamespacedPath(resolve(to)))
    if (result === "0") return
    switch (result) {
      case "80":
      case "183": code = "EEXIST"; break
      case "17": code = "EXDEV"; break
      case "5": code = "EACCES"; break
      case "32": code = "EBUSY"; break
      default: code = "EIO"
    }
  }
  throw Object.assign(new Error(`Cannot publish ${to} (${code}).`), { code })
}

/** After an interrupted move, only the original entry at its new name proves success. Never retry. */
export async function publishStaged(
  from: string, to: string, original: BigIntStats, move = renameExclusive, parent?: BigIntStats,
): Promise<boolean> {
  const file = original.isFile()
  try {
    if (file) await diskFiles.link(from, to)
    else await move(from, to, original, parent)
    return true
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false
    const destination = await diskFiles.lstat(to, { bigint: true }).catch(() => undefined)
    if (destination && sameEntry(original, destination)) {
      if (file) return true
      const gone = await diskFiles.lstat(from).then(() => false, (cause: NodeJS.ErrnoException) => cause.code === "ENOENT")
      if (gone) return true
    }
    throw error
  }
}

export function sameEntry(original: BigIntStats, current: BigIntStats): boolean {
  return original.ino !== 0n && original.dev === current.dev && original.ino === current.ino && original.birthtimeNs === current.birthtimeNs
}
