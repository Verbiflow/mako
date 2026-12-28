import type { BigIntStats } from "node:fs"
import { diskFiles } from "./physical-files.js"
import { hostCommand } from "./host-command.js"
import { resolve, toNamespacedPath } from "node:path"
import { getSystemErrorName } from "node:util"
import { renameExclusiveMac } from "@mako/lazy/clone-file"
import { onLinux, onMac, onWindows } from "./platform.js"
import { windowsHelper, windowsHelperLines } from "./windows-helper.js"
import { windowsPowerShell } from "./system-tools.js"

// AT_FDCWD and RENAME_NOREPLACE. Never fall back to mv, which can check then replace.
const linux = `import ctypes, os, sys
move = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
if move is None:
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

// Choose once before dispatch. A missing reply can mean the move succeeded.
async function windowsMove(from: string, to: string): Promise<string | undefined> {
  if (windowsHelper()) return (await windowsHelperLines(["publish", from, to]))?.[0]
  const { stdout } = await hostCommand(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", windows], {
    windowsHide: true,
    env: { ...process.env, MAKO_MOVE_FROM: from, MAKO_MOVE_TO: to },
  })
  return stdout.trim()
}

/** Move one staged entry on the same volume. Missing helpers or filesystem support leave it unpublished. */
export async function renameExclusive(from: string, to: string): Promise<void> {
  if (onMac()) return renameExclusiveMac(from, to)
  let code = "ENOTSUP"
  if (onLinux()) {
    const { stdout } = await hostCommand("/usr/bin/python3", ["-IS", "-c", linux, resolve(from), resolve(to)])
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
  from: string, to: string, original: BigIntStats, move = renameExclusive,
): Promise<boolean> {
  const file = original.isFile()
  try {
    if (file) await diskFiles.link(from, to)
    else await move(from, to)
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
