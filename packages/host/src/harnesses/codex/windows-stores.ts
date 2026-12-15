import { createHash } from "node:crypto"
import { createReadStream, type BigIntStats } from "node:fs"
import { appendFile, link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, symlink, unlink } from "node:fs/promises"
import { basename, dirname, join, relative, resolve } from "node:path"
import { publishFile } from "../../base/published-files.js"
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

function recoveryFolder(dir: string) {
  return mkdtemp(join(dirname(dir), `.recovered-${basename(dir)}-`))
}

/** Keep independent databases together with their sidecars, even if this account never launched. */
export async function removeWindowsAccount(home: string, dir: string, directories: readonly string[], index: string) {
  const account = await entry(dir)
  if (!account) return
  if (!account.isDirectory() || (await entry(home) && relative(await realpath(home), await realpath(dir)) === ""))
    throw new Error("Choose a separate folder for this Codex account.")
  const shared = await entry(join(home, index))
  let keep = false
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name)
    const name = item.name.toLowerCase()
    if (item.isSymbolicLink()) await unlink(path)
    else if (directories.includes(name) || (!name.startsWith("auth.json") && /\.sqlite(?:-|$)/.test(name))
      || (name === index && (!shared || !sameFile(await entry(path), shared)))) keep = true
    else await rm(path, { recursive: true, force: true })
  }
  if (keep) await rename(dir, join(await recoveryFolder(dir), "stores"))
  else await rmdir(dir)
}

function identity(file: BigIntStats) {
  return `${file.dev}:${file.ino}:${file.size}:`
}

async function digest(path: string) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}

/** Keep the displaced file and switch names atomically, even when replacing the terminal path. */
async function reconnect(source: string, target: string, dir: string) {
  const folder = await recoveryFolder(dir)
  await link(target, join(folder, basename(target)))
  const staged = join(folder, "incoming")
  await link(source, staged)
  try { await rename(staged, target) }
  catch (error) { await unlink(staged); throw error }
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
    recovery ??= await recoveryFolder(dir)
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
      const own = join(dir, index)
      const marker = join(dir, ".mako-session-index")
      const baseline = (await entry(marker))?.isFile() ? await readFile(marker, "utf8") : undefined
      const local = await entry(own)
      const conflict = () => new Error(`Codex session names diverged. Reconcile ${own} and ${shared} so their contents match, then try again.`)
      const previous = await entry(shared)
      if ((joined || baseline !== undefined) && Boolean(previous) !== Boolean(local)) throw conflict()
      if (!previous) await appendFile(shared, "", { flag: "wx" })
      const names = previous ?? await lstat(shared, { bigint: true })
      if (!names.isFile()) throw new Error("Codex's session index must be a regular file.")
      if (account.dev !== names.dev) throw new Error("Keep Codex and its saved accounts on the same drive, or choose the terminal account.")
      let hash: string | undefined
      if (sameFile(local, names)) {
        // Codex appends or replaces. Unchanged launches never scan the index.
        if (baseline?.startsWith(identity(names))) return
      } else if (local?.isFile() && (joined || baseline !== undefined)) {
        // Either home can replace the index to delete a thread. Only displace a file we
        // still recognize byte for byte. An append to the old inode can be a later edit.
        const terminalHash = await digest(shared)
        const managedHash = await digest(own)
        if (terminalHash === managedHash || baseline === identity(local) + managedHash) {
          await reconnect(shared, own, dir)
          hash = terminalHash
        } else if (baseline === identity(names) + terminalHash) {
          await reconnect(own, shared, dir)
          hash = managedHash
        } else throw conflict()
      } else {
        if (local?.isSymbolicLink()) await unlink(own)
        else if (local) {
          if (local.isFile() && local.nlink === 1n) await mergeNames(own, shared)
          await preserve(own)
        }
        await link(shared, own)
      }
      const current = await lstat(shared, { bigint: true })
      await publishFile(marker, identity(current) + (hash ?? await digest(shared)), { mode: 0o600, foreignFolder: true })
    }, { wholeFileLock: true })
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
