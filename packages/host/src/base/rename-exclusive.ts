import { randomUUID } from "node:crypto"
import { existsSync, realpathSync, type BigIntStats } from "node:fs"
import { diskFiles } from "./physical-files.js"
import { hostCommand } from "./host-command.js"
import { basename, dirname, join, resolve, toNamespacedPath } from "node:path"
import { fileURLToPath } from "node:url"
import { getSystemErrorName } from "node:util"
import { applyMacEntry } from "@mako/lazy/clone-file"
import { onLinux, onMac, onWindows } from "./platform.js"
import { windowsHelper } from "./windows-helper.js"
import { endChildInput, writeChildInput } from "@mako/sessions/child-input"

// AT_FDCWD and RENAME_NOREPLACE. Never fall back to mv, which can check then replace.
type Operation = "publish" | "capture" | "remove"
const linux = `import ctypes, os, sys, stat
move = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
def identity(path):
    entry = os.lstat(path)
    return entry.st_dev, entry.st_ino
parent = os.stat(".")
source = os.lstat(sys.argv[1])
if sys.argv[7] != "publish" and (parent.st_uid != os.geteuid() or stat.S_IMODE(parent.st_mode) != 0o700):
    print(13)
elif identity(".") + identity(sys.argv[1]) != tuple(map(int, sys.argv[3:7])):
    print(5)
elif sys.argv[7] != "publish" and stat.S_ISREG(source.st_mode) and (source.st_size, source.st_mtime_ns) != tuple(map(int, sys.argv[8:])):
    print(5)
elif not sys.argv[2]:
    os.unlink(sys.argv[1])
    print(0)
elif move is None:
    print("ENOTSUP")
else:
    result = move(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 1)
    print(ctypes.get_errno() if result else 0)`

// The bundle preserves this module's URL. Never resolve an executable from the caller's cwd or PATH.
export function macPublicationHelper(here = fileURLToPath(import.meta.url)): string | undefined {
  const shipped = "/Contents/Resources/app.asar/node_modules/@mako/host/dist/base"
  const base = dirname(here)
  if (base.endsWith(shipped)) return join(base.slice(0, -shipped.length), "Contents/MacOS/mako-publish")
  // Development bundles name the workspace link. A standalone npm installation has no checkout helper.
  const local = base.endsWith("/node_modules/@mako/host/dist/base") && existsSync(base) ? realpathSync(base) : base
  if (/\/packages\/host\/(src|dist)\/base$/.test(local)) return resolve(local, "../../../../build/mako-publish")
  return undefined
}

async function publishMac(from: string, to: string, source: BigIntStats, parent: BigIntStats): Promise<void> {
  const helper = macPublicationHelper()
  // Older apps and unbuilt checkouts use the original exclusive move. Once launched, never try another path.
  if (!helper || !existsSync(helper)) return applyMacEntry(from, to, { operation: "publish", source, parent })
  const { stdout } = await hostCommand(helper, [
    "publish-v1", resolve(from), basename(to), String(parent.dev), String(parent.ino), String(source.dev), String(source.ino),
  ], { cwd: dirname(resolve(to)) })
  if (stdout === "0\n") return
  const code = /^[1-9]\d{0,2}\n$/.test(stdout) ? getSystemErrorName(-Number(stdout)) : "EIO"
  throw Object.assign(new Error(`Cannot publish ${to} (${code}).`), { code })
}

// An older helper must never receive permission to move. A single ready byte
// keeps capability negotiation and execution in the same process.
async function windowsEntry(operation: Operation, from: string, to: string, source: BigIntStats, parent: BigIntStats): Promise<string> {
  const helper = windowsHelper()
  if (!helper) return "50"
  const command = hostCommand(helper, [
    operation === "publish" ? "publish-at" : operation === "capture" ? "claim-at" : "remove-at", toNamespacedPath(resolve(from)), toNamespacedPath(dirname(resolve(to))), basename(to),
    String(source.dev), String(source.ino), String(parent.dev), String(parent.ino),
    ...operation === "publish" ? [] : [String(source.size), String(source.mtimeNs)],
  ], { windowsHide: true })
  return windowsPublicationResult(command)
}

