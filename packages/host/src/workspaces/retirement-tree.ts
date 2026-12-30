import { createHash } from "node:crypto"
import type { FileHandle } from "node:fs/promises"
import { constants, type BigIntStats } from "node:fs"
import { join } from "node:path"
import { diskFiles } from "../base/physical-files.js"

interface Entry {
  stamp: string
  digest?: string
  children?: Map<string, Entry>
}

function changed(): Error {
  return new Error("Files changed during retirement or need recovery. Check the saved files before continuing.")
}

export function recoveryFolder(name: string): boolean {
  return name.includes(".mako-removing-") || name.startsWith(".retired-packages-") || /^\.(mako|scratch|data|app-data)-retiring-/.test(name)
}

// Moving the root changes its ctime. Descendants keep theirs, including a file overwritten in place
// with the same size and mtime. Read links as leaves and refuse mounts and special files.
function stamp(info: BigIntStats, root: boolean): string {
  if (!info.isDirectory() && !info.isFile() && !info.isSymbolicLink()) throw changed()
  return [info.dev, info.ino, info.birthtimeNs, info.mode, info.size, info.mtimeNs, root ? "" : info.ctimeNs, info.nlink].join(":")
}

// Stop even a very wide directory before it can fill the walk worker's heap.
async function namesIn(folder: string, limit: number): Promise<string[]> {
  const names: string[] = []
  for await (const entry of await diskFiles.opendir(folder)) {
    if (names.length >= limit) throw changed()
    names.push(entry.name)
  }
  return names
}

interface ScratchCheck {
  review: boolean
  bytes: bigint
  linked: boolean
}

export async function retirementTree(path: string, scratch?: ScratchCheck): Promise<Entry> {
  // One shared stamp for every name of a linked file. Only the owning scratch root
  // can account for all its names, including names in different subdirectories.
  const links = new Map<bigint, { entry: Entry; missing: bigint }>()
  const root = await diskFiles.lstat(path, { bigint: true })
  if (!root.isDirectory() && !root.isFile()) throw changed()
  // Maintenance shares a 64 MiB worker with other walks. Reserve each name
  // when listed so nested directories cannot each spend the same allowance.
  let remaining = (scratch?.review ? 32_768 : 500_000) - 1
  async function read(folder: string, info: BigIntStats): Promise<Entry> {
    if (info.dev !== root.dev) throw changed()
    if (scratch && info.isFile() && (scratch.review || info.nlink > 1n)) {
      scratch.bytes += info.size
      if (scratch.bytes > 4n * 1024n ** 3n) throw changed()
    }
    const entry: Entry = { stamp: stamp(info, folder === path) }
    if (info.isDirectory()) {
      entry.children = new Map()
      const names = await namesIn(folder, remaining)
      remaining -= names.length
      if (scratch) names.sort()
      for (const name of names) {
        if (scratch && name === ".keep") throw changed()
        if (name.includes("\uFFFD") || recoveryFolder(name)) throw changed()
        const child = join(folder, name)
        entry.children.set(name, await read(child, await diskFiles.lstat(child, { bigint: true })))
      }
    } else if (scratch && info.nlink !== 1n) {
      if (!info.isFile() || info.nlink < 2n || info.ino === 0n || info.birthtimeNs <= 0n || !constants.O_NOFOLLOW) throw changed()
      scratch.linked = true
      const group = links.get(info.ino)
      if (group) {
        if (group.entry.stamp !== entry.stamp || --group.missing < 0n) throw changed()
        return group.entry
      }
      links.set(info.ino, { entry, missing: info.nlink - 1n })
    }
    return entry
  }
  const tree = await read(path, root)
  for (const group of links.values()) if (group.missing !== 0n) throw changed()
  return tree
}

// Read only a verified regular file, never an archive as a folder or a replacement link.
// Stop at the inspected length even if a writer keeps appending.
async function digest(file: FileHandle, info: BigIntStats, buffer: Buffer): Promise<string> {
  const hash = createHash("sha256")
  for (let offset = 0; offset < Number(info.size);) {
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, Number(info.size) - offset), offset)
    if (!bytesRead) throw changed()
    hash.update(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  if (stamp(await file.stat({ bigint: true }), false) !== stamp(info, false)) throw changed()
  return hash.digest("hex")
}

