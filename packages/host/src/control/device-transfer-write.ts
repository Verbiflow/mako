import { randomUUID } from "node:crypto"
import { mapLimit } from "@mako/protocol/map-limit"
import type { Stats } from "node:fs"
import { chmod, link, lstat, mkdir, mkdtemp, open, readdir, readlink, rename, rm, rmdir, symlink } from "node:fs/promises"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import { onMac, onWindows } from "../base/platform.js"
import { checkName, nameKey, parentOf, type Entry, type TransferTree } from "./device-transfer-manifest.js"

type FileEntry = Extract<Entry, { kind: "file" }>
type Leaf = Exclude<Entry, { kind: "dir" }>
type Change = { path: string; current?: Stats; entry?: Leaf; staged?: string; stagedMtime?: number }
type Source = {
  check?: () => Promise<void>
  same(path: string, info: Stats, entry: FileEntry): Promise<boolean>
  read(hash: string): Promise<Buffer | undefined>
}

export const portable = (path: string) => sep === "/" ? path : path.split(sep).join("/")
export const statKey = (info: Stats) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`

export async function existing(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

/** macOS exposes the system temp directories through /var and /tmp. Check every other parent without following it. */
export async function checkParents(path: string, expected?: Stats): Promise<void> {
  const parent = dirname(path)
  if (parent === path || (onMac() && (parent === "/var" || parent === "/tmp"))) return
  await checkParents(parent)
  if (expected) return expectDirectory(parent, expected)
  const info = await existing(parent)
  if (info && !info.isDirectory()) throw new Error(`Expected a directory instead of a file or link at "${parent}".`)
}

export function destination(path: string): string {
  const dest = resolve(path)
  if (!path || dirname(dest) === dest) throw new Error("Name a transfer destination below the filesystem root.")
  checkName(basename(dest))
  return dest
}

async function stageFile(path: string, entry: FileEntry, source: Source): Promise<number> {
  const handle = await open(path, "wx", 0o600)
  try {
    for (const [hash, size] of entry.pieces) {
      const piece = await source.read(hash)
      if (!piece || piece.length !== size) throw new Error(`Missing or damaged piece for "${entry.path}" (${hash.slice(0, 12)}). Send it again.`)
      await handle.writeFile(piece)
    }
    await handle.utimes(new Date(), new Date(entry.mtime))
    await handle.chmod(entry.mode & 0o777)
    const written = await handle.stat()
    if (written.size !== entry.size) throw new Error(`Incomplete transfer of "${entry.path}".`)
    return written.mtimeMs
  } finally {
    await handle.close()
  }
}

/** Compare the destination's actual spelling with the requested one before deciding what replace may remove. */
async function inspect(tree: TransferTree, dest: string, replace: boolean, source: Source) {
  const changes: Change[] = []
  const removals: Change[] = []
  const directories = new Map<string, number>()
  const parents = new Map<string, Stats>()
  const children = new Map<string, Entry[]>()
  for (const entry of tree.entries) {
    const parent = parentOf(entry.path)
    const siblings = children.get(parent) ?? []
    siblings.push(entry)
    children.set(parent, siblings)
  }

  const leaf = async (path: string, entry: Leaf, current?: Stats) => {
    if (current?.isFile()) {
      if (entry.kind === "file" && current.size === entry.size && await source.same(path, current, entry)) return
    } else if (current?.isSymbolicLink()) {
      if (entry.kind === "link" && portable(await readlink(path)) === entry.target && !onWindows()) return
    } else if (current) throw new Error(`Cannot replace a directory or special file at "${path}" with a file or link.`)
    changes.push({ path, entry, current })
  }

  const visit = async (path: string, rel: string, mode: number, current?: Stats) => {
    if (current && !current.isDirectory()) throw new Error(`Expected a directory instead of a file or link at "${path}".`)
    if (!current) directories.set(path, mode)
    const names = new Map<string, string>()
    if (current) {
      for (const name of await readdir(path)) {
        const key = nameKey(name)
        if (names.has(key)) throw new Error(`Ambiguous destination name "${name}" in "${path}".`)
        names.set(key, name)
      }
    }
    for (const entry of children.get(rel) ?? []) {
      const name = basename(entry.path)
      const child = join(path, name)
      const key = nameKey(name)
      const actual = names.get(key)
      const info = current ? await existing(child) : undefined
      if (!!info !== (actual !== undefined)) throw new Error(`Ambiguous or changed destination "${child}".`)
      names.delete(key)
      if (current && (!info || entry.kind !== "dir")) parents.set(path, current)
      if (entry.kind === "dir") await visit(child, entry.path, entry.mode, info)
      else await leaf(child, entry, info)
    }
    if (replace) for (const name of names.values()) {
      const child = join(path, name)
      if (name.startsWith(".mako-transfer-")) throw new Error(`Check the unfinished transfer at "${child}" before replacing this folder.`)
      removals.push({ path: child, current: await lstat(child) })
    }
  }
  const first = tree.entries[0]
  const current = await existing(dest)
  if (first?.path === "" && first.kind === "file") await leaf(dest, first, current)
  else await visit(dest, "", 0o755, current)
  const single = changes.length + removals.length === 1 && !directories.size
  const needsLink = (change: Change) => change.entry?.kind === "file" && (!single || !change.current)
  return { changes, removals, directories, parents, single, needsLink }
}

type HardLink = (from: string, to: string) => Promise<void>
type Undo = () => Promise<void>

/** A writer may have claimed a name while the transfer waited, including during rollback. */
export async function expectPath(path: string, expected?: Stats, parent?: Stats): Promise<void> {
  await checkParents(path, parent)
  const now = await existing(path)
  if (expected ? !now || statKey(expected) !== statKey(now) : now) throw new Error(`Destination changed during transfer at "${path}".`)
}

/** Children change directory timestamps. Check the directory itself before chmod or removal. */
async function expectDirectory(path: string, created: Stats): Promise<void> {
  const now = await lstat(path)
  if (!now.isDirectory() || now.dev !== created.dev || now.ino !== created.ino || now.birthtimeMs !== created.birthtimeMs)
    throw new Error(`Directory changed during transfer at "${path}".`)
}

/** An exclusive copy would expose partial contents. A rename could destroy a concurrent addition. */
export async function claim(hardLink: HardLink, from: string, to: string): Promise<void> {
  try {
    await hardLink(from, to)
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error)) throw error
    if (error.code === "EEXIST") throw new Error(`Destination changed during transfer at "${to}".`, { cause: error })
    if (!["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EACCES", "EXDEV", "EINVAL", "UNKNOWN"].includes(String(error.code))) throw error
    throw new Error("This destination could not create the hard link needed for a safe update. Transfer the folder to a fresh directory instead.", { cause: error })
  }
}

/** Keep backups through the final directory mode change. A lone existing file still uses one rename. */
async function publish(plan: Awaited<ReturnType<typeof inspect>>, stage: string, undo: Undo[], hardLink: HardLink, check?: Source["check"]): Promise<void> {
  const { changes, removals, parents, single, needsLink } = plan
  for (const [index, change] of [...changes, ...removals].entries()) {
    const { path, current, staged } = change
    const parent = parents.get(dirname(path))
    const linked = needsLink(change)
    // A writer could change the target during the awaited permission check, even for a lone file.
    await check?.()
    // For additions the link itself checks absence atomically.
    if (linked && !current) await checkParents(path, parent)
    else await expectPath(path, current, parent)
    const backup = !!current && (!single || !staged)
    if (backup) {
      const saved = join(stage, `old-${index}`)
      await rename(path, saved)
      undo.push(async () => {
        await expectPath(path, undefined, parent)
        await rename(saved, path)
      })
    }
    if (!staged) continue
    if (backup) {
      await check?.()
      await checkParents(path, parent)
    }
    if (linked) await claim(hardLink, staged, path)
    else {
      if (backup && await existing(path)) throw new Error(`Destination changed during transfer at "${path}".`)
      await rename(staged, path)
    }
    if (!single) {
      const published = await lstat(linked ? staged : path)
      undo.push(async () => {
        // The staged name shares its inode with the destination from the instant link succeeds.
        // An edit before link returns can already be present in the first post-link stat.
        if (change.entry?.kind === "file" && (published.size !== change.entry.size || published.mtimeMs !== change.stagedMtime))
          throw new Error(`Destination changed during transfer at "${path}".`)
        await expectPath(path, published, parent)
        await rm(path)
      })
    }
  }
}

export async function writeTransfer(tree: TransferTree, dest: string, replace: boolean, source: Source, hardLink: HardLink = link) {
  await checkParents(dest)
  const plan = await inspect(tree, dest, replace, source)
  const { changes, removals, directories, parents } = plan
  let files = 0
  let bytes = 0
  let stage: string | undefined
  const undo: Undo[] = []
  const ancestors: Undo[] = []
  const create = async (path: string, rollback: Undo[], mode: number) => {
    await source.check?.()
    await mkdir(path, { mode })
    const info = await lstat(path)
    rollback.push(async () => {
      await expectDirectory(path, info)
      await rmdir(path)
    })
    return info
  }
  try {
    await source.check?.()
    // Stage on the destination volume before creating any missing parents.
    const missing: string[] = []
    for (let path = dirname(dest); dirname(path) !== path && !await existing(path); path = dirname(path)) missing.push(path)
    const fresh = directories.has(dest)
    const stagedPath = (path: string) => fresh ? join(stage!, relative(dest, path)) : path
    if (fresh || changes.length || removals.length) {
      const root = fresh || tree.entries[0]?.path === "" ? dirname(missing.at(-1) ?? dest) : dest
      stage = await mkdtemp(join(root, ".mako-transfer-"))
      if (fresh) {
        for (const path of directories.keys()) if (path !== dest) await mkdir(stagedPath(path), { mode: 0o700 })
      }
      // A piece may live only in a file we are about to overwrite, including a swap of two files.
      const folder = stage
      await mapLimit(changes, 4, async (change) => {
        const entry = change.entry!
        change.staged = fresh ? stagedPath(change.path) : join(folder, randomUUID())
        if (entry.kind === "link") await symlink(entry.target, change.staged, tree.linkType(entry))
        else {
          change.stagedMtime = await stageFile(change.staged, entry, source)
          files += 1
          bytes += entry.size
        }
      })
      // Probe the receiving filesystem in private before creating directories or moving originals.
      const sample = fresh || (plan.single && !missing.length) ? undefined : changes.find(plan.needsLink)
      if (sample) await claim(hardLink, sample.staged!, join(stage, "probe"))
    }
    for (const path of missing.reverse()) await create(path, ancestors, 0o777)
    if (!fresh) {
      for (const path of directories.keys()) {
        const parent = dirname(path)
        await expectDirectory(parent, parents.get(parent)!)
        parents.set(path, await create(path, undo, 0o700))
      }
      if (stage) await publish(plan, stage, undo, hardLink, source.check)
    }
    for (const [path, mode] of [...directories].reverse()) {
      if (path === dest) continue
      const at = stagedPath(path)
      if (!fresh) {
        await source.check?.()
        await expectDirectory(at, parents.get(path)!)
      }
      // Restore owner access before undoing children of a read-only directory, even in private staging.
      if ((mode & 0o700) !== 0o700) {
        const info = parents.get(path) ?? await lstat(at)
        undo.push(async () => {
          await expectDirectory(at, info)
          await chmod(at, 0o700)
        })
      }
      await chmod(at, mode & 0o777)
    }
    if (fresh && stage) {
      await source.check?.()
      await expectPath(dest)
      await rename(stage, dest)
      return { files, bytes, removed: 0 }
    }
    if (undo.length) await source.check?.()
  } catch (error) {
    const failures: unknown[] = []
    for (const reverse of undo.reverse()) await reverse().catch((cause: unknown) => failures.push(cause))
    if (!failures.length && stage) await rm(stage, { recursive: true, force: true })
    for (const reverse of ancestors.reverse()) await reverse().catch((cause: unknown) => failures.push(cause))
    if (failures.length) throw new AggregateError([error, ...failures], `Transfer rollback incomplete. Check "${dest}" and "${stage ?? dest}".`, { cause: error })
    throw error
  }
  if (stage) await rm(stage, { recursive: true, force: true })
  return { files, bytes, removed: removals.length }
}