export async function windowsPublicationResult(command: ReturnType<typeof hostCommand>): Promise<string> {
  let approval: Promise<boolean> | undefined
  command.child.stdout?.once("data", (chunk: string) => {
    if (chunk !== "!") return endChildInput(command.child)
    approval = writeChildInput(command.child, "!\n").then(() => true, () => false).finally(() => endChildInput(command.child))
  })
  const { stdout } = await command
  if (!await approval) return ""
  return /^!(\d+)\r?\n$/.exec(stdout)?.[1] ?? ""
}

/** Move one staged entry on the same volume. Missing helpers or filesystem support leave it unpublished. */
export async function renameExclusive(from: string, to: string, source?: BigIntStats, checkedParent?: BigIntStats): Promise<void> {
  // The child's working directory pins the parent while the helper starts. Verify it before using a relative target.
  const cwd = dirname(resolve(to))
  const parent = checkedParent ?? await diskFiles.stat(cwd, { bigint: true })
  const expected = source ?? await diskFiles.lstat(from, { bigint: true })
  return applyEntry("publish", from, to, expected, parent)
}

/** Creation and final removal of private link claims, bound to the original directory identity. */
export const claimFiles = {
  async create(root: string) {
    const prefix = join(root, ".carry-claim-")
    if (!onWindows()) {
      const folder = await diskFiles.mkdtemp(prefix)
      return { folder, directory: await diskFiles.lstat(folder, { bigint: true }) }
    }
    const helper = windowsHelper()
    if (!helper) throw new Error("A private carry claim needs the Windows helper.")
    const folder = prefix + randomUUID()
    const { stdout } = await hostCommand(helper, ["create-claim", toNamespacedPath(resolve(folder))], { windowsHide: true })
    const directory = await diskFiles.lstat(folder, { bigint: true })
    if (!directory.isDirectory() || directory.isSymbolicLink() || stdout.trim() !== `${directory.dev}:${directory.ino}`)
      throw new Error("The private carry claim directory changed during creation.")
    return { folder, directory }
  },
  capture(from: string, to: string, source: BigIntStats, parent: BigIntStats) {
    return applyEntry("capture", from, to, source, parent)
  },
  unlink(path: string, source: BigIntStats, parent: BigIntStats) {
    return applyEntry("remove", path, path, source, parent)
  },
}

async function applyEntry(operation: Operation, from: string, to: string, expected: BigIntStats, parent: BigIntStats): Promise<void> {
  const remove = operation === "remove"
  if (onMac() && operation === "publish") return publishMac(from, to, expected, parent)
  if (onMac()) return applyMacEntry(from, to, { parent, source: expected, operation })
  let code = "ENOTSUP"
  if (onLinux()) {
    const { stdout } = await hostCommand("/usr/bin/python3", ["-IS", "-c", linux, remove ? basename(from) : resolve(from), remove ? "" : basename(to), String(parent.dev), String(parent.ino), String(expected.dev), String(expected.ino), operation, String(expected.size), String(expected.mtimeNs)], { cwd: dirname(resolve(to)) })
    const result = stdout.trim()
    if (result === "0") return
    if (result !== "ENOTSUP") code = /^\d+$/.test(result) ? getSystemErrorName(-Number(result)) : "EIO"
  } else if (onWindows()) {
    const result = await windowsEntry(operation, from, to, expected, parent)
    if (result === "0") return
    switch (result) {
      case "50": code = "ENOTSUP"; break
      case "80":
      case "183": code = "EEXIST"; break
      case "17": code = "EXDEV"; break
      case "5": code = "EACCES"; break
      case "32": code = "EBUSY"; break
      default: code = "EIO"
    }
  }
  throw Object.assign(new Error(`Cannot ${remove ? "remove" : "publish"} ${to} (${code}).`), { code })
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