async function openVerified(path: string, entry: Entry): Promise<FileHandle> {
  const file = await diskFiles.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (stamp(await file.stat({ bigint: true }), false) !== entry.stamp) throw changed()
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

/** Manual review includes file contents. Automatic retirement needs bytes only for
 * linked files, whose change times our own unlinks will advance. Charge each name
 * against the limit since the remaining bytes must be checked after each unlink. */
export async function scratchTree(path: string, review: boolean) {
  const check = { review, bytes: 0n, linked: false }
  const tree = await retirementTree(path, check)
  const hash = createHash("sha256")
  let buffer: Buffer | undefined
  async function inspect(folder: string, entry: Entry, info: BigIntStats) {
    if (info.isFile() && (review || info.nlink > 1n) && entry.digest === undefined) {
      const file = await openVerified(folder, entry)
      try { entry.digest = await digest(file, info, buffer ??= Buffer.allocUnsafe(128 * 1024)) } finally { await file.close() }
    }
    if (review) hash.update(JSON.stringify([folder, entry.stamp, info.ctimeNs.toString(), entry.digest]))
  }
  if (review || check.linked) await visitRetirement(path, tree, false, { inspect })
  return { tree, fingerprint: hash.digest("hex") }
}

// Keep the inode open across unlink. Accept only one lost name, and only when
// the remaining file still has the inspected bytes, identity, mode and mtime.
async function unlinkVerified(path: string, entry: Entry, info: BigIntStats, buffer: Buffer, guard?: () => Promise<void>) {
  const file = await openVerified(path, entry)
  try {
    if (await digest(file, info, buffer) !== entry.digest) throw changed()
    await guard?.()
    if (stamp(await diskFiles.lstat(path, { bigint: true }), false) !== entry.stamp) throw changed()
    await diskFiles.unlink(path)
    if (info.nlink === 1n) return
    const after = await file.stat({ bigint: true })
    if (after.nlink !== info.nlink - 1n || after.dev !== info.dev || after.ino !== info.ino ||
      after.birthtimeNs !== info.birthtimeNs || after.mode !== info.mode || after.size !== info.size ||
      after.mtimeNs !== info.mtimeNs || await digest(file, after, buffer) !== entry.digest) throw changed()
    entry.stamp = stamp(after, false)
  } finally { await file.close() }
}

/** Git rewrites the registration during a move. Its contents are verified against the source afterwards. */
export async function movedRegistration(path: string, tree: Entry): Promise<void> {
  const info = await diskFiles.lstat(join(path, ".git"), { bigint: true })
  if (!info.isFile() || !tree.children?.has(".git")) throw changed()
  // Keep the registration readable until the other files have gone.
  tree.children.delete(".git")
  tree.children.set(".git", { stamp: stamp(info, false) })
}

/** Check the whole move before deleting anything. Check each entry again as it goes. Never recursively
 * delete a name that appeared after inspection. Even a last instant addition keeps its directory. */
export async function visitRetirement(path: string, tree: Entry, remove: boolean,
  checks?: { inspect?(folder: string, entry: Entry, info: BigIntStats): Promise<void>; guard?(): Promise<void> }): Promise<void> {
  let buffer: Buffer | undefined
  const root = await diskFiles.realpath(path)
  async function visit(folder: string, expected: string, entry: Entry): Promise<void> {
    const info = await diskFiles.lstat(folder, { bigint: true })
    if (stamp(info, folder === path) !== entry.stamp) throw changed()
    if (checks?.inspect) await checks.inspect(folder, entry, info)
    if (!entry.children) {
      if (remove && entry.digest !== undefined) await unlinkVerified(folder, entry, info, buffer ??= Buffer.allocUnsafe(128 * 1024), checks?.guard)
      else if (remove) {
        if (checks?.guard) {
          await checks.guard()
          if (stamp(await diskFiles.lstat(folder, { bigint: true }), false) !== entry.stamp) throw changed()
        }
        await diskFiles.unlink(folder)
      }
      return
    }
    if (!info.isDirectory() || await diskFiles.realpath(folder) !== expected) throw changed()
    const names = await namesIn(folder, entry.children.size)
    if (names.length !== entry.children.size || names.some(name => !entry.children?.has(name))) throw changed()
    for (const [name, child] of entry.children) await visit(join(folder, name), join(expected, name), child)
    if (remove) {
      await checks?.guard?.()
      await diskFiles.rmdir(folder)
    }
  }
  await visit(path, root, tree)
}
