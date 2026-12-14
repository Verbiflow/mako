import type { BigIntStats } from "node:fs"
import { appendFile, link, lstat, mkdir, mkdtemp, readdir, realpath, rename, rmdir, symlink, unlink } from "node:fs/promises"
import { basename, dirname, join, relative, resolve } from "node:path"
import { withFileLock } from "../../base/file-lock.js"

async function entry(path: string) {
  try { return await lstat(path, { bigint: true }) }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

function sameFile(a: BigIntStats | undefined, b: BigIntStats): boolean {
  return Boolean(a?.isFile() && a.dev === b.dev && a.ino === b.ino)
}

/**
 * Adopt files without ever replacing a rollout. A link claims a free name in one operation and
 * keeps any writer's file identity. Leave collisions, nested links and databases for recovery.
 */
async function adopt(from: string, to: string): Promise<void> {
  for (const item of await readdir(from, { withFileTypes: true })) {
    const source = join(from, item.name)
    const target = join(to, item.name)
    if (item.isDirectory()) {
      const found = await entry(target)
      if (found && !found.isDirectory()) continue
      if (!found) await mkdir(target)
      await adopt(source, target)
      if (!(await readdir(source)).length) await rmdir(source)
    } else if (item.isFile() && !/\.sqlite(?:-|$)/i.test(item.name)) {
      try { await link(source, target) }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") continue
        throw error
      }
      await unlink(source)
    }
  }
}

/**
 * Codex 0.177.4 uses CODEX_HOME for rollouts, writer locks and the name index. Its SQLite
 * databases have their own root (CODEX_SQLITE_HOME). Never alias a database or one of its
 * sidecars here. Earlier accounts can still contain independent databases.
 */
export async function shareWindowsStores(
  home: string, dir: string, directories: readonly string[], index: string,
  mergeNames: (own: string, shared: string) => Promise<void>,
): Promise<void> {
  const account = await entry(dir)
  if (!account?.isDirectory() || relative(await realpath(dir), await realpath(home)) === "")
    throw new Error("Choose a separate folder for this Codex account.")

  // Keep conflicting originals outside the account so even removing that login won't delete them.
  let recovery: string | undefined
  async function preserve(path: string) {
    recovery ??= await mkdtemp(join(dirname(dir), `.recovered-${basename(dir)}-`))
    await rename(path, join(recovery, basename(path)))
  }

  // Serialize preparation across hosts, including the point where we install the hard link
  // to the native lock file. Windows may refuse a link while SQLite has that file open.
  await withFileLock(join(home, ".mako-codex-stores.lock"), async () => {
    const lock = join(home, index + ".lock")
    const prior = await entry(lock)
    if (prior && (!prior.isFile() || prior.size !== 0n)) throw new Error("Codex's session index lock must be an empty file.")
    const ownLock = join(dir, index + ".lock")
    const localLock = await entry(ownLock)
    const joined = prior && sameFile(localLock, prior)
    // rollout/src/session_index.rs locks this persistent empty file across appends and rewrites.
    // On Windows the exclusive SQLite transaction takes a byte range inside Codex's whole-file
    // LockFileEx lock. It rolls back without writing anything to the file.
    await withFileLock(lock, async () => {
      const shared = join(home, index)
      if (!await entry(shared)) await appendFile(shared, "")
      const names = await lstat(shared, { bigint: true })
      if (!names.isFile()) throw new Error("Codex's session index must be a regular file.")
      if (account.dev !== names.dev) throw new Error("Keep Codex and its saved accounts on the same drive, or choose the terminal account.")
      const own = join(dir, index)
      const local = await entry(own)
      if (sameFile(local, names)) return
      if (local?.isSymbolicLink()) await unlink(own)
      else if (local) {
        // Codex deletes a name by replacing the index. Once the lock is shared, a detached
        // file is no longer a legacy log. Reimporting it would resurrect deleted names.
        if (!joined && local.isFile() && local.nlink === 1n) await mergeNames(own, shared)
        await preserve(own)
      }
      await link(shared, own)
    })
    if (!joined) {
      if (localLock?.isSymbolicLink()) await unlink(ownLock)
      else if (localLock) await preserve(ownLock)
      await link(lock, ownLock)
    }

    for (const name of directories) {
      const target = join(home, name)
      const at = join(dir, name)
      const found = await entry(at)
      if (found?.isSymbolicLink()) {
        const current = await realpath(at).catch(() => undefined)
        if (current && relative(current, await realpath(target)) === "") continue
        await unlink(at)
      } else if (found?.isDirectory()) {
        await adopt(at, target)
        if ((await readdir(at)).length) await preserve(at)
        else await rmdir(at)
      } else if (found) await preserve(at)
      await symlink(resolve(target), at, "junction")
    }
  })
}
